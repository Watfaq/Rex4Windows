// Self-tests for the command palette, scrollback search, export and Program
// Resume panel. Names: palette, search, export, resume, features (all four).
// They run against "local", so point REX_PIPE at a throwaway server
// (README: "Feature self-tests"). Sessions are labelled rex4w-test-c-* and destroyed.
import { invoke } from "@tauri-apps/api/core";
import { rex, type ServerInfo, type Win } from "./rex";
import type CommandPalette from "./CommandPalette.svelte";
import type ResumePanel from "./ResumePanel.svelte";
import type TerminalPane from "./TerminalPane.svelte";

export type FeatureCtx = {
  newSession: (server: string, label: string | null) => Promise<void>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  sleep: (ms: number) => Promise<unknown>;
  report: Record<string, unknown>;
  current: () => { server: string; session_id: string } | null;
  activeWindow: () => Win | null;
  panes: () => Record<string, TerminalPane>;
  servers: () => ServerInfo[];
  palette: () => CommandPalette | undefined;
  resume: (s: ServerInfo) => Promise<ResumePanel | undefined>;
};

const NAMES = ["palette", "search", "export", "resume", "features"];

function key(target: EventTarget, code: string, k: string, mods: { ctrl?: boolean; shift?: boolean } = {}) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: k, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, bubbles: true, cancelable: true }),
  );
}

async function waitFor<T>(f: () => T | undefined | null | false, ms = 8000): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  return undefined;
}

