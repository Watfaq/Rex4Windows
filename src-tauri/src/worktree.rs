//! New sessions in a git worktree of their own: `<repo>/.claude/worktrees/<name>` on a
//! new branch (the layout Claude Code uses), so a session can switch branches while the
//! main checkout has changes. Git runs where the repository is (This PC, WSL, ssh), as
//! for the Changes panel (`git::target`). Removing one only ever happens when it has no
//! changes and no commits that aren't in the main checkout's HEAD or origin's default branch.

use crate::AppState;
use crate::git::{self, Runner};
use serde_json::{Value, json};
use tauri::State;

type CmdResult<T> = Result<T, String>;

fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).trim().to_string()
}

/// A worktree folder name: letters, digits, `.`, `_`, `-`, not starting with `.` or `-`.
pub fn valid_name(n: &str) -> bool {
    !n.is_empty()
        && n.len() <= 64
        && n.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && n.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        && !n.ends_with(".lock")
        && !n.contains("..")
}

/// `git worktree list --porcelain`: (path, HEAD, branch) of each, the main checkout first.
pub fn parse_worktrees(out: &str) -> Vec<(String, String, String)> {
    let mut v = Vec::new();
    for block in out.split("\n\n") {
        let (mut p, mut h, mut b) = (String::new(), String::new(), String::new());
        for l in block.lines() {
            if let Some(x) = l.strip_prefix("worktree ") {
                p = x.to_string();
            } else if let Some(x) = l.strip_prefix("HEAD ") {
                h = x.to_string();
            } else if let Some(x) = l.strip_prefix("branch ") {
                b = x.trim_start_matches("refs/heads/").to_string();
            }
        }
        if !p.is_empty() {
            v.push((p, h, b));
        }
    }
    v
}

/// The first `task-N` that is neither a branch nor a worktree folder.
pub fn next_name(branches: &[String], folders: &[String]) -> String {
    (1..).map(|n| format!("task-{n}")).find(|n| !branches.iter().any(|b| b == n) && !folders.iter().any(|f| f == n)).unwrap()
}

async fn git_ok(r: &Runner, dir: &str, args: &[&str]) -> CmdResult<String> {
    let (out, _, err, code) = git::run(r, dir, args).await?;
    if code != 0 {
        return Err(why(args, &err, code));
    }
    Ok(text(&out))
}

fn why(args: &[&str], err: &str, code: i32) -> String {
    if err.is_empty() { format!("git {} failed ({code})", args.first().unwrap_or(&"")) } else { err.lines().last().unwrap_or(err).trim_start_matches("fatal: ").to_string() }
}

/// `git worktree add` of `target` on the new branch `branch` from `start`. Git runs the
/// repository's post-checkout hook once the worktree is complete and gives the hook's exit code as
/// its own (Git LFS's hook fails where git-lfs isn't found): the worktree is there all the same,
/// so that is a note, not an error. A checkout that fails takes its worktree away again.
async fn add(r: &Runner, dir: &str, branch: &str, target: &str, start: &str) -> CmdResult<Option<String>> {
    // `--no-track`: the branch is new work, not a copy of origin's default branch.
    let args = ["worktree", "add", "--no-track", "-b", branch, target, start];
    let (_, _, err, code) = git::run(r, dir, &args).await.map_err(|e| format!("git worktree add: {e}"))?;
    if code == 0 {
        return Ok(None);
    }
    let e = why(&args, &err, code);
    let same = |p: &str| p.replace('\\', "/").eq_ignore_ascii_case(&target.replace('\\', "/"));
    // Below 0 git was killed, maybe halfway.
    if code > 0 && worktrees(r, dir).await.is_ok_and(|w| w.iter().any(|(p, _, b)| b == branch && same(p))) {
        return Ok(Some(format!("The worktree is made, but the repository's post-checkout hook failed: {e}")));
    }
    Err(format!("git worktree add: {e}"))
}

/// Two notes about one worktree, as one.
fn notes(a: Option<String>, b: Option<String>) -> Option<String> {
    match (a, b) {
        (Some(a), Some(b)) => Some(format!("{a}. {b}")),
        (a, b) => a.or(b),
    }
}

