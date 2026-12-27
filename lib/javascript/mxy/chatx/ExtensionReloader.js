import { GeminiPageRuntime } from "../core/chromex/GeminiPageRuntime.js";
import { GemxConfig } from "./GemxConfig.js";
import { SprintCompletionAutomator } from "./SprintCompletionAutomator.js";

const GEMINI_ORIGIN_PREFIX = "https://gemini.google.com";
const GEMINI_TAB_QUERY_URL = "https://gemini.google.com/*";

function _normalizeTabIds(iterable) {
  const ids = new Set();
  for (const raw of iterable || []) {
    const num = Number(raw);
    if (Number.isInteger(num) && num > 0) ids.add(num);
  }
  return Array.from(ids).sort((a, b) => a - b);
}

function _queryGeminiTabs(tabsApi) {
  if (typeof tabsApi?.query !== "function") return Promise.resolve([]);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (tabs) => {
      if (!settled) {
        settled = true;
        resolve(Array.isArray(tabs) ? tabs : []);
      }
    };
    try {
      const maybe = tabsApi.query({ url: GEMINI_TAB_QUERY_URL }, finish);
      if (maybe && typeof maybe.then === "function") {
        maybe.then(finish, () => finish([]));
      } else if (tabsApi.query.length <= 1) {
        finish(maybe);
      }
    } catch (_) {
      finish([]);
    }
  });
}

function _probeLiveStreamInMainWorld() {
  const root = typeof globalThis !== "undefined" ? globalThis : {};
  const rt = root.__WMC_GEMINI_RUNTIME__ || null;
  if (!rt) {
    return { ok: true, pageState: "IDLE", stopVisible: false, uploadInProgress: false };
  }
  const stopVisible = Boolean(rt.isStopButtonVisible?.());
  const uploadInProgress = Boolean(rt.isFileUploadInProgress?.());
  const pageState =
    typeof rt.getPageState === "function" ? String(rt.getPageState() || "IDLE") : "IDLE";
  return { ok: true, pageState, stopVisible, uploadInProgress };
}

function _sendRuntimeMessage(chromeApi, payload) {
  const rt = chromeApi?.runtime;
  if (typeof rt?.sendMessage !== "function") {
    return Promise.resolve({
      ok: false,
      reloading: false,
      busy: false,
      statusCode: "MESSENGER_UNAVAILABLE",
      activeTabIds: [],
      error: "Extension background runtime messenger unavailable.",
    });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      const lastErr = rt.lastError;
      if (lastErr && !res) {
        resolve({
          ok: false,
          reloading: false,
          busy: false,
          statusCode: "RUNTIME_ERROR",
          activeTabIds: [],
          error: String(lastErr.message || lastErr),
        });
        return;
      }
      resolve(res || { ok: false, reloading: false, busy: false, activeTabIds: [] });
    };
    try {
      const maybe = rt.sendMessage(payload, finish);
      if (maybe && typeof maybe.then === "function") {
        maybe.then(finish, (err) =>
          finish({ ok: false, reloading: false, busy: false, activeTabIds: [], error: err?.message || String(err) })
        );
      } else if (rt.sendMessage.length <= 1) {
        finish(maybe);
      }
    } catch (err) {
      finish({ ok: false, reloading: false, busy: false, activeTabIds: [], error: err?.message || String(err) });
    }
  });
}

/** Verifies zero active Gemini streams before MV3 chrome.runtime.reload(). */
export class ExtensionReloader {
  static MSG_RELOAD_IF_IDLE = "GEMX_RELOAD_EXTENSION_IF_IDLE";
  static BUTTON_LABEL = "Reload ChelaX";
  static BUTTON_TITLE =
    "Hot-reload ChelaX MV3 service worker when 0 Gemini tabs are actively streaming";
  static BUSY_PAGE_STATES = Object.freeze(
    new Set([
      GemxConfig.PAGE_STATES.UPLOADING,
      GemxConfig.PAGE_STATES.SUBMITTED_PRE_MOUNT,
      GemxConfig.PAGE_STATES.THINKING,
      GemxConfig.PAGE_STATES.STREAMING,
    ])
  );

  /** Returns true when pageState represents an active Gemini stream or upload. */
  static isBusyPageState(pageState = "") {
    return ExtensionReloader.BUSY_PAGE_STATES.has(String(pageState || "").trim().toUpperCase());
  }

  /** Collects sorted active streaming tab IDs from CrossTabStreamSemaphore. */
  static inspectSemaphoreBusyTabs(semaphore = null) {
    if (!semaphore || typeof semaphore !== "object") return [];
    const collected = [];
    if (typeof semaphore.getStatus === "function") {
      const st = semaphore.getStatus();
      if (Array.isArray(st?.activeTabIds)) collected.push(...st.activeTabIds);
    } else if (typeof semaphore.pruneExpired === "function") {
      semaphore.pruneExpired();
    }
    if (typeof semaphore.activeLeases?.keys === "function") {
      collected.push(...semaphore.activeLeases.keys());
    }
    return _normalizeTabIds(collected);
  }

  /** Collects sorted active streaming tab IDs from QuotaMonitorService. */
  static inspectQuotaMonitorBusyTabs(quotaMonitor = null) {
    if (!quotaMonitor || typeof quotaMonitor !== "object") return [];
    const collected = [];
    if (typeof quotaMonitor.getActiveStreamTabIds === "function") {
      collected.push(...(quotaMonitor.getActiveStreamTabIds() || []));
    }
    if (quotaMonitor._activeStreamTabs) collected.push(...quotaMonitor._activeStreamTabs);
    if (quotaMonitor.activeStreamTabs) collected.push(...quotaMonitor.activeStreamTabs);
    return _normalizeTabIds(collected);
  }

  /** Probes a single Gemini tab's MAIN-world pageState and stopVisible state. */
  static async probeGeminiTabInMainWorld(tabId, chromeApi = globalThis.chrome) {
    if (!Number.isInteger(Number(tabId)) || Number(tabId) <= 0) {
      return { ok: false, skipped: true, pageState: "IDLE", stopVisible: false };
    }
    if (typeof chromeApi?.scripting?.executeScript !== "function") {
      return { ok: false, skipped: true, pageState: "IDLE", stopVisible: false };
    }
    try {
      const res = await GeminiPageRuntime.executeInMainWorld(
        Number(tabId),
        _probeLiveStreamInMainWorld,
        {},
        chromeApi.scripting
      );
      return res && typeof res === "object"
        ? res
        : { ok: true, pageState: "IDLE", stopVisible: false, uploadInProgress: false };
    } catch (_) {
      return { ok: false, unreachable: true, pageState: "IDLE", stopVisible: false };
    }
  }

  /** Queries open Gemini tabs and inspects each tab's live stream state. */
  static async inspectLiveGeminiTabs(chromeApi = globalThis.chrome, opts = {}) {
    const queried = await _queryGeminiTabs(chromeApi?.tabs);
    const tabsById = new Map();
    for (const tab of queried) {
      const id = Number(tab?.id);
      const url = String(tab?.url || "");
      if (!Number.isInteger(id) || id <= 0) continue;
      if (url && !url.startsWith(GEMINI_ORIGIN_PREFIX)) continue;
      tabsById.set(id, tab);
    }
    const sId = Number(opts.senderTabId);
    const sUrl = String(opts.senderUrl || "");
    if (
      Number.isInteger(sId) &&
      sId > 0 &&
      !tabsById.has(sId) &&
      (sUrl.startsWith(GEMINI_ORIGIN_PREFIX) || typeof chromeApi?.tabs?.query !== "function")
    ) {
      tabsById.set(sId, { id: sId, url: sUrl });
    }
    const probeFn =
      typeof opts.probeTabFn === "function"
        ? opts.probeTabFn
        : (id) => ExtensionReloader.probeGeminiTabInMainWorld(id, chromeApi);
    const checkedTabIds = Array.from(tabsById.keys()).sort((a, b) => a - b);
    const busyTabs = [];
    for (const tabId of checkedTabIds) {
      const snap = await probeFn(tabId, tabsById.get(tabId));
      const ps = String(snap?.pageState || "IDLE").trim().toUpperCase();
      const stopVisible = Boolean(snap?.stopVisible);
      const uploadInProgress = Boolean(snap?.uploadInProgress);
      if (stopVisible || uploadInProgress || ExtensionReloader.isBusyPageState(ps)) {
        const reason = stopVisible ? `${ps || "STREAMING"}+stopVisible` : uploadInProgress ? "UPLOADING" : ps;
        busyTabs.push({ tabId, pageState: ps || "STREAMING", stopVisible, reason });
      }
    }
    return { checkedTabIds, busyTabs };
  }

  /** Evaluates cross-tab semaphore, quota monitor, and live tab idle readiness. */
  static async evaluateIdleReloadReadiness(opts = {}) {
    const chromeApi = opts.chromeApi ?? globalThis.chrome;
    const semaphore = opts.semaphore || opts.streamSemaphore || null;
    const quotaMonitor = opts.quotaMonitor || null;
    const semaphoreTabIds = ExtensionReloader.inspectSemaphoreBusyTabs(semaphore);
    const quotaTabIds = ExtensionReloader.inspectQuotaMonitorBusyTabs(quotaMonitor);
    const live = await ExtensionReloader.inspectLiveGeminiTabs(chromeApi, opts);
    const liveTabIds = live.busyTabs.map((t) => t.tabId);
    const reasonsByTab = {};
    const addReason = (id, tag) => {
      const k = String(id);
      reasonsByTab[k] = reasonsByTab[k] || [];
      if (!reasonsByTab[k].includes(tag)) reasonsByTab[k].push(tag);
    };
    for (const id of semaphoreTabIds) addReason(id, "semaphore_lease");
    for (const id of quotaTabIds) addReason(id, "quota_active_stream");
    for (const entry of live.busyTabs) addReason(entry.tabId, `live_${entry.reason}`);
    const activeTabIds = _normalizeTabIds([...semaphoreTabIds, ...quotaTabIds, ...liveTabIds]);
    return {
      idle: activeTabIds.length === 0,
      activeTabIds,
      checkedTabIds: live.checkedTabIds,
      sources: { semaphoreTabIds, quotaTabIds, liveTabIds },
      reasonsByTab,
    };
  }

  /** Formats an operator-facing HUD notice for idle reload or busy refusal. */
  static formatReloadNotice(result = {}) {
    if (result?.reloading || (result?.ok && !result?.busy)) {
      return "🔄 Reloading ChelaX service worker (0 active streams) — refresh open Gemini tabs (Cmd+R).";
    }
    const ids = _normalizeTabIds(result?.activeTabIds || result?.busyTabIds || []);
    if (result?.busy || ids.length > 0) {
      const label = ids.length > 0 ? ids.map((id) => `#${id}`).join(", ") : "unknown";
      return `⏸ Reload ChelaX refused — active Gemini stream on tab(s): ${label}.`;
    }
    return `⚠️ Reload ChelaX failed: ${result?.error || result?.message || "runtime unavailable."}`;
  }

  /** Verifies zero active Gemini streams, ACKs caller, and reloads extension. */
  static async reloadIfIdle(opts = {}) {
    const chromeApi = opts.chromeApi ?? globalThis.chrome;
    const readiness = await ExtensionReloader.evaluateIdleReloadReadiness({ ...opts, chromeApi });
    const base = {
      activeTabIds: readiness.activeTabIds,
      busyTabIds: readiness.activeTabIds,
      checkedTabIds: readiness.checkedTabIds,
      sources: readiness.sources,
      reasonsByTab: readiness.reasonsByTab,
    };
    if (!readiness.idle) {
      const listTxt = readiness.activeTabIds.join(", ");
      const msg = `Cannot reload ChelaX while ${readiness.activeTabIds.length} Gemini tab(s) are actively streaming (tab IDs: ${listTxt}).`;
      const refusal = {
        ok: false, reloading: false, busy: true, statusCode: "ACTIVE_STREAMS_BUSY",
        ...base, message: msg, error: msg,
      };
      opts.ackFn?.(refusal);
      return refusal;
    }
    const reloadFn =
      typeof opts.reloadFn === "function"
        ? opts.reloadFn
        : typeof chromeApi?.runtime?.reload === "function"
        ? () => chromeApi.runtime.reload()
        : null;
    if (!reloadFn) {
      const unavail = {
        ok: false, reloading: false, busy: false, statusCode: "RELOAD_UNAVAILABLE",
        ...base, message: "chrome.runtime.reload unavailable.", error: "chrome.runtime.reload unavailable.",
      };
      opts.ackFn?.(unavail);
      return unavail;
    }
    const ack = {
      ok: true, reloading: true, busy: false, statusCode: "RELOADING",
      ...base, message: "Reloading ChelaX service worker (0 active Gemini streams).",
    };
    opts.ackFn?.(ack);
    reloadFn();
    return ack;
  }

