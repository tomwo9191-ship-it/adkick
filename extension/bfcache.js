// Natychmiastowe "wstecz/dalej": strona z obsługą zdarzenia "unload" nie trafia do pamięci wstecz/dalej (bfcache)
// i przy powrocie ładuje się od nowa. Zamieniamy "unload" na "pagehide" (zachodzi w tych samych sytuacjach),
// więc powrót do poprzedniej strony jest natychmiastowy.
(() => {
  const add = EventTarget.prototype.addEventListener, rem = EventTarget.prototype.removeEventListener;
  const fix = (self, t) => (t === "unload" && self === window ? "pagehide" : t);
  EventTarget.prototype.addEventListener = function (t, f, o) { return add.call(this, fix(this, t), f, o); };
  EventTarget.prototype.removeEventListener = function (t, f, o) { return rem.call(this, fix(this, t), f, o); };
  let h = null;
  try {
    Object.defineProperty(window, "onunload", {
      configurable: true,
      get: () => h,
      set: (f) => { if (h) rem.call(window, "pagehide", h); h = typeof f === "function" ? f : null; if (h) add.call(window, "pagehide", h); },
    });
  } catch (_) {}
})();
