// Which icon a host or a program gets: an OS mark for servers (Windows,
// macOS, Linux distributions, FreeBSD) and a program mark for tabs, panes and
// sessions (shells, editors, runtimes, coding agents). Brand marks come from
// Simple Icons (brands.ts); the rest are our own glyphs (icons.ts, prefix
// os- / prog-). Unknown things get a generic terminal.
import { brands } from "./brands";
import type { IconName } from "./icons";

export type Kind = { brand?: string; glyph?: IconName; title: string };

const DISTROS: Record<string, string> = {
  ubuntu: "ubuntu", debian: "debian", arch: "arch", archarm: "arch", fedora: "fedora", alpine: "alpine", centos: "centos",
  rhel: "redhat", "opensuse-leap": "opensuse", "opensuse-tumbleweed": "opensuse", opensuse: "opensuse", sles: "opensuse",
  nixos: "nixos", linuxmint: "mint", manjaro: "manjaro", kali: "kali", raspbian: "raspberrypi",
};

/** A server's OS: from `server.version` platform (windows_amd64, darwin_arm64, linux_amd64), uname and os-release ID. */
export function osKind(o: { platform?: string; os?: string; distro?: string | null; kind?: string }): Kind {
  const p = (o.platform ?? "").toLowerCase();
  const os = (o.os ?? "").toLowerCase();
  if (p.startsWith("windows") || /windows|mingw|msys|cygwin/.test(os) || (!p && !os && o.kind === "local")) return { glyph: "os-windows", title: "Windows" };
  if (p.startsWith("darwin") || os === "darwin") return { brand: "apple", title: "macOS" };
  if (p.startsWith("freebsd") || os === "freebsd") return { brand: "freebsd", title: "FreeBSD" };
  const d = o.distro ? DISTROS[o.distro] : undefined;
  if (d) return { brand: d, title: brands[d].title };
  if (p.startsWith("linux") || os === "linux" || o.kind === "wsl") return { brand: "linux", title: "Linux" };
  return { glyph: "globe", title: "Server" };
}

const PROGS: [RegExp, Kind][] = [
  [/^claude$|claude-code|@anthropic-ai[\\/]claude/i, { brand: "claude", title: "Claude Code" }],
  [/^codex$|@openai[\\/]codex/i, { glyph: "prog-codex", title: "Codex" }],
  [/^gemini$|@google[\\/]gemini-cli/i, { brand: "gemini", title: "Gemini CLI" }],
  [/^copilot$|@github[\\/]copilot/i, { brand: "copilot", title: "GitHub Copilot" }],
  [/^cursor(-agent)?$/i, { brand: "cursor", title: "Cursor" }],
  [/^(aider|opencode|amp|goose|crush|qwen)$/i, { glyph: "prog-agent", title: "Coding agent" }],
  [/^ollama$/i, { brand: "ollama", title: "Ollama" }],
  [/^(pwsh|powershell)$/i, { glyph: "prog-pwsh", title: "PowerShell" }],
  [/^cmd$/i, { glyph: "prog-cmd", title: "Command Prompt" }],
  [/^bash$|^sh$|^dash$|^ash$/i, { brand: "bash", title: "Bash" }],
  [/^zsh$/i, { brand: "zsh", title: "Zsh" }],
  [/^fish$/i, { glyph: "prog-fish", title: "fish" }],
  [/^nu$|^nushell$/i, { brand: "nushell", title: "Nushell" }],
  [/^(ssh|mosh|et)$/i, { glyph: "prog-ssh", title: "SSH" }],
  [/^n?vim?$/i, { brand: "vim", title: "Vim" }],
  [/^nvim$/i, { brand: "neovim", title: "Neovim" }],
  [/^emacs(client)?$/i, { brand: "emacs", title: "Emacs" }],
  [/^python[\d.]*$|^ipython$|^uv$|^pytest$|^pip3?$/i, { brand: "python", title: "Python" }],
  [/^node$|^npm$|^npx$|^pnpm$|^yarn$/i, { brand: "node", title: "Node.js" }],
  [/^deno$/i, { brand: "deno", title: "Deno" }],
  [/^bun$/i, { brand: "bun", title: "Bun" }],
  [/^docker$|^lazydocker$/i, { brand: "docker", title: "Docker" }],
  [/^git$|^lazygit$|^tig$/i, { brand: "git", title: "Git" }],
  [/^h?top$|^btop$/i, { brand: "htop", title: "htop" }],
  [/^tmux$/i, { brand: "tmux", title: "tmux" }],
  [/^cargo$|^rustc$/i, { brand: "rust", title: "Rust" }],
  [/^go$/i, { brand: "go", title: "Go" }],
];

const TERMINAL: Kind = { glyph: "terminal", title: "Terminal" };

/**
 * A program's kind from its name (progName: script, argv0 or name without
 * path/.exe) and the app that reported a status (OSC 7501), which names
 * agents better than the process does (Claude Code runs as node).
 */
export function progKind(name: string | undefined, app?: string, extra = ""): Kind {
  // Neovim before Vim.
  if (name && /^nvim$/i.test(name)) return { brand: "neovim", title: "Neovim" };
  for (const s of [app ?? "", name ?? "", extra]) {
    if (!s) continue;
    for (const [re, k] of PROGS) if (re.test(s.trim())) return k;
  }
  if (app && /claude/i.test(app)) return { brand: "claude", title: "Claude Code" };
  if (app && /codex/i.test(app)) return { glyph: "prog-codex", title: "Codex" };
  if (app && /gemini/i.test(app)) return { brand: "gemini", title: "Gemini CLI" };
  return TERMINAL;
}

/** Whether a brand color reads on both themes (not near black or white). */
export function brandTint(hex: string): string | null {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => c / 255);
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return l < 0.12 || l > 0.9 ? null : hex;
}
