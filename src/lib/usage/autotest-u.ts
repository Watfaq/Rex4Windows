// Self-test for usage: REX4W_AUTOTEST=u-all (run with notes/run-u.ps1, which
// starts a throwaway server and prepares the fake transcripts folder).
//
// Expects:
// - REX4W_CLAUDE_HOME=<t>\claude with empty folders projects\C--proj-a and
//   projects\C--proj-b; <t>\proj (a folder for the fake Claude Code pane) and
//   <t>\bin\claude.exe (a copy of timeout.exe, so a pane runs "claude").
// - optional REX4W_TEST_SHELL (Git's sh.exe) for the remote-shell path.
// Never reads the user's own transcripts: the transcript files here are
// written by the test with a fixed timeline and the clock is pinned.
//
// u-shot:<theme>:<card|dash>: same fixture at a larger scale, then leaves the
// hover card or the dashboard open for a PrintWindow screenshot.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { rex, leaves, type Win } from "../rex";
import { setSetting, settings, settingsReady, type ThemePref } from "../settings.svelte";
import { resources } from "./resources.svelte";
import { matchPanes, type URow } from "./sessions";
import { placeName, newerUse, claude, type Summary, type USession } from "./claude.svelte";
import { openSettings, ui } from "../settings.svelte";
import { visibility } from "./poll.svelte";
import { paneIndex } from "./panes.svelte";
import { parseResetText, tokensOf } from "./format";
import { procs } from "../procinfo.svelte";
import { groupUsage, projectDir } from "./group";
import { codex } from "./codex.svelte";

const SID_X = "0199aaaa-0000-7000-8000-00000000c0de";
/** What its 1.2M tokens in (1M of them cached) and 34K out cost: GPT-5.5 at $5, $0.50 and $30 a million. */
const COST_X = "2.5200";
/** Split the fake Claude pane: a stand-in codex.exe in the same folder. */
async function fakeCodex(c: Ctx, fc: { session: string; block: string }, proj: string, bin: string) {
  const before = new Set(leaves(c.activeWindow()!.layers[0].layout).map((b) => b.block_id));
  await c.act("session.new_split", { anchor_id: fc.block, direction: "horizontal", side: "after", focus: false, layout: { block: { flavor: "com.superlogical.terminal.shell" } } });
  let block = "";
  await until(() => !!(block = leaves(c.activeWindow()!.layers[0].layout).find((b) => !before.has(b.block_id))?.block_id ?? ""), 8000, c.sleep);
  await c.sleep(2500);
  await rex.call("local", "com.superlogical.terminal.write", { session_id: fc.session, block_id: block, args: { data: `Set-Location '${proj}'; & '${bin.replace(/claude\.exe$/, "codex.exe")}' /t 600 /nobreak\r` } });
  return block;
}
/** A Codex session file with its plan limits (Plus: 5 hours and a week), next to the Claude fixture. */
async function writeCodex(root: string, cwd = "C:\\none", five = true) {
  const base = root.replace(/[\\/]claude[\\/]?$/i, "");
  const line = {
    timestamp: new Date(NOW - 60e3).toISOString(),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: { input_tokens: 1_200_000, cached_input_tokens: 1_000_000, cache_write_input_tokens: 0, output_tokens: 34_000, total_tokens: 1_234_000 } },
      rate_limits: {
        limit_id: "codex",
        primary: five ? { used_percent: 62.5, window_minutes: 300, resets_at: Math.round((NOW + 2 * 3600e3) / 1000) } : { used_percent: 3, window_minutes: 10080, resets_at: Math.round((NOW + 6 * 86400e3) / 1000) },
        secondary: five ? { used_percent: 17, window_minutes: 10080, resets_at: Math.round((NOW + 5 * 86400e3) / 1000) } : null,
        plan_type: five ? "plus" : "pro",
        rate_limit_reached_type: null,
      },
    },
  };
  const meta = { timestamp: line.timestamp, type: "session_meta", payload: { id: SID_X, cwd, originator: "codex-tui", source: "cli" } };
  const turn = { timestamp: line.timestamp, type: "turn_context", payload: { cwd, model: "gpt-5.5" } };
  await invoke("rex_write_text_file", { path: `${base}\\codex\\sessions\\2026\\12\\07\\rollout-2026-12-07T15-00-00-test.jsonl`, contents: [meta, turn, line].map((x) => JSON.stringify(x) + "\n").join("") });
  await codex.refresh("local");
}

type Ctx = {
  newSession: (server: string, label: string) => Promise<unknown>;
  act: (method: string, payload: Record<string, unknown>) => Promise<any>;
  sleep: (ms: number) => Promise<unknown>;
  current: () => { server: string; session_id: string } | null;
  activeWindow: () => Win | null;
  servers: () => { id: string; status: string }[];
  openDash: () => Promise<unknown>;
  closeDash: () => void;
};

