// Read-only git for the file panel (src-tauri/src/git.rs runs it on This PC,
// in WSL or over ssh): what changed in a folder's repository, one file's diff,
// a unified-diff parser, side-by-side pairing and a small syntax highlighter.
import { invoke } from "@tauri-apps/api/core";

export type GitEntry = { path: string; orig?: string; xy: string };
export type GitStatus = { repo: false } | { repo: true; root: string; branch?: string | null; entries: GitEntry[]; truncated: boolean };

export const gitStatus = (server: string, path: string) => invoke<GitStatus>("rex_git_status", { server, path });
export const gitDiff = (server: string, root: string, path: string, untracked: boolean) =>
  invoke<{ text: string; truncated: boolean }>("rex_git_diff", { server, root, path, untracked });

/** One letter for an entry: M(odified), A(dded), D(eleted), R(enamed), U(nmerged), ? (untracked). */
export function mark(e: Pick<GitEntry, "xy">): "M" | "A" | "D" | "R" | "U" | "?" {
  const [x, y] = e.xy;
  if (e.xy === "??") return "?";
  if (x === "U" || y === "U" || e.xy === "AA" || e.xy === "DD") return "U";
  if (x === "R" || x === "C") return "R";
  if (x === "D" || y === "D") return "D";
  if (x === "A") return "A";
  return "M";
}

export const markTitle: Record<ReturnType<typeof mark>, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  U: "Conflict",
  "?": "New (untracked)",
};

/** Changed files only (an untracked folder, "dir/", stays a folder). */
export const isDirEntry = (e: GitEntry) => e.path.endsWith("/");

// ------------------------------------------------------------ unified diff

export type Line = { kind: "ctx" | "add" | "del"; text: string; old?: number; new?: number };
export type Hunk = { header: string; lines: Line[] };
export type FileDiff = { oldPath: string; newPath: string; binary: boolean; hunks: Hunk[]; meta: string[] };

/** Parse `git diff` output (one or more files). "\ No newline at end of file" is dropped. */
export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let f: FileDiff | null = null;
  let h: Hunk | null = null;
  let o = 0,
    n = 0;
  const strip = (p: string) => p.replace(/^"(.*)"$/, "$1").replace(/^[ab]\//, "");
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("diff --git ")) {
      f = { oldPath: "", newPath: "", binary: false, hunks: [], meta: [] };
      files.push(f);
      h = null;
      continue;
    }
    if (!f) continue;
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      o = +m[1];
      n = +m[2];
      h = { header: line, lines: [] };
      f.hunks.push(h);
      continue;
    }
    if (h) {
      // Inside a hunk every line starts with " ", "+", "-" or "\" (git never sends a bare empty one).
      const c = line[0];
      if (c === "+") h.lines.push({ kind: "add", text: line.slice(1), new: n++ });
      else if (c === "-") h.lines.push({ kind: "del", text: line.slice(1), old: o++ });
      else if (c === " ") h.lines.push({ kind: "ctx", text: line.slice(1), old: o++, new: n++ });
      continue;
    }
    if (line.startsWith("--- ")) f.oldPath = strip(line.slice(4));
    else if (line.startsWith("+++ ")) f.newPath = strip(line.slice(4));
    else if (line.startsWith("Binary files ") || line === "GIT binary patch") f.binary = true;
    else if (line) f.meta.push(line);
  }
  return files;
}
export type Row = { left?: Line; right?: Line };

/** Side by side: context on both sides, a run of deletions paired with the additions after it. */
export function sideBySide(h: Hunk): Row[] {
  const rows: Row[] = [];
  let i = 0;
  const L = h.lines;
  while (i < L.length) {
    if (L[i].kind === "ctx") {
      rows.push({ left: L[i], right: L[i] });
      i++;
      continue;
    }
    const dels: Line[] = [];
    const adds: Line[] = [];
    while (i < L.length && L[i].kind === "del") dels.push(L[i++]);
    while (i < L.length && L[i].kind === "add") adds.push(L[i++]);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ left: dels[k], right: adds[k] });
  }
  return rows;
}

export function stats(f: FileDiff): { add: number; del: number } {
  let add = 0,
    del = 0;
  for (const h of f.hunks) for (const l of h.lines) l.kind === "add" ? add++ : l.kind === "del" ? del++ : 0;
  return { add, del };
}

// ------------------------------------------------------------ highlighting

type Lang = { kw: RegExp | null; line: string[]; block: [string, string][]; strings: string[] };

