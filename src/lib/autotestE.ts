// Self-tests for the agent dashboard, smart titles, attached clients and theme
// sync: REX4W_AUTOTEST=e-titles | e-dash | e-clients | e-size | e-theme | e-all.
// Run against a throwaway server (REX_PIPE). e-clients (and e-all) need the
// second-client helper running: `cargo run --example second_client --
// rex4w-test-e-clients` (it waits for the session). Sessions are labeled
// rex4w-test-e-* and destroyed at the end.
import { CLAUDE_FAKE } from "./autotestFake";
import { promptBox } from "./agentPrompt";
import { announce } from "./announce.svelte";
import { tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { rex, SHELL, type View, type Win } from "./rex";
import { status as progs } from "./status.svelte";
import { procs, isRootProc, shortCwd, progName, pwdPath } from "./procinfo.svelte";
import { clients } from "./clients.svelte";
import { settings, setSetting, theme } from "./settings.svelte";
import type TerminalPane from "./TerminalPane.svelte";
import { blockKind, isWslPane, wsl } from "./progKinds.svelte";
import { leaves } from "./rex";
import { copies } from "./termclip";
import { restore, resumeDir, panesOf, missingWindows, agentOfPane, conversations, toLayout, type SNode } from "./restore.svelte";
import { prs } from "./pr.svelte";
import { AGENTS } from "./agents";
import { tabOrigin } from "./tabOrigin.svelte";
import { toasts, dismiss, notify } from "./notify.svelte";
import { rexUpdates, parseManifest, cmpVersion, upgradeHow } from "./rexUpdates.svelte";
import { stuck, normalizeScreen } from "./stuck.svelte";
import { claude } from "./usage/claude.svelte";

export type CtxE = {
  server: string;
  newSession: (server: string, label: string | null) => Promise<void>;
  openSession: (server: string, s: { session_id: string; label: string }) => Promise<void>;
  refreshSessions: (server: string) => Promise<void>;
  current: () => { server: string; session_id: string } | null;
  view: () => View | null;
  activeWindow: () => Win | null;
  clientId: () => string;
  panes: () => Record<string, TerminalPane>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  sleep: (ms: number) => Promise<unknown>;
  openDash: () => void;
  dashOpen: () => boolean;
  split?: (direction: "horizontal" | "vertical", options?: Record<string, unknown>) => Promise<unknown>;
  wslShell?: (distro: string) => Record<string, unknown>;
  distros?: () => string[];
  servers?: () => { id: string; label?: string; status?: string }[];
  openPanel?: (server: string | null, tab?: string) => unknown;
  panelServer?: () => string | null;
};

type Out = Record<string, unknown>;

async function until(f: () => boolean, ms = 10000) {
  for (let t = 0; t < ms; t += 100) {
    if (f()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

const tabText = () => document.querySelector(".tab.active .tab-label .sl")?.textContent?.trim() ?? "";
const write = (c: CtxE, block: string, data: string) =>
  rex.call(c.server, "com.superlogical.terminal.write", { session_id: c.current()!.session_id, block_id: block, args: { data } });

async function destroy(c: CtxE, sid: string | undefined) {
  if (sid) await rex.call(c.server, "session.destroy", { session_id: sid }).catch(() => {});
}

async function titles(c: CtxE, out: Out) {
  const r: Out = {};
  out.titles = r;
  await c.newSession(c.server, "rex4w-test-e-titles");
  const sid = c.current()?.session_id;
  try {
    const block = c.activeWindow()!.focused_block_id!;
    r.ok0 = await until(() => /^pwsh — /.test(tabText()), 15000);
    r.initial = tabText();
    r.paneHeader = document.querySelector(".panes .ph")?.textContent?.trim();
    await c.sleep(1500);
    // The process moves (process_changed) ...
    await write(c, block, "[Environment]::CurrentDirectory = 'C:\\Windows'\r");
    r.ok1 = await until(() => tabText() === "pwsh — C:\\Windows", 10000);
    r.afterCd = tabText();
    // ... or the shell reports a directory itself (OSC 9;9 → pwd_changed).
    await write(c, block, 'Write-Host -NoNewline "$([char]27)]9;9;C:\\Users$([char]7)"\r');
    r.ok1b = await until(() => tabText() === "pwsh — C:\\Users", 10000);
    r.afterOsc = tabText();
    await write(c, block, "ping -n 6 127.0.0.1\r");
    r.ok2 = await until(() => /^ping — /i.test(tabText()), 10000);
    r.whileRunning = tabText();
    r.ok3 = await until(() => /^pwsh — /.test(tabText()), 15000);
    r.afterExit = tabText();
    // A label the user set wins.
    await c.act("session.set_window_label", { window_id: c.activeWindow()!.window_id, label: "my-tab" });
    r.ok4 = await until(() => tabText() === "my-tab", 5000);
    r.labeled = tabText();
    r.rootHere = procs.isRoot(c.server, sid!, block) || !!document.querySelector(".tab.root, .pane.root");
    r.platform = procs.platform[c.server];
    r.pure = {
      rootLinux: isRootProc({ pid: 1, user_id: 0, name: "bash" }, "linux_amd64"),
      userLinux: isRootProc({ pid: 1, user_id: 1000, name: "bash" }, "linux_amd64"),
      rootWindows: isRootProc({ pid: 1, user_id: 0, name: "pwsh.exe" }, "windows_amd64"),
      home: shortCwd("/home/me/src/rex/app", "/home/me"),
      deep: shortCwd("/var/lib/docker/volumes/x"),
      winHome: shortCwd("C:\\Users\\Me\\Projects", "c:\\users\\me"),
      name: progName({ pid: 1, user_id: 0, name: "zsh", argv0: "-zsh" }),
      url: pwdPath("file://host/C:/Program%20Files"),
    };
    r.pass =
      r.ok0 && r.ok1 && r.ok1b && r.ok2 && r.ok3 && r.ok4 && !r.rootHere &&
      JSON.stringify(r.pure) ===
        JSON.stringify({ rootLinux: true, userLinux: false, rootWindows: false, home: "~/src/rex/app", deep: "…/volumes/x", winHome: "~\\Projects", name: "zsh", url: "C:\\Program Files" });
  } finally {
    await destroy(c, sid);
  }
}

/** A PowerShell one-liner that reports a status with OSC 7501 and then idles. */
const reporter = (state: string, app: string) =>
  `$e=[char]27; Start-Sleep 1; Write-Host -NoNewline ($e+']7501;state=${state}:app=${app}'+$e+'\\'); Start-Sleep 600`;

async function dash(c: CtxE, out: Out) {
  const r: Out = {};
  out.dash = r;
  const mk = async (label: string, blocks: [string, string][]) => {
    const res = await rex.call(c.server, "session.create", {
      label,
      initial_windows: blocks.map(([state, app]) => ({
        layout: { block: { flavor: SHELL, options: { shell: "none", command: ["powershell.exe", "-NoProfile", "-Command", reporter(state, app)] } } },
      })),
    });
    return { sid: res.session_id as string, blocks: res.initial_windows.map((w: any) => w.block_ids[0] as string) };
  };
  const a = await mk("rex4w-test-e-dash-a", [["blocked", "agent-a"], ["done", "agent-done"]]);
  const b = await mk("rex4w-test-e-dash-b", [["working", "agent-b"], ["error", "agent-err"]]);
  try {
    await c.refreshSessions(c.server);
    await c.openSession(c.server, { session_id: b.sid, label: "rex4w-test-e-dash-b" });
    r.ok0 = await until(() => progs.entries().filter((e) => e.session === a.sid || e.session === b.sid).length >= 4, 15000);
    c.openDash();
    await tick();
    await c.sleep(500);
    const rows = [...document.querySelectorAll<HTMLElement>("tr.row")].filter((tr) => [...a.blocks, ...b.blocks].includes(tr.dataset.block!));
    r.rows = rows.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent?.trim()).slice(1).join(" | "));
    r.order = rows.map((tr) => tr.dataset.rowState);
    r.orderOk = JSON.stringify(r.order) === JSON.stringify(["waiting", "failed", "working", "finished"]);
    r.since = progs.entries().filter((e) => e.session === a.sid).map((e) => typeof e.status.since === "number");
    // Click the waiting row (in session a, not the open one) and land on its pane.
    const waitingRow = rows.find((tr) => tr.dataset.block === a.blocks[0]);
    waitingRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    r.ok1 = await until(() => c.current()?.session_id === a.sid && c.activeWindow()?.focused_block_id === a.blocks[0], 8000);
    r.closedAfterClick = !c.dashOpen();
    // The done block is in a's second tab: jump there too.
    c.openDash();
    await tick();
    await c.sleep(300);
    document.querySelector<HTMLElement>(`tr.row[data-block="${a.blocks[1]}"]`)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    r.ok2 = await until(() => c.activeWindow()?.focused_block_id === a.blocks[1], 8000);
    r.activeTabIsSecond = c.view()?.windows?.[1]?.window_id === c.activeWindow()?.window_id;
    r.sidebarAgentsDot = !!document.querySelector(".agents-btn [data-status]");
    r.pass = r.ok0 && r.orderOk && r.ok1 && r.closedAfterClick && r.ok2 && r.activeTabIsSecond;
  } finally {
    await destroy(c, a.sid);
    await destroy(c, b.sid);
  }
}

async function clientsTest(c: CtxE, out: Out) {
  const r: Out = {};
  out.clients = r;
  await c.newSession(c.server, "rex4w-test-e-clients");
  const sid = c.current()?.session_id;
  try {
    const block = c.activeWindow()!.focused_block_id!;
    const me = c.clientId();
    const owner = () => c.view()?.windows?.flatMap((w) => w.layers.flatMap((l) => l.blocks ?? [])).find((b) => b.block_id === block)?.owner;
    r.ownerAtStartIsMe = await until(() => owner() === me, 8000);
    // The helper attaches, takes the block and sizes it 100x30.
    r.otherAttached = await until(() => clients.list(c.server, sid!).length >= 2, 60000);
    r.clientList = clients.list(c.server, sid!).map((x) => `${x.info?.label ?? ""}|${x.info?.name ?? ""}|${x.principal?.kind}`);
    r.badgeCount = document.querySelector<HTMLElement>("[data-other-clients]")?.dataset.otherClients;
    r.ownerIsOther = await until(() => !!owner() && owner() !== me, 15000);
    r.ownerBadge = await until(() => !!document.querySelector("[data-owner-badge]"), 5000);
    await c.sleep(1000);
    r.badgeText = document.querySelector("[data-owner-badge]")?.textContent?.replace(/\s+/g, " ").trim();
    const term = (window as any).__rexTerms?.[block];
    r.termSizeWhileOther = term ? `${term.cols}x${term.rows}` : null;
    // Open the clients flyout.
    document.querySelector<HTMLElement>(".tools .wrap button")?.click();
    await tick();
    r.flyout = [...document.querySelectorAll(".flyout .client .name")].map((e) => e.textContent?.replace(/\s+/g, " ").trim());
    document.querySelector<HTMLElement>(".flyout")?.parentElement?.querySelector<HTMLElement>(".backdrop")?.click();
    // Take over.
    const btn = [...document.querySelectorAll<HTMLButtonElement>("[data-owner-badge] button")].find((b) => /Take over/.test(b.textContent ?? ""));
    btn?.click();
    r.ownerBackToMe = await until(() => owner() === me, 8000);
    r.badgeGone = await until(() => !document.querySelector("[data-owner-badge]"), 5000);
    await c.sleep(800);
    const size = await rex.call(c.server, "com.superlogical.terminal.size", { session_id: sid, block_id: block, args: {} });
    r.sizeAfter = `${size.columns}x${size.rows} owner=${size.owner === me ? "me" : size.owner}`;
    r.termSizeAfter = term ? `${term.cols}x${term.rows}` : null;
    r.pass =
      r.ownerAtStartIsMe && r.otherAttached && r.badgeCount === "1" && r.ownerIsOther && r.ownerBadge &&
      r.termSizeWhileOther === "100x30" && r.ownerBackToMe && r.badgeGone && size.owner === me && r.termSizeAfter === `${size.columns}x${size.rows}` &&
      `${size.columns}x${size.rows}` !== "100x30";
  } finally {
    await destroy(c, sid);
  }
}

/** Back from a phone: whose size a terminal has (examples/phone_client.rs is the phone). */
async function sizeTest(c: CtxE, out: Out) {
  const r: Out = {};
  out.size = r;
  const LABEL = "rex4w-test-e-size";
  await c.newSession(c.server, LABEL);
  const sid = c.current()!.session_id;
  try {
    const block = c.activeWindow()!.focused_block_id!;
    const first = c.activeWindow()!.window_id;
    await until(() => !!(window as any).__rexTerms?.[block], 8000);
    const term = (window as any).__rexTerms[block];
    await c.sleep(2500);
    const here = () => `${term.cols}x${term.rows}`;
    const there = async () => {
      const s = await rex.call(c.server, "com.superlogical.terminal.size", { session_id: sid, block_id: block, args: {} });
      return `${s.columns}x${s.rows} ${s.owner === c.clientId() ? "me" : s.owner ? "phone" : "nobody"}`;
    };
    let n = 0;
    const phone = async (cmd: string) => {
      await rex.call(c.server, "session.set_label", { session_id: sid, label: `${LABEL} ${++n} ${cmd}` });
      await c.sleep(2000);
    };
    const at = async () => `${here()} | ${await there()}`;
    const mine = here();
    const back = `${mine} | ${mine} me`;
    const away = "50x20 | 50x20 phone";
    r.start = await at();
    // The phone takes it: this view follows, and doesn't take it back by itself.
    await phone("take 50x20");
    r.taken = await at();
    // The phone leaves: the server gives the block back, at this window's size.
    await phone("leave");
    r.phoneLeft = await at();
    // The phone keeps it, and this window gets focus.
    await phone("take 50x20");
    r.taken2 = await at();
    window.dispatchEvent(new Event("focus"));
    await c.sleep(1200);
    r.windowFocus = await at();
    // The phone keeps it, and a key is typed here.
    await phone("take 50x20");
    r.taken3 = await at();
    const key = { key: "q", code: "KeyQ", bubbles: true };
    term.textarea.dispatchEvent(new KeyboardEvent("keydown", key));
    term.textarea.dispatchEvent(new KeyboardEvent("keyup", key));
    await c.sleep(1200);
    r.typed = await at();
    const line = term.buffer.active.getLine(term.buffer.active.baseY + term.buffer.active.cursorY)?.translateToString(true) ?? "";
    r.keyArrived = /q/.test(line.slice(-40));
    // The phone moves between tabs: the active tab is shared, but nobody is at this window.
    await c.act("session.new_window", { layout: { block: { flavor: SHELL } } });
    await until(() => c.activeWindow()?.window_id !== first, 8000);
    await c.sleep(3500);
    await phone("take 50x20");
    await rex.call(c.server, "session.focus_window", { session_id: sid, window_id: first });
    await c.sleep(1500);
    r.phoneTab = await at();
    // A click here, and then it stays.
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await c.sleep(1000);
    r.click = await at();
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      seen.add(await at());
      await c.sleep(100);
    }
    r.stays = [...seen];
    r.pass =
      mine !== "50x20" && r.start === back && r.taken === away && r.phoneLeft === back && r.taken2 === away && r.windowFocus === back &&
      r.taken3 === away && r.typed === back && r.keyArrived && r.phoneTab === away && r.click === back && seen.size === 1;
  } finally {
    await destroy(c, sid);
  }
}

async function themeTest(c: CtxE, out: Out) {
  const r: Out = {};
  out.theme = r;
  const original = settings["appearance.theme"];
  await c.newSession(c.server, "rex4w-test-e-theme");
  const sid = c.current()?.session_id;
  try {
    const block = c.activeWindow()!.focused_block_id!;
    const meta = () => (window as any).__rexThemes?.[block];
    r.start = theme.resolved;
    r.ok0 = await until(() => meta()?.scheme === theme.resolved, 10000);
    r.first = meta();
    const flip = theme.resolved === "dark" ? "light" : "dark";
    setSetting("appearance.theme", flip);
    r.ok1 = await until(() => theme.resolved === flip && meta()?.scheme === flip, 10000);
    r.second = meta();
    const bg = String((r.second as any)?.background ?? "").replace("#", "").toLowerCase();
    r.bgOk = bg === (flip === "light" ? "fcfcfc" : "181818");
    r.pass = r.ok0 && r.ok1 && r.bgOk;
  } finally {
    setSetting("appearance.theme", original);
    await c.sleep(500);
    await destroy(c, sid);
  }
}

/** Panes running different programs in one tab: each map cell, the shared
 * title and the tab show the right program; splitting a WSL pane opens WSL
 * again; WSL panes get the distro's agent socket. */
async function kinds(c: CtxE, out: Out) {
  const r: Out = {};
  out.kinds = r;
  await c.newSession(c.server, "rex4w-test-e-kinds");
  const sid = c.current()?.session_id;
  const blocks = () => (c.activeWindow()?.layers ?? []).flatMap((l) => leaves(l.layout).map((x) => x.block_id));
  const kindOf = (b: string) => { const k = blockKind(c.server, sid!, b); return k.brand ?? k.glyph; };
  const cell = (b: string) => document.querySelector(`.panes .ph [data-map-block="${b}"]`)?.getAttribute("data-kind");
  const headerKind = () => document.querySelector(".panes .ph .pk")?.innerHTML ?? "";
  const screen = (b: string) => {
    const t = (window as any).__rexTerms?.[b];
    const lines: string[] = [];
    if (t) for (let i = 0; i < t.buffer.active.length; i++) lines.push(t.buffer.active.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  };
  try {
    const p1 = c.activeWindow()!.focused_block_id!;
    r.pwsh = await until(() => kindOf(p1) === "prog-pwsh", 15000);
    // A second pane running cmd.
    await c.split!("horizontal", { shell: "none", command: ["cmd.exe"] });
    await until(() => blocks().length === 2, 8000);
    const p2 = blocks().find((b) => b !== p1)!;
    r.cmd = await until(() => kindOf(p2) === "prog-cmd" && cell(p2) === "prog-cmd" && cell(p1) === "prog-pwsh", 15000);
    r.cells2 = [cell(p1), cell(p2)];
    // The shared title shows the focused pane's program, and follows focus.
    const h2 = headerKind();
    await c.act("session.focus_block", { block_id: p1 });
    r.headerFollows = await until(() => headerKind() !== h2 && headerKind() !== "", 5000);
    const distro = c.distros?.().find((d) => !/^docker-desktop/i.test(d));
    r.distro = distro ?? null;
    if (distro) {
      await c.split!("vertical", c.wslShell!(distro));
      await until(() => blocks().length === 3, 8000);
      const p3 = blocks().find((b) => b !== p1 && b !== p2)!;
      r.wslRemembered = wsl.byBlock[p3] === distro;
      r.wslPane = await until(() => isWslPane(c.server, sid!, p3), 20000);
      r.wslKind = kindOf(p3);
      r.wslCell = cell(p3);
      // Splitting the WSL pane opens WSL again.
      await c.act("session.focus_block", { block_id: p3 });
      await until(() => c.activeWindow()?.focused_block_id === p3, 5000);
      await c.split!("horizontal");
      await until(() => blocks().length === 4, 8000);
      const p4 = blocks().find((b) => ![p1, p2, p3].includes(b))!;
      r.splitIsWsl = await until(() => isWslPane(c.server, sid!, p4), 20000);
      r.splitDistro = wsl.byBlock[p4] ?? null;
      // The agent socket and Linux ssh for git, inside WSL.
      await c.sleep(2500);
      await write(c, p4, 'echo "SOCK=[$SSH_AUTH_SOCK] GIT=[$GIT_SSH_COMMAND]"; test -S "$SSH_AUTH_SOCK" && echo SOCKET-OK\r');
      r.wslEnv = await until(() => /SOCK=\[\/.*\.rex4w\/test-\d+\.sock\] GIT=\[ssh\]/.test(screen(p4).replace(/\n/g, "")) && /^SOCKET-OK/m.test(screen(p4)), 15000);
      r.wslScreen = screen(p4).split("\n").filter((l) => /SOCK|GIT/.test(l)).slice(-2);
      // The listener ends (as when the app is restarted) and leaves its socket: "Connection refused" for this
      // terminal until the app starts it again at the same path, which it does by itself.
      await write(c, p4, String.raw`T(){ python3 -c 'import socket,os;s=socket.socket(socket.AF_UNIX);s.connect(os.environ["SSH_AUTH_SOCK"])' 2>/dev/null; }; pkill -KILL -f "rex4w/test-[0-9]*.sock|test-[0-9]*\.sock"; sleep 0.5; T && echo STILL-UP || echo REFUSED-NOW; for i in $(seq 1 30); do T && { echo AGENT-BACK; break; }; sleep 1; done` + "\r");
      r.wslDown = await until(() => /^REFUSED-NOW/m.test(screen(p4)), 10000);
      r.wslBack = await until(() => /^AGENT-BACK/m.test(screen(p4)), 40000);
      // A pasted picture: saved as PNG on this PC, its path pasted as WSL sees it.
      const W = window as any;
      const img = await invoke<string>("clipboard_test_image");
      W.__rexClipboardFiles = [img];
      await c.panes()[p4].pasteClipboard();
      r.wslImage = await until(() => /\/mnt\/[a-z]\/.*rex4w-paste\/paste-[\d-]+\.png/.test(screen(p4).replace(/\n/g, "")), 8000);
      // In PowerShell, the Windows path.
      await c.panes()[p1].pasteClipboard();
      r.pwshImage = await until(() => /\\rex4w-paste\\paste-[\d-]+\.png/.test(screen(p1).replace(/\n/g, "")), 8000);
      delete W.__rexClipboardFiles;
    }
    r.pass = r.pwsh && r.cmd && r.headerFollows && (!distro || (r.wslRemembered && r.wslPane && /debian|ubuntu|linux|arch|fedora|alpine|opensuse/.test(String(r.wslKind)) && r.wslCell === r.wslKind && r.splitIsWsl && r.splitDistro === distro && r.wslEnv && r.wslDown && r.wslBack && r.wslImage && r.pwshImage));
  } finally {
    await destroy(c, sid);
  }
}

/** Copying a selection to the real Windows clipboard (run-e.ps1 saves and
 * restores it): Ctrl+C, Ctrl+Shift+C, Ctrl+Insert and the menu, in PowerShell
 * and WSL, and with a program that turned on mouse tracking. */
async function copyTest(c: CtxE, out: Out) {
  const r: Out = {};
  out.copy = r;
  const W = window as any;
  W.__rexRealClipboard = true;
  await c.newSession(c.server, "rex4w-test-e-copy");
  const sid = c.current()?.session_id;
  const read = () => invoke<string>("clipboard_read");
  const key = (b: string, init: KeyboardEventInit) => {
    const ta = document.querySelector<HTMLTextAreaElement>(`.pane[data-block="${b}"] textarea, [data-block="${b}"] textarea`) ?? document.querySelector<HTMLTextAreaElement>(".pane.focused textarea");
    ta?.focus();
    ta?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    ta?.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, cancelable: true, ...init }));
  };
  const selectWord = (b: string, word: string) => {
    const t = W.__rexTerms?.[b];
    if (!t) return false;
    const buf = t.buffer.active;
    for (let y = buf.length - 1; y >= 0; y--) {
      const line = buf.getLine(y)?.translateToString(true) ?? "";
      const x = line.lastIndexOf(word);
      if (x >= 0 && !line.includes("echo")) {
        t.select(x, y, word.length);
        return t.hasSelection();
      }
    }
    return false;
  };
  const tryCopy = async (b: string, word: string, how: string) => {
    await invoke("clipboard_write", { text: "before" });
    if (!(await until(() => selectWord(b, word), 8000))) return `no-select`;
    if (how === "ctrl+c") key(b, { key: "c", code: "KeyC", ctrlKey: true });
    else if (how === "ctrl+shift+c") key(b, { key: "C", code: "KeyC", ctrlKey: true, shiftKey: true });
    else if (how === "ctrl+insert") key(b, { key: "Insert", code: "Insert", ctrlKey: true });
    else c.panes()[b].copySelection();
    for (let i = 0; i < 30; i++) {
      const got = await read();
      if (got === word) return "ok";
      await c.sleep(100);
    }
    return `clipboard=${JSON.stringify(await read())}`;
  };
  try {
    const p1 = c.activeWindow()!.focused_block_id!;
    await c.sleep(2500);
    await write(c, p1, "echo ('COPY'+'ME-PS')\r");
    r.ctrlC = await tryCopy(p1, "COPYME-PS", "ctrl+c");
    r.ctrlShiftC = await tryCopy(p1, "COPYME-PS", "ctrl+shift+c");
    r.ctrlInsert = await tryCopy(p1, "COPYME-PS", "ctrl+insert");
    r.menu = await tryCopy(p1, "COPYME-PS", "menu");
    // A program with mouse tracking on (as TUIs do): the selection still copies.
    await write(c, p1, "Write-Host -NoNewline \"$([char]27)[?1000h$([char]27)[?1006h\"; echo ('MOUSE'+'ON-PS')\r");
    r.mouseMode = await tryCopy(p1, "MOUSEON-PS", "ctrl+c");
    await write(c, p1, "Write-Host -NoNewline \"$([char]27)[?1000l$([char]27)[?1006l\"\r");
    // A program copying by itself (OSC 52, as Claude Code does on select).
    const osc52 = async (b: string, cmd: string, want: string) => {
      await invoke("clipboard_write", { text: "before" });
      await write(c, b, cmd);
      for (let i = 0; i < 60; i++) {
        if ((await read()) === want) return "ok";
        await c.sleep(100);
      }
      return `clipboard=${JSON.stringify(await read())} seen=${JSON.stringify(copies.map((x) => x.text))}`;
    };
    r.osc52 = await osc52(p1, "Write-Host -NoNewline \"$([char]27)]52;c;$([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('OSC52-PS')))$([char]7)\"\r", "OSC52-PS");
    const distro = c.distros?.().find((d) => !/^docker-desktop/i.test(d));
    if (distro) {
      await c.split!("horizontal", c.wslShell!(distro));
      const blocks = () => (c.activeWindow()?.layers ?? []).flatMap((l) => leaves(l.layout).map((x) => x.block_id));
      await until(() => blocks().length === 2, 8000);
      const p2 = blocks().find((b) => b !== p1)!;
      await c.sleep(4000);
      await write(c, p2, "echo COPY''ME-WSL\r");
      r.wsl = await tryCopy(p2, "COPYME-WSL", "ctrl+c");
      r.osc52Wsl = await osc52(p2, "printf '\\033]52;c;%s\\007' \"$(printf OSC52-WSL | base64)\"\r", "OSC52-WSL");
    }
    r.pass = [r.ctrlC, r.ctrlShiftC, r.ctrlInsert, r.menu, r.mouseMode, r.osc52, r.wsl ?? "ok", r.osc52Wsl ?? "ok"].every((x) => x === "ok");
  } finally {
    W.__rexRealClipboard = false;
    await destroy(c, sid);
  }
}

