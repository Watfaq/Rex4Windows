// Program status of every terminal block on every connected server.
//
// Sources (see the server's API docs at /llms.txt):
// - `com.superlogical.terminal.program_status` (block method): the records a
//   program reported with OSC 7501, each with a state of idle, working, done,
//   blocked (waiting for the user) or error.
// - `block_event`s `program_status_changed` `{id, record, reason}` and
//   `program_status_removed` `{id}`; `child_exited` `{exit_code}`.
//   The control connection attaches with event_scope "all", so these arrive
//   for every session, not just the one on screen.
//
// A block's status is its most urgent record: waiting > failed > working >
// finished > idle. A program that exited shows finished (exit 0) or failed.
import { invoke } from "@tauri-apps/api/core";
import { rex } from "./rex";
import { procs } from "./procinfo.svelte";

export type ProgState = "waiting" | "failed" | "working" | "finished" | "idle";

export type BlockStatus = {
  state: ProgState;
  /** `kind` of a blocked record, `msg`, title or exit code, for tooltips. */
  detail: string;
  app?: string;
  /** When the state last changed (ms since epoch), from the record's updated_at when known. */
  since?: number;
};

type Rec = { id?: string; state?: string; kind?: string; msg?: string; title?: string; app?: string; effective_app?: string; updated_at?: string };

const RANK: Record<ProgState, number> = { waiting: 4, failed: 3, working: 2, finished: 1, idle: 0 };

export const STATE_TEXT: Record<ProgState, string> = {
  waiting: "waiting for input",
  failed: "failed",
  working: "working",
  finished: "finished",
  idle: "idle",
};

function recState(s: string | undefined): ProgState {
  switch (s) {
    case "blocked":
      return "waiting";
    case "error":
      return "failed";
    case "working":
      return "working";
    case "done":
      return "finished";
    default:
      return "idle";
  }
}

export function worst(states: Iterable<ProgState | undefined>): ProgState {
  let best: ProgState = "idle";
  for (const s of states) if (s && RANK[s] > RANK[best]) best = s;
  return best;
}

const k = (server: string, session: string, block: string) => `${server}|${session}|${block}`;

function summarize(recs: Rec[], exit: number | undefined): BlockStatus {
  if (exit !== undefined && !recs.some((r) => recState(r.state) === "waiting"))
    return { state: exit === 0 ? "finished" : "failed", detail: `exited with code ${exit}` };
  let top: Rec | undefined;
  for (const r of recs) if (!top || RANK[recState(r.state)] > RANK[recState(top.state)]) top = r;
  if (!top) return { state: "idle", detail: "" };
  const state = recState(top.state);
  const parts = [state === "waiting" && top.kind ? `for ${top.kind}` : "", top.title ?? "", top.msg ?? ""].filter(Boolean);
  const since = top.updated_at ? Date.parse(top.updated_at) : NaN;
  return { state, detail: parts.join(" · "), app: top.effective_app ?? top.app, since: isNaN(since) ? undefined : since };
}

export type Describe = (server: string, session: string, block: string) => { session: string; block: string };

class StatusStore {
  /** `server|session|block` → status. Only blocks with a non-idle status. */
  blocks = $state<Record<string, BlockStatus>>({});
  /** Block labels learned from session.list_blocks, for messages. */
  labels: Record<string, string> = {};
  private records: Record<string, Record<string, Rec>> = {};
  private exits: Record<string, number> = {};
  describe: Describe = (_s, session, block) => ({ session, block });
  /** Called with every transition into waiting or failed, and an agent's from working to done. */
  onAlert: ((server: string, session: string, block: string, st: BlockStatus) => void) | null = null;

  get(server: string, session: string, block: string): BlockStatus | undefined {
    return this.blocks[k(server, session, block)];
  }
  /** The program that reported a status in a block, idle ones too (Claude Code waiting at its
   * prompt is idle): how a pane in WSL or over ssh is known to run Claude Code. */
  apps = $state<Record<string, string>>({});
  appOf(server: string, session: string, block: string): string | undefined {
    return this.apps[k(server, session, block)];
  }

