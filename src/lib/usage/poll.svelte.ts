// Polling that stops while nobody can see the window: hidden (tray), minimized,
// or the page itself hidden. Usage polls are cheap, but there is no point in
// running ssh commands for a window nobody looks at.
import { getCurrentWindow } from "@tauri-apps/api/window";

export const visibility = $state({ visible: true, checks: 0 });

export async function appVisible(): Promise<boolean> {
  visibility.checks++;
  let v = document.visibilityState !== "hidden";
  if (v) {
    try {
      const w = getCurrentWindow();
      const [shown, min] = await Promise.all([w.isVisible(), w.isMinimized()]);
      v = shown && !min;
    } catch {
      // Not in Tauri (or no permission): trust the page.
    }
  }
  visibility.visible = v;
  return v;
}

const wakers = new Set<() => void>();
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") for (const w of wakers) w();
  });
  window.addEventListener("focus", () => {
    for (const w of wakers) w();
  });
}

/**
 * Run `tick` every `every()` ms while the window is visible. While hidden it
 * only checks visibility every 2 s. Returns stop and a function that runs the
 * next tick now.
 */
export function poll(tick: () => Promise<void>, every: () => number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let running = false;
  const loop = async () => {
    timer = null;
    if (stopped || running) return;
    running = true;
    let wait = every();
    try {
      if (await appVisible()) await tick();
      else wait = 2000;
    } catch (e) {
      console.warn("usage poll", e);
    } finally {
      running = false;
    }
    if (!stopped) timer = setTimeout(loop, wait);
  };
  const now = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!running) loop();
  };
  wakers.add(now);
  timer = setTimeout(loop, 300);
  return {
    stop: () => {
      stopped = true;
      wakers.delete(now);
      if (timer) clearTimeout(timer);
    },
    now,
  };
}

/** A clock for countdowns, ticking every 15 s. */
export const ticker = $state({ now: Date.now() });
if (typeof window !== "undefined") setInterval(() => (ticker.now = Date.now()), 15000);