/** Tabs back after a restart: a session's tabs (a split with its ratio, a pane's folder and a window
 * name) are remembered; the server "restarts" (its tabs closed, the remembered instance changed); the
 * check offers them; the restore makes them again in the same session, and types `claude --resume <id>`
 * into the pane a Claude Code conversation ran in, `codex resume <id>` into the one a Codex one ran in. Then the same for a session that is gone. */
async function restoreTest(c: CtxE, out: Out) {
  const r: Out = {};
  out.restore = r;
  const LABEL = "rex4w-test-e-restore";
  await c.newSession(c.server, LABEL);
  let sid = c.current()?.session_id;
  const blocks = () => (c.activeWindow()?.layers ?? []).flatMap((l) => leaves(l.layout).map((x) => x.block_id));
  const C = claude as any;
  const realPane = C.pane;
  const realConv = prs.conversation;
  const CX = "01a27000-0000-7000-8000-00000000c0de";
  const CONV = "11111111-2222-4333-8444-555555555555";
  const fmt = async (s: string, b: string) => JSON.stringify(await rex.call(c.server, "com.superlogical.terminal.format", { session_id: s, block_id: b, args: {} }).catch((e) => `${e}`));
  try {
    r.resumeDir = resumeDir("/home/u/.claude/projects/-home-u-projects-x/a.jsonl", ["/home/u/projects/x/.claude/worktrees/w"]) === "/home/u/projects/x" && resumeDir("C:/u/.claude/projects/C--Windows/a.jsonl", ["C:\\Windows\\System32"]) === "C:\\Windows";
    const p1 = c.activeWindow()!.focused_block_id!;
    await c.split!("horizontal", {});
    await until(() => blocks().length === 2, 8000);
    const p2 = blocks().find((b) => b !== p1)!;
    const win = c.activeWindow()!.window_id;
    await c.act("session.set_window_label", { window_id: win, label: "restore-me" });
    await c.sleep(2000);
    await write(c, p2, "Set-Location C:\\Windows; Write-Host -NoNewline \"$([char]27)]9;9;C:\\Windows$([char]7)\"\r");
    await c.sleep(2000);
    // The second pane "runs" a Claude Code conversation kept under C--Windows.
    C.pane = (server: string, session: string, block: string) =>
      session === sid && block === p2 ? { id: CONV, cwd: "C:\\Windows", file: "C:/Users/x/.claude/projects/C--Windows/" + CONV + ".jsonl" } : realPane.call(claude, server, session, block);
    prs.conversation = async (server, session, block) =>
      session === sid && block === p1 ? { agent: AGENTS.codex, id: CX, cwd: "C:\\Windows" } : realConv.call(prs, server, session, block);
    await restore.snapshot(c.server);
    const snap = restore.read(c.server);
    const mine = snap?.sessions.find((s) => s.id === sid);
    const lay = mine?.windows[0]?.layout as any;
    r.snapWindow = mine?.windows[0]?.label;
    r.snapPanes = mine ? panesOf(mine.windows[0].layout) : null;
    r.snapshot = !!mine && mine.windows.length === 1 && mine.windows[0].label === "restore-me" && !!lay?.split && lay.split.direction === "horizontal" && (r.snapPanes as any[])[1]?.cwd === "C:\\Windows" && JSON.stringify((r.snapPanes as any[]).map((p) => p.agent)) === JSON.stringify([{ kind: "codex", id: CX, dir: "C:\\Windows" }, { kind: "claude", id: CONV, dir: "C:\\Windows" }]);
    // What versions before kept.
    r.oldSnapshots = agentOfPane({ claude: { id: CONV, dir: "C:\\x" } })?.id === CONV && agentOfPane({ codex: true })?.kind === "codex" && !agentOfPane({ cwd: "C:\\x" }) && (toLayout({ pane: { claude: { id: CONV, dir: "C:\\x" } } }) as any).block.options.cwd === "C:\\x" && conversations(["claude", "codex"]) === "2 agent conversations" && conversations(["codex"]) === "1 Codex conversation";
    const ratio = lay?.split?.ratio;
    // The "restart": the tabs are gone and the server is another instance.
    // (As after a restart the session stays, with no tabs; here the app would end it with its last tab.)
    setSetting("session.endWithLastTab", false);
    await rex.call(c.server, "session.close_window", { session_id: sid, window_id: win });
    const fake = (s: any) => localStorage.setItem(`rex4w.restore.${c.server}`, JSON.stringify({ ...s, instance: "before-restart" }));
    fake(restore.read(c.server));
    (restore as any).instances = {};
    // While it waits, a snapshot doesn't write over it.
    await restore.snapshot(c.server);
    r.keptWhileUnchecked = restore.read(c.server)?.instance === "before-restart";
    await restore.check(c.server, { auto: false });
    const pend = restore.pending[c.server] ?? [];
    r.offered = pend.some((s) => s.id === sid && s.exists && s.windows.length === 1);
    restore.pending[c.server] = pend.filter((s) => s.id === sid);
    (window as any).__rexRestoreDelay = 3000;
    // Only printed, so no real agent starts here.
    (window as any).__rexResumeCmd = "Write-Output RESUME ";
    const done = await restore.restore(c.server);
    r.restoredInto = done[0] === sid;
    const v = await rex.call<View>(c.server, "session.view", { session_id: sid });
    const w2 = v.windows?.[0];
    const t2 = w2?.layers.find((l) => l.kind === "tiled") ?? w2?.layers[0];
    const nb = leaves(t2?.layout ?? null).map((x) => x.block_id);
    r.layout = (v.windows ?? []).length === 1 && w2?.label === "restore-me" && t2?.layout?.split?.direction === "horizontal" && Math.abs((t2?.layout?.split?.ratio ?? 0) - (ratio ?? 0.5)) < 0.02 && nb.length === 2;
    r.typed = await (async () => { for (let i = 0; i < 60; i++) { if (/RESUME\s*claude\s*--resume\s*11111111-2222-4333\s*-8444/.test((await fmt(sid!, nb[1])).replace(/\\n/g, ""))) return true; await c.sleep(250); } return false; })();
    r.inFolder = await (async () => { for (let i = 0; i < 40; i++) { if (/C:\\\\Windows>/.test(await fmt(sid!, nb[1]))) return true; await c.sleep(250); } return false; })();
    r.writeErrors = restore.errors;
    r.screen2 = (await fmt(sid!, nb[1])).slice(-600);
    r.screen1 = (await fmt(sid!, nb[0])).slice(-600);
    r.typedCodex = /RESUME\s*codex\s*resume\s*01a27000-0000-7000\s*-8000/.test((r.screen1 as string).replace(/\\n/g, "")) && !/--resume|--last/.test(r.screen1 as string);
    r.pendingCleared = !restore.pending[c.server]?.length;
    // A session that is gone comes back under its name.
    C.pane = realPane;
    prs.conversation = realConv;
    await restore.snapshot(c.server);
    await rex.call(c.server, "session.destroy", { session_id: sid });
    fake(restore.read(c.server));
    (restore as any).instances = {};
    await restore.check(c.server, { auto: false });
    restore.pending[c.server] = (restore.pending[c.server] ?? []).filter((s) => s.label === LABEL);
    r.goneOffered = restore.pending[c.server].length === 1 && !restore.pending[c.server][0].exists;
    const done2 = await restore.restore(c.server);
    const list = (await rex.call<{ sessions: { session_id: string; label: string }[] }>(c.server, "session.list")).sessions;
    const back = list.find((s) => s.session_id === done2[0]);
    r.recreated = !!back && back.label === LABEL && ((await rex.call<View>(c.server, "session.view", { session_id: back.session_id })).windows ?? []).length === 1;
    sid = back?.session_id ?? sid;
    // Same instance again: nothing offered.
    await restore.check(c.server, { auto: false });
    r.quietAfter = !restore.pending[c.server]?.length;
    r.pass = r.resumeDir && r.snapshot && r.keptWhileUnchecked && r.offered && r.restoredInto && r.layout && r.typed && r.inFolder && r.typedCodex && r.oldSnapshots && r.pendingCleared && r.goneOffered && r.recreated && r.quietAfter;
  } finally {
    C.pane = realPane;
    prs.conversation = realConv;
    setSetting("session.endWithLastTab", true);
    delete (window as any).__rexRestoreDelay;
    delete (window as any).__rexResumeCmd;
    localStorage.removeItem(`rex4w.restore.${c.server}`);
    await destroy(c, sid);
  }
}

