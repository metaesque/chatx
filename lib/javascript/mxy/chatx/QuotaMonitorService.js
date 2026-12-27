/**
 * Single-leader MV3 service-worker Gemini /u/{N}/usage quota monitor and bridge syncer.
 */

import { GeminiUsageScraper } from "../core/chromex/GeminiUsageScraper.js";
import { SafeTabSpawner } from "../core/chromex/SafeTabSpawner.js";
import { ThinkingIdleGuard } from "../core/chromex/ThinkingIdleGuard.js";
import { GemxConfig } from "./GemxConfig.js";
import { HodoBridgeClient } from "./HodoBridgeClient.js";

const GEMINI_TAB_QUERY_URL = "https://gemini.google.com/*";
const ROLLOVER_ALARM_RE = /^([a-z0-9_-]+-)rollover-(5h|wk)-u(\d+)$/i;
const ACTIVE_GEN_STATES = new Set([
  GemxConfig.PAGE_STATES.SUBMITTED_PRE_MOUNT,
  GemxConfig.PAGE_STATES.THINKING,
  GemxConfig.PAGE_STATES.STREAMING,
]);
const SETTLED_GEN_STATES = new Set([
  GemxConfig.PAGE_STATES.COMPLETE,
  GemxConfig.PAGE_STATES.IDLE,
  GemxConfig.PAGE_STATES.ERROR_QUOTA,
  GemxConfig.PAGE_STATES.ERROR_QUOTA_TIER,
  GemxConfig.PAGE_STATES.ERROR_RATE_BURST,
  GemxConfig.PAGE_STATES.ERROR_UPLOAD_SESSION,
  GemxConfig.PAGE_STATES.ERROR_STREAM,
]);

function _callChromeAsync(invoker) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };
    try {
      const maybePromise = invoker(finish);
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(finish, () => finish(undefined));
      } else if (invoker.length === 0) {
        finish(maybePromise);
      }
    } catch (_) {
      finish(undefined);
    }
  });
}

/** Coordinates single-leader per-account /u/{N}/usage polling, alarms, and bridge sync. */
export class QuotaMonitorService {
  /** Initializes per-account quota caches, timing thresholds, and injectable seams. */
  constructor(opts = {}) {
    this.chromeApi = opts.chromeApi || globalThis.chrome || null;
    this.heartbeatRegistry = opts.heartbeatRegistry || null;
    this.safeTabSpawner = opts.safeTabSpawner || null;
    this.streamLockPolicy = opts.streamLockPolicy || null;
    this.streamSemaphore = opts.streamSemaphore || null;
    this.bridgeBaseUrl = opts.bridgeBaseUrl || GemxConfig.BRIDGE.DEFAULT_URL;
    const rawFetch = opts.fetchFn || globalThis.fetch;
    this.fetchFn = typeof rawFetch === "function" ? ThinkingIdleGuard.bindHostCallable(rawFetch, globalThis) : null;
    this.bridgeSyncFn = typeof opts.bridgeSyncFn === "function" ? opts.bridgeSyncFn : null;
    this.domFallbackScraper = typeof opts.domFallbackScraper === "function" ? opts.domFallbackScraper : null;
    this.enableOffscreenFallback = opts.enableOffscreenFallback !== false;
    this.offscreenDocumentPath = String(opts.offscreenDocumentPath || "ext/usage_offscreen.html");
    this.domFallbackTimeoutMs =
      opts.domFallbackTimeoutMs !== undefined
        ? Math.max(500, Number(opts.domFallbackTimeoutMs) || 8000)
        : 8000;
    this.nowFn = typeof opts.nowFn === "function" ? opts.nowFn : () => Date.now();
    this.setTimerFn = ThinkingIdleGuard.bindHostCallable(typeof opts.setTimerFn === "function" ? opts.setTimerFn : setTimeout, globalThis);
    this.clearTimerFn = ThinkingIdleGuard.bindHostCallable(typeof opts.clearTimerFn === "function" ? opts.clearTimerFn : clearTimeout, globalThis);

    this.storageKey = opts.storageKey || GemxConfig.QUOTA.STORAGE_KEY;
    this.alarmPrefix = opts.alarmPrefix || GemxConfig.QUOTA.ALARM_PREFIX;
    this.periodicAlarmName = opts.periodicAlarmName || GemxConfig.QUOTA.PERIODIC_ALARM_NAME;
    this.periodicIntervalMinutes = Math.max(
      1,
      Number(opts.periodicIntervalMinutes) || GemxConfig.QUOTA.PERIODIC_INTERVAL_MINUTES
    );
    this.settleDelayMs =
      opts.settleDelayMs !== undefined
        ? Math.max(0, Number(opts.settleDelayMs) || 0)
        : GemxConfig.QUOTA.POST_TURN_SETTLE_DELAY_MS;
    this.rolloverLagMs =
      opts.rolloverLagMs !== undefined
        ? Math.max(0, Number(opts.rolloverLagMs) || 0)
        : GemxConfig.QUOTA.ROLLOVER_LAG_MS;
    this.minPollGapMs =
      opts.minPollGapMs !== undefined
        ? Math.max(0, Number(opts.minPollGapMs) || 0)
        : GemxConfig.QUOTA.MIN_POLL_GAP_MS;

    this._snapshotsBySlot = new Map();
    this._inFlightBySlot = new Map();
    this._lastPollAtBySlot = new Map();
    this._lastErrorBySlot = new Map();
    this._settleTimersBySlot = new Map();
    this._slotByTabId = new Map();
    this._activeStreamTabs = new Set();
    this._latestSlot = 0;
    this._periodicAlarmActive = false;
    this._boundApi = null;
    this._disposed = false;
  }

