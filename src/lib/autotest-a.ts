// Self-test scenarios for program status, undo close, MRU switching,
// renames and moves: REX4W_AUTOTEST=a-status | a-undo | a-mru | a-rename |
// a-move | a-all. Run them against a throwaway server (REX_PIPE, see README):
// focus_history.reverse steps through every focus change the user made on a
// server. Sessions are labeled rex4w-test-a-* and destroyed at the end.
import { invoke } from "@tauri-apps/api/core";
import { rex, leaves, SHELL, type Session, type View, type Win } from "./rex";
import type { Moves } from "./moves";
import { settings } from "./settings.svelte";
import type { status as Status } from "./status.svelte";

export type Ctx = {
  server: string;
  current: () => { server: string; session_id: string } | null;
  view: () => View | null;
  activeWindow: () => Win | null;
  sessions: () => Session[];
  status: () => string;
  trayReport: () => unknown;
  progs: typeof Status;
  moves: () => Moves | null;
  newSession: (server: string, label: string) => Promise<void>;
  openSession: (server: string, s: Session) => Promise<void>;
  refreshSessions: (server: string) => Promise<void>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  undoClose: () => Promise<any>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const report = (r: unknown) => invoke("rex_autotest_report", { report: r });

async function until(f: () => boolean, ms = 8000) {
  for (let t = 0; t < ms; t += 100) {
    if (f()) return true;
    await sleep(100);
  }
  return false;
}

const blocks = (w: Win | null | undefined) => (w ? w.layers.flatMap((l) => leaves(l.layout).map((x) => x.block_id)) : []);
const panes = (c: Ctx) => (c.view()?.windows ?? []).map((w) => blocks(w).length);

/** Keys pressed on whatever has focus, as the user would. */
function key(type: "keydown" | "keyup", k: string, code: string, mods: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent(type, { key: k, code, bubbles: true, cancelable: true, ...mods }));
}

async function dblclickRename(el: Element | null, label: string) {
  if (!el) return false;
  el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await sleep(300);
  const input = document.querySelector<HTMLInputElement>("input.edit");
  if (!input) return false;
  input.value = label;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  return true;
}

/** Drag from one element to another with pointer events. */
async function dragTo(from: Element, to: Element) {
  const a = from.getBoundingClientRect(),
    b = to.getBoundingClientRect();
  const ax = a.left + 30,
    ay = a.top + a.height / 2;
  const bx = b.left + b.width / 2,
    by = b.top + b.height / 2;
  from.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: ax, clientY: ay }));
  for (let i = 1; i <= 5; i++)
    window.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, clientX: ax + ((bx - ax) * i) / 5, clientY: ay + ((by - ay) * i) / 5 }),
    );
  window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: bx, clientY: by }));
}

/** A terminal that reports program status with OSC 7501, then idles. */
function statusScript() {
  const r = (s: string) => `Write-Host -NoNewline ($e+']7501;${s}'+$e+'\\');`;
  return [
    "$e=[char]27;",
    "Start-Sleep 2;",
    r("state=working"),
    "Start-Sleep 2;",
    r("state=blocked:kind=question"),
    "Start-Sleep 2;",
    r("state=error"),
    "Start-Sleep 2;",
    r("state=done"),
    "Start-Sleep 600",
  ].join(" ");
}

