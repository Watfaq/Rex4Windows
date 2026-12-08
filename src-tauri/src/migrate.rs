//! One-time move from the old app identifier (`com.local.rex4windows`) to the
//! current one. On the first start under the new identifier, the old config
//! folder (`%APPDATA%\<old>`: servers, settings, templates, window state) and
//! the WebView2 storage the page can keep (`Local Storage`, `IndexedDB`) are
//! copied over. The old folders are left as they are, so going back to an old
//! build loses nothing.
//!
//! Runs before the window (and its WebView2 profile) exists. Self-tests never
//! run it: they must not read or write the user's folders.

use std::io;
use std::path::Path;

pub const OLD_ID: &str = "com.local.rex4windows";

/// The WebView2 profile parts that hold what a page stores. Caches and the
/// browser's own state are left behind; WebView2 makes them again.
const WEBVIEW_PARTS: &[&str] = &["Local Storage", "IndexedDB"];

/// Copies `src` into `dst` (both folders), skipping files that already exist
/// there. Files that can't be read (locked by a running old build) are skipped.
fn copy_tree(src: &Path, dst: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for e in std::fs::read_dir(src)? {
        let e = e?;
        let to = dst.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_tree(&e.path(), &to)?;
        } else if !to.exists() {
            let _ = std::fs::copy(e.path(), &to);
        }
    }
    Ok(())
}

/// Moves the old identifier's data to `new_id`'s folders under `roaming`
/// (`%APPDATA%`) and `local` (`%LOCALAPPDATA%`). Does nothing when the new
/// config folder already exists (already migrated, or a fresh install that has
/// run) or there is no old one. Returns whether anything was copied.
pub fn migrate(roaming: &Path, local: &Path, new_id: &str) -> io::Result<bool> {
    if new_id == OLD_ID {
        return Ok(false);
    }
    let (old_cfg, new_cfg) = (roaming.join(OLD_ID), roaming.join(new_id));
    if new_cfg.exists() || !old_cfg.is_dir() {
        return Ok(false);
    }
    // Into a temp folder first, renamed at the end: an interrupted copy is
    // tried again on the next start instead of counting as done.
    let tmp = roaming.join(format!("{new_id}.migrating"));
    let _ = std::fs::remove_dir_all(&tmp);
    copy_tree(&old_cfg, &tmp)?;
    let (old_wv, new_wv) = (local.join(OLD_ID).join("EBWebView").join("Default"), local.join(new_id).join("EBWebView").join("Default"));
    for part in WEBVIEW_PARTS {
        let src = old_wv.join(part);
        if src.is_dir() && !new_wv.join(part).exists() {
            let _ = copy_tree(&src, &new_wv.join(part));
        }
    }
    std::fs::rename(&tmp, &new_cfg)?;
    Ok(true)
}

/// `migrate` for the running app, with the real folders. Not for self-tests.
pub fn run(new_id: &str) {
    if std::env::var_os("REX4W_AUTOTEST").is_some() {
        return;
    }
    let (Some(roaming), Some(local)) = (std::env::var_os("APPDATA"), std::env::var_os("LOCALAPPDATA")) else { return };
    match migrate(Path::new(&roaming), Path::new(&local), new_id) {
        Ok(true) => eprintln!("migrated settings from {OLD_ID} to {new_id}"),
        Ok(false) => {}
        Err(e) => eprintln!("settings migration from {OLD_ID} failed: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("rex4w-migrate-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn old_data(root: &Path) -> (std::path::PathBuf, std::path::PathBuf) {
        let (roaming, local) = (root.join("Roaming"), root.join("Local"));
        let cfg = roaming.join(OLD_ID);
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::write(cfg.join("servers.json"), r#"[{"label":"a","address":"ssh://x"}]"#).unwrap();
        std::fs::write(cfg.join("settings.json"), r#"{"theme":"dark"}"#).unwrap();
        let ls = local.join(OLD_ID).join("EBWebView").join("Default").join("Local Storage").join("leveldb");
        std::fs::create_dir_all(&ls).unwrap();
        std::fs::write(ls.join("000003.log"), b"kv").unwrap();
        std::fs::create_dir_all(local.join(OLD_ID).join("EBWebView").join("Default").join("Cache")).unwrap();
        (roaming, local)
    }

    #[test]
    fn copies_config_and_storage_once() {
        let root = tmp("once");
        let (roaming, local) = old_data(&root);
        assert!(migrate(&roaming, &local, "com.new.app").unwrap());
        let cfg = roaming.join("com.new.app");
        assert_eq!(std::fs::read_to_string(cfg.join("settings.json")).unwrap(), r#"{"theme":"dark"}"#);
        assert!(cfg.join("servers.json").exists());
        let wv = local.join("com.new.app").join("EBWebView").join("Default");
        assert_eq!(std::fs::read(wv.join("Local Storage").join("leveldb").join("000003.log")).unwrap(), b"kv");
        assert!(!wv.join("Cache").exists());
        assert!(!roaming.join("com.new.app.migrating").exists());
        // The old data stays, and a second start changes nothing.
        assert!(roaming.join(OLD_ID).join("settings.json").exists());
        std::fs::write(cfg.join("settings.json"), "{}").unwrap();
        assert!(!migrate(&roaming, &local, "com.new.app").unwrap());
        assert_eq!(std::fs::read_to_string(cfg.join("settings.json")).unwrap(), "{}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn leaves_existing_new_data_and_no_old_data_alone() {
        let root = tmp("keep");
        let (roaming, local) = old_data(&root);
        std::fs::create_dir_all(roaming.join("com.new.app")).unwrap();
        assert!(!migrate(&roaming, &local, "com.new.app").unwrap());
        assert!(!roaming.join("com.new.app").join("settings.json").exists());
        let empty = tmp("empty");
        assert!(!migrate(&empty, &empty, "com.new.app").unwrap());
        assert!(!empty.join("com.new.app").exists());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&empty);
    }

    /// On a copy of real data: `REX4W_MIGRATE_ROOT=<dir>` holding `Roaming` and
    /// `Local` copies. `cargo test --lib migrate -- --ignored`.
    #[test]
    #[ignore]
    fn on_a_copy() {
        let root = std::path::PathBuf::from(std::env::var_os("REX4W_MIGRATE_ROOT").expect("REX4W_MIGRATE_ROOT"));
        let (roaming, local) = (root.join("Roaming"), root.join("Local"));
        assert!(migrate(&roaming, &local, "com.watfaq.rex4windows").unwrap());
        for f in std::fs::read_dir(roaming.join(OLD_ID)).unwrap() {
            let f = f.unwrap();
            let new = roaming.join("com.watfaq.rex4windows").join(f.file_name());
            assert!(new.exists(), "{new:?}");
            if f.file_type().unwrap().is_file() {
                assert_eq!(std::fs::read(f.path()).unwrap(), std::fs::read(&new).unwrap());
            }
        }
    }
}
