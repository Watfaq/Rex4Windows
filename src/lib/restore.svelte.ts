// Tabs back after a restart. A Rex server keeps its sessions over a restart
// (a reboot of this PC, an update) but not their tabs and terminals, except
// programs its resume rules start again. So this app keeps, per server, what
// each session looked like: its tabs (windows) with their names, their splits
// and ratios, and in each pane its folder (WSL: distro and Linux folder) and
// the agent's conversation it ran (by the agent's own records: agentAt.ts). When the server comes back as a new
// instance with sessions that lost their tabs (or are gone), a notice offers
// to restore them (or it is done at once with the setting): the tabs are made
// again in the same sessions, shells start in the same folders, and agents'
// panes run `claude --resume <id>` in the folder the conversation is kept
// under, `codex resume <id>` in the one it worked in. A Codex whose
// conversation wasn't known gets `codex resume --last` in its folder (Codex
// picks the latest there); a second one in the same folder `codex resume`,
// its list of that folder's conversations.
// Nothing is restored into a session that still has tabs.
import { AGENTS, type AgentId } from "./agents";
import { rex, type LayoutNode, type View } from "./rex";
import { claude } from "./usage/claude.svelte";
import { pwdPath, procs } from "./procinfo.svelte";
import { prs } from "./pr.svelte";
import { wslDistroOf, wsl } from "./progKinds.svelte";
import { notify } from "./notify.svelte";
import { settings } from "./settings.svelte";

export type Pane = { block?: string; label?: string; wsl?: string; cwd?: string; agent?: PaneAgent } & OldPane;
/** The agent in a pane, its conversation and the folder to go on with it in, as far as they are known. */
export type PaneAgent = { kind: AgentId; id?: string; dir?: string };
/** Snapshots of earlier versions. */
type OldPane = { claude?: { id: string; dir: string }; codex?: boolean };
export const agentOfPane = (p: Pane): PaneAgent | undefined => p.agent ?? (p.claude ? { kind: "claude", ...p.claude } : p.codex ? { kind: "codex" } : undefined);
export type SNode = { split: { direction: string; ratio: number; before: SNode; after: SNode } } | { pane: Pane };
export type SWindow = { label?: string; layout: SNode };
export type SSession = { id: string; label: string; windows: SWindow[] };
export type Snapshot = { instance: string; at: number; sessions: SSession[] };
/** `full`: every tab the session had, for their order (`windows` are those to bring back). */
export type Candidate = SSession & { exists: boolean; full?: SWindow[] };

const KEEP = 10;
const PANE_DEFAULT = /^(shell|pwsh|cmd|powershell|wsl)$/i;

/** What tells a tab apart after a restart: its name, else its panes' names ("" for a tab with neither). */
export function sigOf(w: SWindow): string {
  return w.label ? `w:${w.label}` : panesOf(w.layout).map((p) => p.label ?? "").filter(Boolean).sort().join("|");
}
function sigNow(w: NonNullable<View["windows"]>[number]): string {
  if (!isDefaultWindowLabel(w.label)) return `w:${w.label}`;
  return w.layers
    .flatMap((l) => l.blocks ?? [])
    .map((b) => b.label ?? "")
    .filter((l) => l && !PANE_DEFAULT.test(l) && !/^Block [0-9a-f]{8}$/.test(l))
    .sort()
    .join("|");
}
/**
 * The tabs of `before` a session no longer has. Tabs are matched by name, one for one, so a session
 * that kept some tabs over the restart (programs the server started again, such as an agent's
 * `rex run`) still gets back the ones it lost.
 */
export function missingWindows(before: SWindow[], now: View["windows"]): SWindow[] {
  const left = new Map<string, number>();
  for (const w of now ?? []) left.set(sigNow(w), (left.get(sigNow(w)) ?? 0) + 1);
  return before.filter((w) => {
    const k = sigOf(w);
    const n = left.get(k) ?? 0;
    if (n > 0) return left.set(k, n - 1), false;
    return true;
  });
}

const KEY = (server: string) => `rex4w.restore.${server}`;
const SHELL = "com.superlogical.terminal.shell";

/** Claude Code keeps a conversation under ~/.claude/projects/<folder with every other character as ->. */
export const claudeFolder = (dir: string) => dir.replace(/[^a-zA-Z0-9]/g, "-");

