<script lang="ts">
  import { popover } from "$lib/ui/popover.svelte";
  // Toolbar group: focus Back / Forward, and the broadcast-input switch with
  // its menu. Also owns the Back/Forward shortcuts: Ctrl+Alt+Left / Right and
  // the mouse's back/forward buttons. Plain Alt+Left/Right stay with the
  // terminal (shells use them for word motion and directory history).
  import { onMount } from "svelte";
  import IconButton from "./ui/IconButton.svelte";
  import Icon from "./ui/Icon.svelte";
  import { shortcut } from "./shortcuts";
  import type { FocusNav } from "./focusNav.svelte";
  import { broadcast, broadcastAll, stopBroadcast, toggleBroadcast, inBroadcast } from "./broadcast.svelte";

  type Props = {
    nav: FocusNav;
    server: string;
    session: string;
    /** Terminal panes of the active tab, and the focused one. */
    tabBlocks: string[];
    focused: string | null;
  };
  let { nav, server, session, tabBlocks, focused }: Props = $props();
  let menu = $state(false);
  popover(() => menu, () => (menu = false));

  const on = $derived(broadcast.server === server && broadcast.session === session && broadcast.blocks.length > 0);
  const allInTab = $derived(tabBlocks.length > 0 && tabBlocks.every((b) => inBroadcast(server, session, b)));

  /** Open the broadcast menu (from the title bar's "⋯" menu). */
  export function openBroadcast() {
    menu = true;
  }

  function pick(f: () => void) {
    menu = false;
    f();
  }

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
  <!-- Back/Forward and the broadcast switch live in the "⋯" menu; these stay for keyboard and tests. -->
  <IconButton class="hid" icon="arrow-left" label="Back to where focus was (Ctrl+Alt+Left)" disabled={!nav.canBack} onclick={() => nav.back()} />
  <IconButton class="hid" icon="arrow-right" label="Forward (Ctrl+Alt+Right)" disabled={!nav.canForward} onclick={() => nav.forward()} />
  {#if on}
    <button class="bc-pill" title="Typing in a framed pane goes to every framed pane. Click to stop." onclick={stopBroadcast}>
      <Icon name="broadcast" size={14} />Broadcasting · {broadcast.blocks.length}
      <Icon name="dismiss" size={12} />
    </button>
  {/if}
  <div class="wrap">
    <IconButton class="hid" icon="broadcast" label="Broadcast input to several panes" active={on || menu} onclick={() => (menu = !menu)} />
    {#if menu}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="backdrop" onclick={() => (menu = false)}></div>
      <div class="menu" role="menu">
        <div class="head">Broadcast input</div>
        <button role="menuitem" disabled={allInTab} onclick={() => pick(() => broadcastAll(server, session, tabBlocks))}
          ><Icon name="broadcast" />All panes in this tab</button
        >
        {#if focused}
          <button role="menuitem" onclick={() => pick(() => toggleBroadcast(server, session, focused!))}
            ><Icon name={inBroadcast(server, session, focused) ? "dismiss" : "add"} />{inBroadcast(server, session, focused)
              ? "Take this pane out"
              : "Add this pane"}</button
          >
        {/if}
        <button role="menuitem" disabled={!on} onclick={() => pick(stopBroadcast)}><Icon name="power" />Stop broadcasting</button>
        <div class="hint">Or click <Icon name="broadcast" size={12} /> in a pane's title bar. Keys and pastes typed in any framed pane go to all of them.</div>
      </div>
    {/if}
  </div>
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
  .sep {
    width: 1px;
    height: 16px;
    margin: 0 var(--sp-2);
    background: var(--stroke-divider);
  }
  .bc-pill {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 8px;
    margin-right: var(--sp-2);
    border: none;
    border-radius: 12px;
    background: var(--warn);
    color: var(--bg-solid);
    font-size: var(--fs-caption);
    font-weight: var(--fw-semibold);
    cursor: default;
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .bc-pill:hover {
    filter: brightness(1.08);
  }
  .wrap {
    position: relative;
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 999;
  }
  .menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 1000;
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 260px;
    padding: var(--sp-2);
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .head {
    padding: var(--sp-2) var(--sp-5);
    color: var(--text-2);
    font-size: var(--fs-caption);
  }
  .menu button {
    display: flex;
    align-items: center;
    gap: var(--sp-5);
    height: 32px;
    padding: 0 var(--sp-5);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    text-align: left;
    cursor: default;
    color: var(--text-1);
  }
  .menu button :global(svg) {
    color: var(--text-2);
  }
  .menu button:hover:not(:disabled) {
    background: var(--fill-subtle-hover);
  }
  .menu button:disabled {
    color: var(--text-disabled);
  }
  .hint {
    padding: var(--sp-2) var(--sp-5) var(--sp-3);
    color: var(--text-3);
    font-size: var(--fs-caption);
    line-height: 16px;
  }
  .hint :global(svg) {
    display: inline;
    vertical-align: -2px;
  }
</style>
