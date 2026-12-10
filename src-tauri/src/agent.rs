//! SSH agent for terminals.
//!
//! This PC: the Rex server runs as a Windows service, so its terminals live in
//! session 0, and 1Password's agent (and other agents behind
//! `\\.\pipe\openssh-ssh-agent`) refuse clients from there. This app runs in
//! the user's desktop session, so it serves a pipe of its own that only the
//! user's account may open, `\\.\pipe\rex4w-ssh-agent-<SID>`, and relays each
//! connection to the real agent byte for byte (nothing is read or logged).
//! Terminals this app creates on This PC get `SSH_AUTH_SOCK` pointing at it.
//!
//! SSH servers: Rex gives every terminal an agent socket of its own, which
//! leads to an agent a client forwards with `rex forward ssh-agent` (the CLI
//! refuses to run on Windows). So this app runs `ssh -A <host> rex forward
//! ssh-agent --agent "$SSH_AUTH_SOCK" -s <session>`: ssh forwards this PC's
//! agent to the host, and Rex hands it to the session's terminals.

use crate::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use tauri::State;

type CmdResult<T> = Result<T, String>;

const UPSTREAM: &str = r"\\.\pipe\openssh-ssh-agent";

#[derive(Default)]
struct Shared {
    /// The relay pipe, once it is listening.
    local: Mutex<Option<String>>,
    local_error: Mutex<Option<String>>,
    /// server|session → the ssh forward.
    forwards: Mutex<HashMap<String, Forward>>,
}

struct Forward {
    child: tokio::process::Child,
    started: i64,
    stderr: std::sync::Arc<Mutex<String>>,
}

fn shared() -> &'static Shared {
    static S: OnceLock<Shared> = OnceLock::new();
    S.get_or_init(Shared::default)
}

fn autotest() -> bool {
    std::env::var_os("REX4W_AUTOTEST").is_some()
}

// ---------------------------------------------------------------- this PC

/// Start the relay (once). Self-tests only with `REX4W_AGENT_PIPE`, and then
/// relay to `REX4W_AGENT_UPSTREAM` if set.
pub fn start_local() {
    let name = match std::env::var("REX4W_AGENT_PIPE") {
        Ok(p) if !p.is_empty() => p,
        _ if autotest() => return,
        _ => match crate::rex::transport::current_user_sid() {
            Ok(sid) => format!(r"\\.\pipe\rex4w-ssh-agent-{sid}"),
            Err(e) => {
                *shared().local_error.lock().unwrap() = Some(format!("{e:#}"));
                return;
            }
        },
    };
    let upstream = std::env::var("REX4W_AGENT_UPSTREAM").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| UPSTREAM.into());
    tauri::async_runtime::spawn(async move {
        if let Err(e) = serve(&name, &upstream).await {
            *shared().local_error.lock().unwrap() = Some(e);
        }
    });
}

#[cfg(windows)]
async fn serve(name: &str, upstream: &str) -> Result<(), String> {
    use tokio::net::windows::named_pipe::{ClientOptions, ServerOptions};
    // As an address, so the future stays Send.
    let sa = owner_only()? as usize;
    let make = |first: bool| unsafe {
        ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(name, sa as *mut core::ffi::c_void)
    };
    let mut server = match make(true) {
        Ok(s) => s,
        Err(e) if e.raw_os_error() == Some(5) => {
            // Another copy of the app already relays: its pipe serves us too.
            *shared().local.lock().unwrap() = Some(name.to_string());
            return Ok(());
        }
        Err(e) => return Err(format!("creating {name}: {e}")),
    };
    *shared().local.lock().unwrap() = Some(name.to_string());
    loop {
        server.connect().await.map_err(|e| format!("{name}: {e}"))?;
        let conn = server;
        server = make(false).map_err(|e| format!("creating {name}: {e}"))?;
        let upstream = upstream.to_string();
        tokio::spawn(async move {
            let mut conn = conn;
            // The agent pipe may be busy for a moment.
            let mut up = None;
            for _ in 0..50 {
                match ClientOptions::new().open(&upstream) {
                    Ok(c) => {
                        up = Some(c);
                        break;
                    }
                    Err(e) if e.raw_os_error() == Some(231) => tokio::time::sleep(std::time::Duration::from_millis(20)).await,
                    Err(_) => break,
                }
            }
            if let Some(mut up) = up {
                let _ = tokio::io::copy_bidirectional(&mut conn, &mut up).await;
            }
        });
    }
}

