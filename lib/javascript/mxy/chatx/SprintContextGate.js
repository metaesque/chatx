/**
 * Context-window soft/hard gate evaluator, 1-turn lease handler, fresh-chat handoff
 * pack builder, and wake-locked driver loop error recorder for SprintController.
 */

import { GemxConfig } from "./GemxConfig.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintHandoffRecoveryHelper } from "./SprintHandoffRecoveryHelper.js";
import { SprintPackPruner } from "./SprintPackPruner.js";
import { SprintPlanLedgerSync } from "./SprintPlanLedgerSync.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";
import { WorkerTimer } from "../core/chromex/WorkerTimer.js";

const NON_BUNDLE_PROJECTS = new Set(["config"]);

/** Evaluates sprint context/turn gates, 1-turn leases, handoff packs, and driver errors. */
export class SprintContextGate {
  /** Computes the recommended visible Mode B output ceiling hint for gear and context band. */
  static computeByteCeilingHint(gear = "MED", ledger = null) {
    const band = ledger?.band ? String(ledger.band) : "GREEN";
    const tok = Number.isFinite(ledger?.effectiveContextTokens) ? ledger.effectiveContextTokens : 0;
    if (String(gear || "").toUpperCase() === "HIGH" || band !== "GREEN" || tok >= GemxConfig.CONTEXT.GREEN_MAX_TOKENS) {
      return "<= 22-28 KB";
    }
    return "<= 35-45 KB";
  }

  static _collectExistingDiskRels(workspaceFiles = []) {
    const existingRels = new Set();
    for (const wf of workspaceFiles || []) {
      if (!wf || wf.external_only) continue;
      if (wf.rel_path) existingRels.add(SprintPlanReducer.normalizeRelPath(wf.rel_path));
      if (Array.isArray(wf.manifest_files)) {
        for (const mf of wf.manifest_files) {
          if (mf?.rel_path && (mf.live_disk_sha12 === undefined || Boolean(mf.live_disk_sha12))) {
            existingRels.add(SprintPlanReducer.normalizeRelPath(mf.rel_path));
          }
        }
      }
    }
    return existingRels;
  }

  static _isPackableContextRel(rawPath, existingRels) {
    const norm = SprintPlanReducer.normalizeRelPath(rawPath);
    if (!norm || !SprintPlanReducer.isSafeRelPath(norm) || SprintPlanReducer.isAlwaysGatedPath(norm)) return false;
    if (norm === "hcip/data/meta_operations_manual.md") return false;
    if (!existingRels || existingRels.size === 0 || existingRels.has(norm)) return true;
    if (norm.startsWith("config/")) return true;
    const parts = norm.split("/");
    return parts.length >= 3 && parts[1] === "data";
  }

  static _isRouterDocRel(rawPath) {
    const norm = SprintPlanReducer.normalizeRelPath(rawPath);
    if (norm === "WORKSPACE_INTERFACE.md" || norm === "WORKSPACE_INVENTORY.md") return true;
    const parts = norm.split("/");
    return (
      parts.length === 3 &&
      parts[1] === "docs" &&
      (parts[2] === "INTERFACE.md" || parts[2] === "INVENTORY.md")
    );
  }

  /** Returns true when spec has max_discovery_turns == 0, all batches run_tests == false, and explicit context_files. */
  static hasExplicitDataOnlyContextBypass(primarySpec = null, fallbackSpec = null) {
    const p = primarySpec && typeof primarySpec === "object" ? primarySpec : null;
    const f = fallbackSpec && typeof fallbackSpec === "object" ? fallbackSpec : null;
    if (!p && !f) return false;
    const rawDisc = p?.max_discovery_turns !== undefined ? p.max_discovery_turns : f?.max_discovery_turns;
    if (rawDisc !== 0) return false;
    const rawCtx = Array.isArray(p?.context_files) && p.context_files.length > 0
      ? p.context_files
      : Array.isArray(f?.context_files) ? f.context_files : [];
    const hasCtx = rawCtx.some((c) => Boolean(SprintPlanReducer.normalizeRelPath(c)));
    if (!hasCtx) return false;
    const rawBatches = Array.isArray(p?.batches) && p.batches.length > 0
      ? p.batches
      : Array.isArray(f?.batches) ? f.batches : null;
    if (rawBatches) {
      const realBatches = rawBatches.filter((b) => b && !b.synthetic && String(b.id) !== "0");
      return realBatches.length > 0 && realBatches.every((b) => b.run_tests === false);
    }
    return Boolean(
      SprintPlanReducer.isDataOnlyManifestOrSeed(p) ||
        SprintPlanReducer.isDataOnlyManifestOrSeed(f)
    );
  }

