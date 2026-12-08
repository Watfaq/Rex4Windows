// REX4W_AUTOTEST=ui:<theme>:demo[-dash|-menu|-settings|-palette|-split2|-gif][:solid] — the README
// screenshots. Builds believable but fake sessions on throwaway servers and leaves
// the window as it is for a PrintWindow capture (scripts/readme-images/capture.ps1).
//
// Needs, on the server side (the capture script sets them up):
// - REX4W_DEMO_SHELL in the servers' environment: the path of demo-shell.ps1, which
//   maps a fake D: drive onto a temp folder of demo projects and sets a plain prompt;
// - saved servers "devbox" and "rpi" (REX4W_SERVERS_FILE), each a throwaway
//   server of its own. Without them only This PC gets sessions.
import { rex, SHELL } from "../rex";
import { demoOs } from "../progKinds.svelte";

export type DemoPage = {
  refreshSessions: (server: string) => Promise<unknown>;
  openSession: (server: string, s: { session_id: string; label: string }) => Promise<unknown>;
  servers: () => { id: string; status?: string }[];
  view: () => any;
  focusTab: (w: any) => Promise<unknown>;
  split: (direction: "horizontal" | "vertical") => Promise<unknown>;
  setDash: (open: boolean) => void;
  palette: () => { show: () => Promise<void>; hide: () => void; setQuery: (q: string) => void } | undefined;
  openSettings: () => void;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A pane that runs the demo shell; `arg` picks the project folder (or a fake program). */
const pane = (arg: string, label?: string) => ({
  block: {
    flavor: SHELL,
    ...(label ? { label } : {}),
    options: { shell: "none", command: ["pwsh.exe", "-NoLogo", "-NoProfile", "-NoExit", "-Command", `. $env:REX4W_DEMO_SHELL ${arg}`] },
  },
});
const split = (direction: "horizontal" | "vertical", ratio: number, before: unknown, after: unknown) => ({
  split: { direction, ratio, before, after },
});

type Created = { sid: string; label: string; blocks: string[][] };

async function create(server: string, label: string, windows: { label?: string; layout: unknown }[]): Promise<Created | null> {
  try {
    const r = await rex.call(server, "session.create", {
      label,
      initial_windows: windows.map((w) => ({ ...(w.label ? { window_label: w.label } : {}), layout: w.layout })),
    });
    return { sid: r.session_id, label, blocks: (r.initial_windows ?? []).map((w: any) => w.block_ids as string[]) };
  } catch {
    return null;
  }
}

const write = (server: string, sid: string, block: string, data: string) =>
  rex.call(server, "com.superlogical.terminal.write", { session_id: sid, block_id: block, args: { data } }).catch(() => {});

async function until(f: () => boolean, ms = 10000) {
  for (let t = 0; t < ms; t += 100) {
    if (f()) return true;
    await sleep(100);
  }
  return false;
}

export async function demoScenario(what: string, page: DemoPage, report: Record<string, unknown>) {
  const remotes = ["saved:devbox", "saved:rpi"];
  // Shown as the machines they stand for.
  demoOs["saved:devbox"] = { platform: "linux_amd64", distro: "ubuntu" };
  demoOs["saved:rpi"] = { platform: "linux_arm64", distro: "raspbian" };
  // Remote hosts first, so the dashboard has something from each machine.
  for (const id of remotes) await until(() => page.servers().some((s) => s.id === id), 8000);
  const made: Record<string, unknown> = {};
  made.devboxAgents = await create("saved:devbox", "agents", [
    { label: "refactor", layout: pane("agent-blocked", "agent") },
    { label: "notes", layout: pane("docs") },
  ]);
  made.devboxTrain = await create("saved:devbox", "ml-train", [{ layout: pane("agent-done", "train") }]);
  made.piHa = await create("saved:rpi", "home-assistant", [{ layout: pane("agent-error", "pytest") }]);
  made.docs = await create("local", "docs", [{ layout: pane("docs") }]);
  made.build = await create("local", "build", [{ layout: pane("build-watch", "watch") }]);
  const api = await create("local", "api-server", [
    {
      label: "api",
      layout: split("horizontal", 0.52, pane("api-server", "shell"), split("vertical", 0.5, pane("api-server", "build"), pane("agent-working", "agent"))),
    },
    { label: "logs", layout: pane("logs") },
    { label: "db", layout: pane("api-server") },
  ]);
  for (const id of ["local", ...remotes]) await page.refreshSessions(id).catch(() => {});
  if (!api) {
    report.error = "could not create the api-server session";
    return;
  }
  await page.openSession("local", { session_id: api.sid, label: api.label });
  await until(() => page.view()?.windows?.length === 3, 8000);
  await sleep(2500);
  // The visible commands: typed into the shells as if by hand.
  const [shell, build] = api.blocks[0];
  await write("local", api.sid, shell, "git log --oneline -5\r");
  await sleep(700);
  await write("local", api.sid, shell, "Get-ChildItem\r");
  await write("local", api.sid, build, "build\r");
  await write("local", api.sid, api.blocks[1][0], "tail-log\r");
  await write("local", api.sid, api.blocks[2][0], "Get-Content CHANGELOG.md\r");
  for (const c of [made.docs, made.devboxAgents] as (Created | null)[]) {
    const b = c?.blocks[1]?.[0] ?? c?.blocks[0]?.[0];
    if (c && b && c.label === "docs") await write("local", c.sid, b, "Get-ChildItem\r");
  }
  await sleep(2500);
  const first = page.view()?.windows?.[0];
  if (first) await page.focusTab(first);
  await sleep(800);

  if (what === "demo-split2") {
    // The "logs" tab split side by side with an agent: two panes under one title bar.
    await rex
      .call("local", "session.new_split", {
        session_id: api.sid, anchor_id: api.blocks[1][0], direction: "horizontal", side: "before", layout: pane("agent-working", "agent"), focus: false,
      })
      .catch(() => null);
    const logs = page.view()?.windows?.[1];
    if (logs) await page.focusTab(logs);
    await sleep(3000);
  }
  if (what === "demo-dash") page.setDash(true);
  if (what === "demo-menu") document.querySelector<HTMLButtonElement>('.more-wrap button[aria-label="More"]')?.click();
  if (what === "demo-settings") page.openSettings();
  if (what === "demo-palette") {
    await page.palette()?.show();
    await sleep(300);
    page.palette()?.setQuery("split");
  }
  if (what === "demo-gif") report.gif = await gifScript(page, api);
  await sleep(1200);
  report.sessions = Object.fromEntries(Object.entries({ ...made, api }).map(([k, v]) => [k, !!v]));
  report.servers = page.servers().map((s) => `${s.id}:${s.status ?? ""}`);
  report.panes = document.querySelectorAll(".pane").length;
}

/** What the animated demo shows; the capture script records frames meanwhile. */
async function gifScript(page: DemoPage, api: Created) {
  const start = Date.now();
  await sleep(1500);
  const ws = page.view()?.windows ?? [];
  for (const w of [ws[1], ws[2], ws[0]]) {
    if (!w) continue;
    await page.focusTab(w);
    await sleep(1100);
  }
  // A new split under the shell pane, running the demo shell too.
  const v = page.view();
  const win = v?.windows?.find((w: any) => w.window_id === v.active_window_id);
  const r = await rex
    .call("local", "session.new_split", {
      session_id: api.sid, anchor_id: win?.focused_block_id ?? api.blocks[0][0], direction: "vertical", side: "after", layout: pane("api-server"), focus: true,
    })
    .catch(() => null);
  await sleep(1500);
  const fresh = r?.block_id ?? page.view()?.windows?.find((w: any) => w.window_id === page.view()?.active_window_id)?.focused_block_id;
  if (fresh) await write("local", api.sid, fresh, "git --version\r");
  await sleep(1500);
  // The command palette, typed one letter at a time.
  const pal = page.palette();
  await pal?.show();
  await sleep(500);
  let q = "";
  for (const ch of "agent") {
    q += ch;
    pal?.setQuery(q);
    await sleep(220);
  }
  await sleep(1000);
  pal?.hide();
  page.setDash(true);
  await sleep(2600);
  page.setDash(false);
  await sleep(800);
  return { start, end: Date.now() };
}
