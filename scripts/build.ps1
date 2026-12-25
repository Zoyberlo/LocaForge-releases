# Build a PORTABLE LocaForge distribution that runs on a fresh Windows PC with nothing installed.
# Produces:  dist/LocaForge/                 app + bundled Node + launcher (Python is installed by the app on demand,
#                                             when the first Unity game needs it — src/server/python.mjs)
#            dist/LocaForge/LocaForge.exe     double-click entry point (PS2EXE; falls back to .bat)
#            dist/LocaForge-portable.zip      shippable archive (copy to another PC, unzip, run)
#
# Usage:  powershell -ExecutionPolicy Bypass -File scripts/build.ps1 [options]
#   -SkipExe     don't compile LocaForge.exe (ship LocaForge.bat only)
#   -NoNode      don't bundle Node     (target PC must have Node, or winget to install it)
#   -WithPython  bundle Python + UnityPy (~60 MB) as before, for a PC that will never reach python.org / PyPI
#   -NoZip       don't create the .zip
#   -NoTauri     don't build the native Tauri window; use the .NET launcher stub (opens via Edge/Chrome)
#   -Strict      a release build (.github/workflows/release.yml): a part that would only be warned about stops the build
param([switch]$SkipExe, [switch]$NoNode, [switch]$WithPython, [switch]$NoZip, [switch]$NoTauri, [switch]$Strict)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # Windows PowerShell draws a progress bar for every chunk: downloads take many times longer
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# Pinned portable-runtime versions (bump as needed; any recent LTS Node / 3.12.x Python works).
$NodeVer = "24.14.0"   # >= 22.15: zlib zstd reads Godot 4 fonts (src/godot/fonts.mjs)
$PyVer   = "3.12.8"

$repo = Split-Path -Parent $PSScriptRoot
$out  = Join-Path $repo "dist\LocaForge"
Write-Host "Building portable dist -> $out" -ForegroundColor Cyan
# One build at a time (DEF-273): a second one emptied the folder under the first, which went on to zip a package with no
# interface. The lock is Windows' own, so a build that is closed or crashes leaves nothing behind.
$lock = New-Object System.Threading.Mutex($false, "Local\LocaForge-build")
try { $mine = $lock.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $mine = $true }
if (-not $mine) { Write-Host "Another LocaForge build is still running (its window is open). Wait for it, or close it, then start again. Nothing was changed." -ForegroundColor Red; exit 1 }
# The old folder is renamed first: with a file in it in use the rename fails as a whole, while Remove-Item had deleted
# half of the folder before it met that file.
if (Test-Path $out) {
  $old = "$out.old"
  if (Test-Path $old) { Remove-Item $old -Recurse -Force }
  try { Rename-Item $out $old }
  catch { Write-Host "dist\LocaForge is in use: close the LocaForge started from it (or the folder's window), then start again. Nothing was changed.`n  $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
  Remove-Item $old -Recurse -Force
}
New-Item -ItemType Directory -Force $out | Out-Null

function Download($url, $dest) {
  if ($url -notmatch '^https://') { throw "refusing non-HTTPS download: $url" }   # never fetch runtimes over plaintext
  Write-Host "  downloading $url" -ForegroundColor DarkGray
  Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing
}

# Verify a file's SHA-256 against an expected hex digest. Empty expected → skip (documented residual risk).
function Verify-Sha256($file, $expected) {
  if (-not $expected) { return }
  $actual = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
  if ($actual -ne $expected.ToLower()) { throw "checksum mismatch for $file`n  expected $expected`n  got      $actual" }
  Write-Host "  sha256 verified" -ForegroundColor DarkGray
}

# Verify node.exe against Node's official per-release SHASUMS256.txt — automatic + rot-free (no hardcoded
# hash to maintain). A mismatch aborts the build; a missing manifest entry warns but continues.
function Verify-NodeExe($file, $ver) {
  $sums = (Invoke-WebRequest "https://nodejs.org/dist/v$ver/SHASUMS256.txt" -UseBasicParsing).Content
  $line = ($sums -split "`n") | Where-Object { $_ -match 'win-x64/node\.exe' } | Select-Object -First 1
  if (-not $line) { Write-Host "  (no SHASUMS entry for node.exe; skipping verify)" -ForegroundColor Yellow; return }
  Verify-Sha256 $file (($line -split '\s+')[0])
}

# Optional pinned SHA-256 for the Python embeddable zip (fill from python.org's release page to enable
# verification; empty = HTTPS-only, matching upstream which ships no machine-readable checksum sidecar).
$PyEmbedSha256 = ""

# ── 1) Build the Svelte frontend (gui/dist) ───────────────────────────────────
$gui = Join-Path $repo "gui"
Write-Host "Building frontend (Vite + Svelte)..." -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $gui "node_modules"))) {
  Write-Host "  npm install (first build)..." -ForegroundColor Yellow
  Push-Location $gui; npm install; Pop-Location
}
Push-Location $gui; npm run build; $guiExit = $LASTEXITCODE; Pop-Location
if ($Strict -and $guiExit -ne 0) { throw "the interface was not built (npm run build: $guiExit)" }
if (-not (Test-Path (Join-Path $gui "dist\index.html"))) { throw "Frontend build failed (gui/dist missing)" }

