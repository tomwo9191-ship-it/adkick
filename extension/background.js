// Service worker: kosmetyka (ukrywanie reklam) wstrzykiwana tylko gdy pasuje do strony, pauza na stronie,
// globalny wyłącznik i licznik blokad na ikonie.
// wszystkie zestawy reguł z manifestu (listy są dzielone na części: easylist_1, easylist_2…)
const RULESETS = (chrome.runtime.getManifest().declarative_net_request?.rule_resources || []).map((r) => r.id);
const dnr = chrome.declarativeNetRequest;

// ---------- Dane kosmetyki (ładowane leniwie po wybudzeniu) ----------
let dataP = null;
const getJSON = (f) => fetch(chrome.runtime.getURL(f)).then((r) => (f.endsWith(".css") ? r.text() : r.json())).catch(() => (f.endsWith(".css") ? "" : {}));
const loadData = () =>
  // (ogólny CSS "zawsze" + extra.css są statyczne w manifeście – przeglądarka dołącza je od pierwszej klatki)
  (dataP ||= Promise.all(["cosmetic-hosts.json", "generic-index.json", "cosmetic-except.json", "cosmetic-proc.json"].map(getJSON))
    .then(([hosts, idx, exc, proc]) => ({ hosts, idx, exc, proc })));

const suffixes = (host) => {
  const p = String(host || "").toLowerCase().split(".");
  const out = [];
  for (let i = 0; i < p.length - 1; i++) out.push(p.slice(i).join("."));
  return out;
};
const exceptionsFor = (d, host) => {
  const ex = new Set();
  for (const h of suffixes(host)) for (const s of d.exc[h] || []) ex.add(s);
  return ex;
};
const rule = (sels) => sels.map((s) => s + "{display:none!important}").join("\n");
// składnia, której CSS przeglądarki nie zna (wymaga ExtendedCss)
const EXT_SYNTAX = /:(-abp-[a-z-]+|has-text|contains|matches-css(-before|-after)?|xpath|upward|nth-ancestor|remove|matches-attr|matches-property|matches-path|min-text-length|watch-attr|others|if|if-not|scope)\b|\{\s*remove\s*:/;

// ---------- Pauza (strony wyłączone przez użytkownika) i globalny wyłącznik ----------
let stateP = null;
const loadState = () => (stateP ||= chrome.storage.local.get({ paused: [], off: false }).then((s) => ({ paused: new Set(s.paused), off: !!s.off })));
const isPaused = async (host) => {
  const s = await loadState();
  return s.off || suffixes(host).some((h) => s.paused.has(h));
};
const PAUSE_BASE = 1000; // id reguł dynamicznych pauzy
const syncPauseRules = async () => {
  const s = await loadState();
  const old = (await dnr.getDynamicRules()).filter((r) => r.id >= PAUSE_BASE && r.id < REGEX_BASE).map((r) => r.id);
  const add = [...s.paused].map((h, i) => ({
    id: PAUSE_BASE + i,
    priority: 100000,
    action: { type: "allowAllRequests" },
    condition: { requestDomains: [h], resourceTypes: ["main_frame", "sub_frame"] },
  }));
  if (!old.length && !add.length) return; // nic do zmiany – nie dotykamy reguł
  await dnr.updateDynamicRules({ removeRuleIds: old, addRules: add });
};
// Reguły z wyrażeniami regularnymi (z list uBOL): dodawane dynamicznie, każda sprawdzona przez Chrome –
// niepoprawna statyczna reguła regex uniemożliwiłaby wczytanie całej wtyczki.
const REGEX_BASE = 500000;
const syncRegexRules = async () => {
  const s = await loadState();
  const cur = (await dnr.getDynamicRules()).filter((r) => r.id >= REGEX_BASE).map((r) => r.id);
  const stamp = await fetch(chrome.runtime.getURL("build-stamp.json"), { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  const ver = (stamp && stamp.version) || "?";
  const { regexVer } = await chrome.storage.local.get({ regexVer: "" });
  if (s.off) {
    if (cur.length) await dnr.updateDynamicRules({ removeRuleIds: cur });
    await chrome.storage.local.set({ regexVer: "" });
    return;
  }
  if (cur.length && regexVer === ver) return; // już dodane dla tej wersji
  const files = await fetch(chrome.runtime.getURL("rulesets/regex/index.json")).then((r) => r.json()).catch(() => []);
  const add = [];
  for (const f of files) {
    const rules = await fetch(chrome.runtime.getURL(f)).then((r) => r.json()).catch(() => []);
    for (const r of rules) {
      if (add.length >= 900) break; // limit Chrome: 1000 dynamicznych reguł regex
      try {
        const ok = !dnr.isRegexSupported || (await dnr.isRegexSupported({ regex: r.condition.regexFilter, isCaseSensitive: !!r.condition.isUrlFilterCaseSensitive })).isSupported;
        if (ok) add.push({ ...r, id: REGEX_BASE + add.length });
      } catch (_) {}
    }
  }
  try {
    await dnr.updateDynamicRules({ removeRuleIds: cur, addRules: add });
  } catch (_) { // awaryjnie połówkami: pomija tylko reguły, których przeglądarka nie przyjmie (pojedynczo trwało to zbyt długo)
    await dnr.updateDynamicRules({ removeRuleIds: cur }).catch(() => {});
    const half = async (l) => {
      if (!l.length) return;
      try { await dnr.updateDynamicRules({ addRules: l }); }
      catch (_) { if (l.length > 1) { const m = l.length >> 1; await half(l.slice(0, m)); await half(l.slice(m)); } }
    };
    await half(add);
  }
  await chrome.storage.local.set({ regexVer: ver });
};
const saveState = async () => {
  const s = await loadState();
  await chrome.storage.local.set({ paused: [...s.paused], off: s.off });
};
const siteOf = (host) => String(host || "").toLowerCase().replace(/^www\./, "");

// ---------- Wstrzykiwanie CSS (origin USER: strona nie nadpisze ani nie usunie) ----------
const inject = async (sender, css) => {
  if (!css) return "";
  const target = { tabId: sender.tab.id };
  if (sender.documentId) target.documentIds = [sender.documentId];
  else target.frameIds = [sender.frameId || 0];
  try {
    await chrome.scripting.insertCSS({ target, css, origin: "USER" });
    return "";
  } catch (_) {
    return css; // awaryjnie: skrypt treści doda <style>
  }
};

const injectProc = async (sender, rules) => {
  const target = { tabId: sender.tab.id };
  if (sender.documentId) target.documentIds = [sender.documentId];
  else target.frameIds = [sender.frameId || 0];
  try {
    await chrome.scripting.executeScript({ target, files: ["lib/extended-css.js"], injectImmediately: true });
    await chrome.scripting.executeScript({
      target, injectImmediately: true, args: [rules],
      func: (rules) => {
        if (self.__ytxExt || typeof ExtendedCss !== "function") return;
        const ok = rules.filter((r) => { try { return ExtendedCss.validate(r.slice(0, r.lastIndexOf("{")).trim()).ok; } catch (_) { return false; } });
        if (!ok.length) return;
        try { self.__ytxExt = new ExtendedCss({ styleSheet: ok.join("\n") }); self.__ytxExt.apply(); } catch (_) {}
      },
    });
  } catch (_) {}
};

// Pamięć CSS ostatnich ~300 stron (czytana przez cosmetic.js bez budzenia service workera)
const CACHE_MAX = 300;
const remember = async (host, css) => {
  try {
    const k = "c:" + host;
    const { cidx = [], [k]: old } = await chrome.storage.local.get(["cidx", k]);
    if (old === css) return;
    const idx = cidx.filter((h) => h !== host);
    idx.push(host);
    const drop = idx.length > CACHE_MAX ? idx.splice(0, idx.length - CACHE_MAX) : [];
    if (drop.length) await chrome.storage.local.remove(drop.map((h) => "c:" + h));
    await chrome.storage.local.set({ cidx: idx, [k]: css });
  } catch (_) {}
};
// Ogólne reguły, które zadziałały na tej stronie – przy następnej wizycie stosowane od pierwszej klatki
const rememberGen = async (host, sels) => {
  try {
    const k = "g:" + host;
    const { [k]: old = "" } = await chrome.storage.local.get(k);
    const have = new Set(old ? old.split("\n") : []);
    let added = false;
    for (const s of sels) { const line = s + "{display:none!important}"; if (!have.has(line)) { have.add(line); added = true; } }
    if (!added) return;
    const css = [...have].join("\n");
    if (css.length > 60000) return; // strony z ogromną liczbą reguł – bez pamięci
    await chrome.storage.local.set({ [k]: css });
  } catch (_) {}
};
// Po aktualizacji filtrów: pamięć CSS stron ("c:") ZOSTAJE – dzięki niej reklamy są ukryte od pierwszej klatki
// (wcześniej czyszczona przy każdej aktualizacji, a te są kilka razy dziennie → po każdej reklamy migały na
// każdej stronie). Service worker i tak przelicza CSS przy każdej wizycie i nadpisuje pamięć.
// Czyścimy tylko zapamiętane reguły ogólne ("g:"), bo mogły zniknąć z list.
const forgetGen = async () => {
  const { cidx = [] } = await chrome.storage.local.get("cidx");
  await chrome.storage.local.remove(cidx.map((h) => "g:" + h));
};
const forgetAll = async () => {
  const { cidx = [] } = await chrome.storage.local.get("cidx");
  await chrome.storage.local.remove([...cidx.map((h) => "c:" + h), ...cidx.map((h) => "g:" + h), "cidx"]);
};

const onInit = async (msg, sender) => {
  const host = String(msg.host || "");
  if (await isPaused(host)) return { paused: true };
  const d = await loadData();
  const ex = exceptionsFor(d, host);
  const sel = [];
  for (const h of suffixes(host)) for (const s of d.hosts[h] || []) if (!ex.has(s)) sel.push(s);
  // Reguły z listy "proceduralnych", które przeglądarka rozumie sama (np. "body{overflow:auto}", ":has()"),
  // idą do zwykłego CSS: działają od pierwszej klatki i nic nie kosztują. ExtendedCss tylko dla prawdziwie
  // proceduralnych (:has-text, :matches-css, :xpath…) – inaczej przy każdej zmianie strony przepisywał style tysięcy elementów.
  const pr = [], native = [];
  for (const h of suffixes(host)) for (const r of d.proc[h] || []) {
    const n = r.replace(/:-abp-has\(/g, ":has("); // :-abp-has z samym zwykłym CSS w środku = natywne :has()
    if (EXT_SYNTAX.test(n)) pr.push(r); else native.push(n);
  }
  const css = rule(sel) + (native.length ? "\n" + native.join("\n") : "");
  const res = { paused: false, css: await inject(sender, css) };
  remember(host, css);
  // Reguły proceduralne (np. "ukryj blok z napisem REKLAMA") – biblioteka AdGuard ExtendedCss, tylko gdy są dla tej domeny
  if (pr.length) injectProc(sender, pr);
  return res;
};

const onGeneric = async (msg, sender) => {
  const d = await loadData();
  const ex = exceptionsFor(d, msg.host);
  const sel = [];
  for (const t of msg.toks || []) {
    const kind = t[0], name = t.slice(1);
    const list = (kind === "i" ? d.idx.i : d.idx.c)[name];
    if (!list || !Object.prototype.hasOwnProperty.call(kind === "i" ? d.idx.i : d.idx.c, name)) continue;
    for (const v of list) {
      const s = v === 1 ? (kind === "i" ? "#" : ".") + name : v;
      if (!ex.has(s)) sel.push(s);
    }
  }
  if (!sel.length) return { n: 0 };
  rememberGen(String(msg.host || ""), sel);
  return { n: sel.length, css: await inject(sender, rule(sel)) };
};

const status = async (host) => {
  const s = await loadState();
  const site = siteOf(host);
  return {
    site,
    off: s.off,
    paused: suffixes(host).some((h) => s.paused.has(h)),
    rulesets: await dnr.getEnabledRulesets(),
    stamp: await readFile("build-stamp.json"),
    updateReady: (await chrome.storage.local.get({ updateReady: false })).updateReady,
    check: await readFile("update-check.json"),
  };
};

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  if (!msg) return;
  const reply = (p) => { p.then(send, (e) => send({ ok: false, e: String(e) })); return true; };
  switch (msg.type) {
    case "ytx-init": return reply(onInit(msg, sender));
    case "ytx-gen": return reply(onGeneric(msg, sender));
    case "ytx-status": return reply(status(msg.host));
    case "ytx-dirty": // karta z wpisanym tekstem – nie usypiać
      if (sender.tab) return reply((msg.on ? sessionStore.set({ [dirtyKey(sender.tab.id)]: 1 }) : sessionStore.remove(dirtyKey(sender.tab.id))).then(() => ({ ok: true })));
      return;
    case "ytx-sleep-get": return reply(chrome.storage.local.get({ sleepMin: SLEEP_DEF, slept: {} }));
    case "ytx-sleep-set": return reply(chrome.storage.local.set({ sleepMin: +msg.min || 0 }).then(() => ({ ok: true })));
    case "ytx-pause":
      return reply((async () => {
        const s = await loadState();
        const site = siteOf(msg.host);
        if (!site) return status(msg.host);
        if (msg.on) s.paused.add(site);
        else for (const h of suffixes(msg.host)) s.paused.delete(h);
        await saveState();
        await syncPauseRules();
        await forgetAll();
        return status(msg.host);
      })());
    case "ytx-off":
      return reply((async () => {
        const s = await loadState();
        s.off = !!msg.on;
        await saveState();
        await dnr.updateEnabledRulesets(s.off ? { disableRulesetIds: RULESETS } : { enableRulesetIds: RULESETS });
        await syncRegexRules().catch(() => {});
        await forgetAll();
        return status(msg.host);
      })());
    case "ytx-dnr": { // zgodność z poprzednim mostem diagnostycznym na YouTube
      const act = msg.on === undefined ? Promise.resolve() : dnr.updateEnabledRulesets(msg.on ? { enableRulesetIds: RULESETS } : { disableRulesetIds: RULESETS });
      return reply(act.then(async () => ({ ok: true, free: await dnr.getAvailableStaticRuleCount(), enabled: await dnr.getEnabledRulesets() })));
    }
  }
});

// ---------- Usypianie nieużywanych kart (mniej pamięci i procesora) ----------
// Karta nieoglądana dłużej niż ustawiony czas (domyślnie 30 min) jest zwalniana z pamięci (tabs.discard –
// to samo, co robi "Oszczędzanie pamięci" Chrome, tylko pewniej i wcześniej). Zostaje na pasku kart,
// a po kliknięciu wczytuje się od nowa. Nigdy nie usypiamy: karty aktywnej, przypiętej, grającej dźwięk,
// z wpisanym, niewysłanym tekstem (zgłasza to cosmetic.js) ani stron spoza http/https.
const SLEEP_DEF = 30;
const dirtyKey = (id) => "dirty:" + id;
const sessionStore = chrome.storage.session || chrome.storage.local;
const sleepTabs = async () => {
  const { sleepMin = SLEEP_DEF } = await chrome.storage.local.get("sleepMin");
  if (!sleepMin || !chrome.tabs.discard) return;
  const now = Date.now();
  const tabs = await chrome.tabs.query({ active: false, discarded: false }).catch(() => []);
  const dirty = await sessionStore.get(tabs.map((t) => dirtyKey(t.id))).catch(() => ({}));
  let n = 0;
  for (const t of tabs) {
    if (t.pinned || t.audible || t.autoDiscardable === false || t.status !== "complete" || dirty[dirtyKey(t.id)]) continue;
    if (!/^https?:/.test(t.url || "") || !t.lastAccessed || now - t.lastAccessed < sleepMin * 60000) continue;
    try { await chrome.tabs.discard(t.id); n++; } catch (_) {}
  }
  if (n) {
    const d = new Date().toISOString().slice(0, 10);
    const { slept = {} } = await chrome.storage.local.get("slept");
    await chrome.storage.local.set({ slept: { d, n: (slept.d === d ? slept.n || 0 : 0) + n } });
  }
};
chrome.tabs.onRemoved.addListener((id) => { sessionStore.remove(dirtyKey(id)).catch(() => {}); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ytx-sleep") sleepTabs().catch(() => {}); });
const sleepAlarm = () => chrome.alarms.get("ytx-sleep").then((a) => { if (!a) chrome.alarms.create("ytx-sleep", { periodInMinutes: 5, delayInMinutes: 5 }); }).catch(() => {});
sleepAlarm();

// ---------- Samonaprawa i samoaktualizacja ----------
// Aktualizator (Harmonogram zadań) podmienia pliki tylko przy zamkniętej przeglądarce – Chrome wczytuje je przy
// następnym uruchomieniu. Wtyczka sama się NIE przeładowuje (przeładowanie przy otwartej przeglądarce bywało niestabilne);
// gdy na dysku jest nowsza wersja, okienko wtyczki to pokazuje.
const readFile = (f) => fetch(chrome.runtime.getURL(f), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const checkUpdate = async () => {
  const stamp = await readFile("build-stamp.json");
  const { loadedStamp } = await chrome.storage.local.get({ loadedStamp: "" });
  await chrome.storage.local.set({ updateReady: !!(stamp && stamp.version && loadedStamp && stamp.version !== loadedStamp) });
};
// Strażnik: reguły blokady mają być włączone (chyba że wyłączyłeś je w okienku), pauzy zsynchronizowane
const selfHeal = async () => {
  const s = await loadState();
  if (!s.off) {
    const on = await dnr.getEnabledRulesets();
    const missing = RULESETS.filter((r) => !on.includes(r));
    if (missing.length) await dnr.updateEnabledRulesets({ enableRulesetIds: missing }).catch(() => {});
  }
  await syncPauseRules().catch(() => {});
  await syncRegexRules().catch(() => {});
};
const setup = async (reason) => {
  // Licznik zablokowanych zapytań na ikonie (liczy Chrome, bez podglądania ruchu przez wtyczkę)
  try { dnr.setExtensionActionOptions({ displayActionCountAsBadgeText: true }).catch(() => {}); } catch (_) {} // Firefox: bywa niedostępne
  try { chrome.action.setBadgeBackgroundColor({ color: "#3a3a3a" }).catch(() => {}); } catch (_) {}
  chrome.alarms.create("ytx-maint", { periodInMinutes: 30, delayInMinutes: 10 });
  if (reason === "installed") {
    await forgetGen(); // nowe filtry: pamięć CSS stron zostaje (bez migania reklam po aktualizacji)
    // Właśnie wczytano pliki z dysku (instalacja / przeładowanie) – to jest teraz aktualna wersja
    const stamp = await readFile("build-stamp.json");
    await chrome.storage.local.set({ loadedStamp: stamp ? stamp.version : "", updateReady: false });
  }
  await selfHeal();
  if (reason === "startup") {
    const stamp = await readFile("build-stamp.json"); // przeglądarka właśnie wczytała pliki z dysku
    await chrome.storage.local.set({ loadedStamp: stamp ? stamp.version : "", updateReady: false });
  }
};
// Karty YouTube otwarte PRZED wczytaniem/aktualizacją wtyczki nie mają jej skryptów (Chrome dodaje je tylko
// nowo ładowanym stronom) – wstrzykujemy je od razu, żeby reklamy nie przechodziły do odświeżenia karty.
const injectExisting = async () => {
  const tabs = await chrome.tabs.query({ url: ["*://www.youtube.com/*", "*://m.youtube.com/*", "*://music.youtube.com/*"] }).catch(() => []);
  for (const t of tabs) {
    const target = { tabId: t.id };
    try {
      await chrome.scripting.executeScript({ target, files: ["yt-rules.js", "inject.js"], world: "MAIN" });
      await chrome.scripting.executeScript({ target, files: ["content.js"] });
      await chrome.scripting.insertCSS({ target, files: ["styles.css"] });
    } catch (_) {}
  }
};
chrome.runtime.onInstalled.addListener(() => { setup("installed"); injectExisting(); });
chrome.runtime.onStartup.addListener(() => setup("startup"));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ytx-maint") selfHeal().then(checkUpdate).catch(() => {}); });