async fn worktrees(r: &Runner, dir: &str) -> CmdResult<Vec<(String, String, String)>> {
    Ok(parse_worktrees(&git_ok(r, dir, &["worktree", "list", "--porcelain"]).await?))
}

/// origin's default branch as a remote ref (`origin/main`), if there is an origin.
/// Each git call is a process (through wsl.exe or ssh on WSL and ssh servers, 0.1–0.4 s), so
/// the questions are asked at once.
async fn origin_default(r: &Runner, dir: &str) -> Option<String> {
    let (url, head, main, master) = tokio::join!(
        git_ok(r, dir, &["remote", "get-url", "origin"]),
        git_ok(r, dir, &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]),
        git_ok(r, dir, &["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"]),
        git_ok(r, dir, &["rev-parse", "--verify", "--quiet", "refs/remotes/origin/master"]),
    );
    url.ok()?;
    match head {
        Ok(h) if !h.is_empty() => Some(h),
        _ if main.is_ok() => Some("origin/main".into()),
        _ if master.is_ok() => Some("origin/master".into()),
        _ => None,
    }
}

fn join(root: &str, name: &str) -> String {
    format!("{}/.claude/worktrees/{name}", root.trim_end_matches(['/', '\\']))
}

/// What the New session prompt needs: `{repo: false}` or `{repo: true, root, branch, origin, name}`.
#[tauri::command]
pub async fn rex_worktree_info(state: State<'_, AppState>, server: String, path: String) -> CmdResult<Value> {
    let (fs, r, dir) = git::target(&state, &server, &path).await?;
    let Some(i) = gather(&r, &dir).await else { return Ok(json!({"repo": false})) };
    let Info { root, branch, origin, name } = i;
    Ok(json!({
        "repo": true,
        "root": git::shown(&r, &fs, &root),
        "branch": branch,
        "origin": origin,
        "name": name,
    }))
}

struct Info {
    root: String,
    branch: String,
    origin: Option<String>,
    name: String,
}

/// The repository's worktrees, branches and origin, asked at once. None: not a repository.
async fn gather(r: &Runner, dir: &str) -> Option<Info> {
    let (wts, branch, refs, origin) = tokio::join!(
        worktrees(r, dir),
        git_ok(r, dir, &["branch", "--show-current"]),
        git_ok(r, dir, &["for-each-ref", "--format=%(refname:short)", "refs/heads/"]),
        origin_default(r, dir),
    );
    let wts = wts.ok()?;
    let (root, _, _) = wts.first().cloned()?;
    let branches: Vec<String> = refs.unwrap_or_default().lines().map(str::to_string).collect();
    let folders: Vec<String> = wts.iter().filter_map(|(p, _, _)| p.replace('\\', "/").rsplit_once("/.claude/worktrees/").map(|(_, n)| n.to_string())).collect();
    Some(Info { root, branch: branch.unwrap_or_default(), origin, name: next_name(&branches, &folders) })
}

/// The + menu's New worktree: no questions. `<root>/.claude/worktrees/task-N` on branch task-N
/// from origin's default branch (fetched first, for at most 8 s) or HEAD. `{repo: false}` for a
/// folder that isn't a repository, else what `rex_worktree_add` gives and `name`.
#[tauri::command]
pub async fn rex_worktree_quick(state: State<'_, AppState>, server: String, path: String) -> CmdResult<Value> {
    let (fs, r, dir) = git::target(&state, &server, &path).await?;
    let Some(Info { root, origin, name, .. }) = gather(&r, &dir).await else { return Ok(json!({"repo": false})) };
    let target = join(&root, &name);
    let mut note = None;
    let start = match origin {
        Some(od) => {
            let short = od.trim_start_matches("origin/").to_string();
            let args = ["fetch", "--quiet", "--no-tags", "origin", short.as_str()];
            let fetch = git_ok(&r, &dir, &args);
            match tokio::time::timeout(std::time::Duration::from_secs(8), fetch).await {
                Ok(Ok(_)) => {}
                Ok(Err(e)) => note = Some(format!("Couldn't fetch origin ({e}); started from the last fetched {od}")),
                Err(_) => note = Some(format!("Fetching origin took too long; started from the last fetched {od}")),
            }
            od
        }
        None => "HEAD".to_string(),
    };
    let note = notes(note, add(&r, &dir, &name, &target, &start).await?);
    Ok(json!({"repo": true, "path": git::shown(&r, &fs, &target), "branch": name, "name": name, "base": start, "note": note}))
}

