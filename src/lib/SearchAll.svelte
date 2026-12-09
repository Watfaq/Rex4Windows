<script lang="ts">
  // Search every terminal: the scrollback of every terminal block in every
  // session of every connected server (com.superlogical.terminal.format, as
  // text), grouped by pane. A result opens the pane with its own search on
  // the same text.
  import Dialog from "./ui/Dialog.svelte";
  import Icon from "./ui/Icon.svelte";
  import EmptyState from "./ui/EmptyState.svelte";
  import { terminalsOf, fullText, pool, type TermRef } from "./termText";

  type Props = {
    open: boolean;
    servers: string[];
    serverLabel: (server: string) => string;
    sessionLabel: (server: string, session: string) => string;
    blockLabel: (server: string, session: string, block: string) => string;
    onjump: (server: string, session: string, block: string, query: string, line: number) => void;
  };
  let { open = $bindable(), servers, serverLabel, sessionLabel, blockLabel, onjump }: Props = $props();

  type Hit = { n: number; text: string };
  type Group = TermRef & { hits: Hit[]; count: number };

  let query = $state("");
  let matchCase = $state(false);
  let regex = $state(false);
  let busy = $state(false);
  let groups = $state<Group[]>([]);
  let searched = $state(0);
  let total = $state(0);
  let done = $state(false);
  let error = $state("");
  let input = $state<HTMLInputElement>();
  let run = 0;

  const MAX_PER_PANE = 8;

  $effect(() => {
    if (open) setTimeout(() => (input?.focus(), input?.select()), 0);
  });

  function matcher(report = false): ((s: string) => [number, number][]) | null {
    if (!query) return null;
    let re: RegExp;
    try {
      re = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), matchCase ? "g" : "gi");
    } catch (e) {
      if (report) error = `${e}`.replace(/^SyntaxError: /, "");
      return null;
    }
    return (s) => {
      const out: [number, number][] = [];
      re.lastIndex = 0;
      for (let m = re.exec(s); m && out.length < 20; m = re.exec(s)) {
        if (!m[0].length) {
          re.lastIndex++;
          continue;
        }
        out.push([m.index, m.index + m[0].length]);
      }
      return out;
    };
  }

  async function search() {
    error = "";
    const find = matcher(true);
    if (!find) return;
    const my = ++run;
    busy = true;
    done = false;
    groups = [];
    searched = 0;
    total = 0;
    const stop = () => my !== run || !open;
    try {
      const terms = (await Promise.all(servers.map((s) => terminalsOf(s).catch(() => [] as TermRef[])))).flat();
      total = terms.length;
      await pool(terms, 4, async (t) => {
        const text = await fullText(t);
        if (stop()) return;
        searched++;
        const hits: Hit[] = [];
        let count = 0;
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (!find(lines[i]).length) continue;
          count++;
          if (hits.length < MAX_PER_PANE) hits.push({ n: i, text: lines[i].length > 400 ? lines[i].slice(0, 400) : lines[i] });
        }
        if (count) groups = [...groups, { ...t, hits, count }];
      }, stop);
    } catch (e) {
      error = `${e}`;
    } finally {
      if (my === run) {
        busy = false;
        done = true;
      }
    }
  }

  /** A line cut into plain and matched parts. */
  function parts(s: string) {
    const find = matcher();
    if (!find) return [{ t: s, m: false }];
    const out: { t: string; m: boolean }[] = [];
    let at = 0;
    for (const [a, b] of find(s)) {
      if (a > at) out.push({ t: s.slice(at, a), m: false });
      out.push({ t: s.slice(a, b), m: true });
      at = b;
    }
    if (at < s.length) out.push({ t: s.slice(at), m: false });
    return out;
  }

  function go(g: Group, h: Hit) {
    open = false;
    onjump(g.server, g.session, g.block, query, h.n);
  }

  const hitCount = $derived(groups.reduce((n, g) => n + g.count, 0));

  if (typeof window !== "undefined")
    (window as any).__rexSearchAll = {
      search: async (q: string, opts: { regex?: boolean; matchCase?: boolean } = {}) => {
        query = q;
        regex = !!opts.regex;
        matchCase = !!opts.matchCase;
        await search();
        return { searched, total, groups: groups.map((g) => ({ block: g.block, count: g.count, lines: g.hits.map((h) => h.text) })), error };
      },
      go: (block: string) => {
        const g = groups.find((x) => x.block === block);
        if (g) go(g, g.hits[0]);
      },
    };
