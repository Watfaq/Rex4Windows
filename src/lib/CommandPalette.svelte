<script lang="ts" module>
  /** One of the client's own actions, offered in the palette and declared to
   * the server in client.keymap so init.lua can bind keys to it. */
  export type ClientAction = {
    name: string;
    title: string;
    category: string;
    args?: Record<string, unknown>;
    keywords?: string;
    /** The app's own shortcut for it (shortcuts.ts form), shown beside the server's bindings. */
    keys?: string;
    run: () => unknown;
  };

  export type PaletteItem = {
    id: string;
    title: string;
    detail: string;
    category: string;
    keys: string[];
    kind: "client" | "lua" | "block" | "binding";
    run: (() => unknown) | null;
    why?: string;
  };

  /** Subsequence match; lower is better, null if it doesn't match. */
  export function fuzzy(q: string, text: string): number | null {
    q = q.toLowerCase().replace(/\s+/g, "");
    if (!q) return 0;
    const t = text.toLowerCase();
    let score = 0, ti = 0, last = -1;
    for (const ch of q) {
      const i = t.indexOf(ch, ti);
      if (i < 0) return null;
      score += i - (last + 1); // gaps cost
      if (i > 0 && /[\w]/.test(t[i - 1]) && last !== i - 1) score += 2; // not at a word start
      last = i;
      ti = i + 1;
    }
    return score + t.length * 0.01;
  }

  export function keyLabel(keys: string[]) {
    return keys
      .map((k) => k.split("+").map((p) => (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1))).join("+"))
      .join(" ");
  }

  const sameArgs = (a: unknown, b: unknown) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
</script>

