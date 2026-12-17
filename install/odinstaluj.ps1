# Czysty Odtwarzacz - odinstalowanie (Windows): usuwa zadanie aktualizacji i pliki.
# Wtyczke usun tez w przegladarce: chrome://extensions -> Usun.
$Dir = Join-Path $env:LOCALAPPDATA 'CzystyOdtwarzacz'
Unregister-ScheduledTask -TaskName 'Czysty Odtwarzacz - aktualizacja' -Confirm:$false -ErrorAction SilentlyContinue
Remove-Item $Dir -Recurse -Force -ErrorAction SilentlyContinue
Write-Host 'Usunieto zadanie aktualizacji i pliki. Usun jeszcze wtyczke w chrome://extensions.' -ForegroundColor Green
