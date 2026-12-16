<script lang="ts">
  // One file of a server: a preview (text highlighted, images, Markdown rendered
  // or as source) and, with Edit, an editor (CodeMirror) that saves back with
  // Ctrl+S. A save is refused when the file changed since it was read, until the
  // user says to overwrite; closing with unsaved changes asks first. The file
  // keeps its line endings and BOM. Text over 2 MB, binary and non-UTF-8 files
  // are only described.
  import { onDestroy, tick } from "svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Button from "$lib/ui/Button.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import Segmented from "$lib/ui/Segmented.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { openLink } from "$lib/termLinks";
  import { fileRead, fileWrite, toEditor, sizeText, isMarkdown, renderMarkdown, type FileData } from "./files";
  import { createEditor, type Editor } from "./editor";

  type Props = {
    open: boolean;
    server: string;
    path: string;
    /** Start in the editor. */
    editing?: boolean;
    /** Shown as a Diff button when the file has changes in git. */
    ondiff?: () => void;
    /** After a save (the panel refreshes its git markers). */
    onsaved?: () => void;
    /** Shown as an "Open on this PC" button (rex open: download, then the default app). */
    onopen?: () => void;
    /** The file as already read (shown without reading it again). */
    initial?: FileData;
    /** Where the file comes from, shown before its folder (rex open: the server's name). */
    from?: string;
  };
  let { open = $bindable(), server, path, editing = $bindable(false), ondiff, onsaved, onopen, from, initial }: Props = $props();

  let data = $state<FileData | null>(null);
  let error = $state("");
  let loading = $state(false);
  let dirty = $state(false);
  let saving = $state(false);
  let saved = $state("");
  /** The file changed on disk since it was read: save stopped, asking. */
  let conflict = $state(false);
  /** Closing with unsaved changes: asking. */
  let asking = $state(false);
  let mdView = $state<"rendered" | "source">("rendered");
  let host = $state<HTMLElement>();
  let ed: Editor | null = null;
  let seq = 0;

  const name = $derived(path.split(/[\\/]/).pop() ?? path);
  const text = $derived(data?.kind === "text" ? data : null);
  const md = $derived(!!text && isMarkdown(path));
  const showRendered = $derived(md && mdView === "rendered" && !editing);
  const html = $derived(showRendered && text ? renderMarkdown(text.text) : "");

  export async function load() {
    const my = ++seq;
    loading = true;
    error = "";
    conflict = false;
    asking = false;
    try {
      const d = await fileRead(server, path);
      if (my !== seq) return;
      data = d;
      dirty = false;
      if (d.kind !== "text") editing = false;
    } catch (e) {
      if (my === seq) ((data = null), (error = `${e}`));
    } finally {
      if (my === seq) loading = false;
    }
  }

  // A new file (or reopened): read it.
  let lastKey = "";
  $effect(() => {
    const k = `${open}|${server}|${path}`;
    if (k === lastKey) return;
    lastKey = k;
    if (open) {
      mdView = "rendered";
      saved = "";
      if (initial) ((data = initial), (error = ""), (dirty = false));
      else load();
    } else {
      ed?.destroy();
      ed = null;
      data = null;
    }
  });

  // The editor shows the text (read-only until Edit) whenever there is text and it isn't rendered Markdown.
  $effect(() => {
    const t = text;
    const want = !!t && !showRendered && !!host;
    if (!want) {
      ed?.destroy();
      ed = null;
      return;
    }
    if (!ed) {
      ed = createEditor(host!, toEditor(t!.text, t!.eol), path, () => (dirty = true), () => void save(), t!.eol === "mixed");
      dirty = false;
    }
    ed.setEditable(editing);
    if (editing) tick().then(() => ed?.view.focus());
  });
  onDestroy(() => ed?.destroy());

  export async function save(force = false) {
    if (!ed || !text || !editing || saving) return { ok: false };
    saving = true;
    error = "";
    try {
      const r = await fileWrite(server, path, ed.text(), { eol: text.eol, bom: text.bom, expect: text.hash, force });
      if ("conflict" in r) {
        conflict = true;
        return { conflict: true };
      }
      conflict = false;
      // What is on disk now is what the editor holds.
      data = { ...text, hash: r.hash, size: r.size, text: ed.text() };
      // The effect above must not rebuild the editor: same text, nothing to redo.
      dirty = false;
      saved = `Saved ${new Date().toLocaleTimeString()}`;
      onsaved?.();
      return { ok: true };
    } catch (e) {
      error = `Couldn't save: ${e}`;
      return { ok: false, error: `${e}` };
    } finally {
      saving = false;
    }
  }

  async function reload() {
    ed?.destroy();
    ed = null;
    await load();
  }

  function startEdit() {
    if (text) editing = true;
  }

  function beforeclose() {
    if (editing && dirty) {
      asking = true;
      return false;
    }
    return true;
  }
  function discard() {
    dirty = false;
    asking = false;
    editing = false;
    open = false;
  }
  async function saveAndClose() {
    const r = await save();
    if (r.ok) ((asking = false), (editing = false), (open = false));
  }

  function mdClick(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    if (/^(https?:|mailto:)/i.test(href)) openLink(href);
  }

  /** What the test sees. */
  export function snapshot() {
    return {
      kind: data?.kind ?? null,
      eol: text?.eol ?? null,
      bom: text?.bom ?? null,
      size: data?.size ?? null,
      error,
      loading,
      editing,
      dirty,
      conflict,
      asking,
      saved,
      rendered: showRendered,
      editorText: ed?.text() ?? null,
      editable: !!ed && !ed.view.state.readOnly,
    };
  }
  export function typeInEditor(s: string, at: "end" | number = "end") {
    if (!ed) return false;
    const pos = at === "end" ? ed.view.state.doc.length : at;
    ed.view.dispatch({ changes: { from: pos, insert: s } });
    return true;
  }
  export const actions = { save, reload, startEdit, discard, close: () => beforeclose() && (open = false), setMd: (v: "rendered" | "source") => (mdView = v), overwrite: () => save(true) };
