//! One Rex server the app talks to: its control connection (with automatic
//! reconnect), the sessions it attached, and the terminals it streams.
//!
//! Events to the webview:
//! - `rex-event` `{server, event}`: every control event (`event` is the inner
//!   `{type, payload}` object).
//! - `rex-server-status` `{server, status, resumed?, error?}`: `connecting`,
//!   `connected`, `reconnecting`, `disconnected`. After `connected` with
//!   `resumed: false` following a drop, the server forgot this client: views
//!   and terminals must be opened again.

use crate::rex::control::Control;
use crate::rex::data::{self, DataEvent};
use crate::rex::transport::Endpoint;
use anyhow::{Result, anyhow, bail};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter};
use tokio::sync::{Notify, mpsc};
use tokio::task::JoinHandle;

#[derive(Clone, Debug, Serialize)]
pub struct ServerInfo {
    pub id: String,
    pub label: String,
    /// `local`, `wsl`, `ssh`, or `remote`.
    pub kind: String,
    pub address: String,
    pub status: String,
    pub error: Option<String>,
}

pub struct Server {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub address: String,
    endpoint: Endpoint,
    app: AppHandle,
    /// Runs before each connect and may give a different endpoint, e.g. an
    /// SSH port forward that must be (re)started.
    prepare: Option<Box<dyn Fn() -> futures_util::future::BoxFuture<'static, Result<Endpoint>> + Send + Sync>>,
    resolved: Mutex<Option<Endpoint>>,
    control: Mutex<Option<Arc<Control>>>,
    connecting: tokio::sync::Mutex<()>,
    token: Mutex<Option<String>>,
    status: Mutex<(String, Option<String>)>,
    attached: Mutex<HashSet<String>>,
    terminals: Mutex<HashMap<String, OpenTerminal>>,
    generation: AtomicU64,
    reconnecting: Mutex<Option<JoinHandle<()>>>,
}

struct OpenTerminal {
    tasks: Vec<JoinHandle<()>>,
    input: mpsc::UnboundedSender<Input>,
    sever: Arc<Notify>,
}

impl Drop for OpenTerminal {
    fn drop(&mut self) {
        for t in &self.tasks {
            t.abort();
        }
    }
}

/// Input for one terminal. Keys and pastes are ordered methods on the server,
/// so they're sent back to back without waiting; raw writes (mouse reports)
/// are not ordered and are rare.
pub enum Input {
    /// A `client.key` key event, so Rex's Lua key bindings see it.
    Key(Value),
    /// Pasted text, as a `block.event` paste (the terminal adds brackets).
    Paste(String),
    /// Bytes to type as-is with `terminal.write`.
    Raw(String),
}

fn term_key(session_id: &str, block_id: &str) -> String {
    format!("{session_id}/{block_id}")
}

impl Server {
    pub fn new(
        app: AppHandle,
        id: impl Into<String>,
        label: impl Into<String>,
        kind: impl Into<String>,
        address: impl Into<String>,
        endpoint: Endpoint,
    ) -> Arc<Self> {
        Arc::new(Self {
            id: id.into(),
            label: label.into(),
            kind: kind.into(),
            address: address.into(),
            endpoint,
            app,
            prepare: None,
            resolved: Mutex::new(None),
            control: Mutex::new(None),
            connecting: tokio::sync::Mutex::new(()),
            token: Mutex::new(None),
            status: Mutex::new(("disconnected".into(), None)),
            attached: Mutex::new(HashSet::new()),
            terminals: Mutex::new(HashMap::new()),
            generation: AtomicU64::new(0),
            reconnecting: Mutex::new(None),
        })
    }

    pub fn with_prepare(
        mut self: Arc<Self>,
        f: impl Fn() -> futures_util::future::BoxFuture<'static, Result<Endpoint>> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::get_mut(&mut self).expect("fresh server").prepare = Some(Box::new(f));
        self
    }

    pub fn info(&self) -> ServerInfo {
        let (status, error) = self.status.lock().unwrap().clone();
        ServerInfo {
            id: self.id.clone(),
            label: self.label.clone(),
            kind: self.kind.clone(),
            address: self.address.clone(),
            status,
            error,
        }
    }

