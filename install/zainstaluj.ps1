# AdKick - instalacja dla Chrome / Edge / Brave / Opera (Windows 10/11)
# Uruchom w PowerShell:  irm __PAGES__/zainstaluj.ps1 | iex
# Co robi: pobiera wtyczke do %LOCALAPPDATA%\AdKick\wtyczka, dodaje zadanie w Harmonogramie zadan,
# ktore co 3 godziny pobiera nowa wersje i instaluje ja przy zamknietej przegladarce.
# Odinstalowanie: irm __PAGES__/odinstaluj.ps1 | iex
param([string]$Folder = '')  # opcjonalnie: wlasny folder wtyczki, np. -Folder "$HOME\Desktop\AdKick"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # bez paska postepu pobieranie w PowerShell 5.1 jest wielokrotnie szybsze
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Base = '__PAGES__'
$Dir = Join-Path $env:LOCALAPPDATA 'AdKick'
$Ext = Join-Path $Dir 'wtyczka'
$Task = 'AdKick - aktualizacja'
# Przejscie ze starej nazwy (Czysty Odtwarzacz): wtyczka zostaje w dotychczasowym folderze - przegladarka
# wczytuje ja z tej sciezki, wiec jej przeniesienie wymagaloby ponownego "Zaladuj rozpakowane".
$OldDir = Join-Path $env:LOCALAPPDATA 'CzystyOdtwarzacz'
$OldTask = 'Czysty Odtwarzacz - aktualizacja'
if (-not $Folder -and (Test-Path $OldDir)) {
  $of = Join-Path $OldDir 'folder.txt'
  if (Test-Path $of) { $Folder = (Get-Content $of -Raw).Trim() }
  elseif (Test-Path (Join-Path $OldDir 'wtyczka\manifest.json')) { $Folder = Join-Path $OldDir 'wtyczka' }
}
Unregister-ScheduledTask -TaskName $OldTask -Confirm:$false -ErrorAction SilentlyContinue
if (Test-Path $OldDir) { Get-ChildItem $OldDir -Exclude 'wtyczka' | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue }
if ($Folder) { $Ext = $Folder }

Write-Host ''
Write-Host 'AdKick - instalacja' -ForegroundColor Yellow
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Set-Content -Path (Join-Path $Dir 'adres.txt') -Value $Base -Encoding ASCII
if ($Folder) { [IO.File]::WriteAllText((Join-Path $Dir 'folder.txt'), $Folder) } elseif (Test-Path (Join-Path $Dir 'folder.txt')) { Remove-Item (Join-Path $Dir 'folder.txt') }
Invoke-WebRequest "$Base/aktualizuj.ps1" -OutFile (Join-Path $Dir 'aktualizuj.ps1') -UseBasicParsing

Write-Host 'Pobieram najnowsza wersje...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Dir 'aktualizuj.ps1') -Teraz
if (-not (Test-Path (Join-Path $Ext 'manifest.json'))) { throw "Nie udalo sie pobrac wtyczki. Szczegoly: $Dir\aktualizacje.log" }

# Automatyczne aktualizacje: co 3 godziny i po zalogowaniu (bez okna)
$arg = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Dir\aktualizuj.ps1`""
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless $env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe $arg"  # samo -WindowStyle Hidden miga oknem terminala
$t1 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(10) -RepetitionInterval (New-TimeSpan -Hours 3)
$t2 = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$set = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 175) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $Task -Description 'Pobiera nowe wersje wtyczki AdKick' -Action $action -Trigger @($t1, $t2) -Settings $set -Force | Out-Null

Set-Clipboard -Value $Ext
Write-Host ''
Write-Host 'Gotowe. Zostal jeden krok w przegladarce (tylko raz):' -ForegroundColor Green
Write-Host '  1. Otworz strone rozszerzen:  chrome://extensions  (Edge: edge://extensions)'
Write-Host '  2. Wlacz "Tryb dewelopera" (przelacznik w rogu strony)'
Write-Host '  3. Kliknij "Zaladuj rozpakowane" i wklej sciezke (jest juz w schowku, Ctrl+V):'
Write-Host "     $Ext" -ForegroundColor Cyan
Write-Host '  4. Przypnij ikone wtyczki przy pasku adresu.'
Write-Host 'Dalej wtyczka aktualizuje sie sama (nowa wersja dziala po ponownym uruchomieniu przegladarki).'
try { Start-Process 'chrome.exe' 'chrome://extensions' } catch { try { Start-Process 'msedge.exe' 'edge://extensions' } catch {} }
Start-Process explorer.exe $Dir