  /** Formats a deterministic rollover alarm name for 5h or wk window and slot. */
  static formatRolloverAlarmName(windowKind = "5h", accountSlot = 0, prefix = GemxConfig.QUOTA.ALARM_PREFIX) {
    const kind = windowKind === "wk" ? "wk" : "5h";
    const slot = GeminiUsageScraper.extractAccountSlot(accountSlot, 0);
    return `${prefix}rollover-${kind}-u${slot}`;
  }

  /** Parses a rollover alarm name into {windowKind, accountSlot} or returns null. */
  static parseRolloverAlarmName(alarmName = "", prefix = GemxConfig.QUOTA.ALARM_PREFIX) {
    const m = String(alarmName || "").match(ROLLOVER_ALARM_RE);
    if (!m || m[1].toLowerCase() !== String(prefix || "").toLowerCase()) return null;
    return { windowKind: m[2].toLowerCase(), accountSlot: Number(m[3]) };
  }

  /** Binds MV3 alarms and tab lifecycle listeners idempotently onto chromeApi. */
  bindChromeApi(chromeApi = globalThis.chrome, opts = {}) {
    if (chromeApi) this.chromeApi = chromeApi;
    if (!this.chromeApi || this._boundApi === this.chromeApi) return this;
    this._boundApi = this.chromeApi;

    if (opts.attachAlarmListener !== false) {
      this.chromeApi.alarms?.onAlarm?.addListener?.((alarm) =>
        this.handleAlarm(alarm).catch(() => {})
      );
    }
    this.chromeApi.tabs?.onRemoved?.addListener?.((tabId) => {
      const id = Number(tabId);
      this._slotByTabId.delete(id);
      this._activeStreamTabs.delete(id);
      this._syncStreamLockPolicy();
      this.syncPeriodicAlarm().catch(() => {});
    });
    this.chromeApi.tabs?.onUpdated?.addListener?.((tabId, changeInfo, tab) => {
      const urlStr = changeInfo?.url || tab?.url || "";
      if (urlStr.startsWith("https://gemini.google.com")) {
        this.recordTabSlot(tabId, urlStr);
        this.syncPeriodicAlarm().catch(() => {});
      }
    });
    return this;
  }

  /** Loads cached quota snapshots from storage and synchronizes active alarms. */
  async initialize() {
    await this.loadCachedSnapshots();
    await this.syncPeriodicAlarm();
    return this;
  }

  /** Records the verified /u/{N} account slot associated with a Gemini tabId. */
  recordTabSlot(tabId, urlOrSlot = 0) {
    const slot = GeminiUsageScraper.extractAccountSlot(urlOrSlot, 0);
    if (tabId !== null && tabId !== undefined) {
      this._slotByTabId.set(Number(tabId), slot);
    }
    this._latestSlot = slot;
    this._syncStreamLockPolicy();
    return slot;
  }

