//! Things done on this machine rather than over the Rex API: reading the
//! config file's Program Resume trust rules with `rex config check`, adding
//! and removing rules in it, and saving exported terminal text.
//!
//! The Rex API has no method that lists or changes trust rules; they live in
//! init.lua (`rex.set("resume.trust.<name>", {...})`). `rex config check --json`
//! loads the file without touching the server and reports `resume_rules`.

use crate::rex::transport::CREATE_NO_WINDOW;
use anyhow::{Context, Result, anyhow, bail};
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tokio::process::Command;

/// The rex binary: `REX_EXE`, then PATH, then the installer's location.
pub fn rex_exe() -> PathBuf {
    if let Some(p) = std::env::var_os("REX_EXE") {
        return p.into();
    }
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            let p = dir.join("rex.exe");
            if p.is_file() {
                return p;
            }
        }
    }
    let pf = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| r"C:\Program Files".into());
    pf.join("Rex Server").join("rex.exe")
}

/// `rex config check [path] --json`. The exit status is 1 when the report has
/// an error, so only the JSON decides.
pub async fn config_check(path: Option<&Path>) -> Result<Value> {
    let mut cmd = Command::new(rex_exe());
    cmd.args(["config", "check", "--json", "--autostart=false"]);
    if let Some(p) = path {
        cmd.arg(p);
    }
    let out = cmd
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .context("running rex config check")?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    serde_json::from_str(stdout.trim()).map_err(|_| {
        anyhow!("rex config check failed: {}", String::from_utf8_lossy(&out.stderr).trim())
    })
}

/// One word of a rule's command: a literal, or a `rex.match.*` placeholder
/// written as `{uuid}`, `{id}` or `{name}`.
fn lua_word(w: &str) -> String {
    match w {
        "{uuid}" => "rex.match.uuid".into(),
        "{id}" => "rex.match.id".into(),
        "{name}" => "rex.match.name".into(),
        _ => lua_string(w),
    }
}

fn lua_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\{}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[derive(Debug, Deserialize)]
pub struct NewRule {
    pub name: String,
    pub command: Vec<String>,
    #[serde(default)]
    pub detect: bool,
}

pub fn rule_line(rule: &NewRule) -> Result<String> {
    if rule.name.is_empty() || !rule.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        bail!("a rule name takes letters, digits, _ and -");
    }
    let words: Vec<&str> = rule.command.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
    if words.is_empty() {
        bail!("the rule needs a command");
    }
    let cmd = words.iter().map(|w| lua_word(w)).collect::<Vec<_>>().join(", ");
    let detect = if rule.detect { ", detect = true" } else { "" };
    Ok(format!("rex.set({}, {{ command = {{ {cmd} }}{detect} }})", lua_string(&format!("resume.trust.{}", rule.name))))
}

const MARK: &str = "-- added by Rex4Windows";

fn errors(report: &Value) -> Vec<String> {
    report["diagnostics"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| d["severity"] == "error")
        .map(|d| format!("{}: {}", d["source"].as_str().unwrap_or(""), d["message"].as_str().unwrap_or("")))
        .collect()
}

/// Check `text` as if it were the file at `path` (same directory, so
/// `require` still finds its modules), then write it. Refuses a change that
/// adds config errors.
async fn write_checked(path: &Path, text: &str) -> Result<Value> {
    let dir = path.parent().context("config path has no directory")?;
    std::fs::create_dir_all(dir)?;
    let before = if path.exists() { errors(&config_check(Some(path)).await?) } else { vec![] };
    let probe = dir.join(".rex4windows-check.lua");
    std::fs::write(&probe, text)?;
    let report = config_check(Some(&probe)).await;
    let _ = std::fs::remove_file(&probe);
    let report = report?;
    let new: Vec<String> = errors(&report)
        .into_iter()
        .map(|e| e.replace(".rex4windows-check.lua", "init.lua"))
        .filter(|e| !before.contains(e))
        .collect();
    if !new.is_empty() {
        bail!("the change would break the config: {}", new.join("; "));
    }
    std::fs::write(path, text).with_context(|| format!("writing {}", path.display()))?;
    config_check(Some(path)).await
}

