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
      // YouTube: błędy przypisane wtyczce + przewijanie filmu (po przewinięciu film ma grać dalej)
      try { fails.push(...(await ytTest(c))); } catch (e) { console.log("YouTube test pominięty:", e.message); }
      // płynność przewijania stron: wtyczka nie może sama blokować strony
      for (const u of ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.dobreprogramy.pl/ktos-chce-wylaczyc-polski-internet-ujawniamy-kulisy-atakow,7346633505184224a", "https://www.interia.pl/"]) {
        try {
          const r = await scrollTest(c, u);
          console.log("płynność", u, JSON.stringify(r));
          // po przewinięciu nic nie może zasłaniać strony (okna zgód WP pojawiały się dopiero po przewinięciu – wersja 3.7.1)
          if (r.overlay) fails.push(`${u}: po przewinięciu stronę zasłania okno: "${r.overlay}"`);
          if (r.extMax > 250) fails.push(`${u}: skrypt wtyczki blokował stronę ${r.extMax} ms`);
          if (r.extProfMs > 1500) fails.push(`${u}: skrypty wtyczki zajęły ${r.extProfMs} ms CPU w 12 s przewijania (${r.extTop.slice(0, 2).join(", ")})`);
        } catch (e) { console.log("płynność pominięta", u, e.message); }
      }
    }
    // znane, raz naprawione problemy nie mogą wrócić
    const { runGuards } = await import("./guards.mjs");
    fails.push(...runGuards(dir));
  } finally { c.close(); proc.kill(); }
  if (fails.length) { console.log("::error::Testy wtyczki NIEUDANE: " + fails.join(" | ")); process.exit(1); }
  console.log("Testy wtyczki: OK");
}

// YouTube w bramce: (1) żaden błąd w konsoli nie może pochodzić z plików wtyczki (wersja 3.7: "Blocked script
// execution" przypisany wtyczce przez owinięty appendChild), (2) film przewinięty w 3 miejsca ma grać dalej,
// a nie stać na pauzie. Gdy w danym środowisku YouTube w ogóle nie odtwarza filmów – część (2) jest pomijana.
async function ytTest(c) {
  const fails = [];
  await c.send("Network.setCookie", { name: "SOCS", value: "CAI", domain: ".youtube.com", path: "/", secure: true }).catch(() => {});
  // ten sam film dwa razy: pierwsze wejście może przeładować stronę (zapis odmowy w oknie zgody YouTube)
  for (const vid of ["dQw4w9WgXcQ", "dQw4w9WgXcQ", "jNQXAC9IVRw"]) {
    const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    const errs = [];
    const fromExt = (st) => (st?.callFrames || []).some((f) => /^chrome-extension:/.test(f.url));
    const off = c.on((m) => {
      if (m.sessionId !== s) return;
      if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && (fromExt(m.params.entry.stackTrace) || /^chrome-extension:/.test(m.params.entry.url || ""))) errs.push(m.params.entry.text.slice(0, 120));
      if (m.method === "Runtime.exceptionThrown" && (fromExt(m.params.exceptionDetails.stackTrace) || /^chrome-extension:/.test(m.params.exceptionDetails.url || ""))) errs.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 120));
    });
    try {
      await c.send("Log.enable", {}, s); await c.send("Runtime.enable", {}, s); await c.send("Page.enable", {}, s);
      await c.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false }, s);
      await c.send("Page.navigate", { url: "https://www.youtube.com/watch?v=" + vid }, s).catch(() => {});
      let played = false;
      for (let i = 0; i < 80 && !played; i++) {
        await sleep(250);
        played = await evalIn(c, s, `(()=>{const v=document.querySelector('#movie_player video');return !!(v&&v.currentTime>0.5&&!/ad-showing/.test(document.getElementById('movie_player').className))})()`).catch(() => false);
      }
      console.log("YouTube", vid, "odtwarza:", played);
      if (played) {
        const res = await evalIn(c, s, `(async()=>{const w=(ms)=>new Promise(r=>setTimeout(r,ms));const p=document.getElementById('movie_player'),v=p.querySelector('video');const d=p.getDuration();const out=[];
          const L=window.__adkSeekLog=[];const T0=performance.now();const op=HTMLMediaElement.prototype.pause;HTMLMediaElement.prototype.pause=function(){L.push(Math.round(performance.now()-T0)+' pause() '+(new Error().stack||'').split('\\n').slice(2,16).map(x=>x.trim().replace(/https:[^ ]*\\/(\\w+\\.js)/,'$1')).join(' < '));return op.apply(this,arguments)};
          const yp=document.querySelector('ytd-player');if(yp&&yp.pause){const o=yp.pause;yp.pause=function(){L.push('YTD.pause() '+(new Error().stack||'').split('\\n').slice(2,10).map(x=>x.trim().replace(/https:[^ ]*\\/(m=[\\w,]+|\\w+\\.js)/,'$1')).join(' < '));return o.apply(this,arguments)}}
          for(const ev of ['pause','play','seeking','seeked','playing','waiting'])v.addEventListener(ev,()=>L.push(Math.round(performance.now()-T0)+' '+ev+' rs'+v.readyState+' st'+p.getPlayerState()+' hid'+document.hidden));
          for(const f of [0.25,0.6,0.4]){p.seekTo(Math.floor(d*f),true);const t0=performance.now();let ok=false;
            for(let i=0;i<75;i++){await w(200);if(!v.paused&&v.readyState>=3&&p.getPlayerState()===1){ok=true;break}}
            out.push({f,ok,ms:Math.round(performance.now()-t0),st:p.getPlayerState(),paused:v.paused});await w(1200)}
          return {out,log:[...new Set(L.map(x=>x.replace(/^\\d+ /,'')))].slice(0,12),marks:performance.getEntriesByType('mark').filter(m=>/heal|reload|variant/.test(m.name)).map(m=>m.name)}})()`);
        if (process.env.YT_DEBUG) console.log(JSON.stringify(res, null, 1));
        res.marks.length && console.log("YouTube samonaprawa:", res.marks.join(", "));
        console.log("YouTube przewijanie", JSON.stringify(res.out));
        const stuck = res.out.filter((r) => !r.ok && r.paused && r.st === 2);
        if (stuck.length) fails.push(`YouTube: film zatrzymany po przewinięciu (${stuck.length}/3)`);
      }
      await sleep(1000);
      if (errs.length) fails.push("YouTube: błędy w konsoli pochodzące z wtyczki: " + [...new Set(errs)].slice(0, 3).join(" | "));
      if (played) break;
    } catch (e) {
      if (!/navigated|closed|Execution context/.test(e.message)) throw e;
      console.log("YouTube: strona przeładowana w trakcie testu – ponawiam");
    } finally { off(); await c.send("Target.closeTarget", { targetId }).catch(() => {}); }
  }
  return fails;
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

