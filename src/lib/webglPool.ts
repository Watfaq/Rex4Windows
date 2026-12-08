// WebGL renderers for terminals, at most MAX at a time.
//
// Every tab's terminals stay mounted, but a page gets only about 16 WebGL
// contexts before the browser starts dropping the oldest. Visible terminals
// always get one; hidden ones keep theirs until the pool is full, then the
// longest-hidden falls back to xterm's DOM renderer (cheap while hidden) and
// gets WebGL again when it is shown.

export const MAX = 10;

type Entry = { attach: () => boolean; detach: () => void; visible: boolean; seen: number; on: boolean };
const entries = new Map<string, Entry>();
let clock = 0;

export function register(id: string, attach: () => boolean, detach: () => void) {
  entries.set(id, { attach, detach, visible: false, seen: 0, on: false });
}

export function unregister(id: string) {
  const e = entries.get(id);
  if (e?.on) e.detach();
  entries.delete(id);
}

/** A renderer lost its context (GPU reset, browser limit): it is on the DOM renderer now. */
export function lost(id: string) {
  const e = entries.get(id);
  if (e) e.on = false;
}

export function setVisible(id: string, visible: boolean) {
  const e = entries.get(id);
  if (!e) return;
  e.visible = visible;
  e.seen = ++clock;
  if (visible && !e.on) e.on = e.attach();
  trim();
}

function trim() {
  const on = [...entries.values()].filter((e) => e.on);
  const spare = on.filter((e) => !e.visible).sort((a, b) => a.seen - b.seen);
  for (let n = on.length; n > MAX && spare.length; n--) {
    const e = spare.shift()!;
    e.detach();
    e.on = false;
  }
}

export const stats = () => ({ total: entries.size, webgl: [...entries.values()].filter((e) => e.on).length });
