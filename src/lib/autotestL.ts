// Self-test for links in terminals (termLinks.ts): REX4W_AUTOTEST=lk-all, run by
// `scripts\run-d.ps1 -Scenario lk-all -Wsl ""`. Text is written into the pane's
// xterm only (never to the shell), and the opener is replaced, so no browser starts.
import type { Terminal } from "@xterm/xterm";
import { findUrls, trimUrl, safeUrl, setLinkOpener, openLink } from "./termLinks";

type Out = Record<string, any>;
export type CtxL = { block: () => string | null | undefined; sleep: (ms: number) => Promise<unknown> };

function check(r: Out, name: string, ok: boolean, detail?: unknown) {
  (r.checks ??= {})[name] = ok;
  if (!ok) (r.failed ??= []).push(detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`);
}

export async function autotestL(name: string, out: Out, c: CtxL) {
  const r: Out = {};
  out.l = r;
  out.name = name;
  const opened: string[] = [];
  setLinkOpener(async (u) => void opened.push(u));
  try {
    // Finding addresses in text.
    check(r, "trailing dot", trimUrl("https://a.com/x.") === "https://a.com/x");
    check(r, "balanced parens kept", trimUrl("https://en.wikipedia.org/wiki/A_(b)") === "https://en.wikipedia.org/wiki/A_(b)");
    check(r, "closing paren dropped", trimUrl("https://a.com/x)") === "https://a.com/x");
    const f = findUrls("见 https://a.com/p?q=1，然后 (see http://b.org/x) mailto:me@x.org");
    check(r, "finds them", JSON.stringify(f.map((x) => x.url)) === JSON.stringify(["https://a.com/p?q=1", "http://b.org/x", "mailto:me@x.org"]), f);
    check(r, "only web links", safeUrl("https://x") && !safeUrl("file:///C:/x") && !safeUrl("javascript:alert(1)") && !safeUrl("ms-settings:"));
    check(r, "refuses others", (await openLink("file:///C:/Windows")) === false && !opened.length, opened);

    // The pane, with links written into its xterm.
    let block: string | null | undefined;
    for (let i = 0; i < 50 && !(block = c.block()); i++) await c.sleep(200);
    const term: Terminal | undefined = block ? (window as any).__rexTerms?.[block] : undefined;
    check(r, "terminal up", !!term);
    if (!term) return;
    await c.sleep(1500);
    const long = "https://claude.ai/oauth/authorize?code=true&client_id=" + "x".repeat(term.cols + 20) + "&state=end";
    await new Promise<void>((res) =>
      term.write(
        "\x1b[2J\x1b[H" +
          "中文 visit https://example.com/a_(b)?c=1. ok\r\n" +
          long + "\r\n" +
          "an \x1b]8;;https://osc8.example/doc\x07OSC link\x1b]8;;\x07 here\r\n" +
          "unsafe \x1b]8;;file:///C:/Windows\x07file link\x1b]8;;\x07\r\n",
        res,
      ),
    );
    const screen = term.element!.querySelector<HTMLElement>(".xterm-screen")!;
    const rect = screen.getBoundingClientRect();
    const cw = rect.width / term.cols;
    const ch = rect.height / term.rows;
    const buf = term.buffer.active;
    /** The viewport cell (0-based) where some text starts. */
    const at = (needle: string, nth = 0) => {
      for (let y = 0; y < term.rows; y++) {
        const s = buf.getLine(buf.viewportY + y)?.translateToString(true) ?? "";
        const x = s.indexOf(needle);
        if (x >= 0 && nth-- === 0) return { x, y };
      }
      return null;
    };
    const mouse = (type: string, cell: { x: number; y: number }, ctrl: boolean) =>
      screen.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: type === "mouseup" || type === "click" ? 0 : type === "mousedown" ? 1 : 0,
          ctrlKey: ctrl,
          clientX: rect.left + (cell.x + 0.5) * cw,
          clientY: rect.top + (cell.y + 0.5) * ch,
        }),
      );
    const click = async (cell: { x: number; y: number } | null, ctrl: boolean) => {
      if (!cell) return;
      mouse("mousemove", { x: cell.x + 1, y: cell.y }, ctrl);
      await c.sleep(50);
      mouse("mousemove", cell, ctrl);
      await c.sleep(250);
      mouse("mousedown", cell, ctrl);
      mouse("mouseup", cell, ctrl);
      mouse("click", cell, ctrl);
      await c.sleep(150);
    };
    // "中文" is two wide characters: the link starts 2 cells right of its index in the string.
    const ex = at("example.com");
    r.cells = { ex, cw, ch, cols: term.cols };
    await click(ex && { x: ex.x + 2, y: ex.y }, false);
    check(r, "a plain click opens the address", opened.length === 1 && opened[0] === "https://example.com/a_(b)?c=1", opened);
    // A drag along the link selects; it opens nothing.
    if (ex) {
      mouse("mousemove", { x: ex.x + 2, y: ex.y }, false);
      await c.sleep(250);
      mouse("mousedown", { x: ex.x + 2, y: ex.y }, false);
      mouse("mousemove", { x: ex.x + 9, y: ex.y }, false);
      mouse("mouseup", { x: ex.x + 9, y: ex.y }, false);
      mouse("click", { x: ex.x + 9, y: ex.y }, false);
      await c.sleep(150);
    }
    check(r, "a drag on a link doesn't open it", opened.length === 1, opened);
    await click(ex && { x: ex.x + 2, y: ex.y }, true);
    check(r, "Ctrl+click opens the address too", opened.length === 2 && opened.at(-1) === "https://example.com/a_(b)?c=1", opened);
    const hint = term.element!.closest("[title]")?.getAttribute("title") ?? (term.element!.parentElement?.getAttribute("title") || "");
    r.hint = hint;
    check(r, "hover says a click opens it", /^Click to open/.test(hint), hint);
    const wrapped = at("xxxxxxxx", 1);
    await click(wrapped && { x: wrapped.x + 3, y: wrapped.y }, true);
    check(r, "a wrapped address opens whole", opened.at(-1) === long, { got: opened.at(-1)?.slice(-30), wrapped });
    const osc = at("OSC link");
    await click(osc && { x: osc.x + 1, y: osc.y }, true);
    check(r, "OSC 8 link opens", opened.at(-1) === "https://osc8.example/doc", opened);
    const n = opened.length;
    const bad = at("file link");
    await click(bad && { x: bad.x + 1, y: bad.y }, true);
    check(r, "OSC 8 file: link refused", opened.length === n, opened);
    // A program that asked for mouse reports (a TUI): a click still opens.
    await new Promise<void>((res) => term.write("\x1b[?1000h\x1b[?1006h", res));
    const m = opened.length;
    await click(ex && { x: ex.x + 2, y: ex.y }, false);
    check(r, "a click with mouse reporting on", opened.length === m + 1, opened.slice(m));
    await new Promise<void>((res) => term.write("\x1b[?1006l\x1b[?1000l", res));
    r.opened = opened;
    // A program that fills the whole screen without a line break: every row continues the one
    // before, and the buffer goes round. The mouse over it once froze the window for good.
    await new Promise<void>((res) => term.write("\x1b[?1049h\x1b[H" + "x".repeat(term.cols * term.rows * 2), res));
    let wrapped2 = 0;
    for (let y = 0; y < buf.length; y++) if (term.buffer.active.getLine(y)?.isWrapped) wrapped2++;
    const t0 = performance.now();
    await click({ x: 5, y: 5 }, false);
    check(r, "a screen full of one line doesn't hang the mouse", wrapped2 === term.rows && performance.now() - t0 < 2000, { wrapped2, rows: term.rows, ms: performance.now() - t0 });
    await new Promise<void>((res) => term.write("\x1b[?1049l", res));
  } finally {
    setLinkOpener(null);
    const failed = r.failed?.length ?? 0;
    r.summary = `${Object.keys(r.checks ?? {}).length - failed}/${Object.keys(r.checks ?? {}).length} passed`;
  }
}