# ── 2) Copy app files (NOT user data: projects/, .browser-data/, _refs/, logs/, gui/node_modules) ──
foreach ($item in @("serve.mjs", "package.json", "src", "tools", "configs", "skill")) {   # skill = the agent skill (roadmap G)
  $src = Join-Path $repo $item
  if (Test-Path $src) { Copy-Item $src (Join-Path $out $item) -Recurse -Force }
}
# Trim non-shipping bits from the copied tools/ (pycache, downloaded binaries, parked experiments).
Get-ChildItem (Join-Path $out "tools") -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
# Keep our own tiny helpers (~30 KB): they'd otherwise be rebuilt on first use via csc, which adds a delay
# and assumes .NET Framework's csc is present/allowed. Strip any other exe (downloaded third-party tools).
Get-ChildItem (Join-Path $out "tools") -Recurse -Include *.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -notin @("oodle.exe", "aesscan.exe", "pickfolder.exe") } | Remove-Item -Force
# Our own helpers (gitignored .exe files): compiled here when the checkout has none or an older one, so a clean clone
# (GitHub's machine) ships the same package as the author's PC. No csc -> the app builds each on first use (Windows only).
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
foreach ($h in @(@("pickfolder", "/target:winexe", "/optimize+"), @("oodle", "/platform:x64"), @("aesscan", "/platform:x64", "/optimize+"))) {
  $name = $h[0]; $hCs = Join-Path $out "tools\$name.cs"; $hExe = Join-Path $out "tools\$name.exe"
  if (-not (Test-Path $hCs)) { continue }
  if ((Test-Path $hExe) -and (Get-Item $hExe).LastWriteTimeUtc -ge (Get-Item $hCs).LastWriteTimeUtc) { continue }
  if (Test-Path $hExe) { Remove-Item $hExe -Force }
  $hArgs = @("/nologo") + $h[1..($h.Length - 1)] + @("/out:$hExe", $hCs)
  try { if (Test-Path $csc) { & $csc @hArgs | Out-Null } } catch { }
  if (Test-Path $hExe) { Write-Host "Built tools\$name.exe" -ForegroundColor Green }
  else { Write-Host "tools\$name.exe not built (no csc) - the app builds it on first use." -ForegroundColor Yellow }
}
$repak = Join-Path $out "tools\repak"; if (Test-Path $repak) { Remove-Item $repak -Recurse -Force }
$uetool = Join-Path $out "tools\uetool"; if (Test-Path $uetool) { Remove-Item $uetool -Recurse -Force }  # parked experiment
# what the app downloads on demand never ships: Python for Unity games (F1), Cpp2IL + its dummy DLLs (U2), the video
# tools and Whisper models; nor
# what it found on THIS machine: oodle-dll.json = the path of an Oodle DLL in one of the author's games
foreach ($dl in @("tools\python", "tools\python.new", "tools\cpp2il", "tools\media", "tools\oodle-dll.json")) { $p = Join-Path $out $dl; if (Test-Path $p) { Remove-Item $p -Recurse -Force } }

