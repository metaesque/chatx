import { CdpTabKeepAwake } from "../core/chromex/CdpTabKeepAwake.js";
import { UploadSpinnerTimeoutHelper } from "../core/chromex/UploadSpinnerTimeoutHelper.js";
import { WorkerTimer } from "../core/chromex/WorkerTimer.js";

/** Coordinates 1.2-2.6s human dwell pacing and 1-in-flight 4s tab IPC circuit breaking. */

const CLOSED_TAB_RE = /receiving end does not exist|no tab with id|tab was closed|message port closed|could not establish connection/i;

function _normTabId(rawTabId) {
  const num = Number(rawTabId);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function _normTimeout(rawMs, fallback) {
  const num = Number(rawMs);
  return Number.isFinite(num) && num > 0 ? Math.max(1, Math.round(num)) : fallback;
}

function _normNonNeg(rawMs, fallback) {
  const num = Number(rawMs);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : fallback;
}

function _invokeRawSend(chromeApi, tabId, payload) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve(val);
    };
    try {
      const maybe = chromeApi.tabs.sendMessage(tabId, payload, (res) => {
        const lastErr = chromeApi?.runtime?.lastError;
        done(lastErr ? new Error(lastErr.message || String(lastErr)) : null, res);
      });
      if (maybe && typeof maybe.then === "function") maybe.then((v) => done(null, v), (e) => done(e));
    } catch (err) {
      done(err);
    }
  });
}

function _invokeRawExec(scripting, spec, chromeApi) {
  if (scripting.executeScript.length < 2) return Promise.resolve(scripting.executeScript(spec));
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve(val);
    };
    try {
      const maybe = scripting.executeScript(spec, (res) => {
        const lastErr = chromeApi?.runtime?.lastError;
        done(lastErr ? new Error(lastErr.message || String(lastErr)) : null, res);
      });
      if (maybe && typeof maybe.then === "function") maybe.then((v) => done(null, v), (e) => done(e));
    } catch (err) {
      done(err);
    }
  });
}

