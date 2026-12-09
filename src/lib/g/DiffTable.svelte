<script lang="ts" module>
  /** A line of a diff as GitHub names it for review comments: deleted lines on the LEFT (old number), others on the RIGHT (new number). */
  export type LineRef = { side: "LEFT" | "RIGHT"; line: number };
</script>

<script lang="ts">
  // A file's diff as a table: inline or side by side, line numbers, light
  // syntax highlighting. Used by the changes view and the pull request view.
  // With `onpick`, a click on a line number (or a drag over several) picks
  // lines to comment on; `note` draws what belongs under a line (comments,
  // a draft being written) for lines `hasNote` says have some.
  import type { Snippet } from "svelte";
  import { sideBySide, highlight, type FileDiff, type Line } from "./git";
  type Props = {
    diff: FileDiff;
    lang: string | null;
    mode: "inline" | "split";
    onpick?: (from: LineRef, to: LineRef) => void;
    picked?: { side: "LEFT" | "RIGHT"; from: number; to: number } | null;
    hasNote?: (r: LineRef) => boolean;
    note?: Snippet<[LineRef]>;
  };
  let { diff, lang, mode, onpick, picked = null, hasNote, note }: Props = $props();

  const refOf = (l: Line | undefined): LineRef | null => (!l ? null : l.kind === "del" ? { side: "LEFT", line: l.old! } : l.new != null ? { side: "RIGHT", line: l.new } : null);
  let start: LineRef | null = null;
  function down(r: LineRef | null, e: MouseEvent) {
    if (!onpick || !r || e.button !== 0) return;
    start = r;
    e.preventDefault();
  }
  function up(r: LineRef | null) {
    if (!onpick || !start) return;
    const s = start;
    start = null;
    if (!r || r.side !== s.side) return onpick(s, s);
    onpick(r.line < s.line ? r : s, r.line < s.line ? s : r);
  }
  const isPicked = (r: LineRef | null) => !!r && !!picked && r.side === picked.side && r.line >= picked.from && r.line <= picked.to;
  const notes = (r: LineRef | null) => !!r && !!note && !!hasNote?.(r);
</script>

<svelte:window onmouseup={() => (start = null)} />

