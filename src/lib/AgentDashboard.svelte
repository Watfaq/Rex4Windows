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
  import { claude, placeName, type USession } from "./usage/claude.svelte";
  import { groupUsage, type UGroup, type URow } from "./usage/group";
  import { resources } from "./usage/resources.svelte";
  import { paneIndex } from "./usage/panes.svelte";
  import { clock, countdown, fmtBytes, fmtCost, fmtPct, fmtTokens, tokensOf } from "./usage/format";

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

  // Per-pane CPU and memory, and Claude Code usage, while the dashboard is open.
  $effect(() => {
    if (!open) return;
    const un = resources.want("*");
    claude.kick();
    for (const id of Object.keys(claude.hosts)) if (!placeName(id)) paneIndex.refresh(id, 5000);
    return un;
  });

  const usageHosts = $derived(Object.keys(claude.hosts).filter((id) => (claude.hosts[id].sum?.records ?? 0) > 0 || claude.hosts[id].sum?.limits.length));

  const paneRes = (server: string, session: string, block: string) =>
    resources.hosts[server]?.panes.find((p) => p.session === session && p.block === block);

  /** Claude Code sessions of the last 7 days on every host, with the pane each runs in. */
  const usageRows = $derived.by(() => {
    const out: { server: string; s: USession; pane: { session: string; block: string } | null }[] = [];
    for (const id of usageHosts) {
      const m = claude.matches(id);
      const byId = new Map<string, { session: string; block: string }>();
      for (const [key, us] of Object.entries(m)) {
        const [, session, block] = key.split("|");
        byId.set(us.id, { session, block });
      }
      for (const s of claude.hosts[id].sum?.sessions ?? []) out.push({ server: id, s, pane: byId.get(s.id) ?? null });
    }
    return out;
  });
  const usageGroups = $derived(groupUsage(usageRows));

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
              <td title={u.s.cwd}>{project(u.s.cwd)}{#if usageHosts.length > 1}<span class="sub">{serverLabel(u.server)}</span>{/if}</td>
              <td class="dim">{u.s.model.replace(/^claude-/, "")}</td>
              <td class="r num">{fmtTokens(u.s.totals.input)}</td>
              <td class="r num">{fmtTokens(u.s.totals.output)}</td>
              <td class="r num">{fmtTokens(u.s.totals.cache_read)}</td>
              <td class="r num">{fmtTokens(u.s.totals.cache_write)}</td>
              <td class="r num">{fmtCost(u.s.today.cost)}</td>
              <td class="r num strong" data-cost={u.s.totals.cost.toFixed(4)}>{fmtCost(u.s.totals.cost)}</td>
              <td class="r dim">{clock(u.s.last, claude.now)}</td>
            </tr>
{/snippet}

{#snippet group(g: UGroup, parent: string)}
  {@const k = parent + g.key}
  {@const opn = isOpen(k, !g.groups && !parent)}
  <tr class="ghead" class:nested={!!parent} data-usage-group={g.groups ? "others" : g.label} data-open={opn} tabindex="0" onclick={() => toggle(k, !g.groups && !parent)} onkeydown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(k, !g.groups && !parent))}>
    <td colspan="2" title={g.dir}>
      <span class="chev" class:open={opn}><Icon name="chevron-right" size={12} /></span><b>{g.label}</b>
      {#if g.groups}<span class="sub">{g.groups.length} projects, each under 1%</span>{:else}<span class="sub">{g.shown.length + g.folded.length} {g.shown.length + g.folded.length === 1 ? "session" : "sessions"}{#if usageHosts.length > 1} · {serverLabel(g.server)}{/if}</span>{/if}
    </td>
    <td class="dim r">{pct(g.share)}</td>
    <td class="r num">{fmtTokens(g.total.input)}</td>
    <td class="r num">{fmtTokens(g.total.output)}</td>
    <td class="r num">{fmtTokens(g.total.cache_read)}</td>
    <td class="r num">{fmtTokens(g.total.cache_write)}</td>
    <td></td>
    <td class="r num strong" data-group-cost={g.total.cost.toFixed(4)}>{fmtCost(g.total.cost)}</td>
    <td></td>
  </tr>
  {#if opn}
    {#if g.groups}
      {#each g.groups as c (c.key)}{@render group(c, "others/")}{/each}
    {:else}
      {#each g.shown as u (`${u.server}|${u.s.id}`)}{@render urow(u)}{/each}
      {#if g.folded.length}
        {@const fk = k + "/others"}
        {#if isOpen(fk, false)}
          {#each g.folded as u (`${u.server}|${u.s.id}`)}{@render urow(u)}{/each}
        {/if}
        <tr class="gmore" data-usage-more={g.folded.length} data-open={isOpen(fk, false)} tabindex="0" onclick={() => toggle(fk, false)} onkeydown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(fk, false))}>
          <td colspan="8">{isOpen(fk, false) ? "Fold" : "Others"} ({g.folded.length} sessions, {pct(g.foldedTotal.cost / (g.total.cost || 1e-12))})</td>
          <td class="r num">{fmtCost(g.foldedTotal.cost)}</td>
          <td></td>
        </tr>
      {/if}
    {/if}
  {/if}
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
  {#if claude.live.length && filter !== "usage"}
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
    </div>
  {/if}
  {#if filter === "usage"}
    {#if usageHosts.length}
      <div class="hosts">
        {#each claude.live as acc (acc.account?.uuid ?? "")}
          {@const maxCost = Math.max(...acc.models.map((m) => m.week.cost), 1e-9)}
          {@const sums = acc.hosts.map((x) => claude.hosts[x.server]?.sum).filter((x) => !!x)}
          <div class="hostcard">
            <div class="hc-title"><Icon name="spark" size={14} /> Claude account <span class="hc-sub">Claude Code on the devices connected here</span></div>
            <ClaudeWindows {acc} label={(id) => (id === "shell:test" ? "devbox" : serverLabel(id))} />
          </div>
          <div class="hostcard">
            <div class="hc-title">Models <span class="hc-sub">last 7 days</span></div>
            <ul class="models">
              {#each acc.models as m (m.model)}
                <li>
                  <div class="mrow"><span class="mn">{m.model.replace(/^claude-/, "").replace(/-\d{8}$/, "")}</span><span class="grow"></span><b>{fmtCost(m.week.cost)}</b></div>
                  <div class="mbar"><i style="width:{(m.week.cost / maxCost) * 100}%"></i></div>
                  <div class="msub">
                    {fmtTokens(tokensOf(m.week))} tokens · in {fmtTokens(m.week.input)} · out {fmtTokens(m.week.output)} · cache {fmtTokens(m.week.cache_read + m.week.cache_write)}
                  </div>
                </li>
              {/each}
            </ul>
            <div class="hc-title top">Sessions</div>
            <div class="kpis">
              <div><b>{sums.reduce((n, x) => n + x.sessions.filter((y) => y.last >= claude.now - 86400e3).length, 0)}</b><span>active today</span></div>
              <div><b>{acc.hosts.reduce((n, x) => n + Object.keys(claude.matches(x.server)).length, 0)}</b><span>in panes now</span></div>
              <div><b>{acc.week.messages}</b><span>replies, 7 days</span></div>
            </div>
          </div>
        {/each}
      </div>
      <table class="agents usage">
        <thead>
          <tr><th>Pane</th><th>Project</th><th>Model</th><th class="r">Input</th><th class="r">Output</th><th class="r">Cache rd</th><th class="r">Cache wr</th><th class="r">Today</th><th class="r">Session</th><th class="r">Last</th></tr>
        </thead>
        <tbody>
          {#each usageGroups as g (g.key)}
            {@render group(g, "")}
          {/each}
        </tbody>
      </table>
      <p class="fine">
        Tokens from Claude Code's transcripts (~/.claude/projects) on each host, counted once per reply. The 5-hour and weekly windows belong to
        the Claude account, so hosts signed in to the same account are merged; Claude Code used on claude.ai or on computers not connected here
        isn't counted. Costs are estimates at API list prices; a subscription is billed differently. Windows are estimated from message times
        unless Claude Code wrote a limit message with the reset time.
      </p>
    {:else}
      <EmptyState icon="spark" title="No Claude Code usage found" text="Usage is read from Claude Code's transcripts on this PC and on ssh and WSL servers." />
    {/if}
  {:else if filter === "attention"}
    <AgentInbox {open} {serverLabel} {sessionLabel} {blockLabel} onjump={(server, session, block) => go({ server, session, block })} />
  {:else if rows.length}
    <table class="agents">
      <thead>
        <tr><th></th><th>Program</th><th>State</th><th>Detail</th><th>Session</th><th>Host</th><th class="r">CPU · RAM</th><th class="r">Claude</th><th class="r">Since</th></tr>
      </thead>
      <tbody>
        {#each rows as r (`${r.server}|${r.session}|${r.block}`)}
          {@const pr = paneRes(r.server, r.session, r.block)}
          {@const cu = claude.pane(r.server, r.session, r.block)}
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
            <td class="r num" title={cu ? `${fmtTokens(tokensOf(cu.totals))} tokens this session` : ""}>{cu ? fmtCost(cu.totals.cost) : ""}</td>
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
  table.usage td {
    max-width: 190px;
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
