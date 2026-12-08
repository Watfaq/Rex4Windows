// App settings: one flat object with dotted keys, persisted as JSON in the app
// config dir (src-tauri/src/appwin.rs: app_settings_load/save) and applied live.
//
//   import { settings, setSetting, theme } from "$lib/settings.svelte";
//   if (settings["notifications.waiting"]) ...      // reactive read
//   setSetting("terminal.fontSize", 15);            // change + save
//   theme.resolved                                  // "light" | "dark" in effect
//
// Self-tests (REX4W_AUTOTEST) never write the file (the Rust side ignores saves).
import { invoke } from "@tauri-apps/api/core";

export type ThemePref = "system" | "light" | "dark";
export type CursorStyle = "block" | "bar" | "underline";

export type Settings = {
  "appearance.theme": ThemePref;
  /** "mica" falls back to solid where Windows can't do it. */
  "appearance.backdrop": "mica" | "solid";
  /** Font for Chinese/Japanese/Korean text, in the UI and as the terminal's fallback. */
  "appearance.cjkFont": string;
  "terminal.fontFamily": string;
  "terminal.fontSize": number;
  "terminal.lineHeight": number;
  "terminal.cursorStyle": CursorStyle;
  "terminal.cursorBlink": boolean;
  /** Use the colors the Rex server reports for a terminal instead of the app theme. */
  "terminal.serverColors": boolean;
  /** Closing a session's last tab ends the session (Rex keeps empty sessions otherwise). */
  "session.endWithLastTab": boolean;
  /** Copy the selection as soon as it's made (Windows Terminal: copyOnSelect). */
  "terminal.copyOnSelect": boolean;
  /** Right-click pastes (or copies a selection) instead of opening the menu. */
  "terminal.rightClickPaste": boolean;
  /** Ask before pasting text with several lines. */
  "terminal.warnMultilinePaste": boolean;
  /** Toast when a program starts waiting for input. */
  "notifications.waiting": boolean;
  /** Toast when a program exits with an error / a connection fails. */
  "notifications.failed": boolean;
  /** Reopen the last session on start. */
  "startup.restoreSession": boolean;
  /** Forward this PC's SSH agent (e.g. 1Password's) to sessions on ssh:// servers. */
  "agent.forward": boolean;
  /** ssh:// servers (ids) that keep their own agent instead. */
  "agent.forwardOff": string[];
  "state.lastSession": { server: string; session_id: string } | null;
  /** Sidebar: projects or one group per server; "" picks projects once there is one. */
  "sidebar.view": "" | "projects" | "servers";
  /** Folders "Open project…" looks for git repositories in (empty: ~/code, ~/src, ~/projects, ~/source/repos). */
  "projects.roots": string[];
  /** The app-wide key for "Open project…" (shortcuts.ts form). Ctrl+Shift+O, so terminal programs keep Ctrl+O. */
  "projects.openKey": string;
};

export const DEFAULT_TERMINAL_FONT = '"Cascadia Mono", "Cascadia Code"';

/** Fallbacks appended to the configured terminal font: box drawing, then CJK. */
export const TERMINAL_FONT_FALLBACK = 'Consolas, "Sarasa Mono SC", "Microsoft YaHei UI", "Microsoft YaHei", "MS Gothic", monospace';

/** CJK fonts offered in Settings; only installed ones are listed. */
export const CJK_FONTS = ["Microsoft YaHei UI", "Noto Sans SC", "Source Han Sans SC", "Sarasa Mono SC", "Sarasa Gothic SC", "HarmonyOS Sans SC", "MiSans", "LXGW WenKai", "DengXian"];
export const DEFAULT_CJK_FONT = "Microsoft YaHei UI";

export const defaults: Settings = {
  "appearance.theme": "system",
  "appearance.backdrop": "mica",
  "appearance.cjkFont": DEFAULT_CJK_FONT,
  "terminal.fontFamily": DEFAULT_TERMINAL_FONT,
  "terminal.fontSize": 14,
  "terminal.lineHeight": 1.15,
  "terminal.cursorStyle": "bar",
  "terminal.cursorBlink": true,
  "terminal.serverColors": false,
  "session.endWithLastTab": true,
  "terminal.copyOnSelect": false,
  "terminal.rightClickPaste": false,
  "terminal.warnMultilinePaste": false,
  "notifications.waiting": true,
  "notifications.failed": true,
  "startup.restoreSession": true,
  "agent.forward": true,
  "agent.forwardOff": [],
  "state.lastSession": null,
  "sidebar.view": "",
  "projects.roots": [],
  "projects.openKey": "Ctrl+Shift+O",
};

export const settings: Settings = $state({ ...defaults });

