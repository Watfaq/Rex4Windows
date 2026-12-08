// Server tools: forwards, file copies, hosts, pairing, status.
// Forwards and copies run the rex CLI hidden (see src-tauri/src/tools.rs);
// everything else is plain API calls through rex.call.
import { invoke } from "@tauri-apps/api/core";
import { rex } from "$lib/rex";

export type CliOutput = { code: number; stdout: string; stderr: string };

export type Forward = {
  session_id: string;
  block_id: string;
  state: "active" | "away" | "orphaned" | string;
  /** local = -L (listens on this side), remote = -R (listens on the server). */
  direction: "local" | "remote" | string;
  client?: string;
  client_label?: string;
  listen?: string;
  connect?: string;
  connections?: number;
};

export type ForwardProc = {
  id: number;
  server: string;
  args: string[];
  output: string[];
  running: boolean;
  exit_code: number | null;
};

export type Host = {
  id?: string;
  label: string;
  endpoints: string[] | null;
  icon?: string;
  host_id?: string;
  added_from?: string;
  updated_at?: string;
  source?: string;
  [k: string]: unknown;
};

export type Pairing = {
  state: string;
  error?: string;
  open_until?: string;
  request?: { device_id: string; name?: string; code: string; requested_at: string };
  devices?: { id: string; name?: string; paired_at?: string; connected?: boolean }[] | null;
};

export type PanelTab = "status" | "forwards" | "files" | "hosts" | "pairing";

export type CopySide = { server: string | null; session: string | null };

export const tools = {
  cli: (server: string, args: string[], timeoutSecs?: number) =>
    invoke<CliOutput>("rex_cli", { server, args, timeoutSecs }),
  cliTarget: (server: string) => invoke<{ target?: string; error?: string }>("rex_cli_target", { server }),
  forwardSpawn: (server: string, args: string[]) => invoke<ForwardProc>("rex_forward_spawn", { server, args }),
  forwardProcs: () => invoke<ForwardProc[]>("rex_forward_procs"),
  forwardKill: (id: number) => invoke("rex_forward_kill", { id }),
  copy: (job: string, from: CopySide, sources: string[], to: CopySide, dest: string, recursive: boolean) =>
    invoke<string>("rex_copy", { job, from, sources, to, dest, recursive }),
  serverStart: () => invoke<CliOutput>("rex_server_start"),
};

function cliError(o: CliOutput) {
  const lines = (o.stderr || o.stdout).split(/\r?\n/).filter((l) => l.trim());
  return lines.find((l) => l.startsWith("Error:")) ?? lines[lines.length - 1] ?? `rex exited with ${o.code}`;
}

/** Forwards in every session of a server (`rex forward ls -A --json`). */
export async function listForwards(server: string): Promise<Forward[]> {
  const o = await tools.cli(server, ["forward", "ls", "-A", "--json"]);
  if (o.code !== 0) throw new Error(cliError(o));
  return JSON.parse(o.stdout).forwards ?? [];
}

export async function closeForwards(server: string, session: string, blocks: string[] | "orphaned") {
  const args = ["forward", "close", "-s", session, ...(blocks === "orphaned" ? ["--orphaned"] : blocks)];
  const o = await tools.cli(server, args);
  if (o.code !== 0) throw new Error(cliError(o));
  return o.stdout;
}

export type ForwardKind = "open" | "share" | "L" | "R";

/** CLI args after `forward` for a new forward. */
export function forwardArgs(kind: ForwardKind, opts: { target: string; session: string; bind?: string; port?: string }) {
  const s = ["-s", opts.session];
  const bp = [...(opts.bind ? ["--bind", opts.bind] : []), ...(opts.port ? ["--port", opts.port] : [])];
  switch (kind) {
    case "open":
      return ["open", "--url-only", ...bp, ...s, opts.target];
    case "share":
      return ["share", ...bp, ...s, opts.target];
    case "L":
      return ["new", ...s, "-L", opts.target];
    case "R":
      return ["new", ...s, "-R", opts.target];
  }
}

/** Last lines of the local server's detached log (`rex server logs`). */
export async function serverLogs(server: string, lines = 200) {
  const o = await tools.cli(server, ["server", "logs", "-n", String(lines)]);
  if (o.code !== 0) throw new Error(cliError(o));
  return o.stdout;
}

/** A session to hold tunnel/fs blocks; creates a windowless one if asked. */
export async function ensureToolSession(server: string, label = "rex4windows-tools") {
  const r = await rex.call(server, "session.list");
  const found = (r.sessions ?? []).find((s: any) => s.label === label);
  if (found) return found.session_id as string;
  const c = await rex.call(server, "session.create", { label });
  return c.session_id as string;
}

export async function hostsList(server: string) {
  return rex.call<{ hosts: Host[] | null; hash: string; diagnostics?: any[] | null }>(server, "hosts.list");
}

export async function hostsPut(server: string, host: Host) {
  // Send back every field we got (unknown ones included), minus the server-set ones.
  const { updated_at, source, ...rest } = host;
  return rex.call<{ host: Host; hash: string }>(server, "hosts.put", { host: rest });
}

export async function hostsRemove(server: string, id: string) {
  return rex.call<{ removed: boolean; hash: string }>(server, "hosts.remove", { id });
}

export const pairing = {
  status: async (server: string) => (await rex.call(server, "server.status"))?.pairing as Pairing | undefined,
  open: (server: string, name?: string) =>
    rex.call<{ link: string; pairing: Pairing }>(server, "server.pairing.open", name ? { name } : {}),
  confirm: (server: string, device_id: string) => rex.call<{ pairing: Pairing }>(server, "server.pairing.confirm", { device_id }),
  reject: (server: string, device_id: string) => rex.call<{ pairing: Pairing }>(server, "server.pairing.reject", { device_id }),
  close: (server: string) => rex.call<{ pairing: Pairing }>(server, "server.pairing.close", {}),
  remove: (server: string, device_id: string) => rex.call<{ pairing: Pairing }>(server, "server.pairing.remove", { device_id }),
};

/** Quote a path for pasting into a shell. */
export function shellQuote(p: string, windows: boolean) {
  if (/^[\w@%+=:,./\\~-]+$/.test(p)) return p;
  return windows ? `'${p.replace(/'/g, "''")}'` : `'${p.replace(/'/g, `'\\''`)}'`;
}

/** A directory from terminal.pwd (a path or a file:// URL), as `rex cp` takes it. */
export function pwdToPath(pwd: string | undefined | null) {
  if (!pwd) return null;
  if (pwd.startsWith("file://")) {
    try {
      const u = new URL(pwd);
      return decodeURIComponent(u.pathname) || null;
    } catch {
      return null;
    }
  }
  return pwd;
}

export function baseName(p: string) {
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;
}