// What happened on 2026-12-09: after a reboot the server kept a session, and in it the tabs an agent
// had opened with `rex run` (the server started them again), but not the user's own tabs. The check
// then saw "this session still has tabs" and offered nothing. Now the lost tabs are found one by one.
async function restoreKept(c: CtxE, out: Out) {
  const r: Record<string, unknown> = {};
  out.restoreKept = r;
  const LABEL = "rex4w-test-e-restore-kept";
  await c.newSession(c.server, LABEL);
  const sid = c.current()?.session_id;
  const raw = (method: string, payload: unknown) => invoke<any>("rex_call", { server: c.server, method, payload });
  const view = () => rex.call<View>(c.server, "session.view", { session_id: sid });
  try {
    const mineWin = c.activeWindow()!.window_id;
    // An agent's tab: made by someone else (not through this app), its pane named when it was made.
    await raw("session.new_window", { session_id: sid, layout: { block: { flavor: SHELL, label: "vm-check" } }, focus: false });
    await c.sleep(1500);
    await restore.snapshot(c.server);
    const before = restore.read(c.server)?.sessions.find((s) => s.id === sid);
    r.noted = before?.windows.length === 2;
    // The restart: the user's tab is gone, the agent's came back, the instance is another.
    setSetting("session.endWithLastTab", false);
    await rex.call(c.server, "session.close_window", { session_id: sid, window_id: mineWin });
    localStorage.setItem(`rex4w.restore.${c.server}`, JSON.stringify({ ...restore.read(c.server), instance: "before-reboot" }));
    (restore as any).instances = {};
    r.unitMissing = missingWindows(before!.windows, (await view()).windows).length === 1;
    await restore.check(c.server, { auto: false });
    const pend = (restore.pending[c.server] ?? []).filter((s) => s.id === sid);
    r.offered = pend.length === 1 && pend[0].windows.length === 1 && !panesOf(pend[0].windows[0].layout)[0].label;
    restore.pending[c.server] = pend;
    await restore.restore(c.server);
    const v = await view();
    const labels = (v.windows ?? []).map((w) => w.layers.flatMap((l) => l.blocks ?? []).map((b) => b.label).join());
    r.labels = labels;
    r.restoredFirst = labels.length === 2 && labels[1] === "vm-check" && labels[0] !== "vm-check";
    // Asked again (a second click, a notice still up): nothing is made twice.
    restore.pending[c.server] = pend;
    await restore.restore(c.server);
    r.noDuplicate = ((await view()).windows ?? []).length === 2;
    r.history = restore.history(c.server).some((s) => s.instance === "before-reboot");
    // The default now: restored at once with no question, and Undo takes it back.
    await restore.snapshot(c.server);
    const firstWin = (await view()).windows![0].window_id;
    await rex.call(c.server, "session.close_window", { session_id: sid, window_id: firstWin });
    localStorage.setItem(`rex4w.restore.${c.server}`, JSON.stringify({ ...restore.read(c.server), instance: "before-reboot-2" }));
    (restore as any).instances = {};
    r.defaultAuto = settings["session.restore"] === "auto";
    await restore.check(c.server);
    const afterAuto = (await view()).windows ?? [];
    r.autoRestored = afterAuto.length === 2 && !restore.pending[c.server]?.length;
    const toast = toasts.find((n: any) => n.key === `restore:${c.server}`);
    r.toast = toast?.text;
    r.undoOffered = toast?.action?.label === "Undo" && (toast?.timeout ?? 0) > 0;
    await toast?.action?.run();
    r.undone = ((await view()).windows ?? []).length === 1;
    // What happened at 22:17 the same day: a restart was found, the restore waited (a notice
    // nobody clicked), tabs were closed meanwhile with `rex`; the app was then restarted (a
    // swap) without the server restarting. Nothing may come back.
    await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: false });
    await c.sleep(800);
    (restore as any).instances = {};
    await restore.snapshot(c.server);
    const n0 = ((await view()).windows ?? []).length;
    localStorage.setItem(`rex4w.restore.${c.server}`, JSON.stringify({ ...restore.read(c.server), instance: "before-reboot-3" }));
    (restore as any).instances = {};
    const gone = (await view()).windows!.find((w) => w.layers.flatMap((l) => l.blocks ?? []).every((b) => b.label !== "vm-check"))!;
    await raw("session.close_window", { session_id: sid, window_id: gone.window_id });
    await restore.check(c.server, { auto: false }); // offered, not acted on
    r.waitingOffer = (restore.pending[c.server] ?? []).length > 0;
    await restore.snapshot(c.server); // keeps mirroring the server meanwhile
    r.snapshotLive = restore.read(c.server)?.instance !== "before-reboot-3";
    // The app restarts; the server doesn't.
    delete restore.pending[c.server];
    (restore as any).instances = {};
    const n1 = ((await view()).windows ?? []).length;
    await restore.check(c.server);
    await c.sleep(500);
    r.appRestartRestoresNothing = ((await view()).windows ?? []).length === n1 && n1 === n0 - 1;
    // A tab closed with `rex` (not through the app) between snapshots: out of the snapshot within a
    // prune, and not back after a real server restart.
    await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: false });
    await c.sleep(800);
    await restore.snapshot(c.server);
    const k0 = restore.read(c.server)!.sessions.find((s) => s.id === sid)!.windows.length;
    const extra = (await view()).windows!.slice(-1)[0];
    await raw("session.close_window", { session_id: sid, window_id: extra.window_id });
    await restore.prune(c.server);
    r.pruned = restore.read(c.server)!.sessions.find((s) => s.id === sid)!.windows.length === k0 - 1;
    localStorage.setItem(`rex4w.restore.${c.server}`, JSON.stringify({ ...restore.read(c.server), instance: "before-reboot-4" }));
    (restore as any).instances = {};
    await restore.check(c.server, { auto: false });
    r.closedNotOffered = !(restore.pending[c.server] ?? []).length;
    r.pass = r.noted && r.unitMissing && r.offered && r.restoredFirst && r.noDuplicate && r.history && r.defaultAuto && r.autoRestored && r.undoOffered && r.undone && r.waitingOffer && r.snapshotLive && r.appRestartRestoresNothing && r.pruned && r.closedNotOffered;
  } finally {
    setSetting("session.endWithLastTab", true);
    delete restore.pending[c.server];
    localStorage.removeItem(`rex4w.restore.${c.server}`);
    localStorage.removeItem(`rex4w.restore.${c.server}.history`);
    await destroy(c, sid);
  }
}

