//! Reading and saving one file for the file panel's preview and editor, on This PC
//! (and WSL folders, through `\\wsl.localhost\…`, which keeps the file's Linux owner
//! and mode) and on `ssh://` servers (`ssh -o BatchMode=yes host sh -c …`: `cat` to
//! read; to save, the new text goes to a `mktemp` file first and is then copied *into*
//! the file, so its inode, owner and mode stay and a broken connection never leaves
//! half a file).
//!
//! A read gives the file's hash; a save passes it back and is refused (`conflict`)
//! when the file has changed since, unless forced. Text is UTF-8 only: anything else
//! is previewed as "not UTF-8" and can't be edited. A UTF-8 BOM is kept.

use crate::projects::{self, Fs};
use crate::AppState;
use base64::Engine;
use serde_json::{Value, json};
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

type CmdResult<T> = Result<T, String>;

/// Most bytes of text shown or edited.
pub const MAX_TEXT: u64 = 2 * 1024 * 1024;
/// Most bytes of an image shown.
pub const MAX_IMAGE: u64 = 10 * 1024 * 1024;

const BOM: &[u8] = b"\xEF\xBB\xBF";

/// Where the file is: a path This PC opens itself, or an SSH host's path.
#[derive(Debug, PartialEq)]
enum Place {
    Local(PathBuf),
    Ssh(String, String),
}

fn place(fs: &Fs, path: &str, default_distro: Option<&str>) -> CmdResult<Place> {
    let p = path.trim();
    if p.is_empty() {
        return Err("no file".into());
    }
    Ok(match fs {
        Fs::Local => {
            if p.starts_with('/') {
                Place::Local(projects::linux_to_local(p, default_distro)?.into())
            } else {
                Place::Local(p.into())
            }
        }
        Fs::Wsl(d) => {
            if projects::drive_path(p).is_some() || projects::unc_wsl(p).is_some() {
                Place::Local(p.into())
            } else if p.starts_with('/') {
                Place::Local(projects::wsl_unc(d, p))
            } else {
                return Err("give the file's full path".into());
            }
        }
        Fs::Ssh(dest) => Place::Ssh(dest.clone(), p.to_string()),
    })
}

fn hash(b: &[u8]) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    b.hash(&mut h);
    format!("{:016x}-{}", h.finish(), b.len())
}

fn ext(path: &str) -> String {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

fn image_mime(path: &str) -> Option<&'static str> {
    Some(match ext(path).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => return None,
    })
}

fn limit(path: &str) -> u64 {
    if image_mime(path).is_some() { MAX_IMAGE } else { MAX_TEXT }
}

/// What the preview shows for some bytes of `path` (`size` is the whole file's).
pub fn describe(path: &str, size: u64, bytes: Option<&[u8]>) -> Value {
    let Some(b) = bytes else {
        return json!({"kind": "large", "size": size, "limit": limit(path)});
    };
    let h = hash(b);
    if let Some(mime) = image_mime(path) {
        let data = base64::engine::general_purpose::STANDARD.encode(b);
        return json!({"kind": "image", "size": size, "hash": h, "mime": mime, "data": data});
    }
    if b.iter().take(8192).any(|&c| c == 0) {
        return json!({"kind": "binary", "size": size, "hash": h});
    }
    let (bom, body) = match b.strip_prefix(BOM) {
        Some(rest) => (true, rest),
        None => (false, b),
    };
    match std::str::from_utf8(body) {
        Ok(text) => {
            let crlf = text.matches("\r\n").count();
            let lf = text.matches('\n').count() - crlf;
            let eol = if crlf > 0 && lf == 0 { "crlf" } else if crlf > 0 { "mixed" } else { "lf" };
            json!({"kind": "text", "size": size, "hash": h, "text": text, "bom": bom, "eol": eol})
        }
        Err(_) => json!({"kind": "notutf8", "size": size, "hash": h}),
    }
}

// ---------------------------------------------------------------- ssh

/// A path for sh: `~/x` stays under $HOME, the rest is quoted.
fn sh_path(p: &str) -> String {
    let q = crate::usage::remote::quote;
    match p.strip_prefix("~/") {
        Some(rest) => format!("\"$HOME\"/{}", q(rest)),
        None if p == "~" => "\"$HOME\"".into(),
        None => q(p),
    }
}

