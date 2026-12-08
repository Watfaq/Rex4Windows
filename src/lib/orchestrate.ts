// Cross-host actions.
//
// client.action takes a `servers` list: the other servers this client is
// connected to, by a name init.lua uses with rex.server(name) and an id the
// client chooses. When the action calls one of them, the server sends this
// client a client_call_requested event ({call_id, server: <id>, method, args});
// the client makes the call there and answers with client.reply (see
// ClientRequests.svelte, which uses forwardCall below).
import { rex, type ServerInfo } from "./rex";

export type CrossServer = { name: string; id: string };

/** The connected servers other than `self`, named by label (unique). */
export function crossServers(servers: ServerInfo[], self: string): CrossServer[] {
  const used = new Set<string>();
  const out: CrossServer[] = [];
  for (const s of servers) {
    if (s.id === self || s.status !== "connected") continue;
    let name = (s.label || s.id).trim() || s.id;
    for (let i = 2; used.has(name); i++) name = `${s.label} (${i})`;
    used.add(name);
    out.push({ name, id: s.id });
  }
  return out;
}

/** An error from a Tauri rex_call: "<method> failed: <code> (<status>): <message>". */
export function parseError(e: unknown): { code: string; message: string } {
  const s = String(e);
  const m = /:\s*([a-z_]+) \(\d+\): ([\s\S]*)$/.exec(s);
  if (m) return { code: m[1], message: m[2] || m[1] };
  return { code: "internal", message: s };
}

/** Answer a client_call_requested event: call `method` on `target`, then client.reply on `from`. */
export async function forwardCall(
  from: string,
  ev: { call_id: string; server: string; method: string; args?: unknown },
  known: (id: string) => boolean,
): Promise<{ ok: boolean; result?: unknown; error?: { code: string; message: string } }> {
  let reply: { result: unknown } | { error: { code: string; message: string } };
  if (!known(ev.server)) {
    reply = { error: { code: "not_found", message: `this client has no server "${ev.server}"` } };
  } else {
    try {
      const r = await rex.call(ev.server, ev.method, ev.args ?? null);
      reply = { result: r ?? null };
    } catch (e) {
      reply = { error: parseError(e) };
    }
  }
  await rex.call(from, "client.reply", { call_id: ev.call_id, ...reply });
  return "error" in reply ? { ok: false, error: reply.error } : { ok: true, result: reply.result };
}

/** client.action on one server, offering the others for rex.server(name). */
export async function runAction(
  servers: ServerInfo[],
  server: string,
  action: string,
  args?: Record<string, unknown> | null,
  extra: Record<string, unknown> = {},
) {
  const others = crossServers(servers, server);
  return rex.call(server, "client.action", {
    action,
    ...(args && Object.keys(args).length ? { args } : {}),
    ...(others.length ? { servers: others } : {}),
    ...extra,
  });
}
