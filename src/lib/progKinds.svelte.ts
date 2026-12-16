// Icons for what runs where: a block's program (its foreground process, or
// the app that reported a status), a tab's and a server's OS. A session has none of its own:
// each of its tabs may run another agent. See ui/kinds.ts.
import { procs, progName } from "./procinfo.svelte";
import type { Win } from "./rex";
import { status } from "./status.svelte";
import { osKind, progKind, type Kind } from "./ui/kinds";
import { resources } from "./usage/resources.svelte";

/** WSL distros on this PC (set by the page), for WSL panes' icons and splits. */
export const wsl = $state<{ distros: string[]; byBlock: Record<string, string> }>({ distros: [], byBlock: {} });

const isWsl = (name: string) => /^wsl(host)?$/i.test(name);

/** The distro a WSL pane runs: the one it was opened with, else the only one installed. */
export function wslDistroOf(block: string): string | undefined {
  const mine = wsl.distros.filter((d) => !/^docker-desktop/i.test(d));
  return wsl.byBlock[block] ?? (mine.length === 1 ? mine[0] : undefined);
}

/** Whether a pane is a WSL shell: its terminal started wsl.exe. Linux programs inside it can't be seen from Windows. */
export function isWslPane(server: string, session: string, block: string): boolean {
  const i = procs.info[`${server}|${session}|${block}`];
  return isWsl(progName(i?.child)) || isWsl(progName(i?.fg));
}

export function blockKind(server: string, session: string, block: string): Kind {
  const fg = procs.info[`${server}|${session}|${block}`]?.fg;
  const app = status.get(server, session, block)?.app ?? status.appOf(server, session, block);
  if (isWslPane(server, session, block) && (!fg || isWsl(progName(fg)))) {
    // An agent inside WSL still names itself through its status.
    const k = progKind("", app);
    if (k.glyph !== "terminal") return k;
    const d = wslDistroOf(block)?.toLowerCase().replace(/[-_]?[\d.]+$/, "");
    return { ...osKind({ platform: "linux", distro: d }), title: `WSL${d ? `: ${wslDistroOf(block)}` : ""}` };
  }
  return progKind(progName(fg), app, `${fg?.script ?? ""} ${fg?.path ?? ""}`);
}

export const isAgent = (k: Kind) => ["claude", "codex", "gemini", "copilot", "cursor"].includes(k.brand ?? "") || k.glyph === "prog-agent";

/** A tab's icon: what its focused pane runs, or the agent in another of its panes when that one runs none. */
export function windowKind(server: string, session: string, w: Win): Kind {
  const blocks = w.layers.flatMap((l) => l.blocks ?? []).map((b) => b.block_id);
  const own = blockKind(server, session, w.focused_block_id ?? blocks[0] ?? "");
  return isAgent(own) ? own : (blocks.map((b) => blockKind(server, session, b)).find(isAgent) ?? own);
}

/** README demo only: servers shown as another OS (they are all throwaway Windows servers). */
export const demoOs = $state<Record<string, { platform: string; distro?: string }>>({});

export function serverKind(srv: { id: string; kind: string; status?: string }): Kind {
  const demo = demoOs[srv.id];
  if (demo) return osKind({ platform: demo.platform, distro: demo.distro, kind: srv.kind });
  const res = resources.hosts[srv.id]?.res;
  const platform = srv.status === "connected" ? procs.platformOf(srv.id) : (procs.platform[srv.id] ?? "");
  return osKind({ platform, os: res?.os, distro: res?.distro, kind: srv.kind });
}