// Tabs an agent opened: folded into a chip at the end of the tab strip, opened in place.
/** e-bcast: a message to many panes. Two test sessions, each with fake Claude Code panes (they
 * report app=claude-code, print what they get) and a plain shell: Claude Code only reaches
 * only them, in both sessions; a pane left out gets nothing; a busy one gets it once idle. */
async function bcastTest(c: CtxE, out: Out) {
  const r: Out = { checks: {} };
  out.bcast = r;
  const ck = (name: string, ok: boolean, detail?: unknown) => (((r.checks as any)[name] = ok), detail !== undefined && ((r as any)[name] = detail));
  const write = (sid: string, block: string, data: string) => rex.call(c.server, "com.superlogical.terminal.write", { session_id: sid, block_id: block, args: { data } });
  const screen = async (sid: string, block: string) =>
    ((await rex.call<any>(c.server, "com.superlogical.terminal.format", { session_id: sid, block_id: block, args: { format: "text", trim: true } }).catch(() => ({}))).content ?? "") as string;
  const fake = (sid: string, block: string, mode = "idle") => write(sid, block, `cls; $j='${CLAUDE_FAKE}'; node -e $j ${mode}\r`);
  const tab = async (sid: string) => {
    const w = await rex.call<any>(c.server, "session.new_window", { session_id: sid, layout: { block: { flavor: SHELL, options: {} } }, focus: false });
    const list = await rex.call<any>(c.server, "session.list_blocks", { session_id: sid });
    return (list.blocks as any[]).map((b) => b.block_id as string).find((b) => JSON.stringify(w).includes(b))!;
  };
  const made: string[] = [];
  try {
    await c.newSession(c.server, "rex4w-test-e-bc-a");
    const sa = c.current()!.session_id;
    made.push(sa);
    await c.sleep(1500);
    const a1 = c.activeWindow()!.focused_block_id!;
    const aSh = await tab(sa);
    await c.newSession(c.server, "rex4w-test-e-bc-b");
    const sb = c.current()!.session_id;
    made.push(sb);
    await c.sleep(1500);
    const b1 = c.activeWindow()!.focused_block_id!;
    const b2 = await tab(sb);
    const b3 = await tab(sb);
    await c.sleep(2500);
    await fake(sa, a1);
    // This one shows a paste late and loses the first two Enters.
    await fake(sb, b1, "lazy");
    await fake(sb, b2, "busy");
    await fake(sb, b3);
    await c.sleep(2500);
    const bm = (window as any).__rexBmsg;
    ck("dialog is there", !!bm);
    if (!bm) return;
    const MSG = "BCAST-" + Date.now().toString(36);
    bm.show({ text: MSG, scope: "all", claudeOnly: true });
    const rowsOf = async () => {
      for (let i = 0; i < 80; i++) {
        if (document.querySelector("[data-bm-list] .dim, [data-bm-row], [data-bm-none]") && !/Looking/.test(document.querySelector("[data-bm-list]")?.textContent ?? "")) break;
        await c.sleep(100);
      }
      return [...document.querySelectorAll<HTMLElement>("[data-bm-row]")].map((e) => e.dataset.bmRow!);
    };
    const rows = await rowsOf();
    const same = (a: string[], b: string[]) => a.length === b.length && b.every((x) => a.includes(x));
    ck("all servers, Claude Code only: the four fake Claude panes of both sessions, not the shell", same(rows, [a1, b1, b2, b3]), { rows, a1, aSh, b1, b2, b3 });
    ck("the busy one shows working", /working/.test(document.querySelector(`[data-bm-row="${b2}"]`)?.textContent ?? ""), document.querySelector(`[data-bm-row="${b2}"]`)?.textContent);
    // Leave b3 out, send.
    document.querySelector<HTMLInputElement>(`[data-bm-row="${b3}"] input`)?.click();
    await c.sleep(200);
    (document.querySelector(".bm-go") as HTMLButtonElement)?.click();
    for (let i = 0; i < 100 && !document.querySelector("[data-bm-sum]"); i++) await c.sleep(100);
    const sum = document.querySelector("[data-bm-sum]")?.textContent ?? "";
    ck("result: sent 2, waiting 1, failed 0", /Sent 2 · waiting 1 · failed 0/.test(sum), { sum, rows: [...document.querySelectorAll("[data-bm-row]")].map((e) => e.textContent) });
    const got = async (sid: string, b: string) => (await screen(sid, b)).includes("GOT:" + MSG);
    const t0 = Date.now();
    for (let i = 0; i < 150 && !((await got(sa, a1)) && (await got(sb, b1))); i++) await c.sleep(200);
    r.arrivedMs = Date.now() - t0;
    ck("both sessions' idle Claude panes got it", (await got(sa, a1)) && (await got(sb, b1)), { a1: (await screen(sa, a1)).slice(-160), b1: (await screen(sb, b1)).slice(-160) });
    const lazy = await screen(sb, b1);
    ck("one that loses an Enter gets it all the same, once", lazy.split("LOST").length === 3 && lazy.split("GOT:" + MSG).length === 2, lazy.slice(-300));
    ck("the shell got nothing", !(await screen(sa, aSh)).includes(MSG), (await screen(sa, aSh)).slice(-200));
    ck("the pane left out got nothing", !(await got(sb, b3)));
    ck("the busy one not yet", !(await got(sb, b2)));
    let later = false;
    for (let i = 0; i < 60 && !later; i++) {
      await c.sleep(1000);
      later = await got(sb, b2);
    }
    ck("the busy one gets it once idle", later, (await screen(sb, b2)).slice(-200));
    // Every terminal pane: the shell is listed too. This session only: b's panes.
    (document.querySelector("[data-bm-everyone]") as HTMLElement)?.click();
    await c.sleep(300);
    const all = await rowsOf();
    ck("all terminal panes: the shell too", all.includes(aSh) && all.length === 5, all);
    (document.querySelector("[data-bm-claude]") as HTMLElement)?.click();
    await c.sleep(300);
    (document.querySelector('[data-bm-scope="session"]') as HTMLElement)?.click();
    await c.sleep(300);
    const here = await rowsOf();
    ck("this session: only its panes", same(here, [b1, b2, b3]), here);
    for (const [sid, b] of [[sa, a1], [sb, b1], [sb, b2], [sb, b3]]) await write(sid, b, "\x03").catch(() => {});
    document.querySelector<HTMLElement>(".dialog .close, [data-dialog-close]")?.click();

    // Claude Code's screen, its input box and its status as it really reports them: a turn
    // ("turn"), only background tasks left, still "working" ("bg"), a question ("ask"), a turn with
    // unsent text in the box ("draft"), one that doesn't react to Esc ("deaf"), no turn with unsent
    // text ("idraft") or with only Claude Code's own dim suggestion ("hint").
    const modes = ["turn", "bg", "ask", "draft", "deaf", "idraft", "hint"];
    const at: Record<string, string> = { turn: b1, bg: b2, ask: b3, draft: await tab(sb), deaf: await tab(sb), idraft: await tab(sb), hint: await tab(sb) };
    await c.sleep(2500);
    for (const m of modes) await write(sb, at[m], `cls; $k='${CLAUDE_FAKE}'; node -e $k ${m}\r`);
    await c.sleep(3500);
    const scr: Record<string, string> = {};
    const readAll = async () => {
      for (const m of modes) scr[m] = await screen(sb, at[m]);
      return { ...scr };
    };
    ck("fakes are up", Object.entries(await readAll()).every(([m, s]) => s.includes("MODE:" + m)), { ...scr });
    const recs = (await rex.call<any>(c.server, "com.superlogical.terminal.program_status", { session_id: sb, block_id: at.bg, args: {} })).records;
    ck("the background one reports itself and its task as working", recs.length === 2 && recs.every((x: any) => x.state === "working"), recs);
    const row = (m: string) => document.querySelector<HTMLElement>(`[data-bm-row="${at[m]}"]`);
    const res = (m: string) => row(m)?.querySelector<HTMLElement>("[data-bm-result]")?.dataset.bmResult;
    const sendAll = async (text: string, only: string[], force: boolean) => {
      bm.show({ text, scope: "session", claudeOnly: true });
      await c.sleep(300);
      await rowsOf();
      const forceBox = document.querySelector<HTMLInputElement>("[data-bm-force]")!;
      const off = !forceBox.checked;
      if (force) forceBox.click();
      for (const m of modes) if (!only.includes(m)) row(m)?.querySelector<HTMLInputElement>("input")?.click();
      await c.sleep(200);
      (document.querySelector(".bm-go") as HTMLButtonElement)?.click();
      for (let i = 0; i < 200 && !document.querySelector("[data-bm-sum]"); i++) await c.sleep(100);
      return off;
    };
    const M1 = MSG + "-one", M2 = MSG + "-two";
    const off = await sendAll(M1, modes, false);
    await c.sleep(1000);
    await readAll();
    ck("interrupting is off at first", off);
    ck("background tasks only: sent at once, not interrupted", res("bg") === "sent" && scr.bg.includes("GOT:" + M1) && !scr.bg.includes("ESC"), { res: res("bg"), row: row("bg")?.textContent, s: scr.bg });
    ck("an unsent draft: skipped, said, the draft alone", res("idraft") === "skipped" && !scr.idraft.includes(M1) && !scr.idraft.includes("ESC") && /unsent draft/.test(row("idraft")?.textContent ?? "") && /not sent \(draft\) 1/.test(document.querySelector("[data-bm-sum]")?.textContent ?? ""), { row: row("idraft")?.textContent, sum: document.querySelector("[data-bm-sum]")?.textContent, s: scr.idraft });
    ck("only Claude Code's suggestion in the box: sent", res("hint") === "sent" && scr.hint.includes("GOT:" + M1), { row: row("hint")?.textContent, s: scr.hint });
    {
      const E = "\x1b";
      const bx = (s: string) => promptBox(`x\r\n${E}[0m${E}[38;2;136;136;136m${"─".repeat(30)}${E}[0m\r\n${s}${E}[0m\r\n${E}[38;2;1;2;3m${"─".repeat(30)}${E}[0m\r\n${E}[2C? for shortcuts\r\n`)?.text;
      const got = [bx("❯\xa0"), bx(`❯\xa0${E}[0m${E}[2m好，推上去`), bx("❯\xa0half"), bx(`❯\xa0${E}[38;2;9;2;2mhalf`), bx(`❯\xa0/mod${E}[7me${E}[27m${E}[2ml`), bx(`❯\xa0${E}[7ma${E}[27m`), bx(`!\xa0`), bx(`❯\xa0${E}[2m[Pasted text #1 +9 lines]`), bx("❯\xa0one\r\n  two")];
      const cut = promptBox(`x\r\n${"─".repeat(8)}\ufffd${"─".repeat(21)}\r\n\ufffd\xa0half\r\n${"─".repeat(30)}\r\n  ok\r\n`);
      ck("input box: read though a character of its frame arrived broken", cut?.text === "half", cut);
      ck("input box: suggestions aren't drafts, typed text, colors, pastes and shell mode are", JSON.stringify(got) === JSON.stringify(["", "", "half", "half", "/mod", "a", "!", "[Pasted text #1 +9 lines]", "one\n  two"]), got);
    }
    ck("a running turn, a question: wait, untouched", ["turn", "ask", "draft", "deaf"].every((m) => res(m) === "queued" && !scr[m].includes(M1) && !scr[m].includes("ESC")), { rows: modes.map((m) => row(m)?.textContent), scr: { ...scr } });
    ck("Send now on the ones in a turn, not on the one asking", ["turn", "draft", "deaf"].every((m) => !!row(m)?.querySelector("[data-bm-now]")) && !row("ask")?.querySelector("[data-bm-now]"));
    row("turn")?.querySelector<HTMLElement>("[data-bm-now]")?.click();
    for (let i = 0; i < 100 && res("turn") !== "sent"; i++) await c.sleep(100);
    await c.sleep(600);
    await readAll();
    ck("Send now: that one is interrupted once, then gets it", res("turn") === "sent" && scr.turn.includes("GOT:" + M1) && !scr.turn.includes("EARLY") && scr.turn.split("ESC").length === 2, scr.turn);
    ck("…the others still wait", ["ask", "draft", "deaf"].every((m) => res(m) === "queued" && !scr[m].includes("ESC")), { ...scr });
    announce.cancel();
    // A turn again, and everything forced.
    await write(sb, at.turn, "\x03");
    await c.sleep(1200);
    await write(sb, at.turn, "cls; node -e $k turn\r");
    await c.sleep(2500);
    await sendAll(M2, modes, true);
    await c.sleep(1000);
    await readAll();
    ck("forced: a running turn is interrupted once, then gets it", res("turn") === "sent" && scr.turn.includes("GOT:" + M2) && !scr.turn.includes("EARLY") && scr.turn.split("ESC").length === 2, scr.turn);
    ck("forced: one that can take it isn't interrupted", res("bg") === "sent" && scr.bg.includes("GOT:" + M2) && !scr.bg.includes("ESC"), scr.bg);
    ck("forced: a question is left alone, waits", res("ask") === "queued" && !scr.ask.includes("ESC") && !scr.ask.includes(M2), { row: row("ask")?.textContent, s: scr.ask });
    ck("forced: unsent text in the box: not interrupted, not sent, said", res("draft") === "skipped" && !scr.draft.includes("ESC") && !scr.draft.includes(M2) && /unsent/.test(row("draft")?.textContent ?? ""), { row: row("draft")?.textContent, s: scr.draft });
    ck("forced: no stop after Esc: one Esc, nothing sent, waits", res("deaf") === "queued" && scr.deaf.split("ESC").length === 2 && !scr.deaf.includes(M2), { row: row("deaf")?.textContent, s: scr.deaf });
    announce.cancel();
    ck("cancelled: nothing waits", !Object.keys(announce.queue).length);
    ck("one way to broadcast: no toggle in the title bar, no second menu", !document.querySelector(".bc-toggle, .bc-pill") && ![...document.querySelectorAll("button")].some((b) => /Broadcast input/.test(b.getAttribute("aria-label") ?? "")));
    for (const m of modes) await write(sb, at[m], "\x03").catch(() => {});
    document.querySelector<HTMLElement>(".dialog .close, [data-dialog-close]")?.click();
  } finally {
    for (const s of made) await destroy(c, s);
  }
  r.pass = Object.values(r.checks as any).every(Boolean);
}