  /** What the program itself last said, without its background tasks (Claude Code reports each
   * background shell as a record of its own, "working" for as long as it runs). Waiting for an
   * answer counts whoever asks. */
  ownState(server: string, session: string, block: string): ProgState {
    const key = k(server, session, block);
    const recs = this.records[key] ?? {};
    if (Object.values(recs).some((r) => recState(r.state) === "waiting")) return "waiting";
    return recs[""] ? recState(recs[""].state) : (this.blocks[key]?.state ?? "idle");
  }

  /** Most urgent state among some blocks of a session. */
  of(server: string, session: string, blocks: Iterable<string>): ProgState {
    const out: ProgState[] = [];
    for (const b of blocks) {
      const s = this.blocks[k(server, session, b)];
      if (s) out.push(s.state);
    }
    return worst(out);
  }

  /** Most urgent state in a whole session. */
  ofSession(server: string, session: string): ProgState {
    const prefix = `${server}|${session}|`;
    return worst(Object.entries(this.blocks).filter(([key]) => key.startsWith(prefix)).map(([, v]) => v.state));
  }

  /** Every non-idle block, as `{server, session, block, status}`. */
  entries() {
    return Object.entries(this.blocks).map(([key, status]) => {
      const [server, session, block] = key.split("|");
      return { server, session, block, status };
    });
  }

  private set(server: string, session: string, block: string, alert: boolean) {
    const key = k(server, session, block);
    const next = summarize(Object.values(this.records[key] ?? {}), this.exits[key]);
    const app = this.exits[key] === undefined ? Object.values(this.records[key] ?? {}).map((r) => r.effective_app ?? r.app).find(Boolean) : undefined;
    if (app && this.apps[key] !== app) this.apps[key] = app;
    else if (!app && key in this.apps) delete this.apps[key];
    const prev = this.blocks[key];
    // Time since the state changed: keep it while the state stays the same.
    next.since = prev?.state === next.state ? (prev.since ?? next.since) : (next.since ?? Date.now());
    if (next.state === "idle") delete this.blocks[key];
    else if (!prev || prev.state !== next.state || prev.detail !== next.detail || prev.app !== next.app) this.blocks[key] = next;
    if (alert && (next.state === "waiting" || next.state === "failed") && prev?.state !== next.state)
      this.onAlert?.(server, session, block, next);
    else if (alert && next.state === "finished" && prev?.state === "working" && next.app) this.onAlert?.(server, session, block, next);
  }

  private forget(prefix: string) {
    for (const map of [this.records, this.exits, this.labels, this.apps] as Record<string, unknown>[])
      for (const key of Object.keys(map)) if (key.startsWith(prefix)) delete map[key];
    for (const key of Object.keys(this.blocks)) if (key.startsWith(prefix)) delete this.blocks[key];
  }

  /** Read the status of one block from the server. */
  async loadBlock(server: string, session: string, block: string) {
    try {
      const r = await rex.call<{ records: Rec[] }>(server, "com.superlogical.terminal.program_status", {
        session_id: session,
        block_id: block,
        args: {},
      });
      const key = k(server, session, block);
      this.records[key] = Object.fromEntries((r.records ?? []).map((x) => [x.id ?? "", x]));
      this.set(server, session, block, false);
    } catch {
      // Not a terminal, or gone.
    }
  }

  /** Read every terminal block's status in a session. */
  async loadSession(server: string, session: string) {
    try {
      const r = await rex.call<{ blocks: { block_id: string; label: string; creator_name?: string }[] }>(
        server,
        "session.list_blocks",
        { session_id: session },
      );
      const blocks = (r.blocks ?? []).filter((b) => (b.creator_name ?? "").startsWith("com.superlogical.terminal"));
      for (const b of blocks) this.labels[k(server, session, b.block_id)] = b.label;
      // What runs there too, opened or not: an idle Claude Code sends no event that would tell.
      for (const b of blocks) procs.ensure(server, session, b.block_id);
      await Promise.all(blocks.map((b) => this.loadBlock(server, session, b.block_id)));
    } catch {
      // The session went away.
    }
  }

