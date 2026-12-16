// A message into an agent's (Claude Code's, Codex's) input box and Enter, the one way for everything the app sends there
// (AutoFix, a broadcast, the PR view). Always straight to the server by the pane's id: no clipboard,
// nothing that depends on which pane has the focus. Claude Code takes an Enter that comes while it
// still handles a paste as part of it, so: the paste alone; Enter alone once the whole message is in
// the box and the box has been still for a moment; then a look whether it took, and Enter again
// (later each time) while the box still has the message and nothing else. What is in the box is never
// taken out again.
import { rex } from "./rex";
import { promptOf } from "./agentReady";
import { PASTED, TRUNCATED, flat, type PromptBox } from "./agentPrompt";

type Pane = { server: string; session: string; block: string };

/** "sent"; "busy": nothing was put there (no box, a turn, or text in it); "left": it is in the box,
 * but didn't go; "unseen": it was written, but never showed up in the box. */
export type Sent = "sent" | "busy" | "left" | "unseen";

/** How long the box must be still before Enter, and how long each Enter gets to take (ms). */
const STILL = 450;
const GAPS = [1200, 1800, 3000, 5000, 8000];
const LOOK = 150;

const write = (t: Pane, data: string) => rex.call(t.server, "com.superlogical.terminal.write", { session_id: t.session, block_id: t.block, args: { data } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Its box; null: none on its screen; undefined: it couldn't be read now. */
const boxOf = (t: Pane) => promptOf(t).catch(() => undefined);

/** Its box; while the screen is drawn anew there is none for a moment, so null only after a second. */
async function settled(t: Pane) {
  for (let i = 0; ; i++) {
    const b = await promptOf(t);
    if (b || i >= 6) return b;
    await sleep(LOOK);
  }
}

/** Without escape sequences and control characters (a check's log has colors; an "end of paste" in a
 * comment would make the rest of it keystrokes). */
export const clean = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\)/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

/** Into the box, without Enter. */
export const putInBox = (t: Pane, msg: string) => write(t, `\x1b[200~${clean(msg)}\x1b[201~`);

/** Whether all the box has is the message (or a part of it): as such, or the way Claude Code shows a
 * long one. */
export function mine(text: string, msg: string): boolean {
  const [f, m] = [flat(text), flat(msg)];
  if (!f) return false;
  const one = PASTED.exec(f);
  if (one) return one[0] === f;
  const cut = TRUNCATED.exec(f);
  if (cut) return m.startsWith(f.slice(0, cut.index)) && m.endsWith(f.slice(cut.index + cut[0].length));
  return m.includes(f) || nearly(f, m);
}
/** The same from start to end but for a character or two: the screen can lose some where a line
 * breaks. Anything typed behind it makes the end another one. */
function nearly(f: string, m: string): boolean {
  // Characters that arrived broken: what is between them.
  if (f.includes("\ufffd")) {
    const parts = f.split(/\ufffd+/);
    let at = 0;
    const there = parts.every((p) => (at = m.indexOf(p, at)) >= 0 && ((at += p.length), true));
    if (there && f.length > parts.length * 4 && Math.abs(f.length - m.length) <= parts.length * 3 && m.startsWith(parts[0]) && m.endsWith(parts[parts.length - 1])) return true;
  }
  if (f.length < 20 || Math.abs(f.length - m.length) > Math.max(4, m.length * 0.05)) return false;
  if (!m.startsWith(f.slice(0, 6)) || !m.endsWith(f.slice(-6))) return false;
  let hit = 0;
  for (let i = 0; i + 4 <= f.length; i++) if (m.includes(f.slice(i, i + 4))) hit++;
  return hit >= (f.length - 3) * 0.85;
}
/** Whether the message's end is there too. */
const whole = (text: string, msg: string) => PASTED.test(flat(text)) || TRUNCATED.test(flat(text)) || flat(msg).endsWith(flat(text).slice(-30));
/** Whether the message is there with something else (the user typed behind it). */
const within = (text: string, msg: string) => PASTED.test(flat(text)) || TRUNCATED.test(flat(text)) || flat(text).includes(flat(msg).slice(-30));

/** Put the message in the box and send it. `turn`: also while a turn runs (Claude Code keeps it for
 * right after). */
export async function pasteAndEnter(t: Pane, text: string, o: { turn?: boolean } = {}): Promise<Sent> {
  const msg = clean(text);
  const before = await settled(t);
  if (!before || (before.busy && !o.turn) || before.text) return "busy";
  await putInBox(t, msg);
  // All of it there, and still. A long one takes a while to get through (and over ssh).
  const end = Date.now() + 6000 + Math.min(24_000, msg.length / 2);
  let last = "";
  let since = Date.now();
  let seen = false;
  for (;;) {
    await sleep(LOOK);
    const b = await boxOf(t);
    if (b === undefined) {
      if (Date.now() > end) return seen ? "left" : "unseen";
      continue;
    }
    const now = b?.text ?? "";
    if (now !== last) [last, since] = [now, Date.now()];
    seen ||= mine(now, msg);
    // Sent by the user themself already.
    if (seen && b && !now && Date.now() - since >= STILL) return "sent";
    if (mine(now, msg) && Date.now() - since >= (whole(now, msg) ? STILL : 2500)) break;
    // What the user typed in between stays, and so does the message.
    if (Date.now() > end) return seen || within(last, msg) ? "left" : "unseen";
  }
  return enter(t, msg);
}

/** Send what an earlier `pasteAndEnter` left in the box. "gone": it isn't there any more. */
export async function enterAgain(t: Pane, text: string): Promise<"sent" | "busy" | "left" | "gone"> {
  const b = await settled(t);
  if (!b) return "busy";
  if (!b.text) return "gone";
  const msg = clean(text);
  return mine(b.text, msg) ? enter(t, msg) : within(b.text, msg) ? "left" : "busy";
}

async function enter(t: Pane, msg: string): Promise<"sent" | "left"> {
  let pressed = false;
  for (const gap of GAPS) {
    // Looked at right before each one: never into a question, an empty box or the user's own words.
    const b = await boxOf(t);
    const r = b && said(b, msg);
    if (r) return r;
    if (b) {
      await write(t, "\r");
      pressed = true;
    }
    const end = Date.now() + gap;
    let none = 0;
    while (Date.now() < end) {
      await sleep(LOOK);
      const b = await boxOf(t);
      // No box, not only for a moment: a question or another screen came up, so it was taken.
      if (b === null && pressed && ++none > 6) return "sent";
      if (b) none = 0;
      const r = b && said(b, msg);
      if (r) return r;
    }
  }
  return "left";
}
/** What the box says after an Enter; null: the message is still there. */
function said(b: PromptBox, msg: string): "sent" | "left" | null {
  if (!b.text) return "sent";
  if (mine(b.text, msg)) return null;
  return within(b.text, msg) ? "left" : "sent";
}
