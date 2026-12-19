// Firefox w testach ci-test.mjs (ADK_BROWSER=firefox): tłumaczy używane tam polecenia CDP na WebDriver BiDi,
// dzięki czemu Firefox przechodzi te same testy co Chrome.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FIREFOX = process.env.FIREFOX_BIN || "firefox";
const ADDON = "czysty-odtwarzacz@github";
const UUID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"; // stały adres stron wtyczki w profilu testowym
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adk-ff-"));
  const pref = {
    "extensions.webextensions.uuids": JSON.stringify({ [ADDON]: UUID }),
    "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0, "media.volume_scale": "0.0",
    "browser.shell.checkDefaultBrowser": false, "datareporting.policy.dataSubmissionEnabled": false, "app.update.enabled": false,
    "browser.aboutwelcome.enabled": false, "toolkit.telemetry.reportingpolicy.firstRun": false,
    "intl.accept_languages": "pl,en", "browser.dom.window.dump.enabled": true, "devtools.console.stdout.chrome": true,
    ...(process.env.FF_PREFS ? JSON.parse(process.env.FF_PREFS) : {}),
  };
  fs.writeFileSync(path.join(dir, "user.js"), Object.entries(pref).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n"));
  const log = fs.openSync(path.join(dir, "stdout.txt"), "w");
  const p = spawn(FIREFOX, ["-headless", "-no-remote", "-profile", dir, "--remote-debugging-port", String(port), "--remote-allow-system-access", "about:blank"],
    { stdio: ["ignore", log, log], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1", MOZ_HEADLESS_WIDTH: "1600", MOZ_HEADLESS_HEIGHT: "1000" } });
  for (let i = 0; i < 100; i++) {
    if (/WebDriver BiDi listening/.test(fs.readFileSync(path.join(dir, "stdout.txt"), "utf8"))) return { proc: p, ws: `ws://127.0.0.1:${port}/session`, log: path.join(dir, "stdout.txt") };
    await sleep(200);
  }
  p.kill();
  throw new Error("Firefox się nie uruchomił: " + fs.readFileSync(path.join(dir, "stdout.txt"), "utf8").slice(-400));
}

const KEYS = { ArrowUp: "\uE013", ArrowDown: "\uE015", Enter: "\uE007", Escape: "\uE00C" };
export async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("brak połączenia z Firefoksem")); });
  let id = 0, extPage = null;
  const pend = new Map(), listeners = [], cmds = new Map();
  const emit = (m) => listeners.slice().forEach((f) => f(m));
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id != null && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.type === "error" ? p.j(new Error(m.error + ": " + m.message)) : p.r(m.result); return; }
    const q = m.params || {}, s = q.context || q.source?.context;
    if (m.method === "browsingContext.load") emit({ sessionId: s, method: "Page.loadEventFired", params: {} });
    else if (m.method === "network.beforeRequestSent") emit({ sessionId: s, method: "Network.requestWillBeSent", params: q });
    else if (m.method === "network.responseCompleted") emit({ sessionId: s, method: "Network.loadingFinished", params: { encodedDataLength: q.response?.bytesReceived || 0 } });
    else if (m.method === "network.fetchError") emit({ sessionId: s, method: "Network.loadingFailed", params: { errorText: q.errorText, url: q.request?.url, blockedReason: /NS_ERROR_ABORT|BLOCKED|WEBEXT/i.test(q.errorText || "") ? "inspector" : "" } });
    else if (m.method === "log.entryAdded") emit({ sessionId: s, method: "Log.entryAdded", params: { entry: { level: q.level, text: q.text || "", url: q.stackTrace?.callFrames?.[0]?.url || "", stackTrace: q.stackTrace } } });
  };
  const bidi = (method, params = {}) => new Promise((r, j) => { const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params })); });
  const ses = await bidi("session.new", { capabilities: {} });
  await bidi("session.subscribe", { events: ["browsingContext.load", "network.beforeRequestSent", "network.responseCompleted", "network.fetchError", "log.entryAdded"] });
  const ptr = (context, actions) => bidi("input.performActions", { context, actions: [{ type: "pointer", id: "mysz", parameters: { pointerType: "mouse" }, actions }] });

  const on = (m, f) => cmds.set(m, f);
  on("Target.createTarget", async () => ({ targetId: (await bidi("browsingContext.create", { type: "tab" })).context }));
  on("Target.attachToTarget", async (p) => ({ sessionId: p.targetId }));
  on("Target.closeTarget", (p) => bidi("browsingContext.close", { context: p.targetId }));
  on("Page.navigate", (p, s) => bidi("browsingContext.navigate", { context: s, url: p.url, wait: "none" }));
  on("Page.reload", (p, s) => bidi("browsingContext.reload", { context: s, wait: "none" }));
  on("Page.addScriptToEvaluateOnNewDocument", (p, s) => bidi("script.addPreloadScript", { functionDeclaration: `()=>{${p.source}}`, contexts: [s] }));
  on("Page.captureScreenshot", (p, s) => bidi("browsingContext.captureScreenshot", { context: s }));
  on("Emulation.setDeviceMetricsOverride", (p, s) => bidi("browsingContext.setViewport", { context: s, viewport: { width: p.width, height: p.height } }));
  on("Network.setCookie", (p) => bidi("storage.setCookie", { cookie: { name: p.name, value: { type: "string", value: p.value }, domain: p.domain, path: p.path || "/", secure: !!p.secure } }));
  on("Runtime.evaluate", async (p, s) => {
    const r = await bidi("script.evaluate", { target: { context: s }, awaitPromise: true, userActivation: true, expression: `(async()=>{const v=await (${p.expression.trim().replace(/;$/, "")}\n);return v===undefined?'':JSON.stringify(v)})()` });
    if (r.type === "exception") return { exceptionDetails: { text: r.exceptionDetails.text } };
    return { result: { value: r.result.value ? JSON.parse(r.result.value) : undefined } };
  });
  on("Input.dispatchMouseEvent", (p, s) => {
    const x = Math.round(p.x), y = Math.round(p.y);
    if (p.type === "mouseWheel") return bidi("input.performActions", { context: s, actions: [{ type: "wheel", id: "kolko", actions: [{ type: "scroll", x, y, deltaX: Math.round(p.deltaX), deltaY: Math.round(p.deltaY) }] }] });
    if (p.type === "mouseMoved") return ptr(s, [{ type: "pointerMove", x, y }]);
    return ptr(s, [{ type: p.type === "mousePressed" ? "pointerDown" : "pointerUp", button: 0 }]);
  });
  on("Input.dispatchKeyEvent", (p, s) => bidi("input.performActions", { context: s, actions: [{ type: "key", id: "klawisze", actions: [{ type: p.type === "keyDown" ? "keyDown" : "keyUp", value: KEYS[p.key] || p.key }] }] }));
  on("Extensions.loadUnpacked", async (p) => ({ id: (await bidi("webExtension.install", { extensionData: { type: "path", path: path.resolve(p.path) } })).extension }));
  const IGNORE = /^(Network|Page|Log|Runtime|Performance|Profiler|DOM|CSS)\.enable$/;
  const send = async (method, params = {}, s) => {
    if (IGNORE.test(method)) return {};
    const f = cmds.get(method);
    if (!f) throw new Error("Firefox: brak odpowiednika " + method);
    return f(params, s);
  };
  // Karta ze stroną wtyczki – odpowiednik sesji service workera (te same uprawnienia: chrome.*)
  const extSession = async () => {
    if (extPage) return extPage;
    // stron wtyczki nie wolno otwierać zwykłym poleceniem – otwiera je okno przeglądarki (uprawnienia systemowe)
    const win = (await bidi("browsingContext.getTree", { "moz:scope": "chrome", maxDepth: 0 })).contexts.find((x) => /browser\.xhtml/.test(x.url));
    if (!win) throw new Error("Firefox: brak okna przeglądarki");
    const r = await bidi("script.evaluate", { target: { context: win.context }, awaitPromise: false, expression: `(()=>{const t=gBrowser.addTab("moz-extension://${UUID}/popup.html",{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});return t.linkedBrowser.remoteType||""})()` });
    if (r.type === "exception") throw new Error("Firefox: " + r.exceptionDetails.text);
    for (let i = 0; i < 50; i++) {
      await sleep(200);
      const t = (await bidi("browsingContext.getTree", { maxDepth: 0 })).contexts.find((x) => x.url.startsWith("moz-extension://"));
      if (t) { await sleep(800); return (extPage = t.context); }
    }
    throw new Error("Firefox: strona wtyczki się nie otworzyła");
  };
  return { send, bidi, version: ses.capabilities?.browserVersion, extSession, close: () => ws.close(), on: (f) => { listeners.push(f); return () => listeners.splice(listeners.indexOf(f), 1); } };
}
