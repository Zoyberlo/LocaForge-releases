# scripts/dev/gamecheck.mjs's camera (dev-only): a PNG of one process's main window, as it is on screen.
param([int]$ProcessId, [string]$File, [string]$GameDir)
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class LfShot { [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rt, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r); }
"@
if ($GameDir) { $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and $_.Path.StartsWith($GameDir, [StringComparison]::OrdinalIgnoreCase) -and $_.ProcessName -notmatch 'CrashHandler' } catch { $false } } | Select-Object -First 1 }
else { $p = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue }
if (-not $p) { "shot: the game is not running"; exit 1 }
$h = $p.MainWindowHandle; $r = New-Object LfShot+R
if ($h -eq [IntPtr]::Zero -or -not [LfShot]::GetWindowRect($h, [ref]$r)) { "shot: no window"; exit 1 }
$w = $r.Rt - $r.L; $hh = $r.B - $r.T
if ($w -le 0 -or $hh -le 0) { "shot: empty window"; exit 1 }
$bmp = New-Object System.Drawing.Bitmap $w, $hh; $g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size); $bmp.Save($File, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()
"shot $File ($w x $hh)"
