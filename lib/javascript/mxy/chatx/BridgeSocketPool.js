/**
 * Southbound 3-socket heavy-route concurrency limiter and MV3 bridge lifecycle relay.
 * Caps heavy hodo-serve routes at 3 concurrent requests and retries transient
 * watchdog os.execv socket resets across idempotent sprint routes.
 */

import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { GemxConfig } from "./GemxConfig.js";
import { HodoBridgeClient } from "./HodoBridgeClient.js";
import { TabPaceIpcGuard } from "./TabPaceIpcGuard.js";

const DEFAULT_HEAVY_ROUTES = Object.freeze([
  "/workspace-files",
  "/ingest",
  "/run-tests",
  "/pack",
  "/probe",
  "/read-files",
  "/raw-file",
  "/email-read",
  "/email-draft",
]);

const DEFAULT_RETRY_DELAYS_MS = Object.freeze([350, 800, 1600]);
const DEFAULT_RETRY_ROUTES = Object.freeze([
  "/status",
  "/ping",
  "/run-tests",
  "/test-output",
  "/batch-preflight",
  "/pack",
  "/read-files",
  "/reconcile-sprint",
  "/sprint-ledger",
]);
const NEVER_RETRY_ROUTES = new Set(["/ingest", "/apply-quarantine", "/email-draft"]);
const NON_RETRYABLE_MSG_RE =
  /extension context invalidated|refresh this gemini tab|illegal invocation|fetch api unavailable/i;
const TRANSIENT_NET_ERR_RE =
  /failed to fetch|fetch failed|network\s*error|load failed|econnrefused|econnreset|econnaborted|epipe|ehostunreach|enetunreach|und_err|socket|unreachable|connection\s+(?:refused|reset|closed)/i;

function _sleepDefault(ms) {
  const setTimer = BinaryMediaSpecHydrator.bindHostCallable(globalThis.setTimeout, globalThis);
  return new Promise((resolve) => setTimer(resolve, Math.max(0, Number(ms) || 0)));
}

/** Limits heavy hodo-serve routes to 3 concurrent requests in FIFO order. */
export class BridgeSocketPool {
  static DEFAULT_MAX_HEAVY = 3;
  static HEAVY_ROUTES = DEFAULT_HEAVY_ROUTES;
  static RETRY_DELAYS_MS = DEFAULT_RETRY_DELAYS_MS;
  static RETRYABLE_ROUTES = DEFAULT_RETRY_ROUTES;

  /** Initialize maxConcurrentHeavy cap, heavy-route set, and retry seams. */
  constructor(opts = {}) {
    this.maxConcurrentHeavy = Math.max(
      1,
      Number(opts.maxConcurrentHeavy) || BridgeSocketPool.DEFAULT_MAX_HEAVY
    );
    const routes = Array.isArray(opts.heavyRoutes) ? opts.heavyRoutes : DEFAULT_HEAVY_ROUTES;
    this.heavyRoutes = new Set(routes.map((r) => BridgeSocketPool.normalizeRoute(r)));
    const retryList = Array.isArray(opts.retryRoutes) ? opts.retryRoutes : DEFAULT_RETRY_ROUTES;
    this.retryRoutes = new Set(
      retryList
        .map((r) => BridgeSocketPool.normalizeRoute(r))
        .filter((r) => !NEVER_RETRY_ROUTES.has(r))
    );
    this.retryDelaysMs = Array.isArray(opts.retryDelaysMs)
      ? opts.retryDelaysMs.slice()
      : DEFAULT_RETRY_DELAYS_MS;
    this.performFn =
      typeof opts.performFn === "function"
        ? BinaryMediaSpecHydrator.bindHostCallable(opts.performFn, globalThis)
        : BinaryMediaSpecHydrator.bindHostCallable(
            HodoBridgeClient.performHttpRequest,
            HodoBridgeClient
          );
    this.fetchFn =
      typeof opts.fetchFn === "function"
        ? BinaryMediaSpecHydrator.bindHostCallable(opts.fetchFn, globalThis)
        : null;
    this.sleepFn =
      typeof opts.sleepFn === "function"
        ? BinaryMediaSpecHydrator.bindHostCallable(opts.sleepFn, globalThis)
        : null;
    this._active = new Map();
    this._queue = [];
    this._seq = 0;
  }

  /** Strip origin, query, hash, and trailing slash into a canonical '/route'. */
  static normalizeRoute(route = "/") {
    let raw = String(route || "/").trim();
    if (/^https?:\/\//i.test(raw)) {
      try {
        raw = new URL(raw).pathname || "/";
      } catch (_) {}
    }
    const qIdx = raw.indexOf("?");
    if (qIdx !== -1) raw = raw.slice(0, qIdx);
    const hIdx = raw.indexOf("#");
    if (hIdx !== -1) raw = raw.slice(0, hIdx);
    if (!raw.startsWith("/")) raw = "/" + raw;
    return raw.length > 1 ? raw.replace(/\/+$/, "") : "/";
  }

