<script lang="ts">
  // Workspace templates: save the open session's layout, open a template on
  // any connected server, rename, edit each pane's folder and command, delete.
  import { tick } from "svelte";
  import type { ServerInfo } from "$lib/rex";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Button from "$lib/ui/Button.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import EditableLabel from "$lib/EditableLabel.svelte";
  import { notify } from "$lib/notify.svelte";
  import {
    store,
    loadTemplates,
    captureTemplate,
    addTemplate,
    renameTemplate,
    deleteTemplate,
    saveTemplates,
    openTemplate,
    countPanes,
    panesOf,
    parseCommand,
    formatCommand,
    type Template,
  } from "./templates.svelte";

  type Props = {
    open: boolean;
    servers: ServerInfo[];
    current: { server: string; session_id: string } | null;
    currentLabel: string;
    onopened: (server: string, session_id: string) => void;
  };
  let { open = $bindable(), servers, current, currentLabel, onopened }: Props = $props();

  let name = $state("");
  let saving = $state(false);
  let target = $state<Record<string, string>>({});
  let editing = $state<string | null>(null);
  let renaming = $state<string | null>(null);
  let nameInput = $state<HTMLInputElement>();

  const connected = $derived(servers.filter((s) => s.status === "connected"));
  const label = (id: string) => servers.find((s) => s.id === id)?.label ?? id;

  $effect(() => {
    if (open) {
      loadTemplates().catch((e) => notify(`Templates: ${e}`, "error"));
      name = currentLabel || "";
      tick().then(() => nameInput?.select());
    }
  });

  export async function saveCurrent(as = name) {
    if (!current) return null;
    saving = true;
    try {
      const t = await captureTemplate(current.server, current.session_id, as.trim() || currentLabel || "Template");
      const saved = await addTemplate(t);
      notify(`Saved template "${saved.name}"`, "success");
      return saved;
    } catch (e) {
      notify(`Save template: ${e}`, "error");
      return null;
    } finally {
      saving = false;
    }
  }

  export async function openOn(t: Template, server: string) {
    try {
      const r = await openTemplate(server, t);
      if (!r.keep) notify(`Opened "${t.name}" with plain shells: it was saved on another kind of machine`, "info");
      open = false;
      onopened(server, r.session_id);
      return r;
    } catch (e) {
      notify(`Open template: ${e}`, "error");
      return null;
    }
  }

  function summary(t: Template) {
    const panes = t.windows.reduce((n, w) => n + countPanes(w.layout), 0);
    const tabs = t.windows.length;
    return `${tabs} tab${tabs === 1 ? "" : "s"} · ${panes} pane${panes === 1 ? "" : "s"} · from ${label(t.source.server)}`;
  }

  function serverFor(t: Template) {
    return target[t.name] ?? (connected.some((s) => s.id === current?.server) ? current!.server : connected[0]?.id ?? "");
  }
</script>

<Dialog bind:open title="Workspace templates" width={620}>
  <section class="save">
    <div class="row">
      <input bind:this={nameInput} bind:value={name} placeholder="Template name" disabled={!current} onkeydown={(e) => e.key === "Enter" && saveCurrent()} />
      <Button variant="accent" icon="layout" disabled={!current || saving} onclick={() => saveCurrent()}>Save current layout</Button>
    </div>
    <p class="dim">
      {#if current}Saves the tabs, splits, and each pane's folder and command (when the program reported one) of the open session.{:else}Open a session to save its layout.{/if}
    </p>
  </section>
  <ul>
    {#each store.list as t (t.name)}
      <li class="card">
        <div class="head">
          <Icon name="layout" />
          <div class="what">
            {#if renaming === t.name}
              <EditableLabel value={t.name} editing={true} ondone={() => (renaming = null)} onsave={(v) => renameTemplate(t.name, v)} />
            {:else}
              <button class="tname" ondblclick={() => (renaming = t.name)} title="Double-click to rename">{t.name}</button>
            {/if}
            <div class="dim">{summary(t)}</div>
          </div>
          <select value={serverFor(t)} onchange={(e) => (target[t.name] = (e.target as HTMLSelectElement).value)} title="Server to open it on">
            {#each connected as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
          </select>
          <Button size="sm" variant="accent" disabled={!serverFor(t)} onclick={() => openOn(t, serverFor(t))}>Open</Button>
          <IconButton icon="more" size="sm" label="Edit panes (folder, command)" active={editing === t.name} onclick={() => (editing = editing === t.name ? null : t.name)} />
          <IconButton icon="edit" size="sm" label="Rename" onclick={() => (renaming = t.name)} />
          <IconButton icon="delete" size="sm" danger label="Delete template" onclick={() => deleteTemplate(t.name)} />
        </div>
        {#if editing === t.name}
          <div class="panes">
            {#each t.windows as w, wi}
              <div class="tab">{w.label || `Tab ${wi + 1}`}</div>
              {#each panesOf(w.layout) as p, pi}
                <div class="pane">
                  <span class="pl">{p.label || `Pane ${pi + 1}`}</span>
                  <input placeholder="Folder (empty: home)" value={p.cwd ?? ""} onchange={(e) => ((p.cwd = (e.target as HTMLInputElement).value.trim() || undefined), saveTemplates())} />
                  <input placeholder="Command (empty: shell)" value={formatCommand(p.command)} onchange={(e) => ((p.command = parseCommand((e.target as HTMLInputElement).value)), saveTemplates())} />
                </div>
              {/each}
            {/each}
          </div>
        {/if}
      </li>
    {:else}
      <li class="dim empty">No templates yet.</li>
    {/each}
  </ul>
  {#snippet footer()}
    <span class="dim path" title={store.path}>{store.path}</span>
    <Button onclick={() => (open = false)}>Close</Button>
  {/snippet}
</Dialog>

<style>
  .save .row {
    display: flex;
    gap: var(--sp-4);
  }
  input,
  select {
    height: var(--control-h);
    box-sizing: border-box;
    padding: 0 var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--text-3);
    background: var(--fill-input);
    color: var(--text-1);
    outline: none;
    min-width: 0;
  }
  .save input {
    flex: 1;
  }
  input:focus {
    background: var(--fill-input-focus);
    border-bottom: 2px solid var(--accent);
  }
  select {
    max-width: 140px;
    background: var(--fill-control);
  }
  select option {
    background: var(--bg-flyout);
  }
  ul {
    list-style: none;
    margin: var(--sp-5) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .card {
    padding: var(--sp-4) var(--sp-4) var(--sp-4) var(--sp-5);
    border-radius: var(--r-md);
    background: var(--bg-card);
    border: 1px solid var(--stroke-card);
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .head > :global(svg) {
    color: var(--accent);
  }
  .what {
    flex: 1;
    min-width: 0;
  }
  .tname {
    padding: 0;
    border: none;
    background: none;
    color: var(--text-1);
    font-weight: var(--fw-semibold);
    cursor: default;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dim {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .save .dim {
    margin: var(--sp-3) 0 0;
  }
  .empty {
    padding: var(--sp-4) 0;
  }
  .panes {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
    padding-top: var(--sp-4);
    border-top: 1px solid var(--stroke-divider);
  }
  .tab {
    color: var(--text-2);
    font-size: var(--fs-caption);
    font-weight: var(--fw-semibold);
  }
  .pane {
    display: grid;
    grid-template-columns: 80px 1fr 1fr;
    gap: var(--sp-3);
    align-items: center;
  }
  .pane input {
    height: var(--control-h-sm);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
  .pl {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-caption);
  }
  .path {
    flex: 1;
    min-width: 0;
    align-self: center;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
