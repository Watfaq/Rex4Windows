// REX4W_AUTOTEST=g-templates | g-files | g-ports | g-drawer | g-all
//
// Only against a throwaway server that REX_PIPE makes "This PC" (refuses
// otherwise). Sessions are labelled rex4w-test-g-* and destroyed. Files live in
// %TEMP%\rex4w-test-g (scratch\remote with a.txt and sub\, scratch\pc\up.txt);
// templates go to %TEMP%\rex4w-test-g\templates.json and downloads to
// %TEMP%\rex4w-test-g\downloads (workspace.rs does that in self-tests). The
// browser is never opened: rex_open_url prints the URL.
import { invoke } from "@tauri-apps/api/core";
import { rex, leaves, SHELL } from "$lib/rex";
import { tools, closeForwards, ensureToolSession } from "$lib/tools";
import { toasts } from "$lib/notify.svelte";
import type { GPage } from "./page";
import { store, loadTemplates, renameTemplate, deleteTemplate, saveTemplates, captureTemplate, panesOf, type Template } from "./templates.svelte";
import { portState, forwardPort, type Port } from "./ports.svelte";
import { listParked, park, unpark } from "./drawer";

const S = "local";

function check(report: Record<string, any>, name: string, ok: boolean, detail?: unknown) {
  (report.checks ??= {})[name] = ok ? true : { failed: detail ?? false };
  if (!ok) report.failed = [...(report.failed ?? []), name];
}

async function until<T>(f: () => T | Promise<T>, ms = 15000, step = 300): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return undefined;
}

const shell = (options: Record<string, unknown> = {}, label?: string) => ({
  block: { flavor: SHELL, ...(label ? { label } : {}), ...(Object.keys(options).length ? { options } : {}) },
});

async function create(label: string, initial_windows: unknown[]) {
  const r = await rex.call(S, "session.create", { label, initial_windows });
  return r as { session_id: string; initial_windows: { window_id: string; block_ids: string[] }[] };
}

const destroy = (sid: string) => rex.call(S, "session.destroy", { session_id: sid }).catch(() => {});

async function proc(sid: string, block: string) {
  return rex.call(S, "com.superlogical.terminal.process", { session_id: sid, block_id: block, args: {} }).catch(() => null);
}

// ---------------------------------------------------------------- templates

async function templates(page: GPage, report: Record<string, any>, temp: string) {
  const r: Record<string, any> = (report.templates = {});
  const scratch = `${temp}\\rex4w-test-g\\scratch`;
  const src = await create("rex4w-test-g-src", [
    { window_label: "Edit", layout: { split: { direction: "horizontal", ratio: 0.3, before: shell({ cwd: scratch }, "left"), after: shell({ cwd: "C:\\Windows" }) } } },
    { window_label: "Logs", layout: shell({ cwd: scratch }) },
  ]);
  const made: string[] = [src.session_id];
  try {
    await page.openCreated(S, src.session_id);
    await page.sleep(2500);
    const dlg = await page.templates();
    await page.sleep(300);
    const t: Template | null = await dlg.saveCurrent("rex4w-test-g-tpl");
    r.saved = t && { name: t.name, windows: t.windows };
    check(r, "saved", !!t && t.windows.length === 2);
    const w0 = t?.windows[0].layout as any;
    check(r, "split", w0?.split?.direction === "horizontal" && Math.abs(w0.split.ratio - 0.3) < 0.01, w0);
    check(r, "cwd captured", w0?.split?.before?.pane?.cwd?.toLowerCase() === scratch.toLowerCase(), w0?.split?.before?.pane);
    check(r, "label captured", w0?.split?.before?.pane?.label === "left");
    check(r, "tab labels", t?.windows.map((w) => w.label).join(",") === "Edit,Logs");

    await renameTemplate("rex4w-test-g-tpl", "rex4w-test-g-tpl2");
    const disk = await loadTemplates();
    r.file = store.path;
    check(r, "renamed on disk", disk.some((x) => x.name === "rex4w-test-g-tpl2") && !disk.some((x) => x.name === "rex4w-test-g-tpl"));
    check(r, "test file", /rex4w-test-g/.test(store.path), store.path);

    // Give the second pane a command, as the edit form does.
    const tpl = store.list.find((x) => x.name === "rex4w-test-g-tpl2")!;
    panesOf(tpl.windows[0].layout)[1].command = ["ping", "-n", "300", "127.0.0.1"];
    await saveTemplates();
    await loadTemplates();

    const opened = await dlg.openOn(store.list.find((x) => x.name === "rex4w-test-g-tpl2")!, S);
    check(r, "opened", !!opened?.session_id, opened);
    if (opened?.session_id) made.push(opened.session_id);
    await page.sleep(2500);
    const v = page.view();
    check(r, "opened shown", page.current()?.session_id === opened?.session_id);
    const wins = (v?.windows ?? []).map((w) => ({
      label: w.label,
      rects: w.layers.flatMap((l) => leaves(l.layout).map((x) => x.rect.map((n) => +n.toFixed(2)))),
      labels: w.layers.flatMap((l) => (l.blocks ?? []).map((b) => b.label)),
    }));
    r.recreated = wins;
    check(r, "recreated tabs", wins.map((w) => w.label).join(",") === "Edit,Logs", wins);
    check(r, "recreated split", wins[0]?.rects.length === 2 && wins[0].rects[0][2] === 0.3, wins[0]);
    const firstWin = v?.windows?.[0];
    const blocks = firstWin ? leaves(firstWin.layers[0].layout).map((x) => x.block_id) : [];
    const p0 = await proc(opened!.session_id, blocks[0]);
    const p1 = await until(async () => {
      const p = await proc(opened!.session_id, blocks[1]);
      return /ping/i.test(p?.foreground?.name ?? "") ? p : null;
    }, 10000);
    r.procs = [p0?.foreground?.cwd ?? p0?.child?.cwd, p1?.foreground?.name];
    check(r, "pane cwd", (p0?.child?.cwd ?? "").toLowerCase() === scratch.toLowerCase(), p0?.child);
    check(r, "pane command", !!p1, r.procs);
    // Saving the recreated session keeps the command it was started with.
    const again = await captureTemplate(S, opened!.session_id, "again");
    check(r, "command kept on re-save", panesOf(again.windows[0].layout)[1]?.command?.[0] === "ping", panesOf(again.windows[0].layout));

    await deleteTemplate("rex4w-test-g-tpl2");
    const after = await loadTemplates();
    check(r, "deleted", !after.some((x) => x.name.startsWith("rex4w-test-g")));
  } finally {
    for (const s of made) await destroy(s);
  }
}

