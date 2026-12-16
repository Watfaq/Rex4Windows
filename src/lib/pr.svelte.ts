// The pull request of what a pane works on:
//  1. the PRs the agent's session running in the pane created or mentions: from
//     the transcripts of that folder (rex_agent_prs, read where the folder
//     is), matched to the pane by the session's title, which Claude Code also
//     sets as the terminal title, else by its id (agentAt.ts), else by which
//     was used last; else the usage scan's match;
//  2. else `gh pr view` for the branch of the pane's folder, where the
//     repository is (This PC, WSL, ssh; rex_pr_info).
// Such a PR's state and checks come from `gh pr view <link>` too.
// Each folder (and link) is looked up when shown, at most once a minute. No gh,
// not signed in or no PR: no chip; `explain` says why, for the pane menu.
import { invoke } from "@tauri-apps/api/core";
import { agentAt } from "./agentAt";
import { agentIn, agentPanes, type Agent } from "./agents";
import { procs, cleanTitle } from "./procinfo.svelte";
import { claude } from "./usage/claude.svelte";
import { isWslPane, wslDistroOf } from "./progKinds.svelte";
import { linuxToLocal } from "./projects/paths";

export type PrRun = { name: string; s: "ok" | "bad" | "wait" | "skip"; start?: string | null; end?: string | null; url?: string };
export type Pr = {
  number: number;
  title?: string;
  state?: string; // OPEN, MERGED, CLOSED
  url: string;
  draft?: boolean;
  review?: string | null;
  checks?: { ok: number; bad: number; wait: number };
  /** Its branch. */
  branch?: string;
  /** When it last changed (ISO). */
  updated?: string;
  /** The branch it merges into, its author and size. */
  base?: string;
  author?: string;
  additions?: number;
  deletions?: number;
  /** Its checks, short (for the list's check bar). */
  runs?: PrRun[];
  /** Where it came from: the folder's branch (gh), or the agent's session. */
  from: "gh" | "agent";
};
/** Why a PR is shown: the agent's session there created it, mentions it (count times), or it is the branch's. */
export type PrWhy = "created" | "mentioned" | "branch";
export type PanePr = { pr: Pr; block: string; why: PrWhy; count?: number };
/** A PR open in the large view over the tab's panes. */
export type PrTarget = { server: string; session: string; block: string; dir: string; url: string; blocks: string[] };
type GhOut = { repo?: boolean; branch?: string | null; pr?: Omit<Pr, "from"> | null; why?: string };
type Info = { at: number; repo?: boolean; branch?: string | null; pr: Pr | null; why?: string };
type AgentSession = { session: string; title: string; last: number; cwd?: string; prs: { number: number; url: string; why: "created" | "mentioned"; count?: number }[] };

const TTL = 60_000;
// Without anything before the first letter or digit (spinners, and glyphs a console mangled).
const norm = (t: string) => cleanTitle(t).replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+/g, " ").trim().toLowerCase();

class PrStore {
  /** server|dir → the branch's PR. */
  info = $state<Record<string, Info>>({});
  /** server|dir|agent → its sessions there, with their PRs. */
  links = $state<Record<string, { at: number; list: AgentSession[] }>>({});
  /** server|session|block → the id of the session there (null: can't be told). */
  private ids = $state<Record<string, { at: number; id: string | null }>>({});
  /** server|url → that PR's state and checks. */
  byUrl = $state<Record<string, Info>>({});
  private busy = new Set<string>();
  /** The PR open in the large view, if any. */
  view = $state<PrTarget | null>(null);
  /** server → the user's GitHub login there ("" if gh can't say). */
  me = $state<Record<string, string>>({});
  private asking = new Set<string>();
  /** Ask gh (where `dir` is) who the user is, once per server. */
  async whoAmI(server: string, dir: string) {
    if (this.asking.has(server)) return;
    this.asking.add(server);
    try {
      this.me[server] = await invoke<string>("rex_gh_login", { server, path: dir });
    } catch {
      this.me[server] = "";
      // Not for good: asked again after a while.
      setTimeout(() => this.asking.delete(server), 60_000);
    }
  }

  /** The folder a pane is in: what its program reported (a WSL shell: its Linux folder), else its process's folder. */
  dirOf(server: string, session: string, block: string): string | null {
    const i = procs.get(server, session, block);
    if (!i?.fg) return null;
    // wsl.exe is in front on This PC, the shell inside reports where it is.
    if (i.pwd?.path.startsWith("/") && isWslPane(server, session, block)) {
      return linuxToLocal(i.pwd.path, wslDistroOf(block)) ?? i.pwd.path;
    }
    return (i.pwd && i.pwd.pid === i.fg.pid ? i.pwd.path : undefined) ?? i.fg.cwd ?? i.child?.cwd ?? null;
  }

