// Agents that may be stuck: a program that says it is "working" (OSC 7501) while the end of its
// screen hasn't changed for `agents.stuckMinutes` minutes. Timers, spinners and token counters
// change all the time in a hung Claude Code too, so digits and spinner glyphs are left out of
// the comparison. Checked once a minute, only for working blocks; told once per stall.
import { status as progs } from "./status.svelte";
import { settings } from "./settings.svelte";
import { tailText } from "./termText";

/** The end of a screen, without what changes on its own (digits, spinners, "esc to interrupt" lines). */
export function normalizeScreen(text: string): string {
  return text
    .replace(/\s+$/, "")
    .split("\n")
    .slice(-40)
    .filter((l) => !/esc to interrupt|ctrl\+c to interrupt/i.test(l))
    .join("\n")
    .replace(/[0-9]+/g, "#")
    .replace(/[⠀-⣿✢✳✶✻✽·∗*◐◓◑◒|/\\-]/g, "")
    .replace(/[ \t]+/g, " ");
}

type Seen = { sig: string; since: number; told: boolean };

class Stuck {
  /** server|session|block → since when it looks stuck. */
  flagged = $state<Record<string, number>>({});
  private seen: Record<string, Seen> = {};
  /** Called once per stall. */
  onStuck: ((server: string, session: string, block: string, minutes: number) => void) | null = null;
  /** For self-tests: the screen text of a block. */
  read: (server: string, session: string, block: string) => Promise<string> = (s, x, b) => tailText(s, x, b, 6000);
  now: () => number = () => Date.now();

  has(server: string, session: string, block: string) {
    return `${server}|${session}|${block}` in this.flagged;
  }
  anyIn(server: string, session: string, blocks?: Iterable<string>) {
    if (!blocks) return Object.keys(this.flagged).some((k) => k.startsWith(`${server}|${session}|`));
    for (const b of blocks) if (this.has(server, session, b)) return true;
    return false;
  }

  /** One pass over the working blocks. */
  async tick() {
    const mins = settings["agents.stuckMinutes"];
    const working = mins > 0 ? progs.entries().filter((e) => e.status.state === "working") : [];
    const live = new Set(working.map((e) => `${e.server}|${e.session}|${e.block}`));
    for (const k of Object.keys(this.seen)) if (!live.has(k)) delete this.seen[k];
    for (const k of Object.keys(this.flagged)) if (!live.has(k)) delete this.flagged[k];
    for (const e of working) {
      const k = `${e.server}|${e.session}|${e.block}`;
      let text: string;
      try {
        text = await this.read(e.server, e.session, e.block);
      } catch {
        continue;
      }
      const sig = normalizeScreen(text);
      const t = this.now();
      const s = this.seen[k];
      if (!s || s.sig !== sig) {
        this.seen[k] = { sig, since: t, told: false };
        delete this.flagged[k];
        continue;
      }
      if (t - s.since >= mins * 60_000) {
        if (!(k in this.flagged)) this.flagged[k] = s.since;
        if (!s.told) {
          s.told = true;
          this.onStuck?.(e.server, e.session, e.block, Math.round((t - s.since) / 60_000));
        }
      }
    }
  }
}

export const stuck = new Stuck();
