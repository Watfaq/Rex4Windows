// Self-test for tab switching speed and undo close: REX4W_AUTOTEST=h-all.
// Run it against a throwaway server (REX_PIPE, see README). It makes one
// session labeled rex4w-test-h with 4 tabs of 2 panes and destroys it at the end.
import { invoke } from "@tauri-apps/api/core";
import { rex, leaves, SHELL, type View, type Win } from "./rex";
import { toasts } from "./notify.svelte";
import { stats as webglStats } from "./webglPool";
import { setSetting } from "./settings.svelte";

export type HCtx = {
  current: () => { server: string; session_id: string } | null;
  view: () => View | null;
  activeWindow: () => Win | null;
  status: () => string;
  newSession: (server: string, label: string) => Promise<void>;
  sessions: () => { session_id: string; label?: string }[];
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  focusTab: (w: Win) => unknown;
  undoClose: () => Promise<any>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

async function until(f: () => boolean, ms = 10000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (f()) return true;
    await sleep(5);
  }
  return false;
}

const blocksOf = (w: Win) => w.layers.flatMap((l) => leaves(l.layout).map((x) => x.block_id));
const screen = (b: string) => {
  const t = (window as any).__rexTerms?.[b];
  if (!t) return "";
  const out: string[] = [];
  for (let i = 0; i < t.buffer.active.length; i++) out.push(t.buffer.active.getLine(i)?.translateToString(true) ?? "");
  return out.join("\n");
};
/** The pane is on screen (in the DOM, not in a background tab) and shows `text`. */
const shown = (b: string, text: string) => {
  const el = document.querySelector<HTMLElement>(`.pane[data-block="${b}"]`);
  return !!el && getComputedStyle(el).visibility !== "hidden" && el.offsetWidth > 0 && screen(b).includes(text);
};

