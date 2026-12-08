<script lang="ts">
  // The Settings dialog. Open with Ctrl+, or ui.settingsOpen = true (openSettings()).
  // Every control writes straight to the settings store, so changes apply live.
  import { onMount } from "svelte";
  import {
    settings,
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
    {#snippet copySelCtl()}
      <Toggle label="Copy on select" checked={settings["terminal.copyOnSelect"]} onchange={(v) => setSetting("terminal.copyOnSelect", v)} />
    {/snippet}
    {@render row("copy", "Copy on select", "Selecting text copies it, like Windows Terminal's copyOnSelect", copySelCtl)}
    {#snippet rightCtl()}
      <Toggle label="Right-click pastes" checked={settings["terminal.rightClickPaste"]} onchange={(v) => setSetting("terminal.rightClickPaste", v)} />
    {/snippet}
    {@render row("paste", "Right-click pastes", "Right-click copies a selection or pastes, instead of opening the menu", rightCtl)}
    {#snippet multiCtl()}
      <Toggle label="Warn on multi-line paste" checked={settings["terminal.warnMultilinePaste"]} onchange={(v) => setSetting("terminal.warnMultilinePaste", v)} />
    {/snippet}
    {@render row("warning", "Ask before pasting several lines", "Each line may run as a command", multiCtl)}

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
  </div>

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
</style>
