<script lang="ts">
  // The right panel's Changes: the uncommitted changes of the tab's panes, one group per
  // git repository or worktree they work in (an agent's pane: where its conversation
  // last worked, which can be a worktree; else the pane's folder), with its branch. A
  // click on a file shows its diff. Read-only git (git.rs), looked at again every 20 s
  // while shown.
  import { onDestroy } from "svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Segmented from "$lib/ui/Segmented.svelte";
  import DiffTable from "$lib/g/DiffTable.svelte";
  import { diffPrefs } from "$lib/g/DiffView.svelte";
  import { gitStatus, gitDiff, parseDiff, langOf, mark, markTitle, type GitEntry, type FileDiff } from "$lib/g/git";
  import { prs } from "./pr.svelte";

  type Props = {
    server: string;
    session: string;
    /** The tab's panes, focused first. */
    blocks: string[];
    blockLabel: (block: string) => string;
  };
  let { server, session, blocks, blockLabel }: Props = $props();

  type Tree = { root: string; branch?: string | null; entries: GitEntry[]; truncated: boolean; panes: string[] };
  type State = { trees: Tree[]; none: { block: string; dir: string | null; why: string }[]; at: number };

  /** Where each pane works (worked out as the PRs are: pr.svelte.ts). */
  const dirs = $derived(blocks.map((b) => ({ block: b, dir: prs.workDir(server, session, b) })));
  const dirKey = $derived(dirs.map((d) => `${d.block}=${d.dir}`).join("|"));
  let st = $state<State>({ trees: [], none: [], at: 0 });
  let loading = $state(false);

  async function load() {
    loading = true;
    const trees: Tree[] = [];
    const none: State["none"] = [];
    const seen = new Map<string, Tree>();
    for (const { block, dir } of dirs) {
      if (!dir) {
        none.push({ block, dir, why: "its folder isn't known yet" });
        continue;
      }
      try {
        const r = await gitStatus(server, dir);
        if (!r.repo) {
          none.push({ block, dir, why: "not in a git repository" });
          continue;
        }
        const have = seen.get(r.root);
        if (have) have.panes.push(block);
        else {
          const t: Tree = { root: r.root, branch: r.branch, entries: r.entries, truncated: r.truncated, panes: [block] };
          seen.set(r.root, t);
          trees.push(t);
        }
      } catch (e) {
        none.push({ block, dir, why: `${e}` });
      }
    }
    st = { trees, none, at: Date.now() };
    loading = false;
  }

  $effect(() => {
    void dirKey;
    void server;
    load();
  });
  const timer = setInterval(() => !document.hidden && load(), 20_000);
  onDestroy(() => clearInterval(timer));

  export const total = () => st.trees.reduce((n, t) => n + t.entries.length, 0);

  // One file's diff in a large window; ← → go through the tree's files.
  let open = $state(false);
  let at = $state<{ tree: Tree; i: number } | null>(null);
  let diff = $state<FileDiff | null>(null);
  let cut = $state(false);
  let err = $state("");
  const entry = $derived(at ? at.tree.entries[at.i] : null);
  async function show(tree: Tree, i: number) {
    at = { tree, i };
    open = true;
    diff = null;
    err = "";
    const e = tree.entries[i];
    try {
      const r = await gitDiff(server, tree.root, e.path, e.xy === "??");
      diff = parseDiff(r.text ?? "")[0] ?? null;
      cut = r.truncated;
      if (!diff) err = "No textual changes.";
    } catch (x) {
      err = `${x}`;
    }
  }
  const step = (by: number) => at && at.tree.entries.length > 1 && show(at.tree, (at.i + by + at.tree.entries.length) % at.tree.entries.length);
  const short = (p: string) => p.replace(/\\/g, "/").split("/").filter(Boolean).slice(-2).join("/");
</script>

