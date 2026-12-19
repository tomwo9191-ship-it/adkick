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
import http from "node:http";

const CHROME = process.env.CHROME_BIN || "google-chrome";
// ADK_BROWSER=firefox: te same testy w Firefoksie (ff-driver.mjs)
const FF = process.env.ADK_BROWSER === "firefox" ? await import("./ff-driver.mjs") : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(port) {
  if (FF) return FF.launch(port);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adk-"));
  const p = spawn(CHROME, ["--headless=new", "--remote-debugging-port=" + port, "--user-data-dir=" + dir, "--no-first-run", "--no-default-browser-check",
    "--enable-unsafe-extension-debugging", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--no-sandbox", "about:blank"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); return { proc: p, ws: v.webSocketDebuggerUrl }; } catch (_) { await sleep(200); }
  }
  throw new Error("Chrome się nie uruchomił");
}
async function connect(wsUrl) {
  if (FF) return FF.connect(wsUrl);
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
  if (FF) return c.extSession();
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
      fails.push(...(await pickTest(c, id)));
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
    if (id) for (const slow of [false, true]) {
      try { fails.push(...(await firstVisit(dir, FIRST_SITES, slow, slow ? 9342 : 9341))); } catch (e) { if (/firstVisit/.test(e.message)) fails.push(e.message); else console.log("pierwsza wizyta pominięta:", e.message); }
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
  // (0) zapisana jakość (3.11): 4K → 1080p; nic + szybkie łącze → 1080p; wolne łącze → automat; zapisana niższa → 1080p (3.14: minimum Full HD)
  try {
    const p = await openPage(c, "https://www.youtube.com/", 1500);
    const box = (o) => JSON.stringify({ data: JSON.stringify(o), expiration: Date.now() + 1e10, creation: Date.now() });
    const bad = [];
    for (const [name, q, rate, want] of [["zapisane 4K", 2160, 13e6, 1080], ["4K bez pomiaru łącza", 2160, 0, 1080], ["brak + szybkie", 0, 13e6, 1080], ["4K + wolne łącze", 2160, 1e6, 1080], ["zapisane 480p", 480, 13e6, 1080], ["brak wszystkiego", 0, 0, 1080]]) {
      const got = await evalIn(c, p.sessionId, `(()=>{const L=localStorage;for(const k of ['yt-player-quality','yt-player-bandwidth','ytx_pq','ytx_pqslow'])L.removeItem(k);
        ${q ? `L.setItem('yt-player-quality',${JSON.stringify(box({ quality: q, previousQuality: q }))});` : ""}${rate ? `L.setItem('yt-player-bandwidth',${JSON.stringify(box({ byterate: rate }))});` : ""}
        document.dispatchEvent(new CustomEvent('yt-navigate-start'));const v=L.getItem('yt-player-quality');return v?JSON.parse(JSON.parse(v).data).quality:0})()`);
      if (got !== want) bad.push(`${name}: ${got} zamiast ${want}`);
    }
    await p.done();
    console.log("YouTube jakość:", bad.length ? bad.join(", ") : "OK (6/6)");
    if (bad.length) fails.push("YouTube: zła jakość – " + bad.join(", "));
  } catch (e) { console.log("YouTube jakość: pominięte", e.message.slice(0, 100)); }
  // ten sam film dwa razy: pierwsze wejście może przeładować stronę (zapis odmowy w oknie zgody YouTube)
  for (const vid of ["dQw4w9WgXcQ", "dQw4w9WgXcQ", "jNQXAC9IVRw"]) {
    const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    const errs = [];
    const fromExt = (st) => (st?.callFrames || []).some((f) => /^(chrome|moz)-extension:/.test(f.url));
    const off = c.on((m) => {
      if (m.sessionId !== s) return;
      if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && (fromExt(m.params.entry.stackTrace) || /^(chrome|moz)-extension:/.test(m.params.entry.url || ""))) errs.push(m.params.entry.text.slice(0, 120));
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
      if (played) { // minimum Full HD naprawdę w odtwarzaczu (ten film ma 1080p)
        await sleep(4000);
        const q = await evalIn(c, s, "(()=>{const p=document.getElementById('movie_player'),v=p.querySelector('video');return {h:v.videoHeight,q:p.getPlaybackQuality(),max:(p.getAvailableQualityLevels()||[])[0],kodek:(p.getStatsForNerds?.()||{}).codecs,vp9:localStorage.ytx_vp9,av1:localStorage.ytx_av1}})()");
        console.log("YouTube obraz:", JSON.stringify(q));
        if (/^(hd1080|hd1440|hd2160|highres)$/.test(q.max) && !/^(hd1080|hd1440)$/.test(q.q)) fails.push("YouTube: film poniżej Full HD (" + q.q + ")");
        else if (/^(hd1080|hd1440|hd2160|highres)$/.test(q.max) && q.h && q.h < 1000) fails.push("YouTube: obraz na starcie poniżej Full HD (" + q.h + "p)");
      }
      console.log("YouTube", vid, "odtwarza:", played, played ? "" : await evalIn(c, s, "(()=>{const p=document.getElementById('movie_player'),v=p&&p.querySelector('video');return location.href.slice(0,90)+' | '+document.title.slice(0,50)+' | '+(v?'rs'+v.readyState+' t'+v.currentTime+' paused '+v.paused+' err '+(v.error?v.error.code:0)+' st'+(p.getPlayerState?p.getPlayerState():'?'):'brak odtwarzacza')+' | '+(document.querySelector('.ytp-error-content,#reason')?.innerText||document.body.innerText).replace(/\\s+/g,' ').slice(0,160)})()").catch((e) => e.message.slice(0, 80)));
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

// Ręczne ukrywanie elementu (picker.js): strona z lokalnego serwera, prawdziwe ruchy myszą i klawisze.
// Sprawdza: wybór → ukrycie, sąsiednie elementy zostają, działa po odświeżeniu (także przy innych losowych klasach), cofnięcie.
async function pickTest(c, extId) {
  const fails = [];
  const rnd = () => "aB" + Math.random().toString(36).slice(2, 5) + "Xy9";
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8");
    r.end(`<!doctype html><title>pick</title><style>body{margin:0}div{height:90px;margin:5px}</style><main><div class="tekst ${rnd()}" id="a">Artykuł 1</div><div class="promo-box ${rnd()}" id="${"x" + Date.now()}"><b>Kup teraz</b></div><div class="tekst" id="b">Artykuł 2</div><div class="promo-box ${rnd()}">Kup drugi</div></main>`); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const VIS = "[...document.querySelectorAll('main>div')].map(e=>e.getClientRects().length?1:0).join('')";
  try {
    const p = await openPage(c, url, 1200), s = p.sessionId;
    const key = (k, code) => Promise.all(["keyDown", "keyUp"].map((type) => c.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }, s)));
    const pick = async (x, y, keys) => {
      const sw = await swSession(c, extId);
      await evalIn(c, sw, `(async()=>{const [t]=(await chrome.tabs.query({})).filter(t=>(t.url||'').startsWith(${JSON.stringify(url)}));await chrome.scripting.executeScript({target:{tabId:t.id},files:['guard.js','picker.js']})})()`);
      await sleep(300);
      await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, s);
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, s);
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, s);
      await sleep(200);
      for (const [k, code] of keys) { await key(k, code); await sleep(250); }
    };
    const want = async (exp, what) => { const v = await evalIn(c, s, VIS); console.log("ukrywanie ręczne:", what, v); if (v !== exp) fails.push(`ukrywanie ręczne: ${what} – widoczność ${v}, oczekiwana ${exp}`); };
    await want("1111", "na początku");
    await pick(30, 110, [["ArrowUp", 38], ["Enter", 13], ["Escape", 27]]); // <b> → szerzej → cały blok
    await want("1011", "po ukryciu");
    if (await evalIn(c, s, "document.documentElement.lastElementChild.matches('div')")) fails.push("ukrywanie ręczne: warstwa wyboru nie zniknęła po Esc");
    await c.send("Page.reload", {}, s); await sleep(1500);
    await want("1011", "po odświeżeniu (nowe losowe klasy)");
    const sw = await swSession(c, extId);
    console.log("zapis:", JSON.stringify(await evalIn(c, sw, "chrome.storage.local.get('u:127.0.0.1')")));
    await evalIn(c, sw, "chrome.storage.local.remove('u:127.0.0.1')"); await sleep(500);
    await want("1111", "po przywróceniu");
    await p.done();
  } finally { srv.close(); }
  fails.push(...(await reportTest(c, extId)), ...(await pickSafety(c, extId)), ...(await wallTest(c)));
  return fails;
}

