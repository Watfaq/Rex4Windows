// AutoFix: watches pull requests the user turned it on for (in the PR view),
// and brings what needs fixing to the tab's Claude Code or Codex pane.
//  - Every 30 s per PR while a check runs, else every 60 s (driven from the app's Rust side
//    too, so a minimized window isn't slowed down by the webview's background throttling) (gh where its repository is, read only: rex_pr_detail,
//    rex_pr_threads, rex_pr_check_log), it looks for: checks that failed (with
//    the end of the failed job's log), new comments and reviews (changes
//    requested, or with text), new inline review comments (file:line and the
//    code), and merge conflicts.
//  - Comments, replies and reviews under the user's own account aren't findings, whoever wrote them:
//    the agent posts as the user, so they would only come back to it. (The PR view sends any by hand.)
//  - Each finding is handled once (remembered per PR across restarts): a check once per commit, the
//    same text by the same account once. At most one message goes to the agent per PR every minute
//    (later findings wait and go together), and after `most` in an hour it pauses: its answers
//    may be what brings the next finding.
//  - Sent straight away: pasted into the agent's pane and Enter pressed, only
//    while it can take it (no turn running, not asking a question;
//    background tasks don't count) and its input box has no unsent draft; else
//    it waits (shown in the PR view, with why and Send) and goes then.
//  - Only to the conversation that created the PR (it ran gh pr create: agentAt.ts),
//    or the one in the pane the user picked. Being on its branch or having linked it isn't enough.
//    Its id is kept; right before each send the pane must still be in its session and run that
//    same conversation. Anything that can't be told for certain: nothing is sent.
//  - Not into a pane the user is using (typed in it, sent Claude something or had it in front in
//    the last minutes, presence.ts). Enter is checked to have taken, and pressed again until it has
//    (agentSend.ts); if it never does, the text stays in the box and AutoFix pauses for that PR.
//    (There was an "Ask first" mode; watches saved with it send now too.)
//  - It stops by itself when the PR is merged or closed. It never pushes,
//    comments or changes anything on GitHub. A log per PR says what it did.
import { invoke } from "@tauri-apps/api/core";
import { status } from "./status.svelte";
import { prs } from "./pr.svelte";
import { rex } from "./rex";
import { listen } from "@tauri-apps/api/event";
import { settings } from "./settings.svelte";
import { agentTurn, promptOf, DRAFT } from "./agentReady";
import { agentAt, type AgentNow } from "./agentAt";
import { AGENTS, ANY_AGENT, type AgentId } from "./agents";
import { enterAgain, pasteAndEnter, putInBox } from "./agentSend";
import { lastAt, mark } from "./presence";

export type AutoMode = "auto";
export type Watch = {
  url: string;
  number?: number;
  server: string;
  session: string;
  /** The agent's pane it goes to, and which agent that is (not kept before there was more than Claude Code). */
  block: string;
  agent?: AgentId;
  /** The conversation in that pane when it was turned on: only it gets anything. */
  conv?: string;
  /** Where gh runs. */
  dir: string;
  mode: AutoMode;
  /** Findings already handled (their keys). */
  seen: string[];
  /** Findings waiting to go: for the user (ask), or for the agent to be idle (auto). */
  pending: { head: string; parts: string[]; at: number; what: string[] } | null;
  /** Turned off (or stopped by itself); kept for its log. */
  off?: boolean;
  /** The user picked the pane themself (else it is the pane whose conversation created the PR). */
  picked?: boolean;
  lastSent: number;
  lastLook: number;
  /** When it sent something by itself, in the last hour. */
  sentAt?: number[];
  /** The message is in that pane's input box, but didn't go (the first `n` of what waits). */
  put?: { msg: string; n: number; block: string };
  /** Why it stopped by itself (the pane changed): shown quietly on the PR, never a notice. */
  paused?: string;
  /** A check was running at the last look: looked at more often. */
  running?: boolean;
  /** What is found waits because the user has an unsent draft in the agent's input box. */
  draft?: boolean;
  /** Why what is found waits otherwise (the user is at that pane, its conversation can't be told). */
  hold?: string;
  /** From before conversations were kept, and paused for it: back on by itself once its creator is found. */
  rebind?: boolean;
  log: { at: number; text: string }[];
};

const KEY = "rex4w.autofix";
const LOG_MAX = 50;

