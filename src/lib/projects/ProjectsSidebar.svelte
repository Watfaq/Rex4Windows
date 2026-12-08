<script lang="ts">
  // The sidebar's Projects view: each project with its hosts' OS icons, a dot
  // when a program in its session waits for input or failed, and (for a
  // project on several hosts) a row per host. Sessions that belong to no
  // project are listed under "Other", by server, with the page's own row.
  import type { Snippet } from "svelte";
  import type { ServerInfo, Session } from "$lib/rex";
  import KindIcon from "$lib/ui/KindIcon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import Menu from "$lib/ui/Menu.svelte";
  import ProgDot from "$lib/StatusDot.svelte";
  import EditableLabel from "$lib/EditableLabel.svelte";
  import { serverKind } from "$lib/progKinds.svelte";
  import { osKind, type Kind } from "$lib/ui/kinds";
  import { wslFromUnc } from "./paths";
  import { status as progs, worst, type ProgState } from "$lib/status.svelte";
  import { projects, sortedProjects, hostSession, renameProject, removeProject, togglePin, type Project, type ProjectHost } from "./registry.svelte";

  type Props = {
    servers: ServerInfo[];
    sessions: Record<string, Session[]>;
    current: { server: string; session_id: string } | null;
    sessionRow: Snippet<[ServerInfo, Session]>;
    onopen: (project: Project, host: ProjectHost) => unknown;
    onopenproject: () => unknown;
    onanotherhost: (project: Project) => unknown;
    onreveal: (host: ProjectHost) => unknown;
  };
  let { servers, sessions, current, sessionRow, onopen, onopenproject, onanotherhost, onreveal }: Props = $props();

  let menu = $state<string | null>(null);
  let renaming = $state<string | null>(null);

  const rows = $derived(
    sortedProjects(projects.list).map((p) => ({
      p,
      hosts: p.hosts.map((h) => ({ h, srv: servers.find((s) => s.id === h.server), s: hostSession(h, sessions[h.server] ?? []) })),
    })),
  );
  const claimed = $derived(new Set(rows.flatMap((r) => r.hosts.filter((x) => x.s).map((x) => `${x.h.server}|${x.s!.session_id}`))));
  const others = $derived(
    servers
      .map((srv) => ({ srv, list: (sessions[srv.id] ?? []).filter((s) => !claimed.has(`${srv.id}|${s.session_id}`)) }))
      .filter((x) => x.list.length),
  );

  /** Only what needs the user: a program waiting for input or one that failed. */
  const alert = (states: ProgState[]): ProgState | undefined => {
    const w = worst(states);
    return w === "waiting" || w === "failed" ? w : undefined;
  };
  const hostState = (h: ProjectHost, s: Session | undefined) => (s ? progs.ofSession(h.server, s.session_id) : "idle");
  const isCurrent = (h: ProjectHost, s: Session | undefined) => !!s && current?.server === h.server && current.session_id === s.session_id;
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
    (r.hosts.find((x) => isCurrent(x.h, x.s)) ?? r.hosts.find((x) => x.srv?.status === "connected") ?? r.hosts[0])?.h;
</script>

<div class="phead">
  <span>Projects</span>
  <span class="grow"></span>
  <IconButton icon="add" size="sm" label="Open project… (Ctrl+Shift+O)" onclick={onopenproject} />
</div>
<ul class="projects">
  {#each rows as r (r.p.id)}
    {@const main = mainHost(r)}
    {@const mainS = r.hosts.find((x) => x.h === main)?.s}
    <li class="proj" data-project={r.p.name} data-project-id={r.p.id} {...mainS && main ? { "data-drop": "session", "data-id": mainS.session_id, "data-server": main.server } : {}}>
      {#if renaming === r.p.id}
        <EditableLabel value={r.p.name} editing={true} ondone={() => (renaming = null)} onsave={(name) => renameProject(r.p.id, name)} />
      {:else}
        <button
          class="sess"
          class:active={r.hosts.length === 1 && isCurrent(r.hosts[0].h, r.hosts[0].s)}
          onclick={() => main && onopen(r.p, main)}
          ondblclick={() => (renaming = r.p.id)}
          oncontextmenu={(e) => (e.preventDefault(), (menu = r.p.id))}
          title={r.hosts.map((x) => `${label(x.h.server)}: ${shown(x.h.path)}${x.s ? "" : " (no session yet)"}`).join("\n")}
        >
          <Icon name="folder" size={14} />
          <span class="sl">{r.p.name}</span>
          {#if r.p.pinned}<span class="pin" title="Pinned">•</span>{/if}
          <span class="grow"></span>
          <span class="os">
            {#each r.hosts as x (x.h.server + x.h.path)}
              {#if x.srv}<KindIcon kind={hostKind(x.h, x.srv)} size={12} />{/if}
            {/each}
          </span>
          <ProgDot state={alert(r.hosts.map((x) => hostState(x.h, x.s)))} />
        </button>
        <Menu
          items={[
            { label: "Open", icon: "terminal", disabled: !main, run: () => main && onopen(r.p, main) },
            { label: "Open on another host…", icon: "servers", run: () => onanotherhost(r.p) },
            { label: "Rename", icon: "edit", run: () => (renaming = r.p.id) },
            { label: r.p.pinned ? "Unpin" : "Pin to top", icon: "arrow-up", run: () => togglePin(r.p.id) },
            ...r.hosts.filter((x) => revealable(x.h)).map((x) => ({ label: r.hosts.length > 1 ? `Reveal folder (${label(x.h.server)})` : "Reveal folder", icon: "open" as const, run: () => onreveal(x.h) })),
            "sep",
            { label: "Remove from projects", icon: "dismiss", danger: true, run: () => removeProject(r.p.id) },
          ]}
          open={menu === r.p.id}
          onclose={() => (menu = null)}
          align="left"
          label="Project"
        />
      {/if}
      {#if r.hosts.length > 1}
        <ul class="hosts">
          {#each r.hosts as x (x.h.server + x.h.path)}
            <li data-host={x.h.server} {...x.s ? { "data-drop": "session", "data-id": x.s.session_id, "data-server": x.h.server } : {}}>
              <button class="sess host" class:active={isCurrent(x.h, x.s)} onclick={() => onopen(r.p, x.h)} title={shown(x.h.path)}>
                {#if x.srv}<KindIcon kind={hostKind(x.h, x.srv)} size={14} />{/if}
                <span class="sl">{label(x.h.server)}</span>
                <span class="grow"></span>
                <ProgDot state={alert([hostState(x.h, x.s)])} />
              </button>
            </li>
          {/each}
        </ul>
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
</style>