export async function autotestH(name: string, c: HCtx) {
  const report: Record<string, any> = { name, checks: {} };
  const ok = (k: string, v: boolean) => (report.checks[k] = v);
  // Count Svelte's "effect loops forever" errors and any other uncaught ones.
  const errors: string[] = [];
  const origError = console.error;
  console.error = (...a: unknown[]) => {
    errors.push(a.map(String).join(" ").slice(0, 200));
    origError(...a);
  };
  const onErr = (e: ErrorEvent) => errors.push(`${e.message}`.slice(0, 200));
  window.addEventListener("error", onErr);
  const extra: string[] = [];
  let mainSid: string | undefined;
  try {
    // Undo with nothing closed: a gentle note, not an error, and no loop.
    const before = toasts.length;
    await c.undoClose();
    await sleep(300);
    report.undoNothing = { status: c.status(), toasts: toasts.map((t) => `${t.kind}:${t.key}:${t.text}`) };
    ok("undo nothing: no error status", !c.status());
    ok("undo nothing: one info note", toasts.filter((t) => t.key === "undo" && t.kind === "info").length === 1 && toasts.length >= before);

    await c.newSession("local", "rex4w-test-h");
    await until(() => !!c.view()?.windows?.length);
    mainSid = c.current()?.session_id;
    for (let i = 1; i < 4; i++) await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: true });
    await until(() => (c.view()?.windows?.length ?? 0) === 4);
    for (const w of (c.view()?.windows ?? [])) {
      await c.act("session.new_split", { window_id: w.window_id, direction: "horizontal", side: "after", layout: { block: { flavor: SHELL } }, focus: false });
    }
    await until(() => (c.view()?.windows ?? []).every((w) => blocksOf(w).length === 2));
    const wins = () => c.view()?.windows ?? [];
    const marks: Record<string, string> = {};
    // Put a marker on every pane's screen.
    for (const [i, w] of wins().entries()) {
      c.focusTab(w);
      await until(() => c.activeWindow()?.window_id === w.window_id);
      for (const [j, b] of blocksOf(w).entries()) {
        const m = `hmark-${i}-${j}`;
        marks[b] = m;
        await until(() => !!(window as any).__rexTerms?.[b] && screen(b).includes(">"), 15000);
        await invoke("rex_input", { server: "local", sessionId: c.current()!.session_id, blockId: b, items: [{ write: `echo ${m}\r` }] }).catch(() => {});
      }
    }
    await until(() => Object.entries(marks).every(([b, m]) => !document.querySelector(`.pane[data-block="${b}"]`) || screen(b).includes(m)), 15000);
    await sleep(500);

    // Switch tabs: from the click until the tab's panes show their content.
    const times: number[] = [];
    for (let n = 0; n < 12; n++) {
      const w = wins()[n % 4];
      if (c.activeWindow()?.window_id === w.window_id) continue;
      const t0 = performance.now();
      c.focusTab(w);
      const done = await until(() => blocksOf(w).every((b) => shown(b, marks[b])), 15000);
      await frame();
      times.push(done ? Math.round(performance.now() - t0) : -1);
      await sleep(150);
    }
    report.switchMs = times;
    report.heapMB = Math.round(((performance as any).memory?.usedJSHeapSize ?? 0) / 1e6);
    const sorted = times.filter((t) => t >= 0).sort((a, b) => a - b);
    report.switchMedianMs = sorted[Math.floor(sorted.length / 2)];
    report.switchMaxMs = sorted[sorted.length - 1];
    ok("switch: every tab showed", times.every((t) => t >= 0));
    ok("switch: median under 50ms", (report.switchMedianMs ?? 1e9) < 50);
    try {
      report.webgl = webglStats();
    } catch {}

    // Keys go to the visible pane, not a background one.
    const fb = c.activeWindow()?.focused_block_id;
    await sleep(300);
    const focusedPane = document.activeElement?.closest<HTMLElement>(".pane")?.dataset.block;
    report.focus = { expected: fb, actual: focusedPane };
    ok("focus: on the visible tab's pane", !!fb && focusedPane === fb);

    // Typing: a key pressed in the pane until it shows on screen.
    if (fb) {
      const ta = document.querySelector<HTMLTextAreaElement>(`.pane[data-block="${fb}"] textarea`);
      const lastLine = () => {
        const t = (window as any).__rexTerms?.[fb];
        return t ? (t.buffer.active.getLine(t.buffer.active.baseY + t.buffer.active.cursorY)?.translateToString(true) ?? "") : "";
      };
      const typed: number[] = [];
      for (let n = 1; n <= 20 && ta; n++) {
        const t0 = performance.now();
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "q", code: "KeyQ", keyCode: 81, bubbles: true, cancelable: true }));
        ta.dispatchEvent(new KeyboardEvent("keyup", { key: "q", code: "KeyQ", keyCode: 81, bubbles: true, cancelable: true }));
        const seen = await until(() => (lastLine().match(/q/g)?.length ?? 0) >= n, 3000);
        await frame();
        typed.push(seen ? Math.round(performance.now() - t0) : -1);
        await sleep(40);
      }
      const ts = typed.filter((t) => t >= 0).sort((a, b) => a - b);
      report.typeMs = typed;
      report.typeMedianMs = ts[Math.floor(ts.length / 2)];
      ok("typing: every key echoed", typed.length === 20 && typed.every((t) => t >= 0));
      // Clipboard (the test clipboard, never the real one): Ctrl+Insert copies,
      // Shift+Insert pastes, right-click opens the menu, multi-line paste asks.
      const W = window as any;
      const term = W.__rexTerms[fb];
      const kd = (init: KeyboardEventInit) => ta?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
      await invoke("rex_input", { server: "local", sessionId: c.current()!.session_id, blockId: fb, items: [{ write: "\x03" }] }).catch(() => {});
      await sleep(300);
      term.selectAll();
      kd({ key: "Insert", code: "Insert", ctrlKey: true });
      ok("clip: Ctrl+Insert copies", typeof W.__rexClipboard === "string" && W.__rexClipboard.length > 0 && !term.hasSelection());
      W.__rexClipboard = "echo pasted-ok";
      kd({ key: "Insert", code: "Insert", shiftKey: true });
      ok("clip: Shift+Insert pastes", await until(() => lastLine().includes("echo pasted-ok"), 3000));
      // The menu offers Copy only with a selection (Ctrl+Insert above cleared it).
      term.selectAll();
      const hostEl = document.querySelector<HTMLElement>(`.pane[data-block="${fb}"] .xterm-host`);
      hostEl?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }));
      await sleep(200);
      const menu = document.querySelector('[role="menu"][aria-label="Terminal"]');
      report.contextMenu = [...(menu?.querySelectorAll("button") ?? [])].map((b) => b.textContent?.trim());
      ok("clip: right-click menu", !!menu && report.contextMenu.some((t: string) => t.startsWith("Copy")) && report.contextMenu.some((t: string) => t.startsWith("Paste")));
      menu?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(200);
      ok("clip: menu closes", !document.querySelector('[role="menu"][aria-label="Terminal"]'));
      term.clearSelection();
      setSetting("terminal.warnMultilinePaste", true);
      W.__rexClipboard = "echo one\necho two\n";
      kd({ key: "v", code: "KeyV", ctrlKey: true });
      ok("clip: multi-line paste asks", await until(() => !!document.querySelector(".paste-warn"), 2000));
      [...document.querySelectorAll<HTMLButtonElement>(".paste-warn button")].find((b) => b.textContent === "Cancel")?.click();
      await sleep(300);
      ok("clip: cancel pastes nothing", !document.querySelector(".paste-warn") && !screen(fb).includes("echo two"));
      setSetting("terminal.warnMultilinePaste", false);
      // Clear the line.
      await invoke("rex_input", { server: "local", sessionId: c.current()!.session_id, blockId: fb, items: [{ write: "\x03" }] }).catch(() => {});
      await sleep(300);
    }

    // Menus: only one open at a time; Escape, window blur and a tab switch close them.
    {
      const btn = (label: string) => document.querySelector<HTMLButtonElement>(`nav.tabs button[aria-label="${label}"]`);
      const menus = () => [...document.querySelectorAll('[role="menu"]')].map((m) => m.getAttribute("aria-label"));
      const more = btn("More");
      const chevron = btn("New tab with…");
      more?.click();
      await sleep(150);
      report.menusAfterMore = menus();
      chevron?.click();
      await sleep(150);
      report.menusAfterChevron = menus();
      ok("menus: one at a time", !!more && !!chevron && menus().length === 1 && menus()[0] === "New tab with");
      more?.click();
      await sleep(150);
      ok("menus: back to More only", menus().length === 1 && menus()[0] === "More");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(150);
      ok("menus: Escape closes", menus().length === 0);
      more?.click();
      await sleep(150);
      window.dispatchEvent(new FocusEvent("blur"));
      await sleep(150);
      ok("menus: window blur closes", menus().length === 0);
      more?.click();
      await sleep(150);
      const other = document.querySelector<HTMLButtonElement>("nav.tabs .tab:not(.active) .tab-label");
      other?.click();
      await sleep(300);
      ok("menus: tab switch closes", !!other && menus().length === 0);
    }

    // Close a tab and bring it back.
    const victim = wins()[1];
    const vBlocks = blocksOf(victim);
    await c.act("session.close_window", { window_id: victim.window_id, undoable: true });
    await until(() => !wins().some((w) => w.window_id === victim.window_id));
    ok("undo tab: closed", !wins().some((w) => w.window_id === victim.window_id));
    const r = await c.undoClose();
    report.undoReply = r;
    await until(() => wins().some((w) => w.window_id === victim.window_id));
    ok("undo tab: back", wins().some((w) => w.window_id === victim.window_id));
    ok("undo tab: shown with content", await until(() => vBlocks.every((b) => shown(b, marks[b])), 10000));

    // Close a pane and bring it back.
    const pb = vBlocks[1];
    await c.act("block.close", { block_id: pb, undoable: true });
    await until(() => !wins().some((w) => blocksOf(w).includes(pb)));
    await c.undoClose();
    ok("undo pane: back with content", await until(() => shown(pb, marks[pb]), 10000));
    ok("undo: no error status", !c.status());

    // A failing call shows one error note and doesn't loop.
    await c.act("session.focus_window", { window_id: "window:00000000-0000-0000-0000-000000000000" });
    await sleep(800);
    ok("error note: shown once", toasts.filter((t) => t.key === "status").length === 1);

    // Sessions end: closing the last tab, from the empty state, from the sidebar menu,
    // and when the last program exits. Rex itself keeps a session with no windows.
    {
      const origConfirm = window.confirm;
      window.confirm = () => true;
      const has = (sid: string) => c.sessions().some((s) => s.session_id === sid);
      const fresh = async (label: string) => {
        await c.newSession("local", label);
        await until(() => (c.view()?.windows ?? []).length === 1 && !!c.activeWindow());
        const sid = c.current()!.session_id;
        extra.push(sid);
        await until(() => has(sid), 5000);
        return sid;
      };
      const closeTabBtn = () => document.querySelector<HTMLButtonElement>('nav.tabs button[aria-label="Close tab"]');
      try {
        setSetting("session.endWithLastTab", true);
        const s1 = await fresh("rex4w-test-h-end1");
        closeTabBtn()?.click();
        ok("session: closing the last tab ends it", await until(() => !has(s1), 8000));

        setSetting("session.endWithLastTab", false);
        const s2 = await fresh("rex4w-test-h-end2");
        closeTabBtn()?.click();
        await until(() => (c.view()?.windows ?? []).length === 0, 5000);
        await sleep(300);
        ok("session: kept when the setting is off", has(s2) && !!document.querySelector(".empty-actions"));
        // Opening an already-empty session (as on startup) must never end it, setting on or off.
        setSetting("session.endWithLastTab", true);
        const sOther = await fresh("rex4w-test-h-other");
        document.querySelector<HTMLElement>(`li[data-id="${s2}"] .sess`)?.click();
        await until(() => c.current()?.session_id === s2, 5000);
        await sleep(4000);
        report.emptyReopen = { current: c.current()?.session_id === s2, alive: has(s2), windows: (c.view()?.windows ?? []).length };
        ok("session: opening an empty session keeps it", c.current()?.session_id === s2 && has(s2));
        // Reattaching (what a reconnect does) to a session with a tab must keep it and its tab.
        document.querySelector<HTMLElement>(`li[data-id="${sOther}"] .sess`)?.click();
        await until(() => c.current()?.session_id === sOther && (c.view()?.windows ?? []).length === 1, 5000);
        for (let i = 0; i < 3; i++) {
          document.querySelector<HTMLElement>(`li[data-id="${sOther}"] .sess`)?.click();
          await sleep(300);
        }
        await sleep(3000);
        ok("session: reattach keeps it", has(sOther) && (c.view()?.windows ?? []).length === 1);
        document.querySelector<HTMLElement>(`li[data-id="${s2}"] .sess`)?.click();
        await until(() => c.current()?.session_id === s2 && !!document.querySelector(".empty-actions"), 5000);
        setSetting("session.endWithLastTab", false);
        [...document.querySelectorAll<HTMLButtonElement>(".empty-actions button")].find((b) => b.textContent?.includes("End session"))?.click();
        ok("session: empty state ends it", await until(() => !has(s2), 8000));

        const s3 = await fresh("rex4w-test-h-end3");
        document.querySelector<HTMLElement>(`li[data-id="${s3}"] .sess`)?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        await sleep(200);
        const sm = document.querySelector('[role="menu"][aria-label="Session"]');
        report.sessionMenu = [...(sm?.querySelectorAll("button") ?? [])].map((b) => b.textContent?.trim());
        [...(sm?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => b.textContent?.includes("End session"))?.click();
        ok("session: sidebar menu ends it", !!sm && (await until(() => !has(s3), 8000)));

        setSetting("session.endWithLastTab", true);
        const s4 = await fresh("rex4w-test-h-end4");
        const fb4 = c.activeWindow()?.focused_block_id;
        await sleep(1500);
        await invoke("rex_input", { server: "local", sessionId: s4, blockId: fb4, items: [{ write: "exit\r" }] }).catch(() => {});
        ok("session: last program exiting ends it", await until(() => !has(s4), 10000));
      } finally {
        window.confirm = origConfirm;
        setSetting("session.endWithLastTab", true);
      }
    }
  } catch (e) {
    report.error = `${e}`;
  } finally {
    console.error = origError;
    window.removeEventListener("error", onErr);
    for (const sid of new Set([mainSid, c.current()?.session_id, ...extra])) if (sid) await rex.call("local", "session.destroy", { session_id: sid }).catch(() => {});
  }
  report.loopErrors = errors.filter((e) => e.includes("effect_update_depth")).length;
  report.errors = errors.slice(0, 5);
  ok("no effect loop", report.loopErrors === 0);
  report.pass = !report.error && Object.values(report.checks).every(Boolean);
  await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
}