#[cfg(not(windows))]
async fn serve(_name: &str, _upstream: &str) -> Result<(), String> {
    Err("only on Windows".into())
}

/// Security attributes that let only the current user (and SYSTEM) open the
/// pipe. Made once and kept for the life of the process.
#[cfg(windows)]
fn owner_only() -> Result<*mut windows_sys::Win32::Security::SECURITY_ATTRIBUTES, String> {
    use windows_sys::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
    static SA: OnceLock<usize> = OnceLock::new();
    if let Some(p) = SA.get() {
        return Ok(*p as *mut SECURITY_ATTRIBUTES);
    }
    let sid = crate::rex::transport::current_user_sid().map_err(|e| format!("{e:#}"))?;
    // Protected DACL: full access for the user and SYSTEM, nobody else.
    let sddl: Vec<u16> = format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)").encode_utf16().chain(Some(0)).collect();
    let mut sd = std::ptr::null_mut();
    if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) } == 0 {
        return Err(format!("security descriptor: {}", std::io::Error::last_os_error()));
    }
    let sa = Box::leak(Box::new(SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd,
        bInheritHandle: 0,
    }));
    let _ = SA.set(sa as *mut _ as usize);
    Ok(sa)
}

/// The environment terminals on This PC get: `SSH_AUTH_SOCK` for the relay,
/// or nothing while it isn't running.
#[tauri::command]
pub fn agent_local_env() -> HashMap<String, String> {
    shared().local.lock().unwrap().iter().map(|p| ("SSH_AUTH_SOCK".to_string(), p.clone())).collect()
}

// ---------------------------------------------------------------- WSL on this PC
//
// A WSL shell can't use a Windows pipe, and Windows' ssh.exe started from WSL
// hangs in session 0. So for each distro this app (in the desktop session)
// runs a small listener inside the distro, `~/.rex4w/ssh-agent.sock` (owner
// only), with the distro's python3; each connection runs
// `rex4windows.exe --agent-stdio <relay pipe>` through WSL interop, which
// relays it to the relay pipe above. WSL terminals get SSH_AUTH_SOCK set to
// the socket and GIT_SSH_COMMAND=ssh (so a git configured for ssh.exe uses
// the Linux ssh in them).

const WSL_BRIDGE_PY: &str = r#"
import os,sys,socket,subprocess,threading
name,win,pipe=sys.argv[1:4]
d=os.path.expanduser('~/.rex4w')
os.makedirs(d,mode=0o700,exist_ok=True)
os.chmod(d,0o700)
p=os.path.join(d,name)
exe=subprocess.check_output(['wslpath','-u',win]).decode().strip()
s=socket.socket(socket.AF_UNIX)
try:
    s.bind(p)
except OSError:
    c=socket.socket(socket.AF_UNIX)
    try:
        c.connect(p)
        c.close()
        print(p,flush=True)
        # Another listener serves it: stay until the app goes, so it isn't started again and again.
        sys.stdin.read()
        sys.exit(0)
    except OSError:
        os.unlink(p)
        s.bind(p)
os.chmod(p,0o600)
s.listen(16)
print(p,flush=True)
def bye():
    try:
        sys.stdin.read()
    finally:
        try:
            os.unlink(p)
        except OSError:
            pass
        os._exit(0)
threading.Thread(target=bye,daemon=True).start()
def run(c):
    try:
        subprocess.run([exe,'--agent-stdio',pipe],stdin=c,stdout=c,stderr=subprocess.DEVNULL)
    finally:
        c.close()
while True:
    c,_=s.accept()
    threading.Thread(target=run,args=(c,),daemon=True).start()
"#;

struct Bridge {
    child: tokio::process::Child,
    path: String,
}