/** The folder `claude --resume` must run in to find the conversation in `file`. */
export function resumeDir(file: string, candidates: (string | undefined)[]): string | undefined {
  const folder = file.split(/[\\/]/).slice(-2)[0];
  const all: string[] = [];
  for (const c of candidates) {
    if (!c) continue;
    // Each candidate and its parents (a conversation started in a repository may have moved into a worktree).
    const sep = c.includes("\\") ? "\\" : "/";
    const parts = c.split(/[\\/]/);
    for (let i = parts.length; i > 0; i--) all.push(parts.slice(0, i).join(sep) || sep);
  }
  return all.find((d) => claudeFolder(d) === folder) ?? candidates.find(Boolean);
}

/** "2 Claude Code conversations", "1 Codex conversation", "3 agent conversations"; "" for none. */
export function conversations(kinds: AgentId[]): string {
  const n = kinds.length;
  if (!n) return "";
  return `${n} ${new Set(kinds).size > 1 ? "agent" : AGENTS[kinds[0]].name} ${n === 1 ? "conversation" : "conversations"}`;
}

const isDefaultWindowLabel = (l?: string) => !l || /^Window [0-9a-f]{8}$/.test(l);

export function toLayout(n: SNode): unknown {
  if ("split" in n) {
    const s = n.split;
    return { split: { direction: s.direction, ratio: Math.min(0.95, Math.max(0.05, s.ratio || 0.5)), before: toLayout(s.before), after: toLayout(s.after) } };
  }
  const p = n.pane;
  const dir = agentOfPane(p)?.dir ?? p.cwd;
  const options = p.wsl ? { shell: "none", command: ["wsl.exe", "-d", p.wsl, "--cd", dir ?? "~"], wslDistro: p.wsl } : dir ? { cwd: dir } : {};
  return { block: { flavor: SHELL, options, ...(p.label ? { label: p.label } : {}) } };
}

/** The panes of a layout in the order session.new_window returns their blocks (before, then after). */
export function panesOf(n: SNode, out: Pane[] = []): Pane[] {
  if ("split" in n) {
    panesOf(n.split.before, out);
    panesOf(n.split.after, out);
  } else out.push(n.pane);
  return out;
}

class RestoreStore {
  /** server → sessions that lost their tabs, until restored or dismissed. */
  pending = $state<Record<string, Candidate[]>>({});
  busy = $state(false);
  /** Why typing a resume command failed, from the last restore. */
  errors: string[] = [];
  private instances: Record<string, string> = {};

  read(server: string): Snapshot | null {
    try {
      return JSON.parse(localStorage.getItem(KEY(server)) ?? "null");
    } catch {
      return null;
    }
  }
  private write(server: string, s: Snapshot) {
    // The one it replaces goes to a short history: always when the server instance changed, and
    // at most every ten minutes otherwise, so a bad snapshot never leaves nothing to go back to.
    const old = this.read(server);
    if (old && old.sessions.length) {
      const hist = this.history(server);
      const last = hist[0];
      if (old.instance !== s.instance || !last || last.instance !== old.instance || old.at - last.at > 10 * 60_000) {
        hist.unshift(old);
        try {
          localStorage.setItem(`${KEY(server)}.history`, JSON.stringify(hist.slice(0, KEEP)));
        } catch {}
      }
    }
    localStorage.setItem(KEY(server), JSON.stringify(s));
  }
  /** Earlier snapshots, newest first. */
  history(server: string): Snapshot[] {
    try {
      return JSON.parse(localStorage.getItem(`${KEY(server)}.history`) ?? "[]") ?? [];
    } catch {
      return [];
    }
  }

  private async instance(server: string): Promise<string> {
    const st = await rex.call<{ instance_id?: string; started_at?: string }>(server, "server.status").catch(() => null);
    return st?.instance_id ?? st?.started_at ?? "";
  }