const Z = (s: string) => Date.parse(s);
/** The pinned clock: 2026-12-07 15:30 UTC; "today" starts at 00:00 UTC. */
export const NOW = Z("2026-12-07T15:30:00Z");
export const DAY_START = Z("2026-12-07T00:00:00Z");

type Rec = { ts: string; sid: string; cwd: string; id: string; model: string; i: number; o: number; cr?: number; cw5?: number; cw1?: number };

function line(r: Rec, scale: number) {
  const usage: Record<string, unknown> = {
    input_tokens: r.i * scale,
    output_tokens: r.o * scale,
    cache_creation_input_tokens: ((r.cw5 ?? 0) + (r.cw1 ?? 0)) * scale,
    cache_read_input_tokens: (r.cr ?? 0) * scale,
    cache_creation: { ephemeral_5m_input_tokens: (r.cw5 ?? 0) * scale, ephemeral_1h_input_tokens: (r.cw1 ?? 0) * scale },
    service_tier: "standard",
  };
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    userType: "external",
    cwd: r.cwd,
    sessionId: r.sid,
    version: "2.1.0",
    type: "assistant",
    uuid: `u-${r.id}`,
    timestamp: r.ts,
    requestId: `req_${r.id}`,
    message: { id: `msg_${r.id}`, type: "message", role: "assistant", model: r.model, content: [{ type: "text", text: "ok" }], usage },
  });
}

function limitLine(ts: string, sid: string, cwd: string, text: string) {
  return JSON.stringify({
    cwd,
    sessionId: sid,
    type: "assistant",
    timestamp: ts,
    isApiErrorMessage: true,
    message: { id: `msg_lim_${ts}`, model: "<synthetic>", role: "assistant", content: [{ type: "text", text }], usage: { input_tokens: 0, output_tokens: 0 } },
  });
}

export const SID_A = "aaaaaaaa-0000-4000-8000-00000000000a";
export const SID_B = "bbbbbbbb-0000-4000-8000-00000000000b";
export const SID_C = "cccccccc-0000-4000-8000-00000000000c";
/** The made-up account every fixture host is signed in to. */
export const ACCOUNT = "00000000-test-4000-8000-0000000acc01";
const S45 = "claude-sonnet-4-5-20250929";
const O45 = "claude-opus-4-5-20251101";

/** Write the fixture; returns paths. `scale` multiplies every token count. */
async function writeFixture(root: string, scale: number) {
  const base = root.replace(/[\\/]claude[\\/]?$/i, "");
  const proj = `${base}\\proj`;
  const fileA = `${root}\\projects\\C--proj-a\\${SID_A}.jsonl`;
  const fileB = `${root}\\projects\\C--proj-b\\${SID_B}.jsonl`;
  const a: string[] = [
    line({ ts: "2026-11-28T09:15:00Z", sid: SID_A, cwd: proj, id: "r0", model: S45, i: 100, o: 100 }, scale),
    line({ ts: "2026-12-05T12:20:00Z", sid: SID_A, cwd: proj, id: "r1", model: S45, i: 1000, o: 500, cr: 10000, cw5: 2000 }, scale),
    // A user line and a non-usage line are skipped.
    JSON.stringify({ type: "user", timestamp: "2026-12-07T09:39:00Z", sessionId: SID_A, cwd: proj, message: { role: "user", content: "hi" } }),
    line({ ts: "2026-12-07T09:40:00Z", sid: SID_A, cwd: proj, id: "r2", model: O45, i: 200, o: 1000, cr: 50000, cw1: 1000 }, scale),
    line({ ts: "2026-12-07T14:10:00Z", sid: SID_A, cwd: proj, id: "r4", model: O45, i: 400, o: 600, cr: 20000 }, scale),
    // The same reply again (Claude Code writes one line per content block): counted once.
    line({ ts: "2026-12-07T14:10:01Z", sid: SID_A, cwd: proj, id: "r4", model: O45, i: 400, o: 600, cr: 20000 }, scale),
    // A 5-hour limit whose reset already passed, and a weekly limit still ahead (exact).
    limitLine("2026-12-07T13:59:30Z", SID_A, proj, `Claude AI usage limit reached|${Z("2026-12-07T14:00:00Z") / 1000}`),
    limitLine("2026-12-07T15:00:00Z", SID_A, proj, "Weekly limit reached ∙ resets Dec 12, 1pm (UTC)"),
  ];
  const b: string[] = [line({ ts: "2026-12-07T13:59:00Z", sid: SID_B, cwd: "C:\\elsewhere\\b", id: "r3", model: S45, i: 300, o: 700 }, scale)];
  // Which account: only oauthAccount's id and email are read, never tokens.
  const acct = JSON.stringify({ numStartups: 1, oauthAccount: { accountUuid: ACCOUNT, emailAddress: "dev@example.com", organizationName: "Example" } }, null, 2);
  await invoke("rex_write_text_file", { path: `${root}\\.claude.json`, contents: acct });
  // A second machine's transcripts (the test shell reads them when
  // REX4W_TEST_SHELL_CLAUDE_HOME points here), same account.
  const c: string[] = [
    line({ ts: "2026-12-07T14:25:00Z", sid: SID_C, cwd: "/home/dev/api", id: "c1", model: S45, i: 500, o: 900, cr: 30000, cw5: 4000 }, scale),
    line({ ts: "2026-12-07T15:05:00Z", sid: SID_C, cwd: "/home/dev/api", id: "c2", model: S45, i: 300, o: 1200, cr: 42000 }, scale),
  ];
  await invoke("rex_write_text_file", { path: `${base}\\claude2\\projects\\-home-dev-api\\${SID_C}.jsonl`, contents: c.join("\n") + "\n" });
  await invoke("rex_write_text_file", { path: `${base}\\claude2\\.claude.json`, contents: acct });
  await invoke("rex_write_text_file", { path: fileA, contents: a.join("\n") + "\n" });
  await invoke("rex_write_text_file", { path: fileB, contents: b.join("\n") + "\n" });
  return { proj, fileA, fileB, b, bin: `${base}\\bin\\claude.exe` };
}