fn bridges() -> &'static tokio::sync::Mutex<HashMap<String, Bridge>> {
    static B: OnceLock<tokio::sync::Mutex<HashMap<String, Bridge>>> = OnceLock::new();
    B.get_or_init(Default::default)
}

fn wsl_errors() -> &'static Mutex<HashMap<String, String>> {
    static E: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    E.get_or_init(Default::default)
}

/// The distro a terminal's options start (`""` for the default one), when its
/// command is wsl.exe.
pub fn wsl_distro(opts: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    let argv: Vec<String> = match opts.get("command")? {
        serde_json::Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(String::from)).collect(),
        serde_json::Value::String(s) => s.split_whitespace().map(String::from).collect(),
        _ => return None,
    };
    let exe = argv.first()?.rsplit(['\\', '/']).next()?.to_ascii_lowercase();
    if exe != "wsl.exe" && exe != "wsl" {
        return None;
    }
    let mut it = argv.iter().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "-d" | "--distribution" => return it.next().cloned(),
            "--exec" | "-e" | "--" => break,
            _ => {}
        }
    }
    Some(String::new())
}

// The listener ends with the app (a restart, an update), while the distro's
// terminals keep SSH_AUTH_SOCK pointing at its socket: they'd get "Connection
// refused" until a new WSL terminal started it again. So the distros it ran in
// are remembered, and on start and every 30 s the listener is started again in
// each (at the same path; a stale socket file is replaced), so those terminals
// work again without being restarted.

fn distros_file() -> Option<std::path::PathBuf> {
    // Self-tests: only a file of their own.
    if autotest() {
        return std::env::var_os("REX4W_AGENT_DISTROS_FILE").filter(|f| !f.is_empty()).map(std::path::PathBuf::from);
    }
    Some(std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Rex4Windows").join("agent-wsl-distros.txt"))
}
fn remembered_distros() -> Vec<String> {
    distros_file().and_then(|f| std::fs::read_to_string(f).ok()).map(|s| s.lines().map(|l| l.trim().to_string()).filter(|l| l.is_empty() || !l.contains(['/', '\\'])).collect()).unwrap_or_default()
}
fn remember_distro(d: &str) {
    let Some(f) = distros_file() else { return };
    let mut all = remembered_distros();
    if all.iter().any(|x| x == d) {
        return;
    }
    all.push(d.to_string());
    if let Some(dir) = f.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(f, all.join("\n"));
}

/// The WSL distros running now (`wsl.exe -l --running -q`, UTF-16).
async fn running_distros() -> Vec<String> {
    if crate::shutting_down() {
        return vec![];
    }
    let mut c = tokio::process::Command::new("wsl.exe");
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    c.args(["-l", "--running", "-q"]).stdin(Stdio::null()).stderr(Stdio::null());
    let Ok(Ok(out)) = tokio::time::timeout(std::time::Duration::from_secs(10), c.output()).await else { return vec![] };
    let u16s: Vec<u16> = out.stdout.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
    String::from_utf16_lossy(&u16s).lines().map(|l| l.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}' || c == '\0').to_string()).filter(|l| !l.is_empty() && !l.contains(['/', '\\', ' '])).collect()
}

/// Keep the remembered distros' listeners running (see above).
pub fn watch_wsl() {
    if autotest() && distros_file().is_none() {
        return;
    }
    let every = std::env::var("REX4W_AGENT_WATCH_SECS").ok().and_then(|s| s.parse::<u64>().ok()).filter(|_| autotest()).unwrap_or(30);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        // First run with this: the running distros that have our socket (left by an older version).
        if !autotest() && distros_file().is_some_and(|f| !f.exists()) {
            for d in running_distros().await {
                let mut c = tokio::process::Command::new("wsl.exe");
                #[cfg(windows)]
                c.creation_flags(0x0800_0000);
                c.args(["-d", &d, "--exec", "sh", "-c", "test -S \"$HOME/.rex4w/ssh-agent.sock\""]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
                if matches!(tokio::time::timeout(std::time::Duration::from_secs(15), c.status()).await, Ok(Ok(s)) if s.success()) {
                    remember_distro(&d);
                }
            }
        }
        loop {
            let mut ds = remembered_distros();
            for d in bridges().lock().await.keys() {
                if !ds.contains(d) {
                    ds.push(d.clone());
                }
            }
            for d in ds {
                let _ = wsl_bridge(&d).await;
            }
            tokio::time::sleep(std::time::Duration::from_secs(every)).await;
        }
    });
}

