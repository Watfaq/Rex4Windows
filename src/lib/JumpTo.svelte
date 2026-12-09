<script lang="ts">
  // Jump to a session, tab or pane on any connected server by typing part of
  // its name. The names come from target.complete (labels, tab positions,
  // short IDs) on each server, matched here letter by letter in order; Enter
  // on text that matches nothing asks target.resolve, so an ID or exact label
  // still works.
  import Icon from "./ui/Icon.svelte";
  import type { IconName } from "./ui/icons";
  import { rex } from "./rex";

  type Props = {
    open: boolean;
    servers: string[];
    serverLabel: (server: string) => string;
    sessionLabel: (server: string, session: string) => string;
    blockLabel: (server: string, session: string, block: string) => string;
    onsession: (server: string, session: string) => void;
    onwindow: (server: string, session: string, window: string) => void;
    onblock: (server: string, session: string, block: string) => void;
  };
  let { open = $bindable(), servers, serverLabel, sessionLabel, blockLabel, onsession, onwindow, onblock }: Props = $props();

  type Target = { kind: string; session_id?: string; window_id?: string; block_id?: string; label: string; ordinal?: number; where?: string };
  type Item = { server: string; t: Target; name: string; sub: string; icon: IconName; id: string };

  let query = $state("");
  let items = $state<Item[]>([]);
  let sel = $state(0);
  let note = $state("");
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLElement>();

  const ORDER: Record<string, number> = { session: 0, window: 1, block: 2 };

  function toItem(server: string, t: Target): Item | null {
    if (!(t.kind in ORDER) || !t.session_id) return null;
    const host = servers.length > 1 ? ` · ${serverLabel(server)}` : "";
    const sname = sessionLabel(server, t.session_id);
    if (t.kind === "session")
      return { server, t, name: t.label || sname, sub: `Session${host}`, icon: "terminal", id: t.session_id };
    if (t.kind === "window")
      return { server, t, name: (t.label && !/^Window( [0-9a-f]{8})?$/.test(t.label) ? t.label : "") || `Tab ${t.ordinal ?? ""}`.trim(), sub: `Tab ${t.ordinal ?? ""} in ${sname}${host}`, icon: "window", id: t.window_id ?? "" };
    return {
      server,
      t,
      name: t.label || blockLabel(server, t.session_id, t.block_id ?? ""),
      sub: `Pane in ${sname}${t.where && !t.where.startsWith("window") ? ` (${t.where})` : ""}${host}`,
      icon: "layout",
      id: t.block_id ?? "",
    };
  }

  async function load() {
    note = "";
    const all: Item[] = [];
    const seen = new Set<string>();
    await Promise.all(
      servers.map(async (server) => {
        try {
          const r = await rex.call<{ completions: { value: string; form: string; target: Target }[] }>(server, "target.complete", {
            kinds: ["session", "window", "block"],
            prefix: "",
          });
          for (const c of r.completions ?? []) {
            const it = toItem(server, c.target);
            if (!it || seen.has(`${server}|${it.id}`)) continue;
            seen.add(`${server}|${it.id}`);
            all.push(it);
          }
        } catch (e) {
          note = `${serverLabel(server)}: ${e}`;
        }
      }),
    );
    items = all.sort((a, b) => ORDER[a.t.kind] - ORDER[b.t.kind] || a.name.localeCompare(b.name));
  }

  $effect(() => {
    if (!open) return;
    query = "";
    sel = 0;
    load();
    setTimeout(() => input?.focus(), 0);
  });

  /** Letters of `q` in order in `s`: a score (lower is better), or -1. */
  function score(s: string, q: string) {
    s = s.toLowerCase();
    if (!q) return 0;
    const at = s.indexOf(q);
    if (at >= 0) return at === 0 ? 0 : /[\s\-_/.]/.test(s[at - 1]) ? 1 : 2 + at / 100;
    let i = 0;
    let gaps = 0;
    for (const ch of q) {
      const j = s.indexOf(ch, i);
      if (j < 0) return -1;
      gaps += j - i;
      i = j + 1;
    }
    return 10 + gaps;
  }

  const shown = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return items
      .map((it) => {
        const a = score(it.name, q);
        const b = score(`${it.name} ${it.sub} ${it.id.slice(-6)}`, q);
        const s = a >= 0 ? a : b >= 0 ? b + 20 : -1;
        return { it, s };
      })
      .filter((x) => x.s >= 0)
      .sort((x, y) => x.s - y.s || ORDER[x.it.t.kind] - ORDER[y.it.t.kind] || x.it.name.localeCompare(y.it.name))
      .slice(0, 60)
      .map((x) => x.it);
  });
  $effect(() => {
    void query;
    sel = 0;
  });
  $effect(() => {
    list?.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
  });

  function pick(it: Item) {
    open = false;
    const t = it.t;
    if (t.kind === "session") onsession(it.server, t.session_id!);
    else if (t.kind === "window") onwindow(it.server, t.session_id!, t.window_id!);
    else onblock(it.server, t.session_id!, t.block_id!);
  }

  /** Nothing in the list: let the servers look the text up (a full ID, the end of an ID). */
  async function resolve() {
    const q = query.trim();
    if (!q) return;
    const found: Item[] = [];
    for (const server of servers) {
      try {
        const r = await rex.call<{ results: { status: string; target?: Target; candidates?: Target[] }[] }>(server, "target.resolve", {
          kinds: ["session", "window", "block"],
          queries: [q],
        });
        const res = r.results?.[0];
        for (const t of res?.status === "resolved" && res.target ? [res.target] : (res?.candidates ?? [])) {
          const it = toItem(server, t);
          if (it) found.push(it);
        }
      } catch {
        // Not on this server.
      }
    }
    if (found.length === 1) pick(found[0]);
    else if (found.length) {
      items = [...found, ...items.filter((x) => !found.some((f) => f.server === x.server && f.id === x.id))];
      note = "Several match: pick one";
    } else note = `Nothing is called “${q}”`;
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      open = false;
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = shown.length;
      if (n) sel = (sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (shown[sel]) pick(shown[sel]);
      else resolve();
    }
  }

  if (typeof window !== "undefined")
    (window as any).__rexJump = {
      ready: () => items.length,
      type: (q: string) => (query = q),
      shown: () => shown.map((x) => ({ kind: x.t.kind, name: x.name, id: x.id })),
      enter: () => (shown[sel] ? pick(shown[sel]) : resolve()),
      note: () => note,
    };
