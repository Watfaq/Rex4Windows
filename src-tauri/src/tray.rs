//! System tray icon and Windows toast notifications for program status.
//!
//! The webview tracks program status and sends a summary with
//! `rex_tray_update`; the tray's tooltip and menu list the programs waiting
//! for input or failed. Picking one emits `rex-tray-open` with its target.
//!
//! Self-tests (`REX4W_AUTOTEST`) never create the tray icon or show a toast:
//! the summary and would-be toasts are printed as `AUTOTEST` lines instead.
//!
//! A click on a toast goes to the pane it is about, as a pick in the tray menu does. (The
//! notification plugin shows toasts without listening for clicks, so a click did nothing.)

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};

const TRAY_ID: &str = "main";
/// Windows cuts tray tooltips at 127 characters.
const TOOLTIP_MAX: usize = 127;
const MENU_MAX: usize = 12;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct TrayItem {
    /// Menu text, e.g. `⏳ build — waiting for input`.
    #[serde(default)]
    pub label: String,
    pub server: String,
    pub session_id: String,
    pub block_id: Option<String>,
}

#[derive(Default)]
pub struct TrayState {
    items: Mutex<Vec<TrayItem>>,
}

pub fn autotest() -> bool {
    std::env::var("REX4W_AUTOTEST").ok().is_some_and(|v| !v.is_empty() && v != "0")
}

/// The tooltip: the app name plus counts, cut to what Windows shows.
pub fn tooltip(waiting: usize, failed: usize, working: usize) -> String {
    let mut parts = Vec::new();
    if waiting > 0 {
        parts.push(format!("{waiting} waiting for input"));
    }
    if failed > 0 {
        parts.push(format!("{failed} failed"));
    }
    if working > 0 {
        parts.push(format!("{working} working"));
    }
    let text = if parts.is_empty() { "Rex4Windows".to_string() } else { format!("Rex4Windows: {}", parts.join(", ")) };
    truncate(&text, TOOLTIP_MAX)
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max - 1).collect();
    out.push('…');
    out
}

/// Labels of the menu, in order, as it will be built (`-` is a separator).
pub fn menu_labels(items: &[TrayItem]) -> Vec<String> {
    let mut out = vec!["Show Rex4Windows".to_string()];
    if !items.is_empty() {
        out.push("-".into());
        out.extend(items.iter().take(MENU_MAX).map(|i| truncate(&i.label, 80)));
        if items.len() > MENU_MAX {
            out.push(format!("…and {} more", items.len() - MENU_MAX));
        }
    }
    out.push("-".into());
    out.push("Quit".into());
    out
}

fn build_menu(app: &AppHandle, items: &[TrayItem]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let labels = menu_labels(items);
    let shown = items.len().min(MENU_MAX);
    for (i, label) in labels.iter().enumerate() {
        // Layout: show, [-, items..., more?], -, quit.
        let id = if i == 0 {
            "show".to_string()
        } else if i == labels.len() - 1 {
            "quit".to_string()
        } else if i >= 2 && i < 2 + shown {
            format!("open:{}", i - 2)
        } else if label == "-" {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
            continue;
        } else {
            "more".to_string()
        };
        let enabled = id != "more";
        menu.append(&MenuItem::with_id(app, id, label, enabled, None::<&str>)?)?;
    }
    Ok(menu)
}

