# scripts/dev/gamecheck.mjs's eyes on the game process (dev-only): wait for a process whose exe lies under -GameDir
# (not UnityCrashHandler), print "up <pid> <name>", then every 2 s "tick <responding 1|0>", and "exited" when it ends;
# afterwards kill whatever process of the game is left ("leftover <name> <pid>"). One line per event on stdout.
param([string]$GameDir, [int]$WaitSeconds = 240)
$ErrorActionPreference = "SilentlyContinue"
function Under($p) { try { $p.Path -and $p.Path.StartsWith($GameDir, [StringComparison]::OrdinalIgnoreCase) -and $p.ProcessName -notmatch 'CrashHandler' } catch { $false } }
$start = Get-Date; $p = $null
while (-not $p) {
  $p = Get-Process | Where-Object { Under $_ } | Sort-Object StartTime | Select-Object -First 1
  if (-not $p) { if (((Get-Date) - $start).TotalSeconds -gt $WaitSeconds) { "noprocess"; exit 2 }; Start-Sleep -Milliseconds 500 }
}
"up $($p.Id) $($p.ProcessName)"
while (-not $p.HasExited) { Start-Sleep -Seconds 2; $p.Refresh(); if (-not $p.HasExited) { "tick $([int]$p.Responding)" } }
"exited"
Start-Sleep -Seconds 3
Get-Process | Where-Object { Under $_ } | ForEach-Object { "leftover $($_.ProcessName) $($_.Id)"; Stop-Process -Id $_.Id -Force }
"end"
