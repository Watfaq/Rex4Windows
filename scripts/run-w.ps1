# Window state and panel widths (src/lib/autotestW.ts): ws-1 resizes the hidden test
# window and never closes it (run-p ends it), ws-2 starts again and checks the size
# came back. The state goes to a temp file, never the user's window-state.json.
param([string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe")
$d = "$env:TEMP\rex4w-test-w"
Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $d | Out-Null
$env:REX4W_WINDOW_STATE_FILE = "$d\window-state.json"
try {
  & "$PSScriptRoot\run-p.ps1" -Scenario ws-1 -Exe $Exe -Wsl "" -TimeoutSec 120
  "saved: " + (Get-Content "$d\window-state.json" -ErrorAction SilentlyContinue)
  & "$PSScriptRoot\run-p.ps1" -Scenario ws-2 -Exe $Exe -Wsl "" -TimeoutSec 120
} finally {
  Remove-Item Env:REX4W_WINDOW_STATE_FILE -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
}