  private stale(at: number | undefined) {
    return at === undefined || Date.now() - at >= TTL;
  }

  private once(key: string, run: () => Promise<void>) {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    queueMicrotask(() => run().finally(() => this.busy.delete(key)));
  }

  private gh(server: string, dir: string, url?: string) {
    const key = url ? `${server}|${url}` : `${server}|${dir}`;
    const map = url ? this.byUrl : this.info;
    if (!this.stale(map[key]?.at)) return;
    this.once(`gh|${key}`, async () => {
      try {
        const r = await invoke<GhOut>("rex_pr_info", { server, path: dir, url: url ?? null });
        map[key] = { at: Date.now(), repo: r.repo, branch: r.branch, pr: r.pr ? { ...r.pr, from: url ? "agent" : "gh" } : null, why: r.why };
      } catch (e) {
        map[key] = { at: Date.now(), pr: null, why: `${e}` };
      }
    });
  }

  private async readSessions(agent: Agent, server: string, dir: string) {
    const list = await invoke<AgentSession[]>("rex_agent_prs", { agent: agent.id, server, path: dir }).catch(() => []);
    return (this.links[`${server}|${dir}|${agent.id}`] = { at: Date.now(), list }).list;
  }
  private sessions(agent: Agent, server: string, dir: string): AgentSession[] {
    const key = `${server}|${dir}|${agent.id}`;
    const have = this.links[key];
    if (this.stale(have?.at)) this.once(`cl|${key}`, async () => void (await this.readSessions(agent, server, dir)));
    return have?.list ?? [];
  }

  /** The coding agent with an input box that runs in the pane, if any. */
  agentOf(server: string, session: string, block: string): Agent | null {
    return agentIn(server, session, block);
  }

  /** The agent's session running in a pane, among those of its folder: the one whose title the pane
   * shows; else the one whose id its records give; else, for the folder's panes that tell neither,
   * the sessions no pane matched, the latest first. */
  private sessionIn(server: string, session: string, block: string, dir: string): AgentSession | null {
    const agent = this.agentOf(server, session, block);
    const list = agent ? this.sessions(agent, server, dir) : [];
    if (!agent || !list.length) return null;
    const byTitle = (s: string, b: string) => {
      const t = norm(procs.get(server, s, b)?.title ?? "");
      const hits = t ? list.filter((l) => l.title && norm(l.title) === t) : [];
      return hits.length === 1 ? hits[0] : undefined;
    };
    const byId = (s: string, b: string) => {
      const key = `${server}|${s}|${b}`;
      if (this.stale(this.ids[key]?.at))
        this.once(`id|${key}`, async () => {
          const at = await agentAt(server, s, b, TTL, false);
          this.ids[key] = { at: Date.now(), id: at?.id ?? null };
        });
      const id = this.ids[key]?.id;
      // Known, but not of this folder's: none, rather than another's.
      return id ? (list.find((l) => l.session === id) ?? null) : undefined;
    };
    const sure = (s: string, b: string) => byTitle(s, b) ?? byId(s, b);
    const hit = sure(session, block);
    if (hit !== undefined) return hit;
    // The folder's other panes of the agent on this server, in a steady order.
    const panes = agentPanes(server, agent.id)
      .map((p) => p.key.split("|"))
      .filter(([, s, b]) => this.dirOf(server, s, b) === dir)
      .sort((a, b) => a.join("|").localeCompare(b.join("|")));
    const known = panes.map(([, s, b]) => sure(s, b));
    const rest = list.filter((l) => !known.some((k) => k?.session === l.session)).sort((a, b) => b.last - a.last);
    const i = panes.filter((_, i) => known[i] === undefined).findIndex(([, s, b]) => s === session && b === block);
    return i >= 0 ? (rest[i] ?? null) : null;
  }

  /** The conversation running in a pane: by the agent's records, else the folder's session that fits
   * best. `dir`: the folder (as dirOf gives it) it was started in, when that is known. */
  async conversation(server: string, session: string, block: string): Promise<{ agent: Agent; id: string; dir?: string; cwd?: string } | null> {
    const agent = this.agentOf(server, session, block);
    const dir = this.dirOf(server, session, block);
    if (!agent || !dir) return null;
    const at = await agentAt(server, session, block, 0, false);
    if (!this.links[`${server}|${dir}|${agent.id}`]) await this.readSessions(agent, server, dir);
    if (!at) {
      const l = this.sessionIn(server, session, block, dir);
      return l && { agent, id: l.session, dir, cwd: l.cwd };
    }
    const own = this.links[`${server}|${dir}|${agent.id}`]?.list.some((l) => l.session === at.id);
    return { agent, id: at.id, dir: own ? dir : undefined, cwd: at.cwd ?? undefined };
  }

