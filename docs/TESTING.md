# Self-tests

Rex4Windows has no unit tests for the UI; instead the app drives itself. With `REX4W_AUTOTEST=<name>` set, it runs a scripted scenario on start, prints `AUTOTEST {...}` lines on stdout and leaves the window off-screen, out of the taskbar and unable to take focus. Self-tests also use their own WebView2 profile and never read or write your saved servers, settings or templates (`REX4W_SERVERS_FILE` / `REX4W_TEMPLATES_FILE` / `REX4W_PROJECTS_FILE` / `REX4W_DOWNLOAD_DIR` override where they go).

Always point a self-test at a **throwaway server** (`REX_PIPE`), never at the one you work in.

## Rust

```powershell
cd src-tauri; cargo test --lib          # APC filter, snapshot skipper, addresses, WSL output
cargo run --example probe               # headless: create a session, stream, type, destroy
cargo run --example keys                # client.key + paste
```

## UI scenarios

`$env:REX4W_AUTOTEST='<name>'; npm run tauri dev` (or the built exe) creates a `rex4windows-autotest` session, drives it through xterm's textarea, prints `AUTOTEST {...}`, then exits the scenario. Names:

- `all` / `layout`: typed keys, splits, a second tab
- `reconnect`: drop the connections and resume
- `fresh`: drop and forget the client (re-attach path)
- `wsl`: a WSL shell tab
- `remote:<address>`: adds the address as a server, makes a session, types, destroys it, removes the server (tested with `ssh://user@host` against a Linux box running rex 1.0.1)
- `remote`: same against a throwaway local server, which does not touch the real one:

```powershell
rex server run --listen npipe:////./pipe/rex4w-test --extra-listen http://127.0.0.1:7399 --allow-anonymous --state-dir $env:TEMP\rex4w\state --restore=false --config $env:TEMP\rex4w\init.lua
```

- `a-status`, `a-undo`, `a-mru`, `a-rename`, `a-move`, `a-all`: status, undo close, recent places, rename and move (see [FEATURES.md](FEATURES.md)), in `rex4w-test-a-*` sessions. Run them against a throwaway server (`$env:REX_PIPE='\\.\pipe\rex4w-test-a'`, started like the `remote` one below but with that `--listen`), because `focus_history.reverse` walks every focus change you made on a server. Toasts are printed, not shown, and there is no tray icon.
- Feature self-tests (`palette`, `search`, `export`, `resume`, or `features` for all four) run against `local`, so point it at a throwaway server whose config defines the test actions (`hello_world` returning "hi", `zoom_it` queueing `pane.zoom`, bindings `ctrl+alt+h` → `hello_world` and `ctrl+shift+d` → `pane.split {direction="right"}`, rule `myprog`). Resume-rule editing only runs when the config path contains `rex4w`. Exports go to `%TEMP%\rex4w-test-c-export.*`, never through a dialog. Launch the built exe hidden (it is a GUI-subsystem app, also in debug builds):

```powershell
Start-Process -WindowStyle Hidden rex -ArgumentList 'server','run','--listen','npipe:////./pipe/rex4w-test-c','--state-dir',"$env:TEMP\rex4w-c\state",'--restore=false','--config',"$env:TEMP\rex4w-c\init.lua"
$env:REX_PIPE='\\.\pipe\rex4w-test-c'; $env:REX4W_AUTOTEST='features'
Start-Process -WindowStyle Hidden src-tauri\target\debug\rex4windows.exe -RedirectStandardOutput out.log -RedirectStandardError err.log
```

- `panel:<scratch dir>`: the server panel (status, config reload, hosts put/edit/remove, pairing open/close, forwards open/share/list/close, file copies PC ↔ server ↔ server, drops on a pane and on a server, stop). Only against a throwaway server that `REX_PIPE` makes "This PC" (it refuses otherwise); `<scratch dir>\pc` must hold `src.txt` and `src2.txt`; `REX4W_START_ARGS='["version"]'` keeps the Start button from touching the real server:

```powershell
rex server run --listen npipe:////./pipe/rex4w-test-b --extra-listen http://127.0.0.1:7398 --allow-anonymous --state-dir $env:TEMP\rex4w-b\state --restore=false --config $env:TEMP\rex4w-b\init.lua
$env:REX_PIPE='\\.\pipe\rex4w-test-b'; $env:REX4W_START_ARGS='["version"]'; $env:REX4W_AUTOTEST="panel:$env:TEMP\rex4w-b\scratch"
Start-Process -WindowStyle Hidden src-tauri\target\debug\rex4windows.exe -RedirectStandardOutput out.txt
```

