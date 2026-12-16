//! Server tools that the `rex` CLI already does well and whose wire protocol
//! isn't documented: port forwards (tunnel blocks + relaying) and file copies
//! (fs blocks + `rex.data.bytes.v1` tar streams). They run `rex.exe` hidden,
//! pointed at the same server with `-S`.

use crate::AppState;
use crate::rex::transport::{CREATE_NO_WINDOW, default_pipe_name};
use crate::server::Server;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::{Child, Command};

type CmdResult<T> = Result<T, String>;

/// Long-running `rex forward ...` processes started by this app.
#[derive(Default)]
pub struct ToolsState {
    procs: Mutex<HashMap<u64, Arc<ForwardProc>>>,
    next: AtomicU64,
}

impl ToolsState {
    /// Kill every forward process (app exit). Their blocks become orphans that
    /// `rex forward close --orphaned` or the panel can clean up.
    pub fn shutdown(&self) {
        for p in self.procs.lock().unwrap().values() {
            if let Some(c) = p.child.lock().unwrap().as_mut() {
                let _ = c.start_kill();
            }
        }
    }
}

struct ForwardProc {
    id: u64,
    server: String,
    args: Vec<String>,
    output: Mutex<Vec<String>>,
    exit: Mutex<Option<i32>>,
    child: Mutex<Option<Child>>,
}

#[derive(Serialize, Clone, Debug)]
pub struct ForwardProcInfo {
    id: u64,
    server: String,
    args: Vec<String>,
    output: Vec<String>,
    running: bool,
    exit_code: Option<i32>,
}

impl ForwardProc {
    fn info(&self) -> ForwardProcInfo {
        let exit = *self.exit.lock().unwrap();
        ForwardProcInfo {
            id: self.id,
            server: self.server.clone(),
            args: self.args.clone(),
            output: self.output.lock().unwrap().clone(),
            running: exit.is_none(),
            exit_code: exit,
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct CliOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

/// The rex executable: `REX4W_REX_EXE`, the installed one, or `rex` on PATH.
fn rex_exe() -> PathBuf {
    if let Some(p) = std::env::var_os("REX4W_REX_EXE") {
        return p.into();
    }
    let installed = Path::new(r"C:\Program Files\Rex Server\rex.exe");
    if installed.exists() { installed.to_path_buf() } else { PathBuf::from("rex") }
}

/// The PowerShell a new terminal runs an agent in: `pwsh.exe` (7) if it is on PATH, else Windows'
/// own. The Store's pwsh.exe is an app execution alias, which can't be opened like a file, only
/// looked at as a link.
#[tauri::command]
pub fn rex_powershell() -> &'static str {
    let path = std::env::var_os("PATH").unwrap_or_default();
    if std::env::split_paths(&path).any(|d| d.join("pwsh.exe").symlink_metadata().is_ok()) { "pwsh.exe" } else { "powershell.exe" }
}

/// `\\.\pipe\name` as the CLI's `npipe:////./pipe/name`.
pub fn pipe_to_npipe(pipe: &str) -> String {
    format!("npipe://{}", pipe.replace('\\', "/"))
}

/// The `-S` value that reaches the same server the app talks to.
pub fn cli_target(kind: &str, address: &str) -> Result<String, String> {
    match kind {
        "local" => default_pipe_name().map(|p| pipe_to_npipe(&p)).map_err(|e| format!("{e:#}")),
        "wsl" => Err("not available for WSL servers: the rex CLI on Windows can't reach a WSL socket".into()),
        _ if address.trim().is_empty() => Err("server has no address".into()),
        _ => Ok(address.trim().to_string()),
    }
}

fn rex_command(target: Option<&str>, args: &[String]) -> Command {
    let mut cmd = Command::new(rex_exe());
    if let Some(t) = target {
        cmd.arg("-S").arg(t);
    }
    cmd.arg("--autostart=false").arg("--color=never").args(args);
    // A REX_SERVER inherited from a Rex terminal must not redirect the CLI.
    cmd.env_remove("REX_SERVER");
    cmd.creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.kill_on_drop(true);
    cmd
}

async fn run(mut cmd: Command, timeout: Duration) -> Result<CliOutput, String> {
    let child = cmd.spawn().map_err(|e| format!("can't run rex: {e}"))?;
    crate::childjob::adopt(&child);
    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(out)) => Ok(CliOutput {
            code: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        }),
        Ok(Err(e)) => Err(format!("rex: {e}")),
        Err(_) => Err(format!("rex timed out after {}s", timeout.as_secs())),
    }
}