/// The agent socket inside `distro`, starting its listener if needed.
pub async fn wsl_bridge(distro: &str) -> Option<String> {
    let pipe = shared().local.lock().unwrap().clone()?;
    let mut m = bridges().lock().await;
    if let Some(b) = m.get_mut(distro) {
        if b.child.try_wait().ok().flatten().is_none() {
            return Some(b.path.clone());
        }
        m.remove(distro);
    }
    match start_bridge(distro, &pipe).await {
        Ok(b) => {
            wsl_errors().lock().unwrap().remove(distro);
            remember_distro(distro);
            let p = b.path.clone();
            m.insert(distro.to_string(), b);
            Some(p)
        }
        Err(e) => {
            wsl_errors().lock().unwrap().insert(distro.to_string(), e);
            None
        }
    }
}

async fn start_bridge(distro: &str, pipe: &str) -> Result<Bridge, String> {
    if crate::shutting_down() {
        return Err("Windows is shutting down".into());
    }
    use tokio::io::AsyncBufReadExt;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // Self-tests use a socket of their own, so they never touch the app's.
    let name = if std::env::var_os("REX4W_AGENT_PIPE").is_some() { format!("test-{}.sock", std::process::id()) } else { "ssh-agent.sock".into() };
    let script = {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD.encode(WSL_BRIDGE_PY)
    };
    let mut cmd = tokio::process::Command::new("wsl.exe");
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    if !distro.is_empty() {
        cmd.args(["-d", distro]);
    }
    cmd.args(["--exec", "python3", "-c", &format!("import base64;exec(base64.b64decode('{script}'))"), &name])
        .arg(exe)
        .arg(pipe)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("could not start wsl.exe: {e}"))?;
    crate::childjob::adopt(&child);
    let out = child.stdout.take().ok_or("no stdout")?;
    let mut lines = tokio::io::BufReader::new(out).lines();
    let line = tokio::time::timeout(std::time::Duration::from_secs(20), lines.next_line()).await;
    let path = match line {
        Ok(Ok(Some(l))) if l.starts_with('/') => l.trim().to_string(),
        _ => {
            let _ = child.kill().await;
            let mut err = String::new();
            if let Some(mut e) = child.stderr.take() {
                use tokio::io::AsyncReadExt;
                let _ = tokio::time::timeout(std::time::Duration::from_secs(2), e.read_to_string(&mut err)).await;
            }
            let err = err.trim();
            return Err(if err.contains("python3") || err.contains("No such file") { "WSL agent socket needs python3 in the distro".into() } else if err.is_empty() { "WSL agent socket did not start".into() } else { err.chars().take(400).collect() });
        }
    };
    // Keep stdout drained; the listener exits when stdin closes (app exit).
    tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
    Ok(Bridge { child, path })
}

/// `rex4windows.exe --agent-stdio <pipe>`: relay stdin/stdout to an agent
/// pipe, for one connection from a WSL socket. Returns the exit code.
pub fn agent_stdio(pipe: &str) -> i32 {
    if !pipe.starts_with(r"\\.\pipe\") {
        return 2;
    }
    let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return 1 };
    rt.block_on(async {
        #[cfg(windows)]
        {
            use tokio::net::windows::named_pipe::ClientOptions;
            let mut up = None;
            for _ in 0..100 {
                match ClientOptions::new().open(pipe) {
                    Ok(c) => {
                        up = Some(c);
                        break;
                    }
                    Err(e) if e.raw_os_error() == Some(231) => tokio::time::sleep(std::time::Duration::from_millis(20)).await,
                    Err(_) => break,
                }
            }
            let Some(up) = up else { return 1 };
            let (mut r, mut w) = tokio::io::split(up);
            let mut stdin = tokio::io::stdin();
            let mut stdout = tokio::io::stdout();
            let back = async {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buf = vec![0u8; 16384];
                loop {
                    match r.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if stdout.write_all(&buf[..n]).await.is_err() || stdout.flush().await.is_err() {
                                break;
                            }
                        }
                    }
                }
            };
            tokio::pin!(back);
            tokio::select! {
                _ = tokio::io::copy(&mut stdin, &mut w) => {
                    // The client is done writing; let a last reply through.
                    let _ = tokio::time::timeout(std::time::Duration::from_millis(500), &mut back).await;
                }
                _ = &mut back => {}
            }
            0
        }
        #[cfg(not(windows))]
        {
            1
        }
    })
}