- `e-titles`, `e-theme`, `e-dash`, `e-clients`, `e-all`: smart titles, theme sync, the agent dashboard and other clients, in `rex4w-test-e-*` sessions against a throwaway server (`REX_PIPE`). `e-clients` needs a second client: start `src-tauri\target\debug\examples\second_client.exe rex4w-test-e-clients` (hidden, same `REX_PIPE`); it waits for the session, takes its blocks and sizes them 100×30.
- `g-templates`, `g-files`, `g-ports`, `g-drawer`, `g-all`: templates, files, ports and drawer in `rex4w-test-g-*` sessions, only against a throwaway server that `REX_PIPE` makes This PC (`\\.\pipe\rex4w-test-g`; they refuse otherwise). `%TEMP%\rex4w-test-g\scratch` must hold `remote\a.txt`, `remote\sub\inner.txt` and `pc\up.txt`; `g-ports` runs `python -m http.server 18573`. In any self-test templates go to `%TEMP%\rex4w-test-g\templates.json` and downloads to `%TEMP%\rex4w-test-g\downloads` (`REX4W_TEMPLATES_FILE` / `REX4W_DOWNLOAD_DIR` override), and URLs are printed (`AUTOTEST {"open_url":...}`), never opened.
- `h-all`: tab switching and undo close in one `rex4w-test-h` session (4 tabs of 2 panes), against a throwaway server (`\\.\pipe\rex4w-test-h`). Reports `switchMs` (click until the tab's panes show their content; should stay well under 50 ms), `typeMs` (key until echo), undo of a tab, a pane and of nothing (an info note, not an error), and that no effect loops.
- `f-prompt`, `f-broadcast`, `f-focus`, `f-multi`, `f-all`: prompts, broadcast input, back/forward and cross-host actions (`autotestF.ts`), in `rex4w-test-f-*` sessions. The throwaway server's config is `notes/autotest-f-init.lua`; `f-multi` also needs a second one on `http://127.0.0.1:7397` with the same file but `f_whoami` returning `"srv2"`, which the test adds as server `rex4w-test-f2` and removes again:

```powershell
rex server run --listen npipe:////./pipe/rex4w-test-f --extra-listen http://127.0.0.1:7396 --allow-anonymous --state-dir $env:TEMP\rex4w-f\state --restore=false --config notes\autotest-f-init.lua
rex server run --listen npipe:////./pipe/rex4w-test-f2 --extra-listen http://127.0.0.1:7397 --allow-anonymous --state-dir $env:TEMP\rex4w-f\state2 --restore=false --config $env:TEMP\rex4w-f\init2.lua
$env:REX_PIPE='\\.\pipe\rex4w-test-f'; $env:REX4W_AUTOTEST='f-all'
Start-Process -WindowStyle Hidden src-tauri\target\debug\rex4windows.exe -RedirectStandardOutput out.txt -RedirectStandardError err.txt
```

- `p-all`: projects (`autotestP.ts`): the repo scan, Ctrl+Shift+O (Ctrl+O left to the terminal, a rebound key) and the dialog, opening a folder (session named after it, shell in the root), opening again, a session found by its label, new tabs and splits in the project, the Projects sidebar (OS icon, status dot, "Other", several hosts), the saved layout re-applied, remove/rename, the registry file round trip, sessions put into a project by the folder they work in, typed paths, and (with `-Wsl <distro>`, default Debian when it is running) a WSL project on This PC: a fake repository under that distro's `/tmp` found by the scan, opened from its Linux path as a `wsl.exe --cd` shell, and a WSL session made by hand joining it by the folder its prompt reports (nothing is typed into the WSL shell). `scripts\run-p.ps1` does it all: a throwaway server on `\\.\pipe\rex4w-test-p`, a temp registry (`REX4W_PROJECTS_FILE`) and a temp tree of fake repositories as the roots (`REX4W_PROJECT_ROOTS`, `;`-separated), hidden window, everything removed afterwards.
- `ui:<theme>:<what>[:solid]`: puts the UI in a state worth a screenshot (`empty`, `session`, `settings`, `toast`, `cjk`, `menu`). The `demo*` variants build the fake sessions used for the README images; `scripts/readme-images/capture.ps1` runs them end to end (three throwaway servers, hidden window, PrintWindow captures) and `make-gif.mjs` turns recorded frames into `docs/images/demo.gif`.