async function scenarioStatus(c: Ctx, out: Record<string, unknown>) {
  const r = await rex.call(c.server, "session.create", {
    label: "rex4w-test-a-status",
    initial_windows: [
      {
        layout: {
          block: {
            flavor: SHELL,
            label: "status-script",
            options: { shell: "none", command: ["powershell.exe", "-NoProfile", "-Command", statusScript()] },
          },
        },
      },
    ],
  });
  await c.refreshSessions(c.server);
  await c.openSession(c.server, { session_id: r.session_id, label: "rex4w-test-a-status" });
  const block = r.initial_windows[0].block_ids[0];
  const seen: string[] = [];
  const dom: Record<string, string[]> = { pane: [], tab: [], sidebar: [] };
  const push = (arr: string[], v: string | undefined) => v && arr[arr.length - 1] !== v && arr.push(v);
  let trayWhileWaiting: unknown = null;
  for (let t = 0; t < 120 && seen[seen.length - 1] !== "finished"; t++) {
    await sleep(100);
    const st = c.progs.get(c.server, r.session_id, block)?.state;
    push(seen, st);
    push(dom.pane, document.querySelector<HTMLElement>(".panes .ph [data-status]")?.dataset.status);
    push(dom.tab, document.querySelector<HTMLElement>(".tab [data-status]")?.dataset.status);
    push(dom.sidebar, document.querySelector<HTMLElement>("li [data-status]")?.dataset.status);
    if (st === "waiting" && !trayWhileWaiting) {
      await sleep(400);
      trayWhileWaiting = c.trayReport();
    }
  }
  out.statusSeen = seen;
  out.statusDom = dom;
  out.trayWhileWaiting = trayWhileWaiting;
  // A program that exits with an error code.
  const nw = await c.act("session.new_window", {
    layout: { block: { flavor: SHELL, options: { shell: "none", command: ["cmd.exe", "/c", "ping -n 2 127.0.0.1 >nul & exit 3"] } } },
    focus: false,
  });
  const failed = nw?.block_ids?.[0];
  await until(() => c.progs.get(c.server, r.session_id, failed)?.state === "failed", 8000);
  out.exitedState = c.progs.get(c.server, r.session_id, failed)?.state ?? "(gone)";
  await sleep(500);
  out.trayAfter = c.trayReport();
  await rex.call(c.server, "session.destroy", { session_id: r.session_id });
}

async function scenarioUndo(c: Ctx, out: Record<string, unknown>) {
  await c.newSession(c.server, "rex4w-test-a-undo");
  await sleep(1500);
  const sid = c.current()!.session_id;
  const w0 = c.activeWindow()!;
  await c.act("session.new_split", { anchor_id: w0.focused_block_id, direction: "horizontal", side: "after", layout: { block: { flavor: SHELL } }, focus: true });
  await until(() => panes(c)[0] === 2);
  const closed = c.activeWindow()!.focused_block_id!;
  out.undoBefore = panes(c);
  await c.act("block.close", { block_id: closed, undoable: true });
  await until(() => panes(c)[0] === 1);
  out.undoAfterClose = panes(c);
  // Ctrl+Shift+T, as typed.
  key("keydown", "T", "KeyT", { ctrlKey: true, shiftKey: true });
  await until(() => panes(c)[0] === 2);
  out.undoAfterCtrlShiftT = panes(c);
  out.undoBlockBack = blocks(c.view()?.windows?.[0]).includes(closed);
  // A tab.
  await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: true });
  await until(() => panes(c).length === 2);
  const tab = c.activeWindow()!.window_id;
  await c.act("session.close_window", { window_id: tab, undoable: true });
  await until(() => panes(c).length === 1);
  out.undoTabsAfterClose = panes(c).length;
  const r = await c.undoClose();
  await until(() => panes(c).length === 2);
  out.undoTabsAfterUndo = panes(c).length;
  out.undoTabSameId = r?.window_id === tab;
  // The whole session.
  await rex.call(c.server, "session.destroy", { session_id: sid, undoable: true });
  await until(() => c.current() === null && !c.sessions().some((s) => s.session_id === sid));
  out.undoSessionGone = !c.sessions().some((s) => s.session_id === sid);
  await c.undoClose();
  await until(() => c.current()?.session_id === sid && !!c.view());
  out.undoSessionBack = c.current()?.session_id === sid;
  out.undoSessionPanes = panes(c);
  await sleep(1500);
  out.undoPanesShown = document.querySelectorAll(".pane .xterm").length;
  out.undoPanesExpected = blocks(c.activeWindow()).length;
  await rex.call(c.server, "session.destroy", { session_id: sid });
}

