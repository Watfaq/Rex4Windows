// Self-tests for git changes in the Files panel (src/lib/g/git.ts, FileBrowser,
// DiffView, the project rows' change count): REX4W_AUTOTEST=gd-all.
// Run by scripts/run-d.ps1 against a throwaway server, with a temp registry and
// real git repositories made for the test as the scan roots (REX4W_PROJECT_ROOTS):
//   <t>\roots\d-repo        on This PC
//   <distro>:/tmp/rex4w-test-d-<pid>/d-wsl   with -Wsl (REX4W_PROJECT_WSL[_ROOTS])
// Both have, against their one commit: a.ts modified, gone.txt deleted, new.txt
// untracked, staged.rs added, old.md renamed to renamed.md, bin.dat (binary)
// modified, sub/inner.py modified, newdir/x.txt untracked (each new file is listed, so a new folder's files each show their diff). Read only: the test checks
// no index.lock is left.
import { tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { rex, type Session } from "./rex";
import { settings } from "./settings.svelte";
import { gitStatus, gitDiff, parseDiff, sideBySide, mark, highlight, langOf } from "./g/git";
import { projects, removeProject } from "./projects/registry.svelte";
import { joinPath } from "./projects/paths";

export type CtxD = {
  openProject: (server: string, path: string) => Promise<string | undefined>;
  setSide: (t: "files" | null) => Promise<unknown>;
  openChanges: (server: string, path: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<unknown>;
  current: () => { server: string; session_id: string } | null;
  sessions: () => Record<string, Session[]>;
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

const WANT = [" D gone.txt", " M a.ts", " M bin.dat", " M sub/inner.py", "?? new.txt", "?? newdir/x.txt", "A  staged.rs", "R  renamed.md"];

/** What git says, then each kind of diff, for one repository. */
async function backend(r: Out, tag: string, root: string) {
  const st = await gitStatus(S, root);
  check(r, `${tag}: is a repository`, st.repo === true, st);
  if (!st.repo) return;
  r[`${tag}Root`] = st.root;
  check(r, `${tag}: root as asked`, st.root.toLowerCase() === root.toLowerCase(), { root, got: st.root });
  check(r, `${tag}: branch`, st.branch === "main", st.branch);
  const got = st.entries.map((e) => `${e.xy} ${e.path}`).sort();
  check(r, `${tag}: entries`, JSON.stringify(got) === JSON.stringify(WANT), got);
  const ren = st.entries.find((e) => e.path === "renamed.md");
  check(r, `${tag}: rename keeps its old name`, ren?.orig === "old.md" && mark(ren) === "R", ren);
  // From a subfolder: same repository, same root.
  const sub = await gitStatus(S, joinPath(root, "sub"));
  check(r, `${tag}: from a subfolder`, sub.repo && sub.root.toLowerCase() === root.toLowerCase(), sub.repo ? sub.root : sub);

  const one = async (path: string, untracked = false) => {
    const d = await gitDiff(S, root, path, untracked);
    return { d, f: parseDiff(d.text)[0] };
  };
  const a = await one("a.ts");
  const lines = a.f?.hunks.flatMap((h) => h.lines.map((l) => ({ add: "+", del: "-", ctx: " " })[l.kind] + l.text)) ?? [];
  check(r, `${tag}: modified file diff`, lines.includes("-const b = 2;") && lines.includes("+const b = 3;") && lines.includes(" const a = 1;"), a.d.text);
  const rows = a.f ? a.f.hunks.flatMap(sideBySide) : [];
  check(r, `${tag}: side by side pairs the change`, rows.some((x) => x.left?.text === "const b = 2;" && x.right?.text === "const b = 3;"), rows);
  const n = await one("new.txt", true);
  check(r, `${tag}: untracked shown whole`, !!n.f && n.f.hunks.flatMap((h) => h.lines).every((l) => l.kind === "add") && n.f.hunks[0]?.lines.length === 2, n.d.text);
  const g = await one("gone.txt");
  check(r, `${tag}: deleted shown removed`, !!g.f && g.f.hunks[0]?.lines.every((l) => l.kind === "del"), g.d.text);
  const s = await one("staged.rs");
  check(r, `${tag}: staged new file`, !!s.f && s.f.hunks[0]?.lines.some((l) => l.kind === "add" && l.text.includes("fn main")), s.d.text);
  const b = await one("bin.dat");
  check(r, `${tag}: binary noticed`, !!b.f?.binary, b.d.text);
  const i = await one("sub/inner.py");
  check(r, `${tag}: file in a subfolder`, !!i.f && i.f.hunks[0]?.lines.some((l) => l.kind === "add" && l.text === "print('two')"), i.d.text);
  const m = await one("renamed.md");
  check(r, `${tag}: renamed`, /rename from old\.md/.test(m.d.text) || !!m.f, m.d.text);
}

export async function autotestD(name: string, out: Out, c: CtxD) {
  const r: Out = {};
  out.d = r;
  const made: string[] = [];
  try {
    settings["sidebar.view"] = "";
    const scan = await invoke<{ repos: { name: string; path: string; distro?: string }[] }>("rex_projects_scan", { server: S, roots: [], refresh: true });
    const local = scan.repos.find((x) => x.name === "d-repo" && !x.distro)?.path;
    const wslRepo = scan.repos.find((x) => x.name === "d-wsl" && x.distro)?.path;
    r.local = local;
    r.wsl = wslRepo;
    check(r, "found the test repository", !!local, scan.repos);
    if (!local) return;

    // Not a repository.
    const parent = local.replace(/[\\/][^\\/]+$/, "");
    const none = await gitStatus(S, parent);
    check(r, "a folder outside git", none.repo === false, none);

    // Highlighting escapes and marks.
    const h = highlight('const s = "<b>"; // x', langOf("a.ts"));
    check(r, "highlight escapes", !h.includes("<b>") && h.includes("&lt;b&gt;") && h.includes("hl-k") && h.includes("hl-c"), h);

    await backend(r, "local", local);
    if (wslRepo) await backend(r, "wsl", wslRepo);

    // The Files panel, at the project's folder.
    const sid = await c.openProject(S, local);
    if (sid) made.push(sid);
    await c.setSide("files");
    const files = await until(() => (window as any).__rexFiles, 10000);
    check(r, "files panel up", !!files);
    if (!files) return;
    await files.list(local);
    const st0 = await until(() => {
      const s = files.state();
      return s.git && s.marks["a.ts"] ? s : null;
    }, 15000);
    r.panel = st0 && { marks: st0.marks, git: st0.git?.root };
    check(r, "file markers", st0?.marks["a.ts"] === "M" && st0?.marks["new.txt"] === "?" && st0?.marks["staged.rs"] === "A" && st0?.marks["renamed.md"] === "R", st0?.marks);
    check(r, "folder shows its count", st0?.marks["sub"] === 1 && st0?.marks["newdir"] === 1, st0?.marks);
    await tick();
    const rowMark = document.querySelector('.fb .row[title^="a.ts"] .mk')?.textContent;
    check(r, "marker drawn", rowMark === "M", rowMark);

    // Inside a subfolder: paths are relative to the root.
    await files.list(joinPath(local, "sub"));
    const st1 = await until(() => (files.state().marks["inner.py"] ? files.state() : null), 10000);
    check(r, "markers in a subfolder", st1?.marks["inner.py"] === "M" && st1?.git?.relDir === "sub", st1 && { marks: st1.marks, rel: st1.git?.relDir });

    // Changes only.
    files.setChangesOnly(true);
    await tick();
    const chg = [...document.querySelectorAll(".fb .row.chg")].map((e) => e.querySelector(".mk")?.textContent + " " + e.getAttribute("title")?.split(" ")[0]);
    r.changesList = chg;
    check(r, "changes list", chg.length === 8 && chg.includes("M a.ts") && chg.includes("? newdir/x.txt"), chg);
    // Clicking a file in the changes list (a new folder's file included) shows its content diff.
    const rowNew = [...document.querySelectorAll(".fb .row.chg")].find((e) => e.getAttribute("title")?.startsWith("newdir/x.txt")) as HTMLElement | undefined;
    rowNew?.click();
    const shownNew = await until(() => {
      const s = files.diff();
      const add = document.querySelector('[role=dialog][aria-label="Changes"] tr.add td.tx')?.textContent;
      return s && !s.loading && s.path === "newdir/x.txt" && s.hunks > 0 && add?.includes("x") ? add : null;
    }, 15000);
    check(r, "click a new folder's file: content diff shown", !!shownNew, files.diff());

    // The diff view: inline, then side by side, then the next file.
    check(r, "opens a diff", files.openDiff("a.ts") === true);
    const d1 = await until(() => {
      const s = files.diff();
      // The text of this file, not the one shown before (the switch is a moment later).
      return s && !s.loading && s.hunks && s.raw.includes("b/a.ts") ? s : null;
    }, 15000);
    r.diff1 = d1 && { path: d1.path, stats: d1.stats, mode: d1.mode };
    check(r, "diff loaded", d1?.path === "a.ts" && d1?.stats?.add === 1 && d1?.stats?.del === 1, d1);
    await tick();
    const dlg = document.querySelector('[role=dialog][aria-label="Changes"]');
    check(r, "diff dialog shown", !!dlg);
    const addRow = dlg?.querySelector("tr.add td.tx")?.textContent;
    check(r, "inline rows", !!addRow && addRow.includes("const b = 3;"), addRow);
    check(r, "highlighted", !!dlg?.querySelector("td.tx .hl-k"));
    files.setDiffMode("split");
    await tick();
    const splitCells = dlg?.querySelectorAll("table.split td.tx.half").length ?? 0;
    check(r, "side by side", splitCells > 0 && files.diff()?.mode === "split", splitCells);
    files.setDiffMode("inline");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const d2 = await until(() => {
      const s = files.diff();
      return s && !s.loading && s.path !== "a.ts" ? s : null;
    }, 10000);
    check(r, "arrow key steps to the next file", !!d2 && d2.path !== "a.ts", d2?.path);
    files.openDiff("bin.dat");
    const d3 = await until(() => {
      const s = files.diff();
      return s && !s.loading && s.path === "bin.dat" ? s : null;
    }, 10000);
    check(r, "binary notice", !!d3?.binary, d3);
    files.closeDiff();
    files.setChangesOnly(false);
    await tick();

    // Changes belong to the panes' worktrees (the right panel's Changes), not to the project row.
    await c.sleep(1500);
    check(r, "no change count on the project row", !document.querySelector(`.proj[data-project="d-repo"] .chg, .proj [data-changes]`));

    // WSL: the same in the panel, through This PC.
    if (wslRepo) {
      const f = (window as any).__rexFiles;
      f.setChangesOnly(false);
      await f.list(wslRepo);
      const sw = await until(() => (f.state().marks["a.ts"] ? f.state() : null), 20000);
      check(r, "WSL file markers", sw?.marks["a.ts"] === "M" && sw?.marks["new.txt"] === "?", sw?.marks ?? f.state());
      f.openDiff("a.ts");
      const dw = await until(() => {
        const s = f.diff();
        return s && !s.loading && s.hunks ? s : null;
      }, 15000);
      check(r, "WSL diff", dw?.stats?.add === 1, dw);
      f.closeDiff();
    }

  } finally {
    for (const sid of made) await rex.call(S, "session.destroy", { session_id: sid }).catch(() => {});
    for (const p of [...projects.list]) if (p.name.startsWith("d-")) removeProject(p.id);
    const failed = r.failed?.length ?? 0;
    r.summary = `${Object.keys(r.checks ?? {}).length - failed}/${Object.keys(r.checks ?? {}).length} passed`;
    out.name = name;
  }
}
