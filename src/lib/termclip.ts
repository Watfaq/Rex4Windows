// Text a program in a terminal copied (OSC 52, as Claude Code does when you
// select in it): Rex sends a `clipboard_written` block event, and the copy is
// read with `com.superlogical.terminal.clipboard_read` (in parts, since it can
// be large) and put on this PC's clipboard. Only for terminals shown in this
// window, so a copy in a session nobody here looks at doesn't overwrite it.
import { rex } from "./rex";
import { clip } from "./clip";

/** Copies seen (block event), for the self-test. */
export const copies: { block: string; text: string }[] = [];

async function readAll(server: string, session: string, block: string, id?: number): Promise<string> {
  let text = "";
  let offset = 0;
  let cur = id ?? 0;
  for (let i = 0; i < 64; i++) {
    const r = await rex.call<{ id: number; data: string; total: number; eof: boolean }>(server, "com.superlogical.terminal.clipboard_read", {
      session_id: session,
      block_id: block,
      args: { id: cur, offset },
    });
    cur = r.id;
    text += r.data;
    offset += new TextEncoder().encode(r.data).length;
    if (r.eof || !r.data) break;
  }
  return text;
}

export function clipboardEvent(server: string, ev: any) {
  if (ev?.type !== "session_event") return;
  const session: string = ev.payload?.session_id;
  const inner = ev.payload?.event;
  if (inner?.type !== "block_event" || inner.payload?.name !== "clipboard_written") return;
  const block: string = inner.payload.block_id;
  const W = window as any;
  if (!W.__rexTerms?.[block]) return;
  const data = inner.payload.payload ?? {};
  readAll(server, session, block, typeof data.id === "number" ? data.id : undefined)
    .then((text) => {
      if (!text) return;
      copies.push({ block, text });
      if (copies.length > 20) copies.shift();
      // Self-tests keep off the real clipboard unless they ask for it.
      if (W.__rexAutotest && !W.__rexRealClipboard) W.__rexClipboard = text;
      else clip.write(text);
    })
    .catch((e) => console.warn("clipboard_read", e));
}