// ---------------------------------------------------------------- ssh servers

const FIND_REX: &str = r#"R=$(command -v rex 2>/dev/null); for c in "$HOME/.local/bin/rex" /usr/local/bin/rex /opt/homebrew/bin/rex "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex" "$HOME/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex" /Applications/Rex.app/Contents/MacOS/rex; do [ -n "$R" ] && break; [ -x "$c" ] && R=$c; done; [ -n "$R" ] || { echo "rex not found" >&2; exit 127; }"#;

fn session_arg(session: &str) -> String {
    session.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_' | '.')).collect()
}

/// Ends this user's `rex forward ssh-agent` processes for the session whose agent socket is
/// gone. When this PC stops without closing its ssh connections (a hard reset, a hang at
/// shutdown), sshd on the server may never notice, and the forward it ran outlives its
/// agent: Rex keeps it as the session's agent forward, every terminal there gets
/// "Connection refused", and it looks like another client's live forward.
fn reap_script(session: &str) -> String {
    let s = session_arg(session);
    format!(
        r#"for p in $(pgrep -u "$(id -u)" -f "forward ssh-agent [-]-agent .* -s {s}" 2>/dev/null); do [ "$p" = "$$" ] && continue; a=$(ps -o command= -p "$p" 2>/dev/null | sed -n 's/.*--agent \([^ ]*\) -s .*/\1/p'); [ -n "$a" ] && [ ! -S "$a" ] && kill "$p" 2>/dev/null && echo "reaped $p"; done; true"#
    )
}

fn forward_script(session: &str) -> String {
    let s = session_arg(session);
    let reap = reap_script(session);
    format!(
        r#"{FIND_REX}; [ -n "${{SSH_AUTH_SOCK:-}}" ] || {{ echo "ssh didn't forward an agent: is one running on this PC?" >&2; exit 3; }}; {reap} >/dev/null; exec "$R" forward ssh-agent --agent "$SSH_AUTH_SOCK" -s '{s}'"#
    )
}