  /** Read every session of a server. */
  async loadServer(server: string, sessions: string[]) {
    this.forget(`${server}|`);
    await Promise.all(sessions.map((s) => this.loadSession(server, s)));
  }

  /** Feed a control event (`rex-event`). */
  event(server: string, ev: any) {
    if (ev?.type === "session_destroyed") {
      const sid = ev.payload?.session_id ?? ev.payload?.session?.session_id;
      if (sid) this.forget(`${server}|${sid}|`);
      return;
    }
    if (ev?.type === "session_created") {
      // Also a session back from client.undo_close, blocks still running.
      const sid = ev.payload?.session?.session_id;
      if (sid) this.loadSession(server, sid);
      return;
    }
    if (ev?.type !== "session_event") return;
    const session: string = ev.payload?.session_id;
    const inner = ev.payload?.event;
    const p = inner?.payload ?? {};
    if (inner?.type === "block_closed") {
      this.forget(k(server, session, p.block_id));
      return;
    }
    if (inner?.type === "block_created") {
      // A block back from client.undo_close or session.transfer_window keeps its records.
      this.loadBlock(server, session, p.block_id);
      return;
    }
    if (inner?.type !== "block_event") return;
    const block: string = p.block_id;
    const key = k(server, session, block);
    const data = p.payload ?? {};
    switch (p.name) {
      case "program_status_changed": {
        const rec: Rec = data.record ?? data;
        const id = data.id ?? rec.id ?? "";
        (this.records[key] ??= {})[id] = rec;
        // A new report means the program runs again.
        delete this.exits[key];
        this.set(server, session, block, true);
        break;
      }
      case "program_status_removed": {
        const id = data.id ?? data.record?.id;
        if (id !== undefined && this.records[key]) {
          // Removing a record removes its children too.
          for (const rid of Object.keys(this.records[key]))
            if (rid === id || (id && rid.startsWith(`${id}/`)) || id === "") delete this.records[key][rid];
          this.set(server, session, block, true);
        } else this.loadBlock(server, session, block);
        break;
      }
      case "child_exited": {
        this.exits[key] = typeof data.exit_code === "number" ? data.exit_code : data.error ? 1 : 0;
        this.set(server, session, block, true);
        break;
      }
    }
  }
}

export const status = new StatusStore();

/** Toast for a transition, unless the window has focus (decided in Rust). A click on it goes to
 * `target` (the "rex-tray-open" event). */
export function notify(title: string, body: string, target?: { server: string; session_id: string; block_id: string | null }) {
  return invoke<string>("rex_notify", { title, body, target: target ?? null }).catch((e) => `error: ${e}`);
}

export type TrayItem = { label: string; server: string; session_id: string; block_id: string | null };

/** Push the counts and the waiting/failed list to the tray icon. */
export function updateTray(describe: Describe) {
  const all = status.entries();
  const count = (s: ProgState) => all.filter((e) => e.status.state === s).length;
  const items: TrayItem[] = all
    .filter((e) => e.status.state === "waiting" || e.status.state === "failed")
    .sort((a, b) => RANK[b.status.state] - RANK[a.status.state])
    .map((e) => {
      const d = describe(e.server, e.session, e.block);
      const icon = e.status.state === "waiting" ? "⏳" : "✖";
      const name = e.status.app ? `${e.status.app} (${d.block})` : d.block;
      return {
        label: `${icon} ${d.session} › ${name}: ${STATE_TEXT[e.status.state]}`,
        server: e.server,
        session_id: e.session,
        block_id: e.block,
      };
    });
  return invoke<{ tooltip: string; menu: string[] }>("rex_tray_update", {
    waiting: count("waiting"),
    failed: count("failed"),
    working: count("working"),
    items,
  });
}