// Okienko wtyczki: „Kopiuj raport” (3.14) zbiera wersję, sprzęt i stan.
async function reportTest(c, extId) {
  const s = FF ? await c.extSession() : (await openPage(c, "chrome-extension://" + extId + "/popup.html", 1000)).sessionId;
  const t = await evalIn(c, s, "(async()=>{document.getElementById('report').click();for(let i=0;i<40&&!window.__adkReport;i++)await new Promise(r=>setTimeout(r,100));return (window.__adkReport||'')+'\\n['+document.getElementById('repHint').textContent+']'})()");
  console.log("raport z okienka:\n   " + t.split("\n").join("\n   "));
  return /AdKick: 3\.\d+/.test(t) && /Komputer: \d/.test(t) && /Stan: włączona, zestawy reguł 1\d/.test(t) ? [] : ["okienko: raport niepełny"];
}

// Ręczne ukrywanie nie może zepsuć strony (3.13): strona z typowymi nazwami wyglądu (Tailwind), oknem z blokadą
// przewijania i starymi, błędnymi regułami z poprzednich wersji.
async function pickSafety(c, extId) {
  const fails = [];
  const arts = (n) => Array.from({ length: n }, (_, i) => `<article class="flex w-full p-4"><h3 class="text-lg">Tytuł ${i}</h3><p>Treść artykułu numer ${i}, kilka zwykłych zdań, żeby było co czytać na tej stronie.</p></article>`).join("");
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8");
    const okno = q.url.startsWith("/okno");
    r.end(`<!doctype html><title>safe</title><style>body{margin:0}article{height:60px;overflow:hidden}.kupdzis{height:100px;background:#fcc}.tlo{position:fixed;inset:0;background:rgba(0,0,0,.6)}.okno{position:fixed;inset:0;display:flex}.okno>div{margin:auto;width:600px;height:400px;background:#fff}</style>
      <body${okno ? ' style="overflow:hidden"' : ""}><div class="flex w-full" id="h1x"><button onclick="window.klik=(window.klik||0)+1" style="width:300px;height:40px">menu</button></div>
      ${q.url === "/inna" ? "" : '<div class="flex w-full"><div class="kupdzis">Kup teraz</div></div>'}<div class="flex w-full"><div class="relative w-full">${arts(30)}</div></div><div class="flex w-full"><i>stopka</i></div>
      ${okno ? '<div class="tlo"></div><div class="okno"><div><b>Wyłącz coś tam</b><p>Zaakceptuj albo wyjdź z tej strony, inaczej nie poczytasz.</p></div></div>' : ""}`); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const sw = await swSession(c, extId), KEY = "u:127.0.0.1";
  const ok = (cond, what) => { console.log("bezpieczne ukrywanie:", what, cond ? "OK" : "ŹLE"); if (!cond) fails.push("ręczne ukrywanie: " + what); };
  const click = async (s, x, y) => { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 }, s); await sleep(250); };
  const key = async (s, k, code) => { for (const type of ["keyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }, s); await sleep(500); };
  const pick = async (url) => { await evalIn(c, sw, `(async()=>{const [t]=(await chrome.tabs.query({})).filter(t=>(t.url||'').startsWith(${JSON.stringify(url)}));await chrome.scripting.executeScript({target:{tabId:t.id},files:['guard.js','picker.js']})})()`); await sleep(300); };
  const ART = "[...document.querySelectorAll('article')].filter(e=>e.getClientRects().length).length", AD = "(()=>{const e=document.querySelector('.kupdzis');return e?e.getClientRects().length:-1})()";
  try {
    // stare reguły: "trzeci blok na stronie" i cała treść – strona ma zostać cała
    await evalIn(c, sw, `chrome.storage.local.set({'${KEY}':['body > div:nth-of-type(3)','body > div.flex.w-full:nth-of-type(3)',{s:'div.relative'},{s:'body > div'}]})`);
    let p = await openPage(c, base + "/stara", 2000);
    ok((await evalIn(c, p.sessionId, ART)) === 30, "stare, błędne reguły nie robią białej strony");
    await p.done(); await evalIn(c, sw, `chrome.storage.local.remove('${KEY}')`);
    // próba ukrycia głównej treści
    p = await openPage(c, base + "/a", 1200); let s = p.sessionId;
    await pick(base + "/a"); await click(s, 600, 400);
    for (let i = 0; i < 4; i++) await key(s, "ArrowUp", 38);
    await key(s, "Enter", 13);
    ok((await evalIn(c, s, ART)) === 30, "głównej treści nie da się ukryć");
    await key(s, "Escape", 27);
    // ukrycie reklamy: znika, a strona działa od razu, bez zamykania okienka
    await pick(base + "/a"); await click(s, 20, 90); await key(s, "ArrowUp", 38); await key(s, "Enter", 13);
    ok((await evalIn(c, s, AD)) === 0, "reklama ukryta");
    await click(s, 20, 20);
    ok((await evalIn(c, s, "window.klik||0")) === 1, "po ukryciu strona reaguje na kliknięcia");
    console.log("   zapis:", JSON.stringify(await evalIn(c, sw, `chrome.storage.local.get('${KEY}')`)));
    await p.done();
    p = await openPage(c, base + "/inna", 1500);
    ok((await evalIn(c, p.sessionId, ART)) === 30, "reguła nie psuje innej podstrony");
    await p.done(); await evalIn(c, sw, `chrome.storage.local.remove('${KEY}')`);
    // okno nad stroną: znika razem z przyciemnieniem i blokadą przewijania, także po odświeżeniu
    p = await openPage(c, base + "/okno", 1200); s = p.sessionId;
    const st = "JSON.stringify({okno:document.querySelector('.okno').getClientRects().length,tlo:document.querySelector('.tlo').getClientRects().length,y:(scrollTo(0,300),Math.round(scrollY)),art:" + ART + "})";
    await pick(base + "/okno"); await click(s, 800, 450); await key(s, "Enter", 13); await sleep(500);
    let r = await evalIn(c, s, st); ok(r === '{"okno":0,"tlo":0,"y":300,"art":30}', "okno ukryte, strona odblokowana " + r);
    await c.send("Page.reload", {}, s); await sleep(2500);
    r = await evalIn(c, s, st); ok(r === '{"okno":0,"tlo":0,"y":300,"art":30}', "okno ukryte po odświeżeniu " + r);
    await p.done();
  } finally { srv.close(); await evalIn(c, sw, `chrome.storage.local.remove('${KEY}')`).catch(() => {}); }
  return fails;
}

// Okno "Wyłącz adblocka i zezwól na reklamy" (wp.pl, Program TV): wywołujemy je kodem strony, także tuż po kliknięciu
// użytkownika (tak przechodziło do 3.12), oraz w postaci ogólnej, gdyby WP zmieniło swój kod.
async function wallTest(c) {
  const fails = [];
  const SEEN = "[...document.querySelectorAll('body *')].filter(e=>{const s=getComputedStyle(e);if(s.position!=='fixed'||!e.getClientRects().length||e.getBoundingClientRect().height<innerHeight*.5||!/adblock/i.test(e.textContent))return false;for(let x=e;x;x=x.parentElement)if(/inset\\(50%/.test(getComputedStyle(x).clipPath)||getComputedStyle(x).visibility==='hidden')return false;return true}).length";
  const REAL = "(async()=>{const q=self.webpackChunkwpjslib_gofer||self.webpackChunkwpjslib_sgap;if(!q)return 'brak kodu WP';let r;q.push([['adk'+Math.random()],{},x=>{r=x}]);return Promise.race([r.e(478).then(()=>{r(7035).default(false,false,false,()=>{},()=>{});return 'okno WP'}),new Promise(y=>setTimeout(()=>y('brak odpowiedzi'),4000))])})()";
  const FAKE = "(()=>{const st=document.createElement('style');st.textContent='.qz7kd3a{position:fixed;top:0;left:-200px;right:-200px;bottom:0;z-index:2147483000;background:rgba(100,100,100,.7);display:block!important}';document.head.appendChild(st);const d=document.createElement('div');document.body.appendChild(d);d.className='qz7kd3a';setTimeout(()=>{d.innerHTML='<div style=\"width:600px;margin:100px auto;background:#fff\"><h1>Wyłącz adblocka i zezwól na reklamy</h1><p>Odśwież stronę. Gotowe!</p></div>'},200);return 'okno testowe'})()";
  for (const u of ["https://www.wp.pl/", "https://tv.wp.pl/"]) {
    let p;
    try {
      p = await openPage(c, u, 4000);
      for (const code of [REAL, FAKE]) {
        for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: 3, y: 500, button: "left", clickCount: 1 }, p.sessionId);
        const how = await evalIn(c, p.sessionId, code).catch((e) => e.message.slice(0, 60));
        await sleep(1500);
        const n = await evalIn(c, p.sessionId, SEEN), y = await evalIn(c, p.sessionId, "(()=>{scrollTo(0,500);return Math.round(scrollY)})()");
        console.log("okno o adblocku", u, how, "widoczne:", n, "przewijanie:", y);
        if (n) fails.push(u + ": widoczne okno 'Wyłącz adblocka' (" + how + ")");
        if (y < 100) fails.push(u + ": strona zablokowana po oknie o adblocku");
      }
    } catch (e) { console.log("okno o adblocku pominięte", u, e.message.slice(0, 100)); }
    if (p) await p.done();
  }
  return fails;
}

