// Samonaprawa w chmurze (GitHub Actions, po bramce): strony z listy BROKEN_SITES są sprawdzane z wtyczką i bez niej
// (ci-test.mjs broken). Gdy wtyczka psuje stronę (zwykle nowa reguła-skrypt z list filtrów, jak fakt.pl 12.2026),
// wyłączamy na tej domenie skrypty z list (domena#@#+js()), budujemy ponownie i sprawdzamy jeszcze raz.
// Wyjątek zostaje tylko, jeśli naprawił stronę. Wynik: site/naprawy.json (na stronie z plikami).
//   node auto-heal.mjs <katalog_wtyczki> <plik_wyniku.json>
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const [ext, out] = process.argv.slice(2);
const custom = path.join(DIR, "lists", "custom.txt");
const run = (args, env = {}) => { try { execFileSync("node", args, { cwd: DIR, stdio: "inherit", env: { ...process.env, ...env } }); return true; } catch (_) { return false; } };
const broken = (sites, file) => {
  run(["ci-test.mjs", "broken", ext, sites.join(","), file]);
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return []; }
};
const report = { date: new Date().toISOString(), broken: [], fixed: [], notFixed: [] };
const first = broken([], path.join(DIR, "broken-1.json")).map(String);
report.broken = first;
if (first.length) {
  const orig = fs.readFileSync(custom, "utf8");
  const host = (u) => new URL(u).hostname.replace(/^www\./, "");
  const lines = first.map((u) => `${host(u)}#@#+js()`);
  fs.writeFileSync(custom, orig + "\n! --- samonaprawa CI " + report.date + ": strony zepsute przez skrypty z list\n" + lines.join("\n") + "\n");
  if (run(["update.mjs", "--force"])) {
    const still = broken(first, path.join(DIR, "broken-2.json")).map(String);
    report.fixed = first.filter((u) => !still.includes(u));
    report.notFixed = still;
    // zostawiamy tylko wyjątki, które pomogły
    const keep = report.fixed.map((u) => `${host(u)}#@#+js()`);
    if (keep.length !== lines.length) {
      fs.writeFileSync(custom, orig + (keep.length ? "\n! --- samonaprawa CI " + report.date + "\n" + keep.join("\n") + "\n" : ""));
      run(["update.mjs", "--force"]);
    }
  } else {
    fs.writeFileSync(custom, orig);
    run(["update.mjs", "--force"]);
  }
}
console.log("Samonaprawa:", JSON.stringify(report));
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1));
