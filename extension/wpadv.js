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
