//! Project folders: the registry file, finding git repositories under a few
//! common roots, listing folders for "Open project…", and revealing a folder
//! in Explorer.
//!
//! Scans are shallow on purpose (a root's children and grandchildren, a capped
//! number of directory reads, results cached for a few minutes), so opening the
//! dialog never walks a whole disk or holds an SSH connection open:
//! - This PC: `std::fs`.
//! - WSL servers: `std::fs` on `\\wsl.localhost\<distro>\…`, with the distro's
//!   `$HOME` read once through `wsl.exe` to expand `~`. Paths come back as Linux
//!   paths, which is what the distro's terminals take as `cwd`.
//! - `ssh://` servers: one `ssh -o BatchMode=yes host sh -c '…'` that globs two
//!   levels and prints the folders holding a `.git`, with a timeout.
//!
//! Self-tests (`REX4W_AUTOTEST`) use `REX4W_PROJECTS_FILE` or a per-process temp
//! file for the registry, `REX4W_PROJECT_ROOTS` (`;`-separated) for the default
//! roots, and print reveals instead of opening Explorer.

use crate::AppState;
use crate::discovery::{self, Address};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tokio::process::Command;

type CmdResult<T> = Result<T, String>;

fn autotest() -> bool {
    std::env::var_os("REX4W_AUTOTEST").is_some()
}

// ---------------------------------------------------------------- registry

fn registry_file(app: &AppHandle) -> CmdResult<PathBuf> {
    if autotest() {
        if let Some(p) = std::env::var_os("REX4W_PROJECTS_FILE").filter(|p| !p.is_empty()) {
            return Ok(p.into());
        }
        return Ok(std::env::temp_dir().join("rex4w-autotest-projects").join(format!("{}.json", std::process::id())));
    }
    app.path().app_config_dir().map(|d| d.join("projects.json")).map_err(|e| format!("no config dir: {e}"))
}

/// The registry: `{"projects": [...], "path": <file>}` (an empty list if there is none yet).
#[tauri::command]
pub fn rex_projects_load(app: AppHandle) -> CmdResult<Value> {
    let p = registry_file(&app)?;
    let v = std::fs::read(&p)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .filter(|v| v["projects"].is_array())
        .unwrap_or_else(|| json!({"projects": []}));
    Ok(json!({"projects": v["projects"], "path": p}))
}

#[tauri::command]
pub fn rex_projects_save(app: AppHandle, projects: Value) -> CmdResult<()> {
    if !projects.is_array() {
        return Err("projects must be a list".into());
    }
    let p = registry_file(&app)?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    // Write and rename, so a crash never leaves half a file.
    let tmp = p.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(&json!({"version": 1, "projects": projects})).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("{}: {e}", p.display()))
}

// ---------------------------------------------------------------- hosts

/// How a server's folders are reached.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Fs {
    Local,
    /// A distro's files through `\\wsl.localhost\<distro>`.
    Wsl(String),
    Ssh(String),
}

pub(crate) fn fs_of(state: &AppState, server: &str) -> CmdResult<Fs> {
    let s = state.server(server)?;
    match s.kind.as_str() {
        "local" => Ok(Fs::Local),
        "wsl" => Ok(Fs::Wsl(server.strip_prefix("wsl:").unwrap_or(server).to_string())),
        _ => match discovery::parse_address(&s.address) {
            Ok(Address::Ssh(dest)) => Ok(Fs::Ssh(dest)),
            _ => Err("folders can only be listed on This PC, WSL and ssh:// servers; type the path instead".into()),
        },
    }
}

/// A Linux path inside a distro as a Windows path (`/home/u` → `\\wsl.localhost\Debian\home\u`).
pub fn wsl_unc(distro: &str, linux: &str) -> PathBuf {
    let mut p = format!(r"\\wsl.localhost\{distro}");
    for part in linux.split('/').filter(|s| !s.is_empty()) {
        p.push('\\');
        p.push_str(part);
    }
    PathBuf::from(p)
}

fn join_linux(base: &str, name: &str) -> String {
    format!("{}/{}", base.trim_end_matches('/'), name)
}

fn wsl_homes() -> &'static Mutex<HashMap<String, String>> {
    static M: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

