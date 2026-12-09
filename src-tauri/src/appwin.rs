//! Window chrome and app preferences: Mica backdrop, light/dark theme, the
//! Windows accent color, window size/position, and the settings file the UI
//! keeps (`settings.json` in the app config dir).
//!
//! Self-tests (`REX4W_AUTOTEST`) never restore or save anything here, so the
//! off-screen test window stays off-screen and the user's files stay as they are.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::window::{Effect, EffectsBuilder};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewWindow, WindowEvent};

fn autotest() -> bool {
    std::env::var_os("REX4W_AUTOTEST").is_some()
}

fn config_file(app: &AppHandle, name: &str) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(name))
}

fn write_json(path: &PathBuf, v: &impl Serialize) -> anyhow::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(v)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

// ---------------------------------------------------------------- settings

/// The UI's settings object, as saved. Unknown keys are kept as they are.
#[tauri::command]
pub fn app_settings_load(app: AppHandle) -> Value {
    config_file(&app, "settings.json")
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

#[tauri::command]
pub fn app_settings_save(app: AppHandle, settings: Value) -> Result<(), String> {
    if autotest() {
        return Ok(());
    }
    let p = config_file(&app, "settings.json").ok_or("no config dir")?;
    write_json(&p, &settings).map_err(|e| format!("{e:#}"))
}

// ---------------------------------------------------------------- theme & backdrop

/// What the window ended up with, for the UI to pick matching CSS.
#[derive(Serialize)]
pub struct Chrome {
    /// "mica" or "solid".
    backdrop: &'static str,
    /// Accent palette from Windows, `#rrggbb`: [light3, light2, light1, accent, dark1, dark2, dark3].
    accent: Option<Vec<String>>,
}

/// Apply theme ("system" | "light" | "dark") and backdrop ("mica" | "solid").
#[tauri::command]
pub fn app_set_chrome(window: WebviewWindow, theme: String, backdrop: String) -> Chrome {
    let backdrop = apply_chrome(&window, &theme, &backdrop);
    Chrome { backdrop, accent: accent_palette() }
}

/// Windows' app theme ("light" | "dark"), straight from the registry.
#[tauri::command]
pub fn app_system_theme() -> &'static str {
    #[cfg(windows)]
    {
        let v = reg_value("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "AppsUseLightTheme");
        if let Some(b) = v {
            if b.len() >= 4 && u32::from_le_bytes([b[0], b[1], b[2], b[3]]) == 0 {
                return "dark";
            }
        }
    }
    "light"
}

fn apply_chrome(w: &WebviewWindow, theme: &str, backdrop: &str) -> &'static str {
    let t = match theme {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    };
    let _ = w.set_theme(t);
    if backdrop == "mica" && mica_supported() {
        let effect = match t {
            Some(Theme::Dark) => Effect::MicaDark,
            Some(Theme::Light) => Effect::MicaLight,
            _ => Effect::Mica,
        };
        if w.set_effects(EffectsBuilder::new().effect(effect).build()).is_ok() {
            return "mica";
        }
    }
    let _ = w.set_effects(None);
    "solid"
}

/// Mica needs Windows 11 (build 22000+).
fn mica_supported() -> bool {
    windows_build().is_some_and(|b| b >= 22000)
}

#[cfg(windows)]
fn reg_value(key: &str, name: &str) -> Option<Vec<u8>> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_ANY, RegGetValueW};
    let (root, sub) = match key.split_once('\\') {
        Some(("HKLM", s)) => (HKEY_LOCAL_MACHINE, s),
        Some(("HKCU", s)) => (HKEY_CURRENT_USER, s),
        _ => return None,
    };
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (sub, name) = (wide(sub), wide(name));
    let mut buf = vec![0u8; 256];
    let mut len = buf.len() as u32;
    let rc = unsafe {
        RegGetValueW(root, sub.as_ptr(), name.as_ptr(), RRF_RT_ANY, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut len)
    };
    (rc == 0).then(|| {
        buf.truncate(len as usize);
        buf
    })
}

