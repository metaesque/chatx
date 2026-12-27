/** Unit tests for SprintRuntimeCoordinator heartbeat locks, pre-send unapplied gates, 400ms settle recheck, and halted recovery. */

/** Unit tests for SprintRuntimeCoordinator heartbeat locks, pre-send unapplied gates, 400ms settle recheck, finisher wiring, and halted recovery. */

import assert from "node:assert/strict";
import test from "node:test";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintCompletionAutomator } from "../../../../lib/javascript/mxy/chatx/SprintCompletionAutomator.js";
import { SprintRuntimeCoordinator } from "../../../../lib/javascript/mxy/chatx/SprintRuntimeCoordinator.js";

/** Builds a lightweight mock storage and HUD fixture for SprintRuntimeCoordinator tests. */
function buildFixture(initialStore = {}, initialScope = "/u/1/app/chat_abc123") {
  const store = { ...initialStore }, classes = new Set(["visible"]);
  const storage = {
    get(keys, cb) { const out = {}; for (const k of keys) if (k in store) out[k] = store[k]; cb(out); },
    set(obj) { Object.assign(store, obj); }, remove(keys) { for (const k of keys) delete store[k]; },
  };
  const noticeToast = { classList: { contains: (c) => classes.has(c), remove: (c) => classes.delete(c), add: (c) => classes.add(c) } };
  const noticeMsg = { textContent: "🔬 Staged [PROBE] results in prompt box — review & press Enter." };
  const dot = { className: "gemx-dot online", title: "hodo bridge online" };
  const hdrChildren = [], autoWrap = { id: "gxKvAutoAttachWrap", parentNode: null };
  const hdrRight = { children: hdrChildren, insertBefore(node, ref) { const i = hdrChildren.indexOf(ref); if (i >= 0) hdrChildren.splice(i, 0, node); else hdrChildren.push(node); } };
  autoWrap.parentNode = hdrRight; hdrChildren.push(autoWrap);
  const createdById = new Map([["gxKvAutoAttachWrap", autoWrap]]);
  const doc = {
    hidden: true,
    createElement(tag) {
      const listeners = new Map();
      return {
        tagName: tag.toUpperCase(), id: "", type: "", checked: false, textContent: "", title: "", style: {}, children: [],
        setAttribute() {}, appendChild(c) { this.children.push(c); if (c.id) createdById.set(c.id, c); return c; },
        addEventListener(t, fn) { listeners.set(t, fn); }, dispatch(t) { listeners.get(t)?.(); },
      };
    },
  };
  let currentScope = initialScope, busyRemaining = 3;
  const stageCalls = [], probeCalls = [], ledgerCalls = [];
  const sprintController = {
    enableStreamSemaphore: true, editorBusyRetryDelayMs: 5, state: { status: "IDLE", plan: null, seedManifest: null },
    hasPlanOrSeed() { return Boolean(this.state.plan || this.state.seedManifest); },
    isActiveOrPaused() { return this.state.status === "RUNNING" || this.state.status === "PAUSED"; },
    pathScopeGetter: () => currentScope, setScope: (next) => { currentScope = next; },
    _sleep: async () => {}, _persistState() {}, _emitStateChange() {},
    runtimeMessenger: async (msg) => {
      stageCalls.push(msg);
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB && busyRemaining > 0) { busyRemaining -= 1; return { ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY }; }
      return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
    },
    constructor: { isBusyStatus: (s) => s === "RUNNING" || s === "TESTING", isHaltedStatus: (s) => String(s || "").startsWith("HALTED_") },
  };
  const hud = {
    doc, bridgeOnline: true, ledger: { compactedDetected: false }, turns: [{ turnNumber: 1, isStreaming: false, captureBlocks: [] }],
    els: { dot, noticeToast, noticeMsg, rail: null }, shadow: { getElementById: (id) => createdById.get(id) || null, querySelector: () => null },
    sprintController, runtimeMessenger: sprintController.runtimeMessenger, sprintRenderer: { renderSprintDrawer() {} },
    bridge: {
      getStatus: async () => ({ ok: true, data: {} }),
      runProbe: async (rawText, opts) => { probeCalls.push({ rawText, opts }); return { rawText, opts }; },
      sprintLedger: async (payload) => { ledgerCalls.push(payload); return { ok: true }; },
    },
    notifyManualUserSend: () => false, showNotice(m) { noticeMsg.textContent = m; classes.add("visible"); },
    refreshFromDom() {}, _decorateCaptureBlocks() {}, _syncSprintHud() {},
  };
  return { store, storage, hud, createdById, classes, stageCalls, probeCalls, ledgerCalls };
}

class Sprint2cR4CoordinatorDedupSuite {
  static {
    test("Sprint 2C-R4 B1: SprintRuntimeCoordinator prevents double client SPRINT_UPDATE ingest across manual apply + notifyManualBlockResolved", () => {
      const ctrl = {
        appliedBlockIds: new Set(),
        state: {
          status: "PAUSED",
          manualActions: [],
          plan: {
            sprint_id: "sp-r4-coord",
            title: "Coord R4",
            target_projects: ["chatx"],
            currentBatchIndex: 0,
            authorizedControlPlaneFiles: [],
            batches: [
              { id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "A" },
            ],
          },
        },
        hasPlan: () => true,
        isPaused: () => true,
        constructor: { isPausedStatus: () => true, isHaltedStatus: () => false },
        _recordAppliedBlockIds(blks) {
          for (const b of blks) if (b?.blockId) this.appliedBlockIds.add(b.blockId);
        },
        _persistState() {},
        _emitStateChange() {},
      };

      const block = {
        blockId: "t3-split-blk",
        turnNumber: 3,
        hasSprintUpdateBlock: true,
        channels: ["FILE", "SPRINT_UPDATE"],
      };
      const splitUpdates = [
        {
          op: "split_current",
          current_batch: { id: "B1", expected_files: ["chatx/lib/A.js"] },
          insert_batches: [
            { id: "b1", title: "Repeat B1", gear: "HIGH", expected_files: ["chatx/tests/TestA.js"], prompt: "A" },
            { id: "B1-tail", title: "Tail", gear: "MED", expected_files: ["chatx/lib/B.js"], prompt: "B" },
          ],
        },
      ];

      // Pass 1: GemxHudView._recordIngestedSuccess path
      SprintRuntimeCoordinator.prepareManualOrHaltedRecovery(ctrl, "manual_apply", block);
      assert.equal(
        SprintRuntimeCoordinator.syncPlanWithServerUpdates(ctrl, splitUpdates, null, block.blockId),
        true
      );
      assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1", "B1-tail"]);
      assert.equal(ctrl.state.plan.updateHistory.length, 1);

      // Pass 2: SprintController.notifyManualBlockResolved path (calls prepareManualOrHaltedRecovery + sync without explicit blockId)
      SprintRuntimeCoordinator.prepareManualOrHaltedRecovery(ctrl, "manual_apply", block);
      assert.equal(
        SprintRuntimeCoordinator.syncPlanWithServerUpdates(ctrl, splitUpdates, null),
        false
      );
      assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1", "B1-tail"]);
      assert.equal(ctrl.state.plan.updateHistory.length, 1);
    });
  }
}

