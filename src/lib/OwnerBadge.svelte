<script lang="ts">
  // Shown on a pane whose block another client owns: the terminal then has
  // that client's size (com.superlogical.terminal.size), not this window's.
  // "Take over" claims it (session.own_block take) so it follows this window.
  import Button from "./ui/Button.svelte";
  import Icon from "./ui/Icon.svelte";
  import { rex } from "./rex";
  import { clients, clientName } from "./clients.svelte";

  type Props = { server: string; session: string; block: string; owner: string; ontakeover: () => Promise<unknown> };
  let { server, session, block, owner, ontakeover }: Props = $props();
  let size = $state<{ columns: number; rows: number } | null>(null);
  let busy = $state(false);
  let error = $state("");

  $effect(() => {
    void owner;
    rex
      .call<{ columns: number; rows: number; owner: string | null }>(server, "com.superlogical.terminal.size", {
        session_id: session,
        block_id: block,
        args: {},
      })
      .then((r) => (size = r), () => (size = null));
  });

  const name = $derived(clientName(clients.find(server, session, owner)));

  async function take() {
    busy = true;
    error = "";
    try {
      await ontakeover();
    } catch (e) {
      error = `${e}`;
    }
    busy = false;
  }
</script>

<div class="owner" data-owner-badge={owner} title={error || `This terminal follows ${name}'s window size. Take over to size it for this window.`}>
  <Icon name="people" size={14} />
  <span class="txt">Sized for <strong>{name}</strong>{#if size}&nbsp;· {size.columns}×{size.rows}{/if}</span>
  <Button size="sm" variant="accent" disabled={busy} onclick={take}>Take over</Button>
</div>

<style>
  .owner {
    position: absolute;
    right: 10px;
    bottom: 10px;
    z-index: 6;
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    max-width: calc(100% - 20px);
    padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-4);
    border-radius: var(--r-md);
    border: 1px solid var(--stroke-surface);
    border-left: 3px solid var(--accent);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    font-size: var(--fs-caption);
    color: var(--text-2);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .txt {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  strong {
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
</style>
