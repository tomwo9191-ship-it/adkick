// WP blokuje kółko myszy/klawisze przy wczytaniu strony (klasa Scroll: wheel/touchmove → preventDefault),
// a po powrocie "wstecz" aż do wyświetlenia reklamy nr 3 – przy zablokowanych reklamach trwa to wiele sekund.
// Nie pozwalamy podpiąć tej blokady (tylko jej funkcji o nazwach "preventDefault"/"preventScrollKeys").
(() => {
  const TYPES = /^(wheel|mousewheel|DOMMouseScroll|touchmove|keydown)$/;
  const oa = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (t, f, o) {
    if (f && TYPES.test(t) && (this === window || this === document) && /^(bound )?(preventDefault|preventScrollKeys)$/.test(f.name || "")) return;
    return oa.call(this, t, f, o);
  };
  try { // dodatkowo: zerowy czas blokady w konfiguracji strony
    let cfg;
    Object.defineProperty(window, "__INIT_CONFIG__", { configurable: true, get: () => cfg, set: (v) => { if (v && typeof v === "object") v.scrollLockTimeout = 0; cfg = v; } });
  } catch (_) {}
})();
// Odtwarzacz wideo WP: wyłącz flagę reklamy w odpowiedzi API (clip.adv) – wtedy nie ma reklamy przed filmem.
(() => {
  const RE = /wideo\.wp\.pl\/api\/v\d+\/embed\//;
  const fix = (s) => (typeof s === "string" && s.includes('"adv"') ? s.replace(/"adv"\s*:\s*true/g, '"adv":false') : s);
  const of = window.fetch;
  window.fetch = function (...a) {
    const u = String((a[0] && a[0].url) || a[0] || "");
    const p = of.apply(this, a);
    if (!RE.test(u)) return p;
    return p.then(async (r) => {
      try {
        const t = fix(await r.clone().text());
        return new Response(t, { status: r.status, statusText: r.statusText, headers: r.headers });
      } catch (e) { return r; }
    });
  };
  const oj = Response.prototype.json;
  Response.prototype.json = function () {
    const u = this.url || "";
    return oj.call(this).then((d) => { if (RE.test(u) && d && d.clip) d.clip.adv = false; return d; });
  };
  const op = JSON.parse;
  JSON.parse = function (s, r) { return op.call(JSON, fix(s), r); };
  const ox = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    if (RE.test(String(u))) this.addEventListener("readystatechange", () => {
      if (this.readyState === 4) { try { const t = fix(this.responseText); Object.defineProperty(this, "responseText", { value: t }); Object.defineProperty(this, "response", { value: t }); } catch (e) {} }
    });
    return ox.apply(this, arguments);
  };
})();
