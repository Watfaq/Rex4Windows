// Number, time and limit-text formatting for the usage UI.

export function fmtTokens(n: number | undefined | null): string {
  const v = n ?? 0;
  if (v < 1000) return `${v}`;
  if (v < 10_000) return `${(v / 1000).toFixed(1)}K`;
  if (v < 1_000_000) return `${Math.round(v / 1000)}K`;
  if (v < 10_000_000) return `${(v / 1e6).toFixed(2)}M`;
  if (v < 1e9) return `${(v / 1e6).toFixed(1)}M`;
  return `${(v / 1e9).toFixed(2)}B`;
}

export function fmtCost(c: number | undefined | null): string {
  const v = c ?? 0;
  if (v === 0) return "$0";
  if (v < 0.01) return "<$0.01";
  if (v < 1000) return `$${v.toFixed(2)}`;
  return `$${Math.round(v).toLocaleString("en-US")}`;
}

export function fmtBytes(b: number | undefined | null): string {
  const v = b ?? 0;
  if (v >= 1 << 30) return `${(v / (1 << 30)).toFixed(v >= 100 * (1 << 30) ? 0 : 1)} GB`;
  if (v >= 1 << 20) return `${Math.round(v / (1 << 20))} MB`;
  return `${Math.round(v / 1024)} KB`;
}

export function fmtPct(p: number | null | undefined, digits = 0): string {
  return p == null || !isFinite(p) ? "—" : `${p.toFixed(p < 10 && digits === 0 ? (p < 1 && p > 0 ? 1 : 0) : digits)}%`;
}

/** "2h 14m", "45m", "3d 4h", "<1m". */
export function countdown(ms: number): string {
  if (ms <= 0) return "now";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** "3:00 PM" today, "Thu 5:00 PM" this week, "Dec 9, 5:00 PM" later. */
export function ago(ms: number): string {
  return ms < 60e3 ? "just now" : `${countdown(ms)} ago`;
}

export function clock(t: number, now = Date.now()): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const same = new Date(now).toDateString() === d.toDateString();
  if (same) return time;
  if (Math.abs(t - now) < 6 * 86400000) return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

export function tokensOf(t: { input: number; output: number; cache_read: number; cache_write: number } | undefined): number {
  return t ? t.input + t.output + t.cache_read + t.cache_write : 0;
}

type Priced = { input: number; output: number; cache_read: number; cache_write: number; cost: number };
/** Its cost; for tokens of a model whose price isn't known, `other`. */
export const costOr = (t: Priced, other: string) => (t.cost || !tokensOf(t) ? fmtCost(t.cost) : other);
/** Its cost, or how many tokens when their price isn't known. */
export const costOrTokens = (t: Priced) => costOr(t, fmtTokens(tokensOf(t)));

/** Offset of a time zone from UTC at instant t (ms). */
function zoneOffset(zone: string, t: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(t));
  const get = (k: string) => +(parts.find((p) => p.type === k)?.value ?? 0);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(t / 1000) * 1000;
}

/** Wall-clock fields in a zone (or local time) → instant. */
function wall(y: number, mo: number, d: number, h: number, mi: number, zone: string | null): number {
  if (!zone) return new Date(y, mo, d, h, mi).getTime();
  const guess = Date.UTC(y, mo, d, h, mi);
  return guess - zoneOffset(zone, guess - zoneOffset(zone, guess));
}

function fieldsAt(t: number, zone: string | null) {
  const d = new Date(zone ? t + zoneOffset(zone, t) : t);
  return zone
    ? { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate() }
    : { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate() };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * The reset time a Claude Code limit message names, such as "5-hour limit
 * reached ∙ resets 3pm", "resets 3:30pm (Europe/Berlin)", "resets Oct 9, 5pm",
 * relative to when the message was written. Null if it names none.
 */
export function parseResetText(text: string, written: number): number | null {
  const m = /resets\s+(?:at\s+)?(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!m) return null;
  let zone: string | null = m[6]?.trim() || null;
  if (zone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: zone });
    } catch {
      zone = null;
    }
  }
  let h = +m[3];
  const mi = m[4] ? +m[4] : 0;
  const ap = m[5]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  const base = fieldsAt(written, zone);
  if (m[1]) {
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    if (mo < 0) return null;
    let t = wall(base.y, mo, +m[2], h, mi, zone);
    if (t < written - 86400000) t = wall(base.y + 1, mo, +m[2], h, mi, zone);
    return t;
  }
  let t = wall(base.y, base.mo, base.d, h, mi, zone);
  if (t <= written) t = wall(base.y, base.mo, base.d + 1, h, mi, zone);
  return t;
}
