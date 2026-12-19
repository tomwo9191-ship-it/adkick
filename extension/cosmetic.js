// Ukrywanie reklam: zbiera id/klasy obecne na stronie i prosi service worker o pasujące selektory
// (zamiast wstrzykiwać na każdą stronę kilkanaście tysięcy reguł CSS).
(() => {
  if (self.__ytxState) return;
  let OFF = [];
  try { OFF = (localStorage.getItem("ytx_off") || "").split(","); } catch (_) {}
  const host = location.hostname;
  const HOSTONLY = /(^|\.)youtube\.com$/.test(host); // YouTube: tylko reguły z list dla tej domeny, bez skanowania
  let resolve;
  self.__ytxState = new Promise((r) => (resolve = r));
  const send = (msg) =>
    new Promise((r) => {
      try { chrome.runtime.sendMessage(msg, (x) => { void chrome.runtime.lastError; r(x || {}); }); } catch (_) { r({}); }
    });
  // Wpisany, niewysłany tekst (formularz, komentarz, wiadomość): karta nie zostanie uśpiona przez wtyczkę
  if (window.top === window) {
    let dirty = false;
    const FIELD = "textarea,[contenteditable=''],[contenteditable=true],[contenteditable=plaintext-only],input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=url],input[type=number],input[type=password]";
    addEventListener("input", (e) => {
      if (dirty || !e.isTrusted || !e.target || !e.target.closest || !e.target.closest(FIELD)) return;
      dirty = true; send({ type: "ytx-dirty", on: true });
    }, true);
    addEventListener("submit", () => { if (dirty) { dirty = false; send({ type: "ytx-dirty", on: false }); } }, true);
  }
  const addStyle = (css) => {
    if (!css) return;
    const st = document.createElement("style");
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  };

  const seenI = new Set(), seenC = new Set();
  let pend = [], timer = 0, ready = false, stopped = false;
  const collect = (el) => {
    const id = el.id;
    if (id && typeof id === "string" && !seenI.has(id)) { seenI.add(id); pend.push("i" + id); }
    const cl = el.classList;
    if (cl) for (let i = 0; i < cl.length; i++) { const c = cl[i]; if (!seenC.has(c)) { seenC.add(c); pend.push("c" + c); } }
  };
  // Skanowanie porcjami w wolnych chwilach przeglądarki (bez długich zadań blokujących stronę)
  const queue = [];
  let qi = 0, busy = false;
  // wywołanie przez window: w Firefoksie oderwana funkcja rzuca błąd i zatrzymywała cały ten skrypt (do 3.11)
  const idle = window.requestIdleCallback ? (f, o) => window.requestIdleCallback(f, o) : ((f) => setTimeout(() => f({ timeRemaining: () => 8 }), 1));
  const work = (dl) => {
    const until = performance.now() + Math.max(4, Math.min(12, dl.timeRemaining()));
    while (qi < queue.length) {
      collect(queue[qi++]);
      if ((qi & 255) === 0 && performance.now() > until) break;
    }
    if (pend.length) schedule();
    if (qi < queue.length) idle(work, { timeout: 200 });
    else { queue.length = 0; qi = 0; busy = false; }
  };
  const scan = (root) => {
    queue.push(root);
    const l = root.querySelectorAll("[id],[class]");
    for (let i = 0; i < l.length; i++) queue.push(l[i]);
    if (!busy) { busy = true; idle(work, { timeout: 200 }); }
  };
  const flush = () => {
    timer = 0;
    if (!ready || stopped || !pend.length) return;
    const toks = pend;
    pend = [];
    send({ type: "ytx-gen", host, toks }).then((r) => { addStyle(r.css); if (r.n && !self.__ytxGenAt) self.__ytxGenAt = Math.round(performance.now()); });
  };
  const schedule = () => { if (!timer && ready) timer = setTimeout(flush, seenC.size + seenI.size < 3000 ? 15 : 120); };

  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "attributes") { if (m.target.nodeType === 1) collect(m.target); continue; } // klasa/id nadane po wstawieniu
      for (const n of m.addedNodes) if (n.nodeType === 1) scan(n);
    }
    if (pend.length) schedule();
  });
  // Skanowanie zaczyna się po wczytaniu treści (DOMContentLoaded): obserwowanie każdego wstawianego elementu
  // w trakcie parsowania dużych stron kosztowało ~70 ms. Do tego czasu działają reguły dla domeny,
  // zapamiętane reguły z poprzednich wizyt i stałe reguły ogólne.
  const startScan = () => {
    if (stopped) return;
    if (document.documentElement) scan(document.documentElement);
    mo.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "id"] });
    if (pend.length) schedule();
  };
  // Skanowanie od samego początku (wcześniej dopiero po wczytaniu całego HTML – na ciężkich portalach 1–3 s,
  // przez które reklamy z ogólnych list były widoczne). Elementy dodawane w trakcie wczytywania strony są
  // sprawdzane porcjami w wolnych chwilach, a pierwsze tokeny idą do service workera od razu.
  if (OFF.includes("gen") || HOSTONLY) stopped = true; // diagnostyka: bez ogólnych selektorów
  else startScan();

  // Pamięć podręczna CSS tej strony (zapisuje ją service worker): ukrycie reklam od pierwszej klatki,
  // bez czekania na wybudzenie service workera (~0,1–0,3 s)
  let cached = null;
  try {
    chrome.storage.local.get(["c:" + host, "g:" + host]).then((o) => {
      const v = o && [o["c:" + host], HOSTONLY ? "" : o["g:" + host]].filter(Boolean).join("\n");
      if (v && !stopped && !cached) { self.__ytxCacheMs = Math.round(performance.now()); cached = document.createElement("style"); cached.textContent = v; (document.head || document.documentElement).appendChild(cached); }
    }, () => {});
  } catch (_) {}
  // Elementy ukryte ręcznie przez użytkownika (picker.js): "u:<strona>" = lista selektorów. Nakładane od razu
  // z pamięci i na żywo po każdej zmianie (ukrycie / cofnięcie działa bez odświeżania strony).
  let userStyle = null, userOff = false;
  const userKeys = [];
  { const l = host.toLowerCase().replace(/^www\./, "").split("."); for (let i = 0; i < Math.max(1, l.length - 1); i++) userKeys.push("u:" + l.slice(i).join(".")); }
  const userCss = () => {
    try {
      chrome.storage.local.get(userKeys).then((o) => {
        const sels = userOff ? [] : userKeys.flatMap((k) => (Array.isArray(o[k]) ? o[k] : []));
        if (!sels.length) { if (userStyle) { userStyle.remove(); userStyle = null; } return; }
        if (!userStyle) userStyle = document.createElement("style");
        userStyle.textContent = sels.map((s) => s + "{display:none!important}").join("\n");
        if (!userStyle.isConnected) (document.documentElement || document).appendChild(userStyle);
      }, () => {});
    } catch (_) {}
  };
  userCss();
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && userKeys.some((k) => k in ch)) userCss(); }); } catch (_) {}
  const t0 = performance.now();
  // Czy strona jest wstrzymana przez użytkownika – prosto z pamięci, BEZ czekania na proces w tle (po włączeniu
  // komputera budzi się on nawet kilka sekund, a w tym czasie strażnicy reklam w speed.js stali bezczynnie).
  try {
    chrome.storage.local.get({ paused: [], off: false }).then((s) => {
      const h = host.toLowerCase();
      if (!s.off && !s.paused.some((p) => h === p || h.endsWith("." + p))) resolve({ paused: false });
    }, () => {});
  } catch (_) {}
  send({ type: "ytx-init", host, hostOnly: HOSTONLY }).then((r) => {
    self.__ytxInitMs = Math.round(performance.now() - t0); self.__ytxInitAt = Math.round(performance.now()); self.__ytxT0 = Math.round(t0); // diagnostyka: czas do wstrzyknięcia CSS
    if (r.paused) { userOff = true; userCss(); document.documentElement.setAttribute("data-adk-off", ""); if (cached) cached.remove(); cached = 1; stopped = true; mo.disconnect(); seenI.clear(); seenC.clear(); queue.length = 0; pend = []; resolve({ paused: true }); return; }
    addStyle(r.css);
    ready = true;
    resolve({ paused: false });
    flush();
  });
})();
