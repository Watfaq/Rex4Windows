<script lang="ts">
  // The right panel's PRs: every pull request of the tab's panes, each once
  // (what the agents' sessions there created or mention, and the branches' own
  // PRs; pr.svelte.ts), in groups by state (Open, Draft, Merged, Closed; the
  // last two folded), each group newest change first. A row shows its checks
  // (failed / running / passed), the review decision, why it is listed and the
  // pane; a click opens it large over the tab's panes (PrView). With none,
  // each pane says why (no PR for the branch, gh not signed in…).
  import { prs, prKind, type PanePr } from "./pr.svelte";
  import { autofix } from "./autofix.svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { rex } from "./rex";
  import { clip } from "./clip";
  import Menu, { type MenuItem } from "./ui/Menu.svelte";
  import Dialog from "./ui/Dialog.svelte";
  import Button from "./ui/Button.svelte";
  import Segmented from "./ui/Segmented.svelte";
  import Icon from "./ui/Icon.svelte";
  import { ago, fullTime, hue, initial, took } from "./prui";
  import type { Pr, PrRun } from "./pr.svelte";
  import { settings, setSetting } from "./settings.svelte";

  type Props = {
    server: string;
    session: string;
    /** The tab's panes, focused first. */
    blocks: string[];
    blockLabel: (block: string) => string;
    /** The tab (window): what is hidden is kept per tab. */
    win?: string;
  };
  let { server, session, blocks, blockLabel, win }: Props = $props();

  const hideKey = $derived(`${server}|${session}|${win ?? ""}`);
  const hidden = $derived(settings["prs.hidden"][hideKey] ?? []);
  function setHidden(urls: string[]) {
    const all = { ...settings["prs.hidden"] };
    if (urls.length) all[hideKey] = urls;
    else delete all[hideKey];
    setSetting("prs.hidden", all);
  }
  const all = $derived(prs.ofPanes(server, session, blocks));
  const list = $derived(all.filter((p) => !hidden.includes(p.pr.url)));
  const hiddenHere = $derived(all.length - list.length);
  // Who the user is on GitHub (gh where the tab's first pane works): PRs only mentioned
  // in a conversation that someone else opened go to their own folded group.
  const me = $derived(prs.me[server]);
  $effect(() => {
    const b = blocks[0];
    const d = b ? prs.dirOf(server, session, b) : undefined;
    if (d && prs.me[server] === undefined) prs.whoAmI(server, d);
  });
  const othersMention = (p: PanePr) => p.why === "mentioned" && !!p.pr.author && p.pr.author !== me;
  const GROUPS = [
    { kind: "open", label: "Open" },
    { kind: "draft", label: "Draft" },
    { kind: "merged", label: "Merged" },
    { kind: "closed", label: "Closed" },
    { kind: "pending", label: "Looking up…" },
    { kind: "mentioned", label: "Mentioned" },
  ] as const;
  // Its state not known yet (gh still asked): apart, not counted as open.
  const stateOf = (p: PanePr) => (p.pr.state ? prKind(p.pr) : "pending");
  const kindOf = (p: PanePr) => (othersMention(p) ? "mentioned" : stateOf(p));
  // Folded groups; Merged, Closed and Mentioned start folded.
  let folded = $state<Record<string, boolean>>({ merged: true, closed: true, mentioned: true });
  const groups = $derived(
    GROUPS.map((g) => ({
      ...g,
      items: list.filter((p) => kindOf(p) === g.kind).sort((a, b) => (b.pr.updated ?? "").localeCompare(a.pr.updated ?? "") || b.pr.number - a.pr.number),
    })).filter((g) => g.items.length),
  );

  const reviewWord: Record<string, string> = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required" };
  /** The checks list under a row, unfolded by a click on its check bar. */
  let openRuns = $state<Record<string, boolean>>({});
  const ORDER: Record<PrRun["s"], number> = { bad: 0, wait: 1, ok: 2, skip: 3 };
  /** The check bar's segments: each check, failed first (or the counts, without the list). */
  const segs = (p: Pr): PrRun["s"][] => {
    const r: PrRun["s"][] = p.runs?.length ? p.runs.map((x) => x.s) : [...Array<PrRun["s"]>(p.checks?.bad ?? 0).fill("bad"), ...Array<PrRun["s"]>(p.checks?.wait ?? 0).fill("wait"), ...Array<PrRun["s"]>(p.checks?.ok ?? 0).fill("ok")];
    return r.sort((a, b) => ORDER[a] - ORDER[b]).slice(0, 40);
  };
  const mark = (p: PanePr["pr"]) => {
    const c = p.checks;
    return !c || c.ok + c.bad + c.wait === 0 ? "" : c.bad ? "✗" : c.wait ? "•" : "✓";
  };

  function openPr(p: PanePr) {
    prs.view = { server, session, block: p.block, dir: prs.dirOf(server, session, p.block) ?? "~", url: p.pr.url, blocks };
  }
  export function select(url: string) {
    const p = list.find((x) => x.pr.url === url);
    if (p) openPr(p);
  }

  // ---------------------------------------------------------------- right-click menu
  // Common actions on a PR without opening it. Anything that changes GitHub or types
  // into a pane asks first (a dialog saying what it will do); copying doesn't.
  let ctx = $state<PanePr | null>(null);
  let ask = $state<{ title: string; text: string; go: string; run: () => Promise<string | void>; method?: boolean } | null>(null);
  let askOpen = $state(false);
  let method = $state<"squash" | "merge" | "rebase">("squash");
  let note = $state<{ ok: boolean; text: string } | null>(null);

  /** The tab's panes with a coding agent to send to. */
  const agentPanes = $derived(blocks.filter((b) => prs.agentOf(server, session, b)));
  const agentName = (b: string | undefined) => ((b && prs.agentOf(server, session, b)?.short) || "Claude");
  /** Where a PR's messages go: the pane it was found in, else the tab's first with an agent. */
  const agentFor = (p: PanePr) => (agentPanes.includes(p.block) ? p.block : agentPanes[0]);
  const dirOf = (p: PanePr) => prs.dirOf(server, session, p.block) ?? "~";
  const shellPane = (p: PanePr) => !prs.agentOf(server, session, p.block);

  function copy(t: string, what: string) {
    if ((window as any).__rexAutotest && !(window as any).__rexRealClipboard) (window as any).__rexClipboard = t;
    else clip.write(t);
    note = { ok: true, text: `Copied ${what}.` };
  }
  function confirmThen(title: string, text: string, go: string, run: () => Promise<string | void>, withMethod = false) {
    ask = { title, text, go, run, method: withMethod };
    askOpen = true;
  }
  async function doIt() {
    const a = ask;
    askOpen = false;
    ask = null;
    if (!a) return;
    try {
      const msg = await a.run();
      note = { ok: true, text: msg || "Done." };
    } catch (e) {
      note = { ok: false, text: `${e}` };
    }
  }
  async function act(p: PanePr, action: string, extra: Record<string, unknown> = {}) {
    const r = await invoke<{ ok: boolean; out?: string; error?: string }>("rex_pr_act", { server, path: dirOf(p), url: p.pr.url, action, ...extra });
    prs.forget(server);
    if (!r.ok) throw r.error ?? "gh failed";
    return r.out?.trim() || "Done.";
  }
  async function paste(block: string, text: string) {
    await invoke("rex_input", { server, sessionId: session, blockId: block, items: [{ paste: text }] });
  }
  type Check = { name?: string; context?: string; workflowName?: string; conclusion?: string; state?: string; status?: string; detailsUrl?: string; targetUrl?: string };
  const FAILED = ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];
  async function failedLogsMessage(p: PanePr): Promise<string> {
    const d = await invoke<{ error?: string; title?: string; headRefName?: string; statusCheckRollup?: Check[] }>("rex_pr_detail", { server, path: dirOf(p), url: p.pr.url });
    if (d.error) throw d.error;
    const bad = (d.statusCheckRollup ?? []).filter((c) => FAILED.includes((c.conclusion || c.state || c.status || "").toUpperCase()));
    if (!bad.length) throw "No failed checks.";
    const parts: string[] = [];
    for (const c of bad) {
      const name = `${c.workflowName ? `${c.workflowName} / ` : ""}${c.name ?? c.context ?? "check"}`;
      const run = Number(/\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? c.targetUrl ?? "")?.[1] ?? 0);
      const log = run ? ((await invoke<{ text?: string }>("rex_pr_check_log", { server, path: dirOf(p), url: p.pr.url, run }).catch(() => ({}) as { text?: string })).text ?? "").split("\n").slice(-60).join("\n") : "";
      parts.push(`${parts.length + 1}. ${name}${c.detailsUrl ? ` (${c.detailsUrl})` : ""}${log ? `\n\`\`\`\n${log}\n\`\`\`` : ""}`);
    }
    return `Checks failed on PR #${p.pr.number} “${d.title ?? ""}” (${d.headRefName ?? ""}): ${p.pr.url}\n\n${parts.join("\n\n")}\n\nPlease find the cause and fix it.`;
  }
  async function threadsMessage(p: PanePr): Promise<string> {
    const t = await invoke<{ path: string; line?: number | null; startLine?: number | null; resolved: boolean; outdated: boolean; comments: { author?: string; body?: string; diffHunk?: string }[] }[] | { error: string }>("rex_pr_threads", { server, path: dirOf(p), url: p.pr.url });
    if (!Array.isArray(t)) throw t.error;
    const open = t.filter((x) => !x.resolved && x.comments.length);
    if (!open.length) throw "No unresolved review comments.";
    const parts = open.map((x, i) => {
      const loc = `${x.path}${x.line ? `:${x.startLine && x.startLine !== x.line ? `${x.startLine}-` : ""}${x.line}` : ""}${x.outdated ? " (outdated)" : ""}`;
      const code = (x.comments[0].diffHunk ?? "").split("\n").filter((l) => !l.startsWith("@@")).slice(-4).join("\n");
      return `${i + 1}. ${loc}${code ? `\n\`\`\`\n${code}\n\`\`\`` : ""}\n${x.comments.map((c) => `${c.author ?? "?"}: ${(c.body ?? "").trim()}`).join("\n")}`;
    });
    return `Unresolved review comments on PR #${p.pr.number} “${p.pr.title ?? ""}”: ${p.pr.url}\n\n${parts.join("\n\n")}\n\nPlease address each one.`;
  }
  const reviewPrompt = (p: PanePr) => `Please review PR #${p.pr.number} “${p.pr.title ?? ""}”: ${p.pr.url}\nRead the diff (gh pr diff ${p.pr.number}) and point out bugs, risky changes and missing tests, file:line for each. Don't change anything yet.`;
  /** Paste a message (built when picked) into the tab's Claude or Codex pane, after showing it. */
  async function toAgent(p: PanePr, what: string, build: () => Promise<string> | string) {
    const to = agentFor(p);
    if (!to) return (note = { ok: false, text: "No Claude Code or Codex pane in this tab." });
    note = { ok: true, text: `Gathering ${what}…` };
    let text = "";
    try {
      text = await build();
    } catch (e) {
      return (note = { ok: false, text: `${e}` });
    }
    note = null;
    confirmThen(`Paste into ${blockLabel(to)}?`, `Paste ${what} into ${agentName(to)}'s input (no Enter; you send it):\n\n${text.length > 1200 ? text.slice(0, 1200) + "…" : text}`, "Paste", async () => {
      await paste(to, text);
      return `Pasted ${what} into ${blockLabel(to)}.`;
    });
  }
  function checkout(p: PanePr, newTab: boolean) {
    const n = p.pr.number;
    if (newTab) {
      const dir = prs.workDir(server, session, p.block) ?? dirOf(p);
      confirmThen("Check out in a new tab?", `Open a new tab in ${dir} and type “gh pr checkout ${n}” there.`, "Open and check out", async () => {
        window.dispatchEvent(new CustomEvent("rex-new-tab", { detail: { server, dir, type: `gh pr checkout ${n}\r` } }));
        return `Opening a tab for #${n}…`;
      });
    } else
      confirmThen("Check out in this pane?", `Type “gh pr checkout ${n}” into ${blockLabel(p.block)}, which switches its folder to the PR's branch${p.pr.branch ? ` (${p.pr.branch})` : ""}.`, "Type it in the pane", async () => {
        await rex.call(server, "com.superlogical.terminal.write", { session_id: session, block_id: p.block, args: { data: `gh pr checkout ${n}\r` } });
        return `Typed “gh pr checkout ${n}” in ${blockLabel(p.block)}.`;
      });
  }

  function menuFor(p: PanePr): MenuItem[] {
    const pr = p.pr;
    const st = pr.state ?? "";
    const isOpen = st === "OPEN";
    const n = `#${pr.number}`;
    const af = autofix.isOn(pr.url);
    const noAgent = !agentPanes.length;
    const who = agentName(agentFor(p));
    const items: MenuItem[] = [
      { label: "Open details", icon: "open", run: () => openPr(p) },
      { label: "Open in browser", run: () => invoke("rex_open_url", { url: pr.url }).catch(() => {}) },
      "sep",
      { label: "Copy link", icon: "copy", run: () => copy(pr.url, "the link") },
      { label: `Copy ${n}`, run: () => copy(n, n) },
      ...(pr.branch ? [{ label: "Copy branch name", run: () => copy(pr.branch!, "the branch name") }] : []),
      ...(pr.title ? [{ label: "Copy title", run: () => copy(pr.title!, "the title") }] : []),
    ];
    if (isOpen)
      items.push(
        "sep",
        { label: "Check out in this pane…", disabled: !shellPane(p), run: () => checkout(p, false) },
        { label: "Check out in a new tab…", run: () => checkout(p, true) },
      );
    items.push(
      "sep",
      { label: `Send failed CI logs to ${who}…`, disabled: noAgent || !pr.checks?.bad, run: () => toAgent(p, "the failed checks' logs", () => failedLogsMessage(p)) },
      { label: `Send unresolved review comments to ${who}…`, disabled: noAgent, run: () => toAgent(p, "the unresolved review comments", () => threadsMessage(p)) },
      { label: `Ask ${who} to review this PR…`, disabled: noAgent, run: () => toAgent(p, "a review request", () => reviewPrompt(p)) },
    );
    if (isOpen) {
      items.push("sep", {
        label: af ? "Turn AutoFix off" : "Turn AutoFix on",
        checked: af,
        run: () => {
          if (af) return autofix.disable(pr.url);
          // Said, not a menu item that doesn't react.
          void autofix.choose(server, session, pr.url, blocks).then((c) => {
            // No agent's pane, or not clear which one works on it: the PR view says so (no notice).
            if ("none" in c || "ask" in c) return openPr(p);
            autofix.enable({ url: pr.url, number: pr.number, server, session, block: c.block, dir: dirOf(p), picked: c.picked, conv: c.conv });
          });
        },
      });
      items.push(
        "sep",
        ...(pr.checks?.bad ? [{ label: "Re-run failed checks…", icon: "refresh" as const, run: () => confirmThen("Run failed checks again?", `Start the failed GitHub Actions jobs of ${n} again.`, "Run again", async () => {
          const d = await invoke<{ statusCheckRollup?: Check[] }>("rex_pr_detail", { server, path: dirOf(p), url: pr.url });
          const runs = [...new Set((d.statusCheckRollup ?? []).filter((c) => FAILED.includes((c.conclusion || c.state || c.status || "").toUpperCase())).map((c) => Number(/\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? c.targetUrl ?? "")?.[1] ?? 0)).filter(Boolean))];
          return act(p, "rerun", { runs });
        }) }] : []),
        { label: "Approve…", run: () => confirmThen(`Approve ${n}?`, `Approve ${n} as you, on GitHub.`, "Approve", () => act(p, "approve")) },
        { label: "Merge…", run: () => confirmThen(`Merge ${n}?`, `Merge ${n}${pr.branch ? ` (${pr.branch})` : ""} on GitHub. This can't be undone from here.`, "Merge", () => act(p, "merge", { method }), true) },
        pr.draft
          ? { label: "Mark ready for review…", run: () => confirmThen(`Mark ${n} ready?`, `Mark ${n} ready for review on GitHub.`, "Mark ready", () => act(p, "ready")) }
          : { label: "Convert to draft…", run: () => confirmThen(`Convert ${n} to a draft?`, `Convert ${n} to a draft on GitHub.`, "Convert to draft", () => act(p, "draft")) },
        { label: "Close PR…", danger: true, run: () => confirmThen(`Close ${n}?`, `Close ${n} on GitHub without merging. It can be reopened.`, "Close PR", () => act(p, "close")) },
      );
    } else if (st === "CLOSED") {
      items.push("sep", { label: "Reopen PR…", run: () => confirmThen(`Reopen ${n}?`, `Reopen ${n} on GitHub.`, "Reopen", () => act(p, "reopen")) });
    }
    items.push("sep", { label: "Hide from this tab", icon: "eye", run: () => setHidden([...hidden, pr.url]) });
    items.push({ label: "Refresh", icon: "refresh", run: () => prs.forget(server) });
    return items;
  }