<script lang="ts">
  // Ctrl+Shift+P: the client's actions, the server's actions (init.lua's
  // rex.action and block actions) and key bindings, from client.keymap.
  import { onMount, tick } from "svelte";
  import { rex } from "./rex";
  import { procs } from "./procinfo.svelte";
  import { OPEN_ACTIONS } from "./openRequest";

  type Props = {
    server: string | null;
    sessionId: string | null;
    blockId: string | null;
    actions: ClientAction[];
    onstatus?: (msg: string) => void;
    /** Other servers an action may call with rex.server(name) (client.action `servers`). */
    otherServers?: { name: string; id: string }[];
  };
  let { server, sessionId, blockId, actions, onstatus, otherServers }: Props = $props();

  let open = $state(false);
  let query = $state("");
  let selected = $state(0);
  let keymap = $state<any>(null);
  let loadError = $state("");
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLElement>();
  let loadedFor = "";

  export async function show() {
    open = true;
    query = "";
    selected = 0;
    await tick();
    input?.focus();
    await load(true);
  }
  export function hide() {
    open = false;
  }
  export function isOpen() {
    return open;
  }
  export function getItems() {
    return items;
  }
  export function setQuery(q: string) {
    query = q;
    selected = 0;
  }
  export function filtered() {
    return shown;
  }

  /** client.keymap, declaring our actions so bindings to them are checked. */
  export async function load(force = false) {
    if (!server) return;
    const key = `${server}`;
    if (!force && keymap && loadedFor === key) return;
    loadError = "";
    try {
      const seen = new Set<string>();
      keymap = await rex.call(server, "client.keymap", {
        actions: actions
          .filter((a) => !seen.has(a.name) && seen.add(a.name))
          .map((a) => ({ name: a.name, kind: "client", title: a.title, category: a.category, keywords: a.keywords }))
          // Done for other clients (rex open), not from the palette: OpenRequests.svelte.
          .concat(OPEN_ACTIONS.some((n) => seen.has(n)) ? [] : OPEN_ACTIONS.map((name) => ({ name, kind: "client", title: "Open URL or file", category: "Client", keywords: "rex open" }))),
      });
      loadedFor = key;
    } catch (e) {
      loadError = `client.keymap: ${e}`;
      keymap = null;
    }
  }

  /** The config path with the user's home shortened to ~ (it is often shown in screenshots). */
  const configPath = $derived.by(() => {
    const path: string = keymap?.config?.path ?? "";
    const home = server && sessionId && blockId ? procs.get(server, sessionId, blockId)?.home : undefined;
    if (!home || !path.toLowerCase().startsWith(home.toLowerCase())) return path;
    const rest = path.slice(home.length);
    return rest === "" || rest[0] === "\\" || rest[0] === "/" ? "~" + rest : path;
  });

  const items = $derived.by<PaletteItem[]>(() => {
    const bindings: any[] = keymap?.bindings ?? [];
    const keysFor = (name: string, args?: unknown, loose = false) =>
      bindings
        .filter((b) => b.action === name && !b.mode && (loose || sameArgs(b.args, args)))
        .map((b) => keyLabel(b.keys ?? []));
    const out: PaletteItem[] = [];
    const used = new Set<any>();
    for (const a of actions) {
      for (const b of bindings) if (b.action === a.name && sameArgs(b.args, a.args)) used.add(b);
      out.push({
        id: `client:${a.name}:${JSON.stringify(a.args ?? {})}`,
        title: a.title,
        detail: a.name,
        category: a.category,
        keys: a.keys ? [a.keys, ...keysFor(a.name, a.args)] : keysFor(a.name, a.args),
        kind: "client",
        run: a.run,
      });
    }
    for (const a of keymap?.actions ?? []) {
      // Block methods have no title: bindable, but not for menus.
      if (!a.title) continue;
      const needsBlock = a.kind === "block";
      for (const b of bindings) if (b.action === a.name) used.add(b);
      out.push({
        id: `server:${a.name}`,
        title: a.title,
        detail: [a.name, a.source].filter(Boolean).join(" · "),
        category: a.category ?? "Actions",
        keys: keysFor(a.name, undefined, true),
        kind: a.kind === "lua" ? "lua" : "block",
        run: needsBlock && !sessionId ? null : () => runServer(a.name),
        why: needsBlock && !sessionId ? "Open a session first" : undefined,
      });
    }
    // Bindings to anything else: Lua functions, client actions we don't have.
    for (const b of bindings) {
      if (used.has(b)) continue;
      const fwd = b.action === "client.key.forward";
      const known = keymap?.actions?.some((a: any) => a.name === b.action);
      out.push({
        id: `binding:${(b.keys ?? []).join(" ")}:${b.mode ?? ""}:${b.action}`,
        title: fwd ? `Lua key function` : b.action,
        detail: [b.args ? JSON.stringify(b.args) : "", b.mode ? `mode ${b.mode}` : "", b.source].filter(Boolean).join(" · "),
        category: "Key bindings",
        keys: [keyLabel(b.keys ?? [])],
        kind: "binding",
        run: known && !b.mode ? () => runServer(b.action, b.args) : null,
        why: fwd ? "Runs when you press the key" : b.mode ? "Mode binding" : known ? undefined : "Not available in this client",
      });
    }
    return out;
  });

  const shown = $derived.by(() => {
    const scored: { item: PaletteItem; s: number }[] = [];
    for (const item of items) {
      const s = fuzzy(query, `${item.title} ${item.category} ${item.detail} ${item.keys.join(" ")}`);
      const t = fuzzy(query, item.title);
      if (s !== null) scored.push({ item, s: t !== null ? t : s + 50 });
    }
    if (query.trim()) scored.sort((a, b) => a.s - b.s);
    return scored.map((x) => x.item);
  });

  /** client.action, then the client actions it queued with rex.client.queue. */
  export async function runServer(action: string, args?: unknown) {
    if (!server) return;
    const r = await rex.call(server, "client.action", {
      action,
      ...(args ? { args } : {}),
      origin: "palette",
      ...(sessionId ? { session_id: sessionId } : {}),
      ...(sessionId && blockId ? { block_id: blockId } : {}),
      // Other connected servers, for rex.server(name) (answered in ClientRequests.svelte).
      ...(otherServers?.length ? { servers: otherServers } : {}),
    });
    for (const ca of r?.client_actions ?? []) {
      const mine = actions.find((a) => a.name === ca.action && sameArgs(a.args, ca.args)) ?? actions.find((a) => a.name === ca.action);
      await mine?.run();
    }
    return r;
  }

  async function runItem(item: PaletteItem | undefined) {
    if (!item?.run) return;
    open = false;
    try {
      await item.run();
    } catch (e) {
      onstatus?.(`${item.title}: ${e}`);
    }
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      open = false;
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      selected = Math.min(selected + 1, shown.length - 1);
      scrollSel();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      selected = Math.max(selected - 1, 0);
      scrollSel();
    } else if (e.key === "Enter") {
      e.preventDefault();
      runItem(shown[selected]);
    }
  }
  function scrollSel() {
    tick().then(() => list?.querySelector(".sel")?.scrollIntoView({ block: "nearest" }));
  }

  onMount(() => {
    // Capture phase, so the key never reaches xterm and the server.
    const onWinKey = (e: KeyboardEvent) => {
      if (e.type === "keydown" && e.ctrlKey && e.shiftKey && !e.altKey && e.code === "KeyP") {
        e.preventDefault();
        e.stopPropagation();
        open ? (open = false) : show();
      }
    };
    window.addEventListener("keydown", onWinKey, true);
    return () => window.removeEventListener("keydown", onWinKey, true);
  });

  // A different server means a different keymap.
  $effect(() => {
    if (server !== loadedFor) keymap = null;
  });
