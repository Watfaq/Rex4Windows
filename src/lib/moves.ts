// Moving panes (blocks) and tabs (windows) within a session and between
// sessions. Rex moves blocks only inside a session (session.move_block,
// session.swap_blocks); whole windows move between sessions with
// session.transfer_window. A pane goes to another session by first getting
// a window of its own, then moving that window.
import { rex, leaves, SHELL, type View, type Win } from "./rex";

/** A tab menu's "Move to session" items: the other sessions on the same server (Rex moves a
 * window, its programs still running, only within a server: `session.transfer_window`). */
export function moveToSessionItems(
  sessions: { session_id: string; label?: string | null }[] | undefined,
  from: string,
  run: (to: string) => unknown,
): ({ header: string } | { label: string; icon: "window"; run: () => unknown })[] {
  const others = (sessions ?? []).filter((s) => s.session_id !== from);
  if (!others.length) return [];
  return [{ header: "Move to session" }, ...others.map((s) => ({ label: s.label || s.session_id.slice(0, 8), icon: "window" as const, run: () => run(s.session_id) }))];
}

export function windowOf(view: View | null, block: string): Win | undefined {
  return view?.windows?.find((w) => w.layers.some((l) => (l.blocks ?? []).some((b) => b.block_id === block)));
}

export function blocksOf(w: Win): string[] {
  return w.layers.flatMap((l) => leaves(l.layout).map((x) => x.block_id));
}

/** The block to split beside when dropping into a window. */
export function anchorOf(w: Win): string | undefined {
  const all = blocksOf(w);
  return w.focused_block_id && all.includes(w.focused_block_id) ? w.focused_block_id : all[0];
}

export class Moves {
  constructor(
    private server: string,
    private session: string,
    private view: () => View | null,
  ) {}

  private call(method: string, payload: Record<string, unknown>) {
    return rex.call(this.server, method, { session_id: this.session, ...payload });
  }

  swap(block: string, other: string) {
    return this.call("session.swap_blocks", { block_id: block, other_block_id: other });
  }

  /** Put a block in a split beside the window's focused block. */
  toWindow(block: string, windowId: string) {
    const w = this.view()?.windows?.find((x) => x.window_id === windowId);
    const anchor = w && anchorOf(w);
    if (!anchor || anchor === block) return Promise.resolve(null);
    return this.call("session.move_block", { block_id: block, anchor_block_id: anchor, direction: "horizontal", side: "after" });
  }

  /** Give a block a window of its own; returns the window. Rex can only place a
   * block beside another, so a short-lived shell holds the new window's place. */
  async toNewWindow(block: string): Promise<string> {
    const w = windowOf(this.view(), block);
    if (w && blocksOf(w).length === 1) return w.window_id;
    const r = await this.call("session.new_window", { layout: { block: { flavor: SHELL } }, focus: false });
    const temp: string = r.block_ids[0];
    await this.call("session.move_block", { block_id: block, anchor_block_id: temp });
    await this.call("block.close", { block_id: temp });
    return r.window_id;
  }

  /** Move a window to another session on the same server. */
  windowToSession(windowId: string, toSession: string) {
    return this.call("session.transfer_window", { window_id: windowId, to_session_id: toSession, focus: true });
  }

  async blockToSession(block: string, toSession: string) {
    const w = await this.toNewWindow(block);
    return this.windowToSession(w, toSession);
  }

  /** Reorder tabs: put a window just before another. */
  windowBefore(windowId: string, before: string) {
    if (windowId === before) return Promise.resolve(null);
    return this.call("session.move_window", { window_id: windowId, before_window_id: before });
  }
}
