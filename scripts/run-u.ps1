param(
  [string]$Scenario = "u-all",
  [string]$Exe = "C:\Projects\Rex4Windows\src-tauri\target\debug\rex4windows.exe",
  [string]$Shot = "",
  [int]$TimeoutSec = 240
)
# One hidden run of a usage self-test (src/lib/usage/autotest-u.ts) against a throwaway
# server (pipe rex4w-test-u) and a fake Claude Code transcripts folder under %TEMP%.
# Never touches the user's servers, sessions or ~/.claude. With -Shot <png> (for
# u-shot:<theme>:<card|dash>) the off-screen window is captured with PrintWindow.
$ErrorActionPreference = "Stop"
$t = "$env:TEMP\rex4w-test-u"
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$t\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs", "$t\claude\projects\C--proj-a", "$t\claude\projects\C--proj-b", "$t\claude2\projects\-home-dev-api", "$t\proj", "$t\bin", "$t\codex\sessions\2026\12\07" | Out-Null
Set-Content "$t\init.lua" "-- empty"
# A harmless program named claude.exe, so a pane runs "Claude Code".
Copy-Item "$env:SystemRoot\System32\timeout.exe" "$t\bin\claude.exe"
Copy-Item "$env:SystemRoot\System32\timeout.exe" "$t\bin\codex.exe"

$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/rex4w-test-u","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$before = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.Path)" }
$env:REX_PIPE = '\\.\pipe\rex4w-test-u'
$env:REX4W_AUTOTEST = $Scenario
$env:REX4W_CLAUDE_HOME = "$t\claude"
# Codex's session files (usage/codex.rs): written by the test, never the user's ~/.codex.
$env:REX4W_CODEX_HOME = "$t\codex"
# Screenshots: the test shell reads its own transcripts, like a second machine.
if ($Shot) { $env:REX4W_TEST_SHELL_CLAUDE_HOME = "$t\claude2" }
$sh = "C:\Program Files\Git\bin\sh.exe"
if (Test-Path $sh) { $env:REX4W_TEST_SHELL = $sh }
$out = "$t\logs\u.out"; $err = "$t\logs\u.err"
$p = Start-Process -WindowStyle Hidden -PassThru $Exe -RedirectStandardOutput $out -RedirectStandardError $err
Remove-Item Env:REX4W_AUTOTEST, Env:REX_PIPE, Env:REX4W_CLAUDE_HOME, Env:REX4W_CODEX_HOME -ErrorAction SilentlyContinue
Remove-Item Env:REX4W_TEST_SHELL, Env:REX4W_TEST_SHELL_CLAUDE_HOME -ErrorAction SilentlyContinue
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 700
  if (Select-String -Path $out -Pattern '"name":"u-' -SimpleMatch -Quiet -ErrorAction SilentlyContinue) { break }
}
if ($Shot) { try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class Snap {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
}
"@
  Start-Sleep -Milliseconds 800
  $h = (Get-Process -Id $p.Id).MainWindowHandle
  if ($h -ne 0) {
    [void][Snap]::SetThreadDpiAwarenessContext([IntPtr]-4)
    $r = New-Object Snap+RECT
    [void][Snap]::GetWindowRect($h, [ref]$r)
    $bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $dc = $g.GetHdc(); [void][Snap]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc); $g.Dispose()
    $bmp.Save($Shot, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
    "saved $Shot"
  } else { "no window handle" }
} catch { "capture failed: $_" } }
Start-Sleep -Milliseconds 300
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$t\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
$after = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.Path)" }
"new visible windows: " + (@(Compare-Object $before $after | Where-Object SideIndicator -eq '=>' | ForEach-Object InputObject | Where-Object { $_ -notmatch "^$($p.Id) " }) -join ', ')
Get-Content $out | Select-String '"name":"u-' | ForEach-Object { $_.Line }
Get-Content $err -ErrorAction SilentlyContinue | Select-String -Pattern 'panic|error' | Select-Object -First 5 | ForEach-Object { "stderr: $($_.Line)" }
Start-Sleep -Milliseconds 500
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
Get-ChildItem "$env:TEMP\rex4w-autotest-webview" -Directory -Filter "u_*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