/** e-ime: Chinese through an input method: composition events on the pane's text box (as an
 * IME sends them) reach the shell; a notice, the stuck check and a status change meanwhile
 * don't move the focus or cut the composition. */
async function imeTest(c: CtxE, out: Out) {
  const r: Out = { checks: {} };
  out.ime = r;
  const ck = (name: string, ok: boolean, detail?: unknown) => (((r.checks as any)[name] = ok), detail !== undefined && ((r as any)[name] = detail));
  const poll = async <T,>(f: () => T | undefined | null, ms: number): Promise<T | undefined> => {
    for (let i = 0; i < ms; i += 100) {
      const v = f();
      if (v) return v;
      await c.sleep(100);
    }
    return undefined;
  };
  await c.newSession(c.server, "rex4w-test-e-ime");
  const sid = c.current()?.session_id;
  try {
    const block = (await poll(() => c.activeWindow()?.focused_block_id, 10000))!;
    await poll(() => c.panes()[block], 10000);
    await c.sleep(2500);
    const ta = await poll(() => document.querySelector<HTMLTextAreaElement>(`[data-block="${block}"] textarea.xterm-helper-textarea`) ?? document.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea"), 5000);
    ck("pane has its text box", !!ta);
    if (!ta) return;
    ta.focus();
    const compose = async (text: string, during?: () => Promise<void>) => {
      // As an IME does: the composed text goes after what the box already holds.
      const base = ta.value;
      ta.dispatchEvent(new CompositionEvent("compositionstart", { data: "", bubbles: true }));
      let typed = "";
      for (const ch of ["z", "zh", "zho", "zhon", "zhong"]) {
        typed = ch;
        ta.value = base + typed;
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", keyCode: 229, bubbles: true, cancelable: true }));
        ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: typed, bubbles: true }));
        ta.dispatchEvent(new InputEvent("input", { data: typed, inputType: "insertCompositionText", isComposing: true, bubbles: true }));
        await c.sleep(40);
      }
      if (during) await during();
      ta.value = base + text;
      ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: text, bubbles: true }));
      ta.dispatchEvent(new CompositionEvent("compositionend", { data: text, bubbles: true }));
      ta.dispatchEvent(new InputEvent("input", { data: text, inputType: "insertFromComposition", bubbles: true }));
      await c.sleep(300);
    };
    const waitText = async (s: string) => {
      for (let i = 0; i < 50; i++) {
        if ((await screenText()).includes(s)) return true;
        await c.sleep(100);
      }
      return false;
    };
    const screenText = async () => {
      const f = await rex.call<any>(c.server, "com.superlogical.terminal.format", { session_id: sid, block_id: block, args: { format: "text", trim: true } }).catch(() => ({}));
      return (f.content ?? "") as string;
    };
    await compose("中文");
    const got = await waitText("中文");
    ck("composed Chinese reaches the shell", !!got, (await screenText()).slice(-200));
    await compose("再来");
    ck("a second composition arrives too", await waitText("再来"), (await screenText()).slice(-200));
    // Meanwhile: a notice, the stuck check, a status record — the composition keeps the focus.
    let focusKept = true;
    await compose("输入", async () => {
      notify("Something happened", "info", { key: "ime-test" });
      await stuck.tick().catch(() => {});
      await c.sleep(1200);
      focusKept = document.activeElement === ta;
    });
    ck("a notice and background checks during composing keep the focus", focusKept, document.activeElement?.outerHTML.slice(0, 120));
    const got2 = await waitText("输入");
    ck("…and the text still arrives", !!got2, (await screenText()).slice(-200));
    for (const x of toasts.filter((t: any) => t.key === "ime-test")) dismiss(x.id);
    // A program with the kitty keyboard protocol on (Claude Code turns it on): composed text must still arrive as text.
    const js = 'process.stdout.write(process.argv[1]);process.stdin.setRawMode(true);process.stdin.on("data",b=>{if(b[0]===3){process.stdout.write("\\x1b[<u\\x1b[>4;0m");process.exit(0)}console.log("GOT"+process.argv[2]+" "+JSON.stringify(b.toString()))})';
    // Clear what the compositions above left on the command line.
    await rex.call(c.server, "com.superlogical.terminal.write", { session_id: sid, block_id: block, args: { data: "\x03" } });
    await c.sleep(800);
    let n = 0;
    for (const [name, on] of [["kitty 1", "\x1b[>1u"], ["kitty 31", "\x1b[>31u"], ["modifyOtherKeys 2", "\x1b[>4;2m"]] as const) {
      n++;
      await rex.call(c.server, "com.superlogical.terminal.write", { session_id: sid, block_id: block, args: { data: `$j='${js}'; node -e $j "${on.replace(/\x1b/g, "`e")}" ${n}\r` } });
      await c.sleep(1800);
      ta.focus();
      await compose("汉字");
      const ok = await waitText(`GOT${n} "汉字"`);
      ck(`with ${name}: composed text arrives as text`, ok, (await screenText()).slice(-300));
      await rex.call(c.server, "com.superlogical.terminal.write", { session_id: sid, block_id: block, args: { data: "\x03" } });
      await c.sleep(800);
    }
  } finally {
    await destroy(c, sid);
  }
  r.pass = Object.values(r.checks as any).every(Boolean);
}

/** e-notify: an agent finishing is told (in the app when the window is in front, as made to
 * look here), and one that says it works while its screen stands still is marked and told once. */
async function notifyTest(c: CtxE, out: Out) {
  const r: Out = { checks: {} };
  out.notify = r;
  const ck = (name: string, ok: boolean, detail?: unknown) => (((r.checks as any)[name] = ok), detail !== undefined && ((r as any)[name] = detail));
  const w = window as any;
  w.__rexAlerts = [];
  w.__rexNotifyResult = "focused";
  // One block works, then finishes; the other works and keeps saying so.
  const ps = (s: string) =>
    `$e=[char]27; Start-Sleep 1; Write-Host -NoNewline ($e+']7501;state=working:app=claude-code'+$e+'\\'); Start-Sleep ${s === "done" ? 4 : 1}; ${s === "done" ? "Write-Host -NoNewline ($e+']7501;state=done:app=claude-code'+$e+'\\');" : ""} Start-Sleep 600`;
  const res = await rex.call(c.server, "session.create", {
    label: "rex4w-test-e-notify",
    initial_windows: ["done", "stay"].map((s) => ({ layout: { block: { flavor: SHELL, options: { shell: "none", command: ["powershell.exe", "-NoProfile", "-Command", ps(s)] } } } })),
  });
  const sid: string = res.session_id;
  const [b1, b2] = res.initial_windows.map((x: any) => x.block_ids[0] as string);
  const realRead = stuck.read,
    realNow = stuck.now;
  let home = "";
  try {
    await c.refreshSessions(c.server);
    ck("normalize: timers and spinners don't count", normalizeScreen("✻ Thinking… (12s · 3.4k tokens)\n  esc to interrupt") === normalizeScreen("✶ Thinking… (75s · 9.1k tokens)\n  esc to interrupt"));
    ck("normalize: new text counts", normalizeScreen("Running tests") !== normalizeScreen("Tests passed"));
    // Finished: told, in the app, since the window is "in front" and the pane isn't on screen.
    const fin = await until(() => w.__rexAlerts.some((a: any) => a.block === b1 && a.title === "Finished"), 20000);
    ck("agent finished: told", fin, w.__rexAlerts);
    const toast = toasts.find((t: any) => t.key === `alert:${c.server}|${sid}|${b1}`);
    ck("…in the app when the window is in front, with Show", !!toast && toast.action?.label === "Show", toast?.text);
    ck("…naming the agent and session", !!toast?.text?.includes("claude-code") && !!toast?.text?.includes("rex4w-test-e-notify"), toast?.text);
    // A click on it, anywhere: that session, tab and pane, with the keyboard in it.
    const other = await rex.call(c.server, "session.create", { label: "rex4w-test-e-notify2", initial_windows: [{ layout: { block: { flavor: SHELL, options: {} } } }] });
    home = other.session_id as string;
    await c.refreshSessions(c.server);
    await c.openSession(c.server, { session_id: home, label: "" });
    await until(() => c.current()?.session_id === home && !!c.activeWindow(), 8000);
    const there = (b: string) => c.current()?.session_id === sid && c.activeWindow()?.focused_block_id === b && document.activeElement?.closest<HTMLElement>(".pane")?.dataset.block === b;
    await tick();
    document.querySelector<HTMLElement>(`[data-toast="alert:${c.server}|${sid}|${b1}"] .text`)?.click();
    ck("click on the notice: goes to that session, tab and pane", await until(() => there(b1), 10000), { at: c.current(), w: c.activeWindow()?.focused_block_id, b1 });
    ck("…and the notice is gone", !toasts.some((t: any) => t.key === `alert:${c.server}|${sid}|${b1}`));
    // The same from a Windows notification (its click made up; none is shown): another tab of the
    // session that is open, then from another session.
    await invoke("rex_notify_click", { target: { server: c.server, session_id: sid, block_id: b2 } });
    ck("click on a Windows notification: another tab of this session", await until(() => there(b2), 10000), c.activeWindow()?.focused_block_id);
    await c.openSession(c.server, { session_id: home, label: "" });
    await until(() => c.current()?.session_id === home && !!c.activeWindow(), 8000);
    await invoke("rex_notify_click", { target: { server: c.server, session_id: sid, block_id: b1 } });
    ck("click on a Windows notification: from another session", await until(() => there(b1), 10000), { at: c.current(), w: c.activeWindow()?.focused_block_id });
    await c.openSession(c.server, { session_id: home, label: "" });
    await until(() => c.current()?.session_id === home && !!c.activeWindow(), 8000);
    // Maybe stuck: the same screen (digits aside) for 10 minutes while working.
    await until(() => progs.get(c.server, sid, b2)?.state === "working", 10000);
    let t = 1_000_000;
    let screen = "● Bash(cargo test)\n  ⎿ Running… (12s)\n✻ Working… (3m 12s · esc to interrupt)";
    stuck.read = async (_s, x, b) => (x === sid && b === b2 ? screen : `${Math.random()}`);
    stuck.now = () => t;
    setSetting("agents.stuckMinutes", 10);
    await stuck.tick();
    t += 5 * 60_000;
    screen = screen.replace("12s", "41s").replace("3m 12s", "8m 41s");
    await stuck.tick();
    ck("5 minutes, only the timers moved: not yet", !stuck.has(c.server, sid, b2));
    t += 6 * 60_000;
    await stuck.tick();
    ck("11 minutes: marked", stuck.has(c.server, sid, b2));
    ck("…and told once", w.__rexAlerts.filter((a: any) => a.block === b2 && a.title === "Maybe stuck").length === 1, w.__rexAlerts.map((a: any) => a.title));
    await tick();
    ck("…shown in the sidebar", !!document.querySelector("[data-stuck]"));
    t += 60_000;
    await stuck.tick();
    ck("…not told again", w.__rexAlerts.filter((a: any) => a.block === b2 && a.title === "Maybe stuck").length === 1);
    screen += "\n● Tests passed";
    await stuck.tick();
    ck("new output: not marked any more", !stuck.has(c.server, sid, b2));
    setSetting("agents.stuckMinutes", 0);
    t += 30 * 60_000;
    await stuck.tick();
    ck("setting 0: never", !stuck.has(c.server, sid, b2));
  } finally {
    stuck.read = realRead;
    stuck.now = realNow;
    setSetting("agents.stuckMinutes", 10);
    delete w.__rexNotifyResult;
    for (const x of toasts.filter((t: any) => String(t.key ?? "").startsWith("alert:"))) dismiss(x.id);
    if (home) await destroy(c, home);
    await destroy(c, sid);
  }
  r.pass = Object.values(r.checks as any).every(Boolean);
}

/** e-updates: the Rex update reminder, from made-up manifests (no network, no OS notification). */
async function rexUpdatesTest(c: CtxE, out: Out) {
  const r: Out = { checks: {} };
  out.updates = r;
  const ck = (name: string, ok: boolean, detail?: unknown) => (((r.checks as any)[name] = ok), detail !== undefined && ((r as any)[name] = detail));
  const manifest = (v: string) => ({
    Data: { PackageIdentifier: "Superlogical.RexServer", Versions: [{ PackageVersion: "1.0.1", Installers: [{ InstallerUrl: "https://x/download/rex/stable/aaaaaaaa/rex.zip" }] }, { PackageVersion: v, Installers: [{ InstallerUrl: "https://x/download/rex/stable/0123456789abcdef/rex-windows-amd64.zip" }] }] },
  });
  const srv = (c.servers?.() ?? []).filter((s) => s.id === c.server);
  const ours = () => toasts.filter((t: any) => t.key === "rex-update");
  const clear = () => ours().forEach((t: any) => dismiss(t.id));
  localStorage.removeItem("rex4w.rexUpdateNotified");
  clear();
  ck("parse: newest version and its commit", JSON.stringify(parseManifest(manifest("99.0.0"))) === JSON.stringify({ version: "99.0.0", commit: "0123456789abcdef" }));
  ck("version order", cmpVersion("1.0.10", "1.0.9") === 1 && cmpVersion("1.0.1", "1.0.1") === 0 && cmpVersion("1.0", "1.0.1") === -1);
  await rexUpdates.check(srv, { force: true, manifest: manifest("99.0.0"), onshow: (id) => c.openPanel?.(id) });
  const u = rexUpdates.forServer(c.server);
  ck("behind: update found for the server", u?.latest.version === "99.0.0" && !!u.current, u);
  ck("…with the command for its system", u?.command === "winget upgrade Superlogical.RexServer --source rex", u?.command);
  ck("one notice", ours().length === 1, ours().map((t: any) => t.text));
  ours()[0]?.action?.run();
  await until(() => !!document.querySelector("[data-rex-update='99.0.0'] [data-rex-update-cmd]"), 8000);
  ck("server panel shows it with the command", document.querySelector("[data-rex-update-cmd]")?.textContent === "winget upgrade Superlogical.RexServer --source rex" && c.panelServer?.() === c.server);
  c.openPanel?.(null);
  clear();
  await rexUpdates.check(srv, { force: true, manifest: manifest("99.0.0") });
  ck("same version: no second notice", ours().length === 0);
  await rexUpdates.check(srv, { force: true, manifest: { nonsense: true } });
  ck("bad manifest: kept the last one, silent", rexUpdates.latest?.version === "99.0.0" && ours().length === 0);
  setSetting("updates.rex", false);
  await rexUpdates.check(srv, { force: true, manifest: manifest("99.1.0") });
  ck("setting off: nothing shown", !rexUpdates.forServer(c.server) && ours().length === 0);
  setSetting("updates.rex", true);
  const cur = rexUpdates.versions[c.server]?.rex_version ?? "1.0.1";
  await rexUpdates.check(srv, { force: true, manifest: manifest(cur) });
  ck("up to date: no update", !rexUpdates.forServer(c.server) && ours().length === 0);
  ck("how-to per system", upgradeHow("linux_amd64").command?.includes("apt") === true && upgradeHow("darwin_arm64").command === null && upgradeHow("windows_amd64").command?.startsWith("winget") === true);
  localStorage.removeItem("rex4w.rexLatest");
  localStorage.removeItem("rex4w.rexUpdateNotified");
  r.pass = Object.values(r.checks as any).every(Boolean);
}

async function agentTabs(c: CtxE, out: Out) {
  const r: Record<string, unknown> = {};
  out.agentTabs = r;
  await c.newSession(c.server, "rex4w-test-e-agenttabs");
  const sid = c.current()?.session_id;
  const raw = (method: string, payload: unknown) => invoke<any>("rex_call", { server: c.server, method, payload });
  const stripLabels = () => [...document.querySelectorAll("nav.tabs .tab .tab-label .sl")].map((e) => e.textContent?.trim());
  const chip = () => document.querySelector<HTMLButtonElement>("[data-agent-chip]");
  try {
    const mine = c.activeWindow()!.window_id;
    r.mineKnown = tabOrigin.known[`${c.server}|${mine}`] === "mine";
    // Mine, made through the app, and named by hand: still mine.
    await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: false });
    const a = await raw("session.new_window", { session_id: sid, layout: { block: { flavor: SHELL, label: "build-pr" } }, focus: false });
    await raw("session.new_window", { session_id: sid, layout: { block: { flavor: SHELL, label: "test-pr" } }, focus: false });
    await until(() => (c.view()?.windows ?? []).length === 4, 8000);
    await until(() => !!chip(), 4000);
    r.chip = chip()?.querySelector("span")?.textContent;
    r.stripBefore = stripLabels();
    r.folded = r.chip === "2" && (r.stripBefore as string[]).length === 2 && !(r.stripBefore as string[]).some((l) => /build-pr|test-pr/.test(l ?? ""));
    chip()!.click();
    await tick();
    await c.sleep(200);
    const open = stripLabels();
    r.stripOpen = open;
    r.opensInPlace = open.length === 4 && /build-pr/.test(open[2] ?? "") && chip()?.getAttribute("aria-expanded") === "true";
    chip()!.click();
    await c.sleep(200);
    r.closesAgain = stripLabels().length === 2;
    // The active tab shows even folded.
    await c.act("session.focus_window", { window_id: a.window_id });
    await c.sleep(600);
    r.activeShown = stripLabels().length === 3 && !!chip()?.classList.contains("holds");
    // Said otherwise from the tab's menu: back among the user's tabs.
    tabOrigin.mark(c.server, a.window_id, "mine");
    await c.sleep(200);
    r.unmarked = chip()?.querySelector("span")?.textContent === "1";
    tabOrigin.mark(c.server, a.window_id, "agent");
    // The setting off: no chip, every tab in the strip.
    setSetting("tabs.groupAgent", false);
    await c.sleep(200);
    r.settingOff = !chip() && stripLabels().length === 4;
    setSetting("tabs.groupAgent", true);
    // A pane renamed here makes its tab the user's.
    await c.act("session.focus_window", { window_id: mine });
    r.pass = r.mineKnown && r.folded && r.opensInPlace && r.closesAgain && r.activeShown && r.unmarked && r.settingOff;
  } finally {
    setSetting("tabs.groupAgent", true);
    await destroy(c, sid);
  }
}

export async function autotestE(name: string, out: Out, c: CtxE) {
  await c.sleep(1000);
  const want = (n: string) => name === "e-all" || name === `e-${n}`;
  if (want("titles")) await titles(c, out).catch((e) => (out.titlesError = `${e}`));
  if (want("theme")) await themeTest(c, out).catch((e) => (out.themeError = `${e}`));
  if (want("dash")) await dash(c, out).catch((e) => (out.dashError = `${e}`));
  if (want("clients")) await clientsTest(c, out).catch((e) => (out.clientsError = `${e}`));
  if (want("size")) await sizeTest(c, out).catch((e) => (out.sizeError = `${e}`));
  if (want("kinds")) await kinds(c, out).catch((e) => (out.kindsError = `${e}`));
  if (want("restore")) await restoreTest(c, out).catch((e) => (out.restoreError = `${e}`));
  if (want("restore")) await restoreKept(c, out).catch((e) => (out.restoreKeptError = `${e}`));
  if (want("agenttabs")) await agentTabs(c, out).catch((e) => (out.agentTabsError = `${e}`));
  if (want("updates")) await rexUpdatesTest(c, out).catch((e) => (out.updatesError = `${e}`));
  if (want("notify")) await notifyTest(c, out).catch((e) => (out.notifyError = `${e}`));
  if (want("ime")) await imeTest(c, out).catch((e) => (out.imeError = `${e}`));
  if (want("bcast")) await bcastTest(c, out).catch((e) => (out.bcastError = `${e}`));
  // Uses the real clipboard: only when asked for by name.
  if (name === "e-copy") await copyTest(c, out).catch((e) => (out.copyError = `${e}`));
  const parts = ["titles", "theme", "dash", "clients", "size", "kinds", "notify", "ime", "bcast", ...(name === "e-copy" ? ["copy"] : [])].filter((n) => want(n) || n === "copy").map((n) => (out[n === "clients" ? "clients" : n] as any)?.pass);
  out.pass = parts.length > 0 && parts.every(Boolean);
}
