/**
 * Persists committed upload names across virtual scroll, purges prior-batch
 * discovery specs on advance, and handles effort-drop HARD STOP retries.
 */

import { FailedTurnRecoveryTracker } from "./FailedTurnRecoveryTracker.js";
import { GemxConfig } from "./GemxConfig.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintOoTrimHelper } from "./SprintOoTrimHelper.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";

const OWNER_BY_STATE = new WeakMap();
const EFFORT_HARD_STOP_RE =
  /HARD(?:\s|_|-)+STOP\s*(?:\u2014|\u2013|-|:)\s*(?:CARBON\s+HIGH\s+VERIFICATION\s+FAILED\b|[^\n]*Runtime\s+Effort\s*:\s*(?:0\.0\d|0\.10\b|Low\b|Minimal\b))/i;

/** Coordinates committed upload tracking, batch spec purges, and retry hooks. */
export class SprintUploadScope {
  /** Record settled and outbound upload filenames onto controller and injector. */
  static recordCommittedUploads(ctrl, extraSpecs = []) {
    if (!ctrl) return [];
    const turns = typeof ctrl.getTurns === "function" ? ctrl.getTurns() || [] : [];
    const namesSet = SprintRecoveryCleaner.collectCommittedUploadNames({
      turns,
      sprintController: ctrl,
      injector: ctrl.injector || null,
      committedUploadNames: Array.isArray(extraSpecs) ? extraSpecs : [],
    });
    const list = Array.from(namesSet).slice(-256);
    if (ctrl.state && typeof ctrl.state === "object") {
      const prev = Array.isArray(ctrl.state.committedUploadNames)
        ? ctrl.state.committedUploadNames
        : [];
      const changed = list.length !== prev.length || list.some((v, idx) => prev[idx] !== v);
      ctrl.state.committedUploadNames = list;
      if (changed && extraSpecs.length > 0) ctrl._persistState?.();
    }
    if (list.length > 0) ctrl.injector?._recordCommittedUploads?.(list);
    return list;
  }

  /** Purge staged discovery turn specs across state, read, and probe cards. */
  static purgeBatchDiscoverySpecs(ctrl, nextBatchId = "") {
    if (!ctrl) return;
    if (ctrl.state && typeof ctrl.state === "object") {
      ctrl.state.stagedTurnFileSpecs = {};
    }
    const sprintId = String(
      ctrl.state?.plan?.sprint_id || ctrl.state?.seedManifest?.sprint_id || ""
    ).trim();
    const keepBid = String(nextBatchId || "").trim();
    const rc = ctrl.readController;
    if (rc && typeof rc === "object") {
      rc.setActiveSprintScope?.(sprintId, keepBid, { purgeStaged: true });
      if (rc.stagedTurnSpecs instanceof Map) {
        for (const [k, rec] of Array.from(rc.stagedTurnSpecs.entries())) {
          if (!keepBid || String(rec?.batchId || "").trim() !== keepBid) {
            rc.stagedTurnSpecs.delete(k);
          }
        }
        rc._persistStagedTurnSpecs?.();
      }
      if (rc.cardStates instanceof Map) {
        for (const st of rc.cardStates.values()) {
          if (st && Array.isArray(st.lastFileSpecs)) st.lastFileSpecs = [];
        }
      }
    }
    const pc = ctrl.probeController;
    if (pc && typeof pc === "object") {
      if (pc.cardStates instanceof Map) {
        for (const st of pc.cardStates.values()) {
          if (!st || typeof st !== "object") continue;
          if (Array.isArray(st.lastFileSpecs)) st.lastFileSpecs = [];
          if (Array.isArray(st.stagedFileSpecs)) st.stagedFileSpecs = [];
        }
      }
      if (pc.stagedTurnSpecs instanceof Map) pc.stagedTurnSpecs.clear();
    }
    if (ctrl.recoveryTracker?.stagedTurnSpecs instanceof Map) {
      for (const rec of ctrl.recoveryTracker.stagedTurnSpecs.values()) {
        if (rec && typeof rec === "object") rec.committed = true;
      }
    }
  }

