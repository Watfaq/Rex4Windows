<script lang="ts">
  // "Open project…" (Ctrl+Shift+O): pick a folder on a server: one opened before,
  // a git repository found under the project roots (a shallow, cached scan done
  // by src-tauri/src/projects.rs), or any folder by browsing or typing its path.
  // With `target` set it adds another host to that project instead.
  import { tick } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import type { ServerInfo } from "$lib/rex";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Button from "$lib/ui/Button.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import KindIcon from "$lib/ui/KindIcon.svelte";
  import { serverKind } from "$lib/progKinds.svelte";
  import { settings } from "$lib/settings.svelte";
  import { recentHosts, type Project } from "./registry.svelte";
  import { osKind } from "$lib/ui/kinds";
  import { baseName, shownPath } from "./paths";

  type Repo = { name: string; path: string; distro?: string };
  type Listing = { path: string; parent: string | null; dirs: { name: string; path: string; git: boolean }[] };
  type Props = {
    open: boolean;
    servers: ServerInfo[];
    defaultServer: string | null;
    onopen: (server: string, path: string, into?: Project) => Promise<unknown>;
  };
  let { open = $bindable(), servers, defaultServer, onopen }: Props = $props();

  let target = $state<Project | null>(null);
  let server = $state("");
  let query = $state("");
  let repos = $state<Repo[]>([]);
  let scanning = $state(false);
  let scanError = $state("");
  let listing = $state<Listing | null>(null);
  let listError = $state("");
  let busy = $state(false);
  let input = $state<HTMLInputElement>();

  const usable = $derived(servers.filter((s) => s.status === "connected"));
  const srv = $derived(servers.find((s) => s.id === server));
  const roots = () => settings["projects.roots"].filter((r) => r.trim());
  const looksLikePath = (q: string) => /^(~|\/|[A-Za-z]:[\\/]?|\\\\)/.test(q.trim());
  const match = (s: string) => s.toLowerCase().includes(query.trim().toLowerCase());
  const filtering = $derived(!!query.trim() && !looksLikePath(query));
  const recent = $derived(recentHosts(server).filter((x) => !filtering || match(x.project.name) || match(x.host.path)).slice(0, 8));
  const found = $derived(repos.filter((r) => !filtering || match(r.name) || match(r.path)));
  const browsed = $derived((listing?.dirs ?? []).filter((d) => !filtering || match(d.name)));

  /** Open the dialog, optionally to put `project` on another host. */
  export async function show(project: Project | null = null) {
    target = project;
    const taken = new Set(project?.hosts.map((h) => h.server) ?? []);
    const pick = usable.find((s) => s.id === defaultServer && !taken.has(s.id)) ?? usable.find((s) => !taken.has(s.id)) ?? usable[0];
    server = pick?.id ?? "";
    query = "";
    open = true;
    await tick();
    input?.focus();
    await reload(false);
  }

  /** Scan for repositories and list the home folder on the chosen server. */
  export async function reload(refresh: boolean) {
    const s = server;
    if (!s) return;
    scanning = true;
    scanError = "";
    listError = "";
    const scan = invoke<{ repos: Repo[] }>("rex_projects_scan", { server: s, roots: roots(), refresh })
      .then((r) => s === server && (repos = r.repos))
      .catch((e) => s === server && ((repos = []), (scanError = `${e}`)))
      .finally(() => s === server && (scanning = false));
    await Promise.all([scan, browse(listing && !refresh ? listing.path : "")]);
  }

  export async function browse(path: string) {
    const s = server;
    try {
      const r = await invoke<Listing>("rex_projects_list_dir", { server: s, path });
      if (s === server) ((listing = r), (listError = ""));
    } catch (e) {
      if (s === server) ((listing = null), (listError = `${e}`));
    }
  }

  export async function pick(path: string) {
    if (!server || !path.trim() || busy) return;
    busy = true;
    try {
      await onopen(server, path.trim(), target ?? undefined);
      open = false;
    } finally {
      busy = false;
    }
  }

  export function hide() {
    open = false;
  }

  /** What the test sees: every row's path, by section. */
  export function rows() {
    return { recent: recent.map((x) => x.host.path), repos: found.map((r) => r.path), browse: browsed.map((d) => d.path), scanning, scanError, listError };
  }

  function onkey(e: KeyboardEvent) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const q = query.trim();
    if (looksLikePath(q)) pick(q);
    else {
      const first = recent[0]?.host.path ?? found[0]?.path ?? browsed[0]?.path;
      if (first) pick(first);
    }
  }

  function changeServer(id: string) {
    server = id;
    repos = [];
    listing = null;
    reload(false);
  }
</script>

