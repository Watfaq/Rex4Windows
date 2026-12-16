<script lang="ts">
  // The Settings dialog. Open with Ctrl+, or ui.settingsOpen = true (openSettings()).
  // Every control writes straight to the settings store, so changes apply live.
  import { onMount } from "svelte";
  import {
    settings,
    defaults,
    setSetting,
    resetSettings,
    terminalFontFamily,
    theme,
    DEFAULT_TERMINAL_FONT,
    ui,
    type CursorStyle,
    type ThemePref,
    CJK_FONTS,
    DEFAULT_CJK_FONT,
  } from "../settings.svelte";
  import { terminalTheme } from "../terminalTheme";
  import { keyOf } from "../shortcuts";
  import Dialog from "./Dialog.svelte";
  import OfficialSetup from "../usage/OfficialSetup.svelte";
  import Button from "./Button.svelte";
  import Icon from "./Icon.svelte";
  import Toggle from "./Toggle.svelte";
  import Segmented from "./Segmented.svelte";
  import type { IconName } from "./icons";

  const CANDIDATES = [
    "Cascadia Mono",
    "Cascadia Code",
    "Cascadia Mono NF",
    "Cascadia Code NF",
    "CaskaydiaCove Nerd Font",
    "Sarasa Mono SC",
    "Sarasa Term SC",
    "Sarasa Fixed SC",
    "JetBrains Mono",
    "Fira Code",
    "Iosevka",
    "Source Code Pro",
    "Hack",
    "Consolas",
    "Lucida Console",
    "Courier New",
  ];
  let installed = $state<string[]>([]);
  let cjkInstalled = $state<string[]>([]);

  /** A font is there if text measures differently from both generic fallbacks. */
  function hasFont(name: string) {
    const c = document.createElement("canvas").getContext("2d")!;
    const sample = "mmmmmmmmmmlli10OO@#你好";
    return ["monospace", "serif"].some((base) => {
      c.font = `32px ${base}`;
      const a = c.measureText(sample).width;
      c.font = `32px "${name}", ${base}`;
      return c.measureText(sample).width !== a;
    });
  }

  onMount(() => {
    installed = CANDIDATES.filter(hasFont);
    cjkInstalled = CJK_FONTS.filter((f) => f === DEFAULT_CJK_FONT || hasFont(f));
  });

  // The font field shows the first family without quotes; custom lists are kept as typed.
  const fontShown = $derived.by(() => {
    const f = settings["terminal.fontFamily"];
    if (f === DEFAULT_TERMINAL_FONT) return "Cascadia Mono";
    const parts = f.split(",").map((s) => s.trim().replace(/^["']|["']$/g, ""));
    return parts.length === 1 ? parts[0] : f;
  });

  function setFont(v: string) {
    v = v.trim();
    if (!v || v === "Cascadia Mono") return setSetting("terminal.fontFamily", DEFAULT_TERMINAL_FONT);
    setSetting("terminal.fontFamily", v.includes(",") || v.includes('"') ? v : `"${v}"`);
  }

  $effect(() => {
    if (!ui.settingsOpen || !ui.section) return;
    const s = ui.section;
    ui.section = "";
    // After the machines are listed, which makes it longer.
    for (const ms of [0, 400]) setTimeout(() => document.querySelector(`[data-section="${s}"]`)?.scrollIntoView({ block: "start" }), ms);
  });

  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const preview = $derived(terminalTheme(theme.resolved));
</script>

{#snippet row(icon: IconName, title: string, desc: string, control: import("svelte").Snippet)}
  <div class="row">
    <Icon name={icon} size={18} />
    <div class="what">
      <div class="title">{title}</div>
      {#if desc}<div class="desc">{desc}</div>{/if}
    </div>
    <div class="control">{@render control()}</div>
  </div>
{/snippet}

<Dialog bind:open={ui.settingsOpen} title="Settings" width={600}>
  <h3>Appearance</h3>
  <div class="group">
    {#snippet themeCtl()}
      <Segmented
        label="Theme"
        value={settings["appearance.theme"]}
        options={[
          { value: "system", label: "System", icon: "desktop" },
          { value: "light", label: "Light", icon: "sun" },
          { value: "dark", label: "Dark", icon: "moon" },
        ]}
        onchange={(v: ThemePref) => setSetting("appearance.theme", v)}
      />
    {/snippet}
    {@render row("sun", "Theme", "System follows Windows' app mode", themeCtl)}
    {#snippet micaCtl()}
      <Toggle
        label="Mica backdrop"
        checked={settings["appearance.backdrop"] === "mica"}
        onchange={(v) => setSetting("appearance.backdrop", v ? "mica" : "solid")}
      />
    {/snippet}
    {@render row(
      "window",
      "Mica backdrop",
      theme.backdrop === "mica" || settings["appearance.backdrop"] === "solid"
        ? "Let the desktop tint the window (Windows 11)"
        : "Not available here, using a solid background",
      micaCtl,
    )}
    {#snippet cjkCtl()}
      <select class="text" value={settings["appearance.cjkFont"]} onchange={(e) => setSetting("appearance.cjkFont", e.currentTarget.value)}>
        {#each cjkInstalled as f (f)}<option value={f} style="font-family:'{f}'">{f}</option>{/each}
      </select>
    {/snippet}
    {@render row("font", "Chinese font", "中文界面和终端里的汉字 · 永和九年，岁在癸丑", cjkCtl)}
  </div>

  <h3>Terminal</h3>  <div class="group">
    {#snippet fontCtl()}
      <input
        class="text"
        list="rex-fonts"
        value={fontShown}
        spellcheck="false"
        onchange={(e) => setFont(e.currentTarget.value)}
        aria-label="Font family"
      />
      <datalist id="rex-fonts">
        {#each installed as f (f)}<option value={f}></option>{/each}
      </datalist>
    {/snippet}
    {@render row("font", "Font", "CJK falls back to Sarasa Mono SC or Microsoft YaHei UI", fontCtl)}
    {#snippet sizeCtl()}
      <div class="stepper">
        <button
          type="button"
          aria-label="Smaller"
          onclick={() => setSetting("terminal.fontSize", clamp(settings["terminal.fontSize"] - 1, 8, 32))}>−</button
        >
        <input
          type="number"
          min="8"
          max="32"
          value={settings["terminal.fontSize"]}
          aria-label="Font size"
          onchange={(e) => setSetting("terminal.fontSize", clamp(+e.currentTarget.value || 14, 8, 32))}
        />
        <button
          type="button"
          aria-label="Larger"
          onclick={() => setSetting("terminal.fontSize", clamp(settings["terminal.fontSize"] + 1, 8, 32))}>+</button
        >
      </div>
    {/snippet}
    {@render row("font", "Font size", "", sizeCtl)}
    {#snippet lineCtl()}
      <div class="slider">
        <input
          type="range"
          min="1"
          max="1.6"
          step="0.05"
          value={settings["terminal.lineHeight"]}
          aria-label="Line height"
          oninput={(e) => setSetting("terminal.lineHeight", +e.currentTarget.value)}
        />
        <span class="num">{settings["terminal.lineHeight"].toFixed(2)}</span>
      </div>
    {/snippet}
    {@render row("split-down", "Line height", "", lineCtl)}
    {#snippet cursorCtl()}
      <Segmented
        label="Cursor style"
        value={settings["terminal.cursorStyle"]}
        options={[
          { value: "bar", label: "Bar" },
          { value: "block", label: "Block" },
          { value: "underline", label: "Underline" },
        ]}
        onchange={(v: CursorStyle) => setSetting("terminal.cursorStyle", v)}
      />
    {/snippet}
    {@render row("terminal", "Cursor", "", cursorCtl)}
    {#snippet blinkCtl()}
      <Toggle
        label="Blinking cursor"
        checked={settings["terminal.cursorBlink"]}
        onchange={(v) => setSetting("terminal.cursorBlink", v)}
      />
    {/snippet}
    {@render row("terminal", "Blinking cursor", "", blinkCtl)}
    {#snippet serverCtl()}
      <Toggle
        label="Server colors"
        checked={settings["terminal.serverColors"]}
        onchange={(v) => setSetting("terminal.serverColors", v)}
      />
    {/snippet}
    {@render row("globe", "Use the server's colors", "Foreground, background and cursor from the Rex config", serverCtl)}
    {#snippet lastTabCtl()}
      <Toggle label="Closing the last tab ends the session" checked={settings["session.endWithLastTab"]} onchange={(v) => setSetting("session.endWithLastTab", v)} />
    {/snippet}
    {@render row("dismiss", "Closing the last tab ends the session", "Like Windows Terminal. Off: the session stays on the server, empty. Ctrl+Shift+T brings it back for a minute", lastTabCtl)}
    {#snippet restoreCtl()}
      <Segmented
        label="After a restart"
        value={settings["session.restore"]}
        options={[
          { value: "auto", label: "Restore" },
          { value: "ask", label: "Ask" },
          { value: "off", label: "Off" },
        ]}
        onchange={(v: "auto" | "ask" | "off") => setSetting("session.restore", v)}
      />
    {/snippet}
    {@render row("history", "Tabs after a restart", "Restore: the tabs a reboot or server restart took come back by themselves (shells in their folders, Claude Code and Codex conversations resumed), with Undo for a few seconds. Ask: a notice offers it", restoreCtl)}
    {#snippet copySelCtl()}
      <Toggle label="Copy on select" checked={settings["terminal.copyOnSelect"]} onchange={(v) => setSetting("terminal.copyOnSelect", v)} />
    {/snippet}
    {@render row("copy", "Copy on select", "Selecting text copies it, like Windows Terminal's copyOnSelect", copySelCtl)}
    {#snippet rightCtl()}
      <Toggle label="Right-click pastes directly" checked={settings["terminal.rightClickPastes"]} onchange={(v) => setSetting("terminal.rightClickPastes", v)} />
    {/snippet}
    {@render row("paste", "Right-click pastes directly", "Off (usual): right-click opens the menu, Paste and Copy first. On: right-click copies a selection or pastes at once, and Shift+right-click opens the menu", rightCtl)}
    {#snippet multiCtl()}
      <Toggle label="Warn on multi-line paste" checked={settings["terminal.warnMultilinePaste"]} onchange={(v) => setSetting("terminal.warnMultilinePaste", v)} />
    {/snippet}
    {@render row("warning", "Ask before pasting several lines", "Each line may run as a command", multiCtl)}
    {#snippet progTitleCtl()}
      <Toggle label="Name tabs after the program's title" checked={settings["titles.fromProgram"]} onchange={(v) => setSetting("titles.fromProgram", v)} />
    {/snippet}
    {@render row("edit", "Name tabs and panes after the program's title", "Such as Claude Code's task summary, until you rename one yourself (rename to nothing: automatic again)", progTitleCtl)}
    {#snippet sessTitleCtl()}
      <Toggle label="Name sessions after their agent" checked={settings["titles.sessionFromAgent"]} onchange={(v) => setSetting("titles.sessionFromAgent", v)} />
    {/snippet}
    {@render row("agents", "Name sessions after their first agent", "Sessions still called what the server named them (such as quiet-meadow) show their agent's title", sessTitleCtl)}

    <div
      class="preview"
      style="font-family:{terminalFontFamily()};font-size:{settings['terminal.fontSize']}px;line-height:{settings[
        'terminal.lineHeight'
      ]};background:{preview.background};color:{preview.foreground}"
    >
      <div><span style="color:{preview.green}">PS</span> <span style="color:{preview.blue}">C:\Projects</span>&gt; rex ls</div>
      <div><span style="color:{preview.brightBlack}">build</span>  <span style="color:{preview.yellow}">waiting</span>  0x1F ─┼─ 你好，世界 ✓</div>
      <div>
        <span style="color:{preview.red}">error</span> <span style="color:{preview.magenta}">fn</span> main() -&gt; Result&lt;()&gt;<span
          class="cur {settings['terminal.cursorStyle']}"
          class:blink={settings["terminal.cursorBlink"]}
          style="--c:{preview.cursor}">&nbsp;</span
        >
      </div>
    </div>
  </div>

  <h3>Notifications</h3>
  <div class="group">
    {#snippet waitCtl()}
      <Toggle
        label="Program waiting"
        checked={settings["notifications.waiting"]}
        onchange={(v) => setSetting("notifications.waiting", v)}
      />
    {/snippet}
    {@render row("bell", "A program is waiting for input", "", waitCtl)}
    {#snippet failCtl()}
      <Toggle
        label="Program failed"
        checked={settings["notifications.failed"]}
        onchange={(v) => setSetting("notifications.failed", v)}
      />
    {/snippet}
    {@render row("warning", "A program failed or a server dropped", "", failCtl)}
    {#snippet doneCtl()}
      <Toggle label="Agent finished" checked={settings["notifications.done"]} onchange={(v) => setSetting("notifications.done", v)} />
    {/snippet}
    {@render row("check", "An agent finished", "Claude Code, Codex and other agents that report their status: when one goes from working to done", doneCtl)}
    {#snippet stuckCtl()}
      <input class="text num" type="number" min="0" max="240" step="1" value={settings["agents.stuckMinutes"]} aria-label="Minutes" onchange={(e) => setSetting("agents.stuckMinutes", Math.min(240, Math.max(0, Math.round(+e.currentTarget.value || 0))))} />
    {/snippet}
    {#snippet afCtl()}
      <Toggle label="AutoFix my PRs" checked={settings["autofix.auto"]} onchange={(v) => setSetting("autofix.auto", v)} />
    {/snippet}
    {@render row("check", "AutoFix my PRs by itself", "Your own open PRs get AutoFix on when the Claude Code or Codex conversation that created them is open in the session: what is found goes only to that conversation, and not while you are using its pane. Others' PRs never. Each PR can still be turned off", afCtl)}
    {@render row("warning", "An agent may be stuck after (minutes)", "It says it is working but its screen hasn't changed (timers and spinners aside) for this long: marked in the sidebar and told once. 0 turns it off", stuckCtl)}
  </div>

  <h3>Projects</h3>
  <div class="group">
    {#snippet rootsCtl()}
      <input
        class="text"
        value={settings["projects.roots"].join("; ")}
        placeholder="~/code; ~/src; ~/projects; ~/source/repos"
        spellcheck="false"
        aria-label="Project folders"
        onchange={(e) => setSetting("projects.roots", e.currentTarget.value.split(";").map((x) => x.trim()).filter(Boolean))}
      />
    {/snippet}
    {@render row("folder", "Where to look for git repositories", "Separate with ; · two levels deep, on each server · empty: the defaults", rootsCtl)}
    {#snippet openKeyCtl()}
      <input
        class="text key"
        readonly
        value={settings["projects.openKey"] || "Ctrl+Shift+O"}
        aria-label="Open project shortcut"
        data-open-key
        onkeydown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
          if (e.key === "Escape" || e.key === "Backspace") return setSetting("projects.openKey", "Ctrl+Shift+O");
          setSetting("projects.openKey", keyOf(e));
        }}
      />
    {/snippet}
    {@render row("keyboard", "Open project shortcut", "Click and press the keys · Backspace: back to Ctrl+Shift+O", openKeyCtl)}
    {#snippet wtCtl()}
      <Toggle label="New sessions use a worktree" checked={settings["projects.worktree"]} onchange={(v) => setSetting("projects.worktree", v)} />
    {/snippet}
    {@render row("branch", "New sessions use a worktree", "+ on a git project makes .claude/worktrees/<name> on a new branch, so the session can switch branches while the main checkout has changes. Shift+click: the other way", wtCtl)}
    {#snippet agentCtl()}
      <Toggle label="Group tabs agents open" checked={settings["tabs.groupAgent"]} onchange={(v) => setSetting("tabs.groupAgent", v)} />
    {/snippet}
    {#snippet updCtl()}
      <Toggle label="Tell me about Rex server updates" checked={settings["updates.rex"]} onchange={(v) => setSetting("updates.rex", v)} />
    {/snippet}
    {@render row("info", "Tell me about Rex server updates", "Once a day, compares each connected server's Rex with the newest stable release and shows how to update one that is behind (once per new version; nothing is installed for you)", updCtl)}
    {@render row("agents", "Group tabs agents open", "Tabs an agent opened with rex run fold into an Agent tabs row in the sidebar and a chip at the end of the tab strip, each opening in place. A tab's menu can say otherwise for one tab", agentCtl)}
  </div>

  <h3>Shortcuts</h3>
  <div class="group">
    {#snippet keyCtl(name: "keys.inbox" | "keys.searchAll" | "keys.jump" | "keys.nextTab" | "keys.prevTab" | "keys.newTab" | "keys.closeTab" | "keys.duplicateTab" | "keys.renameTab" | "keys.moveTabLeft" | "keys.moveTabRight" | "keys.park", label: string)}
      <input
        class="text key"
        readonly
        value={settings[name] || defaults[name]}
        aria-label={label}
        data-key-setting={name}
        onkeydown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
          if (e.key === "Escape" || e.key === "Backspace") return setSetting(name, defaults[name]);
          setSetting(name, keyOf(e));
        }}
      />
    {/snippet}
    {#snippet inboxKey()}{@render keyCtl("keys.inbox", "Agents: needs you shortcut")}{/snippet}
    {#snippet searchKey()}{@render keyCtl("keys.searchAll", "Search all terminals shortcut")}{/snippet}
    {#snippet jumpKey()}{@render keyCtl("keys.jump", "Jump to shortcut")}{/snippet}
    {@render row("agents", "Agents: needs you", `The agent dashboard's Needs you tab: their output and quick replies · Backspace: back to ${defaults["keys.inbox"]}`, inboxKey)}
    {@render row("search", "Search all terminals", `Every session on every server · Backspace: back to ${defaults["keys.searchAll"]}`, searchKey)}
    {@render row("arrow-right", "Jump to…", `A session, tab or pane by name · Backspace: back to ${defaults["keys.jump"]}`, jumpKey)}
    {#snippet nextKey()}{@render keyCtl("keys.nextTab", "Next tab shortcut")}{/snippet}
    {#snippet prevKey()}{@render keyCtl("keys.prevTab", "Previous tab shortcut")}{/snippet}
    {@render row("arrow-right", "Next tab", `Also Ctrl+PageDown; Ctrl+1…8 a tab by number, Ctrl+9 the last · Backspace: back to ${defaults["keys.nextTab"]}`, nextKey)}
    {@render row("arrow-right", "Previous tab", `Also Ctrl+PageUp · Backspace: back to ${defaults["keys.prevTab"]}`, prevKey)}
    {#each [["keys.newTab", "New tab", "add"], ["keys.closeTab", "Close tab (Ctrl+Shift+T reopens it)", "dismiss"], ["keys.duplicateTab", "Duplicate tab (same folder)", "copy"], ["keys.renameTab", "Rename tab (or double-click it)", "edit"], ["keys.moveTabLeft", "Move tab left", "arrow-left"], ["keys.moveTabRight", "Move tab right", "arrow-right"], ["keys.park", "Park pane in drawer (it keeps running; a one-pane tab goes whole)", "drawer"]] as const as [name, label, icon] (name)}
      {#snippet tabKey()}{@render keyCtl(name, `${label} shortcut`)}{/snippet}
      {@render row(icon, label, `Backspace: back to ${defaults[name]}`, tabKey)}
    {/each}
    {#snippet mruCtl()}
      <Toggle label="Ctrl+Tab opens recent places" checked={settings["tabs.ctrlTab"] === "recent"} onchange={(v) => setSetting("tabs.ctrlTab", v ? "recent" : "order")} />
    {/snippet}
    {@render row("history", "Ctrl+Tab: recent places", "Instead of the next tab: a switcher over the places you were last, in every session", mruCtl)}
    {#snippet hintsCtl()}
      <span class="hint-ctl">
        <input class="text num" type="number" min="200" max="3000" step="100" value={settings["hints.delay"]} aria-label="Delay in milliseconds" disabled={!settings["hints.show"]} onchange={(e) => setSetting("hints.delay", Math.min(3000, Math.max(200, +e.currentTarget.value || 600)))} />
        <Toggle label="Show shortcut hints" checked={settings["hints.show"]} onchange={(v) => setSetting("hints.show", v)} />
      </span>
    {/snippet}
    {#snippet keybarCtl()}<Toggle label="Show the key bar" checked={settings["keybar.show"]} onchange={(v) => setSetting("keybar.show", v)} />{/snippet}
    {@render row("keyboard", "Key bar", "Buttons under the panes that send Enter, Esc, Tab, arrows, 1/2/3 and Ctrl+C to the focused pane, for answering Claude Code or Codex with the mouse", keybarCtl)}
    {@render row("keyboard", "Show shortcuts while a modifier is held", "Hold Ctrl, Alt or Ctrl+Shift for a moment (milliseconds) to see the keys that go with them", hintsCtl)}
  </div>

  <h3 data-section="usage">Claude and Codex usage</h3>
  {#if ui.settingsOpen}<OfficialSetup />{/if}
  <h3>Startup</h3>
  <div class="group">
    {#snippet restoreCtl()}
      <Toggle
        label="Reopen last session"
        checked={settings["startup.restoreSession"]}
        onchange={(v) => setSetting("startup.restoreSession", v)}
      />
    {/snippet}
    {@render row("history", "Reopen the last session", "Window size and position are always remembered", restoreCtl)}
  </div>

  {#snippet footer()}
    <Button variant="subtle" icon="refresh" onclick={resetSettings}>Reset to defaults</Button>
    <span style="flex:1"></span>
    <Button variant="accent" onclick={() => (ui.settingsOpen = false)}>Done</Button>
  {/snippet}
</Dialog>

<style>
  h3 {
    margin: var(--sp-7) 0 var(--sp-4);
    font-size: var(--fs-body);
    font-weight: var(--fw-semibold);
  }
  h3:first-child {
    margin-top: 0;
  }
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
  .desc {
    color: var(--text-2);
    font-size: var(--fs-caption);
    line-height: 16px;
  }
  .control {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  input.text,
  select.text,
  .stepper input {
    height: var(--control-h);
    box-sizing: border-box;
    padding: 0 var(--sp-4);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    border-bottom-color: var(--text-3);
    background: var(--fill-input);
    outline: none;
  }
  input.text,
  select.text {
    width: 200px;
  }
  input.text:focus,
  select.text:focus,
  .stepper input:focus {
    background: var(--fill-input-focus);
    border-bottom: 2px solid var(--accent);
  }
  .stepper {
    display: flex;
    gap: var(--sp-2);
  }
  .stepper input {
    width: 52px;
    text-align: center;
    appearance: textfield;
  }
  .stepper input::-webkit-inner-spin-button {
    -webkit-appearance: none;
  }
  .stepper button {
    width: 30px;
    height: var(--control-h);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-control);
    background: var(--fill-control);
    cursor: default;
  }
  .stepper button:hover {
    background: var(--fill-control-hover);
  }
  .slider {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .slider input {
    width: 160px;
    accent-color: var(--accent);
  }
  .num {
    width: 32px;
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }
  .preview {
    margin-top: var(--sp-3);
    padding: var(--sp-5) var(--sp-6);
    border-radius: var(--r-sm);
    border: 1px solid var(--stroke-card);
    white-space: pre;
    overflow: hidden;
    user-select: text;
  }
  .cur {
    display: inline-block;
    width: 0.6em;
  }
  .cur.block {
    background: var(--c);
  }
  .cur.bar {
    box-shadow: inset 2px 0 0 var(--c);
  }
  .cur.underline {
    box-shadow: inset 0 -2px 0 var(--c);
  }
  .cur.blink {
    animation: blink 1.06s steps(1) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  .hint-ctl {
    display: inline-flex;
    align-items: center;
    gap: 10px;
  }
  .hint-ctl .num {
    width: 72px;
  }
</style>