// PIERWSZA WIZYTA klatka po klatce (3.10): plansza na cały ekran, baner nad nagłówkiem i tapeta WP pokazują się tylko
// raz na sesję, więc testy odwiedzające stronę ponownie ich nie widziały. Świeży profil, próbka co klatkę przez 9 s.
// slow = proces wtyczki w tle odpowiada dopiero po 6 s (tak bywa tuż po włączeniu komputera) – reklam i tak ma nie być.
const SAMPLER = `(()=>{if(top!==window)return;const L=window.__v=new Map();const T=()=>Math.round(performance.now());
 const d=(x)=>x.tagName+(x.id?'#'+x.id:'')+'.'+String(x.className.baseVal??x.className).trim().split(/\\s+/).slice(0,5).join('.');
 const vis=(x)=>{const r=x.getBoundingClientRect();if(r.width<250||r.height<60||r.bottom<=0||r.top>innerHeight)return null;if(!x.checkVisibility||!x.checkVisibility({opacityProperty:true,visibilityProperty:true}))return null;for(let y=x;y&&y!==document.body;y=y.parentElement)if(/inset\\(50%/.test(getComputedStyle(y).clipPath))return null;return r};
 const add=(k,x,r)=>{const key=k+' '+[x,x.parentElement,x.parentElement?.parentElement,x.parentElement?.parentElement?.parentElement].filter(e=>e&&e!==document.documentElement).map(d).join(' < ');const o=L.get(key);if(o){o[1]=T();o[3]=Math.max(o[3],Math.round(r.height))}else if(L.size<80)L.set(key,[T(),T(),Math.round(r.width),Math.round(r.height),Math.round(r.top+scrollY)])};
 const f=()=>{try{
  if(document.body){for(const x of document.body.children){if(/SCRIPT|STYLE/.test(x.tagName))continue;const r=vis(x);if(r&&getComputedStyle(x).position==='fixed'&&r.height>innerHeight*.3)add('NAKŁADKA',x,r)}
   for(const x of document.querySelectorAll('.wp-header-panel > div:not([class*="-"]):not([id]),body > img[class]')){const r=vis(x);if(r)add('GÓRA/TAPETA',x,r)}
   for(const m of document.querySelectorAll('div.h-0')){const p=m.parentElement;if(!p||!/^(?=[A-Za-z]{10}$)(?=.*[A-Z])(?=.*[a-z])/.test(p.classList[0]||''))continue;const r=p&&p!==document.body&&vis(p);if(r&&r.height<1200)add('SLOT-WP',p,r)}
   for(const i of document.querySelectorAll('iframe,ins')){const r=vis(i);if(r)add('RAMKA '+(i.src||'').slice(0,40),i,r)}
   const w=document.createTreeWalker(document.body,4);let n;while(n=w.nextNode())if(n.data.length<30&&/^\\s*(reklama|advertisement|sponsorowane)\\s*:?\\s*$/i.test(n.data)){let p=n.parentElement;if(!p||!p.checkVisibility()||p.closest('footer,nav'))continue;for(let i=0;i<5&&p;i++,p=p.parentElement){const r=vis(p);if(r&&r.height<900){add('ETYKIETA',p,r);break}}}}
 }catch(e){}if(T()<9000)setTimeout(()=>requestAnimationFrame(f),30)};f()})()`;
