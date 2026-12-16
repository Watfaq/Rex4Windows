//! Which conversation runs in a pane, and what it did, for AutoFix and for coming back to it after a
//! restart: read from the agent's own records where the pane's program runs, never guessed from
//! titles or folders.
//!  - Claude Code: `~/.claude/sessions/<pid>.json` names the conversation of each running one; the
//!    pane is the process's: by pid (the pane's processes as Rex reports them), or by `REX_BLOCK` in
//!    its environment (in WSL, where Windows sees only wsl.exe). Records of ended ones stay behind,
//!    and their numbers come back for other processes and threads: the start time must match too.
//!  - Codex: the session file its process has open. A Codex whose sessions are run by its background
//!    server (`codex app-server`) has none open itself: then the one the server has open for that
//!    folder, if just one is and no other Codex in a terminal there could be the one it is for.
//!  - The conversation's file says which pull requests it created: a `gh pr create` (or a GitHub
//!    tool's create_pull_request) it ran, whose result is the PR's link. Other links to PRs
//!    (`pr-link` records too) only mean that it came across them.
use super::{Agent, CODEX_TERMINAL, Created, prs};
use crate::git::{Runner, run_cmd, target};
use crate::projects::{self, Fs};
use crate::{AppState, CmdResult};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tauri::State;

/// For each conversation of the pane: `S\t<session record>`, `C\t<folder>`, then (`@DID@`) the
/// lines of `Agent::did`.
const CLAUDE: &str = r#"LC_ALL=C; export LC_ALL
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
  @CWD@
  @DID@
done"#;

/// `t <pid>`: a Codex in a terminal, `d <pid>`: its background server. (Only a first argument can
/// name a command; one taken for a terminal's by mistake makes the answer "not sure", never wrong.)
const CODEX: &str = r#"LC_ALL=C; export LC_ALL
[ -d "${CODEX_HOME:-$HOME/.codex}/sessions" ] || exit 0
open() { if [ -d "/proc/$1/fd" ]; then ls -l "/proc/$1/fd" 2>/dev/null | sed -n 's/.* -> //p'; else lsof -a -p "$1" -Fn 2>/dev/null | sed -n 's/^n//p'; fi | grep '/rollout-[^/]*\.jsonl$' | sort -u | while read -r f; do head -n 1 "$f" | awk '@TERMINAL@' | grep -q . && echo "$f"; done; }
dir() { readlink "/proc/$1/cwd" 2>/dev/null || lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'; }
cwd() { @CWD@; }
all=$(ps -axo pid=,args= | awk '{ n = $2; sub(/.*\//, "", n) } n == "codex" {
  if (index($0, " app-server")) { if (!/ app-server daemon/) print "d", $1 }
  else if ($3 !~ /^(exec|e|mcp|mcp-server|login|logout|sandbox|review|cloud|apply|completion)$/) print "t", $1 }')
tuis=$(echo "$all" | sed -n 's/^t //p')
mine=""
for p in $tuis; do
  case " @PIDS@ " in
    *" $p "*) ;;
    *) { tr '\0' '\n' < "/proc/$p/environ"; } 2>/dev/null | grep -qxF @BLOCK@ || continue;;
  esac
  mine="$mine $p"
done
[ -n "$mine" ] || exit 0
got=$(for p in $mine; do open "$p"; done | sort -u)
if [ -z "$got" ]; then
  set -- $mine
  d=$(dir "$1"); n=0
  for p in $tuis; do [ "$(dir "$p")" = "$d" ] && [ -z "$(open "$p")" ] && n=$((n + 1)); done
  [ "$n" = 1 ] || exit 0
  up=$(ps -o etime= -p "$1" | awk -F'[-:]' '{ print $NF + 60 * $(NF - 1) + (NF > 2 ? 3600 * $(NF - 2) : 0) + (NF > 3 ? 86400 * $(NF - 3) : 0) }')
  since=$(($(date +%s) - up))
  got=$(for p in $(echo "$all" | sed -n 's/^d //p'); do open "$p"; done | sort -u | while read -r f; do
    [ "$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")" -ge "$since" ] || continue
    if head -n 1 "$f" | grep -qF "\"cwd\":\"$d\"" || [ "$(cwd "$f")" = "$(printf 'C\t%s' "$d")" ]; then echo "$f"; fi
  done)