/// Make `<root>/.claude/worktrees/<name>` on a new branch from origin's default branch
/// (fetched first; the last fetched one if that fails) or from the current HEAD.
/// `{path, branch, base, note?}`; `path` in the form the server's terminals use.
#[tauri::command]
pub async fn rex_worktree_add(state: State<'_, AppState>, server: String, path: String, name: String, branch: String, base: String) -> CmdResult<Value> {
    let name = name.trim().to_string();
    let branch = branch.trim().to_string();
    if !valid_name(&name) {
        return Err(format!("“{name}” can't be a folder name: use letters, digits, . _ -"));
    }
    let (fs, r, dir) = git::target(&state, &server, &path).await?;
    let exists_ref = format!("refs/heads/{branch}");
    let (a1, a2) = (["check-ref-format", "--branch", branch.as_str()], ["rev-parse", "--verify", "--quiet", exists_ref.as_str()]);
    let (valid, exists, wts) = tokio::join!(
        git_ok(&r, &dir, &a1),
        git_ok(&r, &dir, &a2),
        worktrees(&r, &dir),
    );
    if valid.is_err() {
        return Err(format!("“{branch}” isn't a valid branch name"));
    }
    if exists.is_ok() {
        return Err(format!("A branch named “{branch}” already exists: pick another name"));
    }
    let wts = wts?;
    let root = wts.first().map(|w| w.0.clone()).ok_or("not a git repository")?;
    let target = join(&root, &name);
    if wts.iter().any(|w| w.0.replace('\\', "/").eq_ignore_ascii_case(&target)) {
        return Err(format!("There is already a worktree “{name}”"));
    }
    let mut note = None;
    let start = if base == "origin" {
        let Some(od) = origin_default(&r, &dir).await else { return Err("This repository has no origin: start from the current HEAD".into()) };
        let short = od.trim_start_matches("origin/").to_string();
        if let Err(e) = git_ok(&r, &dir, &["fetch", "--quiet", "--no-tags", "origin", &short]).await {
            note = Some(format!("Couldn't fetch origin ({e}); started from the last fetched {od}"));
        }
        od
    } else {
        "HEAD".to_string()
    };
    let note = notes(note, add(&r, &dir, &branch, &target, &start).await?);
    Ok(json!({"path": git::shown(&r, &fs, &target), "branch": branch, "base": start, "note": note}))
}

/// Can a worktree go without losing anything? `{exists, dirty, ahead, branch, safe}`: `ahead` is the
/// number of its branch's commits in neither the main checkout's HEAD nor origin's default branch.
#[tauri::command]
pub async fn rex_worktree_state(state: State<'_, AppState>, server: String, path: String, branch: String) -> CmdResult<Value> {
    let (_, r, dir) = git::target(&state, &server, &path).await?;
    let Ok(wts) = worktrees(&r, &dir).await else { return Ok(json!({"exists": false, "safe": false})) };
    let Some((root, head, _)) = wts.first().cloned() else { return Ok(json!({"exists": false, "safe": false})) };
    let here = git_ok(&r, &dir, &["rev-parse", "--show-toplevel"]).await.unwrap_or_default();
    if here.replace('\\', "/").eq_ignore_ascii_case(&root.replace('\\', "/")) {
        return Ok(json!({"exists": false, "safe": false, "main": true}));
    }
    let dirty = !git_ok(&r, &dir, &["status", "--porcelain"]).await?.is_empty();
    let mut args = vec!["rev-list".to_string(), "--count".into(), branch.clone(), "--not".into(), head];
    if let Some(od) = origin_default(&r, &root).await {
        args.push(od);
    }
    let a: Vec<&str> = args.iter().map(String::as_str).collect();
    let ahead: u64 = git_ok(&r, &root, &a).await.ok().and_then(|x| x.parse().ok()).unwrap_or(u64::MAX);
    Ok(json!({"exists": true, "dirty": dirty, "ahead": if ahead == u64::MAX { Value::Null } else { json!(ahead) }, "branch": branch, "safe": !dirty && ahead == 0}))
}