# The separate locale's plugin for Unity IL2CPP games (roadmap U3, tools\localeplugin\il2cpp): a BepInEx 6 plugin built
# HERE, once, with the .NET SDK (scripts/localeplugin.mjs: offline, against BepInEx 6's core DLLs), so translators' PCs
# compile nothing for IL2CPP games. Only its DLL ships (bin\), not obj\ nor the core cache. The core DLLs: the env var
# LOCAFORGE_BEPINEX6_CORE, else the cache tools\localeplugin\il2cpp\.bepinex6 (gitignored), else that cache is filled
# once from the SAME pinned BepInExPack_IL2CPP the Unity install uses (tools/install_runtime.py FALLBACK["bepinex_il2cpp"])
# - only its BepInEx\core is kept. No SDK (or no core) -> a yellow warning, and the package has no IL2CPP plugin.
$lpRepo = Join-Path $repo "tools\localeplugin\il2cpp"; $lpOut = Join-Path $out "tools\localeplugin\il2cpp"
foreach ($d in @("bin", "obj", ".bepinex6")) { $p = Join-Path $lpOut $d; if (Test-Path $p) { Remove-Item $p -Recurse -Force } }
$sdks = $null
if (Get-Command dotnet -ErrorAction SilentlyContinue) { $sdks = & dotnet --list-sdks 2>$null }
if (-not $sdks) {
  Write-Host "No .NET SDK - the package has NO plugin for IL2CPP games' separate locale (tools\localeplugin\il2cpp)." -ForegroundColor Yellow
} else {
  $lpCore = $env:LOCAFORGE_BEPINEX6_CORE
  if (-not $lpCore -or -not (Test-Path (Join-Path $lpCore "BepInEx.Unity.IL2CPP.dll"))) {
    $lpCore = Join-Path $lpRepo ".bepinex6\BepInEx\core"
    if (-not (Test-Path (Join-Path $lpCore "BepInEx.Unity.IL2CPP.dll"))) {
      try {
        $pin = Select-String -Path (Join-Path $repo "tools\install_runtime.py") -Pattern '^\s*"bepinex_il2cpp":\s*"(https://[^"]+)"' | Select-Object -First 1   # the entry, not the comment that quotes it (DEF-286)
        $pinSha = Select-String -Path (Join-Path $repo "tools\install_runtime.py") -Pattern '^\s*FALLBACK\["bepinex_il2cpp"\]:\s*\(\d+,\s*"([0-9a-f]{64})"\)' | Select-Object -First 1
        if (-not $pin) { throw "no pinned bepinex_il2cpp URL in tools/install_runtime.py" }
        $tmpDl = Join-Path ([IO.Path]::GetTempPath()) ("locaforge-bepinex6-" + [guid]::NewGuid().ToString("N"))
        New-Item -ItemType Directory -Force $tmpDl | Out-Null
        try {
          $zipDl = Join-Path $tmpDl "BepInExPack_IL2CPP.zip"
          Download $pin.Matches[0].Groups[1].Value $zipDl
          if (-not $pinSha) { throw "no SHA-256 pinned for bepinex_il2cpp in tools/install_runtime.py" }
          Verify-Sha256 $zipDl $pinSha.Matches[0].Groups[1].Value
          Expand-Archive -Path $zipDl -DestinationPath (Join-Path $tmpDl "x") -Force
          $found = Get-ChildItem (Join-Path $tmpDl "x") -Recurse -Filter "BepInEx.Unity.IL2CPP.dll" | Where-Object { $_.Directory.Name -eq "core" } | Select-Object -First 1
          if (-not $found) { throw "no BepInEx\core in the pinned BepInExPack_IL2CPP" }
          New-Item -ItemType Directory -Force $lpCore | Out-Null
          Copy-Item (Join-Path $found.DirectoryName "*") $lpCore -Recurse -Force
        } finally { Remove-Item $tmpDl -Recurse -Force -ErrorAction SilentlyContinue }
      } catch { Write-Host "  BepInEx 6 core for the IL2CPP plugin not fetched ($($_.Exception.Message))." -ForegroundColor Yellow }
    }
  }
  & node (Join-Path $PSScriptRoot "localeplugin.mjs") --core $lpCore
  $lpDll = Join-Path $lpRepo "bin\LocaForge.Locale.IL2CPP.dll"
  if ($LASTEXITCODE -eq 0 -and (Test-Path $lpDll)) {
    New-Item -ItemType Directory -Force (Join-Path $lpOut "bin") | Out-Null
    Copy-Item $lpDll (Join-Path $lpOut "bin\LocaForge.Locale.IL2CPP.dll") -Force
    Write-Host "Built tools\localeplugin\il2cpp\bin\LocaForge.Locale.IL2CPP.dll" -ForegroundColor Green
  } else {
    Write-Host "The IL2CPP plugin was not built - the package has NO plugin for IL2CPP games' separate locale." -ForegroundColor Yellow
  }
}

