<script lang="ts">
  // Renderless: sends the app theme to the terminals on screen, again whenever
  // the theme (setting or Windows light/dark) changes. Skipped while the
  // "use the server's colors" setting is on, since then the server's colors win.
  import { settings, theme } from "./settings.svelte";
  import { pushTheme } from "./themeSync";

  let { server, session, blocks }: { server: string; session: string; blocks: string[] } = $props();
  const sent = new Map<string, string>();

  $effect(() => {
    const scheme = theme.resolved;
    if (settings["terminal.serverColors"] || !theme.loaded) return;
    for (const b of blocks) {
      const key = `${server}|${session}|${b}`;
      if (sent.get(key) === scheme) continue;
      sent.set(key, scheme);
      pushTheme(server, session, b, scheme).catch((e) => {
        sent.delete(key);
        console.warn("set_theme", b, e);
      });
    }
  });
</script>