pub async fn add_rule(path: &Path, rule: &NewRule) -> Result<Value> {
    let line = rule_line(rule)?;
    let mut text = std::fs::read_to_string(path).unwrap_or_default();
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(&format!("{line} {MARK}\n"));
    write_checked(path, &text).await
}

/// Remove a rule set on one line, `rex.set("resume.trust.<name>", ...)`, at
/// `line` (1-based, from the rule's `source`).
pub async fn remove_rule(path: &Path, name: &str, line: usize) -> Result<Value> {
    let text = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut lines: Vec<&str> = text.split_inclusive('\n').collect();
    let target = line.checked_sub(1).and_then(|i| lines.get(i)).copied().unwrap_or("");
    let t = target.trim_start();
    let opens = [format!("rex.set(\"resume.trust.{name}\""), format!("rex.set('resume.trust.{name}'")];
    if !opens.iter().any(|o| t.starts_with(o.as_str())) || !balanced(t) {
        bail!("line {line} isn't a one-line rex.set for resume.trust.{name}; edit the file by hand");
    }
    lines.remove(line - 1);
    write_checked(path, &lines.concat()).await
}

/// True if the line's braces and parentheses close on it (outside strings).
fn balanced(line: &str) -> bool {
    let (mut depth, mut quote, mut esc) = (0i32, None::<char>, false);
    for c in line.chars() {
        if let Some(q) = quote {
            if esc {
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == q {
                quote = None;
            }
            continue;
        }
        match c {
            '"' | '\'' => quote = Some(c),
            '(' | '{' => depth += 1,
            ')' | '}' => depth -= 1,
            '-' if depth == 0 => break,
            _ => {}
        }
    }
    depth == 0 && quote.is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rule_lines() {
        let r = NewRule { name: "myprog".into(), command: vec!["myprog".into(), "--resume".into(), "{uuid}".into()], detect: false };
        assert_eq!(rule_line(&r).unwrap(), r#"rex.set("resume.trust.myprog", { command = { "myprog", "--resume", rex.match.uuid } })"#);
        let r = NewRule { name: "a b".into(), command: vec!["x".into()], detect: false };
        assert!(rule_line(&r).is_err());
        let r = NewRule { name: "q".into(), command: vec!["say \"hi\"\\".into()], detect: true };
        assert_eq!(rule_line(&r).unwrap(), r#"rex.set("resume.trust.q", { command = { "say \"hi\"\\" }, detect = true })"#);
    }

    #[test]
    fn balance() {
        assert!(balanced(r#"rex.set("resume.trust.x", { command = { "x", rex.match.uuid } }) -- added"#));
        assert!(!balanced(r#"rex.set("resume.trust.x", {"#));
        assert!(balanced(r#"rex.set("resume.trust.x", { command = { "{(" } })"#));
    }
}

// ---- Tauri commands (registered in lib.rs) ----

type CmdResult<T> = std::result::Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

/// `rex config check --json` on `path`, or on the account's own init.lua.
#[tauri::command]
pub async fn rex_config_check(path: Option<String>) -> CmdResult<Value> {
    config_check(path.as_deref().map(Path::new)).await.map_err(err)
}

#[tauri::command]
pub async fn rex_resume_rule_add(path: String, rule: NewRule) -> CmdResult<Value> {
    add_rule(Path::new(&path), &rule).await.map_err(err)
}

#[tauri::command]
pub async fn rex_resume_rule_remove(path: String, name: String, line: usize) -> CmdResult<Value> {
    remove_rule(Path::new(&path), &name, line).await.map_err(err)
}

/// Save exported terminal content.
#[tauri::command]
pub fn rex_write_text_file(path: String, contents: String) -> CmdResult<()> {
    std::fs::write(&path, contents).map_err(|e| format!("writing {path}: {e}"))
}

/// Where self-tests write exports, and the default save folder.
#[tauri::command]
pub fn rex_default_dirs() -> Value {
    let downloads = std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join("Downloads"));
    serde_json::json!({
        "temp": std::env::temp_dir(),
        "downloads": downloads,
    })
}