{#snippet where(path: string, icon: "history" | "folder")}
  {@const w = shownPath(path)}
  {#if w.distro}
    <KindIcon kind={{ ...osKind({ platform: "linux", distro: w.distro.toLowerCase().replace(/[-_]?[\d.]+$/, "") }), title: `WSL: ${w.distro}` }} size={14} />
  {:else}
    <Icon name={icon} size={14} />
  {/if}
{/snippet}

{#snippet tail(path: string)}
  {@const w = shownPath(path)}
  <span class="p">{w.text}</span>{#if w.distro}<span class="distro">{w.distro}</span>{/if}
{/snippet}

<Dialog bind:open title={target ? `Open “${target.name}” on another host` : "Open project"} width={620}>
  <div class="bar">
    <select value={server} onchange={(e) => changeServer(e.currentTarget.value)} aria-label="Server">
      {#each usable as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
    </select>
    <input
      bind:this={input}
      bind:value={query}
      onkeydown={onkey}
      placeholder={srv?.kind === "local" ? "Filter, or type a folder path (C:\\…, or /home/… in WSL)" : srv?.kind === "wsl" ? "Filter, or type a folder path (/home/…, or C:\\… as /mnt/c)" : "Filter, or type a folder path"}
      spellcheck="false"
      aria-label="Filter or folder path"
    />
    {#if looksLikePath(query)}
      <Button size="sm" onclick={() => browse(query.trim())}>Browse</Button>
      <Button size="sm" variant="accent" disabled={busy} onclick={() => pick(query)}>Open</Button>
    {/if}
  </div>
  <div class="lists">
    {#if recent.length}
      <h4>Recent</h4>
      <ul>
        {#each recent as r (r.project.id + r.host.server + r.host.path)}
          <li><button class="row" data-path={r.host.path} data-section="recent" onclick={() => pick(r.host.path)} title={r.host.path}>
            {@render where(r.host.path, "history")}<span class="n">{r.project.name}</span>{@render tail(r.host.path)}
          </button></li>
        {/each}
      </ul>
    {/if}
    <h4>
      Git repositories
      <span class="grow"></span>
      {#if scanning}<span class="dim">Looking…</span>{/if}
      <IconButton icon="refresh" size="sm" label="Look again ({roots().length ? roots().join(', ') : 'default folders'})" onclick={() => reload(true)} />
    </h4>
    {#if scanError}<div class="dim err">{scanError}</div>{/if}
    <ul>
      {#each found as r (r.path)}
        <li><button class="row" data-path={r.path} data-section="repos" onclick={() => pick(r.path)} title={r.path}>
          {@render where(r.path, "folder")}<span class="n">{r.name}</span>{@render tail(r.path)}
        </button></li>
      {:else}
        {#if !scanning && !scanError}<li class="dim">None under {roots().length ? roots().join(", ") : "~/code, ~/src, ~/projects, ~/source/repos"}{srv?.kind === "local" ? " (here and in running WSL distros)" : ""} (Settings › Projects)</li>{/if}
      {/each}
    </ul>
    <h4>
      Browse
      {#if srv}<KindIcon kind={serverKind(srv)} size={14} />{/if}
      {#if listing && shownPath(listing.path).distro}<span class="distro">{shownPath(listing.path).distro}</span>{/if}
      <span class="cur" title={listing?.path}>{listing ? shownPath(listing.path).text : ""}</span>
      <span class="grow"></span>
      <IconButton icon="arrow-up" size="sm" label="Up" disabled={!listing?.parent} onclick={() => listing?.parent && browse(listing.parent)} />
      <IconButton icon="home" size="sm" label="Home folder" onclick={() => browse("")} />
      <Button size="sm" disabled={!listing || busy} onclick={() => listing && pick(listing.path)}>Open {listing ? `“${baseName(listing.path)}”` : "this folder"}</Button>
    </h4>
    {#if listError}<div class="dim err">{listError}</div>{/if}
    <ul class="browse">
      {#each browsed as d (d.path)}
        <li class="split-row">
          <button class="row" data-path={d.path} data-section="browse" onclick={() => browse(d.path)} ondblclick={() => pick(d.path)} title="Click to look inside, double-click to open">
            <Icon name="folder" size={14} /><span class="n">{d.name}</span>{#if d.git}<span class="git">git</span>{/if}
          </button>
          <Button size="sm" variant="subtle" onclick={() => pick(d.path)}>Open</Button>
        </li>
      {/each}
    </ul>
  </div>
</Dialog>

<style>
  .bar {
    display: flex;
    gap: var(--sp-3);
    align-items: center;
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
  input {
    flex: 1;
  }
  input:focus {
    background: var(--fill-input-focus);
    border-bottom: 2px solid var(--accent);
  }
  select {
    max-width: 160px;
    background: var(--fill-control);
  }
  select option {
    background: var(--bg-flyout);
  }
  .lists {
    max-height: min(60vh, 520px);
    overflow: auto;
    margin-top: var(--sp-4);
  }
  h4 {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin: var(--sp-5) 0 var(--sp-2);
    color: var(--text-2);
    font-size: var(--fs-caption);
    font-weight: var(--fw-semibold);
  }
  .grow {
    flex: 1;
  }
  .cur {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: normal;
    font-family: var(--font-mono);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .split-row {
    display: flex;
    align-items: center;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    width: 100%;
    min-width: 0;
    height: 30px;
    padding: 0 var(--sp-4);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    cursor: default;
  }
  .row:hover {
    background: var(--fill-subtle-hover);
  }
  .row :global(svg) {
    flex: none;
    color: var(--text-3);
  }
  .n {
    flex: none;
    max-width: 40%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .p {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .git,
  .distro {
    padding: 0 var(--sp-2);
    border-radius: var(--r-sm);
    background: var(--fill-subtle-hover);
    color: var(--text-2);
    font-size: var(--fs-caption);
  }
  .dim {
    color: var(--text-3);
    font-size: var(--fs-caption);
    padding: var(--sp-2) var(--sp-4);
  }
  .err {
    color: var(--text-1);
    background: var(--err-bg);
    border-radius: var(--r-sm);
    word-break: break-word;
  }
</style>
