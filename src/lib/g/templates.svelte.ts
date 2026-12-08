// Workspace templates: a session's layout (tabs, splits, each pane's working
// directory and command) saved locally as `templates.json` in the app config
// dir (src-tauri/src/workspace.rs), and recreated on any server with one
// session.create call whose initial_windows hold the whole layout tree.
//
// What a pane runs comes from, in order: what this app started it with (when it
// came from a template), its chosen Program Resume record (OSC 7577, the only
// place Rex reports a full command line), else nothing (the default shell).
// The directory comes from the resume record, terminal.pwd (OSC 7), or the
// foreground process's cwd from terminal.process.
import { invoke } from "@tauri-apps/api/core";
import { rex, SHELL, type LayoutNode, type View } from "$lib/rex";
import { pwdToPath } from "$lib/tools";

export type TPane = { label?: string; cwd?: string; command?: string[]; shell?: string };
export type TNode =
  | { pane: TPane }
  | { split: { direction: "horizontal" | "vertical"; ratio: number; before: TNode; after: TNode } };
export type TWindow = { label?: string; layout: TNode };
export type Template = {
  name: string;
  created: string;
  source: { server: string; platform: string; session?: string };
  windows: TWindow[];
};

export const store = $state<{ list: Template[]; loaded: boolean; path: string }>({ list: [], loaded: false, path: "" });

export async function loadTemplates() {
  const r = await invoke<{ templates: Template[]; path: string }>("rex_templates_load");
  store.list = (r.templates ?? []).filter((t) => t && typeof t.name === "string" && Array.isArray(t.windows));
  store.path = r.path;
  store.loaded = true;
  return store.list;
}

async function persist() {
  await invoke("rex_templates_save", { templates: $state.snapshot(store.list) });
}

