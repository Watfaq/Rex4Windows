// Glue between +page.svelte and the features in this folder: palette actions
// and the `g-*` self-tests.
import type { ClientAction } from "$lib/CommandPalette.svelte";
import type { View, Win, ServerInfo } from "$lib/rex";
import { store, loadTemplates, openTemplate } from "./templates.svelte";
import type { SideTab } from "./SidePanel.svelte";
export { runAutotestG } from "./autotestG";

type Ctx = {
  server: string | undefined;
  current: { server: string; session_id: string } | null;
  focused: string | null;
  side: (t: SideTab | null) => void;
  templates: () => void;
  park: (block: string) => unknown;
  parkKeys?: string;
  opened: (server: string, session_id: string) => unknown;
};

let loading: Promise<unknown> | null = null;

export function gActions(c: Ctx): ClientAction[] {
  if (!store.loaded && !loading) loading = loadTemplates().catch(() => {});
  const a: ClientAction[] = [
    { name: "templates.manage", title: "Workspace Templates…", category: "Session", keywords: "layout save open rename delete", run: c.templates },
  ];
  for (const t of store.list)
    a.push({
      name: "templates.open",
      title: `Open Template: ${t.name}`,
      category: "Session",
      args: { name: t.name },
      keywords: "workspace layout",
      run: async () => {
        if (!c.server) throw new Error("no connected server");
        const r = await openTemplate(c.server, t);
        await c.opened(c.server, r.session_id);
      },
    });
  if (!c.current) return a;
  a.push(
    { name: "templates.save", title: "Save Layout as Template…", category: "Session", keywords: "workspace", run: c.templates },
    { name: "files.show", title: "Show Remote Files", category: "Pane", keywords: "browse download upload sidebar", run: () => c.side("files") },
    { name: "drawer.show", title: "Show Pane Drawer", category: "Pane", keywords: "parked detached", run: () => c.side("drawer") },
    { name: "ports.show", title: "Show Listening Ports", category: "Pane", keywords: "forward browser", run: () => c.side("ports") },
  );
  if (c.focused) {
    const b = c.focused;
    a.push({ name: "pane.park", title: "Park Pane in Drawer", category: "Pane", keys: c.parkKeys, keywords: "detach hide drawer keep running", run: () => c.park(b) });
  }
  return a;
}

export type GPage = {
  newSession: (server: string, label?: string | null) => Promise<void>;
  openSession: (server: string, s: { session_id: string; label: string }) => Promise<void>;
  openCreated: (server: string, session_id: string) => Promise<void>;
  refreshSessions: (server: string) => Promise<void>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  sleep: (ms: number) => Promise<unknown>;
  screenOf: (block: string) => string[];
  current: () => { server: string; session_id: string } | null;
  view: () => View | null;
  activeWindow: () => Win | null;
  servers: () => ServerInfo[];
  setSide: (t: SideTab | null) => Promise<void>;
  templates: () => Promise<any>;
};
