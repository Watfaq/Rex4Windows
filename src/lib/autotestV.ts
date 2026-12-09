// Self-test for the file preview and editor (files.rs, g/FileView.svelte) and for
// the window buttons staying reachable: REX4W_AUTOTEST=fe-all, run by
// `scripts\run-d.ps1 -Scenario fe-all`. Files are made by the runner in temp folders
// (<roots>\fe on This PC, <distro>:/tmp/…/code/fe in WSL) next to the gd-all
// repositories; edits only touch those.
import { tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { rex } from "./rex";
import { settings } from "./settings.svelte";
import { fileRead, fileWrite, type FileData } from "./g/files";
import { projects, removeProject } from "./projects/registry.svelte";
import { joinPath } from "./projects/paths";

export type CtxV = {
  openProject: (server: string, path: string) => Promise<string | undefined>;
  setSide: (t: "files" | null) => Promise<unknown>;
  sleep: (ms: number) => Promise<unknown>;
};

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

const textOf = (d: FileData) => (d.kind === "text" ? d.text : null);

/** What the backend says about each file of a fe folder, and saving through it. */
async function backend(r: Out, tag: string, fe: string) {
  const at = (n: string) => joinPath(fe, n);
  const k = async (n: string) => (await fileRead(S, at(n)).catch((e) => ({ kind: `error: ${e}` }) as any)) as FileData;
  const t = await k("text.ts");
  check(r, `${tag}: text`, t.kind === "text" && t.eol === "lf" && !t.bom && textOf(t) === "const a = 1; // one\nexport {};\n", t);
  const c = await k("crlf.txt");
  check(r, `${tag}: CRLF and BOM`, c.kind === "text" && c.eol === "crlf" && c.bom && textOf(c) === "one\r\ntwo\r\n", c);
  check(r, `${tag}: mixed`, (await k("mixed.txt")).kind === "text" && ((await k("mixed.txt")) as any).eol === "mixed");
  const png = await k("pic.png");
  check(r, `${tag}: png`, png.kind === "image" && png.mime === "image/png" && png.data.length > 20, png.kind);
  const svg = await k("pic.svg");
  check(r, `${tag}: svg`, svg.kind === "image" && svg.mime === "image/svg+xml", svg.kind);
  check(r, `${tag}: binary`, (await k("bin.dat")).kind === "binary");
  check(r, `${tag}: not UTF-8`, (await k("latin1.txt")).kind === "notutf8");
  const big = await k("big.txt");
  check(r, `${tag}: too large`, big.kind === "large" && big.size === 3 * 1024 * 1024, big);
  const missing = await fileRead(S, at("nope.txt")).then(() => "read", (e) => `${e}`);
  check(r, `${tag}: missing`, missing === "Not found", missing);
  const folder = await fileRead(S, fe).then(() => "read", (e) => `${e}`);
  check(r, `${tag}: a folder`, folder === "It's a folder", folder);

  // Saves: endings as given, BOM kept, refused when stale.
  if (c.kind !== "text") return;
  const s1 = await fileWrite(S, at("crlf.txt"), "one\ntwo\nthree\n", { eol: "crlf", bom: true, expect: c.hash });
  const c2 = await k("crlf.txt");
  check(r, `${tag}: save keeps CRLF + BOM`, "ok" in s1 && c2.kind === "text" && c2.bom && textOf(c2) === "one\r\ntwo\r\nthree\r\n", c2);
  const stale = await fileWrite(S, at("crlf.txt"), "zzz", { eol: "lf", bom: false, expect: c.hash });
  check(r, `${tag}: stale save refused`, "conflict" in stale && textOf(await k("crlf.txt")) === "one\r\ntwo\r\nthree\r\n", stale);
}

export async function autotestV(name: string, out: Out, c: CtxV) {
  const r: Out = {};
  out.v = r;
  out.name = name;
  const made: string[] = [];
  try {
    settings["sidebar.view"] = "";
    const scan = await invoke<{ repos: { name: string; path: string; distro?: string }[] }>("rex_projects_scan", { server: S, roots: [], refresh: true });
    const repo = scan.repos.find((x) => x.name === "d-repo" && !x.distro)?.path;
    const wslRepo = scan.repos.find((x) => x.name === "d-wsl" && x.distro)?.path;
    check(r, "found the test folders", !!repo, scan.repos);
    if (!repo) return;
    const fe = joinPath(repo.replace(/[\\/][^\\/]+$/, ""), "fe");
    const wslFe = wslRepo ? joinPath(wslRepo.replace(/[\\/][^\\/]+$/, ""), "fe") : null;
    r.fe = fe;
    r.wslFe = wslFe;
    await backend(r, "local", fe);
    if (wslFe) await backend(r, "wsl", wslFe);

    // The panel.
    const sid = await c.openProject(S, repo);
    if (sid) made.push(sid);
    await c.setSide("files");
    const files = await until(() => (window as any).__rexFiles, 10000);
    check(r, "files panel up", !!files);
    if (!files) return;
    const listed = await until(async () => (await files.list(fe), files.state().names.includes("text.ts")), 15000, 500);
    check(r, "lists the folder", !!listed, files.state());

    const view = async (p: string, edit = false) => {
      files.openFile(p, edit);
      await tick();
      const v = await until(() => {
        const fv = files.view();
        const s = fv?.snapshot();
        return s && !s.loading && s.kind ? fv : null;
      }, 15000);
      await tick();
      return v;
    };
    const dlg = () => document.querySelector<HTMLElement>('[role=dialog][aria-label="File"]');
    const close = async () => {
      files.view()?.actions.discard();
      await tick();
    };

    // Clicking a file in the list previews it.
    await tick();
    const row = document.querySelector('.fb .row[title^="text.ts"]') as HTMLElement | null;
    r.row = !!row;
    row?.click();
    const clicked = await until(() => files.view()?.snapshot()?.kind === "text", 10000);
    check(r, "click previews", !!clicked && files.viewOpen(), { row: r.row, open: files.viewOpen(), s: files.view()?.snapshot() });
    await close();

    let v = await view(joinPath(fe, "text.ts"));
    let s = v?.snapshot();
    check(r, "text preview", s?.kind === "text" && s.editorText === "const a = 1; // one\nexport {};\n" && !s.editable, s);
    await until(() => dlg()?.querySelector(".cm-content .hl-k"), 5000);
    check(r, "highlighted", !!dlg()?.querySelector(".cm-content .hl-k") && !!dlg()?.querySelector(".cm-content .hl-c"));
    await close();

    v = await view(joinPath(fe, "readme.md"));
    s = v?.snapshot();
    const md = dlg()?.querySelector(".md");
    check(r, "markdown rendered", !!s?.rendered && md?.querySelector("h1")?.textContent === "Title" && !!md?.querySelector("strong"), md?.innerHTML);
    check(r, "markdown is sanitized", !md?.querySelector("script") && !md?.querySelector("[onerror]") && !(window as any).__mdx, md?.innerHTML);
    v?.actions.setMd("source");
    await tick();
    check(r, "markdown source", v?.snapshot().rendered === false && (v?.snapshot().editorText ?? "").startsWith("# Title"));
    await close();

    v = await view(joinPath(fe, "pic.png"));
    const img = await until(() => {
      const i = dlg()?.querySelector<HTMLImageElement>(".img img");
      return i?.complete && i.naturalWidth > 0 ? i : null;
    }, 5000);
    check(r, "png shown", !!img);
    await close();
    v = await view(joinPath(fe, "pic.svg"));
    const svgImg = await until(() => {
      const i = dlg()?.querySelector<HTMLImageElement>(".img img");
      return i?.complete && i.naturalWidth > 0 ? i : null;
    }, 5000);
    check(r, "svg shown", svgImg?.naturalWidth === 20, svgImg?.naturalWidth);
    await close();
    for (const [f, want] of [["big.txt", "too large"], ["bin.dat", "Binary file"], ["latin1.txt", "isn't UTF-8"]]) {
      await view(joinPath(fe, f));
      const msg = dlg()?.querySelector(".msg")?.textContent ?? "";
      check(r, `${f} explained`, msg.includes(want) && !dlg()?.querySelector(".head button:not([aria-label])")?.textContent?.includes("Edit"), msg);
      await close();
    }

    // Edit: type, Ctrl+S, the file on disk.
    v = await view(joinPath(fe, "text.ts"));
    v?.actions.startEdit();
    await tick();
    await until(() => v?.snapshot().editable, 3000);
    check(r, "edit makes it editable", !!v?.snapshot().editable);
    v?.typeInEditor("// added\n");
    await tick();
    check(r, "dirty shown", !!v?.snapshot().dirty && !!dlg()?.querySelector(".dot"));
    const cm = dlg()?.querySelector<HTMLElement>(".cm-content");
    cm?.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    const saved = await until(() => v?.snapshot().saved, 10000);
    const disk = await fileRead(S, joinPath(fe, "text.ts"));
    check(r, "Ctrl+S saves", !!saved && textOf(disk) === "const a = 1; // one\nexport {};\n// added\n" && !v?.snapshot().dirty, { saved, disk: textOf(disk) });

    // Changed on disk meanwhile: asked before overwriting.
    v?.typeInEditor("// mine\n");
    await fileWrite(S, joinPath(fe, "text.ts"), "theirs\n", { eol: "lf", bom: false, force: true });
    await v?.actions.save();
    await tick();
    check(r, "conflict asked", !!v?.snapshot().conflict && !!dlg()?.querySelector(".bar.warn") && textOf(await fileRead(S, joinPath(fe, "text.ts"))) === "theirs\n");
    await v?.actions.overwrite();
    check(r, "overwrite", !v?.snapshot().conflict && (textOf(await fileRead(S, joinPath(fe, "text.ts"))) ?? "").endsWith("// mine\n"));

    // Closing with unsaved changes asks; discard closes and leaves the file.
    v?.typeInEditor("// unsaved\n");
    v?.actions.close();
    await tick();
    check(r, "close asks first", !!v?.snapshot().asking && files.viewOpen());
    v?.actions.discard();
    await tick();
    check(r, "discard closes", !files.viewOpen() && !(textOf(await fileRead(S, joinPath(fe, "text.ts"))) ?? "").includes("unsaved"));

    // Mixed line endings survive an edit.
    v = await view(joinPath(fe, "mixed.txt"), true);
    await until(() => v?.snapshot().editable, 3000);
    v?.typeInEditor("d\n");
    await v?.actions.save();
    check(r, "mixed endings kept", textOf(await fileRead(S, joinPath(fe, "mixed.txt"))) === "a\r\nb\nc\r\nd\n", textOf(await fileRead(S, joinPath(fe, "mixed.txt"))));
    await close();

    // From the diff view: Edit opens the file in the editor.
    await files.list(repo);
    await until(() => files.state().git, 10000);
    files.openDiff("a.ts");
    await until(() => document.querySelector('[role=dialog][aria-label="Changes"] .head button'), 10000);
    const editBtn = [...document.querySelectorAll<HTMLButtonElement>('[role=dialog][aria-label="Changes"] .head button')].find((b) => b.textContent?.trim() === "Edit");
    check(r, "diff has Edit", !!editBtn);
    editBtn?.click();
    const fromDiff = await until(() => {
      const s2 = files.view()?.snapshot();
      return s2 && s2.kind === "text" && s2.editing ? s2 : null;
    }, 10000);
    check(r, "Edit from the diff", !!fromDiff && !files.state().diffOpen && (fromDiff?.editorText ?? "").includes("const b = 3;"), fromDiff);
    // The preview of a changed file offers its diff.
    files.view()?.actions.discard();
    await tick();
    await view(joinPath(repo, "a.ts"));
    check(r, "preview offers Diff", [...(dlg()?.querySelectorAll(".head button") ?? [])].some((b) => b.textContent?.trim() === "Diff"));

    // Window buttons: reachable with the side panel and a dialog open.
    const caption = () => [...document.querySelectorAll<HTMLButtonElement>(".caption .cb")];
    const reachable = () =>
      caption().length === 3 &&
      caption().every((b) => {
        const rc = b.getBoundingClientRect();
        return rc.width > 0 && document.elementFromPoint(rc.left + rc.width / 2, rc.top + rc.height / 2) === b;
      });
    const right = () => Math.round(caption()[2]?.getBoundingClientRect().right ?? 0);
    r.overDialog = caption().map((b) => { const rc = b.getBoundingClientRect(); const e = document.elementFromPoint(rc.left + rc.width / 2, rc.top + rc.height / 2); return `${rc.left},${rc.top},${rc.width}x${rc.height} ${e?.tagName}.${e?.className}`; });
    check(r, "buttons reachable over a dialog", reachable(), r.overDialog);
    await close();
    await tick();
    check(r, "buttons reachable with the side panel", reachable() && !!document.querySelector("aside.side"));
    check(r, "buttons at the window's right edge", Math.abs(right() - window.innerWidth) <= 1, { right: right(), w: window.innerWidth });
    const side = document.querySelector("aside.side")?.getBoundingClientRect();
    const capRect = caption()[0]?.getBoundingClientRect();
    check(r, "side panel under the title bar", !!side && !!capRect && side.top >= capRect.bottom - 1, { side: side?.top, cap: capRect?.bottom });
    await c.setSide(null);
    await tick();
    check(r, "buttons reachable without it", reachable() && Math.abs(right() - window.innerWidth) <= 1);

    // WSL: preview and save through This PC.
    if (wslFe) {
      await c.setSide("files");
      const f2 = await until(() => (window as any).__rexFiles, 10000);
      await f2.list(wslFe);
      f2.openFile(joinPath(wslFe, "text.ts"), true);
      const w = await until(() => {
        const fv = f2.view();
        return fv?.snapshot()?.editable ? fv : null;
      }, 15000);
      w?.typeInEditor("// wsl\n");
      const res = await w?.actions.save();
      const back = await fileRead(S, joinPath(wslFe, "text.ts"));
      check(r, "WSL edit saved", !!res?.ok && (textOf(back) ?? "").endsWith("// wsl\n"), { res, back: textOf(back) });
      w?.actions.discard();
    }
  } finally {
    for (const sid of made) await rex.call(S, "session.destroy", { session_id: sid }).catch(() => {});
    for (const p of [...projects.list]) if (p.name.startsWith("d-")) removeProject(p.id);
    const failed = r.failed?.length ?? 0;
    r.summary = `${Object.keys(r.checks ?? {}).length - failed}/${Object.keys(r.checks ?? {}).length} passed`;
  }
}
