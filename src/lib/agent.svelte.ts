// This PC's SSH agent in Rex terminals (src-tauri/src/agent.rs).
// - This PC: terminals the app creates get SSH_AUTH_SOCK for the app's relay
//   pipe (done in rex_call); nothing to do here but show it.
// - ssh:// servers: when a session is opened, forward the agent to it with
//   `ssh -A … rex forward ssh-agent`, unless another client that is still
//   connected already forwards one there (Rex keeps one per session and the
//   newest wins, so that would take it over).
import { invoke } from "@tauri-apps/api/core";
import { rex, type ServerInfo } from "./rex";
import { settings } from "./settings.svelte";

export type ForwardState = { server: string; session: string; running: boolean; since: number; error: string | null };
export type AgentStatus = { local: string | null; local_error: string | null; forwards: ForwardState[] };

class AgentStore {
  status = $state<AgentStatus>({ local: null, local_error: null, forwards: [] });
  /** server|session → why no forward was started (another client's agent). */
  skipped = $state<Record<string, string>>({});

  async refresh() {
    try {
      this.status = await invoke<AgentStatus>("agent_status");
    } catch {
      // Not in Tauri.
    }
  }

  wants(srv: Pick<ServerInfo, "id" | "address">) {
    return /^ssh:\/\//i.test(srv.address) && settings["agent.forward"] && !settings["agent.forwardOff"].includes(srv.id);
  }

  of(server: string, session: string) {
    return this.status.forwards.find((f) => f.server === server && f.session === session) ?? null;
  }

  /** Another connected client's agent forward in the session, if any. */
  private async othersAgent(server: string, session: string, me: string | undefined): Promise<string | null> {
    try {
      const blocks = (await rex.call(server, "session.list_blocks", { session_id: session }))?.blocks ?? [];
      const clients = ((await rex.call(server, "session.list_clients", { session_id: session }))?.clients ?? []) as { client_id?: string; id?: string; info?: { label?: string; name?: string; platform?: string } }[];
      for (const b of blocks) {
        if (!String(b.flavor ?? "").startsWith("com.superlogical.tunnel")) continue;
        const info = await rex.call(server, "com.superlogical.tunnel.info", { session_id: session, block_id: b.block_id, args: {} }).catch(() => null);
        if (!info?.ssh_agent || !info.last_owner || info.last_owner === me) continue;
        const c = clients.find((x) => (x.client_id ?? x.id) === info.last_owner);
        if (c && !/lost|disconnect/i.test(String((c as any).connection_state ?? ""))) return c.info?.label || [c.info?.name, c.info?.platform].filter(Boolean).join(" on ") || info.last_owner;
      }
    } catch {
      // Unknown: forward anyway.
    }
    return null;
  }

  /** Called when a session is opened. */
  async ensure(srv: Pick<ServerInfo, "id" | "address">, session: string, me: string | undefined) {
    if (!this.wants(srv)) return;
    const key = `${srv.id}|${session}`;
    if (this.of(srv.id, session)?.running) return;
    // Remembered even when another client's forward is there, so that revive() looks again
    // (that forward may end, or turn out to be one whose agent is gone).
    this.remember(key, true);
    let other = await this.othersAgent(srv.id, session, me);
    // It may be a forward whose agent is gone (left behind by this PC stopping without closing
    // ssh): end those, then look again.
    if (other && (await invoke<number>("agent_forward_reap", { server: srv.id, session }).catch(() => 0)) > 0) other = await this.othersAgent(srv.id, session, me);
    if (other) {
      this.skipped[key] = other;
      return;
    }
    delete this.skipped[key];
    try {
      await invoke<ForwardState>("agent_forward", { server: srv.id, session });
    } catch (e) {
      console.warn("agent_forward", e);
    }
    await this.refresh();
  }

  // Sessions this app forwards to, kept across restarts: a restart (or a dropped ssh) ends the
  // forward, and the session's terminals would get "Connection refused" until it is opened again.
  private remembered(): string[] {
    try {
      return JSON.parse(localStorage.getItem("rex4w.agentForwards") ?? "[]");
    } catch {
      return [];
    }
  }
  private remember(key: string, on: boolean) {
    const s = new Set(this.remembered());
    on ? s.add(key) : s.delete(key);
    localStorage.setItem("rex4w.agentForwards", JSON.stringify([...s]));
  }
  /** Forward again to the sessions it forwarded to that still exist on a connected server (at start, on
   * reconnect, and now and then): a forward that ended (app restart, ssh dropped) comes back. */
  async revive(srv: Pick<ServerInfo, "id" | "address">, sessions: string[], me: string | undefined) {
    if (!this.wants(srv)) return;
    await this.refresh();
    for (const key of this.remembered().filter((k) => k.startsWith(`${srv.id}|`))) {
      const session = key.slice(srv.id.length + 1);
      if (!sessions.includes(session)) {
        this.remember(key, false);
        continue;
      }
      if (!this.of(srv.id, session)?.running) await this.ensure(srv, session, me);
    }
  }

  async stop(server: string) {
    await invoke("agent_forward_stop", { server, session: null }).catch(() => {});
    await this.refresh();
  }
}

export const agent = new AgentStore();
