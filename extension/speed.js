// Przyspieszenia dla wszystkich stron (poza YouTube, który ma własny skrypt).
// Strona wstrzymana w okienku wtyczki (cosmetic.js pyta o to service worker) = nic nie robimy.
(self.__ytxState || Promise.resolve({})).then((st) => { if (!st.paused) speedUp(); });
function speedUp() {
  if (/(^|\.)youtube\.com$/.test(location.hostname)) return;
  if (navigator.connection && navigator.connection.saveData) return;

  // 1) Prefetch po najechaniu: strona, w którą zaraz klikniesz, jest już pobierana (podobnie jak instant.page)
  const SKIP = /(log-?out|log-?off|sign-?out|wyloguj|delete|remove|usun|unsubscribe|checkout|cart|koszyk|add-?to|\/add\b|download|\.(zip|exe|msi|dmg|pdf|mp4|rar)(\?|$))/i;
  const site = (h) => h.split(".").slice(-2).join(".");
  const sameSite = (h) => site(h) === site(location.hostname);
  const preconnected = new Set();
  const preconnect = (origin) => {
    if (preconnected.has(origin) || preconnected.size >= 30) return;
    preconnected.add(origin);
    const l = document.createElement("link");
    l.rel = "preconnect";
    l.href = origin;
    (document.head || document.documentElement).appendChild(l);
  };
  // 1a) Chrome: strona tej samej domeny jest pobierana w tle już przy najechaniu na link
  //     (Speculation Rules, "moderate" = po ok. 200 ms najechania lub przy wciśnięciu) – kliknięcie otwiera ją szybciej.
  //     Tylko prefetch (sam HTML). NIE prerender: pełne renderowanie w tle ciężkich stron portali przy każdym
  //     najechaniu kursorem podczas przewijania zabierało procesor widocznej karcie (zacięcia na kilka sekund).
  // Gdy strona sama definiuje reguły wstępnego ładowania – nie dokładamy własnych.
  const SPEC = !!(window.HTMLScriptElement && HTMLScriptElement.supports && HTMLScriptElement.supports("speculationrules"));
  if (SPEC && window.top === window) {
    const NO = ["/*log*out*", "/*logoff*", "/*wylog*", "/*sign*out*", "/*koszyk*", "/*cart*", "/*checkout*", "/*zamow*", "/*delete*",
      "/*usun*", "/*remove*", "/*unsubscribe*", "/*download*", "/*.pdf", "/*.zip", "/*.exe", "/*.mp4"];
    const addRules = () => {
      if (document.querySelector("script[data-ytx-spec],script[type=speculationrules]")) return;
      const sr = document.createElement("script");
      sr.type = "speculationrules";
      sr.dataset.ytxSpec = "1";
      const where = { and: [{ href_matches: "/*" }, { not: { href_matches: NO } },
        { not: { selector_matches: "[rel~=nofollow], [download], [target=_blank], [data-no-prerender]" } }] };
      sr.textContent = JSON.stringify({ prefetch: [{ where, eagerness: "moderate" }] });
      (document.head || document.documentElement).appendChild(sr);
    };
    if (document.head) addRules(); else document.addEventListener("DOMContentLoaded", addRules, { once: true });
  }
  const done = new Set();
  let timer;
  const prefetch = (url) => {
    if (done.size >= 25 || done.has(url)) return;
    done.add(url);
    const l = document.createElement("link");
    l.rel = "prefetch";
    l.href = url;
    l.as = "document";
    (document.head || document.documentElement).appendChild(l);
  };
  document.addEventListener("mouseover", (e) => {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || !/^https?:$/.test(a.protocol)) return;
    if (a.target === "_blank" || a.hasAttribute("download") || SKIP.test(a.href)) return;
    if (a.origin === location.origin && a.pathname === location.pathname && a.search === location.search) return;
    clearTimeout(timer);
    if (a.origin !== location.origin && !sameSite(a.hostname)) {
      timer = setTimeout(() => preconnect(a.origin), 40); // obca domena: tylko wcześniejsze połączenie
      return;
    }
    if (SPEC && a.origin === location.origin) return; // tę samą domenę obsługuje wstępne renderowanie (1a)
    timer = setTimeout(() => prefetch(a.href), 60); // ta sama witryna (np. www.wp.pl -> wiadomosci.wp.pl): pełny prefetch
  }, { passive: true, capture: true });
  document.addEventListener("mouseout", () => clearTimeout(timer), { passive: true, capture: true });

  // 2a) Osadzone filmy YouTube (artykuły, fora, blogi): zamiast pełnego odtwarzacza (osobny proces, kilka MB
  //     skryptów, dziesiątki MB pamięci na KAŻDY film – nawet nieoglądany) lekka zaślepka z miniaturą w tej samej
  //     ramce (srcdoc), więc układ strony się nie zmienia. Kliknięcie = prawdziwy odtwarzacz, od razu gra.
  //     Wyłączenie: localStorage.ytx_off = "embeds".
  if (!(localStorage.getItem("ytx_off") || "").includes("embeds")) {
    const YT = /^https?:\/\/(?:www\.|m\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})(?:[?#]|$)/;
    const esc = (u) => u.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    const facade = (f) => {
      if (f.__adkF || f.hasAttribute("srcdoc")) return;
      const src = f.getAttribute("src") || "";
      const m = YT.exec(src);
      if (!m) return;
      // strona sama wstawia odtwarzacz po Twoim kliknięciu (własna zaślepka) – nie każemy klikać drugi raz
      if (navigator.userActivation && navigator.userActivation.isActive) return;
      f.__adkF = 1;
      const u = new URL(src, location.href);
      u.searchParams.set("autoplay", "1");
      const allow = f.getAttribute("allow") || "";
      if (!/autoplay/.test(allow)) f.setAttribute("allow", (allow ? allow + "; " : "") + "autoplay");
      f.setAttribute("srcdoc", '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000}' +
        'a{display:block;height:100%;position:relative;background:#000 center/cover no-repeat url(https://i.ytimg.com/vi/' + m[1] + '/hqdefault.jpg);' +
        'font:600 14px/1.3 system-ui,"Segoe UI",sans-serif;color:#fff;text-decoration:none}' +
        'b{position:absolute;left:50%;top:50%;width:68px;height:48px;margin:-24px 0 0 -34px;background:#e00;border-radius:12px;opacity:.92}' +
        'b::after{content:"";position:absolute;left:26px;top:14px;border-style:solid;border-width:10px 0 10px 18px;border-color:transparent transparent transparent #fff}' +
        'a:hover b{opacity:1;background:#f00}span{position:absolute;left:0;right:0;bottom:0;padding:8px 12px;background:linear-gradient(transparent,rgba(0,0,0,.75))}</style>' +
        '<a href="' + esc(u.href) + '" title="Odtwórz film"><b></b><span>Odtwórz film – odtwarzacz wczyta się po kliknięciu</span></a>');
    };
    const scanF = (root) => {
      if (root.tagName === "IFRAME") return facade(root);
      if (root.getElementsByTagName) for (const f of root.getElementsByTagName("iframe")) facade(f);
    };
    new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "attributes") { if (m.target.tagName === "IFRAME") facade(m.target); continue; }
        for (const n of m.addedNodes) if (n.nodeType === 1) scanF(n);
      }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    if (document.documentElement) scanF(document.documentElement);
  }

  // 2) Dekodowanie obrazów w tle. Bez mierzenia położenia (getBoundingClientRect wymuszał przeliczanie
  //    układu przy każdym obrazie i pobieranie go z kontekstu wtyczki – podwójne pobieranie i ostrzeżenia w Chrome).
  const lazy = (el) => { if (el.tagName === "IMG" && !el.hasAttribute("decoding")) el.decoding = "async"; };
  const scan = (root) => { root.querySelectorAll && root.querySelectorAll("img").forEach(lazy); };
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) { lazy(n); scan(n); }
  }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => scan(document), { once: true });

  // 4) Filmy uruchamiane automatycznie (autoplay) startują wyciszone; dźwięk włączasz sam.
  //    Film uruchomiony Twoim kliknięciem gra normalnie. Skrypt strony nie może go odciszyć bez Twojej akcji.
  const userActive = () => !!(navigator.userActivation && navigator.userActivation.isActive);
  const userUnmuted = new WeakSet();
  document.addEventListener("play", (e) => {
    const v = e.target;
    if (v.tagName !== "VIDEO" || v.muted || userUnmuted.has(v) || userActive()) return;
    v.__ytxSelf = true;
    v.muted = true;
  }, true);
  document.addEventListener("volumechange", (e) => {
    const v = e.target;
    if (v.tagName !== "VIDEO") return;
    if (v.__ytxSelf) { v.__ytxSelf = false; return; }
    if (v.muted) return;
    if (userActive()) userUnmuted.add(v); // odciszyłeś Ty
    else if (!userUnmuted.has(v) && !v.paused) { v.__ytxSelf = true; v.muted = true; } // odciszył skrypt strony
  }, true);

  // 5) Reklama przed filmem w odtwarzaczach portali (wp.pl/money.pl): pomiń ją automatycznie
  //    i nie pozwól, by klik trafił w reklamę (otwiera stronę reklamodawcy).
  // Tylko portale WP (tam są te odtwarzacze) – wcześniej działało co 80 ms na każdej stronie i zmuszało
  // przeglądarkę do przeliczania układu strony (odczyt innerText).
  if (/(^|\.)(wp|money|o2|pudelek|abczdrowie|dobreprogramy|parenting|fotoblogia|kafeteria|polygamia|gadzetomania|autokult|sportowefakty|jastrzabpost|komorkomania|pysznosci|wawalove|totalmoney)\.pl$/.test(location.hostname)) (function adSkipper() {
    const PL = ".wp-player,wpp-sticky,[class*='player' i]";
    const SKIP = /^\s*(pomi[ńn]( reklam[ęe])?|skip( ad)?s?)(\s*[›>»]+)?\s*$/i;
    const PROMO = /reklama do \d+\s*sek|mo[żz]esz pomin|pomi[ńn]\s+reklam|skip ad/i;
    const inAd = (pl) => {
      if (pl.querySelector("video") === null) return false; // najpierw tani test, dopiero potem tekst
      const t = pl.innerText || "";
      return PROMO.test(t) && !/\d\d:\d\d\s*\/\s*\d\d:\d\d/.test(t);
    };
    document.addEventListener("click", (e) => {
      const pl = e.target.closest && e.target.closest(PL);
      if (!pl || !inAd(pl)) return;
      const txt = (e.target.textContent || "").trim();
      if (SKIP.test(txt) || /pomi[ńn]|skip/i.test(e.target.closest("button,[role=button],div,span,a") ? (e.target.closest("button,[role=button],div,span,a").textContent || "").slice(0, 40) : "") || e.target.closest("button,[role=button]")) return; // przyciski playera działają
      e.stopImmediatePropagation(); e.preventDefault(); // klik w obraz reklamy = nic
    }, true);
    // co 400 ms i tylko odtwarzacze, w których coś gra (odczyt innerText wymusza przeliczenie układu strony)
    setInterval(() => {
      if (document.hidden || !document.querySelector("video")) return;
      document.querySelectorAll(PL).forEach((pl) => {
        if (!pl.classList.contains("ytx-ad") && ![...pl.querySelectorAll("video")].some((v) => !v.paused)) return;
        if (!inAd(pl)) { pl.classList.remove("ytx-ad"); pl.querySelectorAll("video").forEach((v) => { if (v.__ff) { v.__ff = 0; v.playbackRate = 1; } v.__sk = 0; }); return; }
        pl.classList.add("ytx-ad");
        const btn = [...pl.querySelectorAll("button,[role=button],div,span,a")].find((b) => b.children.length < 3 && SKIP.test(b.textContent || "") && b.getClientRects().length);
        if (btn) { btn.click(); return; }
        pl.querySelectorAll("video").forEach((v) => {
          if (v.duration > 0 && v.duration < 150 && isFinite(v.duration)) {
            v.muted = true; v.__ff = 1; v.playbackRate = 16;
            if (v.readyState >= 1 && !v.__sk) { v.__sk = 1; try { v.currentTime = Math.max(0, v.duration - 0.4); } catch (e) {} }
          }
        });
      });
    }, 400);
    // reklama krótkiego wideo: przewiń od razu po wczytaniu metadanych
    document.addEventListener("loadedmetadata", (e) => {
      const v = e.target;
      if (v.tagName !== "VIDEO" || !v.closest(PL) || !(v.duration > 0 && v.duration <= 45)) return;
      setTimeout(() => { const pl = v.closest(PL); if (pl && inAd(pl)) { v.muted = true; v.__ff = 1; v.playbackRate = 16; } }, 30);
    }, true);
  })();

  // 7) Plansza reklamowa WP na cały ekran ("REKLAMA: Przekierowanie za N sekund" + "Przejdź teraz"):
  //    kliknij "Przejdź teraz" (pominięcie planszy); gdy plansza nie zniknie – ukryj ją.
  //    Diagnostyka: JSON.parse(localStorage.ytx_ws) – budowa ostatnio złapanych plansz.
  if (window.top === window && /(^|\.)(wp|money|o2|pudelek|abczdrowie|dobreprogramy|parenting|fotoblogia|kafeteria|polygamia|gadzetomania|autokult|jastrzabpost|komorkomania|pysznosci|wawalove|totalmoney)\.pl$/.test(location.hostname)) {
    const done = new WeakSet();
    const XP = "//*[not(self::script or self::style or self::noscript or self::template)][contains(text(),'rzekierowanie za')]";
    // Cały napis przycisku, nie fragment: "zamknij" w nagłówku ("Przed świętami zamknij okna") otwierało artykuł (do 3.10)
    const SKIPTXT = /^\s*(przejd[źz]\s*(teraz|do\s+(serwisu|strony))|pomi[ńn](\s+reklam[ęe])?|zamknij(\s+reklam[ęe])?)\s*[×✕x›>»]*\s*$/i;
    const find = () => {
      const r = document.evaluate(XP, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      for (let i = 0; i < r.snapshotLength; i++) { const n = r.snapshotItem(i); if (!done.has(n) && n.getClientRects().length) return n; }
      return null;
    };
    const desc = (x) => { const r = x.getBoundingClientRect(); return x.tagName + "#" + x.id + "." + String(x.className).slice(0, 60) + " " + Math.round(r.width) + "x" + Math.round(r.height) + " " + getComputedStyle(x).position; };
    const log = (el, how) => {
      try {
        const ch = [];
        for (let x = el; x && ch.length < 12; x = x.parentElement) ch.push(desc(x));
        const l = JSON.parse(localStorage.getItem("ytx_ws") || "[]");
        l.push({ at: new Date().toISOString(), url: location.href.slice(0, 80), how, ch });
        localStorage.setItem("ytx_ws", JSON.stringify(l.slice(-5)));
      } catch (_) {}
    };
    const coverOf = (el) => { // najwyższy przodek zajmujący prawie cały ekran
      let best = null;
      for (let x = el; x && x !== document.body && x !== document.documentElement; x = x.parentElement) {
        const r = x.getBoundingClientRect();
        if (r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.7) best = x;
      }
      return best;
    };
    const check = () => {
      const t = find();
      if (!t) return;
      done.add(t);
      let box = t, btn = null;
      for (let i = 0; i < 6 && box && !btn; i++) {
        box = box.parentElement;
        if (box && (box === document.body || box.querySelector("main,article,#app-content,#site-header"))) { box = null; break; } // to już cała strona, nie plansza
        btn = box && [...box.querySelectorAll("a,button,[role=button]")].find((b) => SKIPTXT.test(b.textContent || ""));
      }
      const href = btn && btn.tagName === "A" ? btn.getAttribute("href") || "" : "";
      const safe = btn && (!href || href.startsWith("#") || href.startsWith("javascript")); // nigdy link prowadzący na inną stronę
      log(t, btn ? (safe ? "klik" : "obcy-link") : "brak-przycisku");
      if (safe) btn.click();
      setTimeout(() => {
        if (!t.isConnected || !t.getClientRects().length) return;
        const c = coverOf(t) || box;
        if (!c) return;
        c.style.setProperty("display", "none", "important");
        document.documentElement.style.removeProperty("overflow");
        document.body && document.body.style.removeProperty("overflow");
        log(t, "ukryto");
      }, safe ? 500 : 0);
    };
    let tw = 0;
    const soon = () => { if (!tw) tw = setTimeout(() => { tw = 0; try { check(); } catch (_) {} }, 60); };
    const mo = new MutationObserver(soon);
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    setTimeout(() => mo.disconnect(), 30000); // plansza pojawia się tylko na starcie strony
  }

  // 6) Puste sloty reklamowe (zablokowana reklama zostawia białą dziurę): zwiń je.
  if (window.top === window && /(^|\.)(wp|money|o2|pudelek|abczdrowie|dobreprogramy|parenting|fotoblogia|kafeteria|polygamia|gadzetomania|autokult|jastrzabpost|komorkomania|pysznosci|wawalove|totalmoney)\.pl$/.test(location.hostname)) {
    const SLOT = '.rail-container,[class*="wp-screening-placeholder"],[class*="nav-header-height"][class*="sticky"]';
    const empty = (e) => {
      if ((e.innerText || "").trim().length) return false;
      return ![...e.querySelectorAll("img,video,iframe,canvas")].some((i) => {
        const r = i.getBoundingClientRect();
        return r.width > 100 && r.height > 60 && !/placeholder|\.svg/i.test(i.currentSrc || i.src || "");
      });
    };
    const collapseSlots = () => document.readyState === "complete" && document.querySelectorAll(SLOT).forEach((e) => {
      if (e.__ytxs) return;
      const r = e.getBoundingClientRect();
      if (r.height < 40 || r.width < 100) return;
      if (empty(e)) { e.style.setProperty("display", "none", "important"); e.__ytxs = 1; }
    });
    let ts = 0;
    const laterS = () => { if (ts) return; ts = setTimeout(() => { ts = 0; collapseSlots(); }, 300); };
    new MutationObserver(laterS).observe(document.documentElement, { childList: true, subtree: true });
    addEventListener("load", () => { collapseSlots(); setTimeout(collapseSlots, 1000); setTimeout(collapseSlots, 3000); });
  }

  // 3) Reklamy bez stałych selektorów (własne reklamy portali z losowymi nazwami klas):
  //    znajdź etykietę "Reklama"/"Sponsorowane", ukryj kontener z obrazem/ramką i zwiń puste opakowania.
  //    WP: także etykiety ukryte przez stronę (display:none) i "AUTOPROMOCJA"; reklama obok etykiety (rodzeństwo).
  // Strażnik wydajności (samonaprawa): mierzymy własną pracę na stronie. Gdy sprawdzanie etykiet "Reklama"
  // trwa za długo (3 razy > 120 ms albo > 1,5 s łącznie), wyłączamy je na tej stronie na 7 dni
  // (localStorage.ytx_auto = {cecha: czas}) i zapisujemy to w liczniku "Stan" w okienku wtyczki.
  const AUTO = (() => { try { return JSON.parse(localStorage.getItem("ytx_auto") || "{}"); } catch (_) { return {}; } })();
  const autoOff = (k) => AUTO[k] && Date.now() - AUTO[k] < 7 * 864e5;
  const guard = (k) => {
    let slow = 0, total = 0, dead = false;
    return (fn) => (...a) => {
      if (dead) return;
      const t0 = performance.now();
      try { fn(...a); } finally {
        const dt = performance.now() - t0;
        total += dt;
        if (dt > 120) slow++;
        if (slow >= 3 || total > 1500) {
          dead = true;
          try {
            AUTO[k] = Date.now(); localStorage.setItem("ytx_auto", JSON.stringify(AUTO));
            const d = new Date().toISOString().slice(0, 10);
            let h = JSON.parse(localStorage.getItem("ytx_health") || "{}");
            if (h.d !== d) h = { d, strip: 0, ads: 0, skip: 0 };
            h.jank = (h.jank || 0) + 1;
            localStorage.setItem("ytx_health", JSON.stringify(h));
          } catch (_) {}
        }
      }
    };
  };
  if (window.top === window && !autoOff("labels") && !(localStorage.getItem("ytx_off") || "").includes("labels")) {
    const timed = guard("labels");
    const WPH = /(^|\.)(wp|money|o2|pudelek|abczdrowie|dobreprogramy|parenting|fotoblogia|kafeteria|polygamia|gadzetomania|autokult|jastrzabpost|komorkomania|pysznosci|wawalove|totalmoney)\.pl$/.test(location.hostname);
    const LABEL = WPH ? /^\s*(reklama|sponsorowane|sponsored|advertisement|autopromocja)\s*$/i : /^\s*(reklama|sponsorowane|sponsored|advertisement)\s*$/i;
    const PLAYER = '.wp-player,wpp-sticky,.video-placeholder,[class*="player" i],[id*="player" i],[class*="video" i],[class*="wideo" i],[data-testid*="player" i]';
    const SKIPZONE = 'header,nav,footer,[id*="services" i],[class*="menu" i],[class*="footer" i],a[href]';
    const noMedia = (q) => ![...q.querySelectorAll("img,iframe,video,canvas,svg,ins")].some((x) => x.getClientRects().length > 0);
    const bigMedia = (q, minW = 200) => [...q.querySelectorAll("img,iframe,canvas,ins")].some((x) => {
      const r = x.getBoundingClientRect();
      return (r.width >= minW && r.height >= 90) || (r.width >= 120 && r.height >= 240);
    });
    const hide = (c) => { c.style.setProperty("display", "none", "important"); collapse(c); };
    const collapse = (c) => {
      let q = c.parentElement;
      for (let i = 0; i < 3 && q && q !== document.body && q !== document.documentElement; i++) {
        if (q.getBoundingClientRect().height > 900 || q.matches(PLAYER) || q.querySelector("video")) break;
        const txt = [...q.children].filter((n) => getComputedStyle(n).display !== "none").map((n) => n.innerText || "").join("").trim();
        if (txt.length === 0 && noMedia(q)) { q.style.setProperty("display", "none", "important"); q = q.parentElement; } else break;
      }
    };
    const okBox = (p) => {
      const pr = p.getBoundingClientRect();
      return !(pr.height > 800 || pr.width > innerWidth * 1.01 || (p.innerText || "").length > 240);
    };
    // etykieta ukryta przez stronę: pierwszy przodek z dużym obrazem/ramką reklamy
    const hiddenLabel = (el) => {
      if (el.closest(SKIPZONE)) return true;
      let c = el;
      for (let i = 0; i < 8; i++) {
        const p = c.parentElement;
        if (!p || p === document.body || p === document.documentElement) return false;
        c = p;
        if (c.getClientRects().length === 0) continue; // przodek też ukryty – idź wyżej
        if (!okBox(c) || c.matches(PLAYER) || c.querySelector("video," + PLAYER)) return false;
        if (bigMedia(c)) { hide(c); return true; }
      }
      return false;
    };
    // reklama tuż obok etykiety (np. "REKLAMA" jako zakładka nad banerem)
    const siblingAd = (el) => {
      let c = el;
      for (let i = 0; i < 3 && c; i++, c = c.parentElement) {
        for (const s of [c.nextElementSibling, c.previousElementSibling]) {
          if (!s || s.matches(PLAYER) || s.querySelector("video," + PLAYER) || (s.innerText || "").length > 240) continue;
          if (bigMedia(s, 300)) { hide(s); c.style.setProperty("display", "none", "important"); return true; }
        }
      }
      return false;
    };
    // Sprawdzenie jednej etykiety; zwraca true, gdy sprawa załatwiona (nie trzeba ponawiać)
    const checkLabel = (el) => {
      if (!el.isConnected || el.children.length > 0 || (el.__ytx || 0) >= 12 || !LABEL.test(el.textContent)) return true;
      if (el.closest(PLAYER)) { el.__ytx = 9; return true; } // "Reklama" w odtwarzaczu – nie ruszaj playera
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) {
        if (WPH && hiddenLabel(el)) { el.__ytx = 9; return true; }
        el.__ytx = (el.__ytx || 0) + 1; return false; // jeszcze nie wyrenderowany – spróbuj później
      }
      if (r.width > 260 || r.height > 40) { el.__ytx = 9; return true; }
      if (el.closest("footer,nav")) { el.__ytx = 9; return true; }
      let c = el;
      for (let i = 0; i < 6; i++) {
        const p = c.parentElement;
        if (!p || p === document.body || p === document.documentElement || !okBox(p)) break;
        c = p;
        if (c.matches(PLAYER) || c.querySelector("video," + PLAYER)) break; // kontener z filmem/playerem – nigdy nie ukrywaj
        if (c.querySelector("iframe,img,ins,canvas") && c.getBoundingClientRect().height >= 90) { hide(c); el.__ytx = 9; return true; }
      }
      if (WPH && siblingAd(el)) { el.__ytx = 9; return true; }
      el.__ytx = (el.__ytx || 0) + 1; // kontener mógł jeszcze nie dostać obrazu – ponów później
      return false;
    };
    const TAGS = "span,div,p,small,b,i,strong,label,h6,em";
    const TAG_RE = /^(SPAN|DIV|P|SMALL|B|I|STRONG|LABEL|H6|EM)$/;
    const retry = new Set();
    // kandydaci: liście z krótkim tekstem pasującym do etykiety (bez odczytu układu strony)
    const gather = (root, out) => {
      if (root.nodeType !== 1) return;
      if (TAG_RE.test(root.tagName) && root.children.length === 0) { if (LABEL.test(root.textContent)) out.push(root); return; }
      const l = root.getElementsByTagName("*");
      if (l.length > 4000) { for (const el of root.querySelectorAll(TAGS)) if (el.children.length === 0 && LABEL.test(el.textContent)) out.push(el); return; }
      for (let i = 0; i < l.length; i++) { const el = l[i]; if (TAG_RE.test(el.tagName) && el.children.length === 0 && LABEL.test(el.textContent)) out.push(el); }
    };
    let lastWall = 0;
    const run = (cands) => {
      for (const el of retry) cands.push(el);
      retry.clear();
      for (const el of cands) if (!checkLabel(el)) retry.add(el);
      if (WPH && performance.now() - lastWall > 2000) { lastWall = performance.now(); wallpaper(); }
    };
    const sweep = timed(() => { const c = []; if (document.body) gather(document.body, c); run(c); }); // pełne – tylko kilka razy przy wczytaniu
    // Po zmianach na stronie sprawdzamy WYŁĄCZNIE dodane fragmenty, w wolnej chwili przeglądarki.
    // (Wcześniej każda zmiana = przegląd wszystkich elementów strony + pomiary układu – zacięcia przy przewijaniu
    //  długich stron i stron, które ciągle się zmieniają.)
    const added = [];
    let queued = false;
    const idle = window.requestIdleCallback ? (f, o) => window.requestIdleCallback(f, o) : ((f) => setTimeout(f, 50));
    const flushAdded = timed(() => {
      queued = false;
      if (document.hidden) { added.length = 0; return; }
      const roots = added.splice(0, added.length), c = [];
      for (const n of roots) if (n.isConnected) gather(n, c);
      if (c.length || retry.size) run(c);
    });
    // Nowe fragmenty: najpierw szybkie sprawdzenie (do 4 ms) w TEJ SAMEJ klatce, przed wyświetleniem – reklama z etykietą
    // nie zdąży mignąć. Reszta i ponowienia – w wolnej chwili, jak dotąd.
    let fast = false;
    const fastAdded = timed(() => {
      fast = false;
      const c = [], t0 = performance.now();
      let i = 0;
      while (i < added.length && performance.now() - t0 < 4) { const n = added[i++]; if (n.isConnected) gather(n, c); }
      added.splice(0, i);
      for (const el of c) if (!checkLabel(el)) retry.add(el);
      if (!queued && (added.length || retry.size)) { queued = true; idle(flushAdded, { timeout: 400 }); }
    });
    new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType === 1) added.push(n);
          else if (n.nodeType === 3 && m.target.nodeType === 1 && n.data.length < 30) added.push(m.target); // tekst etykiety wstawiony później
        }
      }
      if (added.length > 5000) added.splice(0, added.length - 5000);
      if (!fast && added.length) { fast = true; requestAnimationFrame(fastAdded); }
    }).observe(document.documentElement, { childList: true, subtree: true });
    // obraz/ramka właśnie się wczytały: etykieta "Reklama" czekająca w tym samym bloku jest sprawdzana przed wyświetleniem
    document.addEventListener("load", (e) => {
      const t = e.target;
      if (!retry.size || !t || !/^(IMG|IFRAME)$/.test(t.tagName)) return;
      const near = [];
      for (const el of retry) { let p = el; for (let i = 0; i < 7 && p; i++, p = p.parentElement) if (p.contains(t)) { near.push(el); break; } }
      if (near.length) requestAnimationFrame(timed(() => { for (const el of near) if (checkLabel(el)) retry.delete(el); }));
    }, true);
    // WP: tapeta reklamowa w tle strony (duży obraz tła na całą szerokość w górnych warstwach strony)
    const wallpaper = () => {
      for (const e of document.querySelectorAll("html, body, body > *, body > * > *, body > * > * > *")) {
        if (e.__ytxBg) continue;
        const cs = getComputedStyle(e);
        if (!/url\(/.test(cs.backgroundImage)) continue;
        const r = e.getBoundingClientRect();
        if (e !== document.documentElement && e !== document.body && (r.width < innerWidth * 0.9 || r.height < 500)) continue;
        e.__ytxBg = 1;
        e.style.setProperty("background-image", "none", "important");
      }
    };
    document.addEventListener("DOMContentLoaded", sweep); addEventListener("load", () => { sweep(); setTimeout(sweep, 800); setTimeout(sweep, 2500); setTimeout(sweep, 6000); });
  }
}
