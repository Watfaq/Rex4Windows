//! System tray icon and Windows toast notifications for program status.
//!
//! The webview tracks program status and sends a summary with
//! `rex_tray_update`; the tray's tooltip and menu list the programs waiting
//! for input or failed. Picking one emits `rex-tray-open` with its target.
//!
//! Self-tests (`REX4W_AUTOTEST`) never create the tray icon or show a toast:
//! the summary and would-be toasts are printed as `AUTOTEST` lines instead.

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

const TRAY_ID: &str = "main";
/// Windows cuts tray tooltips at 127 characters.
const TOOLTIP_MAX: usize = 127;
const MENU_MAX: usize = 12;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct TrayItem {
    /// Menu text, e.g. `⏳ build — waiting for input`.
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
                            show_main(app);
                            let _ = app.emit("rex-tray-open", &item);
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

/// Show a toast unless the main window has focus. Returns `shown`,
/// `focused` (skipped), or `suppressed` (self-test: printed, not shown).
#[tauri::command]
pub fn rex_notify(app: AppHandle, title: String, body: String) -> String {
    if autotest() {
        println!("AUTOTEST {}", json!({"notify": {"title": title, "body": body}, "suppressed": true}));
        return "suppressed".into();
    }
    let focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    if focused {
        return "focused".into();
    }
    match app.notification().builder().title(&title).body(&body).show() {
        Ok(()) => "shown".into(),
        Err(e) => format!("error: {e}"),
    }
}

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

    #[test]
    fn truncates_by_chars() {
        assert_eq!(truncate("ääää", 3), "ää…");
        assert_eq!(truncate("abc", 3), "abc");
    }
}