type Check = { name?: string; context?: string; workflowName?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string };
type Note = { url?: string; author?: { login?: string }; body?: string; createdAt?: string; submittedAt?: string; state?: string };
type Detail = { error?: string; number?: number; title?: string; state?: string; headRefName?: string; headRefOid?: string; baseRefName?: string; url?: string; statusCheckRollup?: Check[]; comments?: Note[]; reviews?: Note[]; mergeable?: string; mergeStateStatus?: string };
type Thread = { path: string; line?: number | null; startLine?: number | null; resolved: boolean; outdated: boolean; comments: { author?: string; body?: string; createdAt?: string; diffHunk?: string; url?: string }[] };

const FAILED = ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];
const RUNNING = ["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "EXPECTED", "REQUESTED"];
const verdict = (c: Check) => (c.conclusion || c.state || c.status || "").toUpperCase();
const runOf = (c: Check) => Number(/\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? c.targetUrl ?? "")?.[1] ?? 0);
const checkName = (c: Check) => `${c.workflowName ? `${c.workflowName} / ` : ""}${c.name ?? c.context ?? "check"}`;
/** A short number for a text. */
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.codePointAt(0)!) | 0, 7).toString(36);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

/** A comment's own key, by its account and text. */
const textKey = (f: { by?: string; text?: string }) => (f.text ? [`text:${f.by ?? ""}:${hash(f.text)}`] : []);

class AutoFix {
  watches = $state<Record<string, Watch>>({});
  /** How often each PR is looked at, and the least time between two messages to the agent (ms). Tests shorten them. */
  /** How often a PR is looked at: `every`, or `everyRunning` while one of its checks runs. */
  every = 60_000;
  everyRunning = 30_000;
  gap = 60_000;
  /** Messages by itself within an hour, per PR; then it pauses. */
  most = 6;
  /** How long the user must have been away from a pane before something goes there by itself. */
  away = 5 * 60_000;
  /** What tells which conversation runs in a pane (tests put another in). */
  at = agentAt;
  private unlisten: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = new Set<string>();
  private sending = new Set<string>();
  private delivering = new Set<string>();

