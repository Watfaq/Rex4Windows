//! Usage: CPU and memory per server (and per pane process tree), and Claude
//! Code token usage from its transcripts.
//!
//! - This PC: Win32 counters (sysres.rs) and the transcripts read directly.
//! - SSH and WSL servers: one long-lived `sh` per host (remote.rs) runs small
//!   read-only scripts; nothing is installed or changed there.
//! - Other servers (plain HTTP/HTTPS): not available.
//!
//! Self-tests (`REX4W_AUTOTEST`) only use this PC and the test shell
//! (`REX4W_TEST_SHELL`, server id `shell:test`), and read transcripts only
//! from `REX4W_CLAUDE_HOME`, never the user's own.

pub mod claude;
pub mod codex;
pub mod pricing;
pub mod remote;
pub mod statusline;
pub mod sysres;

use crate::AppState;
use crate::discovery::{self, Address};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::State;
use tokio::process::Command;

type CmdResult<T> = Result<T, String>;

#[derive(Serialize, Clone, Debug)]
pub struct ProcRes {
    /// The root of the tree (a pane's first process).
    pub pid: u32,
    /// Percent of the whole machine; None until there are two samples.
    pub cpu: Option<f64>,
    /// Bytes (working set / RSS), summed over the tree.
    pub mem: u64,
    /// Processes in the tree.
    pub count: u32,
}

#[derive(Serialize, Clone, Debug)]
pub struct Resources {
    pub os: String,
    /// `ID` from /etc/os-release (ubuntu, debian, arch, …).
    pub distro: Option<String>,
    /// Percent busy over all cores since the previous sample.
    pub cpu: Option<f64>,
    pub cores: u32,
    pub mem_used: u64,
    pub mem_total: u64,
    pub load: Option<[f64; 3]>,
    pub procs: Vec<ProcRes>,
    pub at: i64,
    /// `native`, `ssh`, `wsl`, or `shell`.
    pub source: String,
    /// Rough numbers (macOS: ps averages, vm_stat).
    pub approx: bool,
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// `REX4W_AUTOTEST_USAGE=real`: a hidden start (x-boot) reads the real machines' usage, to compare
/// what it shows with their files. Reading changes nothing there.
fn autotest() -> bool {
    std::env::var_os("REX4W_AUTOTEST").is_some() && std::env::var_os("REX4W_AUTOTEST_USAGE").is_none_or(|v| v != "real")
}

#[derive(Default)]
struct Shared {
    shells: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Option<remote::Shell>>>>>,
    local_prev: Mutex<sysres::LocalPrev>,
    remote_prev: Mutex<HashMap<String, remote::RemotePrev>>,
    stores: Mutex<HashMap<String, Arc<tokio::sync::Mutex<claude::Store>>>>,
    codex: Mutex<HashMap<String, Arc<tokio::sync::Mutex<codex::Cache>>>>,
}

fn shared() -> &'static Shared {
    static S: OnceLock<Shared> = OnceLock::new();
    S.get_or_init(Shared::default)
}

