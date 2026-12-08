//! Data connections: `/api/data`, subprotocol `rex.data.terminal.v1`.
//!
//! Handshake (integers little-endian):
//!   HELLO   17 B  0x01 + 16-byte ticket
//!   WELCOME 32 B  0x81 + 16-byte reconnect token + 3 zero bytes + u32 resume ms + u64 nonce
//!   REJECT   2 B  0x82 + reason
//! After WELCOME every binary message is stream bytes. Rex's own messages are
//! APC sequences `ESC _ rex1;<nonce>;<json> ESC \` inside the stream.
//!
//! A terminal stream starts with a snapshot in Ghostty's binary snapshot
//! format (magic `GHOSTSNP`), which xterm.js can't read. The first `resize`
//! message follows it, so everything before that is the snapshot.

use super::transport::{Endpoint, Ws};
use anyhow::{Context, Result, bail};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Notify;
use tokio::sync::mpsc::UnboundedSender;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

pub const TERMINAL_SUBPROTOCOL: &str = "rex.data.terminal.v1";
const SNAPSHOT_MAGIC: &[u8] = b"GHOSTSNP";

#[derive(Debug)]
pub enum DataEvent {
    /// The Ghostty snapshot has been skipped (its size in bytes). Draw the
    /// initial screen another way, e.g. `com.superlogical.terminal.format`.
    SnapshotSkipped(usize),
    /// Terminal bytes, with Rex's own APC messages removed.
    Output(Vec<u8>),
    /// A Rex message from the stream: `resize`, `theme`, `child_exited`, ...
    Rex(Value),
    /// The connection dropped; trying to RESUME the stream.
    Reconnecting(String),
    /// The stream continues on a new connection, with nothing lost.
    Resumed,
    /// The stream ended for good. Open a new one with a new ticket.
    Closed(String),
}

pub struct Welcome {
    pub reconnect_token: [u8; 16],
    pub resume_ms: u32,
    pub nonce: u64,
}

fn reject_reason(code: u8) -> &'static str {
    match code {
        0x01 => "ticket unknown, expired, used, or not yours",
        0x02 => "this client already has a connection to that data source",
        0x03 => "stream not available (block closed?)",
        0x04 => "limit reached, try later",
        0x05 => "handshake malformed or too slow",
        0x06 => "server failed",
        0x07 => "ticket issued for a different subprotocol",
        _ => "unknown reason",
    }
}

enum Handshake {
    Hello([u8; 16]),
    Resume { token: [u8; 16], received: u64 },
}

#[derive(Debug)]
enum HandshakeError {
    /// The server answered with REJECT: don't retry this handshake.
    Rejected(u8),
    /// Couldn't connect or the connection broke: may retry.
    Io(anyhow::Error),
}

async fn handshake(endpoint: &Endpoint, h: &Handshake) -> Result<(Ws, Welcome), HandshakeError> {
    let mut ws = endpoint
        .ws_connect("/api/data", TERMINAL_SUBPROTOCOL)
        .await
        .map_err(HandshakeError::Io)?;
    let msg = match h {
        Handshake::Hello(ticket) => [&[0x01u8][..], ticket].concat(),
        Handshake::Resume { token, received } => {
            [&[0x02u8][..], token, &received.to_le_bytes()].concat()
        }
    };
    ws.send(Message::binary(msg)).await.map_err(|e| HandshakeError::Io(e.into()))?;
    loop {
        match ws.next().await {
            Some(Ok(Message::Binary(b))) => {
                return match b.first() {
                    Some(0x81) if b.len() >= 32 => {
                        let mut reconnect_token = [0u8; 16];
                        reconnect_token.copy_from_slice(&b[1..17]);
                        Ok((
                            ws,
                            Welcome {
                                reconnect_token,
                                resume_ms: u32::from_le_bytes(b[20..24].try_into().unwrap()),
                                nonce: u64::from_le_bytes(b[24..32].try_into().unwrap()),
                            },
                        ))
                    }
                    Some(0x82) => Err(HandshakeError::Rejected(b.get(1).copied().unwrap_or(0))),
                    _ => Err(HandshakeError::Io(anyhow::anyhow!(
                        "unexpected handshake message ({} bytes)",
                        b.len()
                    ))),
                };
            }
            Some(Ok(Message::Close(f))) => {
                return Err(HandshakeError::Io(anyhow::anyhow!("closed during handshake: {f:?}")));
            }
            Some(Ok(_)) => {}
            Some(Err(e)) => return Err(HandshakeError::Io(e.into())),
            None => return Err(HandshakeError::Io(anyhow::anyhow!("ended during handshake"))),
        }
    }
}

enum End {
    /// The stream is over (close 1000, block gone, ...).
    Ended(String),
    /// The connection broke; the stream may be resumed.
    Dropped(String),
}

