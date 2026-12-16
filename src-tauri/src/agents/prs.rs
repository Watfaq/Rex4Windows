//! A folder's conversations and the pull requests each created or mentions.
use super::{Agent, CODEX_TERMINAL, Created};
use crate::git::{Runner, repo_of, run_cmd, target};
use crate::projects;
use crate::{AppState, CmdResult};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;
use tokio::process::Command;

/// Claude Code's folder for a working directory: every character but a letter or digit as `-`.
fn claude_project_dir(dir: &str) -> String {
    dir.trim_end_matches(['/', '\\']).chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// PR links in a text (`https://<host>/<owner>/<repo>/pull/<n>`), with how often each appears.
fn pr_urls(text: &str) -> Vec<(u64, String)> {
    let mut out: Vec<(u64, String)> = vec![];
    let ok = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
    let mut rest = text;
    while let Some(i) = rest.find("https://") {
        rest = &rest[i + 8..];
        let host: String = rest.chars().take_while(|&c| ok(c)).collect();
        let mut parts = vec![host.clone()];
        let mut at = host.len();
        for _ in 0..3 {
            if !rest[at..].starts_with('/') {
                break;
            }
            let seg: String = rest[at + 1..].chars().take_while(|&c| ok(c)).collect();
            at += 1 + seg.len();
            parts.push(seg);
        }
        if parts.len() == 4 && parts[3] == "pull" && rest[at..].starts_with('/') {
            let n: String = rest[at + 1..].chars().take_while(char::is_ascii_digit).collect();
            if !n.is_empty() && !parts[1].is_empty() && !parts[2].is_empty() && host.contains('.') {
                let url = format!("https://{}/{}/{}/pull/{}", parts[0], parts[1], parts[2], n);
                match out.iter_mut().find(|x| x.1 == url) {
                    Some(x) => x.0 += 1,
                    None => out.push((1, url)),
                }
            }
        }
    }
    out
}

/// `PR #123` / `pull request #123` in a text, with counts.
fn pr_refs(text: &str) -> Vec<(u64, u64)> {
    let mut out: Vec<(u64, u64)> = vec![];
    let low = text.to_ascii_lowercase();
    for key in ["pr #", "pr#", "pull request #"] {
        let mut from = 0;
        while let Some(i) = low[from..].find(key) {
            let s = from + i + key.len();
            let before_ok = from + i == 0 || !low.as_bytes()[from + i - 1].is_ascii_alphanumeric();
            let n: String = low[s..].chars().take_while(char::is_ascii_digit).collect();
            if before_ok && n.len() >= 2 && n.len() <= 7 {
                let n: u64 = n.parse().unwrap_or(0);
                match out.iter_mut().find(|x| x.1 == n) {
                    Some(x) => x.0 += 1,
                    None => out.push((1, n)),
                }
            }
            from = s;
        }
    }
    out
}

/// One session file's PR facts, the lines the remote script prints too:
/// `F\t<file>`, `T\t<mtime secs>`, `C\t<folder it works in>`, its title record, Claude Code's `pr-link`
/// records, Codex's PR-creating calls (`U`, `R`), `M\t<count>\t<url>` (links in what was said),
/// `N\t<count>\t<n>` (`PR #n` in the agent's replies).
fn facts(agent: Agent, file: &str, mtime: u64, text: &str, title: Option<&str>) -> String {
    let mut s = format!("F\t{file}\nT\t{mtime}\n");
    if let Some(cwd) = agent.cwd_in(text) {
        s += &format!("C\t{cwd}\n");
    }
    let mut add = |l: &str| {
        s += l;
        s.push('\n');
    };
    match agent {
        Agent::Claude => {
            let pick = |k: &str| text.lines().filter(|l| l.contains(k)).last();
            pick("\"ai-title\"").or_else(|| pick("\"custom-title\"")).into_iter().for_each(&mut add);
            text.lines().filter(|l| l.contains("\"pr-link\"")).for_each(&mut add);
        }
        Agent::Codex => {
            title.into_iter().for_each(&mut add);
            s += &agent.did_in(text, false);
        }
    }
    let those = |p: &super::Pick| text.lines().filter(|l| p.hit(l)).collect::<Vec<_>>().join("\n");
    for (c, u) in pr_urls(&those(agent.said())) {
        s += &format!("M\t{c}\t{u}\n");
    }
    for (c, n) in pr_refs(&those(agent.replies())) {
        s += &format!("N\t{c}\t{n}\n");
    }
    s
}

/// The same from a WSL distro or an ssh server, for the sessions of the folder `dir`.
fn script(agent: Agent, dir: &str) -> String {
    let q = crate::usage::remote::quote;
    let (list, title) = match agent {
        Agent::Claude => (
            format!("cd \"$HOME/.claude/projects/\"{} 2>/dev/null || exit 0\nfor f in $(ls -t *.jsonl 2>/dev/null | head -n {MOST}); do", q(&claude_project_dir(dir))),
            r#"  grep -h '"ai-title"' "$f" | tail -n 1
  grep -h '"pr-link"' "$f" | sed -n 's/.*"prNumber":\([0-9]*\).*"prUrl":"\([^"]*\)".*/{"type":"pr-link","prNumber":\1,"prUrl":"\2"}/p' | awk '!s[$0]++' | tail -n 50
"#
            .to_string(),
        ),
        Agent::Codex => (
            format!(
                r#"cd "${{CODEX_HOME:-$HOME/.codex}}/sessions" 2>/dev/null || exit 0
for f in $(find . -type f -name 'rollout-*.jsonl' -mtime -7 2>/dev/null | sort -r | while read -r f; do head -n 1 "$f" | LC_ALL=C awk '{}' | grep -qF {} && echo "$f"; done | head -n {MOST}); do"#,
                CODEX_TERMINAL.awk(),
                q(&format!("\"cwd\":{}", Value::from(dir)))
            ),
            format!("  grep -F \"$(basename \"$f\" .jsonl | cut -c29-)\" ../session_index.jsonl 2>/dev/null | tail -n 1\n  {}\n", agent.did_sh("$f", false)),
        ),
    };
    format!(
        r#"{list}
  [ -n "$(find "$f" -mtime -7 2>/dev/null)" ] || continue
  printf 'F\t%s\nT\t%s\n' "$f" "$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")"
  {cwd}
{title}  LC_ALL=C awk '{said}' "$f" | grep -oE 'https://[A-Za-z0-9.-]+/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]+' | sort | uniq -c | sort -rn | head -n 30 | awk '{{printf "M\t%s\t%s\n", $1, $2}}'
  LC_ALL=C awk '{replies}' "$f" | grep -oiE '(^|[^A-Za-z0-9])(pr ?|pull request )#[0-9]{{2,7}}' | grep -oE '[0-9]+$' | sort | uniq -c | sort -rn | head -n 30 | awk '{{printf "N\t%s\t%s\n", $1, $2}}'
done"#,
        cwd = agent.cwd_sh("$f"),
        said = agent.said().awk(),
        replies = agent.replies().awk(),
    )
}

