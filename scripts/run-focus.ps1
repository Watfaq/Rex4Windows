param(
  [string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe",
  # How long it types with the background work going.
  [int]$Seconds = 180
)
# One hidden run of the focus self-test (src/lib/autotestFocus.ts) against a throwaway server
# (pipe rex4w-test-focus). Its panes run a stand-in program (node), never a shell, so nothing
# typed reaches a shell or its history. Never touches the user's servers or sessions.
$ErrorActionPreference = "Stop"
$t = "$env:TEMP\rex4w-test-focus"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs" | Out-Null
Set-Content "$t\init.lua" "-- empty"
$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/rex4w-test-focus","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$env:REX_PIPE = '\\.\pipe\rex4w-test-focus'
$env:REX4W_AUTOTEST = "focus-all:$Seconds"
$env:REX4W_PROJECTS_FILE = "$t\projects.json"
$env:REX4W_AGENT_PIPE = "\\.\pipe\rex4w-test-agent-$PID"
$env:REX4W_AGENT_UPSTREAM = "\\.\pipe\rex4w-test-agent-none-$PID"
$out = "$t\logs\focus.out"; $err = "$t\logs\focus.err"
$p = Start-Process -WindowStyle Hidden -PassThru (Resolve-Path $Exe) -RedirectStandardOutput $out -RedirectStandardError $err
Remove-Item Env:REX4W_AUTOTEST, Env:REX_PIPE, Env:REX4W_PROJECTS_FILE, Env:REX4W_AGENT_PIPE, Env:REX4W_AGENT_UPSTREAM -ErrorAction SilentlyContinue
$deadline = (Get-Date).AddSeconds($Seconds + 150)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 700
  if (Select-String -Path $out -Pattern '"name":"focus-all"' -SimpleMatch -Quiet -ErrorAction SilentlyContinue) { break }
}
Start-Sleep -Milliseconds 300
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800
Get-Content $out -Encoding UTF8 | Select-String '"name":"focus-all"' | ForEach-Object { $_.Line }
Get-Content $err -ErrorAction SilentlyContinue | Select-String -Pattern 'panic' | Select-Object -First 5 | ForEach-Object { "stderr: $($_.Line)" }
if (-not $env:KEEP) { Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue }
Get-ChildItem "$env:TEMP\rex4w-autotest-webview" -Directory -Filter "focus*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