function _createFallbackBreaker(opts = {}) {
  const inFlight = new Map();
  const hungTabs = new Map();
  let seq = 0;
  const nowFn = typeof opts.nowFn === "function" ? WorkerTimer.bindHostFn(opts.nowFn, globalThis) : () => Date.now();
  const setTimer = typeof opts.setTimeoutFn === "function"
    ? WorkerTimer.bindHostFn(opts.setTimeoutFn, globalThis)
    : WorkerTimer.bindHostFn(globalThis.setTimeout, globalThis);
  const clrTimer = typeof opts.clearTimeoutFn === "function"
    ? WorkerTimer.bindHostFn(opts.clearTimeoutFn, globalThis)
    : WorkerTimer.bindHostFn(globalThis.clearTimeout, globalThis);
  const brk = {
    chromeApi: opts.chromeApi || globalThis.chrome || null,
    keepAwake: opts.keepAwake || null,
    timeoutMs: _normTimeout(opts.timeoutMs, 4000),
    onTabHung: typeof opts.onTabHung === "function" ? opts.onTabHung : null,
    isInFlight: (tabId) => { const id = _normTabId(tabId); return id !== null && inFlight.has(id); },
    isTabHung: (tabId) => { const id = _normTabId(tabId); return id !== null && hungTabs.has(id); },
    shouldSkipTick: (tabId) => { const id = _normTabId(tabId); return id !== null && (inFlight.has(id) || hungTabs.has(id)); },
    getTabState: (tabId) => {
      const id = _normTabId(tabId), act = id !== null ? inFlight.get(id) || null : null, hg = id !== null ? hungTabs.get(id) || null : null;
      return { tabId: id, inFlight: Boolean(act), inFlightOp: act?.op || "", inFlightSince: act?.startedAt ?? null, hung: Boolean(hg), hungAt: hg?.hungAt ?? null, hungOp: hg?.op || "", timeoutCount: Number(hg?.timeoutCount) || 0, ticksPaused: Boolean(act || hg) };
    },
    resetTab: (tabId) => { const id = _normTabId(tabId); return id !== null ? hungTabs.delete(id) : false; },
    clearTab: (tabId) => { const id = _normTabId(tabId); if (id === null) return false; const had = inFlight.has(id) || hungTabs.has(id); inFlight.delete(id); hungTabs.delete(id); return had; },
    dispose: () => { inFlight.clear(); hungTabs.clear(); },
    async runWithGuard(tabId, opName, invokeFn, runOpts = {}) {
      const id = _normTabId(tabId), op = String(opName || "ipc");
      if (id === null) return { ok: false, tabId: null, value: null, skipped: true, inFlight: false, timedOut: false, hung: false, reason: "invalid_tab_id", error: "Invalid tabId." };
      if (runOpts.force === true) hungTabs.delete(id);
      if (hungTabs.has(id) && runOpts.allowWhenHung !== true) return { ok: false, tabId: id, value: null, skipped: true, inFlight: false, timedOut: false, hung: true, reason: "tab_hung_paused", error: `Tab ${id} IPC paused after timeout.` };
      if (inFlight.has(id)) return { ok: false, tabId: id, value: null, skipped: true, inFlight: true, timedOut: false, hung: false, reason: "ipc_in_flight", error: `Tab ${id} IPC already in flight.` };
      const tmo = _normTimeout(runOpts.timeoutMs, brk.timeoutMs), token = ++seq;
      inFlight.set(id, { token, op, startedAt: nowFn() });
      return await new Promise((resolve) => {
        let done = false;
        const timer = setTimer(async () => {
          if (done) return;
          done = true;
          if (inFlight.get(id)?.token === token) inFlight.delete(id);
          const prev = hungTabs.get(id), info = { tabId: id, op, reason: "ipc_timeout", timeoutMs: tmo, hungAt: nowFn(), timeoutCount: (Number(prev?.timeoutCount) || 0) + 1 };
          hungTabs.set(id, info);
          const effKa = runOpts.keepAwake || brk.keepAwake, effCh = runOpts.chromeApi || brk.chromeApi;
          if (effKa?.release) await Promise.resolve(effKa.release(id, "ipc_timeout_hung_tab", { chromeApi: effCh })).catch(() => {});
          const hook = typeof runOpts.onTabHung === "function" ? runOpts.onTabHung : brk.onTabHung;
          if (hook) await Promise.resolve(hook(id, info)).catch(() => {});
          resolve({ ok: false, tabId: id, value: null, skipped: false, inFlight: false, timedOut: true, hung: true, reason: "ipc_timeout", error: `IPC ${op} timed out after ${tmo}ms on tab ${id}.` });
        }, tmo);
        if (timer && typeof timer.unref === "function") timer.unref();
        Promise.resolve().then(() => invokeFn()).then(
          (value) => { if (done) return; done = true; clrTimer(timer); if (inFlight.get(id)?.token === token) inFlight.delete(id); resolve({ ok: true, tabId: id, value, skipped: false, inFlight: false, timedOut: false, hung: false, reason: "ok", error: "" }); },
          (err) => { if (done) return; done = true; clrTimer(timer); if (inFlight.get(id)?.token === token) inFlight.delete(id); resolve({ ok: false, tabId: id, value: null, skipped: false, inFlight: false, timedOut: false, hung: false, reason: "ipc_error", error: String(err?.message || err || "") }); }
        );
      });
    },
    async sendMessage(tabId, payload, sendOpts = {}) {
      const id = _normTabId(tabId), effCh = sendOpts.chromeApi || brk.chromeApi;
      if (!effCh?.tabs || typeof effCh.tabs.sendMessage !== "function") return { ok: false, tabId: id, result: null, skipped: true, inFlight: false, timedOut: false, hung: false, reason: "tabs_send_unavailable", error: "chrome.tabs.sendMessage unavailable." };
      const out = await brk.runWithGuard(id, "sendMessage", () => _invokeRawSend(effCh, id, payload), sendOpts);
      return { ...out, result: out.ok ? out.value : null };
    },
    async executeScript(tabId, injectSpec, execOpts = {}) {
      const id = _normTabId(tabId), effCh = execOpts.chromeApi || brk.chromeApi, scripting = execOpts.scriptingApi || effCh?.scripting || null;
      if (!scripting || typeof scripting.executeScript !== "function") return { ok: false, tabId: id, results: null, skipped: true, inFlight: false, timedOut: false, hung: false, reason: "scripting_unavailable", error: "chrome.scripting.executeScript unavailable." };
      const spec = injectSpec && typeof injectSpec === "object" ? { ...injectSpec, target: injectSpec.target || { tabId: id } } : { target: { tabId: id } };
      const out = await brk.runWithGuard(id, "executeScript", () => _invokeRawExec(scripting, spec, effCh), execOpts);
      return { ...out, results: out.ok ? out.value : null };
    },
  };
  return brk;
}

