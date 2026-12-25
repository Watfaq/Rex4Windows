<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { closeAll as closePopovers } from "$lib/ui/popover.svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import TerminalPane from "$lib/TerminalPane.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import KindIcon from "$lib/ui/KindIcon.svelte";
  import { serverKind, isAgent, blockKind, windowKind, wsl, isWslPane, wslDistroOf } from "$lib/progKinds.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import StatusDot from "$lib/ui/StatusDot.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import { notify } from "$lib/notify.svelte";
  import { settings, defaults, settingsReady, rememberSession, openSettings, setSetting } from "$lib/settings.svelte";
  import { uiScenario } from "$lib/ui/autotest-ui";
  import { rex, leaves, SHELL, type ServerInfo, type Session, type View, type Win, type WslDistro } from "$lib/rex";
  import { status as progs, notify as notifyProg, updateTray } from "$lib/status.svelte";
  import ProgDot from "$lib/StatusDot.svelte";
  import { tabOrigin } from "$lib/tabOrigin.svelte";
  import EditableLabel from "$lib/EditableLabel.svelte";
  import PaneHeader from "$lib/PaneHeader.svelte";
  import MruSwitcher, { type Place } from "$lib/MruSwitcher.svelte";
  import { drag, startDrag, type DragItem, type DropTarget } from "$lib/drag.svelte";
  import { Moves, blocksOf, moveToSessionItems } from "$lib/moves";
  import { rexUpdates } from "$lib/rexUpdates.svelte";
  import { stuck } from "$lib/stuck.svelte";
  import { typeInto } from "$lib/termText";
  import { autotestA } from "$lib/autotest-a";
  import { autotestH } from "$lib/autotest-h";
  import CommandPalette, { type ClientAction } from "$lib/CommandPalette.svelte";
  import ResumePanel from "$lib/ResumePanel.svelte";
  import { featureTests } from "$lib/autotestC";
  import ServerPanel from "$lib/ServerPanel.svelte";
  import type { PanelTab } from "$lib/tools";
  import FileDrop from "$lib/FileDrop.svelte";
  import { runPanelAutotest } from "$lib/panelAutotest";
  // Agent dashboard, smart titles, attached clients, theme sync (feat-e).
  import AgentDashboard from "$lib/AgentDashboard.svelte";
  import ClientsButton from "$lib/ClientsButton.svelte";
  import OwnerBadge from "$lib/OwnerBadge.svelte";
  import ThemeSync from "$lib/ThemeSync.svelte";
  import { clipboardEvent } from "$lib/termclip";
  import { procs, isDefaultBlockLabel, isDefaultWindowLabel, windowTitle } from "$lib/procinfo.svelte";
  import { clients } from "$lib/clients.svelte";
  import { autotestE } from "$lib/autotestE";
  let dashOpen = $state(false);
  // Agent inbox, search over every terminal, jump by name.
  import SearchAll from "$lib/SearchAll.svelte";
  import JumpTo from "$lib/JumpTo.svelte";
  import ShortcutHints from "$lib/ShortcutHints.svelte";
  import Splitter from "$lib/ui/Splitter.svelte";
  import KeyBar from "$lib/KeyBar.svelte";
  import { prs } from "$lib/pr.svelte";
  import { autotestI } from "$lib/autotestI";
  import { autotestO } from "$lib/autotestO";
  import { autotestT } from "$lib/autotestT";
  import { autotestW } from "$lib/autotestW";
  import { autotestPR, autotestPRProbe, autotestPRShot, autotestPRWsl } from "$lib/autotestPR";
  /** The agent dashboard's tab; Ctrl+Shift+A opens it on "attention" (Needs you). */
  let dashFilter = $state<"all" | "attention" | "active" | "usage">("all");
  const openNeedsYou = () => ((dashFilter = "attention"), (dashOpen = true));
  let searchAllOpen = $state(false);
  let jumpOpen = $state(false);
  let inAutotest = $state(false);
  // x-boot: started as the user's would be, but nothing is brought back (no programs started).
  let bootOnly = false;
  // Uncaught errors since the start (x-boot reports them).
  const bootErrors: string[] = [];
  if (typeof window !== "undefined") {
    window.addEventListener("error", (e) => bootErrors.push(`${e.message} @ ${e.filename}:${e.lineno}`));
    window.addEventListener("unhandledrejection", (e) => bootErrors.push(`rejection: ${e.reason?.stack ?? e.reason}`));
    const ce = console.error.bind(console);
    console.error = (...a: unknown[]) => (bootErrors.push(a.map((x) => (x instanceof Error ? x.stack ?? x.message : String(x))).join(" ").slice(0, 600)), ce(...a));
  }
  // Templates, remote files, port discovery, pane drawer (src/lib/g).
  import SidePanel, { type SideTab } from "$lib/g/SidePanel.svelte";
  import PrView from "$lib/PrView.svelte";
  import { autofix } from "$lib/autofix.svelte";
  import TemplatesDialog from "$lib/g/TemplatesDialog.svelte";
  import { gActions, runAutotestG } from "$lib/g/page";
  import { startPortWatch } from "$lib/g/ports.svelte";
  import { park } from "$lib/g/drawer";
  let side = $state<SideTab | null>(null);
  let panelRemembered = false;
  $effect(() => {
    const s = side ?? "";
    if (panelRemembered && settings["layout.panel"] !== s) untrack(() => setSetting("layout.panel", s));
  });
  import NewMenu, { type NewWhere } from "$lib/ui/NewMenu.svelte";
  import Menu, { type MenuItem } from "$lib/ui/Menu.svelte";
  import WindowControls from "$lib/ui/WindowControls.svelte";
  let moreOpen = $state(false);
  // The sidebar session whose right-click menu is open ("server|session_id").
  let sessMenu = $state<string | null>(null);
  let clientsBtn = $state<ClientsButton>();
  /** The title bar's "⋯" menu: everything that doesn't need a standing button. */
  const moreItems = (): MenuItem[] => {
    const zoomed = !!activeWindow?.zoomed_block_id || !!activeWindow?.tiled_zoomed_block_id;
    return [
      { label: "Back", icon: "arrow-left", keys: "Ctrl+Alt+←", disabled: !nav.canBack, run: () => nav.back() },
      { label: "Forward", icon: "arrow-right", keys: "Ctrl+Alt+→", disabled: !nav.canForward, run: () => nav.forward() },
      "sep",
      { label: zoomed ? "Unzoom pane" : "Zoom pane", icon: "zoom", run: zoomPane },
      { label: "Close pane", icon: "pane-close", run: closePane },
      { label: "Reopen closed", icon: "history", keys: "Ctrl+Shift+T", run: undoClose },
      "sep",
      { label: "Broadcast a message…", icon: "broadcast", run: () => bmsg?.show() },
      { label: "Attached clients…", icon: "people", run: () => clientsBtn?.show() },
      { label: "Agents", icon: "agents", run: () => (dashOpen = true) },
      "sep",
      { label: "Settings", icon: "settings", keys: "Ctrl+,", run: openSettings },
      { label: "End session…", icon: "power", danger: true, run: endSession },
    ];
  };
  let templatesOpen = $state(false);
  let templatesDlg = $state<TemplatesDialog>();
  // Prompts, a message to many panes, focus back/forward, cross-host actions.
  import ClientRequests from "$lib/ClientRequests.svelte";
  import OpenRequests from "$lib/OpenRequests.svelte";
  import MultiRun from "$lib/MultiRun.svelte";
  import BroadcastMessage from "$lib/BroadcastMessage.svelte";
  import type { Place as BmPlace, Scope as BmScope } from "$lib/announce.svelte";
  import NavTools from "$lib/NavTools.svelte";
  import { FocusNav } from "$lib/focusNav.svelte";
  import { crossServers } from "$lib/orchestrate";
  import { autotestF } from "$lib/autotestF";
  import ServerMeter from "$lib/usage/ServerMeter.svelte";
  import AccountMeter from "$lib/usage/AccountMeter.svelte";
  import { codex } from "$lib/usage/codex.svelte";
  import { agent } from "$lib/agent.svelte";
  import { restore } from "$lib/restore.svelte";
  import PaneUsage from "$lib/usage/PaneUsage.svelte";
  import { resources, usageCapable } from "$lib/usage/resources.svelte";
  import { claude, placeName } from "$lib/usage/claude.svelte";
  import { panesOf } from "$lib/g/templates.svelte";
  import { AGENTS, type AgentId } from "$lib/agents";
  import { agentCmd, agentOptionsOn, isAgentName, startsAgent, type Program } from "$lib/agentLaunch";
  import { autotestU } from "$lib/usage/autotest-u";
  // Projects: one folder = one session (src/lib/projects).
  import OpenProject from "$lib/projects/OpenProject.svelte";
  import WorktreeDialog, { type WtInfo, type WtMade } from "$lib/projects/WorktreeDialog.svelte";
  import ProjectsSidebar from "$lib/projects/ProjectsSidebar.svelte";
  import { showFiles } from "$lib/g/filesNav.svelte";
  import { projects, loadProjects, saveProjects, ensureHost, hostCurrent, nextLabel, projectOf, worktreeOf, type Project, type ProjectHost, type ProjectWorktree } from "$lib/projects/registry.svelte";
  import { baseName, isInside, linuxToLocal, shellOptionsAt, wslFromUnc } from "$lib/projects/paths";
  import { loadFolders } from "$lib/projects/folders.svelte";
  import { captureProjectLayout, openProjectLayout } from "$lib/projects/layout";
  import Segmented from "$lib/ui/Segmented.svelte";
  import { shortcut } from "$lib/shortcuts";
  import { autotestP } from "$lib/autotestP";
  import { autotestPG } from "$lib/autotestPG";
  import { autotestWT } from "$lib/autotestWT";
  import { autotestFocus } from "$lib/autotestFocus";
  import { autotestD } from "$lib/autotestD";
  import { autotestL } from "$lib/autotestL";
  import { autotestV } from "$lib/autotestV";
  let clientRequests = $state<ClientRequests>();
  let openRequests = $state<OpenRequests>();
  let multiRun = $state<MultiRun>();
  let bmsg = $state<BroadcastMessage>();
  // Setting autofix.auto: the user's own PRs of this session's Claude Code panes get AutoFix by
  // themselves when the pane is clear (autofix.autoOn); looked at again as what is known grows.
  $effect(() => {
    if (!current || !view || !settings["autofix.auto"]) return;
    const [srv, sid] = [current.server, current.session_id];
    const blocks = (view.windows ?? []).flatMap((w) => blocksOf(w)).filter((b) => terminalBlocks.has(b));
    // Never in the way of the rest of the window: a failure here is only logged.
    try {
      const prsHere = prs.ofPanes(srv, sid, blocks).map((p) => `${p.pr.url}:${p.pr.state}:${p.pr.author}:${p.why}`).join(",");
      const me = prs.me[srv];
      untrack(() => void autofix.autoOn(srv, sid, blocks).catch((e) => console.warn("autofix.autoOn", e)));
      void prsHere, me;
    } catch (e) {
      console.warn("autofix.autoOn", e);
    }
  });
  $effect(() => {
    if (inAutotest) (window as any).__rexBmsg = bmsg;
  });
  /** Where a message to many panes can go: this session, this server's sessions, every connected
   * server's. Self-tests only ever see their own sessions (rex4w-test-…). */
  const bmPlaces = (scope: BmScope): BmPlace[] =>
    servers
      .filter((s) => s.status === "connected" && (scope === "all" || s.id === current?.server))
      .map((s) => ({
        server: s.id,
        label: s.label,
        sessions: (sessions[s.id] ?? [])
          .filter((x) => scope !== "session" || x.session_id === current?.session_id)
          .filter((x) => !inAutotest || x.label.startsWith("rex4w-test-"))
          .map((x) => ({ session_id: x.session_id, label: sessionLabel(s.id, x.session_id) })),
      }));
  const nav = new FocusNav({
    server: () => current?.server ?? null,
    origin: () =>
      current && activeWindow ? { session_id: current.session_id, window_id: activeWindow.window_id, block_id: activeWindow.focused_block_id } : null,
    onjump: (server, p) => jumpTo(server, p),
  });
  const tabTerminals = () => (activeWindow ? blocksOf(activeWindow).filter((b) => terminalBlocks.has(b)) : []);
  const featureFActions = (): ClientAction[] => [
    { name: "focus.back", title: "Go Back (focus history)", category: "Navigate", keywords: "previous recent", run: () => nav.back() },
    { name: "focus.forward", title: "Go Forward (focus history)", category: "Navigate", keywords: "next recent", run: () => nav.forward() },
    { name: "broadcast.message", title: "Broadcast a Message…", category: "Pane", keywords: "all claude many panes message every session server send memory claude.md re-read announce", run: () => bmsg?.show() },
    { name: "servers.run_action", title: "Run Action on Several Servers…", category: "Server", keywords: "orchestrate multi host broadcast", run: () => multiRun?.show() },
  ];
  /** The per-server panel (status, forwards, files, hosts, pairing). */
  let panel = $state<{ server: string; tab: PanelTab; files: string[] } | null>(null);
  const openPanel = (server: string | null, tab: string = "status", files: string[] = []) =>
    (panel = server ? { server, tab: tab as PanelTab, files } : null);

  let servers = $state<ServerInfo[]>([]);
  let sessions = $state<Record<string, Session[]>>({});
  let versions = $state<Record<string, string>>({});
  let clientIds = $state<Record<string, string>>({});
  let current = $state<{ server: string; session_id: string } | null>(null);
  let view = $state<View | null>(null);
  // Switching tab or session closes any open menu or flyout.
  const switchKey = $derived(`${current?.server}|${current?.session_id}|${view?.active_window_id}`);
  // A PR open large over the tab's panes belongs to that tab: another tab or session closes it.
  $effect(() => {
    void switchKey;
    untrack(() => {
      if (prs.view) prs.view = null;
    });
  });
  $effect(() => {
    switchKey;
    untrack(closePopovers);
  });
  let status = $state("");
  /** Bumped to remount every pane (after a reconnect that lost the client). */
  let epoch = $state(0);
  let panes: Record<string, TerminalPane> = {};
  let distros = $state<WslDistro[]>([]);
  let tabMenu = $state(false);
  // ---- The new-tab menu (the strip's +, a session's New tab row, Ctrl+Shift+N): the focused
  // pane's folder or a new worktree of its repository, with a terminal, Claude or Codex.
  let newTabOpen = $state(false);
  /** Whether the folder the menu is for is in a git repository (null: not known yet). */
  let newTabRepo = $state<boolean | null>(null);
  /** What is being made ("Making a worktree…"), shown by the strip's +. */
  let tabPending = $state("");
  const repoKnown = new Map<string, boolean>();
  const tabPlaces = $derived<NewWhere[]>([
    { value: "here", label: "Current folder", icon: "folder" },
    { value: "worktree", label: "New worktree", icon: "branch", disabled: newTabRepo === false, hint: newTabRepo === false ? "Not in a git repository" : undefined },
  ]);
  /** The focused pane's folder as the server takes it (a WSL pane's as \\wsl.localhost\…). */
  function hereDir(): string | undefined {
    const b = activeWindow?.focused_block_id;
    if (!current) return undefined;
    let dir = b ? paneDir(current.server, current.session_id, b) : undefined;
    // A WSL pane that hasn't said its folder shows wsl.exe's Windows one, which isn't where it is.
    if (dir && !dir.startsWith("/") && b && isWslPane(current.server, current.session_id, b)) dir = undefined;
    if (dir?.startsWith("/") && b && servers.find((s) => s.id === current!.server)?.kind === "local") {
      const distro = wslDistroOf(b) ?? wslFromUnc(projectHere?.host.path ?? "")?.distro ?? distros.find((x) => !/^docker-desktop/i.test(x.name))?.name;
      dir = linuxToLocal(dir, distro ?? undefined) ?? undefined;
    }
    return dir ?? projectDir() ?? undefined;
  }
  /** A shell like the focused pane's, in its folder. */
  function hereOptions(): Record<string, unknown> {
    const b = activeWindow?.focused_block_id;
    // A WSL pane that said its folder: the same distro there; else the folder found (a WSL one is a WSL shell).
    if (b && current && isWslPane(current.server, current.session_id, b) && procs.get(current.server, current.session_id, b)?.pwd?.path?.startsWith("/")) return likeFocused();
    const dir = hereDir();
    return dir ? shellOptionsAt(dir) : {};
  }
  /** Open the menu, once it is known whether a worktree can be made (asked at most 400 ms, then remembered). */
  async function openNewTabMenu() {
    tabMenu = false;
    if (!current) return;
    const dir = hereDir();
    const key = `${current.server}|${dir ?? ""}`;
    newTabRepo = dir ? (repoKnown.get(key) ?? null) : false;
    if (inAutotest) (window as any).__rexNewTabDir = { dir, pane: activeWindow?.focused_block_id ? paneDir(current.server, current.session_id, activeWindow.focused_block_id) : null, project: projectDir() };
    if (newTabRepo === null && dir) {
      const ask = invoke<{ repo: boolean }>("rex_git_status", { server: current.server, path: dir })
        .then((s) => !!s.repo)
        .catch(() => false)
        .then((r) => (repoKnown.set(key, r), r));
      newTabRepo = await Promise.race([ask, new Promise<null>((ok) => setTimeout(() => ok(null), 400))]);
      if (newTabRepo === null) void ask.then((r) => (newTabRepo = r));
    }
    newTabOpen = true;
  }
  async function pickNewTab(kind: string) {
    setSetting("tabs.newKind", kind);
    const [where, prog] = kind.split(":");
    const agent = isAgentName(prog) ? prog : undefined;
    if (where === "here") {
      await newTab(hereOptions(), agent);
    } else {
      if (!current || tabPending) return;
      const [srv, dir] = [current.server, hereDir()];
      if (!dir) return;
      tabPending = "Making a worktree…";
      try {
        const w = await invoke<WtMade & { repo: boolean }>("rex_worktree_quick", { server: srv, path: dir }).catch((e) => (notify(`New worktree: ${e}`, "error", { key: "wt-quick" }), null));
        if (!w) return;
        if (!w.repo) {
          notify("Not a git repository: a tab in the current folder", "info");
          await newTab(hereOptions(), agent);
        } else {
          await newTab(shellOptionsAt(w.path), agent);
          notify(w.note ?? `Tab in worktree ${w.name} on branch ${w.branch} (from ${w.base})`, w.note ? "warning" : "success", { key: "wt-quick" });
        }
      } finally {
        tabPending = "";
      }
    }
  }
  let adding = $state(false);
  let newLabel = $state("");
  let newAddress = $state("");
  const tried = new Set<string>();
  let palette = $state<CommandPalette>();
  let resumePanel = $state<ResumePanel>();
  let resumeFor = $state<ServerInfo | null>(null);

  // Program status, undo close, MRU switching, renames, moves.
  /** What is being renamed inline: `server|session` or a window ID. */
  let renaming = $state<string | null>(null);
  let trayReport = $state<unknown>(null);
  let lastCloser = "local";
  const sessionLabel = (server: string, sid: string) => {
    const l = sessions[server]?.find((s) => s.session_id === sid)?.label;
    return (l && settings["titles.sessionFromAgent"] && agentSessionTitle(server, sid, l)) || l || sid.slice(-6);
  };
  /** Setting titles.sessionFromAgent: a session still called what the server named it
   * (two words, such as quiet-meadow, not a project's folder) shows its first agent's title. */
  function agentSessionTitle(server: string, sid: string, label: string): string | null {
    if (!/^[a-z]+-[a-z]+$/.test(label)) return null;
    const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? "";
    if (projects.list.some((p) => p.name === label || p.hosts.some((h) => base(h.path) === label || label.startsWith(`${base(h.path)}-`)))) return null;
    const blocks = progs.entries().filter((e) => e.server === server && e.session === sid);
    for (const e of blocks) {
      procs.ensure(server, sid, e.block);
      const t = procs.programTitle(server, sid, e.block);
      if (t) return t;
    }
    if (current?.server === server && current.session_id === sid)
      for (const b of (view?.windows ?? []).flatMap((w) => w.layers.flatMap((x) => x.blocks ?? []))) {
        const t = procs.programTitle(server, sid, b.block_id);
        if (t) return t;
      }
    return null;
  }
  const viewBlock = (block: string) =>
    view?.windows?.flatMap((w) => w.layers.flatMap((l) => l.blocks ?? [])).find((b) => b.block_id === block);
  /** The user's label, else "program — cwd", else the server's default label. */
  const blockLabel = (block: string) => {
    const b = viewBlock(block);
    if (b?.label && !isDefaultBlockLabel(b)) return b.label;
    return (current && procs.title(current.server, current.session_id, block)) || b?.label || block.slice(-6);
  };
  const tabTitle = (w: Win) => (current ? windowTitle(current.server, current.session_id, w, "Window") : w.label || "Window");
  const isRoot = (block: string) => !!current && procs.isRoot(current.server, current.session_id, block);
  const owners = $derived(
    Object.fromEntries(
      (view?.windows ?? []).flatMap((w) => w.layers.flatMap((l) => l.blocks ?? [])).filter((b) => b.owner).map((b) => [b.block_id, b.owner!]),
    ) as Record<string, string>,
  );
  // Process info for every block in the view (process_changed keeps it fresh).
  $effect(() => {
    const c = current;
    if (c) for (const b of terminalBlocks) procs.ensure(c.server, c.session_id, b);
  });
  /** Show a pane anywhere: switch server/session, then focus the block (and its tab). */
  /** From a notification or the tray: its session, tab and pane, with the keyboard in it. */
  async function showPane(server: string, session_id: string, block_id: string | null) {
    if (!block_id) return jumpTo(server, { session_id });
    await goToBlock(server, session_id, block_id);
    // A PR open over the panes would hide it.
    prs.view = null;
    for (let i = 0; i < 40; i++) {
      const ta = document.querySelector<HTMLElement>(`.pane.focused[data-block="${block_id}"] textarea`);
      if (ta) return ta.focus();
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  async function goToBlock(server: string, session_id: string, block_id: string) {
    await jumpTo(server, { session_id });
    await rex.call(server, "session.focus_block", { session_id, block_id }).catch((e) => (status = `Focus: ${e}`));
  }
  /** A pane's name anywhere: its label here, else its program and folder, else the end of its ID. */
  const anyBlockLabel = (server: string, sid: string, block: string) =>
    current?.server === server && current.session_id === sid
      ? blockLabel(block)
      : (procs.title(server, sid, block) ?? progs.labels[`${server}|${sid}|${block}`] ?? block.slice(-6));
  /** A search-all result: show the pane, then find the text in it. */
  async function findInPane(server: string, session_id: string, block_id: string, query: string) {
    await goToBlock(server, session_id, block_id);
    for (let i = 0; i < 40 && !panes[block_id]; i++) await new Promise((r) => setTimeout(r, 50));
    const p = panes[block_id];
    if (!p) return;
    p.openSearch();
    await tick();
    // A pane just shown is still loading its scrollback: look again until it has the text.
    for (let i = 0; i < 15; i++) {
      p.search()?.setQuery(query);
      await new Promise((r) => setTimeout(r, 200));
      if (((p.search()?.results() as { count?: number } | null)?.count ?? 0) > 0) break;
    }
  }
  /** Last element typed in (a pane, or a box in a dialog), to put focus back there. */
  let lastTyping: HTMLElement | null = null;
  function restoreFocus() {
    const a = document.activeElement as HTMLElement | null;
    if (a && a !== document.body && a.isConnected) return;
    if (lastTyping?.isConnected && lastTyping.offsetParent !== null) return lastTyping.focus();
    // A dialog that is open keeps focus inside it.
    const dlg = document.querySelector<HTMLElement>('[role="dialog"]');
    if (dlg) return dlg.focus();
    focusedPane()?.focus();
  }
  function watchWindowFocus() {
    const typing = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (el.matches?.("textarea, input, [contenteditable=true], .cm-content")) lastTyping = el;
    };
    const onFocus = () => setTimeout(restoreFocus, 0);
    const onVis = () => document.visibilityState === "visible" && setTimeout(restoreFocus, 0);
    // Focus that drops to nothing without the user doing anything (the box typed in was
    // re-rendered away, say) goes back to where they were typing. A click or key of theirs
    // just before leaves it alone: they moved it.
    let userAt = 0;
    const user = () => (userAt = performance.now());
    const dropped = (e: FocusEvent) => {
      if (e.relatedTarget) return;
      setTimeout(() => {
        if (performance.now() - userAt < 400) return;
        const a = document.activeElement;
        if (!a || a === document.body) restoreFocus();
      }, 0);
    };
    document.addEventListener("focusin", typing, true);
    document.addEventListener("focusout", dropped, true);
    document.addEventListener("pointerdown", user, true);
    document.addEventListener("keydown", (e) => e.isTrusted && user(), true);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    const un = listen("rex-window-focused", onFocus);
    return () => {
      document.removeEventListener("focusout", dropped, true);
      document.removeEventListener("pointerdown", user, true);
      document.removeEventListener("focusin", typing, true);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
      un.then((f) => f());
    };
  }
  (window as any).__rexFocus = { restore: restoreFocus, last: () => lastTyping };
  const describe = (server: string, sid: string, block: string) => ({
    session: sessionLabel(server, sid),
    block:
      current?.server === server && current.session_id === sid
        ? blockLabel(block)
        : (progs.labels[`${server}|${sid}|${block}`] ?? block.slice(-6)),
  });
  /** Tell the user about a pane: a Windows notification when the window isn't in front, else an
   * in-app notice (unless that pane is on screen), with Show to go there. */
  async function tellAbout(server: string, sid: string, block: string, title: string, body: string, kind: "info" | "warning" | "success" = "info") {
    // Self-tests can say the window is in front (__rexNotifyResult) and read what was told (__rexAlerts).
    const r: string = (window as any).__rexNotifyResult ?? (await notifyProg(title, body, { server, session_id: sid, block_id: block }));
    lastAlert = { server, sid, block, title, body, result: r };
    if (inAutotest) ((window as any).__rexAlerts ??= []).push({ server, sid, block, title, body, result: r });
    if (r !== "focused") return;
    const onScreen = current?.server === server && current.session_id === sid && !!activeWindow && blocksOf(activeWindow).includes(block);
    if (onScreen) return;
    notify(body, kind, {
      title,
      key: `alert:${server}|${sid}|${block}`,
      timeout: 12000,
      go: true,
      action: { label: "Show", run: () => void showPane(server, sid, block) },
    });
  }
  let lastAlert = $state<unknown>(null);
  progs.onAlert = (server, sid, block, st) => {
    const d = describe(server, sid, block);
    const what = st.app ? `${st.app} in ${d.block}` : d.block;
    const body = `${what} (${d.session})${st.detail ? ` — ${st.detail}` : ""}`;
    if (st.state === "waiting" && settings["notifications.waiting"]) void tellAbout(server, sid, block, "Waiting for input", body, "warning");
    else if (st.state === "failed" && settings["notifications.failed"]) void tellAbout(server, sid, block, "Program failed", body, "warning");
    else if (st.state === "finished" && settings["notifications.done"]) void tellAbout(server, sid, block, "Finished", body, "success");
  };
  stuck.onStuck = (server, sid, block, minutes) => {
    const d = describe(server, sid, block);
    const st = progs.get(server, sid, block);
    void tellAbout(server, sid, block, "Maybe stuck", `${st?.app ?? "A program"} in ${d.block} (${d.session}) says it is working, but nothing has changed on its screen for ${minutes} min`, "warning");
  };
  progs.describe = describe;
  startPortWatch({ describe, kindOf: (id) => servers.find((s) => s.id === id)?.kind ?? "" });
  /** Park a pane in the drawer (a tab whose last pane it is closes, so the tab goes whole) and show the drawer. */
  const parkPane = (block: string) =>
    current &&
    park(current.server, current.session_id, block).then(
      () => notify("Parked in the Drawer (right panel): it keeps running until you bring it back or close it", "info"),
      (e) => (status = `Park: ${e}`),
    );
  /** Park every pane of a tab. */
  async function parkTab(w: Win) {
    if (!current) return;
    for (const b of blocksOf(w).filter((x) => terminalBlocks.has(x))) await park(current.server, current.session_id, b).catch((e) => (status = `Park: ${e}`));
    notify("Tab parked in the Drawer (right panel): it keeps running until you bring it back or close it", "info");
  }
  $effect(() => {
    void JSON.stringify(progs.blocks);
    void JSON.stringify(sessions);
    const t = setTimeout(() => updateTray(describe).then((r) => (trayReport = r), () => {}), 150);
    return () => clearTimeout(t);
  });

  const activeWindow = $derived<Win | null>(
    view?.windows?.find((w) => w.window_id === view?.active_window_id) ?? view?.windows?.[0] ?? null,
  );

  type Placed = { block_id: string; rect: [number, number, number, number]; z: number; hidden: boolean };
  const placed = $derived.by<Placed[]>(() => (activeWindow ? placeWindow(activeWindow) : []));
  /** Every window's panes. All stay mounted (terminal and data stream kept),
   * and the ones in other tabs are only hidden, so switching tabs is instant. */
  const placedAll = $derived.by(() =>
    (view?.windows ?? []).flatMap((w) => {
      const active = w.window_id === activeWindow?.window_id;
      return (active ? placed : placeWindow(w)).map((p) => ({ ...p, active }));
    }),
  );
  function placeWindow(w: Win): Placed[] {
    const zoom = w.zoomed_block_id ?? w.tiled_zoomed_block_id ?? null;
    const out: Placed[] = [];
    w.layers.forEach((layer, i) => {
      if (layer.state === "minimized") return;
      for (const l of leaves(layer.layout)) {
        const isZoom = zoom === l.block_id;
        out.push({
          block_id: l.block_id,
          rect: isZoom ? [0, 0, 1, 1] : l.rect,
          z: isZoom ? 100 : i,
          hidden: !!zoom && !isZoom && layer.kind === "tiled",
        });
      }
    });
    return out;
  }

  const terminalBlocks = $derived.by(() => {
    const set = new Set<string>();
    for (const w of view?.windows ?? [])
      for (const layer of w.layers)
        for (const b of layer.blocks ?? [])
          if ((b.creator_name ?? "").startsWith("com.superlogical.terminal") || (b.flavor ?? "").startsWith(SHELL))
            set.add(b.block_id);
    return set;
  });

  const moves =$derived(current ? new Moves(current.server, current.session_id, () => view) : null);
  const otherSessions = $derived(
    current
      ? (sessions[current.server] ?? []).filter((s) => s.session_id !== current!.session_id).map((s) => ({ id: s.session_id, label: s.label }))
      : [],
  );
  const otherWindows = $derived(
    (view?.windows ?? []).filter((w) => w.window_id !== activeWindow?.window_id).map((w) => ({ id: w.window_id, label: tabTitle(w) })),
  );
  const allPanes = $derived(
    (view?.windows ?? []).flatMap((w) =>
      blocksOf(w).map((b) => ({ id: b, label: (w.window_id === activeWindow?.window_id ? "" : `${tabTitle(w)} › `) + blockLabel(b) })),
    ),
  );

  /** Reopen what this client closed last (client.undo_close) and show it. */
  async function undoClose() {
    const server = current?.server ?? lastCloser;
    try {
      const r = await rex.call(server, "client.undo_close", {});
      await jumpTo(server, r);
      return r;
    } catch (e) {
      // Closes can be undone for about a minute, and only by the app that
      // closed them, so "nothing left" is normal rather than an error.
      if (/\bnot_found\b/.test(String(e))) notify("Nothing to reopen. Closed panes, tabs and sessions can be brought back for about a minute.", "info", { key: "undo" });
      else status = `Undo close: ${e}`;
    }
  }

  /** Show a place that may be in another session. */
  async function jumpTo(server: string, p: Place | null) {
    if (!p?.session_id) return;
    if (current?.server === server && current.session_id === p.session_id) return loadView();
    await refreshSessions(server);
    await openSession(server, sessions[server]?.find((x) => x.session_id === p.session_id) ?? { session_id: p.session_id, label: "" });
  }

  async function renameSession(server: string, session_id: string, label: string) {
    await rex.call(server, "session.set_label", { session_id, label }).catch((e) => (status = `Rename: ${e}`));
  }

  async function move(f: (m: Moves) => Promise<unknown>) {
    if (!moves) return;
    try {
      await f(moves);
    } catch (e) {
      status = `Move: ${e}`;
    }
  }

  function onDrop(item: DragItem, t: DropTarget) {
    if (!current) return;
    const toSession = t.kind === "session" && t.server === current.server && t.id !== current.session_id;
    if (item.kind === "block") {
      if (t.kind === "block" && t.id !== item.id) move((m) => m.swap(item.id, t.id));
      else if (t.kind === "window") move((m) => m.toWindow(item.id, t.id));
      else if (toSession) move((m) => m.blockToSession(item.id, t.id));
    } else if (t.kind === "window") move((m) => m.windowBefore(item.id, t.id));
    else if (toSession) move((m) => m.windowToSession(item.id, t.id));
  }

  function onKey(e: KeyboardEvent) {
    if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === "KeyT") {
      e.preventDefault();
      e.stopImmediatePropagation();
      undoClose();
    }
  }


  // Errors also show up as a toast.
  $effect(() => {
    if (status) notify(status, "error", { key: "status", timeout: 10000 });
  });

  // Reopen the last session on start; remember the open one.
  let restored = $state(false);
  async function restoreLast() {
    await settingsReady();
    const last = settings["state.lastSession"];
    if (last && settings["startup.restoreSession"] && !current && !(await invoke("rex_autotest"))) {
      const s = sessions[last.server]?.find((x) => x.session_id === last.session_id);
      if (s) await openSession(last.server, s);
    }
    restored = true;
  }
  $effect(() => {
    const c = current;
    if (restored) rememberSession(c);
  });

  function serverLabel(id: string) {
    return servers.find((s) => s.id === id)?.label ?? placeName(id) ?? id;
  }

  async function refreshServers() {
    servers = await rex.servers();
  }

  /** Connect new servers once: local and WSL right away, remote ones too
   * (a failure just shows a Connect button). */
  async function connectNew() {
    distros = await rex.wslDistros();
    wsl.distros = distros.map((d) => d.name);
    await Promise.all(
      servers.filter((s) => !tried.has(s.id)).map((s) => {
        tried.add(s.id);
        return connectServer(s.id);
      }),
    );
  }

  async function addServer(e: Event) {
    e.preventDefault();
    try {
      const s = await rex.addServer(newLabel, newAddress);
      newLabel = "";
      newAddress = "";
      adding = false;
      await refreshServers();
      tried.add(s.id);
      await connectServer(s.id);
    } catch (err) {
      status = `Add server: ${err}`;
    }
  }

  async function removeServer(srv: ServerInfo) {
    if (!confirm(`Remove "${srv.label}" from the list? Its server and sessions keep running.`)) return;
    if (current?.server === srv.id) {
      current = null;
      view = null;
    }
    await rex.removeServer(srv.id).catch((e) => (status = `${e}`));
    tried.delete(srv.id);
    await refreshServers();
  }

  async function refreshSessions(server: string) {
    try {
      const r = await rex.call(server, "session.list");
      sessions[server] = r.sessions ?? [];
    } catch (e) {
      sessions[server] = [];
    }
  }

  async function connectServer(server: string) {
    try {
      const r = await rex.connect(server);
      clientIds[server] = r.client_id;
      versions[server] = r.server?.rex_version ?? "";
      await refreshSessions(server);
      progs.loadServer(server, (sessions[server] ?? []).map((s) => s.session_id));
    } catch (e) {
      console.warn("connect", server, e);
    }
    await refreshServers();
  }

  // Bumped on every attach; the view it produced carries the same number, so a tab count is only
  // compared within one attach (never across startup, a reconnect or a session switch).
  let attachSeq = 0;
  let viewSeq = -1;
  async function loadView() {
    if (!current) return;
    const c = current;
    const seq = attachSeq;
    const had = viewSeq === seq ? (view?.windows?.length ?? 0) : 0;
    const v: View = await rex.call(c.server, "session.view", { session_id: c.session_id });
    if (current?.server !== c.server || current.session_id !== c.session_id || attachSeq !== seq) return;
    view = v;
    viewSeq = seq;
    // The last tab went away (closed elsewhere, or its last program exited): end the session
    // instead of leaving it empty on the server, like Windows Terminal closes its window.
    if (had > 0 && !(v.windows ?? []).length && settings["session.endWithLastTab"]) endSession(c, false);
  }

  async function openSession(server: string, s: Session) {
    if (current && (current.server !== server || current.session_id !== s.session_id)) {
      rex.detach(current.server, current.session_id).catch(() => {});
    }
    current = { server, session_id: s.session_id };
    view = null;
    const seq = ++attachSeq;
    try {
      const r = await rex.attach(server, s.session_id);
      if (attachSeq !== seq) return;
      clientIds[server] = r.client_id;
      view = r.view;
      viewSeq = seq;
      status = "";
      const srv = servers.find((x) => x.id === server);
      if (srv) agent.ensure(srv, s.session_id, r.client_id);
    } catch (e) {
      status = `Attach failed: ${e}`;
    }
  }

  async function act(method: string, payload: Record<string, unknown>) {
    if (!current) return;
    try {
      return await rex.call(current.server, method, { session_id: current.session_id, ...payload });
    } catch (e) {
      status = `${method}: ${e}`;
    }
  }

  const kindOf = (server: string) => servers.find((s) => s.id === server)?.kind ?? "";
  function shellBlock(extra: Record<string, unknown> = {}) {
    return { block: { flavor: SHELL, ...(Object.keys(extra).length ? { options: extra } : {}) } };
  }

  async function newSession(server: string, label: string | null = null) {
    try {
      const r = await rex.call(server, "session.create", {
        ...(label ? { label } : {}),
        initial_windows: [{ layout: shellBlock() }],
      });
      await refreshSessions(server);
      const s = sessions[server]?.find((x) => x.session_id === r.session_id) ?? { session_id: r.session_id, label: label ?? "" };
      await openSession(server, s);
    } catch (e) {
      status = `Create failed: ${e}`;
    }
  }

  /** End a session (the open one by default). Undoable for about a minute with Ctrl+Shift+T. */
  async function endSession(target: { server: string; session_id: string } | null = current, ask = true) {
    if (!target) return;
    const c = { server: target.server, session_id: target.session_id };
    const label = sessions[c.server]?.find((s) => s.session_id === c.session_id)?.label;
    if (ask && !confirm(`End session "${label ?? c.session_id}" and every program in it? (Ctrl+Shift+T brings it back for a minute.)`)) return;
    if (current?.server === c.server && current.session_id === c.session_id) {
      current = null;
      view = null;
    }
    lastCloser = c.server;
    try {
      await rex.call(c.server, "session.destroy", { session_id: c.session_id, undoable: true });
    } catch (e) {
      notify(`Couldn't end the session: ${e}`, "error", { key: "end-session" });
    }
    await refreshSessions(c.server);
    await afterWorktreeSession(c.server, c.session_id);
  }

  /** Block ids in the current session, to find the one a WSL tab or split adds. */
  const blockIds = () => new Set((view?.windows ?? []).flatMap((w) => w.layers.flatMap((l) => leaves(l.layout).map((x) => x.block_id))));
  /** Remember which distro a new WSL pane runs (its icon, and splits of it). */
  async function withWsl(distro: string | undefined, run: () => Promise<unknown>) {
    const before = blockIds();
    const r = await run();
    if (!distro || !current) return r;
    const s = current;
    // The new block shows up with the next view.
    for (let i = 0; i < 40; i++) {
      const added = [...blockIds()].filter((b) => !before.has(b));
      if (added.length) {
        for (const b of added) wsl.byBlock[b] = distro;
        break;
      }
      if (current !== s) break;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    return r;
  }
  /** A new tab: a shell, or `agent` started as its program (a shell follows when it ends). */
  const newTab = async (options: Record<string, unknown> = {}, agent?: AgentId) => {
    tabMenu = false;
    options = withProjectDir(options);
    if (agent && current) {
      const at = current;
      try {
        options = await agentOptionsOn(at.server, kindOf(at.server), options, agent);
      } catch (e) {
        notify(`Couldn't start ${AGENTS[agent].short}: ${e}`, "error");
        return;
      }
      // Another session was opened meanwhile: the tab isn't for that one.
      if (current?.server !== at.server || current.session_id !== at.session_id) return;
    }
    const distro = (options as { wslDistro?: string }).wslDistro;
    const { wslDistro: _, ...opts } = options as Record<string, unknown> & { wslDistro?: string };
    return withWsl(distro, () => act("session.new_window", { layout: shellBlock(opts), focus: true }));
  };
  // A WSL shell as a terminal of the Windows server.
  const wslShell = (d: string, cwd = "~") => ({ shell: "none", command: ["wsl.exe", "-d", d, "--cd", cwd], wslDistro: d });
  /** A new pane like the focused one: a WSL pane splits into the same distro (in its directory, when it reported one), anything else into the default shell. */
  function likeFocused(): Record<string, unknown> {
    const b = activeWindow?.focused_block_id;
    if (!b || !current) return {};
    if (isWslPane(current.server, current.session_id, b)) {
      const d = wslDistroOf(b) ?? distros.find((x) => !/^docker-desktop/i.test(x.name))?.name ?? "Debian";
      const pwd = procs.get(current.server, current.session_id, b)?.pwd?.path;
      return wslShell(d, pwd?.startsWith("/") ? pwd : "~");
    }
    return {};
  }
  const split = (direction: "horizontal" | "vertical", options: Record<string, unknown> = likeFocused()) => {
    options = withProjectDir(options);
    const distro = (options as { wslDistro?: string }).wslDistro;
    const { wslDistro: _, ...opts } = options as Record<string, unknown> & { wslDistro?: string };
    return withWsl(distro, () =>
      act("session.new_split", {
        anchor_id: activeWindow?.focused_block_id ?? undefined,
        window_id: activeWindow?.focused_block_id ? undefined : activeWindow?.window_id,
        direction,
        side: "after",
        layout: shellBlock(opts),
        focus: true,
      }),
    );
  };
  const closePane = () =>
    activeWindow?.focused_block_id && act("block.close", { block_id: activeWindow.focused_block_id, undoable: true });
  // Closing the last tab ends the session (setting), since Rex would keep it empty.
  const closeTab = (w: Win) => {
    const ws = view?.windows ?? [];
    if (settings["session.endWithLastTab"] && current && ws.length === 1 && ws[0].window_id === w.window_id) return endSession(current, false);
    return act("session.close_window", { window_id: w.window_id, undoable: true });
  };
  const focusTab = (w: Win) => {
    // Show it now; the server's view change confirms it a round trip later.
    if (view && view.active_window_id !== w.window_id) view.active_window_id = w.window_id;
    return act("session.focus_window", { window_id: w.window_id });
  };
  /** Tab number `i` as shown (negative: from the end), or one step from the active one (wrapping). */
  function tabBy(how: { step: number } | { index: number }) {
    const ws = view?.windows ?? [];
    if (!ws.length) return;
    const at = ws.findIndex((w) => w.window_id === activeWindow?.window_id);
    const i = "step" in how ? (Math.max(0, at) + how.step + ws.length) % ws.length : how.index < 0 ? ws.length + how.index : how.index;
    if (ws[i] && ws[i].window_id !== activeWindow?.window_id) focusTab(ws[i]);
  }
  /** Move a tab one place left or right (session.move_window: before a window, or to the end). */
  function moveTab(w: Win, by: -1 | 1) {
    const ws = view?.windows ?? [];
    const i = ws.findIndex((x) => x.window_id === w.window_id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ws.length) return;
    const before = by < 0 ? ws[j].window_id : ws[j + 1]?.window_id;
    return act("session.move_window", { window_id: w.window_id, ...(before ? { before_window_id: before } : {}) });
  }
  /** A new tab in the folder of this tab's focused pane. */
  function duplicateTab(w: Win) {
    const b = w.focused_block_id ?? blocksOf(w)[0];
    const i = current && b ? procs.get(current.server, current.session_id, b) : undefined;
    const dir = (i?.pwd && i.fg && i.pwd.pid === i.fg.pid ? i.pwd.path : undefined) ?? i?.fg?.cwd ?? i?.child?.cwd;
    return newTab(dir ? shellOptionsAt(dir) : {});
  }
  /** Close every other tab, or only those to the right (undoable, one by one). */
  async function closeOthers(w: Win, rightOnly = false) {
    const ws = view?.windows ?? [];
    const i = ws.findIndex((x) => x.window_id === w.window_id);
    for (const x of ws.filter((_, k) => (rightOnly ? k > i : k !== i))) await act("session.close_window", { window_id: x.window_id, undoable: true });
  }
  // Per session: the tab strip shows the tabs agents opened (otherwise only a chip and the active one).
  let agentStripOpen = $state<Record<string, boolean>>({});
  let tabCtx = $state<string | null>(null);
  /** A session's pull request (its panes' branch on GitHub, or what Claude Code linked). */
  /** A tab's panes, its focused one first (for its pull requests). */
  const tabBlocksOf = (w: Win | null | undefined) => {
    if (!w) return [];
    const bs = blocksOf(w);
    return w.focused_block_id && bs.includes(w.focused_block_id) ? [w.focused_block_id, ...bs.filter((b) => b !== w.focused_block_id)] : bs;
  };
  const focusPane = (block_id: string) => {
    if (activeWindow?.focused_block_id !== block_id) act("session.focus_block", { block_id });
  };
  const zoomPane = () =>
    activeWindow?.focused_block_id && act("session.zoom_block", { block_id: activeWindow.focused_block_id });

  // ---------------------------------------------------------------- projects
  let openProjectDlg = $state<OpenProject>();
  let openProjectOpen = $state(false);
  $effect(() => {
    loadProjects().catch((e) => (status = `Projects: ${e}`));
  });
  // Where sessions' terminals work, so sessions in a project's folder show under it.
  $effect(() => {
    if (!projects.list.length) return;
    for (const srv of servers) {
      const list = sessions[srv.id];
      const kind = srv.kind;
      if (list?.length) untrack(() => loadFolders(srv.id, kind, list));
    }
  });
  /** Projects view once there is a project, unless the user picked a view. */
  const sidebarView = $derived(settings["sidebar.view"] || (projects.list.length ? "projects" : "servers"));
  /** The project the open session belongs to. */
  const projectHere = $derived(current ? projectOf(current.server, current.session_id, sessions[current.server] ?? []) : null);
  /** A pane's folder: the one its foreground program reported, else that program's own. */
  function paneDir(server: string, session: string, block: string): string | undefined {
    const i = procs.get(server, session, block);
    if (i?.pwd && (!i.fg || i.pwd.pid === i.fg.pid)) return i.pwd.path;
    return i?.fg?.cwd ?? i?.child?.cwd;
  }
  /** Where a new tab or split of a project's session starts: the focused pane's folder when it is inside the project, else the project root. */
  function projectDir(): string | null {
    const ph = projectHere;
    if (!ph || !current) return null;
    const b = activeWindow?.focused_block_id;
    let dir = b ? paneDir(current.server, current.session_id, b) : undefined;
    const root = ph.host.path;
    // A WSL pane on This PC reports Linux folders: as This PC sees them (in its distro, or /mnt/c as C:\).
    if (dir?.startsWith("/") && servers.find((s) => s.id === current!.server)?.kind === "local")
      dir = linuxToLocal(dir, wslDistroOf(b!) ?? wslFromUnc(root)?.distro) ?? undefined;
    if (dir && isInside(dir, root)) return dir;
    return root;
  }
  /** New shells in a project's session start in the project, unless told where or what to run. */
  function withProjectDir(options: Record<string, unknown>): Record<string, unknown> {
    if (options.cwd || options.command) return options;
    const dir = projectDir();
    return dir ? { ...shellOptionsAt(dir), ...options } : options;
  }
  /** Open a project folder: focus its session, or create one named after the folder that starts there (with the project's saved layout, if any). */
  /** `at`: make the new session in another folder of the project (a worktree), with this label.
   * `agent`: a new session's first terminal runs it (a shell follows when it ends). */
  async function openProject(server: string, path: string, into?: Project, fresh = false, at?: { dir: string; label: string; wt?: Omit<ProjectWorktree, "session_id"> }, agent?: AgentId): Promise<string | undefined> {
    await loadProjects();
    // As the server takes it: on This PC a Linux path is a WSL folder, on WSL C:\x is /mnt/c/x.
    try {
      path = await invoke<string>("rex_projects_resolve", { server, path });
    } catch (e) {
      status = `Open project: ${e}`;
      return;
    }
    const { project, host } = ensureHost(server, path, into);
    try {
      await refreshSessions(server);
      await loadFolders(server, servers.find((s) => s.id === server)?.kind ?? "", sessions[server] ?? []);
      // The session used last in the folder; resh: one more, named <folder>-2, -3, …
      let s = fresh ? undefined : hostCurrent(host, sessions[server] ?? []);
      let typeAgent = false;
      if (!s) {
        const label = at?.label ?? (fresh && hostCurrent(host, sessions[server] ?? []) ? nextLabel(host, sessions[server] ?? []) : baseName(host.path));
        const dir = at?.dir ?? host.path;
        const unc = wslFromUnc(dir);
        let sid: string;
        if (project.layout) {
          const r = await openProjectLayout(server, dir, project.layout, label);
          sid = r.session_id;
          if (unc) for (const b of r.blocks) wsl.byBlock[b] = unc.distro;
          // The layout says what its panes run, so the agent is typed into the focused one (unless
          // the layout starts one itself).
          typeAgent = !!agent && !project.layout.windows.some((w) => panesOf(w.layout).some((p) => startsAgent(p.command)));
        } else {
          const base = shellOptionsAt(dir);
          const { wslDistro: _, ...opts } = (agent ? await agentOptionsOn(server, kindOf(server), base, agent) : base) as Record<string, unknown> & { wslDistro?: string };
          const r = await rex.call(server, "session.create", { label, initial_windows: [{ layout: shellBlock(opts) }] });
          sid = r.session_id;
          if (unc) for (const w of r.initial_windows ?? []) for (const b of w.block_ids ?? []) wsl.byBlock[b] = unc.distro;
        }
        await refreshSessions(server);
        s = sessions[server]?.find((x) => x.session_id === sid) ?? { session_id: sid, label };
      }
      if (!host.session_id || !(sessions[server] ?? []).some((x) => x.session_id === host.session_id)) host.session_id = s.session_id;
      else if (host.session_id !== s.session_id && !(host.sessions ?? []).includes(s.session_id)) host.sessions = [...(host.sessions ?? []).filter((id) => (sessions[server] ?? []).some((x) => x.session_id === id)), s.session_id];
      host.lastSession = s.session_id;
      if (at?.wt) host.worktrees = [...(host.worktrees ?? []).filter((w) => (sessions[server] ?? []).some((x) => x.session_id === w.session_id)), { ...at.wt, session_id: s.session_id }];
      project.lastOpened = Date.now();
      await saveProjects();
      await openSession(server, s);
      if (agent && typeAgent) void typeAgentHere(server, s.session_id, agent);
      return s.session_id;
    } catch (e) {
      await saveProjects().catch(() => {});
      status = `Open project: ${e}`;
    }
  }
  const openProjectHost = (_p: Project, h: ProjectHost) => openProject(h.server, h.path);

  // ---- New session in a worktree of its own ("+" on a project; setting projects.worktree).
  let wtDlg = $state<WorktreeDialog>();
  let wtOpen = $state(false);
  let wtFor: { p: Project; h: ProjectHost; program?: Program } | null = null;
  const agentOf = (p: Program | undefined) => (isAgentName(p) ? p : undefined);
  /** Type `claude` or `codex` into the focused pane of the session just opened: only for a project
   * with a saved layout; any other session starts the agent as its terminal's program. */
  async function typeAgentHere(server: string, sid: string, prog: AgentId) {
    for (let t = 0; t < 15000; t += 200) {
      const b = current?.server === server && current.session_id === sid ? activeWindow?.focused_block_id : null;
      if (b) {
        await new Promise((r) => setTimeout(r, 400));
        await typeInto(server, sid, b, agentCmd(prog), true).catch((e) => notify(`Couldn't start ${AGENTS[prog].short}: ${e}`, "error"));
        return;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  /** project id → what is being made for it, shown in the sidebar at once. */
  let pendingNew = $state<Record<string, string>>({});
  /** How long the last + took, by step (ms), for self-tests and the log. */
  let newTimings: Record<string, number> = {};
  async function newProjectSession(p: Project, h: ProjectHost, mode: "auto" | "main" | "worktree" | "quick" = "auto", program: Program = "terminal") {
    if (mode === "quick") return quickWorktree(p, h, program);
    const want = mode === "worktree" || (mode === "auto" && settings["projects.worktree"]);
    const plain = async () => {
      const t0 = performance.now();
      await openProject(h.server, h.path, p, true, undefined, agentOf(program));
      newTimings = { open: Math.round(performance.now() - t0) };
    };
    if (!want) return plain();
    const info = await invoke<WtInfo>("rex_worktree_info", { server: h.server, path: h.path }).catch(() => ({ repo: false }) as WtInfo);
    if (!info.repo) {
      if (mode === "worktree") notify(`${p.name} isn't a git repository: a new session in its folder`, "info");
      return plain();
    }
    wtFor = { p, h, program };
    await wtDlg?.show(h.server, h.path, p.name, info);
  }
  /** + > New worktree: no questions; the row shows at once, git runs in the background. */
  async function quickWorktree(p: Project, h: ProjectHost, program: Program) {
    if (pendingNew[p.id]) return;
    const t0 = performance.now();
    newTimings = {};
    pendingNew[p.id] = "Making a worktree…";
    try {
      const w = await invoke<WtMade & { repo: boolean }>("rex_worktree_quick", { server: h.server, path: h.path }).catch((e) => {
        notify(`New worktree: ${e}`, "error", { key: "wt-quick" });
        return null;
      });
      newTimings.git = Math.round(performance.now() - t0);
      if (!w) return;
      pendingNew[p.id] = w.repo ? `Opening ${w.name}…` : "Opening…";
      const t1 = performance.now();
      if (!w.repo) {
        notify(`${p.name} isn't a git repository: a new session in its folder`, "info");
        await openProject(h.server, h.path, p, true, undefined, agentOf(program));
      } else {
        await openProject(h.server, h.path, p, true, { dir: w.path, label: `${baseName(h.path)}-${w.name}`, wt: { path: w.path, branch: w.branch, name: w.name } }, agentOf(program));
        notify(w.note ?? `Session in worktree ${w.name} on branch ${w.branch} (from ${w.base})`, w.note ? "warning" : "success", { key: "wt-quick" });
      }
      newTimings.open = Math.round(performance.now() - t1);
      newTimings.total = Math.round(performance.now() - t0);
      console.info("new worktree session", newTimings);
    } finally {
      delete pendingNew[p.id];
    }
  }
  async function worktreeMade(w: WtMade) {
    const f = wtFor;
    if (!f) return;
    await openProject(f.h.server, f.h.path, f.p, true, { dir: w.path, label: `${baseName(f.h.path)}-${w.name}`, wt: { path: w.path, branch: w.branch, name: w.name } }, agentOf(f.program));
    notify(w.note ?? `Session in worktree ${w.name} on branch ${w.branch} (from ${w.base})`, w.note ? "warning" : "success");
  }
  /** After a worktree session ends: offer to remove the worktree only when nothing would be lost. */
  let wtGone = $state<{ server: string; session: string; host: ProjectHost; wt: ProjectWorktree } | null>(null);
  let wtGoneOpen = $state(false);
  async function afterWorktreeSession(server: string, session_id: string) {
    const f = worktreeOf(server, session_id);
    if (!f) return;
    const st = await invoke<{ exists: boolean; dirty?: boolean; ahead?: number | null; safe: boolean }>("rex_worktree_state", { server, path: f.wt.path, branch: f.wt.branch }).catch(() => null);
    if (!st?.exists) return forgetWorktree(f.host, session_id);
    if (st.safe) {
      wtGone = { server, session: session_id, host: f.host, wt: f.wt };
      wtGoneOpen = true;
    } else
      notify(`Kept worktree ${f.wt.name} (${f.wt.branch}): ${st.dirty ? "it has uncommitted changes" : `${st.ahead ?? "some"} commit${st.ahead === 1 ? "" : "s"} not merged`}`, "info", { key: "wt-kept" });
  }
  function forgetWorktree(host: ProjectHost, session_id: string) {
    host.worktrees = (host.worktrees ?? []).filter((w) => w.session_id !== session_id);
    saveProjects().catch(() => {});
  }
  async function removeWorktree() {
    const g = wtGone;
    wtGoneOpen = false;
    wtGone = null;
    if (!g) return;
    try {
      const r = await invoke<{ branch_removed: boolean }>("rex_worktree_remove", { server: g.server, path: g.wt.path, branch: g.wt.branch });
      forgetWorktree(g.host, g.session);
      notify(`Removed worktree ${g.wt.name}${r.branch_removed ? ` and branch ${g.wt.branch}` : ""}`, "success");
    } catch (e) {
      notify(`${e}`, "error", { key: "wt-remove" });
    }
  }
  // The session on screen is its project's "last used": a click on the project comes back to it.
  let lastSaveTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const c = current;
    if (!c) return;
    const found = untrack(() => projectOf(c.server, c.session_id, sessions[c.server] ?? []));
    if (!found || found.host.lastSession === c.session_id) return;
    found.host.lastSession = c.session_id;
    clearTimeout(lastSaveTimer);
    lastSaveTimer = setTimeout(() => saveProjects().catch(() => {}), 1500);
  });
  /** A project's changes: its session, with the Files panel listing what changed in its repository. */
  /** Save the open session's tabs and splits as its project's layout, used when the session is created again. */
  async function saveProjectLayout() {
    const ph = projectHere;
    if (!ph || !current) throw new Error("this session isn't a project's");
    ph.project.layout = await captureProjectLayout(current.server, current.session_id, ph.host.path, ph.project.name);
    await saveProjects();
    notify(`Saved the layout of "${ph.project.name}"`, "success");
  }
  const revealHost = (h: ProjectHost) => invoke("rex_projects_reveal", { server: h.server, path: h.path }).catch((e) => (status = `Reveal: ${e}`));
  const showOpenProject = (p: Project | null = null) => openProjectDlg?.show(p);

  // The client's own actions, for the command palette (Ctrl+Shift+P).
  const focusedPane = () => (activeWindow?.focused_block_id ? panes[activeWindow.focused_block_id] : undefined);
  const paneAct = (f: (p: TerminalPane) => unknown) => () => {
    const p = focusedPane();
    if (!p) throw new Error("no focused terminal");
    return f(p);
  };
  const clientActions = $derived.by<ClientAction[]>(() => {
    const srv = current?.server ?? servers.find((s) => s.status === "connected")?.id;
    const a: ClientAction[] = [
      { name: "session.new", title: "New Session", category: "Session", run: () => srv && newSession(srv) },
      { name: "project.open", title: "Open Project…", category: "Project", keywords: "folder repository git recent", run: () => showOpenProject() },
      ...Object.keys(restore.pending)
        .filter((id) => restore.pending[id]?.length)
        .map((id) => ({ name: `session.restore.${id}`, title: `Sessions: Restore Tabs from Before the Restart (${serverLabel(id)})`, category: "Session", keywords: "reboot recover resume", run: () => restore.restore(id) })),
      sidebarView === "projects"
        ? { name: "sidebar.servers", title: "Sidebar: Show Sessions by Server", category: "View", keywords: "projects", run: () => setSetting("sidebar.view", "servers") }
        : { name: "sidebar.projects", title: "Sidebar: Show Projects", category: "View", keywords: "servers folders", run: () => setSetting("sidebar.view", "projects") },
      ...(projectHere
        ? [
            { name: "project.save_layout", title: "Save Layout for This Project", category: "Project", keywords: "template workspace tabs splits", run: saveProjectLayout },
            { name: "project.another_host", title: "Open This Project on Another Host…", category: "Project", run: () => showOpenProject(projectHere!.project) },
          ]
        : []),
      { name: "agents.show", title: "Show Agent Dashboard", category: "View", keywords: "ai programs status waiting failed working", run: () => (dashOpen = true) },
      { name: "agents.needs_you", title: "Agents: Needs You", category: "View", keys: settings["keys.inbox"], keywords: "inbox reply waiting answer yes claude", run: openNeedsYou },
      { name: "search.all", title: "Search All Terminals…", category: "View", keys: settings["keys.searchAll"], keywords: "find grep scrollback every server", run: () => (searchAllOpen = true) },
      { name: "jump.to", title: "Jump to…", category: "View", keys: settings["keys.jump"], keywords: "switch go session tab pane name", run: () => (jumpOpen = true) },
      { name: "resume.show", title: "Show Program Resume", category: "Server", keywords: "restart trust rules", run: () => (resumeFor = servers.find((s) => s.id === srv) ?? null) },
      ...gActions({ server: srv, current, focused: activeWindow?.focused_block_id ?? null, side: (t) => (side = t), templates: () => (templatesOpen = true), park: parkPane, parkKeys: settings["keys.park"], opened: openCreated }),
      ...featureFActions(),
    ];
    if (!current) return a;
    a.push(
      { name: "session.end", title: "End Session", category: "Session", run: endSession },
      { name: "window.new", title: "New Tab", category: "Tab", keys: settings["keys.newTab"], run: () => newTab() },
      ...distros.filter(() => current?.server === "local").map((d) => ({ name: "window.new", title: `New Tab: WSL ${d.name}`, category: "Tab", args: { wsl: d.name }, run: () => newTab(wslShell(d.name)) })),
      { name: "window.close", title: "Close Tab", category: "Tab", keys: settings["keys.closeTab"], run: () => activeWindow && closeTab(activeWindow) },
      // Renamed by hand: back to the program's title (or "program — folder"). An empty label is the server's default.
      { name: "window.auto_name", title: "Tab: Automatic Name", category: "Tab", keywords: "rename reset title claude", run: () => activeWindow && act("session.set_window_label", { window_id: activeWindow.window_id, label: "" }) },
      { name: "pane.keybar", title: "Show or Hide the Key Bar", category: "Pane", keywords: "buttons mouse enter send escape arrows claude answer", run: () => setSetting("keybar.show", !settings["keybar.show"]) },
      { name: "pane.auto_name", title: "Pane: Automatic Name", category: "Pane", keywords: "rename reset title claude", run: () => activeWindow?.focused_block_id && act("session.set_block_label", { block_id: activeWindow.focused_block_id, label: "" }) },
      { name: "window.next", title: "Next Tab", category: "Tab", keys: settings["tabs.ctrlTab"] === "recent" && settings["keys.nextTab"] === "Ctrl+Tab" ? "Ctrl+PageDown" : settings["keys.nextTab"], keywords: "switch", run: () => tabBy({ step: 1 }) },
      { name: "window.previous", title: "Previous Tab", category: "Tab", keys: settings["tabs.ctrlTab"] === "recent" && settings["keys.prevTab"] === "Ctrl+Shift+Tab" ? "Ctrl+PageUp" : settings["keys.prevTab"], keywords: "switch", run: () => tabBy({ step: -1 }) },
      { name: "window.duplicate", title: "Duplicate Tab", category: "Tab", keys: settings["keys.duplicateTab"], keywords: "copy same folder", run: () => activeWindow && duplicateTab(activeWindow) },
      { name: "window.rename", title: "Rename Tab", category: "Tab", keys: settings["keys.renameTab"], run: () => activeWindow && (renaming = activeWindow.window_id) },
      { name: "window.move_left", title: "Move Tab Left", category: "Tab", keys: settings["keys.moveTabLeft"], keywords: "reorder", run: () => activeWindow && moveTab(activeWindow, -1) },
      { name: "window.move_right", title: "Move Tab Right", category: "Tab", keys: settings["keys.moveTabRight"], keywords: "reorder", run: () => activeWindow && moveTab(activeWindow, 1) },
      { name: "window.close_others", title: "Close Other Tabs", category: "Tab", run: () => activeWindow && closeOthers(activeWindow) },
      { name: "window.close_right", title: "Close Tabs to the Right", category: "Tab", run: () => activeWindow && closeOthers(activeWindow, true) },
      { name: "client.undo_close", title: "Reopen Closed Tab, Pane or Session", category: "Tab", keys: "Ctrl+Shift+T", keywords: "undo restore", run: undoClose },
      { name: "pane.split", title: "Split Right", category: "Pane", args: { direction: "right" }, run: () => split("horizontal") },
      { name: "pane.split", title: "Split Down", category: "Pane", args: { direction: "down" }, run: () => split("vertical") },
      ...(current?.server === "local"
        ? [
            { name: "pane.split", title: "Split Right: Default Shell", category: "Pane", args: { direction: "right", shell: "default" }, run: () => split("horizontal", {}) },
            { name: "pane.split", title: "Split Down: Default Shell", category: "Pane", args: { direction: "down", shell: "default" }, run: () => split("vertical", {}) },
            ...distros.flatMap((d) => [
              { name: "pane.split", title: `Split Right: WSL ${d.name}`, category: "Pane", args: { direction: "right", wsl: d.name }, run: () => split("horizontal", wslShell(d.name)) },
              { name: "pane.split", title: `Split Down: WSL ${d.name}`, category: "Pane", args: { direction: "down", wsl: d.name }, run: () => split("vertical", wslShell(d.name)) },
            ]),
          ]
        : []),
      { name: "pane.zoom", title: "Zoom Pane", category: "Pane", run: zoomPane },
      { name: "pane.close", title: "Close Pane", category: "Pane", run: closePane },
      { name: "pane.next", title: "Next Pane", category: "Pane", run: () => act("session.focus_next_pane", {}) },
      { name: "pane.previous", title: "Previous Pane", category: "Pane", run: () => act("session.focus_previous_pane", {}) },
      { name: "pane.find", title: "Find in Scrollback", category: "Pane", keywords: "search", run: paneAct((p) => p.openSearch()) },
      { name: "pane.export", title: "Export Pane: Plain Text", category: "Pane", args: { format: "text" }, keywords: "save", run: paneAct((p) => p.exportContent("text")) },
      { name: "pane.export", title: "Export Pane: With Colors (ANSI)", category: "Pane", args: { format: "vt" }, keywords: "save vt", run: paneAct((p) => p.exportContent("vt")) },
      { name: "pane.export", title: "Export Pane: With Colors (HTML)", category: "Pane", args: { format: "html" }, keywords: "save", run: paneAct((p) => p.exportContent("html")) },
    );
    return a;
  });

  /** Show a session just made elsewhere (a template). */
  async function openCreated(server: string, session_id: string) {
    await refreshSessions(server);
    await openSession(server, sessions[server]?.find((x) => x.session_id === session_id) ?? { session_id, label: "" });
  }

  function onEvent(server: string, ev: any) {
    progs.event(server, ev);
    procs.event(server, ev);
    clipboardEvent(server, ev);
    clients.event(server, ev);
    switch (ev.type) {
      case "session_created":
      case "session_destroyed":
      case "session_moved":
        refreshSessions(server);
        if (ev.type === "session_destroyed" && current?.server === server && current.session_id === ev.payload?.session_id) {
          current = null;
          view = null;
        }
        break;
      case "session_event": {
        const sid = ev.payload?.session_id;
        const inner = ev.payload?.event;
        if (inner?.type === "session_label_changed") refreshSessions(server);
        if (current?.server === server && current.session_id === sid && inner?.type === "session_view_changed") {
          const rev = inner.payload?.revision ?? Infinity;
          if (!view || rev > view.revision) loadView();
        }
        break;
      }
    }
  }

  async function onServerStatus(p: { server: string; status: string; resumed: boolean | null }) {
    await refreshServers();
    if (p.status === "connected") {
      await refreshSessions(p.server);
      const srvInfo = servers.find((x) => x.id === p.server);
      // Tabs lost in a restart of the server: offer them back. (Self-tests check it themselves.)
      if (!inAutotest && !bootOnly) restore.check(p.server).catch(() => {});
      if (!inAutotest && !bootOnly) rexUpdates.check(servers.filter((x) => x.id === p.server), { onshow: (id) => openPanel(id) }).catch(() => {});
      if (srvInfo) agent.revive(srvInfo, (sessions[p.server] ?? []).map((s) => s.session_id), clientIds[p.server]);
      if (p.resumed === false) progs.loadServer(p.server, (sessions[p.server] ?? []).map((s) => s.session_id));
      if (p.resumed === false && current?.server === p.server) {
        // The server forgot us: attach again and reopen every pane.
        const s = sessions[p.server]?.find((x) => x.session_id === current!.session_id);
        if (s) {
          await openSession(p.server, s);
          epoch++;
        } else {
          current = null;
          view = null;
        }
      }
    }
  }

  // Keep keyboard focus on the focused block's pane.
  // Only when the focused pane itself changes (another pane, tab or session): every update of
  // the view (a title, a status) ran this and took focus from a text box the user typed in.
  let focusedKey = "";
  $effect(() => {
    const f = activeWindow?.focused_block_id;
    const key = `${current?.server}|${current?.session_id}|${activeWindow?.window_id}|${f}`;
    if (!f || key === focusedKey) return;
    focusedKey = key;
    tick().then(() => panes[f]?.focus());
  });

  // REX4W_AUTOTEST=<name>: scripted checks, see docs/TESTING.md.
  async function autotest() {
    const name = await invoke<string | null>("rex_autotest");
    if (!name || name === "x-boot") return;
    (window as any).__rexAutotest = name;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const screenOf = (b: string) => {
      const t = (window as any).__rexTerms?.[b];
      if (!t) return [];
      const lines: string[] = [];
      for (let i = 0; i < t.buffer.active.length; i++) lines.push(t.buffer.active.getLine(i)?.translateToString(true) ?? "");
      return lines.filter((l) => l.trim()).slice(-6);
    };
    const report: Record<string, unknown> = { name };
    if (await featureTests(name, {
      newSession, act, sleep, report,
      current: () => current, activeWindow: () => activeWindow, panes: () => panes, servers: () => servers,
      palette: () => palette, resume: async (s) => ((resumeFor = s), await tick(), resumePanel),
    })) return;
    const typeKeys = async (text: string) => {
      const ta = document.querySelector<HTMLTextAreaElement>(".pane.focused textarea")!;
      for (const ch of text) {
        const code = ch === " " ? "Space" : ch === "-" ? "Minus" : /\d/.test(ch) ? `Digit${ch}` : `Key${ch.toUpperCase()}`;
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: ch, code, bubbles: true }));
      }
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
      await sleep(2500);
    };
    report.servers = servers.map((s) => `${s.id}:${s.status}`);
    report.distros = distros;
    if (name.startsWith("e-")) {
      await autotestE(name, report, {
        server: "local", newSession, current: () => current, view: () => view, activeWindow: () => activeWindow,
        clientId: () => clientIds.local ?? "", panes: () => panes, act, sleep, refreshSessions, openSession,
        openDash: () => (dashOpen = true), dashOpen: () => dashOpen,
        split, wslShell, distros: () => distros.map((d) => d.name),
        servers: () => servers, openPanel, panelServer: () => panel?.server ?? null,
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name.startsWith("p-") || name === "pg-all") {
      await (name === "pg-all" ? autotestPG : autotestP)(name, report, {
        openProject, newTab: () => newTab(), split, act, sleep, refreshSessions, openSession,
        current: () => current, view: () => view, activeWindow: () => activeWindow, sessions: () => sessions,
        dialog: () => openProjectDlg!, saveLayout: saveProjectLayout, projectHere: () => projectHere,
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "focus-all" || name.startsWith("focus-all:")) {
      await autotestFocus(name, report, { openSession, refreshSessions, current: () => current, activeWindow: () => activeWindow, sessions: () => sessions, side: (t) => (side = t), sleep }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "wt-all") {
      await autotestWT(name, report, { openProject: (s, p) => openProject(s, p), endSession: (x, ask) => endSession(x, ask), refreshSessions, current: () => current, sessions: () => sessions, timings: () => newTimings }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "fe-all") {
      await autotestV(name, report, { openProject, sleep, setSide: async (t) => ((side = t), await tick()) }).catch((e) => (report.error = ``));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "pr-shot" || name.startsWith("pr-shot:")) {
      await autotestPRShot(name, report, { newSession, sleep, current: () => current, activeWindow: () => activeWindow, side: (t: SideTab | null) => (side = t) }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify({ ...report, name: "pr-shot" })) });
      return;
    }
    if (name === "pr-wsl") {
      await autotestPRWsl(name, report, { newSession, sleep, current: () => current, activeWindow: () => activeWindow, side: (t: SideTab | null) => (side = t) }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "pr-probe") {
      await autotestPRProbe(report, sleep, () => servers as any).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "pr-all") {
      await autotestPR(name, report, { newSession, sleep, current: () => current, activeWindow: () => activeWindow, side: (t: SideTab | null) => (side = t) }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "ws-1" || name === "ws-2") {
      let made = "";
      await autotestW(name, report, {
        sleep,
        openPanel: async () => {
          await newSession("local", "rex4w-test-w");
          made = current?.session_id ?? "";
          for (let i = 0; i < 50 && !view; i++) await sleep(100);
          side = "files";
          await tick();
        },
        done: async () => {
          side = null;
          if (made) await rex.call("local", "session.destroy", { session_id: made }).catch(() => {});
        },
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "t-all") {
      await autotestT(name, report, {
        newSession, refreshSessions, sleep, act, current: () => current, activeWindow: () => activeWindow, view: () => view,
        tabTitle, blockLabel, sessionLabel, paletteActions: () => clientActions.map((a) => a.name),
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "o-open") {
      await autotestO(name, report, {
        newSession, current: () => current, focusedBlock: () => activeWindow?.focused_block_id, clientId: () => clientIds.local ?? "", requests: () => openRequests!,
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "i-all") {
      await autotestI(name, report, {
        newSession, refreshSessions, sleep, act, current: () => current, activeWindow: () => activeWindow, view: () => view, panes: () => panes,
        open: async (what: "inbox" | "search" | "jump") => {
          if (what === "inbox") openNeedsYou();
          if (what === "search") searchAllOpen = true;
          if (what === "jump") jumpOpen = true;
          await tick();
        },
        isOpen: () => ({ inbox: dashOpen && dashFilter === "attention", search: searchAllOpen, jump: jumpOpen }),
        close: () => ((dashOpen = false), (searchAllOpen = false), (jumpOpen = false)),
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name.startsWith("gd-")) {
      await autotestD(name, report, {
        openProject, sleep, current: () => current, sessions: () => sessions,
        setSide: async (t) => ((side = t), await tick()),
        openChanges: async (server, path) => (showFiles({ server, path, changes: true }), (side = "files"), await tick()),
      }).catch((e) => (report.error = ``));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name.startsWith("u-")) {
      await autotestU(name, report, {
        newSession, act, sleep, current: () => current, activeWindow: () => activeWindow, servers: () => servers,
        openDash: async () => ((dashOpen = true), await tick()), closeDash: () => (dashOpen = false),
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name.startsWith("h-")) {
      await autotestH(name, { current: () => current, view: () => view, activeWindow: () => activeWindow, status: () => status, newSession, sessions: () => sessions.local ?? [], act, focusTab, undoClose });
      return;
    }
    if (name.startsWith("a-")) {
      await autotestA(name, {
        server: "local",
        current: () => current,
        view: () => view,
        activeWindow: () => activeWindow,
        sessions: () => sessions.local ?? [],
        status: () => status,
        trayReport: () => trayReport,
        progs,
        moves: () => moves,
        newSession,
        openSession,
        refreshSessions,
        act,
        undoClose,
      });
      return;
    }
    if (name.startsWith("f-")) {
      await autotestF(name, report, {
        servers: () => servers, refreshServers, connectServer, tried, newSession, split, newTab: () => newTab(), act, sleep, screenOf,
        current: () => current, view: () => view, activeWindow: () => activeWindow, nav, multiRun: () => multiRun!,
        requests: () => clientRequests!, tabTerminals,
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name.startsWith("ui:")) {
      await uiScenario(name, {
        newSession, split, newTab: () => newTab(),
        demo: {
          refreshSessions, openSession, focusTab, servers: () => servers, view: () => view,
          setDash: (o) => (dashOpen = o), palette: () => palette,
        },
      }, report);
      await invoke("rex_autotest_report", { report });
      return;
    }
    if (name.startsWith("g-")) {
      await runAutotestG(name, report, {
        newSession, openSession, openCreated, refreshSessions, act, sleep, screenOf,
        current: () => current, view: () => view, activeWindow: () => activeWindow, servers: () => servers,
        setSide: async (t) => ((side = t), await tick()), templates: async () => ((templatesOpen = true), await tick(), templatesDlg!),
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name.startsWith("panel:")) {
      await runPanelAutotest(name, report, {
        servers: () => servers, refreshServers, connectServer, openPanel, panelServer: () => panel?.server ?? null,
        newSession, current: () => current, focusedBlock: () => activeWindow?.focused_block_id, screenOf,
      }).catch((e) => (report.error = `${e}`));
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "remote" || name.startsWith("remote:")) {
      // "remote" expects a throwaway server on http://127.0.0.1:7399 (see README);
      // "remote:<address>" uses that address, e.g. remote:ssh://user@host.
      const address = name === "remote" ? "http://127.0.0.1:7399" : name.slice(7);
      const id = "saved:autotest-remote";
      await rex.addServer("autotest-remote", address);
      await refreshServers();
      tried.add(id);
      await connectServer(id);
      report.remote = servers.find((s) => s.id === id);
      await newSession(id, "rex4windows-autotest");
      await sleep(2500);
      await typeKeys("echo over-remote");
      await typeKeys("uname -s");
      report.remoteScreen = screenOf(activeWindow?.focused_block_id!);
      await rex.call(id, "session.destroy", { session_id: current?.session_id });
      await rex.removeServer(id);
      await invoke("rex_autotest_report", { report });
      return;
    }
    await newSession("local", "rex4windows-autotest");
    if (name === "lk-all") {
      await autotestL(name, report, { block: () => activeWindow?.focused_block_id, sleep }).catch((e) => (report.error = ``));
      await rex.call("local", "session.destroy", { session_id: current?.session_id }).catch(() => {});
      await invoke("rex_autotest_report", { report: JSON.parse(JSON.stringify(report)) });
      return;
    }
    if (name === "wsl") {
      await sleep(1500);
      await newTab(wslShell(distros[0]?.name ?? "Debian"));
      // Wait for the shell prompt to settle: keys typed while a login shell is still
      // starting are typeahead the shell itself may swallow (same in any terminal).
      let last = "", stable = 0;
      for (let i = 0; i < 40 && stable < 4; i++) {
        await sleep(500);
        const now = screenOf(activeWindow?.focused_block_id!).join("\n");
        stable = now && now === last ? stable + 1 : 0;
        last = now;
      }
      await typeKeys("uname -s");
      await sleep(1500);
      report.wslScreen = screenOf(activeWindow?.focused_block_id!);
      await invoke("rex_autotest_report", { report });
      return;
    }
    if (name === "big-history") {
      // A pane with more on its screen and in its history than one terminal.format reply holds
      // (1 MiB) comes back with all of it when it opens again (the server forgets this client).
      await sleep(2500);
      const b = activeWindow?.focused_block_id!;
      const sid = current!.session_id;
      const cmd = `1..15000 | % { "$([char]27)[3$($_ % 7 + 1)mbig-line $_ $('x' * 70)$([char]27)[0m" }; 'big-' + 'done'`;
      await invoke("rex_input", { server: "local", sessionId: sid, blockId: b, items: [{ write: cmd + "\r" }] });
      const has = (s: string) => {
        const buf = (window as any).__rexTerms?.[b]?.buffer.active;
        for (let i = (buf?.length ?? 0) - 1; i >= 0; i--) if (buf.getLine(i)?.translateToString(true).includes(s)) return true;
        return false;
      };
      for (let i = 0; i < 240 && !has("big-done"); i++) await sleep(500);
      report.printed = has("big-done");
      // The server's redraw doesn't fit one reply: what the pane gets has to come in parts.
      report.oneReply = await rex
        .call("local", "com.superlogical.terminal.format", { session_id: sid, block_id: b, args: { format: "vt", extra_cursor: true } })
        .then((r: any) => `fits: ${r.content?.length} chars`, (e) => `${e}`);
      await rex.sever("local", true);
      await sleep(4000);
      for (let i = 0; i < 40 && !has("big-done"); i++) await sleep(500);
      report.afterReopen = screenOf(b);
      // The pane keeps 10000 lines: the last of them, and the screen, are back.
      report.back = { done: has("big-done"), last: has("big-line 15000 x"), earlier: has("big-line 7000 x") };
      report.pass = report.printed === true && Object.values(report.back as object).every(Boolean);
      await rex.call("local", "session.destroy", { session_id: sid }).catch(() => {});
      await invoke("rex_autotest_report", { report });
      return;
    }
    await sleep(1500);
    const first = activeWindow?.focused_block_id!;
    // Type through the real key path: synthetic key events on xterm's textarea.
    const ta = document.querySelector<HTMLTextAreaElement>(".pane.focused textarea")!;
    for (const ch of "echo typed-keys") {
      const code = ch === " " ? "Space" : ch === "-" ? "Minus" : `Key${ch.toUpperCase()}`;
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: ch, code, bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent("keyup", { key: ch, code, bubbles: true }));
    }
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
    await sleep(1500);
    report.typed = screenOf(first);
    if (name === "layout" || name === "all") {
      await split("horizontal");
      await sleep(1500);
      await split("vertical");
      await sleep(1500);
      await newTab();
      await sleep(1500);
      report.windows = view?.windows?.map((w) => ({
        label: w.label,
        blocks: w.layers.flatMap((l) => leaves(l.layout).map((x) => x.rect.map((n) => +n.toFixed(2)))),
      }));
      report.panesShown = placed.length;
      report.tabs = document.querySelectorAll(".tab").length;
    }
    if (name === "reconnect" || name === "all" || name === "fresh") {
      await rex.sever("local", name === "fresh");
      await sleep(4000);
      report.statusAfterSever = servers.find((s) => s.id === "local")?.status;
      const b = activeWindow?.focused_block_id!;
      const ta2 = document.querySelector<HTMLTextAreaElement>(".pane.focused textarea")!;
      for (const ch of "echo after-sever") {
        const code = ch === " " ? "Space" : ch === "-" ? "Minus" : `Key${ch.toUpperCase()}`;
        ta2.dispatchEvent(new KeyboardEvent("keydown", { key: ch, code, bubbles: true }));
      }
      ta2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
      await sleep(1500);
      report.afterSever = screenOf(b);
    }
    const firstTab = view?.windows?.[0];
    if (firstTab) await focusTab(firstTab);
    await sleep(1500);
    report.status = status;
    await invoke("rex_autotest_report", { report });
  }

  onMount(() => {
    // PRs AutoFix was left watching: keep watching.
    if (Object.values(autofix.watches).some((w) => !w.off)) autofix.start();
    // A new tab in a folder that then gets something typed (the PR list's "Check out in a new tab").
    const onNewTab = async (e: Event) => {
      const { server, dir, type } = (e as CustomEvent<{ server: string; dir: string; type: string }>).detail;
      const s = current;
      if (!s || s.server !== server) return;
      const before = blockIds();
      await newTab(shellOptionsAt(dir));
      for (let i = 0; i < 80 && current === s; i++) {
        const added = [...blockIds()].filter((b) => !before.has(b));
        if (added.length) {
          await new Promise((ok) => setTimeout(ok, 1500));
          await rex.call(server, "com.superlogical.terminal.write", { session_id: s.session_id, block_id: added[0], args: { data: type } }).catch(() => {});
          return;
        }
        await new Promise((ok) => setTimeout(ok, 100));
      }
    };
    window.addEventListener("rex-new-tab", onNewTab);
    // What every session looks like, for restoring its tabs after a restart.
    const snapTimer = setInterval(() => {
      if (!inAutotest) for (const s of servers) if (s.status === "connected") restore.snapshot(s.id).catch(() => {});
    }, 60_000);
    // Tabs closed since (by anything): out of the snapshot within seconds.
    const pruneTimer = setInterval(() => {
      if (!inAutotest) for (const s of servers) if (s.status === "connected") restore.prune(s.id).catch(() => {});
    }, 10_000);
    // Agents that say they work while their screen stands still.
    const stuckTimer = setInterval(() => {
      if (!inAutotest) stuck.tick().catch(() => {});
    }, 60_000);
    // Rex server updates: the newest release is read at most once a day.
    const updTimer = setInterval(() => {
      if (!inAutotest && !bootOnly) rexUpdates.check(servers, { onshow: (id) => openPanel(id) }).catch(() => {});
    }, 6 * 3600_000);
    // Agent forwards that ended (ssh dropped) come back.
    const agentTimer = setInterval(() => {
      for (const s of servers) if (s.status === "connected") agent.revive(s, (sessions[s.id] ?? []).map((x) => x.session_id), clientIds[s.id]);
    }, 120_000);
    const un = [
      listen<{ server: string; event: any }>("rex-event", (e) => onEvent(e.payload.server, e.payload.event)),
      listen<any>("rex-server-status", (e) => onServerStatus(e.payload)),
      listen<{ server: string; session_id: string; block_id: string | null }>("rex-tray-open", async (e) => {
        await showPane(e.payload.server, e.payload.session_id, e.payload.block_id);
      }),
      listen("rex-servers-changed", async () => {
        await refreshServers();
        await connectNew();
      }),
    ];
    let offOpen = () => {};
    const offKeys: Record<string, () => void> = {};
    // Rebindable in Settings; re-registered when it changes.
    $effect.root(() => {
      $effect(() => {
        const k = settings["projects.openKey"] || "Ctrl+Shift+O";
        offOpen();
        offOpen = shortcut(k, () => showOpenProject());
      });
      for (const [name, run] of [
        ["keys.inbox", openNeedsYou],
        ["keys.searchAll", () => (searchAllOpen = true)],
        ["keys.jump", () => (jumpOpen = !jumpOpen)],
        ["keys.nextTab", () => tabBy({ step: 1 })],
        ["keys.prevTab", () => tabBy({ step: -1 })],
        ["keys.newTab", () => openNewTabMenu()],
        ["keys.closeTab", () => activeWindow && closeTab(activeWindow)],
        ["keys.duplicateTab", () => activeWindow && duplicateTab(activeWindow)],
        ["keys.renameTab", () => activeWindow && (renaming = activeWindow.window_id)],
        ["keys.moveTabLeft", () => activeWindow && moveTab(activeWindow, -1)],
        ["keys.moveTabRight", () => activeWindow && moveTab(activeWindow, 1)],
        ["keys.park", () => activeWindow?.focused_block_id && terminalBlocks.has(activeWindow.focused_block_id) && parkPane(activeWindow.focused_block_id)],
      ] as const)
        $effect(() => {
          const k = settings[name] || defaults[name];
          offKeys[name]?.();
          // Ctrl+Tab stays with the recent-places switcher when that is chosen.
          const mru = settings["tabs.ctrlTab"] === "recent" && /^ctrl\+(shift\+)?tab$/i.test(k);
          offKeys[name] = mru ? () => {} : shortcut(k, run);
        });
      // Also Ctrl+PageDown / Ctrl+PageUp, and Ctrl+1..8 for a tab by number, Ctrl+9 the last.
      // The middle button: no autoscroll or paste anywhere (a tab handles it to close).
      const mid = (e: MouseEvent) => e.button === 1 && e.preventDefault();
      window.addEventListener("mousedown", mid, true);
      window.addEventListener("auxclick", mid);
      shortcut("Ctrl+PageDown", () => tabBy({ step: 1 }));
      shortcut("Ctrl+PageUp", () => tabBy({ step: -1 }));
      for (let d = 1; d <= 9; d++) shortcut(`Ctrl+${d}`, () => tabBy({ index: d === 9 ? -1 : d - 1 }));
    });
    // Back to the window (Alt+Tab, the taskbar): typing goes where it went before.
    const offFocus = watchWindowFocus();
    (async () => {
      const atName = await invoke<string | null>("rex_autotest");
      // x-boot: a start as the user's (saved state, restore), only reported on.
      inAutotest = !!atName && atName !== "x-boot";
      bootOnly = atName === "x-boot";
      if (atName === "x-boot")
        void (async () => {
          await new Promise((r) => setTimeout(r, 30000));
          const rows = document.querySelectorAll("[data-session-row]").length;
          const side = document.querySelectorAll(".sl").length;
          // Which agent is known to run in each session, opened or not (its tabs' icons); then which panes a message to Claude Code reaches.
          const all = servers.flatMap((s) => (sessions[s.id] ?? []).map((x) => ({ server: s.id, label: s.label, session_id: x.session_id, name: x.label })));
          const kinds = Object.fromEntries(all.map((x) => [
            x.name,
            [...new Set([...Object.keys(procs.info), ...Object.keys(progs.apps)])]
              .filter((k) => k.startsWith(`${x.server}|${x.session_id}|`))
              .map((k) => blockKind(x.server, x.session_id, k.split("|")[2]))
              .find(isAgent)?.brand ?? "terminal",
          ]));
          const { announce } = await import("$lib/announce.svelte");
          const found = await announce.gather(all.map((x) => ({ server: x.server, label: x.label, sessions: [{ session_id: x.session_id, label: x.name }] })), true);
          const claudes = found.map((t) => `${t.sessionLabel}:${t.state}`).sort();
          const dirs = Object.fromEntries(found.map((t) => [t.sessionLabel, !!prs.dirOf(t.server, t.session, t.block)]));
          await invoke("rex_autotest_report", { report: { name: "x-boot", rows, side, kinds, claudes, dirs, servers: servers.map((s) => `${s.id}:${s.status}`), sessions: Object.fromEntries(Object.entries(sessions).map(([k, v]) => [k, (v ?? []).length])), current: current?.session_id ?? null, errors: bootErrors.slice(0, 20) } });
        })();
      // The right panel stays as it was left (open on files at first); self-tests start without it.
      if (!inAutotest) {
        await settingsReady();
        // PRs became the panel's first page: show it once in place of what was open.
        if (!settings["layout.panelPrsFirst"] && settings["layout.panel"]) {
          setSetting("layout.panelPrsFirst", true);
          setSetting("layout.panel", "prs");
        }
        side = settings["layout.panel"] || null;
        panelRemembered = true;
      }
      resources.start(() => servers, inAutotest);
      claude.start(() => servers, inAutotest);
      codex.start();
      await refreshServers();
      await connectNew();
      await restoreLast();
      if (!inAutotest && !bootOnly) for (const s of servers) if (s.status === "connected") restore.check(s.id).catch(() => {});
      await autotest();
    })();
    return () => {
      clearInterval(agentTimer);
      clearInterval(updTimer);
      clearInterval(stuckTimer);
      clearInterval(pruneTimer);
      clearInterval(snapTimer);
      window.removeEventListener("rex-new-tab", onNewTab);
      offOpen();
      offFocus();
      Object.values(offKeys).forEach((f) => f());
      un.forEach((p) => p.then((f) => f()));
    };
  });
</script>

<svelte:window onkeydowncapture={onKey} />
<MruSwitcher
  server={() => current?.server ?? null}
  origin={() =>
    current && activeWindow
      ? { session_id: current.session_id, window_id: activeWindow.window_id, block_id: activeWindow.focused_block_id }
      : null}
  {sessionLabel}
  onjump={(server, p) => jumpTo(server, p)}
/>
{#if drag.item}
  <div class="drag-ghost" style="left:{drag.x + 12}px;top:{drag.y + 8}px">
    {drag.item.kind === "block" ? "Pane" : "Tab"}: {drag.item.label}
  </div>
{/if}

{#snippet sessionRow(srv: ServerInfo, s: Session)}
  {@const wt = worktreeOf(srv.id, s.session_id)?.wt}
  <li data-drop="session" data-id={s.session_id} data-server={srv.id}>
    {#if renaming === `${srv.id}|${s.session_id}`}
      <EditableLabel
        value={s.label}
        editing={true}
        ondone={() => (renaming = null)}
        onsave={(label) => renameSession(srv.id, s.session_id, label)}
      />
    {:else}
      <button
        class="sess"
        class:active={current?.server === srv.id && current?.session_id === s.session_id}
        onclick={() => openSession(srv.id, s)}
        ondblclick={() => (renaming = `${srv.id}|${s.session_id}`)}
        oncontextmenu={(e) => (e.preventDefault(), (sessMenu = `${srv.id}|${s.session_id}`))}
        title="{s.session_id} · double-click to rename · right-click for more"
        ><Icon name="terminal" size={14} /><span class="sl">{s.label || s.session_id.slice(0, 8)}</span>{#if wt}<span class="wtb" data-session-branch={wt.branch} title="Worktree .claude/worktrees/{wt.name}, branch {wt.branch}"><Icon name="branch" size={10} />{wt.branch}</span>{/if}{#if stuck.anyIn(srv.id, s.session_id)}<span class="stuck" data-stuck title="An agent here says it is working, but its screen hasn't changed for a while: maybe stuck">stuck?</span>{/if}<ProgDot state={progs.ofSession(srv.id, s.session_id)} /></button
      >
      <Menu
        items={[
          { label: "Open", icon: "terminal", run: () => openSession(srv.id, s) },
          { label: "Rename", icon: "edit", run: () => (renaming = `${srv.id}|${s.session_id}`) },
          "sep",
          { label: "End session…", icon: "power", danger: true, run: () => endSession({ server: srv.id, session_id: s.session_id }) },
        ]}
        open={sessMenu === `${srv.id}|${s.session_id}`}
        onclose={() => (sessMenu = null)}
        align="left"
        label="Session"
      />
    {/if}
  </li>
{/snippet}

<div class="app">
  <aside style="width:{settings['layout.sidebarWidth']}px">
    <div class="brand" data-tauri-drag-region><img class="logo" src="/logo.svg" alt="" draggable="false" />Rex</div>
    {#if projects.list.length || sidebarView === "projects"}
      <div class="view-toggle">
        <Segmented
          label="Sidebar"
          value={sidebarView}
          options={[
            { value: "projects", label: "Projects", icon: "folder" },
            { value: "servers", label: "Servers", icon: "servers" },
          ]}
          onchange={(v) => setSetting("sidebar.view", v)}
        />
      </div>
    {/if}
    {#if sidebarView === "projects"}
      <ProjectsSidebar
        {servers}
        {sessions}
        {current}
        {sessionRow}
        onopen={openProjectHost}
        onopenproject={() => showOpenProject()}
        onanotherhost={(p) => showOpenProject(p)}
        onreveal={revealHost}
        currentView={view}
        onnewsession={(p, h, mode, program) => newProjectSession(p, h, mode, program)}
        pending={pendingNew}
        onnewtab={async (srv, s) => {
          if (current?.server !== srv || current.session_id !== s.session_id) await openSession(srv, s);
          for (let i = 0; i < 40 && view?.session_id !== s.session_id; i++) await new Promise((ok) => setTimeout(ok, 50));
          return openNewTabMenu();
        }}
        onclosetab={async (srv, s, wid) => {
          if (current?.server === srv && current.session_id === s.session_id) {
            const w = view?.windows?.find((x) => x.window_id === wid);
            if (w) return closeTab(w);
          }
          const v = await rex.call<View>(srv, "session.view", { session_id: s.session_id }).catch(() => null);
          if (settings["session.endWithLastTab"] && (v?.windows ?? []).length === 1) return endSession({ server: srv, session_id: s.session_id }, false);
          return rex.call(srv, "session.close_window", { session_id: s.session_id, window_id: wid, undoable: true }).catch(() => {});
        }}
        ontab={async (srv, s, wid) => {
          if (current?.server !== srv || current.session_id !== s.session_id) await openSession(srv, s);
          await rex.call(srv, "session.focus_window", { session_id: s.session_id, window_id: wid }).catch(() => {});
        }}
      />
    {:else}
    {#each servers as srv (srv.id)}
      <section data-drop-server={srv.id}>
        <header>
          <span class="kind" data-os={serverKind(srv).brand ?? serverKind(srv).glyph}><KindIcon kind={serverKind(srv)} /><StatusDot status={srv.status} title={srv.error ?? srv.status} /></span>
          <strong title={versions[srv.id] ? `${srv.label} · rex ${versions[srv.id]}` : srv.label}>{srv.label}</strong>
          <span class="grow"></span>
          <IconButton class="reveal" icon="more" size="sm" label="Server: status, forwards, files, hosts, pairing" onclick={() => openPanel(srv.id)} />
          {#if srv.status === "connected"}
            <IconButton class="reveal" icon="history" size="sm" label="Program Resume: what restarts after a server restart" onclick={() => (resumeFor = srv)} />
          {/if}
          {#if srv.id !== "local"}
            <IconButton class="reveal" icon="dismiss" size="sm" label="Remove from list" onclick={() => removeServer(srv)} />
          {/if}
          {#if srv.status === "disconnected"}
            <IconButton icon="plug" size="sm" label={srv.error ? `Connect (${srv.error})` : "Connect"} onclick={() => connectServer(srv.id)} />
          {:else}
            <IconButton icon="add" size="sm" label="New session" onclick={() => newSession(srv.id)} />
          {/if}
        </header>
        {#if srv.kind !== "local"}<div class="dim addr">{srv.kind} · {srv.address}</div>{/if}
        {#if usageCapable(srv, inAutotest)}<ServerMeter server={srv} ondashboard={() => (dashOpen = true)} onjump={(sid, b) => goToBlock(srv.id, sid, b)} />{/if}
        {#if srv.status === "reconnecting"}<div class="dim warn">Reconnecting…</div>{/if}
        {#if srv.status === "disconnected" && srv.error}<div class="dim err" title={srv.error}>{srv.error}</div>{/if}
        <ul>
          {#each sessions[srv.id] ?? [] as s (s.session_id)}
            {@render sessionRow(srv, s)}
          {:else}
            {#if srv.status === "connected"}<li class="dim">No sessions</li>{/if}
          {/each}
        </ul>
      </section>
    {/each}
    {/if}
    <span class="grow"></span>
    {#if adding}
      <form class="add" onsubmit={addServer}>
        <input placeholder="Name (optional)" bind:value={newLabel} />
        <input placeholder="ssh://user@host, https://host, http://host:port" bind:value={newAddress} required />
        <div class="actions">
          <Button type="submit" variant="accent" size="sm">Add</Button>
          <Button size="sm" onclick={() => (adding = false)}>Cancel</Button>
        </div>
      </form>
    {/if}
    <!-- One box for the agents' quotas: each Claude account, and Codex's plan with the first. -->
    {#each claude.live.length ? claude.live : [null] as acc, i (acc ? (acc.account?.uuid ?? acc.hosts.map((h) => h.server).join(",")) : "codex")}
      <AccountMeter {acc} codex={i === 0} label={(id) => (id === "shell:test" ? "devbox" : (placeName(id) ?? serverLabel(id)))} ondashboard={() => (dashOpen = true)} />
    {/each}
    <div class="bottom">
      {#if !adding}<Button variant="subtle" icon="add" onclick={() => (adding = true)}>Add server</Button>{/if}
      <span class="grow"></span>
      <IconButton icon="folder" label="Open project… ({settings['projects.openKey'] || 'Ctrl+Shift+O'})" onclick={() => showOpenProject()} />
      <span class="agents-btn">
        <IconButton icon="agents" label="Agents: what every program is doing" onclick={() => (dashOpen = true)} />
        {#if progs.entries().some((e) => e.status.state === "waiting" || e.status.state === "failed")}<ProgDot
            state={progs.entries().some((e) => e.status.state === "waiting") ? "waiting" : "failed"}
          />{/if}
      </span>
      <IconButton icon="settings" label="Settings (Ctrl+,)" onclick={openSettings} />
    </div>
  </aside>
  <!-- Outside the sidebar, which scrolls. -->
  <div class="split-host">
    <Splitter side="right" label="Sidebar width" width={settings["layout.sidebarWidth"]} min={180} max={520} initial={defaults["layout.sidebarWidth"]} onwidth={(w, save) => (save ? setSetting("layout.sidebarWidth", w) : (settings["layout.sidebarWidth"] = w))} />
  </div>

  <main>
    <!-- The title bar: tabs, then a drag area, the tools and the window buttons. -->
    <nav class="tabs" data-tauri-drag-region>
      {#if current && view}
        {#snippet tabEl(w: Win)}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="tab"
            class:active={w.window_id === activeWindow?.window_id}
            class:root={blocksOf(w).some(isRoot)}
            data-drop="window"
            data-id={w.window_id}
            onpointerdown={(e) => {
              // The middle button closes the tab (onauxclick); it never starts a drag.
              if (e.button === 1) return e.preventDefault();
              if (renaming !== w.window_id) startDrag(e, { kind: "window", id: w.window_id, label: tabTitle(w) }, onDrop);
            }}
            onauxclick={(e) => e.button === 1 && (e.preventDefault(), closeTab(w))}
            oncontextmenu={(e) => (e.preventDefault(), (tabCtx = w.window_id))}
            data-middle-closes
          >
            {#if renaming === w.window_id}
              <EditableLabel
                value={w.label || ""}
                editing={true}
                ondone={() => (renaming = null)}
                onsave={(label) => act("session.set_window_label", { window_id: w.window_id, label })}
              />
            {:else}
              <button
                class="tab-label"
                onclick={() => focusTab(w)}
                ondblclick={() => (renaming = w.window_id)}
                title="{blocksOf(w).some(isRoot) ? 'Running as root · ' : ''}Double-click to rename · drag to reorder, or onto a session to move it there"
                ><KindIcon kind={windowKind(current!.server, current!.session_id, w)} size={14} /><span class="sl">{tabTitle(w)}</span></button
              >
            {/if}
            <IconButton class="tab-x" icon="dismiss" size="sm" label="Close tab" onclick={() => closeTab(w)} />
            {#if tabCtx === w.window_id}
              {@const ws = view?.windows ?? []}
              {@const at = ws.findIndex((x) => x.window_id === w.window_id)}
              <Menu
                label="Tab"
                align="left"
                open={true}
                onclose={() => (tabCtx = null)}
                items={[
                  ...(() => {
                    const n = prs.ofPanes(current!.server, current!.session_id, tabBlocksOf(w)).length;
                    const b = w.focused_block_id ?? blocksOf(w)[0];
                    return n
                      ? [{ label: `Pull requests (${n})`, icon: "diff" as const, run: () => (focusTab(w), (side = "prs")) }, "sep" as const]
                      : b
                        ? [{ label: prs.explain(current!.server, current!.session_id, b), icon: "info" as const, disabled: true, run: () => {} }, "sep" as const]
                        : [];
                  })(),
                  { label: "Rename", icon: "edit", keys: settings["keys.renameTab"], run: () => (renaming = w.window_id) },
                  tabOrigin.isAgent(current!.server, w)
                    ? { label: "Not an agent's tab", icon: "people", run: () => tabOrigin.mark(current!.server, w.window_id, "mine") }
                    : { label: "Group with agent tabs", icon: "agents", run: () => tabOrigin.mark(current!.server, w.window_id, "agent") },
                  ...(isDefaultWindowLabel(w) ? [] : [{ label: "Automatic name", icon: "history" as const, run: () => act("session.set_window_label", { window_id: w.window_id, label: "" }) }]),
                  { label: "Duplicate", icon: "copy", keys: settings["keys.duplicateTab"], run: () => duplicateTab(w) },
                  { label: blocksOf(w).length > 1 ? "Park tab in drawer (all its panes)" : "Park tab in drawer", icon: "drawer", keys: blocksOf(w).length > 1 ? undefined : settings["keys.park"], run: () => parkTab(w) },
                  "sep",
                  { label: "Move left", icon: "arrow-left", keys: settings["keys.moveTabLeft"], disabled: at <= 0, run: () => moveTab(w, -1) },
                  { label: "Move right", icon: "arrow-right", keys: settings["keys.moveTabRight"], disabled: at >= ws.length - 1, run: () => moveTab(w, 1) },
                  ...moveToSessionItems(sessions[current!.server], current!.session_id, (to) => move((m) => m.windowToSession(w.window_id, to))),
                  "sep",
                  { label: "Close", icon: "dismiss", keys: settings["keys.closeTab"], run: () => closeTab(w) },
                  { label: "Close others", icon: "dismiss", disabled: ws.length < 2, run: () => closeOthers(w) },
                  { label: "Close to the right", icon: "dismiss", disabled: at >= ws.length - 1, run: () => closeOthers(w, true) },
                  "sep",
                  { label: "Key bar", icon: "keyboard", checked: settings["keybar.show"], run: () => setSetting("keybar.show", !settings["keybar.show"]) },
                ]}
              />
            {/if}
          </div>
        {/snippet}
        {@const agentWs = (view.windows ?? []).filter((w) => tabOrigin.grouped(current!.server, w))}
        {@const stripKey = `${current.server}|${current.session_id}`}
        {#each view.windows ?? [] as w (w.window_id)}
          {#if !agentWs.includes(w)}{@render tabEl(w)}{/if}
        {/each}
        {#if agentWs.length}
          {@const open = agentStripOpen[stripKey] ?? false}
          <button
            class="agent-chip"
            class:open
            class:holds={!open && agentWs.some((w) => w.window_id === activeWindow?.window_id)}
            data-agent-chip
            aria-expanded={open}
            title={open ? "Hide the tabs agents opened" : `${agentWs.length} tab${agentWs.length > 1 ? "s" : ""} an agent opened: click to show`}
            onclick={() => (agentStripOpen[stripKey] = !open)}
            ><Icon name="agents" size={14} /><span>{agentWs.length}</span><ProgDot state={progs.of(current.server, current.session_id, agentWs.flatMap((w) => blocksOf(w)))} /><Icon name="chevron-right" size={10} /></button
          >
          {#each agentWs as w (w.window_id)}
            {#if open || w.window_id === activeWindow?.window_id}{@render tabEl(w)}{/if}
          {/each}
        {/if}
        <div class="menu-wrap">
          <IconButton icon="add" label="New tab" onclick={() => openNewTabMenu()} />
          {#if tabPending}<span class="tabpend" data-tab-pending><span class="spin"></span>{tabPending}</span>{/if}
          <NewMenu
            open={newTabOpen}
            onclose={() => (newTabOpen = false)}
            label="New tab"
            places={tabPlaces}
            last={settings["tabs.newKind"]}
            align="left"
            onpick={(where, prog) => void pickNewTab(`${where}:${prog}`)}
          />
          {#if current.server === "local" && distros.length}
            <IconButton icon="chevron-down" size="sm" label="New tab with…" active={tabMenu} onclick={() => (tabMenu = !tabMenu)} />
            <Menu
              items={[
                { label: "PowerShell (default shell)", icon: "terminal", run: () => newTab() },
                ...distros.map((d) => ({ label: `WSL: ${d.name}`, icon: "linux" as const, run: () => newTab(wslShell(d.name)) })),
              ]}
              open={tabMenu}
              onclose={() => (tabMenu = false)}
              align="left"
              label="New tab with"
            />
          {/if}
        </div>
      {/if}
      <span class="grow" data-tauri-drag-region></span>
      {#if current && view}
        <div class="tools">
          <NavTools {nav} />
          <ClientsButton bind:this={clientsBtn} server={current.server} session={current.session_id} me={clientIds[current.server] ?? ""} {owners} />
          <IconButton icon="split-right" label="Split right" onclick={() => split("horizontal")} />
          <IconButton icon="split-down" label="Split down" onclick={() => split("vertical")} />
          <IconButton icon="sidebar" label="Files, parked panes, ports" active={!!side} onclick={() => (side = side ? null : "files")} />
          <div class="more-wrap">
            <IconButton icon="more" label="More" active={moreOpen} onclick={() => (moreOpen = !moreOpen)} />
            <Menu items={moreItems()} open={moreOpen} onclose={() => (moreOpen = false)} label="More" />
          </div>
        </div>
      {/if}
      <!-- Room for the window's buttons, drawn above everything (dialogs too) at the top right. -->
      <div class="caption-space" aria-hidden="true"></div>
    </nav>
    <div class="work">
      {#if current && view}
        <div class="pcol">
        {#if prs.view && prs.view.server === current.server && prs.view.session === current.session_id}
          {#key prs.view.url}
            <PrView target={prs.view} {blockLabel} onclose={() => (prs.view = null)} />
          {/key}
        {/if}
        <div class="panes" class:multi={placed.length > 1}>
          <!-- One title bar for the whole tab, for its focused pane (hidden with a single pane: the tab says it). -->
          {#if placed.length}
            {@const shown = placed.filter((x) => !x.hidden)}
            {@const fb = shown.find((x) => x.block_id === activeWindow?.focused_block_id)?.block_id ?? shown[0]?.block_id ?? placed[0].block_id}
            {#key fb}
              <PaneHeader
                block={fb}
                kind={blockKind(current.server, current.session_id, fb)}
                label={blockLabel(fb)}
                st={progs.get(current.server, current.session_id, fb)}
                root={isRoot(fb)}
                panes={allPanes.filter((x) => x.id !== fb)}
                windows={otherWindows}
                sessions={otherSessions}
                map={shown.map((x) => ({
                  id: x.block_id,
                  label: blockLabel(x.block_id),
                  rect: x.rect,
                  st: progs.get(current!.server, current!.session_id, x.block_id),
                  kind: blockKind(current!.server, current!.session_id, x.block_id),
                  focused: x.block_id === fb,
                }))}
                onfocuspane={focusPane}
                onrename={(label) => act("session.set_block_label", { block_id: fb, label })}
                onswap={(b) => move((m) => m.swap(fb, b))}
                ontowindow={(w) => move((m) => (w ? m.toWindow(fb, w) : m.toNewWindow(fb)))}
                ontosession={(sid) => move((m) => m.blockToSession(fb, sid))}
                onclose={() => act("block.close", { block_id: fb, undoable: true })}
                onpark={() => parkPane(fb)}
                prInfo={{ text: prs.ofPane(current!.server, current!.session_id, fb).length ? `Pull requests: ${prs.explain(current!.server, current!.session_id, fb)}` : prs.explain(current!.server, current!.session_id, fb) }}
                onshowprs={() => (side = "prs")}
                keybar={settings["keybar.show"]}
                ontogglekeybar={() => setSetting("keybar.show", !settings["keybar.show"])}
                ondragstart={(e) => startDrag(e, { kind: "block", id: fb, label: blockLabel(fb) }, onDrop)}
              >
                {#snippet badge()}<PaneUsage server={current!.server} session={current!.session_id} block={fb} />{/snippet}
              </PaneHeader>
            {/key}
          {/if}
          <div class="pane-area">
            {#key `${current.server}/${current.session_id}/${epoch}`}
              {#each placedAll as p (p.block_id)}
                <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
                <div
                  class="pane"
                  class:inactive={!p.active}
                  aria-hidden={!p.active}
                  data-block={p.block_id}
                  class:focused={p.block_id === activeWindow?.focused_block_id}
                  class:root={isRoot(p.block_id)}
                  style="left:{p.rect[0] * 100}%;top:{p.rect[1] * 100}%;width:{p.rect[2] * 100}%;height:{p.rect[3] *
                    100}%;z-index:{p.z};display:{p.hidden ? 'none' : 'block'}"
                  onmousedown={() => focusPane(p.block_id)}
                  data-drop="block"
                  data-id={p.block_id}
                >
                  <div class="pane-body">
                  {#if terminalBlocks.has(p.block_id)}
                    <TerminalPane
                      bind:this={panes[p.block_id]}
                      server={current.server}
                      sessionId={current.session_id}
                      blockId={p.block_id}
                      clientId={clientIds[current.server] ?? ""}
                      focused={p.block_id === activeWindow?.focused_block_id}
                      blockOwner={owners[p.block_id] ?? null}
                      visible={p.active && !p.hidden}
                      onsplit={(d) => (focusPane(p.block_id), split(d))}
                      onclosepane={() => act("block.close", { block_id: p.block_id, undoable: true })}
                      onpark={() => parkPane(p.block_id)}
                      onfocus={() => focusPane(p.block_id)}
                    />
                  {:else}
                    <EmptyState icon="window" title="This block isn't a terminal" />
                  {/if}
                  {#if owners[p.block_id] && clientIds[current.server] && owners[p.block_id] !== clientIds[current.server] && terminalBlocks.has(p.block_id)}
                    <OwnerBadge
                      server={current.server}
                      session={current.session_id}
                      block={p.block_id}
                      owner={owners[p.block_id]}
                      ontakeover={() => panes[p.block_id]?.takeOver()}
                    />
                  {/if}
                  </div>
                </div>
              {/each}
            {/key}
          </div>
          {#if !(view.windows ?? []).length}
            <EmptyState icon="window" title="This session has no tabs" text="It stays on the server until you end it.">
              <div class="empty-actions">
                <Button variant="accent" icon="add" onclick={() => newTab()}>New tab</Button>
                <Button icon="power" onclick={() => endSession()}>End session</Button>
              </div>
            </EmptyState>
          {:else if !placed.length}<EmptyState icon="window" title="This window has no blocks" />{/if}
          <ThemeSync server={current.server} session={current.session_id} blocks={placed.map((p) => p.block_id).filter((b) => terminalBlocks.has(b))} />
        </div>
        {#if settings["keybar.show"]}
          <KeyBar
            server={current.server}
            session={current.session_id}
            block={activeWindow?.focused_block_id && terminalBlocks.has(activeWindow.focused_block_id) ? activeWindow.focused_block_id : null}
            onclose={() => setSetting("keybar.show", false)}
          />
        {/if}
        </div>
      {:else}
        <div class="stage">
          {#if current}
            <EmptyState busy title="Attaching…" />
          {:else}
            <EmptyState
              icon="terminal"
              title="Click ＋ to start a session"
              text="Or pick a session on the left. Sessions keep running on the server when you close the window."
              hints={[
                { keys: "Ctrl+,", label: "Settings" },
                { keys: "Ctrl+Shift+C", label: "Copy selection" },
                { keys: "Ctrl+V", label: "Paste" },
              ]}
            >
              {#if servers.find((x) => x.id === "local")?.status === "connected"}
                <Button variant="accent" icon="add" onclick={() => newSession("local")}>New session on This PC</Button>
              {/if}
            </EmptyState>
          {/if}
        </div>
      {/if}
    <!-- The side panels sit beside the panes, under the title bar: the window's buttons stay in its top-right corner. -->
    {#if side && current && view && servers.find((s) => s.id === current!.server)}
      <SidePanel
        server={servers.find((s) => s.id === current!.server)!}
        session={current.session_id}
        win={activeWindow?.window_id}
        block={activeWindow?.focused_block_id && terminalBlocks.has(activeWindow.focused_block_id) ? activeWindow.focused_block_id : null}
        revision={view.revision}
        bind:tab={side}
        {blockLabel}
        tabBlocks={tabBlocksOf(activeWindow)}
        onclose={() => (side = null)}
      />
    {/if}
    {#if panel && servers.find((s) => s.id === panel!.server)}
      <ServerPanel
        server={servers.find((s) => s.id === panel!.server)!}
        {servers}
        bind:tab={panel.tab}
        files={panel.files}
        onclose={() => (panel = null)}
      />
    {/if}
    </div>
  </main>
  <FileDrop {servers} {current} onserverdrop={(s, files) => openPanel(s, "files", files)} />
</div>
<div class="caption-fixed"><WindowControls /></div>
<CommandPalette
  bind:this={palette}
  server={current?.server ?? servers.find((s) => s.status === "connected")?.id ?? null}
  sessionId={current?.session_id ?? null}
  blockId={activeWindow?.focused_block_id ?? null}
  actions={clientActions}
  onstatus={(m) => (status = m)}
  otherServers={crossServers(servers, current?.server ?? servers.find((s) => s.status === "connected")?.id ?? "")}
/>
<AgentDashboard
  bind:open={dashOpen}
  bind:filter={dashFilter}
  {serverLabel}
  {sessionLabel}
  blockLabel={(server, sid, block) =>
    current?.server === server && current.session_id === sid
      ? blockLabel(block)
      : (procs.title(server, sid, block) ?? progs.labels[`${server}|${sid}|${block}`] ?? block.slice(-6))}
  onjump={goToBlock}
/>
<SearchAll
  bind:open={searchAllOpen}
  servers={servers.filter((s) => s.status === "connected").map((s) => s.id)}
  {serverLabel}
  {sessionLabel}
  blockLabel={anyBlockLabel}
  onjump={findInPane}
/>
<ShortcutHints items={async () => { await palette?.load(); return palette?.getItems() ?? []; }} />
<JumpTo
  bind:open={jumpOpen}
  servers={servers.filter((s) => s.status === "connected").map((s) => s.id)}
  {serverLabel}
  {sessionLabel}
  blockLabel={anyBlockLabel}
  onsession={(server, sid) => jumpTo(server, { session_id: sid })}
  onwindow={async (server, sid, wid) => (await jumpTo(server, { session_id: sid }), await rex.call(server, "session.focus_window", { session_id: sid, window_id: wid }).catch(() => {}))}
  onblock={goToBlock}
/>
<TemplatesDialog
  bind:this={templatesDlg}
  bind:open={templatesOpen}
  {servers}
  {current}
  currentLabel={current ? sessionLabel(current.server, current.session_id) : ""}
  onopened={openCreated}
/>
<OpenProject
  bind:this={openProjectDlg}
  bind:open={openProjectOpen}
  {servers}
  defaultServer={current?.server ?? "local"}
  onopen={openProject}
/>
<WorktreeDialog bind:this={wtDlg} bind:open={wtOpen} onmade={worktreeMade} onmain={() => wtFor && openProject(wtFor.h.server, wtFor.h.path, wtFor.p, true, undefined, agentOf(wtFor.program))} />
<Dialog bind:open={wtGoneOpen} title="Remove the worktree too?" width={460} onclose={() => (wtGone = null)}>
  <p class="wtq" data-wt-gone={wtGone?.wt.name ?? ""}>
    Worktree <b>{wtGone?.wt.name}</b> (branch <b>{wtGone?.wt.branch}</b>) has no uncommitted changes and no commits that aren't merged, so nothing is lost. Remove the folder and the branch? (Ctrl+Shift+T can't bring the folder back.)
  </p>
  {#snippet footer()}
    <Button data-wt-keep onclick={() => ((wtGoneOpen = false), wtGone && forgetWorktree(wtGone.host, wtGone.session), (wtGone = null))}>Keep it</Button>
    <Button variant="accent" data-wt-remove onclick={removeWorktree}>Remove</Button>
  {/snippet}
</Dialog>
<ClientRequests bind:this={clientRequests} servers={() => servers} />
<OpenRequests bind:this={openRequests} servers={() => servers} />
<MultiRun bind:this={multiRun} {servers} />
<BroadcastMessage bind:this={bmsg} places={bmPlaces} here={() => (current ? { server: current.server, session: current.session_id } : null)} />
{#if resumeFor}
  <ResumePanel bind:this={resumePanel} server={resumeFor} onclose={() => (resumeFor = null)} />
{/if}

<style>
  /* Colors, type, spacing and motion come from $lib/ui/tokens.css. */
  .app {
    display: flex;
    height: 100vh;
    background: var(--bg-app);
  }
  .grow {
    flex: 1;
  }

  /* ---------- sidebar */
  .split-host {
    position: relative;
    width: 0;
    flex: none;
  }
  aside {
    width: var(--sidebar-w);
    flex: none;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: 0 var(--sp-3) var(--sp-3) var(--sp-4);
    box-sizing: border-box;
    overflow: auto;
  }
  section {
    padding-bottom: var(--sp-3);
  }
  section header {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    height: 32px;
    padding: 0 var(--sp-1) 0 var(--sp-4);
    color: var(--text-1);
  }
  section header strong {
    font-weight: var(--fw-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kind {
    position: relative;
    flex: none;
    color: var(--text-2);
  }
  .kind :global(.dot) {
    position: absolute;
    right: -3px;
    bottom: -3px;
    box-shadow: 0 0 0 2px var(--bg-solid);
  }
  section header :global(.reveal) {
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-std);
  }
  section header:hover :global(.reveal),
  section header :global(.reveal:focus-visible) {
    opacity: 1;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  li button {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    width: 100%;
    height: 32px;
    padding: 0 var(--sp-4) 0 30px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    cursor: default;
    transition: background var(--dur-fast) var(--ease-std);
  }
  li button span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  li button :global(svg) {
    color: var(--text-3);
  }
  li button:hover {
    background: var(--fill-subtle-hover);
  }
  li button:active {
    background: var(--fill-subtle-pressed);
  }
  li button.active {
    background: var(--fill-selected);
  }
  li button.active :global(svg) {
    color: var(--accent);
  }
  /* Fluent selection pill */
  li button.active::before {
    content: "";
    position: absolute;
    left: 0;
    top: 50%;
    width: 3px;
    height: 16px;
    margin-top: -8px;
    border-radius: 2px;
    background: var(--accent);
    animation: pill-in var(--dur-normal) var(--ease-out);
  }
  @keyframes pill-in {
    from {
      transform: scaleY(0);
    }
  }
  li.dim {
    padding: var(--sp-2) 0 var(--sp-2) 30px;
  }
  .dim {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .addr {
    margin: -6px 0 var(--sp-2) 32px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .warn,
  .err {
    margin: 0 var(--sp-4) var(--sp-3) 32px;
    padding: var(--sp-2) var(--sp-4);
    border-radius: var(--r-sm);
    line-height: 16px;
    word-break: break-word;
    user-select: text;
  }
  .warn {
    color: var(--text-1);
    background: var(--warn-bg);
  }
  .err {
    color: var(--text-1);
    background: var(--err-bg);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  .view-toggle {
    display: flex;
    padding: 0 0 var(--sp-2) var(--sp-2);
  }
  .view-toggle :global(.seg) {
    flex: 1;
  }
  .view-toggle :global(.seg button) {
    flex: 1;
    justify-content: center;
  }
  .bottom {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding-top: var(--sp-3);
  }
  .add {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-5);
    border-radius: var(--r-lg);
    background: var(--bg-layer);
    border: 1px solid var(--stroke-card);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .add input {
    height: var(--control-h);
    box-sizing: border-box;
    padding: 0 var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--text-3);
    background: var(--fill-input);
    outline: none;
  }
  .add input:focus {
    background: var(--fill-input-focus);
    border-bottom: 2px solid var(--accent);
  }
  .add .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-3);
  }

  /* ---------- title bar pieces */
  .brand {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    flex: none;
    height: var(--tabbar-h);
    padding: 0 var(--sp-4);
    color: var(--text-2);
    font-size: var(--fs-caption);
    font-weight: var(--fw-semibold);
    letter-spacing: 0.2px;
  }
  .logo {
    width: 16px;
    height: 16px;
    pointer-events: none;
  }
  .more-wrap,
  .agents-btn {
    position: relative;
    display: flex;
    align-items: center;
  }
  .agents-btn :global([data-status]) {
    position: absolute;
    right: 3px;
    top: 3px;
    pointer-events: none;
  }
  /* One pane: no title bar (the tab already says what runs there). It stays
     in the DOM, so rename and the pane menu work the same from the palette. */
  .panes:not(.multi) :global(.ph) {
    display: none;
  }
  /* ---------- main column */
  .caption-space {
    width: 138px;
    flex: none;
  }
  .caption-fixed {
    position: fixed;
    top: 0;
    right: 0;
    height: var(--tabbar-h);
    display: flex;
    z-index: 6000;
  }
  .work {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .work > :global(*:not(aside)) {
    flex: 1;
    min-width: 0;
  }
  main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  /* Tab strip in the Windows Terminal style: the active tab takes the
     terminal's color and runs into it. */
  .tabs {
    position: relative;
    z-index: 2;
    display: flex;
    align-items: flex-end;
    gap: 1px;
    height: var(--tabbar-h);
    padding: 0 0 0 var(--sp-2);
    box-sizing: border-box;
  }
  .tab {
    position: relative;
    display: flex;
    align-items: center;
    height: 32px;
    min-width: 0;
    max-width: 220px;
    padding: 0 var(--sp-2) 0 0;
    border-radius: var(--r-lg) var(--r-lg) 0 0;
    color: var(--text-2);
    transition:
      background var(--dur-fast) var(--ease-std),
      color var(--dur-fast) var(--ease-std);
  }
  .tab:hover {
    background: var(--fill-subtle-hover);
    color: var(--text-1);
  }
  .tab.active {
    background: var(--bg-term);
    color: var(--text-1);
    box-shadow:
      0 0 0 1px var(--stroke-card),
      0 1px 0 0 var(--bg-term);
    animation: rex-fade-in var(--dur-normal) var(--ease-std);
  }
  /* Tabs agents opened, folded into one chip after the user's own. */
  .agent-chip {
    align-self: center;
    display: flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    margin: 0 4px 4px 6px;
    padding: 0 7px;
    border: 1px solid var(--stroke-divider);
    border-radius: 12px;
    background: transparent;
    color: var(--text-3);
    font-size: var(--fs-caption);
    flex: none;
  }
  .agent-chip:hover {
    background: var(--fill-subtle-hover);
    color: var(--text-1);
  }
  .agent-chip.holds {
    border-color: var(--accent);
    color: var(--text-1);
  }
  .agent-chip > :global(svg:last-child) {
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .agent-chip.open > :global(svg:last-child) {
    transform: rotate(180deg);
  }
  /* Thin separators between inactive tabs */
  .tab:not(.active):not(:hover) + .tab:not(.active):not(:hover)::before {
    content: "";
    position: absolute;
    left: -1px;
    top: 9px;
    bottom: 9px;
    width: 1px;
    background: var(--stroke-divider);
  }
  .tab-label {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    min-width: 0;
    height: 100%;
    padding: 0 var(--sp-2) 0 var(--sp-5);
    border: none;
    background: none;
    color: inherit;
    cursor: default;
  }
  .tab-label span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tab.active .tab-label :global(svg) {
    color: var(--accent);
  }
  .tab :global(.tab-x) {
    opacity: 0;
  }
  .tab:hover :global(.tab-x),
  .tab.active :global(.tab-x) {
    opacity: 1;
  }
  li[data-drop="session"] {
    position: relative;
  }
  .empty-actions {
    display: flex;
    gap: var(--sp-3);
  }
  .menu-wrap {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0;
    align-self: center;
    margin-left: var(--sp-2);
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 2px;
    align-self: center;
    margin-right: var(--sp-3);
  }
  .sep {
    width: 1px;
    height: 16px;
    margin: 0 var(--sp-2);
    background: var(--stroke-divider);
  }

  /* Pane area: one rounded "content" surface. */
  .pcol {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .panes {
    position: relative;
    flex: 1;
    min-height: 0;
    background: var(--bg-term);
    border-top: 1px solid var(--stroke-card);
    border-left: 1px solid var(--stroke-card);
    border-top-left-radius: var(--r-lg);
    overflow: hidden;
  }
  .pane.inactive {
    visibility: hidden;
  }
  .pane {
    position: absolute;
    box-sizing: border-box;
    background: var(--bg-term);
    box-shadow: 0 0 0 0.5px var(--stroke-divider);
  }
  .pane-body {
    position: absolute;
    inset: 0;
  }
  /* The panes, below the tab's shared title bar when there are several. */
  .pane-area {
    position: absolute;
    inset: 0;
  }
  .panes.multi .pane-area {
    top: var(--pane-header-h);
  }
  .wtb {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: none;
    max-width: 45%;
    margin-left: auto;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--fill-subtle-hover);
    color: var(--text-3);
    font-family: var(--font-mono);
    font-size: 10.5px;
    line-height: 16px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .wtq {
    margin: 0;
    font-size: 13px;
    line-height: 1.5;
  }
  li button.sess,
  .tab-label {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .sl {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .drag-ghost {
    position: fixed;
    z-index: 3000;
    pointer-events: none;
    background: var(--bg-flyout);
    border: 1px solid var(--accent);
    border-radius: var(--r-md);
    box-shadow: var(--shadow-flyout);
    padding: 2px 8px;
    font-size: 12px;
  }
  :global(body.rex-dragging .rex-drop-over) {
    outline: 2px dashed var(--accent);
    outline-offset: -2px;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    border-radius: var(--r-md);
  }
  :global(body.rex-dragging) {
    cursor: grabbing;
  }
  .placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
  }
  /* With several panes, the focused one (the one the shared title bar shows)
     gets a thin accent outline. */
  .panes.multi .pane.focused::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 5;
    border: 1px solid var(--accent);
    opacity: 0.85;
    pointer-events: none;
    animation: rex-fade-in var(--dur-normal) var(--ease-std);
  }
  /* Running as root (a non-Windows server reports user_id 0). */
  .tab.root .tab-label,
  .tab.root .tab-label :global(svg) {
    color: var(--dot-err);
  }
  .stage {
    flex: 1;
    min-height: 0;
    margin-top: var(--sp-4);
    background: var(--bg-layer);
    border-top: 1px solid var(--stroke-card);
    border-left: 1px solid var(--stroke-card);
    border-top-left-radius: var(--r-lg);
  }
  .stuck {
    color: var(--warning, #c27c0e);
    font-size: 11px;
    font-weight: var(--fw-semibold);
    flex: none;
  }
  .tabpend {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--text-2, inherit);
    margin-left: 4px;
    white-space: nowrap;
  }
  .tabpend .spin {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 1.5px solid currentColor;
    border-right-color: transparent;
    animation: tabspin 0.8s steps(10) infinite;
  }
  @keyframes tabspin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
