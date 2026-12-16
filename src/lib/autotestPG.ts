// Self-test for projects as groups in the sidebar (ProjectsSidebar, registry):
// REX4W_AUTOTEST=pg-all, run by `scripts\run-p.ps1 -Scenario pg-all` (its throwaway
// server, temp registry and fake repositories). Sessions it makes are ended at the end.
import { tick } from "svelte";
import { rex, type Session } from "./rex";
import { settings, setSetting } from "./settings.svelte";
import { projects } from "./projects/registry.svelte";
import { joinPath } from "./projects/paths";
import { pickNew, programsIn, startStandIn } from "./autotestAgent";
import type { CtxP } from "./autotestP";
import { invoke } from "@tauri-apps/api/core";
import { windowKind } from "./progKinds.svelte";

type Out = Record<string, any>;
const S = "local";

async function until<T>(f: () => T | Promise<T>, ms = 15000, step = 150): Promise<T | undefined> {
  for (let t = 0; t < ms; t += step) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return undefined;
}
function check(r: Out, name: string, ok: boolean, detail?: unknown) {
  (r.checks ??= {})[name] = ok;
  if (!ok) (r.failed ??= []).push(detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`);
}

const order = () => [...document.querySelectorAll<HTMLElement>("li.proj")].map((x) => x.dataset.project);
const row = (name: string) => document.querySelector<HTMLElement>(`li.proj[data-project="${name}"]`);
const label = (c: CtxP) => (c.sessions()[S] ?? []).find((s) => s.session_id === c.current()?.session_id)?.label;

export async function autotestPG(name: string, out: Out, c: CtxP) {
  const r: Out = {};
  out.pg = r;
  out.name = name;
  const before = new Set(((await rex.call(S, "session.list").catch(() => ({ sessions: [] }))).sessions ?? []).map((s: Session) => s.session_id));
  try {
    settings["sidebar.view"] = "projects";
    setSetting("projects.sort", "manual");
    setSetting("projects.expanded", []);
    const scan = await invoke<{ repos: { name: string; path: string; distro?: string }[] }>("rex_projects_scan", { server: S, roots: [], refresh: true });
    const path = (n: string) => scan.repos.find((x) => x.name === n && !x.distro)!.path;
    for (const n of ["p-delta", "p-alpha", "p-beta"]) await c.openProject(S, path(n));
    await tick();
    check(r, "by name, not by when opened", JSON.stringify(order()) === JSON.stringify(["p-alpha", "p-beta", "p-delta"]), order());

    // A click opens the project and leaves it where it is.
    row("p-delta")!.querySelector<HTMLElement>("button.prow")!.click();
    await until(() => label(c) === "p-delta", 8000);
    await tick();
    check(r, "click opens it", label(c) === "p-delta", label(c));
    check(r, "click doesn't reorder", JSON.stringify(order()) === JSON.stringify(["p-alpha", "p-beta", "p-delta"]), order());

    // Recent activity, if chosen.
    setSetting("projects.sort", "recent");
    await tick();
    check(r, "recent order on request", order()[0] === "p-delta", order());
    setSetting("projects.sort", "manual");
    await tick();

    // Drag p-delta above p-alpha.
    const btn = (n: string) => row(n)!.querySelector<HTMLElement>("button.prow")!;
    const a = btn("p-delta").getBoundingClientRect();
    const b = btn("p-alpha").getBoundingClientRect();
    const pe = (type: string, x: number, y: number, target: EventTarget) =>
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, pointerId: 1 }));
    pe("pointerdown", a.left + 40, a.top + a.height / 2, btn("p-delta"));
    pe("pointermove", a.left + 40, a.top - 10, window);
    pe("pointermove", b.left + 40, b.top + 4, window);
    await tick();
    check(r, "drop line shown", !!document.querySelector("li.proj.drop-before"));
    pe("pointerup", b.left + 40, b.top + 4, window);
    await until(() => order()[0] === "p-delta", 3000);
    check(r, "drag reorders", JSON.stringify(order()) === JSON.stringify(["p-delta", "p-alpha", "p-beta"]), order());
    check(r, "order saved", projects.list.find((p) => p.name === "p-delta")?.order === 0 && projects.list.find((p) => p.name === "p-beta")?.order === 2);

    // One more session in p-alpha.
    await c.openProject(S, path("p-alpha"));
    const first = c.current()?.session_id;
    row("p-alpha")!.querySelector<HTMLElement>("[data-new-session]")!.click();
    {
      const nm = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="New session"]'), 5000);
      pickNew(nm, "main", "terminal");
    }
    await until(() => label(c) === "p-alpha-2", 10000);
    check(r, "new session in the project", label(c) === "p-alpha-2" && c.current()?.session_id !== first, label(c));
    await tick();
    check(r, "count shown", row("p-alpha")?.querySelector(".count")?.textContent === "2");
    check(r, "not under Other", ![...document.querySelectorAll("[data-other-server] + ul li")].some((x) => x.textContent?.includes("p-alpha-2")));

    // Expand: its sessions, then a session's tabs.
    row("p-alpha")!.querySelector<HTMLElement>(".proj-chev")!.click();
    await tick();
    const names = [...row("p-alpha")!.querySelectorAll(".sessions .srow .sl")].map((x) => x.textContent);
    check(r, "expanded lists its sessions", JSON.stringify(names) === JSON.stringify(["p-alpha", "p-alpha-2"]), names);
    check(r, "expanded state kept", (settings["projects.expanded"] ?? []).includes(`project:${projects.list.find((p) => p.name === "p-alpha")!.id}`));
    await c.newTab();
    await until(() => (c.view()?.windows?.length ?? 0) >= 2, 8000);
    const srow2 = () => [...row("p-alpha")!.querySelectorAll<HTMLElement>(".sessions .srow")].find((x) => x.querySelector(".sl")?.textContent === "p-alpha-2")!;
    srow2().querySelector<HTMLElement>(":scope > .chev")!.click();
    const tabs = await until(() => {
      const t = srow2().querySelectorAll<HTMLElement>(".tabs-list button.tab");
      return t.length >= 2 ? [...t] : null;
    }, 8000);
    check(r, "a session's tabs", tabs?.length === 2, srow2().innerHTML.slice(0, 300));
    const w0 = c.view()?.windows?.[0]?.window_id;
    tabs?.[0].click();
    await until(() => c.view()?.active_window_id === w0, 5000);
    check(r, "a tab click shows that tab", c.view()?.active_window_id === w0);
    // Tab names in the sidebar are the tab strip's (program — folder), never "Window <id>".
    const sideNames = await until(() => {
      const n = [...srow2().querySelectorAll(".tabs-list button.tab .sl")].map((x) => x.textContent ?? "");
      return n.length && n.every((x) => !/^Window [0-9a-f]{8}$/.test(x)) ? n : null;
    }, 8000);
    const stripNames = [...document.querySelectorAll(".tab-label .sl")].map((x) => x.textContent ?? "");
    check(r, "sidebar tab names are the tab strip's", !!sideNames && JSON.stringify(sideNames) === JSON.stringify(stripNames), { sideNames, stripNames });
    // A tab's program status shows on its row in the sidebar (and not on the tab strip at the top).
    const sid2 = c.current()!.session_id;
    const b0 = c.view()?.windows?.[0]?.focused_block_id;
    if (b0) {
      await new Promise((res) => setTimeout(res, 1500));
      await rex.call(S, "com.superlogical.terminal.write", { session_id: sid2, block_id: b0, args: { data: "$e=[char]27; Write-Host -NoNewline ($e+']7501;state=blocked:app=claude'+$e+'\\')\r" } });
    }
    const tabDot = await until(() => srow2().querySelector<HTMLElement>(`.tabs-list [data-window="${w0}"] [data-status]`)?.dataset.status, 10000);
    check(r, "a tab row shows its program's status", tabDot === "waiting", tabDot);
    check(r, "the other tab row shows none", !srow2().querySelector(`.tabs-list button.tab:not([data-window="${w0}"]) [data-status]`));
    check(r, "no status on the tab strip", !document.querySelector(".tab-label [data-status]"));
    // The agent's mark in its own color, on the tab strip and on the tab's row in the sidebar.
    const marks = () => [`.tabs [data-id="${w0}"] .tab-label .ki`, `.tabs-list [data-window="${w0}"] .ki`].map((q) => {
      const e = document.querySelector<HTMLElement>(q);
      return e ? `${e.dataset.kind} ${getComputedStyle(e).color}` : "none";
    });
    const both = (m: string[], kind: string) => m[0] === m[1] && m[0].startsWith(`${kind} `);
    const mClaude = (await until(() => both(marks(), "claude"), 5000), await new Promise((res) => setTimeout(res, 400)), marks());
    check(r, "Claude's mark on the tab and on its sidebar row", both(mClaude, "claude") && mClaude[0].endsWith("rgb(217, 119, 87)"), mClaude);
    if (b0) {
      const other = c.view()?.windows?.[1]?.focused_block_id;
      const split = { window_id: "w", focused_block_id: other, layers: [{ blocks: [{ block_id: other }, { block_id: b0 }] }] } as any;
      check(r, "a tab with a shell in front and Claude beside it: Claude's mark", !!other && windowKind(S, sid2, split).brand === "claude");
      const say = (app: string) => rex.call(S, "com.superlogical.terminal.write", { session_id: sid2, block_id: b0, args: { data: `$e=[char]27; Write-Host -NoNewline ($e+']7501;state=blocked:app=${app}'+$e+'\\')\r` } });
      await say("codex");
      const mCodex = (await until(() => both(marks(), "codex"), 8000), await new Promise((res) => setTimeout(res, 400)), marks());
      // Black or white with the theme: the text color.
      const probe = document.body.appendChild(Object.assign(document.createElement("i"), { style: "color:var(--text-1)" }));
      const ink = getComputedStyle(probe).color;
      probe.remove();
      check(r, "Codex's mark on the tab and on its sidebar row", both(mCodex, "codex") && mCodex[0] === `codex ${ink}`, { mCodex, ink });
      await say("claude");
      await until(() => both(marks(), "claude"), 8000);
      // Another agent in the session's other tab: each tab shows its own, the session's row none.
      const w1 = c.view()?.windows?.[1]?.window_id;
      await rex.call(S, "com.superlogical.terminal.write", { session_id: sid2, block_id: other, args: { data: "$e=[char]27; Write-Host -NoNewline ($e+']7501;state=done:app=codex'+$e+'\\')\r" } });
      const at = (q: string) => document.querySelector<HTMLElement>(q)?.dataset.kind;
      const each = () => [w0, w1].flatMap((w) => [at(`.tabs [data-id="${w}"] .tab-label .ki`), at(`.tabs-list [data-window="${w}"] .ki`)]).join();
      await until(() => each() === "claude,claude,codex,codex", 8000);
      check(r, "a Claude tab and a Codex tab in one session: each shows its own mark, in both places", each() === "claude,claude,codex,codex", each());
      const sessRow = srow2().querySelector(".one button.sess");
      check(r, "the session's row has a plain icon, no agent's", !!sessRow?.querySelector("svg") && !sessRow.querySelector("[data-kind]"), sessRow?.innerHTML.slice(0, 300));
    }
    // A tab row's menu (right-click) and the middle button closing it; a session row's menu.
    const ctx = (el: Element | null | undefined) => {
      const b = el?.getBoundingClientRect();
      el?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: (b?.left ?? 0) + 20, clientY: (b?.top ?? 0) + 8, button: 2 }));
    };
    const esc = (m: Element | null | undefined) => m?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    ctx(srow2().querySelector(`.tabs-list [data-window="${w0}"]`));
    const tm = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="Tab"]'), 3000);
    const tItems = [...(tm?.querySelectorAll("[role=menuitem]") ?? [])].map((x) => x.textContent?.trim() ?? "");
    check(r, "tab row: right-click opens its menu", ["Rename", "Close", "Close others", "Move down"].every((l) => tItems.some((x) => x.startsWith(l))), tItems);
    esc(tm);
    await tick();
    const sessBtn = srow2().querySelector(".one .sess");
    ctx(sessBtn);
    const sm2 = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="Session"]'), 3000);
    check(r, "session row: right-click opens its menu", !!sm2);
    esc(sm2);
    await tick();
    // The middle button on a session row does nothing (never ends a session).
    sessBtn?.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await new Promise((res) => setTimeout(res, 600));
    check(r, "middle button on a session row does nothing", (c.sessions()[S] ?? []).some((s) => s.session_id === sid2) && c.current()?.session_id === sid2);
    const nBefore = c.view()?.windows?.length ?? 0;
    const lastW = c.view()?.windows?.[nBefore - 1]?.window_id;
    srow2().querySelector(`.tabs-list [data-window="${lastW}"]`)?.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await until(() => (c.view()?.windows?.length ?? 0) === nBefore - 1, 5000);
    check(r, "middle button on a tab row closes that tab", (c.view()?.windows?.length ?? 0) === nBefore - 1 && !c.view()?.windows?.some((w) => w.window_id === lastW), c.view()?.windows?.length);
    await c.newTab();
    await until(() => (c.view()?.windows?.length ?? 0) === nBefore, 8000);
    // New tab, under the session's tabs.
    const nTabs = c.view()?.windows?.length ?? 0;
    const newTabRow = srow2().querySelector<HTMLElement>("[data-new-tab-row]");
    check(r, "New tab row under the session's tabs", !!newTabRow);
    newTabRow?.click();
    {
      const tm = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="New tab"]'), 5000);
      const items = [...(tm?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])].map((x) => x.textContent?.trim());
      check(r, "New tab row: the menu, Terminal, Claude or Codex (no worktree outside a repository)", programsIn(tm) === "Terminal|Claude|Codex" && !!tm?.querySelector<HTMLButtonElement>('[data-new-where="worktree"]')?.disabled, items);
      pickNew(tm, "here", "terminal");
    }
    await until(() => (c.view()?.windows?.length ?? 0) === nTabs + 1, 8000);
    check(r, "…which adds a tab to that session", (c.view()?.windows?.length ?? 0) === nTabs + 1 && c.current()?.session_id === sid2, c.view()?.windows?.length);
    // Move to session (the tab row's menu): the tab goes, running, to the other session on the server.
    {
      // The project's other session (its row is in the open project's list).
      const other = (c.sessions()[S] ?? []).find((s) => s.session_id !== sid2 && s.label === "p-alpha");
      const movW = c.view()?.windows?.[nTabs]?.window_id;
      ctx(srow2().querySelector(`.tabs-list [data-window="${movW}"]`));
      const mm = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="Tab"]'), 3000);
      const target = [...(mm?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])].find((x) => x.textContent?.trim() === (other?.label || other?.session_id.slice(0, 8)));
      check(r, "tab row menu: Move to session lists the other session", !!mm?.textContent?.includes("Move to session") && !!target && ![...(mm?.querySelectorAll("[role=menuitem]") ?? [])].some((x) => x.textContent?.trim() === "p-alpha-2"), mm?.textContent);
      target?.click();
      await until(() => !c.view()?.windows?.some((w) => w.window_id === movW), 8000);
      const there = other ? await rex.call<any>(S, "session.view", { session_id: other.session_id }).catch(() => null) : null;
      check(r, "…which moves the tab there", !c.view()?.windows?.some((w) => w.window_id === movW) && !!there?.windows?.some((w: any) => w.window_id === movW), there?.windows?.map((w: any) => w.window_id));
      // Drag and drop with the pointer: a tab on the tab strip onto the other session's row, then a
      // sidebar tab row back; the row under the pointer is marked while dragging.
      if (other) {
        const pt = (el: Element | null | undefined) => {
          const b = el?.getBoundingClientRect();
          return { x: (b?.left ?? 0) + Math.min(40, (b?.width ?? 0) / 2), y: (b?.top ?? 0) + Math.min(10, (b?.height ?? 0) / 2) };
        };
        const pdrag = async (from: Element | null | undefined, to: Element | null | undefined) => {
          const a = pt(from), z = pt(to);
          from?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: a.x, clientY: a.y, pointerId: 1, isPrimary: true }));
          for (let i = 1; i <= 6; i++)
            window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: a.x + ((z.x - a.x) * i) / 6, clientY: a.y + ((z.y - a.y) * i) / 6, pointerId: 1, isPrimary: true }));
          await tick();
          // The innermost drop target under the pointer is the marked one (here the session row).
          const marked = document.querySelector<HTMLElement>(".rex-drop-over")?.dataset.id ?? null;
          window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: z.x, clientY: z.y, pointerId: 1, isPrimary: true }));
          return marked;
        };
        const otherRow = () => document.querySelector<HTMLElement>(`[data-session-row="${other.session_id}"] .one`);
        const stripW = c.view()?.windows?.[c.view()!.windows!.length - 1]?.window_id;
        const marked = await pdrag(document.querySelector(`.tab[data-id="${stripW}"]`), otherRow());
        await until(() => !c.view()?.windows?.some((w) => w.window_id === stripW), 8000);
        const there2 = await rex.call<any>(S, "session.view", { session_id: other.session_id }).catch(() => null);
        check(r, "drag a tab onto another session's row: moved there", !c.view()?.windows?.some((w) => w.window_id === stripW) && !!there2?.windows?.some((w: any) => w.window_id === stripW), { marked });
        check(r, "…the row under the pointer is marked", marked === other.session_id, marked);
        check(r, "…and nothing is marked after", !document.querySelector(".rex-drop-over"));
        // Back, from the other session's tab rows in the sidebar.
        const oc = document.querySelector<HTMLElement>(`[data-session-row="${other.session_id}"] > .chev`);
        if (oc && oc.getAttribute("aria-expanded") !== "true") oc.click();
        const back = await until(() => document.querySelector(`[data-session-row="${other.session_id}"] .tabs-list [data-window="${stripW}"]`), 8000);
        await pdrag(back, srow2().querySelector(".one"));
        await until(() => c.view()?.windows?.some((w) => w.window_id === stripW), 8000);
        check(r, "drag a sidebar tab row onto another session: moved there", !!back && !!c.view()?.windows?.some((w) => w.window_id === stripW));
      }
    }

    // Clicking the project goes back to the session used last in it.
    row("p-beta")!.querySelector<HTMLElement>("button.prow")!.click();
    await until(() => label(c) === "p-beta", 8000);
    row("p-alpha")!.querySelector<HTMLElement>("button.prow")!.click();
    await until(() => label(c) === "p-alpha-2", 8000);
    check(r, "project click: last used session", label(c) === "p-alpha-2", label(c));
    // Its first session, from the list; then away and back.
    [...row("p-alpha")!.querySelectorAll<HTMLElement>(".sessions .srow button.sess")].find((x) => x.textContent?.includes("p-alpha") && !x.textContent.includes("p-alpha-2"))!.click();
    await until(() => label(c) === "p-alpha", 8000);
    row("p-beta")!.querySelector<HTMLElement>("button.prow")!.click();
    await until(() => label(c) === "p-beta", 8000);
    row("p-alpha")!.querySelector<HTMLElement>("button.prow")!.click();
    await until(() => label(c) === "p-alpha", 8000);
    check(r, "…and after switching", label(c) === "p-alpha", label(c));
    check(r, "order still as dragged", JSON.stringify(order()) === JSON.stringify(["p-delta", "p-alpha", "p-beta"]), order());
    // Controls in plain sight: the chevrons always, + on the open project without hovering, New session in the list.
    const vis = (e: Element | null | undefined) => !!e && getComputedStyle(e).display !== "none" && (e as HTMLElement).getBoundingClientRect().width >= 18;
    check(r, "chevrons visible", [...document.querySelectorAll("li.proj > .proj-chev")].every(vis));
    check(r, "+ shown on the open project", vis(row("p-alpha")?.querySelector("[data-new-session]")));
    check(r, "no second New session control in the list", !row("p-alpha")?.querySelector("[data-new-session-row]"));
    row("p-alpha")?.querySelector<HTMLElement>("[data-new-session]")?.click();
    const nm = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="New session"]'), 5000);
    pickNew(nm, "main", "terminal");
    await until(() => label(c) === "p-alpha-3", 10000);
    check(r, "…which makes one", label(c) === "p-alpha-3", label(c));

    // Claude from the + of a project with a saved layout: typed into the layout's shell.
    await c.openProject(S, path("p-beta"));
    await c.saveLayout();
    const pb = projects.list.find((p) => p.name === "p-beta")!;
    const typed = await startStandIn(
      S,
      async () => {
        row("p-beta")?.querySelector<HTMLElement>("[data-new-session]")?.click();
        pickNew(await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="New session"]'), 5000), "main", "claude");
      },
      /PS [^\n]*> *\s*$/,
    );
    check(r, "Claude in a project with a saved layout: typed into its shell", !!pb.layout && !typed.command && typed.typed.length === 2 && typed.typed[1] === "\r" && !!typed.after, typed);
    delete pb.layout;

    // Menus: compact, at the pointer for a right-click, inside the window.
    const prow = btn("p-beta");
    const pr = prow.getBoundingClientRect();
    prow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: pr.left + 60, clientY: pr.top + 10, button: 2 }));
    const m = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="Project"]'), 3000);
    await new Promise((res) => setTimeout(res, 50));
    const mr = m?.getBoundingClientRect();
    r.menu = mr && { left: Math.round(mr.left), top: Math.round(mr.top), w: Math.round(mr.width), h: Math.round(mr.height) };
    check(r, "project menu compact", !!mr && mr.width <= 260, r.menu);
    check(r, "project menu at the pointer", !!mr && Math.abs(mr.left - (pr.left + 60)) < 2 && Math.abs(mr.top - (pr.top + 10)) < 2, { menu: r.menu, at: [pr.left + 60, pr.top + 10] });
    check(r, "project menu inside the window", !!mr && mr.right <= window.innerWidth && mr.bottom <= window.innerHeight);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    m?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    // Near the right and bottom edges it flips back in.
    document.body.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: window.innerWidth - 5, clientY: window.innerHeight - 5, button: 2 }));
    prow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: window.innerWidth - 5, clientY: window.innerHeight - 5, button: 2 }));
    const m2 = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="Project"]'), 3000);
    await new Promise((res) => setTimeout(res, 50));
    const r2 = m2?.getBoundingClientRect();
    check(r, "menu kept inside at the edge", !!r2 && r2.right <= window.innerWidth && r2.bottom <= window.innerHeight && r2.left >= 0 && r2.top >= 0, r2 && [r2.left, r2.top, r2.right, r2.bottom]);
    m2?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    // The sort menu (⋯).
    document.querySelector<HTMLElement>('.phead [aria-label="Sort projects"]')?.click();
    const sm = await until(() => document.querySelector<HTMLElement>('[role=menu][aria-label="Sort projects"]'), 3000);
    const sr = sm?.getBoundingClientRect();
    check(r, "sort menu compact and inside", !!sr && sr.width <= 260 && sr.left >= 0 && sr.right <= window.innerWidth, sr && [sr.left, sr.width]);
    sm?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    r.order = order();
  } finally {
    const now = ((await rex.call(S, "session.list").catch(() => ({ sessions: [] }))).sessions ?? []) as Session[];
    for (const s of now) if (!before.has(s.session_id)) await rex.call(S, "session.destroy", { session_id: s.session_id }).catch(() => {});
    const failed = r.failed?.length ?? 0;
    r.summary = `${Object.keys(r.checks ?? {}).length - failed}/${Object.keys(r.checks ?? {}).length} passed`;
    void joinPath;
  }
}
