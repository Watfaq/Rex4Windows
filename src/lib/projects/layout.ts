// A project's own layout: the workspace template feature (g/templates.svelte.ts)
// with pane folders stored relative to the project root ("./src", "." for the
// root), so the layout fits the project on any host it lives on. Folders
// outside the project stay absolute and are only used on the same kind of
// machine, like commands.
import { rex, SHELL } from "$lib/rex";
import { captureTemplate, type TNode, type TPane, type Template } from "$lib/g/templates.svelte";
import { joinPath, relPath, shellOptionsAt, wslFromUnc } from "./paths";

const isWindows = (platform: string) => platform.startsWith("windows");
const isWslCommand = (c: string[] | undefined) => !!c?.length && /(^|[\\/])wsl(\.exe)?$/i.test(c[0]);

function mapPanes(n: TNode, f: (p: TPane) => TPane): TNode {
  if ("pane" in n) return { pane: f({ ...n.pane }) };
  return { split: { ...n.split, before: mapPanes(n.split.before, f), after: mapPanes(n.split.after, f) } };
}

/** The project's session as a layout to save with the project. */
export async function captureProjectLayout(server: string, session: string, root: string, name: string): Promise<Template> {
  const t = await captureTemplate(server, session, name);
  // A WSL project opened on This PC: its panes report Linux folders.
  const linuxRoot = wslFromUnc(root)?.path;
  t.windows = t.windows.map((w) => ({
    ...w,
    layout: mapPanes(w.layout, (p) => {
      const rel = p.cwd ? (relPath(p.cwd, root) ?? (linuxRoot ? relPath(p.cwd, linuxRoot) : null)) : "";
      if (rel !== null) p.cwd = rel ? `./${rel}` : ".";
      // The WSL shell is started again from the folder.
      if (linuxRoot && isWslCommand(p.command)) delete p.command;
      return p;
    }),
  }));
  return t;
}

/** Create the session for a project host from its saved layout. Returns the
 * session and its new block ids. */
export async function openProjectLayout(server: string, root: string, t: Template, label: string) {
  const ver = await rex.call(server, "server.version").catch(() => null);
  const platform = String(ver?.platform ?? "");
  const same = !t.source.platform || !platform || isWindows(platform) === isWindows(t.source.platform);
  const block = (n: TNode): any => {
    if (!("pane" in n)) {
      const s = n.split;
      return { split: { direction: s.direction, ratio: Math.min(0.95, Math.max(0.05, s.ratio || 0.5)), before: block(s.before), after: block(s.after) } };
    }
    const p = n.pane;
    const relative = !p.cwd || p.cwd === "." || p.cwd.startsWith("./");
    const dir = relative ? joinPath(root, (p.cwd ?? ".").slice(2)) : same ? p.cwd! : root;
    const { wslDistro: _, ...opts } = shellOptionsAt(dir) as Record<string, unknown> & { wslDistro?: string };
    if (same && p.command?.length && !opts.command) {
      opts.command = p.command;
      if (p.shell) opts.shell = p.shell;
    }
    return { block: { flavor: SHELL, ...(p.label ? { label: p.label } : {}), options: opts } };
  };
  const r = await rex.call(server, "session.create", {
    label,
    initial_windows: t.windows.map((w) => ({ ...(w.label ? { window_label: w.label } : {}), layout: block(w.layout) })),
  });
  const blocks: string[] = (r.initial_windows ?? []).flatMap((w: { block_ids?: string[] }) => w.block_ids ?? []);
  return { session_id: r.session_id as string, blocks };
}
