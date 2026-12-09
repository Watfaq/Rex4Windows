<script lang="ts">
  // Ctrl+Tab switcher over the server's focus history (focus_history.reverse).
  // Each Tab while Ctrl is held steps one place further back and focuses it;
  // Ctrl+Shift+Tab goes back toward the start; Esc returns to where it began.
  // Releasing Ctrl ends the switch, and `onjump` shows the place if it is in
  // another session.
  import { onMount } from "svelte";
  import { rex, type View } from "./rex";
  import { settings } from "./settings.svelte";

  export type Place = { session_id: string; window_id?: string | null; block_id?: string | null };
  type Entry = Place & { label: string };
  type Props = {
    /** The server to switch on (the one on screen). */
    server: () => string | null;
    /** Where focus is now. */
    origin: () => Place | null;
    sessionLabel: (server: string, session: string) => string;
    onjump: (server: string, place: Place) => void;
  };
  let { server, origin, sessionLabel, onjump }: Props = $props();

  let open = $state(false);
  let entries = $state<Entry[]>([]);
  let sel = $state(0);
  let srv = "";
  let cursor: number | undefined;
  let exhausted = false;
  let chain: Promise<unknown> = Promise.resolve();
  const views = new Map<string, View | null>();

  async function label(p: Place): Promise<string> {
    if (!views.has(p.session_id))
      views.set(p.session_id, await rex.call<View>(srv, "session.view", { session_id: p.session_id }).catch(() => null));
    const v = views.get(p.session_id);
    const w = v?.windows?.find((x) => x.window_id === p.window_id);
    const b = w?.layers.flatMap((l) => l.blocks ?? []).find((x) => x.block_id === p.block_id);
    return [sessionLabel(srv, p.session_id), w?.label, b?.label].filter(Boolean).join(" › ");
  }

  const run = (f: () => Promise<void>) => (chain = chain.then(f).catch((e) => console.warn("mru", e)));

  async function focus(e: Entry) {
    if (e.block_id) await rex.call(srv, "session.focus_block", { session_id: e.session_id, block_id: e.block_id });
  }

  /** One step further back in the focus history. */
  export function next() {
    return run(async () => {
      if (!open) {
        const s = server(),
          o = origin();
        if (!s || !o) return;
        srv = s;
        views.clear();
        cursor = undefined;
        exhausted = false;
        entries = [{ ...o, label: await label(o) }];
        sel = 0;
        open = true;
      }
      if (sel < entries.length - 1) {
        sel++;
        await focus(entries[sel]);
        return;
      }
      if (exhausted) return;
      const r = await rex.call(srv, "focus_history.reverse", cursor === undefined ? {} : { cursor });
      if (!r?.reversed) {
        exhausted = true;
        return;
      }
      cursor = r.cursor;
      const p: Place = { session_id: r.session_id, window_id: r.window_id, block_id: r.block_id };
      entries.push({ ...p, label: await label(p) });
      sel = entries.length - 1;
    });
  }

  export function prev() {
    return run(async () => {
      if (open && sel > 0) {
        sel--;
        await focus(entries[sel]);
      }
    });
  }

  /** End the switch where it is, or back at the start with `cancel`. */
  export function finish(cancel = false) {
    return run(async () => {
      if (!open) return;
      if (cancel && sel !== 0) {
        sel = 0;
        await focus(entries[0]);
      }
      open = false;
      onjump(srv, entries[sel]);
    });
  }

  /** For self-tests: what the switcher shows. */
  export function snapshot() {
    return { open, sel, entries: entries.map((e) => ({ ...e })) };
  }

  onMount(() => {
    const down = (e: KeyboardEvent) => {
      // Only with the setting tabs.ctrlTab "recent" (else Ctrl+Tab goes to the next tab).
      if (e.key === "Tab" && e.ctrlKey && !e.altKey && !e.metaKey && (open || settings["tabs.ctrlTab"] === "recent")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.shiftKey) prev();
        else next();
      } else if (open && e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        finish(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (open && e.key === "Control") finish();
    };
    const blur = () => open && finish();
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", blur);
    };
  });
</script>

{#if open}
  <div class="mru" role="listbox" aria-label="Recent places">
    <div class="head">Recent · Tab: back · Shift+Tab: forward · Esc: cancel</div>
    {#each entries as e, i (i)}
      <div class="row" class:sel={i === sel} role="option" aria-selected={i === sel}>
        {i === 0 ? "● " : ""}{e.label || e.block_id}
      </div>
    {/each}
  </div>
{/if}

<style>
.mru {
    position: fixed;
    left: 50%;
    top: 20%;
    transform: translateX(-50%);
    z-index: 2000;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 360px;
    max-width: 70vw;
    box-sizing: border-box;
    padding: var(--sp-2);
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    color: var(--text-1);
    background: var(--bg-flyout);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-dialog);
    animation: rex-fade-in var(--dur-normal) var(--ease-out);
  }
  .head {
    padding: var(--sp-3) var(--sp-5) var(--sp-3);
    margin: 0 calc(-1 * var(--sp-2)) var(--sp-2);
    color: var(--text-3);
    font-size: var(--fs-caption);
    border-bottom: 1px solid var(--stroke-divider);
  }
  .row {
    position: relative;
    height: 32px;
    line-height: 32px;
    padding: 0 var(--sp-5);
    border-radius: var(--r-sm);
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .row.sel {
    color: var(--text-1);
    background: var(--fill-selected);
  }
  .row.sel::before {
    content: "";
    position: absolute;
    left: 0;
    top: 50%;
    width: 3px;
    height: 16px;
    margin-top: -8px;
    border-radius: 2px;
    background: var(--accent);
  }
</style>
