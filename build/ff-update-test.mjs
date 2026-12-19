// Aktualizacja przez internet: Firefox ze starą, podpisaną wersją sam znajduje i instaluje nową z adresu update_url.
// node ff-update-test.mjs <stary.xpi>
import { launch, connect } from "./ff-driver.mjs";
import path from "node:path";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { proc, ws } = await launch(9372);
const c = await connect(ws);
let ok = false;
try {
  await c.bidi("webExtension.install", { extensionData: { type: "archivePath", path: path.resolve(process.argv[2]) }, "moz:permanent": true });
  const win = (await c.bidi("browsingContext.getTree", { "moz:scope": "chrome", maxDepth: 0 })).contexts.find((x) => /browser\.xhtml/.test(x.url));
  const ev = async (code) => { const q = await c.bidi("script.evaluate", { target: { context: win.context }, awaitPromise: true, expression: `(async()=>{const {AddonManager,AddonManagerPrivate}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");const ID="czysty-odtwarzacz@github";${code}})()` }); if (q.type === "exception") throw new Error(q.exceptionDetails.text); return q.result.value; };
  await sleep(3000);
  const ver = () => ev("const a=await AddonManager.getAddonByID(ID);return a.version+' podpis '+a.signedState+' aktywna '+a.isActive");
  const old = await ver(); console.log("przed:", old);
  // to samo sprawdzenie, które Firefox robi sam raz na dobę
  await ev("Services.prefs.setBoolPref('extensions.update.enabled',true);await AddonManagerPrivate.backgroundUpdateCheck();return 'ok'");
  for (let i = 0; i < 30; i++) { await sleep(2000); const v = await ver(); if (v !== old) { ok = true; break; } }
  console.log("po:", await ver());
  const sw = await c.extSession();
  const { result } = await c.send("Runtime.evaluate", { expression: "(async()=>({wersja:chrome.runtime.getManifest().version,zestawy:(await chrome.declarativeNetRequest.getEnabledRulesets()).length}))()" }, sw);
  console.log("działa:", JSON.stringify(result.value));
} finally { c.close(); proc.kill(); }
console.log(ok ? "Aktualizacja przez internet: OK" : "::error::Aktualizacja się nie zainstalowała");
process.exit(ok ? 0 : 1);
