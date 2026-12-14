# Windows' own text recognition (Windows.Media.Ocr, Windows 10+) of a screenshot, for "screenshot → lines" (roadmap B7).
# No download: the recognizer languages are the ones Windows has (Settings → Time & language → Language).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File ocr.ps1 -Path <image> [-Lang en] [-List]
#        … -Batch <list.txt> [-Lang en]   (a UTF-8 file of image paths, one per line — stage E's textures: one process)
# stdout = ONE line of JSON:
#   {"lang":"en-US","width":1920,"height":1080,"scale":1,"lines":[{"text":"…","x":10,"y":20,"w":300,"h":24}]}
#   -List → {"langs":["en-US","ja",…]}      a failure → {"error":"…"}
#   -Batch → {"lang":"en-US","results":[{"path":"…","width":…,"height":…,"lines":[…]} | {"path":"…","error":"…"}]}
# Boxes are in the image's own pixels (a picture bigger than the recognizer reads is scaled down for it, then back).
param([string]$Path = "", [string]$Lang = "", [switch]$List, [string]$Batch = "")
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Out-Json($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Depth 6 -Compress)) }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  function Await($op, [Type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $t.Wait(-1); $t.Result }
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

  $langs = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
  if ($List) { Out-Json @{ langs = $langs }; exit 0 }
  if (-not $Path -and -not $Batch) { throw "no image" }

  # the game's language when Windows can read it ("en" → "en-US"), else the user's own languages
  $engine = $null
  if ($Lang) {
    $want = $Lang.ToLower()
    $tag = $langs | Where-Object { $_.ToLower() -eq $want } | Select-Object -First 1
    if (-not $tag) { $tag = $langs | Where-Object { $_.ToLower().Split("-")[0] -eq $want.Split("-")[0] } | Select-Object -First 1 }
    if ($tag) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($tag)) }
  }
  if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if (-not $engine) { throw "Windows has no text recognition language installed" }

  function Read-Picture([string]$one) {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync((Resolve-Path -LiteralPath $one).Path)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $w = $decoder.PixelWidth; $h = $decoder.PixelHeight
  $max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  $scale = [Math]::Min(1.0, $max / [Math]::Max($w, $h))
  if ($scale -lt 1.0) {
    $tr = New-Object Windows.Graphics.Imaging.BitmapTransform
    $tr.ScaledWidth = [uint32][Math]::Floor($w * $scale); $tr.ScaledHeight = [uint32][Math]::Floor($h * $scale)
    $tr.InterpolationMode = [Windows.Graphics.Imaging.BitmapInterpolationMode]::Fant
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied, $tr,
      [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
  } else {
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  }
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @()
  foreach ($l in $result.Lines) {
    $x1 = [double]::MaxValue; $y1 = [double]::MaxValue; $x2 = 0.0; $y2 = 0.0
    foreach ($wd in $l.Words) {
      $r = $wd.BoundingRect
      $x1 = [Math]::Min($x1, $r.X); $y1 = [Math]::Min($y1, $r.Y); $x2 = [Math]::Max($x2, $r.X + $r.Width); $y2 = [Math]::Max($y2, $r.Y + $r.Height)
    }
    if ($x2 -le 0) { continue }
    $lines += @{ text = $l.Text; x = [int]($x1 / $scale); y = [int]($y1 / $scale); w = [int](($x2 - $x1) / $scale); h = [int](($y2 - $y1) / $scale) }
  }
  $stream.Dispose()
  @{ width = $w; height = $h; scale = $scale; lines = $lines }
  }
  $tag = $engine.RecognizerLanguage.LanguageTag
  if ($Batch) {
    $results = @()
    foreach ($one in [System.IO.File]::ReadAllLines($Batch, [System.Text.Encoding]::UTF8)) {
      if (-not $one.Trim()) { continue }
      try { $r = Read-Picture $one; $r.path = $one; $results += $r }
      catch { $results += @{ path = $one; error = $_.Exception.Message } }
    }
    Out-Json @{ lang = $tag; results = $results }
    exit 0
  }
  $r = Read-Picture $Path
  Out-Json @{ lang = $tag; width = $r.width; height = $r.height; scale = $r.scale; lines = $r.lines }
} catch {
  Out-Json @{ error = $_.Exception.Message }
}
