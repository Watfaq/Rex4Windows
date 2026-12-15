<script lang="ts">
  // Claude usage of one account. First the official numbers: how much of the
  // 5-hour and weekly quota is used and when it resets, as Claude Code itself
  // was told (claude.officialOf). Below, folded, what this PC can work out from
  // the transcripts of every connected host signed in to it: tokens, costs,
  // today, by device; `server` adds that machine's share.
  // Windows are estimated from message times unless Claude Code wrote a limit
  // message naming the reset.
  import Icon from "../ui/Icon.svelte";
  import { openSettings } from "../settings.svelte";
  import Spark from "./Spark.svelte";
  import { claude, type AccountUsage } from "./claude.svelte";
  import { clock, countdown, ago, fmtCost, fmtTokens, tokensOf } from "./format";

  type Props = {
    /** Show this server's account, and its share. */
    server?: string;
    /** Or an account directly. */
    acc?: AccountUsage | null;
    compact?: boolean;
    /** Server id → name. */
    label?: (id: string) => string;
  };
  let { server, acc: given, compact = false, label = (id) => id }: Props = $props();

  const h = $derived(server ? claude.hosts[server] : undefined);
  const acc = $derived(given ?? (server ? claude.accountOf(server) : null));
  const share = $derived(server ? acc?.hosts.find((x) => x.server === server) : undefined);
  const now = $derived(claude.now);
  const resets = $derived(acc ? claude.resetsOf(acc) : []);
  const five = $derived(resets.find((r) => r.kind === "5h"));
  const week = $derived(resets.find((r) => r.kind === "weekly"));
  const limit = $derived(acc?.limits.find((l) => (l.reset_ms ?? 0) > now || resets.some((r) => r.exact && r.source === l.text)));
  const official = $derived(acc ? claude.officialOf(acc) : []);
  /** The newest reading; without a Claude Code running for ten minutes nothing new comes. */
  const read = $derived(Math.max(0, ...official.map((o) => o.at)));
  const OLD = 10 * 60e3;
  let details = $state(false);
  const devices = $derived(acc?.hosts.filter((x) => x.week.messages > 0 || x.today.messages > 0) ?? []);
  const scopeNote = "Estimated from transcripts, at API list prices. Only Claude Code on the devices connected here is counted; use on claude.ai or other computers isn't, so the totals are a lower bound and differ from the usage page on claude.ai.";
  /** How fresh it is: the oldest read of its places, and what couldn't be read. */
  const places = $derived((acc?.hosts ?? []).map((x) => ({ id: x.server, ...claude.hosts[x.server] })));
  const reading = $derived(places.some((p) => p.sum?.behind));
  const oldest = $derived(Math.min(...places.map((p) => p.at ?? 0)));
  const bad = $derived(Object.entries(claude.hosts).filter(([, x]) => x.error).map(([id]) => label(id)));


  function frac(start: number | null, end: number, len: number) {
    const s = start ?? end - len;
    return Math.max(0, Math.min(1, (now - s) / (end - s)));
  }
</script>