  /** Where a pane works: for an agent, where its conversation last worked (a worktree
   * can differ from the terminal's folder; a Linux path in a WSL pane on This PC goes
   * through the WSL share); else the pane's folder. */
  workDir(server: string, session: string, block: string): string | null {
    const dir = this.dirOf(server, session, block);
    const cwd = dir && this.sessionIn(server, session, block, dir)?.cwd;
    // Only an absolute path (Linux, a drive, a share).
    if (!cwd || !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(cwd)) return dir;
    if (server === "local" && cwd.startsWith("/")) return linuxToLocal(cwd, wslDistroOf(block)) ?? dir;
    return cwd;
  }

  /** The PRs of the pane's agent session: those it created (latest first), then those it mentions. */
  private agentPrs(server: string, session: string, block: string, dir: string | null): AgentSession["prs"] {
    const s = dir ? this.sessionIn(server, session, block, dir) : null;
    if (s) return s.prs;
    const pr = claude.pane(server, session, block)?.pr;
    return pr ? [{ ...pr, why: "created" }] : [];
  }

  /** Look again now (the branch changed, or a test). */
  forget(server?: string) {
    for (const m of [this.info, this.links, this.byUrl, this.ids] as Record<string, unknown>[])
      for (const k of Object.keys(m)) if (!server || k.startsWith(`${server}|`)) delete m[k];
  }

  /** The PRs of a pane: those its agent's session created (latest first), its branch's, then
   * those the session mentions (most often first). Looked up in the background when needed. */
  ofPane(server: string, session: string, block: string): PanePr[] {
    // Panes of tabs and sessions not shown yet: learn what runs there.
    if (procs.get(server, session, block)?.fg === undefined) queueMicrotask(() => procs.ensure(server, session, block));
    const dir = this.dirOf(server, session, block);
    const out: PanePr[] = [];
    const add = (x: PanePr) => !out.some((o) => o.pr.url === x.pr.url) && out.push(x);
    const fromAgent = this.agentPrs(server, session, block, dir);
    const full = (l: { number: number; url: string }) => {
      this.gh(server, dir ?? "~", l.url);
      return this.byUrl[`${server}|${l.url}`]?.pr ?? { number: l.number, url: l.url, from: "agent" as const };
    };
    for (const l of fromAgent.filter((l) => l.why === "created")) add({ pr: full(l), block, why: "created" });
    // The branch PR of where the pane works (an agent's worktree has its own branch).
    const work = dir ? this.workDir(server, session, block) : null;
    if (work) {
      this.gh(server, work);
      const b = this.info[`${server}|${work}`]?.pr;
      if (b) add({ pr: b, block, why: "branch" });
    }
    for (const l of fromAgent.filter((l) => l.why === "mentioned")) add({ pr: full(l), block, why: "mentioned", count: l.count });
    return out;
  }

  /** The PRs of several panes (a tab's), each once, with the pane it came from: created and
   * branch PRs of every pane first, then mentioned ones. */
  ofPanes(server: string, session: string, blocks: string[]): PanePr[] {
    const all = blocks.flatMap((b) => this.ofPane(server, session, b));
    const out: PanePr[] = [];
    for (const x of [...all.filter((x) => x.why !== "mentioned"), ...all.filter((x) => x.why === "mentioned")]) if (!out.some((o) => o.pr.url === x.pr.url)) out.push(x);
    return out;
  }

  /** Why a pane shows the PR it does, or none: one line for the pane menu. */
  explain(server: string, session: string, block: string): string {
    const ps = this.ofPane(server, session, block);
    const dir = this.workDir(server, session, block);
    const host = server === "local" ? "This PC" : server;
    if (ps.length) return ps.map((p) => `#${p.pr.number}`).join(", ");
    if (!dir) return "PR: the pane's folder isn't known yet";
    const i = this.info[`${server}|${dir}`];
    if (!i) return "PR: looking…";
    if (i.repo === false) return "PR: none (not a git repository)";
    const why = i.why ?? "";
    if (/no pull requests found/i.test(why)) return `PR: none for branch ${i.branch ?? "?"}`;
    if (/detached/i.test(why)) return "PR: none (detached HEAD)";
    if (/known GitHub host|not a GitHub/i.test(why)) return "PR: none (this repository isn't on GitHub)";
    if (/auth login|not logged|authentication/i.test(why)) return `PR: gh isn't signed in on ${host} (gh auth login)`;
    if (/couldn't start gh|not found|No such file|exit 127/i.test(why)) return `PR: gh isn't installed on ${host}`;
    return `PR: ${why || "none"}`;
  }
}

export const prs = new PrStore();

/** "open", "merged", "closed" or "draft", for the chip's color. */
export function prKind(p: Pr): string {
  if (p.draft) return "draft";
  return (p.state ?? "open").toLowerCase();
}