  /** Returns the latest cached quota snapshot for slotOrUrl, or null if unsampled. */
  getSnapshot(slotOrUrl = 0) {
    const slot = this._resolveSlot({ accountSlot: slotOrUrl });
    const snap = this._snapshotsBySlot.get(slot);
    return snap ? this._enrichSnapshot(slot, snap) : null;
  }

  /** Builds a multi-account quota status payload matching GET /status quota_status. */
  getStatusPayload(slotOrUrl = null) {
    const accounts = {};
    const activeStreamsBySlot = this._collectActiveStreamsBySlot();
    for (const [slot, snap] of this._snapshotsBySlot.entries()) {
      accounts[String(slot)] = this._enrichSnapshot(slot, snap, activeStreamsBySlot);
    }
    const slot =
      slotOrUrl !== null && slotOrUrl !== undefined && slotOrUrl !== ""
        ? this._resolveSlot({ accountSlot: slotOrUrl })
        : this._latestSlot;
    const primary = this._snapshotsBySlot.has(slot)
      ? this._enrichSnapshot(slot, this._snapshotsBySlot.get(slot), activeStreamsBySlot)
      : null;
    return {
      account_slot: slot,
      active_stream_count: activeStreamsBySlot[String(slot)] || 0,
      active_streams_by_slot: activeStreamsBySlot,
      last_error: this._lastErrorBySlot.get(slot) || null,
      primary,
      accounts,
    };
  }

  /** Hydrates cached per-account quota snapshots from chrome.storage.local. */
  async loadCachedSnapshots() {
    const storageLocal = this.chromeApi?.storage?.local;
    if (!storageLocal || typeof storageLocal.get !== "function") return 0;
    const items = await _callChromeAsync((done) => storageLocal.get([this.storageKey], done));
    const stored = items?.[this.storageKey];
    const accounts = stored?.accounts;
    if (!accounts || typeof accounts !== "object") return 0;
    let loaded = 0;
    const nowMs = this.nowFn();
    for (const [rawKey, rawSnap] of Object.entries(accounts)) {
      if (!rawSnap || typeof rawSnap !== "object") continue;
      const slot = GeminiUsageScraper.extractAccountSlot(rawSnap.accountSlot ?? rawKey, 0);
      const parsed = GeminiUsageScraper.parseUsageSnapshot(rawSnap, { accountSlot: slot, nowMs });
      if (!parsed.ok) continue;
      const entry = {
        ...parsed,
        source: String(rawSnap.source || "storage_cache"),
      };
      this._snapshotsBySlot.set(slot, entry);
      this._latestSlot = slot;
      this._scheduleRolloverAlarms(slot, entry);
      loaded += 1;
      void this._syncToBridge(this._enrichSnapshot(slot, entry));
    }
    if (loaded > 0) this._syncStreamLockPolicy();
    return loaded;
  }

  /** Enables or clears the 5-minute periodic alarm based on live Gemini presence. */
  async syncPeriodicAlarm() {
    const alarms = this.chromeApi?.alarms;
    if (!alarms || (!this.chromeApi?.tabs && !this.chromeApi?.storage)) return false;
    if (this._disposed || this._isWafBlocked()) {
      this._clearPeriodicAlarm(alarms);
      return false;
    }
    const { hasPresence } = await this._collectActivePresence();
    if (hasPresence) {
      if (!this._periodicAlarmActive && typeof alarms.create === "function") {
        try {
          alarms.create(this.periodicAlarmName, {
            periodInMinutes: this.periodicIntervalMinutes,
          });
          this._periodicAlarmActive = true;
        } catch (_) {}
      }
      return true;
    }
    this._clearPeriodicAlarm(alarms);
    this._clearAllSettleTimers();
    return false;
  }

  /** Tracks tab stream state and schedules a +2s post-turn poll on stream settle. */
  observeTabPageState(tabId, pageState, tabUrl = "") {
    if (tabId === null || tabId === undefined) return false;
    const id = Number(tabId);
    if (tabUrl) this.recordTabSlot(id, tabUrl);
    if (ACTIVE_GEN_STATES.has(pageState)) {
      const added = !this._activeStreamTabs.has(id);
      this._activeStreamTabs.add(id);
      if (added) this._syncStreamLockPolicy();
      return false;
    }
    if (this._activeStreamTabs.has(id) && SETTLED_GEN_STATES.has(pageState)) {
      this._activeStreamTabs.delete(id);
      this._syncStreamLockPolicy();
      this.schedulePostTurnPoll({ tabId: id, url: tabUrl, reason: "stream_settled" });
      return true;
    }
    return false;
  }

