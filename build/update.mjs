// Budowa i aktualizacja wtyczki (GitHub Actions co 6 h albo lokalnie: node update.mjs [--force]).
// 1) pobiera listy, 2) sprawdza, czy są poprawne, 3) buduje reguły w katalogu tymczasowym,
// 4) sprawdza wynik i dopiero wtedy podmienia pliki wtyczki, 5) zapisuje build-stamp.json –
// wtyczka sama się przeładuje, gdy go zauważy. Każdy błąd = zostaje poprzednia, działająca wersja.
// Użycie: node update.mjs [--force]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyRegistry } from "./lib-manifest.mjs";
import { buildFirefox } from "./firefox.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
// Źródła wtyczki (pisane ręcznie) i katalog wynikowy (gotowa wtyczka do wczytania w przeglądarce)
const SRC = path.resolve(process.env.SRC_DIR || path.join(DIR, "../extension"));
const EXT = path.resolve(process.env.EXT_DIR || path.join(DIR, "../dist/chrome"));
fs.mkdirSync(EXT, { recursive: true });
const STAGE = path.join(DIR, "stage");
const BACKUP = path.join(DIR, "backup");
const LOG = path.join(DIR, "update.log");
const FORCE = process.argv.includes("--force");

const SOURCES = {
  easylist: ["https://easylist.to/easylist/easylist.txt"],
  easyprivacy: ["https://easylist.to/easylist/easyprivacy.txt"],
  // polskie filtry + uzupełnienie dla uBlock Origin (scriptlety i reguły proceduralne, m.in. dla WP/Onetu)
  // (adblock.txt dołącza przez !#include uzupełnienia: adblock_suplement.txt i adblock_ublock.txt)
  // + polskie filtry RODO/ciasteczkowe (okna zgód na polskich stronach)
  polish: ["https://raw.githubusercontent.com/MajkiIT/polish-ads-filter/master/polish-adblock-filters/adblock.txt",
    "https://raw.githubusercontent.com/MajkiIT/polish-ads-filter/master/cookies_filters/adblock_cookies.txt",
    // EasyList Cookie (Fanboy, wersja dla uBO) – wymagana przez polskie filtry RODO
    "https://secure.fanboy.co.nz/fanboy-cookiemonster_ubo.txt"],
  // filtry uBO + "quick fixes" (tam najszybciej trafiają poprawki na nowe sztuczki YouTube)
  // + "unbreak": wyjątki naprawiające strony zepsute przez inne listy
  ubo: ["https://ublockorigin.github.io/uAssets/filters/filters.txt", "https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt",
    "https://ublockorigin.github.io/uAssets/filters/unbreak.txt", "https://ublockorigin.github.io/uAssets/filters/privacy.txt",
    // okna zgód na cookies (uBO "Cookie notices"): ukrywanie + automatyczne wybranie odmowy/ustawień domyślnych
    "https://ublockorigin.github.io/uAssets/filters/annoyances-cookies.txt"],
};
const MIN_KB = { easylist: 500, easyprivacy: 500, polish: 100, ubo: 150 };
// Pliki wtyczki tworzone przez build.mjs
const OUTPUTS = ["rulesets/index.json",
  "generic.css", "generic-static.css", "yt-static.css", "generic-index.json", "cosmetic-hosts.json", "cosmetic-except.json", "cosmetic-proc.json", "yt-rules.js",
  "lib/extended-css.js", "scriptlets/registry.json", "site-static/registry.json"];
const DIRS = ["site-static", "scriptlets", "rulesets", "web_accessible_resources"]; // całe katalogi podmieniane w komplecie
const MAX_RULES = 300000; // limit Chrome dla reguł statycznych z zapasem

const log = (...a) => {
  const line = new Date().toISOString() + " " + a.join(" ");
  console.log(line);
  try {
    const old = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").split("\n").slice(-400).join("\n") : "";
    fs.writeFileSync(LOG, old + (old.endsWith("\n") || !old ? "" : "\n") + line + "\n");
  } catch (_) {}
};

const get = async (url) => {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "yt-czysty-odtwarzacz-updater/1.0" }, signal: AbortSignal.timeout(60000) });
      if (r.ok) return await r.text();
      log("pobieranie", url, "HTTP", r.status);
    } catch (e) {
      log("pobieranie", url, "błąd", String(e.message || e));
    }
    await new Promise((r) => setTimeout(r, 5000 * (i + 1)));
  }
  return null;
};