  /** Return true when route is eligible for transient watchdog fetch retry. */
  static isRetryableRoute(route = "/") {
    const canon = BridgeSocketPool.normalizeRoute(route);
    return !NEVER_RETRY_ROUTES.has(canon) && DEFAULT_RETRY_ROUTES.includes(canon);
  }

  /** Return true when errOrRes is a retryable transient network failure. */
  static isTransientError(errOrRes) {
    if (!errOrRes) return false;
    const msg =
      typeof errOrRes === "string"
        ? errOrRes
        : String(errOrRes.error || errOrRes.message || "");
    if (errOrRes.invalidated === true || NON_RETRYABLE_MSG_RE.test(msg)) return false;
    if (
      !/econnaborted/i.test(msg) &&
      (errOrRes.name === "AbortError" || /\babort(?:ed)?\b|\btimed?\s*out\b/i.test(msg))
    ) {
      return false;
    }
    if (typeof errOrRes === "object" && "ok" in errOrRes) {
      return (
        errOrRes.ok === false &&
        errOrRes.offline === true &&
        (Number(errOrRes.status) || 0) === 0
      );
    }
    return TRANSIENT_NET_ERR_RE.test(msg);
  }

  /** Return true when route belongs to the 3-socket heavy bridge route set. */
  isHeavyRoute(route = "/") {
    return this.heavyRoutes.has(BridgeSocketPool.normalizeRoute(route));
  }

  /** Return active heavy count, FIFO queue length, and active route list. */
  getStatus() {
    return {
      maxConcurrentHeavy: this.maxConcurrentHeavy,
      activeHeavyCount: this._active.size,
      queuedHeavyCount: this._queue.length,
      activeRoutes: Array.from(this._active.values()),
    };
  }

  _acquireSlot(canonRoute) {
    if (this._active.size < this.maxConcurrentHeavy && this._queue.length === 0) {
      const id = ++this._seq;
      this._active.set(id, canonRoute);
      return Promise.resolve(id);
    }
    return new Promise((resolve) => {
      this._queue.push({ canonRoute, resolve });
    });
  }

  _releaseSlot(slotId) {
    this._active.delete(slotId);
    while (this._active.size < this.maxConcurrentHeavy && this._queue.length > 0) {
      const next = this._queue.shift();
      const id = ++this._seq;
      this._active.set(id, next.canonRoute);
      next.resolve(id);
    }
  }

  async _performWithRetry(callArgs, canonRoute, src) {
    const canRetry = !NEVER_RETRY_ROUTES.has(canonRoute) && this.retryRoutes.has(canonRoute);
    const delays = canRetry
      ? Array.isArray(src.retryDelaysMs)
        ? src.retryDelaysMs
        : this.retryDelaysMs
      : [];
    const effSleep =
      typeof src.sleepFn === "function"
        ? BinaryMediaSpecHydrator.bindHostCallable(src.sleepFn, globalThis)
        : this.sleepFn || _sleepDefault;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        const res = await this.performFn(callArgs);
        if (attempt < delays.length && BridgeSocketPool.isTransientError(res)) {
          await effSleep(Math.max(0, Number(delays[attempt]) || 0));
          continue;
        }
        return res;
      } catch (err) {
        if (attempt < delays.length && BridgeSocketPool.isTransientError(err)) {
          await effSleep(Math.max(0, Number(delays[attempt]) || 0));
          continue;
        }
        throw err;
      }
    }
    return { ok: false, status: 0, offline: true, data: null, error: "hodo bridge unreachable" };
  }

  /** Execute a JSON or binary bridge request with FIFO pool and backoff. */
  async execute(reqOpts = {}) {
    const src = reqOpts && typeof reqOpts === "object" ? reqOpts : {};
    const canonRoute = BridgeSocketPool.normalizeRoute(src.route || "/ping");
    const rawFetch =
      typeof src.fetchFn === "function" ? src.fetchFn : this.fetchFn || globalThis.fetch;
    const effFetch = BinaryMediaSpecHydrator.bindHostCallable(rawFetch, globalThis);
    const wantBinary = src.responseType === "binary";
    const callArgs = {
      baseUrl: src.baseUrl,
      method: src.method,
      route: src.route,
      body: src.body,
      timeoutMs: src.timeoutMs,
      clientId: src.clientId,
      fetchFn: effFetch,
      retryDelaysMs: [],
      ...(wantBinary ? { responseType: "binary" } : {}),
    };
    if (!this.heavyRoutes.has(canonRoute)) {
      return await this._performWithRetry(callArgs, canonRoute, src);
    }
    const slotId = await this._acquireSlot(canonRoute);
    try {
      return await this._performWithRetry(callArgs, canonRoute, src);
    } finally {
      this._releaseSlot(slotId);
    }
  }

  /** Relay a GEMX_BRIDGE_REQUEST (JSON or binary) through the socket pool. */
  async relayBridgeMessage(msg = {}, formatErr = null, fetchFn = null, opts = {}) {
    const wantBinary = msg?.responseType === "binary";
    try {
      const res = await this.execute({
        baseUrl: msg?.baseUrl,
        method: msg?.method,
        route: msg?.route,
        body: msg?.body,
        timeoutMs: msg?.timeoutMs,
        clientId: msg?.clientId,
        fetchFn: typeof fetchFn === "function" ? fetchFn : this.fetchFn,
        sleepFn: opts?.sleepFn || msg?.sleepFn || this.sleepFn,
        retryDelaysMs: opts?.retryDelaysMs ?? msg?.retryDelaysMs ?? null,
        ...(wantBinary ? { responseType: "binary" } : {}),
      });
      if (wantBinary && res && typeof res === "object") {
        const { bytes, ...ipcSafe } = res;
        if (res.ok && bytes instanceof Uint8Array && !ipcSafe.base64) {
          ipcSafe.base64 = BinaryMediaSpecHydrator.bytesToBase64(bytes);
        }
        return ipcSafe;
      }
      return res;
    } catch (err) {
      const formatted = HodoBridgeClient.formatRuntimeError(err);
      const errMsg =
        typeof formatErr === "function"
          ? formatErr(err)
          : formatted.message || String(err?.message || err || "Bridge error");
      return {
        ok: false,
        status: 0,
        offline: !formatted.invalidated,
        ...(formatted.invalidated ? { invalidated: true } : {}),
        data: null,
        error: errMsg,
      };
    }
  }

  /** Create a HodoBridgeClient sharing this 3-socket heavy-route pool. */
  createPooledBridgeClient(opts = {}) {
    const rawFetch = typeof opts.fetchFn === "function" ? opts.fetchFn : this.fetchFn;
    const effFetch = BinaryMediaSpecHydrator.bindHostCallable(
      rawFetch || globalThis.fetch,
      globalThis
    );
    const effSleep = typeof opts.sleepFn === "function" ? opts.sleepFn : this.sleepFn;
    const effDelays = Array.isArray(opts.retryDelaysMs) ? opts.retryDelaysMs : null;
    return new HodoBridgeClient({
      baseUrl: opts.baseUrl || GemxConfig.BRIDGE.DEFAULT_URL,
      clientId: opts.clientId || GemxConfig.BRIDGE.CLIENT_ID,
      fetchFn: effFetch,
      sleepFn: effSleep,
      retryDelaysMs: effDelays,
      runtimeMessenger: (req) =>
        this.execute({
          ...req,
          fetchFn: effFetch,
          sleepFn: effSleep,
          ...(effDelays ? { retryDelaysMs: effDelays } : {}),
        }),
    });
  }

  /** Dispatch a 1-in-flight 4s timeout-guarded chrome.tabs.sendMessage call. */
  static async sendTabMessage(tabId, payload, chromeApi = globalThis.chrome, opts = {}) {
    const guard = opts?.ipcGuard || TabPaceIpcGuard.getShared();
    const out = await guard.sendTabMessage(tabId, payload, {
      chromeApi,
      keepAwake: opts?.keepAwake || null,
      timeoutMs: opts?.timeoutMs,
      onTabHung: opts?.onTabHung || null,
      force: opts?.force === true,
      allowWhenHung: opts?.allowWhenHung === true,
    });
    if (out?.ok) return out.result;
    const err = new Error(out?.error || "chrome.tabs.sendMessage failed.");
    err.timedOut = Boolean(out?.timedOut);
    err.hung = Boolean(out?.hung);
    err.inFlight = Boolean(out?.inFlight);
    err.reason = out?.reason || "ipc_error";
    throw err;
  }

  /** Send a seed payload to tabId with bounded retries and hung-tab short-circuit. */
  static async seedTabWithRetry(tabId, payload, opts = {}) {
    const chromeApi = opts.chromeApi || globalThis.chrome;
    if (!chromeApi?.tabs || typeof chromeApi.tabs.sendMessage !== "function") return false;
    const maxAttempts = Math.max(1, Number(opts.maxAttempts) || 12);
    const delayMs = Math.max(0, Number(opts.delayMs ?? 350));
    const sleepFn =
      typeof opts.sleepFn === "function"
        ? BinaryMediaSpecHydrator.bindHostCallable(opts.sleepFn, globalThis)
        : _sleepDefault;
    const sendOpts = {
      ipcGuard: opts.ipcGuard || null,
      keepAwake: opts.keepAwake || null,
      timeoutMs: opts.timeoutMs,
      onTabHung: opts.onTabHung || null,
    };
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const ack = await BridgeSocketPool.sendTabMessage(tabId, payload, chromeApi, sendOpts);
        if (ack && ack.ok) return true;
      } catch (err) {
        if (err?.timedOut || err?.hung) break;
      }
      await sleepFn(delayMs);
    }
    return false;
  }

  /** Wire MV3 alarm wakeups, tab-close lease cleanup, and keepalive ports. */
  static bindLifecycleListeners({
    chromeApi = globalThis.chrome,
    keepalivePortName = "wmc-gemx-sprint-keepalive",
    heartbeats = null,
    keepAwake = null,
    semaphore = null,
    leaseBridge = null,
    ipcGuard = null,
  } = {}) {
    const guard = ipcGuard || TabPaceIpcGuard.getShared();
    guard.bindContext({ chromeApi, keepAwake });
    if (typeof chromeApi?.alarms?.onAlarm?.addListener === "function") {
      chromeApi.alarms.onAlarm.addListener((alarm) => {
        const expected = heartbeats?.alarmName || "wmc-gemx-sprint-heartbeat";
        if (!alarm || !alarm.name || alarm.name === expected) {
          heartbeats?.tickAll?.(chromeApi)?.catch?.(() => {});
        }
      });
    }
    if (typeof chromeApi?.tabs?.onRemoved?.addListener === "function") {
      chromeApi.tabs.onRemoved.addListener((closedTabId) => {
        heartbeats?.unregister?.(closedTabId);
        keepAwake?.handleTabRemoved?.(closedTabId);
        guard?.clearTab?.(closedTabId);
        semaphore?.release?.(closedTabId, "tab_closed");
        if (closedTabId !== undefined && closedTabId !== null && leaseBridge?.releaseLeases) {
          Promise.resolve(
            leaseBridge.releaseLeases({ sessionId: `gemx:${closedTabId}`, tabId: closedTabId, reason: "tab_closed", removeSession: true })
          ).catch(() => {});
        }
      });
    }
    if (typeof chromeApi?.runtime?.onConnect?.addListener === "function") {
      chromeApi.runtime.onConnect.addListener((port) => {
        if (!port || port.name !== keepalivePortName) return;
        let boundTabId = port.sender?.tab?.id || null;
        let sprintStopped = false;
        if (boundTabId !== null) {
          heartbeats?.register?.(boundTabId, { source: "keepalive_port" });
          Promise.resolve(keepAwake?.acquire?.(boundTabId, { chromeApi, reason: "keepalive_connect" })).catch(() => {});
        }
        port.onMessage?.addListener?.((msg) => {
          if (!msg || typeof msg !== "object") return;
          if (boundTabId === null && msg.tabId !== undefined && msg.tabId !== null) boundTabId = msg.tabId;
          if (msg.active === false || msg.stopped === true || msg.type === "KEEPALIVE_STOP") {
            sprintStopped = true;
            if (boundTabId !== null) {
              heartbeats?.unregister?.(boundTabId);
              Promise.resolve(keepAwake?.release?.(boundTabId, msg.reason || "keepalive_stop", { chromeApi })).catch(() => {});
            }
          } else if (boundTabId !== null) {
            sprintStopped = false;
            if (msg.explicitStart) guard?.resetTab?.(boundTabId);
            heartbeats?.register?.(boundTabId, { sprintId: msg.sprintId || "", chatScope: msg.chatScope || "" });
            Promise.resolve(keepAwake?.acquire?.(boundTabId, { chromeApi, sprintId: msg.sprintId || "", explicitStart: Boolean(msg.explicitStart), reason: "keepalive_msg" })).catch(() => {});
          }
          if (typeof port.postMessage === "function") {
            const ka = boundTabId !== null ? keepAwake?.getTabStatus?.(boundTabId) || null : null;
            try { port.postMessage({ type: "KEEPALIVE_ACK", ok: true, tabId: boundTabId, active: !sprintStopped, keepAwake: ka }); } catch (_) {}
          }
        });
        port.onDisconnect?.addListener?.(() => {
          if (sprintStopped && boundTabId !== null) {
            heartbeats?.unregister?.(boundTabId);
            Promise.resolve(keepAwake?.release?.(boundTabId, "keepalive_disconnect", { chromeApi })).catch(() => {});
          }
        });
      });
    }
  }
}
