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
  const addStyle = (css) => {
    if (!css) return;
    const st = document.createElement("style");
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  };

  const seen = new Set();
  let pend = [], timer = 0, ready = false, stopped = false;
  const add = (k) => { if (!seen.has(k)) { seen.add(k); pend.push(k); } };
  const collect = (el) => {
    const id = el.id;
    if (id && typeof id === "string") add("i" + id);
    const cl = el.classList;
    if (cl) for (let i = 0; i < cl.length; i++) add("c" + cl[i]);
  };
  const scan = (root) => {
    collect(root);
    const l = root.querySelectorAll("[id],[class]");
    for (let i = 0; i < l.length; i++) collect(l[i]);
  };
  const flush = () => {
    timer = 0;
    if (!ready || stopped || !pend.length) return;
    const toks = pend;
    pend = [];
    send({ type: "ytx-gen", host, toks }).then((r) => addStyle(r.css));
  };
  const schedule = () => { if (!timer && ready) timer = setTimeout(flush, seen.size < 3000 ? 15 : 120); };

  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "attributes") { collect(m.target); continue; } // klasa/id nadane po wstawieniu
      for (const n of m.addedNodes) if (n.nodeType === 1) scan(n);
    }
    if (pend.length) schedule();
  });
  if (OFF.includes("gen") || HOSTONLY) stopped = true; // diagnostyka: bez ogólnych selektorów
  else mo.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "id"] });
  if (document.documentElement) scan(document.documentElement);

  // Pamięć podręczna CSS tej strony (zapisuje ją service worker): ukrycie reklam od pierwszej klatki,
  // bez czekania na wybudzenie service workera (~0,1–0,3 s)
  let cached = null;
  try {
    chrome.storage.local.get("c:" + host).then((o) => {
      const v = o && o["c:" + host];
      if (v && !stopped && !cached) { self.__ytxCacheMs = Math.round(performance.now()); cached = document.createElement("style"); cached.textContent = v; (document.head || document.documentElement).appendChild(cached); }
    }, () => {});
  } catch (_) {}
  const t0 = performance.now();
  send({ type: "ytx-init", host, hostOnly: HOSTONLY }).then((r) => {
    self.__ytxInitMs = Math.round(performance.now() - t0); self.__ytxInitAt = Math.round(performance.now()); self.__ytxT0 = Math.round(t0); // diagnostyka: czas do wstrzyknięcia CSS
    if (r.paused) { if (cached) cached.remove(); cached = 1; stopped = true; mo.disconnect(); seen.clear(); pend = []; resolve({ paused: true }); return; }
    addStyle(r.css);
    ready = true;
    resolve({ paused: false });
    flush();
  });
})();
