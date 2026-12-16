// `rex open` on a server: the CLI asks this client, with client.perform, to run its
// client.url.open action ({url}). A web link opens in the browser (the CLI has already
// forwarded a localhost one); a file:// URL names a file on the server's machine,
// which is shown in the app (images, Markdown, text) or downloaded to
// Downloads\Rex\<server> and opened with its default app. See OpenRequests.svelte.

/** The client actions this client performs for other clients. */
export const OPEN_ACTIONS = ["client.url.open"];

export type OpenTarget =
  | { kind: "web"; url: string }
  | { kind: "file"; path: string }
  | { kind: "bad"; why: string };

/** What a client.url.open url asks for. `cwd` resolves a relative file path. */
export function openTarget(raw: unknown, cwd?: string): OpenTarget {
  if (typeof raw !== "string" || !raw.trim()) return { kind: "bad", why: "no url" };
  const url = raw.trim();
  if (/^(https?:\/\/|mailto:)\S+$/i.test(url)) return { kind: "web", url };
  let path: string;
  if (/^file:/i.test(url)) {
    try {
      const u = new URL(url);
      path = decodeURIComponent(u.pathname);
    } catch {
      return { kind: "bad", why: `not a file URL: ${url}` };
    }
    // file:///C:/x on a Windows server.
    if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[A-Za-z]:[\\/]/.test(url)) {
    return { kind: "bad", why: `Rex4Windows opens only web links and files, not ${url.split(":")[0]}: links` };
  } else {
    path = url;
  }
  const absolute = path.startsWith("/") || path.startsWith("~") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
  if (!absolute) {
    if (!cwd) return { kind: "bad", why: `give the file's full path: ${path}` };
    const sep = /^[A-Za-z]:[\\/]/.test(cwd) ? "\\" : "/";
    path = `${cwd.replace(/[\\/]+$/, "")}${sep}${path.replace(/^\.[\\/]/, "")}`;
  }
  return { kind: "file", path };
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif)$/i;
const TEXT =
  /(\.(md|markdown|mdx|txt|log|json|jsonl|ya?ml|toml|ini|cfg|conf|csv|tsv|xml|html?|css|scss|js|mjs|cjs|ts|tsx|jsx|svelte|vue|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|cs|swift|sh|bash|zsh|fish|ps1|lua|sql|diff|patch|env|gitignore|dockerfile)|\/(Dockerfile|Makefile|README|LICENSE))$/i;

/** Shown in the app's preview rather than downloaded and opened. */
export const previewable = (path: string) => IMAGE.test(path) || TEXT.test(path);
