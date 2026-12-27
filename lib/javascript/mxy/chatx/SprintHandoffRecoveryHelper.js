/**
 * Coordinates pre-gate Mode B draining, Turn-24/28 intra-batch debug leases,
 * tabId-keyed session backup, parent respawn/reclaim, and 180s stall recovery.
 */

import { FailedTurnRecoveryTracker } from "./FailedTurnRecoveryTracker.js";
import { GemxConfig } from "./GemxConfig.js";
import { PromptAttachmentInjector } from "./PromptAttachmentInjector.js";
import { SprintPlanLedgerSync } from "./SprintPlanLedgerSync.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";
import { SprintRepairDiskGuard } from "./SprintRepairDiskGuard.js";
import { SprintSettlementRechecker } from "./SprintSettlementRechecker.js";
import { StagedDraftRevoker } from "./StagedDraftRevoker.js";

const INTRA_BATCH_OUTBOUND_RE =
  /^(?:repair_|quarantine_repair|oo_trim|probe_reply|read_reply|read_probe_reply|batch_read_reply|batch_read_probe_reply|part_continue|missing_files|stream_retry|hard_stop_retry|burst_retry|discovery_)/i;
const THOUGHT_COMPLETED_RE =
  /\b(?:thought\s+for\s+\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes)|thinking\s+complete|finished\s+thinking)\b/i;
const THOUGHT_ACTIVE_LABEL_RE =
  /\b(?:thinking|reasoning|analyzing|drafting|planning|show\s+thinking)\b/i;
const ROOT_SLOT_RE = /^\/u\/(\d+)\/app(?:\/|$)/;
const BUSY_SESSION_STATUSES = new Set([
  "DISCOVERING",
  "RUNNING",
  "STREAMING",
  "APPLYING",
  "TESTING",
  "HANDOFF_PACKING",
]);

/** Manages Turn-28 leases, pre-gate drains, session backups, and stall recovery. */
export class SprintHandoffRecoveryHelper {
  static TURN_SOFT_GATE = 24;
  static TURN_INTRA_BATCH_CAP = 28;
  static GREEN_CONTEXT_MAX_TOKENS = 650000;
  static THINKING_STALL_TIMEOUT_MS = 600000;
  static SESSION_KEY_PREFIX = "wmcGemxPrePromoSprint_v1::tab:";
  static LABEL_RESPAWN_CONTINUATION = "🔀 Respawn Continuation Chat";
  static LABEL_RECLAIM_AND_RESUME = "↩️ Reclaim & Resume Here";

  static _extractAccountSlot(scopePath = "") {
    const clean = String(scopePath || "").trim();
    if (!clean) return null;
    const m = clean.match(ROOT_SLOT_RE);
    if (m) return Number(m[1]);
    return clean === "/app" || clean.startsWith("/app/") ? 0 : null;
  }

  static _resolveTurnCount(ctrl, ledger = null) {
    const turns = typeof ctrl?.getTurns === "function" ? ctrl.getTurns() || [] : [];
    let domMax = Array.isArray(turns) ? turns.length : 0;
    for (const t of Array.isArray(turns) ? turns : []) {
      domMax = Math.max(
        domMax,
        Math.trunc(Number(t?.turnNumber) || 0),
        Math.trunc(Number(t?.telemetry?.reportedTurn ?? t?.reportedTurn) || 0)
      );
    }
    const st = ctrl?.state || {};
    return Math.max(
      0,
      domMax,
      Math.trunc(Number(st.turnWatermark) || 0),
      Math.trunc(Number(st.lastProcessedTurnNumber) || 0),
      Math.trunc(Number(st.batchStartTurnNumber) || 0),
      Math.trunc(Number(st.manifestTurnNumber) || 0),
      Math.trunc(Number(ledger?.turnCount) || 0),
      Math.trunc(Number(ledger?.maxKnownTurn) || 0),
      Math.trunc(Number(ctrl?.compactionGuard?.getActiveLedger?.()?.maxKnownTurn) || 0)
    );
  }

  static _hasFrozenThinkingLabel(poll = null) {
    if (!poll || typeof poll !== "object") return false;
    if (poll.completedDuration === true || poll.hasBottomActionBar === true) return false;
    const rawLbl = String(
      poll.thoughtHeaderText ?? poll.thinkingHeaderLabel ?? poll.headerLabel ?? ""
    ).trim();
    if (rawLbl && THOUGHT_COMPLETED_RE.test(rawLbl)) return false;
    if (rawLbl && THOUGHT_ACTIVE_LABEL_RE.test(rawLbl)) return true;
    return Boolean(poll.hasThoughtsContainer && !poll.completedDuration);
  }