export async function featureTests(name: string, c: FeatureCtx): Promise<boolean> {
  if (!NAMES.includes(name)) return false;
  const all = name === "features";
  const out: Record<string, any> = c.report;
  const ok: Record<string, boolean> = {};
  out.ok = ok;
  const S = "local";
  const errors: string[] = [];
  const step = async (label: string, f: () => Promise<void>) => {
    try {
      await f();
    } catch (e) {
      errors.push(`${label}: ${e}`);
      ok[label] = false;
    }
  };

  await c.newSession(S, `rex4w-test-c-${name}`);
  const sid = c.current()?.session_id;
  out.session = sid;
  await waitFor(() => document.querySelector(".pane.focused textarea"));
  await c.sleep(1500);
  const block = () => c.activeWindow()?.focused_block_id ?? "";
  const ta = () => document.querySelector<HTMLTextAreaElement>(".pane.focused textarea")!;
  const write = (data: string) =>
    rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: block(), args: { data } });

  if (all || name === "palette") {
    await step("palette", async () => {
      // The real path: Ctrl+Shift+P on the terminal's textarea is taken
      // before xterm sees it.
      key(ta(), "KeyP", "P", { ctrl: true, shift: true });
      const p = (await waitFor(() => c.palette()?.isOpen() && c.palette()))!;
      await waitFor(() => p.getItems().some((i) => i.kind === "lua"));
      const items = p.getItems();
      out.paletteCounts = items.reduce((m: Record<string, number>, i) => ((m[i.kind] = (m[i.kind] ?? 0) + 1), m), {});
      const find = (t: string) => items.find((i) => i.title === t);
      out.paletteKeys = {
        hello: find("Hello World")?.keys,
        splitRight: find("Split Right")?.keys,
        reset: find("Reset Terminal")?.kind,
      };
      p.setQuery("splt rght");
      out.paletteTopForSpltRght = p.filtered()[0]?.title;
      ok.paletteFuzzy = out.paletteTopForSpltRght === "Split Right";
      ok.paletteServerKeys = !!find("Hello World")?.keys?.includes("Ctrl+Alt+H");
      ok.paletteClientKeys = !!find("Split Right")?.keys?.includes("Ctrl+Shift+D");
      const before = c.activeWindow()?.layers.flatMap((l) => l.blocks ?? []).length ?? 0;
      await p.filtered()[0].run?.();
      p.hide();
      await waitFor(() => (c.activeWindow()?.layers.flatMap((l) => l.blocks ?? []).length ?? 0) > before);
      ok.paletteRanClient = (c.activeWindow()?.layers.flatMap((l) => l.blocks ?? []).length ?? 0) > before;
      const hi = await p.runServer("hello_world");
      out.helloResult = hi?.result;
      ok.paletteRanLua = hi?.result === "hi";
      await p.runServer("zoom_it");
      ok.paletteLuaQueuedClientAction = !!(await waitFor(() => c.activeWindow()?.zoomed_block_id ?? c.activeWindow()?.tiled_zoomed_block_id));
      await p.runServer("zoom_it"); // unzoom
      await c.sleep(800);
      // A block action through client.action, on the focused block.
      const reset = items.find((i) => i.detail.startsWith("com.superlogical.terminal.reset"));
      if (reset?.run) {
        await reset.run();
        ok.paletteRanBlockAction = true;
      }
    });
  }

  // After the palette test, whose Reset Terminal clears the scrollback.
  if (all || name === "search" || name === "export") {
    await step("typed", async () => {
      await write("echo needle-one; echo needle-two; echo haystack\r");
      await c.sleep(2500);
    });
  }

  if (all || name === "search") {
    await step("search", async () => {
      key(ta(), "KeyF", "F", { ctrl: true, shift: true });
      const input = await waitFor(() => document.querySelector<HTMLInputElement>(".pane.focused .bar input"));
      ok.searchOpened = !!input;
      const pane = c.panes()[block()];
      const bar = pane.search()!;
      bar.setQuery("needle");
      await c.sleep(500);
      const r1 = bar.results();
      bar.next();
      await c.sleep(300);
      const r2 = bar.results();
      bar.previous();
      await c.sleep(300);
      const r3 = bar.results();
      out.search = { r1, r2, r3, decorations: document.querySelectorAll(".pane.focused .xterm-decoration").length };
      // "needle" appears in the typed command line (twice) and in the output (twice).
      ok.searchFound = (r1?.count ?? 0) >= 4;
      ok.searchNextPrev = r2?.index !== r1?.index && r3?.index === r1?.index;
      bar.setQuery("no-such-text-xyz");
      await c.sleep(300);
      ok.searchNoMatch = bar.results()?.count === 0;
      key(input!, "Escape", "Escape");
      await c.sleep(300);
      ok.searchClosed = !document.querySelector(".pane.focused .bar");
    });
  }

  if (all || name === "export") {
    await step("export", async () => {
      const dirs = await invoke<{ temp: string }>("rex_default_dirs");
      const pane = c.panes()[block()];
      const files: Record<string, unknown> = {};
      for (const f of ["text", "vt", "html"] as const) {
        const path = `${dirs.temp.replace(/[\\/]$/, "")}\\rex4w-test-c-export.${f}`;
        files[f] = await pane.exportContent(f, path);
      }
      out.exports = files;
      ok.exported = Object.values(files).every((x: any) => x?.bytes > 0);
    });
  }

  if (all || name === "resume") {
    await step("resume", async () => {
      const srv = c.servers().find((s) => s.id === S)!;
      const panel = (await c.resume(srv))!;
      await waitFor(() => panel.snapshot().check && panel.snapshot().rows.length);
      let st = panel.snapshot();
      const userRules = (st.check?.resume_rules ?? []).filter((r: any) => !r.built_in);
      out.resume = {
        config: st.config,
        builtIn: (st.check?.resume_rules ?? []).filter((r: any) => r.built_in).map((r: any) => r.name),
        userRules: userRules.map((r: any) => `${r.name}@${r.source}`),
        rows: st.rows.map((r) => ({ session: r.session, records: r.records.length, error: r.error })),
      };
      ok.resumeRules = userRules.some((r: any) => r.name === "myprog");
      ok.resumeRows = st.rows.some((r) => r.session_id === sid && !r.error);
      // Editing: only ever against a throwaway server's config.
      if (!/rex4w/i.test(st.config?.path ?? "")) {
        out.resumeEdit = "skipped: config isn't a rex4w test config";
        return;
      }
      const added = await panel.addRule("rex4w_test_c", ["rex4w-fake", "--resume", "{uuid}"]);
      const rule = (added as any).resume_rules.find((r: any) => r.name === "rex4w_test_c");
      st = panel.snapshot();
      out.resumeAdded = { source: rule?.source, message: st.message };
      ok.resumeAdd = !!rule && /reloaded/.test(st.message);
      const km = await rex.call(S, "client.keymap", { server_actions: "none" });
      out.generationAfterAdd = km.config.generation;
      await panel.removeRule("rex4w_test_c", rule.source);
      st = panel.snapshot();
      ok.resumeRemove = !(st.check?.resume_rules ?? []).some((r: any) => r.name === "rex4w_test_c");
      // A broken rule is refused and the file is left alone.
      try {
        await panel.addRule("rex4w_bad", []);
        ok.resumeRejectsBad = false;
      } catch (e) {
        ok.resumeRejectsBad = true;
      }
    });
  }

  out.errors = errors;
  out.pass = errors.length === 0 && Object.values(ok).every(Boolean);
  if (sid) await rex.call(S, "session.destroy", { session_id: sid }).catch((e) => errors.push(`destroy: ${e}`));
  await invoke("rex_autotest_report", { report: out });
  return true;
}
