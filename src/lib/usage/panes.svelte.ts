// Every terminal pane of a server, across all its sessions, with the pid of
// the process the terminal started (the root of the pane's process tree).
// Read with session.list, session.list_blocks and the terminal's `process`
// method; refreshed only while something shows per-pane numbers.
import { rex } from "../rex";
import { procs } from "../procinfo.svelte";

export type PaneRef = { server: string; session: string; block: string; label: string; sessionLabel: string; pid?: number };

class PaneIndex {
  panes = $state<Record<string, PaneRef[]>>({});
  private at: Record<string, number> = {};
  private busy = new Set<string>();
  private pids: Record<string, number> = {};

  async refresh(server: string, maxAge = 20000) {
    if (this.busy.has(server) || Date.now() - (this.at[server] ?? 0) < maxAge) return;
    this.busy.add(server);
    try {
      const list = await rex.call<{ sessions: { session_id: string; label: string }[] }>(server, "session.list");
      const out: PaneRef[] = [];
      for (const s of list.sessions ?? []) {
        const r = await rex
          .call<{ blocks: { block_id: string; label: string; creator_name?: string }[] }>(server, "session.list_blocks", { session_id: s.session_id })
          .catch(() => ({ blocks: [] }));
        for (const b of r.blocks ?? []) {
          if (!(b.creator_name ?? "").startsWith("com.superlogical.terminal")) continue;
          const key = `${server}|${s.session_id}|${b.block_id}`;
          if (this.pids[key] === undefined) {
            const p = await rex
              .call<{ child?: { pid: number } | null }>(server, "com.superlogical.terminal.process", { session_id: s.session_id, block_id: b.block_id, args: {} })
              .catch(() => null);
            if (p?.child?.pid) this.pids[key] = p.child.pid;
          }
          procs.ensure(server, s.session_id, b.block_id);
          out.push({ server, session: s.session_id, block: b.block_id, label: b.label, sessionLabel: s.label || s.session_id.slice(0, 8), pid: this.pids[key] });
        }
      }
      this.panes[server] = out;
      this.at[server] = Date.now();
    } catch {
      // Not connected.
    } finally {
      this.busy.delete(server);
    }
  }

  /** Forget a server's list so the next refresh reads it again. */
  stale(server: string) {
    this.at[server] = 0;
  }
}

export const paneIndex = new PaneIndex();