/// Open a terminal data connection with a ticket from `data.connect` and send
/// its events to `tx` until it ends, resuming it after drops. Always finishes
/// with `Closed`. `sever` simulates a dropped connection (for testing).
pub async fn run_terminal(
    endpoint: Endpoint,
    ticket_b64: String,
    tx: UnboundedSender<DataEvent>,
    sever: Arc<Notify>,
) {
    let reason = match stream_terminal(&endpoint, &ticket_b64, &tx, &sever).await {
        Ok(reason) => reason,
        Err(e) => format!("{e:#}"),
    };
    let _ = tx.send(DataEvent::Closed(reason));
}

async fn stream_terminal(
    endpoint: &Endpoint,
    ticket_b64: &str,
    tx: &UnboundedSender<DataEvent>,
    sever: &Notify,
) -> Result<String> {
    let ticket: [u8; 16] = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(ticket_b64.trim_end_matches('='))
        .context("ticket is not base64url")?
        .try_into()
        .map_err(|t: Vec<u8>| anyhow::anyhow!("ticket is {} bytes, expected 16", t.len()))?;

    let (mut ws, welcome) = match handshake(endpoint, &Handshake::Hello(ticket)).await {
        Ok(r) => r,
        Err(HandshakeError::Rejected(c)) => {
            bail!("data connection rejected: 0x{c:02x} {}", reject_reason(c))
        }
        Err(HandshakeError::Io(e)) => return Err(e),
    };
    let mut token = welcome.reconnect_token;
    let resume_window = Duration::from_millis(welcome.resume_ms.max(1000) as u64);
    let mut filter = ApcFilter::new(welcome.nonce);
    let mut snap = SnapshotSkipper::default();
    // Stream bytes used so far, across every connection, for RESUME.
    let mut received: u64 = 0;

    loop {
        let end = loop {
            tokio::select! {
                _ = sever.notified() => break End::Dropped("severed for testing".into()),
                m = ws.next() => match m {
                    Some(Ok(Message::Binary(b))) => {
                        received += b.len() as u64;
                        for piece in filter.push(&b) {
                            for ev in snap.feed(piece) {
                                if tx.send(ev).is_err() {
                                    return Ok("receiver dropped".into());
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Close(f))) => {
                        let resumable = f.as_ref().is_some_and(|f| {
                            f.code == CloseCode::Away && f.reason.as_str() == "keepalive timeout"
                        });
                        let why = format!("closed: {f:?}");
                        break if resumable { End::Dropped(why) } else { End::Ended(why) };
                    }
                    Some(Ok(_)) => {}
                    Some(Err(e)) => break End::Dropped(format!("error: {e}")),
                    None => break End::Dropped("connection ended without a close frame".into()),
                }
            }
        };
        let why = match end {
            End::Ended(why) => return Ok(why),
            End::Dropped(why) => why,
        };
        drop(ws);
        let _ = tx.send(DataEvent::Reconnecting(why.clone()));

        // RESUME until the server's window runs out.
        let deadline = Instant::now() + resume_window;
        let mut delay = Duration::from_millis(250);
        ws = loop {
            match handshake(endpoint, &Handshake::Resume { token, received }).await {
                Ok((ws, w)) => {
                    token = w.reconnect_token;
                    break ws;
                }
                Err(HandshakeError::Rejected(c)) => {
                    bail!("resume refused: 0x{c:02x} {}", reject_reason(c))
                }
                Err(HandshakeError::Io(e)) => {
                    if Instant::now() + delay > deadline {
                        bail!("could not resume within {resume_window:?}: {e:#} (dropped: {why})");
                    }
                    tokio::time::sleep(delay).await;
                    delay = (delay * 2).min(Duration::from_secs(5));
                }
            }
        };
        let _ = tx.send(DataEvent::Resumed);
    }
}
/// Drops the leading Ghostty snapshot: every output byte before the first Rex
/// message, if the stream starts with the snapshot magic.
#[derive(Default)]
struct SnapshotSkipper {
    done: bool,
    seen: Vec<u8>,
}

impl SnapshotSkipper {
    fn feed(&mut self, piece: Piece) -> Vec<DataEvent> {
        if self.done {
            return vec![piece.into()];
        }
        match piece {
            Piece::Out(b) => {
                self.seen.extend_from_slice(&b);
                let n = self.seen.len().min(SNAPSHOT_MAGIC.len());
                if self.seen[..n] != SNAPSHOT_MAGIC[..n] {
                    // Not a snapshot after all: pass everything through.
                    self.done = true;
                    return vec![DataEvent::Output(std::mem::take(&mut self.seen))];
                }
                vec![]
            }
            Piece::Msg(v) => {
                self.done = true;
                let skipped = std::mem::take(&mut self.seen).len();
                vec![DataEvent::SnapshotSkipped(skipped), DataEvent::Rex(v)]
            }
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Piece {
    Out(Vec<u8>),
    Msg(Value),
}

impl From<Piece> for DataEvent {
    fn from(p: Piece) -> Self {
        match p {
            Piece::Out(b) => DataEvent::Output(b),
            Piece::Msg(v) => DataEvent::Rex(v),
        }
    }
}

/// Removes `ESC _ rex1;<nonce>;<json> ESC \` from a byte stream that may split
/// anywhere, returning output and messages in stream order. Other APC
/// sequences, and rex1 ones with a wrong nonce (printed by a program), pass
/// through unchanged.
pub struct ApcFilter {
    prefix: Vec<u8>,
    state: State,
    body: Vec<u8>,
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    Normal,
    Esc,
    Apc,
    ApcEsc,
}

const MAX_APC: usize = 4 << 20;

impl ApcFilter {
    pub fn new(nonce: u64) -> Self {
        Self { prefix: format!("rex1;{nonce};").into_bytes(), state: State::Normal, body: Vec::new() }
    }

    pub fn push(&mut self, input: &[u8]) -> Vec<Piece> {
        let mut pieces = Vec::new();
        let mut out = Vec::with_capacity(input.len());
        for &b in input {
            match self.state {
                State::Normal => {
                    if b == 0x1b {
                        self.state = State::Esc;
                    } else {
                        out.push(b);
                    }
                }
                State::Esc => match b {
                    b'_' => {
                        self.state = State::Apc;
                        self.body.clear();
                    }
                    0x1b => out.push(0x1b),
                    _ => {
                        out.extend_from_slice(&[0x1b, b]);
                        self.state = State::Normal;
                    }
                },
                State::Apc => {
                    if b == 0x1b {
                        self.state = State::ApcEsc;
                    } else {
                        self.body.push(b);
                        if self.body.len() > MAX_APC {
                            // Unterminated: give up on it and pass it through.
                            out.extend_from_slice(b"\x1b_");
                            out.append(&mut self.body);
                            self.state = State::Normal;
                        }
                    }
                }
                State::ApcEsc => match b {
                    b'\\' => {
                        let msg = self
                            .body
                            .strip_prefix(self.prefix.as_slice())
                            .and_then(|rest| serde_json::from_slice::<Value>(rest).ok());
                        match msg {
                            Some(v) => {
                                if !out.is_empty() {
                                    pieces.push(Piece::Out(std::mem::take(&mut out)));
                                }
                                pieces.push(Piece::Msg(v));
                            }
                            None => {
                                out.extend_from_slice(b"\x1b_");
                                out.extend_from_slice(&self.body);
                                out.extend_from_slice(b"\x1b\\");
                            }
                        }
                        self.body.clear();
                        self.state = State::Normal;
                    }
                    0x1b => self.body.push(0x1b),
                    _ => {
                        self.body.extend_from_slice(&[0x1b, b]);
                        self.state = State::Apc;
                    }
                },
            }
        }
        if !out.is_empty() {
            pieces.push(Piece::Out(out));
        }
        pieces
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Run chunks through the filter and merge adjacent output pieces.
    fn run(f: &mut ApcFilter, chunks: &[&[u8]]) -> Vec<Piece> {
        let mut merged: Vec<Piece> = Vec::new();
        for c in chunks {
            for p in f.push(c) {
                match (merged.last_mut(), p) {
                    (Some(Piece::Out(a)), Piece::Out(b)) => a.extend(b),
                    (_, p) => merged.push(p),
                }
            }
        }
        merged
    }

    #[test]
    fn strips_rex_message_split_anywhere_keeping_order() {
        let s = b"ab\x1b[31mc\x1b_rex1;42;{\"type\":\"resize\",\"cols\":80}\x1b\\de";
        for split in 0..s.len() {
            let mut f = ApcFilter::new(42);
            let p = run(&mut f, &[&s[..split], &s[split..]]);
            assert_eq!(
                p,
                vec![
                    Piece::Out(b"ab\x1b[31mc".to_vec()),
                    Piece::Msg(serde_json::json!({"type": "resize", "cols": 80})),
                    Piece::Out(b"de".to_vec()),
                ],
                "split at {split}"
            );
        }
    }

    #[test]
    fn passes_wrong_nonce_and_other_apc() {
        let s = b"\x1b_rex1;7;{}\x1b\\\x1b_Gq=1\x1b\\x";
        let mut f = ApcFilter::new(42);
        assert_eq!(run(&mut f, &[s]), vec![Piece::Out(s.to_vec())]);
    }

    #[test]
    fn skips_snapshot_until_first_message() {
        let mut s = SnapshotSkipper::default();
        assert!(s.feed(Piece::Out(b"GHOST".to_vec())).is_empty());
        assert!(s.feed(Piece::Out(b"SNP\x01\x00binary".to_vec())).is_empty());
        let ev = s.feed(Piece::Msg(serde_json::json!({"type": "resize"})));
        assert!(matches!(ev[0], DataEvent::SnapshotSkipped(16)));
        assert!(matches!(ev[1], DataEvent::Rex(_)));
        assert!(matches!(s.feed(Piece::Out(b"x".to_vec()))[0], DataEvent::Output(_)));
    }

    #[test]
    fn no_snapshot_passes_through() {
        let mut s = SnapshotSkipper::default();
        let ev = s.feed(Piece::Out(b"hello".to_vec()));
        assert!(matches!(&ev[0], DataEvent::Output(b) if b == b"hello"));
    }
}
