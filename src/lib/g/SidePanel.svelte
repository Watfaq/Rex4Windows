<script lang="ts" module>
  export type SideTab = "files" | "drawer" | "ports" | "prs" | "changes";
</script>

<script lang="ts">
  // Right-hand panel of the session view: remote files of the focused pane's
  // machine, the pane drawer (parked panes), listening ports, and the tab's
  // pull requests.
  import { onMount } from "svelte";
  import type { ServerInfo } from "$lib/rex";
  import IconButton from "$lib/ui/IconButton.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import Button from "$lib/ui/Button.svelte";
  import { notify } from "$lib/notify.svelte";
  import FileBrowser from "./FileBrowser.svelte";
  import Splitter from "$lib/ui/Splitter.svelte";
  import { settings, defaults, setSetting } from "$lib/settings.svelte";
  import { listParked, unpark, closeParked, type Parked } from "./drawer";
  import { portState, sessionPorts, loadSessionPorts, reachPort, procName } from "./ports.svelte";
  import PrPanel from "$lib/PrPanel.svelte";
  import ChangesPanel from "$lib/ChangesPanel.svelte";
  import { prs } from "$lib/pr.svelte";

  type Props = {
    server: ServerInfo;
    session: string;
    block: string | null;
    /** session.view revision: the drawer list follows it. */
    revision: number;
    tab: SideTab;
    blockLabel: (block: string) => string;
    /** The tab's panes, focused first (its pull requests). */
    tabBlocks: string[];
    /** The tab (window) shown: PRs hidden from its list are kept per tab. */
    win?: string;
    onclose: () => void;
  };
  let { server, session, block, revision, tab = $bindable(), blockLabel, tabBlocks, win, onclose }: Props = $props();
  const prCount = $derived(prs.ofPanes(server.id, session, tabBlocks).filter((p) => !(settings["prs.hidden"][`${server.id}|${session}|${win ?? ""}`] ?? []).includes(p.pr.url)).length);

  let parked = $state<Parked[]>([]);
  let drawerError = $state("");

  export async function refreshDrawer() {
    try {
      parked = await listParked(server.id, session);
      drawerError = "";
    } catch (e) {
      drawerError = `${e}`;
    }
    return parked;
  }

  $effect(() => {
    void revision;
    void session;
    if (tab === "drawer") refreshDrawer();
  });
  $effect(() => {
    if (tab === "ports") loadSessionPorts(server.id, session);
  });

  async function bringBack(b: Parked) {
    try {
      await unpark(server.id, session, b.block_id);
    } catch (e) {
      notify(`Bring back: ${e}`, "error");
    }
  }

  const ports = $derived(sessionPorts(server.id, session));

  onMount(() => {
    (window as any).__rexDrawer = { refresh: refreshDrawer, parked: () => parked };
    return () => delete (window as any).__rexDrawer;
  });
</script>

