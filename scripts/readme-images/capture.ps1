# Regenerates the README images in docs/images from fake demo data.
#
#   powershell -File scripts\readme-images\capture.ps1 -Exe src-tauri\target\debug\rex4windows.exe
#
# Everything runs hidden and isolated: three throwaway Rex servers ("This PC", "devbox",
# "rpi") with their own pipes, loopback ports and temp state; the app in self-test
# mode (own WebView2 profile, own saved-servers file, window off-screen); a temp folder of
# made-up projects shown as drive D: in the demo shells. Nothing of yours is read or shown.
# Frames for the animation land in <temp>\frames; make-gif.mjs turns them into a GIF.
param(
  [string]$Exe = "src-tauri\target\debug\rex4windows.exe",
  [string]$OutDir = "docs\images",
  [string[]]$Shots = @("dark:demo", "light:demo", "dark:demo-dash", "light:demo-palette", "dark:demo-menu", "dark:demo-settings"),
  [switch]$Gif,
  [int]$Width = 1400,
  [int]$Height = 900,
  [string]$Rex = "C:\Program Files\Rex Server\rex.exe"
)
$ErrorActionPreference = "Stop"
$Exe = (Resolve-Path $Exe).Path
New-Item -ItemType Directory -Force $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path
$t = Join-Path $env:TEMP "rex4w-readme"
Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $t | Out-Null

$refs = if ($PSVersionTable.PSEdition -eq "Core") { @("System.Drawing.Common", "System.Drawing.Primitives", "System.Private.Windows.GdiPlus", "System.Private.Windows.Core") } else { @("System.Drawing") }
Add-Type -ReferencedAssemblies $refs @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class Shot {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int size);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  // The app's main window (class "Tauri Window"), not tao's helper windows.
  public static IntPtr Main(int pid) {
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
  // The visible frame (without the invisible resize borders) inside the window rect.
  static Rectangle Frame(IntPtr h, out RECT w) {
    GetWindowRect(h, out w);
    RECT f;
    if (DwmGetWindowAttribute(h, 9, out f, Marshal.SizeOf(typeof(RECT))) != 0) f = w;
    return new Rectangle(f.L - w.L, f.T - w.T, f.R - f.L, f.B - f.T);
  }
  public static void Size(IntPtr h, int w, int ht) {
    RECT r; var f = Frame(h, out r);
    int extraW = (r.R - r.L) - f.Width, extraH = (r.B - r.T) - f.Height;
    SetWindowPos(h, IntPtr.Zero, 0, 0, w + extraW, ht + extraH, 0x0002 | 0x0004 | 0x0010);
  }
  public static void Save(IntPtr h, string path) {
    RECT r; var f = Frame(h, out r);
    using (var bmp = new Bitmap(r.R - r.L, r.B - r.T, PixelFormat.Format32bppArgb))
    using (var g = Graphics.FromImage(bmp)) {
      IntPtr dc = g.GetHdc();
      PrintWindow(h, dc, 2);
      g.ReleaseHdc(dc);
      f.Intersect(new Rectangle(0, 0, bmp.Width, bmp.Height));
      using (var crop = bmp.Clone(f, PixelFormat.Format24bppRgb)) crop.Save(path, ImageFormat.Png);
    }
  }
}
"@
[Shot]::Aware()

# Made-up projects, shown as D:\src\... in the demo shells.
$src = Join-Path $t "drive\src"
$api = Join-Path $src "api-server"
foreach ($d in "src\routes", "src\middleware", "tests", "docs", "scripts") { New-Item -ItemType Directory -Force (Join-Path $api $d) | Out-Null }
Set-Content (Join-Path $api "package.json") '{ "name": "api-server", "version": "1.4.0", "private": true }'
Set-Content (Join-Path $api "README.md") "# api-server`n`nA small example API."
Set-Content (Join-Path $api "tsconfig.json") '{ "compilerOptions": { "strict": true } }'
Set-Content (Join-Path $api "Dockerfile") "FROM node:22-alpine"
Set-Content (Join-Path $api ".env.example") "PORT=8080"
Set-Content (Join-Path $api "src\server.ts") "export {};"
New-Item -ItemType Directory -Force (Join-Path $src "docs\content\guides") | Out-Null
Set-Content (Join-Path $src "docs\astro.config.mjs") "export default {};"
Set-Content (Join-Path $src "docs\package.json") '{ "name": "docs" }'
$env:GIT_AUTHOR_NAME = "Demo"; $env:GIT_AUTHOR_EMAIL = "demo@example.com"
$env:GIT_COMMITTER_NAME = "Demo"; $env:GIT_COMMITTER_EMAIL = "demo@example.com"
$i = 0
git -C $api -c init.defaultBranch=main init -q
foreach ($m in "Initial project layout", "Add /health endpoint", "Projects CRUD with validation", "Paginate project listing", "Add request logging middleware", "Rate limit the public API") {
  $i++
  $env:GIT_AUTHOR_DATE = $env:GIT_COMMITTER_DATE = "2026-12-0$i`T10:00:00"
  Add-Content (Join-Path $api "CHANGELOG.md") "- $m"
  git -C $api add -A; git -C $api -c commit.gpgsign=false commit -q -m $m
}
git -C $api tag v1.4.0
Remove-Item Env:GIT_AUTHOR_*, Env:GIT_COMMITTER_*

