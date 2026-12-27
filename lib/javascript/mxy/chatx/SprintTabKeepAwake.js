import { CdpTabKeepAwake } from "../core/chromex/CdpTabKeepAwake.js";

const EDITOR_UNMOUNTED_RE =
  /(?:\.ql-editor|editor\s+(?:unmounted|not\s+(?:found|ready)|missing)|composer\s+editor\s+not\s+(?:found|ready)|EDITOR_UNMOUNTED)/i;

/** Thin GemX wrapper delegating MV3 debugger keep-awake and CDP uploads to CdpTabKeepAwake. */
export class SprintTabKeepAwake extends CdpTabKeepAwake {
  static PROTOCOL_VERSION = CdpTabKeepAwake.PROTOCOL_VERSION;
  static MSG_SYNC = "GEMX_SYNC_TAB_KEEP_AWAKE";
  static SCREENCAST_PARAMS = CdpTabKeepAwake.SCREENCAST_PARAMS;
  static REASON_PERMISSION_DENIED = "debugger_permission_not_granted";

  /** Initializes a GemX SprintTabKeepAwake instance backed by shared CdpTabKeepAwake. */
  constructor(opts = {}) {
    super(opts);
  }

  /** Returns true when chrome.debugger.attach is directly available on chromeApi. */
  static async hasDebuggerPermission(chromeApi = globalThis.chrome) {
    return typeof chromeApi?.debugger?.attach === "function";
  }

  /** Returns direct chrome.debugger.attach availability without invoking optional permissions APIs. */
  static async requestDebuggerPermission(chromeApi = globalThis.chrome) {
    return await SprintTabKeepAwake.hasDebuggerPermission(chromeApi);
  }

  /** Checks direct debugger API availability before attaching chrome.debugger to tabId. */
  async acquire(tabId, opts = {}) {
    const effChrome = opts.chromeApi || this.chromeApi;
    if (!(await SprintTabKeepAwake.hasDebuggerPermission(effChrome))) {
      const id = Number.isInteger(Number(tabId)) && Number(tabId) > 0 ? Number(tabId) : null;
      return { ok: false, tabId: id, attached: false, skipped: true, reason: SprintTabKeepAwake.REASON_PERMISSION_DENIED };
    }
    return await super.acquire(tabId, opts);
  }

  /** Checks direct debugger API availability before escalating CDP file uploads on tabId. */
  async uploadFilesViaDebugger(tabId, fileSpecs = [], opts = {}) {
    const effChrome = opts.chromeApi || this.chromeApi;
    if (!(await SprintTabKeepAwake.hasDebuggerPermission(effChrome))) {
      const id = Number.isInteger(Number(tabId)) && Number(tabId) > 0 ? Number(tabId) : null;
      return { ok: false, tabId: id, uploadedCount: 0, skipped: true, reason: SprintTabKeepAwake.REASON_PERMISSION_DENIED };
    }
    return await super.uploadFilesViaDebugger(tabId, fileSpecs, opts);
  }

  /** Returns true when a ready/stage result or error indicates Gemini .ql-editor unmounted. */
  static isEditorUnmountedError(resOrErr = null) {
    if (resOrErr && typeof resOrErr === "object" && resOrErr.ok === true) return false;
    const msg = typeof resOrErr === "string" ? resOrErr : String(resOrErr?.error || resOrErr?.message || "");
    return Boolean(msg && EDITOR_UNMOUNTED_RE.test(msg));
  }

