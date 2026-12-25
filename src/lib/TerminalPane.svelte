<script lang="ts">
  // One Rex terminal block in an xterm.js view.
  import { clip } from "$lib/clip";
  import { dropbus } from "$lib/dropbus";
  import { onMount } from "svelte";
  import { invoke, Channel } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { touch } from "./presence";
  import { Terminal } from "@xterm/xterm";
  import { FitAddon } from "@xterm/addon-fit";
  import { WebglAddon } from "@xterm/addon-webgl";
  import { SearchAddon } from "@xterm/addon-search";
  import { urlLinkProvider, osc8Handler, watchClicks } from "$lib/termLinks";
  import SearchBar from "./SearchBar.svelte";
  import { exportBlock, type ExportFormat } from "./exportTerm";
  import "@xterm/xterm/css/xterm.css";
  import { toRexKey, textKey } from "./keys";
  import { settings, theme, terminalFontFamily } from "./settings.svelte";
  import { terminalTheme, minimumContrast } from "./terminalTheme";
  import { secretInput } from "./inputGuard";
  import * as pool from "./webglPool";
  import Menu, { type MenuItem } from "./ui/Menu.svelte";
  import { procs } from "./procinfo.svelte";

  type Props = {
    server: string;
    sessionId: string;
    blockId: string;
    clientId: string;
    focused: boolean;
    /** Who sizes this block, from the session's view (null: nobody, or not known yet). */
    blockOwner?: string | null;
    /** False while its tab is in the background (kept mounted, just hidden). */
    visible?: boolean;
    /** For the right-click menu. */
    onsplit?: (direction: "horizontal" | "vertical") => void;
    onclosepane?: () => void;
    /** Park the pane in the drawer. */
    onpark?: () => void;
    onfocus?: () => void;
  };
  let { server, sessionId, blockId, clientId, focused, blockOwner = null, visible = true, onfocus, onsplit, onclosepane, onpark }: Props = $props();

  let host: HTMLElement;
  let term: Terminal;
  let fit: FitAddon;
  let notice = $state("");
  let searchAddon = $state<SearchAddon>();
  let searching = $state(false);
  let searchBar = $state<SearchBar>();
  let owner = true;
  let open = false;
  let disposed = false;
  /** From opening until the server's screen is drawn: the redraw is laid out for the size the
   * server's terminal has (its cursor is a row counted from the top), so the pane takes that size
   * for it and neither fits nor sends a size until it is drawn. */
  let holding = true;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  /** Colors the server reports for this terminal (used with terminal.serverColors). */
  let serverColors = $state<{ foreground?: string; background?: string; cursor?: string }>({});
  const colors = $derived.by(() => {
    const base = terminalTheme(theme.resolved);
    if (!settings["terminal.serverColors"]) return base;
    const c = serverColors;
    return {
      ...base,
      ...(c.foreground && { foreground: c.foreground }),
      ...(c.background && { background: c.background }),
      ...(c.cursor && { cursor: c.cursor }),
    };
  });

  // Replies xterm.js generates to terminal queries (cursor position, device
  // attributes, colors...). The server's own terminal already answers them,
  // so forwarding xterm's would type junk into the program.
  const AUTO_REPLY =
    /^(\x1b\[\??\d+;\d+R|\x1b\[[?>=][\d;]*c|\x1b\[\??\d+;\d+\$y|\x1b\][0-9;]+rgb:[0-9a-f/]+(\x07|\x1b\\)|\x1b\[[\d;]*t|\x1bP[!>|].*?\x1b\\|\x1b\[[IO])$/i;

  const ids = () => ({ server, sessionId, blockId });

  function hex(c: string | undefined) {
    if (!c) return undefined;
    return c.startsWith("#") ? c : `#${c}`;
  }

  /** Rex on Windows runs programs in ConPTY, which adds rows at the bottom when a terminal grows,
   * as the server's own terminal does. xterm.js would bring scrollback back down instead, and the
   * prompt ConPTY then draws at its row lands rows away from the one shown here. */
  const CONPTY = { backend: "conpty", buildNumber: 21376 } as const; // 21376+: reflow stays on, as on the server

  /** The stream's start, before the screen: the server's size, and whether a redraw follows. */
  type StreamStart = { cols: number; rows: number; redraw: boolean };

  async function start() {
    if (disposed) return;
    holding = true;
    clearTimeout(holdTimer);
    if ((await procs.platformReady(server)).startsWith("windows")) term.options.windowsPty = CONPTY;
    if (disposed) return;
    const onOutput = new Channel<ArrayBuffer | number[] | StreamStart>();
    let redraw = false;
    onOutput.onmessage = (m) => {
      if (!(m instanceof ArrayBuffer) && !Array.isArray(m)) {
        if (!m.redraw) return settle();
        holding = true;
        if (m.cols > 0 && m.rows > 0) term.resize(m.cols, m.rows);
        redraw = true;
        return;
      }
      const bytes = m instanceof ArrayBuffer ? new Uint8Array(m) : Uint8Array.from(m);
      if (!redraw) return term.write(bytes);
      redraw = false;
      term.write(bytes, settle);
    };
    const onMeta = new Channel<any>();
    onMeta.onmessage = (m) => {
      if (m.type !== "resize" && m.type !== "theme") console.log("pane meta", blockId, m);
      if ((window as any).__rexAutotest && m.type !== "resize" && m.type !== "theme")
        invoke("rex_autotest_report", { report: { meta: m.type, block: blockId.slice(-6), reason: m.reason } }).catch(() => {});
      switch (m.type) {
        case "resize":
          owner = !m.owner || m.owner === clientId;
          if (m.cols !== term.cols || m.rows !== term.rows) {
            // Ours, but not the size of this pane: the block came back from another client (a phone
            // that left), and this view still has that client's size. Or an echo of a size since changed.
            if (m.owner === clientId) reassert();
            else term.resize(m.cols, m.rows);
          }
          break;
        case "theme":
          serverColors = { foreground: hex(m.foreground), background: hex(m.background), cursor: hex(m.cursor) };
          if ((window as any).__rexAutotest) ((window as any).__rexThemes ??= {})[blockId] = m;
          break;
        case "child_exited":
          notice = `Program exited (${m.exit_code})`;
          break;
        case "reconnecting":
          notice = "Reconnecting…";
          break;
        case "resumed":
          notice = "";
          reassert();
          break;
        case "closed":
          open = false;
          if (!disposed) {
            notice = "Stream closed, reopening…";
            setTimeout(retry, 1500);
          }
          break;
      }
    };
    fit.fit();
    await invoke("rex_open_terminal", {
      ...ids(),
      takeOwnership: true,
      cols: term.cols,
      rows: term.rows,
      onOutput,
      onMeta,
    });
    open = true;
    notice = "";
    // In case the stream never says its size (it always starts with one): don't hold for ever.
    holdTimer = setTimeout(settle, 10000);
  }

  /** The server's screen is drawn (or isn't coming): fit the pane, and send its size. */
  function settle() {
    clearTimeout(holdTimer);
    if (!holding || disposed) return;
    holding = false;
    refit();
    reassert();
  }

  let retries = 0;
  async function retry() {
    if (disposed || open) return;
    try {
      await start();
      retries = 0;
    } catch (e) {
      notice = `Can't open terminal: ${e}`;
      if (++retries < 40) setTimeout(retry, 3000);
    }
  }

  /** Reopen after the server forgot this client (reconnect without resume). */
  export function reopen() {
    invoke("rex_close_terminal", ids());
    open = false;
    holding = true;
    term?.reset();
    retry();
  }

  /** Own the block again (session.own_block take) and size it for this window. */
  export function takeOver(): Promise<void> {
    return (taking ??= take().finally(() => (taking = undefined)));
  }
  let taking: Promise<void> | undefined;
  async function take() {
    await invoke("rex_call", { server, method: "session.own_block", payload: { session_id: sessionId, block_ids: [blockId], mode: "take" } });
    owner = true;
    if (disposed) return;
    refit();
    await invoke("rex_resize", { ...ids(), cols: term.cols, rows: term.rows });
  }

  // ---- whose size
  // A terminal has the size its owner asked for. Another client (Rex on a phone) takes the block
  // when it is used there, and this view then follows that size. It is taken back when the user is
  // at this window again: the window gets focus, or a click, key or wheel in it. Never just because
  // the other client changed the size: this window may keep focus on an empty desk, and the two
  // would take the block from each other forever.
  const laidOut = () => host.clientWidth > 0 && host.clientHeight > 0;
  function refit() {
    if (owner && !holding && laidOut()) fit.fit();
  }
  let reassertTimer: ReturnType<typeof setTimeout> | undefined;
  let reassertTake = false;
  /** Send this pane's size again, though it is the same here. `user`: they are at this window, so
   * take the block back if another client has it. */
  function reassert(user = false) {
    reassertTake ||= user;
    clearTimeout(reassertTimer);
    reassertTimer = setTimeout(() => {
      const take = reassertTake;
      reassertTake = false;
      if (disposed || !open || holding || !laidOut()) return;
      if (!owner) {
        if (take && visible) takeOver().catch((e) => console.warn("take over", e));
        return;
      }
      fit.fit();
      invoke("rex_resize", { ...ids(), cols: term.cols, rows: term.rows }).catch((e) => console.warn("resize", e));
    }, 150);
  }
  /** When the user last clicked, typed or scrolled in this window. */
  let userAt = -Infinity;
  function watchUser() {
    const input = () => {
      userAt = performance.now();
      if (!owner) reassert(true);
    };
    const focus = () => reassert(true);
    const shown = () => document.visibilityState === "visible" && reassert(document.hasFocus());
    const inputs = ["pointerdown", "keydown", "wheel"] as const;
    for (const t of inputs) window.addEventListener(t, input, { capture: true, passive: true });
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", shown);
    const un = listen("rex-window-focused", focus);
    return () => {
      clearTimeout(reassertTimer);
      for (const t of inputs) window.removeEventListener(t, input, { capture: true });
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", shown);
      un.then((f) => f());
    };
  }
  // An owner that changes without a new size isn't in the stream; the session's view has it.
  $effect(() => {
    const o = blockOwner;
    if (!term || !o || !clientId) return;
    owner = o === clientId;
    if (owner) reassert();
  });
  // Its tab or pane comes to the front. The session's active tab is shared, so a phone moves it
  // too: only a move that follows the user's own click or key here takes the block.
  $effect(() => {
    void focused;
    if (visible && term) reassert(performance.now() - userAt < 3000);
  });

  export function focus() {
    term?.focus();
  }

  /** Scrollback search (Ctrl+Shift+F). */
  export function openSearch() {
    if (searching) searchBar?.focusInput();
    searching = true;
  }
  export function closeSearch() {
    searching = false;
    term?.focus();
  }
  export const search = () => searchBar;

  /** Save the block's content; `path` skips the save dialog. */
  export async function exportContent(format: ExportFormat, path?: string) {
    try {
      const r = await exportBlock(server, sessionId, blockId, format, path, { background: colors.background, foreground: colors.foreground, font: terminalFontFamily() });
      if (r && !path) flash(`Saved ${r.path}`);
      return r;
    } catch (e) {
      flash(`Export failed: ${e}`);
      throw e;
    }
  }
  // ---- clipboard
  let wrapEl: HTMLDivElement;
  let ctx = $state<{ x: number; y: number } | null>(null);
  /** Text held back by the multi-line paste warning, or the password-prompt warning. */
  let pending = $state<string | null>(null);
  let pendingSecret = $state(false);

  function writeClipboard(t: string) {
    if (!t) return;
    // Self-tests use a test clipboard, never the real one.
    if ((window as any).__rexAutotest && !(window as any).__rexRealClipboard) (window as any).__rexClipboard = t;
    else clip.write(t);
  }
  export function copySelection() {
    if (!term?.hasSelection()) return false;
    writeClipboard(term.getSelection());
    term.clearSelection();
    return true;
  }
  export async function pasteClipboard(text?: string) {
    let t = text;
    if (t === undefined) {
      const W = window as any;
      // Self-tests: the test clipboard (text, or files as __rexClipboardFiles).
      const r: { text?: string; files?: string[]; image?: boolean } = W.__rexAutotest
        ? W.__rexClipboardFiles
          ? { files: W.__rexClipboardFiles, image: true }
          : { text: W.__rexClipboard ?? "" }
        : await clip.paste();
      if (r.files?.length) {
        // Files copied in Explorer, or a picture saved as a file: paste their paths.
        await dropbus.pasteFiles?.({ server, session_id: sessionId, block_id: blockId }, r.files, !!r.image);
        term.focus();
        return;
      }
      t = r.text ?? "";
    }
    if (!t) return;
    // A password prompt: several lines ask first
    // (a password and then more text would run as commands).
    const many = t.trimEnd().includes("\n");
    if (many && (await secretInput(server, sessionId, blockId))) {
      pending = t;
      pendingSecret = true;
      return;
    }
    if (settings["terminal.warnMultilinePaste"] && many) {
      pending = t;
      pendingSecret = false;
      return;
    }
    sendInput({ paste: t });
    term.focus();
  }
  function confirmPaste(ok: boolean) {
    if (ok && pending) {
      sendInput({ paste: pending });
    }
    pending = null;
    pendingSecret = false;
    term.focus();
  }
  // Paste first (Copy above it when there is a selection): the usual right-click is one more click.
  const menuItems = (): MenuItem[] => [
    ...(term?.hasSelection() ? ([{ label: "Copy", icon: "copy", keys: "Ctrl+C", run: copySelection }] as MenuItem[]) : []),
    { label: "Paste", icon: "paste", keys: "Ctrl+V", run: () => pasteClipboard() },
    "sep",
    { label: "Select all", icon: "select-all", run: () => (term.selectAll(), term.focus()) },
    { label: "Find…", icon: "search", keys: "Ctrl+Shift+F", run: openSearch },
    { label: "Save output (HTML)…", icon: "download", run: () => exportContent("html").catch(() => {}) },
    { label: "Save output (text)…", icon: "file", run: () => exportContent("text").catch(() => {}) },
    "sep",
    ...(onsplit
      ? ([
          { label: "Split right", icon: "split-right", run: () => onsplit("horizontal") },
          { label: "Split down", icon: "split-down", run: () => onsplit("vertical") },
        ] as MenuItem[])
      : []),
    ...(onpark ? ([{ label: "Park in drawer", icon: "drawer", keys: settings["keys.park"], run: onpark }] as MenuItem[]) : []),
    ...(onclosepane ? ([{ label: "Close pane", icon: "pane-close", run: onclosepane }] as MenuItem[]) : []),
  ];

  function flash(msg: string) {
    notice = msg;
    setTimeout(() => notice === msg && (notice = ""), 4000);
  }

  // Separate invoke() calls can reach Rust out of order, so input goes
  // through one queue and one call at a time.
  type Item = { key: unknown } | { paste: string } | { write: string };
  let queue: Item[] = [];
  let sending = false;
  function sendInput(item: Item) {
    if (!open) return;
    // Typed or pasted here (not mouse reports): AutoFix keeps out of it for a while.
    if (!("write" in item)) touch(blockId);
    queue.push(item);
    if (!sending) flush();
  }
  async function flush() {
    sending = true;
    while (queue.length) {
      // Typed here while another client sizes the block: the program gets this size first.
      if (!owner && visible && laidOut() && queue.some((i) => !("write" in i))) await takeOver().catch((e) => console.warn("take over", e));
      const items = queue.splice(0);
      try {
        await invoke("rex_input", { ...ids(), items });
      } catch (e) {
        console.warn("input", e);
      }
    }
    sending = false;
  }

  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  function sendResize(cols: number, rows: number) {
    if (!owner || holding) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      invoke("rex_resize", { ...ids(), cols, rows }).catch((e) => console.warn("resize", e));
    }, 60);
  }

  // Settings and theme apply live.
  $effect(() => {
    const opts = {
      fontFamily: terminalFontFamily(),
      fontSize: settings["terminal.fontSize"],
      lineHeight: settings["terminal.lineHeight"],
      cursorStyle: settings["terminal.cursorStyle"],
      cursorBlink: settings["terminal.cursorBlink"],
      theme: colors,
      minimumContrastRatio: minimumContrast(theme.resolved),
    };
    if (!term) return;
    Object.assign(term.options, opts);
    refit();
  });

  $effect(() => {
    if (focused && visible && term && document.activeElement?.closest(".pane") !== host.parentElement) term.focus();
  });

  let webgl: WebglAddon | undefined;
  function attachWebgl() {
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        addon.dispose();
        if (webgl === addon) webgl = undefined;
        pool.lost(blockId);
      });
      term.loadAddon(addon);
      webgl = addon;
      return true;
    } catch (e) {
      console.warn("WebGL renderer unavailable, using DOM renderer", e);
      return false;
    }
  }
  function detachWebgl() {
    webgl?.dispose();
    webgl = undefined;
  }

  $effect(() => {
    const v = visible;
    if (!term) return;
    pool.setVisible(blockId, v);
    // Catch up with a size change made while it was hidden.
    if (v) refit();
  });

  /** Over a link: say a click opens it. */
  function linkHint(on: boolean) {
    if (on) host.title = "Click to open the link";
    else host.removeAttribute("title");
  }

  onMount(() => {
    term = new Terminal({
      fontFamily: terminalFontFamily(),
      fontSize: settings["terminal.fontSize"],
      lineHeight: settings["terminal.lineHeight"],
      cursorStyle: settings["terminal.cursorStyle"],
      cursorInactiveStyle: "outline",
      cursorBlink: settings["terminal.cursorBlink"],
      allowProposedApi: true,
      scrollback: 10000,
      theme: colors,
      minimumContrastRatio: minimumContrast(theme.resolved),
      linkHandler: osc8Handler((on) => linkHint(on)),
    });
    fit = new FitAddon();
    term.loadAddon(fit);
    searchAddon = new SearchAddon({ highlightLimit: 2000 });
    term.loadAddon(searchAddon);
    term.registerLinkProvider(urlLinkProvider(term, (on) => linkHint(on)));
    term.open(host);
    watchClicks(host);
    pool.register(blockId, attachWebgl, detachWebgl);
    pool.setVisible(blockId, visible);
    (window as any).__rexTerms ??= {};
    (window as any).__rexTerms[blockId] = term;

    // Keys go to Rex as key events (client.key), so the user's Lua key
    // bindings see them and the server's terminal encodes them for its
    // current modes. Copy/paste shortcuts stay local.
    term.attachCustomKeyEventHandler((e) => {
      if (e.isComposing || e.keyCode === 229) return true; // IME: text arrives via onData
      if (e.type === "keypress") return false;
      const k = e.key.toLowerCase();
      if (e.type === "keydown" && e.ctrlKey && e.shiftKey && !e.altKey && e.code === "KeyF") {
        openSearch();
        e.preventDefault();
        return false;
      }
      // Copy: Ctrl+C with a selection, Ctrl+Shift+C, Ctrl+Insert. Paste: Ctrl+V, Ctrl+Shift+V, Shift+Insert.
      if (e.type === "keydown") {
        const copyKey = (e.ctrlKey && k === "c" && (e.shiftKey || term.hasSelection())) || (e.ctrlKey && !e.shiftKey && e.key === "Insert");
        const pasteKey = (e.ctrlKey && !e.altKey && k === "v") || (e.shiftKey && !e.ctrlKey && e.key === "Insert");
        if (copyKey || pasteKey) {
          copyKey ? copySelection() : pasteClipboard();
          e.preventDefault();
          return false;
        }
      }
      if (e.type === "keydown" || e.type === "keyup") {
        sendInput({ key: toRexKey(e) });
        e.preventDefault();
        return false;
      }
      return true;
    });
    // Whatever else xterm produces: composed IME text, pastes from the
    // context menu, mouse reports.
    term.onData((d) => {
      if (AUTO_REPLY.test(d)) return;
      if (d.startsWith("\x1b[200~")) {
        sendInput({ paste: d.slice(6).replace(/\x1b\[201~$/, "") });
      } else if (d.startsWith("\x1b")) {
        sendInput({ write: d });
      } else {
        sendInput({ key: textKey(d) });
      }
    });
    term.onResize(({ cols, rows }) => sendResize(cols, rows));
    term.textarea?.addEventListener("focus", () => onfocus?.());
    term.onSelectionChange(() => {
      if (settings["terminal.copyOnSelect"] && term.hasSelection()) writeClipboard(term.getSelection());
    });
    // Right-click: the menu, or copy/paste like Windows Terminal when set so.
    host.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      // Right-click opens the menu; with "right-click pastes directly" on, Shift+right-click does.
      if (settings["terminal.rightClickPastes"] && !e.shiftKey) {
        term.hasSelection() ? copySelection() : pasteClipboard();
        return;
      }
      const r = wrapEl.getBoundingClientRect();
      ctx = { x: e.clientX - r.left, y: e.clientY - r.top };
    });

    const ro = new ResizeObserver(refit);
    ro.observe(host);
    const unwatch = watchUser();

    retry();

    return () => {
      disposed = true;
      ro.disconnect();
      unwatch();
      invoke("rex_close_terminal", ids());
      delete (window as any).__rexTerms[blockId];
      pool.unregister(blockId);
      term.dispose();
    };
  });
