// Kontekst strony. Zero dodatkowych opóźnień: nie klonujemy i nie przepisujemy odpowiedzi sieciowych,
// tylko usuwamy klucze reklam z już sparsowanego obiektu.
(() => {
  // już działa w tej karcie (np. wstrzyknięty ponownie po aktualizacji wtyczki)
  const MARK = Symbol.for("ytx.inject");
  if (window[MARK]) { try { delete window.__ytxRules; } catch (_) {} return; }
  try { Object.defineProperty(window, MARK, { value: 1 }); } catch (_) {}
  const OFF = (localStorage.getItem("ytx_off") || "").split(",");
  const off = (k) => OFF.includes(k);
  // Reguły z list uBO (yt-rules.js, odświeżane codziennie) + stałe reguły własne – działa nawet gdy pliku brak.
  const R = window.__ytxRules || {};
  try { delete window.__ytxRules; } catch (_) {}
  const AD_KEYS = [...new Set(["adPlacements", "playerAds", "adSlots", "adBreakHeartbeatParams", ...(R.keys || [])])];
  const PATHS = (R.paths || []).map((p) => p.split("."));
  const URLS = ["/youtubei/v1/player", "/youtubei/v1/next", "/youtubei/v1/reel", "pbj=1", "watch?", ...(R.urls || [])];
  // Licznik zdrowia (okienko wtyczki): ile reklam usunięto dziś z odpowiedzi YouTube
  let removed = 0, saveT = 0;
  const hit = () => {
    removed++;
    if (saveT) return;
    saveT = setTimeout(() => {
      saveT = 0;
      try {
        const d = new Date().toISOString().slice(0, 10);
        let h = JSON.parse(localStorage.getItem("ytx_health") || "{}");
        if (h.d !== d) h = { d, strip: 0, ads: 0, skip: 0 };
        h.strip += removed; removed = 0;
        localStorage.setItem("ytx_health", JSON.stringify(h));
      } catch (_) {}
    }, 2000);
  };
  // Ścieżki w składni uBO: "a.b.[-].c.d" = usuń z tablicy b elementy, które mają c.d (np. reklamy w Shorts)
  const has = (o, parts, i) => { for (; i < parts.length; i++) { if (!o || typeof o !== "object" || !(parts[i] in o)) return false; o = o[parts[i]]; } return !!o; };
  const prune = (o, parts, i = 0) => {
    if (!o || typeof o !== "object") return;
    const p = parts[i];
    if (p === "[-]") { if (Array.isArray(o)) for (let j = o.length - 1; j >= 0; j--) if (has(o[j], parts, i + 1)) { o.splice(j, 1); hit(); } return; }
    if (p === "[]" || p === "*") { for (const k of Object.keys(o)) prune(o[k], parts, i + 1); return; }
    if (i === parts.length - 1) { if (p in o) { delete o[p]; hit(); } return; }
    prune(o[p], parts, i + 1);
  };
  // Wcześniejsze połączenie z serwerem wideo (googlevideo) – oszczędza 100–300 ms przy starcie
  const seen = new Set();
  const warm = (o) => {
    if (off("warm")) return;
    try {
      const f = (o.streamingData?.adaptiveFormats || o.streamingData?.formats || [])[0];
      const u = f?.url || new URLSearchParams(f?.signatureCipher || "").get("url");
      if (!u) return;
      const h = new URL(u).origin;
      if (seen.has(h)) return;
      seen.add(h);
      const l = document.createElement("link");
      l.rel = "preconnect"; l.href = h; l.crossOrigin = "";
      (document.head || document.documentElement).appendChild(l);
    } catch (_) {}
  };
  const strip = (o) => {
    if (Array.isArray(o)) { o.forEach(strip); return o; }
    if (o && typeof o === "object") {
      for (const k of AD_KEYS) if (k in o) { delete o[k]; hit(); }
      for (const p of PATHS) prune(o, p);
      if (o.streamingData) warm(o);
      if (o.playerResponse) strip(o.playerResponse);
      if (o.response && typeof o.response === "object") strip(o.response);
    }
    return o;
  };
  // Kafelki reklam w siatkach (strona główna, wyniki wyszukiwania, panel obok filmu): usuwamy je z danych,
  // zanim YouTube ułoży siatkę. Samo ukrycie (CSS) zostawiało białe dziury, bo reklama zajmowała miejsce w rzędzie.
  const isAdItem = (x) => !!(x && typeof x === "object" && (x.adSlotRenderer || x.richItemRenderer?.content?.adSlotRenderer
    || x.promotedSparklesWebRenderer || x.searchPyvRenderer || x.promotedVideoRenderer || x.compactPromotedVideoRenderer));
  const dropAds = (o, d = 0) => {
    if (!o || typeof o !== "object" || d > 60) return o;
    if (Array.isArray(o)) {
      for (let j = o.length - 1; j >= 0; j--) { if (isAdItem(o[j])) { o.splice(j, 1); hit(); } else dropAds(o[j], d + 1); }
      return o;
    }
    for (const k in o) { const v = o[k]; if (v && typeof v === "object") dropAds(v, d + 1); }
    return o;
  };
  const GRID_URLS = ["/youtubei/v1/browse", "/youtubei/v1/next", "/youtubei/v1/search", "/youtubei/v1/guide"];

  // 0) Jakość filmu bez zbędnego czekania (3.11, zmierzone w Chrome, te same filmy na przemian).
  //    YouTube pamięta ostatnio wybraną jakość przez rok (localStorage "yt-player-quality") i stosuje ją do KAŻDEGO
  //    filmu. Wersje sprzed 2.9 wymuszały najwyższą – zostało zapisane 2160p, więc każdy przeskok na pasku pobierał
  //    do 26 MB: 0,4–4 s zamiast 0,1–0,4 s w 1080p.
  //    3.14, życzenie użytkownika: KAŻDY film co najmniej w Full HD. Zawsze ustawiamy tyle, ile pokaże ekran (1080p, na
  //    większych ekranach 1440p); wtyczka nigdy nie schodzi niżej – ani przy wolnym łączu, ani na słabym komputerze
  //    (tam zmieniamy kodek, sekcja 6). Ręczny wybór innej jakości działa do końca bieżącego filmu.
  //    Bez wywołań odtwarzacza (setPlaybackQualityRange w trakcie filmu samo powodowało buforowanie). Wyłączenie: ytx_off=quality.
  if (!off("quality")) {
    const KEY = "yt-player-quality";
    const max = Math.min(screen.width, screen.height) * (devicePixelRatio || 1) >= 1400 ? 1440 : 1080;
    // Pierwsze sekundy filmu YouTube dobiera wg zmierzonej prędkości łącza. Na nowym komputerze pomiaru nie ma i mimo
    // wybranego 1080p przez 17–20 s leciało 480p (zmierzone); przy znanej prędkości 1080p jest od pierwszej klatki.
    // Dlatego brakujący albo zaniżony pomiar podnosimy do 12 Mb/s (tyle wystarcza na 1080p60).
    const BW = "yt-player-bandwidth", FLOOR = 1.5e6;
    const tuneBandwidth = () => {
      try {
        let o = null, d = null;
        try { o = JSON.parse(localStorage.getItem(BW)); d = JSON.parse(o.data); } catch (_) {}
        const t = Date.now(), live = d && +o.expiration > t;
        if (live && +d.byterate >= FLOOR) { localStorage.removeItem("ytx_bw"); return; }
        if (live) localStorage.setItem("ytx_bw", Math.round(+d.byterate || 0)); // prawdziwy pomiar – do raportu
        localStorage.setItem(BW, JSON.stringify({ data: JSON.stringify({ delay: 0.05, stall: 0, init: t, interruptions: [], ...(live ? d : {}), byterate: FLOOR }), expiration: live ? o.expiration : t + 30 * 864e5, creation: live ? o.creation : t }));
      } catch (_) {}
    };
    const tuneQuality = () => {
      tuneBandwidth();
      try {
        let q = 0;
        try { q = +JSON.parse(JSON.parse(localStorage.getItem(KEY)).data).quality || 0; } catch (_) {}
        if (q === max) return;
        const t = Date.now();
        localStorage.setItem(KEY, JSON.stringify({ data: JSON.stringify({ quality: max, previousQuality: max }), expiration: t + 30 * 864e5, creation: t }));
      } catch (_) {}
    };
    tuneQuality();
    document.addEventListener("yt-navigate-start", tuneQuality, true);
    // Pomiar przeskoków u Ciebie: od kliknięcia w pasek do obrazu (okienko wtyczki i raport)
    let sk = 0;
    document.addEventListener("seeking", (e) => { const v = e.target; if (v.tagName === "VIDEO" && !v.paused && !document.hidden && v.closest?.("#movie_player")) sk = performance.now(); }, true);
    document.addEventListener("seeked", (e) => {
      if (!sk || e.target.tagName !== "VIDEO") return;
      const ms = Math.round(performance.now() - sk); sk = 0;
      if (ms < 60) return; // było już pobrane
      performance.mark("yt-seek " + ms);
      try { const h = JSON.parse(localStorage.getItem("ytx_seek") || "[]"); localStorage.setItem("ytx_seek", JSON.stringify(h.concat(ms).slice(-40))); } catch (_) {}
    }, true);
  }

  // 1) Pierwsze załadowanie strony (dane wbudowane w HTML)
  let initial;
  try {
    Object.defineProperty(window, "ytInitialPlayerResponse", {
      configurable: true,
      get: () => initial,
      set: (v) => {
        performance.mark("yt-initial-response");
        initial = off("init") ? v : strip(v);
        performance.mark("yt-initial-stripped");
      },
    });
  } catch (_) {}
  let initialData;
  try {
    Object.defineProperty(window, "ytInitialData", {
      configurable: true,
      get: () => initialData,
      set: (v) => { initialData = off("grid") ? v : dropAds(v); },
    });
  } catch (_) {}

  // 2) Nawigacja wewnątrz YouTube: YouTube robi fetch(...).json() – czyścimy wynik po sparsowaniu
  const origJson = Response.prototype.json;
  Response.prototype.json = function () {
    const p = origJson.call(this);
    const u = this.url;
    if (off("json") || !u) return p;
    const grid = !off("grid") && GRID_URLS.some((x) => u.includes(x));
    if (URLS.some((x) => u.includes(x))) return p.then((o) => (grid ? dropAds(strip(o)) : strip(o)));
    return grid ? p.then(dropAds) : p;
  };

  // 3) Dane parsowane przez JSON.parse (np. wbudowane w stronę)
  const origParse = JSON.parse;
  JSON.parse = function (text, reviver) {
    const r = origParse.call(this, text, reviver);
    if (!off("parse") && r && typeof r === "object" && (Array.isArray(r) || "playerResponse" in r || "entries" in r || AD_KEYS.some((k) => k in r))) strip(r);
    // odpowiedzi YouTube (strona główna, doładowanie przy przewijaniu, wyszukiwanie) czytane przez text()+JSON.parse
    if (!off("grid") && r && typeof r === "object" && r.responseContext && (r.contents || r.onResponseReceivedActions || r.onResponseReceivedCommands || r.onResponseReceivedEndpoints)) dropAds(r);
    return r;
  };

  // 4) Zawieszony start filmu: kółko na czarnym ekranie (zmierzone w Chrome, 3.8.4).
  //    Na zapytanie o strumień serwer odsyła czasem 105 bajtów zamiast filmu ("pobierz dane filmu od nowa").
  //    Odtwarzacz sam ponawia /player po ~0,7 s i często znów dostaje 105 bajtów – tak nawet 5 razy i więcej,
  //    każda runda to ponad sekunda czarnego ekranu. Ponowne /player dla filmu, który jest już w odtwarzaczu i nie
  //    ma żadnych danych, dostaje więc parametr z filtrów uBlock Origin: "eAFgAQ" przerywa pętlę za pierwszym razem.
  //    Sprawdzone gorsze: "oAEBogYBLg" (często kolejne 105 bajtów), clientScreen CHANNEL (>15 s), parametr na stałe
  //    w każdym zapytaniu (nie zapobiega, 1 film stał >20 s), ponowienie bez parametru (2 z 5 stały >20 s).
  //    Wyłączenie: ytx_off=screen.
  const origStr = JSON.stringify;
  const RETRY = "eAFgAQ";
  let lastTry = 0; // ostatnie wczytanie albo ponowienie filmu
  const starved = (id) => {
    const p = document.getElementById("movie_player"), v = p && p.querySelector("video");
    return !!v && v.readyState === 0 && location.pathname === "/watch" && p.getVideoData?.()?.video_id === id;
  };
  JSON.stringify = function (v, ...rest) {
    try {
      if (v && typeof v === "object" && v.videoId && v.context?.client?.clientName === "WEB" && v.playbackContext?.contentPlaybackContext
        && !off("screen") && starved(v.videoId)) {
        v.params = RETRY; lastTry = performance.now();
        performance.mark("yt-retry-param");
      }
    } catch (_) {}
    return origStr.call(this, v, ...rest);
  };
  // Zapas, gdy odtwarzacz sam nie ponawia: 2,5 s bez danych od ostatniego wczytania/ponowienia (albo 6 s od pierwszego)
  // → wczytaj film jeszcze raz (najwyżej 2 razy).
  // Gdy 4 ostatnie takie ponowienia nie pomogły, mechanizm wyłącza się na 7 dni.
  if (!off("screen")) {
    const readQ = () => { try { return origParse(localStorage.getItem("ytx_q") || "{}"); } catch (_) { return {}; } };
    const isMain = (t) => t && t.tagName === "VIDEO" && t.closest && t.closest("#movie_player");
    const tries = new Map(); // id filmu → liczba ponowień
    let loadAt = 0, retryAt = 0;
    // wynik ponowienia: ms do obrazu albo 99999, gdy film nie ruszył (przeszedłeś do innego)
    const result = (ms) => {
      retryAt = 0;
      const q = readQ();
      q.r = (Array.isArray(q.r) ? q.r : []).concat(ms).slice(-8);
      if (q.r.length >= 4 && q.r.slice(-4).every((x) => x > 6000)) { q.roff = Date.now(); q.r = []; }
      try { localStorage.setItem("ytx_q", origStr(q)); } catch (_) {}
      if (ms > 6000) return;
      try {
        const d = new Date().toISOString().slice(0, 10);
        let h = origParse(localStorage.getItem("ytx_health") || "{}");
        if (h.d !== d) h = { d, strip: 0, ads: 0, skip: 0 };
        h.kick = (h.kick || 0) + 1;
        localStorage.setItem("ytx_health", origStr(h));
      } catch (_) {}
    };
    document.addEventListener("loadstart", (e) => { if (isMain(e.target)) { lastTry = performance.now(); loadAt = loadAt || lastTry; } }, true);
    document.addEventListener("yt-navigate-start", () => { loadAt = 0; if (retryAt) result(99999); });
    document.addEventListener("playing", (e) => { if (retryAt && isMain(e.target)) result(Math.round(performance.now() - retryAt)); }, true);
    setInterval(() => {
      if (!loadAt) return;
      if (document.hidden || location.pathname !== "/watch") { loadAt = lastTry = performance.now(); return; }
      const p = document.getElementById("movie_player"), v = p && p.querySelector("video");
      if (!v || typeof p.getPlayerState !== "function") return;
      if (v.readyState > 0) { loadAt = 0; return; }
      const id = new URLSearchParams(location.search).get("v") || "", n = tries.get(id) || 0;
      // stan 3 = buforuje (nie: zatrzymany, czeka na kliknięcie)
      if ((performance.now() - lastTry < 2500 && performance.now() - loadAt < 6000) || p.getPlayerState() !== 3 || p.classList.contains("ad-showing")) return;
      loadAt = 0;
      const r = p.getPlayerResponse?.();
      if (!id || n >= 2 || p.getVideoData?.()?.video_id !== id || r?.playabilityStatus?.status !== "OK") return;
      const q = readQ();
      if (q.roff && Date.now() - q.roff < 7 * 864e5) return;
      tries.set(id, n + 1);
      retryAt = retryAt || performance.now();
      performance.mark("yt-reload stall " + (n + 1));
      try { p.loadVideoById(id, Math.floor(p.getCurrentTime?.() || 0) || +r.playerConfig?.playbackStartConfig?.startSeconds || 0); } catch (_) {}
    }, 200);
  }

  // 5) Samonaprawa po przewinięciu filmu (klik w pasek postępu, strzałki, rozdziały).
  //    YouTube przy przewijaniu sam robi pauza → przewinięcie → odtwarzanie. Gdy film grał, a po przewinięciu
  //    zostaje zatrzymany, choć go nie zatrzymałeś – wznawiamy. Gdy dane nie przychodzą: po 5 s ponawiamy
  //    przewinięcie, dłuższe zawieszenie przejmuje filtr uBO. Wyłączenie: ytx_off=seekfix.
  if (!off("seekfix")) {
    let intentAt = -1e9, playingAt = -1e9, seekAt = 0, wasPlaying = false, step = 0, selfSeek = false, down = false;
    const now = () => performance.now();
    const intent = () => { intentAt = now(); };
    // Twoje zatrzymanie: spacja / K / klawisze multimedialne / klik w obraz filmu albo przycisk odtwarzania
    addEventListener("keydown", (e) => {
      if (e.code === "Space" || e.key === "k" || e.key === "K" || /^Media(PlayPause|Pause|Stop)$/.test(e.key)) intent();
    }, true);
    addEventListener("pointerdown", (e) => {
      down = true;
      const t = e.target;
      if (t && t.closest && t.closest(".ytp-play-button,.html5-video-container,.ytp-large-play-button,.ytp-cued-thumbnail-overlay,.ytp-miniplayer-play-button")) intent();
    }, true);
    addEventListener("pointerup", () => { down = false; }, true);
    addEventListener("pointercancel", () => { down = false; }, true);
    try { // pauza z systemu (słuchawki, klawiatura, Windows) idzie przez Media Session
      const ms = navigator.mediaSession, set = ms && ms.setActionHandler;
      if (set) ms.setActionHandler = function (a, h) { return set.call(this, a, h && /pause|stop|play/.test(a) ? function () { intent(); return h.apply(this, arguments); } : h); };
    } catch (_) {}
    const healBump = (k) => {
      try {
        const d = new Date().toISOString().slice(0, 10);
        let h = origParse(localStorage.getItem("ytx_health") || "{}");
        if (h.d !== d) h = { d, strip: 0, ads: 0, skip: 0 };
        h[k] = (h[k] || 0) + 1;
        localStorage.setItem("ytx_health", origStr(h));
      } catch (_) {}
    };
    document.addEventListener("timeupdate", (e) => { if (e.target.tagName === "VIDEO" && !e.target.paused) playingAt = now(); }, true);
    document.addEventListener("seeking", (e) => {
      if (e.target.tagName !== "VIDEO" || !location.pathname.startsWith("/watch")) return;
      if (selfSeek) { selfSeek = false; return; } // nasze ponowienie – licz dalej od pierwotnego przewinięcia
      seekAt = now(); step = 0;
      wasPlaying = seekAt - playingAt < 1500 && seekAt - intentAt > 1500; // grał i nie zatrzymałeś go tuż przed
    }, true);
    setInterval(() => {
      if (!seekAt) return;
      const p = document.getElementById("movie_player"), v = p && p.querySelector("video");
      if (!p || !v || typeof p.getPlayerState !== "function") return;
      const dt = now() - seekAt, st = p.getPlayerState();
      if (!wasPlaying || intentAt > seekAt || p.classList.contains("ad-showing") || dt > 40000) { seekAt = 0; return; }
      if (down || document.hidden) return; // przeciąganie suwaka / karta w tle – nie ruszamy
      if (!v.paused && v.readyState >= 3 && st === 1) { seekAt = 0; return; } // gra – wszystko dobrze
      if (st === 2 && v.paused && dt > 1200 && v.readyState >= 2) { // stoi na pauzie, której nie było
        seekAt = 0; performance.mark("yt-heal play"); healBump("heal");
        try { p.playVideo(); } catch (_) {}
        return;
      }
      if ((st === 3 || st === -1 || v.readyState < 3) && dt > 5000 && step === 0) { // brak danych – ponów przewinięcie
        step = 1; selfSeek = true; performance.mark("yt-heal seek"); healBump("heal");
        try { p.seekTo(Math.max(0, (p.getCurrentTime() || 0) - 0.2), true); } catch (_) {}
        return;
      }
      // (bez ponownego wczytywania filmu – przy prawdziwym zawieszeniu robi to filtr uBO; dwa mechanizmy naraz się gryzły)
    }, 250);
  }

  // 7) Okienko anty-adblock "bka" (auxiliaryUi.messageRenderers.bkaEnforcementMessageViewModel w odpowiedzi /player):
  //    zaraz po starcie filmu YouTube otwiera je (LOCKED_MODAL) i woła ytd-player.pause() – film "sam się pauzuje"
  //    po kliknięciu. Usunięcie polecenia z odpowiedzi blokuje start filmu (sprawdzone), więc zostawiamy je,
  //    a ignorujemy samą pauzę z ytd-player, gdy w bieżącej odpowiedzi jest to okienko. Twoje pauzy (klik, spacja)
  //    idą bezpośrednio do odtwarzacza, nie przez ytd-player.pause(). Okienko jest ukryte (styles.css, content.js).
  //    3.8.5: ponowienie z sekcji 4 (i przeładowanie z filtra uBO) podmienia odpowiedź na taką bez tego okienka, ale
  //    polecenie z pierwszej odpowiedzi i tak się wykonuje – film pauzował się 1–2 s po starcie (3 z 5 ponowionych).
  //    Dlatego przez 15 s od wczytania filmu ignorujemy każdą pauzę z ytd-player, o ile nie kliknąłeś ani nie
  //    nacisnąłeś klawisza już po rozpoczęciu wczytywania.
  //    Wyłączenie: ytx_off=bka.
  if (!off("bka")) {
    let startAt = -1e9, gestureAt = -1e9;
    document.addEventListener("loadstart", (e) => {
      if (e.target.tagName === "VIDEO" && e.target.closest && e.target.closest("#movie_player")) startAt = performance.now();
    }, true);
    for (const t of ["pointerdown", "keydown"]) addEventListener(t, () => { gestureAt = performance.now(); }, true);
    const fresh = () => performance.now() - startAt < 15000 && gestureAt < startAt;
    const bka = () => {
      try {
        const m = document.getElementById("movie_player")?.getPlayerResponse?.()?.auxiliaryUi?.messageRenderers;
        return !!m && Object.keys(m).some((k) => /enforcement/i.test(k));
      } catch (_) { return false; }
    };
    const patchYtdPlayer = () => {
      for (const el of document.getElementsByTagName("ytd-player")) {
        if (el.__adkP || typeof el.pause !== "function") continue;
        const orig = el.pause;
        el.__adkP = 1;
        el.pause = function () {
          if (location.pathname.startsWith("/watch") && (fresh() || bka())) { performance.mark("yt-bka-pause-ignored"); return; }
          return orig.apply(this, arguments);
        };
      }
    };
    setInterval(patchYtdPlayer, 400);
  }

  // 6) Kodek: AV1 bez sprzętowego dekodowania (starsze laptopy/karty) liczy procesor – duże zużycie CPU,
  //    baterii i przycinanie. Gdy przeglądarka zgłasza AV1 jako nieoszczędny (brak dekodera sprzętowego),
  //    YouTube dostaje VP9/H.264, które dekoduje karta graficzna. Wynik sprawdzenia zapamiętany w
  //    localStorage.ytx_av1 ("hw"/"sw"). Wyłączenie: ytx_off=codec.
  if (!off("codec")) {
    let av1 = localStorage.getItem("ytx_av1");
    let vp9 = localStorage.getItem("ytx_vp9"); // 3.14: to samo dla VP9 – starsze karty dekodują sprzętowo tylko H.264 (też 1080p)
    const deny = (t) => (av1 === "sw" && /av01/i.test(String(t || ""))) || (vp9 === "sw" && /vp0?9/i.test(String(t || "")));
    const MC = navigator.mediaCapabilities;
    const origDI = MC && MC.decodingInfo && MC.decodingInfo.bind(MC);
    try {
      for (const MS of [window.MediaSource, window.ManagedMediaSource]) {
        if (!MS || !MS.isTypeSupported) continue;
        const o = MS.isTypeSupported;
        MS.isTypeSupported = new Proxy(o, { apply: (t, th, a) => (deny(a[0]) ? false : Reflect.apply(t, th, a)) });
      }
      const cpt = HTMLMediaElement.prototype.canPlayType;
      HTMLMediaElement.prototype.canPlayType = new Proxy(cpt, { apply: (t, th, a) => (deny(a[0]) ? "" : Reflect.apply(t, th, a)) });
      if (origDI) MC.decodingInfo = new Proxy(MC.decodingInfo, { apply: (t, th, a) =>
        (deny(a[0]?.video?.contentType) ? Promise.resolve({ supported: false, smooth: false, powerEfficient: false }) : Reflect.apply(t, th, a)) });
    } catch (_) {}
    // 3.8.3: gdy samodostrajanie (sekcja 8) zmierzyło gubienie klatek na AV1, wymuszamy VP9 na 7 dni,
    // niezależnie od tego, co deklaruje przeglądarka.
    const probe = (contentType) => origDI({ type: "media-source", video: { contentType, width: 1920, height: 1080, bitrate: 5e6, framerate: 30 } });
    const slowVp9 = +localStorage.getItem("ytx_vp9auto") || 0;
    if (slowVp9 && Date.now() - slowVp9 < 7 * 864e5) vp9 = "sw";
    else if (origDI) Promise.all([probe('video/webm; codecs="vp09.00.40.08"'), probe('video/mp4; codecs="avc1.640028"')])
      .then(([v, h]) => { const r = !(v.supported && v.powerEfficient) && h.supported && h.powerEfficient ? "sw" : "ok"; if (r !== vp9) { vp9 = r; try { localStorage.setItem("ytx_vp9", r); } catch (_) {} } })
      .catch(() => {});
    const forced = +localStorage.getItem("ytx_av1auto") || 0;
    if (forced && Date.now() - forced < 7 * 864e5) av1 = "sw";
    else if (origDI) origDI({ type: "media-source", video: { contentType: 'video/mp4; codecs="av01.0.08M.08"', width: 1920, height: 1080, bitrate: 4e6, framerate: 30 } })
      .then((r) => { const v = r.supported && r.powerEfficient ? "hw" : "sw"; if (v !== av1) { av1 = v; try { localStorage.setItem("ytx_av1", v); } catch (_) {} } })
      .catch(() => {});
  }

  // 8) Stały pomiar jakości i samodostrajanie (3.8.3). Mierzymy na Twoim komputerze: czas od kliknięcia do
  //    obrazu, zawieszenia na starcie i zgubione klatki. Na tej podstawie wtyczka sama zmienia zachowanie:
  //    - zawieszony start → ponowienie z sekcji 4, które samo się wyłącza, gdy nie pomaga;
  //    - AV1 gubi ponad 8% klatek w 2 filmach → przełącza na VP9 na 7 dni.
  //    Wyniki: localStorage.ytx_q (okienko wtyczki pokazuje medianę startu). Wyłączenie: ytx_off=tune.
  if (!off("tune")) {
    const Q = () => { try { return origParse(localStorage.getItem("ytx_q") || "{}"); } catch (_) { return {}; } };
    const saveQ = (q) => { try { localStorage.setItem("ytx_q", origStr(q)); } catch (_) {} };
    const push = (a, v, n) => { a = Array.isArray(a) ? a : []; a.push(v); return a.slice(-n); };
    let clickT = 0, startT = 0, vid = "", started = false;
    const userGesture = () => { clickT = performance.now(); };
    addEventListener("pointerdown", userGesture, true);
    addEventListener("keydown", (e) => { if (e.key === "Enter") userGesture(); }, true);
    document.addEventListener("yt-navigate-start", () => { startT = clickT && performance.now() - clickT < 3000 ? clickT : performance.now(); started = false; });
    const player = () => document.getElementById("movie_player");
    const mainVideo = (t) => t && t.tagName === "VIDEO" && t.closest("#movie_player");
    document.addEventListener("loadstart", (e) => {
      if (!mainVideo(e.target)) return;
      const id = new URLSearchParams(location.search).get("v") || "";
      if (id !== vid) { vid = id; started = false; if (!startT) startT = performance.now(); }
    }, true);
    document.addEventListener("playing", (e) => {
      if (!mainVideo(e.target) || player()?.classList.contains("ad-showing")) return;
      const now = performance.now();
      if (started || !startT) return;
      started = true;
      const ms = Math.round(now - startT); startT = 0;
      if (ms > 60000) return;
      const q = Q(); q.s = push(q.s, ms, 30); q.at = Date.now(); saveQ(q);
    }, true);
    // Zgubione klatki na AV1 – sprawdzane co 30 s grania (pełny obraz, karta widoczna)
    let lastQ = null;
    setInterval(() => {
      const p = player(), v = p && p.querySelector("video");
      if (!v || v.paused || document.hidden || typeof v.getVideoPlaybackQuality !== "function") { lastQ = null; return; }
      const pq = v.getVideoPlaybackQuality();
      if (!lastQ || pq.totalVideoFrames < lastQ.t) { lastQ = { t: pq.totalVideoFrames, d: pq.droppedVideoFrames }; return; }
      const tot = pq.totalVideoFrames - lastQ.t, drop = pq.droppedVideoFrames - lastQ.d;
      lastQ = { t: pq.totalVideoFrames, d: pq.droppedVideoFrames };
      if (tot < 300) return;
      let codec = "";
      try { codec = String(p.getStatsForNerds?.()?.codecs || ""); } catch (_) {}
      const q = Q();
      q.d = push(q.d, Math.round((drop / tot) * 1000) / 10, 20);
      if (/av01/.test(codec) && drop / tot > 0.08 && !off("codec")) {
        q.av1s = (q.av1t && Date.now() - q.av1t < 864e5 ? q.av1s || 0 : 0) + 1; q.av1t = Date.now();
        if (q.av1s >= 2) { q.av1s = 0; try { localStorage.setItem("ytx_av1auto", String(Date.now())); localStorage.setItem("ytx_av1", "sw"); } catch (_) {} }
      }
      if (/vp0?9/.test(codec) && drop / tot > 0.08 && !off("codec")) {
        q.vp9s = (q.vp9t && Date.now() - q.vp9t < 864e5 ? q.vp9s || 0 : 0) + 1; q.vp9t = Date.now();
        if (q.vp9s >= 2) { q.vp9s = 0; try { localStorage.setItem("ytx_vp9auto", String(Date.now())); localStorage.setItem("ytx_vp9", "sw"); } catch (_) {} }
      }
      saveQ(q);
    }, 30000);
  }

  // Diagnostyka czasu startu (performance.getEntriesByType("mark"))
  for (const ev of ["loadstart", "loadedmetadata", "canplay", "playing", "waiting"]) {
    document.addEventListener(ev, (e) => { if (e.target.tagName === "VIDEO") performance.mark("yt-" + ev); }, true);
  }
  // Rejestr wolnych startów (>4 s) w localStorage.ytx_slow – do diagnozy: JSON.parse(localStorage.ytx_slow)
  let navT = 0, logged = false;
  document.addEventListener("yt-navigate-start", () => { navT = performance.now(); logged = false; });
  document.addEventListener("playing", (e) => {
    if (logged || e.target.tagName !== "VIDEO") return;
    logged = true;
    const dt = performance.now() - navT;
    if (dt < 4000) return;
    try {
      const log = origParse(localStorage.getItem("ytx_slow") || "[]");
      log.push({
        url: location.href.slice(0, 70),
        ms: Math.round(dt),
        at: new Date().toISOString(),
        marks: performance.getEntriesByType("mark").filter((m) => m.name.startsWith("yt-")).slice(-12).map((m) => m.name.slice(3) + " " + Math.round(m.startTime)),
      });
      localStorage.setItem("ytx_slow", JSON.stringify(log.slice(-10)));
    } catch (_) {}
  }, true);

  const _f = window.fetch;
  window.fetch = function (...a) {
    const u = typeof a[0] === "string" ? a[0] : a[0]?.url || "";
    if (u.includes("youtubei")) performance.mark("yt-fetch " + u.split("youtubei/v1/")[1]?.split("?")[0]);
    return _f.apply(this, a);
  };
})();
