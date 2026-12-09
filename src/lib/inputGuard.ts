// Is a terminal reading a password? com.superlogical.terminal.input_mode
// reports echo and canonical (line) mode; a password prompt turns echo off
// and stays in line mode (full-screen programs, such as editors or Claude
// Code, turn both off). Windows servers have no such mode (not_found): never
// a password prompt as far as we can tell.
import { rex } from "./rex";

type Mode = { echo: boolean; canonical: boolean };
const cache = new Map<string, { t: number; secret: boolean }>();
const TTL = 300;

export const isSecret = (m: Mode | null | undefined) => !!m && m.echo === false && m.canonical === true;

/** True while the block's program reads input without echoing it (a password). */
export async function secretInput(server: string, session: string, block: string): Promise<boolean> {
  // Self-tests: a fake mode per block.
  const fake = (window as any).__rexInputMode?.[block] as Mode | undefined;
  if (fake) return isSecret(fake);
  const key = `${server}|${block}`;
  const hit = cache.get(key);
  if (hit && performance.now() - hit.t < TTL) return hit.secret;
  let secret = false;
  try {
    secret = isSecret(await rex.call<Mode>(server, "com.superlogical.terminal.input_mode", { session_id: session, block_id: block, args: {} }));
  } catch {
    secret = false;
  }
  cache.set(key, { t: performance.now(), secret });
  return secret;
}