const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 1e-9;

async function until(f: () => boolean, ms: number, sleep: (ms: number) => Promise<unknown>) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return true;
    await sleep(200);
  }
  return f();
}

/** Start a pane running the fake claude in the project folder; returns its block. */
async function fakeClaude(c: Ctx, proj: string, bin: string) {
  await c.newSession("local", "rex4w-test-u");
  await c.sleep(2500);
  const cur = c.current()!;
  const block = c.activeWindow()?.focused_block_id ?? leaves(c.activeWindow()!.layers[0].layout)[0].block_id;
  await rex.call("local", "com.superlogical.terminal.write", {
    session_id: cur.session_id,
    block_id: block,
    args: { data: `Set-Location '${proj}'; & '${bin}' /t 600 /nobreak\r` },
  });
  return { session: cur.session_id, block };
}

export async function autotestU(name: string, report: Record<string, any>, c: Ctx) {
  const checks: Record<string, boolean> = {};
  report.checks = checks;
  const ok = (k: string, v: boolean) => (checks[k] = v);
  const sleep = c.sleep;

  // The transcript root (REX4W_CLAUDE_HOME) as the Rust side sees it.
  const first = await invoke<Summary>("usage_claude", { server: "local", nowMs: NOW, dayStartMs: DAY_START });
  const root = first.root;
  report.root = root;
  if (!root || !/rex4w-test-u/i.test(root)) throw new Error(`unexpected transcript root ${root}`);

  if (name.startsWith("u-shot:")) return shot(name, report, c, root);

  // ---- 1. resources for This PC appear and update
  ok("resources: local polled", await until(() => resources.hosts.local?.res?.cpu != null, 15000, sleep));
  const r1 = resources.hosts.local?.res;
  const t1 = resources.ticks;
  await until(() => resources.ticks >= t1 + 2, 12000, sleep);
  const r2 = resources.hosts.local?.res;
  report.resources = { cpu: r2?.cpu, mem_used: r2?.mem_used, mem_total: r2?.mem_total, cores: r2?.cores, history: resources.hosts.local?.cpu.length };
  ok("resources: numbers", !!r2 && r2.mem_total > 0 && r2.mem_used > 0 && r2.mem_used < r2.mem_total && r2.cores > 0 && r2.cpu! >= 0 && r2.cpu! <= 100);
  ok("resources: update", !!r1 && !!r2 && r2.at > r1.at && (resources.hosts.local?.cpu.length ?? 0) >= 3);
  // A server's meter is in the Servers view; a test's window starts in Projects.
  const view = settings["sidebar.view"];
  settings["sidebar.view"] = "servers";
  ok("sidebar meter shown", await until(() => !!document.querySelector('[data-meter="local"] [data-cpu]'), 4000, sleep));
  settings["sidebar.view"] = view;

  // ---- 2. parse the fixture with exact numbers
  const fx = await writeFixture(root, 1);
  invoke("usage_forget", { server: "local" });
  claude.clock = { now: NOW, dayStart: DAY_START };
  await claude.refresh("local");
  const s = claude.hosts.local.sum!;
  report.summary = { today: s.today, week: s.week, block: s.block, weekly: s.weekly, limits: s.limits, records: s.records, files: s.files, error: s.error };
  ok("parse: records (dedupe)", s.records === 5);
  ok("parse: account", s.account?.uuid === ACCOUNT);
  ok("parse: today tokens", s.today.input === 900 && s.today.output === 2300 && s.today.cache_read === 70000 && s.today.cache_write === 1000 && s.today.messages === 3);
  ok("parse: today cost", near(s.today.cost, 0.0994));
  ok("parse: week", tokensOf(s.week) === 87700 && near(s.week.cost, 0.1204) && s.week.messages === 4);
  ok("5h window", s.block?.start === Z("2026-12-07T14:00:00Z") && s.block?.end === Z("2026-12-07T19:00:00Z") && s.block.active && tokensOf(s.block.totals) === 21000 && near(s.block.totals.cost, 0.027));
  ok("weekly window (estimate)", s.weekly?.start === Z("2026-12-05T12:00:00Z") && s.weekly?.end === Z("2026-12-12T12:00:00Z") && near(s.weekly.totals.cost, 0.1204));
  const sa = s.sessions.find((x) => x.id === SID_A);
  const sb = s.sessions.find((x) => x.id === SID_B);
  ok("per session", !!sa && !!sb && near(sa.totals.cost, 0.1108) && near(sb.totals.cost, 0.0114) && near(sa.window.cost, 0.027) && near(sa.today.cost, 0.088));
  ok("limits read", s.limits.length === 2 && s.limits.some((l) => l.reset_ms === Z("2026-12-07T14:00:00Z")) && s.limits.some((l) => l.kind === "weekly"));
  const rs = claude.resets("local");
  report.resets = rs;
  const five = rs.find((r) => r.kind === "5h");
  const week = rs.find((r) => r.kind === "weekly");
  ok("5h reset: estimate (past limit ignored)", !!five && !five.exact && five.end === Z("2026-12-07T19:00:00Z"));
  ok("weekly reset: exact from limit text", !!week && week.exact && week.end === Z("2026-12-12T13:00:00Z"));
  ok("reset text parsing", parseResetText("5-hour limit reached ∙ resets 3pm (UTC)", Z("2026-12-07T10:00:00Z")) === Z("2026-12-07T15:00:00Z") &&
    parseResetText("resets 9:30am (UTC)", Z("2026-12-07T10:00:00Z")) === Z("2026-12-08T09:30:00Z"));
  ok("matchPanes", (() => {
    const m = matchPanes([{ key: "x|1|b", cwd: "C:\\P\\" }, { key: "x|1|a", cwd: "c:\\p" }], [
      { ...sa!, id: "old", cwd: "C:\\p", last: 1 },
      { ...sa!, id: "new", cwd: "C:/P", last: 2 },
    ] as USession[]);
    return m["x|1|a"]?.id === "new" && m["x|1|b"]?.id === "old";
  })());

  // ---- 3. incremental read: append a line, only its bytes are read
  const before = s.bytes_read;
  const added = line({ ts: "2026-12-07T15:00:00Z", sid: SID_B, cwd: "C:\\elsewhere\\b", id: "r7", model: S45, i: 10, o: 10 }, 1) + "\n";
  await invoke("rex_write_text_file", { path: fx.fileB, contents: fx.b.join("\n") + "\n" + added });
  await claude.refresh("local");
  const s2 = claude.hosts.local.sum!;
  const addedBytes = new TextEncoder().encode(added).length;
  report.incremental = { before, after: s2.bytes_read, addedBytes, today: s2.today };
  ok("incremental: only appended bytes", s2.bytes_read - before === addedBytes);
  ok("incremental: totals update", s2.today.messages === 4 && s2.today.input === 910 && near(s2.today.cost, 0.0994 + 0.00018));
  await claude.refresh("local");
  ok("incremental: unchanged file not read", claude.hosts.local.sum!.bytes_read === s2.bytes_read);

  // ---- 4. the remote-shell path (Git's sh standing in for ssh), same files
  try {
    await invoke("usage_resources", { server: "shell:test", pids: [] });
    await sleep(1200);
    const rr = await invoke<any>("usage_resources", { server: "shell:test", pids: [] });
    await claude.refresh("shell:test");
    const rc = claude.hosts["shell:test"].sum!;
    report.shell = { cpu: rr.cpu, mem_total: rr.mem_total, os: rr.os, today: rc.today, files: rc.files, error: rc.error, root: rc.root, account: rc.account };
    ok("shell: resources", rr.mem_total > 0 && rr.cpu != null);
    ok("shell: transcripts match local", rc.today.messages === 4 && near(rc.today.cost, s2.today.cost) && rc.records === 6);
    ok("shell: account from .claude.json", rc.account?.uuid === ACCOUNT && rc.account?.email === "dev@example.com");
    // Both hosts read the same replies: one account, each reply counted once.
    await claude.refreshAccounts();
    const acc = claude.accountOf("local");
    report.account = acc && { account: acc.account, today: acc.today, block: acc.block, hosts: acc.hosts.map((h) => ({ server: h.server, today: h.today.messages, block: h.block.cost })) };
    ok("account: hosts merged", claude.accounts.length === 1 && acc?.account?.uuid === ACCOUNT && acc.hosts.length === 2 && claude.accountOf("shell:test") === acc);
    ok("account: replies deduped across hosts", acc?.today.messages === 4 && near(acc.today.cost, s2.today.cost));
    ok("account: 5h window", acc?.block?.start === Z("2026-12-07T14:00:00Z") && claude.resets("shell:test").find((r) => r.kind === "5h")?.end === Z("2026-12-07T19:00:00Z"));
  } catch (e) {
    report.shell = `${e}`;
  }

  // ---- 5. per-pane match: a pane running "claude" in the project folder
  const fc = await fakeClaude(c, fx.proj, fx.bin);
  report.pane = fc;
  const matched = await until(() => claude.pane("local", fc.session, fc.block)?.id === SID_A, 20000, sleep);
  report.paneFg = procs.get("local", fc.session, fc.block)?.fg;
  ok("pane matched to session", matched);
  ok("pane header badge", await until(() => !!document.querySelector(`.panes .ph[data-block="${fc.block}"] [data-pane-usage="${SID_A}"]`), 5000, sleep));
  // Per-pane process tree numbers.
  const un = resources.want("local");
  paneIndex.stale("local");
  resources.kick();
  ok("pane resources", await until(() => !!resources.hosts.local?.panes.find((p) => p.block === fc.block && p.mem > 0 && p.count >= 2), 15000, sleep));
  report.paneRes = resources.hosts.local?.panes.find((p) => p.block === fc.block);
  un();

  // ---- 6. hover card and dashboard
  ok("server rows: no Claude quota", !document.querySelector('[data-meter] [data-window], [data-meter] .r2'));
  ok("sidebar: one account meter", await until(() => document.querySelectorAll("[data-account-meter]").length === 1, 8000, sleep));
  // The official use: what the status line script keeps, the newest over the account's machines.
  {
    const s = (iso: string) => Z(iso) / 1000;
    const keep = async (o: object) => {
      await invoke("rex_write_text_file", { path: `${root}\\rex4w-usage.json`, contents: JSON.stringify(o) + "\n" });
      await claude.refresh("local");
      await claude.refresh("shell:test");
    };
    const at = NOW / 1000 - 30;
    ok("official: none yet, said so", claude.officialOf(claude.accountOf("local")!).length === 0);
    await keep({ host: "pc", five_hour: { used_percentage: 43.6, resets_at: s("2026-12-07T18:00:00Z"), at }, seven_day: { used_percentage: 81, resets_at: s("2026-12-11T08:00:00Z"), at } });
    const o = claude.officialOf(claude.accountOf("local")!);
    report.official = o;
    ok("official: read, here and over a shell", o.length === 2 && o[0].pct === 43.6 && o[0].end === Z("2026-12-07T18:00:00Z") && o[1].pct === 81 && claude.hosts["shell:test"].sum?.official?.five_hour?.used_percentage === 43.6);
    const w = (used_percentage: number, resets_at: number, at: number) => ({ used_percentage, resets_at, at });
    ok("official: the newest wins, not an idle session's old number", newerUse(w(5, 20000, 1), w(90, 2000, 9)) && !newerUse(w(40, 2000, 9), w(43, 2030, 1)) && newerUse(w(43, 2000, 9), w(43, 2000, 1)));
    ok("official: it is the main number", await until(() => [...document.querySelectorAll<HTMLElement>("[data-account-meter] [data-line-pct]")].map((x) => x.textContent).join() === "44%,81%", 4000, sleep));
    ok("official: fresh, so no age on the line", !document.querySelector("[data-line-old]"));
    claude.clock = { now: NOW + 25 * 60e3, dayStart: DAY_START };
    ok("official: old numbers say since when", await until(() => /updated 25m ago/.test(document.querySelector("[data-line-old]")?.textContent ?? ""), 4000, sleep));
    claude.clock = { now: NOW, dayStart: DAY_START };
  }
  // Codex's plan limits: in the same box as Claude's, and in the same card.
  await writeCodex(root, fx.proj);
  report.codex = codex.byHost.local;
  ok("codex: read", codex.byHost.local?.main?.plan === "plus" && codex.byHost.local.main.windows.length === 2 && codex.byHost.local.main.windows[0].used_percent === 62.5);
  ok("codex: one box with Claude's", await until(() => document.querySelectorAll("[data-account-meter]").length === 1 && document.querySelectorAll("[data-account-meter] [data-codex-line]").length === 2, 4000, sleep));
  ok("codex: its numbers", [...document.querySelectorAll<HTMLElement>("[data-account-meter] [data-codex-line] .k, [data-account-meter] [data-codex-line] [data-codex-pct]")].map((x) => x.textContent).join() === "5h,63%,Week,17%");
  const xb = await fakeCodex(c, fc, fx.proj, fx.bin);
  ok("codex: pane matched to its session", await until(() => codex.pane("local", fc.session, xb)?.id === SID_X, 20000, sleep) && !claude.pane("local", fc.session, xb) && !codex.pane("local", fc.session, fc.block));
  await c.act("session.focus_block", { block_id: xb });
  ok("codex: pane header badge", await until(() => document.querySelector<HTMLElement>(`.panes .ph[data-block="${xb}"] [data-pane-usage="${SID_X}"][data-agent="codex"][data-cost="${COST_X}"]`)?.dataset.tokens === "1234000", 5000, sleep));
  await c.act("session.focus_block", { block_id: fc.block });
  settings["sidebar.view"] = "servers";
  await sleep(1000); // A focus change closes popovers.
  paneIndex.stale("local");
  const meter = document.querySelector<HTMLElement>('[data-meter="local"] .line');
  meter?.click();
  ok("codex: in the server's card", await until(() => !!document.querySelector(`[data-usage-card="local"] [data-use-pane="${SID_X}"]`), 25000, sleep));
  report.codexCard = { open: !!document.querySelector('[data-usage-card="local"]'), xb, panes: resources.hosts.local?.panes.map((p) => [p.block, p.cpu, p.mem]), text: document.querySelector('[data-usage-card="local"]')?.textContent };
  meter?.click();
  settings["sidebar.view"] = view;
  await sleep(300);
  // A plan with a weekly window only: said, and nothing of the old plan's 5 hours is kept.
  await writeCodex(root, fx.proj, false);
  ok("codex: weekly only", await until(() => [...document.querySelectorAll<HTMLElement>("[data-account-meter] [data-codex-line]")].map((x) => x.dataset.codexLine).join() === "10080", 4000, sleep));
  document.querySelector<HTMLElement>("[data-account-meter] .line")?.click();
  ok("codex: no 5-hour limit, said so", await until(() => !!document.querySelector("[data-account-card] [data-codex-no5h]"), 4000, sleep));
  document.querySelector<HTMLElement>("[data-account-meter] .line")?.click();
  await writeCodex(root, fx.proj);
  await sleep(300);
  const line1 = document.querySelector<HTMLElement>(`[data-account-meter="${ACCOUNT}"] .line`);
  line1?.click();
  ok("card: Codex too", await until(() => !!document.querySelector("[data-account-card] [data-codex-card]") && document.querySelectorAll("[data-account-card] [data-codex-window] [data-codex-pct]").length === 2, 4000, sleep));
  ok("card: official first, the estimate folded", await until(() => document.querySelectorAll("[data-account-card] [data-official-pct]").length === 2, 4000, sleep) && !document.querySelector("[data-account-card] [data-window]"));
  document.querySelector<HTMLElement>("[data-account-card] [data-usage-details]")?.click();
  await until(() => !!document.querySelector('[data-account-card] [data-window="5h"] [data-reset]'), 4000, sleep);
  const resetEl = document.querySelector<HTMLElement>('[data-account-card] [data-window="5h"] [data-reset]');
  ok("card: 5h reset shown", resetEl?.dataset.reset === `${Z("2026-12-07T19:00:00Z")}`);
  ok("card: exact weekly chip", !!document.querySelector('[data-account-card] [data-window="weekly"] .chip.exact'));
  ok("card: device count", document.querySelector<HTMLElement>("[data-account-card] [data-devices]")?.dataset.devices === "2");
  line1?.click();
  await c.openDash();
  ok("dashboard: Codex in the strip", await until(() => /Plus.*Today.*\$2\.52.*5h.*63%.*Week.*17%/s.test(document.querySelector("[data-codex-strip]")?.textContent ?? ""), 4000, sleep));
  [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent?.trim() === "Usage")?.click();
  ok("dashboard: session row with pane", await until(() => document.querySelector<HTMLElement>(`tr[data-usage-session="${SID_A}"]`)?.dataset.pane === fc.block, 8000, sleep));
  ok("dashboard: Codex's limits", document.querySelectorAll("[data-usage-codex] [data-codex-window]").length === 2);
  const xr = document.querySelector<HTMLElement>(`[data-usage-table="codex"] tr[data-usage-session="${SID_X}"]`);
  ok("dashboard: Codex session row with pane", xr?.dataset.pane === xb && !!xr.querySelector(`[data-cost="${COST_X}"]`));
  ok("dashboard: account card", !!document.querySelector(`.hostcard [data-usage-account="${ACCOUNT}"]`));
  document.querySelector<HTMLElement>(".hostcard [data-usage-details]")?.click();
  await sleep(200);
  // shell:test read only replies local already counted, so it has no share of its own.
  ok("dashboard: by device", !!document.querySelector('.hostcard [data-device="local"]') && !document.querySelector('.hostcard [data-device="shell:test"]'));
  // Grouped by project: the session's row sits under its project's header, which folds it.
  let gh = document.querySelector<HTMLElement>(`tr[data-usage-session="${SID_A}"]`)?.previousElementSibling as HTMLElement | null;
  while (gh && !gh.matches("tr.ghead")) gh = gh.previousElementSibling as HTMLElement | null;
  const ghName = gh?.dataset.usageGroup;
  // The same session can show under two hosts (shell:test reads this PC's transcripts too).
  const nA = () => document.querySelectorAll(`tr[data-usage-session="${SID_A}"]`).length;
  const nBefore = nA();
  ok("dashboard: project group", !!gh && gh.dataset.open === "true" && !!gh.querySelector("[data-group-cost]"));
  gh?.click();
  ok("dashboard: group folds", await until(() => nA() === nBefore - 1, 3000, sleep) && Object.values(JSON.parse(localStorage.getItem("rex4w.usageOpen") ?? "{}")).includes(false));
  document.querySelector<HTMLElement>(`tr.ghead[data-usage-group="${ghName}"]`)?.click();
  ok("dashboard: group unfolds", await until(() => nA() === nBefore, 3000, sleep));
  localStorage.removeItem("rex4w.usageOpen");
  c.closeDash();

  // ---- 6b. grouping (synthetic)
  {
    const T = (cost: number) => ({ input: cost * 1000, output: 0, cache_read: 0, cache_write: 0, cost, messages: 1 });
    let n = 0;
    const mk = (server: string, cwd: string, cost: number, pane = false): URow => ({
      server,
      s: { id: `g${n++}`, cwd, last: n, model: "m", totals: T(cost), today: T(0) },
      pane: pane ? { session: "s", block: "b" } : null,
    });
    const rows: URow[] = [];
    // Big project: 3 large sessions, 9 tiny ones (one of them in a pane), and a worktree session.
    for (const c of [30, 20, 10]) rows.push(mk("local", "C:/work/big", c));
    for (let i = 0; i < 9; i++) rows.push(mk("local", "C:/work/big", 0.1, i === 0));
    rows.push(mk("local", "C:/work/big/.claude/worktrees/x", 5));
    // Middle project; the same folder on another host is its own group.
    rows.push(mk("local", "/home/u/mid", 20), mk("wsl", "/home/u/mid", 10));
    // Tiny projects, each well under 1%.
    for (let i = 0; i < 4; i++) rows.push(mk("local", `/home/u/tiny${i}`, 0.05));
    const g = groupUsage(rows);
    const big = g.find((x) => x.label === "work/big");
    const others = g.find((x) => x.key === "others");
    report.grouping = g.map((x) => ({ label: x.label, cost: +x.total.cost.toFixed(2), shown: x.shown.length, folded: x.folded.length, groups: x.groups?.length }));
    ok("group: worktree in its project", projectDir("C:/work/big/.claude/worktrees/x") === "C:/work/big" && !!big && big.shown.length + big.folded.length === 13);
    ok("group: sorted by usage", g[0] === big && g.slice(0, -1).every((x, i, a) => i === 0 || a[i - 1].total.cost >= x.total.cost));
    ok("group: top shown, tiny folded, pane kept", big?.shown.length === 6 && big.folded.length === 7 && big.shown.some((r) => r.pane) && Math.abs(big.foldedTotal.cost - 0.7) < 1e-9);
    ok("group: per host", g.filter((x) => x.label === "u/mid").length === 2);
    ok("group: tiny projects in Others", others?.groups?.length === 4 && g[g.length - 1] === others && Math.abs(others.total.cost - 0.2) < 1e-9);
    ok("group: one tiny alone stays", !groupUsage(rows.filter((r) => !/tiny[123]/.test(r.s.cwd))).some((x) => x.key === "others"));
  }

  // WSL distros are read too, though they are no servers (the test shell stands in for one).
  {
    const real = claude.wslIds;
    ok("wsl: none is read in self-tests", (await real()).length === 0);
    delete claude.hosts["shell:test"];
    await invoke("usage_forget", { server: "shell:test" });
    claude.wslIds = async () => ["shell:test"];
    claude.kick();
    ok("wsl: a distro's Claude Code counts in the account", await until(() => (claude.hosts["shell:test"]?.sum?.records ?? 0) > 0 && claude.accountOf("shell:test")?.hosts.length === 2, 40000, sleep));
    report.wslTick = { ids: await claude.wslIds(), ticks: claude.ticks, host: claude.hosts["shell:test"]?.error, records: claude.hosts["shell:test"]?.sum?.records, hosts: claude.accountOf("shell:test")?.hosts.length, visible: visibility.visible };
    ok("wsl: its name, all of it read, and when", placeName("wsl:Debian") === "WSL: Debian" && claude.hosts["shell:test"]?.sum?.behind === 0 && Date.now() - (claude.hosts["shell:test"]?.at ?? 0) < 30000);
    // Settings lists the same places, puts the status line in on a click and takes it out again.
    const file = `${root}\\settings.json`;
    const theirs = '{\n  "model": "opus",\n  "statusLine": { "type": "command", "command": "echo mine" }\n}\n';
    await invoke("rex_write_text_file", { path: file, contents: theirs });
    openSettings("usage");
    const row = (id: string) => document.querySelector<HTMLElement>(`[data-official-setup] [data-place="${id}"]`);
    const is = (id: string, s: string) => until(() => row(id)?.dataset.state === s, 15000, sleep);
    const settingsNow = async () => (await invoke<any>("usage_statusline", { server: "local" })).state;
    ok("setup: every place listed, nothing put in by itself", (await is("local", "theirs")) && (await is("shell:test", "theirs")));
    row("shell:test")?.querySelector("button")?.click();
    ok("setup: a click puts it in, over a shell", (await is("shell:test", "wrapped")) && (await settingsNow()) === "wrapped");
    row("shell:test")?.querySelector("button")?.click();
    ok("setup: and takes it out", (await is("shell:test", "theirs")) && (await settingsNow()) === "theirs");
    row("local")?.querySelector("button")?.click();
    ok("setup: this PC too", (await is("local", "wrapped")) && (await settingsNow()) === "wrapped");
    row("local")?.querySelector("button")?.click();
    ok("setup: and out again", (await is("local", "theirs")) && (await settingsNow()) === "theirs");
    ui.settingsOpen = false;
    claude.wslIds = real;
  }

  // ---- 7. polling stops while the window is hidden
  const w = getCurrentWindow();
  // A test's window is shown without Tauri knowing (show_without_activating), and hide() does
  // nothing to a window it thinks is hidden: show() first, still off-screen.
  await w.show();
  await w.hide();
  await sleep(2500);
  const rt = resources.ticks;
  const ct = claude.ticks;
  await sleep(7000);
  report.hidden = { visible: visibility.visible, resTicks: resources.ticks - rt, claudeTicks: claude.ticks - ct };
  ok("paused while hidden", !visibility.visible && resources.ticks === rt && claude.ticks === ct);
  await w.show();
  ok("resumes when shown", await until(() => resources.ticks > rt, 8000, sleep));

  // Clean up the test session.
  await rex.call("local", "session.destroy", { session_id: fc.session }).catch(() => {});
  claude.clock = null;
  report.ok = Object.values(checks).every(Boolean);
}