  /** Debounces a single +2000ms post-turn quota scrape for the resolved account slot. */
  schedulePostTurnPoll(opts = {}) {
    if (this._disposed || this._isWafBlocked()) return null;
    const slot = this._resolveSlot(opts);
    const existing = this._settleTimersBySlot.get(slot);
    if (existing !== undefined) this.clearTimerFn(existing);
    const timer = this.setTimerFn(() => {
      this._settleTimersBySlot.delete(slot);
      this.pollSlot(slot, { force: true, reason: opts.reason || "post_turn_settle" }).catch(() => {});
    }, this.settleDelayMs);
    timer?.unref?.();
    this._settleTimersBySlot.set(slot, timer);
    return slot;
  }

  /** Scrapes /u/{N}/usage as single leader per slot, persists, and syncs bridge. */
  async pollSlot(slotOrUrl = 0, opts = {}) {
    const slot = this._resolveSlot({ ...opts, accountSlot: slotOrUrl });
    if (this._disposed) {
      return { ok: false, disposed: true, accountSlot: slot, snapshot: this.getSnapshot(slot) };
    }
    if (this._isWafBlocked()) {
      await this.syncPeriodicAlarm();
      return { ok: false, wafBlocked: true, accountSlot: slot, snapshot: this.getSnapshot(slot) };
    }
    if (this._inFlightBySlot.has(slot)) {
      return await this._inFlightBySlot.get(slot);
    }
    const nowMs = this.nowFn();
    const lastPoll = this._lastPollAtBySlot.get(slot) || 0;
    const cached = this._snapshotsBySlot.get(slot) || null;
    if (!opts.force && cached && nowMs - lastPoll < this.minPollGapMs) {
      return {
        ok: true,
        cached: true,
        accountSlot: slot,
        snapshot: this._enrichSnapshot(slot, cached),
      };
    }

    const leaderPromise = this._executeSlotFetch(slot, opts.reason || "leader_poll").finally(() => {
      this._inFlightBySlot.delete(slot);
    });
    this._inFlightBySlot.set(slot, leaderPromise);
    return await leaderPromise;
  }

  /** Polls each active /u/{N} account slot once while Gemini tabs or sprints exist. */
  async pollActiveAccounts(opts = {}) {
    if (this._disposed || this._isWafBlocked()) {
      await this.syncPeriodicAlarm();
      return { ok: false, polledSlots: [], results: [] };
    }
    const { hasPresence, slots } = await this._collectActivePresence();
    if (!hasPresence || slots.length === 0) {
      await this.syncPeriodicAlarm();
      return { ok: true, polledSlots: [], results: [] };
    }
    const results = [];
    for (const slot of slots) {
      results.push(await this.pollSlot(slot, opts));
      if (this._isWafBlocked()) break;
    }
    return { ok: true, polledSlots: slots, results };
  }

  /** Dispatches periodic 5-min and +61s rollover chrome.alarms wakeups. */
  async handleAlarm(alarm) {
    const name = String(alarm?.name || "");
    if (!name || this._disposed) return { handled: false };
    if (name === this.periodicAlarmName) {
      const res = await this.pollActiveAccounts({ reason: "periodic_alarm" });
      return { handled: true, kind: "periodic", ...res };
    }
    const rollover = QuotaMonitorService.parseRolloverAlarmName(name, this.alarmPrefix);
    if (rollover) {
      const res = await this.pollSlot(rollover.accountSlot, {
        force: true,
        reason: `rollover_${rollover.windowKind}`,
      });
      return { handled: true, kind: "rollover", ...rollover, ...res };
    }
    return { handled: false };
  }

