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
  // natychmiast, gdy użytkownik próbuje przewinąć, oraz co chwilę przez pierwsze 40 s
  // (przy kółku myszy: najwyżej raz na klatkę i nie częściej niż co 250 ms – każdy odczyt stylów przy każdym
  //  "ząbku" kółka wymuszał przeliczanie strony w trakcie przewijania)
  const EV = ["wheel", "keydown", "touchstart"];
  let raf = 0, last = 0;
  const soon = () => {
    if (raf || performance.now() - last < 250) return;
    raf = requestAnimationFrame(() => { raf = 0; last = performance.now(); unlock(); });
  };
  for (const t of EV) addEventListener(t, soon, { capture: true, passive: true });
  const iv = setInterval(unlock, 300);
  setTimeout(() => { clearInterval(iv); for (const t of EV) removeEventListener(t, soon, { capture: true }); }, 40000);
})();