fi
echo "$got" | while read -r t; do
  [ -n "$t" ] || continue
  printf 'S\t{"sessionId":"%s"}\n' "$(basename "$t" .jsonl | cut -c29-)"
  cwd "$t"
  @DID@
done"#;

fn script(agent: Agent, block: &str, pids: &[u32], did: bool) -> String {
    let (s, cwd) = match agent {
        Agent::Claude => (CLAUDE, "$t"),
        Agent::Codex => (CODEX, "$1"),
    };
    s.replace("@DID@", &if did { agent.did_sh("$t", true) } else { ":".into() })
        .replace("@CWD@", &agent.cwd_sh(cwd))
        .replace("@TERMINAL@", &CODEX_TERMINAL.awk())
        .replace("@PIDS@", &pids.iter().map(u32::to_string).collect::<Vec<_>>().join(" "))
        .replace("@BLOCK@", &format!("'REX_BLOCK={block}'"))
}

/// The same lines for an agent on this PC.
fn read(agent: Agent, home: &Path, pids: &[u32], did: bool) -> String {
    let mut s = String::new();
    let mut add = |record: &str, file: Option<PathBuf>| {
        s += &format!("S\t{}\n", record.replace(['\r', '\n'], ""));
        let Some(text) = file.and_then(|f| std::fs::read(f).ok()) else { return };
        let text = String::from_utf8_lossy(&text);
        if let Some(cwd) = agent.cwd_in(&text) {
            s += &format!("C\t{cwd}\n");
        }
        if did {
            s += &agent.did_in(&text, true);
        }
    };
    match agent {
        Agent::Claude => {
            for p in pids {
                let Ok(rec) = std::fs::read_to_string(home.join("sessions").join(format!("{p}.json"))) else { continue };
                let id = serde_json::from_str::<Value>(&rec).ok().and_then(|v| v["sessionId"].as_str().map(String::from)).unwrap_or_default();
                let named = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
                let file = std::fs::read_dir(home.join("projects"))
                    .into_iter()
                    .flatten()
                    .flatten()
                    .filter(|_| named)
                    .map(|e| e.path().join(format!("{id}.jsonl")))
                    .filter_map(|f| Some((std::fs::metadata(&f).ok()?.modified().ok()?, f)))
                    .max();
                add(&rec, file.map(|f| f.1));
            }
        }
        #[cfg(windows)]
        Agent::Codex => {
            // Those written to this week are enough: an open one is written to with each turn.
            let week = crate::usage::now_ms() - 7 * 86_400_000;
            for (_, f) in prs::codex_sessions(home, week) {
                if super::open::pids(&f).iter().any(|p| pids.contains(p)) {
                    add(&json!({"sessionId": agent.id_of(&f.display().to_string())}).to_string(), Some(f));
                }
            }
        }
        #[cfg(not(windows))]
        Agent::Codex => {}
    }
    s
}

/// Text the user didn't type: what the agent adds by itself, and AutoFix's own messages.
fn not_typed(head: &str) -> bool {
    ["AutoFix for PR #", "<task-notification", "<system-reminder", "<agent-message", "Another Claude session", "This session is being continued", "<local-command", "<environment_context", "# AGENTS.md instructions"]
        .iter()
        .any(|x| head.contains(x))
}