const FIRST_SITES = ["https://www.wp.pl/", "https://www.o2.pl/", "https://www.money.pl/", "https://www.pudelek.pl/"];
async function firstVisit(ext, sites, slow, port) {
  let dir = path.resolve(ext);
  if (slow) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "adk-slow-"));
    fs.cpSync(ext, dir, { recursive: true, filter: (p) => !/[\\/]_metadata([\\/]|$)/.test(p) });
    const bg = path.join(dir, "background.js"), t = fs.readFileSync(bg, "utf8"), a = 'return reply(onInit(msg, sender));';
    if (!t.includes(a)) throw new Error("firstVisit: zmieniona obsługa ytx-init w background.js – popraw test");
    fs.writeFileSync(bg, t.replace(a, "return reply(new Promise((r) => setTimeout(r, 6000)).then(() => onInit(msg, sender)));"));
  }
  const { proc, ws } = await launch(port); const c = await connect(ws);
  const fails = [];
  try {
    await acceptConsents(c, sites.slice(0, 1));
    await loadExt(c, dir); await sleep(4000);
    for (const u of sites) {
      const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
      const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
      await c.send("Page.enable", {}, s);
      await c.send("Emulation.setDeviceMetricsOverride", { width: 1536, height: 730, deviceScaleFactor: 1, mobile: false }, s);
      await c.send("Page.addScriptToEvaluateOnNewDocument", { source: SAMPLER }, s);
      await c.send("Page.navigate", { url: u }, s).catch(() => {});
      await sleep(4000);
      for (let i = 0; i < 4; i++) { await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: 300 }, s).catch(() => {}); await sleep(400); }
      const y = await evalIn(c, s, "Math.round(scrollY)").catch(() => -1), text = await evalIn(c, s, "document.body.innerText.length").catch(() => 0);
      await sleep(4500);
      const v = await evalIn(c, s, "[...(window.__v||[])]").catch(() => []);
      console.log("pierwsza wizyta", slow ? "(proces w tle śpi)" : "", u, "przewinięto:", y, "tekst:", text, "reklamy:", v.length);
      for (const [k, a] of v) { console.log(`   ${a[0]}–${a[1]} ms ${a[2]}x${a[3]}@${a[4]} ${k.slice(0, 200)}`); if (/^(NAKŁADKA|GÓRA|SLOT)/.test(k)) fails.push(`${u}: reklama widoczna przy pierwszej wizycie ${a[0]}–${a[1]} ms (${k.slice(0, 60)})`); }
      const at = await evalIn(c, s, "location.href").catch(() => u);
      if (new URL(at).pathname !== new URL(u).pathname || new URL(at).hostname !== new URL(u).hostname) fails.push(`${u}: strona sama przeszła na ${at.slice(0, 90)} (wtyczka coś kliknęła?)`);
      else if (text > 1500 && y === 0) fails.push(`${u}: strona nie przewija się przy pierwszej wizycie (ukryta plansza zostawiła blokadę)`);
      await c.send("Target.closeTarget", { targetId }).catch(() => {});
    }
    if (!slow && sites === FIRST_SITES) fails.push(...(await articleTest(c)));
  } finally { c.close(); proc.kill(); }
  return fails;
}

