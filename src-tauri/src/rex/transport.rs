//! How to reach a Rex server, and WebSockets over that.
//!
//! - `LocalPipe`: the Windows server's named pipe `\\.\pipe\rex-<SID>`.
//! - `Tcp`: `http://host:port` or `https://host:port` (TLS), e.g. a server's
//!   `--extra-listen`, a tailnet address, or an SSH port forward.
//! - `Stdio`: a program whose stdin/stdout is a byte pipe to the server, e.g.
//!   `wsl.exe` running a Unix-socket bridge inside a distro. One process per
//!   WebSocket.

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::pin::Pin;
use std::task::{Context as TaskCx, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::windows::named_pipe::ClientOptions;
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, client_async_tls,
    tungstenite::{client::IntoClientRequest, http::HeaderValue},
};

pub trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
pub type BoxIo = Box<dyn Io>;
pub type Ws = WebSocketStream<MaybeTlsStream<BoxIo>>;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Endpoint {
    LocalPipe {
        /// Full pipe name; `None` means this user's default `\\.\pipe\rex-<SID>`.
        name: Option<String>,
    },
    Tcp {
        host: String,
        port: u16,
        tls: bool,
    },
    Stdio {
        program: String,
        args: Vec<String>,
    },
}

/// `SECURITY_IMPERSONATION` from winbase.h. The server identifies the caller by
/// impersonating it, so the pipe must be opened with at least this level
/// (Node's default anonymous level gets "connection was not classified").
const SECURITY_IMPERSONATION: u32 = 2 << 16;
const ERROR_PIPE_BUSY: i32 = 231;
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

impl Endpoint {
    pub fn local() -> Self {
        Endpoint::LocalPipe { name: None }
    }

    /// Host for the HTTP `Host` header and TLS name.
    fn host(&self) -> &str {
        match self {
            Endpoint::Tcp { host, .. } => host,
            _ => "localhost",
        }
    }

    fn tls(&self) -> bool {
        matches!(self, Endpoint::Tcp { tls: true, .. })
    }

    pub async fn open(&self) -> Result<BoxIo> {
        match self {
            Endpoint::LocalPipe { name } => {
                let name = match name {
                    Some(n) => n.clone(),
                    None => default_pipe_name()?,
                };
                for _ in 0..100 {
                    match ClientOptions::new().security_qos_flags(SECURITY_IMPERSONATION).open(&name) {
                        Ok(c) => return Ok(Box::new(c)),
                        Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                            tokio::time::sleep(Duration::from_millis(20)).await;
                        }
                        Err(e) => {
                            return Err(e).with_context(|| {
                                format!("could not open {name}; is the Rex server running? (`rex server status`)")
                            });
                        }
                    }
                }
                bail!("{name} stayed busy")
            }
            Endpoint::Tcp { host, port, .. } => {
                let s = tokio::time::timeout(
                    Duration::from_secs(10),
                    tokio::net::TcpStream::connect((host.as_str(), *port)),
                )
                .await
                .with_context(|| format!("timed out connecting to {host}:{port}"))?
                .with_context(|| format!("could not connect to {host}:{port}"))?;
                s.set_nodelay(true)?;
                Ok(Box::new(s))
            }
            Endpoint::Stdio { program, args } => {
                let mut cmd = tokio::process::Command::new(program);
                cmd.args(args)
                    .stdin(std::process::Stdio::piped())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::null())
                    .kill_on_drop(true)
                    .creation_flags(CREATE_NO_WINDOW);
                let mut child = cmd.spawn().with_context(|| format!("could not start {program}"))?;
                crate::childjob::adopt(&child);
                let stdout = child.stdout.take().unwrap();
                let stdin = child.stdin.take().unwrap();
                Ok(Box::new(ChildIo { _child: child, rd: stdout, wr: stdin }))
            }
        }
    }

    /// Open a WebSocket at `path` (e.g. `/api/control`) with a subprotocol.
    pub async fn ws_connect(&self, path: &str, subprotocol: &'static str) -> Result<Ws> {
        let io = self.open().await?;
        let scheme = if self.tls() { "wss" } else { "ws" };
        let mut req = format!("{scheme}://{}{path}", self.host()).into_client_request()?;
        req.headers_mut()
            .insert("Sec-WebSocket-Protocol", HeaderValue::from_static(subprotocol));
        let (ws, _resp) = tokio::time::timeout(Duration::from_secs(15), client_async_tls(req, io))
            .await
            .with_context(|| format!("WebSocket handshake on {path} timed out"))?
            .with_context(|| format!("WebSocket handshake on {path} failed"))?;
        Ok(ws)
    }

    /// Plain `GET path` returning the body (e.g. `/api/help`).
    pub async fn http_get(&self, path: &str) -> Result<String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if self.tls() {
            bail!("http_get over TLS is not supported");
        }
        let mut io = self.open().await?;
        io.write_all(format!("GET {path} HTTP/1.0\r\nHost: {}\r\n\r\n", self.host()).as_bytes())
            .await?;
        let mut buf = Vec::new();
        io.read_to_end(&mut buf).await?;
        let text = String::from_utf8_lossy(&buf);
        let (head, body) = text.split_once("\r\n\r\n").context("bad HTTP response")?;
        if !head.starts_with("HTTP/1.0 200") && !head.starts_with("HTTP/1.1 200") {
            bail!("GET {path}: {}", head.lines().next().unwrap_or(""));
        }
        Ok(body.to_string())
    }
}

/// A child process's stdout/stdin as one stream. The child is killed when
/// this is dropped.
struct ChildIo {
    _child: tokio::process::Child,
    rd: tokio::process::ChildStdout,
    wr: tokio::process::ChildStdin,
}

impl AsyncRead for ChildIo {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut TaskCx<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.rd).poll_read(cx, buf)
    }
}

impl AsyncWrite for ChildIo {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut TaskCx<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.wr).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut TaskCx<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.wr).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut TaskCx<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.wr).poll_shutdown(cx)
    }
}

/// `\\.\pipe\rex-<SID>`, or `REX_PIPE` if set.
pub fn default_pipe_name() -> Result<String> {
    if let Ok(p) = std::env::var("REX_PIPE") {
        return Ok(p);
    }
    Ok(format!(r"\\.\pipe\rex-{}", current_user_sid()?))
}

pub fn current_user_sid() -> Result<String> {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
    use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            bail!("OpenProcessToken: {}", std::io::Error::last_os_error());
        }
        let mut len = 0u32;
        GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
        // u64 storage keeps TOKEN_USER correctly aligned.
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len);
        CloseHandle(token);
        if ok == 0 {
            bail!("GetTokenInformation: {}", std::io::Error::last_os_error());
        }
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut s: *mut u16 = std::ptr::null_mut();
        if ConvertSidToStringSidW(user.User.Sid, &mut s) == 0 {
            bail!("ConvertSidToStringSidW: {}", std::io::Error::last_os_error());
        }
        let n = (0..).take_while(|&i| *s.add(i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(s, n));
        LocalFree(s.cast());
        Ok(sid)
    }
}
