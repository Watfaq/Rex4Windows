//! Finding and reaching other Rex servers: WSL distros, SSH hosts, and HTTP(S)
//! addresses, all without changing any server's configuration.
//!
//! - SSH works like the `rex` CLI: run `rex server start --json` over ssh to
//!   learn the server's Unix socket, then `ssh -N -L 127.0.0.1:<port>:<socket>`
//!   and talk HTTP to the forwarded port. Needs key-based login (BatchMode).
//! - WSL: run `rex server status|start --json` inside the distro, then bridge
//!   each connection's bytes to the socket through `wsl.exe` (socat, nc -U, or
//!   python3, whichever the distro has).

use crate::rex::transport::{CREATE_NO_WINDOW, Endpoint};
use anyhow::{Context, Result, anyhow, bail};
use futures_util::FutureExt;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::process::Command;

/// What an address string (as `rex -S` takes it) means.
#[derive(Clone, Debug, PartialEq)]
pub enum Address {
    Ssh(String),
    /// Candidates tried in order (a bare host name has several).
    Http(Vec<Endpoint>),
}

pub fn parse_address(s: &str) -> Result<Address> {
    let s = s.trim();
    if s.is_empty() {
        bail!("empty address");
    }
    if s.starts_with("ssh://") {
        return Ok(Address::Ssh(s.to_string()));
    }
    let (scheme, rest) = match s.split_once("://") {
        Some((sc, r)) => (Some(sc.to_ascii_lowercase()), r),
        None => (None, s),
    };
    let hostport = rest.split('/').next().unwrap_or(rest);
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(']') || hostport.starts_with('[') => match p.parse::<u16>() {
            Ok(p) => (h.trim_matches(['[', ']']).to_string(), Some(p)),
            Err(_) => (hostport.to_string(), None),
        },
        _ => (hostport.trim_matches(['[', ']']).to_string(), None),
    };
    if host.is_empty() {
        bail!("no host in {s}");
    }
    let ep = |port: u16, tls: bool| Endpoint::Tcp { host: host.clone(), port, tls };
    Ok(Address::Http(match scheme.as_deref() {
        Some("http") => vec![ep(port.unwrap_or(80), false)],
        Some("https") => vec![ep(port.unwrap_or(443), true)],
        // `rex -S host`: HTTPS 443, then HTTPS 7297, then HTTP 7297.
        None => match port {
            Some(p) => vec![ep(p, true), ep(p, false)],
            None => vec![ep(443, true), ep(7297, true), ep(7297, false)],
        },
        Some(other) => bail!("unsupported address scheme {other}:// (use ssh://, http:// or https://)"),
    }))
}

/// Pick the first candidate that completes a control WebSocket handshake.
pub fn probe_candidates(candidates: Vec<Endpoint>) -> impl Fn() -> BoxFuture<'static, Result<Endpoint>> {
    let chosen: Arc<Mutex<Option<Endpoint>>> = Arc::default();
    move || {
        let candidates = candidates.clone();
        let chosen = chosen.clone();
        async move {
            if let Some(ep) = chosen.lock().unwrap().clone() {
                return Ok(ep);
            }
            if candidates.len() == 1 {
                return Ok(candidates[0].clone());
            }
            let mut last = anyhow!("no address to try");
            for ep in candidates {
                match tokio::time::timeout(Duration::from_secs(6), ep.ws_connect("/api/control", "rex.control.v1"))
                    .await
                {
                    Ok(Ok(_ws)) => {
                        *chosen.lock().unwrap() = Some(ep.clone());
                        return Ok(ep);
                    }
                    Ok(Err(e)) => last = e,
                    Err(_) => last = anyhow!("timed out"),
                }
            }
            Err(last)
        }
        .boxed()
    }
}

fn no_window(cmd: &mut Command) -> &mut Command {
    cmd.creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null())
}

