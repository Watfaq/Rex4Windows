// Which clients are attached to a session, and who owns (sizes) each block.
//
// - `session.list_clients` `{session_id}` → `{clients: [{client_id, principal,
//   info? (kind, platform, name, version, label), connected_at, connection_state}]}`.
// - Session events `client_connected`, `client_disconnected`,
//   `client_connection_changed`: the list is read again.
// - Block owners come from `session.view` (`blocks[].owner`), which the page
//   reloads on `session_view_changed` (every `block_owner_changed` sends one).
// - `session.own_block` `{session_id, block_ids, mode: "take"}` makes this
//   client the owner; the terminal then follows this client's size.
// - `com.superlogical.terminal.size` gives the size in effect and its owner.
import { rex } from "./rex";

export type Client = {
  client_id: string;
  principal?: { kind?: string; transport?: string; display?: string; remote_addr?: string; login_name?: string; node?: string };
  info?: { kind?: string; platform?: string; name?: string; version?: string; label?: string };
  connected_at?: string;
  connection_state?: string;
};

const k = (server: string, session: string) => `${server}|${session}`;

/** A short readable name for a client: its label, app name and platform, or who it is. */
export function clientName(c: Client | undefined, fallback = "another client"): string {
  if (!c) return fallback;
  if (c.info?.label) return c.info.label;
  const app = c.info?.name ? `${c.info.name}${c.info.platform ? ` (${c.info.platform})` : ""}` : "";
  const who = c.principal?.login_name || c.principal?.node || "";
  return [app, who].filter(Boolean).join(" · ") || c.principal?.display || c.client_id.slice(-8);
}

class ClientStore {
  bySession = $state<Record<string, Client[]>>({});

  list(server: string, session: string): Client[] {
    return this.bySession[k(server, session)] ?? [];
  }

  find(server: string, session: string, client: string | null | undefined): Client | undefined {
    return client ? this.list(server, session).find((c) => c.client_id === client) : undefined;
  }

  async load(server: string, session: string) {
    try {
      const r = await rex.call<{ clients: Client[] | null }>(server, "session.list_clients", { session_id: session });
      this.bySession[k(server, session)] = r.clients ?? [];
    } catch {
      delete this.bySession[k(server, session)];
    }
  }

  /** Feed a control event; reload the list of a session whose clients changed. */
  event(server: string, ev: any) {
    if (ev?.type !== "session_event") return;
    const t = ev.payload?.event?.type;
    const session = ev.payload?.session_id;
    if (!session || !this.bySession[k(server, session)]) return;
    if (t === "client_connected" || t === "client_disconnected" || t === "client_connection_changed") this.load(server, session);
  }
}

export const clients = new ClientStore();

