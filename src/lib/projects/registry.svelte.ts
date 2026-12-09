// The project registry: one project folder = one Rex session. Kept on this PC
// as projects.json in the app config dir (src-tauri/src/projects.rs); self-tests
// use a temp file. A project can live on several hosts (the same repository on
// This PC and on a build box), each with its own folder and session.
//
// A host's session is found by the link stored here (server + session_id)
// first, then by a session whose label is the folder's name, then by a session
// whose terminals work in the folder (folders.svelte.ts), so a session made by
// hand (or before the link was saved) is picked up too. Nothing here ever
// renames or ends a session.
import { invoke } from "@tauri-apps/api/core";
import type { Session } from "$lib/rex";
import type { Template } from "$lib/g/templates.svelte";
import { baseName, isInside, normPath, samePath } from "./paths";
import { sessionDirs } from "./folders.svelte";

export type ProjectHost = {
  server: string;
  path: string;
  /** The folder's first session. */
  session_id?: string;
  /** More sessions made in the project ("New session in project"). */
  sessions?: string[];
  /** The session used last: a click on the project goes back to it. */
  lastSession?: string;
  /** Sessions made in a worktree of their own (`.claude/worktrees/<name>`), with its branch. */
  worktrees?: ProjectWorktree[];
};
export type ProjectWorktree = { session_id: string; path: string; branch: string; name: string };
/** The worktree a session was made in, if any. */
export function worktreeOf(server: string, session_id: string): { project: Project; host: ProjectHost; wt: ProjectWorktree } | null {
  for (const project of projects.list)
    for (const host of project.hosts) {
      const wt = host.server === server ? host.worktrees?.find((w) => w.session_id === session_id) : undefined;
      if (wt) return { project, host, wt };
    }
  return null;
}
export type Project = {
  id: string;
  name: string;
  hosts: ProjectHost[];
  /** Tabs and splits to start the session with; pane folders under the project are relative ("./sub"). */
  layout?: Template;
  pinned?: boolean;
  /** ms since epoch. */
  lastOpened?: number;
  /** Place in the sidebar when sorted by hand (drag). */
  order?: number;
};

export const projects = $state<{ list: Project[]; loaded: boolean; path: string }>({ list: [], loaded: false, path: "" });

let loading: Promise<Project[]> | null = null;

function valid(p: any): p is Project {
  return p && typeof p.id === "string" && typeof p.name === "string" && Array.isArray(p.hosts);
}

export function loadProjects(force = false): Promise<Project[]> {
  if (loading && !force) return loading;
  return (loading = invoke<{ projects: unknown[]; path: string }>("rex_projects_load").then((r) => {
    projects.list = (r.projects ?? []).filter(valid).map((p) => ({
      ...p,
      hosts: p.hosts.filter((h) => h && typeof h.server === "string" && typeof h.path === "string"),
    }));
    projects.path = r.path;
    projects.loaded = true;
    return projects.list;
  }));
}

export async function saveProjects() {
  await invoke("rex_projects_save", { projects: $state.snapshot(projects.list) });
}

