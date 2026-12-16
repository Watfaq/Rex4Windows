// Self-test pr-all (scripts/run-pr.ps1): a tab's pull requests in the right
// panel's PRs tab, from a stand-in gh (REX4W_GH: prints what gh would, keeps
// what was done in a state file; nothing reaches GitHub) in temp repositories
// under %TEMP%\rex4w-test-pr, and the ones a stand-in Claude Code session
// linked (REX4W_CLAUDE_DIR, matched by the title it sets). Then one PR's
// detail: checks, files and diffs, and each action only after its confirm
// (comment, approve, re-run failed, check out in the pane, merge). Nothing
// when there is no PR, and why. Then the key bar. Only a session it makes on
// the throwaway test server.
import { agentTurn, promptOf } from "./agentReady";
import { clean, mine, pasteAndEnter } from "./agentSend";
import { tailText } from "./termText";
import { touch, forget } from "./presence";
import { invoke } from "@tauri-apps/api/core";
import { tick } from "svelte";
import { rex, SHELL, type Win } from "./rex";
import { restore } from "./restore.svelte";
import { prs } from "./pr.svelte";
import { procs } from "./procinfo.svelte";
import { settings, setSetting } from "./settings.svelte";
import { listen } from "@tauri-apps/api/event";
import { autofix } from "./autofix.svelte";
import { status } from "./status.svelte";
import { toasts } from "./notify.svelte";

type Out = Record<string, any>;
type Ctx = {
  newSession: (server: string, label?: string | null) => Promise<void>;
  sleep: (ms: number) => Promise<unknown>;
  current: () => { server: string; session_id: string } | null;
  activeWindow: () => Win | null;
  side: (t: "files" | "drawer" | "ports" | "prs" | "changes" | null) => void;
};
const S = "local";

