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
    return list(pwdToPath(pwd?.pwd) ?? "");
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
    if (block) startAt();
  });

  function open(e: Entry) {
    if (!e.file) list(join(path, e.name));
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
      state: () => ({ path, home, status: dirStatus, error, windows, names: sorted.map((e) => (e.file ? "" : "/") + e.name) }),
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
  <ul class="list" aria-busy={loading}>
    {#each sorted as e (e.name)}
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
  {#if truncated}<div class="msg">Some entries aren't shown (too many). Type a longer path to narrow it.</div>{/if}
  <div class="foot">
    {#if busy}{busy}{:else if !canCopy}Downloads and uploads need the rex CLI, which can't reach WSL servers.{:else}Drop files here to upload them to this folder.{/if}
  </div>
</div>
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
