/** Coordinates Stream Lock Off/On toggle, Cmd+R sprint rehydration, version-drift dot, and toast cleanup. */

/** Coordinates Stream Lock Off/On toggle, Cmd+R sprint rehydration, version-drift dot, and toast cleanup. */

import { GemxConfig } from "./GemxConfig.js";
import { HudDragController } from "./HudDragController.js";
import { SprintAudioNotifier } from "./SprintAudioNotifier.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintCompletionAutomator } from "./SprintCompletionAutomator.js";
import { SprintExecutionGatekeeper } from "./SprintExecutionGatekeeper.js";
import { SprintQueueDrainHelper } from "./SprintQueueDrainHelper.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";
import { SprintSessionBackupStore } from "./SprintSessionBackupStore.js";
import { SprintSettlementRechecker } from "./SprintSettlementRechecker.js";
import { SprintTurnSublistRenderer } from "./SprintTurnSublistRenderer.js";
import { TabTelemetryReporter } from "./TabTelemetryReporter.js";

/** Wires runtime ergonomics onto GemxHudView without bloating legacy HUD/Controller monoliths. */
export class SprintRuntimeCoordinator {
  static MAX_SAVED_SCOPES = 16;
  static STAGED_NOTICE_RE = /(?:Staged\s+.*?(?:\[PROBE\]|\[READ\])|review\s*&\s*press\s+Enter)/i;

  /** Initialize HUD, storage, drag, audio notifier, completion automator, and sublist collaborators. */
  constructor(opts = {}) {
    this.hud = opts.hud || null;
    this.doc = opts.doc || this.hud?.doc || globalThis.document || null;
    this.win = opts.win || this.hud?.win || globalThis.window || null;
    this.storage = opts.storage !== undefined ? opts.storage : this.hud?.sprintController?.chromeStorage || SprintRuntimeCoordinator._safeChromeArea("local");
    this.sessionStorageArea = opts.sessionStorage !== undefined ? opts.sessionStorage : SprintRuntimeCoordinator._safeChromeArea("session");
    this.tabId = opts.tabId ?? null;
    this.dragController = opts.dragController || new HudDragController({ doc: this.doc, win: this.win, storage: this.storage });
    this.sublistRenderer = opts.sublistRenderer || new SprintTurnSublistRenderer({ doc: this.doc });
    const notifyFn = (m, isErr) => this.hud?.showNotice?.(m, isErr);
    this.audioNotifier = opts.audioNotifier || new SprintAudioNotifier({ doc: this.doc, win: this.win, storage: this.storage, onNotify: notifyFn });
    this.audioNotifier._messengerGetter = () =>
      SprintRecoveryCleaner.bindRuntimeMessenger(this.hud?.runtimeMessenger || this.hud?.sprintController?.runtimeMessenger, { doc: this.doc, win: this.win });
    this.completionAutomator = opts.completionAutomator || new SprintCompletionAutomator({
      hud: this.hud, doc: this.doc, win: this.win, storage: this.storage, bridge: this.hud?.bridge, onNotify: notifyFn,
    });
    this.streamLockEnabled = Boolean(GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE);
    this._stagedNoticeTurnCount = null;
    this._stage4WatermarkTurnCount = null;
    this._stage4AutoCompleting = false;
    this._lastRegisteredSprintId = null;
    this._ephemeralRootBackup = null;
    this._prunedLegacyRootBackups = false;
    this._rehydrateAttemptedScopes = new Set();
    this._heartbeatInFlight = false;
    this._deferAutoHooks = false;
    this._resolvingTabIdPromise = null;
  }

  /** Install drag positioning, Stream Lock, audio alerts, finisher hooks, backup, and listeners. */
  install() {
    if (!this.hud || this._installed) return false;
    this._installed = true;
    this.hud.runtimeCoordinator = this;
    this.hud.audioNotifier = this.audioNotifier;
    this.hud.completionAutomator = this.completionAutomator;
    const renderer = this.hud.sprintRenderer || this.hud.sprintHudRenderer || null;
    if (renderer) {
      renderer.audioNotifier = this.audioNotifier;
      if (typeof renderer.renderSprintDrawer === "function" && !renderer._coordFinisherWrapped) {
        renderer._coordFinisherWrapped = true;
        const origRender = renderer.renderSprintDrawer.bind(renderer);
        renderer.renderSprintDrawer = (titleEl, bodyEl, ledger = null, opts = {}) => {
          const out = origRender(titleEl, bodyEl, ledger, opts);
          this.completionAutomator?.mountDrawerControls?.(bodyEl, this.hud?.sprintController, { doc: this.doc });
          return out;
        };
      }
    }

    const shellEl = this.hud.shadow?.querySelector?.(".gemx-shell") || null;
    if (shellEl && this.hud.els?.rail) {
      this.dragController.attach(this.hud.shadow, shellEl, this.hud.els.rail);
    }

    this.sublistRenderer.installOnHud(this.hud);
    this.mountStreamLockControl();
    this.audioNotifier.loadPersistentSetting().catch(() => {});
    this.completionAutomator?.loadSettings?.().catch(() => {});
    this._installSprintPersistenceHooks();
    this._installBridgeAndProbeHooks();
    this._installToastAndDomHooks();
    this.tryRehydrateReloadedSprint();
    return true;
  }

