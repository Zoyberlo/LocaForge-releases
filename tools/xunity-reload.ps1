# "Show in the game" for the Unity live update (roadmap B7): bring the running game's window forward and press Alt+R in
# it — XUnity.AutoTranslator then reads its translation files again. Only on the user's click in LocaForge.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File xunity-reload.ps1 -Dir <game folder>
# stdout = ONE line of JSON: {"sent":true,"foreground":true} · {"sent":false,"reason":"not-running"} · {"error":"…"}
param([Parameter(Mandatory = $true)][string]$Dir)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Out-Json($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)) }
try {
  Add-Type -Namespace LocaForge -Name Win -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
"@
  $root = (Resolve-Path -LiteralPath $Dir).Path.TrimEnd("\") + "\"
  $p = Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.Path -and $_.Path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
  if (-not $p) { Out-Json @{ sent = $false; reason = "not-running" }; exit 0 }
  $h = $p.MainWindowHandle
  $ALT = 0x12; $R = 0x52; $UP = 2
  # a key press first: Windows lets a background process bring a window forward right after one
  [LocaForge.Win]::keybd_event($ALT, 0, 0, [UIntPtr]::Zero)
  if ([LocaForge.Win]::IsIconic($h)) { $null = [LocaForge.Win]::ShowWindow($h, 9) }
  $null = [LocaForge.Win]::SetForegroundWindow($h)
  [LocaForge.Win]::keybd_event($ALT, 0, $UP, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 250
  $front = [LocaForge.Win]::GetForegroundWindow() -eq $h
  if ($front) {
    # Alt+R, now in the game's own window
    [LocaForge.Win]::keybd_event($ALT, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [LocaForge.Win]::keybd_event($R, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [LocaForge.Win]::keybd_event($R, 0, $UP, [UIntPtr]::Zero)
    [LocaForge.Win]::keybd_event($ALT, 0, $UP, [UIntPtr]::Zero)
  }
  Out-Json @{ sent = $front; foreground = $front; process = $p.ProcessName }
} catch {
  Out-Json @{ error = $_.Exception.Message }
}