</script>

<Dialog bind:open title="Search all terminals" width={860}>
  <form class="q" onsubmit={(e) => (e.preventDefault(), search())}>
    <span class="qi"><Icon name="search" size={16} /></span>
    <input bind:this={input} bind:value={query} placeholder="Text in any terminal, on every connected server" aria-label="Search for" spellcheck="false" />
    <button type="button" class="opt" class:on={matchCase} title="Match case" aria-pressed={matchCase} onclick={() => (matchCase = !matchCase)}>Aa</button>
    <button type="button" class="opt" class:on={regex} title="Regular expression" aria-pressed={regex} onclick={() => (regex = !regex)}>.*</button>
  </form>
  <div class="status" aria-live="polite">
    {#if error}<span class="err">{error}</span>
    {:else if busy}Searching… {searched} of {total} terminals
    {:else if done}{hitCount} line{hitCount === 1 ? "" : "s"} in {groups.length} terminal{groups.length === 1 ? "" : "s"} · searched {searched}
    {:else}Press Enter to search the scrollback of every terminal{/if}
  </div>
  {#if groups.length}
    <div class="results">
      {#each groups as g (`${g.server}|${g.block}`)}
        <div class="group" data-search-block={g.block}>
          <div class="gh">
            <span class="gname">{blockLabel(g.server, g.session, g.block)}</span>
            <span class="gsub">{sessionLabel(g.server, g.session)} · {serverLabel(g.server)}</span>
            <span class="grow"></span>
            <span class="gcount">{g.count}</span>
          </div>
          {#each g.hits as h (h.n)}
            <button class="hit" onclick={() => go(g, h)} title="Open this pane and find it there">
              <span class="ln">{h.n + 1}</span>
              <span class="tx">{#each parts(h.text) as p, i (i)}{#if p.m}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}</span>
            </button>
          {/each}
          {#if g.count > g.hits.length}<div class="more">and {g.count - g.hits.length} more in this terminal</div>{/if}
        </div>
      {/each}
    </div>
  {:else if done && !error}
    <EmptyState icon="search" title="No terminal has that text" text="Only what is still in a terminal's scrollback can be found." />
  {/if}
</Dialog>

<style>
  .q {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    height: 36px;
    padding: 0 var(--sp-3) 0 var(--sp-4);
    border-radius: var(--r-md);
    border: 1px solid var(--stroke-control);
    background: var(--fill-control);
  }
  .q:focus-within {
    border-bottom: 2px solid var(--accent);
  }
  .qi {
    display: inline-flex;
    color: var(--text-3);
  }
  .q input {
    flex: 1;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text-1);
    font-size: var(--fs-body);
  }
  .opt {
    width: 28px;
    height: 24px;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    font: var(--fs-caption) / 1 var(--font-mono);
  }
  .opt.on {
    border-color: var(--accent);
    color: var(--accent);
  }
  .status {
    margin: var(--sp-3) 0 var(--sp-4);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .err {
    color: var(--err);
  }
  .results {
    max-height: min(520px, calc(100vh - 260px));
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .group {
    border-radius: var(--r-md);
    border: 1px solid var(--stroke-card);
    background: var(--bg-card);
    padding: var(--sp-3) var(--sp-3) var(--sp-3);
  }
  .gh {
    display: flex;
    align-items: baseline;
    gap: var(--sp-4);
    padding: 0 var(--sp-3) var(--sp-2);
  }
  .gname {
    font-weight: var(--fw-semibold);
  }
  .gsub,
  .more {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .more {
    padding: var(--sp-2) var(--sp-3) 0;
  }
  .grow {
    flex: 1;
  }
  .gcount {
    min-width: 20px;
    padding: 0 6px;
    border-radius: var(--r-full);
    background: var(--fill-subtle-hover);
    color: var(--text-2);
    font-size: var(--fs-caption);
    text-align: center;
  }
  .hit {
    display: flex;
    gap: var(--sp-4);
    width: 100%;
    padding: 3px var(--sp-3);
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    text-align: left;
    font: 12px / 1.45 var(--font-mono);
    cursor: default;
  }
  .hit:hover {
    background: var(--fill-subtle-hover);
  }
  .ln {
    flex: none;
    width: 44px;
    text-align: right;
    color: var(--text-3);
  }
  .tx {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: pre;
  }
  mark {
    border-radius: 2px;
    background: color-mix(in srgb, var(--accent) 35%, transparent);
    color: inherit;
  }
</style>
