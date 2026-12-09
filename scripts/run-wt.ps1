param(
  [string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe",
  [int]$TimeoutSec = 300,
  # A running WSL distro for the WSL repository (under its /tmp, removed afterwards); "" skips it.
  [string]$Wsl = "Debian"
)
# One hidden run of the worktree self-test (src/lib/autotestWT.ts) against a throwaway server
# (pipe rex4w-test-wt), a temp project registry and real git repositories made here: wt-local
# on This PC and wt-wsl in the distro's /tmp, each cloned from a bare origin with a commit on
# main and an uncommitted change in the main checkout. Git identity is given per command; no
# git config, shell history or real session is touched. Everything is removed afterwards.
$ErrorActionPreference = "Stop"
$t = "$env:TEMP\rex4w-test-wt"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs", "$t\roots" | Out-Null
Set-Content "$t\init.lua" "-- empty"
$id = @("-c", "user.name=rex4w test", "-c", "user.email=test@example.invalid", "-c", "init.defaultBranch=main", "-c", "core.autocrlf=false")
function G { $ErrorActionPreference = "Continue"; & git @id @args 2>&1 | Out-Null; if ($LASTEXITCODE) { throw "git $args failed" } }
G init -q --bare "$t\origin.git"
G clone -q "$t\origin.git" "$t\seed"
Set-Content "$t\seed\README.md" "# wt"
G -C "$t\seed" add -A
G -C "$t\seed" commit -q -m first
G -C "$t\seed" push -q origin main
G clone -q "$t\origin.git" "$t\roots\wt-local"
Add-Content "$t\roots\wt-local\README.md" "uncommitted"

$wslTmp = "/tmp/rex4w-test-wt-$PID"
if ($Wsl -and ((wsl.exe -l --running -q) -replace "`0", "" | Where-Object { $_.Trim() -eq $Wsl })) {
  $sh = "set -e; g() { git -c user.name=t -c user.email=test@example.invalid -c init.defaultBranch=main `"`$@`"; }; mkdir -p $wslTmp/code; cd $wslTmp; g init -q --bare origin.git; g clone -q origin.git seed 2>/dev/null; echo '# wt' > seed/README.md; g -C seed add -A; g -C seed commit -q -m first; g -C seed push -q origin main 2>/dev/null; g clone -q origin.git code/wt-wsl; echo uncommitted >> code/wt-wsl/README.md"
  wsl.exe -d $Wsl --cd / -e bash -c $sh
  if ($LASTEXITCODE) { "WSL repository setup failed"; $Wsl = "" }
} else { $Wsl = "" }

$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/rex4w-test-wt","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$env:REX_PIPE = '\\.\pipe\rex4w-test-wt'
$env:REX4W_AUTOTEST = "wt-all"
$env:REX4W_PROJECTS_FILE = "$t\projects.json"
$env:REX4W_PROJECT_ROOTS = "$t\roots"
$env:REX4W_PROJECT_WSL = $Wsl
$env:REX4W_PROJECT_WSL_ROOTS = if ($Wsl) { "$wslTmp/code" } else { "" }
$env:REX4W_AGENT_PIPE = "\\.\pipe\rex4w-test-agent-$PID"
$env:REX4W_AGENT_UPSTREAM = "\\.\pipe\rex4w-test-agent-none-$PID"
$out = "$t\logs\wt.out"; $err = "$t\logs\wt.err"
$p = Start-Process -WindowStyle Hidden -PassThru (Resolve-Path $Exe) -RedirectStandardOutput $out -RedirectStandardError $err
Remove-Item Env:REX4W_AUTOTEST, Env:REX_PIPE, Env:REX4W_PROJECTS_FILE, Env:REX4W_PROJECT_ROOTS, Env:REX4W_PROJECT_WSL, Env:REX4W_PROJECT_WSL_ROOTS, Env:REX4W_AGENT_PIPE, Env:REX4W_AGENT_UPSTREAM -ErrorAction SilentlyContinue
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 700
  if (Select-String -Path $out -Pattern '"name":"wt-all"' -SimpleMatch -Quiet -ErrorAction SilentlyContinue) { break }
}
Start-Sleep -Milliseconds 300
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800
Get-Content $out -Encoding UTF8 | Select-String 'AUTOTEST ' | ForEach-Object { $_.Line }
Get-Content $err -ErrorAction SilentlyContinue | Select-String -Pattern 'panic' | Select-Object -First 5 | ForEach-Object { "stderr: $($_.Line)" }
if (-not $env:KEEP) {
  Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
  if ($Wsl) { wsl.exe -d $Wsl --cd / -e rm -rf $wslTmp }
}
Get-ChildItem "$env:TEMP\rex4w-autotest-webview" -Directory -Filter "wt_*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
