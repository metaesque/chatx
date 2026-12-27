/**
 * Tracks pre-test disk digests, virtual-scroll turn eligibility, and closed
 * Mode B fence stream-retry aborts for SprintExecutionGatekeeper.
 */

import { FailedTurnRecoveryTracker } from "./FailedTurnRecoveryTracker.js";
import { GemxConfig } from "./GemxConfig.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";
import { SprintTurnWatermarkGuard } from "./SprintTurnWatermarkGuard.js";
import { StagedDraftRevoker } from "./StagedDraftRevoker.js";

const CLOSED_MODE_B_TAG_RE =
  /\[\s*\/(?:FILE|PATCH|APPEND|SPRINT|SPRINT_UPDATE|READ|PROBE|EXEC|ATTACH|MEM|RFQ)(?::[^\]]+)?\]/i;
const DIGEST_SOURCE_KEYS = Object.freeze(["ledger", "ws", "inj", "st"]);

/** Evaluates repair disk-write progress, turn watermarks, and fence aborts. */
export class SprintRepairDiskGuard {
  static _collectScopedSourceDigests(ctrl, batch = null) {
    const curBatch = batch || ctrl?.getCurrentBatch?.() || null;
    const scopeLow = curBatch
      ? new Set(
          [
            ...(curBatch.expected_files || []),
            ...(ctrl?.state?.verifiedBatchFiles || []),
            ...(ctrl?.state?.authorizedCallerTestFiles || []),
          ]
            .map((p) => SprintPlanReducer.normalizeRelPath(p).toLowerCase())
            .filter(Boolean)
        )
      : null;
    const bySource = { ledger: {}, ws: {}, inj: {}, st: {} };
    const merged = {};
    const put = (bucket, rawRel, sha) => {
      const base = String(rawRel || "").split("#", 1)[0];
      const clean = SprintPlanReducer.normalizeRelPath(base).toLowerCase();
      const digest = String(sha || "").trim().toLowerCase().slice(0, 12);
      if (!clean || !digest) return;
      if (scopeLow && scopeLow.size > 0 && !scopeLow.has(clean)) return;
      bySource[bucket][clean] = digest;
      merged[clean] = digest;
    };
    const putHashContainer = (bucket, container) => {
      if (container instanceof Map) {
        for (const [k, v] of container.entries()) put(bucket, k, v);
      } else if (container && typeof container === "object") {
        for (const [k, v] of Object.entries(container)) put(bucket, k, v);
      }
    };
    putHashContainer("ledger", ctrl?.getLedger?.()?.activeBaseHashes);
    const wsList = ctrl?.getWorkspaceFiles?.() || ctrl?.injector?.workspaceFiles || [];
    for (const wf of wsList) {
      if (wf && wf.sha256_12) put("ws", wf.rel_path || wf.path, wf.sha256_12);
    }
    putHashContainer("st", ctrl?.state?.appliedFileDigests);
    putHashContainer("inj", ctrl?.injector?.uploadedRegistry?.appliedShaByRel);
    putHashContainer("inj", ctrl?.injector?.appliedShaByRel);
    return { merged, bySource };
  }

  /** Collect lowercase workspace path to SHA-12 digest map for active batch. */
  static collectCurrentFileDigests(ctrl, batch = null) {
    return SprintRepairDiskGuard._collectScopedSourceDigests(ctrl, batch).merged;
  }

  /** Record post-ingest updated_sha12 digests and increment repair write count. */
  static recordDiskWriteDigestUpdates(ctrl, payload = null, wroteDisk = false) {
    if (!ctrl?.state) return;
    const data = payload && typeof payload === "object" ? payload.data || payload : null;
    const shaMap = data?.updated_sha12;
    if (shaMap && typeof shaMap === "object") {
      const cur = { ...(ctrl.state.appliedFileDigests || {}) };
      for (const [rel, sha] of Object.entries(shaMap)) {
        const base = String(rel || "").split("#", 1)[0];
        const low = SprintPlanReducer.normalizeRelPath(base).toLowerCase();
        const cleanSha = String(sha || "").trim().toLowerCase().slice(0, 12);
        if (low && cleanSha) cur[low] = cleanSha;
      }
      ctrl.state.appliedFileDigests = cur;
    }
    const writtenCount = Array.isArray(data?.written_files)
      ? data.written_files.filter(Boolean).length
      : 0;
    const cnts = data?.counts && typeof data.counts === "object" ? data.counts : null;
    const chanWrites = cnts
      ? ["FILE", "PATCH", "APPEND", "FILE_PART"].reduce(
          (n, k) => n + (Number(cnts[k]) || 0),
          0
        )
      : 0;
    if (wroteDisk || writtenCount > 0 || chanWrites > 0) {
      ctrl.state.repairDiskWriteCount = (Number(ctrl.state.repairDiskWriteCount) || 0) + 1;
    }
  }