async function until<T>(f: () => T | Promise<T>, ms = 15000, step = 150): Promise<T | undefined> {
  for (let t = 0; t < ms; t += step) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return undefined;
}
async function screen(sid: string, block: string) {
  const r = await rex.call(S, "com.superlogical.terminal.format", { session_id: sid, block_id: block, args: { format: "text", trim: true } });
  return (r.content ?? "") as string;
}
function check(r: Out, name: string, ok: boolean, detail?: unknown) {
  (r.checks ??= {})[name] = ok;
  if (!ok) (r.failed ??= []).push(detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`);
}
const q = <T extends Element = HTMLElement>(s: string) => document.querySelector(s) as T | null;
/** The tab's PRs in the panel's order (before grouping by state). */
const rows = () => q("[data-pr-order]")?.getAttribute("data-pr-order") ?? "";
const fire = (el: Element | null, type: string) => el?.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
const click = (s: string) => q<HTMLButtonElement>(s)?.click();
const buttonWith = (text: string, within: ParentNode = document) => [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
/** Right-click a PR row and pick a menu item; returns whether it was there and enabled. */
async function menuPick(n: string, label: string): Promise<boolean> {
  const row = q(`[data-pr-row='${n}']`);
  if (!row) return false;
  const rr = row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rr.left + 10, clientY: rr.top + 5 }));
  await tick();
  await new Promise((ok) => setTimeout(ok, 100));
  const b = buttonWith(label, q("[data-pr-menu]") ?? document);
  if (!b || b.disabled) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    return false;
  }
  b.click();
  await tick();
  return true;
}
const menuLabels = async (n: string) => {
  const row = q(`[data-pr-row='${n}']`)!;
  const rr = row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rr.left + 10, clientY: rr.top + 5 }));
  await tick();
  await new Promise((ok) => setTimeout(ok, 100));
  const out = [...(q("[data-pr-menu]")?.querySelectorAll("button") ?? [])].map((b) => `${b.textContent?.trim()}${b.disabled ? " (off)" : ""}`);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await tick();
  return out;
};
async function menuConfirm(ok = true) {
  const asked = await until(() => q("[data-prmenu-ask]")?.getAttribute("data-prmenu-ask"), 8000);
  click(ok ? "[data-prmenu-ok]" : "[data-prmenu-cancel]");
  await tick();
  return asked;
}

export async function autotestPR(name: string, out: Out, c: Ctx) {
  const r: Out = {};
  out.pr = r;
  let sid = "";
  let rcp: boolean | undefined;
  try {
    await c.newSession(S, "rex4w-test-pr");
    sid = c.current()!.session_id;
    const b = (await until(() => c.activeWindow()?.focused_block_id))!;
    await until(async () => (await rex.call(S, "com.superlogical.terminal.process", { session_id: sid, block_id: b, args: {} }).catch(() => null))?.foreground?.cwd);
    await c.sleep(1500);
    const write = (data: string) => rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: b, args: { data } });
    const stop = async () => {
      await write("\x03");
      await c.sleep(900);
    };
    // A program in the folder (PowerShell's own cd doesn't move its process; a program it starts is there).
    const hold = "node -e \"setInterval(()=>{},1000)\"";
    await write(`cd $env:TEMP\\rex4w-test-pr\\withpr; ${hold}\r`);
    await until(() => /withpr$/i.test(prs.dirOf(S, sid, b) ?? ""), 10000);
    r.dir = prs.dirOf(S, sid, b);
    prs.forget(S);
    c.side("prs");

    // The branch's PR, in the panel; nothing on the tab or the session row.
    await until(() => rows() === "42", 20000);
    check(r, "panel: the branch's PR", rows() === "42", rows());
    const row = q("[data-pr-row='42']");
    check(r, "panel: a failed check shows ✗", row?.querySelector("[data-pr-checks]")?.getAttribute("data-pr-checks") === "✗", row?.outerHTML.slice(0, 300));
    check(r, "panel: title and review", /Fix the login bug/.test(row?.textContent ?? "") && /Review required/.test(row?.textContent ?? ""), row?.textContent);
    check(r, "panel: check counts in the row (passed/failed/running)", row?.querySelector("[data-pr-counts]")?.getAttribute("data-pr-counts") === "1/1/1", row?.querySelector("[data-pr-counts]")?.outerHTML);
    check(r, "panel: says how it is sorted", /newest change first/.test(q("[data-pr-sort]")?.textContent ?? ""));
    check(r, "panel: no chip on the tab or session row", !q(".tabs [data-pr]") && !q("aside [data-pr]"));
    check(r, "panel: count on the PRs tab", /PRs\s*1/.test(document.querySelector("aside.side header")?.textContent ?? ""), document.querySelector("aside.side header")?.textContent);

    // Claude Code in the pane: every PR its session linked (latest first), then the branch's.
    await stop();
    await write(`node $env:TEMP\\rex4w-test-pr\\claude-code\\cli.js\r`);
    await until(() => rows() === "78,77,42,90,91", 25000);
    check(r, "claude: created, the branch's, then mentioned (links and PR #n), each once", rows() === "78,77,42,90,91", { rows: rows(), title: procs.get(S, sid, b)?.title, links: JSON.parse(JSON.stringify(prs.links)) });
    await until(() => q("[data-pr-group='merged']"), 8000);
    check(r, "claude: state from gh (merged)", !!q("[data-pr-group='merged']"));
    const why = (n: string) => q(`[data-pr-row='${n}']`)?.closest("li")?.querySelector("[data-pr-why-linked]")?.getAttribute("data-pr-why-linked");
    // Grouped by state: Open first; Merged folded until opened.
    await until(() => !q("[data-pr-group='pending']"), 10000);
    const groupsShown = [...document.querySelectorAll("[data-pr-group]")].map((e) => e.getAttribute("data-pr-group")).join(",");
    check(r, "groups: open, merged, then others' mentioned PRs (both folded)", groupsShown === "open,merged,mentioned" && !q("[data-pr-row='77']") && !q("[data-pr-row='90']"), { groupsShown, shown: [...document.querySelectorAll("[data-pr-row]")].map((e) => e.getAttribute("data-pr-row")) });
    const openRows = [...document.querySelectorAll("[data-pr-group='open'] [data-pr-row]")].map((e) => e.getAttribute("data-pr-row")).join(",");
    check(r, "groups: newest change first (the user's own mentioned PR among them)", openRows === "42,78,91", openRows);
    check(r, "rows: author on each", q("[data-pr-row='91'] [data-pr-author]")?.getAttribute("data-pr-author") === "me" && q("[data-pr-row='42'] [data-pr-author]")?.getAttribute("data-pr-author") === "octo");
    check(r, "claude: a PR only in tool output isn't listed", !rows().split(",").includes("96"), rows());
    click("[data-pr-group-head='mentioned']");
    await tick();
    check(r, "groups: unfold mentioned", !!q("[data-pr-group='mentioned'] [data-pr-row='90']"));
    click("[data-pr-group-head='merged']");
    await tick();
    check(r, "groups: unfold merged", !!q("[data-pr-group='merged'] [data-pr-row='77']"));
    check(r, "claude: why each is shown", why("78") === "created" && why("42") === "branch" && why("90") === "mentioned" && why("91") === "mentioned", [why("78"), why("42"), why("90"), why("91")]);
    check(r, "claude: a linked PR says worked on, not created", /Worked on here/.test(q("[data-pr-row='78'] [data-pr-why-linked]")?.textContent ?? ""), q("[data-pr-row='78'] [data-pr-why-linked]")?.textContent);
    // Hide one from this tab (kept per tab), then show it again.
    q("[data-pr-row='90']")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await tick();
    const hideItem = await until(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem], .menu button")].find((e) => /Hide from this tab/.test(e.textContent ?? "")), 3000);
    hideItem?.click();
    await until(() => !q("[data-pr-row='90']"), 3000);
    const hk = Object.keys(settings["prs.hidden"]).find((k) => k.startsWith(`${S}|${sid}|`));
    check(r, "hide: gone from the list, kept for this tab", !q("[data-pr-row='90']") && !!hk && settings["prs.hidden"][hk]?.includes("https://github.com/example/repo/pull/90") && !hk.endsWith("|"), { hk, hidden: settings["prs.hidden"] });
    click("[data-pr-unhide]");
    await until(() => q("[data-pr-row='90']"), 3000);
    check(r, "hide: Show hidden brings it back", !!q("[data-pr-row='90']") && !Object.keys(settings["prs.hidden"]).length);

    // Changes: where the Claude conversation works (its worktree, on its own branch), not the terminal's folder.
    c.side("changes");
    const wt = await until(() => q("[data-changes-branch='feature/wt']"), 15000);
    check(r, "changes: the Claude conversation's worktree, with its branch", !!wt && !!q("[data-changes-file='README.md']"), { roots: [...document.querySelectorAll("[data-changes-root]")].map((e) => e.getAttribute("data-changes-root")), none: q("[data-changes-none]")?.textContent, work: prs.workDir(S, sid, b) });
    click("[data-changes-file='README.md']");
    const wd = await until(() => q("[data-changes-diff='README.md'] table.code"), 8000);
    check(r, "changes: a file's diff", !!wd && /changed in the worktree/.test(wd.textContent ?? ""), q("[data-changes-diff]")?.textContent?.slice(0, 200));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    [...document.querySelectorAll("dialog[open]")].forEach((d) => (d as HTMLDialogElement).close());
    await c.sleep(300);
    c.side("prs");
    await c.sleep(300);
    const asideR = document.querySelector("aside.side")?.getBoundingClientRect();
    const tabs = [...document.querySelectorAll("[data-side-tab]")].map((e) => e.getBoundingClientRect());
    check(r, "panel: every page button fits in the panel", !!asideR && tabs.length === 5 && tabs.every((x) => x.right <= asideR.right && x.left >= asideR.left), { right: asideR?.right, tabs: tabs.map((x) => [Math.round(x.left), Math.round(x.right)]) });

    // A Claude pane whose title matches no session: the latest session no pane matched.
    await stop();
    await write(`node $env:TEMP\\rex4w-test-pr\\claude-code\\cli.js "Something else" s95\r`);
    await until(() => rows() === "42,95", 25000);
    check(r, "claude: no title match, the latest unmatched session", rows() === "42,95", rows());

    // The PR large over the tab's panes, with the Claude pane still there.
    click("[data-pr-row='42']");
    const big = await until(() => q("[data-pr-view='42']"), 10000);
    const pcol = q(".pcol")?.getBoundingClientRect();
    const pvr = big?.getBoundingClientRect();
    check(r, "view: over the panes, not in the panel", !!big && !big.closest("aside") && !!pcol && !!pvr && Math.abs(pvr.width - pcol.width) < 2 && pvr.height > 300, { pcol: pcol && [pcol.width, pcol.height], pv: pvr && [pvr.width, pvr.height] });
    // Opaque in every theme and backdrop (Mica makes the layer colors see-through), and on top of the panes.
    const root = document.documentElement;
    const was = { theme: root.dataset.theme, backdrop: root.dataset.backdrop };
    const looks: string[] = [];
    for (const theme of ["dark", "light"])
      for (const backdrop of ["mica", "solid", "acrylic", ""]) {
        root.dataset.theme = theme;
        root.dataset.backdrop = backdrop;
        const bg = getComputedStyle(big!).backgroundColor;
        const alpha = /rgba\([^)]*,\s*([\d.]+)\)/.exec(bg)?.[1];
        if (alpha !== undefined && Number(alpha) < 1) looks.push(`${theme}/${backdrop || "-"}: ${bg}`);
        if (bg === "transparent") looks.push(`${theme}/${backdrop || "-"}: transparent`);
      }
    Object.assign(root.dataset, was);
    check(r, "view: opaque in every theme and backdrop", looks.length === 0, looks);
    const hit = pvr ? document.elementFromPoint(pvr.left + pvr.width / 2, pvr.top + pvr.height / 2) : null;
    check(r, "view: on top of the panes", !!hit?.closest("[data-pr-view]"), hit?.className);
    check(r, "view: header checks", q("[data-pr-head-checks]")?.getAttribute("data-pr-head-checks") === "1/1/1", q("[data-pr-head-checks]")?.textContent);
    const desc = await until(() => q("[data-pr-desc] h2"), 5000);
    const dEl = q("[data-pr-desc]");
    check(r, "overview: description as Markdown, full height", !!desc && /What changed/.test(desc.textContent ?? "") && !!dEl?.querySelector("strong") && (dEl?.clientHeight ?? 0) > 250, { h: dEl?.clientHeight, pv: q("[data-pr-view]")?.clientHeight, head: q("[data-pr-view] > header")?.clientHeight, body: q("[data-pr-view] .body")?.clientHeight, win: window.innerHeight, note: q("[data-pr-note]")?.textContent });
    click("[data-pr-log='test']");
    const logText = await until(() => q("[data-pr-logtext]"), 8000);
    check(r, "overview: a failed check's log", /assertion failed: logged_in/.test(logText?.textContent ?? ""), q("[role=dialog]")?.textContent?.slice(0, 300));
    check(r, "overview: the log can go to Claude", !!q("[data-pr-log-send]"));
    buttonWith("Close", q("dialog[open]") ?? document)?.click();
    await c.sleep(300);

    click("[data-pr-tab='conversation']");
    const th = await until(() => q("[data-pr-thread='src/main.rs:2']"), 8000);
    check(r, "conversation: an inline thread with file:line and its code", !!th && /hello rex/.test(th.querySelector(".hunk")?.textContent ?? "") && !!th.querySelector(".md strong"), th?.outerHTML.slice(0, 300));
    const resolved = q<HTMLDetailsElement>("[data-pr-thread='README.md:2']");
    check(r, "conversation: a resolved thread is folded", !!resolved && !resolved.open);
    check(r, "conversation: a thread can go to Claude", !!q("[data-pr-thread-send]"));

    click("[data-pr-tab='files']");
    await until(() => document.querySelectorAll("[data-pr-file]").length === 2, 8000);
    check(r, "files: listed", document.querySelectorAll("[data-pr-file]").length === 2);
    click("[data-pr-file='src/main.rs']");
    await until(() => q("[data-pr-diff='src/main.rs'] table.code"), 5000);
    check(r, "files: a thread under its line", !!q("[data-pr-inline-thread='src/main.rs:2']"));
    const viewedBox = q<HTMLInputElement>("[data-pr-viewed='src/main.rs']")!;
    viewedBox.click();
    await tick();
    check(r, "files: viewed tick", viewedBox.checked && /1 \/ 2 viewed/.test(q(".fsum")?.textContent ?? ""), q(".fsum")?.textContent);
    // A click on a line number: a comment there.
    const ln = (ref: string) => q(`[data-pr-diff='src/main.rs'] tr[data-line='${ref}'] td.ln`);
    fire(ln("RIGHT:3"), "mousedown");
    fire(ln("RIGHT:3"), "mouseup");
    await tick();
    const typeIn = async (sel: string, text: string) => {
      const ta = q<HTMLTextAreaElement>(sel)!;
      ta.value = text;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
    };
    check(r, "files: a click on a line starts a comment", !!q("[data-pr-composer='3-3']"));
    await typeIn("[data-pr-composer='3-3'] [data-pr-draft-text]", "Call login() before printing");
    click("[data-pr-composer='3-3'] [data-pr-draft-add]");
    await tick();
    check(r, "files: the comment waits in the review", !!q("[data-pr-draft='src/main.rs:3']") && q("[data-pr-tray]")?.getAttribute("data-pr-tray") === "1");
    // A drag over line numbers: several lines.
    fire(ln("RIGHT:1"), "mousedown");
    fire(ln("RIGHT:2"), "mouseup");
    await tick();
    check(r, "files: a drag picks several lines", !!q("[data-pr-composer='1-2']"));
    await typeIn("[data-pr-composer='1-2'] [data-pr-draft-text]", "Range note");
    click("[data-pr-composer='1-2'] [data-pr-draft-add]");
    await tick();
    // Submit both as one review, after a confirm.
    await typeIn("[data-pr-review-body]", "Two things");
    click("[data-pr-submit='COMMENT']");
    const askedReview = await until(() => q("[data-pr-ask='review_COMMENT']"), 4000);
    check(r, "review: asks first, naming the comments", !!askedReview && /2 comments on the code/.test(askedReview.textContent ?? ""), askedReview?.textContent);
    click("[data-confirm-ok]");
    await until(() => /Review submitted/.test(q("[data-pr-note]")?.textContent ?? ""), 8000);
    check(r, "review: submitted", /Review submitted/.test(q("[data-pr-note]")?.textContent ?? ""), q("[data-pr-note]")?.textContent);
    await until(() => q("[data-pr-inline-thread='src/main.rs:3']"), 8000);
    check(r, "review: its comments come back as threads on their lines", !!q("[data-pr-inline-thread='src/main.rs:3']") && !!q("[data-pr-inline-thread='src/main.rs:1-2']"), [...document.querySelectorAll("[data-pr-inline-thread]")].map((e) => e.getAttribute("data-pr-inline-thread")));
    check(r, "review: the tray is empty", q("[data-pr-tray]")?.getAttribute("data-pr-tray") === "0");

    // A comment for Claude: pasted (bracketed, no Enter), then pasted and sent.
    fire(ln("RIGHT:3"), "mousedown");
    fire(ln("RIGHT:3"), "mouseup");
    await tick();
    await typeIn("[data-pr-composer='3-3'] [data-pr-draft-text]", "Please rename login to sign_in");
    click("[data-pr-composer='3-3'] [data-pr-draft-add]");
    await tick();
    click("[data-pr-send-claude]");
    const sendText = await until(() => q<HTMLTextAreaElement>("[data-pr-send-text]"), 4000);
    check(r, "claude: the message names file:line, the code and the comment", !!sendText && /src\/main\.rs:3/.test(sendText.value) && /login\(\);/.test(sendText.value) && /rename login to sign_in/.test(sendText.value), sendText?.value);
    click("[data-pr-send-paste]");
    const pasted = await until(async () => /GOT .*\\u001b\[200~Review comments on PR #42/.test(await screen(sid, b)), 8000);
    check(r, "claude: pasted as a paste, not typed", !!pasted, (await screen(sid, b)).slice(-600));
    check(r, "claude: no Enter", !/GOT "\\r"/.test(await screen(sid, b)));
    check(r, "claude: the sent comments leave the tray", q("[data-pr-tray]")?.getAttribute("data-pr-tray") === "0");
    click("[data-pr-tab='conversation']");
    await until(() => q("[data-pr-thread-send]"), 4000);
    click("[data-pr-thread-send]");
    await until(() => q("[data-pr-send-submit]"), 4000);
    click("[data-pr-send-submit]");
    // What was pasted before waits in the box: it isn't added to that.
    const full = await until(() => /Not sent: there is an unsent draft/.test(q("[data-pr-note]")?.textContent ?? ""), 8000);
    check(r, "claude: not added to a draft in the box, and said", !!full && !/A review thread on/.test(await screen(sid, b)), q("[data-pr-note]")?.textContent);
    await rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: b, args: { data: "\x02" } });
    await c.sleep(500);
    click("[data-pr-thread-send]");
    await until(() => q("[data-pr-send-submit]"), 4000);
    click("[data-pr-send-submit]");
    const sent = await until(async () => /SENT "A review thread on/.test(await screen(sid, b)) && /^Sent/.test(q("[data-pr-note]")?.textContent?.trim() ?? ""), 8000);
    check(r, "claude: paste and send presses Enter", !!sent, (await screen(sid, b)).slice(-300));
    // AutoFix: off until turned on; asks first; each finding once; auto-send only into an idle Claude.
    const U42 = "https://github.com/example/repo/pull/42";
    autofix.stop();
    autofix.reset();
    // Turned on by hand below; the setting's own part is tested on its own (auto:).
    setSetting("autofix.auto", false);
    let beats = 0;
    const unBeat = await listen("rex-heartbeat", () => beats++);
    autofix.every = 1500;
    autofix.gap = 0;
    autofix.away = 0;
    autofix.most = 1000;
    check(r, "autofix: off at first", q("[data-autofix]")?.getAttribute("data-autofix") === "off" && !autofix.isOn(U42));
    // No Claude pane in the tab: the switch says so (it used to do nothing).
    const realIs = prs.agentOf.bind(prs);
    prs.agentOf = () => null;
    await tick();
    click("[data-autofix-toggle]");
    await until(() => /No Claude Code or Codex pane/.test(q("[data-autofix-why]")?.textContent ?? ""), 5000);
    check(r, "autofix: without a Claude pane it says why", !autofix.isOn(U42) && /No Claude Code or Codex pane/.test(q("[data-autofix-why]")?.textContent ?? "") && !q<HTMLInputElement>("[data-autofix-toggle]")?.checked, q("[data-autofix-why]")?.textContent);
    prs.agentOf = realIs;
    await tick();
    check(r, "autofix: no ask-first choice any more", !q("[data-autofix-mode]") && ![...document.querySelectorAll("option")].some((o) => /Ask first/i.test(o.textContent ?? "")));
    click("[data-autofix-toggle]");
    await tick();
    // A failed check goes straight to the idle Claude pane, pasted and sent.
    const afSent = await until(async () => /SENT "AutoFix for PR #42/.test((await screen(sid, b)).replace(/\n/g, "")) && /Sent CI failure/.test(autofix.get(U42)?.log.map((l) => l.text).join("|") ?? ""), 15000);
    const afScreen = (await screen(sid, b)).replace(/\n/g, "");
    check(r, "autofix: a failed check goes straight to Claude", !!afSent && /Sent CI failure: CI \/ test/.test(autofix.get(U42)?.log.map((l) => l.text).join("|") ?? ""), { log: autofix.get(U42)?.log, screen: afScreen.slice(-400) });
    check(r, "autofix: the message has the failed job and its log", /Check failed: CI \/ test/.test(afScreen) && /assertion failed: logged_in/.test(afScreen), afScreen.slice(-600));
    check(r, "autofix: existing comments count as seen", !/comment by|review by|review comment/.test(autofix.get(U42)?.log.map((l) => l.text).join("|") ?? ""), autofix.get(U42)?.log);
    await until(() => q("[data-pr-row='42'] [data-pr-autofix]")?.getAttribute("data-pr-autofix") === "on", 5000);
    check(r, "autofix: shown on the list row", q("[data-pr-row='42'] [data-pr-autofix]")?.getAttribute("data-pr-autofix") === "on");
    await c.sleep(4000);
    check(r, "autofix: the same failure isn't found again", (autofix.get(U42)?.log.filter((l) => /^Found/.test(l.text)).length ?? 0) === 1, autofix.get(U42)?.log);
    // A new comment goes straight to Claude too.
    click("[data-pr-tab='conversation']");
    await until(() => q("[data-pr-text]"), 4000);
    const ta0 = q<HTMLTextAreaElement>("[data-pr-text]")!;
    ta0.value = "as rev: Please rename the flag";
    ta0.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    // While Claude Code is working, it waits.
    const realOwn = status.ownState.bind(status);
    status.ownState = ((s: string, se: string, bl: string) => (bl === b ? "working" : realOwn(s, se, bl))) as typeof status.ownState;
    await write("\x05");
    click("[data-pr-action='comment']");
    await until(() => q("[data-pr-ask='comment']"), 4000);
    click("[data-confirm-ok]");
    const waiting = await until(() => q("[data-autofix-pending]"), 10000);
    await c.sleep(3500);
    check(r, "autofix: auto-send waits while Claude is working", !!waiting && !/Please rename the flag/.test(await screen(sid, b)), { log: autofix.get(U42)?.log });
    status.ownState = realOwn;
    await write("\x06");
    const auto = await until(async () => /SENT "AutoFix[^]*Please rename the flag/.test((await screen(sid, b)).replace(/\n/g, "")) && /Sent comment by rev/.test(autofix.get(U42)?.log.map((l) => l.text).join("|") ?? ""), 15000);
    check(r, "autofix: auto-send pastes a new comment into idle Claude and presses Enter", !!auto, { log: autofix.get(U42)?.log, screen: (await screen(sid, b)).slice(-300) });
    click("[data-autofix-logbtn]");
    await tick();
    check(r, "autofix: a log of what it did", /Sent comment by rev/.test(q("[data-autofix-log]")?.textContent ?? "") && /Sent CI failure/.test(q("[data-autofix-log]")?.textContent ?? ""), q("[data-autofix-log]")?.textContent);
    // The user's own account is left out, whoever wrote it (Claude Code posts as the user): no loop.
    // The same thing again isn't news either, and after so many messages in an hour it pauses.
    {
      const said = () => autofix.get(U42)?.log.map((l) => l.text).join("|") ?? "";
      const got = async () => (await screen(sid, b)).replace(/\n/g, "");
      const post = async (body: string) => {
        await invoke("rex_pr_act", { server: S, path: autofix.get(U42)!.dir, url: U42, action: "comment", body, method: null, runs: [] }).catch((e) => (r.postError = `${e}`));
        if (!body.startsWith("set ")) await autofix.look(U42);
      };
      const log0 = autofix.get(U42)!.log.length;
      await post("Done in 1eb8738e: the old name still works.");
      await post("as rev: Is the old flag name still in the docs?");
      const theirs = await until(async () => /SENT "AutoFix[^]*Is the old flag name still in the docs/.test(await got()), 15000);
      check(r, "own: a comment from the user's own account isn't sent, said in the log", /Left out, from your own account: comment by me/.test(said()) && !/old name still works/.test(await got()), { log: autofix.get(U42)?.log });
      check(r, "own: someone else's is", !!theirs, { log: autofix.get(U42)?.log });
      const me = prs.me[S];
      const who = prs.whoAmI.bind(prs);
      prs.me[S] = "";
      prs.whoAmI = (async () => {}) as typeof prs.whoAmI;
      await post("as rev: And in the changelog, is it there too?");
      await c.sleep(2500);
      const held = !/in the changelog/.test(await got());
      prs.me[S] = me;
      prs.whoAmI = who;
      await autofix.look(U42);
      const then = await until(async () => /SENT "AutoFix[^]*in the changelog/.test(await got()), 15000);
      check(r, "own: while the user's account isn't known, comments wait", held && !!then, { held, log: autofix.get(U42)?.log });
      // The same text by the same account again; the same check failing again on the same commit.
      await until(() => !autofix.get(U42)?.pending, 8000);
      const finds = () => autofix.get(U42)!.log.slice(log0).filter((l) => /^Found/.test(l.text)).map((l) => l.text);
      const n0 = finds().length;
      await post("as rev: And in the changelog, is it there too?");
      await post("set job=3");
      await autofix.look(U42);
      await c.sleep(2500);
      check(r, "once: the same comment again, or the same check on the same commit, isn't sent again", finds().length === n0 && !autofix.get(U42)?.pending, { finds: finds() });
      await post("set oid=bbbb");
      await autofix.look(U42);
      const next = await until(() => finds().length === n0 + 1, 8000);
      check(r, "once: the check failing on a new commit is sent", !!next && /CI failure/.test(finds().at(-1) ?? ""), { finds: finds() });
      await until(() => !autofix.get(U42)?.pending, 15000);
      // Too many in an hour.
      const w = autofix.get(U42)!;
      check(r, "limit: what it sends by itself is counted, 6 in an hour at most", (w.sentAt?.length ?? 0) >= 4 && new (autofix.constructor as any)().most === 6, w.sentAt?.length);
      autofix.most = 6;
      w.sentAt = Array.from({ length: 6 }, () => Date.now() - 60_000);
      await post("as rev: One more, the seventh?");
      await until(() => w.paused, 8000);
      await c.sleep(1500);
      check(r, "limit: then it pauses, keeps what waits and says so in the PR view", !autofix.isOn(U42) && /6 messages within an hour/.test(w.paused ?? "") && !!w.pending && !/the seventh/.test(await got()) && /within an hour/.test(q("[data-autofix-why]")?.textContent ?? ""), { paused: w.paused, why: q("[data-autofix-why]")?.textContent });
      autofix.enable({ url: U42, number: 42, server: S, session: sid, block: w.block, dir: w.dir, conv: w.conv });
      autofix.most = 1000;
      const seventh = await until(async () => /SENT "AutoFix[^]*the seventh/.test(await got()), 15000);
      check(r, "limit: turned on again, it goes on", !!seventh && autofix.isOn(U42), { log: autofix.get(U42)?.log.slice(-4) });
    }
    // Claude Code's real screen and status: background tasks don't hold AutoFix up, a running turn
    // does, and so does an unsent draft in the input box (said in the PR view, no notice).
    {
      const nw = await rex.call<any>(S, "session.new_window", { session_id: sid, layout: { block: { flavor: SHELL, options: {} } }, focus: false });
      const bf: string = nw.block_ids?.[0];
      const put = (data: string) => rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: bf, args: { data } });
      const text = async () => (await screen(sid, bf)).replace(/\n/g, "");
      await c.sleep(2000);
      await put(`cls; node $env:TEMP\\rex4w-test-pr\\claude-code\\cli.js "Ready" s-ready bg\r`);
      await until(() => prs.agentOf(S, sid, bf)?.id === "claude", 15000);
      await until(async () => /1 shell/.test(await text()), 8000);
      const w = autofix.get(U42)!;
      const was = { block: w.block, picked: w.picked, conv: w.conv };
      check(r, "bind: the conversation that created the PR is kept with it", w.conv === "s95" && !w.picked, { conv: w.conv, picked: w.picked });
      await autofix.setBlock(U42, bf);
      check(r, "bind: a pane picked by hand: the conversation in it", w.block === bf && !!w.picked && w.conv === "s-ready", w.conv);
      const find = (name: string) => {
        w.lastSent = 0;
        w.pending = { head: `AutoFix for PR #42 ${name}`, parts: ["ready test"], what: [name], at: Date.now() };
      };
      const beforeToasts = toasts.length;
      find("READY-BG");
      const bg = await until(async () => /SENT "AutoFix for PR #42 READY-BG/.test(await text()) && !w.pending, 15000);
      check(r, "ready: only background tasks left: sent, though its status says working", !!bg && status.get(S, sid, bf)?.state === "working", { s: (await text()).slice(-400), log: w.log.slice(-2), st: status.get(S, sid, bf) });
      await put("\x05");
      await c.sleep(500);
      find("READY-TURN");
      await c.sleep(5000);
      check(r, "ready: a running turn: waits", !!w.pending && !/READY-TURN/.test(await text()), (await text()).slice(-300));
      await put("\x01");
      await c.sleep(300);
      await put("\x06");
      const said = await until(() => q("[data-autofix-draft]"), 12000);
      await c.sleep(4000);
      check(r, "ready: an unsent draft: not sent, said in the PR view", !!said && !!w.pending && !!w.draft && !/READY-TURN/.test(await text()) && /half a thought/.test(await text()), { said: said?.textContent, s: (await text()).slice(-300), log: w.log.slice(-2) });
      check(r, "ready: said once in the log, no notice", w.log.filter((l) => /unsent draft/.test(l.text)).length === 1 && toasts.length === beforeToasts, { log: w.log.slice(-4), toasts: toasts.map((x) => x.text) });
      check(r, "ready: Send by hand doesn't add to the draft either", !(await autofix.send(U42, true)) && !/READY-TURN/.test(await text()));
      await put("\x02");
      const later = await until(async () => /SENT "AutoFix for PR #42 READY-TURN/.test(await text()) && !w.pending, 15000);
      check(r, "ready: goes once the box is empty", !!later && !w.pending && !w.draft && !q("[data-autofix-draft]"), { s: (await text()).slice(-300), log: w.log.slice(-2) });
      w.block = was.block;
      w.picked = was.picked;
      w.conv = was.conv;
      await put("\x03");
      await rex.call(S, "session.close_window", { session_id: sid, window_id: nw.window_id ?? nw.window?.window_id }).catch(() => {});
    }
    // Two tabs with Claude Code in one folder, on one branch: AutoFix goes only to the conversation
    // that created the PR, never to the one that only came across it (as happened), nor to the
    // focused tab; when another conversation is in that pane, it pauses and sends nowhere.
    {
      const nw = await rex.call<any>(S, "session.new_window", { session_id: sid, layout: { block: { flavor: SHELL, options: {} } }, focus: false });
      const b2: string = nw.block_ids?.[0];
      const put = (data: string) => rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: b, args: { data } });
      const flat = async (bl: string) => (await screen(sid, bl)).replace(/\n/g, "");
      const logs = () => autofix.get(U42)?.log.map((l) => l.text).join("|") ?? "";
      await c.sleep(1500);
      await rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: b2, args: { data: `cd $env:TEMP\\rex4w-test-pr\\withpr; node $env:TEMP\\rex4w-test-pr\\claude-code\\cli.js "Compare the speed" s60\r` } });
      const both = await until(() => prs.agentOf(S, sid, b2)?.id === "claude", 15000);
      check(r, "route: a second tab with Claude Code", !!both && !!b2 && b2 !== b, { b2 });
      const whyOf = (bl: string) => prs.ofPane(S, sid, bl).find((p) => p.pr.url === U42)?.why;
      const linked = await until(() => whyOf(b2) === "created" && prs.ofPane(S, sid, b2).find((p) => p.pr.url === U42)?.pr.state === "OPEN", 15000);
      check(r, "route: the second tab's Claude has the PR linked and is on its branch too", !!linked, { b: whyOf(b), b2: whyOf(b2) });
      const realAt = autofix.at;
      const [c1, c2] = [await realAt(S, sid, b), await realAt(S, sid, b2)];
      check(r, "route: each pane's conversation is known, and only one created the PR", c1?.id === "s95" && c1.created.join() === U42 && c2?.id === "s60" && !c2.created.length, { c1, c2 });
      // By itself, looking from the tab that only has it linked.
      const meWas = prs.me[S];
      prs.me[S] = "octo";
      setSetting("autofix.auto", true);
      const aside = autofix.watches[U42];
      delete autofix.watches[U42];
      await autofix.autoOn(S, sid, [b2]);
      await until(() => autofix.get(U42), 5000);
      check(r, "route: by itself it goes to the one that created the PR, not the one it is linked in", autofix.get(U42)?.block === b && autofix.get(U42)?.conv === "s95", { to: autofix.get(U42)?.block, b, b2 });
      delete autofix.watches[U42];
      autofix.at = async (s, se, bl, m) => (bl === b ? null : realAt(s, se, bl, m));
      await autofix.autoOn(S, sid, [b2]);
      await c.sleep(1500);
      check(r, "route: when the creator can't be told, it isn't turned on at all", !autofix.get(U42), autofix.get(U42)?.block);
      autofix.at = realAt;
      // From a version that kept no conversation: paused at the start, back on only to the creator.
      const raw = localStorage.getItem("rex4w.autofix");
      const old = { ...JSON.parse(JSON.stringify(aside)), block: b2, conv: undefined, off: false, paused: undefined, picked: undefined };
      localStorage.setItem("rex4w.autofix", JSON.stringify({ [U42]: old }));
      const started = (new (autofix.constructor as any)() as typeof autofix).watches[U42];
      localStorage.setItem("rex4w.autofix", raw ?? "{}");
      check(r, "route: one bound the old way is paused at the start", !!started.off && !!started.paused && !!started.rebind, started);
      autofix.watches[U42] = started;
      await autofix.autoOn(S, sid, [b2]);
      await until(() => autofix.isOn(U42), 5000);
      check(r, "route: and comes back by itself, to the creator", autofix.isOn(U42) && autofix.get(U42)?.block === b && autofix.get(U42)?.conv === "s95" && (autofix.get(U42)?.seen.length ?? 0) >= old.seen.length, { to: autofix.get(U42)?.block, conv: autofix.get(U42)?.conv });
      setSetting("autofix.auto", false);
      prs.me[S] = meWas;
      // Two that created it (a copied conversation): the user picks.
      autofix.at = async (s, se, bl, m) => ({ ...(await realAt(s, se, bl, m))!, created: [U42] });
      autofix.disable(U42);
      await tick();
      click("[data-autofix-toggle]");
      const picks = await until(() => (document.querySelectorAll("[data-autofix-pick]").length >= 2 ? document.querySelectorAll("[data-autofix-pick]") : null), 8000);
      check(r, "route: two that created it: asks which, sends nowhere yet", !!picks && !autofix.isOn(U42), { picks: picks?.length, why: q("[data-autofix-why]")?.textContent, on: autofix.isOn(U42) });
      autofix.at = realAt;
      click("[data-autofix-toggle]");
      await until(() => autofix.isOn(U42), 8000);
      let w = autofix.get(U42)!;
      check(r, "route: turned on by hand, it goes to the pane that created the PR", autofix.isOn(U42) && w.block === b && !w.picked && q("[data-autofix-to]")?.getAttribute("data-autofix-to") === b, { block: w?.block, b, b2, to: q("[data-autofix-to]")?.textContent });
      autofix.stop();
      await c.sleep(2500);
      const find = (name: string) => {
        w.pending = { head: `AutoFix for PR #42 ${name}`, parts: ["route test"], what: [name], at: Date.now() };
        w.lastSent = 0;
      };
      const deliver = () => (autofix as any).deliver(w) as Promise<void>;
      // The other tab is in front; a finding goes to the PR's pane only.
      await rex.call(S, "session.focus_block", { session_id: sid, block_id: b2 }).catch(() => {});
      find("ROUTE-ONE");
      await autofix.send(U42, true);
      const one = /SENT "AutoFix for PR #42 ROUTE-ONE/.test(await flat(b));
      check(r, "route: with the other tab focused, only the PR's pane gets it", one && !w.pending && !/ROUTE-ONE/.test(await flat(b2)), { s: (await flat(b)).slice(-300), log: w.log.slice(-2) });
      // The user was at that pane a moment ago: it waits, and says so; later it goes.
      await rex.call(S, "session.focus_block", { session_id: sid, block_id: b }).catch(() => {});
      autofix.away = 60_000;
      touch(b);
      find("AWAY");
      await deliver();
      await until(() => c.activeWindow()?.focused_block_id === b, 5000);
      if (!q("[data-pr-view='42']")) prs.view = { server: S, session: sid, block: b, dir: w.dir, url: U42, blocks: [b] };
      await until(() => q("[data-autofix-hold]"), 10000);
      check(r, "away: not while the user is using that pane", !!w.pending && !/AWAY/.test(await flat(b)) && /using that pane/.test(q("[data-autofix-hold]")?.textContent ?? ""), { hold: w.hold, view: JSON.stringify(prs.view), at: c.activeWindow()?.focused_block_id, b, pend: q("[data-autofix-pending]")?.textContent });
      forget(b);
      autofix.at = async (s, se, bl, m) => ({ ...(await realAt(s, se, bl, m))!, typed: Date.now() - 5000 });
      await deliver();
      check(r, "away: nor when they just sent it something from elsewhere", !!w.pending && !/AWAY/.test(await flat(b)), w.hold);
      autofix.at = realAt;
      await deliver();
      check(r, "away: goes once they left it alone", !w.pending && !w.hold && /SENT "AutoFix for PR #42 AWAY/.test(await flat(b)), { hold: w.hold, log: w.log.slice(-3) });
      autofix.away = 0;
      // Which conversation is there can't be told: waits.
      find("UNSURE");
      autofix.at = async () => null;
      const unsure = await autofix.send(U42, true);
      check(r, "route: when it can't be told which conversation is there, nothing is sent", !unsure && !!w.pending && autofix.isOn(U42) && !!w.hold && !/UNSURE/.test((await flat(b)) + (await flat(b2))), w.hold);
      // Another conversation in that pane, even one that created the PR as well: paused, sent nowhere.
      autofix.at = async () => ({ id: "another", created: [U42], typed: 0, cwd: null });
      const sent2 = await autofix.send(U42, true);
      await c.sleep(1000);
      check(r, "route: another conversation in the pane: it pauses and sends to no pane", !sent2 && !autofix.isOn(U42) && /Paused: another conversation/.test(logs()) && !/UNSURE/.test((await flat(b)) + (await flat(b2))), autofix.get(U42)?.log.slice(-2));
      check(r, "quiet: the pause is a mark on the PR (why kept), not a notice", !!autofix.get(U42)?.paused && !toasts.some((x) => /AutoFix/.test(`${x.title ?? ""} ${x.text}`)), { paused: autofix.get(U42)?.paused, toasts: toasts.map((x) => x.text) });
      autofix.at = realAt;
      // Enter that never takes: the text stays in the box, it pauses and says so.
      const again = () => {
        autofix.enable({ url: U42, number: 42, server: S, session: sid, block: b, dir: w.dir, conv: "s95" });
        autofix.stop();
        w = autofix.get(U42)!;
      };
      const pane = { server: S, session: sid, block: b };
      const boxNow = async () => (await promptOf(pane))?.text;
      const sentOf = async (name: string) => (await flat(b)).split(`SENT "AutoFix for PR #42 ${name}`).length - 1;
      again();
      check(r, "enter: what waited at a pause is kept when turned on again", w.pending?.what.join() === "UNSURE", w.pending?.what);
      await c.sleep(2500);
      await put("\x0e");
      find("LOST");
      const lost = await autofix.send(U42, true);
      await tick();
      check(r, "enter: never takes: the text stays in the box, paused, said as written but not sent", !lost && /^\[Pasted text #\d+ \+\d+ lines\]$/.test((await boxNow()) ?? "") && !(await sentOf("LOST")) && !autofix.isOn(U42) && !!w.pending && /written in the input box of .*but not sent/.test(q("[data-autofix-why]")?.textContent ?? ""), { box: await boxNow(), why: q("[data-autofix-why]")?.textContent, s: (await flat(b)).slice(-300) });
      check(r, "enter: pressed again several times before that", (await flat(b)).split("ENTER LOST").length > 4, (await flat(b)).split("ENTER LOST").length - 1);
      // Enter works again: Send goes on with what is there, it isn't written twice.
      await put("\x0e");
      const went = await autofix.send(U42, true);
      check(r, "enter: Send then presses Enter only, once sent it is on again", went && (await sentOf("LOST")) === 1 && (await flat(b)).split("PR #42 LOST").length === 3 && (await boxNow()) === "" && autofix.isOn(U42) && !w.pending && !w.put, { n: await sentOf("LOST"), log: w.log.slice(-3), box: await boxNow() });
      autofix.stop();
      // The user sent it themself: not again.
      await put("\x0e");
      find("BYHAND");
      await autofix.send(U42, true);
      await put("\x0e");
      await put("\r");
      await c.sleep(500);
      again();
      await autofix.send(U42, true);
      await c.sleep(500);
      check(r, "enter: sent by the user meanwhile: not a second time", (await sentOf("BYHAND")) === 1 && !w.pending && /taken as sent/.test(w.log.map((l) => l.text).join()), { n: await sentOf("BYHAND"), log: w.log.slice(-3) });
      // A slow one: the paste shows up late and the first two Enters are lost. It goes by itself.
      await put("\x0f");
      find("SLOW");
      const slow = await autofix.send(U42, true);
      check(r, "enter: lost twice: pressed again until it takes, sent once", slow && (await sentOf("SLOW")) === 1 && (await boxNow()) === "" && autofix.isOn(U42), { n: await sentOf("SLOW"), log: w.log.slice(-2) });
      // The user types behind it meanwhile: their words are left alone, and not sent.
      find("MIXED");
      const mixing = autofix.send(U42, true);
      await until(async () => /Pasted text/.test((await boxNow()) ?? ""), 5000);
      await put("mine");
      await mixing;
      check(r, "enter: what the user typed behind it stays, with it", /\]mine$/.test((await boxNow()) ?? "") && !(await sentOf("MIXED")) && !autofix.isOn(U42) && /not sent/.test(w.paused ?? ""), { box: await boxNow(), paused: w.paused });
      await put("\x02");
      await put("\x0f");
      // Whole and exactly once, whatever it is, slow or not; only there, with the focus in another
      // Claude Code where the user has begun to type.
      await rex.call(S, "session.focus_block", { session_id: sid, block_id: b2 }).catch(() => {});
      const put2 = (data: string) => rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: b2, args: { data } });
      await put2("\x01");
      await until(() => c.activeWindow()?.focused_block_id === b2, 5000);
      await c.sleep(500);
      const other = await screen(sid, b2);
      const sum = (t: string) => `SUM ${t.length}:${[...t].reduce((h, x) => (Math.imul(h, 31) + x.codePointAt(0)!) | 0, 7).toString(36)};`;
      const zh = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. 检查失败：登录后没有跳转，请看第 ${i * 7} 行的日志（“用户名”为空时）。`).join("\n");
      const texts: Record<string, string> = {
        "one line": "Please rename the flag, and keep the old name working.",
        "two lines": "First line\nand a second one, with `code` and \"quotes\"",
        "Chinese, one line": "请把这个开关改个名字，旧名字也要能用。",
        "Chinese, many lines": zh(40),
        "long": Array.from({ length: 160 }, (_, i) => `line ${i} of a failed check's log: error[E0308] expected \`Foo\`, found \`Bar\``).join("\n"),
        "very long Chinese": zh(500),
        "a log with colors and an end of paste in it": "a \x1b[31mred\x1b[0m word\x1b[201~ and more\r\nnext",
      };
      const m1 = texts["one line"];
      const seen: [string, boolean][] = [[m1, true], ["Please renamthe flag, and keep the old n\name working.", true], ["[Pasted text #3 +9\nlines]", true], [m1 + " ok", false], [m1 + "a", false], ["Please rena\ufffd the flag, and keep the old name working.", true], ["Please rena\ufffd the flag, and keep the old name working. ok", false], ["half a thought", false], ["", false], ["[Pasted text #3 +9 lines]and", false], ["[Pasted text #3 +9 lines][Pasted text #4]", false]];
      check(r, "send: what is in the box is told from what the user typed", seen.every(([x, y]) => mine(x, m1) === y), seen.filter(([x, y]) => mine(x, m1) !== y));
      const went2: Record<string, unknown> = {};
      const sendAll = async (t: typeof pane, read: () => Promise<string>, how: string) => {
        for (const [name, text] of Object.entries(texts)) {
          const n = async () => (await read()).replace(/\n/g, "").split(sum(clean(text))).length;
          const n0 = await n();
          const box0 = await promptOf(t);
          const res = await pasteAndEnter(t, text);
          const ok = res === "sent" && (await until(async () => (await n()) > n0, 3000)) && (await n()) === n0 + 1;
          went2[`${how}: ${name}`] = ok ? true : [res, n0, await n(), box0, (await read()).slice(-300), await promptOf(t).catch(String)];
        }
      };
      await sendAll(pane, () => screen(sid, b), "quick");
      await put("\x03");
      await c.sleep(1000);
      await put(`cls; node $env:TEMP\\rex4w-test-pr\\claude-code\\cli.js "Speed up the parser" s95\r`);
      // The new one's box, not the old one's still on the screen.
      await until(async () => !(await screen(sid, b)).includes("SUM ") && (await boxNow()) === "", 15000);
      await put("\x0f");
      await sendAll(pane, () => screen(sid, b), "slow");
      await put("\x0f");
      check(r, "send: one line, many lines, Chinese, long ones arrive whole, once, also when slow", Object.values(went2).every((x) => x === true), went2);
      const ends = await Promise.all([0, 1, 2, 3, 4, 5].map((k) => tailText(S, sid, b, 15000 + k, "vt").then((t) => t.slice(-60), (e) => `${e}`)));
      check(r, "read: the end of a pane full of Chinese, wherever the part begins", new Set(ends).size === 1 && /auto mode on/.test(ends[0]), ends);
      check(r, "focus: nothing goes to the focused pane or what was begun there", (await screen(sid, b2)) === other && (await promptOf({ ...pane, block: b2 }))?.text === "half a thought" && c.activeWindow()?.focused_block_id === b2, { was: other.slice(-200), is: (await screen(sid, b2)).slice(-200) });
      await put2("\x02");
      // The same in a WSL shell (when this PC has one with node).
      {
        for (const k of Object.keys(went2)) delete went2[k];
        const ww = await rex.call<any>(S, "session.new_window", { session_id: sid, layout: { block: { flavor: SHELL, options: {} } }, focus: false });
        const bw = { server: S, session: sid, block: ww.block_ids?.[0] as string };
        const type = (data: string) => rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: bw.block, args: { data } });
        await c.sleep(1500);
        await type(`cls; $p = "/mnt/" + $env:TEMP.Substring(0,1).ToLower() + $env:TEMP.Substring(2).Replace("\\","/"); wsl.exe -e sh "$p/rex4w-test-pr/wsl.sh"\r`);
        const up = await until(async () => (await promptOf(bw).catch(() => null))?.text === "", 20000);
        r.wsl = up ? "tested" : `skipped: ${(await screen(sid, bw.block)).slice(-300)}`;
        if (up) {
          await sendAll(bw, () => screen(sid, bw.block), "quick");
          await type("\x0f");
          await sendAll(bw, () => screen(sid, bw.block), "slow");
          check(r, "send: the same in a WSL shell", Object.values(went2).every((x) => x === true), { ...went2 });
        }
        await type("\x03");
        await rex.call(S, "session.close_window", { session_id: sid, window_id: ww.window_id ?? ww.window?.window_id }).catch(() => {});
      }
      // Dismissed: what was there isn't asked about any more.
      autofix.dismiss(U42);
      // Two sends at once: one message.
      again();
      await c.sleep(2500);
      find("TWICE");
      await Promise.all([autofix.send(U42, true), autofix.send(U42, true), deliver()]);
      check(r, "send: never twice at once", (await flat(b)).split(/SENT "AutoFix for PR #42 TWICE/).length === 2 && !/Couldn't send/.test(w.log.slice(-3).map((l) => l.text).join()), { log: w.log.slice(-3) });
      autofix.start();
      // Back as it was for the rest: on, to the first pane; the second tab closed.
      await rex.call(S, "session.close_window", { session_id: sid, window_id: nw.window_id ?? nw.window?.window_id }).catch(() => {});
      await rex.call(S, "session.focus_block", { session_id: sid, block_id: b }).catch(() => {});
    }
    // Nothing more is sent for the rest (the pane becomes a shell later; it must not get anything).
    autofix.gap = 1e12;

    // Sooner while checks run: PR 42 has a check still pending (lint), so it is looked at every 30 s, not 60.
    await until(() => autofix.get(U42)?.running !== undefined, 10000);
    check(r, "cadence: a PR with a running check is marked to be looked at sooner", autofix.get(U42)?.running === true, autofix.get(U42)?.running);
    check(r, "cadence: 60 s, 30 s while checks run, 1 minute between messages", new (autofix.constructor as any)().every === 60_000 && new (autofix.constructor as any)().everyRunning === 30_000 && new (autofix.constructor as any)().gap === 60_000);
    check(r, "cadence: the app's heartbeat comes (AutoFix keeps its pace when the window is minimized)", !!(await until(() => beats > 0, 12000)), beats);
    unBeat();

    // Setting autofix.auto: the user's own open PRs whose Claude Code pane is clear get AutoFix by themselves.
    {
      const U78 = "https://github.com/example/repo/pull/78", U77 = "https://github.com/example/repo/pull/77", U90 = "https://github.com/example/repo/pull/90";
      const meWas = prs.me[S];
      const saved42 = autofix.watches[U42];
      const clear = () => [U42, U78, U77, U90].forEach((u) => delete autofix.watches[u]);
      clear();
      prs.me[S] = "octo";
      await autofix.autoOn(S, sid, [b]);
      check(r, "auto: off in settings, nothing is turned on", ![U42, U78].some((u) => autofix.get(u)));
      setSetting("autofix.auto", true);
      prs.me[S] = "someone-else";
      await autofix.autoOn(S, sid, [b]);
      check(r, "auto: others' PRs aren't turned on", ![U42, U78].some((u) => autofix.get(u)));
      prs.me[S] = "octo";
      await autofix.autoOn(S, sid, [b]);
      await until(() => autofix.get(U42), 5000);
      const [w78, w42] = [autofix.get(U78), autofix.get(U42)];
      // The pane's Claude created 42 only.
      check(r, "auto: own open PRs the pane's Claude created get AutoFix, to that pane", !w78 && !!w42 && !w42.off && w42.block === b, { w78: w78?.block, w42: w42?.block, b, rows: prs.ofPanes(S, sid, [b]).map((p) => `${p.pr.number}:${p.why}:${p.pr.state}:${p.pr.author}`) });
      check(r, "auto: not a merged one, nor one only mentioned", !autofix.get(U77) && !autofix.get(U90));
      autofix.disable(U42);
      await autofix.autoOn(S, sid, [b]);
      check(r, "auto: one the user turned off stays off", !autofix.isOn(U42));
      check(r, "quiet: AutoFix never shows a notice (on by itself, findings, pause, pick)", !toasts.some((x) => /AutoFix/.test(`${x.title ?? ""} ${x.text}`)), toasts.map((x) => x.text));
      setSetting("autofix.auto", false);
      prs.me[S] = meWas;
      clear();
      if (saved42) autofix.watches[U42] = saved42;
      (autofix as any).save();
    }

    // Codex, by the same code: its own session file says which conversation is in the pane, which PR it
    // created and where it works. Another of the folder, written to later, isn't taken for it.
    {
      const U79 = "https://github.com/example/repo/pull/79", CX = "01a27000-0000-7000-8000-00000000c0de";
      const nw = await rex.call<any>(S, "session.new_window", { session_id: sid, layout: { block: { flavor: SHELL, options: {} } }, focus: false });
      const bx: string = nw.block_ids?.[0];
      const put = (data: string) => rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: bx, args: { data } });
      const flat = async (bl: string) => (await screen(sid, bl)).replace(/\n/g, "");
      await c.sleep(1500);
      await put(`cd $env:TEMP\\rex4w-test-pr\\withpr; node $env:TEMP\\rex4w-test-pr\\node_modules\\@openai\\codex\\cli.js "withpr" ${CX}\r`);
      const there = await until(() => prs.agentOf(S, sid, bx)?.id === "codex", 15000);
      check(r, "codex: its pane is known", !!there, procs.get(S, sid, bx));
      await until(() => flat(bx).then((x) => /shortcuts/.test(x)), 8000);
      const at = await autofix.at(S, sid, bx);
      check(r, "codex: the conversation in its pane, the PR it created, when it was written to", at?.id === CX && at.created.join() === U79 && at.typed === Date.parse("2026-12-08T10:00:00Z") && /\\wt$/.test(at.cwd ?? ""), at);
      const rowsX = () => prs.ofPane(S, sid, bx).map((p) => `${p.pr.number}:${p.why}`).join();
      const listed = await until(() => /79:created.*93:mentioned/.test(rowsX()), 15000);
      check(r, "codex: PRs it created and mentions, from its session file, not the other session's", !!listed && !/94|92/.test(rowsX()), { rows: rowsX(), ids: (prs as any).ids });
      const dirX = prs.workDir(S, sid, bx);
      check(r, "codex: changes are those of the folder it works in", /rex4w-test-pr\\wt$/i.test(dirX ?? ""), dirX);
      const back = await (restore as any).pane(S, sid, bx, undefined);
      check(r, "codex: what comes back after a restart is that very conversation, in its folder", back.agent?.kind === "codex" && back.agent.id === CX && /\\wt$/.test(back.agent.dir ?? ""), back);
      const pick = await autofix.choose(S, sid, U79, [b, bx]);
      check(r, "codex: AutoFix finds the pane that created the PR", "block" in pick && pick.block === bx && pick.conv === CX && !pick.picked, pick);
      const meWas = prs.me[S];
      prs.me[S] = "octo";
      setSetting("autofix.auto", true);
      await until(() => prs.ofPane(S, sid, bx).find((p) => p.pr.url === U79)?.pr.state === "OPEN", 15000);
      await autofix.autoOn(S, sid, [bx]);
      const w = await until(() => autofix.get(U79), 5000);
      check(r, "codex: its own PR gets AutoFix by itself, to that pane", w?.block === bx && w.conv === CX && w.agent === "codex", w);
      setSetting("autofix.auto", false);
      prs.me[S] = meWas;
      if (w) {
        autofix.stop();
        const find = (name: string) => (w.pending = { head: `AutoFix for PR #79 ${name}`, parts: ["codex test"], what: [name], at: Date.now() });
        find("CODEX-ONE");
        const ok = await autofix.send(U79, true);
        check(r, "codex: what AutoFix found is sent there, and only there", ok && !w.pending && /SENT "AutoFix for PR #79 CODEX-ONE/.test(await flat(bx)) && !/CODEX-ONE/.test(await flat(b)), { s: (await flat(bx)).slice(-400), log: w.log.slice(-3) });
        const pane = { server: S, session: sid, block: bx };
        await put("\x05");
        await c.sleep(400);
        const busy = await agentTurn(pane);
        await put("\x06");
        await c.sleep(400);
        check(r, "codex: a running turn is seen, and its end", busy === "working" && (await agentTurn(pane)) === "ready", busy);
        await put("\x01");
        await c.sleep(400);
        find("CODEX-DRAFT");
        const no = await autofix.send(U79, true);
        check(r, "codex: not into an unsent draft", !no && !!w.draft && !!w.pending && !/CODEX-DRAFT/.test(await flat(bx)), { log: w.log.slice(-2) });
        await put("\x03");
        await until(() => !prs.agentOf(S, sid, bx), 15000);
        const gone = await autofix.send(U79, true);
        check(r, "codex: not once it ended", !gone && !autofix.isOn(U79) && /Codex isn't running/.test(w.paused ?? ""), w.paused);
        delete autofix.watches[U79];
        autofix.start();
      }
      await rex.call(S, "session.close_window", { session_id: sid, window_id: nw.window_id ?? nw.window?.window_id }).catch(() => {});
      await rex.call(S, "session.focus_block", { session_id: sid, block_id: b }).catch(() => {});
      await c.sleep(500);
    }

    // The list's right-click menu, with Claude in the tab: unresolved review comments to Claude (pasted, no Enter).
    const labels = await menuLabels("42");
    r.menu = labels;
    check(r, "menu: the common actions", ["Open details", "Open in browser", "Copy link", "Copy #42", "Copy branch name", "Copy title", "Check out in this pane… (off)", "Check out in a new tab…", "Send failed CI logs to Claude…", "Send unresolved review comments to Claude…", "Ask Claude to review this PR…", "Turn AutoFix off", "Re-run failed checks…", "Approve…", "Merge…", "Convert to draft…", "Close PR…", "Refresh"].every((x) => labels.includes(x)), labels);
    check(r, "menu: copy link", (await menuPick("42", "Copy link")) && (window as any).__rexClipboard === U42, (window as any).__rexClipboard);
    await menuPick("42", "Copy branch name");
    check(r, "menu: copy branch", (window as any).__rexClipboard === "feature/login", (window as any).__rexClipboard);
    await menuPick("42", "Send unresolved review comments to Claude…");
    const tAsk = await menuConfirm(true);
    const tSent = await until(async () => /GOT .*Unresolved review comments on PR #42/.test((await screen(sid, b)).replace(/\n/g, "")), 15000);
    check(r, "menu: unresolved comments pasted into Claude after a confirm", tAsk === "Paste" && !!tSent, { tAsk, note: q("[data-pr-menu-note]")?.textContent, screen: (await screen(sid, b)).slice(-300) });
    check(r, "menu: the review comments include file:line", /src\/main\.rs:2/.test(await screen(sid, b)));
    await menuPick("42", "Ask Claude to review this PR…");
    await menuConfirm(true);
    const rv = await until(async () => /GOT .*Please review PR #42/.test((await screen(sid, b)).replace(/\n/g, "")), 8000);
    check(r, "menu: ask Claude to review (pasted, no Enter)", !!rv && !/Please review PR #42[^\n]*\\r"/.test(await screen(sid, b)));

    // Esc goes back to the panes.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    check(r, "view: Esc goes back to the panes", !q("[data-pr-view]"));

    // A PR in full. The pane is a shell again, whose `gh` prints what it is given.
    await stop();
    await write("function gh { \"FAKE-GH $args\" }; [Environment]::CurrentDirectory = $PWD.Path\r");
    await c.sleep(600);
    await until(() => rows() === "42", 10000);
    // The list's menu, in a shell pane: draft and back, close and reopen, check out in a new tab; each asks first.
    check(r, "menu: Claude items off without a Claude pane", (await menuLabels("42")).includes("Ask Claude to review this PR… (off)"));
    await menuPick("42", "Convert to draft…");
    check(r, "menu: cancel changes nothing", (await menuConfirm(false)) === "Convert to draft");
    await c.sleep(1500);
    check(r, "menu: still open after cancel", !q("[data-pr-group='draft']"));
    await menuPick("42", "Convert to draft…");
    await menuConfirm(true);
    await until(() => q("[data-pr-group='draft'] [data-pr-row='42']"), 10000);
    check(r, "menu: convert to draft", !!q("[data-pr-group='draft'] [data-pr-row='42']"));
    check(r, "menu: a draft offers ready for review", await menuPick("42", "Mark ready for review…"));
    await menuConfirm(true);
    await until(() => q("[data-pr-group='open'] [data-pr-row='42']"), 10000);
    check(r, "menu: ready for review", !!q("[data-pr-group='open'] [data-pr-row='42']"));
    // AutoFix stops for a closed PR: not looked at while it is closed here, the rest needs it on.
    const every = autofix.every;
    autofix.every = 1e12;
    await menuPick("42", "Close PR…");
    await menuConfirm(true);
    await until(() => q("[data-pr-group='closed']"), 10000);
    check(r, "menu: close", !!q("[data-pr-group='closed']"));
    click("[data-pr-group-head='closed']");
    await tick();
    check(r, "menu: a closed PR offers reopen", await menuPick("42", "Reopen PR…"));
    await menuConfirm(true);
    await until(() => q("[data-pr-group='open'] [data-pr-row='42']"), 10000);
    check(r, "menu: reopen", !!q("[data-pr-group='open'] [data-pr-row='42']"));
    autofix.every = every;
    const tabsBefore = c.activeWindow()?.window_id;
    await menuPick("42", "Check out in a new tab…");
    await menuConfirm(true);
    await until(() => c.activeWindow()?.window_id !== tabsBefore, 10000);
    const nb = c.activeWindow()?.focused_block_id;
    const nt = nb ? await until(async () => /FAKE-GH pr checkout 42|gh pr checkout 42/.test(await screen(sid, nb).catch(() => "")), 15000) : false;
    check(r, "menu: check out in a new tab, in the pane's folder", !!nt && /withpr|wt/i.test(prs.dirOf(S, sid, nb!) ?? (await screen(sid, nb!))), { nb, dir: nb && prs.dirOf(S, sid, nb), screen: nb && (await screen(sid, nb).catch(() => "")).slice(-200) });
    if (nb) await rex.call(S, "block.close", { session_id: sid, block_id: nb }).catch(() => {});
    await c.sleep(800);

    click("[data-pr-row='42']");
    const view = await until(() => q("[data-pr-view='42']"), 10000);
    check(r, "detail: opens", !!view);
    check(r, "detail: failed check with its log link", /actions\/runs\/555/.test(q("[data-pr-check='FAILURE']")?.getAttribute("title") ?? ""));
    click("[data-pr-tab='files']");
    await until(() => document.querySelectorAll("[data-pr-file]").length === 2, 8000);
    click("[data-pr-file='src/main.rs']");
    const diff = await until(() => q("[data-pr-diff='src/main.rs'] table.code"), 5000);
    check(r, "detail: a file's diff", !!diff && /hello rex/.test(diff.textContent ?? ""), q("[data-pr-diff]")?.outerHTML.slice(0, 300));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await tick();
    check(r, "detail: → goes to the next file", q("[data-pr-diff]")?.getAttribute("data-pr-diff") === "README.md", q("[data-pr-diff]")?.getAttribute("data-pr-diff"));
    check(r, "detail: viewed is remembered", !!q<HTMLInputElement>("[data-pr-viewed='src/main.rs']")?.checked);
    click("[data-pr-tab='conversation']");
    await until(() => q("[data-pr-text]"), 4000);

    const say = async (text: string) => {
      const ta = q<HTMLTextAreaElement>("[data-pr-text]")!;
      ta.value = text;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
    };
    const confirmIt = async (action: string, ok: boolean) => {
      const asked = await until(() => q(`[data-pr-ask='${action}']`), 4000);
      click(ok ? "[data-confirm-ok]" : "[data-confirm-cancel]");
      await tick();
      return !!asked;
    };
    const comments = () => [...document.querySelectorAll("[data-pr-comment]")].map((e) => e.textContent ?? "").join(" | ");

    // Comment: asks first; Cancel posts nothing.
    await say("Looks good to me");
    click("[data-pr-action='comment']");
    check(r, "comment: asks first", await confirmIt("comment", false));
    await c.sleep(1200);
    check(r, "comment: cancel posts nothing", !/Looks good to me/.test(comments()), comments());
    click("[data-pr-action='comment']");
    await confirmIt("comment", true);
    await until(() => /Looks good to me/.test(comments()), 8000);
    check(r, "comment: posted after OK", /Looks good to me/.test(comments()), comments());

    // Approve.
    await until(() => q<HTMLButtonElement>("[data-pr-action='approve']") && !q<HTMLButtonElement>("[data-pr-action='approve']")!.disabled, 8000);
    click("[data-pr-action='approve']");
    check(r, "approve: asks first", await confirmIt("approve", true));
    await until(() => /approved/.test(comments()), 8000);
    check(r, "approve: review shows", /approved/.test(comments()), comments());

    // Re-run the failed run (its id from the check's link).
    await until(() => q<HTMLButtonElement>("[data-pr-action='rerun']") && !q<HTMLButtonElement>("[data-pr-action='rerun']")!.disabled, 8000);
    click("[data-pr-action='rerun']");
    check(r, "rerun: asks first", await confirmIt("rerun", true));
    click("[data-pr-tab='overview']");
    await until(() => q("[data-pr-check='IN_PROGRESS']"), 8000);
    check(r, "rerun: the run starts again", !!q("[data-pr-check='IN_PROGRESS']"));

    // Check out: types `gh pr checkout 42` in the pane.
    await until(() => q<HTMLButtonElement>("[data-pr-action='checkout']") && !q<HTMLButtonElement>("[data-pr-action='checkout']")!.disabled, 8000);
    click("[data-pr-action='checkout']");
    check(r, "checkout: asks first", await confirmIt("checkout", true));
    const typed = await until(async () => /FAKE-GH pr checkout 42/.test(await screen(sid, b)), 8000);
    check(r, "checkout: typed in the pane", !!typed, (await screen(sid, b)).slice(-300));

    // Merge with the method picked in the confirm.
    await until(() => q<HTMLButtonElement>("[data-pr-action='merge']") && !q<HTMLButtonElement>("[data-pr-action='merge']")!.disabled, 8000);
    click("[data-pr-action='merge']");
    await until(() => q("[data-pr-ask='merge']"), 4000);
    buttonWith("Rebase")?.click();
    await tick();
    check(r, "merge: asks first", await confirmIt("merge", true));
    await until(() => q("[data-pr-view='42']")?.getAttribute("data-pr-state") === "MERGED", 8000);
    check(r, "merge: merged", q("[data-pr-view='42']")?.getAttribute("data-pr-state") === "MERGED");
    click("[data-pr-tab='overview']");
    await tick();
    check(r, "merge: with the method picked", /merged with --rebase/.test(q("[data-pr-view='42']")?.textContent ?? ""));
    await until(() => !autofix.isOn("https://github.com/example/repo/pull/42"), 8000);
    check(r, "autofix: stops by itself once merged", !autofix.isOn("https://github.com/example/repo/pull/42") && /Stopped: the PR is merged/.test(autofix.get("https://github.com/example/repo/pull/42")?.log.map((l) => l.text).join("|") ?? ""), autofix.get("https://github.com/example/repo/pull/42")?.log);
    check(r, "autofix: nothing went to the shell", !/AutoFix for PR/.test((await screen(sid, b)).split("FAKE-GH")[1] ?? ""));
    autofix.stop();
    autofix.reset();
    click("[data-pr-close]");
    await tick();

    // A folder whose branch has no PR: no rows, and why.
    await write(`cd ..\\nopr; ${hold}\r`);
    await until(() => /nopr$/i.test(prs.dirOf(S, sid, b) ?? ""), 10000);
    await until(() => prs.info[`${S}|${prs.dirOf(S, sid, b)}`], 10000);
    await tick();
    check(r, "no PR: no rows", rows() === "", rows());
    r.explain = prs.explain(S, sid, b);
    check(r, "no PR: the panel says why", /none for branch feature\/login/.test(q("[data-pr-why]")?.textContent ?? ""), q("[data-pr-why]")?.textContent);

    // The key bar: each button sends what the keyboard would.
    await stop();
    await write(`node $env:TEMP\\rex4w-test-pr\\keys.js\r`);
    await until(async () => /READY/.test(await screen(sid, b)), 10000);
    settings["keybar.show"] = true;
    const bar = await until(() => q("[data-keybar]"), 5000);
    check(r, "keybar: shown under the panes", !!bar);
    for (const k of ["↑", "1", "Esc", "Send ⏎", "Ctrl+C"]) {
      click(`[data-keybar] [data-key="${k}"]`);
      await c.sleep(300);
    }
    const got = await until(async () => /KEYS:([0-9a-f ]+)END/.exec((await screen(sid, b)).replace(/\s*\n\s*/g, ""))?.[1].trim(), 8000);
    check(r, "keybar: sends the keys' bytes", got === "1b5b41 31 1b 0d 03", got);
    click("[data-keybar] .x");
    await tick();
    check(r, "keybar: hides", !q("[data-keybar]"));

    // The drawer: how to park says itself; the pane menu, the tab menu and the shortcut park.
    await stop();
    rcp = settings["terminal.rightClickPastes"];
    settings["terminal.rightClickPastes"] = true;
    document.querySelector(".xterm-host")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, shiftKey: true, clientX: 200, clientY: 200 }));
    const shiftMenu = await until(() => [...document.querySelectorAll("[role=menuitem]")].some((e) => e.textContent?.includes("Park in drawer")), 3000);
    check(r, "drawer: Shift+right-click opens the pane menu when right-click pastes directly", !!shiftMenu);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    [...document.querySelectorAll("[role=menu][aria-label=Terminal]")].forEach((m) => m.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await c.sleep(300);
    settings["terminal.rightClickPastes"] = false;
    c.side("drawer");
    const hint = await until(() => q("[data-drawer-empty]"), 5000);
    check(r, "drawer: the empty page says how to park", /Park in drawer/.test(hint?.textContent ?? "") && /Ctrl\+Shift\+K/.test(hint?.textContent ?? ""), hint?.textContent);
    const menuItem = (label: string) => [...document.querySelectorAll("[role=menuitem]")].find((e) => e.textContent?.includes(label)) as HTMLElement | undefined;
    const wid = c.activeWindow()!.window_id;
    const tabEl = [...document.querySelectorAll("[data-middle-closes]")].find((e) => e.closest(".active") || e.classList.contains("active")) ?? document.querySelector("[data-middle-closes]");
    tabEl?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    check(r, "drawer: the tab menu has Park tab in drawer", !!(await until(() => menuItem("Park tab in drawer"), 3000)));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.body.click();
    await c.sleep(300);
    // Split, then park the new pane from its right-click menu.
    const paneHost = () => document.querySelector(`[data-block="${c.activeWindow()?.focused_block_id}"] .xterm-host, .pane.focused .xterm-host`) ?? document.querySelector(".xterm-host");
    paneHost()?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    (await until(() => menuItem("Split right"), 3000))?.click();
    const two = await until(() => (c.activeWindow()?.layers.flatMap((l) => JSON.stringify(l.layout).match(/block_id/g) ?? []).length ?? 0) >= 2 && c.activeWindow()!.focused_block_id !== b && c.activeWindow()!.focused_block_id, 10000);
    await c.sleep(1200);
    paneHost()?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    const parkItem = await until(() => menuItem("Park in drawer"), 3000);
    const firstItem = document.querySelector('[role=menu][aria-label="Terminal"] [role=menuitem]')?.textContent ?? "";
    check(r, "pane menu: a plain right-click opens it, Paste first", /^\s*Paste/.test(firstItem), firstItem);
    check(r, "drawer: the pane menu has Park in drawer", !!parkItem, { two, items: [...document.querySelectorAll("[role=menuitem]")].map((e) => e.textContent?.trim()), hosts: document.querySelectorAll(".xterm-host").length, focused: c.activeWindow()?.focused_block_id });
    parkItem?.click();
    await until(() => q(`[data-parked="${two}"]`), 8000);
    check(r, "drawer: the pane is parked and the drawer shows it", !!two && !!q(`[data-parked="${two}"]`), { two, cards: document.querySelectorAll("[data-parked]").length, side: q("aside.side")?.textContent?.slice(0, 200), list: (await rex.call(S, "session.list_blocks", { session_id: sid })).blocks?.map((x: any) => `${x.block_id}:${x.placement}`) });
    // The shortcut, on a tab's only pane: the tab goes whole.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "K", code: "KeyK", ctrlKey: true, shiftKey: true, bubbles: true }));
    await until(() => q(`[data-parked="${b}"]`), 8000);
    const after = await until(() => c.activeWindow()?.window_id !== wid && c.activeWindow()?.window_id, 5000);
    check(r, "drawer: Ctrl+Shift+K parks the only pane: the tab goes, a new tab keeps the session", !!q(`[data-parked="${b}"]`) && !!after && document.querySelectorAll("[data-parked]").length === 2, { cards: document.querySelectorAll("[data-parked]").length, after, wid });
  } catch (e) {
    r.error = `${e}`;
  } finally {
    settings["keybar.show"] = false;
    if (rcp !== undefined) settings["terminal.rightClickPastes"] = rcp;
    c.side(null);
    if (sid) await rex.call(S, "session.destroy", { session_id: sid }).catch(() => {});
    const checks = Object.values(r.checks ?? {});
    r.summary = `${checks.filter(Boolean).length}/${checks.length} passed`;
  }
}

