<script lang="ts" module>
  import type { IconName } from "./icons";
  export type MenuItem =
    | { label: string; icon?: IconName; keys?: string; disabled?: boolean; danger?: boolean; checked?: boolean; run: () => void }
    | { header: string }
    | "sep";
</script>

<script lang="ts">
  // A Fluent flyout menu anchored to its parent (which should be position: relative).
  // Closes on pick, Escape or a click outside.
  import Icon from "./Icon.svelte";
  import { popover } from "./popover.svelte";

  type Props = { items: MenuItem[]; open: boolean; onclose: () => void; align?: "left" | "right"; label?: string };
  let { items, open, onclose, align = "right", label = "Menu" }: Props = $props();
  let el = $state<HTMLDivElement>();
  // Only one popover open at a time; also closes on Escape, window blur and tab switch.
  popover(() => open, () => onclose(), () => el?.parentElement);

  $effect(() => {
    if (open) el?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  });

  function key(e: KeyboardEvent) {
    const btns = [...(el?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onclose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = btns.length;
      btns[(i + (e.key === "ArrowDown" ? 1 : n - 1) + n) % n]?.focus();
    }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="backdrop" onclick={onclose} oncontextmenu={(e) => (e.preventDefault(), onclose())}></div>
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="menu {align}" role="menu" aria-label={label} bind:this={el} onkeydown={key}>
    {#each items as it, i (i)}
      {#if it === "sep"}
        <div class="sep" role="separator"></div>
      {:else if "header" in it}
        <div class="head">{it.header}</div>
      {:else}
        <button
          role="menuitem"
          class:danger={it.danger}
          disabled={it.disabled}
          onclick={() => {
            onclose();
            it.run();
          }}
        >
          <span class="ic">{#if it.icon}<Icon name={it.icon} size={16} />{:else if it.checked}<Icon name="check" size={16} />{/if}</span>
          <span class="lbl">{it.label}</span>
          {#if it.keys}<span class="keys">{it.keys}</span>{/if}
        </button>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 999;
  }
  .menu {
    position: absolute;
    top: calc(100% + 4px);
    z-index: 1000;
    display: flex;
    flex-direction: column;
    min-width: 240px;
    padding: var(--sp-2);
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .menu.right {
    right: 0;
  }
  .menu.left {
    left: 0;
  }
  button {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    height: 30px;
    padding: 0 var(--sp-4) 0 var(--sp-3);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    white-space: nowrap;
    cursor: default;
    outline: none;
  }
  button:hover:not(:disabled),
  button:focus-visible {
    background: var(--fill-subtle-hover);
  }
  button:disabled {
    color: var(--text-disabled);
  }
  .ic {
    display: inline-flex;
    width: 16px;
    color: var(--text-2);
  }
  button:disabled .ic {
    color: var(--text-disabled);
  }
  .lbl {
    flex: 1;
  }
  .keys {
    margin-left: var(--sp-6);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .danger:not(:disabled),
  .danger:not(:disabled) .ic {
    color: var(--err);
  }
  .sep {
    height: 1px;
    margin: var(--sp-2) calc(-1 * var(--sp-2));
    background: var(--stroke-divider);
  }
  .head {
    padding: var(--sp-2) var(--sp-4) var(--sp-1);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
</style>