class Sprint2cR4bCoordinatorCrossSprintGuardSuite {
  static {
    test("Sprint 2C-R4b B1: syncPlanWithServerUpdates ignores foreign serverLedger payloads whose sprint_id mismatches ctrl.state.plan.sprint_id", () => {
      const ctrl = {
        state: {
          status: "PAUSED",
          manualActions: [],
          plan: {
            sprint_id: "sprint-2c-r4b-clean-ledger-v1-12-9",
            title: "Clean Ledger",
            target_projects: ["core", "chatx", "tasks"],
            currentBatchIndex: 0,
            authorizedControlPlaneFiles: [],
            batches: [
              { id: "B1-ledger-sync", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "A" },
              { id: "B2-tablock-ux", title: "Batch 2", gear: "HIGH", expected_files: ["chatx/lib/B.js"], run_tests: true, prompt: "B" },
            ],
          },
        },
        hasPlan: () => true,
        _persistState() {},
        _emitStateChange() {},
      };

      // Foreign ledger from another tab (e.g. hcip yard sprint) MUST be ignored completely
      const foreignIgnored = SprintRuntimeCoordinator.syncPlanWithServerUpdates(ctrl, [], {
        sprint_id: "hcip-v11-site-part6-b2-to-b5",
        current_batch_index: 1,
        batches: [
          { id: "B2C-yard-json", title: "Foreign Yard", gear: "MED", expected_files: ["hcip/lib/Yard.py"], run_tests: true, prompt: "Yard" },
        ],
      });
      assert.equal(foreignIgnored, false);
      assert.deepEqual(
        ctrl.state.plan.batches.map((b) => b.id),
        ["B1-ledger-sync", "B2-tablock-ux"]
      );

      // Matching sprint_id server ledger syncs cleanly
      const matchingSynced = SprintRuntimeCoordinator.syncPlanWithServerUpdates(ctrl, [], {
        sprint_id: "sprint-2c-r4b-clean-ledger-v1-12-9",
        current_batch_index: 1,
        batches: [
          { id: "B1-ledger-sync", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "A" },
          { id: "B1b-sub", title: "Batch 1b", gear: "HIGH", expected_files: ["chatx/tests/TestA.js"], run_tests: true, prompt: "A2" },
          { id: "B2-tablock-ux", title: "Batch 2", gear: "HIGH", expected_files: ["chatx/lib/B.js"], run_tests: true, prompt: "B" },
        ],
      });
      assert.equal(matchingSynced, true);
      assert.deepEqual(
        ctrl.state.plan.batches.map((b) => b.id),
        ["B1-ledger-sync", "B1b-sub", "B2-tablock-ux"]
      );
      assert.equal(ctrl.state.plan.currentBatchIndex, 1);
    });
  }
}

class Sprint2cR5CoordinatorKeepAwakeAndYoloSuite {
  static {
    test("Sprint 2C-R5 B4: SprintRuntimeCoordinator emits GEMX_SYNC_TAB_KEEP_AWAKE active/inactive transitions and guards heartbeat YOLO with live composer text", async () => {
      const { storage, hud, stageCalls } = buildFixture();
      let editorText = "User is actively typing a prompt in composer";
      hud.doc.querySelector = (sel) =>
        String(sel).includes("ql-editor") ? { innerText: editorText, textContent: editorText } : null;

      const yoloArgs = [];
      hud.sprintController.yoloAutoStart = true;
      hud.sprintController.evaluateTurnZeroYolo = async (turns, opts) => {
        yoloArgs.push({ turnsCount: turns.length, opts });
        return { started: false, reason: "composer_has_user_text" };
      };
      hud.sprintController.onHeartbeatTick = async () => ({ ok: true });

      const coord = new SprintRuntimeCoordinator({ hud, storage });
      coord.install();

      // 1. Busy -> Paused -> Completed transitions emit GEMX_SYNC_TAB_KEEP_AWAKE active: true -> false
      hud.sprintController._explicitKeepAwakeNext = true;
      hud.sprintController.state = {
        status: "RUNNING",
        plan: { sprint_id: "sp-keep-awake-coord", title: "KeepAwake", batches: [{ id: "B1", expected_files: ["a.js"] }] },
      };
      hud.sprintController.onStateChange(hud.sprintController.state);

      hud.sprintController.state = { ...hud.sprintController.state, status: "PAUSED" };
      hud.sprintController.onStateChange(hud.sprintController.state);

      const keepAwakeMsgs = stageCalls.filter((m) => m.type === GemxConfig.MSG.SYNC_TAB_KEEP_AWAKE);
      assert.equal(keepAwakeMsgs.length, 2);
      assert.equal(keepAwakeMsgs[0].active, true);
      assert.equal(keepAwakeMsgs[0].explicitStart, true);
      assert.equal(keepAwakeMsgs[0].sprintId, "sp-keep-awake-coord");
      assert.equal(keepAwakeMsgs[1].active, false);
      assert.equal(keepAwakeMsgs[1].reason, "paused");

      // 2. Heartbeat auto-evaluation forwards live composerText into evaluateTurnZeroYolo
      hud.sprintController.state = { status: "IDLE", plan: null, seedManifest: null };
      await coord.handleHeartbeatTick({ ts: 12345 });
      assert.equal(yoloArgs.length, 1);
      assert.equal(yoloArgs[0].opts.composerText, "User is actively typing a prompt in composer");

      editorText = "\n";
      await coord.handleHeartbeatTick({ ts: 12399 });
      assert.equal(yoloArgs.length, 2);
      assert.equal(yoloArgs[1].opts.composerText, "\n");
    });
  }
}

