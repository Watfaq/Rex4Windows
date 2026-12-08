<script lang="ts">
  // Square, borderless icon button with a tooltip (title). `label` is required for accessibility.
  import type { HTMLButtonAttributes } from "svelte/elements";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons";

  type Props = HTMLButtonAttributes & {
    icon: IconName;
    label: string;
    size?: "md" | "sm";
    active?: boolean;
    danger?: boolean;
  };
  let { icon, label, size = "md", active = false, danger = false, class: cls = "", type = "button", ...rest }: Props =
    $props();
</script>

<button class="ibtn {size} {cls}" class:active class:danger {type} title={label} aria-label={label} {...rest}>
  <Icon name={icon} size={size === "sm" ? 14 : 16} />
</button>

<style>
  .ibtn {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 32px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    cursor: default;
    transition:
      background var(--dur-fast) var(--ease-std),
      color var(--dur-fast) var(--ease-std);
  }
  .ibtn.sm {
    width: 24px;
    height: 24px;
  }
  .ibtn:hover {
    background: var(--fill-subtle-hover);
    color: var(--text-1);
  }
  .ibtn:active {
    background: var(--fill-subtle-pressed);
    color: var(--text-2);
  }
  .ibtn:active :global(svg) {
    transform: scale(0.9);
  }
  .ibtn :global(svg) {
    transition: transform var(--dur-fast) var(--ease-std);
  }
  .ibtn.active {
    background: var(--fill-selected);
    color: var(--accent);
  }
  .ibtn.danger:hover {
    background: color-mix(in srgb, var(--err) 18%, transparent);
    color: var(--err);
  }
  .ibtn:disabled {
    color: var(--text-disabled);
    pointer-events: none;
  }
</style>