enum Host {
    Local,
    /// A shell: the command that starts it, and the source name.
    Shell(Box<dyn Fn() -> Command + Send + Sync>, &'static str),
}

fn host(state: &AppState, server: &str) -> CmdResult<Host> {
    if server == "shell:test" {
        let sh = std::env::var("REX4W_TEST_SHELL").map_err(|_| "no test shell".to_string())?;
        // Its own transcripts folder, as if it were another machine (screenshots).
        let home = std::env::var_os("REX4W_TEST_SHELL_CLAUDE_HOME");
        return Ok(Host::Shell(
            Box::new(move || {
                let mut c = Command::new(&sh);
                if let Some(h) = &home {
                    c.env("REX4W_CLAUDE_HOME", h);
                }
                c
            }),
            "shell",
        ));
    }
    let wsl = |distro: String| {
        Ok(Host::Shell(
            Box::new(move || {
                let mut c = Command::new("wsl.exe");
                c.args(["-d", &distro, "--", "sh"]);
                c
            }),
            "wsl",
        ))
    };
    // A distro of This PC that is no server of its own: its Claude Code counts all the same.
    if let (Some(d), Err(_)) = (server.strip_prefix("wsl:"), state.server(server)) {
        return if autotest() { Err("not used in self-tests".into()) } else { wsl(d.to_string()) };
    }
    let s = state.server(server)?;
    match s.kind.as_str() {
        "local" => Ok(Host::Local),
        _ if autotest() => Err("not used in self-tests".into()),
        "wsl" => wsl(server.strip_prefix("wsl:").unwrap_or(server).to_string()),
        _ => match discovery::parse_address(&s.address) {
            Ok(Address::Ssh(dest)) => Ok(Host::Shell(
                Box::new(move || {
                    let mut c = Command::new("ssh");
                    c.args(["-T", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"])
                        .args(["-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ConnectTimeout=10"])
                        .args(["--", &dest, "sh"]);
                    c
                }),
                "ssh",
            )),
            _ => Err("usage needs this PC, WSL or an ssh:// server".into()),
        },
    }
}

async fn run_shell(server: &str, spawn: &(dyn Fn() -> Command + Send + Sync), script: &str, timeout: Duration) -> CmdResult<Vec<u8>> {
    let slot = shared().shells.lock().unwrap().entry(server.to_string()).or_default().clone();
    let mut g = slot.lock().await;
    if g.is_none() {
        *g = Some(remote::Shell::spawn(spawn()).map_err(|e| format!("{e:#}"))?);
    }
    match g.as_mut().unwrap().run(script, timeout).await {
        Ok(out) => Ok(out),
        Err(e) => {
            // Start a fresh shell next time.
            *g = None;
            Err(format!("{e:#}"))
        }
    }
}

/// CPU and memory of a server, plus per process tree for `pids` (pane processes).
#[tauri::command]
pub async fn usage_resources(state: State<'_, AppState>, server: String, pids: Vec<u32>) -> CmdResult<Resources> {
    match host(&state, &server)? {
        Host::Local => tauri::async_runtime::spawn_blocking(move || {
            let mut prev = shared().local_prev.lock().unwrap();
            sysres::sample(&pids, &mut prev)
        })
        .await
        .map_err(|e| e.to_string()),
        Host::Shell(spawn, source) => {
            let out = run_shell(&server, spawn.as_ref(), &remote::resource_script(!pids.is_empty()), Duration::from_secs(10)).await?;
            let text = String::from_utf8_lossy(&out);
            let mut prevs = shared().remote_prev.lock().unwrap();
            Ok(remote::parse_resources(&text, &pids, prevs.entry(server).or_default(), source))
        }
    }
}

// ---------------------------------------------------------------- Claude Code

fn local_roots() -> CmdResult<Vec<PathBuf>> {
    if let Ok(h) = std::env::var("REX4W_CLAUDE_HOME") {
        return Ok(vec![PathBuf::from(h)]);
    }
    if autotest() {
        return Err("self-tests read transcripts only from REX4W_CLAUDE_HOME".into());
    }
    if let Ok(d) = std::env::var("CLAUDE_CONFIG_DIR") {
        let v: Vec<PathBuf> = d.split(',').map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from).collect();
        if !v.is_empty() {
            return Ok(v);
        }
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).ok_or("no home directory")?;
    let home = PathBuf::from(home);
    Ok(vec![home.join(".claude"), home.join(".config").join("claude")])
}

fn walk(dir: &Path, out: &mut Vec<(PathBuf, u64, i64)>, depth: u32) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        if ft.is_dir() {
            if depth < 6 {
                walk(&p, out, depth + 1);
            }
        } else if ft.is_file() && p.extension().is_some_and(|x| x == "jsonl") {
            if let Ok(m) = e.metadata() {
                let mtime = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
                out.push((p, m.len(), mtime));
            }
        }
    }
}

/// Most bytes read from one file in one scan, and in all.
const FILE_MAX: u64 = 16 << 20;
const SCAN_MAX: u64 = 64 << 20;