  static _resolveSessionArea(sessionArea = null, chromeApi = globalThis.chrome) {
    if (sessionArea && typeof sessionArea === "object") return sessionArea;
    try {
      return chromeApi?.storage?.session || null;
    } catch (_) {
      return null;
    }
  }

  static _hasRuntimeLastError(chromeApi = globalThis.chrome) {
    try {
      return Boolean(chromeApi?.runtime?.lastError || globalThis.chrome?.runtime?.lastError);
    } catch (_) {
      return true;
    }
  }

  static _storageGet(area, key, chromeApi = globalThis.chrome) {
    const readFallback = () => {
      try {
        const raw = globalThis.sessionStorage?.getItem?.(key);
        if (raw) return JSON.parse(raw);
      } catch (_) {}
      const mem = SprintHandoffRecoveryHelper._fallbackSessionMap;
      return mem?.has(key) ? JSON.parse(JSON.stringify(mem.get(key))) : null;
    };
    const blocked = SprintHandoffRecoveryHelper._disallowedAreas;
    if (!area || typeof area.get !== "function" || blocked?.has(area)) {
      return Promise.resolve(readFallback());
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (!settled) { settled = true; resolve(val); }
      };
      const markDisallowedAndFallback = () => {
        if (!SprintHandoffRecoveryHelper._disallowedAreas) SprintHandoffRecoveryHelper._disallowedAreas = new WeakSet();
        SprintHandoffRecoveryHelper._disallowedAreas.add(area);
        done(readFallback());
      };
      try {
        const ret = area.get([key], (items) => {
          if (SprintHandoffRecoveryHelper._hasRuntimeLastError(chromeApi)) {
            markDisallowedAndFallback();
            return;
          }
          const found = items && typeof items === "object" ? items[key] ?? null : null;
          done(found ?? readFallback());
        });
        if (ret && typeof ret.then === "function") {
          ret.then(
            (items) => {
              const found = items && typeof items === "object" ? items[key] ?? null : null;
              done(found ?? readFallback());
            },
            () => markDisallowedAndFallback()
          );
        }
      } catch (_) {
        markDisallowedAndFallback();
      }
    });
  }

  static _storageSet(area, key, value, chromeApi = globalThis.chrome) {
    const writeFallback = () => {
      if (!SprintHandoffRecoveryHelper._fallbackSessionMap) SprintHandoffRecoveryHelper._fallbackSessionMap = new Map();
      SprintHandoffRecoveryHelper._fallbackSessionMap.set(key, JSON.parse(JSON.stringify(value)));
      try { globalThis.sessionStorage?.setItem?.(key, JSON.stringify(value)); } catch (_) {}
      return true;
    };
    const blocked = SprintHandoffRecoveryHelper._disallowedAreas;
    if (!area || typeof area.set !== "function" || blocked?.has(area)) {
      return Promise.resolve(writeFallback());
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok = true) => {
        if (!settled) { settled = true; resolve(Boolean(ok)); }
      };
      const markDisallowedAndFallback = () => {
        if (!SprintHandoffRecoveryHelper._disallowedAreas) SprintHandoffRecoveryHelper._disallowedAreas = new WeakSet();
        SprintHandoffRecoveryHelper._disallowedAreas.add(area);
        done(writeFallback());
      };
      try {
        const ret = area.set({ [key]: value }, () => {
          if (SprintHandoffRecoveryHelper._hasRuntimeLastError(chromeApi)) {
            markDisallowedAndFallback();
            return;
          }
          done(true);
        });
        if (ret && typeof ret.then === "function") {
          ret.then(() => done(true), () => markDisallowedAndFallback());
        }
      } catch (_) {
        markDisallowedAndFallback();
      }
    });
  }

  static _storageRemove(area, key, chromeApi = globalThis.chrome) {
    const removeFallback = () => {
      SprintHandoffRecoveryHelper._fallbackSessionMap?.delete(key);
      try { globalThis.sessionStorage?.removeItem?.(key); } catch (_) {}
      return true;
    };
    const blocked = SprintHandoffRecoveryHelper._disallowedAreas;
    if (!area || typeof area.remove !== "function" || blocked?.has(area)) {
      return Promise.resolve(removeFallback());
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok = true) => {
        if (!settled) { settled = true; resolve(Boolean(ok)); }
      };
      const markDisallowedAndFallback = () => {
        if (!SprintHandoffRecoveryHelper._disallowedAreas) SprintHandoffRecoveryHelper._disallowedAreas = new WeakSet();
        SprintHandoffRecoveryHelper._disallowedAreas.add(area);
        done(removeFallback());
      };
      try {
        const ret = area.remove([key], () => {
          if (SprintHandoffRecoveryHelper._hasRuntimeLastError(chromeApi)) {
            markDisallowedAndFallback();
            return;
          }
          removeFallback();
          done(true);
        });
        if (ret && typeof ret.then === "function") {
          ret.then(() => { removeFallback(); done(true); }, () => markDisallowedAndFallback());
        }
      } catch (_) {
        markDisallowedAndFallback();
      }
    });
  }

  /** Return true when ctrl or opts is in active intra-batch repair or discovery. */
  static isActiveIntraBatchWork(ctrl, opts = {}) {
    const outKind = String(opts?.outboundKind || opts?.pendingOutbound?.outboundKind || "").trim();
    if (opts?.isBatchBoundary === true || outKind === "batch_step") return false;
    if (opts?.activeRepair === true || opts?.activeDiscovery === true) return true;
    if (outKind && INTRA_BATCH_OUTBOUND_RE.test(outKind)) return true;
    const st = ctrl?.state || {};
    if (
      st.inTestRepair ||
      st.inQuarantineRepair ||
      st.in422QuarantineRepair ||
      st.inOoTrim
    ) {
      return true;
    }
    if ((Number(st.testRepairAttempts) || 0) > 0 || (Number(st.syntaxRepairAttempts) || 0) > 0) {
      return true;
    }
    if ((Number(st.probeSubturnCount) || 0) > 0) return true;
    return Boolean(
      ctrl?.isDiscovering?.() || (ctrl?.hasSeed?.() && !ctrl?.hasPlan?.())
    );
  }

  /** Return true when retained context is < 650k GREEN and KV proof is intact. */
  static isGreenAndKvIntact(ctrl, explicitLedger = null) {
    if (String(ctrl?.state?.status || "") === "PAUSED_COMPACTED") return false;
    if (ctrl?.compactionGuard?.lastSummary?.compactedDetected) return false;
    const ledger = explicitLedger || ctrl?.getLedger?.() || null;
    if (!ledger || typeof ledger !== "object") return false;
    if (ledger.compactedDetected || ledger.isCompacted) return false;
    const kvState = String(
      ledger.kvStatus || ledger.kvVerdict || ledger.kvProofStatus || ""
    )
      .trim()
      .toUpperCase();
    if (kvState === "COMPACTED" || kvState === "EVICTED") return false;
    const rawTok = ledger.effectiveContextTokens;
    if (rawTok === undefined || rawTok === null || !Number.isFinite(Number(rawTok))) {
      return false;
    }
    const effTokens = Math.max(0, Number(rawTok));
    const greenCap =
      Number(GemxConfig.CONTEXT?.GREEN_MAX_TOKENS) ||
      SprintHandoffRecoveryHelper.GREEN_CONTEXT_MAX_TOKENS;
    const softGate =
      Number(ledger.softGateTokens) ||
      Number(ctrl?.contextGateTokens) ||
      Number(GemxConfig.SPRINT?.CONTEXT_GATE_TOKENS) ||
      750000;
    if (effTokens >= greenCap || effTokens >= softGate) return false;
    const tokBand = String(ledger.tokenBand || "").trim().toUpperCase();
    return !tokBand || tokBand === "GREEN";
  }

  /** Evaluate Turn-24 batch-boundary soft gate and sticky/Turn-28 intra-batch leases. */
  static evaluateTurnAndContextGate(ctrl, opts = {}) {
    if (!ctrl || ctrl.state?.inFinalAllGate) {
      return { overGate: false, leaseGranted: false, turns: 0, effTokens: 0, reason: "" };
    }
    const inDiscovery = Boolean(ctrl.isDiscovering?.() || (ctrl.hasSeed?.() && !ctrl.hasPlan?.()));
    const rem = typeof ctrl.getRemainingBatches === "function"
      ? ctrl.getRemainingBatches()
      : ctrl.state?.plan?.batches || [];
    if (!inDiscovery && !opts.allowWithoutRemainingBatches && (!Array.isArray(rem) || rem.length === 0)) {
      return { overGate: false, leaseGranted: false, turns: 0, effTokens: 0, reason: "" };
    }
    const ledger = opts.ledger || ctrl.getLedger?.() || null;
    const turns = Number.isFinite(Number(opts.turnCount))
      ? Math.max(0, Math.trunc(Number(opts.turnCount)))
      : SprintHandoffRecoveryHelper._resolveTurnCount(ctrl, ledger);
    const turnSoft = Number(GemxConfig.SPRINT?.TURN_RED_THRESHOLD) || SprintHandoffRecoveryHelper.TURN_SOFT_GATE;
    const turnCap = Number(GemxConfig.SPRINT?.TURN_INTRA_BATCH_LEASE_MAX) || SprintHandoffRecoveryHelper.TURN_INTRA_BATCH_CAP;
    const gateTokens = Number(ledger?.softGateTokens) || Number(ctrl.contextGateTokens) || Number(GemxConfig.SPRINT?.CONTEXT_GATE_TOKENS) || 750000;
    const hardWall = Number(ledger?.hardWallTokens) || Number(GemxConfig.SPRINT?.HARD_WALL_TOKENS) || 780000;
    const effTokens = Math.max(0, Number(ledger?.effectiveContextTokens) || 0);
    const clearSticky = () => {
      if (ctrl.state) Object.assign(ctrl.state, { stickyYellowContextLease: false, stickyYellowLeaseBatchId: "" });
    };
    if (ledger?.compactedDetected || ledger?.isCompacted) {
      clearSticky();
      return { overGate: true, leaseGranted: false, compacted: true, turns, effTokens, reason: "compacted" };
    }
    if (ledger && effTokens >= hardWall) {
      clearSticky();
      return { overGate: true, leaseGranted: false, compacted: false, turns, effTokens, reason: "hard_wall" };
    }
    const intraWork = SprintHandoffRecoveryHelper.isActiveIntraBatchWork(ctrl, opts);
    if (ctrl.state?.stickyYellowContextLease) {
      const curBatchId = String(ctrl.getCurrentBatch?.()?.id || ctrl.state?.plan?.batches?.[ctrl.state?.plan?.currentBatchIndex || 0]?.id || "");
      const leaseBatchId = String(ctrl.state.stickyYellowLeaseBatchId || "");
      if (leaseBatchId && curBatchId && leaseBatchId !== curBatchId) clearSticky();
      else if (intraWork) {
        return { overGate: false, leaseGranted: true, compacted: false, turns, effTokens, reason: "sticky_yellow_lease" };
      }
    }
    if (ledger && effTokens >= gateTokens) {
      return { overGate: true, leaseGranted: false, compacted: false, turns, effTokens, reason: "context_tokens" };
    }
    if (turns < turnSoft) {
      if (!intraWork && ctrl.state?.rotateAfterBatchPass) {
        return { overGate: true, leaseGranted: false, compacted: false, turns, effTokens, reason: "post_lease_batch_pass" };
      }
      return { overGate: false, leaseGranted: false, compacted: false, turns, effTokens, reason: "" };
    }
    if (intraWork && turns < turnCap && SprintHandoffRecoveryHelper.isGreenAndKvIntact(ctrl, ledger)) {
      if (ctrl.state && opts.recordLease !== false) {
        Object.assign(ctrl.state, { intraBatchTurnLeaseActive: true, rotateAfterBatchPass: true, intraBatchLeaseTurn: turns });
      }
      return { overGate: false, leaseGranted: true, compacted: false, turns, turnCap, effTokens, reason: "intra_batch_turn28_lease" };
    }
    return {
      overGate: true, leaseGranted: false, compacted: false, turns, turnCap, effTokens,
      reason: turns >= turnCap ? "turn28_lease_cap" : "turn24_gate",
    };
  }

  /** Clear intra-batch and sticky YELLOW lease flags on batch completion. */
  static clearPostBatchLeaseState(state) {
    if (!state || typeof state !== "object") return { hadPostLeaseRotation: false };
    const hadPostLeaseRotation = Boolean(
      state.rotateAfterBatchPass || state.intraBatchTurnLeaseActive
    );
    Object.assign(state, {
      intraBatchTurnLeaseActive: false,
      rotateAfterBatchPass: false,
      intraBatchLeaseTurn: 0,
      singleTurnContextLease: false,
      stickyYellowContextLease: false,
      stickyYellowLeaseBatchId: "",
    });
    return { hadPostLeaseRotation };
  }

  /** Drain and apply any unapplied settled Mode B blocks before context gates. */
  static async drainSettledBlocksBeforeContextGate(ctrl, opts = {}) {
    if (!ctrl || ctrl._drainingPreGateBlocks || !ctrl.hasPlan?.()) {
      return { drained: false, appliedCount: 0, nextStep: null, ingestData: null };
    }
    ctrl._drainingPreGateBlocks = true;
    try {
      ctrl.onRefreshDom?.();
      const snap = SprintSettlementRechecker.readTurnSnapshot(ctrl);
      const freshBlocks = SprintSettlementRechecker.collectFreshValidModeBBlocks(ctrl, snap.turns);
      const needsSettle =
        opts.allowSettlePoll === true &&
        (SprintSettlementRechecker.isHiddenTab(ctrl) ||
          SprintSettlementRechecker.hasPendingFenceSignals(snap.lastTurn, snap.captureBlocks));
      if (freshBlocks.length === 0 && !needsSettle) {
        return { drained: false, appliedCount: 0, nextStep: null, ingestData: null };
      }
      if (typeof ctrl.bridge?.ingestCapture === "function") {
        const res = await SprintSettlementRechecker.tryAutoIngestSettledBlocksBeforePause(ctrl, {
          provenance: opts.provenance || {},
        });
        if (res?.ingested) {
          const curVer = new Set(
            (ctrl.state?.verifiedBatchFiles || []).map((p) => SprintPlanReducer.normalizeRelPath(p))
          );
          const added = res.writtenFiles || res.ingestData?.written_files || [];
          for (const rel of added) {
            const norm = SprintPlanReducer.normalizeRelPath(rel);
            if (norm) curVer.add(norm);
          }
          if (ctrl.state) ctrl.state.verifiedBatchFiles = Array.from(curVer);
          if (res.ingestData?.updated_sha12) {
            ctrl.injector?.recordAppliedHashes?.(res.ingestData.updated_sha12);
          }
          ctrl._persistState?.();
          return {
            drained: true,
            appliedCount: freshBlocks.length || 1,
            nextStep: res.nextStep || null,
            ingestData: res.ingestData || null,
          };
        }
      } else if (typeof ctrl._syncChronologicalUnappliedBlocksOnResume === "function") {
        const syncRes = await ctrl._syncChronologicalUnappliedBlocksOnResume(
          snap.turns,
          ctrl.state?.verifiedBatchFiles || []
        );
        if ((Number(syncRes?.appliedCount) || 0) > 0) {
          return {
            drained: true,
            appliedCount: syncRes.appliedCount,
            nextStep: null,
            ingestData: syncRes.lastIngestData || null,
          };
        }
      }
      return { drained: false, appliedCount: 0, nextStep: null, ingestData: null };
    } finally {
      ctrl._drainingPreGateBlocks = false;
    }
  }

  /** Format the tabId-isolated chrome.storage.session pre-promotion key. */
  static formatPrePromotionSessionKey(tabId) {
    const num = Number(tabId);
    if (!Number.isInteger(num) || num <= 0 || typeof tabId === "boolean") return "";
    return `${SprintHandoffRecoveryHelper.SESSION_KEY_PREFIX}${num}`;
  }

  /** Save pre-promotion /u/{N}/app sprint state in session storage or fallback. */
  static async savePrePromotionTabState(
    state,
    { tabId = null, scopePath = "", sessionArea = null, chromeApi = globalThis.chrome } = {}
  ) {
    const key = SprintHandoffRecoveryHelper.formatPrePromotionSessionKey(tabId);
    if (!key) return { saved: false, key: "" };
    const area = SprintHandoffRecoveryHelper._resolveSessionArea(sessionArea, chromeApi);
    const cleanScope = String(scopePath || "/app").trim() || "/app";
    if (!PromptAttachmentInjector.isNewChatRootScope(cleanScope)) {
      return { saved: false, key, nonRootScope: true };
    }
    const hasWork = Boolean(state && (state.plan || state.seedManifest) && state.status !== "IDLE");
    if (!hasWork) {
      await SprintHandoffRecoveryHelper._storageRemove(area, key, chromeApi);
      return { saved: false, cleared: true, key };
    }
    const snapshot = JSON.parse(JSON.stringify(state));
    const payload = {
      schemaVersion: 1,
      tabId: Number(tabId),
      rootScope: cleanScope,
      accountSlot: SprintHandoffRecoveryHelper._extractAccountSlot(cleanScope),
      savedAt: Date.now(),
      state: snapshot,
    };
    const ok = await SprintHandoffRecoveryHelper._storageSet(area, key, payload, chromeApi);
    return { saved: ok, key };
  }

  /** Load tabId-scoped pre-promotion sprint state after Cmd+R without pollution. */
  static async loadPrePromotionTabState({
    tabId = null,
    scopePath = "",
    sessionArea = null,
    chromeApi = globalThis.chrome,
    consumeOnPromoted = true,
  } = {}) {
    const key = SprintHandoffRecoveryHelper.formatPrePromotionSessionKey(tabId);
    if (!key) return null;
    const area = SprintHandoffRecoveryHelper._resolveSessionArea(sessionArea, chromeApi);
    const record = await SprintHandoffRecoveryHelper._storageGet(area, key, chromeApi);
    if (!record || typeof record !== "object" || Number(record.tabId) !== Number(tabId)) {
      return null;
    }
    const rawState = record.state;
    if (!rawState || typeof rawState !== "object" || (!rawState.plan && !rawState.seedManifest)) {
      return null;
    }
    const cleanScope = String(scopePath || "").trim();
    if (cleanScope) {
      const wantSlot = SprintHandoffRecoveryHelper._extractAccountSlot(cleanScope);
      if (
        wantSlot !== null &&
        record.accountSlot !== null &&
        record.accountSlot !== undefined &&
        wantSlot !== Number(record.accountSlot)
      ) {
        return null;
      }
      if (consumeOnPromoted && !PromptAttachmentInjector.isNewChatRootScope(cleanScope)) {
        await SprintHandoffRecoveryHelper._storageRemove(area, key, chromeApi);
      }
    }
    const restored = JSON.parse(JSON.stringify(rawState));
    if (BUSY_SESSION_STATUSES.has(String(restored.status || ""))) {
      restored.status = "PAUSED";
      restored.statusDetail = "Restored Turn-1 sprint after page reload — click Resume to continue.";
      if (!restored.pendingOutbound && restored.lastOutbound?.prompt) {
        restored.pendingOutbound = { ...restored.lastOutbound };
      }
    }
    return restored;
  }

  /** Remove tabId-scoped pre-promotion sprint state once promoted or stopped. */
  static async clearPrePromotionTabState({
    tabId = null,
    sessionArea = null,
    chromeApi = globalThis.chrome,
  } = {}) {
    const key = SprintHandoffRecoveryHelper.formatPrePromotionSessionKey(tabId);
    if (!key) return false;
    const area = SprintHandoffRecoveryHelper._resolveSessionArea(sessionArea, chromeApi);
    return await SprintHandoffRecoveryHelper._storageRemove(area, key, chromeApi);
  }

  /** Return true when controller or state represents a handed-off parent tab. */
  static isHandedOffParentState(ctrlOrState) {
    const st = ctrlOrState?.state ? ctrlOrState.state : ctrlOrState;
    if (!st || typeof st !== "object" || (!st.plan && !st.seedManifest)) return false;
    if (st.status === "HANDOFF_PACKING") return false;
    const hasTabId =
      st.handoffTabId !== null && st.handoffTabId !== undefined && st.handoffTabId !== "";
    return Boolean(st.status === "HANDOFF_DONE" || hasTabId);
  }

  /** Reconcile disk and respawn a fresh continuation chat from a parent tab. */
  static async respawnContinuationChat(ctrl) {
    if (!ctrl || !ctrl.hasPlan?.()) return { ok: false, error: "No active sprint plan to respawn." };
    await SprintHandoffRecoveryHelper.drainSettledBlocksBeforeContextGate(ctrl);
    if (typeof ctrl._reconcileCurrentBatchWithDisk === "function") {
      try { await ctrl._reconcileCurrentBatchWithDisk(); } catch (_) {}
    }
    const prep = await SprintPlanLedgerSync.prepareHandoffRemainingManifest(ctrl);
    if (!prep.ok && prep.allBatchesDone) {
      ctrl.onNotify?.(`✅ ${prep.error}`, false);
      return { ok: false, allBatchesDone: true, blocked: true, error: prep.error };
    }
    ctrl._handoffInFlight = false;
    const gateStatus = ctrl.constructor?.STATUS?.PAUSED_CONTEXT_GATE || "PAUSED_CONTEXT_GATE";
    if (ctrl.state) {
      ctrl.state.handoffTabId = null;
      if (ctrl.state.status === "HANDOFF_DONE" || ctrl.state.status === "HANDOFF_PACKING") {
        ctrl._setStatus?.(gateStatus, "Respawning continuation chat from parent tab…");
      }
    }
    return await ctrl.spawnFreshChatAndContinue();
  }

  /** Reclaim sprint ownership in a handed-off parent tab and resume execution. */
  static async reclaimAndResumeHere(ctrl, opts = {}) {
    if (!ctrl || !ctrl.hasPlanOrSeed?.()) {
      return { ok: false, error: "No sprint plan or seed available to reclaim." };
    }
    const ledger = ctrl.getLedger?.() || null;
    const hardWall = Number(ledger?.hardWallTokens) || Number(GemxConfig.SPRINT?.HARD_WALL_TOKENS) || 780000;
    if (ledger?.compactedDetected) {
      const msg = "Cannot reclaim in compacted parent chat — use Respawn Continuation Chat instead.";
      ctrl.pauseForCompaction?.(msg);
      return { ok: false, compacted: true, error: msg };
    }
    if ((Number(ledger?.effectiveContextTokens) || 0) >= hardWall) {
      const msg = "Parent chat exceeds 780k hard compaction wall — use Respawn Continuation Chat.";
      ctrl._setStatus?.(ctrl.constructor?.STATUS?.PAUSED_CONTEXT_GATE || "PAUSED_CONTEXT_GATE", msg);
      ctrl.onNotify?.(msg, true);
      return { ok: false, overHardWall: true, error: msg };
    }
    ctrl._handoffInFlight = false;
    if (ctrl.state) {
      Object.assign(ctrl.state, {
        handoffTabId: null,
        singleTurnContextLease: true,
        intraBatchTurnLeaseActive: false,
        rotateAfterBatchPass: false,
      });
      ctrl._setStatus?.(
        ctrl.constructor?.STATUS?.PAUSED || "PAUSED",
        "Reclaimed sprint ownership in this chat — resuming…"
      );
      ctrl._persistState?.();
    }
    if (opts.autoResume === false) return { ok: true, resumed: false };
    const resumed = await ctrl.resumeSprint();
    return { ok: Boolean(resumed !== false), resumed: Boolean(resumed !== false) };
  }

  /** Evaluate > 600s zero-output thinking stalls including vanished Stop buttons. */
  static evaluateThinkingStall(poll = {}, tracker = {}, opts = {}) {
    const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    const timeoutMs = Math.max(
      1,
      Number(opts.stallTimeoutMs) || SprintHandoffRecoveryHelper.THINKING_STALL_TIMEOUT_MS
    );
    const visChars = Math.max(0, Number(poll?.visibleChars) || 0);
    const thChars = Math.max(0, Number(poll?.thoughtChars) || 0);
    if (visChars > 0) {
      Object.assign(tracker, {
        zeroOutputSinceMs: null,
        lastThoughtChars: thChars,
        lastThoughtDeltaMs: nowMs,
      });
      return { stalled: false, elapsedMs: 0, vanishedStopFrozenLabel: false };
    }
    const thinkingActive = Boolean(
      poll?.thinkingActive || String(poll?.pageState || "").toUpperCase() === "THINKING"
    );
    const stopVisible = Boolean(poll?.stopVisible);
    const frozenLabel = !stopVisible && SprintHandoffRecoveryHelper._hasFrozenThinkingLabel(poll);
    const zeroMountedIdle = Boolean(
      poll?.hasNewModelTurn &&
        !poll?.hasBottomActionBar &&
        thChars === 0 &&
        !poll?.inlineErrorDetected &&
        !poll?.streamErrorDetected &&
        !poll?.quotaErrorDetected
    );
    if (!thinkingActive && !stopVisible && !frozenLabel && !zeroMountedIdle) {
      tracker.zeroOutputSinceMs = null;
      return { stalled: false, elapsedMs: 0, vanishedStopFrozenLabel: false };
    }
    if (!Number.isFinite(tracker.zeroOutputSinceMs)) {
      Object.assign(tracker, {
        zeroOutputSinceMs: nowMs,
        lastThoughtChars: thChars,
        lastThoughtDeltaMs: nowMs,
      });
    } else if (thChars > (Number(tracker.lastThoughtChars) || 0)) {
      tracker.lastThoughtChars = thChars;
      tracker.lastThoughtDeltaMs = nowMs;
    }
    const anchorMs =
      opts.ignoreThoughtDelta === true
        ? tracker.zeroOutputSinceMs
        : tracker.lastThoughtDeltaMs ?? tracker.zeroOutputSinceMs;
    const elapsedMs = Math.max(0, nowMs - anchorMs);
    const vanishedStopFrozenLabel = Boolean(!stopVisible && (frozenLabel || zeroMountedIdle));
    if (elapsedMs < timeoutMs) {
      return { stalled: false, elapsedMs, stopVisible, vanishedStopFrozenLabel };
    }
    const secs = Math.round(elapsedMs / 1000);
    const reasonLabel = vanishedStopFrozenLabel
      ? `Zero-output thinking stalled for ${secs}s (Stop button vanished with frozen thinking label)`
      : `Zero-output thinking stalled for ${secs}s`;
    return {
      stalled: true,
      elapsedMs,
      stopVisible,
      vanishedStopFrozenLabel,
      reason: "THINKING_STALL_TIMEOUT",
      reasonLabel,
    };
  }

  /** Auto-recover a > 600s thinking stall or passive stuck-stop turn without clicking Stop. */
  static async recoverThinkingStall(ctrl, stallInfo = {}, outboundCtx = null, opts = {}) {
    if (!ctrl) return { recovered: false, autoRetrying: false, nextStep: null };
    const poll = stallInfo?.poll || null;
    const passiveDetected = Boolean(stallInfo?.stuckStopPassiveDetected || poll?.stuckStopPassiveDetected || stallInfo?.passiveStuckStop);
    const visChars = Math.max(0, Number(stallInfo?.visibleChars ?? poll?.visibleChars) || 0);
    if (passiveDetected && visChars >= 200) {
      const action = String(stallInfo?.stuckStopRecoveryAction || poll?.stuckStopRecoveryAction || "passive_complete");
      if (action === "passive_reload_suggested") {
        let reloaded = false;
        if (opts.allowReload && typeof opts.reloadFn === "function") {
          await opts.reloadFn();
          reloaded = true;
        }
        ctrl.onNotify?.("🔄 Passive 4-Neon stuck-stop detected (Stop NOT clicked) — reload recovery suggested.", false);
        return { recovered: true, passiveRecovery: true, stopClicked: false, reloadSuggested: true, reloaded, action, autoRetrying: false, nextStep: null };
      }
      ctrl.onNotify?.("✅ Passive 4-Neon stuck-stop recovered without clicking Stop — evaluating settled output.", false);
      return {
        recovered: true, passiveRecovery: true, stopClicked: false, action: "passive_complete", autoRetrying: false,
        nextStep: { type: "EVAL_TURN", poll, outboundCtx: outboundCtx || ctrl.state?.lastOutbound || null },
      };
    }
    const closedAbort = SprintRepairDiskGuard.abortStreamRetryIfClosedFence(ctrl, poll);
    if (closedAbort && !closedAbort.abortedInEval) {
      return { recovered: true, closedFence: true, autoRetrying: false, nextStep: closedAbort };
    }
    if (stallInfo?.stopVisible) {
      try {
        if (typeof opts.stopStreamFn === "function") await opts.stopStreamFn();
        else if (typeof ctrl._stopActiveStream === "function") await ctrl._stopActiveStream();
      } catch (_) {}
    }
    const lastOut =
      outboundCtx || ctrl.state?.lastOutbound || (ctrl.hasPlanOrSeed?.() ? ctrl._buildCurrentBatchStepSpec?.() : null) ||
      { gear: "HIGH", prompt: "", fileSpecs: [] };
    const turns = ctrl.getTurns?.() || [], targetTurn = turns.length > 0 ? turns[turns.length - 1] : null;
    const reasonLabel = stallInfo?.reasonLabel || "Zero-output thinking stalled for 600s";
    const batchId = (!ctrl.state?.inFinalAllGate && ctrl.getCurrentBatch?.()?.id) || "";
    const retryPrompt = FailedTurnRecoveryTracker.buildRetryDraft({
      originalPrompt: lastOut.prompt || targetTurn?.promptText || "", reasonLabel,
      band: ctrl.getLedger?.()?.band || "GREEN", batchId, customTemplates: ctrl.injector?.promptTemplates || null,
    });
    const retrySpecs = ctrl._resolveUncommittedRetrySpecs?.(lastOut, targetTurn) || lastOut.fileSpecs || [];
    const gear = lastOut.gear || "HIGH";
    const maxRetries = Number.isFinite(Number(ctrl.maxStreamRetries)) ? Math.max(0, Number(ctrl.maxStreamRetries)) : 1;
    const used = Number(ctrl.state?.streamRetryCount) || 0;
    if (used < maxRetries) {
      if (ctrl.state) ctrl.state.streamRetryCount = used + 1;
      ctrl._persistState?.();
      ctrl.onNotify?.(`🔄 ${reasonLabel} — auto-recovering (${used + 1}/${maxRetries})…`, false);
      return {
        recovered: true, autoRetrying: true,
        nextStep: { type: "SEND_OUTBOUND", gear, prompt: retryPrompt, fileSpecs: retrySpecs, outboundKind: "stream_retry" },
      };
    }
    const provTurn = Math.max(1, Number(targetTurn?.turnNumber) || 1);
    if (ctrl.state) ctrl.state.pendingOutbound = { gear, prompt: retryPrompt, fileSpecs: retrySpecs, outboundKind: "stream_retry" };
    StagedDraftRevoker.recordAutoStagedDraft(ctrl, { turnNumber: provTurn, reason: "stream_retry", promptText: retryPrompt, fileSpecs: retrySpecs });
    ctrl._persistState?.();
    const pauseMsg = `Paused after ${maxRetries}x thinking-stall recovery (${reasonLabel}) — click Resume to retry.`;
    ctrl._setStatus?.(ctrl.constructor?.STATUS?.PAUSED_STREAM_ERROR || "PAUSED_STREAM_ERROR", pauseMsg);
    ctrl.onNotify?.(pauseMsg, true);
    return { recovered: false, autoRetrying: false, nextStep: null };
  }
}