  /** Returns true when a seed, plan, or remaining manifest qualifies for data-only pack bypass. */
  static isDataOnlyContext(primarySpec = null, fallbackSpec = null) {
    return Boolean(
      SprintPlanReducer.isDataOnlyManifestOrSeed(primarySpec) ||
        SprintPlanReducer.isDataOnlyManifestOrSeed(fallbackSpec)
    );
  }

  /** Resolves <=240 KB governance, project router, and context_files paths for a seed. */
  static buildSeedPackFiles({
    seed,
    workspaceFiles = [],
    maxBytes = SprintPackPruner.CONTINUATION_PACK_CAP_BYTES,
  } = {}) {
    const { existingRels, bytesByRel, measuredRels } = SprintPackPruner.indexWorkspaceFileBytes(workspaceFiles);
    const hasWsInventory = existingRels.size > 0;
    if (SprintContextGate.hasExplicitDataOnlyContextBypass(seed)) {
      const bypassFiles = [];
      for (const ctxRel of seed?.context_files || []) {
        const norm = SprintPlanReducer.normalizeRelPath(ctxRel);
        if (SprintContextGate._isRouterDocRel(norm)) continue;
        if (SprintContextGate._isPackableContextRel(norm, existingRels) && !bypassFiles.includes(norm)) {
          bypassFiles.push(norm);
        }
      }
      return bypassFiles;
    }

    const isDataOnly = SprintContextGate.isDataOnlyContext(seed);
    const isAvailable = (norm) => !hasWsInventory || existingRels.has(norm);
    const maxAutoInvBytes = 75 * 1024;
    const isAutoEligibleInventory = (rel) => {
      const norm = SprintPlanReducer.normalizeRelPath(rel);
      return !measuredRels?.has(norm) || (bytesByRel.get(norm) || 0) <= maxAutoInvBytes;
    };
    const targetProjects = [];
    for (const rawProj of seed?.target_projects || []) {
      const proj = String(rawProj || "").trim();
      if (proj && !NON_BUNDLE_PROJECTS.has(proj) && !targetProjects.includes(proj)) {
        targetProjects.push(proj);
      }
    }
    const normCtx = [];
    for (const ctxRel of seed?.context_files || []) {
      const norm = SprintPlanReducer.normalizeRelPath(ctxRel);
      if (!norm || SprintPackPruner.isSyncedCommonMirror(norm) || normCtx.includes(norm)) continue;
      if (SprintContextGate._isPackableContextRel(norm, existingRels)) normCtx.push(norm);
    }
    const hasProjInterface =
      !isDataOnly &&
      (targetProjects.some((proj) => isAvailable(`${proj}/docs/INTERFACE.md`)) ||
        normCtx.some((rel) => rel.endsWith("/docs/INTERFACE.md") && SprintPackPruner._isProjectRouterDoc(rel)));

    const candidates = [];
    const pushCand = (rawRel, priority, prechecked = false) => {
      const norm = SprintPlanReducer.normalizeRelPath(rawRel);
      if (!norm || SprintPackPruner.isSyncedCommonMirror(norm)) return;
      if (candidates.some((c) => c.norm === norm)) return;
      if (!prechecked && !isAvailable(norm)) return;
      candidates.push({
        norm,
        priority,
        bytes: bytesByRel.get(norm) || 0,
        measured: Boolean(measuredRels?.has(norm)),
      });
    };

    pushCand("AGENTS.md", 0);
    pushCand("config/prompts/profiles/gemini_web.md", 0);
    if (!isDataOnly && !hasProjInterface) {
      pushCand("WORKSPACE_INTERFACE.md", 3);
      pushCand("WORKSPACE_INVENTORY.md", 4);
    }
    for (const proj of targetProjects) {
      pushCand(`${proj}/docs/AGENTS.md`, 0);
      if (!isDataOnly) {
        pushCand(`${proj}/docs/INTERFACE.md`, 2);
        const invRel = `${proj}/docs/INVENTORY.md`;
        if (isAutoEligibleInventory(invRel)) pushCand(invRel, 1);
      }
    }
    for (const norm of normCtx) {
      if (isDataOnly && SprintContextGate._isRouterDocRel(norm)) continue;
      if (!isDataOnly && hasProjInterface && (norm === "WORKSPACE_INTERFACE.md" || norm === "WORKSPACE_INVENTORY.md")) {
        continue;
      }
      const isSmallProjInv = norm.endsWith("/docs/INVENTORY.md") && norm.split("/").length === 3 && isAutoEligibleInventory(norm);
      const prio = isSmallProjInv ? 1 : norm.endsWith("INVENTORY.md") ? 4 : SprintContextGate._isRouterDocRel(norm) ? 2 : 1;
      pushCand(norm, prio, true);
    }
    return SprintPackPruner._admitAndOrderCandidates(candidates, maxBytes);
  }

