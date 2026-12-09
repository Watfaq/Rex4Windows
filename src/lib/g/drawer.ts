// Pane drawer: park a pane instead of closing it. session.detach_block takes
// the block out of its window (it keeps running); session.list_blocks lists it
// with placement "detached"; session.move_block places it beside a block that
// is in a window again. A window whose last pane is parked closes.
import { rex, leaves, SHELL, type View, type Win } from "$lib/rex";

export type Parked = { block_id: string; label: string; creator_name?: string; program?: string };

const isTerminal = (b: { creator_name?: string; flavor?: string }) =>
  (b.creator_name ?? "").startsWith("com.superlogical.terminal") || (b.flavor ?? "") === SHELL;

/** Detached terminal blocks of a session (tunnel and fs blocks left out). */
export async function listParked(server: string, session: string): Promise<Parked[]> {
  const r = await rex.call(server, "session.list_blocks", { session_id: session });
  const out: Parked[] = (r.blocks ?? []).filter((b: any) => b.placement !== "placed" && isTerminal(b));
  await Promise.all(
    out.map(async (b) => {
      const p = await rex
        .call(server, "com.superlogical.terminal.process", { session_id: session, block_id: b.block_id, args: {} })
        .catch(() => null);
      const f = p?.foreground ?? p?.child;
      if (f) b.program = (f.script?.split(/[\\/]/).pop() ?? f.argv0 ?? f.name ?? "").replace(/^-/, "");
    }),
  );
  return out;
}

/** Park a block. Rex ends a session with no pane left in a window, and the parked
 * block with it: parking the session's last placed pane first opens a new tab
 * (a shell in the same place) so the session, and the parked program, live on. */
export async function park(server: string, session: string, block: string) {
  const view = await rex.call<View>(server, "session.view", { session_id: session });
  const placed = (view.windows ?? []).flatMap((w) => w.layers.flatMap((l) => leaves(l.layout).map((x) => x.block_id)));
  if (placed.length === 1 && placed[0] === block) {
    await rex.call(server, "session.new_window", { session_id: session, layout: { block: { flavor: SHELL } }, focus: true });
  }
  return rex.call(server, "session.detach_block", { session_id: session, block_id: block });
}

function anchorIn(w: Win | undefined) {
  if (!w) return undefined;
  const all = w.layers.flatMap((l) => leaves(l.layout).map((x) => x.block_id));
  return w.focused_block_id && all.includes(w.focused_block_id) ? w.focused_block_id : all[0];
}

/** Put a parked block back: beside the focused pane of the active tab, or in a
 * new tab if the session has none. */
export async function unpark(server: string, session: string, block: string, direction: "horizontal" | "vertical" = "horizontal") {
  const view = await rex.call<View>(server, "session.view", { session_id: session });
  const w = view.windows?.find((x) => x.window_id === view.active_window_id) ?? view.windows?.[0];
  const anchor = anchorIn(w);
  const call = (m: string, p: Record<string, unknown>) => rex.call(server, m, { session_id: session, ...p });
  if (anchor) {
    await call("session.move_block", { block_id: block, anchor_block_id: anchor, direction, side: "after" });
  } else {
    // Rex places blocks only beside another; a short-lived shell holds the new tab's place.
    const r = await call("session.new_window", { layout: { block: { flavor: SHELL } }, focus: true });
    const temp: string = r.block_ids[0];
    await call("session.move_block", { block_id: block, anchor_block_id: temp });
    await call("block.close", { block_id: temp });
  }
  await call("session.focus_block", { block_id: block }).catch(() => {});
}

export function closeParked(server: string, session: string, block: string) {
  return rex.call(server, "block.close", { session_id: session, block_id: block, undoable: true });
}
