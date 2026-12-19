import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { Filter, DeclarativeFilterConverter } = await import("@adguard/tsurlfilter/es/declarative-converter");
const { FilterListPreprocessor } = await import("@adguard/tsurlfilter");
const csstree = require("css-tree");

const OUT = path.resolve(process.env.BUILD_OUT || "../yt-adblock-extension");
fs.mkdirSync(path.join(OUT, "rulesets"), { recursive: true });
const LISTS = [
  { id: 1, name: "easylist", file: "lists/easylist.txt" },
  { id: 2, name: "polish", file: "lists/polish.txt" },
  { id: 3, name: "ubo", file: "lists/ubo.txt" },
  { id: 4, name: "easyprivacy", file: "lists/easyprivacy.txt" },
];
const EXCLUDE_INIT = ["youtube.com", "youtube-nocookie.com", "googlevideo.com"];
const converter = new DeclarativeFilterConverter();
const manifestRulesets = [];
let total = 0;

const ONLY_COSMETIC = process.argv.includes("cosmetic");
// Reguły sieciowe: gotowe, przetestowane zestawy uBlock Origin Lite (GPL-3.0; pobierane przez update.mjs
// do vendor/ubol z najnowszego wydania uBOL). Gdy ich brak – własna konwersja list (tsurlfilter) jak dawniej.
const UBOL = path.resolve(process.env.UBOL_DIR || "vendor/ubol");
const UBOL_IDS = ["ublock-filters", "easylist", "easyprivacy", "pgl", "ublock-badware", "urlhaus-full", "pol-0"];
const useUbol = !ONLY_COSMETIC && UBOL_IDS.every((id) => fs.existsSync(path.join(UBOL, "main", id + ".json")));
const regexIndex = [];
// dodatkowe zestawy uBOL (gdy są): widżety społecznościowe, czaty, okna zgód, powiadomienia, widżety AI
const UBOL_EXTRA = ["annoyances-cookies", "annoyances-social", "annoyances-widgets", "annoyances-notifications", "annoyances-ai"]
  .filter((id) => fs.existsSync(path.join(UBOL, "main", id + ".json")));