/** A name not used yet: "x", "x (2)", ... */
export function freeName(name: string, except?: string) {
  const taken = new Set(store.list.map((t) => t.name).filter((n) => n !== except));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} (${i})`)) return `${name} (${i})`;
}

export async function addTemplate(t: Template) {
  t.name = freeName(t.name.trim() || "Template");
  store.list.push(t);
  await persist();
  return t;
}

export async function renameTemplate(name: string, to: string) {
  const t = store.list.find((x) => x.name === name);
  if (!t || !to.trim() || to.trim() === name) return t;
  t.name = freeName(to.trim(), name);
  await persist();
  return t;
}

export async function deleteTemplate(name: string) {
  const i = store.list.findIndex((x) => x.name === name);
  if (i >= 0) store.list.splice(i, 1);
  await persist();
}

/** Save after editing a template's panes in place. */
export const saveTemplates = persist;

// ---------------------------------------------------------------- capture

/** Options this app created blocks with (from templates), by `server|block`. */
const started = new Map<string, TPane>();

const isWindows = (platform: string) => platform.startsWith("windows");

/** A pwd as the native path the server's shells take (`/C:/x` → `C:\x` on Windows). */
export function nativePath(p: string | null | undefined, windows: boolean) {
  if (!p) return undefined;
  if (windows && /^\/[A-Za-z]:([\\/]|$)/.test(p)) return p.slice(1).replace(/\//g, "\\");
  return p;
}

async function blockCall(server: string, session: string, block: string, method: string) {
  return rex.call(server, method, { session_id: session, block_id: block, args: {} }).catch(() => null);
}

/** What a terminal pane runs and where. */
export async function paneInfo(server: string, session: string, block: string, windows: boolean): Promise<TPane> {
  const known = started.get(`${server}|${block}`);
  const [pwd, proc, resume] = await Promise.all([
    blockCall(server, session, block, "com.superlogical.terminal.pwd"),
    blockCall(server, session, block, "com.superlogical.terminal.process"),
    blockCall(server, session, block, "com.superlogical.terminal.program_resume_records"),
  ]);
  const recs: any[] = resume?.records ?? [];
  const rec = recs.find((r) => r.chosen) ?? recs[0];
  const cwd =
    nativePath(pwdToPath(pwd?.pwd), windows) ?? rec?.cwd ?? proc?.foreground?.cwd ?? proc?.child?.cwd ?? known?.cwd ?? undefined;
  const out: TPane = { cwd };
  if (known?.command?.length) {
    out.command = known.command;
    if (known.shell) out.shell = known.shell;
  } else if (Array.isArray(rec?.command) && rec.command.length) out.command = rec.command;
  return out;
}

function toNode(n: LayoutNode | null, panes: Map<string, TPane>): TNode | null {
  if (!n) return null;
  if (n.block_id) return { pane: panes.get(n.block_id) ?? {} };
  if (n.split) {
    const before = toNode(n.split.before, panes);
    const after = toNode(n.split.after, panes);
    if (!before || !after) return before ?? after;
    const direction = n.split.direction === "vertical" ? "vertical" : "horizontal";
    return { split: { direction, ratio: +n.split.ratio.toFixed(4), before, after } };
  }
  return null;
}

/** Read a session's layout into a template (not saved). Floating layers are left out. */
export async function captureTemplate(server: string, session: string, name: string): Promise<Template> {
  const [view, ver] = await Promise.all([
    rex.call<View>(server, "session.view", { session_id: session }),
    rex.call(server, "server.version").catch(() => null),
  ]);
  const platform = String(ver?.platform ?? "");
  const windows = isWindows(platform);
  const out: TWindow[] = [];
  for (const w of view.windows ?? []) {
    const tiled = w.layers.find((l) => l.kind === "tiled") ?? w.layers[0];
    if (!tiled?.layout) continue;
    const blocks = tiled.blocks ?? [];
    const panes = new Map<string, TPane>();
    await Promise.all(
      blocks.map(async (b) => {
        const terminal = (b.creator_name ?? "").startsWith("com.superlogical.terminal") || (b.flavor ?? "") === SHELL;
        const p: TPane = terminal ? await paneInfo(server, session, b.block_id, windows) : {};
        if (b.label && b.label !== "shell") p.label = b.label;
        panes.set(b.block_id, p);
      }),
    );
    const layout = toNode(tiled.layout, panes);
    if (layout) out.push({ ...(w.label ? { label: w.label } : {}), layout });
  }
  if (!out.length) throw new Error("the session has no panes to save");
  return { name, created: new Date().toISOString(), source: { server, platform, session: view.label }, windows: out };
}

// ---------------------------------------------------------------- recreate

export function countPanes(n: TNode): number {
  return "pane" in n ? 1 : countPanes(n.split.before) + countPanes(n.split.after);
}

export function panesOf(n: TNode, out: TPane[] = []): TPane[] {
  if ("pane" in n) out.push(n.pane);
  else {
    panesOf(n.split.before, out);
    panesOf(n.split.after, out);
  }
  return out;
}

/** A layout for session.create / session.new_window. `keep` false drops
 * directories and commands (another kind of machine). */
export function toLayout(n: TNode, keep: boolean): any {
  if ("pane" in n) {
    const p = n.pane;
    const options: Record<string, unknown> = {};
    if (keep && p.cwd) options.cwd = p.cwd;
    if (keep && p.command?.length) options.command = p.command;
    if (keep && p.shell) options.shell = p.shell;
    return { block: { flavor: SHELL, ...(p.label ? { label: p.label } : {}), ...(Object.keys(options).length ? { options } : {}) } };
  }
  const s = n.split;
  return { split: { direction: s.direction, ratio: Math.min(0.95, Math.max(0.05, s.ratio || 0.5)), before: toLayout(s.before, keep), after: toLayout(s.after, keep) } };
}

/** Create a session from a template on a server. Returns the new session and
 * whether directories and commands were kept. */
export async function openTemplate(server: string, t: Template, label?: string) {
  const ver = await rex.call(server, "server.version").catch(() => null);
  const platform = String(ver?.platform ?? "");
  // Paths and commands only make sense on the same kind of machine.
  const keep = !t.source.platform || !platform || isWindows(platform) === isWindows(t.source.platform);
  const r = await rex.call(server, "session.create", {
    label: label ?? t.name,
    initial_windows: t.windows.map((w) => ({ ...(w.label ? { window_label: w.label } : {}), layout: toLayout(w.layout, keep) })),
  });
  // Remember what each block was started with, for saving it again later.
  (r.initial_windows ?? []).forEach((w: { block_ids: string[] }, i: number) => {
    const panes = t.windows[i] ? panesOf(t.windows[i].layout) : [];
    (w.block_ids ?? []).forEach((b, j) => panes[j] && keep && started.set(`${server}|${b}`, { ...panes[j] }));
  });
  return { session_id: r.session_id as string, keep, platform };
}

/** "pwsh -NoLogo" → ["pwsh", "-NoLogo"]; quotes group words. */
export function parseCommand(s: string): string[] | undefined {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out.length ? out : undefined;
}

export function formatCommand(c: string[] | undefined) {
  return (c ?? []).map((a) => (/[\s"]/.test(a) ? (a.includes('"') ? `'${a}'` : `"${a}"`) : a)).join(" ");
}