  private async pane(server: string, session: string, block: string, label: string | undefined): Promise<Pane> {
    const args = { session_id: session, block_id: block, args: {} };
    const [proc, pwd] = await Promise.all([
      rex.call<{ child?: { name?: string; exe?: string; path?: string } | null }>(server, "com.superlogical.terminal.process", args).catch(() => null),
      rex.call<{ pwd?: string }>(server, "com.superlogical.terminal.pwd", args).catch(() => null),
    ]);
    const child = `${proc?.child?.name ?? ""} ${proc?.child?.path ?? proc?.child?.exe ?? ""}`;
    const isWsl = /(^|[\\/\s])wsl(host)?(\.exe)?(\s|$)/i.test(child);
    const cwd = pwd?.pwd ? pwdPath(pwd.pwd) : undefined;
    const p: Pane = { block };
    if (label && !PANE_DEFAULT.test(label) && !/^Block [0-9a-f]{8}$/.test(label)) p.label = label;
    if (isWsl) p.wsl = wslDistroOf(block) ?? wsl.distros.find((d) => !/^docker-desktop/i.test(d)) ?? "Debian";
    if (cwd && (!isWsl || cwd.startsWith("/"))) p.cwd = cwd;
    // The conversation, read where the agent runs (inside WSL for a WSL pane). This PC's usage scan
    // only knows Windows transcripts, so it is asked only for a pane that isn't WSL.
    procs.ensure(server, session, block);
    for (let i = 0; i < 30 && !procs.get(server, session, block)?.fg; i++) await new Promise((r) => setTimeout(r, 100));
    const conv = await prs.conversation(server, session, block).catch(() => null);
    const kind = conv?.agent.id ?? prs.agentOf(server, session, block)?.id;
    if (kind === "codex") p.agent = { kind, id: conv?.id, dir: conv?.cwd ?? p.cwd };
    else {
      const us = isWsl ? null : conv ? claude.sessionsOf(server).find((s) => s.id === conv.id) : claude.pane(server, session, block);
      const id = conv?.id ?? us?.id;
      const kept = us && (resumeDir(us.file, [cwd, us.cwd]) ?? us.cwd);
      if (id) p.agent = { kind: "claude", id, dir: (isWsl ? p.cwd : undefined) ?? conv?.dir ?? kept ?? p.cwd };
    }
    return p;
  }

  private async node(server: string, session: string, n: LayoutNode, labels: Record<string, string | undefined>): Promise<SNode | null> {
    if (n.split) {
      const [a, b] = await Promise.all([this.node(server, session, n.split.before, labels), this.node(server, session, n.split.after, labels)]);
      if (a && b) return { split: { direction: n.split.direction, ratio: n.split.ratio, before: a, after: b } };
      return a ?? b;
    }
    if (!n.block_id) return null;
    return { pane: await this.pane(server, session, n.block_id, labels[n.block_id]) };
  }

  /** Remember what every session of `server` looks like now. */
  async snapshot(server: string) {
    // It always mirrors the server as it is now (what is still to restore is in `pending`, and the
    // one from before a restart goes to the history): a snapshot held back while a restore waited
    // brought back, on the next start, tabs closed meanwhile.
    const inst = await this.instance(server);
    if (!inst) return;
    const old = this.read(server);
    if (old && old.instance !== inst && this.instances[server] !== inst) return; // A restart not checked yet.
    const list = (await rex.call<{ sessions: { session_id: string; label: string }[] }>(server, "session.list").catch(() => null))?.sessions;
    if (!list) return;
    const sessions: SSession[] = [];
    for (const s of list) {
      const v = await rex.call<View>(server, "session.view", { session_id: s.session_id }).catch(() => null);
      const windows: SWindow[] = [];
      for (const w of v?.windows ?? []) {
        const tiled = w.layers.find((l) => l.kind === "tiled") ?? w.layers[0];
        if (!tiled?.layout) continue;
        const labels = Object.fromEntries((tiled.blocks ?? []).map((b) => [b.block_id, b.label]));
        const layout = await this.node(server, s.session_id, tiled.layout, labels);
        if (layout) windows.push({ label: isDefaultWindowLabel(w.label) ? undefined : w.label, layout });
      }
      sessions.push({ id: s.session_id, label: s.label, windows });
    }
    this.instances[server] = inst;
    this.write(server, { instance: inst, at: Date.now(), sessions: sessions.filter((s) => s.windows.length) });
  }

