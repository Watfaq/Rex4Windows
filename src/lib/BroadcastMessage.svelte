<script lang="ts">
  // Send one message to many panes, across sessions and servers (announce.svelte.ts):
  // pick where, list the panes (each can be left out), send, and see what happened.
  import { announce, DEFAULT_MESSAGE, type Place, type Scope, type Target } from "./announce.svelte";
  import Dialog from "./ui/Dialog.svelte";
  import Button from "./ui/Button.svelte";

  let { places, here }: { places: (scope: Scope) => Place[]; here: () => { server: string; session: string } | null } = $props();

  let open = $state(false);
  let text = $state(DEFAULT_MESSAGE);
  let scope = $state<Scope>("all");
  let claudeOnly = $state(true);
  /** Interrupt a running turn (Esc) instead of waiting for it; off again each time. */
  let force = $state(false);
  let targets = $state<Target[]>([]);
  let loading = $state(false);
  let sending = $state(false);
  let counts = $state<Record<string, number> | null>(null);
  let gen = 0;

  const picked = $derived(targets.filter((t) => t.on && t.result !== "sent" && t.result !== "queued").length);

  /** Open (the message prefilled; `preset` for another text or place). */
  export function show(preset?: { text?: string; scope?: Scope; claudeOnly?: boolean }) {
    text = preset?.text ?? text ?? DEFAULT_MESSAGE;
    scope = preset?.scope ?? (here() ? scope : "all");
    if (preset?.claudeOnly !== undefined) claudeOnly = preset.claudeOnly;
    counts = null;
    force = false;
    open = true;
    void load();
  }
  export const isOpen = () => open;

  async function load() {
    const mine = ++gen;
    loading = true;
    counts = null;
    const list = await announce.gather(places(scope), claudeOnly);
    if (mine !== gen) return;
    targets = list;
    loading = false;
  }

  async function send() {
    if (!text.trim() || sending) return;
    sending = true;
    try {
      counts = await announce.send(targets, text, force);
    } finally {
      sending = false;
    }
  }

  const resultText = (t: Target) =>
    t.result === "sent" ? "Sent" : t.result === "queued" ? `Waiting${t.why ? `: ${t.why}` : " until its turn ends"}` : t.result === "skipped" ? `Not sent: ${t.why}` : t.result === "failed" ? `Failed: ${t.why}` : t.result === "cancelled" ? "Cancelled" : "";
</script>

<Dialog bind:open title="Send a message to many panes" width={680}>
  <div class="bm" data-bm>
    <textarea class="msg" rows="3" bind:value={text} data-bm-text></textarea>
    <div class="row">
      <span class="lbl">Where</span>
      <div class="seg">
        {#each [["session", "This session"], ["server", "This server"], ["all", "All servers"]] as [v, l] (v)}
          <button class:sel={scope === v} disabled={v !== "all" && !here()} data-bm-scope={v} onclick={() => ((scope = v as Scope), load())}>{l}</button>
        {/each}
      </div>
      <div class="seg">
        <button class:sel={claudeOnly} data-bm-claude title="Claude Code and Codex" onclick={() => ((claudeOnly = true), load())}>Agent panes</button>
        <button class:sel={!claudeOnly} data-bm-everyone onclick={() => ((claudeOnly = false), load())}>All terminal panes</button>
      </div>
    </div>
    <div class="list" data-bm-list>
      {#if loading}
        <div class="dim">Looking for panes…</div>
      {:else if !targets.length}
        <div class="dim" data-bm-none>No {claudeOnly ? "Claude Code or Codex " : ""}panes there.</div>
      {:else}
        {#each targets as t (`${t.server}|${t.session}|${t.block}`)}
          <label class="t" data-bm-row={t.block}>
            <input type="checkbox" bind:checked={t.on} disabled={t.result === "sent" || t.result === "queued"} />
            <span class="where">{t.serverLabel} · {t.sessionLabel} · {t.pane}</span>
            <span class="st st-{t.state}">{t.agent ? `${t.agent.short} · ` : ""}{announce.stateText(t)}</span>
            {#if t.result}<span class="res {t.result}" data-bm-result={t.result}>{resultText(t)}</span>{/if}
            {#if t.result === "queued" && !t.asking}<button class="cx" data-bm-now title="Interrupt what it is doing (Esc) and send" onclick={(e) => (e.preventDefault(), announce.sendNow(t))}>Send now</button>{/if}
            {#if t.result === "queued"}<button class="cx" data-bm-cancel onclick={(e) => (e.preventDefault(), announce.cancel(t))}>Cancel</button>{/if}
          </label>
        {/each}
      {/if}
    </div>
    {#if counts}
      <div class="sum" data-bm-sum>Sent {counts.sent} · waiting {counts.queued}{counts.skipped ? ` · not sent (draft) ${counts.skipped}` : ""} · failed {counts.failed}{counts.queued ? " (they get it when their turn ends)" : ""}</div>
    {/if}
    <label class="force">
      <input type="checkbox" bind:checked={force} data-bm-force />
      <span>Interrupt an agent that is working (Esc), then send at once</span>
    </label>
    <div class="dim">
      Goes as text and Enter. {force ? "A running turn is stopped where it is; its background tasks go on." : "An agent in the middle of a turn gets it when the turn ends; background tasks don't hold it up."} One that is asking you something always waits for your answer; one with an unsent draft in its input box is skipped.
    </div>
  </div>
  {#snippet footer()}
    {#if Object.keys(announce.queue).length}<Button onclick={() => announce.cancel()}>Cancel waiting ({Object.keys(announce.queue).length})</Button>{/if}
    <Button onclick={() => (open = false)}>Close</Button>
    <Button class="bm-go" variant="accent" icon="broadcast" disabled={sending || loading || !picked || !text.trim()} onclick={send}>
      Send to {picked} pane{picked === 1 ? "" : "s"}
    </Button>
  {/snippet}
</Dialog>

<style>
  .bm {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
  }
  .msg {
    resize: vertical;
    padding: var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    background: var(--fill-input);
    color: var(--text-1);
    font: inherit;
    outline: none;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-5);
    flex-wrap: wrap;
  }
  .lbl {
    color: var(--text-2);
  }
  .seg {
    display: flex;
    border: 1px solid var(--stroke-control);
    border-radius: var(--r-sm);
    overflow: hidden;
  }
  .seg button {
    border: none;
    background: transparent;
    color: var(--text-1);
    padding: 4px 10px;
    cursor: pointer;
  }
  .seg button.sel {
    background: var(--accent);
    color: var(--text-on-accent, #fff);
  }
  .seg button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .list {
    max-height: 320px;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .t {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    min-height: 28px;
  }
  .force {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .where {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .st {
    color: var(--text-2);
    font-size: 12px;
  }
  .st-working,
  .st-waiting {
    color: var(--warning, #c90);
  }
  .res {
    font-size: 12px;
  }
  .res.sent {
    color: var(--success, #3a3);
  }
  .res.failed {
    color: var(--danger, #c33);
  }
  .cx {
    border: none;
    background: transparent;
    color: var(--accent);
    cursor: pointer;
  }
  .dim {
    color: var(--text-2);
    font-size: 12px;
  }
  .sum {
    font-weight: 600;
  }
</style>
