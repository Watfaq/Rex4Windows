<div align="center">

<img src="assets/icon/icon-256.png" width="96" alt="Rex4Windows icon">

# Rex4Windows

**A native-feeling Windows client for [Rex](https://www.superlogical.com/rex/docs), the terminal multiplexer by Superlogical.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: Windows 10/11](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D4)
![Built with Tauri + Rust](https://img.shields.io/badge/built%20with-Tauri%202%20%2B%20Rust-24C8DB)
![Svelte 5 + xterm.js](https://img.shields.io/badge/UI-Svelte%205%20%2B%20xterm.js-FF3E00)

<img src="docs/images/main-dark.png" alt="Rex4Windows: sessions on three servers in the sidebar, tabs in the title bar, a tab split into three panes" width="900">

</div>

Rex4Windows is an **unofficial, community-built** Windows client for Rex. It is not affiliated
with or endorsed by Superlogical. It connects to Rex servers on your PC, in WSL, over SSH or over
HTTP, and shows their sessions with tabs in the title bar, split panes and a sidebar, so the
terminals you leave running on a server are one click away from a Windows desktop.

<div align="center">
<img src="docs/images/demo.gif" alt="Switching tabs, splitting a pane, the command palette and the agent dashboard" width="800">
</div>

## Features

- **Claude Code and OpenAI Codex CLI, side by side.** Start either from the + menus, see both work,
  wait or finish on their tabs, message them together, hand PR findings back to the conversation
  that opened the PR, compare their plan limits and estimated cost, and get the same conversation
  back after a restart.
- **Tabs in the title bar, splits, zoom.** Rename tabs and panes by double-clicking, drag panes
  between tabs and sessions, Ctrl+Tab through recent places. Move a tab to another session on the
  same server, programs still running: drag it onto the session in the sidebar or use its menu.
- **Several servers at once.** This PC (named pipe), WSL distros, `ssh://user@host` (key login,
  the same way the `rex` CLI does it) and `http(s)://host:port`, each with its own sessions in
  the sidebar.
- **Projects.** One folder = one session, like Orca: Ctrl+Shift+O opens a recent folder, a git
  repo found under `~/code`, `~/src`, `~/projects` or `~/source/repos` (on This PC, in your
  running WSL distros, or on an SSH server), or any folder. New tabs and splits start in the
  project; a project can keep its own layout and live on several hosts. Sessions already working
  in a project's folder show under it; everything else is under "Other".
- **A worktree per session.** + on a git project, or on the tab strip, asks where (a new worktree or
  the folder as it is) and starts a terminal, Claude Code or Codex there. A worktree is
  `.claude/worktrees/<name>` on a new branch (from origin's default branch, fetched first, or
  HEAD), on This PC, in WSL or over SSH, so a new session can switch branches while the main
  checkout has changes. Ending it offers to remove worktree and branch only when nothing would be
  lost. Repositories with Git LFS work too.
- **WSL without the friction.** WSL repos open as WSL shells in that folder; type `/home/you/x`
  and it opens in your default distro, `/mnt/c/x` is `C:\x` (and `C:\x` is `/mnt/c/x` on a WSL
  server). WSL tabs get your SSH agent, and pasted screenshots arrive as paths WSL can read.
- **Agent dashboard and "Needs you".** Programs that report their status with Rex's OSC 7501
  sequence (coding agents, builds, test runners) show as working, waiting for you, done or failed,
  on every server, and on their tab in the sidebar. Ctrl+Shift+A lists what waits for you, with
  the end of its output, and answers it (Enter, 1/2/3, y, Esc or a line of text) without leaving
  where you are; a Windows notification or an in-app notice tells you when one waits, has finished
  or may be stuck.
- **Tabs agents open** (`rex run` from a pane) fold into an "Agent tabs" row in the sidebar and a
  chip on the tab strip, opening in place, so they don't bury your own.
- **Pull requests.** The side panel lists the PRs of the tab's panes (the branch's PR, and those
  the Claude Code or Codex conversation in it worked on or mentions), with checks, reviews and a large
  view: description, conversation, files as a tree with GitHub-style diffs; review, comment,
  merge, check out. **AutoFix** hands failed checks and new review comments on your own PRs to the
  Claude Code or Codex conversation that created the PR, once it is idle (on by default; a setting).
- **Files and changes.** Preview files (code highlighted, Markdown rendered, images) and edit them
  in place (Ctrl+S); the Changes page shows the git status of each repository the tab works in,
  with a diff per file.
- **Find anything.** Ctrl+Shift+G searches the scrollback of every terminal on every server;
  Ctrl+Shift+J jumps to a session, tab or pane by name.
- **Tab names that mean something.** A tab you haven't named shows the title its program sets,
  such as Claude Code's task summary (also from WSL), or "program — folder".
- **Back after a reboot.** Every session's tabs, splits, folders and Claude Code and Codex
  conversations are noted; when the Rex server restarts (a reboot, an update) the tabs it lost come back by
  themselves, shells in the same folders and the agents with `claude --resume` or `codex resume`, with Undo.
- **Usage at a glance.** CPU and memory per server and per pane, and token use,
  estimated cost (at API list prices) and plan limits with their reset times for Claude Code and
  Codex, read from their own session files on each host (no credentials, no API calls).
- **Your SSH keys everywhere.** Terminals use this PC's SSH agent (1Password, Windows OpenSSH), on
  This PC, inside WSL tabs (a socket in the distro) and, forwarded per session, on SSH servers,
  so `git push` just works. Splitting a WSL pane opens the same distro. The WSL agent socket and
  the forwards come back by themselves after a restart or a dropped connection, also when a hard
  reset left a dead forward behind on the server.
- **Icons that tell you where you are**: the OS of each server, and the program or coding agent
  in each tab and pane.
- **Undo close.** Ctrl+Shift+T brings back a closed pane, tab or session for about a minute.
- **Keys and mouse.** Every shortcut is rebindable (hold Ctrl+Shift to see them); middle-click
  closes a tab (on the tab strip or in the sidebar), right-click gives a menu everywhere, the
  mouse's back/forward buttons walk your focus history, and an optional key bar sends Enter, Esc,
  Tab, arrows, 1/2/3 and Ctrl+C to the pane with a click. The window keeps its size, position
  and panel widths.
- **Broadcast a message** to the Claude Codes and Codexes (or terminals) of this session, a server or every
  server, each once it is idle; **command palette** (Ctrl+Shift+P) with your Rex actions
  and key bindings, **scrollback search** and **export** (text, ANSI or HTML).
- **`rex open` on a server opens here.** Web links open in this PC's browser; images, Markdown and
  text files show in a preview; other files are downloaded and opened with their default app.
- **Your size again after a phone.** When another client has used a session, its terminals go back
  to this window's size once it leaves, or when you click or type here.
- **Files and ports.** Browse a remote pane's folder, upload by dropping files, download with a
  click; see the ports a session listens on and open or forward them.
- **Workspace templates**, **Program Resume** rules, a **server panel** (status, forwards, hosts,
  pairing, logs), and a reminder when a newer Rex is out than a server runs, with the command to
  update it.
- **Clipboard like Windows Terminal**: Ctrl+C copies a selection (else interrupts), Ctrl+V pastes,
  Ctrl+Shift+C/V and Ctrl/Shift+Insert, right-click menu, a confirmation for multi-line pastes. Paste a screenshot or files copied in
  Explorer and their paths go in (as WSL sees them, or uploaded to a remote server), handy for
  coding agents.
- **Looks at home on Windows**: light, dark or follow the system, optional Mica backdrop, the
  Windows accent color, and a font option for Chinese (and other CJK) text.

| Agent dashboard | Command palette |
|---|---|
| <img src="docs/images/dash-dark.png" alt="Agent dashboard" width="440"> | <img src="docs/images/palette-light.png" alt="Command palette" width="440"> |
| **One title bar per tab** | **Pane and session menu** |
| <img src="docs/images/split2-dark.png" alt="Two panes sharing one title bar with a pane map" width="440"> | <img src="docs/images/menu-dark.png" alt="More menu" width="440"> |
| **Settings** | |
| <img src="docs/images/settings-dark.png" alt="Settings" width="440"> | |

Light and dark:

<img src="docs/images/light-dark.png" alt="The same window in the light and dark themes" width="900">

More detail, including the Rex API calls behind each feature: [docs/FEATURES.md](docs/FEATURES.md).

## Requirements

- Windows 10 or 11 (x64) with the [WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/)
  (preinstalled on Windows 11 and current Windows 10).
- A **Rex server**: installed on this PC (the client finds it over its named pipe), or reachable
  over SSH or HTTP. Rex itself comes from Superlogical: <https://www.superlogical.com/rex/docs>.
  Tested with Rex 1.0.1.

## Install

Download the installer (`Rex4Windows_<version>_x64-setup.exe`) or the portable zip from
[GitHub Releases](https://github.com/watfaq/Rex4Windows/releases). The builds are not code-signed
yet, so Windows SmartScreen may ask you to confirm the first start.

## Build from source

You need [Node.js](https://nodejs.org/) 22 or later and [Rust](https://rustup.rs/) (stable, MSVC
toolchain with the Visual Studio C++ build tools).

```powershell
git clone https://github.com/watfaq/Rex4Windows
cd Rex4Windows
npm ci
npx tauri build --no-bundle          # -> src-tauri\target\release\rex4windows.exe
npx tauri build --bundles nsis       # also builds the NSIS installer
npm run tauri dev                    # run with hot reload while developing
```

`scripts\install-release.ps1` copies the release exe to `%LOCALAPPDATA%\Programs\Rex4Windows`
and (re)starts it; sessions live on the Rex server, so restarting the window loses nothing.

## Tests

`cd src-tauri; cargo test --lib` runs the protocol unit tests. The UI tests itself: with
`REX4W_AUTOTEST=<scenario>` the app drives a scripted scenario against a throwaway Rex server,
off-screen and without touching your settings or servers. See [docs/TESTING.md](docs/TESTING.md).
The README images are generated the same way, from made-up data
([scripts/readme-images](scripts/readme-images)).

## Known limitations and roadmap

- SSH servers need key login without a prompt (an agent such as the Windows OpenSSH agent).
- File transfer uses the `rex` CLI (`rex cp`), so it doesn't work with servers inside WSL yet.
- A Rex server inside WSL is supported but has had little testing.
- Mica can't be seen in screenshots, and only applies on Windows 11.
- No code signing or auto-update yet; both are on the roadmap, along with a winget package.
- Built against Rex 1.0.1 (API revision 31); newer servers should work, older ones may not.

Issues and pull requests are welcome.

## Disclaimer

Rex4Windows is an independent project. It is not made, affiliated with, or endorsed by
Superlogical. "Rex" is used only to say which server this client works with; the Rex4Windows
icon is our own and is not Rex's logo. The client talks to Rex servers through their public API;
Rex's documentation is at <https://www.superlogical.com/rex/docs>, and a running server serves
its API reference at `/api/help` and `/llms.txt`.

## License

[MIT](LICENSE) © 2026 watfaq contributors