async function scenarioMru(c: Ctx, out: Record<string, unknown>) {
  await c.newSession(c.server, "rex4w-test-a-mru");
  await sleep(1500);
  const sid = c.current()!.session_id;
  const first = c.activeWindow()!;
  const firstBlock = first.focused_block_id!;
  await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: true });
  await until(() => c.activeWindow()?.window_id !== first.window_id);
  const second = c.activeWindow()!;
  await sleep(500);
  // Ctrl+Tab: back to the first tab, live, with the switcher open (setting "recent";
  // by default Ctrl+Tab goes to the next tab, t-all checks that). In memory only.
  settings["tabs.ctrlTab"] = "recent";
  key("keydown", "Control", "ControlLeft", { ctrlKey: true });
  key("keydown", "Tab", "Tab", { ctrlKey: true });
  await sleep(800);
  out.mruOverlay = [...document.querySelectorAll(".mru .row")].map((e) => e.textContent?.trim());
  key("keyup", "Control", "ControlLeft");
  await until(() => c.activeWindow()?.window_id === first.window_id);
  out.mruBackToFirst = c.activeWindow()?.window_id === first.window_id && c.activeWindow()?.focused_block_id === firstBlock;
  out.mruOverlayClosed = await until(() => !document.querySelector(".mru"), 2000);
  // Again: the most recent place is now the second tab.
  key("keydown", "Tab", "Tab", { ctrlKey: true });
  await sleep(600);
  key("keyup", "Control", "ControlLeft");
  await until(() => c.activeWindow()?.window_id === second.window_id);
  out.mruToggleBack = c.activeWindow()?.window_id === second.window_id;
  // Across sessions: a second session, then Ctrl+Tab returns to the first one.
  await c.newSession(c.server, "rex4w-test-a-mru2");
  await sleep(1500);
  const sid2 = c.current()!.session_id;
  key("keydown", "Tab", "Tab", { ctrlKey: true });
  await sleep(800);
  key("keyup", "Control", "ControlLeft");
  await until(() => c.current()?.session_id === sid);
  out.mruAcrossSessions = c.current()?.session_id === sid;
  await rex.call(c.server, "session.destroy", { session_id: sid2 });
  await rex.call(c.server, "session.destroy", { session_id: sid });
}

async function scenarioRename(c: Ctx, out: Record<string, unknown>) {
  await c.newSession(c.server, "rex4w-test-a-rename");
  await sleep(1500);
  const sid = c.current()!.session_id;
  const li = [...document.querySelectorAll("aside li button")].find((b) => b.textContent?.includes("rex4w-test-a-rename"));
  out.renameSessionInput = await dblclickRename(li ?? null, "rex4w-test-a-renamed");
  await until(() => c.sessions().some((s) => s.label === "rex4w-test-a-renamed"));
  out.renameSession = c.sessions().find((s) => s.session_id === sid)?.label;
  out.renameTabInput = await dblclickRename(document.querySelector(".tab .tab-label"), "tab-renamed");
  await until(() => c.activeWindow()?.label === "tab-renamed");
  out.renameTab = c.activeWindow()?.label;
  out.renameTabShown = document.querySelector(".tab .tab-label")?.textContent?.trim();
  out.renamePaneInput = await dblclickRename(document.querySelector(".panes .ph .label"), "pane-renamed");
  const b = c.activeWindow()!.focused_block_id;
  const label = () => c.activeWindow()?.layers.flatMap((l) => l.blocks ?? []).find((x) => x.block_id === b)?.label;
  await until(() => label() === "pane-renamed");
  out.renamePane = label();
  out.renamePaneShown = document.querySelector(".panes .ph .label")?.textContent?.trim();
  await rex.call(c.server, "session.destroy", { session_id: sid });
}

