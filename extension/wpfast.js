// Portale WP (wp.pl, money.pl, o2.pl, pudelek.pl…):
// 1) sloty reklamowe ukrywane w chwili wstawienia do strony (przed pierwszym wyświetleniem),
// 2) odblokowanie przewijania, gdy ukryta plansza reklamowa zostawiła zablokowaną stronę.
(() => {
  if (window.top !== window || self.__akWp) return;
  self.__akWp = 1;
  let OFF = "";
  try { OFF = localStorage.getItem("ytx_off") || ""; } catch (_) {}

  // Slot reklamowy WP: pierwsza klasa to losowy 10-literowy token z wielkimi i małymi literami,
  // a bezpośrednie dziecko to znacznik "div.h-0" (klasy zmieniają się przy każdym wczytaniu, ta budowa nie).
  const TOKEN = /^(?=[A-Za-z]{10}$)(?=.*[A-Z])(?=.*[a-z])/;
  const isSlot = (e) => e && e.tagName === "DIV" && TOKEN.test(e.classList[0] || "") && !!e.querySelector(":scope > div.h-0");
  const hide = (e) => { if (!e.__akh) { e.__akh = 1; e.style.setProperty("display", "none", "important"); } };
  const check = (n) => {
    if (n.nodeType !== 1 || n.tagName !== "DIV") return;
    if (n.classList.contains("h-0")) { if (isSlot(n.parentElement)) hide(n.parentElement); return; }
    if (isSlot(n)) return hide(n);
    if (n.firstElementChild) for (const h of n.querySelectorAll("div.h-0")) if (isSlot(h.parentElement)) hide(h.parentElement);
  };
  if (!OFF.includes("wpslot")) {
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) check(n); })
      .observe(document.documentElement, { childList: true, subtree: true });
  }

  // Domyślna odmowa (wp.css) ukrywa nieznane bloki wstawiane wprost do <body>. Wyjątek: okno, które pojawia się
  // tuż po kliknięciu lub klawiszu użytkownika i nie jest podpisane jako reklama – to jego okno, pokazujemy je.
  // 3.13: okno "Wyłącz adblocka i zezwól na reklamy" wyskakiwało tuż po kliknięciu i korzystało z tego wyjątku – zasłaniało
  // wp.pl i Program TV. Takie okna rozpoznajemy po treści (także gdy treść dojdzie później) i nigdy ich nie pokazujemy.
  const WALL = /adblock|ad-block|blok(uje|ujesz|owani[ae]|er[a-z]*)\s+reklam|u[żz]ywasz\s+(programu\s+)?blok|zezw[óo]l na reklamy/i;
  {
    let acted = -1e9;
    const act = (e) => { if (e.isTrusted) acted = performance.now(); };
    for (const t of ["pointerdown", "keydown"]) addEventListener(t, act, { capture: true, passive: true });
    const isAd = (n) => { const t = n.textContent || ""; return WALL.test(t) || /\breklama\b/i.test(t); };
    const wall = (n) => { // okno o blokerze: niewidoczne i nieklikalne, strona pod nim działa dalej
      if (n.hasAttribute("data-adk-wall") || getComputedStyle(n).position !== "fixed" || !WALL.test(n.textContent || "")) return false;
      n.removeAttribute("data-adk-ok"); n.setAttribute("data-adk-wall", "");
      return true;
    };
    const follow = (n) => { // okno otwarte przez użytkownika obserwujemy jeszcze chwilę – treść bywa dokładana później
      const fo = new MutationObserver(() => { if (wall(n) || isAd(n)) { n.removeAttribute("data-adk-ok"); fo.disconnect(); } });
      fo.observe(n, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style"] });
      setTimeout(() => fo.disconnect(), 20000);
    };
    const bo = new MutationObserver((ms) => {
      const mine = performance.now() - acted <= 1500;
      for (const m of ms) for (const n of m.addedNodes) {
        if (n.nodeType !== 1 || !/^(DIV|IMG|SECTION|ASIDE|DIALOG)$/.test(n.tagName)) continue;
        if (wall(n)) continue;
        if (mine && /^(DIV|IMG)$/.test(n.tagName) && !isAd(n)) n.setAttribute("data-adk-ok", "");
        follow(n);
      }
    });
    const on = () => { if (document.body) bo.observe(document.body, { childList: true }); };
    if (document.body) on(); else document.addEventListener("DOMContentLoaded", on, { once: true });
  }

  // Okno zgód WP ("Cenimy Twoją prywatność", pojawia się też dopiero po przewinięciu strony):
  // od razu niewidoczne, a w tle "Ustawienia zaawansowane" → "Zapisz" bez zmieniania przełączników
  // (zgody nieobowiązkowe są tam domyślnie wyłączone). WP zapamiętuje decyzję – okno nie wraca.
  // Nigdy nie klikamy "Akceptuję…" ani "Włączam wszystko". Wyłączenie: ytx_off=wpcmp.
  if (!OFF.includes("wpcmp")) {
    const txt = (b) => (b.textContent || "").replace(/\s+/g, " ").trim();
    const btn = (root, re) => [...root.querySelectorAll("button")].find((b) => re.test(txt(b)));
    const isCmp = (e) => e.querySelector('a[href*="holding.wp.pl"]') || /Cenimy Twoją prywatność|Ustawienia zaawansowane/.test(e.textContent || "");
    // ekran "zapłać albo zaakceptuj" (wp.pl po odmowie): NIC nie klikamy – tylko chowamy okno
    const PAY = /Nadal odrzucam|chcę zapłacić|jednak akceptuję zgody|Odrzucam zgody i płacę/i;
    const hideNow = (ov) => {
      ov.__adkCmp = 2;
      ov.style.setProperty("display", "none", "important");
      for (const e of [document.documentElement, document.body]) if (e) { e.style.removeProperty("overflow"); e.style.setProperty("overflow", "auto", "important"); }
    };
    const bump = () => {
      try {
        const d = new Date().toISOString().slice(0, 10);
        let h = JSON.parse(localStorage.getItem("ytx_health") || "{}");
        if (h.d !== d) h = { d };
        h.cmp = (h.cmp || 0) + 1;
        localStorage.setItem("ytx_health", JSON.stringify(h));
      } catch (_) {}
    };
    let tries = 0;
    const handle = (ov) => {
      if (PAY.test(ov.textContent || "")) return hideNow(ov);
      if (ov.__adkCmp || tries >= 3) return;
      ov.__adkCmp = 1; tries++;
      ov.style.setProperty("visibility", "hidden", "important"); // bez mignięcia okna
      const adv = btn(ov, /^Ustawienia zaawansowane$/i);
      if (adv) adv.click();
      let n = 0;
      const step = () => {
        if (PAY.test(ov.textContent || "")) return hideNow(ov);
        const save = btn(ov, /^Zapisz$/i);
        if (save) { save.click(); bump(); }
        else if (++n < 40) return setTimeout(step, 100);
        // zapas: gdyby okno zostało (np. ekran płatności, zmieniona budowa) – usuń je z widoku i odblokuj przewijanie
        setTimeout(() => { if (ov.isConnected && ov.__adkCmp !== 2) hideNow(ov); }, 2500);
      };
      setTimeout(step, 150);
    };
    const scan = () => {
      if (!document.body) return;
      for (const e of document.body.children) {
        if (e.tagName !== "DIV" || e.__adkCmp === 2 || getComputedStyle(e).position !== "fixed") continue;
        if (PAY.test(e.textContent || "")) hideNow(e);
        else if (!e.__adkCmp && isCmp(e) && btn(e, /^Ustawienia zaawansowane$/i)) handle(e);
      }
    };
    let tm = 0;
    new MutationObserver(() => { if (!tm) tm = setTimeout(() => { tm = 0; scan(); }, 120); })
      .observe(document.documentElement, { childList: true, subtree: true });
  }

  // Blokada przewijania: plansza reklamowa ustawia body na position:absolute o wysokości ekranu
  // (albo overflow:hidden) i zdejmuje to dopiero po kilkunastu sekundach. Gdy plansza jest ukryta
  // (nic nie zasłania ekranu), od razu przywracamy normalne przewijanie.
  if (OFF.includes("wpscroll")) return;
  const covered = () => { // widoczna nakładka na większość ekranu (np. okno zgód) – wtedy blokada jest zamierzona
    for (const e of document.elementsFromPoint(innerWidth / 2, innerHeight / 2)) {
      if (e === document.body || e === document.documentElement) break;
      const s = getComputedStyle(e);
      if (s.position !== "fixed" || s.visibility === "hidden" || +s.opacity < 0.1) continue;
      const r = e.getBoundingClientRect();
      if (r.width >= innerWidth * 0.6 && r.height >= innerHeight * 0.6) return true;
    }
    return false;
  };
  const locked = () => {
    const b = document.body, h = document.documentElement;
    if (!b) return false;
    const bs = getComputedStyle(b), hs = getComputedStyle(h);
    return /hidden|clip/.test(bs.overflowY + " " + hs.overflowY) || bs.position === "fixed" || bs.position === "absolute";
  };
  const set = (e, p) => { for (const k in p) e.style.setProperty(k, p[k], "important"); };
  const unlock = () => {
    if (!document.body || !locked() || covered()) return;
    set(document.documentElement, { overflow: "visible", height: "auto" });
    set(document.body, { overflow: "visible", position: "static", height: "auto", "max-height": "none", top: "auto" });
  };
  // Sprawdzamy TYLKO gdy strona zmienia klasę/styl <html> albo <body> (tak zakłada blokadę) oraz gdy kółko myszy
  // nie przesunęło strony. (Wcześniej co 300 ms i przy każdym ząbku kółka – każdy odczyt stylów wymuszał
  // przeliczanie całej strony: ~0,2 s procesora na dobreprogramy.pl w kilka sekund przewijania.)
  let raf = 0;
  const soon = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; unlock(); }); };
  const mo = new MutationObserver(soon);
  const watch = () => {
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
  };
  watch();
  if (!document.body) document.addEventListener("DOMContentLoaded", () => { watch(); soon(); }, { once: true });
  addEventListener("load", soon, { once: true });
  let wt = 0;
  const onWheel = () => {
    if (wt) return;
    const y = scrollY;
    wt = setTimeout(() => { wt = 0; if (scrollY === y) unlock(); }, 200); // kółko nic nie przewinęło = może blokada
  };
  for (const t of ["wheel", "keydown", "touchstart"]) addEventListener(t, onWheel, { capture: true, passive: true });
  setTimeout(() => mo.disconnect(), 120000);
})();
