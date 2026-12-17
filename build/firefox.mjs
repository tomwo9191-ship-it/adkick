// Tworzy wersję dla Firefoksa (128+) z wersji dla Chrome: ../yt-adblock-firefox
// Różnice: tło jako "scripts" zamiast service workera, identyfikator gecko, bez reguły z warunkiem na nagłówki odpowiedzi.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const DIR = path.dirname(fileURLToPath(import.meta.url));
export function buildFirefox(SRC = path.resolve(DIR, "../dist/chrome"), OUT = path.resolve(DIR, "../dist/firefox"), updateUrl = "") {
  const TMP = OUT + ".tmp";
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.cpSync(SRC, TMP, { recursive: true, filter: (p) => !/[\\/]_metadata([\\/]|$)/.test(p) });
  const mf = path.join(TMP, "manifest.json");
  const m = JSON.parse(fs.readFileSync(mf, "utf8"));
  m.background = { scripts: ["background.js"] };
  m.browser_specific_settings = { gecko: { id: "czysty-odtwarzacz@github", strict_min_version: "128.0" } };
  if (updateUrl) m.browser_specific_settings.gecko.update_url = updateUrl; // aktualizacje z GitHub Pages
  for (const c of m.content_scripts) delete c.match_origin_as_fallback;
  fs.writeFileSync(mf, JSON.stringify(m, null, 2));
  // reguły z warunkami, których Firefox nie zna (nagłówki odpowiedzi, topDomains) – usuń z każdego zestawu
  for (const r of m.declarative_net_request.rule_resources) {
    const f = path.join(TMP, r.path);
    if (!fs.existsSync(f)) continue;
    const rules = JSON.parse(fs.readFileSync(f, "utf8"));
    const keep = rules.filter((x) => !(x.condition && (x.condition.responseHeaders || x.condition.excludedResponseHeaders || x.condition.topDomains || x.condition.excludedTopDomains)));
    if (keep.length !== rules.length) fs.writeFileSync(f, JSON.stringify(keep));
  }
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.renameSync(TMP, OUT);
  return OUT;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log("Firefox:", buildFirefox());