fn scan_local(store: &mut claude::Store, horizon: i64) -> CmdResult<()> {
    use std::io::{Read, Seek, SeekFrom};
    let roots = local_roots()?;
    store.root = roots.iter().map(|r| r.display().to_string()).collect::<Vec<_>>().join(", ");
    // Which account (re-read now and then: the user may sign in to another one).
    if store.account.is_none() || store.scans % 20 == 1 {
        store.account = roots
            .iter()
            .flat_map(|r| [Some(r.join(".claude.json")), r.parent().map(|p| p.join(".claude.json"))])
            .flatten()
            .find_map(|p| std::fs::read_to_string(p).ok())
            .and_then(|t| claude::parse_account(&t));
    }
    store.official = roots.iter().find_map(|r| std::fs::read_to_string(r.join("rex4w-usage.json")).ok()).and_then(|t| claude::parse_official(&t));
    let mut files = Vec::new();
    for r in &roots {
        walk(&r.join("projects"), &mut files, 0);
    }
    // The newest first: a first read takes several scans, and now is what matters most.
    files.sort_by_key(|f| std::cmp::Reverse(f.2));
    store.behind = 0;
    let mut budget = SCAN_MAX;
    for (p, size, mtime) in files {
        let key = p.display().to_string();
        let st = store.files.get(&key);
        let offset = st.map(|s| s.offset).unwrap_or(0);
        if st.is_none() && mtime < horizon {
            continue;
        }
        if size < offset {
            store.reset_file(&key);
            continue;
        }
        let n = (size - offset).min(FILE_MAX).min(budget);
        store.behind += size - offset - n;
        if n == 0 {
            continue;
        }
        let Ok(mut f) = std::fs::File::open(&p) else { continue };
        if f.seek(SeekFrom::Start(offset)).is_err() {
            continue;
        }
        let mut buf = Vec::with_capacity(n as usize);
        if f.take(n).read_to_end(&mut buf).is_ok() {
            budget -= buf.len() as u64;
            store.feed(&key, &buf, horizon);
        }
    }
    Ok(())
}

async fn scan_remote(server: &str, spawn: &(dyn Fn() -> Command + Send + Sync), store: &mut claude::Store, horizon: i64) -> CmdResult<()> {
    let out = run_shell(server, spawn, &remote::list_script(17), Duration::from_secs(30)).await?;
    let listed = remote::parse_list(&String::from_utf8_lossy(&out));
    store.root = listed.roots.join(", ");
    store.account = claude::parse_account_lines(&listed.account);
    store.official = listed.official;
    let mut reads = Vec::new();
    let mut budget = SCAN_MAX;
    let mut files = listed.files;
    files.sort_by_key(|f| std::cmp::Reverse(f.1));
    store.behind = 0;
    for (size, mtime, path) in files {
        let st = store.files.get(&path);
        let offset = st.map(|s| s.offset).unwrap_or(0);
        if st.is_none() && mtime < horizon {
            continue;
        }
        if size < offset {
            store.reset_file(&path);
            continue;
        }
        let n = (size - offset).min(FILE_MAX).min(budget);
        store.behind += size - offset - n;
        if n == 0 {
            continue;
        }
        budget -= n;
        reads.push((path, offset, n));
    }
    for chunk in reads.chunks(64) {
        let tag = format!("@@R4W{}", now_ms());
        let out = run_shell(server, spawn, &remote::read_script(chunk, &tag), Duration::from_secs(120)).await?;
        for ((path, _, _), data) in chunk.iter().zip(remote::split_reads(&out, &tag, chunk.len())) {
            store.feed(path, &data, horizon);
        }
    }
    Ok(())
}

/// Claude Code usage on a server. `now_ms` overrides the clock (tests);
/// `day_start_ms` is local midnight, for "today".
#[tauri::command]
pub async fn usage_claude(state: State<'_, AppState>, server: String, now_ms: Option<i64>, day_start_ms: i64) -> CmdResult<claude::Summary> {
    let h = host(&state, &server)?;
    let now = now_ms.unwrap_or_else(self::now_ms);
    let horizon = now - claude::HORIZON;
    let slot = shared().stores.lock().unwrap().entry(server.clone()).or_default().clone();
    match h {
        Host::Local => tauri::async_runtime::spawn_blocking(move || {
            let mut st = slot.blocking_lock();
            st.scans += 1;
            st.error = scan_local(&mut st, horizon).err();
            st.prune(horizon);
            st.summary(now, day_start_ms)
        })
        .await
        .map_err(|e| e.to_string()),
        Host::Shell(spawn, _) => {
            let mut st = slot.lock().await;
            st.scans += 1;
            st.error = scan_remote(&server, spawn.as_ref(), &mut st, horizon).await.err();
            st.prune(horizon);
            Ok(st.summary(now, day_start_ms))
        }
    }
}

