// The pull request of what a pane works on:
//  1. the PR Claude Code linked in the session running in the pane: its
//     transcripts' pr-link records in that folder (rex_claude_prs, read where
//     the folder is), matched to the pane by the session's title, which Claude
//     Code also sets as the terminal title; else the usage scan's match;
//  2. else `gh pr view` for the branch of the pane's folder, where the
//     repository is (This PC, WSL, ssh; rex_pr_info).
// A Claude-linked PR's state and checks come from `gh pr view <link>` too.
// Each folder (and link) is looked up when shown, at most once a minute. No gh,
// not signed in or no PR: no chip; `explain` says why, for the pane menu.
import { invoke } from "@tauri-apps/api/core";
import { procs, cleanTitle } from "./procinfo.svelte";
import { claude, isClaudeProc } from "./usage/claude.svelte";
import { status as progs } from "./status.svelte";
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
  /** Where it came from: the folder's branch (gh), or the Claude Code session's link. */
  from: "gh" | "claude";
};
/** Why a PR is shown: its Claude Code session created it (pr-link), mentions it (count times), or it is the branch's. */
export type PrWhy = "created" | "mentioned" | "branch";
export type PanePr = { pr: Pr; block: string; why: PrWhy; count?: number };
/** A PR open in the large view over the tab's panes. */
export type PrTarget = { server: string; session: string; block: string; dir: string; url: string; blocks: string[] };
type GhOut = { repo?: boolean; branch?: string | null; pr?: Omit<Pr, "from"> | null; why?: string };
type Info = { at: number; repo?: boolean; branch?: string | null; pr: Pr | null; why?: string };
type ClaudeLink = { session: string; title: string; last: number; cwd?: string; prs: { number: number; url: string; why: "created" | "mentioned"; count?: number }[] };

const TTL = 60_000;
// Without anything before the first letter or digit (spinners, and glyphs a console mangled).
const norm = (t: string) => cleanTitle(t).replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+/g, " ").trim().toLowerCase();

