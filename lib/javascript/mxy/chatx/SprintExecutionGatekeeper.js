/** Collaborator enforcing sprint batch file progress, test receipts, Mode B badges, & Stage-4 gates. */

import { FailureLogDeduplicator } from "./FailureLogDeduplicator.js";
import { GemxConfig } from "./GemxConfig.js";
import { PromptAttachmentInjector } from "./PromptAttachmentInjector.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintOoTrimHelper } from "./SprintOoTrimHelper.js";
import { SprintPlanLedgerSync } from "./SprintPlanLedgerSync.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";
import { SprintRepairDiskGuard } from "./SprintRepairDiskGuard.js";
import { SprintRepairPromotionGuard } from "./SprintRepairPromotionGuard.js";
import { SprintSettlementRechecker } from "./SprintSettlementRechecker.js";
import { SprintUploadScope } from "./SprintUploadScope.js";
import { PromptCatalog } from "../core/prompts/PromptCatalog.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";

/** Evaluates batch file progress, per-project test receipts, failure-log staging, & Stage-4 completion. */
export class SprintExecutionGatekeeper {
  /** Resolves effective sessionId, tabId, chatScope, and sprintId provenance from a SprintController instance. */
  static resolveBridgeProvenance(ctrl) {
    const tabId = ctrl && Number.isFinite(Number(ctrl.tabId)) && Number(ctrl.tabId) > 0 ? Number(ctrl.tabId) : null;
    const sessionId = (ctrl?.sessionId ? String(ctrl.sessionId).trim() : "") || (tabId !== null ? `gemx:${tabId}` : null);
    let chatScope = null;
    try { chatScope = String(ctrl?.pathScopeGetter?.() || "").trim() || null; } catch (_) {}
    const sprintId = ctrl?.state?.plan?.sprint_id ? String(ctrl.state.plan.sprint_id).trim() : "";
    return sprintId ? { sessionId, tabId, chatScope, sprintId } : { sessionId, tabId, chatScope };
  }

  static _dismissFailureToast(ctrl, opts = {}) {
    const hud = ctrl?.hud || ctrl?.runtimeCoordinator?.hud || null;
    const dismissed = SprintRecoveryCleaner.dismissTestFailureToast(hud, opts);
    hud?.dismissTestFailureToast?.(opts);
    ctrl?.onDismissTestFailureToast?.(opts);
    return dismissed;
  }

  static _captureBatchCallbackToken(ctrl) {
    const sprintId = String(ctrl?.state?.plan?.sprint_id || ctrl?.state?.seedManifest?.sprint_id || "").trim();
    const batchId = ctrl?.state?.inFinalAllGate ? "final_all" : String(ctrl?.getCurrentBatch?.()?.id || "").trim();
    return { sprintId, batchId };
  }

  static _checkTestPayloadFresh(ctrl, payload, opts = {}) {
    const data = payload && typeof payload === "object" ? payload.data || payload : null;
    if (!data || typeof data !== "object") return { stale: false, testRunId: 0, ingestSeq: 0 };
    const tr = data.test_result && typeof data.test_result === "object" ? data.test_result : null;
    if (!Boolean(opts.forceTest || tr || data.ran !== undefined || data.test_run_id !== undefined || data.meta?.test_run_id !== undefined)) {
      if (data.ingest_seq !== undefined) SprintRecoveryCleaner.recordAndCheckTestWatermark(ctrl?.state, data, { kind: "ingest" });
      return { stale: false, testRunId: 0, ingestSeq: Number(data.ingest_seq) || 0 };
    }
    const merged = tr ? { ...data, test_result: tr, current_ingest_seq: data.current_ingest_seq ?? tr.current_ingest_seq } : data;
    const wm = SprintRecoveryCleaner.recordAndCheckTestWatermark(ctrl?.state, merged, { advance: false });
    if (wm.stale) return wm;
    const runTurn = Math.trunc(Number(tr?.turn ?? tr?.turn_number ?? tr?.meta?.turn ?? tr?.meta?.turn_number ?? data.turn ?? data.turn_number ?? data.meta?.turn_number) || 0);
    if (runTurn > 0 && runTurn < (Number(ctrl?.state?.lastProcessedTurnNumber) || 0)) return { ...wm, stale: true, reason: "cross_turn_stale" };
    if (opts.rejectDuplicateFailure && wm.testRunId > 0 && wm.testRunId === (Number(ctrl?.state?.lastFailedTestRunId) || 0)) return { ...wm, stale: true, reason: "duplicate_failed_test_run_id" };
    if (opts.advance === true) {
      SprintRecoveryCleaner.recordAndCheckTestWatermark(ctrl?.state, merged, { advance: true });
      if (ctrl?.state && (opts.markFailed || opts.clearFailed)) ctrl.state.lastFailedTestRunId = opts.clearFailed ? 0 : (wm.testRunId || 0);
    }
    return wm;
  }

  static _isBatchCallbackTokenValid(ctrl, expectedToken, payload = null) {
    if (expectedToken && typeof expectedToken === "object") {
      const live = SprintExecutionGatekeeper._captureBatchCallbackToken(ctrl);
      if (expectedToken.sprintId !== live.sprintId || expectedToken.batchId !== live.batchId) return false;
      const data = payload && typeof payload === "object" ? payload.data || payload : null, tr = data?.test_result || null;
      const cb = payload?.callbackToken || data?.callbackToken || null;
      const respSid = String(cb?.sprintId ?? payload?.sprintId ?? data?.sprint_id ?? tr?.sprint_id ?? "").trim();
      const respBid = String(cb?.batchId ?? payload?.batchId ?? data?.batch_id ?? tr?.batch_id ?? "").trim();
      if ((respSid && live.sprintId && respSid !== live.sprintId) || (respBid && live.batchId && respBid !== live.batchId)) return false;
    }
    const isPass = Boolean((payload?.data?.test_result || payload?.test_result)?.ok === true);
    return !SprintExecutionGatekeeper._checkTestPayloadFresh(ctrl, payload, { advance: isPass, clearFailed: isPass }).stale;
  }

  static _recordCommittedUploads(ctrl, extraSpecs = []) {
    return SprintUploadScope.recordCommittedUploads(ctrl, extraSpecs);
  }

  static _purgeBatchDiscoverySpecs(ctrl, nextBatchId = "") {
    return SprintUploadScope.purgeBatchDiscoverySpecs(ctrl, nextBatchId);
  }

  static _installCommitAndRetryHooks(ctrl) {
    return SprintUploadScope.installCommitAndRetryHooks(ctrl);
  }

  static _bindReadControllerScope(ctrl) {
    return SprintUploadScope.bindReadControllerScope(ctrl, SprintExecutionGatekeeper._captureBatchCallbackToken);
  }

  static _syncReadScope(ctrl, explicitBatchId = undefined) {
    return SprintUploadScope.syncReadScope(ctrl, explicitBatchId, SprintExecutionGatekeeper._captureBatchCallbackToken);
  }

