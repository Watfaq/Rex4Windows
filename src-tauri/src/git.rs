//! Read-only git for the file panel: what changed in a folder's repository
//! (`git status`) and one file's changes (`git diff`), on This PC, in a WSL
//! distro (a `\\wsl.localhost\…` folder on This PC, or a WSL server) and on
//! `ssh://` servers. Only commands that never write: `GIT_OPTIONAL_LOCKS=0`
//! keeps `git status` from refreshing the index, so a status never takes
//! `index.lock` from a git command the user runs at the same time.

use crate::projects::{self, Fs};
use crate::AppState;
use serde::Serialize;
use serde_json::{Value, json};
use std::process::Stdio;
use std::time::Duration;
use tauri::State;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

type CmdResult<T> = Result<T, String>;

/// Most bytes read from one git command (a bigger diff is cut, and says so).
const MAX_OUT: usize = 2 * 1024 * 1024;
/// Most entries a status lists.
const MAX_ENTRIES: usize = 3000;

/// Where git runs, and the folder in that place's own form.
#[derive(Clone, Debug, PartialEq)]
pub enum Runner {
    Local,
    Wsl(String),
    Ssh(String),
}

/// A folder of a server as git there takes it. On This PC a WSL folder
/// (`\\wsl.localhost\D\…`, or a Linux path in the default distro) runs the
/// distro's own git, which is quicker than Windows git over the share and
/// doesn't trip over the "dubious ownership" check. On a WSL server `C:\x` is `/mnt/c/x`.
pub(crate) fn place(fs: &Fs, path: &str, default_distro: Option<&str>) -> CmdResult<(Runner, String)> {
    let p = path.trim();
    match fs {
        Fs::Local => {
            if let Some((d, linux)) = projects::unc_wsl(p) {
                return Ok((Runner::Wsl(d), linux));
            }
            if p.starts_with('/') {
                let local = projects::linux_to_local(p, default_distro)?;
                if let Some((d, linux)) = projects::unc_wsl(&local) {
                    return Ok((Runner::Wsl(d), linux));
                }
                return Ok((Runner::Local, local));
            }
            Ok((Runner::Local, p.to_string()))
        }
        Fs::Wsl(d) => {
            if let Some((drive, rest)) = projects::drive_path(p) {
                return Ok((Runner::Wsl(d.clone()), if rest.is_empty() { format!("/mnt/{drive}") } else { format!("/mnt/{drive}/{rest}") }));
            }
            if let Some((ud, linux)) = projects::unc_wsl(p) {
                return Ok((Runner::Wsl(ud), linux));
            }
            Ok((Runner::Wsl(d.clone()), p.to_string()))
        }
        Fs::Ssh(dest) => Ok((Runner::Ssh(dest.clone()), p.to_string())),
    }
}

/// A path git printed (in `runner`'s form) as the file panel shows it for the server.
pub(crate) fn shown(runner: &Runner, fs: &Fs, p: &str) -> String {
    match (runner, fs) {
        (Runner::Wsl(d), Fs::Local) => projects::wsl_unc(d, p).display().to_string(),
        (Runner::Local, _) => p.replace('/', "\\"),
        _ => p.to_string(),
    }
}

/// `cd` to a folder in sh: `~` and `~/…` expand, the rest is quoted.
fn sh_cd(dir: &str) -> String {
    let q = crate::usage::remote::quote;
    match dir.strip_prefix('~') {
        Some("") => "cd".into(),
        Some(rest) if rest.starts_with('/') => format!("cd ~/{}", q(rest.trim_start_matches('/'))),
        _ => format!("cd {}", q(dir)),
    }
}

/// Where programs git starts itself are (git-lfs for a filter or a hook) that a shell which isn't a
/// login shell misses, Homebrew's first of all. Last in PATH, so git itself stays the one it was.
const MORE_PATH: &str = r#"export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/home/linuxbrew/.linuxbrew/bin:$HOME/.local/bin""#;

/// The command that runs `git <args>` in `dir`.
fn command(runner: &Runner, dir: &str, args: &[&str]) -> Command {
    match runner {
        Runner::Local => {
            let mut c = Command::new("git");
            c.arg("-C").arg(dir).args(args);
            c.env("GIT_OPTIONAL_LOCKS", "0").env("GIT_TERMINAL_PROMPT", "0").env("LC_ALL", "C");
            c
        }
        Runner::Wsl(d) => {
            let mut c = Command::new("wsl.exe");
            // The app's SSH agent in the distro (agent.rs), for a fetch over ssh: wsl.exe's own
            // environment has none. The folder is $0 and git's arguments "$@", so nothing is quoted.
            const SH: &str = r#"s="$HOME/.rex4w/ssh-agent.sock"; [ -z "$SSH_AUTH_SOCK" ] && [ -S "$s" ] && export SSH_AUTH_SOCK="$s"; GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 LC_ALL=C exec git -C "$0" "$@""#;
            c.args(["-d", d, "--cd", "/", "-e", "sh", "-c", &format!("{MORE_PATH}; {SH}"), dir]).args(args);
            c
        }
        Runner::Ssh(dest) => {
            let q = crate::usage::remote::quote;
            let script = format!("{} || exit 3; {MORE_PATH}; GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 LC_ALL=C exec git {}", sh_cd(dir), args.iter().map(|a| q(a)).collect::<Vec<_>>().join(" "));
            projects::ssh(dest, &script)
        }
    }
}

