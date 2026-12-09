<script lang="ts">
  // Modal dialog (Fluent ContentDialog look). Esc or a click on the smoke closes it.
  //   <Dialog bind:open title="Settings">...{#snippet footer()}<Button>OK</Button>{/snippet}</Dialog>
  import type { Snippet } from "svelte";
  import IconButton from "./IconButton.svelte";

  type Props = {
    open: boolean;
    title: string;
    width?: number;
    onclose?: () => void;
    /** Return false to keep it open (unsaved work, say). */
    beforeclose?: () => boolean;
    children: Snippet;
    footer?: Snippet;
  };
  let { open = $bindable(), title, width = 480, onclose, beforeclose, children, footer }: Props = $props();
  let box = $state<HTMLElement>();

  function close() {
    if (beforeclose && beforeclose() === false) return;
    open = false;
    onclose?.();
  }

  $effect(() => {
    if (open && box) {
      const prev = document.activeElement as HTMLElement | null;
      box.focus();
      return () => prev?.focus?.();
    }
  });

  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
    // Keep Tab inside the dialog.
    if (e.key === "Tab" && box) {
      const f = [...box.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
        (x) => !x.hasAttribute("disabled"),
      );
      if (!f.length) return;
      const [first, last] = [f[0], f[f.length - 1]];
      if (e.shiftKey && document.activeElement === first) {
        last.focus();
        e.preventDefault();
      } else if (!e.shiftKey && document.activeElement === last) {
        first.focus();
        e.preventDefault();
      }
    }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="smoke" onmousedown={(e) => e.target === e.currentTarget && close()} {onkeydown}>
    <div class="dialog" role="dialog" aria-modal="true" aria-label={title} tabindex="-1" bind:this={box} style="width:min({width}px, calc(100vw - 48px))">
      <header>
        <h2>{title}</h2>
        <IconButton icon="dismiss" label="Close" size="sm" onclick={close} />
      </header>
      <div class="body">{@render children()}</div>
      {#if footer}<footer>{@render footer()}</footer>{/if}
    </div>
  </div>
{/if}

<style>
  .smoke {
    position: fixed;
    inset: 0;
    z-index: 5000;
    display: grid;
    place-items: center;
    background: var(--bg-smoke);
    animation: rex-fade-in var(--dur-normal) var(--ease-std);
  }
  .dialog {
    max-height: calc(100vh - 48px);
    display: flex;
    flex-direction: column;
    background: var(--bg-dialog);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-dialog);
    outline: none;
    overflow: hidden;
    animation: rex-pop-in var(--dur-slow) var(--ease-out);
  }
  header {
    display: flex;
    align-items: center;
    padding: var(--sp-6) var(--sp-6) var(--sp-4) var(--sp-8);
  }
  h2 {
    flex: 1;
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--fs-title);
    line-height: 28px;
    font-weight: var(--fw-semibold);
  }
  .body {
    padding: var(--sp-2) var(--sp-8) var(--sp-8);
    overflow: auto;
  }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-4);
    padding: var(--sp-8);
    background: var(--bg-solid);
    border-top: 1px solid var(--stroke-card);
  }
</style>
