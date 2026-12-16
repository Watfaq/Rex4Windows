// Codex's use of the ChatGPT plan's limits: the official numbers, as OpenAI's servers told Codex
// after its last reply and Codex wrote them into its session files (usage_codex in
// src-tauri/src/usage/codex.rs, read on This PC, its running WSL distros and ssh servers, the
// same places as Claude Code's usage). Nothing is estimated. The plan is the account's, so the
// newest reading over every machine is what is shown.
// The same files say how many tokens each session used; the cost is an estimate at OpenAI's API prices.
// Which pane runs which session: sessions.ts.
import { invoke } from "@tauri-apps/api/core";
import { claude } from "./claude.svelte";
import { tokensOf } from "./format";
import { add, zero } from "./group";
import { poll } from "./poll.svelte";
import { AgentUsage, type AgentSession, type Totals } from "./sessions";

export type CodexWindow = { used_percent: number; window_minutes: number; resets_at: number | null };
export type CodexReading = { at: number; plan: string | null; windows: CodexWindow[]; reached: string | null; file: string; limit: string; name: string | null };
export type CodexSession = AgentSession & { interactive: boolean; models: { model: string; totals: Totals }[] };
/** What one machine knows: the plan's main limit, single models' own, the sessions of the last 8 days. */
export type CodexHost = { main: CodexReading | null; others: CodexReading[]; sessions: CodexSession[] };

/** ChatGPT's plans by the names OpenAI sells them under; another is shown as Codex reports it. */
const PLANS: Record<string, string> = { free: "Free", go: "Go", plus: "Plus", pro: "Pro", team: "Team", business: "Business", enterprise: "Enterprise", edu: "Edu" };
export const planName = (p: string | null) => (!p ? "ChatGPT plan" : PLANS[p] ? `ChatGPT ${PLANS[p]}` : `ChatGPT plan “${p}”`);

/** Some Codex versions count a window a minute short (299, 10079). */
const whole = (m: number) => (m > 60 && (m + 1) % 60 === 0 ? m + 1 : m);
/** Said where a 5-hour window would be, when the plan's reading has a weekly one only. */
export const NO_5H = "Codex reports no 5-hour limit on this plan, only a weekly one";
export const weeklyOnly = (r: CodexReading) => r.windows.length > 0 && r.windows.every((w) => whole(w.window_minutes) === 10080);

/** How a window is named: 5h, Week, 30d. */
export function windowName(min: number): string {
  const minutes = whole(min);
  if (minutes === 10080) return "Week";
  if (minutes && minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes && minutes % 60 === 0) return `${minutes / 60}h`;
  return minutes ? `${minutes}m` : "Limit";
}

/** A window's full name: 5-hour window, Weekly window, 30-day window. */
export function windowTitle(min: number): string {
  const minutes = whole(min);
  if (minutes === 10080) return "Weekly window";
  if (minutes && minutes % 1440 === 0) return `${minutes / 1440}-day window`;
  if (minutes && minutes % 60 === 0) return `${minutes / 60}-hour window`;
  return minutes ? `${minutes}-minute window` : "Limit";
}

class CodexStore extends AgentUsage<CodexSession> {
  readonly agent = "codex";
  /** server → what its session files say. */
  byHost = $state<Record<string, CodexHost>>({});
  private handle: ReturnType<typeof poll> | null = null;
  private last: Record<string, number> = {};

  start() {
    this.handle ??= poll(() => this.tick(), () => 15000);
  }

  /** The newest reading over every machine, and where it was read. */
  get newest(): { server: string; r: CodexReading } | null {
    let best: { server: string; r: CodexReading } | null = null;
    for (const [server, { main: r }] of Object.entries(this.byHost)) if (r && (!best || r.at > best.r.at)) best = { server, r };
    return best;
  }

  /** Single models' own limits, of the plan `newest` is about: the newest reading of each. */
  get others(): CodexReading[] {
    const plan = this.newest?.r.plan;
    const by = new Map<string, CodexReading>();
    for (const h of Object.values(this.byHost)) for (const r of h.others) if (r.plan === plan && r.at > (by.get(r.limit)?.at ?? 0)) by.set(r.limit, r);
    return [...by.values()].sort((a, b) => a.limit.localeCompare(b.limit));
  }

  sessionsOf(server: string) {
    return this.byHost[server]?.sessions ?? [];
  }
  protected inPane(s: CodexSession) {
    return s.interactive;
  }
  /** The machines Codex was used on in the last 8 days. */
  get used(): string[] {
    return Object.keys(this.byHost).filter((id) => this.byHost[id].sessions.length);
  }

  /** What each model used, over every machine, the most first. */
  get models(): { model: string; totals: Totals }[] {
    const by = new Map<string, Totals>();
    for (const r of Object.values(this.byHost).flatMap((h) => h.sessions).flatMap((s) => s.models)) by.set(r.model, add(by.get(r.model) ?? zero(), r.totals));
    return [...by].map(([model, totals]) => ({ model, totals })).sort((a, b) => b.totals.cost - a.totals.cost || tokensOf(b.totals) - tokensOf(a.totals));
  }

  /** Read every place again now. */
  kick() {
    this.last = {};
    this.handle?.now();
  }

  /** Read one place now. */
  async refresh(id: string) {
    const now = claude.now;
    this.byHost[id] = await invoke<CodexHost>("usage_codex", { server: id, nowMs: claude.clock?.now ?? null, dayStartMs: claude.clock?.dayStart ?? new Date(now).setHours(0, 0, 0, 0) });
  }

  private async tick() {
    const places = await claude.places();
    await Promise.all(
      places.map(async (id) => {
        // This PC every 15 s, others every minute.
        if (id !== "local" && Date.now() - (this.last[id] ?? 0) < 59000) return;
        this.last[id] = Date.now();
        try {
          await this.refresh(id);
        } catch {
          // Not readable there now: what was read before stays.
        }
      }),
    );
    for (const id of Object.keys(this.byHost)) if (!places.includes(id)) delete this.byHost[id];
  }
}

export const codex = new CodexStore();
