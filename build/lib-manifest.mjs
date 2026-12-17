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
  for (const e of list) m.content_scripts.push({ matches: e.matches, js: [e.file], run_at: "document_start", world: "MAIN", all_frames: true, match_about_blank: true });
  // zestawy reguł sieciowych (podzielone na części) z rulesets/index.json
  const ri = path.join(extDir, "rulesets", "index.json");
  if (fs.existsSync(ri)) m.declarative_net_request.rule_resources = JSON.parse(fs.readFileSync(ri, "utf8"));
  fs.writeFileSync(mf + ".tmp", JSON.stringify(m, null, 2));
  fs.renameSync(mf + ".tmp", mf);
  return list.length;
}
