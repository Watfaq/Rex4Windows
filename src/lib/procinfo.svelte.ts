// What runs in each terminal block, for smart tab and pane titles.
//
// Sources (see the server's API docs at /llms.txt, verified against rex 1.0.1):
// - `com.superlogical.terminal.process` (block method): `foreground` (the
//   program in front, for wrappers such as sudo the command they run), `child`
//   and `home` (the terminal's home directory, used to shorten cwd to ~).
// - `block_event` `process_changed` `{generation, foreground, ancestors}`: the
//   foreground process or its directory changed. Sent for every session
//   because the control connection uses event_scope "all".
// - `block_event` `pwd_changed` `{pwd, owner}`: a directory a program reported
//   (OSC 7/9/1337); used when the foreground process reported it, since
//   PowerShell's cd doesn't move the process.
// - `block_event` `title_changed` `{title, owner}`: shown as a tooltip.
// - `server.version` `platform` (such as windows_amd64): `user_id` is 0 for
//   every process on Windows, so only a non-Windows server can report root.
import { rex, type ViewBlock, type Win } from "./rex";

export type Proc = {
  pid: number;
  user_id: number;
  user?: string;
  name: string;
  path?: string;
  argv0?: string;
  script?: string;
  cwd?: string;
};

/** `pwd`: the directory a program reported (OSC 7/9/1337), with the pid that reported it. */
type Info = { fg?: Proc | null; child?: Proc | null; home?: string; title?: string; pwd?: { path: string; pid?: number } };

