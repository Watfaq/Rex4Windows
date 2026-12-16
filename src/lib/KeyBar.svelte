<script lang="ts">
  // Keys as buttons, for the focused pane: mouse-friendly answers to Claude
  // Code and other programs that ask (Send, Esc, arrows, 1/2/3, Ctrl+C).
  // Each sends exactly what the keyboard would (com.superlogical.terminal.write)
  // and leaves the focus in the terminal. Setting keybar.show.
  import { rex } from "./rex";

  let { server, session, block, onclose }: { server: string; session: string; block: string | null; onclose: () => void } = $props();

  const KEYS: { label: string; data: string; title: string; wide?: boolean }[] = [
    { label: "Send ⏎", data: "\r", title: "Enter: send what is typed, or pick the highlighted choice", wide: true },
    { label: "Esc", data: "\x1b", title: "Escape: interrupt Claude Code or Codex, close a menu" },
    { label: "Tab", data: "\t", title: "Tab: complete" },
    { label: "⇧Tab", data: "\x1b[Z", title: "Shift+Tab: Claude Code's mode (plan, auto-accept)" },
    { label: "↑", data: "\x1b[A", title: "Up" },
    { label: "↓", data: "\x1b[B", title: "Down" },
    { label: "1", data: "1", title: "1: the first choice" },
    { label: "2", data: "2", title: "2: the second choice" },
    { label: "3", data: "3", title: "3: the third choice" },
    { label: "Ctrl+C", data: "\x03", title: "Ctrl+C: stop the program (twice quits Claude Code)" },
  ];

  let last = $state("");
  async function send(k: (typeof KEYS)[number]) {
    if (!block) return;
    last = k.label;
    await rex.call(server, "com.superlogical.terminal.write", { session_id: session, block_id: block, args: { data: k.data } }).catch(() => {});
  }
</script>

<div class="kb" role="toolbar" aria-label="Keys for the focused pane" data-keybar>
  {#each KEYS as k (k.label)}
    <button
      class:wide={k.wide}
      title={k.title}
      data-key={k.label}
      disabled={!block}
      onmousedown={(e) => e.preventDefault()}
      onclick={() => send(k)}>{k.label}</button
    >
  {/each}
  <span class="grow"></span>
  <span class="last" aria-live="polite" data-keybar-last={last}></span>
  <button class="x" title="Hide the key bar" aria-label="Hide the key bar" onmousedown={(e) => e.preventDefault()} onclick={onclose}>✕</button>
</div>

<style>
  .kb {
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px;
    background: var(--fill-subtle-hover);
    border-top: 1px solid var(--stroke-divider);
    border-left: 1px solid var(--stroke-card);
    overflow-x: auto;
    user-select: none;
  }
  button {
    flex: none;
    min-width: 34px;
    height: 26px;
    padding: 0 8px;
    border-radius: var(--r-sm, 4px);
    border: 1px solid var(--stroke-card);
    background: var(--fill-card, transparent);
    color: var(--text-1);
    font: 600 12px / 1 var(--font-ui, inherit);
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    background: var(--fill-subtle-pressed, var(--fill-subtle-hover));
  }
  button:active:not(:disabled) {
    transform: translateY(1px);
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .wide {
    min-width: 72px;
    color: var(--text-on-accent, #fff);
    background: var(--accent, #0067c0);
    border-color: transparent;
  }
  .wide:hover:not(:disabled) {
    background: var(--accent-hover, var(--accent, #0067c0));
  }
  .grow {
    flex: 1;
  }
  .x {
    min-width: 26px;
    padding: 0;
    border-color: transparent;
    background: transparent;
    color: var(--text-3);
  }
</style>
