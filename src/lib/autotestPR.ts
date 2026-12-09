// Self-test pr-all (scripts/run-pr.ps1): a tab's pull requests in the right
// panel's PRs tab, from a stand-in gh (REX4W_GH: prints what gh would, keeps
// what was done in a state file; nothing reaches GitHub) in temp repositories
// under %TEMP%\rex4w-test-pr, and the ones a stand-in Claude Code session
// linked (REX4W_CLAUDE_DIR, matched by the title it sets). Then one PR's
// detail: checks, files and diffs, and each action only after its confirm
// (comment, approve, re-run failed, check out in the pane, merge). Nothing
// when there is no PR, and why. Then the key bar. Only a session it makes on
// the throwaway test server.
import { tick } from "svelte";
import { rex, type Win } from "./rex";
import { restore } from "./restore.svelte";
import { prs } from "./pr.svelte";
import { procs } from "./procinfo.svelte";
import { settings } from "./settings.svelte";
import { autofix } from "./autofix.svelte";
import { status } from "./status.svelte";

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
    await write(`node $env:TEMP\\rex4w-test-pr\\claude-code\\cli.js "Something else"\r`);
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
    const sent = await until(async () => /201~\\r"|GOT "\\r"/.test(await screen(sid, b)), 8000);
    check(r, "claude: paste and send presses Enter", !!sent, (await screen(sid, b)).slice(-300));
    // AutoFix: off until turned on; asks first; each finding once; auto-send only into an idle Claude.
    const U42 = "https://github.com/example/repo/pull/42";
    autofix.stop();
    autofix.reset();
    autofix.every = 1500;
    autofix.gap = 0;
    check(r, "autofix: off at first", q("[data-autofix]")?.getAttribute("data-autofix") === "off" && !autofix.isOn(U42));
    click("[data-autofix-toggle]");
    await tick();
    const found = await until(() => q("[data-autofix-pending]"), 15000);
    check(r, "autofix: a failed check is found, waiting to be sent (ask first)", !!found && /CI failure: CI \/ test/.test(found.textContent ?? ""), { text: found?.textContent, log: autofix.get(U42)?.log });
    check(r, "autofix: existing comments count as seen", !/comment by|review by|review comment/.test(found?.textContent ?? ""), found?.textContent);
    check(r, "autofix: ask first pastes nothing", !/AutoFix for PR/.test(await screen(sid, b)));
    check(r, "autofix: shown on the list row", q("[data-pr-row='42'] [data-pr-autofix]")?.getAttribute("data-pr-autofix") === "pending");
    click("[data-autofix-send]");
    const afText = await until(() => q<HTMLTextAreaElement>("[data-pr-send-text]"), 4000);
    check(r, "autofix: the message has the failed job and its log", !!afText && /Check failed: CI \/ test/.test(afText.value) && /assertion failed: logged_in/.test(afText.value) && /Don't merge/.test(afText.value), afText?.value);
    click("[data-pr-send-submit]");
    const afSent = await until(async () => /GOT .*AutoFix for PR #42/.test(await screen(sid, b)), 8000);
    check(r, "autofix: sent to the Claude pane", !!afSent, (await screen(sid, b)).slice(-400));
    await until(() => !q("[data-autofix-pending]"), 4000);
    await c.sleep(4000);
    check(r, "autofix: the same failure isn't found again", !q("[data-autofix-pending]") && (autofix.get(U42)?.log.filter((l) => /^Found/.test(l.text)).length ?? 0) === 1, autofix.get(U42)?.log);
    // Auto-send: a new comment goes straight to Claude (idle), pasted and sent.
    const modeSel = q<HTMLSelectElement>("[data-autofix-mode]")!;
    modeSel.value = "auto";
    modeSel.dispatchEvent(new Event("change", { bubbles: true }));
    await tick();
    click("[data-pr-tab='conversation']");
    await until(() => q("[data-pr-text]"), 4000);
    const ta0 = q<HTMLTextAreaElement>("[data-pr-text]")!;
    ta0.value = "Please rename the flag";
    ta0.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    // While Claude Code is working, it waits.
    const realGet = status.get.bind(status);
    status.get = ((s: string, se: string, bl: string) => (bl === b ? { state: "working", since: Date.now() } : realGet(s, se, bl))) as typeof status.get;
    click("[data-pr-action='comment']");
    await until(() => q("[data-pr-ask='comment']"), 4000);
    click("[data-confirm-ok]");
    const waiting = await until(() => q("[data-autofix-pending]"), 10000);
    await c.sleep(3500);
    check(r, "autofix: auto-send waits while Claude is working", !!waiting && !/Please rename the flag/.test(await screen(sid, b)), { log: autofix.get(U42)?.log });
    status.get = realGet;
    const auto =await until(async () => /Please rename the flag/.test(await screen(sid, b)) && /Sent comment by me/.test(autofix.get(U42)?.log.map((l) => l.text).join("|") ?? ""), 15000);
    check(r, "autofix: auto-send pastes a new comment into idle Claude and presses Enter", !!auto, { log: autofix.get(U42)?.log, screen: (await screen(sid, b)).slice(-300) });
    click("[data-autofix-logbtn]");
    await tick();
    check(r, "autofix: a log of what it did", /Sent comment by me/.test(q("[data-autofix-log]")?.textContent ?? "") && /Sent CI failure/.test(q("[data-autofix-log]")?.textContent ?? ""), q("[data-autofix-log]")?.textContent);
    // Back to asking first for the rest (the pane becomes a shell later; it must not get anything).
    autofix.setMode(U42, "ask");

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
      const links = dir ? prs.links[`${S}|${dir}`] : undefined;
      return {
        block: b.slice(-6),
        fg: i?.fg?.name,
        pwd: i?.pwd?.path,
        title: i?.title,
        status: status.get(S, t.session, b),
        isClaude: (prs as any).isClaude(S, t.session, b),
        dir,
        work: prs.workDir(S, t.session, b),
        claudeSessions: links ? links.list.map((l) => `${l.title} (${l.prs.length})`) : "not loaded",
        matched: dir ? (prs as any).claudeSession(S, t.session, b, dir)?.title ?? null : null,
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
  const { invoke } = await import("@tauri-apps/api/core");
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
