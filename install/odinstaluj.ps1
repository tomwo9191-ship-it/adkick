# AdKick - odinstalowanie (Windows): usuwa zadanie aktualizacji i pliki.
# Wtyczke usun tez w przegladarce: chrome://extensions -> Usun.
foreach ($n in 'AdKick', 'CzystyOdtwarzacz') { Remove-Item (Join-Path $env:LOCALAPPDATA $n) -Recurse -Force -ErrorAction SilentlyContinue }
foreach ($t in 'AdKick - aktualizacja', 'Czysty Odtwarzacz - aktualizacja') { Unregister-ScheduledTask -TaskName $t -Confirm:$false -ErrorAction SilentlyContinue }
Write-Host 'Usunieto zadanie aktualizacji i pliki. Usun jeszcze wtyczke w chrome://extensions.' -ForegroundColor Green
