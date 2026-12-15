<script lang="ts">
  // Focus Back / Forward: the Ctrl+Alt+Left / Right shortcuts and the mouse's
  // back/forward buttons. Plain Alt+Left/Right stay with the terminal (shells
  // use them for word motion and directory history).
  import { onMount } from "svelte";
  import IconButton from "./ui/IconButton.svelte";
  import { shortcut } from "./shortcuts";
  import type { FocusNav } from "./focusNav.svelte";

  let { nav }: { nav: FocusNav } = $props();

  onMount(() => {
    const offs = [shortcut("Ctrl+Alt+ArrowLeft", () => nav.back()), shortcut("Ctrl+Alt+ArrowRight", () => nav.forward())];
    // Mouse back (3) / forward (4) buttons; stop them before xterm or the webview's history.
    const mouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "mouseup") e.button === 3 ? nav.back() : nav.forward();
    };
    for (const t of ["mousedown", "mouseup", "auxclick"]) window.addEventListener(t, mouse as EventListener, true);
    return () => {
      offs.forEach((f) => f());
      for (const t of ["mousedown", "mouseup", "auxclick"]) window.removeEventListener(t, mouse as EventListener, true);
    };
  });
</script>

<div class="navtools">
  <!-- Back/Forward live in the "⋯" menu; these stay for keyboard and tests. -->
  <IconButton class="hid" icon="arrow-left" label="Back to where focus was (Ctrl+Alt+Left)" disabled={!nav.canBack} onclick={() => nav.back()} />
  <IconButton class="hid" icon="arrow-right" label="Forward (Ctrl+Alt+Right)" disabled={!nav.canForward} onclick={() => nav.forward()} />
</div>

<style>
  .navtools {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .navtools :global(.hid) {
    display: none;
  }
</style>
