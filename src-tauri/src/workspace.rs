//! Workspace templates (saved layouts), the download folder for the remote
//! file sidebar, and opening forwarded URLs in the browser.
//!
//! Self-tests (`REX4W_AUTOTEST`) never touch the user's files or desktop:
//! templates go to a temp file (or `REX4W_TEMPLATES_FILE`), downloads to a temp
//! folder (or `REX4W_DOWNLOAD_DIR`), and URLs are printed instead of opened.

use serde_json::{Value, json};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

type CmdResult<T> = Result<T, String>;

fn autotest() -> bool {
    std::env::var_os("REX4W_AUTOTEST").is_some()
}

fn test_dir() -> PathBuf {
    std::env::temp_dir().join("rex4w-test-g")
}

fn templates_file(app: &AppHandle) -> CmdResult<PathBuf> {
    if let Some(p) = std::env::var_os("REX4W_TEMPLATES_FILE") {
        return Ok(p.into());
    }
    if autotest() {
        return Ok(test_dir().join("templates.json"));
    }
    app.path().app_config_dir().map(|d| d.join("templates.json")).map_err(|e| format!("no config dir: {e}"))
}

/// The saved templates: `{"templates": [...]}`, or an empty list.
#[tauri::command]
pub fn rex_templates_load(app: AppHandle) -> CmdResult<Value> {
    let p = templates_file(&app)?;
    let v = std::fs::read(&p)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .filter(|v| v["templates"].is_array())
        .unwrap_or_else(|| json!({"templates": []}));
    Ok(json!({"templates": v["templates"], "path": p}))
}

#[tauri::command]
pub fn rex_templates_save(app: AppHandle, templates: Value) -> CmdResult<()> {
    if !templates.is_array() {
        return Err("templates must be a list".into());
    }
    let p = templates_file(&app)?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let tmp = p.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(&json!({"version": 1, "templates": templates})).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("{}: {e}", p.display()))
}

/// Where downloads from the file sidebar go (created if missing).
#[tauri::command]
pub fn rex_download_dir() -> CmdResult<String> {
    let dir = if let Some(p) = std::env::var_os("REX4W_DOWNLOAD_DIR") {
        PathBuf::from(p)
    } else if autotest() {
        test_dir().join("downloads")
    } else {
        std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join("Downloads")).ok_or("no USERPROFILE")?
    };
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir.display().to_string())
}

/// Open an http(s) URL in the default browser. Called only from a click; in
/// self-tests the URL is printed (and returned) instead.
#[tauri::command]
pub fn rex_open_url(app: AppHandle, url: String) -> CmdResult<Value> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(format!("not an http URL: {url}"));
    }
    if autotest() {
        println!("AUTOTEST {}", json!({"open_url": url, "suppressed": true}));
        return Ok(json!({"opened": false, "url": url}));
    }
    app.opener().open_url(&url, None::<&str>).map_err(|e| e.to_string())?;
    Ok(json!({"opened": true, "url": url}))
}
