// Self-tests for projects (src/lib/projects): REX4W_AUTOTEST=p-all.
// Run by scripts/run-p.ps1 against a throwaway server (REX_PIPE), with a temp
// registry (REX4W_PROJECTS_FILE) and a temp folder tree of fake repositories as
// the scan roots (REX4W_PROJECT_ROOTS: <t>\roots\code;<t>\roots\src):
//   code\p-alpha\.git  code\p-alpha\src  code\p-beta\.git (a file, like a worktree)
//   code\group\p-gamma\.git  code\group\p-gamma\sub  code\plain  code\deep\a\b\.git (too deep)
//   code\p-zeta\.git  code\p-zeta\sub (a session by hand works there)  src\p-delta\.git
// and, with -Wsl, <distro>:/tmp/rex4w-test-p-<pid>/code/w-alpha/.git (REX4W_PROJECT_WSL[_ROOTS]).
// Sessions it makes are named after those folders (or rex4w-test-p-*) and ended at the end.
import { tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { rex, leaves, type Session, type View, type Win } from "./rex";
import { procs } from "./procinfo.svelte";
import { settings } from "./settings.svelte";
import type OpenProject from "./projects/OpenProject.svelte";
import { projects, loadProjects, removeProject, renameProject, ensureHost, saveProjects, assignSessions, projectOf, type Project, type ProjectHost } from "./projects/registry.svelte";
import { loadFolders, sessionDirs, setFoldersForTest } from "./projects/folders.svelte";
import { wsl } from "./progKinds.svelte";
import { panesOf } from "./g/templates.svelte";
import { baseName, isInside, joinPath, linuxToLocal, relPath, samePath, shellOptionsAt, shownPath, wslFromUnc, wslUnc } from "./projects/paths";

export type CtxP = {
  openProject: (server: string, path: string, into?: Project) => Promise<string | undefined>;
  newTab: () => Promise<unknown>;
  split: (direction: "horizontal" | "vertical", options?: Record<string, unknown>) => Promise<unknown>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  sleep: (ms: number) => Promise<unknown>;
  refreshSessions: (server: string) => Promise<void>;
  openSession: (server: string, s: Session) => Promise<void>;
  current: () => { server: string; session_id: string } | null;
  view: () => View | null;
  activeWindow: () => Win | null;
  sessions: () => Record<string, Session[]>;
  dialog: () => OpenProject;
  saveLayout: () => Promise<void>;
  projectHere: () => { project: Project; host: ProjectHost } | null;
};

type Out = Record<string, any>;
const S = "local";

async function until<T>(f: () => T | Promise<T>, ms = 15000, step = 200): Promise<T | undefined> {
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

/** A terminal's working directory, from its processes (the shell's own, not a reported one). */
async function procCwd(sid: string, block: string): Promise<string | undefined> {
  const r = await rex.call(S, "com.superlogical.terminal.process", { session_id: sid, block_id: block, args: {} }).catch(() => null);
  return r?.foreground?.cwd ?? r?.child?.cwd;
}

const write = (sid: string, block: string, data: string) =>
  rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: block, args: { data } });

/** Wait for a new pane's shell to be up (its process known), then a moment for the prompt. */
async function ready(sid: string, block: string) {
  await until(async () => (await procCwd(sid, block)) !== undefined, 15000);
  await new Promise((r) => setTimeout(r, 1200));
}

const blocksOfView = (v: View | null) => (v?.windows ?? []).flatMap((w) => w.layers.flatMap((l) => leaves(l.layout).map((x) => x.block_id)));
const sessionsLabelled = (c: CtxP, label: string) => (c.sessions()[S] ?? []).filter((s) => s.label === label);

