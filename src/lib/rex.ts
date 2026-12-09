// Thin wrappers over the Tauri commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";

export type ServerInfo = {
  id: string;
  label: string;
  kind: "local" | "wsl" | "ssh" | "remote" | string;
  address: string;
  status: "connecting" | "connected" | "reconnecting" | "disconnected" | string;
  error?: string | null;
};

export type WslDistro = { name: string; running: boolean; rex_socket: string | null; rex_installed: boolean };

export type Session = { session_id: string; label: string };

export type LayoutNode = {
  rect: [number, number, number, number];
  block_id?: string | null;
  split?: {
    split_id: string;
    direction: "horizontal" | "vertical" | string;
    ratio: number;
    before: LayoutNode;
    after: LayoutNode;
  } | null;
};

export type ViewBlock = {
  block_id: string;
  label?: string;
  creator_name?: string;
  flavor?: string;
  host_id?: string;
  owner?: string | null;
};

export type Layer = {
  layer_id: string;
  kind: "tiled" | "floating" | string;
  bounds: [number, number, number, number];
  state?: string;
  layout: LayoutNode | null;
  blocks: ViewBlock[] | null;
};

export type Win = {
  window_id: string;
  label?: string;
  focused_block_id?: string | null;
  zoomed_block_id?: string | null;
  tiled_zoomed_block_id?: string | null;
  layers: Layer[];
};

export type View = {
  revision: number;
  session_id: string;
  label?: string;
  active_window_id?: string | null;
  windows: Win[] | null;
};

/** Told of every call that succeeded (tabOrigin notes what this app made). */
export const callWatchers: ((server: string, method: string, payload: any, result: any) => void)[] = [];

export const rex = {
  servers: () => invoke<ServerInfo[]>("rex_servers"),
  connect: (server: string) => invoke<{ client_id: string; server: any }>("rex_connect", { server }),
  call: <T = any>(server: string, method: string, payload: unknown = null) =>
    invoke<T>("rex_call", { server, method, payload }).then((r) => {
      for (const f of callWatchers) f(server, method, payload, r);
      return r;
    }),
  attach: (server: string, sessionId: string) =>
    invoke<{ client_id: string; view: View }>("rex_attach", { server, sessionId }),
  detach: (server: string, sessionId: string) => invoke("rex_detach", { server, sessionId }),
  sever: (server: string, forget = false) => invoke("rex_debug_sever", { server, forget }),
  wslDistros: () => invoke<WslDistro[]>("rex_wsl_distros"),
  addServer: (label: string, address: string) => invoke<ServerInfo>("rex_add_server", { label, address }),
  removeServer: (id: string) => invoke("rex_remove_server", { id }),
};

export const SHELL = "com.superlogical.terminal.shell";

/** Terminal-block leaves of a layout tree, with their rects. */
export function leaves(node: LayoutNode | null, out: { block_id: string; rect: LayoutNode["rect"] }[] = []) {
  if (!node) return out;
  if (node.block_id) out.push({ block_id: node.block_id, rect: node.rect });
  if (node.split) {
    leaves(node.split.before, out);
    leaves(node.split.after, out);
  }
  return out;
}
