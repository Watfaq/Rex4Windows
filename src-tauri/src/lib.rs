pub mod agent;
pub mod appwin;
pub mod childjob;
pub mod agents;
mod webcrash;
pub mod clip;
pub mod discovery;
pub mod git;
pub mod worktree;
pub mod files;
pub mod local;
pub mod migrate;
pub mod projects;
pub mod rex;
pub mod server;
pub mod tray;
pub mod tools;
pub mod usage;
pub mod workspace;

use rex::transport::Endpoint;
use serde_json::{Value, json};
use server::{Input, Server, ServerInfo};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};
use discovery::{Address, SavedServer, WslDistro};
use tauri::{AppHandle, Emitter, Manager, State};

pub use server::initial_screen_args;

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[derive(Default)]
pub struct AppState {
    servers: Mutex<HashMap<String, Arc<Server>>>,
    /// Display order.
    order: Mutex<Vec<String>>,
    wsl: Mutex<Vec<WslDistro>>,
    saved_path: Mutex<Option<std::path::PathBuf>>,
}

impl AppState {
    fn server(&self, id: &str) -> CmdResult<Arc<Server>> {
        self.servers.lock().unwrap().get(id).cloned().ok_or_else(|| format!("unknown server {id}"))
    }

    fn add(&self, s: Arc<Server>) {
        let mut order = self.order.lock().unwrap();
        if !order.contains(&s.id) {
            order.push(s.id.clone());
        }
        if let Some(old) = self.servers.lock().unwrap().insert(s.id.clone(), s) {
            old.shutdown();
        }
    }

    fn remove(&self, id: &str) {
        self.order.lock().unwrap().retain(|x| x != id);
        if let Some(old) = self.servers.lock().unwrap().remove(id) {
            old.shutdown();
        }
    }

    fn saved(&self) -> Vec<SavedServer> {
        self.saved_path.lock().unwrap().as_deref().map(discovery::load_saved).unwrap_or_default()
    }
}

/// A server reached by an address string, as `rex -S` takes it.
fn server_for_address(app: &AppHandle, id: &str, label: &str, kind: &str, address: &str) -> anyhow::Result<Arc<Server>> {
    Ok(match discovery::parse_address(address)? {
        Address::Ssh(dest) => {
            Server::new(app.clone(), id, label, "ssh", address, Endpoint::local()).with_prepare(discovery::ssh_prepare(dest))
        }
        Address::Http(candidates) => Server::new(app.clone(), id, label, kind, address, candidates[0].clone())
            .with_prepare(discovery::probe_candidates(candidates)),
    })
}

fn servers_changed(app: &AppHandle) {
    let _ = app.emit("rex-servers-changed", ());
}