/// Bring the main window up (never during self-tests).
pub fn show_main(app: &AppHandle) {
    if autotest() {
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Bring the window up, from minimized too, at an item's session, tab and pane.
fn open_item(app: &AppHandle, item: &TrayItem) {
    show_main(app);
    let _ = app.emit("rex-tray-open", item);
}

/// Create the tray icon (not during self-tests).
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    if autotest() {
        return Ok(());
    }
    let mut b = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(tooltip(0, 0, 0))
        .menu(&build_menu(app, &[])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| {
            let id = ev.id().as_ref();
            match id {
                "show" => show_main(app),
                "quit" => app.exit(0),
                _ => {
                    if let Some(i) = id.strip_prefix("open:").and_then(|n| n.parse::<usize>().ok()) {
                        let item = app.state::<TrayState>().items.lock().unwrap().get(i).cloned();
                        if let Some(item) = item {
                            open_item(app, &item);
                        }
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.build(app)?;
    Ok(())
}

/// Update the tray from the webview's status summary. Returns what the tray
/// shows (`{tooltip, menu}`), which self-tests report.
#[tauri::command]
pub fn rex_tray_update(
    app: AppHandle,
    state: State<'_, TrayState>,
    waiting: usize,
    failed: usize,
    working: usize,
    items: Vec<TrayItem>,
) -> Result<serde_json::Value, String> {
    let tip = tooltip(waiting, failed, working);
    let labels = menu_labels(&items);
    *state.items.lock().unwrap() = items.clone();
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(&tip));
        let menu = build_menu(&app, &items).map_err(|e| e.to_string())?;
        let _ = tray.set_menu(Some(menu));
    }
    Ok(json!({"tooltip": tip, "menu": labels}))
}

/// A toast's content; `launch` is what a click on it brings back.
fn toast_xml(title: &str, body: &str, launch: &str) -> String {
    let esc = |s: &str| {
        s.chars().filter(|c| !c.is_control() || *c == '\n').collect::<String>().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    };
    format!(
        r#"<toast activationType="foreground" launch="{}"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual></toast>"#,
        esc(launch),
        esc(title),
        esc(body)
    )
}

/// What a click on a toast does: `launch` as given to `toast_xml`.
fn toast_clicked(app: &AppHandle, launch: &str) {
    match serde_json::from_str::<TrayItem>(launch) {
        Ok(item) => open_item(app, &item),
        Err(_) => show_main(app),
    }
}

/// Toasts shown lately, kept for as long as they may be clicked: one that is dropped tells nobody.
#[cfg(windows)]
static SHOWN: Mutex<std::collections::VecDeque<windows::UI::Notifications::ToastNotification>> = Mutex::new(std::collections::VecDeque::new());

#[cfg(windows)]
fn show_toast(app: &AppHandle, title: &str, body: &str, launch: &str) -> windows::core::Result<()> {
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    use windows::core::HSTRING;
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(toast_xml(title, body, launch)))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    let (a, l) = (app.clone(), launch.to_string());
    toast.Activated(&TypedEventHandler::new(move |_, _| {
        let (a2, l) = (a.clone(), l.clone());
        // Comes on a thread of Windows'; windows are the main thread's.
        let _ = a.run_on_main_thread(move || toast_clicked(&a2, &l));
        Ok(())
    }))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app.config().identifier.as_str()))?.Show(&toast)?;
    let mut shown = SHOWN.lock().unwrap();
    shown.push_back(toast);
    if shown.len() > 50 {
        shown.pop_front();
    }
    Ok(())
}

#[cfg(not(windows))]
fn show_toast(_: &AppHandle, _: &str, _: &str, _: &str) -> Result<(), String> {
    Ok(())
}

/// Show a toast unless the main window has focus; a click on it goes to `target`'s pane. Returns
/// `shown`, `focused` (skipped), or `suppressed` (self-test: printed, not shown).
#[tauri::command]
pub async fn rex_notify(app: AppHandle, title: String, body: String, target: Option<TrayItem>) -> Result<String, String> {
    let launch = target.map(|t| json!(t).to_string()).unwrap_or_default();
    if autotest() {
        println!("AUTOTEST {}", json!({"notify": {"title": title, "body": body, "launch": launch}, "suppressed": true}));
        return Ok("suppressed".into());
    }
    let focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    if focused {
        return Ok("focused".into());
    }
    Ok(match show_toast(&app, &title, &body, &launch) {
        Ok(()) => "shown".into(),
        Err(e) => format!("error: {e}"),
    })
}

/// Self-tests: what a click on a toast with this target does (the window isn't brought up then).
#[tauri::command]
pub fn rex_notify_click(app: AppHandle, target: TrayItem) -> Result<(), String> {
    if !autotest() {
        return Err("only in self-tests".into());
    }
    toast_clicked(&app, &json!(target).to_string());
    Ok(())
}

/// Windows shows a notification only from an app it knows: they are sent as the app's
/// identifier (System.AppUserModel.ID), and an ID without
/// a Start menu shortcut or a registration is dropped without an error. So the ID is registered
/// for this user (HKCU\Software\Classes\AppUserModelId\<id>: name and icon), as installers do.
/// Idempotent; skipped in self-tests and dev builds.
#[cfg(windows)]
pub fn register_app_id(app: &AppHandle) {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};
    if autotest() {
        return;
    }
    let Ok(exe) = std::env::current_exe() else { return };
    let dir = exe.parent().map(|d| d.display().to_string()).unwrap_or_default();
    if dir.ends_with(r"\target\debug") || dir.ends_with(r"\target\release") {
        return;
    }
    let id = app.config().identifier.clone();
    // The icon, as a file Windows can read.
    let icon = app.path().app_local_data_dir().ok().map(|d| d.join("notification-icon.png"));
    if let Some(p) = &icon {
        let _ = std::fs::create_dir_all(p.parent().unwrap());
        let png: &[u8] = include_bytes!("../icons/128x128.png");
        if std::fs::read(p).ok().as_deref() != Some(png) {
            let _ = std::fs::write(p, png);
        }
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let key = wide(&format!(r"Software\Classes\AppUserModelId\{id}"));
    let mut vals = vec![("DisplayName", app.package_info().name.clone())];
    if let Some(p) = icon {
        vals.push(("IconUri", p.display().to_string()));
    }
    for (name, v) in vals {
        let (n, d) = (wide(name), wide(&v));
        unsafe {
            RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), n.as_ptr(), REG_SZ, d.as_ptr().cast(), (d.len() * 2) as u32);
        }
    }
}

