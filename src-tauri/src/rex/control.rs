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

type Pending = Arc<Mutex<HashMap<String, oneshot::Sender<Result<Value>>>>>;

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

        let pending: Pending = Arc::default();
        let pending_r = pending.clone();
        let reader = tokio::spawn(async move {
            let reason = loop {
                match stream.next().await {
                    Some(Ok(Message::Text(t))) => {
                        let Ok(v) = serde_json::from_str::<Value>(t.as_str()) else { continue };
                        match v["type"].as_str() {
                            Some("response") => {
                                let id = v["id"].as_str().unwrap_or_default().to_string();
                                if let Some(done) = pending_r.lock().unwrap().remove(&id) {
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
            for (_, done) in pending_r.lock().unwrap().drain() {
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
        for (_, done) in self.pending.lock().unwrap().drain() {
            let _ = done.send(Err(anyhow!("control connection severed")));
        }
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
        self.pending.lock().unwrap().insert(id.clone(), done);
        let mut req = json!({"type": "request", "id": id, "method": method});
        if !payload.is_null() {
            req["payload"] = payload;
        }
        let sent = self.tx.send(Message::text(req.to_string())).is_ok();
        if !sent {
            self.pending.lock().unwrap().remove(&id);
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