  /** Routes MV3 runtime quota messages synchronously or asynchronously. */
  handleMessage(msg, sender, sendResponse) {
    const type = msg?.type;
    if (![GemxConfig.MSG.GET_QUOTA_STATUS, GemxConfig.MSG.REFRESH_QUOTA_STATUS, GemxConfig.MSG.NOTIFY_TURN_SETTLED].includes(type)) {
      return { handled: false, async: false };
    }
    const tabId = sender?.tab?.id ?? msg?.tabId ?? null;
    const tabUrl = sender?.tab?.url || msg?.url || "";
    if (tabId !== null && tabUrl) this.recordTabSlot(tabId, tabUrl);
    const slot = this._resolveSlot({ tabId, accountSlot: msg.accountSlot, url: tabUrl, chatScope: msg.chatScope });

    if (type === GemxConfig.MSG.NOTIFY_TURN_SETTLED) {
      this.schedulePostTurnPoll({ tabId, accountSlot: slot, reason: msg.reason || "turn_settled" });
      this.syncPeriodicAlarm().catch(() => {});
      sendResponse({ ok: true, scheduled: true, accountSlot: slot });
      return { handled: true, async: false };
    }
    if (msg.passiveSnapshot && typeof msg.passiveSnapshot === "object") {
      const parsed = GeminiUsageScraper.parseUsageSnapshot(msg.passiveSnapshot, { accountSlot: slot, url: tabUrl, nowMs: this.nowFn() });
      if (parsed.ok) {
        this._commitSnapshot(slot, parsed, msg.reason || "passive_usage_page")
          .then((res) => sendResponse({ ...res, passiveIngested: true, quota_status: this.getStatusPayload(slot) }))
          .catch((err) => sendResponse({ ok: false, accountSlot: slot, error: err?.message || String(err) }));
        return { handled: true, async: true };
      }
    }
    if (type === GemxConfig.MSG.REFRESH_QUOTA_STATUS || (msg.refreshIfEmpty && !this.getSnapshot(slot) && msg.wait)) {
      this.pollSlot(slot, { force: Boolean(msg.force !== false), reason: msg.reason || "hud_refresh" })
        .then((res) => sendResponse({ ...res, quota_status: this.getStatusPayload(slot) }))
        .catch((err) => sendResponse({ ok: false, accountSlot: slot, error: err?.message || String(err) }));
      return { handled: true, async: true };
    }
    if (msg.refreshIfEmpty && !this.getSnapshot(slot)) {
      this.pollSlot(slot, { reason: "initial_lazy_poll" }).catch(() => {});
    }
    sendResponse({ ok: true, accountSlot: slot, snapshot: this.getSnapshot(slot), quota_status: this.getStatusPayload(slot) });
    return { handled: true, async: false };
  }

  /** Clears all pending timers and scheduled quota alarms cleanly. */
  dispose() {
    this._disposed = true;
    this._activeStreamTabs.clear();
    this._clearAllSettleTimers();
    this._syncStreamLockPolicy();
    const alarms = this.chromeApi?.alarms;
    if (alarms) {
      this._clearPeriodicAlarm(alarms);
      for (const slot of this._snapshotsBySlot.keys()) {
        try {
          alarms.clear?.(QuotaMonitorService.formatRolloverAlarmName("5h", slot, this.alarmPrefix));
          alarms.clear?.(QuotaMonitorService.formatRolloverAlarmName("wk", slot, this.alarmPrefix));
        } catch (_) {}
      }
    }
  }

  _resolveSlot({ tabId = null, accountSlot = undefined, url = "", chatScope = "" } = {}) {
    if (accountSlot !== undefined && accountSlot !== null && accountSlot !== "") {
      return GeminiUsageScraper.extractAccountSlot(accountSlot, 0);
    }
    if (url && /\/u\/\d+|[?&]authuser=\d+/i.test(String(url))) {
      return GeminiUsageScraper.extractAccountSlot(url, 0);
    }
    if (chatScope && /\/u\/\d+/i.test(String(chatScope))) {
      return GeminiUsageScraper.extractAccountSlot(chatScope, 0);
    }
    if (tabId !== null && tabId !== undefined && this._slotByTabId.has(Number(tabId))) {
      return this._slotByTabId.get(Number(tabId));
    }
    return 0;
  }

  _isWafBlocked() {
    if (!this.safeTabSpawner || typeof this.safeTabSpawner.getWafStatus !== "function") {
      return false;
    }
    return Boolean(this.safeTabSpawner.getWafStatus(this.chromeApi)?.blocked);
  }