fn target_of(state: &AppState, server: &str) -> Result<(Arc<Server>, String), String> {
    let s = state.server(server)?;
    let t = cli_target(&s.kind, &s.address)?;
    Ok((s, t))
}

/// Run `rex -S <server> <args...>` and return its output. For short commands
/// such as `forward ls --json`, `forward close`, `server logs`.
#[tauri::command]
pub async fn rex_cli(
    state: State<'_, AppState>,
    server: String,
    args: Vec<String>,
    timeout_secs: Option<u64>,
) -> CmdResult<CliOutput> {
    let (_, target) = target_of(&state, &server)?;
    run(rex_command(Some(&target), &args), Duration::from_secs(timeout_secs.unwrap_or(30))).await
}

/// Start `rex -S <server> forward <args...>` in the background. Returns once
/// the forward printed where it listens (or failed).
#[tauri::command]
pub async fn rex_forward_spawn(
    app: AppHandle,
    state: State<'_, AppState>,
    tools: State<'_, ToolsState>,
    server: String,
    args: Vec<String>,
) -> CmdResult<ForwardProcInfo> {
    let (_, target) = target_of(&state, &server)?;
    let mut full = vec!["forward".to_string()];
    full.extend(args.iter().cloned());
    let mut child = rex_command(Some(&target), &full).spawn().map_err(|e| format!("can't run rex: {e}"))?;
    crate::childjob::adopt(&child);
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let id = tools.next.fetch_add(1, Ordering::Relaxed) + 1;
    let proc_ = Arc::new(ForwardProc {
        id,
        server,
        args,
        output: Mutex::default(),
        exit: Mutex::default(),
        child: Mutex::new(Some(child)),
    });
    tools.procs.lock().unwrap().insert(id, proc_.clone());

    let (first_tx, mut first_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    for stream in [stdout.map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
                   stderr.map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>)]
        .into_iter()
        .flatten()
    {
        let p = proc_.clone();
        let tx = first_tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let mut out = p.output.lock().unwrap();
                out.push(l);
                if out.len() > 200 {
                    out.remove(0);
                }
                let _ = tx.send(());
            }
        });
    }
    drop(first_tx);
    // Reap the process: poll so the child stays killable through the mutex.
    {
        let p = proc_.clone();
        let app = app.clone();
        tokio::spawn(async move {
            loop {
                let done = {
                    let mut c = p.child.lock().unwrap();
                    match c.as_mut().map(|c| c.try_wait()) {
                        Some(Ok(Some(st))) => Some(st.code().unwrap_or(-1)),
                        Some(Ok(None)) => None,
                        _ => Some(-1),
                    }
                };
                if let Some(code) = done {
                    *p.exit.lock().unwrap() = Some(code);
                    let _ = app.emit("rex-forwards-changed", json!({"id": p.id, "exit_code": code}));
                    break;
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        });
    }
    // Wait for the first line (the address it listens on) or the exit.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        if proc_.exit.lock().unwrap().is_some() || !proc_.output.lock().unwrap().is_empty() {
            // Give an error line a moment to be joined by the rest.
            tokio::time::sleep(Duration::from_millis(300)).await;
            break;
        }
        tokio::select! {
            _ = first_rx.recv() => {}
            _ = tokio::time::sleep_until(deadline) => break,
            _ = tokio::time::sleep(Duration::from_millis(200)) => {}
        }
    }
    let info = proc_.info();
    let _ = app.emit("rex-forwards-changed", json!({"id": id}));
    if !info.running && info.exit_code != Some(0) {
        return Err(if info.output.is_empty() {
            format!("rex forward exited with status {:?}", info.exit_code)
        } else {
            info.output.join("\n")
        });
    }
    Ok(info)
}