  /** Snapshot ingest sequence and batch file digests prior to running tests. */
  static snapshotPreTestDiskState(ctrl, batch = null) {
    if (!ctrl?.state) return;
    const snap = SprintRepairDiskGuard._collectScopedSourceDigests(ctrl, batch);
    ctrl.state.lastTestedIngestSeq = Number(ctrl.state.lastIngestSeq) || 0;
    ctrl.state.lastTestedFileDigests = snap.merged;
    ctrl.state.lastTestedSourceDigests = snap.bySource;
    ctrl.state.repairDiskWriteCount = 0;
  }

  /** Return true when repair landed new disk writes since the failed test run. */
  static hasNewDiskWritesSinceLastTest(ctrl, batch = null) {
    const st = ctrl?.state;
    if (!st || !(st.inTestRepair || st.inQuarantineRepair || st.in422QuarantineRepair)) {
      return true;
    }
    if ((Number(st.lastIngestSeq) || 0) > (Number(st.lastTestedIngestSeq) || 0)) return true;
    if ((Number(st.repairDiskWriteCount) || 0) > 0) return true;
    const snap = SprintRepairDiskGuard._collectScopedSourceDigests(ctrl, batch);
    const prevBySrc =
      st.lastTestedSourceDigests && typeof st.lastTestedSourceDigests === "object"
        ? st.lastTestedSourceDigests
        : null;
    if (prevBySrc) {
      for (const key of DIGEST_SOURCE_KEYS) {
        const curBucket = snap.bySource[key] || {};
        const prevBucket = prevBySrc[key] || {};
        if (Object.keys(curBucket).some((p) => !prevBucket[p] || prevBucket[p] !== curBucket[p])) {
          return true;
        }
      }
      return false;
    }
    const prevDigests =
      st.lastTestedFileDigests && typeof st.lastTestedFileDigests === "object"
        ? st.lastTestedFileDigests
        : {};
    return Object.keys(snap.merged).some(
      (k) => !prevDigests[k] || prevDigests[k] !== snap.merged[k]
    );
  }

