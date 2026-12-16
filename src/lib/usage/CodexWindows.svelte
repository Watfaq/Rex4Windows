<script lang="ts">
  // Codex's plan limits, in the same form as Claude's official windows (ClaudeWindows): each
  // window with how much is used, a bar, and when it resets. The numbers are the ones OpenAI's
  // servers gave Codex after its last reply, kept in its session files (codex.svelte.ts).
  import { codex, NO_5H, planName, weeklyOnly, windowName, windowTitle, type CodexWindow } from "./codex.svelte";
  import { claude } from "./claude.svelte";
  import { ago, clock, countdown } from "./format";

  let { label = (id: string) => id }: { label?: (id: string) => string } = $props();

  const now = $derived(claude.now);
  const n = $derived(codex.newest);
  const OLD = 10 * 60e3;
</script>

{#snippet win(w: CodexWindow, model: string)}
  {@const over = w.resets_at !== null && w.resets_at <= now}
  <div class="win" data-codex-window={w.window_minutes} data-codex-model={model}>
    <div class="row">
      <span class="name">{model ? `${model}: ` : ""}{windowTitle(w.window_minutes)}</span><span class="grow"></span>
      {#if over}<span class="none">ended {clock(w.resets_at!, now)}</span>{:else if w.resets_at !== null}<span class="reset">resets in <b>{countdown(w.resets_at - now)}</b></span>{/if}
    </div>
    {#if over}
      <div class="row sub"><span class="none">Known again when Codex next answers</span></div>
    {:else}
      <div class="track" class:high={w.used_percent >= 80}><i style="width:{Math.min(100, w.used_percent)}%"></i></div>
      <div class="row sub">
        <span class="pct" data-codex-pct={w.used_percent}>{Math.round(w.used_percent)}% used</span><span class="grow"></span>
        {#if w.resets_at !== null}<span class="at">{clock(w.resets_at, now)}</span>{/if}
      </div>
    {/if}
  </div>
{/snippet}

{#if n}
  <div class="xw" data-codex-windows={n.server}>
    <div class="scope" title="Told to Codex on {label(n.server)}">
      <span class="who">{planName(n.r.plan)}</span>
      <span class="grow"></span>
      <span class="devs" class:badp={now - n.r.at > OLD} data-codex-at={n.r.at}>{now - n.r.at > OLD ? "Last updated" : "Updated"} {ago(now - n.r.at)}</span>
    </div>
    {#each n.r.windows as w, i (i)}{@render win(w, "")}{/each}
    {#if weeklyOnly(n.r)}<div class="row sub"><span class="none" data-codex-no5h>{NO_5H}</span></div>{/if}
    {#each codex.others as o (o.limit)}{#each o.windows as w, i (i)}{@render win(w, o.name ?? o.limit)}{/each}{/each}
    {#if n.r.reached}<div class="row sub"><span class="limit">Limit reached ({windowName(n.r.windows.find((_, i) => (i ? "secondary" : "primary") === n.r.reached)?.window_minutes ?? 0)})</span></div>{/if}
  </div>
{/if}

<style>
  .xw {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 18px;
  }
  .grow {
    flex: 1;
  }
  .name {
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
  .scope {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    color: var(--text-3);
    font-size: 11px;
  }
  .scope .who {
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .devs {
    white-space: nowrap;
  }
  .badp {
    color: var(--dot-warn);
  }
  .reset {
    color: var(--text-3);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .reset b {
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
  .track {
    height: 4px;
    margin: var(--sp-2) 0;
    border-radius: var(--r-full);
    background: var(--meter-track);
    overflow: hidden;
  }
  .track i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, color-mix(in srgb, var(--meter-codex) 70%, transparent), var(--meter-codex));
    transition: width var(--dur-slow) var(--ease-out);
  }
  .track.high i {
    background: var(--dot-warn);
  }
  .sub {
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .pct {
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
  .at,
  .none {
    color: var(--text-3);
  }
  .limit {
    color: var(--dot-warn);
  }
</style>