/** The theme in effect, and how the window is drawn. */
export const theme = $state({
  resolved: "dark" as "light" | "dark",
  backdrop: "solid" as "mica" | "solid",
  loaded: false,
});

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    invoke("app_settings_save", { settings: $state.snapshot(settings) }).catch((e) => console.warn("settings save", e));
  }, 300);
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  if (settings[key] === value) return;
  settings[key] = value;
  scheduleSave();
  if (key === "appearance.theme" || key === "appearance.backdrop") applyChrome();
  if (key === "appearance.cjkFont") resolve();
}

export function resetSettings() {
  for (const k of Object.keys(defaults) as (keyof Settings)[]) {
    if (k.startsWith("state.")) continue;
    (settings as any)[k] = (defaults as any)[k];
  }
  scheduleSave();
  applyChrome();
}

/** The full xterm fontFamily for the configured font. */
export function terminalFontFamily(f = settings["terminal.fontFamily"]) {
  const base = f.trim() || DEFAULT_TERMINAL_FONT;
  const cjk = settings["appearance.cjkFont"]?.trim();
  return `${base}, Consolas, ${cjk ? `"${cjk.replace(/"/g, "")}", ` : ""}${TERMINAL_FONT_FALLBACK.replace(/^Consolas, /, "")}`;
}

const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
/** Windows' own app theme, read by the Rust side. The webview's
 * prefers-color-scheme isn't trusted: WebView2 shares it with every other
 * process using the same profile, so another one can flip it under us. */
let osTheme: "light" | "dark" | null = null;
async function readOsTheme() {
  try {
    osTheme = await invoke<"light" | "dark">("app_system_theme");
  } catch {
    osTheme = null;
  }
}

function resolve() {
  const pref = settings["appearance.theme"];
  theme.resolved = pref === "system" ? (osTheme ?? (media?.matches ? "dark" : "light")) : pref;
  const root = document.documentElement;
  root.dataset.theme = theme.resolved;
  root.dataset.backdrop = theme.backdrop;
  const cjk = settings["appearance.cjkFont"]?.trim().replace(/"/g, "");
  root.style.setProperty("--font-cjk", cjk ? `"${cjk}"` : `"${DEFAULT_CJK_FONT}"`);
}

type Chrome = { backdrop: "mica" | "solid"; accent: string[] | null };

async function applyChrome() {
  resolve();
  try {
    const c = await invoke<Chrome>("app_set_chrome", {
      theme: settings["appearance.theme"],
      backdrop: settings["appearance.backdrop"],
    });
    theme.backdrop = c.backdrop;
    const root = document.documentElement;
    if (c.accent?.length === 7) {
      const names = ["light3", "light2", "light1", "base", "dark1", "dark2", "dark3"];
      c.accent.forEach((hex, i) => root.style.setProperty(`--sys-accent-${names[i]}`, hex));
    }
  } catch (e) {
    console.warn("chrome", e);
  }
  // set_theme(None) makes the webview follow the system again; read it after.
  resolve();
}

let ready: Promise<void> | null = null;

/** Load the settings file and apply theme/backdrop (once; later calls wait for the first). */
export function initSettings() {
  return (ready ??= load());
}

/** Resolves once the saved settings are in. */
export const settingsReady = initSettings;

async function load() {
  try {
    const saved = await invoke<Partial<Settings>>("app_settings_load");
    for (const k of Object.keys(defaults) as (keyof Settings)[]) {
      const v = (saved as any)?.[k];
      if (v !== undefined && v !== null && typeof v === typeof defaults[k]) (settings as any)[k] = v;
      else if (k === "state.lastSession" && v && typeof v === "object") settings[k] = v as any;
    }
  } catch (e) {
    console.warn("settings load", e);
  }
  await readOsTheme();
  // A change of the webview's scheme may be Windows switching, or another
  // process sharing the profile: ask Windows which. Also poll now and then,
  // since a Windows switch doesn't always reach the webview.
  media?.addEventListener("change", () => readOsTheme().then(resolve));
  setInterval(() => {
    const before = osTheme;
    readOsTheme().then(() => before !== osTheme && resolve());
  }, 5000);
  await applyChrome();
  theme.loaded = true;
}

/** Remember the open session for the next start. */
export function rememberSession(current: { server: string; session_id: string } | null) {
  const prev = settings["state.lastSession"];
  if (prev?.server === current?.server && prev?.session_id === current?.session_id) return;
  settings["state.lastSession"] = current ? { server: current.server, session_id: current.session_id } : null;
  scheduleSave();
}

/** Shared UI state other components may toggle. */
export const ui = $state({ settingsOpen: false });

export function openSettings() {
  ui.settingsOpen = true;
}

// Pick light/dark right away (before the file loads) to avoid a flash.
if (typeof document !== "undefined") resolve();
