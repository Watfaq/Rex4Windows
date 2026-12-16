<script lang="ts">
  // Actions other clients ask this one to perform (client_perform_requested), which
  // is how `rex open <file or url>` on a server reaches this window. Every request
  // is answered (client.reply), so the CLI never waits for nothing:
  // - client.url.open with a web link: opened in the default browser.
  // - client.url.open with a file on the server: images, Markdown and text are shown
  //   in the file preview, with "Open on this PC"; anything else is downloaded to
  //   Downloads\Rex\<server> and opened with its default app (programs and scripts
  //   are only shown in their folder).
  // - any other action: not_supported.
  // The reply waits up to REPLY_MS for the outcome, so a missing file is reported
  // to the CLI; a slower download is answered as started and goes on.
  import { onMount, untrack } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { invoke } from "@tauri-apps/api/core";
  import { rex, type ServerInfo } from "./rex";
  import { openLink } from "./termLinks";
  import { notify } from "./notify.svelte";
  import { procs } from "./procinfo.svelte";
  import { openTarget, previewable } from "./openRequest";
  import { fileRead, type FileData } from "./g/files";
  import FileView from "./g/FileView.svelte";

  let { servers }: { servers: () => ServerInfo[] } = $props();

  const REPLY_MS = 7000;
  type Preview = { server: string; host: string; path: string; data: FileData };
  let previews = $state<Preview[]>([]);
  const cur = $derived(previews[0] ?? null);
  let viewOpen = $state(false);
  /** For self-tests: each request and what came of it. */
  export const log: Record<string, unknown>[] = [];

  const hostOf = (server: string) => servers().find((s) => s.id === server)?.label ?? server;

  // One preview at a time: closing it shows the next.
  let showing = false;
  $effect(() => {
    const open = viewOpen;
    void previews.length;
    untrack(() => {
      if (!open && showing) {
        showing = false;
        previews.shift();
      }
      if (!open && previews.length) {
        showing = true;
        viewOpen = true;
      }
    });
  });

  /** Download to Downloads\Rex\<host>, then open (or only show in its folder). */
  async function fetchAndOpen(server: string, host: string, path: string, reveal = false) {
    const name = path.split(/[\\/]/).pop() || path;
    const key = `open|${server}|${path}`;
    notify(`Downloading ${name} from ${host}…`, "info", { key });
    try {
      const local = await invoke<string>("rex_file_fetch", { server, path, host });
      const r = await invoke<{ opened: boolean; revealed: boolean }>("rex_open_local", { path: local, reveal });
      notify(r.opened ? `Opened ${name} from ${host}` : `Downloaded ${name} from ${host} to ${local}`, "success", { key });
      return { local, ...r };
    } catch (e) {
      notify(`Couldn't open ${name} from ${host}: ${e}`, "error", { key });
      throw e;
    }
  }

  async function perform(server: string, ev: any): Promise<unknown> {
    if (ev.action !== "client.url.open") throw { code: "not_supported", message: `Rex4Windows doesn't perform ${ev.action}` };
    const info = ev.session_id && ev.block_id ? procs.get(server, ev.session_id, ev.block_id) : undefined;
    const t = openTarget(ev.args?.url, info?.pwd?.path ?? info?.fg?.cwd);
    if (t.kind === "bad") throw { code: "bad_request", message: t.why };
    if (t.kind === "web") {
      if (!(await openLink(t.url))) throw { code: "internal", message: `couldn't open ${t.url}` };
      return { opened: t.url };
    }
    const host = hostOf(server);
    if (previewable(t.path)) {
      const data = await fileRead(server, t.path);
      previews.push({ server, host, path: t.path, data });
      return { shown: t.path };
    }
    const r = await fetchAndOpen(server, host, t.path);
    return { downloaded: r.local, opened: r.opened };
  }

  async function onPerform(server: string, ev: any) {
    if (!ev?.call_id) return;
    const entry: Record<string, unknown> = { call: ev.call_id, server, action: ev.action, args: ev.args, from: ev.requester?.info?.name };
    log.push(entry);
    const work = perform(server, ev).then(
      (result) => ({ result: result ?? null }),
      (e) => ({ error: e?.code ? e : { code: "internal", message: String(e).replace(/^.*?failed: /, "") } }),
    );
    const late = new Promise<{ result: unknown }>((r) => setTimeout(() => r({ result: { started: true } }), REPLY_MS));
    const answer = await Promise.race([work, late]);
    Object.assign(entry, answer);
    try {
      await rex.call(server, "client.reply", { call_id: ev.call_id, ...answer });
    } catch (e) {
      entry.replyFailed = String(e);
    }
    // Answered as started: still say if it failed later (fetchAndOpen already toasts).
    work.then((a) => Object.assign(entry, { final: a }));
  }

  onMount(() => {
    const un = listen<{ server: string; event: any }>("rex-event", (e) => {
      if (e.payload.event?.type === "client_perform_requested") onPerform(e.payload.server, e.payload.event.payload);
    });
    return () => void un.then((f) => f());
  });

  export const closePreview = () => (viewOpen = false);
  export const snapshot = () => ({ log: JSON.parse(JSON.stringify(log)), previews: previews.map((p) => ({ server: p.server, path: p.path, kind: p.data.kind })), viewOpen });
</script>

{#if cur}
  <FileView
    bind:open={viewOpen}
    server={cur.server}
    path={cur.path}
    initial={cur.data}
    from={cur.host}
    onopen={() => void fetchAndOpen(cur.server, cur.host, cur.path).catch(() => {})}
  />
{/if}
