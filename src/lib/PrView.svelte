<script lang="ts">
  // One pull request, large over the tab's panes (Esc or ✕ goes back to them).
  // Read and acted on with gh where its repository is (git.rs: rex_pr_detail,
  // rex_pr_diff, rex_pr_threads, rex_pr_check_log, rex_pr_act, rex_pr_review).
  //  - Header: title, state, branch → base, author, checks, review decision, actions.
  //  - Overview: the description (Markdown, full height) and the checks; a failed
  //    check's log can be read here and sent to the agent.
  //  - Conversation: comments, reviews (with their verdict) and inline review
  //    threads (file:line, the code they are on; resolved ones folded), in order.
  //  - Files: each file with +/−, a Viewed tick, its diff; a click on a line
  //    number (or a drag over several) starts a comment there, "Comment on file"
  //    one on the whole file. Comments wait in the review tray until submitted as
  //    one review (Comment, Approve, Request changes) or sent to the agent.
  // Send to Claude (or Codex) pastes a message (each comment with file:line and the code)
  // into the Claude Code or Codex pane of this tab; it presses Enter only with
  // "Paste and send". Everything that changes GitHub or types into a pane asks
  // first, in a dialog naming what it will do; nothing runs on its own.
  import { invoke } from "@tauri-apps/api/core";
  import { untrack } from "svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Segmented from "$lib/ui/Segmented.svelte";
  import DiffTable, { type LineRef } from "$lib/g/DiffTable.svelte";
  import { parseDiff, stats, langOf, type FileDiff } from "$lib/g/git";
  import { diffPrefs } from "$lib/g/DiffView.svelte";
  import { renderMarkdown } from "$lib/g/files";
  import { rex } from "$lib/rex";
  import { prs, type PrTarget } from "./pr.svelte";
  import { autofix, messageOf, NO_PANE, WHICH_PANE } from "./autofix.svelte";
  import { pasteAndEnter, putInBox } from "./agentSend";
  import Icon from "$lib/ui/Icon.svelte";
  import Menu, { type MenuItem } from "$lib/ui/Menu.svelte";
  import { clip } from "./clip";
  import { ago, fullTime, hue, initial, isBot, took, blocks as statBlocks } from "./prui";

  let { target, blockLabel, onclose }: { target: PrTarget; blockLabel: (b: string) => string; onclose: () => void } = $props();
  const server = $derived(target.server);
  const dir = $derived(target.dir);
  const url = $derived(target.url);

  type Check = { __typename?: string; name?: string; context?: string; workflowName?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string; startedAt?: string; completedAt?: string };
  type Note = { author?: { login?: string }; body?: string; createdAt?: string; submittedAt?: string; state?: string };
  type Detail = {
    error?: string;
    number?: number;
    title?: string;
    body?: string;
    author?: { login?: string };
    url?: string;
    state?: string;
    isDraft?: boolean;
    reviewDecision?: string;
    headRefName?: string;
    baseRefName?: string;
    statusCheckRollup?: Check[];
    files?: { path: string; additions?: number; deletions?: number }[];
    comments?: Note[];
    reviews?: Note[];
    additions?: number;
    deletions?: number;
    createdAt?: string;
    updatedAt?: string;
    mergeable?: string;
    mergeStateStatus?: string;
    changedFiles?: number;
  };
  type TComment = { author?: string; body?: string; createdAt?: string; diffHunk?: string; url?: string };
  type Thread = { path: string; line?: number | null; startLine?: number | null; side?: string; resolved: boolean; outdated: boolean; comments: TComment[] };
  type Draft = { id: number; path: string; side: "LEFT" | "RIGHT"; line?: number; start?: number; body: string; code: string };

  let d = $state<Detail | null>(null);
  let threads = $state<Thread[]>([]);
  let threadsErr = $state("");
  let loading = $state(false);
  let diffs = $state<FileDiff[] | null>(null);
  let diffErr = $state("");
  let diffCut = $state(false);
  let tab = $state<"overview" | "conversation" | "files">("overview");
  let file = $state(0);
  let text = $state("");
  let note = $state<{ ok: boolean; text: string } | null>(null);
  let busy = $state(false);

  async function load() {
    loading = true;
    try {
      d = await invoke<Detail>("rex_pr_detail", { server, path: dir, url });
    } catch (e) {
      d = { error: `${e}` };
    } finally {
      loading = false;
    }
    const t = await invoke<Thread[] | { error: string }>("rex_pr_threads", { server, path: dir, url }).catch((e) => ({ error: `${e}` }));
    if (Array.isArray(t)) ((threads = t), (threadsErr = ""));
    else threadsErr = t.error;
  }
  async function loadDiff() {
    diffErr = "";
    const r = await invoke<{ text?: string; truncated?: boolean; error?: string }>("rex_pr_diff", { server, path: dir, url }).catch((e) => ({ error: `${e}` }) as { error: string; text?: string; truncated?: boolean });
    if (r.error) return (diffErr = r.error);
    diffs = parseDiff(r.text ?? "");
    diffCut = !!r.truncated;
  }
  $effect(() => {
    const u = url;
    if (u)
      untrack(() => {
        d = null;
        diffs = null;
        diffErr = "";
        threads = [];
        note = null;
        text = "";
        file = 0;
        drafts = loadDrafts();
        viewed = loadViewed();
        pick = null;
        load();
        loadDiff();
      });
  });
  function refresh() {
    diffs = null;
    load();
    loadDiff();
  }

  // ---------------------------------------------------------------- checks
  const checks = $derived(d?.statusCheckRollup ?? []);
  const verdict = (c: Check) => (c.conclusion || c.state || c.status || "").toUpperCase();
  const failed = (c: Check) => ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(verdict(c));
  const passed = (c: Check) => ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(verdict(c));
  const runOf = (c: Check) => Number(/\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? c.targetUrl ?? "")?.[1] ?? 0);
  const failedRuns = $derived([...new Set(checks.filter(failed).map(runOf).filter(Boolean))]);
  const counts = $derived({ ok: checks.filter(passed).length, bad: checks.filter(failed).length, wait: checks.filter((c) => !passed(c) && !failed(c)).length });
  const checkName = (c: Check) => `${c.workflowName ? `${c.workflowName} / ` : ""}${c.name ?? c.context ?? "check"}`;

  let log = $state<{ name: string; text: string; error?: string; cut?: boolean } | null>(null);
  let logOpen = $state(false);
  async function showLog(c: Check) {
    log = { name: checkName(c), text: "" };
    logOpen = true;
    const r = await invoke<{ text?: string; cut?: boolean; error?: string }>("rex_pr_check_log", { server, path: dir, url, run: runOf(c) }).catch((e) => ({ error: `${e}` }) as { error: string; text?: string; cut?: boolean });
    log = { name: checkName(c), text: r.text ?? "", error: r.error, cut: r.cut };
  }

  // ---------------------------------------------------------------- conversation
  type Item = { kind: "comment" | "review" | "thread"; at: string; who: string; state?: string; body?: string; thread?: Thread };
  const timeline = $derived(
    [
      ...(d?.comments ?? []).map((c): Item => ({ kind: "comment", at: c.createdAt ?? "", who: c.author?.login ?? "?", body: c.body })),
      // A review with neither text nor verdict is only the frame of its inline comments (shown as threads).
      ...(d?.reviews ?? []).filter((r) => r.body?.trim() || (r.state && r.state !== "COMMENTED")).map((r): Item => ({ kind: "review", at: r.submittedAt ?? "", who: r.author?.login ?? "?", state: r.state, body: r.body })),
      ...threads.filter((t) => t.comments.length).map((t): Item => ({ kind: "thread", at: t.comments[0].createdAt ?? "", who: t.comments[0].author ?? "?", thread: t })),
    ].sort((a, b) => a.at.localeCompare(b.at)),
  );
  const reviewWord: Record<string, string> = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed", DISMISSED: "review dismissed" };
  const when = (s?: string) => (s ? new Date(s).toLocaleString() : "");
  const nodeIcon = (t: Item) => (t.kind === "thread" ? "code" : t.kind === "comment" ? "comment" : t.state === "APPROVED" ? "check" : t.state === "CHANGES_REQUESTED" ? "dismiss" : "eye");
  const md = (s?: string) => renderMarkdown(s ?? "");
  /** The last lines of a thread's hunk: the code it is on. */
  const hunkTail = (h?: string) => (h ?? "").split("\n").filter((l) => !l.startsWith("@@")).slice(-4);
  const where = (t: { path: string; line?: number | null; startLine?: number | null }) => `${t.path}${t.line ? `:${t.startLine && t.startLine !== t.line ? `${t.startLine}-` : ""}${t.line}` : ""}`;

  // ---------------------------------------------------------------- files, viewed, drafts
  const current = $derived(diffs?.[file] ?? null);
  const curPath = $derived(current ? current.newPath || current.oldPath : "");
  const fileLang = $derived(current ? langOf(curPath) : null);
  const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  /** The files under their folders, in the diff's order. */
  const tree = $derived.by(() => {
    const out: { dir: string; files: { f: FileDiff; i: number; p: string }[] }[] = [];
    (diffs ?? []).forEach((f, i) => {
      const p = f.newPath || f.oldPath;
      const d = dirOf(p);
      if (out.at(-1)?.dir !== d) out.push({ dir: d, files: [] });
      out.at(-1)!.files.push({ f, i, p });
    });
    return out;
  });
  let shutDirs = $state<Record<string, boolean>>({});
  const fileKind = (f: FileDiff): "A" | "D" | "R" | "M" => (f.oldPath === "/dev/null" ? "A" : f.newPath === "/dev/null" ? "D" : f.oldPath && f.newPath && f.oldPath !== f.newPath ? "R" : "M");
  const seenCount = $derived((diffs ?? []).filter((f) => viewed[f.newPath || f.oldPath]).length);
  function stepFile(n: number) {
    if (diffs?.length) ((file = (file + n + diffs.length) % diffs.length), (pick = null));
  }

  const vkey = () => `rex4w.prViewed.${url}`;
  let viewed = $state<Record<string, boolean>>({});
  const loadViewed = () => {
    try {
      return JSON.parse(localStorage.getItem(vkey()) ?? "{}");
    } catch {
      return {};
    }
  };
  function setViewed(p: string, on: boolean) {
    viewed[p] = on;
    localStorage.setItem(vkey(), JSON.stringify(viewed));
  }

  // Drafts outlive closing the view (until submitted, sent or discarded), per PR.
  const dkey = () => `rex4w.prDrafts.${url}`;
  let drafts = $state<Draft[]>([]);
  const loadDrafts = (): Draft[] => {
    try {
      return JSON.parse(localStorage.getItem(dkey()) ?? "[]");
    } catch {
      return [];
    }
  };
  const saveDrafts = () => localStorage.setItem(dkey(), JSON.stringify(drafts));
  let pick = $state<{ path: string; side: "LEFT" | "RIGHT"; from: number; to: number } | null>(null);
  let pickText = $state("");
  let fileNoteOpen = $state(false);

  /** The code of lines from..to on one side of a file's diff. */
  function codeOf(path: string, side: "LEFT" | "RIGHT", from: number, to: number): string {
    const f = diffs?.find((x) => (x.newPath || x.oldPath) === path);
    if (!f) return "";
    const out: string[] = [];
    for (const h of f.hunks)
      for (const l of h.lines) {
        const n = side === "LEFT" ? (l.kind !== "add" ? l.old : undefined) : l.kind !== "del" ? l.new : undefined;
        if (n != null && n >= from && n <= to) out.push(`${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.text}`);
      }
    return out.join("\n");
  }
  function onpick(a: LineRef, b: LineRef) {
    pick = { path: curPath, side: a.side, from: a.line, to: b.line };
    pickText = "";
  }
  function addDraft() {
    const body = pickText.trim();
    if (!pick || !body) return;
    drafts.push({ id: Date.now(), path: pick.path, side: pick.side, line: pick.to, start: pick.from < pick.to ? pick.from : undefined, body, code: codeOf(pick.path, pick.side, pick.from, pick.to) });
    saveDrafts();
    pick = null;
    pickText = "";
  }
  function addFileDraft() {
    const body = pickText.trim();
    if (!body || !curPath) return;
    drafts.push({ id: Date.now(), path: curPath, side: "RIGHT", body, code: "" });
    saveDrafts();
    pickText = "";
    fileNoteOpen = false;
  }
  function dropDraft(id: number) {
    drafts = drafts.filter((x) => x.id !== id);
    saveDrafts();
  }
  const threadsAt = (path: string, r: LineRef) => threads.filter((t) => t.path === path && !t.outdated && t.line === r.line && (t.side ?? "RIGHT") === r.side);
  const draftsAt = (path: string, r: LineRef) => drafts.filter((x) => x.path === path && x.line === r.line && x.side === r.side);
  const hasNote = (r: LineRef) => (!!pick && pick.path === curPath && pick.side === r.side && pick.to === r.line) || threadsAt(curPath, r).length > 0 || draftsAt(curPath, r).length > 0;
  const threadCount = (p: string) => threads.filter((t) => t.path === p).length;
  const draftCount = (p: string) => drafts.filter((x) => x.path === p).length;

  // ---------------------------------------------------------------- actions on GitHub
  type Act = "comment" | "approve" | "request_changes" | "merge" | "rerun" | "checkout" | "review_COMMENT" | "review_APPROVE" | "review_REQUEST_CHANGES";
  type Ask = { action: Act; title: string; text: string; go: string };
  let ask = $state<Ask | null>(null);
  let askOpen = $state(false);
  let method = $state<"squash" | "merge" | "rebase">("squash");
  let reviewBody = $state("");
  const open_ = $derived(d?.state === "OPEN");
  const methodLabel = { squash: "Squash and merge", merge: "Create a merge commit", rebase: "Rebase and merge" } as const;
  let mergeMenu = $state(false);
  let moreMenu = $state(false);
  function copyText(s: string, what: string) {
    if ((window as any).__rexAutotest && !(window as any).__rexRealClipboard) (window as any).__rexClipboard = s;
    else clip.write(s);
    note = { ok: true, text: `Copied ${what}.` };
  }
  const moreItems = (): MenuItem[] => [
    { label: "Open in browser", icon: "open", run: () => link(d?.url ?? url) },
    { label: "Refresh", icon: "refresh", run: refresh },
    "sep",
    { label: "Copy link", icon: "copy", run: () => copyText(d?.url ?? url, "the link") },
    { label: `Copy #${d?.number ?? ""}`, run: () => copyText(`#${d?.number ?? ""}`, `#${d?.number ?? ""}`) },
    ...(d?.headRefName ? [{ label: "Copy branch name", run: () => copyText(d!.headRefName!, "the branch name") }] : []),
    ...(d?.title ? [{ label: "Copy title", run: () => copyText(d!.title!, "the title") }] : []),
    ...(open_ ? ["sep" as const, { label: "Check out the branch…", icon: "download" as const, run: () => confirm("checkout") }] : []),
  ];
  const mergeWhy: Record<string, string> = {
    CLEAN: "Ready to merge",
    HAS_HOOKS: "Ready to merge",
    UNSTABLE: "Mergeable, some checks are not passing",
    BLOCKED: "Blocked: needs a review or required checks",
    BEHIND: "Behind its base branch",
    DIRTY: "Has conflicts with its base branch",
    DRAFT: "Draft: not ready to merge",
    UNKNOWN: "Mergeability not known yet",
  };
  const mergeTone = (s?: string) => (s === "CLEAN" || s === "HAS_HOOKS" ? "ok" : s === "DIRTY" ? "bad" : s === "UNSTABLE" || s === "BEHIND" || s === "BLOCKED" ? "wait" : "muted");

  function confirm(action: Act) {
    const n = `#${d?.number ?? ""}`;
    const quote = (s: string) => (s.trim() ? `\n\n“${s.trim().length > 300 ? s.trim().slice(0, 300) + "…" : s.trim()}”` : "");
    const k = drafts.length ? ` with ${drafts.length} comment${drafts.length > 1 ? "s" : ""} on the code` : "";
    const asks: Record<Act, Omit<Ask, "action">> = {
      comment: { title: "Post a comment?", text: `Post this comment on ${n} as you, on GitHub:${quote(text)}`, go: "Post comment" },
      approve: { title: "Approve?", text: `Approve ${n} as you, on GitHub.${quote(text)}`, go: "Approve" },
      request_changes: { title: "Request changes?", text: `Request changes on ${n} as you, on GitHub:${quote(text)}`, go: "Request changes" },
      merge: { title: `Merge ${n}?`, text: `Merge ${n} (${d?.headRefName ?? "?"} → ${d?.baseRefName ?? "?"}) on GitHub. This can't be undone from here.`, go: "Merge" },
      rerun: { title: "Run failed checks again?", text: `Start the failed jobs of ${failedRuns.length} GitHub Actions run${failedRuns.length > 1 ? "s" : ""} again.`, go: "Run again" },
      checkout: { title: "Check out the branch?", text: `Type “gh pr checkout ${d?.number}” into ${blockLabel(target.block)}, which switches its folder to the PR's branch (${d?.headRefName ?? "?"}). Uncommitted changes there may stop it.`, go: "Type it in the pane" },
      review_COMMENT: { title: "Submit the review?", text: `Submit a review of ${n} as you, on GitHub${k}.${quote(reviewBody)}`, go: "Submit review" },
      review_APPROVE: { title: "Approve?", text: `Approve ${n} as you, on GitHub${k}.${quote(reviewBody)}`, go: "Approve" },
      review_REQUEST_CHANGES: { title: "Request changes?", text: `Request changes on ${n} as you, on GitHub${k}.${quote(reviewBody)}`, go: "Request changes" },
    };
    ask = { action, ...asks[action] };
    askOpen = true;
  }

  async function go() {
    const a = ask;
    askOpen = false;
    ask = null;
    if (!a || !d?.number) return;
    busy = true;
    note = null;
    try {
      if (a.action === "checkout") {
        await rex.call(server, "com.superlogical.terminal.write", { session_id: target.session, block_id: target.block, args: { data: `gh pr checkout ${d.number}\r` } });
        note = { ok: true, text: `Typed “gh pr checkout ${d.number}” in ${blockLabel(target.block)}.` };
        return;
      }
      if (a.action.startsWith("review_")) {
        const r = await invoke<{ ok: boolean; error?: string }>("rex_pr_review", {
          server,
          path: dir,
          url,
          event: a.action.slice(7),
          body: reviewBody,
          comments: drafts.map((x) => ({ path: x.path, line: x.line, start_line: x.start, side: x.side, body: x.body })),
        });
        note = r.ok ? { ok: true, text: "Review submitted." } : { ok: false, text: r.error ?? "gh failed" };
        if (r.ok) {
          drafts = [];
          saveDrafts();
          reviewBody = "";
          prs.forget(server);
          await load();
        }
        return;
      }
      const r = await invoke<{ ok: boolean; out?: string; error?: string }>("rex_pr_act", { server, path: dir, url, action: a.action, body: text, method, runs: failedRuns });
      note = r.ok ? { ok: true, text: r.out?.trim() || "Done." } : { ok: false, text: r.error ?? "gh failed" };
      if (r.ok) {
        if (a.action !== "merge" && a.action !== "rerun") text = "";
        prs.forget(server);
        await load();
      }
    } catch (e) {
      note = { ok: false, text: `${e}` };
    } finally {
      busy = false;
    }
  }

  // ---------------------------------------------------------------- send to Claude or Codex
  let send = $state<{ text: string; what: string; clear?: boolean; autofix?: boolean } | null>(null);
  /** The tab's panes with a coding agent (Claude Code or Codex) to send to. */
  const agentPanes = $derived(target.blocks.filter((b) => prs.agentOf(server, target.session, b)));
  const agentName = (b: string) => prs.agentOf(server, target.session, b)?.short ?? "the agent";
  /** What the Send buttons say: its name when the tab has one kind, else "agent". */
  const sendName = $derived.by(() => {
    const names = new Set(agentPanes.map(agentName));
    return names.size > 1 ? "an agent" : ([...names][0] ?? "Claude");
  });

  // ---------------------------------------------------------------- AutoFix
  const watch = $derived(autofix.watches[url]);
  const afOn = $derived(!!watch && !watch.off);
  let afLogOpen = $state(false);
  /** Why AutoFix can't be turned on now, said where the switch is (it used to just not react). */
  let afWhy = $state("");
  /** The agents' panes to pick from when it isn't clear which one works on this PR. */
  let afPick = $state<string[]>([]);
  // Also what AutoFix noted by itself, quietly (no notices): the panes to pick from, why it paused.
  const afPicks = $derived(afPick.length ? afPick : (autofix.asks[url] ?? []));
  const afWhyNow = $derived(afWhy || (watch?.paused ? `Paused: ${watch.paused}. What it found wasn't sent; turn it on again to go on.` : afPicks.length ? WHICH_PANE : ""));
  let afBusy = false;
  async function toggleAutofix(e?: Event) {
    const box = e?.currentTarget instanceof HTMLInputElement ? e.currentTarget : null;
    if (afBusy) return void (box && (box.checked = afOn));
    afWhy = "";
    afPick = [];
    if (afOn) return autofix.disable(url);
    if (box) box.checked = false;
    afBusy = true;
    try {
      await turnOn();
    } finally {
      afBusy = false;
    }
  }
  async function turnOn() {
    const why = !d ? "The PR is still loading: try again in a moment." : !open_ ? `The PR is ${(d.state ?? "").toLowerCase() || "not open"}: AutoFix is for open PRs.` : "";
    if (why) return void (afWhy = why);
    const c = await autofix.choose(server, target.session, url, target.blocks);
    if ("none" in c) return void (afWhy = NO_PANE);
    if ("ask" in c) {
      afPick = c.ask;
      afWhy = c.ask.length ? WHICH_PANE : "";
      return;
    }
    autofix.enable({ url, number: d?.number, server, session: target.session, block: c.block, dir, picked: c.picked, conv: c.conv });
  }
  function pickAutofix(b: string) {
    afPick = [];
    afWhy = "";
    autofix.enable({ url, number: d?.number, server, session: target.session, block: b, dir, picked: true });
  }
  let sendOpen = $state(false);
  let sendTo = $state("");
  const fence = (code: string, path: string) => {
    const lang = (langOf(path) ?? "").replace(/[^a-z0-9+#-]/gi, "");
    return "```" + lang + "\n" + code + "\n```";
  };
  function head() {
    return `PR #${d?.number} “${d?.title ?? ""}” (${d?.headRefName ?? "?"} → ${d?.baseRefName ?? "?"}): ${d?.url ?? url}`;
  }
  function draftsMessage(): string {
    const parts = [`Review comments on ${head()}`, "Please address each one:"];
    if (reviewBody.trim()) parts.push(reviewBody.trim());
    drafts.forEach((x, i) => {
      const loc = x.line ? `${x.path}:${x.start ? `${x.start}-` : ""}${x.line}${x.side === "LEFT" ? " (old side)" : ""}` : `${x.path} (whole file)`;
      parts.push(`${i + 1}. ${loc}` + (x.code ? `\n${fence(x.code, x.path)}` : "") + `\n${x.body}`);
    });
    return parts.join("\n\n");
  }
  function threadMessage(t: Thread): string {
    const code = hunkTail(t.comments[0]?.diffHunk).join("\n");
    const talk = t.comments.map((c) => `${c.author ?? "?"}: ${c.body ?? ""}`).join("\n\n");
    return `A review thread on ${head()}\n\n${where(t)}${code ? `\n${fence(code, t.path)}` : ""}\n\n${talk}\n\nPlease address it.`;
  }
  function noteMessage(who: string | undefined, body: string): string {
    return `${who ?? "?"} wrote on ${head()}:\n\n${body.trim()}\n\nPlease address it.`;
  }
  function logMessage(): string {
    return `A check failed on ${head()}: ${log?.name}\n\nThe end of its log:\n\`\`\`\n${log?.text ?? ""}\n\`\`\`\n\nPlease find the cause and fix it.`;
  }
  function openSend(text: string, what: string, clear = false, af = false) {
    send = { text, what, clear, autofix: af };
    sendTo = af && watch && agentPanes.includes(watch.block) ? watch.block : agentPanes.includes(sendTo) ? sendTo : (agentPanes[0] ?? "");
    sendOpen = true;
  }
  async function doSend(submit: boolean) {
    const s = send;
    if (!s || !sendTo) return;
    sendOpen = false;
    if (s.autofix) {
      await autofix.setBlock(url, sendTo);
      const ok = await autofix.send(url, submit, s.text);
      note = ok ? { ok: true, text: `${submit ? "Sent" : "Pasted"} the AutoFix findings ${submit ? "to" : "into"} ${blockLabel(sendTo)}.` } : { ok: false, text: watch?.draft ? `Not sent: there is an unsent draft in ${agentName(sendTo)}'s input box.` : `Not sent: ${watch?.paused ?? watch?.hold ?? "see the AutoFix log"}.` };
      send = null;
      return;
    }
    try {
      const pane = { server, session: target.session, block: sendTo };
      const r = submit ? await pasteAndEnter(pane, s.text, { turn: true }) : void (await putInBox(pane, s.text));
      if (r && r !== "sent") {
        note = { ok: false, text: r === "busy" ? `Not sent: there is an unsent draft in ${agentName(sendTo)}'s input box, or the box isn't on its screen now.` : r === "left" ? `Not sent: it is in the input box of ${blockLabel(sendTo)}, but Enter didn't take. Press Enter there.` : `Not sent: it didn't show up in the input box of ${blockLabel(sendTo)}.` };
        send = null;
        return;
      }
      note = { ok: true, text: `${submit ? "Sent" : "Pasted"} ${s.what} ${submit ? "to" : "into"} ${blockLabel(sendTo)}${submit ? "" : " (not sent: press Enter there)"}.` };
      if (s.clear) {
        drafts = [];
        saveDrafts();
      }
    } catch (e) {
      note = { ok: false, text: `${e}` };
    }
    send = null;
  }

  function link(u: string | undefined) {
    if (u && /^https:\/\//.test(u)) invoke("rex_open_url", { url: u }).catch(() => {});
  }

  function onkey(e: KeyboardEvent) {
    if (askOpen || sendOpen || logOpen || document.querySelector("dialog[open]") || (e.target as HTMLElement)?.closest?.("input, textarea, select, dialog")) return;
    if (e.key === "Escape") {
      if (pick) pick = null;
      else onclose();
      e.preventDefault();
    } else if (tab === "files" && e.key === "ArrowRight") (stepFile(1), e.preventDefault());
    else if (tab === "files" && e.key === "ArrowLeft") (stepFile(-1), e.preventDefault());
  }

  /** What the test sees. */
  export function snapshot() {
    return { number: d?.number, state: d?.state, tab, file: curPath, drafts: drafts.length, threads: threads.length, note };
  }
</script>

<svelte:window onkeydown={onkey} />

{#snippet avatar(login: string | undefined, size = 24)}
  <span class="av" class:bot={isBot(login)} style="--h:{hue(login ?? '?')};--s:{size}px" title={login}>{initial(login)}</span>
{/snippet}
{#snippet time(s: string | undefined)}
  <span class="when" title={fullTime(s)}>{ago(s, true)}</span>
{/snippet}
{#snippet checkMark(c: Check)}
  <span class="m">{#if failed(c)}<Icon name="dismiss" size={12} />{:else if verdict(c) === "SKIPPED"}<span class="skipm"></span>{:else if passed(c)}<Icon name="check" size={12} />{:else}<span class="spin"></span>{/if}</span>
{/snippet}

<div class="pv" data-pr-view={d?.number ?? ""} data-pr-state={d?.state ?? ""}>
  <header>
    <div class="top">
      {#if d && !d.error}
        {@const k = d.isDraft ? "draft" : (d.state ?? "").toLowerCase()}
        <span class="badge {k}"><Icon name={k === "merged" ? "pr-merged" : k === "closed" ? "pr-closed" : k === "draft" ? "pr-draft" : "pr-open"} size={14} />{k === "draft" ? "Draft" : k[0]?.toUpperCase() + k.slice(1)}</span>
      {:else if loading}
        <span class="sk sk-pill"></span>
      {/if}
      <h2>
        {#if d?.title}{d.title} <span class="num">#{d?.number ?? ""}</span>{:else if loading}<span class="sk sk-title"></span>{:else}Pull request{/if}
      </h2>
      <div class="tools">
        {#if d && !d.error}
          {#if failedRuns.length}<Button size="sm" icon="refresh" data-pr-action="rerun" disabled={busy} onclick={() => confirm("rerun")}>Re-run failed</Button>{/if}
          {#if open_}<Button size="sm" icon="download" data-pr-action="checkout" disabled={busy} onclick={() => confirm("checkout")}>Check out</Button>{/if}
          {#if open_}
            <span class="split">
              <Button size="sm" variant="accent" data-pr-action="merge" disabled={busy} title="Merge on GitHub (asks first)" onclick={() => confirm("merge")}>{methodLabel[method]}…</Button>
              <span class="mhost">
                <button class="caret" aria-label="How to merge" title="How to merge" disabled={busy} onclick={() => (mergeMenu = !mergeMenu)}><Icon name="chevron-down" size={12} /></button>
                <Menu
                  open={mergeMenu}
                  onclose={() => (mergeMenu = false)}
                  label="How to merge"
                  items={(["squash", "merge", "rebase"] as const).map((m) => ({ label: methodLabel[m], checked: method === m, run: () => (method = m) }))}
                />
              </span>
            </span>
          {/if}
        {/if}
        <span class="mhost">
          <button class="ib" aria-label="More" title="More" onclick={() => (moreMenu = !moreMenu)}><Icon name="more" /></button>
          <Menu open={moreMenu} onclose={() => (moreMenu = false)} label="Pull request" items={moreItems()} />
        </span>
        <span class="vsep"></span>
        <button class="ib" data-pr-close title="Back to the panes (Esc)" aria-label="Close" onclick={onclose}><Icon name="dismiss" /></button>
      </div>
    </div>
    {#if d && !d.error}
      <div class="meta">
        <span class="who">{@render avatar(d.author?.login, 18)}<b>{d.author?.login ?? "?"}</b> wants to merge</span>
        <button class="chip" title="Copy {d.headRefName}" onclick={() => d?.headRefName && copyText(d.headRefName, "the branch name")}><Icon name="branch" size={12} />{d.headRefName}<span class="cp"><Icon name="copy" size={11} /></span></button>
        <span class="arr">into</span>
        <button class="chip base" title="Copy {d.baseRefName}" onclick={() => d?.baseRefName && copyText(d.baseRefName, "the base branch name")}>{d.baseRefName}</button>
        <span class="dot">·</span>
        <span class="muted">opened {@render time(d.createdAt)}</span>
        <span class="grow"></span>
        {#if checks.length}
          <button class="cks" data-pr-head-checks="{counts.ok}/{counts.bad}/{counts.wait}" onclick={() => (tab = "overview")} title="{counts.ok} passed, {counts.bad} failed, {counts.wait} running">
            {#if counts.bad}<span class="bad"><Icon name="dismiss" size={12} />{counts.bad} failed</span>{:else if counts.wait}<span class="wait"><span class="spin"></span>{counts.wait} running</span>{:else}<span class="ok"><Icon name="check" size={12} />{counts.ok} passed</span>{/if}
          </button>
        {/if}
        {#if d.reviewDecision}<span class="rd {d.reviewDecision.toLowerCase()}">{d.reviewDecision.toLowerCase().replace(/_/g, " ")}</span>{/if}
        <span class="ds" title="{d.additions ?? 0} added, {d.deletions ?? 0} removed"><span class="a">+{d.additions ?? 0}</span><span class="dl">−{d.deletions ?? 0}</span><span class="blk">{#each statBlocks(d.additions ?? 0, d.deletions ?? 0) as b, i (i)}<i class={b}></i>{/each}</span></span>
      </div>
      {#if afLogOpen && watch}
        <ol class="aflog" data-autofix-log>
          {#each [...watch.log].reverse() as l, i (i)}<li><span class="when">{new Date(l.at).toLocaleTimeString()}</span> {l.text}</li>{/each}
        </ol>
      {/if}
      {#if watch?.pending}
        <div class="afp" data-autofix-pending={watch.pending.what.length}>
          <Icon name="warning" size={14} />
          <span>AutoFix found <b>{watch.pending.what.join("; ")}</b>{watch.draft || watch.hold || watch.paused ? "" : watch.mode === "auto" ? ` (goes to ${agentName(watch.block)} when its turn ends)` : ""}.{#if watch.draft} <span data-autofix-draft>Not sent: there is an unsent draft in {agentName(watch.block)}'s input box. It goes when the box is empty.</span>{:else if watch.hold && !watch.paused} <span data-autofix-hold>Not sent yet: {watch.hold}.</span>{/if}</span>
          <span class="grow"></span>
          <Button size="sm" variant="accent" data-autofix-send onclick={() => watch?.pending && openSend(messageOf(watch.pending), "the AutoFix findings", false, true)}>Send to {agentName(watch.block)}…</Button>
          <Button size="sm" data-autofix-dismiss onclick={() => autofix.dismiss(url)}>Dismiss</Button>
        </div>
      {/if}
      <div class="tabrow">
        <div class="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "overview"} data-pr-tab="overview" onclick={() => (tab = "overview")}><Icon name="info" size={14} />Overview</button>
        <button role="tab" aria-selected={tab === "conversation"} data-pr-tab="conversation" onclick={() => (tab = "conversation")}><Icon name="comment" size={14} />Conversation <span class="c">{timeline.length}</span></button>
        <button role="tab" aria-selected={tab === "files"} data-pr-tab="files" onclick={() => (tab = "files")}><Icon name="file" size={14} />Files changed <span class="c">{diffs?.length ?? d.files?.length ?? 0}</span></button>
        </div>
        <span class="grow"></span>
        <div class="af" class:on={afOn} data-autofix={afOn ? watch?.mode : "off"}>
        <label class="sw" title="AutoFix: watch this PR; failed checks, new review comments and conflicts go straight to the Claude Code or Codex that made it when no turn is running. Never pushes or comments.">
          <input type="checkbox" data-autofix-toggle checked={afOn} onchange={toggleAutofix} />
          <span class="track"><span class="thumb"></span></span>
          <b>AutoFix</b>
        </label>
        {#if afOn && watch}
          <span class="muted" data-autofix-to={watch.block} title="AutoFix sends only to the conversation in this pane; if another one is opened there, AutoFix pauses">→ {autofix.where(watch)}</span>
          <span class="muted">{watch.lastLook ? `looked ${new Date(watch.lastLook).toLocaleTimeString()}` : "looking…"}</span>
        {/if}
        {#if afWhyNow && !afOn}<span class="afwhy" data-autofix-why>{afWhyNow}</span>{/if}
        {#if afPicks.length && !afOn}
          {#each afPicks as b (b)}<button class="lnk" data-autofix-pick={b} onclick={() => pickAutofix(b)}>{autofix.where({ server, session: target.session, block: b })}</button>{/each}
        {/if}
        {#if watch?.log.length}<button class="lnk" data-autofix-logbtn onclick={() => (afLogOpen = !afLogOpen)}>Log ({watch.log.length})</button>{/if}
        </div>
      </div>
    {/if}
  </header>
  {#if note}<div class="note" class:bad={!note.ok} data-pr-note><Icon name={note.ok ? "success" : "error"} size={14} /><span>{note.text}</span><button class="nx" aria-label="Dismiss" onclick={() => (note = null)}><Icon name="dismiss" size={12} /></button></div>{/if}

  {#if loading && !d}
    <div class="skel">
      <div class="sk sk-line" style="width:40%"></div>
      <div class="sk sk-line" style="width:85%"></div>
      <div class="sk sk-line" style="width:70%"></div>
      <div class="sk sk-block"></div>
    </div>
  {:else if d?.error}
    <div class="msg err" data-pr-error>{d.error}</div>
  {:else if d}
    <div class="body">
      {#if tab === "overview"}
        <div class="ov">
          <article class="desc" data-pr-desc>
            <div class="paper">
              <div class="phead">{@render avatar(d.author?.login, 20)}<b>{d.author?.login ?? "?"}</b><span class="muted">opened this {@render time(d.createdAt)}</span></div>
              <div class="md">{#if d.body?.trim()}{@html md(d.body)}{:else}<p class="muted">No description.</p>{/if}</div>
            </div>
          </article>
          <aside>
            {#if open_ && d.mergeStateStatus}
              {@const tone = mergeTone(d.mergeStateStatus)}
              <section class="mb {tone}">
                <span class="mi"><Icon name={tone === "ok" ? "success" : tone === "bad" ? "error" : tone === "wait" ? "warning" : "info"} size={16} /></span>
                <div>
                  <b>{mergeWhy[d.mergeStateStatus] ?? d.mergeStateStatus.toLowerCase()}</b>
                  <div class="muted">{d.mergeable === "CONFLICTING" ? "Resolve the conflicts first." : d.reviewDecision === "REVIEW_REQUIRED" ? "A review is required by the repository." : counts.bad ? `${counts.bad} check${counts.bad > 1 ? "s" : ""} failed.` : "Merging asks first."}</div>
                </div>
              </section>
            {/if}
            <section>
              <h4>Checks <span class="c">{checks.length}</span>{#if checks.length}<span class="grow"></span><span class="sbar">{#each [...checks].sort((a, b) => (failed(b) ? 1 : 0) - (failed(a) ? 1 : 0)) as c, i (i)}<i class={failed(c) ? "bad" : verdict(c) === "SKIPPED" ? "skip" : passed(c) ? "ok" : "wait"}></i>{/each}</span>{/if}</h4>
              {#each [...checks].sort((a, b) => (failed(b) ? 2 : passed(b) ? 0 : 1) - (failed(a) ? 2 : passed(a) ? 0 : 1)) as c, i (i)}
                {@const v = verdict(c)}
                <div class="ck" class:bad={failed(c)} class:ok={passed(c)} class:skip={v === "SKIPPED"}>
                  <button class="ckn" data-pr-check={v} title={c.detailsUrl ?? c.targetUrl ?? ""} onclick={() => link(c.detailsUrl ?? c.targetUrl)}>
                    {@render checkMark(c)}
                    <span class="nm">{#if c.workflowName}<span class="wf">{`${c.workflowName} / `}</span>{/if}{c.name ?? c.context ?? "check"}</span>
                    <span class="v">{v === "SKIPPED" ? "skipped" : failed(c) ? v.toLowerCase().replace(/_/g, " ") : passed(c) ? took(c.startedAt, c.completedAt) || "passed" : "running"}</span>
                  </button>
                  {#if failed(c) && runOf(c)}<button class="lnk" data-pr-log={c.name ?? ""} onclick={() => showLog(c)}>Log</button>{/if}
                </div>
              {:else}
                <div class="muted pad">No checks.</div>
              {/each}
            </section>
            <section>
              <h4>Details</h4>
              <dl>
                <dt>Author</dt><dd>{@render avatar(d.author?.login, 16)} {d.author?.login ?? "?"}</dd>
                <dt>Review</dt><dd>{d.reviewDecision ? d.reviewDecision.toLowerCase().replace(/_/g, " ") : "none required"}</dd>
                <dt>Changes</dt><dd>{d.changedFiles ?? d.files?.length ?? 0} files <span class="a">+{d.additions ?? 0}</span> <span class="dl">−{d.deletions ?? 0}</span></dd>
                <dt>Opened</dt><dd title={fullTime(d.createdAt)}>{ago(d.createdAt, true)}</dd>
                <dt>Updated</dt><dd title={fullTime(d.updatedAt)}>{ago(d.updatedAt, true)}</dd>
              </dl>
            </section>
          </aside>
        </div>
      {:else if tab === "conversation"}
        <div class="conv">
          <div class="tl">
            {#each timeline as t, i (i)}
              <div class="ti">
                <span class="node {t.kind} {(t.state ?? '').toLowerCase()}"><Icon name={nodeIcon(t)} size={14} /></span>
                {#if t.kind === "thread" && t.thread}
                  {@const th = t.thread}
                  <details class="ev thread" open={!th.resolved} data-pr-thread={where(th)} data-pr-resolved={th.resolved}>
                    <summary>
                      <span class="tw"><Icon name="chevron-right" size={12} /></span>
                      {@render avatar(t.who, 20)}
                      <b>{t.who}</b><span class="muted">commented on</span>
                      <button class="loc" title="Show in Files changed" onclick={(e) => { e.preventDefault(); const k = diffs?.findIndex((f) => (f.newPath || f.oldPath) === th.path) ?? -1; if (k >= 0) { file = k; tab = "files"; } }}>{where(th)}</button>
                      {#if th.resolved}<span class="tag ok">Resolved</span>{/if}
                      {#if th.outdated}<span class="tag">Outdated</span>{/if}
                      <span class="grow"></span>
                      {@render time(t.at)}
                    </summary>
                    {#if hunkTail(th.comments[0]?.diffHunk).length}
                      <pre class="hunk">{#each hunkTail(th.comments[0]?.diffHunk) as l, k (k)}<span class="hl {l.startsWith('+') ? 'a' : l.startsWith('-') ? 'dl' : ''}">{l}</span>{/each}</pre>
                    {/if}
                    <div class="replies">
                      {#each th.comments as c, k (k)}
                        <div class="tc" data-pr-comment>
                          {@render avatar(c.author, 22)}
                          <div class="tcb">
                            <div class="wholine"><b>{c.author ?? "?"}</b>{@render time(c.createdAt)}</div>
                            <div class="md">{@html md(c.body)}</div>
                          </div>
                        </div>
                      {/each}
                    </div>
                    {#if agentPanes.length}<div class="acts foot"><Button size="sm" icon="agents" data-pr-thread-send onclick={() => openSend(threadMessage(th), `the thread on ${where(th)}`)}>Send to {sendName}</Button></div>{/if}
                  </details>
                {:else}
                  <div class="ev {t.kind} {(t.state ?? '').toLowerCase()}" data-pr-comment data-pr-kind={t.kind}>
                    <div class="eh">
                      {@render avatar(t.who, 20)}
                      <b>{t.who}</b>
                      {#if isBot(t.who)}<span class="tag">bot</span>{/if}
                      {#if t.kind === "review"}<span class="rv {(t.state ?? '').toLowerCase()}">{reviewWord[t.state ?? ""] ?? (t.state ?? "").toLowerCase()}</span>{:else}<span class="muted">commented</span>{/if}
                      <span class="grow"></span>
                      {@render time(t.at)}
                    </div>
                    {#if t.body?.trim()}<div class="md eb">{@html md(t.body)}</div>{/if}
                    {#if t.body?.trim() && agentPanes.length}<div class="acts foot"><Button size="sm" icon="agents" data-pr-note-send onclick={() => openSend(noteMessage(t.who, t.body ?? ""), `the ${t.kind} by ${t.who}`)}>Send to {sendName}</Button></div>{/if}
                  </div>
                {/if}
              </div>
            {:else}
              <div class="empty"><Icon name="comment" size={20} /><span>No comments yet.</span></div>
            {/each}
            {#if threadsErr}<div class="msg">Review threads: {threadsErr}</div>{/if}
            {#if open_}
              <div class="ti">
                <span class="node you"><Icon name="edit" size={14} /></span>
                <div class="ev compose">
                  <textarea bind:value={text} rows="4" placeholder="Leave a comment (Markdown)…" data-pr-text></textarea>
                  <div class="acts">
                    <span class="muted">Posted as you on GitHub, after you confirm.</span>
                    <span class="grow"></span>
                    <Button size="sm" data-pr-action="request_changes" disabled={busy || !text.trim()} onclick={() => confirm("request_changes")}>Request changes</Button>
                    <Button size="sm" data-pr-action="approve" disabled={busy} onclick={() => confirm("approve")}>Approve</Button>
                    <Button size="sm" variant="accent" data-pr-action="comment" disabled={busy || !text.trim()} onclick={() => confirm("comment")}>Comment</Button>
                  </div>
                </div>
              </div>
            {/if}
          </div>
        </div>
      {:else}
        <div class="files">
          <div class="flist">
            {#if diffs}
              <div class="fsum">
                <span>{seenCount} / {diffs.length} viewed</span>
                <span class="prog"><i style="width:{diffs.length ? (seenCount / diffs.length) * 100 : 0}%"></i></span>
              </div>
              {#each tree as g (g.dir + g.files[0].i)}
                {#if g.dir}
                  <button class="dir" onclick={() => (shutDirs[g.dir] = !shutDirs[g.dir])} title={g.dir}>
                    <span class="chev" class:shut={shutDirs[g.dir]}><Icon name="chevron-down" size={12} /></span>
                    <Icon name="folder" size={14} />
                    <span class="dn">{g.dir}</span>
                  </button>
                {/if}
                {#if !shutDirs[g.dir]}
                  {#each g.files as x (x.i)}
                    {@const s = stats(x.f)}
                    {@const fk = fileKind(x.f)}
                    <div class="fi" class:on={x.i === file} class:seen={viewed[x.p]} class:nested={!!g.dir}>
                      <input type="checkbox" title="Viewed" data-pr-viewed={x.p} checked={!!viewed[x.p]} onchange={(e) => setViewed(x.p, (e.currentTarget as HTMLInputElement).checked)} />
                      <button class="fp" data-pr-file={x.p} title={x.p} onclick={() => ((file = x.i), (pick = null))}>
                        <span class="fk {fk}" title={{ A: "Added", D: "Deleted", R: "Renamed", M: "Modified" }[fk]}>{fk}</span>
                        <span class="fnm">{baseOf(x.p)}</span>
                      </button>
                      {#if threadCount(x.p)}<span class="cnt" title="Review threads"><Icon name="comment" size={11} />{threadCount(x.p)}</span>{/if}
                      {#if draftCount(x.p)}<span class="cnt dr" title="Your pending comments"><Icon name="edit" size={11} />{draftCount(x.p)}</span>{/if}
                      <span class="st" title="+{s.add} −{s.del}"><span class="a">+{s.add}</span><span class="dl">−{s.del}</span></span>
                    </div>
                  {/each}
                {/if}
              {/each}
            {:else if diffErr}
              <div class="msg err">{diffErr}</div>
            {:else}
              <div class="skel">{#each [70, 55, 80, 60, 45] as w, i (i)}<div class="sk sk-line" style="width:{w}%"></div>{/each}</div>
            {/if}
          </div>
          <div class="fdiff">
            <div class="fbar">
              {#if current}
                {@const s = stats(current)}
                <span class="fk {fileKind(current)}">{fileKind(current)}</span>
                <span class="fname" title={curPath}>{#if dirOf(curPath)}<span class="fdir">{dirOf(curPath)}/</span>{/if}<b>{baseOf(curPath)}</b></span>
                <span class="st"><span class="a">+{s.add}</span><span class="dl">−{s.del}</span></span>
              {/if}
              <span class="grow"></span>
              <span class="pager">
                <button class="ib sm" title="Previous file (←)" aria-label="Previous file" disabled={(diffs?.length ?? 0) < 2} onclick={() => stepFile(-1)}><Icon name="arrow-left" size={14} /></button>
                <span class="count">{diffs?.length ? `${file + 1} / ${diffs.length}` : ""}</span>
                <button class="ib sm" title="Next file (→)" aria-label="Next file" disabled={(diffs?.length ?? 0) < 2} onclick={() => stepFile(1)}><Icon name="arrow-right" size={14} /></button>
              </span>
              {#if curPath}<Button size="sm" icon="comment" data-pr-file-comment onclick={() => ((fileNoteOpen = !fileNoteOpen), (pick = null), (pickText = ""))}>Comment on file</Button>{/if}
              {#if curPath}<label class="vw" class:on={!!viewed[curPath]}><input type="checkbox" checked={!!viewed[curPath]} onchange={(e) => setViewed(curPath, (e.currentTarget as HTMLInputElement).checked)} /> Viewed</label>{/if}
              <Segmented
                bind:value={diffPrefs.mode}
                label="Diff layout"
                options={[
                  { value: "inline", label: "Unified" },
                  { value: "split", label: "Split" },
                ]}
              />
            </div>
            {#if fileNoteOpen}
              <div class="composer card" data-pr-composer="file">
                <textarea bind:value={pickText} rows="3" placeholder="A comment on the whole file…" data-pr-draft-text></textarea>
                <div class="acts">
                  <span class="grow"></span>
                  <Button size="sm" onclick={() => (fileNoteOpen = false)}>Cancel</Button>
                  <Button size="sm" variant="accent" data-pr-draft-add disabled={!pickText.trim()} onclick={addFileDraft}>Add to review</Button>
                </div>
              </div>
            {/if}
            {#each drafts.filter((x) => x.path === curPath && !x.line) as x (x.id)}
              <div class="draft" data-pr-draft={`${x.path}`}><span class="tag pend">Pending</span> <span class="md">{@html md(x.body)}</span> <button class="lnk" onclick={() => dropDraft(x.id)}>Discard</button></div>
            {/each}
            <div class="fbody" data-pr-diff={curPath} data-diff-mode={diffPrefs.mode}>
              {#if current?.binary}<div class="msg">Binary file.</div>
              {:else if current}
                <DiffTable diff={current} lang={fileLang} mode={diffPrefs.mode} onpick={onpick} picked={pick && pick.path === curPath ? pick : null} {hasNote}>
                  {#snippet note(r)}
                    {#each threadsAt(curPath, r) as th, k (k)}
                      <div class="ith" class:resolved={th.resolved} data-pr-inline-thread={where(th)}>
                        {#each th.comments as c, j (j)}
                          <div class="tc">
                            {@render avatar(c.author, 22)}
                            <div class="tcb">
                              <div class="wholine"><b>{c.author}</b>{@render time(c.createdAt)}{#if th.resolved && j === 0}<span class="tag ok">Resolved</span>{/if}</div>
                              <div class="md">{@html md(c.body)}</div>
                            </div>
                          </div>
                        {/each}
                      </div>
                    {/each}
                    {#each draftsAt(curPath, r) as x (x.id)}
                      <div class="draft" data-pr-draft={`${x.path}:${x.line}`}><span class="tag pend">Pending</span> <span class="md">{@html md(x.body)}</span> <button class="lnk" onclick={() => dropDraft(x.id)}>Discard</button></div>
                    {/each}
                    {#if pick && pick.path === curPath && pick.side === r.side && pick.to === r.line}
                      <div class="composer card" data-pr-composer={`${pick.from}-${pick.to}`}>
                        <div class="muted">Comment on {pick.from === pick.to ? `line ${pick.to}` : `lines ${pick.from}–${pick.to}`}{pick.side === "LEFT" ? " (old)" : ""}</div>
                        <!-- svelte-ignore a11y_autofocus -->
                        <textarea bind:value={pickText} rows="3" autofocus placeholder="Comment (Markdown)… Ctrl+Enter adds it" data-pr-draft-text onkeydown={(e) => { if (e.key === "Enter" && e.ctrlKey) (addDraft(), e.preventDefault()); else if (e.key === "Escape") ((pick = null), e.stopPropagation()); }}></textarea>
                        <div class="acts">
                          <span class="grow"></span>
                          <Button size="sm" onclick={() => (pick = null)}>Cancel</Button>
                          <Button size="sm" variant="accent" data-pr-draft-add disabled={!pickText.trim()} onclick={addDraft}>Add to review</Button>
                        </div>
                      </div>
                    {/if}
                  {/snippet}
                </DiffTable>
              {/if}
              {#if diffCut}<div class="msg">The diff is too long to show whole; the rest is cut.</div>{/if}
            </div>
            <div class="hintl">Click a line number to comment on it; drag over line numbers for several lines. ← → between files.</div>
          </div>
        </div>
      {/if}
    </div>

    {#if drafts.length || tab === "files"}
      <div class="tray" data-pr-tray={drafts.length}>
        <span class="tc2"><span class="pill" class:has={drafts.length > 0}>{drafts.length}</span> pending comment{drafts.length === 1 ? "" : "s"}</span>
        <input class="rb" bind:value={reviewBody} placeholder="Review summary (optional)" data-pr-review-body />
        <Button size="sm" icon="agents" data-pr-send-claude disabled={!drafts.length && !reviewBody.trim()} title={agentPanes.length ? "Paste them into this tab's Claude Code or Codex pane" : "No Claude Code or Codex pane in this tab"} onclick={() => openSend(draftsMessage(), `${drafts.length} review comment${drafts.length === 1 ? "" : "s"}`, true)}>Send to {sendName}…</Button>
        {#if open_}
          <span class="vsep"></span>
          <Button size="sm" data-pr-submit="REQUEST_CHANGES" disabled={busy || (!drafts.length && !reviewBody.trim())} onclick={() => confirm("review_REQUEST_CHANGES")}>Request changes</Button>
          <Button size="sm" data-pr-submit="APPROVE" disabled={busy} onclick={() => confirm("review_APPROVE")}>Approve</Button>
          <Button size="sm" variant="accent" data-pr-submit="COMMENT" disabled={busy || (!drafts.length && !reviewBody.trim())} onclick={() => confirm("review_COMMENT")}>Submit review</Button>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<Dialog bind:open={askOpen} title={ask?.title ?? ""} width={480} onclose={() => (ask = null)}>
  <p class="ask" data-pr-ask={ask?.action ?? ""}>{ask?.text}</p>
  {#if ask?.action === "merge"}
    <Segmented
      bind:value={method}
      label="How to merge"
      options={[
        { value: "squash", label: "Squash" },
        { value: "merge", label: "Merge commit" },
        { value: "rebase", label: "Rebase" },
      ]}
    />
  {/if}
  {#snippet footer()}
    <Button data-confirm-cancel onclick={() => ((askOpen = false), (ask = null))}>Cancel</Button>
    <Button variant="accent" data-confirm-ok onclick={go}>{ask?.go ?? "OK"}</Button>
  {/snippet}
</Dialog>

<Dialog bind:open={sendOpen} title="Send to {sendName}" width={760} onclose={() => (send = null)}>
  {#if !agentPanes.length}
    <p class="ask" data-pr-send-none>No Claude Code or Codex pane in this tab. Start one in one of its panes first.</p>
  {:else}
    <div class="sendto">
      <span>Into</span>
      <select bind:value={sendTo} data-pr-send-to>
        {#each agentPanes as b (b)}<option value={b}>{blockLabel(b)}{agentPanes.some((x) => agentName(x) !== agentName(b)) ? ` (${agentName(b)})` : ""}</option>{/each}
      </select>
      <span class="muted">You can edit the message first.</span>
    </div>
    <textarea class="sendtext" rows="16" bind:value={() => send?.text ?? "", (v) => send && (send.text = v)} data-pr-send-text></textarea>
    <p class="muted">“Paste” puts it in {agentName(sendTo)}'s input box for you to read and send. “Paste and send” also presses Enter.</p>
  {/if}
  {#snippet footer()}
    <Button onclick={() => ((sendOpen = false), (send = null))}>Cancel</Button>
    {#if agentPanes.length}
      <Button data-pr-send-submit onclick={() => doSend(true)}>Paste and send</Button>
      <Button variant="accent" data-pr-send-paste onclick={() => doSend(false)}>Paste</Button>
    {/if}
  {/snippet}
</Dialog>

<Dialog bind:open={logOpen} title={log ? `Log: ${log.name}` : "Log"} width={1000}>
  {#if log?.error}<div class="msg err">{log.error}</div>
  {:else if log && !log.text}<div class="msg">Loading…</div>
  {:else if log}<pre class="log" data-pr-logtext>{log.text}</pre>{#if log.cut}<div class="muted">The last 300 lines.</div>{/if}{/if}
  {#snippet footer()}
    <Button onclick={() => (logOpen = false)}>Close</Button>
    {#if log?.text && agentPanes.length}<Button variant="accent" data-pr-log-send onclick={() => ((logOpen = false), openSend(logMessage(), `the log of ${log?.name}`))}>Send to {sendName}…</Button>{/if}
  {/snippet}
</Dialog>

<style>
  .pv {
    --c-open: #3fb950;
    --c-merged: #a371f7;
    --c-closed: #f85149;
    --c-wait: #d29922;
    --paper: #202020;
    --paper-2: #242424;
    position: absolute;
    inset: 0;
    z-index: 30;
    display: flex;
    flex-direction: column;
    min-height: 0;
    /* Opaque: the layer colors are see-through (Mica), and the panes are under it. */
    background: var(--bg-solid);
    color: var(--text-1);
    font-size: 13px;
    animation: pv-in var(--dur-slow) var(--ease-out);
  }
  :global([data-theme="light"]) .pv {
    --c-open: #1a7f37;
    --c-merged: #8250df;
    --c-closed: #cf222e;
    --c-wait: #9a6700;
    --paper: #ffffff;
    --paper-2: #fafafa;
  }
  @keyframes pv-in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  header {
    flex: none;
    padding: var(--sp-4) var(--sp-6) 0;
    border-bottom: 1px solid var(--stroke-divider);
    background: var(--bg-solid);
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sp-2) var(--sp-3);
    min-width: 0;
  }
  h2 {
    flex: 1 1 320px;
    min-width: 0;
    margin: 0;
    font-family: var(--font-display);
    font-size: 20px;
    font-weight: 600;
    line-height: 28px;
    letter-spacing: -0.01em;
    word-break: break-word;
  }
  .num {
    color: var(--text-3);
    font-weight: 300;
  }
  .tools {
    flex: none;
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding-top: 2px;
  }
  .grow {
    flex: 1;
  }
  .vsep {
    width: 1px;
    height: 18px;
    margin: 0 2px;
    background: var(--stroke-divider);
  }
  .ib {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: var(--r-md);
    background: transparent;
    color: var(--text-2);
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-std);
  }
  .ib.sm {
    width: 24px;
    height: 24px;
  }
  .ib:hover:not(:disabled) {
    background: var(--fill-subtle-hover);
    color: var(--text-1);
  }
  .ib:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .mhost {
    position: relative;
    display: inline-flex;
  }
  .split {
    display: inline-flex;
    align-items: stretch;
  }
  .split > :global(.btn) {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  .caret {
    display: grid;
    place-items: center;
    width: 24px;
    height: 100%;
    min-height: var(--control-h-sm);
    border: 0;
    border-left: 1px solid color-mix(in srgb, var(--on-accent) 25%, transparent);
    border-radius: 0 var(--r-sm) var(--r-sm) 0;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
  }
  .caret:hover:not(:disabled) {
    background: var(--accent-hover);
  }
  .badge {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-top: 2px;
    padding: 0 10px 0 8px;
    height: 24px;
    border-radius: var(--r-full);
    font-size: 12px;
    font-weight: 600;
    color: #fff;
    background: #1f883d;
  }
  .badge.merged {
    background: #8250df;
  }
  .badge.closed {
    background: #cf222e;
  }
  .badge.draft {
    background: #6e7781;
  }
  .meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 8px;
    margin-top: var(--sp-2);
    color: var(--text-2);
    font-size: 12px;
  }
  .who {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .who b {
    color: var(--text-1);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 420px;
    padding: 2px 8px;
    border: 0;
    border-radius: var(--r-sm);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    font-family: var(--font-mono);
    font-size: 11.5px;
    cursor: copy;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: background var(--dur-fast) var(--ease-std);
  }
  .chip.base {
    background: var(--fill-subtle-hover);
    color: var(--text-2);
  }
  .chip:hover {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .chip .cp {
    display: grid;
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-std);
  }
  .chip:hover .cp {
    opacity: 0.8;
  }
  .arr,
  .dot {
    color: var(--text-3);
  }
  .cks {
    display: inline-flex;
    border: 0;
    background: transparent;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    padding: 2px 8px;
    border-radius: var(--r-full);
  }
  .cks:hover {
    background: var(--fill-subtle-hover);
  }
  .cks > span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .ok {
    color: var(--c-open);
  }
  .bad {
    color: var(--c-closed);
    font-weight: 600;
  }
  .wait {
    color: var(--c-wait);
  }
  .rd {
    padding: 1px 9px;
    border-radius: var(--r-full);
    font-size: 11.5px;
    text-transform: capitalize;
    color: var(--c-wait);
    background: color-mix(in srgb, var(--c-wait) 14%, transparent);
  }
  .rd.approved {
    color: var(--c-open);
    background: color-mix(in srgb, var(--c-open) 14%, transparent);
  }
  .rd.changes_requested {
    color: var(--c-closed);
    background: color-mix(in srgb, var(--c-closed) 14%, transparent);
  }
  .ds {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: 11.5px;
  }
  .blk {
    display: inline-flex;
    gap: 1.5px;
    margin-left: 2px;
  }
  .blk i {
    width: 7px;
    height: 7px;
    border-radius: 1.5px;
    background: var(--fill-control-hover);
  }
  .blk i.a {
    background: var(--c-open);
  }
  .blk i.d {
    background: var(--c-closed);
  }
  .a {
    color: var(--c-open);
  }
  .dl {
    color: var(--c-closed);
  }
  .tabrow {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
  }
  .af {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding-bottom: 8px;
    font-size: 12px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .sw {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }
  .sw input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
  }
  .track {
    position: relative;
    width: 28px;
    height: 16px;
    box-sizing: border-box;
    border-radius: 8px;
    border: 1px solid var(--stroke-control-strong);
    background: var(--fill-control);
    transition: background var(--dur-normal) var(--ease-std);
  }
  .thumb {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--text-2);
    transition: transform var(--dur-normal) var(--ease-out);
  }
  .sw input:checked + .track {
    background: var(--accent);
    border-color: var(--accent);
  }
  .sw input:checked + .track .thumb {
    transform: translateX(12px);
    background: var(--on-accent);
  }
  .sw input:disabled + .track {
    opacity: 0.45;
  }
  .sw input:focus-visible + .track {
    outline: 2px solid var(--stroke-focus);
    outline-offset: 1px;
  }
  .af select {
    padding: 2px 6px;
    font-size: 12px;
  }
  .aflog {
    margin: var(--sp-2) 0 0;
    padding: 6px 10px 6px 28px;
    max-height: 140px;
    overflow: auto;
    font-size: 12px;
    background: var(--bg-card);
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-md);
  }
  .afp {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
    padding: 8px 12px;
    font-size: 12px;
    border-radius: var(--r-lg);
    color: var(--text-1);
    border: 1px solid color-mix(in srgb, var(--c-wait) 35%, transparent);
    background: color-mix(in srgb, var(--c-wait) 10%, transparent);
  }
  .afp > :global(.icon) {
    color: var(--c-wait);
  }
  .tabs {
    display: flex;
    gap: 4px;
  }
  .tabs button {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 0;
    background: transparent;
    color: var(--text-2);
    font: inherit;
    font-size: 13px;
    padding: 8px 12px 10px;
    border-radius: var(--r-md) var(--r-md) 0 0;
    cursor: pointer;
    transition:
      color var(--dur-fast) var(--ease-std),
      background var(--dur-fast) var(--ease-std);
  }
  .tabs button:hover {
    color: var(--text-1);
    background: var(--fill-subtle-hover);
  }
  .tabs button::after {
    content: "";
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: -1px;
    height: 2px;
    border-radius: 2px;
    background: var(--accent);
    transform: scaleX(0);
    transition: transform var(--dur-normal) var(--ease-out);
  }
  .tabs button[aria-selected="true"] {
    color: var(--text-1);
    font-weight: 600;
  }
  .tabs button[aria-selected="true"]::after {
    transform: scaleX(1);
  }
  .c {
    min-width: 18px;
    padding: 0 6px;
    border-radius: var(--r-full);
    background: var(--fill-control-hover);
    color: var(--text-2);
    font-size: 11px;
    font-weight: 400;
    line-height: 17px;
    text-align: center;
    letter-spacing: 0;
  }
  .note {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: var(--sp-3) var(--sp-6) 0;
    padding: 8px 8px 8px 12px;
    font-size: 12px;
    border-radius: var(--r-lg);
    border: 1px solid color-mix(in srgb, var(--c-open) 30%, transparent);
    background: color-mix(in srgb, var(--c-open) 9%, transparent);
    white-space: pre-wrap;
    animation: pv-in var(--dur-normal) var(--ease-out);
  }
  .note > :global(.icon) {
    color: var(--c-open);
    flex: none;
  }
  .note span {
    flex: 1;
  }
  .note.bad {
    border-color: color-mix(in srgb, var(--c-closed) 35%, transparent);
    background: var(--err-bg);
  }
  .note.bad > :global(.icon) {
    color: var(--c-closed);
  }
  .nx {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-3);
    cursor: pointer;
  }
  .nx:hover {
    background: var(--fill-subtle-hover);
  }
  .msg {
    padding: var(--sp-4) var(--sp-6);
    color: var(--text-3);
    font-size: 12px;
  }
  .msg.err {
    margin: var(--sp-4) var(--sp-6);
    color: var(--text-1);
    background: var(--err-bg);
    border-radius: var(--r-md);
  }
  .muted {
    color: var(--text-3);
    font-size: 12px;
  }
  .pad {
    padding: 4px 6px;
  }
  /* skeletons */
  .skel {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: var(--sp-5) var(--sp-6);
  }
  .sk {
    display: block;
    border-radius: var(--r-sm);
    background: linear-gradient(90deg, var(--fill-control) 0%, var(--fill-control-hover) 50%, var(--fill-control) 100%);
    background-size: 200% 100%;
    animation: shimmer 1.4s ease-in-out infinite;
  }
  .sk-line {
    height: 12px;
  }
  .sk-block {
    height: 160px;
    border-radius: var(--r-lg);
  }
  .sk-pill {
    width: 64px;
    height: 24px;
    border-radius: var(--r-full);
  }
  .sk-title {
    display: inline-block;
    width: 320px;
    height: 20px;
    vertical-align: middle;
  }
  @keyframes shimmer {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: -100% 0;
    }
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    container-type: inline-size;
  }
  @container (max-width: 860px) {
    .ov {
      grid-template-columns: minmax(0, 1fr) 250px;
      gap: var(--sp-3);
      padding-left: var(--sp-4);
      padding-right: var(--sp-4);
    }
    .files {
      grid-template-columns: 220px minmax(0, 1fr);
    }
  }
  /* ---------------------------------------------------------------- overview */
  .ov {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    gap: var(--sp-5);
    padding: var(--sp-5) var(--sp-6) 0;
    overflow: hidden;
  }
  .desc {
    min-height: 0;
    overflow: auto;
    padding-bottom: var(--sp-5);
  }
  .paper {
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    background: var(--paper);
    overflow: hidden;
  }
  .phead {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--stroke-divider);
    background: var(--paper-2);
    font-size: 12px;
  }
  .paper > .md {
    padding: 16px 20px 20px;
    max-width: 860px;
  }
  aside {
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-5);
  }
  aside section {
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    background: var(--paper);
    padding: 10px 8px 8px;
  }
  h4 {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 6px 6px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-2);
  }
  .sbar {
    display: flex;
    gap: 1.5px;
    width: 110px;
    height: 6px;
  }
  .sbar i {
    flex: 1;
    border-radius: 1.5px;
    background: var(--c-open);
  }
  .sbar i.bad {
    background: var(--c-closed);
  }
  .sbar i.wait {
    background: var(--c-wait);
  }
  .sbar i.skip {
    background: var(--text-disabled);
  }
  aside section.mb {
    display: flex;
    gap: 10px;
    padding: 12px;
    font-size: 12px;
  }
  .mb b {
    display: block;
    margin-bottom: 2px;
    font-size: 13px;
  }
  .mi {
    display: grid;
    color: var(--text-3);
  }
  aside section.mb.ok {
    border-color: color-mix(in srgb, var(--c-open) 40%, transparent);
  }
  .mb.ok .mi {
    color: var(--c-open);
  }
  aside section.mb.bad {
    border-color: color-mix(in srgb, var(--c-closed) 40%, transparent);
  }
  .mb.bad {
    font-weight: 400;
  }
  .mb.bad .mi {
    color: var(--c-closed);
  }
  aside section.mb.wait {
    border-color: color-mix(in srgb, var(--c-wait) 40%, transparent);
  }
  .mb.wait .mi {
    color: var(--c-wait);
  }
  .mb.ok,
  .mb.wait {
    color: var(--text-1);
  }
  .ck {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .ckn {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: 0;
    padding: 4px 6px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .ckn:hover {
    background: var(--fill-subtle-hover);
  }
  .m {
    flex: none;
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    color: var(--c-wait);
  }
  .ck.ok .m {
    color: var(--c-open);
  }
  .ck.bad {
    font-weight: 400;
  }
  .ck.bad .m {
    color: #fff;
    background: var(--c-closed);
  }
  .ck.skip {
    opacity: 0.6;
  }
  .skipm {
    width: 8px;
    height: 1.5px;
    background: var(--text-3);
  }
  .spin {
    display: inline-block;
    width: 10px;
    height: 10px;
    box-sizing: border-box;
    border: 1.5px solid var(--c-wait);
    border-right-color: transparent;
    border-radius: 50%;
    animation: spin 0.9s steps(10) infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .nm {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wf {
    color: var(--text-3);
  }
  .v {
    flex: none;
    color: var(--text-3);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .ck.bad .v {
    color: var(--c-closed);
  }
  dl {
    display: grid;
    grid-template-columns: 76px 1fr;
    gap: 6px 8px;
    margin: 0;
    padding: 2px 6px;
    font-size: 12px;
  }
  dt {
    color: var(--text-3);
  }
  dd {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 5px;
  }
  /* ---------------------------------------------------------------- markdown */
  .md {
    font-size: 13.5px;
    line-height: 1.65;
    word-break: break-word;
    color: var(--text-1);
  }
  .md :global(:first-child) {
    margin-top: 0;
  }
  .md :global(:last-child) {
    margin-bottom: 0;
  }
  .md :global(p) {
    margin: 0 0 12px;
  }
  .md :global(h1),
  .md :global(h2) {
    margin: 22px 0 10px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--stroke-divider);
    font-family: var(--font-display);
    font-size: 17px;
    font-weight: 600;
    line-height: 1.35;
  }
  .md :global(h1) {
    font-size: 19px;
  }
  .md :global(h3),
  .md :global(h4) {
    margin: 18px 0 8px;
    font-size: 14px;
    font-weight: 600;
  }
  .md :global(ul),
  .md :global(ol) {
    margin: 0 0 12px;
    padding-left: 22px;
  }
  .md :global(li) {
    margin: 3px 0;
  }
  .md :global(li::marker) {
    color: var(--text-3);
  }
  .md :global(a) {
    color: var(--accent);
    text-decoration: none;
  }
  .md :global(a:hover) {
    text-decoration: underline;
  }
  .md :global(blockquote) {
    margin: 0 0 12px;
    padding: 2px 14px;
    border-left: 3px solid var(--stroke-control-strong);
    color: var(--text-2);
  }
  .md :global(code) {
    font-family: var(--font-mono);
    font-size: 12px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--fill-control-hover);
  }
  .md :global(pre) {
    margin: 0 0 12px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    border: 1px solid var(--stroke-card);
    background: var(--bg-term, var(--fill-subtle-hover));
    overflow: auto;
    font-size: 12px;
    line-height: 1.5;
  }
  .md :global(pre code) {
    padding: 0;
    background: transparent;
  }
  .md :global(table) {
    border-collapse: collapse;
    margin: 0 0 12px;
    font-size: 12.5px;
    display: block;
    overflow: auto;
    max-width: 100%;
  }
  .md :global(th) {
    font-weight: 600;
    background: var(--fill-subtle-hover);
  }
  .md :global(td),
  .md :global(th) {
    border: 1px solid var(--stroke-divider);
    padding: 5px 10px;
  }
  .md :global(tr:nth-child(2n) td) {
    background: color-mix(in srgb, var(--fill-subtle-hover) 50%, transparent);
  }
  .md :global(hr) {
    border: 0;
    height: 1px;
    margin: 16px 0;
    background: var(--stroke-divider);
  }
  .md :global(img) {
    max-width: 100%;
    border-radius: var(--r-md);
  }
  .md :global(details) {
    margin: 0 0 8px;
    padding: 6px 10px;
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--fill-subtle-hover) 50%, transparent);
  }
  .md :global(details[open]) {
    padding-bottom: 10px;
  }
  .md :global(summary) {
    cursor: pointer;
    font-weight: 600;
    color: var(--text-2);
  }
  .md :global(details[open] > summary) {
    margin-bottom: 6px;
  }
  .md :global(input[type="checkbox"]) {
    margin: 0 6px 0 -18px;
    vertical-align: middle;
  }
  /* ---------------------------------------------------------------- conversation */
  .conv {
    flex: 1;
    overflow: auto;
    padding: var(--sp-5) var(--sp-6) var(--sp-6);
  }
  .tl {
    position: relative;
    max-width: 920px;
    margin: 0 auto;
  }
  .tl::before {
    content: "";
    position: absolute;
    left: 15px;
    top: 8px;
    bottom: 8px;
    width: 2px;
    background: var(--stroke-divider);
  }
  .ti {
    position: relative;
    display: grid;
    grid-template-columns: 32px minmax(0, 1fr);
    gap: 14px;
    margin-bottom: var(--sp-4);
  }
  .node {
    position: relative;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    margin-top: 2px;
    border-radius: 50%;
    border: 3px solid var(--bg-solid);
    background: #333;
    color: var(--text-2);
    box-sizing: border-box;
  }
  :global([data-theme="light"]) .node {
    background: #e6e6e6;
  }
  .node.thread {
    color: var(--accent);
  }
  .node.approved {
    background: var(--c-open);
    color: #fff;
  }
  .node.changes_requested {
    background: var(--c-closed);
    color: #fff;
  }
  .node.you {
    background: var(--accent);
    color: var(--on-accent);
  }
  .ev {
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    background: var(--paper);
    overflow: hidden;
    min-width: 0;
  }
  .ev.review.approved {
    border-color: color-mix(in srgb, var(--c-open) 40%, transparent);
  }
  .ev.review.changes_requested {
    border-color: color-mix(in srgb, var(--c-closed) 40%, transparent);
  }
  .eh,
  summary {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    background: var(--paper-2);
    font-size: 12px;
    min-width: 0;
  }
  .ev > .eh:not(:last-child),
  details[open] > summary {
    border-bottom: 1px solid var(--stroke-divider);
  }
  .eb {
    padding: 12px 16px 14px;
  }
  summary {
    cursor: pointer;
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  .tw {
    display: grid;
    color: var(--text-3);
    transition: transform var(--dur-normal) var(--ease-out);
  }
  details[open] .tw {
    transform: rotate(90deg);
  }
  .rv {
    padding: 1px 8px;
    border-radius: var(--r-full);
    font-size: 11px;
    color: var(--text-2);
    background: var(--fill-control-hover);
  }
  .rv.approved {
    color: var(--c-open);
    background: color-mix(in srgb, var(--c-open) 14%, transparent);
  }
  .rv.changes_requested {
    color: var(--c-closed);
    background: color-mix(in srgb, var(--c-closed) 14%, transparent);
  }
  .loc {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    border: 0;
    padding: 1px 6px;
    border-radius: var(--r-sm);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--accent);
    cursor: pointer;
  }
  .loc:hover {
    background: color-mix(in srgb, var(--accent) 20%, transparent);
  }
  .tag {
    flex: none;
    font-size: 10.5px;
    padding: 0 7px;
    line-height: 17px;
    border-radius: var(--r-full);
    background: var(--fill-control-hover);
    color: var(--text-2);
  }
  .tag.ok {
    color: var(--c-open);
    background: color-mix(in srgb, var(--c-open) 14%, transparent);
  }
  .tag.pend {
    color: var(--c-wait);
    background: color-mix(in srgb, var(--c-wait) 16%, transparent);
  }
  .hunk {
    margin: 0;
    padding: 6px 0;
    border-bottom: 1px solid var(--stroke-divider);
    background: var(--bg-term, var(--fill-subtle-hover));
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 19px;
    overflow: auto;
  }
  :global([data-theme="light"]) .hunk {
    background: #f6f8fa;
  }
  .hl {
    display: block;
    padding: 0 14px;
    white-space: pre-wrap;
  }
  .hl.a {
    background: rgba(46, 160, 67, 0.16);
    color: var(--text-1);
  }
  .hl.dl {
    background: rgba(248, 81, 73, 0.14);
    color: var(--text-1);
  }
  .replies {
    padding: 4px 0;
  }
  .tc {
    display: flex;
    gap: 10px;
    padding: 10px 14px;
  }
  .tc + .tc {
    border-top: 1px solid var(--stroke-divider);
  }
  .tcb {
    flex: 1;
    min-width: 0;
  }
  .wholine {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 4px;
    font-size: 12px;
  }
  .foot {
    padding: 8px 14px 10px;
    border-top: 1px solid var(--stroke-divider);
  }
  .av {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: var(--s);
    height: var(--s);
    border-radius: 50%;
    background: hsl(var(--h) 42% 46%);
    color: #fff;
    font-size: calc(var(--s) * 0.48);
    font-weight: 700;
    line-height: 1;
  }
  .av.bot {
    border-radius: 28%;
    background: hsl(var(--h) 22% 40%);
  }
  .when {
    color: var(--text-3);
    font-size: 11.5px;
    white-space: nowrap;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 40px;
    color: var(--text-3);
  }
  .compose {
    padding: 10px 12px;
  }
  textarea,
  .rb,
  select {
    box-sizing: border-box;
    padding: var(--sp-2) var(--sp-3);
    font: inherit;
    font-size: 13px;
    color: var(--text-1);
    background: var(--fill-input);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--stroke-control-strong);
    border-radius: var(--r-md);
    transition: border-color var(--dur-fast) var(--ease-std);
  }
  textarea:focus,
  .rb:focus {
    outline: none;
    background: var(--fill-input-focus);
    border-bottom-color: var(--accent);
    box-shadow: inset 0 -1px 0 var(--accent);
  }
  textarea {
    width: 100%;
    resize: vertical;
    margin: 0 0 var(--sp-2);
    line-height: 1.5;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    align-items: center;
  }
  /* ---------------------------------------------------------------- files */
  .files {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 300px minmax(0, 1fr);
  }
  .flist {
    overflow: auto;
    border-right: 1px solid var(--stroke-divider);
    padding: var(--sp-3) var(--sp-2);
  }
  .fsum {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 0 8px 10px;
    color: var(--text-3);
    font-size: 11px;
  }
  .prog {
    height: 4px;
    border-radius: 2px;
    background: var(--fill-control-hover);
    overflow: hidden;
  }
  .prog i {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--c-open);
    transition: width var(--dur-slow) var(--ease-out);
  }
  .dir {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 4px 8px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .dir:hover {
    background: var(--fill-subtle-hover);
  }
  .dir > :global(.icon) {
    flex: none;
    color: var(--text-3);
  }
  .dn {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
  }
  .chev {
    display: grid;
    color: var(--text-3);
    transition: transform var(--dur-normal) var(--ease-out);
  }
  .chev.shut {
    transform: rotate(-90deg);
  }
  .fi {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 1px 8px;
    border-radius: var(--r-sm);
    transition: background var(--dur-fast) var(--ease-std);
  }
  .fi.nested {
    padding-left: 22px;
  }
  .fi:hover {
    background: var(--fill-subtle-hover);
  }
  .fi.on {
    background: var(--fill-selected);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .fi input {
    flex: none;
    margin: 0;
    accent-color: var(--c-open);
  }
  .fp {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    border: 0;
    background: transparent;
    color: var(--text-1);
    font: inherit;
    font-size: 12.5px;
    padding: 4px 0;
    text-align: left;
    cursor: pointer;
  }
  .fnm {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fi.on .fnm {
    font-weight: 600;
  }
  .fi.seen .fnm {
    color: var(--text-3);
  }
  .fk {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 15px;
    height: 15px;
    border-radius: 3px;
    font-family: var(--font-mono);
    font-size: 9.5px;
    font-weight: 700;
    color: var(--c-wait);
    background: color-mix(in srgb, var(--c-wait) 16%, transparent);
  }
  .fk.A {
    color: var(--c-open);
    background: color-mix(in srgb, var(--c-open) 16%, transparent);
  }
  .fk.D {
    color: var(--c-closed);
    background: color-mix(in srgb, var(--c-closed) 16%, transparent);
  }
  .fk.R {
    color: var(--c-merged);
    background: color-mix(in srgb, var(--c-merged) 16%, transparent);
  }
  .cnt {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 11px;
    color: var(--text-3);
  }
  .cnt.dr {
    color: var(--c-wait);
  }
  .st {
    display: inline-flex;
    gap: 4px;
    font-family: var(--font-mono);
    font-size: 10.5px;
    white-space: nowrap;
  }
  .fdiff {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-4);
  }
  .fbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    padding: 6px 8px 6px 10px;
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    background: var(--paper-2);
  }
  .fname {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: 12px;
  }
  .fdir {
    color: var(--text-3);
  }
  .pager {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .count {
    min-width: 40px;
    text-align: center;
    color: var(--text-3);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .vw {
    display: inline-flex;
    gap: 5px;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    font-size: 12px;
    cursor: pointer;
  }
  .vw.on {
    color: var(--c-open);
    border-color: color-mix(in srgb, var(--c-open) 40%, transparent);
    background: color-mix(in srgb, var(--c-open) 10%, transparent);
  }
  .vw input {
    margin: 0;
    accent-color: var(--c-open);
  }
  .fbody {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    background: var(--paper);
  }
  .hintl {
    color: var(--text-3);
    font-size: 11px;
  }
  .ith {
    margin: 2px 0 6px;
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    background: var(--paper);
    overflow: hidden;
    max-width: 860px;
  }
  .ith.resolved {
    opacity: 0.75;
  }
  .draft {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 8px 12px;
    margin: 2px 0 6px;
    border: 1px solid color-mix(in srgb, var(--c-wait) 35%, transparent);
    border-radius: var(--r-lg);
    background: color-mix(in srgb, var(--c-wait) 7%, var(--paper));
    max-width: 860px;
  }
  .draft .md {
    flex: 1;
  }
  .composer.card {
    padding: 10px 12px;
    margin: 2px 0 6px;
    border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
    border-radius: var(--r-lg);
    background: var(--paper);
    max-width: 860px;
  }
  .composer .muted {
    margin-bottom: 6px;
  }
  .lnk {
    border: 0;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: var(--r-sm);
  }
  .lnk:hover {
    background: var(--fill-subtle-hover);
  }
  .tray {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 10px var(--sp-6);
    border-top: 1px solid var(--stroke-divider);
    background: var(--paper-2);
  }
  .tc2 {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    white-space: nowrap;
    color: var(--text-2);
  }
  .pill {
    min-width: 20px;
    padding: 0 6px;
    border-radius: var(--r-full);
    background: var(--fill-control-hover);
    text-align: center;
    font-weight: 600;
    line-height: 18px;
  }
  .pill.has {
    background: var(--c-wait);
    color: #fff;
  }
  .rb {
    flex: 1;
    min-width: 120px;
    padding: 4px 10px;
  }
  .ask {
    white-space: pre-wrap;
    margin: 0 0 var(--sp-4);
  }
  .sendto {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-2);
  }
  .sendtext {
    font-family: var(--font-mono);
    font-size: 12px;
  }
  .log {
    max-height: 60vh;
    overflow: auto;
    margin: 0;
    padding: 8px;
    font-family: var(--font-mono);
    font-size: 12px;
    white-space: pre-wrap;
    background: var(--bg-term, var(--fill-subtle-hover));
    border-radius: 6px;
  }
  @media (prefers-reduced-motion: reduce) {
    .pv,
    .note,
    .sk,
    .spin {
      animation: none;
    }
  }
  .afwhy {
    color: var(--warning, #c27c0e);
    font-size: 12px;
  }
</style>
