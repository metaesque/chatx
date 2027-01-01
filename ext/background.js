/**
 * MV3 Service Worker ("type": "module") for gemx (v1.8.0).
 * Proxies hodo-serve routes, drives unthrottled background-tab sprint heartbeats,
 * coordinates cross-tab active-stream semaphore leases, and enforces verified
 * ?authuser=<email> account parity across new-tab handoffs.
 */

import { BackgroundMediaHydrator } from "../lib/javascript/mxy/chatx/BackgroundMediaHydrator.js";
import { ExtensionReloader } from "../lib/javascript/mxy/chatx/ExtensionReloader.js";
import { GemxConfig } from "../lib/javascript/mxy/chatx/GemxConfig.js";
import { HodoBridgeClient } from "../lib/javascript/mxy/chatx/HodoBridgeClient.js";
import { InteractivePickerFailOpenPolicy } from "../lib/javascript/mxy/chatx/InteractivePickerFailOpenPolicy.js";
import { KvGuardAutoArm } from "../lib/javascript/mxy/chatx/KvGuardAutoArm.js";
import { PortalFormBridgeRouter } from "../lib/javascript/mxy/chatx/PortalFormBridgeRouter.js";
import { QuotaMonitorService } from "../lib/javascript/mxy/chatx/QuotaMonitorService.js";
import { SprintAudioNotifier } from "../lib/javascript/mxy/chatx/SprintAudioNotifier.js";
import { SprintTabKeepAwake } from "../lib/javascript/mxy/chatx/SprintTabKeepAwake.js";
import { StagePayloadNormalizer } from "../lib/javascript/mxy/chatx/StagePayloadNormalizer.js";
import { StreamLockAutoPolicy } from "../lib/javascript/mxy/chatx/StreamLockAutoPolicy.js";
import { TabPaceIpcGuard } from "../lib/javascript/mxy/chatx/TabPaceIpcGuard.js";
import { TabPickerSeeder } from "../lib/javascript/mxy/chatx/TabPickerSeeder.js";
import { WarmupHandshakeHelper } from "../lib/javascript/mxy/chatx/WarmupHandshakeHelper.js";
import { WindowBoundsController } from "../lib/javascript/mxy/chatx/WindowBoundsController.js";
import { GeminiPageRuntime } from "../lib/javascript/mxy/core/chromex/GeminiPageRuntime.js";
import { SafeTabSpawner } from "../lib/javascript/mxy/core/chromex/SafeTabSpawner.js";
import { TabSidePanelRouter } from "../lib/javascript/mxy/core/chromex/TabSidePanelRouter.js";
import { WorkerTimer } from "../lib/javascript/mxy/core/chromex/WorkerTimer.js";

const GEMINI_ORIGIN = "https://gemini.google.com";
const DEFAULT_NEW_CHAT_URL = "https://gemini.google.com/app";

const VALID_PICKER_STATUS_CODES = new Set(Object.values(GemxConfig.PICKER_STATUS));
const TERMINAL_STREAM_PAGE_STATES = new Set([
  GemxConfig.PAGE_STATES.IDLE,
  GemxConfig.PAGE_STATES.COMPLETE,
  GemxConfig.PAGE_STATES.ERROR_QUOTA,
  GemxConfig.PAGE_STATES.ERROR_STREAM,
]);

const stageFilesInMainWorld = async function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt) return { ok: false, error: "__WMC_GEMINI_RUNTIME__ missing in MAIN world." };
  try {
    const specs = Array.isArray(payload?.fileSpecs) ? payload.fileSpecs : [], promptSnippet = String(payload?.promptSnippet || "");
    const rep = Boolean(payload?.replaceDraft), exp = String(payload?.expectedExistingPrompt || "");
    if (typeof rt.attachAndPopulateOrSendInMainWorld === "function") {
      const res = await rt.attachAndPopulateOrSendInMainWorld({ fileSpecs: specs, prompt: promptSnippet, shouldSend: false, replaceDraft: rep, expectedExistingPrompt: exp });
      return res && res.ok ? { ok: true, stagedCount: specs.length, appended: Boolean(res.appended) } : { ok: false, error: (res && res.error) || "Failed staging files in MAIN world." };
    }
    if (promptSnippet.trim()) await rt.injectPromptPreFillOnly(promptSnippet, { replaceDraft: rep, expectedExistingPrompt: exp });
    if (specs.length > 0) await rt.attachOrStageFiles(specs, { waitForUploadComplete: true, preservePromptText: promptSnippet });
    return { ok: true, stagedCount: specs.length };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
};

const injectRetryPromptInMainWorld = async function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt) return { ok: false, error: "__WMC_GEMINI_RUNTIME__ missing in MAIN world." };
  try {
    await rt.injectPromptPreFillOnly(String(payload?.promptText || ""), {
      replaceDraft: Boolean(payload?.replaceDraft),
      expectedExistingPrompt: String(payload?.expectedExistingPrompt || ""),
    });
    const ed = rt.getPromptEditor?.();
    if (ed && typeof ed.scrollIntoView === "function") ed.scrollIntoView({ behavior: "smooth", block: "center" });
    if (ed && typeof ed.focus === "function") ed.focus();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
};

const restoreDraftInMainWorld = async function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt || typeof rt.restoreLatestDraftInEditor !== "function") {
    return { ok: false, restored: false, error: "__WMC_GEMINI_RUNTIME__.restoreLatestDraftInEditor missing in MAIN world." };
  }
  try {
    const res = await rt.restoreLatestDraftInEditor(payload && typeof payload === "object" ? payload : {});
    const ed = rt.getPromptEditor?.();
    if (ed && typeof ed.scrollIntoView === "function") ed.scrollIntoView({ behavior: "smooth", block: "center" });
    if (ed && typeof ed.focus === "function") ed.focus();
    return res;
  } catch (err) {
    return { ok: false, restored: false, error: err && err.message ? err.message : String(err) };
  }
};

const inspectModeSummaryInMainWorld = async function () {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt) return { ok: false, summary: "" };
  const cands = Array.from(document.querySelectorAll(
    'bard-mode-switcher button, button[aria-label*="mode picker" i], [data-test-id*="mode-menu" i]'
  ));
  const labels = cands.filter((el) => rt.isVisibleRect(el)).map((el) => rt.getCleanElementLabel(el)).filter(Boolean);
  const promptText = rt.getEditorPlainText(rt.getPromptEditor());
  const pageState = typeof rt.getPageState === "function" ? rt.getPageState() : "IDLE";
  return { ok: true, summary: labels.join(" / ") || "none detected", promptText, pageState };
};

const ensureThinkingInMainWorld = Object.defineProperty(
  TabPickerSeeder.getMainWorldPickerRunner(),
  "name",
  { value: "ensureThinkingInMainWorld", configurable: true }
);

const triggerSendInMainWorld = async function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt || typeof rt.triggerCurrentPromptSend !== "function") {
    return {
      ok: false,
      error: "__WMC_GEMINI_RUNTIME__.triggerCurrentPromptSend missing in MAIN world.",
    };
  }
  try {
    if (
      payload &&
      payload.reattachMissing === true &&
      Array.isArray(payload.fileSpecs) &&
      payload.fileSpecs.length > 0 &&
      typeof rt.attachOrStageFiles === "function"
    ) {
      await rt.attachOrStageFiles(payload.fileSpecs, { waitForUploadComplete: true });
    }
    await rt.triggerCurrentPromptSend({
      stripGearTag: Boolean(payload && payload.stripGearTag),
    });
    return { ok: true, sent: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
};

const captureTurnBaselineInMainWorld = function () {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt || typeof rt.captureTurnBaseline !== "function") {
    return {
      ok: false,
      error: "__WMC_GEMINI_RUNTIME__.captureTurnBaseline missing in MAIN world.",
    };
  }
  return rt.captureTurnBaseline();
};

const pollTurnStreamInMainWorld = function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt || typeof rt.pollTurnStreamState !== "function") {
    return {
      ok: false,
      error: "__WMC_GEMINI_RUNTIME__.pollTurnStreamState missing in MAIN world.",
    };
  }
  const baseline = payload && payload.baseline ? payload.baseline : {};
  return rt.pollTurnStreamState(baseline);
};

const waitForEditorReadyInMainWorld = async function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt) return { ok: false, error: "__WMC_GEMINI_RUNTIME__ missing." };
  const maxWaitMs = payload && Number.isFinite(Number(payload.maxWaitMs)) ? Math.max(0, Number(payload.maxWaitMs)) : 15000;
  if (typeof rt.waitForEditorReady === "function") {
    return await rt.waitForEditorReady({ maxWaitMs, waitForUploadAffordance: Boolean(payload && payload.forUpload) });
  }
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const ed = rt.getPromptEditor();
    if (ed && rt.isVisibleRect(ed)) return { ok: true };
    await rt.sleep(200);
  }
  return { ok: false, error: "Timed out waiting for Gemini .ql-editor in new tab." };
};

const attachAndPopulateOrSendInMainWorld = async function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  if (!rt) return { ok: false, error: "__WMC_GEMINI_RUNTIME__ missing in MAIN world." };
  try {
    const specs = Array.isArray(payload?.fileSpecs) ? payload.fileSpecs : [], promptStr = String(payload?.prompt || "");
    const cleanSlate = Boolean(payload?.cleanSlate), clearChips = Boolean(cleanSlate || payload?.clearExistingChips);
    const shouldSend = Boolean(payload?.shouldSend && promptStr.trim()), wantSend = Boolean((payload?.intentToSend ?? shouldSend) && promptStr.trim());
    const isRelay = Boolean(payload?.isComposerRelay), exp = String(payload?.expectedExistingPrompt || "");
    const humanDraft = !cleanSlate && Boolean(rt.isHumanDraftInEditor?.(rt.getPromptEditor?.(), exp)), preDowngraded = Boolean(!cleanSlate && wantSend && isRelay && humanDraft);
    const rep = Boolean(cleanSlate || payload?.replaceDraft || (wantSend && !humanDraft && !payload?.appendBeforeSend));
    if (typeof rt.attachAndPopulateOrSendInMainWorld === "function") {
      const res = await rt.attachAndPopulateOrSendInMainWorld({
        fileSpecs: specs, prompt: promptStr, shouldSend: preDowngraded ? false : shouldSend,
        isComposerRelay: isRelay, replaceDraft: preDowngraded ? false : rep, expectedExistingPrompt: exp,
        ...(cleanSlate ? { cleanSlate: true } : {}), ...(clearChips ? { clearExistingChips: true } : {}),
        ...(payload?.clearWhenEmpty ? { clearWhenEmpty: true } : {}), ...(payload?.appendBeforeSend ? { appendBeforeSend: true } : {}),
        ...(payload?.queueAcrossBurstWindow ? { queueAcrossBurstWindow: true } : {}), ...(payload?.exclusiveClaim ? { exclusiveClaim: true } : {}),
        ...(payload?.claimId ? { claimId: String(payload.claimId) } : {}),
      });
      if (!res || !res.ok) return { ok: false, staged: false, promptPopulated: Boolean(res?.promptPopulated), error: (res && res.error) || "Failed staging payload in MAIN world." };
      const downgraded = Boolean(preDowngraded || res.downgradedFromSend);
      return {
        ok: true, staged: true, stagedCount: specs.length, promptPopulated: Boolean(res.promptPopulated),
        appended: Boolean(res.appended || preDowngraded), sent: Boolean(res.sent && !downgraded),
        ...(downgraded ? { downgradedFromSend: true, humanDraftPresent: true, warning: res.warning || "Unsent human draft detected in composer; appended prompt unsent instead of sending." } : {}),
      };
    }
    if (clearChips && (!humanDraft || !isRelay)) rt.clearComposerAttachmentChips?.();
    if (cleanSlate && typeof rt.clearPromptEditor === "function") await rt.clearPromptEditor(45000, { skipSnapshot: true });
    if (promptStr.trim().length > 0) await rt.injectPromptPreFillOnly(promptStr, { replaceDraft: preDowngraded ? false : rep, expectedExistingPrompt: exp });
    if (specs.length > 0) await rt.attachOrStageFiles(specs, { waitForUploadComplete: true, preservePromptText: promptStr });
    if (shouldSend && !preDowngraded) (specs.length > 0 && typeof rt.triggerCurrentPromptSend === "function") ? await rt.triggerCurrentPromptSend({ stripGearTag: false }) : await rt.injectPromptAndSend(promptStr);
    return {
      ok: true, staged: true, stagedCount: specs.length, promptPopulated: promptStr.trim().length > 0, sent: Boolean(shouldSend && !preDowngraded),
      ...(preDowngraded ? { appended: true, downgradedFromSend: true, humanDraftPresent: true, warning: "Unsent human draft detected in composer; appended prompt unsent instead of sending." } : {}),
    };
  } catch (err) { return { ok: false, error: err && err.message ? err.message : String(err) }; }
};