</script>

<div class="wrap" class:focused style="background:{colors.background}" bind:this={wrapEl}>
  <div class="xterm-host" bind:this={host}></div>
  {#if notice}<div class="notice">{notice}</div>{/if}
  {#if ctx}
    <div class="ctx-anchor" style="left:{ctx.x}px;top:{ctx.y - 4}px">
      <Menu items={menuItems()} open={!!ctx} onclose={() => ((ctx = null), term.focus())} align="left" label="Terminal" />
    </div>
  {/if}
  {#if pending}
    {@const nLines = pending.trimEnd().split("\n").length}
    <div class="paste-warn" class:secret={pendingSecret} role="alertdialog" aria-label={pendingSecret ? "Paste into a password prompt?" : "Paste several lines?"}>
      {#if pendingSecret}
        <div class="pw-title">This terminal is asking for a password</div>
        <div class="pw-sub">Paste {nLines} lines here anyway? Text after the first line would run as commands.</div>
      {:else}
        <div class="pw-title">Paste {nLines} lines?</div>
      {/if}
      {#if !pendingSecret}<pre>{pending.length > 400 ? pending.slice(0, 400) + "…" : pending}</pre>{/if}
      <div class="pw-actions">
        <button class="pw-btn accent" onclick={() => confirmPaste(true)}>Paste</button>
        <button class="pw-btn" onclick={() => confirmPaste(false)}>Cancel</button>
      </div>
    </div>
  {/if}
  {#if searching && searchAddon}
    <SearchBar bind:this={searchBar} addon={searchAddon} onclose={closeSearch} onexport={(f) => exportContent(f)} />
  {/if}
</div>

<style>
  .wrap {
    position: absolute;
    inset: 0;
    padding: 8px 6px 6px 12px;
    box-sizing: border-box;
    transition: background var(--dur-normal) var(--ease-std);
  }
  .xterm-host {
    width: 100%;
    height: 100%;
  }
  .ctx-anchor {
    position: absolute;
    width: 0;
    height: 0;
    z-index: 20;
  }
  .paste-warn {
    position: absolute;
    left: 50%;
    top: 16px;
    z-index: 20;
    width: min(440px, 90%);
    transform: translateX(-50%);
    padding: var(--sp-5) var(--sp-6);
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    color: var(--text-1);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .pw-title {
    font-weight: var(--fw-semibold);
  }
  .pw-sub {
    margin: var(--sp-3) 0 var(--sp-5);
    color: var(--text-2);
    font-size: var(--fs-caption);
  }
  .paste-warn.secret {
    border-left: 3px solid var(--warn);
  }
  .paste-warn pre {
    max-height: 120px;
    overflow: auto;
    margin: var(--sp-3) 0 var(--sp-5);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-sm);
    background: var(--fill-control);
    color: var(--text-2);
    font: var(--fs-caption) / 1.4 var(--font-mono);
    white-space: pre-wrap;
    word-break: break-all;
  }
  .pw-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-3);
  }
  .pw-btn {
    height: var(--control-h-sm);
    min-width: 72px;
    padding: 0 var(--sp-5);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    background: var(--fill-control);
    color: var(--text-1);
    cursor: default;
  }
  .pw-btn:hover {
    background: var(--fill-control-hover);
  }
  .pw-btn.accent {
    border-color: transparent;
    background: var(--accent);
    color: var(--on-accent);
  }
  .notice {
    position: absolute;
    right: 8px;
    top: 6px;
    background: var(--bg-flyout);
    color: var(--text-1);
    border: 1px solid var(--stroke-surface);
    border-left: 3px solid var(--warn);
    box-shadow: var(--shadow-flyout);
    font-size: var(--fs-caption);
    padding: 3px 10px;
    border-radius: var(--r-sm);
    pointer-events: none;
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
</style>