  /** Reloads tabId via chrome.tabs.reload, awaits tab completion, and verifies .ql-editor mount. */
  static async reloadTabAndWaitForEditor(
    tabId,
    { chromeApi = globalThis.chrome, waitCompleteFn = null, runReadyFn = null, editorWaitMs = 15000, sleepFn = null } = {}
  ) {
    const id = Number(tabId);
    if (!Number.isInteger(id) || id <= 0 || typeof chromeApi?.tabs?.reload !== "function") {
      return { ok: false, reloaded: false, readyRes: null, error: "chrome.tabs.reload is unavailable." };
    }
    await new Promise((resolve, reject) => {
      try {
        const ret = chromeApi.tabs.reload(id, {}, () => {
          const err = chromeApi.runtime?.lastError?.message;
          if (err) reject(new Error(err)); else resolve();
        });
        if (ret && typeof ret.then === "function") ret.then(resolve, reject);
      } catch (err) {
        reject(err);
      }
    });
    if (typeof waitCompleteFn === "function") {
      await waitCompleteFn(id, chromeApi, editorWaitMs);
    } else if (typeof chromeApi?.tabs?.get === "function") {
      const slp = typeof sleepFn === "function" ? sleepFn : (ms) => new Promise((r) => setTimeout(r, ms));
      const start = Date.now();
      while (Date.now() - start < editorWaitMs) {
        try {
          const tab = await chromeApi.tabs.get(id);
          if (tab && tab.status === "complete") break;
        } catch (_) {}
        await slp(250);
      }
    }
    if (typeof runReadyFn === "function") {
      const readyRes = await runReadyFn(editorWaitMs);
      return {
        ok: Boolean(readyRes?.ok),
        reloaded: true,
        readyRes,
        error: readyRes?.ok ? "" : String(readyRes?.error || "Gemini .ql-editor not ready after reload."),
      };
    }
    return { ok: true, reloaded: true, readyRes: null, error: "" };
  }

  /** Waits for .ql-editor readiness and reloads tabId once if unmounted during a retry turn. */
  static async ensureEditorReadyWithReload(
    tabId,
    { runReadyFn, isRetry = false, chromeApi = globalThis.chrome, waitCompleteFn = null, editorWaitMs = 15000, sleepFn = null } = {}
  ) {
    const readyRes = typeof runReadyFn === "function" ? await runReadyFn(editorWaitMs) : { ok: true };
    if (readyRes?.ok || !isRetry || !SprintTabKeepAwake.isEditorUnmountedError(readyRes) || typeof chromeApi?.tabs?.reload !== "function") {
      return readyRes;
    }
    const rel = await SprintTabKeepAwake.reloadTabAndWaitForEditor(tabId, {
      chromeApi, waitCompleteFn, runReadyFn, editorWaitMs, sleepFn,
    });
    return {
      ...(rel.readyRes && typeof rel.readyRes === "object" ? rel.readyRes : {}),
      ok: Boolean(rel.ok),
      tabReloaded: Boolean(rel.reloaded),
      error: rel.ok ? "" : String(rel.error || readyRes?.error || "Gemini .ql-editor not ready after reload."),
    };
  }

  /** Runs MAIN-world attachment staging with CDP escalation, cold retry, and optional unmount reload. */
  static async stageWithColdEscalation(tabId, params = {}) {
    const res = await CdpTabKeepAwake.stageWithColdEscalation(tabId, params);
    const effChrome = params?.chromeApi || globalThis.chrome;
    if (
      res?.ok ||
      params?.reloadOnEditorUnmount !== true ||
      !SprintTabKeepAwake.isEditorUnmountedError(res) ||
      typeof effChrome?.tabs?.reload !== "function"
    ) {
      return res;
    }
    const rel = await SprintTabKeepAwake.reloadTabAndWaitForEditor(tabId, {
      chromeApi: effChrome,
      waitCompleteFn: params.waitCompleteFn,
      runReadyFn: params.runReadyFn,
      editorWaitMs: params.editorWaitMs ?? 15000,
      sleepFn: params.sleepFn,
    });
    if (!rel.ok) return { ...(res || {}), tabReloaded: Boolean(rel.reloaded), error: rel.error || res?.error };
    if (typeof params.onAfterReload === "function") await params.onAfterReload(rel);
    const retryRes = await CdpTabKeepAwake.stageWithColdEscalation(tabId, { ...params, reloadOnEditorUnmount: false });
    return retryRes && typeof retryRes === "object" ? { ...retryRes, tabReloaded: true } : retryRes;
  }

  /** Surfaces a visible GemX error toast via GEMX_SHOW_NOTICE or MAIN-world banner before debugger detach. */
  static async notifyStageErrorInTab(tabId, errText, params = {}) {
    return await CdpTabKeepAwake.notifyStageErrorInTab(tabId, errText, {
      brandLabel: "GemX",
      noticeType: "GEMX_SHOW_NOTICE",
      bannerId: "wmc-gemx-stage-error-banner",
      injectedAttr: "data-gemx-injected",
      ...params,
    });
  }
}