  /** Install idempotent commit and retry-filter hooks on controller prototype. */
  static installCommitAndRetryHooks(ctrl) {
    const proto = ctrl?.constructor?.prototype;
    if (!proto || proto === Object.prototype) return;
    if (
      typeof proto._markSettledTurnSpecsCommitted === "function" &&
      !proto._wmcCommitUploadsHooked
    ) {
      const origMark = proto._markSettledTurnSpecsCommitted;
      proto._markSettledTurnSpecsCommitted = function _markSettledWithUploads(turnNum) {
        const committing = [];
        const maxT = Math.max(1, Number(turnNum) || 1);
        for (const [k, arr] of Object.entries(this.state?.stagedTurnFileSpecs || {})) {
          if (Array.isArray(arr) && (!turnNum || Number(k) <= maxT)) committing.push(...arr);
        }
        if (!this.state?.pendingOutbound && Array.isArray(this.state?.lastOutbound?.fileSpecs)) {
          committing.push(...this.state.lastOutbound.fileSpecs);
        }
        if (typeof this.readController?.getStagedTurnSpecs === "function") {
          committing.push(...(this.readController.getStagedTurnSpecs(turnNum) || []));
          committing.push(...(this.readController.getStagedTurnSpecs() || []));
        }
        if (this.hasPlan?.() && Array.isArray(this.state?.seedFileSpecs)) {
          committing.push(...this.state.seedFileSpecs);
        }
        SprintUploadScope.recordCommittedUploads(this, committing);
        this.readController?.markStagedTurnSpecsCommitted?.();
        return origMark.call(this, turnNum);
      };
      proto._wmcCommitUploadsHooked = true;
    }
    if (
      typeof proto._resolveUncommittedRetrySpecs === "function" &&
      !proto._wmcFilterCommittedHooked
    ) {
      const origResolve = proto._resolveUncommittedRetrySpecs;
      proto._resolveUncommittedRetrySpecs = function _resolveFilteredSpecs(lastOut, targetTurn) {
        const raw = origResolve.call(this, lastOut, targetTurn);
        const seedNames = this.hasPlan?.()
          ? SprintRecoveryCleaner.collectCommittedUploadNames({
              committedUploadNames: this.state?.seedFileSpecs || [],
            })
          : null;
        const nonSeed = (Array.isArray(raw) ? raw : []).filter((sp) => {
          if (!seedNames || seedNames.size === 0) return true;
          const spNames = SprintRecoveryCleaner.collectCommittedUploadNames({
            committedUploadNames: [sp],
          });
          return !Array.from(spNames).some((n) => seedNames.has(n));
        });
        return FailedTurnRecoveryTracker.filterUncommittedSpecs(
          nonSeed,
          this.getTurns?.() || [],
          targetTurn?.turnNumber ?? null,
          { sprintController: this, injector: this.injector || null }
        );
      };
      proto._wmcFilterCommittedHooked = true;
    }
  }

  /** Bind ReadCardController sprint scope and register state owner reference. */
  static bindReadControllerScope(ctrl, captureTokenFn) {
    SprintOoTrimHelper.ensureControllerHooks(ctrl);
    SprintUploadScope.installCommitAndRetryHooks(ctrl);
    if (ctrl?.state && typeof ctrl.state === "object") {
      OWNER_BY_STATE.set(ctrl.state, ctrl);
    }
    SprintUploadScope.recordCommittedUploads(ctrl);
    const rc = ctrl?.readController;
    if (rc && typeof rc === "object" && typeof rc.sprintScopeGetter !== "function") {
      rc.sprintScopeGetter = () => (ctrl.hasPlanOrSeed?.() ? captureTokenFn(ctrl) : {});
    }
    SprintUploadScope.syncReadScope(ctrl, undefined, captureTokenFn);
  }

  /** Synchronize active (sprintId, batchId) scope and purge on batch change. */
  static syncReadScope(ctrl, explicitBatchId = undefined, captureTokenFn = null) {
    const live = typeof captureTokenFn === "function" ? captureTokenFn(ctrl) : { sprintId: "", batchId: "" };
    const batchId =
      explicitBatchId !== undefined ? String(explicitBatchId || "").trim() : live.batchId;
    const prevBatchId = String(ctrl?._activeReadScopeBatchId || "").trim();
    const batchChanged = Boolean(
      explicitBatchId !== undefined || (prevBatchId && batchId && prevBatchId !== batchId)
    );
    if (batchChanged) {
      SprintUploadScope.recordCommittedUploads(ctrl);
      SprintUploadScope.purgeBatchDiscoverySpecs(ctrl, batchId);
    } else {
      ctrl?.readController?.setActiveSprintScope?.(live.sprintId, batchId);
    }
    if (ctrl && typeof ctrl === "object" && batchId) ctrl._activeReadScopeBatchId = batchId;
    return { sprintId: live.sprintId, batchId };
  }

