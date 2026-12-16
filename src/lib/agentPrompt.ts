// What Claude Code's screen says about its input box. Its reported status (OSC 7501) stays
// "working" while background shells, monitors or agents run, though the box takes messages
// and they are answered at once; only a running turn shows "esc to interrupt" and a spinner.
//
//   · Cogitating… (1m 29s · ↓ 5.8k tokens)      <- a turn is running
//   ────────────────────────────
//   ❯ text in the box
//   ────────────────────────────
//     ⏵⏵ auto mode on · esc to interrupt         <- a turn is running

//
// Read with its styles (Rex's "vt" format): a suggestion Claude Code shows in an empty box is
// dim (its first letter under the cursor, inverse), text the user typed is not.
//
// Codex draws its box without rules: a "›" in the first column, the box's lines under it (indented
// two), then a blank line and its footer. Its own earlier messages in the transcript start with
// "›" too, so the box is the last one; a list to pick from (an approval) marks its row with "›" as
// well, and then there is no box. A turn shows a status line above the box:
//
//   • Working (12s • esc to interrupt)
//
//   › text in the box                            <- "Ask Codex to do anything" (dim) when empty
//
//     ? for shortcuts                            100% context left

export type PromptBox = {
  /** A turn is running (it can be interrupted). */
  busy: boolean;
  /** What the user typed there and hasn't sent ("" when empty, or only a suggestion). */
  text: string;
};

// A character can arrive broken (cut in two on its way through WSL or ssh): \ufffd, in a rule or for the mark.
const RULE = /^\s*(?=.*─{5})[─\ufffd]{10,}/;

/** Without spaces and line breaks (the box breaks lines anywhere). */
export const flat = (s: string) => s.replace(/\s+/g, "");
/** How Claude Code shows a longer paste in its box, and a very long one (its start and end stay), in `flat` text. */
export const PASTED = /\[Pastedtext#\d+(?:\+\d+lines?)?\]|\[PastedContent\d+chars(?:#\d+)?\](?:#\d+)?/;
export const TRUNCATED = /\[\.\.\.Truncatedtext#\d+\+\d+lines\.\.\.\]/;

type Cell = { c: string; dim: boolean; inv: boolean };

/** Lines of styled characters, from text with escape sequences (or plain text). */
function styled(vt: string): Cell[][] {
  let dim = false;
  let inv = false;
  const sgr = (s: string) => {
    const ps = (s || "0").split(";");
    for (let i = 0; i < ps.length; i++) {
      const p = parseInt(ps[i] || "0", 10);
      if (p === 0) dim = inv = false;
      else if (p === 2) dim = true;
      else if (p === 22) dim = false;
      else if (p === 7) inv = true;
      else if (p === 27) inv = false;
      // Colors: 38;5;n or 38;2;r;g;b (one parameter when written with colons).
      else if ((p === 38 || p === 48 || p === 58) && !ps[i].includes(":")) i += ps[i + 1] === "2" ? 4 : 2;
    }
  };
  const seq = /\x1b\[([0-?]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()*+].|\x1b./g;
  return vt.split("\n").map((line) => {
    const out: Cell[] = [];
    const put = (s: string) => {
      for (const c of s) if (c !== "\r") out.push({ c, dim, inv });
    };
    let at = 0;
    for (const m of line.matchAll(seq)) {
      put(line.slice(at, m.index));
      at = m.index + m[0].length;
      if (m[2] === "m") sgr(m[1]);
      else if (m[2] === "C") put(" ".repeat(Math.min(500, parseInt(m[1] || "1", 10) || 1)));
    }
    put(line.slice(at));
    return out;
  });
}

/** The input box at the end of a screen (Claude Code's, else Codex's); null when there is none (a
 * question, another program). */
export function promptBox(screen: string): PromptBox | null {
  const cells = styled(screen);
  return claudeBox(cells) ?? codexBox(cells);
}

/** Without what is dim (a suggestion, a placeholder), but for a mark. */
const typed = (l: Cell[]) => l.filter((x, i) => /[❯>!›]/.test(x.c) || !(x.dim || (x.inv && l[i + 1]?.dim))).map((x) => x.c).join("");
/** A paste or an image waiting there, however it is drawn: all of the box then. */
const HELD = [PASTED, TRUNCATED, /\[Image#\d+\]/];

function claudeBox(cells: Cell[][]): PromptBox | null {
  const lines = cells.map((l) => l.map((x) => x.c).join("").trimEnd());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  let bottom = lines.length - 1;
  // Below the box: a few lines of mode, tasks and agents.
  while (bottom >= 0 && lines.length - bottom < 25 && !RULE.test(lines[bottom])) bottom--;
  if (bottom < 1 || !RULE.test(lines[bottom])) return null;
  let top = bottom - 1;
  while (top >= 0 && !RULE.test(lines[top])) top--;
  if (top < 0) return null;
  // "!" instead of "❯": what is typed there runs as a shell command.
  const mark = /^\s*([❯>!]|\ufffd+)(\s|$)/.exec(lines[top + 1] ?? "")?.[1];
  if (!mark) return null;
  const above = lines.slice(0, top).filter((l) => l.trim()).slice(-4);
  const busy =
    lines.slice(bottom + 1).some((l) => /esc to interrupt/i.test(l)) ||
    above.some((l) => /esc to interrupt/i.test(l) || /^\s*[·✢✳✶✻✽*∗]\s+\p{L}[\p{L}\s'-]*…/u.test(l));
  const body = (ls: string[]) => ls.join("\n").replace(/^\s*(?:[❯>!]|\ufffd+(?=\s|$))/, "").trim();
  const all = body(lines.slice(top + 1, bottom));
  let text = body(cells.slice(top + 1, bottom).map(typed));
  if (HELD.some((x) => x.test(flat(all)) && !x.test(flat(text)))) text = all;
  return { busy, text: mark === "!" ? `!${text}` : text };
}

/** Codex's box (see the top of this file). */
function codexBox(cells: Cell[][]): PromptBox | null {
  const lines = cells.map((l) => l.map((x) => x.c).join("").trimEnd());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const n = lines.length;
  let mark = -1;
  for (let i = n - 1; i >= 0 && n - i <= 30; i--)
    if (/^›(\s|$)/.test(lines[i])) {
      mark = i;
      break;
    }
  if (mark < 0) return null;
  const after = lines.slice(mark + 1);
  // A list to pick from (an approval, a question): no box.
  if (/^›\s+\d+\.\s/.test(lines[mark]) || after.some((l) => /press enter to (confirm|submit)|enter to select/i.test(l))) return null;
  // The footer: what follows the box's last blank line, a few lines at most.
  const blank = after.lastIndexOf("");
  const end = blank >= 0 && after.length - blank - 1 <= 3 ? mark + 1 + blank : n;
  const above = lines.slice(Math.max(0, mark - 12), mark).filter((l) => l.trim()).slice(-6);
  const busy = above.some((l) => /to interrupt\b/i.test(l) || /^\S\s+\p{L}[\p{L}\s'-]*\((?:\d+[hms]\s?)+(?:•|\))/u.test(l));
  const body = (ls: string[]) =>
    ls
      .map((l, i) => (i ? l.replace(/^ {2}/, "") : l.replace(/^›\s?/, "")))
      .join("\n")
      .trim();
  const all = body(lines.slice(mark, end));
  let text = body(cells.slice(mark, end).map(typed));
  if (HELD.some((x) => x.test(flat(all)) && !x.test(flat(text)))) text = all;
  return { busy, text };
}
