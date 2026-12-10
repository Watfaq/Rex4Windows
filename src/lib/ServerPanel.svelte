<script lang="ts">
  // Per-server panel: status/logs/stop/start, forwards, file copy, hosts, pairing.
  import { clip } from "$lib/clip";
  import { onMount, onDestroy } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { rex, type ServerInfo, type Session } from "$lib/rex";
  import { agent } from "$lib/agent.svelte";
  import { rexUpdates } from "$lib/rexUpdates.svelte";
  import { settings, setSetting } from "$lib/settings.svelte";
  import {
    tools,
    listForwards,
    closeForwards,
    forwardArgs,
    serverLogs,
    ensureToolSession,
    hostsList,
    hostsPut,
    hostsRemove,
    pairing as pairingApi,
    type Forward,
    type ForwardProc,
    type ForwardKind,
    type Host,
    type Pairing,
    type PanelTab,
  } from "$lib/tools";

  let {
    server,
    servers,
    tab = $bindable("status"),
    files = [],
    onclose,
  }: {
    server: ServerInfo;
    servers: ServerInfo[];
    tab?: PanelTab;
    files?: string[];
    onclose: () => void;
  } = $props();

  const id = $derived(server.id);
  agent.refresh();

  function toggleAgent(on: boolean) {
    const off = settings["agent.forwardOff"].filter((x) => x !== id);
    if (!on) off.push(id);
    setSetting("agent.forwardOff", off);
    if (on && !settings["agent.forward"]) setSetting("agent.forward", true);
    if (!on) agent.stop(id);
  }
  const isLocal = $derived(server.kind === "local");
  const connected = $derived(server.status === "connected");
  let msg = $state("");
  let busy = $state(false);

  async function guard<T>(what: string, f: () => Promise<T>): Promise<T | undefined> {
    busy = true;
    msg = "";
    try {
      return await f();
    } catch (e) {
      msg = `${what}: ${e instanceof Error ? e.message : e}`;
    } finally {
      busy = false;
    }
  }

  // ------------------------------------------------------------ sessions
  let sessionsBy = $state<Record<string, Session[]>>({});
  async function loadSessions(srv: string) {
    try {
      sessionsBy[srv] = (await rex.call(srv, "session.list")).sessions ?? [];
    } catch {
      sessionsBy[srv] = [];
    }
    return sessionsBy[srv];
  }
  const sessionLabel = (srv: string, sid: string) => sessionsBy[srv]?.find((s) => s.session_id === sid)?.label ?? sid.slice(-6);

  // ------------------------------------------------------------ status
  let version = $state<any>(null);
  let status = $state<any>(null);
  let whoami = $state<any>(null);
  let cliTarget = $state<{ target?: string; error?: string }>({});
  let logs = $state("");
  let reloadResult = $state<any>(null);

  async function loadStatus() {
    cliTarget = await tools.cliTarget(id).catch((e) => ({ error: `${e}` }));
    if (!connected) {
      status = version = whoami = null;
      return;
    }
    await guard("status", async () => {
      [version, status, whoami] = await Promise.all([
        rex.call(id, "server.version"),
        rex.call(id, "server.status"),
        rex.call(id, "server.whoami").catch(() => null),
      ]);
    });
  }

  async function loadLogs() {
    await guard("logs", async () => (logs = await serverLogs(id, 200)));
  }

  async function reloadConfig() {
    if (!confirm(`Reload the configuration file of "${server.label}"? Every client fetches its keymap again.`)) return;
    await guard("config reload", async () => {
      reloadResult = await rex.call(id, "server.config_reload");
      await loadStatus();
    });
  }

  async function stopServer() {
    const n = status?.session_count ?? "?";
    if (!confirm(`Stop the server "${server.label}"?\n\nIts ${n} session(s) and every program running in them end.`)) return;
    await guard("stop", async () => {
      await rex.call(id, "server.stop", {});
      msg = "Server stopped.";
    });
  }

  async function startServer() {
    await guard("start", async () => {
      const o = await tools.serverStart();
      if (o.code !== 0) throw new Error((o.stderr || o.stdout).trim());
      msg = "Server started.";
      // The reconnect loop picks it up; this just hurries it along.
      rex.connect(id).then(loadStatus, () => {});
    });
  }

  // ------------------------------------------------------------ forwards
  let forwards = $state<Forward[]>([]);
  let procs = $state<ForwardProc[]>([]);
  let fwdKind = $state<ForwardKind>("open");
  let fwdTarget = $state("");
  let fwdBind = $state("");
  let fwdPort = $state("");
  let fwdSession = $state("");
  let lastUrl = $state("");

  async function loadForwards() {
    await loadSessions(id);
    procs = (await tools.forwardProcs()).filter((p) => p.server === id);
    await guard("forward ls", async () => (forwards = await listForwards(id)));
  }

  async function newForward(e: Event) {
    e.preventDefault();
    await guard("forward", async () => {
      const session = fwdSession || (await ensureToolSession(id));
      const p = await tools.forwardSpawn(id, forwardArgs(fwdKind, { target: fwdTarget.trim(), session, bind: fwdBind.trim(), port: fwdPort.trim() }));
      lastUrl = p.output.find((l) => /^\w+:\/\//.test(l)) ?? p.output[0] ?? "";
      fwdTarget = "";
      await loadForwards();
    });
  }

  async function closeForward(f: Forward) {
    if (!confirm(`Close the forward ${f.listen ?? ""} → ${f.connect ?? ""}?`)) return;
    await guard("forward close", async () => {
      await closeForwards(id, f.session_id, [f.block_id]);
      await loadForwards();
    });
  }

  async function closeOrphans() {
    const sids = [...new Set(forwards.filter((f) => f.state === "orphaned").map((f) => f.session_id))];
    if (!sids.length || !confirm(`Close ${forwards.filter((f) => f.state === "orphaned").length} orphaned forward(s)?`)) return;
    await guard("forward close", async () => {
      for (const s of sids) await closeForwards(id, s, "orphaned");
      await loadForwards();
    });
  }

  async function killProc(p: ForwardProc) {
    if (p.running && !confirm("Kill this forward's process? Its block stays behind as an orphan; prefer Close in the list above.")) return;
    await tools.forwardKill(p.id);
    setTimeout(loadForwards, 500);
  }

  const urlOf = (p: ForwardProc) => p.output.find((l) => /^\w+:\/\//.test(l)) ?? "";

  // ------------------------------------------------------------ files
  let fromServer = $state<string>("pc");
  let toServer = $state<string>("");
  let fromSession = $state("");
  let toSession = $state("");
  let sources = $state("");
  let dest = $state("");
  let recursive = $state(false);
  let copyLog = $state<string[]>([]);
  let copying = $state(false);
  const cliServers = $derived(servers.filter((s) => s.kind !== "wsl"));

  async function sessionFor(srv: string, picked: string) {
    if (srv === "pc") return null;
    if (picked) return picked;
    const list = sessionsBy[srv] ?? (await loadSessions(srv));
    return list[0]?.session_id ?? (await ensureToolSession(srv));
  }

  async function doCopy(e?: Event) {
    e?.preventDefault();
    const job = `copy-${Date.now()}`;
    copying = true;
    msg = "";
    copyLog = [`${fromServer === "pc" ? "This PC" : fromServer} → ${toServer === "pc" ? "This PC" : toServer}`];
    const un = await listen<{ job: string; line: string }>("rex-copy-progress", (ev) => {
      if (ev.payload.job === job) copyLog = [...copyLog.slice(-30), ev.payload.line];
    });
    try {
      const from = { server: fromServer === "pc" ? null : fromServer, session: await sessionFor(fromServer, fromSession) };
      const to = { server: toServer === "pc" ? null : toServer, session: await sessionFor(toServer, toSession) };
      await tools.copy(job, from, sources.split(/\r?\n/), to, dest, recursive);
      copyLog = [...copyLog, "Done."];
    } catch (err) {
      copyLog = [...copyLog, `Failed: ${err}`];
    } finally {
      un();
      copying = false;
    }
  }

  function swapSides() {
    [fromServer, toServer] = [toServer, fromServer];
    [fromSession, toSession] = [toSession, fromSession];
  }

  $effect(() => {
    for (const s of [fromServer, toServer]) if (s && s !== "pc" && !sessionsBy[s]) loadSessions(s);
  });

  // ------------------------------------------------------------ hosts
  let hosts = $state<Host[]>([]);
  let hostDiag = $state<any[]>([]);
  let editing = $state<Host | null>(null);
  let hostLabel = $state("");
  let hostEndpoints = $state("");
  let hostIcon = $state("");

  async function loadHosts() {
    await guard("hosts.list", async () => {
      const r = await hostsList(id);
      hosts = r.hosts ?? [];
      hostDiag = r.diagnostics ?? [];
    });
  }

  function editHost(h: Host | null) {
    editing = h ?? { label: "", endpoints: [] };
    hostLabel = h?.label ?? "";
    hostEndpoints = (h?.endpoints ?? []).join("\n");
    hostIcon = h?.icon ?? "";
  }

  async function saveHost(e: Event) {
    e.preventDefault();
    if (!editing) return;
    const host: Host = {
      ...editing,
      label: hostLabel.trim(),
      endpoints: hostEndpoints.split(/[\s,]+/).filter(Boolean),
      ...(hostIcon.trim() ? { icon: hostIcon.trim() } : {}),
    };
    if (!hostIcon.trim()) delete host.icon;
    if (!host.id) host.added_from = "Rex4Windows";
    await guard("hosts.put", async () => {
      await hostsPut(id, host);
      editing = null;
      await loadHosts();
    });
  }

  async function removeHost(h: Host) {
    const extra = h.source ? `\n\nIt is declared in ${h.source}; removing hides it until a put with the same ID.` : "";
    if (!h.id || !confirm(`Remove host "${h.label}" from ${server.label}'s host list?${extra}`)) return;
    await guard("hosts.remove", async () => {
      await hostsRemove(id, h.id!);
      await loadHosts();
    });
  }

  // ------------------------------------------------------------ pairing
  let pair = $state<Pairing | null>(null);
  let pairLink = $state("");
  let pairName = $state("");
  let pairTimer: ReturnType<typeof setInterval> | null = null;

  async function loadPairing() {
    await guard("pairing", async () => {
      pair = (await pairingApi.status(id)) ?? null;
      if (!pair) msg = "This server doesn't offer pairing (or not over this connection).";
    });
    pollPairing();
  }

  function pollPairing() {
    const open = pair?.open_until && new Date(pair.open_until).getTime() > Date.now();
    if (open && !pairTimer && tab === "pairing") {
      pairTimer = setInterval(async () => {
        pair = (await pairingApi.status(id).catch(() => pair)) ?? null;
        if (!pair?.open_until || new Date(pair.open_until).getTime() < Date.now()) stopPoll();
      }, 1000);
    } else if (!open) stopPoll();
  }
  function stopPoll() {
    if (pairTimer) clearInterval(pairTimer);
    pairTimer = null;
    if (!pair?.open_until) pairLink = "";
  }

  async function openPairing() {
    await guard("pairing.open", async () => {
      msg = "Opening pairing (can take up to 30 s)…";
      const r = await pairingApi.open(id, pairName.trim() || undefined);
      pairLink = r.link;
      pair = r.pairing;
      msg = "";
      pollPairing();
    });
  }

  async function confirmDevice() {
    const r = pair?.request;
    if (!r) return;
    if (!confirm(`Pair "${r.name ?? "unnamed device"}"?\n\nOnly confirm if the device shows the code ${r.code}.`)) return;
    await guard("pairing.confirm", async () => {
      pair = (await pairingApi.confirm(id, r.device_id)).pairing;
      pairLink = "";
    });
  }
  async function rejectDevice() {
    const r = pair?.request;
    if (r) await guard("pairing.reject", async () => (pair = (await pairingApi.reject(id, r.device_id)).pairing));
  }
  async function closePairing() {
    await guard("pairing.close", async () => {
      pair = (await pairingApi.close(id)).pairing;
      pairLink = "";
      stopPoll();
    });
  }
  async function removeDevice(d: { id: string; name?: string }) {
    if (!confirm(`Unpair "${d.name ?? d.id}"? It can no longer reach this server.`)) return;
    await guard("pairing.remove", async () => (pair = (await pairingApi.remove(id, d.id)).pairing));
  }

  // ------------------------------------------------------------ wiring
  function loadTab(t: PanelTab) {
    if (t === "status") loadStatus();
    else if (t === "forwards") loadForwards();
    else if (t === "hosts") loadHosts();
    else if (t === "pairing") loadPairing();
    else if (t === "files") loadSessions(id);
  }

  let lastLoaded = "";
  $effect(() => {
    const key = `${id}/${tab}/${server.status}`;
    if (key !== lastLoaded) {
      lastLoaded = key;
      if (tab !== "pairing") stopPoll();
      loadTab(tab);
    }
  });

  // Dropped files (from This PC) become copy sources to this server.
  $effect(() => {
    if (files.length) {
      fromServer = "pc";
      toServer = id;
      sources = files.join("\n");
      if (!dest) dest = "~/";
      recursive = true;
      tab = "files";
    }
  });

  onMount(() => {
    if (!toServer) toServer = id;
    const un = listen("rex-forwards-changed", () => {
      if (tab === "forwards") tools.forwardProcs().then((p) => (procs = p.filter((x) => x.server === id)));
    });
    (window as any).__rexPanel = {
      get forwards() { return forwards; },
      get procs() { return procs; },
      get hosts() { return hosts; },
      get pair() { return pair; },
      get pairLink() { return pairLink; },
      get status() { return status; },
      get copyLog() { return copyLog; },
      get msg() { return msg; },
      get logs() { return logs; },
      loadForwards, loadHosts, loadPairing, loadStatus, loadLogs,
      setCopy: (o: { from: string; to: string; sources: string; dest: string; recursive?: boolean; fromSession?: string; toSession?: string }) => {
        fromServer = o.from; toServer = o.to; sources = o.sources; dest = o.dest; recursive = !!o.recursive;
        fromSession = o.fromSession ?? ""; toSession = o.toSession ?? "";
      },
      doCopy,
    };
    return () => un.then((f) => f());
  });
  onDestroy(() => {
    stopPoll();
    delete (window as any).__rexPanel;
  });

  const fmtTime = (t?: string) => (t ? new Date(t).toLocaleString() : "");
  const tabs: [PanelTab, string][] = [
    ["status", "Status"],
    ["forwards", "Forwards"],
    ["files", "Files"],
    ["hosts", "Hosts"],
    ["pairing", "Pairing"],
  ];
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="backdrop" onclick={(e) => e.target === e.currentTarget && onclose()}>
  <div class="panel" data-drop-server={id} role="dialog" aria-label="Server {server.label}">
    <header>
      <span class="dot {server.status}"></span>
      <strong>{server.label}</strong>
      <span class="dim">{server.kind} · {server.address}</span>
      <span class="grow"></span>
      <button class="small ghost" onclick={onclose} title="Close">×</button>
    </header>
    <nav>
      {#each tabs as [t, label] (t)}
        <button class:active={tab === t} onclick={() => (tab = t)} data-tab={t}>{label}</button>
      {/each}
    </nav>
    {#if msg}<div class="msg">{msg}</div>{/if}
    <div class="body">
      {#if tab === "status"}
        {#if !connected}
          <p class="dim">The server is {server.status}{server.error ? `: ${server.error}` : ""}.</p>
          {#if isLocal}
            <button onclick={startServer} disabled={busy}>Start server (rex server start)</button>
          {/if}
        {/if}
        {#if version}
          <table class="kv">
            <tbody>
              <tr><th>Version</th><td>{version.rex_version} ({version.platform}, API {version.api_revision}{version.commit ? `, ${version.commit.slice(0, 8)}` : ""})</td></tr>
              {#if rexUpdates.forServer(id)}
                {@const u = rexUpdates.forServer(id)!}
                <tr data-rex-update={u.latest.version}>
                  <th>Update</th>
                  <td>
                    <strong>Rex {u.latest.version} is available</strong> (this server runs {u.current}).
                    {#if u.command}<div class="upd"><code class="mono" data-rex-update-cmd>{u.command}</code><button onclick={() => clip.write(u.command!)}>Copy</button></div>{/if}
                    <div class="dim">{u.note}</div>
                  </td>
                </tr>
              {/if}
              {#if status}
                <tr><th>PID</th><td>{status.pid}</td></tr>
                <tr><th>Started</th><td>{fmtTime(status.started_at)}</td></tr>
                <tr><th>Sessions</th><td>{status.session_count}</td></tr>
                <tr><th>Exit when empty</th><td>{status.exit_empty ? "yes" : "no"}</td></tr>
                <tr><th>Config</th><td>generation {status.config?.generation}{status.config?.hash ? ` · ${status.config.hash.slice(0, 12)}` : " · no file"}</td></tr>
                {#if status.tailscale}<tr><th>Tailscale</th><td>{status.tailscale.state}{status.tailscale.dns_name ? ` · ${status.tailscale.dns_name}` : ""}</td></tr>{/if}
                {#if status.pairing}<tr><th>Pairing</th><td>{status.pairing.state} · {status.pairing.devices?.length ?? 0} device(s)</td></tr>{/if}
                <tr><th>Host ID</th><td class="mono">{status.host_id ?? "–"}</td></tr>
              {/if}
              {#if whoami}<tr><th>You</th><td class="mono">{JSON.stringify(whoami)}</td></tr>{/if}
              <tr><th>CLI target</th><td class="mono">{cliTarget.target ?? cliTarget.error ?? ""}</td></tr>
              <tr data-agent-row>
                <th>SSH agent</th>
                <td>
                  {#if server.kind === "local"}
                    {#if agent.status.local}This PC's agent, relayed for terminals opened here (<span class="mono">{agent.status.local}</span>){:else}Not relayed{agent.status.local_error ? `: ${agent.status.local_error}` : ""}{/if}
                  {:else if /^ssh:\/\//i.test(server.address)}
                    {@const fw = agent.status.forwards.filter((f) => f.server === id)}
                    <label class="agent-toggle"><input type="checkbox" checked={!settings["agent.forwardOff"].includes(id) && settings["agent.forward"]} onchange={(e) => toggleAgent(e.currentTarget.checked)} /> Use this PC's agent (e.g. 1Password) in sessions here</label>
                    {#if fw.length}<div class="dim">Forwarded to {fw.filter((f) => f.running).length} of {fw.length} opened session(s){#each fw.filter((f) => f.error) as f (f.session)}<br />{f.session.slice(-6)}: {f.error}{/each}</div>{/if}
                    {#each Object.entries(agent.skipped).filter(([k]) => k.startsWith(`${id}|`)) as [k, who] (k)}<div class="dim">{k.slice(-6)}: kept the agent {who} forwards</div>{/each}
                  {:else}
                    The server's own agent
                  {/if}
                </td>
              </tr>
            </tbody>
          </table>
          {#if status?.listeners?.length}
            <h4>Listeners</h4>
            <table class="list">
              <thead><tr><th>Endpoint</th><th>Transport</th><th>Admission</th><th>Addresses</th></tr></thead>
              <tbody>
                {#each status.listeners as l (l.endpoint)}
                  <tr class="listener">
                    <td class="mono">{l.endpoint}{l.primary ? " (primary)" : ""}</td>
                    <td>{l.transport}</td>
                    <td>{l.admission ?? ""}</td>
                    <td class="mono">{(l.addresses ?? []).join(", ")}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
        {/if}
        <div class="row">
          <button onclick={loadStatus} disabled={busy}>Refresh</button>
          {#if isLocal && connected}
            <button onclick={reloadConfig} disabled={busy}>Reload config</button>
            <button class="danger" onclick={stopServer} disabled={busy}>Stop server…</button>
          {:else if connected}
            <span class="dim">Config reload and stop work only over the server's own pipe or socket (This PC).</span>
          {/if}
        </div>
        {#if reloadResult}
          <p class="dim">Reloaded: generation {reloadResult.generation}, {reloadResult.diagnostics?.length ?? 0} problem(s).</p>
          {#each reloadResult.diagnostics ?? [] as d, i (i)}
            <div class="diag {d.severity}">{d.source ?? ""} {d.message}</div>
          {/each}
        {/if}
        {#if isLocal}
          <h4>Logs <button class="small" onclick={loadLogs} disabled={busy}>Tail</button></h4>
          {#if logs}<pre class="logs">{logs}</pre>{/if}
        {/if}
      {:else if tab === "forwards"}
        {#if cliTarget.error}<p class="dim">{cliTarget.error}</p>{/if}
        <table class="list">
          <thead><tr><th>Dir</th><th>Listen</th><th>Connect</th><th>State</th><th>Conns</th><th>Client</th><th>Session</th><th></th></tr></thead>
          <tbody>
            {#each forwards as f (f.block_id)}
              <tr class="forward">
                <td title={f.direction === "local" ? "this machine → server (-L)" : "server → this machine (-R)"}>{f.direction === "local" ? "PC → srv" : "srv → PC"}</td>
                <td class="mono">{f.listen ?? "–"}</td>
                <td class="mono">{f.connect ?? "–"}</td>
                <td class:warn={f.state === "orphaned"}>{f.state}</td>
                <td>{f.connections ?? 0}</td>
                <td>{f.client_label ?? ""}</td>
                <td>{sessionLabel(id, f.session_id)}</td>
                <td>
                  {#if f.direction === "local" && f.listen}
                    <button class="small" onclick={() => openUrl(`http://${f.listen!.replace(/^0\.0\.0\.0|^\*/, "localhost")}/`)}>Open</button>
                  {/if}
                  <button class="small danger" onclick={() => closeForward(f)}>Close</button>
                </td>
              </tr>
            {:else}
              <tr><td colspan="8" class="dim">No forwards.</td></tr>
            {/each}
          </tbody>
        </table>
        <div class="row">
          <button onclick={loadForwards} disabled={busy}>Refresh</button>
          {#if forwards.some((f) => f.state === "orphaned")}<button onclick={closeOrphans}>Close orphaned</button>{/if}
        </div>
        <h4>New forward</h4>
        <form class="grid" onsubmit={newForward}>
          <label>Kind
            <select bind:value={fwdKind}>
              <option value="open">Open: a port here → a URL/port the server reaches</option>
              <option value="share">Share: a port on the server → a URL/port here</option>
              <option value="L">-L [bind:]port:host:hostport</option>
              <option value="R">-R [bind:]port:host:hostport</option>
            </select>
          </label>
          <label>Target
            <input bind:value={fwdTarget} required placeholder={fwdKind === "open" ? "http://localhost:8080, host:port, port, or a block" : fwdKind === "share" ? "http://localhost:3000 or port" : "8080:localhost:80"} />
          </label>
          {#if fwdKind === "open" || fwdKind === "share"}
            <label>Bind <input bind:value={fwdBind} placeholder="127.0.0.1 (* = all)" /></label>
            <label>Port <input bind:value={fwdPort} placeholder="free port" /></label>
          {/if}
          <label>Session
            <select bind:value={fwdSession}>
              <option value="">rex4windows-tools (created if needed)</option>
              {#each sessionsBy[id] ?? [] as s (s.session_id)}<option value={s.session_id}>{s.label}</option>{/each}
            </select>
          </label>
          <div><button type="submit" disabled={busy || !!cliTarget.error}>Start forward</button></div>
        </form>
        {#if lastUrl}
          <p>Listening: <span class="mono">{lastUrl}</span>
            {#if /^https?:/.test(lastUrl)}<button class="small" onclick={() => openUrl(lastUrl)}>Open in browser</button>{/if}
            <button class="small" onclick={() => clip.write(lastUrl)}>Copy</button></p>
        {/if}
        {#if procs.length}
          <h4>Run by this app</h4>
          {#each procs as p (p.id)}
            <div class="proc">
              <span class="mono">forward {p.args.join(" ")}</span>
              <span class="dim">{p.running ? "running" : `exited ${p.exit_code}`}</span>
              {#if urlOf(p) && p.running}<button class="small" onclick={() => openUrl(urlOf(p))}>Open</button>{/if}
              <button class="small" onclick={() => killProc(p)}>{p.running ? "Kill" : "Dismiss"}</button>
              {#if p.output.length}<div class="dim mono">{p.output.slice(-3).join(" · ")}</div>{/if}
            </div>
          {/each}
        {/if}
        <h4>SSH agent</h4>
        <p class="dim">
          <code>rex forward ssh-agent</code> needs Unix sockets at both ends: neither this machine nor the server may run
          Windows, so it isn't offered from Rex4Windows. Forwards are kept alive by this app and stop when it quits.
        </p>
      {:else if tab === "files"}
        <form class="files" onsubmit={doCopy}>
          <fieldset>
            <legend>From</legend>
            <select bind:value={fromServer}>
              <option value="pc">This PC</option>
              {#each cliServers as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
            </select>
            {#if fromServer !== "pc"}
              <select bind:value={fromSession} title="Session that holds the copy's fs block">
                <option value="">first session</option>
                {#each sessionsBy[fromServer] ?? [] as s (s.session_id)}<option value={s.session_id}>{s.label}</option>{/each}
              </select>
            {/if}
            <textarea bind:value={sources} rows="4" placeholder={fromServer === "pc" ? "C:\\path\\file.txt (one per line), or drop files here" : "~/file.txt, /C:/data/*.log (one per line)"}></textarea>
          </fieldset>
          <button type="button" class="small" onclick={swapSides} title="Swap">⇅</button>
          <fieldset>
            <legend>To</legend>
            <select bind:value={toServer}>
              <option value="pc">This PC</option>
              {#each cliServers as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
            </select>
            {#if toServer !== "pc"}
              <select bind:value={toSession} title="Session that holds the copy's fs block">
                <option value="">first session</option>
                {#each sessionsBy[toServer] ?? [] as s (s.session_id)}<option value={s.session_id}>{s.label}</option>{/each}
              </select>
            {/if}
            <input bind:value={dest} required placeholder={toServer === "pc" ? "C:\\Users\\me\\Downloads\\" : "~/ or /C:/data/"} />
          </fieldset>
          <label><input type="checkbox" bind:checked={recursive} /> Directories (-r)</label>
          <div class="row">
            <button type="submit" disabled={copying || !sources.trim() || !dest.trim()}>{copying ? "Copying…" : "Copy"}</button>
            <span class="dim">Server paths are relative to the home directory; <code>/C:/x</code> is C:\x on a Windows server. Server → server goes through a temp folder on this PC.</span>
          </div>
        </form>
        {#if copyLog.length}<pre class="logs">{copyLog.join("\n")}</pre>{/if}
      {:else if tab === "hosts"}
        <table class="list">
          <thead><tr><th>Label</th><th>Endpoints</th><th>From</th><th>Updated</th><th></th></tr></thead>
          <tbody>
            {#each hosts as h (h.id ?? h.label)}
              <tr class="host">
                <td>{h.label}{h.icon ? ` (${h.icon})` : ""}</td>
                <td class="mono">{(h.endpoints ?? []).join(", ")}</td>
                <td>{h.source ?? h.added_from ?? ""}</td>
                <td>{fmtTime(h.updated_at)}</td>
                <td>
                  <button class="small" onclick={() => editHost(h)}>Edit</button>
                  <button class="small danger" onclick={() => removeHost(h)}>Remove</button>
                </td>
              </tr>
            {:else}
              <tr><td colspan="5" class="dim">No hosts.</td></tr>
            {/each}
          </tbody>
        </table>
        {#each hostDiag as d, i (i)}<div class="diag {d.severity}">{d.source ?? ""} {d.message}</div>{/each}
        <div class="row">
          <button onclick={loadHosts} disabled={busy}>Refresh</button>
          <button onclick={() => editHost(null)}>＋ Add host</button>
        </div>
        {#if editing}
          <form class="grid" onsubmit={saveHost}>
            <label>Label <input bind:value={hostLabel} required maxlength="64" /></label>
            <label>Endpoints <textarea bind:value={hostEndpoints} rows="2" required placeholder="studio.tail1234.ts.net, ssh://me@box, https://host"></textarea></label>
            <label>Icon <input bind:value={hostIcon} placeholder="optional" /></label>
            <div class="row">
              <button type="submit" disabled={busy}>{editing.id ? "Save" : "Add"}</button>
              <button type="button" onclick={() => (editing = null)}>Cancel</button>
            </div>
          </form>
        {/if}
      {:else if tab === "pairing"}
        {#if !isLocal}
          <p class="dim">Pairing is managed only over the server's own pipe or socket. Open the panel of This PC on that machine.</p>
        {/if}
        {#if pair}
          <table class="kv">
            <tbody>
              <tr><th>State</th><td>{pair.state}{pair.error ? ` · ${pair.error}` : ""}</td></tr>
              <tr><th>Window</th><td>{pair.open_until ? `open until ${fmtTime(pair.open_until)}` : "closed"}</td></tr>
            </tbody>
          </table>
          {#if pairLink}
            <div class="link">
              <div class="dim">Pairing link (one device, until the window closes; don't share it elsewhere):</div>
              <code class="mono">{pairLink}</code>
              <button class="small" onclick={() => clip.write(pairLink)}>Copy</button>
            </div>
          {/if}
          {#if pair.request}
            <div class="request">
              <div><strong>{pair.request.name ?? "A device"}</strong> asks to pair ({fmtTime(pair.request.requested_at)})</div>
              <div class="code">{pair.request.code}</div>
              <div class="dim">Confirm only if the device shows this same code.</div>
              <button onclick={confirmDevice} disabled={busy}>Confirm</button>
              <button class="danger" onclick={rejectDevice} disabled={busy}>Reject</button>
            </div>
          {/if}
          <h4>Paired devices</h4>
          {#each pair.devices ?? [] as d (d.id)}
            <div class="device">
              <span>{d.name ?? "unnamed"}</span>
              <span class="dim">{fmtTime(d.paired_at)}{d.connected ? " · connected" : ""}</span>
              <span class="dim mono" title={d.id}>{d.id.slice(0, 20)}…</span>
              <button class="small danger" onclick={() => removeDevice(d)}>Unpair</button>
            </div>
          {:else}
            <p class="dim">None.</p>
          {/each}
        {/if}
        {#if isLocal}
          <div class="row">
            <input bind:value={pairName} placeholder="Name the link gives this server (optional)" />
            <button onclick={openPairing} disabled={busy}>{pair?.open_until ? "New link" : "Open pairing"}</button>
            {#if pair?.open_until}<button onclick={closePairing} disabled={busy}>Close window</button>{/if}
            <button onclick={loadPairing} disabled={busy}>Refresh</button>
          </div>
        {/if}
      {/if}
    </div>
  </div>
</div>

<style>
.backdrop {
    position: fixed;
    inset: 0;
    background: var(--bg-smoke);
    z-index: 2000;
    display: flex;
    align-items: center;
    justify-content: center;
    animation: rex-fade-in var(--dur-normal) var(--ease-std);
  }
  .panel {
    width: min(900px, 94vw);
    height: min(640px, 92vh);
    display: flex;
    flex-direction: column;
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    color: var(--text-1);
    background: var(--bg-dialog);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-dialog);
    overflow: hidden;
    animation: rex-pop-in var(--dur-slow) var(--ease-out);
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    padding: var(--sp-5) var(--sp-4) var(--sp-2) var(--sp-8);
  }
  header strong {
    font-family: var(--font-display);
    font-size: var(--fs-subtitle);
    font-weight: var(--fw-semibold);
  }
  nav {
    display: flex;
    gap: var(--sp-1);
    padding: 0 var(--sp-6);
    border-bottom: 1px solid var(--stroke-divider);
  }
  nav button {
    position: relative;
    height: 36px;
    padding: 0 var(--sp-4);
    color: var(--text-2);
    background: transparent;
    border: none;
    border-radius: var(--r-sm) var(--r-sm) 0 0;
  }
  nav button:hover {
    color: var(--text-1);
    background: transparent;
  }
  nav button:active {
    color: var(--text-3);
    background: transparent;
  }
  nav button.active {
    color: var(--text-1);
    font-weight: var(--fw-semibold);
    background: transparent;
  }
  nav button.active::after {
    content: "";
    position: absolute;
    left: 50%;
    bottom: 0;
    width: 16px;
    height: 3px;
    margin-left: -8px;
    border-radius: 2px;
    background: var(--accent);
    animation: tab-pill-in var(--dur-normal) var(--ease-out);
  }
  @keyframes tab-pill-in {
    from {
      transform: scaleX(0);
    }
  }
  .body {
    flex: 1;
    overflow: auto;
    padding: var(--sp-5) var(--sp-8) var(--sp-6);
  }
  .msg {
    padding: var(--sp-4) var(--sp-8);
    font-size: var(--fs-caption);
    color: var(--text-1);
    background: var(--warn-bg);
    border-bottom: 1px solid var(--stroke-divider);
    word-break: break-word;
  }
  .grow {
    flex: 1;
  }
  .dim {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    word-break: break-all;
  }
  code {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
  .warn {
    color: var(--warn);
  }
  p {
    margin: var(--sp-4) 0;
  }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-3);
    height: var(--control-h);
    padding: 0 var(--sp-5);
    box-sizing: border-box;
    font: inherit;
    color: var(--text-1);
    background: var(--fill-control);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--stroke-control-strong);
    border-radius: var(--r-sm);
    white-space: nowrap;
    cursor: default;
    transition:
      background-color var(--dur-fast) var(--ease-std),
      color var(--dur-fast) var(--ease-std);
  }
  button:hover {
    background: var(--fill-control-hover);
  }
  button:active {
    background: var(--fill-control-pressed);
    color: var(--text-2);
  }
  button:disabled {
    color: var(--text-disabled);
    background: var(--fill-control-pressed);
    pointer-events: none;
  }
  button[type="submit"] {
    color: var(--on-accent);
    background: var(--accent);
    border-color: transparent;
  }
  button[type="submit"]:hover {
    background: var(--accent-hover);
  }
  button[type="submit"]:active {
    color: var(--on-accent);
    background: var(--accent-pressed);
  }
  button[type="submit"]:disabled {
    color: var(--text-disabled);
    background: var(--fill-control-pressed);
    border-color: var(--stroke-control);
  }
  button.small {
    height: var(--control-h-sm);
    padding: 0 var(--sp-4);
    font-size: var(--fs-caption);
    vertical-align: middle;
  }
  .ghost {
    background: transparent;
    border-color: transparent;
  }
  .ghost:hover {
    background: var(--fill-subtle-hover);
  }
  .ghost:active {
    background: var(--fill-subtle-pressed);
  }
  header .ghost {
    width: 32px;
    height: 32px;
    padding: 0;
    font-size: 16px;
    color: var(--text-2);
  }
  header .ghost:hover {
    color: var(--text-1);
  }
  .danger:hover {
    color: var(--err);
    background: color-mix(in srgb, var(--err) 14%, transparent);
  }
  input,
  select,
  textarea {
    min-height: var(--control-h);
    font: inherit;
    color: var(--text-1);
    background: var(--fill-input);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--stroke-control-strong);
    border-radius: var(--r-sm);
    padding: var(--sp-2) var(--sp-4);
    box-sizing: border-box;
    outline: none;
    transition: background-color var(--dur-fast) var(--ease-std);
  }
  select option {
    color: var(--text-1);
    background: var(--bg-flyout);
  }
  input::placeholder,
  textarea::placeholder {
    color: var(--text-3);
  }
  input:hover,
  select:hover,
  textarea:hover {
    background: var(--fill-control-hover);
  }
  input:focus,
  select:focus,
  textarea:focus {
    background: var(--fill-input-focus);
    border-bottom-color: var(--accent);
    box-shadow: inset 0 -1px 0 var(--accent);
  }
  input[type="checkbox"] {
    min-height: 0;
    margin: 0 var(--sp-2) 0 0;
    padding: 0;
    vertical-align: -2px;
    accent-color: var(--accent);
    box-shadow: none;
  }
  textarea {
    width: 100%;
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    resize: vertical;
  }
  table {
    border-collapse: collapse;
    width: 100%;
    margin: var(--sp-2) 0 var(--sp-4);
    font-size: var(--fs-body);
  }
  th,
  td {
    text-align: left;
    padding: var(--sp-3) var(--sp-4);
    vertical-align: top;
  }
  .kv th {
    width: 140px;
    color: var(--text-3);
    font-weight: var(--fw-regular);
  }
  .kv tr + tr th,
  .kv tr + tr td {
    border-top: 1px solid var(--stroke-divider);
  }
  .list thead th {
    color: var(--text-3);
    font-size: var(--fs-caption);
    font-weight: var(--fw-regular);
    border-bottom: 1px solid var(--stroke-divider);
  }
  .list tbody td {
    border-bottom: 1px solid var(--stroke-divider);
  }
  .list tbody tr:last-child td {
    border-bottom: none;
  }
  .list tbody tr:hover {
    background: var(--fill-subtle-hover);
  }
  .list td button + button {
    margin-left: var(--sp-2);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    flex-wrap: wrap;
    margin: var(--sp-5) 0;
  }
  .row input {
    flex: 1;
    min-width: 200px;
  }
  h4 {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    margin: var(--sp-7) 0 var(--sp-3);
    font-size: var(--fs-body);
    font-weight: var(--fw-semibold);
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-5) var(--sp-6);
  }
  .grid label {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  .logs {
    max-height: 260px;
    overflow: auto;
    margin: var(--sp-3) 0;
    color: var(--text-2);
    background: var(--bg-term);
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-md);
    padding: var(--sp-4) var(--sp-5);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
  }
  .files {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .files > label {
    display: inline-flex;
    align-items: center;
    color: var(--text-2);
  }
  .files > button.small {
    align-self: center;
    width: 32px;
    padding: 0;
  }
  fieldset {
    margin: 0;
    padding: var(--sp-3) var(--sp-5) var(--sp-5);
    background: var(--bg-card);
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-4);
  }
  legend {
    padding: 0 var(--sp-2);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  fieldset input {
    flex: 1;
  }
  .proc,
  .device {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-4);
    align-items: center;
    padding: var(--sp-3) 0;
    border-bottom: 1px solid var(--stroke-divider);
  }
  .request {
    position: relative;
    padding: var(--sp-5) var(--sp-6);
    margin: var(--sp-5) 0;
    background: var(--warn-bg);
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
  }
  .request button {
    margin-right: var(--sp-2);
  }
  .code {
    font-size: 28px;
    line-height: 36px;
    letter-spacing: 6px;
    font-family: var(--font-mono);
    margin: var(--sp-4) 0;
  }
  .link {
    margin: var(--sp-5) 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    align-items: flex-start;
  }
  .link code {
    max-width: 100%;
    padding: var(--sp-3) var(--sp-4);
    background: var(--fill-control);
    border: 1px solid var(--stroke-control);
    border-radius: var(--r-sm);
    user-select: text;
  }
  .diag {
    font-size: var(--fs-caption);
    color: var(--warn);
  }
  .diag.error {
    color: var(--err);
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--dot-off);
  }
  .dot.connected {
    background: var(--dot-ok);
  }
  .dot.connecting,
  .dot.reconnecting {
    background: var(--dot-warn);
  }
  .dot.disconnected {
    background: var(--dot-err);
  }
  .agent-toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .upd {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin: var(--sp-2) 0;
  }
  .upd code {
    user-select: all;
  }
</style>