/// From the lines `facts` (or the remote script) prints:
/// `[{session, title, last, prs: [{number, url, why, count}]}]`. A session's PRs: those it
/// linked (`why: "created"`, latest first), then those it mentions (`"mentioned"`, most often
/// first; `PR #n` counts for the repository its links are in).
fn parse(agent: Agent, out: &str) -> Vec<Value> {
    #[derive(Default)]
    struct Cur {
        session: String,
        title: String,
        last: u64,
        cwd: String,
        links: Vec<(u64, String)>,
        urls: Vec<(u64, String)>,
        refs: Vec<(u64, u64)>,
        made: Created,
    }
    let mut list: Vec<Value> = vec![];
    let flush = |c: Option<Cur>, list: &mut Vec<Value>| {
        let Some(c) = c else { return };
        let mut prs: Vec<Value> = vec![];
        let num = |u: &str| u.rsplit('/').next().and_then(|n| n.parse::<u64>().ok()).unwrap_or(0);
        let links: Vec<(u64, String)> = c.links.iter().cloned().chain(c.made.urls.iter().map(|u| (num(u), u.clone()))).collect();
        for (n, url) in links.iter().rev() {
            if !prs.iter().any(|p| p["url"] == *url) {
                prs.push(json!({"number": n, "url": url, "why": "created"}));
            }
        }
        // `PR #n`: in the repository most of its links are in.
        let mut repos: Vec<(u64, String)> = vec![];
        for (cnt, u) in links.iter().map(|(_, u)| (1, u)).chain(c.urls.iter().map(|(n, u)| (*n, u))) {
            let base = u.rsplit_once("/pull/").map(|x| x.0.to_string()).unwrap_or_default();
            match repos.iter_mut().find(|x| x.1 == base) {
                Some(x) => x.0 += cnt,
                None => repos.push((cnt, base)),
            }
        }
        repos.sort_by(|a, b| b.0.cmp(&a.0));
        let mut mentioned: Vec<(u64, String)> = c.urls.clone();
        if let Some((_, base)) = repos.first().filter(|r| !r.1.is_empty()) {
            for (cnt, n) in &c.refs {
                let url = format!("{base}/pull/{n}");
                match mentioned.iter_mut().find(|x| x.1 == url) {
                    Some(x) => x.0 += cnt,
                    None => mentioned.push((*cnt, url)),
                }
            }
        }
        mentioned.sort_by(|a, b| b.0.cmp(&a.0));
        for (cnt, url) in mentioned {
            if !prs.iter().any(|p| p["url"] == *url) {
                prs.push(json!({"number": num(&url), "url": url, "why": "mentioned", "count": cnt}));
            }
        }
        list.push(json!({"session": c.session, "title": c.title, "last": c.last * 1000, "cwd": c.cwd, "prs": prs}));
    };
    let mut cur: Option<Cur> = None;
    for line in out.lines() {
        if let Some(f) = line.strip_prefix("F\t") {
            flush(cur.take(), &mut list);
            cur = Some(Cur { session: agent.id_of(f), ..Default::default() });
            continue;
        }
        let Some(c) = cur.as_mut() else { continue };
        if c.made.feed(agent, line) {
            continue;
        }
        if let Some(d) = line.strip_prefix("C\t") {
            c.cwd = d.trim().to_string();
            continue;
        }
        if let Some(t) = line.strip_prefix("T\t") {
            c.last = t.trim().parse().unwrap_or(0);
            continue;
        }
        if let Some(m) = line.strip_prefix("M\t") {
            if let Some((cnt, url)) = m.split_once('\t') {
                if url.starts_with("https://") && repo_of(url).is_some() {
                    c.urls.push((cnt.trim().parse().unwrap_or(1), url.trim().to_string()));
                }
            }
            continue;
        }
        if let Some(m) = line.strip_prefix("N\t") {
            if let Some((cnt, n)) = m.split_once('\t') {
                if let Ok(n) = n.trim().parse::<u64>() {
                    c.refs.push((cnt.trim().parse().unwrap_or(1), n));
                }
            }
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        match v["type"].as_str() {
            Some("ai-title") => c.title = v["aiTitle"].as_str().unwrap_or("").to_string(),
            Some("custom-title") if c.title.is_empty() => c.title = v["customTitle"].as_str().unwrap_or("").to_string(),
            Some("pr-link") => {
                if let (Some(n), Some(url)) = (v["prNumber"].as_u64(), v["prUrl"].as_str()) {
                    if url.starts_with("https://") && repo_of(url).is_some() {
                        c.links.push((n, url.to_string()));
                    }
                }
            }
            _ if v["thread_name"].is_string() => c.title = v["thread_name"].as_str().unwrap_or("").to_string(),
            _ => {}
        }
    }
    flush(cur.take(), &mut list);
    list
}

/// The most sessions of a folder looked at.
const MOST: usize = 15;

/// An agent's sessions of a folder (the 15 latest of this week) and the pull requests each created
/// or mentions, with its title, the folder it works in now and when it last changed: read where the
/// folder is. Claude Code keeps a folder's sessions together and links PRs itself (`pr-link`);
/// Codex's are by day, with the folder in the first line, and a PR is one it ran `gh pr create` for.
#[tauri::command]
pub async fn rex_agent_prs(state: State<'_, AppState>, agent: Agent, server: String, path: String) -> CmdResult<Value> {
    let (_, runner, dir) = target(&state, &server, &path).await?;
    let out = match runner {
        Runner::Local => {
            let Some(home) = agent.home() else { return Ok(json!([])) };
            tokio::task::spawn_blocking(move || read(agent, &home, &dir)).await.unwrap_or_default()
        }
        _ => {
            let (b, _, _, _) = run_cmd(sh(&runner, &script(agent, &dir)), "sh").await?;
            String::from_utf8_lossy(&b).into_owned()
        }
    };
    Ok(Value::Array(parse(agent, &out)))
}

/// The same from this PC's files.
fn read(agent: Agent, home: &Path, dir: &str) -> String {
    let secs = |t: SystemTime| t.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let week = secs(SystemTime::now()) - 7 * 86400;
    let mut files: Vec<(u64, PathBuf)> = match agent {
        Agent::Claude => std::fs::read_dir(home.join("projects").join(claude_project_dir(dir)))
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
            .filter_map(|e| Some((secs(e.metadata().ok()?.modified().ok()?), e.path())))
            .filter(|f| f.0 >= week)
            .collect(),
        Agent::Codex => codex_sessions(home, week as i64 * 1000).into_iter().filter(|(_, p)| codex_in(p, dir)).map(|(t, p)| ((t / 1000) as u64, p)).collect(),
    };
    files.sort_by(|a, b| b.0.cmp(&a.0));
    let index = if agent == Agent::Codex { std::fs::read_to_string(home.join("session_index.jsonl")).unwrap_or_default() } else { String::new() };
    let mut s = String::new();
    for (t, p) in files.into_iter().take(MOST) {
        let Ok(text) = std::fs::read(&p) else { continue };
        let name = p.display().to_string();
        let id = agent.id_of(&name);
        s += &facts(agent, &name, t, &String::from_utf8_lossy(&text), index.lines().rfind(|l| l.contains(&id)));
    }
    s
}

/// Codex's session files here changed since (ms), with when: those someone has in a terminal.
pub(super) fn codex_sessions(home: &Path, since: i64) -> Vec<(i64, PathBuf)> {
    let mut v = vec![];
    crate::usage::codex::walk(&home.join("sessions"), &mut v, 0, since);
    v.into_iter().map(|(p, t)| (t, p)).filter(|(_, p)| first_line(p).is_some_and(|l| CODEX_TERMINAL.hit(&l))).collect()
}
fn codex_in(file: &Path, dir: &str) -> bool {
    let norm = |d: &str| d.trim_end_matches(['/', '\\']).replace('/', "\\").to_lowercase();
    first_line(file).and_then(|l| Agent::Codex.cwd_of(&l)).is_some_and(|c| norm(&c) == norm(dir))
}
fn first_line(file: &Path) -> Option<String> {
    use std::io::{BufRead, BufReader};
    let mut l = vec![];
    BufReader::new(std::fs::File::open(file).ok()?).read_until(b'\n', &mut l).ok()?;
    Some(String::from_utf8_lossy(&l).into_owned())
}

/// `sh -c script` in a WSL distro or on an ssh server.
pub(super) fn sh(runner: &Runner, script: &str) -> Command {
    match runner {
        Runner::Ssh(dest) => projects::ssh(dest, script),
        Runner::Wsl(d) => {
            let mut c = Command::new("wsl.exe");
            c.args(["-d", d, "--cd", "/", "-e", "sh", "-c", script]);
            c
        }
        Runner::Local => unreachable!("This PC's files are read here"),
    }
}

/// Whether a shell command runs `gh pr create` (not one that only has the words in a quoted text).
pub(super) fn creates_pr(cmd: &str) -> bool {
    cmd.match_indices("gh pr create").any(|(i, _)| cmd[..i].chars().next_back().is_none_or(|c| c.is_whitespace() || ";&|({`".contains(c)))
}

/// A line that is a PR's link and nothing else (what `gh pr create` prints).
fn pr_line(l: &str) -> Option<&str> {
    let l = l.trim();
    let (_, n) = l.rsplit_once("/pull/")?;
    (crate::git::repo_of(l).is_some() && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())).then_some(l)
}