/// Claude usage per account, merged over the given servers (from what
/// `usage_claude` last read on each; nothing is scanned here). The 5-hour and
/// weekly quotas belong to the account, so this is what the windows show.
#[tauri::command]
pub async fn usage_claude_account(servers: Vec<String>, now_ms: Option<i64>, day_start_ms: i64) -> CmdResult<Vec<claude::AccountOut>> {
    let now = now_ms.unwrap_or_else(self::now_ms);
    let slots: Vec<(String, Arc<tokio::sync::Mutex<claude::Store>>)> = {
        let m = shared().stores.lock().unwrap();
        servers.iter().filter_map(|s| m.get(s).map(|st| (s.clone(), st.clone()))).collect()
    };
    let mut guards = Vec::with_capacity(slots.len());
    for (id, slot) in &slots {
        guards.push((id.clone(), slot.lock().await));
    }
    let refs: Vec<(String, &claude::Store)> = guards.iter().map(|(id, g)| (id.clone(), &**g)).collect();
    Ok(claude::account_summary(&refs, now, day_start_ms))
}

/// Codex's official use of the plan's limits on a server: the newest reading in its session files.
#[tauri::command]
pub async fn usage_codex(state: State<'_, AppState>, server: String, now_ms: Option<i64>, day_start_ms: i64) -> CmdResult<codex::Host> {
    let now = now_ms.unwrap_or_else(self::now_ms);
    let slot = shared().codex.lock().unwrap().entry(server.clone()).or_default().clone();
    let mut cache = slot.lock_owned().await;
    match host(&state, &server)? {
        Host::Local => tauri::async_runtime::spawn_blocking(move || codex::local_home().map(|h| codex::read_local(&h, &mut cache, day_start_ms, now)).unwrap_or_default())
            .await
            .map_err(|e| e.to_string()),
        Host::Shell(spawn, _) => {
            let out = run_shell(&server, spawn.as_ref(), &codex::remote_script(&cache, day_start_ms), Duration::from_secs(40)).await?;
            Ok(codex::parse_remote(&String::from_utf8_lossy(&out), &mut cache, day_start_ms, now))
        }
    }
}

/// The WSL distros running now (one is never started for this), as `usage_claude` takes them.
#[tauri::command]
pub async fn usage_wsl() -> Vec<String> {
    if autotest() {
        return vec![];
    }
    discovery::wsl_list(&["-l", "--running", "-q"]).await.into_iter().filter(|d| !crate::projects::is_docker(d)).map(|d| format!("wsl:{d}")).collect()
}

/// Forget what was read (tests: read everything again).
#[tauri::command]
pub fn usage_forget(server: String) {
    shared().stores.lock().unwrap().remove(&server);
    shared().remote_prev.lock().unwrap().remove(&server);
}

/// The price table, for the UI's notes.
#[tauri::command]
pub fn usage_prices() -> Vec<serde_json::Value> {
    pricing::PRICES
        .iter()
        .map(|p| serde_json::json!({"id": p.id, "input": p.input, "output": p.output, "cache_read": p.read.unwrap_or(p.input * 0.1)}))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Against a real distro, read only: REX4W_USAGE_WSL=Debian.
    #[tokio::test]
    #[ignore]
    async fn wsl_real() {
        let d = std::env::var("REX4W_USAGE_WSL").unwrap();
        let id = format!("wsl:{d}");
        let spawn = move || {
            let mut c = Command::new("wsl.exe");
            c.args(["-d", &d, "--", "sh"]);
            c
        };
        let (mut st, t) = (claude::Store::default(), std::time::Instant::now());
        for i in 0..40 {
            let now = now_ms();
            scan_remote(&id, &spawn, &mut st, now - claude::HORIZON).await.unwrap();
            let s = st.summary(now, now - 86_400_000);
            println!("{i} {:?} behind {} MB, 24h {:?}", t.elapsed(), st.behind >> 20, s.today);
            if st.behind == 0 {
                break;
            }
        }
        assert_eq!(st.behind, 0);
    }
}
