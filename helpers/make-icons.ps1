# Draws DeviceHub's logo. "H" (25 Nov 2026, Shawn: "make it a cool looking H something unique and beautiful", then of
# the drafts: "The first one looks the best", B solid): one soft rounded box with a rounded notch cut from the middle of
# its top and bottom, leaving a bold H for Hub; a white-to-silver diagonal sheen on the graphite rounded tile. All
# neutral, like DeviceHub's default Silver accent. Up to 32 px it is drawn larger so it reads in the tray. Earlier the
# same day: "Merge", "Hub", "Devices", "Cluster", a two-shell H; before: "Port" (19 Oct 2026), the D monogram.
# Writes public\icon.svg, public\icon-<size>.png and DeviceHub.ico (16-256, for the tray, the shortcuts and the
# taskbar). The SVGs below are the drawing; headless Edge (or Chrome) turns them into the PNGs and is closed after.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent

$defs = '<defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b2d33"/><stop offset="1" stop-color="#141519"/></linearGradient>' +
  '<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#dfe2e7"/><stop offset="1" stop-color="#9ea3ad"/></linearGradient></defs>' +
  '<rect width="128" height="128" rx="28" fill="url(#t)"/>'
$rim = '<rect x=".75" y=".75" width="126.5" height="126.5" rx="27.3" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="1.5"/>'
# The H on a 128 grid: a 72 x 72 box with corner radius 16, and a 12-wide notch, 18 deep with a round end, top and bottom.
$hPath = 'M44 28 H52 A6 6 0 0 1 58 34 V46 A6 6 0 0 0 64 52 A6 6 0 0 0 70 46 V34 A6 6 0 0 1 76 28 H84 A16 16 0 0 1 100 44 V84 A16 16 0 0 1 84 100 H76 A6 6 0 0 1 70 94 V82 A6 6 0 0 0 64 76 A6 6 0 0 0 58 82 V94 A6 6 0 0 1 52 100 H44 A16 16 0 0 1 28 84 V44 A16 16 0 0 1 44 28 Z'
$full = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">' + $defs + $rim + "<path d=`"$hPath`" fill=`"url(#g)`"/></svg>"
$small = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">' + $defs + "<path d=`"$hPath`" fill=`"url(#g)`" transform=`"translate(64 64) scale(1.18) translate(-64 -64)`"/></svg>"
Set-Content (Join-Path $root 'public\icon.svg') $full -Encoding ascii

# Every size on one transparent page, side by side; one headless screenshot, then each is cut out.
$sizes = 16, 24, 32, 48, 64, 128, 192, 256, 512
$x = 0; $place = @{}
$imgs = foreach ($n in $sizes) {
  $svg = $(if ($n -le 32) { $small } else { $full })
  $place[$n] = $x
  "<img style=`"position:absolute;left:${x}px;top:0;width:${n}px;height:${n}px`" src=`"data:image/svg+xml,$([uri]::EscapeDataString($svg))`">"
  $x += $n + 8
}
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("devicehub-icons-" + [guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory $tmp | Out-Null
$page = Join-Path $tmp 'icons.html'; $shot = Join-Path $tmp 'icons.png'
Set-Content $page "<html><body style=`"margin:0;background:transparent`">$($imgs -join '')</body></html>" -Encoding ascii
$browser = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { throw 'make-icons needs Microsoft Edge or Google Chrome' }
try {
  $ErrorActionPreference = 'Continue'   # the browser writes harmless warnings to stderr
  & $browser --headless=new --disable-gpu --no-first-run --hide-scrollbars --force-device-scale-factor=1 --default-background-color=00000000 `
    "--user-data-dir=$tmp\profile" "--window-size=$x,512" "--screenshot=$shot" ("file:///" + ($page -replace '\\', '/')) 2>&1 | Out-Null
  for ($i = 0; $i -lt 40 -and -not (Test-Path $shot); $i++) { Start-Sleep -Milliseconds 250 }
} finally {
  $ErrorActionPreference = 'Stop'
  # close every browser process this run started (they all carry its profile folder)
  Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -like "*$tmp*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
if (-not (Test-Path $shot)) { throw 'the browser did not draw the icons' }
$sheet = [System.Drawing.Bitmap]::FromFile($shot)
function Cut($n) {
  $b = New-Object System.Drawing.Bitmap $n, $n
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.DrawImage($sheet, [System.Drawing.Rectangle]::new(0, 0, $n, $n), [System.Drawing.Rectangle]::new($place[$n], 0, $n, $n), 'Pixel')
  $g.Dispose(); $b
}
try {
  foreach ($n in 16, 32, 48, 64, 128, 192, 256, 512) { $b = Cut $n; $b.Save((Join-Path $root "public\icon-$n.png"), [System.Drawing.Imaging.ImageFormat]::Png); $b.Dispose() }
  # .ico with PNG entries 16-256
  $ico = 16, 24, 32, 48, 64, 128, 256
  $pngs = foreach ($n in $ico) { $b = Cut $n; $ms = New-Object System.IO.MemoryStream; $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $b.Dispose(); , $ms.ToArray() }
} finally { $sheet.Dispose(); Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
$out = New-Object System.IO.MemoryStream; $w = New-Object System.IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$ico.Count)
$offset = 6 + 16 * $ico.Count
for ($i = 0; $i -lt $ico.Count; $i++) {
  $n = $ico[$i]; $w.Write([byte]($n % 256)); $w.Write([byte]($n % 256)); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$pngs[$i].Length); $w.Write([uint32]$offset); $offset += $pngs[$i].Length
}
foreach ($d in $pngs) { $w.Write($d) }
[System.IO.File]::WriteAllBytes((Join-Path $root 'DeviceHub.ico'), $out.ToArray())
'icons written'
