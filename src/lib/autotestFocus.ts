// Self-test: background work never moves keyboard focus (REX4W_AUTOTEST=focus-all[:<seconds>],
// run by `scripts\run-focus.ps1`). A session on a throwaway server runs a stand-in program
// that keeps changing its title (a spinner, as Claude Code does), its status (OSC 7501
// working/waiting/done) and its folder, a second tab does the same in the background, and
// meanwhile the test takes layout snapshots, shows notices, makes and ends other sessions and
// keeps the PRs and Changes panels' lookups going. It types into the terminal the whole time
// (keys the stand-in reads and ignores; nothing reaches a shell) and checks every 50 ms that
// focus is still there; then the same with a text box (a session being renamed). Every focus
// change is logged with its stack, so a failure names what moved it.
import { tick } from "svelte";
import { rex, type Session } from "./rex";
import { restore } from "./restore.svelte";
import { notify } from "./notify.svelte";
import { settings } from "./settings.svelte";

type Out = Record<string, any>;
const S = "local";
export type CtxFocus = {
  openSession: (server: string, s: Session) => Promise<void>;
  refreshSessions: (server: string) => Promise<void>;
  current: () => { server: string; session_id: string } | null;
  activeWindow: () => { window_id: string; focused_block_id?: string | null } | null;
  sessions: () => Record<string, Session[]>;
  side: (t: "prs" | "changes" | null) => void;
  sleep: (ms: number) => Promise<unknown>;
};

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
const desc = (e: EventTarget | Element | null | undefined) => {
  if (!e || !(e instanceof Element)) return e === document.body ? "body" : String(e);
  const cls = typeof e.className === "string" ? e.className.split(/\s+/).filter(Boolean).slice(0, 3).join(".") : "";
  const pane = e.closest?.("[data-block]")?.getAttribute("data-block")?.slice(-6);
  return `${e.tagName.toLowerCase()}${cls ? "." + cls : ""}${pane ? ` (pane ${pane})` : ""}${e.isConnected ? "" : " [removed]"}`;
};
// The stand-in program: a spinner title, statuses and folder changes; reads keys and ignores them.
const PROG = String.raw`
const sp = ["⠋","⠙","⠹","⠸","⠼","⠴","⠦","⠧","⠇","⠏"]; let i = 0;
const st = ["working","blocked","working","done","idle"]; let j = 0;
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume(); let got = 0; process.stdin.on("data", (b) => { got += b.length; if (b.includes(3)) process.exit(0); });
setInterval(() => process.stdout.write("\x1b]0;" + sp[i++ % sp.length] + " Speed up the parser\x07"), 250);
setInterval(() => process.stdout.write("\x1b]7501;state=" + st[j++ % st.length] + ":app=claude-code\x1b\\"), 1700);
setInterval(() => process.stdout.write("\x1b]7;file://test/C:/Users/dir" + (i % 3) + "\x1b\\" + "line " + i + " got " + got + "\r\n"), 900);
`;

