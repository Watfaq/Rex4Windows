<script lang="ts">
  // Keyboard shortcut: <Kbd keys="Ctrl+," /> renders each key as a keycap.
  let { keys }: { keys: string } = $props();
  const parts = $derived(keys.split(/\+(?!$)/));
</script>

<span class="kbd">
  {#each parts as k, i (i)}<kbd>{k}</kbd>{/each}
</span>

<style>
  .kbd {
    display: inline-flex;
    gap: 3px;
    vertical-align: middle;
  }
  kbd {
    font-family: var(--font-ui);
    font-size: 11px;
    line-height: 16px;
    min-width: 12px;
    text-align: center;
    padding: 1px 6px;
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    border-bottom-width: 2px;
    border-bottom-color: var(--stroke-control-strong);
    background: var(--fill-control);
    color: var(--text-2);
  }
</style>