  /** Record monotonic lastProcessedTurnNumber and turn signature on ctrl. */
  static recordProcessedTurnWatermark(ctrl, turnNumber = 0, blocks = null) {
    if (!ctrl?.state) return;
    const turns = typeof ctrl.getTurns === "function" ? ctrl.getTurns() || [] : [];
    const blkIds = new Set(
      (Array.isArray(blocks) ? blocks : [])
        .map((b) => (typeof b === "string" ? b : b?.blockId))
        .filter(Boolean)
    );
    let matched = null;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i];
      if (!t || t.isStreaming) continue;
      if (
        blkIds.size > 0 &&
        Array.isArray(t.captureBlocks) &&
        t.captureBlocks.some((b) => b?.blockId && blkIds.has(b.blockId))
      ) {
        matched = t;
        break;
      }
      if (!matched && Number(t.turnNumber) === Number(turnNumber)) matched = t;
    }
    const objBlocks = (Array.isArray(blocks) ? blocks : []).filter(
      (b) => b && typeof b === "object"
    );
    SprintTurnWatermarkGuard.recordProcessedTurn(
      ctrl.state,
      matched || turnNumber,
      matched ? null : objBlocks
    );
  }

  /** Return true when the newest settled DOM turn is eligible for evaluation. */
  static isLatestSettledTurnEligible(ctrl, turns = [], { allowDiscovery = false } = {}) {
    if (!ctrl || !Array.isArray(turns) || turns.length === 0) return false;
    const idx = turns.length - 1;
    const lastTurn = turns[idx];
    if (!lastTurn || lastTurn.isStreaming) return false;
    const inFinalAllGate = Boolean(ctrl.state?.inFinalAllGate);
    const minTurn = allowDiscovery
      ? 0
      : Math.max(
          Number(ctrl.state?.batchStartTurnNumber) || 0,
          Number(ctrl.state?.manifestTurnNumber) || 0
        );
    const rawWm = Number(ctrl.state?.lastProcessedTurnNumber) || 0;
    const sig = String(ctrl.state?.lastProcessedTurnSig || "");
    if (SprintTurnWatermarkGuard.hasProcessedTurnSignature(lastTurn, sig)) return false;
    if (
      !SprintTurnWatermarkGuard.isTurnBlockedByWatermark(turns, idx, {
        minTurn,
        lastProcessedTurnNumber: rawWm,
        lastProcessedTurnSig: sig,
        inFinalAllGate,
        awaitingInitialStageCommit: Boolean(ctrl._awaitingInitialStageCommit),
      })
    ) {
      return true;
    }
    const tNum = Number(lastTurn.turnNumber) || 0;
    return (
      !inFinalAllGate &&
      !ctrl._awaitingInitialStageCommit &&
      !sig &&
      rawWm > 0 &&
      tNum === rawWm &&
      (allowDiscovery || tNum !== minTurn || minTurn > 1)
    );
  }

  /** Return true when newest settled turn holds unapplied closed Mode B blocks. */
  static hasUnprocessedSettledTurn(ctrl, turns = [], lastTurn = null, inDiscovery = false) {
    if (
      !lastTurn ||
      !SprintRepairDiskGuard.isLatestSettledTurnEligible(ctrl, turns, {
        allowDiscovery: inDiscovery,
      })
    ) {
      return false;
    }
    return (
      Array.isArray(lastTurn.captureBlocks) &&
      lastTurn.captureBlocks.some(
        (b) =>
          b &&
          b.isCaptureBlock &&
          b.allTagsClosed !== false &&
          !ctrl._hasBlockApplied?.(b.blockId) &&
          (inDiscovery || !b.isSprintOnlyBlock)
      )
    );
  }

  /** Return true when turn carries a complete closed Mode B fence or capture block. */
  static hasClosedModeBCapture(turn = null) {
    if (!turn || turn.isStreaming || turn.hasUnclosedFence) return false;
    if (FailedTurnRecoveryTracker.hasCompleteModeBFence(turn)) return true;
    const blocks = Array.isArray(turn.captureBlocks) ? turn.captureBlocks : [];
    if (blocks.length === 0) return false;
    if (
      blocks.some(
        (b) => b && b.isCaptureBlock && (b.allTagsClosed === false || b.hasUnclosedFence)
      )
    ) {
      return false;
    }
    const outsidePre = FailedTurnRecoveryTracker.extractOutsidePreProse(turn);
    if (outsidePre && GemxConfig.hasUnclosedCodeFence(outsidePre)) return false;
    return blocks.some(
      (b) =>
        b &&
        b.isCaptureBlock &&
        b.allTagsClosed !== false &&
        ((Array.isArray(b.channels) && b.channels.length > 0) ||
          CLOSED_MODE_B_TAG_RE.test(String(b.rawText || "")))
    );
  }

  /** Abort stream retry and route to turn evaluation when Mode B fence closed. */
  static abortStreamRetryIfClosedFence(ctrl, poll = null, lastTurn = null) {
    if (!ctrl) return null;
    let targetTurn = lastTurn || null;
    if (!targetTurn || !SprintRepairDiskGuard.hasClosedModeBCapture(targetTurn)) {
      ctrl.onRefreshDom?.();
      const liveTurns = ctrl.getTurns?.() || [];
      if (liveTurns.length > 0) targetTurn = liveTurns[liveTurns.length - 1];
    }
    if (!targetTurn || !SprintRepairDiskGuard.hasClosedModeBCapture(targetTurn)) {
      return null;
    }
    if (typeof ctrl._hasBlockApplied === "function" && !(poll && poll.hasNewModelTurn)) {
      const blocks = Array.isArray(targetTurn.captureBlocks) ? targetTurn.captureBlocks : [];
      const hasUnapplied =
        blocks.length === 0 ||
        blocks.some((b) => b && b.isCaptureBlock && !ctrl._hasBlockApplied(b.blockId));
      if (!hasUnapplied) return null;
    }
    const sc = String(ctrl.pathScopeGetter?.() || "/app");
    if (ctrl.state) {
      ctrl.state.consecutiveStreamDrops = 0;
      ctrl.state.streamRetryCount = 0;
      if (ctrl.state.pendingOutbound?.outboundKind === "stream_retry") {
        ctrl.state.pendingOutbound = null;
      }
    }
    ctrl._consecutiveDropsByScope?.delete?.(sc);
    StagedDraftRevoker.clearProvenance(ctrl);
    if (ctrl._evaluatingSettledTurn) return { abortedInEval: true };
    const cleanPoll = {
      ...(poll && typeof poll === "object" ? poll : {}),
      hasNewUserTurn: true,
      hasNewModelTurn: true,
      stopVisible: false,
      thinkingActive: false,
      streamErrorDetected: false,
      inlineErrorDetected: false,
      activeErrorTexts: [],
    };
    return {
      type: "EVALUATE_LAST_TURN",
      poll: cleanPoll,
      outboundCtx: ctrl.state?.lastOutbound || null,
    };
  }
}
