param(
  [string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe",
  [string]$OutDir = "$PSScriptRoot\..\notes\screenshots\pr",
  # Only steps whose name contains this (dark, light, list, overview, conversation, files).
  [string]$Only = "",
  [int]$TimeoutSec = 300
)
# Screenshots of the PR list and the large PR view (src/lib/autotestPR.ts autotestPRShot):
# a throwaway server, a WSL pane in a real repository folder of yours (read only: gh pr view, the
# transcripts), the app hidden and off-screen with its own WebView2 profile. Each step the
# app announces is captured with PrintWindow into $OutDir\pr-<step>.png.
$ErrorActionPreference = "Stop"
$t = "$env:TEMP\rex4w-test-prshot"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$t\state", "$t\logs", $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path
Set-Content "$t\init.lua" "-- empty"
$refs = if ($PSVersionTable.PSEdition -eq "Core") { @("System.Drawing.Common", "System.Drawing.Primitives", "System.Private.Windows.GdiPlus", "System.Private.Windows.Core") } else { @("System.Drawing") }
Add-Type -ReferencedAssemblies $refs @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class PrShot {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int size);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  public static IntPtr Find(int pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      var c = new System.Text.StringBuilder(64); GetClassName(h, c, 64);
      if (p == (uint)pid && c.ToString() == "Tauri Window") { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static void Aware() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {} }
  public static void Save(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r);
    RECT f; if (DwmGetWindowAttribute(h, 9, out f, Marshal.SizeOf(typeof(RECT))) != 0) f = r;
    var frame = new Rectangle(f.L - r.L, f.T - r.T, f.R - f.L, f.B - f.T);
    using (var bmp = new Bitmap(r.R - r.L, r.B - r.T, PixelFormat.Format32bppArgb))
    using (var g = Graphics.FromImage(bmp)) {
      IntPtr dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc);
      frame.Intersect(new Rectangle(0, 0, bmp.Width, bmp.Height));
      using (var crop = bmp.Clone(frame, PixelFormat.Format24bppRgb)) crop.Save(path, ImageFormat.Png);
    }
  }
}
"@
[PrShot]::Aware()

$srv = Start-Process -WindowStyle Hidden -PassThru "C:\Program Files\Rex Server\rex.exe" -ArgumentList @("server","run","--listen","npipe:////./pipe/rex4w-test-prshot","--state-dir","$t\state","--restore=false","--config","$t\init.lua") -RedirectStandardError "$t\server.err" -RedirectStandardOutput "$t\server.out"
Start-Sleep 2
$env:REX_PIPE = '\\.\pipe\rex4w-test-prshot'
$env:REX4W_AUTOTEST = if ($Only) { "pr-shot:$Only" } else { "pr-shot" }
$env:REX4W_AGENT_PIPE = "\\.\pipe\rex4w-test-agent-$PID"
$env:REX4W_AGENT_UPSTREAM = "\\.\pipe\rex4w-test-agent-none-$PID"
$out = "$t\logs\o.out"; $err = "$t\logs\o.err"
$p = Start-Process -WindowStyle Hidden -PassThru (Resolve-Path $Exe) -RedirectStandardOutput $out -RedirectStandardError $err
Remove-Item Env:REX4W_AUTOTEST, Env:REX_PIPE, Env:REX4W_AGENT_PIPE, Env:REX4W_AGENT_UPSTREAM -ErrorAction SilentlyContinue
$seen = @{}
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 200
  $lines = Get-Content $out -Encoding UTF8 -ErrorAction SilentlyContinue | Select-String 'AUTOTEST ' | ForEach-Object { $_.Line }
  foreach ($l in $lines) {
    if ($l -match '"name":"pr-shot-step","shot":"([^"]+)"' -and -not $seen[$Matches[1]]) {
      $s = $Matches[1]; $seen[$s] = $true
      Start-Sleep -Milliseconds 300
      $h = [PrShot]::Find($p.Id)
      $f = Join-Path $OutDir "pr-$s.png"
      if ($h -ne [IntPtr]::Zero) { [PrShot]::Save($h, $f); "saved $f" } else { "no window for $s" }
    }
  }
  if ($lines | Where-Object { $_ -match '"name":"pr-shot"' }) { break }
}
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
Get-Content $out -Encoding UTF8 | Select-String '"name":"pr-shot"' | ForEach-Object { $_.Line }
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
Get-ChildItem "$env:TEMP\rex4w-autotest-webview" -Directory -Filter "pr-shot*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
