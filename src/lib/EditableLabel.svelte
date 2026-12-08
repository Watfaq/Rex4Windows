<script lang="ts">
  // Text that turns into an input on double-click (Enter saves, Esc cancels).
  import { tick } from "svelte";

  type Props = {
    value: string;
    onsave: (label: string) => void;
    /** Called whenever editing ends, saved or not. */
    ondone?: () => void;
    title?: string;
    editing?: boolean;
  };
  let { value, onsave, ondone, title = "Double-click to rename", editing = $bindable(false) }: Props = $props();
  let draft = $state("");
  let input = $state<HTMLInputElement>();

  export async function edit() {
    draft = value;
    editing = true;
    await tick();
    input?.focus();
    input?.select();
  }

  function done(save: boolean) {
    if (!editing) return;
    editing = false;
    const label = draft.trim();
    draft = "";
    if (save && label !== value.trim()) onsave(label);
    ondone?.();
  }

  $effect(() => {
    if (editing && !draft) {
      draft = value;
      tick().then(() => {
        input?.focus();
        input?.select();
      });
    }
  });
</script>

{#if editing}
  <input
    class="edit"
    bind:this={input}
    bind:value={draft}
    maxlength="128"
    onkeydown={(e) => {
      e.stopPropagation();
      if (e.key === "Enter") done(true);
      else if (e.key === "Escape") done(false);
    }}
    onblur={() => done(true)}
    onclick={(e) => e.stopPropagation()}
    onmousedown={(e) => e.stopPropagation()}
  />
{:else}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <span class="label" {title} ondblclick={(e) => (e.stopPropagation(), edit())}>{value}</span>
{/if}

<style>
.label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .edit {
    font: inherit;
    color: var(--text-1);
    background: var(--fill-input-focus);
    border: 1px solid var(--stroke-control);
    border-bottom: 1px solid var(--accent);
    border-radius: var(--r-sm);
    padding: 0 var(--sp-2);
    min-width: 60px;
    width: 100%;
    box-sizing: border-box;
    outline: none;
  }
</style>
