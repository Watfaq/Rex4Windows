<script lang="ts">
  // Renders the notify() queue (notify.svelte.ts), bottom-right. Mount once.
  import { flip } from "svelte/animate";
  import { fly } from "svelte/transition";
  import { cubicOut } from "svelte/easing";
  import { toasts, dismiss, hold, release } from "../notify.svelte";
  import Icon from "./Icon.svelte";
  import IconButton from "./IconButton.svelte";
</script>

<div class="toasts" aria-live="polite">
  {#each toasts as t (t.id)}
    <!-- The action's button is there for the keyboard. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <div
      class="toast {t.kind}"
      class:go={t.go}
      data-toast={t.key}
      onclick={(e) => {
        if (!t.go || (e.target as HTMLElement).closest("button") || getSelection()?.toString()) return;
        t.action?.run();
        dismiss(t.id);
      }}
      role={t.kind === "error" ? "alert" : "status"}
      animate:flip={{ duration: 200, easing: cubicOut }}
      in:fly={{ y: 16, duration: 250, easing: cubicOut }}
      out:fly={{ x: 24, duration: 160 }}
      onmouseenter={() => hold(t.id)}
      onmouseleave={() => release(t.id)}
    >
      <span class="ic"><Icon name={t.kind} size={16} /></span>
      <div class="content">
        {#if t.title}<div class="title">{t.title}</div>{/if}
        <div class="text">{t.text}</div>
        {#if t.action}
          <button
            class="action"
            onclick={() => {
              t.action?.run();
              dismiss(t.id);
            }}>{t.action.label}</button
          >
        {/if}
      </div>
      <IconButton icon="dismiss" label="Dismiss" size="sm" onclick={() => dismiss(t.id)} />
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    right: var(--sp-6);
    bottom: var(--sp-6);
    z-index: 6000;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--sp-4);
    pointer-events: none;
  }
  .toast {
    pointer-events: auto;
    display: flex;
    align-items: flex-start;
    gap: var(--sp-5);
    width: 340px;
    padding: var(--sp-5) var(--sp-3) var(--sp-5) var(--sp-6);
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    user-select: text;
  }
  .toast.go {
    cursor: pointer;
  }
  .ic {
    margin-top: 1px;
    color: var(--accent);
  }
  .success .ic {
    color: var(--ok);
  }
  .warning .ic {
    color: var(--warn);
  }
  .error {
    background: color-mix(in srgb, var(--err-bg) 70%, var(--bg-flyout));
  }
  .error .ic {
    color: var(--err);
  }
  .content {
    flex: 1;
    min-width: 0;
    padding-top: 0;
  }
  .title {
    font-weight: var(--fw-semibold);
  }
  .text {
    color: var(--text-1);
    word-break: break-word;
    white-space: pre-wrap;
  }
  .title + .text {
    color: var(--text-2);
  }
  .action {
    margin-top: var(--sp-3);
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    cursor: pointer;
  }
  .action:hover {
    text-decoration: underline;
  }
</style>