if ($Strict -and -not (Test-Path (Join-Path $lpOut "bin\LocaForge.Locale.IL2CPP.dll"))) { throw "a release build must have the IL2CPP plugin (the reason is above)" }   # now, not after minutes of cargo

New-Item -ItemType Directory -Force (Join-Path $out "gui") | Out-Null      # ship only the BUILT frontend
Copy-Item (Join-Path $gui "dist") (Join-Path $out "gui\dist") -Recurse -Force
Copy-Item (Join-Path $PSScriptRoot "launcher.ps1") (Join-Path $out "launcher.ps1") -Force

# ── 3) Bundle portable Node.js (node.exe is self-contained on Windows; npm not needed at runtime) ──
if (-not $NoNode) {
  try {
    $nodeDir = Join-Path $out "runtime\node"
    New-Item -ItemType Directory -Force $nodeDir | Out-Null
    Write-Host "Bundling Node.js v$NodeVer..." -ForegroundColor Cyan
    $nodeExe = Join-Path $nodeDir "node.exe"
    Download "https://nodejs.org/dist/v$NodeVer/win-x64/node.exe" $nodeExe
    Verify-NodeExe $nodeExe $NodeVer
    # node.exe is passed on with its licence (MIT + the parts Node bundles) — THIRD-PARTY-NOTICES.txt points here
    Download "https://raw.githubusercontent.com/nodejs/node/v$NodeVer/LICENSE" (Join-Path $nodeDir "LICENSE")
    Write-Host "  Node bundled." -ForegroundColor Green
  } catch {
    Write-Host "  Node bundle FAILED ($($_.Exception.Message)). Target PC will need Node (launcher installs via winget)." -ForegroundColor Yellow
  }
}