// ---------------------------------------------------------------- files

async function files(page: GPage, report: Record<string, any>, temp: string) {
  const r: Record<string, any> = (report.files = {});
  const base = `${temp}\\rex4w-test-g`;
  const remote = `${base}\\scratch\\remote`;
  const s = await create("rex4w-test-g-files", [{ layout: { split: { direction: "horizontal", ratio: 0.5, before: shell({ cwd: remote }), after: shell({ cwd: remote }) } } }]);
  try {
    await page.openCreated(S, s.session_id);
    await page.sleep(2500);
    await page.setSide("files");
    const F = () => (window as any).__rexFiles;
    const st = await until(() => F()?.state().names.length && F().state());
    r.start = st;
    check(r, "starts at pane dir", (st?.path ?? "").toLowerCase() === remote.toLowerCase(), st?.path);
    check(r, "lists entries", !!st?.names.includes("/sub") && st.names.includes("a.txt"), st?.names);
    await F().list(F().join(st.path, "sub"));
    r.sub = F().state();
    check(r, "navigates", r.sub.path.toLowerCase() === `${remote}\\sub`.toLowerCase() && r.sub.names.includes("inner.txt"), r.sub);
    // Up (the toolbar button).
    (document.querySelector('.fb button[aria-label="Up"]') as HTMLButtonElement)?.click();
    await until(() => F().state().path.toLowerCase() === remote.toLowerCase());
    check(r, "up", F().state().path.toLowerCase() === remote.toLowerCase(), F().state().path);

    // Download.
    const dl = await F().download("a.txt");
    r.download = dl;
    check(r, "download", dl.ok && /rex4w-test-g\\downloads\\a\.txt$/i.test(dl.local), dl);
    const seen = await F().list(`${base}\\downloads`);
    check(r, "downloaded file exists", F().state().names.includes("a.txt"), seen);
    await F().list(remote);

    // Upload (what a drop onto the list does).
    const up = await F().upload([`${base}\\scratch\\pc\\up.txt`]);
    r.upload = up;
    check(r, "upload", up.ok && F().state().names.includes("up.txt"), F().state().names);

    // Drag a file row onto the other pane: its path is pasted there.
    const other = s.initial_windows[0].block_ids[1];
    const row = [...document.querySelectorAll<HTMLElement>(".fb .row")].find((e) => e.textContent?.trim().startsWith("a.txt"));
    const pane = document.querySelector<HTMLElement>(`.pane[data-block="${other}"] .pane-body`);
    if (row && pane) {
      const a = row.getBoundingClientRect(),
        b = pane.getBoundingClientRect();
      const at = (x: number, y: number) => ({ clientX: x, clientY: y, bubbles: true, button: 0, pointerId: 1 });
      row.dispatchEvent(new PointerEvent("pointerdown", at(a.left + 20, a.top + 5)));
      window.dispatchEvent(new PointerEvent("pointermove", at(a.left + 60, a.top + 30)));
      window.dispatchEvent(new PointerEvent("pointermove", at(b.left + 40, b.top + 40)));
      window.dispatchEvent(new PointerEvent("pointerup", at(b.left + 40, b.top + 40)));
    }
    // A narrow pane wraps the line: compare without line breaks.
    const pasted = await until(() => page.screenOf(other).join("").includes("a.txt") && page.screenOf(other), 8000);
    r.pasteScreen = pasted ?? page.screenOf(other);
    check(r, "drag pastes path", !!pasted && pasted.join("").toLowerCase().includes(`${remote}\\a.txt`.toLowerCase()), r.pasteScreen);
  } finally {
    await page.setSide(null);
    await destroy(s.session_id);
  }
}