/// Find WSL distros running Rex, and the hosts the local server knows.
async fn discover(app: AppHandle) {
    let state = app.state::<AppState>();
    let distros = discovery::wsl_distros().await;
    for d in &distros {
        if d.rex_installed {
            let s = Server::new(app.clone(), format!("wsl:{}", d.name), format!("WSL: {}", d.name), "wsl", "wsl.exe", Endpoint::local())
                .with_prepare(discovery::wsl_prepare(d.name.clone()));
            state.add(s);
        }
    }
    *state.wsl.lock().unwrap() = distros;
    servers_changed(&app);

    if let Ok(local) = state.server("local") {
        if let Ok(r) = local.call("hosts.list", Value::Null).await {
            for h in r["hosts"].as_array().into_iter().flatten() {
                let label = h["label"].as_str().unwrap_or("host");
                let id = format!("host:{label}");
                let addr = h["endpoints"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .find(|e| discovery::parse_address(e).is_ok());
                if let Some(addr) = addr {
                    if let Ok(s) = server_for_address(&app, &id, label, "remote", addr) {
                        state.add(s);
                    }
                }
            }
            servers_changed(&app);
        }
    }
}

#[tauri::command]
fn rex_wsl_distros(state: State<'_, AppState>) -> Vec<WslDistro> {
    state.wsl.lock().unwrap().clone()
}

/// Add a server by address (`ssh://user@host`, `http://host:port`,
/// `https://host`, or a bare host name) and remember it.
#[tauri::command]
fn rex_add_server(app: AppHandle, state: State<'_, AppState>, label: String, address: String) -> CmdResult<ServerInfo> {
    let label = if label.trim().is_empty() { address.trim().to_string() } else { label.trim().to_string() };
    let id = format!("saved:{label}");
    let s = server_for_address(&app, &id, &label, "remote", address.trim()).map_err(err)?;
    let info = s.info();
    state.add(s);
    let mut saved = state.saved();
    saved.retain(|x| x.label != label);
    saved.push(SavedServer { label, address: address.trim().to_string() });
    if let Some(p) = state.saved_path.lock().unwrap().as_deref() {
        discovery::save(p, &saved).map_err(err)?;
    }
    servers_changed(&app);
    Ok(info)
}

#[tauri::command]
fn rex_remove_server(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<()> {
    if id == "local" {
        return Err("the local server can't be removed".into());
    }
    state.remove(&id);
    if let Some(label) = id.strip_prefix("saved:") {
        let mut saved = state.saved();
        saved.retain(|x| x.label != label);
        if let Some(p) = state.saved_path.lock().unwrap().as_deref() {
            discovery::save(p, &saved).map_err(err)?;
        }
    }
    servers_changed(&app);
    Ok(())
}

#[tauri::command]
fn rex_servers(state: State<'_, AppState>) -> Vec<ServerInfo> {
    let servers = state.servers.lock().unwrap();
    state.order.lock().unwrap().iter().filter_map(|id| servers.get(id)).map(|s| s.info()).collect()
}

/// Connect (if needed). Returns `{client_id, server: <server.version>}`.
#[tauri::command]
async fn rex_connect(state: State<'_, AppState>, server: String) -> CmdResult<Value> {
    let s = state.server(&server)?;
    let c = s.control().await.map_err(err)?;
    let version = c.call("server.version", Value::Null).await.map_err(err)?;
    Ok(json!({"client_id": c.client_id(), "server": version}))
}

#[tauri::command]
async fn rex_call(state: State<'_, AppState>, server: String, method: String, payload: Value) -> CmdResult<Value> {
    let s = state.server(&server)?;
    let mut payload = payload;
    if s.kind == "local" {
        let env = agent::agent_local_env();
        if !env.is_empty() {
            // WSL terminals get the distro's agent socket instead.
            let mut distros = Vec::new();
            wsl_distros_in(&payload, &mut distros);
            let mut wsl = std::collections::HashMap::new();
            for d in distros {
                if let Some(p) = agent::wsl_bridge(&d).await {
                    wsl.insert(d, p);
                }
            }
            add_terminal_env(&mut payload, &|opts| match agent::wsl_distro(opts) {
                Some(d) => wsl.get(&d).map(|p| wsl_env(p)).unwrap_or_default(),
                None => env.clone(),
            });
        }
    }
    s.call(&method, payload).await.map_err(err)
}

/// Give every terminal block in a payload (`{"flavor": <shell>, "options": …}`
/// anywhere in it, as in session.create, new_window, new_split, new_block)
/// the environment variables `env_for` picks for its options, unless it sets
/// them itself (WSLENV is added to).
fn add_terminal_env(v: &mut Value, env_for: &dyn Fn(&serde_json::Map<String, Value>) -> std::collections::HashMap<String, String>) {
    match v {
        Value::Object(m) => {
            if m.get("flavor").and_then(Value::as_str) == Some("com.superlogical.terminal.shell") {
                let opts = m.entry("options").or_insert_with(|| serde_json::json!({}));
                if let Some(o) = opts.as_object_mut() {
                    let env = env_for(o);
                    if !env.is_empty() {
                        let e = o.entry("env").or_insert_with(|| serde_json::json!({}));
                        if let Some(e) = e.as_object_mut() {
                            for (k, val) in &env {
                                match e.get_mut(k) {
                                    Some(Value::String(cur)) if k == "WSLENV" => {
                                        for part in val.split(':') {
                                            if !cur.split(':').any(|c| c.split('/').next() == Some(part)) {
                                                if !cur.is_empty() {
                                                    cur.push(':');
                                                }
                                                cur.push_str(part);
                                            }
                                        }
                                    }
                                    Some(_) => {}
                                    None => {
                                        e.insert(k.clone(), Value::String(val.clone()));
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for x in m.values_mut() {
                add_terminal_env(x, env_for);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| add_terminal_env(x, env_for)),
        _ => {}
    }
}

/// The distros of the WSL terminals in a payload.
fn wsl_distros_in(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            if m.get("flavor").and_then(Value::as_str) == Some("com.superlogical.terminal.shell") {
                if let Some(d) = m.get("options").and_then(Value::as_object).and_then(agent::wsl_distro) {
                    if !out.contains(&d) {
                        out.push(d);
                    }
                }
            }
            m.values().for_each(|x| wsl_distros_in(x, out));
        }
        Value::Array(a) => a.iter().for_each(|x| wsl_distros_in(x, out)),
        _ => {}
    }
}

/// A WSL terminal's agent environment: the distro's socket, passed in through
/// WSLENV, and the Linux ssh for git (ssh.exe can't reach an agent from there).
fn wsl_env(sock: &str) -> std::collections::HashMap<String, String> {
    [("SSH_AUTH_SOCK", sock), ("GIT_SSH_COMMAND", "ssh"), ("WSLENV", "SSH_AUTH_SOCK:GIT_SSH_COMMAND")].into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}
/// Attach to a session; returns `{client_id, view}`.
#[tauri::command]
async fn rex_attach(state: State<'_, AppState>, server: String, session_id: String) -> CmdResult<Value> {
    state.server(&server)?.attach(&session_id).await.map_err(err)
}

#[tauri::command]
async fn rex_detach(state: State<'_, AppState>, server: String, session_id: String) -> CmdResult<()> {
    state.server(&server)?.detach(&session_id).await;
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn rex_open_terminal(
    state: State<'_, AppState>,
    server: String,
    session_id: String,
    block_id: String,
    take_ownership: bool,
    cols: Option<u32>,
    rows: Option<u32>,
    on_output: Channel<InvokeResponseBody>,
    on_meta: Channel<Value>,
) -> CmdResult<()> {
    let size = cols.zip(rows);
    state
        .server(&server)?
        .open_terminal(session_id, block_id, take_ownership, size, on_output, on_meta)
        .await
        .map_err(err)
}

#[tauri::command]
fn rex_close_terminal(state: State<'_, AppState>, server: String, session_id: String, block_id: String) -> CmdResult<()> {
    state.server(&server)?.close_terminal(&session_id, &block_id);
    Ok(())
}

/// Input items in order: `{"key": {...}}`, `{"paste": "..."}` or `{"write": "..."}`.
/// The webview sends one call at a time, so order survives IPC.
#[tauri::command]
fn rex_input(
    state: State<'_, AppState>,
    server: String,
    session_id: String,
    block_id: String,
    items: Vec<Value>,
) -> CmdResult<()> {
    let s = state.server(&server)?;
    for item in items {
        let input = if let Some(k) = item.get("key") {
            Input::Key(k.clone())
        } else if let Some(p) = item.get("paste").and_then(Value::as_str) {
            Input::Paste(p.to_string())
        } else if let Some(w) = item.get("write").and_then(Value::as_str) {
            Input::Raw(w.to_string())
        } else {
            continue;
        };
        s.send_input(&session_id, &block_id, input).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
async fn rex_resize(
    state: State<'_, AppState>,
    server: String,
    session_id: String,
    block_id: String,
    cols: u32,
    rows: u32,
) -> CmdResult<()> {
    let args = json!({"columns": cols.max(1), "rows": rows.max(1)});
    state
        .server(&server)?
        .control()
        .await
        .map_err(err)?
        .block_call("com.superlogical.terminal.resize", &session_id, &block_id, args)
        .await
        .map(|_| ())
        .map_err(err)
}

/// Testing aid: drop a server's connections as a network failure would.
#[tauri::command]
async fn rex_debug_sever(state: State<'_, AppState>, server: String, forget: bool) -> CmdResult<()> {
    state.server(&server)?.sever(forget);
    Ok(())
}

/// Dev aid: with `REX4W_AUTOTEST=<name>` the UI runs a scripted check on
/// start and reports with `rex_autotest_report`.
#[tauri::command]
fn rex_autotest() -> Option<String> {
    std::env::var("REX4W_AUTOTEST").ok().filter(|v| !v.is_empty() && v != "0")
}

#[tauri::command]
fn rex_autotest_report(report: Value) {
    println!("AUTOTEST {report}");
}

/// Where saved servers live. Self-tests never read or write the user's real
/// list: they use `REX4W_SERVERS_FILE` if set, else a per-process temp file.
fn saved_servers_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    if std::env::var_os("REX4W_AUTOTEST").is_some() {
        if let Some(p) = std::env::var_os("REX4W_SERVERS_FILE").filter(|p| !p.is_empty()) {
            return Some(p.into());
        }
        let dir = std::env::temp_dir().join("rex4w-autotest-servers");
        return Some(dir.join(format!("{}.json", std::process::id())));
    }
    app.path().app_config_dir().ok().map(|d| d.join("servers.json"))
}

fn register_servers(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.add(Server::new(app.clone(), "local", "This PC", "local", "named pipe", Endpoint::local()));
    *state.saved_path.lock().unwrap() = saved_servers_path(app);
    for sv in state.saved() {
        if let Ok(s) = server_for_address(app, &format!("saved:{}", sv.label), &sv.label, "remote", &sv.address) {
            state.add(s);
        }
    }
    tauri::async_runtime::spawn(discover(app.clone()));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Show a self-test's window without ever making it the foreground window: `show()` activates
/// it, which took keyboard focus from the user's own Rex window while a hidden test started.
/// Windows is shutting down or restarting: start no more ssh or wsl.exe (they fail with
/// 0xc0000142 once the desktop is going away, and each failure is an error popup).
pub fn shutting_down() -> bool {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SHUTTINGDOWN};
        return GetSystemMetrics(SM_SHUTTINGDOWN) != 0;
    }
    #[allow(unreachable_code)]
    false
}

fn show_without_activating(w: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GWL_EXSTYLE, GetWindowLongPtrW, SW_SHOWNOACTIVATE, SetWindowLongPtrW, ShowWindow, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW};
        let hwnd = h.0 as _;
        // SAFETY: the window's own handle, on the thread that made it (setup).
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | WS_EX_NOACTIVATE as isize | WS_EX_TOOLWINDOW as isize);
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        return;
    }
    let _ = w.show();
}

pub fn run() {
    // Self-tests get their own WebView2 profile. A shared one shares state such
    // as the preferred color scheme with the user's open window.
    if let Some(name) = std::env::var_os("REX4W_AUTOTEST") {
        let tag: String = name.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        // REX4W_AUTOTEST_PROFILE: a copy of a real profile, to see a start with saved state (x-boot).
        let dir = std::env::var_os("REX4W_AUTOTEST_PROFILE")
            .filter(|p| !p.is_empty())
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::env::temp_dir().join("rex4w-autotest-webview").join(format!("{tag}-{}", std::process::id())));
        // SAFETY: before any thread is started.
        unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &dir) };
    }
    let context = tauri::generate_context!();
    // Settings from builds with the old identifier carry over (not in self-tests).
    migrate::run(&context.config().identifier);
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .manage(tray::TrayState::default())
        .manage(tools::ToolsState::default())
        .setup(|app| {
            register_servers(app.handle());
            agent::start_local();
            agent::watch_wsl();
            tray::setup(app.handle())?;
            tray::register_app_id(app.handle());
            appwin::setup(app.handle());
            // A heartbeat for timers that must keep their pace while the window is minimized or
            // hidden (AutoFix): the webview slows its own timers to once a minute then.
            let beat = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(10));
                let _ = tauri::Emitter::emit(&beat, "rex-heartbeat", ());
            });
            // The window starts hidden. Self-tests keep it off-screen, out of the taskbar
            // and unable to take focus, so they never disturb the desktop.
            if let Some(w) = app.get_webview_window("main") {
                webcrash::watch(&w);
                if std::env::var_os("REX4W_AUTOTEST").is_some() {
                    let _ = w.set_focusable(false);
                    let _ = w.set_skip_taskbar(true);
                    let _ = w.set_position(tauri::PhysicalPosition::new(-32000, -32000));
                    show_without_activating(&w);
                } else {
                    // Created unfocused ("focus": false, so a self-test's window never is); the
                    // user's own window takes focus as it appears.
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            rex_servers,
            rex_wsl_distros,
            rex_add_server,
            rex_remove_server,
            rex_connect,
            rex_call,
            rex_attach,
            rex_detach,
            rex_open_terminal,
            rex_close_terminal,
            rex_input,
            rex_resize,
            rex_debug_sever,
            rex_autotest,
            rex_autotest_report,
            tray::rex_tray_update,
            tray::rex_notify,
            tray::rex_notify_click,
            local::rex_config_check,
            local::rex_resume_rule_add,
            local::rex_resume_rule_remove,
            local::rex_write_text_file,
            local::rex_default_dirs,
            appwin::app_settings_load,
            appwin::app_settings_save,
            appwin::app_set_chrome,
            appwin::app_system_theme,
            tools::rex_cli,
            tools::rex_cli_target,
            tools::rex_forward_spawn,
            tools::rex_forward_procs,
            tools::rex_forward_kill,
            tools::rex_copy,
            tools::rex_server_start,
            tools::rex_powershell,
            workspace::rex_templates_load,
            workspace::rex_templates_save,
            workspace::rex_download_dir,
            workspace::rex_open_url,
            projects::rex_projects_load,
            projects::rex_projects_save,
            projects::rex_projects_scan,
            projects::rex_projects_default_roots,
            projects::rex_projects_list_dir,
            projects::rex_projects_reveal,
            projects::rex_projects_resolve,
            git::rex_git_status,
            worktree::rex_worktree_info,
            worktree::rex_worktree_add,
            worktree::rex_worktree_quick,
            worktree::rex_worktree_state,
            worktree::rex_worktree_remove,
            git::rex_git_diff,
            git::rex_pr_info,
            git::rex_gh_login,
            agents::prs::rex_agent_prs,
            agents::at::rex_agent_at,
            agents::at::rex_user_idle,
            git::rex_pr_detail,
            git::rex_pr_diff,
            git::rex_pr_act,
            git::rex_pr_threads,
            git::rex_pr_review,
            git::rex_pr_check_log,
            files::rex_file_read,
            files::rex_file_write,
            files::rex_file_fetch,
            files::rex_open_local,
            usage::usage_resources,
            usage::usage_claude,
            usage::usage_wsl,
            usage::statusline::usage_statusline,
            usage::statusline::usage_statusline_set,
            usage::usage_claude_account,
            usage::usage_codex,
            agent::agent_local_env,
            agent::agent_forward,
            agent::agent_forward_stop,
            agent::agent_forward_reap,
            agent::agent_status,
            clip::clipboard_read,
            clip::clipboard_write,
            clip::clipboard_paste,
            clip::clipboard_test_image,
            clip::clipboard_stage_upload,
            usage::usage_forget,
            usage::usage_prices,
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|app, ev| {
            if let tauri::RunEvent::Exit = ev {
                for s in app.state::<AppState>().servers.lock().unwrap().values() {
                    s.shutdown();
                }
                app.state::<tools::ToolsState>().shutdown();
            }
        });
}

#[cfg(test)]
mod env_tests {
    use std::collections::HashMap;

    #[test]
    fn terminal_env() {
        let mut v = serde_json::json!({"layout": {"split": {"before": {"block": {"flavor": "com.superlogical.terminal.shell"}}, "after": {"block": {"flavor": "com.superlogical.terminal.shell", "options": {"env": {"SSH_AUTH_SOCK": "mine"}, "cwd": "C:/x"}}}}}});
        let env: HashMap<String, String> = [("SSH_AUTH_SOCK".to_string(), "p".to_string())].into_iter().collect();
        super::add_terminal_env(&mut v, &|_| env.clone());
        assert_eq!(v["layout"]["split"]["before"]["block"]["options"]["env"]["SSH_AUTH_SOCK"], "p");
        assert_eq!(v["layout"]["split"]["after"]["block"]["options"]["env"]["SSH_AUTH_SOCK"], "mine");
    }

    #[test]
    fn wsl_terminal_env() {
        let mut v = serde_json::json!({"a": {"flavor": "com.superlogical.terminal.shell", "options": {"command": ["wsl.exe", "-d", "Debian", "--cd", "~"], "env": {"WSLENV": "FOO/p"}}},
            "b": {"flavor": "com.superlogical.terminal.shell", "options": {"command": ["C:\\Windows\\System32\\wsl.exe"]}},
            "c": {"flavor": "com.superlogical.terminal.shell", "options": {"command": ["pwsh.exe"]}}});
        let mut ds = Vec::new();
        super::wsl_distros_in(&v, &mut ds);
        ds.sort();
        assert_eq!(ds, vec!["".to_string(), "Debian".to_string()]);
        let win: HashMap<String, String> = [("SSH_AUTH_SOCK".to_string(), "pipe".to_string())].into_iter().collect();
        super::add_terminal_env(&mut v, &|o| match crate::agent::wsl_distro(o) {
            Some(d) => super::wsl_env(&format!("/home/u/{d}.sock")),
            None => win.clone(),
        });
        assert_eq!(v["a"]["options"]["env"]["SSH_AUTH_SOCK"], "/home/u/Debian.sock");
        assert_eq!(v["a"]["options"]["env"]["WSLENV"], "FOO/p:SSH_AUTH_SOCK:GIT_SSH_COMMAND");
        assert_eq!(v["a"]["options"]["env"]["GIT_SSH_COMMAND"], "ssh");
        assert_eq!(v["b"]["options"]["env"]["SSH_AUTH_SOCK"], "/home/u/.sock");
        assert_eq!(v["c"]["options"]["env"]["SSH_AUTH_SOCK"], "pipe");
        assert!(v["c"]["options"]["env"].get("WSLENV").is_none());
    }
}