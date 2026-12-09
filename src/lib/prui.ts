// Small helpers shared by the PR list (PrPanel) and the PR view (PrView).

/** "now", "5m", "3h", "2d", "4mo" (short), for a time in the past. */
export function ago(s?: string | null, long = false): string {
  if (!s) return "";
  const m = Math.max(0, Math.round((Date.now() - new Date(s).getTime()) / 60000));
  const [n, u] = m < 1 ? [0, ""] : m < 60 ? [m, "m"] : m < 1440 ? [Math.round(m / 60), "h"] : m < 43200 ? [Math.round(m / 1440), "d"] : [Math.round(m / 43200), "mo"];
  if (!u) return long ? "just now" : "now";
  if (!long) return `${n}${u}`;
  const word = { m: "minute", h: "hour", d: "day", mo: "month" }[u]!;
  return `${n} ${word}${n === 1 ? "" : "s"} ago`;
}
/** The full local date and time, for a tooltip. */
export const fullTime = (s?: string | null) => (s ? new Date(s).toLocaleString() : "");

/** "42s", "3m 05s", "1h 12m" between two times; "" when either is missing. */
export function took(a?: string | null, b?: string | null): string {
  if (!a || !b) return "";
  const s = Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000);
  if (!(s >= 0)) return "";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

/** A steady hue per login, for initial avatars. */
export function hue(login: string): number {
  let h = 0;
  for (const c of login) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}
export const initial = (login?: string) => (login ?? "?").replace(/\[bot\]$/, "").slice(0, 1).toUpperCase() || "?";
export const isBot = (login?: string) => !!login && (/\[bot\]$|-bot$|^github-actions$|bot$/i.test(login) || /^(coderabbitai|dependabot|renovate|copilot)/i.test(login));

/** Additions/deletions as five blocks (GitHub's diffstat). */
export function blocks(add: number, del: number, n = 5): ("a" | "d" | "n")[] {
  const t = add + del;
  if (!t) return Array(n).fill("n");
  let a = Math.round((add / t) * n);
  let d = Math.round((del / t) * n);
  if (add && !a) a = 1;
  if (del && !d) d = 1;
  while (a + d > n) a > d ? a-- : d--;
  return [...Array(a).fill("a"), ...Array(d).fill("d"), ...Array(n - a - d).fill("n")];
}