    fn set_status(&self, status: &str, error: Option<String>, resumed: Option<bool>) {
        #[cfg(debug_assertions)]
        println!("server {} status {status} resumed={resumed:?} error={error:?}", self.id);
        *self.status.lock().unwrap() = (status.to_string(), error.clone());
        let _ = self.app.emit(
            "rex-server-status",
            json!({"server": self.id, "status": status, "error": error, "resumed": resumed}),
        );
    }

    fn endpoint(&self) -> Endpoint {
        self.resolved.lock().unwrap().clone().unwrap_or_else(|| self.endpoint.clone())
    }

    pub fn current_control(&self) -> Option<Arc<Control>> {
        self.control.lock().unwrap().clone()
    }

    /// The live control connection, connecting first if needed.
    pub async fn control(self: &Arc<Self>) -> Result<Arc<Control>> {
        if let Some(c) = self.current_control() {
            return Ok(c);
        }
        self.connect().await
    }

    pub async fn connect(self: &Arc<Self>) -> Result<Arc<Control>> {
        let _guard = self.connecting.lock().await;
        if let Some(c) = self.current_control() {
            return Ok(c);
        }
        let first = self.token.lock().unwrap().is_none();
        if first {
            self.set_status("connecting", None, None);
        }
        match self.try_connect().await {
            Ok(c) => Ok(c),
            Err(e) => {
                if first {
                    self.set_status("disconnected", Some(format!("{e:#}")), None);
                }
                Err(e)
            }
        }
    }

    async fn try_connect(self: &Arc<Self>) -> Result<Arc<Control>> {
        if let Some(p) = &self.prepare {
            let ep = p().await?;
            *self.resolved.lock().unwrap() = Some(ep);
        }
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let token = self.token.lock().unwrap().clone().filter(|t| !t.is_empty());
        let (app, id) = (self.app.clone(), self.id.clone());
        let weak = Arc::downgrade(self);
        let c = Control::connect(
            &self.endpoint(),
            token.as_deref(),
            move |ev| {
                let _ = app.emit("rex-event", json!({"server": id, "event": ev}));
            },
            move |reason| {
                if let Some(s) = weak.upgrade() {
                    s.on_disconnected(generation, reason);
                }
            },
        )
        .await?;
        let resumed = c.resumed();
        *self.token.lock().unwrap() = c.reconnect_token();
        // Session list events for the sidebar, and block events from every
        // session (program status for the indicators and the tray).
        c.call("session.attach_all", json!({"event_scope": "all"})).await?;
        if !resumed {
            // A new client: attach again to what the UI had open.
            let attached: Vec<String> = self.attached.lock().unwrap().iter().cloned().collect();
            for sid in attached {
                if c.call("session.attach", json!({"session_id": sid})).await.is_err() {
                    self.attached.lock().unwrap().remove(&sid);
                }
            }
        }
        *self.control.lock().unwrap() = Some(c.clone());
        let reconnect = self.generation.load(Ordering::SeqCst) > 1;
        self.set_status("connected", None, Some(resumed || !reconnect));
        Ok(c)
    }

    fn on_disconnected(self: &Arc<Self>, generation: u64, reason: String) {
        if self.generation.load(Ordering::SeqCst) != generation {
            return; // an older connection
        }
        *self.control.lock().unwrap() = None;
        self.set_status("reconnecting", Some(reason), None);
        let me = self.clone();
        let task = tokio::spawn(async move { me.reconnect_loop().await });
        if let Some(old) = self.reconnecting.lock().unwrap().replace(task) {
            old.abort();
        }
    }

    async fn reconnect_loop(self: Arc<Self>) {
        let mut delay = Duration::from_millis(250);
        let give_up = tokio::time::Instant::now() + Duration::from_secs(300);
        loop {
            match self.connect().await {
                Ok(_) => return,
                Err(e) => {
                    if tokio::time::Instant::now() > give_up {
                        self.set_status("disconnected", Some(format!("{e:#}")), None);
                        return;
                    }
                    self.set_status("reconnecting", Some(format!("{e:#}")), None);
                }
            }
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(Duration::from_secs(5));
        }
    }

    pub async fn call(self: &Arc<Self>, method: &str, payload: Value) -> Result<Value> {
        self.control().await?.call(method, payload).await
    }

    pub async fn attach(self: &Arc<Self>, session_id: &str) -> Result<Value> {
        let r = self.call("session.attach", json!({"session_id": session_id})).await?;
        self.attached.lock().unwrap().insert(session_id.to_string());
        Ok(r)
    }

