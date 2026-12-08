<script lang="ts" generics="T extends string">
  // A row of mutually exclusive options (theme picker, cursor style...).
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons";

  type Props = {
    value: T;
    options: { value: T; label: string; icon?: IconName }[];
    label: string;
    onchange?: (v: T) => void;
  };
  let { value = $bindable(), options, label, onchange }: Props = $props();
</script>

<div class="seg" role="radiogroup" aria-label={label}>
  {#each options as o (o.value)}
    <button
      type="button"
      role="radio"
      aria-checked={value === o.value}
      class:on={value === o.value}
      onclick={() => {
        value = o.value;
        onchange?.(o.value);
      }}
    >
      {#if o.icon}<Icon name={o.icon} size={14} />{/if}{o.label}
    </button>
  {/each}
</div>

<style>
  .seg {
    display: inline-flex;
    padding: 2px;
    gap: 2px;
    border-radius: var(--r-md);
    background: var(--fill-subtle-hover);
    border: 1px solid var(--stroke-control);
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-3);
    height: 26px;
    padding: 0 var(--sp-5);
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    cursor: default;
    transition:
      background var(--dur-fast) var(--ease-std),
      color var(--dur-fast) var(--ease-std);
  }
  button:hover {
    color: var(--text-1);
  }
  button.on {
    background: var(--bg-dialog);
    color: var(--text-1);
    border-color: var(--stroke-control);
    box-shadow: var(--shadow-card);
  }
  button.on :global(svg) {
    color: var(--accent);
  }
</style>