  /**
   * Between snapshots: drop the tabs that are gone (closed here, by Claude with `rex`, by anything),
   * so a tab closed just before a shutdown doesn't come back. Cheap: one view per session.
   */
  async prune(server: string) {
    const old = this.read(server);
    if (!old || old.instance !== this.instances[server]) return;
    // The server restarted and the check hasn't run yet: what is gone now is what to restore.
    if ((await this.instance(server)) !== old.instance) return;
    const list = (await rex.call<{ sessions: { session_id: string }[] }>(server, "session.list").catch(() => null))?.sessions;
    if (!list) return;
    let changed = false;
    const sessions: SSession[] = [];
    for (const s of old.sessions) {
      if (!list.some((x) => x.session_id === s.id)) {
        changed = true;
        continue;
      }
      const v = await rex.call<View>(server, "session.view", { session_id: s.id }).catch(() => null);
      if (!v) {
        sessions.push(s);
        continue;
      }
      const live = new Set((v.windows ?? []).flatMap((w) => w.layers.flatMap((l) => (l.blocks ?? []).map((b) => b.block_id))));
      const windows = s.windows.filter((w) => {
        const ids = panesOf(w.layout).map((p) => p.block).filter(Boolean) as string[];
        return !ids.length || ids.some((b) => live.has(b));
      });
      if (windows.length !== s.windows.length) changed = true;
      if (windows.length) sessions.push({ ...s, windows });
    }
    if (changed && this.read(server)?.at === old.at) localStorage.setItem(KEY(server), JSON.stringify({ ...old, sessions }));
  }

  /** On connect: a new server instance whose sessions lost their tabs → offer (or do) the restore. */
  async check(server: string, opts: { auto?: boolean; tries?: number } = {}) {
    const snap = this.read(server);
    const inst = await this.instance(server);
    // Not answering yet (just after boot): look again shortly.
    if (!inst) {
      if ((opts.tries ?? 0) < 20) setTimeout(() => this.check(server, { ...opts, tries: (opts.tries ?? 0) + 1 }).catch(() => {}), 3000);
      return;
    }
    if (this.pending[server]?.length) return;
    if (!snap || snap.instance === inst) {
      this.instances[server] = inst;
      return;
    }
    const list = (await rex.call<{ sessions: { session_id: string; label: string }[] }>(server, "session.list").catch(() => null))?.sessions ?? [];
    const out: Candidate[] = [];
    for (const s of snap.sessions) {
      const now = list.find((x) => x.session_id === s.id) ?? list.find((x) => x.label === s.label && !snap.sessions.some((y) => y.id === x.session_id));
      if (now) {
        const v = await rex.call<View>(server, "session.view", { session_id: now.session_id }).catch(() => null);
        if (!v) continue;
        const lost = missingWindows(s.windows, v.windows);
        if (lost.length) out.push({ ...s, windows: lost, full: s.windows, id: now.session_id, exists: true });
      } else out.push({ ...s, exists: false });
    }
    if (!out.length) {
      this.instances[server] = inst;
      return;
    }
    this.pending[server] = out;
    const mode = opts.auto === undefined ? settings["session.restore"] : opts.auto ? "auto" : "ask";
    if (mode === "off") {
      delete this.pending[server];
      this.instances[server] = inst;
      return;
    }
    if (mode === "auto") {
      this.instances[server] = inst;
      await this.restore(server);
      return;
    }
    const tabs = out.reduce((n, s) => n + s.windows.length, 0);
    const all = out.flatMap((s) => s.windows.flatMap((w) => panesOf(w.layout)));
    const cl = conversations(all.flatMap((p) => agentOfPane(p)?.kind ?? []));
    notify(`${out.map((s) => s.label).join(", ")}: ${tabs} ${tabs === 1 ? "tab" : "tabs"}${cl ? `, ${cl}` : ""}.`, "info", {
      title: `Restore ${out.length} ${out.length === 1 ? "session" : "sessions"} from before the restart?`,
      key: `restore:${server}`,
      timeout: 0,
      action: { label: "Restore", run: () => this.restore(server) },
    });
    this.instances[server] = inst;
  }

