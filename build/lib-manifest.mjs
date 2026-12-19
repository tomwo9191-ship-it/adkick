// Wpisuje do manifest.json wtyczki skrypty "scriptletów" wygenerowane przez build.mjs (scriptlets/registry.json).
import fs from "node:fs";
import path from "node:path";
export function applyRegistry(extDir) {
  const mf = path.join(extDir, "manifest.json");
  const reg = path.join(extDir, "scriptlets", "registry.json");
  if (!fs.existsSync(mf) || !fs.existsSync(reg)) return 0;
  const m = JSON.parse(fs.readFileSync(mf, "utf8"));
  const list = JSON.parse(fs.readFileSync(reg, "utf8"));
  m.content_scripts = m.content_scripts.filter((c) => !(c.js || []).some((j) => j.startsWith("scriptlets/")));
  // Uwaga: domeny podajemy w include_globs (przy matches = <all_urls>), a NIE jako tysiące wzorców w "matches".
  // Tysiące wzorców w "matches" wywoływały w Chrome 159 (przy części eksperymentów Chrome) skok pamięci
  // procesu głównego do kilku–kilkunastu GB i awarię przy wczytaniu wtyczki. Sam skrypt i tak sprawdza domenę.
  for (const e of list) {
    const cs = { matches: ["<all_urls>"], js: [e.file], run_at: "document_start", all_frames: true, match_about_blank: true };
    if (!e.all) cs.include_globs = e.matches.map((p) => p.replace("*://*.", "*://*"));
    if (e.world !== "ISOLATED") cs.world = "MAIN"; // część scriptletów uBO działa w świecie izolowanym
    m.content_scripts.push(cs);
  }
  // reguły najpopularniejszych stron wbudowane na stałe (działają od pierwszej klatki, bez procesu w tle)
  const ss = path.join(extDir, "site-static", "registry.json");
  m.content_scripts = m.content_scripts.filter((c) => !(c.css || []).some((j) => j.startsWith("site-static/")));
  if (fs.existsSync(ss)) for (const e of JSON.parse(fs.readFileSync(ss, "utf8"))) m.content_scripts.push({ matches: e.matches, css: [e.css], run_at: "document_start", all_frames: true });
  // zestawy reguł sieciowych (podzielone na części) z rulesets/index.json
  const ri = path.join(extDir, "rulesets", "index.json");
  if (fs.existsSync(ri)) m.declarative_net_request.rule_resources = JSON.parse(fs.readFileSync(ri, "utf8"));
  fs.writeFileSync(mf + ".tmp", JSON.stringify(m, null, 2));
  fs.renameSync(mf + ".tmp", mf);
  return list.length;
}