test("Sprint 2C-R2 B3-sprint-sync: prepareManualOrHaltedRecovery clears wedged _loopRunning & PAUSED_QUARANTINE counters, syncPlanWithServerUpdates is idempotent, and handleResumeSyncHalt runs 1-round repair then stages unsent", async () => {
  const stagedDrafts = [];
  const notices = [];
  const ctrl = {
    _loopRunning: true,
    _activeLoopPromise: Promise.resolve(true),
    _quarantinedBlockIds: new Set(),
    state: {
      status: "PAUSED_QUARANTINE",
      syntaxRepairAttempts: 3,
      inQuarantineRepair: true,
      resumeQuarantineRepairCount: 0,
      pendingOutbound: { gear: "MED", prompt: "stale", outboundKind: "repair_syntax" },
      manualActions: [],
      plan: {
        sprint_id: "sp-b3-coord",
        title: "Coord Sync",
        target_projects: ["chatx"],
        currentBatchIndex: 0,
        authorizedControlPlaneFiles: ["chatx/manifest.json"],
        batches: [
          { id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js", "chatx/lib/B.js"], run_tests: true, prompt: "Build A & B" },
          { id: "B2", title: "Batch 2", gear: "MED", expected_files: ["chatx/lib/C.js"], run_tests: true, prompt: "Build C" },
        ],
      },
    },
    hasPlan: () => true,
    isPaused: () => String(ctrl.state.status).startsWith("PAUSED"),
    getCurrentBatch: () => ctrl.state.plan.batches[ctrl.state.plan.currentBatchIndex],
    constructor: {
      STATUS: { PAUSED_QUARANTINE: "PAUSED_QUARANTINE" },
      isPausedStatus: (s) => String(s || "").startsWith("PAUSED"),
      isHaltedStatus: (s) => String(s || "").startsWith("HALTED_"),
    },
    injector: {
      stageRetryPromptInComposer: async (txt) => stagedDrafts.push(txt),
    },
    _ensurePromptsLoaded: async () => {},
    _renderTemplate: (_k, vars) => `[${vars.GEAR}] Fix ${vars.BATCH_ID} (${vars.ERROR_SUMMARY})`,
    _setStatus: (st, detail) => {
      ctrl.state.status = st;
      ctrl.state.statusDetail = detail;
    },
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    _persistState() {},
    _emitStateChange() {},
  };

  // 1. prepareManualOrHaltedRecovery clears wedged _loopRunning and resets PAUSED_QUARANTINE counters
  const prep = SprintRuntimeCoordinator.prepareManualOrHaltedRecovery(ctrl, "resume");
  assert.equal(prep.wasQuarantine, true);
  assert.equal(ctrl._loopRunning, false);
  assert.equal(ctrl._activeLoopPromise, null);
  assert.equal(ctrl.state.syntaxRepairAttempts, 0);
  assert.equal(ctrl.state.inQuarantineRepair, false);
  assert.equal(ctrl.state.pendingOutbound, null);

  // 2. syncPlanWithServerUpdates applies split_current idempotently and syncs server ledger batches
  const splitPayload = {
    op: "split_current",
    current_batch: { id: "B1A", title: "Batch 1A", expected_files: ["chatx/lib/A.js"] },
    insert_batches: [{ id: "B1B", title: "Batch 1B", gear: "MED", expected_files: ["chatx/lib/B.js"], run_tests: true, prompt: "Build B" }],
  };
  assert.equal(SprintRuntimeCoordinator.syncPlanWithServerUpdates(ctrl, [splitPayload]), true);
  assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1A", "B1B", "B2"]);
  assert.equal(SprintRuntimeCoordinator.syncPlanWithServerUpdates(ctrl, [splitPayload]), false);
  assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1A", "B1B", "B2"]);

  const syncedFromLedger = SprintRuntimeCoordinator.syncPlanWithServerUpdates(ctrl, [], {
    current_batch_index: 1,
    batches: [
      { id: "B1A", title: "Batch 1A", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "A" },
      { id: "B1B", title: "Batch 1B", gear: "MED", expected_files: ["chatx/lib/B.js"], run_tests: true, prompt: "B" },
      { id: "B1C", title: "Batch 1C", gear: "MED", expected_files: ["chatx/lib/B2.js"], run_tests: true, prompt: "B2" },
      { id: "B2", title: "Batch 2", gear: "MED", expected_files: ["chatx/lib/C.js"], run_tests: true, prompt: "C" },
    ],
  });
  assert.equal(syncedFromLedger, true);
  assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1A", "B1B", "B1C", "B2"]);
  assert.equal(ctrl.state.plan.currentBatchIndex, 1);

  // 3. handleResumeSyncHalt runs 1-round Quarantine auto-repair on 1st hit, and stages unsent + error toast on 2nd hit
  const syncHalt = {
    halted: true,
    haltKind: "quarantine",
    failedTurnNumber: 6,
    failedBlock: { blockId: "t6-quar-blk", patchPaths: ["chatx/lib/B.js"], filePaths: ["chatx/lib/B.js"] },
    failedResponse: {
      status: 422,
      data: {
        quarantined: true,
        quarantine: { files_dir: "tasks/data/.quarantine/files" },
        errors: [{ rel_path: "chatx/lib/B.js", line: 12, message: "Overlapping hunks" }],
        error: "Overlapping hunks in B.js",
      },
    },
  };
  const step1 = await SprintRuntimeCoordinator.handleResumeSyncHalt(ctrl, syncHalt, [{ turnNumber: 6, isStreaming: false }]);
  assert.equal(step1?.type, "SEND_OUTBOUND");
  assert.equal(step1?.outboundKind, "repair_syntax");
  assert.equal(ctrl._quarantinedBlockIds.has("t6-quar-blk"), true);
  assert.equal(stagedDrafts.length, 0);

  const step2 = await SprintRuntimeCoordinator.handleResumeSyncHalt(ctrl, syncHalt, [{ turnNumber: 6, isStreaming: false }]);
  assert.equal(step2, null);
  assert.equal(stagedDrafts.length, 1);
  assert.match(stagedDrafts[0], /Overlapping hunks in B\.js/);
  assert.ok(notices.some((n) => n.isErr === true && n.msg.includes("Turn #6") && n.msg.includes("chatx/lib/B.js")));
});

test("Sprint 2C-R Batch 4: SprintRuntimeCoordinator records AWAITING_MANUAL_ACTIONS turn watermark and auto-completes once Stage-4 confirmation settles", async () => {
  const { storage, hud } = buildFixture();
  const completedReasons = [];
  hud.turns = [{ turnNumber: 1, isStreaming: false, captureBlocks: [] }, { turnNumber: 2, isStreaming: false, captureBlocks: [] }];
  hud.sprintController.completeManualActionsGate = async (reason) => {
    completedReasons.push(reason);
    hud.sprintController.state.status = "COMPLETED";
    return { ok: true };
  };
  const coord = new SprintRuntimeCoordinator({ hud, storage });
  coord.install();
  hud.sprintController.state.status = "AWAITING_MANUAL_ACTIONS";
  hud.sprintController.onStateChange(hud.sprintController.state);
  assert.equal(coord._stage4WatermarkTurnCount, 2);
  await coord.evaluateStage4TurnSettlement();
  assert.equal(hud.sprintController.state.status, "AWAITING_MANUAL_ACTIONS");
  assert.equal(completedReasons.length, 0);
  hud.turns.push({ turnNumber: 3, isStreaming: true, captureBlocks: [] });
  await coord.evaluateStage4TurnSettlement();
  assert.equal(hud.sprintController.state.status, "AWAITING_MANUAL_ACTIONS");
  hud.turns[2].isStreaming = false;
  await coord.handleHeartbeatTick({ ts: 9000 });
  assert.equal(hud.sprintController.state.status, "COMPLETED");
  assert.deepEqual(completedReasons, ["Verified via settled Stage-4 confirmation turn."]);
});

test("SprintRuntimeCoordinator defaults Stream Lock Off, never clobbers server SprintStateLedger on backup/rehydrate, migrates __root_app__, and clears toasts", async () => {
  const savedSprint = {
    wmcGemxSprintBackups_v1: {
      "__root_app__": { savedAt: Date.now() - 1000, state: { status: "PAUSED", plan: { sprint_id: "legacy-root", title: "Stale Root", batches: [] } } },
      "/app": { savedAt: Date.now() - 1000, state: { status: "PAUSED", plan: { sprint_id: "legacy-app", title: "Stale App", batches: [] } } },
      "/u/1/app": { savedAt: Date.now() - 1000, state: { status: "PAUSED", plan: { sprint_id: "legacy-u1-app", title: "Stale U1 App", batches: [] } } },
      "/u/1/app/chat_abc123": {
        savedAt: Date.now(),
        state: { status: "RUNNING", statusDetail: "Running Batch 2", plan: { sprint_id: "sp-2c", title: "Sprint 2C", batches: [{ id: "1", title: "B1", expected_files: ["x.py"] }] } },
      },
    },
  };
  const { store, storage, hud, createdById, classes, stageCalls, probeCalls, ledgerCalls } = buildFixture(savedSprint);
  const coord = new SprintRuntimeCoordinator({ hud, storage });
  coord.install();
  assert.equal(hud.runtimeCoordinator, coord);
  for (const k of ["__root_app__", "/app", "/u/1/app"]) assert.equal(k in store.wmcGemxSprintBackups_v1, false);

  const chk = createdById.get("gxChkStreamLock");
  assert.equal(chk?.checked, false);
  assert.equal(hud.sprintController.enableStreamSemaphore, false);
  chk.checked = true;
  chk.dispatch("change");
  assert.equal(hud.sprintController.enableStreamSemaphore, true);
  assert.equal(store.wmcGemxSettings_v1.enableStreamSemaphore, true);

  const stageRes = await hud.sprintController.runtimeMessenger({ type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear: "MED", isSprintTurn: true, prompt: "[MED] Step" });
  assert.equal(stageRes.ok, true);
  assert.equal(stageCalls.filter((m) => m.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB).length, 4);
  assert.deepEqual(stageCalls.find((m) => m.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB).thinkingOpts, { idleWaitMs: 0 });

  const prevChrome = globalThis.chrome;
  let senderTabId = 401;
  const fakeRt = {
    sendMessage(m) {
      if (this !== fakeRt) throw new TypeError("Illegal invocation");
      if (m?.type === GemxConfig.MSG.GET_SENDER_TAB_CONTEXT) return Promise.resolve({ ok: true, tabId: senderTabId });
      return Promise.resolve({ ok: true, sent: true, echoed: m.type });
    },
  };
  globalThis.chrome = { runtime: fakeRt };
  try {
    const bindFix = buildFixture({}, "/u/1/app/chat_bind");
    bindFix.hud.sprintController.runtimeMessenger = fakeRt.sendMessage;
    bindFix.hud.runtimeMessenger = fakeRt.sendMessage;
    bindFix.hud.injector = { runtimeMessenger: fakeRt.sendMessage };
    new SprintRuntimeCoordinator({ hud: bindFix.hud, storage: bindFix.storage }).install();
    assert.equal((await bindFix.hud.sprintController.runtimeMessenger({ type: "PING_SW" })).echoed, "PING_SW");
    assert.equal((await bindFix.hud.runtimeMessenger({ type: GemxConfig.MSG.TRIGGER_SEND_IN_TAB })).echoed, GemxConfig.MSG.TRIGGER_SEND_IN_TAB);
    assert.equal((await bindFix.hud.injector.runtimeMessenger({ type: "PING_INJ" })).echoed, "PING_INJ");

    const sessMap = {};
    const sessArea = {
      get(keys, cb) { const out = {}; for (const k of keys) if (k in sessMap) out[k] = sessMap[k]; cb?.(out); return Promise.resolve(out); },
      set(obj, cb) { Object.assign(sessMap, obj); cb?.(); return Promise.resolve(); },
      remove(keys, cb) { for (const k of keys) delete sessMap[k]; cb?.(); return Promise.resolve(); },
    };
    const rootFix = buildFixture({}, "/u/1/app?hl=en");
    rootFix.hud.sprintController.runtimeMessenger = fakeRt.sendMessage;
    rootFix.hud.runtimeMessenger = fakeRt.sendMessage;
    const rootCoord = new SprintRuntimeCoordinator({ hud: rootFix.hud, storage: rootFix.storage, sessionStorage: sessArea });
    rootCoord.backupSprintState({
      status: "STREAMING",
      lastOutbound: { gear: "HIGH", prompt: "[HIGH]\nRoot B1", fileSpecs: [] },
      plan: { sprint_id: "sp-root-1", title: "Root Started Sprint", batches: [{ id: "1", title: "B1", expected_files: ["a.js"] }] },
    });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal("wmcGemxSprintBackups_v1" in rootFix.store, false);

    senderTabId = 402;
    const tabOtherFix = buildFixture({}, "/u/1/app");
    tabOtherFix.hud.runtimeMessenger = fakeRt.sendMessage;
    assert.equal(await new SprintRuntimeCoordinator({ hud: tabOtherFix.hud, storage: tabOtherFix.storage, sessionStorage: sessArea }).tryRehydrateReloadedSprint(), false);

    senderTabId = 401;
    const slotMismatchFix = buildFixture({}, "/u/2/app");
    slotMismatchFix.hud.runtimeMessenger = fakeRt.sendMessage;
    assert.equal(await new SprintRuntimeCoordinator({ hud: slotMismatchFix.hud, storage: slotMismatchFix.storage, sessionStorage: sessArea }).tryRehydrateReloadedSprint(), false);

    const reloadRootFix = buildFixture({}, "/u/1/app");
    reloadRootFix.hud.runtimeMessenger = fakeRt.sendMessage;
    assert.equal(await new SprintRuntimeCoordinator({ hud: reloadRootFix.hud, storage: reloadRootFix.storage, sessionStorage: sessArea }).tryRehydrateReloadedSprint(), true);
    assert.equal(reloadRootFix.hud.sprintController.state.status, "PAUSED");
    assert.equal(reloadRootFix.hud.sprintController.state.pendingOutbound?.prompt, "[HIGH]\nRoot B1");

    const promotedReloadFix = buildFixture({}, "/u/1/app/new_slug");
    promotedReloadFix.hud.runtimeMessenger = fakeRt.sendMessage;
    const promotedCoord = new SprintRuntimeCoordinator({ hud: promotedReloadFix.hud, storage: promotedReloadFix.storage, sessionStorage: sessArea });
    promotedCoord.backupSprintState(promotedReloadFix.hud.sprintController.state);
    assert.equal(await promotedCoord.tryRehydrateReloadedSprint(), true);
    assert.equal(promotedReloadFix.hud.sprintController.state.plan.sprint_id, "sp-root-1");
    assert.ok(promotedReloadFix.store.wmcGemxSprintBackups_v1["/u/1/app/new_slug"]);
    assert.equal(Object.keys(sessMap).length, 0);
  } finally { globalThis.chrome = prevChrome; }

  await coord.tryRehydrateReloadedSprint();
  assert.equal(hud.sprintController.state.status, "PAUSED");
  assert.equal(hud.sprintController.state.plan.sprint_id, "sp-2c");
  coord.backupSprintState(hud.sprintController.state);
  assert.equal(ledgerCalls.length, 0);

  assert.equal(coord.syncBridgeStatusDrift({ running_bridge_version: "1.9.0", disk_bridge_version: "1.12.1", disk_gemx_version: GemxConfig.VERSION }).hasDrift, true);
  assert.match(hud.els.dot.title, /gemclaw-serve RAM v1\.9\.0 != disk v1\.12\.1/);
  hud.els.dot.className = "gemx-dot online";
  assert.equal(coord.syncBridgeStatusDrift({ running_bridge_version: "1.12.1", disk_bridge_version: "1.12.1", disk_gemx_version: "9.9.9" }).hasDrift, true);
  assert.match(hud.els.dot.title, /GemX tab v.* != disk v9\.9\.9/);
  assert.equal((await hud.bridge.runProbe("[PROBE]\ncmd: pwd\n[/PROBE]", { gearTag: "[HIGH]" })).opts.maxRounds, 1);
  assert.equal(probeCalls.length, 1);

  hud.showNotice("📖 Staged 2 [READ] slice(s) in prompt box - review & press Enter.", false);
  hud.notifyManualUserSend();
  assert.equal(classes.has("visible"), false);
  hud.showNotice("🔬 Staged [PROBE] results in prompt box - review & press Enter.", false);
  hud.turns.push({ turnNumber: 2, isStreaming: false });
  hud.refreshFromDom();
  assert.equal(classes.has("visible"), false);
});

test("SprintRuntimeCoordinator serializes MV3 heartbeat wakeups, enforces pre-send unapplied-block gate, runs 400ms settle recheck, and resets halted counters", async () => {
  const { storage, hud } = buildFixture();
  let refreshCount = 0;
  let autoProbeCount = 0;
  let autoReadCount = 0;
  let hbControllerTicks = 0;
  let releaseProbeGate = null;

  hud.refreshFromDom = () => {
    refreshCount += 1;
  };
  hud.turns = [
    {
      turnNumber: 2,
      isStreaming: false,
      captureBlocks: [
        { blockId: "p-1", isCaptureBlock: true, isProbeBlock: true, channels: ["PROBE"] },
        { blockId: "r-1", isCaptureBlock: true, isProbeBlock: false, channels: ["READ"] },
      ],
    },
  ];
  hud.probeController = {
    shouldAutoEvaluateBlock: (_t, b) => b.blockId === "p-1" && autoProbeCount === 0,
    evaluateAutoProbe: async () => {
      autoProbeCount += 1;
      await new Promise((r) => {
        releaseProbeGate = r;
      });
    },
  };
  hud.readController = {
    shouldAutoEvaluateBlock: (_t, b) => b.blockId === "r-1" && autoReadCount === 0,
    evaluateAutoRead: async () => {
      autoReadCount += 1;
    },
  };
  hud.sprintController.onHeartbeatTick = async (msg) => {
    hbControllerTicks += 1;
    assert.equal(msg._alreadyRefreshedDom, true);
    return { ok: true, resumed: false };
  };

  const coord = new SprintRuntimeCoordinator({ hud, storage });
  coord.install();

  // 1. Overlapping GEMX_SPRINT_HEARTBEAT_TICK events serialize under non-reentrant async lock
  const tick1Promise = coord.handleHeartbeatTick({ ts: 5000 });
  await Promise.resolve();
  const tick2Res = await coord.handleHeartbeatTick({ ts: 5050 });
  assert.equal(tick2Res.skippedReentrant, true);
  assert.equal(refreshCount, 1);

  releaseProbeGate();
  const tick1Res = await tick1Promise;
  assert.equal(tick1Res.heartbeatHandled, true);
  assert.equal(autoProbeCount, 1);
  assert.equal(autoReadCount, 1);
  assert.equal(hbControllerTicks, 1);

  // Subsequent tick after lock release executes normally
  const tick3Res = await coord.handleHeartbeatTick({ ts: 7500 });
  assert.equal(tick3Res.heartbeatHandled, true);
  assert.equal(refreshCount, 2);

  // 2. 400ms post-settle DOM double-check recovers late-hydrated capture blocks
  const sleepSpans = [];
  let lateTurns = [{ turnNumber: 3, isStreaming: false, captureBlocks: [] }];
  const recheckCtrl = {
    postSettleRecheckMs: 400,
    _pauseRequested: false,
    onRefreshDom() {},
    getTurns: () => lateTurns,
    _sleep: async (ms) => {
      sleepSpans.push(ms);
      lateTurns = [
        {
          turnNumber: 3,
          isStreaming: false,
          captureBlocks: [{ blockId: "late-b1", isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"] }],
        },
      ];
    },
  };
  const rechecked = await SprintRuntimeCoordinator.inspectSettledTurnWithRecheck(recheckCtrl, {});
  assert.deepEqual(sleepSpans, [400]);
  assert.equal(rechecked.captureBlocks.length, 1);
  assert.equal(rechecked.captureBlocks[0].blockId, "late-b1");

  // 3. Pre-send unapplied-block hard gate aborts redundant send and applies pending block
  const appliedIds = new Set();
  const gateCtrl = {
    _loopRunning: true,
    _interceptedNextStep: null,
    state: {
      inFinalAllGate: false,
      batchStartTurnNumber: 1,
      manifestTurnNumber: 1,
      verifiedBatchFiles: [],
      pendingOutbound: { gear: "HIGH", prompt: "retry", outboundKind: "stream_retry" },
      streamRetryCount: 1,
    },
    hasPlan: () => true,
    onRefreshDom() {},
    _persistState() {},
    _hasBlockApplied: (id) => appliedIds.has(id),
    getTurns: () => [
      {
        turnNumber: 2,
        isStreaming: false,
        captureBlocks: [
          {
            blockId: "unapplied-f1",
            isCaptureBlock: true,
            allTagsClosed: true,
            channels: ["FILE", "SPRINT_UPDATE"],
            hasSprintUpdateBlock: true,
            sprintUpdatePayloads: ['{"op":"append_manual_actions"}'],
            filePaths: ["chatx/manifest.json"],
          },
        ],
      },
    ],
    _reconcileCurrentBatchWithDisk: async () => ({
      allBatchesComplete: false,
      allVerified: false,
      hasIncompleteParts: false,
    }),
    _syncChronologicalUnappliedBlocksOnResume: async () => {
      appliedIds.add("unapplied-f1");
      return {
        appliedCount: 1,
        halted: false,
        lastBlock: {
          blockId: "unapplied-f1",
          hasSprintUpdateBlock: true,
          sprintUpdatePayloads: ['{"op":"append_manual_actions"}'],
        },
        lastIngestData: { counts: { FILE: 1 } },
      };
    },
  };
  const gateRes = await SprintRuntimeCoordinator.guardPreSendUnappliedBlocks(gateCtrl);
  assert.equal(gateRes.intercepted, true);
  assert.equal(gateCtrl.state.pendingOutbound, null);
  assert.equal(gateCtrl._interceptedNextStep.type, "CONTINUE_AFTER_INGEST");
  assert.deepEqual(gateCtrl._interceptedNextStep.block.sprintUpdatePayloads, []);

  // 4. Manual apply clears pendingOutbound, and HALTED_MAX_DEBUG / HALTED_HARD_STOP reset repair counters
  const stampedManual = [];
  const haltedCtrl = {
    state: {
      status: "HALTED_MAX_DEBUG",
      pendingOutbound: { gear: "HIGH", prompt: "stale", outboundKind: "repair_test" },
      streamRetryCount: 1,
      testRepairAttempts: 2,
      syntaxRepairAttempts: 3,
    },
    constructor: { isHaltedStatus: (s) => String(s || "").startsWith("HALTED_") },
    _recordAppliedBlockIds: (blks, tNum) => stampedManual.push({ blks, tNum }),
    _persistState() {},
  };
  SprintRuntimeCoordinator.prepareManualOrHaltedRecovery(haltedCtrl, "manual_apply", {
    blockId: "manual-b2",
    turnNumber: 4,
  });
  assert.equal(haltedCtrl.state.pendingOutbound, null);
  assert.equal(haltedCtrl.state.testRepairAttempts, 0);
  assert.equal(haltedCtrl.state.syntaxRepairAttempts, 0);
  assert.equal(stampedManual.length, 1);

  haltedCtrl.state.status = "HALTED_HARD_STOP";
  haltedCtrl.state.testRepairAttempts = 2;
  haltedCtrl.state.syntaxRepairAttempts = 1;
  const hardRes = SprintRuntimeCoordinator.prepareManualOrHaltedRecovery(haltedCtrl, "resume");
  assert.equal(hardRes.wasHalted, true);
  assert.equal(hardRes.wasHardStop, true);
  assert.equal(haltedCtrl.state.testRepairAttempts, 0);
  assert.equal(haltedCtrl.state.syntaxRepairAttempts, 0);
});

test("test_guardPreSendUnappliedBlocks_stage4", async () => {
  const applied = new Set(["b-t17-ok"]);
  const badgePatches = [];
  let syncResumeCalls = 0;
  const mkBlk = (blockId, rel) => ({
    blockId, isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"], filePaths: [rel], patchPaths: [rel],
  });
  const turns = [
    { turnNumber: 16, isStreaming: false, captureBlocks: [mkBlk("b-t16-failed", "chatx/lib/Widget.js")] },
    { turnNumber: 17, isStreaming: false, captureBlocks: [mkBlk("b-t17-ok", "chatx/lib/Widget.js")] },
    { turnNumber: 18, isStreaming: false, captureBlocks: [mkBlk("b-t18-leftover", "chatx/lib/Other.js")] },
  ];
  const ctrl = {
    appliedBlockIds: applied,
    state: {
      status: "AWAITING_MANUAL_ACTIONS", inFinalAllGate: true, manifestTurnNumber: 2,
      batchStartTurnNumber: 15, lastProcessedTurnNumber: 17, verifiedBatchFiles: ["chatx/lib/Widget.js"],
    },
    hasPlan: () => true, onRefreshDom() {}, _persistState() {}, _hasBlockApplied: (id) => applied.has(id),
    getTurns: () => turns,
    onBlockStateUpdate: (id, patch) => badgePatches.push({ id, patch }),
    _syncChronologicalUnappliedBlocksOnResume: async () => { syncResumeCalls += 1; return { appliedCount: 1, halted: false }; },
  };

  assert.equal(SprintRuntimeCoordinator.hasEligibleUnappliedBlocks(ctrl, turns), false);
  const gateRes = await SprintRuntimeCoordinator.guardPreSendUnappliedBlocks(ctrl);
  assert.equal(gateRes.intercepted, false);
  assert.equal(syncResumeCalls, 0, "Stage-4 must never replay older unapplied blocks over newer writes");
  assert.equal(applied.has("b-t16-failed"), true);
  assert.equal(applied.has("b-t18-leftover"), true);
  assert.ok(badgePatches.some((b) => b.id === "b-t16-failed" && /Skipped stale/.test(b.patch.badgeText)));
});

test("test_inspectSettledTurnWithRecheck_hiddenFence", async () => {
  let waited = 0;
  const rawTxt = "`````text\n[PATCH:chatx/lib/Widget.js]\n@@ replace Widget.run\n`````";
  let turns = [{ turnNumber: 9, isStreaming: false, rawVisibleText: rawTxt, captureBlocks: [] }];
  const ctrl = {
    doc: { hidden: true }, postSettleRecheckMs: 400,
    onRefreshDom() {
      if (waited >= 1225) {
        turns = [{
          turnNumber: 9, isStreaming: false, rawVisibleText: rawTxt,
          captureBlocks: [{ blockId: "late-hidden-9", isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"], patchPaths: ["chatx/lib/Widget.js"] }],
        }];
      }
    },
    getTurns: () => turns,
    _sleep(ms) {
      if (this !== ctrl) throw new TypeError("Illegal invocation");
      waited += ms;
      return Promise.resolve();
    },
  };
  const snap = await SprintRuntimeCoordinator.inspectSettledTurnWithRecheck(ctrl, {});
  assert.equal(snap.captureBlocks.length, 1);
  assert.equal(snap.captureBlocks[0].blockId, "late-hidden-9");
  assert.ok(waited >= 1225 && waited <= 1500);
});

test("test_sprintQueueDrain_admitAndLaunch", async () => {
  const { storage, hud, stageCalls, ledgerCalls } = buildFixture();
  let fiveHourPct = 76.0, queuedCount = 1;
  const claimedLaunches = [];
  hud.bridge.lastStatusData = { quota_status: { primary: { fiveHourPct } }, sprint_queue: { queued_count: queuedCount, can_admit_any: true } };
  hud.sprintController.maybeClaimPendingLaunch = async (st) => { claimedLaunches.push(st.pending_sprint_launch.launch_id); return { ok: true, claimed: true }; };
  hud.bridge.sprintLedger = async (payload) => {
    ledgerCalls.push(payload);
    queuedCount = 0;
    return {
      ok: true,
      data: {
        ok: true, admitted: true, projected_5h_pct: 78.0, queued_count: 0, pending_launch: { launch_id: "lnch-q-01" },
        item: { sprint_id: "QS-NEXT", kind: "seed", payload: { sprint_id: "QS-NEXT", gear: "HIGH", target_projects: ["qs"], prompt: "Go" } },
      },
    };
  };
  const coord = new SprintRuntimeCoordinator({ hud, storage });
  coord.install();
  assert.equal((await coord.handleHeartbeatTick({ ts: 1000 })).queueDrain.admitted, false);
  assert.equal(ledgerCalls.length, 0);
  fiveHourPct = 68.0;
  hud.bridge.lastStatusData.quota_status.primary.fiveHourPct = 68.0;
  hud.sprintController.state.status = "COMPLETED";
  hud.sprintController.onStateChange(hud.sprintController.state);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ledgerCalls.length, 1);
  assert.equal(ledgerCalls[0].op, "queue_admit");
  assert.equal(ledgerCalls[0].current_5h_pct, 68.0);
  assert.deepEqual(claimedLaunches, ["lnch-q-01"]);
  assert.equal(stageCalls.some((m) => m.type === "GEMX_SPRINT_HANDOFF"), false);
});

test("test_wrapSprintStageMessenger_diagAndStorage", async () => {
  const prevChrome = globalThis.chrome;
  const throwingStorage = { local: null };
  Object.defineProperty(throwingStorage, "session", { get() { throw new Error("Access to storage.session is not allowed"); } });
  globalThis.chrome = { storage: throwingStorage, runtime: { lastError: { message: "Access to storage is not allowed from this context." } } };
  try {
    let mode = "empty_fail";
    const { hud } = buildFixture();
    const restrictedStorage = {
      get(_k, cb) { cb?.(undefined); return Promise.reject(new Error("Access to storage is not allowed")); },
      set(_o, cb) { cb?.(); return Promise.reject(new Error("Access to storage is not allowed")); },
    };
    const mockSend = async (msg) => {
      if (msg.type !== GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) return { ok: true };
      if (mode === "empty_fail") return { ok: false, sent: false, statusCode: "UNVERIFIED_PICKER_UI", pageState: "IDLE", activeSummary: "4 Neon · MED", error: "", logMsg: "" };
      if (mode === "null_res") return null;
      throw new Error("Access to storage is not allowed from this context");
    };
    hud.sprintController.runtimeMessenger = mockSend;
    hud.runtimeMessenger = (m) => mockSend(m);
    const coord = new SprintRuntimeCoordinator({ hud, storage: restrictedStorage });
    assert.equal(coord.sessionStorageArea, null);
    coord.install();
    coord.setStreamLockEnabled(true, true);
    const r1 = await hud.sprintController.runtimeMessenger({ type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear: "MED", isSprintTurn: true, prompt: "[MED] B1" });
    assert.equal(r1.ok, false);
    assert.equal(r1.sent, false);
    assert.match(r1.error, /statusCode=UNVERIFIED_PICKER_UI.*pageState=IDLE.*activeSummary=4 Neon · MED/);
    assert.equal(r1.logMsg, r1.error);
    const rNonSprint = await hud.runtimeMessenger({ type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear: "HIGH", isSprintTurn: false, prompt: "[HIGH] Manual" });
    assert.equal(rNonSprint.ok, false);
    assert.match(rNonSprint.error, /statusCode=UNVERIFIED_PICKER_UI.*pageState=IDLE.*activeSummary=4 Neon · MED/);
    assert.ok(rNonSprint.logMsg.length > 0);
    mode = "null_res";
    const r2 = await hud.sprintController.runtimeMessenger({ type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear: "HIGH", isSprintTurn: true, prompt: "[HIGH] B1" });
    assert.equal(r2.ok, false);
    assert.match(r2.error, /STAGE_AND_SEND_IN_TAB failed for \[HIGH\].*statusCode=UNKNOWN.*pageState=unknown.*activeSummary=unverified/);
    assert.ok(r2.logMsg.length > 0);
    mode = "throw_err";
    const r3 = await hud.sprintController.runtimeMessenger({ type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear: "MED", isSprintTurn: true, prompt: "[MED] B1" });
    assert.equal(r3.ok, false);
    assert.match(r3.error, /Access to storage is not allowed/);
    assert.equal(r3.logMsg, r3.error);
  } finally { globalThis.chrome = prevChrome; }
});

test("test_completionAutomator_wire", async () => {
  const { storage, hud, stageCalls } = buildFixture({ [SprintCompletionAutomator.STORAGE_KEY_AUTO_CLOSE]: true }, "/u/1/app/chatfin01");
  const harvestCalls = [];
  hud.archiveController = { harvester: { harvestFullChat: async (o) => { harvestCalls.push(o); return { ok: true, turnCount: 5 }; } } };
  hud.win = { location: { href: "https://gemini.google.com/u/1/app/chatfin01", pathname: "/u/1/app/chatfin01" } };
  const coord = new SprintRuntimeCoordinator({ hud, storage });
  coord.install();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hud.completionAutomator, coord.completionAutomator);
  assert.equal(coord.completionAutomator.autoCloseCleanWorkers, true);

  hud.sprintController.state = {
    status: "AWAITING_MANUAL_ACTIONS",
    manualActions: [{ title: "Reload" }],
    plan: { sprint_id: "SPRINT-FINISHER", target_projects: ["chatx", "qs"], manual_actions: [{ title: "Reload" }] },
  };
  hud.sprintController.onStateChange(hud.sprintController.state);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(harvestCalls.length, 1);
  assert.equal(harvestCalls[0].titleOverride, "chatx: Sprint SPRINT-FINISHER");
  assert.equal(stageCalls.some((m) => m.type === SprintCompletionAutomator.MSG_RENAME_CHAT_SIDEBAR), true);
  assert.equal(stageCalls.some((m) => m.type === SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB), false);

  const drawerBody = hud.doc.createElement("div");
  hud.sprintRenderer.renderSprintDrawer(hud.doc.createElement("div"), drawerBody);
  const bar = drawerBody.children.find((c) => c.id === SprintCompletionAutomator.FINISHER_BAR_ID);
  assert.ok(bar, "renderSprintDrawer must mount #gxSprintFinisherBar");
  const btn = bar.children.find((c) => c.id === SprintCompletionAutomator.BTN_COMPLETE_HARVEST_CLOSE_ID);
  assert.equal(btn?.textContent, SprintCompletionAutomator.LABEL_COMPLETE_HARVEST_CLOSE);
  const chk = bar.children[0]?.children?.find((c) => c.id === SprintCompletionAutomator.CHK_AUTO_CLOSE_WORKERS_ID);
  assert.equal(chk?.checked, true);

  hud.sprintController.state = { ...hud.sprintController.state, status: "COMPLETED", manualActions: [] };
  hud.sprintController.onStateChange(hud.sprintController.state);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(harvestCalls.length, 2);
  assert.equal(stageCalls.some((m) => m.type === SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB), true);
});

test("test_syncBridgeStatusDrift_independent", async () => {
  const { storage, hud } = buildFixture();
  const hbMsgs = [];
  hud.gemxVersion = "1.13.51";
  hud.telemetryMessenger = (m) => { hbMsgs.push(m); return Promise.resolve({ ok: true }); };
  const telem = { tab_count: 3, stale_tab_count: 0, tab: { title: "Drift Tab", sprint_id: "CHELAX-TABS", js_heap_used_mb: 88.5, windows: { "1m": { commands: { count: 1, avg_wall_ms: 20, avg_cpu_ms: 4 }, polls: { count: 5, avg_wall_ms: 1, avg_cpu_ms: 0.1 } } } } };
  hud.pollBridgeStatus = async () => { const res = await hud.bridge.getStatus(); if (res.data.version !== hud.gemxVersion) { hud.versionDrift = true; hud.els.dot.className = "gemx-dot offline"; hud.els.dot.title = "Version drift: cross-project"; } return res; };
  hud.bridge.getStatus = async () => ({ ok: true, data: { version: "2.4.0", running_bridge_version: "2.4.0", disk_bridge_version: "2.4.0", disk_gemx_version: "1.13.51", tab_telemetry: telem } });
  const coord = new SprintRuntimeCoordinator({ hud, storage });
  coord.install();
  await hud.pollBridgeStatus();
  assert.deepEqual([hud.bridgeDrifted, hud.gemxDrifted, hud.versionDrift, hud.els.dot.className], [false, false, false, "gemx-dot online"]);
  assert.ok(hud.els.dot.title.includes("JS Heap: 88.5 MB") && hud.els.dot.title.includes("Live Tabs: 3"));
  const brOnly = coord.syncBridgeStatusDrift({ running_bridge_version: "2.3.0", disk_bridge_version: "2.4.0", disk_gemx_version: "1.13.51", tab_telemetry: telem });
  assert.deepEqual([brOnly.hasDrift, brOnly.bridgeDrift, brOnly.gemxDrift], [true, true, false]);
  assert.ok(hud.els.dot.title.includes("Version drift") && hud.els.dot.title.includes("1m: cmd=1"));
  const gxOnly = coord.syncBridgeStatusDrift({ running_bridge_version: "2.4.0", disk_bridge_version: "2.4.0", disk_gemx_version: "1.13.52" });
  assert.deepEqual([gxOnly.hasDrift, gxOnly.bridgeDrift, gxOnly.gemxDrift], [true, false, true]);
  hud.sprintController.onStateChange({ status: "RUNNING", plan: { sprint_id: "CHELAX-TABS" } });
  assert.ok(hbMsgs.some((m) => m.type === "GEMX_TAB_TELEMETRY_HEARTBEAT" && m.telemetry?.sprint_id === "CHELAX-TABS"));
});
