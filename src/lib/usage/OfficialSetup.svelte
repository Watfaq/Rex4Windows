<script lang="ts">
  // Settings → Claude and Codex usage: every machine whose Claude Code could hand over the account's official
  // use (this PC, its running WSL distros, connected ssh servers), and whether it does. Only a click
  // puts the status line in or takes it out (usage/statusline.rs); a new machine is only listed.
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import Button from "../ui/Button.svelte";
  import Icon from "../ui/Icon.svelte";
  import { rex } from "../rex";
  import KindIcon from "../ui/KindIcon.svelte";
  import { claude, placeName } from "./claude.svelte";
  import { codex, planName } from "./codex.svelte";
  import { ago } from "./format";

  type State = { state: "absent" | "none" | "theirs" | "installed" | "wrapped" | "unreadable"; outdated: boolean; file: string };
  type Row = { id: string; name: string; s?: State; error?: string; busy?: boolean };
  let rows = $state<Row[]>([]);

  const TEXT: Record<State["state"], string> = {
    absent: "No Claude Code here",
    none: "Not set up",
    theirs: "Not set up · has a status line of its own, which stays",
    installed: "On",
    wrapped: "On · its own status line still shows",
    unreadable: "Its settings.json isn't valid JSON, so nothing can be added",
  };
  const on = (s?: State) => s?.state === "installed" || s?.state === "wrapped";

  async function look(r: Row) {
    try {
      r.s = await invoke<State>("usage_statusline", { server: r.id });
      r.error = undefined;
    } catch (e) {
      r.error = `${e}`;
    }
  }
  async function list() {
    const [ids, servers] = await Promise.all([claude.places(), rex.servers()]);
    const label = (id: string) => servers.find((s) => s.id === id)?.label ?? placeName(id) ?? id;
    rows = ids.map((id) => rows.find((r) => r.id === id) ?? { id, name: label(id) });
    await Promise.all(rows.map(look));
  }
  async function set(r: Row, to: boolean) {
    r.busy = true;
    try {
      r.s = await invoke<State>("usage_statusline_set", { server: r.id, on: to });
      r.error = undefined;
    } catch (e) {
      await look(r);
      r.error = `${e}`;
    }
    r.busy = false;
    claude.kick();
  }
  /** Codex needs nothing set up: where it was used, and the newest reading. */
  const placeLabel = (id: string) => rows.find((r) => r.id === id)?.name ?? placeName(id) ?? id;
  const cx = $derived(codex.newest);
  const codexText = $derived(
    cx
      ? `${planName(cx.r.plan)} · read from its session files on ${codex.used.map(placeLabel).join(", ") || placeLabel(cx.server)} · updated ${ago(claude.now - cx.r.at)}`
      : "Nothing to set up: read from its session files. None of the last 8 days on these machines",
  );
  onMount(() => void list());
</script>

<div class="group" data-official-setup>
  {#each rows as r (r.id)}
    <div class="row" data-place={r.id} data-state={r.s?.state ?? ""}>
      <Icon name="spark" size={18} />
      <div class="what">
        <div>{r.name}</div>
        <div class="desc" class:bad={!!r.error} title={r.s?.file}>{r.error ?? (r.s ? `${TEXT[r.s.state]}${r.s.outdated ? " · an older version" : ""}` : "Looking…")}</div>
      </div>
      {#if r.s?.outdated}<Button disabled={r.busy} onclick={() => set(r, true)}>Update</Button>{/if}
      {#if on(r.s)}
        <Button variant="subtle" disabled={r.busy} onclick={() => set(r, false)}>Remove</Button>
      {:else if r.s?.state === "none" || r.s?.state === "theirs"}
        <Button variant="accent" disabled={r.busy} onclick={() => set(r, true)}>Install</Button>
      {/if}
    </div>
  {/each}
  <div class="row" data-codex-setup>
    <KindIcon kind={{ brand: "codex", title: "Codex" }} size={18} />
    <div class="what">
      <div>Codex</div>
      <div class="desc">{codexText}</div>
    </div>
  </div>
</div>
<p>
  Claude Code tells how much of your 5-hour and weekly limits is used only to its status line. Install adds one to its settings.json on that machine (a copy
  is kept first, nothing else in it changes) that saves those numbers for this app. Numbers come with Claude Code's next answer. Remove puts everything back.
</p>

<style>
  .group {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-6);
    min-height: 48px;
    padding: var(--sp-3) var(--sp-6);
    border-radius: var(--r-sm);
    background: var(--bg-card);
    border: 1px solid var(--stroke-card);
    color: var(--text-1);
  }
  .row > :global(svg) {
    color: var(--text-2);
  }
  .what {
    flex: 1;
    min-width: 0;
  }
  .desc,
  p {
    color: var(--text-2);
    font-size: var(--fs-caption);
    line-height: 16px;
  }
  .desc.bad {
    color: var(--err);
  }
  p {
    margin: var(--sp-4) 0 0;
  }
</style>
