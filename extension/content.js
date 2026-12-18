(() => {
  if (self.__ytxContent) return; // już działa (np. wstrzyknięty ponownie po aktualizacji)
  self.__ytxContent = 1;
  // Przełączniki diagnostyczne: localStorage.ytx_off = "css,..." wyłącza stylowanie
  const flags = (localStorage.getItem("ytx_off") || "").split(",");
  if (flags.includes("css")) document.documentElement.classList.add("ytx-nocss");
  // Most MAIN -> service worker: window.postMessage({ytx:"dnr", on:true|false})
  window.addEventListener("message", (e) => {
    if (e.source === window && e.data && e.data.ytx === "dnr") chrome.runtime.sendMessage({ type: "ytx-dnr", on: e.data.on === undefined ? undefined : !!e.data.on }, (r) => window.postMessage({ ytx: "dnr-result", r }, "*"));
  });
  // Kilka pokoleń przycisku "Pomiń" – YouTube często zmienia nazwy klas
  const SKIP_SEL = [
    ".ytp-skip-ad-button", ".ytp-ad-skip-button", ".ytp-ad-skip-button-modern", ".ytp-ad-skip-button-container button",
    ".ytp-ad-skip-button-slot button", "[id^='skip-button'] button", "button[class*='skip-ad' i]", "button[class*='ad-skip' i]",
  ].join(",");
  // Licznik zdrowia (okienko wtyczki): reklamy, które mimo blokady dotarły do odtwarzacza i zostały przewinięte
  const bump = (k) => {
    try {
      const d = new Date().toISOString().slice(0, 10);
      let h = JSON.parse(localStorage.getItem("ytx_health") || "{}");
      if (h.d !== d) h = { d, strip: 0, ads: 0, skip: 0 };
      h[k] = (h[k] || 0) + 1;
      localStorage.setItem("ytx_health", JSON.stringify(h));
    } catch (_) {}
  };
  let saved = null, player = null, video = null;

  // Zapas na reklamę, która mimo wszystko się pojawi
  const tick = () => {
    if (!player || !player.isConnected) {
      player = document.getElementById("movie_player");
      video = player && player.querySelector("video");
      if (!player || !video) return;
    }
    if (!video.isConnected) video = player.querySelector("video");
    if (!video) return;
    // Reklama: klasa odtwarzacza ALBO widoczne elementy interfejsu reklamy (YouTube zmienia nazwy klas)
    const adUi = player.querySelector(".ytp-ad-player-overlay, .ytp-ad-player-overlay-layout, .ytp-ad-preview-container, .ytp-ad-duration-remaining, .ytp-ad-badge, .ytp-ad-persistent-progress-bar-container, .ytp-ad-simple-ad-badge");
    const adVisible = !!(adUi && adUi.getClientRects().length);
    if (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting") || adVisible) {
      if (!saved) { saved = { muted: video.muted, rate: video.playbackRate }; bump("ads"); }
      video.muted = true;
      video.playbackRate = 16;
      if (isFinite(video.duration) && video.duration > 0) video.currentTime = video.duration;
      const sk = document.querySelector(SKIP_SEL);
      if (sk) { sk.click(); if (!saved.sk) { saved.sk = 1; bump("skip"); } }
    } else if (saved) {
      video.muted = saved.muted;
      video.playbackRate = saved.rate;
      saved = null;
    }
  };
  // Okienko anty-adblock YouTube ("Blokady reklam są niedozwolone"): zamknij i wznów film
  const enforcement = () => {
    const m = document.querySelector("ytd-enforcement-message-view-model");
    if (!m) return;
    const dlg = m.closest("tp-yt-paper-dialog, ytd-popup-container > *") || m;
    dlg.remove();
    document.querySelectorAll("tp-yt-iron-overlay-backdrop").forEach((b) => b.remove());
    document.body && document.body.style.removeProperty("overflow");
    const v = document.querySelector("#movie_player video");
    if (v && v.paused && v.currentTime > 0) v.play().catch(() => {});
    bump("enf");
  };
  // Okno zgody na cookies YouTube (ytd-consent-bump-v2-lightbox): dopóki jest w stronie, YouTube co 100 ms
  // zatrzymuje film (także gdy okno jest niewidoczne) – film "sam się pauzuje" po przewinięciu.
  // Wybieramy "Odrzuć wszystko" (najmniej danych dla Google); gdy przycisku brak – usuwamy okno (usunięcie
  // wyłącza zatrzymywanie) i wznawiamy film, jeśli przed chwilą grał.
  let lastPlay = 0;
  document.addEventListener("timeupdate", (e) => { if (e.target.tagName === "VIDEO" && !e.target.paused) lastPlay = performance.now(); }, true);
  const consentBump = () => {
    const lb = document.querySelector("ytd-consent-bump-v2-lightbox");
    if (!lb) return;
    const resume = performance.now() - lastPlay < 3000 || !lastPlay;
    if (!lb.__adkT) {
      lb.__adkT = performance.now();
      const rej = [...lb.querySelectorAll("button,[role=button],a")].find((b) => /odrzu[cć] wszystko|reject all|alle ablehnen|tout refuser/i.test((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")));
      if (rej) { rej.click(); bump("consent"); return; }
    } else if (performance.now() - lb.__adkT < 1500) return; // czekamy, aż YouTube sam zamknie okno po "Odrzuć"
    (lb.closest("ytd-consent-bump-v2-renderer") || lb).remove();
    lb.remove();
    document.querySelectorAll("tp-yt-iron-overlay-backdrop").forEach((b) => b.remove());
    document.body && document.body.style.removeProperty("overflow");
    const v = document.querySelector("#movie_player video");
    if (resume && v && v.paused) v.play().catch(() => {});
    bump("consent");
  };
  // Podgląd filmu po najechaniu na miniaturę (strona główna, wyniki): to drugi, pełny odtwarzacz, który pobiera
  // i dekoduje film za każdym razem, gdy kursor przejeżdża nad miniaturą. Zatrzymujemy go od razu (mniej danych,
  // pamięci i procesora). Wyłączenie: localStorage.ytx_off = "preview".
  if (!(localStorage.getItem("ytx_off") || "").includes("preview")) {
    document.addEventListener("loadstart", (e) => {
      const v = e.target;
      if (v.tagName !== "VIDEO" || !v.closest("ytd-video-preview, #inline-preview-player, #video-preview")) return;
      try { v.pause(); v.removeAttribute("src"); v.load(); } catch (_) {}
    }, true);
  }
  // Bez miniodtwarzacza: wyjście z filmu (wstecz, logo, inny link) zamyka film zamiast zmniejszać go do okienka
  const closeMini = () => {
    const app = document.querySelector("ytd-app");
    if (!app || !app.hasAttribute("miniplayer-is-active")) return false;
    const v = document.querySelector("#movie_player video");
    if (v && !v.paused) v.pause(); // od razu cisza; zamknięcie (zwolnienie filmu) poniżej
    const b = document.querySelector("#movie_player .ytp-miniplayer-close-button, ytd-miniplayer .ytp-miniplayer-close-button");
    if (b) b.click();
    return true;
  };
  // YouTube ignoruje "Zamknij" w pierwszej chwili po zmniejszeniu filmu – ponawiaj, aż okienko zniknie
  const closeMiniSoon = () => { let n = 0; const go = () => { if (closeMini() && ++n < 12) setTimeout(go, 200); }; go(); };
  const watchApp = () => {
    const app = document.querySelector("ytd-app");
    if (!app) return setTimeout(watchApp, 200);
    new MutationObserver(closeMiniSoon).observe(app, { attributes: true, attributeFilter: ["miniplayer-is-active"] });
    closeMiniSoon();
  };
  watchApp();

  // Okienka (anty-adblock, zgoda) trafiają do ytd-popup-container – reagujemy natychmiast, nie co 250 ms
  const watchPopups = () => {
    const pc = document.querySelector("ytd-popup-container");
    if (!pc) return setTimeout(watchPopups, 300);
    new MutationObserver(() => { enforcement(); consentBump(); }).observe(pc, { childList: true, subtree: true });
  };
  watchPopups();
  if (!(localStorage.getItem("ytx_off") || "").includes("tick")) setInterval(() => { tick(); enforcement(); consentBump(); closeMini(); }, 250);

  // Pomiar: ile trwa start filmu (konsola F12 → "[YT]")
  let t0 = performance.now();
  addEventListener("yt-navigate-start", () => { t0 = performance.now(); });
  document.addEventListener("playing", (e) => {
    if (e.target.tagName === "VIDEO") console.log("[YT] start filmu po", Math.round(performance.now() - t0), "ms");
  }, true);

  const l = document.createElement("link");
  l.rel = "preconnect"; l.href = "https://i.ytimg.com";
  document.documentElement.appendChild(l);
})();
