// REX4W_AUTOTEST=panel:<scratch dir> — drives the server panel against a
// THROWAWAY server that REX_PIPE points "This PC" at (see README). It refuses to
// run unless the local server's primary listener is a rex4w-test pipe.
// <scratch dir> must hold pc\src.txt and pc\src2.txt; results land next to them.
import { invoke } from "@tauri-apps/api/core";
import { rex, type ServerInfo } from "$lib/rex";
import { tools, ensureToolSession } from "$lib/tools";

export type PanelCtx = {
  servers: () => ServerInfo[];
  refreshServers: () => Promise<void>;
  connectServer: (id: string) => Promise<void>;
  openPanel: (server: string | null, tab?: string) => void;
  panelServer: () => string | null;
  newSession: (server: string, label: string) => Promise<void>;
  current: () => { server: string; session_id: string } | null;
  focusedBlock: () => string | null | undefined;
  screenOf: (block: string) => string[];
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(f: () => T | Promise<T>, ms = 15000, step = 250): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await f();
    if (v) return v;
    await sleep(step);
  }
  return undefined;
}

const P = () => (window as any).__rexPanel;
function button(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>(".panel button")].find((b) => b.textContent?.trim().startsWith(text));
}
async function click(text: string) {
  const b = await until(() => button(text), 5000);
  if (!b) throw new Error(`no button "${text}"`);
  b.click();
  await sleep(300);
}
function setField(sel: string, value: string) {
  const el = document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`.panel ${sel}`);
  if (!el) throw new Error(`no field ${sel}`);
  el.value = value;
  el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}
async function tab(name: string) {
  (document.querySelector<HTMLButtonElement>(`.panel nav button[data-tab="${name}"]`))?.click();
  await sleep(1200);
}

