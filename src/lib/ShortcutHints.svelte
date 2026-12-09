<script lang="ts">
  // Hold Ctrl, Alt or Ctrl+Shift (any modifiers) for a moment and the keys
  // that go with them show, grouped: the app's own (as rebound in Settings)
  // and the server's key bindings (client.keymap, through the palette's list).
  // It only watches keys: it never takes focus or stops a key, and any other
  // key, letting go, a click or leaving the window hides it at once.
  import { settings } from "./settings.svelte";
  import type { PaletteItem } from "./CommandPalette.svelte";

  type Props = {
    /** The palette's items (client actions with their keys, server bindings); loads the keymap if needed. */
    items: () => Promise<PaletteItem[]>;
  };
  let { items }: Props = $props();

  type Entry = { keys: string; title: string; group: string };
  let shown = $state<{ mods: string[]; groups: { name: string; entries: Entry[] }[] } | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** A key other than a modifier went down while modifiers were held: no hints until all are up. */
  let used = false;

  const MODS: Record<string, string> = { Control: "Ctrl", Shift: "Shift", Alt: "Alt" };
  const ORDER = ["Ctrl", "Alt", "Shift", "Win"];

  /** The app's own keys that aren't palette actions. */
  const fixed = (): Entry[] => [
    { keys: "Ctrl+Shift+P", title: "Command palette", group: "General" },
    { keys: "Ctrl+,", title: "Settings", group: "General" },
    ...(settings["tabs.ctrlTab"] === "recent" ? [{ keys: "Ctrl+Tab", title: "Recent places", group: "Navigate" }] : []),
    { keys: "Ctrl+PageDown", title: "Next tab", group: "Tabs" },
    { keys: "Ctrl+PageUp", title: "Previous tab", group: "Tabs" },
    { keys: "Ctrl+1", title: "Tab 1 … 8", group: "Tabs" },
    { keys: "Ctrl+9", title: "Last tab", group: "Tabs" },
    { keys: "Ctrl+Alt+←", title: "Back", group: "Navigate" },
    { keys: "Ctrl+Alt+→", title: "Forward", group: "Navigate" },
    { keys: "Ctrl+Shift+F", title: "Find in pane", group: "Pane" },
    { keys: "Ctrl+Shift+C", title: "Copy", group: "Pane" },
    { keys: "Ctrl+Shift+V", title: "Paste", group: "Pane" },
    { keys: "Ctrl+V", title: "Paste", group: "Pane" },
    { keys: settings["projects.openKey"] || "Ctrl+Shift+O", title: "Open project", group: "Projects" },
  ];

  /** What the mouse does: no keys needed. */
  const MOUSE: [string, string][] = [
    ["Click a link", "Open it"],
    ["Drag", "Select (and copy)"],
    ["Right-click", "Menu: Paste, Copy, split, park…"],
    ["Shift+drag", "Select where a program uses the mouse"],
    ["Middle-click a tab", "Close it"],
  ];

  const GROUPS: Record<string, string> = { Session: "Sessions", Tab: "Tabs", Pane: "Pane", Project: "Projects", View: "Agents & search", Server: "Server" };

  function modsOf(keys: string): string[] | null {
    const chord = keys.split(" ")[0];
    const parts = chord.split(/\+(?!$)/);
    if (parts.length < 2) return null;
    return parts.slice(0, -1).map((p) => (/^ctrl|control$/i.test(p) ? "Ctrl" : /^alt|option$/i.test(p) ? "Alt" : /^shift$/i.test(p) ? "Shift" : /^win|meta|super|cmd$/i.test(p) ? "Win" : p));
  }
  /** The window has focus (a self-test may say so while its window is hidden). */
  const focused = () => document.hasFocus() || !!(window as any).__rexHintsFocus;
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

  async function build(mods: string[]) {
    const all: Entry[] = [...fixed()];
    try {
      for (const it of await items())
        for (const k of it.keys ?? []) all.push({ keys: k, title: it.title, group: GROUPS[it.category] ?? it.category ?? "Other" });
    } catch {
      // No server: the app's own keys only.
    }
    const seen = new Set<string>();
    const mine = all.filter((e) => {
      const m = modsOf(e.keys);
      const id = `${e.keys}|${e.title}`.toLowerCase();
      if (!m || !same(m, mods) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    const groups = new Map<string, Entry[]>();
    for (const e of mine) (groups.get(e.group) ?? groups.set(e.group, []).get(e.group)!).push(e);
    return [...groups].map(([name, entries]) => ({ name, entries: entries.sort((a, b) => a.keys.localeCompare(b.keys)) }));
  }

  function held(e: KeyboardEvent) {
    return ORDER.filter((m) => (m === "Ctrl" ? e.ctrlKey : m === "Alt" ? e.altKey : m === "Shift" ? e.shiftKey : e.metaKey));
  }

  function hide() {
    clearTimeout(timer);
    timer = undefined;
    shown = null;
  }

  function down(e: KeyboardEvent) {
    if (!(e.key in MODS)) {
      // Another key: a combination is under way.
      used = e.ctrlKey || e.altKey || e.metaKey;
      hide();
      return;
    }
    if (e.repeat && (timer || shown)) return;
    const mods = held(e);
    hide();
    // Shift alone is just typing capitals; Win belongs to Windows.
    if (!settings["hints.show"] || used || !mods.length || (mods.length === 1 && mods[0] === "Shift") || mods.includes("Win")) return;
    if (!focused()) return;
    timer = setTimeout(async () => {
      timer = undefined;
      const groups = await build(mods);
      // Still held, nothing else pressed meanwhile.
      if (!used && focused() && groups.length) shown = { mods, groups };
      (window as any).__rexHints = { mods, groups };
    }, Math.max(150, settings["hints.delay"] || 600));
  }

  function up(e: KeyboardEvent) {
    if (e.key in MODS || !(e.ctrlKey || e.altKey || e.shiftKey || e.metaKey)) hide();
    if (!(e.ctrlKey || e.altKey || e.metaKey)) used = false;
  }

  $effect(() => {
    const reset = () => {
      used = false;
      hide();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", reset);
    window.addEventListener("mousedown", hide, true);
    document.addEventListener("visibilitychange", reset);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", reset);
      window.removeEventListener("mousedown", hide, true);
      document.removeEventListener("visibilitychange", reset);
    };
  });
</script>

{#if shown}
  <div class="hints" role="tooltip" aria-label="Keyboard shortcuts" data-shortcut-hints>
    <div class="head"><span class="mods">{shown.mods.join(" + ")}</span><span class="sub">+ a key</span></div>
    <div class="cols">
      <section data-hints-mouse>
        <h4>Mouse</h4>
        {#each MOUSE as [k, t] (k)}
          <div class="row"><kbd>{k}</kbd><span>{t}</span></div>
        {/each}
      </section>
      {#each shown.groups as g (g.name)}
        <section>
          <h4>{g.name}</h4>
          {#each g.entries as e (`${e.keys}|${e.title}`)}
            <div class="row"><kbd>{e.keys.split(" ")[0].split(/\+(?!$)/).pop()}{e.keys.includes(" ") ? " …" : ""}</kbd><span>{e.title}</span></div>
          {/each}
        </section>
      {/each}
    </div>
  </div>
{/if}

<style>
  .hints {
    position: fixed;
    left: 50%;
    bottom: 28px;
    z-index: 7000;
    transform: translateX(-50%);
    max-width: min(920px, calc(100vw - 48px));
    padding: 12px 16px 14px;
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    backdrop-filter: blur(20px);
    pointer-events: none;
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin-bottom: 10px;
  }
  .mods {
    font-weight: var(--fw-semibold);
  }
  .sub {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .cols {
    display: flex;
    flex-wrap: wrap;
    gap: 14px 28px;
  }
  section {
    min-width: 150px;
  }
  h4 {
    margin: 0 0 6px;
    color: var(--text-3);
    font-size: 11px;
    font-weight: var(--fw-semibold);
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 24px;
    font-size: var(--fs-caption);
    color: var(--text-1);
    white-space: nowrap;
  }
  kbd {
    min-width: 22px;
    height: 20px;
    padding: 0 6px;
    border-radius: 4px;
    border: 1px solid var(--stroke-control);
    border-bottom-width: 2px;
    background: var(--fill-control);
    color: var(--text-1);
    font: 11px / 18px var(--font-mono);
    text-align: center;
  }
</style>
