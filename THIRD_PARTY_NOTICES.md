# Third-party notices

Rex4Windows is MIT-licensed (see [LICENSE](LICENSE)). It bundles or derives from the following.

## Simple Icons

The OS and program marks in `src/lib/ui/brands.ts` (Apple, Linux, Ubuntu, Debian, Arch Linux,
Fedora, FreeBSD and other distributions; Claude, OpenAI (for Codex), Google Gemini, GitHub Copilot, Cursor, Ollama;
GNU Bash, Zsh, Nushell, Vim, Neovim, GNU Emacs, Python, Node.js, Deno, Bun, Docker, Git, htop,
tmux, Rust, Go) are SVG paths from [Simple Icons](https://simpleicons.org), released under
[CC0 1.0 Universal](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md).
`scripts/gen-brand-icons.mjs` regenerates the file from the `simple-icons` package; the OpenAI mark,
no longer in it, is the one simple-icons 9.21.0 had.

The marks are trademarks of their respective owners. They are shown only to identify the
operating system of a server or the program running in a terminal; their use does not imply
endorsement by, or affiliation with, the trademark holders.

The Windows, PowerShell, Command Prompt, SSH, fish, Codex and generic agent glyphs in
`src/lib/ui/icons.ts` are our own simple drawings, not the vendors' logos.

## Libraries

npm and Cargo dependencies (Tauri, Svelte, xterm.js, CodeMirror and Lezer (MIT), marked (MIT),
DOMPurify (Apache-2.0 or MPL-2.0) and others) are used under their own licenses, listed in
`package-lock.json` and `src-tauri/Cargo.lock`; their license texts ship with each package.