</script>

<Dialog bind:open title="File" width={1100} {beforeclose}>
  <div class="head">
    <Icon name="file" size={14} />
    <span class="path" title={path}>{name}</span>
    <span class="dim" title={path}>{from ? `${from}: ` : ""}{path.slice(0, path.length - name.length)}</span>
    <span class="grow"></span>
    {#if data && data.kind !== "large"}<span class="dim">{sizeText(data.size)}</span>{/if}
    {#if text}
      <span class="tag" title="Line endings are kept as they are">{text.eol === "crlf" ? "CRLF" : text.eol === "mixed" ? "Mixed EOL" : "LF"}{text.bom ? " · BOM" : ""}</span>
    {/if}
    {#if editing && dirty}<span class="dot" title="Unsaved changes">●</span>{:else if saved}<span class="dim">{saved}</span>{/if}
    {#if md && !editing}
      <Segmented
        bind:value={mdView}
        label="Markdown"
        options={[
          { value: "rendered", label: "Rendered" },
          { value: "source", label: "Source" },
        ]}
      />
    {/if}
    {#if ondiff}<Button size="sm" icon="diff" onclick={ondiff}>Diff</Button>{/if}
    {#if onopen}<Button size="sm" icon="open" class="file-open-local" onclick={onopen} title="Download to Downloads\Rex and open it with its default app">Open on this PC</Button>{/if}
    <IconButton icon="refresh" size="sm" label="Reload from disk" onclick={reload} disabled={loading} />
    {#if text && !editing}
      <Button size="sm" icon="edit" onclick={startEdit}>Edit</Button>
    {:else if editing}
      <Button size="sm" variant="accent" disabled={!dirty || saving} onclick={() => save()} title="Save (Ctrl+S)">{saving ? "Saving…" : "Save"}</Button>
    {/if}
  </div>
  {#if conflict}
    <div class="bar warn" role="alert">
      <span>This file changed on disk after you opened it.</span>
      <span class="grow"></span>
      <Button size="sm" variant="danger" onclick={() => save(true)}>Overwrite</Button>
      <Button size="sm" onclick={reload}>Reload (drop my changes)</Button>
      <Button size="sm" variant="subtle" onclick={() => (conflict = false)}>Cancel</Button>
    </div>
  {/if}
  {#if asking}
    <div class="bar warn" role="alert">
      <span>You have unsaved changes.</span>
      <span class="grow"></span>
      <Button size="sm" variant="accent" onclick={saveAndClose}>Save</Button>
      <Button size="sm" variant="danger" onclick={discard}>Discard</Button>
      <Button size="sm" variant="subtle" onclick={() => (asking = false)}>Keep editing</Button>
    </div>
  {/if}
  <div class="body" class:editing>
    {#if loading && !data}
      <div class="msg">Loading…</div>
    {:else if error && !data}
      <div class="msg err">{error}</div>
    {:else if data?.kind === "large"}
      <div class="msg">This file is {sizeText(data.size)}: too large to show here (up to {sizeText(data.limit)}). {onopen ? "Use Open on this PC." : "Download it from the file list instead."}</div>
    {:else if data?.kind === "binary"}
      <div class="msg">Binary file ({sizeText(data.size)}): nothing to show as text.</div>
    {:else if data?.kind === "notutf8"}
      <div class="msg">This file isn't UTF-8 text, so it can't be shown or edited here.</div>
    {:else if data?.kind === "image"}
      <div class="img"><img alt={name} src="data:{data.mime};base64,{data.data}" /></div>
    {:else if showRendered}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="md" onclick={mdClick}>{@html html}</div>
    {/if}
    <div class="cm" class:hidden={!text || showRendered} bind:this={host}></div>
  </div>
  {#if error && data}<div class="msg err">{error}</div>{/if}
</Dialog>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 32px;
    margin-bottom: var(--sp-3);
  }
  .path {
    font-weight: var(--fw-semibold);
    white-space: nowrap;
  }
  .dim {
    color: var(--text-3);
    font-size: var(--fs-caption);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .grow {
    flex: 1;
  }
  .tag {
    font-size: 11px;
    color: var(--text-3);
    border: 1px solid var(--stroke-control);
    border-radius: 4px;
    padding: 0 5px;
    white-space: nowrap;
  }
  .dot {
    color: #d29922;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-4);
    margin-bottom: var(--sp-3);
    border-radius: var(--r-sm);
  }
  .bar.warn {
    background: color-mix(in srgb, #d29922 16%, transparent);
  }
  .body {
    height: min(70vh, 760px);
    border: 1px solid var(--stroke-control);
    border-radius: var(--r-sm);
    overflow: hidden;
    position: relative;
    display: flex;
    flex-direction: column;
  }
  .body.editing {
    border-color: var(--accent);
  }
  .cm {
    flex: 1;
    min-height: 0;
  }
  .cm.hidden {
    display: none;
  }
  .msg {
    padding: var(--sp-5);
    color: var(--text-3);
  }
  .msg.err {
    color: var(--text-1);
    background: var(--err-bg);
  }
  .img {
    flex: 1;
    overflow: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--sp-5);
    background: repeating-conic-gradient(color-mix(in srgb, var(--text-3) 12%, transparent) 0 25%, transparent 0 50%) 0 0 / 16px 16px;
  }
  .img img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }
  .md {
    flex: 1;
    overflow: auto;
    padding: var(--sp-5) var(--sp-7, 28px);
    line-height: 1.6;
    user-select: text;
  }
  .md :global(pre) {
    background: var(--fill-subtle-hover);
    padding: var(--sp-4);
    border-radius: var(--r-sm);
    overflow: auto;
  }
  .md :global(code) {
    font-family: var(--font-mono);
    font-size: 0.92em;
  }
  .md :global(:not(pre) > code) {
    background: var(--fill-subtle-hover);
    padding: 1px 4px;
    border-radius: 3px;
  }
  .md :global(table) {
    border-collapse: collapse;
  }
  .md :global(th),
  .md :global(td) {
    border: 1px solid var(--stroke-control);
    padding: 4px 8px;
  }
  .md :global(img) {
    max-width: 100%;
  }
  .md :global(a) {
    color: var(--accent);
  }
  .md :global(blockquote) {
    margin-left: 0;
    padding-left: var(--sp-4);
    border-left: 3px solid var(--stroke-control);
    color: var(--text-2);
  }
  .cm :global(.hl-k) { color: #8250df; }
  .cm :global(.hl-s) { color: #0a7d55; }
  .cm :global(.hl-c) { color: #6e7781; font-style: italic; }
  .cm :global(.hl-n) { color: #0550ae; }
  .cm :global(.hl-p) { color: #953800; }
  .cm :global(.hl-b) { font-weight: 600; }
  .cm :global(.hl-i) { font-style: italic; }
  .cm :global(.hl-x) { color: #d1242f; }
  :global([data-theme="dark"]) .cm :global(.hl-k) { color: #d2a8ff; }
  :global([data-theme="dark"]) .cm :global(.hl-s) { color: #7ee787; }
  :global([data-theme="dark"]) .cm :global(.hl-c) { color: #8b949e; }
  :global([data-theme="dark"]) .cm :global(.hl-n) { color: #79c0ff; }
  :global([data-theme="dark"]) .cm :global(.hl-p) { color: #ffa657; }
  :global([data-theme="dark"]) .cm :global(.hl-x) { color: #ff7b72; }
</style>
