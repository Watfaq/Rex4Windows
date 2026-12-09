// The file editor (CodeMirror 6): line numbers, undo, search (Ctrl+F), bracket
// matching, the language of the file's extension (loaded when first needed),
// highlighting with the diff view's colours (hl-k/s/c/n classes), Ctrl+S to save.
import { EditorState, Compartment, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, highlightSpecialChars } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle, StreamLanguage, indentUnit } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { tags as t } from "@lezer/highlight";

const style = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword, t.modifier, t.self, t.null, t.bool], class: "hl-k" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character, t.attributeValue], class: "hl-s" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment, t.meta], class: "hl-c" },
  { tag: [t.number, t.integer, t.float, t.atom, t.unit, t.typeName, t.className, t.tagName], class: "hl-n" },
  { tag: [t.heading], class: "hl-k hl-b" },
  { tag: [t.emphasis], class: "hl-i" },
  { tag: [t.strong], class: "hl-b" },
  { tag: [t.link, t.url], class: "hl-s" },
  { tag: [t.propertyName, t.attributeName], class: "hl-p" },
  { tag: [t.invalid], class: "hl-x" },
]);

/** The language support for a file name, or null. */
export async function languageFor(path: string): Promise<Extension | null> {
  const name = path.split(/[\\/]/).pop()!.toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop()! : name;
  const legacy = async (f: () => Promise<any>) => StreamLanguage.define(await f());
  switch (ext) {
    case "js": case "mjs": case "cjs": case "jsx":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: ext === "jsx" });
    case "ts": case "mts": case "cts": case "tsx":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: ext === "tsx" });
    case "svelte": case "vue": case "html": case "htm":
      return (await import("@codemirror/lang-html")).html();
    case "rs": return (await import("@codemirror/lang-rust")).rust();
    case "py": case "pyw": return (await import("@codemirror/lang-python")).python();
    case "json": case "jsonc": case "json5": return (await import("@codemirror/lang-json")).json();
    case "md": case "markdown": case "mdx": return (await import("@codemirror/lang-markdown")).markdown();
    case "css": case "scss": case "less": return (await import("@codemirror/lang-css")).css();
    case "yaml": case "yml": return (await import("@codemirror/lang-yaml")).yaml();
    case "go": return (await import("@codemirror/lang-go")).go();
    case "c": case "h": case "cc": case "cpp": case "cxx": case "hpp": case "hh": case "m": case "mm":
      return (await import("@codemirror/lang-cpp")).cpp();
    case "java": case "kt": case "kts": case "scala": case "cs":
      return (await import("@codemirror/lang-java")).java();
    case "sql": return (await import("@codemirror/lang-sql")).sql();
    case "sh": case "bash": case "zsh": case "bashrc": case "zshrc": case "profile": case "env":
      return legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell);
    case "ps1": case "psm1": case "psd1":
      return legacy(async () => (await import("@codemirror/legacy-modes/mode/powershell")).powerShell);
    case "toml": return legacy(async () => (await import("@codemirror/legacy-modes/mode/toml")).toml);
    case "lua": return legacy(async () => (await import("@codemirror/legacy-modes/mode/lua")).lua);
    case "rb": return legacy(async () => (await import("@codemirror/legacy-modes/mode/ruby")).ruby);
    case "ini": case "conf": case "cfg": case "gitconfig":
      return legacy(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties);
    case "dockerfile": return legacy(async () => (await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile);
    case "nginx": return legacy(async () => (await import("@codemirror/legacy-modes/mode/nginx")).nginx);
    default:
      if (name === "makefile") return null;
      return null;
  }
}

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "13px", color: "var(--text-1)", backgroundColor: "transparent" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.5" },
  ".cm-content": { caretColor: "var(--text-1)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--text-3)", border: "none" },
  ".cm-activeLine": { backgroundColor: "var(--fill-subtle-hover)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--fill-subtle-hover)", color: "var(--text-1)" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--text-1)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": { backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent) !important" },
  ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent)", outline: "none" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, #d29922 35%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--bg-flyout, var(--bg-2))", color: "var(--text-1)" },
  ".cm-panels input, .cm-panels button": { fontSize: "12px" },
});

export type Editor = {
  view: EditorView;
  text: () => string;
  setText: (s: string) => void;
  setEditable: (on: boolean) => void;
  destroy: () => void;
};

/** An editor in `parent` holding `text`; `onchange` on every edit, `onsave` on Ctrl+S. */
/** `keepCR`: a file with mixed line endings: "\r" stays part of its lines, so each line keeps its own ending. */
export function createEditor(parent: HTMLElement, text: string, path: string, onchange: () => void, onsave: () => void, keepCR = false): Editor {
  const lang = new Compartment();
  const edit = new Compartment();
  const tabSize = /\.(go|mk)$|makefile$/i.test(path) ? "\t" : "  ";
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        ...(keepCR ? [EditorState.lineSeparator.of("\n")] : []),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        indentUnit.of(tabSize),
        syntaxHighlighting(style),
        lang.of([]),
        edit.of([EditorState.readOnly.of(true), EditorView.editable.of(false)]),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: () => (onsave(), true) },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((u) => u.docChanged && onchange()),
        theme,
      ],
    }),
  });
  languageFor(path).then((l) => l && view.dispatch({ effects: lang.reconfigure(l) }), () => {});
  return {
    view,
    text: () => view.state.doc.toString(),
    setEditable: (on) => view.dispatch({ effects: edit.reconfigure(on ? [] : [EditorState.readOnly.of(true), EditorView.editable.of(false)]) }),
    setText: (s) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: s } }),
    destroy: () => view.destroy(),
  };
}
