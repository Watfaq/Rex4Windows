// Port auto-discovery. Terminals send `ports_changed` block events (the whole
// list of TCP ports their programs listen on, the same reply as the
// com.superlogical.terminal.ports method); the control connection attaches with
// event_scope "all", so they arrive for every session. A port that wasn't in a
// pane's previous list gets a toast "Port 5173 opened in <pane>" with one
// click to reach it: on This PC it opens http://localhost:<port>/, elsewhere it
// starts `rex forward open --url-only` (tools.rs, hidden) and opens the URL it
// prints. The browser opens only from that click, through rex_open_url, which
// in self-tests prints the URL instead.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { rex } from "$lib/rex";
import { notify } from "$lib/notify.svelte";
import { tools, forwardArgs, ensureToolSession } from "$lib/tools";

export type Port = { port: number; address: string; protocol: string; first_seen_at?: string; pid?: number };
export type Proc = { pid: number; name: string; argv0?: string; script?: string; cwd?: string };
export type BlockPorts = { server: string; session: string; block: string; ports: Port[]; processes: Proc[]; status: string };

type Describe = (server: string, session: string, block: string) => { session: string; block: string };

const key = (server: string, session: string, block: string) => `${server}|${session}|${block}`;
const portKey = (p: Port) => `${p.protocol}/${p.address}/${p.port}`;

export const portState = $state<{
  blocks: Record<string, BlockPorts>;
  /** Announcements made (newest last), for the panel and self-tests. */
  log: { server: string; session: string; block: string; port: number; address: string; text: string; at: number }[];
  /** URLs opened or (in self-tests) that would have been opened. */
  opened: { url: string; opened: boolean }[];
  busy: Record<string, boolean>;
}>({ blocks: {}, log: [], opened: [], busy: {} });

let describe: Describe = (_s, session, block) => ({ session, block });
let kindOf: (server: string) => string = () => "";

/** Who runs the port, for messages: script, argv0 or name. */
export function procName(b: BlockPorts, p: Port) {
  const pr = b.processes.find((x) => x.pid === p.pid);
  if (!pr) return "";
  return (pr.script?.split(/[\\/]/).pop() ?? pr.argv0 ?? pr.name ?? "").replace(/^-/, "");
}

function apply(server: string, session: string, block: string, data: any, announce: boolean) {
  const k = key(server, session, block);
  const prev = new Set((portState.blocks[k]?.ports ?? []).map(portKey));
  const ports: Port[] = (data?.ports ?? []).filter((p: Port) => p && (p.protocol ?? "tcp") === "tcp");
  const next: BlockPorts = { server, session, block, ports, processes: data?.processes ?? [], status: data?.status ?? "ok" };
  if (ports.length) portState.blocks[k] = next;
  else delete portState.blocks[k];
  if (!announce) return;
  // One toast per new port number (a server often listens on 127.0.0.1 and ::1).
  const shown = new Set<number>();
  for (const p of ports) {
    if (prev.has(portKey(p)) || shown.has(p.port)) continue;
    if ([...prev].some((x) => x.endsWith(`/${p.port}`))) continue;
    // A pane we hadn't heard from lists every port; only recent ones are news.
    const seen = p.first_seen_at ? Date.parse(p.first_seen_at) : NaN;
    if (!prev.size && !isNaN(seen) && Date.now() - seen > 120_000) continue;
    shown.add(p.port);
    const d = describe(server, session, block);
    const who = procName(next, p);
    const text = `Port ${p.port} opened in ${d.block}${who ? ` (${who})` : ""}`;
    portState.log.push({ server, session, block, port: p.port, address: p.address, text, at: Date.now() });
    if (portState.log.length > 50) portState.log.shift();
    notify(text, "info", {
      title: d.session,
      key: `port|${server}|${p.port}`,
      timeout: 15000,
      action: { label: kindOf(server) === "local" ? "Open" : "Forward & open", run: () => void reachPort(server, session, p) },
    });
  }
}

