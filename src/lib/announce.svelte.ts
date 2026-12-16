// Send one message to many panes: this session, every session of this server, or every
// connected server. Coding agent panes only (Claude Code and Codex, the default; known the way AutoFix knows them:
// the program in the pane, or the app its status reports, so idle ones in WSL and over ssh
// too) or every terminal pane. The panes are listed first and each can be left out; the
// message goes as text and Enter (as AutoFix sends it). A Claude Code in the middle of a turn
// or asking a question is not interrupted: its message waits until it can take it (cancellable).
// Background tasks don't count as busy. With `force` (or "Send now" on a waiting one) a running
// turn is interrupted with Esc first; a question is never answered that way.
// Where the user has unsent text in the input box nothing is sent: it would go along with it.
import { sendMessage } from "./termText";
import { pasteAndEnter } from "./agentSend";
import { agentTurn, hasDraft, DRAFT } from "./agentReady";
import { toRexKey } from "./keys";
import { rex } from "./rex";
import { status, STATE_TEXT, type ProgState } from "./status.svelte";
import { procs } from "./procinfo.svelte";
import type { Agent } from "./agents";
import { prs } from "./pr.svelte";
import { notify } from "./notify.svelte";

export type Scope = "session" | "server" | "all";
export type Place = { server: string; label: string; sessions: { session_id: string; label: string }[] };
export type Result = "sent" | "queued" | "skipped" | "failed" | "cancelled";
export type Target = {
  server: string;
  serverLabel: string;
  session: string;
  sessionLabel: string;
  block: string;
  pane: string;
  /** A coding agent with an input box runs there (Claude Code or Codex: `agent`). */
  claude: boolean;
  agent?: Agent | null;
  state: ProgState;
  /** Claude Code can take a message though its background tasks still run. */
  background?: boolean;
  /** Waits because it is asking something: only the user answers that, never an Esc from here. */
  asking?: boolean;
  on: boolean;
  result?: Result;
  why?: string;
};

export const DEFAULT_MESSAGE = "Please re-read your memory and instruction files (CLAUDE.md, AGENTS.md) now; they were just updated.";