/// Ends the session's agent forwards on an ssh:// server whose agent is gone (see
/// `reap_script`); returns how many. Called before a forward that seems to be another
/// client's live one is left alone.
#[tauri::command]
pub async fn agent_forward_reap(state: State<'_, AppState>, server: String, session: String) -> CmdResult<u32> {
    if crate::shutting_down() {
        return Err("Windows is shutting down".into());
    }
    let s = state.server(&server)?;
    let dest = match crate::discovery::parse_address(&s.address) {
        Ok(crate::discovery::Address::Ssh(d)) => d,
        _ => return Ok(0),
    };
    let mut cmd = tokio::process::Command::new("ssh");
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.args(["-T", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ConnectTimeout=10"])
        .args(["--", &dest, &reap_script(&session)])
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output())
        .await
        .map_err(|_| "timed out".to_string())?
        .map_err(|e| format!("could not start ssh: {e}"))?;
    Ok(String::from_utf8_lossy(&out.stdout).lines().filter(|l| l.starts_with("reaped ")).count() as u32)
}

#[derive(Serialize)]
pub struct ForwardState {
    pub server: String,
    pub session: String,
    pub running: bool,
    pub since: i64,
    /// What ssh or rex printed, when it stopped.
    pub error: Option<String>,
}

fn reap(key: &str, f: &mut Forward) -> ForwardState {
    let (server, session) = key.split_once('|').unwrap_or((key, ""));
    let exited = f.child.try_wait().ok().flatten();
    ForwardState {
        server: server.into(),
        session: session.into(),
        running: exited.is_none(),
        since: f.started,
        error: exited.map(|st| {
            let e = f.stderr.lock().unwrap().trim().to_string();
            if e.is_empty() { format!("stopped ({st})") } else { e }
        }),
    }
}

/// Forward this PC's agent to a session on an ssh:// server (once; again if
/// the previous forward stopped).
#[tauri::command]
pub async fn agent_forward(state: State<'_, AppState>, server: String, session: String) -> CmdResult<ForwardState> {
    if crate::shutting_down() {
        return Err("Windows is shutting down".into());
    }
    let s = state.server(&server)?;
    let dest = match crate::discovery::parse_address(&s.address) {
        Ok(crate::discovery::Address::Ssh(d)) => d,
        _ => return Err("agent forwarding is for ssh:// servers".into()),
    };
    let key = format!("{server}|{session}");
    {
        let mut m = shared().forwards.lock().unwrap();
        if let Some(f) = m.get_mut(&key) {
            let st = reap(&key, f);
            if st.running {
                return Ok(st);
            }
            m.remove(&key);
        }
    }
    let mut cmd = tokio::process::Command::new("ssh");
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.args(["-T", "-A", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4", "-o", "ConnectTimeout=10"])
        .args(["--", &dest, &forward_script(&session)])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("could not start ssh: {e}"))?;
    crate::childjob::adopt(&child);
    let stderr = std::sync::Arc::new(Mutex::new(String::new()));
    if let Some(err) = child.stderr.take() {
        let buf = stderr.clone();
        tokio::spawn(async move {
            use tokio::io::AsyncBufReadExt;
            let mut lines = tokio::io::BufReader::new(err).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let mut b = buf.lock().unwrap();
                if b.len() < 4000 {
                    b.push_str(&l);
                    b.push('\n');
                }
            }
        });
    }
    let mut f = Forward { child, started: crate::usage::now_ms(), stderr };
    // A quick failure (no agent, no rex, refused) shows up within a moment.
    for _ in 0..15 {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        if f.child.try_wait().ok().flatten().is_some() {
            break;
        }
    }
    let st = reap(&key, &mut f);
    shared().forwards.lock().unwrap().insert(key, f);
    Ok(st)
}

/// Stop forwarding to a session (or to every session of a server when
/// `session` is None).
#[tauri::command]
pub async fn agent_forward_stop(server: String, session: Option<String>) {
    let stop: Vec<Forward> = {
        let mut m = shared().forwards.lock().unwrap();
        let keys: Vec<String> = m
            .keys()
            .filter(|k| k.split_once('|').is_some_and(|(s, x)| s == server && session.as_deref().is_none_or(|w| w == x)))
            .cloned()
            .collect();
        keys.into_iter().filter_map(|k| m.remove(&k)).collect()
    };
    for mut f in stop {
        let _ = f.child.kill().await;
    }
}

#[derive(Serialize)]
pub struct AgentStatus {
    /// The relay pipe on This PC, when it runs.
    pub local: Option<String>,
    pub local_error: Option<String>,
    pub forwards: Vec<ForwardState>,
}

#[tauri::command]
pub fn agent_status() -> AgentStatus {
    let mut m = shared().forwards.lock().unwrap();
    let mut forwards: Vec<ForwardState> = m.iter_mut().map(|(k, f)| reap(k, f)).collect();
    forwards.sort_by(|a, b| (&a.server, &a.session).cmp(&(&b.server, &b.session)));
    AgentStatus { local: shared().local.lock().unwrap().clone(), local_error: shared().local_error.lock().unwrap().clone(), forwards }
}

#[cfg(test)]
mod tests {
    #[test]
    fn script_quotes_session() {
        let s = super::forward_script("session:01ab-c'; rm -rf /");
        assert!(s.ends_with("-s 'session:01ab-crm-rf'"));
    }
}