/** pr-probe (scripts/run-probe.ps1): read only, against the user's own servers. For each
 * tab of each session on This PC, what the PRs tab would compute: each pane's program,
 * folder, title, the Claude session matched and the PRs found, with why. Opens no
 * session (no pane attaches, so nothing is resized), types nothing, changes nothing. */
export async function autotestPRProbe(out: Out, sleep: (ms: number) => Promise<unknown>, servers: () => { id: string; state?: string; status?: string }[]) {
  const { status } = await import("./status.svelte");
  const r: Out = { tabs: [] };
  out.probe = r;
  const tabs: { srv: string; session: string; label: string; tab: string; blocks: string[]; naming?: unknown; w?: any }[] = [];
  await sleep(8000); // the saved servers connect
  r.servers = servers().map((s) => `${s.id}:${s.state ?? s.status ?? "?"}`);
  for (const sv of servers()) {
  const S = sv.id;
  const sessions = (((await rex.call(S, "session.list", {}).catch(() => null))?.sessions) ?? []) as { session_id: string; label: string }[];
  for (const s of sessions) {
    const v = await rex.call(S, "session.view", { session_id: s.session_id });
    for (const w of v.windows ?? []) {
      const blocks: string[] = [];
      const walk = (n: any) => {
        if (!n || typeof n !== "object") return;
        if (typeof n.block_id === "string" && !blocks.includes(n.block_id)) blocks.push(n.block_id);
        for (const x of Object.values(n)) walk(x);
      };
      walk(w.layers);
      const { isDefaultWindowLabel, isDefaultBlockLabel } = await import("./procinfo.svelte");
      const vb = (w.layers ?? []).flatMap((l: any) => l.blocks ?? []);
      const naming = { window: w.label, windowAuto: isDefaultWindowLabel(w), blocks: vb.map((b: any) => ({ block: b.block_id.slice(-6), label: b.label, flavor: b.flavor, auto: isDefaultBlockLabel(b) })) };
      tabs.push({ srv: S, session: s.session_id, label: s.label, tab: w.label || w.window_id.slice(-6), blocks, naming, w });
      for (const b of blocks) procs.ensure(S, s.session_id, b);
    }
  }
  }
  r.statusKnown = Object.keys(status.blocks).length;
  // Let the lookups (procs, Claude transcripts, gh) settle.
  for (let i = 0; i < 12; i++) {
    for (const t of tabs) prs.ofPanes(t.srv, t.session, t.blocks);
    await sleep(2500);
  }
  for (const t of tabs) {
    const S = t.srv;
    const panes = t.blocks.map((b) => {
      const i = procs.get(S, t.session, b);
      const dir = prs.dirOf(S, t.session, b);
      const agent = prs.agentOf(S, t.session, b);
      const links = dir && agent ? prs.links[`${S}|${dir}|${agent.id}`] : undefined;
      return {
        block: b.slice(-6),
        fg: i?.fg?.name,
        pwd: i?.pwd?.path,
        title: i?.title,
        status: status.get(S, t.session, b),
        agent: agent?.id,
        dir,
        work: prs.workDir(S, t.session, b),
        sessions: links ? links.list.map((l) => `${l.title} (${l.prs.length})`) : "not loaded",
        matched: dir ? (prs as any).sessionIn(S, t.session, b, dir)?.title ?? null : null,
        branch: dir ? prs.info[`${S}|${dir}`] : undefined,
        explain: prs.explain(S, t.session, b),
      };
    });
    const shown = prs.ofPanes(S, t.session, t.blocks).map((p) => `#${p.pr.number} ${p.why}${p.count ? " x" + p.count : ""}${p.pr.state ? " " + p.pr.state : ""} by ${p.pr.author ?? "?"} ${p.pr.url}`);
    for (const p of panes) (p as any).title2 = procs.title(S, t.session, t.blocks.find((b) => b.endsWith(p.block))!);
    const { windowTitle } = await import("./procinfo.svelte");
    r.tabs.push({ server: S, session: t.label, tab: t.tab, name: windowTitle(S, t.session, t.w, "?"), naming: t.naming, shown, panes });
    // What a restore after a restart would bring back for this tab's panes.
    r.restore = r.restore ?? {};
    for (const b of t.blocks) (r.restore as any)[b.slice(-6)] = await (restore as any).pane(S, t.session, b, undefined).catch((e: unknown) => `${e}`);
  }
}

