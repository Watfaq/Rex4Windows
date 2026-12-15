<script lang="ts">
  // One Claude account's quota in the sidebar, above the bottom bar: how much of
  // the 5-hour and the weekly window is used and when each resets, the official
  // numbers as Claude Code was told them (claude.officialOf). The quota is the
  // account's, so this is shown once, not under each server. Hover or click for the detail.
  import { tick } from "svelte";
  import Icon from "../ui/Icon.svelte";
  import ClaudeWindows from "./ClaudeWindows.svelte";
  import { popover } from "../ui/popover.svelte";
  import { claude, type AccountUsage } from "./claude.svelte";
  import { ago, countdown } from "./format";

  type Props = { acc: AccountUsage; label: (id: string) => string; ondashboard?: () => void };
  let { acc, label, ondashboard }: Props = $props();

  const now = $derived(claude.now);
  const official = $derived(claude.officialOf(acc));
  const read = $derived(Math.max(0, ...official.map((o) => o.at)));
  const old = $derived(now - read > 10 * 60e3);
  let open = $state(false);
  let root = $state<HTMLElement>();
  let card = $state<HTMLElement>();
  let pos = $state({ left: 0, top: 0 });
  let enterT: ReturnType<typeof setTimeout> | null = null;
  let leaveT: ReturnType<typeof setTimeout> | null = null;
  popover(() => open, () => (open = false), () => root);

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
    pos = { left: (aside?.right ?? a.right) + 6, top: Math.max(8, Math.min(a.bottom - hgt + 10, window.innerHeight - hgt - 8)) };
  }
  $effect(() => {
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
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="am" bind:this={root} onmouseenter={enter} onmouseleave={leave} data-account-meter={acc.account?.uuid ?? ""}>
  <button class="line" class:open aria-expanded={open} aria-label="Claude usage" onclick={() => (open ? (open = false) : show())}
    title="Claude account{acc.account?.email ? ` ${acc.account.email}` : ''}: official usage{read ? `, updated ${ago(now - read)}` : ' not known yet'}">
    {#each [{ key: "5h", name: "5h" }, { key: "weekly", name: "Week" }] as w, i (w.key)}
      {@const o = official.find((x) => x.kind === w.key)}
      {#if o || !i}
        <span class="r" class:w={i > 0}>
          {#if !i}<Icon name="spark" size={12} />{/if}
          <span class="k">{w.name}</span>
          {#if o && !o.over}
            <span class="c" data-line-pct={o.pct}>{Math.round(o.pct)}%</span>
            <span class="grow"></span>
            <span class="t">resets <b>{countdown(o.end - now)}</b></span>
          {:else}
            <span class="grow"></span><span class="t">{o ? "new window" : "not known yet"}</span>
          {/if}
        </span>
      {/if}
    {/each}
    {#if read && old}<span class="r w"><span class="t" data-line-old>updated {ago(now - read)}</span></span>{/if}
  </button>
  {#if open}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="card" role="dialog" aria-label="Claude usage" bind:this={card} style="left:{pos.left}px;top:{pos.top}px" data-account-card>
      <header>
        <Icon name="spark" size={14} />
        <strong>Claude Code</strong>
        <span class="grow"></span>
        <span class="os">account-wide</span>
      </header>
      <section><ClaudeWindows acc={acc} compact {label} /></section>
      <footer>
        <span></span>
        <span class="grow"></span>
        {#if ondashboard}<button class="link" onclick={() => ((open = false), ondashboard?.())}>Agents &amp; usage <Icon name="chevron-right" size={12} /></button>{/if}
      </footer>
    </div>
  {/if}
</div>

<style>
  .am {
    position: relative;
    margin: 0 var(--sp-1) var(--sp-2);
  }
  .line {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 1px;
    width: 100%;
    padding: var(--sp-2) var(--sp-4);
    border: 1px solid var(--stroke-divider);
    border-radius: var(--r-md);
    background: transparent;
    color: var(--meter-claude);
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
  .r {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    height: 18px;
    white-space: nowrap;
  }
  .r.w {
    padding-left: 14px;
  }
  .k {
    font-size: 10px;
    letter-spacing: 0.02em;
  }
  .c {
    margin-left: var(--sp-2);
    color: var(--text-2);
  }
  .t {
    color: var(--text-3);
  }
  .t b {
    font-weight: var(--fw-semibold);
    color: var(--text-2);
  }
  .grow {
    flex: 1;
  }
  header :global(svg) {
    color: var(--meter-claude);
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
  section {
    padding: var(--sp-5) 0 var(--sp-4);
    margin-top: var(--sp-4);
    border-top: 1px solid var(--stroke-divider);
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
