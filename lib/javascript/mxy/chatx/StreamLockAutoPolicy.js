/** Auto-arms CrossTabStreamSemaphore on high quota or >=2 YOLO sprints. */

import { GeminiUsageScraper } from "../core/chromex/GeminiUsageScraper.js";
import { GemxConfig } from "./GemxConfig.js";

const _SLOT_URL_RE = /\/u\/\d+|[?&]authuser=\d+/i;
const _INACTIVE_STATUS_RE =
  /^(?:IDLE|STOPPED|COMPLETED|SUPERSEDED|PAUSED|HALTED)(?![A-Za-z0-9])/i;

function _validPct(val) {
  const num = typeof val === "number" ? val : Number(val);
  if (val === null || val === undefined || val === "" || !Number.isFinite(num)) return null;
  if (num < 0 || num > 100) return null;
  return Math.round(num * 10) / 10;
}

function _isRolledOver(resetAt, sampledAt, lagMs, nowMs) {
  const rAt = Number(resetAt) || 0;
  if (rAt <= 0) return false;
  const settleAt = rAt + lagMs;
  if (nowMs < settleAt) return false;
  const sAt = Number(sampledAt) || 0;
  return !sAt || sAt < settleAt;
}

function _extractSnapshotsBySlot(rawSnapshots) {
  const bySlot = new Map();
  if (!rawSnapshots) return bySlot;
  const put = (keyHint, snap) => {
    if (!snap || typeof snap !== "object") return;
    const slot = GeminiUsageScraper.extractAccountSlot(
      snap.accountSlot ?? snap.account_slot ?? keyHint,
      0
    );
    bySlot.set(slot, snap);
  };
  if (rawSnapshots instanceof Map) {
    for (const [k, v] of rawSnapshots.entries()) put(k, v);
    return bySlot;
  }
  if (Array.isArray(rawSnapshots)) {
    for (const item of rawSnapshots) put(0, item);
    return bySlot;
  }
  if (typeof rawSnapshots === "object") {
    if (rawSnapshots.accounts && typeof rawSnapshots.accounts === "object") {
      for (const [k, v] of Object.entries(rawSnapshots.accounts)) put(k, v);
      if (bySlot.size === 0 && rawSnapshots.primary) {
        put(rawSnapshots.account_slot ?? 0, rawSnapshots.primary);
      }
      return bySlot;
    }
    if (
      "fiveHourPct" in rawSnapshots ||
      "five_hour_pct" in rawSnapshots ||
      "weeklyPct" in rawSnapshots ||
      "weekly_pct" in rawSnapshots
    ) {
      put(rawSnapshots.accountSlot ?? rawSnapshots.account_slot ?? 0, rawSnapshots);
      return bySlot;
    }
    for (const [k, v] of Object.entries(rawSnapshots)) put(k, v);
  }
  return bySlot;
}

function _resolveHeartbeatSlot(entry, slotResolver = null) {
  if (!entry || typeof entry !== "object") return 0;
  const explicit = entry.accountSlot ?? entry.account_slot;
  if (explicit !== undefined && explicit !== null && explicit !== "") {
    return GeminiUsageScraper.extractAccountSlot(explicit, 0);
  }
  const urlOrScope = String(entry.url || entry.chatScope || entry.chat_scope || "");
  if (urlOrScope && _SLOT_URL_RE.test(urlOrScope)) {
    return GeminiUsageScraper.extractAccountSlot(urlOrScope, 0);
  }
  if (typeof slotResolver === "function") {
    const resolved = slotResolver(entry);
    if (resolved !== undefined && resolved !== null && resolved !== "") {
      return GeminiUsageScraper.extractAccountSlot(resolved, 0);
    }
  }
  return 0;
}

