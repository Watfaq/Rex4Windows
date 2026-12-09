<script lang="ts">
  // Remote file browser for the focused pane's machine. Listing uses the
  // terminal's own com.superlogical.terminal.list_dir (paths resolve the way a
  // program in that terminal would see them), starting at its reported
  // directory (terminal.pwd, OSC 7). Downloads and uploads go through `rex cp`
  // (tools.rs, hidden): the rex.data.bytes.v1 stream that download_begin /
  // upload_begin hand out a ticket for isn't documented, `rex cp` speaks it.
  // - click a folder to open it; ↑ goes up; the path box takes any path or ~
  // - ⤓ downloads a file (or folder) to Downloads
  // - files dropped from Explorer onto the list are uploaded into the folder
  // - drag a row onto a terminal pane to paste its path there
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import { rex, type ServerInfo } from "$lib/rex";
  import { tools, pwdToPath, shellQuote } from "$lib/tools";
  import { notify } from "$lib/notify.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import DiffView, { diffPrefs } from "./DiffView.svelte";
  import FileView from "./FileView.svelte";
  import { gitStatus, mark, markTitle, isDirEntry, type GitEntry, type GitStatus } from "./git";
  import { filesNav } from "./filesNav.svelte";
  import { relPath, linuxToLocal } from "$lib/projects/paths";
  import { wslDistroOf } from "$lib/progKinds.svelte";

  type Entry = { name: string; file?: boolean; symlink?: boolean };
  let { server, session, block }: { server: ServerInfo; session: string; block: string | null } = $props();

  let path = $state("");
  let typed = $state("");
  let home = $state("");
  let entries = $state<Entry[]>([]);
  let dirStatus = $state("");
  let error = $state("");
  let loading = $state(false);
  let truncated = $state(false);
  let showHidden = $state(false);
  let windows = $state(false);
  let dropOver = $state(false);
  let busy = $state("");
  let dragging = $state<{ name: string; x: number; y: number } | null>(null);
  let root = $state<HTMLElement>();
  /** Last listing request, so a slow one can't overwrite a newer one. */
  let seq = 0;

  // ---------------------------------------------------------------- git
  /** The repository the folder shown is in (null: not looked yet, or no git there). */
  let git = $state<GitStatus | null>(null);
  let gitError = $state("");
  let gitSeq = 0;
  /** Show only what changed in the repository, instead of the folder. */
  let changesOnly = $state(false);
  let diffOpen = $state(false);
  let diffIndex = $state(0);
  let diffView = $state<ReturnType<typeof DiffView>>();
  const repo = $derived(git && git.repo ? git : null);
  /** Changed files (an untracked folder is listed, but has no diff). */
  const changed = $derived(repo ? repo.entries.filter((e) => !isDirEntry(e)) : []);
  /** The folder shown, relative to the repository root ("" at the root, null outside it). */
  const relDir = $derived(repo && path ? relPath(path, repo.root) : null);
  const relOf = (name: string) => (relDir ? `${relDir}/${name}` : name);
  function fileStatus(name: string): GitEntry | undefined {
    if (relDir === null || !repo) return undefined;
    const rel = relOf(name);
    return repo.entries.find((e) => e.path === rel || e.path === `${rel}/`);
  }
  function dirChanges(name: string): number {
    if (relDir === null || !repo) return 0;
    const pre = `${relOf(name)}/`;
    return repo.entries.filter((e) => e.path.startsWith(pre)).length;
  }

  export async function refreshGit(p = path) {
    const my = ++gitSeq;
    if (!p || server.kind === "remote") {
      git = null;
      return null;
    }
    try {
      const r = await gitStatus(server.id, p);
      if (my !== gitSeq) return null;
      git = r;
      gitError = "";
      if (!r.repo) changesOnly = false;
      return r;
    } catch (e) {
      if (my === gitSeq) ((git = null), (gitError = `${e}`));
      return null;
    }
  }

  // ---------------------------------------------------------------- preview / edit
  let viewOpen = $state(false);
  let viewPath = $state("");
  let viewEditing = $state(false);
  let fileView = $state<ReturnType<typeof FileView>>();
  /** The file shown, relative to the repository root (for its Diff button). */
  const viewRel = $derived(repo && viewPath ? relPath(viewPath, repo.root) : null);
  const viewChanged = $derived(viewRel !== null && changed.some((e) => e.path === viewRel));
  export function openFile(full: string, edit = false) {
    viewPath = full;
    viewEditing = edit;
    viewOpen = true;
  }
  /** A path of the repository (forward slashes) as a full path of the server. */
  const inRepo = (rel: string) => join(repo!.root, rel.replace(/\//g, sep()));

  export function openDiff(rel: string) {
    const i = changed.findIndex((e) => e.path === rel);
    if (i < 0) return false;
    diffIndex = i;
    diffOpen = true;
    return true;
  }

  const canCopy = $derived(server.kind !== "wsl");
  const sorted = $derived(
    entries
      .filter((e) => showHidden || !e.name.startsWith("."))
      .slice()
      .sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
  );

  const sep = () => (windows ? "\\" : "/");
  export function join(dir: string, name: string) {
    return dir.endsWith("/") || dir.endsWith("\\") ? dir + name : dir + sep() + name;
  }
  function parent(p: string) {
    if (windows) {
      const m = p.replace(/[\\/]+$/, "");
      if (/^[A-Za-z]:$/.test(m)) return m + "\\";
      const i = m.lastIndexOf("\\");
      return i <= 2 ? m.slice(0, 3) : m.slice(0, i);
    }
    const m = p.replace(/\/+$/, "");
    const i = m.lastIndexOf("/");
    return i <= 0 ? "/" : m.slice(0, i);
  }
  /** A path as `rex cp` takes it after the colon (`C:\x` → `/C:/x`). */
  function cpPath(p: string) {
    return windows && /^[A-Za-z]:/.test(p) ? "/" + p.replace(/\\/g, "/") : p;
  }

  async function call(method: string, args: Record<string, unknown>) {
    if (!block) throw new Error("no terminal pane");
    return rex.call(server.id, method, { session_id: session, block_id: block, args });
  }

  export async function list(p: string) {
    const my = ++seq;
    loading = true;
    error = "";
    try {
      const r = await call("com.superlogical.terminal.list_dir", { path: p, files: true });
      if (my !== seq) return;
      path = r.path ?? p;
      typed = path;
      home = r.home ?? home;
      dirStatus = r.status ?? "ok";
      truncated = !!r.truncated;
      entries = r.status === "ok" ? (r.entries ?? []) : [];
      if (r.status && r.status !== "ok") error = { missing: "Not found", not_dir: "Not a folder", denied: "Access denied" }[r.status as string] ?? r.status;
      // Keep the repository's status while inside it; look again on every listing (cheap, read-only).
      if (r.status === "ok") refreshGit(path);
    } catch (e) {
      if (my === seq) error = `${e}`;
    } finally {
      if (my === seq) loading = false;
    }
    return { path, status: dirStatus, entries: entries.length };
  }

  /** Start where the pane is: its reported directory, else its foreground process's. */
  export async function startAt() {
    if (!block) return;
    const pwd = await call("com.superlogical.terminal.pwd", {}).catch(() => null);
    let p = pwdToPath(pwd?.pwd) ?? "";
    // A WSL shell on This PC reports a Linux folder: browse it as This PC sees it.
    if (server.kind === "local" && p.startsWith("/")) p = linuxToLocal(p, wslDistroOf(block)) ?? p;
    return list(p);
  }

  /** Go where the page asked (a project's folder, maybe its changes), if it asked for this server. */
  let lastNav: { n: NonNullable<typeof filesNav.pending>; at: number } | null = null;
  async function takeNav() {
    let n = filesNav.pending;
    // The pane can change right after the request was taken (the project's session coming up): take it again there.
    if (!n && lastNav && Date.now() - lastNav.at < 4000) n = lastNav.n;
    if (!n || n.server !== server.id || !block) return false;
    filesNav.pending = null;
    lastNav = { n, at: Date.now() };
    await list(n.path);
    if (n.changes) {
      const r = await refreshGit(path);
      changesOnly = !!r?.repo;
    }
    return true;
  }

  // Follow the focused pane.
  let lastKey = "";
  $effect(() => {
    const k = `${server.id}|${session}|${block}`;
    if (k === lastKey) return;
    lastKey = k;
    rex.call(server.id, "server.version").then((v) => (windows = String(v?.platform ?? "").startsWith("windows")), () => {});
    entries = [];
    path = "";
    git = null;
    changesOnly = false;
    if (block) takeNav().then((done) => void (done || startAt()));
  });
  // A request while already showing this server's pane.
  $effect(() => {
    void filesNav.seq;
    if (filesNav.pending && block) takeNav();
  });

  function open(e: Entry) {
    if (!e.file) list(join(path, e.name));
    else openFile(join(path, e.name));
  }

  function go(ev: Event) {
    ev.preventDefault();
    if (typed.trim()) list(typed.trim());
  }

  export async function download(name: string) {
    const e = entries.find((x) => x.name === name);
    const full = join(path, name);
    busy = `Downloading ${name}…`;
    try {
      const dir = await invoke<string>("rex_download_dir");
      await tools.copy(`files-${Date.now()}`, { server: server.id, session }, [cpPath(full)], { server: null, session: null }, dir + "\\", !e?.file);
      const local = `${dir}\\${name}`;
      notify(`Downloaded ${name} to ${dir}`, "success", {
        key: `dl|${full}`,
        action: { label: "Show in folder", run: () => void revealItemInDir(local).catch(() => {}) },
      });
      return { ok: true, local };
    } catch (err) {
      notify(`Download ${name}: ${err}`, "error", { key: `dl|${full}` });
      return { ok: false, error: `${err}` };
    } finally {
      busy = "";
    }
  }

  /** Upload local files into the folder shown. */
  export async function upload(paths: string[]) {
    if (!paths.length || !path) return { ok: false, error: "nothing to upload" };
    busy = `Uploading ${paths.length} item(s)…`;
    try {
      const dest = cpPath(path).replace(/[\\/]+$/, "") + "/";
      await tools.copy(`files-${Date.now()}`, { server: null, session: null }, paths, { server: server.id, session }, dest, true);
      notify(`Uploaded ${paths.length} item(s) to ${path}`, "success", { key: `ul|${path}` });
      await list(path);
      return { ok: true, dest: path };
    } catch (err) {
      notify(`Upload: ${err}`, "error", { key: `ul|${path}` });
      return { ok: false, error: `${err}` };
    } finally {
      busy = "";
    }
  }

  /** Paste an entry's path into a terminal pane of this session. */
  export async function pasteInto(blockId: string, name: string) {
    const text = shellQuote(join(path, name), windows);
    await invoke("rex_input", { server: server.id, sessionId: session, blockId, items: [{ paste: text }] });
    return text;
  }

  function rowPointerDown(e: PointerEvent, entry: Entry) {
    if (e.button !== 0) return;
    const x0 = e.clientX,
      y0 = e.clientY;
    let started = false;
    const move = (m: PointerEvent) => {
      if (!started && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
      started = true;
      dragging = { name: entry.name, x: m.clientX, y: m.clientY };
      document.body.classList.add("rex-dragging");
    };
    const up = (u: PointerEvent) => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      if (!started) return;
      dragging = null;
      document.body.classList.remove("rex-dragging");
      const swallow = (c: Event) => (c.stopPropagation(), c.preventDefault());
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      const target = document.elementFromPoint(u.clientX, u.clientY)?.closest<HTMLElement>("[data-block]")?.dataset.block;
      if (target) pasteInto(target, entry.name).catch((err) => notify(`Paste: ${err}`, "error"));
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
  }

  function over(x: number, y: number) {
    const r = root?.getBoundingClientRect();
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  onMount(() => {
    (window as any).__rexFiles = {
      list,
      startAt,
      download,
      upload,
      pasteInto,
      join,
      refreshGit,
      openDiff,
      closeDiff: () => (diffOpen = false),
      diff: () => diffView?.snapshot() ?? null,
      openFile,
      view: () => fileView ?? null,
      viewOpen: () => viewOpen,
      setDiffMode: (m: "inline" | "split") => (diffPrefs.mode = m),
      setChangesOnly: (v: boolean) => (changesOnly = v),
      state: () => ({
        path,
        home,
        status: dirStatus,
        error,
        windows,
        names: sorted.map((e) => (e.file ? "" : "/") + e.name),
        git: repo ? { root: repo.root, branch: repo.branch, relDir, entries: repo.entries.map((g) => ({ path: g.path, xy: g.xy, mark: mark(g) })) } : null,
        gitError,
        changesOnly,
        diffOpen,
        marks: Object.fromEntries(sorted.map((e) => [e.name, e.file ? (fileStatus(e.name) ? mark(fileStatus(e.name)!) : "") : dirChanges(e.name) || ""])),
      }),
    };
    const dpr = () => window.devicePixelRatio || 1;
    const un = getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload;
      if (p.type === "over" || p.type === "enter") dropOver = canCopy && over(p.position.x / dpr(), p.position.y / dpr());
      else if (p.type === "drop") {
        const hit = over(p.position.x / dpr(), p.position.y / dpr());
        dropOver = false;
        if (hit && canCopy) upload(p.paths);
      } else dropOver = false;
    });
    return () => {
      un.then((f) => f());
      delete (window as any).__rexFiles;
    };
  });
</script>

<div class="fb" class:drop={dropOver} bind:this={root}>
  <div class="bar">
    <IconButton icon="arrow-up" size="sm" label="Up" disabled={!path} onclick={() => list(parent(path))} />
    <IconButton icon="home" size="sm" label="Home" disabled={!block} onclick={() => list("~")} />
    <IconButton icon="terminal" size="sm" label="Go to the pane's directory" disabled={!block} onclick={startAt} />
    <IconButton icon="refresh" size="sm" label="Refresh" disabled={!path} onclick={() => list(path)} />
    <span class="grow"></span>
    {#if repo}
      <IconButton
        icon="diff"
        size="sm"
        label={changesOnly ? "Show the folder" : `Show only changes (${changed.length})`}
        active={changesOnly}
        onclick={() => (changesOnly = !changesOnly)}
      />
    {/if}
    <IconButton icon="search" size="sm" label={showHidden ? "Hide dot files" : "Show dot files"} active={showHidden} onclick={() => (showHidden = !showHidden)} />
  </div>
  <form onsubmit={go}>
    <input class="path" bind:value={typed} spellcheck="false" placeholder={block ? "Path" : "Focus a terminal pane"} disabled={!block} title={path} />
  </form>
  {#if !block}
    <EmptyState icon="folder" title="No terminal pane" text="Focus a terminal to browse its machine." />
  {:else if error}
    <div class="msg err">{error}</div>
  {/if}
  {#if changesOnly && repo}
    <div class="repo" title={repo.root}>
      <Icon name="diff" size={12} />
      <span class="name">{repo.branch ?? "detached"} · {repo.entries.length} change{repo.entries.length === 1 ? "" : "s"}{repo.truncated ? "+" : ""}</span>
    </div>
    <ul class="list" aria-busy={loading}>
      {#each repo.entries as g (g.path)}
        {@const m = mark(g)}
        {@const dir = isDirEntry(g)}
        <li>
          <div
            class="row chg"
            class:file={!dir}
            title={`${g.path}${g.orig ? ` (from ${g.orig})` : ""} · ${markTitle[m]}${dir ? "" : " · click to see the diff"}`}
            onclick={() => (dir ? list(join(repo.root, g.path.replace(/\/$/, "").replace(/\//g, sep()))) : openDiff(g.path))}
            onkeydown={(k) => k.key === "Enter" && (dir ? null : openDiff(g.path))}
            role="button"
            tabindex="0"
          >
            <span class="mk mk-{m === '?' ? 'q' : m}">{m}</span>
            <span class="name"
              >{g.path.replace(/\/$/, "").split("/").pop()}<span class="dirpart">{g.path.includes("/") ? " " + g.path.replace(/\/$/, "").split("/").slice(0, -1).join("/") : ""}</span></span
            >
          </div>
        </li>
      {:else}
        <li class="msg">No changes</li>
      {/each}
    </ul>
  {:else}
  <ul class="list" aria-busy={loading}>
    {#each sorted as e (e.name)}
      {@const st = e.file ? fileStatus(e.name) : undefined}
      {@const dc = e.file ? 0 : dirChanges(e.name)}
      <li>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="row"
          class:file={e.file}
          title={e.file ? `${e.name} · drag onto a pane to paste its path` : `${e.name} · click to open, drag onto a pane to paste its path`}
          onclick={() => open(e)}
          onkeydown={(k) => k.key === "Enter" && open(e)}
          onpointerdown={(p) => rowPointerDown(p, e)}
          role="button"
          tabindex="0"
        >
          <Icon name={e.file ? "file" : "folder"} size={14} />
          <span class="name">{e.name}{e.symlink ? " ↗" : ""}</span>
          {#if st}
            {@const m = mark(st)}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <span
              class="mk mk-{m === '?' ? 'q' : m}"
              title="{markTitle[m]} · click to see the diff"
              onpointerdown={(p) => p.stopPropagation()}
              onclick={(c) => (c.stopPropagation(), openDiff(relOf(e.name)))}>{m}</span
            >
          {:else if dc}
            <span class="mk dc" title="{dc} changed inside">{dc}</span>
          {/if}
          {#if canCopy}
            <IconButton
              class="dl"
              icon="download"
              size="sm"
              label={e.file ? "Download to Downloads" : "Download folder to Downloads"}
              onpointerdown={(p) => p.stopPropagation()}
              onclick={(c) => {
                c.stopPropagation();
                download(e.name);
              }}
            />
          {/if}
        </div>
      </li>
    {:else}
      {#if path && !loading && !error}<li class="msg">Empty folder</li>{/if}
    {/each}
  </ul>
  {/if}
  {#if truncated}<div class="msg">Some entries aren't shown (too many). Type a longer path to narrow it.</div>{/if}
  <div class="foot">
    {#if busy}{busy}{:else if !canCopy}Downloads and uploads need the rex CLI, which can't reach WSL servers.{:else}Drop files here to upload them to this folder.{/if}
  </div>
</div>
{#if repo && diffOpen}
  <DiffView
    bind:this={diffView}
    bind:open={diffOpen}
    bind:index={diffIndex}
    server={server.id}
    root={repo.root}
    entries={changed}
    onedit={(rel) => ((diffOpen = false), openFile(inRepo(rel), true))}
  />
{/if}
{#if viewOpen}
  <FileView
    bind:this={fileView}
    bind:open={viewOpen}
    bind:editing={viewEditing}
    server={server.id}
    path={viewPath}
    ondiff={viewChanged ? () => ((viewOpen = false), openDiff(viewRel!)) : undefined}
    onsaved={() => refreshGit(path)}
  />
{/if}
{#if dragging}
  <div class="ghost" style="left:{dragging.x + 12}px;top:{dragging.y + 8}px"><Icon name="file" size={14} />{dragging.name}</div>
{/if}

<style>
  .fb {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 1;
    border-radius: var(--r-md);
    outline: 2px dashed transparent;
    outline-offset: -2px;
    transition: outline-color var(--dur-fast) var(--ease-std);
  }
  .fb.drop {
    outline-color: var(--accent);
    background: var(--accent-subtle);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .grow {
    flex: 1;
  }
  .path {
    width: 100%;
    box-sizing: border-box;
    height: var(--control-h-sm);
    margin: var(--sp-2) 0;
    padding: 0 var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--text-3);
    background: var(--fill-input);
    color: var(--text-1);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    outline: none;
  }
  .path:focus {
    background: var(--fill-input-focus);
    border-bottom: 2px solid var(--accent);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .list[aria-busy="true"] {
    opacity: 0.6;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    height: 26px;
    padding: 0 var(--sp-1) 0 var(--sp-4);
    border-radius: var(--r-sm);
    color: var(--text-1);
    cursor: default;
    user-select: none;
  }
  .row :global(svg) {
    color: var(--accent);
  }
  .row.file :global(svg) {
    color: var(--text-3);
  }
  .row:hover {
    background: var(--fill-subtle-hover);
  }
  .row:focus-visible {
    outline: 1px solid var(--stroke-focus);
  }
  .name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row :global(.dl) {
    opacity: 0;
    height: 22px;
    width: 26px;
  }
  .row:hover :global(.dl) {
    opacity: 1;
  }
  .mk {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    min-width: 12px;
    text-align: center;
  }
  .mk-M { color: #d29922; }
  .mk-A, .mk-q { color: #2ea043; }
  .mk-D, .mk-U { color: #d1242f; }
  .mk-R { color: #8250df; }
  .mk.dc {
    color: #d29922;
    font-weight: 400;
    opacity: 0.8;
  }
  .row.chg {
    gap: var(--sp-3);
  }
  .row.chg .name {
    color: var(--text-1);
  }
  .dirpart {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .repo {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 0 var(--sp-4) var(--sp-2);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .msg {
    padding: var(--sp-3) var(--sp-4);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .msg.err {
    color: var(--text-1);
    background: var(--err-bg);
    border-radius: var(--r-sm);
  }
  .foot {
    padding-top: var(--sp-3);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .ghost {
    position: fixed;
    z-index: 3000;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    pointer-events: none;
    background: var(--bg-flyout);
    border: 1px solid var(--accent);
    border-radius: var(--r-md);
    box-shadow: var(--shadow-flyout);
    padding: 2px 8px;
    font-size: 12px;
  }
</style>