</script>
{#snippet stateIcon(k: string)}
  <span class="si {k}" data-pr-state={k} title={k === "pending" ? "Looking up" : k[0].toUpperCase() + k.slice(1)}><Icon name={k === "merged" ? "pr-merged" : k === "closed" ? "pr-closed" : k === "draft" ? "pr-draft" : "pr-open"} size={16} /></span>
{/snippet}

<div class="head">
  <span class="sum">
    {#each groups.filter((g) => g.kind !== "pending" && g.kind !== "mentioned") as g, i (g.kind)}{#if i}<span class="dot">·</span>{/if}<span class="sg {g.kind}">{g.items.length} {g.label.toLowerCase()}</span>{/each}
  </span>
  <span class="sort" data-pr-sort title="Grouped by state, newest change first">newest change first</span>
  <button class="ib" title="Look again now" aria-label="Refresh" onclick={() => prs.forget(server)}><Icon name="refresh" size={14} /></button>
</div>
<div class="list" data-pr-rows={list.length} data-pr-order={list.map((p) => p.pr.number).join(",")}>
  {#each groups as g (g.kind)}
    <section data-pr-group={g.kind}>
      <button class="gh" data-pr-group-head={g.kind} aria-expanded={!folded[g.kind]} onclick={() => (folded[g.kind] = !folded[g.kind])}>
        <span class="chev" class:shut={folded[g.kind]}><Icon name="chevron-down" size={12} /></span>
        <span class="gl {g.kind}">{g.label}</span>
        <span class="gn">{g.items.length}</span>
        <span class="rule"></span>
      </button>
      {#if !folded[g.kind]}
        <ul>
          {#each g.items as p (p.pr.url)}
            {@const c = p.pr.checks}
            {@const k = stateOf(p)}
            {@const runs = segs(p.pr)}
            <li class="card {k}" class:on={prs.view?.url === p.pr.url}>
              <button class="row" data-pr-row={p.pr.number} title={p.pr.url} onclick={() => openPr(p)} oncontextmenu={(e) => (e.preventDefault(), (ctx = p))}>
                <span class="l1">
                  {@render stateIcon(k)}
                  <span class="t">{p.pr.title ?? p.pr.url.replace(/^https:\/\/[^/]+\//, "")}</span>
                  {#if !autofix.isOn(p.pr.url) && (autofix.asks[p.pr.url] || autofix.watches[p.pr.url]?.paused)}<span class="afb hot" data-pr-autofix={autofix.asks[p.pr.url] ? "ask" : "paused"} title={autofix.asks[p.pr.url] ? "AutoFix: pick which Claude Code works on it (in the PR)" : `AutoFix paused: ${autofix.watches[p.pr.url]?.paused}`}>A?</span>{/if}{#if autofix.isOn(p.pr.url)}<span class="afb" class:hot={!!autofix.watches[p.pr.url]?.pending} data-pr-autofix={autofix.watches[p.pr.url]?.pending ? "pending" : "on"} title={autofix.watches[p.pr.url]?.pending ? `AutoFix found: ${autofix.watches[p.pr.url]?.pending?.what.join("; ")}${autofix.watches[p.pr.url]?.draft ? " (not sent: unsent draft in Claude's input box)" : ""}` : "AutoFix is watching it"}>AutoFix</span>{/if}
                </span>
                <span class="l2">
                  <span class="n">#{p.pr.number}</span>
                  {#if p.pr.author}<span class="dot">·</span><span class="au" data-pr-author={p.pr.author} class:me={p.pr.author === me}><span class="av" style="--h:{hue(p.pr.author)}">{initial(p.pr.author)}</span>{p.pr.author}</span>{/if}
                  {#if p.pr.updated}<span class="dot">·</span><span class="when" title="Last change: {fullTime(p.pr.updated)}">{ago(p.pr.updated)}</span>{/if}
                  <span class="grow"></span>
                  {#if p.pr.additions != null}<span class="ds" title="{p.pr.additions} added, {p.pr.deletions ?? 0} removed"><span class="a">+{p.pr.additions}</span><span class="d">−{p.pr.deletions ?? 0}</span></span>{/if}
                </span>
                {#if p.pr.branch}
                  <span class="l3">
                    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                    <span class="chip" title="Copy {p.pr.branch}" onclick={(e) => (e.stopPropagation(), copy(p.pr.branch!, "the branch name"))}><Icon name="branch" size={12} /><span class="bn">{p.pr.branch}</span></span>
                    {#if p.pr.base}<span class="arr">→</span><span class="chip base"><span class="bn">{p.pr.base}</span></span>{/if}
                  </span>
                {/if}
                <span class="l4">
                  {#if c && c.ok + c.bad + c.wait}
                    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                    <span class="ci" class:open={openRuns[p.pr.url]} data-pr-checks={mark(p.pr)} data-pr-counts="{c.ok}/{c.bad}/{c.wait}" title="Checks: {c.ok} passed, {c.bad} failed, {c.wait} running. Click for the list." onclick={(e) => (e.stopPropagation(), (openRuns[p.pr.url] = !openRuns[p.pr.url]))}>
                      <span class="bar">{#each runs as s, i (i)}<i class={s}></i>{/each}</span>
                      <span class="cw {c.bad ? 'bad' : c.wait ? 'wait' : 'ok'}">{c.bad ? `${c.bad} failed` : c.wait ? `${c.wait} running` : `${c.ok}/${c.ok} passed`}</span>
                      <span class="cc"><Icon name="chevron-down" size={10} /></span>
                    </span>
                  {:else if p.pr.state}
                    <span class="none">No checks</span>
                  {/if}
                  <span class="grow"></span>
                  {#if p.pr.review && reviewWord[p.pr.review]}<span class="rv {p.pr.review.toLowerCase()}" data-pr-review={p.pr.review}>{reviewWord[p.pr.review]}</span>{/if}
                </span>
                <span class="l5">
                  <span class="why" data-pr-why-linked={p.why} title={p.why === "created" ? `${prs.agentOf(server, session, p.block)?.name ?? "The agent"} opened it in this conversation, or pushed to its branch` : p.why === "branch" ? "The PR of the branch this pane works on" : "A link to it, or PR #n, in what you or the agent wrote in this conversation"}>{p.why === "created" ? "Worked on here" : p.why === "branch" ? "This branch" : `Mentioned${p.count && p.count > 1 ? ` ${p.count}×` : ""}`}</span>
                  <span class="from" title="The pane it comes from">· {blockLabel(p.block)}</span>
                </span>
              </button>
              {#if openRuns[p.pr.url] && p.pr.runs?.length}
                <ul class="runs" data-pr-runs={p.pr.number}>
                  {#each [...p.pr.runs].sort((a, b) => ORDER[a.s] - ORDER[b.s]) as r, i (i)}
                    <li>
                      <button class="run {r.s}" title={r.url ?? ""} onclick={() => r.url && invoke("rex_open_url", { url: r.url }).catch(() => {})}>
                        <span class="rm">{#if r.s === "ok"}<Icon name="check" size={12} />{:else if r.s === "bad"}<Icon name="dismiss" size={12} />{:else if r.s === "skip"}<span class="skipm"></span>{:else}<span class="spin"></span>{/if}</span>
                        <span class="rn">{r.name}</span>
                        <span class="rt">{r.s === "skip" ? "skipped" : r.s === "wait" ? "running" : took(r.start, r.end)}</span>
                      </button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {:else}
    <ul class="whys">
      {#each blocks as b (b)}
        <li class="msg" data-pr-why><b>{blockLabel(b)}</b><span>{prs.explain(server, session, b)}</span></li>
      {/each}
    </ul>
  {/each}
  {#if hiddenHere}<button class="unhide" data-pr-unhide={hiddenHere} onclick={() => setHidden([])}>Show {hiddenHere} hidden</button>{/if}
</div>
{#if note}<div class="note" class:bad={!note.ok} data-pr-menu-note>{note.text}</div>{/if}
<div class="mhost" data-pr-menu={ctx?.pr.number ?? ""}>
  <Menu items={ctx ? menuFor(ctx) : []} open={!!ctx} onclose={() => (ctx = null)} align="left" label="Pull request" />
</div>

<Dialog bind:open={askOpen} title={ask?.title ?? ""} width={560} onclose={() => (ask = null)}>
  <p class="ask" data-prmenu-ask={ask?.go ?? ""}>{ask?.text}</p>
  {#if ask?.method}
    <Segmented
      bind:value={method}
      label="How to merge"
      options={[
        { value: "squash", label: "Squash" },
        { value: "merge", label: "Merge commit" },
        { value: "rebase", label: "Rebase" },
      ]}
    />
  {/if}
  {#snippet footer()}
    <Button data-prmenu-cancel onclick={() => ((askOpen = false), (ask = null))}>Cancel</Button>
    <Button variant="accent" data-prmenu-ok onclick={doIt}>{ask?.go ?? "OK"}</Button>
  {/snippet}
</Dialog>

<style>
  /* PR state colors (GitHub's), per theme. */
  .head,
  .list {
    --c-open: #3fb950;
    --c-merged: #a371f7;
    --c-closed: #f85149;
    --c-wait: #d29922;
    --c-draft: var(--text-3);
  }
  :global([data-theme="light"]) .head,
  :global([data-theme="light"]) .list {
    --c-open: #1a7f37;
    --c-merged: #8250df;
    --c-closed: #cf222e;
    --c-wait: #9a6700;
  }
  .mhost {
    position: relative;
  }
  .note {
    margin-top: var(--sp-2);
    padding: 6px 10px;
    font-size: 11px;
    border-radius: var(--r-md);
    background: var(--fill-subtle-hover);
    white-space: pre-wrap;
  }
  .note.bad {
    background: var(--err-bg);
  }
  .ask {
    white-space: pre-wrap;
    margin: 0 0 var(--sp-4);
    max-height: 50vh;
    overflow: auto;
    font-size: 12px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 2px var(--sp-3);
    font-size: 11px;
  }
  .sum {
    display: flex;
    gap: 5px;
    color: var(--text-2);
    font-weight: 600;
  }
  .sg.open {
    color: var(--c-open);
  }
  .sg.merged {
    color: var(--c-merged);
  }
  .sg.closed {
    color: var(--c-closed);
  }
  .sort {
    flex: 1;
    color: var(--text-3);
    text-align: right;
  }
  .ib {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-std);
  }
  .ib:hover {
    background: var(--fill-subtle-hover);
    color: var(--text-1);
  }
  section {
    margin-bottom: var(--sp-3);
  }
  .gh {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 4px 2px 6px;
    border: 0;
    background: var(--bg-layer-solid, var(--bg-solid));
    color: var(--text-2);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    cursor: pointer;
    text-align: left;
  }
  .chev {
    display: grid;
    color: var(--text-3);
    transition: transform var(--dur-normal) var(--ease-out);
  }
  .chev.shut {
    transform: rotate(-90deg);
  }
  .gl.open {
    color: var(--c-open);
  }
  .gl.merged {
    color: var(--c-merged);
  }
  .gl.closed {
    color: var(--c-closed);
  }
  .gl.mentioned {
    color: var(--text-3);
  }
  .au.me {
    color: var(--text-1);
  }
  .unhide {
    display: block;
    margin: var(--sp-2) auto;
    padding: 2px 10px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--text-3);
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }
  .unhide:hover {
    color: var(--text-1);
    background: var(--fill-subtle-hover);
  }
  .gn {
    min-width: 18px;
    padding: 0 6px;
    border-radius: var(--r-full);
    background: var(--fill-subtle-hover);
    color: var(--text-2);
    font-size: 10px;
    line-height: 16px;
    text-align: center;
    letter-spacing: 0;
  }
  .rule {
    flex: 1;
    height: 1px;
    background: var(--stroke-divider);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .card {
    position: relative;
    border: 1px solid var(--stroke-card);
    border-radius: var(--r-lg);
    background: var(--bg-card);
    overflow: hidden;
    transition:
      border-color var(--dur-fast) var(--ease-std),
      background var(--dur-fast) var(--ease-std);
  }
  .card::before {
    content: "";
    position: absolute;
    left: 0;
    top: 10px;
    bottom: 10px;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--accent);
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-std);
  }
  .card:hover {
    border-color: var(--stroke-control-strong);
    background: var(--fill-control-hover);
  }
  .card.on {
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    background: color-mix(in srgb, var(--accent) 7%, var(--bg-card));
  }
  .card.on::before {
    opacity: 1;
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 5px;
    width: 100%;
    padding: 10px 12px 9px;
    border: 0;
    background: transparent;
    color: var(--text-1);
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .row:focus-visible {
    outline: 2px solid var(--stroke-focus);
    outline-offset: -2px;
    border-radius: var(--r-lg);
  }
  .l1,
  .l2,
  .l3,
  .l4,
  .l5 {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-width: 0;
  }
  .l1 {
    align-items: flex-start;
    gap: 8px;
  }
  .l2,
  .l3,
  .l4,
  .l5 {
    box-sizing: border-box;
    padding-left: 24px;
  }
  .grow {
    flex: 1;
  }
  .si {
    flex: none;
    display: grid;
    margin-top: 1px;
    color: var(--c-open);
  }
  .si.merged {
    color: var(--c-merged);
  }
  .si.closed {
    color: var(--c-closed);
  }
  .si.draft,
  .si.pending {
    color: var(--c-draft);
  }
  .t {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    font-weight: 600;
    line-height: 18px;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .l2 {
    color: var(--text-3);
    font-size: 11px;
  }
  .n {
    font-variant-numeric: tabular-nums;
    color: var(--text-2);
  }
  .dot {
    color: var(--text-3);
    opacity: 0.7;
  }
  .au {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .av {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    font-size: 8px;
    font-weight: 700;
    color: #fff;
    background: hsl(var(--h) 45% 45%);
  }
  .ds {
    display: inline-flex;
    gap: 4px;
    font-family: var(--font-mono);
    font-size: 10.5px;
  }
  .a {
    color: var(--c-open);
  }
  .d {
    color: var(--c-closed);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 62%;
    padding: 1px 6px;
    border-radius: var(--r-sm);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
    color: var(--text-2);
    font-family: var(--font-mono);
    font-size: 10.5px;
    line-height: 16px;
    transition: background var(--dur-fast) var(--ease-std);
  }
  .chip:not(.base) {
    cursor: copy;
  }
  .chip:not(.base):hover {
    background: color-mix(in srgb, var(--accent) 20%, transparent);
    color: var(--text-1);
  }
  .chip.base {
    flex: none;
    max-width: 30%;
    background: var(--fill-subtle-hover);
  }
  .bn {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .arr {
    color: var(--text-3);
    font-size: 10px;
  }
  .ci {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 4px 2px 2px;
    margin-left: -2px;
    border-radius: var(--r-sm);
    font-size: 11px;
    cursor: pointer;
  }
  .ci:hover {
    background: var(--fill-subtle-hover);
  }
  .bar {
    display: flex;
    gap: 1.5px;
    width: 84px;
    height: 6px;
  }
  .bar i {
    flex: 1;
    min-width: 1.5px;
    border-radius: 1.5px;
    background: var(--c-open);
  }
  .bar i:first-child {
    border-radius: 3px 1.5px 1.5px 3px;
  }
  .bar i:last-child {
    border-radius: 1.5px 3px 3px 1.5px;
  }
  .bar i.bad {
    background: var(--c-closed);
  }
  .bar i.wait {
    background: var(--c-wait);
    animation: pulse 1.6s steps(6) infinite;
  }
  .bar i.skip {
    background: var(--text-disabled);
  }
  @keyframes pulse {
    50% {
      opacity: 0.45;
    }
  }
  .cw {
    font-variant-numeric: tabular-nums;
  }
  .cw.ok {
    color: var(--text-3);
  }
  .cw.bad {
    color: var(--c-closed);
    font-weight: 600;
  }
  .cw.wait {
    color: var(--c-wait);
  }
  .cc {
    display: grid;
    color: var(--text-3);
    transition: transform var(--dur-normal) var(--ease-out);
  }
  .ci.open .cc {
    transform: rotate(180deg);
  }
  .none {
    color: var(--text-3);
    font-size: 11px;
  }
  .rv {
    flex: none;
    padding: 0 7px;
    border-radius: var(--r-full);
    font-size: 10.5px;
    line-height: 17px;
    color: var(--c-wait);
    background: color-mix(in srgb, var(--c-wait) 14%, transparent);
  }
  .rv.approved {
    color: var(--c-open);
    background: color-mix(in srgb, var(--c-open) 14%, transparent);
  }
  .rv.changes_requested {
    color: var(--c-closed);
    background: color-mix(in srgb, var(--c-closed) 14%, transparent);
  }
  .l5 {
    color: var(--text-3);
    font-size: 10.5px;
  }
  .from {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .afb {
    flex: none;
    font-size: 10px;
    padding: 0 6px;
    border-radius: var(--r-full);
    line-height: 16px;
    color: var(--accent);
    background: var(--accent-subtle);
  }
  .afb.hot {
    color: var(--c-wait);
    background: color-mix(in srgb, var(--c-wait) 16%, transparent);
    font-weight: 600;
  }
  .runs {
    gap: 0;
    padding: 4px 6px 6px 30px;
    border-top: 1px solid var(--stroke-divider);
    max-height: 260px;
    overflow: auto;
    animation: open var(--dur-normal) var(--ease-out);
  }
  @keyframes open {
    from {
      opacity: 0;
      transform: translateY(-3px);
    }
  }
  .run {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 3px 6px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-1);
    font: inherit;
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }
  .run:hover {
    background: var(--fill-subtle-hover);
  }
  .rm {
    flex: none;
    display: grid;
    place-items: center;
    width: 14px;
    color: var(--c-open);
  }
  .run.bad .rm {
    color: var(--c-closed);
  }
  .run.bad .rn {
    font-weight: 600;
  }
  .run.skip {
    color: var(--text-3);
  }
  .skipm {
    width: 8px;
    height: 1.5px;
    background: var(--text-3);
  }
  .spin {
    width: 9px;
    height: 9px;
    border: 1.5px solid var(--c-wait);
    border-right-color: transparent;
    border-radius: 50%;
    animation: spin 0.9s steps(10) infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .rn {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rt {
    flex: none;
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .whys {
    gap: 4px;
  }
  .msg {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px;
    border: 1px dashed var(--stroke-control-strong);
    border-radius: var(--r-lg);
    color: var(--text-3);
    font-size: var(--fs-caption);
  }
  .msg b {
    color: var(--text-2);
    font-weight: 600;
  }
  @media (prefers-reduced-motion: reduce) {
    .bar i.wait,
    .spin,
    .runs {
      animation: none;
    }
  }
</style>