/** Auto-arms CrossTabStreamSemaphore on high quota or >=2 YOLO sprints. */
export class StreamLockAutoPolicy {
  static DEFAULT_FIVE_HOUR_LOCK_PCT =
    GemxConfig.QUOTA?.AUTO_STREAM_LOCK_FIVE_HOUR_PCT ?? 75;
  static DEFAULT_WEEKLY_LOCK_PCT =
    GemxConfig.QUOTA?.AUTO_STREAM_LOCK_WEEKLY_PCT ?? 85;
  static DEFAULT_CONCURRENT_YOLO_THRESHOLD =
    GemxConfig.QUOTA?.AUTO_STREAM_LOCK_CONCURRENT_YOLO ?? 2;
  static DEFAULT_ROLLOVER_LAG_MS = GemxConfig.QUOTA?.ROLLOVER_LAG_MS ?? 61000;

  /** Initializes thresholds, manual override state, and collaborators. */
  constructor(opts = {}) {
    this.fiveHourLockPct =
      _validPct(opts.fiveHourLockPct) ?? StreamLockAutoPolicy.DEFAULT_FIVE_HOUR_LOCK_PCT;
    this.weeklyLockPct =
      _validPct(opts.weeklyLockPct) ?? StreamLockAutoPolicy.DEFAULT_WEEKLY_LOCK_PCT;
    this.concurrentYoloThreshold = Math.max(
      1,
      Math.trunc(
        Number(opts.concurrentYoloThreshold) ||
          StreamLockAutoPolicy.DEFAULT_CONCURRENT_YOLO_THRESHOLD
      )
    );
    this.rolloverLagMs =
      opts.rolloverLagMs !== undefined
        ? Math.max(0, Number(opts.rolloverLagMs) || 0)
        : StreamLockAutoPolicy.DEFAULT_ROLLOVER_LAG_MS;
    this.nowFn = typeof opts.nowFn === "function" ? opts.nowFn : () => Date.now();
    this.manualEnabled = Boolean(opts.manualEnabled);
    this.manualOverride =
      opts.manualOverride === true ? true : opts.manualOverride === false ? false : null;
    this._suppressedWhileAuto = false;
    this._lastVerdict = null;
    this.semaphore = opts.semaphore || null;
    this.quotaMonitor = opts.quotaMonitor || null;
    this.heartbeatRegistry = opts.heartbeatRegistry || null;
  }

  /** Binds semaphore, quotaMonitor, and heartbeatRegistry handles. */
  bindCollaborators({ semaphore, quotaMonitor, heartbeatRegistry } = {}) {
    if (semaphore !== undefined) this.semaphore = semaphore;
    if (quotaMonitor !== undefined) this.quotaMonitor = quotaMonitor;
    if (heartbeatRegistry !== undefined) this.heartbeatRegistry = heartbeatRegistry;
    return this;
  }

  /** Returns true when a heartbeat entry is an active YOLO sprint. */
  static isActiveYoloEntry(entry = null) {
    if (!entry || typeof entry !== "object") return false;
    if (entry.paused === true || entry.active === false) return false;
    const st = String(entry.status || "").trim();
    if (st && _INACTIVE_STATUS_RE.test(st)) return false;
    const mode = String(entry.autonomyMode ?? entry.autonomy_mode ?? "")
      .trim()
      .toLowerCase();
    if (entry.yolo === false || entry.yoloAutoStart === false || mode === "manual") {
      return false;
    }
    return Boolean(entry.yolo === true || entry.yoloAutoStart === true || mode === "yolo");
  }

  /** Counts active concurrent YOLO sprints grouped by /u/{N} slot. */
  static countYoloSprintsBySlot(entries = [], slotResolver = null) {
    const counts = new Map();
    if (!Array.isArray(entries)) return counts;
    const seenTabs = new Set();
    for (const entry of entries) {
      if (!StreamLockAutoPolicy.isActiveYoloEntry(entry)) continue;
      const tabKey =
        entry.tabId !== undefined && entry.tabId !== null ? "t:" + String(entry.tabId) : null;
      if (tabKey && seenTabs.has(tabKey)) continue;
      if (tabKey) seenTabs.add(tabKey);
      const slot = _resolveHeartbeatSlot(entry, slotResolver);
      counts.set(slot, (counts.get(slot) || 0) + 1);
    }
    return counts;
  }