const extractAccountIdentityInMainWorld = function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  const urlOverride = payload && payload.url ? String(payload.url) : "";
  if (rt && typeof rt.extractVerifiedAccountIdentity === "function") {
    return {
      ok: true,
      identity: rt.extractVerifiedAccountIdentity(urlOverride),
    };
  }
  const addon = window.__WMC_GEMINI_PICKER_IDENTITY__;
  if (addon && typeof addon.extractVerifiedAccountIdentity === "function") {
    return {
      ok: true,
      identity: addon.extractVerifiedAccountIdentity(
        document,
        window,
        urlOverride || (window.location && window.location.href) || ""
      ),
    };
  }
  return {
    ok: false,
    identity: {
      verified: false,
      conflict: false,
      email: "",
      gaiaId: "",
      userIndex: null,
      authuserParam: "",
      sources: [],
    },
  };
};

const captureUiSnapshotInMainWorld = function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  const opts = payload && typeof payload === "object" ? payload : {};
  if (rt && typeof rt.serializeUiAnomalySnapshot === "function") {
    return {
      ok: true,
      snapshot: rt.serializeUiAnomalySnapshot(opts),
      pageState: typeof rt.getPageState === "function" ? rt.getPageState() : "IDLE",
    };
  }
  return {
    ok: false,
    error: "serializeUiAnomalySnapshot unavailable in MAIN world.",
  };
};

const captureIssueDiagnosticsInMainWorld = function (payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__;
  const opts = payload && typeof payload === "object" ? payload : {};
  const pageState =
    rt && typeof rt.getPageState === "function" ? rt.getPageState() : "IDLE";
  const snapshot =
    rt && typeof rt.serializeUiAnomalySnapshot === "function"
      ? rt.serializeUiAnomalySnapshot({
          reason: opts.reason || "issue_report",
          pageState,
        })
      : null;
  const flightEvents =
    rt && typeof rt.getFlightEvents === "function" ? rt.getFlightEvents() : [];
  const identity =
    rt && typeof rt.extractVerifiedAccountIdentity === "function"
      ? rt.extractVerifiedAccountIdentity("")
      : null;
  return {
    ok: true,
    pageState,
    uiSnapshot: snapshot,
    flightEvents,
    accountIdentity: identity,
  };
};

import { BackgroundComposerRelay } from "../lib/javascript/mxy/chatx/BackgroundComposerRelay.js";

import { BridgeSocketPool } from "../lib/javascript/mxy/chatx/BridgeSocketPool.js";

export const defaultBridgeSocketPool = new BridgeSocketPool();

/** Drives unthrottled periodic wake ticks from the MV3 service worker into registered sprint tabs. */
export class SprintHeartbeatRegistry {
  static ALARM_NAME = "wmc-gemx-sprint-heartbeat";
  static ALARM_PERIOD_MINUTES = 0.5;

  /** Initializes active sprint tab map, interval duration, chrome.alarms handle, and sleep/send hooks. */
  constructor(opts = {}) {
    this.intervalMs = Math.max(250, Number(opts.intervalMs) || GemxConfig.SPRINT.HEARTBEAT_INTERVAL_MS || 2500);
    this.sleepFn = typeof opts.sleepFn === "function" ? opts.sleepFn : daemonHeartbeatSleepMs;
    this.sendToTabFn = typeof opts.sendToTabFn === "function" ? opts.sendToTabFn : null;
    this.chromeApi = opts.chromeApi !== undefined ? opts.chromeApi : globalThis.chrome || null;
    this.tabKeepAwake = opts.tabKeepAwake || null;
    this.ipcGuard = opts.ipcGuard || null;
    this.alarmName = String(opts.alarmName || SprintHeartbeatRegistry.ALARM_NAME);
    this.tabs = new Map();
    this._loopRunning = false;
    this._alarmScheduled = false;
    this._tickSeq = 0;
  }

  /** Binds the MV3 chrome API handle used to schedule and clear backup heartbeat alarms. */
  bindChromeApi(chromeApi = globalThis.chrome) {
    this.chromeApi = chromeApi || null;
    this._syncAlarm();
    return this;
  }

  /** Registers or refreshes an active sprint tabId and starts the unthrottled + alarm heartbeat loops. */
  register(tabId, meta = {}) {
    if (tabId === undefined || tabId === null || typeof tabId === "boolean") return { ok: false, error: "Missing tabId for sprint heartbeat." };
    const pending = this._pendingMeta?.tabId === tabId ? this._pendingMeta.meta : null;
    this._pendingMeta = null;
    const src = pending ? { ...pending, ...meta } : meta, prev = this.tabs.get(tabId) || {}, now = Date.now();
    const url = String(src.url || prev.url || ""), slot = src.accountSlot ?? src.account_slot ?? prev.accountSlot;
    const yolo = src.yolo ?? src.yoloAutoStart ?? prev.yolo, autonomyMode = String(src.autonomyMode ?? src.autonomy_mode ?? prev.autonomyMode ?? ""), status = String(src.status ?? prev.status ?? "");
    if (src.explicitStart) (this.ipcGuard || TabPaceIpcGuard.getShared()).resetTab(tabId);
    this.tabs.set(tabId, {
      tabId, sprintId: String(src.sprintId || prev.sprintId || ""), chatScope: String(src.chatScope || prev.chatScope || ""),
      ...(url ? { url } : {}), ...(slot !== undefined ? { accountSlot: slot } : {}), ...(yolo !== undefined ? { yolo: Boolean(yolo) } : {}),
      ...(autonomyMode ? { autonomyMode } : {}), ...(status ? { status } : {}), registeredAt: prev.registeredAt || now, updatedAt: now,
    });
    this._syncAlarm();
    this._ensureLoop();
    this.onMutate?.();
    return { ok: true, tabId, activeSprintTabs: this.tabs.size, intervalMs: this.intervalMs };
  }

  /** Removes tabId from active sprint heartbeats and clears the backup alarm when zero tabs remain. */
  unregister(tabId) {
    const existed = this.tabs.delete(tabId);
    this.ipcGuard?.clearTab?.(tabId);
    this._syncAlarm();
    this.onMutate?.();
    return { ok: true, removed: existed, activeSprintTabs: this.tabs.size };
  }

  /** Returns true when tabId is currently registered for background sprint heartbeats. */
  has(tabId) { return this.tabs.has(tabId); }

  /** Returns shallow copies of all currently registered sprint heartbeat tab entries. */
  list() { return Array.from(this.tabs.values()).map((e) => ({ ...e })); }

  /** Dispatches one GEMX_SPRINT_HEARTBEAT_TICK wake message to every registered sprint tab. */
  async tickAll(chromeApi = this.chromeApi || globalThis.chrome) {
    if (this.tabs.size === 0) return { ticked: 0, evicted: [], paused: [] };
    const seq = ++this._tickSeq, now = Date.now(), evicted = [], paused = [];
    const guard = this.ipcGuard || TabPaceIpcGuard.getShared();
    let ticked = 0;
    for (const [tabId, entry] of Array.from(this.tabs.entries())) {
      if (guard.shouldSkipTick(tabId)) { paused.push(tabId); continue; }
      const ka = this.tabKeepAwake?.getTabStatus?.(tabId) || null;
      const msg = {
        type: GemxConfig.MSG.SPRINT_HEARTBEAT_TICK, tabId, sprintId: entry.sprintId, tickSeq: seq, ts: now,
        ...(ka ? { keepAwake: ka, screencastFramesAcked: Number(ka.screencastFramesAcked) || 0, lastScreencastFrameAt: ka.lastScreencastFrameAt ?? null } : {}),
      };
      try {
        if (this.sendToTabFn) {
          const out = await guard.breaker.runWithGuard(tabId, "sendMessage", () => this.sendToTabFn(tabId, msg), { chromeApi, keepAwake: this.tabKeepAwake });
          if (!out.ok) { if (out.timedOut || out.hung || out.inFlight) { paused.push(tabId); continue; } throw new Error(out.error || "sendToTabFn failed"); }
        } else {
          const out = await guard.tickHeartbeatTab(tabId, msg, { chromeApi, keepAwake: this.tabKeepAwake });
          if (out.paused) { paused.push(tabId); continue; }
          if (out.closed) { this.tabs.delete(tabId); evicted.push(tabId); continue; }
          if (!out.ok) continue;
        }
        ticked += 1;
      } catch (err) {
        if (/no tab with id|tab was closed/i.test(err?.message || String(err || ""))) { this.tabs.delete(tabId); evicted.push(tabId); }
      }
    }
    if (evicted.length > 0) this._syncAlarm();
    return { ticked, evicted, paused, seq };
  }

  /** Stops the heartbeat loop, clears all registered sprint tabs, and cancels any scheduled alarm. */
  dispose() {
    for (const tid of this.tabs.keys()) this.ipcGuard?.clearTab?.(tid);
    this.tabs.clear();
    this._loopRunning = false;
    this._syncAlarm();
  }

  _syncAlarm() {
    const alarmsApi = this.chromeApi?.alarms;
    if (this.tabs.size > 0) {
      if (!this._alarmScheduled && typeof alarmsApi?.create === "function") {
        this._alarmScheduled = true;
        try { alarmsApi.create(this.alarmName, { periodInMinutes: SprintHeartbeatRegistry.ALARM_PERIOD_MINUTES }); } catch (_) {}
      }
    } else if (this._alarmScheduled) {
      this._alarmScheduled = false;
      if (typeof alarmsApi?.clear === "function") { try { Promise.resolve(alarmsApi.clear(this.alarmName)).catch(() => {}); } catch (_) {} }
    }
  }

  _ensureLoop() {
    if (this._loopRunning || this.tabs.size === 0) return;
    this._loopRunning = true;
    const step = async () => {
      while (this._loopRunning && this.tabs.size > 0) {
        await this.sleepFn(this.intervalMs);
        if (!this._loopRunning || this.tabs.size === 0) break;
        await this.tickAll();
      }
      this._loopRunning = false;
    };
    step().catch(() => { this._loopRunning = false; });
  }
}

