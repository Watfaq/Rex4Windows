param(
  [string]$Scenario = "o-open",
  [string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe",
  [int]$TimeoutSec = 180
)
# One hidden run of the rex open self-test (src/lib/autotestO.ts) against a throwaway
# server (pipe rex4w-test-o). Files to open are in %TEMP%\rex4w-test-o\scratch;
# downloads go to %TEMP%\rex4w-test-o\downloads (REX4W_DOWNLOAD_DIR). Opening a
# downloaded file or a link is printed, never done. Never touches the user's
# servers, sessions or settings.
$ErrorActionPreference = "Stop"
$t = "$env:TEMP\rex4w-test-o"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs", "$t\scratch", "$t\downloads" | Out-Null
Set-Content "$t\init.lua" "-- empty"
# A 1x1 PNG, a Markdown file and a binary file.
[IO.File]::WriteAllBytes("$t\scratch\shot.png", [Convert]::FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="))
Set-Content "$t\scratch\notes.md" "# Notes`n`nHello from **rex open**."
[IO.File]::WriteAllBytes("$t\scratch\data.bin", [byte[]](0, 1, 2, 3, 0, 255))

$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/rex4w-test-o","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$before = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.Path)" }
$env:REX_PIPE = '\\.\pipe\rex4w-test-o'
$env:REX4W_AUTOTEST = $Scenario
$env:REX4W_DOWNLOAD_DIR = "$t\downloads"
$env:REX4W_AGENT_PIPE = "\\.\pipe\rex4w-test-agent-$PID"
$env:REX4W_AGENT_UPSTREAM = "\\.\pipe\rex4w-test-agent-none-$PID"
$out = "$t\logs\o.out"; $err = "$t\logs\o.err"
$p = Start-Process -WindowStyle Hidden -PassThru (Resolve-Path $Exe) -RedirectStandardOutput $out -RedirectStandardError $err
Remove-Item Env:REX4W_AUTOTEST, Env:REX_PIPE, Env:REX4W_DOWNLOAD_DIR, Env:REX4W_AGENT_PIPE, Env:REX4W_AGENT_UPSTREAM -ErrorAction SilentlyContinue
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
Get-ChildItem -Recurse "$t\downloads" -File -ErrorAction SilentlyContinue | ForEach-Object { "downloaded: $($_.FullName)" }
Get-Content $out | Select-String 'AUTOTEST ' | ForEach-Object { $_.Line }
Get-Content $err -ErrorAction SilentlyContinue | Select-String -Pattern 'panic|error' | Select-Object -First 5 | ForEach-Object { "stderr: $($_.Line)" }
if (-not $env:KEEP) { Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue }
Get-ChildItem "$env:TEMP\rex4w-autotest-webview" -Directory -Filter "o_*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
