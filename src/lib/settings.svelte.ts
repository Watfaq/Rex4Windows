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
  /** After a restart lost a server's tabs, restore them without asking (off: a notice offers it). */
  /** After a restart: bring lost tabs back at once (auto), offer it (ask), or nothing (off). */
  "session.restore": "auto" | "ask" | "off";
  /** Copy the selection as soon as it's made (Windows Terminal: copyOnSelect). */
  "terminal.copyOnSelect": boolean;
  /** Right-click pastes (or copies a selection) instead of opening the menu. */
  /** Right-click copies a selection or pastes at once (Shift+right-click: the menu). Off: right-click opens the menu, Paste first. */
  "terminal.rightClickPastes": boolean;
  /** Ask before pasting text with several lines. */
  "terminal.warnMultilinePaste": boolean;
  /** Tabs and panes not renamed by hand take the title the program in front set (Claude Code's task summary). */
  "titles.fromProgram": boolean;
  /** Sessions with the name the server gave them show their first agent's title instead (display only). */
  "titles.sessionFromAgent": boolean;
  /** Holding Ctrl, Alt or Ctrl+Shift shows the keys that go with them, after hints.delay ms. */
  "hints.show": boolean;
  /** Buttons for keys (Send, Esc, arrows, 1/2/3, Ctrl+C) under the panes. */
  "keybar.show": boolean;
  "hints.delay": number;
  /** Widths dragged by hand: the left sidebar and the panel on the right (files, changes, ports). */
  "layout.sidebarWidth": number;
  "layout.panelWidth": number;
  /** The right panel as it was left: its tab, or "" if closed (open on files at first). */
  "layout.panel": "" | "files" | "drawer" | "ports" | "prs" | "changes";
  /** PRs hidden from a tab's PRs list, by tab (server|session|window). */
  "prs.hidden": Record<string, string[]>;
  /** "+" on a project makes the new session in a git worktree of its own. */
  "projects.worktree": boolean;
  /** Done once: the right panel moved to PRs when PRs became its first page. */
  "layout.panelPrsFirst": boolean;
  /** Toast when a program starts waiting for input. */
  "notifications.waiting": boolean;
  /** Toast when a program exits with an error / a connection fails. */
  "notifications.failed": boolean;
  /** Toast when an agent (a program that names itself, like Claude Code) finishes its work. */
  "notifications.done": boolean;
  /** Minutes an agent may say "working" while its screen doesn't change before it is marked as maybe stuck (0: never). */
  "agents.stuckMinutes": number;
  /** AutoFix on by itself for the user's own open PRs whose Claude Code pane is clear (the one that
   * created it or is on its branch); others ask in the PR view. Each PR can still be turned off. */
  "autofix.auto": boolean;
  /** The + on a project: what was picked last ("worktree" | "main", "terminal" | "claude" | "codex"). */
  "projects.newKind": string;
  /** The new-tab menu: what was picked last ("here" | "worktree", "terminal" | "claude" | "codex"). */
  "tabs.newKind": string;
  /** Reopen the last session on start. */
  "startup.restoreSession": boolean;
  /** Forward this PC's SSH agent (e.g. 1Password's) to sessions on ssh:// servers. */
  "agent.forward": boolean;
  /** ssh:// servers (ids) that keep their own agent instead. */
  "agent.forwardOff": string[];
  "state.lastSession": { server: string; session_id: string } | null;
  /** Sidebar: projects or one group per server; "" picks projects once there is one. */
  "sidebar.view": "" | "projects" | "servers";
  /** Projects in the order set by hand (drag), or most recently opened first. */
  "projects.sort": "manual" | "recent";
  /** Project and session rows opened in the sidebar ("project:<id>", "session:<server>|<id>"). */
  "projects.expanded": string[];
  /** Folders "Open project…" looks for git repositories in (empty: ~/code, ~/src, ~/projects, ~/source/repos). */
  "projects.roots": string[];
  /** The app-wide key for "Open project…" (shortcuts.ts form). Ctrl+Shift+O, so terminal programs keep Ctrl+O. */
  "projects.openKey": string;
  /** App-wide keys (shortcuts.ts form) for the agent inbox, searching every terminal and jumping by name. */
  "keys.inbox": string;
  "keys.searchAll": string;
  "keys.jump": string;
  /** Next and previous tab, in the order they are shown (wrapping around). */
  "keys.nextTab": string;
  "keys.prevTab": string;
  /** Tab keys, Windows Terminal style (Ctrl+Shift, so plain Ctrl+T/W still reach the terminal).
   * New tab isn't Ctrl+Shift+T: that reopens what was closed. */
  "keys.newTab": string;
  "keys.closeTab": string;
  "keys.duplicateTab": string;
  "keys.renameTab": string;
  "keys.moveTabLeft": string;
  "keys.moveTabRight": string;
  /** Park the focused pane in the drawer (a one-pane tab: the tab). */
  "keys.park": string;
  /** Ctrl+Tab: "order" steps through the tabs as shown; "recent" opens the recent-places switcher. */
  "tabs.ctrlTab": "order" | "recent";
  "tabs.groupAgent": boolean;
  /** Daily check for a newer Rex than the connected servers run (a notice and the server panel). */
  "updates.rex": boolean;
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
  "session.restore": "auto",
  "terminal.copyOnSelect": false,
  "terminal.rightClickPastes": false,
  "terminal.warnMultilinePaste": false,
  "titles.fromProgram": true,
  "titles.sessionFromAgent": false,
  "hints.show": true,
  "keybar.show": false,
  "hints.delay": 600,
  "layout.sidebarWidth": 240,
  "layout.panelWidth": 280,
  "layout.panel": "prs",
  "prs.hidden": {},
  "projects.worktree": true,
  "layout.panelPrsFirst": false,
  "notifications.waiting": true,
  "notifications.failed": true,
  "notifications.done": true,
  "agents.stuckMinutes": 10,
  "autofix.auto": true,
  "projects.newKind": "worktree:terminal",
  "tabs.newKind": "here:terminal",
  "startup.restoreSession": true,
  "agent.forward": true,
  "agent.forwardOff": [],
  "state.lastSession": null,
  "sidebar.view": "",
  "projects.sort": "manual",
  "projects.expanded": [],
  "projects.roots": [],
  "projects.openKey": "Ctrl+Shift+O",
  "keys.inbox": "Ctrl+Shift+A",
  "keys.searchAll": "Ctrl+Shift+G",
  "keys.jump": "Ctrl+Shift+J",
  "keys.nextTab": "Ctrl+Tab",
  "keys.prevTab": "Ctrl+Shift+Tab",
  "keys.newTab": "Ctrl+Shift+N",
  "keys.closeTab": "Ctrl+Shift+W",
  "keys.duplicateTab": "Ctrl+Shift+D",
  "keys.renameTab": "Ctrl+Shift+R",
  "keys.moveTabLeft": "Ctrl+Shift+PageUp",
  "keys.moveTabRight": "Ctrl+Shift+PageDown",
  "keys.park": "Ctrl+Shift+K",
  "tabs.ctrlTab": "order",
  "tabs.groupAgent": true,
  "updates.rex": true,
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
/** `section`: the heading to scroll to when it opens (its `data-section`). */
export const ui = $state<{ settingsOpen: boolean; section: string }>({ settingsOpen: false, section: "" });

export function openSettings(section?: unknown) {
  ui.section = typeof section === "string" ? section : "";
  ui.settingsOpen = true;
}

// Pick light/dark right away (before the file loads) to avoid a flash.
if (typeof document !== "undefined") resolve();