const key = (t: { server: string; session: string; block: string }) => `${t.server}|${t.session}|${t.block}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether a pane can take a message now; a terminal without an agent always can. */
async function look(t: Target) {
  if (t.claude && prs.agentOf(t.server, t.session, t.block)) return agentTurn(t);
  await status.loadBlock(t.server, t.session, t.block);
  return "ready" as const;
}

class Announce {
  /** Messages waiting for a busy Claude Code: `server|session|block` → the target and its text. */
  queue = $state<Record<string, { t: Target; text: string }>>({});
  private timer: ReturnType<typeof setInterval> | undefined;
  /** Being interrupted now (the queue leaves them alone). */
  private forcing = new Set<string>();
  /** Longest wait for a turn to stop after Esc (ms). */
  stopWithin = 8000;

  /** The terminal panes in the places (Claude Code ones only with `claudeOnly`). */
  async gather(places: Place[], claudeOnly: boolean): Promise<Target[]> {
    const found: Target[] = [];
    await Promise.all(
      places.flatMap((p) =>
        p.sessions.map(async (s) => {
          const r = await rex
            .call<{ blocks: { block_id: string; label: string; creator_name?: string }[] }>(p.server, "session.list_blocks", { session_id: s.session_id })
            .catch(() => null);
          const blocks = (r?.blocks ?? []).filter((b) => (b.creator_name ?? "").startsWith("com.superlogical.terminal"));
          for (const b of blocks) {
            status.labels[key({ server: p.server, session: s.session_id, block: b.block_id })] ??= b.label;
            procs.ensure(p.server, s.session_id, b.block_id);
            found.push({ server: p.server, serverLabel: p.label, session: s.session_id, sessionLabel: s.label, block: b.block_id, pane: b.label || b.block_id.slice(-6), claude: false, state: "idle", on: true });
          }
          await Promise.all(blocks.map((b) => status.loadBlock(p.server, s.session_id, b.block_id)));
        }),
      ),
    );
    // The programs in the panes, read once (a moment for each).
    for (let i = 0; i < 30 && found.some((t) => procs.get(t.server, t.session, t.block)?.fg === undefined); i++) await sleep(100);
    for (const t of found) {
      t.agent = prs.agentOf(t.server, t.session, t.block);
      t.claude = !!t.agent;
      t.state = status.get(t.server, t.session, t.block)?.state ?? "idle";
    }
    await Promise.all(
      found.map(async (t) => {
        if (!t.claude || t.state !== "working" || (await look(t)) !== "ready") return;
        t.state = "idle";
        t.background = true;
      }),
    );
    for (const t of found) {
      const title = procs.get(t.server, t.session, t.block)?.title;
      if (title) t.pane = `${t.pane} · ${title.replace(/^[^\p{L}\p{N}]+/u, "")}`;
      if (this.queue[key(t)]) t.result = "queued";
    }
    const list = claudeOnly ? found.filter((t) => t.claude) : found;
    return list.sort((a, b) => a.serverLabel.localeCompare(b.serverLabel) || a.sessionLabel.localeCompare(b.sessionLabel) || a.pane.localeCompare(b.pane));
  }

  /** Text and Enter into one pane: only if it still is there (and still Claude Code when it was). */
  private async deliver(t: Target, text: string): Promise<Result> {
    const r = await rex.call<{ blocks: { block_id: string }[] }>(t.server, "session.list_blocks", { session_id: t.session }).catch(() => null);
    if (!r?.blocks?.some((b) => b.block_id === t.block)) return this.fail(t, "the pane is gone");
    if (t.claude && prs.agentOf(t.server, t.session, t.block)?.id !== t.agent?.id) return this.fail(t, `${t.agent?.name ?? "The agent"} isn't running there any more`);
    try {
      if (t.claude) {
        if (await hasDraft(t)) return this.skip(t);
        const r = await pasteAndEnter({ server: t.server, session: t.session, block: t.block }, text, { turn: true });
        if (r === "busy") return this.skip(t, "its input box can't take it now");
        if (r === "left") return this.fail(t, "it is in its input box, but Enter didn't take; press Enter there");
        if (r === "unseen") return this.fail(t, "it didn't show up in its input box");
      } else await sendMessage(t.server, t.session, t.block, text);
      t.result = "sent";
      t.why = undefined;
      return "sent";
    } catch (e) {
      return this.fail(t, `${e}`.slice(0, 160));
    }
  }
  private fail(t: Target, why: string): Result {
    t.result = "failed";
    t.why = why;
    return "failed";
  }

  private skip(t: Target, why = DRAFT): Result {
    t.result = "skipped";
    t.why = why;
    return "skipped";
  }

  private waits(t: Target, at: "working" | "asking") {
    t.asking = at === "asking";
    t.why = t.asking ? "it is asking you something" : undefined;
  }

  /** Stop the running turn with Esc, then send. Null when it wasn't stopped (nothing sent). */
  private async interrupt(t: Target, text: string): Promise<Result | null> {
    if (await hasDraft(t)) return this.skip(t, `${DRAFT} (not interrupted)`);
    const key = toRexKey(new KeyboardEvent("keydown", { key: "Escape", code: "Escape" }));
    // Once: a second Esc at an empty box opens Claude Code's rewind.
    await rex.call(t.server, "block.event", { session_id: t.session, block_id: t.block, event: { type: "key", payload: key } });
    const until = Date.now() + this.stopWithin;
    while (Date.now() < until) {
      await sleep(400);
      const now = await look(t);
      if (now === "asking") {
        this.waits(t, now);
        return null;
      }
      if (now !== "ready") continue;
      await sleep(300);
      // Claude Code puts a message it hadn't started on back into the box.
      if (await hasDraft(t)) return this.skip(t, "interrupted, but there is text in its input box now");
      return this.deliver(t, text);
    }
    return null;
  }

  /** Now: at once when it can take it, else (`force`) after interrupting its turn. Null: it has to wait. */
  private async now(t: Target, text: string, force: boolean): Promise<Result | null> {
    const at = await look(t);
    if (at === "ready") return this.deliver(t, text);
    this.waits(t, at);
    if (at === "asking" || !force) return null;
    const r = await this.interrupt(t, text).catch((e) => this.fail(t, `${e}`.slice(0, 160)));
    if (!r && !t.asking) t.why = "it didn't stop after Esc";
    return r;
  }

  /** "Send now" on a waiting one: interrupt it. */
  async sendNow(t: Target) {
    const k = key(t);
    const q = this.queue[k];
    if (!q || this.forcing.has(k)) return;
    this.forcing.add(k);
    try {
      if (await this.now(q.t, q.text, true)) delete this.queue[k];
    } finally {
      this.forcing.delete(k);
    }
  }

  /** Send to every target that is on: now, or once Claude Code can take it; `force`: a running
   * turn is interrupted instead of waited for. */
  async send(targets: Target[], text: string, force = false) {
    const counts: Record<Result, number> = { sent: 0, queued: 0, skipped: 0, failed: 0, cancelled: 0 };
    await Promise.all(
      targets
        .filter((t) => t.on)
        .map(async (t) => {
          const r = await this.now(t, text, force);
          if (r) return void counts[r]++;
          t.result = "queued";
          this.queue[key(t)] = { t, text };
          counts.queued++;
        }),
    );
    if (Object.keys(this.queue).length) this.watch();
    return counts;
  }

  /** Drop a waiting message (one pane, or all of them). */
  cancel(t?: { server: string; session: string; block: string }) {
    for (const k of t ? [key(t)] : Object.keys(this.queue)) {
      const q = this.queue[k];
      if (!q) continue;
      q.t.result = "cancelled";
      delete this.queue[k];
    }
  }

  /** Every 2 s: waiting messages go to Claude Code panes that can take them now. */
  private watch() {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      const waiting = Object.entries(this.queue);
      if (!waiting.length) {
        clearInterval(this.timer);
        this.timer = undefined;
        return;
      }
      for (const [k, { t, text }] of waiting) {
        if (this.forcing.has(k)) continue;
        const at = await look(t);
        if (at !== "ready") {
          if (!!t.asking !== (at === "asking")) this.waits(t, at);
          continue;
        }
        // Cancelled or being sent by "Send now" meanwhile.
        if (!this.queue[k] || this.forcing.has(k)) continue;
        delete this.queue[k];
        const r = await this.deliver(t, text);
        const where = `${t.sessionLabel} · ${t.pane}`;
        if (r === "sent") notify(`Sent to ${where} (it was busy until now).`, "success", { title: "Broadcast", key: `announce:${k}` });
        else notify(`Not sent to ${where}: ${t.why}.`, "warning", { title: "Broadcast", key: `announce:${k}` });
      }
    }, 2000);
  }

  stateText(t: Target) {
    return t.background ? "idle, background tasks running" : STATE_TEXT[t.state];
  }
}

export const announce = new Announce();