#[tauri::command]
pub fn rex_forward_procs(tools: State<'_, ToolsState>) -> Vec<ForwardProcInfo> {
    let mut v: Vec<_> = tools.procs.lock().unwrap().values().map(|p| p.info()).collect();
    v.sort_by_key(|p| p.id);
    v
}

/// Kill a forward process (its block stays behind as an orphan), or drop a
/// finished one from the list.
#[tauri::command]
pub fn rex_forward_kill(tools: State<'_, ToolsState>, id: u64) {
    let p = tools.procs.lock().unwrap().get(&id).cloned();
    if let Some(p) = p {
        if p.exit.lock().unwrap().is_some() {
            tools.procs.lock().unwrap().remove(&id);
        } else if let Some(c) = p.child.lock().unwrap().as_mut() {
            let _ = c.start_kill();
        }
    }
}

/// One side of a copy: `server` None means this PC.
#[derive(serde::Deserialize, Debug, Clone)]
pub struct CopySide {
    server: Option<String>,
    /// Session to hold the copy's fs block (rex cp needs one).
    session: Option<String>,
}

fn remote_path(p: &str) -> String {
    let p = p.trim();
    if p.starts_with(':') { p.to_string() } else { format!(":{p}") }
}

/// Run `rex cp` streaming its `--progress` lines as `rex-copy-progress`.
async fn cp(app: &AppHandle, job: &str, target: &str, session: Option<&str>, recursive: bool, srcs: Vec<String>, dest: String) -> Result<String, String> {
    let mut args = vec!["cp".to_string(), "--progress".into()];
    if recursive {
        args.push("-r".into());
    }
    if let Some(s) = session.filter(|s| !s.is_empty()) {
        args.push("-s".into());
        args.push(s.into());
    }
    args.extend(srcs);
    args.push(dest);
    let mut child = rex_command(Some(target), &args).spawn().map_err(|e| format!("can't run rex: {e}"))?;
    crate::childjob::adopt(&child);
    let mut stderr = child.stderr.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let app2 = app.clone();
    let job2 = job.to_string();
    let err_task = tokio::spawn(async move {
        // Progress lines may end with \r or \n.
        let mut all = String::new();
        let mut buf = [0u8; 4096];
        let mut line = Vec::new();
        while let Ok(n) = stderr.read(&mut buf).await {
            if n == 0 {
                break;
            }
            for &b in &buf[..n] {
                if b == b'\n' || b == b'\r' {
                    if !line.is_empty() {
                        let l = String::from_utf8_lossy(&line).into_owned();
                        let _ = app2.emit("rex-copy-progress", json!({"job": job2, "line": l}));
                        all.push_str(&l);
                        all.push('\n');
                        line.clear();
                    }
                } else {
                    line.push(b);
                }
            }
        }
        if !line.is_empty() {
            all.push_str(&String::from_utf8_lossy(&line));
        }
        all
    });
    let mut out = String::new();
    let _ = stdout.read_to_string(&mut out).await;
    let status = child.wait().await.map_err(|e| format!("rex: {e}"))?;
    let err = err_task.await.unwrap_or_default();
    if status.success() {
        Ok(format!("{out}{err}"))
    } else {
        // The error is the last non-progress line, usually "Error: ...".
        let msg = err.lines().filter(|l| !l.trim().is_empty()).last().unwrap_or("").to_string();
        Err(if msg.is_empty() { format!("rex cp failed with status {:?}", status.code()) } else { msg })
    }
}