/// Run a script over ssh with some stdin; stdout, stderr, exit code.
async fn ssh_run(dest: &str, script: &str, input: Option<&[u8]>, max_out: u64) -> CmdResult<(Vec<u8>, String, i32)> {
    let mut c = projects::ssh(dest, script);
    #[cfg(windows)]
    c.creation_flags(crate::rex::transport::CREATE_NO_WINDOW);
    c.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = c.spawn().map_err(|e| format!("couldn't start ssh: {e}"))?;
    let mut stdin = child.stdin.take();
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let data = input.map(|b| b.to_vec());
    let work = async move {
        let feed = async {
            if let (Some(mut w), Some(d)) = (stdin.take(), data) {
                w.write_all(&d).await.map_err(|e| format!("sending the file: {e}"))?;
                w.shutdown().await.ok();
            }
            Ok::<_, String>(())
        };
        let read = async {
            let mut buf = Vec::new();
            (&mut out).take(max_out + 64).read_to_end(&mut buf).await.map_err(|e| e.to_string())?;
            let mut e = Vec::new();
            let _ = err.read_to_end(&mut e).await;
            Ok::<_, String>((buf, e))
        };
        let (f, r) = tokio::join!(feed, read);
        f?;
        let (buf, e) = r?;
        let code = child.wait().await.map_err(|e| e.to_string())?.code().unwrap_or(-1);
        Ok::<_, String>((buf, String::from_utf8_lossy(&e).trim().to_string(), code))
    };
    tokio::time::timeout(Duration::from_secs(60), work).await.map_err(|_| "the server took too long".to_string())?
}

/// The file's size, then (if within `max`) its bytes: `None` when it is larger.
async fn ssh_read(dest: &str, path: &str, max: u64) -> CmdResult<(u64, Option<Vec<u8>>)> {
    let f = sh_path(path);
    let script = format!(
        "f={f}; [ -e \"$f\" ] || {{ echo missing >&2; exit 4; }}; [ -d \"$f\" ] && {{ echo folder >&2; exit 5; }}; [ -r \"$f\" ] || {{ echo denied >&2; exit 6; }}; \
         s=$(wc -c < \"$f\" | tr -d ' '); echo \"$s\"; [ \"$s\" -le {max} ] && exec cat \"$f\"; exit 0"
    );
    let (out, err, code) = ssh_run(dest, &script, None, max + 32).await?;
    match code {
        0 => {}
        4 => return Err("Not found".into()),
        5 => return Err("It's a folder".into()),
        6 => return Err("Access denied".into()),
        _ => return Err(if err.is_empty() { format!("ssh exited with {code}") } else { err }),
    }
    let nl = out.iter().position(|&c| c == b'\n').ok_or("no answer from the server")?;
    let size: u64 = String::from_utf8_lossy(&out[..nl]).trim().parse().map_err(|_| "no size from the server")?;
    if size > max {
        return Ok((size, None));
    }
    Ok((size, Some(out[nl + 1..].to_vec())))
}

async fn ssh_write(dest: &str, path: &str, bytes: &[u8]) -> CmdResult<()> {
    let f = sh_path(path);
    let n = bytes.len();
    let script = format!(
        "f={f}; [ -e \"$f\" ] && [ ! -w \"$f\" ] && {{ echo 'Access denied' >&2; exit 6; }}; \
         t=$(mktemp \"${{TMPDIR:-/tmp}}/rex4w-save.XXXXXX\") || exit 7; \
         cat > \"$t\" && [ \"$(wc -c < \"$t\" | tr -d ' ')\" = {n} ] && cat \"$t\" > \"$f\"; r=$?; rm -f \"$t\"; exit $r"
    );
    let (_, err, code) = ssh_run(dest, &script, Some(bytes), 1024).await?;
    if code != 0 {
        return Err(if err.is_empty() { format!("saving failed (exit {code})") } else { err });
    }
    Ok(())
}

// ---------------------------------------------------------------- local

fn local_read(p: &PathBuf, max: u64) -> CmdResult<(u64, Option<Vec<u8>>)> {
    let m = std::fs::metadata(p).map_err(io_msg)?;
    if m.is_dir() {
        return Err("It's a folder".into());
    }
    if m.len() > max {
        return Ok((m.len(), None));
    }
    let b = std::fs::read(p).map_err(io_msg)?;
    Ok((b.len() as u64, Some(b)))
}

