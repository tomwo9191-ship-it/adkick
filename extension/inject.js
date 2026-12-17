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

  // 1) Pierwsze załadowanie strony (dane wbudowane w HTML)
  let initial;
  try {
    Object.defineProperty(window, "ytInitialPlayerResponse", {
      configurable: true,
      get: () => initial,
      set: (v) => { performance.mark("yt-initial-response"); initial = off("init") ? v : strip(v); performance.mark("yt-initial-stripped"); },
    });
  } catch (_) {}

  // 2) Nawigacja wewnątrz YouTube: YouTube robi fetch(...).json() – czyścimy wynik po sparsowaniu
  const origJson = Response.prototype.json;
  Response.prototype.json = function () {
    const p = origJson.call(this);
    const u = this.url;
    return !off("json") && u && URLS.some((x) => u.includes(x)) ? p.then(strip) : p;
  };

  // 3) Dane parsowane przez JSON.parse (np. wbudowane w stronę)
  const origParse = JSON.parse;
  JSON.parse = function (text, reviver) {
    const r = origParse.call(this, text, reviver);
    if (!off("parse") && r && typeof r === "object" && (Array.isArray(r) || "playerResponse" in r || "entries" in r || AD_KEYS.some((k) => k in r))) strip(r);
    return r;
  };

  // Szybki start i przeskoki: najpierw jakość <= 1080p (małe segmenty = natychmiast),
  // po ~1,5 s automatycznie najwyższa dostępna jakość (np. 4K). Wyłączenie: ytx_off=ramp (zawsze max) lub best (bez ingerencji).
  const RANK = ["tiny", "small", "medium", "large", "hd720", "hd1080", "hd1440", "hd2160", "hd2880", "highres"];
  let pollT, upT, lastSet = 0;
  const levels = () => {
    const p = document.getElementById("movie_player");
    return (p?.getAvailableQualityLevels?.() || []).filter((x) => x !== "auto");
  };
  const apply = (mode) => {
    const p = document.getElementById("movie_player");
    const lv = levels();
    if (!p || !lv.length) return false;
    const top = lv[0];
    const fast = off("ramp") ? top : lv.find((x) => RANK.indexOf(x) <= RANK.indexOf("hd1080")) || top;
    const q = mode === "fast" ? fast : top;
    try { p.setPlaybackQualityRange(q, q); lastSet = performance.now(); } catch (_) { return false; }
    return true;
  };
  const begin = () => {
    if (off("best")) return;
    if (performance.now() - lastSet < 2500) return; // ignoruj zdarzenia wywołane naszą własną zmianą jakości
    clearInterval(pollT); clearTimeout(upT);
    let tries = 0;
    pollT = setInterval(() => { if (apply("fast") || ++tries > 40) clearInterval(pollT); }, 80);
  };
  const upgrade = () => {
    if (off("best")) return;
    clearTimeout(upT);
    upT = setTimeout(() => apply("best"), 1500);
  };
  for (const ev of ["loadstart", "seeking"]) {
    document.addEventListener(ev, (e) => { if (e.target.tagName === "VIDEO") begin(); }, true);
  }
  for (const ev of ["playing", "seeked"]) {
    document.addEventListener(ev, (e) => { if (e.target.tagName === "VIDEO") upgrade(); }, true);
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