/// A distro's `$HOME` (asked once, cached).
async fn wsl_home(distro: &str) -> CmdResult<String> {
    if let Some(h) = wsl_homes().lock().unwrap().get(distro) {
        return Ok(h.clone());
    }
    let mut c = Command::new("wsl.exe");
    c.args(["-d", distro, "--", "sh", "-c", "printf %s \"$HOME\""]);
    let out = run_output(c, Duration::from_secs(15)).await?;
    let home = String::from_utf8_lossy(&out).trim().to_string();
    if !home.starts_with('/') {
        return Err(format!("couldn't read $HOME in {distro}"));
    }
    wsl_homes().lock().unwrap().insert(distro.to_string(), home.clone());
    Ok(home)
}

async fn run_output(mut c: Command, timeout: Duration) -> CmdResult<Vec<u8>> {
    #[cfg(windows)]
    c.creation_flags(crate::rex::transport::CREATE_NO_WINDOW);
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let child = c.spawn().map_err(|e| format!("couldn't start it: {e}"))?;
    let out = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| "timed out".to_string())?
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() { format!("exited with {}", out.status) } else { err });
    }
    Ok(out.stdout)
}

pub(crate) fn ssh(dest: &str, script: &str) -> Command {
    let mut c = Command::new("ssh");
    c.args(["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no"])
        .args(["--", dest, "sh", "-c", &crate::usage::remote::quote(script)]);
    c
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)
}

// ---------------------------------------------------------------- scanning

/// The roots looked at when the user hasn't set any.
const DEFAULT_ROOTS: &[&str] = &["~/code", "~/src", "~/projects", "~/source/repos"];

fn default_roots() -> Vec<String> {
    if let Ok(v) = std::env::var("REX4W_PROJECT_ROOTS") {
        let v: Vec<String> = v.split(';').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect();
        if !v.is_empty() {
            return v;
        }
    }
    DEFAULT_ROOTS.iter().map(|s| s.to_string()).collect()
}