    pub async fn detach(self: &Arc<Self>, session_id: &str) {
        self.attached.lock().unwrap().remove(session_id);
        self.terminals.lock().unwrap().retain(|k, _| !k.starts_with(&format!("{session_id}/")));
        let _ = self.call("session.detach", json!({"session_id": session_id})).await;
    }

    /// Claim a terminal block, size it, and stream it. Output bytes go to
    /// `on_output`; Rex stream messages and status (`resize`, `theme`,
    /// `child_exited`, `snapshot_skipped`, `reconnecting`, `resumed`,
    /// `closed`) go to `on_meta`.
    #[allow(clippy::too_many_arguments)]
    pub async fn open_terminal(
        self: &Arc<Self>,
        session_id: String,
        block_id: String,
        take_ownership: bool,
        size: Option<(u32, u32)>,
        on_output: Channel<InvokeResponseBody>,
        on_meta: Channel<Value>,
    ) -> Result<()> {
        if !self.attached.lock().unwrap().contains(&session_id) {
            self.attach(&session_id).await?;
        }
        let c = self.control().await?;
        if take_ownership {
            c.call(
                "session.own_block",
                json!({"session_id": session_id, "block_ids": [block_id], "mode": "take"}),
            )
            .await?;
            if let Some((cols, rows)) = size {
                let _ = c
                    .block_call(
                        "com.superlogical.terminal.resize",
                        &session_id,
                        &block_id,
                        json!({"columns": cols.max(1), "rows": rows.max(1)}),
                    )
                    .await;
            }
        }
        let ticket = c
            .call(
                "data.connect",
                json!({
                    "session_id": session_id,
                    "block_id": block_id,
                    "data_ref_id": "terminal",
                    "subprotocol": data::TERMINAL_SUBPROTOCOL,
                }),
            )
            .await?;
        let ticket = ticket["ticket"].as_str().ok_or_else(|| anyhow!("data.connect gave no ticket"))?.to_string();

        let (tx, rx) = mpsc::unbounded_channel();
        let sever = Arc::new(Notify::new());
        let stream_task = tokio::spawn(data::run_terminal(self.endpoint(), ticket, tx, sever.clone()));
        let pump_task = tokio::spawn(pump_terminal(
            self.clone(),
            session_id.clone(),
            block_id.clone(),
            rx,
            on_output,
            on_meta,
        ));
        let (input, input_task) = spawn_input(self.clone(), session_id.clone(), block_id.clone());
        let t = OpenTerminal { tasks: vec![stream_task, pump_task, input_task], input, sever };
        self.terminals.lock().unwrap().insert(term_key(&session_id, &block_id), t);
        Ok(())
    }

    pub fn close_terminal(&self, session_id: &str, block_id: &str) {
        self.terminals.lock().unwrap().remove(&term_key(session_id, block_id));
    }

    pub fn send_input(&self, session_id: &str, block_id: &str, input: Input) -> Result<()> {
        let terms = self.terminals.lock().unwrap();
        let t = terms.get(&term_key(session_id, block_id)).ok_or_else(|| anyhow!("terminal is not open"))?;
        t.input.send(input).map_err(|_| anyhow!("input stopped"))
    }

    /// Testing aid: drop the control connection and every data connection
    /// without close frames, as a network failure would.
    pub fn sever(self: &Arc<Self>, forget_token: bool) {
        if forget_token {
            // Reconnect as a new client (an empty token is never sent).
            *self.token.lock().unwrap() = Some(String::new());
        }
        for t in self.terminals.lock().unwrap().values() {
            t.sever.notify_one();
        }
        if let Some(c) = self.current_control() {
            c.sever();
            self.on_disconnected(self.generation.load(Ordering::SeqCst), "severed for testing".into());
        }
    }

    /// Close the control connection cleanly (the server ends this client).
    pub fn shutdown(&self) {
        self.terminals.lock().unwrap().clear();
        if let Some(t) = self.reconnecting.lock().unwrap().take() {
            t.abort();
        }
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Some(c) = self.control.lock().unwrap().take() {
            c.close();
        }
    }
}

