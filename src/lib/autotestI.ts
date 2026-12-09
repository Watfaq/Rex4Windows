// Self-test i-all (scripts/run-p.ps1 -Scenario i-all): the agent inbox and its
// replies, search over every terminal, jump by name, the password-prompt guard
// (broadcast and paste), saving output as HTML, and focus coming back after the
// window or a dialog had it. Only sessions it makes on the throwaway test
// server; never the user's.
import { tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { rex, SHELL, type View, type Win } from "./rex";
import { broadcast, broadcastAll, mirrorInput, stopBroadcast } from "./broadcast.svelte";
import { fileRead } from "./g/files";
import { settings } from "./settings.svelte";
import type TerminalPane from "./TerminalPane.svelte";

type Out = Record<string, any>;
type Ctx = {
  newSession: (server: string, label?: string | null) => Promise<void>;
  refreshSessions: (server: string) => Promise<void>;
  sleep: (ms: number) => Promise<unknown>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  current: () => { server: string; session_id: string } | null;
  activeWindow: () => Win | null;
  view: () => View | null;
  panes: () => Record<string, TerminalPane>;
  open: (what: "inbox" | "search" | "jump") => Promise<void>;
  isOpen: () => { inbox: boolean; search: boolean; jump: boolean };
  close: () => void;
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
async function screen(sid: string, block: string) {
  const r = await rex.call(S, "com.superlogical.terminal.format", { session_id: sid, block_id: block, args: { format: "text", trim: true } });
  return (r.content ?? "") as string;
}
async function ready(sid: string, block: string) {
  await until(async () => {
    const p = await rex.call(S, "com.superlogical.terminal.process", { session_id: sid, block_id: block, args: {} }).catch(() => null);
    return p?.foreground?.cwd ?? p?.child?.cwd;
  });
  await new Promise((r) => setTimeout(r, 1500));
}
const focusedTextarea = () => document.activeElement?.closest?.(".pane.focused") && document.activeElement?.tagName === "TEXTAREA";

export async function autotestI(name: string, out: Out, c: Ctx) {
  const r: Out = {};
  out.i = r;
  const made: string[] = [];
  try {
    // ---------------------------------------------------------------- sessions
    await c.newSession(S, "rex4w-test-i-one");
    const sid1 = c.current()!.session_id;
    made.push(sid1);
    const b1 = (await until(() => c.activeWindow()?.focused_block_id))!;
    await ready(sid1, b1);
    await rex.call(S, "session.set_block_label", { session_id: sid1, block_id: b1, label: "jump-pane-x" }).catch(() => {});
    // A second session with an "agent" that waits for input, then reads three answers.
    const two = await rex.call(S, "session.create", { label: "rex4w-test-i-jumptarget", initial_windows: [{ layout: { block: { flavor: SHELL } } }] });
    made.push(two.session_id);
    const sid2: string = two.session_id;
    const v2: View = await rex.call(S, "session.view", { session_id: sid2 });
    const b2 = v2.windows![0].focused_block_id!;
    await ready(sid2, b2);
    await c.refreshSessions(S);
    await write(
      sid2,
      b2,
      "$e=[char]27; Write-Host -NoNewline ($e+']7501;state=blocked:app=agent-x'+$e+'\\'); Write-Host 'Proceed? MARKER-ASK'; $a = Read-Host; Write-Host \"GOT[$a]\"; $b = Read-Host; Write-Host \"GOT2[$b]\"; $k = [Console]::ReadKey($true).KeyChar; Write-Host \"GOT3[$k]\"\r",
    );

    // ---------------------------------------------------------------- inbox
    await c.open("inbox");
    const I = () => W().__rexInbox;
    const listed = await until(() => I()?.items().find((x: any) => x.block === b2), 12000);
    // One place: the agent dashboard's Needs you tab, no separate inbox window.
    const needs = document.querySelector("[data-needs-you]");
    const dlgs = [...document.querySelectorAll("[role=dialog]")].map((d) => d.getAttribute("aria-label") ?? d.querySelector("h2,h1,.title")?.textContent ?? "");
    check(r, "inbox is the dashboard's Needs you tab", !!needs && !!needs.closest("[role=dialog]") && /Needs you/.test(document.querySelector("[role=dialog] [aria-checked=true], [role=dialog] [aria-selected=true], [role=dialog] .selected")?.textContent ?? "") && !dlgs.some((t) => /inbox/i.test(t)), dlgs)
    check(r, "inbox lists the waiting agent", listed?.state === "waiting", I()?.items());
    check(r, "inbox lists only what needs you", !I()?.items().some((x: any) => x.block === b1));
    I().pick(b2);
    const prev = await until(() => (I().preview().includes("MARKER-ASK") ? I().preview() : ""), 8000);
    check(r, "preview shows the end of its output", !!prev, I().preview().slice(-300));
    await I().reply("hello world");
    check(r, "a typed reply reaches it", !!(await until(async () => (await screen(sid2, b2)).includes("GOT[hello world]"), 8000)), (await screen(sid2, b2)).slice(-300));
    await until(() => I().preview().includes("GOT[hello world]"), 5000);
    check(r, "preview follows", I().preview().includes("GOT[hello world]"));
    await I().quick("y ⏎");
    check(r, "quick y+Enter", !!(await until(async () => (await screen(sid2, b2)).includes("GOT2[y]"), 8000)));
    await I().quick("1");
    check(r, "quick 1 (a single key, no Enter)", !!(await until(async () => (await screen(sid2, b2)).includes("GOT3[1]"), 8000)));
    I().go();
    await until(() => c.current()?.session_id === sid2 && c.activeWindow()?.focused_block_id === b2, 8000);
    check(r, "Go to pane", c.current()?.session_id === sid2 && !c.isOpen().inbox);
    await until(() => focusedTextarea(), 3000);
    check(r, "focus in that pane after the inbox closes", !!focusedTextarea());

    // ---------------------------------------------------------------- jump to
    await c.open("jump");
    const J = () => W().__rexJump;
    await until(() => J()?.ready() > 0, 8000);
    J().type("jmptgt");
    await tick();
    const first = J().shown()[0];
    check(r, "jump: letters in order find a session", first?.kind === "session" && first?.id === sid2, J().shown().slice(0, 3));
    J().type("jump-pane-x");
    await tick();
    check(r, "jump: a pane by its label", J().shown()[0]?.id === b1, J().shown().slice(0, 3));
    J().enter();
    await until(() => c.current()?.session_id === sid1 && c.activeWindow()?.focused_block_id === b1, 8000);
    check(r, "jump: goes to the pane", c.current()?.session_id === sid1 && c.activeWindow()?.focused_block_id === b1);
    await c.open("jump");
    await until(() => J()?.ready() > 0, 8000);
    J().type(b2);
    await tick();
    check(r, "jump: a full ID isn't in the list", J().shown().length === 0, J().shown().slice(0, 2));
    J().enter();
    await until(() => c.current()?.session_id === sid2, 8000);
    check(r, "jump: Enter looks the ID up (target.resolve)", c.current()?.session_id === sid2 && c.activeWindow()?.focused_block_id === b2, J().note());

    // ---------------------------------------------------------------- search all
    await c.open("jump");
    await until(() => J()?.ready() > 0, 8000);
    J().type("jump-pane-x");
    await tick();
    J().enter();
    await until(() => c.current()?.session_id === sid1, 8000);
    await write(sid1, b1, "Write-Host ('ZQX-SEARCH-' + (70+7))\r");
    await until(async () => (await screen(sid1, b1)).includes("ZQX-SEARCH-77"), 8000);
    await c.open("search");
    const SA = () => W().__rexSearchAll;
    const { terminalsOf, fullText } = await import("./termText");
    const terms = await terminalsOf(S);
    r.searchDebug = await Promise.all(terms.map(async (t) => ({ b: t.block.slice(-6), has: (await fullText(t)).includes("ZQX-SEARCH-77"), len: (await fullText(t)).length })));
    r.b1 = b1.slice(-6);
    const res = await SA().search("zqx-search-77");
    const g1 = res.groups.find((g: any) => g.block === b1);
    check(r, "search: finds it in that terminal", !!g1 && g1.lines.some((l: string) => l.includes("ZQX-SEARCH-77")), res);
    check(r, "search: not in other terminals", !res.groups.some((g: any) => g.block === b2));
    check(r, "search: every terminal looked at", res.searched >= 2 && res.searched === res.total, res);
    const re = await SA().search("ZQX-SEARCH-\\d+", { regex: true, matchCase: true });
    check(r, "search: regular expression", re.groups.some((g: any) => g.block === b1));
    const cs = await SA().search("zqx-search-77", { matchCase: true });
    check(r, "search: match case", !cs.groups.some((g: any) => g.block === b1));
    const bad = await SA().search("(", { regex: true });
    check(r, "search: a bad expression is reported", !!bad.error && bad.groups.length === 0, bad);
    await SA().search("ZQX-SEARCH-77");
    await c.open("jump");
    await until(() => J()?.ready() > 0, 8000);
    J().type(b2);
    J().enter();
    await until(() => c.current()?.session_id === sid2, 8000);
    await c.open("search");
    await SA().search("ZQX-SEARCH-77");
    SA().go(b1);
    await until(() => c.current()?.session_id === sid1 && c.activeWindow()?.focused_block_id === b1, 8000);
    const found = await until(() => ((c.panes()[b1]?.search()?.results() as any)?.count > 0 ? c.panes()[b1]?.search()?.results() : undefined), 6000);
    check(r, "search: a result opens the pane's own search", !!found, c.panes()[b1]?.search()?.results());
    c.panes()[b1]?.closeSearch();

    // ---------------------------------------------------------------- password guard
    await c.act("session.new_split", { anchor_id: b1, direction: "horizontal", side: "after", layout: { block: { flavor: SHELL } }, focus: false });
    const b1b = await until(() => {
      const v = c.view();
      const ids = (v?.windows ?? []).flatMap((w) => w.layers.flatMap((l) => (l.blocks ?? []).map((x) => x.block_id)));
      return ids.find((x) => x !== b1);
    }, 8000);
    await until(() => c.panes()[b1] && b1b && c.panes()[b1b], 8000);
    broadcastAll(S, sid1, [b1, b1b!]);
    W().__rexInputMode = { [b1]: { echo: false, canonical: true, signals: true } };
    const before = broadcast.mirrored;
    mirrorInput(S, sid1, b1, { paste: "hunter2" });
    await until(() => broadcast.paused === b1, 3000);
    check(r, "password: broadcast held back", broadcast.paused === b1 && broadcast.mirrored === before && broadcast.held >= 1, { paused: broadcast.paused, m: broadcast.mirrored, before, held: broadcast.held });
    await tick();
    check(r, "password: the pane says so", !!(await until(() => document.querySelector("[data-secret-paused]"), 2000)));
    await (await until(() => c.panes()[b1], 3000))!.pasteClipboard("secret-one");
    await tick();
    check(r, "password: paste while broadcasting asks first", !!document.querySelector('.paste-warn.secret'));
    document.querySelector<HTMLButtonElement>(".paste-warn.secret .pw-btn:not(.accent)")?.click();
    await tick();
    check(r, "password: Cancel sends nothing", !document.querySelector(".paste-warn") && broadcast.mirrored === before);
    W().__rexInputMode = { [b1]: { echo: true, canonical: true, signals: true } };
    mirrorInput(S, sid1, b1, { paste: "a" });
    await until(() => broadcast.mirrored > before, 3000);
    check(r, "password: after the prompt it goes out again", broadcast.mirrored > before && broadcast.paused === null, { m: broadcast.mirrored, p: broadcast.paused });
    stopBroadcast();
    W().__rexInputMode = { [b1]: { echo: false, canonical: true, signals: true } };
    await (await until(() => c.panes()[b1], 3000))!.pasteClipboard("pw\nrm -rf x");
    await tick();
    check(r, "password: several lines into a password prompt ask first", !!document.querySelector(".paste-warn.secret"));
    document.querySelector<HTMLButtonElement>(".paste-warn.secret .pw-btn:not(.accent)")?.click();
    await tick();
    W().__rexInputMode = { [b1]: { echo: false, canonical: false, signals: false } };
    await (await until(() => c.panes()[b1], 3000))!.pasteClipboard("x\ny");
    await tick();
    check(r, "password: a full-screen program (echo and line mode off) isn't a password prompt", !document.querySelector(".paste-warn.secret"));
    document.querySelector<HTMLButtonElement>(".paste-warn .pw-btn:not(.accent)")?.click();
    delete W().__rexInputMode;
    const realMode = await rex.call(S, "com.superlogical.terminal.input_mode", { session_id: sid1, block_id: b1, args: {} }).then(() => "ok", (e) => `${e}`);
    check(r, "password: a Windows server has no input mode (treated as no prompt)", /not_found|not found/i.test(realMode), realMode);

    // ---------------------------------------------------------------- save output
    const dirs = await invoke<{ temp: string }>("rex_default_dirs");
    // In the runner's temp folder, removed with it.
    const path = `${dirs.temp.replace(/[\\/]$/, "")}\\rex4w-test-p\\i-export-${Date.now()}.html`;
    const saved = await (await until(() => c.panes()[b1], 3000))!.exportContent("html", path);
    const file = await fileRead(S, path).catch((e) => ({ kind: "error", e: `${e}` }) as any);
    const html: string = file?.text ?? "";
    check(r, "save as HTML: a whole page", html.startsWith("<!DOCTYPE html>") && html.includes("</html>"), html.slice(0, 200));
    check(r, "save as HTML: the output in it", html.includes("ZQX-SEARCH-77"));
    check(r, "save as HTML: the pane's colors", /background:#[0-9a-f]{3,8}/i.test(html) && /font:13px/.test(html));
    r.htmlBytes = saved?.bytes;
    r.htmlPath = path;
    // The pane menu offers it.
    settings["terminal.rightClickPastes"] = false;
    const host = document.querySelector<HTMLElement>(".pane.focused .xterm-host") ?? document.querySelector<HTMLElement>(".pane.focused");
    host?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200, button: 2 }));
    const menu = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="Terminal"]'), 3000);
    check(r, "pane menu: Save output (HTML)…", !!menu && [...menu.querySelectorAll("button")].some((b) => b.textContent?.includes("Save output (HTML)")));
    menu?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();

    // ---------------------------------------------------------------- focus
    await until(() => focusedTextarea(), 3000);
    (document.activeElement as HTMLElement)?.blur();
    check(r, "focus: lost (as after Alt+Tab)", document.activeElement === document.body);
    window.dispatchEvent(new FocusEvent("focus"));
    await until(() => focusedTextarea(), 2000);
    check(r, "focus: back in the pane when the window gets focus", !!focusedTextarea() && document.activeElement?.closest(".pane.focused") !== null);
    await c.open("search");
    const box = await until(() => document.querySelector<HTMLInputElement>('[role=dialog] input[aria-label="Search for"]'), 3000);
    box?.focus();
    box?.blur();
    window.dispatchEvent(new FocusEvent("focus"));
    await until(() => document.activeElement === box, 2000);
    check(r, "focus: back in the dialog's box, not the pane", document.activeElement === box);
    c.close();
    await tick();
    await until(() => focusedTextarea(), 2000);
    check(r, "focus: the pane after the dialog closes", !!focusedTextarea());
    // A tab switch focuses that tab's pane.
    await c.act("session.new_window", { layout: { block: { flavor: SHELL } }, focus: true });
    const w2 = await until(() => (c.activeWindow()?.focused_block_id !== b1 && c.activeWindow()?.focused_block_id) || undefined, 8000);
    await until(() => w2 && c.panes()[w2], 5000);
    await c.act("session.focus_previous_window", {});
    await until(() => c.activeWindow()?.focused_block_id === b1 || c.activeWindow()?.focused_block_id === b1b, 5000);
    await until(() => focusedTextarea(), 3000);
    check(r, "focus: the pane after a tab switch", !!focusedTextarea());
  } catch (e) {
    r.error = `${e}`;
  } finally {
    c.close();
    stopBroadcast();
    delete W().__rexInputMode;
    for (const s of made) await rex.call(S, "session.destroy", { session_id: s }).catch(() => {});
    const checks = Object.values(r.checks ?? {});
    r.summary = `${checks.filter(Boolean).length}/${checks.length} passed`;
  }
}