/** Coordinates FIFO cross-tab [HIGH] and [SPRINT] active-stream leases across Gemini tabs. */
export class CrossTabStreamSemaphore {
  /** Initializes maxConcurrentStreams, lease TTL, clock source, and disabled-by-default Stream Lock. */
  constructor(opts = {}) {
    this.maxConcurrentStreams = Math.max(1, Number(opts.maxConcurrentStreams) || GemxConfig.SPRINT.DEFAULT_MAX_CONCURRENT_STREAMS || 1);
    this.leaseTtlMs = Math.max(5000, Number(opts.leaseTtlMs) || GemxConfig.SPRINT.STREAM_LEASE_TTL_MS || 420000);
    this.nowFn = typeof opts.nowFn === "function" ? opts.nowFn : () => Date.now();
    this.activeLeases = new Map();
    this.waitQueue = [];
    this._autoPolicy = null;
    this._enabled = opts.enabled !== undefined ? Boolean(opts.enabled) : Boolean(GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE);
    if (opts.enabled === undefined && globalThis.chrome?.runtime?.id && globalThis.chrome?.storage?.local) {
      globalThis.chrome.storage.local.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
        const s = items?.[GemxConfig.STORAGE_KEY_SETTINGS];
        if (s && s.enableStreamSemaphore !== undefined) this.setEnabled(Boolean(s.enableStreamSemaphore), { userInitiated: false });
      });
      globalThis.chrome.storage.onChanged?.addListener?.((changes, area) => {
        const nv = area === "local" ? changes?.[GemxConfig.STORAGE_KEY_SETTINGS]?.newValue : null;
        if (nv && nv.enableStreamSemaphore !== undefined) this.setEnabled(Boolean(nv.enableStreamSemaphore), { userInitiated: true });
      });
    }
  }

  /** Returns true when cross-tab stream locking is currently active. */
  get enabled() {
    return Boolean(this._enabled);
  }

  /** Updates manual Stream Lock state while keeping any bound auto-policy synchronized. */
  set enabled(val) {
    this.setEnabled(Boolean(val));
  }

  _bindAutoPolicy(policy) {
    this._autoPolicy = policy || null;
    if (this._autoPolicy) {
      const self = this;
      this._autoPolicy.bindCollaborators({
        semaphore: {
          get enabled() { return Boolean(self._enabled); },
          setEnabled: (val) => self._setEffectiveEnabled(val),
          getStatus: (forTabId) => self._buildBaseStatus(forTabId),
        },
      });
    }
    return this._autoPolicy;
  }

  _setEffectiveEnabled(enabled) {
    this._enabled = Boolean(enabled);
    if (!this._enabled) {
      this.activeLeases.clear();
      while (this.waitQueue.length > 0) {
        const w = this.waitQueue.shift();
        w?.resolve?.({ ok: true, acquired: true, bypassed: true, waitedMs: 0, ...this.getStatus(w.tabId) });
      }
    }
    return this._enabled;
  }

  /** Updates maxConcurrentStreams and immediately wakes queued waiters if capacity increased. */
  setMaxConcurrentStreams(limit) {
    this.maxConcurrentStreams = Math.max(1, Number(limit) || 1);
    this._drainQueue();
    return this.maxConcurrentStreams;
  }

  /** Enables or disables cross-tab stream locking and drains waiting tabs when disabled. */
  setEnabled(enabled, opts = {}) {
    if (this._autoPolicy) {
      this._autoPolicy.setManualEnabled(Boolean(enabled), { userInitiated: opts.userInitiated !== false });
      return this._enabled;
    }
    return this._setEffectiveEnabled(enabled);
  }

  /** Evicts expired active leases exceeding leaseTtlMs and wakes eligible FIFO waiters. */
  pruneExpired() {
    const now = this.nowFn();
    const expiredTabs = [];
    for (const [tabId, lease] of Array.from(this.activeLeases.entries())) {
      if (now - lease.acquiredAt >= this.leaseTtlMs) {
        this.activeLeases.delete(tabId);
        expiredTabs.push(tabId);
      }
    }
    if (expiredTabs.length > 0) this._drainQueue();
    return expiredTabs;
  }

  /** Acquires a stream lease in FIFO order (or immediately when Stream Lock is disabled or forced). */
  async acquire(tabId, opts = {}) {
    if (tabId === undefined || tabId === null || typeof tabId === "boolean") {
      return { ok: false, acquired: false, error: "Missing tabId for stream slot." };
    }
    this._autoPolicy?.sync?.();
    if (!this._enabled) {
      return { ok: true, acquired: true, bypassed: true, reentrant: false, overridden: false, waitedMs: 0, ...this.getStatus(tabId) };
    }
    this.pruneExpired();
    const now = this.nowFn();
    const gear = String(opts.gear || "HIGH").toUpperCase();
    const kind = String(opts.kind || "prompt");
    const force = Boolean(opts.force);
    if (this.activeLeases.has(tabId)) {
      const existing = this.activeLeases.get(tabId);
      existing.updatedAt = now;
      existing.gear = gear;
      return { ok: true, acquired: true, reentrant: true, overridden: false, waitedMs: 0, ...this.getStatus(tabId) };
    }
    if (force || (this.activeLeases.size < this.maxConcurrentStreams && this.waitQueue.length === 0)) {
      this._removeWaiterOnly(tabId);
      this.activeLeases.set(tabId, { tabId, gear, kind, acquiredAt: now, updatedAt: now, overridden: force });
      return { ok: true, acquired: true, reentrant: false, overridden: force, waitedMs: 0, ...this.getStatus(tabId) };
    }
    if (opts.wait === false) {
      return { ok: true, acquired: false, queued: false, waitedMs: 0, ...this.getStatus(tabId) };
    }
    const existingWaiter = this.waitQueue.find((w) => w.tabId === tabId);
    if (existingWaiter) return await existingWaiter.promise;
    let resolveWaiter;
    const promise = new Promise((resolve) => { resolveWaiter = resolve; });
    this.waitQueue.push({ tabId, gear, kind, enqueuedAt: now, resolve: resolveWaiter, promise });
    return await promise;
  }

  /** Immediately grants a stream lease to tabId (1-click Send Now override), waking any pending acquire. */
  overrideNow(tabId, opts = {}) {
    if (tabId === undefined || tabId === null || typeof tabId === "boolean") {
      return { ok: false, acquired: false, error: "Missing tabId for stream override." };
    }
    const now = this.nowFn();
    const idx = this.waitQueue.findIndex((w) => w.tabId === tabId);
    const waiter = idx !== -1 ? this.waitQueue.splice(idx, 1)[0] : null;
    const gear = String(opts.gear || waiter?.gear || "HIGH").toUpperCase();
    const kind = String(opts.kind || waiter?.kind || "override");
    this.activeLeases.set(tabId, { tabId, gear, kind, acquiredAt: now, updatedAt: now, overridden: true });
    const waitedMs = waiter ? Math.max(0, now - waiter.enqueuedAt) : 0;
    const status = { ok: true, acquired: true, overridden: true, waitedMs, ...this.getStatus(tabId) };
    waiter?.resolve?.(status);
    return status;
  }

  /** Releases an active stream lease or queued waiter for tabId and wakes the next FIFO tab. */
  release(tabId, reason = "completed") {
    const hadActive = this.activeLeases.delete(tabId);
    const idx = this.waitQueue.findIndex((w) => w.tabId === tabId);
    let cancelledWaiter = false;
    if (idx !== -1) {
      const [removed] = this.waitQueue.splice(idx, 1);
      cancelledWaiter = true;
      const waitedMs = removed ? Math.max(0, this.nowFn() - removed.enqueuedAt) : 0;
      removed?.resolve?.({ ok: false, acquired: false, cancelled: true, reason, waitedMs, ...this.getStatus(tabId) });
    }
    this._drainQueue();
    return { ok: true, released: hadActive || cancelledWaiter, reason, ...this.getStatus(tabId) };
  }

  _buildBaseStatus(forTabId = null) {
    this.pruneExpired();
    const activeTabIds = Array.from(this.activeLeases.keys());
    const queuedTabIds = this.waitQueue.map((w) => w.tabId);
    const qIdx = forTabId !== null ? queuedTabIds.indexOf(forTabId) : -1;
    return {
      maxConcurrentStreams: this.maxConcurrentStreams, activeCount: activeTabIds.length, activeTabIds,
      queuedCount: queuedTabIds.length, queuedTabIds,
      holdsLease: forTabId !== null ? this.activeLeases.has(forTabId) : false,
      queuePosition: qIdx === -1 ? 0 : qIdx + 1,
    };
  }

  /** Returns current active lease holders, FIFO wait queue order, and tabId queue position. */
  getStatus(forTabId = null) {
    const base = this._buildBaseStatus(forTabId);
    if (!this._autoPolicy) return base;
    const v = this._autoPolicy.evaluate();
    return { ...base, enabled: this._enabled, autoEnabled: v.autoEnabled, manualEnabled: v.manualEnabled, triggeredSlots: v.triggeredSlots, reason: v.reason };
  }

  _removeWaiterOnly(tabId) {
    const idx = this.waitQueue.findIndex((w) => w.tabId === tabId);
    if (idx !== -1) this.waitQueue.splice(idx, 1);
  }

  _drainQueue() {
    this.pruneExpired();
    while (this.activeLeases.size < this.maxConcurrentStreams && this.waitQueue.length > 0) {
      const next = this.waitQueue.shift();
      const now = this.nowFn();
      this.activeLeases.set(next.tabId, { tabId: next.tabId, gear: next.gear, kind: next.kind, acquiredAt: now, updatedAt: now, overridden: false });
      const waitedMs = Math.max(0, now - next.enqueuedAt);
      next.resolve?.({ ok: true, acquired: true, reentrant: false, overridden: false, waitedMs, ...this.getStatus(next.tabId) });
    }
  }
}

export const defaultHeartbeatRegistry = new SprintHeartbeatRegistry();
export const defaultStreamSemaphore = new CrossTabStreamSemaphore();

/** Normalizes MAIN-world ensureThinkingLevelOnly output without coercing unverified UI into quotaDowngraded. */
export function normalizeThinkingSyncResult(rawRes = {}) {
  return TabPickerSeeder.normalizePickerResult(rawRes);
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

async function unthrottledSleepMs(ms) {
  const safeMs = Math.max(0, Number(ms) || 0);
  try {
    await WorkerTimer.sleep(safeMs);
  } catch (_) {
    await sleepMs(safeMs);
  }
}

async function daemonHeartbeatSleepMs(ms) {
  if (!globalThis.process?.versions?.node) return await unthrottledSleepMs(ms);
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, Number(ms) || 0));
    timer?.unref?.();
  });
}

async function waitForTabComplete(tabId, chromeApi = globalThis.chrome, timeoutMs = 20000) {
  if (!chromeApi || !chromeApi.tabs || typeof chromeApi.tabs.get !== "function") {
    return;
  }
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chromeApi.tabs.get(tabId);
      if (tab && tab.status === "complete") return;
    } catch (_) {}
    await sleepMs(250);
  }
}

async function extractTabAccountIdentitySafe(
  tabId,
  fallbackUrl = "",
  chromeApi = globalThis.chrome
) {
  if (!tabId || !chromeApi || !chromeApi.scripting) {
    return null;
  }
  try {
    const res = await GeminiPageRuntime.executeInMainWorld(
      tabId,
      extractAccountIdentityInMainWorld,
      { url: fallbackUrl },
      chromeApi.scripting
    );
    if (res && res.identity && typeof res.identity === "object") {
      return res.identity;
    }
  } catch (_) {}
  return null;
}

/** Derives a direct /u/<N>/app or ?authuser=<email> new-chat URL from verified sender identity. */
export async function resolveVerifiedNewChatUrl({
  senderTabId = null,
  senderUrl = "",
  explicitAccountEmail = "",
  chromeApi = globalThis.chrome,
}) {
  const cleanExplicit = String(explicitAccountEmail || "").trim().toLowerCase();
  const senderIdentity =
    cleanExplicit && cleanExplicit.includes("@")
      ? { verified: true, conflict: false, email: cleanExplicit, userIndex: null }
      : senderTabId
      ? await extractTabAccountIdentitySafe(senderTabId, senderUrl, chromeApi)
      : null;

  if (senderIdentity?.verified && !senderIdentity.conflict && Number.isInteger(senderIdentity.userIndex) && senderIdentity.userIndex >= 0) {
    return {
      newChatUrl: `${GEMINI_ORIGIN}/u/${senderIdentity.userIndex}/app`,
      expectedEmail: senderIdentity.email ? String(senderIdentity.email).toLowerCase() : "",
      senderIdentity,
    };
  }
  if (senderIdentity?.verified && !senderIdentity.conflict && senderIdentity.email) {
    return {
      newChatUrl: GeminiPageRuntime.buildAccountScopedGeminiUrl("/app", senderIdentity, senderUrl),
      expectedEmail: String(senderIdentity.email).toLowerCase(),
      senderIdentity,
    };
  }
  return {
    newChatUrl: TabSidePanelRouter.deriveAccountScopedUrl(senderUrl, GEMINI_ORIGIN, DEFAULT_NEW_CHAT_URL, "/app"),
    expectedEmail: "",
    senderIdentity,
  };
}

async function verifyTargetTabAccountParity(targetTabId, expectedEmail, chromeApi = globalThis.chrome) {
  const want = String(expectedEmail || "").trim().toLowerCase();
  if (!want) return { matched: true, actualEmail: "", targetIdentity: null };
  const targetIdentity = await extractTabAccountIdentitySafe(targetTabId, "", chromeApi);
  if (targetIdentity?.verified && !targetIdentity.conflict && targetIdentity.email) {
    const actual = String(targetIdentity.email).trim().toLowerCase();
    return { matched: actual === want, actualEmail: actual, targetIdentity };
  }
  return { matched: true, actualEmail: "", targetIdentity };
}

async function seedUploadRecordsInTab(tabId, fileSpecs, chainCount = 0, chromeApi = globalThis.chrome) {
  const slimSpecs = (fileSpecs || []).map((s) => ({
    name: s.name, uploadName: s.uploadName || s.name, safeName: s.safeName, rel_path: s.rel_path || null,
    bytes: s.bytes || 0, mtime: s.mtime || Date.now() / 1000, sha256_12: s.sha256_12 || null,
    manifest_files: Array.isArray(s.manifest_files) ? s.manifest_files : null, isActualUpload: true,
  }));
  return await BridgeSocketPool.seedTabWithRetry(
    tabId,
    { type: GemxConfig.MSG.SEED_UPLOAD_RECORDS, fileSpecs: slimSpecs, chainCount },
    { chromeApi, maxAttempts: 12, delayMs: 350, sleepFn: sleepMs }
  );
}

async function seedSprintStateInTab(tabId, seedSprintState, chromeApi = globalThis.chrome) {
  return await BridgeSocketPool.seedTabWithRetry(
    tabId,
    { type: GemxConfig.MSG.SEED_SPRINT_STATE, seedSprintState },
    { chromeApi, maxAttempts: 16, delayMs: 350, sleepFn: sleepMs }
  );
}

const RELOAD_TAB_NOTICE =
  "GemX extension context was reloaded — press Cmd+R (or Ctrl+R) on this Gemini tab to reconnect.";
const INVALIDATED_CTX_RE =
  /extension context invalidated|context invalidated|cannot access a chrome|orphaned content script/i;

