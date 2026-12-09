<script lang="ts">
  // New session in a worktree of its own: a name (folder .claude/worktrees/<name>), its new
  // branch and what it starts from (origin's default branch, fetched first, or the current
  // HEAD). The main checkout's changes stay where they are. Made by worktree.rs.
  import { tick } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Segmented from "$lib/ui/Segmented.svelte";
  import Icon from "$lib/ui/Icon.svelte";

  export type WtInfo = { repo: boolean; root?: string; branch?: string; origin?: string | null; name?: string };
  export type WtMade = { path: string; branch: string; base: string; note?: string | null; name: string };
  type Props = {
    open: boolean;
    /** Made: open a session there. */
    onmade: (w: WtMade) => Promise<unknown>;
    /** "In the main checkout instead". */
    onmain: () => unknown;
  };
  let { open = $bindable(), onmade, onmain }: Props = $props();

  let server = $state("");
  let path = $state("");
  let project = $state("");
  let info = $state<WtInfo | null>(null);
  let name = $state("");
  let branch = $state("");
  let branchEdited = $state(false);
  let base = $state<"origin" | "head">("origin");
  let busy = $state(false);
  let error = $state("");
  let input = $state<HTMLInputElement>();

  export async function show(srv: string, dir: string, projectName: string, i: WtInfo) {
    server = srv;
    path = dir;
    project = projectName;
    info = i;
    name = i.name ?? "task-1";
    branch = name;
    branchEdited = false;
    base = i.origin ? "origin" : "head";
    error = "";
    busy = false;
    open = true;
    await tick();
    input?.select();
  }

  async function create() {
    if (busy) return;
    busy = true;
    error = "";
    try {
      const r = await invoke<Omit<WtMade, "name">>("rex_worktree_add", { server, path, name: name.trim(), branch: branch.trim(), base });
      open = false;
      await onmade({ ...r, name: name.trim() });
    } catch (e) {
      error = `${e}`;
    } finally {
      busy = false;
    }
  }
  const key = (e: KeyboardEvent) => e.key === "Enter" && (e.preventDefault(), create());
</script>

<Dialog bind:open title="New session in a worktree" width={480}>
  <div class="wt" data-wt-dialog>
    <p class="lead">
      <Icon name="branch" size={14} />
      <span>A folder of its own in <b>{project}</b> on a new branch, so it can switch branches while the main checkout{info?.branch ? ` (${info.branch})` : ""} keeps its changes.</span>
    </p>
    <label>
      <span>Name</span>
      <input
        bind:this={input}
        class="text"
        data-wt-name
        spellcheck="false"
        bind:value={name}
        oninput={() => !branchEdited && (branch = name)}
        onkeydown={key}
      />
    </label>
    <div class="where">.claude/worktrees/{name || "…"}</div>
    <label>
      <span>Branch</span>
      <input class="text" data-wt-branch spellcheck="false" bind:value={branch} oninput={() => (branchEdited = true)} onkeydown={key} />
    </label>
    <div class="base">
      <span>Start from</span>
      <Segmented
        bind:value={base}
        label="Start from"
        options={[
          ...(info?.origin ? [{ value: "origin" as const, label: `${info.origin} (fetch first)` }] : []),
          { value: "head" as const, label: info?.branch ? `Current ${info.branch}` : "Current HEAD" },
        ]}
      />
    </div>
    {#if error}<p class="err" data-wt-error>{error}</p>{/if}
  </div>
  {#snippet footer()}
    <button class="lnk" data-wt-main onclick={() => ((open = false), onmain())}>In the main checkout instead</button>
    <span class="grow"></span>
    <Button onclick={() => (open = false)}>Cancel</Button>
    <Button variant="accent" data-wt-create disabled={busy || !name.trim() || !branch.trim()} onclick={create}>{busy ? (base === "origin" ? "Fetching…" : "Creating…") : "Create"}</Button>
  {/snippet}
</Dialog>

<style>
  .wt {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .lead {
    display: flex;
    gap: var(--sp-2);
    align-items: flex-start;
    margin: 0 0 var(--sp-2);
    color: var(--text-2);
    font-size: 12px;
    line-height: 1.5;
  }
  .lead :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  label,
  .base {
    display: grid;
    grid-template-columns: 76px 1fr;
    align-items: center;
    gap: var(--sp-3);
    font-size: 13px;
  }
  label > span,
  .base > span {
    color: var(--text-2);
  }
  .text {
    height: 30px;
    padding: 0 10px;
    border: 1px solid var(--stroke-control, var(--stroke-1));
    border-radius: 4px;
    background: var(--fill-control, transparent);
    color: var(--text-1);
    font: inherit;
    font-family: var(--font-mono);
    font-size: 12.5px;
  }
  .where {
    margin: -2px 0 var(--sp-1) calc(76px + var(--sp-3));
    color: var(--text-3);
    font-family: var(--font-mono);
    font-size: 11px;
  }
  .base {
    margin-top: var(--sp-1);
  }
  .err {
    margin: var(--sp-2) 0 0;
    color: var(--c-closed, #e5534b);
    font-size: 12px;
  }
  .lnk {
    border: 0;
    background: none;
    color: var(--accent-text, var(--accent));
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    padding: 0;
  }
  .grow {
    flex: 1;
  }
</style>
