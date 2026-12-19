// Tylko Firefox (dołącza ten plik build/firefox.mjs): licznik blokad na ikonie. Chrome liczy je sam
// (setExtensionActionOptions, getMatchedRules), a Firefox tego nie ma. Zapytanie zatrzymane przez reguły blokady
// kończy się błędem, zanim w ogóle ruszy (brak onSendHeaders) – takie liczymy dla każdej karty.
(() => {
  const wr = chrome.webRequest;
  if (!wr || chrome.declarativeNetRequest.getMatchedRules) return;
  const ALL = { urls: ["<all_urls>"] };
  const n = new Map(), sent = new Set(), todo = new Set();
  let timer = 0;
  const paint = () => {
    timer = 0;
    for (const id of todo) chrome.action.setBadgeText({ tabId: id, text: n.get(id) ? String(n.get(id)) : "" }).catch(() => {});
    todo.clear();
  };
  const soon = (id) => { todo.add(id); if (!timer) timer = setTimeout(paint, 250); };
  wr.onSendHeaders.addListener((d) => {
    sent.add(d.requestId);
    if (sent.size > 4000) sent.delete(sent.values().next().value);
    if (d.type === "main_frame" && d.tabId >= 0) { n.set(d.tabId, 0); soon(d.tabId); }
  }, ALL);
  wr.onCompleted.addListener((d) => { sent.delete(d.requestId); }, ALL);
  wr.onErrorOccurred.addListener((d) => {
    if (sent.delete(d.requestId) || d.tabId < 0 || d.type === "main_frame" || d.error !== "NS_ERROR_ABORT") return;
    n.set(d.tabId, (n.get(d.tabId) || 0) + 1);
    soon(d.tabId);
  }, ALL);
  chrome.tabs.onRemoved.addListener((id) => { n.delete(id); todo.delete(id); });
})();
