//! When the process that draws the window crashes or hangs, the window would stay as a still
//! picture that takes no clicks: load the page again. Sessions live on the Rex servers, and the
//! page comes back as after a restart. Each case is noted in `crash.log` in the app's data folder.
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Manager;

/// At most this many reloads in `SPAN`: a page that crashes at once each time isn't loaded for ever.
const MOST: usize = 4;
const SPAN: Duration = Duration::from_secs(600);
/// Reports of a hang in a row (WebView2 sends one every few seconds while it lasts) before reloading.
const HANGS: u32 = 4;

#[derive(Default)]
struct Seen {
    reloads: Vec<Instant>,
    hangs: u32,
    last_hang: Option<Instant>,
}

impl Seen {
    /// Whether to reload now.
    fn exited(&mut self, now: Instant) -> bool {
        self.hangs = 0;
        self.reloads.retain(|t| now.duration_since(*t) < SPAN);
        let ok = self.reloads.len() < MOST;
        if ok {
            self.reloads.push(now);
        }
        ok
    }
    fn hung(&mut self, now: Instant) -> bool {
        if self.last_hang.is_none_or(|t| now.duration_since(t) > Duration::from_secs(30)) {
            self.hangs = 0;
        }
        self.last_hang = Some(now);
        self.hangs += 1;
        self.hangs >= HANGS && self.exited(now)
    }
}

fn note(app: &tauri::AppHandle, text: &str) {
    use std::io::Write;
    eprintln!("webview: {text}");
    if std::env::var_os("REX4W_AUTOTEST").is_some() {
        return;
    }
    let Ok(dir) = app.path().app_local_data_dir() else { return };
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("crash.log")) {
        let _ = writeln!(f, "{}Z {text}", crate::agents::at::iso(at));
    }
}

pub fn watch(w: &tauri::WebviewWindow) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
    let app = w.app_handle().clone();
    let seen = Mutex::new(Seen::default());
    let _ = w.with_webview(move |v| unsafe {
        let Ok(core) = v.controller().CoreWebView2() else { return };
        let mut token = 0;
        let _ = core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |core, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED;
                if let Some(a) = &args {
                    a.ProcessFailedKind(&mut kind)?;
                }
                let now = Instant::now();
                let (what, again) = {
                    let mut s = seen.lock().unwrap();
                    match kind {
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => ("the page's process ended", s.exited(now)),
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => ("the page doesn't answer", s.hung(now)),
                        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => ("the web view ended", s.exited(now)),
                        // Others (GPU, helpers) are started again by the web view itself.
                        _ => ("a helper process ended", false),
                    }
                };
                note(&app, &format!("{what} (kind {}){}", kind.0, if again { ": loading it again" } else { "" }));
                if !again {
                    return Ok(());
                }
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    // Nothing is left to load it in.
                    app.restart();
                }
                if let Some(c) = core {
                    c.Reload()?;
                }
                Ok(())
            })),
            &mut token,
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reloads() {
        let t = Instant::now();
        let s = |n| t + Duration::from_secs(n);
        let mut x = Seen::default();
        assert!((0..MOST as u64).all(|i| x.exited(s(i))));
        assert!(!x.exited(s(10)));
        assert!(x.exited(s(700)));
        // A hang only once it lasts; one that ended starts over.
        let mut x = Seen::default();
        assert_eq!([0, 5, 10, 60, 65, 70, 75].map(|n| x.hung(s(n))), [false, false, false, false, false, false, true]);
    }
}