/// Stdout (at most MAX_OUT bytes, and whether there was more), stderr and the exit code.
pub(crate) async fn run(runner: &Runner, dir: &str, args: &[&str]) -> CmdResult<(Vec<u8>, bool, String, i32)> {
    run_cmd(command(runner, dir, args), "git").await
}

/// The command that runs GitHub's `gh <args>` in `dir` (read-only uses: `gh pr view`). Never
/// prompts. Self-tests may name a stand-in for This PC's gh (`REX4W_GH`).
fn gh_command(runner: &Runner, dir: &str, args: &[&str]) -> Command {
    const ENV: [(&str, &str); 4] = [("GH_PROMPT_DISABLED", "1"), ("GH_NO_UPDATE_NOTIFIER", "1"), ("NO_COLOR", "1"), ("GIT_TERMINAL_PROMPT", "0")];
    match runner {
        Runner::Local => {
            let gh = std::env::var("REX4W_GH").ok().filter(|g| !g.is_empty() && std::env::var_os("REX4W_AUTOTEST").is_some()).unwrap_or_else(|| "gh".into());
            let mut c = Command::new(gh);
            c.args(args).current_dir(dir);
            for (k, v) in ENV {
                c.env(k, v);
            }
            c
        }
        Runner::Wsl(d) => {
            let mut c = Command::new("wsl.exe");
            c.args(["-d", d, "--cd", dir, "-e", "env"]);
            for (k, v) in ENV {
                c.arg(format!("{k}={v}"));
            }
            c.arg("gh").args(args);
            c
        }
        Runner::Ssh(dest) => {
            let q = crate::usage::remote::quote;
            let env: Vec<String> = ENV.iter().map(|(k, v)| format!("{k}={v}")).collect();
            // A non-login shell: Homebrew's gh isn't on PATH on macOS.
            let script = format!(
                "{} || exit 3; PATH=\"$PATH:/opt/homebrew/bin:/usr/local/bin\" {} exec gh {}",
                sh_cd(dir),
                env.join(" "),
                args.iter().map(|a| q(a)).collect::<Vec<_>>().join(" ")
            );
            projects::ssh(dest, &script)
        }
    }
}

pub(crate) async fn run_cmd(c: Command, what: &str) -> CmdResult<(Vec<u8>, bool, String, i32)> {
    run_cmd_input(c, what, None).await
}

