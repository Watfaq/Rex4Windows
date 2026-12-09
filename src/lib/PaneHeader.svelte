<script lang="ts">
  import { popover } from "$lib/ui/popover.svelte";
  // The tab's one title bar, shared by all its panes (like Windows Terminal):
  // it shows and acts on the focused pane. Program status, label (double-click
  // to rename), a menu to swap or move the pane, and a drag handle (drop on a
  // pane to swap, on a tab to move there, on a session in the sidebar to move
  // it there). A small map of the tab's panes shows each one's status and
  // focuses the one you click.
  import EditableLabel from "./EditableLabel.svelte";
  import StatusDot from "./StatusDot.svelte";
  import KindIcon from "./ui/KindIcon.svelte";
  import Icon from "./ui/Icon.svelte";
  import type { BlockStatus } from "./status.svelte";

  type Target = { id: string; label: string };
  /** One pane of the tab for the map: where it sits (fractions of the tab), its status. */
  export type MapPane = { id: string; label: string; rect: [number, number, number, number]; st?: BlockStatus; kind?: import("./ui/kinds").Kind; focused: boolean };
  type Props = {
    /** The focused pane's block id. */
    block: string;
    label: string;
    st?: BlockStatus;
    /** The focused pane runs as root (shown in red). */
    root?: boolean;
    panes: Target[];
    windows: Target[];
    sessions: Target[];
    /** Every visible pane of the tab, for the map (shown with two or more). */
    map?: MapPane[];
    onfocuspane?: (block: string) => void;
    onrename: (label: string) => void;
    onswap: (block: string) => void;
    ontowindow: (window: string | null) => void;
    ontosession: (session: string) => void;
    onclose: () => void;
    /** Park the pane in the drawer (session.detach_block) instead of closing it. */
    onpark?: () => void;
    ondragstart: (e: PointerEvent) => void;
    /** Extra badges after the program name (Claude Code usage). */
    badge?: import("svelte").Snippet;
    /** The focused pane's program, for its icon. */
    kind?: import("./ui/kinds").Kind;
    /** Buttons before the menu (broadcast toggle). */
    tools?: import("svelte").Snippet;
    /** The pane's pull request, or why there is none (first line of the menu). */
    prInfo?: { text: string };
    /** Show the tab's pull requests in the right panel. */
    onshowprs?: () => void;
    keybar?: boolean;
    ontogglekeybar?: () => void;
  };
  let {
    block,
    label,
    st,
    root = false,
    panes,
    windows,
    sessions,
    map = [],
    onfocuspane,
    onrename,
    onswap,
    ontowindow,
    ontosession,
    onclose,
    onpark,
    ondragstart,
    badge,
    kind,
    tools,
    prInfo,
    onshowprs,
    keybar = false,
    ontogglekeybar,
  }: Props = $props();
  let menu = $state(false);
  popover(() => menu, () => (menu = false));
  let editing = $state(false);

  function pick(f: () => void) {
    menu = false;
    f();
  }
  const stText = (p: MapPane) => [p.kind && p.kind.glyph !== "terminal" ? p.kind.title : "", p.label, p.st?.app, p.st?.state && p.st.state !== "idle" ? p.st.state : ""].filter(Boolean).join(" · ");
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="ph" class:root data-block={block} onpointerdown={(e) => !editing && ondragstart(e)}>
  <StatusDot state={st?.state} detail={[st?.app, st?.detail].filter(Boolean).join(" · ")} />
  {#if kind}<span class="pk"><KindIcon {kind} size={14} /></span>{/if}
  <EditableLabel value={label} onsave={onrename} bind:editing />
  {#if st?.app}<span class="app">{st.app}</span>{/if}
  {@render badge?.()}
  <span class="grow"></span>
  {#if map.length > 1}
    <div class="map" role="group" aria-label="Panes in this tab">
      {#each map as p (p.id)}
        <button
          class="cell {p.st?.state ?? ''}"
          class:on={p.focused}
          style="left:{p.rect[0] * 100}%;top:{p.rect[1] * 100}%;width:{p.rect[2] * 100}%;height:{p.rect[3] * 100}%"
          title={stText(p)}
          aria-label="Focus {p.label}"
          aria-pressed={p.focused}
          data-map-block={p.id}
          data-kind={p.kind?.brand ?? p.kind?.glyph}
          onpointerdown={(e) => e.stopPropagation()}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => onfocuspane?.(p.id)}
        ></button>
      {/each}
    </div>
  {/if}
  {@render tools?.()}
  {#if onpark}<button class="hb park" title="Park in drawer (keeps running)" aria-label="Park in drawer" data-park-pane onpointerdown={(e) => e.stopPropagation()} onclick={onpark}><Icon name="drawer" size={13} /></button>{/if}
  <button class="pm" title="Pane actions" onpointerdown={(e) => e.stopPropagation()} onclick={() => (menu = !menu)}>⋯</button>
  {#if menu}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="backdrop" onpointerdown={(e) => e.stopPropagation()} onclick={() => (menu = false)}></div>
    <div class="pmenu" onpointerdown={(e) => e.stopPropagation()}>
      {#if prInfo}
        {#if onshowprs && prInfo.text.startsWith("Pull requests:")}<button data-pr-menu onclick={() => pick(onshowprs)}>{prInfo.text}</button>
        {:else}<div class="sub info" data-pr-menu>{prInfo.text}</div>{/if}
        <hr />
      {/if}
      <button onclick={() => pick(() => (editing = true))}>Rename…</button>
      {#if panes.length}
        <div class="sub">Swap with</div>
        {#each panes as p (p.id)}<button onclick={() => pick(() => onswap(p.id))}>{p.label}</button>{/each}
      {/if}
      <div class="sub">Move to tab</div>
      {#each windows as w (w.id)}<button onclick={() => pick(() => ontowindow(w.id))}>{w.label}</button>{/each}
      <button onclick={() => pick(() => ontowindow(null))}>New tab</button>
      {#if sessions.length}
        <div class="sub">Move to session</div>
        {#each sessions as s (s.id)}<button onclick={() => pick(() => ontosession(s.id))}>{s.label}</button>{/each}
      {/if}
      <hr />
      {#if onpark}<button onclick={() => pick(onpark)}>Park in drawer</button>{/if}
      <button onclick={() => pick(onclose)}>Close pane</button>
      {#if ontogglekeybar}<hr /><button onclick={() => pick(ontogglekeybar)}>{keybar ? "Hide" : "Show"} key bar</button>{/if}
    </div>
  {/if}
</div>

<style>
  .pk {
    display: inline-flex;
    color: var(--text-2);
  }
  .ph {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: var(--pane-header-h);
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 0 var(--sp-1) 0 var(--sp-4);
    font-size: var(--fs-caption);
    line-height: 1;
    color: var(--text-2);
    background: var(--fill-subtle-hover);
    border-bottom: 1px solid var(--stroke-divider);
    box-sizing: border-box;
    cursor: grab;
    user-select: none;
  }
  .ph:active {
    cursor: grabbing;
  }
  .ph.root {
    color: var(--dot-err);
    box-shadow: inset 0 -2px 0 var(--dot-err);
  }
  .app {
    color: var(--text-3);
    font-size: var(--fs-caption);
    white-space: nowrap;
  }
  .grow {
    flex: 1;
  }
  /* The tab's panes in miniature: the focused one filled with the accent. */
  .map {
    position: relative;
    flex: none;
    width: 26px;
    height: 13px;
    margin-right: var(--sp-1);
    cursor: default;
  }
  .cell {
    position: absolute;
    box-sizing: border-box;
    padding: 0;
    border: 1.5px solid transparent;
    background-clip: padding-box;
    background-color: var(--text-3);
    opacity: 0.55;
    border-radius: 2px;
    cursor: default;
    transition:
      opacity var(--dur-fast) var(--ease-std),
      background-color var(--dur-fast) var(--ease-std);
  }
  .cell:hover {
    opacity: 0.9;
  }
  .cell.on {
    background-color: var(--accent);
    opacity: 1;
  }
  /* Unfocused panes that need a look keep their status colour. */
  .cell.waiting {
    background-color: var(--dot-warn);
    opacity: 1;
  }
  .cell.failed {
    background-color: var(--dot-err);
    opacity: 1;
  }
  .cell.finished:not(.on) {
    background-color: var(--dot-ok);
    opacity: 0.9;
  }
  .pm,
  .hb {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: calc(var(--pane-header-h) - 4px);
    min-width: 24px;
    padding: 0 var(--sp-2);
    font: inherit;
    font-size: var(--fs-body);
    line-height: 1;
    color: var(--text-3);
    background: transparent;
    border: none;
    border-radius: var(--r-sm);
    cursor: default;
    transition:
      background-color var(--dur-fast) var(--ease-std),
      color var(--dur-fast) var(--ease-std);
  }
  .pm:hover,
  .hb:hover {
    color: var(--text-1);
    background: var(--fill-subtle-hover);
  }
  .pm:active,
  .hb:active {
    background: var(--fill-subtle-pressed);
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 999;
  }
  .pmenu {
    position: absolute;
    right: var(--sp-1);
    top: calc(var(--pane-header-h) + 2px);
    z-index: 1000;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 200px;
    max-height: 60vh;
    overflow: auto;
    padding: var(--sp-2);
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    color: var(--text-1);
    background: var(--bg-flyout);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-flyout);
    cursor: default;
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .pmenu button {
    flex: none;
    height: 30px;
    padding: 0 var(--sp-5);
    font: inherit;
    color: var(--text-1);
    text-align: left;
    background: transparent;
    border: none;
    border-radius: var(--r-sm);
    cursor: default;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: background-color var(--dur-fast) var(--ease-std);
  }
  .pmenu button:hover {
    background: var(--fill-subtle-hover);
  }
  .pmenu button:active {
    background: var(--fill-subtle-pressed);
  }
  .sub {
    color: var(--text-3);
    font-size: var(--fs-caption);
    padding: var(--sp-3) var(--sp-5) var(--sp-1);
  }
  hr {
    flex: none;
    border: none;
    border-top: 1px solid var(--stroke-divider);
    margin: var(--sp-2) calc(-1 * var(--sp-2));
  }
</style>
