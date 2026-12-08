<script lang="ts">
  // Requests a server sends this client and waits on:
  //
  // - client_prompt_requested: an init.lua action called rex.ui.input / rex.ui.pick.
  //   Shown as a dialog; answered with client.reply {text} / {ids} / {cancelled}.
  //   Closed without answering on client_prompt_ended, when timeout_ms passes,
  //   or when the connection that received it drops.
  // - client_call_requested: an action this client started with client.action
  //   calls another server through rex.server(name). Forwarded there, and the
  //   outcome sent back with client.reply (orchestrate.ts).
  import { onMount, tick } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { rex, type ServerInfo } from "./rex";
  import { forwardCall } from "./orchestrate";
  import Dialog from "./ui/Dialog.svelte";
  import Button from "./ui/Button.svelte";
  import Icon from "./ui/Icon.svelte";
  import type { IconName } from "./ui/icons";

  type Item = { id: string; title: string; subtitle?: string; icon?: string; detail?: string; selected?: boolean };
  type Prompt = {
    kind: string;
    title: string;
    placeholder?: string;
    value?: string;
    confirm?: string;
    multiple?: boolean;
    allow_other?: boolean;
    items?: Item[] | null;
  };
  type Pending = { server: string; call_id: string; action?: string; prompt: Prompt; timer: ReturnType<typeof setTimeout> };

  let { servers }: { servers: () => ServerInfo[] } = $props();

  let queue = $state<Pending[]>([]);
  const cur = $derived(queue[0] ?? null);
  let open = $state(false);
  let text = $state("");
  let chosen = $state<string[]>([]);
  let error = $state("");
  let busy = $state(false);
  let field = $state<HTMLInputElement>();
  /** For self-tests: what happened to each request. */
  export const log: Record<string, unknown>[] = [];

  const ICON: Record<string, IconName> = {
    terminal: "terminal", server: "desktop", globe: "globe", link: "open", gear: "settings", plus: "add",
    clock: "history", document: "copy", code: "terminal", star: "success",
  };
  const iconOf = (n?: string): IconName => ICON[n ?? ""] ?? "chevron-right";

  const items = $derived(cur?.prompt.items ?? []);
  const isPick = $derived(cur?.prompt.kind === "pick");
  const filterOn = $derived(isPick && !cur?.prompt.multiple && (items.length > 7 || !!cur?.prompt.allow_other));
  const shown = $derived(
    filterOn && text
      ? items.filter((i) => `${i.title} ${i.subtitle ?? ""}`.toLowerCase().includes(text.toLowerCase()))
      : items,
  );

  // A new prompt at the front: reset the form.
  let shownId = "";
  $effect(() => {
    const p = cur;
    const id = p ? `${p.server}|${p.call_id}` : "";
    if (id === shownId) return;
    shownId = id;
    error = "";
    busy = false;
    if (!p) {
      open = false;
      return;
    }
    text = p.prompt.kind === "input" ? (p.prompt.value ?? "") : "";
    chosen = p.prompt.multiple ? (p.prompt.items ?? []).filter((i) => i.selected).map((i) => i.id) : [];
    open = true;
    tick().then(() =>
      setTimeout(() => {
        field?.focus();
        field?.select();
      }),
    );
  });

  function drop(server: string, call_id: string, why: string) {
    const i = queue.findIndex((p) => p.server === server && p.call_id === call_id);
    if (i < 0) return;
    clearTimeout(queue[i].timer);
    queue.splice(i, 1);
    log.push({ prompt: call_id, server, closed: why });
  }

  async function reply(result: unknown) {
    const p = cur;
    if (!p || busy) return;
    busy = true;
    error = "";
    try {
      await rex.call(p.server, "client.reply", { call_id: p.call_id, result });
      log.push({ prompt: p.call_id, server: p.server, answered: result });
      drop(p.server, p.call_id, "answered here");
    } catch (e) {
      const s = String(e);
      // not_found: it ended meanwhile (answered elsewhere, timed out).
      if (/not_found/.test(s)) drop(p.server, p.call_id, "gone");
      else {
        error = s.replace(/^.*?failed: /, "");
        log.push({ prompt: p.call_id, server: p.server, replyFailed: error });
        busy = false;
        open = true;
      }
    }
  }

  function submit() {
    const p = cur?.prompt;
    if (!p) return;
    if (p.kind === "input") return reply({ text });
    if (p.multiple) return reply({ ids: items.filter((i) => chosen.includes(i.id)).map((i) => i.id) });
    if (chosen.length) return reply({ ids: [chosen[0]] });
    if (p.allow_other) return reply({ text });
    if (shown.length === 1) return reply({ ids: [shown[0].id] });
    error = "Choose an item.";
  }

  const cancel = () => reply({ cancelled: true });

  function pickItem(it: Item, submitNow = false) {
    if (cur?.prompt.multiple) {
      chosen = chosen.includes(it.id) ? chosen.filter((x) => x !== it.id) : [...chosen, it.id];
      return;
    }
    chosen = [it.id];
    if (submitNow) submit();
  }

  function onRequested(server: string, ev: any) {
    const p = ev as { call_id: string; action?: string; prompt?: Prompt; timeout_ms?: number };
    if (!p?.call_id) return;
    const kind = p.prompt?.kind;
    log.push({ prompt: p.call_id, server, requested: kind, action: p.action, timeout_ms: p.timeout_ms, shape: p.prompt });
    if (!p.prompt || (kind !== "input" && kind !== "pick")) {
      rex
        .call(server, "client.reply", { call_id: p.call_id, error: { code: "not_supported", message: `Rex4Windows can't show a "${kind}" prompt` } })
        .catch(() => {});
      return;
    }
    // Stop showing it when the server stops waiting, even without client_prompt_ended.
    const ms = Math.max(0, Math.min(p.timeout_ms ?? 300000, 2 ** 31 - 1));
    const timer = setTimeout(() => drop(server, p.call_id, "timeout (client)"), ms);
    queue.push({ server, call_id: p.call_id, action: p.action, prompt: p.prompt, timer });
  }

  async function onCall(server: string, ev: any) {
    const ids = new Set(servers().map((s) => s.id));
    try {
      const r = await forwardCall(server, ev, (id) => ids.has(id) && id !== server);
      log.push({ call: ev.call_id, from: server, to: ev.server, method: ev.method, args: ev.args, ...r });
    } catch (e) {
      log.push({ call: ev.call_id, from: server, to: ev.server, method: ev.method, replyFailed: String(e) });
    }
  }

  onMount(() => {
    const un = [
      listen<{ server: string; event: any }>("rex-event", (e) => {
        const { server, event } = e.payload;
        switch (event?.type) {
          case "client_prompt_requested":
            onRequested(server, event.payload);
            break;
          case "client_prompt_ended":
            drop(server, event.payload?.call_id, `ended: ${event.payload?.reason}`);
            break;
          case "client_call_requested":
            onCall(server, event.payload);
            break;
        }
      }),
      // A dropped connection takes this client out of its prompts.
      listen<{ server: string; status: string }>("rex-server-status", (e) => {
        if (e.payload.status !== "connected")
          for (const p of queue.filter((x) => x.server === e.payload.server)) drop(p.server, p.call_id, "disconnected");
      }),
    ];
    return () => un.forEach((p) => p.then((f) => f()));
  });

  const serverLabel = (id: string) => servers().find((s) => s.id === id)?.label ?? id;