export async function runPanelAutotest(name: string, report: Record<string, any>, ctx: PanelCtx) {
  const scratch = name.slice("panel:".length).replace(/[\\/]+$/, "");
  const fwd = scratch.replace(/\\/g, "/");
  const steps: Record<string, any> = (report.panel = {});
  const step = async (key: string, f: () => Promise<any>) => {
    try {
      steps[key] = (await f()) ?? "ok";
    } catch (e) {
      steps[key] = { error: `${e instanceof Error ? e.message : e}` };
    }
    // Progress, so a hung step still leaves a trail.
    await invoke("rex_autotest_report", { report: { panelStep: key, result: steps[key] } }).catch(() => {});
  };

  // Safety: only ever against the throwaway server.
  const st = await rex.call("local", "server.status").catch((e) => ({ error: `${e}` }));
  const primary = (st.listeners ?? []).find((l: any) => l.primary)?.endpoint ?? "";
  report.localPrimary = primary;
  if (!/rex4w-test/.test(primary) || !scratch) {
    report.refused = "local server is not a rex4w-test server, or no scratch dir given";
    return;
  }
  // Destructive actions confirm(); a dialog would appear on the desktop.
  window.confirm = () => true;

  await step("session", async () => {
    await ctx.newSession("local", "rex4w-test-b-panel");
    await sleep(1500);
    return ctx.current();
  });
  const sid = ctx.current()?.session_id!;

  ctx.openPanel("local", "status");
  await step("status", async () => {
    await until(() => P()?.status, 10000);
    await sleep(500);
    return {
      sessions: P().status.session_count,
      listenerRows: document.querySelectorAll(".panel tr.listener").length,
      version: document.querySelector(".panel .kv td")?.textContent,
    };
  });
  await step("logs", async () => {
    await click("Tail");
    await until(() => P().logs || P().msg, 15000);
    return { logLines: P().logs.split("\n").length, msg: P().msg };
  });
  await step("configReload", async () => {
    const before = P().status.config.generation;
    await click("Reload config");
    await until(() => P().status?.config?.generation > before, 8000);
    return { before, after: P().status.config.generation, msg: P().msg };
  });

  await tab("hosts");
  await step("hostsPut", async () => {
    await click("＋ Add host");
    setField('input[maxlength="64"]', "rex4w-test-b-host");
    setField("form.grid textarea", "http://127.0.0.1:7398");
    document.querySelector<HTMLFormElement>(".panel form.grid")!.requestSubmit();
    const h = await until(() => P().hosts.find((h: any) => h.label === "rex4w-test-b-host"), 8000);
    return { host: h, rows: document.querySelectorAll(".panel tr.host").length, msg: P().msg };
  });
  await step("hostsEdit", async () => {
    const row = [...document.querySelectorAll<HTMLTableRowElement>(".panel tr.host")].find((r) => r.textContent?.includes("rex4w-test-b-host"));
    row?.querySelector<HTMLButtonElement>("button")?.click();
    await sleep(300);
    setField('input[placeholder="optional"]', "server");
    document.querySelector<HTMLFormElement>(".panel form.grid")!.requestSubmit();
    const h = await until(() => P().hosts.find((h: any) => h.label === "rex4w-test-b-host" && h.icon === "server"), 8000);
    return { icon: h?.icon, id: h?.id };
  });
  await step("hostsRemove", async () => {
    const row = [...document.querySelectorAll<HTMLTableRowElement>(".panel tr.host")].find((r) => r.textContent?.includes("rex4w-test-b-host"));
    row?.querySelector<HTMLButtonElement>("button.danger")?.click();
    const gone = await until(() => !P().hosts.some((h: any) => h.label === "rex4w-test-b-host"), 8000);
    return { removed: !!gone, left: P().hosts.length };
  });

  await tab("pairing");
  await step("pairing", async () => {
    const before = P().pair;
    setField('.row input', "rex4w-test-b");
    await click("Open pairing");
    await until(() => P().pairLink || (P().msg && !P().msg.startsWith("Opening")), 40000, 500);
    const out: any = {
      stateBefore: before?.state,
      linkShown: P().pairLink ? P().pairLink.startsWith("rex://pair") : false,
      openUntil: !!P().pair?.open_until,
      msg: P().msg,
      code: document.querySelector(".panel .code")?.textContent ?? null,
    };
    out.rejectUnknown = await rex
      .call("local", "server.pairing.reject", { device_id: "nodekey:" + "0".repeat(64) })
      .then(() => "unexpected ok", (e) => `${e}`);
    if (button("Close window")) await click("Close window");
    await sleep(500);
    out.after = { state: P().pair?.state, openUntil: P().pair?.open_until ?? null, linkShown: !!P().pairLink };
    return out;
  });

  await tab("forwards");
  await step("forwardOpen", async () => {
    setField("form.grid select", "open");
    await sleep(100);
    setField("form.grid input[required]", "http://127.0.0.1:7398/llms.txt");
    setField("form.grid label:last-of-type select", sid);
    document.querySelector<HTMLFormElement>(".panel form.grid")!.requestSubmit();
    const p = await until(() => P().procs.find((p: any) => p.running && p.args[0] === "open"), 25000);
    const url = p?.output.find((l: string) => l.startsWith("http")) ?? "";
    const fetched = url ? await fetch(url, { mode: "no-cors" }).then(() => "reachable", (e) => `${e}`) : "no url";
    return { url, fetched, msg: P().msg };
  });
  await step("forwardShare", async () => {
    setField("form.grid select", "share");
    await sleep(100);
    setField("form.grid input[required]", "127.0.0.1:7398");
    document.querySelector<HTMLFormElement>(".panel form.grid")!.requestSubmit();
    const p = await until(() => P().procs.find((p: any) => p.running && p.args[0] === "share"), 25000);
    return { printed: p?.output, msg: P().msg };
  });
  await step("forwardList", async () => {
    await P().loadForwards();
    return {
      forwards: P().forwards.map((f: any) => `${f.direction} ${f.listen} -> ${f.connect} ${f.state}`),
      rows: document.querySelectorAll(".panel tr.forward").length,
    };
  });
  await step("forwardClose", async () => {
    for (let i = 0; i < 4; i++) {
      const b = document.querySelector<HTMLButtonElement>(".panel tr.forward button.danger");
      if (!b) break;
      b.click();
      await sleep(2000);
    }
    await sleep(1500);
    await P().loadForwards();
    return { left: P().forwards.length, procsRunning: P().procs.filter((p: any) => p.running).length };
  });

  await tab("files");
  await step("copyUp", async () => {
    P().setCopy({ from: "pc", to: "local", sources: `${scratch}\\pc\\src.txt`, dest: `/${fwd}/up.txt`, toSession: sid });
    await sleep(200);
    await P().doCopy();
    return P().copyLog;
  });
  await step("copyDown", async () => {
    P().setCopy({ from: "local", to: "pc", sources: `/${fwd}/up.txt`, dest: `${scratch}\\down.txt`, fromSession: sid });
    await sleep(200);
    await P().doCopy();
    return P().copyLog;
  });

  // A second server: the same throwaway server over HTTP.
  const httpId = "saved:rex4w-test-b-http";
  await rex.addServer("rex4w-test-b-http", "http://127.0.0.1:7398");
  await ctx.refreshServers();
  await ctx.connectServer(httpId);
  await step("copyServerToServer", async () => {
    const httpSession = await ensureToolSession(httpId, "rex4w-test-b-files");
    P().setCopy({ from: "local", to: httpId, sources: `/${fwd}/up.txt`, dest: `/${fwd}/s2s.txt`, fromSession: sid, toSession: httpSession });
    await sleep(200);
    await P().doCopy();
    return P().copyLog;
  });
  await step("copyRefusedOverTcp", async () => {
    // Local-only methods must fail over TCP; the panel shows a note instead.
    return rex.call(httpId, "server.config_reload").then(() => "unexpected ok", (e) => `${e}`);
  });
  ctx.openPanel(null);
  await sleep(300);

  // Drag & drop onto a remote terminal pane: upload + paste.
  await step("dropOnPane", async () => {
    await ctx.newSession(httpId, "rex4w-test-b-drop");
    await sleep(2500);
    const b = ctx.focusedBlock();
    const pane = document.querySelector<HTMLElement>(`[data-block="${b}"]`);
    if (!pane) throw new Error("no pane");
    const r = pane.getBoundingClientRect();
    (window as any).__rexDropDir = `/${fwd}`;
    const res = await (window as any).__rexDrop([`${scratch}\\pc\\src2.txt`], r.left + r.width / 2, r.top + r.height / 2);
    await sleep(1500);
    return { res, screen: ctx.screenOf(b!) };
  });
  await step("dropOnServer", async () => {
    const sec = document.querySelector<HTMLElement>(`[data-drop-server="local"]`);
    if (!sec) throw new Error("no server section");
    const r = sec.getBoundingClientRect();
    const res = await (window as any).__rexDrop([`${scratch}\\pc\\src.txt`], r.left + 20, r.top + 8);
    await sleep(800);
    const ta = document.querySelector<HTMLTextAreaElement>(".panel .files textarea");
    return { res, panel: ctx.panelServer(), tab: document.querySelector(".panel nav button.active")?.textContent, sources: ta?.value };
  });
  ctx.openPanel(null);

  // Clean up test sessions on both connections, then the saved server.
  await step("cleanup", async () => {
    const out: string[] = [];
    for (const srv of ["local", httpId]) {
      const r = await rex.call(srv, "session.list").catch(() => ({ sessions: [] }));
      for (const s of r.sessions ?? []) {
        if (/^rex4w-test-b|^rex4windows-tools$/.test(s.label)) {
          await rex.call(srv, "session.destroy", { session_id: s.session_id }).catch(() => {});
          out.push(`${srv}:${s.label}`);
        }
      }
    }
    await rex.removeServer(httpId);
    await ctx.refreshServers();
    return out;
  });

  // Last: stop the throwaway server from its panel, then the start path.
  ctx.openPanel("local", "status");
  await step("stop", async () => {
    await until(() => button("Stop server"), 8000);
    await click("Stop server");
    await sleep(3000);
    return { msg: P().msg, status: ctx.servers().find((s) => s.id === "local")?.status };
  });
  await step("start", async () => {
    const b = await until(() => button("Start server"), 10000);
    if (!b) return { note: "no start button (server not shown as disconnected)", status: ctx.servers().find((s) => s.id === "local")?.status };
    await click("Start server");
    await until(() => P().msg, 45000);
    return { msg: P().msg };
  });
  ctx.openPanel(null);
  await invoke("rex_autotest_report", { report: { panelDone: true, failed: Object.keys(steps).filter((k) => steps[k]?.error) } });
}