  /** Reset per-batch progress and purge discovery specs while keeping commits. */
  static resetBatchGateProgress(state, nextBatchId = null, ctrl = null) {
    if (!state || typeof state !== "object") return;
    const owner = ctrl || OWNER_BY_STATE.get(state) || null;
    if (owner) SprintUploadScope.recordCommittedUploads(owner);
    const preserved = Array.isArray(state.committedUploadNames)
      ? state.committedUploadNames.slice(-256)
      : [];
    Object.assign(state, {
      verifiedBatchFiles: [],
      authorizedCallerTestFiles: [],
      failingCallerTestFiles: [],
      lastStagedPromptHeader: null,
      lastVerifiedBatchFileCount: 0,
      lastProgressBatchId: nextBatchId || null,
      activeBatchAppliedBlockIds: [],
      activeBatchAppliedBlocks: [],
      stagedTurnFileSpecs: {},
      committedUploadNames: preserved,
      syntaxRepairAttempts: 0,
      testRepairAttempts: 0,
      inQuarantineRepair: false,
      in422QuarantineRepair: false,
      inTestRepair: false,
      probeSubturnCount: 0,
      streamRetryCount: 0,
      hardStopRetryCount: 0,
      hardStopRetryTurns: {},
      missingFilesPromptCount: 0,
      lastTestedIngestSeq: 0,
      lastTestedFileDigests: {},
      appliedFileDigests: {},
      repairDiskWriteCount: 0,
    });
    SprintOoTrimHelper.resetOoTrimState(state);
    if (owner) SprintUploadScope.purgeBatchDiscoverySpecs(owner, nextBatchId || "");
  }

  static async _verifyEffortPickerReselect(ctrl, retryGear, targetModel = "") {
    if (typeof ctrl?.runtimeMessenger !== "function") return { skipped: true, verified: true, pillRes: null };
    try {
      const pillRes = await ctrl.runtimeMessenger({
        type: GemxConfig.MSG.ENSURE_THINKING_IN_TAB,
        targetLevel: retryGear,
        ...(targetModel ? { targetModel } : {}),
        verifyOnly: false,
        allowFamilySwitch: true,
        forcePickerReselect: true,
      });
      if (pillRes?.verified) {
        ctrl.onVerifiedEffort?.(retryGear);
        return { skipped: false, verified: true, pillRes };
      }
      return { skipped: false, verified: false, pillRes: pillRes || null };
    } catch (err) {
      return { skipped: false, verified: false, pillRes: null, error: err?.message || String(err) };
    }
  }