<aside class="side" style="width:{settings['layout.panelWidth']}px">
  <Splitter side="left" label="Panel width" width={settings["layout.panelWidth"]} min={220} max={Math.max(320, Math.round(innerWidth * 0.6))} initial={defaults["layout.panelWidth"]} onwidth={(w, save) => (save ? setSetting("layout.panelWidth", w) : (settings["layout.panelWidth"] = w))} />
  <header>
    <!-- Fits the narrowest panel: the page shown has its name, the others an icon, a count and a tooltip. -->
    <div class="tabs" role="tablist" aria-label="Side panel">
      {#each [{ value: "prs", label: "PRs", icon: "diff", n: prCount }, { value: "changes", label: "Changes", icon: "edit", n: 0 }, { value: "files", label: "Files", icon: "folder", n: 0 }, { value: "drawer", label: "Drawer", icon: "drawer", n: parked.length }, { value: "ports", label: "Ports", icon: "plug", n: 0 }] as const as o (o.value)}
        <button type="button" role="tab" aria-selected={tab === o.value} class:on={tab === o.value} title={o.label} data-side-tab={o.value} onclick={() => (tab = o.value)}>
          <Icon name={o.icon} size={14} />{#if tab === o.value}<span>{o.label}</span>{/if}{#if o.n}<span class="n">{o.n}</span>{/if}
        </button>
      {/each}
    </div>
    <span class="grow"></span>
    <IconButton icon="dismiss" size="sm" label="Close panel" onclick={onclose} />
  </header>
  <div class="body">
    {#if tab === "files"}
      <FileBrowser {server} {session} {block} />
    {:else if tab === "drawer"}
      <p class="hint">Parked panes keep running. Bring one back beside the focused pane.</p>
      {#if drawerError}<div class="msg err">{drawerError}</div>{/if}
      <ul>
        {#each parked as b (b.block_id)}
          <li class="card" data-parked={b.block_id}>
            <Icon name="terminal" size={14} />
            <div class="what">
              <div class="t">{b.label || b.block_id.slice(-6)}</div>
              {#if b.program}<div class="d">{b.program}</div>{/if}
            </div>
            <Button size="sm" onclick={() => bringBack(b)}>Bring back</Button>
            <IconButton icon="dismiss" size="sm" label="Close (end its program)" onclick={() => closeParked(server.id, session, b.block_id).then(refreshDrawer)} />
          </li>
        {:else}
          <li class="msg" data-drawer-empty>
            No parked panes. Parking takes a pane out of its tab while its program keeps running; bring it back here when you need it. To park one:
            right-click in the pane and choose Park in drawer, or press {settings["keys.park"]}, or right-click a tab for Park tab in drawer.
            A tab with one pane goes into the drawer whole.
          </li>
        {/each}
      </ul>
    {:else if tab === "prs"}
      <PrPanel server={server.id} {session} {win} blocks={tabBlocks} {blockLabel} />
    {:else if tab === "changes"}
      <ChangesPanel server={server.id} {session} blocks={tabBlocks} {blockLabel} />
    {:else}
      <p class="hint">TCP ports that programs in this session listen on.</p>
      <ul>
        {#each ports as b (b.block)}
          {#each b.ports.filter((p, i, a) => a.findIndex((x) => x.port === p.port) === i) as p (p.port)}
            <li class="card">
              <Icon name="plug" size={14} />
              <div class="what">
                <div class="t">{p.port}</div>
                <div class="d">{blockLabel(b.block)}{procName(b, p) ? ` · ${procName(b, p)}` : ""} · {p.address}</div>
              </div>
              <Button size="sm" icon="open" disabled={!!portState.busy[`${server.id}|${p.port}`]} onclick={() => reachPort(server.id, session, p).catch(() => {})}
                >{server.kind === "local" ? "Open" : "Forward & open"}</Button
              >
            </li>
          {/each}
        {:else}
          <li class="msg">Nothing is listening.</li>
        {/each}
      </ul>
    {/if}
  </div>
</aside>

<style>
  .side {
    position: relative;
    width: 280px;
    flex: none;
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    box-sizing: border-box;
    border-left: 1px solid var(--stroke-card);
    background: var(--bg-layer);
    animation: rex-fade-in var(--dur-normal) var(--ease-std);
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding-bottom: var(--sp-3);
  }
  .grow {
    flex: 1;
  }
  .tabs {
    display: flex;
    gap: 2px;
    min-width: 0;
    padding: 2px;
    border-radius: var(--r-md);
    background: var(--fill-subtle-hover);
    border: 1px solid var(--stroke-control);
  }
  .tabs button {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    height: 26px;
    padding: 0 var(--sp-3);
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    white-space: nowrap;
  }
  .tabs button:hover {
    color: var(--text-1);
  }
  .tabs button.on {
    background: var(--bg-dialog);
    color: var(--text-1);
    border-color: var(--stroke-control);
  }
  .tabs .n {
    min-width: 14px;
    padding: 0 4px;
    border-radius: 7px;
    background: var(--accent, #3b82f6);
    color: #fff;
    font-size: 10px;
    line-height: 14px;
    text-align: center;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: auto;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .card {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    padding: var(--sp-3) var(--sp-3) var(--sp-3) var(--sp-4);
    border-radius: var(--r-md);
    background: var(--bg-card);
    border: 1px solid var(--stroke-card);
  }
  .card :global(svg) {
    color: var(--text-2);
  }
  .what {
    flex: 1;
    min-width: 0;
  }
  .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .d,
  .hint,
  .msg {
    color: var(--text-3);
    font-size: var(--fs-caption);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .hint {
    margin: 0 0 var(--sp-4);
  }
  .msg {
    padding: var(--sp-3) var(--sp-2);
  }
  .msg.err {
    color: var(--text-1);
    background: var(--err-bg);
    border-radius: var(--r-sm);
  }
</style>
