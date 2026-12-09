// Reading and typing into terminal blocks anywhere, for the agent inbox, the
// search over every terminal and the quick switcher.
import { rex } from "./rex";
import { formatBlock } from "./exportTerm";

const T = "com.superlogical.terminal.";

/** The last `bytes` of a block's screen and scrollback as plain text (whole lines). */
export async function tailText(server: string, session: string, block: string, bytes = 24000): Promise<string> {
  const ids = { session_id: session, block_id: block };
  const first = await rex.call<{ content?: string; id?: number; total?: number; eof?: boolean }>(server, T + "format", {
    ...ids,
    args: { format: "text", trim: true, unwrap: true, max_bytes: bytes },
  });
  const head = first.content ?? "";
  if (!first.id || first.eof === true) return head;
  // Read the end. The offset may fall inside a character: drop the first (partial) line.
  const offset = Math.max(0, (first.total ?? 0) - bytes);
  try {
    const part = await rex.call<{ data?: string }>(server, T + "blob_read", { ...ids, args: { id: first.id, offset, max_bytes: bytes } });
    const s = part.data ?? "";
    const nl = s.indexOf("\n");
    return offset > 0 && nl >= 0 ? s.slice(nl + 1) : s;
  } catch {
    return head;
  }
}

/** The last `n` lines that aren't blank at the end. */
export function lastLines(text: string, n: number) {
  const lines = text.replace(/\s+$/, "").split("\n");
  return lines.slice(-n);
}

/** Type into a block as if the user had. Text and the Enter after it go separately, so
 * a program that tells pastes from typing (Claude Code) takes the Enter as Enter. */
export async function typeInto(server: string, session: string, block: string, text: string, enter = false) {
  const ids = { session_id: session, block_id: block };
  if (text) await rex.call(server, T + "write", { ...ids, args: { data: text } });
  if (enter) {
    if (text) await new Promise((r) => setTimeout(r, 120));
    await rex.call(server, T + "write", { ...ids, args: { data: "\r" } });
  }
}

export type TermRef = { server: string; session: string; block: string; label: string };

/** Every terminal block of a server's sessions. */
export async function terminalsOf(server: string): Promise<TermRef[]> {
  const r = await rex.call<{ sessions: { session_id: string }[] }>(server, "session.list", {});
  const out: TermRef[] = [];
  await Promise.all(
    (r.sessions ?? []).map(async (s) => {
      try {
        const b = await rex.call<{ blocks: { block_id: string; label: string; creator_name?: string }[] }>(server, "session.list_blocks", { session_id: s.session_id });
        for (const x of b.blocks ?? [])
          if ((x.creator_name ?? "").startsWith(T.slice(0, -1))) out.push({ server, session: s.session_id, block: x.block_id, label: x.label });
      } catch {
        // Gone meanwhile.
      }
    }),
  );
  return out;
}

/** The whole text of a block, or "" if it can't be read. */
export const fullText = (t: TermRef) =>
  formatBlock(t.server, t.session, t.block, "text").catch(() => "");

/** Run `f` over `items`, `n` at a time. */
export async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>, stop?: () => boolean): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length && !stop?.()) {
        const k = i++;
        out[k] = await f(items[k]);
      }
    }),
  );
  return out;
}
