param(
  [string]$Scenario = "e-kinds",
  [string]$Exe = "C:\Projects\Rex4Windows\src-tauri\target\debug\rex4windows.exe",
  [int]$TimeoutSec = 240
)
# One hidden run of an e-* self-test (src/lib/autotestE.ts) against a throwaway
# server (pipe rex4w-test-e). The app's SSH agent relay runs on a test pipe of its
# own that leads nowhere, and WSL panes get a test socket (~/.rex4w/test-<pid>.sock,
# removed when the app exits). Never touches the user's servers or sessions.
$ErrorActionPreference = "Stop"
$t = "$env:TEMP\rex4w-test-e"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs" | Out-Null
Set-Content "$t\init.lua" "-- empty"
$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/rex4w-test-e","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$before = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.Path)" }
$env:REX_PIPE = '\\.\pipe\rex4w-test-e'
$env:REX4W_AUTOTEST = $Scenario
$env:REX4W_AGENT_PIPE = "\\.\pipe\rex4w-test-agent-$PID"
$env:REX4W_AGENT_UPSTREAM = "\\.\pipe\rex4w-test-agent-none-$PID"
# The WSL agent socket's watch: a distros file of the test's own, looked at every 3 s.
$env:REX4W_AGENT_DISTROS_FILE = "$env:TEMP\rex4w-test-agent-distros-$PID.txt"
$env:REX4W_AGENT_WATCH_SECS = "3"
$env:REX4W_PASTE_DIR = "$t\rex4w-paste"
# e-copy writes the real clipboard: keep what was on it and put it back.
$clipSaved = if ($Scenario -eq "e-copy") { Get-Clipboard -Raw } else { $null }
$out = "$t\logs\e.out"; $err = "$t\logs\e.err"
$p = Start-Process -WindowStyle Hidden -PassThru $Exe -RedirectStandardOutput $out -RedirectStandardError $err
# The other client some scenarios need (built by `cargo build --examples`).
$helper = switch ($Scenario) { "e-size" { "phone_client", "rex4w-test-e-size" } "e-clients" { "second_client", "rex4w-test-e-clients" } }
$h = if ($helper) { Start-Process -WindowStyle Hidden -PassThru (Join-Path (Split-Path $Exe) "examples\$($helper[0]).exe") -ArgumentList $helper[1] -RedirectStandardOutput "$t\logs\helper.out" -RedirectStandardError "$t\logs\helper.err" }
Remove-Item Env:REX4W_AUTOTEST, Env:REX_PIPE, Env:REX4W_AGENT_PIPE, Env:REX4W_AGENT_UPSTREAM, Env:REX4W_AGENT_WATCH_SECS, Env:REX4W_PASTE_DIR -ErrorAction SilentlyContinue
Remove-Item "$env:TEMP\rex4w-test-agent-distros-$PID.txt" -ErrorAction SilentlyContinue
Remove-Item Env:REX4W_AGENT_DISTROS_FILE -ErrorAction SilentlyContinue
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 700
  if (Select-String -Path $out -Pattern '"name":"' -SimpleMatch -Quiet -ErrorAction SilentlyContinue) { break }
}
Start-Sleep -Milliseconds 300
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
if ($h) { Stop-Process -Id $h.Id -Force -ErrorAction SilentlyContinue }
Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800
if ($Scenario -eq "e-copy") { if ($null -ne $clipSaved) { Set-Clipboard -Value $clipSaved } else { Set-Clipboard -Value $null } }
$after = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.Path)" }
"new visible windows: " + (@(Compare-Object $before $after | Where-Object SideIndicator -eq '=>' | ForEach-Object InputObject | Where-Object { $_ -notmatch "^$($p.Id) " }) -join ', ')
Get-Content $out | Select-String 'AUTOTEST ' | ForEach-Object { $_.Line }
Get-Content $err -ErrorAction SilentlyContinue | Select-String -Pattern 'panic|error' | Select-Object -First 5 | ForEach-Object { "stderr: $($_.Line)" }
# A killed app can't remove its WSL test socket.
wsl.exe -e sh -c 'rm -f ~/.rex4w/test-*.sock' 2>$null
if (-not $env:KEEP) { Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue }
Get-ChildItem "$env:TEMP\rex4w-autotest-webview" -Directory -Filter "e_*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

