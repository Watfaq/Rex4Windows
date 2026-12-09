// Claude Code usage per server from its transcripts (usage_claude in
// src-tauri/src/usage/claude.rs), and which pane runs which Claude Code
// session.
//
// Panes are matched to transcripts by folder: a pane whose foreground program
// is Claude Code (process name claude, or a node script from the
// @anthropic-ai/claude-code package, or a program status from Claude) gets
// the most recently active session whose cwd is the program's folder. Several
// Claude panes in one folder get the sessions in order of recent activity.
import { invoke } from "@tauri-apps/api/core";
import type { ServerInfo } from "../rex";
import { procs, progName, type Proc } from "../procinfo.svelte";
import { status as progs } from "../status.svelte";
import { poll, ticker } from "./poll.svelte";
import { usageCapable } from "./resources.svelte";
import { parseResetText, tokensOf } from "./format";

export type Totals = { input: number; output: number; cache_read: number; cache_write: number; cost: number; messages: number };
export type UWindow = { start: number; end: number; active: boolean; first: number; last: number; totals: Totals };
export type USession = { id: string; cwd: string; file: string; first: number; last: number; model: string; totals: Totals; today: Totals; window: Totals; pr?: { number: number; url: string } };
export type ULimit = { ts: number; text: string; kind: string; reset_ms: number | null; session: string };
export type Account = { uuid: string; email: string };
export type Summary = {
  now: number;
  account: Account | null;
  today: Totals;
  week: Totals;
  block: UWindow | null;
  weekly: UWindow | null;
  sessions: USession[];
  models: { model: string; today: Totals; week: Totals }[];
  limits: ULimit[];
  hours: number[];
  files: number;
  records: number;
  bytes_read: number;
  lines: number;
  scans: number;
  error: string | null;
  root: string;
};
export type HostUsage = { sum?: Summary; error?: string };
/** One host's share of an account's usage. */
export type HostShare = { server: string; today: Totals; week: Totals; block: Totals; weekly: Totals };
/**
 * Usage of one Claude account, merged over every connected host signed in to
 * it (usage_claude_account). The 5-hour and weekly quotas are the account's,
 * so the windows come from here, not from one host.
 */
export type AccountUsage = {
  account: Account | null;
  now: number;
  today: Totals;
  week: Totals;
  block: UWindow | null;
  weekly: UWindow | null;
  models: { model: string; today: Totals; week: Totals }[];
  limits: ULimit[];
  hours: number[];
  hosts: HostShare[];
};

/** A quota window as shown: when it resets and whether that's exact. */
export type Reset = { kind: "5h" | "weekly"; start: number | null; end: number; exact: boolean; source: string; totals: Totals | null };

const EVERY_LOCAL = 15000;

export const isClaudeProc = (p: Proc | null | undefined) =>
  !!p && (/^claude$/i.test(progName(p)) || /claude-code|@anthropic-ai[\\/]claude/i.test(`${p.script ?? ""} ${p.path ?? ""}`));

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
export function matchPanes(panes: { key: string; cwd: string }[], sessions: USession[]): Record<string, USession> {
  const byCwd = new Map<string, string[]>();
  for (const p of [...panes].sort((a, b) => a.key.localeCompare(b.key))) {
    const c = normPath(p.cwd);
    if (!c) continue;
    byCwd.set(c, [...(byCwd.get(c) ?? []), p.key]);
  }
  const out: Record<string, USession> = {};
  for (const [cwd, keys] of byCwd) {
    const cands = sessions.filter((s) => normPath(s.cwd) === cwd).sort((a, b) => b.last - a.last);
    keys.forEach((k, i) => cands[i] && (out[k] = cands[i]));
  }
  return out;
}

class ClaudeStore {
  hosts = $state<Record<string, HostUsage>>({});
  accounts = $state<AccountUsage[]>([]);
  ticks = $state(0);
  /** Tests pin the clock. */
  clock: { now: number; dayStart: number } | null = null;
  private servers: () => Pick<ServerInfo, "id" | "kind" | "status">[] = () => [];
  private autotest = false;
  private handle: ReturnType<typeof poll> | null = null;
  private lastRemote: Record<string, number> = {};

  start(servers: () => Pick<ServerInfo, "id" | "kind" | "status">[], autotest: boolean) {
    this.servers = servers;
    this.autotest = autotest;
    this.handle ??= poll(() => this.tick(), () => EVERY_LOCAL);
  }

  kick() {
    this.handle?.now();
  }

  /** Now, for countdowns (the pinned clock in tests). */
  get now() {
    return this.clock?.now ?? ticker.now;
  }

