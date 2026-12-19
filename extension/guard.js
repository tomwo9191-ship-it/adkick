// Wspólne zasady ręcznego ukrywania (picker.js zapisuje reguły, cosmetic.js je nakłada):
// co jest główną treścią strony (nigdy nie ukrywamy) i które nazwy naprawdę wskazują element.
(() => {
  if (self.__adkSel) return;
  const size = (e) => e.getElementsByTagName("*").length + 1;
  const MAIN = "main,[role=main],ytd-app,ytd-page-manager,#app-content";
  const fixed = (e) => { for (let x = e; x && x !== document.body && x !== document.documentElement; x = x.parentElement) if (getComputedStyle(x).position === "fixed") return true; return false; };
  // Główna treść: ukrycie tego elementu zostawiłoby białą albo prawie pustą stronę
  const main = (el) => {
    const b = document.body;
    if (!el || el === b || el === document.documentElement || el === document.head) return true;
    if (!b || !b.contains(el)) return false;
    const all = size(b);
    if (all < 25) return false; // strona z kilkoma elementami – brak podstaw do oceny
    const share = size(el) / all;
    if (fixed(el)) return share > 0.8; // okno nad stroną wolno ukryć
    if (share > 0.45 || ((el.matches(MAIN) || el.querySelector(MAIN)) && share > 0.1)) return true;
    const h = document.querySelector("h1");
    if (h && el.contains(h)) { // artykuł: nagłówek razem z większością akapitów
      const p = b.getElementsByTagName("p");
      let k = 0;
      for (const x of p) if (el.contains(x)) k++;
      if (p.length >= 4 && k / p.length > 0.5) return true;
    }
    return false;
  };
  // nazwy losowane przy wydaniu/wczytaniu strony
  const random = (t) => !/\d{2,}x\d{2,}/.test(t) && (/\d{4,}/.test(t) || /^(sc|css|jsx|svelte)-/.test(t) || /[:[\]/%!@]/.test(t) ||
    (/^[a-z0-9]{5,12}$/.test(t) && (t.match(/[a-z]\d|\d[a-z]/g) || []).length >= 2) ||
    (t.length <= 12 && !/[-_]/.test(t) && ((t.match(/[a-z][A-Z]/g) || []).length >= 3 || (/\d/.test(t) && /[A-Z]/.test(t) && /[a-z]/.test(t)) || (t.length <= 6 && /[a-z][A-Z]|[A-Z]{2}[a-z]/.test(t)))));
  // nazwy opisujące tylko wygląd (Tailwind, Bootstrap…) – ma je pół strony, więc niczego nie wskazują
  const util = (t) => /^(flex|inline|block|grid|table|contents|relative|absolute|fixed|sticky|static|container|wrapper|inner|outer|content|main|page|row|col|column|columns|hidden|visible|clearfix|group|peer|grow|shrink|truncate|uppercase|italic|underline|antialiased|rounded|border|shadow|transition|center|left|right|top|bottom|full|wrap)$/i.test(t) ||
    /^-?(w|h|m|p|[mp][trblxy]|gap|space|text|bg|items|justify|self|place|content|rounded|border|shadow|overflow|z|top|left|right|bottom|inset|min|max|leading|tracking|font|order|aspect|object|opacity|duration|ease|cursor|pointer|select|size|basis|grow|shrink|flex|grid|col|row|inline|translate|scale|rotate|fill|stroke|ring|outline|divide|whitespace|break|line|d|g|float|align|position|xs|sm|md|lg|xl)-/.test(t);
  // Czy człon selektora wskazuje konkretny element (id, własna klasa, atrybut, własny znacznik), a nie tylko pozycję
  const strong = (part) => {
    if (/#|\[/.test(part) || /^[a-z]+-/.test(part)) return true;
    return (part.replace(/:nth-of-type\(\d+\)/g, "").match(/\.(?:\\.|[\w-])+/g) || []).some((c) => { const n = c.slice(1).replace(/\\/g, ""); return !random(n) && !util(n); });
  };
  const weak = (sel) => !sel.split(" > ").slice(-2).some(strong);
  self.__adkSel = { main, fixed, random, util, strong, weak };
})();