class PrStore {
  /** server|dir → the branch's PR. */
  info = $state<Record<string, Info>>({});
  /** server|dir → the PRs Claude Code linked there. */
  links = $state<Record<string, { at: number; list: ClaudeLink[] }>>({});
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
        map[key] = { at: Date.now(), repo: r.repo, branch: r.branch, pr: r.pr ? { ...r.pr, from: url ? "claude" : "gh" } : null, why: r.why };
      } catch (e) {
        map[key] = { at: Date.now(), pr: null, why: `${e}` };
      }
    });
  }

  private claudeLinks(server: string, dir: string): ClaudeLink[] {
    const key = `${server}|${dir}`;
    const have = this.links[key];
    if (this.stale(have?.at))
      this.once(`cl|${key}`, async () => {
        const list = await invoke<ClaudeLink[]>("rex_claude_prs", { server, path: dir }).catch(() => []);
        this.links[key] = { at: Date.now(), list };
      });
    return have?.list ?? [];
  }

  /** Whether Claude Code runs in the pane. */
  isClaude(server: string, session: string, block: string) {
    const i = procs.get(server, session, block);
    return isClaudeProc(i?.fg) || /claude/i.test(progs.get(server, session, block)?.app ?? progs.appOf(server, session, block) ?? "");
  }

  /** The Claude Code session running in a pane, among those of its folder: the one whose title
   * the pane shows (Claude Code sets it as the terminal title); else, for the folder's Claude
   * panes no title matched, the sessions no pane matched, the latest first. */
  private claudeSession(server: string, session: string, block: string, dir: string): ClaudeLink | null {
    const list = this.claudeLinks(server, dir);
    if (!list.length) return null;
    const titleOf = (s: string, b: string) => {
      const t = procs.get(server, s, b)?.title;
      return t ? norm(t) : "";
    };
    const byTitle = (s: string, b: string) => {
      const t = titleOf(s, b);
      return t ? list.find((l) => l.title && norm(l.title) === t) : undefined;
    };
    const hit = byTitle(session, block);
    if (hit) return hit;
    // The folder's Claude panes on this server, in a steady order.
    const panes = Object.keys(procs.info)
      .filter((k) => k.startsWith(`${server}|`))
      .map((k) => k.split("|"))
      .filter(([, s, b]) => this.isClaude(server, s, b) && this.dirOf(server, s, b) === dir)
      .sort((a, b) => a.join("|").localeCompare(b.join("|")));
    const taken = new Set(panes.map(([, s, b]) => byTitle(s, b)?.session).filter(Boolean));
    const free = panes.filter(([, s, b]) => !byTitle(s, b));
    const rest = list.filter((l) => !taken.has(l.session)).sort((a, b) => b.last - a.last);
    const i = free.findIndex(([, s, b]) => s === session && b === block);
    return i >= 0 ? (rest[i] ?? null) : null;
  }

  /** The Claude Code conversation running in a pane: its id, title, and the folder (as dirOf gives it) its
   * transcripts are kept under; the folder's list is read first if it isn't yet. */
  async conversation(server: string, session: string, block: string): Promise<{ id: string; title: string; dir: string } | null> {
    if (!this.isClaude(server, session, block)) return null;
    const dir = this.dirOf(server, session, block);
    if (!dir) return null;
    const key = `${server}|${dir}`;
    if (!this.links[key]) this.links[key] = { at: Date.now(), list: await invoke<ClaudeLink[]>("rex_claude_prs", { server, path: dir }).catch(() => []) };
    const l = this.claudeSession(server, session, block, dir);
    return l ? { id: l.session, title: l.title, dir } : null;
  }

  /** Where a pane works: for Claude Code, where its conversation last worked (a worktree
   * can differ from the terminal's folder; a Linux path in a WSL pane on This PC goes
   * through the WSL share); else the pane's folder. */
  workDir(server: string, session: string, block: string): string | null {
    const dir = this.dirOf(server, session, block);
    if (!dir || !this.isClaude(server, session, block)) return dir;
    const cwd = this.claudeSession(server, session, block, dir)?.cwd;
    // Only an absolute path (Linux, a drive, a share).
    if (!cwd || !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(cwd)) return dir;
    if (server === "local" && cwd.startsWith("/")) return linuxToLocal(cwd, wslDistroOf(block)) ?? dir;
    return cwd;
  }

  /** The PRs of the pane's Claude Code session: those it created (latest first), then those it mentions. */
  private claudePrs(server: string, session: string, block: string, dir: string | null): ClaudeLink["prs"] {
    if (!this.isClaude(server, session, block)) return [];
    const s = dir ? this.claudeSession(server, session, block, dir) : null;
    if (s) return s.prs;
    const cs = claude.pane(server, session, block);
    return cs?.pr ? [{ ...cs.pr, why: "created" }] : [];
  }

  /** Look again now (the branch changed, or a test). */
  forget(server?: string) {
    for (const m of [this.info, this.links, this.byUrl] as Record<string, unknown>[])
      for (const k of Object.keys(m)) if (!server || k.startsWith(`${server}|`)) delete m[k];
  }

  /** The PRs of a pane: those its Claude Code session created (latest first), its branch's, then
   * those the session mentions (most often first). Looked up in the background when needed. */
  ofPane(server: string, session: string, block: string): PanePr[] {
    // Panes of tabs and sessions not shown yet: learn what runs there.
    if (procs.get(server, session, block)?.fg === undefined) queueMicrotask(() => procs.ensure(server, session, block));
    const dir = this.dirOf(server, session, block);
    const out: PanePr[] = [];
    const add = (x: PanePr) => !out.some((o) => o.pr.url === x.pr.url) && out.push(x);
    const fromClaude = this.claudePrs(server, session, block, dir);
    const full = (l: { number: number; url: string }) => {
      this.gh(server, dir ?? "~", l.url);
      return this.byUrl[`${server}|${l.url}`]?.pr ?? { number: l.number, url: l.url, from: "claude" as const };
    };
    for (const l of fromClaude.filter((l) => l.why === "created")) add({ pr: full(l), block, why: "created" });
    // The branch PR of where the pane works (a Claude Code worktree has its own branch).
    const work = dir ? this.workDir(server, session, block) : null;
    if (work) {
      this.gh(server, work);
      const b = this.info[`${server}|${work}`]?.pr;
      if (b) add({ pr: b, block, why: "branch" });
    }
    for (const l of fromClaude.filter((l) => l.why === "mentioned")) add({ pr: full(l), block, why: "mentioned", count: l.count });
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
