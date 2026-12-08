// Path helpers for project folders. Paths come in two flavors: Windows paths on
// This PC (C:\x, \\server\share, \\wsl.localhost\Debian\home\u\x) and Unix paths
// on WSL and ssh:// servers. Windows paths compare without case.

/** A Windows path (drive or UNC), as opposed to a Unix one. */
export const isWinPath = (p: string) => /^[A-Za-z]:([\\/]|$)/.test(p) || /^\\\\/.test(p);

const trimEnd = (p: string) => {
  if (isWinPath(p)) {
    const q = p.replace(/\//g, "\\");
    return /^[A-Za-z]:\\?$/.test(q) ? q.slice(0, 2) + "\\" : q.replace(/\\+$/, "");
  }
  return p === "/" ? p : p.replace(/\/+$/, "");
};

/** The last part of a path: the folder name a project and its session are named after. */
export function baseName(p: string): string {
  const parts = trimEnd(p.trim()).split(/[\\/]/).filter(Boolean);
  return parts.pop() ?? p;
}

/** A path for comparing: Windows separators and case folded, no trailing separator, \\wsl$\ as \\wsl.localhost\. */
export function normPath(p: string): string {
  const t = trimEnd(p.trim());
  return isWinPath(t) ? t.toLowerCase().replace(/^\\\\wsl\$\\/, "\\\\wsl.localhost\\") : t;
}

export const samePath = (a: string, b: string) => normPath(a) === normPath(b);

/** `p` is `root` or a folder under it. */
export function isInside(p: string | null | undefined, root: string): boolean {
  if (!p) return false;
  const a = normPath(p);
  const r = normPath(root);
  if (a === r) return true;
  const sep = isWinPath(r) ? "\\" : "/";
  return a.startsWith(r.endsWith(sep) ? r : r + sep);
}

/** `p` relative to `root` with forward slashes ("" for the root itself), or null if outside. */
export function relPath(p: string, root: string): string | null {
  if (!isInside(p, root)) return null;
  const r = trimEnd(root.trim());
  return trimEnd(p.trim()).slice(r.length).replace(/^[\\/]+/, "").replace(/\\/g, "/");
}

/** `root` joined with a relative path (forward slashes), in the root's flavor. */
export function joinPath(root: string, rel: string): string {
  const r = trimEnd(root.trim());
  const parts = rel.split(/[\\/]/).filter((x) => x && x !== ".");
  if (!parts.length) return r;
  const sep = isWinPath(r) ? "\\" : "/";
  return (r.endsWith(sep) ? r : r + sep) + parts.join(sep);
}

/** A WSL distro's folder seen from Windows (`\\wsl.localhost\Debian\home\u` or `\\wsl$\…`) as distro + Linux path. */
export function wslFromUnc(p: string): { distro: string; path: string } | null {
  const m = /^\\\\wsl(?:\.localhost|\$)\\([^\\/]+)([\\/].*)?$/i.exec(p.trim().replace(/\//g, "\\"));
  if (!m) return null;
  const rest = (m[2] ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  return { distro: m[1], path: rest || "/" };
}

/** A distro's Linux folder as This PC sees it: `\\wsl.localhost\Debian\home\u`. */
export function wslUnc(distro: string, linux: string): string {
  const parts = linux.split("/").filter(Boolean);
  return [`\\\\wsl.localhost\\${distro}`, ...parts].join("\\");
}

/** A folder a WSL shell on This PC reported, as This PC sees it: `/mnt/c/x` is `C:\x`,
 * anything else is in `distro` (null when that isn't known). */
export function linuxToLocal(linux: string, distro?: string): string | null {
  if (!linux.startsWith("/")) return null;
  const m = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(linux.replace(/\/+$/, ""));
  if (m) return `${m[1].toUpperCase()}:\\${(m[2] ?? "").split("/").filter(Boolean).join("\\")}`;
  return distro ? wslUnc(distro, linux) : null;
}

/** How to show a folder: a WSL one on This PC by its Linux path, with its distro. */
export function shownPath(p: string): { text: string; distro?: string } {
  const w = wslFromUnc(p);
  return w ? { text: w.path, distro: w.distro } : { text: p };
}

/** Options of a terminal block that starts in `dir`. A WSL folder opened on This PC
 * becomes a WSL shell there (wsl.exe --cd with the Linux path); `wslDistro` is for
 * the page's icons and is taken out before the block is created. */
export function shellOptionsAt(dir: string): Record<string, unknown> {
  const w = wslFromUnc(dir);
  if (w) return { shell: "none", command: ["wsl.exe", "-d", w.distro, "--cd", w.path], wslDistro: w.distro };
  return { cwd: dir };
}