fn io_msg(e: std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::NotFound => "Not found".into(),
        std::io::ErrorKind::PermissionDenied => "Access denied".into(),
        _ => e.to_string(),
    }
}

/// Write in place (truncate and write: the file keeps its attributes and, in WSL, its owner and mode).
fn local_write(p: &PathBuf, bytes: &[u8]) -> CmdResult<()> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().write(true).truncate(true).create(true).open(p).map_err(io_msg)?;
    f.write_all(bytes).map_err(io_msg)?;
    f.sync_all().ok();
    Ok(())
}

// ---------------------------------------------------------------- commands

async fn target(state: &State<'_, AppState>, server: &str, path: &str) -> CmdResult<Place> {
    let fs = projects::fs_of(state, server)?;
    let distro = if fs == Fs::Local && path.trim().starts_with('/') { projects::wsl_default_distro().await } else { None };
    place(&fs, path, distro.as_deref())
}

async fn read_at(pl: &Place, path: &str, max: u64) -> CmdResult<(u64, Option<Vec<u8>>)> {
    match pl {
        Place::Local(p) => {
            let p = p.clone();
            tokio::task::spawn_blocking(move || local_read(&p, max)).await.map_err(|e| e.to_string())?
        }
        Place::Ssh(dest, p) => {
            let _ = path;
            ssh_read(dest, p, max).await
        }
    }
}

/// One file for the preview: `{kind: text|image|binary|notutf8|large, size, hash, …}`
/// (`text`, `bom`, `eol` for text; `mime`, `data` (base64) for images; `limit` when too large).
#[tauri::command]
pub async fn rex_file_read(state: State<'_, AppState>, server: String, path: String) -> CmdResult<Value> {
    let pl = target(&state, &server, &path).await?;
    let (size, bytes) = read_at(&pl, &path, limit(&path)).await?;
    Ok(describe(&path, size, bytes.as_deref()))
}

/// Save text to a file: `{ok, hash, size}`, or `{conflict: true, hash}` when it changed
/// since it was read (its hash isn't `expect`) and `force` isn't set. `bom` puts a UTF-8
/// BOM first. The text is written as given (line endings are the caller's).
#[tauri::command]
pub async fn rex_file_write(state: State<'_, AppState>, server: String, path: String, text: String, bom: bool, expect: Option<String>, force: bool) -> CmdResult<Value> {
    let pl = target(&state, &server, &path).await?;
    save_at(&pl, &path, &text, bom, expect.as_deref(), force).await
}