/** Feed a control event (`rex-event`). */
export function portsEvent(server: string, ev: any) {
  if (ev?.type === "session_destroyed") {
    const sid = ev.payload?.session_id ?? ev.payload?.session?.session_id;
    for (const k of Object.keys(portState.blocks)) if (k.startsWith(`${server}|${sid}|`)) delete portState.blocks[k];
    return;
  }
  if (ev?.type !== "session_event") return;
  const inner = ev.payload?.event;
  const p = inner?.payload ?? {};
  if (inner?.type === "block_closed") {
    delete portState.blocks[key(server, ev.payload.session_id, p.block_id)];
    return;
  }
  if (inner?.type !== "block_event" || p.name !== "ports_changed") return;
  apply(server, ev.payload.session_id, p.block_id, p.payload, true);
}

/** Read the ports of every terminal in a session (no toasts). */
export async function loadSessionPorts(server: string, session: string) {
  const r = await rex.call(server, "session.list_blocks", { session_id: session }).catch(() => null);
  const blocks = (r?.blocks ?? []).filter((b: any) => (b.creator_name ?? "").startsWith("com.superlogical.terminal"));
  await Promise.all(
    blocks.map(async (b: any) => {
      const x = await rex
        .call(server, "com.superlogical.terminal.ports", { session_id: session, block_id: b.block_id, args: {} })
        .catch(() => null);
      if (x) apply(server, session, b.block_id, x, false);
    }),
  );
}

/** The forward target for a port as the server sees it. */
export function targetOf(p: Port) {
  if (p.address === "::1") return `http://[::1]:${p.port}`;
  if (/^(127\.|0\.0\.0\.0$|::$|\*$)/.test(p.address) || !p.address) return String(p.port);
  return p.address.includes(":") ? `http://[${p.address}]:${p.port}` : `${p.address}:${p.port}`;
}

/** The URL of a port on This PC. */
export function localUrl(p: Port) {
  return p.address === "::1" ? `http://[::1]:${p.port}/` : `http://localhost:${p.port}/`;
}

/** Forward a port (unless it is on This PC) and return the URL that reaches it. */
export async function forwardPort(server: string, p: Port, opts: { forward?: boolean } = {}): Promise<string> {
  if (kindOf(server) === "local" && !opts.forward) return localUrl(p);
  const session = await ensureToolSession(server);
  const args = forwardArgs("open", { target: targetOf(p), session });
  // Reuse a forward this app already runs for the same target.
  const same = (await tools.forwardProcs()).find(
    (x) => x.running && x.server === server && x.args[x.args.length - 1] === args[args.length - 1] && x.args[0] === "open",
  );
  const proc = same ?? (await tools.forwardSpawn(server, args));
  const url = proc.output.find((l) => /^https?:\/\//.test(l.trim()))?.trim();
  if (!url) throw new Error(proc.output.join("\n") || "rex forward printed no URL");
  return url;
}

/** "Forward & open": only ever called from a click on the toast or the panel. */
export async function reachPort(server: string, _session: string, p: Port) {
  const k = `${server}|${p.port}`;
  portState.busy[k] = true;
  try {
    const url = await forwardPort(server, p);
    const r = await invoke<{ opened: boolean; url: string }>("rex_open_url", { url });
    portState.opened.push({ url, opened: r.opened });
    if (!r.opened) notify(`Would open ${url}`, "info", { key: `port-open|${k}` });
    return r;
  } catch (e) {
    notify(`Port ${p.port}: ${e}`, "error", { key: `port-open|${k}` });
    throw e;
  } finally {
    delete portState.busy[k];
  }
}

/** Ports of one session, for the side panel. */
export function sessionPorts(server: string, session: string) {
  return Object.values(portState.blocks).filter((b) => b.server === server && b.session === session);
}

let started = false;
/** Start watching (once). */
export function startPortWatch(opts: { describe: Describe; kindOf: (server: string) => string }) {
  describe = opts.describe;
  kindOf = opts.kindOf;
  if (started) return;
  started = true;
  listen<{ server: string; event: any }>("rex-event", (e) => portsEvent(e.payload.server, e.payload.event));
}
