//! Claude Code's official use of the account's quota, for the usage meter. Claude Code tells it
//! only to its status line command, so Settings → Claude usage can put one in, per machine:
//! `statusLine` in `~/.claude/settings.json` (nothing else there, byte for byte; a copy of the file
//! is kept first) runs rex4w-statusline.sh, which keeps the numbers in rex4w-usage.json and then
//! runs the status line the user had. Taking it out puts theirs back.

use super::{CmdResult, Host, host, local_roots, remote, run_shell};
use crate::AppState;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::time::Duration;
use tauri::State;

const NAME: &str = "rex4w-statusline.sh";
const SAVED: &str = "rex4w-statusline.json";
const ORIG: &str = "rex4w-statusline.orig";
const USAGE: &str = "rex4w-usage.json";

fn script() -> String {
    include_str!("../../../scripts/claude-statusline/rex4w-statusline.sh").replace('\r', "")
}

// ---------------------------------------------------------------- one key of a JSON file

/// Where a top-level member is: the start of its key, the start and end of its value.
#[derive(Debug, Clone, Copy)]
struct Member {
    key: usize,
    value: usize,
    end: usize,
}

/// The members of the object `text` is, with their names; None when it isn't one.
fn members(text: &str) -> Option<Vec<(String, Member)>> {
    serde_json::from_str::<serde_json::Map<String, Value>>(text).ok()?;
    let b = text.as_bytes();
    let string_end = |mut i: usize| {
        i += 1;
        while b[i] != b'"' {
            i += if b[i] == b'\\' { 2 } else { 1 };
        }
        i + 1
    };
    let skip = |mut i: usize| {
        while b[i].is_ascii_whitespace() || b[i] == b',' {
            i += 1;
        }
        i
    };
    let mut out = Vec::new();
    let mut i = skip(text.find('{')? + 1);
    // It is valid JSON (checked above), so this only has to find the ends.
    while b[i] == b'"' {
        let key = i;
        i = string_end(i);
        let name: String = serde_json::from_str(&text[key..i]).ok()?;
        while b[i] != b':' {
            i += 1;
        }
        let value = skip(i + 1);
        i = value;
        let mut depth = 0;
        loop {
            match b[i] {
                b'"' => {
                    i = string_end(i);
                    if depth == 0 {
                        break;
                    }
                    continue;
                }
                b'{' | b'[' => depth += 1,
                b'}' | b']' if depth == 0 => break,
                b'}' | b']' => {
                    depth -= 1;
                    if depth == 0 {
                        i += 1;
                        break;
                    }
                }
                b',' if depth == 0 => break,
                c if depth == 0 && c.is_ascii_whitespace() => break,
                _ => {}
            }
            i += 1;
        }
        out.push((name, Member { key, value, end: i }));
        i = skip(i);
    }
    Some(out)
}

/// `text` with its top-level `key` set to `value` (JSON), or taken out; everything else stays as it
/// is, spaces and order too.
fn set_key(text: &str, key: &str, value: Option<&str>) -> Option<String> {
    if text.trim().is_empty() {
        return Some(value.map(|v| format!("{{\n  \"{key}\": {v}\n}}\n")).unwrap_or_default());
    }
    let ms = members(text)?;
    let at = ms.iter().position(|(n, _)| n == key);
    let out = match (at, value) {
        (Some(i), Some(v)) => format!("{}{v}{}", &text[..ms[i].1.value], &text[ms[i].1.end..]),
        (Some(i), None) if i > 0 => format!("{}{}", &text[..ms[i - 1].1.end], &text[ms[i].1.end..]),
        (Some(i), None) if ms.len() == 1 => {
            let close = ms[i].1.end + text[ms[i].1.end..].find('}')?;
            format!("{}{}", &text[..text.find('{')? + 1], &text[close..])
        }
        (Some(i), None) => format!("{}{}", &text[..ms[i].1.key], &text[ms.get(i + 1).map(|m| m.1.key).unwrap_or(ms[i].1.end)..]),
        (None, None) => text.to_string(),
        (None, Some(v)) => match ms.last() {
            Some((_, l)) => {
                let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
                // As the first member is set in; on one line when the file is.
                let before = &text[..ms[0].1.key];
                let gap = before.rfind('\n').map(|n| format!("{nl}{}", &before[n + 1..])).unwrap_or_else(|| " ".into());
                format!("{},{gap}\"{key}\": {v}{}", &text[..l.end], &text[l.end..])
            }
            None => format!("{{\n  \"{key}\": {v}\n}}\n"),
        },
    };
    // Nothing but the key may differ.
    let (mut a, mut b): (serde_json::Map<String, Value>, serde_json::Map<String, Value>) = (serde_json::from_str(text).ok()?, serde_json::from_str(&out).ok()?);
    let now = b.remove(key);
    a.remove(key);
    (a == b && now == value.and_then(|v| serde_json::from_str(v).ok())).then_some(out)
}