/** Guards MV3 tab IPC with 1-in-flight 4s timeouts and 1.2-2.6s human dwell delays. */
export class TabPaceIpcGuard {
  static DEFAULT_TIMEOUT_MS = 4000;
  static DEFAULT_MIN_DWELL_MS = 1200;
  static DEFAULT_MAX_DWELL_MS = 2600;
  static PHASES = Object.freeze(["cold_tab_ready", "picker_sync", "upload", "prompt_fill", "send"]);
  static _shared = null;

  /** Initializes per-tab IPC circuit breaker, keep-awake reference, and human dwell bounds. */
  constructor(opts = {}) {
    this.chromeApi = opts.chromeApi || globalThis.chrome || null;
    this.keepAwake = opts.keepAwake || null;
    this.timeoutMs = _normTimeout(opts.timeoutMs, TabPaceIpcGuard.DEFAULT_TIMEOUT_MS);
    this.minDwellMs = _normNonNeg(opts.minDwellMs, TabPaceIpcGuard.DEFAULT_MIN_DWELL_MS);
    this.maxDwellMs = Math.max(this.minDwellMs, _normNonNeg(opts.maxDwellMs, TabPaceIpcGuard.DEFAULT_MAX_DWELL_MS));
    this.skipHumanPace = opts.skipHumanPace === true || opts.humanPace === false;
    this.rngFn = typeof opts.rngFn === "function" ? opts.rngFn : null;
    this.sleepFn = typeof opts.sleepFn === "function" ? WorkerTimer.bindHostFn(opts.sleepFn, globalThis) : null;
    this.onTabHung = typeof opts.onTabHung === "function" ? opts.onTabHung : null;
    this.onDwell = typeof opts.onDwell === "function" ? opts.onDwell : null;
    this.breaker = opts.breaker || TabPaceIpcGuard.createBreaker({
      chromeApi: this.chromeApi,
      keepAwake: this.keepAwake,
      timeoutMs: this.timeoutMs,
      onTabHung: this.onTabHung,
      nowFn: opts.nowFn,
      setTimeoutFn: opts.setTimeoutFn,
      clearTimeoutFn: opts.clearTimeoutFn,
      forceFallback: opts.forceFallback === true,
    });
  }

  /** Creates a 1-in-flight 4s IPC breaker delegating to CdpTabKeepAwake with pre-sync fallback. */
  static createBreaker(opts = {}) {
    if (opts?.forceFallback !== true && typeof CdpTabKeepAwake?.createIpcBreaker === "function") {
      return CdpTabKeepAwake.createIpcBreaker(opts);
    }
    return _createFallbackBreaker(opts);
  }

  /** Returns the shared TabPaceIpcGuard singleton, updating bound context when provided. */
  static getShared(opts = {}) {
    if (!TabPaceIpcGuard._shared) TabPaceIpcGuard._shared = new TabPaceIpcGuard(opts);
    else if (opts && typeof opts === "object") TabPaceIpcGuard._shared.bindContext(opts);
    return TabPaceIpcGuard._shared;
  }

  /** Disposes and clears the shared TabPaceIpcGuard singleton for isolated tests. */
  static resetShared() {
    TabPaceIpcGuard._shared?.breaker?.dispose?.();
    TabPaceIpcGuard._shared = null;
  }

  /** Updates chromeApi, keepAwake, and onTabHung bindings on this guard and breaker. */
  bindContext(opts = {}) {
    if (opts.chromeApi) { this.chromeApi = opts.chromeApi; if (this.breaker) this.breaker.chromeApi = opts.chromeApi; }
    if (opts.keepAwake) { this.keepAwake = opts.keepAwake; if (this.breaker) this.breaker.keepAwake = opts.keepAwake; }
    if (typeof opts.onTabHung === "function") { this.onTabHung = opts.onTabHung; if (this.breaker) this.breaker.onTabHung = opts.onTabHung; }
    return this;
  }

  /** Returns true when periodic ticks for tabId must pause due to in-flight or hung IPC. */
  shouldSkipTick(tabId) {
    return Boolean(this.breaker?.shouldSkipTick?.(tabId));
  }

  /** Clears the hung-tab pause latch for tabId so ticks and IPC resume. */
  resetTab(tabId) {
    return Boolean(this.breaker?.resetTab?.(tabId));
  }

  /** Clears all in-flight and hung state for tabId on tab removal. */
  clearTab(tabId) {
    return Boolean(this.breaker?.clearTab?.(tabId));
  }

  /** Returns a shallow diagnostic snapshot of in-flight and hung IPC state for tabId. */
  getTabState(tabId) {
    return this.breaker.getTabState(tabId);
  }

