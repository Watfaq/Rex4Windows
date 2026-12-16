// Which pane runs which session of an agent's usage, the same for each agent (claude.svelte.ts and
// codex.svelte.ts say what sessions there are).
//
// Panes are matched to sessions by folder: a pane the agent runs in gets the most recently active
// session whose cwd is the program's folder. Several of its panes in one folder get the sessions in
// order of recent activity.
import { agentPanes, type AgentId } from "../agents";

export type Totals = { input: number; output: number; cache_read: number; cache_write: number; cost: number; messages: number };
/** What is known of a session whichever agent it is of. */
export type AgentSession = { id: string; cwd: string; model: string; last: number; totals: Totals; today: Totals };
/** A session and the pane it runs in, if it does. */
export type URow = { server: string; s: AgentSession; pane: { session: string; block: string } | null };

/** Paths compare without case on Windows-style paths, and without a trailing separator. */
export function normPath(p: string | undefined | null): string {
  if (!p) return "";
  let s = p.replace(/[\\/]+$/, "");
  if (/^[A-Za-z]:/.test(s) || s.includes("\\")) s = s.replace(/\//g, "\\").toLowerCase();
  return s;
}

/**
 * Pair panes with sessions: within one folder, panes (in key order) get the
 * sessions active most recently. `panes`: key → cwd.
 */
export function matchPanes<S extends { cwd: string; last: number }>(panes: { key: string; cwd: string }[], sessions: S[]): Record<string, S> {
  const byCwd = new Map<string, string[]>();
  for (const p of [...panes].sort((a, b) => a.key.localeCompare(b.key))) {
    const c = normPath(p.cwd);
    if (!c) continue;
    byCwd.set(c, [...(byCwd.get(c) ?? []), p.key]);
  }
  const out: Record<string, S> = {};
  for (const [cwd, keys] of byCwd) {
    const cands = sessions.filter((s) => normPath(s.cwd) === cwd).sort((a, b) => b.last - a.last);
    keys.forEach((k, i) => cands[i] && (out[k] = cands[i]));
  }
  return out;
}

export abstract class AgentUsage<S extends AgentSession> {
  abstract readonly agent: AgentId;
  /** The sessions of one machine. */
  abstract sessionsOf(server: string): S[];
  /** The machines it was used on lately. */
  abstract get used(): string[];
  /** Whether a pane can be running the session (not a script's). */
  protected inPane(_: S) {
    return true;
  }

  /** server|session|block → the session it runs. */
  matches(server: string): Record<string, S> {
    const sessions = this.sessionsOf(server).filter((s) => this.inPane(s));
    return sessions.length ? matchPanes(agentPanes(server, this.agent), sessions) : {};
  }

  pane(server: string, session: string, block: string): S | null {
    return this.matches(server)[`${server}|${session}|${block}`] ?? null;
  }

  /** Every session on every machine, with the pane it runs in. */
  get rows(): URow[] {
    return this.used.flatMap((server) => {
      const panes = new Map(Object.entries(this.matches(server)).map(([key, s]) => [s.id, { session: key.split("|")[1], block: key.split("|")[2] }]));
      return this.sessionsOf(server).map((s) => ({ server, s, pane: panes.get(s.id) ?? null }));
    });
  }
}
