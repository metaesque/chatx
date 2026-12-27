/** Sprint 82% soft MED downgrader, 92%/90% PAUSED_QUOTA_WINDOW pacer, & silent-0.05 clamp guard. */

import { GemxConfig } from "./GemxConfig.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";
import { QuotaHudPillController } from "./QuotaHudPillController.js";

const _END_ANCHOR = String.fromCharCode(36);
const _FENCED_CODE_RE = new RegExp(
  "(\\x60{3,6}|~{3,6})[^\\n]*\\n[\\s\\S]*?(?:\\1|" + _END_ANCHOR + ")",
  "g"
);
const _CARBON_VERIFY_FAIL_RE =
  /\bHARD(?:\s|_|-)+STOP\s*(?:\u2014|\u2013|--|-|:)\s*CARBON\s+HIGH\s+VERIFICATION\s+FAILED\b/i;
const _HARD_STOP_HEAD_RE =
  /^\s*(?:#+\s*)?(?:\*\*)?HARD(?:\s|_|-)+STOP\s*(?:\u2014|\u2013|--|-|:)/im;
const _RUNTIME_EFFORT_NUM_RE =
  /\bRuntime\s+Effort\s*:\s*(?:[A-Za-z/+-]+\s*\(\s*)?(?:<=\s*)?(0(?:\.\d+)?|1(?:\.0+)?)\b/i;
const _RUNTIME_EFFORT_LOW_RE =
  /\bRuntime\s+Effort\s*:\s*(?:LOW|MINIMAL)\b|\bthrottled\s+to\s+Low\/Minimal\b/i;
const _PROMPT_GEAR_INLINE_RE = /\bPrompt\s+Gear\s*:\s*\[?\s*(XHIGH|HIGH|MED|LOW|NONE)\s*\]?/i;

function _validPct(val) {
  const num = typeof val === "number" ? val : Number(val);
  if (val === null || val === undefined || val === "" || !Number.isFinite(num)) return null;
  if (num < 0 || num > 100) return null;
  return Math.round(num * 10) / 10;
}

function _nowMs(ctrl, explicitNow = null) {
  if (Number.isFinite(Number(explicitNow)) && Number(explicitNow) > 0) {
    return Number(explicitNow);
  }
  if (typeof ctrl?._customNowFn === "function") {
    const custom = Number(ctrl._customNowFn());
    if (Number.isFinite(custom) && custom > 0) return custom;
  }
  return Date.now();
}

function _formatCompactWait(targetMs, nowMs) {
  const diffMs = Number(targetMs) - Number(nowMs);
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "";
  const totalSec = Math.ceil(diffMs / 1000);
  if (totalSec < 60) return String(totalSec) + "s";
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return String(totalMin) + "m";
  const hrs = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (hrs < 24) return remMin > 0 ? String(hrs) + "h " + String(remMin) + "m" : String(hrs) + "h";
  const days = Math.floor(hrs / 24);
  const remHr = hrs % 24;
  return remHr > 0 ? String(days) + "d " + String(remHr) + "h" : String(days) + "d";
}

function _normalizeSnapshot(raw) {
  if (!raw || typeof raw !== "object") return null;
  const fh = _validPct(raw.fiveHourPct ?? raw.five_hour_pct);
  const wk = _validPct(raw.weeklyPct ?? raw.weekly_pct);
  if (fh === null && wk === null) return null;
  const fhReset = Number(raw.fiveHourResetAt ?? raw.five_hour_reset_at) || null;
  const wkReset = Number(raw.weeklyResetAt ?? raw.weekly_reset_at) || null;
  const rawStreams = Number(raw.activeStreamCount ?? raw.active_stream_count);
  const activeStreamCount =
    Number.isFinite(rawStreams) && rawStreams > 0 ? Math.trunc(rawStreams) : 0;
  return {
    accountSlot: Number(raw.accountSlot ?? raw.account_slot) || 0,
    fiveHourPct: fh,
    fiveHourResetAt: fhReset && fhReset > 0 ? fhReset : null,
    weeklyPct: wk,
    weeklyResetAt: wkReset && wkReset > 0 ? wkReset : null,
    activeStreamCount,
    sampledAt: Number(raw.sampledAt ?? raw.sampled_at) || 0,
  };
}

function _isWindowAlreadyRolledOver(resetAt, sampledAt, lagMs, nowMs) {
  if (!resetAt || resetAt <= 0) return false;
  const settleAt = resetAt + lagMs;
  if (nowMs < settleAt) return false;
  return !sampledAt || sampledAt < settleAt;
}

function _pickFinitePct(...candidates) {
  for (const val of candidates) {
    if (val === null || val === undefined || val === "") continue;
    const num = Number(val);
    if (Number.isFinite(num) && num > 0 && num <= 100) return num;
  }
  return null;
}

function _resolveQuotaThresholds(norm, params = {}) {
  const ctrl = params.ctrl || null;
  const plan = ctrl?.state?.plan || null;
  const fiveHourPausePct =
    _pickFinitePct(
      params.fiveHourPausePct,
      params.hardPct,
      ctrl?.fiveHourPausePct,
      ctrl?.quotaFiveHourPausePct,
      plan?.five_hour_pause_pct,
      ctrl?.quotaHardPausePct
    ) ?? SprintQuotaPacer.DEFAULT_FIVE_HOUR_PAUSE_PCT;
  const weeklyPausePct =
    _pickFinitePct(
      params.weeklyPausePct,
      params.hardPct,
      ctrl?.weeklyPausePct,
      ctrl?.quotaWeeklyPausePct,
      plan?.weekly_pause_pct,
      ctrl?.quotaHardPausePct
    ) ?? SprintQuotaPacer.DEFAULT_WEEKLY_PAUSE_PCT;
  const rawStreams =
    params.activeStreamCount !== undefined && params.activeStreamCount !== null
      ? Number(params.activeStreamCount)
      : Number(ctrl?.activeAccountStreams ?? norm?.activeStreamCount ?? 0);
  const activeStreams =
    Number.isFinite(rawStreams) && rawStreams > 0 ? Math.trunc(rawStreams) : 0;
  const perStreamPct =
    params.perStreamReservationPct !== undefined && params.perStreamReservationPct !== null
      ? Math.max(0, Number(params.perStreamReservationPct) || 0)
      : Math.max(
          0,
          Number(
            ctrl?.quotaPerStreamReservationPct ??
              SprintQuotaPacer.DEFAULT_PER_STREAM_RESERVATION_PCT
          ) || 0
        );
  const explicitMargin =
    params.reservationMarginPct !== undefined && params.reservationMarginPct !== null
      ? Math.max(0, Number(params.reservationMarginPct) || 0)
      : null;
  const reservationPct =
    explicitMargin !== null
      ? explicitMargin
      : Math.round(activeStreams * perStreamPct * 10) / 10;
  return { fiveHourPausePct, weeklyPausePct, activeStreams, reservationPct };
}

function _buildPauseQuotaDecision(
  norm,
  baseMeta,
  windowKind,
  rawPct,
  effPct,
  hardPct,
  resetAt,
  lagMs
) {
  return {
    ...baseMeta,
    action: "pause_quota_window",
    peakPct: effPct,
    rawPct,
    hardPct,
    windowKind,
    resetAt,
    resumeAt: resetAt ? resetAt + lagMs : null,
    snapshot: norm,
  };
}

function _computeEffectiveWindows(norm, reservationPct, lagMs, nowMs) {
  const fhActive =
    norm.fiveHourPct !== null &&
    !_isWindowAlreadyRolledOver(norm.fiveHourResetAt, norm.sampledAt, lagMs, nowMs)
      ? norm.fiveHourPct
      : null;
  const wkActive =
    norm.weeklyPct !== null &&
    !_isWindowAlreadyRolledOver(norm.weeklyResetAt, norm.sampledAt, lagMs, nowMs)
      ? norm.weeklyPct
      : null;
  const fhEff =
    fhActive !== null ? Math.min(100, Math.round((fhActive + reservationPct) * 10) / 10) : null;
  const wkEff =
    wkActive !== null ? Math.min(100, Math.round((wkActive + reservationPct) * 10) / 10) : null;
  const peakPct =
    fhEff !== null || wkEff !== null ? Math.max(fhEff ?? -1, wkEff ?? -1) : null;
  return { fhActive, wkActive, fhEff, wkEff, peakPct };
}

function _extractNonCodeTurnText(turnOrText) {
  if (typeof turnOrText === "string") {
    return turnOrText.replace(_FENCED_CODE_RE, " ").trim();
  }
  if (!turnOrText || typeof turnOrText !== "object") return "";
  const blocks = Array.isArray(turnOrText.captureBlocks) ? turnOrText.captureBlocks : [];
  if (blocks.some((b) => b && b.isCaptureBlock)) return "";
  const base = String(
    turnOrText.proseOnlyText ??
      turnOrText.rawVisibleText ??
      turnOrText.cleanText ??
      turnOrText.explicitErrorText ??
      ""
  );
  return base.replace(_FENCED_CODE_RE, " ").trim();
}

function _isNeonRoutingTarget(primary = null, secondary = null) {
  if (primary?.neonQuotaFallback === true) return false;
  const rawModel = String(primary?.model || primary?.modelSlug || secondary?.model || secondary?.modelSlug || "").trim();
  if (rawModel) return ModelTierExecutionHelper.extractModelFamily(rawModel) === "neon";
  const normTier = ModelTierExecutionHelper.normalizeTier(primary?.tier || secondary?.tier || "");
  if (normTier) return normTier === GemxConfig.MODEL_TIERS.STANDARD || normTier === GemxConfig.MODEL_TIERS.MECHANICAL;
  const normGear = ModelTierExecutionHelper.normalizeGear(primary?.gear || secondary?.gear || "");
  return normGear === "HIGH" || normGear === "MED";
}

/** Paces autonomous sprints across 82% soft MED, 92%/90% quota gates, and 0.05 effort clamps. */
export class SprintQuotaPacer {
  static DEFAULT_SOFT_DOWNGRADE_PCT = GemxConfig.QUOTA?.SOFT_DOWNGRADE_PCT ?? 82;
  static DEFAULT_HARD_PAUSE_PCT = GemxConfig.QUOTA?.HARD_PAUSE_PCT ?? 92;
  static DEFAULT_FIVE_HOUR_PAUSE_PCT =
    GemxConfig.QUOTA?.FIVE_HOUR_PAUSE_PCT ?? GemxConfig.QUOTA?.HARD_PAUSE_PCT ?? 92;
  static DEFAULT_WEEKLY_PAUSE_PCT = GemxConfig.QUOTA?.WEEKLY_PAUSE_PCT ?? 90;
  static DEFAULT_PER_STREAM_RESERVATION_PCT =
    GemxConfig.QUOTA?.PER_STREAM_RESERVATION_PCT ?? 2;
  static DEFAULT_EFFORT_CLAMP_FALLBACK_MS =
    GemxConfig.QUOTA?.EFFORT_CLAMP_FALLBACK_WAIT_MS ?? 30 * 60 * 1000;
  static DEFAULT_ROLLOVER_LAG_MS = GemxConfig.QUOTA?.ROLLOVER_LAG_MS ?? 61000;

  /** Extracts the scoped /u/{N} quota snapshot from controller or bridge cache. */
  static extractQuotaSnapshot(ctrl, scopeOverride = "") {
    if (!ctrl) return null;
    const scope =
      scopeOverride ||
      (typeof ctrl.pathScopeGetter === "function" ? ctrl.pathScopeGetter() : "/app");
    const direct =
      (typeof ctrl.getQuotaSnapshot === "function" ? ctrl.getQuotaSnapshot() : null) ||
      ctrl.quotaSnapshot ||
      null;
    if (direct) {
      const resolvedDirect = QuotaHudPillController.resolveSnapshotForScope(direct, scope);
      const normDirect = _normalizeSnapshot(resolvedDirect);
      if (normDirect) return normDirect;
    }
    const bridgeQuota = ctrl.bridge?.lastStatusData?.quota_status || null;
    if (bridgeQuota) {
      const resolvedBridge = QuotaHudPillController.resolveSnapshotForScope(bridgeQuota, scope);
      return _normalizeSnapshot(resolvedBridge);
    }
    return null;
  }

  /** Rewrites a prompt's leading [HIGH|MED|LOW] tag to match targetGear. */
  static rewritePromptGearTag(promptText = "", targetGear = "MED") {
    const raw = String(promptText || "");
    const cleanGear = String(targetGear || "MED").trim().toUpperCase();
    const existing = GemxConfig.parsePromptGearTag(raw);
    if (existing === "NONE") return raw;
    const body = GemxConfig.stripLeadingGearTag(raw);
    return body ? "[" + cleanGear + "]\n" + body : "[" + cleanGear + "]";
  }

  /** Returns true when a HIGH batch opts into soft MED downgrade above 82%. */
  static isBatchMedEligible(batch = null, ctrl = null, opts = {}) {
    const rawGear = String(opts.gear || batch?.gear || "").trim().toUpperCase();
    if (rawGear !== "HIGH") return false;
    if (opts.enableSoftMedDowngrade === false || ctrl?.enableSoftMedDowngrade === false) {
      return false;
    }
    if (
      batch?.med_eligible === false ||
      batch?.medEligible === false ||
      batch?.allow_med_downgrade === false ||
      batch?.lock_gear === true
    ) {
      return false;
    }
    if (
      batch?.med_eligible === true ||
      batch?.medEligible === true ||
      batch?.allow_med_downgrade === true
    ) {
      return true;
    }
    return Boolean(
      opts.downgradeAllHigh ||
        ctrl?.softDowngradeHighToMed ||
        ctrl?.state?.plan?.allow_med_downgrade === true
    );
  }

  /** Evaluates quota into proceed, fallback_neon_to_carbon, downgrade_med, or pause. */
  static evaluateQuotaDecision(snapshot, params = {}) {
    const reqGear = String(params.gear || params.batch?.gear || "MED").trim().toUpperCase();
    const isNeon = _isNeonRoutingTarget(params, params.batch);
    const softPct = _pickFinitePct(params.softPct, params.ctrl?.quotaSoftDowngradePct) ?? SprintQuotaPacer.DEFAULT_SOFT_DOWNGRADE_PCT;
    const neonTierPct = _validPct(snapshot?.neonPct ?? snapshot?.neonUsedPct ?? params.neonPct);
    const neonExhausted = Boolean(
      params.neonExhausted || params.neonQuotaExhausted || params.ctrl?.state?.neonQuotaExhausted ||
      snapshot?.neonExhausted || snapshot?.neonQuotaExhausted ||
      (neonTierPct !== null && neonTierPct >= softPct) ||
      (snapshot?.neonRemaining !== undefined && snapshot?.neonRemaining !== null && Number(snapshot.neonRemaining) <= 0)
    );
    const allowNeonFb = params.opts?.enableNeonFallback !== false && params.ctrl?.enableNeonFallback !== false;
    const lagMs = params.rolloverLagMs !== undefined
      ? Math.max(0, Number(params.rolloverLagMs) || 0)
      : Number(params.ctrl?.quotaRolloverLagMs ?? SprintQuotaPacer.DEFAULT_ROLLOVER_LAG_MS);
    const nowMs = _nowMs(params.ctrl, params.nowMs);
    const norm = _normalizeSnapshot(snapshot);
    const { fiveHourPausePct, weeklyPausePct, activeStreams, reservationPct } = _resolveQuotaThresholds(norm, params);
    const baseMeta = { gear: reqGear, fiveHourPausePct, weeklyPausePct, reservationPct, activeStreams };
    if (!norm) {
      if (isNeon && neonExhausted && allowNeonFb) {
        const fb = ModelTierExecutionHelper.DEFAULT_NEON_FALLBACK;
        return {
          ...baseMeta, action: "fallback_neon_to_carbon", gear: fb.gear, model: fb.model, modelSlug: fb.modelSlug,
          tier: fb.tier, originalGear: reqGear, peakPct: null, softPct, windowKind: null, resetAt: null, resumeAt: null, snapshot: null,
        };
      }
      return { ...baseMeta, action: "proceed", peakPct: null, windowKind: null, resetAt: null, resumeAt: null, snapshot: null };
    }
    const { fhActive, wkActive, fhEff, wkEff, peakPct } = _computeEffectiveWindows(norm, reservationPct, lagMs, nowMs);
    if (fhEff !== null && fhEff >= fiveHourPausePct) {
      return _buildPauseQuotaDecision(norm, baseMeta, "5h", fhActive, fhEff, fiveHourPausePct, norm.fiveHourResetAt, lagMs);
    }
    if (wkEff !== null && wkEff >= weeklyPausePct) {
      return _buildPauseQuotaDecision(norm, baseMeta, "wk", wkActive, wkEff, weeklyPausePct, norm.weeklyResetAt, lagMs);
    }
    if (isNeon && allowNeonFb && neonExhausted) {
      const fb = ModelTierExecutionHelper.applyNeonQuotaFallback(
        { tier: params.tier || params.batch?.tier || "standard", model: params.model || params.batch?.model || "4 Neon", gear: reqGear },
        { force: true }
      );
      return {
        ...baseMeta, action: "fallback_neon_to_carbon", gear: fb.gear, model: fb.model, modelSlug: fb.modelSlug, tier: fb.tier,
        originalGear: reqGear, peakPct, softPct, windowKind: fhEff !== null && fhEff >= (wkEff ?? -1) ? "5h" : "wk",
        resetAt: norm.fiveHourResetAt || norm.weeklyResetAt || null, resumeAt: null, snapshot: norm,
      };
    }
    if (peakPct !== null && peakPct >= softPct && SprintQuotaPacer.isBatchMedEligible(params.batch, params.ctrl, { ...(params.opts || {}), gear: reqGear })) {
      return {
        ...baseMeta, action: "downgrade_med", gear: "MED", originalGear: reqGear, peakPct, softPct,
        windowKind: fhEff !== null && fhEff >= (wkEff ?? -1) ? "5h" : "wk",
        resetAt: norm.fiveHourResetAt || norm.weeklyResetAt || null, resumeAt: null, snapshot: norm,
      };
    }
    return { ...baseMeta, action: "proceed", peakPct, windowKind: null, resetAt: norm.fiveHourResetAt || norm.weeklyResetAt || null, resumeAt: null, snapshot: norm };
  }

  /** Pulls a fresh quota snapshot via service-worker refresh or bridge /status. */
  static async refreshLiveQuotaSnapshot(ctrl) {
    if (!ctrl) return null;
    const chatScope =
      typeof ctrl.pathScopeGetter === "function" ? ctrl.pathScopeGetter() : "/app";
    if (typeof ctrl.runtimeMessenger === "function") {
      try {
        const msgRes = await ctrl.runtimeMessenger({
          type: GemxConfig.MSG.REFRESH_QUOTA_STATUS,
          chatScope,
          force: true,
        });
        const cand =
          msgRes?.snapshot ||
          QuotaHudPillController.resolveSnapshotForScope(msgRes?.quota_status, chatScope);
        const norm = _normalizeSnapshot(cand);
        if (norm) {
          ctrl.quotaSnapshot = norm;
          return norm;
        }
      } catch (_) {}
    }
    if (typeof ctrl.bridge?.getStatus === "function") {
      try {
        const stRes = await ctrl.bridge.getStatus();
        const cand = QuotaHudPillController.resolveSnapshotForScope(
          stRes?.data?.quota_status,
          chatScope
        );
        const norm = _normalizeSnapshot(cand);
        if (norm) {
          ctrl.quotaSnapshot = norm;
          return norm;
        }
      } catch (_) {}
    }
    return SprintQuotaPacer.extractQuotaSnapshot(ctrl, chatScope);
  }

  /** Formats statusDetail copy for PAUSED_QUOTA_WINDOW halts and clamps. */
  static formatPauseDetail(decision = {}, yoloActive = false, nowMs = Date.now()) {
    const waitCompact = decision.resumeAt ? _formatCompactWait(decision.resumeAt, nowMs) : "";
    const resumePart = waitCompact
      ? yoloActive
        ? "auto-resuming in " + waitCompact + " (+61s rollover)"
        : "window resets in " + waitCompact
      : yoloActive
      ? "awaiting quota window reset"
      : "click Resume after quota reset";
    if (decision.reason === "silent_effort_clamp") {
      const diag = decision.diagnostic || "Backend throttled thinking effort to 0.05";
      return "⏳ Quota window pause (" + diag + ") — " + resumePart + ".";
    }
    const winLbl = decision.windowKind === "wk" ? "Weekly" : "5-hour";
    const defaultCap = decision.windowKind === "wk" ? 90 : 92;
    const resNote =
      Number(decision.reservationPct) > 0 && Number.isFinite(Number(decision.rawPct))
        ? " (" +
          String(decision.rawPct) +
          "% + " +
          String(decision.reservationPct) +
          "% active-stream margin)"
        : "";
    const pctPart =
      Number.isFinite(Number(decision.peakPct)) && decision.peakPct !== null
        ? String(decision.peakPct) +
          "% >= " +
          String(decision.hardPct ?? defaultCap) +
          "%" +
          resNote
        : "94% reservation gear lock";
    return (
      "⏳ Quota window pause (" +
      winLbl +
      " " +
      pctPart +
      ") — held pre-stage; " +
      resumePart +
      "."
    );
  }

  /** Formats HUD status-pill override metadata while in PAUSED_QUOTA_WINDOW. */
  static formatPillOverride(state = null, nowMs = Date.now()) {
    const pauseCode = SprintControllerStatusKey(state);
    if (pauseCode !== "PAUSED_QUOTA_WINDOW") return null;
    const waitTxt = state?.quotaWindowResumeAt
      ? _formatCompactWait(state.quotaWindowResumeAt, nowMs)
      : "";
    return {
      label: waitTxt ? "QUOTA " + waitTxt : "QUOTA WAIT",
      icon: "⏳",
      tone: "warn",
    };
  }

  /** Falls back a 4 Neon stepSpec to 4 Carbon HIGH via ModelTierExecutionHelper. */
  static resolveNeonFallbackStep(stepSpec = {}, quotaOrOpts = null) {
    if (!_isNeonRoutingTarget(stepSpec, null)) return { fallbackApplied: false, stepSpec, routing: null };
    const fb = ModelTierExecutionHelper.applyNeonQuotaFallback(
      { tier: stepSpec.tier || "standard", model: stepSpec.model || "4 Neon", gear: stepSpec.gear || "HIGH", prompt: stepSpec.prompt || "" },
      quotaOrOpts ?? { force: true }
    );
    if (!fb.fallbackApplied) return { fallbackApplied: false, stepSpec, routing: fb };
    return {
      fallbackApplied: true,
      routing: fb,
      stepSpec: {
        ...stepSpec, tier: fb.tier, model: fb.model, modelSlug: fb.modelSlug, gear: fb.gear,
        prompt: typeof stepSpec.prompt === "string" ? fb.prompt : stepSpec.prompt, neonQuotaFallback: true,
      },
    };
  }

  /** Evaluates quota BEFORE staging composer chips, downgrading or pausing. */
  static async evaluatePreStageStep(ctrl, stepSpec = {}, opts = {}) {
    if (!ctrl || !stepSpec) return { paused: false, downgraded: false, stepSpec };
    const nowMs = _nowMs(ctrl, opts.nowMs);
    const lagMs = Number(ctrl.quotaRolloverLagMs ?? SprintQuotaPacer.DEFAULT_ROLLOVER_LAG_MS);
    let snap = SprintQuotaPacer.extractQuotaSnapshot(ctrl);
    if (
      snap &&
      (_isWindowAlreadyRolledOver(snap.fiveHourResetAt, snap.sampledAt, lagMs, nowMs) ||
        _isWindowAlreadyRolledOver(snap.weeklyResetAt, snap.sampledAt, lagMs, nowMs))
    ) {
      snap = (await SprintQuotaPacer.refreshLiveQuotaSnapshot(ctrl)) || snap;
    }
    const batch = opts.batch || (typeof ctrl.getCurrentBatch === "function" ? ctrl.getCurrentBatch() : null);
    const decision = SprintQuotaPacer.evaluateQuotaDecision(snap, {
      gear: stepSpec.gear || batch?.gear || "MED",
      tier: stepSpec.tier || batch?.tier,
      model: stepSpec.model || batch?.model,
      neonQuotaFallback: stepSpec.neonQuotaFallback,
      batch, ctrl, nowMs, opts,
    });
    if (decision.action === "pause_quota_window") {
      ctrl._awaitingInitialStageCommit = false;
      ctrl.state.quotaWindowSnapshot = decision.snapshot || null;
      ctrl.state.quotaWindowResumeAt = decision.resumeAt || null;
      if (opts.savePendingOnPause && stepSpec.prompt) {
        ctrl.state.pendingOutbound = {
          gear: stepSpec.gear || "MED",
          ...(stepSpec.tier ? { tier: stepSpec.tier } : {}),
          ...(stepSpec.model ? { model: stepSpec.model } : {}),
          prompt: String(stepSpec.prompt || ""),
          fileSpecs: Array.isArray(stepSpec.fileSpecs) ? stepSpec.fileSpecs : [],
          outboundKind: stepSpec.outboundKind || "step",
          shouldSend: stepSpec.shouldSend !== false,
        };
      }
      const detail = SprintQuotaPacer.formatPauseDetail(decision, Boolean(ctrl.yoloAutoStart), nowMs);
      ctrl._setStatus("PAUSED_QUOTA_WINDOW", detail);
      ctrl.onNotify?.(detail, false);
      return { paused: true, downgraded: false, decision, stepSpec };
    }
    ctrl.state.quotaWindowResumeAt = null;
    if (decision.action === "fallback_neon_to_carbon") {
      const { stepSpec: fbSpec } = SprintQuotaPacer.resolveNeonFallbackStep(
        { ...stepSpec, tier: stepSpec.tier || batch?.tier || "standard", model: stepSpec.model || batch?.model || "4 Neon", gear: stepSpec.gear || batch?.gear || "HIGH" },
        { force: true }
      );
      const bId = batch?.id || stepSpec.outboundKind || "step";
      const pctNote = decision.peakPct !== null ? " at " + String(decision.peakPct) + "%" : "";
      ctrl.onNotify?.("📉 Neon quota" + pctNote + " — falling back " + String(bId) + " from 4 Neon to 4 Carbon [HIGH].", false);
      return { paused: false, downgraded: true, neonFallback: true, decision, stepSpec: { ...fbSpec, _quotaChecked: true } };
    }
    if (decision.action === "downgrade_med") {
      const nextSpec = {
        ...stepSpec, gear: "MED", prompt: SprintQuotaPacer.rewritePromptGearTag(stepSpec.prompt || "", "MED"),
        quotaSoftDowngraded: true, _quotaChecked: true,
      };
      const bId = batch?.id || stepSpec.outboundKind || "step";
      ctrl.onNotify?.("📉 Quota at " + String(decision.peakPct) + "% (>= " + String(decision.softPct) + "%) — downgraded MED-eligible " + String(bId) + " to [MED].", false);
      return { paused: false, downgraded: true, decision, stepSpec: nextSpec };
    }
    return { paused: false, downgraded: false, decision, stepSpec: { ...stepSpec, _quotaChecked: true } };
  }

  /** Falls back XHIGH/Neon-model lock to Carbon HIGH or pauses in PAUSED_QUOTA_WINDOW. */
  static async handleGearLockedFailure(ctrl, outboundRecord, sendRes = {}) {
    const nowMs = _nowMs(ctrl);
    const lagMs = Number(ctrl?.quotaRolloverLagMs ?? SprintQuotaPacer.DEFAULT_ROLLOVER_LAG_MS);
    const snap = await SprintQuotaPacer.refreshLiveQuotaSnapshot(ctrl);
    const batch = typeof ctrl?.getCurrentBatch === "function" ? ctrl.getCurrentBatch() : null;
    const reqGear = String(outboundRecord?.gear || batch?.gear || "").trim().toUpperCase();
    const canNeonFb = ctrl?.enableNeonFallback !== false && _isNeonRoutingTarget(outboundRecord, batch) &&
      (reqGear === "XHIGH" || sendRes?.neonModelLocked === true);
    if (canNeonFb) {
      const carbonCheck = SprintQuotaPacer.evaluateQuotaDecision(snap, { gear: "HIGH", model: "4 Carbon", tier: "frontier", ctrl, nowMs });
      if (carbonCheck.action !== "pause_quota_window") {
        if (ctrl?.state) ctrl.state.neonQuotaExhausted = true;
        const { stepSpec: fbSpec } = SprintQuotaPacer.resolveNeonFallbackStep(
          { ...outboundRecord, tier: outboundRecord?.tier || batch?.tier || "standard", model: outboundRecord?.model || batch?.model || "4 Neon", gear: reqGear || "HIGH" },
          { force: true }
        );
        if (ctrl?.state) ctrl.state.pendingOutbound = fbSpec;
        ctrl?.onNotify?.("📉 4 Neon quota-locked — falling back to 4 Carbon [HIGH].", false);
        return { paused: false, quotaWindowPaused: false, neonFallback: true, fallbackSpec: fbSpec, resumeAt: null };
      }
    }
    const resetAt = snap?.fiveHourResetAt || snap?.weeklyResetAt || null;
    const resumeAt = resetAt && resetAt > 0 ? resetAt + lagMs : null;
    ctrl.state.quotaWindowSnapshot = snap || null;
    ctrl.state.quotaWindowResumeAt = resumeAt;
    const hardPct = _pickFinitePct(ctrl?.fiveHourPausePct, ctrl?.quotaHardPausePct) ?? SprintQuotaPacer.DEFAULT_FIVE_HOUR_PAUSE_PCT;
    const detail = SprintQuotaPacer.formatPauseDetail({ windowKind: "5h", peakPct: snap?.fiveHourPct ?? null, hardPct, resumeAt }, Boolean(ctrl?.yoloAutoStart), nowMs);
    ctrl._setStatus("PAUSED_QUOTA_WINDOW", detail);
    ctrl.onQuotaThrottled?.({
      gear: outboundRecord.gear, statusCode: GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED,
      quotaDowngraded: true, quotaGearLocked: true, pageState: sendRes?.pageState || "",
      activeSummary: sendRes?.activeSummary || "", logMsg: sendRes?.logMsg || sendRes?.error || detail,
      onSendAnyway: async () => await ctrl.resumeFromQuotaOverride(false),
      onStripGearAndSend: async () => await ctrl.resumeFromQuotaOverride(true),
    });
    return { paused: true, quotaWindowPaused: true, resumeAt };
  }

  /** Detects non-code CARBON HIGH or <=0.10 effort clamps when UI synced. */
  static detectSilentEffortClamp(turnOrText, opts = {}) {
    const pickerStatus = String(opts.pickerStatus || "").trim().toUpperCase();
    const uiModeSynced = opts.uiModeSynced !== undefined
      ? Boolean(opts.uiModeSynced)
      : pickerStatus !== "QUOTA_DOWNGRADED" && pickerStatus !== "UNVERIFIED_PICKER_UI";
    if (!uiModeSynced) return { detected: false, reason: "ui_mode_unsynced" };
    const clean = _extractNonCodeTurnText(turnOrText);
    if (!clean || clean.length > 2400) return { detected: false, reason: "" };
    const promptText = typeof turnOrText === "object" && turnOrText ? String(turnOrText.promptText || "") : "";
    const inlineGear = clean.match(_PROMPT_GEAR_INLINE_RE)?.[1] || "";
    const requestedGear = String(opts.requestedGear || inlineGear || GemxConfig.parsePromptGearTag(promptText) || "HIGH").trim().toUpperCase();
    if (requestedGear !== "XHIGH" && requestedGear !== "HIGH" && requestedGear !== "MED") {
      return { detected: false, reason: "low_or_none_gear" };
    }
    const carbonBanner = _CARBON_VERIFY_FAIL_RE.test(clean);
    const hasHardStop = carbonBanner || _HARD_STOP_HEAD_RE.test(clean);
    const numMatch = clean.match(_RUNTIME_EFFORT_NUM_RE);
    const parsedEffort = numMatch ? Number(numMatch[1]) : null;
    const effortThrottled =
      (parsedEffort !== null && Number.isFinite(parsedEffort) && parsedEffort <= 0.1) ||
      (hasHardStop && _RUNTIME_EFFORT_LOW_RE.test(clean));
    if (!carbonBanner && !(hasHardStop && effortThrottled)) return { detected: false, reason: "" };
    const runtimeEffort = parsedEffort !== null && Number.isFinite(parsedEffort) && parsedEffort <= 0.1 ? parsedEffort : 0.05;
    const obsSuffix = runtimeEffort !== 0.05 ? " (observed " + runtimeEffort.toFixed(2) + ")" : "";
    return {
      detected: true, reason: "silent_effort_clamp", requestedGear, runtimeEffort, uiModeSynced: true,
      diagnostic: "Backend throttled thinking effort to 0.05" + obsSuffix,
    };
  }

  /** Pauses sprint in PAUSED_QUOTA_WINDOW on silent 0.05 effort clamps. */
  static async handleSilentEffortClamp(ctrl, outboundRecord = null, turnOrOpts = {}) {
    const opts =
      turnOrOpts && typeof turnOrOpts === "object" && !turnOrOpts.rawVisibleText
        ? turnOrOpts
        : { turn: turnOrOpts };
    const srcOut =
      outboundRecord || ctrl?.state?.lastOutbound || ctrl?.state?.pendingOutbound || {};
    const clamp = opts.clamp?.detected
      ? opts.clamp
      : SprintQuotaPacer.detectSilentEffortClamp(opts.turn ?? opts.text ?? "", {
          requestedGear: opts.requestedGear || srcOut.gear || "HIGH",
          uiModeSynced: opts.uiModeSynced,
          pickerStatus: opts.pickerStatus,
        });
    if (!clamp.detected || !ctrl) return { paused: false, silentEffortClamp: false };

    const nowMs = _nowMs(ctrl, opts.nowMs);
    const lagMs = Number(ctrl.quotaRolloverLagMs ?? SprintQuotaPacer.DEFAULT_ROLLOVER_LAG_MS);
    const fallbackMs = Math.max(
      60000,
      Number(ctrl.effortClampFallbackWaitMs ?? SprintQuotaPacer.DEFAULT_EFFORT_CLAMP_FALLBACK_MS)
    );
    const snap = await SprintQuotaPacer.refreshLiveQuotaSnapshot(ctrl);
    const candReset =
      (snap?.fiveHourResetAt && snap.fiveHourResetAt > nowMs ? snap.fiveHourResetAt : null) ||
      (snap?.weeklyResetAt && snap.weeklyResetAt > nowMs ? snap.weeklyResetAt : null);
    const resumeAt = candReset ? candReset + lagMs : nowMs + fallbackMs;

    if (srcOut.prompt) {
      ctrl.state.pendingOutbound = {
        gear: srcOut.gear || clamp.requestedGear || "HIGH",
        prompt: String(srcOut.prompt || ""),
        fileSpecs: Array.isArray(srcOut.fileSpecs) ? srcOut.fileSpecs.slice() : [],
        outboundKind: srcOut.outboundKind || "effort_clamp_resume",
        shouldSend: srcOut.shouldSend !== false,
      };
    }
    ctrl.state.quotaWindowSnapshot = snap || null;
    ctrl.state.quotaWindowResumeAt = resumeAt;
    ctrl.state.lastErrorDisambiguation = "SILENT_EFFORT_CLAMP";
    const detail = SprintQuotaPacer.formatPauseDetail(
      {
        reason: "silent_effort_clamp",
        diagnostic: clamp.diagnostic,
        runtimeEffort: clamp.runtimeEffort,
        resumeAt,
      },
      Boolean(ctrl.yoloAutoStart),
      nowMs
    );
    ctrl._setStatus("PAUSED_QUOTA_WINDOW", detail);
    ctrl._persistState?.();
    ctrl.onNotify?.(detail, true);
    return {
      paused: true,
      quotaWindowPaused: true,
      silentEffortClamp: true,
      resumeAt,
      detail,
      clamp,
    };
  }

  /** Returns true when PAUSED_QUOTA_WINDOW should keep MV3 heartbeats armed. */
  static shouldHoldQuotaHeartbeat(ctrl) {
    return Boolean(
      ctrl?.state?.status === "PAUSED_QUOTA_WINDOW" &&
        ctrl?.yoloAutoStart &&
        Number(ctrl?.state?.quotaWindowResumeAt) > 0
    );
  }

  /** Auto-resumes a PAUSED_QUOTA_WINDOW sprint at resetAt + 61000 ms under YOLO. */
  static async maybeAutoResumeOnHeartbeat(ctrl, explicitNowMs = null) {
    if (!ctrl || ctrl.state?.status !== "PAUSED_QUOTA_WINDOW") return false;
    if (ctrl._loopRunning || ctrl._resumePending || !ctrl.yoloAutoStart) return false;
    const resumeAt = Number(ctrl.state.quotaWindowResumeAt) || 0;
    const nowMs = _nowMs(ctrl, explicitNowMs);
    if (resumeAt <= 0 || nowMs < resumeAt) return false;

    const fresh = await SprintQuotaPacer.refreshLiveQuotaSnapshot(ctrl);
    const recheck = SprintQuotaPacer.evaluateQuotaDecision(fresh, {
      gear: ctrl.state.pendingOutbound?.gear || ctrl.getCurrentBatch?.()?.gear || "HIGH",
      batch: ctrl.getCurrentBatch?.() || null,
      ctrl,
      nowMs,
    });
    if (
      recheck.action === "pause_quota_window" &&
      recheck.resumeAt &&
      recheck.resumeAt > nowMs
    ) {
      ctrl.state.quotaWindowSnapshot = recheck.snapshot || fresh;
      ctrl.state.quotaWindowResumeAt = recheck.resumeAt;
      ctrl._setStatus(
        "PAUSED_QUOTA_WINDOW",
        SprintQuotaPacer.formatPauseDetail(recheck, true, nowMs)
      );
      return false;
    }

    ctrl.state.quotaWindowResumeAt = null;
    ctrl.state.quotaWindowSnapshot = fresh || null;
    await ctrl.resumeSprint();
    return true;
  }
}

function SprintControllerStatusKey(state) {
  return String(state?.status || "").trim().toUpperCase();
}