/// `run_cmd`, writing `input` to the command's stdin first (then closing it).
async fn run_cmd_input(mut c: Command, what: &str, input: Option<Vec<u8>>) -> CmdResult<(Vec<u8>, bool, String, i32)> {
    #[cfg(windows)]
    c.creation_flags(crate::rex::transport::CREATE_NO_WINDOW);
    c.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = c.spawn().map_err(|e| format!("couldn't start {what}: {e}"))?;
    if let (Some(data), Some(mut sin)) = (input, child.stdin.take()) {
        use tokio::io::AsyncWriteExt;
        sin.write_all(&data).await.map_err(|e| format!("{what}: {e}"))?;
        drop(sin);
    }
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let work = async {
        let mut buf = Vec::new();
        let mut chunk = vec![0u8; 64 * 1024];
        let mut cut = false;
        loop {
            let n = out.read(&mut chunk).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            if buf.len() + n > MAX_OUT {
                buf.extend_from_slice(&chunk[..MAX_OUT - buf.len()]);
                cut = true;
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
        }
        if cut {
            let _ = child.start_kill();
        }
        let mut e = Vec::new();
        let _ = err.read_to_end(&mut e).await;
        let code = child.wait().await.map_err(|e| e.to_string())?.code().unwrap_or(-1);
        Ok::<_, String>((buf, cut, String::from_utf8_lossy(&e).trim().to_string(), if cut { 0 } else { code }))
    };
    tokio::time::timeout(Duration::from_secs(30), work).await.map_err(|_| format!("{what} took too long"))?
}

/// Checks of a PR (`statusCheckRollup`): passed, failed, still running.
pub fn check_counts(rollup: &Value) -> (u32, u32, u32) {
    let (mut ok, mut bad, mut wait) = (0, 0, 0);
    for c in rollup.as_array().into_iter().flatten() {
        let s = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("").to_ascii_uppercase();
        // CheckRun: status + conclusion; StatusContext: state.
        let v = if !s("conclusion").is_empty() { s("conclusion") } else if !s("state").is_empty() { s("state") } else { s("status") };
        match v.as_str() {
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => ok += 1,
            "FAILURE" | "ERROR" | "CANCELLED" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => bad += 1,
            _ => wait += 1,
        }
    }
    (ok, bad, wait)
}

/// The pull request of a folder's current branch, from `gh pr view` where the repository is:
/// `{branch, pr: {number, title, state, url, draft, review, checks: {ok, bad, wait}} | null}`.
/// No gh, not signed in or no PR: `pr` is null and `why` says which (never an error).
#[tauri::command]
pub async fn rex_pr_info(state: State<'_, AppState>, server: String, path: String, url: Option<String>) -> CmdResult<Value> {
    let (_, runner, dir) = target(&state, &server, &path).await?;
    // A PR named by its link (one Claude Code linked): its state and checks, wherever gh is signed in.
    let url = url.filter(|u| u.starts_with("https://"));
    if let Some(u) = &url {
        return pr_view(&runner, &dir, Some(u), None).await;
    }
    // The branch, also before its first commit; detached HEAD: none (gh then finds nothing).
    let (b, _, _, code) = run(&runner, &dir, &["symbolic-ref", "-q", "--short", "HEAD"]).await?;
    if code != 0 {
        let (_, _, _, inside) = run(&runner, &dir, &["rev-parse", "--is-inside-work-tree"]).await?;
        if inside != 0 {
            return Ok(json!({"repo": false}));
        }
        return Ok(json!({"repo": true, "branch": null, "pr": null, "why": "detached HEAD"}));
    }
    let branch = String::from_utf8_lossy(&b).trim().to_string();
    pr_view(&runner, &dir, None, Some(branch)).await
}

async fn pr_view(runner: &Runner, dir: &str, url: Option<&str>, branch: Option<String>) -> CmdResult<Value> {
    const FIELDS: &str = "number,title,state,url,isDraft,reviewDecision,statusCheckRollup,headRefName,baseRefName,updatedAt,author,additions,deletions";
    let args: Vec<&str> = match url {
        Some(u) => vec!["pr", "view", u, "--json", FIELDS],
        None => vec!["pr", "view", "--json", FIELDS],
    };
    let (out, _, err, code) = match run_cmd(gh_command(runner, dir, &args), "gh").await {
        Ok(r) => r,
        Err(e) => return Ok(json!({"repo": true, "branch": branch, "pr": null, "why": e})),
    };
    if code != 0 {
        let why: String = err.lines().next().unwrap_or("").chars().take(200).collect();
        return Ok(json!({"repo": true, "branch": branch, "pr": null, "why": why}));
    }
    let v: Value = serde_json::from_slice(&out).unwrap_or(Value::Null);
    let url = v["url"].as_str().unwrap_or("");
    if v["number"].as_u64().is_none() || !url.starts_with("https://") {
        return Ok(json!({"repo": true, "branch": branch, "pr": null, "why": "no pr"}));
    }
    let (ok, bad, wait) = check_counts(&v["statusCheckRollup"]);
    Ok(json!({"repo": true, "branch": branch, "pr": {
        "number": v["number"], "title": v["title"], "state": v["state"], "url": url,
        "draft": v["isDraft"].as_bool().unwrap_or(false), "review": v["reviewDecision"],
        "checks": {"ok": ok, "bad": bad, "wait": wait}, "updated": v["updatedAt"], "branch": v["headRefName"],
        "base": v["baseRefName"], "author": v["author"]["login"], "additions": v["additions"], "deletions": v["deletions"],
        "runs": check_runs(&v["statusCheckRollup"]),
    }}))
}

/// Each check of a PR, short, for the list's check bar: `{name, s: ok|bad|wait|skip, start, end, url}`.
fn check_runs(rollup: &Value) -> Value {
    let runs: Vec<Value> = rollup
        .as_array()
        .into_iter()
        .flatten()
        .take(60)
        .map(|c| {
            let s = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            let v = [s("conclusion"), s("state"), s("status")].into_iter().find(|x| !x.is_empty()).unwrap_or_default().to_ascii_uppercase();
            let kind = match v.as_str() {
                "SUCCESS" | "NEUTRAL" => "ok",
                "SKIPPED" => "skip",
                "FAILURE" | "ERROR" | "CANCELLED" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => "bad",
                _ => "wait",
            };
            let name = if s("name").is_empty() { s("context") } else { s("name") };
            let name = if s("workflowName").is_empty() { name } else { format!("{} / {name}", s("workflowName")) };
            json!({"name": name, "s": kind, "start": c.get("startedAt"), "end": c.get("completedAt"), "url": if s("detailsUrl").is_empty() { s("targetUrl") } else { s("detailsUrl") }})
        })
        .collect();
    Value::Array(runs)
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Entry {
    /// Relative to the repository root, with `/`.
    pub path: String,
    /// Where it came from, for a rename or copy.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orig: Option<String>,
    /// The two status letters (`M `, ` M`, `??`, `A `, `R `, `UU`…).
    pub xy: String,
}

/// `git status --porcelain=v1 -z -b`: the branch line, then entries.
pub fn parse_status(out: &[u8]) -> (Option<String>, Vec<Entry>) {
    let text = String::from_utf8_lossy(out);
    let mut parts = text.split('\0');
    let mut branch = None;
    let mut entries = Vec::new();
    while let Some(rec) = parts.next() {
        if rec.is_empty() {
            continue;
        }
        if let Some(b) = rec.strip_prefix("## ") {
            branch = Some(b.split("...").next().unwrap_or(b).trim().trim_start_matches("No commits yet on ").to_string());
            continue;
        }
        if rec.len() < 4 {
            continue;
        }
        let xy = rec[..2].to_string();
        let path = rec[3..].to_string();
        let orig = if xy.starts_with('R') || xy.starts_with('C') { parts.next().map(String::from) } else { None };
        if entries.len() < MAX_ENTRIES {
            entries.push(Entry { path, orig, xy });
        }
    }
    (branch, entries)
}

pub(crate) async fn target(state: &State<'_, AppState>, server: &str, path: &str) -> CmdResult<(Fs, Runner, String)> {
    let fs = projects::fs_of(state, server)?;
    let distro = if fs == Fs::Local && path.trim().starts_with('/') { projects::wsl_default_distro().await } else { None };
    let (runner, dir) = place(&fs, path, distro.as_deref())?;
    Ok((fs, runner, dir))
}

/// The repository a folder is in and what changed in it:
/// `{repo: false}`, or `{repo: true, root, branch, entries: [{path, orig?, xy}], truncated}`.
/// `root` is in the form the server's terminals (and the file panel) use.
#[tauri::command]
pub async fn rex_git_status(state: State<'_, AppState>, server: String, path: String) -> CmdResult<Value> {
    let (fs, runner, dir) = target(&state, &server, &path).await?;
    status_at(&fs, &runner, &dir, &path).await
}

/// `asked`: the folder as the caller named it. The root is given in that form (its ancestor by
/// the depth git reports), so a path through a symlink (macOS `/tmp`, a linked home) still matches.
async fn status_at(fs: &Fs, runner: &Runner, dir: &str, asked: &str) -> CmdResult<Value> {
    let (top, _, err, code) = run(runner, dir, &["rev-parse", "--show-toplevel", "--show-prefix"]).await?;
    if code != 0 {
        if err.contains("not a git repository") || code == 128 || code == 3 {
            return Ok(json!({"repo": false}));
        }
        return Err(if err.is_empty() { format!("git exited with {code}") } else { err });
    }
    let top = String::from_utf8_lossy(&top).to_string();
    let mut lines = top.lines();
    let root_git = lines.next().unwrap_or_default().trim().to_string();
    let depth = lines.next().unwrap_or_default().trim().split('/').filter(|s| !s.is_empty()).count();
    let (out, cut, err, code) = run(runner, &root_git, &["-c", "core.quotepath=off", "status", "--porcelain=v1", "-z", "-b", "--untracked-files=all", "--ignore-submodules=dirty"]).await?;
    if code != 0 {
        return Err(if err.is_empty() { format!("git status exited with {code}") } else { err });
    }
    let (branch, entries) = parse_status(&out);
    let truncated = cut || entries.len() >= MAX_ENTRIES;
    let root = ancestor(asked, depth).filter(|_| !asked.trim().starts_with('~')).unwrap_or_else(|| shown(runner, fs, &root_git));
    Ok(json!({"repo": true, "root": root, "branch": branch, "entries": entries, "truncated": truncated}))
}

/// `p` without its last `n` components (either separator), keeping a drive or `/` root.
fn ancestor(p: &str, n: usize) -> Option<String> {
    let mut s = p.trim().trim_end_matches(['/', '\\']).to_string();
    if s.is_empty() { s = p.trim().to_string(); }
    for _ in 0..n {
        let i = s.rfind(['/', '\\'])?;
        s.truncate(i);
    }
    if s.is_empty() || (s.len() == 2 && s.ends_with(':')) { s.push(if p.contains('\\') { '\\' } else { '/' }); }
    Some(s)
}

/// One file's changes against the last commit, as a unified diff:
/// `{text, truncated}`. `untracked`: a new file, shown whole.
#[tauri::command]
pub async fn rex_git_diff(state: State<'_, AppState>, server: String, root: String, path: String, untracked: bool) -> CmdResult<Value> {
    let (_, runner, dir) = target(&state, &server, &root).await?;
    diff_at(&runner, &dir, &path, untracked).await
}

async fn diff_at(runner: &Runner, dir: &str, path: &str, untracked: bool) -> CmdResult<Value> {
    let base = ["-c", "core.quotepath=off", "diff", "--no-color", "--no-ext-diff", "--find-renames"];
    let (out, cut, err, code) = if untracked {
        let mut a: Vec<&str> = base.to_vec();
        a.extend(["--no-index", "--", "/dev/null", path]);
        run(runner, dir, &a).await?
    } else {
        let mut a: Vec<&str> = base.to_vec();
        a.extend(["HEAD", "--", path]);
        let r = run(runner, dir, &a).await?;
        if r.3 == 128 && (r.2.contains("HEAD") || r.2.contains("unknown revision")) {
            // No commit yet: what is staged is all there is.
            let mut a: Vec<&str> = base.to_vec();
            a.extend(["--cached", "--", path]);
            run(runner, dir, &a).await?
        } else {
            r
        }
    };
    // --no-index exits 1 when the files differ, which they always do here.
    if code != 0 && !(untracked && code == 1) {
        return Err(if err.is_empty() { format!("git diff exited with {code}") } else { err });
    }
    Ok(json!({"text": String::from_utf8_lossy(&out), "truncated": cut}))
}

/// `owner/repo` (with the host when it isn't github.com) of a PR link, for `gh -R`.
pub(crate) fn repo_of(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://")?;
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() < 5 || parts[3] != "pull" || parts[1].is_empty() || parts[2].is_empty() {
        return None;
    }
    let ok = |s: &str| s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if !ok(parts[0]) || !ok(parts[1]) || !ok(parts[2]) {
        return None;
    }
    Some(if parts[0] == "github.com" { format!("{}/{}", parts[1], parts[2]) } else { format!("{}/{}/{}", parts[0], parts[1], parts[2]) })
}

async fn gh_at(state: &State<'_, AppState>, server: &str, path: &str, args: &[&str]) -> CmdResult<(Vec<u8>, bool, String, i32)> {
    let (_, runner, dir) = target(state, server, path).await?;
    run_cmd(gh_command(&runner, &dir, args), "gh").await
}

/// A PR in full (`gh pr view <link> --json …`): description, author, branches, checks, files,
/// comments and reviews. `{error}` when gh can't (missing, not signed in): never an error.
/// The user's GitHub login, as gh where `path` is knows it (read only).
#[tauri::command]
pub async fn rex_gh_login(state: State<'_, AppState>, server: String, path: String) -> CmdResult<String> {
    let (out, _, err, code) = gh_at(&state, &server, &path, &["api", "user", "--jq", ".login"]).await?;
    if code != 0 {
        return Err(err);
    }
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}

#[tauri::command]
pub async fn rex_pr_detail(state: State<'_, AppState>, server: String, path: String, url: String) -> CmdResult<Value> {
    if repo_of(&url).is_none() {
        return Ok(json!({"error": "not a pull request link"}));
    }
    const FIELDS: &str = "number,title,body,author,url,state,isDraft,reviewDecision,headRefName,headRefOid,baseRefName,statusCheckRollup,files,comments,reviews,additions,deletions,changedFiles,mergeable,mergeStateStatus,createdAt,updatedAt";
    match gh_at(&state, &server, &path, &["pr", "view", &url, "--json", FIELDS]).await {
        Err(e) => Ok(json!({"error": e})),
        Ok((_, _, err, code)) if code != 0 => Ok(json!({"error": err.lines().next().unwrap_or("gh failed")})),
        Ok((out, _, _, _)) => Ok(serde_json::from_slice(&out).unwrap_or_else(|_| json!({"error": "gh printed something unexpected"}))),
    }
}

/// A PR's changes as a unified diff (`gh pr diff <link>`), cut at 2 MiB.
#[tauri::command]
pub async fn rex_pr_diff(state: State<'_, AppState>, server: String, path: String, url: String) -> CmdResult<Value> {
    if repo_of(&url).is_none() {
        return Ok(json!({"error": "not a pull request link"}));
    }
    match gh_at(&state, &server, &path, &["pr", "diff", &url, "--color", "never"]).await {
        Err(e) => Ok(json!({"error": e})),
        Ok((_, _, err, code)) if code != 0 => Ok(json!({"error": err.lines().next().unwrap_or("gh failed")})),
        Ok((out, cut, _, _)) => Ok(json!({"text": String::from_utf8_lossy(&out), "truncated": cut})),
    }
}

/// The gh command line of a PR action, or why not. Only these: comment, approve,
/// request_changes (needs text), merge (squash, merge or rebase), rerun (failed jobs of runs).
pub fn pr_action_args(url: &str, action: &str, body: &str, method: &str, runs: &[u64]) -> Result<Vec<Vec<String>>, String> {
    let repo = repo_of(url).ok_or("not a pull request link")?;
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<String>>();
    let body = body.trim();
    Ok(match action {
        "comment" if !body.is_empty() => vec![s(&["pr", "comment", url, "--body", body])],
        "comment" => return Err("write a comment first".into()),
        "approve" if body.is_empty() => vec![s(&["pr", "review", url, "--approve"])],
        "approve" => vec![s(&["pr", "review", url, "--approve", "--body", body])],
        "request_changes" if !body.is_empty() => vec![s(&["pr", "review", url, "--request-changes", "--body", body])],
        "request_changes" => return Err("say what should change".into()),
        "merge" => {
            let m = match method {
                "squash" => "--squash",
                "merge" => "--merge",
                "rebase" => "--rebase",
                _ => return Err("pick squash, merge or rebase".into()),
            };
            vec![s(&["pr", "merge", url, m])]
        }
        "ready" => vec![s(&["pr", "ready", url])],
        "draft" => vec![s(&["pr", "ready", url, "--undo"])],
        "close" => vec![s(&["pr", "close", url])],
        "reopen" => vec![s(&["pr", "reopen", url])],
        "rerun" if !runs.is_empty() => runs.iter().map(|r| s(&["run", "rerun", &r.to_string(), "--failed", "-R", &repo])).collect(),
        "rerun" => return Err("no failed runs to start again".into()),
        _ => return Err(format!("unknown action {action}")),
    })
}

/// Does one PR action the user confirmed in the PR view (`pr_action_args`), with gh where the
/// repository is: `{ok, out, error}`.
#[tauri::command]
pub async fn rex_pr_act(
    state: State<'_, AppState>,
    server: String,
    path: String,
    url: String,
    action: String,
    body: Option<String>,
    method: Option<String>,
    runs: Option<Vec<u64>>,
) -> CmdResult<Value> {
    let cmds = match pr_action_args(&url, &action, body.as_deref().unwrap_or(""), method.as_deref().unwrap_or(""), &runs.unwrap_or_default()) {
        Ok(c) => c,
        Err(e) => return Ok(json!({"ok": false, "error": e})),
    };
    let mut out = String::new();
    for c in &cmds {
        let args: Vec<&str> = c.iter().map(String::as_str).collect();
        match gh_at(&state, &server, &path, &args).await {
            Err(e) => return Ok(json!({"ok": false, "error": e, "out": out})),
            Ok((o, _, err, code)) => {
                out += String::from_utf8_lossy(&o).trim();
                if code != 0 {
                    return Ok(json!({"ok": false, "error": if err.is_empty() { format!("gh exited with {code}") } else { err }, "out": out}));
                }
            }
        }
    }
    Ok(json!({"ok": true, "out": out}))
}

/// The review threads of a PR (GraphQL, read only): `[{path, line, startLine, side, resolved,
/// outdated, comments: [{author, body, createdAt, diffHunk, url}]}]`, or `{error}`.
#[tauri::command]
pub async fn rex_pr_threads(state: State<'_, AppState>, server: String, path: String, url: String) -> CmdResult<Value> {
    let Some(repo) = repo_of(&url) else { return Ok(json!({"error": "not a pull request link"})) };
    let parts: Vec<&str> = repo.split('/').collect();
    let (host, owner, name) = match parts.as_slice() {
        [o, n] => (None, *o, *n),
        [h, o, n] => (Some(*h), *o, *n),
        _ => return Ok(json!({"error": "not a pull request link"})),
    };
    let number = url.trim_end_matches('/').rsplit('/').next().unwrap_or("").to_string();
    if number.is_empty() || !number.chars().all(|c| c.is_ascii_digit()) {
        return Ok(json!({"error": "not a pull request link"}));
    }
    const Q: &str = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{path line startLine diffSide isResolved isOutdated comments(first:50){nodes{author{login} body createdAt diffHunk url}}}}}}}";
    let (q, o, n, num) = (format!("query={Q}"), format!("owner={owner}"), format!("name={name}"), format!("number={number}"));
    let mut args = vec!["api", "graphql", "-f", &q, "-F", &o, "-F", &n, "-F", &num];
    if let Some(h) = host {
        args.extend(["--hostname", h]);
    }
    match gh_at(&state, &server, &path, &args).await {
        Err(e) => Ok(json!({"error": e})),
        Ok((_, _, err, code)) if code != 0 => Ok(json!({"error": err.lines().next().unwrap_or("gh failed")})),
        Ok((out, _, _, _)) => {
            let v: Value = serde_json::from_slice(&out).unwrap_or(Value::Null);
            let nodes = v["data"]["repository"]["pullRequest"]["reviewThreads"]["nodes"].as_array().cloned().unwrap_or_default();
            Ok(Value::Array(
                nodes
                    .iter()
                    .map(|t| {
                        json!({
                            "path": t["path"], "line": t["line"], "startLine": t["startLine"], "side": t["diffSide"],
                            "resolved": t["isResolved"].as_bool().unwrap_or(false), "outdated": t["isOutdated"].as_bool().unwrap_or(false),
                            "comments": t["comments"]["nodes"].as_array().cloned().unwrap_or_default().iter().map(|c| json!({
                                "author": c["author"]["login"], "body": c["body"], "createdAt": c["createdAt"], "diffHunk": c["diffHunk"], "url": c["url"],
                            })).collect::<Vec<_>>(),
                        })
                    })
                    .collect(),
            ))
        }
    }
}