/** A reported directory as a path: file:// URLs decoded, /C:/x as C:\x. */
export function pwdPath(pwd: string): string {
  if (!/^file:/i.test(pwd)) return pwd;
  try {
    const p = decodeURIComponent(new URL(pwd).pathname);
    return /^\/[A-Za-z]:/.test(p) ? p.slice(1).replace(/\//g, "\\") : p;
  } catch {
    return pwd;
  }
}

const k = (server: string, session: string, block: string) => `${server}|${session}|${block}`;

/** A process's display name: the first of script, argv0 and name, without path, a login dash or .exe. */
export function progName(p: Proc | null | undefined): string {
  if (!p) return "";
  const raw = p.script || p.argv0 || p.name || "";
  const base = raw.split(/[\\/]/).pop() ?? raw;
  return base.replace(/^-/, "").replace(/\.(exe|com|bat|cmd)$/i, "");
}

/** A directory shortened for a title: ~ for home, then at most the last two parts. */
export function shortCwd(cwd: string | undefined, home?: string): string {
  if (!cwd) return "";
  const win = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\");
  const sep = win ? "\\" : "/";
  let p = cwd;
  if (home) {
    const same = win ? p.toLowerCase().startsWith(home.toLowerCase()) : p.startsWith(home);
    const rest = p.slice(home.length);
    if (same && (rest === "" || rest[0] === "/" || rest[0] === "\\")) p = "~" + rest;
  }
  const parts = p.split(/[\\/]/).filter(Boolean);
  const inHome = parts[0] === "~";
  if (parts.length - (inHome ? 1 : 0) > 3) return `${inHome ? `~${sep}` : ""}…${sep}${parts.slice(-2).join(sep)}`;
  return p;
}

/** `user_id` 0 means root, except on Windows where it is always 0. */
export function isRootProc(p: Proc | null | undefined, platform: string | undefined): boolean {
  if (!p || !platform || platform.startsWith("windows")) return false;
  return p.user_id === 0;
}

/** The label the server gives a new window ("Window" + the last 8 hex digits of its ID). */
export function isDefaultWindowLabel(w: Pick<Win, "window_id" | "label">): boolean {
  return !w.label || w.label === `Window ${w.window_id.slice(-8)}` || w.label === "Window";
}

/** The label a new block gets (its flavor's short name, such as shell). */
export function isDefaultBlockLabel(b: Pick<ViewBlock, "label" | "flavor"> | undefined): boolean {
  if (!b?.label) return true;
  return b.label === "shell" || b.label === (b.flavor ?? "").split(".").pop();
}

class ProcStore {
  info = $state<Record<string, Info>>({});
  platform = $state<Record<string, string>>({});
  private pending = new Set<string>();
  private versions = new Map<string, Promise<void>>();

  private loadPlatform(server: string) {
    if (!this.versions.has(server))
      this.versions.set(
        server,
        rex.call<{ platform?: string }>(server, "server.version").then(
          (v) => void (this.platform[server] = v?.platform ?? ""),
          () => void this.versions.delete(server),
        ),
      );
  }

  /** A server's `server.version` platform (read once; "" until known). */
  platformOf(server: string): string {
    this.loadPlatform(server);
    return this.platform[server] ?? "";
  }

  /** Read a block's processes once (events keep it fresh afterwards). */
  ensure(server: string, session: string, block: string) {
    const key = k(server, session, block);
    this.loadPlatform(server);
    if (this.info[key] || this.pending.has(key)) return;
    this.pending.add(key);
    rex
      .call<{ foreground?: Proc | null; child?: Proc | null; home?: string }>(server, "com.superlogical.terminal.process", {
        session_id: session,
        block_id: block,
        args: {},
      })
      .then(
        (r) => {
          const prev = this.info[key];
          this.info[key] = { ...prev, fg: r.foreground ?? r.child ?? null, child: r.child ?? null, home: r.home };
          return rex.call<{ pwd?: string; owner?: { pid: number } }>(server, "com.superlogical.terminal.pwd", {
            session_id: session,
            block_id: block,
            args: {},
          });
        },
        () => null,
      )
      .then(
        (r) => {
          if (r?.pwd && this.info[key] && !this.info[key].pwd) this.info[key].pwd = { path: pwdPath(r.pwd), pid: r.owner?.pid };
        },
        () => {},
      )
      .finally(() => this.pending.delete(key));
  }

  get(server: string, session: string, block: string): Info | undefined {
    return this.info[k(server, session, block)];
  }

  /** "program — cwd", or null if nothing is known yet. */
  title(server: string, session: string, block: string): string | null {
    const i = this.info[k(server, session, block)];
    if (!i?.fg) return null;
    const name = progName(i.fg);
    // A shell such as PowerShell moves without changing its process directory,
    // so a directory the foreground process reported itself wins.
    const reported = i.pwd && i.pwd.pid === i.fg.pid ? i.pwd.path : undefined;
    const cwd = shortCwd(reported ?? i.fg.cwd, i.home);
    return [name, cwd].filter(Boolean).join(" — ") || null;
  }

  /** Full detail for a tooltip. */
  tooltip(server: string, session: string, block: string): string {
    const i = this.info[k(server, session, block)];
    if (!i?.fg) return "";
    const f = i.fg;
    return [
      `${progName(f)} (pid ${f.pid}${f.user ? `, ${f.user}` : ""})`,
      f.cwd ?? "",
      i.title ? `title: ${i.title}` : "",
      this.isRoot(server, session, block) ? "running as root" : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  isRoot(server: string, session: string, block: string): boolean {
    return isRootProc(this.info[k(server, session, block)]?.fg, this.platform[server]);
  }

  private forget(prefix: string) {
    for (const key of Object.keys(this.info)) if (key.startsWith(prefix)) delete this.info[key];
  }

  /** Feed a control event (`rex-event`). */
  event(server: string, ev: any) {
    if (ev?.type === "session_destroyed") {
      const sid = ev.payload?.session_id ?? ev.payload?.session?.session_id;
      if (sid) this.forget(`${server}|${sid}|`);
      return;
    }
    if (ev?.type !== "session_event") return;
    const session: string = ev.payload?.session_id;
    const inner = ev.payload?.event;
    const p = inner?.payload ?? {};
    if (inner?.type === "block_closed") {
      delete this.info[k(server, session, p.block_id)];
      return;
    }
    if (inner?.type !== "block_event") return;
    const key = k(server, session, p.block_id);
    const data = p.payload ?? {};
    if (p.name === "process_changed") {
      if (!this.info[key]) {
        // home comes only from the method.
        this.info[key] = { fg: data.foreground ?? null };
        this.ensureHome(server, session, p.block_id);
      } else this.info[key].fg = data.foreground ?? null;
    } else if (p.name === "pwd_changed") {
      if (data.pwd) (this.info[key] ??= {}).pwd = { path: pwdPath(data.pwd), pid: data.owner?.pid };
    } else if (p.name === "title_changed") {
      (this.info[key] ??= {}).title = data.title ?? "";
    }
  }

  private ensureHome(server: string, session: string, block: string) {
    const key = k(server, session, block);
    if (this.pending.has(key)) return;
    this.pending.add(key);
    rex
      .call<{ home?: string }>(server, "com.superlogical.terminal.process", { session_id: session, block_id: block, args: {} })
      .then((r) => this.info[key] && (this.info[key].home = r.home), () => {})
      .finally(() => this.pending.delete(key));
  }
}

export const procs = new ProcStore();