/// The PRs a tool result says were created; none when one was there before (gh says so and prints it too).
pub(super) fn created_in(text: &str, tool: bool) -> Vec<String> {
    if text.contains("already exists") {
        return vec![];
    }
    let mut out: Vec<String> = text.lines().filter_map(pr_line).map(String::from).collect();
    if tool && out.is_empty() {
        // A GitHub tool answers with the PR as JSON: its one link.
        let mut all: Vec<String> = text.split(['"', '\\', ' ', '\n']).filter_map(pr_line).map(String::from).collect();
        all.sort();
        all.dedup();
        if all.len() == 1 {
            out = all;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_prs() {
        assert_eq!(claude_project_dir("/home/u/projects/app"), "-home-u-projects-app");
        assert_eq!(claude_project_dir(r"C:\Users\u\x.y"), "C--Users-u-x-y");
        let out = "F\t./a.jsonl\nT\t100\nC\t/w/tree\n{\"type\":\"ai-title\",\"aiTitle\":\"app PR #41\"}\n{\"type\":\"pr-link\",\"prNumber\":41,\"prUrl\":\"https://github.com/o/r/pull/41\"}\nM\t5\thttps://github.com/o/r/pull/41\nM\t2\thttps://github.com/x/y/pull/9\nN\t3\t37\nF\t./b.jsonl\n{\"type\":\"pr-link\",\"prNumber\":2,\"prUrl\":\"http://x\"}\n";
        let v = parse(Agent::Claude, out);
        assert_eq!(v.len(), 2);
        assert_eq!((v[0]["session"].as_str(), v[0]["title"].as_str(), v[0]["last"].as_u64()), (Some("a"), Some("app PR #41"), Some(100_000)));
        assert_eq!(v[0]["cwd"].as_str(), Some("/w/tree"));
        assert!(facts(Agent::Claude, "x", 1, "{\"cwd\":\"/a\"}\n{\"cwd\":\"/w/tree\"}\n", None).contains("C\t/w/tree\n"));
        let p: Vec<(u64, &str)> = v[0]["prs"].as_array().unwrap().iter().map(|p| (p["number"].as_u64().unwrap(), p["why"].as_str().unwrap())).collect();
        assert_eq!(p, vec![(41, "created"), (37, "mentioned"), (9, "mentioned")]);
        assert_eq!(v[0]["prs"][1]["url"].as_str(), Some("https://github.com/o/r/pull/37"));
        assert!(v[1]["prs"].as_array().unwrap().is_empty());
        let text = "see https://github.com/o/r/pull/12 and https://github.com/o/r/pull/12, not https://github.com/o/r/issues/3";
        assert_eq!(pr_urls(text), vec![(2, "https://github.com/o/r/pull/12".to_string())]);
        assert_eq!(pr_refs("Merged PR #44; see pull request #99 and APR #5"), vec![(1, 44), (1, 99)]);
    }

    const CODEX_FILE: &str = include_str!("rollout-test.jsonl");
    const ID: &str = "01a27000-0000-7000-8000-00000000c0de";

    /// Two Codex sessions of the folder (one its own subfolder's now), one of another, one of `codex exec`.
    fn codex_home(name: &str) -> PathBuf {
        let home = std::env::temp_dir().join(format!("r4w-{name}-{}", std::process::id()));
        let day = home.join("sessions/2026/12/15");
        std::fs::create_dir_all(&day).unwrap();
        let put = |at: &str, id: &str, text: String| std::fs::write(day.join(format!("rollout-2026-12-15T{at}-{id}.jsonl")), text).unwrap();
        put("03-33-52", ID, CODEX_FILE.to_string());
        put("04-00-00", "elsewhere", CODEX_FILE.replace("\"/h/p\"", "\"/h/other\""));
        put("04-10-00", "script", CODEX_FILE.replace("codex-tui", "codex_exec"));
        std::fs::write(home.join("session_index.jsonl"), format!("{{\"id\":\"{ID}\",\"thread_name\":\"Old name\"}}\n{{\"id\":\"{ID}\",\"thread_name\":\"Fix the \\\"parser\\\"\"}}\n")).unwrap();
        home
    }

    #[test]
    fn codex_prs() {
        let home = codex_home("codex-prs");
        let out = read(Agent::Codex, &home, "/h/p");
        let v = parse(Agent::Codex, &out);
        assert_eq!(v.len(), 1, "{out}");
        assert_eq!((v[0]["session"].as_str(), v[0]["title"].as_str(), v[0]["cwd"].as_str()), (Some(ID), Some("Fix the \"parser\""), Some("/h/p/sub")));
        let p: Vec<(u64, &str)> = v[0]["prs"].as_array().unwrap().iter().map(|p| (p["number"].as_u64().unwrap(), p["why"].as_str().unwrap())).collect();
        assert_eq!(p, [(13, "created"), (12, "created"), (11, "created"), (20, "mentioned"), (21, "mentioned")]);
        // The script says the same, where there is an sh.
        let bin = "C:\\Program Files\\Git\\bin\\sh.exe";
        if Path::new(bin).exists() {
            let o = std::process::Command::new(bin).env("CODEX_HOME", &home).args(["-c", &script(Agent::Codex, "/h/p")]).output().unwrap();
            let mut r = parse(Agent::Codex, &String::from_utf8_lossy(&o.stdout));
            assert_eq!(r.len(), 1, "{}", String::from_utf8_lossy(&o.stderr));
            // Equal counts may come in another order; the time is the file's.
            let sort = |v: &mut Value| v["prs"].as_array_mut().unwrap().sort_by_key(|p| p["url"].to_string());
            let mut l = v[0].clone();
            sort(&mut l);
            sort(&mut r[0]);
            assert_eq!(r[0], l);
        }
        std::fs::remove_dir_all(&home).ok();
    }

    /// Prints the script, to try it on a real machine: REX4W_PRS="codex <folder>".
    #[test]
    #[ignore]
    fn print_script() {
        let v = std::env::var("REX4W_PRS").unwrap();
        let (a, dir) = v.split_once(' ').unwrap();
        std::fs::write(std::env::var("REX4W_PRS_OUT").unwrap(), script(if a == "codex" { Agent::Codex } else { Agent::Claude }, dir)).unwrap();
    }

    /// The PRs in real session files: REX4W_PRS_FILE=<file>, REX4W_PRS=codex|claude.
    #[test]
    #[ignore]
    fn real_file() {
        let agent = if std::env::var("REX4W_PRS").unwrap() == "codex" { Agent::Codex } else { Agent::Claude };
        let f = std::env::var("REX4W_PRS_FILE").unwrap();
        let text = std::fs::read_to_string(&f).unwrap();
        for s in parse(agent, &facts(agent, &f, 0, &text, None)) {
            println!("{s:#}");
        }
    }
}