{#if mode === "inline"}
  <table class="code" class:pick={!!onpick}>
    <tbody>
      {#each diff.hunks as h, hi (hi)}
        <tr class="hunk"><td class="ln"></td><td class="ln"></td><td class="tx">{h.header}</td></tr>
        {#each h.lines as l, li (li)}
          {@const r = refOf(l)}
          <tr class={l.kind} class:picked={isPicked(r)} data-line={r ? `${r.side}:${r.line}` : ""}>
            <td class="ln" onmousedown={(e) => down(r, e)} onmouseup={() => up(r)}>{l.old ?? ""}</td>
            <td class="ln" onmousedown={(e) => down(r, e)} onmouseup={() => up(r)}>{l.new ?? ""}</td>
            <td class="tx"><span class="sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>{@html highlight(l.text, lang)}</td>
          </tr>
          {#if r && notes(r)}
            <tr class="note"><td colspan="3">{@render note!(r)}</td></tr>
          {/if}
        {/each}
      {/each}
    </tbody>
  </table>
{:else}
  <table class="code split" class:pick={!!onpick}>
    <tbody>
      {#each diff.hunks as h, hi (hi)}
        <tr class="hunk"><td class="ln"></td><td class="tx" colspan="3">{h.header}</td></tr>
        {#each sideBySide(h) as row, ri (ri)}
          {@const lr = refOf(row.left)}
          {@const rr = refOf(row.right)}
          <tr data-line={rr ? `${rr.side}:${rr.line}` : lr ? `${lr.side}:${lr.line}` : ""}>
            <td class="ln {row.left?.kind ?? 'none'}" class:picked={isPicked(lr)} onmousedown={(e) => down(lr, e)} onmouseup={() => up(lr)}>{row.left?.old ?? ""}</td>
            <td class="tx half {row.left?.kind ?? 'none'}" class:picked={isPicked(lr)}>{#if row.left}{@html highlight(row.left.text, lang)}{/if}</td>
            <td class="ln {row.right?.kind ?? 'none'}" class:picked={isPicked(rr)} onmousedown={(e) => down(rr, e)} onmouseup={() => up(rr)}>{row.right?.new ?? ""}</td>
            <td class="tx half {row.right?.kind ?? 'none'}" class:picked={isPicked(rr)}>{#if row.right}{@html highlight(row.right.text, lang)}{/if}</td>
          </tr>
          {#if lr && lr.side === "LEFT" && notes(lr)}
            <tr class="note"><td colspan="4">{@render note!(lr)}</td></tr>
          {/if}
          {#if rr && notes(rr)}
            <tr class="note"><td colspan="4">{@render note!(rr)}</td></tr>
          {/if}
        {/each}
      {/each}
    </tbody>
  </table>
{/if}

<style>
  .code {
    --d-add: rgba(46, 160, 67, 0.11);
    --d-add-g: rgba(63, 185, 80, 0.22);
    --d-del: rgba(248, 81, 73, 0.09);
    --d-del-g: rgba(248, 81, 73, 0.2);
    --d-hunk: rgba(56, 139, 253, 0.1);
    --d-gutter: rgba(255, 255, 255, 0.02);
    width: 100%;
    border-collapse: collapse;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 20px;
    tab-size: 4;
  }
  :global([data-theme="light"]) .code {
    --d-add: #e6ffec;
    --d-add-g: #ccffd8;
    --d-del: #ffebe9;
    --d-del-g: #ffd7d5;
    --d-hunk: #ddf4ff;
    --d-gutter: rgba(0, 0, 0, 0.015);
  }
  .split {
    table-layout: fixed;
  }
  .split .ln {
    width: 52px;
  }
  .ln {
    position: relative;
    width: 1%;
    min-width: 40px;
    padding: 0 10px;
    text-align: right;
    color: var(--text-3);
    background: var(--d-gutter);
    user-select: none;
    vertical-align: top;
    white-space: nowrap;
    font-size: 11.5px;
  }
  .tx {
    padding: 0 var(--sp-4) 0 var(--sp-2);
    white-space: pre-wrap;
    word-break: break-all;
    color: var(--text-1);
  }
  .sign {
    display: inline-block;
    width: 1.4em;
    color: var(--text-3);
    user-select: none;
  }
  tr.add .sign {
    color: var(--ok, #3fb950);
  }
  tr.del .sign {
    color: var(--err, #f85149);
  }
  tr.hunk td {
    background: var(--d-hunk);
    color: var(--text-3);
    padding-top: 4px;
    padding-bottom: 4px;
    font-size: 11.5px;
  }
  tr.hunk:not(:first-child) td {
    border-top: 1px solid var(--stroke-divider);
  }
  tr.add td,
  td.add {
    background: var(--d-add);
  }
  tr.add td.ln,
  td.ln.add {
    background: var(--d-add-g);
    color: var(--text-2);
  }
  tr.del td,
  td.del {
    background: var(--d-del);
  }
  tr.del td.ln,
  td.ln.del {
    background: var(--d-del-g);
    color: var(--text-2);
  }
  .pick .ln {
    cursor: pointer;
  }
  .pick tr:not(.hunk):not(.note):hover > td.tx {
    box-shadow: inset 0 0 0 9999px color-mix(in srgb, var(--accent) 5%, transparent);
  }
  .pick td.ln:hover {
    color: var(--accent);
  }
  /* A "+" on the hovered line number: click to comment. */
  .pick tr:not(.hunk):hover > td.ln:last-of-type::after,
  .split.pick td.ln:hover::after {
    content: "+";
    position: absolute;
    top: 2px;
    right: -9px;
    z-index: 2;
    width: 16px;
    height: 16px;
    border-radius: 4px;
    background: var(--accent);
    color: var(--on-accent, #fff);
    font-family: var(--font-ui, sans-serif);
    font-size: 13px;
    font-weight: 600;
    line-height: 15px;
    text-align: center;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
  }
  .split.pick tr:not(.hunk):hover > td.ln:last-of-type::after {
    content: none;
  }
  .split.pick td.ln:hover::after {
    content: "+";
  }
  tr.picked td,
  td.picked {
    box-shadow: inset 3px 0 0 var(--accent, #0067c0);
    background: color-mix(in srgb, var(--accent, #0067c0) 14%, transparent);
  }
  tr.note > td {
    padding: 8px 12px 8px 16px;
    background: var(--bg-solid);
    border-top: 1px solid var(--stroke-divider);
    border-bottom: 1px solid var(--stroke-divider);
    font-family: var(--font-ui, inherit);
    white-space: normal;
    line-height: normal;
  }
  td.none {
    background: var(--fill-subtle-hover);
    background-image: repeating-linear-gradient(135deg, transparent 0 6px, var(--stroke-divider) 6px 7px);
  }
  .split td.half {
    border-left: 1px solid var(--stroke-divider);
  }
  .split td.ln + td.half {
    border-left: 0;
  }
  .split td.half + td.ln {
    border-left: 1px solid var(--stroke-divider);
  }
  .code :global(.hl-k) {
    color: var(--hl-k, #cf222e);
  }
  .code :global(.hl-s) {
    color: var(--hl-s, #0a3069);
  }
  .code :global(.hl-c) {
    color: var(--hl-c, #6e7781);
    font-style: italic;
  }
  .code :global(.hl-n) {
    color: var(--hl-n, #0550ae);
  }
  :global([data-theme="dark"]) .code :global(.hl-k),
  :global(.dark) .code :global(.hl-k) {
    color: #ff7b72;
  }
  :global([data-theme="dark"]) .code :global(.hl-s),
  :global(.dark) .code :global(.hl-s) {
    color: #a5d6ff;
  }
  :global([data-theme="dark"]) .code :global(.hl-n),
  :global(.dark) .code :global(.hl-n) {
    color: #79c0ff;
  }
  :global([data-theme="dark"]) .code :global(.hl-c),
  :global(.dark) .code :global(.hl-c) {
    color: #8b949e;
  }
</style>
