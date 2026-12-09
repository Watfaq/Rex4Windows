<script lang="ts">
  // A drag handle on the edge of a panel: drag to set its width (kept between
  // min and max, saved on release), double-click for the default width again.
  // side "right": the handle is on the panel's right edge (the left sidebar);
  // "left": on its left edge (a panel on the right of the window).
  type Props = {
    side: "left" | "right";
    width: number;
    min: number;
    max: number;
    initial: number;
    label: string;
    /** While dragging (save false) and on release (save true). */
    onwidth: (w: number, save: boolean) => void;
  };
  let { side, width, min, max, initial, label, onwidth }: Props = $props();
  let drag = $state<{ x: number; w: number } | null>(null);

  const clamp = (w: number) => Math.round(Math.min(max, Math.max(min, w)));

  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { x: e.clientX, w: width };
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    onwidth(clamp(drag.w + (side === "right" ? dx : -dx)), false);
  }
  function up(e: PointerEvent) {
    if (!drag) return;
    drag = null;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    onwidth(clamp(width), true);
  }
  function key(e: KeyboardEvent) {
    const step = e.shiftKey ? 40 : 10;
    const d = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    if (!d) return;
    e.preventDefault();
    onwidth(clamp(width + (side === "right" ? d : -d)), true);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="split {side}"
  class:drag={!!drag}
  role="separator"
  aria-orientation="vertical"
  aria-label={label}
  aria-valuenow={width}
  aria-valuemin={min}
  aria-valuemax={max}
  tabindex="0"
  title="Drag to resize · double-click: default width"
  data-splitter={label}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  ondblclick={() => onwidth(initial, true)}
  onkeydown={key}
></div>
{#if drag}<div class="shield"></div>{/if}

<style>
  .split {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 7px;
    z-index: 20;
    cursor: col-resize;
    touch-action: none;
  }
  .split.right {
    right: -4px;
  }
  .split.left {
    left: -4px;
  }
  .split::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 3px;
    width: 1px;
    background: transparent;
    transition: background var(--dur-fast) var(--ease-std);
  }
  .split:hover::after,
  .split.drag::after,
  .split:focus-visible::after {
    width: 2px;
    left: 2.5px;
    background: var(--accent);
  }
  .split:focus-visible {
    outline: none;
  }
  /* Keeps the terminal from taking the pointer (and selecting) while dragging. */
  .shield {
    position: fixed;
    inset: 0;
    z-index: 19;
    cursor: col-resize;
  }
</style>
