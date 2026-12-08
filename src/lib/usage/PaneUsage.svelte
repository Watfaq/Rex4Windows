<script lang="ts">
  // Pane header badge: the Claude Code session running in this pane (matched
  // by folder): tokens and estimated cost of the session, detail on hover.
  import Icon from "../ui/Icon.svelte";
  import { claude } from "./claude.svelte";
  import { clock, fmtCost, fmtTokens, tokensOf } from "./format";

  type Props = { server: string; session: string; block: string };
  let { server, session, block }: Props = $props();
  const s = $derived(claude.pane(server, session, block));
  const tip = $derived(
    s
      ? [
          `Claude Code session ${s.id.slice(0, 8)} · ${s.model}`,
          `Session: ${fmtTokens(tokensOf(s.totals))} tokens · ${fmtCost(s.totals.cost)}`,
          `  input ${fmtTokens(s.totals.input)} · output ${fmtTokens(s.totals.output)} · cache read ${fmtTokens(s.totals.cache_read)} · cache write ${fmtTokens(s.totals.cache_write)}`,
          `Today: ${fmtTokens(tokensOf(s.today))} tokens · ${fmtCost(s.today.cost)}`,
          `This 5-hour window: ${fmtTokens(tokensOf(s.window))} tokens · ${fmtCost(s.window.cost)}`,
          `Last reply ${clock(s.last, claude.now)} · costs at API list prices`,
        ].join("\n")
      : "",
  );
</script>

{#if s}
  <span class="pu" title={tip} data-pane-usage={s.id} data-tokens={tokensOf(s.totals)}>
    <Icon name="spark" size={11} />
    <span>{fmtTokens(tokensOf(s.totals))}</span>
    <span class="dot">·</span>
    <span>{fmtCost(s.totals.cost)}</span>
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
  .dot {
    opacity: 0.6;
  }
</style>
