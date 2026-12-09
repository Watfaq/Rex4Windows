// The dashboard's Claude Code sessions, grouped by project so a long list stays short:
// - a group per project (the session's folder, a Claude worktree counted as its project) and host,
//   with its total, largest first;
// - in a group, the largest sessions one per row (the top 5, any with ≥5% of the group, and any running
//   in a pane), the rest folded into one "Others (N sessions, x%)" row;
// - groups under 1% of everything are folded into one top-level "Others" group.
import type { Totals, USession } from "./claude.svelte";

export type URow = { server: string; s: USession; pane: { session: string; block: string } | null };
export type UGroup = {
  key: string;
  label: string;
  dir: string;
  server: string;
  total: Totals;
  share: number;
  shown: URow[];
  folded: URow[];
  foldedTotal: Totals;
  /** The top-level Others: these groups, folded. */
  groups?: UGroup[];
};

export const TOP = 5;
export const MIN_ROW = 0.05;
export const MIN_GROUP = 0.01;

export function zero(): Totals {
  return { input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0, messages: 0 };
}
export function add(a: Totals, b: Totals): Totals {
  return { input: a.input + b.input, output: a.output + b.output, cache_read: a.cache_read + b.cache_read, cache_write: a.cache_write + b.cache_write, cost: a.cost + b.cost, messages: a.messages + b.messages };
}
const sum = (rows: URow[]) => rows.reduce((t, r) => add(t, r.s.totals), zero());

/** The project folder of a session's cwd: a Claude Code worktree (…/.claude/worktrees/x) is its repository's. */
export function projectDir(cwd: string) {
  return cwd.replace(/[\\/]+\.claude[\\/]+worktrees[\\/]+[^\\/]+.*$/i, "").replace(/[\\/]+$/, "") || cwd;
}
export const projectName = (dir: string) => dir.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || dir;

export function groupUsage(rows: URow[]): UGroup[] {
  const by = new Map<string, URow[]>();
  for (const r of rows) {
    const k = `${r.server}|${projectDir(r.s.cwd).toLowerCase()}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const all = sum(rows).cost || 1e-12;
  const groups: UGroup[] = [...by.entries()].map(([key, rs]) => {
    rs.sort((a, b) => b.s.totals.cost - a.s.totals.cost || b.s.last - a.s.last);
    const total = sum(rs);
    const gc = total.cost || 1e-12;
    const shown: URow[] = [];
    const folded: URow[] = [];
    rs.forEach((r, i) => (i < TOP || r.s.totals.cost / gc >= MIN_ROW || r.pane ? shown : folded).push(r));
    // Folding a single session saves nothing.
    if (folded.length === 1) shown.push(folded.pop()!);
    const dir = projectDir(rs[0].s.cwd);
    return { key, label: projectName(dir), dir, server: rs[0].server, total, share: total.cost / all, shown, folded, foldedTotal: sum(folded) };
  });
  groups.sort((a, b) => b.total.cost - a.total.cost || a.label.localeCompare(b.label));
  const big = groups.filter((g) => g.share >= MIN_GROUP || g.shown.some((r) => r.pane));
  const small = groups.filter((g) => !big.includes(g));
  if (small.length < 2) return groups;
  const total = small.reduce((t, g) => add(t, g.total), zero());
  return [...big, { key: "others", label: "Others", dir: "", server: "", total, share: total.cost / all, shown: [], folded: [], foldedTotal: zero(), groups: small }];
}
