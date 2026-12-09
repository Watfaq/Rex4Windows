// One file of a server, for the preview and the editor (files.rs).
import { invoke } from "@tauri-apps/api/core";
import { marked } from "marked";
import DOMPurify from "dompurify";

export type FileData =
  | { kind: "text"; size: number; hash: string; text: string; bom: boolean; eol: "lf" | "crlf" | "mixed" }
  | { kind: "image"; size: number; hash: string; mime: string; data: string }
  | { kind: "binary" | "notutf8"; size: number; hash: string }
  | { kind: "large"; size: number; limit: number };

export type SaveResult = { ok: true; hash: string; size: number } | { conflict: true; hash: string };

export const fileRead = (server: string, path: string) => invoke<FileData>("rex_file_read", { server, path });

/** Save `text` (with "\n" lines) back in the file's own line endings and BOM. */
export function fileWrite(server: string, path: string, text: string, opts: { eol: "lf" | "crlf" | "mixed"; bom: boolean; expect?: string; force?: boolean }) {
  const out = opts.eol === "crlf" ? text.replace(/\r?\n/g, "\r\n") : text;
  return invoke<SaveResult>("rex_file_write", { server, path, text: out, bom: opts.bom, expect: opts.expect ?? null, force: !!opts.force });
}

/** The editor's text ("\n" lines) from a file's text, and back: mixed endings are kept as they are. */
export const toEditor = (text: string, eol: string) => (eol === "crlf" ? text.replace(/\r\n/g, "\n") : text);

export function sizeText(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const isMarkdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

/** Markdown as safe HTML (no scripts, no event handlers; links are opened by the caller). */
export function renderMarkdown(src: string): string {
  const html = marked.parse(src, { async: false, gfm: true, breaks: false }) as string;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input", "button", "iframe"] });
}