// Listy uBO i polskie filtry składają się z wielu plików (!#include) i mają warunki (!#if env_chromium …).
// Rozwijamy je tak jak uBlock Origin Lite dla Chrome – inaczej brakowało ponad 1 MB reguł (lata 2020–2026).
const PREPROC = { env_chromium: true, env_mv3: true, ext_ublock: true, ext_ubol: true, cap_user_stylesheet: true,
  cap_html_filtering: false, env_mobile: false, env_firefox: false, env_safari: false, env_edge: false, adguard: false, ext_abp: false };
const evalCond = (expr) => {
  const toks = expr.match(/!|&&|\|\||\(|\)|[\w-]+/g) || [];
  let i = 0;
  const prim = () => {
    const t = toks[i++];
    if (t === "!") return !prim();
    if (t === "(") { const v = or(); i++; return v; }
    return PREPROC[t] === true;
  };
  const and = () => { let v = prim(); while (toks[i] === "&&") { i++; v = prim() && v; } return v; };
  const or = () => { let v = and(); while (toks[i] === "||") { i++; v = and() || v; } return v; };
  try { return or(); } catch (_) { return false; }
};
const getList = async (url, depth = 0) => {
  const text = await get(url);
  if (text === null) return null;
  const out = [], stack = [];
  const active = () => stack.every((x) => x);
  for (const line of text.split(/\r?\n/)) {
    const m = /^!#(if|else|endif|include)\b\s*(.*)$/.exec(line);
    if (!m) { if (active()) out.push(line); continue; }
    if (m[1] === "if") stack.push(evalCond(m[2]));
    else if (m[1] === "else") { if (stack.length) stack.push(!stack.pop()); }
    else if (m[1] === "endif") stack.pop();
    else if (m[1] === "include" && active() && depth < 3) {
      const inc = new URL(m[2].trim(), url);
      if (inc.origin !== new URL(url).origin) continue; // tylko pliki z tego samego źródła (jak w uBO)
      const t = await getList(inc.href, depth + 1);
      if (t === null) return null; // brak części listy = lista niekompletna -> zostaje poprzednia
      out.push(t);
    }
  }
  return out.join("\n");
};

// Wynik każdego uruchomienia (także nieudanego) – okienko wtyczki pokazuje, kiedy ostatnio sprawdzano listy
const checkFile = path.join(EXT, "update-check.json");
const report = (ok, msg) => { try { fs.writeFileSync(checkFile, JSON.stringify({ checked: new Date().toISOString(), ok, msg })); } catch (_) {} };
const fail = (msg) => { log(msg); report(false, msg.slice(0, 200)); process.exitCode = 1; };
const hash = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 12);
const headerOf = (t) => (t.match(/^! (Version|Last modified): (.+)$/m) || [])[2] || "";