// Artykuły (3.11): na każdej poddomenie portali artykuł musi mieć widoczny nagłówek i treść – 3.10 pokazywała puste strony.
const ARTICLE_SITES = ["https://kobieta.wp.pl/", "https://wiadomosci.wp.pl/", "https://tech.wp.pl/", "https://film.wp.pl/", "https://sportowefakty.wp.pl/", "https://www.money.pl/", "https://www.o2.pl/", "https://www.pudelek.pl/", "https://wiadomosci.onet.pl/", "https://wydarzenia.interia.pl/", "https://wiadomosci.gazeta.pl/"];
async function articleTest(c) {
  const fails = [];
  for (const u of ARTICLE_SITES) {
    try {
      const p = await openPage(c, u, 1500);
      const a = await evalIn(c, p.sessionId, `(()=>{const H=location.hostname.split('.').slice(-2).join('.');const l=[...document.querySelectorAll('a[href]')].filter(a=>a.hostname.endsWith(H)&&a.textContent.trim().length>30&&/\\d{6,}|\\/[a-z0-9]{6,8}$|nId/.test(a.pathname)&&!/\\/(wideo|video|quiz|galeria)/.test(a.pathname));return l.length?l[0].href:''})()`);
      await p.done();
      if (!a) { console.log("artykuł", u, "brak linku – pominięte"); continue; }
      const q = await openPage(c, a, 4000);
      const r = await evalIn(c, q.sessionId, "(()=>{const h=[...document.querySelectorAll('h1')],m=(e)=>{for(let x=e;x;x=x.parentElement)if(getComputedStyle(x).display==='none')return x.tagName+'.'+String(x.className).slice(0,50);return ''};return {h1:h.length,vis:h.filter(x=>x.getClientRects().length).length,hid:h[0]?m(h[0]):'',text:document.body.innerText.length}})()");
      await q.done();
      console.log("artykuł", a.slice(0, 90), JSON.stringify(r));
      if (r.h1 && !r.vis) fails.push(`${a.slice(0, 90)}: artykuł ukryty (${r.hid})`);
    } catch (e) { console.log("artykuł pominięty", u, e.message.slice(0, 80)); }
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
// Ile reklam widać w kolejnych chwilach wczytywania (0,3 / 0,6 / 1 / 1,5 / 2 / 3 / 5 / 8 s od nawigacji).
// Liczone w stronie od samego początku (skrypt dodany przed wczytaniem): ramki reklam, sloty GPT/AdSense,
// elementy z etykietą "Reklama" i kafle reklam YouTube. Reklama widoczna wcześnie, a ukryta później = mignięcie.
const FLASH_PROBE = `(()=>{const T=[300,600,1000,1500,2000,3000,5000,8000];const out=window.__adkFlash=[];const t0=performance.timeOrigin;
  const AD=/doubleclick|googlesyndication|adservice|adnxs|smartadserver|criteo|taboola|outbrain|adform|rubiconproject|pubmatic|amazon-adsystem|teads|adocean|openx|3lift|adsrvr|\\/ads?\\//i;
  const vis=(e)=>{const r=e.getBoundingClientRect();if(r.width<60||r.height<40)return false;const cs=getComputedStyle(e);return cs.display!=='none'&&cs.visibility!=='hidden'&&+cs.opacity>0.05&&e.getClientRects().length>0};
  const count=()=>{let n=0;
    for(const f of document.querySelectorAll('iframe'))if((AD.test(f.src||'')||/^(google_ads|aswift)/.test(f.id))&&vis(f))n++;
    for(const e of document.querySelectorAll('ins.adsbygoogle,[id^="div-gpt-ad"],[data-google-query-id],ytd-ad-slot-renderer,ytd-in-feed-ad-layout-renderer,ytd-display-ad-renderer,ytd-promoted-sparkles-web-renderer,#masthead-ad,ytd-banner-promo-renderer,ytd-statement-banner-renderer,.ytd-player-legacy-desktop-watch-ads-renderer,#player-ads'))if(vis(e))n++;
    for(const l of document.querySelectorAll('span,div,p,small')){if(l.children.length||!/^\\s*(reklama|advertisement|sponsored|sponsorowane)\\s*$/i.test(l.textContent))continue;const p=l.parentElement;if(p&&vis(p)&&[...p.querySelectorAll('img,iframe')].some(vis))n++}
    return n};
  for(const t of T)setTimeout(()=>{try{out.push(count())}catch(e){out.push(-1)}},t);})()`;
// Jednorazowy profil testowy: zgody na cookies jak u typowego użytkownika (bez tego portale nie ładują reklam
// ani części treści i nie ma czego mierzyć). Wołane PRZED wczytaniem wtyczki.
async function acceptConsents(c, sites) {
  for (const u of sites) {
    const p = await openPage(c, u, 2500);
    const clicked = await evalIn(c, p.sessionId, `(()=>{const re=/^(akceptuj|akceptuję|akceptuję i przechodzę do serwisu|przejdź do serwisu|zgadzam się|accept all|zaakceptuj wszystko|akceptuj wszystko|włączam wszystko, przechodzę do serwisu|nie chcę płacić, jednak akceptuję zgody|ok, zgadzam się)$/i;
      const all=[...document.querySelectorAll('button,a,[role=button]')];for(const f of document.querySelectorAll('iframe')){try{all.push(...f.contentDocument.querySelectorAll('button,a,[role=button]'))}catch(e){}}
      const b=all.find(b=>re.test((b.textContent||'').replace(/\\s+/g,' ').trim()));if(b){b.click();return b.textContent.trim().slice(0,40)}return null})()`).catch(() => null);
    await sleep(2500);
    console.log("zgoda", u.slice(0, 40), clicked);
    await p.done();
  }
}
// Czy strona działa z wtyczką tak samo jak bez niej: tekst strony, obrazy, szare zaślepki ładowania.
const HEALTH_PROBE = `(async()=>{for(let y=0;y<6000;y+=900){scrollTo(0,y);await new Promise(r=>setTimeout(r,250))}scrollTo(0,0);await new Promise(r=>setTimeout(r,1500));
  const vis=(e)=>{const r=e.getBoundingClientRect();return r.width>40&&r.height>30&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'};
  return {text:document.body?document.body.innerText.length:0,imgs:[...document.images].filter(i=>i.complete&&i.naturalWidth>80&&vis(i)).length,
    skel:[...document.querySelectorAll('[class*=skeleton i],[class*=placeholder i],[class*=shimmer i],[class*=loading i]')].filter(vis).length}})()`;
async function healthCheck(c, u) {
  const p = await openPage(c, u, 3000);
  let r;
  for (let i = 0; i < 3; i++) { // strona może się sama przeładować (np. po zapisaniu zgody) – mierzymy po ustaleniu
    r = await evalIn(c, p.sessionId, HEALTH_PROBE).catch((e) => ({ err: e.message.slice(0, 60) }));
    if (!r.err) break;
    await sleep(4000);
  }
  r.url = await evalIn(c, p.sessionId, "location.href").catch(() => "?");
  if (r.url === u) delete r.url;
  await p.done();
  return r;
}
async function flashTest(c, u) {
  const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
  const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
  await c.send("Page.enable", {}, s);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false }, s);
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: FLASH_PROBE }, s);
  await c.send("Page.navigate", { url: u }, s).catch(() => {});
  await sleep(9000);
  const seq = await evalIn(c, s, "window.__adkFlash||[]").catch(() => []);
  await c.send("Target.closeTarget", { targetId }).catch(() => {});
  const last = seq[seq.length - 1] ?? 0;
  return { seq, flash: Math.max(0, ...seq.slice(0, -1).map((x) => x - last)) }; // ile reklam widać wcześniej niż na końcu
}
const BROKEN_SITES = ["https://www.fakt.pl/", "https://www.onet.pl/", "https://www.interia.pl/", "https://www.wp.pl/", "https://www.gazeta.pl/", "https://www.o2.pl/",
  "https://www.money.pl/", "https://www.pudelek.pl/", "https://www.businessinsider.com.pl/", "https://www.rmf24.pl/", "https://www.tvn24.pl/", "https://sport.pl/", "https://www.filmweb.pl/", "https://www.antyweb.pl/", "https://www.benchmark.pl/", "https://www.plejada.pl/", "https://www.medonet.pl/"];
const FLASH_SITES = ["https://www.onet.pl/", "https://www.interia.pl/", "https://www.wp.pl/", "https://www.o2.pl/", "https://www.gazeta.pl/", "https://www.fakt.pl/", "https://www.youtube.com/", "https://www.youtube.com/results?search_query=laptop"];
const MEM_SITES = ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.interia.pl/", "https://www.dobreprogramy.pl/ktos-chce-wylaczyc-polski-internet-ujawniamy-kulisy-atakow,7346633505184224a",
  "https://www.w3schools.com/html/html_youtube.asp", "https://www.youtube.com/", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"];