#[cfg(not(windows))]
pub fn register_app_id(_: &AppHandle) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(label: &str) -> TrayItem {
        TrayItem { label: label.into(), server: "local".into(), session_id: "s".into(), block_id: None }
    }

    #[test]
    fn tooltip_counts() {
        assert_eq!(tooltip(0, 0, 0), "Rex4Windows");
        assert_eq!(tooltip(2, 1, 0), "Rex4Windows: 2 waiting for input, 1 failed");
        assert_eq!(tooltip(0, 0, 3), "Rex4Windows: 3 working");
        assert!(tooltip(usize::MAX, usize::MAX, usize::MAX).chars().count() <= TOOLTIP_MAX);
    }

    #[test]
    fn menu_layout() {
        assert_eq!(menu_labels(&[]), vec!["Show Rex4Windows", "-", "Quit"]);
        let items: Vec<_> = (0..15).map(|i| item(&format!("p{i}"))).collect();
        let m = menu_labels(&items);
        assert_eq!(m[0], "Show Rex4Windows");
        assert_eq!(m[2], "p0");
        assert_eq!(m[2 + MENU_MAX], "…and 3 more");
        assert_eq!(m.last().unwrap(), "Quit");
    }

    /// What a toast carries comes back whole from its XML, whatever is in it (nothing is shown).
    #[cfg(windows)]
    #[test]
    fn toast_carries_its_pane() {
        use windows::{Data::Xml::Dom::XmlDocument, UI::Notifications::ToastNotification, core::HSTRING};
        let t = TrayItem { label: String::new(), server: "ssh://a@b".into(), session_id: "session:1".into(), block_id: Some("block:2".into()) };
        let xml = XmlDocument::new().unwrap();
        xml.LoadXml(&HSTRING::from(toast_xml("Finished", "a <b> & \"c\"\u{1b} 好", &json!(t).to_string()))).unwrap();
        let doc = ToastNotification::CreateToastNotification(&xml).unwrap().Content().unwrap();
        let launch = doc.DocumentElement().unwrap().GetAttribute(&HSTRING::from("launch")).unwrap().to_string();
        assert_eq!(serde_json::from_str::<TrayItem>(&launch).unwrap(), t);
        assert_eq!(doc.DocumentElement().unwrap().InnerText().unwrap().to_string(), "Finisheda <b> & \"c\" 好");
    }

    #[test]
    fn truncates_by_chars() {
        assert_eq!(truncate("ääää", 3), "ää…");
        assert_eq!(truncate("abc", 3), "abc");
    }
}
