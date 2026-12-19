// Strażnicy regresji: każdy naprawiony kiedyś problem ma tu kontrolę, która nie pozwoli opublikować
// wersji, w której wrócił. Uruchamiane w bramce CI (ci-test.mjs gate) na zbudowanej wtyczce.
//   node guards.mjs <katalog_wtyczki>
import fs from "node:fs";
import path from "node:path";

export function runGuards(dir) {
  const rd = (f) => { try { return fs.readFileSync(path.join(dir, f), "utf8"); } catch (_) { return ""; } };
  const man = JSON.parse(rd("manifest.json") || "{}");
  const fails = [];
  const check = (ok, msg) => { if (!ok) fails.push(msg); };

  // 2.7: tysiące wzorców domen w content_scripts.matches → proces Chrome rósł do kilku GB i padał przy wczytaniu wtyczki
  for (const cs of man.content_scripts || []) {
    check((cs.matches || []).length <= 30, `content_scripts.matches ma ${(cs.matches || []).length} wzorców (awaria Chrome OOM, wersja 2.7) – użyj <all_urls> + include_globs`);
    check((cs.include_globs || []).length <= 3000, "content_scripts.include_globs > 3000");
  }
  // 3.2: niepoprawna statyczna reguła regex = wtyczka w ogóle się nie wczytuje; regex tylko dynamicznie
  for (const r of man.declarative_net_request?.rule_resources || []) {
    const t = rd(r.path);
    check(!/"regexFilter"/.test(t), `statyczny zestaw ${r.id} zawiera regexFilter (wtyczka może się nie wczytać) – regex tylko dynamicznie`);
  }
  // 2.8: ExtendedCss v2 wymaga {styleSheet}, nie {cssText} – reguły proceduralne po cichu nie działały
  check(!/new ExtendedCss\(\{\s*cssText/.test(rd("background.js")), "ExtendedCss z {cssText} (reguły proceduralne nie działają, wersja 2.8)");
  // 3.7: wstępne renderowanie (prerender) przy najechaniu kursorem → zacięcia przewijania na kilka sekund
  const speed = rd("speed.js");
  check(!/prerender\s*:\s*\[/.test(speed), "speed.js włącza prerender w Speculation Rules (zacięcia przy przewijaniu, wersja 3.7)");
  // 3.7: przegląd całej strony po każdej zmianie DOM → zacięcia na długich/zmiennych stronach
  check(!/setTimeout\(\(\)\s*=>\s*\{\s*t\s*=\s*0;\s*sweep\(\)/.test(speed), "speed.js: pełny przegląd strony po każdej zmianie (zacięcia, wersja 3.7)");
  check(/guard\("labels"\)/.test(speed), "speed.js bez strażnika wydajności (samowyłączanie przy zacięciach)");
  // 3.7: owinięty Node.prototype.appendChild → błędy strony YouTube przypisywane wtyczce (chrome://extensions → Błędy)
  const main = rd("scriptlets/main.js");
  if (/function trustedPreventDomBypass\(/.test(main)) {
    const fn = main.slice(main.indexOf("function trustedPreventDomBypass("), main.indexOf("function trustedPreventDomBypass(") + 4000);
    check(/adkick\.domBypass/.test(fn) && !/proxyApplyFn\(methodPath/.test(fn), "trusted-prevent-dom-bypass owija metodę DOM (błąd 'Blocked script execution' przypisany wtyczce, wersja 3.7)");
  }
  // 3.7.1: odczyt stylów strony co 300 ms (wpfast) / innerText odtwarzaczy co 150 ms (speed) = stałe przeliczanie strony
  check(!/setInterval\(unlock/.test(rd("wpfast.js")), "wpfast.js sprawdza blokadę przewijania w pętli co 300 ms (wersja 3.7.1)");
  check(!/\}, 150\);/.test(speed), "speed.js: pętla odtwarzaczy WP co 150 ms (wersja 3.7.1)");
  // 3.8.2: film sam się pauzował po kliknięciu – (a) własny mechanizm wariantów/przeładowań gryzł się z filtrem uBO,
  // (b) okienko anty-adblock "bka" woła ytd-player.pause()
  const inj2 = rd("inject.js");
  check(!/Array\.prototype\.push\s*=/.test(inj2), "inject.js podmienia Array.prototype.push (przeładowania na sygnał 104/105 – film staje, wersja 3.8.2)");
  check(/\(fresh\(\) \|\| bka\(\)\)/.test(inj2), "inject.js: pauza od okienka anty-adblock ignorowana tylko ze znacznikiem – po ponowieniu film sam się pauzuje (wersja 3.8.5)");
  // 3.8.4: pętla 105 bajtów przy starcie – parametr tylko dla ponowienia filmu bez danych (na stałe = filmy stoją)
  check(/yt-reload stall/.test(inj2) && /starved\(v\.videoId\)/.test(inj2) && /RETRY = "eAFgAQ"/.test(inj2) && /n >= 2/.test(inj2), "inject.js bez ponowienia zawieszonego startu filmu (wersja 3.8.4)");
  check(!/delete v\.streamingData/.test(inj2) && !/clientScreen\s*[:=]\s*["']?CHANNEL["']/.test(inj2), "inject.js usuwa streamingData albo używa wariantu CHANNEL (film stoi >15 s, wersja 3.8.4)");
  check(/bkaEnforcement|yt-bka-pause-ignored/.test(inj2), "inject.js bez ignorowania pauzy od okienka anty-adblock (wersja 3.8.2)");
  // 3.8.3: stały pomiar startu i samodostrajanie (kopnięcie zawieszonego startu, AV1 → VP9 przy gubieniu klatek)
  check(/ytx_q/.test(inj2) && /ytx_av1auto/.test(inj2), "inject.js bez pomiaru jakości i samodostrajania (wersja 3.8.3)");
  // 3.8.1: reklamy migały przez pierwsze sekundy – ukrywanie musi działać od pierwszej klatki
  const csAll = (man.content_scripts || []);
  check(csAll.some((c) => (c.css || []).includes("generic-static.css") && (c.matches || []).includes("<all_urls>")), "manifest: brak statycznego CSS ogólnego (generic-static.css) – reklamy migają na starcie (wersja 3.8.1)");
  check(csAll.some((c) => (c.css || []).includes("yt-static.css")), "manifest: brak statycznego CSS YouTube (yt-static.css) – reklamy migają na starcie (wersja 3.8.1)");
  check(!/reason === "installed"\) \{\s*await forgetAll\(\)/.test(rd("background.js")), "background.js czyści pamięć CSS stron przy każdej aktualizacji – reklamy migają po aktualizacji (wersja 3.8.1)");
  check(!/DOMContentLoaded", startScan/.test(rd("cosmetic.js")), "cosmetic.js zaczyna skanowanie dopiero po DOMContentLoaded – reklamy migają (wersja 3.8.1)");
  check(/ytd-popup-container/.test(rd("content.js")) && /enforcement-message-view-model/.test(rd("styles.css")), "YouTube: okienko anty-adblock bez natychmiastowego ukrycia (wersja 3.8.1)");
  // 3.8: odchudzanie – usypianie kart (bez nowych uprawnień!), zaślepki osadzonych filmów, AV1 bez sprzętu
  const bg = rd("background.js");
  check(/chrome\.tabs\.discard/.test(bg) && /dirty/.test(bg) && /t\.audible/.test(bg) && /t\.pinned/.test(bg), "background.js: usypianie kart bez zabezpieczeń (aktywna/przypięta/dźwięk/wpisany tekst) (wersja 3.8)");
  check(!(man.permissions || []).includes("tabs"), "manifest: uprawnienie 'tabs' – Chrome wyłączy wtyczkę do ponownej zgody (wersja 3.8)");
  check(/srcdoc/.test(speed) && /userActivation/.test(speed), "speed.js bez zaślepek osadzonych filmów YouTube (wersja 3.8)");
  check(/ytx_av1/.test(rd("inject.js")) && /powerEfficient/.test(rd("inject.js")), "inject.js bez wyboru kodeka bez AV1 na słabym sprzęcie (wersja 3.8)");
  // 3.7.1: listy okien zgód (uBO "Cookie notices" + polskie RODO) muszą być w budowie – ich reguła dla WP klika "Ustawienia zaawansowane"
  const iso = rd("scriptlets/isolated.js");
  if (iso) check(/holding\.wp\.pl/.test(iso), "brak reguł list okien zgód (uBO annoyances-cookies) w scriptletach (wersja 3.7.1)");
  // 3.7: zapamiętany zapasowy wariant zapytania YouTube musi wygasać (wariant 1 na stałe = przewijanie filmu 4–13 s)
  const inj = rd("inject.js");
  // (3.8.4: wariant w ogóle nie jest już zapamiętywany)
  check(!/ytx_variant/.test(inj), "inject.js zapamiętuje wariant zapytania YouTube (wersja 3.7/3.8.4)");
  // 3.11: YouTube pamięta jakość przez rok – zapisane 4K = przeskoki do 4 s; wtyczka ma ograniczać, nigdy wymuszać w trakcie filmu
  check(/yt-player-quality/.test(inj), "inject.js bez ograniczania zapisanej jakości YouTube (wersja 3.11)");
  check(!/removeItem\(KEY\)|ytx_pqslow/.test(inj), "inject.js może oddać wybór jakości automatowi – minimum to Full HD (wersja 3.14)");
  check(/yt-player-bandwidth/.test(inj) && /FLOOR/.test(inj), "inject.js bez pomiaru startowego – na nowym komputerze pierwsze 20 s filmu w 480p (wersja 3.14)");
  check(!/\.setPlaybackQuality(Range)?\(/.test(inj), "inject.js wymusza jakość w trakcie filmu – powoduje buforowanie (wersja 2.9/3.11)");
  // 3.7: samonaprawa zatrzymania filmu po przewinięciu
  check(/seekfix/.test(inj) && /playVideo\(\)/.test(inj), "inject.js bez samonaprawy pauzy po przewinięciu filmu (wersja 3.7)");
  // 3.4/3.6: WP – reklamy w siatce i blokady
  const wp = rd("wp.css");
  check(/\.wp-native-regular-teaser/.test(wp), "wp.css bez ukrywania reklam natywnych WP (wersja 3.6.1)");
  check(/\.exit-popup/.test(wp), "wp.css bez ukrywania okna 'Zanim wyjdziesz' (wersja 3.6)");
  check(/Ustawienia zaawansowane/.test(rd("wpfast.js")) && !/Akceptuję/.test(rd("wpfast.js").replace(/\/\/.*$/gm, "")), "wpfast.js: brak obsługi okna zgód WP albo klika Akceptuję (wersja 3.7.1)");
  check(/scrollLockTimeout/.test(rd("wpadv.js")), "wpadv.js bez neutralizacji blokady przewijania WP (wersja 3.5)");
  // 3.4: YouTube bez miniodtwarzacza
  check(/miniplayer-is-active/.test(rd("content.js")), "content.js bez zamykania miniodtwarzacza YouTube (wersja 3.4)");
  check(/ytd-consent-bump-v2-lightbox/.test(rd("content.js")), "content.js bez obsługi okna zgody YouTube, które co 100 ms pauzuje film (wersja 3.7)");
  // 3.9: reguły dla portali – etykieta Agory oznacza też "subskrypcja", a .zpr_screening na se.pl to cała strona
  const hosts = JSON.parse(rd("cosmetic-hosts.json") || "{}");
  if (Object.keys(hosts).length) {
    check(!(hosts["se.pl"] || []).includes(".zpr_screening"), "se.pl: reguła .zpr_screening ukrywa całą stronę (wersja 3.9)");
    check(!(hosts["gazeta.pl"] || []).some((x) => /:has\(\.tile__signature--partner-name\)$/.test(x)), "gazeta.pl: ukrywane są też artykuły z subskrypcji (wersja 3.9)");
    check((hosts["onet.pl"] || []).some((x) => /SponsoringLabel/.test(x)), "onet.pl: brak ukrywania materiałów promocyjnych (wersja 3.9)");
  }
  // 3.10: reklamy WP pierwszej wizyty (plansza, baner nad nagłówkiem, tapeta) – domyślna odmowa w CSS, bez skryptów i procesu w tle
  check(/body > div\[class\][^{]*:not\(\[data-adk-ok\]\)/.test(wp) && /body > img\[class\]/.test(wp) && /\.wp-header-panel > div\[class\]/.test(wp), "wp.css bez domyślnej odmowy dla nieznanych bloków – plansza/baner WP widoczne na starcie (wersja 3.10)");
  check(csAll.some((c) => (c.css || []).includes("site-static/wp.pl.css")) && csAll.some((c) => (c.css || []).includes("site-static/onet.pl.css")), "manifest: brak reguł wbudowanych dla popularnych stron (site-static) – reklamy migają, gdy proces w tle śpi (wersja 3.10)");
  check(/get\(\{ paused: \[\], off: false \}\)/.test(rd("cosmetic.js")), "cosmetic.js: strażnicy reklam czekają na proces w tle (wersja 3.10)");
  check(/requestAnimationFrame\(fastAdded\)/.test(speed), "speed.js: etykiety Reklama sprawdzane dopiero w wolnej chwili (wersja 3.10)");
  // 3.11: reguły "www.<strona>" nie mogą trafić na poddomeny (3.10: puste artykuły na kobieta.wp.pl, informacje.wp.pl…)
  const wide = rd("site-static/wp.pl.css");
  check(!/body > div\[class\*=" "\]:not\(\[id\]\)/.test(wide), "site-static/wp.pl.css: reguła tylko dla www.wp.pl działa na poddomenach i chowa artykuły (wersja 3.11)");
  // 3.11: wtyczka nie klika linków prowadzących na inne strony (wp.pl samo otwierało artykuł ze słowem "zamknij")
  check(/const SKIPTXT = \/\^/.test(speed) && !/safe = btn[^\n]*site\(new URL/.test(speed), "speed.js może kliknąć zwykły artykuł na wp.pl (wersja 3.11)");
  // 3.12: oderwane requestIdleCallback rzuca w Firefoksie błąd i zatrzymywało całe ukrywanie reklam
  check(!/self\.requestIdleCallback/.test(rd("cosmetic.js") + speed), "cosmetic.js/speed.js: self.requestIdleCallback nie działa w Firefoksie (wersja 3.12)");
  // 3.13: ręczne ukrywanie nie może zrobić białej strony; okno "Wyłącz adblocka" na WP nie może korzystać z wyjątku po kliknięciu
  check(/const main = /.test(rd("guard.js")) && csAll.some((c) => (c.js || []).join() === "guard.js,cosmetic.js") && /G\.main\(cur\)/.test(rd("picker.js")), "ręczne ukrywanie bez ochrony głównej treści strony (wersja 3.13)");
  check(/data-adk-wall/.test(rd("wpfast.js")) && /data-adk-wall/.test(wp), "okno 'Wyłącz adblocka' na WP nie jest rozpoznawane (wersja 3.13)");
  // 3.9: ręczne ukrywanie elementów
  check(/adkPicker/.test(rd("picker.js")) && /__adkUserCss/.test(rd("cosmetic.js")) && /picker\.js/.test(rd("popup.js")), "brak ręcznego ukrywania elementów (wersja 3.9)");
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1"))) {
  const f = runGuards(process.argv[2] || "../extension");
  if (f.length) { console.log("Strażnicy regresji NIEUDANI:\n - " + f.join("\n - ")); process.exit(1); }
  console.log("Strażnicy regresji: OK");
}