  /** Awaits a jittered 1.2-2.6s human dwell delay via UploadSpinnerTimeoutHelper or fallback. */
  async dwell(phase = "step", opts = {}) {
    const label = String(phase || "step");
    const skip = opts.skipHumanPace !== undefined
      ? opts.skipHumanPace === true
      : (opts.humanPace === false || this.skipHumanPace);
    const merged = {
      minMs: this.minDwellMs,
      maxMs: this.maxDwellMs,
      skipHumanPace: skip,
      rngFn: opts.rngFn || this.rngFn,
      sleepFn: opts.sleepFn || this.sleepFn,
      onDwell: opts.onDwell || this.onDwell,
      ...(opts || {}),
    };
    if (opts?.forceFallback !== true && typeof UploadSpinnerTimeoutHelper?.dwellHumanPace === "function") {
      return await UploadSpinnerTimeoutHelper.dwellHumanPace(label, merged);
    }
    if (skip) return { waited: false, delayMs: 0, phase: label, skipped: true };
    const range = Array.isArray(merged.dwellRangeMs)
      ? { minMs: _normNonNeg(merged.dwellRangeMs[0], this.minDwellMs), maxMs: _normNonNeg(merged.dwellRangeMs[1], this.maxDwellMs) }
      : { minMs: _normNonNeg(merged.minMs, this.minDwellMs), maxMs: _normNonNeg(merged.maxMs, this.maxDwellMs) };
    const hi = Math.max(range.minMs, range.maxMs);
    const rng = typeof merged.rngFn === "function" ? merged.rngFn : Math.random;
    const raw = Number(rng());
    const unit = Number.isFinite(raw) ? Math.min(0.999999999999, Math.max(0, raw)) : 0.5;
    const delayMs = Math.round(range.minMs + unit * (hi - range.minMs));
    if (delayMs <= 0) return { waited: false, delayMs: 0, phase: label, skipped: true };
    if (typeof merged.sleepFn === "function") await WorkerTimer.bindHostFn(merged.sleepFn, globalThis)(delayMs);
    else await WorkerTimer.sleep(delayMs);
    if (typeof merged.onDwell === "function") merged.onDwell({ phase: label, delayMs });
    return { waited: true, delayMs, phase: label, skipped: false };
  }

  /** Dispatches a 1-in-flight 4s timeout-guarded chrome.tabs.sendMessage call to tabId. */
  async sendTabMessage(tabId, payload, opts = {}) {
    return await this.breaker.sendMessage(tabId, payload, {
      chromeApi: opts.chromeApi || this.chromeApi,
      keepAwake: opts.keepAwake || this.keepAwake,
      timeoutMs: opts.timeoutMs ?? this.timeoutMs,
      onTabHung: opts.onTabHung || this.onTabHung,
      force: opts.force === true,
      allowWhenHung: opts.allowWhenHung === true,
    });
  }

  /** Dispatches a 1-in-flight 4s timeout-guarded chrome.scripting.executeScript call on tabId. */
  async executeScript(tabId, injectSpec, opts = {}) {
    return await this.breaker.executeScript(tabId, injectSpec, {
      chromeApi: opts.chromeApi || this.chromeApi,
      scriptingApi: opts.scriptingApi || opts.chromeApi?.scripting || this.chromeApi?.scripting,
      keepAwake: opts.keepAwake || this.keepAwake,
      timeoutMs: opts.timeoutMs ?? this.timeoutMs,
      onTabHung: opts.onTabHung || this.onTabHung,
      force: opts.force === true,
      allowWhenHung: opts.allowWhenHung === true,
    });
  }

  /** Dispatches a heartbeat tick unless tabId is in-flight or hung, classifying closed tabs. */
  async tickHeartbeatTab(tabId, payload, opts = {}) {
    const id = _normTabId(tabId);
    if (id === null) return { ok: false, skipped: true, paused: false, closed: false, reason: "invalid_tab_id" };
    if (this.shouldSkipTick(id)) {
      return { ok: false, skipped: true, paused: true, closed: false, hung: this.breaker.isTabHung(id), reason: this.breaker.isTabHung(id) ? "tab_hung_paused" : "ipc_in_flight" };
    }
    const out = await this.sendTabMessage(id, payload, opts);
    const closed = !out.ok && !out.timedOut && !out.hung && !out.skipped && CLOSED_TAB_RE.test(String(out.error || ""));
    return { ...out, paused: Boolean(out.timedOut || out.hung || out.inFlight), closed };
  }
}