<p class="hint">Uncommitted changes where this tab's panes work, one group per repository or worktree. A Claude Code or Codex pane counts where its conversation works.</p>
{#if !st.at && loading}<p class="msg">Looking…</p>{/if}
{#each st.trees as t (t.root)}
  <section class="tree" data-changes-root={t.root}>
    <header>
      <b title={t.root}>{short(t.root)}</b>
      {#if t.branch}<span class="br" data-changes-branch={t.branch}>{t.branch}</span>{/if}
      <span class="grow"></span>
      <span class="n">{t.entries.length ? `${t.entries.length} changed` : "clean"}</span>
    </header>
    <div class="panes">{t.panes.map(blockLabel).join(", ")}</div>
    <ul>
      {#each t.entries as e, i (e.path)}
        <li>
          <button class="file" data-changes-file={e.path} title={markTitle[mark(e)]} onclick={() => show(t, i)}>
            <span class="m m-{mark(e) === '?' ? 'q' : mark(e)}">{mark(e)}</span><span class="p">{e.path}</span>
          </button>
        </li>
      {/each}
    </ul>
    {#if t.truncated}<p class="msg">More changes than shown.</p>{/if}
  </section>
{/each}
{#each st.none as n (n.block)}
  <p class="msg" data-changes-none>{blockLabel(n.block)}: {n.why}</p>
{/each}

<Dialog bind:open title={entry ? `${short(at!.tree.root)} · ${entry.path}` : "Diff"} width={1280}>
  <div class="fbar">
    <span class="count">{at ? `${at.i + 1} / ${at.tree.entries.length}` : ""}</span>
    <Button size="sm" icon="arrow-left" disabled={(at?.tree.entries.length ?? 0) < 2} onclick={() => step(-1)}>Previous</Button>
    <Button size="sm" icon="arrow-right" disabled={(at?.tree.entries.length ?? 0) < 2} onclick={() => step(1)}>Next</Button>
    <span class="grow"></span>
    <Segmented
      bind:value={diffPrefs.mode}
      label="Diff layout"
      options={[
        { value: "inline", label: "Inline" },
        { value: "split", label: "Side by side" },
      ]}
    />
  </div>
  <div class="fbody" data-changes-diff={entry?.path ?? ""}>
    {#if err}<div class="msg">{err}</div>
    {:else if diff?.binary}<div class="msg">Binary file.</div>
    {:else if diff}<DiffTable {diff} lang={langOf(diff.newPath || diff.oldPath)} mode={diffPrefs.mode} />
    {:else}<div class="msg">Loading…</div>{/if}
    {#if cut}<div class="msg">The diff is too long to show whole; the rest is cut.</div>{/if}
  </div>
</Dialog>

<svelte:window onkeydown={(e) => open && (e.key === "ArrowLeft" ? step(-1) : e.key === "ArrowRight" ? step(1) : null)} />

<style>
  .hint,
  .msg,
  .panes {
    color: var(--text-3);
    font-size: 12px;
    margin: 0 0 var(--sp-3);
  }
  .tree {
    margin-bottom: var(--sp-5);
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-width: 0;
  }
  header b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .br {
    padding: 0 6px;
    border-radius: 8px;
    background: var(--fill-subtle-hover);
    font-size: 11px;
    white-space: nowrap;
  }
  .grow {
    flex: 1;
  }
  .n {
    color: var(--text-3);
    font-size: 11px;
    white-space: nowrap;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .file {
    display: flex;
    gap: var(--sp-3);
    width: 100%;
    padding: 2px var(--sp-2);
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    font-size: 12px;
  }
  .file:hover {
    background: var(--fill-subtle-hover);
  }
  .p {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
  }
  .m {
    width: 12px;
    font-family: var(--font-mono, monospace);
    font-weight: 600;
  }
  .m-A,
  .m-q {
    color: #3fb950;
  }
  .m-D {
    color: #f85149;
  }
  .m-M,
  .m-R {
    color: #d29922;
  }
  .m-U {
    color: #db61a2;
  }
  .fbar {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-3);
  }
  .count {
    color: var(--text-3);
    font-size: 12px;
  }
  .fbody {
    max-height: 70vh;
    overflow: auto;
  }
</style>
