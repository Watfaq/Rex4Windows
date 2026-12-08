<script lang="ts">
  // Run one init.lua action (client.action) on several servers at once and
  // show each server's result. Each run offers the other connected servers in
  // `servers`, so the action can also reach them with rex.server(name).
  import { rex, type ServerInfo } from "./rex";
  import { runAction } from "./orchestrate";
  import Dialog from "./ui/Dialog.svelte";
  import Button from "./ui/Button.svelte";
  import Icon from "./ui/Icon.svelte";

  let { servers }: { servers: ServerInfo[] } = $props();

  type Act = { name: string; title: string; description?: string; on: string[] };
  type Result = { state: "running" | "ok" | "error"; text: string; ms?: number; raw?: unknown };

  let open = $state(false);
  let loading = $state(false);
  let actions = $state<Act[]>([]);
  let action = $state("");
  let picked = $state<string[]>([]);
  let argsText = $state("");
  let argsError = $state("");
  let results = $state<Record<string, Result>>({});
  let running = $state(false);
  let loadErrors = $state<Record<string, string>>({});

  const connected = $derived(servers.filter((s) => s.status === "connected"));
  const label = (id: string) => servers.find((s) => s.id === id)?.label ?? id;
  const current = $derived(actions.find((a) => a.name === action));

  /** Open, optionally preselecting an action and servers. */
  export async function show(preset?: { action?: string; servers?: string[] }) {
    open = true;
    results = {};
    argsError = "";
    await load();
    if (preset?.action) action = preset.action;
    picked = preset?.servers ?? current?.on ?? [];
  }
  export const isOpen = () => open;
  export const snapshot = () => ({ open, action, picked: [...picked], actions: actions.map((a) => `${a.name}@${a.on.length}`), results: JSON.parse(JSON.stringify(results)) });
  export function choose(name: string, ids: string[]) {
    action = name;
    picked = ids;
  }

  /** init.lua actions of each connected server (client.keymap, kind lua). */
  async function load() {
    loading = true;
    loadErrors = {};
    const byName = new Map<string, Act>();
    await Promise.all(
      connected.map(async (s) => {
        try {
          const km = await rex.call(s.id, "client.keymap", {});
          for (const a of km?.actions ?? []) {
            if (a.kind !== "lua") continue;
            const e: Act = byName.get(a.name) ?? { name: a.name, title: a.title || a.name, description: a.description, on: [] };
            e.on.push(s.id);
            byName.set(a.name, e);
          }
        } catch (e) {
          loadErrors[s.id] = String(e);
        }
      }),
    );
    actions = [...byName.values()].sort((a, b) => b.on.length - a.on.length || a.title.localeCompare(b.title));
    if (!actions.find((a) => a.name === action)) action = actions[0]?.name ?? "";
    loading = false;
  }

  function selectAction(name: string) {
    action = name;
    picked = actions.find((a) => a.name === name)?.on ?? [];
    results = {};
  }

  function togglePick(id: string) {
    picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
  }

  function show1(v: unknown) {
    if (v === undefined || v === null) return "(no result)";
    return typeof v === "string" ? v : JSON.stringify(v, null, 2);
  }

  export async function run() {
    argsError = "";
    let args: Record<string, unknown> | null = null;
    if (argsText.trim()) {
      try {
        args = JSON.parse(argsText);
        if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("must be a JSON object");
      } catch (e) {
        argsError = `Arguments: ${e instanceof Error ? e.message : e}`;
        return;
      }
    }
    running = true;
    results = Object.fromEntries(picked.map((id) => [id, { state: "running", text: "Running…" } as Result]));
    await Promise.all(
      picked.map(async (id) => {
        const t0 = performance.now();
        try {
          const r = await runAction(servers, id, action, args);
          const queued = (r?.client_actions ?? []).map((c: any) => c.action);
          results[id] = {
            state: "ok",
            text: show1(r?.result) + (queued.length ? `\nqueued client actions (not run here): ${queued.join(", ")}` : ""),
            ms: Math.round(performance.now() - t0),
            raw: r?.result ?? null,
          };
        } catch (e) {
          results[id] = { state: "error", text: String(e).replace(/^.*?failed: /, ""), ms: Math.round(performance.now() - t0) };
        }
      }),
    );
    running = false;
    return JSON.parse(JSON.stringify(results));
  }
</script>