  constructor() {
    try {
      this.watches = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      for (const w of Object.values(this.watches)) {
        w.mode = "auto";
        // Bound to a pane by its branch or a mere link, before: not trusted any more.
        if (!w.off && !w.conv) {
          w.off = true;
          w.rebind = !w.picked;
          w.paused = "it isn't known which conversation it was for";
        }
      }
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

  /** Turn AutoFix on for a PR, sending to the conversation now in the given pane. What is
   * already there counts as seen, except failed checks and conflicts (those are what it is for);
   * after a pause, what was seen and still waits is kept. */
  enable(t: { url: string; number?: number; server: string; session: string; block: string; dir: string; picked?: boolean; conv?: string }) {
    const was = this.watches[t.url];
    const keep = !!was?.paused;
    this.watches[t.url] = { ...t, mode: "auto", seen: keep ? was.seen : [], pending: keep ? was.pending : null, put: keep ? was.put : undefined, lastSent: 0, lastLook: 0, log: was?.log ?? [] };
    delete this.asks[t.url];
    const w = this.watches[t.url];
    w.agent = prs.agentOf(w.server, w.session, w.block)?.id;
    this.log(w, `On, to ${this.where(w)}.`);
    this.save();
    if (!t.conv) void this.bind(w);
    this.look(t.url, !keep);
    this.start();
  }
  /** Keep the conversation that is in the watch's pane now (a few tries, as it was just picked). */
  private async bind(w: Watch) {
    const block = w.block;
    for (let i = 0; i < 4; i++) {
      if (i) await new Promise((r) => setTimeout(r, 3000));
      if (w.conv || w.block !== block || !this.isOn(w.url)) return;
      const c = await this.at(w.server, w.session, block);
      if (!c || w.block !== block) continue;
      w.conv = c.id;
      w.hold = undefined;
      return this.save();
    }
  }
  disable(url: string, why = "Off.") {
    const w = this.watches[url];
    if (!w) return;
    // Keep the log (and what was seen) to show; it just stops looking.
    this.log(w, why);
    w.pending = null;
    w.put = undefined;
    w.off = true;
    this.save();
  }
  isOn(url: string) {
    const w = this.watches[url];
    return !!w && !w.off;
  }
  /** Which pane a PR's AutoFix goes to, among the agents' panes of the session (every tab):
   * the one whose conversation created the PR, if there is exactly one (being on its branch or
   * having linked it doesn't count); else the only agent's pane, if `tab` (the tab it was turned on
   * from) has exactly one. Otherwise the user picks (`ask`; `several`: more than one created it);
   * never the focused or active pane by default. */
  async choose(server: string, session: string, url: string, tab: string[]): Promise<{ block: string; picked?: boolean; conv?: string } | { ask: string[]; several?: boolean } | { none: true }> {
    const all = await rex
      .call<{ blocks: { block_id: string }[] }>(server, "session.list_blocks", { session_id: session })
      .then((r) => (r.blocks ?? []).map((b) => b.block_id))
      .catch(() => tab);
    const panes = [...new Set([...tab, ...all])].filter((b) => prs.agentOf(server, session, b));
    if (!panes.length) return { none: true };
    const now = await Promise.all(panes.map(async (b) => [b, await this.at(server, session, b, 30_000)] as const));
    const owners = now.filter(([, c]) => c?.created.includes(url));
    if (owners.length === 1) return { block: owners[0][0], conv: owners[0][1]!.id };
    if (owners.length) return { ask: owners.map(([b]) => b), several: true };
    const inTab = panes.filter((b) => tab.includes(b));
    if (inTab.length === 1 && panes.length === 1) return { block: inTab[0], picked: true, conv: now[0][1]?.id };
    return { ask: panes };
  }
  /** Setting autofix.auto: AutoFix on by itself for the user's own open PRs of a session's
   * agent panes whose conversation created them. A PR AutoFix was ever on for (turned off
   * since, or stopped) is left alone; when several conversations created it, the user is asked
   * once, in the PR view. Others' PRs never. */
  private offered = new Set<string>();
  /** PRs AutoFix would go on for by itself, but which agent's pane isn't clear: the panes to pick from. */
  asks = $state<Record<string, string[]>>({});
  private choosing = new Set<string>();
  async autoOn(server: string, session: string, blocks: string[]) {
    if (!settings["autofix.auto"]) return;
    const me = prs.me[server];
    if (me === undefined) {
      const d = blocks.map((b) => prs.dirOf(server, session, b)).find(Boolean);
      if (d) void prs.whoAmI(server, d);
      return;
    }
    if (!me) return;
    for (const p of prs.ofPanes(server, session, blocks)) {
      const url = p.pr.url;
      if (p.why === "mentioned" || p.pr.state !== "OPEN" || p.pr.author !== me) continue;
      const was = this.watches[url];
      if ((was && !was.rebind) || this.offered.has(url) || this.choosing.has(url)) continue;
      this.choosing.add(url);
      try {
        const c = await this.choose(server, session, url, blocks);
        if ("block" in c && !c.picked) {
          const dir = prs.dirOf(server, session, c.block) ?? "~";
          this.enable({ url, number: p.pr.number, server, session, block: c.block, dir, conv: c.conv });
        } else if ("ask" in c && c.several) {
          // Several panes' conversations created it (a copied conversation): which one is the user's call.
          // Said quietly: a mark on the PR, the panes to pick from in the PR view. No notice.
          this.offered.add(url);
          this.asks[url] = c.ask;
        }
        // Otherwise (not known yet, or no pane of its own): again later.
      } finally {
        this.choosing.delete(url);
      }
    }
  }
  /** The user picked the pane it goes to. */
  async setBlock(url: string, block: string) {
    const w = this.watches[url];
    if (!w || w.block === block) return;
    w.block = block;
    w.picked = true;
    w.agent = prs.agentOf(w.server, w.session, block)?.id;
    w.conv = undefined;
    this.log(w, `To ${this.where(w)} (picked).`);
    this.save();
    const c = await this.at(w.server, w.session, block);
    if (c && w.block === block) w.conv = c.id;
    this.save();
  }
  /** What the agent it goes to is called. */
  nameOf(w: Watch) {
    return (prs.agentOf(w.server, w.session, w.block) ?? AGENTS[w.agent ?? "claude"]).name;
  }
  /** "session · pane", for the log and the PR view. */
  where(w: { server: string; session: string; block: string }) {
    const d = status.describe(w.server, w.session, w.block);
    return `${d.session} · ${d.block}`;
  }
  /** Does the pane still run the conversation this PR is for? If not, why (`gone`: for good, so it
   * pauses); when it can't be told for certain, why it waits (`unsure`). Asked afresh each time. */
  async check(w: Watch): Promise<{ now: AgentNow } | { gone: string } | { unsure: string }> {
    const blocks = await rex
      .call<{ blocks: { block_id: string }[] }>(w.server, "session.list_blocks", { session_id: w.session })
      .then((r) => (r.blocks ?? []).map((b) => b.block_id))
      .catch(() => null);
    if (!blocks) return { unsure: "its session can't be read now" };
    if (!blocks.includes(w.block)) return { gone: `its pane (${this.where(w)}) is gone from that session` };
    if (!prs.agentOf(w.server, w.session, w.block)) return { gone: `${this.nameOf(w)} isn't running in ${this.where(w)} any more` };
    const now = await this.at(w.server, w.session, w.block);
    if (!now) return { unsure: "which conversation is in that pane can't be told for certain now" };
    if (!w.conv) return { unsure: "which conversation it is for isn't known (turn AutoFix off and on again)" };
    if (now.id !== w.conv) return { gone: `another conversation is open in ${this.where(w)} now` };
    if (!w.picked && !now.created.includes(w.url)) return { gone: `the conversation in ${this.where(w)} didn't create this PR` };
    return { now };
  }
  /** Why what was found waits: said in the PR view, once in the log. */
  private holdFor(w: Watch, why: string) {
    if (w.hold !== why) this.log(w, `Not sent yet: ${why}.`);
    w.hold = why;
    this.save();
  }
  /** Stop sending and say so: never to another pane instead. */
  pause(w: Watch, why: string) {
    this.log(w, `Paused: ${why}.`);
    w.off = true;
    w.paused = why;
    this.save();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), Math.min(10_000, this.every));
    // A heartbeat from Rust every 10 s: timers in a hidden or minimized webview are slowed to
    // once a minute by the browser; events from the app are not.
    void listen("rex-heartbeat", () => this.tick()).then((f) => (this.timer ? (this.unlisten = f) : f()));
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unlisten?.();
    this.unlisten = null;
  }
  private tick() {
    const now = Date.now();
    void mark();
    for (const url of Object.keys(this.watches)) {
      const w = this.watches[url];
      if (!this.isOn(url)) continue;
      if (now - w.lastLook >= (w.running ? Math.min(this.everyRunning, this.every) : this.every)) this.look(url);
      else if (w.pending) this.deliver(w);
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
      w.running = (d.statusCheckRollup ?? []).some((c) => RUNNING.includes(verdict(c)) || (!!c.status && c.status.toUpperCase() !== "COMPLETED" && !c.conclusion));
      if (d.state && d.state !== "OPEN") {
        this.disable(url, `Stopped: the PR is ${d.state.toLowerCase()}.`);
        return;
      }
      const t = await invoke<Thread[] | { error: string }>("rex_pr_threads", { server: w.server, path: w.dir, url }).catch(() => [] as Thread[]);
      const threads = Array.isArray(t) ? t : [];
      const found: { key: string; what: string; part: string; base: boolean; by?: string; text?: string }[] = [];

      // Failed checks: once per commit (a re-run that fails again says nothing new).
      for (const c of (d.statusCheckRollup ?? []).filter((c) => FAILED.includes(verdict(c)))) {
        const job = `check:${checkName(c)}:${c.detailsUrl ?? c.targetUrl ?? ""}`;
        const key = d.headRefOid ? `check:${checkName(c)}@${d.headRefOid}` : job;
        if (w.seen.includes(key) || w.seen.includes(job) || found.some((f) => f.key === key)) continue;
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
        if (!w.seen.includes(key) && c.body?.trim()) found.push({ key, what: `comment by ${c.author?.login ?? "?"}`, part: `${c.author?.login ?? "?"} commented:\n${c.body.trim()}`, base: true, by: c.author?.login, text: c.body.trim() });
      }
      for (const r of d.reviews ?? []) {
        const key = `review:${r.author?.login}:${r.submittedAt}`;
        const ask = r.state === "CHANGES_REQUESTED" || !!r.body?.trim();
        if (!w.seen.includes(key) && ask) found.push({ key, what: `review by ${r.author?.login ?? "?"}`, part: `${r.author?.login ?? "?"} ${r.state === "CHANGES_REQUESTED" ? "requested changes" : "reviewed"}${r.body?.trim() ? `:\n${r.body.trim()}` : "."}`, base: true, by: r.author?.login, text: r.body?.trim() });
      }
      for (const th of threads.filter((x) => !x.resolved)) {
        for (const c of th.comments) {
          const key = `thread:${c.url || `${th.path}:${th.line}:${c.createdAt}`}`;
          if (w.seen.includes(key)) continue;
          const code = (c.diffHunk ?? "").split("\n").filter((l) => !l.startsWith("@@")).slice(-4).join("\n");
          const loc = `${th.path}${th.line ? `:${th.startLine && th.startLine !== th.line ? `${th.startLine}-` : ""}${th.line}` : ""}`;
          found.push({ key, what: `review comment on ${loc}`, part: `${c.author ?? "?"} on ${loc}:` + (code ? `\n\`\`\`\n${code}\n\`\`\`` : "") + `\n${(c.body ?? "").trim()}`, base: true, by: c.author, text: `${loc} ${(c.body ?? "").trim()}` });
        }
      }
      // When turned on, what was already said counts as seen.
      const fresh = first ? found.filter((f) => !f.base) : await this.othersNew(w, found);
      if (first) w.seen.push(...found.filter((f) => f.base).flatMap((f) => [f.key, ...textKey(f)]));
      if (!fresh.length) return;
      w.seen.push(...fresh.flatMap((f) => [f.key, ...textKey(f)]));
      const head = `AutoFix for PR #${d.number} “${d.title ?? ""}” (${d.headRefName} → ${d.baseRefName}): ${d.url ?? url}`;
      w.pending = { head, parts: [...(w.pending?.parts ?? []), ...fresh.map((f) => f.part)], what: [...(w.pending?.what ?? []), ...fresh.map((f) => f.what)], at: Date.now() };
      this.log(w, `Found: ${fresh.map((f) => f.what).join("; ")}.`);
      // Sent when the agent is idle; till then the PR shows it (no notice).
      this.deliver(w);
    } catch (e) {
      this.log(w, `Couldn't look: ${clip(`${e}`, 160)}`);
    } finally {
      this.busy.delete(url);
      this.save();
    }
  }

