//! The control connection: `/api/control`, subprotocol `rex.control.v1`.
//! One JSON object per text message: hello -> welcome, then request/response and events.

use super::transport::Endpoint;
use anyhow::{Result, anyhow, bail};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

const API_REVISION: u32 = 31;

/// Requests waiting for their response; `None` once the connection has ended,
/// so a request started after that fails at once instead of waiting for ever.
type Pending = Arc<Mutex<Option<HashMap<String, oneshot::Sender<Result<Value>>>>>>;

pub struct Control {
    tx: mpsc::UnboundedSender<Message>,
    pending: Pending,
    next_id: AtomicU64,
    pub welcome: Value,
    tasks: Mutex<Vec<tokio::task::JoinHandle<()>>>,
}

impl Control {
    /// Connect, say hello, and wait for the welcome. `on_event` gets the inner
    /// event object (`{"type": ..., "payload": ...}`) of every event message;
    /// `on_close` runs once when the connection ends.
    pub async fn connect(
        endpoint: &Endpoint,
        reconnect_token: Option<&str>,
        on_event: impl Fn(Value) + Send + Sync + 'static,
        on_close: impl FnOnce(String) + Send + 'static,
    ) -> Result<Arc<Self>> {
        let ws = endpoint.ws_connect("/api/control", "rex.control.v1").await?;
        let (mut sink, mut stream) = ws.split();

        let mut hello = json!({
            "type": "hello",
            "api_revision": API_REVISION,
            "client": {
                "kind": "app",
                "platform": "windows",
                "name": "Rex4Windows",
                "version": env!("CARGO_PKG_VERSION"),
            },
        });
        if let Some(t) = reconnect_token {
            hello["reconnect_token"] = json!(t);
        }
        sink.send(Message::text(hello.to_string())).await?;

        let welcome = loop {
            match stream.next().await {
                Some(Ok(Message::Text(t))) => {
                    let v: Value = serde_json::from_str(t.as_str())?;
                    if v["type"] == "welcome" {
                        break v;
                    }
                }
                Some(Ok(Message::Close(f))) => bail!("server closed before welcome: {f:?}"),
                Some(Ok(_)) => {}
                Some(Err(e)) => return Err(e.into()),
                None => bail!("connection ended before welcome"),
            }
        };
        if welcome["protocol"] != "rex.control.v1" {
            bail!("unexpected protocol in welcome: {}", welcome["protocol"]);
        }

        let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
        let writer = tokio::spawn(async move {
            while let Some(m) = rx.recv().await {
                if sink.send(m).await.is_err() {
                    break;
                }
            }
        });

        let pending: Pending = Arc::new(Mutex::new(Some(HashMap::new())));
        let pending_r = pending.clone();
        let reader = tokio::spawn(async move {
            let reason = loop {
                match stream.next().await {
                    Some(Ok(Message::Text(t))) => {
                        let Ok(v) = serde_json::from_str::<Value>(t.as_str()) else { continue };
                        match v["type"].as_str() {
                            Some("response") => {
                                let id = v["id"].as_str().unwrap_or_default().to_string();
                                let done = pending_r.lock().unwrap().as_mut().and_then(|m| m.remove(&id));
                                if let Some(done) = done {
                                    let r = if v.get("error").is_some_and(|e| !e.is_null()) {
                                        let e = &v["error"];
                                        Err(anyhow!(
                                            "{} ({}): {}",
                                            e["code"].as_str().unwrap_or("error"),
                                            e["status"],
                                            e["message"].as_str().unwrap_or("")
                                        ))
                                    } else {
                                        Ok(v.get("payload").cloned().unwrap_or(Value::Null))
                                    };
                                    let _ = done.send(r);
                                }
                            }
                            Some("event") => on_event(v["payload"].clone()),
                            _ => {}
                        }
                    }
                    Some(Ok(Message::Close(f))) => break format!("closed: {f:?}"),
                    Some(Ok(_)) => {}
                    Some(Err(e)) => break format!("error: {e}"),
                    None => break "ended".to_string(),
                }
            };
            let left = pending_r.lock().unwrap().take();
            for (_, done) in left.into_iter().flatten() {
                let _ = done.send(Err(anyhow!("control connection {reason}")));
            }
            on_close(reason);
        });

        Ok(Arc::new(Self {
            tx,
            pending,
            next_id: AtomicU64::new(1),
            welcome,
            tasks: Mutex::new(vec![writer, reader]),
        }))
    }

    /// True if the server continued the client named by the reconnect token.
    pub fn resumed(&self) -> bool {
        self.welcome["client"]["resumed"] == true
    }

    pub fn reconnect_token(&self) -> Option<String> {
        self.welcome["client"]["reconnect_token"].as_str().map(str::to_string)
    }

    pub fn client_id(&self) -> Option<String> {
        self.welcome["client"]["id"].as_str().map(str::to_string)
    }

    /// Send a close frame: the server ends this client at once.
    pub fn close(&self) {
        let _ = self.tx.send(Message::Close(None));
    }