/// Whether two settings.json have the same in them but for the status line.
fn same_but_line(a: Option<&str>, b: Option<&str>) -> bool {
    let keys = |t: Option<&str>| {
        let t = t.unwrap_or("").trim();
        let mut m = if t.is_empty() { Default::default() } else { serde_json::from_str::<serde_json::Map<String, Value>>(t).ok()? };
        m.remove("statusLine");
        Some(m)
    };
    matches!((keys(a), keys(b)), (Some(a), Some(b)) if a == b)
}

// ---------------------------------------------------------------- what is there

/// A machine's Claude Code folder as it is now.
#[derive(Default, Debug)]
struct Probe {
    root: String,
    /// There is such a folder.
    claude: bool,
    /// How the status line command names the script.
    command: String,
    settings: Option<String>,
    script: Option<String>,
    saved: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct StatusLine {
    /// `absent` (no Claude Code), `none`, `theirs` (the user has their own), `installed`,
    /// `wrapped` (installed, theirs runs after it), `unreadable` (settings.json isn't valid JSON).
    pub state: &'static str,
    /// An older script than this app's.
    pub outdated: bool,
    pub file: String,
}

impl Probe {
    /// The statusLine value in settings.json, as written there.
    fn line(&self) -> Option<&str> {
        let t = self.settings.as_deref()?;
        members(t)?.iter().find(|(n, _)| n == "statusLine").map(|(_, m)| &t[m.value..m.end])
    }
    fn ours(&self) -> bool {
        self.line().and_then(|l| serde_json::from_str::<Value>(l).ok()).is_some_and(|v| v["command"].as_str().is_some_and(|c| c.contains(NAME)))
    }
    fn state(&self) -> StatusLine {
        let bad = self.settings.as_deref().is_some_and(|t| !t.trim().is_empty() && members(t).is_none());
        let state = match () {
            _ if !self.claude => "absent",
            _ if bad => "unreadable",
            _ if self.ours() && self.saved.is_some() => "wrapped",
            _ if self.ours() => "installed",
            _ if self.line().is_some() => "theirs",
            _ => "none",
        };
        StatusLine { state, outdated: self.ours() && self.script.as_deref() != Some(&script()), file: format!("{}/settings.json", self.root) }
    }

    /// settings.json and the files to write (None: to delete) to put it in.
    fn install(&self) -> CmdResult<(String, Vec<(&'static str, Option<String>)>)> {
        let saved = if self.ours() { self.saved.clone() } else { self.line().map(String::from) };
        // The user's own one keeps its other settings (padding, refreshInterval).
        let mut v: Value = match &saved {
            Some(s) => serde_json::from_str(s).map_err(|e| e.to_string())?,
            None => serde_json::json!({}),
        };
        let orig = v["command"].as_str().map(String::from);
        if !v.is_object() {
            v = serde_json::json!({});
        }
        v["type"] = "command".into();
        v["command"] = self.command.clone().into();
        let text = self.settings.as_deref().unwrap_or("");
        let new = set_key(text, "statusLine", Some(&v.to_string())).ok_or("settings.json isn't valid JSON; nothing was changed")?;
        Ok((new, vec![(NAME, Some(script())), (SAVED, saved), (ORIG, orig)]))
    }
    /// And to take it out; settings.json stays as it is when the user put another one in since.
    fn remove(&self) -> CmdResult<(String, Vec<(&'static str, Option<String>)>)> {
        let text = self.settings.as_deref().unwrap_or("");
        let new = if self.ours() { set_key(text, "statusLine", self.saved.as_deref()).ok_or("settings.json isn't valid JSON; nothing was changed")? } else { text.to_string() };
        Ok((new, vec![(NAME, None), (SAVED, None), (ORIG, None), (USAGE, None)]))
    }
}

// ---------------------------------------------------------------- this PC

fn read(p: &Path) -> CmdResult<Option<String>> {
    match std::fs::read_to_string(p) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", p.display())),
    }
}

/// Claude Code runs the command in Git Bash, or in PowerShell without one, which has no `sh`.
fn git_bash() -> bool {
    let mut c: Vec<std::path::PathBuf> = std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH").map(Into::into).into_iter().collect();
    for v in ["ProgramFiles", "ProgramFiles(x86)"] {
        c.extend(std::env::var_os(v).map(|d| Path::new(&d).join("Git/bin/bash.exe")));
    }
    c.extend(std::env::var_os("LOCALAPPDATA").map(|d| Path::new(&d).join("Programs/Git/bin/bash.exe")));
    // <Git>\cmd\git.exe
    c.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths).filter(|d| d.join("git.exe").exists()).filter_map(|d| d.parent().map(|g| g.join("bin/bash.exe"))));
    c.iter().any(|p| p.exists())
}

