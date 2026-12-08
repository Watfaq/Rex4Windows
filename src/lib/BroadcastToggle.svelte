<script lang="ts">
  // A button in the tab's title bar that adds the focused pane to the broadcast
  // group or takes it out (part "button"), and a frame around a pane while it is
  // in the group (part "frame", inside each pane).
  import Icon from "./ui/Icon.svelte";
  import { broadcast, inBroadcast, toggleBroadcast } from "./broadcast.svelte";

  let {
    server,
    session,
    block,
    part = "both",
  }: { server: string; session: string; block: string; part?: "button" | "frame" | "both" } = $props();
  const on = $derived(inBroadcast(server, session, block));
  const others = $derived(on ? broadcast.blocks.length - 1 : 0);
</script>

{#if part !== "frame"}
<button
  class="bc-toggle"
  class:on
  title={on
    ? `Broadcasting: what you type here also goes to ${others} other pane${others === 1 ? "" : "s"}. Click to take this pane out.`
    : "Broadcast input: add this pane to the group whose typing is sent to every pane in it"}
  aria-label={on ? "Stop broadcasting to this pane" : "Broadcast input to this pane"}
  aria-pressed={on}
  onpointerdown={(e) => e.stopPropagation()}
  onmousedown={(e) => {
    // Keep keyboard focus in the terminal.
    e.preventDefault();
    e.stopPropagation();
  }}
  onclick={() => toggleBroadcast(server, session, block)}
>
  <Icon name="broadcast" size={12} />{#if on}<span>Broadcast</span>{/if}
</button>
{/if}
{#if on && part !== "button"}<div class="bc-frame" aria-hidden="true"></div>{/if}

<style>
  .bc-toggle {
    flex: none;
    height: 18px;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 5px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-3);
    font-size: 11px;
    cursor: default;
    opacity: 0.6;
  }
  .bc-toggle:hover {
    opacity: 1;
    background: var(--fill-subtle-hover);
    color: var(--text-1);
  }
  .bc-toggle.on {
    opacity: 1;
    color: var(--bg-solid);
    background: var(--warn);
    font-weight: var(--fw-semibold);
  }
  .bc-frame {
    position: absolute;
    inset: 0;
    z-index: 5;
    border: 2px dashed var(--warn);
    pointer-events: none;
    animation: rex-fade-in var(--dur-normal) var(--ease-std);
  }
</style>
