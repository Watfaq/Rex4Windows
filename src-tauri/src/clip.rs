//! The system clipboard, read and written from Rust: the WebView's
//! navigator.clipboard asks the user for permission on every paste.
//!
//! Pasting files or a picture into a terminal: programs in Rex terminals can't
//! see this PC's clipboard (the server runs them in session 0, in WSL or on
//! another machine), so files copied in Explorer are pasted as their paths, and
//! a picture is saved as a PNG under %TEMP%\rex4w-paste first. The page then
//! pastes the paths as a file drop does (converted for WSL, uploaded for other
//! servers). Pictures older than a day are removed.

use std::path::PathBuf;

#[tauri::command]
pub fn clipboard_read() -> Result<String, String> {
    arboard::Clipboard::new().and_then(|mut c| c.get_text()).or_else(|e| match e {
        arboard::Error::ContentNotAvailable => Ok(String::new()),
        e => Err(e.to_string()),
    })
}

#[tauri::command]
pub fn clipboard_write(text: String) -> Result<(), String> {
    arboard::Clipboard::new().and_then(|mut c| c.set_text(text)).map_err(|e| e.to_string())
}

/// What a paste should insert: `{"text": …}`, or `{"files": [paths on this PC]}`
/// for files copied in Explorer or a picture (saved as PNG), or `{}` when the
/// clipboard holds nothing pasteable.
#[tauri::command]
pub fn clipboard_paste() -> Result<serde_json::Value, String> {
    use serde_json::json;
    let mut c = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    if let Ok(files) = c.get().file_list() {
        if !files.is_empty() {
            return Ok(json!({"files": files.iter().map(|p| p.display().to_string()).collect::<Vec<_>>()}));
        }
    }
    if let Ok(t) = c.get_text() {
        if !t.is_empty() {
            return Ok(json!({"text": t}));
        }
    }
    match c.get_image() {
        Ok(img) => {
            let path = save_png(img.width as u32, img.height as u32, &img.bytes)?;
            Ok(json!({"files": [path.display().to_string()], "image": true}))
        }
        Err(_) => Ok(json!({})),
    }
}

fn paste_dir() -> PathBuf {
    std::env::var_os("REX4W_PASTE_DIR").map(PathBuf::from).unwrap_or_else(|| std::env::temp_dir().join("rex4w-paste"))
}

/// Save RGBA pixels as a PNG in the paste folder (and drop pictures older than a day).
pub fn save_png(width: u32, height: u32, rgba: &[u8]) -> Result<PathBuf, String> {
    let dir = paste_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        let day = std::time::Duration::from_secs(24 * 3600);
        for e in rd.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > day);
            if old && e.file_name().to_string_lossy().starts_with("paste-") {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let now = chrono_like_stamp();
    let path = dir.join(format!("paste-{now}.png"));
    let f = std::fs::File::create(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut enc = png::Encoder::new(std::io::BufWriter::new(f), width, height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut w = enc.write_header().map_err(|e| e.to_string())?;
    w.write_image_data(rgba).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Put copies of `paths` in a fresh `…\up-<stamp>\rex4w-paste` folder and return
/// that folder, for uploading as a whole into a folder on a server that may not
/// have `rex4w-paste` yet (a copy of a folder creates it there, or merges into it).
/// Staged folders older than a day are removed.
#[tauri::command]
pub fn clipboard_stage_upload(paths: Vec<String>) -> Result<String, String> {
    let base = paste_dir();
    if let Ok(rd) = std::fs::read_dir(&base) {
        let day = std::time::Duration::from_secs(24 * 3600);
        for e in rd.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > day);
            if old && e.file_name().to_string_lossy().starts_with("up-") {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    let dir = base.join(format!("up-{}", chrono_like_stamp())).join("rex4w-paste");
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    for p in &paths {
        let src = PathBuf::from(p);
        let name = src.file_name().ok_or_else(|| format!("{p}: not a file"))?;
        std::fs::copy(&src, dir.join(name)).map_err(|e| format!("{p}: {e}"))?;
    }
    Ok(dir.display().to_string())
}

/// Milliseconds since 1970, plus a counter so two pastes in one millisecond differ.
fn chrono_like_stamp() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("{ms}-{}", N.fetch_add(1, Ordering::Relaxed))
}

/// Self-tests: save a test picture as a paste would (never touches the clipboard).
#[tauri::command]
pub fn clipboard_test_image() -> Result<String, String> {
    if std::env::var_os("REX4W_AUTOTEST").is_none() {
        return Err("self-tests only".into());
    }
    let px: Vec<u8> = (0..4 * 4).flat_map(|i| [i as u8 * 16, 0x80, 0xff - i as u8 * 16, 0xff]).collect();
    save_png(4, 4, &px).map(|p| p.display().to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn png_saved() {
        let dir = std::env::temp_dir().join(format!("rex4w-paste-test-{}", std::process::id()));
        // SAFETY: tests in this module don't run in parallel with others reading it.
        unsafe { std::env::set_var("REX4W_PASTE_DIR", &dir) };
        let p = super::save_png(2, 1, &[255, 0, 0, 255, 0, 255, 0, 255]).unwrap();
        let bytes = std::fs::read(&p).unwrap();
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        let _ = std::fs::remove_dir_all(dir);
    }
}