</script>

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="smoke" onmousedown={(e) => e.target === e.currentTarget && (open = false)}>
    <div class="box" role="dialog" aria-label="Jump to" tabindex="-1">
      <div class="q">
        <Icon name="arrow-right" size={16} />
        <input
          bind:this={input}
          bind:value={query}
          {onkeydown}
          placeholder="Jump to a session, tab or pane…"
          aria-label="Jump to"
          spellcheck="false"
          role="combobox"
          aria-expanded="true"
          aria-controls="jump-list"
        />
      </div>
      <ul class="list" id="jump-list" role="listbox" bind:this={list}>
        {#each shown as it, i (`${it.server}|${it.id}`)}
          <li>
            <button class="row" class:sel={i === sel} role="option" aria-selected={i === sel} data-jump={it.id} onmousemove={() => (sel = i)} onclick={() => pick(it)}>
              <span class="ic"><Icon name={it.icon} size={16} /></span>
              <span class="nm">{it.name}</span>
              <span class="sb">{it.sub}</span>
            </button>
          </li>
        {:else}
          <li class="empty">{items.length ? "Nothing matches: Enter looks it up as an ID" : "Loading…"}</li>
        {/each}
      </ul>
      {#if note}<div class="note">{note}</div>{/if}
    </div>
  </div>
{/if}

<style>
  .smoke {
    position: fixed;
    inset: 0;
    z-index: 5000;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 12vh;
    background: rgba(0, 0, 0, 0.18);
  }
  .box {
    width: min(620px, calc(100vw - 48px));
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    overflow: hidden;
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .q {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    height: 44px;
    padding: 0 var(--sp-5);
    border-bottom: 1px solid var(--stroke-divider);
    color: var(--text-3);
  }
  .q input {
    flex: 1;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text-1);
    font-size: var(--fs-body-lg, 15px);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 4px;
    max-height: min(420px, 60vh);
    overflow: auto;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    width: 100%;
    height: 34px;
    padding: 0 var(--sp-4);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    cursor: default;
  }
  .row.sel {
    background: var(--fill-subtle-hover);
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .ic {
    display: inline-flex;
    color: var(--text-2);
  }
  .nm {
    font-weight: var(--fw-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 50%;
  }
  .sb {
    flex: 1;
    min-width: 0;
    color: var(--text-3);
    font-size: var(--fs-caption);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .empty,
  .note {
    padding: var(--sp-4) var(--sp-5);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .note {
    border-top: 1px solid var(--stroke-divider);
  }
</style>