{#if acc && (official.length || acc.week.messages > 0 || acc.limits.length || acc.block?.active)}
  <div class="cw" class:compact data-usage-account={acc.account?.uuid ?? ""} data-usage-host={server ?? ""}>
    <div class="scope" title={scopeNote}>
      <span class="who">{acc.account?.email || "Claude account"}</span>
      <span class="grow"></span>
      {#if read}<span class="devs" class:badp={now - read > OLD} data-official-at={read}>{now - read > OLD ? "Last updated" : "Updated"} {ago(now - read)}</span>{/if}
    </div>
    {#each [{ key: "5h", name: "5-hour window" }, { key: "weekly", name: "Weekly window" }] as w (w.key)}
      {@const o = official.find((x) => x.kind === w.key)}
      {#if o}
        <div class="win" data-official={w.key} title="Official: told to Claude Code on {label(o.server)}">
          <div class="row">
            <span class="name">{w.name}</span><span class="grow"></span>
            {#if o.over}<span class="none">ended {clock(o.end, now)}</span>{:else}<span class="reset">resets in <b>{countdown(o.end - now)}</b></span>{/if}
          </div>
          {#if o.over}
            <div class="row sub"><span class="none">Known again when Claude Code next answers</span></div>
          {:else}
            <div class="track" class:high={o.pct >= 80}><i style="width:{Math.min(100, o.pct)}%"></i></div>
            <div class="row sub"><span class="pct" data-official-pct={o.pct}>{Math.round(o.pct)}% used</span><span class="grow"></span><span class="at">{clock(o.end, now)}</span></div>
          {/if}
        </div>
      {/if}
    {/each}
    {#if !official.length}
      <div class="none" data-official-none>No official numbers yet: Claude Code hands them over through its status line, which isn't set up on these devices or hasn't run since.
        <button class="setup" onclick={() => openSettings("usage")}>Set it up in Settings</button></div>
    {/if}
    {#if limit}
      <div class="limit" title={limit.text}>
        <Icon name="warning" size={14} />
        <span>{limit.text.split("|")[0]}</span>
      </div>
    {/if}
    <button class="fold" aria-expanded={details} data-usage-details onclick={() => (details = !details)}>
      <Icon name={details ? "chevron-down" : "chevron-right"} size={12} /> Estimated from transcripts
    </button>
    {#if details}
    <div class="scope" data-usage-fresh>
      <span data-devices={acc.hosts.length}>{acc.hosts.length === 1 ? "1 device" : `${acc.hosts.length} devices`}</span>
      {#if reading}Reading the transcripts…{:else if oldest > 0}Updated {Math.max(0, now - oldest) < 60000 ? "just now" : `${Math.round((now - oldest) / 60000)} min ago`}{/if}
      {#if bad.length}<span class="grow"></span><span class="badp" title="Their Claude Code usage couldn't be read now; what was read before still counts">not read: {bad.join(", ")}</span>{/if}
    </div>
    {#each [{ r: five, name: "5-hour window", key: "5h" as const, len: 5 * 3600e3 }, { r: week, name: "Weekly window", key: "weekly" as const, len: 7 * 86400e3 }] as w (w.name)}
      {@const mine = share ? (w.key === "5h" ? share.block : share.weekly) : null}
      <div class="win" data-window={w.key}>
        <div class="row">
          <span class="name">{w.name}</span>
          {#if w.r}
            <span class="chip" class:exact={w.r.exact} title={w.r.exact ? `From Claude Code: ${w.r.source}` : "Estimated from message times on every connected device: a window starts with the first message after the last one ended."}
              >{w.r.exact ? "From Claude Code" : "Estimated"}</span
            >
          {/if}
          <span class="grow"></span>
          {#if w.r}<span class="reset" data-reset={w.r.end}>resets in <b>{countdown(w.r.end - now)}</b></span>{/if}
        </div>
        {#if w.r}
          <div class="track" title="{Math.round(frac(w.r.start, w.r.end, w.len) * 100)}% of the window has passed">
            <i style="width:{frac(w.r.start, w.r.end, w.len) * 100}%"></i>
          </div>
          <div class="row sub">
            {#if w.r.totals}
              <span data-tokens={tokensOf(w.r.totals)}>{fmtTokens(tokensOf(w.r.totals))} tokens</span><span class="sep">·</span><span data-cost={w.r.totals.cost.toFixed(4)}>{fmtCost(w.r.totals.cost)}</span>
            {:else}<span>—</span>{/if}
            <span class="grow"></span>
            <span class="at">{w.r.exact ? "" : "~"}{clock(w.r.end, now)}</span>
          </div>
          {#if mine && server && acc.hosts.length > 1 && w.r.totals}
            <div class="row mine" data-share={mine.cost.toFixed(4)}>
              <span class="dot"></span><span>{label(server)}</span><span class="grow"></span><span>{fmtCost(mine.cost)} of {fmtCost(w.r.totals.cost)}</span>
            </div>
          {/if}
        {:else}
          <div class="row sub"><span class="none">Not running — the next message starts one</span></div>
        {/if}
      </div>
    {/each}
    {#if !compact}
      <div class="win">
        <div class="row">
          <span class="name">Rolling 7 days</span>
          <span class="grow"></span>
          <span data-week-tokens={tokensOf(acc.week)}>{fmtTokens(tokensOf(acc.week))}</span><span class="sep">·</span><span>{fmtCost(acc.week.cost)}</span>
        </div>
      </div>
    {/if}
    <div class="today">
      <div class="tcol">
        <span class="name">Today</span>
        <span class="big" data-today-cost={acc.today.cost.toFixed(4)}>{fmtCost(acc.today.cost)}</span>
        <span class="small" data-today-tokens={tokensOf(acc.today)}>{fmtTokens(tokensOf(acc.today))} tokens · {acc.today.messages} replies</span>
      </div>
      <div class="hours" title="Estimated cost per hour, last 24 hours">
        <Spark values={acc.hours} bars color="var(--meter-claude)" width={compact ? 112 : 150} height={30} slots={24} />
      </div>
    </div>
    {#if !compact}
      <div class="split">
        <span>In {fmtTokens(acc.today.input)}</span><span>Out {fmtTokens(acc.today.output)}</span><span>Cache read {fmtTokens(acc.today.cache_read)}</span><span
          >Cache write {fmtTokens(acc.today.cache_write)}</span
        >
      </div>
      {#if devices.length}
        <div class="devices">
          <div class="row"><span class="name">By device</span><span class="grow"></span><span class="at">5h window · today · 7 days</span></div>
          {#each devices as d (d.server)}
            <div class="row dev" data-device={d.server}>
              <span class="dn">{label(d.server)}</span><span class="grow"></span>
              <span class="dv">{fmtCost(d.block.cost)}</span><span class="dv">{fmtCost(d.today.cost)}</span><span class="dv">{fmtCost(d.week.cost)}</span>
            </div>
          {/each}
        </div>
      {/if}
      <div class="note">{scopeNote}</div>
    {/if}
    {/if}
  </div>
{:else if h?.error || h?.sum?.error}
  <div class="cw empty">Claude Code usage: {h?.error ?? h?.sum?.error}</div>
{:else if h?.sum || given}
  <div class="cw empty">No Claude Code activity in the last two weeks</div>
{/if}

<style>
  .cw {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  .cw.empty {
    color: var(--text-3);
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
  .chip {
    padding: 0 var(--sp-3);
    border-radius: var(--r-full);
    font-size: 11px;
    line-height: 16px;
    color: var(--text-3);
    background: var(--fill-subtle-hover);
    border: 1px solid var(--stroke-divider);
  }
  .chip.exact {
    color: var(--meter-claude);
    border-color: color-mix(in srgb, var(--meter-claude) 40%, transparent);
    background: color-mix(in srgb, var(--meter-claude) 12%, transparent);
  }
  .reset {
    color: var(--text-3);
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
    background: linear-gradient(90deg, color-mix(in srgb, var(--meter-claude) 70%, transparent), var(--meter-claude));
    transition: width var(--dur-slow) var(--ease-out);
  }
  .sub {
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }
  .sep {
    color: var(--text-3);
  }
  .at,
  .none {
    color: var(--text-3);
  }
  .today {
    display: flex;
    align-items: flex-end;
    gap: var(--sp-5);
    padding-top: var(--sp-4);
    border-top: 1px solid var(--stroke-divider);
  }
  .tcol {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }
  .big {
    font-family: var(--font-display);
    font-size: var(--fs-subtitle);
    font-weight: var(--fw-semibold);
    color: var(--text-1);
    line-height: 22px;
    font-variant-numeric: tabular-nums;
  }
  .small {
    color: var(--text-3);
    white-space: nowrap;
  }
  .split {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2) var(--sp-5);
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .limit {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-md);
    color: var(--text-1);
    background: var(--warn-bg);
  }
  .limit :global(svg) {
    color: var(--dot-warn);
    flex: none;
  }
  .compact {
    gap: var(--sp-4);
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
  .pct {
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
  .track.high i {
    background: var(--dot-warn);
  }
  .setup {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent-text, var(--accent));
    font: inherit;
    cursor: default;
  }
  .setup:hover {
    text-decoration: underline;
  }
  .fold {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-2) 0;
    border: 0;
    background: none;
    color: var(--text-3);
    font: inherit;
    text-align: left;
    cursor: default;
  }
  .fold:hover {
    color: var(--text-1);
  }
  .badp {
    color: var(--warn);
  }
  .mine {
    color: var(--text-3);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    gap: var(--sp-2);
  }
  .mine .dot {
    width: 6px;
    height: 6px;
    border-radius: var(--r-full);
    background: var(--meter-claude);
  }
  .devices {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding-top: var(--sp-4);
    border-top: 1px solid var(--stroke-divider);
  }
  .dev {
    font-variant-numeric: tabular-nums;
  }
  .dn {
    color: var(--text-1);
  }
  .dv {
    min-width: 56px;
    text-align: right;
  }
  .note {
    color: var(--text-3);
    font-size: 11px;
  }
</style>
