<script lang="ts">
  // The agents' quotas in the sidebar, above the bottom bar, in one box: Claude's 5-hour and weekly
  // windows (the official numbers as Claude Code was told them, claude.officialOf) and, with
  // `codex`, Codex's plan windows (codex.svelte.ts). Each line has its agent's mark. The quotas
  // are the accounts', so this is shown once, not under each server. Hover or click for the
  // detail of both in one card.
  import { tick } from "svelte";
  import Icon from "../ui/Icon.svelte";
  import KindIcon from "../ui/KindIcon.svelte";
  import ClaudeWindows from "./ClaudeWindows.svelte";
  import CodexWindows from "./CodexWindows.svelte";
  import { popover } from "../ui/popover.svelte";
  import { claude, type AccountUsage } from "./claude.svelte";
  import { codex as codexStore, NO_5H, planName, weeklyOnly, windowName } from "./codex.svelte";
  import { ago, countdown } from "./format";

  type Props = { acc: AccountUsage | null; codex?: boolean; label: (id: string) => string; ondashboard?: () => void };
  let { acc, codex = false, label, ondashboard }: Props = $props();

  const CLAUDE = { brand: "claude", title: "Claude Code" };
  const CODEX = { brand: "codex", title: "Codex" };
  const now = $derived(claude.now);
  const official = $derived(acc ? claude.officialOf(acc) : []);
  const read = $derived(Math.max(0, ...official.map((o) => o.at)));
  const old = $derived(now - read > 10 * 60e3);
  const cx = $derived(codex ? codexStore.newest : null);
  const cxOld = $derived(!!cx && now - cx.r.at > 10 * 60e3);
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
  const tip = $derived(
    [
      acc ? `Claude account${acc.account?.email ? ` ${acc.account.email}` : ""}: official usage${read ? `, updated ${ago(now - read)}` : " not known yet"}` : "",
      cx ? `Codex (${planName(cx.r.plan)}): official usage, updated ${ago(now - cx.r.at)}${weeklyOnly(cx.r) ? `\n${NO_5H}` : ""}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
</script>

{#if acc || cx}
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="am" bind:this={root} onmouseenter={enter} onmouseleave={leave} data-account-meter={acc?.account?.uuid ?? ""}>
  <button class="line" class:open aria-expanded={open} aria-label="Usage" onclick={() => (open ? (open = false) : show())} title={tip}>
    {#if acc}
      {#each [{ key: "5h", name: "5h" }, { key: "weekly", name: "Week" }] as w, i (w.key)}
        {@const o = official.find((x) => x.kind === w.key)}
        {#if o || !i}
          <span class="r claude" class:w={i > 0}>
            {#if !i}<KindIcon kind={CLAUDE} size={12} />{/if}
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
    {/if}
    {#if cx}
      {#if acc}<span class="div"></span>{/if}
      {#each cx.r.windows as w, i (i)}
        {@const over = w.resets_at !== null && w.resets_at <= now}
        <span class="r codex" class:w={i > 0} data-codex-line={w.window_minutes}>
          {#if !i}<KindIcon kind={CODEX} size={12} />{/if}
          <span class="k">{windowName(w.window_minutes)}</span>
          {#if !over}
            <span class="c" data-codex-pct={w.used_percent}>{Math.round(w.used_percent)}%</span>
            <span class="grow"></span>
            {#if w.resets_at !== null}<span class="t">resets <b>{countdown(w.resets_at - now)}</b></span>{/if}
          {:else}
            <span class="grow"></span><span class="t">new window</span>
          {/if}
        </span>
      {/each}
      {#if cxOld}<span class="r w"><span class="t" data-codex-old>updated {ago(now - cx.r.at)}</span></span>{/if}
    {/if}
  </button>
  {#if open}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="card" role="dialog" aria-label="Usage" bind:this={card} style="left:{pos.left}px;top:{pos.top}px" data-account-card>
      {#if acc}
        <header>
          <KindIcon kind={CLAUDE} size={14} />
          <strong>Claude Code</strong>
          <span class="grow"></span>
          <span class="os">account-wide</span>
        </header>
        <section><ClaudeWindows acc={acc} compact {label} /></section>
      {/if}
      {#if cx}
        <header class:next={!!acc} data-codex-card>
          <KindIcon kind={CODEX} size={14} />
          <strong>Codex</strong>
          <span class="grow"></span>
          <span class="os">plan-wide</span>
        </header>
        <section><CodexWindows {label} /></section>
      {/if}
      <footer>
        <span></span>
        <span class="grow"></span>
        {#if ondashboard}<button class="link" onclick={() => ((open = false), ondashboard?.())}>Agents &amp; usage <Icon name="chevron-right" size={12} /></button>{/if}
      </footer>
    </div>
  {/if}
</div>
{/if}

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
    color: var(--text-2);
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
    padding-left: calc(12px + var(--sp-2));
  }
  .r.claude .k,
  .r.claude :global(svg) {
    color: var(--meter-claude);
  }
  .r.codex .k {
    color: var(--meter-codex);
  }
  .div {
    height: 1px;
    margin: 3px 0;
    background: var(--stroke-divider);
  }
  /* One width, so the percentages of every window are in one column. */
  .k {
    min-width: 26px;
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
  header.next {
    margin-top: var(--sp-2);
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