// Płynność przewijania: ta sama strona z wtyczką i bez, procesor spowolniony 4x (jak słabszy laptop),
// ~12 s przewijania kółkiem. Mierzy długie klatki (Long Animation Frames) i czas skryptów/stylów wtyczki.
const LOAF_START = `(()=>{window.__adkLoaf=[];new PerformanceObserver(l=>{for(const e of l.getEntries())window.__adkLoaf.push(e)}).observe({type:'long-animation-frame'});return 1})()`;
const LOAF_READ = `(()=>{const E=window.__adkLoaf||[];const ext=(s)=>/^chrome-extension:/.test(s.sourceURL||'');
  let extMs=0,extMax=0;const by={};
  for(const e of E)for(const s of e.scripts){if(!ext(s))continue;extMs+=s.duration;extMax=Math.max(extMax,s.duration);const k=(s.sourceURL||'').replace(/^chrome-extension:\\/\\/\\w+\\//,'')+' '+s.invokerType;by[k]=(by[k]||0)+s.duration}
  for(const k in by)by[k]=Math.round(by[k]);
  return {frames200:E.filter(e=>e.duration>200).length,frames500:E.filter(e=>e.duration>500).length,maxFrame:Math.round(Math.max(0,...E.map(e=>e.duration))),
    block:Math.round(E.reduce((a,e)=>a+e.blockingDuration,0)),extMs:Math.round(extMs),extMax:Math.round(extMax),by,styles:document.querySelectorAll('style').length}})()`;