/// The request body of a review with inline comments (POST /repos/{owner}/{repo}/pulls/{n}/reviews),
/// or why not. `event`: COMMENT, APPROVE or REQUEST_CHANGES; each comment `{path, line, side
/// (LEFT|RIGHT), start_line?, body}`.
pub fn review_body(event: &str, body: &str, comments: &[Value]) -> Result<Value, String> {
    if !["COMMENT", "APPROVE", "REQUEST_CHANGES"].contains(&event) {
        return Err(format!("unknown review kind {event}"));
    }
    let body = body.trim();
    if event == "REQUEST_CHANGES" && body.is_empty() && comments.is_empty() {
        return Err("say what should change".into());
    }
    if event == "COMMENT" && body.is_empty() && comments.is_empty() {
        return Err("write a comment first".into());
    }
    let mut cs = vec![];
    for c in comments {
        let path = c["path"].as_str().filter(|p| !p.is_empty() && !p.contains("..")).ok_or("a comment without a file")?;
        let text = c["body"].as_str().map(str::trim).filter(|b| !b.is_empty()).ok_or("an empty comment")?;
        let side = match c["side"].as_str().unwrap_or("RIGHT") {
            "LEFT" => "LEFT",
            _ => "RIGHT",
        };
        let mut o = json!({"path": path, "body": text, "side": side});
        match c["line"].as_u64() {
            Some(l) if l > 0 => {
                o["line"] = json!(l);
                if let Some(s) = c["start_line"].as_u64().filter(|s| *s > 0 && *s < l) {
                    o["start_line"] = json!(s);
                    o["start_side"] = json!(side);
                }
            }
            // A comment on the whole file.
            _ => o["subject_type"] = json!("file"),
        }
        cs.push(o);
    }
    let mut v = json!({"event": event, "comments": cs});
    if !body.is_empty() {
        v["body"] = json!(body);
    }
    Ok(v)
}