# ── 4) Only with -WithPython: bundle portable Python (embeddable) + UnityPy + py7zr, installed here at build time ──────
if ($WithPython) {
  try {
    $pyDir = Join-Path $out "runtime\python"
    New-Item -ItemType Directory -Force $pyDir | Out-Null
    $pyZip = Join-Path $env:TEMP "py-embed-$PyVer.zip"
    Write-Host "Bundling Python v$PyVer (+ UnityPy, py7zr)..." -ForegroundColor Cyan
    if (-not (Test-Path $pyZip)) { Download "https://www.python.org/ftp/python/$PyVer/python-$PyVer-embed-amd64.zip" $pyZip }
    Verify-Sha256 $pyZip $PyEmbedSha256
    Expand-Archive -Path $pyZip -DestinationPath $pyDir -Force
    $pyExe = Join-Path $pyDir "python.exe"

    # Enable site-packages imports in the embeddable distro (uncomment "import site" in python*._pth).
    $pth = Get-ChildItem (Join-Path $pyDir "python*._pth") | Select-Object -First 1
    (Get-Content $pth.FullName) -replace '^\s*#\s*import\s+site', 'import site' | Set-Content $pth.FullName -Encoding ascii

    # Bootstrap pip, then install the extraction packages INTO the bundle.
    $getpip = Join-Path $pyDir "get-pip.py"
    Download "https://bootstrap.pypa.io/get-pip.py" $getpip
    & $pyExe $getpip --no-warn-script-location 2>&1 | Out-Null
    # setuptools+wheel FIRST: pip 26 no longer vendors setuptools, and some deps (e.g. UnityPy's tpk_ar)
    # still ship only an sdist — without a build backend they die with "Cannot import setuptools.build_meta".
    & $pyExe -m pip install --no-warn-script-location setuptools wheel 2>&1 | Out-Null
    $pipLog = Join-Path $env:TEMP "locaforge-pip.log"
    & $pyExe -m pip install --no-warn-script-location UnityPy py7zr 2>&1 | Tee-Object -FilePath $pipLog | Out-Null
    & $pyExe -m pip install --no-warn-script-location TypeTreeGeneratorAPI 2>&1 | Out-Null   # best-effort
    Remove-Item $getpip -Force -ErrorAction SilentlyContinue

    # Verify the bundled interpreter can import UnityPy.
    & $pyExe -c "import UnityPy" 2>$null
    if ($LASTEXITCODE -ne 0) { throw "bundled Python cannot import UnityPy (pip log: $pipLog)" }
    Write-Host "  Python bundled (UnityPy verified)." -ForegroundColor Green
  } catch {
    Write-Host "  Python bundle FAILED ($($_.Exception.Message)). Removing partial bundle; target PC installs Python on first run." -ForegroundColor Yellow
    $pyDir = Join-Path $out "runtime\python"; if (Test-Path $pyDir) { Remove-Item $pyDir -Recurse -Force }
  }
}

# ── 5) Launchers (.bat fallback + README) ─────────────────────────────────────
@'
@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launcher.ps1"
'@ | Set-Content (Join-Path $out "LocaForge.bat") -Encoding ascii

# The command for AI agents (roadmap G, src/agent/cli.mjs): the bundled Node on the app's entry file. Its own name, so
# that "locaforge" in this folder stays the app; `locaforge-cli skill install` writes this file's path into the skill.
@'
@echo off
setlocal
set "LF_NODE=%~dp0runtime\node\node.exe"
if not exist "%LF_NODE%" set "LF_NODE=node"
"%LF_NODE%" "%~dp0src\index.mjs" %*
'@ | Set-Content (Join-Path $out "locaforge-cli.cmd") -Encoding ascii

@'
LocaForge - portable.

Double-click LocaForge.exe to start. It opens as its own native window. Node.js is bundled inside
the runtime\ folder, so nothing needs to be installed. Unity games need Python: the first time one
does, LocaForge offers to download it (about 60 MB) into tools\python - one click.

If LocaForge.exe does not open a window (very old Windows without the WebView2 runtime), run
LocaForge.bat instead - it opens the same app in an Edge/Chrome app window as a fallback.

Your projects/translations are saved next to the app in projects\. An internet connection is only
needed to download BepInEx / fonts when you click "Install to game".

LocaForge is free software: GNU GPL v3 or later (LICENSE), with no warranty.
Source code: https://github.com/LocaForgeUA/LocaForge
The parts made by others and their licences: THIRD-PARTY-NOTICES.txt.
'@ | Set-Content (Join-Path $out "README.txt") -Encoding utf8