  /** Take back what a restore made: its tabs, and the sessions it made again. */
  async undo(server: string, made: { session: string; window?: string; created?: boolean }[]) {
    for (const m of made) {
      if (m.created) await rex.call(server, "session.destroy", { session_id: m.session }).catch(() => {});
      else if (m.window) await rex.call(server, "session.close_window", { session_id: m.session, window_id: m.window }).catch(() => {});
    }
    notify("Restore undone.", "info", { key: `restore:${server}` });
  }

  dismiss(server: string) {
    delete this.pending[server];
  }

  /** Make the pending sessions' tabs again. Returns the sessions it touched. */
  async restore(server: string): Promise<string[]> {
    const list = this.pending[server] ?? [];
    if (!list.length || this.busy) return [];
    this.busy = true;
    const done: string[] = [];
    // What this restore made, for Undo.
    const made: { session: string; window?: string; created?: boolean }[] = [];
    const typed: { session: string; block: string; text: string; kind: AgentId }[] = [];
    /** Folders where a pane goes on with the latest conversation already. */
    const latest = new Set<string>();
    try {
      for (const s of list) {
        let sid = s.id;
        let windows = s.windows;
        let before: string | undefined;
        if (!s.exists) {
          sid = (await rex.call<{ session_id: string }>(server, "session.create", { label: s.label })).session_id;
          made.push({ session: sid, created: true });
        } else {
          // Only what is still missing now (it may have been brought back another way meanwhile).
          const v = await rex.call<View>(server, "session.view", { session_id: sid }).catch(() => null);
          windows = missingWindows(s.full ?? s.windows, v?.windows ?? []);
          if (!windows.length) continue;
          before = v?.windows?.[0]?.window_id;
        }
        // Tabs that were ahead of the ones the session kept go back ahead of them.
        const full = s.full ?? s.windows;
        const firstKept = full.findIndex((w) => !windows.includes(w));
        for (const w of windows) {
          const r = await rex.call<{ block_ids: (string | null)[]; window_id?: string }>(server, "session.new_window", {
            session_id: sid,
            layout: toLayout(w.layout),
            focus: false,
            ...(w.label ? { window_label: w.label } : {}),
          });
          if (r.window_id && s.exists) made.push({ session: sid, window: r.window_id });
          if (before && r.window_id && firstKept >= 0 && full.indexOf(w) < firstKept)
            await rex.call(server, "session.move_window", { session_id: sid, window_id: r.window_id, before_window_id: before }).catch(() => {});
          panesOf(w.layout).forEach((p, i) => {
            const b = r.block_ids[i];
            const a = agentOfPane(p);
            if (!b || !a) return;
            const dir = `${a.kind}|${p.wsl ?? ""}|${a.dir ?? p.cwd ?? ""}`;
            const cmd = a.id ? AGENTS[a.kind].resume(a.id) : AGENTS[a.kind].resumeLatest?.(latest.has(dir));
            if (!a.id) latest.add(dir);
            // In self-tests: not run, only printed.
            if (cmd) typed.push({ session: sid, block: b, text: `${(window as any).__rexResumeCmd ?? ""}${cmd}\r`, kind: a.kind });
          });
        }
        done.push(sid);
      }
      // Give the shells a moment to start, then resume each conversation.
      if (typed.length) await new Promise((r) => setTimeout(r, (window as any).__rexRestoreDelay ?? 3500));
      this.errors = [];
      for (const t of typed)
        await rex.call(server, "com.superlogical.terminal.write", { session_id: t.session, block_id: t.block, args: { data: t.text } }).catch((e) => this.errors.push(`${e}`));
      delete this.pending[server];
      const tabs = made.filter((m) => m.window).length + list.filter((s) => !s.exists).reduce((n, s) => n + s.windows.length, 0);
      const resumed = conversations(typed.map((t) => t.kind));
      if (tabs)
        notify(`Restored ${tabs} ${tabs === 1 ? "tab" : "tabs"} from before the restart${resumed ? `, ${resumed} resumed` : ""}.`, "success", {
          key: `restore:${server}`,
          timeout: 10_000,
          action: { label: "Undo", run: () => this.undo(server, made) },
        });
    } catch (e) {
      notify(`Restore failed: ${e}`, "error", { key: `restore:${server}` });
    } finally {
      this.busy = false;
    }
    await this.snapshot(server).catch(() => {});
    return done;
  }
}

export const restore = new RestoreStore();