  async refresh(server: string) {
    const now = this.clock?.now ?? Date.now();
    const dayStart = this.clock?.dayStart ?? new Date(now).setHours(0, 0, 0, 0);
    const h = (this.hosts[server] ??= {});
    try {
      h.sum = await invoke<Summary>("usage_claude", { server, nowMs: this.clock?.now ?? null, dayStartMs: dayStart });
      h.error = undefined;
    } catch (e) {
      h.error = `${e}`;
    }
    if (!this.ticking) await this.refreshAccounts();
  }

  private ticking = false;

  /** Merge what every host read into per-account usage. */
  async refreshAccounts() {
    const now = this.clock?.now ?? Date.now();
    const dayStart = this.clock?.dayStart ?? new Date(now).setHours(0, 0, 0, 0);
    const servers = Object.keys(this.hosts).filter((id) => this.hosts[id].sum);
    try {
      this.accounts = servers.length
        ? await invoke<AccountUsage[]>("usage_claude_account", { servers, nowMs: this.clock?.now ?? null, dayStartMs: dayStart })
        : [];
    } catch (e) {
      console.warn("usage_claude_account", e);
    }
  }

  /** Accounts with anything to show. */
  get live(): AccountUsage[] {
    return this.accounts.filter((a) => a.week.messages > 0 || a.limits.length || a.block?.active);
  }

  /** The account a server's Claude Code is signed in to (its usage merged with other hosts on that account). */
  accountOf(server: string): AccountUsage | null {
    return this.accounts.find((a) => a.hosts.some((h) => h.server === server)) ?? null;
  }

  private async tick() {
    this.ticking = true;
    try {
      await this.tickHosts();
    } finally {
      this.ticking = false;
    }
    await this.refreshAccounts();
    this.ticks++;
  }

  private async tickHosts() {
    const list = this.servers().filter((s) => usageCapable(s, this.autotest));
    await Promise.all(
      list.map((s) => {
        // Remote hosts every 30 s.
        if (s.kind !== "local") {
          if (Date.now() - (this.lastRemote[s.id] ?? 0) < 29000) return;
          this.lastRemote[s.id] = Date.now();
        }
        return this.refresh(s.id);
      }),
    );
  }

  /** Claude Code panes of a server (key server|session|block → cwd), from what procs knows. */
  claudePanes(server: string): { key: string; cwd: string }[] {
    const out: { key: string; cwd: string }[] = [];
    for (const [key, info] of Object.entries(procs.info)) {
      if (!key.startsWith(`${server}|`)) continue;
      const [, session, block] = key.split("|");
      const app = progs.get(server, session, block)?.app ?? "";
      if (!isClaudeProc(info.fg) && !/claude/i.test(app)) continue;
      out.push({ key, cwd: info.fg?.cwd ?? info.pwd?.path ?? "" });
    }
    return out;
  }

  /** server|session|block → the Claude Code session it runs. */
  matches(server: string): Record<string, USession> {
    const sum = this.hosts[server]?.sum;
    if (!sum) return {};
    return matchPanes(this.claudePanes(server), sum.sessions);
  }

  pane(server: string, session: string, block: string): USession | null {
    return this.matches(server)[`${server}|${session}|${block}`] ?? null;
  }

  /** The 5-hour and weekly windows of the account a server is signed in to. */
  resets(server: string): Reset[] {
    const a = this.accountOf(server);
    return a ? this.resetsOf(a) : [];
  }

  /** The 5-hour and weekly windows: an exact reset from a limit message (any host) if one is still ahead, else the estimate. */
  resetsOf(sum: AccountUsage): Reset[] {
    const now = sum.now;
    const exact = (kind: "5h" | "weekly") => {
      for (const l of sum.limits) {
        if (!(kind === "5h" ? l.kind === "5h" || l.kind === "limit" : l.kind.startsWith("weekly"))) continue;
        const end = l.reset_ms ?? parseResetText(l.text, l.ts);
        if (end && end > now) return { end, text: l.text };
      }
      return null;
    };
    const out: Reset[] = [];
    for (const kind of ["5h", "weekly"] as const) {
      const w = kind === "5h" ? sum.block : sum.weekly;
      const x = exact(kind);
      if (x) out.push({ kind, start: w?.active ? w.start : null, end: x.end, exact: true, source: x.text, totals: w?.active ? w.totals : null });
      else if (w?.active) out.push({ kind, start: w.start, end: w.end, exact: false, source: "", totals: w.totals });
    }
    return out;
  }
}

export const claude = new ClaudeStore();

export { tokensOf };
