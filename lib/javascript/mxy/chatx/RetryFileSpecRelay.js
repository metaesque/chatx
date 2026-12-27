/** Preserves, deduplicates, and forwards model, tier, and fileSpecs across aborted-turn retries. */

import { FailedTurnRecoveryTracker } from "./FailedTurnRecoveryTracker.js";
import { SprintExecutionGatekeeper } from "./SprintExecutionGatekeeper.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";

function _firstStr(...vals) {
  for (const v of vals) {
    const s = String(v || "").trim();
    if (s) return s;
  }
  return "";
}

/** Relays uncommitted retry fileSpecs and model/tier routing onto aborted-turn retries. */
export class RetryFileSpecRelay {
  /** Clones and filters valid fileSpec objects while deduplicating by path or filename. */
  static normalizeFileSpecs(rawSpecs = []) {
    const out = [];
    const seen = new Set();
    for (const sp of Array.isArray(rawSpecs) ? rawSpecs : []) {
      if (!sp || typeof sp !== "object") continue;
      const key = String(
        sp.rel_path || sp.uploadName || sp.upload_name || sp.safeName || sp.name || sp.sha256_12 || ""
      )
        .trim()
        .toLowerCase();
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.push({ ...sp });
    }
    return out;
  }

  /** Collects candidate uncommitted fileSpecs from spec, outbound records, turn, and trackers. */
  static collectCandidateSpecs({
    spec = null,
    lastOut = null,
    pendingOutbound = null,
    targetTurn = null,
    stagedTurnFileSpecs = null,
    seedFileSpecs = null,
    hasPlan = false,
    recoveryTracker = null,
    readController = null,
    probeController = null,
    turnNumber = 1,
    scope = null,
  } = {}) {
    const tNum = Math.max(1, Number(turnNumber) || 1);
    const keepLastOut = Boolean(
      Array.isArray(lastOut?.fileSpecs) && (!hasPlan || lastOut.outboundKind !== "seed_turn0")
    );
    const keepPending = Boolean(
      Array.isArray(pendingOutbound?.fileSpecs) &&
        (!hasPlan || pendingOutbound.outboundKind !== "seed_turn0")
    );
    const candidates = [
      ...(Array.isArray(spec?.fileSpecs) ? spec.fileSpecs : []),
      ...(Array.isArray(targetTurn?.failureVerdict?.spec?.fileSpecs)
        ? targetTurn.failureVerdict.spec.fileSpecs
        : []),
      ...(Array.isArray(targetTurn?.spec?.fileSpecs) ? targetTurn.spec.fileSpecs : []),
      ...(keepLastOut ? lastOut.fileSpecs : []),
      ...(keepPending ? pendingOutbound.fileSpecs : []),
      ...(Array.isArray(stagedTurnFileSpecs?.[String(tNum)])
        ? stagedTurnFileSpecs[String(tNum)]
        : []),
      ...(typeof recoveryTracker?.getUncommittedSpecsForTurn === "function"
        ? recoveryTracker.getUncommittedSpecsForTurn(tNum)
        : []),
      ...(Array.isArray(targetTurn?.stagedFileSpecs) ? targetTurn.stagedFileSpecs : []),
      ...(Array.isArray(targetTurn?.fileSpecs) ? targetTurn.fileSpecs : []),
      ...(typeof readController?.getStagedTurnSpecs === "function"
        ? readController.getStagedTurnSpecs(tNum, scope || {})
        : []),
      ...(!hasPlan && Array.isArray(seedFileSpecs) ? seedFileSpecs : []),
    ];
    if (probeController?.cardStates instanceof Map) {
      for (const st of probeController.cardStates.values()) {
        if (st && Number(st.turnNumber) === tNum - 1 && Array.isArray(st.lastFileSpecs)) {
          candidates.push(...st.lastFileSpecs);
        }
      }
    }
    const seedNames =
      hasPlan && Array.isArray(seedFileSpecs) && seedFileSpecs.length > 0
        ? SprintRecoveryCleaner.collectCommittedUploadNames({ committedUploadNames: seedFileSpecs })
        : null;
    const isolated = seedNames && seedNames.size > 0
      ? candidates.filter((sp) => {
          const names = SprintRecoveryCleaner.collectCommittedUploadNames({
            committedUploadNames: [sp],
          });
          return !Array.from(names).some((n) => seedNames.has(n));
        })
      : candidates;
    return RetryFileSpecRelay.normalizeFileSpecs(isolated);
  }

