param(
  [string]$Scenario = "gd-all",
  [string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe",
  [int]$TimeoutSec = 240,
  # A running WSL distro with git to make the second repository in (under its /tmp, removed afterwards); "" skips it.
  [string]$Wsl = "Debian"
)
# One hidden run of the git-changes self-test (src/lib/autotestD.ts) against a throwaway
# server (pipe rex4w-test-d), a temp project registry and real git repositories made
# here as the scan roots. Never touches the user's servers, sessions, settings,
# projects or git config (identity and line endings are given per command).
# Afterwards it checks the app's git left each index untouched (no lock, same mtime).
$ErrorActionPreference = "Stop"
$t = "$env:TEMP\rex4w-test-d"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs", "$t\roots" | Out-Null
Set-Content "$t\init.lua" "-- empty"

# The same changes in each repository (a POSIX script: git for Windows' sh runs it too).
$setup = @'
set -e
g() { git -c user.name=t -c user.email=t@t -c core.autocrlf=false -c init.defaultBranch=main "$@"; }
g init -q .
printf 'const a = 1;\nconst b = 2;\nconst c = 3;\n' > a.ts
printf 'bye\n' > gone.txt
printf '# old\n\ntext\n' > old.md
printf 'A\000B\001C' > bin.dat
mkdir -p sub && printf "print('one')\n" > sub/inner.py
g add -A && g commit -qm one
printf 'const a = 1;\nconst b = 3;\nconst c = 3;\n' > a.ts
rm gone.txt
printf 'new\nfile\n' > new.txt
printf 'fn main() {}\n' > staged.rs && g add staged.rs
g mv old.md renamed.md
printf 'A\000B\002C' > bin.dat
printf "print('one')\nprint('two')\n" > sub/inner.py
mkdir -p newdir && printf 'x\n' > newdir/x.txt
'@ -replace "`r", ""
$repo = "$t\roots\d-repo"
New-Item -ItemType Directory -Force $repo | Out-Null
[IO.File]::WriteAllText("$t\setup.sh", $setup)
$gitSh = Join-Path (Split-Path (Split-Path (Get-Command git).Source)) "bin\sh.exe"
Push-Location $repo; & $gitSh "$t\setup.sh"; Pop-Location

# Files to preview and edit (fe-all): <roots>\fe, and <wsl>/code/fe.
function New-FeFiles($dir) {
  New-Item -ItemType Directory -Force $dir | Out-Null
  $u8 = New-Object Text.UTF8Encoding $false
  [IO.File]::WriteAllText("$dir\text.ts", "const a = 1; // one`nexport {};`n", $u8)
  [IO.File]::WriteAllBytes("$dir\crlf.txt", [byte[]](0xEF,0xBB,0xBF) + $u8.GetBytes("one`r`ntwo`r`n"))
  [IO.File]::WriteAllText("$dir\mixed.txt", "a`r`nb`nc`r`n", $u8)
  [IO.File]::WriteAllText("$dir\readme.md", "# Title`n`nSome **bold** and a [link](https://example.com/).`n`n<script>window.__mdx=1</script><img src=x onerror=`"window.__mdx=2`">`n`n``````ts`nconst x = 1;`n```````n", $u8)
  [IO.File]::WriteAllBytes("$dir\pic.png", [Convert]::FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="))
  [IO.File]::WriteAllText("$dir\pic.svg", "<svg xmlns='http://www.w3.org/2000/svg' width='20' height='10'><rect width='20' height='10' fill='red'/></svg>", $u8)
  [IO.File]::WriteAllBytes("$dir\bin.dat", [byte[]](1,0,2,0,3))
  [IO.File]::WriteAllBytes("$dir\latin1.txt", [byte[]](0x63,0x61,0x66,0xE9,0x0A))
  [IO.File]::WriteAllText("$dir\big.txt", ("x" * 3MB), $u8)
}
New-FeFiles "$t\roots\fe"

$wslTmp = "/tmp/rex4w-test-d-$PID"
$wslUnc = "\\wsl.localhost\$Wsl" + ($wslTmp -replace '/', '\')
if ($Wsl -and ((wsl.exe -l --running -q) -replace "`0", "" | Where-Object { $_.Trim() -eq $Wsl })) {
  wsl.exe -d $Wsl --cd / -e mkdir -p "$wslTmp/code/d-wsl"
  [IO.File]::WriteAllText("$wslUnc\setup.sh", $setup)
  wsl.exe -d $Wsl --cd "$wslTmp/code/d-wsl" -e sh "$wslTmp/setup.sh"
  New-FeFiles "$wslUnc\code\fe"
  wsl.exe -d $Wsl --cd / -e chmod 640 "$wslTmp/code/fe/text.ts"
} else { $Wsl = "" }
$idx = @{ local = (Get-Item "$repo\.git\index").LastWriteTimeUtc }
if ($Wsl) { $idx.wsl = (Get-Item "$wslUnc\code\d-wsl\.git\index").LastWriteTimeUtc }

$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/rex4w-test-d","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$before = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.Path)" }
$env:REX_PIPE = '\\.\pipe\rex4w-test-d'
$env:REX4W_AUTOTEST = $Scenario
$env:REX4W_PROJECTS_FILE = "$t\projects.json"
$env:REX4W_PROJECT_ROOTS = "$t\roots"
$env:REX4W_PROJECT_WSL = $Wsl
$env:REX4W_PROJECT_WSL_ROOTS = if ($Wsl) { "$wslTmp/code" } else { "" }
$env:REX4W_AGENT_PIPE = "\\.\pipe\rex4w-test-agent-d-$PID"
$env:REX4W_AGENT_UPSTREAM = "\\.\pipe\rex4w-test-agent-none-$PID"
$out = "$t\logs\d.out"; $err = "$t\logs\d.err"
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
"index untouched (local): " + ((-not (Test-Path "$repo\.git\index.lock")) -and (Get-Item "$repo\.git\index").LastWriteTimeUtc -eq $idx.local)
if ($Wsl) { "index untouched (wsl): " + ((-not (Test-Path "$wslUnc\code\d-wsl\.git\index.lock")) -and (Get-Item "$wslUnc\code\d-wsl\.git\index").LastWriteTimeUtc -eq $idx.wsl) }
if ($Wsl -and $Scenario -eq "fe-all") { "WSL file mode after save (want 640): " + (wsl.exe -d $Wsl --cd / -e stat -c %a "$wslTmp/code/fe/text.ts") }
if (-not $env:KEEP) {
  Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
  if ($Wsl) { wsl.exe -d $Wsl --cd / -e rm -rf -- $wslTmp }
}
Get-ChildItem "$env:TEMP\rex4w-autotest-webview" -Directory -Filter "gd_*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