/// `{id, created: [url], typed: time | null, cwd}` from the lines above; null when no conversation, or
/// more than one, is the pane's.
fn parse(agent: Agent, out: &str) -> Value {
    let mut ids: Vec<String> = vec![];
    let mut made = Created::default();
    let (mut typed, mut cwd) = (None::<String>, None::<String>);
    let mut skip = false;
    for line in out.lines() {
        if let Some(l) = line.strip_prefix("S\t") {
            let Ok(v) = serde_json::from_str::<Value>(l) else {
                skip = true;
                continue;
            };
            // One that Claude started in the background, or a script's, isn't the pane's.
            skip = v["kind"].as_str().is_some_and(|k| k != "interactive") || v["entrypoint"].as_str().is_some_and(|e| e.starts_with("sdk"));
            if let (false, Some(id)) = (skip, v["sessionId"].as_str())
                && !ids.iter().any(|x| x == id)
            {
                ids.push(id.to_string());
            }
        } else if skip || made.feed(agent, line) {
        } else if let Some(d) = line.strip_prefix("C\t") {
            cwd = Some(d.to_string());
        } else if let Some((t, head)) = line.strip_prefix("P\t").and_then(|l| l.split_once('\t'))
            && !not_typed(head)
        {
            typed = Some(t.to_string());
        }
    }
    if ids.len() != 1 {
        return Value::Null;
    }
    json!({"id": ids[0], "created": made.urls, "typed": typed, "cwd": cwd})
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

/// The conversation of `agent` running in a pane now (see `parse`). `pids`: the pane's processes of it
/// as its server reports them; `distro`: the pane is a WSL shell of This PC, in this distro; `did`:
/// also what it did (reads the whole conversation), else only which it is.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn rex_agent_at(state: State<'_, AppState>, agent: Agent, server: String, block: String, pids: Vec<u32>, distro: Option<String>, did: bool) -> CmdResult<Value> {
    if !block.chars().all(|c| c.is_ascii_alphanumeric() || ":_-".contains(c)) {
        return Err("not a block".into());
    }
    let runner = match (projects::fs_of(&state, &server)?, distro) {
        (Fs::Local, Some(d)) if !d.is_empty() && !d.starts_with('-') => Runner::Wsl(d),
        (Fs::Local, _) => Runner::Local,
        _ => target(&state, &server, "~").await?.1,
    };
    let out = if matches!(runner, Runner::Local) {
        let Some(home) = agent.home() else { return Ok(Value::Null) };
        tokio::task::spawn_blocking(move || read(agent, &home, &pids, did)).await.map_err(|e| e.to_string())?
    } else {
        // Windows process ids say nothing in WSL.
        let pids = if matches!(runner, Runner::Ssh(_)) { pids } else { vec![] };
        let (b, cut, e, code) = run_cmd(prs::sh(&runner, &script(agent, &block, &pids, did)), "sh").await?;
        if cut || code == 255 {
            return Err(if e.is_empty() { "couldn't read its conversation".into() } else { e });
        }
        String::from_utf8_lossy(&b).into_owned()
    };
    Ok(parse(agent, &out))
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
        let v = parse(Agent::Claude, &format!("S\t{{\"sessionId\":\"s1\",\"kind\":\"interactive\",\"entrypoint\":\"cli\"}}\n{}", Agent::Claude.did_in(&t, true)));
        assert_eq!(v, json!({"id": "s1", "created": ["https://github.com/o/r/pull/1760", "https://github.com/o/r/pull/1777"], "typed": "2026-12-11T10:00:00Z", "cwd": null}));
    }

    #[test]
    fn unclear_is_none() {
        assert_eq!(parse(Agent::Claude, ""), Value::Null);
        assert_eq!(parse(Agent::Claude, "S\t{\"sessionId\":\"s1\"}\nS\t{\"sessionId\":\"s2\"}"), Value::Null);
        // Claude Code started by the pane's own Claude Code, in the background or by a script.
        assert_eq!(parse(Agent::Claude, "S\t{\"sessionId\":\"s1\",\"kind\":\"interactive\"}\nS\t{\"sessionId\":\"s2\",\"kind\":\"bg\"}\nS\t{\"sessionId\":\"s3\",\"entrypoint\":\"sdk-cli\"}")["id"], "s1");
    }

    #[test]
    fn tool_created() {
        assert_eq!(prs::created_in("{\"html_url\":\"https://github.com/o/r/pull/5\",\"url\":\"https://api.github.com/repos/o/r/pulls/5\"}", true), vec!["https://github.com/o/r/pull/5"]);
        assert!(prs::created_in("see https://github.com/o/r/pull/5 there", false).is_empty());
    }

    #[test]
    fn times() {
        assert_eq!(epoch("1970-01-02T00:00:01Z"), Some(86401));
        assert_eq!(epoch("2026-12-12T01:20:13.5Z"), Some(1797038413));
        for t in [0, 951782400, 1797038413, 1830297599] {
            assert_eq!(epoch(&iso(t)), Some(t));
        }
    }

    /// A made-up Codex session, in the forms its files have (2025: a call and its output; 2026: one item).
    const CODEX_FILE: &str = include_str!("rollout-test.jsonl");
    const ID: &str = "01a27000-0000-7000-8000-00000000c0de";

    #[test]
    fn codex_created_prs_only() {
        let v = parse(Agent::Codex, &format!("S\t{{\"sessionId\":\"{ID}\"}}\nC\t{}\n{}", Agent::Codex.cwd_in(CODEX_FILE).unwrap(), Agent::Codex.did_in(CODEX_FILE, true)));
        assert_eq!(
            v,
            json!({"id": ID, "created": ["https://github.com/o/r/pull/11", "https://github.com/o/r/pull/12", "https://github.com/o/r/pull/13"], "typed": "2026-12-15T11:40:00.000Z", "cwd": "/h/p/sub"})
        );
    }

    /// The scripts themselves, where there is an sh: the same lines as reading the file here.
    #[test]
    fn sh_agrees() {
        let sh = "C:\\Program Files\\Git\\bin\\sh.exe";
        if !Path::new(sh).exists() {
            return;
        }
        let d = std::env::temp_dir().join(format!("r4w-at-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let claude = [
            call("a", "gh pr create --fill"),
            result("a", "https://github.com/o/r/pull/5"),
            result("b", "https://github.com/o/r/pull/6"),
            user("2026-12-11T10:00:00Z", "typed"),
            json!({"cwd": "/w/tree"}).to_string(),
        ]
        .join("\n");
        for (agent, text) in [(Agent::Claude, claude.as_str()), (Agent::Codex, CODEX_FILE)] {
            std::fs::write(d.join("f"), format!("{}\n", text.replace('\r', "").trim_end())).unwrap();
            let run = |s: String| String::from_utf8(std::process::Command::new(sh).current_dir(&d).args(["-c", &s]).output().unwrap().stdout).unwrap().replace('\r', "");
            assert_eq!(run(agent.did_sh("f", true)), agent.did_in(text, true), "{agent:?}");
            assert_eq!(run(agent.cwd_sh("f")).trim_end(), format!("C\t{}", agent.cwd_in(text).unwrap()));
            // No syntax errors in the whole of it.
            let out = std::process::Command::new(sh).args(["-n", "-c", &script(agent, "block:1", &[1, 2], true)]).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        }
        std::fs::remove_dir_all(&d).ok();
    }

    /// By the process that has the file open, on this PC.
    #[cfg(windows)]
    #[test]
    fn codex_by_open_file() {
        let home = std::env::temp_dir().join(format!("r4w-codex-at-{}", std::process::id()));
        let day = home.join("sessions/2026/12/15");
        std::fs::create_dir_all(&day).unwrap();
        let file = day.join(format!("rollout-2026-12-15T03-33-52-{ID}.jsonl"));
        std::fs::write(&file, CODEX_FILE).unwrap();
        std::fs::write(day.join("rollout-2026-12-15T04-00-00-other.jsonl"), CODEX_FILE).unwrap();
        let me = [std::process::id()];
        assert_eq!(read(Agent::Codex, &home, &me, true), "");
        let held = std::fs::File::open(&file).unwrap();
        assert_eq!(parse(Agent::Codex, &read(Agent::Codex, &home, &me, false)), json!({"id": ID, "created": [], "typed": null, "cwd": "/h/p/sub"}));
        assert!(read(Agent::Codex, &home, &[4], false).is_empty());
        drop(held);
        std::fs::remove_dir_all(&home).ok();
    }

    /// Prints the script, to try it on a real machine: REX4W_AT="codex <block> <pid>…".
    #[test]
    #[ignore]
    fn print_script() {
        let v = std::env::var("REX4W_AT").unwrap();
        let mut a = v.split(' ');
        let agent = if a.next() == Some("codex") { Agent::Codex } else { Agent::Claude };
        let block = a.next().unwrap();
        let out = std::env::var("REX4W_AT_OUT").unwrap();
        std::fs::write(out, script(agent, block, &a.filter_map(|p| p.parse().ok()).collect::<Vec<_>>(), true)).unwrap();
    }
}
