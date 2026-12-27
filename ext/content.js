/**
 * Classic MV3 Content-Script Loader for `gemx`.
 * Dynamically imports `ext/gemx_bootstrap.js` via `chrome.runtime.getURL` so
 * `gemx` runs native ES6 classes with zero bundler build step.
 */
(function () {
  if (window.__WMC_GEMX_BOOTSTRAPPED__) return;
  window.__WMC_GEMX_BOOTSTRAPPED__ = true;
  if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getURL === "function") {
    import(chrome.runtime.getURL("ext/gemx_bootstrap.js")).catch((err) => {
      console.error("[gemx] Failed to import gemx_bootstrap.js:", err);
    });
  }
})();
