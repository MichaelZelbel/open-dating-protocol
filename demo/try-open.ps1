<#
  Opens the windows of the kept chat lab for the owner, one step per call. Run it on the owner's Windows PC, after
  `node demo/try-prepare.mjs` has made the people ready (their sign-ins are kept in .try\profiles\<Name>, one Chrome folder each).

    powershell -File demo\try-open.ps1 -Step 1     Lena (left, with the sheet beside her chat) and Pim (right), each on their open chat
    powershell -File demo\try-open.ps1 -Step 2     Rosa on her chat, which she can only read
    powershell -File demo\try-open.ps1 -Step 3     Tara and Uwe, each on Browse
    powershell -File demo\try-open.ps1 -Step 4     Nora on the City Walks sign-in, and the mail page (optional)
    powershell -File demo\try-open.ps1 -Close      closes every one of these windows and removes .try (the people are made again by try-prepare)
    -DryRun prints the Chrome calls instead of starting them.   -Server <ssh name of the lab's machine>, or the environment variable ODP_TRY_SERVER
    -Pictures <folder> tests a step without a window: every window's first page is opened by a headless Chrome with the same
    folder and flags, and a picture of it is saved (that is how the steps are checked; nothing appears on the screen).

  The lab says where its edge is and which key its certificate has in ~\.odp-try\lab.json on the server; this reads it over ssh every
  time, so a lab that was started again needs no change here. Chrome is told the host names (--host-resolver-rules) and the one
  certificate key to trust (--ignore-certificate-errors-spki-list); nothing is installed or trusted on this PC.
#>
param(
  [ValidateRange(0, 4)][int]$Step = 0,
  [switch]$Close,
  [switch]$DryRun,
  [string]$Server = $env:ODP_TRY_SERVER,
  [string]$Pictures = ''
)
$ErrorActionPreference = 'Stop'
if (-not $Close -and -not $Server) { throw 'Say which machine runs the lab: -Server <ssh name>, or set ODP_TRY_SERVER' }
$try = Join-Path (Split-Path $PSScriptRoot -Parent) '.try'

function Stop-LabChrome {
  # only the Chrome processes that run with one of this lab's folders
  $mine = Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($try) }
  foreach ($p in $mine) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 800
}

if ($Close) {
  if ($DryRun) { Write-Output "would close the Chrome windows that use $try and remove $try"; return }
  Stop-LabChrome
  if (Test-Path $try) { Remove-Item -Recurse -Force $try }
  Write-Output 'Closed. The sign-ins are gone; node demo/try-prepare.mjs makes them again.'
  return
}
if ($Step -eq 0) { throw 'Say which step: -Step 1, 2, 3 or 4 (or -Close).' }

$targetsFile = Join-Path $try 'targets.json'
if (-not (Test-Path $targetsFile)) { throw "There is nothing prepared ($targetsFile). Run: node demo/try-prepare.mjs" }
$t = Get-Content $targetsFile -Raw | ConvertFrom-Json
$labJson = (& ssh -o BatchMode=yes $Server 'cat ~/.odp-try/lab.json') -join "`n"
if (-not $labJson) { throw 'The lab file could not be read over ssh (is the lab running?)' }
$lab = $labJson | ConvertFrom-Json

$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { throw 'Chrome was not found.' }

Add-Type -AssemblyName System.Windows.Forms
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$half = [int]($area.Width / 2)

function Open-Window([string]$name, [string[]]$urls, [int]$x, [int]$y, [int]$w, [int]$h) {
  $dir = Join-Path $try "profiles\$name"
  $chromeArgs = @(
    "--user-data-dir=$dir", '--no-first-run', '--no-default-browser-check', "--window-position=$x,$y", "--window-size=$w,$h",
    "--host-resolver-rules=MAP *.odp.test $($lab.edge), MAP *.odp.lab $($lab.edge), MAP plc.directory $($lab.edge)",
    "--ignore-certificate-errors-spki-list=$($lab.spki)", '--new-window'
  ) + $urls
  # an argument with a space in it (the host mapping) needs its own quotes, Start-Process does not add them
  $quoted = @($chromeArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } })
  if ($Pictures) {
    # no window: the first page of this window, once, by a headless Chrome of the same folder; the picture is kept
    New-Item -ItemType Directory -Force $Pictures | Out-Null
    $file = Join-Path $Pictures ("step$Step-" + $name.ToLower() + '.png')
    $headless = @("--user-data-dir=$dir", '--headless=new', '--no-first-run', '--no-default-browser-check', "--window-size=$w,$h", '--virtual-time-budget=20000', "--screenshot=$file",
      "--host-resolver-rules=MAP *.odp.test $($lab.edge), MAP *.odp.lab $($lab.edge), MAP plc.directory $($lab.edge)", "--ignore-certificate-errors-spki-list=$($lab.spki)", $urls[0])
    $q = @($headless | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } })
    Start-Process -FilePath $chrome -ArgumentList $q -Wait -WindowStyle Hidden | Out-Null
    Write-Output "[$name] $($urls[0])  ->  $file"
    return
  }
  if ($DryRun) { Write-Output ("[$name] " + $chrome + ' ' + ($quoted -join ' ')); return }
  Start-Process -FilePath $chrome -ArgumentList $quoted | Out-Null
}

$h = $area.Height
switch ($Step) {
  1 {
    Open-Window 'Lena' @($t.Lena.chat, $t.sheet) $area.X $area.Y $half $h
    Open-Window 'Pim' @($t.Pim.chat) ($area.X + $half) $area.Y $half $h
  }
  2 { Open-Window 'Rosa' @($t.Rosa.chat) $area.X $area.Y $half $h }
  3 {
    Open-Window 'Tara' @($t.Tara.browse) $area.X $area.Y $half $h
    Open-Window 'Uwe' @($t.Uwe.browse) ($area.X + $half) $area.Y $half $h
  }
  4 { Open-Window 'Nora' @($t.Nora.signin, $t.mail) $area.X $area.Y $half $h }
}
