// Which conversation of a coding agent runs in a pane, and which PRs it created: from the agent's own
// records where it runs (rex_agent_at), never guessed from titles, folders or branches.
import { invoke } from "@tauri-apps/api/core";
import { AGENT_LIST, agentIn, type Agent } from "./agents";
import { rex } from "./rex";
import { progName, type Proc } from "./procinfo.svelte";
import { wslDistroOf } from "./progKinds.svelte";

export type AgentNow = {
  /** The conversation's id. */
  id: string;
  /** Links of the PRs it created itself (gh pr create), not those it only came across. */
  created: string[];
  /** When the user last sent it something (ms; 0: not known), from any device. */
  typed: number;
  /** The folder it works in. */
  cwd: string | null;
};

const cache = new Map<string, { at: number; p: Promise<AgentNow | null> }>();

/** Null when it can't be told for certain: no agent there, several, or it can't be read.
 * `maxAge`: how old an earlier answer may be (ms; 0 asks again). `did`: also what it did (its whole
 * conversation is read for that); without, `created` and `typed` say nothing. */
export function agentAt(server: string, session: string, block: string, maxAge = 0, did = true): Promise<AgentNow | null> {
  const key = `${server}|${session}|${block}|${did}`;
  const have = cache.get(key);
  if (have && Date.now() - have.at < maxAge) return have.p;
  const p = look(server, session, block, did).catch(() => null);
  cache.set(key, { at: Date.now(), p });
  return p;
}

async function look(server: string, session: string, block: string, did: boolean): Promise<AgentNow | null> {
  const p = await place(server, session, block);
  if (!p) return null;
  const a = await invoke<{ id: string; created: string[]; typed: string | null; cwd: string | null } | null>("rex_agent_at", { server, block, did, ...p });
  return a && { ...a, typed: a.typed ? Date.parse(a.typed) || 0 : 0 };
}

/** Where the pane's agent runs, and which it is. */
async function place(server: string, session: string, block: string): Promise<{ agent: Agent["id"]; pids: number[]; distro: string | null } | null> {
  const r = await rex.call<{ foreground?: Proc | null; child?: Proc | null; ancestors?: Proc[] | null }>(server, "com.superlogical.terminal.process", { session_id: session, block_id: block, args: {} });
  const all = [r.foreground, r.child, ...(r.ancestors ?? [])].filter((x): x is Proc => !!x);
  if (server === "local" && all.some((x) => progName(x).toLowerCase() === "wsl")) {
    const [agent, distro] = [agentIn(server, session, block), wslDistroOf(block)];
    return agent && distro ? { agent: agent.id, pids: [], distro } : null;
  }
  const agent = AGENT_LIST.find((a) => all.some(a.isProc));
  return agent ? { agent: agent.id, pids: [...new Set(all.filter(agent.isProc).map((x) => x.pid))], distro: null } : null;
}
