// Rex server updates: once a day the newest stable Rex is read from Rex's public WinGet source
// (the same feed `winget upgrade` uses) and compared with each connected server's
// `server.version`. A server behind it shows "Update available" in its server panel with the
// command for its system (copyable), and one notice is shown per new version, not again for
// the same one. Only a reminder: nothing is installed from here. Network errors are silent.
// Setting: "updates.rex".
import { rex } from "./rex";
import { settings } from "./settings.svelte";
import { notify } from "./notify.svelte";

export const MANIFEST_URL = "https://pkgs.superlogical.com/rex/winget/packageManifests/Superlogical.RexServer";
const KEY = "rex4w.rexLatest";
const NOTIFIED = "rex4w.rexUpdateNotified";
const DAY = 24 * 3600_000;

export type Latest = { version: string; commit: string | null; checked: number };
export type ServerVersion = { rex_version?: string; platform?: string; commit?: string };

/** -1, 0 or 1, comparing dotted numbers (1.0.10 > 1.0.9); anything after a "-" is ignored. */
export function cmpVersion(a: string, b: string): number {
  const p = (v: string) => v.split("-")[0].split(".").map((x) => parseInt(x, 10) || 0);
  const x = p(a),
    y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The newest version in a WinGet REST manifest, with the commit its download URL names. */
export function parseManifest(j: any): { version: string; commit: string | null } | null {
  const vs: any[] = j?.Data?.Versions ?? [];
  let best: any = null;
  for (const v of vs) if (typeof v?.PackageVersion === "string" && (!best || cmpVersion(v.PackageVersion, best.PackageVersion) > 0)) best = v;
  if (!best) return null;
  const url: string = (best.Installers ?? []).map((i: any) => i?.InstallerUrl).find((u: any) => typeof u === "string") ?? "";
  return { version: best.PackageVersion, commit: /\/stable\/([0-9a-f]{7,40})\//.exec(url)?.[1] ?? null };
}

/** How to update Rex on a server, by its platform (server.version's, e.g. windows_amd64). */
export function upgradeHow(platform: string | undefined): { command: string | null; note: string } {
  const p = (platform ?? "").toLowerCase();
  if (p.startsWith("windows")) return { command: "winget upgrade Superlogical.RexServer --source rex", note: "In an administrator terminal (the Rex service restarts, and the programs in its sessions with it)." };
  if (p.startsWith("darwin")) return { command: null, note: "Rex.app updates itself: open Rex and check for updates." };
  if (p.startsWith("freebsd")) return { command: "sudo pkg upgrade rex", note: "Rex comes from its pkg repository." };
  if (p.startsWith("linux")) return { command: "sudo apt update && sudo apt install --only-upgrade rex", note: "With apt; on Fedora and others: sudo dnf upgrade rex. If Rex was installed with the install script, run it again." };
  return { command: null, note: "See https://www.superlogical.com/rex/docs/installation" };
}

class RexUpdates {
  latest = $state<Latest | null>(null);
  /** server id → its server.version. */
  versions = $state<Record<string, ServerVersion>>({});

  constructor() {
    try {
      this.latest = JSON.parse(localStorage.getItem(KEY) ?? "null");
    } catch {
      this.latest = null;
    }
  }

  /** The update a server is missing, if any. */
  forServer(server: string): { latest: Latest; current: string; command: string | null; note: string } | null {
    const v = this.versions[server];
    const l = this.latest;
    if (!settings["updates.rex"] || !l || !v?.rex_version || cmpVersion(v.rex_version, l.version) >= 0) return null;
    return { latest: l, current: v.rex_version, ...upgradeHow(v.platform) };
  }

  /** Read the newest version (at most once a day unless forced; silent on errors). Tests pass `manifest`. */
  async refreshLatest(opts: { force?: boolean; manifest?: unknown } = {}) {
    if (!opts.force && this.latest && Date.now() - this.latest.checked < DAY) return;
    try {
      const j = opts.manifest ?? (await (await fetch(MANIFEST_URL, { cache: "no-store" })).json());
      const m = parseManifest(j);
      if (!m) return;
      this.latest = { ...m, checked: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(this.latest));
    } catch {
      // Offline, blocked or changed: try again another day.
    }
  }

  /** Check the connected servers; one notice per new version. `onshow` opens a server's panel. */
  async check(servers: { id: string; label?: string; status?: string }[], opts: { force?: boolean; manifest?: unknown; onshow?: (server: string) => void } = {}) {
    if (!settings["updates.rex"]) return;
    await this.refreshLatest(opts);
    for (const s of servers) {
      if (s.status !== "connected") continue;
      const v = await rex.call<ServerVersion>(s.id, "server.version").catch(() => null);
      if (v) this.versions[s.id] = v;
    }
    const l = this.latest;
    if (!l) return;
    const behind = servers.filter((s) => this.forServer(s.id));
    if (!behind.length) return;
    let told: string[] = [];
    try {
      told = JSON.parse(localStorage.getItem(NOTIFIED) ?? "[]");
    } catch {}
    if (told.includes(l.version)) return;
    localStorage.setItem(NOTIFIED, JSON.stringify([...told, l.version].slice(-20)));
    const names = behind.map((s) => `${s.label || s.id} (${this.versions[s.id]?.rex_version})`).join(", ");
    notify(`Rex ${l.version} is out. Older on: ${names}.`, "info", {
      title: "Rex server update",
      key: "rex-update",
      timeout: 0,
      ...(opts.onshow ? { action: { label: "How to update", run: () => opts.onshow!(behind[0].id) } } : {}),
    });
  }
}

export const rexUpdates = new RexUpdates();
