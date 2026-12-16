// The coding agents the app knows: what tells each from other programs, and how a conversation of
// its is gone on with. What is done with them (their PRs, AutoFix, coming back after a restart, the
// changes, usage, messages to many panes) is the same code for each, with one of these;
// src-tauri/src/agents has how their records are read.
import { procs, progName, type Proc } from "./procinfo.svelte";
import { status } from "./status.svelte";

export type AgentId = "claude" | "codex";
export type Agent = {
  id: AgentId;
  name: string;
  /** For buttons and lists. */
  short: string;
  /** Its program: the native one, or the node script of its package. */
  isProc: (p: Proc | null | undefined) => boolean;
  /** The name it reports with its status. */
  app: RegExp;
  /** What to type to go on with a conversation. */
  resume: (id: string) => string;
  /** The same without its id: the folder's latest, then (`more`) its own list. None: it isn't. */
  resumeLatest?: (more: boolean) => string;
};

const proc = (name: RegExp, pkg: RegExp) => (p: Proc | null | undefined) => !!p && (name.test(progName(p)) || pkg.test(`${p.script ?? ""} ${p.path ?? ""}`));

export const AGENTS: Record<AgentId, Agent> = {
  claude: {
    id: "claude",
    name: "Claude Code",
    short: "Claude",
    isProc: proc(/^claude$/i, /claude-code|@anthropic-ai[\\/]claude/i),
    app: /claude/i,
    resume: (id) => `claude --resume ${id}`,
  },
  codex: {
    id: "codex",
    name: "Codex",
    short: "Codex",
    isProc: proc(/^codex$/i, /@openai[\\/]codex/i),
    app: /^codex\b/i,
    resume: (id) => `codex resume ${id}`,
    resumeLatest: (more) => (more ? "codex resume" : "codex resume --last"),
  },
};
export const AGENT_LIST = Object.values(AGENTS);
/** "Claude Code or Codex". */
export const ANY_AGENT = AGENT_LIST.map((a) => a.name).join(" or ");

/** The agent that runs in a pane, if any: by its program, else by the name it reported. */
export function agentIn(server: string, session: string, block: string): Agent | null {
  const fg = procs.info[`${server}|${session}|${block}`]?.fg;
  const app = status.get(server, session, block)?.app ?? status.appOf(server, session, block) ?? "";
  return AGENT_LIST.find((a) => a.isProc(fg)) ?? AGENT_LIST.find((a) => a.app.test(app)) ?? null;
}

/** A server's panes with an agent (key server|session|block → its folder), from what procs knows. */
export function agentPanes(server: string, agent: AgentId): { key: string; cwd: string }[] {
  return Object.entries(procs.info)
    .filter(([key]) => key.startsWith(`${server}|`) && agentIn(server, key.split("|")[1], key.split("|")[2])?.id === agent)
    .map(([key, info]) => ({ key, cwd: info.fg?.cwd ?? info.pwd?.path ?? "" }));
}
