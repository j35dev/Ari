# Renders the Bots mockup screens to PNG with headless Chrome.
param([string]$Shots = 'marks:obsidian,home:obsidian,chat:obsidian,chat:porcelain,team:obsidian,new:obsidian,profile:obsidian')

$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$page = 'file:///' + ((Join-Path $PSScriptRoot 'bots.html') -replace '\\', '/')
$out = Join-Path $PSScriptRoot 'shots'
New-Item -ItemType Directory -Force $out | Out-Null
$profileDir = Join-Path $env:TEMP 'ari-bots-mock-profile'

foreach ($shot in ($Shots -split ',')) {
  $screen, $theme = $shot -split ':'
  $file = Join-Path $out "$screen-$theme.png"
  $url = $page + '?screen=' + $screen + '&theme=' + $theme
  $chromeArgs = @(
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files',
    "--user-data-dir=$profileDir", '--window-size=1440,900', '--virtual-time-budget=4000',
    "--screenshot=$file", $url
  )
  Start-Process -FilePath $chrome -ArgumentList $chromeArgs -Wait -WindowStyle Hidden
  Write-Output $file
}
