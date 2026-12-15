// Links in a terminal: web addresses in its text (also across wrapped lines, as a
// long sign-in URL is) and OSC 8 hyperlinks a program prints. A click opens one in
// the default browser through the opener plugin (Ctrl+click too); a drag that
// starts or ends on it selects instead. A program that takes the mouse (vim with
// mouse=a) gets the click as well. Only http, https and mailto are opened.
import type { IBufferLine, ILink, ILinkProvider, ILinkHandler, Terminal } from "@xterm/xterm";
import { openUrl } from "@tauri-apps/plugin-opener";

/** What opens a link; self-tests swap it so no browser starts. */
let opener: (url: string) => Promise<unknown> = (u) => openUrl(u);
export function setLinkOpener(f: ((url: string) => Promise<unknown>) | null) {
  opener = f ?? ((u) => openUrl(u));
}

export const safeUrl = (u: string) => /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(u.trim());

export function openLink(url: string) {
  if (!safeUrl(url)) return Promise.resolve(false);
  return opener(url.trim()).then(
    () => true,
    (e) => (console.warn("open link", e), false),
  );
}

/** Where the left button last went down in a terminal: a click opens a link, a drag doesn't. */
let down: { x: number; y: number } | null = null;
export function watchClicks(el: HTMLElement) {
  el.addEventListener("mousedown", (e) => e.button === 0 && (down = { x: e.clientX, y: e.clientY }), true);
}
const wantsOpen = (e: MouseEvent) => e.button === 0 && (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4);

const URL_RE = /\b(?:https?:\/\/|mailto:)[^\s"'<>`　-〿＀-￯]+/gi;

/** Trim what is usually punctuation after an address, keeping balanced brackets. */
export function trimUrl(u: string): string {
  let s = u.replace(/[.,;:!?'"*]+$/, "");
  for (const [o, c] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
    while (s.endsWith(c) && s.split(o).length < s.split(c).length) s = s.slice(0, -1).replace(/[.,;:!?'"*]+$/, "");
  }
  return s;
}

/** Web addresses in some text: [start, end) offsets. */
export function findUrls(text: string): { start: number; end: number; url: string }[] {
  const out: { start: number; end: number; url: string }[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const url = trimUrl(m[0]);
    if (url.length > 8) out.push({ start: m.index!, end: m.index! + url.length, url });
  }
  return out;
}

type Cell = { x: number; y: number; w: number };

/** How many rows up and down from the pointer a wrapped line is followed (addresses aren't longer). */
const NEAR = 40;

/** The logical line at `y0` (wrapped rows joined) as text, with each character's cell; only the
 * rows near it. A full buffer counts its rows round and round (getLine past the end starts over),
 * so a line that fills all of it (a program drawing the whole screen without line breaks) would
 * never end: this ran on every mouse move, and took the window down. */
function logicalLine(term: Terminal, y0: number): { text: string; cells: Cell[] } {
  const buf = term.buffer.active;
  let top = y0;
  while (top > 0 && y0 - top < NEAR && buf.getLine(top)?.isWrapped) top--;
  let text = "";
  const cells: Cell[] = [];
  const cell = buf.getNullCell();
  const end = Math.min(buf.length, y0 + NEAR + 1);
  for (let y = top; y < end; y++) {
    const line: IBufferLine | undefined = buf.getLine(y);
    if (!line || (y > top && !line.isWrapped)) break;
    for (let x = 0; x < line.length; x++) {
      line.getCell(x, cell);
      const w = cell.getWidth();
      if (w === 0) continue; // the second half of a wide character
      const ch = cell.getChars() || " ";
      for (const c of ch) {
        text += c;
        cells.push({ x: x + 1, y: y + 1, w });
      }
    }
  }
  return { text, cells };
}

/** Plain-text addresses as xterm links (1-based cells, end inclusive). */
export function urlLinkProvider(term: Terminal, hint: (on: boolean) => void): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const { text, cells } = logicalLine(term, y - 1);
      const links: ILink[] = [];
      for (const m of findUrls(text)) {
        const a = cells[m.start];
        const b = cells[m.end - 1];
        if (!a || !b || y < a.y || y > b.y) continue;
        links.push({
          range: { start: { x: a.x, y: a.y }, end: { x: b.x + b.w - 1, y: b.y } },
          text: m.url,
          decorations: { pointerCursor: true, underline: true },
          activate: (e, t) => {
            if (wantsOpen(e)) void openLink(t);
          },
          hover: () => hint(true),
          leave: () => hint(false),
        });
      }
      callback(links.length ? links : undefined);
    },
  };
}

/** OSC 8 hyperlinks: the same click. */
export function osc8Handler(hint: (on: boolean) => void): ILinkHandler {
  return {
    activate: (e, uri) => {
      if (wantsOpen(e)) void openLink(uri);
    },
    hover: () => hint(true),
    leave: () => hint(false),
    allowNonHttpProtocols: false,
  };
}