/** pr-wsl (scripts/run-p.ps1 -Scenario pr-wsl): the PRs tab as in the user's window, on a
 * throwaway server: a WSL pane in a real repository folder whose program sets a Claude Code
 * title and status (OSC 0, 7, 7501) as Claude Code does, with the real transcripts there and
 * the real gh (read only: `gh pr view`). One session per case, each destroyed after. */
export async function autotestPRWsl(name: string, out: Out, c: Ctx) {
  const r: Out = { cases: [] };
  out.prwsl = r;
  // A repository of yours in WSL and the titles of Claude Code conversations there, with the PRs
  // each should list: set these before running this read-only check.
  const dir: string = (window as any).__rexPrDir ?? "/home/you/projects/app";
  const cases: [string, string[]][] = (window as any).__rexPrCases ?? [["app PR #12", ["12"]]];
  const base = dir.split("/").pop() ?? "";
  for (const [title, expect] of cases) {
    let sid = "";
    const cr: Out = { title };
    r.cases.push(cr);
    try {
      await c.newSession(S, "rex4w-test-prwsl");
      sid = c.current()!.session_id;
      const b = (await until(() => c.activeWindow()?.focused_block_id))!;
      await c.sleep(1500);
      const write = (data: string) => rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: b, args: { data } });
      // Typed into PowerShell: `$ keeps $PWD for bash; bash's printf reads the octal escapes.
      const sh = String.raw`printf '\033]7;file://test%s\033\\' ` + "`$PWD; " + String.raw`printf '\033]0;\342\234\263 ` + title + String.raw`\007'; printf '\033]7501;state=done:app=claude-code\033\\'; sleep 600`;
      await write(`wsl.exe -d Debian --cd ${dir} -e bash -c "${sh}"\r`);
      c.side("prs");
      await until(() => expect.every((n) => rows().split(",").includes(n)), 60000, 500);
      cr.rows = rows();
      cr.paneTitle = procs.get(S, sid, b)?.title;
      cr.dir = prs.dirOf(S, sid, b);
      cr.fg = procs.get(S, sid, b)?.fg?.name;
      cr.explain = prs.explain(S, sid, b);
      const aside = document.querySelector("aside.side")?.getBoundingClientRect();
      cr.panel = { right: aside?.right, width: aside?.width, buttons: [...document.querySelectorAll("aside.side header button, aside.side header [role=radio], aside.side header label")].map((e) => { const x = e.getBoundingClientRect(); return `${e.textContent?.trim()}@${Math.round(x.left)}-${Math.round(x.right)}`; }) };
      check(r, `${title}: its PRs show`, expect.every((n) => cr.rows.split(",").includes(n)), cr.rows);
      await until(() => !q("[data-pr-group='pending']"), 30000, 300);
      cr.groups = [...document.querySelectorAll("[data-pr-group]")].map((g) => `${g.getAttribute("data-pr-group")}: ${[...g.querySelectorAll("[data-pr-row]")].map((e) => `#${e.getAttribute("data-pr-row")} ${e.querySelector("[data-pr-counts]")?.getAttribute("data-pr-counts") ?? ""} ${e.querySelector("[data-pr-review]")?.getAttribute("data-pr-review") ?? ""}`.trim()).join(", ") || "(folded)"}`);
      // An open PR in the large view, read only: description, conversation, files and a diff.
      const open1 = q("[data-pr-group='open'] [data-pr-row]");
      if (open1) {
        const n = open1.getAttribute("data-pr-row");
        (open1 as HTMLElement).click();
        await until(() => q(`[data-pr-view='${n}'] [data-pr-desc]`), 30000, 300);
        const desc = q("[data-pr-desc]");
        cr.view = { n, descChars: desc?.textContent?.length ?? 0, descHeight: desc?.clientHeight, checks: q("[data-pr-head-checks]")?.getAttribute("data-pr-head-checks") };
        check(r, `${title}: #${n} description shows in full height`, (desc?.textContent?.length ?? 0) > 20 && (desc?.clientHeight ?? 0) > 250, cr.view);
        click("[data-pr-tab='conversation']");
        await c.sleep(4000);
        cr.view.conversation = { items: document.querySelectorAll("[data-pr-comment], [data-pr-thread]").length, threads: document.querySelectorAll("[data-pr-thread]").length, kinds: [...document.querySelectorAll("[data-pr-kind]")].map((e) => e.getAttribute("data-pr-kind")).join(",") };
        click("[data-pr-tab='files']");
        await until(() => document.querySelectorAll("[data-pr-file]").length, 30000, 300);
        const f1 = q("[data-pr-file]")?.getAttribute("data-pr-file");
        await until(() => q("[data-pr-diff] table.code"), 10000);
        cr.view.files = { count: document.querySelectorAll("[data-pr-file]").length, first: f1, diffRows: document.querySelectorAll("[data-pr-diff] tr").length };
        check(r, `${title}: #${n} files and a diff`, cr.view.files.count > 0 && cr.view.files.diffRows > 0, cr.view.files);
        prs.view = null;
        await tick();
      }
      c.side("changes");
      await until(() => q("[data-changes-root]") || q("[data-changes-none]"), 30000, 300);
      cr.changes = [...document.querySelectorAll("[data-changes-root]")].map((e) => `${e.getAttribute("data-changes-root")} @${e.querySelector("[data-changes-branch]")?.getAttribute("data-changes-branch") ?? "?"}: ${e.querySelectorAll("[data-changes-file]").length} files`);
      check(r, `${title}: Changes shows the repository's worktree`, cr.changes.length > 0 && cr.changes.every((x: string) => x.includes(base)), cr.changes);
    } catch (e) {
      cr.error = `${e}`;
    } finally {
      c.side(null);
      if (sid) await rex.call(S, "session.destroy", { session_id: sid }).catch(() => {});
    }
  }
  const checks = Object.values(r.checks ?? {});
  r.summary = `${checks.filter(Boolean).length}/${checks.length} passed`;
}