async function scenarioMove(c: Ctx, out: Record<string, unknown>) {
  await c.newSession(c.server, "rex4w-test-a-move2");
  await sleep(1000);
  const sid2 = c.current()!.session_id;
  await c.newSession(c.server, "rex4w-test-a-move1");
  await sleep(1500);
  const sid = c.current()!.session_id;
  const w = c.activeWindow()!;
  const a = w.focused_block_id!;
  await c.act("session.new_split", { anchor_id: a, direction: "horizontal", side: "after", layout: { block: { flavor: SHELL } }, focus: true });
  await until(() => panes(c)[0] === 2);
  const b = blocks(c.activeWindow()).find((x) => x !== a)!;
  out.moveOrderBefore = blocks(c.activeWindow()).map((x) => (x === a ? "a" : "b"));
  await c.moves()!.swap(a, b);
  await until(() => blocks(c.activeWindow())[0] === b);
  out.moveOrderAfterSwap = blocks(c.activeWindow()).map((x) => (x === a ? "a" : "b"));
  // Focus b, then drag the tab's shared title bar (it carries the focused
  // pane) onto pane a: swaps back.
  await c.act("session.focus_block", { block_id: b });
  await until(() => document.querySelector<HTMLElement>(".panes .ph")?.dataset.block === b, 4000);
  await sleep(500);
  out.moveBarFollowsFocus = document.querySelector<HTMLElement>(".panes .ph")?.dataset.block === b;
  out.moveTitleBars = document.querySelectorAll(".panes .ph").length;
  const pa = [...document.querySelectorAll<HTMLElement>(".pane")].find((p) => p.dataset.id === a);
  const bar = document.querySelector<HTMLElement>(".panes .ph");
  if (pa && bar) await dragTo(bar, pa);
  await until(() => blocks(c.activeWindow())[0] === a, 4000);
  out.moveOrderAfterDrag = blocks(c.activeWindow()).map((x) => (x === a ? "a" : "b"));
  // b to a new tab, then back into the first tab.
  await c.moves()!.toNewWindow(b);
  await until(() => panes(c).join() === "1,1");
  out.moveTabsAfterNewTab = panes(c);
  await c.moves()!.toWindow(b, w.window_id);
  await until(() => panes(c).length === 1);
  out.moveTabsAfterBack = panes(c);
  // b to the other session.
  await c.moves()!.blockToSession(b, sid2);
  await until(() => panes(c).join() === "1");
  out.moveHereAfterToSession = panes(c);
  const v2 = await rex.call<View>(c.server, "session.view", { session_id: sid2 });
  out.moveThereAfterToSession = (v2.windows ?? []).map((x) => blocks(x).length);
  out.moveBlockArrived = (v2.windows ?? []).some((x) => blocks(x).includes(b));
  // Drag the tab onto the other session in the sidebar.
  await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: true });
  await until(() => panes(c).length === 2);
  await sleep(500);
  const tab = [...document.querySelectorAll(".tab")][1];
  const target = [...document.querySelectorAll<HTMLElement>("aside li[data-drop]")].find((li) => li.dataset.id === sid2);
  if (tab && target) await dragTo(tab, target);
  await until(() => panes(c).length === 1, 4000);
  const v3 = await rex.call<View>(c.server, "session.view", { session_id: sid2 });
  out.moveTabDragHere = panes(c).length;
  out.moveTabDragThere = (v3.windows ?? []).length;
  await rex.call(c.server, "session.destroy", { session_id: sid });
  await rex.call(c.server, "session.destroy", { session_id: sid2 });
}

const SCENARIOS: Record<string, (c: Ctx, out: Record<string, unknown>) => Promise<void>> = {
  "a-status": scenarioStatus,
  "a-undo": scenarioUndo,
  "a-mru": scenarioMru,
  "a-rename": scenarioRename,
  "a-move": scenarioMove,
};

export async function autotestA(name: string, c: Ctx) {
  const names = name === "a-all" ? Object.keys(SCENARIOS) : [name];
  for (const n of names) {
    const out: Record<string, unknown> = { name: n };
    try {
      await SCENARIOS[n](c, out);
    } catch (e) {
      out.error = `${e}`;
      // Leave nothing behind.
      for (const s of c.sessions()) if (s.label.startsWith("rex4w-test-a-")) await rex.call(c.server, "session.destroy", { session_id: s.session_id }).catch(() => {});
    }
    out.uiStatus = c.status();
    await report(out);
    await c.refreshSessions(c.server);
  }
  await c.refreshSessions(c.server);
  await report({ name, done: true, leftover: c.sessions().filter((s) => s.label.startsWith("rex4w-test-a-")).map((s) => s.label) });
}
