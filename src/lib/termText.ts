// Reading and typing into terminal blocks anywhere, for the agent inbox, the
// search over every terminal and the quick switcher.
import { invoke } from "@tauri-apps/api/core";
import { rex } from "./rex";
import { formatBlock } from "./exportTerm";

const T = "com.superlogical.terminal.";

/** The last `bytes` of a block's screen and scrollback as plain text, or with its styles as
 * escape sequences ("vt") (whole lines). */
export async function tailText(server: string, session: string, block: string, bytes = 24000, format: "text" | "vt" = "text"): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      return await readTail(server, session, block, bytes, format);
    } catch (e) {
      // The server keeps only the latest few results; with many reads at once this one may be gone.
      if (i >= 4 || !/not_found.*result/.test(`${e}`)) throw e;
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
    }
  }
}

async function readTail(server: string, session: string, block: string, bytes: number, format: "text" | "vt"): Promise<string> {
  const ids = { session_id: session, block_id: block };
  const first = await rex.call<{ content?: string; id?: number; total?: number; eof?: boolean }>(server, T + "format", {
    ...ids,
    args: { format, trim: true, unwrap: true, max_bytes: bytes },
  });
  if (!first.id || first.eof === true) return first.content ?? "";
  const read = (offset: number) => rex.call<{ data?: string; eof?: boolean }>(server, T + "blob_read", { ...ids, args: { id: first.id, offset, max_bytes: bytes } });
  let at = Math.max(0, (first.total ?? 0) - bytes);
  const partial = at > 0;
  // An offset inside a character (Chinese, box lines: three bytes) is an error, or gives nothing:
  // a byte or two further on then. A part is measured as JSON (an escape character is six bytes),
  // so it may end before the end.
  let s = "";
  let off = 0;
  for (let i = 0; i < 40; i++) {
    let part: { data?: string; eof?: boolean } = {};
    let err: unknown = new Error("the screen's text came back empty");
    try {
      part = await read(at);
    } catch (e) {
      if (/not_found/.test(`${e}`)) throw e;
      err = e;
    }
    if (part.data) {
      s += part.data;
      at += new TextEncoder().encode(part.data).length;
      off = 0;
    } else if (!part.eof) {
      if (++off > 3) throw err;
      at++;
    }
    if (part.eof) break;
  }
  // Without its first (partial) line.
  const nl = s.indexOf("\n");
  return partial && nl >= 0 ? s.slice(nl + 1) : s;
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

/** A message and Enter into a pane that isn't Claude Code's (that: claudeSend.ts), straight to the
 * server by its id. */
export async function sendMessage(server: string, session: string, block: string, text: string) {
  const ids = { session_id: session, block_id: block };
  await rex.call(server, T + "write", { ...ids, args: { data: text } });
  await new Promise((r) => setTimeout(r, 150));
  await rex.call(server, T + "write", { ...ids, args: { data: "\r" } });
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
