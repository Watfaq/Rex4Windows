param([string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe", [int]$TimeoutSec = 120)
# Read-only probe of the PRs tab against the user's own Rex server on This PC
# (src/lib/autotestPR.ts autotestPRProbe): opens no session, so no pane attaches
# or resizes; types nothing. Hidden, off-screen, its own WebView2 profile and
# server list; settings are read, never saved. Prints what each tab would show.
$t = "$env:TEMP\rex4w-probe"
New-Item -ItemType Directory -Force $t | Out-Null
# The saved servers, from a copy: the probe never writes the real list.
Copy-Item "$env:APPDATA\com.watfaq.rex4windows\servers.json" "$t\servers.json" -ErrorAction SilentlyContinue
$env:REX4W_SERVERS_FILE = "$t\servers.json"
$env:REX4W_AUTOTEST = "pr-probe"
$env:REX4W_AGENT_PIPE = "\.\pipe\rex4w-test-agent-$PID"
$env:REX4W_AGENT_UPSTREAM = "\.\pipe\rex4w-test-agent-none-$PID"
$out = "$t\probe.out"; $err = "$t\probe.err"
$p = Start-Process -WindowStyle Hidden -PassThru (Resolve-Path $Exe) -RedirectStandardOutput $out -RedirectStandardError $err
Remove-Item Env:REX4W_AUTOTEST, Env:REX4W_SERVERS_FILE, Env:REX4W_AGENT_PIPE, Env:REX4W_AGENT_UPSTREAM -ErrorAction SilentlyContinue
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 700
  if (Select-String -Path $out -Pattern '"name":"pr-probe"' -SimpleMatch -Quiet -ErrorAction SilentlyContinue) { break }
}
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Get-Content $out -Encoding UTF8 | Select-String 'AUTOTEST ' | ForEach-Object { $_.Line }
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