export async function autotestFocus(name: string, out: Out, c: CtxFocus) {
  const r: Out = { events: [] as unknown[] };
  out.focus = r;
  out.name = "focus-all";
  const secs = Number(name.split(":")[1] ?? 180);
  const made: string[] = [];
  const log = (type: string, e: FocusEvent) => {
    if (r.events.length > 400) return;
    r.events.push({ t: Math.round(performance.now()), type, target: desc(e.target), related: desc(e.relatedTarget), active: desc(document.activeElement), stack: (new Error().stack ?? "").split("\n").slice(2, 9).map((s) => s.trim()) });
  };
  const fin = (e: FocusEvent) => log("in", e);
  const fout = (e: FocusEvent) => log("out", e);
  document.addEventListener("focusin", fin, true);
  document.addEventListener("focusout", fout, true);
  // Who calls .focus(): wrapped, so a move is traced to its caller.
  const origFocus = HTMLElement.prototype.focus;
  const calls: unknown[] = [];
  HTMLElement.prototype.focus = function (this: HTMLElement, o?: FocusOptions) {
    if (calls.length < 300 && document.activeElement !== this) calls.push({ t: Math.round(performance.now()), to: desc(this), from: desc(document.activeElement), stack: (new Error().stack ?? "").split("\n").slice(2, 8).map((s) => s.trim()) });
    return origFocus.call(this, o);
  };
  r.focusCalls = calls;
  try {
    settings["sidebar.view"] = "servers";
    const prog = (label: string) => ({ block: { flavor: "com.superlogical.terminal.shell", label, options: { shell: "none", command: ["node", "-e", PROG] } } });
    const created = await rex.call(S, "session.create", { label: "rex4w-test-focus", initial_windows: [{ layout: prog("fg") }, { layout: prog("bg") }] });
    made.push(created.session_id);
    await c.refreshSessions(S);
    const s = c.sessions()[S]?.find((x) => x.session_id === created.session_id) ?? { session_id: created.session_id, label: "rex4w-test-focus" };
    await c.openSession(S, s);
    await until(() => c.activeWindow()?.focused_block_id, 10000);
    c.side("prs");
    const ta = () => document.querySelector<HTMLTextAreaElement>(".pane.focused .xterm-helper-textarea");
    await until(() => ta(), 10000);
    await c.sleep(1500);
    ta()?.focus();
    await tick();
    check(r, "terminal has focus at the start", document.activeElement === ta(), desc(document.activeElement));

    // Background noise for `secs` seconds, typing all the while.
    let stop = false;
    const noise = (async () => {
      for (let k = 0; !stop; k++) {
        await c.sleep(1000);
        if (stop) break;
        if (k % 5 === 0) await restore.snapshot(S).catch(() => {});
        if (k % 7 === 3) notify(`Background notice ${k}`, k % 2 ? "info" : "warning", { action: { label: "Open", run: () => {} } });
        if (k % 9 === 4) {
          const x = await rex.call(S, "session.create", { label: `rex4w-test-focus-bg${k}` }).catch(() => null);
          if (x) {
            made.push(x.session_id);
            setTimeout(() => rex.call(S, "session.destroy", { session_id: x.session_id }).catch(() => {}), 3000);
          }
        }
        if (k % 11 === 6) c.side(k % 22 === 6 ? "changes" : "prs");
      }
    })();
    const lost: unknown[] = [];
    const keys = "the quick brown fox ";
    const t0 = performance.now();
    for (let n = 0; performance.now() - t0 < secs * 1000; n++) {
      const t = ta();
      const a = document.activeElement;
      if (!t || a !== t) {
        if (lost.length < 20) lost.push({ at: Math.round((performance.now() - t0) / 100) / 10, active: desc(a), textarea: desc(t) });
        // Put it back, as the user would by clicking, to see whether it happens again.
        t?.focus();
      }
      const ch = keys[n % keys.length];
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: ch, code: `Key${ch.toUpperCase()}`, bubbles: true, cancelable: true }));
      await c.sleep(50);
    }
    stop = true;
    await noise;
    r.lost = lost;
    check(r, `terminal kept focus for ${secs}s of background work`, !lost.length, lost);

    // Focus dropped to nothing (the element typed in went away) comes back by itself.
    const t2 = ta();
    t2?.blur();
    // A hidden test window has no OS focus, so the browser sends no focus events: send the one a focused window gets.
    t2?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
    const back = await until(() => document.activeElement === ta(), 2000, 50);
    check(r, "focus dropped to nothing comes back to the terminal", !!back, { active: desc(document.activeElement), last: desc((window as any).__rexFocus?.last?.()), ta: desc(ta()), evs: r.events.slice(-4) });

    // A text box (renaming the session in the sidebar) keeps focus while the panes and the view change.
    c.side(null);
    const bg = (await rex.call(S, "session.view", { session_id: created.session_id }).catch(() => null))?.windows?.[1];
    const bgBlock = JSON.stringify(bg?.layers ?? []).match(/"block_id":"([^"]+)"/)?.[1];
    let relabel = true;
    const relabels = (async () => {
      for (let k = 0; relabel && bgBlock; k++) {
        await rex.call(S, "session.set_block_label", { session_id: created.session_id, block_id: bgBlock, label: `bg ${k}` }).catch(() => {});
        await c.sleep(700);
      }
    })();
    const row = document.querySelector(`[data-id="${created.session_id}"] button.sess`);
    row?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const box = await until(() => document.querySelector<HTMLInputElement>("input.edit"), 3000);
    box?.focus();
    const lostBox: unknown[] = [];
    const t1 = performance.now();
    while (performance.now() - t1 < Math.min(30, secs) * 1000) {
      if (document.activeElement !== box && lostBox.length < 10) lostBox.push({ at: Math.round((performance.now() - t1) / 100) / 10, active: desc(document.activeElement), box: desc(box) });
      await c.sleep(50);
    }
    relabel = false;
    await relabels;
    check(r, "a text box keeps focus while titles, statuses and the view change", !!box && !lostBox.length && !!bgBlock, { lostBox, box: !!box, bgBlock });
    box?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  } catch (e) {
    r.error = `${e}`;
  } finally {
    HTMLElement.prototype.focus = origFocus;
    document.removeEventListener("focusin", fin, true);
    document.removeEventListener("focusout", fout, true);
    for (const id of made) await rex.call(S, "session.destroy", { session_id: id }).catch(() => {});
  }
  // Keep the log short: the events around each loss.
  if (!r.failed) r.events = r.events.slice(0, 12);
  const checks = Object.values(r.checks ?? {});
  r.summary = `${checks.filter(Boolean).length}/${checks.length} passed`;
}