  /** Mounts the Stream Lock checkbox (default Off) inside the GemX Inspector Drawer header. */
  mountStreamLockControl() {
    if (!this.hud || !this.doc?.createElement) return null;
    const autoWrap = this.hud.shadow?.getElementById?.("gxKvAutoAttachWrap") || null;
    const hdrRight = autoWrap?.parentNode || null;
    let chk = this.hud.shadow?.getElementById?.("gxChkStreamLock") || null;
    if (!chk && hdrRight) {
      const wrap = Object.assign(this.doc.createElement("span"), { className: "gemx-hdr-ctrl", id: "gxStreamLockWrap" });
      const lbl = Object.assign(this.doc.createElement("label"), {
        textContent: "Stream Lock",
        title: "Queue concurrent [HIGH] and [SPRINT] streams across open Gemini tabs — default Off",
      });
      lbl.setAttribute?.("for", "gxChkStreamLock");
      chk = Object.assign(this.doc.createElement("input"), {
        type: "checkbox", id: "gxChkStreamLock", checked: false,
        title: "Off (default) = tabs send independently; On = queue behind active stream in other tabs",
      });
      chk.addEventListener("change", () => this.setStreamLockEnabled(Boolean(chk.checked), true));
      wrap.appendChild(lbl);
      wrap.appendChild(chk);
      if (typeof hdrRight.insertBefore === "function") hdrRight.insertBefore(wrap, autoWrap);
      else hdrRight.appendChild?.(wrap);
    }
    this._chkStreamLock = chk;
    this.setStreamLockEnabled(false, false);
    if (typeof this.storage?.get === "function") {
      try {
        const ret = this.storage.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
          if (globalThis.chrome?.runtime?.lastError) return;
          const saved = items?.[GemxConfig.STORAGE_KEY_SETTINGS];
          const nextVal = saved?.enableStreamSemaphore !== undefined
            ? Boolean(saved.enableStreamSemaphore)
            : Boolean(GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE);
          this.setStreamLockEnabled(nextVal, false);
        });
        if (ret && typeof ret.catch === "function") ret.catch(() => {});
      } catch (_) {}
    }
    return chk;
  }

  /** Applies Stream Lock state to SprintController and background worker, persisting when requested. */
  setStreamLockEnabled(enabled, persist = true) {
    const clean = Boolean(enabled);
    this.streamLockEnabled = clean;
    if (this._chkStreamLock) this._chkStreamLock.checked = clean;
    if (this.hud?.sprintController) this.hud.sprintController.enableStreamSemaphore = clean;
    if (persist) {
      const messenger = SprintRecoveryCleaner.bindRuntimeMessenger(
        this.hud?.runtimeMessenger || this.hud?.sprintController?.runtimeMessenger,
        { doc: this.doc, win: this.win }
      );
      if (typeof messenger === "function") {
        Promise.resolve(messenger({ type: GemxConfig.MSG_SET_STREAM_SEMAPHORE, enabled: clean })).catch(() => {});
      }
      if (typeof this.storage?.get === "function" && typeof this.storage?.set === "function") {
        try {
          const gRet = this.storage.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
            if (globalThis.chrome?.runtime?.lastError) return;
            const prev = items?.[GemxConfig.STORAGE_KEY_SETTINGS] || {};
            try {
              const sRet = this.storage.set(
                { [GemxConfig.STORAGE_KEY_SETTINGS]: { ...prev, enableStreamSemaphore: clean } },
                () => { void globalThis.chrome?.runtime?.lastError; }
              );
              if (sRet && typeof sRet.catch === "function") sRet.catch(() => {});
            } catch (_) {}
          });
          if (gRet && typeof gRet.catch === "function") gRet.catch(() => {});
        } catch (_) {}
      }
    }
    return clean;
  }

  /** Turns Top Rail status dot amber whenever RAM bridge or loaded GemX version differs from disk. */
  syncBridgeStatusDrift(statusData) {
    if (!statusData || typeof statusData !== "object" || !this.hud?.els?.dot) {
      return { hasDrift: false, bridgeDrift: false, gemxDrift: false, reasons: [] };
    }
    const reasons = [];
    const runBr = String(statusData.running_bridge_version || statusData.bridge_version || statusData.server_version || "").trim();
    const diskBr = String(statusData.disk_bridge_version || statusData.project_versions?.todo?.disk_version || "").trim();
    const bridgeDrift = Boolean(runBr && diskBr && runBr !== diskBr);
    if (bridgeDrift) reasons.push(`gemclaw-serve RAM v${runBr} != disk v${diskBr} (restart make gemclaw-serve)`);
    const liveExtVer = String(statusData.running_gemx_version || this.hud?.gemxVersion || globalThis.chrome?.runtime?.getManifest?.()?.version || GemxConfig.VERSION || "").trim();
    const diskGx = String(statusData.disk_gemx_version || statusData.project_versions?.gemx?.disk_version || "").trim();
    const gemxDrift = Boolean(liveExtVer && diskGx && liveExtVer !== diskGx);
    if (gemxDrift) reasons.push(`GemX tab v${liveExtVer} != disk v${diskGx} (reload chrome://extensions & press Cmd+R)`);
    const hasDrift = reasons.length > 0;
    this.hud.bridgeDrifted = bridgeDrift;
    this.hud.gemxDrifted = gemxDrift;
    this.hud.versionDrift = hasDrift;
    if (hasDrift && !statusData.active_operation) {
      this.hud.els.dot.className = "gemx-dot offline";
      TabTelemetryReporter.applyDotTooltip(this.hud.els.dot, { baseTitle: `⚠️ Version drift: ${reasons.join(" · ")}`, statusData, hud: this.hud });
      return { hasDrift: true, bridgeDrift, gemxDrift, reasons };
    }
    if (!hasDrift && !statusData.active_operation && this.hud.bridgeOnline !== false) {
      const prevTitle = String(this.hud.els.dot.title || "");
      const cleared = /\b(?:version\s+drift|!=)\b/i.test(prevTitle) || /\bdrift\b/i.test(String(this.hud.els.dot.className || ""));
      if (cleared) this.hud.els.dot.className = "gemx-dot online";
      if (cleared || (statusData.tab_telemetry && !prevTitle.includes("Live Tabs:"))) {
        const baseTitle = cleared ? `hodo bridge online${runBr ? ` (v${runBr})` : ""}` : prevTitle || `hodo bridge online${runBr ? ` (v${runBr})` : ""}`;
        TabTelemetryReporter.applyDotTooltip(this.hud.els.dot, { baseTitle, statusData, hud: this.hud });
      }
    }
    return { hasDrift: false, bridgeDrift: false, gemxDrift: false, reasons: [] };
  }

  _resolveBackupScopeKey(rawScope) {
    return SprintSessionBackupStore.resolveBackupScopeKey(rawScope);
  }

  _resolveTabId() {
    return SprintSessionBackupStore.resolveTabId(this);
  }

  async _resolveTabIdAsync() {
    return await SprintSessionBackupStore.resolveTabIdAsync(this);
  }

  /** Save sprint state by chatScope or tabId-keyed pre-promotion session. */
  backupSprintState(state) {
    SprintSessionBackupStore.backupSprintState(
      this,
      state,
      SprintRuntimeCoordinator.MAX_SAVED_SCOPES
    );
  }

  /** Rehydrate SprintController after Cmd+R and migrate root session state. */
  tryRehydrateReloadedSprint() {
    return SprintSessionBackupStore.tryRehydrateReloadedSprint(this);
  }

  /** Immediately hides any visible staged-[PROBE] or staged-[READ] info toast on prompt send. */
  clearStagedInfoToast() {
    const toast = this.hud?.els?.noticeToast;
    const msgEl = this.hud?.els?.noticeMsg;
    if (!toast || !msgEl) return false;
    if (!toast.classList?.contains?.("visible")) {
      this._stagedNoticeTurnCount = null;
      return false;
    }
    if (!SprintRuntimeCoordinator.STAGED_NOTICE_RE.test(String(msgEl.textContent || ""))) {
      return false;
    }
    toast.classList.remove("visible");
    this._stagedNoticeTurnCount = null;
    return true;
  }

  /** Auto-hides stale staged-probe or staged-read info banners once turn count advances or streams. */
  handleTurnAdvanceToastCleanup() {
    const toast = this.hud?.els?.noticeToast;
    const msgEl = this.hud?.els?.noticeMsg;
    if (!toast || !msgEl) return false;
    const isVisible = Boolean(toast.classList?.contains?.("visible"));
    const curTurns = Array.isArray(this.hud.turns) ? this.hud.turns.length : 0;
    const msgTxt = String(msgEl.textContent || "");

    if (!isVisible || !SprintRuntimeCoordinator.STAGED_NOTICE_RE.test(msgTxt)) {
      this._stagedNoticeTurnCount = null;
      return false;
    }
    if (this._stagedNoticeTurnCount === null) {
      this._stagedNoticeTurnCount = curTurns;
      return false;
    }
    const lastStreaming = curTurns > 0 && Boolean(this.hud.turns[curTurns - 1]?.isStreaming);
    if (curTurns > this._stagedNoticeTurnCount || lastStreaming) {
      return this.clearStagedInfoToast();
    }
    return false;
  }

  /** Evaluates Stage-4 turn watermark and auto-completes AWAITING_MANUAL_ACTIONS once confirmation settles. */
  async evaluateStage4TurnSettlement() {
    const ctrl = this.hud?.sprintController;
    const status = String(ctrl?.state?.status || "");
    if (status !== "AWAITING_MANUAL_ACTIONS") {
      this._stage4WatermarkTurnCount = null;
      return false;
    }
    const turns = Array.isArray(this.hud?.turns) ? this.hud.turns : ctrl?.getTurns?.() || [];
    if (this._stage4WatermarkTurnCount === null) {
      this._stage4WatermarkTurnCount = turns.length;
      return false;
    }
    if (this._stage4AutoCompleting || turns.length <= this._stage4WatermarkTurnCount) {
      return false;
    }
    const lastTurn = turns[turns.length - 1];
    if (!lastTurn || lastTurn.isStreaming || lastTurn.thinking?.isThinking || lastTurn.thinking?.isThinkingActive) {
      return false;
    }
    if (lastTurn.explicitErrorText || lastTurn.failureVerdict?.isFailed || lastTurn.telemetry?.compacted) {
      return false;
    }
    if (typeof ctrl?.completeManualActionsGate !== "function") return false;
    this._stage4AutoCompleting = true;
    try {
      this._stage4WatermarkTurnCount = null;
      await ctrl.completeManualActionsGate("Verified via settled Stage-4 confirmation turn.");
      this.hud?._syncSprintHud?.();
      if (this.hud?.drawerMode === "sprint") this.hud?.renderDrawer?.();
      return true;
    } finally {
      this._stage4AutoCompleting = false;
    }
  }

  /** Run non-reentrant DOM refresh and background sprint wakeups on ticks. */
  async handleHeartbeatTick(msg = {}) {
    if (this._heartbeatInFlight) return { ok: true, skippedReentrant: true };
    if (msg?.keepAwake && typeof msg.keepAwake === "object") {
      this.lastKeepAwakeStatus = { ...msg.keepAwake };
      if (this.hud?.sprintController) this.hud.sprintController.lastKeepAwakeStatus = this.lastKeepAwakeStatus;
    }
    this._heartbeatInFlight = true;
    this._deferAutoHooks = true;
    try {
      try { this.hud?.refreshFromDom?.(); } finally { this._deferAutoHooks = false; }
      await this.evaluateStage4TurnSettlement();
      await this._runHeartbeatAutoEvaluations();
      const ctrl = this.hud?.sprintController;
      const kaExtra = this.lastKeepAwakeStatus
        ? { keepAwake: this.lastKeepAwakeStatus, screencastFramesAcked: Number(this.lastKeepAwakeStatus.screencastFramesAcked) || 0 }
        : {};
      const res = typeof ctrl?.onHeartbeatTick === "function"
        ? await ctrl.onHeartbeatTick({ ...(msg || {}), _alreadyRefreshedDom: true })
        : { ok: true };
      const queueDrain = await this._maybeDrainSprintQueue(msg);
      return { ...(res && typeof res === "object" ? res : { ok: true }), ...kaExtra, queueDrain, heartbeatHandled: true };
    } catch (err) {
      this.audioNotifier?.notifyRunnerError?.(err?.message || String(err), this.hud?.sprintController?.state);
      throw err;
    } finally {
      this._deferAutoHooks = false;
      this._heartbeatInFlight = false;
    }
  }

  async _maybeDrainSprintQueue(ctx = {}) {
    return await SprintQueueDrainHelper.maybeDrainSprintQueue(this, ctx);
  }

  _readComposerUserText() {
    const ed = this.doc?.querySelector?.('rich-textarea div.ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], .ql-editor') || null;
    return ed ? String(ed.innerText ?? ed.textContent ?? "") : "";
  }

  async _runHeartbeatAutoEvaluations() {
    const hud = this.hud, ctrl = hud?.sprintController;
    if (!hud || ctrl?.isActiveOrPaused?.()) return;
    const turns = Array.isArray(hud.turns) ? hud.turns : [];
    const bridgeOnline = hud.bridgeOnline !== false, compacted = Boolean(hud.ledger?.compactedDetected);
    if (ctrl?.yoloAutoStart && typeof ctrl.evaluateTurnZeroYolo === "function") {
      await ctrl.evaluateTurnZeroYolo(turns, {
        bridgeOnline, compactedDetected: compacted, composerText: this._readComposerUserText(), doc: this.doc,
      });
      if (ctrl.isActiveOrPaused?.()) return;
    }
    if (turns.length === 0) return;
    const lastTurn = turns[turns.length - 1];
    if (!lastTurn || lastTurn.isStreaming) return;
    const notifyOk = (m) => hud.showNotice?.(m, false);

    for (const block of lastTurn.captureBlocks || []) {
      const ch = Array.isArray(block?.channels) ? block.channels : [], isProbe = Boolean(block?.isProbeBlock) || ch.includes("PROBE");
      if (isProbe && hud.probeController?.shouldAutoEvaluateBlock?.(lastTurn, block, true, bridgeOnline, compacted)) {
        try { await hud.probeController.evaluateAutoProbe(block, turns, notifyOk); }
        catch (err) { hud.showNotice?.(`Probe error: ${err?.message || String(err)}`, true); }
        hud._decorateCaptureBlocks?.();
        continue;
      }
      if (!isProbe && hud.readController?.shouldAutoEvaluateBlock?.(lastTurn, block, true, bridgeOnline, compacted)) {
        try { await hud.readController.evaluateAutoRead(block, notifyOk); }
        catch (err) { hud.showNotice?.(`Read error: ${err?.message || String(err)}`, true); }
        hud._decorateCaptureBlocks?.();
      }
    }
    hud._checkLatestTurnAutoAttach?.();
  }

  /** Returns true when settled turns after batch start contain an unapplied FILE, PATCH, or SPRINT_UPDATE block. */
  static hasEligibleUnappliedBlocks(ctrl, turns = null) {
    return SprintBatchHydrator.evaluateControllerUnappliedBlocks(ctrl, turns);
  }

  /** Refreshes DOM before outbound staging and applies any pending unapplied settled capture blocks instead. */
  static async guardPreSendUnappliedBlocks(ctrl) {
    if (!ctrl || !ctrl.hasPlan?.() || typeof ctrl._syncChronologicalUnappliedBlocksOnResume !== "function") {
      return { intercepted: false };
    }
    ctrl.onRefreshDom?.();
    const turns = ctrl.getTurns?.() || [];
    if (!SprintRuntimeCoordinator.hasEligibleUnappliedBlocks(ctrl, turns)) return { intercepted: false };

    let diskRec =
      !ctrl.state.inFinalAllGate && typeof ctrl._reconcileCurrentBatchWithDisk === "function"
        ? await ctrl._reconcileCurrentBatchWithDisk()
        : null;
    const filteredTurns = (turns || []).map((t) =>
      !t || !Array.isArray(t.captureBlocks)
        ? t
        : {
            ...t,
            captureBlocks: t.captureBlocks.filter(
              (b) => !(ctrl._quarantinedBlockIds instanceof Set && ctrl._quarantinedBlockIds.has(b?.blockId))
            ),
          }
    );
    const syncRes = await ctrl._syncChronologicalUnappliedBlocksOnResume(
        filteredTurns, ctrl.state.verifiedBatchFiles || []
    );
    if (syncRes.halted) {
      ctrl.state.pendingOutbound = null;
      ctrl._persistState?.();
      ctrl._interceptedNextStep = null;
      return { intercepted: true, halted: true, appliedCount: syncRes.appliedCount };
    }
    if (syncRes.appliedCount > 0) {
      if (syncRes.lastBlock?.blockId && (syncRes.lastBlock.hasSprintUpdateBlock || syncRes.lastBlock.channels?.includes?.("SPRINT_UPDATE"))) {
        SprintExecutionGatekeeper._ensureUpdateBlockSets(ctrl).appliedSet.add(syncRes.lastBlock.blockId);
        SprintExecutionGatekeeper._persistUpdateBlockSets(ctrl);
      }
      Object.assign(ctrl.state, { pendingOutbound: null, streamRetryCount: 0 });
      ctrl._persistState?.();
      if (!ctrl.state.inFinalAllGate && typeof ctrl._reconcileCurrentBatchWithDisk === "function") {
        diskRec = await ctrl._reconcileCurrentBatchWithDisk();
      }
      const sanitizedBlock = syncRes.lastBlock ? { ...syncRes.lastBlock, sprintUpdatePayloads: [], hasSprintUpdateBlock: false } : null;
      const nextStep = diskRec?.allBatchesComplete
        ? { type: "RUN_FINAL_ALL_GATE" }
        : diskRec?.allVerified
        ? { type: "RUN_BATCH_TESTS" }
        : { type: "CONTINUE_AFTER_INGEST", block: sanitizedBlock, ingestData: syncRes.lastIngestData };
      if (ctrl._loopRunning) ctrl._interceptedNextStep = nextStep;
      return { intercepted: true, halted: false, appliedCount: syncRes.appliedCount, nextStep };
    }
    if (diskRec?.allBatchesComplete || diskRec?.allVerified) {
      ctrl.state.pendingOutbound = null;
      ctrl._persistState?.();
      const nextStep = { type: diskRec.allBatchesComplete ? "RUN_FINAL_ALL_GATE" : "RUN_BATCH_TESTS" };
      if (ctrl._loopRunning) ctrl._interceptedNextStep = nextStep;
      return { intercepted: true, halted: false, appliedCount: 0, nextStep };
    }
    return { intercepted: false };
  }

  /** Refresh settled turn DOM and poll up to 1,500ms on hidden/fenced turns. */
  static async inspectSettledTurnWithRecheck(ctrl, poll = null, opts = {}) {
    return await SprintSettlementRechecker.inspectSettledTurnWithRecheck(ctrl, poll, opts);
  }

  /** Clears wedged loop flags, stale pendingOutbound, and quarantine/halted repair counters. */
  static prepareManualOrHaltedRecovery(ctrl, mode = "resume", block = null) {
    if (!ctrl || !ctrl.state) return { wasHalted: false, wasHardStop: false, wasQuarantine: false };
    const status = String(ctrl.state.status || "");
    const isPaused = Boolean(ctrl.isPaused?.() || ctrl.constructor?.isPausedStatus?.(status) || status.startsWith("PAUSED"));
    const wasHalted = Boolean(ctrl.constructor?.isHaltedStatus?.(status) || status.startsWith("HALTED_"));
    const wasHardStop = status === "HALTED_HARD_STOP";
    const wasQuarantine = status === "PAUSED_QUARANTINE";

    if (ctrl._loopRunning && (isPaused || wasHalted)) {
      ctrl._loopRunning = false;
      ctrl._activeLoopPromise = null;
    }
    if (mode === "manual_apply") {
      if (block?.blockId) {
        ctrl._recordAppliedBlockIds?.([block], Number(block.turnNumber) || 0);
        ctrl._quarantinedBlockIds?.delete?.(block.blockId);
        if (block.hasSprintUpdateBlock || block.channels?.includes?.("SPRINT_UPDATE")) {
          ctrl._pendingManualUpdateBlockId = block.blockId;
        }
      }
      Object.assign(ctrl.state, { pendingOutbound: null, streamRetryCount: 0, resumeQuarantineRepairCount: 0 });
      if (wasQuarantine || wasHalted) Object.assign(ctrl.state, { syntaxRepairAttempts: 0, inQuarantineRepair: false });
      if (wasHalted) Object.assign(ctrl.state, { testRepairAttempts: 0, inTestRepair: false });
      ctrl._persistState?.();
      return { wasHalted, wasHardStop, wasQuarantine };
    }
    if (wasQuarantine) {
      Object.assign(ctrl.state, { syntaxRepairAttempts: 0, inQuarantineRepair: false });
      if (ctrl.state.pendingOutbound?.outboundKind === "repair_syntax") ctrl.state.pendingOutbound = null;
    }
    if (wasHalted) {
      Object.assign(ctrl.state, { testRepairAttempts: 0, inTestRepair: false, syntaxRepairAttempts: 0, inQuarantineRepair: false, streamRetryCount: 0 });
    }
    if (wasQuarantine || wasHalted) ctrl._persistState?.();
    return { wasHalted, wasHardStop, wasQuarantine };
  }

  /** Synchronizes runtime sprint plan batches and manual actions from server sprint_updates or ledger snapshots. */
  static syncPlanWithServerUpdates(ctrl, sprintUpdates = [], serverLedger = null, opts = null) {
    const planSid = String(ctrl?.state?.plan?.sprint_id || "").trim();
    const ledgerSid = serverLedger && typeof serverLedger === "object" ? String(serverLedger.sprint_id || "").trim() : "";
    if (planSid && ledgerSid && ledgerSid !== planSid && (!Array.isArray(sprintUpdates) || sprintUpdates.length === 0)) return false;
    const safeLedger = planSid && ledgerSid && ledgerSid !== planSid ? null : serverLedger;
    return SprintExecutionGatekeeper.syncPlanWithServerUpdates(ctrl, sprintUpdates, safeLedger, opts);
  }

  /** Routes a Resume ingest halt into a 1-round Quarantine repair turn or unsent composer draft + toast. */
  static async handleResumeSyncHalt(ctrl, syncRes, turns = []) {
    return await SprintExecutionGatekeeper.handleResumeSyncHalt(ctrl, syncRes, turns);
  }

  _emitKeepAwakeTransition(ctrl, st) {
    const status = String(st?.status || "");
    const activeStage = status === "DISCOVERING" || status === "STREAMING" || status === "RUNNING" || status === "TESTING";
    const busy = Boolean(activeStage || ctrl?.constructor?.isBusyStatus?.(status));
    if (this._lastKeepAwakeBusy === undefined && !busy) { this._lastKeepAwakeBusy = false; return; }
    const prevBusy = Boolean(this._lastKeepAwakeBusy);
    if (prevBusy === busy && Boolean(ctrl?._keepAwakeActive) === busy) return;
    this._lastKeepAwakeBusy = busy;
    if (Boolean(ctrl?._keepAwakeActive) === busy) return;
    if (ctrl) ctrl._keepAwakeActive = busy;
    const messenger = SprintRecoveryCleaner.bindRuntimeMessenger(
        this.hud?.runtimeMessenger || ctrl?.runtimeMessenger, { doc: this.doc, win: this.win }
    );
    if (typeof messenger !== "function") return;
    const sid = st?.plan?.sprint_id || st?.seedManifest?.sprint_id || "";
    const explicitStart = Boolean(busy && (activeStage || !prevBusy || ctrl?._explicitKeepAwakeNext));
    Promise.resolve(
        messenger({ type: GemxConfig.MSG.SYNC_TAB_KEEP_AWAKE || "GEMX_SYNC_TAB_KEEP_AWAKE",
        active: busy, explicitStart, sprintId: sid, reason: (status || "idle").toLowerCase(), })
    ).catch(() => {});
  }

  _installSprintPersistenceHooks() {
    const ctrl = this.hud?.sprintController;
    if (!ctrl) return;
    ctrl.runtimeCoordinator = this;
    ctrl.audioNotifier = this.audioNotifier;
    if (ctrl.constructor) ctrl.constructor._CoordinatorClass = SprintRuntimeCoordinator;
    ctrl.enableStreamSemaphore = this.streamLockEnabled;
    ctrl.onPersistBackup = (st) => this.backupSprintState(st);
    const prevChange = ctrl.onStateChange;
    ctrl.onStateChange = (st) => {
      const nextStatus = String(st?.status || ""), prevStatus = this._lastObservedSprintStatus;
      const justCompleted = nextStatus === "COMPLETED" && prevStatus !== "COMPLETED";
      const enteredCompletion = SprintCompletionAutomator.isCompletionStatus(nextStatus) && prevStatus !== nextStatus;
      this._lastObservedSprintStatus = nextStatus;
      this.backupSprintState(st);
      this._emitKeepAwakeTransition(ctrl, st);
      if (nextStatus && nextStatus !== prevStatus) TabTelemetryReporter.emitHeartbeat(this.hud, { sprintState: st });
      this.audioNotifier?.observeSprintState?.(st, ctrl);
      if (nextStatus === "AWAITING_MANUAL_ACTIONS" && this._stage4WatermarkTurnCount === null) {
        this._stage4WatermarkTurnCount = Array.isArray(this.hud?.turns) ? this.hud.turns.length : 0;
      } else if (st && nextStatus !== "AWAITING_MANUAL_ACTIONS") {
        this._stage4WatermarkTurnCount = null;
      }
      if (enteredCompletion) Promise.resolve().then(() => this.completionAutomator?.runAutoFinish?.(ctrl));
      if (justCompleted) Promise.resolve().then(() => this._maybeDrainSprintQueue({ reason: "completed" }));
      if (typeof prevChange === "function") prevChange(st);
    };
    this._wrapSprintStageMessenger(ctrl);
  }

  static _safeChromeArea(areaName = "local") {
    try {
      return globalThis.chrome?.storage?.[areaName] || null;
    } catch (_) {
      return null;
    }
  }

  static _normalizeStageSendOutcome(msg, res) {
    const gearLbl = String(msg?.gear || "MED").trim() || "MED";
    const wantSend = msg?.shouldSend !== false;
    const failed =
      !res ||
      typeof res !== "object" ||
      res.ok === false ||
      (!wantSend && res.staged === false) ||
      (wantSend && res.sent === false);
    if (!failed) return res;
    const base = res && typeof res === "object" ? res : { ok: false, staged: false, sent: false };
    const rawErr = String(base.error || "").trim();
    const rawLog = String(base.logMsg || "").trim();
    const rawWarn = String(base.warning || base.reason || "").trim();
    const statusCode = String(base.statusCode || "UNKNOWN").trim() || "UNKNOWN";
    const pageState = String(base.pageState || "unknown").trim() || "unknown";
    const activeSummary = String(base.activeSummary || base.activeModeSummary || "unverified").trim() || "unverified";
    const synth =
      `STAGE_AND_SEND_IN_TAB failed for [${gearLbl}] ` +
      `(statusCode=${statusCode}, pageState=${pageState}, activeSummary=${activeSummary}, ` +
      `staged=${base.staged ?? "unknown"}, sent=${base.sent ?? "unknown"})`;
    const errTxt = rawErr || rawLog || rawWarn || synth;
    return {
      ...base,
      ok: false,
      ...(wantSend ? { sent: false } : { staged: false }),
      error: errTxt,
      logMsg: rawLog || errTxt,
    };
  }

  static _buildStageSendThrowOutcome(msg, err) {
    const gearLbl = String(msg?.gear || "MED").trim() || "MED";
    const norm = SprintRecoveryCleaner.normalizeBridgeError(err, `STAGE_AND_SEND_IN_TAB threw for [${gearLbl}]`);
    return SprintRuntimeCoordinator._normalizeStageSendOutcome(msg, {
      ok: false,
      staged: false,
      sent: false,
      ...(norm.invalidated
        ? { contextInvalidated: true, statusCode: "EXTENSION_CONTEXT_INVALIDATED" }
        : { statusCode: "SEND_ERROR" }),
      error: norm.message,
      logMsg: norm.message,
    });
  }

  _wrapSprintStageMessenger(ctrl) {
    if (typeof ctrl?.runtimeMessenger !== "function" || ctrl._coordMessengerWrapped) return;
    ctrl._coordMessengerWrapped = true;
    const origFn = ctrl.runtimeMessenger;
    const rawMessenger = SprintRecoveryCleaner.bindRuntimeMessenger(origFn, { doc: this.doc, win: this.win });
    if (this.hud?.injector && this.hud.injector.runtimeMessenger === origFn) this.hud.injector.runtimeMessenger = rawMessenger;
    const hasNativeBusyLoop = typeof ctrl._retryStageWhileEditorBusy === "function";
    ctrl.runtimeMessenger = async (msg) => {
      if (msg && (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB || (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB && msg.shouldSend !== false))) {
        this.clearStagedInfoToast();
      }
      if (!msg || msg.type !== GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) return await rawMessenger(msg);
      if (!msg.isSprintTurn) {
        try {
          return SprintRuntimeCoordinator._normalizeStageSendOutcome(msg, await rawMessenger(msg));
        } catch (err) {
          return SprintRuntimeCoordinator._buildStageSendThrowOutcome(msg, err);
        }
      }
      const gearLbl = String(msg.gear || "MED"), maxLoops = hasNativeBusyLoop ? 0 : Number(ctrl.maxEditorBusyRetries) || 18;
      const slp = SprintSettlementRechecker.resolveSleepFn(ctrl);
      const outMsg = this.doc?.hidden ? { ...msg, thinkingOpts: { ...(msg.thinkingOpts || {}), idleWaitMs: 0 } } : msg;
      let res = null;
      for (let attempt = 0; attempt <= maxLoops; attempt++) {
        try {
          res = await rawMessenger(outMsg);
        } catch (err) {
          return SprintRuntimeCoordinator._buildStageSendThrowOutcome(outMsg, err);
        }
        if (ctrl._pauseRequested || res?.statusCode !== GemxConfig.PICKER_STATUS.EDITOR_BUSY || attempt >= maxLoops) break;
        if (ctrl.state) ctrl.state.statusDetail = `⏳ Waiting for active Gemini stream to finish before submitting [${gearLbl}]…`;
        ctrl._emitStateChange?.();
        await slp(ctrl.editorBusyRetryDelayMs || 1500);
      }
      const normRes = SprintRuntimeCoordinator._normalizeStageSendOutcome(outMsg, res);
      if (normRes?.ok && normRes.sent !== false) ctrl.turnSublistLog?.(`Submitted [${gearLbl}] sprint turn`);
      return normRes;
    };
  }

  _installBridgeAndProbeHooks() {
    const br = this.hud?.bridge;
    if (!br || br._coordHooked) return;
    br._coordHooked = true;
    if (typeof br.getStatus === "function") {
      const origStatus = br.getStatus.bind(br);
      br.getStatus = async (...args) => {
        const res = await origStatus(...args);
        if (res?.ok && res.data) {
          br.lastStatusData = res.data;
          this.syncBridgeStatusDrift(res.data);
          Promise.resolve().then(() => this.tryRehydrateReloadedSprint());
          if (res.data.sprint_queue?.can_admit_any && !res.data.pending_sprint_launch) {
            Promise.resolve().then(() => this._maybeDrainSprintQueue({ statusData: res.data }));
          }
        }
        return res;
      };
    }
    for (const fnName of ["ingestCapture", "applyQuarantine"]) {
      if (typeof br[fnName] === "function") {
        const origMut = br[fnName].bind(br);
        br[fnName] = async (...args) => {
          const res = await origMut(...args);
          if (res?.ok && (!res.status || res.status === 200) && res.data?.updated_sha12) this.hud?.injector?.recordAppliedHashes?.(res.data.updated_sha12);
          return res;
        };
      }
    }
    if (typeof br.runProbe === "function") {
      const origProbe = br.runProbe.bind(br);
      br.runProbe = async (arg1, arg2) => (typeof arg1 === "string"
        ? await origProbe(arg1, arg2?.maxRounds !== undefined ? arg2 : { ...(arg2 || {}), maxRounds: 1 })
        : await origProbe(arg1 && typeof arg1 === "object" && arg1.maxRounds === undefined ? { ...arg1, maxRounds: 1 } : arg1, arg2));
    }
  }

  _installToastAndDomHooks() {
    if (!this.hud) return;
    if (typeof this.hud.pollBridgeStatus === "function" && !this.hud._coordPollStatusWrapped) {
      this.hud._coordPollStatusWrapped = true;
      const origPoll = this.hud.pollBridgeStatus.bind(this.hud);
      this.hud.pollBridgeStatus = async (...args) => {
        const out = await origPoll(...args);
        if (this.hud?.bridge?.lastStatusData) this.syncBridgeStatusDrift(this.hud.bridge.lastStatusData);
        return out;
      };
    }
    if (typeof this.hud.showNotice === "function" && !this.hud._coordNoticeWrapped) {
      this.hud._coordNoticeWrapped = true;
      const origShow = this.hud.showNotice.bind(this.hud);
      this.hud.showNotice = (msg, isErr = false) => {
        const r = origShow(msg, isErr);
        if (!isErr && SprintRuntimeCoordinator.STAGED_NOTICE_RE.test(String(msg || ""))) {
          this._stagedNoticeTurnCount = Array.isArray(this.hud.turns) ? this.hud.turns.length : 0;
        }
        return r;
      };
    }
    if (typeof this.hud.notifyManualUserSend === "function" && !this.hud._coordSendWrapped) {
      this.hud._coordSendWrapped = true;
      const origManualSend = this.hud.notifyManualUserSend.bind(this.hud);
      this.hud.notifyManualUserSend = (...args) => (this.clearStagedInfoToast(), origManualSend(...args));
    }
    if (typeof this.hud.runtimeMessenger === "function" && this.hud.runtimeMessenger !== this.hud.sprintController?.runtimeMessenger && !this.hud._coordHudMessengerWrapped) {
      this.hud._coordHudMessengerWrapped = true;
      const rawHudMsg = SprintRecoveryCleaner.bindRuntimeMessenger(this.hud.runtimeMessenger, { doc: this.doc, win: this.win });
      this.hud.runtimeMessenger = async (msg) => {
        if (msg && (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB || (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB && msg.shouldSend !== false))) {
          this.clearStagedInfoToast();
        }
        if (msg?.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
          try {
            return SprintRuntimeCoordinator._normalizeStageSendOutcome(msg, await rawHudMsg(msg));
          } catch (err) {
            return SprintRuntimeCoordinator._buildStageSendThrowOutcome(msg, err);
          }
        }
        return await rawHudMsg(msg);
      };
    }
    if (typeof this.hud.refreshFromDom === "function" && !this.hud._coordRefreshWrapped) {
      this.hud._coordRefreshWrapped = true;
      const origRefresh = this.hud.refreshFromDom.bind(this.hud);
      this.hud.refreshFromDom = (...args) => {
        const r = origRefresh(...args);
        this.handleTurnAdvanceToastCleanup();
        Promise.resolve().then(() => this.evaluateStage4TurnSettlement());
        this.tryRehydrateReloadedSprint();
        return r;
      };
    }
  }
}
