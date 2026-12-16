<script lang="ts" module>
  export type NewProgram = "terminal" | "claude" | "codex";
  export type NewWhere = { value: string; label: string; icon: import("./icons").IconName; disabled?: boolean; hint?: string };
</script>

<script lang="ts">
  // What a new session or tab starts with, in two choices instead of a list of every pair: where
  // (a new worktree or the folder as it is) on top, remembered, then what runs there. A click on a
  // program opens at once, so the usual case stays one click. Keys: ←/→ between programs, ↑/↓ or W
  // between the places, 1/2/3 to open a program, Enter to open the focused one, Esc to close.
  import KindIcon from "./KindIcon.svelte";
  import { popover } from "./popover.svelte";
  import type { Kind } from "./kinds";
  import { untrack } from "svelte";

  type Props = {
    open: boolean;
    onclose: () => void;
    label: string;
    places: NewWhere[];
    /** The place and program picked last ("worktree:claude"). */
    last?: string;
    onpick: (where: string, program: NewProgram) => void;
    align?: "left" | "right";
  };
  let { open, onclose, label, places, last = "", onpick, align = "left" }: Props = $props();

  const PROGRAMS: { value: NewProgram; label: string; kind: Kind }[] = [
    { value: "terminal", label: "Terminal", kind: { glyph: "terminal", title: "Terminal" } },
    { value: "claude", label: "Claude", kind: { brand: "claude", title: "Claude Code" } },
    { value: "codex", label: "Codex", kind: { brand: "codex", title: "Codex" } },
  ];

  let el = $state<HTMLDivElement>();
  popover(() => open, () => onclose(), () => el?.parentElement);

  const usable = $derived(places.filter((p) => !p.disabled));
  let where = $state("");
  $effect.pre(() => {
    if (!open) return;
    untrack(() => {
      const [w] = last.split(":");
      where = usable.find((p) => p.value === w)?.value ?? usable[0]?.value ?? "";
    });
  });
  $effect(() => {
    if (!open || !el) return;
    const prog = untrack(() => last.split(":")[1]);
    (el.querySelector<HTMLButtonElement>(`[data-new-program="${prog}"]`) ?? el.querySelector<HTMLButtonElement>("[data-new-program]"))?.focus();
    // Inside the window.
    const b = el.getBoundingClientRect();
    if (b.left + el.offsetWidth > window.innerWidth - 4) el.style.transform = `translateX(${window.innerWidth - 4 - b.left - el.offsetWidth}px)`;
    if (b.top + el.offsetHeight > window.innerHeight - 4) (el.style.top = "auto"), (el.style.bottom = "calc(100% + 4px)");
  });

  function pick(program: NewProgram) {
    if (!where) return;
    onclose();
    onpick(where, program);
  }
  function step(d: number) {
    const i = usable.findIndex((p) => p.value === where);
    if (usable.length > 1) where = usable[(i + d + usable.length) % usable.length].value;
  }
  function key(e: KeyboardEvent) {
    const btns = [...(el?.querySelectorAll<HTMLButtonElement>("[data-new-program]") ?? [])];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onclose();
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const n = btns.length;
      btns[(Math.max(0, i) + (e.key === "ArrowRight" ? 1 : n - 1)) % n]?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key.toLowerCase() === "w") {
      e.preventDefault();
      step(e.key === "ArrowUp" ? -1 : 1);
    } else if (/^[1-3]$/.test(e.key)) {
      e.preventDefault();
      pick(PROGRAMS[+e.key - 1].value);
    }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="backdrop" onclick={onclose} oncontextmenu={(e) => (e.preventDefault(), onclose())}></div>
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="nm {align}" role="menu" aria-label={label} bind:this={el} onkeydown={key} data-new-menu>
    {#if places.length > 1}
      <div class="where" role="radiogroup" aria-label="Where">
        {#each places as p (p.value)}
          <button
            type="button"
            role="radio"
            aria-checked={where === p.value}
            class:on={where === p.value}
            disabled={p.disabled}
            title={p.hint ?? ""}
            tabindex="-1"
            data-new-where={p.value}
            onclick={() => (where = p.value)}
          >
            <KindIcon kind={{ glyph: p.icon, title: p.label }} size={14} />{p.label}
          </button>
        {/each}
      </div>
    {/if}
    <div class="progs">
      {#each PROGRAMS as g, i (g.value)}
        <button type="button" role="menuitem" class="prog" class:last={last === `${where}:${g.value}`} data-new-program={g.value} onclick={() => pick(g.value)} title="{g.label} ({i + 1})">
          <KindIcon kind={g.kind} size={20} />
          <span>{g.label}</span>
        </button>
      {/each}
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 999;
  }
  .nm {
    position: absolute;
    top: calc(100% + 4px);
    z-index: 1000;
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: max-content;
    padding: 6px;
    border-radius: var(--r-lg);
    border: 1px solid var(--stroke-surface);
    background: var(--bg-flyout);
    box-shadow: var(--shadow-flyout);
    animation: rex-pop-in var(--dur-normal) var(--ease-out);
  }
  .nm.right {
    right: 0;
  }
  .nm.left {
    left: 0;
  }
  .where {
    display: flex;
    padding: 2px;
    gap: 2px;
    border-radius: var(--r-md);
    background: var(--fill-subtle-hover);
    border: 1px solid var(--stroke-control);
  }
  .where button {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    white-space: nowrap;
    cursor: default;
    transition:
      background var(--dur-fast) var(--ease-std),
      color var(--dur-fast) var(--ease-std);
  }
  .where button:hover:not(:disabled) {
    color: var(--text-1);
  }
  .where button:disabled {
    color: var(--text-disabled);
  }
  .where button.on {
    background: var(--bg-dialog);
    color: var(--text-1);
    border-color: var(--stroke-control);
    box-shadow: var(--shadow-card);
  }
  .progs {
    display: grid;
    grid-template-columns: repeat(3, 76px);
    gap: 4px;
  }
  .prog {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 64px;
    border: 1px solid transparent;
    border-radius: var(--r-md);
    background: transparent;
    color: var(--text-1);
    cursor: default;
    outline: none;
  }
  .prog:hover,
  .prog:focus-visible {
    background: var(--fill-subtle-hover);
  }
  .prog:focus-visible {
    border-color: var(--accent);
  }
  .prog.last {
    border-color: var(--stroke-control);
  }
  .prog span {
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  .prog:hover span,
  .prog:focus-visible span {
    color: var(--text-1);
  }
</style>