  /** `found` without what is under the user's own account (their words and what an agent posted as
   * them), and without a text the same account already posted. While it isn't known whose account
   * that is, comments are left for the next look. */
  private async othersNew<F extends { key: string; what: string; base: boolean; by?: string; text?: string }>(w: Watch, found: F[]): Promise<F[]> {
    if (!found.some((f) => f.base)) return found;
    if (!prs.me[w.server]) await prs.whoAmI(w.server, w.dir);
    const me = prs.me[w.server]?.toLowerCase();
    const known = found.filter((f) => !f.base || me);
    const own = known.filter((f) => f.base && f.by?.toLowerCase() === me);
    w.seen.push(...own.map((f) => f.key));
    if (own.length) this.log(w, `Left out, from your own account: ${own.map((f) => f.what).join("; ")}.`);
    const texts = new Set(w.seen);
    return known.filter((f) => {
      if (own.includes(f)) return false;
      const [k] = textKey(f);
      if (!k) return true;
      if (texts.has(k)) return w.seen.push(f.key), false;
      texts.add(k);
      return true;
    });
  }

  /** Auto-send: paste and Enter if the agent can take it and it has been long enough since the last one. */
  private async deliver(w: Watch) {
    if (!w.pending || this.delivering.has(w.url)) return;
    if (Date.now() - w.lastSent < this.gap) return;
    w.sentAt = (w.sentAt ?? []).filter((t) => Date.now() - t < 3600_000);
    if (w.sentAt.length >= this.most) return this.pause(w, `it has sent ${w.sentAt.length} messages within an hour; turn it on again to go on`);
    this.delivering.add(w.url);
    try {
      // While the user is at that pane, not even looked at further.
      if (await this.here(w)) return;
      if (prs.agentOf(w.server, w.session, w.block) && (await agentTurn(w)) !== "ready") {
        w.hold = undefined;
        return;
      }
      // Turned off, sent or dismissed meanwhile.
      if (w.pending && this.isOn(w.url)) await this.send(w.url, true, undefined, true);
    } catch {
      // Not readable now: at the next tick.
    } finally {
      this.delivering.delete(w.url);
    }
  }