if (useUbol) {
  for (const id of [...UBOL_IDS, ...UBOL_EXTRA]) {
    const rules = JSON.parse(fs.readFileSync(path.join(UBOL, "main", id + ".json"), "utf8"));
    // reguły z wyrażeniami regularnymi osobno: Chrome odrzuca CAŁĄ wtyczkę, gdy jedna statyczna reguła ma regex,
    // którego nie obsługuje – background.js dodaje je dynamicznie po sprawdzeniu (isRegexSupported), jak uBOL
    const rxf = path.join(UBOL, "regex", id + ".json");
    const regex = fs.existsSync(rxf) ? JSON.parse(fs.readFileSync(rxf, "utf8")) : [];
    const fix = (r, i) => {
      r.id = i + 1;
      r.condition = r.condition || {};
      // YouTube obsługuje inject.js (bez blokowania sieci – inaczej YouTube każe czekać lub wykrywa blokadę)
      if (r.action.type !== "allow" && r.action.type !== "allowAllRequests") {
        const ex = new Set(r.condition.excludedInitiatorDomains || []);
        EXCLUDE_INIT.forEach((d) => ex.add(d));
        r.condition.excludedInitiatorDomains = [...ex];
      }
    };
    rules.forEach(fix);
    regex.forEach(fix);
    const statics = rules.filter((r) => !r.condition.regexFilter);
    regex.push(...rules.filter((r) => r.condition.regexFilter));
    fs.writeFileSync(path.join(OUT, "rulesets", id + ".json"), JSON.stringify(statics));
    if (regex.length) {
      fs.mkdirSync(path.join(OUT, "rulesets", "regex"), { recursive: true });
      fs.writeFileSync(path.join(OUT, "rulesets", "regex", id + ".json"), JSON.stringify(regex));
      regexIndex.push("rulesets/regex/" + id + ".json");
    }
    manifestRulesets.push({ id, enabled: true, path: "rulesets/" + id + ".json" });
    total += rules.length;
    total -= rules.length - statics.length;
    console.log("uBOL", id, "reguły:", statics.length, "+ regex:", regex.length);
  }
  const war = path.join(UBOL, "war");
  const warOut = path.join(OUT, "web_accessible_resources");
  fs.rmSync(warOut, { recursive: true, force: true });
  fs.mkdirSync(warOut, { recursive: true });
  for (const f of fs.readdirSync(war)) fs.copyFileSync(path.join(war, f), path.join(warOut, f));
  fs.mkdirSync(path.join(OUT, "rulesets", "regex"), { recursive: true });
  fs.writeFileSync(path.join(OUT, "rulesets", "regex", "index.json"), JSON.stringify(regexIndex));
  console.log("uBOL wersja", fs.existsSync(path.join(UBOL, "VERSION")) ? fs.readFileSync(path.join(UBOL, "VERSION"), "utf8").trim() : "?");
}
for (const L of ONLY_COSMETIC || useUbol ? [] : LISTS) {
  const text = fs.readFileSync(L.file, "utf8");
  const filter = new Filter(L.id, { getContent: async () => FilterListPreprocessor.preprocess(text) }, true);
  const res = await converter.convertStaticRuleSet(filter, { resourcesPath: "/war", maxNumberOfRules: 150000, maxNumberOfRegexpRules: 1000 });
  let rules = await res.ruleSet.getDeclarativeRules();
  const before = rules.length;
  rules = rules.filter((r) => !(r.action.type === "redirect" && r.action.redirect && r.action.redirect.extensionPath));
  rules.forEach((r, i) => {
    r.id = i + 1;
    r.condition = r.condition || {};
    const ex = new Set(r.condition.excludedInitiatorDomains || []);
    EXCLUDE_INIT.forEach((d) => ex.add(d));
    r.condition.excludedInitiatorDomains = [...ex];
  });
  // części po max 18 tys. reguł (~3,5 MB) – Mozilla nie przyjmuje przy podpisie plików > 5 MB
  const CHUNK = 18000;
  for (let i = 0, part = 1; i < rules.length || part === 1; i += CHUNK, part++) {
    const chunk = rules.slice(i, i + CHUNK).map((r, j) => ({ ...r, id: j + 1 }));
    const id = L.name + "_" + part;
    fs.writeFileSync(path.join(OUT, "rulesets", id + ".json"), JSON.stringify(chunk));
    manifestRulesets.push({ id, enabled: true, path: "rulesets/" + id + ".json" });
    if (i + CHUNK >= rules.length) break;
  }
  total += rules.length;
  console.log(L.name, "reguły:", rules.length, "(przed filtrem:", before + ", błędy konwersji:", res.errors.length + ", limity:", res.limitations.length + ")");
}
if (!ONLY_COSMETIC) {
  // reguły zgodności (ręczne, z kodu źródłowego wtyczki) zawsze jako pierwsze
  const compatSrc = path.resolve(process.env.SRC_DIR || "../extension", "rulesets", "compat.json");
  if (fs.existsSync(compatSrc)) { fs.copyFileSync(compatSrc, path.join(OUT, "rulesets", "compat.json")); manifestRulesets.unshift({ id: "compat", enabled: true, path: "rulesets/compat.json" }); }
  fs.writeFileSync(path.join(OUT, "rulesets", "index.json"), JSON.stringify(manifestRulesets));
}
if (!ONLY_COSMETIC) console.log("RAZEM reguł sieciowych:", total);