// Okno zasłaniające stronę (zgody na cookies/RODO, "wyłącz AdBlocka", newsletter…): widoczny element
// position:fixed na dużą część ekranu z tekstem o zgodach/prywatności/blokowaniu. Zwraca początek tekstu albo null.
const OVERLAY_PROBE = `(()=>{const W=innerWidth,H=innerHeight;const RE=/prywatno|cookie|ciasteczk|zgod[ayęe]|RODO|privacy|consent|adblock|blokowanie reklam|wyłącz.{0,20}(blok|adblock)/i;
  for(const e of document.querySelectorAll('body *')){const cs=getComputedStyle(e);if(cs.position!=='fixed'||cs.display==='none'||cs.visibility==='hidden'||+cs.opacity<0.1)continue;
    const r=e.getBoundingClientRect();if(r.width<W*0.4||r.height<H*0.25||r.bottom<=0||r.top>=H)continue;
    const t=(e.innerText||'').replace(/\s+/g,' ').trim();if(t.length>40&&RE.test(t))return t.slice(0,90)}
  return null})()`;
async function scrollTest(c, u) {
  const p = await openPage(c, u, 2500);
  const s = p.sessionId;
  await c.send("Performance.enable", {}, s);
  await c.send("Emulation.setCPUThrottlingRate", { rate: 4 }, s);
  await evalIn(c, s, LOAF_START);
  await c.send("Profiler.enable", {}, s);
  await c.send("Profiler.setSamplingInterval", { interval: 1000 }, s);
  await c.send("Profiler.start", {}, s);
  const m0 = Object.fromEntries((await c.send("Performance.getMetrics", {}, s)).metrics.map((m) => [m.name, m.value]));
  for (let i = 0; i < 48; i++) {
    await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: 300 }, s).catch(() => {});
    // kursor stoi nad stroną jak u człowieka (najechanie na linki: prefetch/prerender po najechaniu)
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 790 + (i % 3) * 10, y: 450 }, s).catch(() => {});
    await sleep(250);
  }
  await sleep(1500);
  const m1 = Object.fromEntries((await c.send("Performance.getMetrics", {}, s)).metrics.map((m) => [m.name, m.value]));
  const { profile } = await c.send("Profiler.stop", {}, s);
  const r = await evalIn(c, s, LOAF_READ);
  r.scrollY = await evalIn(c, s, "Math.round(scrollY)");
  r.overlay = await evalIn(c, s, OVERLAY_PROBE).catch(() => null);
  // czas CPU (self time) funkcji z plików wtyczki, wg pliku i funkcji
  const dt = new Map();
  profile.samples.forEach((id, i) => dt.set(id, (dt.get(id) || 0) + (profile.timeDeltas[i] || 0)));
  const prof = {};
  let extProf = 0;
  for (const n of profile.nodes) {
    const u = n.callFrame.url || "";
    if (!u.startsWith("chrome-extension://")) continue;
    const ms = (dt.get(n.id) || 0) / 1000;
    if (!ms) continue;
    extProf += ms;
    const k = u.replace(/^chrome-extension:\/\/\w+\//, "") + ":" + (n.callFrame.functionName || "(anon)") + ":" + n.callFrame.lineNumber;
    prof[k] = (prof[k] || 0) + ms;
  }
  r.extProfMs = Math.round(extProf);
  r.extTop = Object.entries(prof).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => k + " " + Math.round(v));
  const d = (k) => Math.round(((m1[k] || 0) - (m0[k] || 0)) * 1000);
  Object.assign(r, { taskMs: d("TaskDuration"), styleMs: d("RecalcStyleDuration"), layoutMs: d("LayoutDuration"), scriptMs: d("ScriptDuration") });
  await c.send("Emulation.setCPUThrottlingRate", { rate: 1 }, s).catch(() => {});
  await p.done();
  return r;
}
async function perf(ext, sitesArg, outFile) {
  const sites = sitesArg ? (fs.existsSync(sitesArg) ? fs.readFileSync(sitesArg, "utf8").split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith("#")) : sitesArg.split(",")) : PERF_SITES;
  const run = async (port, withExt) => {
    const { proc, ws } = await launch(port);
    const c = await connect(ws);
    const out = {};
    try {
      if (withExt) { await loadExt(c, ext); await sleep(5000); }
      for (const u of sites) {
        try { out[u] = await scrollTest(c, u); } catch (e) { out[u] = { err: String(e.message).slice(0, 80) }; }
        console.log(withExt ? "AdKick" : "bez   ", u, JSON.stringify(out[u]));
      }
    } finally { c.close(); proc.kill(); }
    return out;
  };
  const a = await run(9321, true), b = await run(9322, false);
  const fails = [];
  for (const u of sites) {
    const x = a[u], y = b[u];
    if (!x || !y || x.err || y.err) continue;
    // wtyczka nie może sama robić zacięć: pojedynczy skrypt wtyczki > 250 ms (przy 4x wolniejszym CPU)
    // albo łącznie > 1,5 s skryptów wtyczki w czasie 12 s przewijania
    if (x.extMax > 250) fails.push(`${u}: skrypt wtyczki blokował stronę ${x.extMax} ms (${Object.entries(x.by).sort((p, q) => q[1] - p[1])[0]?.[0]})`);
    if (Math.max(x.extMs, x.extProfMs || 0) > 1500) fails.push(`${u}: skrypty wtyczki łącznie ${x.extMs} ms podczas przewijania`);
    // przeliczanie stylów nie może być wielokrotnie dłuższe niż bez wtyczki (np. ciężkie selektory :has)
    if (x.styleMs > Math.max(1500, y.styleMs * 2.5)) fails.push(`${u}: przeliczanie stylów ${x.styleMs} ms (bez wtyczki ${y.styleMs} ms)`);
  }
  if (outFile) fs.writeFileSync(outFile, JSON.stringify({ date: new Date().toISOString(), adkick: a, bez: b, fails }, null, 1));
  if (fails.length) { console.log("::error::Płynność NIEUDANA: " + fails.join(" | ")); return false; }
  console.log("Płynność: OK");
  return true;
}
const MEM_SITES = ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.interia.pl/", "https://www.dobreprogramy.pl/ktos-chce-wylaczyc-polski-internet-ujawniamy-kulisy-atakow,7346633505184224a",
  "https://www.w3schools.com/html/html_youtube.asp", "https://www.youtube.com/", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"];
