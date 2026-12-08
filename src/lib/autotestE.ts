// Self-tests for the agent dashboard, smart titles, attached clients and theme
// sync: REX4W_AUTOTEST=e-titles | e-dash | e-clients | e-theme | e-all.
// Run against a throwaway server (REX_PIPE). e-clients (and e-all) need the
// second-client helper running: `cargo run --example second_client --
// rex4w-test-e-clients` (it waits for the session). Sessions are labeled
// rex4w-test-e-* and destroyed at the end.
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
    r.pass = r.pwsh && r.cmd && r.headerFollows && (!distro || (r.wslRemembered && r.wslPane && /debian|ubuntu|linux|arch|fedora|alpine|opensuse/.test(String(r.wslKind)) && r.wslCell === r.wslKind && r.splitIsWsl && r.splitDistro === distro && r.wslEnv && r.wslImage && r.pwshImage));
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

export async function autotestE(name: string, out: Out, c: CtxE) {
  await c.sleep(1000);
  const want = (n: string) => name === "e-all" || name === `e-${n}`;
  if (want("titles")) await titles(c, out).catch((e) => (out.titlesError = `${e}`));
  if (want("theme")) await themeTest(c, out).catch((e) => (out.themeError = `${e}`));
  if (want("dash")) await dash(c, out).catch((e) => (out.dashError = `${e}`));
  if (want("clients")) await clientsTest(c, out).catch((e) => (out.clientsError = `${e}`));
  if (want("kinds")) await kinds(c, out).catch((e) => (out.kindsError = `${e}`));
  // Uses the real clipboard: only when asked for by name.
  if (name === "e-copy") await copyTest(c, out).catch((e) => (out.copyError = `${e}`));
  const parts = ["titles", "theme", "dash", "clients", "kinds", ...(name === "e-copy" ? ["copy"] : [])].filter((n) => want(n) || n === "copy").map((n) => (out[n === "clients" ? "clients" : n] as any)?.pass);
  out.pass = parts.length > 0 && parts.every(Boolean);
}
