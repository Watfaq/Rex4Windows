// One popover (menu, flyout, dropdown) open at a time.
// Opening one closes the others; any open popover also closes on Escape,
// a press outside its root element, the window losing focus, or closeAll()
// (called on tab and session switches).

type Entry = { close: () => void; root?: () => Element | null | undefined };
let current: Entry | null = null;

function opened(e: Entry) {
  if (current && current.close !== e.close) {
    const prev = current;
    current = null;
    prev.close();
  }
  current = e;
}

function closed(close: () => void) {
  if (current?.close === close) current = null;
}

/** Close whatever popover is open. */
export function closeAll() {
  const c = current;
  current = null;
  c?.close();
}

/** Whether any popover is open (for tests). */
export const anyOpen = () => current !== null;

if (typeof window !== "undefined") {
  window.addEventListener("blur", closeAll);
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && current) {
        e.preventDefault();
        e.stopPropagation();
        closeAll();
      }
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    (e) => {
      const r = current?.root?.();
      if (r && e.target instanceof Node && !r.contains(e.target)) closeAll();
    },
    true,
  );
}

/**
 * Register a component's popover. Call during component init.
 * isOpen: reads the open state. close: sets it false.
 * root: the element holding both the trigger and the popover; presses outside it close.
 */
export function popover(isOpen: () => boolean, close: () => void, root?: () => Element | null | undefined) {
  $effect(() => {
    if (!isOpen()) return;
    opened({ close, root });
    return () => closed(close);
  });
}