</script>

{#if cur}
  <Dialog bind:open title={cur.prompt.title || "Question"} width={isPick ? 520 : 440} onclose={cancel}>
    <div class="rex-prompt" data-call={cur.call_id} data-kind={cur.prompt.kind}>
      <div class="from">
        {#if cur.action}Asked by <strong>{cur.action}</strong> on {serverLabel(cur.server)}{:else}Asked by {serverLabel(cur.server)}{/if}
        {#if queue.length > 1}<span class="more">· {queue.length - 1} more waiting</span>{/if}
      </div>
      {#if cur.prompt.kind === "input" || filterOn}
        <input
          class="field"
          bind:this={field}
          bind:value={text}
          placeholder={cur.prompt.placeholder ?? (filterOn ? (cur.prompt.allow_other ? "Type to filter, or your own answer" : "Type to filter") : "")}
          onkeydown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            }
          }}
        />
      {/if}
      {#if isPick}
        <div class="items" role="listbox" aria-multiselectable={!!cur.prompt.multiple}>
          {#each shown as it (it.id)}
            <button
              class="item"
              class:sel={chosen.includes(it.id)}
              role="option"
              aria-selected={chosen.includes(it.id)}
              data-id={it.id}
              onclick={() => pickItem(it)}
              ondblclick={() => pickItem(it, true)}
            >
              {#if cur.prompt.multiple}<span class="check" class:on={chosen.includes(it.id)}>{#if chosen.includes(it.id)}<Icon name="success" size={12} />{/if}</span>{/if}
              <Icon name={iconOf(it.icon)} />
              <span class="txt"><span class="t">{it.title}</span>{#if it.subtitle}<span class="s">{it.subtitle}</span>{/if}</span>
              {#if it.detail}<span class="d">{it.detail}</span>{/if}
            </button>
          {:else}
            <div class="none">{cur.prompt.allow_other && text ? "Enter answers with your text" : "No items"}</div>
          {/each}
        </div>
      {/if}
      {#if error}<div class="error">{error}</div>{/if}
    </div>
    {#snippet footer()}
      <Button class="prompt-cancel" onclick={cancel} disabled={busy}>Cancel</Button>
      <Button class="prompt-ok" variant="accent" onclick={submit} disabled={busy}>{cur?.prompt.confirm || "OK"}</Button>
    {/snippet}
  </Dialog>
{/if}

<style>
  .rex-prompt {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .from {
    color: var(--text-2);
    font-size: var(--fs-caption);
  }
  .more {
    color: var(--text-3);
  }
  .field {
    height: var(--control-h);
    box-sizing: border-box;
    padding: 0 var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--text-3);
    background: var(--fill-input);
    outline: none;
  }
  .field:focus {
    background: var(--fill-input-focus);
    border-bottom: 2px solid var(--accent);
  }
  .items {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 50vh;
    overflow: auto;
  }
  .item {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    min-height: 36px;
    padding: var(--sp-2) var(--sp-4);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    text-align: left;
    cursor: default;
    color: var(--text-1);
  }
  .item :global(svg) {
    color: var(--text-2);
  }
  .item:hover {
    background: var(--fill-subtle-hover);
  }
  .item.sel {
    background: var(--fill-selected);
  }
  .item.sel :global(svg) {
    color: var(--accent);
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
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .t,
  .s {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .d {
    color: var(--text-2);
    font-size: var(--fs-caption);
    font-family: var(--font-mono, monospace);
  }
  .none {
    color: var(--text-3);
    padding: var(--sp-4);
  }
  .error {
    color: var(--err);
    font-size: var(--fs-caption);
  }
</style>