$demoShell = (Resolve-Path (Join-Path $PSScriptRoot "demo-shell.ps1")).Path
$serversFile = Join-Path $t "servers.json"
'[{"label":"devbox","address":"http://127.0.0.1:7381"},{"label":"rpi","address":"http://127.0.0.1:7382"}]' | Set-Content $serversFile

# One empty config for every server; its path shows in the command palette.
$initLua = Join-Path $t "rex\init.lua"
New-Item -ItemType Directory -Force (Split-Path $initLua) | Out-Null
Set-Content $initLua "-- empty"

function Start-Servers([string]$run) {
  $env:REX4W_DEMO_SHELL = $demoShell
  $env:REX4W_DEMO_ROOT = Join-Path $t "drive"
  $env:GIT_PAGER = "cat"
  $list = @()
  foreach ($s in @(@("pc", "rex4w-demo-pc", 0), @("devbox", "rex4w-demo-devbox", 7381), @("pi", "rex4w-demo-pi", 7382))) {
    $d = Join-Path $t "$run\$($s[0])"
    New-Item -ItemType Directory -Force "$d\state" | Out-Null
    Set-Content "$d\init.lua" "-- empty"
    $a = @("server", "run", "--listen", "npipe:////./pipe/$($s[1])", "--state-dir", "$d\state", "--restore=false", "--config", $initLua)
    if ($s[2]) { $a += @("--extra-listen", "http://127.0.0.1:$($s[2])", "--allow-anonymous") }
    $list += Start-Process -WindowStyle Hidden -PassThru $Rex -ArgumentList $a -RedirectStandardError "$d\server.err" -RedirectStandardOutput "$d\server.out"
  }
  Remove-Item Env:REX4W_DEMO_SHELL, Env:REX4W_DEMO_ROOT, Env:GIT_PAGER
  Start-Sleep 2
  $list
}

function Invoke-Shot([string]$spec, [string]$png, [string]$frames) {
  $theme, $what = $spec.Split(":")
  $run = ($spec -replace '[^a-z-]', '_')
  $srv = Start-Servers $run
  $out = Join-Path $t "$run.out"
  $env:REX_PIPE = '\\.\pipe\rex4w-demo-pc'
  $env:REX4W_AUTOTEST = "ui:${theme}:${what}:solid"
  $env:REX4W_SERVERS_FILE = $serversFile
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--force-device-scale-factor=1"
  $p = Start-Process -WindowStyle Hidden -PassThru $Exe -RedirectStandardOutput $out -RedirectStandardError "$out.err"
  Remove-Item Env:REX_PIPE, Env:REX4W_AUTOTEST, Env:REX4W_SERVERS_FILE, Env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
  try {
    $h = [IntPtr]::Zero
    for ($k = 0; $k -lt 100 -and $h -eq [IntPtr]::Zero; $k++) { Start-Sleep -Milliseconds 200; $h = [Shot]::Main($p.Id) }
    if ($h -eq [IntPtr]::Zero) { throw "no window for $spec" }
    # Let the webview come up before resizing it.
    Start-Sleep 3
    [Shot]::Size($h, $Width, $Height)
    if ($frames) { New-Item -ItemType Directory -Force $frames | Out-Null }
    $deadline = (Get-Date).AddSeconds(120)
    while ((Get-Date) -lt $deadline) {
      if ($frames) {
        [Shot]::Save($h, (Join-Path $frames ("{0}.png" -f [DateTimeOffset]::Now.ToUnixTimeMilliseconds())))
        Start-Sleep -Milliseconds 60
      } else { Start-Sleep -Milliseconds 500 }
      if (Select-String -Path $out -Pattern '"name":"ui:' -SimpleMatch -Quiet -ErrorAction SilentlyContinue) { break }
    }
    Start-Sleep -Milliseconds 400
    if ($png) { [Shot]::Save($h, $png) }
    Get-Content $out | Select-String '"name":"ui:' -SimpleMatch | ForEach-Object { "$spec  $($_.Line)" }
  } finally {
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    $srv | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
    Start-Sleep 1
  }
}

foreach ($s in $Shots) {
  $theme, $what = $s.Split(":")
  $name = $what -replace "^demo-?", ""; if (-not $name) { $name = "main" }
  Invoke-Shot $s (Join-Path $OutDir "$name-$theme.png") $null
}
if ($Gif) { Invoke-Shot "dark:demo-gif" $null (Join-Path $t "frames") }
"temp: $t (delete it when done; frames are in $t\frames)"