// Gotowe reguły sieciowe uBlock Origin Lite (najnowsze wydanie) -> vendor/ubol
// oraz źródła scriptletów uBlock Origin (najnowsze wydanie) -> vendor/ubo-resources.
// Każdy błąd = zostaje poprzednia kopia w repozytorium. Zwraca true, gdy coś się zmieniło.
const UBOL_IDS = ["ublock-filters", "easylist", "easyprivacy", "pgl", "ublock-badware", "urlhaus-full", "pol-0"];
// dodatkowe (gdy są w wydaniu): mniej ciężkich skryptów na stronach – widżety społecznościowe, czaty, okna zgód,
// prośby o powiadomienia, widżety AI
const UBOL_EXTRA = ["annoyances-cookies", "annoyances-social", "annoyances-widgets", "annoyances-notifications", "annoyances-ai"];
const gh = async (p) => {
  const h = { "User-Agent": "adkick-updater", Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) h.Authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const r = await fetch("https://api.github.com/" + p, { headers: h, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error("GitHub API " + p + " HTTP " + r.status);
  return r.json();
};
async function refreshUbol() {
  const dir = path.join(DIR, "vendor", "ubol");
  const cur = fs.existsSync(path.join(dir, "VERSION")) ? fs.readFileSync(path.join(dir, "VERSION"), "utf8").trim() : "";
  const rel = await gh("repos/uBlockOrigin/uBOL-home/releases/latest");
  if (rel.tag_name === cur) return false;
  const asset = rel.assets.find((a) => /chromium\.zip$/.test(a.name));
  if (!asset) throw new Error("uBOL: brak paczki chromium w " + rel.tag_name);
  const tmp = path.join(DIR, "vendor", "ubol.tmp");
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const zip = path.join(tmp, "u.zip");
  const r = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error("uBOL: pobieranie HTTP " + r.status);
  fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
  const x = path.join(tmp, "x");
  fs.mkdirSync(x);
  try { execFileSync("unzip", ["-q", zip, "rulesets/main/*", "rulesets/regex/*", "web_accessible_resources/*", "LICENSE.txt", "-d", x]); }
  catch (_) { execFileSync("tar", ["-xf", zip, "-C", x]); }
  const out = path.join(tmp, "out");
  for (const d of ["main", "regex", "war"]) fs.mkdirSync(path.join(out, d), { recursive: true });
  const MIN = { "ublock-filters": 2000, easylist: 1500, easyprivacy: 4000 };
  for (const id of UBOL_IDS) {
    const f = path.join(x, "rulesets", "main", id + ".json");
    const rules = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!Array.isArray(rules) || rules.length < (MIN[id] || 1)) throw new Error("uBOL: podejrzany zestaw " + id + " (" + rules.length + ")");
    fs.copyFileSync(f, path.join(out, "main", id + ".json"));
    const rx = path.join(x, "rulesets", "regex", id + ".json");
    if (fs.existsSync(rx)) { JSON.parse(fs.readFileSync(rx, "utf8")); fs.copyFileSync(rx, path.join(out, "regex", id + ".json")); }
  }
  for (const id of UBOL_EXTRA) {
    const f = path.join(x, "rulesets", "main", id + ".json");
    if (!fs.existsSync(f)) continue;
    JSON.parse(fs.readFileSync(f, "utf8"));
    fs.copyFileSync(f, path.join(out, "main", id + ".json"));
    const rx = path.join(x, "rulesets", "regex", id + ".json");
    if (fs.existsSync(rx)) { JSON.parse(fs.readFileSync(rx, "utf8")); fs.copyFileSync(rx, path.join(out, "regex", id + ".json")); }
  }
  const war = path.join(x, "web_accessible_resources");
  for (const f of fs.readdirSync(war)) fs.copyFileSync(path.join(war, f), path.join(out, "war", f));
  if (fs.existsSync(path.join(x, "LICENSE.txt"))) fs.copyFileSync(path.join(x, "LICENSE.txt"), path.join(out, "LICENSE.txt"));
  fs.writeFileSync(path.join(out, "VERSION"), rel.tag_name + "\n");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(out, dir);
  fs.rmSync(tmp, { recursive: true, force: true });
  log("uBOL: nowe reguły sieciowe", cur || "-", "->", rel.tag_name);
  return true;
}
async function refreshUboResources() {
  const dir = path.join(DIR, "vendor", "ubo-resources");
  const cur = fs.existsSync(path.join(dir, "VERSION")) ? fs.readFileSync(path.join(dir, "VERSION"), "utf8").trim() : "";
  const rel = await gh("repos/gorhill/uBlock/releases/latest");
  if (rel.tag_name === cur) return false;
  const list = await gh("repos/gorhill/uBlock/contents/src/js/resources?ref=" + encodeURIComponent(rel.tag_name));
  const tmp = path.join(DIR, "vendor", "ubo-resources.tmp");
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const f of list.filter((f) => f.type === "file" && f.name.endsWith(".js"))) {
    const t = await get(f.download_url);
    if (!t) throw new Error("uBO: nie pobrano " + f.name);
    fs.writeFileSync(path.join(tmp, f.name), t);
  }
  const { loadUboScriptlets } = await import("./ubo-scriptlets.mjs");
  const n = new Set(loadUboScriptlets(tmp).values()).size;
  if (n < 80) throw new Error("uBO: za mało scriptletów (" + n + ")");
  fs.writeFileSync(path.join(tmp, "VERSION"), rel.tag_name + "\n");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  log("uBO: nowe scriptlety", cur || "-", "->", rel.tag_name, "(" + n + ")");
  return true;
}

