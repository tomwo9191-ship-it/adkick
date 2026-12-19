// Podpisany plik ze strony w zwykłym Firefoksie: stała instalacja (przechodzi tylko z ważnym podpisem Mozilli),
// restart przeglądarki, działanie i sprawdzenie adresu aktualizacji. node ff-signed-test.mjs <adkick.xpi>
import { launch, connect } from "./ff-driver.mjs";
import path from "node:path";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { proc, ws, log } = await launch(9371);
const c = await connect(ws);
try {
  console.log("Firefox", c.version);
  const r = await c.bidi("webExtension.install", { extensionData: { type: "archivePath", path: path.resolve(process.argv[2]) }, "moz:permanent": true });
  console.log("zainstalowano na stałe:", r.extension);
  const win = (await c.bidi("browsingContext.getTree", { "moz:scope": "chrome", maxDepth: 0 })).contexts.find((x) => /browser\.xhtml/.test(x.url));
  const ev = async (expression) => { const q = await c.bidi("script.evaluate", { target: { context: win.context }, awaitPromise: true, expression }); if (q.type === "exception") throw new Error(q.exceptionDetails.text); return q.result.value; };
  await sleep(3000);
  console.log("dodatek:", await ev(`(async()=>{const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");const a=await AddonManager.getAddonByID("czysty-odtwarzacz@github");return JSON.stringify({wersja:a.version,podpis:a.signedState,tymczasowy:a.temporarilyInstalled,aktywny:a.isActive,aktualizacje:a.updateURL,auto:a.applyBackgroundUpdates})})()`));
  console.log("sprawdzenie aktualizacji:", await ev(`(async()=>{const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");const a=await AddonManager.getAddonByID("czysty-odtwarzacz@github");return new Promise(r=>{let o="";a.findUpdates({onUpdateAvailable:(x,i)=>{o="jest nowsza "+i.version},onNoUpdateAvailable:()=>{o="aktualna"},onUpdateFinished:(x,e)=>r(JSON.stringify({wynik:o,blad:e}))},AddonManager.UPDATE_WHEN_USER_REQUESTED)})})()`));
  const sw = await c.extSession();
  const { result } = await c.send("Runtime.evaluate", { expression: "(async()=>({zestawy:(await chrome.declarativeNetRequest.getEnabledRulesets()).length,uprawnienia:await chrome.permissions.contains({origins:['<all_urls>']})}))()" }, sw);
  console.log("działanie:", JSON.stringify(result.value));
} finally { c.close(); proc.kill(); }
process.exit(0);
