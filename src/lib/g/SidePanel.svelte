<script lang="ts" module>
  export type SideTab = "files" | "drawer" | "ports";
</script>

<script lang="ts">
  // Right-hand panel of the session view: remote files of the focused pane's
  // machine, the pane drawer (parked panes), and listening ports.
  import { onMount } from "svelte";
  import type { ServerInfo } from "$lib/rex";
  import Segmented from "$lib/ui/Segmented.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import Button from "$lib/ui/Button.svelte";
  import { notify } from "$lib/notify.svelte";
  import FileBrowser from "./FileBrowser.svelte";
  import { listParked, unpark, closeParked, type Parked } from "./drawer";
  import { portState, sessionPorts, loadSessionPorts, reachPort, procName } from "./ports.svelte";

  type Props = {
    server: ServerInfo;
    session: string;
    block: string | null;
    /** session.view revision: the drawer list follows it. */
    revision: number;
    tab: SideTab;
    blockLabel: (block: string) => string;
    onclose: () => void;
  };
  let { server, session, block, revision, tab = $bindable(), blockLabel, onclose }: Props = $props();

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

<aside class="side">
  <header>
    <Segmented
      bind:value={tab}
      label="Side panel"
      options={[
        { value: "files", label: "Files", icon: "folder" },
        { value: "drawer", label: `Drawer${parked.length ? ` ${parked.length}` : ""}`, icon: "drawer" },
        { value: "ports", label: "Ports", icon: "plug" },
      ]}
    />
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
          <li class="card">
            <Icon name="terminal" size={14} />
            <div class="what">
              <div class="t">{b.label || b.block_id.slice(-6)}</div>
              {#if b.program}<div class="d">{b.program}</div>{/if}
            </div>
            <Button size="sm" onclick={() => bringBack(b)}>Bring back</Button>
            <IconButton icon="dismiss" size="sm" label="Close (end its program)" onclick={() => closeParked(server.id, session, b.block_id).then(refreshDrawer)} />
          </li>
        {:else}
          <li class="msg">No parked panes. Park one from its ⋯ menu or the command palette.</li>
        {/each}
      </ul>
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