async function main() {
  let vendorChanged = false;
  for (const [name, fn] of [["uBOL", refreshUbol], ["uBO", refreshUboResources]]) {
    try { if (await fn()) vendorChanged = true; } catch (e) { log(name + ": zostaje poprzednia kopia –", String(e.message || e).slice(0, 200)); }
  }
  // 1–2) Pobierz i sprawdź listy
  const lists = {};
  let changed = FORCE || vendorChanged;
  for (const [name, urls] of Object.entries(SOURCES)) {
    const file = path.join(DIR, "lists", name + ".txt");
    const parts = [];
    for (const u of urls) parts.push(await getList(u));
    const text = parts.every(Boolean) ? parts.join("\n") : null;
    const ok = text && text.length > MIN_KB[name] * 1024 && /^! Title:/m.test(text) && text.split("\n").length > 1000;
    if (!ok) {
      log("LISTA", name, "niepoprawna lub niedostępna – zostaje poprzednia");
      lists[name] = { ver: "poprzednia" };
      continue;
    }
    const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (hash(old) !== hash(text)) { changed = true; fs.writeFileSync(file + ".new", text); }
    lists[name] = { ver: headerOf(text), kb: Math.round(text.length / 1024), changed: hash(old) !== hash(text) };
  }
  const stampFile = path.join(EXT, "build-stamp.json");
  const prevStamp = fs.existsSync(stampFile) ? JSON.parse(fs.readFileSync(stampFile, "utf8")) : null;
  // własne poprawki (lists/custom.txt) i wersja silnika budowy też wymuszają przebudowę
  const srcFiles = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(SRC, f)).isFile()).sort();
  const customHash = hash([path.join(DIR, "lists", "custom.txt"), path.join(DIR, "build.mjs"), path.join(DIR, "update.mjs"), path.join(DIR, "ubo-scriptlets.mjs"), path.join(DIR, "scriptlet-overrides.mjs"),
    path.join(DIR, "vendor", "ubol", "VERSION"), path.join(DIR, "vendor", "ubo-resources", "VERSION"), ...srcFiles.map((f) => path.join(SRC, f))]
    .map((f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "")).join("|"));
  if (!prevStamp || prevStamp.custom !== customHash) changed = true;
  if (!changed && prevStamp) {
    log("bez zmian w listach");
    report(true, "bez zmian");
    return;
  }

  // 3) Zbuduj w katalogu tymczasowym (na kopiach list)
  const bak = {};
  for (const name of Object.keys(SOURCES)) {
    const f = path.join(DIR, "lists", name + ".txt");
    if (fs.existsSync(f + ".new")) { bak[name] = fs.existsSync(f) ? fs.readFileSync(f) : null; fs.renameSync(f + ".new", f); }
  }
  const restoreLists = () => { for (const [n, b] of Object.entries(bak)) if (b) fs.writeFileSync(path.join(DIR, "lists", n + ".txt"), b); };
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(path.join(STAGE, "rulesets"), { recursive: true });
  try {
    const out = execFileSync(process.execPath, [path.join(DIR, "build.mjs")], { cwd: DIR, env: { ...process.env, BUILD_OUT: STAGE, SRC_DIR: SRC }, encoding: "utf8", timeout: 15 * 60000, maxBuffer: 64e6 });
    log("budowa:", out.trim().split("\n").filter((l) => /reguły|RAZEM|kosmetyka|youtube: kluczy|scriptlety|proceduralne/.test(l)).map((l) => l.slice(0, 120)).join(" | "));
  } catch (e) {
    restoreLists();
    fail("BUDOWA NIEUDANA – zostaje poprzednia wersja: " + String(e.stderr || e.message).slice(0, 500));
    return;
  }

  // 4) Sprawdź wynik: wszystkie pliki są, JSON-y się parsują, liczba reguł nie spadła drastycznie
  let total = 0;
  {
    const sum = (dir) => !fs.existsSync(path.join(dir, "rulesets", "index.json")) ? 0 :
      JSON.parse(fs.readFileSync(path.join(dir, "rulesets", "index.json"), "utf8")).reduce((a, r) => a + JSON.parse(fs.readFileSync(path.join(dir, r.path), "utf8")).length, 0);
    total = sum(STAGE);
    const before = sum(EXT);
    const ids = (dir) => !fs.existsSync(path.join(dir, "rulesets", "index.json")) ? [] : JSON.parse(fs.readFileSync(path.join(dir, "rulesets", "index.json"), "utf8")).map((r) => r.id);
    const engineSwitch = ids(STAGE).includes("ublock-filters") !== ids(EXT).includes("ublock-filters"); // zmiana silnika reguł: inna skala liczb
    if (before && !engineSwitch && total < before * 0.6) { restoreLists(); fail("PODEJRZANIE MAŁO REGUŁ " + before + " -> " + total + " – przerwano"); return; }
    for (const r of JSON.parse(fs.readFileSync(path.join(STAGE, "rulesets", "index.json"), "utf8"))) if (fs.statSync(path.join(STAGE, r.path)).size > 4.8e6) { restoreLists(); fail("ZA DUŻY PLIK " + r.path); return; }
  }
  for (const f of OUTPUTS) {
    const p = path.join(STAGE, f);
    if (!fs.existsSync(p) || fs.statSync(p).size < 20) { restoreLists(); fail("BRAK PLIKU " + f + " – przerwano"); return; }
    if (f.endsWith(".json")) {
      const now = JSON.parse(fs.readFileSync(p, "utf8"));
      if (false) {
        total += now.length;
        const cur = path.join(EXT, f);
        const before = fs.existsSync(cur) ? JSON.parse(fs.readFileSync(cur, "utf8")).length : 0;
        if (before && now.length < before * 0.6) { restoreLists(); fail("PODEJRZANIE MAŁO REGUŁ " + f + " " + before + " -> " + now.length + " – przerwano"); return; }
      }
    }
  }
  if (total > MAX_RULES) { restoreLists(); fail("ZA DUŻO REGUŁ " + total + " – przerwano"); return; }

  // 5) Kopia zapasowa i podmiana; znacznik na końcu (wtyczka przeładuje się dopiero po komplecie plików)
  fs.rmSync(BACKUP, { recursive: true, force: true });
  for (const d of ["rulesets", "lib"]) fs.mkdirSync(path.join(BACKUP, d), { recursive: true });
  for (const d of DIRS) if (fs.existsSync(path.join(EXT, d))) fs.cpSync(path.join(EXT, d), path.join(BACKUP, d), { recursive: true });
  if (fs.existsSync(path.join(EXT, "manifest.json"))) fs.copyFileSync(path.join(EXT, "manifest.json"), path.join(BACKUP, "manifest.json"));
  for (const f of OUTPUTS) {
    const cur = path.join(EXT, f);
    if (fs.existsSync(cur) && !f.startsWith("scriptlets/")) fs.copyFileSync(cur, path.join(BACKUP, f));
  }
  // źródła (kod wtyczki) – manifest z numerem wersji z daty budowy (rośnie przy każdej aktualizacji, wymaga tego Firefox)
  for (const f of srcFiles) {
    fs.mkdirSync(path.dirname(path.join(EXT, f)), { recursive: true });
    fs.copyFileSync(path.join(SRC, f), path.join(EXT, f));
  }
  {
    const mfp = path.join(EXT, "manifest.json");
    const m = JSON.parse(fs.readFileSync(mfp, "utf8"));
    const d = new Date(), base = m.version.split(".").slice(0, 2).join(".");
    const yday = Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1;
    m.version = base + "." + ((d.getUTCFullYear() % 100) * 1000 + yday) + "." + (d.getUTCHours() * 100 + d.getUTCMinutes());
    fs.writeFileSync(mfp, JSON.stringify(m, null, 2));
  }
  for (const f of OUTPUTS) {
    fs.mkdirSync(path.dirname(path.join(EXT, f)), { recursive: true });
    fs.copyFileSync(path.join(STAGE, f), path.join(EXT, f) + ".tmp");
    fs.renameSync(path.join(EXT, f) + ".tmp", path.join(EXT, f));
  }
  for (const d of DIRS) {
    if (!fs.existsSync(path.join(STAGE, d))) continue;
    fs.rmSync(path.join(EXT, d), { recursive: true, force: true });
    fs.cpSync(path.join(STAGE, d), path.join(EXT, d), { recursive: true });
  }
  fs.mkdirSync(path.join(EXT, "lib"), { recursive: true });
  log("manifest: scriptletów", applyRegistry(EXT));
  const stamp = { version: new Date().toISOString(), ext: JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8")).version, rules: total, lists, custom: customHash };
  fs.writeFileSync(stampFile + ".tmp", JSON.stringify(stamp, null, 1));
  fs.renameSync(stampFile + ".tmp", stampFile);
  fs.rmSync(STAGE, { recursive: true, force: true });
  report(true, "zaktualizowano"); // przed kopią dla Firefoksa – okienko pokazuje tam datę sprawdzenia filtrów
  try { buildFirefox(EXT, process.env.FF_DIR || path.join(DIR, "../dist/firefox"), process.env.FF_UPDATE_URL || ""); } catch (e) { log("Firefox: nie udało się odświeżyć kopii:", String(e.message || e)); }
  log("ZAKTUALIZOWANO: reguł", total, JSON.stringify(lists));
}

main().catch((e) => fail("BŁĄD " + String(e.stack || e).slice(0, 800)));