  async _collectActivePresence() {
    const slotSet = new Set();
    let hasPresence = false;
    const hbList = this.heartbeatRegistry?.list?.() || [];
    for (const hb of hbList) {
      hasPresence = true;
      slotSet.add(this._resolveSlot({ tabId: hb.tabId, chatScope: hb.chatScope || "" }));
    }
    const tabsApi = this.chromeApi?.tabs;
    if (typeof tabsApi?.query === "function") {
      const openTabs = await _callChromeAsync((done) =>
        tabsApi.query({ url: GEMINI_TAB_QUERY_URL }, done)
      );
      if (Array.isArray(openTabs)) {
        for (const tab of openTabs) {
          hasPresence = true;
          const slot = this.recordTabSlot(tab?.id, tab?.url || "");
          slotSet.add(slot);
        }
      }
    }
    return { hasPresence, slots: Array.from(slotSet).sort((a, b) => a - b) };
  }

  async _executeSlotFetch(slot, reason) {
    if (typeof this.fetchFn !== "function" && typeof this.domFallbackScraper !== "function") {
      return { ok: false, accountSlot: slot, error: "fetch unavailable in service worker." };
    }
    const targetUrl = GeminiUsageScraper.buildUsageUrl(slot);
    this._lastPollAtBySlot.set(slot, this.nowFn());
    const tripWaf = async (wafReason) => {
      this.safeTabSpawner?.recordWafBlock?.(wafReason, this.chromeApi);
      this._lastErrorBySlot.set(slot, "waf_blocked");
      await this.syncPeriodicAlarm();
      return { ok: false, wafBlocked: true, accountSlot: slot, snapshot: this.getSnapshot(slot) };
    };

    try {
      let parsed = null;
      if (typeof this.fetchFn === "function") {
        const resp = await this.fetchFn(targetUrl, {
          method: "GET", credentials: "include", cache: "no-store", redirect: "manual",
        });
        const status = Number(resp?.status) || 0;
        const loc = String(resp?.headers?.get?.("location") || resp?.headers?.get?.("Location") || "");
        const finalUrl = String(resp?.url || targetUrl);
        const isRedirect = String(resp?.type || "").toLowerCase() === "opaqueredirect" || (status >= 300 && status < 400);
        if (SafeTabSpawner.isSorryOrWafUrl(loc) || SafeTabSpawner.isSorryOrWafUrl(finalUrl) || status === 429) {
          return await tripWaf("usage_quota_sorry_redirect");
        }
        if (isRedirect) {
          this._lastErrorBySlot.set(slot, "sign_in_required");
          return {
            ok: false, authOrParseBlocked: true, signInRequired: true, redirected: true,
            accountSlot: slot, snapshot: this.getSnapshot(slot),
          };
        }
        const htmlText = typeof resp?.text === "function" ? await resp.text() : "";
        if (SafeTabSpawner.isUnusualTrafficError(htmlText)) return await tripWaf("usage_quota_unusual_traffic");
        parsed = GeminiUsageScraper.parseUsageHtml(htmlText, { url: finalUrl, accountSlot: slot, nowMs: this.nowFn() });
        if (parsed.wafOrAuthBlocked) {
          this._lastErrorBySlot.set(slot, "auth_or_waf_blocked");
          return { ok: false, authOrParseBlocked: true, accountSlot: slot, snapshot: this.getSnapshot(slot) };
        }
      }
      if (!parsed || !parsed.ok) {
        const fb = await this._tryDomFallbackScrape(slot, targetUrl, reason);
        if (fb?.wafBlocked) return await tripWaf("usage_quota_dom_fallback_waf");
        if (fb?.ok && fb.snapshot) return await this._commitSnapshot(slot, fb.snapshot, `${reason}:dom_fallback`);
        const errCode = fb?.error || "usage_percentages_unavailable";
        this._lastErrorBySlot.set(slot, errCode);
        return {
          ok: false, authOrParseBlocked: Boolean(fb?.authOrParseBlocked), parseEmpty: !fb?.authOrParseBlocked,
          error: errCode, accountSlot: slot, snapshot: this.getSnapshot(slot),
        };
      }
      return await this._commitSnapshot(slot, parsed, reason);
    } catch (err) {
      const msg = err?.message || String(err);
      this._lastErrorBySlot.set(slot, msg);
      return { ok: false, accountSlot: slot, error: msg, snapshot: this.getSnapshot(slot) };
    }
  }

