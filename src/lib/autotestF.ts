// REX4W_AUTOTEST=f-prompt | f-broadcast | f-focus | f-multi | f-all
//
// Self-tests for prompts (rex.ui), broadcast input, focus back/forward and
// cross-host actions. Run against a throwaway server only (REX_PIPE makes it
// "This PC"); its init.lua must define the f_* actions (see README). f-multi
// also needs a second throwaway server on http://127.0.0.1:7397, which it adds
// as "rex4w-test-f2" and removes again. Sessions are named rex4w-test-f-* and
// destroyed. Only prompts from "This PC" are answered.
import { invoke } from "@tauri-apps/api/core";
import { rex, type ServerInfo, type View, type Win } from "./rex";
import { broadcast } from "./broadcast.svelte";
import type { FocusNav } from "./focusNav.svelte";
import type MultiRun from "./MultiRun.svelte";
import type ClientRequests from "./ClientRequests.svelte";
import { crossServers } from "./orchestrate";

type Ctx = {
  servers: () => ServerInfo[];
  refreshServers: () => Promise<void>;
  connectServer: (id: string) => Promise<void>;
  tried: Set<string>;
  newSession: (server: string, label?: string | null) => Promise<void>;
  split: (d: "horizontal" | "vertical") => Promise<unknown>;
  newTab: () => Promise<unknown>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  sleep: (ms: number) => Promise<unknown>;
  screenOf: (b: string) => string[];
  current: () => { server: string; session_id: string } | null;
  view: () => View | null;
  activeWindow: () => Win | null;
  nav: FocusNav;
  multiRun: () => MultiRun;
  requests: () => ClientRequests;
  tabTerminals: () => string[];
};

const S = "local";
const progress = (r: Record<string, unknown>) => invoke("rex_autotest_report", { report: r }).catch(() => {});
const PREFIX = "rex4w-test-f-";

async function waitFor<T>(f: () => T | null | undefined | false, ms = 8000, step = 100): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, step));
  }
}

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const $$ = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];

function keyEvent(target: EventTarget, key: string, code: string, mods: Partial<KeyboardEventInit> = {}) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...mods }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, code, bubbles: true, cancelable: true, ...mods }));
}

/** Type a line into the focused pane through xterm's key path. */
async function typeLine(c: Ctx, text: string) {
  const ta = $<HTMLTextAreaElement>(".pane.focused textarea");
  if (!ta) throw new Error("no focused terminal");
  for (const ch of text) {
    const code = ch === " " ? "Space" : ch === "-" ? "Minus" : /\d/.test(ch) ? `Digit${ch}` : /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : "";
    keyEvent(ta, ch, code);
  }
  keyEvent(ta, "Enter", "Enter");
  await c.sleep(1500);
}

async function contentOf(c: Ctx, block: string) {
  const r = await rex.call(S, "com.superlogical.terminal.format", {
    session_id: c.current()!.session_id,
    block_id: block,
    args: { format: "text", trim: true },
  });
  return String(r?.content ?? "");
}

