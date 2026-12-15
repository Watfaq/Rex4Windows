// Which Claude Code conversation runs in a pane, and which PRs it created: from Claude Code's own
// records where it runs (rex_claude_at), never guessed from titles, folders or branches.
import { invoke } from "@tauri-apps/api/core";
import { rex } from "./rex";
import { progName, type Proc } from "./procinfo.svelte";
import { wslDistroOf } from "./progKinds.svelte";
import { isClaudeProc } from "./usage/claude.svelte";

export type ClaudeNow = {
  /** The conversation's id. */
  id: string;
  /** Links of the PRs it created itself (gh pr create), not those it only came across. */
  created: string[];
  /** When the user last sent it something (ms; 0: not known), from any device. */
  typed: number;
};

const cache = new Map<string, { at: number; p: Promise<ClaudeNow | null> }>();

/** Null when it can't be told for certain: no Claude Code there, several, or it can't be read.
 * `maxAge`: how old an earlier answer may be (ms; 0 asks again). */
export function claudeAt(server: string, session: string, block: string, maxAge = 0): Promise<ClaudeNow | null> {
  const key = `${server}|${session}|${block}`;
  const have = cache.get(key);
  if (have && Date.now() - have.at < maxAge) return have.p;
  const p = look(server, session, block).catch(() => null);
  cache.set(key, { at: Date.now(), p });
  return p;
}

async function look(server: string, session: string, block: string): Promise<ClaudeNow | null> {
  const p = await place(server, session, block);
  if (!p) return null;
  const a = await invoke<{ id: string; created: string[]; typed: string | null } | null>("rex_claude_at", { server, block, ...p });
  return a && { id: a.id, created: a.created, typed: a.typed ? Date.parse(a.typed) || 0 : 0 };
}

/** Where the pane's Claude Code runs. */
async function place(server: string, session: string, block: string): Promise<{ pids: number[]; distro: string | null } | null> {
  const r = await rex.call<{ foreground?: Proc | null; child?: Proc | null; ancestors?: Proc[] | null }>(server, "com.superlogical.terminal.process", { session_id: session, block_id: block, args: {} });
  const all = [r.foreground, r.child, ...(r.ancestors ?? [])].filter((x): x is Proc => !!x);
  const wsl = server === "local" && all.some((x) => progName(x).toLowerCase() === "wsl");
  const distro = wsl ? wslDistroOf(block) : undefined;
  if (wsl && !distro) return null;
  const pids = [...new Set(all.filter(isClaudeProc).map((x) => x.pid))];
  if (!wsl && !pids.length) return null;
  return { pids, distro: distro ?? null };
}

