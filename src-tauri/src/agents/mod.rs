//! What the app reads from the coding agents' own session files, the same way for each of them:
//! which conversation runs in a pane (at.rs) and a folder's conversations with their pull requests
//! (prs.rs). What differs between Claude Code and Codex is in `Agent` and nowhere else: where the
//! files are, which of their lines say what, how a tool call and its result are written down.
//! (What they used is read by usage/.)
//!
//! A line is picked by fixed texts (`Pick`), once for both ways of reading: here for This PC, and as
//! awk for a WSL distro or an ssh server, so only the few lines that matter come over.
pub mod at;
pub mod prs;
#[cfg(windows)]
mod open;

use serde_json::Value;
use std::collections::HashSet;
use std::path::PathBuf;

#[derive(Clone, Copy, PartialEq, Debug, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Claude,
    Codex,
}

/// Which lines of a session file: each group has one of its texts in the line, and none of `not`.
/// (In JSON a text inside another one has its quotes escaped, so these only match the line's own keys.)
pub struct Pick {
    of: &'static [&'static [&'static str]],
    not: &'static [&'static str],
}

impl Pick {
    pub fn hit(&self, l: &str) -> bool {
        self.of.iter().all(|g| g.iter().any(|k| l.contains(k))) && !self.not.iter().any(|k| l.contains(k))
    }
    /// The same as an awk condition.
    fn awk(&self) -> String {
        let has = |k: &&str| format!("index($0, \"{}\")", k.replace('"', "\\\""));
        let mut all: Vec<String> = self.of.iter().map(|g| format!("({})", g.iter().map(has).collect::<Vec<_>>().join(" || "))).collect();
        all.extend(self.not.iter().map(|k| format!("!{}", has(k))));
        all.join(" && ")
    }
}

/// Lines to send on: whole, after `tag` and a tab.
struct Want {
    tag: char,
    pick: Pick,
    /// Remember the ids written behind this key.
    remember: Option<&'static str>,
    /// Only if the id behind this key was remembered.
    known: Option<&'static str>,
    /// Only the line's time and the start of what is behind the first of these keys.
    head: &'static [&'static str],
}

/// How much of a message is enough to tell who wrote it.
const HEAD: usize = 300;

/// A conversation's PR-creating tool calls (`U`), their results (`R`) and what the user sent (`P`).
const CLAUDE_DID: &[Want] = &[
    Want { tag: 'U', pick: Pick { of: &[&["\"tool_use\""], &["gh pr create", "create_pull_request"]], not: &[] }, remember: Some("\"id\":\""), known: None, head: &[] },
    Want { tag: 'R', pick: Pick { of: &[&["\"tool_use_id\":\""]], not: &[] }, remember: None, known: Some("\"tool_use_id\":\""), head: &[] },
    Want { tag: 'P', pick: Pick { of: &[&["\"type\":\"user\""]], not: &["\"isMeta\":true", "\"isSidechain\":true", "\"tool_use_id\":\""] }, remember: None, known: None, head: &["\"content\":"] },
];
/// Codex writes a command with its output in one line (`CommandExecution`); before 2026 as a call and
/// its output, as Claude Code does.
const CODEX_DID: &[Want] = &[
    Want {
        tag: 'U',
        pick: Pick { of: &[&["\"type\":\"CommandExecution\"", "\"type\":\"McpToolCall\"", "\"type\":\"function_call\""], &["gh pr create", "create_pull_request"]], not: &[] },
        remember: Some("\"call_id\":\""),
        known: None,
        head: &[],
    },
    Want { tag: 'R', pick: Pick { of: &[&["\"type\":\"function_call_output\""]], not: &[] }, remember: None, known: Some("\"call_id\":\""), head: &[] },
    Want { tag: 'P', pick: Pick { of: &[&["\"type\":\"UserMessage\"", "\"type\":\"user_message\""]], not: &[] }, remember: None, known: None, head: &["\"content\":", "\"message\":"] },
];

/// The first line of a Codex session someone has in a terminal: not `codex exec`, not one of the
/// desktop app or an editor, not an agent another one started (its `source` is an object).
pub const CODEX_TERMINAL: Pick = Pick {
    of: &[&["\"source\":\""]],
    not: &["\"source\":\"exec\"", "\"originator\":\"codex_exec\"", "\"originator\":\"codex_vscode\"", "\"originator\":\"Codex Desktop\"", "\"originator\":\"codex_sdk"],
};

/// The value behind `key` (which ends in its opening quote).
fn behind<'a>(l: &'a str, key: &str) -> Option<&'a str> {
    let s = &l[l.find(key)? + key.len()..];
    Some(&s[..s.find('"')?])
}

