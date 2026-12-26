param(
  [string]$Scenario = "g-drawer",
  [string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe",
  [int]$TimeoutSec = 300,
  # A running WSL distro to test WSL projects in (fake repositories under its /tmp, removed afterwards); "" skips them.
  [string]$Wsl = "Debian"
)
# run-g.ps1: run-p.ps1 with the pipe the g-* self-tests (src/lib/g/autotestG.ts) require.
# One hidden run of a self-test against a throwaway
# server (pipe rex4w-test-g), a temp project registry (REX4W_PROJECTS_FILE) and a temp
# folder tree of fake git repositories as the scan roots (REX4W_PROJECT_ROOTS). The
# app's SSH agent relay runs on a test pipe of its own that leads nowhere. Never
# touches the user's servers, sessions, settings or projects. With -Wsl (default Debian, if
# running) a fake repository under that distro's /tmp tests WSL projects; it is removed afterwards.
$ErrorActionPreference = "Stop"
$t = "$env:TEMP\rex4w-test-g"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs" | Out-Null
Set-Content "$t\init.lua" "-- empty"
# Scratch files the g-files test reads.
New-Item -ItemType Directory -Force "$t\scratch\remote\sub", "$t\scratch\pc" | Out-Null
Set-Content "$t\scratch\remote\a.txt" "a"; Set-Content "$t\scratch\remote\sub\inner.txt" "inner"; Set-Content "$t\scratch\pc\up.txt" "up"
# Fake repositories: a .git folder, or a .git file as worktrees have.
$code = "$t\roots\code"; $src = "$t\roots\src"
foreach ($d in "p-alpha\.git", "p-alpha\src", "group\p-gamma\.git", "group\p-gamma\sub", "plain\x", "deep\a\b\.git", "p-beta", "p-zeta\.git", "p-zeta\sub") {
  New-Item -ItemType Directory -Force "$code\$d" | Out-Null
}
Set-Content "$code\p-beta\.git" "gitdir: elsewhere"
New-Item -ItemType Directory -Force "$src\p-delta\.git" | Out-Null
# WSL: a fake repository in the distro's /tmp (only if it is running: a test never starts one).
$wslTmp = "/tmp/rex4w-test-g-$PID"
$wslUnc = "\\wsl.localhost\$Wsl" + ($wslTmp -replace '/', '\')
if ($Wsl -and ((wsl.exe -l --running -q) -replace "`0", "" | Where-Object { $_.Trim() -eq $Wsl })) {
  New-Item -ItemType Directory -Force "$wslUnc\code\w-alpha\.git", "$wslUnc\code\w-plain" | Out-Null
} else { $Wsl = "" }

$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/rex4w-test-g","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$before = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.Path)" }
$env:REX_PIPE = '\\.\pipe\rex4w-test-g'
$env:REX4W_AUTOTEST = $Scenario
$env:REX4W_PROJECTS_FILE = "$t\projects.json"
$env:REX4W_PROJECT_ROOTS = "$code;$src"
$env:REX4W_PROJECT_WSL = $Wsl
$env:REX4W_PROJECT_WSL_ROOTS = if ($Wsl) { "$wslTmp/code" } else { "" }
$env:REX4W_AGENT_PIPE = "\\.\pipe\rex4w-test-agent-$PID"
$env:REX4W_AGENT_UPSTREAM = "\\.\pipe\rex4w-test-agent-none-$PID"
$out = "$t\logs\p.out"; $err = "$t\logs\p.err"
$p = Start-Process -WindowStyle Hidden -PassThru (Resolve-Path $Exe) -RedirectStandardOutput $out -RedirectStandardError $err
Remove-Item Env:REX4W_AUTOTEST, Env:REX_PIPE, Env:REX4W_PROJECTS_FILE, Env:REX4W_PROJECT_ROOTS, Env:REX4W_PROJECT_WSL, Env:REX4W_PROJECT_WSL_ROOTS, Env:REX4W_AGENT_PIPE, Env:REX4W_AGENT_UPSTREAM -ErrorAction SilentlyContinue
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 700
  if (Select-String -Path $out -Pattern "`"name`":`"$Scenario`"" -SimpleMatch -Quiet -ErrorAction SilentlyContinue) { break }
}
Start-Sleep -Milliseconds 300
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800
$after = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.Path)" }
"new visible windows: " + (@(Compare-Object @($before) @($after) | Where-Object SideIndicator -eq '=>' | ForEach-Object InputObject | Where-Object { $_ -notmatch "^$($p.Id) " }) -join ', ')
Get-Content $out | Select-String 'AUTOTEST ' | ForEach-Object { $_.Line }
Get-Content $err -ErrorAction SilentlyContinue | Select-String -Pattern 'panic|error' | Select-Object -First 5 | ForEach-Object { "stderr: $($_.Line)" }
if (-not $env:KEEP) {
  Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
  if ($Wsl) { Remove-Item -Recurse -Force $wslUnc -ErrorAction SilentlyContinue }
}
Get-ChildItem "$env:TEMP\rex4w-autotest-webview" -Directory -Filter "p_*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
