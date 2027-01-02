/**
 * Autonomous full-lifecycle [SPRINT], [READ], & [SPRINT_UPDATE] state machine (gemx v1.8.0).
 *
 * Orchestrates Stage-0 seed discovery and multi-batch sprints across gemini.google.com & hodo:8766:
 * - Claims CLI --sprint launches atomically via POST /claim-sprint-launch (maybeClaimPendingLaunch)
 *   and runs bounded STATUS.DISCOVERING (<= maxDiscoveryTurns, default 2, clamped 0..3) with
 *   auto-[READ] (POST /read-files), auto-[PROBE] (POST /probe), and a 1x automatic pipe-free
 *   bounce when /probe returns soft 422 APPROVAL_REQUIRED on compound shell syntax.
 * - Reconciles expected_files, updated_sha12 digests, and PART=k/N receipts against live disk
 *   via POST /reconcile-sprint before outbound batch/part/missing turns and on resumeSprint
 *   so manual CLI hodo / hodo -Q runs never trigger stale PART=2/2 loops.
 * - Routes pre-send picker statuses explicitly (QUOTA_DOWNGRADED -> PAUSED_QUOTA,
 *   UNVERIFIED_PICKER_UI -> PAUSED + non-quota override toast, EDITOR_BUSY -> 1x brief retry
 *   then PAUSED + notice, generic error -> PAUSED + notice).
 * - Polls GEMX_POLL_TURN_STREAM in two phases with a 90s thinking/upload-aware pre-mount guard
 *   and a Phase-2 collapsed-thinking hold so reasoning never premature-settles at 2500ms.
 */

import { BusyStreamWaiter } from "./BusyStreamWaiter.js";
import { FailedTurnRecoveryTracker } from "./FailedTurnRecoveryTracker.js";
import { GemxConfig } from "./GemxConfig.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";
import { PromptAttachmentInjector } from "./PromptAttachmentInjector.js";
import { QuarantineRepairController } from "./QuarantineRepairController.js";
import { RetryFileSpecRelay } from "./RetryFileSpecRelay.js";
import { SprintArchetypeHelper } from "./SprintArchetypeHelper.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintContextGate } from "./SprintContextGate.js";
import { SprintDiscoveryCoalescer } from "./SprintDiscoveryCoalescer.js";
import { SprintIdLock } from "./SprintIdLock.js";
import { SprintPlanLedgerSync } from "./SprintPlanLedgerSync.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";
import { SprintTitlePin } from "./SprintTitlePin.js";
import { WorkerTimer } from "../core/chromex/WorkerTimer.js";
import { SprintExecutionGatekeeper } from "./SprintExecutionGatekeeper.js";
import { SprintHandoffRecoveryHelper } from "./SprintHandoffRecoveryHelper.js";
import { SprintQuotaPacer } from "./SprintQuotaPacer.js";
import { PreMountRollbackRecoveryHelper } from "./PreMountRollbackRecoveryHelper.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";
import { SprintRepairPromotionGuard } from "./SprintRepairPromotionGuard.js";
import { SprintSettlementRechecker } from "./SprintSettlementRechecker.js";
import { SprintTurnWatermarkGuard } from "./SprintTurnWatermarkGuard.js";
import { StagedDraftRevoker } from "./StagedDraftRevoker.js";
import { TabPickerSeeder } from "./TabPickerSeeder.js";
import { TurnTelemetryTracker } from "./TurnTelemetryTracker.js";
import { WarmupHandshakeHelper } from "./WarmupHandshakeHelper.js";

const FIVE_TICKS = "\x60".repeat(5);
const OUTER_CAPTURE_FENCE_RE =
  /^`{5,}(?:text|markdown|txt)?[ \t]*\r?\n([\s\S]*?)\r?\n`{5,}[ \t]*$/i;