/** pr-shot (scripts/run-prshot.ps1): the PRs list and the large view of a real PR (read
 * only, like pr-wsl), left on screen step by step in dark and light for a PrintWindow capture: each
 * step prints `{"name":"pr-shot-step","shot":…}` and waits while the script captures the window. */
export async function autotestPRShot(name: string, out: Out, c: Ctx) {
  const { getCurrentWindow, LogicalSize } = await import("@tauri-apps/api/window");
  const { setSetting } = await import("./settings.svelte");
  const only = name.split(":")[1] ?? "";
  const r: Out = { shots: [] };
  out.prshot = r;
  await getCurrentWindow().setSize(new LogicalSize(1500, 940));
  const shot = async (s: string) => {
    if (only && !s.includes(only)) return;
    await c.sleep(900);
    await invoke("rex_autotest_report", { report: { name: "pr-shot-step", shot: s } });
    r.shots.push(s);
    await c.sleep(2600);
  };
  const dir: string = (window as any).__rexPrDir ?? "/home/you/projects/app";
  const title: string = (window as any).__rexPrTitle ?? "app PR #12";
  const want: string = (window as any).__rexPrNumber ?? "12";
  let sid = "";
  try {
    await c.newSession(S, "rex4w-test-prshot");
    sid = c.current()!.session_id;
    const b = (await until(() => c.activeWindow()?.focused_block_id))!;
    await c.sleep(1500);
    const sh = String.raw`printf '\033]7;file://test%s\033\' ` + "`$PWD; " + String.raw`printf '\033]0;\342\234\263 ` + title + String.raw`\007'; printf '\033]7501;state=done:app=claude-code\033\'; sleep 900`;
    await rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: b, args: { data: `wsl.exe -d Debian --cd ${dir} -e bash -c "${sh}"\r` } });
    c.side("prs");
    await until(() => rows().split(",").includes(want), 60000, 500);
    await until(() => !q("[data-pr-group='pending']"), 40000, 300);
    for (const theme of ["dark", "light"] as const) {
      setSetting("appearance.theme", theme);
      await c.sleep(600);
      await shot(`${theme}-list`);
      const row = q("[data-pr-group='open'] [data-pr-row]") as HTMLElement | null;
      if (!row) continue;
      const n = row.getAttribute("data-pr-row");
      row.click();
      await until(() => q(`[data-pr-view='${n}'] [data-pr-desc]`), 30000, 300);
      await shot(`${theme}-overview`);
      click("[data-pr-tab='conversation']");
      await c.sleep(4000);
      await shot(`${theme}-conversation`);
      click("[data-pr-tab='files']");
      await until(() => q("[data-pr-diff] table.code"), 30000, 300);
      await shot(`${theme}-files`);
      prs.view = null;
      await tick();
    }
  } catch (e) {
    r.error = `${e}`;
  } finally {
    c.side(null);
    if (sid) await rex.call(S, "session.destroy", { session_id: sid }).catch(() => {});
  }
}
