// When the user was last at a pane: typed into it, or had it in front (the window focused, the pane
// the active one) while using the mouse or keyboard. AutoFix keeps out of a pane they are using.
import { invoke } from "@tauri-apps/api/core";

const at = new Map<string, number>();
/** Seen as using the computer when the mouse or keyboard was touched this recently. */
const ACTIVE = 15_000;

export function touch(block: string, when = Date.now()) {
  at.set(block, Math.max(when, at.get(block) ?? 0));
}

/** Notes the pane in front, if the user is there now. Called every few seconds while AutoFix runs. */
export async function mark() {
  if (!document.hasFocus()) return;
  const block = document.querySelector<HTMLElement>(".pane.focused")?.dataset.block;
  if (!block) return;
  const idle = await invoke<number>("rex_user_idle").catch(() => 0);
  if (idle < ACTIVE) touch(block, Date.now() - idle);
}

/** When the user was last at a pane (ms; 0: not since the app started). */
export async function lastAt(block: string): Promise<number> {
  await mark();
  return at.get(block) ?? 0;
}

/** Tests: forget a pane. */
export const forget = (block: string) => void at.delete(block);