const PERF_SITES = ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.interia.pl/", "https://www.youtube.com/"];

// Bramka Firefoksa: to samo, czego wymagamy od wersji Chrome, plus rzeczy, które w Firefoksie działają inaczej.
async function ffGate(dir) {
  const fails = [];
  const { proc, ws } = await launch(9351); const c = await connect(ws);
  try {
    console.log("Firefox", c.version);
    const errs = new Set();
    c.on((m) => { if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && /moz-extension:/.test(m.params.entry.url)) errs.add(m.params.entry.text.slice(0, 140) + " @" + m.params.entry.url.split("/").pop()); });
    const id = await loadExt(c, dir), sw = await swSession(c);
    const want = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).declarative_net_request.rule_resources.map((r) => r.id);
    let i = {};
    for (let k = 0; k < 20; k++) {
      await sleep(1500);
      i = await evalIn(c, sw, "(async()=>{const d=chrome.declarativeNetRequest;return {on:await d.getEnabledRulesets(),regex:(await d.getDynamicRules()).length,ver:(await chrome.storage.local.get('regexVer')).regexVer||'',free:await d.getAvailableStaticRuleCount()}})()");
      if (i.ver) break;
    }
    console.log("zestawy:", i.on.length + "/" + want.length, "regex:", i.regex, i.ver ? "(komplet)" : "(NIEDOKOŃCZONE)", "wolne miejsca na reguły:", i.free);
    if (want.some((x) => !i.on.includes(x))) fails.push("wyłączone zestawy reguł: " + want.filter((x) => !i.on.includes(x)).join(","));
    if (!i.ver || i.regex < 150) fails.push("reguły regex: " + i.regex + (i.ver ? "" : ", dodawanie nie skończyło się"));
    fails.push(...(await pickTest(c, id)));
    // ukrywanie na stronie, która zabrania obcych stylów (CSP)
    const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); r.setHeader("content-security-policy", "default-src 'self'; style-src 'self'"); r.end("<!doctype html><title>csp</title><main><div class='x1'>A</div><div class='x2'>B</div></main>"); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    await evalIn(c, sw, "chrome.storage.local.set({'u:127.0.0.1':['main > div.x2']})");
    let p = await openPage(c, "http://127.0.0.1:" + srv.address().port + "/", 1500);
    const csp = await evalIn(c, p.sessionId, "[...document.querySelectorAll('main>div')].map(e=>e.getClientRects().length).join()");
    console.log("strona z CSP:", csp); if (csp !== "1,0") fails.push("ukrywanie nie działa na stronie z CSP (" + csp + ")");
    await p.done(); srv.close(); await evalIn(c, sw, "chrome.storage.local.remove('u:127.0.0.1')");
    // blokowanie, licznik na ikonie, pauza strony, główny wyłącznik
    const st = async (what, blockedWanted) => {
      const q = await openPage(c, "https://www.onet.pl/", 3000);
      const r = { blocked: q.st.blocked, req: q.st.req, off: await evalIn(c, q.sessionId, "document.documentElement.hasAttribute('data-adk-off')"), licznik: await evalIn(c, sw, "(async()=>{const t=(await chrome.tabs.query({})).find(x=>/onet\\.pl/.test(x.url||''));return t?chrome.action.getBadgeText({tabId:t.id}):'?'})()") };
      await q.done(); console.log("onet.pl –", what, JSON.stringify(r));
      if (r.req < 10) return;
      if (blockedWanted ? !r.blocked || r.off || !(+r.licznik > 0) : r.blocked || !r.off) fails.push("onet.pl – " + what + ": " + JSON.stringify(r));
    };
    const msg = (type, on) => evalIn(c, sw, "chrome.runtime.sendMessage({type:'" + type + "',host:'www.onet.pl',on:" + on + "})");
    await st("wtyczka działa", true);
    await msg("ytx-pause", true); await st("pauza strony", false);
    await msg("ytx-pause", false); await st("po pauzie", true);
    await msg("ytx-off", true); await st("główny wyłącznik", false);
    await msg("ytx-off", false); await st("po wyłączniku", true);
    // film YouTube osadzony na obcej stronie: zaślepka → kliknięcie → gra
    try {
      const sv = http.createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); r.end("<!doctype html><title>film</title><h1>Artykuł</h1><iframe width=640 height=360 src='https://www.youtube.com/embed/aqz-KE-bpKQ' allowfullscreen></iframe>"); });
      await new Promise((r) => sv.listen(0, "127.0.0.1", r)); sv.unref();
      p = await openPage(c, "http://127.0.0.1:" + sv.address().port + "/", 2500);
      const pos = await evalIn(c, p.sessionId, "(()=>{const f=[...document.querySelectorAll('iframe')].find(f=>/youtube/.test(f.getAttribute('src')||''));if(!f)return null;f.scrollIntoView({block:'center'});const r=f.getBoundingClientRect();return {fac:f.hasAttribute('srcdoc'),x:r.x+r.width/2,y:r.y+r.height/2}})()");
      if (pos) {
        await sleep(800);
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: pos.x, y: pos.y }, p.sessionId);
        await sleep(6000);
        const tree = (await c.bidi("browsingContext.getTree", { root: p.sessionId })).contexts[0].children.filter((x) => /youtube/.test(x.url));
        const v = tree[0] && (await evalIn(c, tree[0].context, "(()=>{const v=document.querySelector('video');return {t:v?v.currentTime:-1,muted:v&&v.muted,txt:document.body.innerText.slice(0,80)}})()"));
        console.log("film osadzony: zaślepka", pos.fac, "po kliknięciu", JSON.stringify(v || null));
        if (!pos.fac) fails.push("osadzony film YouTube bez zaślepki"); else if (!v) fails.push("osadzony film YouTube nie otwiera się po kliknięciu"); // czy gra – bez wymogu: YouTube żąda logowania od serwerów GitHuba
      }
      else fails.push("test osadzonego filmu: brak ramki");
      await p.done(); sv.close();
    } catch (e) { console.log("film osadzony: pominięte", e.message.slice(0, 120)); }
    try { fails.push(...(await ytTest(c))); } catch (e) { console.log("YouTube test pominięty:", e.message.slice(0, 160)); }
    for (const u of ["https://www.wp.pl/", "https://www.onet.pl/", "https://www.interia.pl/"]) try { // okna zgód po przewinięciu
      const q = await openPage(c, u, 2500);
      for (let k = 0; k < 24; k++) { await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: 300 }, q.sessionId); await sleep(200); }
      await sleep(1200);
      const ov = await evalIn(c, q.sessionId, OVERLAY_PROBE), y = await evalIn(c, q.sessionId, "Math.round(scrollY)");
      await q.done(); console.log("przewijanie", u, y, "okno:", ov);
      if (ov) fails.push(u + ": po przewinięciu stronę zasłania okno: " + ov);
      if (y < 1000) fails.push(u + ": strona się nie przewija (" + y + ")");
    } catch (e) { console.log("przewijanie pominięte", u, e.message.slice(0, 100)); }
    if (process.env.FF_SHOT) { const s = await c.send("Page.captureScreenshot", {}, sw); fs.writeFileSync(process.env.FF_SHOT, Buffer.from(s.data, "base64")); }
    if (errs.size) { console.log("błędy skryptów wtyczki:\n   " + [...errs].join("\n   ")); fails.push("błędy skryptów wtyczki: " + [...errs].slice(0, 3).join(" | ")); }
  } finally { c.close(); proc.kill(); }
  for (const slow of [false, true]) fails.push(...(await firstVisit(dir, FIRST_SITES, slow, slow ? 9362 : 9361)));
  return fails;
}

