// Self-tests ws-1 and ws-2 (scripts/run-w.ps1): the window's size is saved as
// soon as it changes (not only on close: a new version replaces the app
// without closing it) and comes back at the next start; the sidebar and the
// right panel widths are dragged, kept in bounds, reset with a double-click.
// The window state goes to a temp file (REX4W_WINDOW_STATE_FILE), never the
// user's; settings aren't saved in self-tests.
import { tick } from "svelte";
import { getCurrentWindow, PhysicalSize } from "@tauri-apps/api/window";
import { settings, defaults } from "./settings.svelte";

type Out = Record<string, any>;
type Ctx = {
  sleep: (ms: number) => Promise<unknown>;
  /** Opens the panel on the right (files), in a temp session it makes; done removes it. */
  openPanel: () => Promise<void>;
  done: () => Promise<void>;
};

function check(r: Out, name: string, ok: boolean, detail?: unknown) {
  (r.checks ??= {})[name] = ok;
  if (!ok) (r.failed ??= []).push(detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`);
}
async function until<T>(f: () => T | Promise<T>, ms = 8000, step = 100): Promise<T | undefined> {
  for (let t = 0; t < ms; t += step) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return undefined;
}
function ptr(el: Element, type: string, x: number) {
  el.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 200, button: 0, pointerId: 1, bubbles: true, cancelable: true }));
}
async function dragBy(el: Element, dx: number) {
  const x = el.getBoundingClientRect().left + 3;
  ptr(el, "pointerdown", x);
  await tick();
  ptr(el, "pointermove", x + dx / 2);
  ptr(el, "pointermove", x + dx);
  await tick();
  ptr(el, "pointerup", x + dx);
  await tick();
}

export const SIZE = { width: 913, height: 611 };

export async function autotestW(name: string, out: Out, c: Ctx) {
  const r: Out = {};
  out.w = r;
  try {
    const win = getCurrentWindow();
    if (name === "ws-2") {
      const s = await win.innerSize();
      r.size = { width: s.width, height: s.height };
      check(r, "window: size from the last run", s.width === SIZE.width && s.height === SIZE.height, r.size);
      return;
    }
    // ws-1: change the size and never close: ws-2 checks it came back.
    await win.setSize(new PhysicalSize(SIZE.width, SIZE.height));
    await c.sleep(1500);

    // ---------------------------------------------------------- sidebar
    const side = await until(() => document.querySelector('[data-splitter="Sidebar width"]'));
    check(r, "sidebar: has a drag handle", !!side);
    const aside = document.querySelector(".app > aside") as HTMLElement;
    const w0 = aside.getBoundingClientRect().width;
    check(r, "sidebar: default width", Math.round(w0) === defaults["layout.sidebarWidth"], w0);
    await dragBy(side!, 80);
    check(r, "sidebar: wider after a drag", settings["layout.sidebarWidth"] === defaults["layout.sidebarWidth"] + 80 && Math.round(aside.getBoundingClientRect().width) === defaults["layout.sidebarWidth"] + 80, settings["layout.sidebarWidth"]);
    check(r, "sidebar: col-resize cursor", getComputedStyle(side!).cursor === "col-resize");
    await dragBy(side!, -2000);
    check(r, "sidebar: not narrower than 180", settings["layout.sidebarWidth"] === 180, settings["layout.sidebarWidth"]);
    await dragBy(side!, 4000);
    check(r, "sidebar: not wider than 520", settings["layout.sidebarWidth"] === 520, settings["layout.sidebarWidth"]);
    side!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await tick();
    check(r, "sidebar: double-click resets", settings["layout.sidebarWidth"] === defaults["layout.sidebarWidth"]);
    check(r, "sidebar: no shield left over", !document.querySelector(".shield"));

    // ---------------------------------------------------------- right panel
    await c.openPanel();
    const pan = await until(() => document.querySelector('[data-splitter="Panel width"]'));
    check(r, "panel: has a drag handle", !!pan);
    if (pan) {
      const box = pan.parentElement as HTMLElement;
      await dragBy(pan, -100); // to the left: wider
      // At most 60% of the window (this one is small).
      const want = Math.min(defaults["layout.panelWidth"] + 100, Math.max(320, Math.round(innerWidth * 0.6)));
      check(r, "panel: wider when dragged left (at most 60% of the window)", settings["layout.panelWidth"] === want && Math.round(box.getBoundingClientRect().width) === want, [settings["layout.panelWidth"], want]);
      await dragBy(pan, 3000);
      check(r, "panel: not narrower than 220", settings["layout.panelWidth"] === 220, settings["layout.panelWidth"]);
      pan.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await tick();
      check(r, "panel: double-click resets", settings["layout.panelWidth"] === defaults["layout.panelWidth"]);
    }
    const s = await win.innerSize();
    r.size = { width: s.width, height: s.height };
  } catch (e) {
    r.error = `${e}`;
  } finally {
    await c.done().catch(() => {});
    settings["layout.sidebarWidth"] = defaults["layout.sidebarWidth"];
    settings["layout.panelWidth"] = defaults["layout.panelWidth"];
    const checks = Object.values(r.checks ?? {});
    r.summary = `${checks.filter(Boolean).length}/${checks.length} passed`;
  }
}
