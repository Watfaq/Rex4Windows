//! Which Claude Code conversation runs in a pane, and what it did, for AutoFix: read from Claude
//! Code's own records where the pane's program runs, never guessed from titles or folders.
//!  - `~/.claude/sessions/<pid>.json` names the conversation of each running Claude Code; the pane
//!    is the process's: by pid (the pane's processes as Rex reports them), or by `REX_BLOCK` in its
//!    environment (in WSL, where Windows sees only wsl.exe). Records of ended ones stay behind, and
//!    their numbers come back for other processes and threads: the start time must match too.
//!  - The conversation's transcript says which pull requests it created: a `gh pr create` (or a
//!    GitHub tool's create_pull_request) it ran, whose result is the PR's link. Other links to PRs
//!    (`pr-link` records too) only mean that it came across them.
use crate::git::{run_cmd, target, Runner};
use crate::projects::{self, Fs};
use crate::{AppState, CmdResult};
use serde_json::{json, Value};
use tauri::State;
use tokio::process::Command;

/// Prints `S\t<session record>` for each Claude Code of the pane, then from its transcript
/// `U\t<record>` (PR-creating tool calls), `R\t<record>` (their results) and
/// `P\t<time>\t<start of the text>` (what the user sent).
const SCRIPT: &str = r#"LC_ALL=C; export LC_ALL
for f in "$HOME"/.claude/sessions/*.json; do
  p=${f##*/}; p=${p%.json}
  case "$p" in ''|*[!0-9]*) continue;; esac
  case " @PIDS@ " in
    *" $p "*) ;;
    *) { tr '\0' '\n' < "/proc/$p/environ"; } 2>/dev/null | grep -qxF @BLOCK@ || continue;;
  esac
  kill -0 "$p" 2>/dev/null || continue
  if [ -r "/proc/$p/stat" ]; then
    s=$(cat "/proc/$p/stat"); set -- ${s##*) }
    w=$(grep -o '"procStart" *: *"[^"]*"' "$f" | sed 's/.*"\([^"]*\)"$/\1/')
    [ "$w" = "${20}" ] || continue
  fi
  printf 'S\t%s\n' "$(tr -d '\r\n' < "$f")"
  id=$(grep -o '"sessionId" *: *"[^"]*"' "$f" | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/')
  [ -n "$id" ] || continue
  t=$(ls -t "$HOME"/.claude/projects/*/"$id".jsonl 2>/dev/null | head -n 1)
  [ -n "$t" ] || continue
  @READ@
done"#;

/// What a conversation did that matters here (`"$t"`: its transcript).
const MADE: &str = r#"awk '
index($0, "\"tool_use\"") && (index($0, "gh pr create") || index($0, "create_pull_request")) {
  s = $0
  while (match(s, /"id":"[^"]*"/)) { ids[substr(s, RSTART + 6, RLENGTH - 7)] = 1; s = substr(s, RSTART + RLENGTH) }
  print "U\t" $0; next
}
index($0, "\"tool_use_id\":\"") {
  if (match($0, /"tool_use_id":"[^"]*"/) && (substr($0, RSTART + 15, RLENGTH - 16) in ids)) print "R\t" $0
  next
}
index($0, "\"type\":\"user\"") && !index($0, "\"isMeta\":true") && !index($0, "\"isSidechain\":true") {
  i = index($0, "\"content\":"); if (!i) next
  h = substr($0, i + 10, 300)
  if (match($0, /"timestamp":"[^"]*"/)) print "P\t" substr($0, RSTART + 13, RLENGTH - 14) "\t" h
}' "$t""#;

/// The same lines from one transcript on This PC.
fn facts(text: &str) -> String {
    let mut s = String::new();
    for l in text.lines() {
        if l.contains("\"tool_use\"") && (l.contains("gh pr create") || l.contains("create_pull_request")) {
            s += &format!("U\t{l}\n");
        } else if l.contains("\"tool_use_id\":\"") {
            if l.contains("/pull/") {
                s += &format!("R\t{l}\n");
            }
        } else if l.contains("\"type\":\"user\"") && !l.contains("\"isMeta\":true") && !l.contains("\"isSidechain\":true") {
            let Some(i) = l.find("\"content\":") else { continue };
            let head: String = l[i + 10..].chars().take(300).collect();
            if let Some(t) = serde_json::from_str::<Value>(l).ok().and_then(|v| v["timestamp"].as_str().map(String::from)) {
                s += &format!("P\t{t}\t{head}\n");
            }
        }
    }
    s
}

/// Whether a shell command runs `gh pr create` (not one that only has the words in a quoted text).
fn creates_pr(cmd: &str) -> bool {
    cmd.match_indices("gh pr create").any(|(i, _)| cmd[..i].chars().next_back().is_none_or(|c| c.is_whitespace() || ";&|({`".contains(c)))
}

/// A line that is a PR's link and nothing else (what `gh pr create` prints).
fn pr_line(l: &str) -> Option<&str> {
    let l = l.trim();
    let (_, n) = l.rsplit_once("/pull/")?;
    (crate::git::repo_of(l).is_some() && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())).then_some(l)
}

/// The PRs a tool result says were created; none when one was there before (gh says so and prints it too).
fn created_in(text: &str, tool: bool) -> Vec<String> {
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

/// Text the user didn't type: what Claude Code adds by itself, and AutoFix's own messages.
fn not_typed(head: &str) -> bool {
    ["AutoFix for PR #", "<task-notification", "<system-reminder", "<agent-message", "Another Claude session", "This session is being continued", "<local-command"]
        .iter()
        .any(|x| head.contains(x))
}

/// `{id, created: [url], typed: time | null}` from the lines above; null when no Claude Code, or
/// more than one conversation, is the pane's.
fn parse(out: &str) -> Value {
    let mut ids: Vec<String> = vec![];
    let mut calls: Vec<(String, bool)> = vec![];
    let mut created: Vec<String> = vec![];
    let mut typed: Option<String> = None;
    let mut skip = false;
    let content = |l: &str| serde_json::from_str::<Value>(l).ok().and_then(|v| v["message"]["content"].as_array().cloned()).unwrap_or_default();
    for line in out.lines() {
        if let Some(l) = line.strip_prefix("S\t") {
            let Ok(v) = serde_json::from_str::<Value>(l) else {
                skip = true;
                continue;
            };
            // One that Claude started in the background, or a script's, isn't the pane's.
            skip = v["kind"].as_str().is_some_and(|k| k != "interactive") || v["entrypoint"].as_str().is_some_and(|e| e.starts_with("sdk"));
            if let (false, Some(id)) = (skip, v["sessionId"].as_str()) {
                if !ids.iter().any(|x| x == id) {
                    ids.push(id.to_string());
                }
            }
        } else if skip {
            continue;
        } else if let Some(l) = line.strip_prefix("U\t") {
            for c in content(l).iter().filter(|c| c["type"] == "tool_use") {
                let tool = c["name"].as_str().is_some_and(|n| n.ends_with("create_pull_request"));
                if let Some(id) = c["id"].as_str() {
                    if tool || c["input"]["command"].as_str().is_some_and(creates_pr) {
                        calls.push((id.to_string(), tool));
                    }
                }
            }
        } else if let Some(l) = line.strip_prefix("R\t") {
            // Also from a command that failed further on: the link is only printed once the PR is there.
            for c in content(l).iter().filter(|c| c["type"] == "tool_result") {
                let Some((_, tool)) = calls.iter().find(|x| c["tool_use_id"] == x.0.as_str()) else { continue };
                let text = match &c["content"] {
                    Value::String(s) => s.clone(),
                    Value::Array(a) => a.iter().filter_map(|x| x["text"].as_str()).collect::<Vec<_>>().join("\n"),
                    _ => continue,
                };
                for u in created_in(&text, *tool) {
                    if !created.contains(&u) {
                        created.push(u);
                    }
                }
            }
        } else if let Some((t, head)) = line.strip_prefix("P\t").and_then(|l| l.split_once('\t')) {
            if !not_typed(head) {
                typed = Some(t.to_string());
            }
        }
    }
    if ids.len() != 1 {
        return Value::Null;
    }
    json!({"id": ids[0], "created": created, "typed": typed})
}

/// Seconds since 1970 of "2026-12-11T10:00:00…" (UTC).
#[cfg(test)]
fn epoch(s: &str) -> Option<i64> {
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let y2 = if m <= 2 { y - 1 } else { y };
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    Some((y2 * 365 + y2 / 4 - y2 / 100 + y2 / 400 + doy - 719468) * 86400 + n(11..13)? * 3600 + n(14..16)? * 60 + n(17..19)?)
}
pub(crate) fn iso(t: i64) -> String {
    let (z, r) = (t.div_euclid(86400) + 719468, t.rem_euclid(86400));
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:04}-{m:02}-{:02}T{:02}:{:02}:{:02}", yoe + era * 400 + i64::from(m <= 2), doy - (153 * mp + 2) / 5 + 1, r / 3600, r / 60 % 60, r % 60)
}
/// The Claude Code conversation running in a pane now (see `parse`). `pids`: the pane's Claude Code
/// processes as its server reports them; `distro`: the pane is a WSL shell of This PC, in this distro.
#[tauri::command]
pub async fn rex_claude_at(state: State<'_, AppState>, server: String, block: String, pids: Vec<u32>, distro: Option<String>) -> CmdResult<Value> {
    Ok(parse(&read(&state, server, block, pids, distro, MADE, |_, t| facts(t)).await?))
}

/// `script`'s lines for the pane's Claude Code, read where it runs; `local`: the same from a
/// transcript (its path and text) on This PC.
async fn read(state: &State<'_, AppState>, server: String, block: String, pids: Vec<u32>, distro: Option<String>, script: &str, local: impl Fn(&std::path::Path, &str) -> String + Send + 'static) -> CmdResult<String> {
    if !block.chars().all(|c| c.is_ascii_alphanumeric() || ":_-".contains(c)) {
        return Err("not a block".into());
    }
    let runner = match (projects::fs_of(state, &server)?, distro) {
        (Fs::Local, Some(d)) if !d.is_empty() && !d.starts_with('-') => Runner::Wsl(d),
        (Fs::Local, _) => Runner::Local,
        _ => target(state, &server, "~").await?.1,
    };
    if matches!(runner, Runner::Local) {
        let base = std::env::var_os("REX4W_CLAUDE_DIR")
            .filter(|_| std::env::var_os("REX4W_AUTOTEST").is_some())
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("USERPROFILE").map(|h| std::path::PathBuf::from(h).join(".claude")));
        let Some(base) = base else { return Ok(String::new()) };
        return tokio::task::spawn_blocking(move || {
            let mut s = String::new();
            for p in pids {
                let Ok(rec) = std::fs::read_to_string(base.join("sessions").join(format!("{p}.json"))) else { continue };
                s += &format!("S\t{}\n", rec.replace(['\r', '\n'], ""));
                let id = serde_json::from_str::<Value>(&rec).ok().and_then(|v| v["sessionId"].as_str().map(String::from)).unwrap_or_default();
                if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                    continue;
                }
                let newest = std::fs::read_dir(base.join("projects"))
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|e| e.path().join(format!("{id}.jsonl")))
                    .filter_map(|f| Some((std::fs::metadata(&f).ok()?.modified().ok()?, f)))
                    .max();
                if let Some((_, f)) = newest {
                    s += &local(&f, &String::from_utf8_lossy(&std::fs::read(&f).unwrap_or_default()));
                }
            }
            s
        })
        .await
        .map_err(|e| e.to_string());
    }
    // Windows process ids say nothing in WSL.
    let pids = if matches!(runner, Runner::Ssh(_)) { pids.iter().map(u32::to_string).collect::<Vec<_>>().join(" ") } else { String::new() };
    let script = SCRIPT.replace("@READ@", script).replace("@PIDS@", &pids).replace("@BLOCK@", &format!("'REX_BLOCK={block}'"));
    let c = match &runner {
        Runner::Wsl(d) => {
            let mut c = Command::new("wsl.exe");
            c.args(["-d", d, "--cd", "/", "-e", "sh", "-c", &script]);
            c
        }
        Runner::Ssh(dest) => projects::ssh(dest, &script),
        Runner::Local => unreachable!(),
    };
    let (b, cut, e, code) = run_cmd(c, "sh").await?;
    if cut || code == 255 {
        return Err(if e.is_empty() { "couldn't read its conversation".into() } else { e });
    }
    Ok(String::from_utf8_lossy(&b).into_owned())
}

/// How long ago the user last touched the mouse or keyboard, anywhere (ms).
#[tauri::command]
pub fn rex_user_idle() -> u32 {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::SystemInformation::GetTickCount;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
        let mut i = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        if GetLastInputInfo(&mut i) != 0 {
            return GetTickCount().wrapping_sub(i.dwTime);
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(id: &str, cmd: &str) -> String {
        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": "Bash", "input": {"command": cmd}}]}}).to_string()
    }
    fn result(id: &str, text: &str) -> String {
        json!({"type": "user", "message": {"role": "user", "content": [{"tool_use_id": id, "type": "tool_result", "content": text}]}}).to_string()
    }
    fn user(at: &str, text: &str) -> String {
        json!({"type": "user", "message": {"role": "user", "content": text}, "timestamp": at}).to_string()
    }

    #[test]
    fn created_prs_only() {
        let t = [
            call("a", "git push && gh pr create --title x --body y"),
            result("a", "remote: https://github.com/o/r/pull/new/b\nhttps://github.com/o/r/pull/1760\n"),
            // Came across it: looked at it, pushed to its branch, or only talked about it.
            call("b", "gh pr view 1761 --json url -q .url"),
            result("b", "https://github.com/o/r/pull/1761"),
            json!({"type": "pr-link", "prNumber": 1762, "prUrl": "https://github.com/o/r/pull/1762"}).to_string(),
            call("c", "echo \"gh pr create\"; gh pr list --json url -q .[].url"),
            result("c", "https://github.com/o/r/pull/1763"),
            // It was there already.
            call("d", "gh pr create --fill"),
            result("d", "a pull request for branch \"b\" into branch \"main\" already exists:\nhttps://github.com/o/r/pull/1764"),
            // Made one, then failed at the next.
            call("e", "gh pr create --fill\ncd ../docs; gh pr create --fill"),
            json!({"type": "user", "message": {"content": [{"tool_use_id": "e", "type": "tool_result", "is_error": true, "content": "Exit code 1\nhttps://github.com/o/r/pull/1777\npull request create failed: GraphQL: No commits between a and b"}]}}).to_string(),
            user("2026-12-11T10:00:00Z", "typed"),
            user("2026-12-11T11:00:00Z", "<pasted_content id=\"1\">\nAutoFix for PR #1760"),
            user("2026-12-11T12:00:00Z", "<task-notification>x"),
        ]
        .join("\n");
        let v = parse(&format!("S\t{{\"sessionId\":\"s1\",\"kind\":\"interactive\",\"entrypoint\":\"cli\"}}\n{}", facts(&t)));
        assert_eq!(v, json!({"id": "s1", "created": ["https://github.com/o/r/pull/1760", "https://github.com/o/r/pull/1777"], "typed": "2026-12-11T10:00:00Z"}));
    }

    #[test]
    fn unclear_is_none() {
        assert_eq!(parse(""), Value::Null);
        assert_eq!(parse("S\t{\"sessionId\":\"s1\"}\nS\t{\"sessionId\":\"s2\"}"), Value::Null);
        // Claude Code started by the pane's own Claude Code, in the background or by a script.
        assert_eq!(parse("S\t{\"sessionId\":\"s1\",\"kind\":\"interactive\"}\nS\t{\"sessionId\":\"s2\",\"kind\":\"bg\"}\nS\t{\"sessionId\":\"s3\",\"entrypoint\":\"sdk-cli\"}")["id"], "s1");
    }

    #[test]
    fn tool_created() {
        assert_eq!(created_in("{\"html_url\":\"https://github.com/o/r/pull/5\",\"url\":\"https://api.github.com/repos/o/r/pulls/5\"}", true), vec!["https://github.com/o/r/pull/5"]);
        assert!(created_in("see https://github.com/o/r/pull/5 there", false).is_empty());
    }

    #[test]
    fn times() {
        assert_eq!(epoch("1970-01-02T00:00:01Z"), Some(86401));
        assert_eq!(epoch("2026-12-12T01:20:13.5Z"), Some(1797038413));
        for t in [0, 951782400, 1797038413, 1830297599] {
            assert_eq!(epoch(&iso(t)), Some(t));
        }
    }
}