pub(crate) fn spawn_input(
    server: Arc<Server>,
    session_id: String,
    block_id: String,
) -> (mpsc::UnboundedSender<Input>, JoinHandle<()>) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Input>();
    let task = tokio::spawn(async move {
        while let Some(input) = rx.recv().await {
            let c = match server.control().await {
                Ok(c) => c,
                Err(e) => {
                    eprintln!("input to {block_id} dropped: {e:#}");
                    continue;
                }
            };
            let (what, fut) = match input {
                Input::Key(key) => (
                    "client.key",
                    c.start("client.key", json!({"session_id": session_id, "block_id": block_id, "key": key})),
                ),
                Input::Paste(text) => (
                    "paste",
                    c.start(
                        "block.event",
                        json!({"session_id": session_id, "block_id": block_id,
                               "event": {"type": "paste", "payload": {"text": text}}}),
                    ),
                ),
                Input::Raw(data) => (
                    "write",
                    c.start(
                        "com.superlogical.terminal.write",
                        json!({"session_id": session_id, "block_id": block_id, "args": {"data": data}}),
                    ),
                ),
            };
            let block_id = block_id.clone();
            tokio::spawn(async move {
                if let Err(e) = fut.await {
                    eprintln!("{what} to {block_id} failed: {e:#}");
                }
            });
        }
    });
    (tx, task)
}

/// `terminal.format` arguments that redraw the screen, scrollback, cursor and
/// modes as escape sequences.
pub fn initial_screen_args() -> Value {
    json!({
        "format": "vt",
        "extra_cursor": true,
        "extra_modes": true,
        "extra_style": true,
        "extra_palette": true,
        "extra_scrolling_region": true,
        "extra_charsets": true,
        "extra_keyboard": true,
    })
}

/// The most text a `terminal.format` or `blob_read` reply holds (960 KiB, counted
/// as JSON).
const PART_BYTES: usize = 983040;
/// Parts read at most for one screen (about 60 MiB).
const MAX_PARTS: usize = 64;
/// Times a screen is read from the start when the server no longer has its result.
const FORMAT_TRIES: u32 = 3;