export async function autotestP(name: string, out: Out, c: CtxP) {
  const r: Out = {};
  out.p = r;
  const made = new Set<string>();
  try {
    // The user's settings are read (never written) in self-tests: start from the defaults.
    settings["sidebar.view"] = "";
    settings["projects.roots"] = [];
    settings["projects.openKey"] = "Ctrl+Shift+O";
    await tick();
    await loadProjects();
    check(r, "registry starts empty", projects.list.length === 0, projects.list.length);
    r.registryFile = projects.path;
    check(r, "registry is a test file", /rex4w/i.test(projects.path), projects.path);
    check(r, "servers view without projects", !document.querySelector(".view-toggle") && !document.querySelector("[data-project-id]"));

    // ------------------------------------------------------------ scan
    const roots = await invoke<string[]>("rex_projects_default_roots");
    r.roots = roots;
    const [code, src] = roots;
    const alpha = joinPath(code, "p-alpha");
    const beta = joinPath(code, "p-beta");
    const gamma = joinPath(code, "group/p-gamma");
    const delta = joinPath(src, "p-delta");
    const scan = await invoke<{ repos: { name: string; path: string; distro?: string }[]; cached: boolean }>("rex_projects_scan", { server: S, roots: [], refresh: true });
    const names = scan.repos.filter((x) => !x.distro).map((x) => x.name).sort();
    r.scanned = names;
    // WSL: with REX4W_PROJECT_WSL (a distro) and REX4W_PROJECT_WSL_ROOTS, This PC's scan also lists that distro's repositories.
    const wslRepos = scan.repos.filter((x) => x.distro);
    r.wslScanned = wslRepos;
    check(r, "scan finds the fake repos", JSON.stringify(names) === JSON.stringify(["p-alpha", "p-beta", "p-delta", "p-gamma", "p-zeta"]), names);
    check(r, "scan paths", scan.repos.some((x) => samePath(x.path, gamma)), scan.repos);
    const again = await invoke<{ cached: boolean }>("rex_projects_scan", { server: S, roots: [], refresh: false });
    check(r, "scan is cached", again.cached === true);

    // Ctrl+O stays with terminal programs; Ctrl+Shift+O (rebindable, set in memory
    // only) opens the dialog, which lists the repositories and browses folders.
    const isOpen = () => document.querySelector('[role=dialog][aria-label="Open project"]');
    const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
    press({ key: "o", code: "KeyO", ctrlKey: true });
    await c.sleep(400);
    check(r, "Ctrl+O is left to the terminal", !isOpen());
    settings["projects.openKey"] = "Ctrl+Alt+J";
    await tick();
    press({ key: "O", code: "KeyO", ctrlKey: true, shiftKey: true });
    await c.sleep(400);
    check(r, "a rebound key replaces Ctrl+Shift+O", !isOpen());
    press({ key: "j", code: "KeyJ", ctrlKey: true, altKey: true });
    check(r, "the rebound key opens the dialog", !!(await until(() => isOpen(), 3000)));
    const closer = c.dialog() as any;
    if (typeof closer?.close === "function") closer.close();
    else press({ key: "Escape", code: "Escape" });
    await until(() => !isOpen(), 3000);
    settings["projects.openKey"] = "Ctrl+Shift+O";
    await tick();
    press({ key: "O", code: "KeyO", ctrlKey: true, shiftKey: true });
    const dlg = await until(() => isOpen(), 3000);
    check(r, "Ctrl+Shift+O opens the dialog", !!dlg);
    const d = c.dialog();
    const listed = await until(() => d.rows().repos.length >= 4 && d.rows(), 10000);
    check(r, "dialog lists repos", !!listed && !!document.querySelector(`[data-section=repos][data-path="${CSS.escape(alpha)}"]`), listed ?? d.rows());
    await d.browse(code);
    await tick();
    const browsed = d.rows().browse;
    check(r, "dialog browses a folder", browsed.some((p) => samePath(p, alpha)) && browsed.some((p) => samePath(p, joinPath(code, "plain"))), browsed);

    // ------------------------------------------------------------ open
    await d.pick(alpha);
    const sidA = await until(() => c.current()?.session_id, 10000);
    await until(() => c.activeWindow()?.focused_block_id, 10000);
    const bA = c.activeWindow()?.focused_block_id ?? "";
    r.alpha = { sid: sidA, label: c.sessions()[S]?.find((s) => s.session_id === sidA)?.label };
    check(r, "dialog closed", !document.querySelector('[role=dialog][aria-label="Open project"]'));
    check(r, "session named after the folder", r.alpha.label === "p-alpha", r.alpha);
    if (sidA) made.add(sidA);
    const cwdA = await until(() => procCwd(sidA!, bA), 10000);
    check(r, "terminal starts in the project root", !!cwdA && samePath(cwdA, alpha), cwdA);
    const pA = projects.list.find((p) => p.name === "p-alpha");
    check(r, "registered with a link", !!pA && pA.hosts[0]?.server === S && samePath(pA.hosts[0].path, alpha) && pA.hosts[0].session_id === sidA, pA);
    check(r, "project view once there is one", !!(await until(() => document.querySelector('.proj[data-project="p-alpha"]'), 3000)));

    // ------------------------------------------------------------ open again
    await c.openProject(S, beta).then((x) => x && made.add(x));
    const sidA2 = await c.openProject(S, alpha);
    check(r, "opening again focuses the same session", sidA2 === sidA && c.current()?.session_id === sidA, { sidA, sidA2 });
    await c.refreshSessions(S);
    check(r, "no second session", sessionsLabelled(c, "p-alpha").length === 1, sessionsLabelled(c, "p-alpha"));
    // A session made by hand with the folder's name is the project's.
    const byHand = await rex.call(S, "session.create", { label: "p-delta", initial_windows: [{ layout: { block: { flavor: "com.superlogical.terminal.shell" } } }] });
    made.add(byHand.session_id);
    const sidD = await c.openProject(S, delta);
    await c.refreshSessions(S);
    check(r, "found by folder name", sidD === byHand.session_id && sessionsLabelled(c, "p-delta").length === 1, { sidD, byHand: byHand.session_id });
    check(r, "label match is linked", projects.list.find((p) => p.name === "p-delta")?.hosts[0].session_id === byHand.session_id);

    // ------------------------------------------------------------ new tabs and splits
    await c.openProject(S, alpha);
    await until(() => c.current()?.session_id === sidA && c.view()?.session_id === sidA, 5000);
    await ready(sidA!, bA);
    const before = new Set(blocksOfView(c.view()));
    await c.newTab();
    const bT = await until(() => blocksOfView(c.view()).find((b) => !before.has(b)), 8000);
    const cwdT = bT ? await until(() => procCwd(sidA!, bT), 10000) : undefined;
    check(r, "new tab starts in the project root", !!cwdT && samePath(cwdT, alpha), cwdT);
    // A pane inside the project: splits start where it is.
    const inSrc = joinPath(alpha, "src");
    await ready(sidA!, bT!);
    await write(sidA!, bT!, `[Environment]::CurrentDirectory = '${inSrc}'\r`);
    const moved = await until(() => {
      const i = procs.get(S, sidA!, bT!);
      return i?.fg?.cwd && samePath(i.fg.cwd, inSrc);
    }, 10000);
    check(r, "pane moved into src", !!moved, procs.get(S, sidA!, bT!));
    const before2 = new Set(blocksOfView(c.view()));
    await c.split("horizontal");
    const bS = await until(() => blocksOfView(c.view()).find((b) => !before2.has(b)), 8000);
    const cwdS = bS ? await until(() => procCwd(sidA!, bS), 10000) : undefined;
    check(r, "split starts in the focused pane's folder", !!cwdS && samePath(cwdS, inSrc), cwdS);
    // A pane outside the project: splits start at the root.
    await ready(sidA!, bS!);
    await write(sidA!, bS!, `[Environment]::CurrentDirectory = 'C:\\Windows'\r`);
    await until(() => {
      const i = procs.get(S, sidA!, bS!);
      return i?.fg?.cwd && samePath(i.fg.cwd, "C:\\Windows");
    }, 10000);
    const before3 = new Set(blocksOfView(c.view()));
    await c.split("vertical");
    const bS2 = await until(() => blocksOfView(c.view()).find((b) => !before3.has(b)), 8000);
    const cwdS2 = bS2 ? await until(() => procCwd(sidA!, bS2), 10000) : undefined;
    check(r, "split from outside starts at the root", !!cwdS2 && samePath(cwdS2, alpha), cwdS2);

    // ------------------------------------------------------------ sidebar
    const row = () => document.querySelector<HTMLElement>('.proj[data-project="p-alpha"]');
    check(r, "row has a host OS icon", !!row()?.querySelector(".os [data-kind]"));
    check(r, "row tooltip is the path", (row()?.querySelector("button.prow")?.getAttribute("title") ?? "").includes(alpha));
    check(r, "no dot while idle", !row()?.querySelector("[data-status]"));
    const other = await rex.call(S, "session.create", { label: "rex4w-test-p-other", initial_windows: [{ layout: { block: { flavor: "com.superlogical.terminal.shell" } } }] });
    made.add(other.session_id);
    await c.refreshSessions(S);
    await tick();
    const otherRow = await until(() => document.querySelector(`aside li[data-id="${other.session_id}"]`), 3000);
    check(r, "other sessions under Other", !!otherRow && !otherRow.closest(".proj") && !!document.querySelector('[data-other-server="local"]'));
    // An agent in the project's session waits for input.
    await write(sidA!, bA, "$e=[char]27; Write-Host -NoNewline ($e+']7501;state=blocked:app=claude'+$e+'\\')\r");
    const dot = await until(() => row()?.querySelector<HTMLElement>("[data-status]")?.dataset.status, 10000);
    check(r, "status dot when an agent waits", dot === "waiting", dot);

    // ------------------------------------------------------------ several hosts
    const pG = ensureHost(S, gamma).project;
    await saveProjects();
    ensureHost(S, joinPath(src, "p-delta2"), pG);
    await tick();
    // Its hosts show when the project is opened up (chevron).
    document.querySelector<HTMLElement>('.proj[data-project="p-gamma"] .proj-chev')?.click();
    await tick();
    check(r, "a project on several hosts lists them", document.querySelectorAll('.proj[data-project="p-gamma"] .hosts > li').length === 2);
    pG.hosts.splice(1, 1);
    await saveProjects();

    // ------------------------------------------------------------ layout
    const sidG = await c.openProject(S, gamma);
    if (sidG) made.add(sidG);
    const bG = await until(() => (c.view()?.session_id === sidG ? c.activeWindow()?.focused_block_id : undefined), 8000);
    await ready(sidG!, bG!);
    const sub = joinPath(gamma, "sub");
    await write(sidG!, bG!, `[Environment]::CurrentDirectory = '${sub}'\r`);
    await until(() => samePath(procs.get(S, sidG!, bG!)?.fg?.cwd ?? "", sub), 10000);
    const before4 = new Set(blocksOfView(c.view()));
    await c.split("horizontal");
    const bG2 = await until(() => blocksOfView(c.view()).find((b) => !before4.has(b)), 8000);
    // One pane at the root, one in sub.
    await ready(sidG!, bG2!);
    await write(sidG!, bG2!, `[Environment]::CurrentDirectory = '${gamma}'\r`);
    await until(() => samePath(procs.get(S, sidG!, bG2!)?.fg?.cwd ?? "", gamma), 10000);
    await until(() => c.projectHere()?.project.name === "p-gamma", 3000);
    await c.saveLayout();
    const saved = projects.list.find((p) => p.name === "p-gamma")?.layout;
    const cwds = saved ? saved.windows.flatMap((w) => panesOf(w.layout).map((p) => p.cwd)) : [];
    r.layoutCwds = cwds;
    check(r, "layout saved relative to the project", JSON.stringify([...cwds].sort()) === JSON.stringify([".", "./sub"]), cwds);
    await rex.call(S, "session.destroy", { session_id: sidG });
    made.delete(sidG!);
    await c.refreshSessions(S);
    const sidG2 = await c.openProject(S, gamma);
    if (sidG2) made.add(sidG2);
    const v2 = await until(() => (c.view()?.session_id === sidG2 && blocksOfView(c.view()).length === 2 ? c.view() : null), 8000);
    const blocksG = blocksOfView(v2 ?? null);
    const cwdsG = await Promise.all(blocksG.map((b) => until(() => procCwd(sidG2!, b), 10000)));
    r.layoutReopened = { sid: sidG2, cwds: cwdsG };
    const want = cwds.map((x) => (x === "." ? gamma : joinPath(gamma, x!.slice(2))));
    check(r, "saved layout re-applied on recreate", sidG2 !== sidG && blocksG.length === 2 && want.every((w) => cwdsG.some((x) => x && samePath(x, w))), { want, cwdsG });

    // ------------------------------------------------------------ grouping by folder
    // A session with another name whose terminal works in a project's folder is that project's.
    const zeta = joinPath(code, "p-zeta");
    ensureHost(S, zeta);
    await saveProjects();
    const byFolder = await rex.call(S, "session.create", {
      label: "rex4w-test-p-byfolder",
      initial_windows: [{ layout: { block: { flavor: "com.superlogical.terminal.shell", options: { cwd: joinPath(zeta, "sub") } } } }],
    });
    made.add(byFolder.session_id);
    await c.refreshSessions(S);
    const zetaOf = await until(async () => {
      await loadFolders(S, "local", c.sessions()[S] ?? [], [byFolder.session_id]);
      return projectOf(S, byFolder.session_id, c.sessions()[S] ?? [])?.project.name;
    }, 10000, 500);
    check(r, "session in a project folder is the project's", zetaOf === "p-zeta", { zetaOf, dirs: sessionDirs(S, byFolder.session_id) });
    await tick();
    // Its only row is the project's (which carries the session's id), none under Other.
    const zetaRows = [...document.querySelectorAll<HTMLElement>(`aside li[data-id="${byFolder.session_id}"]`)];
    check(r, "...and not under Other", zetaRows.length > 0 && zetaRows.every((x) => x.closest('.proj[data-project="p-zeta"]')), zetaRows.map((x) => x.className));
    const sidZ = await c.openProject(S, zeta);
    check(r, "opening it focuses that session", sidZ === byFolder.session_id, { sidZ, want: byFolder.session_id });
    check(r, "...and links it", projects.list.find((p) => p.name === "p-zeta")?.hosts[0].session_id === byFolder.session_id);

    // Pure: links first, then names, then folders (deepest project folder, most terminals).
    {
      const saved = projects.list.splice(0);
      projects.list.push(
        { id: "t1", name: "outer", hosts: [{ server: "x", path: "C:\\w" }] },
        { id: "t2", name: "inner", hosts: [{ server: "x", path: "C:\\w\\inner" }] },
        { id: "t3", name: "wslp", hosts: [{ server: "x", path: "\\\\wsl.localhost\\Debian\\home\\u\\wp" }] },
        { id: "t4", name: "named", hosts: [{ server: "x", path: "C:\\elsewhere\\named" }] },
      );
      const ss: Session[] = ["a", "b", "c", "d", "named"].map((l) => ({ session_id: `s-${l}`, label: l }));
      const dirs: Record<string, string[]> = {
        "s-a": ["c:\\W\\inner\\src", "C:\\w"],
        "s-b": ["C:\\w\\docs"],
        "s-c": ["\\\\wsl$\\Debian\\home\\u\\wp\\lib"],
        "s-d": ["C:\\other"],
        "s-named": ["C:\\w\\inner"],
      };
      const a = assignSessions("x", ss, (sid) => dirs[sid] ?? []);
      const got = Object.fromEntries([...a].map(([k, s]) => [k.split("|")[1], s.label]));
      projects.list.splice(0, projects.list.length, ...saved);
      r.assign = got;
      check(r, "assignment rules", JSON.stringify(got) === JSON.stringify({ "c:\\elsewhere\\named": "named", "c:\\w\\inner": "a", "c:\\w": "b", "\\\\wsl.localhost\\debian\\home\\u\\wp": "c" }), got);
      // A WSL shell on This PC: only the Linux folder it reported counts.
      const wslProc = { pid: 7, user_id: 0, name: "wsl.exe" };
      setFoldersForTest("x", "local", "s-w", { b1: { fg: wslProc, child: wslProc, pwd: { path: "/home/u/wp", pid: 7 } }, b2: { fg: { ...wslProc, cwd: "C:\\Users\\u" }, child: wslProc } });
      wsl.byBlock.b1 = "Debian";
      r.wslDirs = sessionDirs("x", "s-w");
      check(r, "WSL pane folders as This PC sees them", JSON.stringify(r.wslDirs) === JSON.stringify(["\\\\wsl.localhost\\Debian\\home\\u\\wp"]), r.wslDirs);
      delete wsl.byBlock.b1;
    }

    // ------------------------------------------------------------ typed paths
    const resolve = (server: string, path: string) => invoke<string>("rex_projects_resolve", { server, path }).catch((e) => `error: ${e}`);
    const typed = [await resolve(S, "/mnt/c/Windows"), await resolve(S, "\\\\wsl$\\Debian\\tmp"), await resolve(S, "C:\\x")];
    r.typed = typed;
    check(r, "typed paths on This PC", JSON.stringify(typed) === JSON.stringify(["C:\\Windows", "\\\\wsl.localhost\\Debian\\tmp", "C:\\x"]), typed);

    // ------------------------------------------------------------ WSL project on This PC
    if (wslRepos.length) {
      r.wslRan = true;
      const w = wslRepos.find((x) => x.name === "w-alpha");
      const wu = w && wslFromUnc(w.path);
      check(r, "WSL repo listed as a \\\\wsl.localhost folder", !!wu && wu.path.endsWith("/w-alpha") && w!.distro === wu.distro, wslRepos);
      if (w && wu) {
        // Typed as a Linux path: it becomes that distro's folder (REX4W_PROJECT_WSL is the default distro in tests).
        const lin = await resolve(S, wu.path);
        check(r, "typed Linux path is a WSL folder", samePath(lin, w.path), lin);
        const sidW = await c.openProject(S, wu.path);
        if (sidW) made.add(sidW);
        const pW = projects.list.find((p) => p.name === "w-alpha");
        check(r, "WSL project registered with its \\\\wsl.localhost path", !!pW && samePath(pW.hosts[0].path, w.path), pW?.hosts);
        const bW = await until(() => (c.view()?.session_id === sidW ? c.activeWindow()?.focused_block_id : undefined), 8000);
        const kidW = bW ? await until(async () => (await rex.call(S, "com.superlogical.terminal.process", { session_id: sidW, block_id: bW, args: {} }).catch(() => null))?.child?.name, 10000) : undefined;
        check(r, "WSL project's terminal is wsl.exe", /^wsl/i.test(kidW ?? ""), kidW);
        // Its shell reports where it is (OSC 7, as most prompts do). Nothing is typed into it, so the distro's shell history stays as it was.
        if (bW) {
          const pwdW = await until(async () => (await rex.call(S, "com.superlogical.terminal.pwd", { session_id: sidW, block_id: bW, args: {} }).catch(() => null))?.pwd, 10000);
          r.wslPwd = pwdW;
          check(r, "WSL shell starts in the project", typeof pwdW === "string" && pwdW.endsWith(wu.path), pwdW);
          await loadFolders(S, "local", c.sessions()[S] ?? [], [sidW!]);
          const dW = sessionDirs(S, sidW!);
          check(r, "WSL session's folder maps to the project", dW.some((x) => isInside(x, w.path)), dW);
          // A session by hand in that WSL folder, under another name, joins it once the link is gone.
          pW!.hosts[0].session_id = undefined;
          await rex.call(S, "session.destroy", { session_id: sidW });
          made.delete(sidW!);
          const hand = await rex.call(S, "session.create", {
            label: "rex4w-test-p-wslhand",
            initial_windows: [{ layout: { block: { flavor: "com.superlogical.terminal.shell", options: { shell: "none", command: ["wsl.exe", "-d", wu.distro, "--cd", wu.path] } } } }],
          });
          made.add(hand.session_id);
          await c.refreshSessions(S);
          const joined = await until(async () => {
            await loadFolders(S, "local", c.sessions()[S] ?? [], [hand.session_id]);
            return projectOf(S, hand.session_id, c.sessions()[S] ?? [])?.project.name;
          }, 12000, 600);
          check(r, "WSL session by hand joins the project", joined === "w-alpha", { joined, dirs: sessionDirs(S, hand.session_id) });
        }
      }
    } else r.wslRan = false;

    // ------------------------------------------------------------ remove, rename, round trip
    await removeProject(pA!.id);
    await c.refreshSessions(S);
    await tick();
    const still = (await rex.call(S, "session.list")).sessions.find((s: Session) => s.session_id === sidA);
    check(r, "remove keeps the session", !!still && still.label === "p-alpha", still);
    check(r, "removed project is gone", !projects.list.some((p) => p.name === "p-alpha"));
    const movedRow = await until(() => document.querySelector(`aside li[data-id="${sidA}"]`), 3000);
    check(r, "its session moves to Other", !!movedRow && !movedRow.closest(".proj"));
    const pB = projects.list.find((p) => p.name === "p-beta")!;
    await renameProject(pB.id, "Beta renamed");
    const mem = snap();
    const file = await invoke<{ projects: unknown[] }>("rex_projects_load");
    check(r, "registry round-trips", canon(file.projects) === mem, { file: file.projects, mem: JSON.parse(mem) });
    await loadProjects(true);
    check(r, "reload keeps it", snap() === mem);
    const betaSession = (await rex.call(S, "session.list")).sessions.find((s: Session) => s.label === "p-beta");
    check(r, "rename doesn't rename the session", !!betaSession);
    if (betaSession) made.add(betaSession.session_id);
    const shown = await invoke<string>("rex_projects_reveal", { server: S, path: beta });
    check(r, "reveal (printed in tests)", samePath(shown, beta), shown);

    // ------------------------------------------------------------ paths
    const pure = {
      base: [baseName("C:\\x\\proj\\"), baseName("/home/u/proj"), baseName("\\\\wsl.localhost\\Debian\\home\\u\\w")],
      inside: [isInside("c:\\X\\proj\\src", "C:\\x\\Proj"), isInside("C:\\x\\project2", "C:\\x\\proj"), isInside("/a/b", "/a"), isInside("/ab", "/a")],
      rel: [relPath("C:\\x\\proj\\a\\b", "C:\\x\\proj"), relPath("/a", "/a"), relPath("/b", "/a")],
      join: [joinPath("C:\\x", "a/b"), joinPath("/a/", "b"), joinPath("C:\\x", "")],
      wsl: [wslFromUnc("\\\\wsl.localhost\\Debian\\home\\u\\proj"), wslFromUnc("\\\\wsl$\\Ubuntu"), wslFromUnc("C:\\x")],
      shell: shellOptionsAt("\\\\wsl.localhost\\Debian\\home\\u\\proj"),
      unc: [wslUnc("Debian", "/home/u/p/"), wslUnc("Debian", "/")],
      toLocal: [linuxToLocal("/mnt/c/x/y"), linuxToLocal("/mnt/d"), linuxToLocal("/home/u", "Debian"), linuxToLocal("/home/u"), linuxToLocal("C:\\x")],
      shown: [shownPath("\\\\wsl.localhost\\Debian\\home\\u"), shownPath("C:\\x")],
      wslSame: samePath("\\\\wsl$\\Debian\\home\\u", "\\\\WSL.localhost\\Debian\\home\\u\\"),
    };
    r.pure = pure;
    check(
      r,
      "path helpers",
      JSON.stringify(pure) ===
        JSON.stringify({
          base: ["proj", "proj", "w"],
          inside: [true, false, true, false],
          rel: ["a/b", "", null],
          join: ["C:\\x\\a\\b", "/a/b", "C:\\x"],
          wsl: [{ distro: "Debian", path: "/home/u/proj" }, { distro: "Ubuntu", path: "/" }, null],
          shell: { shell: "none", command: ["wsl.exe", "-d", "Debian", "--cd", "/home/u/proj"], wslDistro: "Debian" },
          unc: ["\\\\wsl.localhost\\Debian\\home\\u\\p", "\\\\wsl.localhost\\Debian"],
          toLocal: ["C:\\x\\y", "D:\\", "\\\\wsl.localhost\\Debian\\home\\u", null, null],
          shown: [{ text: "/home/u", distro: "Debian" }, { text: "C:\\x" }],
          wslSame: true,
        }),
      pure,
    );
    r.sidebarView = settings["sidebar.view"];
    r.pass = !r.failed?.length;
  } finally {
    for (const sid of made) await rex.call(S, "session.destroy", { session_id: sid }).catch(() => {});
    out.name = name;
  }
}

/** JSON with sorted keys (the Rust side writes keys in its own order). */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as any)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canon((v as any)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}
const snap = () => canon(JSON.parse(JSON.stringify(projects.list)));
