// Where each session's terminals work, so a session that was never opened as a
// project (or whose link was lost) still shows under the project whose folder
// it is in. Read once per session (session.list_blocks, then each terminal's
// process and reported folder); after that procinfo's events keep it current.
//
// A WSL shell on This PC is wsl.exe to Windows, whose own folder means nothing:
// only the Linux folder its shell reported (OSC 7) counts, as This PC sees it
// (`/home/u/x` in Debian is `\\wsl.localhost\Debian\home\u\x`, `/mnt/c/x` is `C:\x`).
import { rex } from "$lib/rex";
import { procs, progName, pwdPath, type Proc } from "$lib/procinfo.svelte";
import { wslDistroOf } from "$lib/progKinds.svelte";
import { linuxToLocal } from "./paths";

type Seen = { fg?: Proc | null; child?: Proc | null; pwd?: { path: string; pid?: number } };

/** "server|session" → block → what was read. */
const read = $state<Record<string, Record<string, Seen>>>({});
/** Server id → its kind ("local", "wsl", "ssh"…). */
const kinds: Record<string, string> = {};
const loading = new Set<string>();

const isWsl = (p: Proc | null | undefined) => /^wsl(host)?$/i.test(progName(p));

/** A terminal's folder as its server's paths go (null if unknown). */
export function blockDir(kind: string, block: string, s: Seen): string | null {
  const pwd = s.pwd?.path;
  if (isWsl(s.child) || isWsl(s.fg)) {
    if (!pwd?.startsWith("/")) return null;
    return kind === "local" ? linuxToLocal(pwd, wslDistroOf(block)) : pwd;
  }
  const dir = pwd && (!s.fg || s.pwd?.pid === s.fg.pid) ? pwd : (s.fg?.cwd ?? s.child?.cwd);
  if (!dir) return null;
  // A Linux folder reported on This PC (a WSL program) is a WSL folder.
  return kind === "local" && dir.startsWith("/") ? linuxToLocal(dir, wslDistroOf(block)) : dir;
}

/** The folders a session's terminals are in (as far as known). */
export function sessionDirs(server: string, session: string): string[] {
  const blocks = read[`${server}|${session}`];
  if (!blocks) return [];
  const kind = kinds[server] ?? "";
  const out: string[] = [];
  for (const [block, seen] of Object.entries(blocks)) {
    const live = procs.get(server, session, block);
    const s: Seen = { fg: live?.fg ?? seen.fg, child: live?.child ?? seen.child, pwd: live?.pwd ?? seen.pwd };
    const d = blockDir(kind, block, s);
    if (d) out.push(d);
  }
  return out;
}

async function loadSession(server: string, session: string) {
  const key = `${server}|${session}`;
  if (loading.has(key)) return;
  loading.add(key);
  try {
    const r = await rex.call<{ blocks: { block_id: string; creator_name?: string }[] }>(server, "session.list_blocks", { session_id: session });
    const blocks = (r.blocks ?? []).filter((b) => (b.creator_name ?? "").startsWith("com.superlogical.terminal"));
    const got: Record<string, Seen> = {};
    await Promise.all(
      blocks.map(async (b) => {
        const args = { session_id: session, block_id: b.block_id, args: {} };
        const [p, w] = await Promise.all([
          rex.call<{ foreground?: Proc | null; child?: Proc | null }>(server, "com.superlogical.terminal.process", args).catch(() => null),
          rex.call<{ pwd?: string; owner?: { pid?: number } }>(server, "com.superlogical.terminal.pwd", args).catch(() => null),
        ]);
        got[b.block_id] = { fg: p?.foreground ?? null, child: p?.child ?? null, pwd: w?.pwd ? { path: pwdPath(w.pwd), pid: w.owner?.pid } : undefined };
      }),
    );
    read[key] = got;
  } catch {
    // The session went away.
  } finally {
    loading.delete(key);
  }
}

/** Read the folders of a server's sessions not read yet (`again`: these ones anew), and forget ended ones. */
export async function loadFolders(server: string, kind: string, sessions: { session_id: string }[], again: string[] = []) {
  kinds[server] = kind;
  const ids = new Set(sessions.map((s) => s.session_id));
  for (const key of Object.keys(read)) {
    const [srv, sid] = [key.slice(0, key.indexOf("|")), key.slice(key.indexOf("|") + 1)];
    if (srv === server && !ids.has(sid)) delete read[key];
  }
  await Promise.all(sessions.filter((s) => again.includes(s.session_id) || !read[`${server}|${s.session_id}`]).map((s) => loadSession(server, s.session_id)));
}

/** Self-tests: set what a session's terminals were read as. */
export function setFoldersForTest(server: string, kind: string, session: string, blocks: Record<string, Seen>) {
  kinds[server] = kind;
  read[`${server}|${session}`] = blocks;
}