  /** Collects model, tier, allowFamilySwitch, and uncommitted fileSpecs for aborted-turn retries. */
  static buildAbortedRetryForwardOpts({
    spec = null,
    snap = null,
    turn = null,
    sprintController = null,
    tracker = null,
    readController = null,
    probeController = null,
    injector = null,
    turns = null,
    fileSpecs = null,
    model = "",
    modelSlug = "",
    tier = "",
    allowFamilySwitch = undefined,
    committedUploadNames = null,
    filterSpecsFn = null,
  } = {}) {
    const tNum = Math.max(1, Number(turn?.turnNumber) || 1);
    const state = sprintController?.state || null;
    const lastOut = state?.lastOutbound || null;
    const pending = state?.pendingOutbound || null;
    const hasPlan = Boolean(sprintController?.hasPlan?.());
    const hasSeed = Boolean(sprintController?.hasSeed?.());
    const isSprintContext = Boolean(hasPlan || hasSeed || sprintController?.isActiveOrPaused?.());
    const curBatch = hasPlan && !state?.inFinalAllGate ? sprintController?.getCurrentBatch?.() || null : null;
    const plan = isSprintContext ? state?.plan || null : null;
    const seed = isSprintContext ? state?.seedManifest || null : null;

    const effModel = _firstStr(
      spec?.model,
      model,
      turn?.model,
      lastOut?.model,
      pending?.model,
      curBatch?.model,
      plan?.model,
      plan?.baselineModel,
      seed?.model,
      isSprintContext ? state?.activeModel : "",
      isSprintContext ? state?.baselineModel : ""
    );
    const effModelSlug = _firstStr(
      spec?.modelSlug,
      modelSlug,
      turn?.modelSlug,
      lastOut?.modelSlug,
      pending?.modelSlug
    );
    const effTier = _firstStr(
      spec?.tier,
      tier,
      turn?.tier,
      lastOut?.tier,
      pending?.tier,
      curBatch?.tier,
      plan?.tier,
      seed?.tier
    );
    const rawSwitch = [
      allowFamilySwitch,
      spec?.allowFamilySwitch,
      turn?.allowFamilySwitch,
      lastOut?.allowFamilySwitch,
      pending?.allowFamilySwitch,
    ].find((v) => typeof v === "boolean");
    const effAllowSwitch = rawSwitch !== undefined ? rawSwitch : Boolean(effModel && !spec?.sameModel);

    const effRead = readController || sprintController?.readController || null;
    const effProbe = probeController || sprintController?.probeController || null;
    const explicitSpecs = [
      ...(Array.isArray(fileSpecs) ? fileSpecs : []),
      ...(Array.isArray(spec?.fileSpecs) ? spec.fileSpecs : []),
      ...(!snap?.specsCommitted && Array.isArray(snap?.stagedFileSpecs) ? snap.stagedFileSpecs : []),
    ];
    const candidates = RetryFileSpecRelay.collectCandidateSpecs({
      spec: { ...(spec || {}), fileSpecs: explicitSpecs },
      lastOut,
      pendingOutbound: pending,
      targetTurn: turn,
      stagedTurnFileSpecs: state?.stagedTurnFileSpecs || null,
      seedFileSpecs: state?.seedFileSpecs || null,
      hasPlan,
      recoveryTracker: tracker || sprintController?.recoveryTracker || null,
      readController: effRead,
      probeController: effProbe,
      turnNumber: tNum,
    });
    const allTurns = Array.isArray(turns) ? turns : sprintController?.getTurns?.() || [];
    const filterFn = typeof filterSpecsFn === "function" ? filterSpecsFn : FailedTurnRecoveryTracker.filterUncommittedSpecs;
    const filteredSpecs = filterFn(candidates, allTurns, tNum, {
      sprintController,
      injector: injector || sprintController?.injector || null,
      committedUploadNames,
    });
    return {
      ...(effModel ? { model: effModel } : {}),
      ...(effModel && effModelSlug ? { modelSlug: effModelSlug } : {}),
      ...(effTier ? { tier: effTier } : {}),
      allowFamilySwitch: Boolean(effAllowSwitch),
      fileSpecs: filteredSpecs,
    };
  }

  /** Resolves uncommitted retry fileSpecs for a SprintController aborted turn. */
  static resolveForController(ctrl, lastOut = null, targetTurn = null, extraSpec = null) {
    const allTurns = ctrl?.getTurns?.() || [];
    const tNum =
      Number(targetTurn?.turnNumber) ||
      (allTurns.length > 0 ? Number(allTurns[allTurns.length - 1]?.turnNumber) || 1 : 1);
    const hasPlan = Boolean(ctrl?.hasPlan?.());
    const scope = ctrl?.hasPlanOrSeed?.()
      ? SprintExecutionGatekeeper._captureBatchCallbackToken(ctrl)
      : {};
    const candidates = RetryFileSpecRelay.collectCandidateSpecs({
      spec: extraSpec,
      lastOut,
      pendingOutbound: ctrl?.state?.pendingOutbound || null,
      targetTurn,
      stagedTurnFileSpecs: ctrl?.state?.stagedTurnFileSpecs || null,
      seedFileSpecs: ctrl?.state?.seedFileSpecs || null,
      hasPlan,
      recoveryTracker: ctrl?.recoveryTracker || null,
      readController: ctrl?.readController || null,
      probeController: ctrl?.probeController || null,
      turnNumber: tNum,
      scope,
    });
    return FailedTurnRecoveryTracker.filterUncommittedSpecs(candidates, allTurns, tNum);
  }

  /** Returns a shallow copy of stepSpec with deduplicated fileSpecs forwarded from sourceOrSpecs. */
  static forwardToStep(stepSpec = {}, sourceOrSpecs = null) {
    const base = stepSpec && typeof stepSpec === "object" ? { ...stepSpec } : {};
    const extra = Array.isArray(sourceOrSpecs)
      ? sourceOrSpecs
      : Array.isArray(sourceOrSpecs?.fileSpecs)
      ? sourceOrSpecs.fileSpecs
      : [];
    const existing = Array.isArray(base.fileSpecs) ? base.fileSpecs : [];
    base.fileSpecs = RetryFileSpecRelay.normalizeFileSpecs([...existing, ...extra]);
    return base;
  }
}