# ── 6) LocaForge.exe ──────────────────────────────────────────────────────────
# Preferred: a NATIVE Tauri/WebView2 window (own window + taskbar entry, no Edge). Built with cargo
# (release) and dropped into the dist; at runtime it spawns runtime\node\node.exe serve.mjs and shows
# the UI. Fallback (no Rust, or -NoTauri): a tiny .NET stub that runs launcher.ps1 (Edge/Chrome app mode).
if (-not $SkipExe) {
  $exePath = Join-Path $out "LocaForge.exe"
  if (Test-Path $exePath) { Remove-Item $exePath -Force }
  $cargo = Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe"
  $tauriCrate = Join-Path $repo "gui\src-tauri"
  $tauriExe = Join-Path $tauriCrate "target\release\locaforge-gui.exe"
  $built = $false
  if ((-not $NoTauri) -and (Test-Path $cargo)) {
    Write-Host "Building native window (Tauri/WebView2, cargo --release)..." -ForegroundColor Cyan
    Push-Location $tauriCrate; & $cargo build --release; $cargoExit = $LASTEXITCODE; Pop-Location
    if ($Strict -and $cargoExit -ne 0) { throw "the native window was not built (cargo: $cargoExit)" }
    if (Test-Path $tauriExe) {
      Copy-Item $tauriExe $exePath -Force
      Write-Host "Built native LocaForge.exe (Tauri)" -ForegroundColor Green
      $built = $true
    } else { Write-Host "Tauri build produced no exe; using launcher stub instead." -ForegroundColor Yellow }
  } elseif (-not $NoTauri) {
    Write-Host "Rust/cargo not found - using launcher stub (install Rust for the native window)." -ForegroundColor Yellow
  }
  # Fallback: tiny .NET stub that runs launcher.ps1 (csc ships with .NET Framework; no internet).
  if (-not $built) {
    try {
    $cs = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
static class LocaForge {
    static void Main() {
        string dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        var psi = new ProcessStartInfo("powershell.exe",
            "-NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(dir, "launcher.ps1") + "\"");
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WorkingDirectory = dir;
        Process.Start(psi);
    }
}
'@
      Add-Type -TypeDefinition $cs -OutputAssembly $exePath -OutputType WindowsApplication -ErrorAction Stop
      if (Test-Path $exePath) { Write-Host "Built LocaForge.exe (launcher stub)" -ForegroundColor Green }
      else { throw "compiler produced no exe" }
    } catch {
      Write-Host "EXE build failed ($($_.Exception.Message)). Shipping LocaForge.bat only." -ForegroundColor Yellow
    }
  }
}

# ── 6b) Sign LocaForge.exe — only when a code-signing certificate is configured (the author's call 2026-10-10: unsigned
#        for now, so Windows SmartScreen warns on the first run). LOCAFORGE_SIGN_PFX = the .pfx file, LOCAFORGE_SIGN_PASSWORD
#        its password (optional); signtool.exe comes from the Windows SDK. ──────────────────────────────────────────────
$exeOut = Join-Path $out "LocaForge.exe"
if ($env:LOCAFORGE_SIGN_PFX -and (Test-Path $exeOut)) {
  $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
  if (-not $signtool) { throw "LOCAFORGE_SIGN_PFX is set, but signtool.exe (Windows SDK) was not found" }
  $signArgs = @("sign", "/fd", "SHA256", "/f", $env:LOCAFORGE_SIGN_PFX, "/tr", "http://timestamp.digicert.com", "/td", "SHA256")
  if ($env:LOCAFORGE_SIGN_PASSWORD) { $signArgs += @("/p", $env:LOCAFORGE_SIGN_PASSWORD) }
  & $signtool.FullName @signArgs $exeOut
  if ($LASTEXITCODE -ne 0) { throw "signing LocaForge.exe failed" }
  Write-Host "Signed LocaForge.exe" -ForegroundColor Green
} elseif (Test-Path $exeOut) {
  Write-Host "LocaForge.exe is NOT signed (no LOCAFORGE_SIGN_PFX) - SmartScreen will warn on the first run." -ForegroundColor DarkGray
}