// ---------------------------------------------------------------- ports

async function ports(page: GPage, report: Record<string, any>) {
  const r: Record<string, any> = (report.ports = {});
  const port = 18573;
  const s = await create("rex4w-test-g-ports", [
    { layout: shell({ command: ["python", "-m", "http.server", String(port), "--bind", "127.0.0.1"] }, "devserver") },
  ]);
  let toolSession = "";
  try {
    await page.openCreated(S, s.session_id);
    const logged = await until(() => portState.log.find((x) => x.port === port), 30000);
    r.log = logged;
    check(r, "port announced", !!logged && /Port 18573 opened in devserver/.test(logged.text), portState.log);
    const toast = toasts.find((t) => t.text.includes(`Port ${port}`));
    r.toast = toast && { text: toast.text, title: toast.title, action: toast.action?.label };
    check(r, "toast with action", !!toast?.action && toast.action.label === "Open", r.toast);
    // The toast's button, as a click would run it: This PC needs no forward.
    toast?.action?.run();
    const opened = await until(() => portState.opened.find((o) => o.url.includes(String(port))), 5000);
    r.opened = opened;
    check(r, "open recorded, not opened", !!opened && !opened.opened && opened.url === `http://localhost:${port}/`, opened);

    // Ports tab lists it.
    await page.setSide("ports");
    await page.sleep(800);
    const listed = document.querySelector(".side")?.textContent ?? "";
    check(r, "ports tab", listed.includes(String(port)), listed.slice(0, 200));

    // The forward path (what a remote server gets): rex forward open --url-only.
    const p: Port = { port, address: "127.0.0.1", protocol: "tcp" };
    const url = await forwardPort(S, p, { forward: true });
    r.forwardUrl = url;
    check(r, "forward url", /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(url ?? ""), url);
    const ok = await fetch(url, { mode: "no-cors" }).then(() => true, (e) => `${e}`);
    check(r, "forward reaches server", ok === true, ok);
    const again = await forwardPort(S, p, { forward: true });
    const procs = (await tools.forwardProcs()).filter((f) => f.server === S && f.running);
    check(r, "forward reused", again === url && procs.length === 1, { again, procs: procs.length });
    toolSession = await ensureToolSession(S);

    // Stopping the program: ports_changed with nothing listening.
    await rex.call(S, "block.close", { session_id: s.session_id, block_id: s.initial_windows[0].block_ids[0] });
    const gone = await until(() => !Object.keys(portState.blocks).some((k) => k.includes(s.initial_windows[0].block_ids[0])), 8000);
    check(r, "port gone after close", !!gone);
  } finally {
    await page.setSide(null);
    for (const f of await tools.forwardProcs()) if (f.server === S) await tools.forwardKill(f.id);
    await new Promise((res) => setTimeout(res, 800));
    if (toolSession) {
      await closeForwards(S, toolSession, "orphaned").catch(() => {});
      await destroy(toolSession);
    }
    await destroy(s.session_id);
  }
}

// ---------------------------------------------------------------- drawer