fn probe_local() -> CmdResult<Probe> {
    let root = local_roots()?.into_iter().next().ok_or("no Claude Code folder")?;
    let r = root.display().to_string().replace('\\', "/");
    Ok(Probe {
        claude: root.is_dir(),
        command: format!("sh {}", remote::quote(&format!("{r}/{NAME}"))),
        settings: read(&root.join("settings.json"))?,
        script: read(&root.join(NAME))?,
        saved: read(&root.join(SAVED))?,
        root: r,
    })
}

fn write(p: &Path, text: &str) -> CmdResult<()> {
    // A link stays one: what it points to is written.
    let p = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let t = p.with_extension(format!("rex4w-{}", std::process::id()));
    std::fs::write(&t, text).and_then(|_| std::fs::rename(&t, &p)).map_err(|e| {
        let _ = std::fs::remove_file(&t);
        format!("{}: {e}", p.display())
    })
}

fn apply_local(p: &Probe, new: &str, files: &[(&'static str, Option<String>)], backup: &str) -> CmdResult<()> {
    let root = Path::new(&p.root);
    let settings = root.join("settings.json");
    let put = |there: bool| {
        files.iter().filter(|f| f.1.is_some() == there).try_for_each(|(n, t)| match t {
            Some(t) => write(&root.join(n), t),
            None => match std::fs::remove_file(root.join(n)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{n}: {e}")),
                _ => Ok(()),
            },
        })
    };
    put(true)?;
    if read(&settings)? != p.settings {
        return Err("settings.json was changed meanwhile; try again".into());
    }
    if new != p.settings.as_deref().unwrap_or("") {
        if p.settings.is_some() {
            std::fs::copy(&settings, root.join(backup)).map_err(|e| format!("{backup}: {e}"))?;
        }
        write(&settings, new)?;
    }
    put(false)
}

// ---------------------------------------------------------------- over a shell

const ROOT: &str = r#"if [ -n "${REX4W_CLAUDE_HOME:-}" ]; then R=$REX4W_CLAUDE_HOME; elif [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then R=${CLAUDE_CONFIG_DIR%%,*}; else R=$HOME/.claude; fi
command -v cygpath >/dev/null 2>&1 && R=$(cygpath -u "$R")
"#;

fn probe_script() -> String {
    format!(
        r#"{ROOT}echo "@root $R"
[ -d "$R" ] && echo @claude
for F in settings.json {NAME} {SAVED}; do [ -f "$R/$F" ] || continue; echo "@file $(($(wc -c < "$R/$F"))) $F"; cat "$R/$F"; echo; done
echo @end"#
    )
}

fn parse_probe(out: &[u8]) -> Option<Probe> {
    let mut p = Probe::default();
    let mut i = 0;
    while i < out.len() {
        let e = i + out[i..].iter().position(|c| *c == b'\n').unwrap_or(out.len() - i);
        let l = String::from_utf8_lossy(&out[i..e]).to_string();
        i = e + 1;
        if let Some(r) = l.strip_prefix("@root ") {
            p.root = r.to_string();
            p.command = format!("sh {}", remote::quote(&format!("{r}/{NAME}")));
        } else if l == "@claude" {
            p.claude = true;
        } else if let Some((n, f)) = l.strip_prefix("@file ").and_then(|f| f.split_once(' ')) {
            let n: usize = n.parse().ok()?;
            let t = String::from_utf8(out.get(i..i + n)?.to_vec()).ok()?;
            i += n + 1;
            match f {
                "settings.json" => p.settings = Some(t),
                NAME => p.script = Some(t),
                _ => p.saved = Some(t),
            }
        } else if l == "@end" {
            return Some(p);
        }
    }
    None
}

/// Writes the files, then settings.json if it still is what was read, each in one move.
fn apply_script(p: &Probe, new: &str, files: &[(&'static str, Option<String>)], backup: &str) -> String {
    let q = remote::quote;
    let mut s = String::from("(\n");
    s.push_str(&format!("R={}\n", q(&p.root)));
    s.push_str(
        r#"W() { F=$1; if [ -L "$F" ]; then L=$(readlink -f "$F") && [ -n "$L" ] && F=$L; fi
T="$F.rex4w-$$"; if [ -f "$F" ]; then cp -p "$F" "$T"; else : > "$T"; fi && cat > "$T" && mv -f "$T" "$F" || { rm -f "$T"; echo "@err can't write $F"; exit 1; }; }
"#,
    );
    for (n, t) in files {
        if let Some(t) = t {
            s.push_str(&format!("printf '%s' {} | W \"$R/{n}\" || exit 1\n", q(t)));
        }
    }
    match &p.settings {
        Some(t) => s.push_str(&format!("printf '%s' {} | cmp -s - \"$R/settings.json\" || {{ echo '@err settings.json was changed meanwhile; try again'; exit 1; }}\n", q(t))),
        None => s.push_str("[ -e \"$R/settings.json\" ] && { echo '@err settings.json was changed meanwhile; try again'; exit 1; }\n"),
    }
    if new != p.settings.as_deref().unwrap_or("") {
        if p.settings.is_some() {
            s.push_str(&format!("cp -p \"$R/settings.json\" \"$R/{backup}\" || {{ echo \"@err can't keep a copy of settings.json\"; exit 1; }}\n"));
        }
        s.push_str(&format!("printf '%s' {} | W \"$R/settings.json\" || exit 1\n", q(new)));
    }
    for (n, t) in files {
        if t.is_none() {
            s.push_str(&format!("rm -f \"$R/{n}\"\n"));
        }
    }
    s.push_str("echo @done\n)");
    s
}

// ---------------------------------------------------------------- commands

async fn probe(server: &str, h: &Host) -> CmdResult<Probe> {
    match h {
        Host::Local => probe_local(),
        Host::Shell(spawn, _) => {
            let out = run_shell(server, spawn.as_ref(), &probe_script(), Duration::from_secs(20)).await?;
            parse_probe(&out).ok_or_else(|| "its Claude Code settings couldn't be read".into())
        }
    }
}

async fn apply(server: &str, h: &Host, p: &Probe, new: &str, files: &[(&'static str, Option<String>)], backup: &str) -> CmdResult<()> {
    match h {
        Host::Local => apply_local(p, new, files, backup),
        Host::Shell(spawn, _) => {
            let out = run_shell(server, spawn.as_ref(), &apply_script(p, new, files, backup), Duration::from_secs(30)).await?;
            let out = String::from_utf8_lossy(&out);
            if out.lines().any(|l| l == "@done") {
                return Ok(());
            }
            Err(out.lines().find_map(|l| l.strip_prefix("@err ")).unwrap_or("it didn't work").to_string())
        }
    }
}

async fn change(server: &str, h: &Host, on: bool) -> CmdResult<StatusLine> {
    let p = probe(server, h).await?;
    if !p.claude {
        return Err("there is no Claude Code (~/.claude) on it".into());
    }
    if on && matches!(h, Host::Local) && !git_bash() {
        return Err("Claude Code needs Git for Windows (its sh) to run this".into());
    }
    let (new, files) = if on { p.install()? } else { p.remove()? };
    let backup = format!("settings.json.rex4w-{}", super::now_ms() / 1000);
    apply(server, h, &p, &new, &files, &backup).await?;
    let after = probe(server, h).await?;
    // Every other setting must still be there as it was; else the file goes back to what it was.
    if !same_but_line(p.settings.as_deref(), after.settings.as_deref()) {
        if let Some(t) = &p.settings {
            apply(server, h, &after, t, &[], &format!("{backup}-after")).await?;
        }
        return Err("another setting in settings.json had changed too, so it was put back as it was; try again".into());
    }
    let after = after.state();
    if on != matches!(after.state, "installed" | "wrapped") {
        return Err(format!("{} isn't as it should be now; a copy of the one before is {backup}", after.file));
    }
    Ok(after)
}

/// Whether a machine's Claude Code hands over its official use (`usage_claude`'s server ids).
#[tauri::command]
pub async fn usage_statusline(state: State<'_, AppState>, server: String) -> CmdResult<StatusLine> {
    let h = host(&state, &server)?;
    Ok(probe(&server, &h).await?.state())
}

/// Put it in, or take it out again.
#[tauri::command]
pub async fn usage_statusline_set(state: State<'_, AppState>, server: String, on: bool) -> CmdResult<StatusLine> {
    let h = host(&state, &server)?;
    change(&server, &h, on).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const V: &str = r#"{"type":"command","command":"x"}"#;

    #[test]
    fn one_key_only() {
        for t in [
            "{\n  \"model\": \"opus\",\n  \"hooks\": { \"a\": [ { \"b\": \"}\\\"],{\" } ] }\n}\n",
            "{\r\n\t\"n\": 1.5,\r\n\t\"ok\": true\r\n}",
            "{\"a\":[1,2],\"b\":null}",
            "{ \"x\": \"statusLine\", \"y\": {\"statusLine\": 1} }",
        ] {
            let with = set_key(t, "statusLine", Some(V)).unwrap();
            assert!(with.contains("\"statusLine\": {\"type\""), "{with}");
            assert_eq!(set_key(&with, "statusLine", None).unwrap(), t);
            assert_eq!(set_key(&with, "statusLine", Some("7")).unwrap(), with.replace(V, "7"));
        }
        // First and in the middle.
        assert_eq!(set_key("{\"statusLine\":{}, \"b\":1}", "statusLine", None).unwrap(), "{\"b\":1}");
        assert_eq!(set_key("{\"a\":0,\"statusLine\":\"x\",\"b\":1}", "statusLine", None).unwrap(), "{\"a\":0,\"b\":1}");
        assert_eq!(set_key("", "statusLine", Some("1")).unwrap(), "{\n  \"statusLine\": 1\n}\n");
        assert!(set_key("{ // c\n}", "statusLine", Some(V)).is_none() && set_key("[1]", "statusLine", Some(V)).is_none());
    }

    /// Every other setting stays; a file with comments or a trailing comma is left alone.
    #[test]
    fn other_settings_stay() {
        let t = r#"{"includeCoAuthoredBy":false,"attribution":{"commit":""},"env":{"A":"1"},"permissions":{"allow":["x"]},"hooks":{"Stop":[]}}"#;
        let p = |s: &str| Probe { claude: true, command: "sh x/rex4w-statusline.sh".into(), settings: Some(s.into()), ..Default::default() };
        let (new, _) = p(t).install().unwrap();
        assert!(same_but_line(Some(t), Some(&new)) && new != t);
        assert_eq!(p(&new).remove().unwrap().0, t);
        assert!(!same_but_line(Some(t), Some(&new.replace("\"includeCoAuthoredBy\":false,", ""))));
        assert!(!same_but_line(Some(t), None) && !same_but_line(Some(t), Some("{")) && same_but_line(None, Some("{\"statusLine\":1}")));
        for bad in ["{\"includeCoAuthoredBy\":false, // off\n}", "{\"includeCoAuthoredBy\":false,}", "{\"a\":1"] {
            assert_eq!(p(bad).state().state, "unreadable");
            assert!(p(bad).install().is_err());
        }
    }

    fn sh() -> Option<String> {
        let p = "C:/Program Files/Git/bin/sh.exe";
        Path::new(p).exists().then(|| p.to_string())
    }

    /// In a throwaway folder, this PC's way and over a shell (Git's sh): in, out, with and without
    /// a status line of the user's own; the official numbers arrive and theirs still shows.
    #[tokio::test]
    async fn in_and_out() {
        let Some(sh) = sh() else { return };
        let base = std::env::temp_dir().join(format!("rex4w-sl-{}", std::process::id()));
        for shell in [false, true] {
            for (i, (before, state)) in [
                (Some("{\n  \"model\": \"opus\",\n  \"statusLine\": { \"type\": \"command\", \"command\": \"printf \\\"it's\\\"; wc -c\", \"padding\": 1 },\n  \"z\": \"中文\"\n}\n"), "theirs"),
                (Some("{\n  \"model\": \"opus\"\n}\n"), "none"),
                (None, "none"),
            ]
            .into_iter()
            .enumerate()
            {
                let root = base.join(format!("{shell} {i}"));
                std::fs::create_dir_all(&root).unwrap();
                let file = root.join("settings.json");
                if let Some(t) = before {
                    std::fs::write(&file, t).unwrap();
                }
                let (r, sh2) = (root.clone(), sh.clone());
                let spawn = move || {
                    let mut c = tokio::process::Command::new(&sh2);
                    c.env("REX4W_CLAUDE_HOME", &r);
                    c
                };
                let id = format!("sl-test-{shell}-{i}");
                let look = async || {
                    if shell {
                        parse_probe(&run_shell(&id, &spawn, &probe_script(), Duration::from_secs(20)).await.unwrap()).unwrap()
                    } else {
                        let r = root.display().to_string().replace('\\', "/");
                        Probe {
                            claude: true,
                            command: format!("sh {}", remote::quote(&format!("{r}/{NAME}"))),
                            settings: read(&file).unwrap(),
                            script: read(&root.join(NAME)).unwrap(),
                            saved: read(&root.join(SAVED)).unwrap(),
                            root: r,
                        }
                    }
                };
                let put = async |p: &Probe, (new, files): (String, Vec<(&'static str, Option<String>)>)| {
                    if shell {
                        let out = run_shell(&id, &spawn, &apply_script(p, &new, &files, "copy"), Duration::from_secs(20)).await.unwrap();
                        String::from_utf8_lossy(&out).trim().to_string()
                    } else {
                        apply_local(p, &new, &files, "copy").map(|_| "@done".to_string()).unwrap_or_else(|e| e)
                    }
                };
                let p = look().await;
                assert_eq!(p.state().state, state);
                assert_eq!(put(&p, p.install().unwrap()).await, "@done");
                let q = look().await;
                assert_eq!((q.state().state, q.state().outdated), (if state == "theirs" { "wrapped" } else { "installed" }, false));
                assert_eq!(std::fs::read_to_string(root.join("copy")).ok().as_deref(), before);
                // Again: the same, and theirs isn't forgotten.
                assert_eq!(put(&q, q.install().unwrap()).await, "@done");
                assert_eq!(look().await.settings, q.settings);
                // A change in between is never written over.
                assert!(put(&p, p.install().unwrap()).await.contains("changed meanwhile"));
                // Run as Claude Code would.
                let v: Value = serde_json::from_str(q.settings.as_deref().unwrap()).unwrap();
                let json = r#"{"model":{},"rate_limits":{"five_hour":{"used_percentage":43.5,"resets_at":1797100000},"seven_day":{"used_percentage":81,"resets_at":1797199999}}}"#;
                let mut c = std::process::Command::new(&sh).args(["-c", v["statusLine"]["command"].as_str().unwrap()]).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
                std::io::Write::write_all(&mut c.stdin.take().unwrap(), json.as_bytes()).unwrap();
                let shown = String::from_utf8(c.wait_with_output().unwrap().stdout).unwrap();
                assert_eq!(shown.trim().replace(' ', ""), if state == "theirs" { format!("it's{}", json.len()) } else { String::new() });
                let o = super::super::claude::parse_official(&std::fs::read_to_string(root.join(USAGE)).unwrap()).unwrap();
                assert_eq!((o.five_hour.unwrap().used_percentage, o.seven_day.unwrap().resets_at), (43.5, 1797199999));
                // Out again: the file is what it was.
                assert_eq!(put(&q, q.remove().unwrap()).await, "@done");
                assert_eq!(std::fs::read_to_string(&file).unwrap(), before.unwrap_or("{}\n"));
                assert!([NAME, SAVED, ORIG, USAGE].iter().all(|n| !root.join(n).exists()));
            }
        }
        super::super::shared().shells.lock().unwrap().retain(|k, _| !k.starts_with("sl-test"));
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A real machine: REX4W_SL=local, wsl:Debian or ssh://user@host. Only looks, unless
    /// REX4W_SL_SET=on or off, which does what Settings' Install and Remove do.
    #[tokio::test]
    #[ignore]
    async fn real_machine() {
        let w = std::env::var("REX4W_SL").unwrap();
        let shell = |args: Vec<String>, kind| {
            let spawn = move || {
                let mut c = tokio::process::Command::new(&args[0]);
                c.args(&args[1..]);
                c
            };
            Host::Shell(Box::new(spawn), kind)
        };
        let v = |a: &[&str]| a.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let h = match w.strip_prefix("wsl:") {
            _ if w == "local" => Host::Local,
            Some(d) => shell(v(&["wsl.exe", "-d", d, "--", "sh"]), "wsl"),
            None => shell(v(&["ssh", "-T", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ConnectTimeout=10", "--", &w, "sh"]), "ssh"),
        };
        println!("{:?}", probe("sl-real", &h).await.unwrap().state());
        if let Ok(on) = std::env::var("REX4W_SL_SET") {
            println!("{:?}", change("sl-real", &h, on == "on").await);
        }
    }
}
