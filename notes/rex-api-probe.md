# Rex server API probe (2026-12-06)

Probed against the local server on this machine. Nothing persistent was changed.

## Environment

- `rex version`: rex 1.0.1 (commit fd6318a2, built 2026-12-03), API revision 31 (supports 0 to 31)
- Binary: `C:\Program Files\Rex Server\rex.exe` (`rex --version` is not a flag; use `rex version`)
- Server endpoint: `npipe:////./pipe/rex-<SID>`, listener `named_pipe`, auth `peer_credentials`
- Server log: `%LOCALAPPDATA%\rex\servers\<hash>.log`

## Transport (from the server log + docs)

The server speaks HTTP. Over the named pipe (or a TCP `--extra-listen`) it serves:

| Path | Kind | Notes |
|---|---|---|
| `GET /api/control` | WebSocket upgrade (101), subprotocol `rex.control.v1` | JSON request/response + events. Log shows `request_id=control-1, control-2, ...` and `netapi_method=...` per call, so requests carry an id and a method name. |
| `GET /api/data` | WebSocket upgrade (101) | Per-block data stream. Client sends a HELLO with a one-time ticket from `data.connect`; server may answer REJECT (0x01 bad ticket, 0x07 subprotocol mismatch). Subprotocols: `rex.data.terminal.v1`, `rex.data.bytes.v1`. Closes with 1008 if data ref / subprotocol unsupported. |
| `GET /api/help` | plain HTTP JSON | Same document as `help.all`, plus an `http` field. `/llms.txt` gives it as Markdown. |

Identity is taken from the connection (Windows peer SID on the pipe; TCP is `anonymous` unless Tailscale). There is no token auth. Local-only methods (`server.stop`, pairing, tailscale, config_reload) are refused (403) over TCP.

### Opening the named pipe

The pipe client must allow impersonation. Node's `net.connect` opens it anonymously and gets
`403 {"error":"connection was not classified by its listener"}`. .NET `NamedPipeClientStream`
with `TokenImpersonationLevel.Impersonation` works (200 OK). In Rust: tokio
`ClientOptions::new().security_qos_flags(SECURITY_IDENTIFICATION or SECURITY_IMPERSONATION)`.
No server config change is needed.

### The full wire protocol is in the server's own /llms.txt

`GET /llms.txt` over the pipe returns the complete protocol doc (`/api/help` has the same
as JSON). Key points, in our words:

**Control (`/api/control`, subprotocol `rex.control.v1`)**: one JSON object per text message.
Client sends `{"type":"hello",...}` within 5 s (under 512 bytes, uncompressed); server replies
with a welcome carrying `client.id` + `reconnect_token`. Then
`{"type":"request","id":"1","method":"session.create","payload":{...}}` ->
`{"type":"response","id":"1","seq":0,"payload":{...}}`; events carry `seq`. Keepalive pings;
reconnect by sending the token in a new hello (`resumed: true`).

**Data (`/api/data`)**: binary handshake, integers little-endian:
- HELLO 17 B: `0x01` + 16-byte ticket (base64url-decoded from `data.connect`)
- RESUME 25 B: `0x02` + 16-byte reconnect token + u64 stream bytes received
- WELCOME 32 B: `0x81` + 16-byte reconnect token + 3 zero bytes + u32 resume window ms + u64 channel nonce
- REJECT 2 B: `0x82` + reason (0x01 bad ticket ... 0x07 subprotocol mismatch)
After WELCOME every binary message is stream bytes (1..64 KiB chunks, boundaries meaningless).
Server keeps a dropped stream 60 s for RESUME.

**Terminal stream (`rex.data.terminal.v1`)**: starts with a snapshot in *Ghostty's snapshot
format*, then raw program output. Rex messages are inline APC sequences
`ESC _ rex1;<nonce>;<json> ESC \` with `type` = `resize` (cols/rows/cell px/owner), `theme`
(fg/bg/cursor/palette/scheme), `child_exited`. Skip ones whose nonce doesn't match.
Input goes over the control connection (`block.event`, `client.key`, terminal `write`);
size via `com.superlogical.terminal.resize`.

Open question: whether xterm.js renders the Ghostty snapshot correctly. Needs a test.
Fallback: draw the initial screen from `com.superlogical.terminal.format` (escape-sequence
output), then append the live stream.

## Key methods for a GUI client

- `session.bootstrap` — first call on a new control connection: subscribe to events, list sessions, attach; can also issue up to 8 `data_tickets`.
- `session.attach` / `session.view` — window/layout/block tree; apply `view`, then events with `seq` > response `seq`. Events are gap-free; server drops the connection if >8 MiB behind.
- `data.connect {session_id, block_id, data_ref_id:"terminal", subprotocol:"rex.data.terminal.v1"}` → `{ticket, expires_in_ms}`.
- `block.event` — key / paste / mouse / wheel / focus input to a block.
- `client.key` — key via Lua keybindings first (so the user's keymap works).
- `com.superlogical.terminal.resize` (via `block.method`) — request cols/rows.
- `session.new_window`, `session.new_split`, `session.close_window`, focus/zoom/resize methods for layout.

## Reference

The raw API dumps used during probing (`rex api list`, `rex api describe`, `GET /api/help`,
`GET /llms.txt`) are Superlogical's documentation and are not redistributed here. Get them
from your own server (`rex api list`, or `/api/help` and `/llms.txt` on its listener) or from
<https://www.superlogical.com/rex/docs>. See also `protocol.md`.
