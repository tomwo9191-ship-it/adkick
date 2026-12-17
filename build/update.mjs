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
  polish: ["https://raw.githubusercontent.com/MajkiIT/polish-ads-filter/master/polish-adblock-filters/adblock.txt",
    "https://raw.githubusercontent.com/MajkiIT/polish-ads-filter/master/polish-adblock-filters/adblock_ublock.txt"],
  // filtry uBO + "quick fixes" (tam najszybciej trafiają poprawki na nowe sztuczki YouTube)
  // + "unbreak": wyjątki naprawiające strony zepsute przez inne listy
  ubo: ["https://ublockorigin.github.io/uAssets/filters/filters.txt", "https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt",
    "https://ublockorigin.github.io/uAssets/filters/unbreak.txt"],
};
const MIN_KB = { easylist: 500, easyprivacy: 500, polish: 100, ubo: 150 };
// Pliki wtyczki tworzone przez build.mjs
const OUTPUTS = ["rulesets/index.json",
  "generic.css", "generic-index.json", "cosmetic-hosts.json", "cosmetic-except.json", "cosmetic-proc.json", "yt-rules.js",
  "lib/extended-css.js", "scriptlets/registry.json"];
const DIRS = ["scriptlets", "rulesets"]; // całe katalogi podmieniane w komplecie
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

// Wynik każdego uruchomienia (także nieudanego) – okienko wtyczki pokazuje, kiedy ostatnio sprawdzano listy
const checkFile = path.join(EXT, "update-check.json");
const report = (ok, msg) => { try { fs.writeFileSync(checkFile, JSON.stringify({ checked: new Date().toISOString(), ok, msg })); } catch (_) {} };
const fail = (msg) => { log(msg); report(false, msg.slice(0, 200)); process.exitCode = 1; };
const hash = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 12);
const headerOf = (t) => (t.match(/^! (Version|Last modified): (.+)$/m) || [])[2] || "";

async function main() {
  // 1–2) Pobierz i sprawdź listy
  const lists = {};
  let changed = FORCE;
  for (const [name, urls] of Object.entries(SOURCES)) {
    const file = path.join(DIR, "lists", name + ".txt");
    const parts = [];
    for (const u of urls) parts.push(await get(u));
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
  const customHash = hash([path.join(DIR, "lists", "custom.txt"), path.join(DIR, "build.mjs"), path.join(DIR, "update.mjs"), ...srcFiles.map((f) => path.join(SRC, f))]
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
    if (before && total < before * 0.6) { restoreLists(); fail("PODEJRZANIE MAŁO REGUŁ " + before + " -> " + total + " – przerwano"); return; }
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
    fs.rmSync(path.join(EXT, d), { recursive: true, force: true });
    fs.cpSync(path.join(STAGE, d), path.join(EXT, d), { recursive: true });
  }
  fs.mkdirSync(path.join(EXT, "lib"), { recursive: true });
  log("manifest: scriptletów", applyRegistry(EXT));
  const stamp = { version: new Date().toISOString(), ext: JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8")).version, rules: total, lists, custom: customHash };
  fs.writeFileSync(stampFile + ".tmp", JSON.stringify(stamp, null, 1));
  fs.renameSync(stampFile + ".tmp", stampFile);
  fs.rmSync(STAGE, { recursive: true, force: true });
  try { buildFirefox(EXT, process.env.FF_DIR || path.join(DIR, "../dist/firefox"), process.env.FF_UPDATE_URL || ""); } catch (e) { log("Firefox: nie udało się odświeżyć kopii:", String(e.message || e)); }
  log("ZAKTUALIZOWANO: reguł", total, JSON.stringify(lists));
  report(true, "zaktualizowano");
}

main().catch((e) => fail("BŁĄD " + String(e.stack || e).slice(0, 800)));
