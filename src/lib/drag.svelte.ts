// Pointer-based drag and drop for panes and tabs. HTML5 drag and drop
// doesn't reach the page while Tauri's own file drop handling is on, so this
// follows the pointer itself. Drop targets carry `data-drop` ("block",
// "window" or "session"), `data-id` and, for sessions, `data-server`.

export type DragItem = { kind: "block" | "window"; id: string; label: string };
export type DropTarget = { kind: string; id: string; server?: string };

export const drag = $state<{ item: DragItem | null; x: number; y: number }>({ item: null, x: 0, y: 0 });

/** Start following the pointer from a pointerdown; `ondrop` gets the target under it on release. */
export function startDrag(e: PointerEvent, item: DragItem, ondrop: (item: DragItem, target: DropTarget) => void) {
  if (e.button !== 0) return;
  const x0 = e.clientX,
    y0 = e.clientY;
  let started = false;
  // The drop target under the pointer is marked (.rex-drop-over), the innermost one only.
  let over: HTMLElement | null = null;
  const mark = (el: HTMLElement | null) => {
    if (el === over) return;
    over?.classList.remove("rex-drop-over");
    over = el;
    over?.classList.add("rex-drop-over");
  };
  const move = (m: PointerEvent) => {
    if (!started && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
    if (!started) {
      started = true;
      drag.item = item;
      document.body.classList.add("rex-dragging");
    }
    drag.x = m.clientX;
    drag.y = m.clientY;
    mark(document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>("[data-drop]") ?? null);
  };
  const up = (u: PointerEvent) => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    if (!started) return;
    mark(null);
    drag.item = null;
    document.body.classList.remove("rex-dragging");
    // The click that follows a drag isn't a click.
    const swallow = (c: Event) => (c.stopPropagation(), c.preventDefault());
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    const el = document.elementFromPoint(u.clientX, u.clientY)?.closest<HTMLElement>("[data-drop]");
    if (el?.dataset.drop && el.dataset.id) ondrop(item, { kind: el.dataset.drop, id: el.dataset.id, server: el.dataset.server });
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
}
