<script lang="ts">
  // The usage line under a server in the sidebar: CPU and memory meters (the
  // Claude quota is per account, so it is shown once: AccountMeter). Hover (or click)
  // opens a card with the detail: CPU history, memory, the busiest panes and
  // what Claude Code and Codex used in them.
  import { tick } from "svelte";
  import Icon from "../ui/Icon.svelte";
  import Spark from "./Spark.svelte";
  import { popover } from "../ui/popover.svelte";
  import { resources, HISTORY } from "./resources.svelte";
  import KindIcon from "../ui/KindIcon.svelte";
  import { claude } from "./claude.svelte";
  import { codex } from "./codex.svelte";
  import { serverUse } from "./all";
  import { paneIndex } from "./panes.svelte";
  import { costOrTokens, fmtBytes, fmtPct, fmtTokens, tokensOf } from "./format";
  import type { ServerInfo } from "../rex";

  type Props = { server: ServerInfo; ondashboard?: () => void; onjump?: (session: string, block: string) => void };
  let { server, ondashboard, onjump }: Props = $props();

  const h = $derived(resources.hosts[server.id]);
  const res = $derived(h?.res);
  const memPct = $derived(res && res.mem_total ? (res.mem_used / res.mem_total) * 100 : null);
  const now = $derived(claude.now);
  let open = $state(false);
  const uses = $derived(open ? serverUse(server.id) : {});

  let root = $state<HTMLElement>();
  let card = $state<HTMLElement>();
  let pos = $state({ left: 0, top: 0 });
  let enterT: ReturnType<typeof setTimeout> | null = null;
  let leaveT: ReturnType<typeof setTimeout> | null = null;
  popover(() => open, () => (open = false), () => root);

  $effect(() => {
    if (!open) return;
    paneIndex.stale(server.id);
    const un = resources.want(server.id);
    claude.refresh(server.id);
    codex.refresh(server.id).catch(() => {});
    return un;
  });

  async function show() {
    if (open) return;
    open = true;
    await place();
  }

  async function place() {
    await tick();
    const a = root?.getBoundingClientRect();
    if (!a) return;
    const aside = root?.closest("aside")?.getBoundingClientRect();
    const hgt = card?.offsetHeight ?? 360;
    pos = {
      left: (aside?.right ?? a.right) + 6,
      top: Math.max(8, Math.min(a.top - 10, window.innerHeight - hgt - 8)),
    };
  }

  $effect(() => {
    // Re-place when the card's content grows (data arriving).
    if (!open || !card) return;
    const ro = new ResizeObserver(() => place());
    ro.observe(card);
    return () => ro.disconnect();
  });

  function enter() {
    if (leaveT) clearTimeout(leaveT);
    leaveT = null;
    if (!open && !enterT) enterT = setTimeout(() => ((enterT = null), show()), 380);
  }
  function leave() {
    if (enterT) clearTimeout(enterT);
    enterT = null;
    if (open && !leaveT) leaveT = setTimeout(() => ((leaveT = null), (open = false)), 260);
  }

  const level = (p: number | null | undefined) => (p == null ? "" : p >= 90 ? "hot" : p >= 70 ? "warm" : "");

  const top = $derived(
    [...(h?.panes ?? [])].sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0) || b.mem - a.mem).slice(0, 6),
  );
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="um" bind:this={root} onmouseenter={enter} onmouseleave={leave} data-meter={server.id}>
  <button class="line" class:open aria-expanded={open} aria-label="Usage of {server.label}" onclick={() => (open ? (open = false) : show())}>
    <span class="r1">
      {#if res}
        <span class="m {level(res.cpu)}" title="CPU">
          <span class="k">CPU</span>
          <span class="bar"><i style="width:{Math.min(100, res.cpu ?? 0)}%"></i></span>
          <span class="v" data-cpu={res.cpu ?? ""}>{fmtPct(res.cpu)}</span>
        </span>
        <span class="m mem {level(memPct)}" title="Memory {fmtBytes(res.mem_used)} of {fmtBytes(res.mem_total)}">
          <span class="k">RAM</span>
          <span class="bar"><i style="width:{memPct ?? 0}%"></i></span>
          <span class="v" data-mem={res.mem_used}>{fmtPct(memPct)}</span>
        </span>
      {:else if h?.error}
        <span class="m err" title={h.error}>Usage unavailable</span>
      {:else}
        <span class="m wait">Reading usage…</span>
      {/if}
    </span>
  </button>

  {#if open}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="card" role="dialog" aria-label="{server.label} usage" bind:this={card} style="left:{pos.left}px;top:{pos.top}px" data-usage-card={server.id}>
      <header>
        <strong>{server.label}</strong>
        {#if res}<span class="os">{res.os}{res.cores ? ` · ${res.cores} cores` : ""}{res.approx ? " · approximate" : ""}</span>{/if}
        <span class="grow"></span>
        <span class="live" title="Updates every 3 seconds while the window is visible"><i></i>Live</span>
      </header>
      {#if res}
        <section class="two">
          <div class="stat">
            <div class="label"><span class="sw cpu"></span>CPU</div>
            <div class="num">{fmtPct(res.cpu)}</div>
            <Spark values={h?.cpu ?? []} max={100} color="var(--accent)" width={140} height={34} slots={Math.min(HISTORY, Math.max(20, h?.cpu.length ?? 0))} fill />
            <div class="foot">{res.load ? `Load ${res.load.map((x) => x.toFixed(2)).join(" ")}` : `${res.cores} logical processors`}</div>
          </div>
          <div class="stat">
            <div class="label"><span class="sw mem"></span>Memory</div>
            <div class="num">{fmtBytes(res.mem_used)}<small>&nbsp;/ {fmtBytes(res.mem_total)}</small></div>
            <Spark values={h?.mem ?? []} max={100} color="var(--meter-mem)" width={140} height={34} slots={Math.min(HISTORY, Math.max(20, h?.mem.length ?? 0))} fill />
            <div class="foot">{fmtPct(memPct)} in use</div>
          </div>
        </section>
      {:else if h?.error}
        <section class="note">CPU and memory: {h.error}</section>
      {/if}
      {#if top.length}
        <section>
          <div class="title">Busiest panes</div>
          <ul class="panes">
            {#each top as p (p.block)}
              {@const u = uses[`${server.id}|${p.session}|${p.block}`]}
              <li>
                <button onclick={() => ((open = false), onjump?.(p.session, p.block))} title="Go to {p.sessionLabel} › {p.label} · {p.count} process{p.count === 1 ? '' : 'es'}">
                  <span class="pn">{p.sessionLabel} <span class="chev">›</span> {p.label}</span>
                  {#if u}<span class="pc {u.agent.id}" data-use-pane={u.s.id} title="{u.agent.name}: {fmtTokens(tokensOf(u.s.today))} tokens today, {fmtTokens(tokensOf(u.s.totals))} in this session">{#if u.agent.id === "claude"}<Icon name="spark" size={11} />{:else}<KindIcon kind={{ brand: u.agent.id, title: u.agent.name }} size={11} />{/if}{costOrTokens(u.s.today)}</span>{/if}
                  <span class="pv">{fmtPct(p.cpu, p.cpu != null && p.cpu < 10 ? 1 : 0)}</span>
                  <span class="pv mem">{fmtBytes(p.mem)}</span>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
      <footer>
        <span>Costs at API list prices</span>
        <span class="grow"></span>
        {#if ondashboard}<button class="link" onclick={() => ((open = false), ondashboard?.())}>Agents &amp; usage <Icon name="chevron-right" size={12} /></button>{/if}
      </footer>
    </div>
  {/if}
</div>

<style>
  .um {
    position: relative;
    margin: -4px var(--sp-1) var(--sp-3) 28px;
  }
  .line {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 1px;
    width: 100%;
    padding: 2px var(--sp-3);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-3);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    text-align: left;
    cursor: default;
    transition: background var(--dur-fast) var(--ease-std);
  }
  .line:hover,
  .line.open {
    background: var(--fill-subtle-hover);
  }
  .r1 {
    display: flex;
    align-items: center;
    gap: var(--sp-5);
    height: 18px;
    white-space: nowrap;
  }
  .m {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    white-space: nowrap;
  }
  .k {
    letter-spacing: 0.02em;
    font-size: 10px;
  }
  .bar {
    width: 22px;
    height: 4px;
    border-radius: var(--r-full);
    background: var(--meter-track);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--accent);
    border-radius: inherit;
    transition: width var(--dur-slow) var(--ease-out);
  }
  .mem .bar i {
    background: var(--meter-mem);
  }
  .warm .bar i {
    background: var(--dot-warn);
  }
  .hot .bar i {
    background: var(--dot-err);
  }
  .v {
    min-width: 24px;
    color: var(--text-2);
  }
  .err,
  .wait {
    color: var(--text-3);
  }

  .card {
    position: fixed;
    z-index: 1000;
    width: 320px;
    max-height: calc(100vh - 16px);
    overflow: auto;
    display: flex;
    flex-direction: column;
    padding: var(--sp-5) var(--sp-6) var(--sp-4);
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    color: var(--text-1);
    font-size: var(--fs-caption);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
    cursor: default;
  }
  header,
  footer {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  header strong {
    font-size: var(--fs-body);
    font-weight: var(--fw-semibold);
  }
  .os {
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .grow {
    flex: 1;
  }
  .live {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--text-3);
    font-size: 11px;
  }
  .live i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--dot-ok);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--dot-ok) 20%, transparent);
  }
  section {
    padding: var(--sp-5) 0;
    border-top: 1px solid var(--stroke-divider);
  }
  header + section {
    margin-top: var(--sp-4);
  }
  .two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-6);
  }
  .stat .label {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    color: var(--text-2);
  }
  .sw {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--accent);
  }
  .sw.mem {
    background: var(--meter-mem);
  }
  .num {
    margin: 2px 0 var(--sp-3);
    font-family: var(--font-display);
    font-size: 20px;
    line-height: 26px;
    font-weight: var(--fw-semibold);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .num small {
    font-size: var(--fs-caption);
    font-weight: var(--fw-regular);
    color: var(--text-3);
  }
  .foot {
    margin-top: var(--sp-2);
    color: var(--text-3);
    font-size: 11px;
    white-space: nowrap;
  }
  .title {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-4);
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
  .title :global(svg) {
    color: var(--meter-claude);
  }
  .panes {
    list-style: none;
    margin: 0 calc(-1 * var(--sp-3));
    padding: 0;
  }
  .panes button {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    width: 100%;
    height: 26px;
    padding: 0 var(--sp-3);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    font-size: var(--fs-caption);
    text-align: left;
    cursor: default;
    font-variant-numeric: tabular-nums;
  }
  .panes button:hover {
    background: var(--fill-subtle-hover);
  }
  .pn {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-1);
  }
  .chev {
    color: var(--text-3);
  }
  .pc {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: var(--meter-claude);
  }
  .pc.codex {
    color: var(--meter-codex);
  }
  .pv {
    width: 40px;
    text-align: right;
  }
  .pv.mem {
    width: 52px;
    color: var(--text-3);
  }
  .note {
    color: var(--text-3);
  }
  footer {
    padding-top: var(--sp-4);
    border-top: 1px solid var(--stroke-divider);
    color: var(--text-3);
    font-size: 11px;
  }
  .link {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 24px;
    padding: 0 var(--sp-3);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--accent);
    font-size: var(--fs-caption);
    cursor: default;
  }
  .link:hover {
    background: var(--fill-subtle-hover);
  }
</style>
