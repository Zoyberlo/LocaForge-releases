# LocaForge portable launcher + first-run installer.
# Sits in the app folder. Prefers BUNDLED runtimes (runtime\node, runtime\python) so the app runs
# on a fresh Windows PC with nothing installed. Falls back to a system Node — installed with winget when there is none —
# and to a system Python only when it already has UnityPy: Python itself the app installs on demand (tools\python).
# Compiled to LocaForge.exe by scripts/build.ps1 (PS2EXE); also runnable directly.
# -Quiet: started hidden by LocaForge.vbs. A step the user has to see (a first-run install, a rebuild of the native
#         window, an error) reopens this launcher in a normal console window; the everyday path stays invisible.
# Every launch appends what it did to logs\launcher.log — with the native build's full output when it builds, so a
# failed rebuild (which falls back to the browser window) can be told apart afterwards.
param([switch]$Quiet)

$ErrorActionPreference = "Stop"

function Get-Root {
  $here = $PSScriptRoot
  if (-not $here) { try { $here = Split-Path -Parent ([System.Diagnostics.Process]::GetCurrentProcess().MainModule.FileName) } catch {} }
  if (-not $here) { $here = (Get-Location).Path }
  if (Test-Path (Join-Path $here "serve.mjs")) { return $here }                       # launcher sits beside the app (dist)
  $parent = Split-Path -Parent $here
  if ($parent -and (Test-Path (Join-Path $parent "serve.mjs"))) { return $parent }    # launcher in scripts\ (dev repo)
  return $here
}
function Have($cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}
function Winget-Install($id, $name) {
  Show-Visible "installing $name"
  if (Have winget) {
    Write-Host "  installing $name (winget)..." -ForegroundColor Yellow
    winget install -e --id $id --accept-source-agreements --accept-package-agreements --silent
    Refresh-Path
  } else {
    Write-Host "  winget not found - please install $name manually." -ForegroundColor Red
  }
}

$root = Get-Root
Set-Location $root
$logFile = Join-Path $root "logs\launcher.log"
function Write-Log($msg) {
  try {
    $dir = Split-Path $logFile
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    if ((Test-Path $logFile) -and (Get-Item $logFile).Length -gt 1MB) { Move-Item -Force $logFile (Join-Path $dir "launcher.old.log") }
    Add-Content -Path $logFile -Value ((Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " " + $msg) -Encoding UTF8
  } catch { }
}
# Hidden launch (-Quiet): reopen this launcher in a visible console for a step the user has to see, and step aside.
function Show-Visible($why) {
  if (-not $Quiet -or -not $PSCommandPath) { return }
  Write-Log "  -> reopening in a visible window ($why)"
  Start-Process powershell -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"")
  exit 0
}
Write-Log ("launch" + $(if ($Quiet) { " (hidden, LocaForge.vbs)" } else { "" }) + " - $root")
Write-Host "LocaForge - checking prerequisites..." -ForegroundColor Cyan

# 1) Node.js (required to run the app) — bundled runtime first.
$nodeExe = $null
$bundledNode = Join-Path $root "runtime\node\node.exe"
if (Test-Path $bundledNode) {
  $nodeExe = $bundledNode
  Write-Host "  using bundled Node.js" -ForegroundColor DarkGray
} elseif (Have node) {
  $nodeExe = "node"
} else {
  Winget-Install "OpenJS.NodeJS.LTS" "Node.js"
  if (Have node) { $nodeExe = "node" }
}
if (-not $nodeExe) {
  Show-Visible "Node.js is missing"
  Write-Log "  Node.js is missing"
  Write-Host "Node.js is required. Install it from https://nodejs.org and run LocaForge again." -ForegroundColor Red
  Start-Process "https://nodejs.org/en/download"
  Read-Host "Press Enter to exit"; exit 1
}

# 2) Python — only Unity games need it, and the app installs its own on demand (src/server/python.mjs → tools\python,
#    one click when the first Unity game asks). Here: an older package's bundled runtime, or a system Python that already
#    has UnityPy. Nothing is installed into the system any more (it used to: winget + pip --user).
$pyExe = $null
$bundledPy = Join-Path $root "runtime\python\python.exe"
if (Test-Path $bundledPy) {
  $pyExe = $bundledPy
  Write-Host "  using bundled Python (UnityPy preinstalled)" -ForegroundColor DarkGray
} else {
  foreach ($c in @("python", "py", "python3")) {
    if (-not (Have $c)) { continue }
    $exe = (Get-Command $c).Source
    # A Python without UnityPy — or Windows' Microsoft Store stub "python", which only prints "Python was not found" —
    # writes to stderr: under "Stop", Windows PowerShell 5.1 turns redirected stderr into a terminating error and the
    # launcher died right here, before launching anything. So the probe runs under "Continue"; only its exit code counts.
    $eap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    $global:LASTEXITCODE = 1
    try { & $exe -c "import UnityPy" 2>$null | Out-Null } catch { $global:LASTEXITCODE = 1 }
    finally { $ErrorActionPreference = $eap }
    if ($LASTEXITCODE -eq 0) { $pyExe = $exe; break }
  }
  if (-not $pyExe) { Write-Host "  no Python with UnityPy - the app offers to install one when a Unity game needs it" -ForegroundColor DarkGray }
}
# Tell serve.mjs which Python to use (full path → works with the bundled runtime).
if ($pyExe) { $env:LOCAFORGE_PYTHON = $pyExe }

