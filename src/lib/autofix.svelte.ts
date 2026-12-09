// AutoFix: watches pull requests the user turned it on for (in the PR view),
// and brings what needs fixing to the tab's Claude Code pane.
//  - Every ~75 s per PR (gh where its repository is, read only: rex_pr_detail,
//    rex_pr_threads, rex_pr_check_log), it looks for: checks that failed (with
//    the end of the failed job's log), new comments and reviews (changes
//    requested, or with text), new inline review comments (file:line and the
//    code), and merge conflicts.
//  - Each finding is handled once (remembered per PR across restarts), and at
//    most one message goes to Claude per PR every 5 minutes (later findings
//    wait and go together).
//  - "Ask first" (default): a notice, and the message waits in the PR view
//    with Send. "Auto-send": pasted into the Claude pane and Enter pressed, only
//    while Claude Code is idle (not working, not asking a question); else it
//    waits for the next look.
//  - It stops by itself when the PR is merged or closed. It never pushes,
//    comments or changes anything on GitHub. A log per PR says what it did.
import { invoke } from "@tauri-apps/api/core";
import { notify } from "./notify.svelte";
import { status } from "./status.svelte";
import { prs } from "./pr.svelte";

export type AutoMode = "ask" | "auto";
export type Watch = {
  url: string;
  number?: number;
  server: string;
  session: string;
  /** The Claude Code pane it goes to. */
  block: string;
  /** Where gh runs. */
  dir: string;
  mode: AutoMode;
  /** Findings already handled (their keys). */
  seen: string[];
  /** Findings waiting to go: for the user (ask), or for Claude to be idle (auto). */
  pending: { head: string; parts: string[]; at: number; what: string[] } | null;
  /** Turned off (or stopped by itself); kept for its log. */
  off?: boolean;
  lastSent: number;
  lastLook: number;
  log: { at: number; text: string }[];
};

const KEY = "rex4w.autofix";
const LOG_MAX = 50;

type Check = { name?: string; context?: string; workflowName?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string };
type Note = { author?: { login?: string }; body?: string; createdAt?: string; submittedAt?: string; state?: string };
type Detail = { error?: string; number?: number; title?: string; state?: string; headRefName?: string; baseRefName?: string; url?: string; statusCheckRollup?: Check[]; comments?: Note[]; reviews?: Note[]; mergeable?: string; mergeStateStatus?: string };
type Thread = { path: string; line?: number | null; startLine?: number | null; resolved: boolean; outdated: boolean; comments: { author?: string; body?: string; createdAt?: string; diffHunk?: string; url?: string }[] };

const FAILED = ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];
const verdict = (c: Check) => (c.conclusion || c.state || c.status || "").toUpperCase();
const runOf = (c: Check) => Number(/\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? c.targetUrl ?? "")?.[1] ?? 0);
const checkName = (c: Check) => `${c.workflowName ? `${c.workflowName} / ` : ""}${c.name ?? c.context ?? "check"}`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

class AutoFix {
  watches = $state<Record<string, Watch>>({});
  /** How often each PR is looked at, and the least time between two messages to Claude (ms). Tests shorten them. */
  every = 75_000;
  gap = 5 * 60_000;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = new Set<string>();

  constructor() {
    try {
      this.watches = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    } catch {
      this.watches = {};
    }
  }
  private save() {
    localStorage.setItem(KEY, JSON.stringify(this.watches));
  }
  private log(w: Watch, text: string) {
    w.log.push({ at: Date.now(), text });
    if (w.log.length > LOG_MAX) w.log.splice(0, w.log.length - LOG_MAX);
  }

  get(url: string): Watch | undefined {
    return this.watches[url];
  }

