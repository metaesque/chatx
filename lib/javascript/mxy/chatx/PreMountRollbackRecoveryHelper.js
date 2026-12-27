/** Collaborator classifying pre-mount rollbacks, re-staging wiped chips, & running 45s burst retries. */

import { FailedTurnRecoveryTracker } from "./FailedTurnRecoveryTracker.js";
import { GemxConfig } from "./GemxConfig.js";
import { RefusalStrikeLedger } from "./RefusalStrikeLedger.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";

const UPLOAD_ERR_RE =
  /\b(?:upload(?:\s+session)?\s+(?:failed|error|expired|interrupted|timed\s+out)|(?:couldn't|could\s+not|failed\s+to|unable\s+to)\s+(?:upload|attach|process\s+(?:the\s+)?file)|file\s+upload\s+(?:failed|error)|(?:upload|attachment)\s+session\s+expired|re-?upload|try\s+uploading\s+again)\b/i;
const QUOTA_TIER_RE =
  /\b(?:you(?:'ve| have)\s+reached\s+your\s+(?:daily|monthly|pro|ultra|advanced|thinking|usage|model|carbon|gemini)?\s*(?:usage\s+|message\s+|prompt\s+)?limit|usage\s+limit|quota\s+(?:exceeded|limit|reached|exhausted)|daily\s+limit|upgrade\s+to\s+google\s+ai|try\s+again\s+after\s+\d)\b/i;
const RATE_BURST_RE =
  /\b(?:too\s+many\s+requests|rate\s+limit|(?:sending|sent)\s+(?:messages|requests|prompts)\s+too\s+(?:fast|quickly)|slow\s+down|try\s+again\s+in\s+(?:\d+\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes)|a\s+(?:moment|few\s+seconds|minute))|try\s+again\s+shortly|high\s+demand(?:\s+right\s+now)?)\b/i;

/** Disambiguates pre-mount failures, restores wiped attachment chips, and drives 45s burst retries. */
export class PreMountRollbackRecoveryHelper {
  static DEFAULT_BURST_RETRY_DELAY_MS = 45000;

  /** Classifies a stream-poll snapshot into ERROR_UPLOAD_SESSION, ERROR_RATE_BURST, ERROR_QUOTA_TIER, or STREAM_ERROR. */
  static classifyPollFailure(poll = null, fallbackLabel = "") {
    const p = poll && typeof poll === "object" ? poll : {};
    const ps = String(p.pageState || "").trim().toUpperCase();
    const alerts = Array.isArray(p.activeErrorTexts) ? p.activeErrorTexts.filter(Boolean) : [];
    const alertText = String(p.rollbackAlertText || alerts.join(" | ") || fallbackLabel || "").trim();
    const wipedChipCount = Math.max(0, Number(p.wipedChipCount) || 0);
    const restoredEditorChars = Math.max(0, Number(p.restoredEditorChars ?? p.editorChars) || 0);
    const preMountRollback = Boolean(
      p.preMountRollback || (!p.hasNewModelTurn && !p.hasNewUserTurn && (wipedChipCount > 0 || alertText))
    );
    const base = { alertText, wipedChipCount, restoredEditorChars, preMountRollback };

    if (p.uploadSessionErrorDetected || ps === "ERROR_UPLOAD_SESSION" || UPLOAD_ERR_RE.test(alertText)) {
      return {
        ...base,
        kind: "ERROR_UPLOAD_SESSION",
        reason: "UPLOAD_SESSION_ERROR",
        reasonLabel: alertText || "Gemini upload session expired before turn mounted",
      };
    }
    if (p.quotaTierDetected || ps === "ERROR_QUOTA_TIER" || QUOTA_TIER_RE.test(alertText)) {
      return {
        ...base,
        kind: "ERROR_QUOTA_TIER",
        reason: "QUOTA_TIER_ERROR",
        reasonLabel: alertText || "Gemini model/tier quota limit reached",
      };
    }
    if (p.rateBurstDetected || ps === "ERROR_RATE_BURST" || RATE_BURST_RE.test(alertText)) {
      return {
        ...base,
        kind: "ERROR_RATE_BURST",
        reason: "RATE_BURST_ERROR",
        reasonLabel: alertText || "Transient Gemini rate burst limit",
      };
    }
    if (p.quotaErrorDetected || ps === "ERROR_QUOTA") {
      return {
        ...base,
        kind: "ERROR_QUOTA_TIER",
        reason: "QUOTA_TIER_ERROR",
        reasonLabel: alertText || "Gemini quota limit reached",
      };
    }
    if (p.streamErrorDetected || ps === "ERROR_STREAM" || alerts.length > 0) {
      return {
        ...base,
        kind: "STREAM_ERROR",
        reason: "STREAM_ERROR",
        reasonLabel: alertText || "Stream error before response mounted",
      };
    }
    return null;
  }

  /** Resolve uncommitted batch or seed fileSpecs for pre-mount rollbacks. */
  static resolveRollbackFileSpecs(ctrl, outboundCtx = null, poll = null) {
    if (poll && poll.hasNewUserTurn && !(Number(poll.wipedChipCount) > 0)) return [];
    const hasPlan = Boolean(ctrl?.hasPlan?.());
    const allowRecord = (rec) =>
      Boolean(rec && Array.isArray(rec.fileSpecs) && (!hasPlan || rec.outboundKind !== "seed_turn0"));
    const explicitEmptyPlanStep = Boolean(
      hasPlan &&
        allowRecord(outboundCtx) &&
        outboundCtx.outboundKind &&
        outboundCtx.fileSpecs.length === 0
    );
    if (explicitEmptyPlanStep) return [];
    const candidates = [
      allowRecord(outboundCtx) ? outboundCtx.fileSpecs : null,
      allowRecord(ctrl?.state?.lastOutbound) ? ctrl.state.lastOutbound.fileSpecs : null,
      allowRecord(ctrl?.state?.pendingOutbound) ? ctrl.state.pendingOutbound.fileSpecs : null,
      !hasPlan ? ctrl?.state?.seedFileSpecs : null,
    ];
    const seedNames = hasPlan
      ? SprintRecoveryCleaner.collectCommittedUploadNames({
          committedUploadNames: ctrl?.state?.seedFileSpecs || [],
        })
      : null;
    for (const list of candidates) {
      if (!Array.isArray(list) || list.length === 0) continue;
      const nonSeed = list.filter((f) => {
        if (!f || typeof f !== "object") return false;
        if (!seedNames || seedNames.size === 0) return true;
        const names = SprintRecoveryCleaner.collectCommittedUploadNames({ committedUploadNames: [f] });
        return !Array.from(names).some((n) => seedNames.has(n));
      });
      if (nonSeed.length === 0) continue;
      return FailedTurnRecoveryTracker.filterUncommittedSpecs(
        nonSeed,
        ctrl?.getTurns?.() || [],
        null,
        { sprintController: ctrl, injector: ctrl?.injector || null }
      );
    }
    return [];
  }

  /** Formats upload-session refresh and re-stage operator guidance preserving verbatim alert text. */
  static formatUploadSessionGuidance(alertText = "", reStagedCount = 0) {
    const cleanAlert = String(alertText || "").trim();
    const prefix = cleanAlert ? `Upload session error (${cleanAlert})` : "Gemini upload session expired";
    const chipNote = reStagedCount > 0 ? ` — re-staged ${reStagedCount} wiped attachment(s);` : " —";
    return `${prefix}${chipNote} refresh this Gemini tab (Cmd+R) and click Resume to renew the upload session.`;
  }

  /** Formats HUD status-pill override metadata during burst, backoff, or upload-session pauses. */
  static formatPillOverride(state = null) {
    if (!state || typeof state !== "object") return null;
    const escSec = Number(state.neonBackoffRemainingSec) || 0;
    if (escSec > 0) return { label: `ESCALATE ${escSec}s`, icon: "⏳", tone: "warn" };
    const remSec = Number(state.burstCountdownRemainingSec) || 0;
    if (remSec > 0) return { label: `BURST ${remSec}s`, icon: "⏳", tone: "warn" };
    const statusStr = String(state.status || "");
    if (state.lastErrorDisambiguation === "ERROR_UPLOAD_SESSION" && statusStr.startsWith("PAUSED")) {
      return { label: "UPLOAD SESSION", icon: "🔄", tone: "err" };
    }
    if (state.lastErrorDisambiguation === "ERROR_RATE_BURST" && statusStr.startsWith("PAUSED")) {
      return { label: "RATE BURST", icon: "⏸", tone: "warn" };
    }
    return null;
  }

  /** Re-stages wiped attachment chips and prompt draft in the tab composer without auto-sending. */
  static async reStageWipedSpecsIfNeeded(ctrl, specs = [], promptText = "", gear = "HIGH") {
    if (!ctrl || !Array.isArray(specs) || specs.length === 0) return 0;
    const expectedExistingPrompt = String(promptText || "");
    const messenger = SprintRecoveryCleaner.bindRuntimeMessenger(ctrl.runtimeMessenger, {
      doc: ctrl.doc,
    });
    try {
      if (typeof messenger === "function") {
        const res = await messenger({
          type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB,
          gear: gear || "HIGH",
          shouldSend: false,
          requireEmptyOrExpectedDraft: true,
          expectedExistingPrompt,
          fileSpecs: specs,
          prompt: expectedExistingPrompt,
          isSprintTurn: true,
        });
        if (res && (res.ok || res.staged)) {
          ctrl.recordStagedComposerPrompt?.(expectedExistingPrompt, { gear, outboundKind: "rollback_restage" });
          return specs.length;
        }
      } else if (typeof ctrl.injector?.stageSpecsInComposer === "function") {
        await ctrl.injector.stageSpecsInComposer(specs, expectedExistingPrompt);
        ctrl.recordStagedComposerPrompt?.(expectedExistingPrompt, { gear, outboundKind: "rollback_restage" });
        return specs.length;
      }
    } catch (_) {}
    return 0;
  }

  /** Runs a 1-second-tick 45s burst countdown while honoring pause/cancel signals on ctrl. */
  static async runBurstCountdown(ctrl, totalDelayMs = null, reStagedCount = 0, alertText = "") {
    const rawMs =
      totalDelayMs !== null && totalDelayMs !== undefined
        ? Number(totalDelayMs)
        : Number(
            ctrl?.burstRetryDelayMs ??
              GemxConfig.SPRINT?.BURST_RETRY_DELAY_MS ??
              PreMountRollbackRecoveryHelper.DEFAULT_BURST_RETRY_DELAY_MS
          );
    const safeMs = Number.isFinite(rawMs) ? Math.max(0, rawMs) : PreMountRollbackRecoveryHelper.DEFAULT_BURST_RETRY_DELAY_MS;
    if (safeMs <= 0) {
      if (ctrl?.state) ctrl.state.burstCountdownRemainingSec = 0;
      return !ctrl?._pauseRequested;
    }

    let remainingMs = safeMs;
    const chipPrefix = reStagedCount > 0 ? `re-staged ${reStagedCount} wiped chip(s) · ` : "";
    const alertSuffix = alertText ? ` (${alertText})` : "";
    while (remainingMs > 0 && !ctrl?._pauseRequested) {
      const remSec = Math.max(1, Math.ceil(remainingMs / 1000));
      if (ctrl?.state) {
        ctrl.state.burstCountdownRemainingSec = remSec;
        ctrl.state.statusDetail = `⏳ Rate-burst backoff (${remSec}s) — ${chipPrefix}auto-retrying 1/1${alertSuffix}`;
      }
      ctrl?._emitStateChange?.();
      const stepMs = Math.min(1000, remainingMs);
      await ctrl._sleep(stepMs);
      remainingMs -= stepMs;
    }
    if (ctrl?.state) ctrl.state.burstCountdownRemainingSec = 0;
    ctrl?._emitStateChange?.();
    return !ctrl?._pauseRequested;
  }

  /** Runs a cancel-aware same-model refusal retry countdown (4s, 120s, or 300s). */
  static async runNeonBackoffCountdown(ctrl, totalDelayMs = null, reStagedCount = 0, alertText = "", strike = 1) {
    const maxRetries = RefusalStrikeLedger.MAX_AUTO_RETRIES;
    const effStrike = Math.max(1, Number(strike) || 1);
    const safeMs =
      totalDelayMs !== null && totalDelayMs !== undefined && Number.isFinite(Number(totalDelayMs))
        ? Math.max(0, Math.round(Number(totalDelayMs)))
        : RefusalStrikeLedger.getRetryDelayMs(effStrike) ?? RefusalStrikeLedger.RETRY_BACKOFF_MS[0];
    if (safeMs <= 0) {
      if (ctrl?.state) ctrl.state.neonBackoffRemainingSec = 0;
      return !ctrl?._pauseRequested;
    }

    let remainingMs = safeMs;
    const chipPrefix = reStagedCount > 0 ? `re-staged ${reStagedCount} wiped chip(s) · ` : "";
    const alertSuffix = alertText ? ` (${alertText})` : "";
    while (remainingMs > 0 && !ctrl?._pauseRequested) {
      const remSec = Math.max(1, Math.ceil(remainingMs / 1000));
      if (ctrl?.state) {
        ctrl.state.neonBackoffRemainingSec = remSec;
        ctrl.state.statusDetail = `⏳ Refusal stub backoff (${remSec}s) — ${chipPrefix}same-model retry Strike ${effStrike}/${maxRetries}${alertSuffix}`;
      }
      ctrl?._emitStateChange?.();
      const stepMs = Math.min(1000, remainingMs);
      await ctrl._sleep(stepMs);
      remainingMs -= stepMs;
    }
    if (ctrl?.state) ctrl.state.neonBackoffRemainingSec = 0;
    ctrl?._emitStateChange?.();
    return !ctrl?._pauseRequested;
  }

  static _isNeonStubFailure(poll = null, classified = null, settleRes = null, lastNow = null) {
    if (poll?.refusalStubDetected || lastNow?.refusalStubDetected) return true;
    if (lastNow && RefusalStrikeLedger.isRefusalTurn(lastNow)) return true;
    const texts = [
      classified?.alertText,
      classified?.reasonLabel,
      settleRes?.reasonLabel,
      lastNow?.rawVisibleText,
      lastNow?.explicitErrorText,
    ];
    return texts.some((txt) => RefusalStrikeLedger.isRefusalText(txt));
  }

  static async _handleNeonStubFailure(ctrl, { poll, classified, lastNow, gear, origPrompt, specs, wipedChips, runId }) {
    const maxRetries = RefusalStrikeLedger.MAX_AUTO_RETRIES;
    const turnNum = Number(lastNow?.turnNumber) || (ctrl?.getTurns?.()?.length || 0) + 1;
    const strike =
      ctrl?.recoveryTracker && ctrl.recoveryTracker.refusalStrikes instanceof Map
        ? RefusalStrikeLedger.recordStrike(ctrl.recoveryTracker, turnNum)
        : (Number(ctrl?.state?.neonStubStrikeCount) || 0) + 1;
    if (ctrl?.state) ctrl.state.neonStubStrikeCount = strike;

    const parsedGear = GemxConfig.parsePromptGearTag(origPrompt);
    const effGear = gear || (parsedGear !== "NONE" ? parsedGear : "HIGH");
    const retrySpecs = poll?.hasNewUserTurn && !(Number(poll?.wipedChipCount) > 0) ? [] : specs;
    const expectedOpt = !poll?.hasNewUserTurn && origPrompt ? { expectedExistingPrompt: origPrompt } : {};
    const routing = RefusalStrikeLedger.getStrike1Routing(strike);
    const retryPrompt = RefusalStrikeLedger.formatRetryDraft(origPrompt, "", { sprintController: ctrl });

    if (strike > maxRetries || !routing) {
      if (wipedChips > 0 && retrySpecs.length > 0) {
        await PreMountRollbackRecoveryHelper.reStageWipedSpecsIfNeeded(ctrl, retrySpecs, origPrompt, effGear);
      }
      if (ctrl?.state) {
        ctrl.state.pendingOutbound = {
          gear: effGear,
          allowFamilySwitch: false,
          forcePickerReselect: false,
          prompt: retryPrompt,
          fileSpecs: retrySpecs,
          outboundKind: "neon_stub_escalation",
          ...expectedOpt,
        };
      }
      const msg = `Paused after Strike ${strike}/${maxRetries} refusal stub — click Resume to retry.`;
      ctrl._setStatus(ctrl.constructor.STATUS.PAUSED_STREAM_ERROR, msg);
      ctrl.onNotify?.(msg, true);
      return null;
    }

    const backoffMs = routing.retryDelayMs;
    const reStaged =
      wipedChips > 0 && retrySpecs.length > 0
        ? await PreMountRollbackRecoveryHelper.reStageWipedSpecsIfNeeded(ctrl, retrySpecs, origPrompt, effGear)
        : 0;
    ctrl._persistState?.();
    ctrl.onNotify?.(
      `⏳ Refusal stub detected (Strike ${strike}/${maxRetries}) — same-model retry in ${Math.ceil(backoffMs / 1000)}s…`,
      false
    );
    const okAfterWait = await PreMountRollbackRecoveryHelper.runNeonBackoffCountdown(
      ctrl,
      backoffMs,
      reStaged,
      classified?.alertText || "",
      strike
    );
    if (!okAfterWait || (runId && !ctrl._isLoopRunActive(runId))) return null;
    return {
      type: "SEND_OUTBOUND",
      gear: effGear,
      allowFamilySwitch: false,
      forcePickerReselect: false,
      sameModel: true,
      refusalStrike: strike,
      backoffMs,
      prompt: retryPrompt,
      fileSpecs: retrySpecs,
      outboundKind: "neon_stub_escalation",
      ...expectedOpt,
    };
  }

  static async _handleRateBurstFailure(ctrl, { poll, classified, gear, origPrompt, specs, wipedChips, runId }) {
    const retryPrompt = poll?.hasNewModelTurn
      ? FailedTurnRecoveryTracker.buildRetryDraft({
          originalPrompt: origPrompt,
          reasonLabel: classified?.reasonLabel || "rate burst",
          band: ctrl?.getLedger?.()?.band || "GREEN",
          batchId: (!ctrl?.state?.inFinalAllGate && ctrl?.getCurrentBatch?.()?.id) || "",
          customTemplates: ctrl?.injector?.promptTemplates || null,
        })
      : origPrompt;
    const retrySpecs = poll?.hasNewUserTurn && !(Number(poll?.wipedChipCount) > 0) ? [] : specs;
    const expectedOpt = !poll?.hasNewUserTurn && origPrompt ? { expectedExistingPrompt: origPrompt } : {};

    if ((Number(ctrl?.state?.burstRetryCount) || 0) < 1) {
      ctrl.state.burstRetryCount = (Number(ctrl.state.burstRetryCount) || 0) + 1;
      const reStaged =
        wipedChips > 0 && retrySpecs.length > 0
          ? await PreMountRollbackRecoveryHelper.reStageWipedSpecsIfNeeded(ctrl, retrySpecs, origPrompt, gear)
          : 0;
      ctrl._persistState?.();
      ctrl.onNotify?.(
        `⏳ Rate burst detected${reStaged > 0 ? ` (re-staged ${reStaged} wiped chip(s))` : ""} — auto-retrying in 45s (1/1)…`,
        false
      );
      const okAfterWait = await PreMountRollbackRecoveryHelper.runBurstCountdown(
        ctrl,
        null,
        reStaged,
        classified?.alertText || ""
      );
      if (!okAfterWait || (runId && !ctrl._isLoopRunActive(runId))) return null;
      return {
        type: "SEND_OUTBOUND",
        gear,
        prompt: retryPrompt,
        fileSpecs: retrySpecs,
        outboundKind: "burst_retry",
        ...expectedOpt,
      };
    }

    if (wipedChips > 0 && retrySpecs.length > 0) {
      await PreMountRollbackRecoveryHelper.reStageWipedSpecsIfNeeded(ctrl, retrySpecs, origPrompt, gear);
    }
    ctrl.state.pendingOutbound = { gear, prompt: retryPrompt, fileSpecs: retrySpecs, outboundKind: "burst_retry", ...expectedOpt };
    const msg = `Paused after 1/1 45s burst retry (${classified?.reasonLabel || "rate burst"}) — click Resume to retry.`;
    ctrl._setStatus(ctrl.constructor.STATUS.PAUSED_QUOTA, msg);
    ctrl.onNotify?.(msg, true);
    return null;
  }

  static async _handleUploadOrQuotaFailure(ctrl, { kind, settleRes, poll, classified, gear, origPrompt, specs, wipedChips }) {
    const expectedOpt = !poll?.hasNewUserTurn && origPrompt ? { expectedExistingPrompt: origPrompt } : {};
    if (kind === "ERROR_UPLOAD_SESSION") {
      const reStaged =
        specs.length > 0
          ? await PreMountRollbackRecoveryHelper.reStageWipedSpecsIfNeeded(ctrl, specs, origPrompt, gear)
          : 0;
      ctrl.state.pendingOutbound = { gear, prompt: origPrompt, fileSpecs: specs, outboundKind: "upload_session_retry", ...expectedOpt };
      const guidance = PreMountRollbackRecoveryHelper.formatUploadSessionGuidance(classified?.alertText || "", reStaged);
      ctrl._setStatus(ctrl.constructor.STATUS.PAUSED_STREAM_ERROR, guidance);
      ctrl.onNotify?.(guidance, true);
      return null;
    }

    const reStaged =
      !poll?.hasNewUserTurn && wipedChips > 0 && specs.length > 0
        ? await PreMountRollbackRecoveryHelper.reStageWipedSpecsIfNeeded(ctrl, specs, origPrompt, gear)
        : 0;
    if (!poll?.hasNewUserTurn && origPrompt) {
      ctrl.state.pendingOutbound = { gear, prompt: origPrompt, fileSpecs: specs, outboundKind: "quota_tier_halt", ...expectedOpt };
    }
    const baseLbl = classified?.reasonLabel || settleRes?.reasonLabel || "Paused on Gemini tier quota limit.";
    const detail = reStaged > 0 ? `${baseLbl} (re-staged ${reStaged} wiped chip(s) unsent)` : baseLbl;
    ctrl._setStatus(ctrl.constructor.STATUS.PAUSED_QUOTA, detail);
    ctrl.onNotify?.(ctrl.state.statusDetail, true);
    return null;
  }

  /** Handles pre-mount/turn WAIT_STREAM failures across burst, upload-session, quota-tier, Neon stub, and stream retries. */
  static async handleWaitStreamFailure(ctrl, settleRes = {}, outboundCtx = null, runId = 0) {
    const poll = settleRes?.poll || null;
    const classified = PreMountRollbackRecoveryHelper.classifyPollFailure(
      poll,
      settleRes?.reasonLabel || settleRes?.reason || ""
    );
    const kind = classified?.kind || (settleRes?.reason === "QUOTA_ERROR" ? "ERROR_QUOTA_TIER" : "STREAM_ERROR");
    const lastOut = outboundCtx || ctrl?.state?.lastOutbound || { gear: "HIGH", prompt: "", fileSpecs: [] };
    const gear = lastOut.gear || "HIGH";
    const origPrompt = String(lastOut.prompt || "");
    const specs = PreMountRollbackRecoveryHelper.resolveRollbackFileSpecs(ctrl, lastOut, poll);
    const wipedChips = Math.max(
      Number(poll?.wipedChipCount) || 0,
      !poll?.hasNewUserTurn && specs.length > 0 ? specs.length : 0
    );

    if (ctrl?.state) {
      ctrl.state.lastErrorDisambiguation = kind;
      ctrl.state.burstCountdownRemainingSec = 0;
      ctrl.state.neonBackoffRemainingSec = 0;
      if (classified?.preMountRollback || wipedChips > 0) {
        ctrl.state.lastRollbackTelemetry = {
          kind,
          wipedChipCount: wipedChips,
          restoredEditorChars: classified?.restoredEditorChars || 0,
          alertText: classified?.alertText || settleRes?.reasonLabel || "",
        };
      }
    }

    const ctx = { kind, settleRes, poll, classified, gear, origPrompt, specs, wipedChips, runId };
    if (kind === "ERROR_RATE_BURST") {
      return await PreMountRollbackRecoveryHelper._handleRateBurstFailure(ctrl, ctx);
    }
    if (kind === "ERROR_UPLOAD_SESSION" || kind === "ERROR_QUOTA_TIER" || settleRes?.reason === "QUOTA_ERROR") {
      return await PreMountRollbackRecoveryHelper._handleUploadOrQuotaFailure(ctrl, ctx);
    }

    const turnsNow = ctrl?.getTurns?.() || [];
    const lastNow = turnsNow.length > 0 ? turnsNow[turnsNow.length - 1] : null;
    if (PreMountRollbackRecoveryHelper._isNeonStubFailure(poll, classified, settleRes, lastNow)) {
      return await PreMountRollbackRecoveryHelper._handleNeonStubFailure(ctrl, { ...ctx, lastNow });
    }
    const step = ctrl._buildStreamRetryNextStep(settleRes?.reasonLabel || settleRes?.reason, poll, lastNow);
    if (!step && !poll?.hasNewUserTurn && wipedChips > 0 && specs.length > 0) {
      await PreMountRollbackRecoveryHelper.reStageWipedSpecsIfNeeded(ctrl, specs, origPrompt, gear);
    }
    return step;
  }
}
