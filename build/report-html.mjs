// Strona z wynikami automatycznych testów (site/testy.html) z test-report.json.
import fs from "node:fs";
const [inFile, outFile] = process.argv.slice(2);
const r = JSON.parse(fs.readFileSync(inFile, "utf8"));
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const cell = (x) => (!x || x.err ? `<td class="na" colspan="3">–</td>` : `<td>${x.ads ?? "–"}</td><td>${x.blocked ?? "–"}</td><td>${x.kb ?? "–"}</td>`);
const rows = r.rows.map((row) => {
  const a = row.adkick || {}, u = row.ubol || {};
  const cls = (a.ads || 0) > (u.ads || 0) ? "bad" : (a.ads || 0) < (u.ads || 0) ? "good" : "";
  return `<tr class="${cls}"><td>${esc(row.site.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}</td>${cell(a)}${cell(u)}</tr>`;
}).join("\n");
const yt = (l) => (l || []).map((x) => `${x.start ? (x.start / 1000).toFixed(1) + " s" : "brak startu"}${x.ad ? " (reklama!)" : ""}`).join(", ");
const s = r.summary;
fs.writeFileSync(outFile, `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AdKick – wyniki testów</title><style>
body{font:15px/1.5 system-ui,sans-serif;max-width:980px;margin:24px auto;padding:0 16px;color:#222}h1{font-size:24px}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{border-bottom:1px solid #e3e3e3;padding:5px 8px;text-align:right}th:first-child,td:first-child{text-align:left}
tr.bad td{background:#fff1f0}tr.good td{background:#f0fff3}.na{color:#999}.sum{display:flex;gap:24px;flex-wrap:wrap;margin:12px 0 20px}.sum div{background:#f6f6f6;border-radius:8px;padding:10px 14px}
</style></head><body>
<h1>AdKick – automatyczne testy</h1>
<p>Ostatni test: ${esc(new Date(r.date).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" }))}. Każda nowa wersja jest sprawdzana w przeglądarce w chmurze i porównywana z uBlock Origin Lite na ${r.rows.length} stronach.</p>
<div class="sum"><div><b>Widoczne reklamy</b><br>AdKick: ${s.adkick.ads} · uBOL: ${s.ubol.ads}</div>
<div><b>Zablokowane zapytania</b><br>AdKick: ${s.adkick.blocked} · uBOL: ${s.ubol.blocked}</div>
<div><b>Pobrane dane</b><br>AdKick: ${Math.round(s.adkick.kb / 1024)} MB · uBOL: ${Math.round(s.ubol.kb / 1024)} MB</div>
<div><b>YouTube – start filmu</b><br>AdKick: ${esc(yt(r.youtube.adkick))}<br>uBOL: ${esc(yt(r.youtube.ubol))}</div></div>
${s.worse.length ? `<p><b>Strony, gdzie AdKick pokazał więcej reklam niż uBOL:</b> ${esc(s.worse.join(", "))}</p>` : "<p>Na żadnej stronie AdKick nie pokazał więcej reklam niż uBOL.</p>"}
${s.broken.length ? `<p><b>Możliwe zepsute strony (dużo mniej treści niż z uBOL):</b> ${esc(s.broken.join(", "))}</p>` : ""}
<table><tr><th>Strona</th><th>AdKick: reklamy</th><th>zablok.</th><th>KB</th><th>uBOL: reklamy</th><th>zablok.</th><th>KB</th></tr>
${rows}</table>
<p style="color:#777;font-size:13px">„Reklamy” = widoczne ramki i bloki reklamowe wykryte automatycznie (przybliżenie). Test z serwera w chmurze (bez zgód cookies), więc część stron pokazuje mniej reklam niż w domu.</p>
</body></html>`);
console.log("raport:", outFile);