#[cfg(not(windows))]
fn reg_value(_: &str, _: &str) -> Option<Vec<u8>> {
    None
}

fn windows_build() -> Option<u32> {
    let b = reg_value(r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "CurrentBuildNumber")?;
    let s: String = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).filter(|&c| c != 0).map(|c| c as u8 as char).collect();
    s.trim().parse().ok()
}

/// Windows' accent palette (Settings > Personalization > Colors).
fn accent_palette() -> Option<Vec<String>> {
    let b = reg_value(r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\Accent", "AccentPalette")?;
    parse_accent_palette(&b)
}

/// `AccentPalette` is 8 RGBA entries; the first 7 are light3..dark3.
fn parse_accent_palette(b: &[u8]) -> Option<Vec<String>> {
    (b.len() >= 28).then(|| b.chunks_exact(4).take(7).map(|c| format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])).collect())
}

// ---------------------------------------------------------------- window state

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct WindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    #[serde(default)]
    maximized: bool,
}

/// Monitor work areas as (x, y, width, height).
type Rect = (i32, i32, u32, u32);

/// A saved window is used only if a good part of its title bar is on some monitor.
fn placement_ok(s: &WindowState, monitors: &[Rect]) -> bool {
    if s.width < 200 || s.height < 150 {
        return false;
    }
    let bar = (s.x, s.y, s.width, 40u32);
    monitors.iter().any(|&(mx, my, mw, mh)| {
        let ix = (bar.0 + bar.2 as i32).min(mx + mw as i32) - bar.0.max(mx);
        let iy = (bar.1 + bar.3 as i32).min(my + mh as i32) - bar.1.max(my);
        ix >= 120 && iy >= 20
    })
}

#[derive(Default)]
struct Tracker {
    last: Mutex<Option<WindowState>>,
    path: Mutex<Option<PathBuf>>,
    /// When the window last got focus (see on_window_event).
    focused: Mutex<Option<std::time::Instant>>,
    /// Bumped on every move or resize; a save waits until it has been still for a moment.
    generation: std::sync::atomic::AtomicU64,
}

fn current_state(w: &WebviewWindow, prev: Option<WindowState>) -> Option<WindowState> {
    let maximized = w.is_maximized().unwrap_or(false);
    if w.is_minimized().unwrap_or(false) {
        return prev;
    }
    let pos = w.outer_position().ok()?;
    let size = w.inner_size().ok()?;
    if maximized {
        // Keep the normal geometry to come back to (none yet: the maximized one).
        return Some(prev.map_or(WindowState { x: pos.x, y: pos.y, width: size.width, height: size.height, maximized: true }, |p| WindowState { maximized: true, ..p }));
    }
    Some(WindowState { x: pos.x, y: pos.y, width: size.width, height: size.height, maximized: false })
}

fn save_state(w: &WebviewWindow) {
    let t = w.state::<Tracker>();
    let (Some(s), Some(p)) = (*t.last.lock().unwrap(), t.path.lock().unwrap().clone()) else { return };
    let _ = write_json(&p, &s);
}

