<script lang="ts">
  // Files dragged from Explorer:
  // - onto a terminal pane: on This PC its paths are pasted; on another server the
  //   files are copied (rex cp) into the terminal's working directory (or ~) and
  //   their paths there are pasted, as a terminal drop does in Rex.app;
  // - onto a server in the sidebar or its panel: the server panel's Files tab
  //   opens with the files as sources.
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import { rex, type ServerInfo } from "$lib/rex";
  import { tools, pwdToPath, shellQuote, baseName } from "$lib/tools";
  import { isWslPane } from "$lib/progKinds.svelte";
  import { dropbus } from "$lib/dropbus";

  let {
    servers,
    current,
    onserverdrop,
  }: {
    servers: ServerInfo[];
    current: { server: string; session_id: string } | null;
    onserverdrop: (server: string, paths: string[]) => void;
  } = $props();

  let hint = $state("");
  let toast = $state("");
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  function say(t: string, ms = 5000) {
    toast = t;
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => (toast = ""), ms);
  }

  type Target = { kind: "pane"; server: string; session_id: string; block_id: string } | { kind: "server"; server: string } | null;

  function targetAt(x: number, y: number): Target {
    const el = document.elementFromPoint(x, y);
    const srv = el?.closest<HTMLElement>("[data-drop-server]")?.dataset.dropServer;
    if (srv) return { kind: "server", server: srv };
    const block = el?.closest<HTMLElement>("[data-block]")?.dataset.block;
    if (block && current) return { kind: "pane", server: current.server, session_id: current.session_id, block_id: block };
    return null;
  }

  const label = (id: string) => servers.find((s) => s.id === id)?.label ?? id;

  function describe(t: Target) {
    if (!t) return "";
    if (t.kind === "server") return `Copy to ${label(t.server)}…`;
    return servers.find((s) => s.id === t.server)?.kind === "local" ? "Paste paths" : `Upload to ${label(t.server)} and paste paths`;
  }

  /** Drop handling; returns what it did (for the self-test). */
  async function handleDrop(paths: string[], x: number, y: number) {
    const t = targetAt(x, y);
    hint = "";
    if (!t || !paths.length) return { skipped: true };
    return dropOn(t, paths);
  }

  /** A Windows path as WSL sees it: C:\x\y → /mnt/c/x/y. */
  const wslPath = (p: string) => (/^[A-Za-z]:[\\/]/.test(p) ? `/mnt/${p[0].toLowerCase()}/${p.slice(3).replace(/\\/g, "/")}` : p.replace(/\\/g, "/"));

  /** Put files from this PC into a terminal: their paths (for WSL, as WSL sees
   * them), or on another server a copy, uploaded to the terminal's directory
   * (`tmp`: to /tmp, for pasted pictures) and pasted as paths there. */
  async function dropOn(t: NonNullable<Target>, paths: string[], tmp = false) {
    if (t.kind === "server") {
      onserverdrop(t.server, paths);
      return { server: t.server };
    }
    const srv = servers.find((s) => s.id === t.server);
    const paste = (text: string) =>
      invoke("rex_input", { server: t.server, sessionId: t.session_id, blockId: t.block_id, items: [{ paste: text }] });
    if (srv?.kind === "local" && isWslPane(t.server, t.session_id, t.block_id)) {
      const text = paths.map((p) => shellQuote(wslPath(p), false)).join(" ");
      await paste(text);
      return { pasted: text };
    }
    if (srv?.kind === "local") {
      const text = paths.map((p) => shellQuote(p, true)).join(" ");
      await paste(text);
      return { pasted: text };
    }
    try {
      const blockArgs = { session_id: t.session_id, block_id: t.block_id, args: {} };
      const [pwd, ver, proc] = await Promise.all([
        rex.call(t.server, "com.superlogical.terminal.pwd", blockArgs).catch(() => null),
        rex.call(t.server, "server.version").catch(() => null),
        tmp ? rex.call(t.server, "com.superlogical.terminal.process", blockArgs).catch(() => null) : null,
      ]);
      const windows = String(ver?.platform ?? "").startsWith("windows");
      const to = { server: t.server, session: t.session_id };
      if (tmp && !windows) {
        // Pasted pictures go to /tmp. The server keeps 2 GiB free on the disk it
        // writes to, so a small /tmp (a tmpfs) refuses even a tiny picture: then
        // they go to a rex4w-paste folder in the user's cache folder instead.
        const remote = await uploadPasted(t.server, to, paths, proc?.home ?? (window as any).__rexPasteHome);
        await paste(remote);
        say(`Uploaded to ${label(t.server)}`);
        return { uploaded: remote, pasted: remote };
      }
      const dir = (window as any).__rexDropDir ?? pwdToPath(pwd?.pwd) ?? "~";
      const destDir = dir.replace(/[\\/]+$/, "") + "/";
      say(`Uploading ${paths.length} file(s) to ${label(t.server)}:${destDir}…`, 0);
      await tools.copy(`drop-${Date.now()}`, { server: null, session: null }, paths, to, destDir, true);
      // On a Windows server, paste C:\x rather than the /C:/x form rex cp takes.
      const native = (p: string) => (windows && /^\/[A-Za-z]:\//.test(p) ? p.slice(1).replace(/\//g, "\\") : p);
      const remote = paths.map((p) => shellQuote(native(destDir + baseName(p)), windows)).join(" ");
      await paste(remote);
      say(`Uploaded to ${label(t.server)}:${destDir}`);
      return { uploaded: destDir, pasted: remote };
    } catch (e) {
      say(`Upload failed: ${e}`, 10000);
      return { error: `${e}` };
    }
  }

  /** Where pasted pictures go on a Unix server, in order: /tmp, then (when the
   * server refuses it, such as for lack of room) a rex4w-paste folder under these. */
  const PASTE_FALLBACKS = ["~/.cache/", "~/Library/Caches/", "~/"];

  /** Upload pasted pictures to a Unix server; returns their paths there, quoted, space-separated. */
  async function uploadPasted(server: string, to: { server: string; session: string }, paths: string[], home: string | undefined) {
    const quoted = (dir: string) => paths.map((p) => shellQuote(`${dir}/${baseName(p)}`, false)).join(" ");
    const first = (window as any).__rexPasteFirst ?? "/tmp/";
    say(`Uploading ${paths.length} file(s) to ${label(server)}:${first}…`, 0);
    let firstErr: unknown;
    try {
      await tools.copy(`paste-${Date.now()}`, { server: null, session: null }, paths, to, first, true);
      return quoted(first.replace(/\/+$/, ""));
    } catch (e) {
      firstErr = e;
    }
    // Copy them as one rex4w-paste folder: the copy creates it, or adds to it.
    const staged = await invoke<string>("clipboard_stage_upload", { paths });
    const abs = (d: string) => (d.startsWith("~/") && home ? `${home.replace(/\/+$/, "")}/${d.slice(2)}` : d).replace(/\/+$/, "");
    for (const parent of PASTE_FALLBACKS) {
      say(`${first} is refused, uploading to ${label(server)}:${parent}rex4w-paste/…`, 0);
      try {
        await tools.copy(`paste-${Date.now()}`, { server: null, session: null }, [staged], to, parent, true);
        return quoted(`${abs(parent)}/rex4w-paste`);
      } catch {
        // Not there (no ~/.cache on a Mac), or refused too: the next one.
      }
    }
    throw firstErr;
  }

  onMount(() => {
    (window as any).__rexDrop = handleDrop;
    dropbus.pasteFiles = (pane, paths, tmp) => dropOn({ kind: "pane", ...pane }, paths, tmp);
    const dpr = () => window.devicePixelRatio || 1;
    const un = getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload;
      if (p.type === "over" || p.type === "enter") {
        hint = describe(targetAt(p.position.x / dpr(), p.position.y / dpr()));
      } else if (p.type === "drop") {
        handleDrop(p.paths, p.position.x / dpr(), p.position.y / dpr());
      } else {
        hint = "";
      }
    });
    return () => {
      un.then((f) => f());
      delete (window as any).__rexDrop;
      dropbus.pasteFiles = null;
    };
  });
</script>

{#if hint || toast}
  <div class="toast">{hint || toast}</div>
{/if}

<style>
.toast {
    position: fixed;
    right: var(--sp-5);
    bottom: var(--sp-5);
    z-index: 3000;
    max-width: 50vw;
    padding: var(--sp-4) var(--sp-5) var(--sp-4) var(--sp-6);
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    color: var(--text-1);
    background: var(--bg-flyout);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-flyout);
    pointer-events: none;
    word-break: break-word;
    overflow: hidden;
    animation: rex-slide-up var(--dur-normal) var(--ease-out);
  }
  .toast::before {
    content: "";
    position: absolute;
    left: 0;
    top: var(--sp-4);
    bottom: var(--sp-4);
    width: 3px;
    border-radius: 0 2px 2px 0;
    background: var(--accent);
  }
</style>
