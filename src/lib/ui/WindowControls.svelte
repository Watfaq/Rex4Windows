<script lang="ts">
  // Minimize / maximize / close for the custom title bar (the window has no
  // native frame, so the tab strip can sit in the title bar like Windows Terminal).
  import { onMount } from "svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";

  const win = getCurrentWindow();
  let maximized = $state(false);

  onMount(() => {
    win.isMaximized().then((m) => (maximized = m)).catch(() => {});
    const un = win.onResized(() => win.isMaximized().then((m) => (maximized = m)).catch(() => {}));
    return () => {
      un.then((f) => f());
    };
  });
</script>

<div class="caption" role="group" aria-label="Window">
  <button class="cb" aria-label="Minimize" title="Minimize" onclick={() => win.minimize()}>&#xE921;</button>
  <button class="cb" aria-label={maximized ? "Restore" : "Maximize"} title={maximized ? "Restore" : "Maximize"} onclick={() => win.toggleMaximize()}
    >{@html maximized ? "&#xE923;" : "&#xE922;"}</button
  >
  <button class="cb close" aria-label="Close" title="Close" onclick={() => win.close()}>&#xE8BB;</button>
</div>

<style>
  /* Always reachable: above side panels, dialogs and their smoke (z-index 5000). */
  .caption {
    display: flex;
    align-self: stretch;
    flex: none;
    position: relative;
    z-index: 6000;
  }
  .cb {
    width: 46px;
    height: 100%;
    border: none;
    padding: 0;
    background: transparent;
    color: var(--text-1);
    font-family: "Segoe Fluent Icons", "Segoe MDL2 Assets";
    font-size: 10px;
    cursor: default;
    transition: background var(--dur-fast) var(--ease-std);
  }
  .cb:hover {
    background: var(--fill-subtle-hover);
  }
  .cb:active {
    background: var(--fill-subtle-pressed);
  }
  .cb.close:hover {
    background: #c42b1c;
    color: #fff;
  }
  .cb.close:active {
    background: #c42b1ce6;
    color: #fff;
  }
</style>