/// Called from `setup` before the window is shown: theme, backdrop, and (outside
/// self-tests) the saved size and position.
pub fn setup(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let settings = app_settings_load(app.clone());
    let theme = settings["appearance.theme"].as_str().unwrap_or("system").to_string();
    let backdrop = settings["appearance.backdrop"].as_str().unwrap_or("mica").to_string();
    apply_chrome(&w, &theme, &backdrop);

    // Self-tests keep the default size, unless one checks this with a file of its own
    // (REX4W_WINDOW_STATE_FILE): never the user's window-state.json.
    let test_file = std::env::var_os("REX4W_WINDOW_STATE_FILE").filter(|p| !p.is_empty()).map(PathBuf::from);
    if autotest() && test_file.is_none() {
        return;
    }
    app.manage(Tracker::default());
    let path = if autotest() { test_file } else { config_file(app, "window-state.json") };
    let saved = path
        .as_ref()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<WindowState>(&b).ok());
    *app.state::<Tracker>().path.lock().unwrap() = path;
    if let (Some(s), true) = (saved, autotest()) {
        // A self-test's window stays off-screen: only its size comes back.
        let _ = w.set_size(PhysicalSize::new(s.width, s.height));
        *app.state::<Tracker>().last.lock().unwrap() = Some(s);
    } else if let Some(s) = saved {
        let monitors: Vec<Rect> = w
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| {
                let a = m.work_area();
                (a.position.x, a.position.y, a.size.width, a.size.height)
            })
            .collect();
        if placement_ok(&s, &monitors) {
            let _ = w.set_size(PhysicalSize::new(s.width, s.height));
            let _ = w.set_position(PhysicalPosition::new(s.x, s.y));
            if s.maximized {
                let _ = w.maximize();
            }
            *app.state::<Tracker>().last.lock().unwrap() = Some(s);
        }
    }

    let win = w.clone();
    w.on_window_event(move |ev| match ev {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            let t = win.state::<Tracker>();
            let prev = *t.last.lock().unwrap();
            let now = current_state(&win, prev);
            *t.last.lock().unwrap() = now;
            // Saved once it has been still for 400 ms: the app may be ended without
            // closing its window (a new version replacing it, a sign-out), so a save
            // on close alone often never happened.
            if now.is_some() && now != prev {
                let mine = t.generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                let w2 = win.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    if w2.state::<Tracker>().generation.load(std::sync::atomic::Ordering::SeqCst) == mine {
                        save_state(&w2);
                    }
                });
            }
        }
        WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => save_state(&win),
        // Back to the window (Alt+Tab, the taskbar): give the page keyboard focus again and
        // let it put the caret back where it was (+page.svelte restoreFocus), so typing
        // needs no click first. At most once per 250 ms, in case focusing echoes an event.
        WindowEvent::Focused(true) => {
            let t = win.state::<Tracker>();
            let mut last = t.focused.lock().unwrap();
            if last.map_or(true, |at| at.elapsed() > std::time::Duration::from_millis(250)) {
                *last = Some(std::time::Instant::now());
                let webview: &tauri::Webview = win.as_ref();
                let _ = webview.set_focus();
                let _ = tauri::Emitter::emit(&win, "rex-window-focused", ());
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = (0, 0, 1920, 1040);

    #[test]
    fn placement() {
        let s = |x, y| WindowState { x, y, width: 1100, height: 720, maximized: false };
        assert!(placement_ok(&s(100, 100), &[SCREEN]));
        assert!(!placement_ok(&s(-32000, -32000), &[SCREEN]));
        // Title bar hanging off the right edge: only 50px visible.
        assert!(!placement_ok(&s(1870, 100), &[SCREEN]));
        // On a second monitor to the left.
        assert!(placement_ok(&s(-1500, 200), &[SCREEN, (-1920, 0, 1920, 1080)]));
        // Title bar above the top of the screen.
        assert!(!placement_ok(&s(100, -60), &[SCREEN]));
        assert!(!placement_ok(&WindowState { width: 50, ..s(100, 100) }, &[SCREEN]));
    }

    #[test]
    fn state_json() {
        let s: WindowState = serde_json::from_str(r#"{"x":-8,"y":10,"width":1200,"height":800}"#).unwrap();
        assert_eq!(s, WindowState { x: -8, y: 10, width: 1200, height: 800, maximized: false });
    }

    #[test]
    fn accent() {
        let mut b = vec![];
        for i in 0..8u8 {
            b.extend([i, 0x10 + i, 0xa0 + i, 0xff]);
        }
        let p = parse_accent_palette(&b).unwrap();
        assert_eq!(p.len(), 7);
        assert_eq!(p[0], "#0010a0");
        assert_eq!(p[3], "#0313a3");
        assert!(parse_accent_palette(&b[..20]).is_none());
    }
}
