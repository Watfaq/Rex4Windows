// Shared by the self-tests that start Claude or Codex from a menu (autotestPG, autotestWT): a
// stand-in runs instead of the real one, and the calls show how it was started.
import { rex, callWatchers, SHELL } from "./rex";

const MARK = "rex4w-agent";
/** Prints a mark, runs a while and ends: the same words in PowerShell and sh. */
const STAND_IN = `echo ${MARK}; sleep 3`;

async function until<T>(f: () => T | Promise<T>, ms = 15000, step = 150): Promise<T | undefined> {
  for (let t = 0; t < ms; t += step) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return undefined;
}

/** The program tiles of an open "New session" or "New tab" menu, as written (not their icons' titles). */
export const programsIn = (menu: HTMLElement | null | undefined) => [...(menu?.querySelectorAll("[data-new-program] > span:last-child") ?? [])].map((x) => x.textContent?.trim()).join("|");

/** The place and program of an open "New session" or "New tab" menu (ui/NewMenu). */
export function pickNew(menu: HTMLElement | null | undefined, where: string, program: string) {
  menu?.querySelector<HTMLElement>(`[data-new-where="${where}"]`)?.click();
  menu?.querySelector<HTMLElement>(`[data-new-program="${program}"]`)?.click();
}

export type Started = { block?: string; command?: string[]; typed: string[]; during?: string; after?: string };

/** Does `go` (which picks an agent in a menu) with the stand-in: the command of the terminal made,
 * what was typed into it, and its screen while the stand-in runs and once a shell follows it. */
export async function startStandIn(server: string, go: () => unknown, prompt: RegExp): Promise<Started> {
  const r: Started = { typed: [] };
  let made: { sid: string; command?: string[] } | undefined;
  const watch = (s: string, method: string, p: any, res: any) => {
    if (s !== server) return;
    if (method === "session.new_window") made = { sid: p.session_id, command: p.layout?.block?.options?.command };
    else if (method === "session.create") made = { sid: res.session_id, command: p.initial_windows?.[0]?.layout?.block?.options?.command };
    else if (method === `${SHELL.replace(/\.shell$/, "")}.write`) r.typed.push(p.args?.data);
  };
  (window as any).__rexAgentCmd = STAND_IN;
  callWatchers.push(watch);
  try {
    await go();
    const m = await until(() => made, 30000);
    if (!m) return r;
    r.command = m.command;
    r.block = await until(async () => {
      const v = await rex.call<any>(server, "session.view", { session_id: m.sid }).catch(() => null);
      return v?.windows?.find((w: any) => w.window_id === v.active_window_id)?.focused_block_id as string | undefined;
    });
    const screen = () => rex.call<{ content?: string }>(server, "com.superlogical.terminal.format", { session_id: m.sid, block_id: r.block, args: { format: "text" } }).then((x) => x.content ?? "", () => "");
    r.during = await until(async () => ((await screen()).includes(MARK) ? await screen() : undefined));
    r.after = await until(async () => {
      const s = await screen();
      return prompt.test(s.slice(s.lastIndexOf(MARK) + MARK.length)) ? s : undefined;
    }, 20000);
    return r;
  } finally {
    callWatchers.splice(callWatchers.indexOf(watch), 1);
    delete (window as any).__rexAgentCmd;
  }
}

/** Started as the terminal's program (nothing typed), and a shell after it. */
export const ranAsProgram = (s: Started, exe: RegExp) =>
  exe.test(s.command?.[0] ?? "") && !!s.command?.some((a) => a.includes(STAND_IN)) && !s.typed.length && !!s.during && !!s.after && !s.after.includes("sleep 3");