/// A whole `terminal.format` result. One reply holds at most 960 KiB, and asked
/// for in one reply a larger screen and scrollback fails with too_large, so it is
/// asked for in parts: the rest is read with `blob_read` from where the text so
/// far ends, until `eof`. `call(method, args)` calls a method of the terminal.
///
/// The server keeps only its latest few results, so with many panes read at once
/// (a reconnect, a window made wider) one can be gone before its rest is read:
/// `blob_read` fails with not_found. The screen is read again from the start then.
async fn format_in_parts<F, Fut>(mut call: F, args: Value) -> Result<String>
where
    F: FnMut(&'static str, Value) -> Fut,
    Fut: std::future::Future<Output = Result<Value>>,
{
    let mut tries = 0;
    loop {
        tries += 1;
        match format_once(&mut call, args.clone()).await {
            Err(e) if tries < FORMAT_TRIES && format!("{e:#}").contains("blob_read failed: not_found (") => {
                tokio::time::sleep(Duration::from_millis(50 * tries as u64)).await;
            }
            r => return r,
        }
    }
}

async fn format_once<F, Fut>(call: &mut F, mut args: Value) -> Result<String>
where
    F: FnMut(&'static str, Value) -> Fut,
    Fut: std::future::Future<Output = Result<Value>>,
{
    args["max_bytes"] = json!(PART_BYTES);
    let first = call("com.superlogical.terminal.format", args).await?;
    let mut text = first["content"].as_str().unwrap_or_default().to_string();
    // An id names the rest; a reply without one holds it all (older servers send no eof).
    let id = first["id"].clone();
    if first["eof"] == true || id.is_null() || id == 0 {
        return Ok(text);
    }
    for _ in 0..MAX_PARTS {
        let args = json!({"id": id, "offset": text.len(), "max_bytes": PART_BYTES});
        let part = call("com.superlogical.terminal.blob_read", args).await?;
        let data = part["data"].as_str().unwrap_or_default();
        text.push_str(data);
        if part["eof"] == true {
            return Ok(text);
        }
        if data.is_empty() {
            bail!("blob_read gave nothing at {} bytes, before the end", text.len());
        }
    }
    bail!("the screen is larger than {MAX_PARTS} parts of {PART_BYTES} bytes")
}

/// The screen and scrollback from `terminal.format` (vt), to draw in place of a
/// skipped snapshot (RIS first, so it starts from a clean terminal); `None` if it
/// can't be read. Says `snapshot_skipped` on the meta channel either way.
async fn redraw_screen(
    server: &Arc<Server>,
    session_id: &str,
    block_id: &str,
    skipped: usize,
    on_meta: &Channel<Value>,
) -> Option<Vec<u8>> {
    let r = match server.control().await {
        Ok(c) => format_in_parts(|m, a| c.block_call(m, session_id, block_id, a), initial_screen_args()).await,
        Err(e) => Err(e),
    };
    let _ = on_meta.send(json!({
        "type": "snapshot_skipped",
        "bytes": skipped,
        "format_error": r.as_ref().err().map(|e| format!("{e:#}")),
    }));
    let content = r.ok()?;
    let mut b = b"\x1bc".to_vec();
    b.extend_from_slice(content.as_bytes());
    Some(b)
}

/// Forward stream events to the webview. When the Ghostty snapshot has been
/// skipped, draw the screen and scrollback from `terminal.format` (vt) first;
/// output that arrives meanwhile waits in the channel, so order is kept.
///
/// That redraw is laid out for the size the server's terminal has: its cursor
/// is a row counted from the top of that screen. Written into a pane of another
/// height, the cursor lands rows away from the prompt, and the shell's next
/// redraw (PSReadLine, ConPTY) goes over the output. So the pane is told the
/// size first, from the stream's first message (a `resize`), as JSON on the
/// output channel: `{"cols", "rows", "redraw"}`, `redraw` true when the redraw
/// follows. The pane writes it at that size and only then fits itself again.
async fn pump_terminal(
    server: Arc<Server>,
    session_id: String,
    block_id: String,
    mut rx: mpsc::UnboundedReceiver<DataEvent>,
    on_output: Channel<InvokeResponseBody>,
    on_meta: Channel<Value>,
) {
    // Dev aid: REX4W_DUMP=<file> records every byte sent to xterm.
    let dump = std::env::var_os("REX4W_DUMP");
    let output = |b: Vec<u8>| {
        if let Some(p) = &dump {
            use std::io::Write;
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
                let _ = f.write_all(&b);
            }
        }
        let _ = on_output.send(InvokeResponseBody::Raw(b));
    };
    let mut skipped = None;
    let mut started = false;
    while let Some(ev) = rx.recv().await {
        match ev {
            // Drawn with the stream's first message, which comes right after it.
            DataEvent::SnapshotSkipped(bytes) => skipped = Some(bytes),
            DataEvent::Output(b) => output(b),
            DataEvent::Rex(v) => {
                if !started {
                    started = true;
                    let redraw = match skipped.take() {
                        Some(bytes) => redraw_screen(&server, &session_id, &block_id, bytes, &on_meta).await,
                        None => None,
                    };
                    if v["type"] == "resize" {
                        let start = json!({"cols": v["cols"], "rows": v["rows"], "redraw": redraw.is_some()});
                        let _ = on_output.send(InvokeResponseBody::Json(start.to_string()));
                    }
                    if let Some(b) = redraw {
                        output(b);
                    }
                }
                let _ = on_meta.send(v);
            }
            DataEvent::Reconnecting(reason) => {
                let _ = on_meta.send(json!({"type": "reconnecting", "reason": reason}));
            }
            DataEvent::Resumed => {
                let _ = on_meta.send(json!({"type": "resumed"}));
            }
            DataEvent::Closed(reason) => {
                let _ = on_meta.send(json!({"type": "closed", "reason": reason}));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    /// The calls a test terminal got.
    type Calls = Rc<RefCell<Vec<Value>>>;

    /// A terminal whose format result is `text`, given `part` bytes at a time (at a
    /// character boundary, as the server does). `eof`: whether blob_read sends eof.
    /// Every call is noted.
    fn terminal(
        text: &str,
        part: usize,
        eof: bool,
    ) -> (impl FnMut(&'static str, Value) -> std::future::Ready<Result<Value>>, Calls) {
        let calls = Calls::default();
        let seen = calls.clone();
        let text = text.to_string();
        let cut = move |from: usize| {
            let mut to = (from + part).min(text.len());
            while !text.is_char_boundary(to) {
                to -= 1;
            }
            (text[from..to].to_string(), to == text.len())
        };
        let call = move |method: &'static str, args: Value| {
            seen.borrow_mut().push(json!({"method": method, "args": args}));
            let r = match method {
                "com.superlogical.terminal.format" => {
                    let (content, all) = cut(0);
                    if all { json!({"content": content}) } else { json!({"content": content, "id": 7}) }
                }
                _ => {
                    assert_eq!(args["id"], 7);
                    let (data, end) = cut(args["offset"].as_u64().unwrap() as usize);
                    if eof { json!({"data": data, "eof": end}) } else { json!({"data": data}) }
                }
            };
            std::future::ready(Ok(r))
        };
        (call, calls)
    }

    #[tokio::test]
    async fn a_small_screen_comes_in_one_reply() {
        let (call, calls) = terminal("\x1b[31mred\x1b[0m\r\n$ ", 100, true);
        assert_eq!(format_in_parts(call, initial_screen_args()).await.unwrap(), "\x1b[31mred\x1b[0m\r\n$ ");
        let calls = calls.borrow();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0]["args"]["format"], "vt");
        assert_eq!(calls[0]["args"]["max_bytes"], PART_BYTES);
    }

    #[tokio::test]
    async fn a_large_screen_is_read_in_parts_from_where_it_ends() {
        // Two-byte characters, so offsets must count bytes, not characters.
        let text = "é line\r\n".repeat(500);
        let (call, calls) = terminal(&text, 999, true);
        assert_eq!(format_in_parts(call, initial_screen_args()).await.unwrap(), text);
        let calls = calls.borrow();
        assert!(calls.len() > 4, "{} calls", calls.len());
        let mut at = 0;
        for c in &calls[1..] {
            assert_eq!(c["method"], "com.superlogical.terminal.blob_read");
            assert!(c["args"]["offset"].as_u64().unwrap() > at, "offsets move on");
            at = c["args"]["offset"].as_u64().unwrap();
            assert!(text.is_char_boundary(at as usize));
        }
    }

    #[tokio::test]
    async fn an_empty_part_before_the_end_is_an_error() {
        // blob_read always says eof; without it an empty part would be read again for ever. Cut
        // short, the redraw would lack the screen and its cursor, so nothing is drawn instead.
        let text = "x".repeat(5000);
        let (call, _) = terminal(&text, 1000, false);
        let e = format_in_parts(call, initial_screen_args()).await.unwrap_err();
        assert!(format!("{e:#}").contains("gave nothing"), "{e:#}");
    }

    #[tokio::test]
    async fn a_result_the_server_no_longer_has_is_read_again() {
        // The server keeps only its latest few results: other panes' reads pushed this one out.
        let text = "y".repeat(3000);
        let (mut inner, _) = terminal(&text, 1000, true);
        let mut gone = 1;
        let call = move |method: &'static str, args: Value| {
            if method.ends_with("blob_read") && gone > 0 {
                gone -= 1;
                let e = anyhow!("not_found (404): no result 7").context("com.superlogical.terminal.blob_read failed");
                return std::future::ready(Err(e));
            }
            inner(method, args)
        };
        assert_eq!(format_in_parts(call, initial_screen_args()).await.unwrap(), text);
    }

    #[tokio::test]
    async fn a_result_gone_every_time_fails() {
        let mut formats = 0;
        let call = |method: &'static str, _: Value| {
            std::future::ready(if method.ends_with("format") {
                formats += 1;
                Ok(json!({"content": "x", "id": 7}))
            } else {
                Err(anyhow!("not_found (404): no result 7").context("com.superlogical.terminal.blob_read failed"))
            })
        };
        let e = format_in_parts(call, initial_screen_args()).await.unwrap_err();
        assert!(format!("{e:#}").contains("not_found"), "{e:#}");
        assert_eq!(formats, FORMAT_TRIES);
    }

    #[tokio::test]
    async fn an_endless_result_stops() {
        let mut n = 0;
        let call = |method: &'static str, _: Value| {
            n += 1;
            std::future::ready(Ok(if method.ends_with("format") {
                json!({"content": "x", "id": 7})
            } else {
                json!({"data": "x"})
            }))
        };
        assert!(format_in_parts(call, initial_screen_args()).await.is_err());
        assert_eq!(n, MAX_PARTS + 1);
    }
}
