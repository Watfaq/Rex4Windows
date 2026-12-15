<script lang="ts">
  // The sidebar's Projects view. Each project is a group: its row (OS icons of
  // its hosts, a dot when a program in it waits for input
  // or failed, + for one more session in it) opens the session used last in it;
  // the chevron shows its sessions, and each session's chevron its tabs. The
  // order stays put: by hand (drag a project) or by name, or, if chosen in the
  // ⋯ menu, most recently opened first. Sessions that belong to no project are
  // listed under "Other", by server, with the page's own row.
  import { untrack, type Snippet } from "svelte";
  import { rex, type ServerInfo, type Session, type View, type Win } from "$lib/rex";
  import KindIcon from "$lib/ui/KindIcon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import Menu from "$lib/ui/Menu.svelte";
  import ProgDot from "$lib/StatusDot.svelte";
  import EditableLabel from "$lib/EditableLabel.svelte";
  import { serverKind } from "$lib/progKinds.svelte";
  import { osKind, type Kind } from "$lib/ui/kinds";
  import { settings, setSetting } from "$lib/settings.svelte";
  import { wslFromUnc } from "./paths";
  import { status as progs, worst, type ProgState } from "$lib/status.svelte";
  import { blocksOf, moveToSessionItems } from "$lib/moves";
  import { startDrag } from "$lib/drag.svelte";
  import { stuck } from "$lib/stuck.svelte";
  import { procs, windowTitle } from "$lib/procinfo.svelte";
  import { tabOrigin } from "$lib/tabOrigin.svelte";
  import { projects, sortedProjects, hostSessions, hostCurrent, moveProject, renameProject, removeProject, togglePin, type Project, type ProjectHost } from "./registry.svelte";

  type Props = {
    servers: ServerInfo[];
    sessions: Record<string, Session[]>;
    current: { server: string; session_id: string } | null;
    /** The open session's view (its tabs, live). */
    currentView?: View | null;
    sessionRow: Snippet<[ServerInfo, Session]>;
    onopen: (project: Project, host: ProjectHost) => unknown;
    onopenproject: () => unknown;
    onanotherhost: (project: Project) => unknown;
    onreveal: (host: ProjectHost) => unknown;
    /** One more session in the project's folder. */
    /** mode: "auto" (a worktree if the setting says so), "main" (the main checkout) or "worktree". */
    onnewsession?: (project: Project, host: ProjectHost, mode?: "auto" | "main" | "worktree" | "quick", program?: "terminal" | "claude") => unknown;
    /** project id → what is being made for it ("Making worktree…"), shown as a row until it's there. */
    pending?: Record<string, string>;
    /** Open a session and show one of its tabs. */
    ontab?: (server: string, session: Session, window_id: string) => unknown;
    /** One more tab in a session, where its last used pane is. */
    onnewtab?: (server: string, session: Session) => unknown;
    /** Close a tab (the middle button or the tab menu), as the tab strip does. */
    onclosetab?: (server: string, session: Session, window_id: string) => unknown;
  };
  let { servers, sessions, current, currentView = null, pending = {}, sessionRow, onopen, onopenproject, onanotherhost, onreveal, onnewsession, ontab, onnewtab, onclosetab }: Props = $props();
  /** `${server}|${window_id}`: the tab row whose menu is open, or which is being renamed. */
  let tabMenu = $state<string | null>(null);
  let tabRenaming = $state<string | null>(null);
  async function reView(server: string, sid: string) {
    await new Promise((r) => setTimeout(r, 150));
    views[`${server}|${sid}`] = await rex.call<View>(server, "session.view", { session_id: sid }).catch(() => views[`${server}|${sid}`] ?? null);
  }
  async function tabCall(server: string, s: Session, method: string, payload: Record<string, unknown>) {
    await rex.call(server, method, { session_id: s.session_id, ...payload }).catch(() => {});
    await reView(server, s.session_id);
  }
  async function closeTabRow(server: string, s: Session, wid: string) {
    await onclosetab?.(server, s, wid);
    await reView(server, s.session_id);
  }
  async function closeOtherRows(server: string, s: Session, v: View, wid: string) {
    for (const w of v.windows ?? []) if (w.window_id !== wid) await rex.call(server, "session.close_window", { session_id: s.session_id, window_id: w.window_id, undoable: true }).catch(() => {});
    await reView(server, s.session_id);
  }

  let menu = $state<string | null>(null);
  /** The + on a project: a small menu, worktree or main checkout, Terminal or Claude. */
  let newMenu = $state<string | null>(null);
  const NEW_KINDS = [
    { kind: "worktree:terminal", label: "New worktree · Terminal", icon: "branch" },
    { kind: "worktree:claude", label: "New worktree · Claude", icon: "prog-agent" },
    { kind: "main:terminal", label: "Main checkout · Terminal", icon: "terminal" },
    { kind: "main:claude", label: "Main checkout · Claude", icon: "prog-agent" },
  ] as const;
  let sortMenu = $state(false);
  let renaming = $state<string | null>(null);

  const recent = $derived(settings["projects.sort"] === "recent");
  const rows = $derived(
    sortedProjects(projects.list, recent).map((p) => ({
      p,
      hosts: p.hosts.map((h) => {
        const list = sessions[h.server] ?? [];
        return { h, srv: servers.find((s) => s.id === h.server), all: hostSessions(h, list), s: hostCurrent(h, list) };
      }),
    })),
  );
  const claimed = $derived(new Set(rows.flatMap((r) => r.hosts.flatMap((x) => x.all.map((s) => `${x.h.server}|${s.session_id}`)))));
  const others = $derived(
    servers
      .map((srv) => ({ srv, list: (sessions[srv.id] ?? []).filter((s) => !claimed.has(`${srv.id}|${s.session_id}`)) }))
      .filter((x) => x.list.length),
  );

  // ---------------------------------------------------------------- expanded rows
  const expanded = $derived(new Set(settings["projects.expanded"] ?? []));
  function toggle(key: string) {
    const s = new Set(settings["projects.expanded"] ?? []);
    s.has(key) ? s.delete(key) : s.add(key);
    setSetting("projects.expanded", [...s]);
  }
  const sKey = (server: string, sid: string) => `session:${server}|${sid}`;

  /** Tabs of sessions shown open (the open session's from its live view). */
  let views = $state<Record<string, View | null>>({});
  const viewOf = (server: string, sid: string) =>
    current?.server === server && current.session_id === sid && currentView ? currentView : views[`${server}|${sid}`];
  $effect(() => {
    const want = rows.flatMap((r) => (expanded.has(`project:${r.p.id}`) ? r.hosts.flatMap((x) => x.all.filter((s) => expanded.has(sKey(x.h.server, s.session_id))).map((s) => [x.h.server, s.session_id] as const)) : []));
    void sessions;
    untrack(() => {
      for (const [server, sid] of want)
        rex.call<View>(server, "session.view", { session_id: sid }).then(
          (v) => (views[`${server}|${sid}`] = v),
          () => (views[`${server}|${sid}`] = null),
        );
    });
  });
  const tabLabel = (server: string, session: string, v: View, i: number) => windowTitle(server, session, v.windows![i], `Tab ${i + 1}`);
  // Program titles for the tabs listed (a session that isn't open has none asked for yet).
  $effect(() => {
    for (const k of expanded) {
      if (!k.startsWith("session:")) continue;
      const [server, sid] = k.slice(8).split("|");
      const v = sid ? viewOf(server, sid) : null;
      const blocks = (v?.windows ?? []).flatMap((w) => blocksOf(w));
      untrack(() => blocks.forEach((b) => procs.ensure(server, sid, b)));
    }
  });

  // ---------------------------------------------------------------- drag to reorder
  let drag = $state<{ id: string; over: string | null; after: boolean } | null>(null);
  function rowPointerDown(e: PointerEvent, id: string) {
    if (e.button !== 0 || recent) return;
    const y0 = e.clientY;
    let started = false;
    const move = (m: PointerEvent) => {
      if (!started && Math.abs(m.clientY - y0) < 6) return;
      started = true;
      const li = document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>("li.proj");
      const r = li?.getBoundingClientRect();
      drag = { id, over: li?.dataset.projectId ?? null, after: !!r && m.clientY > r.top + Math.min(r.height, 32) / 2 };
    };
    const up = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      if (!started) return;
      const d = drag;
      drag = null;
      const swallow = (c: Event) => (c.stopPropagation(), c.preventDefault());
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (!d?.over || d.over === id) return;
      const ids = rows.map((r) => r.p.id);
      const before = d.after ? (ids[ids.indexOf(d.over) + 1] ?? null) : d.over;
      if (before !== id) moveProject(id, before, recent);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
  }

  /** Only what needs the user: a program waiting for input or one that failed. */
  const alert = (states: ProgState[]): ProgState | undefined => {
    const w = worst(states);
    return w === "waiting" || w === "failed" ? w : undefined;
  };
  const sessState = (server: string, list: Session[]) => list.map((s) => progs.ofSession(server, s.session_id));
  const isCurrent = (server: string, s: Session | undefined) => !!s && current?.server === server && current.session_id === s.session_id;
  const label = (id: string) => servers.find((s) => s.id === id)?.label ?? id;
  /** A WSL folder on This PC shows as Linux: its distro's icon, its Linux path. */
  const hostKind = (h: ProjectHost, srv: ServerInfo): Kind => {
    const w = wslFromUnc(h.path);
    return w ? { ...osKind({ platform: "linux", distro: w.distro.toLowerCase().replace(/[-_]?[\d.]+$/, "") }), title: `WSL: ${w.distro}` } : serverKind(srv);
  };
  const shown = (p: string) => {
    const w = wslFromUnc(p);
    return w ? `${w.path} (WSL ${w.distro})` : p;
  };
  const revealable = (h: ProjectHost) => ["local", "wsl"].includes(servers.find((s) => s.id === h.server)?.kind ?? "");
  /** The host a click on the project opens: the one on screen, else the first whose server is up. */
  const mainHost = (r: (typeof rows)[number]) =>
    (r.hosts.find((x) => x.all.some((s) => isCurrent(x.h.server, s))) ?? r.hosts.find((x) => x.srv?.status === "connected") ?? r.hosts[0])?.h;