  static async _hydrateBatchStepSpec(ctrl, stepSpec) {
    SprintExecutionGatekeeper._bindReadControllerScope(ctrl);
    const curId = String(ctrl?.getCurrentBatch?.()?.id || "");
    const out = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, stepSpec, SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl));
    return out && typeof out === "object" && curId ? { ...out, hydratedBatchId: curId } : out;
  }

  static async _hydrateOutboundStepIfNeeded(ctrl, step) {
    const outKind = String(step?.outboundKind || "step");
    if (ctrl && step && /^(?:repair_|quarantine_repair|oo_trim)/.test(outKind)) SprintExecutionGatekeeper._dismissFailureToast(ctrl, { ackServer: outKind === "repair_tests" });
    if (!ctrl || !step || !ctrl.hasPlan?.() || ctrl.state?.inFinalAllGate) return step;
    SprintExecutionGatekeeper._bindReadControllerScope(ctrl);
    const curBatch = ctrl.getCurrentBatch?.();
    if (!curBatch) return step;
    const prov = SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl);
    if (outKind === "oo_trim" || ctrl.state?.inOoTrim) return await SprintOoTrimHelper.hydrateOoTrimStepIfNeeded(ctrl, step, prov, curBatch.id);
    if (["stream_retry", "hard_stop_retry", "resume_retry", "burst_retry", "resume"].includes(outKind)) {
      return { ...(await SprintBatchHydrator.hydrateRetryStepSpec(ctrl, step, prov)), hydratedBatchId: curBatch.id };
    }
    if (["batch_step", "missing_files", "leased_turn"].includes(outKind)) {
      if (step.hydratedBatchId && step.hydratedBatchId === curBatch.id) return step;
      const specIn = outKind === "missing_files" ? { ...step, skipPreflight: true } : step;
      return { ...(await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, specIn, prov)), hydratedBatchId: curBatch.id };
    }
    return step;
  }

  static async _maybeAutoRetryEffortHardStop(ctrl, poll, lastTurn, outboundCtx = null) {
    return await SprintUploadScope.maybeAutoRetryEffortHardStop(
      ctrl,
      poll,
      lastTurn,
      outboundCtx,
      SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl)
    );
  }

  static _collectCurrentFileDigests(ctrl, batch = null) {
    return SprintRepairDiskGuard.collectCurrentFileDigests(ctrl, batch);
  }

  static _recordDiskWriteDigestUpdates(ctrl, payload = null, wroteDisk = false) {
    return SprintRepairDiskGuard.recordDiskWriteDigestUpdates(ctrl, payload, wroteDisk);
  }

  static _snapshotPreTestDiskState(ctrl, batch = null) {
    return SprintRepairDiskGuard.snapshotPreTestDiskState(ctrl, batch);
  }

  static _hasNewDiskWritesSinceLastTest(ctrl, batch = null) {
    return SprintRepairDiskGuard.hasNewDiskWritesSinceLastTest(ctrl, batch);
  }

  static _recordProcessedTurnWatermark(ctrl, turnNumber = 0, blocks = null) {
    SprintExecutionGatekeeper._recordCommittedUploads(ctrl);
    return SprintRepairDiskGuard.recordProcessedTurnWatermark(ctrl, turnNumber, blocks);
  }

  static _isLatestSettledTurnEligible(ctrl, turns = [], opts = {}) {
    return SprintRepairDiskGuard.isLatestSettledTurnEligible(ctrl, turns, opts);
  }

  static _hasUnprocessedSettledTurn(ctrl, turns = [], lastTurn = null, inDiscovery = false) {
    return SprintRepairDiskGuard.hasUnprocessedSettledTurn(ctrl, turns, lastTurn, inDiscovery);
  }

  static _abortStreamRetryIfClosedFence(ctrl, poll = null, lastTurn = null) {
    return SprintRepairDiskGuard.abortStreamRetryIfClosedFence(ctrl, poll, lastTurn);
  }

  /** Reset per-batch file progress, repair counters, and OO-Trim state. */
  static resetBatchGateProgress(state, nextBatchId = null, ctrl = null) {
    return SprintUploadScope.resetBatchGateProgress(state, nextBatchId, ctrl);
  }

  static _collectCreditedBatchFiles(ctrl, curBatch) {
    return SprintPlanLedgerSync.collectCreditedBatchFiles(ctrl, curBatch);
  }

  static _hasPrePauseRescueCandidate(ctrl) {
    if (!ctrl || !ctrl.hasPlan?.() || ctrl._pauseRequested) return false;
    if (typeof ctrl.bridge?.ingestCapture !== "function" && typeof ctrl._syncChronologicalUnappliedBlocksOnResume !== "function") return false;
    ctrl.onRefreshDom?.();
    const snap = SprintSettlementRechecker.readTurnSnapshot(ctrl);
    if (SprintSettlementRechecker.collectFreshValidModeBBlocks(ctrl, snap.turns).length > 0) return true;
    return SprintSettlementRechecker.isHiddenTab(ctrl) || SprintSettlementRechecker.hasPendingFenceSignals(snap.lastTurn, snap.captureBlocks);
  }

  static async _rescueIncompletePauseAsync(ctrl, curBatch, doneCount, totalCount, missingCount, unpatchedRepair = false) {
    const rescued = await SprintSettlementRechecker.tryAutoIngestSettledBlocksBeforePause(ctrl, { provenance: SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl) });
    if (rescued?.ingested) {
      SprintExecutionGatekeeper._recordDiskWriteDigestUpdates(ctrl, rescued.ingestData || null, true);
      const refreshed = SprintExecutionGatekeeper._collectCreditedBatchFiles(ctrl, curBatch);
      if (Array.isArray(ctrl.state?.verifiedBatchFiles) && refreshed.length > ctrl.state.verifiedBatchFiles.length) ctrl.state.verifiedBatchFiles = refreshed;
      const postEval = SprintPlanReducer.evaluateBatchFiles(curBatch, refreshed);
      if (postEval.complete || postEval.verified.length > doneCount) {
        Object.assign(ctrl.state, { ...(postEval.complete ? { lastProgressBatchId: curBatch.id } : {}), lastVerifiedBatchFileCount: postEval.verified.length, missingFilesPromptCount: 0 });
        ctrl._persistState?.();
        return postEval.complete ? { type: "RUN_BATCH_TESTS" } : (rescued.nextStep || SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(ctrl));
      }
      if (rescued.nextStep) return rescued.nextStep;
    }
    if (unpatchedRepair) {
      const qSt = ctrl.state?.inQuarantineRepair || ctrl.state?.in422QuarantineRepair ? (ctrl.constructor?.STATUS?.PAUSED_QUARANTINE || "PAUSED_QUARANTINE") : (ctrl.constructor?.STATUS?.PAUSED || "PAUSED");
      ctrl._setStatus(qSt, "Paused — no new Mode B disk writes landed since failed test/quarantine run; apply a fix before re-testing.");
      ctrl._persistState?.();
      ctrl.onNotify?.(ctrl.state.statusDetail, true);
      return null;
    }
    ctrl._setStatus(ctrl.constructor?.STATUS?.PAUSED_INCOMPLETE_FILES || "PAUSED_INCOMPLETE_FILES", `Paused — ${doneCount}/${totalCount} batch files written; click Resume to request remaining ${missingCount} file(s).`);
    ctrl.onNotify?.(ctrl.state.statusDetail, true);
    return null;
  }

  /** Evaluate incomplete expected_files and rescue settled blocks pre-pause. */
  static evaluateIncompleteBatchFiles(ctrl) {
    if (ctrl?.state?.inOoTrim) {
      ctrl._setStatus(ctrl.constructor?.STATUS?.PAUSED || "PAUSED", "No [FILE:...] or [PATCH:...] block emitted during 1-file OO-Trim — review turn.");
      ctrl.onNotify?.(ctrl.state.statusDetail, true);
      return null;
    }
    const curBatch = ctrl?.getCurrentBatch?.();
    if (!curBatch) return null;
    const creditedFiles = SprintExecutionGatekeeper._collectCreditedBatchFiles(ctrl, curBatch);
    if (Array.isArray(ctrl.state?.verifiedBatchFiles) && creditedFiles.length > ctrl.state.verifiedBatchFiles.length) ctrl.state.verifiedBatchFiles = creditedFiles;
    const evalRes = SprintPlanReducer.evaluateBatchFiles(curBatch, creditedFiles), totalCount = Array.isArray(curBatch.expected_files) ? curBatch.expected_files.length : 0, doneCount = evalRes.verified.length;
    if (evalRes.complete) {
      if (!SprintExecutionGatekeeper._hasNewDiskWritesSinceLastTest(ctrl, curBatch)) {
        if (SprintExecutionGatekeeper._hasPrePauseRescueCandidate(ctrl)) {
          return SprintExecutionGatekeeper._rescueIncompletePauseAsync(ctrl, curBatch, doneCount, totalCount, 0, true);
        }
        const qSt = ctrl.state?.inQuarantineRepair || ctrl.state?.in422QuarantineRepair ? (ctrl.constructor?.STATUS?.PAUSED_QUARANTINE || "PAUSED_QUARANTINE") : (ctrl.constructor?.STATUS?.PAUSED || "PAUSED");
        ctrl._setStatus(qSt, "Paused — no new Mode B disk writes landed since failed test/quarantine run; apply a fix before re-testing.");
        ctrl._persistState?.();
        ctrl.onNotify?.(ctrl.state.statusDetail, true);
        return null;
      }
      Object.assign(ctrl.state, { lastProgressBatchId: curBatch.id, lastVerifiedBatchFileCount: doneCount, missingFilesPromptCount: 0 });
      ctrl._persistState?.();
      return { type: "RUN_BATCH_TESTS" };
    }
    const rawPrev = Number(ctrl.state.lastVerifiedBatchFileCount) || 0, prevCount = ctrl.state.lastProgressBatchId === curBatch.id && doneCount >= rawPrev ? rawPrev : 0;
    ctrl.state.lastProgressBatchId = curBatch.id;
    if (doneCount > prevCount) Object.assign(ctrl.state, { lastVerifiedBatchFileCount: doneCount, missingFilesPromptCount: 0 });
    else if ((Number(ctrl.state.missingFilesPromptCount) || 0) >= (Number.isFinite(ctrl.maxMissingFilePrompts) ? ctrl.maxMissingFilePrompts : GemxConfig.SPRINT.MAX_MISSING_FILE_PROMPTS)) {
      if (SprintExecutionGatekeeper._hasPrePauseRescueCandidate(ctrl)) return SprintExecutionGatekeeper._rescueIncompletePauseAsync(ctrl, curBatch, doneCount, totalCount, evalRes.missing.length);
      ctrl._setStatus(ctrl.constructor?.STATUS?.PAUSED_INCOMPLETE_FILES || "PAUSED_INCOMPLETE_FILES", `Paused — ${doneCount}/${totalCount} batch files written; click Resume to request remaining ${evalRes.missing.length} file(s).`);
      ctrl.onNotify?.(ctrl.state.statusDetail, true);
      return null;
    } else ctrl.state.missingFilesPromptCount = (Number(ctrl.state.missingFilesPromptCount) || 0) + 1;
    ctrl._persistState?.();
    const missingPrompt = ctrl._renderTemplate("sprint_missing_files", { GEAR: curBatch.gear || "MED", BATCH_ID: curBatch.id, BATCH_TITLE: curBatch.title, VERIFIED_FILES_LIST: evalRes.verified.join(", ") || "none", MISSING_FILES_BULLETS: evalRes.missing.map((f) => "  - \x60" + f + "\x60").join("\n") });
    return { type: "SEND_OUTBOUND", gear: curBatch.gear || "MED", prompt: missingPrompt, fileSpecs: [], outboundKind: "missing_files" };
  }

  /** Verify overall test ok status and per-project project_results receipts. */
  static verifyProjectTestReceipts(targetProjects = [], testResult = null) {
    if (!testResult || typeof testResult !== "object") {
      const req = Array.isArray(targetProjects) ? [...targetProjects] : [];
      return { ok: false, failedProjects: req, missingProjects: req, reason: "missing test_result" };
    }
    const failedSet = new Set(Array.isArray(testResult.failed_projects) ? testResult.failed_projects : []), missingProjects = [], pr = testResult.project_results;
    if (pr && typeof pr === "object" && !Array.isArray(pr)) {
      for (const proj of (Array.isArray(targetProjects) ? targetProjects : []).filter(Boolean)) {
        if (!Object.prototype.hasOwnProperty.call(pr, proj)) { missingProjects.push(proj); failedSet.add(proj); }
        else if (!pr[proj] || pr[proj].ok !== true) failedSet.add(proj);
      }
      for (const [proj, rec] of Object.entries(pr)) if (!rec || rec.ok !== true) failedSet.add(proj);
    }
    const overallOk = !(testResult.ran && !testResult.ok) && failedSet.size === 0 && missingProjects.length === 0, failedProjects = Array.from(failedSet);
    const reason = overallOk ? null : (missingProjects.length > 0 ? `incomplete project_results (missing: ${missingProjects.join(", ")})` : `failed projects (${failedProjects.join(", ") || "suite"})`);
    return { ok: overallOk, failedProjects, missingProjects, reason };
  }

  /** Stamp Mode B execution receipts onto automated READ and PROBE blocks. */
  static stampDiscoveryBlocks(ctrl, blocks = [], phase = "running", kindLabel = "READ/PROBE", errText = "") {
    if (!ctrl || !Array.isArray(blocks) || blocks.length === 0) return;
    for (const blk of blocks) {
      const bid = blk && blk.blockId;
      if (!bid) continue;
      if (phase === "running") ctrl.onBlockStateUpdate?.(bid, { busy: true, badgeText: `⏳ Auto-Sprint running ${kindLabel}…`, badgeTone: "info" });
      else if (phase === "done") {
        const ch = Array.isArray(blk.channels) ? blk.channels : [];
        if (blk.hasReadBlock || ch.includes("READ")) ctrl.readController?.markEvaluated?.(bid);
        if (blk.isProbeBlock || ch.includes("PROBE")) ctrl.probeController?.markEvaluated?.(bid);
        ctrl.onBlockStateUpdate?.(bid, { busy: false, badgeText: "✅ Auto-Sprint Executed & Sent", badgeTone: "ok" });
      } else ctrl.onBlockStateUpdate?.(bid, { busy: false, badgeText: errText || `⚠️ Auto-Sprint ${kindLabel} paused`, badgeTone: "err" });
    }
  }

  /** Record block IDs and channel summaries applied during the active batch. */
  static recordBatchAppliedBlocks(ctrl, blocks = [], countsSummary = "") {
    if (!ctrl?.state) return;
    const batchId = ctrl.getCurrentBatch?.()?.id || (ctrl.state.inFinalAllGate ? "final_all" : "batch"), summary = String(countsSummary || "FILE").trim();
    if (!Array.isArray(ctrl.state.activeBatchAppliedBlockIds)) ctrl.state.activeBatchAppliedBlockIds = [];
    if (!Array.isArray(ctrl.state.activeBatchAppliedBlocks)) ctrl.state.activeBatchAppliedBlocks = [];
    for (const blk of Array.isArray(blocks) ? blocks : [blocks]) {
      const bid = typeof blk === "string" ? blk : blk?.blockId;
      if (!bid) continue;
      if (!ctrl.state.activeBatchAppliedBlockIds.includes(bid)) ctrl.state.activeBatchAppliedBlockIds.push(bid);
      const existing = ctrl.state.activeBatchAppliedBlocks.find((e) => e && e.blockId === bid);
      if (existing) { existing.summary = summary; existing.batchId = batchId; }
      else ctrl.state.activeBatchAppliedBlocks.push({ blockId: bid, summary, batchId });
    }
  }

  /** Update Mode B bars of applied batch blocks with live Seatbelt status. */
  static updateBatchTestBlockBadges(ctrl, phase = "running", projectLabels = []) {
    const inStage4 = Boolean(ctrl?.state?.inFinalAllGate);
    const activeBatch = !inStage4 ? ctrl?.getCurrentBatch?.() : null;
    const curBatchId = activeBatch?.id || (inStage4 ? "final_all" : "batch");
    if (phase === "pass" && ctrl?.state) {
      ctrl.state.lastFailedTestRunId = 0;
      const idx = Number(ctrl.state.plan?.currentBatchIndex) || 0;
      const curB = activeBatch || (!inStage4 ? ctrl.state.plan?.batches?.[idx] : null);
      if (curB && !curB.synthetic && curB.id !== "0") curB.tests_passed = true;
    }
    if (phase === "pass") SprintExecutionGatekeeper._dismissFailureToast(ctrl, { ackServer: true });
    if (!ctrl?.onBlockStateUpdate || !Array.isArray(ctrl.state?.activeBatchAppliedBlocks)) return;
    const projTxt = (Array.isArray(projectLabels) ? projectLabels : []).filter(Boolean).join(", ") || "suite";
    for (const entry of ctrl.state.activeBatchAppliedBlocks) {
      if (!entry?.blockId || (entry.batchId && entry.batchId !== curBatchId)) continue;
      const sum = entry.summary || "FILE";
      const patch = phase === "running" ? { busy: true, badgeText: `🧪 Sprint Applied (${sum}) · Running Seatbelt tests…`, badgeTone: "info" } : phase === "pass" ? { busy: false, badgeText: `✅ Sprint Applied (${sum}) · Tests PASS (${projTxt})`, badgeTone: "ok" } : { busy: false, badgeText: `❌ Sprint Applied (${sum}) · Tests FAILED (${projTxt})`, badgeTone: "err" };
      ctrl.onBlockStateUpdate(entry.blockId, patch);
    }
  }

  static _dedupeManualActions(...actionLists) {
    return SprintPlanLedgerSync.dedupeManualActions(...actionLists);
  }

  static _authorizeRepairWriteTargets(ctrl, actionableBlocks = []) {
    const auth = ctrl?.state?.inOoTrim ? SprintOoTrimHelper.validateOoTrimWriteTargets(ctrl, actionableBlocks) : SprintRepairPromotionGuard.validateRepairWriteTargets(ctrl, actionableBlocks);
    if (!auth.ok) {
      for (const blk of actionableBlocks) ctrl?.onBlockStateUpdate?.(blk.blockId, { busy: false, badgeText: `❌ ${auth.error}`, badgeTone: "err" });
      ctrl?._setStatus?.(ctrl.constructor?.STATUS?.PAUSED || "PAUSED", auth.error);
      ctrl?.onNotify?.(auth.error, true);
      return auth;
    }
    const cur = (ctrl.state.authorizedCallerTestFiles = Array.isArray(ctrl.state.authorizedCallerTestFiles) ? ctrl.state.authorizedCallerTestFiles : []);
    for (const rel of auth.authorizedCallerTests || []) if (!cur.includes(rel)) cur.push(rel);
    return auth;
  }

  static _verifyRepairPromotionOrPause(ctrl, ingestData = null, actionableBlocks = []) {
    if (ingestData && typeof ingestData === "object") SprintRecoveryCleaner.recordAndCheckTestWatermark(ctrl?.state, ingestData, { kind: "ingest" });
    SprintOoTrimHelper.ensureControllerHooks(ctrl);
    const check = SprintOoTrimHelper.verifyPromotionAndRecordDebt(ctrl, ingestData, actionableBlocks);
    if (check.ok) {
      SprintExecutionGatekeeper._recordDiskWriteDigestUpdates(ctrl, ingestData, (Number(check.promotedCount) || 0) > 0);
      return check;
    }
    if (ctrl && !(ctrl._quarantinedBlockIds instanceof Set)) ctrl._quarantinedBlockIds = new Set();
    for (const blk of actionableBlocks) {
      if (blk?.blockId) ctrl?._quarantinedBlockIds?.add?.(blk.blockId);
      ctrl?.onBlockStateUpdate?.(blk.blockId, { busy: false, badgeText: `⚠️ ${check.diagnostic}`, badgeTone: "err" });
    }
    ctrl?._setStatus?.(ctrl.constructor?.STATUS?.PAUSED || "PAUSED", check.diagnostic);
    ctrl?._persistState?.();
    ctrl?.onNotify?.(check.diagnostic, true);
    return check;
  }

  static async _interceptMidBatchDiscoveryBeforeStage(ctrl) {
    return await SprintRepairPromotionGuard.interceptPendingMidBatchDiscovery(ctrl);
  }

  static _isStaticOnlyRepair(testResult = null, normLog = "") {
    const log = String(normLog || ""), summary = String(testResult?.meta?.summary || testResult?.summary || "");
    const hasStaticFail = (Array.isArray(testResult?.static_checks) ? testResult.static_checks : []).some((s) => s && s.ok === false) ||
      /\[static failed:/i.test(summary) ||
      /(?:OoGranularityVerifier found \d+ violation|\[check-gemx[^\]]*ERROR\]|SyntaxError:|MONOLITH_RATCHET_EXCEEDED|FILE_LINE_CEILING_EXCEEDED|CLASS_LINE_CEILING_EXCEEDED|METHOD_LINE_CEILING_EXCEEDED|CLASS_METHOD_COUNT_EXCEEDED)/i.test(log);
    if (!hasStaticFail) return false;
    const failLines = [...Array.from(log.matchAll(/^(?:E\|\s*)?(?:FAIL|ERROR):\s+([^\n]+)/gm), (m) => m[1]), ...Array.from(log.matchAll(/^(?:✖|not ok \d+\s+-)\s+([^\n]+)/gm), (m) => m[1])];
    return failLines.length === 0 || failLines.every((nm) => /(?:oo_granularity|granularity|syntax|check_gemx|check_vendor)/i.test(nm));
  }

  static async _stageHaltedTestFailure(ctrl, { targetBatch, gateLabel, maxTestRepairs, normLog, isInline, existingLog, effMeta, baseMeta, templates, tracebackSlices, staticOnly }) {
    const haltName = existingLog.alreadyAttached ? existingLog.fileName : PromptAttachmentInjector.formatSprintFailureLogName(targetBatch, ctrl.state.testRepairAttempts);
    const haltSpecs = isInline || existingLog.alreadyAttached ? [] : [{ name: haltName, uploadName: haltName, safeName: haltName, content: normLog, logSha12: existingLog.sha12, mimeType: "text/plain" }];
    const rawPrompt = PromptAttachmentInjector.buildTestFailurePrompt(effMeta, null, normLog, templates, tracebackSlices, { inlineLog: isInline, attachedLogName: haltName, deduplicatedLog: !isInline && existingLog.alreadyAttached });
    const haltGear = staticOnly ? "MED" : "HIGH", haltPrompt = staticOnly ? `[MED]\n${GemxConfig.stripLeadingGearTag(rawPrompt)}` : rawPrompt;
    if (!isInline && !existingLog.alreadyAttached) ctrl.injector?.recordSprintFailureLog?.({ uploadName: haltName, batchId: targetBatch, attempt: ctrl.state.testRepairAttempts, content: normLog, logSha12: existingLog.sha12, mtime: (baseMeta && baseMeta.mtime) || ctrl._now() / 1000 });
    if (typeof ctrl.injector?.stageSpecsInComposer === "function") {
      try { await ctrl.injector.stageSpecsInComposer(haltSpecs, haltPrompt); ctrl.recordStagedComposerPrompt?.(haltPrompt, { gear: haltGear, outboundKind: "halted_test_repair" }); } catch (_) {}
    }
    ctrl._setStatus(ctrl.constructor?.STATUS?.HALTED_MAX_DEBUG || "HALTED_MAX_DEBUG", `Halted after ${maxTestRepairs} failed test-repair attempt(s) on ${gateLabel} — failure log staged in composer.`);
    ctrl.onNotify?.(ctrl.state.statusDetail, true);
    return null;
  }

  /** Build a chat-scoped test-repair turn, Turn-24 handoff, or rescue. */
  static async handleFailedTestGate(ctrl, { gateKind, gateLabel, batchId, testResult, extraFailedProjects = [] }) {
    const expected = ctrl?.hasPlan?.() ? { sprintId: String(ctrl.state?.plan?.sprint_id || "").trim(), batchId: gateKind === "final_all" ? "final_all" : String(batchId || ctrl.getCurrentBatch?.()?.id || "").trim() } : null;
    if (expected && !SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, expected, { data: { test_result: testResult } })) return null;
    const directCheck = SprintExecutionGatekeeper._checkTestPayloadFresh(ctrl, testResult, { forceTest: true, rejectDuplicateFailure: true });
    if (directCheck.stale) return null;
    const entrySeq = Number(ctrl?.state?.lastIngestSeq) || 0, entryTurn = Number(ctrl?.state?.lastProcessedTurnNumber) || 0;
    const prev = { inTestRepair: Boolean(ctrl.state.inTestRepair), testRepairAttempts: Number(ctrl.state.testRepairAttempts) || 0, probeSubturnCount: Number(ctrl.state.probeSubturnCount) || 0 };
    const movedOn = (seq) => Boolean((expected && !SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, expected, null)) || (Number(ctrl?.state?.lastProcessedTurnNumber) || 0) > entryTurn || (Number(ctrl?.state?.lastIngestSeq) || 0) > Math.max(entrySeq, seq));
    Object.assign(ctrl.state, { inTestRepair: true, testRepairAttempts: prev.testRepairAttempts + 1, probeSubturnCount: 0 });
    const maxTestRepairs = Number.isFinite(ctrl.maxTestRepairAttempts) ? ctrl.maxTestRepairAttempts : GemxConfig.SPRINT.MAX_TEST_REPAIR_ATTEMPTS, prov = SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl);
    if (ctrl.state.testRepairAttempts > maxTestRepairs && SprintExecutionGatekeeper._hasPrePauseRescueCandidate(ctrl)) {
      const prePause = await SprintSettlementRechecker.tryAutoIngestSettledBlocksBeforePause(ctrl, { provenance: prov });
      if (prePause?.ingested && prePause.nextStep) {
        ctrl.state.testRepairAttempts = Math.max(0, ctrl.state.testRepairAttempts - 1);
        return prePause.nextStep;
      }
    }
    const directLog = typeof testResult?.output === "string" && testResult.output.trim() ? testResult.output : "", hasDirectMeta = Boolean(directLog || directCheck.testRunId > 0 || directCheck.ingestSeq > 0);
    let logText = directLog, tracebackSlices = testResult?.traceback_slices || testResult?.meta?.traceback_slices || null, outData = null;
    if ((!logText || !tracebackSlices) && typeof ctrl.bridge?.getLastTestOutput === "function") {
      try { const outRes = await ctrl.bridge.getLastTestOutput(prov); outData = outRes?.ok ? outRes.data || null : null; } catch (_) {}
      const outBid = String(outData?.batch_id ?? outData?.meta?.batch_id ?? "").trim(), outSid = String(outData?.sprint_id ?? outData?.meta?.sprint_id ?? "").trim();
      const badScope = Boolean((expected?.sprintId && outSid && outSid !== expected.sprintId) || (expected?.batchId && outBid && outBid !== expected.batchId));
      const lazyStale = Boolean(outData && (badScope || SprintExecutionGatekeeper._checkTestPayloadFresh(ctrl, outData, { forceTest: true, rejectDuplicateFailure: true }).stale));
      if (lazyStale && !hasDirectMeta) { Object.assign(ctrl.state, prev); return null; }
      logText = logText || (!lazyStale && outData?.output) || "";
      tracebackSlices = tracebackSlices || (!lazyStale && outData?.traceback_slices) || null;
      if (lazyStale) outData = null;
    }
    const mergedPayload = { ...(outData || {}), ...(testResult || {}) }, mergedCheck = SprintExecutionGatekeeper._checkTestPayloadFresh(ctrl, mergedPayload, { forceTest: true, rejectDuplicateFailure: true });
    if (mergedCheck.stale || movedOn(mergedCheck.ingestSeq)) { Object.assign(ctrl.state, prev); return null; }
    await ctrl._ensurePromptsLoaded?.();
    if (movedOn(mergedCheck.ingestSeq)) { Object.assign(ctrl.state, prev); return null; }
    SprintExecutionGatekeeper._checkTestPayloadFresh(ctrl, mergedPayload, { forceTest: true, advance: true, markFailed: true });
    SprintExecutionGatekeeper._snapshotPreTestDiskState(ctrl);
    const normLog = FailureLogDeduplicator.normalizeLogText(logText || String(testResult?.output_tail || "Unit test or static check failure.")), staticOnly = SprintExecutionGatekeeper._isStaticOnlyRepair(testResult, normLog);
    SprintRepairPromotionGuard.recordFailingCallerTests(ctrl, testResult, normLog, tracebackSlices);
    const hasDomUi = Boolean(ctrl?.inlineSmallFailureLogs === true || !(typeof ctrl?.constructor === "function" && ctrl instanceof ctrl.constructor) || ctrl.runtimeCoordinator || ctrl.onOpenSprintDrawer || typeof ctrl.injector?.runtimeMessenger === "function");
    const inlineCap = ctrl?.inlineSmallFailureLogs !== false && hasDomUi ? PromptAttachmentInjector.INLINE_FAILURE_LOG_MAX_BYTES : -1, isInline = inlineCap >= 0 && GemxConfig.utf8ByteLength(normLog) <= inlineCap;
    const baseMeta = (testResult && (testResult.meta || testResult)) || {}, mergedFailed = Array.from(new Set([...(baseMeta.failed_projects || []), ...(extraFailedProjects || [])]));
    const effMeta = mergedFailed.length > 0 ? { ...baseMeta, failed_projects: mergedFailed } : baseMeta, targetBatch = gateKind === "final_all" ? "final_all" : batchId, templates = ctrl.injector?.promptTemplates || null;
    const dedupSources = { injector: ctrl.injector || null, turns: ctrl.getTurns?.() || null, kvLedger: ctrl.getLedger?.() || ctrl.kvLedger || null };
    const existingLog = isInline ? { alreadyAttached: false, fileName: "", sha12: FailureLogDeduplicator.computeLogSha12(normLog) } : FailureLogDeduplicator.findExistingLogAttachment(normLog, dedupSources);
    if (ctrl.state.testRepairAttempts > maxTestRepairs) return await SprintExecutionGatekeeper._stageHaltedTestFailure(ctrl, { targetBatch, gateLabel, maxTestRepairs, normLog, isInline, existingLog, effMeta, baseMeta, templates, tracebackSlices, staticOnly });
    const spec = PromptAttachmentInjector.buildSprintTestRepairSpec({ batchId: targetBatch, attempt: ctrl.state.testRepairAttempts, maxAttempts: maxTestRepairs, gateLabel, testMeta: effMeta, logText: normLog, tracebackSlices, customTemplates: templates, existingLogName: existingLog.alreadyAttached ? existingLog.fileName : "", dedupSources, inlineMaxBytes: inlineCap });
    if (staticOnly && spec.gear !== "MED") Object.assign(spec, { gear: "MED", bugTrack: "A", prompt: `[MED]\n${GemxConfig.stripLeadingGearTag(spec.prompt)}` });
    const outbound = { type: "SEND_OUTBOUND", gear: spec.gear, prompt: spec.prompt, fileSpecs: spec.fileSpecs, outboundKind: "repair_tests" };
    if (gateKind !== "final_all" && (await SprintOoTrimHelper.checkPreRepairContextGate(ctrl, { prefixNote: `${gateLabel} failed`, pendingOutbound: outbound })).gated) return null;
    if (!spec.inlined && !spec.deduplicated && spec.fileSpecs.length > 0) ctrl.injector?.recordSprintFailureLog?.({ uploadName: spec.uploadName, batchId: targetBatch, attempt: ctrl.state.testRepairAttempts, content: normLog, logSha12: spec.sha12, mtime: baseMeta?.mtime || ctrl._now() / 1000 });
    SprintExecutionGatekeeper._dismissFailureToast(ctrl, { ackServer: true });
    ctrl._persistState?.();
    ctrl.onNotify?.(`🧪 ${gateLabel} failed — launching [${spec.gear}] Track ${spec.bugTrack} repair (${ctrl.state.testRepairAttempts}/${maxTestRepairs})…`, false);
    return outbound;
  }

  /** Construct a live-stream baseline anchored to prevModelCount. */
  static buildActiveStreamBaseline(turns = [], lastTurn = null, nowTs = Date.now()) {
    const list = Array.isArray(turns) ? turns : [], renderedModels = list.filter((t) => Boolean(t && t.hasModelResponse !== false)).length;
    const rawModelCount = renderedModels > 0 || list.length === 0 ? renderedModels : (lastTurn?.isStreaming ? list.length : 0);
    const prevModelCount = Math.max(0, rawModelCount - 1), userCount = rawModelCount === 0 && list.length > 0 ? Math.max(0, list.length - 1) : list.length;
    return { userCount, modelCount: prevModelCount, lastModelUid: "", lastModelMessageId: "", lastTurnFp: { count: prevModelCount, uid: "", messageId: "", tail: "" }, ts: nowTs };
  }

  /** Detect an in-flight turn stream and arm SprintController into STREAMING. */
  static async detectActiveStreamForResume(ctrl, turns = [], lastTurn = null) {
    let activeStream = Boolean(lastTurn && (lastTurn.isStreaming || lastTurn.thinking?.isThinking));
    if (!activeStream && typeof ctrl?.runtimeMessenger === "function") {
      try { const modeRes = await ctrl.runtimeMessenger({ type: GemxConfig.MSG.INSPECT_MODE_IN_TAB }), ps = String(modeRes?.pageState || modeRes?.state || "").toUpperCase(); if (ps === GemxConfig.PAGE_STATES.THINKING || ps === GemxConfig.PAGE_STATES.STREAMING) activeStream = true; } catch (_) {}
    }
    if (!activeStream) return null;
    ctrl._setStatus(ctrl.constructor?.STATUS?.STREAMING || "STREAMING", "Armed — watching active stream; will auto-apply & test when settled…");
    ctrl.onNotify?.(ctrl.state.statusDetail, false);
    return SprintExecutionGatekeeper.buildActiveStreamBaseline(turns, lastTurn, ctrl._now());
  }

  /** Build unsent Stage-4 Host Action Verification Prompt via catalog. */
  static buildStage4VerificationPrompt(plan = null, manualActions = []) {
    const sprintId = String(plan?.sprint_id || "SPRINT").trim();
    const sprintTitle = String(plan?.title || plan?.name || sprintId).trim();
    const actionRows = [];
    (Array.isArray(manualActions) ? manualActions : []).forEach((act, idx) => {
      const title = String(act?.title || `Action ${idx + 1}`).trim();
      const cmd = String(act?.command || "").trim();
      const note = String(act?.note || "").trim();
      actionRows.push(`${idx + 1}. **${title}**${note ? ` - ${note}` : ""}`);
      if (cmd) actionRows.push("```bash", cmd, "```");
    });
    const body = PromptCatalog.renderSection(
      "sprint_oo_trim",
      "Stage-4 Host Action Verification",
      {
        SPRINT_ID: sprintId,
        SPRINT_TITLE: sprintTitle,
        MANUAL_ACTIONS_SECTION: actionRows.join("\n") || "(none)",
      }
    ).trim();
    const withGear = /^\s*\[(?:XHIGH|HIGH|MED|LOW)\]/i.test(body) ? body : `[LOW]\n${body}`;
    return `${withGear}\n\n### Terminal Verification Output:\n`;
  }

  /** Resolve scoped Stage-4 projects from target_projects and batches. */
  static resolveStage4TargetProjects(plan = null) {
    const rawTargets = Array.isArray(plan?.target_projects) ? plan.target_projects : [];
    if (plan?.all_projects === true || plan?.allProjects === true || plan?.final_gate_all === true || rawTargets.some((p) => String(p || "").trim() === "--all")) return { allProjects: true, projects: [], label: "--all" };
    const projects = [], addSlug = (raw) => {
      let slug = String(raw || "").trim().replace(/^(?:\.\/|\/)+|\/+$/g, "");
      if (!slug || slug === "--all" || slug.includes("/")) return;
      if (slug === "config") slug = "tasks";
      if (!projects.includes(slug)) projects.push(slug);
    };
    for (const tp of rawTargets) addSlug(tp);
    for (const b of plan?.batches || []) for (const rel of b?.expected_files || []) { const norm = SprintPlanReducer.normalizeRelPath(rel); if (norm) addSlug(norm.includes("/") ? norm.split("/", 1)[0] : "tasks"); }
    if (projects.length === 0) return { allProjects: true, projects: [], label: "--all" };
    if (projects.includes("core")) ["audio", "compactorx", "chatx"].forEach(addSlug);
    return { allProjects: false, projects, label: projects.join(", ") };
  }

  /** Collect deduplicated changed_files for intermediate batch test gates. */
  static collectBatchChangedFiles(ctrl, batch = null) {
    SprintOoTrimHelper.armIntermediateBatchRunTests(ctrl);
    if (ctrl?.state?.inFinalAllGate) return [];
    const effBatch = batch || ctrl?.getCurrentBatch?.() || null, out = [];
    for (const item of [...(ctrl?.state?.verifiedBatchFiles || []), ...(ctrl?.state?.authorizedCallerTestFiles || []), ...(ctrl?.state?.authorizedOoTrimFiles || []), ...(effBatch?.expected_files || [])]) {
      const norm = SprintPlanReducer.normalizeRelPath(item);
      if (norm && !out.includes(norm)) out.push(norm);
    }
    return out;
  }

  static _shouldStageDiscoveryUnsent(ctrl, outboundKind = "") {
    if (!String(outboundKind || "").startsWith("discovery_")) return false;
    const hasHud = Boolean(ctrl?._yoloExplicit === true || ctrl?.stageDiscoveryUnsentWhenManual === true || !(typeof ctrl?.constructor === "function" && ctrl instanceof ctrl.constructor) || ctrl.runtimeCoordinator || ctrl.onOpenSprintDrawer || ctrl.chromeStorage);
    if (!hasHud) return false;
    return SprintPlanReducer.normalizeAutonomyMode(ctrl?.state?.autonomyMode || ctrl?.state?.seedManifest?.autonomy_mode || "yolo", "yolo") === "manual" || !ctrl?.yoloAutoStart;
  }

  static _stageDiscoveryFollowupUnsent(ctrl, outboundRecord) {
    const pauseSt = ctrl?.constructor?.STATUS?.PAUSED || "PAUSED";
    ctrl._awaitingInitialStageCommit = false;
    if (ctrl?.state) ctrl.state.pendingOutbound = outboundRecord;
    ctrl?.recordStagedComposerPrompt?.(outboundRecord.prompt, { gear: outboundRecord.gear, outboundKind: outboundRecord.outboundKind, baseline: outboundRecord.baseline });
    const msg = "Stage-0 discovery follow-up staged unsent (YOLO off / manual mode) — review in composer and click Submit or Resume.";
    ctrl?._setStatus?.(pauseSt, msg);
    ctrl?.onNotify?.(msg, false);
    return { paused: true, stagedUnsent: true };
  }

  /** Run the strict Stage-4 Seatbelt test gate and route host verification. */
  static async runStage4FinalAllGate(ctrl) {
    const stage4Guard = SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(ctrl);
    if (!stage4Guard.ok) return stage4Guard.nextStep;
    ctrl.state.inFinalAllGate = true;
    SprintExecutionGatekeeper._bindReadControllerScope(ctrl);
    const statuses = ctrl.constructor?.STATUS || {}, scope = SprintExecutionGatekeeper.resolveStage4TargetProjects(ctrl.state.plan), gateDesc = scope.allProjects ? "--all" : scope.label;
    ctrl._setStatus(statuses.TESTING || "TESTING", scope.allProjects ? "Running final --all Seatbelt workspace test gate…" : `Running final Seatbelt test gate (${scope.label})…`);
    const cbToken = SprintExecutionGatekeeper._captureBatchCallbackToken(ctrl), entryTurn = Number(ctrl?.state?.lastProcessedTurnNumber) || 0;
    const basePayload = { runStaticChecks: true, skipOoGranularity: false, includeOutput: true, sprintId: ctrl.state.plan?.sprint_id || null, batchId: "final_all", ...SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl) };
    const testRes = await ctrl.bridge.runTests(scope.allProjects ? { allProjects: true, ...basePayload } : { allProjects: false, projects: scope.projects, ...basePayload });
    if (!SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, cbToken, testRes) || (Number(ctrl?.state?.lastProcessedTurnNumber) || 0) > entryTurn) return null;
    const tr = testRes?.data?.test_result;
    if (!testRes || !testRes.ok || !tr) {
      ctrl._setStatus(statuses.PAUSED || "PAUSED", `Final (${gateDesc}) test runner error: ${testRes?.error || `invalid /run-tests (${gateDesc}) response`}`);
      ctrl.onNotify?.(ctrl.state.statusDetail, true);
      return null;
    }
    const receipt = SprintExecutionGatekeeper.verifyProjectTestReceipts(scope.allProjects ? (ctrl.state.plan?.target_projects || []) : scope.projects, tr);
    if ((tr.ran && !tr.ok) || !receipt.ok) {
      return await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "final_all", gateLabel: scope.allProjects ? "Final --all workspace gate" : `Final (${scope.label}) gate`, batchId: "final_all", testResult: tr, extraFailedProjects: receipt.failedProjects });
    }
    SprintExecutionGatekeeper._checkTestPayloadFresh(ctrl, testRes, { advance: true, clearFailed: true });
    SprintExecutionGatekeeper._dismissFailureToast(ctrl, { ackServer: true });
    Object.assign(ctrl.state, { inTestRepair: false, testRepairAttempts: 0, inQuarantineRepair: false, syntaxRepairAttempts: 0, inOoTrim: false, lastFailedTestRunId: 0 });
    const manualActions = ctrl.getManualActions?.() || [];
    if (typeof ctrl.bridge?.completeSprint === "function" && ctrl.state.plan) {
      try {
        const compRes = await ctrl.bridge.completeSprint({ sprintId: ctrl.state.plan.sprint_id, title: ctrl.state.plan.title, manualActions, completedBatches: ctrl.state.completedBatchIds });
        if (compRes?.ok && compRes.data?.rel_path) ctrl.state.completedActionsRelPath = compRes.data.rel_path;
        if (compRes?.ok && compRes.data?.vcs_seal) ctrl.state.vcsSeal = compRes.data.vcs_seal;
      } catch (_) {}
    }
    if (manualActions.length > 0) {
      let stagedOk = false;
      if (ctrl.stageVerificationDraft === true) {
        const stage4Prompt = SprintExecutionGatekeeper.buildStage4VerificationPrompt(ctrl.state.plan, manualActions);
        try {
          const stageRes = await ctrl.injector?.stageRetryPromptInComposer?.(stage4Prompt);
          stagedOk = stageRes ? stageRes.ok !== false : Boolean(ctrl.injector && !(ctrl.injector instanceof PromptAttachmentInjector));
          if (stagedOk) ctrl.recordStagedComposerPrompt?.(stage4Prompt, { gear: "LOW", outboundKind: "stage4_verify" });
        } catch (_) {}
      }
      if (ctrl.enableStage4ManualGate || ctrl.onOpenSprintDrawer || ctrl.runtimeCoordinator || stagedOk) {
        const awaitSt = statuses.AWAITING_MANUAL_ACTIONS || "AWAITING_MANUAL_ACTIONS";
        ctrl._setStatus(awaitSt, `Final (${gateDesc}) tests PASS — verify ${manualActions.length} host action(s) in Sprint Drawer.`);
        if (ctrl.state.plan?.sprint_id) await ctrl._syncServerLedger?.({ op: "get", sprintId: ctrl.state.plan.sprint_id, status: awaitSt });
        ctrl.onOpenSprintDrawer?.();
        ctrl.onNotify?.(ctrl.state.statusDetail, false);
        return null;
      }
    }
    await ctrl.completeManualActionsGate?.(`Sprint completed — all batches and final (${gateDesc}) Seatbelt tests PASS.`);
    return null;
  }

  static _ensureUpdateBlockSets(ctrl) {
    return SprintPlanLedgerSync.ensureUpdateBlockSets(ctrl);
  }

  static _persistUpdateBlockSets(ctrl) {
    return SprintPlanLedgerSync.persistUpdateBlockSets(ctrl);
  }

  static _applySingleUpdateIdempotent(plan, rawUpd, ctrlState) {
    return SprintPlanLedgerSync.applySingleUpdateIdempotent(plan, rawUpd, ctrlState);
  }

  static _syncBatchesFromServerLedger(ctrl, serverLedger) {
    return SprintPlanLedgerSync.syncBatchesFromServerLedger(ctrl, serverLedger);
  }

  /** Synchronize runtime sprint plan batches and manual actions with server. */
  static syncPlanWithServerUpdates(ctrl, sprintUpdates = [], serverLedger = null, opts = null) {
    return SprintPlanLedgerSync.syncPlanWithServerUpdates(ctrl, sprintUpdates, serverLedger, opts, SprintExecutionGatekeeper._bindReadControllerScope);
  }

  /** Route a Resume ingest halt into a 1-round Quarantine repair or draft. */
  static async handleResumeSyncHalt(ctrl, syncRes, turns = []) {
    if (!ctrl || !syncRes?.halted) return null;
    const latestTurnNum = (Array.isArray(turns) ? turns : []).filter((t) => t && !t.isStreaming).reduce((mx, t) => Math.max(mx, Number(t.turnNumber) || 0), 0);
    const turnNum = Number(syncRes.failedTurnNumber) || latestTurnNum || 1, isLatestTurn = latestTurnNum === 0 || turnNum >= latestTurnNum;
    const res = syncRes.failedResponse || {}, qInfo = res.data?.quarantine || {}, qErrors = Array.isArray(res.data?.errors) ? res.data.errors : [], blk = syncRes.failedBlock || {};
    const quarantinedFile = qErrors.map((e) => e?.rel_path || e?.jump_path).find(Boolean) || blk.patchPaths?.[0] || blk.filePaths?.[0] || "raw_capture.txt";
    const errSummary = res.data?.error || res.error || "Pre-flight quarantine validation error";
    if (syncRes.haltKind === "quarantine" && isLatestTurn) {
      if (!(ctrl._quarantinedBlockIds instanceof Set)) ctrl._quarantinedBlockIds = new Set();
      if (blk.blockId) ctrl._quarantinedBlockIds.add(blk.blockId);
      SprintExecutionGatekeeper._snapshotPreTestDiskState(ctrl);
      Object.assign(ctrl.state, { inQuarantineRepair: true, pendingBlockId: blk.blockId || null });
      await ctrl._ensurePromptsLoaded?.();
      const batchId = ctrl.getCurrentBatch?.()?.id || (ctrl.state.inFinalAllGate ? "final_all" : "batch"), filesDir = String(qInfo.files_dir || "tasks/data/.quarantine/files").replace(/\/+$/, "");
      const syntaxPrompt = ctrl._renderTemplate ? ctrl._renderTemplate("sprint_repair_syntax", { GEAR: "MED", BATCH_ID: batchId, REPAIR_ATTEMPT: 1, MAX_REPAIR_ATTEMPTS: 1, QUARANTINE_FILES_DIR: filesDir, ERROR_SUMMARY: errSummary }) : `[MED]\nRepair quarantined Turn #${turnNum} (${quarantinedFile}):\n${errSummary}`;
      if ((Number(ctrl.state.resumeQuarantineRepairCount) || 0) < 1) {
        Object.assign(ctrl.state, { resumeQuarantineRepairCount: 1, syntaxRepairAttempts: 1 });
        SprintExecutionGatekeeper._dismissFailureToast(ctrl, { ackServer: true });
        ctrl._persistState?.();
        ctrl.onNotify?.(`🛠️ Quarantine on Turn #${turnNum} (${quarantinedFile}) — launching 1-round auto-repair…`, false);
        return { type: "SEND_OUTBOUND", gear: "MED", prompt: syntaxPrompt, fileSpecs: [], outboundKind: "repair_syntax" };
      }
      if (SprintExecutionGatekeeper._hasPrePauseRescueCandidate(ctrl)) {
        const prePause = await SprintSettlementRechecker.tryAutoIngestSettledBlocksBeforePause(ctrl, { provenance: SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl) });
        if (prePause?.ingested && prePause.nextStep) return prePause.nextStep;
      }
      try { await ctrl.injector?.stageRetryPromptInComposer?.(syntaxPrompt); } catch (_) {}
      const toastMsg = `🛠️ Quarantine on Turn #${turnNum} (${quarantinedFile}) — repair prompt staged unsent in composer.`;
      ctrl._setStatus?.(ctrl.constructor?.STATUS?.PAUSED_QUARANTINE || "PAUSED_QUARANTINE", toastMsg);
      ctrl.onNotify?.(toastMsg, true);
      return null;
    }
    ctrl.onNotify?.(`⚠️ Resume paused on Turn #${turnNum} (${quarantinedFile}): ${errSummary}`, true);
    return null;
  }

  static _areAllPlanBatchesDone(ctrl, ignoreFinalFlag = false) {
    return SprintPlanLedgerSync.areAllPlanBatchesDone(ctrl, ignoreFinalFlag);
  }
  /** Route null-batch states to Stage-0 discovery or Stage-4 completion. */
  static resolveNullBatchFallback = (ctrl, opts = {}) =>
    SprintPlanLedgerSync.resolveNullBatchFallback(ctrl, opts, {
      resolveProvenance: SprintExecutionGatekeeper.resolveBridgeProvenance,
      runStage4: SprintExecutionGatekeeper.runStage4FinalAllGate,
    });
}