/** Screenshot setup: a bigger fixture, a fake Claude pane, then the card or the dashboard. */
async function shot(name: string, report: Record<string, any>, c: Ctx, root: string) {
  const [, theme = "dark", what = "card"] = name.split(":");
  await settingsReady();
  setSetting("appearance.theme", theme as ThemePref);
  setSetting("appearance.backdrop", "solid");
  const fx = await writeFixture(root, 420);
  invoke("usage_forget", { server: "local" });
  claude.clock = { now: NOW, dayStart: DAY_START };
  await invoke("rex_write_text_file", { path: `${root}\\rex4w-usage.json`, contents: JSON.stringify({ host: "pc", five_hour: { used_percentage: 43.6, resets_at: Z("2026-12-07T18:00:00Z") / 1000, at: NOW / 1000 - 30 }, seven_day: { used_percentage: 81, resets_at: Z("2026-12-11T08:00:00Z") / 1000, at: NOW / 1000 - 30 } }) });
  await claude.refresh("local");
  await writeCodex(root, `${root.replace(/[\\/]claude[\\/]?$/i, "")}\\proj`);
  // The test shell stands in for a second machine on the same account.
  await invoke("usage_forget", { server: "shell:test" });
  await claude.refresh("shell:test").catch(() => {});
  const fc = await fakeClaude(c, fx.proj, fx.bin);
  await until(() => claude.pane("local", fc.session, fc.block)?.id === SID_A, 20000, c.sleep);
  // A second pane next to it, for a fuller view.
  await c.act("session.new_split", { anchor_id: fc.block, direction: "horizontal", side: "after", focus: false, layout: { block: { flavor: "com.superlogical.terminal.shell" } } });
  await c.sleep(2500);
  await until(() => (resources.hosts.local?.cpu.length ?? 0) >= 12, 45000, c.sleep);
  if (what === "card") {
    settings["sidebar.view"] = "servers";
    await c.sleep(500);
    document.querySelector<HTMLElement>('[data-meter="local"] .line')?.click();
    await until(() => (resources.hosts.local?.panes.filter((p) => p.cpu != null).length ?? 0) > 1, 15000, c.sleep);
  } else if (what === "account") {
    await until(() => !!document.querySelector("[data-account-meter] .line"), 15000, c.sleep);
    document.querySelector<HTMLElement>("[data-account-meter] .line")?.click();
  } else if (what === "setup") {
    openSettings("usage");
  } else {
    await c.openDash();
    await c.sleep(300);
    [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent?.trim() === "Usage")?.click();
  }
  await c.sleep(1500);
  report.theme = document.documentElement.dataset.theme;
  const card = document.querySelector<HTMLElement>("[data-usage-card], [data-account-card]");
  report.layout = { inner: [innerWidth, innerHeight], dpr: devicePixelRatio, card: card ? [card.offsetTop, card.offsetHeight, card.getBoundingClientRect().top, card.style.cssText] : null };
  report.ready = true;
}
