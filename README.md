# AdKick

Darmowa, otwarta wtyczka do Chrome, Edge i Firefoksa: blokuje reklamy i śledzenie, usuwa reklamy z YouTube
i przyspiesza ładowanie stron. **Instalacja i pliki: strona projektu na GitHub Pages** (link w opisie repozytorium).

## Jak to działa
- `extension/` – kod wtyczki (Manifest V3).
- `build/` – budowa: pobiera listy filtrów, zamienia je na reguły przeglądarki (declarativeNetRequest),
  generuje scriptlety (AdGuard Scriptlets) i reguły proceduralne (AdGuard ExtendedCss), sprawdza wynik.
- `build/lists/custom.txt` – własne poprawki (składnia uBlock Origin).
- `.github/workflows/build.yml` – GitHub Actions co 6 godzin buduje wtyczkę z najnowszych list
  i publikuje ją na GitHub Pages (`latest.json`, zip dla Chrome, podpisany .xpi dla Firefoksa).
- `install/` – instalator i aktualizator dla Windows (Chrome/Edge): co 3 godziny pobiera nową wersję i instaluje ją przy zamkniętej przeglądarce
  (podmiana plików pod działającą przeglądarką bywała niestabilna).

## Lokalnie
```
cd build
npm ci
node update.mjs --force      # wynik: ../dist/chrome i ../dist/firefox
```

## Firefox – podpis
Dodaj w repozytorium (Settings → Secrets and variables → Actions) sekrety `AMO_JWT_ISSUER` i `AMO_JWT_SECRET` (klucze API z addons.mozilla.org →
Developer Hub → Manage API Keys). Bez nich publikowana jest tylko wersja niepodpisana (do testów).

## Licencja
GPL-3.0-or-later (wymagana przez użyte biblioteki AdGuard). Listy filtrów – patrz `NOTICE`.
