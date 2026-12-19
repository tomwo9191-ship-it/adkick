// Tworzy wersję dla Firefoksa (128+) z wersji dla Chrome: ../yt-adblock-firefox
// Różnice: tło jako "scripts" zamiast service workera, identyfikator gecko, bez reguły z warunkiem na nagłówki odpowiedzi.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const DIR = path.dirname(fileURLToPath(import.meta.url));
// Firefox ma osobne rodzaje zapytań: obrazy z srcset/<picture> to "imageset", a sendBeacon to "beacon"
// (w Chrome: "image" i "ping"). Bez dopisania ich reklamy w <picture> i pingi śledzące przechodziły.
const ffTypes = (r) => {
  for (const k of ["resourceTypes", "excludedResourceTypes"]) {
    const t = r.condition?.[k];
    if (!t) continue;
    if (t.includes("image") && !t.includes("imageset")) t.push("imageset");
    if (t.includes("ping") && !t.includes("beacon")) t.push("beacon");
  }
};
const ffKnows = (r) => !["responseHeaders", "excludedResponseHeaders", "topDomains", "excludedTopDomains"].some((k) => r.condition?.[k]);
export function buildFirefox(SRC = path.resolve(DIR, "../dist/chrome"), OUT = path.resolve(DIR, "../dist/firefox"), updateUrl = process.env.FF_UPDATE_URL || "") {
  const TMP = OUT + ".tmp";
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.cpSync(SRC, TMP, { recursive: true, filter: (p) => !/[\\/]_metadata([\\/]|$)/.test(p) });
  const mf = path.join(TMP, "manifest.json");
  const m = JSON.parse(fs.readFileSync(mf, "utf8"));
  m.background = { scripts: ["background.js", "ff-badge.js"] };
  m.permissions.push("webRequest"); // tylko do licznika blokad na ikonie (ff-badge.js)
  m.browser_specific_settings = { gecko: { id: "czysty-odtwarzacz@github", strict_min_version: "128.0", data_collection_permissions: { required: ["none"] } } }; // wtyczka nie zbiera danych (wymagana deklaracja)
  if (updateUrl) m.browser_specific_settings.gecko.update_url = updateUrl; // aktualizacje z GitHub Pages
  for (const c of m.content_scripts) delete c.match_origin_as_fallback;
  fs.writeFileSync(mf, JSON.stringify(m, null, 2));
  // reguły z warunkami, których Firefox nie zna (nagłówki odpowiedzi, topDomains) – usuń z każdego zestawu
  for (const r of m.declarative_net_request.rule_resources) {
    const f = path.join(TMP, r.path);
    if (!fs.existsSync(f)) continue;
    const rules = JSON.parse(fs.readFileSync(f, "utf8"));
    for (const x of rules) ffTypes(x);
    const keep = rules.filter(ffKnows);
    fs.writeFileSync(f, JSON.stringify(keep));
  }
  // te same poprawki w regułach regex dodawanych dynamicznie
  const rx = path.join(TMP, "rulesets", "regex");
  if (fs.existsSync(rx)) for (const n of fs.readdirSync(rx)) {
    if (n === "index.json") continue;
    const f = path.join(rx, n), rules = JSON.parse(fs.readFileSync(f, "utf8"));
    rules.forEach(ffTypes);
    fs.writeFileSync(f, JSON.stringify(rules.filter(ffKnows))); // jedna nieznana reguła = Firefox odrzucał całą paczkę
  }
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.renameSync(TMP, OUT);
  return OUT;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log("Firefox:", buildFirefox());