async fn save_at(pl: &Place, path: &str, text: &str, bom: bool, expect: Option<&str>, force: bool) -> CmdResult<Value> {
    let mut bytes = Vec::with_capacity(text.len() + 3);
    if bom {
        bytes.extend_from_slice(BOM);
    }
    bytes.extend_from_slice(text.as_bytes());
    if bytes.len() as u64 > MAX_TEXT {
        return Err("too large to save from here".into());
    }
    if !force {
        if let Some(want) = expect {
            let now = match read_at(pl, path, MAX_TEXT).await {
                Ok((_, Some(b))) => hash(&b),
                Ok((_, None)) => "large".into(),
                Err(e) if e == "Not found" => "missing".into(),
                Err(e) => return Err(e),
            };
            if now != want {
                return Ok(json!({"conflict": true, "hash": now}));
            }
        }
    }
    match pl {
        Place::Local(p) => {
            let (p, b) = (p.clone(), bytes.clone());
            tokio::task::spawn_blocking(move || local_write(&p, &b)).await.map_err(|e| e.to_string())??
        }
        Place::Ssh(dest, p) => ssh_write(dest, p, &bytes).await?,
    }
    Ok(json!({"ok": true, "hash": hash(&bytes), "size": bytes.len()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds() {
        assert_eq!(describe("a.txt", 5, Some(b"hi\r\nx"))["eol"], "crlf");
        assert_eq!(describe("a.txt", 5, Some(b"hi\nx"))["eol"], "lf");
        assert_eq!(describe("a.txt", 9, Some(b"a\r\nb\nc"))["eol"], "mixed");
        let b = describe("a.txt", 6, Some(b"\xEF\xBB\xBFhi\n"));
        assert_eq!((b["bom"].as_bool(), b["text"].as_str()), (Some(true), Some("hi\n")));
        assert_eq!(describe("a.bin", 3, Some(b"a\0b"))["kind"], "binary");
        assert_eq!(describe("a.txt", 2, Some(b"\xff\xfe"))["kind"], "notutf8");
        assert_eq!(describe("a.PNG", 3, Some(b"abc"))["mime"], "image/png");
        assert_eq!(describe("a.txt", 9_000_000, None)["kind"], "large");
    }

    #[test]
    fn places() {
        assert_eq!(place(&Fs::Wsl("D".into()), "/home/u/a", None).unwrap(), Place::Local(r"\\wsl.localhost\D\home\u\a".into()));
        assert_eq!(place(&Fs::Wsl("D".into()), r"C:\x", None).unwrap(), Place::Local(r"C:\x".into()));
        assert_eq!(place(&Fs::Ssh("h".into()), "/a b", None).unwrap(), Place::Ssh("h".into(), "/a b".into()));
        assert_eq!(sh_path("~/a b"), "\"$HOME\"/'a b'");
    }

    #[tokio::test]
    async fn local_round_trip() {
        let d = std::env::temp_dir().join(format!("rex4w-files-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("a.txt");
        std::fs::write(&f, b"\xEF\xBB\xBFone\r\ntwo\r\n").unwrap();
        let pl = Place::Local(f.clone());
        let fp = f.display().to_string();
        let (size, b) = read_at(&pl, &fp, MAX_TEXT).await.unwrap();
        let r = describe(&fp, size, b.as_deref());
        let h = r["hash"].as_str().unwrap().to_string();
        let ok = save_at(&pl, &fp, "one\r\nTWO\r\n", true, Some(&h), false).await.unwrap();
        assert_eq!(ok["ok"], true);
        assert_eq!(std::fs::read(&f).unwrap(), b"\xEF\xBB\xBFone\r\nTWO\r\n");
        // Stale hash: refused, file untouched; forced: written.
        let c = save_at(&pl, &fp, "x", false, Some(&h), false).await.unwrap();
        assert_eq!(c["conflict"], true);
        assert_eq!(std::fs::read(&f).unwrap(), b"\xEF\xBB\xBFone\r\nTWO\r\n");
        save_at(&pl, &fp, "x", false, Some(&h), true).await.unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"x");
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// REX4W_TEST_SSH=user@host: a file in a mktemp folder there, read, saved, conflict, removed.
    #[tokio::test]
    #[ignore]
    async fn ssh_round_trip() {
        let Ok(dest) = std::env::var("REX4W_TEST_SSH") else { return };
        let mk = projects::ssh(&dest, "d=$(mktemp -d /tmp/rex4w-files-XXXXXX) && printf 'a\\nb\\n' > \"$d/f 1.txt\" && chmod 640 \"$d/f 1.txt\" && echo \"$d\"").output().await.unwrap();
        let dir = String::from_utf8_lossy(&mk.stdout).trim().to_string();
        assert!(dir.starts_with("/tmp/rex4w-files-"), "{dir}");
        let path = format!("{dir}/f 1.txt");
        let pl = Place::Ssh(dest.clone(), path.clone());
        let res = async {
            let (size, b) = read_at(&pl, &path, MAX_TEXT).await?;
            let r = describe(&path, size, b.as_deref());
            assert_eq!(r["text"], "a\nb\n");
            let h = r["hash"].as_str().unwrap().to_string();
            let ok = save_at(&pl, &path, "a\nB\n", false, Some(&h), false).await?;
            assert_eq!(ok["ok"], true);
            let c = save_at(&pl, &path, "zzz", false, Some(&h), false).await?;
            assert_eq!(c["conflict"], true);
            let (_, b2) = read_at(&pl, &path, MAX_TEXT).await?;
            assert_eq!(b2.unwrap(), b"a\nB\n");
            let (big, none) = read_at(&pl, &path, 2).await?;
            assert_eq!((big, none), (4, None));
            let nope = Place::Ssh(dest.clone(), format!("{dir}/nope"));
            if read_at(&nope, "", MAX_TEXT).await.err().as_deref() != Some("Not found") {
                return Err("a missing file isn't \"Not found\"".into());
            }
            Ok::<_, String>(())
        }
        .await;
        let mode = projects::ssh(&dest, &format!("ls -l '{path}' | cut -c1-10; rm -rf -- '{dir}'")).output().await.unwrap();
        res.unwrap();
        assert_eq!(String::from_utf8_lossy(&mode.stdout).trim(), "-rw-r-----");
    }
}