/** Validates MV3 extension runtime and scripting availability before mutating Sprint or HUD state. */
export function verifyExtensionContextPreflight(chromeApi = globalThis.chrome, msg = null) {
  try {
    if (msg && msg.contextInvalidated === true) {
      return { ok: false, contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED", error: RELOAD_TAB_NOTICE };
    }
    if (!chromeApi || typeof chromeApi !== "object") {
      return { ok: false, contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED", error: RELOAD_TAB_NOTICE };
    }
    const rt = chromeApi.runtime;
    if (rt && (rt.invalidated === true || rt.id === "" || rt.id === null)) {
      return { ok: false, contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED", error: RELOAD_TAB_NOTICE };
    }
    const lastErrMsg = String(rt?.lastError?.message || "");
    if (lastErrMsg && INVALIDATED_CTX_RE.test(lastErrMsg)) {
      return { ok: false, contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED", error: RELOAD_TAB_NOTICE };
    }
    if (!chromeApi.scripting || typeof chromeApi.scripting.executeScript !== "function") {
      return { ok: false, contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED", error: RELOAD_TAB_NOTICE };
    }
    return { ok: true, contextInvalidated: false, statusCode: "OK", error: "" };
  } catch (_) {
    return { ok: false, contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED", error: RELOAD_TAB_NOTICE };
  }
}

/** Deduplicates outgoing fileSpecs in FIFO order by normalized Gemini safe upload filename. */
export function deduplicateStageFileSpecs(fileSpecs = []) {
  if (!Array.isArray(fileSpecs) || fileSpecs.length <= 1) {
    return Array.isArray(fileSpecs) ? fileSpecs.slice() : [];
  }
  const seenSafeNames = new Set();
  const out = [];
  for (const spec of fileSpecs) {
    if (!spec || typeof spec !== "object") continue;
    const rawName = spec.safeName || spec.uploadName || spec.name || "attachment.txt";
    const key = GeminiPageRuntime.toSafeUploadName(rawName).toLowerCase();
    if (seenSafeNames.has(key)) continue;
    seenSafeNames.add(key);
    out.push(spec);
  }
  return out;
}

const defaultSafeTabSpawner = new SafeTabSpawner({
  onWafTripped: () => {
    defaultHeartbeatRegistry?.dispose?.();
    defaultTabKeepAwake?.releaseAll?.("waf_cooldown").catch?.(() => {});
  },
});

function normalizeStageRuntimeFailure(err, tabId = null, extra = {}) {
  const raw = err && err.message ? err.message : String(err || "");
  if (SafeTabSpawner.isUnusualTrafficError(raw)) {
    const waf = defaultSafeTabSpawner.recordWafBlock(raw);
    return { ok: false, tabId, stagedCount: 0, sent: false, wafBlocked: true, statusCode: "GOOGLE_WAF_SORRY_BLOCK", quotaDowngraded: false, error: SafeTabSpawner.formatWafBlockMessage("redirected to /sorry/", waf.remainingMs), ...extra };
  }
  const formatted = HodoBridgeClient.formatRuntimeError(err);
  if (formatted.invalidated || INVALIDATED_CTX_RE.test(raw)) {
    return { ok: false, tabId, stagedCount: 0, sent: false, contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED", error: RELOAD_TAB_NOTICE, ...extra };
  }
  const domBusy = /still busy|EDITOR_BUSY/i.test(raw);
  return { ok: false, tabId, stagedCount: 0, sent: false, statusCode: domBusy ? GemxConfig.PICKER_STATUS.EDITOR_BUSY : (extra.statusCode || GemxConfig.PICKER_STATUS.VERIFIED), quotaDowngraded: false, error: raw || "Failed to execute Gemini tab operation.", ...extra };
}

export { SprintTabKeepAwake };
export const defaultTabKeepAwake = new SprintTabKeepAwake();

function _resolvePaceGuard(msg, opts, keepAwake, chromeApi) {
  const isNode = typeof process !== "undefined" && Boolean(process?.versions?.node);
  const exp = msg?.skipHumanPace ?? opts?.skipHumanPace, want = opts?.ipcGuard != null || opts?.humanPace === true || msg?.humanPace === true || exp === false;
  const skip = exp === true || msg?.humanPace === false || opts?.humanPace === false || (isNode && !want);
  const guard = opts?.ipcGuard || TabPaceIpcGuard.getShared({ chromeApi, keepAwake });
  const range = msg?.dwellRangeMs || opts?.dwellRangeMs;
  const dOpts = { skipHumanPace: skip, ...(range ? { dwellRangeMs: range } : {}), ...(opts?.paceOpts || {}) };
  return { guard, skip, range, stagePace: { ...(skip || exp !== undefined ? { skipHumanPace: skip } : {}), ...(range ? { dwellRangeMs: range } : {}) }, dwell: (ph) => guard.dwell(ph, dOpts) };
}

/** Stage prompt and files unsent, verify thinking gear, then submit turn. */
export async function executeStageAndSendRequest(msg, sender, chromeApi = globalThis.chrome, opts = {}) {
  const tabId = (sender && sender.tab && sender.tab.id) || (msg && msg.tabId) || null;
  if (!tabId) return { ok: false, sent: false, error: "Missing sender tabId." };
  const preflight = verifyExtensionContextPreflight(chromeApi, msg);
  if (!preflight.ok) return { ok: false, tabId, stagedCount: 0, sent: false, contextInvalidated: true, statusCode: preflight.statusCode, error: preflight.error };
  const semaphore = opts.streamSemaphore || defaultStreamSemaphore, heartbeats = opts.heartbeatRegistry || defaultHeartbeatRegistry, keepAwake = opts.tabKeepAwake || defaultTabKeepAwake;
  const pace = _resolvePaceGuard(msg, opts, keepAwake, chromeApi);
  const basePicker = TabPickerSeeder.resolvePickerRequest(msg), gear = basePicker.gear, fileSpecs = deduplicateStageFileSpecs(msg.fileSpecs), prompt = String(msg.prompt || "");
  const shouldSend = msg.shouldSend !== false && Boolean(prompt.trim()), isSprintDiscovery = Boolean(msg.startSprintDiscovery || msg.start_sprint_discovery), isRetry = Boolean(msg.reloadOnEditorUnmount || msg.isRetry || Number(msg.retryAttempt) > 0 || Number(msg.backoffMs) > 0);
  const editorWaitMs = Number.isFinite(Number(msg.editorReadyTimeoutMs)) ? Math.max(0, Number(msg.editorReadyTimeoutMs)) : 15000;
  const needsStreamLease = shouldSend && Boolean(msg.enforceStreamSemaphore === true && semaphore && semaphore.enabled) && (gear === "HIGH" || Boolean(msg.isSprintTurn));
  let leaseWaitedMs = 0;
  if (needsStreamLease) {
    const leaseRes = await semaphore.acquire(tabId, { gear, kind: msg.isSprintTurn ? "sprint" : "high", force: Boolean(msg.forceStreamOverride), wait: msg.waitForStreamSlot !== false });
    if (!leaseRes.acquired) return { ok: false, tabId, stagedCount: 0, sent: false, streamSlotBusy: true, semaphoreStatus: leaseRes, error: "Another Gemini tab is actively streaming." };
    leaseWaitedMs = Number(leaseRes.waitedMs) || 0;
  }
  const wasHeartbeatHeld = Boolean(heartbeats?.has?.(tabId)), wasKeepAwakeHeld = Boolean(keepAwake?.isHeld?.(tabId) || wasHeartbeatHeld);
  let stagedOk = false, sentOk = false;
  try {
    await TabPickerSeeder.preWakeDiscoveryTab(tabId, { keepAwake, heartbeats, chromeApi, registerHeartbeat: isSprintDiscovery, sprintId: String(msg.sprintId || msg.sprint_id || ""), chatScope: String(msg.chatScope || ""), reason: isSprintDiscovery ? "sprint_discovery" : "stage_and_send", explicitStart: Boolean(msg.explicitStart || isSprintDiscovery), armSleepBridge: true });
    const runReady = (ms) => GeminiPageRuntime.executeInMainWorld(tabId, waitForEditorReadyInMainWorld, { maxWaitMs: ms, forUpload: fileSpecs.length > 0 }, chromeApi.scripting);
    const readyRes = await SprintTabKeepAwake.ensureEditorReadyWithReload(tabId, { runReadyFn: runReady, isRetry, chromeApi, waitCompleteFn: waitForTabComplete, editorWaitMs, sleepFn: sleepMs });
    if (!readyRes || !readyRes.ok) return { ok: false, tabId, staged: false, stagedCount: 0, sent: false, leaseWaitedMs, error: String((readyRes && readyRes.error) || "Gemini composer editor not ready.").trim() };
    if (msg.isColdTab) await pace.dwell("cold_tab_ready");
    const { stageSpecs, slimSpecs } = await BackgroundMediaHydrator.prepareStageSpecs(fileSpecs, { ...opts, defaultSocketPool: defaultBridgeSocketPool });
    let prePicker = Boolean(msg.isColdTab) && stageSpecs.length > 0 ? await TabPickerSeeder.syncTabPicker(tabId, msg, chromeApi.scripting) : null;
    if (prePicker) await pace.dwell("picker_sync");
    const stagePayload = { ...StagePayloadNormalizer.buildStagePayload(msg, { flow: "stage", fileSpecs: stageSpecs, preserveHydratedBinary: true, prompt, shouldSend: false, intentToSend: shouldSend }), ...pace.stagePace };
    const stageRes = await SprintTabKeepAwake.stageWithColdEscalation(tabId, {
      runStageFn: () => GeminiPageRuntime.executeInMainWorld(tabId, attachAndPopulateOrSendInMainWorld, stagePayload, chromeApi.scripting),
      runReadyFn: (ms) => GeminiPageRuntime.executeInMainWorld(tabId, waitForEditorReadyInMainWorld, { maxWaitMs: ms, forUpload: true }, chromeApi.scripting),
      fileSpecs: stageSpecs, prompt, isColdTab: Boolean(msg.isColdTab), editorWaitMs, keepAwake, chromeApi, sleepFn: sleepMs, waitCompleteFn: waitForTabComplete, reloadOnEditorUnmount: isRetry, onAfterReload: prePicker ? async () => { prePicker = await TabPickerSeeder.syncTabPicker(tabId, msg, chromeApi.scripting); } : null, opts,
    });
    if (!stageRes || !stageRes.ok) {
      const domErr = String((stageRes && stageRes.error) || "").trim(), domBusy = /still busy/i.test(domErr), errFallback = domErr || "Failed to stage prompt in Gemini tab.";
      return { ok: false, tabId, staged: false, stagedCount: 0, sent: false, statusCode: domBusy ? GemxConfig.PICKER_STATUS.EDITOR_BUSY : GemxConfig.PICKER_STATUS.VERIFIED, pageState: domBusy ? GemxConfig.PAGE_STATES.STREAMING : GemxConfig.PAGE_STATES.IDLE, quotaDowngraded: false, logMsg: errFallback, leaseWaitedMs, error: errFallback };
    }
    stagedOk = true;
    if (Boolean(shouldSend && (stageRes.downgradedFromSend || stageRes.humanDraftPresent))) return { ok: true, tabId, staged: true, stagedCount: stageSpecs.length, appended: true, sent: false, downgradedFromSend: true, humanDraftPresent: true, warning: stageRes.warning || "Unsent human draft detected in composer; appended prompt unsent instead of sending.", statusCode: GemxConfig.PICKER_STATUS.VERIFIED, pageState: GemxConfig.PAGE_STATES.IDLE, quotaDowngraded: false, activeSummary: "", leaseWaitedMs };
    if (!prePicker && (shouldSend || stageSpecs.length > 0)) await pace.dwell("picker_sync");
    const { req: pickerReq, result: thinkRes } = prePicker || await TabPickerSeeder.syncTabPicker(tabId, msg, chromeApi.scripting);
    const pickerEval = thinkRes.verified ? null : InteractivePickerFailOpenPolicy.evaluateStageResult(pickerReq, thinkRes, msg);
    if (pickerEval && !pickerEval.failOpen) return { ok: false, tabId, staged: true, stagedCount: stageSpecs.length, sent: false, statusCode: pickerEval.statusCode, pageState: pickerEval.pageState, quotaDowngraded: pickerEval.quotaDowngraded, activeSummary: pickerEval.activeSummary, pillText: pickerEval.pillText, pillMounted: pickerEval.pillMounted, menuFound: pickerEval.menuFound, activeSlot: pickerEval.activeSlot, logMsg: pickerEval.logMsg, leaseWaitedMs, error: pickerEval.error };
    if (shouldSend) {
      await pace.dwell("send");
      const sendRes = await GeminiPageRuntime.executeInMainWorld(tabId, triggerSendInMainWorld, { stripGearTag: false, shouldSend: true, fileSpecs: slimSpecs, prompt, reattachMissing: false }, chromeApi.scripting);
      if (!sendRes || !sendRes.ok) { const sendErr = String((sendRes && sendRes.error) || "").trim(), errFallback = sendErr || "Failed to trigger Send in Gemini tab."; return { ok: false, tabId, staged: true, stagedCount: stageSpecs.length, sent: false, statusCode: /still busy/i.test(sendErr) ? GemxConfig.PICKER_STATUS.EDITOR_BUSY : thinkRes.statusCode, pageState: thinkRes.pageState, quotaDowngraded: false, activeSummary: thinkRes.activeSummary, logMsg: errFallback, leaseWaitedMs, error: errFallback }; }
      sentOk = true;
      if (needsStreamLease && typeof opts.onStreamLeaseAcquired === "function") opts.onStreamLeaseAcquired(tabId);
    }
    const foMeta = pickerEval?.failOpen ? { failOpenUnverified: true, pickerWarning: pickerEval.warning, warning: pickerEval.warning, pillText: pickerEval.pillText, pillMounted: pickerEval.pillMounted, menuFound: pickerEval.menuFound, activeSlot: pickerEval.activeSlot } : {};
    return { ok: true, tabId, staged: true, stagedCount: stageSpecs.length, sent: sentOk, statusCode: pickerEval?.failOpen ? thinkRes.statusCode : GemxConfig.PICKER_STATUS.VERIFIED, pageState: thinkRes.pageState, quotaDowngraded: false, activeSummary: thinkRes.activeSummary, ...foMeta, leaseWaitedMs };
  } catch (err) { return normalizeStageRuntimeFailure(err, tabId, { leaseWaitedMs }); } finally {
    if (needsStreamLease && semaphore && !sentOk) semaphore.release(tabId, "send_aborted");
    if (isSprintDiscovery && !stagedOk && !wasHeartbeatHeld) heartbeats?.unregister?.(tabId);
    if (!sentOk && !Boolean(heartbeats?.has?.(tabId) || (msg.isSprintTurn && sentOk)) && !wasKeepAwakeHeld) await keepAwake?.release?.(tabId, "stage_unsent", { chromeApi });
  }
}

async function _captureCurrentWindowBounds(chromeApi = globalThis.chrome) {
  const getCurrent = chromeApi?.windows?.getCurrent;
  if (typeof getCurrent !== "function") return { ok: false, windowBounds: null, error: "chrome.windows.getCurrent is unavailable." };
  const rawWin = await new Promise((resolve, reject) => {
    let settled = false;
    const done = (w) => {
      if (settled) return;
      settled = true;
      if (chromeApi?.runtime?.lastError) reject(new Error(chromeApi.runtime.lastError.message || "windows.getCurrent failed"));
      else resolve(w);
    };
    try {
      const p = getCurrent.length === 1 ? getCurrent(done) : getCurrent({}, done);
      if (p && typeof p.then === "function") p.then(done, reject);
    } catch (err) { reject(err); }
  });
  const windowBounds = SafeTabSpawner.sanitizeWindowBounds({ left: rawWin?.left, top: rawWin?.top, width: rawWin?.width, height: rawWin?.height });
  return windowBounds ? { ok: true, windowBounds, bounds: windowBounds } : { ok: false, windowBounds: null, error: "Current Chrome window bounds unavailable." };
}

async function _resolveNewChatWindowSpawnOpts(msg, chromeApi = globalThis.chrome) {
  const store = chromeApi?.storage?.local;
  const saved = store && typeof store.get === "function"
    ? await new Promise((resolve) => {
        let settled = false;
        const done = (res) => { if (!settled) { settled = true; resolve(res?.[WindowBoundsController.STORAGE_KEY] || null); } };
        try {
          const p = store.get([WindowBoundsController.STORAGE_KEY], done);
          if (p && typeof p.then === "function") p.then(done, () => done(null));
        } catch (_) { done(null); }
      })
    : null;
  const rawTarget = String(msg?.target || "").trim().toLowerCase();
  const hasExplicitMode = msg?.spawnMode !== undefined && msg?.spawnMode !== null && String(msg.spawnMode).trim() !== "";
  const spawnMode = rawTarget === "window"
    ? WindowBoundsController.MODE_RIGHT_DOCKED
    : (hasExplicitMode ? WindowBoundsController.normalizeSpawnMode(msg.spawnMode) : WindowBoundsController.normalizeSpawnMode(saved?.spawnMode));
  const wantWindow = spawnMode === WindowBoundsController.MODE_RIGHT_DOCKED;
  const windowBounds = SafeTabSpawner.sanitizeWindowBounds(msg?.windowBounds || msg?.bounds)
    || SafeTabSpawner.sanitizeWindowBounds(saved?.windowBounds || saved?.bounds);
  return { wantWindow, spawnMode, windowBounds: windowBounds || null, ...(wantWindow ? { target: "window" } : {}) };
}

function _buildAttachTabSpawnOpts(msg, sender, senderTabId, newChatUrl, chromeApi, opts = {}) {
  const isAutoAttach = Boolean(msg?.autoAttach || msg?.autonomous || msg?.yolo || msg?.isComposerRelay);
  const allowHumanOverride = Boolean(msg?.humanOverride === true && !isAutoAttach);
  const explicitEnforce = opts?.enforceRateLimit !== undefined ? opts.enforceRateLimit : msg?.enforceRateLimit;
  return {
    url: newChatUrl, scopeKey: `attach:${senderTabId || "new"}`, senderTab: sender?.tab || null,
    explicitWindowId: msg?.windowId ?? null, active: msg?.activeTab !== undefined ? Boolean(msg.activeTab) : true,
    ...(explicitEnforce !== undefined ? { enforceRateLimit: Boolean(explicitEnforce) } : {}),
    ...(isAutoAttach ? { autonomous: true } : {}), ...(allowHumanOverride ? { humanOverride: true } : {}), chromeApi,
  };
}

/** Execute current-tab or account-scoped new-tab/window ATTACH stage-and-send. */
export async function executeAttachWorkflowRequest(msg, sender, chromeApi = globalThis.chrome, opts = {}) {
  const target = String((msg && msg.target) || "new").trim().toLowerCase() === "current" ? "current" : "new";
  const preflight = verifyExtensionContextPreflight(chromeApi, msg);
  if (target === "new" && typeof chromeApi?.tabs?.create !== "function" && typeof chromeApi?.windows?.create !== "function") {
    return preflight.contextInvalidated && (!chromeApi || chromeApi.runtime?.invalidated || chromeApi.runtime?.id === "") ? { ok: false, sent: false, contextInvalidated: true, statusCode: preflight.statusCode, error: preflight.error } : { ok: false, error: "chrome.tabs.create is unavailable." };
  }
  if (!preflight.ok) return { ok: false, sent: false, contextInvalidated: true, statusCode: preflight.statusCode, error: preflight.error };
  const heartbeats = opts.heartbeatRegistry || defaultHeartbeatRegistry, keepAwake = opts.tabKeepAwake || defaultTabKeepAwake, spawner = opts.safeTabSpawner || defaultSafeTabSpawner;
  const wuPlan = target === "new" ? WarmupHandshakeHelper.buildWarmupLaunchPlan(msg) : null, effMsg = wuPlan?.shouldWarmup ? wuPlan.turn1Msg : msg, isWarmup = Boolean(wuPlan?.shouldWarmup);
  const pace = _resolvePaceGuard(effMsg, opts, keepAwake, chromeApi);
  const fileSpecs = deduplicateStageFileSpecs(effMsg.fileSpecs), prompt = String(effMsg.prompt || ""), shouldSend = Boolean(effMsg.shouldSend && prompt.trim()), chainCount = Math.max(0, Number(effMsg.chainCount) || 0);
  const editorWaitMs = Number.isFinite(Number(effMsg.editorReadyTimeoutMs)) ? Math.max(0, Number(effMsg.editorReadyTimeoutMs)) : 15000;
  const rawSeedDiscovery = isWarmup ? wuPlan.seedSprintState : (Boolean(effMsg.startSprintDiscovery || effMsg.start_sprint_discovery) && effMsg.seedDiscoveryState && typeof effMsg.seedDiscoveryState === "object" ? effMsg.seedDiscoveryState : null);
  const isSprintDiscovery = Boolean(isWarmup || effMsg.startSprintDiscovery || effMsg.start_sprint_discovery || rawSeedDiscovery);
  const discoverySprintId = String(rawSeedDiscovery?.seedManifest?.sprint_id || rawSeedDiscovery?.plan?.sprint_id || effMsg.sprintId || effMsg.sprint_id || "");
  const senderTabId = (sender && sender.tab && sender.tab.id) || msg.tabId || null, senderUrl = (sender && sender.tab && sender.tab.url) || msg.senderUrl || "";
  let targetTabId = senderTabId, openedNewTab = false, spawnedMeta = {}, expectedEmail = "", wasHeartbeatHeld = false, wasKeepAwakeHeld = false, keepDiscoveryAwake = false, sentOk = false, sprintDiscoverySeeded = false;
  const surfaceNewTabError = async (errText) => { if (openedNewTab && targetTabId) await SprintTabKeepAwake.notifyStageErrorInTab(targetTabId, errText, { fileSpecs, msg: effMsg, kind: "stage", chromeApi, sleepFn: sleepMs, opts }); };
  try {
    if (target === "new") {
      const resolvedAccount = await resolveVerifiedNewChatUrl({ senderTabId, senderUrl, explicitAccountEmail: msg.accountEmail || "", chromeApi });
      expectedEmail = resolvedAccount.expectedEmail;
      const { wantWindow: _ww, ...winFields } = await _resolveNewChatWindowSpawnOpts(msg, chromeApi);
      const spawnRes = await spawner.openGeminiTab({ ..._buildAttachTabSpawnOpts(msg, sender, senderTabId, resolvedAccount.newChatUrl, chromeApi, opts), ...winFields, ...StagePayloadNormalizer.extractBurstClaimOpts(msg) });
      if (!spawnRes.ok) return spawnRes;
      targetTabId = spawnRes.tabId; openedNewTab = true;
      if (spawnRes.spawnedWindow) spawnedMeta = { windowId: spawnRes.windowId ?? null, spawnedWindow: true };
      if (KvGuardAutoArm.shouldAutoArm(msg)) await KvGuardAutoArm.armPendingTab(chromeApi?.storage?.local, { tabId: targetTabId, chatScope: resolvedAccount.newChatUrl, reason: msg.presetId || msg.preset_id ? "quick_seed" : "mission_control" });
      await TabPickerSeeder.preWakeDiscoveryTab(targetTabId, { keepAwake, heartbeats, chromeApi, registerHeartbeat: isSprintDiscovery, sprintId: discoverySprintId, chatScope: "/app", reason: isSprintDiscovery ? "sprint_discovery" : "attach_new_tab", explicitStart: true, armSleepBridge: true, waitCompleteFn: waitForTabComplete, editorWaitMs });
      const wafCheck = await spawner.inspectTabForWaf(targetTabId, chromeApi);
      if (wafCheck.wafBlocked) return { ok: false, tabId: targetTabId, staged: false, sent: false, wafBlocked: true, statusCode: "GOOGLE_WAF_SORRY_BLOCK", error: wafCheck.error };
    } else if (!targetTabId) { return { ok: false, error: "Missing sender tabId for current-tab [ATTACH]." }; } else {
      wasHeartbeatHeld = Boolean(heartbeats?.has?.(targetTabId)); wasKeepAwakeHeld = Boolean(keepAwake?.isHeld?.(targetTabId) || wasHeartbeatHeld);
      await TabPickerSeeder.preWakeDiscoveryTab(targetTabId, { keepAwake, heartbeats, chromeApi, registerHeartbeat: isSprintDiscovery, sprintId: discoverySprintId, chatScope: String(msg.chatScope || ""), reason: isSprintDiscovery ? "sprint_discovery" : "attach_current_tab", explicitStart: Boolean(msg.explicitStart || isSprintDiscovery), armSleepBridge: true });
    }
    const readyRes = await GeminiPageRuntime.executeInMainWorld(targetTabId, waitForEditorReadyInMainWorld, { maxWaitMs: editorWaitMs, forUpload: fileSpecs.length > 0 }, chromeApi.scripting);
    if (!readyRes || !readyRes.ok) { const rErr = (readyRes && readyRes.error) || "New Gemini tab editor not ready."; await surfaceNewTabError(rErr); return { ok: false, tabId: targetTabId, staged: false, sent: false, error: rErr }; }
    if (target === "new") await pace.dwell("cold_tab_ready");
    const { stageSpecs, slimSpecs } = await BackgroundMediaHydrator.prepareStageSpecs(fileSpecs, { ...opts, defaultSocketPool: defaultBridgeSocketPool });
    if (target === "new" && (slimSpecs.length > 0 || chainCount > 0)) await seedUploadRecordsInTab(targetTabId, slimSpecs, chainCount, chromeApi);
    let prePicker = target === "new" && stageSpecs.length > 0 ? await TabPickerSeeder.syncTabPicker(targetTabId, effMsg, chromeApi.scripting, { seedState: rawSeedDiscovery }) : null;
    if (prePicker) await pace.dwell("picker_sync");
    const stagePayload = { ...StagePayloadNormalizer.buildStagePayload(effMsg, { flow: "attach", target, fileSpecs: stageSpecs, preserveHydratedBinary: true, prompt, shouldSend: false, intentToSend: shouldSend }), ...pace.stagePace };
    const stageRes = await SprintTabKeepAwake.stageWithColdEscalation(targetTabId, {
      runStageFn: () => GeminiPageRuntime.executeInMainWorld(targetTabId, attachAndPopulateOrSendInMainWorld, stagePayload, chromeApi.scripting),
      runReadyFn: (ms) => GeminiPageRuntime.executeInMainWorld(targetTabId, waitForEditorReadyInMainWorld, { maxWaitMs: ms, forUpload: true }, chromeApi.scripting),
      fileSpecs: stageSpecs, prompt, isColdTab: target === "new", editorWaitMs, keepAwake, chromeApi, sleepFn: sleepMs, waitCompleteFn: waitForTabComplete, reloadOnEditorUnmount: Boolean(effMsg.reloadOnEditorUnmount || effMsg.isRetry || Number(effMsg.retryAttempt) > 0), onAfterReload: prePicker ? async () => { prePicker = await TabPickerSeeder.syncTabPicker(targetTabId, effMsg, chromeApi.scripting, { seedState: rawSeedDiscovery }); } : null, opts,
    });
    if (!stageRes || !stageRes.ok) { const domErr = String((stageRes && stageRes.error) || "").trim(), errOut = domErr || "Failed to stage [ATTACH] payload in Gemini tab."; await surfaceNewTabError(errOut); return { ok: false, tabId: targetTabId, staged: false, stagedCount: 0, sent: false, statusCode: /still busy/i.test(domErr) ? GemxConfig.PICKER_STATUS.EDITOR_BUSY : GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false, error: errOut }; }
    const accountParity = target === "new" && expectedEmail ? await verifyTargetTabAccountParity(targetTabId, expectedEmail, chromeApi) : { matched: true, actualEmail: "" };
    if (!prePicker && (shouldSend || target === "new")) await pace.dwell("picker_sync");
    const { req: pickerReq, result: thinkRes } = prePicker || await TabPickerSeeder.syncTabPicker(targetTabId, effMsg, chromeApi.scripting, { seedState: rawSeedDiscovery });
    const evalReq = target === "current" && !effMsg.model && !effMsg.targetModel && !effMsg.allowFamilySwitch && !effMsg.allow_family_switch ? { ...pickerReq, model: "", allowFamilySwitch: false } : pickerReq;
    const pickerEval = thinkRes.verified ? null : InteractivePickerFailOpenPolicy.evaluateStageResult(evalReq, thinkRes, { ...effMsg, target });
    if (target === "current" && thinkRes.statusCode === GemxConfig.PICKER_STATUS.EDITOR_BUSY) return { ok: false, tabId: targetTabId, staged: true, stagedCount: stageSpecs.length, sent: false, statusCode: pickerEval.statusCode, pageState: pickerEval.pageState, quotaDowngraded: false, activeSummary: pickerEval.activeSummary, pillText: pickerEval.pillText, pillMounted: pickerEval.pillMounted, menuFound: pickerEval.menuFound, activeSlot: pickerEval.activeSlot, logMsg: pickerEval.logMsg, error: pickerEval.error };
    const baseline = rawSeedDiscovery ? await GeminiPageRuntime.executeInMainWorld(targetTabId, captureTurnBaselineInMainWorld, {}, chromeApi.scripting, { ipcBreaker: pace.guard.breaker }).catch(() => ({ userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: Date.now() })) : null;
    if (shouldSend && (thinkRes.verified || pickerEval?.failOpen) && accountParity.matched) {
      await pace.dwell("send");
      const sendRes = await GeminiPageRuntime.executeInMainWorld(targetTabId, triggerSendInMainWorld, { stripGearTag: false, shouldSend: true, fileSpecs: slimSpecs, prompt, reattachMissing: false }, chromeApi.scripting);
      if (!sendRes || !sendRes.ok) { const sErr = (sendRes && sendRes.error) || "Failed to send [ATTACH] payload in Gemini tab."; await surfaceNewTabError(sErr); return { ok: false, tabId: targetTabId, staged: true, stagedCount: stageSpecs.length, sent: false, statusCode: thinkRes.statusCode, pageState: thinkRes.pageState, quotaDowngraded: false, error: sErr }; }
      sentOk = true;
    }
    if (rawSeedDiscovery) {
      const seedPrompt = prompt || String(rawSeedDiscovery.seedPrompt || rawSeedDiscovery.handoffPrompt || ""), seedFileSpecs = slimSpecs.length > 0 ? slimSpecs : deduplicateStageFileSpecs(rawSeedDiscovery.seedFileSpecs || []);
      await seedSprintStateInTab(targetTabId, { ...rawSeedDiscovery, seedPrompt, seedFileSpecs, ...(pickerReq.model ? { model: pickerReq.model } : {}), ...(pickerReq.tier ? { tier: pickerReq.tier } : {}), staged: true, sent: sentOk, accountMismatch: !accountParity.matched, expectedEmail: expectedEmail || null, actualEmail: accountParity.actualEmail || null, statusCode: thinkRes.statusCode, pageState: thinkRes.pageState, quotaDowngraded: thinkRes.quotaDowngraded, activeSummary: thinkRes.activeSummary, logMsg: thinkRes.logMsg, baseline }, chromeApi);
      sprintDiscoverySeeded = true;
    }
    keepDiscoveryAwake = Boolean(isSprintDiscovery && sentOk);
    if (!accountParity.matched) return { ok: false, tabId: targetTabId, ...spawnedMeta, staged: true, stagedCount: stageSpecs.length, sent: false, sprintDiscoverySeeded, accountMismatch: true, expectedEmail, actualEmail: accountParity.actualEmail, statusCode: thinkRes.statusCode, pageState: thinkRes.pageState, quotaDowngraded: false, error: `Account mismatch in new Gemini tab: expected ${expectedEmail}, found ${accountParity.actualEmail}. Prompt staged unsent.` };
    if (pickerEval && !pickerEval.failOpen) return { ok: false, tabId: targetTabId, ...spawnedMeta, staged: true, stagedCount: stageSpecs.length, sent: false, sprintDiscoverySeeded, statusCode: pickerEval.statusCode, pageState: pickerEval.pageState, quotaDowngraded: pickerEval.quotaDowngraded, activeSummary: pickerEval.activeSummary, pillText: pickerEval.pillText, pillMounted: pickerEval.pillMounted, menuFound: pickerEval.menuFound, activeSlot: pickerEval.activeSlot, logMsg: pickerEval.logMsg, error: pickerEval.error };
    const foMeta = pickerEval?.failOpen ? { failOpenUnverified: true, pickerWarning: pickerEval.warning, warning: pickerEval.warning, pillText: pickerEval.pillText, pillMounted: pickerEval.pillMounted, menuFound: pickerEval.menuFound, activeSlot: pickerEval.activeSlot } : {};
    return { ok: true, tabId: targetTabId, ...spawnedMeta, staged: true, stagedCount: stageSpecs.length, sent: sentOk, sprintDiscoverySeeded, ...(isWarmup ? { warmUpPerformed: sentOk, warmupTurn1: true } : {}), expectedEmail: expectedEmail || null, statusCode: pickerEval?.failOpen ? thinkRes.statusCode : GemxConfig.PICKER_STATUS.VERIFIED, pageState: thinkRes.pageState, quotaDowngraded: false, activeSummary: thinkRes.activeSummary, ...foMeta };
  } catch (err) {
    const norm = normalizeStageRuntimeFailure(err, targetTabId); if (!norm.wafBlocked) await surfaceNewTabError(norm.error || "Unexpected new-tab stage error."); return norm;
  } finally {
    if (targetTabId && isSprintDiscovery && !keepDiscoveryAwake && !wasHeartbeatHeld) heartbeats?.unregister?.(targetTabId);
    if (targetTabId && !sentOk && !keepDiscoveryAwake && !Boolean(heartbeats?.has?.(targetTabId)) && !wasKeepAwakeHeld) await keepAwake?.release?.(targetTabId, "attach_stage_only", { chromeApi });
  }
}

/** Open verified Gemini tab or right-docked window, stage sprint or seed, and submit. */
export async function executeSprintHandoffRequest(msg, sender, chromeApi = globalThis.chrome, opts = {}) {
  const preflight = verifyExtensionContextPreflight(chromeApi, msg);
  if (typeof chromeApi?.tabs?.create !== "function" && typeof chromeApi?.windows?.create !== "function") {
    return preflight.contextInvalidated && (!chromeApi || chromeApi.runtime?.invalidated || chromeApi.runtime?.id === "") ? { ok: false, sent: false, contextInvalidated: true, statusCode: preflight.statusCode, error: preflight.error } : { ok: false, error: "chrome.tabs.create is unavailable." };
  }
  if (!preflight.ok) return { ok: false, sent: false, contextInvalidated: true, statusCode: preflight.statusCode, error: preflight.error };
  const heartbeats = opts.heartbeatRegistry || defaultHeartbeatRegistry, keepAwake = opts.tabKeepAwake || defaultTabKeepAwake, spawner = opts.safeTabSpawner || defaultSafeTabSpawner;
  const pace = _resolvePaceGuard(msg, opts, keepAwake, chromeApi);
  const fileSpecs = deduplicateStageFileSpecs(msg.fileSpecs), prompt = String(msg.prompt || ""), shouldSend = msg.shouldSend !== false && Boolean(prompt.trim());
  const editorWaitMs = Number.isFinite(Number(msg.editorReadyTimeoutMs)) ? Math.max(0, Number(msg.editorReadyTimeoutMs)) : 15000;
  const rawSeedSprintState = msg.seedSprintState && typeof msg.seedSprintState === "object" ? msg.seedSprintState : (msg.seedDiscoveryState && typeof msg.seedDiscoveryState === "object" ? msg.seedDiscoveryState : null);
  const basePicker = TabPickerSeeder.resolvePickerRequest(msg, rawSeedSprintState);
  const senderTabId = (sender && sender.tab && sender.tab.id) || msg.tabId || null, senderUrl = (sender && sender.tab && sender.tab.url) || msg.senderUrl || "";
  let targetTabId = null, spawnedMeta = {}, sentOk = false, expectedEmail = "", seededHandoff = false, stageSpecs = fileSpecs, slimSpecs = fileSpecs;
  const surfaceHandoffError = async (errText) => { if (targetTabId) await SprintTabKeepAwake.notifyStageErrorInTab(targetTabId, errText, { fileSpecs: slimSpecs, msg, kind: "handoff", chromeApi, sleepFn: sleepMs, opts }); };
  const seedTabOnce = async (ctx = {}) => {
    if (seededHandoff || !targetTabId || !rawSeedSprintState) return false;
    seededHandoff = true;
    return Boolean((await TabPickerSeeder.seedHandoffState(targetTabId, rawSeedSprintState, { prompt, fileSpecs: slimSpecs, pickerReq: basePicker, expectedEmail, ...ctx }, (tid, st) => seedSprintStateInTab(tid, st, chromeApi))).seeded);
  };
  try {
    const resolvedAccount = await resolveVerifiedNewChatUrl({ senderTabId, senderUrl, explicitAccountEmail: msg.accountEmail || "", chromeApi });
    expectedEmail = resolvedAccount.expectedEmail;
    const sprintSlug = rawSeedSprintState?.plan?.sprint_id || rawSeedSprintState?.seedManifest?.sprint_id || msg.sprintId || senderTabId || "handoff";
    const { wantWindow: _ww, ...winFields } = await _resolveNewChatWindowSpawnOpts(msg, chromeApi);
    const spawnRes = await spawner.openGeminiTab({ url: resolvedAccount.newChatUrl, scopeKey: `handoff:${sprintSlug}`, senderTab: sender?.tab || null, explicitWindowId: msg.windowId ?? null, active: msg.activeTab !== undefined ? Boolean(msg.activeTab) : true, ...winFields, ...StagePayloadNormalizer.extractBurstClaimOpts(msg), chromeApi });
    if (!spawnRes.ok) return spawnRes;
    targetTabId = spawnRes.tabId;
    if (spawnRes.spawnedWindow) spawnedMeta = { windowId: spawnRes.windowId ?? null, spawnedWindow: true };
    if (KvGuardAutoArm.shouldAutoArm(msg)) await KvGuardAutoArm.armPendingTab(chromeApi?.storage?.local, { tabId: targetTabId, chatScope: resolvedAccount.newChatUrl, reason: msg.presetId || msg.preset_id ? "quick_seed" : "mission_control" });
    await TabPickerSeeder.preWakeDiscoveryTab(targetTabId, { keepAwake, heartbeats, chromeApi, registerHeartbeat: true, sprintId: String(sprintSlug), chatScope: "/app", reason: "sprint_handoff", explicitStart: true, armSleepBridge: true, waitCompleteFn: waitForTabComplete, editorWaitMs });
    const wafCheck = await spawner.inspectTabForWaf(targetTabId, chromeApi);
    if (wafCheck.wafBlocked) return { ok: false, tabId: targetTabId, staged: false, sent: false, wafBlocked: true, statusCode: "GOOGLE_WAF_SORRY_BLOCK", error: wafCheck.error };
    const readyRes = await GeminiPageRuntime.executeInMainWorld(targetTabId, waitForEditorReadyInMainWorld, { maxWaitMs: editorWaitMs, forUpload: fileSpecs.length > 0 }, chromeApi.scripting);
    if (!readyRes || !readyRes.ok) { const rErr = (readyRes && readyRes.error) || "New Gemini tab editor not ready."; await surfaceHandoffError(rErr); await seedTabOnce({ staged: false, sent: false, stageError: rErr }); return { ok: false, tabId: targetTabId, staged: false, sent: false, sprintSeeded: seededHandoff, error: rErr }; }
    await pace.dwell("cold_tab_ready");
    ({ stageSpecs, slimSpecs } = await BackgroundMediaHydrator.prepareStageSpecs(fileSpecs, { ...opts, defaultSocketPool: defaultBridgeSocketPool }));
    if (slimSpecs.length > 0) await seedUploadRecordsInTab(targetTabId, slimSpecs, 0, chromeApi);
    let prePicker = stageSpecs.length > 0 ? await TabPickerSeeder.syncTabPicker(targetTabId, msg, chromeApi.scripting, { seedState: rawSeedSprintState }) : null;
    if (prePicker) await pace.dwell("picker_sync");
    const stagePayload = { ...StagePayloadNormalizer.buildStagePayload(msg, { flow: "handoff", target: "new", fileSpecs: stageSpecs, preserveHydratedBinary: true, prompt, shouldSend: false, intentToSend: shouldSend }), ...pace.stagePace };
    const stageRes = await SprintTabKeepAwake.stageWithColdEscalation(targetTabId, {
      runStageFn: () => GeminiPageRuntime.executeInMainWorld(targetTabId, attachAndPopulateOrSendInMainWorld, stagePayload, chromeApi.scripting),
      runReadyFn: (ms) => GeminiPageRuntime.executeInMainWorld(targetTabId, waitForEditorReadyInMainWorld, { maxWaitMs: ms, forUpload: true }, chromeApi.scripting),
      fileSpecs: stageSpecs, prompt, isColdTab: true, editorWaitMs, keepAwake, chromeApi, sleepFn: sleepMs, waitCompleteFn: waitForTabComplete, reloadOnEditorUnmount: Boolean(msg.reloadOnEditorUnmount || msg.isRetry || Number(msg.retryAttempt) > 0), onAfterReload: prePicker ? async () => { prePicker = await TabPickerSeeder.syncTabPicker(targetTabId, msg, chromeApi.scripting, { seedState: rawSeedSprintState }); } : null, opts,
    });
    if (!stageRes || !stageRes.ok) { const domErr = String((stageRes && stageRes.error) || "").trim(), errOut = domErr || "Failed to stage sprint handoff in new tab.", stCode = /still busy/i.test(domErr) ? GemxConfig.PICKER_STATUS.EDITOR_BUSY : GemxConfig.PICKER_STATUS.VERIFIED; await surfaceHandoffError(errOut); await seedTabOnce({ staged: false, sent: false, stageError: errOut, statusCode: stCode }); return { ok: false, tabId: targetTabId, staged: false, stagedCount: 0, sent: false, sprintSeeded: seededHandoff, statusCode: stCode, quotaDowngraded: false, error: errOut }; }
    const accountParity = expectedEmail ? await verifyTargetTabAccountParity(targetTabId, expectedEmail, chromeApi) : { matched: true, actualEmail: "" };
    if (!prePicker) await pace.dwell("picker_sync");
    const { req: pickerReq, result: thinkRes } = prePicker || await TabPickerSeeder.syncTabPicker(targetTabId, msg, chromeApi.scripting, { seedState: rawSeedSprintState });
    const baseline = await GeminiPageRuntime.executeInMainWorld(targetTabId, captureTurnBaselineInMainWorld, {}, chromeApi.scripting, { ipcBreaker: pace.guard.breaker }).catch(() => ({ userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: Date.now() }));
    if (shouldSend && thinkRes.verified && accountParity.matched) {
      await pace.dwell("send");
      const sendRes = await GeminiPageRuntime.executeInMainWorld(targetTabId, triggerSendInMainWorld, { stripGearTag: false, shouldSend: true, fileSpecs: slimSpecs, prompt, reattachMissing: false }, chromeApi.scripting);
      if (!sendRes || !sendRes.ok) { const sErr = (sendRes && sendRes.error) || "Failed to send sprint handoff in new tab."; await surfaceHandoffError(sErr); await seedTabOnce({ staged: true, sent: false, stageError: sErr, pickerReq, thinkRes, accountMismatch: false, baseline }); return { ok: false, tabId: targetTabId, staged: true, stagedCount: stageSpecs.length, sent: false, sprintSeeded: seededHandoff, statusCode: thinkRes.statusCode, pageState: thinkRes.pageState, quotaDowngraded: false, error: sErr }; }
      sentOk = true;
    }
    const postErr = !accountParity.matched ? `Account mismatch in sprint handoff tab: expected ${expectedEmail}, found ${accountParity.actualEmail}. Sprint staged unsent.` : (!thinkRes.verified ? (thinkRes.logMsg || `Could not verify thinking effort [${pickerReq.gear}] in new tab.`) : "");
    await seedTabOnce({ staged: true, sent: sentOk, stageError: postErr, pickerReq, thinkRes, accountMismatch: !accountParity.matched, actualEmail: accountParity.actualEmail || null, baseline });
    if (!accountParity.matched) return { ok: false, tabId: targetTabId, ...spawnedMeta, staged: true, stagedCount: stageSpecs.length, sent: false, sprintSeeded: seededHandoff, accountMismatch: true, expectedEmail, actualEmail: accountParity.actualEmail, statusCode: thinkRes.statusCode, pageState: thinkRes.pageState, quotaDowngraded: false, error: postErr };
    if (!thinkRes.verified) return { ok: false, tabId: targetTabId, ...spawnedMeta, staged: true, stagedCount: stageSpecs.length, sent: false, sprintSeeded: seededHandoff, statusCode: thinkRes.statusCode, pageState: thinkRes.pageState, quotaDowngraded: thinkRes.quotaDowngraded, activeSummary: thinkRes.activeSummary, logMsg: thinkRes.logMsg, error: postErr };
    return { ok: true, tabId: targetTabId, ...spawnedMeta, staged: true, stagedCount: stageSpecs.length, sent: sentOk, sprintSeeded: seededHandoff, expectedEmail: expectedEmail || null, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, pageState: thinkRes.pageState, quotaDowngraded: false, activeSummary: thinkRes.activeSummary };
  } catch (err) {
    const norm = normalizeStageRuntimeFailure(err, targetTabId);
    if (!norm.wafBlocked) { await surfaceHandoffError(norm.error || "Unexpected sprint handoff error."); await seedTabOnce({ staged: false, sent: false, stageError: norm.error || "Unexpected sprint handoff error.", statusCode: norm.statusCode }); }
    return norm;
  } finally {
    if (targetTabId && !sentOk) { heartbeats?.unregister?.(targetTabId); await keepAwake?.release?.(targetTabId, "handoff_unsent", { chromeApi }); }
  }
}

function _bindBackgroundMessageRouter({
  chromeApi, heartbeats, semaphore, keepAwake, spawner, composerRelay, socketPool, leaseBridge, quotaMonitor, sleepFn, fetchFn, watchLeaseUntilDomIdle,
}) {
  const errStr = (err) => (INVALIDATED_CTX_RE.test(String(err?.message || err)) ? RELOAD_TAB_NOTICE : String(err?.message || err));
  chromeApi.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;
    const senderTabId = sender?.tab?.id || msg.tabId || null;
    const replyAsync = (p, extra = {}) => { Promise.resolve(p).then(sendResponse).catch((e) => sendResponse({ ok: false, ...extra, error: errStr(e) })); return true; };
    if (msg.contextInvalidated === true || chromeApi?.runtime?.invalidated === true || chromeApi?.runtime?.id === "") {
      sendResponse({ ok: false, tabId: senderTabId, sent: false, contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED", error: RELOAD_TAB_NOTICE });
      return false;
    }
    const qHandled = quotaMonitor?.handleMessage?.(msg, sender, sendResponse);
    if (qHandled?.handled) return Boolean(qHandled.async);
    if (msg.type === GemxConfig.MSG.GET_SENDER_TAB_CONTEXT) {
      const sUrl = sender?.tab?.url || "";
      if (senderTabId !== null) {
        composerRelay.recordTabActivity?.(senderTabId, sUrl, Boolean(sender?.tab?.active));
        quotaMonitor?.recordTabSlot?.(senderTabId, sUrl);
        quotaMonitor?.syncPeriodicAlarm?.().catch(() => {});
        if (chromeApi?.scripting?.executeScript) Promise.resolve(chromeApi.scripting.executeScript({ target: { tabId: senderTabId }, world: "MAIN", func: GeminiPageRuntime.getMainWorldSleepBootstrap() })).catch(() => {});
      }
      sendResponse({ ok: true, tabId: senderTabId, sessionId: senderTabId !== null ? `gemx:${senderTabId}` : null, url: sUrl });
      return false;
    }
    if (msg.type === GemxConfig.MSG.FOCUS_TAB || msg.type === "GEMX_FOCUS_TAB") return replyAsync(composerRelay.focusTab(msg.tabId ?? senderTabId, { focusWindow: msg.focusWindow !== false }));
    if (msg.type === GemxConfig.MSG.CAPTURE_WINDOW_BOUNDS) return replyAsync(_captureCurrentWindowBounds(chromeApi));
    if (msg.type === GemxConfig.MSG_SET_STREAM_SEMAPHORE) { sendResponse({ ok: true, enabled: semaphore.setEnabled(Boolean(msg.enabled)), ...semaphore.getStatus(senderTabId) }); return false; }
    if (msg.type === GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT) {
      const regRes = heartbeats.register(senderTabId, { sprintId: msg.sprintId, chatScope: msg.chatScope });
      quotaMonitor?.syncPeriodicAlarm?.().catch(() => {});
      Promise.resolve(keepAwake?.acquire?.(senderTabId, { chromeApi, sprintId: msg.sprintId || "", explicitStart: Boolean(msg.explicitStart), reason: msg.reason || "heartbeat_register" })).catch(() => {});
      sendResponse(regRes); return false;
    }
    if (msg.type === GemxConfig.MSG.UNREGISTER_SPRINT_HEARTBEAT) {
      const unregRes = heartbeats.unregister(senderTabId);
      quotaMonitor?.syncPeriodicAlarm?.().catch(() => {});
      Promise.resolve(keepAwake?.release?.(senderTabId, msg.reason || "heartbeat_unregister", { chromeApi })).catch(() => {});
      sendResponse(unregRes); return false;
    }
    if (msg.type === SprintTabKeepAwake.MSG_SYNC || msg.type === GemxConfig.MSG?.SYNC_TAB_KEEP_AWAKE) {
      const wantActive = Boolean(msg.active);
      if (senderTabId !== null) (wantActive ? heartbeats.register(senderTabId, { sprintId: msg.sprintId || "", chatScope: msg.chatScope || "" }) : heartbeats.unregister(senderTabId));
      quotaMonitor?.syncPeriodicAlarm?.().catch(() => {});
      return replyAsync(keepAwake.syncActive(senderTabId, wantActive, { chromeApi, explicitStart: Boolean(msg.explicitStart), reason: msg.reason || "sync_msg", sprintId: msg.sprintId || "" }));
    }
    if (msg.type === GemxConfig.MSG.GET_STREAM_SEMAPHORE_STATUS) { sendResponse({ ok: true, enabled: semaphore.enabled, ...semaphore.getStatus(senderTabId) }); return false; }
    if (msg.type === GemxConfig.MSG.ACQUIRE_STREAM_SLOT) {
      return replyAsync(semaphore.acquire(senderTabId, { gear: msg.gear || "HIGH", kind: msg.kind || "manual", wait: msg.wait !== false, force: Boolean(msg.force) }).then((res) => {
        if (res?.acquired && !res.bypassed) watchLeaseUntilDomIdle(senderTabId);
        return { ok: true, ...res };
      }));
    }
    if (msg.type === GemxConfig.MSG.OVERRIDE_STREAM_SLOT) {
      const ovRes = semaphore.overrideNow(senderTabId, { gear: msg.gear || "HIGH", kind: msg.kind || "override" });
      if (ovRes?.acquired && semaphore.enabled) watchLeaseUntilDomIdle(senderTabId);
      sendResponse({ ok: true, ...ovRes }); return false;
    }
    if (msg.type === GemxConfig.MSG.RELEASE_STREAM_SLOT) { sendResponse({ ok: true, released: semaphore.release(senderTabId, msg.reason || "explicit") }); return false; }
    if (msg.type === GemxConfig.MSG.SLEEP_MS) return replyAsync(sleepFn(msg.ms).then(() => ({ ok: true })));
    if (msg.type === GemxConfig.MSG.BRIDGE_REQUEST) { socketPool.relayBridgeMessage(msg, errStr, fetchFn).then(sendResponse); return true; }
    if (msg.type === GemxConfig.MSG.EXTRACT_ACCOUNT_IDENTITY) return replyAsync(extractTabAccountIdentitySafe(senderTabId, sender?.tab?.url || msg.fallbackUrl || "", chromeApi).then((identity) => ({ ok: true, identity })));
    const runMw = (fn, payload, noTabErr, mapRes = null, onErr = null) => {
      if (!senderTabId) { sendResponse({ ok: false, error: noTabErr }); return false; }
      const pf = verifyExtensionContextPreflight(chromeApi, msg);
      if (!pf.ok) { sendResponse({ ok: false, contextInvalidated: true, statusCode: pf.statusCode, error: pf.error }); return false; }
      GeminiPageRuntime.executeInMainWorld(senderTabId, fn, payload, chromeApi.scripting)
        .then((res) => sendResponse(mapRes ? mapRes(res) : res))
        .catch((e) => sendResponse(onErr ? onErr(e) : { ok: false, contextInvalidated: INVALIDATED_CTX_RE.test(String(e?.message || e)), error: errStr(e) }));
      return true;
    };
    if (msg.type === GemxConfig.MSG.CAPTURE_UI_SNAPSHOT) return runMw(captureUiSnapshotInMainWorld, { reason: msg.reason || "hud_snap_ui", maxBytes: msg.maxBytes || 8192 }, "No active Gemini tab ID for UI snapshot.");
    if (msg.type === GemxConfig.MSG.CAPTURE_ISSUE_DIAGNOSTICS) return runMw(captureIssueDiagnosticsInMainWorld, { reason: msg.reason || "report_issue" }, "No active Gemini tab ID for issue diagnostics.", (res) => {
      const ka = keepAwake?.getTabStatus?.(senderTabId) || null;
      return res && typeof res === "object" && ka ? { ...res, keepAwake: ka, screencastFramesAcked: Number(ka.screencastFramesAcked) || 0, lastScreencastFrameAt: ka.lastScreencastFrameAt ?? null } : res;
    });
    if (msg.type === GemxConfig.MSG.STAGE_FILES_IN_TAB) {
      if (!senderTabId) { sendResponse({ ok: false, error: "No active Gemini tab ID." }); return false; }
      const pf = verifyExtensionContextPreflight(chromeApi, msg);
      if (!pf.ok) { sendResponse({ ok: false, contextInvalidated: true, statusCode: pf.statusCode, error: pf.error }); return false; }
      return replyAsync(BackgroundMediaHydrator.prepareStageSpecs(deduplicateStageFileSpecs(msg.fileSpecs), { bridgeClient: leaseBridge, defaultSocketPool: socketPool, fetchFn }).then(({ stageSpecs }) => GeminiPageRuntime.executeInMainWorld(senderTabId, stageFilesInMainWorld, { fileSpecs: stageSpecs, promptSnippet: msg.promptSnippet || "", ...(msg.replaceDraft ? { replaceDraft: true } : {}), ...(msg.expectedExistingPrompt ? { expectedExistingPrompt: String(msg.expectedExistingPrompt) } : {}) }, chromeApi.scripting)));
    }
    if (msg.type === GemxConfig.MSG.INJECT_PROMPT_IN_TAB) return runMw(injectRetryPromptInMainWorld, { promptText: msg.promptText || "", ...(msg.replaceDraft ? { replaceDraft: true } : {}), ...(msg.expectedExistingPrompt ? { expectedExistingPrompt: String(msg.expectedExistingPrompt) } : {}) }, "No active Gemini tab ID.");
    if (msg.type === GemxConfig.MSG?.RESTORE_DRAFT_IN_TAB || msg.type === "GEMX_RESTORE_DRAFT_IN_TAB") return runMw(restoreDraftInMainWorld, Number.isInteger(msg.slotIndex) ? { slotIndex: msg.slotIndex } : {}, "No active Gemini tab ID.");
    if (msg.type === GemxConfig.MSG.INSPECT_MODE_IN_TAB) return runMw(inspectModeSummaryInMainWorld, {}, "No active Gemini tab ID.");
    if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) return runMw(ensureThinkingInMainWorld, { targetLevel: msg.targetLevel || "NONE" }, "No active Gemini tab ID.", normalizeThinkingSyncResult, (e) => ({ verified: false, statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, quotaDowngraded: false, error: errStr(e) }));
    if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) return runMw(triggerSendInMainWorld, { stripGearTag: Boolean(msg.stripGearTag) }, "No active Gemini tab ID.", null, (e) => ({ ok: false, sent: false, error: errStr(e) }));
    if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return runMw(captureTurnBaselineInMainWorld, {}, "No active Gemini tab ID.", (res) => (res && res.ok === false ? res : { ok: true, baseline: res }));
    if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) return runMw(pollTurnStreamInMainWorld, { baseline: msg.baseline || {} }, "No active Gemini tab ID.", (res) => {
      quotaMonitor?.observeTabPageState?.(senderTabId, res?.pageState, sender?.tab?.url || "");
      if (res && TERMINAL_STREAM_PAGE_STATES.has(res.pageState)) semaphore.release(senderTabId, `poll_${res.pageState}`);
      return res;
    });
    const spawnCtx = { heartbeatRegistry: heartbeats, tabKeepAwake: keepAwake, safeTabSpawner: spawner, bridgeClient: leaseBridge, socketPool, fetchFn };
    if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) return replyAsync(executeStageAndSendRequest(msg, sender, chromeApi, { streamSemaphore: semaphore, ...spawnCtx, onStreamLeaseAcquired: watchLeaseUntilDomIdle }), { sent: false });
    if (msg.type === GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW) return replyAsync(executeAttachWorkflowRequest(msg, sender, chromeApi, spawnCtx));
    if (msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF || msg.type === GemxConfig.MSG.LAUNCH_SEED_SPRINT) return replyAsync(executeSprintHandoffRequest(msg, sender, chromeApi, spawnCtx));
    return false;
  });
}

/** Install MV3 message, socket pool, notifications, alarms, portal form, and quota hooks. */
export function installBackgroundListeners(chromeApi = globalThis.chrome, opts = {}) {
  try { Promise.resolve(chromeApi?.storage?.session?.setAccessLevel?.({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" })).catch(() => {}); } catch (_) {}
  const heartbeats = opts.heartbeatRegistry || defaultHeartbeatRegistry, keepAwake = opts.tabKeepAwake || defaultTabKeepAwake;
  const ipcGuard = opts.ipcGuard || TabPaceIpcGuard.getShared({ chromeApi, keepAwake });
  heartbeats.bindChromeApi?.(chromeApi); keepAwake?.bindChromeApi?.(chromeApi);
  if (keepAwake && heartbeats) heartbeats.tabKeepAwake = keepAwake;
  if (heartbeats) heartbeats.ipcGuard = ipcGuard;
  const semaphore = opts.streamSemaphore || defaultStreamSemaphore, socketPool = opts.socketPool || defaultBridgeSocketPool, spawner = opts.safeTabSpawner || defaultSafeTabSpawner;
  const sleepFn = typeof opts.sleepFn === "function" ? opts.sleepFn : unthrottledSleepMs;
  const idleGraceMs = opts.idlePollGraceMs !== undefined ? Math.max(0, Number(opts.idlePollGraceMs) || 0) : 2000;
  const idleIntervalMs = opts.idlePollIntervalMs !== undefined ? Math.max(10, Number(opts.idlePollIntervalMs) || 10) : 1500;
  const watchedLeaseTabs = new Set(), keepalivePortName = GemxConfig.KEEPALIVE_PORT_NAME || GemxConfig.SPRINT?.KEEPALIVE_PORT_NAME || "wmc-gemx-sprint-keepalive";
  const baseUrl = opts.bridgeBaseUrl || GemxConfig.BRIDGE.DEFAULT_URL, fetchFn = opts.fetchFn || globalThis.fetch;
  const leaseBridge = opts.bridgeClient || socketPool.createPooledBridgeClient({ baseUrl, fetchFn });
  const initManual = semaphore._autoPolicy ? Boolean(semaphore._autoPolicy.manualEnabled) : Boolean(semaphore.enabled);
  const streamLockPolicy = opts.streamLockPolicy || new StreamLockAutoPolicy({ manualEnabled: initManual });
  const quotaMonitor = opts.quotaMonitor || new QuotaMonitorService({ chromeApi, heartbeatRegistry: heartbeats, safeTabSpawner: spawner, streamLockPolicy, streamSemaphore: semaphore, bridgeBaseUrl: baseUrl, fetchFn });
  Object.assign(quotaMonitor, { streamLockPolicy, streamSemaphore: semaphore });
  semaphore._bindAutoPolicy?.(streamLockPolicy); streamLockPolicy.bindCollaborators({ quotaMonitor, heartbeatRegistry: heartbeats });
  heartbeats.onMutate = () => quotaMonitor._syncStreamLockPolicy?.();
  heartbeats._rawDispose = heartbeats._rawDispose || heartbeats.dispose.bind(heartbeats);
  heartbeats.dispose = () => { const r = heartbeats._rawDispose(); heartbeats.onMutate?.(); return r; };
  streamLockPolicy.sync(); quotaMonitor.bindChromeApi?.(chromeApi, { attachAlarmListener: false });
  if (opts.enableQuotaMonitor !== false) quotaMonitor.initialize?.().catch?.(() => {});
  const watchLeaseUntilDomIdle = (tabId) => {
    if (!tabId || !semaphore?.enabled || watchedLeaseTabs.has(tabId) || typeof chromeApi?.scripting?.executeScript !== "function") return;
    watchedLeaseTabs.add(tabId);
    (async () => {
      try {
        if (idleGraceMs > 0) await sleepFn(idleGraceMs);
        while (semaphore.enabled && semaphore.getStatus(tabId).holdsLease) {
          await sleepFn(idleIntervalMs);
          if (!semaphore.enabled || !semaphore.getStatus(tabId).holdsLease || ipcGuard.shouldSkipTick(tabId)) break;
          const res = await GeminiPageRuntime.executeInMainWorld(tabId, inspectModeSummaryInMainWorld, {}, chromeApi.scripting, { ipcBreaker: ipcGuard.breaker });
          if (res?.ok && TERMINAL_STREAM_PAGE_STATES.has(res.pageState)) { semaphore.release(tabId, "dom_idle_" + String(res.pageState)); break; }
        }
      } catch (err) {
        if (err?.timedOut || err?.hung || /no tab with id|tab was closed|cannot access/i.test(err?.message || String(err || ""))) semaphore.release(tabId, "tab_unreachable");
      } finally { watchedLeaseTabs.delete(tabId); }
    })().catch(() => watchedLeaseTabs.delete(tabId));
  };
  const stageCtx = { streamSemaphore: semaphore, heartbeatRegistry: heartbeats, tabKeepAwake: keepAwake, ipcGuard, bridgeClient: leaseBridge, socketPool, fetchFn, onStreamLeaseAcquired: watchLeaseUntilDomIdle };
  const tabSpawnCtx = { heartbeatRegistry: heartbeats, tabKeepAwake: keepAwake, ipcGuard, safeTabSpawner: spawner, bridgeClient: leaseBridge, socketPool, fetchFn };
  const stageAndSendFn = (m, s, c) => executeStageAndSendRequest(m, s, c, stageCtx);
  const executeAttachFn = (m, s, c) => executeAttachWorkflowRequest(m, s, c, tabSpawnCtx);
  const composerRelay = opts.composerRelay || new BackgroundComposerRelay({
    chromeApi, bridgeClient: leaseBridge, pollIntervalMs: opts.composerPollIntervalMs || BackgroundComposerRelay.DEFAULT_POLL_INTERVAL_MS,
    stageAndSendFn, executeAttachFn, executeSprintHandoffFn: (m, s, c) => executeSprintHandoffRequest(m, s, c, tabSpawnCtx), seedUploadRecordsFn: seedUploadRecordsInTab,
  });
  composerRelay.bindChromeApi?.(chromeApi);
  if (opts.enableComposerRelay !== false) composerRelay.start();
  const portalFormRouter = opts.portalFormRouter || new PortalFormBridgeRouter({ chromeApi, stageAndSendFn, executeAttachFn });
  portalFormRouter.install?.(chromeApi);
  let poolAlarmFn = null;
  const hasOnAlarm = typeof chromeApi?.alarms?.onAlarm?.addListener === "function";
  const poolChromeApi = hasOnAlarm ? { ...chromeApi, alarms: { ...chromeApi.alarms, onAlarm: { ...chromeApi.alarms.onAlarm, addListener: (fn) => { poolAlarmFn = fn; } } } } : chromeApi;
  BridgeSocketPool.bindLifecycleListeners({ chromeApi: poolChromeApi, keepalivePortName, heartbeats, keepAwake, semaphore, leaseBridge, ipcGuard });
  if (hasOnAlarm) chromeApi.alarms.onAlarm.addListener((alarm) => {
    const p1 = poolAlarmFn ? poolAlarmFn(alarm) : undefined, p2 = quotaMonitor ? quotaMonitor.handleAlarm(alarm).catch(() => {}) : undefined;
    return p1 !== undefined ? p1 : p2;
  });
  const onMsg = chromeApi?.runtime?.onMessage;
  if (typeof onMsg?.addListener === "function") {
    let routerFn = null;
    const origAdd = onMsg.addListener;
    onMsg.addListener = (fn) => { routerFn = fn; };
    try { _bindBackgroundMessageRouter({ chromeApi, heartbeats, semaphore, keepAwake, spawner, composerRelay, socketPool, leaseBridge, quotaMonitor, sleepFn, fetchFn, watchLeaseUntilDomIdle }); }
    finally { onMsg.addListener = origAdd; }
    if (routerFn) origAdd.call(onMsg, (msg, sender, sendResponse) => {
      const tId = sender?.tab?.id ?? msg?.tabId;
      if (tId !== undefined && sender?.tab?.url?.startsWith("https://gemini.google.com")) quotaMonitor.recordTabSlot(tId, sender.tab.url);
      if (msg?.type === GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT && tId !== undefined) heartbeats._pendingMeta = { tabId: tId, meta: { ...msg, url: sender?.tab?.url || msg.url || "" } };
      const extRes = ExtensionReloader.handleBackgroundMessage(msg, sender, sendResponse, { chromeApi, semaphore, quotaMonitor })
        ?? SprintAudioNotifier.handleBackgroundMessage(msg, sender, sendResponse, chromeApi, composerRelay)
        ?? portalFormRouter.handleBackgroundMessage?.(msg, sender, sendResponse);
      if (extRes !== null && extRes !== undefined) return extRes;
      return routerFn(msg, sender, sendResponse);
    });
  }
  return { heartbeats, semaphore, keepAwake, ipcGuard, composerRelay, socketPool, quotaMonitor, streamLockPolicy, portalFormRouter, extensionReloader: ExtensionReloader };
}

if (globalThis.chrome && chrome.runtime && chrome.runtime.onMessage) {
  installBackgroundListeners(globalThis.chrome);
}