    /// Drop the connection without a close frame, as a network failure would
    /// (the server keeps the client for 60 s). For testing reconnects.
    pub fn sever(&self) {
        for t in self.tasks.lock().unwrap().drain(..) {
            t.abort();
        }
        let left = self.pending.lock().unwrap().take();
        for (_, done) in left.into_iter().flatten() {
            let _ = done.send(Err(anyhow!("control connection severed")));
        }
    }

    /// True once the connection has ended (or was severed): calls fail at once.
    pub fn is_closed(&self) -> bool {
        self.pending.lock().unwrap().is_none()
    }

    pub async fn call(&self, method: &str, payload: Value) -> Result<Value> {
        self.start(method, payload).await
    }

    /// Queue a request now and return a future for its response. Requests are
    /// sent in the order `start` is called, so ordered methods (`client.key`,
    /// `block.event`, ...) keep their order without waiting for each reply.
    pub fn start(
        &self,
        method: &str,
        payload: Value,
    ) -> impl std::future::Future<Output = Result<Value>> + Send + 'static {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).to_string();
        let (done, wait) = oneshot::channel();
        let open = match self.pending.lock().unwrap().as_mut() {
            Some(m) => {
                m.insert(id.clone(), done);
                true
            }
            None => false,
        };
        let mut req = json!({"type": "request", "id": id, "method": method});
        if !payload.is_null() {
            req["payload"] = payload;
        }
        let sent = open && self.tx.send(Message::text(req.to_string())).is_ok();
        if open && !sent && let Some(m) = self.pending.lock().unwrap().as_mut() {
            m.remove(&id);
        }
        let method = method.to_string();
        async move {
            if !sent {
                bail!("control connection is closed");
            }
            wait.await
                .map_err(|_| anyhow!("control connection is closed"))?
                .map_err(|e| e.context(format!("{method} failed")))
        }
    }

    /// Call a block method such as `com.superlogical.terminal.write`.
    pub async fn block_call(
        &self,
        method: &str,
        session_id: &str,
        block_id: &str,
        args: Value,
    ) -> Result<Value> {
        self.call(method, json!({"session_id": session_id, "block_id": block_id, "args": args}))
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::net::{TcpListener, TcpStream};
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
    use tokio_tungstenite::{WebSocketStream, accept_hdr_async};

    /// What the fake server does after its welcome.
    enum Then {
        /// Answer every request with `{"ok": true}`.
        Answer,
        /// Send a close frame.
        Close,
        /// Drop the TCP connection, as a network failure would.
        Drop,
    }

    /// A control server for one client on 127.0.0.1.
    async fn fake_server(then: Then) -> Endpoint {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (s, _) = l.accept().await.unwrap();
            let mut ws: WebSocketStream<TcpStream> = accept_hdr_async(s, |_: &Request, mut r: Response| {
                r.headers_mut().insert("Sec-WebSocket-Protocol", "rex.control.v1".parse().unwrap());
                Ok(r)
            })
            .await
            .unwrap();
            let _hello = ws.next().await;
            let welcome = json!({"type": "welcome", "protocol": "rex.control.v1", "client": {"id": "c1", "reconnect_token": "t1"}});
            ws.send(Message::text(welcome.to_string())).await.unwrap();
            match then {
                Then::Answer => {
                    while let Some(Ok(Message::Text(t))) = ws.next().await {
                        let v: Value = serde_json::from_str(t.as_str()).unwrap();
                        let r = json!({"type": "response", "id": v["id"], "payload": {"ok": true}});
                        ws.send(Message::text(r.to_string())).await.unwrap();
                    }
                }
                Then::Close => {
                    let _ = ws.close(None).await;
                    while ws.next().await.is_some() {}
                }
                Then::Drop => drop(ws),
            }
        });
        Endpoint::Tcp { host: "127.0.0.1".into(), port, tls: false }
    }

    /// Connect, with a receiver that fires once the connection has ended.
    async fn connect(ep: &Endpoint) -> (Arc<Control>, oneshot::Receiver<String>) {
        let (tx, rx) = oneshot::channel();
        let c = Control::connect(ep, None, |_| {}, move |r| {
            let _ = tx.send(r);
        })
        .await
        .unwrap();
        (c, rx)
    }

    async fn within(f: impl Future<Output = Result<Value>>) -> Option<Result<Value>> {
        tokio::time::timeout(Duration::from_secs(5), f).await.ok()
    }

    #[tokio::test]
    async fn answers_reach_their_call() {
        let (c, _) = connect(&fake_server(Then::Answer).await).await;
        let r = within(c.call("session.list", Value::Null)).await.expect("no answer");
        assert_eq!(r.unwrap(), json!({"ok": true}));
    }

    #[tokio::test]
    async fn call_after_close_fails() {
        for then in [Then::Close, Then::Drop] {
            let (c, closed) = connect(&fake_server(then).await).await;
            closed.await.unwrap();
            assert!(c.is_closed());
            // Nothing reads the connection any more: the call must fail, not wait for ever.
            let r = within(c.call("session.attach", Value::Null)).await.expect("a call on a closed connection hung");
            assert!(r.is_err());
        }
    }
}