</script>

{#snippet sessionList(srv: ServerInfo | undefined, h: ProjectHost, list: Session[])}
  <ul class="sessions">
    {#each list as s (s.session_id)}
      {@const k = sKey(h.server, s.session_id)}
      {@const v = expanded.has(k) ? viewOf(h.server, s.session_id) : null}
      <li class="srow" data-session-row={s.session_id} data-drop="session" data-id={s.session_id} data-server={h.server}>
        <button class="chev" class:open={expanded.has(k)} aria-label={expanded.has(k) ? "Hide tabs" : "Show tabs"} aria-expanded={expanded.has(k)} onclick={() => toggle(k)}
          ><Icon name="chevron-right" size={12} /></button
        >
        {#if srv}<ul class="one">{@render sessionRow(srv, s)}</ul>{/if}
        {#if expanded.has(k)}
          <ul class="tabs-list">
            {#if v?.windows?.length}
              {@const agents = v.windows.filter((w) => tabOrigin.grouped(h.server, w))}
              {@const ak = `agents:${h.server}|${s.session_id}`}
              {#each v.windows as w, i (w.window_id)}
                {#if !agents.includes(w)}{@render tabRow(h.server, s, v, w, i)}{/if}
              {/each}
              {#if agents.length}
                {@const open = expanded.has(ak)}
                <li class="agents" data-agent-group={s.session_id}>
                  <button
                    class="tab agrp"
                    class:active={!open && isCurrent(h.server, s) && agents.some((w) => w.window_id === v.active_window_id)}
                    aria-expanded={open}
                    title="Tabs an agent opened (rex run in one of the panes). Click to show them here."
                    data-agent-toggle
                    onclick={() => toggle(ak)}
                    ><Icon name="chevron-right" size={10} class={open ? "rot" : ""} /><Icon name="agents" size={12} /><span class="sl">Agent tabs</span><span class="cnt" data-agent-count>{agents.length}</span><span class="fill"></span><ProgDot
                      state={progs.of(h.server, s.session_id, agents.flatMap((w) => blocksOf(w)))}
                    /></button
                  >
                  {#if open}
                    <ul class="agent-tabs">
                      {#each v.windows as w, i (w.window_id)}
                        {#if agents.includes(w)}{@render tabRow(h.server, s, v, w, i)}{/if}
                      {/each}
                    </ul>
                  {/if}
                </li>
              {/if}
            {:else if v === undefined}
              <li class="dim">…</li>
            {:else}
              <li class="dim">No tabs</li>
            {/if}
            {#if onnewtab && v !== undefined}
              <li><button class="newrow tabnew" data-new-tab-row title="A new tab in this session, in the folder of its last used pane" onclick={() => onnewtab(h.server, s)}><Icon name="add" size={12} /><span>New tab</span></button></li>
            {/if}
          </ul>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

{#snippet tabRow(server: string, s: Session, v: View, w: Win, i: number)}
  {@const key = `${server}|${w.window_id}`}
  {@const ws = v.windows ?? []}
  {@const at = ws.findIndex((x) => x.window_id === w.window_id)}
  <li class="mw">
    {#if tabRenaming === key}
      <EditableLabel value={w.label && !/^Window [0-9a-f]{8}$/.test(w.label) ? w.label : ""} editing={true} ondone={() => (tabRenaming = null)} onsave={(label) => tabCall(server, s, "session.set_window_label", { window_id: w.window_id, label })} />
    {:else}
      <button
        class="tab"
        class:active={isCurrent(server, s) && v.active_window_id === w.window_id}
        data-window={w.window_id}
        data-agent-tab={tabOrigin.isAgent(server, w) ? "" : undefined}
        title="Middle-click to close · right-click for more · drag onto another session to move it"
        onpointerdown={(e) =>
          startDrag(e, { kind: "window", id: w.window_id, label: w.label || "Tab" }, (_item, t) => {
            if (t.kind === "session" && t.server === server && t.id !== s.session_id)
              void tabCall(server, s, "session.transfer_window", { window_id: w.window_id, to_session_id: t.id, focus: false }).then(() => reView(server, t.id));
          })}
        onclick={() => ontab?.(server, s, w.window_id)}
        onauxclick={(e) => e.button === 1 && (e.preventDefault(), closeTabRow(server, s, w.window_id))}
        oncontextmenu={(e) => (e.preventDefault(), e.stopPropagation(), (tabMenu = key))}
        ondblclick={() => (tabRenaming = key)}><Icon name={tabOrigin.isAgent(server, w) ? "prog-agent" : "terminal"} size={12} /><span class="sl">{tabLabel(server, s.session_id, v, i)}</span>{#if stuck.anyIn(server, s.session_id, blocksOf(w))}<span class="stuck" data-stuck title="Says it is working, but its screen hasn't changed for a while: maybe stuck">stuck?</span>{/if}<ProgDot state={progs.of(server, s.session_id, blocksOf(w))} /></button
      >
    {/if}
    {#if tabMenu === key}
      <Menu
        label="Tab"
        align="left"
        open={true}
        onclose={() => (tabMenu = null)}
        items={[
          { label: "Open", icon: "terminal", run: () => ontab?.(server, s, w.window_id) },
          { label: "Rename", icon: "edit", run: () => (tabRenaming = key) },
          ...(w.label && !/^Window [0-9a-f]{8}$/.test(w.label) ? [{ label: "Automatic name", icon: "history" as const, run: () => tabCall(server, s, "session.set_window_label", { window_id: w.window_id, label: "" }) }] : []),
          tabOrigin.isAgent(server, w)
            ? { label: "Not an agent's tab", icon: "people" as const, run: () => tabOrigin.mark(server, w.window_id, "mine") }
            : { label: "Group with agent tabs", icon: "agents" as const, run: () => tabOrigin.mark(server, w.window_id, "agent") },
          "sep",
          { label: "Move up", icon: "arrow-up", disabled: at <= 0, run: () => tabCall(server, s, "session.move_window", { window_id: w.window_id, before_window_id: ws[at - 1]?.window_id }) },
          { label: "Move down", icon: "chevron-down", disabled: at >= ws.length - 1, run: () => tabCall(server, s, "session.move_window", { window_id: w.window_id, ...(ws[at + 2] ? { before_window_id: ws[at + 2].window_id } : {}) }) },
          ...moveToSessionItems(sessions[server], s.session_id, async (to) => {
            await tabCall(server, s, "session.transfer_window", { window_id: w.window_id, to_session_id: to, focus: false });
            await reView(server, to);
          }),
          "sep",
          { label: "Close", icon: "dismiss", run: () => closeTabRow(server, s, w.window_id) },
          { label: "Close others", icon: "dismiss", disabled: ws.length < 2, run: () => closeOtherRows(server, s, v, w.window_id) },
        ]}
      />
    {/if}
  </li>
{/snippet}

<div class="phead">
  <span>Projects</span>
  <span class="grow"></span>
  <IconButton icon="add" size="sm" label="Open project… (Ctrl+Shift+O)" onclick={onopenproject} />
  <span class="mw">
    <IconButton icon="more" size="sm" label="Sort projects" active={sortMenu} onclick={() => (sortMenu = !sortMenu)} />
    <Menu
      items={[
        { header: "Sort projects" },
        { label: "Manual (drag to reorder)", checked: !recent, run: () => setSetting("projects.sort", "manual") },
        { label: "Recent activity", checked: recent, run: () => setSetting("projects.sort", "recent") },
      ]}
      open={sortMenu}
      onclose={() => (sortMenu = false)}
      label="Sort projects"
    />
  </span>
</div>
<ul class="projects" class:dragging={!!drag}>
  {#each rows as r (r.p.id)}
    {@const main = mainHost(r)}
    {@const mainX = r.hosts.find((x) => x.h === main)}
    {@const mainS = mainX?.s}
    {@const pk = `project:${r.p.id}`}
    {@const open = expanded.has(pk)}
    {@const count = r.hosts.reduce((n, x) => n + x.all.length, 0)}
    <li
      class="proj"
      class:drop-before={drag?.over === r.p.id && !drag.after && drag.id !== r.p.id}
      class:drop-after={drag?.over === r.p.id && drag.after && drag.id !== r.p.id}
      class:moving={drag?.id === r.p.id}
      data-project={r.p.name}
      data-project-id={r.p.id}
      {...mainS && main ? { "data-drop": "session", "data-id": mainS.session_id, "data-server": main.server } : {}}
    >
      {#if renaming === r.p.id}
        <EditableLabel value={r.p.name} editing={true} ondone={() => (renaming = null)} onsave={(name) => renameProject(r.p.id, name)} />
      {:else}
        <button class="chev proj-chev" class:open aria-label={open ? "Hide sessions" : "Show sessions"} aria-expanded={open} onclick={() => toggle(pk)}
          ><Icon name="chevron-right" size={12} /></button
        >
        <button
          class="sess prow"
          class:active={!open && r.hosts.some((x) => x.all.some((s) => isCurrent(x.h.server, s)))}
          onclick={() => main && onopen(r.p, main)}
          onpointerdown={(e) => rowPointerDown(e, r.p.id)}
          ondblclick={() => (renaming = r.p.id)}
          oncontextmenu={(e) => (e.preventDefault(), (menu = r.p.id))}
          title={r.hosts.map((x) => `${label(x.h.server)}: ${shown(x.h.path)}${x.all.length ? ` (${x.all.length} session${x.all.length === 1 ? "" : "s"})` : " (no session yet)"}`).join("\n")}
        >
          <Icon name="folder" size={14} />
          <span class="sl">{r.p.name}</span>
          {#if r.p.pinned}<span class="pin" title="Pinned">•</span>{/if}
          {#if count > 1}<span class="count" title="{count} sessions" data-count={count}>{count}</span>{/if}
          <span class="grow"></span>
          <span class="os">
            {#each r.hosts as x (x.h.server + x.h.path)}
              {#if x.srv}<KindIcon kind={hostKind(x.h, x.srv)} size={12} />{/if}
            {/each}
          </span>
          {#if onnewsession && main}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <span
              class="new"
              class:shown={open || r.hosts.some((x) => x.all.some((s) => isCurrent(x.h.server, s)))}
              role="button"
              tabindex="-1"
              title="New session: in a worktree of its own or the main checkout, with a terminal or Claude"
              data-new-session
              onpointerdown={(e) => e.stopPropagation()}
              onclick={(e) => {
                e.stopPropagation();
                // Shift+click: at once, as before (the other place than the setting's).
                if (e.shiftKey) onnewsession(r.p, main, settings["projects.worktree"] ? "main" : "worktree");
                else newMenu = r.p.id;
              }}><Icon name="add" size={12} /></span
            >
          {/if}
          <ProgDot state={alert(r.hosts.flatMap((x) => sessState(x.h.server, x.all)))} />
        </button>
        <Menu
          items={[
            { label: "Open", icon: "terminal", disabled: !main, run: () => main && onopen(r.p, main) },
            ...(onnewsession && main
              ? [
                  { label: "New session in a worktree…", icon: "branch" as const, run: () => onnewsession(r.p, main, "worktree") },
                  { label: "New session in the main checkout", icon: "add" as const, run: () => onnewsession(r.p, main, "main") },
                ]
              : []),
            { label: "Add another host…", icon: "servers", run: () => onanotherhost(r.p) },
            { label: "Rename", icon: "edit", run: () => (renaming = r.p.id) },
            { label: r.p.pinned ? "Unpin" : "Pin to top", icon: "arrow-up", run: () => togglePin(r.p.id) },
            ...r.hosts.filter((x) => revealable(x.h)).map((x) => ({ label: r.hosts.length > 1 ? `Show in Explorer (${label(x.h.server)})` : "Show in Explorer", icon: "open" as const, run: () => onreveal(x.h) })),
            "sep",
            { label: "Remove project", icon: "dismiss", danger: true, run: () => removeProject(r.p.id) },
          ]}
          open={menu === r.p.id}
          onclose={() => (menu = null)}
          align="left"
          label="Project"
        />
        {#if onnewsession && main}
          <Menu
            items={NEW_KINDS.map((k) => ({
              label: k.label,
              icon: k.icon,
              checked: settings["projects.newKind"] === k.kind,
              run: () => {
                setSetting("projects.newKind", k.kind);
                const [where, prog] = k.kind.split(":") as ["worktree" | "main", "terminal" | "claude"];
                onnewsession(r.p, main, where === "worktree" ? "quick" : "main", prog);
              },
            }))}
            open={newMenu === r.p.id}
            onclose={() => (newMenu = null)}
            initial={Math.max(0, NEW_KINDS.findIndex((k) => k.kind === settings["projects.newKind"]))}
            align="right"
            label="New session"
          />
        {/if}
      {/if}
      {#if pending[r.p.id]}
        <ul class="sessions"><li class="dim pending" data-new-pending><span class="spin"></span>{pending[r.p.id]}</li></ul>
      {/if}
      {#if open}
        {#if r.hosts.length > 1}
          <ul class="hosts">
            {#each r.hosts as x (x.h.server + x.h.path)}
              <li data-host={x.h.server} {...x.s ? { "data-drop": "session", "data-id": x.s.session_id, "data-server": x.h.server } : {}}>
                <button class="sess host" onclick={() => onopen(r.p, x.h)} title={shown(x.h.path)}>
                  {#if x.srv}<KindIcon kind={hostKind(x.h, x.srv)} size={14} />{/if}
                  <span class="sl">{label(x.h.server)}</span>
                  <span class="grow"></span>
                  <ProgDot state={alert(sessState(x.h.server, x.all))} />
                </button>
                {@render sessionList(x.srv, x.h, x.all)}
              </li>
            {/each}
          </ul>
        {:else if r.hosts[0]}
          {@render sessionList(r.hosts[0].srv, r.hosts[0].h, r.hosts[0].all)}
        {/if}
      {/if}
    </li>
  {:else}
    <li class="dim">No projects yet. Open a folder with Ctrl+Shift+O.</li>
  {/each}
</ul>
{#if others.length}
  <div class="phead other">Other</div>
  {#each others as o (o.srv.id)}
    <div class="sub" data-other-server={o.srv.id}><KindIcon kind={serverKind(o.srv)} size={12} /><span>{o.srv.label}</span></div>
    <ul>
      {#each o.list as s (s.session_id)}{@render sessionRow(o.srv, s)}{/each}
    </ul>
  {/each}
{/if}

<style>
  .phead {
    display: flex;
    align-items: center;
    height: 32px;
    padding: 0 var(--sp-1) 0 var(--sp-4);
    color: var(--text-1);
    font-weight: var(--fw-semibold);
  }
  .phead.other {
    margin-top: var(--sp-4);
  }
  .sub {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) 0 var(--sp-2) var(--sp-4);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .grow {
    flex: 1;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  li {
    position: relative;
  }
  .hosts {
    margin-top: 2px;
  }
  button.sess {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 32px;
    padding: 0 var(--sp-4) 0 var(--sp-5);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    cursor: default;
    transition: background var(--dur-fast) var(--ease-std);
  }
  button.host {
    height: 28px;
    padding-left: 30px;
    color: var(--text-2);
  }
  button.sess :global(svg) {
    color: var(--text-3);
  }
  button.sess:hover {
    background: var(--fill-subtle-hover);
  }
  button.sess:active {
    background: var(--fill-subtle-pressed);
  }
  button.sess.active {
    background: var(--fill-selected);
  }
  button.sess.active::before {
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
  .sl {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .os {
    display: inline-flex;
    gap: 3px;
    flex: none;
  }
  .pin {
    color: var(--accent);
  }
  .dim {
    padding: var(--sp-2) 0 var(--sp-2) var(--sp-5);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .mw {
    position: relative;
  }
  .chev {
    position: absolute;
    left: 2px;
    top: 6px;
    width: 20px;
    height: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-2);
    z-index: 1;
    border-radius: var(--r-sm);
  }
  .chev:hover {
    color: var(--text-1);
    background: var(--fill-subtle-hover);
  }
  .chev :global(svg) {
    transition: transform var(--dur-fast) var(--ease-std);
  }
  .chev.open :global(svg) {
    transform: rotate(90deg);
  }
  button.prow {
    padding-left: 24px;
  }
  .count {
    flex: none;
    font-size: 11px;
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .new {
    flex: none;
    display: none;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: var(--r-sm);
    color: var(--text-2);
    border: 1px solid var(--stroke-control);
    background: var(--fill-subtle-hover);
  }
  .new.shown,
  button.prow:hover .new {
    display: inline-flex;
  }
  .newrow {
    display: flex;
    align-items: center;
    gap: 6px;
    width: calc(100% - 14px);
    margin-left: 14px;
    height: 28px;
    padding: 0 var(--sp-4) 0 22px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--accent);
    font-size: var(--fs-caption);
    text-align: left;
  }
  .newrow:hover {
    background: var(--fill-subtle-hover);
  }
  button.tab .sl {
    flex: 1;
    min-width: 0;
  }
  .newrow.tabnew {
    width: 100%;
    margin-left: 0;
    height: 26px;
    padding: 0 var(--sp-4);
    color: var(--text-3);
  }
  .newrow.tabnew:hover {
    color: var(--accent);
  }
  .new:hover {
    background: var(--fill-subtle-pressed);
    color: var(--text-1);
  }
  .sessions {
    padding-left: 14px;
  }
  .srow > .chev {
    top: 6px;
  }
  .srow > .one :global(button.sess) {
    padding-left: 22px;
  }
  .tabs-list {
    padding-left: 22px;
  }
  button.tab {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 26px;
    padding: 0 var(--sp-4);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    text-align: left;
    font-size: var(--fs-caption);
  }
  button.tab:hover {
    background: var(--fill-subtle-hover);
  }
  button.tab.active {
    color: var(--text-1);
    background: var(--fill-selected);
  }
  .agents .agrp {
    color: var(--text-3);
  }
  .agents .agrp :global(.rot) {
    transform: rotate(90deg);
  }
  .agents .agrp :global(.icon) {
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .agents .cnt {
    margin-left: -2px;
    padding: 0 5px;
    border-radius: 8px;
    background: var(--fill-subtle);
    font-size: 10px;
    line-height: 15px;
  }
  .agents .agrp .sl {
    flex: 0 1 auto;
  }
  .agents .fill {
    flex: 1;
  }
  .agent-tabs {
    padding-left: 14px;
  }
  .proj.moving {
    opacity: 0.5;
  }
  .proj.drop-before::before,
  .proj.drop-after::after {
    content: "";
    position: absolute;
    left: 8px;
    right: 8px;
    height: 2px;
    border-radius: 1px;
    background: var(--accent);
    z-index: 2;
  }
  .proj.drop-before::before {
    top: -2px;
  }
  .proj.drop-after::after {
    bottom: -2px;
  }
  .host + :global(.sessions) {
    padding-left: 28px;
  }  .stuck {
    color: var(--warning, #c27c0e);
    font-size: 11px;
    font-weight: var(--fw-semibold);
    flex: none;
  }
  .pending {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-left: 26px;
  }
  .spin {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 1.5px solid currentColor;
    border-right-color: transparent;
    animation: spin 0.8s steps(10) infinite;
    flex: none;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