// ---------- Kosmetyka (ukrywanie elementów) ----------
const OKPSEUDO = new Set(["not", "has", "is", "where", "first-child", "last-child", "nth-child", "nth-of-type", "first-of-type", "last-of-type", "only-child", "empty", "nth-last-child"]);
const BAD = /:(-abp|contains|has-text|matches-css|xpath|nth-ancestor|upward|min-text|watch-attr|remove|style|others|matches-attr|matches-prop|if|if-not|not-ancestor|-js)/i;
const valid = (sel) => {
  if (BAD.test(sel) || sel.length > 400 || /[{}\\]/.test(sel) && !/\\[0-9a-f]/i.test(sel)) return false;
  for (const m of sel.matchAll(/(?<!\\):{1,2}([a-z-]+)/gi)) if (!OKPSEUDO.has(m[1].toLowerCase())) return false;
  try { const ast = csstree.parse(sel, { context: "selector" }); let ok = true; csstree.walk(ast, (n) => { if (n.type === "Raw") ok = false; }); return ok; } catch { return false; }
};
const generic = new Set();
const hosts = {};
const except = {};
const proc = {}; // reguły proceduralne (:has-text, :-abp-has, :xpath, :upward, :style…) → ExtendedCss
const PROC = /:(-abp-has|-abp-contains|has-text|contains|matches-css|matches-css-before|matches-css-after|matches-attr|matches-prop|xpath|nth-ancestor|upward|remove|style|if|if-not)\(/;
const toExt = (sel) => {
  let m;
  if (/:(remove-attr|remove-class|watch-attr|others|min-text-length|matches-path|matches-media)\(/.test(sel)) return null;
  sel = sel.replace(/:xpath\(\s*(["'])(.*)\1\s*\)/g, ":xpath($2)"); // uBO: :xpath("…") → ExtendedCss: :xpath(…)
  if ((m = /^(.*):style\((.*)\)$/.exec(sel))) return m[1] + " { " + m[2] + " }";
  if ((m = /^(.*):remove\(\)$/.exec(sel))) return m[1] + " { remove: true; }";
  return sel + " { display: none !important; }";
}; // domena#@#selektor – wyjątki (np. ogólny selektor psuje konkretną stronę)
for (const f of ["lists/easylist.txt", "lists/polish.txt", "lists/ubo.txt", "lists/custom.txt"]) {
  if (!fs.existsSync(f)) continue;
  for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
    // reguły proceduralne dla konkretnych domen: domena#?#selektor albo domena##selektor:has-text(…)
    {
      const pm = /^([a-z0-9.,~*-]+)#\??#(.+)$/i.exec(line);
      if (pm && !line.startsWith("!") && !pm[2].startsWith("+js") && (line.includes("#?#") || PROC.test(pm[2]))) {
        const rule = toExt(pm[2].trim());
        if (rule) for (const d of pm[1].split(",")) if (/^[a-z0-9.-]+\.[a-z0-9-]+$/i.test(d)) (proc[d.toLowerCase()] ||= new Set()).add(rule);
        continue;
      }
    }
    if (line.startsWith("!") || line.includes("#?#") || line.includes("#$#") || line.includes("##+js") || line.includes("#%#") || line.includes("#@?#") || line.includes("#@$#")) continue;
    const e = line.indexOf("#@#");
    if (e > 0) {
      const sel = line.slice(e + 3).trim();
      for (const d of line.slice(0, e).split(",")) if (/^[a-z0-9.-]+$/i.test(d)) (except[d.toLowerCase()] ||= new Set()).add(sel);
      continue;
    }
    const i = line.indexOf("##");
    if (i < 0) continue;
    const doms = line.slice(0, i), sel = line.slice(i + 2).trim();
    if (!sel || doms.includes("~") || !valid(sel)) continue;
    if (!doms) { if (!/\*=|\^=|\$=|~=|\|=|:has\(/.test(sel)) generic.add(sel); }
    else for (const d of doms.split(",")) { if (/^[a-z0-9.-]+$/i.test(d)) (hosts[d.toLowerCase()] ||= new Set()).add(sel); }
  }
}
// Ogólne selektory: te zaczynające się od #id / .klasa trafiają do indeksu i są wstrzykiwane tylko,
// gdy strona faktycznie ma taki id/klasę (zamiast ~500 KB CSS na każdej stronie). Reszta (mała) zawsze.
const index = { i: {}, c: {} };
const always = [];
let nIdx = 0;
for (const sel of generic) {
  const m = /^([#.])((?:[\w-]|\\.)+)/.exec(sel);
  if (!m || m[2].includes("\\")) { always.push(sel); continue; }
  const bucket = index[m[1] === "#" ? "i" : "c"];
  const v = sel === m[0] ? 1 : sel; // 1 = selektor to sam token
  (bucket[m[2]] ||= []).push(v);
  nIdx++;
}
fs.writeFileSync(path.join(OUT, "generic.css"), always.map((s) => s + "{display:none!important}").join("\n"));
fs.writeFileSync(path.join(OUT, "generic-index.json"), JSON.stringify(index));
const hostsOut = {};
for (const [h, s] of Object.entries(hosts)) hostsOut[h] = [...s];
fs.writeFileSync(path.join(OUT, "cosmetic-hosts.json"), JSON.stringify(hostsOut));
const procOut = {};
for (const [h, s] of Object.entries(proc)) procOut[h] = [...s];
fs.writeFileSync(path.join(OUT, "cosmetic-proc.json"), JSON.stringify(procOut));
console.log("proceduralne: domen", Object.keys(procOut).length, "reguł", Object.values(procOut).reduce((a, b) => a + b.length, 0));
fs.mkdirSync(path.join(OUT, "lib"), { recursive: true });
fs.copyFileSync("node_modules/@adguard/extended-css/dist/extended-css.min.js", path.join(OUT, "lib", "extended-css.js"));
const exOut = {};
for (const [h, s] of Object.entries(except)) exOut[h] = [...s];
fs.writeFileSync(path.join(OUT, "cosmetic-except.json"), JSON.stringify(exOut));
// Statyczny CSS dołączany przez przeglądarkę od pierwszej klatki (manifest, bez czekania na service worker):
// ogólne reguły "zawsze" na wszystkich stronach oraz reguły z list dla YouTube. Wyłączany na stronach wstrzymanych
// przez użytkownika (cosmetic.js ustawia <html data-adk-off>).
{
  const pre = (sel) => (/^(html|:root)\b/i.test(sel) ? sel : ":root:not([data-adk-off]) " + sel);
  fs.writeFileSync(path.join(OUT, "generic-static.css"), always.map((s) => pre(s) + "{display:none!important}").join("\n"));
  const ytEx = new Set([...(except["youtube.com"] || []), ...(except["www.youtube.com"] || [])]);
  const ytSel = [...new Set([...(hosts["youtube.com"] || []), ...(hosts["www.youtube.com"] || [])])].filter((x) => !ytEx.has(x));
  const EXT = /:(-abp-[a-z-]+|has-text|contains|matches-css(-before|-after)?|xpath|upward|nth-ancestor|remove|matches-attr|matches-property|matches-path|min-text-length|watch-attr|others|if|if-not|scope)\b|\{\s*remove\s*:/;
  const ytProc = [...(proc["youtube.com"] || []), ...(proc["www.youtube.com"] || [])].map((r) => r.replace(/:-abp-has\(/g, ":has(")).filter((r) => !EXT.test(r));
  fs.writeFileSync(path.join(OUT, "yt-static.css"), [...ytSel.map((x) => pre(x) + "{display:none!important}"), ...ytProc].join("\n"));
  console.log("statyczny CSS: ogólny", always.length, "| YouTube", ytSel.length + ytProc.length);
}
// Najpopularniejsze strony: ich reguły wbudowane na stałe w manifest (site-static/<domena>.css) – działają od pierwszej
// klatki także przy PIERWSZEJ wizycie i tuż po starcie komputera, gdy proces wtyczki w tle jeszcze się budzi.
{
  const SITES = ("wp.pl money.pl o2.pl pudelek.pl dobreprogramy.pl abczdrowie.pl autokult.pl jastrzabpost.pl parenting.pl gadzetomania.pl fotoblogia.pl " +
    "polygamia.pl komorkomania.pl kafeteria.pl pysznosci.pl totalmoney.pl onet.pl businessinsider.com.pl fakt.pl komputerswiat.pl medonet.pl plejada.pl " +
    "przegladsportowy.pl auto-swiat.pl newsweek.pl noizz.pl ofeminin.pl forbes.pl interia.pl pomponik.pl smaker.pl gazeta.pl sport.pl wyborcza.pl edziecko.pl " +
    "plotek.pl moto.pl tokfm.pl tvn24.pl tvp.info polsatnews.pl rmf24.pl radiozet.pl se.pl eska.pl rp.pl wprost.pl dorzeczy.pl niezalezna.pl naszemiasto.pl " +
    "filmweb.pl cda.pl wykop.pl kwejk.pl demotywatory.pl joemonster.org spidersweb.pl antyweb.pl benchmark.pl chip.pl ithardware.pl purepc.pl ceneo.pl allegro.pl " +
    "olx.pl otomoto.pl otodom.pl pepper.pl meteo.pl reddit.com facebook.com x.com google.com google.pl bing.com twitch.tv imdb.com fandom.com").split(" ");
  const pre = (sel) => (/^(html|:root)\b/i.test(sel) ? sel : ":root:not([data-adk-off]) " + sel);
  const EXT = /:(-abp-[a-z-]+|has-text|contains|matches-css(-before|-after)?|xpath|upward|nth-ancestor|remove|matches-attr|matches-property|matches-path|min-text-length|watch-attr|others|if|if-not|scope)\b|\{\s*remove\s*:/;
  const dir = path.join(OUT, "site-static");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const reg = [];
  let kb = 0;
  for (const d of SITES) {
    // Reguły dla "www.<strona>" NIE mogą działać na poddomenach: wersja 3.10 chowała tak całe artykuły na kobieta.wp.pl itd.
    // Wyjątki z dowolnej poddomeny wyłączają regułę ze stałego CSS (nakłada ją wtedy proces w tle, który zna adres).
    const ex = new Set(Object.keys(except).filter((k) => k === d || k.endsWith("." + d)).flatMap((k) => [...except[k]]));
    for (const [k, file, matches] of [[d, d, ["*://" + d + "/*", "*://*." + d + "/*"]], ["www." + d, "www." + d, ["*://www." + d + "/*"]]]) {
      const sel = [...(hosts[k] || [])].filter((x) => !ex.has(x));
      const pr = [...(proc[k] || [])].map((r) => r.replace(/:-abp-has\(/g, ":has(")).filter((r) => !EXT.test(r));
      if (!sel.length && !pr.length) continue;
      const css = [...sel.map((x) => pre(x) + "{display:none!important}"), ...pr.map(pre)].join("\n");
      fs.writeFileSync(path.join(dir, file + ".css"), css);
      kb += css.length / 1024;
      reg.push({ matches, css: "site-static/" + file + ".css" });
    }
  }
  fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify(reg));
  console.log("kosmetyka wbudowana: stron", reg.length, "KB", Math.round(kb));
}
console.log("kosmetyka: w indeksie:", nIdx, "| zawsze:", always.length, "| domen:", Object.keys(hostsOut).length, "| wyjątków dla domen:", Object.keys(exOut).length);

// ---------- Reguły YouTube z list uBO (aktualizowane codziennie przez update.mjs) ----------
// Z reguł +js(set …), +js(json-prune …), +js(json-prune-fetch-response …) i replace=/"klucz"/ wyciągamy
// klucze/ścieżki reklam i adresy odpowiedzi. inject.js stosuje je razem ze swoimi stałymi regułami.
{
  const YT = /(^|,)(www\.)?youtube\.com(,|$)/;
  const keys = new Set(), paths = new Set(), urls = new Set();
  const addPath = (p) => {
    p = p.trim().replace(/^(ytInitialPlayerResponse|playerResponse)\./, "");
    if (!p || /^(legacy)?important$/i.test(p) || /[^\w.\[\]-]/.test(p) || p.startsWith("..")) return;
    if (/^\w+$/.test(p)) keys.add(p); else paths.add(p);
  };
  const args = (s) => s.split(/,\s*/);
  for (const line of fs.readFileSync("lists/ubo.txt", "utf8").split(/\r?\n/)) {
    if (line.startsWith("!")) continue;
    let m;
    if ((m = /^([^#]+)##\+js\((.*)\)\s*$/.exec(line)) && YT.test(m[1])) {
      const a = args(m[2]), fn = a[0];
      if (fn === "set" && /^(undefined|null|false|0)$/.test((a[2] || "").trim())) addPath(a[1]);
      else if (fn === "json-prune" || fn === "json-prune-fetch-response" || fn === "json-prune-xhr-response") {
        a[1].split(/\s+/).forEach(addPath);
        const u = a.slice(2).join(",").match(/url:\/?([^,)]*?)\/?(\s|,|$)/);
        if (u && u[1]) urls.add(u[1].replace(/\\\?/g, "?").replace(/\?$/, ""));
      } else if (/replace-(xhr|fetch)-response|^trusted-rpfr$/.test(fn)) {
        const k = /^'"(\w+)"'$/.exec((a[1] || "").trim());
        if (k) keys.add(k[1]);
      }
    } else if ((m = /^\|\|(?:www\.)?youtube\.com\/([^$]*)\$.*replace=\/"(\w+)"\//.exec(line))) {
      keys.add(m[2]);
      urls.add(m[1].replace(/[?*]+$/, ""));
    }
  }
  const rules = { keys: [...keys], paths: [...paths], urls: [...urls].filter((u) => u.length > 2) };
  fs.writeFileSync(path.join(OUT, "yt-rules.js"),
    "// Wygenerowane przez build.mjs z list uBlock Origin – nie edytować ręcznie.\n" +
    "Object.defineProperty(window, \"__ytxRules\", { value: " + JSON.stringify(rules) + ", configurable: true });\n");
  console.log("youtube: kluczy", rules.keys.length, "ścieżek", rules.paths.length, "adresów", rules.urls.length, JSON.stringify(rules));
}

// ---------- Scriptlety (+js) – oryginalna biblioteka uBlock Origin (vendor/ubo-resources, GPL-3.0) ----------
// Zapas: AdGuard Scriptlets dla nazw, których uBO nie zna. Dla każdego scriptletu jeden plik
// scriptlets/<nazwa>.js z tabelą domena → argumenty; manifest wstrzykuje go tylko na domenach, które go używają.
// Obsługa domen "nazwa.*" (ta sama strona pod różnymi końcówkami, np. example.pl / example.com).
{
  const { loadUboScriptlets } = await import("./ubo-scriptlets.mjs");
  const ubo = fs.existsSync("vendor/ubo-resources") ? loadUboScriptlets("vendor/ubo-resources") : new Map();
  const ag = JSON.parse(fs.readFileSync("node_modules/@adguard/scriptlets/dist/scriptlets.corelibs.json", "utf8")).scriptlets;
  const agByName = new Map();
  ag.forEach((s, i) => s.names.forEach((n) => agByName.set(n, i)));
  // rozwiązanie nazwy -> { key, name, world, trust, code(argsVar) }
  const resolve = (n) => {
    n = n.trim();
    const u = ubo.get(n) || ubo.get(n.replace(/\.js$/, "")) || ubo.get(n + ".js");
    if (u) return { key: "u:" + u.name, name: u.name.replace(/\.js$/, ""), world: u.world, trusted: u.requiresTrust,
      parts: u.parts, call: `function (a) { return ${u.fnName}.apply(null, a); }` };
    for (const c of [n, n + ".js", "ubo-" + n, "ubo-" + n + ".js", n.replace(/\.js$/, ""), "ubo-" + n.replace(/\.js$/, "")]) {
      if (!agByName.has(c)) continue;
      const i = agByName.get(c), nm = ag[i].names[0];
      const v = "__ag_" + nm.replace(/\W/g, "_");
      return { key: "a:" + nm, name: "ag-" + nm, world: "MAIN", trusted: /trusted/.test(nm), parts: [[v, "var " + v + " = " + ag[i].scriptlet + ";"]],
        call: `function (a) { return ${v}({ name: ${JSON.stringify(nm)}, args: a, engine: "extension", version: "1", verbose: false }, a); }` };
    }
    return null;
  };
  const splitArgs = (s) => {
    const out = [];
    let cur = "", q = null, started = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\\" && s[i + 1] === ",") { cur += ","; i++; continue; }
      if (q) { if (ch === q && (s[i + 1] === undefined || /[\s,]/.test(s[i + 1]))) q = null; else cur += ch; continue; }
      if (!started && (ch === '"' || ch === "'" || ch === "`")) { q = ch; started = true; continue; }
      if (ch === ",") { out.push(cur.trim()); cur = ""; started = false; continue; }
      if (ch !== " " || started) { started = true; cur += ch; }
    }
    out.push(cur.trim());
    return out;
  };
  const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
  const ENTITY = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.\*$/i;
  const okDom = (d) => HOST.test(d) || ENTITY.test(d);
  const files = new Map(); // key -> { R, args: [], keys: Map, map: host -> [...] }
  const exc = []; // [host, key|null, argsJSON|null]
  const SRC = [["lists/ubo.txt", true], ["lists/polish.txt", false], ["lists/custom.txt", true]].filter(([f]) => fs.existsSync(f));
  let n = 0, skipped = 0;
  const why = {};
  for (const [f, trusted] of SRC) {
    for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
      const m = /^([^#!]*)#(@?)#\+js\((.*)\)\s*$/.exec(line);
      if (!m) continue;
      const doms = m[1].split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
      if (m[2]) { // wyjątek
        const a = m[3].trim() ? splitArgs(m[3]) : null;
        const R = a ? resolve(a[0]) : null;
        for (const d of doms) if (okDom(d)) exc.push([d, R ? R.key : null, a ? JSON.stringify(a.slice(1)) : null]);
        continue;
      }
      const a = splitArgs(m[3]);
      const R = resolve(a[0]);
      if (!R) { why[a[0]] = (why[a[0]] || 0) + 1; skipped++; continue; }
      if (R.trusted && !trusted) { skipped++; continue; }
      if (!doms.length) { skipped++; continue; } // ogólne (bez domeny) – pomijamy jak uBOL
      const inc = doms.filter((d) => !d.startsWith("~") && okDom(d));
      const excl = doms.filter((d) => d.startsWith("~")).map((d) => d.slice(1));
      if (!inc.length) { skipped++; continue; }
      const F = files.get(R.key) || { R, args: [], keys: new Map(), map: {} };
      files.set(R.key, F);
      const key = JSON.stringify(a.slice(1));
      if (!F.keys.has(key)) { F.keys.set(key, F.args.length); F.args.push(a.slice(1)); }
      const ai = F.keys.get(key);
      for (const d of inc) (F.map[d] ||= []).push(excl.length ? [ai, excl] : ai);
      n++;
    }
  }
  // wyjątki #@#+js(...) → wykluczenia przy pasujących wpisach (#@#+js() = żadnych scriptletów na domenie)
  const noAll = exc.filter((e) => e[1] === null && e[2] === null).map((e) => e[0]);
  for (const [host, key, args] of exc) {
    if (!key) continue;
    const F = files.get(key);
    if (!F || !F.keys.has(args)) continue;
    const ai = F.keys.get(args);
    for (const h of Object.keys(F.map)) if (host === h || host.endsWith("." + h)) F.map[h] = F.map[h].map((x) => (x === ai ? [ai, [host]] : Array.isArray(x) && x[0] === ai ? [ai, [...x[1], host]] : x));
  }
  // Jeden pakiet na świat wykonania (MAIN / ISOLATED), jak w uBOL: wstrzykiwany na każdej stronie, sam sprawdza
  // domenę (szybkie wyszukiwanie w tekście, dane parsowane tylko gdy domena pasuje). Bez tysięcy wzorców adresów
  // w manifeście – te potrafiły wywołać awarię Chrome (skok pamięci przy wczytywaniu wtyczki).
  const dir = path.join(OUT, "scriptlets");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const registry = [];
  let nDom = 0;
  for (const world of ["MAIN", "ISOLATED"]) {
    const W = [...files.values()].filter((F) => F.R.world === world);
    if (!W.length) continue;
    const fnSrc = new Map(); // nazwa funkcji -> kod (bez powtórzeń wspólnych zależności)
    const calls = [], M = {}, A = [], aKey = new Map();
    for (const F of W) {
      for (const [nm, code] of F.R.parts) if (!fnSrc.has(nm)) fnSrc.set(nm, code);
      const ci = calls.push(F.R.call) - 1;
      const amap = F.args.map((args) => { const k = JSON.stringify(args); if (!aKey.has(k)) { aKey.set(k, A.length); A.push(args); } return aKey.get(k); });
      for (const [d, list] of Object.entries(F.map)) {
        if (/^\d+\.\d+\.\d+\.\d+$/.test(d)) continue;
        for (const e of list) (M[d] ||= []).push(typeof e === "number" ? [ci, amap[e]] : [ci, amap[e[0]], e[1]]);
      }
    }
    const doms = Object.keys(M);
    nDom += doms.length;
    const data = JSON.stringify({ M, A, NO: noAll });
    const file = "scriptlets/" + world.toLowerCase() + ".js";
    const code = `// Wygenerowane przez build.mjs (scriptlety uBlock Origin / AdGuard, GPL-3.0) – nie edytować.
(function () {
  var h = location.hostname;
  if (!h) { try { h = window.top.location.hostname; } catch (e) {} }
  if (!h) return;
  var IDX = ${JSON.stringify("\n" + doms.join("\n") + "\n")};
  var lab = h.split("."), keys = [];
  for (var k = 0; k < lab.length; k++) {
    keys.push(lab.slice(k).join("."));
    // domena "nazwa.*": nazwa + końcówka z 1–2 członów (example.pl, example.com.pl)
    for (var t = k + 1; t < lab.length && lab.length - t <= 2; t++) keys.push(lab.slice(k, t).join(".") + ".*");
  }
  var hit = false;
  for (var i = 0; i < keys.length; i++) if (IDX.indexOf("\\n" + keys[i] + "\\n") >= 0) { hit = true; break; }
  if (!hit) return;
  var D = JSON.parse(${JSON.stringify(data)});
  var under = function (x) {
    if (x.slice(-2) === ".*") { var p = x.slice(0, -2), j = h.indexOf(p + "."); return j >= 0 && (j === 0 || h[j - 1] === ".") && h.slice(j + p.length + 1).split(".").length <= 2; }
    return h === x || h.slice(-x.length - 1) === "." + x;
  };
  for (var n = 0; n < D.NO.length; n++) if (under(D.NO[n])) return;
  var todo = [], seen = {};
  for (var q = 0; q < keys.length; q++) {
    var l = D.M[keys[q]];
    if (l) for (var j = 0; j < l.length; j++) {
      var e = l[j], key = e[0] + ":" + e[1];
      if (seen[key] || (e[2] && e[2].some(under))) continue;
      seen[key] = 1; todo.push(e);
    }
  }
  if (!todo.length) return;
  var scriptletGlobals = {};
${[...fnSrc.values()].join("\n")}
  var C = [${calls.join(",\n")}];
  for (var z = 0; z < todo.length; z++) { try { C[todo[z][0]](D.A[todo[z][1]]); } catch (e) {} }
})();
`;
    fs.writeFileSync(path.join(OUT, file), code);
    registry.push({ file, world, all: true });
    console.log("scriptlety", world, "skryptów", W.length, "domen", doms.length, "rozmiar KB", Math.round(code.length / 1024));
  }
  fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify(registry));
  console.log("scriptlety: reguł", n, "pominiętych", skipped, "rodzajów", files.size, "(uBO:", [...files.keys()].filter((k) => k.startsWith("u:")).length + ")",
    "domen", nDom, "wyjątków", exc.length, "nieznane:", JSON.stringify(why));
  const { applyRegistry } = await import("./lib-manifest.mjs");
  if (fs.existsSync(path.join(OUT, "manifest.json"))) console.log("manifest: wpisano", applyRegistry(OUT), "skryptów");
}