impl Agent {
    /// Its folder on This PC (in self-tests only the test's own).
    pub fn home(self) -> Option<PathBuf> {
        match self {
            Agent::Claude => std::env::var_os("REX4W_CLAUDE_DIR")
                .filter(|_| std::env::var_os("REX4W_AUTOTEST").is_some())
                .map(PathBuf::from)
                .or_else(|| std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join(".claude"))),
            Agent::Codex => crate::usage::codex::local_home(),
        }
    }

    fn did(self) -> &'static [Want] {
        match self {
            Agent::Claude => CLAUDE_DID,
            Agent::Codex => CODEX_DID,
        }
    }

    /// Lines with the folder it works in (the last one counts).
    fn cwd_lines(self) -> &'static Pick {
        match self {
            Agent::Claude => &Pick { of: &[&["\"cwd\""]], not: &[] },
            Agent::Codex => &Pick { of: &[&["\"type\":\"session_meta\"", "\"type\":\"turn_context\""]], not: &[] },
        }
    }

    /// What was said: by the user or the agent, not tool output (search results, gh listings, a bot's
    /// PR summary name PRs the conversation never was about).
    fn said(self) -> &'static Pick {
        match self {
            Agent::Claude => &Pick { of: &[&["\"type\":\"user\"", "\"type\":\"assistant\""]], not: &["\"tool_result\""] },
            Agent::Codex => &Pick { of: &[&["\"type\":\"UserMessage\"", "\"type\":\"user_message\"", "\"type\":\"response_item\",\"payload\":{\"type\":\"message\""]], not: &["\"role\":\"user\"", "\"role\":\"developer\"", "\"role\":\"system\""] },
        }
    }

    /// The agent's own words.
    fn replies(self) -> &'static Pick {
        match self {
            Agent::Claude => &Pick { of: &[&["\"type\":\"assistant\""]], not: &[] },
            Agent::Codex => &Pick { of: &[&["\"type\":\"response_item\",\"payload\":{\"type\":\"message\""], &["\"role\":\"assistant\""]], not: &[] },
        }
    }

    /// A session file's conversation id.
    fn id_of(self, file: &str) -> String {
        let stem = file.rsplit(['/', '\\']).next().unwrap_or(file).trim_end_matches(".jsonl");
        match self {
            Agent::Claude => stem.to_string(),
            // rollout-2026-12-15T03-33-52-<id>
            Agent::Codex => stem.get(28..).unwrap_or(stem).to_string(),
        }
    }

    /// The folder a line says it works in.
    fn cwd_of(self, l: &str) -> Option<String> {
        let v: Value = serde_json::from_str(l).ok()?;
        let v = match self {
            Agent::Claude => &v["cwd"],
            Agent::Codex => &v["payload"]["cwd"],
        };
        v.as_str().map(String::from)
    }
    fn cwd_in(self, text: &str) -> Option<String> {
        text.lines().rev().filter(|l| self.cwd_lines().hit(l)).find_map(|l| self.cwd_of(l))
    }

    /// `C\t<folder>` from `"$1"`, in sh.
    fn cwd_sh(self, f: &str) -> String {
        format!(r#"LC_ALL=C awk '{}' "{f}" | grep -o '"cwd":"[^"]*"' | tail -n 1 | awk -F'"' '{{printf "C\t%s\n", $4}}'"#, self.cwd_lines().awk())
    }

    /// The lines of `did` from a file, in sh. `sent`: also what the user sent.
    fn did_sh(self, f: &str, sent: bool) -> String {
        let mut s = String::from("LC_ALL=C awk '\n");
        // The key's closing quote is in the pattern's text: "id":"…".
        let m = |key: &str| format!("match($0, /{key}[^\"]*\"/)");
        for w in self.did().iter().filter(|w| sent || w.head.is_empty()) {
            s += &format!("{} {{\n", w.pick.awk());
            if let Some(k) = w.known {
                s += &format!("  if (!{} || !(substr($0, RSTART + {n}, RLENGTH - {}) in ids)) next\n", m(k), k.len() + 1, n = k.len());
            }
            if let Some(k) = w.remember {
                s += &format!("  s = $0\n  while (match(s, /{k}[^\"]*\"/)) {{ ids[substr(s, RSTART + {n}, RLENGTH - {})] = 1; s = substr(s, RSTART + RLENGTH) }}\n", k.len() + 1, n = k.len());
            }
            if w.head.is_empty() {
                s += &format!("  print \"{}\\t\" $0; next\n}}\n", w.tag);
            } else {
                s += "  i = 0\n";
                for k in w.head {
                    s += &format!("  if (!i && (i = index($0, \"{}\"))) i += {}\n", k.replace('"', "\\\""), k.len());
                }
                s += &format!("  if (i && match($0, /\"timestamp\":\"[^\"]*\"/)) print \"{}\\t\" substr($0, RSTART + 13, RLENGTH - 14) \"\\t\" substr($0, i, {HEAD})\n  next\n}}\n", w.tag);
            }
        }
        s + &format!("' \"{f}\"")
    }

    /// The same lines from a session file's text here.
    fn did_in(self, text: &str, sent: bool) -> String {
        let mut out = String::new();
        let mut ids: HashSet<&str> = HashSet::new();
        for l in text.lines() {
            let Some(w) = self.did().iter().filter(|w| sent || w.head.is_empty()).find(|w| w.pick.hit(l)) else { continue };
            if w.known.is_some_and(|k| !behind(l, k).is_some_and(|id| ids.contains(id))) {
                continue;
            }
            if let Some(k) = w.remember {
                ids.extend(l.match_indices(k).filter_map(|(i, _)| behind(&l[i..], k)));
            }
            if w.head.is_empty() {
                out += &format!("{}\t{l}\n", w.tag);
            } else if let (Some(i), Some(t)) = (w.head.iter().find_map(|k| l.find(k).map(|i| i + k.len())), behind(l, "\"timestamp\":\"")) {
                out += &format!("{}\t{t}\t{}\n", w.tag, l[i..].chars().take(HEAD).collect::<String>());
            }
        }
        out
    }

    /// A line's tool calls that create a PR: id, and whether it is a GitHub tool's (else `gh pr create`).
    fn calls(self, l: &str) -> Vec<(String, bool)> {
        let Ok(v) = serde_json::from_str::<Value>(l) else { return vec![] };
        let call = |id: &Value, name: &Value, cmd: Option<&str>| {
            let tool = name.as_str().is_some_and(|n| n.ends_with("create_pull_request"));
            (tool || cmd.is_some_and(prs::creates_pr)).then(|| id.as_str().map(|id| (id.to_string(), tool))).flatten()
        };
        match self {
            Agent::Claude => v["message"]["content"].as_array().into_iter().flatten().filter(|c| c["type"] == "tool_use").filter_map(|c| call(&c["id"], &c["name"], c["input"]["command"].as_str())).collect(),
            Agent::Codex => {
                let p = &v["payload"];
                if p["type"] == "function_call" {
                    let a: Value = p["arguments"].as_str().and_then(|a| serde_json::from_str(a).ok()).unwrap_or_default();
                    return call(&p["call_id"], &p["name"], last(&a["command"]).or(a["cmd"].as_str())).into_iter().collect();
                }
                let i = &p["item"];
                call(&i["id"], &i["tool"], last(&i["command"])).into_iter().collect()
            }
        }
    }

    /// A line's tool results: id and text.
    fn results(self, l: &str) -> Vec<(String, String)> {
        let Ok(v) = serde_json::from_str::<Value>(l) else { return vec![] };
        let one = |id: &Value, text: String| id.as_str().map(|id| (id.to_string(), text));
        match self {
            Agent::Claude => v["message"]["content"].as_array().into_iter().flatten().filter(|c| c["type"] == "tool_result").filter_map(|c| one(&c["tool_use_id"], text_of(&c["content"]))).collect(),
            Agent::Codex => {
                let p = &v["payload"];
                if p["type"] == "function_call_output" {
                    // Old ones: the output in JSON of its own.
                    let t = text_of(&p["output"]);
                    let t = serde_json::from_str::<Value>(&t).ok().and_then(|o| o["output"].as_str().map(String::from)).unwrap_or(t);
                    return one(&p["call_id"], t).into_iter().collect();
                }
                let i = &p["item"];
                let text = match i["type"].as_str() {
                    Some("CommandExecution") => ["aggregated_output", "stdout"].iter().filter_map(|k| i[*k].as_str()).find(|t| !t.is_empty()).unwrap_or("").to_string(),
                    Some("McpToolCall") => i["result"].to_string(),
                    _ => return vec![],
                };
                one(&i["id"], text).into_iter().collect()
            }
        }
    }
}

/// A command: a text, or the last of its arguments (`["zsh", "-lc", "…"]`).
fn last(v: &Value) -> Option<&str> {
    v.as_str().or_else(|| v.as_array()?.last()?.as_str())
}
fn text_of(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(|x| x["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// The PRs a conversation created itself, from its `U` and `R` lines. Also from a command that failed
/// further on: the link is only printed once the PR is there.
#[derive(Default)]
struct Created {
    calls: Vec<(String, bool)>,
    urls: Vec<String>,
}
impl Created {
    /// Whether the line was one of those.
    fn feed(&mut self, agent: Agent, line: &str) -> bool {
        let Some(l) = line.strip_prefix("U\t").or_else(|| line.strip_prefix("R\t")) else { return false };
        if line.starts_with('U') {
            self.calls.extend(agent.calls(l));
        }
        for (id, text) in agent.results(l) {
            let Some((_, tool)) = self.calls.iter().find(|c| c.0 == id) else { continue };
            for u in prs::created_in(&text, *tool) {
                if !self.urls.contains(&u) {
                    self.urls.push(u);
                }
            }
        }
        true
    }
}
