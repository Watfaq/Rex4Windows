// Broadcast input: a group of panes in one session; keys and pastes typed in
// any of them also go to the others (src-tauri/src/broadcast.rs sends them as
// client.key / block.event paste, like normal input). Rex has no broadcast
// method of its own.
//
//   toggleBroadcast(server, session, block)   add or remove one pane
//   broadcastAll(server, session, blocks)     every pane of a tab
//   stopBroadcast()                           off
//   mirrorInput(server, session, block, item) called by TerminalPane for each input item
import { invoke } from "@tauri-apps/api/core";
import { secretInput } from "./inputGuard";

export const broadcast = $state({
  server: null as string | null,
  session: null as string | null,
  blocks: [] as string[],
  /** Items sent to other panes so far (for the self-test and the tooltip). */
  mirrored: 0,
  /** The pane whose input is held back because it reads a password (not sent to the others). */
  paused: null as string | null,
  /** Items held back that way (self-test). */
  held: 0,
});

export const broadcasting = () => broadcast.blocks.length > 0;

export function inBroadcast(server: string, session: string, block: string) {
  return broadcast.server === server && broadcast.session === session && broadcast.blocks.includes(block);
}

function setGroup(server: string, session: string, blocks: string[]) {
  if (broadcast.server !== server || broadcast.session !== session) {
    broadcast.blocks = [];
    invoke("rex_broadcast_stop").catch(() => {});
  }
  broadcast.server = server;
  broadcast.session = session;
  broadcast.blocks = blocks;
  if (!blocks.length) stopBroadcast();
}

export function toggleBroadcast(server: string, session: string, block: string) {
  const cur = broadcast.server === server && broadcast.session === session ? broadcast.blocks : [];
  setGroup(server, session, cur.includes(block) ? cur.filter((b) => b !== block) : [...cur, block]);
}

export function broadcastAll(server: string, session: string, blocks: string[]) {
  setGroup(server, session, [...new Set(blocks)]);
}

export function stopBroadcast() {
  broadcast.blocks = [];
  broadcast.paused = null;
  broadcast.server = null;
  broadcast.session = null;
  invoke("rex_broadcast_stop").catch(() => {});
}

/** Drop panes that no longer exist (closed, moved away). */
export function pruneBroadcast(server: string, session: string, existing: Set<string>) {
  if (broadcast.server !== server || broadcast.session !== session) return;
  const keep = broadcast.blocks.filter((b) => existing.has(b));
  if (keep.length !== broadcast.blocks.length) setGroup(server, session, keep);
}

type Item = { key: unknown } | { paste: string } | { write: string };
type Batch = { server: string; session: string; source: string; targets: string[]; items: Item[] };
const queue: Batch[] = [];
let sending = false;

/** Input typed in a pane: if the pane is in the group, send it to the others too. */
export function mirrorInput(server: string, session: string, block: string, item: Item) {
  if (!("key" in item) && !("paste" in item)) return;
  if (!inBroadcast(server, session, block)) return;
  const targets = broadcast.blocks.filter((b) => b !== block);
  if (!targets.length) return;
  const last = queue[queue.length - 1];
  if (last && last.server === server && last.session === session && last.source === block && last.targets.join() === targets.join()) last.items.push(item);
  else queue.push({ server, session, source: block, targets, items: [item] });
  if (!sending) flush();
}

async function flush() {
  sending = true;
  while (queue.length) {
    const b = queue.shift()!;
    // A password typed in one pane never goes to the others.
    if (await secretInput(b.server, b.session, b.source)) {
      broadcast.paused = b.source;
      broadcast.held += b.items.length;
      continue;
    }
    if (broadcast.paused === b.source) broadcast.paused = null;
    try {
      const n = await invoke<number>("rex_broadcast_input", {
        server: b.server,
        sessionId: b.session,
        blockIds: b.targets,
        items: b.items,
      });
      broadcast.mirrored += n;
    } catch (e) {
      console.warn("broadcast", e);
    }
  }
  sending = false;
}
