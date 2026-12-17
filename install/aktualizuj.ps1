# Czysty Odtwarzacz - aktualizator (uruchamiany przez Harmonogram zadan co 3 godziny).
# Pobiera latest.json, a gdy jest nowsza wersja: zip -> sprawdzenie sumy SHA-256 -> podmiana plikow wtyczki.
# Znacznik build-stamp.json jest kopiowany na koncu - wtyczka widzi go i sama sie przeladowuje.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # bez paska postepu pobieranie w PowerShell 5.1 jest wielokrotnie szybsze
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Base = (Get-Content (Join-Path $Dir 'adres.txt') -Raw).Trim()
$Ext = Join-Path $Dir 'wtyczka'
$Log = Join-Path $Dir 'aktualizacje.log'
function Write-Log($m) {
  $line = (Get-Date -Format 's') + ' ' + $m
  Add-Content -Path $Log -Value $line
  if ((Get-Item $Log).Length -gt 200KB) { (Get-Content $Log -Tail 300) | Set-Content $Log }
}
function Write-Check($ok, $msg) {
  if (-not (Test-Path $Ext)) { return }
  $o = @{ checked = (Get-Date).ToUniversalTime().ToString('o'); ok = $ok; msg = $msg } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText((Join-Path $Ext 'update-check.json'), $o)
}
try {
  $latest = Invoke-RestMethod -Uri ("$Base/latest.json?t=" + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) -UseBasicParsing -TimeoutSec 60
  $stampFile = Join-Path $Ext 'build-stamp.json'
  $cur = ''
  if (Test-Path $stampFile) { $cur = (Get-Content $stampFile -Raw | ConvertFrom-Json).version }
  if ($latest.stamp -ne $cur) {
    $zip = Join-Path $Dir 'pobrane.zip'
    $tmp = Join-Path $Dir 'nowa'
    Invoke-WebRequest -Uri ("$Base/" + $latest.chrome) -OutFile $zip -UseBasicParsing -TimeoutSec 600
    $sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
    if ($sha -ne $latest.sha256) { throw "zla suma kontrolna ($sha)" }
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
    Expand-Archive -Path $zip -DestinationPath $tmp -Force
    if (-not (Test-Path (Join-Path $tmp 'manifest.json'))) { throw 'w paczce brak manifest.json' }
    New-Item -ItemType Directory -Force -Path $Ext | Out-Null
    # podmiana w miejscu (przegladarka wczytuje wtyczke z tego folderu); znacznik wersji na samym koncu
    & robocopy $tmp $Ext /MIR /XF build-stamp.json update-check.json /XD _metadata /R:2 /W:2 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy blad $LASTEXITCODE" }
    Copy-Item (Join-Path $tmp 'build-stamp.json') $stampFile -Force
    Remove-Item $tmp -Recurse -Force
    Remove-Item $zip -Force
    Write-Log ("zaktualizowano do " + $latest.version)
  }
  Write-Check $true 'ok'
  # aktualizator tez moze sie zmienic
  # (plik tymczasowy + sprawdzenie skladni, zeby uszkodzony plik nigdy nie zastapil dzialajacego)
  try {
    $me = Join-Path $Dir 'aktualizuj.ps1'
    $nw = Join-Path $Dir 'aktualizuj.nowy.ps1'
    Invoke-WebRequest -Uri "$Base/aktualizuj.ps1" -OutFile $nw -UseBasicParsing -TimeoutSec 60
    $errs = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($nw, [ref]$null, [ref]$errs)
    $ok = (-not $errs) -and ((Get-Item $nw).Length -gt 500) -and ((Get-Content $nw -TotalCount 1) -like '#*')
    if ($ok -and ((Get-FileHash $nw).Hash -ne (Get-FileHash $me).Hash)) { Move-Item $nw $me -Force; Write-Log 'zaktualizowano aktualizator' }
    if (Test-Path $nw) { Remove-Item $nw -Force }
  } catch {}
} catch {
  Write-Log ("BLAD " + $_.Exception.Message)
  Write-Check $false $_.Exception.Message
  exit 1
}
