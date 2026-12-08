<script lang="ts">
  import { popover } from "$lib/ui/popover.svelte";
  // Scrollback search for one pane (xterm search addon), plus export.
  import { onMount } from "svelte";
  import type { SearchAddon, ISearchOptions } from "@xterm/addon-search";
  import { EXPORT_FORMATS, type ExportFormat } from "./exportTerm";

  type Props = {
    addon: SearchAddon;
    onclose: () => void;
    onexport: (format: ExportFormat) => void;
  };
  let { addon, onclose, onexport }: Props = $props();

  let query = $state("");
  let caseSensitive = $state(false);
  let regex = $state(false);
  let wholeWord = $state(false);
  let result = $state<{ index: number; count: number } | null>(null);
  let menu = $state(false);
  let menuWrap = $state<HTMLElement>();
  popover(() => menu, () => (menu = false), () => menuWrap);
  let input: HTMLInputElement;

  const opts = (incremental = false): ISearchOptions => ({
    caseSensitive,
    regex,
    wholeWord,
    incremental,
    decorations: {
      matchBackground: "#5a4a1d",
      matchBorder: "#806a2a",
      matchOverviewRuler: "#d29922",
      activeMatchBackground: "#d29922",
      activeMatchBorder: "#ffd36a",
      activeMatchColorOverviewRuler: "#ffd36a",
    },
  });

  export function next() {
    if (query) addon.findNext(query, opts());
  }
  export function previous() {
    if (query) addon.findPrevious(query, opts());
  }
  export function setQuery(q: string) {
    query = q;
    run();
  }
  export function results() {
    return result;
  }
  export function focusInput() {
    input?.focus();
    input?.select();
  }

  function run() {
    if (!query) {
      addon.clearDecorations();
      result = null;
      return;
    }
    try {
      addon.findNext(query, opts(true));
    } catch {
      result = { index: -1, count: 0 }; // bad regex
    }
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onclose();
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.shiftKey ? previous() : next();
    } else if (e.key === "F3") {
      e.preventDefault();
      e.shiftKey ? previous() : next();
    }
  }

  onMount(() => {
    const sub = addon.onDidChangeResults((r) => (result = { index: r.resultIndex, count: r.resultCount }));
    focusInput();
    return () => {
      sub.dispose();
      addon.clearDecorations();
    };
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="bar" onmousedown={(e) => e.stopPropagation()}>
  <input
    bind:this={input}
    bind:value={query}
    oninput={run}
    onkeydown={onkey}
    placeholder="Find in scrollback"
    spellcheck="false"
  />
  <span class="count">
    {#if result && query}{result.count ? `${result.index + 1}/${result.count}` : "No results"}{/if}
  </span>
  <button class:on={caseSensitive} title="Match case" onclick={() => ((caseSensitive = !caseSensitive), run())}>Aa</button>
  <button class:on={wholeWord} title="Whole word" onclick={() => ((wholeWord = !wholeWord), run())}>ab</button>
  <button class:on={regex} title="Regular expression" onclick={() => ((regex = !regex), run())}>.*</button>
  <button title="Previous (Shift+Enter)" onclick={previous}>↑</button>
  <button title="Next (Enter)" onclick={next}>↓</button>
  <span class="menu-wrap" bind:this={menuWrap}>
    <button title="Export terminal content" onclick={() => (menu = !menu)}>⤓</button>
    {#if menu}
      <div class="menu">
        {#each EXPORT_FORMATS as f (f.format)}
          <button onclick={() => ((menu = false), onexport(f.format))}>Export: {f.title}</button>
        {/each}
      </div>
    {/if}
  </span>
  <button title="Close (Esc)" onclick={onclose}>×</button>
</div>

<style>
.bar {
    position: absolute;
    top: var(--sp-4);
    right: var(--sp-7);
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: var(--sp-2);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    color: var(--text-1);
    background: var(--bg-flyout);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-flyout);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  input {
    width: 200px;
    height: 28px;
    box-sizing: border-box;
    margin-right: var(--sp-1);
    padding: 0 var(--sp-4);
    font: inherit;
    color: var(--text-1);
    background: var(--fill-input);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--stroke-control-strong);
    border-radius: var(--r-sm);
    outline: none;
    transition: background-color var(--dur-fast) var(--ease-std);
  }
  input::placeholder {
    color: var(--text-3);
  }
  input:focus {
    background: var(--fill-input-focus);
    border-bottom: 1px solid var(--accent);
    box-shadow: inset 0 -1px 0 var(--accent);
  }
  .count {
    min-width: 64px;
    padding: 0 var(--sp-2);
    color: var(--text-3);
    font-size: var(--fs-caption);
    font-variant-numeric: tabular-nums;
    text-align: center;
    white-space: nowrap;
  }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 28px;
    height: 28px;
    box-sizing: border-box;
    padding: 0 var(--sp-3);
    font: inherit;
    font-size: var(--fs-caption);
    color: var(--text-2);
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    cursor: default;
    transition:
      background-color var(--dur-fast) var(--ease-std),
      color var(--dur-fast) var(--ease-std);
  }
  button:hover {
    color: var(--text-1);
    background: var(--fill-subtle-hover);
  }
  button:active {
    background: var(--fill-subtle-pressed);
  }
  button.on {
    color: var(--accent);
    background: var(--accent-subtle);
    border-color: color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .menu-wrap {
    position: relative;
    display: inline-flex;
  }
  .menu {
    position: absolute;
    right: calc(-1 * var(--sp-2));
    top: calc(100% + var(--sp-3));
    z-index: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 240px;
    padding: var(--sp-2);
    background: var(--bg-flyout);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-flyout);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .menu button {
    justify-content: flex-start;
    height: 30px;
    padding: 0 var(--sp-5);
    font-size: var(--fs-body);
    color: var(--text-1);
    border: none;
    text-align: left;
    white-space: nowrap;
  }
</style>
