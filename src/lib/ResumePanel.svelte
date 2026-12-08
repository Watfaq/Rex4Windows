<script lang="ts" module>
  export type ResumeRow = {
    session: string;
    session_id: string;
    window: string;
    block: string;
    block_id: string;
    records: any[];
    error?: string;
  };

  /** A rule's command as text: literals, and rex.match placeholders as <uuid>. */
  export function ruleCommand(cmd: unknown[]): string {
    return (cmd ?? [])
      .map((w: any) => (typeof w === "string" ? (/\s/.test(w) ? JSON.stringify(w) : w) : `<${w?.match ?? "?"}${w?.prefix ? ` ${w.prefix}…` : ""}>`))
      .join(" ");
  }
</script>

<script lang="ts">
  // Program Resume per server: which programs a server restart would start
  // again (program_resume_records of every terminal), and the trust rules.
  // The API can't read or change trust rules; they live in init.lua as
  // rex.set("resume.trust.<name>", {...}). For a server on this PC the
  // client reads them with `rex config check` and can add or remove one-line
  // rules, then asks the server to reload (server.config_reload).
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import { rex, SHELL, type ServerInfo, type View } from "./rex";

  type Props = { server: ServerInfo; onclose: () => void };
  let { server, onclose }: Props = $props();

  let config = $state<{ path: string; exists: boolean; generation?: number } | null>(null);
  let check = $state<any>(null);
  let rows = $state<ResumeRow[]>([]);
  let loading = $state(false);
  let error = $state("");
  let message = $state("");
  let showAll = $state(false);
  let adding = $state(false);
  let newName = $state("");
  let newCommand = $state("");
  let newDetect = $state(false);

  const local = $derived(server.kind === "local");
  const T = "com.superlogical.terminal.";

  export async function refresh() {
    loading = true;
    error = "";
    try {
      const km = await rex.call(server.id, "client.keymap", { server_actions: "none" });
      config = km.config;
      if (local && config) check = await invoke("rex_config_check", { path: config.path });
      rows = await records();
    } catch (e) {
      error = `${e}`;
    }
    loading = false;
  }

  /** Every terminal block of every session, with its resume records. */
  async function records(): Promise<ResumeRow[]> {
    const out: ResumeRow[] = [];
    const list = await rex.call(server.id, "session.list");
    for (const s of list.sessions ?? []) {
      let view: View;
      try {
        view = await rex.call(server.id, "session.view", { session_id: s.session_id });
      } catch (e) {
        continue;
      }
      for (const w of view.windows ?? [])
        for (const layer of w.layers)
          for (const b of layer.blocks ?? []) {
            if (!((b.creator_name ?? "").startsWith("com.superlogical.terminal") || (b.flavor ?? "").startsWith(SHELL))) continue;
            const row: ResumeRow = {
              session: s.label || s.session_id,
              session_id: s.session_id,
              window: w.label || "Window",
              block: b.label || b.block_id.slice(-6),
              block_id: b.block_id,
              records: [],
            };
            try {
              const r = await rex.call(server.id, T + "program_resume_records", {
                session_id: s.session_id,
                block_id: b.block_id,
                args: {},
              });
              row.records = r.records ?? [];
            } catch (e) {
              row.error = `${e}`;
            }
            out.push(row);
          }
    }
    return out;
  }

  export function snapshot() {
    return { config, check, rows, error, message };
  }

  async function afterEdit(report: any) {
    check = report;
    try {
      const r = await rex.call(server.id, "server.config_reload");
      const errs = (r?.diagnostics ?? []).filter((d: any) => d.severity === "error");
      message = errs.length ? `Reloaded with errors: ${errs.map((d: any) => d.message).join("; ")}` : "Saved; the server reloaded its config.";
    } catch (e) {
      message = `Saved, but the server didn't reload: ${e}`;
    }
    rows = await records().catch(() => rows);
  }

  export async function addRule(name: string, command: string[], detect = false) {
    if (!config) throw new Error("no config path");
    const report = await invoke("rex_resume_rule_add", { path: config.path, rule: { name, command, detect } });
    await afterEdit(report);
    return report;
  }

  export async function removeRule(name: string, source: string) {
    if (!config) throw new Error("no config path");
    const line = Number(source.split(":").pop());
    const report = await invoke("rex_resume_rule_remove", { path: config.path, name, line });
    await afterEdit(report);
    return report;
  }

  async function submit(e: Event) {
    e.preventDefault();
    message = "";
    try {
      await addRule(newName.trim(), newCommand.trim().split(/\s+/), newDetect);
      newName = newCommand = "";
      newDetect = false;
      adding = false;
    } catch (err) {
      message = `${err}`;
    }
  }

  async function remove(r: any) {
    if (!confirm(`Remove the trust rule "${r.name}" (${r.source}) from ${config?.path}?`)) return;
    message = "";
    try {
      await removeRule(r.name, r.source);
    } catch (err) {
      message = `${err}`;
    }
  }

  const rules = $derived<any[]>((check?.resume_rules ?? []).filter((r: any) => showAll || !r.built_in));
  const builtIns = $derived<number>((check?.resume_rules ?? []).filter((r: any) => r.built_in).length);
  const editable = (r: any) => !r.built_in && /:\d+$/.test(r.source ?? "");

  function reason(rec: any) {
    if (rec.trusted) return `trusted by rule ${rec.rule ?? ""}`;
    return `asks first${rec.untrusted_reason ? ` (${rec.untrusted_reason.replace(/_/g, " ")})` : ""}`;
  }

  onMount(() => {
    refresh();
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="backdrop" onmousedown={onclose}>
  <div class="panel" onmousedown={(e) => e.stopPropagation()}>
    <header>
      <strong>Program Resume · {server.label}</strong>
      <span class="grow"></span>
      <button onclick={refresh} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
      <button onclick={onclose}>×</button>
    </header>
    {#if error}<div class="err">{error}</div>{/if}

    <h3>Will resume after a server restart</h3>
    {#if rows.length}
      <table>
        <thead><tr><th>Session / pane</th><th>Program</th><th>Command</th><th>Trust</th></tr></thead>
        <tbody>
          {#each rows as row (row.block_id)}
            {@const chosen = row.records.find((r) => r.chosen)}
            <tr class:none={!chosen}>
              <td title={row.block_id}>{row.session} · {row.window} · {row.block}</td>
              {#if row.error}
                <td colspan="3" class="dim">{row.error}</td>
              {:else if chosen}
                <td>{chosen.program}{chosen.source === "detected" ? " (detected)" : ""}</td>
                <td class="mono" title={chosen.cwd ? `in ${chosen.cwd}` : ""}>
                  {chosen.command?.join(" ")}
                  {#if chosen.env?.length}<div class="dim">env: {chosen.env.map((e: string) => e.split("=")[0]).join(", ")}</div>{/if}
                </td>
                <td class:ok={chosen.trusted}>{reason(chosen)}</td>
              {:else}
                <td colspan="3" class="dim">{row.records.length ? `${row.records.length} record(s), none chosen` : "the shell starts fresh"}</td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    {:else if !loading}
      <div class="dim">No terminals.</div>
    {/if}

    <h3>Trust rules</h3>
    {#if config}
      <div class="path">
        <span class="mono">{config.path}</span>
        <span class="dim">{config.exists ? "" : "(doesn't exist yet)"}</span>
        {#if local && config.exists}
          <button class="small" onclick={() => revealItemInDir(config!.path)}>Show in folder</button>
        {/if}
      </div>
    {/if}
    {#if !local}
      <div class="dim">
        The Rex API doesn't expose trust rules, and this server's config file is on another machine. Rules are set in
        that file with <code>rex.set("resume.trust.&lt;name&gt;", {"{"} command = {"{"} ... {"}"} {"}"})</code>; run
        <code>rex config check</code> there to list them.
      </div>
    {:else if check}
      <label class="dim"><input type="checkbox" bind:checked={showAll} /> Show the {builtIns} built-in rules</label>
      <table>
        <thead><tr><th>Name</th><th>Command</th><th>Options</th><th>Source</th><th></th></tr></thead>
        <tbody>
          {#each rules as r (r.name)}
            <tr>
              <td>{r.name}</td>
              <td class="mono">{ruleCommand(r.rule?.command)}</td>
              <td class="dim">
                {[
                  r.rule?.detect ? "detect" : "",
                  r.rule?.dirs ? `dirs: ${[].concat(r.rule.dirs).join(", ")}` : "",
                  r.rule?.flags ? `${Object.keys(r.rule.flags).length} flags` : "",
                  r.kept_env?.length ? `env: ${r.kept_env.join(", ")}` : "",
                  r.rule?.except ? `except ${r.rule.except.join(", ")}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </td>
              <td class="dim">{r.source}</td>
              <td>{#if editable(r)}<button class="small" onclick={() => remove(r)}>Remove</button>{/if}</td>
            </tr>
          {:else}
            <tr><td colspan="5" class="dim">No rules of your own; the built-in ones apply.</td></tr>
          {/each}
          {#each check.resume_rules_omitted ?? [] as r}
            <tr class="none"><td>{r.name}</td><td colspan="4" class="dim">not in force: {r.reason ?? r.source ?? JSON.stringify(r)}</td></tr>
          {/each}
        </tbody>
      </table>
      {#each (check.diagnostics ?? []) as d}
        <div class={d.severity === "error" ? "err" : "warn"}>{d.source}: {d.message}</div>
      {/each}
      {#if adding}
        <form onsubmit={submit}>
          <input placeholder="name, e.g. myagent" bind:value={newName} required pattern="[A-Za-z0-9_-]+" />
          <input class="cmd" placeholder="command, e.g. myagent --resume {'{uuid}'}" bind:value={newCommand} required />
          <label class="dim"><input type="checkbox" bind:checked={newDetect} /> detect</label>
          <button type="submit">Add</button>
          <button type="button" onclick={() => (adding = false)}>Cancel</button>
        </form>
        <div class="dim">
          Words are literal; <code>{"{uuid}"}</code>, <code>{"{id}"}</code> and <code>{"{name}"}</code> match a session ID the program reports.
          The line is appended to the file, checked with <code>rex config check</code>, then the server reloads its config.
        </div>
      {:else}
        <button class="small" onclick={() => (adding = true)}>＋ Add rule</button>
      {/if}
    {/if}
    {#if message}<div class="msg">{message}</div>{/if}
  </div>
</div>

<style>
.backdrop {
    position: fixed;
    inset: 0;
    z-index: 1500;
    background: var(--bg-smoke);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    animation: rex-fade-in var(--dur-normal) var(--ease-std);
  }
  .panel {
    margin-top: 40px;
    width: min(900px, 94vw);
    max-height: 85vh;
    box-sizing: border-box;
    overflow: auto;
    font-size: var(--fs-body);
    line-height: var(--lh-body);
    color: var(--text-1);
    background: var(--bg-dialog);
    border: 1px solid var(--stroke-surface);
    border-radius: var(--r-lg);
    padding: var(--sp-5) var(--sp-8) var(--sp-8);
    box-shadow: var(--shadow-dialog);
    animation: rex-pop-in var(--dur-slow) var(--ease-out);
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin: 0 calc(-1 * var(--sp-4)) 0 0;
    min-height: 36px;
  }
  header strong {
    font-family: var(--font-display);
    font-size: var(--fs-subtitle);
    font-weight: var(--fw-semibold);
  }
  .grow {
    flex: 1;
  }
  h3 {
    font-size: var(--fs-body);
    font-weight: var(--fw-semibold);
    margin: var(--sp-7) 0 var(--sp-3);
    color: var(--text-1);
  }
  table {
    width: 100%;
    border-collapse: separate;
    font-size: var(--fs-caption);
    background: var(--bg-card);
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    border-spacing: 0;
    overflow: hidden;
  }
  th {
    text-align: left;
    color: var(--text-3);
    font-weight: var(--fw-regular);
    border-bottom: 1px solid var(--stroke-divider);
    padding: var(--sp-3) var(--sp-4);
  }
  td {
    padding: var(--sp-3) var(--sp-4);
    border-bottom: 1px solid var(--stroke-divider);
    vertical-align: top;
    word-break: break-word;
  }
  tbody tr:last-child td {
    border-bottom: none;
  }
  tbody tr:hover td {
    background: var(--fill-subtle-hover);
  }
  tr.none td {
    color: var(--text-3);
  }
  .ok {
    color: var(--ok);
  }
  .mono,
  code {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
  code {
    padding: 0 var(--sp-1);
    background: var(--fill-control);
    border: 1px solid var(--stroke-control);
    border-radius: var(--r-sm);
  }
  .dim {
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  label.dim {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-3);
  }
  input[type="checkbox"] {
    margin: 0;
    accent-color: var(--accent);
  }
  .err {
    color: var(--err);
    font-size: var(--fs-caption);
  }
  .warn {
    color: var(--warn);
    font-size: var(--fs-caption);
  }
  .err,
  .warn {
    margin-top: var(--sp-2);
  }
  .msg {
    margin-top: var(--sp-4);
    color: var(--text-2);
    font-size: var(--fs-caption);
  }
  .path {
    display: flex;
    gap: var(--sp-4);
    align-items: center;
    margin-bottom: var(--sp-3);
  }
  form {
    display: flex;
    gap: var(--sp-3);
    margin: var(--sp-4) 0 var(--sp-2);
    align-items: center;
  }
  input:not([type]) {
    height: var(--control-h);
    box-sizing: border-box;
    font: inherit;
    color: var(--text-1);
    background: var(--fill-input);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--stroke-control-strong);
    border-radius: var(--r-sm);
    padding: 0 var(--sp-4);
    outline: none;
  }
  input:not([type])::placeholder {
    color: var(--text-3);
  }
  input:not([type]):focus {
    background: var(--fill-input-focus);
    border-bottom-color: var(--accent);
    box-shadow: inset 0 -1px 0 var(--accent);
  }
  .cmd {
    flex: 1;
  }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: var(--control-h);
    padding: 0 var(--sp-5);
    font: inherit;
    color: var(--text-1);
    background: var(--fill-control);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--stroke-control-strong);
    border-radius: var(--r-sm);
    white-space: nowrap;
    cursor: default;
    transition: background-color var(--dur-fast) var(--ease-std);
  }
  button:hover {
    background: var(--fill-control-hover);
  }
  button:active {
    background: var(--fill-control-pressed);
    color: var(--text-2);
  }
  button:disabled {
    color: var(--text-disabled);
    background: var(--fill-control-pressed);
  }
  button[type="submit"] {
    color: var(--on-accent);
    background: var(--accent);
    border-color: transparent;
  }
  button[type="submit"]:hover {
    background: var(--accent-hover);
  }
  button[type="submit"]:active {
    background: var(--accent-pressed);
    color: var(--on-accent);
  }
  header button:last-child {
    width: 32px;
    padding: 0;
    font-size: 16px;
    color: var(--text-2);
    background: transparent;
    border-color: transparent;
  }
  header button:last-child:hover {
    color: var(--text-1);
    background: var(--fill-subtle-hover);
  }
  button.small {
    height: var(--control-h-sm);
    padding: 0 var(--sp-4);
    font-size: var(--fs-caption);
  }
</style>