  /** Evaluates 5h/weekly quota and >=2 same-slot YOLO sprints for auto Stream Lock. */
  static evaluateTriggers(input = {}) {
    const fhCap =
      _validPct(input.fiveHourLockPct) ?? StreamLockAutoPolicy.DEFAULT_FIVE_HOUR_LOCK_PCT;
    const wkCap =
      _validPct(input.weeklyLockPct) ?? StreamLockAutoPolicy.DEFAULT_WEEKLY_LOCK_PCT;
    const yoloCap = Math.max(
      1,
      Math.trunc(
        Number(input.concurrentYoloThreshold) ||
          StreamLockAutoPolicy.DEFAULT_CONCURRENT_YOLO_THRESHOLD
      )
    );
    const lagMs =
      input.rolloverLagMs !== undefined
        ? Math.max(0, Number(input.rolloverLagMs) || 0)
        : StreamLockAutoPolicy.DEFAULT_ROLLOVER_LAG_MS;
    const nowMs = Number.isFinite(Number(input.nowMs)) ? Number(input.nowMs) : Date.now();
    const bySlot = _extractSnapshotsBySlot(input.snapshots);
    const yoloMap = StreamLockAutoPolicy.countYoloSprintsBySlot(
      input.heartbeatEntries || [],
      input.slotResolver || null
    );
    const slotSet = new Set([...bySlot.keys(), ...yoloMap.keys()]);
    const sortedSlots = Array.from(slotSet).sort((a, b) => a - b);
    const triggeredSlots = [];
    const reasons = [];
    const yoloCountsBySlot = {};

    for (const slot of sortedSlots) {
      const snap = bySlot.get(slot) || null;
      const sampledAt = Number(snap?.sampledAt ?? snap?.sampled_at) || 0;
      const rawFh = _validPct(snap?.fiveHourPct ?? snap?.five_hour_pct);
      const fhReset = Number(snap?.fiveHourResetAt ?? snap?.five_hour_reset_at) || 0;
      const fhPct =
        rawFh !== null && !_isRolledOver(fhReset, sampledAt, lagMs, nowMs) ? rawFh : null;
      const rawWk = _validPct(snap?.weeklyPct ?? snap?.weekly_pct);
      const wkReset = Number(snap?.weeklyResetAt ?? snap?.weekly_reset_at) || 0;
      const wkPct =
        rawWk !== null && !_isRolledOver(wkReset, sampledAt, lagMs, nowMs) ? rawWk : null;
      const yoloCount = yoloMap.get(slot) || 0;
      yoloCountsBySlot[String(slot)] = yoloCount;

      const slotHits = [];
      if (fhPct !== null && fhPct >= fhCap) {
        slotHits.push("5h " + String(fhPct) + "% >= " + String(fhCap) + "%");
      }
      if (wkPct !== null && wkPct >= wkCap) {
        slotHits.push("weekly " + String(wkPct) + "% >= " + String(wkCap) + "%");
      }
      if (yoloCount >= yoloCap) {
        slotHits.push(String(yoloCount) + " YOLO sprints >= " + String(yoloCap));
      }
      if (slotHits.length > 0) {
        triggeredSlots.push(slot);
        reasons.push("/u/" + String(slot) + ": " + slotHits.join(", "));
      }
    }

    return {
      autoTriggered: triggeredSlots.length > 0,
      autoEnabled: triggeredSlots.length > 0,
      triggeredSlots,
      reasons,
      reason: reasons.join(" | "),
      yoloCountsBySlot,
    };
  }

  /** Updates baseline manual Stream Lock preference and re-syncs. */
  setManualEnabled(enabled, opts = {}) {
    const clean = Boolean(enabled);
    this.manualEnabled = clean;
    if (clean) {
      this._suppressedWhileAuto = false;
      if (this.manualOverride === false) this.manualOverride = null;
    } else {
      if (this.manualOverride === true) this.manualOverride = null;
      if (opts.userInitiated === true || opts.suppressCurrentAuto === true) {
        const raw = this._evaluateRawTriggers();
        this._suppressedWhileAuto = Boolean(raw.autoTriggered);
      }
    }
    return this.sync();
  }

