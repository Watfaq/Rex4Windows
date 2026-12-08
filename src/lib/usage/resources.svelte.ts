// CPU and memory per server (usage_resources in src-tauri/src/usage), polled
// every few seconds while the window is visible. Per-pane numbers (the pane's
// process tree) are only read while a detail view wants them (the server's
// hover card, the agents dashboard).
import { invoke } from "@tauri-apps/api/core";
import type { ServerInfo } from "../rex";
import { poll } from "./poll.svelte";
import { paneIndex, type PaneRef } from "./panes.svelte";

export type ProcRes = { pid: number; cpu: number | null; mem: number; count: number };
export type Res = {
  os: string;
  distro?: string | null;
  cpu: number | null;
  cores: number;
  mem_used: number;
  mem_total: number;
  load: [number, number, number] | null;
  procs: ProcRes[];
  at: number;
  source: string;
  approx: boolean;
};
export type PaneRes = PaneRef & ProcRes;
export type HostRes = { res?: Res; error?: string; cpu: number[]; mem: number[]; panes: PaneRes[] };

export const HISTORY = 60;
const EVERY = 3000;

/** Servers usage can reach: this PC, WSL, ssh. */
export function usageCapable(s: Pick<ServerInfo, "kind" | "status">, autotest: boolean) {
  if (s.status !== "connected") return false;
  return s.kind === "local" || (!autotest && (s.kind === "ssh" || s.kind === "wsl"));
}

class ResourceStore {
  hosts = $state<Record<string, HostRes>>({});
  /** Completed polls, for tests. */
  ticks = $state(0);
  private wants: Record<string, number> = {};
  private servers: () => Pick<ServerInfo, "id" | "kind" | "status">[] = () => [];
  private autotest = false;
  private handle: ReturnType<typeof poll> | null = null;

  start(servers: () => Pick<ServerInfo, "id" | "kind" | "status">[], autotest: boolean) {
    this.servers = servers;
    this.autotest = autotest;
    this.handle ??= poll(() => this.tick(), () => EVERY);
  }

  /** A detail view wants per-pane numbers for `server` (or "*" for all) until the returned function is called. */
  want(server: string) {
    this.wants[server] = (this.wants[server] ?? 0) + 1;
    this.handle?.now();
    return () => {
      this.wants[server]--;
    };
  }

  private wanted(server: string) {
    return (this.wants[server] ?? 0) > 0 || (this.wants["*"] ?? 0) > 0;
  }

  async sample(server: string) {
    const detail = this.wanted(server);
    if (detail) await paneIndex.refresh(server);
    const panes = detail ? (paneIndex.panes[server] ?? []).filter((p) => p.pid) : [];
    const h = (this.hosts[server] ??= { cpu: [], mem: [], panes: [] });
    try {
      const res = await invoke<Res>("usage_resources", { server, pids: panes.map((p) => p.pid!) });
      h.res = res;
      h.error = undefined;
      if (res.cpu != null) h.cpu = [...h.cpu, res.cpu].slice(-HISTORY);
      if (res.mem_total) h.mem = [...h.mem, (res.mem_used / res.mem_total) * 100].slice(-HISTORY);
      if (detail) {
        const byPid = new Map(res.procs.map((p) => [p.pid, p]));
        h.panes = panes.filter((p) => byPid.has(p.pid!)).map((p) => ({ ...p, ...byPid.get(p.pid!)! }));
      }
    } catch (e) {
      h.error = `${e}`;
    }
  }

  private async tick() {
    const list = this.servers().filter((s) => usageCapable(s, this.autotest));
    await Promise.all(list.map((s) => this.sample(s.id)));
    this.ticks++;
  }

  /** Run a poll now (tests, opening a card). */
  kick() {
    this.handle?.now();
  }
}

export const resources = new ResourceStore();