/// The roots a scan uses (the user's, else the defaults), for the dialog and Settings.
#[tauri::command]
pub fn rex_projects_default_roots() -> Vec<String> {
    default_roots()
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Repo {
    pub name: String,
    /// As the server's terminals take it: a Windows path on This PC (`\\wsl.localhost\…`
    /// for a WSL distro's folder), a Linux path on WSL and ssh.
    pub path: String,
    /// On This PC: the WSL distro the folder is in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distro: Option<String>,
}

/// Most directory reads per root; keeps a scan cheap on huge folders.
const MAX_READS: usize = 300;
const MAX_RESULTS: usize = 400;

/// Is `dir` a repository? A `.git` folder or file (worktrees and submodules have a file).
fn is_repo(dir: &Path) -> bool {
    dir.join(".git").exists()
}

fn skip(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target" | "vendor" | "__pycache__")
}

/// Repositories that are children or grandchildren of `root`. A repository's
/// own subfolders are not looked into.
pub fn scan_dir(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut reads = 0;
    let subdirs = |dir: &Path, reads: &mut usize| -> Vec<PathBuf> {
        if *reads >= MAX_READS {
            return Vec::new();
        }
        *reads += 1;
        let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .filter(|e| !skip(&e.file_name().to_string_lossy()))
            .map(|e| e.path())
            .collect();
        v.sort();
        v
    };
    for child in subdirs(root, &mut reads) {
        if out.len() >= MAX_RESULTS {
            break;
        }
        if is_repo(&child) {
            out.push(child);
            continue;
        }
        for grand in subdirs(&child, &mut reads) {
            if is_repo(&grand) && out.len() < MAX_RESULTS {
                out.push(grand);
            }
        }
    }
    out
}

/// Prints the folders under each root (two levels) that hold a `.git`; `~` expands on the host.
fn scan_script(roots: &[String]) -> String {
    let mut s = String::from("for r in");
    for r in roots {
        // ~ must stay unquoted to expand; the rest is quoted.
        match r.strip_prefix("~/") {
            Some(rest) => s.push_str(&format!(" ~/{}", crate::usage::remote::quote(rest))),
            None if r == "~" => s.push_str(" ~"),
            None => s.push_str(&format!(" {}", crate::usage::remote::quote(r))),
        }
    }
    s.push_str("; do [ -d \"$r\" ] || continue; for d in \"$r\"/*/ \"$r\"/*/*/; do [ -e \"${d}.git\" ] && printf '%s\\n' \"${d%/}\"; done; done 2>/dev/null | head -n 2000");
    s
}

/// Lines from `scan_script` → repositories, dropping folders inside another found one.
pub fn parse_scan(text: &str) -> Vec<Repo> {
    let mut paths: Vec<String> = text.lines().map(str::trim).filter(|l| l.starts_with('/')).map(String::from).collect();
    paths.sort();
    paths.dedup();
    let mut out: Vec<String> = Vec::new();
    for p in paths {
        if out.iter().any(|o| p.starts_with(&format!("{o}/"))) {
            continue;
        }
        if p.split('/').any(|part| part.starts_with('.') || part == "node_modules") {
            continue;
        }
        out.push(p);
    }
    out.into_iter().take(MAX_RESULTS).map(|p| Repo { name: p.rsplit('/').next().unwrap_or(&p).to_string(), path: p, distro: None }).collect()
}

fn expand_local(root: &str) -> Option<PathBuf> {
    match root.strip_prefix("~") {
        Some("") => home_dir(),
        Some(rest) if rest.starts_with('/') || rest.starts_with('\\') => home_dir().map(|h| h.join(rest.trim_start_matches(['/', '\\']))),
        _ => Some(PathBuf::from(root)),
    }
}

fn expand_linux(root: &str, home: &str) -> String {
    match root.strip_prefix("~") {
        Some("") => home.to_string(),
        Some(rest) if rest.starts_with('/') => format!("{}{rest}", home.trim_end_matches('/')),
        _ => root.to_string(),
    }
}

async fn scan(fs: &Fs, roots: &[String]) -> CmdResult<Vec<Repo>> {
    match fs {
        Fs::Local => {
            let wroots = wsl_roots(roots);
            let roots: Vec<PathBuf> = roots.iter().filter(|r| !r.starts_with('/')).filter_map(|r| expand_local(r)).collect();
            let mut out = tokio::task::spawn_blocking(move || {
                let mut seen = std::collections::HashSet::new();
                let mut out = Vec::new();
                for r in roots {
                    for p in scan_dir(&r) {
                        let s = p.display().to_string();
                        if seen.insert(s.to_lowercase()) {
                            out.push(Repo { name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), path: s, distro: None });
                        }
                    }
                }
                out
            })
            .await
            .map_err(|e| e.to_string())?;
            // The running WSL distros' folders too, as \\wsl.localhost paths: a
            // terminal of This PC opened there is a WSL shell in that folder.
            if !wroots.is_empty() {
                for distro in wsl_scan_distros().await {
                    if let Ok(found) = scan_wsl(&distro, &wroots).await {
                        out.extend(found.into_iter().map(|r| Repo { path: wsl_unc(&distro, &r.path).display().to_string(), distro: Some(distro.clone()), ..r }));
                    }
                }
            }
            out.truncate(MAX_RESULTS);
            Ok(out)
        }
        Fs::Wsl(distro) => scan_wsl(distro, roots).await,
        Fs::Ssh(dest) => {
            let out = run_output(ssh(dest, &scan_script(roots)), Duration::from_secs(20)).await?;
            Ok(parse_scan(&String::from_utf8_lossy(&out)))
        }
    }
}