/// The Unix socket in `rex server status --json` / `start --json` output.
fn unix_socket(status: &Value) -> Option<String> {
    // Listeners give the plain path ("addresses"); the endpoint URL is percent-encoded
    // (macOS: unix:///Users/x/Library/Application%20Support/rex/server.sock).
    for l in status["listeners"].as_array().into_iter().flatten() {
        if l["transport"] == "unix" && l["admission"] != "login_server" {
            if let Some(a) = l["addresses"].get(0).and_then(Value::as_str) {
                return Some(a.to_string());
            }
        }
    }
    let mut eps: Vec<&str> = vec![];
    if let Some(e) = status["endpoint"].as_str() {
        eps.push(e);
    }
    for l in status["listeners"].as_array().into_iter().flatten() {
        if let Some(e) = l["endpoint"].as_str() {
            eps.push(e);
        }
    }
    eps.iter().find_map(|e| e.strip_prefix("unix://").map(percent_decode))
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() {
            let hex = |c: u8| (c as char).to_digit(16).unwrap() as u8;
            out.push(hex(b[i + 1]) * 16 + hex(b[i + 2]));
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Finds `rex` (PATH, then the usual install places: Rex for Mac keeps its CLI inside
/// the app bundle, which a non-interactive ssh shell doesn't have on PATH), then
/// starts or reads the server like the rex CLI does. No single quotes: it is sent
/// inside `sh -c '...'`.
const STATUS_SCRIPT: &str = r#"R=$(command -v rex 2>/dev/null); for c in "$HOME/.local/bin/rex" /usr/local/bin/rex /opt/homebrew/bin/rex "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex" "$HOME/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"; do [ -n "$R" ] && break; [ -x "$c" ] && R=$c; done; [ -n "$R" ] || { echo "rex not found on PATH, in ~/.local/bin, /usr/local/bin, /opt/homebrew/bin or /Applications/Rex.app" >&2; exit 127; }; case "${REX_AUTOSTART-}" in ""|1|t|T|true|TRUE|True) GODEBUG= "$R" server start --json;; *) GODEBUG= "$R" server status --json;; esac"#;

// ---------------------------------------------------------------- SSH

const SSH_OPTS: &[&str] = &["-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=5"];

/// A `prepare` for an `ssh://` server: (re)start the port forward when needed.
pub fn ssh_prepare(dest: String) -> impl Fn() -> BoxFuture<'static, Result<Endpoint>> {
    let forward: Arc<tokio::sync::Mutex<Option<(tokio::process::Child, u16)>>> = Arc::default();
    move || {
        let dest = dest.clone();
        let forward = forward.clone();
        async move {
            let mut fwd = forward.lock().await;
            if let Some((child, port)) = fwd.as_mut() {
                if child.try_wait()?.is_none() {
                    return Ok(Endpoint::Tcp { host: "127.0.0.1".into(), port: *port, tls: false });
                }
            }
            if crate::shutting_down() {
                bail!("Windows is shutting down");
            }
            let out = no_window(Command::new("ssh").args(["-T", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no"]))
                .args(SSH_OPTS)
                .args(["--", &dest, "sh", "-c", &format!("'{STATUS_SCRIPT}'")])
                .output()
                .await
                .context("could not run ssh (is OpenSSH installed?)")?;
            if !out.status.success() {
                bail!("{}", ssh_error(&dest, &String::from_utf8_lossy(&out.stderr)));
            }
            let status: Value = serde_json::from_slice(&out.stdout)
                .with_context(|| format!("reading the server status from {dest}"))?;
            let socket = unix_socket(&status).ok_or_else(|| anyhow!("{dest}: server has no Unix socket"))?;
            let port = {
                let l = std::net::TcpListener::bind("127.0.0.1:0")?;
                l.local_addr()?.port()
            };
            let mut child = no_window(Command::new("ssh").args([
                "-N",
                "-T",
                "-o",
                "ExitOnForwardFailure=yes",
                "-o",
                "StreamLocalBindUnlink=yes",
            ]))
            .args(SSH_OPTS)
            .args(["-L", &format!("127.0.0.1:{port}:{socket}"), "--", &dest])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .context("could not start ssh")?;
            crate::childjob::adopt(&child);
            // Wait for the forward to accept connections.
            for _ in 0..100 {
                if let Some(st) = child.try_wait()? {
                    let mut err = String::new();
                    if let Some(mut e) = child.stderr.take() {
                        use tokio::io::AsyncReadExt;
                        let _ = e.read_to_string(&mut err).await;
                    }
                    bail!("port forward: {} ({st})", ssh_error(&dest, &err));
                }
                if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
                    *fwd = Some((child, port));
                    return Ok(Endpoint::Tcp { host: "127.0.0.1".into(), port, tls: false });
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            bail!("ssh port forward to {dest} didn't come up")
        }
        .boxed()
    }
}

/// Turns ssh's stderr into something a person can act on.
fn ssh_error(dest: &str, stderr: &str) -> String {
    let e = stderr.trim();
    let host = dest.trim_start_matches("ssh://");
    if e.contains("Host key verification failed") {
        format!("{host}: host key not trusted yet. Run `ssh {host}` once in a terminal and accept the key, then reconnect.")
    } else if e.contains("Permission denied") {
        format!("{host}: login refused. Rex4Windows needs key login without a prompt (ssh-agent or a key without passphrase): {e}")
    } else if e.contains("rex not found") || e.contains("rex: command not found") {
        format!("{host}: Rex is not installed there (or not where it can be found): {e}")
    } else {
        format!("ssh {host}: {e}")
    }
}

// ---------------------------------------------------------------- WSL

#[derive(Clone, Debug, Serialize)]
pub struct WslDistro {
    pub name: String,
    pub running: bool,
    /// Path of a running Rex server's Unix socket in the distro, if any.
    pub rex_socket: Option<String>,
    /// `rex` is installed (found on PATH) in the distro.
    pub rex_installed: bool,
}

/// `wsl.exe` prints UTF-16LE.
fn decode_wsl(b: &[u8]) -> String {
    if b.len() >= 2 && b.len() % 2 == 0 && b.iter().skip(1).step_by(2).all(|&x| x == 0) {
        let u: Vec<u16> = b.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&u)
    } else {
        String::from_utf8_lossy(b).into_owned()
    }
}

pub(crate) async fn wsl_list(args: &[&str]) -> Vec<String> {
    match no_window(&mut Command::new("wsl.exe")).args(args).output().await {
        Ok(o) if o.status.success() => decode_wsl(&o.stdout)
            .lines()
            .map(|l| l.trim().trim_matches('\0').to_string())
            .filter(|l| !l.is_empty())
            .collect(),
        _ => vec![],
    }
}

const WSL_PATH: &str = r#"PATH="$HOME/.local/bin:$HOME/bin:/usr/local/bin:$PATH""#;

/// Installed distros; for running ones, whether Rex is there and running.
/// Stopped distros aren't started.
pub async fn wsl_distros() -> Vec<WslDistro> {
    let all = wsl_list(&["-l", "-q"]).await;
    let running = wsl_list(&["-l", "--running", "-q"]).await;
    let mut out = vec![];
    for name in all {
        if name.starts_with("docker-desktop") {
            continue;
        }
        let is_running = running.contains(&name);
        let mut d = WslDistro { name: name.clone(), running: is_running, rex_socket: None, rex_installed: false };
        if is_running {
            let script = format!("{WSL_PATH}; command -v rex >/dev/null 2>&1 || exit 3; rex server status --json");
            if let Ok(Ok(o)) = tokio::time::timeout(
                Duration::from_secs(10),
                no_window(&mut Command::new("wsl.exe")).args(["-d", &name, "--", "sh", "-lc", &script]).output(),
            )
            .await
            {
                d.rex_installed = o.status.code() != Some(3);
                if o.status.success() {
                    d.rex_socket = serde_json::from_slice::<Value>(&o.stdout).ok().as_ref().and_then(unix_socket);
                }
            }
        }
        out.push(d);
    }
    out
}

/// Bridge stdin/stdout to a Unix socket, with whatever the distro has.
const BRIDGE: &str = r#"S="$1"
if command -v socat >/dev/null 2>&1; then exec socat - "UNIX-CONNECT:$S"; fi
if nc -h 2>&1 | grep -q -- '-U'; then exec nc -U "$S"; fi
if command -v python3 >/dev/null 2>&1; then exec python3 -c '
import os, socket, sys, threading
s = socket.socket(socket.AF_UNIX); s.connect(sys.argv[1])
def up():
    while True:
        d = os.read(0, 65536)
        if not d: break
        s.sendall(d)
    s.shutdown(socket.SHUT_WR)
threading.Thread(target=up, daemon=True).start()
while True:
    d = s.recv(65536)
    if not d: break
    os.write(1, d)
' "$S"; fi
echo "no socat, nc -U or python3 in this distro" >&2; exit 1"#;

/// A `prepare` for a WSL distro's server: start it if needed (as `rex`
/// does by default) and bridge to its socket through wsl.exe.
pub fn wsl_prepare(distro: String) -> impl Fn() -> BoxFuture<'static, Result<Endpoint>> {
    move || {
        let distro = distro.clone();
        async move {
            let script = format!("{WSL_PATH}; {STATUS_SCRIPT}");
            let o = no_window(&mut Command::new("wsl.exe"))
                .args(["-d", &distro, "--", "sh", "-lc", &script])
                .output()
                .await
                .context("could not run wsl.exe")?;
            if !o.status.success() {
                bail!("rex in {distro}: {}", String::from_utf8_lossy(&o.stderr).trim());
            }
            let status: Value = serde_json::from_slice(&o.stdout).context("reading rex server status")?;
            let socket = unix_socket(&status).ok_or_else(|| anyhow!("{distro}: server has no Unix socket"))?;
            Ok(Endpoint::Stdio {
                program: "wsl.exe".into(),
                args: ["-d", &distro, "--", "sh", "-c", BRIDGE, "sh", &socket].map(String::from).to_vec(),
            })
        }
        .boxed()
    }
}

// ---------------------------------------------------------------- saved

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SavedServer {
    pub label: String,
    pub address: String,
}

pub fn load_saved(path: &std::path::Path) -> Vec<SavedServer> {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save(path: &std::path::Path, list: &[SavedServer]) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(list)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tcp(h: &str, p: u16, tls: bool) -> Endpoint {
        Endpoint::Tcp { host: h.into(), port: p, tls }
    }

    #[test]
    fn addresses() {
        assert_eq!(parse_address("ssh://me@box").unwrap(), Address::Ssh("ssh://me@box".into()));
        assert_eq!(parse_address("http://10.0.0.2:7297").unwrap(), Address::Http(vec![tcp("10.0.0.2", 7297, false)]));
        assert_eq!(parse_address("https://studio.ts.net").unwrap(), Address::Http(vec![tcp("studio.ts.net", 443, true)]));
        assert_eq!(
            parse_address("studio").unwrap(),
            Address::Http(vec![tcp("studio", 443, true), tcp("studio", 7297, true), tcp("studio", 7297, false)])
        );
        assert!(parse_address("unix:///tmp/rex.sock").is_err());
    }

    #[test]
    fn wsl_utf16() {
        let b: Vec<u8> = "Debian\r\n".encode_utf16().flat_map(|c| c.to_le_bytes()).collect();
        assert_eq!(decode_wsl(&b), "Debian\r\n");
    }

    #[test]
    fn finds_unix_socket() {
        let v = serde_json::json!({"endpoint": "unix:///run/user/1000/rex.sock"});
        assert_eq!(unix_socket(&v).as_deref(), Some("/run/user/1000/rex.sock"));
        // macOS: a space in the path, percent-encoded in the endpoint URL.
        let mac = "unix:///Users/y/Library/Application%20Support/rex/server.sock";
        let v = serde_json::json!({"endpoint": mac});
        assert_eq!(unix_socket(&v).as_deref(), Some("/Users/y/Library/Application Support/rex/server.sock"));
        let v = serde_json::json!({"endpoint": mac, "listeners": [
            {"endpoint": "login-server:///x.sock", "addresses": ["/x.sock"], "transport": "unix", "admission": "login_server"},
            {"endpoint": mac, "addresses": ["/Users/y/Library/Application Support/rex/server.sock"], "transport": "unix", "admission": "peer_credentials"}]});
        assert_eq!(unix_socket(&v).as_deref(), Some("/Users/y/Library/Application Support/rex/server.sock"));
    }

    #[test]
    fn ssh_errors() {
        assert!(ssh_error("ssh://a@b", "Host key verification failed.\r\n").contains("ssh a@b"));
        assert!(ssh_error("ssh://a@b", "sh: rex: command not found").contains("not installed"));
    }
}
