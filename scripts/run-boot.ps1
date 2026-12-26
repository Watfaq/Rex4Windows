param(
  [string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe",
  # A WebView2 profile to start with (a copy of a real one: saved settings, AutoFix, restore state); "" for a fresh one.
  [string]$Profile = "",
  [int]$TimeoutSec = 120,
  # End the page's process after 15 s, as a crash would: the window must load it again by itself.
  [switch]$Crash
)
# x-boot: one hidden start of the app as the user's own would start (restore, panel, AutoFix
# from saved state), reported on after 30 s: session rows shown, servers, uncaught errors.
# Against a throwaway server (pipe rex4w-test-boot) with four sessions, a temp server list
# and project registry; the profile is a copy. Never touches the user's servers or sessions.
$ErrorActionPreference = "Stop"
# The app's WebView2 profile is then this folder, in full: Renderer finds this run's processes by it.
if ($Profile) { $Profile = (Resolve-Path $Profile).Path.TrimEnd('\') }
$t = "$env:TEMP\rex4w-test-boot"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs" | Out-Null
Set-Content "$t\init.lua" "-- empty"
$pipe = "rex4w-test-boot"
$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/$pipe","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$env:REX_PIPE = "\\.\pipe\$pipe"
foreach ($l in "rex4w-test-boot-a", "rex4w-test-boot-b") { & "C:\Program Files\Rex Server\rex.exe" --autostart=false -S "npipe:////./pipe/$pipe" new $l 2>&1 | Out-Null }
# Two idle Claude Codes (stand-ins) in sessions that aren't opened: one known by its status only
# (as in WSL or over ssh; quiet, nothing changes), one by its process only (its title keeps changing).
New-Item -ItemType Directory -Force "$t\claude-code" | Out-Null
Set-Content "$t\byStatus.js" 'const E=String.fromCharCode(27);process.stdout.write(E+"]7501;state=done:app=claude-code"+E+String.fromCharCode(92));process.stdout.write(E+"]0;task"+String.fromCharCode(7));setInterval(()=>{},1000);'
Set-Content "$t\claude-code\cli.js" 'let n=0;setInterval(()=>process.stdout.write(String.fromCharCode(27)+"]0;task "+(n++)+String.fromCharCode(7)),300);'
& "C:\Program Files\Rex Server\rex.exe" --autostart=false -S "npipe:////./pipe/$pipe" new rex4w-test-boot-st --shell=none -- node "$t\byStatus.js" 2>&1 | Out-Null
& "C:\Program Files\Rex Server\rex.exe" --autostart=false -S "npipe:////./pipe/$pipe" new rex4w-test-boot-pr --shell=none -- node "$t\claude-code\cli.js" 2>&1 | Out-Null
Start-Sleep 2
$env:REX4W_AUTOTEST = "x-boot"
$env:REX4W_AUTOTEST_PROFILE = $Profile
$env:REX4W_PROJECTS_FILE = "$t\projects.json"
$env:REX4W_SERVERS_FILE = "$t\servers.json"
$env:REX4W_AGENT_PIPE = "\\.\pipe\rex4w-test-agent-$PID"
$env:REX4W_AGENT_UPSTREAM = "\\.\pipe\rex4w-test-agent-none-$PID"
$out = "$t\logs\b.out"; $err = "$t\logs\b.err"
$p = Start-Process -WindowStyle Hidden -PassThru (Resolve-Path $Exe) -RedirectStandardOutput $out -RedirectStandardError $err
Remove-Item Env:REX4W_AUTOTEST, Env:REX_PIPE, Env:REX4W_AUTOTEST_PROFILE, Env:REX4W_PROJECTS_FILE, Env:REX4W_SERVERS_FILE, Env:REX4W_AGENT_PIPE, Env:REX4W_AGENT_UPSTREAM -ErrorAction SilentlyContinue
function Renderer {
  # WebView2 may start its browser process outside the app's process tree (newer runtimes
  # parent it to explorer.exe), so find this run's processes by their profile folder.
  $tag = [regex]::Escape($(if ($Profile) { $Profile } else { "x_boot-$($p.Id)" }))
  $all = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'")
  $browser = @($all | Where-Object { $_.CommandLine -match $tag -and $_.CommandLine -notmatch "--type=" })
  $ids = @($browser | ForEach-Object ProcessId)
  $all | Where-Object { $_.CommandLine -match "--type=renderer" -and ($_.CommandLine -match $tag -or $ids -contains $_.ParentProcessId) }
}
try {
  if ($Crash) {
    Start-Sleep 15
    $old = @(Renderer)[0].ProcessId
    Stop-Process -Id $old -Force
    Start-Sleep 6
    $new = @(Renderer)[0].ProcessId
    "CRASH page process $old ended, now: $(if ($new -and $new -ne $old) { "$new, loaded again" } else { "none" })"
  }
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 700
    if (Select-String -Path $out -Pattern '"name":"x-boot"' -SimpleMatch -Quiet -ErrorAction SilentlyContinue) { break }
  }
} finally {
  Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
  Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 800
}
Get-Content $out | Select-String 'AUTOTEST ' | ForEach-Object { $_.Line }
Get-Content $err -ErrorAction SilentlyContinue | Select-String -Pattern 'panic|error|webview:' | Select-Object -First 5 | ForEach-Object { "stderr: $($_.Line)" }
if (-not $env:KEEP) { Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue }
