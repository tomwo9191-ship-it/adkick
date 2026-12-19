const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (x) => { void chrome.runtime.lastError; r(x || {}); }));
let tab, host = "";

const show = (s) => {
  $("all").setAttribute("aria-checked", String(!s.off));
  const web = /^https?:/.test(tab?.url || "");
  $("here").disabled = !web || s.off;
  $("here").setAttribute("aria-checked", String(web && !s.paused && !s.off));
  $("site").textContent = web ? s.site : "Ta strona nie jest blokowana";
  $("siteHint").textContent = s.paused ? "Wstrzymane: reklamy i przyspieszenia wyłączone" : "Wyłącz, jeśli strona źle działa";
};
const ago = (iso) => {
  const h = (Date.now() - new Date(iso)) / 3600e3;
  return h < 1 ? "przed chwilą" : h < 48 ? Math.round(h) + " godz. temu" : Math.round(h / 24) + " dni temu";
};
// Stan: kiedy filtry były aktualizowane i czy automatyczna aktualizacja działa
const health = (s) => {
  const el = $("hFilters");
  if (!s.stamp) { el.textContent = "Filtry: wersja wbudowana (brak automatycznej aktualizacji na tym komputerze)"; return; }
  const chk = s.check && s.check.checked;
  const stale = !chk || Date.now() - new Date(chk) > 3 * 86400e3;
  el.textContent = "Filtry z " + new Date(s.stamp.version).toLocaleDateString("pl-PL") + " · sprawdzone " + (chk ? ago(chk) : "nigdy") + (s.check && !s.check.ok ? " (błąd)" : "");
  if (s.updateReady) el.textContent += " · nowa wersja zadziała po ponownym uruchomieniu przeglądarki";
  if (stale || (s.check && !s.check.ok)) { el.classList.add("warn"); el.title = (s.check && s.check.msg) || "Automatyczna aktualizacja nie działa"; }
};
// YouTube: ile reklam usunięto u źródła, a ile mimo to dotarło do odtwarzacza (wtedy filtry mogą być nieaktualne)
const ytHealth = async () => {
  if (!/(^|\.)youtube\.com$/.test(host)) return siteHealth();
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => [localStorage.getItem("ytx_health"), localStorage.getItem("ytx_q"), localStorage.getItem("ytx_av1auto"), localStorage.getItem("ytx_seek")] });
    const [hs, qs, av1auto, sk] = r.result || [];
    const h = JSON.parse(hs || "{}");
    const q = JSON.parse(qs || "{}");
    const today = new Date().toISOString().slice(0, 10);
    const v = h.d === today ? h : { strip: 0, ads: 0, skip: 0 };
    const el = $("hYt");
    el.hidden = false;
    el.textContent = "YouTube dziś: usunięte reklamy " + (v.strip || 0) + " · przewinięte " + (v.ads || 0) + (v.enf ? " · okienka anty-adblock " + v.enf : "") + (v.heal ? " · naprawione zatrzymania filmu " + v.heal : "") + (v.kick ? " · odblokowane starty " + v.kick : "");
    // Samodostrajanie (inject.js, sekcja 8): mediana czasu od kliknięcia do obrazu z ostatnich filmów
    const s = (q.s || []).slice().sort((a, b) => a - b);
    if (s.length >= 3) {
      const med = s[Math.floor(s.length / 2)] / 1000;
      el.textContent += " · start filmu: " + med.toFixed(1).replace(".", ",") + " s (" + s.length + " ost.)";
      if (med > 4) el.classList.add("warn");
    }
    const k = JSON.parse(sk || "[]").sort((a, b) => a - b);
    if (k.length >= 5) el.textContent += " · przeskok na pasku: " + (k[k.length >> 1] / 1000).toFixed(1).replace(".", ",") + " s";
    if (av1auto && Date.now() - +av1auto < 7 * 864e5) el.textContent += " · AV1 gubił klatki – używam VP9";
    if ((v.ads || 0) > 3 && (v.ads || 0) > (v.strip || 0)) el.classList.add("warn");
  } catch (_) {}
};
// Inne strony: czy wtyczka sama coś tu wyłączyła, bo spowalniało stronę (strażnik wydajności w speed.js)
const siteHealth = async () => {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => localStorage.getItem("ytx_auto") });
    const a = JSON.parse(r.result || "{}");
    if (!a.labels || Date.now() - a.labels > 7 * 864e5) return;
    const el = $("hYt");
    el.hidden = false;
    el.textContent = "Ta strona: wyłączone dodatkowe szukanie reklam po etykiecie (spowalniało przewijanie) – na 7 dni";
  } catch (_) {}
};
// Elementy ukryte ręcznie (picker.js → storage "u:<strona>", nakłada cosmetic.js – zmiany widać od razu)
const userKey = () => "u:" + host.toLowerCase().replace(/^www\./, "");
const getUser = async () => { const o = await chrome.storage.local.get(userKey()); return Array.isArray(o[userKey()]) ? o[userKey()] : []; };
const userRules = async () => {
  const l = host ? await getUser() : [];
  $("userRow").hidden = !l.length;
  $("userN").textContent = "Ukryte elementy: " + l.length;
};
const setUser = async (l) => { if (l.length) await chrome.storage.local.set({ [userKey()]: l }); else await chrome.storage.local.remove(userKey()); await userRules(); };
$("undo").onclick = async () => setUser((await getUser()).slice(0, -1));
$("undoAll").onclick = () => setUser([]);
$("pick").onclick = async () => {
  try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["guard.js", "picker.js"] }); window.close(); }
  catch (_) { $("pickHint").textContent = "Na tej stronie przeglądarka nie pozwala działać wtyczkom"; $("pick").disabled = true; }
};
const changed = () => { $("note").style.display = "block"; };

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { host = new URL(tab.url).hostname; } catch (_) {}
  // Liczba blokad na tej karcie (Chrome udostępnia ją po kliknięciu ikony – uprawnienie activeTab)
  try {
    const r = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab.id });
    $("n").textContent = String(r.rulesMatchedInfo.length);
  } catch (_) {
    // Firefox: liczbę blokad trzyma licznik na ikonie (ff-badge.js)
    const b = chrome.webRequest || !chrome.declarativeNetRequest.getMatchedRules ? await chrome.action.getBadgeText({ tabId: tab.id }).catch(() => null) : null;
    if (b === null) $("countRow").style.display = "none"; else $("n").textContent = b || "0";
  }
  const s = await send({ type: "ytx-status", host });
  show(s);
  $("pick").disabled = !/^https?:/.test(tab?.url || "") || s.off || s.paused;
  userRules();
  health(s);
  ytHealth();
})();

$("here").onclick = async () => {
  const on = $("here").getAttribute("aria-checked") === "true"; // włączone -> wstrzymaj
  show(await send({ type: "ytx-pause", host, on }));
  changed();
};
$("all").onclick = async () => {
  const on = $("all").getAttribute("aria-checked") === "true";
  show(await send({ type: "ytx-off", host, on }));
  changed();
};
// Usypianie kart: ustawienie i licznik z dziś
(async () => {
  const r = await send({ type: "ytx-sleep-get" });
  if (!r) return;
  $("sleep").value = String(r.sleepMin);
  const today = new Date().toISOString().slice(0, 10);
  if (r.slept && r.slept.d === today && r.slept.n) $("sleepHint").textContent = "Dziś uśpione karty: " + r.slept.n + " (wczytają się po kliknięciu)";
})();
$("sleep").onchange = () => send({ type: "ytx-sleep-set", min: +$("sleep").value });
$("reload").onclick = () => { chrome.tabs.reload(tab.id); window.close(); };