async function drawer(page: GPage, report: Record<string, any>) {
  const r: Record<string, any> = (report.drawer = {});
  const s = await create("rex4w-test-g-drawer", [
    { window_label: "Main", layout: { split: { direction: "vertical", ratio: 0.5, before: shell({}, "top"), after: shell({}, "bottom") } } },
  ]);
  const [top, bottom] = s.initial_windows[0].block_ids;
  try {
    await page.openCreated(S, s.session_id);
    await page.sleep(2000);
    await page.setSide("drawer");
    // Focus it from the pane map in the tab's title bar, then park through the ⋯ menu.
    document.querySelector<HTMLElement>(`.panes .ph [data-map-block="${bottom}"]`)?.click();
    check(r, "bar follows focus", !!(await until(() => document.querySelector<HTMLElement>(".panes .ph")?.dataset.block === bottom, 4000)));
    document.querySelector<HTMLElement>(".panes .ph .pm")?.click();
    await page.sleep(200);
    const btn = [...document.querySelectorAll<HTMLButtonElement>(".panes .ph .pmenu button")].find((b) => b.textContent === "Park in drawer");
    check(r, "menu item", !!btn);
    btn?.click();
    const parked = await until(async () => (await listParked(S, s.session_id)).find((b) => b.block_id === bottom), 5000);
    check(r, "detached", !!parked, parked);
    await until(() => page.view() && !page.view()!.windows!.some((w) => w.layers.some((l) => leaves(l.layout).some((x) => x.block_id === bottom))), 5000);
    check(r, "gone from view", document.querySelectorAll(".pane").length === 1, document.querySelectorAll(".pane").length);
    const listed = await until(() => (window as any).__rexDrawer?.parked().some((b: any) => b.block_id === bottom), 5000);
    check(r, "drawer lists it", !!listed, (window as any).__rexDrawer?.parked());
    // Bring back with the drawer's button.
    const back = [...document.querySelectorAll<HTMLButtonElement>(".side button")].find((b) => b.textContent?.trim() === "Bring back");
    back?.click();
    const restored = await until(() => document.querySelectorAll(".pane").length === 2, 5000);
    check(r, "brought back", !!restored);
    const still = await rex.call(S, "com.superlogical.terminal.process", { session_id: s.session_id, block_id: bottom, args: {} }).catch((e) => `${e}`);
    check(r, "kept running", !!still?.child?.pid, still);

    // Park both: the window closes, and a shell tab keeps the session (Rex ends one with no pane in a window).
    await park(S, s.session_id, top);
    await park(S, s.session_id, bottom);
    await page.sleep(800);
    const empty = await rex.call(S, "session.view", { session_id: s.session_id });
    const left = (empty.windows ?? []).flatMap((w: any) => w.layers.flatMap((l: any) => leaves(l.layout).map((x) => x.block_id)));
    check(r, "a shell tab keeps the session", (empty.windows ?? []).length === 1 && !left.includes(top) && !left.includes(bottom), left);
    await unpark(S, s.session_id, top);
    await page.sleep(800);
    const one = await rex.call(S, "session.view", { session_id: s.session_id });
    const ids = (one.windows ?? []).flatMap((w: any) => w.layers.flatMap((l: any) => leaves(l.layout).map((x) => x.block_id)));
    check(r, "brought back beside the pane in the active tab", ids.includes(top), ids);
    const rest = await listParked(S, s.session_id);
    check(r, "other still parked", rest.length === 1 && rest[0].block_id === bottom, rest);
  } finally {
    await page.setSide(null);
    await destroy(s.session_id);
  }
}

export async function runAutotestG(name: string, report: Record<string, any>, page: GPage) {
  const target = await tools.cliTarget(S);
  report.target = target;
  if (!/rex4w-test-g/.test(target.target ?? "")) {
    report.error = "refusing: REX_PIPE must point This PC at a throwaway server (\\\\.\\pipe\\rex4w-test-g)";
    return;
  }
  await until(() => page.servers().find((s) => s.id === S)?.status === "connected", 10000);
  const temp = (await invoke<{ temp: string }>("rex_default_dirs")).temp.replace(/[\\/]+$/, "");
  const all = name === "g-all";
  if (all || name === "g-templates") await templates(page, report, temp).catch((e) => (report.templatesError = `${e}`));
  if (all || name === "g-files") await files(page, report, temp).catch((e) => (report.filesError = `${e}`));
  if (all || name === "g-ports") await ports(page, report).catch((e) => (report.portsError = `${e}`));
  if (all || name === "g-drawer") await drawer(page, report).catch((e) => (report.drawerError = `${e}`));
  const left = (await rex.call(S, "session.list")).sessions?.filter((s: any) => /^rex4w-test-g/.test(s.label)) ?? [];
  report.leftover = left.map((s: any) => s.label);
  const failed = ["templates", "files", "ports", "drawer"].flatMap((k) => (report[k]?.failed ?? []).map((f: string) => `${k}: ${f}`));
  if (failed.length) report.failed = failed;
  report.ok = !failed.length &&!Object.keys(report).some((k) => k.endsWith("Error")) && !left.length;
}