const PERF_SITES = ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.interia.pl/", "https://www.youtube.com/"];

const [mode, ...args] = process.argv.slice(2);
if (mode === "gate") await gate(args[0]);
else if (mode === "yt") { // szybki test samego YouTube: node ci-test.mjs yt <ext>
  const { proc, ws } = await launch(9331); const c = await connect(ws);
  try { if (args[0]) { await loadExt(c, args[0]); await sleep(4000); } const f = await ytTest(c); console.log(f.length ? "NIEUDANE: " + f.join(" | ") : "YouTube: OK"); } finally { c.close(); proc.kill(); }
}
else if (mode === "ov") { // podgląd okien zasłaniających stronę: node ci-test.mjs ov <ext> <url>
  const { proc, ws } = await launch(9332); const c = await connect(ws);
  try {
    if (args[0] && args[0] !== "-") { await loadExt(c, args[0]); await sleep(4000); }
    const p = await openPage(c, args[1], 1500);
    for (let i = 0; i < 10; i++) {
      await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: 600 }, p.sessionId).catch(() => {});
      await sleep(1500);
      const o = await evalIn(c, p.sessionId, OVERLAY_PROBE + "").catch((e) => "err " + e.message);
      const b = await evalIn(c, p.sessionId, `[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&/zgod|akcept|odrzu|ustawienia|zapisz|płac|przejdź/i.test(b.textContent)).map(b=>b.textContent.trim().slice(0,40)).join(' | ')`).catch(() => "");
      console.log(i, Math.round(await evalIn(c, p.sessionId, "scrollY")), JSON.stringify(o), "|| przyciski:", b);
      if (o && process.env.OV_PATH) console.log(await evalIn(c, p.sessionId, `(()=>{const W=innerWidth,H=innerHeight;for(const e of document.querySelectorAll('body *')){const cs=getComputedStyle(e);if(cs.position!=='fixed'||cs.display==='none'||cs.visibility==='hidden')continue;const r=e.getBoundingClientRect();if(r.width<W*0.4||r.height<H*0.25)continue;let ch=[],x=e;for(let k=0;k<6&&x;k++){ch.push(x.tagName+(x.id?'#'+x.id:'')+'.'+String(x.className).slice(0,40));x=x.parentElement}return ch.join(' < ')+' | iframes:'+[...e.querySelectorAll('iframe')].map(f=>f.src.slice(0,60)).join(',')}})()`));
    }
    console.log("health", await evalIn(c, p.sessionId, "localStorage.ytx_health||''").catch(() => ""));
  } finally { c.close(); proc.kill(); }
}
else if (mode === "sleep") { // usypianie kart: node ci-test.mjs sleep <ext>
  const { proc, ws } = await launch(9334); const c = await connect(ws);
  try {
    const id = await loadExt(c, args[0]); await sleep(3000);
    const sw = await swSession(c, id);
    await evalIn(c, sw, "chrome.storage.local.set({sleepMin: 1})");
    const a = await openPage(c, "https://example.com/", 500);
    const b = await openPage(c, "https://www.wikipedia.org/", 500);
    // karta z wpisanym tekstem – ma NIE zasnąć
    const d = await openPage(c, "https://www.google.com/search?q=test", 1500);
    await evalIn(c, d.sessionId, "(()=>{const t=document.querySelector('textarea,input[type=text],input:not([type])');if(!t)return 'brak pola';t.focus();return 'ok'})()");
    await c.send("Input.insertText", { text: "abc" }, d.sessionId).catch(() => {});
    await sleep(1000);
    await openPage(c, "https://example.org/", 500); // ostatnia otwarta = aktywna
    console.log("czekam 70 s…"); await sleep(70000);
    console.log(JSON.stringify(await evalIn(c, sw, "(async()=>{await sleepTabs();const t=await chrome.tabs.query({});return t.map(x=>({u:(x.url||'?').slice(0,40),la:Math.round((Date.now()-x.lastAccessed)/1000),active:x.active,discarded:x.discarded}))})()")));
    console.log(JSON.stringify(await evalIn(c, sw, "chrome.storage.local.get('slept')")));
  } finally { c.close(); proc.kill(); }
}
else if (mode === "mem") { // pamięć i dane stron: node ci-test.mjs mem <ext|-> [url,url…] [out.json]
  const sites = args[1] ? args[1].split(",") : MEM_SITES;
  const { proc, ws } = await launch(9333); const c = await connect(ws);
  const out = {};
  try {
    if (args[0] && args[0] !== "-") { await loadExt(c, args[0]); await sleep(5000); }
    await c.send("Network.setCookie", { name: "SOCS", value: "CAI", domain: ".youtube.com", path: "/", secure: true }).catch(() => {});
    for (const u of sites) {
      try {
        const p = await openPage(c, u, 4000);
        const s = p.sessionId;
        await c.send("Performance.enable", {}, s);
        for (let i = 0; i < 12; i++) { await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: 500 }, s).catch(() => {}); await sleep(400); }
        await sleep(4000);
        await c.send("HeapProfiler.collectGarbage", {}, s).catch(() => {});
        const m = Object.fromEntries((await c.send("Performance.getMetrics", {}, s)).metrics.map((x) => [x.name, x.value]));
        const fr = await evalIn(c, s, "document.querySelectorAll('iframe').length").catch(() => -1);
        if (process.env.MEM_FRAMES) {
          const { frameTree } = await c.send("Page.getFrameTree", {}, s);
          const walk = (t, d = 0) => { const r = [" ".repeat(d) + (t.frame.url || "").slice(0, 110)]; for (const ch of t.childFrames || []) r.push(...walk(ch, d + 1)); return r; };
          console.log(walk(frameTree).join("\n"));
          const reqs = {};
          console.log("iframes DOM:", await evalIn(c, s, "[...document.querySelectorAll('iframe')].map(f=>(f.id||'')+' '+(f.src||'(bez src)').slice(0,80)+' '+f.offsetWidth+'x'+f.offsetHeight).join('\\n')"));
        }
        out[u] = { heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: m.Nodes, docs: m.Documents, frames: m.Frames, iframes: fr, req: p.st.req, blocked: p.st.blocked, MB: +(p.st.bytes / 1048576).toFixed(1) };
        console.log(u.slice(0, 60), JSON.stringify(out[u]));
        await p.done();
      } catch (e) { console.log(u, "błąd", e.message); }
    }
    if (args[2]) fs.writeFileSync(args[2], JSON.stringify(out, null, 1));
  } finally { c.close(); proc.kill(); }
}
else if (mode === "perf") { if (!(await perf(...args))) process.exit(1); }
else if (mode === "compare") await compare(...args);
else { console.log("użycie: node ci-test.mjs gate <ext> | compare <ext> <ubol> <sites> <out.json>"); process.exit(2); }
process.exit(0);