/// Submits a review the user confirmed: its text, verdict and inline comments, as one review
/// (`gh api … /reviews --method POST --input -`). `{ok, error}`.
#[tauri::command]
pub async fn rex_pr_review(
    state: State<'_, AppState>,
    server: String,
    path: String,
    url: String,
    event: String,
    body: Option<String>,
    comments: Option<Vec<Value>>,
) -> CmdResult<Value> {
    let Some(repo) = repo_of(&url) else { return Ok(json!({"ok": false, "error": "not a pull request link"})) };
    let number = url.trim_end_matches('/').rsplit('/').next().unwrap_or("").to_string();
    if number.is_empty() || !number.chars().all(|c| c.is_ascii_digit()) {
        return Ok(json!({"ok": false, "error": "not a pull request link"}));
    }
    let payload = match review_body(&event, body.as_deref().unwrap_or(""), &comments.unwrap_or_default()) {
        Ok(v) => v,
        Err(e) => return Ok(json!({"ok": false, "error": e})),
    };
    let parts: Vec<&str> = repo.split('/').collect();
    let (host, slug) = if parts.len() == 3 { (Some(parts[0].to_string()), format!("{}/{}", parts[1], parts[2])) } else { (None, repo.clone()) };
    let endpoint = format!("repos/{slug}/pulls/{number}/reviews");
    let mut args = vec!["api", endpoint.as_str(), "--method", "POST", "--input", "-"];
    if let Some(h) = &host {
        args.extend(["--hostname", h.as_str()]);
    }
    let (_, runner, dir) = target(&state, &server, &path).await?;
    let input = serde_json::to_vec(&payload).unwrap_or_default();
    match run_cmd_input(gh_command(&runner, &dir, &args), "gh", Some(input)).await {
        Err(e) => Ok(json!({"ok": false, "error": e})),
        Ok((_, _, err, code)) if code != 0 => Ok(json!({"ok": false, "error": if err.is_empty() { format!("gh exited with {code}") } else { err }})),
        Ok(_) => Ok(json!({"ok": true})),
    }
}