</script>

{#if open}
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="backdrop" onmousedown={() => (open = false)}>
    <div class="palette" onmousedown={(e) => e.stopPropagation()}>
      <input
        bind:this={input}
        bind:value={query}
        oninput={() => (selected = 0)}
        onkeydown={onkey}
        placeholder="Type an action or a key"
        spellcheck="false"
      />
      {#if loadError}<div class="err">{loadError}</div>{/if}
      <div class="list" bind:this={list}>
        {#each shown as item, i (item.id)}
          <button
            class="item"
            class:sel={i === selected}
            class:disabled={!item.run}
            title={item.why ?? item.detail}
            onmousemove={() => (selected = i)}
            onclick={() => runItem(item)}
          >
            <span class="cat">{item.category}:</span>
            <span class="title">{item.title}</span>
            <span class="detail">{item.why ?? item.detail}</span>
            <span class="keys">
              {#each item.keys.slice(0, 2) as k}<kbd>{k}</kbd>{/each}
            </span>
          </button>
        {:else}
          <div class="empty">No matching actions</div>
        {/each}
      </div>
      <div class="foot">
        {#if keymap?.config}Keys and actions from {keymap.config.exists ? configPath :"built-in defaults (no init.lua)"}{:else if server}Loading keymap…{:else}No server{/if}
      </div>
    </div>
  </div>
{/if}

<style>
.backdrop {
    position: fixed;
    inset: 0;
    z-index: 2000;
    background: transparent;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    animation: rex-fade-in var(--dur-fast) var(--ease-std);
  }
  .palette {
    margin-top: 56px;
    width: min(640px, 90vw);
    max-height: 70vh;
    display: flex;
    flex-direction: column;
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    color: var(--text-1);
    background: var(--bg-flyout);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-dialog);
    overflow: hidden;
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  input {
    flex: none;
    height: 32px;
    box-sizing: border-box;
    margin: var(--sp-4);
    padding: 0 var(--sp-5);
    font: inherit;
    font-size: var(--fs-body);
    color: var(--text-1);
    background: var(--fill-input-focus);
    border: 1px solid var(--stroke-control);
    border-bottom: 1px solid var(--accent);
    border-radius: var(--r-sm);
    box-shadow: inset 0 -1px 0 var(--accent);
    outline: none;
  }
  input::placeholder {
    color: var(--text-3);
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: auto;
    padding: 0 var(--sp-2) var(--sp-2);
  }
  .item {
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    height: 32px;
    padding: 0 var(--sp-5);
    text-align: left;
    font: inherit;
    color: var(--text-1);
    background: transparent;
    border: none;
    border-radius: var(--r-sm);
    cursor: default;
  }
  .item.sel {
    background: var(--fill-selected);
  }
  .item.sel::before {
    content: "";
    position: absolute;
    left: 0;
    top: 50%;
    width: 3px;
    height: 16px;
    margin-top: -8px;
    border-radius: 2px;
    background: var(--accent);
  }
  .item.disabled {
    color: var(--text-disabled);
  }
  .item.disabled .cat,
  .item.disabled .detail {
    color: var(--text-disabled);
  }
  .cat {
    color: var(--text-3);
    white-space: nowrap;
  }
  .title {
    white-space: nowrap;
  }
  .detail {
    flex: 1;
    min-width: 0;
    color: var(--text-3);
    font-size: var(--fs-caption);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .keys {
    display: flex;
    gap: var(--sp-2);
  }
  kbd {
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    line-height: 18px;
    color: var(--text-3);
    background: var(--fill-control);
    border: 1px solid var(--stroke-control);
    border-radius: var(--r-sm);
    padding: 0 var(--sp-3);
    white-space: nowrap;
  }
  .empty,
  .err,
  .foot {
    padding: var(--sp-4) var(--sp-5);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .err {
    color: var(--err);
  }
  .foot {
    flex: none;
    border-top: 1px solid var(--stroke-divider);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