  async _commitSnapshot(slot, parsed, source) {
    const snapshot = { ...parsed, source };
    this._lastErrorBySlot.delete(slot);
    this._snapshotsBySlot.set(slot, snapshot);
    this._latestSlot = slot;
    this._scheduleRolloverAlarms(slot, snapshot);
    this._syncStreamLockPolicy();
    const enriched = this._enrichSnapshot(slot, snapshot);
    await this._persistSnapshots();
    await this._syncToBridge(enriched);
    return { ok: true, cached: false, accountSlot: slot, snapshot: enriched };
  }

  async _tryDomFallbackScrape(slot, targetUrl, reason) {
    if (this._disposed || this._isWafBlocked()) {
      return { ok: false, wafBlocked: this._isWafBlocked() };
    }
    const normalize = (raw, urlHint = targetUrl) => {
      if (raw && typeof raw === "object" && (raw.wafBlocked || SafeTabSpawner.isSorryOrWafUrl(raw.finalUrl || raw.url || ""))) {
        return { ok: false, wafBlocked: true };
      }
      const payload = raw && typeof raw === "object" && ("snapshot" in raw || "html" in raw || "doc" in raw)
        ? (raw.snapshot ?? raw.html ?? raw.doc)
        : raw;
      if (typeof payload === "string" && SafeTabSpawner.isUnusualTrafficError(payload)) {
        return { ok: false, wafBlocked: true };
      }
      const snap = GeminiUsageScraper.parseUsageSnapshot(payload, {
        url: (raw && typeof raw === "object" && (raw.finalUrl || raw.url)) || urlHint,
        accountSlot: slot,
        nowMs: this.nowFn(),
      });
      if (snap.wafOrAuthBlocked) return { ok: false, authOrParseBlocked: true, error: "auth_or_waf_blocked" };
      return snap.ok ? { ok: true, snapshot: snap } : { ok: false, error: "dom_fallback_empty" };
    };
    if (typeof this.domFallbackScraper === "function") {
      try {
        const res = await this.domFallbackScraper({
          slot, url: targetUrl, reason, chromeApi: this.chromeApi, timeoutMs: this.domFallbackTimeoutMs,
        });
        return normalize(res);
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    }
    if (!this.enableOffscreenFallback) return { ok: false, error: "dom_fallback_disabled" };
    const tabsApi = this.chromeApi?.tabs;
    const scriptApi = this.chromeApi?.scripting;
    if (typeof tabsApi?.query === "function" && typeof scriptApi?.executeScript === "function") {
      const openTabs = await _callChromeAsync((done) => tabsApi.query({ url: `${targetUrl}*` }, done));
      const usageTab = Array.isArray(openTabs) ? openTabs.find((t) => Number.isInteger(t?.id)) : null;
      if (usageTab) {
        const execRes = await Promise.resolve(
          scriptApi.executeScript({
            target: { tabId: usageTab.id },
            world: "MAIN",
            func: () => ({ url: location.href, html: document.documentElement?.outerHTML || document.body?.innerHTML || "" }),
          })
        ).catch(() => null);
        const tabVal = execRes?.[0]?.result;
        if (tabVal) {
          const parsedTab = normalize(tabVal, tabVal.url || targetUrl);
          if (parsedTab.ok || parsedTab.wafBlocked || parsedTab.authOrParseBlocked) return parsedTab;
        }
      }
    }
    const offscreen = this.chromeApi?.offscreen;
    const sendMsg = this.chromeApi?.runtime?.sendMessage;
    if (typeof offscreen?.createDocument === "function" && typeof sendMsg === "function") {
      try {
        const hasDoc = typeof offscreen.hasDocument === "function" ? await offscreen.hasDocument() : false;
        if (!hasDoc) {
          await offscreen.createDocument({
            url: this.offscreenDocumentPath,
            reasons: ["DOM_SCRAPING"],
            justification: "Extract live Gemini /u/{N}/usage quota percentages from rendered DOM.",
          });
        }
        const msgRes = await _callChromeAsync((done) =>
          sendMsg({ type: "GEMX_OFFSCREEN_SCRAPE_USAGE", url: targetUrl, accountSlot: slot, timeoutMs: this.domFallbackTimeoutMs }, done)
        );
        return normalize(msgRes);
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    }
    return { ok: false, error: "dom_fallback_unavailable" };
  }

  _scheduleRolloverAlarms(slot, snapshot) {
    const alarms = this.chromeApi?.alarms;
    if (!alarms) return;
    const nowMs = this.nowFn();
    for (const [kind, resetAt] of [
      ["5h", snapshot?.fiveHourResetAt],
      ["wk", snapshot?.weeklyResetAt],
    ]) {
      const name = QuotaMonitorService.formatRolloverAlarmName(kind, slot, this.alarmPrefix);
      const fireAt = Number(resetAt) > 0 ? Number(resetAt) + this.rolloverLagMs : 0;
      if (fireAt > nowMs && typeof alarms.create === "function") {
        try {
          alarms.create(name, { when: fireAt });
        } catch (_) {}
      } else if (typeof alarms.clear === "function") {
        try {
          Promise.resolve(alarms.clear(name)).catch(() => {});
        } catch (_) {}
      }
    }
  }

  async _persistSnapshots() {
    const storageLocal = this.chromeApi?.storage?.local;
    if (!storageLocal || typeof storageLocal.set !== "function") return;
    const accounts = {};
    for (const [slot, snap] of this._snapshotsBySlot.entries()) {
      accounts[String(slot)] = snap;
    }
    const payload = {
      [this.storageKey]: { schemaVersion: 1, updatedAt: this.nowFn(), accounts },
    };
    await _callChromeAsync((done) => storageLocal.set(payload, done));
  }

  async _syncToBridge(snapshot) {
    try {
      if (this.bridgeSyncFn) {
        await this.bridgeSyncFn(snapshot);
        return true;
      }
      if (typeof this.fetchFn !== "function") return false;
      await HodoBridgeClient.performHttpRequest({
        baseUrl: this.bridgeBaseUrl,
        method: "POST",
        route: "/quota-status",
        body: snapshot,
        clientId: GemxConfig.BRIDGE.CLIENT_ID,
        fetchFn: this.fetchFn,
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  _clearPeriodicAlarm(alarms) {
    if (!this._periodicAlarmActive) return;
    this._periodicAlarmActive = false;
    if (typeof alarms?.clear === "function") {
      try {
        Promise.resolve(alarms.clear(this.periodicAlarmName)).catch(() => {});
      } catch (_) {}
    }
  }

  _clearAllSettleTimers() {
    for (const timer of this._settleTimersBySlot.values()) {
      this.clearTimerFn(timer);
    }
    this._settleTimersBySlot.clear();
  }

  _collectActiveStreamsBySlot() {
    const activeTabIds = new Set(this._activeStreamTabs);
    const leases = this.streamSemaphore?.activeLeases;
    if (leases && typeof leases.keys === "function") {
      for (const tabId of leases.keys()) {
        if (tabId !== null && tabId !== undefined) activeTabIds.add(Number(tabId));
      }
    }
    const counts = {};
    for (const slot of this._snapshotsBySlot.keys()) {
      counts[String(slot)] = 0;
    }
    for (const tabId of activeTabIds) {
      const slot = this._slotByTabId.has(tabId) ? this._slotByTabId.get(tabId) : 0;
      const key = String(slot);
      counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
  }

  _countActiveStreamsForSlot(slot) {
    const counts = this._collectActiveStreamsBySlot();
    return counts[String(Number(slot) || 0)] || 0;
  }

  _enrichSnapshot(slot, snap, precomputedCounts = null) {
    const counts = precomputedCounts || this._collectActiveStreamsBySlot();
    return {
      ...snap,
      activeStreamCount: counts[String(Number(slot) || 0)] || 0,
    };
  }

  _syncStreamLockPolicy() {
    if (!this.streamLockPolicy || typeof this.streamLockPolicy.sync !== "function") {
      return null;
    }
    const snapshots = this._disposed ? { accounts: {} } : this.getStatusPayload();
    const heartbeatEntries = this._disposed ? [] : this.heartbeatRegistry?.list?.() || [];
    return this.streamLockPolicy.sync({
      snapshots,
      heartbeatEntries,
      slotResolver: (entry) =>
        this._resolveSlot({
          tabId: entry?.tabId,
          accountSlot: entry?.accountSlot,
          url: entry?.url || "",
          chatScope: entry?.chatScope || "",
        }),
      nowMs: this.nowFn(),
    });
  }
}
