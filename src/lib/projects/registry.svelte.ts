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

export type ProjectHost = { server: string; path: string; session_id?: string };
export type Project = {
  id: string;
  name: string;
  hosts: ProjectHost[];
  /** Tabs and splits to start the session with; pane folders under the project are relative ("./sub"). */
  layout?: Template;
  pinned?: boolean;
  /** ms since epoch. */
  lastOpened?: number;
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

/** The project a session belongs to, if any. */
export function projectOf(server: string, session_id: string, sessions: Session[]): { project: Project; host: ProjectHost } | null {
  const a = assignSessions(server, sessions);
  for (const project of projects.list)
    for (const host of project.hosts) if (host.server === server && a.get(hostKey(host))?.session_id === session_id) return { project, host };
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

/** Pinned first, then most recently opened, then by name. */
export function sortedProjects(list: Project[] = projects.list): Project[] {
  return [...list].sort((a, b) => +!!b.pinned - +!!a.pinned || (b.lastOpened ?? 0) - (a.lastOpened ?? 0) || a.name.localeCompare(b.name));
}

/** Folders opened before, most recent first (for "Open project…"). */
export function recentHosts(server?: string): { project: Project; host: ProjectHost }[] {
  return [...projects.list]
    .sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0))
    .flatMap((project) => project.hosts.map((host) => ({ project, host })))
    .filter((x) => !server || x.host.server === server);
}
