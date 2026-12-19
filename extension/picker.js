// Ręczne ukrywanie elementu: uruchamiane z okienka wtyczki ("Ukryj element na stronie").
// Najedź → podświetlenie, kliknij → wybór, potem Ukryj / Szerzej / Węziej. Klawisze: Enter, ↑, ↓, Esc.
// Zapis: storage.local "u:<strona>" = lista selektorów; nakłada je cosmetic.js (od razu i przy każdej wizycie).
(() => {
  if (self.__adkPicker) { self.__adkPicker(); return; }
  const site = location.hostname.toLowerCase().replace(/^www\./, "");
  const KEY = "u:" + site, MAX = 200;

  // ---------- Selektor odporny na losowe nazwy klas (zmieniają się przy każdym wydaniu strony) ----------
  const G = self.__adkSel; // guard.js: główna treść strony, nazwy losowe i nazwy samego wyglądu
  const STATE = /^(active|visible|hidden|open|opened|show|shown|selected|current|hover|focus|loaded|loading|lazy\w*|is-\w+|has-\w+|js-\w+|ng-\w+|ytx-\w+)$/i;
  const random = G.random;
  const classSel = (c) => {
    const m = /^(.{3,}?_{1,2})(?=[\w-]*[A-Z0-9])[\w-]{5,6}$/.exec(c); // moduły CSS: Karta_tytul__x3Yz1 → [class*="Karta_tytul__"]
    if (m) return '[class*="' + m[1].replace(/["\\]/g, "\\$&") + '"]';
    return random(c) || STATE.test(c) ? "" : "." + CSS.escape(c);
  };
  const part = (el) => {
    if (el.id && !random(el.id) && !/\d{3,}/.test(el.id)) return "#" + CSS.escape(el.id);
    const tid = el.getAttribute("data-testid");
    if (tid && !random(tid) && !/\d{3,}/.test(tid)) return el.tagName.toLowerCase() + '[data-testid="' + tid.replace(/["\\]/g, "\\$&") + '"]';
    const all = [...el.classList], own = all.filter((c) => !G.util(c)).map(classSel).filter(Boolean);
    const cls = (own.length ? own : all.map(classSel).filter(Boolean)).slice(0, 3).join("");
    return el.tagName.toLowerCase().replace(/[^\w-]/g, "\\$&") + cls;
  };
  const count = (s) => { try { return document.querySelectorAll(s).length; } catch (_) { return 0; } };
  const nth = (el) => {
    const same = [...(el.parentElement ? el.parentElement.children : [])].filter((x) => x.tagName === el.tagName);
    return same.length > 1 ? ":nth-of-type(" + (same.indexOf(el) + 1) + ")" : "";
  };
  // selektor pasujący tylko do tego elementu
  const exact = (el) => {
    let s = "";
    for (let x = el; x && x !== document.documentElement; x = x.parentElement) {
      let p = part(x);
      if (x === document.body) p = "body";
      else if (x.parentElement && [...x.parentElement.children].filter((y) => y.matches(p)).length > 1) p += p[0] === "#" ? "" : nth(x);
      s = s ? p + " > " + s : p;
      if (count(s) === 1 && !G.weak(s) && !/nth-of-type\(\d+\)$/.test(p)) return s; // sama pozycja to za mało – dołóż rodzica
    }
    return count(s) === 1 ? s : "";
  };
  // Reguła do zapisania. Gdy element da się wskazać tylko pozycją ("trzeci blok"), działa wyłącznie na tej podstronie –
  // gdzie indziej w tym miejscu jest zwykła treść (do 3.12 robiły się przez to białe strony).
  const ruleOf = (el, layer) => {
    const s = exact(el);
    if (!s) return null;
    const r = { s };
    if (G.weak(s) || /:nth-of-type\(\d+\)$/.test(s)) r.p = location.pathname;
    if (layer) r.o = 1;
    return r;
  };
  // selektor wszystkich podobnych – tylko po własnej, nielosowej nazwie i nigdy, gdy objąłby treść strony
  const similar = (el) => {
    const p = part(el);
    if (p[0] === "#" || !G.strong(p) || count(p) < 2) return "";
    const l = [...document.querySelectorAll(p)];
    return l.some(G.main) || l.reduce((n, e) => n + e.getElementsByTagName("*").length + 1, 0) > document.body.getElementsByTagName("*").length * 0.4 ? "" : p;
  };
  // Okno nad stroną (zgody, "wyłącz adblocka", newsletter): najwyższy przodek position:fixed na większość ekranu
  const layerOf = (el) => {
    let best = null;
    for (let x = el; x && x !== document.body && x !== document.documentElement; x = x.parentElement) {
      if (getComputedStyle(x).position !== "fixed") continue;
      const r = x.getBoundingClientRect();
      if (r.width * r.height > innerWidth * innerHeight * 0.5) best = x;
    }
    return best && !G.main(best) ? best : null;
  };

  // ---------- Warstwa wyboru (zamknięty shadow DOM – style strony jej nie ruszą) ----------
  const el = (tag, css, text) => { const e = document.createElement(tag); e.style.cssText = css; if (text) e.textContent = text; return e; };
  let host, box, panel, info, row, cur = null, locked = false, all = false;
  const under = (x, y) => document.elementsFromPoint(x, y).find((e) => e !== host && e !== document.documentElement && e !== document.body) || null;
  let endT = 0;
  const block = (on) => { clearTimeout(endT); host.style.pointerEvents = on ? "auto" : "none"; }; // warstwa zasłania stronę tylko w czasie wybierania
  const draw = () => {
    if (!cur || !cur.isConnected) { box.style.display = "none"; return; }
    const r = cur.getBoundingClientRect();
    box.style.cssText = "position:fixed;pointer-events:none;box-sizing:border-box;border:2px solid #d4a843;background:rgba(212,168,67,.25);border-radius:3px;" +
      `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
  };
  const BTN = "all:initial;font:600 13px system-ui,'Segoe UI',sans-serif;padding:7px 12px;border-radius:6px;cursor:pointer;";
  const button = (text, fn, main) => {
    const b = el("button", BTN + (main ? "background:#d4a843;color:#1d1d1d" : "background:#3a3a3a;color:#f2f2f2"), text);
    b.onclick = (e) => { e.stopPropagation(); fn(); };
    b.onfocus = () => { b.style.outline = "2px solid #fff"; }; b.onblur = () => { b.style.outline = "none"; };
    return b;
  };
  const render = (text, buttons) => { info.textContent = text; row.replaceChildren(...buttons); };
  const pickMode = () => {
    block(true); locked = false; all = false; cur = null; draw();
    render("Najedź na reklamę lub element i kliknij, żeby go wybrać.", [button("Zamknij", close)]);
  };
  const chosen = () => {
    draw();
    const sim = similar(cur), n = sim ? count(sim) : 0;
    if (!sim) all = false;
    const r = cur.getBoundingClientRect();
    const big = r.width * r.height > innerWidth * innerHeight * 0.6;
    if (G.main(cur)) {
      render("To główna część strony – po ukryciu zostałaby biała strona. Wybierz mniejszy element.", [button("Wybierz inny", pickMode, true), button("Węziej", narrower), button("Zamknij", close)]);
      return;
    }
    render(layerOf(cur) === cur ? "Ukryć to okno i odblokować stronę?" : big ? "To duża część strony – na pewno ukryć?" : "Ukryć zaznaczony element?" + (all ? " (razem " + n + " podobnych)" : ""), [
      button("Ukryj", hide, true), button("Szerzej", wider), button("Węziej", narrower),
      ...(sim ? [button((all ? "✓ " : "") + "Wszystkie podobne (" + n + ")", () => { all = !all; chosen(); })] : []),
      button("Wybierz inny", pickMode)]);
  };
  const trail = [];
  const wider = () => { const p = cur && cur.parentElement; if (p && p !== document.body && p !== document.documentElement) { trail.push(cur); cur = p; all = false; chosen(); } };
  const narrower = () => { const p = trail.pop(); if (p && p.isConnected) { cur = p; all = false; chosen(); } };
  const load = async () => { const o = await chrome.storage.local.get(KEY); return Array.isArray(o[KEY]) ? o[KEY] : []; };
  const selOf = (x) => (typeof x === "string" ? x : x && x.s);
  const save = async (add, drop) => {
    const gone = new Set([...drop, ...add].map((r) => r.s + "|" + (r.p || "")));
    const list = (await load()).filter((x) => !gone.has(selOf(x) + "|" + ((x && x.p) || "")));
    await chrome.storage.local.set({ [KEY]: [...list, ...add].slice(-MAX) });
    if (self.__adkUserCss) await self.__adkUserCss();
  };
  const text = () => (document.body.innerText || "").replace(/\s+/g, " ").length;
  const paused = (ms) => new Promise((r) => setTimeout(r, ms));
  const hide = async () => {
    if (!cur) return;
    if (G.main(cur)) return chosen();
    const layer = layerOf(cur) === cur, sim = all && similar(cur), rule = sim ? { s: sim } : ruleOf(cur, layer);
    if (!rule) { render("Tego elementu nie da się jednoznacznie wskazać – spróbuj „Szerzej”.", [button("Szerzej", wider), button("Wybierz inny", pickMode)]); return; }
    const before = text(), rules = [rule];
    trail.length = 0; cur = null; draw(); locked = true;
    await save(rules, []);
    await paused(60);
    // przyciemnienie, które zostało po ukrytym oknie, też trzeba zdjąć – inaczej strona wygląda na zawieszoną
    if (layer) for (const [x, y] of [[0.5, 0.5], [0.05, 0.5], [0.95, 0.9]]) {
      const e = document.elementsFromPoint(innerWidth * x, innerHeight * y).find((q) => q !== host);
      const l = e && layerOf(e), r = l && (l.textContent || "").trim().length < 60 && ruleOf(l, true);
      if (r) { rules.push(r); await save([r], []); await paused(30); }
    }
    if (!layer && before > 400 && text() < before * 0.4) { // zniknęła większość treści – to nie była reklama
      await save([], rules);
      render("Cofnięte: razem z tym elementem znikała większość strony. Wybierz mniejszy fragment.", [button("Wybierz inny", pickMode, true), button("Zamknij", close)]);
      return;
    }
    block(false); // strona działa od razu, bez klikania „Gotowe”
    endT = setTimeout(close, 10000);
    render(rule.p ? "Ukryte. Na tej podstronie zostanie ukryte także przy następnych wizytach." : "Ukryte. Na tej stronie zostanie ukryte także przy następnych wizytach.", [
      button("Ukryj kolejny", pickMode, true),
      button("Cofnij", async () => { await save([], rules); pickMode(); }),
      button("Gotowe", close)]);
  };
  const onKey = (e) => {
    const f = { Escape: close, Enter: locked && cur ? hide : null, ArrowUp: locked && cur ? wider : null, ArrowDown: locked && cur ? narrower : null }[e.key];
    if (!f || (e.key === "Enter" && e.composedPath()[0] instanceof HTMLButtonElement)) return;
    e.preventDefault(); e.stopImmediatePropagation(); f();
  };
  const close = () => {
    clearTimeout(endT);
    removeEventListener("keydown", onKey, true); removeEventListener("scroll", draw, true); removeEventListener("resize", draw);
    if (host) host.remove();
    host = null; cur = null; trail.length = 0;
  };
  const open = () => {
    if (host) return;
    host = el("div", "all:initial;position:fixed;inset:0;width:100vw;height:100vh;margin:0;padding:0;border:0;background:transparent;z-index:2147483647;cursor:crosshair;overflow:hidden");
    const root = host.attachShadow({ mode: "closed" });
    box = el("div", "display:none");
    panel = el("div", "position:fixed;left:50%;bottom:20px;transform:translateX(-50%);max-width:min(620px,calc(100vw - 24px));box-sizing:border-box;padding:12px 14px;border-radius:10px;" +
      "background:#1f1f1f;color:#f2f2f2;font:13px/1.4 system-ui,'Segoe UI',sans-serif;box-shadow:0 6px 30px rgba(0,0,0,.5);cursor:default");
    panel.style.pointerEvents = "auto";
    panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "AdKick – ukrywanie elementu");
    info = el("div", "margin-bottom:10px"); info.setAttribute("aria-live", "polite");
    row = el("div", "display:flex;flex-wrap:wrap;gap:8px");
    panel.append(info, row); root.append(box, panel);
    panel.onclick = (e) => e.stopPropagation();
    panel.onpointermove = (e) => e.stopPropagation();
    host.addEventListener("pointermove", (e) => { if (!locked) { cur = under(e.clientX, e.clientY); draw(); } });
    host.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); const t = under(e.clientX, e.clientY); if (!t) return; trail.length = 0; cur = layerOf(t) || t; locked = true; all = false; chosen(); });
    document.documentElement.appendChild(host);
    try { host.popover = "manual"; host.showPopover(); } catch (_) {} // nad oknami dialogowymi strony
    addEventListener("keydown", onKey, true); addEventListener("scroll", draw, { capture: true, passive: true }); addEventListener("resize", draw);
    pickMode();
  };
  self.__adkPicker = open;
  open();
})();