  /** Force verified picker re-selection and auto-retry once on effort-drop HARD STOP. */
  static async maybeAutoRetryEffortHardStop(ctrl, poll, lastTurn, outboundCtx = null, provenance = {}) {
    const combined = [
      lastTurn?.rawVisibleText,
      lastTurn?.responseText,
      lastTurn?.explicitErrorText,
      ...(poll?.activeErrorTexts || []),
    ]
      .filter(Boolean)
      .join("\n");
    if (!EFFORT_HARD_STOP_RE.test(combined)) return { isEffortHardStop: false, nextStep: null };
    const fallback = ctrl.getCurrentBatch?.()
      ? ctrl._buildCurrentBatchStepSpec?.()
      : ctrl.hasSeed?.()
      ? ctrl._buildSeedPlannerOutboundSpec?.()
      : { gear: "HIGH", prompt: "", fileSpecs: [] };
    const baseOut = outboundCtx?.prompt
      ? outboundCtx
      : ctrl.state?.lastOutbound?.prompt
      ? ctrl.state.lastOutbound
      : fallback;
    const retryGear = baseOut?.gear || "HIGH";
    const targetModel = String(
      baseOut?.model || ctrl.state?.activeModel || ctrl.getCurrentBatch?.()?.model || ctrl.state?.plan?.model || ""
    ).trim();
    const exactPrompt = String(baseOut?.prompt || lastTurn?.promptText || "");
    const baseSpecs = ctrl._resolveUncommittedRetrySpecs?.(baseOut, lastTurn) || baseOut?.fileSpecs || [];
    const hydrated = ctrl.hasPlan?.()
      ? await SprintBatchHydrator.hydrateRetryStepSpec(
          ctrl,
          { gear: retryGear, prompt: exactPrompt, fileSpecs: baseSpecs },
          provenance
        )
      : { gear: retryGear, prompt: exactPrompt, fileSpecs: baseSpecs };
    const turnNum = Number(lastTurn?.turnNumber) || 0;
    const retriedMap = ctrl.state?.hardStopRetryTurns || {};
    const stagePendingAndPause = async (pauseMsg) => {
      if (ctrl.state) {
        ctrl.state.pendingOutbound = {
          gear: retryGear,
          ...(targetModel ? { model: targetModel } : {}),
          allowFamilySwitch: true,
          forcePickerReselect: true,
          prompt: hydrated.prompt,
          fileSpecs: hydrated.fileSpecs || [],
          outboundKind: "hard_stop_retry",
        };
      }
      if (pauseMsg) {
        ctrl._setStatus?.(ctrl.constructor?.STATUS?.PAUSED_QUOTA_WINDOW || ctrl.constructor?.STATUS?.PAUSED || "PAUSED", pauseMsg);
        ctrl.onNotify?.(pauseMsg, true);
      }
      try {
        if ((hydrated.fileSpecs || []).length > 0 && typeof ctrl.injector?.stageSpecsInComposer === "function") {
          await ctrl.injector.stageSpecsInComposer(hydrated.fileSpecs, hydrated.prompt);
        } else {
          await ctrl.injector?.stageRetryPromptInComposer?.(hydrated.prompt);
        }
      } catch (_) {}
    };
    if ((Number(ctrl.state?.hardStopRetryCount) || 0) >= 1 || (turnNum > 0 && Boolean(retriedMap[String(turnNum)]))) {
      await stagePendingAndPause("");
      return { isEffortHardStop: true, exhausted: true, nextStep: null };
    }
    if (ctrl.state) {
      Object.assign(ctrl.state, {
        hardStopRetryCount: 1,
        hardStopRetryTurns: { ...retriedMap, ...(turnNum > 0 ? { [String(turnNum)]: true } : {}) },
        ...(turnNum > 0
          ? { lastProcessedTurnNumber: Math.max(Number(ctrl.state.lastProcessedTurnNumber) || 0, turnNum) }
          : {}),
      });
      ctrl._persistState?.();
    }
    const baseMs = Number.isFinite(ctrl.hardStopRetryDelayMs) ? Math.max(0, Number(ctrl.hardStopRetryDelayMs)) : 3000;
    await ctrl._sleep?.(baseMs >= 1000 ? baseMs + Math.floor(Math.random() * 601) - 300 : baseMs);
    const pick = await SprintUploadScope._verifyEffortPickerReselect(ctrl, retryGear, targetModel);
    if (!pick.verified) {
      const detail = pick.error || pick.pillRes?.error || pick.pillRes?.statusCode || "picker not verified";
      await stagePendingAndPause(`Paused after Effort-0.05 HARD STOP: verified [${retryGear}] picker re-selection failed (${detail}).`);
      return { isEffortHardStop: true, exhausted: false, pickerVerificationFailed: true, pillResult: pick.pillRes, nextStep: null };
    }
    ctrl.onNotify?.(`🔄 Effort-drop HARD STOP detected — re-selected [${retryGear}] picker & auto-retrying (1/1)…`, false);
    return {
      isEffortHardStop: true,
      exhausted: false,
      nextStep: {
        type: "SEND_OUTBOUND",
        gear: retryGear,
        ...(targetModel ? { model: targetModel } : {}),
        verifyOnly: false,
        allowFamilySwitch: true,
        forcePickerReselect: true,
        prompt: hydrated.prompt,
        fileSpecs: hydrated.fileSpecs || [],
        outboundKind: "hard_stop_retry",
        hydratedBatchId: ctrl.getCurrentBatch?.()?.id || "",
      },
    };
  }
}