const [mode, ...args] = process.argv.slice(2);
if (mode === "gate") await gate(args[0]);
else if (mode === "ffgate") { // bramka Firefoksa: ADK_BROWSER=firefox node ci-test.mjs ffgate <ext>
  const f = await ffGate(args[0]);
  if (f.length) { console.log("::error::Testy Firefoksa NIEUDANE: " + f.join(" | ")); process.exit(1); }
  console.log("Testy Firefoksa: OK");
  process.exit(0);
}
else if (mode === "ffdiag") { // Firefox: co działa, jakie błędy zgłasza – ADK_BROWSER=firefox node ci-test.mjs ffdiag <ext>
  const { proc, ws, log } = await launch(9350); const c = await connect(ws);
  const step = async (n, f) => { try { console.log("##", n, JSON.stringify(await f())); } catch (e) { console.log("##", n, "BŁĄD", e.message.slice(0, 300)); } };
  try {
    console.log("Firefox", c.version);
    const ext = []; c.on((m) => { if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && /moz-extension/.test(JSON.stringify(m.params.entry))) ext.push(m.params.entry.text.slice(0, 160) + " @ " + m.params.entry.url.slice(-60)); });
    const errs = {}; c.on((m) => { if (m.method === "Network.loadingFailed") (errs[m.params.errorText] ||= []).push(m.params.url?.slice(0, 70)); });
    await step("zgody", () => acceptConsents(c, ["https://www.wp.pl/"]));
    await step("instalacja", () => loadExt(c, args[0])); await sleep(6000);
    await step("strona wtyczki", () => swSession(c));
    const sw = await swSession(c).catch(() => null);
    if (sw) {
      await step("uprawnienia", () => evalIn(c, sw, "chrome.permissions.getAll()"));
      await step("dnr", () => evalIn(c, sw, "(async()=>{const d=chrome.declarativeNetRequest;const y=await d.getDynamicRules();return {on:await d.getEnabledRulesets(),free:await d.getAvailableStaticRuleCount(),dyn:y.length,matched:!!d.getMatchedRules,regexVer:await chrome.storage.local.get('regexVer')}})()"));
      await step("webRequest", () => evalIn(c, sw, "(()=>{window.__e={};if(!chrome.webRequest)return 'brak';chrome.webRequest.onErrorOccurred.addListener(d=>{const k=d.error+' '+d.type;__e[k]=(__e[k]||0)+1},{urls:['<all_urls>']});return 'ok'})()"));
      await step("popup", () => evalIn(c, sw, "document.body.innerText.slice(0,600)"));
    }
    for (const u of (args[1] || "https://www.wp.pl/,https://www.onet.pl/,https://github.com/,https://www.youtube.com/watch?v=dQw4w9WgXcQ").split(",")) await step(u, async () => {
      const p = await openPage(c, u, 5000);
      const r = await evalIn(c, p.sessionId, "({t:document.body.innerText.length,g:!!window[Symbol.for('ytx.inject')],css:document.querySelectorAll('style').length,v:(()=>{const v=document.querySelector('video');return v?[v.currentTime,v.readyState,v.videoHeight]:null})(),h:localStorage.ytx_health||''})");
      const badge = sw ? await evalIn(c, sw, "(async()=>{const t=(await chrome.tabs.query({})).filter(x=>/^http/.test(x.url||''));return Promise.all(t.map(async x=>[x.url.slice(0,40),await chrome.action.getBadgeText({tabId:x.id})]))})()").catch((e) => e.message) : null;
      await p.done(); return { ...p.st, ...r, badge };
    });
    if (sw) await step("webRequest błędy", () => evalIn(c, sw, "window.__e"));
    for (const [k, v] of Object.entries(errs)) console.log("sieć", k, v.length, v.slice(0, 4).join(" | "));
    console.log("błędy z wtyczki:", ext.length, [...new Set(ext)].slice(0, 25).join("\n   "));
    console.log("--- konsola Firefoksa"); console.log(fs.readFileSync(log, "utf8").split("\n").filter((l) => /czysty|moz-extension|declarativeNet|Extension|rule/i.test(l)).map((l) => l.slice(0, 260)).slice(0, 60).join("\n"));
  } finally { c.close(); proc.kill(); }
}
else if (mode === "first") { // pierwsza wizyta klatka po klatce: node ci-test.mjs first <ext> [url,…]
  const sites = args[1] ? args[1].split(",") : FIRST_SITES, f = [];
  for (const slow of [false, true]) f.push(...(await firstVisit(args[0], sites, slow, slow ? 9342 : 9341)));
  console.log(f.length ? "NIEUDANE: " + f.join(" | ") : "Pierwsza wizyta: OK");
  if (f.length) process.exit(1);
}
else if (mode === "pick") { // ręczne ukrywanie elementu: node ci-test.mjs pick <ext>
  const { proc, ws } = await launch(9339); const c = await connect(ws);
  try { const id = await loadExt(c, args[0]); await sleep(4000); const f = await pickTest(c, id); console.log(f.length ? "NIEUDANE: " + f.join(" | ") : "Ukrywanie ręczne: OK"); if (f.length) process.exitCode = 1; } finally { c.close(); proc.kill(); }
}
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
else if (mode === "bisect") { // który zestaw reguł psuje stronę: node ci-test.mjs bisect <ext> <url>
  const u = args[1];
  const { proc, ws } = await launch(9337); const c = await connect(ws);
  try {
    await acceptConsents(c, [u]);
    console.log("bez wtyczki", JSON.stringify(await healthCheck(c, u)));
    const id = await loadExt(c, args[0]); await sleep(5000);
    const sw = await swSession(c, id);
    const all = await evalIn(c, sw, "chrome.declarativeNetRequest.getEnabledRulesets()");
    console.log("wtyczka", JSON.stringify(await healthCheck(c, u)));
    await evalIn(c, sw, `chrome.declarativeNetRequest.updateEnabledRulesets({disableRulesetIds:${JSON.stringify(all)}})`);
    const dyn = await evalIn(c, sw, "chrome.declarativeNetRequest.getDynamicRules().then(r=>r.map(x=>x.id))");
    await evalIn(c, sw, `chrome.declarativeNetRequest.updateDynamicRules({removeRuleIds:${JSON.stringify(dyn)}})`);
    console.log("bez reguł sieci (kosmetyka+scriptlety)", JSON.stringify(await healthCheck(c, u)));
    for (const r of all) {
      await evalIn(c, sw, `chrome.declarativeNetRequest.updateEnabledRulesets({enableRulesetIds:["${r}"]})`);
      console.log("tylko", r, JSON.stringify(await healthCheck(c, u)));
      await evalIn(c, sw, `chrome.declarativeNetRequest.updateEnabledRulesets({disableRulesetIds:["${r}"]})`);
    }
  } finally { c.close(); proc.kill(); }
}
else if (mode === "broken") { // strony zepsute przez wtyczkę: node ci-test.mjs broken <ext> [url,…]
  const sites = args[1] ? args[1].split(",") : BROKEN_SITES;
  const { proc, ws } = await launch(9336); const c = await connect(ws);
  const fails = [];
  try {
    await acceptConsents(c, sites);
    const base = {};
    for (const u of sites) base[u] = await healthCheck(c, u);
    await loadExt(c, args[0]); await sleep(5000);
    for (const u of sites) {
      const r = await healthCheck(c, u), b = base[u];
      // zepsuta: wyraźnie mniej tekstu niż bez wtyczki i do tego więcej szarych zaślepek / mniej obrazów (fakt.pl 12.2026:
      // tekst 72%, obrazy 66%, zaślepki +50%) albo strona prawie pusta
      const bad = !r.err && b.text > 1500 && (r.text < b.text * 0.5 || (r.text < b.text * 0.85 && (r.skel > b.skel * 1.25 + 5 || r.imgs < b.imgs * 0.75)));
      console.log(bad ? "ZEPSUTA" : "ok     ", u.slice(0, 55), "bez:", JSON.stringify(b), "z wtyczką:", JSON.stringify(r));
      if (bad) fails.push(u);
    }
  } finally { c.close(); proc.kill(); }
  if (args[2]) fs.writeFileSync(args[2], JSON.stringify(fails));
  if (fails.length) { console.log("Strony zepsute przez wtyczkę: " + fails.join(" ")); if (!args[2]) process.exit(1); }
}
else if (mode === "timing") { // kiedy ukrywanie zaczyna działać: node ci-test.mjs timing <ext> [url,…]
  const sites = args[1] ? args[1].split(",") : FLASH_SITES.filter((u) => !u.includes("youtube"));
  const { proc, ws } = await launch(9338); const c = await connect(ws);
  try {
    await acceptConsents(c, sites);
    const id = await loadExt(c, args[0]); await sleep(5000);
    for (const pass of ["1. wizyta, uśpiony SW", "2. wizyta, uśpiony SW", "3. wizyta, aktywny SW"]) for (const u of sites) {
      if (!pass.includes("aktywny")) {
        const { targetInfos } = await c.send("Target.getTargets");
        for (const t of targetInfos) if (t.type === "service_worker" && t.url.includes(id)) await c.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
        await sleep(400);
      }
      const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
      const { sessionId: s } = await c.send("Target.attachToTarget", { targetId, flatten: true });
      const ctx = [];
      const off = c.on((m) => { if (m.sessionId === s && m.method === "Runtime.executionContextCreated" && m.params.context.auxData?.type === "isolated" && m.params.context.origin?.includes(id)) ctx.push(m.params.context.id); });
      await c.send("Runtime.enable", {}, s); await c.send("Page.enable", {}, s);
      await c.send("Page.navigate", { url: u }, s).catch(() => {});
      await sleep(7000);
      const main = await evalIn(c, s, "(()=>{const n=performance.getEntriesByType('navigation')[0];const f=performance.getEntriesByName('first-contentful-paint')[0];return {fcp:f?Math.round(f.startTime):null,dcl:n?Math.round(n.domContentLoadedEventStart):null}})()").catch(() => ({}));
      let iso = {};
      for (const cid of ctx) {
        const r = await c.send("Runtime.evaluate", { expression: "({init:self.__ytxInitAt,cache:self.__ytxCacheMs,gen:self.__ytxGenAt})", returnByValue: true, contextId: cid }, s).catch(() => null);
        if (r && r.result && r.result.value && r.result.value.init !== undefined) { iso = r.result.value; break; }
      }
      off();
      console.log(pass, u.slice(0, 30).padEnd(30), "pierwszy obraz", main.fcp, "| DCL", main.dcl, "| CSS z pamięci", iso.cache ?? "-", "| CSS domeny", iso.init ?? "-", "| CSS ogólny", iso.gen ?? "-");
      await c.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  } finally { c.close(); proc.kill(); }
}
else if (mode === "flash") { // miganie reklam na starcie: node ci-test.mjs flash <ext> [url,…]
  const sites = args[1] ? args[1].split(",") : FLASH_SITES;
  const { proc, ws } = await launch(9335); const c = await connect(ws);
  try {
    await acceptConsents(c, sites);
    const id = args[0] === "-" ? "" : await loadExt(c, args[0]); if (id) await sleep(5000);
    for (const cold of id ? [true, false] : [false]) for (const u of sites) {
      if (cold) { // uśpiony service worker (jak po 30 s bezczynności przeglądarki)
        const { targetInfos } = await c.send("Target.getTargets");
        for (const t of targetInfos) if (t.type === "service_worker" && t.url.includes(id)) await c.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
        await sleep(500);
      }
      const r = await flashTest(c, u);
      console.log(cold ? "zimny" : "ciepły", u.slice(0, 50), JSON.stringify(r));
    }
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
        if (process.env.MEM_TEXT) console.log("tekst:", await evalIn(c, s, "document.body.innerText.length"), "szare zaślepki:", await evalIn(c, s, "document.querySelectorAll('[class*=skeleton],[class*=placeholder]').length"));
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