<Dialog bind:open title="Run an action on several servers" width={640}>
  <div class="multirun">
    {#if loading}
      <div class="dim">Reading each server's actions…</div>
    {:else if !actions.length}
      <div class="dim">None of the connected servers defines an action in init.lua (rex.action).</div>
    {:else}
      <label class="row">
        <span class="lbl">Action</span>
        <select value={action} onchange={(e) => selectAction(e.currentTarget.value)}>
          {#each actions as a (a.name)}
            <option value={a.name}>{a.title}{a.title !== a.name ? ` (${a.name})` : ""} · {a.on.length} server{a.on.length === 1 ? "" : "s"}</option>
          {/each}
        </select>
      </label>
      {#if current?.description}<div class="dim desc">{current.description}</div>{/if}
      <div class="row top">
        <span class="lbl">Servers</span>
        <div class="servers">
          {#each connected as s (s.id)}
            {@const has = !!current?.on.includes(s.id)}
            <button class="srv" class:sel={picked.includes(s.id)} data-server={s.id} onclick={() => togglePick(s.id)} title={has ? "" : "This server's init.lua doesn't define the action"}>
              <span class="check" class:on={picked.includes(s.id)}>{#if picked.includes(s.id)}<Icon name="success" size={12} />{/if}</span>
              <span class="name">{s.label}</span>
              {#if !has}<span class="dim">no such action</span>{/if}
              {#if results[s.id]}
                <span class="res {results[s.id].state}">
                  {results[s.id].state === "running" ? "…" : results[s.id].state === "ok" ? "OK" : "Failed"}{results[s.id].ms !== undefined ? ` · ${results[s.id].ms} ms` : ""}
                </span>
              {/if}
            </button>
            {#if results[s.id] && results[s.id].state !== "running"}
              <pre class="out {results[s.id].state}" data-result={s.id}>{results[s.id].text}</pre>
            {/if}
          {/each}
          {#each Object.entries(loadErrors) as [id, e] (id)}<div class="dim err">{label(id)}: {e}</div>{/each}
        </div>
      </div>
      <label class="row">
        <span class="lbl">Arguments</span>
        <input class="field" placeholder={'Optional JSON object, e.g. {"branch": "main"}'} bind:value={argsText} />
      </label>
      {#if argsError}<div class="err">{argsError}</div>{/if}
    {/if}
  </div>
  {#snippet footer()}
    <Button onclick={() => (open = false)}>Close</Button>
    <Button class="multirun-go" variant="accent" icon="servers" disabled={running || !action || !picked.length} onclick={run}>
      Run on {picked.length} server{picked.length === 1 ? "" : "s"}
    </Button>
  {/snippet}
</Dialog>

<style>
  .multirun {
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-5);
  }
  .row.top {
    align-items: flex-start;
  }
  .lbl {
    flex: none;
    width: 80px;
    color: var(--text-2);
  }
  .row.top .lbl {
    padding-top: 8px;
  }
  select,
  .field {
    flex: 1;
    min-width: 0;
    height: var(--control-h);
    box-sizing: border-box;
    padding: 0 var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    background: var(--fill-input);
    color: var(--text-1);
    outline: none;
  }
  .field:focus {
    background: var(--fill-input-focus);
    border-bottom: 2px solid var(--accent);
  }
  .desc {
    margin: -6px 0 0 calc(80px + var(--sp-5));
  }
  .servers {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .srv {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    height: 32px;
    padding: 0 var(--sp-4);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    cursor: default;
  }
  .srv:hover {
    background: var(--fill-subtle-hover);
  }
  .name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .check {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    flex: none;
    border-radius: 4px;
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--text-3);
  }
  .check.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .check.on :global(svg) {
    color: var(--bg-solid);
  }
  .res {
    font-size: var(--fs-caption);
    padding: 1px 8px;
    border-radius: 10px;
  }
  .res.ok {
    background: var(--ok-bg);
    color: var(--ok);
  }
  .res.error {
    background: var(--err-bg);
    color: var(--err);
  }
  .res.running {
    color: var(--text-2);
  }
  .out {
    margin: 0 0 var(--sp-3) 28px;
    padding: var(--sp-3) var(--sp-4);
    max-height: 160px;
    overflow: auto;
    border-radius: var(--r-sm);
    background: var(--bg-solid);
    border: 1px solid var(--stroke-card);
    font-size: var(--fs-caption);
    white-space: pre-wrap;
    word-break: break-word;
    user-select: text;
  }
  .out.error {
    border-left: 3px solid var(--err);
  }
  .dim {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .err {
    color: var(--err);
    font-size: var(--fs-caption);
  }
</style>
