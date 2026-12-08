# How Rex4Windows talks to Rex

A short summary, in our own words, of the parts of the Rex server API this client uses.
The authoritative reference is Superlogical's documentation: <https://www.superlogical.com/rex/docs>.
A running server also documents its own API: `GET /api/help` returns it as JSON and
`GET /llms.txt` as Markdown (over the same pipe or HTTP listener the client uses).

## Transports

Every connection is HTTP with a WebSocket upgrade; only the way bytes get to the server differs
(`src-tauri/src/rex/transport.rs`, `src-tauri/src/discovery.rs`):

- **Named pipe** (This PC): the local server listens on `\\.\pipe\rex-<user SID>`. The server
  identifies the caller from the pipe, so the client has to open it with impersonation allowed
  (`SECURITY_IDENTIFICATION`); an anonymous open is refused. `REX_PIPE` overrides the pipe name.
- **HTTP / HTTPS**: a server started with `--extra-listen http://host:port` (or behind TLS).
  Remote callers are anonymous unless the server allows otherwise, and some local-only methods
  (stopping the server, reloading config, pairing) are refused over TCP.
- **SSH**: like the `rex` CLI, the client runs `rex server start --json` on the remote host over
  `ssh` (key login, no prompts), then forwards the server's Unix socket with `ssh -L`.
- **WSL**: a distro's own Rex server, reached through `wsl.exe` and a small socket bridge.

## Control connection: `/api/control`

One WebSocket per server (subprotocol `rex.control.v1`), JSON text messages
(`src-tauri/src/rex/control.rs`):

1. The client sends a `hello`; the server answers with a `welcome` that carries the client id
   and a reconnect token.
2. Requests are `{type: "request", id, method, payload}` and get a `response` with the same id.
   Methods are things like `session.create`, `session.attach`, `session.new_split`,
   `client.key`, `block.event`, or block methods such as `com.superlogical.terminal.resize`.
3. Events (session view changes, program status, process changes, clients joining) arrive on the
   same socket with a sequence number. After attaching, the client applies the returned view and
   then every event newer than the response's sequence, so nothing is missed or applied twice.
4. If the socket drops, a new `hello` with the reconnect token resumes the same client. If the
   server has forgotten it, the client re-attaches its sessions and redraws.

Keyboard input goes through `client.key` so the server's own key bindings apply first; pastes and
IME text go through `block.event`.

## Data connections: `/api/data`

Terminal output streams over a separate WebSocket per pane (`src-tauri/src/rex/data.rs`):

1. The client asks for a one-time ticket on the control connection (`data.connect`).
2. It opens `/api/data`, sends a short binary hello with the ticket, and gets a welcome with a
   stream reconnect token.
3. After that every binary message is raw terminal output. The stream starts with a snapshot of
   the screen, then live output. Small in-band messages (resize, theme, child exit) are carried as
   APC escape sequences tagged with a per-stream nonce; the client strips them before the bytes
   reach xterm.js.
4. A dropped stream can be resumed for a short while by sending the reconnect token and the
   number of bytes already received.

## Program status

Programs report what they are doing (working, waiting for input, done, failed) with the OSC 7501
escape sequence; the server keeps the records and sends `program_status_changed` events. The
client shows them on panes, tabs, sessions, the tray and the agent dashboard. Rex's docs describe
the sequence under "Program status".

## Undo

Closing a pane, tab or session asks the server to keep it for a while (`undoable: true`);
`client.undo_close` brings the most recent one back. Ctrl+Shift+T maps to it.

## Notes

- `rex-api-probe.md`: what we observed while probing a local server (Rex 1.0.1).
- `autotest-f-init.lua`: the throwaway server config one of the self-tests uses.
