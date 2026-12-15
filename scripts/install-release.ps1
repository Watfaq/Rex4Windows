# Installs the freshly built release exe and restarts Rex4Windows.
# Sessions live on the Rex servers, so restarting the window loses nothing.
# The previous exe is kept as rex4windows.exe.prev for rollback.
$ErrorActionPreference = "Stop"
$src = Join-Path $PSScriptRoot "..\src-tauri\target\release\rex4windows.exe"
$dir = "$env:LOCALAPPDATA\Programs\Rex4Windows"
$dst = "$dir\rex4windows.exe"
if (-not (Test-Path $src)) { throw "Build first: npx tauri build --no-bundle" }
New-Item -ItemType Directory -Force $dir | Out-Null
Get-Process rex4windows -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $dst } | Stop-Process -Force
Start-Sleep 1
if (Test-Path $dst) { Copy-Item $dst "$dst.prev" -Force }
Copy-Item $src $dst -Force
# Through Explorer, so it gets Windows' own environment: started from Git Bash it would inherit that
# PATH, find Git's ssh.exe first, and no ssh server would connect.
explorer.exe $dst
"Installed and started $dst"