const newId = () => `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The project and host entry for a folder on a server. */
export function findHost(server: string, path: string): { project: Project; host: ProjectHost } | null {
  for (const project of projects.list)
    for (const host of project.hosts) if (host.server === server && samePath(host.path, path)) return { project, host };
  return null;
}

/** The entry for a folder, added (to `into`, else as a new project named after the folder) if missing. Not saved. */
export function ensureHost(server: string, path: string, into?: Project): { project: Project; host: ProjectHost } {
  const found = findHost(server, path);
  if (found) return found;
  let project = into ? projects.list.find((p) => p.id === into.id) : undefined;
  if (!project) {
    projects.list.push({ id: newId(), name: baseName(path), hosts: [] });
    project = projects.list[projects.list.length - 1];
  }
  project.hosts.push({ server, path });
  return { project, host: project.hosts[project.hosts.length - 1] };
}

const hostKey = (h: ProjectHost) => `${h.server}|${normPath(h.path)}`;

/**
 * Which session is each project folder's on a server, one session per folder:
 * 1. the linked one (opened as the project before),
 * 2. else one labelled with the folder's name,
 * 3. else one whose terminals work in the folder (the deepest project folder
 *    holding the most of its terminals wins; `dirsOf` says where they are).
 * Sessions none of these give stay unassigned ("Other").
 */
export function assignSessions(server: string, sessions: Session[], dirsOf: (session_id: string) => string[] = (sid) => sessionDirs(server, sid)): Map<string, Session> {
  const out = new Map<string, Session>();
  const used = new Set<string>();
  const hosts = projects.list.flatMap((p) => p.hosts).filter((h) => h.server === server);
  const take = (h: ProjectHost, s: Session | undefined) => {
    if (!s || used.has(s.session_id) || out.has(hostKey(h))) return;
    out.set(hostKey(h), s);
    used.add(s.session_id);
  };
  for (const h of hosts) if (h.session_id) take(h, sessions.find((s) => s.session_id === h.session_id));
  for (const h of hosts) if (!out.has(hostKey(h))) take(h, sessions.find((s) => !used.has(s.session_id) && s.label === baseName(h.path)));
  const free = () => hosts.filter((h) => !out.has(hostKey(h)));
  if (!free().length) return out;
  // By folder: each unclaimed session picks its deepest project folder; a folder keeps the session with the most terminals in it.
  const bids: { h: ProjectHost; s: Session; n: number }[] = [];
  for (const s of sessions) {
    if (used.has(s.session_id)) continue;
    const dirs = dirsOf(s.session_id);
    if (!dirs.length) continue;
    let best: { h: ProjectHost; n: number; depth: number } | null = null;
    for (const h of free()) {
      const n = dirs.filter((d) => isInside(d, h.path)).length;
      const depth = normPath(h.path).length;
      if (n && (!best || depth > best.depth || (depth === best.depth && n > best.n))) best = { h, n, depth };
    }
    if (best) bids.push({ h: best.h, s, n: best.n });
  }
  bids.sort((a, b) => b.n - a.n);
  for (const b of bids) take(b.h, b.s);
  return out;
}

/** A host's session among its server's sessions (see assignSessions). */
export function hostSession(host: ProjectHost, sessions: Session[]): Session | undefined {
  return assignSessions(host.server, sessions).get(hostKey(host));
}

/** `name-2`, `name-3`, … : sessions made in a project after its first. */
const numbered = (label: string, base: string) => label === base || (label.startsWith(base + "-") && /^\d+$/.test(label.slice(base.length + 1)));

/**
 * All sessions of each project folder on a server: its first (assignSessions), then
 * the ones made in it (`host.sessions`), labelled `<folder>-N`, or whose terminals all
 * work in it (the deepest project folder holding them). The rest are "Other".
 */
export function assignAll(server: string, sessions: Session[], dirsOf: (session_id: string) => string[] = (sid) => sessionDirs(server, sid)): Map<string, Session[]> {
  const first = assignSessions(server, sessions, dirsOf);
  const hosts = projects.list.flatMap((p) => p.hosts).filter((h) => h.server === server);
  const out = new Map<string, Session[]>();
  const used = new Set<string>();
  for (const h of hosts) {
    const s = first.get(hostKey(h));
    out.set(hostKey(h), s ? [s] : []);
    if (s) used.add(s.session_id);
  }
  const add = (h: ProjectHost, s: Session) => {
    if (used.has(s.session_id)) return;
    out.get(hostKey(h))!.push(s);
    used.add(s.session_id);
  };
  for (const h of hosts) for (const id of h.sessions ?? []) {
    const s = sessions.find((x) => x.session_id === id);
    if (s) add(h, s);
  }
  for (const h of hosts) for (const s of sessions) if (!used.has(s.session_id) && s.label && numbered(s.label, baseName(h.path)) && s.label !== baseName(h.path)) add(h, s);
  for (const s of sessions) {
    if (used.has(s.session_id)) continue;
    const dirs = dirsOf(s.session_id);
    if (!dirs.length) continue;
    let best: { h: ProjectHost; depth: number } | null = null;
    for (const h of hosts) {
      if (!dirs.every((d) => isInside(d, h.path))) continue;
      const depth = normPath(h.path).length;
      if (!best || depth > best.depth) best = { h, depth };
    }
    if (best) add(best.h, s);
  }
  return out;
}

/** A host's sessions, its first one first (see assignAll). */
export function hostSessions(host: ProjectHost, sessions: Session[]): Session[] {
  return assignAll(host.server, sessions).get(hostKey(host)) ?? [];
}

/** The session a click on the host opens: the one used last, else its first. */
export function hostCurrent(host: ProjectHost, sessions: Session[]): Session | undefined {
  const all = hostSessions(host, sessions);
  return all.find((s) => s.session_id === host.lastSession) ?? all[0];
}

/** A label for one more session in a folder: `name-2`, `name-3`, … (the first free one). */
export function nextLabel(host: ProjectHost, sessions: Session[]): string {
  const base = baseName(host.path);
  const taken = new Set(sessions.map((s) => s.label));
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** The project a session belongs to, if any. */
export function projectOf(server: string, session_id: string, sessions: Session[]): { project: Project; host: ProjectHost } | null {
  const a = assignAll(server, sessions);
  for (const project of projects.list)
    for (const host of project.hosts) if (host.server === server && a.get(hostKey(host))?.some((s) => s.session_id === session_id)) return { project, host };
  return null;
}
export async function renameProject(id: string, name: string) {
  const p = projects.list.find((x) => x.id === id);
  if (!p || !name.trim()) return;
  p.name = name.trim();
  await saveProjects();
}

/** Forget a project. Its sessions keep running and keep their names. */
export async function removeProject(id: string) {
  const i = projects.list.findIndex((x) => x.id === id);
  if (i >= 0) projects.list.splice(i, 1);
  await saveProjects();
}

export async function togglePin(id: string) {
  const p = projects.list.find((x) => x.id === id);
  if (!p) return;
  p.pinned = !p.pinned;
  await saveProjects();
}

/** Pinned first; then in the order set by hand (projects never set fall back to their name), or with ecent most recently opened first. */
export function sortedProjects(list: Project[] = projects.list, recent = false): Project[] {
  const byHand = (a: Project, b: Project) => (a.order ?? Infinity) - (b.order ?? Infinity) || 0;
  return [...list].sort(
    (a, b) =>
      +!!b.pinned - +!!a.pinned ||
      (recent ? (b.lastOpened ?? 0) - (a.lastOpened ?? 0) : byHand(a, b)) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

/** Put id before efore (or last), numbering every project in the order shown. */
export async function moveProject(id: string, before: string | null, recent = false) {
  const order = sortedProjects(projects.list, recent).map((p) => p.id).filter((x) => x !== id);
  const at = before ? order.indexOf(before) : -1;
  order.splice(at < 0 ? order.length : at, 0, id);
  order.forEach((pid, i) => {
    const p = projects.list.find((x) => x.id === pid);
    if (p) p.order = i;
  });
  await saveProjects();
}

/** Folders opened before, most recent first (for "Open project…"). */
export function recentHosts(server?: string): { project: Project; host: ProjectHost }[] {
  return [...projects.list]
    .sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0))
    .flatMap((project) => project.hosts.map((host) => ({ project, host })))
    .filter((x) => !server || x.host.server === server);
}
