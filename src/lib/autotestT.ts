// Self-test t-all (scripts/run-p.ps1 -Scenario t-all): tabs and panes named
// after the title a program sets (without spinner glyphs, steady while they
// spin), a rename pins the name and an empty one makes it automatic again,
// the "program — folder" fallback, sessions named after their agent (a
// setting), Claude's icon in orange, and the shortcut hints shown while a
// modifier is held. Only sessions it makes on the throwaway test server.
import { tick } from "svelte";
import { rex, SHELL, type View, type Win } from "./rex";
import { settings } from "./settings.svelte";
import { cleanTitle, procs, progName } from "./procinfo.svelte";

type Out = Record<string, any>;
type Ctx = {
  newSession: (server: string, label?: string | null) => Promise<void>;
  refreshSessions: (server: string) => Promise<void>;
  sleep: (ms: number) => Promise<unknown>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  current: () => { server: string; session_id: string } | null;
  activeWindow: () => Win | null;
  view: () => View | null;
  tabTitle: (w: Win) => string;
  blockLabel: (block: string) => string;
  sessionLabel: (server: string, sid: string) => string;
  paletteActions: () => string[];
};

const S = "local";
const W = () => window as any;

async function until<T>(f: () => T | Promise<T>, ms = 15000, step = 150): Promise<T | undefined> {
  for (let t = 0; t < ms; t += step) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return undefined;
}
function check(r: Out, name: string, ok: boolean, detail?: unknown) {
  (r.checks ??= {})[name] = ok;
  if (!ok) (r.failed ??= []).push(detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`);
}
const write = (sid: string, block: string, data: string) =>
  rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: block, args: { data } });
async function ready(sid: string, block: string) {
  await until(async () => {
    const p = await rex.call(S, "com.superlogical.terminal.process", { session_id: sid, block_id: block, args: {} }).catch(() => null);
    return p?.foreground?.cwd ?? p?.child?.cwd;
  });
  await new Promise((r) => setTimeout(r, 1500));
}
const key = (type: "keydown" | "keyup", k: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean }) => {
  const e = new KeyboardEvent(type, { key: k, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, bubbles: true, cancelable: true });
  // On the page, not the terminal (xterm cancels keys it handles itself).
  document.body.dispatchEvent(e);
  return e;
};
const hints = () => document.querySelector("[data-shortcut-hints]") as HTMLElement | null;

export async function autotestT(name: string, out: Out, c: Ctx) {
  const r: Out = {};
  out.t = r;
  const made: string[] = [];
  const saved = { from: settings["titles.fromProgram"], sess: settings["titles.sessionFromAgent"], hints: settings["hints.show"], delay: settings["hints.delay"] };
  try {
    // ------------------------------------------------------------ cleanTitle
    check(r, "clean: ✳ prefix", cleanTitle("✳ Fix the login bug") === "Fix the login bug", cleanTitle("✳ Fix the login bug"));
    check(r, "clean: braille spinner", cleanTitle("⠙  Fix the login bug ") === "Fix the login bug");
    check(r, "clean: middle dot and bullet", cleanTitle("· ● Fix the login bug") === "Fix the login bug");
    check(r, "clean: words kept", cleanTitle("vim — notes.md") === "vim — notes.md", cleanTitle("vim — notes.md"));

    // -------------------------------------------------- a program sets titles
    // Server-named session (no label), for the session setting below.
    await c.newSession(S, null);
    const sid = c.current()!.session_id;
    made.push(sid);
    const b = (await until(() => c.activeWindow()?.focused_block_id))!;
    await ready(sid, b);
    const ch = (n: number) => `String.fromCharCode(${n})`;
    // Says it is Claude (OSC 7501), then spins its title the way Claude Code does.
    await write(
      sid,
      b,
      `node -e "const E=${ch(27)},B=${ch(7)},g=[${ch(0x2733)},${ch(0x280b)},${ch(0x2819)},${ch(0xb7)}];process.stdout.write(E+']7501;state=working:app=claude'+E+${ch(92)});let i=0;setInterval(()=>process.stdout.write(E+']0;'+g[i++%4]+' Fix the login bug'+B),200);setTimeout(()=>require('child_process').spawn('ping',['-n','90','127.0.0.1'],{stdio:'inherit'}),4000)"\r`,
    );
    const w = () => c.activeWindow()!;
    const got = await until(() => c.tabTitle(w()) === "Fix the login bug", 15000);
    check(r, "tab: the program's title without the spinner", !!got, c.tabTitle(w()));
    check(r, "pane: the program's title", c.blockLabel(b) === "Fix the login bug", c.blockLabel(b));
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      seen.add(c.tabTitle(w()));
      seen.add((document.querySelector(".tab.active .sl, [aria-selected=true] .sl") as HTMLElement | null)?.textContent ?? "?");
      await c.sleep(150);
    }
    check(r, "tab: steady while the title spins", seen.size === 1, [...seen]);

    // It runs a tool (ping, in front now): the name stays.
    const pinged = await until(() => /^ping$/i.test(progName(procs.get(S, sid, b)?.fg)), 12000);
    // Windows servers keep the agent itself in front; Linux and macOS report the tool.
    r.toolInFront = pinged ? "ping" : progName(procs.get(S, sid, b)?.fg);
    const during = new Set<string>();
    for (let i = 0; i < 6; i++) (during.add(c.tabTitle(w())), await c.sleep(150));
    check(r, "tool: the agent's title stays meanwhile", during.size === 1 && during.has("Fix the login bug"), [...during]);

    // ------------------------------------------------------ Claude's orange
    const icon = await until(() => document.querySelector('.tab-label svg.ki[data-kind="claude"]') as SVGElement | null, 8000);
    check(r, "icon: Claude's icon in the tab", !!icon);
    check(r, "icon: none of an agent on a session's row", !!document.querySelector("button.sess") && !document.querySelector("button.sess [data-kind=claude]"));
    const colors = [...document.querySelectorAll('svg.ki[data-kind="claude"]')].map((e) => getComputedStyle(e).color);
    check(r, "icon: orange, also in the active tab", colors.length > 0 && colors.every((x) => x === "rgb(217, 119, 87)"), colors);

    // -------------------------------------------------- rename pins, empty resets
    await c.act("session.set_window_label", { window_id: w().window_id, label: "pinned tab" });
    check(r, "rename: tab pinned", !!(await until(() => c.tabTitle(w()) === "pinned tab", 5000)), c.tabTitle(w()));
    await c.sleep(600);
    check(r, "rename: stays pinned while the title spins", c.tabTitle(w()) === "pinned tab");
    check(r, "reset: palette actions for automatic names", ["window.auto_name", "pane.auto_name"].every((a) => c.paletteActions().includes(a)));
    await c.act("session.set_window_label", { window_id: w().window_id, label: "" });
    check(r, "reset: tab automatic again", !!(await until(() => c.tabTitle(w()) === "Fix the login bug", 5000)), c.tabTitle(w()));
    await c.act("session.set_block_label", { block_id: b, label: "pinned pane" });
    check(r, "rename: pane pinned", !!(await until(() => c.blockLabel(b) === "pinned pane", 5000)), c.blockLabel(b));
    await c.act("session.set_block_label", { block_id: b, label: "" });
    check(r, "reset: pane automatic again (Block xxxxxxxx is the default)", !!(await until(() => c.blockLabel(b) === "Fix the login bug", 5000)), c.blockLabel(b));

    // ----------------------------------------------------- fallback, setting
    settings["titles.fromProgram"] = false;
    await tick();
    const fb = c.tabTitle(w());
    check(r, "setting off: program — folder", /^node — /.test(fb), fb);
    settings["titles.fromProgram"] = true;
    await tick();

    // ------------------------------------------------- session from its agent
    await c.refreshSessions(S);
    const plain = c.sessionLabel(S, sid);
    check(r, "session: server's name while the setting is off", /^[a-z]+-[a-z]+$/.test(plain), plain);
    settings["titles.sessionFromAgent"] = true;
    await tick();
    check(r, "session: the agent's title with the setting on", c.sessionLabel(S, sid) === "Fix the login bug", c.sessionLabel(S, sid));
    settings["titles.sessionFromAgent"] = saved.sess;

    // ------------------------------------------- tab keys, middle click
    settings["tabs.ctrlTab"] = "order";
    for (let i = 0; i < 2; i++) {
      const before = c.view()?.windows?.length ?? 0;
      await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: true });
      await until(() => (c.view()?.windows?.length ?? 0) > before, 8000);
    }
    const tabs = () => (c.view()?.windows ?? []).map((x) => x.window_id);
    const at = () => tabs().indexOf(c.activeWindow()?.window_id ?? "");
    const press = async (k: string, code: string, mods: { ctrl?: boolean; shift?: boolean }, want: number) => {
      // Sent where the terminal has focus, as when typing in it.
      const t = (document.activeElement ?? document.body) as HTMLElement;
      const e = new KeyboardEvent("keydown", { key: k, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, bubbles: true, cancelable: true });
      t.dispatchEvent(e);
      t.dispatchEvent(new KeyboardEvent("keyup", { key: k, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, bubbles: true }));
      const ok = await until(() => at() === want, 3000, 50);
      return !!ok && e.defaultPrevented;
    };
    check(r, "tabs: three to switch between", tabs().length === 3, tabs().length);
    const focusedTerm = document.activeElement?.tagName === "TEXTAREA";
    check(r, "tabs: Ctrl+1 the first (terminal focused)", (await press("1", "Digit1", { ctrl: true }, 0)) && focusedTerm, { focusedTerm, at: at() });
    check(r, "tabs: Ctrl+Tab the next", await press("Tab", "Tab", { ctrl: true }, 1), at());
    check(r, "tabs: no recent-places switcher", !document.querySelector(".mru"));
    check(r, "tabs: Ctrl+Shift+Tab the previous", await press("Tab", "Tab", { ctrl: true, shift: true }, 0), at());
    check(r, "tabs: Ctrl+Shift+Tab wraps to the last", await press("Tab", "Tab", { ctrl: true, shift: true }, 2), at());
    check(r, "tabs: Ctrl+PageDown wraps to the first", await press("PageDown", "PageDown", { ctrl: true }, 0), at());
    check(r, "tabs: Ctrl+PageUp", await press("PageUp", "PageUp", { ctrl: true }, 2), at());
    check(r, "tabs: Ctrl+2 the second", await press("2", "Digit2", { ctrl: true }, 1), at());
    check(r, "tabs: Ctrl+9 the last", await press("9", "Digit9", { ctrl: true }, 2), at());
    // Rebound: the old key does nothing, the new one works.
    const savedNext = settings["keys.nextTab"];
    settings["keys.nextTab"] = "Ctrl+Alt+N";
    await tick();
    await press("Tab", "Tab", { ctrl: true }, -9);
    check(r, "tabs: rebound, the old key does nothing", at() === 2, at());
    const e2 = new KeyboardEvent("keydown", { key: "n", code: "KeyN", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e2);
    check(r, "tabs: rebound key goes to the next (wraps)", !!(await until(() => at() === 0, 3000, 50)), at());
    settings["keys.nextTab"] = savedNext;
    await tick();
    // Middle click on a tab closes it; nothing else does.
    const third = tabs()[2];
    const el = document.querySelector(`.tab[data-id="${third}"]`) as HTMLElement;
    const md = new MouseEvent("mousedown", { button: 1, bubbles: true, cancelable: true });
    el.dispatchEvent(new PointerEvent("pointerdown", { button: 1, pointerId: 1, bubbles: true, cancelable: true }));
    el.dispatchEvent(md);
    check(r, "middle: no autoscroll (default prevented)", md.defaultPrevented);
    el.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    check(r, "middle: closes the tab", !!(await until(() => !tabs().includes(third), 5000)), tabs().length);
    check(r, "middle: no drag left over", !document.querySelector(".drag-ghost, [data-dragging]"));
    // Undo close brings it back (same path as the close button).
    const nBefore = tabs().length;
    await rex.call(S, "client.undo_close", {}).catch(() => {});
    check(r, "middle: undo close brings it back", !!(await until(() => tabs().length === nBefore + 1, 5000)), tabs().length);
    const rows = [...document.querySelectorAll("aside li, aside [role=treeitem], aside button")] as HTMLElement[];
    const nSess = (await rex.call(S, "session.list", {}).catch(() => ({ sessions: [] }))).sessions?.length ?? 0;
    for (const x of rows.slice(0, 12)) x.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    await c.sleep(800);
    const nSess2 = (await rex.call(S, "session.list", {}).catch(() => ({ sessions: [] }))).sessions?.length ?? 0;
    check(r, "middle: in the sidebar ends no session, closes no tab", nSess2 === nSess && tabs().length === nBefore + 1, [nSess, nSess2, tabs().length]);

    // ------------------------------------------- other tab operations
    const kd = (k: string, code: string, m: { ctrl?: boolean; shift?: boolean } = {}) => {
      const e = new KeyboardEvent("keydown", { key: k, code, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, bubbles: true, cancelable: true });
      (document.activeElement ?? document.body).dispatchEvent(e);
      // Let go of everything (the hints wait for that after a combination).
      document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", code: "ControlLeft", bubbles: true }));
      return e;
    };
    const n0 = tabs().length;
    // The user's own last choice is loaded with the settings: never start a real agent here.
    settings["tabs.newKind"] = "here:terminal";
    kd("N", "KeyN", { ctrl: true, shift: true });
    // A menu (current folder or a new worktree, Terminal or Claude), the last choice focused: Enter.
    const ntm = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="New tab"]'), 3000);
    check(r, "ops: Ctrl+Shift+N opens the new-tab menu, Current folder and Terminal as last picked", !!ntm && document.activeElement?.textContent?.trim() === "Terminal" && ntm.querySelector('[data-new-where="here"]')?.getAttribute("aria-checked") === "true", document.activeElement?.textContent);
    // Enter on the focused item (a button) is its click.
    (document.activeElement as HTMLElement | null)?.click();
    check(r, "ops: Ctrl+Shift+N new tab, focused", !!(await until(() => tabs().length === n0 + 1 && at() === n0, 6000)), [tabs().length, at()]);
    const moving = c.activeWindow()!.window_id;
    kd("PageUp", "PageUp", { ctrl: true, shift: true });
    check(r, "ops: Ctrl+Shift+PageUp moves it left", !!(await until(() => tabs().indexOf(moving) === n0 - 1, 5000)), tabs().indexOf(moving));
    kd("PageDown", "PageDown", { ctrl: true, shift: true });
    check(r, "ops: Ctrl+Shift+PageDown moves it right", !!(await until(() => tabs().indexOf(moving) === n0, 5000)), tabs().indexOf(moving));
    kd("D", "KeyD", { ctrl: true, shift: true });
    check(r, "ops: Ctrl+Shift+D duplicates", !!(await until(() => tabs().length === n0 + 2, 6000)), tabs().length);
    kd("R", "KeyR", { ctrl: true, shift: true });
    const ren = await until(() => document.querySelector(".tabs .tab input") as HTMLInputElement | null, 3000);
    check(r, "ops: Ctrl+Shift+R renames", !!ren);
    ren?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    const n1 = tabs().length;
    kd("W", "KeyW", { ctrl: true, shift: true });
    check(r, "ops: Ctrl+Shift+W closes", !!(await until(() => tabs().length === n1 - 1, 5000)), tabs().length);
    // Not taken by the app (sent on the page: the terminal itself would take them, as it should).
    const ct = new KeyboardEvent("keydown", { key: "t", code: "KeyT", ctrlKey: true, bubbles: true, cancelable: true });
    const cw = new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(ct);
    document.body.dispatchEvent(cw);
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", code: "ControlLeft", bubbles: true }));
    await c.sleep(300);
    check(r, "ops: plain Ctrl+T, Ctrl+W go to the terminal", !ct.defaultPrevented && !cw.defaultPrevented && tabs().length === n1 - 1);
    // Right-click menu: close to the right of the first tab.
    const firstEl = document.querySelector(`.tab[data-id="${tabs()[0]}"]`) as HTMLElement;
    firstEl.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 10 }));
    await tick();
    const labels = await until(() => {
      const l = [...document.querySelectorAll("[role=menu] [role=menuitem]")].map((x) => x.textContent?.trim() ?? "");
      return l.length ? l : null;
    }, 3000);
    check(r, "menu: tab right-click menu", !!labels && ["Rename", "Duplicate", "Move left", "Move right", "Close", "Close others", "Close to the right"].every((w) => labels.some((l) => l.startsWith(w))), labels);
    const toRight = [...document.querySelectorAll("[role=menu] [role=menuitem]")].find((x) => x.textContent?.trim().startsWith("Close to the right")) as HTMLElement | undefined;
    toRight?.click();
    check(r, "menu: close to the right", !!(await until(() => tabs().length === 1, 8000)), tabs().length);
    // ------------------------------------------------------ shortcut hints
    W().__rexHintsFocus = true;
    settings["hints.show"] = true;
    settings["hints.delay"] = 300;
    const d1 = key("keydown", "Control", { ctrl: true });
    const d2 = key("keydown", "Shift", { ctrl: true, shift: true });
    check(r, "hints: modifier keys not taken", !d1.defaultPrevented && !d2.defaultPrevented);
    const box = await until(() => hints(), 3000, 50);
    const text = box?.textContent ?? "";
    check(r, "hints: shown while Ctrl+Shift is held", !!box);
    check(r, "hints: Ctrl + Shift keys, grouped", /Ctrl \+ Shift/.test(text) && /Command palette/.test(text) && /New Tab/.test(text) && /Close Tab/.test(text) && /Duplicate Tab/.test(text) && /Move Tab Left/.test(text) && (box?.querySelectorAll("h4").length ?? 0) >= 2, text.slice(0, 300));
    const inbox = settings["keys.inbox"].split("+").pop()!;
    check(r, "hints: the needs-you key as set", /needs you/i.test(text) && [...(box?.querySelectorAll(".row") ?? [])].some((e) => /needs you/i.test(e.textContent ?? "") && e.querySelector("kbd")?.textContent === inbox), inbox);
    check(r, "hints: no focus taken", !box?.contains(document.activeElement));
    check(r, "hints: a Mouse section, no keys needed", /Click a link\s*Open it/.test(box?.querySelector("[data-hints-mouse]")?.textContent ?? "") && /Right-click/.test(text), box?.querySelector("[data-hints-mouse]")?.textContent);
    key("keyup", "Shift", { ctrl: true });
    await tick();
    check(r, "hints: hidden on release", !hints());
    key("keyup", "Control", {});
    // A combination under way: none.
    key("keydown", "Control", { ctrl: true });
    const k = key("keydown", "k", { ctrl: true });
    await c.sleep(600);
    check(r, "hints: none once another key is pressed", !hints() && !k.defaultPrevented);
    key("keyup", "k", { ctrl: true });
    key("keyup", "Control", {});
    // Alt alone, then any key hides it.
    delete W().__rexHints;
    key("keydown", "Alt", { alt: true });
    const alt = await until(() => W().__rexHints, 2000, 50);
    check(r, "hints: Alt looked up on its own (shown if it has keys)", alt?.mods?.join() === "Alt" && !!hints() === alt.groups.length > 0, alt);
    key("keydown", "x", { alt: true });
    await tick();
    check(r, "hints: hidden when another key goes down", !hints());
    key("keyup", "x", { alt: true });
    key("keyup", "Alt", {});
    settings["hints.show"] = false;
    key("keydown", "Control", { ctrl: true });
    key("keydown", "Shift", { ctrl: true, shift: true });
    await c.sleep(600);
    check(r, "hints: setting off, none", !hints());
    key("keyup", "Shift", { ctrl: true });
    key("keyup", "Control", {});
  } catch (e) {
    r.error = `${e}`;
  } finally {
    settings["titles.fromProgram"] = saved.from;
    settings["titles.sessionFromAgent"] = saved.sess;
    settings["hints.show"] = saved.hints;
    settings["hints.delay"] = saved.delay;
    settings["tabs.ctrlTab"] = "order";
    delete W().__rexHintsFocus;
    for (const s of made) await rex.call(S, "session.destroy", { session_id: s }).catch(() => {});
    const checks = Object.values(r.checks ?? {});
    r.summary = `${checks.filter(Boolean).length}/${checks.length} passed`;
  }
}
