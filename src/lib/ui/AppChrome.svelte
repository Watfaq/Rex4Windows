<script lang="ts">
  // App-wide pieces that sit outside the page layout: settings load, the
  // Settings dialog (Ctrl+,), and toasts. Mounted once by +layout.svelte.
  import { onMount } from "svelte";
  import { initSettings, openSettings } from "../settings.svelte";
  import { shortcut } from "../shortcuts";
  import Settings from "./Settings.svelte";
  import Toasts from "./Toasts.svelte";

  onMount(() => {
    initSettings();
    // The webview's own menu (Back, Refresh, Save as…) means nothing here; keep it
    // only where it helps: text fields (Cut/Copy/Paste/Select all) and selected text.
    const menu = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable]")) return;
      if (window.getSelection()?.toString()) return;
      e.preventDefault();
    };
    window.addEventListener("contextmenu", menu);
    const off = shortcut("Ctrl+,", openSettings);
    return () => {
      off();
      window.removeEventListener("contextmenu", menu);
    };
  });
</script>

<Settings />
<Toasts />
