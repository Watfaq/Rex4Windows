<script lang="ts">
  // The agent dashboard's "Needs you" tab (Ctrl+Shift+A): every program waiting
  // for you (or failed) on every connected server, with the end of its output
  // and quick replies typed into it (com.superlogical.terminal.write), so an
  // answer needs no tab switch.
  import Button from "./ui/Button.svelte";
  import EmptyState from "./ui/EmptyState.svelte";
  import Icon from "./ui/Icon.svelte";
  import ProgDot from "./StatusDot.svelte";
  import { status as progs, STATE_TEXT } from "./status.svelte";
  import { procs } from "./procinfo.svelte";
  import { tailText, lastLines, typeInto } from "./termText";

  type Props = {
    /** Shown (the dashboard is open on this tab): refreshes only then. */
    open: boolean;
    serverLabel: (server: string) => string;
    sessionLabel: (server: string, session: string) => string;
    blockLabel: (server: string, session: string, block: string) => string;
    onjump: (server: string, session: string, block: string) => void;
  };
  let { open, serverLabel, sessionLabel, blockLabel, onjump }: Props = $props();

  let showWorking = $state(false);
  let selKey = $state<string | null>(null);
  let preview = $state<string[]>([]);
  let previewFor = $state("");
  let reply = $state("");
  let sent = $state("");
  let error = $state("");
  let input = $state<HTMLInputElement>();

  const key = (r: { server: string; session: string; block: string }) => `${r.server}|${r.session}|${r.block}`;
  const RANK = { waiting: 0, failed: 1, working: 2, finished: 3, idle: 4 } as const;

  const items = $derived(
    progs
      .entries()
      .filter((e) => e.status.state === "waiting" || e.status.state === "failed" || (showWorking && e.status.state === "working"))
      .sort((a, b) => RANK[a.status.state] - RANK[b.status.state] || (b.status.since ?? 0) - (a.status.since ?? 0)),
  );
  const sel = $derived(items.find((r) => key(r) === selKey) ?? items[0] ?? null);

  const program = (r: { server: string; session: string; block: string; status: { app?: string } }) => {
    if (r.status.app) return r.status.app;
    const t = procs.title(r.server, r.session, r.block);
    return t ? t.split(" — ")[0] : "";
  };

  // The end of the selected pane's output: now, every 2.5 s, and right after a reply.
  let seq = 0;
  async function load() {
    const r = sel;
    if (!r) return;
    const my = ++seq;
    try {
      const text = await tailText(r.server, r.session, r.block, 16000);
      if (my !== seq) return;
      preview = lastLines(text, 60);
      previewFor = key(r);
      error = "";
    } catch (e) {
      if (my === seq) error = `${e}`;
    }
  }
  $effect(() => {
    if (!open || !sel) return;
    void key(sel);
    for (const e of items) if (!e.status.app) procs.ensure(e.server, e.session, e.block);
    load();
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  });
  let pre = $state<HTMLElement>();
  $effect(() => {
    void preview;
    if (pre) pre.scrollTop = pre.scrollHeight;
  });

  async function send(text: string, enter: boolean, what: string) {
    const r = sel;
    if (!r) return;
    try {
      await typeInto(r.server, r.session, r.block, text, enter);
      sent = `Sent ${what} to ${blockLabel(r.server, r.session, r.block)}`;
      setTimeout(() => sent.startsWith(`Sent ${what}`) && (sent = ""), 3000);
      setTimeout(load, 700);
    } catch (e) {
      error = `Couldn't send: ${e}`;
    }
  }
  function sendReply() {
    const t = reply;
    if (!t.trim()) return;
    reply = "";
    send(t, true, "your reply");
  }

  function pick(r: { server: string; session: string; block: string }) {
    selKey = key(r);
    preview = [];
    reply = "";
    input?.focus();
  }
  function go() {
    const r = sel;
    if (!r) return;
    onjump(r.server, r.session, r.block);
  }

  function listKey(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const i = sel ? items.findIndex((r) => key(r) === key(sel)) : -1;
    const n = items[Math.max(0, Math.min(items.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (n) pick(n);
  }

  const QUICK: { label: string; title: string; text: string; enter: boolean }[] = [
    { label: "Enter", title: "Press Enter (accept the highlighted choice)", text: "", enter: true },
    { label: "1", title: "Type 1 (Claude Code: Yes)", text: "1", enter: false },
    { label: "2", title: "Type 2 (Claude Code: Yes, and don't ask again)", text: "2", enter: false },
    { label: "3", title: "Type 3 (Claude Code: No, tell it what to do differently)", text: "3", enter: false },
    { label: "y ⏎", title: "Type y and Enter ([y/N] prompts)", text: "y", enter: true },
    { label: "Esc", title: "Press Escape", text: "\x1b", enter: false },
  ];

  // Self-test hooks.
  if (typeof window !== "undefined")
    (window as any).__rexInbox = {
      items: () => items.map((r) => ({ block: r.block, state: r.status.state })),
      selected: () => (sel ? sel.block : null),
      preview: () => preview.join("\n"),
      pick: (block: string) => {
        const r = items.find((x) => x.block === block);
        if (r) pick(r);
      },
      quick: (label: string) => {
        const q = QUICK.find((x) => x.label === label);
        if (q) return send(q.text, q.enter, q.label);
      },
      reply: (t: string) => ((reply = t), sendReply()),
      go,
    };
</script>

<div class="needs" data-needs-you>
  <div class="bar">
    <span class="sub">{items.filter((r) => r.status.state === "waiting").length} waiting · {items.filter((r) => r.status.state === "failed").length} failed</span>
    <span class="grow"></span>
    <label class="chk"><input type="checkbox" bind:checked={showWorking} /> Show working too</label>
  </div>
  {#if items.length}
    <div class="inbox">
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <ul class="list" role="listbox" aria-label="Agents" tabindex="-1" onkeydown={listKey}>
        {#each items as r (key(r))}
          <li>
            <button
              class="item"
              class:sel={sel && key(sel) === key(r)}
              role="option"
              aria-selected={!!sel && key(sel) === key(r)}
              data-inbox-block={r.block}
              onclick={() => pick(r)}
              ondblclick={() => (pick(r), go())}
            >
              <ProgDot state={r.status.state} detail={r.status.detail} />
              <span class="it-main">
                <span class="it-name">{program(r) || blockLabel(r.server, r.session, r.block)}</span>
                <span class="it-sub">{sessionLabel(r.server, r.session)} · {serverLabel(r.server)}</span>
                {#if r.status.detail}<span class="it-detail">{r.status.detail}</span>{/if}
              </span>
            </button>
          </li>
        {/each}
      </ul>
      <section class="detail">
        {#if sel}
          <header class="dh">
            <span class="dh-name">{program(sel) || blockLabel(sel.server, sel.session, sel.block)}</span>
            <span class="dh-state {sel.status.state}">{STATE_TEXT[sel.status.state]}</span>
            <span class="grow"></span>
            <Button size="sm" icon="open" onclick={go} data-inbox-go>Go to pane</Button>
          </header>
          <pre class="out" bind:this={pre} data-inbox-preview>{previewFor === key(sel) ? preview.join("\n") : "…"}</pre>
          {#if error}<div class="err">{error}</div>{/if}
          <div class="quick">
            {#each QUICK as q (q.label)}
              <button class="qk" title={q.title} data-quick={q.label} onclick={() => send(q.text, q.enter, q.label)}>{q.label}</button>
            {/each}
            <span class="sent" aria-live="polite">{sent}</span>
          </div>
          <form class="replyrow" onsubmit={(e) => (e.preventDefault(), sendReply())}>
            <input
              class="reply"
              bind:this={input}
              bind:value={reply}
              placeholder="Type a reply and press Enter"
              aria-label="Reply"
              spellcheck="false"
              onkeydown={(e) => (e.key === "ArrowDown" || e.key === "ArrowUp") && !reply && listKey(e)}
            />
            <Button variant="accent" size="sm" type="submit" disabled={!reply.trim()}>Send</Button>
          </form>
        {/if}
      </section>
    </div>
  {:else}
    <EmptyState icon="agents" title="Nothing is waiting for you" text="Programs that ask for input or fail, on every connected server, show up here." />
  {/if}
</div>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    margin-bottom: var(--sp-4);
  }
  .grow {
    flex: 1;
  }
  .sub {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .chk {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--text-2);
    font-size: var(--fs-caption);
  }
  .inbox {
    display: grid;
    grid-template-columns: 280px 1fr;
    gap: var(--sp-5);
    height: min(560px, calc(100vh - 220px));
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow: auto;
    border-right: 1px solid var(--stroke-divider);
    padding-right: var(--sp-3);
  }
  .item {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    width: 100%;
    padding: var(--sp-3) var(--sp-4);
    border: none;
    border-radius: var(--r-md);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    cursor: default;
  }
  .item :global(.st) {
    margin-top: 4px;
  }
  .item:hover {
    background: var(--fill-subtle-hover);
  }
  .item.sel {
    background: var(--fill-subtle-pressed, var(--fill-subtle-hover));
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .it-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .it-name {
    font-weight: var(--fw-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .it-sub,
  .it-detail {
    color: var(--text-3);
    font-size: var(--fs-caption);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .it-detail {
    color: var(--text-2);
  }
  .detail {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    gap: var(--sp-4);
  }
  .dh {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .dh-name {
    font-weight: var(--fw-semibold);
  }
  .dh-state {
    font-size: var(--fs-caption);
    color: var(--text-3);
  }
  .dh-state.waiting {
    color: var(--dot-warn);
  }
  .dh-state.failed {
    color: var(--dot-err);
  }
  .out {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: var(--sp-4) var(--sp-5);
    overflow: auto;
    border-radius: var(--r-md);
    border: 1px solid var(--stroke-card);
    background: var(--bg-card);
    color: var(--text-1);
    font: 12px / 1.4 var(--font-mono);
    white-space: pre-wrap;
    word-break: break-all;
  }
  .err {
    color: var(--err);
    font-size: var(--fs-caption);
  }
  .quick {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex-wrap: wrap;
  }
  .qk {
    min-width: 40px;
    height: 28px;
    padding: 0 var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    background: var(--fill-control);
    color: var(--text-1);
    font: var(--fs-caption) / 1 var(--font-mono);
    cursor: default;
  }
  .qk:hover {
    background: var(--fill-control-hover);
  }
  .sent {
    margin-left: var(--sp-3);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .replyrow {
    display: flex;
    gap: var(--sp-3);
  }
  .reply {
    flex: 1;
    height: 32px;
    padding: 0 var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--stroke-control-strong, var(--stroke-control));
    background: var(--fill-control);
    color: var(--text-1);
    outline: none;
  }
  .reply:focus {
    border-bottom: 2px solid var(--accent);
  }
</style>
