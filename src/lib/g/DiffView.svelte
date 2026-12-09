<script lang="ts" module>
  /** Inline or side by side, kept while the app runs. */
  export const diffPrefs = $state<{ mode: "inline" | "split" }>({ mode: "inline" });
</script>

<script lang="ts">
  // One changed file's diff against the last commit (git.rs), in a large
  // dialog: inline or side by side, with line numbers and light syntax
  // highlighting; ←/→ (or the arrows) step through the changed files.
  import { untrack } from "svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Button from "$lib/ui/Button.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import Segmented from "$lib/ui/Segmented.svelte";
  import DiffTable from "./DiffTable.svelte";
  import { gitDiff, parseDiff, stats, langOf, mark, markTitle, type GitEntry, type FileDiff } from "./git";

  type Props = {
    open: boolean;
    server: string;
    root: string;
    entries: GitEntry[];
    index: number;
    /** Edit the file shown (a path relative to the root). */
    onedit?: (path: string) => void;
  };
  let { open = $bindable(), server, root, entries, index = $bindable(), onedit }: Props = $props();

  let diff = $state<FileDiff | null>(null);
  let raw = $state("");
  let truncated = $state(false);
  let error = $state("");
  let loading = $state(false);
  let seq = 0;

  const entry = $derived(entries[index]);
  const lang = $derived(entry ? langOf(entry.path) : null);
  const st = $derived(diff ? stats(diff) : null);

  let loadedKey = "";
  async function load(e: GitEntry | undefined, key = "") {
    const my = ++seq;
    // Another file: clear it now. The same one again (the list refreshed): keep it shown until the new text is in.
    if (key !== loadedKey) {
      diff = null;
      raw = "";
      truncated = false;
    }
    loadedKey = key;
    error = "";
    if (!e) return;
    loading = true;
    try {
      const r = await gitDiff(server, root, e.path, e.xy === "??");
      if (my !== seq) return;
      raw = r.text;
      truncated = r.truncated;
      diff = parseDiff(r.text)[0] ?? null;
    } catch (err) {
      if (my === seq) error = `${err}`;
    } finally {
      if (my === seq) loading = false;
    }
  }

  // Reload whenever the file (or the dialog) changes; only those are tracked, not what load reads or writes.
  $effect(() => {
    const e = entry;
    const key = e ? `${e.path}|${e.xy}` : "";
    if (open) untrack(() => load(e, key));
  });

  const step = (d: number) => {
    if (!entries.length) return;
    index = (index + d + entries.length) % entries.length;
  };

  function onkey(e: KeyboardEvent) {
    if (!open || (e.target as HTMLElement)?.closest?.("input, textarea, select")) return;
    if (e.key === "ArrowRight" || e.key === "j") (step(1), e.preventDefault());
    else if (e.key === "ArrowLeft" || e.key === "k") (step(-1), e.preventDefault());
  }

  /** What the test sees. */
  export function snapshot() {
    return { path: entry?.path, loading, error, binary: diff?.binary ?? false, hunks: diff?.hunks.length ?? 0, stats: st, mode: diffPrefs.mode, raw };
  }
</script>

<svelte:window onkeydown={onkey} />

<Dialog bind:open title="Changes" width={1200}>
  <div class="head">
    {#if entry}
      <span class="mk mk-{mark(entry) === '?' ? 'q' : mark(entry)}" title={markTitle[mark(entry)]}>{mark(entry)}</span>
      <span class="path" title={entry.path}>{entry.orig ? `${entry.orig} → ` : ""}{entry.path}</span>
      {#if st}<span class="st"><span class="a">+{st.add}</span> <span class="d">−{st.del}</span></span>{/if}
    {/if}
    <span class="grow"></span>
    <span class="count">{entries.length ? `${index + 1} / ${entries.length}` : ""}</span>
    <IconButton icon="arrow-left" size="sm" label="Previous changed file (←)" disabled={entries.length < 2} onclick={() => step(-1)} />
    <IconButton icon="arrow-right" size="sm" label="Next changed file (→)" disabled={entries.length < 2} onclick={() => step(1)} />
    {#if onedit && entry && !entry.xy.includes("D")}
      <Button size="sm" icon="edit" onclick={() => onedit(entry.path)}>Edit</Button>
    {/if}
    <Segmented
      bind:value={diffPrefs.mode}
      label="Diff layout"
      options={[
        { value: "inline", label: "Inline" },
        { value: "split", label: "Side by side" },
      ]}
    />
  </div>
  <div class="body" data-diff-mode={diffPrefs.mode}>
    {#if loading}
      <div class="msg">Loading…</div>
    {:else if error}
      <div class="msg err">{error}</div>
    {:else if diff?.binary}
      <div class="msg">Binary file: no text to compare.</div>
    {:else if !diff || !diff.hunks.length}
      <div class="msg">{entry?.xy.includes("D") ? "Deleted (empty file)." : diff?.meta.find((m) => /mode/.test(m)) ?? "No text changes (only staged in a way git diff HEAD doesn't show, or the mode changed)."}</div>
    {:else}
      <DiffTable {diff} {lang} mode={diffPrefs.mode} />
    {/if}
    {#if truncated}<div class="msg">The diff is too long to show whole; the rest is cut.</div>{/if}
  </div>
</Dialog>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-4);
    min-width: 0;
  }
  .path {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
  .grow {
    flex: 1;
  }
  .count,
  .st {
    color: var(--text-3);
    font-size: var(--fs-caption);
    white-space: nowrap;
  }
  .st .a {
    color: var(--diff-add-fg, #2ea043);
  }
  .st .d {
    color: var(--diff-del-fg, #d1242f);
  }
  .body {
    height: min(68vh, 760px);
    overflow: auto;
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-md);
    background: var(--bg-card);
  }
  .msg {
    padding: var(--sp-4) var(--sp-5);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .msg.err {
    color: var(--text-1);
    background: var(--err-bg);
  }
  .mk {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    width: 16px;
    text-align: center;
    border-radius: 3px;
  }
  .mk-M { color: #d29922; }
  .mk-A, .mk-q { color: #2ea043; }
  .mk-D { color: #d1242f; }
  .mk-R { color: #8250df; }
  .mk-U { color: #d1242f; }
</style>
