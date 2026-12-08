<script lang="ts">
  import { popover } from "$lib/ui/popover.svelte";
  // Tab-bar button listing the clients attached to the session
  // (session.list_clients), with a badge counting the other ones.
  import IconButton from "./ui/IconButton.svelte";
  import { clients, clientName, type Client } from "./clients.svelte";

  type Props = { server: string; session: string; me: string; owners: Record<string, string> };
  let { server, session, me, owners }: Props = $props();
  let open = $state(false);
  popover(() => open, () => (open = false));
  /** Open the list (from the title bar's "⋯" menu). The button itself only shows when another client is attached. */
  export function show() {
    open = true;
  }

  $effect(() => {
    clients.load(server, session);
  });

  const list = $derived(clients.list(server, session));
  const others = $derived(list.filter((c) => c.client_id !== me));
  /** Blocks each client owns (sizes). */
  const owned = $derived.by(() => {
    const n: Record<string, number> = {};
    for (const o of Object.values(owners)) n[o] = (n[o] ?? 0) + 1;
    return n;
  });

  function since(c: Client) {
    if (!c.connected_at) return "";
    const d = new Date(c.connected_at);
    return isNaN(+d) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
</script>

<div class="wrap">
  <IconButton
    class={others.length ? "" : "hid"}
    icon="people"
    label={others.length ? `${others.length} other client${others.length > 1 ? "s" : ""} attached` : "Clients attached to this session"}
    active={open}
    onclick={() => (open = !open)}
  />
  {#if others.length}<span class="badge" data-other-clients={others.length}>{others.length}</span>{/if}
  {#if open}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="backdrop" onclick={() => (open = false)}></div>
    <div class="flyout" role="dialog" aria-label="Attached clients">
      <div class="head">Attached to this session</div>
      {#each list as c (c.client_id)}
        <div class="client" class:me={c.client_id === me} data-client={c.client_id}>
          <div class="name">
            {clientName(c)}{#if c.client_id === me}<span class="tag">this app</span>{/if}
            {#if c.connection_state === "lost"}<span class="tag warn">connection lost</span>{/if}
          </div>
          <div class="meta">
            {[c.principal?.kind, c.principal?.transport, c.principal?.remote_addr, c.info?.version && `v${c.info.version}`]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <div class="meta">
            {since(c) ? `since ${since(c)}` : ""}{owned[c.client_id] ? ` · sizes ${owned[c.client_id]} pane${owned[c.client_id] > 1 ? "s" : ""}` : ""}
          </div>
        </div>
      {:else}
        <div class="meta">No clients listed.</div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .wrap :global(.hid) {
    display: none;
  }
  .wrap {
    position: relative;
    display: inline-flex;
  }
  .badge {
    position: absolute;
    right: 0;
    top: 0;
    min-width: 14px;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border-radius: var(--r-full);
    background: var(--accent);
    color: var(--on-accent);
    font-size: 10px;
    line-height: 14px;
    text-align: center;
    pointer-events: none;
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 999;
  }
  .flyout {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 1000;
    width: 300px;
    max-height: 60vh;
    overflow: auto;
    padding: var(--sp-3);
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .head {
    font-size: var(--fs-caption);
    color: var(--text-3);
    padding: var(--sp-2) var(--sp-4);
  }
  .client {
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-sm);
  }
  .client.me {
    background: var(--fill-selected);
  }
  .name {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    font-weight: var(--fw-semibold);
  }
  .tag {
    font-weight: var(--fw-regular);
    font-size: 11px;
    padding: 0 var(--sp-3);
    border-radius: var(--r-full);
    background: var(--accent-subtle);
    color: var(--text-1);
  }
  .tag.warn {
    background: var(--warn-bg);
  }
  .meta {
    font-size: var(--fs-caption);
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
