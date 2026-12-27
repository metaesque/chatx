/** Extension popup handler requesting least-privilege per-origin host access on user click. */

const MSG_GRANT_COMPLETE = "GEMX_PORTAL_GRANT_COMPLETE";

/** Initializes the per-origin permission grant popup and wires Allow and Cancel buttons. */
export function initPortalGrantPage(doc = globalThis.document, win = globalThis.window, chromeApi = globalThis.chrome) {
  if (!doc || !win) return { ok: false, error: "DOM unavailable." };
  const params = new URLSearchParams(win.location?.search || "");
  const grantId = String(params.get("grantId") || "").trim();
  const originPattern = String(params.get("origin") || "").trim();
  const originEl = doc.getElementById("wmcGrantOrigin");
  const statusEl = doc.getElementById("wmcGrantStatus");
  const btnAllow = doc.getElementById("wmcGrantAllow");
  const btnCancel = doc.getElementById("wmcGrantCancel");

  if (originEl) originEl.textContent = originPattern || "(invalid origin)";
  if (!originPattern && btnAllow) btnAllow.disabled = true;

  let finished = false;
  const sendResult = (granted, error = "") => {
    if (finished) return Promise.resolve();
    finished = true;
    const msg = { type: MSG_GRANT_COMPLETE, grantId, originPattern, granted: Boolean(granted), ...(error ? { error } : {}) };
    if (!chromeApi?.runtime?.sendMessage) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        const res = chromeApi.runtime.sendMessage(msg, () => {
          void chromeApi.runtime?.lastError;
          resolve();
        });
        if (res && typeof res.then === "function") res.then(() => resolve(), () => resolve());
      } catch {
        resolve();
      }
    });
  };

  btnCancel?.addEventListener("click", () => {
    sendResult(false, "User canceled site access prompt.").finally(() => win.close?.());
  });

  btnAllow?.addEventListener("click", () => {
    if (!originPattern) return;
    btnAllow.disabled = true;
    if (statusEl) statusEl.textContent = "Waiting for Chrome permission prompt...";
    let settled = false;
    const finishGrant = (granted, errMsg = "") => {
      if (settled) return;
      settled = true;
      if (statusEl) statusEl.textContent = granted ? "Access granted." : errMsg || "Access denied.";
      sendResult(granted, errMsg).finally(() => win.close?.());
    };
    const reqFn = chromeApi?.permissions?.request;
    if (typeof reqFn !== "function") {
      finishGrant(false, "chrome.permissions.request unavailable.");
      return;
    }
    try {
      const maybePromise = reqFn.call(chromeApi.permissions, { origins: [originPattern] }, (granted) => {
        const lastErr = chromeApi.runtime?.lastError?.message || "";
        finishGrant(Boolean(granted) && !lastErr, lastErr);
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (granted) => finishGrant(Boolean(granted)),
          (err) => finishGrant(false, String(err?.message || err))
        );
      }
    } catch (err) {
      finishGrant(false, String(err?.message || err));
    }
  });

  return { ok: true, grantId, originPattern };
}

if (typeof globalThis.document !== "undefined" && typeof globalThis.window !== "undefined") {
  initPortalGrantPage(globalThis.document, globalThis.window, globalThis.chrome);
}