/// Copy files: this PC ↔ a server, or server → server (through a temporary
/// directory on this PC). Paths on a server are as `rex cp` takes them after the
/// colon: relative to the home directory, absolute, `~/...`, or `/C:/...`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn rex_copy(
    app: AppHandle,
    state: State<'_, AppState>,
    job: String,
    from: CopySide,
    sources: Vec<String>,
    to: CopySide,
    dest: String,
    recursive: bool,
) -> CmdResult<String> {
    let sources: Vec<String> = sources.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    if sources.is_empty() {
        return Err("nothing to copy".into());
    }
    if dest.trim().is_empty() {
        return Err("no destination".into());
    }
    let t = |s: &Option<String>| -> Result<Option<String>, String> {
        s.as_deref().map(|id| target_of(&state, id).map(|x| x.1)).transpose()
    };
    let (src_t, dst_t) = (t(&from.server)?, t(&to.server)?);
    match (src_t, dst_t) {
        (None, None) => Err("both sides are this PC; use Explorer".into()),
        (None, Some(dt)) => cp(&app, &job, &dt, to.session.as_deref(), recursive, sources, remote_path(&dest)).await,
        (Some(st), None) => {
            let srcs = sources.iter().map(|s| remote_path(s)).collect();
            cp(&app, &job, &st, from.session.as_deref(), recursive, srcs, dest.trim().to_string()).await
        }
        (Some(st), Some(dt)) => {
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            let tmp = std::env::temp_dir().join(format!("rex4windows-copy-{nanos}"));
            std::fs::create_dir_all(&tmp).map_err(|e| format!("temp dir: {e}"))?;
            let result = async {
                let srcs = sources.iter().map(|s| remote_path(s)).collect();
                let mut log = cp(&app, &job, &st, from.session.as_deref(), recursive, srcs, format!("{}\\", tmp.display())).await?;
                let entries: Vec<String> = std::fs::read_dir(&tmp)
                    .map_err(|e| format!("temp dir: {e}"))?
                    .filter_map(|e| e.ok())
                    .map(|e| e.path().display().to_string())
                    .collect();
                if entries.is_empty() {
                    return Err("the source sent nothing".to_string());
                }
                log += &cp(&app, &job, &dt, to.session.as_deref(), recursive, entries, remote_path(&dest)).await?;
                Ok(log)
            }
            .await;
            let _ = std::fs::remove_dir_all(&tmp);
            result
        }
    }
}

/// `rex server start --json` for the local server. With `REX_PIPE` overriding
/// the local server (tests), `REX4W_START_ARGS` (a JSON array) must say what to
/// run instead, so a test never starts or touches the real server.
#[tauri::command]
pub async fn rex_server_start() -> CmdResult<CliOutput> {
    let args: Vec<String> = match std::env::var("REX4W_START_ARGS") {
        Ok(a) => serde_json::from_str(&a).map_err(|e| format!("REX4W_START_ARGS: {e}"))?,
        Err(_) if std::env::var_os("REX_PIPE").is_some() => {
            return Err("REX_PIPE overrides the local server; set REX4W_START_ARGS to start it".into());
        }
        Err(_) => vec!["server".into(), "start".into(), "--json".into()],
    };
    let mut cmd = Command::new(rex_exe());
    cmd.args(&args).env_remove("REX_SERVER");
    cmd.creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    run(cmd, Duration::from_secs(40)).await
}

/// `-S` target for display in the panel (and whether CLI tools work).
#[tauri::command]
pub fn rex_cli_target(state: State<'_, AppState>, server: String) -> CmdResult<Value> {
    let s = state.server(&server)?;
    Ok(match cli_target(&s.kind, &s.address) {
        Ok(t) => json!({"target": t}),
        Err(e) => json!({"error": e}),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets() {
        assert_eq!(pipe_to_npipe(r"\\.\pipe\rex-S-1-5"), "npipe:////./pipe/rex-S-1-5");
        assert_eq!(cli_target("remote", " http://127.0.0.1:7398 ").unwrap(), "http://127.0.0.1:7398");
        assert_eq!(cli_target("ssh", "ssh://me@box").unwrap(), "ssh://me@box");
        assert!(cli_target("wsl", "wsl.exe").is_err());
        assert_eq!(remote_path("~/x"), ":~/x");
        assert_eq!(remote_path(":/C:/x"), ":/C:/x");
    }
}