  /** Whether the user is, or was a moment ago, at the watch's pane (then it waits). */
  private async here(w: Watch, typed = 0): Promise<boolean> {
    const last = Math.max(typed, await lastAt(w.block));
    if (!last || Date.now() - last >= this.away) return false;
    this.holdFor(w, "you were using that pane just now; it goes once you have left it alone for a few minutes");
    return true;
  }

  /** Paste the waiting message into the agent's pane (and press Enter when `submit`). `auto`: by
   * itself, so not while the user is at that pane. */
  async send(url: string, submit: boolean, text?: string, auto = false) {
    const w = this.watches[url];
    if (!w?.pending || this.sending.has(url)) return false;
    // Held through the whole send, so two can't overlap.
    this.sending.add(url);
    try {
      // Only into the conversation it is for: checked again right before.
      const c = await this.check(w);
      if ("unsure" in c) {
        this.holdFor(w, c.unsure);
        return false;
      }
      if ("gone" in c) {
        this.pause(w, c.gone);
        return false;
      }
      if (auto && (await this.here(w, c.now.typed))) return false;
      const pane = { server: w.server, session: w.session, block: w.block };
      // Still in the box from before: only Enter, never a second time. Gone from it: the user sent it.
      if (submit && w.put?.block === w.block) {
        const put = w.put;
        const r = await enterAgain(pane, put.msg);
        if (r === "busy") {
          this.holdFor(w, "what AutoFix wrote in its input box is there with something else, or the box isn't on its screen now");
          return false;
        }
        if (r === "left") {
          this.pause(w, this.unsent(w));
          return false;
        }
        this.sentOff(w, put.n, r === "gone" ? "No longer in its input box, so taken as sent" : "Sent", auto);
        // It had paused for this.
        if (w.paused) this.resume(w);
        return true;
      }
      // Text the user typed there and hasn't sent would go along with it: wait (said in the PR view).
      const box = await promptOf(w);
      if (submit && !box) {
        this.holdFor(w, `${this.nameOf(w)}'s input box isn't on its screen now`);
        return false;
      }
      const draft = submit && !!box?.text;
      if (draft && !w.draft) this.log(w, `Not sent yet: ${DRAFT}. It goes when the box is empty.`);
      w.draft = draft;
      w.hold = undefined;
      if (draft) {
        this.save();
        return false;
      }
      // Dismissed, or turned off, meanwhile.
      const p = w.pending;
      if (!p || (auto && !this.isOn(url))) return false;
      const [n, msg] = [p.parts.length, text ?? messageOf(p)];
      if (submit) {
        // This pane to the end, also if another is picked meanwhile.
        const r = await pasteAndEnter(pane, msg);
        if (r === "busy") return false;
        if (r !== "sent") {
          if (r === "left") w.put = { msg, n, block: pane.block };
          this.pause(w, r === "left" ? this.unsent(w) : `what AutoFix wrote to ${this.where(w)} didn't show up in its input box`);
          return false;
        }
      } else await putInBox(pane, msg);
      this.sentOff(w, n, submit ? "Sent" : "Pasted", auto);
      return true;
    } catch (e) {
      this.log(w, `Couldn't send: ${clip(`${e}`, 160)}`);
      this.save();
      return false;
    } finally {
      this.sending.delete(url);
    }
  }
  /** What was written there goes nowhere by itself any more: why, for the PR view. */
  private unsent(w: Watch) {
    return `written in the input box of ${this.where(w)}, but not sent: Enter didn't take. It is still there; press Enter there, or Send here`;
  }
  /** The first `n` of what waited are done. What was found meanwhile stays for the next one. */
  private sentOff(w: Watch, n: number, how: string, auto: boolean) {
    const p = w.pending;
    this.log(w, `${how} ${p?.what.slice(0, n).join("; ") ?? ""}.`);
    w.pending = p && p.parts.length > n ? { ...p, parts: p.parts.slice(n), what: p.what.slice(n) } : null;
    w.put = undefined;
    w.hold = undefined;
    w.draft = false;
    w.lastSent = Date.now();
    if (auto) w.sentAt = [...(w.sentAt ?? []), Date.now()];
    this.save();
  }
  private resume(w: Watch) {
    w.off = false;
    w.paused = undefined;
    this.log(w, "On again.");
    this.save();
    this.start();
  }
  dismiss(url: string) {
    const w = this.watches[url];
    if (!w?.pending) return;
    this.log(w, `Dismissed ${w.pending.what.join("; ")}.`);
    w.pending = null;
    w.put = undefined;
    w.draft = false;
    w.hold = undefined;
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

/** Why AutoFix can't be turned on where no agent runs, and what is asked when it isn't clear which. */
export const NO_PANE = `No ${ANY_AGENT} pane in this session: start one in one of its panes (it is found by its process or its status), then turn AutoFix on.`;
export const WHICH_PANE = "Which conversation works on this PR? AutoFix sends only there:";

export const autofix = new AutoFix();
