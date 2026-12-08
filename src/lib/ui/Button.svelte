<script lang="ts">
  // Fluent button. variant: "standard" (default), "accent", "subtle", "danger".
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons";

  type Props = HTMLButtonAttributes & {
    variant?: "standard" | "accent" | "subtle" | "danger";
    size?: "md" | "sm";
    icon?: IconName;
    children?: Snippet;
  };
  let { variant = "standard", size = "md", icon, children, class: cls = "", type = "button", ...rest }: Props = $props();
</script>

<button class="btn {variant} {size} {cls}" {type} {...rest}>
  {#if icon}<Icon name={icon} size={size === "sm" ? 14 : 16} />{/if}
  {#if children}<span class="label">{@render children()}</span>{/if}
</button>

<style>
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-3);
    height: var(--control-h);
    padding: 0 var(--sp-5);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--stroke-control-strong);
    background: var(--fill-control);
    color: var(--text-1);
    white-space: nowrap;
    cursor: default;
    transition:
      background var(--dur-fast) var(--ease-std),
      color var(--dur-fast) var(--ease-std),
      transform var(--dur-fast) var(--ease-std);
  }
  .btn.sm {
    height: var(--control-h-sm);
    padding: 0 var(--sp-4);
    font-size: var(--fs-caption);
    gap: var(--sp-2);
  }
  .btn:hover {
    background: var(--fill-control-hover);
  }
  .btn:active {
    background: var(--fill-control-pressed);
    color: var(--text-2);
  }
  .btn:disabled {
    color: var(--text-disabled);
    background: var(--fill-control-pressed);
    pointer-events: none;
  }
  .accent {
    background: var(--accent);
    color: var(--on-accent);
    border-color: transparent;
    border-bottom-color: rgba(0, 0, 0, 0.2);
  }
  .accent:hover {
    background: var(--accent-hover);
  }
  .accent:active {
    background: var(--accent-pressed);
    color: var(--on-accent);
  }
  .subtle {
    background: transparent;
    border-color: transparent;
  }
  .subtle:hover {
    background: var(--fill-subtle-hover);
  }
  .subtle:active {
    background: var(--fill-subtle-pressed);
  }
  .danger:hover {
    background: color-mix(in srgb, var(--err) 18%, transparent);
    color: var(--err);
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
