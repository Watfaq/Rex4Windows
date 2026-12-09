// Export a terminal block's screen and scrollback with
// com.superlogical.terminal.format (read in parts with blob_read), then save
// it with a save dialog or to a given path.
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { rex } from "./rex";

export type ExportFormat = "text" | "vt" | "html";

export const EXPORT_FORMATS: { format: ExportFormat; title: string; ext: string; filter: string }[] = [
  { format: "text", title: "Plain text", ext: "txt", filter: "Text" },
  { format: "vt", title: "With colors (ANSI escape sequences)", ext: "ansi", filter: "ANSI text" },
  { format: "html", title: "With colors (HTML)", ext: "html", filter: "HTML" },
];

const T = "com.superlogical.terminal.";
const MAX = 983040;

/** The block's whole screen and scrollback in `format`. */
export async function formatBlock(server: string, sessionId: string, blockId: string, format: ExportFormat) {
  const ids = { session_id: sessionId, block_id: blockId };
  const first = await rex.call(server, T + "format", {
    ...ids,
    args: { format, trim: format === "text", unwrap: format === "text", max_bytes: MAX },
  });
  let content: string = first.content ?? "";
  if (first.id && first.eof !== true) {
    // offset counts bytes of what we have so far.
    let offset = new TextEncoder().encode(content).length;
    for (let i = 0; i < 1000; i++) {
      const part = await rex.call(server, T + "blob_read", { ...ids, args: { id: first.id, offset, max_bytes: MAX } });
      content += part.data ?? "";
      offset += new TextEncoder().encode(part.data ?? "").length;
      if (part.eof || !part.data) break;
    }
  }
  return content;
}

function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Export and save. With `path`, writes there without asking (self-tests).
 * Returns the saved path, or null if the dialog was cancelled. */
export async function exportBlock(
  server: string,
  sessionId: string,
  blockId: string,
  format: ExportFormat,
  path?: string,
  /** The pane's colors and font, for the HTML page. */
  look?: { background?: string; foreground?: string; font?: string },
): Promise<{ path: string; bytes: number } | null> {
  const f = EXPORT_FORMATS.find((x) => x.format === format)!;
  const content = await formatBlock(server, sessionId, blockId, format);
  if (!path) {
    const dirs = await invoke<{ downloads?: string | null }>("rex_default_dirs");
    const name = `rex-${blockId.slice(-6)}-${stamp()}.${f.ext}`;
    const chosen = await save({
      title: `Export terminal: ${f.title}`,
      defaultPath: dirs.downloads ? `${dirs.downloads}\\${name}` : name,
      filters: [{ name: f.filter, extensions: [f.ext] }, { name: "All files", extensions: ["*"] }],
    });
    if (!chosen) return null;
    path = chosen;
  }
  const out = format === "html" && !/^\s*<!doctype|<html/i.test(content)
    ? htmlPage(content, look)
    : content;
  await invoke("rex_write_text_file", { path, contents: out });
  return { path, bytes: new TextEncoder().encode(out).length };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const cssColor = (c: string | undefined, d: string) => (c && /^#[0-9a-f]{3,8}$|^rgba?\([\d.,\s%]+\)$/i.test(c) ? c : d);

/** A whole page around the server's HTML: the pane's colors, a monospace font, the time saved. */
export function htmlPage(content: string, look?: { background?: string; foreground?: string; font?: string }) {
  const bg = cssColor(look?.background, "#1e1e1e");
  const fg = cssColor(look?.foreground, "#dddddd");
  const font = (look?.font ?? "").replace(/[;{}<>]/g, "");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Rex terminal output ${esc(new Date().toLocaleString())}</title>
<style>
body{margin:0;padding:16px 20px;background:${bg};color:${fg};font:13px/1.35 ${font ? font + ", " : ""}"Cascadia Mono",Consolas,monospace}
pre,div{font:inherit;white-space:pre-wrap;word-break:break-all}
</style></head>
<body>
${content}
</body></html>
`;
}