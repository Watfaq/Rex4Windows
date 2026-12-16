// Self-test for new sessions in a worktree of their own (worktree.rs, WorktreeDialog,
// +page newProjectSession): REX4W_AUTOTEST=wt-all, run by `scripts\run-wt.ps1` (a throwaway
// server, a temp registry, and real git repositories it makes: one on This PC and, if
// Debian runs, one in its /tmp, each cloned from a bare origin and with uncommitted changes
// in the main checkout). Nothing is typed into a shell; sessions it makes are ended.
import { tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { rex, type Session } from "./rex";
import { settings, setSetting } from "./settings.svelte";
import { projects, worktreeOf } from "./projects/registry.svelte";
import { joinPath } from "./projects/paths";
import { wsl } from "./progKinds.svelte";
import { pickNew, programsIn, ranAsProgram, startStandIn } from "./autotestAgent";

type Out = Record<string, any>;
const S = "local";
export type CtxWT = {
  openProject: (server: string, path: string) => Promise<string | undefined>;
  endSession: (t: { server: string; session_id: string }, ask: boolean) => Promise<void>;
  refreshSessions: (server: string) => Promise<void>;
  current: () => { server: string; session_id: string } | null;
  sessions: () => Record<string, Session[]>;
  timings: () => Record<string, number>;
};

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
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const row = (name: string) => q(`li.proj[data-project="${name}"]`);
type Status = { repo: boolean; branch?: string; entries?: { path: string }[] };
const status = (path: string) => invoke<Status>("rex_git_status", { server: S, path });
const setInput = (el: HTMLInputElement | null, v: string) => {
  if (!el) return;
  el.value = v;
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

async function one(r: Out, tag: string, path: string, c: CtxWT) {
  const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop()!;
  const sid0 = await c.openProject(S, path);
  check(r, `${tag}: main session opened`, !!sid0);
  const plus = () => row(name)?.querySelector<HTMLElement>("[data-new-session]");
  /** "+", then a choice in its menu. */
  const plusPick = async (where: string, program: string) => {
    plus()?.click();
    const m = await until(() => q('[role=menu][aria-label="New session"]'), 5000);
    pickNew(m, where, program);
  };
  /** The project's menu > New session in a worktree…: the dialog. */
  const dialogPick = async () => {
    row(name)?.querySelector<HTMLElement>("button.prow")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const m = await until(() => q('[role=menu][aria-label="Project"]'), 5000);
    [...(m?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])].find((x) => x.textContent?.trim().startsWith("New session in a worktree"))?.click();
  };
  // Project menu > New session in a worktree…: the dialog, with a name and origin's default branch.
  const d0 = performance.now();
  await dialogPick();
  const dlg = await until(() => q("[data-wt-dialog]"), 10000, 20);
  const dialogMs = Math.round(performance.now() - d0);
  check(r, `${tag}: + asks for a worktree`, !!dlg);
  const nameIn = q<HTMLInputElement>("[data-wt-name]");
  check(r, `${tag}: name suggested`, nameIn?.value === "task-1", nameIn?.value);
  check(r, `${tag}: branch follows the name`, q<HTMLInputElement>("[data-wt-branch]")?.value === "task-1");
  check(r, `${tag}: can start from origin/main`, !!dlg?.textContent?.includes("origin/main"), dlg?.textContent);
  const c0 = performance.now();
  q("[data-wt-create]")?.click();
  const wtSid = await until(() => {
    const s = c.current();
    return s && s.session_id !== sid0 && worktreeOf(S, s.session_id) ? s.session_id : undefined;
  }, 30000);
  const wt = wtSid ? worktreeOf(S, wtSid)?.wt : undefined;
  (r.dialogTimings ??= {})[tag] = { dialogMs, createMs: Math.round(performance.now() - c0) };
  check(r, `${tag}: a session in the worktree`, !!wt && /[\\/]\.claude[\\/]worktrees[\\/]task-1$/.test(wt.path) && wt.branch === "task-1", { wt, err: q("[data-wt-error]")?.textContent });
  const label = (c.sessions()[S] ?? []).find((s) => s.session_id === wtSid)?.label;
  check(r, `${tag}: named after the worktree`, label === `${name}-task-1`, label);
  if (wt) {
    const st = await status(wt.path);
    check(r, `${tag}: worktree on its branch, clean`, st.repo && st.branch === "task-1" && !(st.entries ?? []).length, st);
    const main = await status(path);
    check(r, `${tag}: main checkout keeps its branch and changes`, main.branch === "main" && (main.entries ?? []).some((e) => e.path === "README.md"), main);
    // The project's sessions (expanded) show the branch.
    if (!row(name)?.querySelector(".sessions")) row(name)?.querySelector<HTMLElement>(".proj-chev")?.click();
    await tick();
    const chip = await until(() => q(`[data-session-branch="task-1"]`), 5000);
    check(r, `${tag}: session row shows the branch`, !!chip);
  }
  // A branch that exists: said in the dialog, nothing made.
  await dialogPick();
  await until(() => q("[data-wt-dialog]"), 8000);
  check(r, `${tag}: next name`, q<HTMLInputElement>("[data-wt-name]")?.value === "task-2", q<HTMLInputElement>("[data-wt-name]")?.value);
  setInput(q("[data-wt-branch]"), "task-1");
  await tick();
  q("[data-wt-create]")?.click();
  const err = await until(() => q("[data-wt-error]")?.textContent, 15000);
  check(r, `${tag}: an existing branch is refused`, /already exists/.test(err ?? ""), err);
  // From the current HEAD, a branch name of its own.
  setInput(q("[data-wt-branch]"), "feat/x");
  const cur = [...document.querySelectorAll<HTMLElement>("[data-wt-dialog] button")].find((b) => /Current/.test(b.textContent ?? ""));
  cur?.click();
  await tick();
  const before2 = { branch: q<HTMLInputElement>("[data-wt-branch]")?.value, cur: cur?.outerHTML.slice(0, 200), create: q("[data-wt-create]")?.outerHTML.slice(0, 200) };
  q("[data-wt-create]")?.click();
  const wt2Sid = await until(() => {
    const s = c.current();
    return s && worktreeOf(S, s.session_id)?.wt.name === "task-2" ? s.session_id : undefined;
  }, 30000);
  const wt2 = wt2Sid ? worktreeOf(S, wt2Sid)?.wt : undefined;
  check(r, `${tag}: from HEAD, its own branch name`, wt2?.branch === "feat/x", { wt2, err: q("[data-wt-error]")?.textContent, before2 });
  if (q("[data-wt-dialog]")) (q("[data-wt-dialog]")?.closest(".dialog")?.querySelector("footer button:not([data-wt-create]):not([data-wt-main])") as HTMLElement | null)?.click();
  await tick();
  // Shift+click: the main checkout, no dialog.
  const nBefore = (c.sessions()[S] ?? []).length;
  plus()?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
  await until(() => (c.sessions()[S] ?? []).length > nBefore, 10000);
  const mainSid = c.current()?.session_id;
  check(r, `${tag}: Shift+click makes a session in the main checkout`, !q("[data-wt-dialog]") && !!mainSid && !worktreeOf(S, mainSid) && mainSid !== sid0, { mainSid });

  // + > New worktree · Terminal: no questions, a row at once, git in the background.
  const t0 = performance.now();
  await plusPick("worktree", "terminal");
  const shown = await until(() => q("[data-new-pending]"), 2000, 20);
  const shownMs = Math.round(performance.now() - t0);
  check(r, `${tag}: + > New worktree shows a row at once`, !!shown && shownMs < 500, shownMs);
  check(r, `${tag}: …and asks nothing`, !q("[data-wt-dialog]"));
  const qSid = await until(() => {
    const s = c.current();
    return s && worktreeOf(S, s.session_id)?.wt.name === "task-3" ? s.session_id : undefined;
  }, 30000);
  const qWt = qSid ? worktreeOf(S, qSid)?.wt : undefined;
  check(r, `${tag}: …a session in worktree task-3 on branch task-3`, qWt?.branch === "task-3" && /[\\/]\.claude[\\/]worktrees[\\/]task-3$/.test(qWt.path), qWt);
  await until(() => !q("[data-new-pending]"), 5000);
  check(r, `${tag}: …the row goes when it's there`, !q("[data-new-pending]"));
  (r.timings ??= {})[tag] = { ...c.timings(), shownMs };

  // New tab (Ctrl+Shift+N) in the worktree session: its menu offers a new worktree, made in the background, opened as a tab.
  if (qSid && qWt) {
    const wins = async () => ((await rex.call<any>(S, "session.view", { session_id: qSid }).catch(() => null))?.windows ?? []).length as number;
    const n0 = await wins();
    // The pane reports no folder yet in a test: the project's (the worktree) is used.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "N", code: "KeyN", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", code: "ControlLeft", bubbles: true }));
    const tm = await until(() => q('[role=menu][aria-label="New tab"]'), 5000);
    await until(() => !tm?.querySelector<HTMLButtonElement>('[data-new-where="worktree"]')?.disabled, 3000);
    const items = [...(tm?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const wtBtn = tm?.querySelector<HTMLButtonElement>('[data-new-where="worktree"]');
    check(r, `${tag}: new-tab menu in a repository offers a new worktree, and Terminal, Claude or Codex`, !!wtBtn && !wtBtn.disabled && programsIn(tm) === "Terminal|Claude|Codex", { items: items.map((x) => x.textContent?.trim()), at: (window as any).__rexNewTabDir });
    wtBtn?.click();
    items[0]?.click();
    const pend = await until(() => q("[data-tab-pending]"), 2000, 20);
    check(r, `${tag}: …shown while it is made`, !!pend);
    await until(async () => (await wins()) === n0 + 1, 30000);
    const p4 = qWt.path.replace(/task-3$/, "task-4");
    const st = await invoke<{ exists: boolean }>("rex_worktree_state", { server: S, path: p4, branch: "task-4" }).catch(() => ({ exists: false }));
    check(r, `${tag}: …a tab in worktree task-4 in the same session`, (await wins()) === n0 + 1 && st.exists && c.current()?.session_id === qSid, { n: await wins(), st });
    check(r, `${tag}: …and the choice is remembered`, settings["tabs.newKind"] === "worktree:terminal");
    // Codex, in the current folder: the tab's own program, not typed; a shell after it.
    const inWsl = tag === "WSL";
    const cx = await startStandIn(
      S,
      async () => {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "N", code: "KeyN", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", code: "ControlLeft", bubbles: true }));
        pickNew(await until(() => q('[role=menu][aria-label="New tab"]'), 5000), "here", "codex");
      },
      inWsl ? /\S/ : /PS [^\n]*> *\s*$/,
    );
    check(r, `${tag}: new tab with Codex starts it as the tab's program, then a shell`, ranAsProgram(cx, inWsl ? /^wsl\.exe$/ : /^(pwsh|powershell)\.exe$/), cx);
    if (inWsl) check(r, `${tag}: …known as a pane of its distro`, !!cx.block && cx.command?.[2] === wsl.byBlock[cx.block], cx.block && wsl.byBlock[cx.block]);
    setSetting("tabs.newKind", "here:terminal");
  }

  // Ending a clean worktree session: offered, and removed with its branch.
  if (wtSid && wt) {
    await c.endSession({ server: S, session_id: wtSid }, false);
    const ask = await until(() => q("[data-wt-gone]"), 15000);
    check(r, `${tag}: ending a clean one offers to remove it`, ask?.getAttribute("data-wt-gone") === "task-1");
    q("[data-wt-remove]")?.click();
    const gone = await until(async () => {
      const s = await invoke<{ exists: boolean }>("rex_worktree_state", { server: S, path: wt.path, branch: wt.branch }).catch(() => ({ exists: false }));
      return !s.exists;
    }, 15000);
    const info = await invoke<{ name: string }>("rex_worktree_info", { server: S, path });
    check(r, `${tag}: removed, with its branch`, !!gone && info.name === "task-1" && !worktreeOf(S, wtSid), info);
  }
  // Ending one with uncommitted work: kept, not offered.
  if (wt2Sid && wt2) {
    await invoke("rex_file_write", { server: S, path: joinPath(wt2.path, "work.txt"), text: "unsaved work\n", bom: false, expect: null, force: true });
    await c.endSession({ server: S, session_id: wt2Sid }, false);
    await new Promise((ok) => setTimeout(ok, 2500));
    const st = await invoke<{ exists: boolean; dirty: boolean; safe: boolean }>("rex_worktree_state", { server: S, path: wt2.path, branch: wt2.branch });
    check(r, `${tag}: uncommitted work is kept, not offered`, !q("[data-wt-gone]") && st.exists && st.dirty && !st.safe, st);
    // Even asked directly, removing it is refused.
    const refused = await invoke("rex_worktree_remove", { server: S, path: wt2.path, branch: wt2.branch }).then(() => false, () => true);
    check(r, `${tag}: removing it is refused`, refused);
  }
}

export async function autotestWT(name: string, out: Out, c: CtxWT) {
  const r: Out = {};
  out.wt = r;
  out.name = name;
  const before = new Set(((await rex.call(S, "session.list").catch(() => ({ sessions: [] }))).sessions ?? []).map((s: Session) => s.session_id));
  try {
    settings["sidebar.view"] = "projects";
    setSetting("projects.worktree", true);
    const scan = await invoke<{ repos: { name: string; path: string; distro?: string }[] }>("rex_projects_scan", { server: S, roots: [], refresh: true });
    const local = scan.repos.find((x) => x.name === "wt-local" && !x.distro);
    check(r, "temp repository found", !!local, scan.repos);
    if (local) await one(r, "This PC", local.path, c);
    const w = scan.repos.find((x) => x.name === "wt-wsl" && x.distro);
    r.wslRan = !!w;
    if (w) await one(r, "WSL", w.path, c);
    // + with Claude: the new session's first terminal runs it.
    for (const [p, name, exe, prompt] of [[local, "wt-local", /^(pwsh|powershell)\.exe$/, /PS [^\n]*> *\s*$/], [w, "wt-wsl", /^wsl\.exe$/, /\S/]] as const) {
      if (!p) continue;
      for (const where of ["main", "worktree"]) {
        const cl = await startStandIn(
          S,
          async () => {
            row(name)?.querySelector<HTMLElement>("[data-new-session]")?.click();
            pickNew(await until(() => q('[role=menu][aria-label="New session"]'), 5000), where, "claude");
          },
          prompt,
        );
        check(r, `${name}: + with Claude (${where}) starts it as the session's program, then a shell`, ranAsProgram(cl, exe), cl);
        await until(() => !q("[data-new-pending]"), 5000);
      }
    }
    setSetting("projects.newKind", "worktree:terminal");
    // + > Main checkout: no dialog, a session in the main checkout.
    setSetting("projects.worktree", false);
    if (local) {
      const n = (c.sessions()[S] ?? []).length;
      row("wt-local")?.querySelector<HTMLElement>("[data-new-session]")?.click();
      const m = await until(() => q('[role=menu][aria-label="New session"]'), 5000);
      const items = [...(m?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
      const places = [...(m?.querySelectorAll<HTMLElement>("[data-new-where]") ?? [])];
      check(r, "+ menu: worktree or main checkout, then Terminal, Claude or Codex", places.map((x) => x.textContent?.trim()).join("|") === "New worktree|Main checkout" && programsIn(m) === "Terminal|Claude|Codex", { places: places.map((x) => x.textContent?.trim()), items: items.map((x) => x.textContent?.trim()) });
      check(r, "+ menu: the last choice has the focus", document.activeElement === items[0] && places[0]?.getAttribute("aria-checked") === "true");
      places[1]?.click();
      items[0]?.click();
      await until(() => (c.sessions()[S] ?? []).length > n, 10000);
      check(r, "+ menu > Main checkout: a session in the main checkout", !q("[data-wt-dialog]") && !worktreeOf(S, c.current()?.session_id ?? ""));
      check(r, "+ menu remembers the choice", settings["projects.newKind"] === "main:terminal");
      setSetting("projects.newKind", "worktree:terminal");
    }
    r.registry = projects.list.map((p) => ({ name: p.name, wts: p.hosts.flatMap((h) => h.worktrees ?? []).length }));
  } catch (e) {
    r.error = `${e}`;
  } finally {
    setSetting("projects.worktree", true);
    await c.refreshSessions(S).catch(() => {});
    const now = ((await rex.call(S, "session.list").catch(() => ({ sessions: [] }))).sessions ?? []) as Session[];
    for (const s of now) if (!before.has(s.session_id)) await rex.call(S, "session.destroy", { session_id: s.session_id }).catch(() => {});
  }
  const checks = Object.values(r.checks ?? {});
  r.summary = `${checks.filter(Boolean).length}/${checks.length} passed`;
}
