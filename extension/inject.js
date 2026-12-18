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

  // 1) Pierwsze załadowanie strony (dane wbudowane w HTML)
  let initial;
  try {
    Object.defineProperty(window, "ytInitialPlayerResponse", {
      configurable: true,
      get: () => initial,
      set: (v) => {
        performance.mark("yt-initial-response");
        initial = off("init") ? v : strip(v);
        // Strumień wbudowany w stronę ma doklejone oczekiwanie na reklamę. Bez niego odtwarzacz od razu sam pobiera
        // film – już z parametrem bez reklam (pkt 4). Szybciej niż wczytywanie filmu ponownie (~0,4 s, równiej).
        if (!off("sd") && variant >= 0 && v && v.streamingData && location.pathname === "/watch") {
          delete v.streamingData;
          firstStart = false;
          performance.mark("yt-nosd");
        }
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

  // 4) YouTube wstrzymuje film na czas wyciętej reklamy (reklamy wszyte w strumień "SABR/SSAP"):
  //    po wycięciu reklamy czarny ekran 10-20 s. Sposób z aktualnych filtrów uBlock Origin: zapytanie o film
  //    z dodatkowym parametrem, dla którego serwer nie dokleja reklam ani oczekiwania. Gdy serwer każe czekać
  //    (sygnał w strumieniu) albo film nie dostaje danych – wczytaj go ponownie już z tym parametrem.
  //    Działający wariant jest zapamiętywany (localStorage.ytx_variant). Wyłączenie: ytx_off=screen.
  const VARIANTS = [{ params: "oAEBogYBLg" }, { params: "eAFgAQ" }, { clientScreen: "CHANNEL" }];
  // Zapamiętany zapasowy wariant ważny 24 h – potem znów najlepszy (0). Wcześniej raz przełączony wariant zostawał
  // na zawsze, a z wariantem 1 przewijanie filmu trwało 4–13 s (zamiast ~2 s).
  const VKEY = "ytx_variant";
  const saveVariant = () => { try { if (variant > 0) localStorage.setItem(VKEY, variant + "|" + Date.now()); else localStorage.removeItem(VKEY); } catch (_) {} };
  // 3.8.2: WYŁĄCZONE domyślnie. Aktualne filtry uBO (wykonywane przez wtyczkę jako scriptlety) mają własny, codziennie
  // poprawiany mechanizm: wybór wariantu przez znacznik w userAgent i przeładowanie TYLKO przy prawdziwym zawieszeniu
  // (bufor 0 s, rozdzielczość 0x0). Ten starszy, własny mechanizm działał równolegle – inne parametry zapytania
  // i przeładowania na sam sygnał 104/105 bajtów – więc oba przeładowywały film na zmianę: film stał albo sam się
  // pauzował zaraz po kliknięciu. Włączenie do diagnostyki: localStorage.ytx_on = "screen".
  let variant = -1;
  if ((localStorage.getItem("ytx_on") || "").includes("screen") && !off("screen")) {
    const [v, at] = (localStorage.getItem(VKEY) || "").split("|");
    variant = at && Date.now() - +at < 864e5 ? Math.min(VARIANTS.length - 1, Math.max(0, +v || 0)) : 0;
  }
  const premium = () => {
    try { return /YOUTUBE_PREMIUM_LOGO/.test(document.getElementById("masthead")?.getAttribute("logo-type") || "") || document.querySelector("ytd-topbar-logo-renderer #logo-icon")?.getAttribute?.("logo-type") === "YOUTUBE_PREMIUM_LOGO"; } catch (_) { return false; }
  };
  const origStr = JSON.stringify;
  JSON.stringify = function (v, ...rest) {
    try {
      const cl = v && typeof v === "object" && v.context && v.context.client;
      if (variant >= 0 && cl && cl.clientName === "WEB" && v.playbackContext && v.playbackContext.contentPlaybackContext && v.videoId
        && !/^\/(shorts|embed)\//.test(location.pathname) && !premium()) {
        const t = VARIANTS[variant];
        if (t.clientScreen) cl.clientScreen = t.clientScreen; else v.params = t.params;
        performance.mark("yt-variant " + variant);
      }
    } catch (_) {}
    return origStr.call(this, v, ...rest);
  };
  const tries = {};
  let lastReload = -1e9, reloaded = false;
  const reload = (why) => {
    if (variant < 0 || !location.pathname.startsWith("/watch") || performance.now() - lastReload < 2500 || premium()) return;
    const p = document.getElementById("movie_player");
    const id = new URLSearchParams(location.search).get("v");
    if (!p || !id || typeof p.loadVideoById !== "function") return;
    const n = (tries[id] = (tries[id] || 0) + 1);
    if (n > 3) return;
    if (n > 1 && variant < VARIANTS.length - 1) variant++; // poprzedni wariant nie pomógł – następny
    lastReload = performance.now(); reloaded = true;
    performance.mark("yt-reload " + why + " " + n);
    try {
      const t = Math.floor(p.getCurrentTime?.() || 0) || parseInt(new URLSearchParams(location.search).get("t") || "0", 10) || 0;
      p.loadVideoById(id, t);
    } catch (_) {}
  };
  document.addEventListener("playing", (e) => {
    if (!reloaded || e.target.tagName !== "VIDEO") return;
    reloaded = false;
    saveVariant();
  }, true);
  // (3.8.2: usunięte przeładowanie na sygnał 104/105 bajtów i podmiana Array.prototype.push – robi to filtr uBO,
  //  i to tylko gdy film naprawdę stoi)
  // Pierwsze wejście na stronę filmu: odpowiedź wbudowana w HTML jest bez parametru (zwykle z doklejonym
  // oczekiwaniem) – od razu wczytaj film ponownie z parametrem, zamiast czekać na zawieszenie.
  let firstStart = true;
  document.addEventListener("loadstart", (e) => {
    if (!firstStart || e.target.tagName !== "VIDEO") return;
    firstStart = false;
    if (variant >= 0 && !premium() && !off("early")) setTimeout(() => reload("init"), 0);
  }, true);
  // Zapas: film bez danych (readyState 0) mimo braku reklamy przez ponad 1,2 s
  let stuckSince = 0;
  setInterval(() => {
    if (variant < 0 || !location.pathname.startsWith("/watch") || document.hidden) { stuckSince = 0; return; }
    const p = document.getElementById("movie_player");
    const v = p && p.querySelector("video");
    if (!p || !v || typeof p.getPlayerState !== "function") return;
    const st = p.getPlayerState();
    const stuck = !p.classList.contains("ad-showing") && v.readyState === 0 && (st === -1 || st === 3);
    if (!stuck) { stuckSince = 0; return; }
    if (!stuckSince) { stuckSince = performance.now(); return; }
    if (performance.now() - stuckSince >= 1200) { stuckSince = 0; reload("wd"); }
  }, 200);

  // 5) Samonaprawa po przewinięciu filmu (klik w pasek postępu, strzałki, rozdziały).
  //    YouTube przy przewijaniu sam robi pauza → przewinięcie → odtwarzanie. Gdy film grał, a po przewinięciu
  //    zostaje zatrzymany, choć go nie zatrzymałeś – wznawiamy. Gdy dane nie przychodzą: po 5 s ponawiamy
  //    przewinięcie, zawieszenie przejmuje filtr uBO. Wyłączenie: ytx_off=seekfix.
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
  //    Wyłączenie: ytx_off=bka.
  if (!off("bka")) {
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
          if (bka() && location.pathname.startsWith("/watch")) { performance.mark("yt-bka-pause-ignored"); return; }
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
    const deny = (t) => av1 === "sw" && /av01/i.test(String(t || ""));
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
    const forced = +localStorage.getItem("ytx_av1auto") || 0;
    if (forced && Date.now() - forced < 7 * 864e5) av1 = "sw";
    else if (origDI) origDI({ type: "media-source", video: { contentType: 'video/mp4; codecs="av01.0.08M.08"', width: 1920, height: 1080, bitrate: 4e6, framerate: 30 } })
      .then((r) => { const v = r.supported && r.powerEfficient ? "hw" : "sw"; if (v !== av1) { av1 = v; try { localStorage.setItem("ytx_av1", v); } catch (_) {} } })
      .catch(() => {});
  }

  // 8) Stały pomiar jakości i samodostrajanie (3.8.3). Mierzymy na Twoim komputerze: czas od kliknięcia do
  //    obrazu, zawieszenia na starcie i zgubione klatki. Na tej podstawie wtyczka sama zmienia zachowanie:
  //    - film bez danych 3 s po starcie (czarny ekran, kółko) → jedno "kopnięcie" (ponowne żądanie od bieżącego
  //      miejsca). Jeśli 4 ostatnie kopnięcia nie pomogły, wyłącza je na 7 dni (nie szkodzi na próżno);
  //    - AV1 gubi ponad 8% klatek w 2 filmach → przełącza na VP9 na 7 dni.
  //    Wyniki: localStorage.ytx_q (okienko wtyczki pokazuje medianę startu). Wyłączenie: ytx_off=tune.
  if (!off("tune")) {
    const Q = () => { try { return origParse(localStorage.getItem("ytx_q") || "{}"); } catch (_) { return {}; } };
    const saveQ = (q) => { try { localStorage.setItem("ytx_q", origStr(q)); } catch (_) {} };
    const push = (a, v, n) => { a = Array.isArray(a) ? a : []; a.push(v); return a.slice(-n); };
    let clickT = 0, startT = 0, vid = "", started = false, kicked = 0, kickedVid = "";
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
      if (kicked) {
        const q = Q(); q.k = push(q.k, Math.round(now - kicked), 8); saveQ(q); kicked = 0;
      }
      if (started || !startT) return;
      started = true;
      const ms = Math.round(now - startT); startT = 0;
      if (ms > 60000) return;
      const q = Q(); q.s = push(q.s, ms, 30); q.at = Date.now(); saveQ(q);
    }, true);
    // Zawieszenie na starcie: brak danych (readyState 0) 3 s, bez reklamy, karta widoczna, nie Twoja pauza
    let stuckSince = 0;
    setInterval(() => {
      const p = player(), v = p && p.querySelector("video");
      if (!p || !v || document.hidden || !location.pathname.startsWith("/watch") || typeof p.getPlayerState !== "function") { stuckSince = 0; return; }
      const st = p.getPlayerState();
      const stuck = !p.classList.contains("ad-showing") && v.readyState === 0 && (st === -1 || st === 3) && !started;
      if (!stuck) { stuckSince = 0; return; }
      if (!stuckSince) { stuckSince = performance.now(); return; }
      if (performance.now() - stuckSince < 3000 || kickedVid === vid) return;
      const q = Q();
      if (q.koff && Date.now() - q.koff < 7 * 864e5) return;
      const k = (q.k || []).slice(-4);
      if (k.length >= 4 && k.every((x) => x > 4000)) { q.koff = Date.now(); saveQ(q); return; }
      kickedVid = vid; kicked = performance.now(); stuckSince = 0;
      performance.mark("yt-tune kick");
      try { p.seekTo(Math.max(0, p.getCurrentTime() || 0), true); } catch (_) {}
      try {
        const d = new Date().toISOString().slice(0, 10);
        let h = origParse(localStorage.getItem("ytx_health") || "{}");
        if (h.d !== d) h = { d, strip: 0, ads: 0, skip: 0 };
        h.kick = (h.kick || 0) + 1;
        localStorage.setItem("ytx_health", origStr(h));
      } catch (_) {}
    }, 250);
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
