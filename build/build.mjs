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
for (const L of ONLY_COSMETIC ? [] : LISTS) {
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

// ---------- Scriptlety (+js) – gotowe implementacje AdGuard Scriptlets (zgodne ze składnią uBlock Origin) ----------
// Dla każdego scriptletu jeden plik scriptlets/<nazwa>.js z tabelą domena → argumenty; manifest wstrzykuje
// go (świat strony, document_start) tylko na domenach, które go używają.
{
  const lib = JSON.parse(fs.readFileSync("node_modules/@adguard/scriptlets/dist/scriptlets.corelibs.json", "utf8")).scriptlets;
  const byName = new Map();
  lib.forEach((s, i) => s.names.forEach((n) => byName.set(n, i)));
  const resolve = (n) => {
    n = n.trim();
    for (const c of [n, n + ".js", "ubo-" + n, "ubo-" + n + ".js", n.replace(/\.js$/, ""), "ubo-" + n.replace(/\.js$/, "")]) if (byName.has(c)) return byName.get(c);
    return -1;
  };
  const splitArgs = (s) => {
    const out = [];
    let cur = "", q = null, started = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\\" && s[i + 1] === ",") { cur += ","; i++; continue; }
      if (q) { if (ch === q) q = null; else cur += ch; continue; }
      if (!started && (ch === '"' || ch === "'" || ch === "`")) { q = ch; started = true; continue; }
      if (ch === ",") { out.push(cur.trim()); cur = ""; started = false; continue; }
      if (ch !== " " || started) { started = true; cur += ch; }
    }
    out.push(cur.trim());
    return out;
  };
  const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
  const files = new Map(); // idx -> { args: [], key->argIdx, map: host -> [[argIdx, excl[]]] }
  const exc = []; // [host, idx|-1, argsJSON|null]
  const SRC = [["lists/ubo.txt", true], ["lists/polish.txt", false], ["lists/custom.txt", true]].filter(([f]) => fs.existsSync(f));
  let n = 0, skipped = 0;
  for (const [f, trusted] of SRC) {
    for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
      const m = /^([^#!]*)#(@?)#\+js\((.*)\)\s*$/.exec(line);
      if (!m) continue;
      const doms = m[1].split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
      if (m[2]) { // wyjątek
        const a = m[3].trim() ? splitArgs(m[3]) : null;
        const idx = a ? resolve(a[0]) : -1;
        for (const d of doms) if (HOST.test(d)) exc.push([d, idx, a ? JSON.stringify(a.slice(1)) : null]);
        continue;
      }
      const a = splitArgs(m[3]);
      const idx = resolve(a[0]);
      if (idx < 0 || (!trusted && /trusted/.test(a[0])) || !doms.length) { skipped++; continue; }
      const inc = doms.filter((d) => !d.startsWith("~") && HOST.test(d));
      const excl = doms.filter((d) => d.startsWith("~")).map((d) => d.slice(1));
      if (!inc.length) { skipped++; continue; }
      const F = files.get(idx) || { args: [], keys: new Map(), map: {} };
      files.set(idx, F);
      const key = JSON.stringify(a.slice(1));
      if (!F.keys.has(key)) { F.keys.set(key, F.args.length); F.args.push(a.slice(1)); }
      const ai = F.keys.get(key);
      for (const d of inc) (F.map[d] ||= []).push(excl.length ? [ai, excl] : ai);
      n++;
    }
  }
  // wyjątki #@#+js(...) → wykluczenia przy pasujących wpisach (#@#+js() = żadnych scriptletów na domenie)
  const noAll = exc.filter((e) => e[1] === -1 && e[2] === null).map((e) => e[0]);
  for (const [host, idx, key] of exc) {
    if (idx < 0) continue;
    const F = files.get(idx);
    if (!F || !F.keys.has(key)) continue;
    const ai = F.keys.get(key);
    for (const h of Object.keys(F.map)) if (host === h || host.endsWith("." + h)) F.map[h] = F.map[h].map((x) => (x === ai ? [ai, [host]] : Array.isArray(x) && x[0] === ai ? [ai, [...x[1], host]] : x));
  }
  const dir = path.join(OUT, "scriptlets");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const registry = [];
  for (const [idx, F] of files) {
    const name = lib[idx].names[0];
    const fn = lib[idx].scriptlet;
    const file = "scriptlets/" + name.replace(/[^\w.-]/g, "_") + ".js";
    const code = `// Wygenerowane przez build.mjs (AdGuard Scriptlets, GPL-3.0) – nie edytować.
(function () {
  var M = ${JSON.stringify(F.map)}, A = ${JSON.stringify(F.args)}, NO = ${JSON.stringify(noAll)};
  var h = location.hostname, ids = [], seen = {}, d = h;
  var under = function (x) { return h === x || h.slice(-x.length - 1) === "." + x; };
  for (var i = 0; i < NO.length; i++) if (under(NO[i])) return;
  for (;;) {
    var l = M[d];
    if (l) for (var j = 0; j < l.length; j++) {
      var e = l[j], ai = typeof e === "number" ? e : e[0], ex = typeof e === "number" ? null : e[1];
      if (ex && ex.some(under)) continue;
      if (!seen[ai]) { seen[ai] = 1; ids.push(ai); }
    }
    var k = d.indexOf(".");
    if (k < 0) break;
    d = d.slice(k + 1);
  }
  if (!ids.length) return;
  var f = ${fn};
  for (var t = 0; t < ids.length; t++) {
    try { f({ name: ${JSON.stringify(name)}, args: A[ids[t]], engine: "extension", version: "1", verbose: false }, A[ids[t]]); } catch (e) {}
  }
})();
`;
    fs.writeFileSync(path.join(OUT, file), code);
    const hosts = Object.keys(F.map).filter((h) => !/^\d+\.\d+\.\d+\.\d+$/.test(h));
    registry.push({ file, matches: hosts.map((h) => "*://*." + h + "/*") });
  }
  fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify(registry));
  console.log("scriptlety: reguł", n, "pominiętych", skipped, "plików", registry.length, "domen", new Set(registry.flatMap((r) => r.matches)).size, "wyjątków", exc.length);
  const { applyRegistry } = await import("./lib-manifest.mjs");
  if (fs.existsSync(path.join(OUT, "manifest.json"))) console.log("manifest: wpisano", applyRegistry(OUT), "skryptów");
}
