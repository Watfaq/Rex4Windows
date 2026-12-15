<script lang="ts">
  // Centered empty/placeholder state with an icon, title, text, optional keyboard hints and actions.
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import type { IconName } from "./icons";

  type Props = {
    icon?: IconName;
    title: string;
    text?: string;
    hints?: { keys: string; label: string }[];
    busy?: boolean;
    children?: Snippet;
  };
  let { icon = "terminal", title, text, hints = [], busy = false, children }: Props = $props();
</script>

<div class="empty">
  <div class="badge" class:busy>
    {#if busy}<span class="spinner"></span>{:else}<Icon name={icon} size={28} />{/if}
  </div>
  <div class="title">{title}</div>
  {#if text}<div class="text">{text}</div>{/if}
  {#if children}<div class="actions">{@render children()}</div>{/if}
  {#if hints.length}
    <div class="hints">
      {#each hints as h (h.keys)}
        <div class="hint"><Kbd keys={h.keys} /><span>{h.label}</span></div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .empty {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-3);
    padding: var(--sp-8);
    text-align: center;
    animation: rex-pop-in var(--dur-slow) var(--ease-out);
  }
  .badge {
    width: 56px;
    height: 56px;
    border-radius: 16px;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-4);
    color: var(--accent);
    background: var(--accent-subtle);
  }
  .title {
    font-family: var(--font-display);
    font-size: var(--fs-subtitle);
    font-weight: var(--fw-semibold);
    color: var(--text-1);
  }
  .text {
    color: var(--text-2);
    max-width: 360px;
  }
  .actions {
    margin-top: var(--sp-4);
    display: flex;
    gap: var(--sp-4);
  }
  .hints {
    margin-top: var(--sp-7);
    display: grid;
    grid-template-columns: auto auto;
    gap: var(--sp-3) var(--sp-5);
    align-items: center;
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .hint {
    display: contents;
  }
  .hint :global(.kbd) {
    justify-self: end;
  }
  .hint span {
    justify-self: start;
  }
  .spinner {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 2.5px solid var(--accent);
    border-right-color: transparent;
    animation: rex-spin 0.8s steps(10) infinite;
  }
</style>
