// In-app notices (toasts). Render <Toasts /> once (in +page.svelte); call from anywhere:
//
//   import { notify } from "$lib/notify.svelte";
//   notify("Session ended", "success");
//   notify(`Attach failed: ${e}`, "error");                 // errors stay until dismissed
//   notify("Program is waiting", "info", { title: "build", action: { label: "Show", run: () => ... } });
//
// Gate optional ones on the user's settings, e.g. settings["notifications.waiting"].

import { untrack } from "svelte";

export type ToastKind = "info" | "success" | "warning" | "error";

export type ToastOptions = {
  title?: string;
  /** ms; 0 keeps it until dismissed. Default: 5s, errors 0. */
  timeout?: number;
  action?: { label: string; run: () => void };
  /** A click anywhere on it does the action too (one that only goes somewhere). */
  go?: boolean;
  /** Replaces an earlier toast with the same key instead of stacking. */
  key?: string;
};

export type Toast = ToastOptions & { id: number; text: string; kind: ToastKind };

export const toasts: Toast[] = $state([]);

let next = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

export function notify(text: string, kind: ToastKind = "info", opts: ToastOptions = {}): number {
  // Callers may be inside an $effect; reading `toasts` there would make the
  // effect depend on the list it changes and loop until Svelte gives up.
  return untrack(() => add(text, kind, opts));
}

function add(text: string, kind: ToastKind, opts: ToastOptions): number {
  if (opts.key) {
    const old = toasts.find((t) => t.key === opts.key);
    if (old) dismiss(old.id);
  }
  const id = next++;
  toasts.push({ ...opts, id, text, kind });
  while (toasts.length > 5) dismiss(toasts[0].id);
  const timeout = opts.timeout ?? (kind === "error" ? 0 : 5000);
  if (timeout > 0) arm(id, timeout);
  return id;
}

function arm(id: number, ms: number) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => dismiss(id), ms));
}

/** Hovering keeps a toast up. */
export function hold(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
}

export function release(id: number) {
  const t = toasts.find((x) => x.id === id);
  if (t && (t.timeout ?? (t.kind === "error" ? 0 : 5000)) > 0) arm(id, 2500);
}

export function dismiss(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const i = toasts.findIndex((t) => t.id === id);
  if (i >= 0) toasts.splice(i, 1);
}

export function dismissAll() {
  for (const t of [...toasts]) dismiss(t.id);
}
