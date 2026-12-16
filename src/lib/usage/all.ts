// The agents' usage stores, for what shows every agent's the same way.
import { AGENTS, type Agent } from "../agents";
import { claude } from "./claude.svelte";
import { codex } from "./codex.svelte";
import type { AgentSession } from "./sessions";

export const USAGE = [claude, codex];
export type PaneUse = { agent: Agent; s: AgentSession };

/** The session running in a pane, whichever agent's. */
export function paneUse(server: string, session: string, block: string): PaneUse | null {
  for (const u of USAGE) {
    const s = u.pane(server, session, block);
    if (s) return { agent: AGENTS[u.agent], s };
  }
  return null;
}

/** server|session|block → the session there, of one server's panes. */
export const serverUse = (server: string): Record<string, PaneUse> =>
  Object.fromEntries(USAGE.flatMap((u) => Object.entries(u.matches(server)).map(([key, s]) => [key, { agent: AGENTS[u.agent], s }])));