const KW = (words: string) => new RegExp(`^(?:${words.trim().split(/\s+/).join("|")})\\b`);
const C_LIKE = { line: ["//"], block: [["/*", "*/"]] as [string, string][], strings: ['"', "'", "`"] };
const LANGS: Record<string, Lang> = {
  ts: {
    ...C_LIKE,
    kw: KW(
      "abstract as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private protected public readonly return set static super switch this throw true try type typeof undefined var void while with yield",
    ),
  },
  rs: {
    ...C_LIKE,
    strings: ['"'],
    kw: KW("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while Some None Ok Err"),
  },
  go: { ...C_LIKE, kw: KW("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false") },
  c: { ...C_LIKE, strings: ['"', "'"], kw: KW("auto break case char class const continue default delete do double else enum extern false float for goto if inline int long namespace new nullptr private protected public return short signed sizeof static struct switch template this throw true try typedef union unsigned using virtual void volatile while") },
  java: { ...C_LIKE, strings: ['"', "'"], kw: KW("abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long new null package private protected public return short static super switch this throw throws true false try void while val var fun when object override") },
  py: { kw: KW("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield"), line: ["#"], block: [], strings: ['"""', "'''", '"', "'"] },
  sh: { kw: KW("if then else elif fi for while until do done case esac function in return local export set unset echo exit"), line: ["#"], block: [], strings: ['"', "'"] },
  ps1: { kw: KW("if else elseif foreach for while do switch function param return try catch finally throw begin process end"), line: ["#"], block: [["<#", "#>"]], strings: ['"', "'"] },
  lua: { kw: KW("and break do else elseif end false for function goto if in local nil not or repeat return then true until while"), line: ["--"], block: [], strings: ['"', "'"] },
  rb: { kw: KW("begin class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true unless until when while yield"), line: ["#"], block: [], strings: ['"', "'"] },
  css: { kw: null, line: [], block: [["/*", "*/"]], strings: ['"', "'"] },
  html: { kw: null, line: [], block: [["<!--", "-->"]], strings: ['"', "'"] },
  json: { kw: KW("true false null"), line: [], block: [], strings: ['"'] },
  yaml: { kw: KW("true false null yes no"), line: ["#"], block: [], strings: ['"', "'"] },
  toml: { kw: KW("true false"), line: ["#"], block: [], strings: ['"', "'"] },
  sql: { kw: /^(?:select|from|where|insert|into|values|update|set|delete|create|table|alter|drop|join|left|right|inner|outer|on|and|or|not|null|as|group|by|order|limit|primary|key|index)\b/i, line: ["--"], block: [["/*", "*/"]], strings: ["'", '"'] },
};
const EXT: Record<string, string> = {
  ts: "ts", tsx: "ts", js: "ts", jsx: "ts", mjs: "ts", cjs: "ts", svelte: "ts", vue: "ts",
  rs: "rs", go: "go", c: "c", h: "c", cc: "c", cpp: "c", hpp: "c", cs: "java", java: "java", kt: "java", kts: "java", swift: "java", scala: "java",
  py: "py", sh: "sh", bash: "sh", zsh: "sh", fish: "sh", ps1: "ps1", psm1: "ps1", lua: "lua", rb: "rb",
  css: "css", scss: "css", less: "css", html: "html", xml: "html", svg: "html", json: "json", jsonc: "json", yml: "yaml", yaml: "yaml", toml: "toml", sql: "sql",
};

export function langOf(path: string): string | null {
  const base = path.split(/[\\/]/).pop() ?? "";
  if (/^(Dockerfile|Makefile)$/i.test(base)) return "sh";
  const ext = base.includes(".") ? base.split(".").pop()!.toLowerCase() : "";
  return EXT[ext] ?? null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One line as HTML: strings, comments, numbers and keywords in spans (line by line, so a block comment
 * shows as one only on its own lines). Everything else is escaped text. */
export function highlight(text: string, lang: string | null): string {
  const L = lang ? LANGS[lang] : undefined;
  if (!L || text.length > 2000) return esc(text);
  let out = "";
  let i = 0;
  const span = (cls: string, s: string) => `<span class="hl-${cls}">${esc(s)}</span>`;
  while (i < text.length) {
    const rest = text.slice(i);
    const lc = L.line.find((p) => rest.startsWith(p));
    if (lc) return out + span("c", rest);
    const bc = L.block.find(([a]) => rest.startsWith(a));
    if (bc) {
      const end = rest.indexOf(bc[1], bc[0].length);
      const s = end < 0 ? rest : rest.slice(0, end + bc[1].length);
      out += span("c", s);
      i += s.length;
      continue;
    }
    const q = L.strings.find((p) => rest.startsWith(p));
    if (q) {
      let j = q.length;
      while (j < rest.length && !rest.startsWith(q, j)) j += rest[j] === "\\" ? 2 : 1;
      const s = rest.slice(0, Math.min(rest.length, j + q.length));
      out += span("s", s);
      i += s.length;
      continue;
    }
    const num = /^(?:0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b/i.exec(rest);
    if (num && !/[\w$]/.test(text[i - 1] ?? "")) {
      out += span("n", num[0]);
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (word) {
      out += L.kw?.test(word[0]) && L.kw.exec(word[0])?.[0].length === word[0].length ? span("k", word[0]) : esc(word[0]);
      i += word[0].length;
      continue;
    }
    out += esc(text[i]);
    i++;
  }
  return out;
}