  /** Handles reload, close-tab, and sidebar-rename messages in the MV3 background loop. */
  static handleBackgroundMessage(msg, sender, sendResponse, ctx = {}) {
    const type = String(msg?.type || "");
    if (type === SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB || type === SprintCompletionAutomator.MSG_RENAME_CHAT_SIDEBAR) {
      return SprintCompletionAutomator.handleBackgroundMessage(msg, sender, sendResponse, ctx);
    }
    if (!msg || type !== ExtensionReloader.MSG_RELOAD_IF_IDLE) return null;
    const chromeApi = ctx.chromeApi ?? globalThis.chrome;
    if (msg.contextInvalidated === true || chromeApi?.runtime?.invalidated === true || chromeApi?.runtime?.id === "") {
      sendResponse?.({
        ok: false, reloading: false, busy: false, contextInvalidated: true,
        statusCode: "EXTENSION_CONTEXT_INVALIDATED", activeTabIds: [], busyTabIds: [],
        error: "Extension context invalidated — press Cmd+R to reload tab.",
      });
      return false;
    }
    let acked = false;
    const ackOnce = (payload) => {
      if (!acked) {
        acked = true;
        sendResponse?.(payload);
      }
    };
    ExtensionReloader.reloadIfIdle({
      ...ctx,
      chromeApi,
      senderTabId: sender?.tab?.id ?? msg.tabId ?? null,
      senderUrl: sender?.tab?.url || msg.url || "",
      ackFn: ackOnce,
    }).catch((err) =>
      ackOnce({
        ok: false, reloading: false, busy: false, statusCode: "RELOAD_ERROR",
        activeTabIds: [], busyTabIds: [], error: err?.message || String(err),
      })
    );
    return true;
  }

  /** Sends GEMX_RELOAD_EXTENSION_IF_IDLE from HUD and surfaces toast notice. */
  static async requestIdleReload(opts = {}) {
    const payload = {
      type: ExtensionReloader.MSG_RELOAD_IF_IDLE,
      reason: String(opts.reason || "hud_reload_button"),
    };
    let rawRes = null;
    try {
      rawRes =
        typeof opts.runtimeMessenger === "function"
          ? await opts.runtimeMessenger(payload)
          : await _sendRuntimeMessage(opts.chromeApi ?? globalThis.chrome, payload);
    } catch (err) {
      rawRes = {
        ok: false, reloading: false, busy: false, statusCode: "MESSENGER_ERROR",
        activeTabIds: [], error: err?.message || String(err),
      };
    }
    const res = rawRes && typeof rawRes === "object"
      ? rawRes
      : { ok: false, reloading: false, busy: false, activeTabIds: [], error: "Empty reload response." };
    const notice = ExtensionReloader.formatReloadNotice(res);
    if (typeof opts.onNotify === "function") opts.onNotify(notice, !res.ok);
    return { ...res, notice };
  }

  /** Creates a 1-click Reload ChelaX HUD button bound to requestIdleReload. */
  static createReloadButton(doc, opts = {}) {
    if (!doc || typeof doc.createElement !== "function") return null;
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = opts.className || "gx-btn";
    if (opts.id) btn.id = opts.id;
    btn.textContent = opts.label || ExtensionReloader.BUTTON_LABEL;
    btn.title = opts.title || ExtensionReloader.BUTTON_TITLE;
    btn.addEventListener?.("click", async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const ctx = typeof opts.getContext === "function" ? opts.getContext() : opts;
        const res = await ExtensionReloader.requestIdleReload(ctx || {});
        if (!res.reloading) btn.disabled = false;
      } catch (_) {
        btn.disabled = false;
      }
    });
    return btn;
  }
}