# 3) Launch.
if (-not (Test-Path (Join-Path $root "serve.mjs"))) {
  Show-Visible "serve.mjs not found"
  Write-Log "  serve.mjs not found"
  Write-Host "serve.mjs not found next to the launcher. Keep LocaForge.exe inside the app folder." -ForegroundColor Red
  Read-Host "Press Enter to exit"; exit 1
}

# 3a) Prefer the NATIVE Tauri window (no Edge). The small Rust exe is built once and reused: it runs THIS
#     repo's live serve.mjs, so JS/Node/Svelte changes never need a rebuild. Only a change to the shell itself
#     (gui\src-tauri: *.rs, Cargo.toml/.lock, tauri.conf.json, capabilities, icons) does — so rebuild it
#     automatically when any of those is newer than the exe. (A packaged dist has no src-tauri: nothing to check.)
$tauriExe = Join-Path $root "gui\src-tauri\target\release\locaforge-gui.exe"
$crate    = Join-Path $root "gui\src-tauri"
$cargo    = Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe"
$useBrowser = $false
if (Test-Path (Join-Path $crate "Cargo.toml")) {
  $why = $null
  if (-not (Test-Path $tauriExe)) { $why = "first run" }
  else {
    $exeTime = (Get-Item $tauriExe).LastWriteTimeUtc
    $newest = Get-ChildItem $crate -Recurse -File -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -notmatch '\\(target|gen)\\' -and $_.Extension -in '.rs', '.toml', '.lock', '.json', '.ico', '.png', '.icns' } |
      Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if ($newest -and $newest.LastWriteTimeUtc -gt $exeTime) { $why = "$($newest.Name) changed" }
  }
  if ($why) {
    if (Get-Process locaforge-gui -ErrorAction SilentlyContinue) {
      # The running exe can't be overwritten; the new window just attaches to the running server.
      Write-Log "  native window needs a rebuild ($why) but is open - rebuilt on the next start"
      Write-Host "  native window is open - it will be rebuilt on the next start ($why)." -ForegroundColor Yellow
    } elseif (Test-Path $cargo) {
      Show-Visible "rebuilding the native window ($why)"
      Write-Log "  building the native window ($why)"
      Write-Host "  building the native window ($why; cargo --release, ~1-2 min)..." -ForegroundColor Yellow
      # cargo writes its progress to stderr: with "Stop", Windows PowerShell would turn that into an error once
      # redirected — so "Continue" for this call. Every line goes to the console AND to logs\launcher.log.
      $eap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
      Push-Location $crate
      & $cargo build --release 2>&1 | ForEach-Object {
        $line = if ($_ -is [System.Management.Automation.ErrorRecord]) { "$($_.TargetObject)" } else { "$_" }   # stderr lines arrive as error records
        Write-Host $line; Write-Log "    cargo: $line"
      }
      $code = $LASTEXITCODE
      Pop-Location
      $ErrorActionPreference = $eap
      $built = ($code -eq 0)
      if ($built) {
        Write-Log "  native build ok"
        # cargo may decide nothing needed relinking (e.g. a touched file) — mark the exe fresh so we don't loop.
        if (Test-Path $tauriExe) { (Get-Item $tauriExe).LastWriteTimeUtc = [DateTime]::UtcNow }
      } else {
        Write-Log "  native build FAILED (exit $code) - falling back to the browser window"
        Write-Host "  native build failed (exit $code) - opening the browser window instead." -ForegroundColor Red
        Write-Host "  The build output is in logs\launcher.log." -ForegroundColor Red
        Start-Sleep -Seconds 5
        $useBrowser = $true
      }
    } elseif (Test-Path $tauriExe) {
      # An outdated shell can be incompatible with the current server (e.g. a changed port handshake).
      Write-Log "  native window out of date ($why), no Rust - falling back to the browser window"
      Write-Host "  native window is out of date ($why) and Rust isn't installed - opening the browser window." -ForegroundColor Yellow
      $useBrowser = $true
    }
  }
}
if ((Test-Path $tauriExe) -and -not $useBrowser) {
  Write-Host "Starting LocaForge (native window)..." -ForegroundColor Green
  # Close any stray LocaForge Edge app-windows (orphans from an earlier browser-fallback / direct run):
  # they reconnect to the local server and would shadow the native window as a "browser" launch. Only our
  # own app-mode windows (identified by this app's .browser-data dir) are touched — never your normal Edge.
  try {
    $bd = Join-Path $root ".browser-data"
    Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine.Contains($bd) } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  } catch { }
  $env:LOCAFORGE_APP_DIR = $root            # native exe runs against this repo's serve.mjs
  $env:LOCAFORGE_NODE = $nodeExe
  Write-Log "  native window"
  Start-Process $tauriExe -WorkingDirectory $root
  Start-Sleep -Milliseconds 700
  return
}

# 3b) Fallback: Edge/Chrome app-window via serve.mjs (when Rust isn't available).
Write-Log "  browser window (serve.mjs opens Edge/Chrome in app mode)"
Write-Host "Starting LocaForge..." -ForegroundColor Green
Start-Process $nodeExe -ArgumentList "serve.mjs" -WorkingDirectory $root -WindowStyle Hidden
Start-Sleep -Milliseconds 700