# ── 6c) Licences (the author's call 2026-10-11: LocaForge is GPL-3.0-or-later): ours (LICENSE), and what the build carries
#        that others made, with theirs — THIRD-PARTY-NOTICES.txt (scripts/notices.mjs: Node.js, the interface's npm
#        packages from gui/dist/bundled-packages.json, the Rust crates linked into the native window). ─────────────────
Copy-Item (Join-Path $repo "LICENSE") (Join-Path $out "LICENSE") -Force
$noticeArgs = @((Join-Path $PSScriptRoot "notices.mjs"), (Join-Path $out "THIRD-PARTY-NOTICES.txt"), "--gui", (Join-Path $gui "dist"))
if (Test-Path (Join-Path $out "runtime\node\node.exe")) { $noticeArgs += @("--node", $NodeVer) }
if ($built) { $noticeArgs += @("--crate", $tauriCrate, "--cargo", $cargo) }   # the native window: its Rust crates
& node @noticeArgs
if ($LASTEXITCODE -ne 0) { throw "THIRD-PARTY-NOTICES.txt could not be written" }

# ── 7) Zip the portable folder ────────────────────────────────────────────────
foreach ($need in @("serve.mjs", "src\index.mjs", "configs", "skill", "tools", "gui\dist\index.html")) {
  if (-not (Test-Path (Join-Path $out $need))) { throw "the package is incomplete: $need is missing. The old zip is kept." }
}
if ($Strict) {   # what the steps above only warn about: a release never goes out without it
  $missing = @("tools\pickfolder.exe", "tools\oodle.exe", "tools\aesscan.exe", "tools\localeplugin\il2cpp\bin\LocaForge.Locale.IL2CPP.dll",
    "runtime\node\node.exe", "runtime\node\LICENSE", "LocaForge.exe") | Where-Object { -not (Test-Path (Join-Path $out $_)) }
  if (-not $built) { $missing = @($missing) + "the native window (LocaForge.exe is only the launcher stub)" }
  if ($missing) { throw "a release build must have: $($missing -join ', ')" }
}
if (-not $NoZip) {
  $zip = Join-Path $repo "dist\LocaForge-portable.zip"
  if (Test-Path $zip) { Remove-Item $zip -Force }
  # Drop Python bytecode caches (regenerated at runtime): smaller archive + avoids the very long
  # paths that make Compress-Archive fail (MAX_PATH).
  Get-ChildItem $out -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "Compressing -> $zip (this can take a minute)..." -ForegroundColor Cyan
  # Prefer bsdtar (ships with Windows 10/11): fast + handles long paths, unlike Compress-Archive.
  $tar = Join-Path $env:WINDIR "System32\tar.exe"
  $ok = $false
  if (Test-Path $tar) {
    & $tar -a -c -f "$zip" -C (Split-Path $out -Parent) (Split-Path $out -Leaf)
    if ($LASTEXITCODE -eq 0 -and (Test-Path $zip)) { $ok = $true }
  }
  if (-not $ok) { Compress-Archive -Path $out -DestinationPath $zip -Force }   # fallback (zip contains a LocaForge\ folder)
  Write-Host "Portable zip -> $zip" -ForegroundColor Green
}

$sizeMB = [math]::Round(((Get-ChildItem $out -Recurse | Measure-Object Length -Sum).Sum / 1MB), 0)
Write-Host "Done. Portable app: $out  (~${sizeMB} MB)" -ForegroundColor Cyan
Write-Host "Copy that folder (or the .zip) to any Windows PC and run LocaForge.exe." -ForegroundColor Cyan