  /** Turn AutoFix on for a PR, sending to the given Claude pane. What is already there counts as seen,
   * except failed checks and conflicts (those are what it is for). */
  enable(t: { url: string; number?: number; server: string; session: string; block: string; dir: string }, mode: AutoMode = "ask") {
    this.watches[t.url] = { ...t, mode, seen: [], pending: null, lastSent: 0, lastLook: 0, log: this.watches[t.url]?.log ?? [] };
    const w = this.watches[t.url];
    this.log(w, `On (${mode === "auto" ? "auto-send" : "ask first"}).`);
    this.save();
    this.look(t.url, true);
    this.start();
  }
  disable(url: string, why = "Off.") {
    const w = this.watches[url];
    if (!w) return;
    // Keep the log (and what was seen) to show; it just stops looking.
    this.log(w, why);
    w.pending = null;
    w.off = true;
    this.save();
  }
  isOn(url: string) {
    const w = this.watches[url];
    return !!w && !w.off;
  }
  setMode(url: string, mode: AutoMode) {
    const w = this.watches[url];
    if (!w) return;
    w.mode = mode;
    this.log(w, mode === "auto" ? "Auto-send." : "Ask first.");
    this.save();
    if (mode === "auto") this.deliver(w);
  }
  setBlock(url: string, block: string) {
    const w = this.watches[url];
    if (w) ((w.block = block), this.save());
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), Math.min(15_000, this.every));
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  private tick() {
    const now = Date.now();
    for (const url of Object.keys(this.watches)) {
      const w = this.watches[url];
      if (!this.isOn(url)) continue;
      if (now - w.lastLook >= this.every) this.look(url);
      else if (w.pending && w.mode === "auto") this.deliver(w);
    }
  }

  /** Look at a PR now. */
  async look(url: string, first = false) {
    const w = this.watches[url];
    if (!w || !this.isOn(url) || this.busy.has(url)) return;
    this.busy.add(url);
    w.lastLook = Date.now();
    try {
      const d = await invoke<Detail>("rex_pr_detail", { server: w.server, path: w.dir, url });
      if (d.error) {
        this.log(w, `Couldn't look: ${clip(d.error, 160)}`);
        return;
      }
      w.number = d.number ?? w.number;
      if (d.state && d.state !== "OPEN") {
        this.disable(url, `Stopped: the PR is ${d.state.toLowerCase()}.`);
        return;
      }
      const t = await invoke<Thread[] | { error: string }>("rex_pr_threads", { server: w.server, path: w.dir, url }).catch(() => [] as Thread[]);
      const threads = Array.isArray(t) ? t : [];
      const found: { key: string; what: string; part: string; base: boolean }[] = [];

      // Failed checks: once per job (a re-run is a new job link).
      for (const c of (d.statusCheckRollup ?? []).filter((c) => FAILED.includes(verdict(c)))) {
        const key = `check:${checkName(c)}:${c.detailsUrl ?? c.targetUrl ?? ""}`;
        if (w.seen.includes(key)) continue;
        let log = "";
        if (runOf(c)) {
          const r = await invoke<{ text?: string }>("rex_pr_check_log", { server: w.server, path: w.dir, url, run: runOf(c) }).catch(() => ({}) as { text?: string });
          log = (r.text ?? "").split("\n").slice(-60).join("\n");
        }
        found.push({ key, what: `CI failure: ${checkName(c)}`, part: `Check failed: ${checkName(c)}${c.detailsUrl ? ` (${c.detailsUrl})` : ""}` + (log ? `\nThe end of its log:\n\`\`\`\n${log}\n\`\`\`` : ""), base: false });
      }
      // Conflicts: once until resolved.
      const conflict = d.mergeable === "CONFLICTING" || d.mergeStateStatus === "DIRTY";
      const ckey = `conflict:${d.headRefName ?? ""}`;
      if (conflict && !w.seen.includes(ckey)) found.push({ key: ckey, what: "merge conflict", part: `The branch ${d.headRefName} has merge conflicts with ${d.baseRefName}: merge or rebase ${d.baseRefName} into it and resolve them.`, base: false });
      if (!conflict && w.seen.includes(ckey)) w.seen = w.seen.filter((k) => k !== ckey);
      // Comments and reviews.
      for (const c of d.comments ?? []) {
        const key = `comment:${c.author?.login}:${c.createdAt}`;
        if (!w.seen.includes(key) && c.body?.trim()) found.push({ key, what: `comment by ${c.author?.login ?? "?"}`, part: `${c.author?.login ?? "?"} commented:\n${c.body.trim()}`, base: true });
      }
      for (const r of d.reviews ?? []) {
        const key = `review:${r.author?.login}:${r.submittedAt}`;
        const ask = r.state === "CHANGES_REQUESTED" || !!r.body?.trim();
        if (!w.seen.includes(key) && ask) found.push({ key, what: `review by ${r.author?.login ?? "?"}`, part: `${r.author?.login ?? "?"} ${r.state === "CHANGES_REQUESTED" ? "requested changes" : "reviewed"}${r.body?.trim() ? `:\n${r.body.trim()}` : "."}`, base: true });
      }
      for (const th of threads.filter((x) => !x.resolved)) {
        for (const c of th.comments) {
          const key = `thread:${c.url || `${th.path}:${th.line}:${c.createdAt}`}`;
          if (w.seen.includes(key)) continue;
          const code = (c.diffHunk ?? "").split("\n").filter((l) => !l.startsWith("@@")).slice(-4).join("\n");
          const loc = `${th.path}${th.line ? `:${th.startLine && th.startLine !== th.line ? `${th.startLine}-` : ""}${th.line}` : ""}`;
          found.push({ key, what: `review comment on ${loc}`, part: `${c.author ?? "?"} on ${loc}:` + (code ? `\n\`\`\`\n${code}\n\`\`\`` : "") + `\n${(c.body ?? "").trim()}`, base: true });
        }
      }
      // When turned on, what was already said counts as seen.
      const fresh = first ? found.filter((f) => !f.base) : found;
      if (first) w.seen.push(...found.filter((f) => f.base).map((f) => f.key));
      if (!fresh.length) return;
      w.seen.push(...fresh.map((f) => f.key));
      const head = `AutoFix for PR #${d.number} “${d.title ?? ""}” (${d.headRefName} → ${d.baseRefName}): ${d.url ?? url}`;
      w.pending = { head, parts: [...(w.pending?.parts ?? []), ...fresh.map((f) => f.part)], what: [...(w.pending?.what ?? []), ...fresh.map((f) => f.what)], at: Date.now() };
      const what = w.pending.what;
      this.log(w, `Found: ${fresh.map((f) => f.what).join("; ")}.`);
      if (w.mode === "ask") notify(`PR #${d.number}: ${what.join("; ")}. Open the PR to send it to Claude.`, "warning", { title: "AutoFix", key: `autofix:${url}`, timeout: 0, action: { label: "Open", run: () => (prs.view = { server: w.server, session: w.session, block: w.block, dir: w.dir, url, blocks: [w.block] }) } });
      else this.deliver(w);
    } catch (e) {
      this.log(w, `Couldn't look: ${clip(`${e}`, 160)}`);
    } finally {
      this.busy.delete(url);
      this.save();
    }
  }

  /** Whether Claude Code in the pane can take a message now: idle (not working, not asking). */
  idle(w: Watch) {
    if (!prs.isClaude(w.server, w.session, w.block)) return false;
    const s = status.get(w.server, w.session, w.block)?.state;
    return !s || s === "idle" || s === "finished";
  }

  /** Auto-send: paste and Enter if Claude is idle and it has been long enough since the last one. */
  private deliver(w: Watch) {
    if (!w.pending || w.mode !== "auto") return;
    if (Date.now() - w.lastSent < this.gap) return;
    if (!this.idle(w)) return;
    this.send(w.url, true);
  }

  /** Paste the waiting message into the Claude pane (and press Enter when `submit`). */
  async send(url: string, submit: boolean, text?: string) {
    const w = this.watches[url];
    if (!w?.pending) return false;
    const msg = text ?? messageOf(w.pending);
    try {
      const items: object[] = [{ paste: msg }];
      if (submit) items.push({ write: "\r" });
      await invoke("rex_input", { server: w.server, sessionId: w.session, blockId: w.block, items });
      this.log(w, `${submit ? "Sent" : "Pasted"} ${w.pending.what.join("; ")}.`);
      w.pending = null;
      w.lastSent = Date.now();
      this.save();
      return true;
    } catch (e) {
      this.log(w, `Couldn't send: ${clip(`${e}`, 160)}`);
      this.save();
      return false;
    }
  }
  dismiss(url: string) {
    const w = this.watches[url];
    if (!w?.pending) return;
    this.log(w, `Dismissed ${w.pending.what.join("; ")}.`);
    w.pending = null;
    this.save();
  }
  /** Tests: forget everything. */
  reset() {
    this.watches = {};
    this.save();
  }
}

/** The message of waiting findings. */
export function messageOf(p: NonNullable<Watch["pending"]>): string {
  return `${p.head}\n\n${p.parts.map((x, i) => `${i + 1}. ${x}`).join("\n\n")}\n\nPlease fix ${p.parts.length > 1 ? "these" : "this"} on the branch and push. Don't merge.`;
}

export const autofix = new AutoFix();
