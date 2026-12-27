/**
 * Hidden-tab and fence-aware turn settlement rechecker (up to 1,500ms) and
 * pre-pause Mode B capture auto-ingester for GemX SprintController.
 */

import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { GemxConfig } from "./GemxConfig.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";

const FENCE_OR_MODE_B_RE =
  /```|\[(?:FILE|PATCH|APPEND|MEM|RFQ|SPRINT|SPRINT_UPDATE|READ|PROBE|ATTACH|EXEC|TODO|REM|ADD)(?::|\])/i;

/** Polls late-mounting hidden-tab Mode B blocks and auto-ingests before pauses. */
export class SprintSettlementRechecker {
  static DEFAULT_BASE_RECHECK_MS = 400;
  static DEFAULT_EXTENDED_RECHECK_MS = 1500;
  static DEFAULT_STEP_MS = 275;
  static DEFAULT_STABILIZE_INTERVAL_MS = 1200;
  static DEFAULT_STABILIZE_MAX_INTERVALS = 3;

  /** Bind a host function or controller method safely to its owning receiver. */
  static bindCallable(fn, receiver = globalThis) {
    return BinaryMediaSpecHydrator.bindHostCallable(fn, receiver);
  }

  /** Return a receiver-safe sleep function for ctrl or globalThis.setTimeout. */
  static resolveSleepFn(ctrl = null, explicitSleepFn = null) {
    if (typeof explicitSleepFn === "function") {
      return SprintSettlementRechecker.bindCallable(explicitSleepFn, globalThis);
    }
    if (ctrl && typeof ctrl._sleep === "function") {
      return SprintSettlementRechecker.bindCallable(ctrl._sleep, ctrl);
    }
    const setTimer = SprintSettlementRechecker.bindCallable(globalThis.setTimeout, globalThis);
    return (ms) => new Promise((r) => setTimer(r, Math.max(0, Number(ms) || 0)));
  }

  /** Return true when ctrl's document is currently hidden in the background. */
  static isHiddenTab(ctrl = null) {
    const doc = ctrl?.doc || ctrl?.runtimeCoordinator?.doc || ctrl?.hud?.doc || globalThis.document;
    return Boolean(doc?.hidden === true || doc?.visibilityState === "hidden");
  }

  /** Return true when raw turn text contains fences or Mode B tags awaiting DOM mount. */
  static hasPendingFenceSignals(lastTurn = null, captureBlocks = []) {
    if (!lastTurn || typeof lastTurn !== "object") return false;
    if (Boolean(lastTurn.hasUnclosedFence)) return true;
    if (
      Array.isArray(captureBlocks) &&
      captureBlocks.some((b) => b && (b.allTagsClosed === false || b.isComplete === false))
    ) {
      return true;
    }
    const raw = String(
      lastTurn.rawVisibleText || lastTurn.responseText || lastTurn.markdownText || ""
    );
    return FENCE_OR_MODE_B_RE.test(raw);
  }

  /** Read the current settled turns and captureBlocks snapshot from ctrl. */
  static readTurnSnapshot(ctrl = null) {
    const turns = ctrl?.getTurns?.() || [];
    const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
    const turnNum = (lastTurn && Number.isFinite(lastTurn.turnNumber) && lastTurn.turnNumber) || 0;
    const captureBlocks =
      lastTurn && Array.isArray(lastTurn.captureBlocks)
        ? lastTurn.captureBlocks.filter((b) => b && b.isCaptureBlock)
        : [];
    return { turns, lastTurn, turnNum, captureBlocks };
  }

  /** Touch layout and scroll metrics to flush deferred DOM fence mounts. */
  static forceDomLayoutRead(ctrl = null, lastTurn = null) {
    const doc =
      ctrl?.doc || ctrl?.runtimeCoordinator?.doc || ctrl?.hud?.doc || globalThis.document || null;
    const targets = [];
    const pushUnique = (el) => {
      if (el && typeof el === "object" && !targets.includes(el)) targets.push(el);
    };
    pushUnique(lastTurn?.responseEl);
    pushUnique(lastTurn?.userEl);
    let cur = lastTurn?.responseEl?.parentElement || lastTurn?.responseEl?.parentNode || null;
    for (let depth = 0; cur && depth < 5; depth += 1) {
      pushUnique(cur);
      cur = cur.parentElement || cur.parentNode || null;
    }
    pushUnique(doc?.scrollingElement);
    pushUnique(doc?.documentElement);
    pushUnique(doc?.body);
    let flushedCount = 0;
    let lastScrollHeight = 0;
    let lastOffsetHeight = 0;
    for (const el of targets) {
      try {
        lastOffsetHeight = Number(el.offsetHeight) || lastOffsetHeight;
        lastScrollHeight = Number(el.scrollHeight) || lastScrollHeight;
        void el.clientHeight;
        void el.scrollTop;
        if (typeof el.getBoundingClientRect === "function") el.getBoundingClientRect();
        flushedCount += 1;
      } catch (_) {}
    }
    return { flushedCount, lastScrollHeight, lastOffsetHeight };
  }

  /** Measure current settled response character length for stability polling. */
  static measureResponseChars(lastTurn = null) {
    if (!lastTurn || typeof lastTurn !== "object") return 0;
    const raw = String(
      lastTurn.rawVisibleText ??
        lastTurn.responseText ??
        lastTurn.markdownText ??
        lastTurn.responseEl?.textContent ??
        ""
    );
    if (raw.length > 0) return raw.length;
    return Math.max(0, Number(lastTurn.visibleOutputChars) || 0);
  }

  static _hasUnappliedParseableModeB(ctrl, snap) {
    if (!snap || typeof snap !== "object") return false;
    const inDiscovery = Boolean(ctrl?.hasSeed?.() && !ctrl?.hasPlan?.());
    const isApplied = (bid) =>
      Boolean(bid && (ctrl?._hasBlockApplied?.(bid) || ctrl?.appliedBlockIds?.has?.(bid)));
    const onLastTurn =
      Array.isArray(snap.captureBlocks) &&
      snap.captureBlocks.some(
        (b) =>
          b &&
          b.isCaptureBlock &&
          b.allTagsClosed !== false &&
          !isApplied(b.blockId) &&
          (inDiscovery || !b.isSprintOnlyBlock)
      );
    if (onLastTurn) return true;
    return SprintSettlementRechecker.collectFreshValidModeBBlocks(ctrl, snap.turns).length > 0;
  }

  /** Poll >= 1,200ms confirming stable response chars and zero Mode B blocks. */
  static async confirmPostIdleFenceStability(ctrl, poll = null, opts = {}) {
    SprintSettlementRechecker.forceDomLayoutRead(ctrl);
    ctrl?.onRefreshDom?.();
    let snap = SprintSettlementRechecker.readTurnSnapshot(ctrl);
    SprintSettlementRechecker.forceDomLayoutRead(ctrl, snap.lastTurn);
    let prevChars = SprintSettlementRechecker.measureResponseChars(snap.lastTurn);
    if (SprintSettlementRechecker._hasUnappliedParseableModeB(ctrl, snap)) {
      SprintSettlementRechecker.clearStalePreDiscoveryPending(ctrl, snap.captureBlocks, opts);
      return { ...snap, stabilized: false, foundModeB: true, stableChars: prevChars, polls: 1, elapsedMs: 0 };
    }
    const hardAbort = Boolean(poll?.hardStopDetected || snap.lastTurn?.telemetry?.compacted);
    if (hardAbort || ctrl?._pauseRequested) {
      return { ...snap, stabilized: false, foundModeB: false, stableChars: prevChars, polls: 1, elapsedMs: 0 };
    }
    if (
      ctrl?.postSettleRecheckMs === 0 &&
      opts?.minPollGapMs === undefined &&
      ctrl?.fenceStabilizePollMs === undefined
    ) {
      return { ...snap, stabilized: true, foundModeB: false, stableChars: prevChars, polls: 1, elapsedMs: 0 };
    }
    const gapMs = Math.max(
      SprintSettlementRechecker.DEFAULT_STABILIZE_INTERVAL_MS,
      Number(opts?.minPollGapMs ?? ctrl?.fenceStabilizePollMs) ||
        SprintSettlementRechecker.DEFAULT_STABILIZE_INTERVAL_MS
    );
    const maxIntervals = Math.max(
      1,
      Number(opts?.maxIntervals) || SprintSettlementRechecker.DEFAULT_STABILIZE_MAX_INTERVALS
    );
    const sleepFn = SprintSettlementRechecker.resolveSleepFn(ctrl, opts?.sleepFn);
    let polls = 1;
    let elapsedMs = 0;
    let stabilized = false;
    for (let step = 0; step < maxIntervals && !ctrl?._pauseRequested; step += 1) {
      await sleepFn(gapMs);
      elapsedMs += gapMs;
      polls += 1;
      SprintSettlementRechecker.forceDomLayoutRead(ctrl, snap.lastTurn);
      ctrl?.onRefreshDom?.();
      snap = SprintSettlementRechecker.readTurnSnapshot(ctrl);
      SprintSettlementRechecker.forceDomLayoutRead(ctrl, snap.lastTurn);
      const curChars = SprintSettlementRechecker.measureResponseChars(snap.lastTurn);
      if (SprintSettlementRechecker._hasUnappliedParseableModeB(ctrl, snap)) {
        SprintSettlementRechecker.clearStalePreDiscoveryPending(ctrl, snap.captureBlocks, opts);
        return { ...snap, stabilized: false, foundModeB: true, stableChars: curChars, polls, elapsedMs };
      }
      if (!snap.lastTurn?.isStreaming && curChars === prevChars) {
        stabilized = true;
        prevChars = curChars;
        break;
      }
      prevChars = curChars;
    }
    return { ...snap, stabilized, foundModeB: false, stableChars: prevChars, polls, elapsedMs };
  }

  /** Stabilize a settled turn before retry, missing-block, or incomplete gates. */
  static async settleTurnBeforeErrorOrIncomplete(ctrl, poll = null, opts = {}) {
    return await SprintSettlementRechecker.confirmPostIdleFenceStability(ctrl, poll, opts);
  }

  /** Clear stale repair/retry pendingOutbound when settled turn has READ/PROBE. */
  static clearStalePreDiscoveryPending(ctrl, captureBlocks = null, opts = {}) {
    const rawBlocks = Array.isArray(captureBlocks)
      ? captureBlocks
      : Array.isArray(captureBlocks?.captureBlocks)
      ? captureBlocks.captureBlocks
      : SprintSettlementRechecker.readTurnSnapshot(ctrl).captureBlocks;
    const normBlocks = [];
    for (const b of rawBlocks) {
      if (!b || b.isCaptureBlock === false || b.allTagsClosed === false) continue;
      const channels = Array.isArray(b.channels)
        ? b.channels.map((ch) => String(ch || "").toUpperCase())
        : [];
      normBlocks.push({ ...b, isCaptureBlock: true, channels });
    }
    return SprintRecoveryCleaner.clearStalePendingOnDiscovery(ctrl, normBlocks, opts);
  }

  static _hasAbortSignal(poll, lastTurn) {
    const pollAbort = Boolean(
      poll &&
        (poll.hardStopDetected ||
          poll.quotaErrorDetected ||
          poll.inlineErrorDetected ||
          poll.streamErrorDetected ||
          (Array.isArray(poll.activeErrorTexts) && poll.activeErrorTexts.length > 0))
    );
    const turnAbort = Boolean(lastTurn?.telemetry?.compacted || lastTurn?.explicitErrorText);
    return pollAbort || turnAbort;
  }

  static _isCaptureReady(snap) {
    return (
      snap.captureBlocks.length > 0 &&
      snap.captureBlocks.every((b) => b.allTagsClosed !== false) &&
      !Boolean(snap.lastTurn?.hasUnclosedFence)
    );
  }

  static _isInRepairState(ctrl) {
    return Boolean(
      ctrl?.state?.inTestRepair ||
        ctrl?.state?.inQuarantineRepair ||
        ctrl?.state?.in422QuarantineRepair ||
        ctrl?.state?.inOoTrim ||
        (Number(ctrl?.state?.testRepairAttempts) || 0) > 0 ||
        (Number(ctrl?.state?.syntaxRepairAttempts) || 0) > 0
    );
  }

  /** Refresh settled turn DOM and poll up to 1,500ms when hidden or fenced. */
  static async inspectSettledTurnWithRecheck(ctrl, poll = null, opts = {}) {
    ctrl?.onRefreshDom?.();
    let snap = SprintSettlementRechecker.readTurnSnapshot(ctrl);
    if (SprintSettlementRechecker._isCaptureReady(snap)) {
      SprintSettlementRechecker.clearStalePreDiscoveryPending(ctrl, snap.captureBlocks, opts);
      return snap;
    }
    if (SprintSettlementRechecker._hasAbortSignal(poll, snap.lastTurn) || ctrl?._pauseRequested) {
      return snap;
    }
    const baseDelay =
      ctrl?.postSettleRecheckMs !== undefined
        ? Math.max(0, Number(ctrl.postSettleRecheckMs) || 0)
        : SprintSettlementRechecker.DEFAULT_BASE_RECHECK_MS;
    if (baseDelay <= 0) return snap;

    const inRepair = SprintSettlementRechecker._isInRepairState(ctrl);
    const wantExtended =
      opts?.forceExtended === true ||
      inRepair ||
      SprintSettlementRechecker.isHiddenTab(ctrl) ||
      SprintSettlementRechecker.hasPendingFenceSignals(snap.lastTurn, snap.captureBlocks);
    const maxBudgetMs = wantExtended
      ? Math.max(
          baseDelay,
          Number(opts?.maxWaitMs ?? ctrl?.hiddenTabRecheckMaxMs) ||
            SprintSettlementRechecker.DEFAULT_EXTENDED_RECHECK_MS
        )
      : baseDelay;
    const stepMs = Math.max(
      25,
      Number(opts?.stepMs ?? ctrl?.hiddenTabRecheckStepMs) ||
        SprintSettlementRechecker.DEFAULT_STEP_MS
    );
    const sleepFn = SprintSettlementRechecker.resolveSleepFn(ctrl, opts?.sleepFn);

    let waitedMs = 0;
    while (waitedMs < maxBudgetMs && !ctrl?._pauseRequested) {
      const waitChunk =
        waitedMs === 0
          ? Math.min(baseDelay, maxBudgetMs)
          : Math.min(stepMs, maxBudgetMs - waitedMs);
      if (waitChunk <= 0) break;
      await sleepFn(waitChunk);
      waitedMs += waitChunk;
      SprintSettlementRechecker.forceDomLayoutRead(ctrl, snap.lastTurn);
      ctrl?.onRefreshDom?.();
      snap = SprintSettlementRechecker.readTurnSnapshot(ctrl);
      if (
        SprintSettlementRechecker._isCaptureReady(snap) ||
        SprintSettlementRechecker._hasAbortSignal(poll, snap.lastTurn)
      ) {
        break;
      }
      const hasExtendedNow =
        wantExtended ||
        SprintSettlementRechecker.isHiddenTab(ctrl) ||
        SprintSettlementRechecker.hasPendingFenceSignals(snap.lastTurn, snap.captureBlocks);
      if (!hasExtendedNow) break;
    }
    if (
      inRepair &&
      !opts?.skipAutoRepairStabilize &&
      opts?.stabilizeRepair !== false &&
      !SprintSettlementRechecker._isCaptureReady(snap) &&
      !SprintSettlementRechecker._hasAbortSignal(poll, snap.lastTurn) &&
      !ctrl?._pauseRequested
    ) {
      const stab = await SprintSettlementRechecker.confirmPostIdleFenceStability(ctrl, poll, opts);
      snap = { ...snap, ...stab };
    }
    SprintSettlementRechecker.clearStalePreDiscoveryPending(ctrl, snap.captureBlocks, opts);
    return snap;
  }

  /** Collect fresh, unapplied, closed Mode B write blocks on settled turns. */
  static collectFreshValidModeBBlocks(ctrl, turnsInput = null, opts = {}) {
    if (!ctrl || !ctrl.hasPlan?.()) return [];
    const list = Array.isArray(turnsInput) ? turnsInput : ctrl.getTurns?.() || [];
    const minTurn = Math.max(
      Number(ctrl.state?.batchStartTurnNumber) || 0,
      Number(ctrl.state?.manifestTurnNumber) || 0
    );
    const inRepair = SprintSettlementRechecker._isInRepairState(ctrl);
    const { fresh, stale } = SprintBatchHydrator.partitionUnappliedBlocks(list, {
      minTurn,
      lastProcessedTurnNumber: Number(ctrl.state?.lastProcessedTurnNumber) || 0,
      verifiedRels: inRepair ? [] : ctrl.state?.verifiedBatchFiles || [],
      hasAppliedFn: (bid) =>
        Boolean(ctrl._hasBlockApplied?.(bid) || ctrl.appliedBlockIds?.has?.(bid)),
      quarantinedIds: ctrl._quarantinedBlockIds instanceof Set ? ctrl._quarantinedBlockIds : null,
      pendingQuarantineBlockId: ctrl.state?.inQuarantineRepair ? ctrl.state?.pendingBlockId : null,
      inFinalAllGate: Boolean(ctrl.state?.inFinalAllGate),
    });
    if (opts?.resolveStale === true && stale.length > 0) {
      SprintBatchHydrator.resolveSupersededBlocks(ctrl, stale);
    }
    return fresh.filter(
      (it) => it && it.block && it.block.allTagsClosed !== false && !it.turnFailed
    );
  }

  static async _ingestItemsDirectly(ctrl, freshItems, provenance = {}) {
    if (typeof ctrl?.bridge?.ingestCapture !== "function") {
      return { ingested: false, appliedCount: 0, verifiedFiles: [] };
    }
    const fiveTicks = "\x60".repeat(5);
    const verifiedSet = new Set(ctrl.state?.verifiedBatchFiles || []);
    let appliedCount = 0;
    let maxIngestedTurn = Number(ctrl.state?.lastProcessedTurnNumber) || 0;
    let lastBlock = null;
    let lastData = null;

    for (const { turnNumber, block, normFiles } of freshItems) {
      const body = String(block.rawText || "").trim();
      if (!body) continue;
      const wrapped = `${fiveTicks}text\n${body}\n${fiveTicks}\n`;
      const res = await ctrl.bridge.ingestCapture(wrapped, {
        sourceLabel: `gemx-prepause-t${turnNumber || 1}`,
        authorizedControlPlaneFiles: ctrl.state?.plan?.authorizedControlPlaneFiles || null,
        sprintId: ctrl.state?.plan?.sprint_id || provenance.sprintId || null,
        runTests: false,
        ...provenance,
      });
      if (!res?.ok || !res.data) {
        return { ingested: appliedCount > 0, halted: true, appliedCount, failedResponse: res };
      }
      SprintRecoveryCleaner.recordAndCheckTestWatermark(ctrl.state, res.data, { kind: "ingest" });
      appliedCount += 1;
      maxIngestedTurn = Math.max(maxIngestedTurn, Number(turnNumber) || 0);
      lastBlock = block;
      lastData = res.data;
      ctrl.appliedBlockIds?.add?.(block.blockId);
      ctrl._recordAppliedBlockIds?.([block], Number(turnNumber) || 0);
      if (res.data.updated_sha12) ctrl.injector?.recordAppliedHashes?.(res.data.updated_sha12);
      for (const rel of [...(res.data.written_files || []), ...(normFiles || [])]) {
        const clean = SprintBatchHydrator.normalizeRelPath(rel);
        if (clean) verifiedSet.add(clean);
      }
      if (Array.isArray(res.data.sprint_updates) && res.data.sprint_updates.length > 0) {
        ctrl.applyServerSprintUpdates?.(res.data.sprint_updates);
      }
      ctrl.onBlockStateUpdate?.(block.blockId, {
        busy: false,
        quarantined: false,
        badgeText: "✅ Auto-applied late-settled Mode B block before pause",
        badgeTone: "ok",
      });
    }
    if (appliedCount > 0 && ctrl.state) {
      ctrl.state.verifiedBatchFiles = Array.from(verifiedSet);
      ctrl.state.lastProcessedTurnNumber = maxIngestedTurn;
      ctrl.state.pendingOutbound = null;
      ctrl.state.streamRetryCount = 0;
      ctrl._persistState?.();
    }
    return {
      ingested: appliedCount > 0,
      halted: false,
      appliedCount,
      verifiedFiles: Array.from(verifiedSet),
      lastBlock,
      lastIngestData: lastData,
    };
  }

  /** Re-verify settled turns up to 1,500ms and auto-ingest valid Mode B blocks before pausing. */
  static async tryAutoIngestSettledBlocksBeforePause(ctrl, opts = {}) {
    if (!ctrl || !ctrl.hasPlan?.() || ctrl._pauseRequested) {
      return { ingested: false, appliedCount: 0, nextStep: null };
    }
    const snap = await SprintSettlementRechecker.inspectSettledTurnWithRecheck(ctrl, null, opts);
    const freshItems = SprintSettlementRechecker.collectFreshValidModeBBlocks(ctrl, snap.turns, {
      resolveStale: true,
    });
    if (freshItems.length === 0) {
      return { ingested: false, appliedCount: 0, nextStep: null };
    }
    const coordCls = ctrl.constructor?._CoordinatorClass || ctrl.runtimeCoordinator?.constructor;
    if (
      !SprintSettlementRechecker._isInRepairState(ctrl) &&
      typeof coordCls?.guardPreSendUnappliedBlocks === "function" &&
      typeof ctrl._syncChronologicalUnappliedBlocksOnResume === "function"
    ) {
      const guarded = await coordCls.guardPreSendUnappliedBlocks(ctrl);
      if (guarded?.intercepted) {
        return {
          ingested: (Number(guarded.appliedCount) || 0) > 0 || Boolean(guarded.nextStep),
          halted: Boolean(guarded.halted),
          appliedCount: Number(guarded.appliedCount) || 0,
          nextStep: guarded.nextStep || null,
        };
      }
    }
    const direct = await SprintSettlementRechecker._ingestItemsDirectly(
      ctrl,
      freshItems,
      opts?.provenance || {}
    );
    if (!direct.ingested) {
      return { ingested: false, halted: Boolean(direct.halted), appliedCount: 0, nextStep: null };
    }
    const diskRec =
      !ctrl.state?.inFinalAllGate && typeof ctrl._reconcileCurrentBatchWithDisk === "function"
        ? await ctrl._reconcileCurrentBatchWithDisk()
        : null;
    const cleanBlock = direct.lastBlock
      ? { ...direct.lastBlock, sprintUpdatePayloads: [], hasSprintUpdateBlock: false }
      : null;
    const nextStep = diskRec?.allBatchesComplete
      ? { type: "RUN_FINAL_ALL_GATE" }
      : diskRec?.allVerified
      ? { type: "RUN_BATCH_TESTS" }
      : { type: "CONTINUE_AFTER_INGEST", block: cleanBlock, ingestData: direct.lastIngestData };
    return {
      ingested: true,
      halted: Boolean(direct.halted),
      appliedCount: direct.appliedCount,
      verifiedFiles: direct.verifiedFiles,
      nextStep,
      ...GemxConfig.inspectCapturePayload(String(direct.lastBlock?.rawText || "")),
    };
  }

  /** Double-poll >= 1,200ms and auto-ingest late blocks before missing-file drafts. */
  static async rescueIncompleteBatchBeforeDraft(ctrl, opts = {}) {
    if (!ctrl || !ctrl.hasPlan?.() || ctrl._pauseRequested) {
      return { rescued: false, ingested: false, stabilized: false, nextStep: null };
    }
    const stab = await SprintSettlementRechecker.confirmPostIdleFenceStability(ctrl, null, opts);
    if (!stab.foundModeB && SprintSettlementRechecker.collectFreshValidModeBBlocks(ctrl, stab.turns).length === 0) {
      return {
        rescued: false,
        ingested: false,
        stabilized: stab.stabilized,
        polls: stab.polls,
        elapsedMs: stab.elapsedMs,
        nextStep: null,
      };
    }
    const res = await SprintSettlementRechecker.tryAutoIngestSettledBlocksBeforePause(ctrl, opts);
    return {
      ...res,
      rescued: Boolean(res.ingested || res.nextStep),
      polls: stab.polls,
      elapsedMs: stab.elapsedMs,
    };
  }

  /** Stabilize settled repair turns pre-empty-check and clear stale pending. */
  static async stabilizeSettledRepairTurn(ctrl, poll = null, opts = {}) {
    let snap =
      opts?.snapshot && typeof opts.snapshot === "object"
        ? opts.snapshot
        : await SprintSettlementRechecker.inspectSettledTurnWithRecheck(ctrl, poll, {
            ...opts,
            skipAutoRepairStabilize: true,
          });
    const shouldStabilize =
      (opts?.forceStabilize === true || SprintSettlementRechecker._isInRepairState(ctrl)) &&
      !SprintSettlementRechecker._isCaptureReady(snap) &&
      !SprintSettlementRechecker._hasAbortSignal(poll, snap.lastTurn) &&
      !ctrl?._pauseRequested;
    if (shouldStabilize) {
      const stab = await SprintSettlementRechecker.confirmPostIdleFenceStability(ctrl, poll, opts);
      snap = { ...snap, ...stab };
    }
    const pendingClean = SprintSettlementRechecker.clearStalePreDiscoveryPending(
      ctrl,
      snap.captureBlocks,
      opts
    );
    return {
      ...snap,
      clearedPending: pendingClean.cleared,
      clearedPendingKind: pendingClean.clearedKind,
      pendingClean,
    };
  }
}