/// Remove a worktree and its branch, only if `rex_worktree_state` says nothing would be lost
/// (checked again here). `git worktree remove` without --force refuses changes of its own.
#[tauri::command]
pub async fn rex_worktree_remove(state: State<'_, AppState>, server: String, path: String, branch: String) -> CmdResult<Value> {
    let st = rex_worktree_state(state.clone(), server.clone(), path.clone(), branch.clone()).await?;
    if st["safe"] != json!(true) {
        return Err("The worktree has changes or commits that aren't merged; it was kept".into());
    }
    let (_, r, dir) = git::target(&state, &server, &path).await?;
    let root = worktrees(&r, &dir).await?.first().map(|w| w.0.clone()).ok_or("not a git repository")?;
    git_ok(&r, &root, &["worktree", "remove", &dir]).await.map_err(|e| format!("git worktree remove: {e}"))?;
    // Its commits are all in HEAD or origin's default branch (checked above), so -D loses nothing.
    let gone = git_ok(&r, &root, &["branch", "-D", &branch]).await.is_ok();
    Ok(json!({"removed": true, "branch_removed": gone}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert!(valid_name("task-1"));
        assert!(valid_name("fix_dns.2"));
        assert!(!valid_name(""));
        assert!(!valid_name("-x"));
        assert!(!valid_name(".x"));
        assert!(!valid_name("a/b"));
        assert!(!valid_name("a b"));
        assert!(!valid_name("a..b"));
        assert_eq!(next_name(&["task-1".into()], &["task-2".into()]), "task-3");
        assert_eq!(next_name(&[], &[]), "task-1");
    }

    /// A post-checkout hook that fails (Git LFS's without git-lfs) leaves a worktree to use and a
    /// note; a failed add stays an error.
    #[tokio::test]
    async fn failing_hook() {
        let t = std::env::temp_dir().join(format!("rex4w-wt-hook-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&t);
        std::fs::create_dir_all(&t).unwrap();
        let (r, d) = (Runner::Local, t.to_string_lossy().to_string());
        git_ok(&r, &d, &["init", "-q", "-b", "main"]).await.unwrap();
        std::fs::write(t.join("f"), "x").unwrap();
        git_ok(&r, &d, &["add", "f"]).await.unwrap();
        git_ok(&r, &d, &["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"]).await.unwrap();
        std::fs::create_dir_all(t.join(".git/hooks")).unwrap();
        let hook = t.join(".git/hooks/post-checkout");
        std::fs::write(&hook, "#!/bin/sh\necho no git-lfs >&2\nexit 2\n").unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let root = worktrees(&r, &d).await.unwrap()[0].0.clone();
        // Absolute: a worktree's .git is a file, so the relative hooks path finds nothing there.
        git_ok(&r, &d, &["config", "core.hooksPath", &format!("{root}/.git/hooks")]).await.unwrap();
        let target = join(&root, "task-1");
        let note = add(&r, &d, "task-1", &target, "HEAD").await;
        let there = std::path::Path::new(&target).join("f").exists();
        let again = add(&r, &d, "task-1", &join(&root, "task-2"), "HEAD").await;
        let bad = add(&r, &d, "task-3", &join(&root, "task-3"), "nope").await;
        let _ = std::fs::remove_dir_all(&t);
        assert!(note.as_ref().unwrap().as_ref().unwrap().ends_with("hook failed: no git-lfs"), "{note:?}");
        assert!(there);
        assert!(again.is_err() && bad.is_err(), "{again:?} {bad:?}");
    }

    #[test]
    fn porcelain() {
        let out = "worktree C:/r\nHEAD abc\nbranch refs/heads/main\n\nworktree C:/r/.claude/worktrees/task-1\nHEAD def\nbranch refs/heads/task-1\n\nworktree /x\nHEAD 0\ndetached\n";
        let w = parse_worktrees(out);
        assert_eq!(w.len(), 3);
        assert_eq!(w[0], ("C:/r".into(), "abc".into(), "main".into()));
        assert_eq!(w[1].2, "task-1");
        assert_eq!(w[2].2, "");
    }
}
