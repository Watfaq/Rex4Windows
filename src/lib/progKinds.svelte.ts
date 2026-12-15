// Icons for what runs where: a block's program (its foreground process, or
// the app that reported a status), a session's (its agent if one runs, else
// its first recognizable program) and a server's OS. See ui/kinds.ts.
import { procs, progName } from "./procinfo.svelte";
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

const isAgent = (k: Kind) => ["claude", "gemini", "copilot", "cursor"].includes(k.brand ?? "") || k.glyph === "prog-codex" || k.glyph === "prog-agent";

export function sessionKind(server: string, session: string): Kind {
  const prefix = `${server}|${session}|`;
  let best: Kind | null = null;
  // Also panes only known by the status their program reported.
  for (const key of new Set([...Object.keys(procs.info), ...Object.keys(status.apps)])) {
    if (!key.startsWith(prefix)) continue;
    const k = blockKind(server, session, key.slice(prefix.length));
    if (isAgent(k)) return k;
    if (!best && k.glyph !== "terminal") best = k;
  }
  return best ?? progKind("");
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