const PROBE_SECTION_EXTRACT_RE = /\[PROBE\]([\s\S]*?)\[\/PROBE\]/gi;
const HARD_STOP_TEXT_RE =
  /^\s*(?:#+\s*)?(?:\*\*)?HARD(?:\s|_|-)+STOP\s*(?:\u2014|\u2013|-|:)/i;
const MV3_VENDOR_TARGETS = new Set(["chatx", "compactorx", "audio"]);
const NON_BUNDLE_PROJECTS = new Set(["config"]);
const DEFAULT_EDITOR_BUSY_RETRY_MS = 1200;

const DEFAULT_DISCOVERY_FOLLOWUP_TEMPLATE = [
  "[{{GEAR}}]",
  "### SPRINT TURN-0 DISCOVERY RESULTS (ROUND `{{DISCOVERY_ROUND}}` OF `{{MAX_DISCOVERY_TURNS}}` · `{{REMAINING_DISCOVERY_TURNS}}` REMAINING)",
  "",
  "{{DISCOVERY_RESULTS}}",
  "",
  "---",
  "### NEXT STEP — CONVERGE ON DECLARATIVE `[SPRINT]` MANIFEST:",
  "{{FINAL_DISCOVERY_DIRECTIVE}}",
  "- Keep `[PROBE]` commands strictly single-command and pipe-free (no `|`, `&&`, `;`, subshells, or redirects); use `[READ]` (`<= 12` workspace-relative paths) whenever inspecting workspace text files.",
  "- When emitting `[SPRINT]`, declare lean `context_files` and `manual_actions`, with zero `[FILE:...]` blocks on the planning turn.",
].join("\n");

const DEFAULT_SPRINT_PLAN_FALLBACK_TEMPLATE = [
  "[HIGH]",
  "",
  "### SESSION ROLE & TURN-0 TASK: METACLAW `[SPRINT]` ARCHITECTURE & SAFE-BRANCH PLANNER",
  "Design a complete, byte-budgeted multi-batch `[SPRINT]` implementation plan across our attached MetaClaw workspace context.",
  "- Use `[READ]` (`<= 12` workspace-relative paths) or pipe-free single-command `[PROBE]` blocks if discovery is required (`<= 2` turns), then emit **ONE column-0 5-backtick `text` `[SPRINT] ... [/SPRINT]` JSON manifest** with zero `[FILE:...]` code on the planning turn.",
  "",
  "### SPRINT OBJECTIVE & SCOPE:",
  "{{TASK_DESCRIPTION}}",
].join("\n");

/** Orchestrates autonomous Stage-0 discovery, safe-branch batch execution, and disk reconciliation. */
export class SprintController {
  static STATUS = Object.freeze({
    IDLE: "IDLE", WARMING_TAB: "WARMING_TAB",
    DISCOVERING: "DISCOVERING",
    RUNNING: "RUNNING",
    STREAMING: "STREAMING",
    APPLYING: "APPLYING",
    TESTING: "TESTING",
    PAUSED: "PAUSED",
    PAUSED_QUOTA: "PAUSED_QUOTA",
    PAUSED_PROBE_GATE: "PAUSED_PROBE_GATE",
    PAUSED_CONFLICT: "PAUSED_CONFLICT",
    PAUSED_HIGH_RISK: "PAUSED_HIGH_RISK",
    PAUSED_QUARANTINE: "PAUSED_QUARANTINE",
    PAUSED_MISSING_FILES: "PAUSED_MISSING_FILES",
    PAUSED_STREAM_ERROR: "PAUSED_STREAM_ERROR",
    PAUSED_CONTEXT_GATE: "PAUSED_CONTEXT_GATE",
    HANDOFF_PACKING: "HANDOFF_PACKING",
    HANDOFF_DONE: "HANDOFF_DONE",
    HALTED_MAX_DEBUG: "HALTED_MAX_DEBUG",
    HALTED_HARD_STOP: "HALTED_HARD_STOP",
    COMPLETED: "COMPLETED",
    STOPPED: "STOPPED",
  });

  static BUSY_STATUSES = new Set([
    SprintController.STATUS.WARMING_TAB, SprintController.STATUS.DISCOVERING,
    SprintController.STATUS.RUNNING,
    SprintController.STATUS.STREAMING,
    SprintController.STATUS.APPLYING,
    SprintController.STATUS.TESTING,
    SprintController.STATUS.HANDOFF_PACKING,
  ]);

  /** Initializes sprint state machine, timeouts, and HUD callbacks. */
  constructor(opts = {}) {
    Object.assign(this, {
      doc: opts.doc || globalThis.document || null, hud: opts.hud || null,
      bridge: opts.bridge || null, injector: opts.injector || null,
      probeController: opts.probeController || null, readController: opts.readController || null,
      recoveryTracker: opts.recoveryTracker || null,
      runtimeMessenger: opts.runtimeMessenger || opts.injector?.runtimeMessenger || null,
      sessionStore: opts.sessionStore !== undefined ? opts.sessionStore : globalThis.sessionStorage,
      chromeStorage: opts.chromeStorage !== undefined ? opts.chromeStorage : globalThis.chrome?.storage?.local || null,
    });
    this.pathScopeGetter = typeof opts.getPathScope === "function" ? opts.getPathScope : () => String(opts.pathScope || globalThis.location?.pathname || "/app");
    this.getTurns = typeof opts.getTurns === "function" ? opts.getTurns : () => [];
    this.getLedger = typeof opts.getLedger === "function" ? opts.getLedger : () => null;
    this.getWorkspaceFiles = typeof opts.getWorkspaceFiles === "function" ? opts.getWorkspaceFiles : () => (this.injector ? this.injector.workspaceFiles || [] : []);
    this.onRefreshDom = typeof opts.onRefreshDom === "function" ? opts.onRefreshDom : () => {};
    this.onPollBridgeStatus = typeof opts.onPollBridgeStatus === "function" ? opts.onPollBridgeStatus : async () => {};
    this.onStateChange = typeof opts.onStateChange === "function" ? opts.onStateChange : () => {};
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : () => {};
    this.onDismissTestFailureToast = typeof opts.onDismissTestFailureToast === "function" ? opts.onDismissTestFailureToast : null;
    this.onVerifiedEffort = typeof opts.onVerifiedEffort === "function" ? opts.onVerifiedEffort : () => {};
    this.onQuotaThrottled = typeof opts.onQuotaThrottled === "function" ? opts.onQuotaThrottled : null;
    this.onBlockStateUpdate = typeof opts.onBlockStateUpdate === "function" ? opts.onBlockStateUpdate : null;
    this.onOpenSprintDrawer = typeof opts.onOpenSprintDrawer === "function" ? opts.onOpenSprintDrawer : null;
    this.appliedBlockIds = opts.appliedBlockIds instanceof Set ? opts.appliedBlockIds : new Set();

    this.tabId = Number(opts.tabId) || null;
    const lockSeq = (SprintController._nextLockNonce = (SprintController._nextLockNonce || 0) + 1);
    this._instanceLockNonce = 900000000 + Math.floor(Math.random() * 800000000) + lockSeq;
    this.sessionId = opts.sessionId ? String(opts.sessionId).trim() : this.tabId ? "gemx:" + String(this.tabId) : null;
    this.enableStreamSemaphore = opts.enableStreamSemaphore !== undefined ? Boolean(opts.enableStreamSemaphore) : Boolean(GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE);
    this.enableBackgroundHeartbeat = opts.enableBackgroundHeartbeat !== undefined ? Boolean(opts.enableBackgroundHeartbeat) : Boolean(globalThis.chrome?.runtime?.id);
    Object.assign(this, { _heartbeatRegistered: false, lastHeartbeatTickTs: 0, _consecutiveDropsByScope: new Map() });
    this.fiveHourPausePct = Number(opts.fiveHourPausePct) > 0 && Number(opts.fiveHourPausePct) <= 100 ? Number(opts.fiveHourPausePct) : null;
    this.weeklyPausePct = Number(opts.weeklyPausePct) > 0 && Number(opts.weeklyPausePct) <= 100 ? Number(opts.weeklyPausePct) : null;

    this.locksApi = opts.locksApi !== undefined ? opts.locksApi : globalThis.navigator?.locks;
    this.contextGateTokens = Number(opts.contextGateTokens) || GemxConfig.SPRINT.CONTEXT_GATE_TOKENS;
    this.maxRepairAttempts = Number(opts.maxRepairAttempts) || GemxConfig.SPRINT.MAX_REPAIR_ATTEMPTS;
    this.maxTestRepairAttempts = opts.maxTestRepairAttempts !== undefined ? Math.max(0, Number(opts.maxTestRepairAttempts) || 0) : GemxConfig.SPRINT.MAX_TEST_REPAIR_ATTEMPTS;
    this.maxProbeSubturns = Number(opts.maxProbeSubturns) || GemxConfig.SPRINT.MAX_PROBE_SUBTURNS;
    this.maxStreamRetries = opts.maxStreamRetries !== undefined ? Number(opts.maxStreamRetries) : GemxConfig.SPRINT.MAX_STREAM_RETRIES;
    this.maxMissingFilePrompts = opts.maxMissingFilePrompts !== undefined ? Number(opts.maxMissingFilePrompts) : GemxConfig.SPRINT.MAX_MISSING_FILE_PROMPTS;
    this.pollIntervalMs = Number(opts.pollIntervalMs) || GemxConfig.SPRINT.POLL_INTERVAL_MS;
    this.mountTimeoutMs = Number(opts.mountTimeoutMs) || GemxConfig.SPRINT.MOUNT_TIMEOUT_MS;
    this.streamTimeoutMs = Number(opts.streamTimeoutMs) || GemxConfig.SPRINT.STREAM_TIMEOUT_MS;
    this.frozenStreamStallMs = opts.frozenStreamStallMs !== undefined ? Math.max(1, Number(opts.frozenStreamStallMs) || 1) : GemxConfig.SPRINT.FROZEN_STREAM_STALL_MS || 180000;
    this.quiescenceMs = Number(opts.quiescenceMs) || GemxConfig.SPRINT.QUIESCENCE_MS;
    this.noActionBarSettleMs = Number(opts.noActionBarSettleMs) || GemxConfig.SPRINT.NO_ACTION_BAR_SETTLE_MS;
    this.editorBusyRetryDelayMs = opts.editorBusyRetryDelayMs !== undefined ? Math.max(0, Number(opts.editorBusyRetryDelayMs) || 0) : DEFAULT_EDITOR_BUSY_RETRY_MS;
    this.editorBusyTimeoutMs = opts.editorBusyTimeoutMs !== undefined ? Math.max(0, Number(opts.editorBusyTimeoutMs) || 0) : BusyStreamWaiter.DEFAULT_MAX_WAIT_MS;
    this._customSleepFn = typeof opts.sleepFn === "function" ? opts.sleepFn : null;
    this._customNowFn = typeof opts.nowFn === "function" ? opts.nowFn : null;
    this._virtualClockMs = 1000;
    this.yoloAutoStart = Boolean(opts.yoloAutoStart);
    this.telemetryTracker = opts.telemetryTracker || TurnTelemetryTracker.forContext({
      doc: this.doc, win: opts.win || globalThis.window || null,
      clockFn: this._customNowFn ? () => this._now() : null, getPathScope: this.pathScopeGetter,
    });
    Object.assign(this, {
      _promptsLoaded: false, _loopRunning: false, _resumePending: false, _pauseRequested: false,
      _syncingScope: false, _loopRunId: 0, _runEpoch: 0, _activeLoopPromise: null,
      _awaitingInitialStageCommit: false, _initialStageFailed: null, _lastProbeSentBaseline: null,
      _claimInFlight: false, _autoStartedBlockIds: new Set(), _claimedLaunchIds: new Set(),
    });
    this._lastScopePath = this.pathScopeGetter();
    this.state = SprintController.createDefaultState();
    this._loadFromSessionStorage();
    if (Number(this.state.consecutiveStreamDrops) > 0) this._consecutiveDropsByScope.set(this._lastScopePath, Number(this.state.consecutiveStreamDrops));
    for (const bid of this.state.appliedBlockIds || []) if (bid) this.appliedBlockIds.add(bid);
  }

  async _resolveCoordinatorClass() {
    if (SprintController._CoordinatorClass) return SprintController._CoordinatorClass;
    const mod = await import("./SprintRuntimeCoordinator.js");
    SprintController._CoordinatorClass = mod.SprintRuntimeCoordinator;
    return SprintController._CoordinatorClass;
  }

  static _STATUS_2CR_INIT = (SprintController.STATUS = Object.freeze({
    ...SprintController.STATUS,
    PAUSED_QUOTA_WINDOW: "PAUSED_QUOTA_WINDOW",
    PAUSED_INCOMPLETE_FILES: "PAUSED_INCOMPLETE_FILES",
    AWAITING_MANUAL_ACTIONS: "AWAITING_MANUAL_ACTIONS",
  }));
  static _STREAM_GUARD_INIT = (() => {
    const proto = SprintController.prototype;
    const normWedged = (p) => (p?.wedgedStopDetected && p.stopVisible ? { ...p, stopVisible: false, wedgedStopRawVisible: true } : p);
    const origPoll = proto._pollTurnStream, origRetry = proto._buildStreamRetryNextStep;
    const origMark = proto._markSettledTurnSpecsCommitted, origEval = proto._evaluateSettledTurn;
    if (typeof origPoll === "function" && !origPoll._sgWrapped) {
      proto._pollTurnStream = async function _pollGuarded(base) { return normWedged(await origPoll.call(this, base)); };
      proto._pollTurnStream._sgWrapped = true;
    }
    if (typeof origRetry === "function" && !origRetry._sgWrapped) {
      proto._buildStreamRetryNextStep = function _retryGuarded(reasonLabel, poll, lastTurn) {
        const sc = String(this.pathScopeGetter?.() || "/app");
        const next = Math.max(Number(this.state?.consecutiveStreamDrops) || 0, Number(this._consecutiveDropsByScope?.get?.(sc)) || 0) + 1;
        if (this.state) this.state.consecutiveStreamDrops = next;
        this._consecutiveDropsByScope?.set?.(sc, next);
        return origRetry.call(this, reasonLabel, normWedged(poll), lastTurn);
      };
      proto._buildStreamRetryNextStep._sgWrapped = true;
    }
    if (typeof origMark === "function" && !origMark._sgWrapped) {
      proto._markSettledTurnSpecsCommitted = function _markGuarded(turnNum) {
        const sc = String(this.pathScopeGetter?.() || "/app");
        if (this.state) this.state.consecutiveStreamDrops = 0;
        this._consecutiveDropsByScope?.delete?.(sc);
        return origMark.call(this, turnNum);
      };
      proto._markSettledTurnSpecsCommitted._sgWrapped = true;
    }
    if (typeof origEval === "function" && !origEval._sgWrapped) {
      proto._evaluateSettledTurn = async function _evalGuarded(poll, outboundCtx) {
        this.onRefreshDom?.();
        const turns = this.getTurns?.() || [], lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
        const srcOut = outboundCtx || this.state?.lastOutbound || this.state?.pendingOutbound || {};
        const cand = lastTurn || poll?.cleanText || poll?.rollbackAlertText || "";
        const clamp = SprintQuotaPacer.detectSilentEffortClamp(cand, {
          requestedGear: srcOut.gear || this.getCurrentBatch?.()?.gear || "HIGH",
          pickerStatus: srcOut.pickerStatus || "VERIFIED",
        });
        if (clamp.detected) {
          await SprintQuotaPacer.handleSilentEffortClamp(this, srcOut, { turn: cand, clamp });
          this._syncHeartbeatRegistration?.();
          return null;
        }
        return await origEval.call(this, normWedged(poll), outboundCtx);
      };
      proto._evaluateSettledTurn._sgWrapped = true;
    }
    return true;
  })();

  /** Returns clean IDLE default sprint state with activeModel and ledger. */
  static createDefaultState() {
    return {
      schemaVersion: 1, status: SprintController.STATUS.IDLE, statusDetail: "", lastError: null,
      plan: null, seedManifest: null, authoritativeSprintId: null, seedFileSpecs: [], autonomyMode: "yolo", baselineModel: null, activeModel: null, neonQuotaExhausted: false,
      discoveryTurnCount: 0, maxDiscoveryTurns: GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS,
      discoveryBounceUsed: false, finalDiscoveryPromptSent: false, manualActions: [], completedActionsRelPath: null,
      completedBatchIds: [], skippedBatchIds: [], verifiedBatchFiles: [], lastVerifiedBatchFileCount: 0, lastProgressBatchId: null,
      activeBatchAppliedBlockIds: [], activeBatchAppliedBlocks: [], appliedBlockIds: [], skippedHistoricalBlockIds: [],
      manifestTurnNumber: 0, batchStartTurnNumber: 0, startHereWatermarkTurn: 0, sprintStartedAtEpoch: 0, batchStartedAtEpoch: 0,
      syntaxRepairAttempts: 0, testRepairAttempts: 0, inQuarantineRepair: false, in422QuarantineRepair: false,
      quarantineLastMetrics: null, inTestRepair: false, inFinalAllGate: false, probeSubturnCount: 0,
      streamRetryCount: 0, consecutiveStreamDrops: 0, hardStopRetryCount: 0, hardStopRetryTurns: {},
      burstRetryCount: 0, burstCountdownRemainingSec: 0, lastErrorDisambiguation: null, lastRollbackTelemetry: null,
      missingFilesPromptCount: 0, singleTurnContextLease: false, pendingBlockId: null, pendingOutbound: null, lastOutbound: null,
      stagedTurnFileSpecs: {}, stagedBySprintInComposer: null, lastProcessedTurnNumber: 0, lastProcessedTurnSig: "",
      lastIngestSeq: 0, lastTestedIngestSeq: 0, lastTestedFileDigests: {}, appliedFileDigests: {}, repairDiskWriteCount: 0, lastTestRunId: 0, lastFailedTestRunId: 0,
      quotaWindowResumeAt: null, quotaWindowSnapshot: null, handoffTabId: null, updatedAt: 0,
    };
  }

  static _stripOuterCaptureFence(rawText = "") {
    const trimmed = String(rawText || "").trim();
    const match = trimmed.match(OUTER_CAPTURE_FENCE_RE);
    return match ? match[1].trim() : trimmed;
  }

  static _stripLeadingGearHeader(rawText = "") {
    return GemxConfig.stripLeadingGearTag(String(rawText || "")).trim();
  }

  static _extractProbeTaggedBlocks(blocks = []) {
    const chunks = [];
    for (const b of blocks || []) {
      const clean = SprintController._stripOuterCaptureFence((b && b.rawText) || "");
      if (!clean) continue;
      const re = new RegExp(PROBE_SECTION_EXTRACT_RE.source, "gi");
      let matchedAny = false;
      let m;
      while ((m = re.exec(clean)) !== null) {
        const inner = String(m[1] || "").trim();
        if (inner) {
          chunks.push(`[PROBE]\n${inner}\n[/PROBE]`);
          matchedAny = true;
        }
      }
      if (!matchedAny && b.isProbeBlock && !b.hasReadBlock) {
        chunks.push(clean);
      }
    }
    return chunks.join("\n\n");
  }

  /** Returns true when status represents an actively executing sprint step. */
  static isBusyStatus(status) {
    return SprintController.BUSY_STATUSES.has(String(status || ""));
  }

  /** Returns true when status represents any paused or host-verification sprint gate. */
  static isPausedStatus(status) {
    const s = String(status || "");
    return (
      s === SprintController.STATUS.PAUSED ||
      s === SprintController.STATUS.AWAITING_MANUAL_ACTIONS ||
      s.startsWith("PAUSED_")
    );
  }

  /** Returns true when status represents a hard-halted sprint state (HALTED_*). */
  static isHaltedStatus(status) {
    const s = String(status || "");
    return s.startsWith("HALTED_");
  }

  /** Returns true when status is either busy/running or paused. */
  static isActiveOrPausedStatus(status) {
    return (
      SprintController.isBusyStatus(status) ||
      SprintController.isPausedStatus(status)
    );
  }

  /** Resolves the scoped Stage-4 project target list and pill label for a runtime plan. */
  static resolveStage4Scope(plan = null) {
    return SprintExecutionGatekeeper.resolveStage4TargetProjects(plan || null);
  }

  /** Build deterministic whole-prompt and header hash token for staged prompts. */
  static buildStagedPromptToken(promptText = "", gear = "HIGH", outboundKind = "step", baseline = null) {
    const hashes = SprintRepairPromotionGuard.computePromptHeaderHashes(promptText);
    if (!hashes) return null;
    const norm = String(promptText || "").replace(/[\u200b\u00a0]/g, " ").replace(/\r\n?/g, "\n").trim();
    const stripped = GemxConfig.stripLeadingGearTag(norm).trim() || norm;
    return {
      hash: hashes.wholeHash, strippedHash: hashes.strippedHash, headerHash: hashes.headerHash,
      prefix: norm.slice(0, 120), cleanPrefix: stripped.slice(0, 120),
      gear: SprintPlanReducer.normalizeGear(gear, "HIGH") || "HIGH",
      outboundKind: String(outboundKind || "step"), baseline: baseline || null,
    };
  }

  static _doesPromptMatchToken(promptText = "", token = null) {
    if (!token || typeof token !== "object") return false;
    const hashes = SprintRepairPromotionGuard.computePromptHeaderHashes(promptText);
    if (!hashes) return false;
    if (hashes.wholeHash === token.hash || hashes.strippedHash === token.strippedHash) return true;
    if (token.headerHash && hashes.headerHash === token.headerHash) return true;
    const stripped = GemxConfig.stripLeadingGearTag(String(promptText || "").replace(/[\u200b\u00a0]/g, " ").replace(/\r\n?/g, "\n").trim()).trim();
    return Boolean(token.cleanPrefix && token.cleanPrefix.length >= 24 && stripped.startsWith(token.cleanPrefix));
  }

  _cancelActiveLoop() {
    this._loopRunId = (Number(this._loopRunId) || 0) + 1;
    this._runEpoch = this._loopRunId;
    this._pauseRequested = true;
    this._interceptedNextStep = null;
    this._loopRunning = false;
    this._activeLoopPromise = null;
    return this._loopRunId;
  }

  _isLoopRunActive(runId) {
    return Boolean(this._loopRunning && runId === this._loopRunId && !this._pauseRequested);
  }

  _snapshotSyncDomBaseline() {
    const turns = this.getTurns() || [];
    const modelTurns = turns.filter(
      (t) => Boolean(t && ((t.visibleOutputChars || 0) > 0 || t.hasBottomActionBar || t.isStreaming))
    );
    return {
      userCount: turns.length,
      modelCount: modelTurns.length,
      lastTurnFp: { count: modelTurns.length, tail: "" },
      ts: this._now(),
    };
  }

  _createRunScopedProxy(runId) {
    const rawCtrl = this._rawCtrl || this;
    this._rawCtrl = rawCtrl;
    const guardAsync = (fn, ctx) => async (...args) => {
      if (!rawCtrl._isLoopRunActive(runId)) throw { __sprintLoopCancelled: true, runId };
      const out = await fn.apply(ctx, args);
      if (!rawCtrl._isLoopRunActive(runId)) throw { __sprintLoopCancelled: true, runId };
      return out;
    };
    const guardedRoutes = new Set(["runTests", "ingestCapture", "reconcileSprint", "readFiles", "runProbe"]);
    const rawBridge = rawCtrl.bridge;
    const wrappedBridge = rawBridge
      ? new Proxy(rawBridge, {
          get(bTarget, bProp) {
            const bv = Reflect.get(bTarget, bProp, bTarget);
            if (typeof bv !== "function") return bv;
            return guardedRoutes.has(String(bProp)) ? guardAsync(bv, bTarget) : bv.bind(bTarget);
          },
        })
      : rawBridge;
    const stepMethods = new Set([
      "_executeLoopSteps",
      "_syncServerLedger",
      "_reconcileCurrentBatchWithDisk",
      "_maybeEvaluateCombinedBatchReadAndProbe",
      "_evaluateSettledTurn",
      "_evaluateMidBatchReadOrProbe",
      "_evaluateDiscoveryTurn",
      "_executeDiscoveryReadsStep",
      "_executeDiscoveryProbesStep",
      "_continueAfterVerifiedIngest",
      "_runCurrentBatchTestsStep",
      "_handleFailedTestGate",
      "_advanceAfterBatchPassed",
      "_runStage4FinalAllGate",
      "_runFinalWorkspaceGateStep",
    ]);
    return new Proxy(rawCtrl, {
      get(target, prop) {
        if (prop === "_rawCtrl") return rawCtrl;
        if (prop === "bridge") return wrappedBridge;
        const val = Reflect.get(target, prop, target);
        if (typeof val === "function" && !stepMethods.has(String(prop))) {
          return val.bind(target);
        }
        return val;
      },
      set(target, prop, value) {
        return Reflect.set(target, prop, value, target);
      },
    });
  }

  /** Records a GemX-staged prompt in state.stagedBySprintInComposer for native-Submit promotion. */
  recordStagedComposerPrompt(promptText = "", opts = {}) {
    const kind = opts.outboundKind || "staged";
    const gear = opts.gear || GemxConfig.parsePromptGearTag(promptText) || "HIGH";
    const token = SprintController.buildStagedPromptToken(promptText, gear, kind, opts.baseline || this._snapshotSyncDomBaseline());
    this.state.stagedBySprintInComposer = token;
    if (/(?:retry|missing_files|incomplete|repair|triage)/i.test(String(kind))) {
      const turns = this.getTurns?.() || [];
      const tNum = Number(opts.turnNumber) || Number(turns[turns.length - 1]?.turnNumber) || 0;
      StagedDraftRevoker.recordAutoStagedDraft(this, { turnNumber: tNum, reason: kind, promptText, fileSpecs: opts.fileSpecs });
    }
    this._persistState();
    return token;
  }

  /** Returns true when promptText matches a GemX-staged sprint seed, batch, probe/read, or repair prompt. */
  isStagedSprintPrompt(promptText = "") {
    if (!this.hasPlanOrSeed()) return false;
    if (SprintController._doesPromptMatchToken(promptText, this.state.stagedBySprintInComposer)) {
      return true;
    }
    if (this.state.pendingOutbound?.prompt) {
      const pTok = SprintController.buildStagedPromptToken(
        this.state.pendingOutbound.prompt,
        this.state.pendingOutbound.gear,
        this.state.pendingOutbound.outboundKind,
        this.state.pendingOutbound.baseline
      );
      if (SprintController._doesPromptMatchToken(promptText, pTok)) return true;
    }
    const clean = GemxConfig.stripLeadingGearTag(String(promptText || "")).trim();
    if ((this.isPaused() || SprintController.isHaltedStatus(this.state.status)) && clean) {
      if (/^###\s+`?\[(?:PROBE|READ)\]`?\s+(?:Execution|Workspace File)\s+Results\b/m.test(clean)) return true;
      if (/^###\s+Terminal Verification Output:/m.test(clean)) return true;
    }
    return false;
  }

  _parsePromptGear(promptText = "") {
    return GemxConfig.parsePromptGearTag(promptText);
  }

  /** Promotes a natively submitted GemX-staged prompt into DISCOVERING or STREAMING instead of pausing. */
  promoteStagedComposerSend(promptText = "") {
    const res = SprintPlanLedgerSync.prepareNativeSubmitPromotion(this, promptText);
    if (!res.promoted) return false;
    if (res.step) void this._launchDriver(res.step);
    return true;
  }

  /** Returns true if this SprintController is currently in a busy status. */
  isRunning() {
    return SprintController.isBusyStatus(this.state.status);
  }

  /** Returns true if this SprintController is currently in a paused status. */
  isPaused() {
    return SprintController.isPausedStatus(this.state.status);
  }

  /** Returns true if this SprintController is either running or paused. */
  isActiveOrPaused() {
    return SprintController.isActiveOrPausedStatus(this.state.status);
  }

  /** Returns true when running or holding an unlocked Stage-0 discovery seed. */
  isDiscovering() {
    return Boolean(
      this.state.status === SprintController.STATUS.DISCOVERING ||
        (this.hasSeed() && !this.hasPlan())
    );
  }

  /** Returns true when a validated multi-batch runtime plan is loaded. */
  hasPlan() {
    return Boolean(
      this.state.plan &&
        Array.isArray(this.state.plan.batches) &&
        this.state.plan.batches.length > 0
    );
  }

  /** Returns true when a Stage-0 seed manifest is loaded. */
  hasSeed() {
    return Boolean(
      this.state.seedManifest &&
        typeof this.state.seedManifest === "object" &&
        this.state.seedManifest.sprint_id
    );
  }

  /** Return true when a runtime plan, empty update plan, or seed is loaded. */
  hasPlanOrSeed() {
    return this.hasPlan() || this.hasSeed() || Boolean(this.state?.plan?.sprint_id);
  }

  /** Return the active batch object, or null in Stage-4 gate or completion. */
  getCurrentBatch() {
    if (!this.hasPlan() || this.state.inFinalAllGate || this.state.status === SprintController.STATUS.COMPLETED) return null;
    if (SprintExecutionGatekeeper._areAllPlanBatchesDone(this)) return null;
    return this.state.plan.batches[Number(this.state.plan.currentBatchIndex) || 0] || null;
  }

  /** Returns remaining uncompleted batch objects starting at currentBatchIndex. */
  getRemainingBatches() {
    if (!this.hasPlan()) return [];
    if (
      this.state.inFinalAllGate ||
      this.state.status === SprintController.STATUS.COMPLETED
    ) {
      return [];
    }
    const idx = Number(this.state.plan.currentBatchIndex) || 0;
    return this.state.plan.batches.slice(idx);
  }

  /** Returns deduplicated post-sprint manual action items across state and plan. */
  getManualActions() {
    return SprintExecutionGatekeeper._dedupeManualActions(
      Array.isArray(this.state.manualActions) ? this.state.manualActions : [],
      this.state.plan && Array.isArray(this.state.plan.manual_actions)
        ? this.state.plan.manual_actions
        : []
    );
  }

  /** Computes the recommended visible [FILE:...] byte ceiling hint for gear and context band. */
  static computeByteCeilingHint(gear = "MED", ledger = null) {
    return SprintContextGate.computeByteCeilingHint(gear, ledger);
  }

  /** Validates and extracts a Turn-0 [SPRINT] manifest from a capture block descriptor. */
  static parseBlockSprintManifest(block) {
    const cleanRaw = SprintController._stripOuterCaptureFence((block && block.rawText) || "");
    const inspected = GemxConfig.inspectCapturePayload(cleanRaw);
    const rawPayloads = block && Array.isArray(block.sprintPayloads) && block.sprintPayloads.length > 0 ? block.sprintPayloads : inspected.sprintPayloads;
    if (!rawPayloads || rawPayloads.length === 0) {
      return { ok: false, manifest: null, error: "No [SPRINT] JSON payload found in block." };
    }
    const channels = block && Array.isArray(block.channels) && block.channels.length > 0 ? block.channels : inspected.channels;
    if (channels.some((ch) => ch !== "SPRINT")) {
      return { ok: false, manifest: null, error: "Turn-0 [SPRINT] block cannot be mixed with [FILE] or other channels." };
    }
    return SprintPlanReducer.validateManifest(rawPayloads[rawPayloads.length - 1]);
  }

  static _collectExistingDiskRels(workspaceFiles = []) {
    return SprintContextGate._collectExistingDiskRels(workspaceFiles);
  }

  /** Returns true when an explicit context_files path is safe and eligible for /pack. */
  static _isPackableContextRel(rawPath, existingRels) {
    return SprintContextGate._isPackableContextRel(rawPath, existingRels);
  }

  /** Resolves lean governance, interface, inventory, and context_files paths for a Stage-0 seed. */
  static buildSeedPackFiles(opts = {}) {
    return SprintContextGate.buildSeedPackFiles(opts);
  }

  /** Builds workspace file/bundle inputs for fresh-chat sprint continuation handoffs. */
  static buildHandoffPackFiles(opts = {}) {
    return SprintContextGate.buildHandoffPackFiles(opts);
  }

  /** Formats a Stage-0 seed specification into the Turn-0 planner TASK_DESCRIPTION block. */
  static buildSeedTaskDescription(seed) {
    if (!seed || typeof seed !== "object") return "";
    const stripTicks = (val) => String(val ?? "").replace(/`/g, "").trim();
    const maxDisc = seed.max_discovery_turns ?? GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS;
    const projFmt = (seed.target_projects || []).map(stripTicks).filter(Boolean).join(", ");
    const authId = SprintIdLock.extractAuthoritativeId(seed);
    const lines = [
      ...(authId ? [SprintIdLock.formatHeaderLine(authId)] : []),
      `- **Sprint ID:** ${stripTicks(authId || seed.sprint_id)}`,
      `- **Sprint Title:** ${stripTicks(seed.title)}`,
      `- **Target Projects:** ${projFmt}`,
      `- **Max Discovery Turns ([READ] / pipe-free [PROBE]):** ${maxDisc}`,
      "- **Turn-1 Recon Guard:** Fast target localization only (at most 4-6 terse target-lookup bullets before the fence; zero pre-code architectural design sketch before reading source; emit one [READ] #Symbol slice and/or pipe-free [PROBE] fence; defer 15-25 bullet Carbon HIGH design + Hybrid-Gear [SPRINT] manifest to Turn 2 Blueprint).",
    ];
    if (Array.isArray(seed.context_files) && seed.context_files.length > 0) {
      lines.push(`- **Seed context_files:** ${seed.context_files.map(stripTicks).filter(Boolean).join(", ")}`);
    }
    if (Array.isArray(seed.manual_actions) && seed.manual_actions.length > 0) {
      lines.push(`- **Seed manual_actions:** ${seed.manual_actions.map((a) => stripTicks(typeof a === "string" ? a : a?.title)).filter(Boolean).join("; ")}`);
    }
    const rawBody = stripTicks(seed.objective || seed.prompt || "");
    if (rawBody) lines.push("", rawBody);
    return lines.join("\n").trim();
  }

  _now() {
    if (this._customNowFn) return this._customNowFn();
    if (this._customSleepFn) return this._virtualClockMs;
    return Date.now();
  }

  _wallEpochMs() {
    if (this._customNowFn) return this._customNowFn();
    return Date.now();
  }

  async _sleep(ms) {
    const safeMs = Math.max(0, Number(ms) || 0);
    if (this._customSleepFn) {
      this._virtualClockMs += safeMs;
      await this._customSleepFn(safeMs);
      return;
    }
    if (safeMs === 0) return;
    if (typeof this.runtimeMessenger === "function") {
      try {
        const res = await this.runtimeMessenger({
          type: GemxConfig.MSG.SLEEP_MS,
          ms: safeMs,
        });
        if (res && res.ok) return;
      } catch (_) {}
    }
    await WorkerTimer.sleep(safeMs);
  }

  _storageKeyForScope(scopePath) {
    const cleanScope = scopePath || "/app";
    return `${GemxConfig.SPRINT.STORAGE_KEY_STATE}::${cleanScope}`;
  }

  /** Migrates or reloads session-scoped sprint state when Gemini navigates from /app to /app/<id>. */
  syncSessionScopeIfChanged() {
    const currentScope = this.pathScopeGetter();
    if (!currentScope || currentScope === this._lastScopePath) return;
    const prevScope = this._lastScopePath;
    this._lastScopePath = currentScope;

    if (PromptAttachmentInjector.NEW_CHAT_ROOT_RE.test(prevScope) && currentScope.startsWith(prevScope + "/")) {
      if (this._consecutiveDropsByScope?.has(prevScope)) {
        this._consecutiveDropsByScope.set(currentScope, this._consecutiveDropsByScope.get(prevScope));
        this._consecutiveDropsByScope.delete(prevScope);
      }
      try { this.sessionStore?.removeItem?.(this._storageKeyForScope(prevScope)); } catch (_) {}
      this._persistState();
      return;
    }

    this._runEpoch++;
    this._pauseRequested = false;
    this.appliedBlockIds.clear();
    this.state = SprintController.createDefaultState();
    this._loadFromSessionStorage();
    const scopedDrops = Math.max(Number(this.state.consecutiveStreamDrops) || 0, Number(this._consecutiveDropsByScope?.get(currentScope)) || 0);
    this.state.consecutiveStreamDrops = scopedDrops;
    for (const bid of this.state.appliedBlockIds || []) if (bid) this.appliedBlockIds.add(bid);
    this._emitStateChange();
  }

  _loadFromSessionStorage() {
    SprintExecutionGatekeeper._bindReadControllerScope(this);
    if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return;
    try {
      const curScope = String(this.pathScopeGetter() || "/app");
      const scopeKey = this._storageKeyForScope(curScope);
      let raw = this.sessionStore.getItem(scopeKey);
      let adoptedOrphan = false;
      if (!raw) {
        const mRoot = curScope.match(/^((?:\/u\/\d+)?\/app)\/[^/]+/);
        if (mRoot) {
          const orphanKey = this._storageKeyForScope(mRoot[1]);
          const orphanRaw = this.sessionStore.getItem(orphanKey);
          if (orphanRaw) {
            raw = orphanRaw;
            adoptedOrphan = true;
            if (typeof this.sessionStore.removeItem === "function") this.sessionStore.removeItem(orphanKey);
          }
        }
      }
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      const merged = { ...SprintController.createDefaultState(), ...parsed };
      let normalizedReload = adoptedOrphan;
      if (SprintController.isBusyStatus(merged.status)) {
        merged.status = SprintController.STATUS.PAUSED;
        merged.statusDetail = "Paused after page reload — click Resume to continue sprint.";
        normalizedReload = true;
      }
      this.state = merged;
      SprintExecutionGatekeeper._bindReadControllerScope(this);
      if (normalizedReload) this._persistState();
    } catch (_) {}
  }

  _persistState() {
    if (!this._syncingScope) {
      this._syncingScope = true;
      try {
        this.syncSessionScopeIfChanged();
      } finally {
        this._syncingScope = false;
      }
    }
    this.state.updatedAt = this._now();
    if (!this.sessionStore || typeof this.sessionStore.setItem !== "function") return;
    try {
      this.sessionStore.setItem(
        this._storageKeyForScope(this.pathScopeGetter()),
        JSON.stringify(this.state)
      );
    } catch (_) {}
  }

  _emitStateChange() {
    try {
      this.onStateChange(this.state);
    } catch (_) {}
  }

  _setStatus(status, detail = "") {
    this.state.status = status;
    this.state.statusDetail = String(detail || "");
    if (!SprintController.isBusyStatus(status) && (this._heartbeatRegistered || this._keepAwakeActive)) {
      this._syncHeartbeatRegistration(true);
    }
    this._persistState();
    this._emitStateChange();
  }

  /** Loads yoloAutoStart and quota pause threshold overrides from chrome.storage.local. */
  async loadSettings() {
    if (!this.chromeStorage || typeof this.chromeStorage.get !== "function") return this.yoloAutoStart;
    return new Promise((resolve) => {
      try {
        this.chromeStorage.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
          const saved = items && items[GemxConfig.STORAGE_KEY_SETTINGS];
          this._yoloExplicit = true;
          if (saved && typeof saved === "object") {
            const fh = Number(saved.fiveHourPausePct ?? saved.quotaFiveHourPausePct);
            const wk = Number(saved.weeklyPausePct ?? saved.quotaWeeklyPausePct);
            if (Number.isFinite(fh) && fh > 0 && fh <= 100) this.fiveHourPausePct = fh;
            if (Number.isFinite(wk) && wk > 0 && wk <= 100) this.weeklyPausePct = wk;
            if (saved.yoloAutoStart !== undefined) {
              this.yoloAutoStart = Boolean(saved.yoloAutoStart);
              this._emitStateChange();
            }
          }
          resolve(this.yoloAutoStart);
        });
      } catch (_) {
        resolve(this.yoloAutoStart);
      }
    });
  }

  /** Arms or disarms YOLO Turn-0 auto-start and persists the flag to chrome.storage.local. */
  async setYoloAutoStart(enabled) {
    this._yoloExplicit = true;
    this.yoloAutoStart = Boolean(enabled);
    this._emitStateChange();
    if (this.chromeStorage && typeof this.chromeStorage.get === "function") {
      await new Promise((resolve) => {
        try {
          this.chromeStorage.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
            const prev =
              (items &&
                typeof items[GemxConfig.STORAGE_KEY_SETTINGS] === "object" &&
                items[GemxConfig.STORAGE_KEY_SETTINGS]) ||
              {};
            const merged = { ...prev, yoloAutoStart: this.yoloAutoStart };
            if (typeof this.chromeStorage.set === "function") {
              this.chromeStorage.set({ [GemxConfig.STORAGE_KEY_SETTINGS]: merged }, () =>
                resolve()
              );
            } else {
              resolve();
            }
          });
        } catch (_) {
          resolve();
        }
      });
    }
    return this.yoloAutoStart;
  }

  async _ensurePromptsLoaded() {
    if (this._promptsLoaded) return;
    if (this.injector && typeof this.injector.refreshCanonicalPrompts === "function") {
      await this.injector.refreshCanonicalPrompts();
      this._promptsLoaded = true;
    }
  }

  _renderTemplate(key, vars = {}) {
    const customMap =
      this.injector?.promptTemplates && typeof this.injector.promptTemplates === "object"
        ? this.injector.promptTemplates
        : null;
    if (key === "sprint_discovery_followup" && (!customMap || !customMap[key])) {
      return PromptAttachmentInjector.expandTemplateVars(DEFAULT_DISCOVERY_FOLLOWUP_TEMPLATE, vars);
    }
    const rendered =
      this.injector && typeof this.injector.renderPrompt === "function"
        ? this.injector.renderPrompt(key, vars)
        : PromptAttachmentInjector.renderPromptTemplate(key, vars, null);
    if (rendered && rendered.trim()) return rendered;
    if (key === "sprint_discovery_followup") {
      return PromptAttachmentInjector.expandTemplateVars(DEFAULT_DISCOVERY_FOLLOWUP_TEMPLATE, vars);
    }
    if (key === "sprint_design") {
      return SprintArchetypeHelper.buildFallbackDesignPrompt(vars.TASK_DESCRIPTION || "");
    }
    if (key === "sprint_plan") {
      return PromptAttachmentInjector.expandTemplateVars(DEFAULT_SPRINT_PLAN_FALLBACK_TEMPLATE, vars);
    }
    return rendered;
  }

  _buildSeedPlannerPrompt(seed) {
    const gear = SprintPlanReducer.normalizeGear(seed && seed.gear, "HIGH") || "HIGH";
    const taskDesc = SprintController.buildSeedTaskDescription(seed);
    const tplKey = SprintArchetypeHelper.selectSeedTemplateKey(seed);
    const rawPrompt = this._renderTemplate(tplKey, { TASK_DESCRIPTION: taskDesc });
    const bodyWithoutGear = SprintController._stripLeadingGearHeader(rawPrompt);
    return `[${gear}]\n\n${bodyWithoutGear}`;
  }

  async _captureTurnBaseline() {
    if (typeof this.runtimeMessenger === "function") {
      try {
        const res = await this.runtimeMessenger({
          type: GemxConfig.MSG.CAPTURE_TURN_BASELINE,
        });
        if (!res || res.ok !== false) {
          const raw = res && res.baseline && typeof res.baseline === "object" ? res.baseline : res;
          if (raw && raw.ok !== false && typeof raw === "object" && Number.isFinite(Number(raw.modelCount))) {
            return raw;
          }
        }
      } catch (_) {}
    }
    const rt = globalThis.window && globalThis.window.__WMC_GEMINI_RUNTIME__;
    if (rt && typeof rt.captureTurnBaseline === "function") {
      return rt.captureTurnBaseline();
    }
    const turns = this.getTurns() || [];
    return {
      userCount: turns.length,
      modelCount: turns.filter((t) => Boolean(t && t.responseEl)).length,
      lastTurnFp: { count: turns.length, tail: "" },
      ts: this._now(),
    };
  }

  async _pollTurnStream(baseline) {
    if (typeof this.runtimeMessenger === "function") {
      const res = await this.runtimeMessenger({
        type: GemxConfig.MSG.POLL_TURN_STREAM,
        baseline,
      });
      if (res && res.ok === false) {
        throw new Error(res.error || "GEMX_POLL_TURN_STREAM failed.");
      }
      if (res && typeof res === "object") return res;
    }
    const rt = globalThis.window && globalThis.window.__WMC_GEMINI_RUNTIME__;
    if (rt && typeof rt.pollTurnStreamState === "function") {
      return rt.pollTurnStreamState(baseline);
    }
    throw new Error("GEMX_POLL_TURN_STREAM runtime relay unavailable.");
  }

  static _isPollActivelyBusyPreMount(poll) {
    if (!poll || typeof poll !== "object") return false;
    const pState = String(poll.pageState || "").toUpperCase();
    return Boolean(
      poll.stopVisible ||
        poll.thinkingActive ||
        poll.uploadInProgress ||
        pState === GemxConfig.PAGE_STATES.THINKING ||
        pState === GemxConfig.PAGE_STATES.UPLOADING
    );
  }

  static _isPollActivelyThinkingOrStreaming(poll) {
    if (!poll || typeof poll !== "object") return false;
    const pState = String(poll.pageState || "").toUpperCase();
    return Boolean(
      poll.stopVisible ||
        poll.thinkingActive ||
        pState === GemxConfig.PAGE_STATES.THINKING
    );
  }

  async _waitForTurnStreamToSettle(baseline, epoch) {
    const startTs = this._now(), turnIndex = (Number(baseline?.modelCount) || 0) + 1;
    const liveRefreshMs = this.liveDomRefreshThrottleMs !== undefined ? Math.max(0, Number(this.liveDomRefreshThrottleMs) || 0) : 2000;
    const stallTracker = {}, stallBase = this.thinkingStallTimeoutMs ? { stallTimeoutMs: this.thinkingStallTimeoutMs } : {};
    let idlePreMountSinceTs = startTs, mountedTs = null, stableSnap = null, sawFirstChunk = false;
    let lastRefreshChars = -1, lastLiveRefreshTs = -Infinity, lastDeltaVisChars = -1, lastDeltaThChars = -1, lastDeltaTs = startTs;
    while (epoch === this._runEpoch && !this._pauseRequested) {
      let poll;
      try { poll = await this._pollTurnStream(baseline); } catch (err) { return { ok: false, reason: "POLL_ERROR", reasonLabel: err?.message || String(err), poll: null }; }
      const now = this._now();
      if (!poll.hasNewModelTurn) {
        if (!sawFirstChunk && (poll.thinkingActive || Number(poll.thoughtChars) > 0 || Number(poll.visibleChars) > 0)) { sawFirstChunk = true; this.telemetryTracker?.markFirstChunk({ turnIndex, atMs: now }); }
        if (!poll.uploadInProgress) {
          const preStall = SprintHandoffRecoveryHelper.evaluateThinkingStall(poll, stallTracker, { ...stallBase, nowMs: now });
          if (preStall.stalled) { this.onRefreshDom(); return { ok: false, ...preStall, poll }; }
        }
        if (SprintController._isPollActivelyBusyPreMount(poll)) {
          idlePreMountSinceTs = now;
        } else {
          const preErr = PreMountRollbackRecoveryHelper.classifyPollFailure(poll);
          if (preErr) return { ok: false, reason: preErr.kind === "ERROR_QUOTA_TIER" ? "QUOTA_ERROR" : preErr.reason, errorKind: preErr.kind, reasonLabel: preErr.reasonLabel, poll };
          if (poll.preMountRollback && Number(poll.wipedChipCount) > 0) return { ok: false, reason: "PRE_MOUNT_ROLLBACK", errorKind: "STREAM_ERROR", reasonLabel: poll.rollbackAlertText || `Pre-mount rollback wiped ${poll.wipedChipCount} staged chip(s)`, poll };
          if (now - idlePreMountSinceTs >= this.mountTimeoutMs) return { ok: false, reason: "MOUNT_TIMEOUT", reasonLabel: `Timed out after ${Math.round(this.mountTimeoutMs / 1000)}s waiting for response to start`, poll };
        }
        await this._sleep(this.pollIntervalMs);
        continue;
      }
      if (mountedTs === null) { mountedTs = now; lastDeltaTs = now; }
      const visChars = Number(poll.visibleChars) || 0, thChars = Number(poll.thoughtChars) || 0;
      const thinkingActive = Boolean(poll.thinkingActive || String(poll.pageState || "").toUpperCase() === GemxConfig.PAGE_STATES.THINKING);
      const activelyGenerating = Boolean(poll.stopVisible || thinkingActive);
      const hasErr = Boolean(poll.inlineErrorDetected || poll.streamErrorDetected || poll.hardStopDetected || poll.activeErrorTexts?.length);
      if (!sawFirstChunk && (visChars > 0 || thChars > 0 || thinkingActive)) { sawFirstChunk = true; this.telemetryTracker?.markFirstChunk({ turnIndex, atMs: now }); }
      if (!activelyGenerating && (poll.quotaErrorDetected || poll.rateBurstDetected || poll.quotaTierDetected || poll.uploadSessionErrorDetected)) {
        this.onRefreshDom();
        const turnErr = PreMountRollbackRecoveryHelper.classifyPollFailure(poll, "Gemini quota limit reached during turn");
        return { ok: false, reason: turnErr?.kind === "ERROR_QUOTA_TIER" ? "QUOTA_ERROR" : (turnErr?.reason || "QUOTA_ERROR"), errorKind: turnErr?.kind || "ERROR_QUOTA_TIER", reasonLabel: turnErr?.reasonLabel || "Gemini quota limit reached during turn", poll };
      }
      const stall = activelyGenerating || !hasErr ? SprintHandoffRecoveryHelper.evaluateThinkingStall(poll, stallTracker, { ...stallBase, nowMs: now }) : { stalled: false, vanishedStopFrozenLabel: false };
      if (stall.stalled) { this.onRefreshDom(); return { ok: false, ...stall, poll }; }
      const hasThoughtHdr = Boolean(poll.thoughtHeaderText || poll.thinkingHeaderLabel || poll.headerLabel || poll.hasThoughtsContainer);
      const frozenThinking = !hasErr && visChars === 0 && stall.vanishedStopFrozenLabel && (thChars > 0 || hasThoughtHdr);
      if (visChars !== lastDeltaVisChars || thChars !== lastDeltaThChars || activelyGenerating || frozenThinking) {
        lastDeltaVisChars = visChars; lastDeltaThChars = thChars; lastDeltaTs = now;
      }
      if (visChars > lastRefreshChars && now - lastLiveRefreshTs >= liveRefreshMs) {
        lastRefreshChars = visChars; lastLiveRefreshTs = now; this.onRefreshDom();
      }
      if (activelyGenerating || frozenThinking) {
        stableSnap = null;
      } else if (!stableSnap || stableSnap.visibleChars !== visChars || stableSnap.thoughtChars !== thChars) {
        stableSnap = { visibleChars: visChars, thoughtChars: thChars, sinceTs: now };
      } else if (now - stableSnap.sinceTs >= (poll.hasBottomActionBar ? this.quiescenceMs : this.noActionBarSettleMs) && (poll.hasBottomActionBar || visChars > 0 || thChars > 0 || hasErr)) {
        this.onRefreshDom();
        this.telemetryTracker?.settleTurn({ turnIndex, atMs: now, fallbackModel: poll.telemetry?.model || this.state?.activeModel, fallbackGear: this.state?.lastOutbound?.gear });
        return { ok: true, poll };
      }
      if (!activelyGenerating && !frozenThinking && now - lastDeltaTs >= this.frozenStreamStallMs) {
        this.onRefreshDom();
        return { ok: false, reason: "FROZEN_STREAM_STALL", reasonLabel: `Frozen stream stalled for ${Math.round(this.frozenStreamStallMs / 1000)}s with zero output delta`, poll };
      }
      await this._sleep(this.pollIntervalMs);
    }
    return { ok: false, reason: "INTERRUPTED", reasonLabel: "Paused", poll: null };
  }

  _buildSeedPlannerOutboundSpec() {
    if (!this.hasSeed()) {
      throw new Error("No active Stage-0 sprint seed available.");
    }
    const seed = this.state.seedManifest;
    const savedSpecs = Array.isArray(this.state.seedFileSpecs)
      ? this.state.seedFileSpecs.filter((f) => f && typeof f === "object").map((f) => ({ ...f }))
      : [];
    return {
      gear: SprintPlanReducer.normalizeGear(seed.gear, "HIGH") || "HIGH",
      prompt: this._buildSeedPlannerPrompt(seed),
      fileSpecs: savedSpecs,
      outboundKind: "seed_turn0",
    };
  }

  _buildCurrentBatchStepSpec() {
    const batch = this.getCurrentBatch();
    if (!batch) return SprintExecutionGatekeeper.resolveNullBatchFallback(this, { mode: "spec" });
    const plan = this.state.plan;
    const ledger = this.getLedger();
    const byteCeilingHint = SprintController.computeByteCeilingHint(batch.gear, ledger);
    const bullets = batch.expected_files.map((f) => "  - " + f).join("\n");

    const prompt = this._renderTemplate("sprint_batch_step", {
      GEAR: batch.gear || "MED",
      BATCH_ID: batch.id,
      BATCH_INDEX: (Number(plan.currentBatchIndex) || 0) + 1,
      BATCH_TOTAL: plan.batches.length,
      BATCH_TITLE: batch.title,
      SPRINT_ID: plan.sprint_id,
      SPRINT_TITLE: plan.title,
      BYTE_CEILING_HINT: byteCeilingHint,
      EXPECTED_FILES_BULLETS: bullets,
      BATCH_PROMPT: batch.prompt,
    });

    return {
      gear: batch.gear || "MED",
      prompt,
      fileSpecs: [],
      outboundKind: "batch_step",
    };
  }

  /** Synchronizes sprint ledger state to hodo-serve and triggers local scope backup. */
  async _syncServerLedger(payload = {}) {
    this.onPersistBackup?.(this.state);
    if (!this.bridge || typeof this.bridge.sprintLedger !== "function") {
      return null;
    }
    try {
      const res = await this.bridge.sprintLedger(payload);
      return res && res.ok ? res.data : null;
    } catch (_) {
      return null;
    }
  }

  _syncHeartbeatRegistration(forceUnregister = false) {
    const holdingQuota = SprintQuotaPacer.shouldHoldQuotaHeartbeat(this);
    const wantActive = !forceUnregister && (SprintController.isBusyStatus(this.state.status) || holdingQuota);
    const explicitStart = Boolean(wantActive && this._explicitKeepAwakeNext);
    if (wantActive) this._explicitKeepAwakeNext = false;
    const sid = this.state.plan?.sprint_id || this.state.seedManifest?.sprint_id || "";
    const scope = this.pathScopeGetter();
    const mode = String(this.state.plan?.autonomy_mode || this.state.seedManifest?.autonomy_mode || "");
    const yolo = mode === "manual" ? false : Boolean(this.yoloAutoStart || mode === "yolo");
    const slotMatch = String(scope || "").match(/\/u\/(\d+)/i);
    const accountSlot = slotMatch ? Number(slotMatch[1]) : Number(this.quotaSnapshot?.accountSlot) || 0;
    const conn = typeof this.keepaliveConnector === "function"
      ? this.keepaliveConnector
      : this.enableBackgroundHeartbeat && typeof globalThis.chrome?.runtime?.connect === "function"
      ? (info) => globalThis.chrome.runtime.connect(info)
      : null;
    if (conn) {
      const name = GemxConfig.KEEPALIVE_PORT_NAME || "wmc-gemx-sprint-keepalive";
      if (wantActive) {
        if (!this._keepalivePort) {
          try {
            const p = conn({ name });
            this._keepalivePort = p || null;
            p?.onDisconnect?.addListener?.(() => { if (this._keepalivePort === p) this._keepalivePort = null; });
          } catch (_) { this._keepalivePort = null; }
        }
        try {
          this._keepalivePort?.postMessage?.({ type: "KEEPALIVE_PING", active: true, explicitStart, sprintId: sid, chatScope: scope, tabId: this.tabId ?? null });
        } catch (_) { this._keepalivePort = null; }
      } else if (this._keepalivePort) {
        const old = this._keepalivePort;
        this._keepalivePort = null;
        try { old.postMessage?.({ type: "KEEPALIVE_STOP", active: false, stopped: true, sprintId: sid }); } catch (_) {}
        try { old.disconnect?.(); } catch (_) {}
      }
    }
    if (!this.enableBackgroundHeartbeat || typeof this.runtimeMessenger !== "function") return;
    if (wantActive && (!this._heartbeatRegistered || Boolean(this._heartbeatHoldingQuota) !== holdingQuota)) {
      this._heartbeatRegistered = true;
      this._heartbeatHoldingQuota = holdingQuota;
      Promise.resolve(this.runtimeMessenger({ type: GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT, sprintId: sid, chatScope: scope, explicitStart, yolo, accountSlot, status: String(this.state.status || "") })).catch(() => {});
    } else if (!wantActive && this._heartbeatRegistered) {
      this._heartbeatRegistered = false;
      this._heartbeatHoldingQuota = false;
      Promise.resolve(this.runtimeMessenger({ type: GemxConfig.MSG.UNREGISTER_SPRINT_HEARTBEAT, reason: String(this.state.status || "inactive").toLowerCase() })).catch(() => {});
    }
    if (Boolean(this._keepAwakeActive) !== wantActive || explicitStart) {
      this._keepAwakeActive = wantActive;
      const syncType = GemxConfig.MSG.SYNC_TAB_KEEP_AWAKE || "GEMX_SYNC_TAB_KEEP_AWAKE";
      Promise.resolve(this.runtimeMessenger({ type: syncType, active: wantActive, explicitStart, sprintId: sid, chatScope: scope, reason: String(this.state.status || "").toLowerCase() })).catch(() => {});
    }
  }

  async _reconcileCurrentBatchWithDisk() {
    const curBatch = this.getCurrentBatch();
    const emptySnap = (evalObj = null) => ({
      reconciled: false, allVerified: false, allBatchesComplete: false,
      skipRepromptRunTests: false, fastForwardedBatches: [], hasIncompleteParts: false,
      pendingParts: [], evalRes: evalObj,
    });
    if (!curBatch || this.state.inFinalAllGate || typeof this.bridge?.reconcileSprint !== "function") {
      return emptySnap(curBatch ? SprintPlanReducer.evaluateBatchFiles(curBatch, this.state.verifiedBatchFiles) : null);
    }

    const startedEpoch = Number(this.state.batchStartedAtEpoch) || Number(this.state.sprintStartedAtEpoch) || 0;
    let recRes = null;
    try {
      recRes = await this.bridge.reconcileSprint({
        sprintId: this.state.plan?.sprint_id || "", startedAtEpoch: startedEpoch,
        expectedFiles: curBatch.expected_files, ...SprintExecutionGatekeeper.resolveBridgeProvenance(this),
      });
    } catch (_) {}
    if (!recRes || !recRes.ok || !recRes.data) {
      return emptySnap(SprintPlanReducer.evaluateBatchFiles(curBatch, this.state.verifiedBatchFiles));
    }

    const d = recRes.data;
    if (d.updated_sha12 && Object.keys(d.updated_sha12).length > 0) {
      this.injector?.recordAppliedHashes?.(d.updated_sha12);
      SprintExecutionGatekeeper._recordDiskWriteDigestUpdates(this, { updated_sha12: d.updated_sha12 }, false);
    }
    if (d.has_ledger && d.ledger && this.state.plan) {
      const coordCls = await this._resolveCoordinatorClass();
      coordCls.syncPlanWithServerUpdates?.(this, [], d.ledger);
    }

    const fastForwarded = Array.isArray(d.fast_forwarded_batches) ? d.fast_forwarded_batches : [];
    if (d.has_ledger && fastForwarded.length > 0 && this.state.plan) {
      for (const ffId of fastForwarded) {
        if (ffId && !this.state.completedBatchIds.includes(ffId)) this.state.completedBatchIds.push(ffId);
      }
      if (Number.isInteger(d.current_batch_index) && d.current_batch_index >= 0 && d.current_batch_index <= this.state.plan.batches.length) {
        this.state.plan.currentBatchIndex = Math.min(d.current_batch_index, Math.max(0, this.state.plan.batches.length - 1));
      }
      SprintExecutionGatekeeper.resetBatchGateProgress(this.state, this.getCurrentBatch()?.id || null);
      this.state.pendingOutbound = null;
    }

    if (d.has_ledger && d.all_batches_complete) {
      this.state.inFinalAllGate = true;
      this._persistState();
      return {
        reconciled: true, allVerified: true, allBatchesComplete: true, skipRepromptRunTests: false,
        fastForwardedBatches: fastForwarded, hasIncompleteParts: false, pendingParts: [],
        evalRes: { complete: true, verified: [], missing: [] }, data: d,
      };
    }

    const activeBatchAfterFf = this.getCurrentBatch() || curBatch;
    const verifiedSet = new Set((this.state.verifiedBatchFiles || []).map((p) => SprintPlanReducer.normalizeRelPath(p)));
    for (const rel of d.verified_files || []) {
      const norm = SprintPlanReducer.normalizeRelPath(rel);
      if (norm) verifiedSet.add(norm);
    }
    this.state.verifiedBatchFiles = Array.from(verifiedSet);
    this._persistState();

    const evalRes = SprintPlanReducer.evaluateBatchFiles(activeBatchAfterFf, this.state.verifiedBatchFiles);
    const pendingParts = Array.isArray(d.pending_parts) ? d.pending_parts : [];
    const hasIncompleteParts = Boolean(d.has_incomplete_parts || pendingParts.length > 0);
    const skipReprompt = Boolean(d.skip_reprompt_run_tests && !hasIncompleteParts);
    const allVerified = Boolean((evalRes.complete || skipReprompt || d.all_expected_verified === true) && !hasIncompleteParts);
    return {
      reconciled: true, allVerified, allBatchesComplete: false, skipRepromptRunTests: skipReprompt,
      fastForwardedBatches: fastForwarded, hasIncompleteParts, pendingParts, evalRes, data: d,
    };
  }

  _isOverContextGate() {
    return SprintContextGate.isOverContextGate(this);
  }

  _pauseAtContextGate(prefixNote = "", pendingOutbound = null) {
    return SprintContextGate.pauseAtContextGate(this, prefixNote, pendingOutbound);
  }

  static _classifySendFailureStatus(sendRes) {
    const src = sendRes && typeof sendRes === "object" ? sendRes : {};
    const rawCode = String(src.statusCode || "").trim().toUpperCase();
    if (rawCode === GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED || src.quotaGearLocked === true) {
      return GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED;
    }
    if (rawCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED || (!rawCode && src.quotaDowngraded === true)) {
      return GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED;
    }
    if (rawCode === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI) return GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI;
    if (rawCode === GemxConfig.PICKER_STATUS.EDITOR_BUSY || BusyStreamWaiter.isBusyStageResult(src)) return GemxConfig.PICKER_STATUS.EDITOR_BUSY;
    return "SEND_ERROR";
  }

  /** Dispatches one stage-and-send request via MV3 runtimeMessenger or MAIN-world fallback. */
  async _dispatchRawStageAndSend(outboundRecord) {
    const shouldSend = outboundRecord.shouldSend !== false;
    const cleanSlate = outboundRecord.cleanSlate !== undefined ? Boolean(outboundRecord.cleanSlate) : typeof outboundRecord.expectedExistingPrompt !== "string";
    if (typeof this.runtimeMessenger === "function") {
      const switched = Boolean(outboundRecord.allowFamilySwitch || outboundRecord.model);
      const msg = TabPickerSeeder.attachRoutingToMessage({
        type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear: outboundRecord.gear, shouldSend,
        ...(cleanSlate ? { cleanSlate: true } : {}),
        ...(typeof outboundRecord.expectedExistingPrompt === "string" ? { expectedExistingPrompt: outboundRecord.expectedExistingPrompt } : {}),
        fileSpecs: outboundRecord.fileSpecs, prompt: outboundRecord.prompt,
        enforceStreamSemaphore: Boolean(this.enableStreamSemaphore), isSprintTurn: true,
      }, { gear: outboundRecord.gear, model: outboundRecord.model, tier: outboundRecord.tier, allowFamilySwitch: switched });
      return await this.runtimeMessenger(msg);
    }
    const rt = globalThis.window && globalThis.window.__WMC_GEMINI_RUNTIME__;
    if (rt && typeof rt.attachAndPopulateOrSendInMainWorld === "function") {
      const mRes = await rt.attachAndPopulateOrSendInMainWorld({ fileSpecs: outboundRecord.fileSpecs, prompt: outboundRecord.prompt, shouldSend, ...(cleanSlate ? { cleanSlate: true } : {}) });
      return mRes && mRes.ok
        ? { ok: true, staged: true, sent: Boolean(mRes.sent), statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false }
        : { ok: false, staged: false, sent: false, error: mRes?.error || "MAIN-world stage failed." };
    }
    if (!rt || typeof rt.injectPromptAndSend !== "function") throw new Error("GEMX_STAGE_AND_SEND_IN_TAB relay unavailable.");
    if (outboundRecord.fileSpecs.length > 0 && typeof rt.attachOrStageFiles === "function") await rt.attachOrStageFiles(outboundRecord.fileSpecs, { waitForUploadComplete: true });
    if (!shouldSend) {
      if (typeof rt.injectPromptPreFillOnly === "function") await rt.injectPromptPreFillOnly(outboundRecord.prompt);
      return { ok: true, staged: true, sent: false, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false };
    }
    await rt.injectPromptAndSend(outboundRecord.prompt);
    return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false };
  }

  async _retryStageWhileEditorBusy(outboundRecord, initialRes) {
    return await BusyStreamWaiter.retryWhileEditorBusy(this, outboundRecord, initialRes);
  }

  async _retryTransientSendError(outboundRecord, initialRes) {
    return await SprintRecoveryCleaner.retryTransientSendWithLateMountGuard(this, outboundRecord, initialRes, {
      classifyFailureFn: SprintController._classifySendFailureStatus,
    });
  }

  _recordOutboundTurnSpecs(outboundRecord, baseline = null) {
    const specs = Array.isArray(outboundRecord?.fileSpecs)
      ? outboundRecord.fileSpecs.filter((s) => s && typeof s === "object")
      : [];
    if (specs.length === 0) return;
    const baseCount = Number(baseline?.userCount);
    const turnNum = (Number.isFinite(baseCount) && baseCount >= 0 ? baseCount : (this.getTurns?.()?.length || 0)) + 1;
    if (!this.state.stagedTurnFileSpecs || typeof this.state.stagedTurnFileSpecs !== "object") {
      this.state.stagedTurnFileSpecs = {};
    }
    this.state.stagedTurnFileSpecs[String(turnNum)] = specs.map((s) => ({ ...s }));
    const keys = Object.keys(this.state.stagedTurnFileSpecs);
    if (keys.length > 6) {
      for (const oldK of keys.slice(0, keys.length - 6)) delete this.state.stagedTurnFileSpecs[oldK];
    }
    this.recoveryTracker?.recordStagedFileSpecs?.(turnNum, specs, { committed: false });
  }

  _markSettledTurnSpecsCommitted(turnNumber) {
    const tNum = Number(turnNumber) || 0;
    if (tNum <= 0) return;
    if (this.state.stagedTurnFileSpecs && typeof this.state.stagedTurnFileSpecs === "object") {
      for (const k of Object.keys(this.state.stagedTurnFileSpecs)) {
        if (Number(k) <= tNum) delete this.state.stagedTurnFileSpecs[k];
      }
    }
    this.recoveryTracker?.markStagedSpecsCommitted?.(tNum);
    const scope = this.hasPlanOrSeed() ? SprintExecutionGatekeeper._captureBatchCallbackToken(this) : {};
    this.readController?.markStagedTurnSpecsCommitted?.(tNum, scope);
    SprintSettlementRechecker.clearStalePreDiscoveryPending(this);
  }

  _resolveUncommittedRetrySpecs(lastOut, targetTurn = null, extraSpec = null) {
    return RetryFileSpecRelay.resolveForController(this, lastOut, targetTurn, extraSpec);
  }

  _pinSprintTitle(planOrSeed) {
    if (typeof this.hud?.completionAutomator?.syncTitleForSprint === "function") {
      void this.hud.completionAutomator.syncTitleForSprint(this, { plan: planOrSeed });
      return;
    }
    const pin = this._titlePin || (this._titlePin = new SprintTitlePin({ doc: this.doc, runtimeMessenger: this.runtimeMessenger }));
    void pin.syncForSprint(planOrSeed, { syncSidebar: Boolean(globalThis.chrome?.runtime?.id) });
  }

  async _handleSendStageFailure(failureKind, outboundRecord, sendRes) {
    const summaryTxt = (sendRes && sendRes.activeSummary) || "";
    const logMsgTxt = (failureKind === "SEND_ERROR" ? sendRes?.error || sendRes?.logMsg : sendRes?.logMsg || sendRes?.error) || "";
    const pageStateTxt = (sendRes && sendRes.pageState) || "";
    if (this._awaitingInitialStageCommit && (sendRes?.staged === false || sendRes?.contextInvalidated === true)) {
      this._awaitingInitialStageCommit = false;
      this._initialStageFailed = { error: logMsgTxt || "Failed to stage prompt in Gemini composer.", contextInvalidated: Boolean(sendRes?.contextInvalidated) };
      return { paused: true, stageAborted: true };
    }
    this._awaitingInitialStageCommit = false;
    this.state.pendingOutbound = outboundRecord;
    if (sendRes?.staged !== false && !sendRes?.contextInvalidated) {
      this.recordStagedComposerPrompt(outboundRecord.prompt, { gear: outboundRecord.gear, outboundKind: outboundRecord.outboundKind, baseline: outboundRecord.baseline, fileSpecs: outboundRecord.fileSpecs });
    }
    if (failureKind === GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED) {
      return await SprintQuotaPacer.handleGearLockedFailure(this, outboundRecord, sendRes);
    }
    const mkToastOpts = (statusCode, quotaDowngraded) => ({
      gear: outboundRecord.gear, statusCode, quotaDowngraded, pageState: pageStateTxt, activeSummary: summaryTxt, logMsg: logMsgTxt,
      onSendAnyway: async () => await this.resumeFromQuotaOverride(false),
      onStripGearAndSend: async () => await this.resumeFromQuotaOverride(true),
    });
    if (failureKind === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED) {
      this._setStatus(SprintController.STATUS.PAUSED_QUOTA, `Paused unsent — [${outboundRecord.gear}] quota-downgraded (${summaryTxt || "quota-downgraded UI"}).`);
      this.onQuotaThrottled?.(mkToastOpts(GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED, true));
      return { paused: true };
    }
    if (failureKind === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI) {
      this._setStatus(SprintController.STATUS.PAUSED, `Paused unsent — [${outboundRecord.gear}] picker UI unverified (${summaryTxt || "picker UI unverified"}).`);
      if (typeof this.onQuotaThrottled === "function") this.onQuotaThrottled(mkToastOpts(GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, false));
      else this.onNotify(this.state.statusDetail, true);
      return { paused: true };
    }
    if (failureKind === GemxConfig.PICKER_STATUS.EDITOR_BUSY) {
      this._setStatus(SprintController.STATUS.PAUSED, logMsgTxt || `Paused — Gemini editor stayed busy (${pageStateTxt || "active turn"}) after 90s retry window.`);
      this.onNotify(this.state.statusDetail, true);
      return { paused: true };
    }
    this._setStatus(SprintController.STATUS.PAUSED, logMsgTxt && sendRes?.contextInvalidated ? logMsgTxt : `Send error: ${logMsgTxt || "failed to submit prompt"}`);
    this.onNotify(this.state.statusDetail, true);
    return { paused: true };
  }

  async _sendStageAndSubmit(rawOpts = {}) {
    const preGate = await BusyStreamWaiter.waitBeforeStage(this, rawOpts);
    if (preGate.intercepted) return { paused: true, interceptedByUnappliedBlock: true, nextStep: preGate.nextStep || null };
    let effOpts = this._resolveOutboundTierRouting(rawOpts);
    if (!effOpts._quotaChecked) {
      const paced = await SprintQuotaPacer.evaluatePreStageStep(this, effOpts, { savePendingOnPause: true });
      if (paced.paused) return { paused: true, quotaWindowPaused: true };
      effOpts = paced.stepSpec;
    }
    const { gear, prompt, fileSpecs = [], outboundKind = "step", expectedExistingPrompt, tier, model, allowFamilySwitch } = effOpts;
    const isLevelOnly = Boolean(effOpts.levelOnly && !effOpts.neonQuotaFallback);
    await this._ensurePromptsLoaded();
    const baseline = await this._captureTurnBaseline(), turnIndex = (Number(baseline?.modelCount) || 0) + 1;
    const designManual = SprintArchetypeHelper.isDesignBlockedForYolo(this.state);
    const shouldSend = !designManual && !SprintExecutionGatekeeper._shouldStageDiscoveryUnsent(this, outboundKind);
    const cleanSlate = rawOpts.cleanSlate !== undefined ? Boolean(rawOpts.cleanSlate) : typeof expectedExistingPrompt !== "string";
    const outboundRecord = {
      gear: SprintPlanReducer.normalizeGear(gear, "MED") || "MED", prompt: String(prompt || ""),
      fileSpecs: Array.isArray(fileSpecs) ? fileSpecs : [], outboundKind, shouldSend, baseline,
      ...(cleanSlate ? { cleanSlate: true } : {}), ...(isLevelOnly ? { levelOnly: true } : {}),
      ...(!isLevelOnly && tier ? { tier } : {}), ...(!isLevelOnly && model ? { model } : {}),
      ...(!isLevelOnly && allowFamilySwitch ? { allowFamilySwitch: true } : {}),
      ...(typeof expectedExistingPrompt === "string" ? { expectedExistingPrompt } : {}),
    };
    const dedupCheck = SprintRepairPromotionGuard.deduplicatePromptBeforeStage(this, outboundRecord, rawOpts);
    if (dedupCheck.duplicate) return { paused: !shouldSend, deduplicatedPrompt: true, baseline: outboundRecord.baseline, outboundCtx: outboundRecord };
    this.telemetryTracker?.markStaged({ turnIndex, gear: outboundRecord.gear, model: outboundRecord.model || effOpts._resolvedModel });
    this._recordOutboundTurnSpecs(outboundRecord, baseline);
    this.state.lastOutbound = { gear: outboundRecord.gear, prompt: outboundRecord.prompt, fileSpecs: outboundRecord.fileSpecs, outboundKind };
    this._persistState();
    this._setStatus(this.hasSeed() && !this.hasPlan() ? SprintController.STATUS.DISCOVERING : SprintController.STATUS.RUNNING, `${shouldSend ? "Submitting" : "Staging"} [${outboundRecord.gear}] ${outboundKind.replace(/_/g, " ")}…`);
    const classifyFail = (res) => (!res || !res.ok || (shouldSend && res.sent === false) ? SprintController._classifySendFailureStatus(res) : null);
    let sendRes = await this._dispatchRawStageAndSend(outboundRecord), failureKind = classifyFail(sendRes);
    let resolvedModel = isLevelOnly ? null : (SprintController._normalizeVerifiedModel(outboundRecord.model) || effOpts._resolvedModel || null);
    const quotaModel = resolvedModel || this._resolveChatActiveModel();
    if ((failureKind === GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED || failureKind === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED) && !effOpts.neonQuotaFallback && (ModelTierExecutionHelper.extractModelFamily(quotaModel || "") === "neon" || outboundRecord.gear === "XHIGH")) {
      const fb = SprintQuotaPacer.resolveNeonFallbackStep({ ...outboundRecord, model: quotaModel || "4 Neon" }, { pickerStatus: failureKind });
      if (fb.fallbackApplied) {
        this.state.neonQuotaExhausted = true;
        delete outboundRecord.levelOnly;
        Object.assign(outboundRecord, { tier: fb.stepSpec.tier, model: fb.stepSpec.model, gear: fb.stepSpec.gear, prompt: fb.stepSpec.prompt, neonQuotaFallback: true, allowFamilySwitch: true });
        resolvedModel = fb.stepSpec.model;
        this.state.lastOutbound = { gear: outboundRecord.gear, prompt: outboundRecord.prompt, fileSpecs: outboundRecord.fileSpecs, outboundKind };
        this.onNotify?.("📉 4 Neon quota reached — falling back to 4 Carbon [HIGH].", false);
        sendRes = await this._dispatchRawStageAndSend(outboundRecord);
        failureKind = classifyFail(sendRes);
      }
    }
    if (failureKind === GemxConfig.PICKER_STATUS.EDITOR_BUSY && !this._pauseRequested && !sendRes?.contextInvalidated) {
      sendRes = await this._retryStageWhileEditorBusy(outboundRecord, sendRes);
      if (sendRes?.interceptedByUnappliedGate) return { paused: true, interceptedByUnappliedBlock: true, nextStep: sendRes.nextStep || null };
      failureKind = classifyFail(sendRes);
    }
    if (failureKind === "SEND_ERROR" && !this._pauseRequested && !sendRes?.contextInvalidated && sendRes?.staged !== false) {
      sendRes = await this._retryTransientSendError(outboundRecord, sendRes);
      failureKind = classifyFail(sendRes);
    }
    if (failureKind !== null) return await this._handleSendStageFailure(failureKind, outboundRecord, sendRes);
    SprintRepairPromotionGuard.recordPromptHeaderStage(this, outboundRecord);
    if (!shouldSend) {
      const stagedRes = SprintExecutionGatekeeper._stageDiscoveryFollowupUnsent(this, outboundRecord);
      if (designManual) this._setStatus(SprintController.STATUS.PAUSED, "Collaborative design prompt staged unsent (manual mode) — review in composer and click Submit.");
      return stagedRes;
    }
    if (this.state.inTestRepair || this.state.inQuarantineRepair || /(?:repair|quarantine|oo_trim)/i.test(String(outboundKind))) SprintExecutionGatekeeper._dismissFailureToast(this, { ackServer: true });
    this._awaitingInitialStageCommit = false;
    if (resolvedModel) this.state.activeModel = resolvedModel;
    this.telemetryTracker?.markSent({ turnIndex, gear: outboundRecord.gear, model: resolvedModel || outboundRecord.model || quotaModel });
    StagedDraftRevoker.clearProvenance(this);
    Object.assign(this.state, { pendingOutbound: null, stagedBySprintInComposer: null });
    this._persistState();
    this.onVerifiedEffort(outboundRecord.gear);
    return { paused: false, baseline: outboundRecord.baseline, outboundCtx: outboundRecord };
  }

  async _sendProbeReplyDuringSprint(formattedReply, gearTag = "[HIGH]", fileSpecs = []) {
    const baseline = await this._captureTurnBaseline();
    const gear = GemxConfig.parsePromptGearTag(gearTag || formattedReply) || "HIGH";
    const normGear = gear === "NONE" ? "HIGH" : gear, safeSpecs = Array.isArray(fileSpecs) ? fileSpecs : [];
    const outboundKind = this.hasSeed() && !this.hasPlan() ? "discovery_probe_reply" : "probe_reply";
    const shouldSend = !SprintExecutionGatekeeper._shouldStageDiscoveryUnsent(this, outboundKind);
    const outboundRecord = { gear: normGear, prompt: formattedReply, fileSpecs: safeSpecs, outboundKind, shouldSend, cleanSlate: true, baseline };
    this._recordOutboundTurnSpecs(outboundRecord, baseline);
    let sendRes = null;
    try { sendRes = await this._dispatchRawStageAndSend(outboundRecord); }
    catch (err) { sendRes = { ok: false, sent: false, statusCode: "SEND_ERROR", quotaDowngraded: false, error: err?.message || String(err) }; }

    let failureKind = !sendRes || !sendRes.ok || (shouldSend && sendRes.sent === false) ? SprintController._classifySendFailureStatus(sendRes) : null;
    if (failureKind === GemxConfig.PICKER_STATUS.EDITOR_BUSY && !this._pauseRequested) {
      sendRes = await this._retryStageWhileEditorBusy(outboundRecord, sendRes);
      failureKind = !sendRes || !sendRes.ok || (shouldSend && sendRes.sent === false) ? SprintController._classifySendFailureStatus(sendRes) : null;
    }
    if (failureKind === "SEND_ERROR" && !this._pauseRequested) {
      sendRes = await this._retryTransientSendError(outboundRecord, sendRes);
      failureKind = !sendRes || !sendRes.ok || (shouldSend && sendRes.sent === false) ? SprintController._classifySendFailureStatus(sendRes) : null;
    }
    if (failureKind !== null) {
      this.state.pendingOutbound = outboundRecord;
      const summaryTxt = (sendRes && sendRes.activeSummary) || "", pageStateTxt = (sendRes && sendRes.pageState) || "";
      const logMsgTxt = (failureKind === "SEND_ERROR" ? sendRes?.error || sendRes?.logMsg : sendRes?.logMsg || sendRes?.error) || "";
      const mkToast = (code, qDown) => ({
        gear: normGear, statusCode: code, quotaDowngraded: qDown, pageState: pageStateTxt, activeSummary: summaryTxt, logMsg: logMsgTxt,
        onSendAnyway: async () => await this.resumeFromQuotaOverride(false),
        onStripGearAndSend: async () => await this.resumeFromQuotaOverride(true),
      });
      if (failureKind === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED) {
        this._setStatus(SprintController.STATUS.PAUSED_QUOTA, `Paused unsent on [PROBE] reply (${summaryTxt || "quota-downgraded UI"}).`);
        this.onQuotaThrottled?.(mkToast(GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED, true));
      } else if (failureKind === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI) {
        this._setStatus(SprintController.STATUS.PAUSED, `Paused unsent on [PROBE] reply (${summaryTxt || "picker UI unverified"}).`);
        if (typeof this.onQuotaThrottled === "function") this.onQuotaThrottled(mkToast(GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, false));
        else this.onNotify(this.state.statusDetail, true);
      } else {
        this._setStatus(SprintController.STATUS.PAUSED, `Probe reply send paused: ${logMsgTxt || "Failed to send probe reply."}`);
        this.onNotify(this.state.statusDetail, true);
      }
      return { ok: false, sent: false, statusCode: failureKind, quotaDowngraded: failureKind === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED, activeSummary: summaryTxt, error: logMsgTxt || "Failed to send probe reply." };
    }
    if (!shouldSend) {
      SprintExecutionGatekeeper._stageDiscoveryFollowupUnsent(this, outboundRecord);
      return { ok: true, staged: true, sent: false, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false };
    }
    if (this.state.inTestRepair || this.state.inQuarantineRepair) SprintExecutionGatekeeper._dismissFailureToast(this, { ackServer: true });
    this.onVerifiedEffort(normGear);
    this._lastProbeSentBaseline = baseline;
    this.state.lastOutbound = { gear: normGear, prompt: formattedReply, fileSpecs: safeSpecs, outboundKind };
    this._persistState();
    return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false, baseline };
  }

  /** Returns interactive ProbeCardController execution options bound to active sprint state. */
  getInteractiveProbeOptions(block) {
    if (!this.isActiveOrPaused()) return { autoSend: false };
    const inDiscovery = this.hasSeed() && !this.hasPlan();
    const maxRounds = inDiscovery ? Math.max(1, Number(this.state.maxDiscoveryTurns) || 2) : this.maxProbeSubturns;
    const nextRound = inDiscovery ? Math.max(1, (Number(this.state.discoveryTurnCount) || 0) + 1) : Math.max(1, (Number(this.state.probeSubturnCount) || 0) + 1);
    const turnNumber = SprintDiscoveryCoalescer.resolveTurnNumber(block ? [block] : [], this.getTurns?.(), 1);
    return {
      autoSend: true,
      gearTag: "[HIGH]",
      probeRound: nextRound,
      maxRounds,
      turnNumber,
      readController: this.readController || null,
      onAutoSendReply: async (formattedReply, gearTag, fileSpecs = []) => {
        return await this._sendProbeReplyDuringSprint(formattedReply, gearTag, fileSpecs);
      },
      onProbeCompleted: (ev) => {
        if (ev && ev.sent) this.notifyProbeCompleted(ev).catch(() => {});
      },
    };
  }

  _handleStreamRetry(reasonLabel, poll, lastTurn) {
    return this._buildStreamRetryNextStep(reasonLabel, poll, lastTurn);
  }

  _buildStreamRetryNextStep(reasonLabel, poll, lastTurn) {
    const aborted = SprintExecutionGatekeeper._abortStreamRetryIfClosedFence(this, poll, lastTurn);
    if (aborted) return aborted.abortedInEval ? null : aborted;
    const lastOut = this.state.lastOutbound || (this.hasPlanOrSeed() ? this._buildCurrentBatchStepSpec() : { gear: "MED", prompt: "", fileSpecs: [] });
    const ledger = this.getLedger();
    let targetTurn = lastTurn || null;
    if (!targetTurn) {
      this.onRefreshDom?.();
      targetTurn = (this.getTurns?.() || []).at(-1) || null;
    }
    const snap = targetTurn ? this.recoveryTracker?.getSnapshotForTurn?.(targetTurn.turnNumber) || targetTurn.failureVerdict?.snapshot || null : null;
    const preCodeProse = snap?.preCodeProse || targetTurn?.preCodeProse || FailedTurnRecoveryTracker.extractPreCodeProse(targetTurn?.proseOnlyText || "");
    const thoughtSummary = snap?.thoughtSummary || (targetTurn?.thinking?.stepHeadings ? targetTurn.thinking.stepHeadings.join(" -> ") : "");
    const activeBatchId = (this.hasPlan() && !this.state.inFinalAllGate && this.getCurrentBatch()?.id) || "";
    const effectiveReason = reasonLabel || "stream interruption";
    const retryPrompt = FailedTurnRecoveryTracker.buildRetryDraft({
      originalPrompt: lastOut.prompt || snap?.promptText || targetTurn?.promptText || "",
      preCodeProse, thoughtSummary, reasonLabel: effectiveReason, band: ledger?.band || "GREEN",
      batchId: activeBatchId, customTemplates: this.injector?.promptTemplates || null,
    });
    const retrySpecs = this._resolveUncommittedRetrySpecs(lastOut, targetTurn, targetTurn?.spec || targetTurn?.failureVerdict?.spec || null);
    const rollbackDraftOpt = !(poll && poll.hasNewUserTurn) && lastOut.prompt ? { expectedExistingPrompt: lastOut.prompt } : {};
    const outGear = lastOut.gear || "MED", stopStillVisible = Boolean(poll && poll.stopVisible);
    const isFrozenStall = effectiveReason.toLowerCase().includes("frozen stream stalled");
    if (!stopStillVisible && !isFrozenStall && this.state.streamRetryCount < this.maxStreamRetries) {
      this.state.streamRetryCount += 1;
      this._persistState();
      this.onNotify(`🔄 Stream aborted (${effectiveReason}) — auto-retrying (1/${this.maxStreamRetries})…`, false);
      return RetryFileSpecRelay.forwardToStep({ type: "SEND_OUTBOUND", gear: outGear, prompt: retryPrompt, outboundKind: "stream_retry", ...rollbackDraftOpt }, retrySpecs);
    }
    this.state.pendingOutbound = RetryFileSpecRelay.forwardToStep({ gear: outGear, prompt: retryPrompt, outboundKind: "stream_retry", ...rollbackDraftOpt }, retrySpecs);
    const provTurn = Math.max(1, Number(targetTurn?.turnNumber) || Number((this.getTurns?.() || []).at(-1)?.turnNumber) || 1);
    StagedDraftRevoker.recordAutoStagedDraft(this, { turnNumber: provTurn, reason: "stream_retry", promptText: retryPrompt, fileSpecs: retrySpecs });
    this._persistState();
    const pauseMsg = isFrozenStall || stopStillVisible
      ? `Paused on stalled stream (${effectiveReason}) — click Resume to sync or retry.`
      : `Paused after ${this.maxStreamRetries}x stream retry (${effectiveReason}) — click Resume to retry.`;
    this._setStatus(SprintController.STATUS.PAUSED_STREAM_ERROR, pauseMsg);
    this.onNotify(this.state.statusDetail, true);
    return null;
  }

  _resolvePendingPartSpec(ingestData, block) {
    const pendingList = ingestData && Array.isArray(ingestData.pending_parts) ? ingestData.pending_parts : [];
    const firstPending = pendingList[0] || null;
    const blockPart = block && Array.isArray(block.fileParts) && block.fileParts.length > 0 ? block.fileParts[block.fileParts.length - 1] : null;
    const relPath = SprintPlanReducer.normalizeRelPath((firstPending && (firstPending.rel_path || firstPending.relPath)) || (blockPart && blockPart.relPath) || "");
    const totalParts = Math.max(2, Number((firstPending && (firstPending.total_parts ?? firstPending.partTotal)) ?? (blockPart && blockPart.partTotal)) || 2);
    let nextPart = 2;
    if (firstPending && Number.isFinite(Number(firstPending.next_part))) nextPart = Number(firstPending.next_part);
    else if (firstPending && Array.isArray(firstPending.missing_parts) && firstPending.missing_parts.length > 0) nextPart = Number(firstPending.missing_parts[0]);
    else if (firstPending && Array.isArray(firstPending.received_parts) && firstPending.received_parts.length > 0) nextPart = Math.max(...firstPending.received_parts.map(Number)) + 1;
    else if (blockPart && Number.isFinite(Number(blockPart.partIdx))) nextPart = Number(blockPart.partIdx) + 1;
    return { relPath, receivedPart: Math.max(1, nextPart - 1), nextPart, totalParts };
  }

  _buildPartContinueStep(partSourceData, block = null) {
    const partSpec = this._resolvePendingPartSpec(partSourceData, block);
    const curBatch = this.getCurrentBatch();
    const batchId = (curBatch && curBatch.id) || "batch";
    const gear = (curBatch && curBatch.gear) || "MED";
    let remainingNote = "";
    if (curBatch && partSpec.nextPart === partSpec.totalParts) {
      const prospectiveSet = new Set([...(this.state.verifiedBatchFiles || []), partSpec.relPath]);
      const evAfterPart = SprintPlanReducer.evaluateBatchFiles(curBatch, prospectiveSet);
      if (evAfterPart.missing.length > 0) {
        const missingJoined = evAfterPart.missing.map((m) => "\x60" + m + "\x60").join(", ");
        remainingNote = " Remaining batch file(s) after " + partSpec.relPath + ": " + missingJoined + ".";
      }
    }
    const partPrompt = this._renderTemplate("sprint_part_continue", {
      GEAR: gear, RECEIVED_PART: partSpec.receivedPart, TOTAL_PARTS: partSpec.totalParts,
      REL_PATH: partSpec.relPath, BATCH_ID: batchId, NEXT_PART: partSpec.nextPart,
      REMAINING_BATCH_FILES_NOTE: remainingNote,
    });
    return { type: "SEND_OUTBOUND", gear, prompt: partPrompt, fileSpecs: [], outboundKind: "part_continue" };
  }

  _computeSyncCommonTargets(filePaths = []) {
    const projs = Array.isArray(this.state.plan?.target_projects) ? this.state.plan.target_projects : [];
    const touchesCommon = projs.includes("common") || (filePaths || []).some((p) => String(p || "").startsWith("core/"));
    if (!touchesCommon) return null;
    const mv3Targets = projs.filter((p) => MV3_VENDOR_TARGETS.has(p));
    return mv3Targets.length > 0 ? mv3Targets : null;
  }

  async _lockDiscoveredSprintManifest(sprintBlock, seed, lastTurn) {
    const parsed = SprintController.parseBlockSprintManifest(sprintBlock);
    if (!parsed.ok || !parsed.manifest) {
      this.state.pendingBlockId = sprintBlock.blockId || null;
      this._setStatus(SprintController.STATUS.PAUSED, `Invalid [SPRINT] manifest after discovery: ${parsed.error || "schema validation failed"}`);
      this.onNotify(this.state.statusDetail, true);
      return null;
    }
    const authId = SprintIdLock.resolveLockedId(this.state, seed?.authoritativeSprintId || seed?.sprint_id || "");
    const effManifest = authId ? SprintIdLock.enforceOnManifest(parsed.manifest, authId) : parsed.manifest;
    const mergedContextFiles = [];
    for (const rel of [...(seed?.context_files || []), ...(effManifest.context_files || [])]) {
      const norm = SprintPlanReducer.normalizeRelPath(rel);
      if (norm && !mergedContextFiles.includes(norm)) mergedContextFiles.push(norm);
    }
    const mergedManualActions = SprintExecutionGatekeeper._dedupeManualActions(
      this.getManualActions(), seed?.manual_actions || [], effManifest.manual_actions || []
    );
    const rawPlan = SprintPlanReducer.createRuntimePlan({
      ...effManifest,
      kind: effManifest.kind || seed?.kind || "impl",
      ...(effManifest.post_batch_hook || seed?.post_batch_hook ? { post_batch_hook: effManifest.post_batch_hook || seed?.post_batch_hook } : {}),
      context_files: mergedContextFiles,
      manual_actions: mergedManualActions,
    });
    const plan = authId ? SprintIdLock.enforceOnPlan(rawPlan, authId) : rawPlan;
    plan.manual_actions = mergedManualActions;
    if (sprintBlock.blockId) this._autoStartedBlockIds.add(sprintBlock.blockId);
    const isDesign = SprintArchetypeHelper.isDesignBlockedForYolo(plan);
    const effAutonomy = isDesign ? "manual" : SprintPlanReducer.normalizeAutonomyMode(this.state.autonomyMode || seed?.autonomy_mode, "yolo") || "yolo";
    const shouldAutoStart = !isDesign && effAutonomy !== "manual" && (effAutonomy === "yolo" || Boolean(this.yoloAutoStart));
    const lockEpoch = this._wallEpochMs(), manifestTurnNumber = Number(lastTurn?.turnNumber) || 1;
    Object.assign(this.state, {
      plan, autonomyMode: effAutonomy, manifestTurnNumber, manualActions: mergedManualActions, seedManifest: null,
      authoritativeSprintId: authId || null, finalDiscoveryPromptSent: false, discoveryBounceUsed: false, pendingBlockId: null,
      sprintStartedAtEpoch: this.state.sprintStartedAtEpoch || lockEpoch, batchStartedAtEpoch: lockEpoch,
    });
    SprintExecutionGatekeeper.resetBatchGateProgress(this.state, plan.batches[0]?.id || null);
    SprintExecutionGatekeeper._bindReadControllerScope(this);
    await this._syncServerLedger({
      op: "register", sprintId: plan.sprint_id,
      manifest: { ...effManifest, kind: plan.kind, autonomy_mode: effAutonomy, manual_actions: mergedManualActions },
      manifestTurnNumber, status: shouldAutoStart ? "RUNNING" : "PAUSED",
    });
    if (!shouldAutoStart) {
      this._setStatus(SprintController.STATUS.PAUSED, `Turn-0 [SPRINT] plan '${plan.title}' ready (${plan.batches.length} batch(es), manual mode) — click Start Auto-Sprint or Resume.`);
      this.onNotify(this.state.statusDetail, false);
      return null;
    }
    this._setStatus(SprintController.STATUS.RUNNING, `Discovery complete — starting '${plan.title}' (${plan.batches.length} batch(es))…`);
    this.onNotify(this.state.statusDetail, false);
    return { type: "SEND_BATCH_STEP" };
  }

  async _executeDiscoveryReadsStep(captureBlocks, readPaths, discoverySections) {
    const { readBlocks, probeBlocks, readPaths: effPaths } = SprintDiscoveryCoalescer.collectTurnDiscovery(captureBlocks, readPaths);
    if (probeBlocks.length > 0 && typeof this.bridge?.runProbe === "function") {
      this._deferredStage0Read = { readBlocks, readPaths: effPaths };
      this._pendingDiscoveryFileSpecs = [];
      SprintDiscoveryCoalescer.markBlocksEvaluated(this, readBlocks, []);
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "running", "READ");
      return true;
    }
    this._deferredStage0Read = null;
    if (typeof this.bridge?.readFiles !== "function") {
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "error", "READ", "⚠️ /read-files unavailable");
      this._setStatus(SprintController.STATUS.PAUSED, "hodo bridge /read-files unavailable during discovery.");
      this.onNotify(this.state.statusDetail, true);
      return false;
    }
    const turnNum = SprintDiscoveryCoalescer.resolveTurnNumber(captureBlocks, this.getTurns?.(), this.state.discoveryTurnCount + 1);
    SprintDiscoveryCoalescer.markBlocksEvaluated(this, readBlocks, []);
    SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "running", "READ");
    const rawReadPayloads = captureBlocks.flatMap((b) => (b && Array.isArray(b.readPayloads) ? b.readPayloads : [])).join("\n");
    const prov = SprintExecutionGatekeeper.resolveBridgeProvenance(this);
    const readRes = effPaths.length > 0
      ? await this.bridge.readFiles({ files: effPaths.slice(0, GemxConfig.SPRINT.MAX_READ_FILES), turnNumber: turnNum, ...prov })
      : await this.bridge.readFiles({ rawText: rawReadPayloads, turnNumber: turnNum, ...prov });

    if (!readRes || readRes.offline) {
      const netErr = (readRes && readRes.error) || "bridge unreachable";
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "error", "READ", `[READ] failed: ${netErr}`);
      this._setStatus(SprintController.STATUS.PAUSED, `[READ] failed: ${netErr}`);
      this.onNotify(this.state.statusDetail, true);
      return false;
    }
    if (!readRes.ok || !readRes.data) {
      const errMsg = readRes.data?.error || readRes.error || "Invalid [READ] request.";
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "error", "READ", `[READ] error: ${errMsg}`);
      discoverySections.push(`### [READ] Request Error\n- ${errMsg}\n- Limit [READ] to 1..${GemxConfig.SPRINT.MAX_READ_FILES} safe workspace-relative text paths.`);
      return true;
    }
    const norm = SprintDiscoveryCoalescer.normalizeAndCoalesceSpecs(
      readRes.data.file_specs || [], readRes.data.formatted_reply || "", turnNum, prov.chatScope || this.pathScopeGetter()
    );
    this._pendingDiscoveryFileSpecs = SprintBatchHydrator.extractReadPackSpecs(
      { ...readRes.data, file_specs: norm.specs },
      { injector: this.injector || null, compactionGuard: this.compactionGuard || null }
    );
    SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "done", "READ");
    discoverySections.push(String(norm.replyText || "").trim() || "### [READ] Workspace File Results (0 bytes)");
    return true;
  }

  async _executeDiscoveryProbesStep(probeBlocks, turns, seedGear, effMaxTurns, discoverySections) {
    const primaryProbeBlock = probeBlocks[probeBlocks.length - 1];
    const deferred = this._deferredStage0Read;
    this._deferredStage0Read = null;
    const turnBlocks = Array.isArray(turns) && turns.length > 0 ? turns[turns.length - 1]?.captureBlocks || probeBlocks : probeBlocks;
    const fallbackDisc = SprintDiscoveryCoalescer.collectTurnDiscovery(turnBlocks);
    const readBlocks = deferred ? deferred.readBlocks : (discoverySections.length === 0 ? fallbackDisc.readBlocks : []);
    const readPaths = deferred ? deferred.readPaths : (discoverySections.length === 0 ? fallbackDisc.readPaths : []);
    const turnNum = SprintDiscoveryCoalescer.resolveTurnNumber([...readBlocks, ...probeBlocks], turns, this.state.discoveryTurnCount + 1);
    const nextProbeRound = this.state.discoveryTurnCount + 1;

    SprintDiscoveryCoalescer.markBlocksEvaluated(this, readBlocks, probeBlocks);
    SprintExecutionGatekeeper.stampDiscoveryBlocks(this, probeBlocks, "running", "PROBE");
    if (typeof this.bridge?.runProbe !== "function") {
      this.state.pendingBlockId = primaryProbeBlock.blockId || null;
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, probeBlocks, "error", "PROBE", "⚠️ /probe unavailable");
      this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, "hodo bridge /probe unavailable during discovery.");
      this.onNotify(this.state.statusDetail, true);
      return { handled: true, nextStep: null };
    }

    const coalRes = await SprintDiscoveryCoalescer.executeCoalescedProbe(this, {
      probeBlocks, readBlocks, readPaths, gear: seedGear,
      probeRound: nextProbeRound, maxRounds: Math.max(1, effMaxTurns), turnNumber: turnNum,
      extractProbeFn: SprintController._extractProbeTaggedBlocks,
    });
    if (coalRes.ok) {
      this._pendingDiscoveryFileSpecs = coalRes.fileSpecs;
      if (readBlocks.length > 0) SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "done", "READ");
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, probeBlocks, "done", "PROBE");
      if (coalRes.formattedBody) discoverySections.push(coalRes.formattedBody);
      return { handled: true, nextStep: undefined };
    }

    const probeRes = coalRes.probeRes;
    if (probeRes?.status === 422 && probeRes.data?.requires_interaction) {
      const steps = Array.isArray(probeRes.data.parsed?.steps) ? probeRes.data.parsed.steps : [];
      const tier = String(probeRes.data.overall_tier || "APPROVAL_REQUIRED");
      const hasAsk = tier === "ASK_REQUIRED" || steps.some((s) => String(s?.kind || "").toUpperCase() === "ASK");
      const isCat = tier.startsWith("CATASTROPHIC") || steps.some((s) => String(s?.tier || "").startsWith("CATASTROPHIC"));
      if (!hasAsk && !isCat && !this.state.discoveryBounceUsed) {
        this.state.discoveryBounceUsed = true;
        const bp = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(this.state.seedManifest, {
          outboundKind: "discovery_probe_bounce", activeModel: this.state.activeModel, neonQuotaExhausted: this.state.neonQuotaExhausted,
        });
        if (bp.switchToNeonBlueprint) Object.assign(this.state, { baselineModel: bp.baselineModel, fromDiscoveryBlueprint: true });
        SprintExecutionGatekeeper.stampDiscoveryBlocks(this, probeBlocks, "error", "PROBE", "↩️ Auto-bounced 422 [PROBE] syntax snag (1/1)");
        const snagged = steps.filter((s) => String(s?.kind || "").toUpperCase() === "CMD" && s?.tier !== "AUTO_SAFE").map((s) => "  - `cmd: " + s.raw + "`").join("\n");
        const bounceSec = [
          "### `[PROBE]` Auto-Bounce Notice (`1/1` — Non-Allowlisted or Piped Shell Syntax)",
          "One or more `[PROBE]` commands required manual approval and were **not** executed:",
          snagged || "  - `(non-allowlisted cmd step)`", "",
          "- **Action Required:** Use `[READ] ... [/READ]` (`<= 12` paths) or strictly **single-command, pipe-free** allowlisted `[PROBE]` steps — or emit `[SPRINT]` now.",
        ].join("\n");
        const rawBounce = this._renderTemplate("sprint_discovery_followup", {
          GEAR: bp.gear, DISCOVERY_ROUND: nextProbeRound, MAX_DISCOVERY_TURNS: effMaxTurns,
          REMAINING_DISCOVERY_TURNS: Math.max(1, effMaxTurns - this.state.discoveryTurnCount),
          DISCOVERY_RESULTS: discoverySections.length > 0 ? [...discoverySections, bounceSec].join("\n\n") : bounceSec,
          FINAL_DISCOVERY_DIRECTIVE: "- Re-issue clean `[READ]` / pipe-free `[PROBE]` steps if needed, or emit `[SPRINT] ... [/SPRINT]` directly.",
        });
        const bouncePrompt = bp.switchToNeonBlueprint ? ModelTierExecutionHelper.applySlashHeaderToPrompt(rawBounce, bp.model, bp.gear) : rawBounce;
        this._persistState();
        this.onNotify("↩️ Auto-bounced 422 [PROBE] syntax snag (1/1) — requesting [READ] or pipe-free cmd…", false);
        return { handled: true, nextStep: { type: "SEND_OUTBOUND", gear: bp.gear, tier: bp.tier, model: bp.model, allowFamilySwitch: bp.allowFamilySwitch, prompt: bouncePrompt, fileSpecs: [], outboundKind: "discovery_probe_bounce" } };
      }
      await this.probeController?.evaluateAutoProbe?.(primaryProbeBlock, turns, this.onNotify, { autoSend: false, turnNumber: turnNum, readController: this.readController }).catch(() => {});
      this.state.pendingBlockId = primaryProbeBlock.blockId || null;
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, probeBlocks, "error", "PROBE", "⏸ Paused on discovery [PROBE] gate");
      this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, hasAsk ? "Paused on discovery [PROBE] ask: step — enter observation and click Run & Send." : "Paused on discovery [PROBE] approval gate — review command and click Run & Send.");
      this.onNotify(this.state.statusDetail, false);
      return { handled: true, nextStep: null };
    }
    const errMsg = probeRes?.data?.error || probeRes?.error || "bridge probe error";
    this.state.pendingBlockId = primaryProbeBlock.blockId || null;
    SprintExecutionGatekeeper.stampDiscoveryBlocks(this, probeBlocks, "error", "PROBE", `Probe paused: ${errMsg}`);
    this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, `Discovery [PROBE] paused: ${errMsg}`);
    this.onNotify(this.state.statusDetail, true);
    return { handled: true, nextStep: null };
  }

  _nudgeIfConsecutiveReads(promptText, turns, currentBlocks, effTurn, inDiscovery = false) {
    const scopeKey = `${this.state.plan?.sprint_id || this.state.seedManifest?.sprint_id || ""}::${inDiscovery ? "_disc" : (this.getCurrentBatch()?.id || "_final")}`;
    const prev = this.state.readStreak && typeof this.state.readStreak === "object" ? this.state.readStreak : null;
    const streak =
      prev && prev.scopeKey === scopeKey && Number(prev.lastTurn) === Number(effTurn) - 1
        ? (Number(prev.count) || 1) + 1
        : prev && prev.scopeKey === scopeKey && Number(prev.lastTurn) === Number(effTurn)
        ? Math.max(1, Number(prev.count) || 1)
        : 1;
    this.state.readStreak = { scopeKey, lastTurn: effTurn, count: streak };
    const domCount = SprintDiscoveryCoalescer.countConsecutiveReadTurns(turns, currentBlocks);
    return SprintDiscoveryCoalescer.appendReadConvergenceNudge(promptText, {
      consecutiveReads: Math.max(streak, domCount),
      inDiscovery,
    });
  }

  async _evaluateDiscoveryTurn(captureBlocks, turns, lastTurn) {
    const seed = this.state.seedManifest || {};
    const authId = SprintIdLock.resolveLockedId(this.state, seed?.authoritativeSprintId || seed?.sprint_id || "");
    const seedGear = SprintPlanReducer.normalizeGear(seed.gear, "HIGH") || "HIGH";
    const maxTurns = SprintPlanReducer.normalizeMaxDiscoveryTurns(this.state.maxDiscoveryTurns ?? seed.max_discovery_turns, GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS);
    const effMaxTurns = maxTurns !== null ? maxTurns : GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS;
    const bp = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(seed, {
      activeModel: this.state.activeModel, neonQuotaExhausted: this.state.neonQuotaExhausted,
    });
    const buildFollowupOut = (outboundKind, rawBody) => {
      if (bp.switchToNeonBlueprint) {
        Object.assign(this.state, { baselineModel: bp.baselineModel, activeModel: bp.activeModel, fromDiscoveryBlueprint: true });
      }
      this._persistState();
      const prompt = bp.switchToNeonBlueprint ? ModelTierExecutionHelper.applySlashHeaderToPrompt(rawBody, bp.model, bp.gear) : rawBody;
      return { type: "SEND_OUTBOUND", gear: bp.gear, tier: bp.tier, model: bp.model, allowFamilySwitch: bp.allowFamilySwitch, prompt, fileSpecs: [], outboundKind };
    };

    const sprintBlock = captureBlocks.find((b) => Boolean(b && b.hasSprintBlock));
    if (sprintBlock) {
      if (bp.switchToNeonBlueprint) Object.assign(this.state, { baselineModel: bp.baselineModel, fromDiscoveryBlueprint: true });
      return await this._lockDiscoveredSprintManifest(sprintBlock, seed, lastTurn);
    }

    if (captureBlocks.some((b) => Array.isArray(b.channels) && b.channels.includes("FILE"))) {
      this._setStatus(SprintController.STATUS.PAUSED, "Turn-0 discovery emitted [FILE:...] code before locking a [SPRINT] manifest — review turn.");
      this.onNotify(this.state.statusDetail, true);
      return null;
    }

    const readPaths = [];
    for (const blk of captureBlocks) {
      if (!blk?.hasReadBlock) continue;
      const fromBlk = Array.isArray(blk.readPaths) && blk.readPaths.length > 0 ? blk.readPaths : (blk.readPayloads || []).flatMap((raw) => GemxConfig.parseReadPaths(raw));
      for (const rp of fromBlk) {
        const norm = SprintPlanReducer.normalizeRelPath(rp);
        if (norm && !readPaths.includes(norm)) readPaths.push(norm);
      }
    }
    const probeBlocks = captureBlocks.filter((b) => b && (b.isProbeBlock || (Array.isArray(b.channels) && b.channels.includes("PROBE"))));
    const hasReadRequest = readPaths.length > 0 || captureBlocks.some((b) => Boolean(b && b.hasReadBlock));
    const hasProbeRequest = probeBlocks.length > 0;

    if (!hasReadRequest && !hasProbeRequest) {
      if (!this.state.finalDiscoveryPromptSent) {
        this.state.finalDiscoveryPromptSent = true;
        const nudgeRaw = SprintIdLock.stampDiscoveryPrompt(this._renderTemplate("sprint_discovery_followup", {
          GEAR: bp.gear, DISCOVERY_ROUND: this.state.discoveryTurnCount, MAX_DISCOVERY_TURNS: effMaxTurns, REMAINING_DISCOVERY_TURNS: 0,
          DISCOVERY_RESULTS: "No `[SPRINT]`, `[READ]`, or `[PROBE]` capture block was detected in the previous turn.",
          FINAL_DISCOVERY_DIRECTIVE: "- Emit the complete `[SPRINT] ... [/SPRINT]` JSON manifest inside **ONE column-0 5-backtick `text` block** on THIS turn (with zero `[FILE:...]` blocks).",
        }), authId);
        return buildFollowupOut("discovery_converge", nudgeRaw);
      }
      this._setStatus(SprintController.STATUS.PAUSED, "Discovery turn finished without [SPRINT], [READ], or [PROBE] — review turn.");
      this.onNotify(this.state.statusDetail, true);
      return null;
    }

    if (this.state.discoveryTurnCount >= effMaxTurns) {
      if (!this.state.finalDiscoveryPromptSent) {
        this.state.finalDiscoveryPromptSent = true;
        const capRaw = SprintIdLock.stampDiscoveryPrompt(this._renderTemplate("sprint_discovery_followup", {
          GEAR: bp.gear, DISCOVERY_ROUND: effMaxTurns, MAX_DISCOVERY_TURNS: effMaxTurns, REMAINING_DISCOVERY_TURNS: 0,
          DISCOVERY_RESULTS: `Discovery turn budget (\`${effMaxTurns}/${effMaxTurns}\`) is already exhausted; additional \`[READ]\` / \`[PROBE]\` requests were skipped.`,
          FINAL_DISCOVERY_DIRECTIVE: "- Discovery budget reached (`0` turns remaining): emit the complete `[SPRINT] ... [/SPRINT]` JSON manifest on THIS turn using the context already gathered.",
        }), authId);
        return buildFollowupOut("discovery_cap_converge", capRaw);
      }
      this._setStatus(SprintController.STATUS.PAUSED, `Discovery turn cap (${effMaxTurns}/${effMaxTurns}) reached without a [SPRINT] manifest — review turn.`);
      this.onNotify(this.state.statusDetail, true);
      return null;
    }

    const discoverySections = [];
    if (hasReadRequest && !(await this._executeDiscoveryReadsStep(captureBlocks, readPaths, discoverySections))) return null;
    if (hasProbeRequest) {
      const pOut = await this._executeDiscoveryProbesStep(probeBlocks, turns, seedGear, effMaxTurns, discoverySections);
      if (pOut.nextStep !== undefined) return pOut.nextStep;
    }

    this.state.discoveryTurnCount += 1;
    const completedRound = this.state.discoveryTurnCount, remainingTurns = Math.max(0, effMaxTurns - completedRound);
    if (remainingTurns === 0) this.state.finalDiscoveryPromptSent = true;
    const finalDirective = remainingTurns === 0
      ? "- **FINAL DISCOVERY ROUND COMPLETE (`0` turns remaining):** Do NOT emit any further `[READ]` or `[PROBE]` blocks. Emit the complete `[SPRINT] ... [/SPRINT]` JSON manifest on THIS turn."
      : `- You have \`${remainingTurns}\` discovery turn(s) remaining. If all seams are verified, emit \`[SPRINT] ... [/SPRINT]\` now; otherwise issue at most one final targeted \`[READ]\` or pipe-free \`[PROBE]\` block.`;

    const rawFollowup = SprintIdLock.stampDiscoveryPrompt(this._renderTemplate("sprint_discovery_followup", {
      GEAR: bp.gear, DISCOVERY_ROUND: completedRound, MAX_DISCOVERY_TURNS: effMaxTurns,
      REMAINING_DISCOVERY_TURNS: remainingTurns, DISCOVERY_RESULTS: discoverySections.join("\n\n"),
      FINAL_DISCOVERY_DIRECTIVE: finalDirective,
    }), authId);
    const effTurn = SprintDiscoveryCoalescer.resolveTurnNumber(captureBlocks, turns, completedRound);
    const followupBody = hasReadRequest ? this._nudgeIfConsecutiveReads(rawFollowup, turns, captureBlocks, effTurn, true) : rawFollowup;
    this.onNotify(`🔎 Discovery ${completedRound}/${effMaxTurns} complete — sending results…`, false);
    return buildFollowupOut("discovery_followup", followupBody);
  }

  _recordAppliedBlockIds(blocks = [], turnNumber = 0, countsSummary = "") {
    const list = Array.isArray(blocks) ? blocks : [blocks];
    for (const blk of list) {
      const bid = typeof blk === "string" ? blk : blk && blk.blockId;
      if (bid) this.appliedBlockIds.add(bid);
    }
    if (countsSummary) {
      SprintExecutionGatekeeper.recordBatchAppliedBlocks(this, list, countsSummary);
      if (countsSummary !== "0 changes") SprintExecutionGatekeeper._recordDiskWriteDigestUpdates(this, null, true);
    }
    this.state.appliedBlockIds = Array.from(this.appliedBlockIds).slice(-250);
    SprintExecutionGatekeeper._recordProcessedTurnWatermark(this, turnNumber, list);
    this._persistState();
  }

  _hasBlockApplied(blockId) {
    return Boolean(blockId && (this.appliedBlockIds.has(blockId) || (this.state.appliedBlockIds || []).includes(blockId)));
  }

  static _formatIngestCountsSummary(counts = {}) {
    const cnts = counts || {};
    const parts = ["FILE", "PATCH", "RFQ", "SPRINT_UPDATE", "TODO", "ADD", "REM", "JSON"]
      .filter((k) => cnts[k] > 0)
      .map((k) => `${cnts[k]} ${k}`);
    return parts.join(", ") || "0 changes";
  }

  async _evaluateMidBatchReadOrProbe(captureBlocks, turns, turnNum) {
    const hasWrite = captureBlocks.some((b) => Array.isArray(b?.channels) && (b.channels.includes("FILE") || b.channels.includes("PATCH")));
    if (hasWrite) return { matched: false, nextStep: null };
    const inRepair = Boolean(this.state.inTestRepair || this.state.inQuarantineRepair), yoloOwned = SprintDiscoveryCoalescer.ownsYoloTab(this, turns);
    const subturnCap = inRepair ? Math.max(2, this.maxProbeSubturns) : this.maxProbeSubturns;
    const replyGear = inRepair ? (this.state.lastOutbound?.gear || "HIGH") : (this.getCurrentBatch()?.gear || "MED");
    const effTurn = SprintDiscoveryCoalescer.resolveTurnNumber(captureBlocks, turns, turnNum || 1);
    const { readBlocks, probeBlocks, readPaths } = SprintDiscoveryCoalescer.collectTurnDiscovery(captureBlocks.filter((b) => b && !this._hasBlockApplied(b.blockId)));
    const readCap = yoloOwned ? Math.max(2, subturnCap) : subturnCap;
    if (probeBlocks.length > 0 || readBlocks.length > 0) {
      SprintSettlementRechecker.clearStalePreDiscoveryPending(this, captureBlocks);
      SprintRepairPromotionGuard.clearSubturnFailureSpecs(this);
    }
    if (probeBlocks.length > 0) {
      const probeBlock = probeBlocks[probeBlocks.length - 1], probeCap = readBlocks.length > 0 ? readCap : subturnCap;
      if (turnNum > 0) SprintExecutionGatekeeper._recordProcessedTurnWatermark(this, turnNum, captureBlocks);
      if (this.state.probeSubturnCount >= probeCap) {
        this.state.pendingBlockId = probeBlock.blockId;
        this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, `Probe cap (${probeCap}/${probeCap}) reached — click Run & Send on [PROBE] card to continue.`);
        return { matched: true, nextStep: null };
      }
      const nextProbeRound = this.state.probeSubturnCount + 1;
      SprintDiscoveryCoalescer.markBlocksEvaluated(this, readBlocks, []);
      if (readBlocks.length > 0) SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "running", "READ");
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, [probeBlock], "running", "PROBE");
      if (this.probeController) {
        this._lastProbeSentBaseline = null;
        const probeRes = await this.probeController.evaluateAutoProbe(probeBlock, turns, this.onNotify, {
          autoSend: true, gearTag: "[HIGH]", probeRound: nextProbeRound, maxRounds: probeCap,
          turnNumber: effTurn, readFiles: readPaths, readController: this.readController,
          onAutoSendReply: (formattedReply, gearTag, specs) =>
            this._sendProbeReplyDuringSprint(readBlocks.length > 0 ? this._nudgeIfConsecutiveReads(formattedReply, turns, captureBlocks, effTurn, false) : formattedReply, gearTag, specs),
        });
        if (probeRes?.autoSent && this._lastProbeSentBaseline) {
          this._recordAppliedBlockIds([...readBlocks, ...probeBlocks], effTurn);
          if (readBlocks.length > 0) SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "done", "READ");
          SprintExecutionGatekeeper.stampDiscoveryBlocks(this, [probeBlock], "done", "PROBE");
          Object.assign(this.state, { probeSubturnCount: nextProbeRound, pendingBlockId: null });
          this._persistState();
          return { matched: true, nextStep: { type: "WAIT_STREAM", baseline: this._lastProbeSentBaseline, outboundCtx: this.state.lastOutbound } };
        }
        if (this.state.pendingOutbound || probeRes?.quotaDowngraded) return { matched: true, nextStep: null };
        this.state.pendingBlockId = probeBlock.blockId;
        const pauseErr = probeRes?.error || "awaiting approval";
        SprintExecutionGatekeeper.stampDiscoveryBlocks(this, [probeBlock], "error", "PROBE", probeRes?.awaitingInput ? "⏸ Paused on [PROBE] input/approval" : `Probe paused: ${pauseErr}`);
        this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, probeRes?.awaitingInput ? "Paused on [PROBE] — review command / enter observation and click Run & Send." : `Probe paused: ${pauseErr}`);
        return { matched: true, nextStep: null };
      }
      if (typeof this.bridge?.runProbe === "function") {
        const coalRes = await SprintDiscoveryCoalescer.executeCoalescedProbe(this, {
          probeBlocks, readBlocks, readPaths, gear: replyGear, probeRound: nextProbeRound, maxRounds: probeCap,
          turnNumber: effTurn, extractProbeFn: SprintController._extractProbeTaggedBlocks,
        });
        if (coalRes.ok && coalRes.formattedBody) {
          this._recordAppliedBlockIds([...readBlocks, ...probeBlocks], effTurn);
          if (readBlocks.length > 0) SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "done", "READ");
          SprintExecutionGatekeeper.stampDiscoveryBlocks(this, [probeBlock], "done", "PROBE");
          Object.assign(this.state, { probeSubturnCount: nextProbeRound, pendingBlockId: null });
          const basePrompt = `[${replyGear}]\n${coalRes.formattedBody}`;
          const prompt = readBlocks.length > 0 ? this._nudgeIfConsecutiveReads(basePrompt, turns, captureBlocks, effTurn, false) : basePrompt;
          this._persistState();
          return { matched: true, nextStep: { type: "SEND_OUTBOUND", gear: replyGear, fileSpecs: coalRes.fileSpecs, outboundKind: inRepair ? "repair_probe_reply" : "probe_reply", prompt } };
        }
        this.state.pendingBlockId = probeBlock.blockId;
        SprintExecutionGatekeeper.stampDiscoveryBlocks(this, [probeBlock], "error", "PROBE", coalRes.probeRes?.error || "⏸ Paused on [PROBE] gate");
        this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, coalRes.probeRes?.data?.requires_interaction ? "Paused on [PROBE] approval gate — review command and click Run & Send." : `Probe paused: ${coalRes.probeRes?.error || "bridge probe error"}`);
        return { matched: true, nextStep: null };
      }
      this.state.pendingBlockId = probeBlock.blockId;
      this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, "ProbeCardController unavailable — run probe manually.");
      return { matched: true, nextStep: null };
    }
    if (readBlocks.length > 0 && typeof this.bridge?.readFiles === "function") {
      if (turnNum > 0) SprintExecutionGatekeeper._recordProcessedTurnWatermark(this, turnNum, captureBlocks);
      if (this.state.probeSubturnCount >= readCap) {
        this._setStatus(SprintController.STATUS.PAUSED, `[READ] sub-turn cap (${readCap}) reached during batch — review turn.`);
        return { matched: true, nextStep: null };
      }
      SprintDiscoveryCoalescer.markBlocksEvaluated(this, readBlocks, []);
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "running", "READ");
      const prov = SprintExecutionGatekeeper.resolveBridgeProvenance(this);
      const rRes = await this.bridge.readFiles({ files: readPaths, turnNumber: effTurn, ...prov });
      if (rRes?.ok && rRes.data?.formatted_reply) {
        const norm = SprintDiscoveryCoalescer.normalizeAndCoalesceSpecs(rRes.data.file_specs || [], rRes.data.formatted_reply, effTurn, prov.chatScope || this.pathScopeGetter());
        const readSpecs = SprintBatchHydrator.extractReadPackSpecs({ ...rRes.data, file_specs: norm.specs }, { injector: this.injector || null, compactionGuard: this.compactionGuard || null });
        this.readController?._recordStagedTurnSpecs?.(readBlocks[readBlocks.length - 1], readSpecs, norm.replyText, false, { ...SprintExecutionGatekeeper._syncReadScope(this), targetTurnNumber: effTurn + 1 });
        this._recordAppliedBlockIds(readBlocks, effTurn);
        SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "done", "READ");
        this.state.probeSubturnCount += 1;
        const basePrompt = `[${replyGear}]\n${SprintController._stripLeadingGearHeader(norm.replyText)}\n\nNow emit the complete [FILE:...] or [PATCH:...] payload(s) for this turn inside one 5-backtick text block.`;
        const prompt = this._nudgeIfConsecutiveReads(basePrompt, turns, captureBlocks, effTurn, false);
        this._persistState();
        return { matched: true, nextStep: { type: "SEND_OUTBOUND", gear: replyGear, fileSpecs: readSpecs, outboundKind: inRepair ? "repair_read_reply" : "batch_read_reply", prompt } };
      }
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "error", "READ", rRes?.error || "Read failed");
      this._setStatus(SprintController.STATUS.PAUSED, `[READ] failed: ${rRes?.error || "Read failed"}`);
      return { matched: true, nextStep: null };
    }
    return { matched: false, nextStep: null };
  }

  async _handleIngestErrorOrQuarantine(ingRes, actionableBlocks, primaryBlock) {
    return await QuarantineRepairController.handleSprintIngestFailure(this, ingRes, actionableBlocks, primaryBlock);
  }

  async _evaluateSettledTurn(poll, _outboundCtx) {
    if (this.state.status === SprintController.STATUS.WARMING_TAB) {
      this.onRefreshDom?.();
      const wu = await WarmupHandshakeHelper.handleWarmingTabSettledTurn(this, poll);
      return wu.nextStep ? { type: "SEND_OUTBOUND", ...wu.nextStep } : null;
    }
    if (!this.hasPlanOrSeed()) { this._setStatus(SprintController.STATUS.IDLE, ""); return null; }
    const coordCls = await this._resolveCoordinatorClass();
    const inRepair = Boolean(this.state.inFinalAllGate || this.state.inTestRepair || this.state.inQuarantineRepair || this.state.in422QuarantineRepair);
    let snap = await coordCls.inspectSettledTurnWithRecheck(this, poll);
    if (inRepair && !snap.stabilized && !snap.foundModeB) snap = await SprintSettlementRechecker.stabilizeSettledRepairTurn(this, poll, { snapshot: snap, forceStabilize: true });
    let { turns, lastTurn, turnNum, captureBlocks } = snap, visText = (lastTurn && lastTurn.rawVisibleText) || "";
    if (poll?.hardStopDetected || HARD_STOP_TEXT_RE.test(visText)) {
      const effortRetry = await SprintExecutionGatekeeper._maybeAutoRetryEffortHardStop(this, poll, lastTurn, _outboundCtx);
      if (effortRetry.isEffortHardStop && !effortRetry.exhausted && effortRetry.nextStep) return effortRetry.nextStep;
      this._setStatus(SprintController.STATUS.HALTED_HARD_STOP, "Halted on HARD STOP refusal — verify Gemini thinking effort & context, then click Resume.");
      this.onNotify(this.state.statusDetail, true); return null;
    }
    if (lastTurn?.telemetry?.compacted) {
      this._setStatus(SprintController.STATUS.PAUSED_CONTEXT_GATE, "Context compaction detected! Spawn a fresh chat to continue the sprint safely.");
      this.onNotify(this.state.statusDetail, true); return null;
    }
    const inDiscovery = this.hasSeed() && !this.hasPlan();
    const hasReadyModeB = captureBlocks.some((b) => b.allTagsClosed !== false && !this._hasBlockApplied(b.blockId) && (inDiscovery || !b.isSprintOnlyBlock));
    if (!hasReadyModeB && !snap.stabilized) {
      ({ turns, lastTurn, turnNum, captureBlocks } = inRepair ? await SprintSettlementRechecker.stabilizeSettledRepairTurn(this, poll, { forceStabilize: true }) : await SprintSettlementRechecker.settleTurnBeforeErrorOrIncomplete(this, poll));
      visText = (lastTurn && lastTurn.rawVisibleText) || "";
    }
    const hasClosedCaptureBlock = captureBlocks.some((b) => b.allTagsClosed !== false);
    if (hasClosedCaptureBlock) {
      SprintSettlementRechecker.clearStalePreDiscoveryPending(this, captureBlocks);
      StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ ctrl: this, turn: lastTurn, turns, trigger: "dom_mount", autoResumeYolo: false });
    }
    const verdict = lastTurn ? lastTurn.failureVerdict : null;
    const benignVerdict = hasClosedCaptureBlock && (verdict?.reasonCode === "MISSING_TELEMETRY_FOOTER" || verdict?.reasonCode === "MISSING_ACTION_BAR");
    const hasPollStreamErr = Boolean((!hasClosedCaptureBlock || lastTurn?.explicitErrorText) && poll && (poll.inlineErrorDetected || poll.streamErrorDetected || poll.activeErrorTexts?.length));
    if (Boolean(verdict?.isFailed && !benignVerdict) || hasPollStreamErr) return this._buildStreamRetryNextStep(verdict?.reasonLabel || poll?.activeErrorTexts?.[0] || "stream interruption", poll, lastTurn);
    this._markSettledTurnSpecsCommitted(turnNum);
    Object.assign(this.state, { streamRetryCount: 0, hardStopRetryCount: 0 });
    this._persistState();
    if (inDiscovery) {
      if (turnNum > 0) this.state.lastProcessedTurnNumber = turnNum;
      return await this._evaluateDiscoveryTurn(captureBlocks, turns, lastTurn);
    }
    const midSub = await this._evaluateMidBatchReadOrProbe(captureBlocks, turns, turnNum);
    if (midSub.matched) return midSub.nextStep;
    const actionableBlocks = captureBlocks.filter((b) => !b.isSprintOnlyBlock && !b.isReadOnlyDiscoveryBlock && !this._hasBlockApplied(b.blockId));
    if (actionableBlocks.length === 0) {
      if (turnNum > 0) this.state.lastProcessedTurnNumber = turnNum;
      if (inRepair) {
        this._setStatus(SprintController.STATUS.PAUSED, "No [FILE:...], [PATCH:...], [READ], or [PROBE] block emitted during repair — review turn.");
        this.onNotify?.(this.state.statusDetail, true); return null;
      }
      return this._handleIncompleteBatchFiles();
    }
    if (!SprintExecutionGatekeeper._authorizeRepairWriteTargets(this, actionableBlocks).ok) return null;
    const primaryBlock = actionableBlocks[actionableBlocks.length - 1];
    const combinedRawBody = actionableBlocks.map((b) => SprintController._stripOuterCaptureFence(b.rawText || "")).filter(Boolean).join("\n\n");
    const allPaths = actionableBlocks.flatMap((b) => [...(b.filePaths || []), ...(b.patchPaths || [])]);
    const wrappedCapture = FIVE_TICKS + "text\n" + combinedRawBody + "\n" + FIVE_TICKS + "\n";
    const cbToken = SprintExecutionGatekeeper._captureBatchCallbackToken(this);
    this._setStatus(SprintController.STATUS.APPLYING, `Applying Batch ${cbToken.batchId || "final"} via hodo…`);
    for (const blk of actionableBlocks) this.onBlockStateUpdate?.(blk.blockId, { busy: true, badgeText: "⏳ Auto-Sprint applying via hodo…", badgeTone: "info" });
    const ingRes = await this.bridge.ingestCapture(wrappedCapture, {
      sourceLabel: `gemx-sprint-${cbToken.batchId || "batch"}-t${turnNum || 1}`,
      baseHashes: this.getLedger()?.activeBaseHashes || null, forceOverwrite: false, allowHighRisk: false,
      authorizedControlPlaneFiles: this.state.plan?.authorizedControlPlaneFiles || null,
      mergeQuarantine: Boolean(this.state.inQuarantineRepair), syncCommonTargets: this._computeSyncCommonTargets(allPaths),
      runTests: false, ...(cbToken.batchId ? { batchId: cbToken.batchId } : {}), ...SprintExecutionGatekeeper.resolveBridgeProvenance(this),
    });
    if (!SprintExecutionGatekeeper._isBatchCallbackTokenValid(this, cbToken, ingRes)) return null;
    if (!ingRes.ok || !ingRes.data || (ingRes.status && ingRes.status !== 200)) return await this._handleIngestErrorOrQuarantine(ingRes, actionableBlocks, primaryBlock);
    SprintRecoveryCleaner.recordAndCheckTestWatermark(this.state, ingRes.data, { kind: "ingest" });
    if (!SprintExecutionGatekeeper._verifyRepairPromotionOrPause(this, ingRes.data, actionableBlocks).ok) return null;
    const summaryTxt = SprintController._formatIngestCountsSummary(ingRes.data.counts);
    this._recordAppliedBlockIds(actionableBlocks, turnNum, summaryTxt);
    if (ingRes.data.updated_sha12) this.injector?.recordAppliedHashes?.(ingRes.data.updated_sha12);
    for (const blk of actionableBlocks) {
      this.onBlockStateUpdate?.(blk.blockId, { busy: false, conflict: false, highRiskBlocked: false, quarantined: false, quarantineInfo: null, quarantineErrors: [], pendingSource: null, badgeText: `✅ Sprint Applied (${summaryTxt})`, badgeTone: "ok" });
    }
    QuarantineRepairController.resetControllerQuarantineState(this);
    if (this.state.inFinalAllGate && !ingRes.data.has_incomplete_parts && !(ingRes.data.sprint_updates?.length > 0)) {
      this._persistState(); return await this._runStage4FinalAllGate();
    }
    return { type: "CONTINUE_AFTER_INGEST", block: primaryBlock, ingestData: ingRes.data };
  }

  async _continueAfterVerifiedIngest(block, ingestData) {
    const d = ingestData || {};
    SprintRecoveryCleaner.recordAndCheckTestWatermark(this.state, d, { kind: "ingest" });
    Object.assign(this.state, { inQuarantineRepair: false, syntaxRepairAttempts: 0, pendingBlockId: null });
    if (d.updated_sha12 && typeof this.injector?.recordAppliedHashes === "function") {
      this.injector.recordAppliedHashes(d.updated_sha12);
    }
    await this.onPollBridgeStatus(true);

    const rawUpdates =
      Array.isArray(d.sprint_updates) && d.sprint_updates.length > 0
        ? d.sprint_updates
        : block && Array.isArray(block.sprintUpdatePayloads) ? block.sprintUpdatePayloads : [];

    for (const upd of rawUpdates) {
      const uRes = SprintExecutionGatekeeper._applySingleUpdateIdempotent(this.state.plan, upd, this.state);
      if (!uRes.ok) {
        this._setStatus(SprintController.STATUS.PAUSED, `[SPRINT_UPDATE] rejected: ${uRes.error}`);
        this.onNotify(this.state.statusDetail, true);
        return null;
      }
      this.state.plan = uRes.plan;
      const updObj = typeof upd === "string" ? SprintPlanReducer.validateUpdate(upd).update : upd;
      if (this.state.plan?.sprint_id && updObj && typeof updObj === "object") {
        await this._syncServerLedger({ op: "apply_update", sprintId: this.state.plan.sprint_id, update: updObj });
      }
    }
    SprintExecutionGatekeeper._bindReadControllerScope(this);

    const verifiedSet = new Set((this.state.verifiedBatchFiles || []).map((p) => SprintPlanReducer.normalizeRelPath(p)));
    for (const writtenRel of d.written_files || []) {
      const norm = SprintPlanReducer.normalizeRelPath(writtenRel);
      if (norm) verifiedSet.add(norm);
    }
    this.state.verifiedBatchFiles = Array.from(verifiedSet);
    this._persistState();

    if (d.has_incomplete_parts || (Array.isArray(d.pending_parts) && d.pending_parts.length > 0)) {
      return this._buildPartContinueStep(d, block);
    }
    if (this.state.inFinalAllGate) return { type: "RUN_FINAL_ALL_GATE" };

    const curBatch = this.getCurrentBatch();
    if (!curBatch) return (await SprintExecutionGatekeeper.resolveNullBatchFallback(this)).step;
    if (!SprintPlanReducer.evaluateBatchFiles(curBatch, this.state.verifiedBatchFiles).complete) {
      const rescued = await SprintSettlementRechecker.rescueIncompleteBatchBeforeDraft(this);
      return rescued.rescued ? rescued.nextStep : this._handleIncompleteBatchFiles();
    }

    this.state.missingFilesPromptCount = 0;
    this._persistState();
    const trFresh = d.test_result?.ran && !SprintExecutionGatekeeper._checkTestPayloadFresh(this, d, { forceTest: true, advance: Boolean(d.test_result.ok), clearFailed: Boolean(d.test_result.ok) }).stale;
    if (trFresh && d.test_result.ok && !this.state.inTestRepair) {
      SprintExecutionGatekeeper._dismissFailureToast(this, { ackServer: true });
      await this._syncServerLedger({ op: "record_test_result", sprintId: this.state.plan.sprint_id, batchId: curBatch.id, passed: true });
      return this._advanceAfterBatchPassed();
    }
    return { type: "RUN_BATCH_TESTS" };
  }

  _handleIncompleteBatchFiles() {
    return SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(this);
  }

  _collectBatchTestProjects(batch) {
    const projects = [], allowed = Array.isArray(this.state?.plan?.target_projects) ? this.state.plan.target_projects.filter(Boolean) : [];
    const exp = (batch?.expected_files || []).map((r) => SprintPlanReducer.normalizeRelPath(r)), expSet = new Set(exp);
    const addProj = (p, keep = true) => { if (p && p !== "config" && !projects.includes(p) && (keep || allowed.length === 0 || allowed.includes(p))) projects.push(p); };
    for (const rawRel of [...exp, ...(this.state.verifiedBatchFiles || [])]) {
      const norm = SprintPlanReducer.normalizeRelPath(rawRel), isExp = expSet.has(norm);
      if (norm.startsWith("config/prompts/")) {
        if (allowed.length > 0 && !allowed.includes("compactorx")) allowed.forEach((p) => addProj(p, true));
        else addProj("compactorx", isExp);
      } else if (norm.includes("/")) addProj(norm.split("/", 1)[0], isExp);
      else if (norm) addProj("tasks", isExp);
    }
    return projects;
  }

  async _handleFailedTestGate(opts) {
    return await SprintExecutionGatekeeper.handleFailedTestGate(this, opts);
  }

  async _runPostBatchCorpusHook(curBatch) {
    const hookSlug = SprintArchetypeHelper.resolveBatchHook(curBatch, this.state.plan);
    if (!hookSlug) return { ok: true, skipped: true };
    const prov = SprintExecutionGatekeeper.resolveBridgeProvenance(this);
    const hookRes = await SprintArchetypeHelper.invokePostBatchHook(this.bridge, {
      post_batch_hook: hookSlug,
      sprint_id: this.state.plan?.sprint_id || "",
      batch_id: curBatch.id,
      kind: this.state.plan?.kind || "impl",
      expected_files: curBatch.expected_files,
      verified_files: this.state.verifiedBatchFiles || curBatch.expected_files,
      ...prov,
    });
    if (!hookRes.ok) {
      this._setStatus(SprintController.STATUS.PAUSED, `Corpus hook '${hookSlug}' failed on Batch ${curBatch.id}: ${hookRes.detail || "hook error"}`);
      this.onNotify(this.state.statusDetail, true);
      return { ok: false };
    }
    if (Array.isArray(hookRes.written_files) && hookRes.written_files.length > 0) {
      const ver = Array.isArray(this.state.verifiedBatchFiles) ? this.state.verifiedBatchFiles : [];
      for (const rel of hookRes.written_files) {
        const norm = SprintPlanReducer.normalizeRelPath(rel);
        if (norm && !ver.includes(norm)) ver.push(norm);
      }
      this.state.verifiedBatchFiles = ver;
    }
    if (hookRes.s_update) this.applyServerSprintUpdates([hookRes.s_update]);
    return hookRes;
  }

  async _runCurrentBatchTestsStep() {
    const curBatch = this.getCurrentBatch();
    if (!curBatch) return (await SprintExecutionGatekeeper.resolveNullBatchFallback(this)).step;
    const bypassCorpusTests = SprintArchetypeHelper.isPreSeededCorpusManifest(this.state.plan);
    if (!bypassCorpusTests && curBatch.run_tests !== false) {
      const targetProjects = this._collectBatchTestProjects(curBatch);
      if (targetProjects.length > 0) {
        const projJoined = targetProjects.join(", ");
        this._setStatus(SprintController.STATUS.TESTING, `Running Seatbelt tests for Batch ${curBatch.id} (${projJoined})…`);
        SprintExecutionGatekeeper.updateBatchTestBlockBadges(this, "running", targetProjects);
        SprintExecutionGatekeeper._snapshotPreTestDiskState(this, curBatch);
        const prov = SprintExecutionGatekeeper.resolveBridgeProvenance(this), cbToken = SprintExecutionGatekeeper._captureBatchCallbackToken(this);
        const changedFiles = SprintExecutionGatekeeper.collectBatchChangedFiles(this, curBatch);
        const testRes = await this.bridge.runTests({
          projects: targetProjects, allProjects: false, runStaticChecks: true, includeOutput: true,
          sprintId: this.state.plan?.sprint_id || null, batchId: curBatch.id,
          ...(changedFiles.length > 0 ? { changedFiles } : {}),
          ...prov,
        });
        if (!SprintExecutionGatekeeper._isBatchCallbackTokenValid(this, cbToken, testRes)) return null;
        const tr = testRes?.data?.test_result;
        if (!testRes || !testRes.ok || !tr) {
          SprintExecutionGatekeeper.updateBatchTestBlockBadges(this, "fail", targetProjects);
          this._setStatus(SprintController.STATUS.PAUSED, `Test runner error on Batch ${curBatch.id}: ${testRes?.error || "invalid /run-tests response"}`);
          this.onNotify(this.state.statusDetail, true);
          return null;
        }
        const receipt = SprintExecutionGatekeeper.verifyProjectTestReceipts(targetProjects, tr);
        if ((tr.ran && !tr.ok) || !receipt.ok) {
          if (SprintExecutionGatekeeper._checkTestPayloadFresh(this, testRes, { forceTest: true, rejectDuplicateFailure: true }).stale) return null;
          const failedList = receipt.failedProjects.length > 0 ? receipt.failedProjects : targetProjects;
          SprintExecutionGatekeeper.updateBatchTestBlockBadges(this, "fail", failedList);
          return await this._handleFailedTestGate({
            gateKind: "batch", gateLabel: `Batch ${curBatch.id} (${projJoined})`,
            batchId: curBatch.id, testResult: tr, extraFailedProjects: receipt.failedProjects,
          });
        }
        SprintExecutionGatekeeper._checkTestPayloadFresh(this, testRes, { forceTest: true, advance: true, clearFailed: true });
        SprintExecutionGatekeeper.updateBatchTestBlockBadges(this, "pass", targetProjects);
        SprintExecutionGatekeeper._dismissFailureToast(this, { ackServer: true });
      }
    }
    const hookStep = await this._runPostBatchCorpusHook(curBatch);
    if (!hookStep.ok) return null;
    if (this.state.plan) {
      await this._syncServerLedger({ op: "record_test_result", sprintId: this.state.plan.sprint_id, batchId: curBatch.id, passed: true });
    }
    return await this._advanceAfterBatchPassed();
  }

  async _advanceAfterBatchPassed() {
    const curBatch = this.getCurrentBatch();
    if (curBatch) { curBatch.status = "DONE"; if (!this.state.completedBatchIds.includes(curBatch.id)) this.state.completedBatchIds.push(curBatch.id); }
    const keepSingleLease = Boolean(this.state.singleTurnContextLease);
    const { hadPostLeaseRotation } = SprintHandoffRecoveryHelper.clearPostBatchLeaseState(this.state);
    if (!hadPostLeaseRotation && keepSingleLease) this.state.singleTurnContextLease = true;
    const skippedSet = new Set(this.state.skippedBatchIds || []);
    let nextIdx = (Number(this.state.plan.currentBatchIndex) || 0) + 1;
    while (nextIdx < this.state.plan.batches.length && skippedSet.has(this.state.plan.batches[nextIdx].id)) nextIdx += 1;
    const nextBatchId = nextIdx < this.state.plan.batches.length ? this.state.plan.batches[nextIdx].id : null;
    SprintExecutionGatekeeper.resetBatchGateProgress(this.state, nextBatchId);
    if (nextIdx < this.state.plan.batches.length) {
      this.state.plan.currentBatchIndex = nextIdx;
      this.state.batchStartedAtEpoch = this._wallEpochMs();
      SprintExecutionGatekeeper._syncReadScope(this, nextBatchId || "");
      this._persistState();
      this._syncServerLedger({ op: "capture_baseline", sprintId: this.state.plan.sprint_id, batchIndex: nextIdx });
      this.onRefreshDom();
      if (hadPostLeaseRotation) {
        this.state.rotateAfterBatchPass = true;
        await SprintContextGate.maybeAutoHandoffBeforeRepair(this, { prefixNote: curBatch ? `Batch ${curBatch.id} PASS` : "", isBatchBoundary: true, outboundKind: "batch_step" });
        SprintHandoffRecoveryHelper.clearPostBatchLeaseState(this.state);
        this._persistState();
        return null;
      }
      if (!this.state.singleTurnContextLease && this._isOverContextGate()) { this._pauseAtContextGate(curBatch ? `Batch ${curBatch.id} PASS` : "", null); return null; }
      return { type: "SEND_BATCH_STEP" };
    }
    return await this._runStage4FinalAllGate();
  }

  async _runStage4FinalAllGate(runScopedCtrl = this) {
    const target = runScopedCtrl || this;
    if (SprintArchetypeHelper.isPreSeededCorpusManifest(target.state?.plan)) {
      target.state.inFinalAllGate = true;
      const manualActions = target.getManualActions?.() || [];
      if (typeof target.bridge?.completeSprint === "function" && target.state.plan) {
        try {
          const cRes = await target.bridge.completeSprint({
            sprintId: target.state.plan.sprint_id, title: target.state.plan.title,
            manualActions, completedBatches: target.state.completedBatchIds,
          });
          if (cRes?.ok && cRes.data?.rel_path) target.state.completedActionsRelPath = cRes.data.rel_path;
        } catch (_) {}
      }
      if (manualActions.length > 0 && (target.enableStage4ManualGate || target.onOpenSprintDrawer || target.runtimeCoordinator)) {
        target._setStatus(SprintController.STATUS.AWAITING_MANUAL_ACTIONS, `Corpus sprint '${target.state.plan.title}' complete — verify ${manualActions.length} host action(s) in Sprint Drawer.`);
        target.onOpenSprintDrawer?.();
        target.onNotify?.(target.state.statusDetail, false);
        return null;
      }
      await target.completeManualActionsGate(`Corpus sprint '${target.state.plan.title}' completed (code test gates bypassed).`);
      return null;
    }
    return await SprintExecutionGatekeeper.runStage4FinalAllGate(target);
  }

  /** Marks post-sprint host actions verified, updates SprintStateLedger, and completes the sprint. */
  async completeManualActionsGate(reason = "Host actions verified.") {
    const guard = SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(this);
    if (!guard.ok) return { ok: false, blocked: true, incomplete: guard.incomplete, status: this.state.status };
    this.state.inFinalAllGate = false;
    this.state.pendingOutbound = null;
    if (this.state.plan?.sprint_id) {
      await this._syncServerLedger({
        op: "complete",
        sprintId: this.state.plan.sprint_id,
      });
    }
    if (typeof this.bridge?.releaseLeases === "function") {
      Promise.resolve(this.bridge.releaseLeases({ reason: "sprint_completed" })).catch(() => {});
    }
    this._setStatus(SprintController.STATUS.COMPLETED, reason || "Host actions verified.");
    this._syncHeartbeatRegistration(false);
    this.onNotify(this.state.statusDetail, false);
    return { ok: true, status: SprintController.STATUS.COMPLETED };
  }

  async _runFinalWorkspaceGateStep(runScopedCtrl = this) {
    return await this._runStage4FinalAllGate(runScopedCtrl || this);
  }

  async _maybeEvaluateCombinedBatchReadAndProbe() {
    if (!this.hasPlan()) return undefined;
    this.onRefreshDom();
    const turns = this.getTurns() || [], lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
    if (!SprintExecutionGatekeeper._isLatestSettledTurnEligible(this, turns)) return undefined;

    const blocks = Array.isArray(lastTurn.captureBlocks) ? lastTurn.captureBlocks : [];
    const hasWrite = blocks.some((b) => b && (b.channels?.includes("FILE") || b.channels?.includes("PATCH") || b.hasSprintUpdateBlock));
    const { readBlocks, probeBlocks, readPaths } = SprintDiscoveryCoalescer.collectTurnDiscovery(blocks);
    if (readPaths.length === 0 || probeBlocks.length === 0 || hasWrite) return undefined;
    if ([...readBlocks, ...probeBlocks].every((b) => this._hasBlockApplied(b?.blockId))) return undefined;

    const inRepair = Boolean(this.state.inTestRepair || this.state.inQuarantineRepair);
    const yoloOwned = SprintDiscoveryCoalescer.ownsYoloTab(this, turns);
    const effCap = inRepair || yoloOwned ? Math.max(2, this.maxProbeSubturns) : this.maxProbeSubturns;
    const turnNum = SprintDiscoveryCoalescer.resolveTurnNumber(blocks, turns, 1);
    this._markSettledTurnSpecsCommitted(turnNum);
    SprintTurnWatermarkGuard.recordProcessedTurn(this.state, lastTurn);
    if (this.state.probeSubturnCount >= effCap) {
      this._setStatus(SprintController.STATUS.PAUSED, `[READ]+[PROBE] sub-turn cap (${effCap}) reached — review turn.`);
      return null;
    }
    if (typeof this.bridge?.runProbe !== "function") {
      this.state.pendingBlockId = probeBlocks[probeBlocks.length - 1]?.blockId || null;
      this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, "Paused on combined [READ]+[PROBE] — /probe unavailable.");
      return null;
    }

    const curGear = (inRepair ? this.state.lastOutbound?.gear : null) || this.getCurrentBatch()?.gear || "HIGH";
    const primaryProbe = probeBlocks[probeBlocks.length - 1];
    SprintDiscoveryCoalescer.markBlocksEvaluated(this, readBlocks, probeBlocks);
    if (readBlocks.length > 0) SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "running", "READ");
    SprintExecutionGatekeeper.stampDiscoveryBlocks(this, probeBlocks, "running", "PROBE");

    const coalRes = await SprintDiscoveryCoalescer.executeCoalescedProbe(this, {
      probeBlocks, readBlocks, readPaths, gear: curGear,
      probeRound: this.state.probeSubturnCount + 1, maxRounds: effCap, turnNumber: turnNum,
      extractProbeFn: SprintController._extractProbeTaggedBlocks,
    });
    if (!coalRes.ok || !coalRes.formattedBody) {
      this.state.pendingBlockId = primaryProbe.blockId;
      SprintExecutionGatekeeper.stampDiscoveryBlocks(this, [primaryProbe], "error", "PROBE", "⏸ Paused on combined [READ]+[PROBE]");
      this._setStatus(SprintController.STATUS.PAUSED_PROBE_GATE, "Paused on combined [READ]+[PROBE] — review probe command and click Run & Send.");
      return null;
    }

    this._recordAppliedBlockIds([...readBlocks, ...probeBlocks], turnNum);
    if (readBlocks.length > 0) SprintExecutionGatekeeper.stampDiscoveryBlocks(this, readBlocks, "done", "READ");
    SprintExecutionGatekeeper.stampDiscoveryBlocks(this, probeBlocks, "done", "PROBE");
    this.state.probeSubturnCount += 1;
    const basePrompt = `[${curGear}]\n${coalRes.formattedBody}\n\nNow emit the complete [FILE:...] or [PATCH:...] payload(s) for this turn inside one 5-backtick text block.`;
    const prompt = this._nudgeIfConsecutiveReads(basePrompt, turns, blocks, turnNum, false);
    this._persistState();
    return { type: "SEND_OUTBOUND", gear: curGear, fileSpecs: coalRes.fileSpecs, outboundKind: inRepair ? "repair_read_probe_reply" : "batch_read_probe_reply", prompt };
  }

  async _handleSendBatchLoopStep(runCtrl, runId) {
    const midDisc = await SprintExecutionGatekeeper._interceptMidBatchDiscoveryBeforeStage(this);
    if (midDisc?.matched) return midDisc.nextStep;
    const curB = this.getCurrentBatch();
    if (!curB) return (await SprintExecutionGatekeeper.resolveNullBatchFallback(runCtrl)).step;
    if (this.state.plan) {
      await runCtrl._syncServerLedger({ op: "capture_baseline", sprintId: this.state.plan.sprint_id, batchIndex: this.state.plan.currentBatchIndex, forceReset: false });
      if (!this._isLoopRunActive(runId)) return null;
    }
    const recBeforeBatch = await runCtrl._reconcileCurrentBatchWithDisk();
    if (!this._isLoopRunActive(runId)) return null;
    if (recBeforeBatch.allBatchesComplete) { this._awaitingInitialStageCommit = false; return { type: "RUN_FINAL_ALL_GATE" }; }
    if (recBeforeBatch.allVerified) {
      this._awaitingInitialStageCommit = false;
      Object.assign(this.state, { pendingOutbound: null, missingFilesPromptCount: 0 });
      this._persistState();
      return { type: "RUN_BATCH_TESTS" };
    }
    if (recBeforeBatch.hasIncompleteParts && recBeforeBatch.pendingParts.length > 0) return this._buildPartContinueStep(recBeforeBatch.data, null);
    if (!this.state.singleTurnContextLease && this._isOverContextGate()) {
      this._awaitingInitialStageCommit = false;
      this._pauseAtContextGate("", null);
      return null;
    }
    const rawBatchSpec = this._buildCurrentBatchStepSpec();
    const paced = await SprintQuotaPacer.evaluatePreStageStep(this, rawBatchSpec, { batch: curB, savePendingOnPause: false });
    if (paced.paused || !this._isLoopRunActive(runId)) return null;
    const needsHyd = SprintPlanLedgerSync.needsBatchHydration(this.state.plan, curB, SprintContextGate.hasExplicitDataOnlyContextBypass(this.state.plan));
    const batchSpec = needsHyd ? await SprintExecutionGatekeeper._hydrateBatchStepSpec(this, paced.stepSpec) : paced.stepSpec;
    return this._isLoopRunActive(runId) ? { type: "SEND_OUTBOUND", ...batchSpec, _quotaChecked: true } : null;
  }

  async _handleSendOutboundLoopStep(rawStep, runCtrl, runId) {
    let step = rawStep;
    const outKind = String(step.outboundKind || "step");
    if (!/(?:probe_reply|read_reply|read_probe_reply|discovery_)/.test(outKind)) {
      const midDisc = await SprintExecutionGatekeeper._interceptMidBatchDiscoveryBeforeStage(this);
      if (midDisc?.matched) return midDisc.nextStep;
    }
    const inRepair = Boolean(this.state.inTestRepair || this.state.inQuarantineRepair);
    if (this.hasPlan() && !this.state.inFinalAllGate && !inRepair && ["batch_step", "part_continue", "missing_files", "resume", "resume_retry", "leased_turn"].includes(outKind)) {
      const recBeforeSend = await runCtrl._reconcileCurrentBatchWithDisk();
      if (!this._isLoopRunActive(runId)) return null;
      if (recBeforeSend.allBatchesComplete) { this._awaitingInitialStageCommit = false; return { type: "RUN_FINAL_ALL_GATE" }; }
      if (recBeforeSend.allVerified) {
        this._awaitingInitialStageCommit = false;
        Object.assign(this.state, { pendingOutbound: null, missingFilesPromptCount: 0 });
        this._persistState();
        return { type: "RUN_BATCH_TESTS" };
      }
    }
    if (this.hasPlan() && this._isOverContextGate()) {
      if (this.state.singleTurnContextLease) { this.state.singleTurnContextLease = false; this._persistState(); }
      else {
        this._awaitingInitialStageCommit = false;
        this._pauseAtContextGate("", { gear: step.gear || "MED", prompt: step.prompt || "", fileSpecs: Array.isArray(step.fileSpecs) ? step.fileSpecs : [], outboundKind: outKind });
        return null;
      }
    }
    if (!step._quotaChecked) {
      const paced = await SprintQuotaPacer.evaluatePreStageStep(this, step, { savePendingOnPause: true });
      if (paced.paused || !this._isLoopRunActive(runId)) return null;
      step = paced.stepSpec;
    }
    if (outKind === "discovery_followup" && Array.isArray(this._pendingDiscoveryFileSpecs) && this._pendingDiscoveryFileSpecs.length > 0) {
      step = { ...step, fileSpecs: [...(Array.isArray(step.fileSpecs) ? step.fileSpecs : []), ...this._pendingDiscoveryFileSpecs] };
      this._pendingDiscoveryFileSpecs = null;
    }
    if (SprintPlanLedgerSync.needsBatchHydration(this.state.plan, this.getCurrentBatch(), SprintContextGate.hasExplicitDataOnlyContextBypass(this.state.plan))) step = await SprintExecutionGatekeeper._hydrateOutboundStepIfNeeded(this, step);
    if (!this._isLoopRunActive(runId)) return null;
    const sendOutcome = await runCtrl._sendStageAndSubmit(step);
    if (sendOutcome.deduplicatedPrompt || sendOutcome.stageAborted || sendOutcome.paused) {
      if (this._interceptedNextStep || sendOutcome.interceptedByUnappliedBlock) {
        const nextIntercepted = this._interceptedNextStep || sendOutcome.nextStep || null;
        this._interceptedNextStep = null;
        return nextIntercepted;
      }
      return null;
    }
    if (!this._isLoopRunActive(runId)) return null;
    const inDiscovery = this.hasSeed() && !this.hasPlan(), curBatchId = this.getCurrentBatch()?.id || "final";
    this._setStatus(
      inDiscovery ? SprintController.STATUS.DISCOVERING : SprintController.STATUS.STREAMING,
      inDiscovery ? `Discovering '${this.state.seedManifest.title}' (${this.state.discoveryTurnCount}/${this.state.maxDiscoveryTurns})…` : `Streaming [${step.gear || "MED"}] Batch ${curBatchId}…`
    );
    return { type: "WAIT_STREAM", baseline: sendOutcome.baseline, outboundCtx: sendOutcome.outboundCtx || this.state.lastOutbound };
  }

  static _normalizeVerifiedModel(rawModel = "") {
    const clean = String(rawModel || "").trim(), fam = ModelTierExecutionHelper.extractModelFamily(clean);
    if (!["neon", "carbon", "argon", "hydrogen", "flash-lite", "flash", "pro", "ultra"].includes(fam)) return null;
    return fam === "neon" ? "4 Neon" : fam === "carbon" ? "4 Carbon" : clean;
  }

  _resolveChatActiveModel() {
    const direct = SprintController._normalizeVerifiedModel(this.state?.activeModel);
    if (direct) return direct;
    const turns = typeof this.getTurns === "function" ? this.getTurns() || [] : [];
    if (turns.length === 0) return (this._chatActiveModelHint = null);
    for (let i = turns.length - 1; i >= 0; i--) {
      const m = SprintController._normalizeVerifiedModel(turns[i]?.telemetry?.model || turns[i]?.model);
      if (m) return m;
    }
    return SprintController._normalizeVerifiedModel(this._chatActiveModelHint);
  }

  _resolveOutboundTierRouting(rawOpts = {}) {
    const inDisc = this.hasSeed() && !this.hasPlan(), plan = this.state?.plan || null, seed = this.state?.seedManifest || null;
    const outKind = String(rawOpts.outboundKind || "").trim().toLowerCase(), rawPrompt = String(rawOpts.prompt || "");
    const batch = rawOpts.batch || (!inDisc && typeof this.getCurrentBatch === "function" ? this.getCurrentBatch() : null);
    const kind = String(rawOpts.kind || (inDisc ? seed?.kind : plan?.kind) || "impl").trim().toLowerCase() || "impl";
    const activeModel = this._resolveChatActiveModel() || "", turns = typeof this.getTurns === "function" ? this.getTurns() || [] : [];
    const stData = this.bridge?.lastStatusData || null, rawCfg = this.state?.tierConfig || stData?.model_tiers || null;
    const tierConfig = rawCfg?.tier_defaults && !rawCfg.tiers ? { ...rawCfg, tiers: rawCfg.tier_defaults } : rawCfg;
    if (inDisc && /^discovery_(?:followup|converge|cap_converge|probe_bounce)$/.test(outKind)) {
      const bp = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(seed, {
        kind, outboundKind: outKind, prompt: rawPrompt, activeModel, neonQuotaExhausted: Boolean(this.state?.neonQuotaExhausted),
        tierConfig, discoveredCatalog: stData?.discovered_catalog || null,
      });
      if (this.state && bp.baselineModel) this.state.baselineModel = bp.baselineModel;
      if (this.state && bp.switchToNeonBlueprint) this.state.fromDiscoveryBlueprint = true;
      return { ...rawOpts, gear: bp.gear, tier: bp.tier, model: bp.model, allowFamilySwitch: bp.allowFamilySwitch ? true : undefined, levelOnly: false, _resolvedModel: bp.model, prompt: bp.prompt ?? rawPrompt };
    }
    const isReconOut = inDisc && /^(?:seed_plan|seed_discovery|seed_turn0)$/.test(outKind);
    const tStrk = this.state?.inTestRepair ? Math.max(1, Number(this.state?.testRepairAttempts) || 0) : Number(this.state?.testRepairAttempts) || 0;
    const sStrk = (this.state?.inQuarantineRepair || this.state?.in422QuarantineRepair) ? Math.max(1, Number(this.state?.syntaxRepairAttempts) || 0) : Number(this.state?.syntaxRepairAttempts) || 0;
    const repairStrikes = !inDisc ? tStrk + sStrk : 0, isRepair = !inDisc && !rawOpts.quotaSoftDowngraded && rawOpts.escalateTier !== false && Boolean(repairStrikes > 0 || /(?:quarantine|syntax|test|traceback)_repair/i.test(outKind));
    const baselineModel = ModelTierExecutionHelper.resolveBaselineModel({ baselineModel: this.state?.baselineModel, role: isReconOut ? "recon" : "", model: inDisc ? seed?.model : plan?.model, tier: inDisc ? seed?.tier : plan?.tier, kind }, { activeModel, isRepair, fromRecon: Boolean(isReconOut || this.state?.fromDiscoveryBlueprint), hasSprint: Boolean(plan || seed), tierConfig });
    if (this.state && !this.state.baselineModel && !isRepair && baselineModel) this.state.baselineModel = baselineModel;
    const rOpts = { activeModel, baselineModel, freshChat: !activeModel && turns.length === 0, neonQuotaExhausted: Boolean(this.state?.neonQuotaExhausted), discoveredCatalog: stData?.discovered_catalog || null, tierConfig, kind, isBatchStep: !inDisc, repairStrikes: isRepair ? repairStrikes : 0 };
    const fromHyd = Boolean(!inDisc && batch && (rawOpts.hydratedBatchId || rawOpts.kvAffinityApplied) && !rawOpts.allowFamilySwitch);
    const planTier = !inDisc && !batch?.tier && (plan?.tier === GemxConfig.MODEL_TIERS.FRONTIER || (!(fromHyd ? "" : rawOpts.gear) && !batch?.gear)) ? (plan?.tier || "") : "";
    let baseTier = (fromHyd ? "" : rawOpts.tier) || (inDisc ? seed?.tier : batch?.tier || planTier) || "", baseModel = (fromHyd ? "" : rawOpts.model) || (inDisc ? seed?.model : batch?.model || plan?.model) || "";
    const defGear = inDisc ? (kind === "corpus" && !isReconOut ? "MED" : "HIGH") : "MED";
    const reqGear = SprintPlanReducer.normalizeGear(rawOpts.gear || (inDisc ? seed?.gear : batch?.gear), defGear) || defGear;
    const batchGear = !inDisc && batch?.gear ? (SprintPlanReducer.normalizeGear(batch.gear, defGear) || defGear) : reqGear;
    const slash = ModelTierExecutionHelper.parseHomeRowHeader(rawPrompt);
    if (!inDisc && !isRepair && !baseTier && !baseModel && !slash && this.state?.fromDiscoveryBlueprint && (reqGear === "MED" || reqGear === "HIGH")) baseTier = reqGear === "MED" ? "mechanical" : "standard";
    const spec = { ...(isReconOut ? { role: "recon", allowFamilySwitch: true } : {}), tier: baseTier, model: baseModel, gear: reqGear, kind, ...((!isReconOut && !baseTier && !baseModel && !slash && rawPrompt && GemxConfig.GEAR_PREFIX_RE.test(rawPrompt)) ? { prompt: rawPrompt, levelOnly: !rOpts.freshChat } : (slash || isReconOut) ? { prompt: rawPrompt } : {}) };
    const steps = rawOpts.escalateTier === true ? Math.max(1, repairStrikes) : isRepair && repairStrikes >= 2 ? repairStrikes - 1 : 0;
    let routed = steps > 0 ? ModelTierExecutionHelper.escalateOneTier({ ...spec, gear: batchGear }, { ...rOpts, steps }) : ModelTierExecutionHelper.resolveBatchRouting(spec, rOpts);
    if (steps > 0 && !routed.escalated && GemxConfig.VALID_GEARS.indexOf(reqGear) >= 0 && GemxConfig.VALID_GEARS.indexOf(reqGear) < GemxConfig.VALID_GEARS.indexOf(routed.gear)) routed = ModelTierExecutionHelper.resolveBatchRouting(spec, rOpts);
    const useSlash = !routed.levelOnly && !routed.escalated && (isReconOut || routed.baselineReset || Boolean(slash) || (!inDisc && !isRepair && routed.family === "neon" && (baseTier === "mechanical" || Boolean(this.state?.fromDiscoveryBlueprint))));
    const nextPrompt = !rawPrompt ? "" : useSlash ? ModelTierExecutionHelper.applySlashHeaderToPrompt(rawPrompt, routed.model, routed.gear) : (GemxConfig.GEAR_PREFIX_RE.test(rawPrompt) || routed.gear === "XHIGH" || routed.escalated) ? ModelTierExecutionHelper.applyGearTagToPrompt(rawPrompt, routed.gear) : rawPrompt;
    const explicit = Boolean(routed.model && (isReconOut || baseTier || baseModel || slash || routed.baselineReset || routed.family === "neon" || routed.gear === "XHIGH" || routed.kvAffinityApplied || routed.fallbackApplied || routed.escalated));
    return { ...rawOpts, gear: routed.gear, prompt: nextPrompt, levelOnly: Boolean(routed.levelOnly), _resolvedModel: routed.levelOnly ? null : routed.model, ...(explicit ? { tier: routed.tier, model: routed.model } : {}), ...((!routed.levelOnly && (rawOpts.allowFamilySwitch || routed.allowFamilySwitch)) ? { allowFamilySwitch: true } : { allowFamilySwitch: undefined }) };
  }

  async _executeLoopSteps(initialStep, runId) {
    let step = initialStep;
    const runCtrl = this._createRunScopedProxy(runId);
    while (step && this._isLoopRunActive(runId)) {
      if (step.type === "SEND_SEED_PLAN") { step = { type: "SEND_OUTBOUND", ...this._buildSeedPlannerOutboundSpec() }; continue; }
      if (step.type === "SEND_BATCH_STEP") { step = await this._handleSendBatchLoopStep(runCtrl, runId); continue; }
      if (step.type === "SEND_OUTBOUND") { step = await this._handleSendOutboundLoopStep(step, runCtrl, runId); continue; }
      if (step.type === "WAIT_STREAM") {
        const settleRes = await SprintBatchHydrator.invokeWaitStreamStep(this, step, runId);
        this._streamCycleSeq = (Number(this._streamCycleSeq) || 0) + 1;
        if (!this._isLoopRunActive(runId)) break;
        if (!settleRes.ok) {
          if (settleRes.reason === "INTERRUPTED") break;
          if (settleRes.reason === "THINKING_STALL_TIMEOUT") {
            const stopType = !this._stopActiveStream && (GemxConfig.MSG?.STOP_STREAM_IN_TAB || GemxConfig.MSG?.STOP_GENERATION_IN_TAB);
            step = (await SprintHandoffRecoveryHelper.recoverThinkingStall(this, settleRes, step.outboundCtx, stopType ? { stopStreamFn: () => this.runtimeMessenger?.({ type: stopType }) } : undefined)).nextStep;
            continue;
          }
          step = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(this, settleRes, step.outboundCtx, runId);
          continue;
        }
        const settledModel = SprintController._normalizeVerifiedModel(settleRes.poll?.telemetry?.model || step.outboundCtx?.model) || this._resolveChatActiveModel();
        if (settledModel) this.state.activeModel = settledModel;
        const settledIdx = (Number(step.baseline?.modelCount ?? step.outboundCtx?.baseline?.modelCount) || 0) + 1;
        this.telemetryTracker?.settleTurn({ turnIndex: settledIdx, fallbackModel: settledModel, fallbackGear: step.outboundCtx?.gear });
        Object.assign(this.state, { burstRetryCount: 0, burstCountdownRemainingSec: 0, lastErrorDisambiguation: null });
        step = { type: "EVALUATE_LAST_TURN", poll: settleRes.poll, outboundCtx: step.outboundCtx };
        continue;
      }
      if (step.type === "EVALUATE_LAST_TURN") {
        const combinedStep = await runCtrl._maybeEvaluateCombinedBatchReadAndProbe();
        if (!this._isLoopRunActive(runId)) break;
        this._evaluatingSettledTurn = true;
        try { step = combinedStep !== undefined ? combinedStep : await runCtrl._evaluateSettledTurn(step.poll, step.outboundCtx); }
        finally { this._evaluatingSettledTurn = false; }
        continue;
      }
      if (step.type === "CONTINUE_AFTER_INGEST") { step = await runCtrl._continueAfterVerifiedIngest(step.block, step.ingestData); continue; }
      if (step.type === "RUN_BATCH_TESTS") { step = await runCtrl._runCurrentBatchTestsStep(); continue; }
      if (step.type === "RUN_FINAL_ALL_GATE") { step = await this._runStage4FinalAllGate(runCtrl); continue; }
      break;
    }
    if (runId === this._loopRunId && this._pauseRequested && SprintController.isBusyStatus(this.state.status)) this._setStatus(SprintController.STATUS.PAUSED, this._pauseReason || "Sprint paused by user.");
  }

  async _launchDriver(initialStep) {
    return await SprintContextGate.launchDriver(this, initialStep);
  }

  /** Starts Stage-0 bounded discovery and Turn-0 planning from a seed. */
  async startSeedDiscovery(seedInput) {
    if (SprintArchetypeHelper.isPreSeededCorpusManifest(seedInput)) return await this.startSprintFromManifest(seedInput);
    this.syncSessionScopeIfChanged();
    const vRes = SprintPlanReducer.validateSeedManifest(seedInput);
    if (!vRes.ok || !vRes.seed) throw new Error(vRes.error || "Invalid Stage-0 [SPRINT] seed.");
    const seed = vRes.seed, authId = SprintIdLock.extractAuthoritativeId(seedInput, seed);
    if (authId) seed.authoritativeSprintId = authId;
    const isDefaultRecon = !SprintArchetypeHelper.isDesignBlockedForYolo(seedInput) &&
      String(seedInput?.kind || "impl").trim().toLowerCase() === "impl" &&
      !seedInput?.model && !seedInput?.tier && !seedInput?.gear;
    if (isDefaultRecon) Object.assign(seed, { gear: "HIGH", tier: "mechanical", model: "4 Carbon" });
    seed.manual_actions = SprintExecutionGatekeeper._dedupeManualActions(seed.manual_actions || []);
    const priorState = JSON.parse(JSON.stringify(this.state)), turns = this.getTurns() || [];
    const priorActiveModel = turns.length > 0 ? this._resolveChatActiveModel() : (this._chatActiveModelHint = null);
    const lastTurnNum = turns.length > 0 ? turns[turns.length - 1].turnNumber : 0, nowEpoch = this._wallEpochMs();
    const effAutonomy = SprintArchetypeHelper.isDesignBlockedForYolo(seed) ? "manual" : seed.autonomy_mode || "yolo";
    this._cancelActiveLoop();
    this._awaitingInitialStageCommit = true; this._initialStageFailed = null;
    this.state = {
      ...SprintController.createDefaultState(), status: SprintController.STATUS.DISCOVERING,
      statusDetail: `Starting Stage-0 discovery for '${seed.title}'…`, seedManifest: seed, authoritativeSprintId: authId || null,
      autonomyMode: effAutonomy, baselineModel: isDefaultRecon || (ModelTierExecutionHelper.extractModelFamily(seed.model || "") === "carbon" && seed.tier !== GemxConfig.MODEL_TIERS.FRONTIER) ? "4 Neon" : null, activeModel: priorActiveModel,
      neonQuotaExhausted: Boolean(priorState?.neonQuotaExhausted), discoveryTurnCount: 0, maxDiscoveryTurns: seed.max_discovery_turns,
      manualActions: seed.manual_actions.slice(), sprintStartedAtEpoch: nowEpoch, batchStartedAtEpoch: nowEpoch, lastProcessedTurnNumber: lastTurnNum,
    };
    this._pinSprintTitle(seed); this._persistState(); this._emitStateChange();
    let ok = false;
    try { ok = await this._launchDriver({ type: "SEND_SEED_PLAN" }); }
    catch (err) { this._awaitingInitialStageCommit = false; this.state = priorState; this._persistState(); this._emitStateChange(); throw err; }
    this._awaitingInitialStageCommit = false;
    if (this._initialStageFailed) {
      const failInfo = this._initialStageFailed;
      this._initialStageFailed = null; this._cancelActiveLoop(); this.state = priorState;
      this._syncHeartbeatRegistration(true); this._persistState(); this._emitStateChange();
      this.onNotify(failInfo.error, true);
      return false;
    }
    return ok;
  }

  /** Hydrates a fresh tab with a Stage-0 seed launch and awaits Turn 1. */
  async seedDiscoveryFromLaunch(seedPayload = {}) {
    if (seedPayload?.warmupPending && seedPayload.sent !== false) {
      const baseline = seedPayload.baseline || { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: this._now() };
      const wu = WarmupHandshakeHelper.initWarmingTabState(this, seedPayload, { baseline });
      if (wu.ok) { void this._launchDriver({ type: "WAIT_STREAM", baseline, outboundCtx: wu.initialStep }); return true; }
    }
    const rawSeed = seedPayload.seedManifest || seedPayload.seed || seedPayload.payload || null;
    if (!rawSeed) return false;
    const pendingIn = seedPayload.pendingOutbound && typeof seedPayload.pendingOutbound === "object" ? seedPayload.pendingOutbound : null;
    const stageErr = String(seedPayload.stageError || pendingIn?.stageError || seedPayload.lastError || "").trim();
    const isPausedRecovery = Boolean(seedPayload.staged === false && (seedPayload.status === SprintController.STATUS.PAUSED || pendingIn || stageErr));
    if (seedPayload.contextInvalidated === true || (seedPayload.staged === false && !isPausedRecovery)) { if (seedPayload.error) this.onNotify(seedPayload.error, true); return false; }
    this.syncSessionScopeIfChanged();
    const vRes = SprintPlanReducer.validateSeedManifest(rawSeed);
    if (!vRes.ok || !vRes.seed) throw new Error(vRes.error || "Invalid Stage-0 seed in launch payload.");
    const seed = vRes.seed, authId = SprintIdLock.extractAuthoritativeId(seedPayload, rawSeed);
    if (authId) { seed.sprint_id = authId; seed.authoritativeSprintId = authId; }
    const activeId = this.state.seedManifest?.sprint_id || this.state.plan?.sprint_id || "";
    if (this._loopRunning && this.isRunning() && activeId && activeId === seed.sprint_id) return true;
    const sent = Boolean(seedPayload.sent) && !isPausedRecovery;
    if (!sent) this._cancelActiveLoop();
    this._chatActiveModelHint = null;
    const rawCode = String(seedPayload.statusCode || "").trim().toUpperCase();
    const isQuotaDowngraded = Boolean(!sent && (rawCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED || (!rawCode && seedPayload.quotaDowngraded === true)));
    const baseline = seedPayload.baseline || { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: this._now() };
    const rawGear = SprintPlanReducer.normalizeGear(pendingIn?.gear || seedPayload.gear || seedPayload.nextGear || seed.gear, "HIGH") || "HIGH";
    const sTier = pendingIn?.tier || seedPayload.tier || seed.tier || "", sModel = pendingIn?.model || seedPayload.model || seed.model || "", sSwitch = Boolean(pendingIn?.allowFamilySwitch || seedPayload.allowFamilySwitch);
    const routed = sTier || sModel || rawGear === "XHIGH" ? ModelTierExecutionHelper.resolveBatchRouting({ tier: sTier, model: sModel, gear: rawGear, allowFamilySwitch: sSwitch }, { freshChat: true }) : null;
    const gear = routed ? routed.gear : rawGear;
    const isCarbonRecon = ModelTierExecutionHelper.extractModelFamily(sModel || routed?.model || "") === "carbon" && sTier !== GemxConfig.MODEL_TIERS.FRONTIER && (gear === "HIGH" || gear === "MED");
    const seedPromptText = String(pendingIn?.prompt || seedPayload.seedPrompt || seedPayload.handoffPrompt || SprintIdLock.stampDiscoveryPrompt(this._buildSeedPlannerPrompt(seed), authId));
    const rawSpecs = Array.isArray(pendingIn?.fileSpecs) ? pendingIn.fileSpecs : Array.isArray(seedPayload.seedFileSpecs) ? seedPayload.seedFileSpecs : Array.isArray(seedPayload.fileSpecs) ? seedPayload.fileSpecs : [];
    const seedFileSpecs = rawSpecs.filter((f) => f && typeof f === "object").map((f) => ({ ...f }));
    const outboundRecord = { gear, ...(routed ? { tier: routed.tier, model: routed.model } : {}), ...(sSwitch || routed?.allowFamilySwitch ? { allowFamilySwitch: true } : {}), prompt: seedPromptText, fileSpecs: seedFileSpecs, outboundKind: pendingIn?.outboundKind || "seed_turn0", baseline };
    const mergedActions = SprintExecutionGatekeeper._dedupeManualActions(seed.manual_actions || [], seedPayload.manualActions || []);
    seed.manual_actions = mergedActions;
    const nowEpoch = Number(seedPayload.sprintStartedAtEpoch) || this._wallEpochMs(), autonomyMode = SprintPlanReducer.normalizeAutonomyMode(seedPayload.autonomyMode || seed.autonomy_mode, "yolo") || "yolo";
    const activeModel = sent ? (SprintController._normalizeVerifiedModel(seedPayload.activeModel || sModel) || routed?.model || null) : SprintController._normalizeVerifiedModel(seedPayload.activeModel);
    const pauseDetail = stageErr ? `Stage-0 sprint discovery paused (${stageErr}) — click Resume to retry.` : "Stage-0 sprint discovery staged unsent — click Submit, Resume, or Send Override.";
    this.state = {
      ...SprintController.createDefaultState(), status: sent ? SprintController.STATUS.DISCOVERING : isQuotaDowngraded ? SprintController.STATUS.PAUSED_QUOTA : SprintController.STATUS.PAUSED,
      statusDetail: sent ? `Discovering '${seed.title}' (0/${seed.max_discovery_turns})…` : pauseDetail, ...(stageErr && !sent ? { lastError: stageErr } : {}),
      seedManifest: seed, authoritativeSprintId: authId || null, seedFileSpecs, autonomyMode, baselineModel: seedPayload.baselineModel || seed.baseline_model || (isCarbonRecon ? "4 Neon" : null), activeModel, discoveryTurnCount: 0, maxDiscoveryTurns: seed.max_discovery_turns,
      manualActions: mergedActions, sprintStartedAtEpoch: nowEpoch, batchStartedAtEpoch: nowEpoch, lastOutbound: outboundRecord, pendingOutbound: sent ? null : outboundRecord,
      stagedBySprintInComposer: sent || seedPayload.staged === false ? null : SprintController.buildStagedPromptToken(seedPromptText, outboundRecord.gear, outboundRecord.outboundKind, baseline),
    };
    this._pinSprintTitle(seed); this._recordOutboundTurnSpecs(outboundRecord, baseline); this._syncHeartbeatRegistration(!sent); this._persistState(); this._emitStateChange();
    if (sent) void this._launchDriver({ type: "WAIT_STREAM", baseline, outboundCtx: outboundRecord });
    return true;
  }

  async _claimAndLaunchManifest(launch, launchId, wsFiles) {
    const plan = SprintPlanReducer.createRuntimePlan(launch.payload);
    const remainingManifest = SprintPlanReducer.buildRemainingManifest(plan, { startIndex: 0 });
    const packInputs = SprintController.buildHandoffPackFiles({ plan, remainingManifest, workspaceFiles: wsFiles });
    let fileSpecs = [];
    if (packInputs.length > 0 && typeof this.bridge.packFiles === "function") {
      const safeSlug = String(plan.sprint_id || "sprint").replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 40) || "sprint";
      const pRes = await this.bridge.packFiles({ files: packInputs, mode: "pack", packName: `${safeSlug}_launch_pack.txt` });
      if (!pRes?.ok || !Array.isArray(pRes.data?.file_specs)) {
        const errMsg = `Sprint launch /pack failed: ${pRes?.error || "invalid response"}`;
        this.onNotify(errMsg, true);
        return { claimed: true, ok: false, error: errMsg };
      }
      fileSpecs = pRes.data.file_specs;
    }
    const firstBatch = plan.batches[0];
    const isDesign = SprintArchetypeHelper.isDesignBlockedForYolo(plan);
    const effAutonomy = isDesign ? "manual" : plan.autonomy_mode || "yolo";
    const shouldSend = !isDesign && effAutonomy !== "manual";
    const launchPrompt = this._renderTemplate("sprint_handoff_new_chat", {
      NEXT_GEAR: firstBatch.gear || "MED", SPRINT_ID: plan.sprint_id, SPRINT_TITLE: plan.title,
      COMPLETED_BATCHES_SUMMARY: "CLI --sprint manifest launch",
      REMAINING_SPRINT_JSON: JSON.stringify(remainingManifest, null, 2),
      NEXT_BATCH_ID: firstBatch.id, NEXT_BATCH_TITLE: firstBatch.title,
      NEXT_EXPECTED_FILES_BULLETS: firstBatch.expected_files.map((f) => "  - `" + f + "`").join("\n"),
      NEXT_BATCH_PROMPT: firstBatch.prompt,
    });
    const relayRes = await this.runtimeMessenger({
      type: GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF, gear: firstBatch.gear || "MED", shouldSend, fileSpecs, prompt: launchPrompt,
      seedSprintState: {
        plan, completedBatchIds: [], manualActions: plan.manual_actions || [],
        autonomyMode: effAutonomy, yoloAutoStart: shouldSend,
        handoffPrompt: launchPrompt, handoffFileSpecs: fileSpecs, nextGear: firstBatch.gear || "MED",
      },
    });
    this.onNotify(`🚀 Launched [SPRINT] '${plan.title}' in Tab #${relayRes?.tabId || "?"}`, false);
    const heldPicker = Boolean(relayRes && (relayRes.quotaDowngraded || relayRes.statusCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED || relayRes.statusCode === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI));
    return { claimed: true, ok: Boolean(relayRes && (relayRes.ok || heldPicker)), kind: "manifest", launchId, sprintId: plan.sprint_id, tabId: relayRes?.tabId || null };
  }

  async _claimAndLaunchSeed(launch, launchId, wsFiles) {
    const vSeed = SprintPlanReducer.validateSeedManifest(launch.payload);
    if (!vSeed.ok || !vSeed.seed) {
      const errMsg = `Invalid Stage-0 seed in launch queue: ${vSeed.error || "schema error"}`;
      this.onNotify(errMsg, true);
      return { claimed: true, ok: false, error: errMsg };
    }
    const seed = vSeed.seed;
    const packInputs = SprintController.buildSeedPackFiles({ seed, workspaceFiles: wsFiles });
    let fileSpecs = [];
    if (packInputs.length > 0 && typeof this.bridge.packFiles === "function") {
      const safeSlug = String(seed.sprint_id || "sprint").replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 40) || "sprint";
      const packName = `${safeSlug}_seed_discovery_pack.txt`.replace(/[^A-Za-z0-9_.-]+/g, "_");
      const packRes = await this.bridge.packFiles({ files: packInputs, mode: "pack", packName });
      if (!packRes?.ok || !Array.isArray(packRes.data?.file_specs)) {
        const errMsg = `Seed launch /pack failed: ${packRes?.error || "invalid response"}`;
        this.onNotify(errMsg, true);
        return { claimed: true, ok: false, error: errMsg };
      }
      fileSpecs = packRes.data.file_specs;
    }
    const isDesign = SprintArchetypeHelper.isDesignBlockedForYolo(seed);
    const effAutonomy = isDesign ? "manual" : seed.autonomy_mode || "yolo";
    const shouldSend = !isDesign && effAutonomy !== "manual";
    const seedPrompt = this._buildSeedPlannerPrompt(seed);
    const relayRes = await this.runtimeMessenger({
      type: GemxConfig.MSG.LAUNCH_SEED_SPRINT, gear: seed.gear || "HIGH", shouldSend, fileSpecs, prompt: seedPrompt,
      seedDiscoveryState: {
        launchId, seedManifest: seed, autonomyMode: effAutonomy, maxDiscoveryTurns: seed.max_discovery_turns,
        manualActions: Array.isArray(seed.manual_actions) ? seed.manual_actions.slice() : [],
        seedPrompt, seedFileSpecs: fileSpecs, gear: seed.gear || "HIGH",
      },
    });
    const heldPicker = Boolean(relayRes && (relayRes.quotaDowngraded || relayRes.statusCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED || relayRes.statusCode === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI));
    if (!relayRes || (!relayRes.ok && !heldPicker)) {
      const errMsg = `Seed launch relay failed: ${relayRes?.error || "could not open new Gemini tab"}`;
      this.onNotify(errMsg, true);
      return { claimed: true, ok: false, error: errMsg };
    }
    this.onNotify(`🚀 Claimed & launched Stage-0 Sprint '${seed.title}' in Tab #${relayRes.tabId || "?"}`, false);
    return { claimed: true, ok: true, kind: "seed", launchId, sprintId: seed.sprint_id, tabId: relayRes.tabId || null };
  }

  /** Atomically claims and launches any pending CLI sync_todos.py --sprint item in a fresh tab. */
  async maybeClaimPendingLaunch(statusData = null) {
    const srcStatus = statusData || this.bridge?.lastStatusData || null;
    const pending = srcStatus && typeof srcStatus === "object" ? srcStatus.pending_sprint_launch : null;
    if (!pending || typeof pending !== "object" || !pending.launch_id) return { claimed: false, reason: "none_pending" };
    const launchId = String(pending.launch_id).trim();
    if (!launchId) return { claimed: false, reason: "empty_launch_id" };
    if (this._claimInFlight) return { claimed: false, reason: "claim_in_flight" };
    if (this._claimedLaunchIds.has(launchId)) return { claimed: false, reason: "already_claimed_locally" };
    if (this._loopRunning || this.isRunning()) return { claimed: false, reason: "busy" };
    if (!this.bridge || typeof this.bridge.claimSprintLaunch !== "function") return { claimed: false, reason: "bridge_unavailable" };
    if (typeof this.runtimeMessenger !== "function") return { claimed: false, reason: "messenger_unavailable" };

    this._claimInFlight = true;
    try {
      const claimRes = await this.bridge.claimSprintLaunch(launchId);
      if (claimRes?.ok) this._claimedLaunchIds.add(launchId);
      if (!claimRes?.ok || !claimRes.data?.claimed || !claimRes.data?.launch) return { claimed: false, reason: "not_claimed" };
      if (this.bridge.lastStatusData) this.bridge.lastStatusData.pending_sprint_launch = null;
      const launch = claimRes.data.launch;
      await this._ensurePromptsLoaded();
      let wsFiles = this.getWorkspaceFiles() || [];
      if (typeof this.bridge.listWorkspaceFiles === "function") {
        try {
          const wfRes = await this.bridge.listWorkspaceFiles();
          if (wfRes?.ok && Array.isArray(wfRes.data?.files)) wsFiles = wfRes.data.files;
        } catch (_) {}
      }
      return launch.kind === "manifest"
        ? await this._claimAndLaunchManifest(launch, launchId, wsFiles)
        : await this._claimAndLaunchSeed(launch, launchId, wsFiles);
    } finally {
      this._claimInFlight = false;
    }
  }

  /** Initializes runtime plan state, registers SprintStateLedger, and launches Batch 1 execution. */
  async startSprintFromManifest(manifestInput, opts = {}) {
    this.syncSessionScopeIfChanged();
    const wasSeed = Boolean(this.hasSeed() && !this.hasPlan());
    const authId = SprintIdLock.resolveLockedId(wasSeed ? this.state : null, opts.authoritativeSprintId || opts.authoritative_sprint_id || "");
    const effManifest = authId && typeof manifestInput === "object" && manifestInput ? SprintIdLock.enforceOnManifest(manifestInput, authId) : manifestInput;
    const rawPlan = SprintPlanReducer.createRuntimePlan(effManifest);
    const plan = authId ? SprintIdLock.enforceOnPlan(rawPlan, authId) : rawPlan;
    if (effManifest && (effManifest.all_projects === true || effManifest.allProjects === true || effManifest.final_gate_all === true)) plan.all_projects = true;
    const priorState = JSON.parse(JSON.stringify(this.state)), turns = this.getTurns() || [];
    const lastTurnNum = turns.length > 0 ? turns[turns.length - 1].turnNumber : 0;
    const mergedManualActions = SprintExecutionGatekeeper._dedupeManualActions(opts.initialManualActions || [], plan.manual_actions || []);
    plan.manual_actions = mergedManualActions;
    const nowEpoch = this._wallEpochMs(), isDesign = SprintArchetypeHelper.isDesignBlockedForYolo(plan);
    const effAutonomy = isDesign ? "manual" : SprintPlanReducer.normalizeAutonomyMode(opts.autonomyMode ?? plan.autonomy_mode, "yolo") || "yolo";

    this._cancelActiveLoop();
    this._awaitingInitialStageCommit = true; this._initialStageFailed = null;
    this.state = {
      ...SprintController.createDefaultState(),
      status: SprintController.STATUS.RUNNING,
      statusDetail: `Starting sprint '${plan.title}' (${plan.batches.length} batch(es))…`,
      plan, authoritativeSprintId: authId || null, autonomyMode: effAutonomy,
      baselineModel: wasSeed ? (priorState?.baselineModel || "4 Neon") : null,
      activeModel: wasSeed ? (priorState?.activeModel || null) : null,
      neonQuotaExhausted: wasSeed ? Boolean(priorState?.neonQuotaExhausted) : false,
      fromDiscoveryBlueprint: wasSeed ? Boolean(priorState?.fromDiscoveryBlueprint || true) : false,
      maxDiscoveryTurns: plan.max_discovery_turns, manualActions: mergedManualActions,
      manifestTurnNumber: Number(opts.manifestTurnNumber) || lastTurnNum,
      sprintStartedAtEpoch: nowEpoch, batchStartedAtEpoch: nowEpoch, lastProcessedTurnNumber: lastTurnNum,
    };
    SprintExecutionGatekeeper._bindReadControllerScope(this);
    this._pinSprintTitle(plan); this._persistState(); this._emitStateChange();

    let ok = false;
    try {
      await this._syncServerLedger({
        op: "register", sprintId: plan.sprint_id,
        manifest: { ...(typeof effManifest === "object" && effManifest ? effManifest : plan), kind: plan.kind, autonomy_mode: effAutonomy, manual_actions: mergedManualActions },
        manifestTurnNumber: this.state.manifestTurnNumber, status: isDesign ? "PAUSED" : "RUNNING",
      });
      ok = await this._launchDriver({ type: "SEND_BATCH_STEP" });
    } catch (err) {
      this._awaitingInitialStageCommit = false; this.state = priorState; this._persistState(); this._emitStateChange(); throw err;
    }
    this._awaitingInitialStageCommit = false;
    if (this._initialStageFailed) {
      const failInfo = this._initialStageFailed;
      this._initialStageFailed = null; this._cancelActiveLoop(); this.state = priorState;
      this._syncHeartbeatRegistration(true); this._persistState(); this._emitStateChange();
      this.onNotify(failInfo.error, true);
      return false;
    }
    return ok;
  }

  /** Validates and starts a sprint from a rendered Turn-0 [SPRINT] block. */
  async startSprintFromBlock(block) {
    const parsed = SprintController.parseBlockSprintManifest(block);
    if (!parsed.ok) throw new Error(parsed.error || "Invalid [SPRINT] manifest.");
    if (block && block.blockId) this._autoStartedBlockIds.add(block.blockId);
    this._chatActiveModelHint = this._resolveChatActiveModel();
    this._explicitKeepAwakeNext = true;
    return await this.startSprintFromManifest(parsed.manifest, { initialManualActions: this.state.manualActions || [] });
  }

  /** Auto-starts a newly settled Turn-0 [SPRINT] manifest when YOLO Auto-Start is armed. */
  async evaluateTurnZeroYolo(turns = [], opts = {}) {
    if (!this.yoloAutoStart) return { started: false, reason: "yolo_off" };
    if (SprintArchetypeHelper.isDesignBlockedForYolo(this.state)) {
      return { started: false, reason: "design_manual_only" };
    }
    if (this.state.status !== SprintController.STATUS.IDLE || this._loopRunning) {
      return { started: false, reason: "not_idle" };
    }
    if (opts.bridgeOnline === false || opts.compactedDetected) {
      return { started: false, reason: "bridge_or_compaction_blocked" };
    }
    if (!Array.isArray(turns) || turns.length === 0) return { started: false, reason: "no_turns" };
    if (!this.hasSeed()) {
      if (turns.length > 2) return { started: false, reason: "exceeds_turn_zero_window" };
      const ed = opts.composerText === undefined
        ? (opts.doc || globalThis.document)?.querySelector?.('rich-textarea div.ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], .ql-editor')
        : null;
      const rawComposer = opts.composerText !== undefined
        ? String(opts.composerText || "")
        : typeof this.getComposerText === "function"
        ? String(this.getComposerText() || "")
        : String(ed?.innerText ?? ed?.textContent ?? "");
      const cleanComposer = rawComposer.trim();
      if (cleanComposer.length > 0 && !this.isStagedSprintPrompt(cleanComposer)) {
        return { started: false, reason: "composer_has_user_text" };
      }
    }
    const lastTurn = turns[turns.length - 1];
    if (!lastTurn || lastTurn.isStreaming) return { started: false, reason: "streaming" };
    if (lastTurn.failureVerdict?.isFailed) return { started: false, reason: "failed_turn" };
    const sprintBlock = (lastTurn.captureBlocks || []).find(
      (b) => b && b.hasSprintBlock && b.isSprintOnlyBlock && b.allTagsClosed !== false
    );
    if (!sprintBlock) return { started: false, reason: "no_sprint_block" };
    if (this._autoStartedBlockIds.has(sprintBlock.blockId)) return { started: false, reason: "already_started" };
    const parsed = SprintController.parseBlockSprintManifest(sprintBlock);
    if (!parsed.ok) return { started: false, reason: "invalid_manifest", error: parsed.error };
    if (SprintArchetypeHelper.isDesignBlockedForYolo(parsed.manifest)) {
      return { started: false, reason: "design_manual_only" };
    }
    this._autoStartedBlockIds.add(sprintBlock.blockId);
    this._explicitKeepAwakeNext = true;
    this.onNotify(`⚡ YOLO Auto-Sprint starting '${parsed.manifest.title}'…`, false);
    await this.startSprintFromManifest(parsed.manifest);
    return { started: true, sprintId: this.state.plan?.sprint_id || parsed.manifest.sprint_id };
  }

  /** Pauses the active sprint loop cleanly, unregisters heartbeats, and records reason. */
  pauseSprint(reason = "Sprint paused by user.") {
    if (!this.hasPlanOrSeed()) return false;
    this._cancelActiveLoop();
    this._setStatus(SprintController.STATUS.PAUSED, reason);
    this._syncHeartbeatRegistration(true);
    return true;
  }

  /** Halts the active sprint loop immediately under PAUSED_COMPACTED when KV eviction or missing proof is detected. */
  pauseForCompaction(reason = "KV compaction detected — click Rescue & Handoff.", meta = null) {
    if (!this.hasPlanOrSeed()) return false;
    this._cancelActiveLoop();
    this.state.compactionHalt = meta || { reason };
    this._setStatus(SprintController.STATUS.PAUSED_COMPACTED || "PAUSED_COMPACTED", reason);
    this._syncHeartbeatRegistration(true);
    return true;
  }

  /** Pauses an actively running sprint when a non-staged manual user prompt is sent in the composer. */
  pauseForManualUserSend(promptText = "") {
    if (promptText && this.isStagedSprintPrompt(promptText)) return false;
    if (!this.isRunning()) return false;
    return this.pauseSprint("Sprint auto-paused — manual prompt submitted in composer.");
  }

  /** Stops the active sprint, unregisters heartbeats, and clears runtime plan/seed state. */
  stopSprint(reason = "Sprint stopped by user.") {
    this._cancelActiveLoop();
    this.state = {
      ...SprintController.createDefaultState(),
      status: SprintController.STATUS.STOPPED,
      statusDetail: reason,
    };
    this._syncHeartbeatRegistration(true);
    this._persistState();
    this._emitStateChange();
    return true;
  }

  /** Resets sprint controller state completely back to IDLE and unregisters heartbeats. */
  resetSprint() {
    this._cancelActiveLoop();
    this.state = SprintController.createDefaultState();
    this._syncHeartbeatRegistration(true);
    this._persistState();
    this._emitStateChange();
  }

  /** Handles MV3 service-worker heartbeat wake ticks and quota window auto-resume. */
  async onHeartbeatTick(tickMsg = {}) {
    this.lastHeartbeatTickTs = Number(tickMsg && tickMsg.ts) || this._wallEpochMs();
    if (!tickMsg || !tickMsg._alreadyRefreshedDom) this.onRefreshDom();
    const healed = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ ctrl: this, trigger: "dom_mount", autoResumeYolo: false });
    if (healed.revoked && this.state.autonomyMode !== "manual" && this.isPaused()) {
      await this.resumeSprint();
      return { ok: true, resumed: true, autoRevokedDraft: true, status: this.state.status };
    }
    if (await SprintQuotaPacer.maybeAutoResumeOnHeartbeat(this, this.lastHeartbeatTickTs)) {
      return { ok: true, resumed: true, autoResumedQuotaWindow: true, status: this.state.status };
    }
    if (SprintController.isBusyStatus(this.state.status) && !this._loopRunning) {
      await this.resumeSprint();
      return { ok: true, resumed: true, status: this.state.status };
    }
    return { ok: true, resumed: false, status: this.state.status };
  }

  /** Applies Start Here, Mark Done, or Skip Batch overrides locally and on SprintStateLedger. */
  async mutateSprintBatch(action, batchSelector) {
    if (!this.hasPlan() || !this.state.plan) return { ok: false, error: "No active sprint plan." };
    const cleanAction = String(action || "").trim().toLowerCase();
    if (!["start_here", "mark_done", "skip_batch"].includes(cleanAction)) {
      return { ok: false, error: `Unsupported batch action: ${cleanAction}` };
    }
    let batches = this.state.plan.batches || [];
    let idx = typeof batchSelector === "number"
      ? batchSelector
      : batches.findIndex((b) => b.id === String(batchSelector || "").trim());
    if (idx < 0 || idx >= batches.length) return { ok: false, error: `Batch not found: ${batchSelector}` };

    const targetBatch = batches[idx];
    if (this._loopRunning) {
      this.pauseSprint(`Paused to apply ${cleanAction} on Batch ${targetBatch.id}.`);
      this._loopRunning = false;
      this._activeLoopPromise = null;
    }
    const ledgerRes = await this._syncServerLedger({
      op: cleanAction, sprintId: this.state.plan.sprint_id, batchId: targetBatch.id,
    });
    if (ledgerRes?.data?.ledger?.batches) {
      const coordCls = await this._resolveCoordinatorClass();
      coordCls.syncPlanWithServerUpdates?.(this, [], ledgerRes.data.ledger);
      batches = this.state.plan.batches || [];
      const refreshedIdx = batches.findIndex((b) => b.id === targetBatch.id);
      if (refreshedIdx >= 0) idx = refreshedIdx;
    }

    const completed = new Set(this.state.completedBatchIds || []);
    const skipped = new Set(this.state.skippedBatchIds || []);
    if (cleanAction === "start_here") {
      const allowedPriorIds = new Set(batches.slice(0, idx).map((b) => b.id));
      for (let i = idx; i < batches.length; i++) {
        completed.delete(batches[i].id);
        skipped.delete(batches[i].id);
      }
      for (const cid of Array.from(completed)) {
        if (cid !== "0" && !allowedPriorIds.has(cid)) completed.delete(cid);
      }
      this.state.plan.currentBatchIndex = idx;
      this.state.inFinalAllGate = false;
      SprintExecutionGatekeeper.resetBatchGateProgress(this.state, targetBatch.id);
      this.state.resumeQuarantineRepairCount = 0;
      this.state.pendingOutbound = null;
      this.state.batchStartedAtEpoch = this._wallEpochMs();
      SprintTurnWatermarkGuard.applyStartHereTurnWatermark(this, targetBatch);
      this._setStatus(
        SprintController.STATUS.PAUSED,
        `Positioned at Batch ${targetBatch.id} — click Resume to execute.`
      );
    } else {
      if (cleanAction === "mark_done") { completed.add(targetBatch.id); skipped.delete(targetBatch.id); }
      else { skipped.add(targetBatch.id); completed.delete(targetBatch.id); }
      if (idx === this.state.plan.currentBatchIndex) {
        let nextIdx = idx + 1;
        while (nextIdx < batches.length && (completed.has(batches[nextIdx].id) || skipped.has(batches[nextIdx].id))) {
          nextIdx += 1;
        }
        SprintExecutionGatekeeper.resetBatchGateProgress(this.state, nextIdx < batches.length ? batches[nextIdx].id : null);
        this.state.resumeQuarantineRepairCount = 0;
        this.state.pendingOutbound = null;
        if (nextIdx >= batches.length) {
          this.state.inFinalAllGate = true;
          this._setStatus(SprintController.STATUS.PAUSED, `All batches marked complete — click Resume for final --all gate.`);
        } else {
          this.state.plan.currentBatchIndex = nextIdx;
          this.state.inFinalAllGate = false;
          this.state.batchStartedAtEpoch = this._wallEpochMs();
          this._setStatus(
            SprintController.STATUS.PAUSED,
            `Batch ${targetBatch.id} ${cleanAction === "mark_done" ? "marked DONE" : "skipped"} — next is Batch ${batches[nextIdx].id}.`
          );
        }
      }
    }

    this.state.completedBatchIds = Array.from(completed);
    this.state.skippedBatchIds = Array.from(skipped);
    this._persistState();
    this._emitStateChange();
    this.onRefreshDom();
    return {
      ok: true, action: cleanAction, batchId: targetBatch.id,
      currentBatchIndex: this.state.plan.currentBatchIndex, inFinalAllGate: this.state.inFinalAllGate,
    };
  }

  /** Submits a staged unsent prompt after a 1-click quota override. */
  async resumeFromQuotaOverride(stripGearTag = false) {
    if (!this.hasPlanOrSeed()) return false;
    const pending = this.state.pendingOutbound, baseline = await this._captureTurnBaseline();
    if (typeof this.runtimeMessenger === "function") {
      const trigRes = await this.runtimeMessenger({ type: GemxConfig.MSG.TRIGGER_SEND_IN_TAB, stripGearTag: Boolean(stripGearTag) });
      if (!trigRes || !trigRes.ok) throw new Error((trigRes && trigRes.error) || "Failed to trigger quota-override send in tab.");
    }
    if (!stripGearTag && pending && pending.gear) this.onVerifiedEffort(pending.gear);
    const verifiedModel = SprintController._normalizeVerifiedModel(pending?.model || this.state.lastOutbound?.model);
    if (verifiedModel && !this.state.activeModel) this.state.activeModel = verifiedModel;
    this.state.pendingOutbound = null;
    this.state.stagedBySprintInComposer = null;
    if (this._loopRunning && !this.isRunning()) this._cancelActiveLoop();
    this._persistState();
    return await this._launchDriver({ type: "WAIT_STREAM", baseline, outboundCtx: pending || this.state.lastOutbound });
  }

  /** Applies validated server sprint_updates payloads onto the active runtime plan and manual actions. */
  applyServerSprintUpdates(sprintUpdates = []) {
    return SprintExecutionGatekeeper.syncPlanWithServerUpdates(this, sprintUpdates, null);
  }

  /** Resumes sprint continuation automatically after manual Apply, Force Overwrite, 422, or Quarantine promote. */
  async notifyManualBlockResolved(block, ingestData) {
    if (ingestData) {
      SprintRecoveryCleaner.recordAndCheckTestWatermark(this.state, ingestData, { kind: "ingest" });
      StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ ctrl: this, block, trigger: "apply_success" });
      if (this.hasPlan() && !SprintExecutionGatekeeper._isBatchCallbackTokenValid(this, SprintExecutionGatekeeper._captureBatchCallbackToken(this), { data: ingestData })) {
        return false;
      }
      if (ingestData.updated_sha12 && typeof this.injector?.recordAppliedHashes === "function") {
        this.injector.recordAppliedHashes(ingestData.updated_sha12);
      }
      QuarantineRepairController.resetControllerQuarantineState(this);
      const coordCls = await this._resolveCoordinatorClass();
      coordCls.prepareManualOrHaltedRecovery(this, "manual_apply", block);
      if (Array.isArray(ingestData.sprint_updates) && ingestData.sprint_updates.length > 0) {
        this.applyServerSprintUpdates(ingestData.sprint_updates);
      }
    }
    if (!this.hasPlan() || !ingestData) return false;
    const resumableStatuses = new Set([
      SprintController.STATUS.PAUSED, SprintController.STATUS.PAUSED_CONFLICT,
      SprintController.STATUS.PAUSED_HIGH_RISK, SprintController.STATUS.PAUSED_QUARANTINE,
      SprintController.STATUS.PAUSED_INCOMPLETE_FILES, SprintController.STATUS.PAUSED_MISSING_FILES,
      SprintController.STATUS.PAUSED_STREAM_ERROR,
      SprintController.STATUS.HALTED_MAX_DEBUG, SprintController.STATUS.HALTED_HARD_STOP,
    ]);
    if (!resumableStatuses.has(this.state.status)) return false;
    SprintRecoveryCleaner.clearBeforeManualResume({
      ctrl: this, hud: this.hud, doc: this.doc, injector: this.injector, block, turnNumber: block?.turnNumber, ackServer: true,
    });
    const cleanBlock = block ? { ...block, sprintUpdatePayloads: [], hasSprintUpdateBlock: false } : null;
    const cleanIngestData = Array.isArray(ingestData.sprint_updates) ? { ...ingestData, sprint_updates: [] } : ingestData;
    return await this._launchDriver({ type: "CONTINUE_AFTER_INGEST", block: cleanBlock, ingestData: cleanIngestData });
  }

  /** Resumes stream monitoring after an interactive [PROBE] or [READ] Run & Send completes during a sprint. */
  async notifyProbeCompleted(eventPayload = {}) {
    if (!this.hasPlanOrSeed() || !eventPayload || !eventPayload.sent) return false;
    if (!this.isPaused()) return false;

    if (this.hasSeed() && !this.hasPlan()) {
      this.state.discoveryTurnCount = (Number(this.state.discoveryTurnCount) || 0) + 1;
    } else {
      this.state.probeSubturnCount = (Number(this.state.probeSubturnCount) || 0) + 1;
    }
    this.state.pendingBlockId = null;
    this._persistState();

    const baseline =
      this._lastProbeSentBaseline ||
      eventPayload.baseline ||
      (await this._captureTurnBaseline());
    this._lastProbeSentBaseline = null;

    return await this._launchDriver({
      type: "WAIT_STREAM",
      baseline,
      outboundCtx: this.state.lastOutbound,
    });
  }

  /** Grants a 1-outbound-turn context lease at >= 750k or Turn >= 24 below the 780k hard wall. */
  async proceedOneMoreTurnHere() {
    return await SprintContextGate.proceedOneMoreTurnHere(this);
  }

  /** Packs remaining sprint context and spawns one fresh Gemini tab. */
  async spawnFreshChatAndContinue() {
    this._chatActiveModelHint = null;
    return await SprintContextGate.spawnFreshChatAndContinue(this);
  }

  /** Focuses the spawned continuation tab (state.handoffTabId) via GEMX_FOCUS_TAB. */
  async focusContinuationTab(explicitTabId = null) {
    const targetTabId = explicitTabId ?? this.state?.handoffTabId ?? null;
    if (targetTabId === null || targetTabId === undefined || targetTabId === "") {
      return { ok: false, error: "No continuation tab ID recorded." };
    }
    if (typeof this.runtimeMessenger !== "function") {
      return { ok: false, error: "Extension background relay unavailable." };
    }
    const res = await this.runtimeMessenger({
      type: GemxConfig.MSG.FOCUS_TAB,
      tabId: targetTabId,
      focusWindow: true,
    });
    if (!res || !res.ok) {
      const errMsg = res?.error || `Unable to focus Tab #${targetTabId}.`;
      this.onNotify(`Focus tab error: ${errMsg}`, true);
      return { ok: false, tabId: targetTabId, error: errMsg };
    }
    return { ok: true, tabId: targetTabId };
  }

  /** Hydrates a fresh tab from a handoff payload, delegating Stage-0 seeds to seedDiscoveryFromLaunch. */
  async seedStateFromHandoff(seedPayload = {}) {
    if (!seedPayload || typeof seedPayload !== "object") return false;
    if (seedPayload.warmupPending && seedPayload.sent !== false) {
      const baseline = seedPayload.baseline || { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: this._now() };
      const wu = WarmupHandshakeHelper.initWarmingTabState(this, seedPayload, { baseline });
      if (wu.ok) { void this._launchDriver({ type: "WAIT_STREAM", baseline, outboundCtx: wu.initialStep }); return true; }
    }
    if (!seedPayload.plan && (seedPayload.seedManifest || seedPayload.seed || seedPayload.payload)) return await this.seedDiscoveryFromLaunch(seedPayload);
    if (!seedPayload.plan) return false;
    const pendingIn = seedPayload.pendingOutbound && typeof seedPayload.pendingOutbound === "object" ? seedPayload.pendingOutbound : null;
    const stageErr = String(seedPayload.stageError || pendingIn?.stageError || seedPayload.lastError || "").trim();
    const isPausedRecovery = Boolean(seedPayload.staged === false && (seedPayload.status === SprintController.STATUS.PAUSED || pendingIn || stageErr));
    if (seedPayload.contextInvalidated === true || (seedPayload.staged === false && !isPausedRecovery)) { if (seedPayload.error) this.onNotify(seedPayload.error, true); return false; }
    this.syncSessionScopeIfChanged();
    const plan = seedPayload.plan, isDesign = SprintArchetypeHelper.isDesignBlockedForYolo(plan);
    const incomingId = String(plan.sprint_id || "").trim(), activeId = this.state.plan?.sprint_id || this.state.seedManifest?.sprint_id || "";
    if (this._loopRunning && this.isRunning() && incomingId && activeId === incomingId) return true;
    if (isDesign) this.yoloAutoStart = false; else if (seedPayload.yoloAutoStart !== undefined) this.yoloAutoStart = Boolean(seedPayload.yoloAutoStart);
    const completedIds = Array.isArray(seedPayload.completedBatchIds) ? seedPayload.completedBatchIds.slice() : [];
    const mergedActions = SprintExecutionGatekeeper._dedupeManualActions(plan.manual_actions || [], seedPayload.manualActions || []);
    plan.manual_actions = mergedActions;
    const sent = Boolean(seedPayload.sent) && !isDesign && !isPausedRecovery;
    if (!sent) this._cancelActiveLoop();
    const rawCode = String(seedPayload.statusCode || "").trim().toUpperCase();
    const isQuotaDowngraded = Boolean(!sent && (rawCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED || (!rawCode && seedPayload.quotaDowngraded === true)));
    const baseline = seedPayload.baseline || { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: this._now() };
    const firstBatch = plan.batches?.[Number(plan.currentBatchIndex) || 0] || plan.batches?.[0] || null;
    const rawGear = SprintPlanReducer.normalizeGear(pendingIn?.gear || seedPayload.gear || seedPayload.nextGear || firstBatch?.gear, "MED") || "MED";
    const sTier = pendingIn?.tier || seedPayload.tier || firstBatch?.tier || plan.tier || "", sModel = pendingIn?.model || seedPayload.model || firstBatch?.model || plan.model || "", sSwitch = Boolean(pendingIn?.allowFamilySwitch || seedPayload.allowFamilySwitch);
    const routed = sTier || sModel || rawGear === "XHIGH" ? ModelTierExecutionHelper.resolveBatchRouting({ tier: sTier, model: sModel, gear: rawGear, allowFamilySwitch: sSwitch }, { freshChat: true }) : null;
    const handoffPromptText = String(pendingIn?.prompt || seedPayload.handoffPrompt || seedPayload.seedPrompt || "");
    const handoffSpecs = Array.isArray(pendingIn?.fileSpecs) ? pendingIn.fileSpecs : Array.isArray(seedPayload.handoffFileSpecs) ? seedPayload.handoffFileSpecs : Array.isArray(seedPayload.seedFileSpecs) ? seedPayload.seedFileSpecs : [];
    const outboundRecord = { gear: routed ? routed.gear : rawGear, ...(routed?.tier || sTier ? { tier: routed?.tier || sTier } : {}), ...(routed?.model || sModel ? { model: routed?.model || sModel } : {}), ...(sSwitch || routed?.allowFamilySwitch ? { allowFamilySwitch: true } : {}), prompt: handoffPromptText, fileSpecs: handoffSpecs, outboundKind: pendingIn?.outboundKind || "handoff_turn1", baseline };
    const nowEpoch = this._wallEpochMs(), sprintEpoch = Number(seedPayload.sprintStartedAtEpoch) || nowEpoch, firstBatchId = firstBatch?.id || "1";
    const effAutonomy = isDesign ? "manual" : SprintPlanReducer.normalizeAutonomyMode(seedPayload.autonomyMode, "yolo") || "yolo";
    const activeModel = sent ? (SprintController._normalizeVerifiedModel(seedPayload.activeModel || sModel) || routed?.model || null) : SprintController._normalizeVerifiedModel(seedPayload.activeModel);
    const pauseDetail = stageErr ? `Sprint handoff paused (${stageErr}) — click Resume to retry.` : "Sprint handoff staged unsent — click Submit, Resume, or Send Override.";
    this.state = {
      ...SprintController.createDefaultState(), status: sent ? SprintController.STATUS.STREAMING : isQuotaDowngraded ? SprintController.STATUS.PAUSED_QUOTA : SprintController.STATUS.PAUSED,
      statusDetail: sent ? `Streaming Batch ${firstBatchId} in fresh chat…` : pauseDetail, ...(stageErr && !sent ? { lastError: stageErr } : {}),
      plan, autonomyMode: effAutonomy, activeModel, maxDiscoveryTurns: plan.max_discovery_turns ?? GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS,
      manualActions: mergedActions, completedBatchIds: completedIds, sprintStartedAtEpoch: sprintEpoch, batchStartedAtEpoch: nowEpoch, lastOutbound: outboundRecord, pendingOutbound: sent ? null : outboundRecord,
      stagedBySprintInComposer: sent || seedPayload.staged === false ? null : SprintController.buildStagedPromptToken(handoffPromptText, outboundRecord.gear, outboundRecord.outboundKind, baseline),
    };
    this._recordOutboundTurnSpecs(outboundRecord, baseline); this._syncHeartbeatRegistration(!sent); this._persistState(); this._emitStateChange();
    if (sent) void this._launchDriver({ type: "WAIT_STREAM", baseline, outboundCtx: outboundRecord });
    return true;
  }

  async _syncChronologicalUnappliedBlocksOnResume(turns = [], verifiedRels = [], opts = {}) {
    if (!this.hasPlan() || !this.bridge || typeof this.bridge.ingestCapture !== "function") {
      return { appliedCount: 0, lastBlock: null, lastIngestData: null, halted: false };
    }
    const minTurn = Math.max(Number(this.state.batchStartTurnNumber) || 0, Number(this.state.manifestTurnNumber) || 0);
    const verifiedSet = new Set((verifiedRels || []).map((p) => SprintPlanReducer.normalizeRelPath(p)).filter(Boolean));
    const inStage4 = Boolean(this.state.inFinalAllGate);
    const { fresh: eligible, stale } = SprintBatchHydrator.partitionUnappliedBlocks(turns, {
      minTurn, lastProcessedTurnNumber: Number(this.state.lastProcessedTurnNumber) || 0,
      lastProcessedTurnSig: String(this.state.lastProcessedTurnSig || ""),
      startHereWatermarkTurn: Number(this.state.startHereWatermarkTurn) || 0,
      skippedBlockIds: this.state.skippedHistoricalBlockIds,
      verifiedRels, hasAppliedFn: (bid) => this._hasBlockApplied(bid),
      inFinalAllGate: inStage4, awaitingInitialStageCommit: Boolean(this._awaitingInitialStageCommit),
    });
    SprintBatchHydrator.resolveSupersededBlocks(this, stale);
    if (eligible.length === 0) return { appliedCount: 0, lastBlock: null, lastIngestData: null, halted: false };
    const maxEligibleTurn = eligible.reduce((mx, it) => Math.max(mx, it.turnNumber), 0);
    let appliedCount = 0, lastBlock = null, lastIngestData = null;
    const hadPriorQuar = Boolean(opts.priorQuarantineActive || this.state.inQuarantineRepair);
    for (const item of eligible) {
      const { block, normFiles, turnNumber } = item;
      if (hadPriorQuar && turnNumber < maxEligibleTurn && this._quarantinedBlockIds instanceof Set && this._quarantinedBlockIds.has(block.blockId)) continue;
      const hasUpd = Boolean(block.hasSprintUpdateBlock || (block.channels || []).includes("SPRINT_UPDATE"));
      const bypassVer = SprintRepairPromotionGuard.shouldBypassVerifiedSkip(item, turns, { inFinalAllGate: inStage4 });
      if (!bypassVer && !hasUpd && normFiles.length > 0 && !block.hasIncompletePart && normFiles.every((f) => verifiedSet.has(f))) {
        SprintBatchHydrator.resolveSupersededBlocks(this, [item]);
        continue;
      }
      this.onBlockStateUpdate?.(block.blockId, { busy: true, badgeText: "⏳ Auto-Sprint applying via hodo…", badgeTone: "info" });
      const wrapped = FIVE_TICKS + "text\n" + SprintController._stripOuterCaptureFence(block.rawText || "") + "\n" + FIVE_TICKS + "\n";
      const batchId = (this.getCurrentBatch() && this.getCurrentBatch().id) || "resume";
      const shouldMergeQuar = Boolean(this.state.inQuarantineRepair || (hadPriorQuar && !(this._quarantinedBlockIds instanceof Set && this._quarantinedBlockIds.has(block.blockId))));
      const res = await this.bridge.ingestCapture(wrapped, {
        sourceLabel: `gemx-resume-${batchId}-t${turnNumber}`, baseHashes: this.getLedger()?.activeBaseHashes || null,
        forceOverwrite: false, allowHighRisk: false, authorizedControlPlaneFiles: this.state.plan?.authorizedControlPlaneFiles || null,
        mergeQuarantine: shouldMergeQuar, syncCommonTargets: this._computeSyncCommonTargets(normFiles), runTests: false,
      });
      if (!res || !res.ok || !res.data || (res.status && res.status !== 200)) {
        const isConflict = Boolean(res?.status === 409 && res.data?.conflict), isHighRisk = Boolean(res?.status === 422 && res.data?.high_risk_blocked);
        const isQuar = Boolean(res?.data?.quarantined || ((res?.status === 400 || res?.status === 422) && !isHighRisk));
        const errMsg = res?.data?.error || res?.error || "Resume ingest paused";
        this.onBlockStateUpdate?.(block.blockId, {
          busy: false, conflict: isConflict, highRiskBlocked: isHighRisk, quarantined: isQuar,
          quarantineInfo: res?.data?.quarantine || null, quarantineErrors: res?.data?.errors || [],
          pendingSource: isQuar ? "quarantine" : isConflict || isHighRisk ? "ingest" : null, badgeText: errMsg, badgeTone: "err",
        });
        this.state.pendingBlockId = block.blockId;
        const pauseSt = isConflict ? SprintController.STATUS.PAUSED_CONFLICT : isHighRisk ? SprintController.STATUS.PAUSED_HIGH_RISK : isQuar ? SprintController.STATUS.PAUSED_QUARANTINE : SprintController.STATUS.PAUSED;
        this._setStatus(pauseSt, errMsg);
        return {
          appliedCount, lastBlock, lastIngestData, halted: true,
          haltKind: isConflict ? "conflict" : isHighRisk ? "high_risk" : isQuar ? "quarantine" : "error",
          failedBlock: block, failedTurnNumber: turnNumber, failedResponse: res,
        };
      }
      SprintRecoveryCleaner.recordAndCheckTestWatermark(this.state, res.data, { kind: "ingest" });
      this._recordAppliedBlockIds([block], turnNumber);
      this._quarantinedBlockIds?.delete?.(block.blockId);
      QuarantineRepairController.resetControllerQuarantineState(this);
      if (res.data.updated_sha12) this.injector?.recordAppliedHashes?.(res.data.updated_sha12);
      for (const wf of res.data.written_files || normFiles) {
        const nw = SprintPlanReducer.normalizeRelPath(wf);
        if (nw && !block.hasIncompletePart) {
          verifiedSet.add(nw);
          if (!this.state.verifiedBatchFiles.includes(nw)) this.state.verifiedBatchFiles.push(nw);
        }
      }
      if (Array.isArray(res.data.sprint_updates) && res.data.sprint_updates.length > 0) this.applyServerSprintUpdates(res.data.sprint_updates);
      else if (hasUpd && Array.isArray(block.sprintUpdatePayloads)) this.applyServerSprintUpdates(block.sprintUpdatePayloads);
      const sumTxt = SprintController._formatIngestCountsSummary(res.data.counts);
      this.onBlockStateUpdate?.(block.blockId, {
        busy: false, conflict: false, highRiskBlocked: false, quarantined: false, quarantineInfo: null,
        quarantineErrors: [], pendingSource: null, badgeText: `✅ Sprint Applied (${sumTxt})`, badgeTone: "ok",
      });
      appliedCount += 1;
      lastBlock = block;
      lastIngestData = res.data;
    }
    if (appliedCount > 0 && this.state.pendingOutbound?.outboundKind === "stream_retry") {
      this.state.pendingOutbound = null;
      this.state.streamRetryCount = 0;
    }
    this._persistState();
    return { appliedCount, lastBlock, lastIngestData, halted: false };
  }

  async _resolveResumeDiskStep(turns, coordCls, wasQuarantine, clearGateCounters, hasUnprocessedTurn = false) {
    let diskReconcile = await this._reconcileCurrentBatchWithDisk();
    if (diskReconcile.allBatchesComplete) { clearGateCounters(); return { step: { type: "RUN_FINAL_ALL_GATE" }, diskReconcile }; }
    if (diskReconcile.allVerified && !hasUnprocessedTurn && SprintExecutionGatekeeper._hasNewDiskWritesSinceLastTest(this)) { clearGateCounters(); return { step: { type: "RUN_BATCH_TESTS" }, diskReconcile }; }

    const syncRes = await this._syncChronologicalUnappliedBlocksOnResume(turns, this.state.verifiedBatchFiles, { priorQuarantineActive: wasQuarantine });
    if (syncRes.halted) {
      const haltStep = await coordCls.handleResumeSyncHalt?.(this, syncRes, turns);
      return { step: haltStep || null, haltedPaused: !haltStep, diskReconcile };
    }
    if (syncRes.appliedCount > 0 || (diskReconcile.allVerified && hasUnprocessedTurn)) {
      if (syncRes.appliedCount > 0) diskReconcile = await this._reconcileCurrentBatchWithDisk();
      if (diskReconcile.allBatchesComplete) { clearGateCounters(); return { step: { type: "RUN_FINAL_ALL_GATE" }, diskReconcile }; }
      const curAfterSync = this.getCurrentBatch();
      const evAfterSync = curAfterSync ? SprintPlanReducer.evaluateBatchFiles(curAfterSync, this.state.verifiedBatchFiles) : null;
      if ((diskReconcile.allVerified || evAfterSync?.complete) && SprintExecutionGatekeeper._hasNewDiskWritesSinceLastTest(this)) { clearGateCounters(); return { step: { type: "RUN_BATCH_TESTS" }, diskReconcile }; }
      if (syncRes.lastIngestData && !diskReconcile?.hasIncompleteParts) {
        const cleanBlk = syncRes.lastBlock ? { ...syncRes.lastBlock, sprintUpdatePayloads: [], hasSprintUpdateBlock: false } : null;
        const cleanIng = Array.isArray(syncRes.lastIngestData.sprint_updates) ? { ...syncRes.lastIngestData, sprint_updates: [] } : syncRes.lastIngestData;
        return { step: { type: "CONTINUE_AFTER_INGEST", block: cleanBlk, ingestData: cleanIng }, diskReconcile };
      }
    }
    return { step: null, diskReconcile };
  }

  /** Reconciles SprintStateLedger, disk hashes, and DOM blocks and resumes cleanly. */
  async resumeSprint() {
    if (!this.hasPlanOrSeed()) { this.onNotify("No active sprint plan or seed to resume.", true); return false; }
    if (this._loopRunning) {
      if (!this.isRunning()) this._cancelActiveLoop();
      else { this.onNotify("Sprint is already actively running.", false); return true; }
    }
    this._explicitKeepAwakeNext = true;
    SprintExecutionGatekeeper._bindReadControllerScope(this);
    if (this.state.status === SprintController.STATUS.PAUSED_CONTEXT_GATE && this.hasPlan()) return await this.proceedOneMoreTurnHere();
    this.state.quotaWindowResumeAt = null;
    const prevDetail = this.state.statusDetail || "", resumeMsg = "Resuming sprint — reconciling disk ledger...";
    this._resumePending = true; this.state.statusDetail = resumeMsg; this._emitStateChange();
    let launched = false;
    try {
      const coordCls = await this._resolveCoordinatorClass();
      const { wasHalted, wasHardStop, wasQuarantine } = coordCls.prepareManualOrHaltedRecovery(this, "resume");
      this.onRefreshDom();
      const turns = this.getTurns() || [], lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
      const armedBaseline = await SprintExecutionGatekeeper.detectActiveStreamForResume(this, turns, lastTurn);
      if (armedBaseline) { launched = true; return await this._launchDriver({ type: "WAIT_STREAM", baseline: armedBaseline, outboundCtx: this.state.lastOutbound }); }
      if (this.state.status === SprintController.STATUS.AWAITING_MANUAL_ACTIONS) {
        this.onOpenSprintDrawer?.();
        this.onNotify("Verify host actions in the Sprint Drawer (or send the staged confirmation prompt) to complete the sprint.", false);
        return true;
      }
      if (wasHardStop) {
        Object.assign(this.state, { hardStopRetryCount: 0, hardStopRetryTurns: {} });
        if (lastTurn && HARD_STOP_TEXT_RE.test(lastTurn.rawVisibleText || "")) {
          SprintTurnWatermarkGuard.recordProcessedTurn(this.state, lastTurn);
          if (!this.state.pendingOutbound && this.state.lastOutbound?.prompt) this.state.pendingOutbound = { ...this.state.lastOutbound, outboundKind: "hard_stop_retry" };
        }
        this._persistState();
      }
      const clearGateCounters = () => {
        Object.assign(this.state, { pendingOutbound: null, stagedBySprintInComposer: null, inQuarantineRepair: false, syntaxRepairAttempts: 0, resumeQuarantineRepairCount: 0, missingFilesPromptCount: 0 });
        if (wasHalted) Object.assign(this.state, { testRepairAttempts: 0, inTestRepair: false });
        this._persistState();
      };
      if (this.state.status === SprintController.STATUS.PAUSED_INCOMPLETE_FILES || this.state.status === SprintController.STATUS.PAUSED_MISSING_FILES) {
        this.state.missingFilesPromptCount = 0; this._persistState();
      }
      const inDiscovery = this.hasSeed() && !this.hasPlan();
      const hasUnprocessedTurn = SprintExecutionGatekeeper._hasUnprocessedSettledTurn(this, turns, lastTurn, inDiscovery);
      const isRepairDisc = Boolean(hasUnprocessedTurn && (this.state.inTestRepair || this.state.inQuarantineRepair) && !lastTurn.captureBlocks.some((b) => b?.channels?.includes("FILE") || b?.channels?.includes("PATCH")));
      let diskReconcile = null;
      if (this.hasPlan() && !this.state.inFinalAllGate && !isRepairDisc) {
        const resDisk = await this._resolveResumeDiskStep(turns, coordCls, wasQuarantine, clearGateCounters, hasUnprocessedTurn);
        diskReconcile = resDisk.diskReconcile;
        if (resDisk.haltedPaused) return false;
        if (resDisk.step) { launched = true; return await this._launchDriver(resDisk.step); }
      }
      if (hasUnprocessedTurn) {
        const poll = { hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: false, thinkingActive: false, hasBottomActionBar: lastTurn.hasBottomActionBar !== false, visibleChars: lastTurn.visibleOutputChars || 0, thoughtChars: lastTurn.thinking?.thoughtChars || 0, activeErrorTexts: [], quotaErrorDetected: false, hardStopDetected: false, inlineErrorDetected: false, streamErrorDetected: false };
        launched = true; return await this._launchDriver({ type: "EVALUATE_LAST_TURN", poll, outboundCtx: this.state.lastOutbound });
      }
      if (diskReconcile?.hasIncompleteParts && diskReconcile.pendingParts.length > 0 && this.state.pendingOutbound?.outboundKind !== "part_continue") {
        Object.assign(this.state, { pendingOutbound: null, stagedBySprintInComposer: null }); this._persistState();
        launched = true; return await this._launchDriver(this._buildPartContinueStep(diskReconcile.data, null));
      }
      if (this.state.pendingOutbound) {
        const pending = this.state.pendingOutbound;
        const isRetrySt = [SprintController.STATUS.PAUSED_QUOTA, SprintController.STATUS.PAUSED_QUOTA_WINDOW, SprintController.STATUS.PAUSED_STREAM_ERROR].includes(this.state.status);
        Object.assign(this.state, { pendingOutbound: null, stagedBySprintInComposer: null }); this._persistState();
        launched = true;
        return await this._launchDriver({
          type: "SEND_OUTBOUND", gear: pending.gear, ...(pending.model ? { model: pending.model } : {}),
          ...(pending.tier ? { tier: pending.tier } : {}), ...(pending.allowFamilySwitch ? { allowFamilySwitch: true } : {}),
          prompt: pending.prompt, fileSpecs: pending.fileSpecs || [], outboundKind: pending.outboundKind || (isRetrySt ? "resume_retry" : "resume"),
        });
      }
      if (inDiscovery) { launched = true; return await this._launchDriver({ type: "SEND_SEED_PLAN" }); }
      if (this.state.inFinalAllGate) { launched = true; return await this._launchDriver({ type: "RUN_FINAL_ALL_GATE" }); }
      const curBatch = this.getCurrentBatch();
      if (curBatch && (this.state.verifiedBatchFiles || []).length > 0) {
        const missingStep = this._handleIncompleteBatchFiles();
        if (missingStep) { launched = true; return await this._launchDriver(missingStep); }
        return true;
      }
      launched = true; return await this._launchDriver({ type: "SEND_BATCH_STEP" });
    } finally {
      this._resumePending = false;
      if (!launched && this.state.statusDetail === resumeMsg) this.state.statusDetail = prevDetail;
      this._emitStateChange();
    }
  }
}