  /** Sets an explicit true, false, or null manual Stream Lock override. */
  setManualOverride(overrideVal = null) {
    this.manualOverride =
      overrideVal === true ? true : overrideVal === false ? false : null;
    if (this.manualOverride !== false) this._suppressedWhileAuto = false;
    return this.sync();
  }

  /** Computes effective Stream Lock state combining auto and manual. */
  evaluate(overrides = {}) {
    const raw = this._evaluateRawTriggers(overrides);
    if (!raw.autoTriggered && this._suppressedWhileAuto) {
      this._suppressedWhileAuto = false;
    }
    const suppressed = Boolean(
      raw.autoTriggered && (this.manualOverride === false || this._suppressedWhileAuto)
    );
    const manualOn = Boolean(this.manualOverride === true || this.manualEnabled);
    const autoEnabled = Boolean(raw.autoTriggered && !suppressed);
    const enabled = Boolean(manualOn || autoEnabled);
    const reason = autoEnabled
      ? raw.reason
      : suppressed
      ? "manual_override_off (" + raw.reason + ")"
      : manualOn
      ? "manual_override_on"
      : "";
    return {
      enabled,
      autoEnabled,
      autoTriggered: raw.autoTriggered,
      manualEnabled: this.manualEnabled,
      manualOverride: this.manualOverride,
      triggeredSlots: raw.triggeredSlots,
      reasons: raw.reasons,
      reason,
      yoloCountsBySlot: raw.yoloCountsBySlot,
    };
  }

  /** Evaluates policy and applies effective enabled state to semaphore. */
  sync(overrides = {}) {
    const verdict = this.evaluate(overrides);
    this._lastVerdict = verdict;
    if (
      this.semaphore &&
      typeof this.semaphore.setEnabled === "function" &&
      Boolean(this.semaphore.enabled) !== verdict.enabled
    ) {
      this.semaphore.setEnabled(verdict.enabled);
    }
    return verdict;
  }

  /** Merges semaphore lease status with auto-lock diagnostic fields. */
  getStatus(forTabId = null) {
    const verdict = this.sync();
    const base =
      typeof this.semaphore?.getStatus === "function"
        ? this.semaphore.getStatus(forTabId)
        : {};
    return {
      ...base,
      enabled: this.semaphore ? Boolean(this.semaphore.enabled) : verdict.enabled,
      autoEnabled: verdict.autoEnabled,
      manualEnabled: verdict.manualEnabled,
      manualOverride: verdict.manualOverride,
      triggeredSlots: verdict.triggeredSlots.slice(),
      reason: verdict.reason,
    };
  }

  _evaluateRawTriggers(overrides = {}) {
    const snapshots =
      overrides.snapshots !== undefined
        ? overrides.snapshots
        : this.quotaMonitor?.getStatusPayload?.() ?? null;
    const heartbeatEntries =
      overrides.heartbeatEntries !== undefined
        ? overrides.heartbeatEntries
        : this.heartbeatRegistry?.list?.() ?? [];
    const defaultResolver =
      typeof this.quotaMonitor?.resolveTabSlot === "function"
        ? (entry) => this.quotaMonitor.resolveTabSlot(entry?.tabId)
        : null;
    return StreamLockAutoPolicy.evaluateTriggers({
      snapshots,
      heartbeatEntries,
      slotResolver: overrides.slotResolver || defaultResolver,
      fiveHourLockPct: overrides.fiveHourLockPct ?? this.fiveHourLockPct,
      weeklyLockPct: overrides.weeklyLockPct ?? this.weeklyLockPct,
      concurrentYoloThreshold:
        overrides.concurrentYoloThreshold ?? this.concurrentYoloThreshold,
      rolloverLagMs: overrides.rolloverLagMs ?? this.rolloverLagMs,
      nowMs: overrides.nowMs ?? this.nowFn(),
    });
  }
}