/// Repositories in a distro, as Linux paths (`~` expands to the distro's `$HOME`).
async fn scan_wsl(distro: &str, roots: &[String]) -> CmdResult<Vec<Repo>> {
    let home = wsl_home(distro).await?;
    let roots: Vec<String> = roots.iter().map(|r| expand_linux(r, &home)).filter(|r| r.starts_with('/')).collect();
    let distro = distro.to_string();
    tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        for r in roots {
            let unc = wsl_unc(&distro, &r);
            for p in scan_dir(&unc) {
                // Back to the Linux path: the part after the root, with forward slashes.
                let rel = p.strip_prefix(&unc).map(|x| x.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                let path = join_linux(&r, &rel);
                out.push(Repo { name: path.rsplit('/').next().unwrap_or("").to_string(), path, distro: None });
            }
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}

/// The roots that make sense inside a distro: `~…` and Linux paths. Self-tests
/// scan no distro unless `REX4W_PROJECT_WSL_ROOTS` (`;`-separated) names roots.
fn wsl_roots(roots: &[String]) -> Vec<String> {
    if autotest() {
        return std::env::var("REX4W_PROJECT_WSL_ROOTS").unwrap_or_default().split(';').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect();
    }
    roots.iter().filter(|r| r.as_str() == "~" || r.starts_with("~/") || r.starts_with('/')).cloned().collect()
}

pub(crate) fn is_docker(distro: &str) -> bool {
    distro.to_ascii_lowercase().starts_with("docker-desktop")
}

/// The distros This PC's scan looks into: the running ones (a scan never starts
/// one), Docker's own left out. Self-tests: only `REX4W_PROJECT_WSL`.
async fn wsl_scan_distros() -> Vec<String> {
    if autotest() {
        return std::env::var("REX4W_PROJECT_WSL").ok().filter(|d| !d.is_empty()).into_iter().collect();
    }
    discovery::wsl_list(&["-l", "--running", "-q"]).await.into_iter().filter(|d| !is_docker(d)).collect()
}

/// The `*` line of `wsl -l -v`: the default distro.
pub fn parse_default_distro(listing: &str) -> Option<String> {
    listing.lines().find_map(|l| l.trim().strip_prefix('*')).and_then(|rest| rest.split_whitespace().next()).map(String::from)
}

/// The distro a Linux path typed on This PC means: the default one (else the
/// first that isn't Docker's). Self-tests: `REX4W_PROJECT_WSL`.
pub(crate) async fn wsl_default_distro() -> Option<String> {
    if autotest() {
        return std::env::var("REX4W_PROJECT_WSL").ok().filter(|d| !d.is_empty());
    }
    let lines = discovery::wsl_list(&["-l", "-v"]).await;
    parse_default_distro(&lines.join("\n")).or_else(|| lines.iter().skip(1).filter_map(|l| l.split_whitespace().next()).find(|d| !is_docker(d)).map(String::from))
}

/// `C:\x`, `C:/x` or `C:` → (`c`, `x`).
pub(crate) fn drive_path(p: &str) -> Option<(char, String)> {
    let b = p.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b.len() == 2 || b[2] == b'\\' || b[2] == b'/') {
        let rest = p[2..].replace('\\', "/").trim_matches('/').to_string();
        return Some(((b[0] as char).to_ascii_lowercase(), rest));
    }
    None
}

/// `\\wsl.localhost\D\x` or `\\wsl$\D\x` → (`D`, `/x`).
pub fn unc_wsl(p: &str) -> Option<(String, String)> {
    let q = p.replace('/', "\\");
    let lower = q.to_ascii_lowercase();
    let rest = [r"\\wsl.localhost\", r"\\wsl$\"].iter().find_map(|pre| lower.starts_with(pre).then(|| &q[pre.len()..]))?;
    let (distro, path) = rest.split_once('\\').unwrap_or((rest, ""));
    if distro.is_empty() {
        return None;
    }
    let path = path.replace('\\', "/");
    let path = path.trim_end_matches('/');
    Some((distro.to_string(), if path.is_empty() { "/".into() } else { format!("/{}", path.trim_start_matches('/')) }))
}

/// A Linux path on This PC: `/mnt/c/x` is `C:\x`; anything else is in `distro`.
pub fn linux_to_local(linux: &str, distro: Option<&str>) -> CmdResult<String> {
    let parts: Vec<&str> = linux.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() >= 2 && parts[0] == "mnt" && parts[1].len() == 1 && parts[1].as_bytes()[0].is_ascii_alphabetic() {
        return Ok(format!("{}:\\{}", parts[1].to_ascii_uppercase(), parts[2..].join("\\")));
    }
    let d = distro.ok_or("no WSL distro for a Linux path; type a Windows path, or \\\\wsl.localhost\\<distro>\\…")?;
    Ok(wsl_unc(d, linux).display().to_string())
}

/// A folder typed for a server, in the form that server's terminals take:
/// - This PC: a Linux path is a WSL folder (`/mnt/c/x` is `C:\x`), `\\wsl$\` becomes `\\wsl.localhost\`;
/// - a WSL server: `C:\x` is `/mnt/c/x`, its own `\\wsl.localhost\…` folders their Linux path;
/// - ssh: as typed.
fn resolve_path(fs: &Fs, path: &str, default_distro: Option<&str>) -> CmdResult<String> {
    let p = path.trim();
    match fs {
        Fs::Local => {
            if p.starts_with('/') {
                return linux_to_local(p, default_distro);
            }
            if let Some((d, linux)) = unc_wsl(p) {
                return Ok(wsl_unc(&d, &linux).display().to_string());
            }
            Ok(p.to_string())
        }
        Fs::Wsl(distro) => {
            if let Some((drive, rest)) = drive_path(p) {
                return Ok(if rest.is_empty() { format!("/mnt/{drive}") } else { format!("/mnt/{drive}/{rest}") });
            }
            if let Some((d, linux)) = unc_wsl(p) {
                if d.eq_ignore_ascii_case(distro) {
                    return Ok(linux);
                }
                return Err(format!("{p} is in {d}, not {distro}"));
            }
            Ok(p.to_string())
        }
        Fs::Ssh(_) => Ok(p.to_string()),
    }
}

/// A typed folder as the server takes it (see `resolve_path`).
#[tauri::command]
pub async fn rex_projects_resolve(state: State<'_, AppState>, server: String, path: String) -> CmdResult<String> {
    let fs = match fs_of(&state, &server) {
        Ok(fs) => fs,
        Err(_) => return Ok(path),
    };
    let distro = if fs == Fs::Local && path.trim().starts_with('/') { wsl_default_distro().await } else { None };
    resolve_path(&fs, &path, distro.as_deref())
}

type ScanCache = HashMap<String, (Instant, Vec<Repo>)>;
fn cache() -> &'static Mutex<ScanCache> {
    static C: OnceLock<Mutex<ScanCache>> = OnceLock::new();
    C.get_or_init(Default::default)
}
const CACHE_TTL: Duration = Duration::from_secs(300);

/// Git repositories under `roots` (empty: the defaults) on a server. Cached
/// for a few minutes per server and roots unless `refresh`.
#[tauri::command]
pub async fn rex_projects_scan(state: State<'_, AppState>, server: String, roots: Vec<String>, refresh: bool) -> CmdResult<Value> {
    let roots = if roots.iter().all(|r| r.trim().is_empty()) { default_roots() } else { roots };
    let fs = fs_of(&state, &server)?;
    let key = format!("{server}\n{}", roots.join("\n"));
    if !refresh {
        if let Some((at, v)) = cache().lock().unwrap().get(&key) {
            if at.elapsed() < CACHE_TTL {
                return Ok(json!({"repos": v, "roots": roots, "cached": true}));
            }
        }
    }
    let repos = scan(&fs, &roots).await?;
    cache().lock().unwrap().insert(key, (Instant::now(), repos.clone()));
    Ok(json!({"repos": repos, "roots": roots, "cached": false}))
}

// ---------------------------------------------------------------- browsing

/// Subfolders of a folder on a server, for browsing. `path` empty or `~` is the
/// home folder. Returns `{path, parent, dirs: [{name, path, git}]}`.
#[tauri::command]
pub async fn rex_projects_list_dir(state: State<'_, AppState>, server: String, path: String) -> CmdResult<Value> {
    let fs = fs_of(&state, &server)?;
    let distro = if fs == Fs::Local && path.trim().starts_with('/') { wsl_default_distro().await } else { None };
    let path = resolve_path(&fs, &path, distro.as_deref())?;
    match fs {
        Fs::Local => {
            let p = if path.is_empty() { "~".into() } else { path };
            let dir = expand_local(&p).ok_or("no home folder")?;
            tokio::task::spawn_blocking(move || list_local(&dir, |x| x.display().to_string())).await.map_err(|e| e.to_string())?
        }
        Fs::Wsl(distro) => {
            let home = wsl_home(&distro).await?;
            let linux = expand_linux(if path.is_empty() { "~" } else { &path }, &home);
            if !linux.starts_with('/') {
                return Err(format!("not a Linux path: {linux}"));
            }
            let unc = wsl_unc(&distro, &linux);
            let base = linux.clone();
            tokio::task::spawn_blocking(move || {
                let mut v = list_local(&unc, |x| x.display().to_string())?;
                // Report Linux paths, which the distro's terminals take.
                v["path"] = json!(base);
                let parent = base.trim_end_matches('/').rsplit_once('/').map(|(p, _)| if p.is_empty() { "/" } else { p }).filter(|_| base != "/");
                v["parent"] = json!(parent);
                if let Some(dirs) = v["dirs"].as_array_mut() {
                    for d in dirs {
                        let name = d["name"].as_str().unwrap_or("").to_string();
                        d["path"] = json!(join_linux(&base, &name));
                    }
                }
                Ok(v)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        Fs::Ssh(dest) => {
            let target = if path.is_empty() || path == "~" { "~".to_string() } else { path.clone() };
            let cd = match target.strip_prefix("~") {
                Some("") => "cd".to_string(),
                Some(rest) if rest.starts_with('/') => format!("cd ~/{}", crate::usage::remote::quote(rest.trim_start_matches('/'))),
                _ => format!("cd {}", crate::usage::remote::quote(&target)),
            };
            let script = format!("{cd} || exit 3; pwd; for d in */ .[!.]*/; do [ -d \"$d\" ] || continue; if [ -e \"${{d}}.git\" ]; then printf 'g %s\\n' \"${{d%/}}\"; else printf 'd %s\\n' \"${{d%/}}\"; fi; done 2>/dev/null | head -n 1000");
            let out = run_output(ssh(&dest, &script), Duration::from_secs(20)).await?;
            Ok(parse_listing(&String::from_utf8_lossy(&out)))
        }
    }
}

fn list_local(dir: &Path, show: impl Fn(&Path) -> String) -> CmdResult<Value> {
    let rd = std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut dirs: Vec<(String, PathBuf)> = rd
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
        .collect();
    dirs.sort_by_key(|(n, _)| n.to_lowercase());
    dirs.truncate(1000);
    let list: Vec<Value> = dirs.iter().map(|(n, p)| json!({"name": n, "path": show(p), "git": is_repo(p)})).collect();
    Ok(json!({"path": show(dir), "parent": dir.parent().map(&show), "dirs": list}))
}

/// The ssh listing: the folder (`pwd`), then `g name` / `d name` lines.
pub fn parse_listing(text: &str) -> Value {
    let mut lines = text.lines();
    let base = lines.next().unwrap_or("/").trim().to_string();
    let mut dirs: Vec<Value> = lines
        .filter_map(|l| {
            let (kind, name) = l.split_once(' ')?;
            Some(json!({"name": name, "path": join_linux(&base, name), "git": kind == "g"}))
        })
        .collect();
    dirs.sort_by_key(|d| d["name"].as_str().unwrap_or("").to_lowercase());
    let parent = base.trim_end_matches('/').rsplit_once('/').map(|(p, _)| if p.is_empty() { "/".to_string() } else { p.to_string() }).filter(|_| base != "/");
    json!({"path": base, "parent": parent, "dirs": dirs})
}

// ---------------------------------------------------------------- reveal

/// Show a project folder in Explorer: This PC paths, and WSL paths through
/// `\\wsl.localhost`. Self-tests print the folder instead.
#[tauri::command]
pub fn rex_projects_reveal(state: State<'_, AppState>, server: String, path: String) -> CmdResult<String> {
    let target = match fs_of(&state, &server)? {
        Fs::Local => PathBuf::from(&path),
        Fs::Wsl(d) => wsl_unc(&d, &path),
        Fs::Ssh(_) => return Err("the folder is on another machine".into()),
    };
    let shown = target.display().to_string();
    if autotest() {
        println!("AUTOTEST {}", json!({"reveal": shown, "suppressed": true}));
        return Ok(shown);
    }
    if !target.is_dir() {
        return Err(format!("{shown} isn't a folder here"));
    }
    std::process::Command::new("explorer.exe").arg(&target).spawn().map_err(|e| format!("Explorer: {e}"))?;
    Ok(shown)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unc_paths() {
        assert_eq!(wsl_unc("Debian", "/home/u/x"), PathBuf::from(r"\\wsl.localhost\Debian\home\u\x"));
        assert_eq!(wsl_unc("Ubuntu-22.04", "/"), PathBuf::from(r"\\wsl.localhost\Ubuntu-22.04"));
    }

    #[test]
    fn expand() {
        assert_eq!(expand_linux("~/code", "/home/u"), "/home/u/code");
        assert_eq!(expand_linux("~", "/home/u/"), "/home/u/");
        assert_eq!(expand_linux("/srv", "/home/u"), "/srv");
    }

    #[test]
    fn resolve_typed_paths() {
        let pc = Fs::Local;
        assert_eq!(resolve_path(&pc, "/home/u/x", Some("Debian")).unwrap(), r"\\wsl.localhost\Debian\home\u\x");
        assert_eq!(resolve_path(&pc, "/mnt/c/Projects/x/", Some("Debian")).unwrap(), r"C:\Projects\x");
        assert_eq!(resolve_path(&pc, "/mnt/d", None).unwrap(), r"D:\");
        assert!(resolve_path(&pc, "/home/u", None).is_err());
        assert_eq!(resolve_path(&pc, r"\\wsl$\Ubuntu\srv\a\", None).unwrap(), r"\\wsl.localhost\Ubuntu\srv\a");
        assert_eq!(resolve_path(&pc, r"C:\x", None).unwrap(), r"C:\x");
        assert_eq!(resolve_path(&pc, "~/code", None).unwrap(), "~/code");
        let w = Fs::Wsl("Debian".into());
        assert_eq!(resolve_path(&w, r"C:\Projects\x", None).unwrap(), "/mnt/c/Projects/x");
        assert_eq!(resolve_path(&w, "D:/a/b/", None).unwrap(), "/mnt/d/a/b");
        assert_eq!(resolve_path(&w, "C:", None).unwrap(), "/mnt/c");
        assert_eq!(resolve_path(&w, r"\\wsl.localhost\debian\home\u", None).unwrap(), "/home/u");
        assert_eq!(resolve_path(&w, r"\\wsl.localhost\Debian", None).unwrap(), "/");
        assert!(resolve_path(&w, r"\\wsl.localhost\Ubuntu\home", None).is_err());
        assert_eq!(resolve_path(&w, "~/x", None).unwrap(), "~/x");
        assert_eq!(resolve_path(&Fs::Ssh("h".into()), r"C:\x", None).unwrap(), r"C:\x");
    }

    #[test]
    fn default_distro() {
        let l = "  NAME              STATE           VERSION\n* Debian            Running         2\n  docker-desktop    Stopped         2";
        assert_eq!(parse_default_distro(l).as_deref(), Some("Debian"));
        assert_eq!(parse_default_distro("  NAME STATE\n  Ubuntu Running 2"), None);
    }

    #[test]
    fn wsl_roots_filter() {
        if std::env::var_os("REX4W_AUTOTEST").is_some() {
            return;
        }
        let r = wsl_roots(&["~/code".into(), r"D:\src".into(), "/srv".into(), "~".into(), r"~\win".into()]);
        assert_eq!(r, vec!["~/code", "/srv", "~"]);
    }

    #[test]
    fn ssh_scan_lines() {
        let r = parse_scan("/home/u/code/a\n/home/u/code/a/vendor/x\n/home/u/code/g/b\nnoise\n/home/u/code/.hidden/c\n");
        assert_eq!(r.iter().map(|x| x.path.as_str()).collect::<Vec<_>>(), vec!["/home/u/code/a", "/home/u/code/g/b"]);
        assert_eq!(r[1].name, "b");
    }

    #[test]
    fn script_quotes_roots() {
        let s = scan_script(&["~/code".into(), "/srv/it's".into()]);
        assert!(s.starts_with("for r in ~/'code' '/srv/it'\\''s';"), "{s}");
    }

    #[test]
    fn ssh_listing() {
        let v = parse_listing("/home/u\nd b\ng a\n");
        assert_eq!(v["path"], "/home/u");
        assert_eq!(v["parent"], "/home");
        assert_eq!(v["dirs"][0]["name"], "a");
        assert_eq!(v["dirs"][0]["git"], true);
        assert_eq!(v["dirs"][0]["path"], "/home/u/a");
        assert_eq!(parse_listing("/\nd etc\n")["parent"], Value::Null);
    }

    #[test]
    fn local_scan() {
        let t = std::env::temp_dir().join(format!("rex4w-scan-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&t);
        for d in ["a/.git", "a/inner/.git", "grp/b/.git", "plain/x", "deep/one/two/.git", ".hidden/c/.git", "node_modules/m/.git"] {
            std::fs::create_dir_all(t.join(d)).unwrap();
        }
        let found: Vec<String> = scan_dir(&t).iter().map(|p| p.strip_prefix(&t).unwrap().to_string_lossy().replace('\\', "/")).collect();
        let _ = std::fs::remove_dir_all(&t);
        assert_eq!(found, vec!["a", "grp/b"]);
    }
}
