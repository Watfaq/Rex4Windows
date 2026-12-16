<script lang="ts">
  // Agent dashboard: every program that reported a status (OSC 7501
  // program_status / program_status_changed, or exited) on every connected
  // server and session, most urgent first. Click a row to go to its pane.
  import Dialog from "./ui/Dialog.svelte";
  import Segmented from "./ui/Segmented.svelte";
  import EmptyState from "./ui/EmptyState.svelte";
  import ProgDot from "./StatusDot.svelte";
  import { status as progs, STATE_TEXT, type ProgState } from "./status.svelte";
  import { procs } from "./procinfo.svelte";
  import Icon from "./ui/Icon.svelte";
  import ClaudeWindows from "./usage/ClaudeWindows.svelte";
  import AgentInbox from "./AgentInbox.svelte";
  import KindIcon from "./ui/KindIcon.svelte";
  import { blockKind } from "./progKinds.svelte";
  import { AGENTS, type Agent } from "./agents";
  import { USAGE, paneUse } from "./usage/all";
  import { claude, placeName } from "./usage/claude.svelte";
  import CodexWindows from "./usage/CodexWindows.svelte";
  import { codex, planName, windowName } from "./usage/codex.svelte";
  import { add, groupUsage, zero, type UGroup, type URow } from "./usage/group";
  import { resources } from "./usage/resources.svelte";
  import { paneIndex } from "./usage/panes.svelte";
  import { clock, costOr, costOrTokens, countdown, fmtBytes, fmtCost, fmtPct, fmtTokens, tokensOf } from "./usage/format";
  import type { Totals } from "./usage/sessions";

  type Props = {
    open: boolean;
    serverLabel: (server: string) => string;
    sessionLabel: (server: string, session: string) => string;
    blockLabel: (server: string, session: string, block: string) => string;
    onjump: (server: string, session: string, block: string) => void;
    /** The tab: "attention" (Needs you) has each one's output and replies. */
    filter?: Filter;
  };
  type Filter = "all" | "attention" | "active" | "usage";
  let { open = $bindable(), serverLabel, sessionLabel, blockLabel, onjump, filter = $bindable("all") }: Props = $props();
  let now = $state(Date.now());

  $effect(() => {
    if (!open) return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 5000);
    return () => clearInterval(t);
  });

  // Per-pane CPU and memory, and Claude Code and Codex usage, while the dashboard is open.
  $effect(() => {
    if (!open) return;
    const un = resources.want("*");
    claude.kick();
    codex.kick();
    for (const id of Object.keys(claude.hosts)) if (!placeName(id)) paneIndex.refresh(id, 5000);
    return un;
  });

  const paneRes = (server: string, session: string, block: string) =>
    resources.hosts[server]?.panes.find((p) => p.session === session && p.block === block);

  const CODEX = { brand: "codex", title: "Codex" };
  /** Each agent's sessions of the last days on every host, with the pane each runs in. */
  const tables = $derived(
    USAGE.map((u) => {
      const rows = u.rows;
      return { agent: AGENTS[u.agent], hosts: u.used, rows, groups: groupUsage(rows) };
    }),
  );
  const codexRows = $derived(tables.find((t) => t.agent.id === "codex")!.rows);
  const anyCodex = $derived(!!codex.newest || codexRows.length > 0);
  const manyHosts = $derived(new Set(tables.flatMap((t) => t.hosts)).size > 1);
  const anyUsage = $derived(anyCodex || tables.some((t) => t.hosts.length));
  const NO_PRICE = "no price";
  /** Where the numbers come from, under each agent's table. */
  const FINE: Record<Agent["id"], string> = {
    claude:
      "Tokens from Claude Code's transcripts (~/.claude/projects) on each host, counted once per reply. The 5-hour and weekly windows belong to the Claude account, so hosts signed in to the same account are merged; Claude Code used on claude.ai or on computers not connected here isn't counted. Costs are estimates at API list prices; a subscription is billed differently. Windows are estimated from message times unless Claude Code wrote a limit message with the reset time.",
    codex:
      "Tokens from Codex's session files (~/.codex/sessions) on each host, Codex's own count. The limits are the plan's official numbers, as of Codex's last reply. Costs are estimates at OpenAI's API list prices (Standard rates, December 2026), “no price” for a model that isn't in that list; a ChatGPT plan is billed differently.",
  };

  // What is unfolded: a project group is open unless closed; its Others row and the top-level Others start folded.
  const OPEN_KEY = "rex4w.usageOpen";
  let unfold = $state<Record<string, boolean>>((() => {
    try {
      return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}");
    } catch {
      return {};
    }
  })());
  const isOpen = (k: string, dflt: boolean) => unfold[k] ?? dflt;
  function toggle(k: string, dflt: boolean) {
    unfold[k] = !isOpen(k, dflt);
    localStorage.setItem(OPEN_KEY, JSON.stringify(unfold));
  }
  const pct = (x: number) => (x >= 0.995 ? "100%" : x < 0.001 ? "<0.1%" : x < 0.1 ? `${(x * 100).toFixed(1)}%` : `${Math.round(x * 100)}%`);

  const project = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || cwd;

  const ORDER: Record<ProgState, number> = { waiting: 0, failed: 1, working: 2, finished: 3, idle: 4 };

  const rows = $derived.by(() => {
    const all = progs.entries().map((e) => ({
      ...e,
      program: e.status.app || procName(e.server, e.session, e.block),
      sessionName: sessionLabel(e.server, e.session),
      host: serverLabel(e.server),
      pane: blockLabel(e.server, e.session, e.block),
    }));
    const keep = (s: ProgState) =>
      filter === "all" ? true : filter === "attention" ? s === "waiting" || s === "failed" : s === "waiting" || s === "failed" || s === "working";
    return all
      .filter((r) => keep(r.status.state))
      .sort((a, b) => ORDER[a.status.state] - ORDER[b.status.state] || (b.status.since ?? 0) - (a.status.since ?? 0));
  });

  const counts = $derived.by(() => {
    const c: Record<ProgState, number> = { waiting: 0, failed: 0, working: 0, finished: 0, idle: 0 };
    for (const e of progs.entries()) c[e.status.state]++;
    return c;
  });

  // Load the foreground program of rows whose program didn't name itself.
  $effect(() => {
    if (!open) return;
    for (const e of progs.entries()) if (!e.status.app) procs.ensure(e.server, e.session, e.block);
  });

  function procName(server: string, session: string, block: string) {
    const t = procs.title(server, session, block);
    return t ? t.split(" — ")[0] : "";
  }

  function ago(t: number | undefined) {
    if (!t) return "";
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h ${m % 60}m`;
    return `${Math.floor(h / 24)}d`;
  }

  function go(r: { server: string; session: string; block: string }) {
    open = false;
    onjump(r.server, r.session, r.block);
  }
</script>

{#snippet urow(u: URow)}
            <tr
              class="row"
              class:nopane={!u.pane}
              data-usage-session={u.s.id}
              data-pane={u.pane?.block ?? ""}
              tabindex={u.pane ? 0 : -1}
              title={u.pane ? `Go to ${sessionLabel(u.server, u.pane.session)} › ${blockLabel(u.server, u.pane.session, u.pane.block)}` : `${u.s.cwd}\nNot running in a pane`}
              onclick={() => u.pane && go({ server: u.server, ...u.pane })}
              onkeydown={(e) => u.pane && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go({ server: u.server, ...u.pane }))}
            >
              <td class="prog">
                {#if u.pane}<span class="pk"><KindIcon kind={blockKind(u.server, u.pane.session, u.pane.block)} size={14} />{blockLabel(u.server, u.pane.session, u.pane.block)}</span><span class="pane">{sessionLabel(u.server, u.pane.session)}</span>{:else}<span class="dim">—</span>{/if}
              </td>
              <td title={u.s.cwd}>{project(u.s.cwd)}{#if manyHosts}<span class="sub">{serverLabel(u.server)}</span>{/if}</td>
              <td class="dim">{u.s.model.replace(/^claude-/, "")}</td>
              <td class="r num">{fmtTokens(u.s.totals.input)}</td>
              <td class="r num">{fmtTokens(u.s.totals.output)}</td>
              <td class="r num">{fmtTokens(u.s.totals.cache_read)}</td>
              <td class="r num">{fmtTokens(u.s.totals.cache_write)}</td>
              <td class="r num">{costOr(u.s.today, NO_PRICE)}</td>
              <td class="r num strong" data-cost={u.s.totals.cost.toFixed(4)} title="{fmtTokens(tokensOf(u.s.totals))} tokens">{costOr(u.s.totals, NO_PRICE)}</td>
              <td class="r dim">{clock(u.s.last, claude.now)}</td>
            </tr>
{/snippet}

{#snippet group(g: UGroup, parent: string, pre: string)}
  {@const k = pre + parent + g.key}
  {@const opn = isOpen(k, !g.groups && !parent)}
  <tr class="ghead" class:nested={!!parent} data-usage-group={g.groups ? "others" : g.label} data-open={opn} tabindex="0" onclick={() => toggle(k, !g.groups && !parent)} onkeydown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(k, !g.groups && !parent))}>
    <td colspan="2" title={g.dir}>
      <span class="chev" class:open={opn}><Icon name="chevron-right" size={12} /></span><b>{g.label}</b>
      {#if g.groups}<span class="sub">{g.groups.length} projects, each under 1%</span>{:else}<span class="sub">{g.shown.length + g.folded.length} {g.shown.length + g.folded.length === 1 ? "session" : "sessions"}{#if manyHosts} · {serverLabel(g.server)}{/if}</span>{/if}
    </td>
    <td class="dim r">{pct(g.share)}</td>
    <td class="r num">{fmtTokens(g.total.input)}</td>
    <td class="r num">{fmtTokens(g.total.output)}</td>
    <td class="r num">{fmtTokens(g.total.cache_read)}</td>
    <td class="r num">{fmtTokens(g.total.cache_write)}</td>
    <td></td>
    <td class="r num strong" data-group-cost={g.total.cost.toFixed(4)}>{costOr(g.total, NO_PRICE)}</td>
    <td></td>
  </tr>
  {#if opn}
    {#if g.groups}
      {#each g.groups as c (c.key)}{@render group(c, "others/", pre)}{/each}
    {:else}
      {#each g.shown as u (`${u.server}|${u.s.id}`)}{@render urow(u)}{/each}
      {#if g.folded.length}
        {@const fk = k + "/others"}
        {#if isOpen(fk, false)}
          {#each g.folded as u (`${u.server}|${u.s.id}`)}{@render urow(u)}{/each}
        {/if}
        <tr class="gmore" data-usage-more={g.folded.length} data-open={isOpen(fk, false)} tabindex="0" onclick={() => toggle(fk, false)} onkeydown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(fk, false))}>
          <td colspan="8">{isOpen(fk, false) ? "Fold" : "Others"} ({g.folded.length} sessions, {pct(g.total.cost ? g.foldedTotal.cost / g.total.cost : tokensOf(g.foldedTotal) / (tokensOf(g.total) || 1))})</td>
          <td class="r num">{costOr(g.foldedTotal, NO_PRICE)}</td>
          <td></td>
        </tr>
      {/if}
    {/if}
  {/if}
{/snippet}

{#snippet models(agent: Agent, days: number, list: { model: string; totals: Totals }[], rows: URow[])}
  {@const size = (t: Totals) => (list.some((m) => m.totals.cost) ? t.cost : tokensOf(t))}
  {@const most = Math.max(...list.map((m) => size(m.totals)), 1e-9)}
  <div class="hostcard {agent.id}" data-usage-models={agent.id}>
    <div class="hc-title">{agent.short} models <span class="hc-sub">last {days} days</span></div>
    <ul class="models">
      {#each list as m (m.model)}
        <li>
          <div class="mrow"><span class="mn">{m.model.replace(/^claude-/, "").replace(/-\d{8}$/, "") || "—"}</span><span class="grow"></span><b>{costOr(m.totals, NO_PRICE)}</b></div>
          <div class="mbar"><i style="width:{(size(m.totals) / most) * 100}%"></i></div>
          <div class="msub">
            {fmtTokens(tokensOf(m.totals))} tokens · in {fmtTokens(m.totals.input)} · out {fmtTokens(m.totals.output)} · cache {fmtTokens(m.totals.cache_read + m.totals.cache_write)}
          </div>
        </li>
      {/each}
    </ul>
    <div class="hc-title top">Sessions</div>
    <div class="kpis">
      <div><b>{rows.filter((r) => r.s.last >= claude.now - 86400e3).length}</b><span>active today</span></div>
      <div><b>{rows.filter((r) => r.pane).length}</b><span>in panes now</span></div>
      <div><b>{list.reduce((n, m) => n + m.totals.messages, 0)}</b><span>replies, {days} days</span></div>
    </div>
  </div>
{/snippet}

<Dialog bind:open title="Agents" width={920}>
  <div class="bar">
    <Segmented
      label="Show"
      bind:value={filter}
      options={[
        { value: "all", label: "All" },
        { value: "attention", label: "Needs you" },
        { value: "active", label: "Active" },
        { value: "usage", label: "Usage" },
      ]}
    />
    <span class="grow"></span>
    <span class="count waiting" title="waiting for input">{counts.waiting} waiting</span>
    <span class="count failed" title="failed">{counts.failed} failed</span>
    <span class="count" title="working">{counts.working} working</span>
    <span class="count" title="finished">{counts.finished} finished</span>
  </div>
  {#if (claude.live.length || anyCodex) && filter !== "usage"}
    <div class="strip">
      {#each claude.live as acc (acc.account?.uuid ?? "")}
        {@const rs = claude.resetsOf(acc)}
        {@const five = rs.find((r) => r.kind === "5h")}
        {@const week = rs.find((r) => r.kind === "weekly")}
        <button class="hostu" onclick={() => (filter = "usage")} title="Claude usage of {acc.account?.email || 'your account'}, from {acc.hosts.length} connected device{acc.hosts.length === 1 ? '' : 's'}">
          <Icon name="spark" size={14} />
          <span class="hn">{acc.account?.email || "Claude account"}</span>
          <span class="kv"><span>Today</span><b>{fmtCost(acc.today.cost)}</b></span>
          {#if five}<span class="kv"><span>5h {five.exact ? "" : "est."}</span><b>{countdown(five.end - claude.now)}</b></span>{/if}
          {#if week}<span class="kv"><span>Week {week.exact ? "" : "est."}</span><b>{countdown(week.end - claude.now)}</b></span>{/if}
        </button>
      {/each}
      {#if anyCodex}
        {@const n = codex.newest}
        <button class="hostu codex" data-codex-strip onclick={() => (filter = "usage")} title="Codex's usage of the ChatGPT plan, as Codex reports it">
          <KindIcon kind={CODEX} size={14} />
          <span class="hn">{n ? planName(n.r.plan) : "Codex"}</span>
          <span class="kv"><span>Today</span><b>{costOrTokens(codexRows.reduce((t, r) => add(t, r.s.today), zero()))}</b></span>
          {#each n?.r.windows ?? [] as w, i (i)}
            {#if w.resets_at === null || w.resets_at > claude.now}<span class="kv"><span>{windowName(w.window_minutes)}</span><b>{Math.round(w.used_percent)}%{w.resets_at !== null ? ` · ${countdown(w.resets_at - claude.now)}` : ""}</b></span>{/if}
          {/each}
        </button>
      {/if}
    </div>
  {/if}
  {#if filter === "usage"}
    {#if anyUsage}
      <!-- Both agents' limits first, side by side; then their models; then the sessions. -->
      <div class="hosts" data-usage-cards>
        {#each claude.live as acc (acc.account?.uuid ?? "")}
          <div class="hostcard">
            <div class="hc-title"><Icon name="spark" size={14} /> Claude account <span class="hc-sub">Claude Code on the devices connected here</span></div>
            <ClaudeWindows {acc} label={(id) => (id === "shell:test" ? "devbox" : serverLabel(id))} />
          </div>
        {/each}
        {#if anyCodex}
        <div class="hostcard codex" data-usage-codex>
          <div class="hc-title"><KindIcon kind={CODEX} size={14} /> Codex <span class="hc-sub">the ChatGPT plan, as Codex reports it</span></div>
          {#if codex.newest}<CodexWindows label={serverLabel} />{:else}<span class="dim">No limits reported in the last 8 days</span>{/if}
        </div>
        {/if}
        {#each claude.live as acc (acc.account?.uuid ?? "")}
          {@render models(AGENTS.claude, 7, acc.models.map((m) => ({ model: m.model, totals: m.week })), tables[0].rows.filter((r) => acc.hosts.some((h) => h.server === r.server)))}
        {/each}
        {#if anyCodex}{@render models(AGENTS.codex, 8, codex.models, codexRows)}{/if}
      </div>
    {/if}
    {#each tables as t (t.agent.id)}
      {#if t.hosts.length || (t.agent.id === "codex" && anyCodex)}
        <div class="hc-title tt {t.agent.id}"><KindIcon kind={{ brand: t.agent.id, title: t.agent.name }} size={14} /> {t.agent.name} sessions</div>
        {#if t.rows.length}
          <table class="agents usage" data-usage-table={t.agent.id}>
            <thead>
              <tr><th>Pane</th><th>Project</th><th>Model</th><th class="r">Input</th><th class="r">Output</th><th class="r">Cache rd</th><th class="r">Cache wr</th><th class="r">Today</th><th class="r">Session</th><th class="r">Last</th></tr>
            </thead>
            <tbody>
              {#each t.groups as g (g.key)}
                {@render group(g, "", t.agent.id === "claude" ? "" : `${t.agent.id}:`)}
              {/each}
            </tbody>
          </table>
        {/if}
        <p class="fine">{FINE[t.agent.id]}</p>
      {/if}
    {/each}
    {#if !anyUsage}
      <EmptyState icon="spark" title="No Claude Code or Codex usage found" text="Usage is read from their session files on this PC and on ssh and WSL servers." />
    {/if}
  {:else if filter === "attention"}
    <AgentInbox {open} {serverLabel} {sessionLabel} {blockLabel} onjump={(server, session, block) => go({ server, session, block })} />
  {:else if rows.length}
    <table class="agents">
      <thead>
        <tr><th></th><th>Program</th><th>State</th><th>Detail</th><th>Session</th><th>Host</th><th class="r">CPU · RAM</th><th class="r" title="Estimated cost of the session">Usage</th><th class="r">Since</th></tr>
      </thead>
      <tbody>
        {#each rows as r (`${r.server}|${r.session}|${r.block}`)}
          {@const pr = paneRes(r.server, r.session, r.block)}
          {@const u = paneUse(r.server, r.session, r.block)}
          <tr
            class="row {r.status.state}"
            data-row-state={r.status.state}
            data-block={r.block}
            tabindex="0"
            title="Go to {r.sessionName} › {r.pane}"
            onclick={() => go(r)}
            onkeydown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go(r))}
          >
            <td class="dot"><ProgDot state={r.status.state} detail={r.status.detail} /></td>
            <td class="prog"><span class="pk"><KindIcon kind={blockKind(r.server, r.session, r.block)} size={14} />{r.program || "—"}</span><span class="pane">{r.pane}</span></td>
            <td class="state">{STATE_TEXT[r.status.state]}</td>
            <td class="detail">{r.status.detail}</td>
            <td>{r.sessionName}</td>
            <td class="dim">{r.host}</td>
            <td class="r dim num">{pr ? `${fmtPct(pr.cpu)} · ${fmtBytes(pr.mem)}` : ""}</td>
            <td class="r num" title={u ? `${fmtTokens(tokensOf(u.s.totals))} tokens this session` : ""}>{u ? costOrTokens(u.s.totals) : ""}</td>
            <td class="r dim">{ago(r.status.since)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <EmptyState
      icon="agents"
      title={filter === "all" ? "No program has reported a status" : "Nothing here right now"}
      text="Programs report working, waiting for input, done or failed with OSC 7501. They show up here from every connected server."
    />
  {/if}
</Dialog>

<style>
  .pk {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .pk :global(.ki) {
    color: var(--text-2);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    margin-bottom: var(--sp-5);
  }
  .grow {
    flex: 1;
  }
  .count {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .count.waiting {
    color: var(--dot-warn);
  }
  .count.failed {
    color: var(--dot-err);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-body);
  }
  th {
    text-align: left;
    font-weight: var(--fw-regular);
    font-size: var(--fs-caption);
    color: var(--text-3);
    padding: var(--sp-2) var(--sp-4);
    border-bottom: 1px solid var(--stroke-divider);
  }
  td {
    padding: var(--sp-3) var(--sp-4);
    vertical-align: middle;
    border-bottom: 1px solid var(--stroke-divider);
    max-width: 280px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  tr.row {
    cursor: default;
    transition: background var(--dur-fast) var(--ease-std);
  }
  tr.row:hover {
    background: var(--fill-subtle-hover);
  }
  tr.row:focus-visible {
    outline: 2px solid var(--stroke-focus);
    outline-offset: -2px;
  }
  td.dot {
    width: 14px;
    padding-right: 0;
  }
  .prog {
    font-weight: var(--fw-semibold);
  }
  .prog .pane {
    margin-left: var(--sp-4);
    font-weight: var(--fw-regular);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .waiting .state {
    color: var(--dot-warn);
  }
  .failed .state {
    color: var(--dot-err);
  }
  .detail {
    color: var(--text-2);
  }
  .dim {
    color: var(--text-3);
  }
  .r {
    text-align: right;
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .strong {
    font-weight: var(--fw-semibold);
  }
  tr.nopane {
    color: var(--text-2);
  }
  .strip {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-4);
    margin-bottom: var(--sp-5);
  }
  .hostu {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-5);
    height: 32px;
    padding: 0 var(--sp-5);
    border-radius: var(--r-md);
    border: 1px solid var(--stroke-card);
    background: var(--bg-card);
    color: var(--text-2);
    font-size: var(--fs-caption);
    cursor: default;
    transition: background var(--dur-fast) var(--ease-std);
  }
  .hostu:hover {
    background: var(--fill-subtle-hover);
  }
  .hostu :global(svg) {
    color: var(--meter-claude);
  }
  .hc-title.tt {
    margin: var(--sp-6) 0 var(--sp-3);
  }
  .hn {
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
  .kv {
    display: inline-flex;
    gap: var(--sp-2);
    font-variant-numeric: tabular-nums;
  }
  .kv span {
    color: var(--text-3);
  }
  .kv b {
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
  .hosts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-5);
    margin-bottom: var(--sp-6);
  }
  .hostcard {
    padding: var(--sp-5) var(--sp-6);
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-card);
    background: var(--bg-card);
    box-shadow: var(--shadow-card);
  }
  .hc-title {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-5);
    font-weight: var(--fw-semibold);
  }
  .hc-title :global(svg) {
    color: var(--meter-claude);
  }
  .hostu.codex :global(svg),
  .codex .hc-title :global(svg),
  .hc-title.codex :global(svg) {
    color: var(--meter-codex);
  }
  .hostcard.codex .mbar i {
    background: var(--meter-codex);
  }
  table.usage td {
    max-width: 150px;
  }
  table.usage td,
  table.usage th {
    padding-inline: var(--sp-3);
  }
  table.usage th {
    white-space: nowrap;
  }
  .sub {
    margin-left: var(--sp-4);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .hc-sub {
    font-weight: var(--fw-regular);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .hc-title.top {
    margin-top: var(--sp-6);
    padding-top: var(--sp-5);
    border-top: 1px solid var(--stroke-divider);
  }
  .models {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
    font-size: var(--fs-caption);
  }
  .mrow {
    display: flex;
    align-items: center;
  }
  .mn {
    color: var(--text-1);
  }
  .mrow b {
    font-weight: var(--fw-semibold);
    font-variant-numeric: tabular-nums;
  }
  .mbar {
    height: 4px;
    margin: var(--sp-2) 0;
    border-radius: var(--r-full);
    background: var(--meter-track);
    overflow: hidden;
  }
  .mbar i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--meter-claude);
  }
  .msub {
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .kpis {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-4);
  }
  .kpis div {
    display: flex;
    flex-direction: column;
  }
  .kpis b {
    font-family: var(--font-display);
    font-size: var(--fs-subtitle);
    font-weight: var(--fw-semibold);
    line-height: 22px;
  }
  .kpis span {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .fine {
    margin: var(--sp-5) 0 0;
    color: var(--text-3);
    font-size: var(--fs-caption);
    line-height: 16px;
  }
  tr.ghead {
    cursor: pointer;
    background: var(--fill-subtle-hover);
  }
  tr.ghead td {
    color: var(--text-1);
  }
  tr.ghead.nested td:first-child {
    padding-left: var(--sp-8);
  }
  tr.ghead .sub {
    margin-left: var(--sp-3);
  }
  tr.ghead .chev {
    display: inline-flex;
    margin-right: var(--sp-2);
    transition: transform var(--dur-fast);
  }
  tr.ghead .chev.open {
    transform: rotate(90deg);
  }
  tr.gmore {
    cursor: pointer;
    color: var(--text-3);
  }
  tr.gmore td:first-child {
    padding-left: var(--sp-8);
  }
  tr.gmore:hover {
    color: var(--text-1);
  }
</style>