  /** Collects existing safe workspace paths created or modified in completed prior batches. */
  static collectPriorBatchFiles({
    plan = null, workspaceFiles = [], completedBatchIds = [], verifiedBatchFiles = [], priorBatchFiles = [],
  } = {}) {
    return SprintBatchHydrator.collectHandoffTargetFiles(plan, {
      workspaceFiles, completedBatchIds, verifiedBatchFiles, priorBatchFiles,
    }).priorFiles.filter((rel) => !SprintPackPruner.isSyncedCommonMirror(rel));
  }

  /** Builds <=240 KB pruned continuation handoff inputs (routers + active batch k only). */
  static buildHandoffPackFiles({
    plan,
    remainingManifest,
    workspaceFiles = [],
    completedBatchIds = [],
    verifiedBatchFiles = [],
    maxBytes = SprintPackPruner.CONTINUATION_PACK_CAP_BYTES,
  } = {}) {
    const isDataOnly = SprintContextGate.isDataOnlyContext(remainingManifest, plan);
    const explicitContextOnly = SprintContextGate.hasExplicitDataOnlyContextBypass(remainingManifest, plan);
    return SprintPackPruner.buildContinuationPackFiles({
      plan,
      remainingManifest,
      workspaceFiles,
      completedBatchIds,
      verifiedBatchFiles,
      isDataOnly,
      explicitContextOnly,
      maxBytes,
    });
  }

  static _extractKvMaxKnownTurn(ctrl, ledger = null) {
    let best = Math.max(
      0,
      Math.trunc(Number(ledger?.maxKnownTurn) || 0),
      Math.trunc(Number(ledger?.kvVerifiedTurn) || 0),
      Math.trunc(Number(ctrl?.kvPossessionLedger?.maxKnownTurn) || 0),
      Math.trunc(Number(ctrl?.kvLedger?.maxKnownTurn) || 0)
    );
    const guard =
      ctrl?.compactionGuard || ctrl?.runtimeCoordinator?.hud?.compactionGuard || null;
    if (!guard || typeof guard !== "object") return best;
    const scope =
      (typeof ctrl?.pathScopeGetter === "function" && ctrl.pathScopeGetter()) ||
      guard.activeScope ||
      guard._activeScope ||
      "";
    const activeLed =
      guard.getActiveLedger?.() ||
      guard.getLedger?.(scope) ||
      guard.activeLedger ||
      guard.ledger ||
      null;
    best = Math.max(best, Math.trunc(Number(activeLed?.maxKnownTurn) || 0));
    const map = guard.ledgers || guard._ledgers || null;
    if (map instanceof Map) {
      if (scope && map.has(scope)) {
        best = Math.max(best, Math.trunc(Number(map.get(scope)?.maxKnownTurn) || 0));
      } else if (!scope) {
        for (const entry of map.values()) {
          best = Math.max(best, Math.trunc(Number(entry?.maxKnownTurn) || 0));
        }
      }
    }
    return best;
  }

  /** Resolve monotonic turn watermark across KV, state, telemetry, and DOM. */
  static resolveMonotonicTurnCount(ctrl, explicitLedger = null) {
    const ledger = explicitLedger || ctrl?.getLedger?.() || null;
    const turns =
      typeof ctrl?.getTurns === "function"
        ? ctrl.getTurns() || []
        : Array.isArray(ctrl?.turns)
        ? ctrl.turns
        : [];
    let domSignal = Array.isArray(turns) ? turns.length : 0;
    if (Array.isArray(turns)) {
      for (const t of turns) {
        domSignal = Math.max(
          domSignal,
          Math.trunc(Number(t?.turnNumber) || 0),
          Math.trunc(Number(t?.telemetry?.reportedTurn ?? t?.reportedTurn) || 0)
        );
      }
    }
    let metricSignal = Math.trunc(Number(ledger?.reportedTurn) || 0);
    if (Array.isArray(ledger?.turnMetrics)) {
      for (const m of ledger.turnMetrics) {
        metricSignal = Math.max(
          metricSignal,
          Math.trunc(Number(m?.turnNumber) || 0),
          Math.trunc(Number(m?.reportedTurn) || 0)
        );
      }
    }
    const kvMax = SprintContextGate._extractKvMaxKnownTurn(ctrl, ledger);
    const st = ctrl?.state && typeof ctrl.state === "object" ? ctrl.state : null;
    const scopeKey = st
      ? `${st.plan?.sprint_id || st.seedManifest?.sprint_id || ""}::${
          (typeof ctrl?.pathScopeGetter === "function" && ctrl.pathScopeGetter()) || ""
        }`
      : "";
    const scopeChanged = Boolean(
      st && st._turnWatermarkScope && st._turnWatermarkScope !== scopeKey
    );
    const savedWatermark =
      st && !scopeChanged ? Math.trunc(Number(st.turnWatermark) || 0) : 0;
    const stateMax = st
      ? Math.max(
          savedWatermark,
          Math.trunc(Number(st.lastProcessedTurnNumber) || 0),
          Math.trunc(Number(st.manifestTurnNumber) || 0),
          Math.trunc(Number(st.batchStartTurnNumber) || 0)
        )
      : 0;
    const durableWatermark = Math.max(0, domSignal, metricSignal, kvMax, stateMax);
    if (st && (durableWatermark > savedWatermark || scopeChanged)) {
      st.turnWatermark = durableWatermark;
      st._turnWatermarkScope = scopeKey;
    }
    return Math.max(durableWatermark, Math.trunc(Number(ledger?.turnCount) || 0));
  }

