// Automatyczne testy wtyczki w prawdziwej przeglądarce (Chrome bez okna), uruchamiane w chmurze przy każdej budowie.
//  node ci-test.mjs gate <katalog_wtyczki>
//      Bramka publikacji: wtyczka musi się wczytać, wszystkie zestawy reguł muszą być włączone, reguły regex dodane,
//      a na stronie testowej muszą być blokowane zapytania. Błąd = budowa przerwana, użytkownicy zostają przy poprzedniej wersji.
//  node ci-test.mjs compare <katalog_wtyczki> <katalog_uBOL> <plik_ze_stronami> <wynik.json>
//      Porównanie z uBlock Origin Lite na wielu stronach (zablokowane zapytania, widoczne reklamy, tekst strony, YouTube).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME = process.env.CHROME_BIN || "google-chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adk-"));
  const p = spawn(CHROME, ["--headless=new", "--remote-debugging-port=" + port, "--user-data-dir=" + dir, "--no-first-run", "--no-default-browser-check",
    "--enable-unsafe-extension-debugging", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--no-sandbox", "about:blank"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); return { proc: p, ws: v.webSocketDebuggerUrl }; } catch (_) { await sleep(200); }
  }
  throw new Error("Chrome się nie uruchomił");
}
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pend = new Map(), listeners = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.j(new Error(JSON.stringify(m.error))) : p.r(m.result); }
    else listeners.forEach((f) => f(m));
  };
  const send = (method, params = {}, sessionId) => new Promise((r, j) => { const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const on = (f) => { listeners.push(f); return () => listeners.splice(listeners.indexOf(f), 1); };
  return { send, on, close: () => ws.close() };
}
const evalIn = async (c, s, expression) => {
  const r = await c.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, s);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
async function swSession(c, extId) {
  for (let i = 0; i < 30; i++) {
    const { targetInfos } = await c.send("Target.getTargets");
    const t = targetInfos.find((t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://" + extId + "/"));
    if (t) return (await c.send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId;
    await sleep(500);
  }
  return null;
}
async function openPage(c, url, settle = 4000) {
  const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await c.send("Target.attachToTarget", { targetId, flatten: true });
  const st = { req: 0, blocked: 0, bytes: 0 };
  const off = c.on((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Network.requestWillBeSent") st.req++;
    if (m.method === "Network.loadingFailed" && (m.params.blockedReason || /BLOCKED_BY_CLIENT/.test(m.params.errorText))) st.blocked++;
    if (m.method === "Network.loadingFinished") st.bytes += m.params.encodedDataLength || 0;
  });
  await c.send("Network.enable", {}, sessionId);
  await c.send("Page.enable", {}, sessionId);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const loaded = new Promise((r) => { const o = c.on((m) => { if (m.sessionId === sessionId && m.method === "Page.loadEventFired") { o(); r(); } }); });
  const t0 = Date.now();
  try { await c.send("Page.navigate", { url }, sessionId); } catch (_) {}
  await Promise.race([loaded, sleep(25000)]);
  st.loadMs = Date.now() - t0;
  await sleep(settle);
  return { sessionId, st, done: () => { off(); return c.send("Target.closeTarget", { targetId }).catch(() => {}); } };
}

const AD_PROBE = `(async()=>{
  const H=document.documentElement.scrollHeight;for(let y=0;y<Math.min(H,9000);y+=800){scrollTo(0,y);await new Promise(r=>setTimeout(r,300));}
  await new Promise(r=>setTimeout(r,2500));scrollTo(0,0);
  const AD=/doubleclick|googlesyndication|adservice\\.google|adnxs|smartadserver|criteo|taboola|outbrain|adform|rubiconproject|pubmatic|amazon-adsystem|teads|adocean|yieldlab|openx|casalemedia|3lift|sharethrough|adsrvr|media\\.net|\\/ads?\\//i;
  const vis=(e)=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return r.width>=100&&r.height>=50&&cs.visibility!=='hidden'&&cs.opacity!=='0'&&e.getClientRects().length>0};
  let ads=0;const seen=new Set();
  for(const f of document.querySelectorAll('iframe')){const s=f.src||'';if((AD.test(s)||/^(google_ads|aswift)/.test(f.id||''))&&vis(f)){ads++;seen.add(f)}}
  for(const e of document.querySelectorAll('ins.adsbygoogle,[id^="div-gpt-ad"],[id^="google_ads"],[data-google-query-id],[data-ad-slot],[data-adunit]')){if(vis(e)&&![...seen].some(s=>e.contains(s)||s.contains(e))){ads++;seen.add(e)}}
  for(const l of document.querySelectorAll('span,div,p,small')){if(l.children.length||!/^\\s*(reklama|advertisement|sponsored|anzeige)\\s*$/i.test(l.textContent)||!vis(l.parentElement||l))continue;let x=l;for(let i=0;i<4&&x;i++){x=x.parentElement;if(x&&x.innerText.length<200&&[...x.querySelectorAll('img,iframe')].some(vis)){if(![...seen].some(s=>x.contains(s)||s.contains(x))){ads++;seen.add(x)}break}}}
  return {ads, text: document.body ? document.body.innerText.length : 0}})()`;

async function loadExt(c, dir) {
  const r = await c.send("Extensions.loadUnpacked", { path: path.resolve(dir) });
  return r.id;
}

async function gate(dir) {
  const { proc, ws } = await launch(9301);
  const c = await connect(ws);
  const fails = [];
  try {
    let id;
    try { id = await loadExt(c, dir); } catch (e) { fails.push("wtyczka się nie wczytała: " + e.message); }
    if (id) {
      const s = await swSession(c, id);
      if (!s) fails.push("brak service workera");
      else {
        await sleep(4000);
        const want = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).declarative_net_request.rule_resources.map((r) => r.id);
        let info = null;
        for (let i = 0; i < 20; i++) {
          info = await evalIn(c, s, `(async()=>{const d=chrome.declarativeNetRequest;const dyn=await d.getDynamicRules();return {on:await d.getEnabledRulesets(),regex:dyn.filter(x=>x.id>=500000).length}})()`);
          if (info.regex > 0) break;
          await sleep(1000);
        }
        const missing = want.filter((x) => !info.on.includes(x));
        if (missing.length) fails.push("wyłączone zestawy reguł: " + missing.join(","));
        const hasRegex = fs.existsSync(path.join(dir, "rulesets", "regex", "index.json")) && JSON.parse(fs.readFileSync(path.join(dir, "rulesets", "regex", "index.json"), "utf8")).length;
        if (hasRegex && !info.regex) fails.push("reguły regex nie zostały dodane");
        console.log("zestawy:", info.on.length + "/" + want.length, "regex:", info.regex);
      }
      // strony testowe: przynajmniej jedna musi mieć zablokowane zapytania (gdy któraś jest osiągalna)
      let reachable = 0, blocked = 0;
      for (const u of ["https://www.onet.pl/", "https://www.interia.pl/", "https://www.cnn.com/"]) {
        const p = await openPage(c, u, 3000);
        console.log(u, JSON.stringify(p.st));
        if (p.st.req > 10) reachable++;
        blocked += p.st.blocked;
        await p.done();
      }
      if (reachable && !blocked) fails.push("na stronach testowych nic nie zostało zablokowane");
    }
  } finally { c.close(); proc.kill(); }
  if (fails.length) { console.log("::error::Testy wtyczki NIEUDANE: " + fails.join(" | ")); process.exit(1); }
  console.log("Testy wtyczki: OK");
}

async function runSites(port, ext, sites, tag) {
  const { proc, ws } = await launch(port);
  const c = await connect(ws);
  const out = {};
  try {
    if (ext) { await loadExt(c, ext); await sleep(5000); }
    for (const u of sites) {
      let res;
      try {
        const p = await openPage(c, u, 1500);
        let probe = {};
        try { probe = await evalIn(c, p.sessionId, AD_PROBE); } catch (e) { probe = { err: String(e.message).slice(0, 60) }; }
        res = { ...probe, blocked: p.st.blocked, req: p.st.req, kb: Math.round(p.st.bytes / 1024), loadMs: p.st.loadMs };
        await p.done();
      } catch (e) { res = { err: String(e.message).slice(0, 80) }; }
      out[u] = res;
      console.log(tag, u, JSON.stringify(res));
    }
    // YouTube: czas startu filmu i reklama
    out.youtube = [];
    for (const v of ["dQw4w9WgXcQ", "kJQP7kiw5Fk", "9bZkp7q19f0"]) {
      const p = await openPage(c, "https://www.youtube.com/watch?v=" + v, 0);
      let start = null, ad = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 20000) {
        await sleep(250);
        try {
          const [t, a] = await evalIn(c, p.sessionId, `(()=>{const v=document.querySelector('video');const p=document.getElementById('movie_player');return [v?v.currentTime:-1,p?/ad-showing/.test(p.className):false]})()`);
          if (a) ad = true;
          if (t > 0.3 && !a) { start = Date.now() - t0 + p.st.loadMs; break; }
        } catch (_) {}
      }
      out.youtube.push({ v, start, ad });
      await p.done();
    }
    console.log(tag, "youtube", JSON.stringify(out.youtube));
  } finally { c.close(); proc.kill(); }
  return out;
}

async function compare(ext, ubol, sitesFile, outFile) {
  const sites = fs.readFileSync(sitesFile, "utf8").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
  const [a, u] = await Promise.all([runSites(9311, ext, sites, "AdKick"), runSites(9312, ubol, sites, "uBOL")]);
  const rows = sites.map((s) => ({ site: s, adkick: a[s], ubol: u[s] }));
  const sum = (o, k) => sites.reduce((x, s) => x + ((o[s] && o[s][k]) || 0), 0);
  const report = {
    date: new Date().toISOString(),
    summary: {
      adkick: { ads: sum(a, "ads"), blocked: sum(a, "blocked"), kb: sum(a, "kb") },
      ubol: { ads: sum(u, "ads"), blocked: sum(u, "blocked"), kb: sum(u, "kb") },
      worse: rows.filter((r) => r.adkick && r.ubol && (r.adkick.ads || 0) > (r.ubol.ads || 0)).map((r) => r.site),
      broken: rows.filter((r) => r.adkick && r.ubol && r.ubol.text > 500 && (r.adkick.text || 0) < r.ubol.text * 0.5).map((r) => r.site),
    },
    youtube: { adkick: a.youtube, ubol: u.youtube },
    rows,
  };
  fs.writeFileSync(outFile, JSON.stringify(report, null, 1));
  console.log("PODSUMOWANIE", JSON.stringify(report.summary), "YT", JSON.stringify(report.youtube));
}

const [mode, ...args] = process.argv.slice(2);
if (mode === "gate") await gate(args[0]);
else if (mode === "compare") await compare(...args);
else { console.log("użycie: node ci-test.mjs gate <ext> | compare <ext> <ubol> <sites> <out.json>"); process.exit(2); }
process.exit(0);
