<script lang="ts">
  // A program-status indicator: working, waiting for input, finished, failed.
  import { STATE_TEXT, type ProgState } from "./status.svelte";

  let { state, detail = "" }: { state: ProgState | undefined; detail?: string } = $props();
  const glyph: Record<ProgState, string> = { working: "", waiting: "!", finished: "✓", failed: "✖", idle: "" };
</script>

{#if state && state !== "idle"}
  <span
    class="st {state}"
    data-status={state}
    title={STATE_TEXT[state] + (detail ? ` — ${detail}` : "")}
    aria-label={STATE_TEXT[state]}>{glyph[state]}</span
  >
{/if}

<style>
.st {
    position: relative;
    display: inline-block;
    flex: none;
    width: 8px;
    height: 8px;
    margin: 0 1px;
    border-radius: 50%;
    box-sizing: border-box;
    /* The glyph text stays in the DOM (title/aria carry the meaning) but is not drawn. */
    font-size: 0;
    line-height: 0;
    color: transparent;
    overflow: hidden;
    vertical-align: middle;
  }
  .working {
    width: 10px;
    height: 10px;
    margin: 0;
    border: 1.5px solid color-mix(in srgb, var(--accent) 25%, transparent);
    border-top-color: var(--accent);
    animation: rex-spin 0.8s linear infinite;
  }
  .waiting {
    background: var(--dot-warn);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--dot-warn) 22%, transparent);
    animation: rex-pulse 1.6s var(--ease-std) infinite;
  }
  .finished {
    width: 6px;
    height: 6px;
    margin: 0 2px;
    background: var(--dot-ok);
    opacity: 0.75;
  }
  .failed {
    background: var(--dot-err);
  }
</style>
