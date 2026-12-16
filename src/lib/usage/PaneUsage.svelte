<script lang="ts">
  // Pane header badge: the agent's session running in this pane (matched by folder): its
  // tokens and estimated cost, detail on hover.
  import Icon from "../ui/Icon.svelte";
  import KindIcon from "../ui/KindIcon.svelte";
  import { paneUse } from "./all";
  import { claude, type USession } from "./claude.svelte";
  import { clock, costOr, fmtTokens, tokensOf } from "./format";
  import type { Totals } from "./sessions";

  type Props = { server: string; session: string; block: string };
  let { server, session, block }: Props = $props();
  const u = $derived(paneUse(server, session, block));
  const line = (t: Totals) => `${fmtTokens(tokensOf(t))} tokens · ${costOr(t, "price not known")}`;
  const tip = $derived.by(() => {
    if (!u) return "";
    const { agent, s } = u;
    const window = (s as USession).window;
    return [
      `${agent.name} session ${s.id.slice(0, 8)} · ${s.model}`,
      `Session: ${line(s.totals)}`,
      `  input ${fmtTokens(s.totals.input)} · output ${fmtTokens(s.totals.output)} · cache read ${fmtTokens(s.totals.cache_read)} · cache write ${fmtTokens(s.totals.cache_write)}`,
      `Today: ${line(s.today)}`,
      ...(window ? [`This 5-hour window: ${line(window)}`] : []),
      `Last reply ${clock(s.last, claude.now)} · costs at API list prices`,
    ].join("\n");
  });
</script>

{#if u}
  <span class="pu {u.agent.id}" title={tip} data-pane-usage={u.s.id} data-agent={u.agent.id} data-tokens={tokensOf(u.s.totals)} data-cost={u.s.totals.cost.toFixed(4)}>
    {#if u.agent.id === "claude"}<Icon name="spark" size={11} />{:else}<KindIcon kind={{ brand: u.agent.id, title: u.agent.name }} size={11} />{/if}
    <span>{fmtTokens(tokensOf(u.s.totals))}</span>
    {#if u.s.totals.cost}
      <span class="dot">·</span>
      <span>{costOr(u.s.totals, "")}</span>
    {/if}
  </span>
{/if}

<style>
  .pu {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 16px;
    padding: 0 var(--sp-3);
    border-radius: var(--r-full);
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    color: var(--meter-claude);
    background: color-mix(in srgb, var(--meter-claude) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--meter-claude) 28%, transparent);
  }
  .pu.codex {
    color: var(--meter-codex);
    background: color-mix(in srgb, var(--meter-codex) 8%, transparent);
    border-color: color-mix(in srgb, var(--meter-codex) 20%, transparent);
  }
  .dot {
    opacity: 0.6;
  }
</style>