/// The log of a check run's failed steps (`gh run view <id> --log-failed`), its last 300 lines.
#[tauri::command]
pub async fn rex_pr_check_log(state: State<'_, AppState>, server: String, path: String, url: String, run: u64) -> CmdResult<Value> {
    let Some(repo) = repo_of(&url) else { return Ok(json!({"error": "not a pull request link"})) };
    let id = run.to_string();
    match gh_at(&state, &server, &path, &["run", "view", &id, "--log-failed", "-R", &repo]).await {
        Err(e) => Ok(json!({"error": e})),
        Ok((_, _, err, code)) if code != 0 => Ok(json!({"error": err.lines().next().unwrap_or("gh failed")})),
        Ok((out, _, _, _)) => {
            let text = String::from_utf8_lossy(&out);
            let lines: Vec<&str> = text.lines().collect();
            let from = lines.len().saturating_sub(300);
            Ok(json!({"text": lines[from..].join("\n"), "cut": from > 0}))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_bodies() {
        let c = vec![json!({"path": "src/a.rs", "line": 12, "side": "RIGHT", "body": " fix "}), json!({"path": "b.md", "body": "file note"}), json!({"path": "c.rs", "line": 9, "start_line": 5, "side": "LEFT", "body": "range"})];
        let v = review_body("COMMENT", "", &c).unwrap();
        assert_eq!(v["comments"][0], json!({"path": "src/a.rs", "body": "fix", "side": "RIGHT", "line": 12}));
        assert_eq!(v["comments"][1]["subject_type"], "file");
        assert_eq!((v["comments"][2]["start_line"].as_u64(), v["comments"][2]["start_side"].as_str()), (Some(5), Some("LEFT")));
        assert!(v.get("body").is_none());
        assert!(review_body("COMMENT", " ", &[]).is_err());
        assert!(review_body("REQUEST_CHANGES", "", &[]).is_err());
        assert!(review_body("APPROVE", "", &[]).is_ok());
        assert!(review_body("DISMISS", "x", &[]).is_err());
        assert!(review_body("COMMENT", "", &[json!({"path": "../x", "body": "a"})]).is_err());
        assert!(review_body("COMMENT", "", &[json!({"path": "x", "body": " "})]).is_err());
    }

    #[test]
    fn pr_actions() {
        let u = "https://github.com/o/r/pull/5";
        assert_eq!(repo_of(u).as_deref(), Some("o/r"));
        assert_eq!(repo_of("https://ghe.corp/o/r/pull/5").as_deref(), Some("ghe.corp/o/r"));
        assert!(repo_of("https://github.com/o/r/issues/5").is_none());
        assert!(repo_of("https://github.com/o;rm/r/pull/5").is_none());
        assert_eq!(pr_action_args(u, "approve", "", "", &[]).unwrap(), vec![vec!["pr", "review", u, "--approve"]]);
        assert_eq!(pr_action_args(u, "merge", "", "squash", &[]).unwrap(), vec![vec!["pr", "merge", u, "--squash"]]);
        assert_eq!(pr_action_args(u, "rerun", "", "", &[7]).unwrap(), vec![vec!["run", "rerun", "7", "--failed", "-R", "o/r"]]);
        assert!(pr_action_args(u, "merge", "", "", &[]).is_err());
        assert!(pr_action_args(u, "request_changes", " ", "", &[]).is_err());
        assert_eq!(pr_action_args(u, "close", "", "", &[]).unwrap(), vec![vec!["pr", "close", u]]);
        assert_eq!(pr_action_args(u, "draft", "", "", &[]).unwrap(), vec![vec!["pr", "ready", u, "--undo"]]);
        assert!(pr_action_args(u, "delete", "", "", &[]).is_err());
    }

    #[test]
    fn checks() {
        let r: Value = serde_json::from_str(r#"[{"__typename":"CheckRun","status":"COMPLETED","conclusion":"SUCCESS"},{"status":"IN_PROGRESS","conclusion":""},{"__typename":"StatusContext","state":"FAILURE"},{"conclusion":"SKIPPED"}]"#).unwrap();
        assert_eq!(check_counts(&r), (2, 1, 1));
        assert_eq!(check_counts(&Value::Null), (0, 0, 0));
    }

    #[test]
    fn status_lines() {
        let out = b"## main...origin/main [ahead 1]\0 M src/a.rs\0R  new.txt\0old.txt\0?? dir/\0A  b c.txt\0UU conflict\0";
        let (branch, e) = parse_status(out);
        assert_eq!(branch.as_deref(), Some("main"));
        assert_eq!(e.len(), 5);
        assert_eq!(e[0], Entry { path: "src/a.rs".into(), orig: None, xy: " M".into() });
        assert_eq!(e[1], Entry { path: "new.txt".into(), orig: Some("old.txt".into()), xy: "R ".into() });
        assert_eq!(e[2].path, "dir/");
        assert_eq!(e[3].path, "b c.txt");
        assert_eq!(e[4].xy, "UU");
        assert_eq!(parse_status(b"## No commits yet on main\0").0.as_deref(), Some("main"));
    }

    #[test]
    fn git_finds_its_helpers() {
        for r in [Runner::Wsl("D".into()), Runner::Ssh("u@h".into())] {
            let c = command(&r, "/r", &["status"]);
            let a = c.as_std().get_args().map(|a| a.to_string_lossy()).collect::<Vec<_>>().join(" ");
            let (path, git) = (a.find(r#"export PATH="$PATH:/opt/homebrew/bin:"#), a.find("exec git"));
            assert!(path.is_some() && path < git, "{a}");
        }
    }

    #[test]
    fn places() {
        let pc = Fs::Local;
        assert_eq!(place(&pc, r"C:\x", None).unwrap(), (Runner::Local, r"C:\x".into()));
        assert_eq!(place(&pc, r"\\wsl.localhost\Debian\home\u\p", None).unwrap(), (Runner::Wsl("Debian".into()), "/home/u/p".into()));
        assert_eq!(place(&pc, "/home/u/p", Some("Debian")).unwrap(), (Runner::Wsl("Debian".into()), "/home/u/p".into()));
        assert_eq!(place(&pc, "/mnt/c/x", Some("Debian")).unwrap(), (Runner::Local, r"C:\x".into()));
        let w = Fs::Wsl("Ubuntu".into());
        assert_eq!(place(&w, r"C:\x\y", None).unwrap(), (Runner::Wsl("Ubuntu".into()), "/mnt/c/x/y".into()));
        assert_eq!(place(&Fs::Ssh("h".into()), "~/p", None).unwrap(), (Runner::Ssh("h".into()), "~/p".into()));
        assert_eq!(shown(&Runner::Wsl("Debian".into()), &pc, "/home/u/p"), r"\\wsl.localhost\Debian\home\u\p");
        assert_eq!(shown(&Runner::Local, &pc, "C:/x/y"), r"C:\x\y");
        assert_eq!(shown(&Runner::Ssh("h".into()), &Fs::Ssh("h".into()), "/home/u"), "/home/u");
    }

    #[test]
    fn ancestors() {
        assert_eq!(ancestor("/tmp/r/a/b", 2).as_deref(), Some("/tmp/r"));
        assert_eq!(ancestor("/tmp/r/", 0).as_deref(), Some("/tmp/r"));
        assert_eq!(ancestor(r"C:\x\y", 1).as_deref(), Some(r"C:\x"));
        assert_eq!(ancestor(r"C:\x", 1).as_deref(), Some(r"C:\"));
        assert_eq!(ancestor("/a", 1).as_deref(), Some("/"));
        assert_eq!(ancestor(r"\\wsl.localhost\D\home\u\p\s", 1).as_deref(), Some(r"\\wsl.localhost\D\home\u\p"));
    }

    #[test]
    fn cd_quoting() {
        assert_eq!(sh_cd("~"), "cd");
        assert_eq!(sh_cd("~/a b"), "cd ~/'a b'");
        assert_eq!(sh_cd("/srv/it's"), "cd '/srv/it'\\''s'");
    }

    /// A repository made for the test in a temp folder on an SSH host (REX4W_TEST_SSH=user@host),
    /// read back with the same read-only commands, then removed: `cargo test -- --ignored ssh_repo`.
    #[tokio::test]
    #[ignore]
    async fn ssh_repo() {
        let Ok(dest) = std::env::var("REX4W_TEST_SSH") else { return };
        let mk = projects::ssh(&dest, "d=$(mktemp -d /tmp/rex4w-git-XXXXXX) && cd \"$d\" && git init -q -b main . && printf 'a\\nb\\nc\\n' > a.txt && printf 'x\\n' > gone.txt && git -c user.name=t -c user.email=t@t add . && git -c user.name=t -c user.email=t@t commit -qm one && printf 'a\\nB\\nc\\n' > a.txt && rm gone.txt && printf 'n\\n' > new.txt && echo \"$d\"")
            .output()
            .await
            .expect("ssh");
        let dir = String::from_utf8_lossy(&mk.stdout).trim().to_string();
        assert!(dir.starts_with("/tmp/rex4w-git-"), "mktemp: {dir:?} {}", String::from_utf8_lossy(&mk.stderr));
        let fs = Fs::Ssh(dest.clone());
        let (runner, d) = place(&fs, &dir, None).unwrap();
        let st = status_at(&fs, &runner, &d, &dir).await;
        let diff = diff_at(&runner, &dir, "a.txt", false).await;
        let new = diff_at(&runner, &dir, "new.txt", true).await;
        let none = status_at(&fs, &runner, "/", "/").await;
        let lock = projects::ssh(&dest, &format!("test -e {dir}/.git/index.lock && echo locked; rm -rf -- '{dir}'")).output().await.unwrap();
        let st = st.unwrap();
        assert_eq!(st["repo"], true);
        assert_eq!(st["root"], dir);
        assert_eq!(st["branch"], "main");
        let marks: Vec<String> = st["entries"].as_array().unwrap().iter().map(|e| format!("{}{}", e["xy"].as_str().unwrap(), e["path"].as_str().unwrap())).collect();
        assert_eq!(marks, vec![" Ma.txt", " Dgone.txt", "??new.txt"]);
        let diff = diff.unwrap()["text"].as_str().unwrap().to_string();
        assert!(diff.contains("-b\n+B\n"), "{diff}");
        assert!(new.unwrap()["text"].as_str().unwrap().contains("+n"));
        assert_eq!(none.unwrap()["repo"], false);
        assert!(!String::from_utf8_lossy(&lock.stdout).contains("locked"));
    }
}