  /** Return true when sprint hits compaction, Turn-24/28 gate, or context gate. */
  static isOverContextGate(ctrl, opts = {}) {
    if (!ctrl || ctrl.state?.inFinalAllGate) return false;
    const ledger = opts?.ledger || ctrl.getLedger?.() || null;
    const turns = SprintContextGate.resolveMonotonicTurnCount(ctrl, ledger);
    return SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
      ...opts,
      ledger,
      turnCount: turns,
    }).overGate;
  }

  /** Pause sprint at context/Turn-24 gate or run YOLO boundary handoff. */
  static pauseAtContextGate(ctrl, prefixNote = "", pendingOutbound = null) {
    const ledger = ctrl.getLedger?.() || null;
    ctrl.state.pendingOutbound = pendingOutbound;
    if (ledger?.compactedDetected) {
      return ctrl.pauseForCompaction(
        `🚨 PAUSED_COMPACTED: ${ledger.evictedSummary || "Server KV compaction detected"} — click Rescue & Handoff.`
      );
    }
    const turns = SprintContextGate.resolveMonotonicTurnCount(ctrl, ledger);
    const turnRed = GemxConfig.SPRINT.TURN_RED_THRESHOLD || 24;
    const postLeaseRotate = Boolean(ctrl.state?.rotateAfterBatchPass);
    const tokLbl = GemxConfig.formatCompactTokens(
      ledger?.effectiveContextTokens || ctrl.contextGateTokens
    );
    const prefix = prefixNote ? `${prefixNote} · ` : "";
    const isTurnGate = turns >= turnRed || postLeaseRotate;
    ctrl._setStatus(
      ctrl.constructor.STATUS.PAUSED_CONTEXT_GATE,
      isTurnGate
        ? `${prefix}Turn #${turns} reached RED turn gate (>= ${turnRed}, ${tokLbl}) — choose 1 More Turn Here or Spawn Fresh Chat.`
        : `${prefix}Context at ${tokLbl} (>= 750k gate) — choose 1 More Turn Here or Spawn Fresh Chat.`
    );
    ctrl.onNotify?.(ctrl.state.statusDetail, false);
    const isBatchBoundary = !pendingOutbound || pendingOutbound.outboundKind === "batch_step";
    const effMode = ctrl.state.plan?.autonomy_mode || ctrl.state.autonomyMode || "yolo";
    if (
      isTurnGate &&
      isBatchBoundary &&
      effMode === "yolo" &&
      typeof ctrl.bridge?.packFiles === "function" &&
      typeof ctrl.runtimeMessenger === "function"
    ) {
      ctrl._turnGateHandoffPromise = ctrl.spawnFreshChatAndContinue();
    }
    return true;
  }

  /** Auto-handoff YOLO sprints at Turn-24/28 or context gate pre-repair. */
  static async maybeAutoHandoffBeforeRepair(ctrl, opts = {}) {
    if (!ctrl || !ctrl.hasPlan?.() || ctrl.state?.inFinalAllGate) {
      return { handedOff: false, gated: false };
    }
    await SprintHandoffRecoveryHelper.drainSettledBlocksBeforeContextGate(ctrl, opts);
    if (!SprintContextGate.isOverContextGate(ctrl, opts)) {
      return {
        handedOff: false,
        gated: false,
        leaseGranted: Boolean(
          ctrl.state?.intraBatchTurnLeaseActive || ctrl.state?.stickyYellowContextLease
        ),
      };
    }
    const ledger = ctrl.getLedger?.() || null;
    const prefixNote = String(opts?.prefixNote || "Turn-24/context gate reached before repair");
    if (ledger?.compactedDetected) {
      SprintContextGate.pauseAtContextGate(ctrl, prefixNote, opts?.pendingOutbound || null);
      return { handedOff: false, gated: true, pausedForCompaction: true };
    }
    const rawMode = String(
      opts?.autonomyMode ||
        ctrl.state?.plan?.autonomy_mode ||
        ctrl.state?.autonomyMode ||
        (ctrl.yoloAutoStart ? "yolo" : "manual")
    )
      .trim()
      .toLowerCase();
    const isYolo = opts?.isYolo !== undefined ? Boolean(opts.isYolo) : rawMode === "yolo";
    const hasCustomSpawn =
      typeof ctrl.spawnFreshChatAndContinue === "function" &&
      ctrl.spawnFreshChatAndContinue !== ctrl.constructor?.prototype?.spawnFreshChatAndContinue;
    const canSpawn =
      hasCustomSpawn ||
      (typeof ctrl.bridge?.packFiles === "function" &&
        typeof ctrl.runtimeMessenger === "function");
    if (isYolo && canSpawn) {
      if (ctrl.state) ctrl.state.pendingOutbound = null;
      const res =
        typeof ctrl.spawnFreshChatAndContinue === "function"
          ? await ctrl.spawnFreshChatAndContinue()
          : await SprintContextGate.spawnFreshChatAndContinue(ctrl);
      return {
        handedOff: Boolean(res?.ok || res?.rateLimited),
        gated: true,
        handoffResult: res,
      };
    }
    SprintContextGate.pauseAtContextGate(ctrl, prefixNote, opts?.pendingOutbound || null);
    return { handedOff: false, gated: true };
  }

  /** Evaluates whether a 1-turn lease is permitted (allowing Turn >= 24 below the 780k hard wall). */
  static evaluateLeaseEligibility(ledger, defaultHardWall = GemxConfig.SPRINT.HARD_WALL_TOKENS) {
    if (!ledger || typeof ledger !== "object") return { allowed: true, reason: "" };
    const hardWall = Number(ledger.hardWallTokens) || Number(defaultHardWall) || 780000;
    const effTokens = Number(ledger.effectiveContextTokens) || 0;
    if (ledger.compactedDetected) {
      return {
        allowed: false,
        reason: `Hard compaction wall reached (${ledger.evictedSummary || "KV compaction detected"}) — Spawn Fresh Chat & Continue Sprint.`,
      };
    }
    if (effTokens >= hardWall) {
      const tokLbl = GemxConfig.formatCompactTokens(effTokens || hardWall);
      return {
        allowed: false,
        reason: `Hard compaction wall reached (${tokLbl} >= ${GemxConfig.formatCompactTokens(hardWall)}) — Spawn Fresh Chat & Continue Sprint.`,
      };
    }
    return { allowed: true, reason: "" };
  }

  /** Grants a 1-turn and sticky intra-batch YELLOW lease below the 780k hard wall. */
  static async proceedOneMoreTurnHere(ctrl) {
    if (!ctrl?.hasPlan?.()) return false;
    const ledger = ctrl.getLedger?.() || null;
    const elig = SprintContextGate.evaluateLeaseEligibility(ledger, GemxConfig.SPRINT.HARD_WALL_TOKENS);
    if (!elig.allowed) {
      SprintHandoffRecoveryHelper.clearPostBatchLeaseState(ctrl.state);
      ctrl._setStatus(ctrl.constructor.STATUS.PAUSED_CONTEXT_GATE, elig.reason);
      ctrl.onNotify?.(ctrl.state.statusDetail, true);
      return false;
    }
    const curBatch = ctrl.getCurrentBatch();
    Object.assign(ctrl.state, {
      singleTurnContextLease: true,
      stickyYellowContextLease: true,
      stickyYellowLeaseBatchId: String(curBatch?.id || ""),
    });
    const pending = ctrl.state.pendingOutbound;
    ctrl.state.pendingOutbound = null;
    ctrl.state.stagedBySprintInComposer = null;
    ctrl._persistState();
    if (pending && pending.prompt) {
      return await ctrl._launchDriver({
        type: "SEND_OUTBOUND", gear: pending.gear || "MED", prompt: pending.prompt,
        fileSpecs: pending.fileSpecs || [], outboundKind: pending.outboundKind || "leased_turn",
      });
    }
    if (curBatch && (ctrl.state.verifiedBatchFiles || []).length > 0) {
      const ev = SprintPlanReducer.evaluateBatchFiles(curBatch, ctrl.state.verifiedBatchFiles);
      if (!ev.complete) {
        const nextMissingStep = ctrl._handleIncompleteBatchFiles();
        if (nextMissingStep) return await ctrl._launchDriver(nextMissingStep);
      }
    }
    return await ctrl._launchDriver({ type: "SEND_BATCH_STEP" });
  }

  /** Populates state.lastError, pauses the sprint, persists state, and notifies HUD on driver errors. */
  static recordDriverError(ctrl, err, runId = null) {
    if (!ctrl || err?.__sprintLoopCancelled) return null;
    if (runId !== null && ctrl._loopRunId !== runId) return null;
    const msg = err && err.message ? String(err.message) : String(err || "Unknown sprint driver error");
    ctrl._awaitingInitialStageCommit = false;
    ctrl._initialStageFailed = null;
    ctrl.state.lastError = msg;
    if (!ctrl._pauseRequested) {
      ctrl._setStatus(ctrl.constructor.STATUS.PAUSED, `Sprint error: ${msg}`);
      ctrl.onNotify?.(`Sprint paused on error: ${msg}`, true);
    } else {
      ctrl._persistState?.();
      ctrl._emitStateChange?.();
    }
    return msg;
  }

  /** Runs the sprint step loop inside a Web Lock while capturing uncaught errors into state.lastError. */
  static async launchDriver(ctrl, initialStep) {
    if (ctrl._loopRunning) {
      if (ctrl.isRunning() && ctrl._activeLoopPromise) return await ctrl._activeLoopPromise;
      ctrl._cancelActiveLoop();
    }
    ctrl._pauseRequested = false;
    const runId = (ctrl._loopRunId = (Number(ctrl._loopRunId) || 0) + 1);
    ctrl._runEpoch = runId;
    ctrl._loopRunning = true;
    ctrl.state.lastError = null;
    ctrl._syncHeartbeatRegistration(false);
    const runCtrl = ctrl._createRunScopedProxy(runId);
    const lockTabKey = ctrl.tabId || ctrl._instanceLockNonce;

    let rawLockPromise;
    try {
      rawLockPromise = Promise.resolve(
        WorkerTimer.runWithTabWakeLock(`wmc_gemx_sprint_lock_${runId}`, lockTabKey, async () => {
          let step = initialStep;
          while (step && ctrl._isLoopRunActive(runId)) {
            ctrl._interceptedNextStep = null;
            if (step.type === "RUN_FINAL_ALL_GATE") {
              step = await ctrl._runStage4FinalAllGate(runCtrl);
              continue;
            }
            await ctrl._executeLoopSteps(step, runId);
            step = ctrl._isLoopRunActive(runId) ? ctrl._interceptedNextStep : null;
          }
          return true;
        }, ctrl.locksApi)
      );
    } catch (syncErr) {
      rawLockPromise = Promise.reject(syncErr);
    }

    const runPromise = rawLockPromise
      .catch((err) => {
        if (err && err.__sprintLoopCancelled) return false;
        SprintContextGate.recordDriverError(ctrl, err, runId);
        return false;
      })
      .finally(() => {
        if (ctrl._loopRunId === runId) {
          ctrl._interceptedNextStep = null;
          ctrl._loopRunning = false;
          ctrl._activeLoopPromise = null;
          ctrl._syncHeartbeatRegistration(false);
        }
      });

    ctrl._activeLoopPromise = runPromise;
    return await runPromise;
  }

  static _mergeDeclaredContextFiles(remainingManifest = null, plan = null) {
    const merged = [];
    for (const rel of [
      ...(Array.isArray(remainingManifest?.context_files) ? remainingManifest.context_files : []),
      ...(Array.isArray(plan?.context_files) ? plan.context_files : []),
    ]) {
      const norm = SprintPlanReducer.normalizeRelPath(rel);
      if (norm && !merged.includes(norm)) merged.push(norm);
    }
    return merged;
  }

  static async _packAndGuardHandoffFiles(ctrl, { plan, remainingManifest, nextBatch, verifiedSnap, declaredCtx }) {
    const STATUS = ctrl.constructor.STATUS;
    let wsFiles = ctrl.getWorkspaceFiles() || [];
    if (typeof ctrl.bridge.listWorkspaceFiles === "function") {
      try {
        const wfRes = await ctrl.bridge.listWorkspaceFiles();
        if (wfRes?.ok && Array.isArray(wfRes.data?.files)) wsFiles = wfRes.data.files;
      } catch (_) {}
    }
    const handoffCtx = {
      plan, remainingManifest, workspaceFiles: wsFiles, completedBatchIds: ctrl.state.completedBatchIds,
      verifiedBatchFiles: verifiedSnap, priorBatchFiles: plan.priorBatchFiles || plan.prior_batch_files || [],
    };
    let packInputs = SprintContextGate.buildHandoffPackFiles(handoffCtx);
    const carriedPrior = SprintContextGate.collectPriorBatchFiles(handoffCtx);
    const packName = SprintContextGate.formatHandoffPackName(plan.sprint_id, nextBatch.id);
    let packRes = await ctrl.bridge.packFiles({ files: packInputs, mode: "pack", packName });
    if (!packRes?.ok || !Array.isArray(packRes.data?.file_specs)) {
      const errMsg = `Handoff /pack failed: ${packRes?.error || "invalid response"}`;
      ctrl._setStatus(STATUS.PAUSED_CONTEXT_GATE, errMsg);
      ctrl.onNotify(errMsg, true);
      return { ok: false, error: errMsg };
    }
    let packGuard = SprintPackPruner.evaluateTurn1PackGuard(packRes.data, packRes.data.file_specs);
    let trimmedFiles = [];
    if ((packGuard.overContinuationCap || packGuard.overRollbackGuard) && packInputs.length > 1) {
      const trimPlan = SprintPackPruner.trimPackFilesForGuard(packInputs, packRes.data, {
        targetBytes: SprintPackPruner.CONTINUATION_PACK_CAP_BYTES,
        activeBatchFiles: nextBatch.expected_files,
        contextFiles: declaredCtx,
        workspaceFiles: wsFiles,
      });
      if (trimPlan.trimmed && trimPlan.files.length > 0) {
        const rePack = await ctrl.bridge.packFiles({ files: trimPlan.files, mode: "pack", packName });
        if (rePack?.ok && Array.isArray(rePack.data?.file_specs)) {
          packRes = rePack;
          packInputs = trimPlan.files;
          trimmedFiles = trimPlan.droppedFiles;
          packGuard = SprintPackPruner.evaluateTurn1PackGuard(packRes.data, packRes.data.file_specs);
        }
      }
    }
    return { ok: true, packRes, packGuard, trimmedFiles, carriedPrior };
  }

  static _buildSeededHandoffState(ctrl, plan, remainingManifest, nextBatch, mergedManualActions, handoffPrompt, priorBatchFiles = []) {
    const displayName = String(remainingManifest.name || remainingManifest.title || plan.name || plan.title || "").trim();
    const cleanPrior = Array.isArray(priorBatchFiles) ? priorBatchFiles.slice() : [];
    const seededPlan = {
      sprint_id: remainingManifest.sprint_id,
      name: displayName,
      title: String(remainingManifest.title || displayName),
      data_only: Boolean(remainingManifest.data_only || plan.data_only),
      target_projects: remainingManifest.target_projects.slice(),
      max_discovery_turns: remainingManifest.max_discovery_turns,
      context_files: SprintContextGate._mergeDeclaredContextFiles(remainingManifest, plan),
      manual_actions: mergedManualActions,
      batches: remainingManifest.batches.map((b) => ({ ...b, expected_files: b.expected_files.slice() })),
      currentBatchIndex: 0,
      priorBatchFiles: cleanPrior,
      authorizedControlPlaneFiles: Array.isArray(plan.authorizedControlPlaneFiles) ? plan.authorizedControlPlaneFiles.slice() : [],
      updateHistory: Array.isArray(plan.updateHistory) ? plan.updateHistory.slice() : [],
    };
    return {
      plan: seededPlan,
      priorBatchFiles: cleanPrior,
      completedBatchIds: ctrl.state.completedBatchIds.slice(),
      manualActions: mergedManualActions,
      autonomyMode: ctrl.state.autonomyMode || "yolo",
      yoloAutoStart: ctrl.yoloAutoStart,
      sprintStartedAtEpoch: ctrl.state.sprintStartedAtEpoch || ctrl._wallEpochMs(),
      handoffPrompt,
      nextGear: nextBatch.gear || "MED",
    };
  }

  /** Formats a deterministic <= 20-char safe handoff pack_name strictly from sprintId and batchId. */
  static formatHandoffPackName(sprintId = "sprint", batchId = "next") {
    return SprintPlanReducer.formatSprintPackName(sprintId || "sprint", batchId || "next", {
      suffix: "hnd",
      maxChars: 20,
    });
  }

  /** Packs pruned active-batch sprint context (<=240 KB, >300 KB guarded) and spawns a fresh tab. */
  static async spawnFreshChatAndContinue(ctrl) {
    const STATUS = ctrl.constructor.STATUS;
    if (ctrl._handoffInFlight || ctrl.state.status === STATUS.HANDOFF_PACKING || ctrl.state.status === STATUS.HANDOFF_DONE) {
      return { ok: false, rateLimited: true, error: "SPAWN_ALREADY_IN_FLIGHT: Sprint handoff already in progress." };
    }
    if (!ctrl.hasPlan()) return { ok: false, error: "No active sprint plan to hand off." };
    if (typeof ctrl.bridge?.packFiles !== "function") return { ok: false, error: "hodo bridge unavailable for POST /pack." };
    if (typeof ctrl.runtimeMessenger !== "function") return { ok: false, error: "Extension background relay unavailable for sprint handoff." };

    ctrl._handoffInFlight = true;
    try {
      await SprintHandoffRecoveryHelper.drainSettledBlocksBeforeContextGate(ctrl);
      const prep = await SprintPlanLedgerSync.prepareHandoffRemainingManifest(ctrl);
      if (!prep.ok) {
        if (prep.allBatchesDone) {
          ctrl.state.pendingOutbound = null;
          ctrl.onNotify?.(`✅ ${prep.error}`, false);
          return { ok: false, allBatchesDone: true, blocked: true, error: prep.error };
        }
        return { ok: false, error: prep.error || "No remaining sprint batches to hand off." };
      }
      const plan = prep.plan, remainingManifest = prep.remainingManifest;
      const mergedManualActions = ctrl.getManualActions();
      remainingManifest.manual_actions = mergedManualActions;
      const declaredCtx = SprintContextGate._mergeDeclaredContextFiles(remainingManifest, plan);
      remainingManifest.context_files = declaredCtx;

      const nextBatch = remainingManifest.batches[0];
      const verifiedSnap = (ctrl.state.verifiedBatchFiles || []).slice();
      if (verifiedSnap.length > 0) {
        const ev = SprintPlanReducer.evaluateBatchFiles(nextBatch, verifiedSnap);
        if (ev.missing.length > 0 && ev.missing.length < nextBatch.expected_files.length) nextBatch.expected_files = ev.missing.slice();
      }
      ctrl._setStatus(STATUS.HANDOFF_PACKING, `Packing workspace context for fresh-chat continuation (Batch ${nextBatch.id})…`);
      await ctrl._ensurePromptsLoaded();

      const packed = await SprintContextGate._packAndGuardHandoffFiles(ctrl, {
        plan, remainingManifest, nextBatch, verifiedSnap, declaredCtx,
      });
      if (!packed.ok) return { ok: false, error: packed.error };
      const { packRes, packGuard, trimmedFiles, carriedPrior } = packed;
      if (packGuard.overRollbackGuard && packGuard.warningMessage) ctrl.onNotify(`⚠️ ${packGuard.warningMessage}`, true);

      const completedSummary = SprintPackPruner.formatCompletedSummary(plan, ctrl.state.completedBatchIds);
      const handoffPrompt = ctrl._renderTemplate("sprint_handoff_new_chat", {
        NEXT_GEAR: nextBatch.gear || "MED", SPRINT_ID: plan.sprint_id, SPRINT_TITLE: plan.title,
        COMPLETED_BATCHES_SUMMARY: completedSummary, REMAINING_SPRINT_JSON: JSON.stringify(remainingManifest, null, 2),
        NEXT_BATCH_ID: nextBatch.id, NEXT_BATCH_TITLE: nextBatch.title,
        NEXT_EXPECTED_FILES_BULLETS: nextBatch.expected_files.map((f) => "  - " + f).join("\n"),
        NEXT_BATCH_PROMPT: nextBatch.prompt,
      });
      const seedSprintState = SprintContextGate._buildSeededHandoffState(ctrl, plan, remainingManifest, nextBatch, mergedManualActions, handoffPrompt, carriedPrior);
      const relayRes = await ctrl.runtimeMessenger({
        type: GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF, gear: nextBatch.gear || "MED", shouldSend: true,
        spawnMode: "same_window_tab", fileSpecs: packRes.data.file_specs, prompt: handoffPrompt, seedSprintState,
      });
      const heldForPicker = Boolean(relayRes && (relayRes.quotaDowngraded || relayRes.statusCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED || relayRes.statusCode === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI));
      if (!relayRes || (!relayRes.ok && !heldForPicker)) {
        const errMsg = `Sprint handoff error: ${relayRes?.error || "failed to open new Gemini tab"}`;
        ctrl._setStatus(STATUS.PAUSED_CONTEXT_GATE, errMsg);
        ctrl.onNotify(errMsg, true);
        return { ok: false, error: errMsg };
      }
      SprintHandoffRecoveryHelper.clearPostBatchLeaseState(ctrl.state);
      ctrl.state.handoffTabId = relayRes.tabId || null;
      const tabLbl = relayRes.tabId || "?", trimSuffix = trimmedFiles.length > 0 ? ` · auto-trimmed ${trimmedFiles.length} bulk file(s)` : "";
      if (!relayRes.sent && heldForPicker) {
        const holdKind = relayRes.quotaDowngraded ? "quota check" : "picker verification";
        ctrl._setStatus(STATUS.HANDOFF_DONE, `⚠️ Staged Batch ${nextBatch.id} in new Tab #${tabLbl} (${holdKind} held auto-send${trimSuffix} — review in new tab).`);
        ctrl.onNotify(ctrl.state.statusDetail, true);
        return { ok: true, sent: false, statusCode: relayRes.statusCode || null, quotaDowngraded: Boolean(relayRes.quotaDowngraded), tabId: relayRes.tabId, trimmedFiles };
      }
      ctrl._setStatus(STATUS.HANDOFF_DONE, `🔀 Spawned Tab #${tabLbl} & continuing Batch ${nextBatch.id}${trimSuffix} (🔒 TOMBSTONE LOCK on this chat).`);
      ctrl.onNotify(ctrl.state.statusDetail, packGuard.overRollbackGuard);
      return { ok: true, sent: Boolean(relayRes.sent), tabId: relayRes.tabId, trimmedFiles, overTurn1RollbackGuard: packGuard.overRollbackGuard };
    } finally {
      ctrl._handoffInFlight = false;
    }
  }
}