function setInput(el: HTMLInputElement, v: string) {
  el.value = v;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const focused = (c: Ctx) => c.activeWindow()?.focused_block_id ?? null;

export async function autotestF(name: string, report: Record<string, unknown>, c: Ctx) {
  const ok: Record<string, boolean> = {};
  const detail: Record<string, unknown> = {};
  report.ok = ok;
  report.detail = detail;
  const errors: string[] = [];
  report.errors = errors;
  const step = async (label: string, f: () => Promise<boolean>) => {
    try {
      ok[label] = await Promise.race([
        f(),
        new Promise<boolean>((_, rej) => setTimeout(() => rej(new Error("step timed out")), 45000)),
      ]);
      progress({ step: label, ok: ok[label] });
    } catch (e) {
      progress({ step: label, error: `${e}` });
      // Don't leave a prompt open for the next step.
      $<HTMLButtonElement>(".prompt-cancel")?.click();
      await new Promise((r) => setTimeout(r, 500));
      ok[label] = false;
      errors.push(`${label}: ${e}`);
    }
  };
  const all = name === "f-all";
  progress({ fstart: name });
  await waitFor(() => c.servers().find((s) => s.id === S)?.status === "connected", 10000);

  if (all || name === "f-prompt") await prompts(c, step, detail);
  if (all || name === "f-broadcast") await broadcastTest(c, step, detail);
  if (all || name === "f-focus") await focusTest(c, step, detail);
  if (all || name === "f-multi") await multiTest(c, step, detail);

  // Clean up any test session left behind.
  try {
    const list = await rex.call(S, "session.list");
    for (const s of list?.sessions ?? []) if (String(s.label ?? "").startsWith(PREFIX)) await rex.call(S, "session.destroy", { session_id: s.session_id });
  } catch {}
  report.requestLog = c.requests().log.slice(-40);
  report.pass = Object.keys(ok).length > 0 && Object.values(ok).every(Boolean);
}

type Step = (label: string, f: () => Promise<boolean>) => Promise<void>;

// ---------------------------------------------------------------- prompts
async function prompts(c: Ctx, step: Step, detail: Record<string, unknown>) {
  const run = (action: string) => rex.call(S, "client.action", { action }).then((r) => r?.result, (e) => ({ thrown: String(e) }));
  const seen = new Set<string>();
  // A prompt dialog this test hasn't seen yet.
  const dialog = async (kind: string) => {
    const d = await waitFor(() => $$(`.rex-prompt[data-kind="${kind}"]`).find((x) => !seen.has(x.dataset.call!)), 8000);
    if (d) seen.add(d.dataset.call!);
    return d;
  };
  const okBtn = () => $<HTMLButtonElement>(".prompt-ok");
  const closed = () => waitFor(() => !$(".rex-prompt"), 8000);

  await step("prompt.input", async () => {
    const p = run("f_input");
    const d = await dialog("input");
    if (!d) throw new Error("no input dialog");
    const field = d.querySelector<HTMLInputElement>("input.field")!;
    detail.inputShown = {
      title: $(".dialog h2")?.textContent,
      value: field.value,
      placeholder: field.placeholder,
      confirm: okBtn()?.textContent?.trim(),
      from: d.querySelector(".from")?.textContent?.trim(),
    };
    setInput(field, "feature/f-test");
    okBtn()!.click();
    const r = await p;
    detail.input = r;
    await closed();
    const shown = detail.inputShown as any;
    return r?.value === "feature/f-test" && shown.value === "main" && shown.title === "Branch name" && shown.confirm === "Create";
  });

  await step("prompt.cancel", async () => {
    const p = run("f_input");
    if (!(await dialog("input"))) throw new Error("no dialog");
    $<HTMLButtonElement>(".prompt-cancel")!.click();
    const r = await p;
    detail.cancel = r;
    return !r?.value && r?.err === "cancelled" && !!(await closed());
  });

  await step("prompt.escape", async () => {
    const p = run("f_input");
    const d = await dialog("input");
    if (!d) throw new Error("no dialog");
    keyEvent(d.querySelector("input")!, "Escape", "Escape");
    const r = await p;
    detail.escape = r;
    return r?.err === "cancelled";
  });

  await step("prompt.pick", async () => {
    const p = run("f_pick");
    const d = await dialog("pick");
    if (!d) throw new Error("no pick dialog");
    detail.pickItems = $$(".rex-prompt .item").map((b) => b.dataset.id);
    d.querySelector<HTMLElement>('.item[data-id="b"]')!.click();
    okBtn()!.click();
    const r = await p;
    detail.pick = r;
    const v = r?.value;
    return (v === "b" || (Array.isArray(v) && v.length === 1 && v[0] === "b")) && (detail.pickItems as string[]).join() === "a,b,c";
  });

  await step("prompt.multi", async () => {
    const p = run("f_multi");
    const d = await dialog("pick");
    if (!d) throw new Error("no dialog");
    const preselected = $$(".rex-prompt .item.sel").map((b) => b.dataset.id);
    d.querySelector<HTMLElement>('.item[data-id="c"]')!.click();
    detail.multiConfirm = okBtn()?.textContent?.trim();
    okBtn()!.click();
    const r = await p;
    detail.multi = { preselected, r };
    const v = r?.value;
    return preselected.join() === "a" && Array.isArray(v) && v.join() === "a,c";
  });

  await step("prompt.other", async () => {
    const p = run("f_other");
    const d = await dialog("pick");
    if (!d) throw new Error("no dialog");
    const field = d.querySelector<HTMLInputElement>("input.field")!;
    setInput(field, "my own answer");
    keyEvent(field, "Enter", "Enter");
    const r = await p;
    detail.other = r;
    return r?.value?.text === "my own answer";
  });

  // A prompt nobody answers: the server ends it (client_prompt_ended timeout).
  // rex.ui takes `timeout` in seconds (event timeout_ms 2000).
  for (const action of ["f_short"]) {
    await step(`prompt.timeout.${action}`, async () => {
      const t0 = Date.now();
      const p = run(action);
      if (!(await dialog("input"))) throw new Error("no dialog");
      const r = await p;
      const gone = await closed();
      const log = c.requests().log.filter((x) => x.server === S).slice(-2);
      detail[action] = { r, ms: Date.now() - t0, log };
      return r?.err === "timeout" && !!gone && Date.now() - t0 < 15000;
    });
  }
}

// ---------------------------------------------------------------- broadcast
async function broadcastTest(c: Ctx, step: Step, detail: Record<string, unknown>) {
  await c.newSession(S, `${PREFIX}bc`);
  await c.sleep(2500);
  const A = focused(c)!;
  await c.split("horizontal");
  await c.sleep(2500);
  const B = focused(c)!;
  detail.panes = { A: A.slice(-6), B: B.slice(-6) };
  /** Focus a pane by its cell in the title bar's pane map; the bar then acts on it. */
  const focusFromBar = async (b: string) => {
    $(`.panes .ph [data-map-block="${b}"]`)?.click();
    await waitFor(() => $(".panes .ph")?.dataset.block === b && focused(c) === b);
  };

  await step("broadcast.menu.tab", async () => {
    // Toolbar: broadcast menu -> "All panes in this tab".
    const btn = $$(".navtools button").find((b) => b.getAttribute("aria-label") === "Broadcast input to several panes")!;
    btn.click();
    const item = await waitFor(() => $$(".navtools .menu button").find((b) => b.textContent?.includes("All panes in this tab")));
    item!.click();
    await c.sleep(300);
    detail.frames1 = $$(".bc-frame").length;
    detail.pill1 = $(".bc-pill")?.textContent?.trim();
    return broadcast.blocks.length === 2 && $$(".bc-frame").length === 2 && !!$(".bc-pill");
  });

  await step("broadcast.keys", async () => {
    await typeLine(c, "echo bc-one");
    await c.sleep(1000);
    const a = c.screenOf(A).join("\n"), b = c.screenOf(B).join("\n");
    detail.keysA = c.screenOf(A);
    return a.includes("bc-one") && b.includes("bc-one");
  });

  await step("broadcast.toggle.off", async () => {
    // Take A out with the title bar's button (focus A from the pane map, then
    // back to B); typing in B stays in B.
    await focusFromBar(A);
    $(".panes .ph .bc-toggle")!.click();
    await focusFromBar(B);
    await c.sleep(300);
    const frames = $$(".bc-frame").length;
    await typeLine(c, "echo bc-two");
    await c.sleep(1000);
    const a = c.screenOf(A).join("\n"), b = c.screenOf(B).join("\n");
    detail.toggleOff = { frames, group: broadcast.blocks.length };
    return frames === 1 && !a.includes("bc-two") && b.includes("bc-two");
  });

  await step("broadcast.other.tab", async () => {
    await focusFromBar(A);
    $(".panes .ph .bc-toggle")!.click(); // A back in: A, B
    await c.newTab();
    await c.sleep(2500);
    const C = focused(c)!;
    // A single pane's title bar is hidden but still there.
    $(".panes .ph .bc-toggle")!.click(); // A, B, C (C in another tab)
    await c.sleep(300);
    await typeLine(c, "echo bc-three");
    // Paste through xterm (onData) as well.
    (window as any).__rexTerms[C].paste("echo bc-paste");
    keyEvent($(".pane.focused textarea")!, "Enter", "Enter");
    await c.sleep(2000);
    const a = await contentOf(c, A), b = await contentOf(c, B), cc = c.screenOf(C).join("\n");
    detail.otherTab = { group: broadcast.blocks.length, mirrored: broadcast.mirrored, a: a.split("\n").filter((l) => l.includes("bc-")) };
    return broadcast.blocks.length === 3 && a.includes("bc-three") && b.includes("bc-three") && cc.includes("bc-three") && a.includes("bc-paste") && b.includes("bc-paste");
  });

  await step("broadcast.stop", async () => {
    $<HTMLButtonElement>(".bc-pill")!.click();
    await c.sleep(300);
    await typeLine(c, "echo bc-four");
    await c.sleep(1000);
    const a = await contentOf(c, A);
    return broadcast.blocks.length === 0 && !$(".bc-pill") && $$(".bc-frame").length === 0 && !a.includes("bc-four");
  });

  await rex.call(S, "session.destroy", { session_id: c.current()!.session_id }).catch(() => {});
  await c.sleep(1000);
}

// ---------------------------------------------------------------- focus back/forward
async function focusTest(c: Ctx, step: Step, detail: Record<string, unknown>) {
  await c.newSession(S, `${PREFIX}focus`);
  await c.sleep(2500);
  const A = focused(c)!;
  await c.split("horizontal");
  await c.sleep(2000);
  const B = focused(c)!;
  await c.split("vertical");
  await c.sleep(2000);
  const C = focused(c)!;
  const name = (b: string | null) => (b === A ? "A" : b === B ? "B" : b === C ? "C" : b === D ? "D" : (b?.slice(-6) ?? "-"));
  let D = "";
  const seq: string[] = [];
  const at = async (want: string) => {
    const got = await waitFor(() => (name(focused(c)) === want ? want : null), 4000);
    seq.push(name(focused(c)));
    return got === want;
  };
  const shortcutKey = (key: "ArrowLeft" | "ArrowRight") => keyEvent($(".pane.focused textarea") ?? window, key, key, { ctrlKey: true, altKey: true });
  const arrow = (label: string) => $$(".navtools button").find((b) => b.getAttribute("aria-label")?.startsWith(label))!;

  await step("focus.back.shortcut", async () => {
    shortcutKey("ArrowLeft");
    const r1 = await at("B");
    shortcutKey("ArrowLeft");
    return r1 && (await at("A"));
  });
  await step("focus.forward.button", async () => {
    arrow("Forward").click();
    const r1 = await at("B");
    arrow("Forward").click();
    const r2 = await at("C");
    return r1 && r2 && (arrow("Forward") as HTMLButtonElement).disabled;
  });
  await step("focus.back.again", async () => {
    arrow("Back").click();
    return at("B");
  });
  await step("focus.new.trail", async () => {
    // Focus A by hand: a new walk starts, and Back goes to where focus was before (B).
    await c.act("session.focus_block", { block_id: A });
    await at("A");
    await c.sleep(1700);
    arrow("Back").click();
    return at("B");
  });
  await step("focus.across.tabs", async () => {
    await c.newTab();
    await c.sleep(2500);
    D = focused(c)!;
    const w2 = c.activeWindow()?.window_id;
    await c.sleep(1700);
    shortcutKey("ArrowLeft");
    const back = await at("B");
    const w1 = c.activeWindow()?.window_id;
    shortcutKey("ArrowRight");
    const fwd = await at("D");
    return back && fwd && w1 !== w2;
  });
  await step("focus.keys.not.typed", async () => {
    // The shortcut never reaches the terminal: nothing typed in D.
    const t = await contentOf(c, D);
    detail.dContent = t.split("\n").filter(Boolean).slice(-3);
    return !/\[1;7[CD]|;7D|;7C/.test(t);
  });
  detail.focusSeq = seq.join(" ");
  detail.nav = c.nav.snapshot();
  await rex.call(S, "session.destroy", { session_id: c.current()!.session_id }).catch(() => {});
  await c.sleep(1000);
}

// ---------------------------------------------------------------- cross-host
async function multiTest(c: Ctx, step: Step, detail: Record<string, unknown>) {
  const LABEL = "rex4w-test-f2";
  const ID = `saved:${LABEL}`;
  await rex.addServer(LABEL, "http://127.0.0.1:7397");
  try {
    await c.refreshServers();
    c.tried.add(ID);
    await c.connectServer(ID);
    await waitFor(() => c.servers().find((s) => s.id === ID)?.status === "connected", 10000);

    await step("multi.run.dialog", async () => {
      const mr = c.multiRun();
      await mr.show({ action: "f_whoami", servers: [S, ID] });
      await waitFor(() => $(".multirun-go"));
      const snap = mr.snapshot();
      detail.multiActions = snap.actions.filter((a: string) => a.startsWith("f_"));
      // Click Run in the dialog.
      $<HTMLButtonElement>(".multirun-go")!.click();
      const done = await waitFor(() => $(`[data-result="${S}"]`) && $(`[data-result="${ID}"]`), 10000);
      const one = $(`[data-result="${S}"]`)?.textContent, two = $(`[data-result="${ID}"]`)?.textContent;
      detail.multiResults = { [S]: one, [ID]: two };
      return !!done && one === "srv1" && two === "srv2" && snap.actions.includes("f_whoami@2");
    });

    await step("multi.run.error", async () => {
      // An action only one side lacks fails there and succeeds elsewhere.
      const mr = c.multiRun();
      mr.choose("f_nonesuch", [S, ID]);
      const r = await mr.run();
      detail.multiError = r;
      return r[S]?.state === "error" && /not_found|no action/.test(r[S]?.text) && r[ID]?.state === "error";
    });

    await step("cross.call.forwarded", async () => {
      // An action on This PC calls the second server through this client (client_call_requested).
      const servers = crossServers(c.servers(), S);
      detail.crossServers = servers.filter((s) => s.id === ID || s.id === S);
      const r = await rex.call(S, "client.action", { action: "f_cross", args: { target: LABEL }, servers });
      detail.cross = r?.result;
      await c.sleep(500);
      const log = c.requests().log.filter((x) => x.from === S && x.to === ID);
      detail.crossLog = log;
      return !!r?.result?.version && !r.result.err && !!r.result.bad_err && log.some((x) => x.method === "server.version" && x.ok) && log.some((x) => x.method === "client.inspect" && !x.ok) && !!r.result.bad_err;
    });

    await step("cross.call.reverse", async () => {
      // And the other way: the second server calls This PC.
      const servers = crossServers(c.servers(), ID);
      const pc = servers.find((s) => s.id === S)!.name;
      const r = await rex.call(ID, "client.action", { action: "f_cross", args: { target: pc }, servers });
      detail.crossReverse = r?.result;
      return !!r?.result?.version && !r.result.err;
    });

    await step("cross.multirun.args", async () => {
      // Through the dialog with arguments: both servers call This PC... the second one does.
      const mr = c.multiRun();
      mr.choose("f_cross", [ID]);
      const pc = crossServers(c.servers(), ID).find((s) => s.id === S)!.name;
      const field = $<HTMLInputElement>(".multirun input.field")!;
      setInput(field, JSON.stringify({ target: pc }));
      await c.sleep(100);
      const r = await mr.run();
      detail.multiArgs = r;
      return r[ID]?.state === "ok" && /version/.test(r[ID]?.text);
    });
  } finally {
    await rex.removeServer(ID).catch(() => {});
    await c.refreshServers();
    detail.removed = !c.servers().some((s) => s.id === ID);
  }
}
