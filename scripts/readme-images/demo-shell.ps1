# Demo shell for the README screenshots (dot-sourced by the panes the "demo" self-test
# creates). Maps a fake D: drive onto the throwaway demo folder that capture.ps1 makes,
# sets a plain prompt and defines a few harmless commands with made-up output.
param([string]$What = "api-server")

$root = $env:REX4W_DEMO_ROOT
if ($root -and -not (Get-PSDrive D -ErrorAction SilentlyContinue)) {
  New-PSDrive -Name D -PSProvider FileSystem -Root $root -Scope Global | Out-Null
}
$PSStyle.OutputRendering = "Ansi"

function global:prompt {
  $p = $PWD.Path
  # OSC 9;9 tells the terminal (and so the pane title) where the shell is.
  "$([char]27)]9;9;$p$([char]7)PS $p> "
}

# The default listing names the real folder behind D:, so list without the header.
function global:Get-ChildItem {
  $dir = "$([char]27)[1;34m"; $reset = "$([char]27)[0m"
  Microsoft.PowerShell.Management\Get-ChildItem @args |
    Format-Table Mode, @{ n = "LastWriteTime"; e = { $_.LastWriteTime.ToString("yyyy-MM-dd HH:mm") } },
      @{ n = "Length"; e = { if (-not $_.PSIsContainer) { $_.Length } }; a = "right" },
      @{ n = "Name"; e = { if ($_.PSIsContainer) { "$dir$($_.Name)$reset" } else { $_.Name } } }
}

# OSC 7501 program status: msg and title are base64 of UTF-8 text.
function global:Set-DemoStatus([string]$State, [string]$App, [string]$Msg, [string]$Kind) {
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Msg))
  $f = "state=$State" + $(if ($Kind) { ":kind=$Kind" }) + ":app=$App" + $(if ($Msg) { ":msg=$b64" })
  Write-Host -NoNewline "$([char]27)]7501;$f$([char]27)\"
}

function global:build {
  $steps = @(("lint", 412), ("typecheck", 1290), ("compile", 2034), ("bundle", 688), ("test", 3105))
  Write-Host "> api-server@1.4.0 build" -ForegroundColor DarkGray
  foreach ($s in $steps) {
    Write-Host ("  {0,-10}" -f $s[0]) -NoNewline
    Write-Host " ok " -ForegroundColor Green -NoNewline
    Write-Host ("{0,6} ms" -f $s[1]) -ForegroundColor DarkGray
  }
  Write-Host "  48 tests passed" -ForegroundColor Green -NoNewline
  Write-Host ", 0 failed" -ForegroundColor DarkGray
  Write-Host "Build succeeded in 7.5 s" -ForegroundColor Cyan
}

function global:tail-log {
  $lines = @(
    @("INFO ", "Green", "server listening on http://localhost:8080"),
    @("INFO ", "Green", "GET  /health 200 1.2ms"),
    @("INFO ", "Green", "GET  /api/v1/projects 200 14.8ms"),
    @("WARN ", "Yellow", "slow query: projects.list took 212ms"),
    @("INFO ", "Green", "POST /api/v1/projects 201 31.0ms"),
    @("INFO ", "Green", "GET  /api/v1/projects/42 200 6.4ms"),
    @("ERROR", "Red", "POST /api/v1/upload 413 payload too large"),
    @("INFO ", "Green", "GET  /health 200 0.9ms")
  )
  $t = [datetime]"2026-12-07T09:14:02"
  foreach ($l in $lines) {
    Write-Host ($t.ToString("HH:mm:ss.fff") + " ") -ForegroundColor DarkGray -NoNewline
    Write-Host $l[0] -ForegroundColor $l[1] -NoNewline
    Write-Host (" " + $l[2])
    $t = $t.AddMilliseconds(1337)
  }
}

function Show-Agent([string]$Task, [string[]]$Steps) {
  Write-Host "* " -ForegroundColor DarkYellow -NoNewline
  Write-Host $Task
  foreach ($s in $Steps) {
    Write-Host "  - " -ForegroundColor DarkGray -NoNewline
    Write-Host $s
  }
}

switch ($What) {
  "agent-working" {
    Set-Location D:\src\api-server -ErrorAction SilentlyContinue
    Show-Agent "Add rate limiting to the public API" @(
      "Read src/routes/projects.ts",
      "Read src/middleware/auth.ts",
      "Edit src/middleware/rate-limit.ts (+58 -0)",
      "Run npm test -- rate-limit"
    )
    Write-Host ""
    Write-Host "  Working... writing tests for /api/v1/upload" -ForegroundColor DarkYellow
    Set-DemoStatus working claude "Writing tests for /api/v1/upload"
    Start-Sleep 86400
  }
  "agent-blocked" {
    Show-Agent "Migrate the settings page to the new form library" @(
      "Read web/settings/Form.tsx",
      "Edit web/settings/Form.tsx (+120 -96)"
    )
    Write-Host ""
    Write-Host "  Allow running 'npm run e2e'? (y/n)" -ForegroundColor Yellow
    Set-DemoStatus blocked codex "Allow running npm run e2e?" permission
    Start-Sleep 86400
  }
  "agent-done" {
    Write-Host "epoch 12/12  loss 0.0841  val_acc 0.962" -ForegroundColor Green
    Set-DemoStatus done train "Finished 12 epochs, val_acc 0.962"
  }
  "agent-error" {
    Write-Host "FAILED tests/test_automations.py::test_sunset_trigger" -ForegroundColor Red
    Set-DemoStatus error pytest "2 failed, 31 passed"
  }
  "build-watch" { Set-Location D:\src\api-server -ErrorAction SilentlyContinue; build }
  "logs" { Set-Location D:\src\api-server -ErrorAction SilentlyContinue }
  default { Set-Location "D:\src\$What" -ErrorAction SilentlyContinue }
}
