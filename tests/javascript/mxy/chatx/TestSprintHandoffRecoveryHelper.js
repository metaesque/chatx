import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintHandoffRecoveryHelper } from "../../../../lib/javascript/mxy/chatx/SprintHandoffRecoveryHelper.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

function createMockSessionArea() {
  const map = new Map();
  return {
    map,
    get(keys, cb) {
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (map.has(k)) out[k] = JSON.parse(JSON.stringify(map.get(k)));
      }
      if (typeof cb === "function") cb(out);
      return Promise.resolve(out);
    },
    set(items, cb) {
      for (const [k, v] of Object.entries(items || {})) {
        map.set(k, JSON.parse(JSON.stringify(v)));
      }
      if (typeof cb === "function") cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k);
      if (typeof cb === "function") cb();
      return Promise.resolve();
    },
  };
}

test("test_evaluateTurnAndContextGate_lease28", () => {
  let ledger = {
    turnCount: 24,
    effectiveContextTokens: 420000,
    band: "RED",
    tokenBand: "GREEN",
    compactedDetected: false,
  };
  const ctrl = {
    contextGateTokens: 750000,
    state: {
      plan: { sprint_id: "SP-LEASE", batches: [{ id: "B1" }, { id: "B2" }] },
      inTestRepair: false,
      inQuarantineRepair: false,
      inOoTrim: false,
      probeSubturnCount: 0,
    },
    hasPlan: () => true,
    hasSeed: () => false,
    isDiscovering: () => false,
    getRemainingBatches: () => ctrl.state.plan.batches,
    getLedger: () => ledger,
    getTurns: () => [],
  };

  // 1. Clean batch_step boundary at Turn 24 -> rotates immediately
  const cleanBoundary = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    outboundKind: "batch_step",
    turnCount: 24,
  });
  assert.equal(cleanBoundary.overGate, true);
  assert.equal(cleanBoundary.leaseGranted, false);
  assert.equal(cleanBoundary.reason, "turn24_gate");

  // 2. Active repair at Turn 24..27 with < 650k GREEN and KV-intact -> grants lease up to Turn 28
  ctrl.state.inTestRepair = true;
  const leased24 = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    turnCount: 24,
  });
  assert.equal(leased24.overGate, false);
  assert.equal(leased24.leaseGranted, true);
  assert.equal(ctrl.state.intraBatchTurnLeaseActive, true);
  assert.equal(ctrl.state.rotateAfterBatchPass, true);

  const leased27 = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    turnCount: 27,
  });
  assert.equal(leased27.overGate, false);
  assert.equal(leased27.leaseGranted, true);

  // 3. Turn 28 ceiling -> denies further lease and rotates
  const capped28 = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    turnCount: 28,
  });
  assert.equal(capped28.overGate, true);
  assert.equal(capped28.leaseGranted, false);
  assert.equal(capped28.reason, "turn28_lease_cap");

  // 4. Context >= 650k YELLOW or KV compacted during repair -> denies lease immediately
  ledger = { turnCount: 25, effectiveContextTokens: 660000, compactedDetected: false };
  const over650k = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    turnCount: 25,
  });
  assert.equal(over650k.overGate, true);
  assert.equal(over650k.leaseGranted, false);

  ledger = { turnCount: 25, effectiveContextTokens: 300000, compactedDetected: true };
  const compacted = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    turnCount: 25,
  });
  assert.equal(compacted.overGate, true);
  assert.equal(compacted.compacted, true);

  // 5. Post-pass lease cleanup flags rotation requirement
  const cleared = SprintHandoffRecoveryHelper.clearPostBatchLeaseState(ctrl.state);
  assert.equal(cleared.hadPostLeaseRotation, true);
  assert.equal(ctrl.state.intraBatchTurnLeaseActive, false);
  assert.equal(ctrl.state.rotateAfterBatchPass, false);
});

test("test_evaluateTurnAndContextGate_sticky", () => {
  let ledger = {
    turnCount: 25,
    effectiveContextTokens: 710000,
    band: "YELLOW",
    tokenBand: "YELLOW",
    compactedDetected: false,
  };
  let curIdx = 0;
  const batches = [{ id: "B1" }, { id: "B2" }];
  const ctrl = {
    contextGateTokens: 750000,
    state: {
      plan: { sprint_id: "SP-STICKY", currentBatchIndex: 0, batches },
      stickyYellowContextLease: true,
      stickyYellowLeaseBatchId: "B1",
      inTestRepair: false,
    },
    hasPlan: () => true,
    hasSeed: () => false,
    isDiscovering: () => false,
    getCurrentBatch: () => batches[curIdx],
    getRemainingBatches: () => batches.slice(curIdx),
    getLedger: () => ledger,
    getTurns: () => [],
  };

  // Sticky YELLOW lease permits intra-batch discovery and repair below 780k even >= 750k and Turn 29
  const discRes = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    outboundKind: "read_probe_reply",
    turnCount: 25,
  });
  assert.equal(discRes.overGate, false);
  assert.equal(discRes.leaseGranted, true);
  assert.equal(discRes.reason, "sticky_yellow_lease");

  ledger = { ...ledger, turnCount: 29, effectiveContextTokens: 770000 };
  const repRes = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    outboundKind: "repair_tests",
    turnCount: 29,
  });
  assert.equal(repRes.overGate, false);
  assert.equal(repRes.leaseGranted, true);

  // Clean batch boundary still gates instead of extending sticky lease across batches
  const boundRes = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    outboundKind: "batch_step",
    turnCount: 29,
  });
  assert.equal(boundRes.overGate, true);
  assert.equal(boundRes.leaseGranted, false);

  // Advancing to B2 invalidates a B1 sticky lease
  curIdx = 1;
  ctrl.state.plan.currentBatchIndex = 1;
  const nextBatchRes = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    outboundKind: "repair_tests",
    turnCount: 29,
  });
  assert.equal(nextBatchRes.overGate, true);
  assert.equal(ctrl.state.stickyYellowContextLease, false);

  // >= 780k hard wall or compaction revokes sticky lease immediately
  curIdx = 0;
  ctrl.state.plan.currentBatchIndex = 0;
  ctrl.state.stickyYellowContextLease = true;
  ctrl.state.stickyYellowLeaseBatchId = "B1";
  ledger = { ...ledger, effectiveContextTokens: 780000 };
  const wallRes = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    outboundKind: "repair_tests",
    turnCount: 26,
  });
  assert.equal(wallRes.overGate, true);
  assert.equal(wallRes.reason, "hard_wall");
  assert.equal(ctrl.state.stickyYellowContextLease, false);

  ctrl.state.stickyYellowContextLease = true;
  ledger = { turnCount: 25, effectiveContextTokens: 690000, compactedDetected: true };
  const compRes = SprintHandoffRecoveryHelper.evaluateTurnAndContextGate(ctrl, {
    outboundKind: "repair_tests",
    turnCount: 25,
  });
  assert.equal(compRes.overGate, true);
  assert.equal(compRes.compacted, true);
  assert.equal(ctrl.state.stickyYellowContextLease, false);

  // Batch completion clears sticky lease without forcing automatic Turn-28 rotation
  ctrl.state.stickyYellowContextLease = true;
  ctrl.state.stickyYellowLeaseBatchId = "B1";
  const clr = SprintHandoffRecoveryHelper.clearPostBatchLeaseState(ctrl.state);
  assert.equal(clr.hadPostLeaseRotation, false);
  assert.equal(ctrl.state.stickyYellowContextLease, false);
  assert.equal(ctrl.state.stickyYellowLeaseBatchId, "");
});

test("test_drainSettledBlocksBeforeContextGate", async () => {
  const applied = new Set();
  const ingested = [];
  const recordedSha = [];
  const turns = [
    {
      turnNumber: 24,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "blk-t24-unapplied",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["FILE"],
          filePaths: ["chatx/lib/SettledBeforeGate.js"],
          rawText:
            "[FILE:chatx/lib/SettledBeforeGate.js]\nexport const S = 1;\n[/FILE:chatx/lib/SettledBeforeGate.js]",
        },
      ],
    },
  ];
  const ctrl = {
    appliedBlockIds: applied,
    state: {
      status: "RUNNING",
      manifestTurnNumber: 1,
      batchStartTurnNumber: 20,
      lastProcessedTurnNumber: 23,
      verifiedBatchFiles: [],
      plan: {
        sprint_id: "SP-DRAIN",
        batches: [{ id: "B3", expected_files: ["chatx/lib/SettledBeforeGate.js"] }],
      },
    },
    hasPlan: () => true,
    _hasBlockApplied: (id) => applied.has(id),
    getTurns: () => turns,
    getCurrentBatch: () => ctrl.state.plan.batches[0],
    onRefreshDom() {},
    _persistState() {},
    injector: { recordAppliedHashes: (m) => recordedSha.push(m) },
    bridge: {
      async ingestCapture(raw) {
        ingested.push(raw);
        return {
          ok: true,
          status: 200,
          data: {
            counts: { FILE: 1 },
            written_files: ["chatx/lib/SettledBeforeGate.js"],
            updated_sha12: { "chatx/lib/SettledBeforeGate.js": "112233445566" },
          },
        };
      },
    },
  };

  const res = await SprintHandoffRecoveryHelper.drainSettledBlocksBeforeContextGate(ctrl);
  assert.equal(res.drained, true);
  assert.equal(ingested.length, 1);
  assert.deepEqual(ctrl.state.verifiedBatchFiles, ["chatx/lib/SettledBeforeGate.js"]);
  assert.equal(recordedSha.length, 1);
});

test("test_savePrePromotionTabState_tabIsolated", async () => {
  const sessionArea = createMockSessionArea();
  const tab101State = {
    ...SprintController.createDefaultState(),
    status: "STREAMING",
    plan: {
      sprint_id: "SP-TAB-101",
      title: "Tab 101 Sprint",
      target_projects: ["chatx"],
      batches: [{ id: "B1", expected_files: ["gemx/a.js"], prompt: "A" }],
    },
    lastOutbound: { gear: "HIGH", prompt: "[HIGH]\nTurn 1 B1", fileSpecs: [] },
  };

  const saved = await SprintHandoffRecoveryHelper.savePrePromotionTabState(tab101State, {
    tabId: 101,
    scopePath: "/u/1/app",
    sessionArea,
  });
  assert.equal(saved.saved, true);
  assert.equal(saved.key, "wmcGemxPrePromoSprint_v1::tab:101");

  // Sibling Tab #202 on same /u/1/app root sees zero cross-tab pollution
  assert.equal(
    await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
      tabId: 202,
      scopePath: "/u/1/app",
      sessionArea,
    }),
    null
  );

  // Different account slot /u/2/app on Tab #101 is rejected
  assert.equal(
    await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
      tabId: 101,
      scopePath: "/u/2/app",
      sessionArea,
    }),
    null
  );

  // Cmd+R reload on wedged Turn-1 Tab #101 restores PAUSED state with pendingOutbound
  const restoredOnRoot = await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
    tabId: 101,
    scopePath: "/u/1/app",
    sessionArea,
  });
  assert.equal(restoredOnRoot?.plan?.sprint_id, "SP-TAB-101");
  assert.equal(restoredOnRoot.status, "PAUSED");
  assert.equal(restoredOnRoot.pendingOutbound?.prompt, "[HIGH]\nTurn 1 B1");

  // Promoting Tab #101 to /u/1/app/chat_promoted consumes and deletes the root session entry
  const promoted = await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
    tabId: 101,
    scopePath: "/u/1/app/chat_promoted",
    sessionArea,
  });
  assert.equal(promoted?.plan?.sprint_id, "SP-TAB-101");
  assert.equal(sessionArea.map.size, 0);
});

test("test_prePromotionSession_restrictedFallback", async () => {
  const prevSess = globalThis.sessionStorage;
  const sessStore = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => (sessStore.has(k) ? sessStore.get(k) : null),
    setItem: (k, v) => sessStore.set(k, String(v)),
    removeItem: (k) => sessStore.delete(k),
  };
  try {
    const sampleState = {
      ...SprintController.createDefaultState(),
      status: "DISCOVERING",
      seedManifest: { sprint_id: "SP-RESTRICTED", title: "Restricted Seed", target_projects: ["chatx"] },
      lastOutbound: { gear: "HIGH", prompt: "[HIGH]\nRecon seed", fileSpecs: [] },
    };

    // 1. Undefined chrome.storage.session and throwing getter fall back to sessionStorage + Map
    const throwingChrome = {
      storage: Object.defineProperty({}, "session", {
        get() {
          throw new Error("Access to storage.session is disallowed in content script");
        },
      }),
    };
    const saved = await SprintHandoffRecoveryHelper.savePrePromotionTabState(sampleState, {
      tabId: 303,
      scopePath: "/u/1/app",
      chromeApi: throwingChrome,
    });
    assert.equal(saved.saved, true);
    assert.equal(sessStore.has("wmcGemxPrePromoSprint_v1::tab:303"), true);

    const loaded = await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
      tabId: 303,
      scopePath: "/u/1/app",
      chromeApi: { storage: {} },
    });
    assert.equal(loaded?.seedManifest?.sprint_id, "SP-RESTRICTED");
    assert.equal(loaded?.status, "PAUSED");

    // 2. runtime.lastError on sessionArea marks area disallowed and preserves fallback round-trip
    const lastErrChrome = {
      runtime: { lastError: { message: "Access to storage is not allowed from this context." } },
    };
    const restrictedArea = {
      get(_keys, cb) { cb?.(undefined); },
      set(_obj, cb) { cb?.(); },
      remove(_keys, cb) { cb?.(); },
    };
    const savedLastErr = await SprintHandoffRecoveryHelper.savePrePromotionTabState(sampleState, {
      tabId: 404,
      scopePath: "/u/0/app",
      sessionArea: restrictedArea,
      chromeApi: lastErrChrome,
    });
    assert.equal(savedLastErr.saved, true);

    // Even if window.sessionStorage is absent, in-memory Map fallback still loads and clears cleanly
    globalThis.sessionStorage = null;
    const loadedMem = await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
      tabId: 404,
      scopePath: "/u/0/app/promoted_xyz",
      sessionArea: restrictedArea,
      chromeApi: lastErrChrome,
    });
    assert.equal(loadedMem?.seedManifest?.sprint_id, "SP-RESTRICTED");
    assert.equal(
      await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
        tabId: 404,
        scopePath: "/u/0/app",
        sessionArea: restrictedArea,
        chromeApi: lastErrChrome,
      }),
      null
    );
    assert.equal(
      await SprintHandoffRecoveryHelper.clearPrePromotionTabState({
        tabId: 303,
        chromeApi: throwingChrome,
      }),
      true
    );
  } finally {
    globalThis.sessionStorage = prevSess;
  }
});

test("test_respawnAndReclaimParentHandoff", async () => {
  let spawnCalls = 0;
  let resumeCalls = 0;
  let reconcileCalls = 0;
  const ctrl = {
    constructor: SprintController,
    _handoffInFlight: true,
    state: {
      ...SprintController.createDefaultState(),
      status: SprintController.STATUS.HANDOFF_DONE,
      handoffTabId: 777,
      plan: {
        sprint_id: "SP-PARENT",
        title: "Parent Handoff",
        target_projects: ["chatx"],
        batches: [{ id: "B2", expected_files: ["gemx/b.js"], prompt: "B" }],
      },
    },
    hasPlan: () => true,
    hasPlanOrSeed: () => true,
    getTurns: () => [],
    getLedger: () => ({ turnCount: 25, effectiveContextTokens: 480000, compactedDetected: false }),
    _reconcileCurrentBatchWithDisk: async () => {
      reconcileCalls += 1;
    },
    spawnFreshChatAndContinue: async () => {
      assert.notEqual(ctrl.state.status, SprintController.STATUS.HANDOFF_DONE);
      spawnCalls += 1;
      ctrl.state.status = SprintController.STATUS.HANDOFF_DONE;
      ctrl.state.handoffTabId = 888;
      return { ok: true, tabId: 888 };
    },
    resumeSprint: async () => {
      resumeCalls += 1;
      ctrl.state.status = SprintController.STATUS.RUNNING;
      return true;
    },
    _setStatus(st, detail) {
      this.state.status = st;
      this.state.statusDetail = detail;
    },
    _persistState() {},
    onNotify() {},
  };

  assert.equal(SprintHandoffRecoveryHelper.isHandedOffParentState(ctrl), true);
  const respawnRes = await SprintHandoffRecoveryHelper.respawnContinuationChat(ctrl);
  assert.equal(respawnRes.ok, true);
  assert.equal(reconcileCalls, 1);
  assert.equal(spawnCalls, 1);
  assert.equal(ctrl.state.handoffTabId, 888);

  const reclaimRes = await SprintHandoffRecoveryHelper.reclaimAndResumeHere(ctrl);
  assert.equal(reclaimRes.ok, true);
  assert.equal(resumeCalls, 1);
  assert.equal(ctrl.state.handoffTabId, null);
  assert.equal(ctrl.state.singleTurnContextLease, true);
});

test("test_evaluateThinkingStall_and_recover", async () => {
  assert.equal(SprintHandoffRecoveryHelper.THINKING_STALL_TIMEOUT_MS, 600000);
  const tracker = {};
  // 1. Active thinking with zero visible output stays active at 181.5s and stalls after >= 600s
  const t0 = SprintHandoffRecoveryHelper.evaluateThinkingStall(
    { hasNewModelTurn: true, stopVisible: true, thinkingActive: true, visibleChars: 0, thoughtChars: 0 },
    tracker,
    { nowMs: 1000 }
  );
  assert.equal(t0.stalled, false);

  const t181 = SprintHandoffRecoveryHelper.evaluateThinkingStall(
    { hasNewModelTurn: true, stopVisible: true, thinkingActive: true, visibleChars: 0, thoughtChars: 0 },
    tracker,
    { nowMs: 181500 }
  );
  assert.equal(t181.stalled, false);

  const t601 = SprintHandoffRecoveryHelper.evaluateThinkingStall(
    { hasNewModelTurn: true, stopVisible: true, thinkingActive: true, visibleChars: 0, thoughtChars: 0 },
    tracker,
    { nowMs: 601500 }
  );
  assert.equal(t601.stalled, true);
  assert.equal(t601.stopVisible, true);

  // 2. Vanished Stop button with frozen thinking header label also stalls after >= 600s
  const vanishedTracker = {};
  SprintHandoffRecoveryHelper.evaluateThinkingStall(
    {
      hasNewModelTurn: true,
      stopVisible: false,
      thinkingActive: false,
      hasBottomActionBar: false,
      thoughtHeaderText: "Thinking...",
      visibleChars: 0,
      thoughtChars: 0,
    },
    vanishedTracker,
    { nowMs: 5000 }
  );
  const vanished606 = SprintHandoffRecoveryHelper.evaluateThinkingStall(
    {
      hasNewModelTurn: true,
      stopVisible: false,
      thinkingActive: false,
      hasBottomActionBar: false,
      thoughtHeaderText: "Thinking...",
      visibleChars: 0,
      thoughtChars: 0,
    },
    vanishedTracker,
    { nowMs: 606000 }
  );
  assert.equal(vanished606.stalled, true);
  assert.equal(vanished606.vanishedStopFrozenLabel, true);

  // 3. Visible output clears stall tracker immediately
  const cleared = SprintHandoffRecoveryHelper.evaluateThinkingStall(
    { hasNewModelTurn: true, stopVisible: false, thoughtHeaderText: "Thought for 14s", visibleChars: 42 },
    vanishedTracker,
    { nowMs: 607000 }
  );
  assert.equal(cleared.stalled, false);

  // 4. recoverThinkingStall clicks stop if visible and dispatches stream_retry auto-recovery
  let stopClicked = 0;
  const ctrl = {
    maxStreamRetries: 1,
    state: {
      ...SprintController.createDefaultState(),
      streamRetryCount: 0,
      lastOutbound: { gear: "HIGH", prompt: "[HIGH]\nExecute Batch B5", fileSpecs: [] },
    },
    hasPlanOrSeed: () => true,
    getTurns: () => [{ turnNumber: 3, isStreaming: false, captureBlocks: [] }],
    getCurrentBatch: () => ({ id: "B5" }),
    getLedger: () => ({ band: "GREEN" }),
    _resolveUncommittedRetrySpecs: () => [],
    _persistState() {},
    _setStatus(st, detail) {
      this.state.status = st;
      this.state.statusDetail = detail;
    },
    onNotify() {},
  };

  const rec1 = await SprintHandoffRecoveryHelper.recoverThinkingStall(ctrl, t601, null, {
    stopStreamFn: async () => {
      stopClicked += 1;
    },
  });
  assert.equal(rec1.recovered, true);
  assert.equal(rec1.autoRetrying, true);
  assert.equal(stopClicked, 1);
  assert.equal(rec1.nextStep?.type, "SEND_OUTBOUND");
  assert.equal(rec1.nextStep?.outboundKind, "stream_retry");

  const rec2 = await SprintHandoffRecoveryHelper.recoverThinkingStall(ctrl, vanished606);
  assert.equal(rec2.recovered, false);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_STREAM_ERROR);
});

test("test_formatPrePromotionSessionKey_jsdoc", () => {
  assert.equal(SprintHandoffRecoveryHelper.formatPrePromotionSessionKey(0), "");
  assert.equal(SprintHandoffRecoveryHelper.formatPrePromotionSessionKey(42), "wmcGemxPrePromoSprint_v1::tab:42");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintHandoffRecoveryHelper.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "SprintHandoffRecoveryHelper.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(
    ServiceWorkerImportVerifier.inspectSourceImports(srcText, "SprintHandoffRecoveryHelper.js")[violKey],
    []
  );
});

test("test_respawnContinuationChat_allDone", async () => {
  let spawned = 0;
  const ctrl = {
    state: {
      status: "HANDOFF_DONE",
      handoffTabId: 77,
      completedBatchIds: ["B6"],
      plan: {
        sprint_id: "PICKER-IPC-HUD",
        title: "Picker",
        target_projects: ["chatx"],
        currentBatchIndex: 0,
        batches: [
          { id: "B6", title: "Six", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" },
          { id: "B7", title: "Seven", gear: "MED", expected_files: ["chatx/lib/B.js"], prompt: "B" },
        ],
      },
    },
    bridge: {
      async sprintLedger() {
        return {
          ok: true,
          data: {
            ledger: {
              sprint_id: "PICKER-IPC-HUD",
              batches: [
                { id: "B6", status: "DONE", expected_files: ["chatx/lib/A.js"] },
                { id: "B7", status: "DONE", expected_files: ["chatx/lib/B.js"] },
              ],
            },
          },
        };
      },
    },
    hasPlan: () => true,
    _persistState() {},
    _emitStateChange() {},
    onNotify() {},
    async spawnFreshChatAndContinue() {
      spawned += 1;
      return { ok: true };
    },
  };
  const res = await SprintHandoffRecoveryHelper.respawnContinuationChat(ctrl);
  assert.equal(res.ok, false);
  assert.equal(res.allBatchesDone, true);
  assert.equal(res.blocked, true);
  assert.equal(spawned, 0);
});

test("test_recoverThinkingStall_passive", async () => {
  let stopClicked = 0, reloaded = 0;
  const ctrl = { state: { lastOutbound: { gear: "HIGH", prompt: "Emit" } }, onNotify() {} };
  const completeRes = await SprintHandoffRecoveryHelper.recoverThinkingStall(
    ctrl,
    { stopVisible: true, visibleChars: 350, stuckStopPassiveDetected: true, stuckStopRecoveryAction: "passive_complete", poll: { visibleChars: 350, stuckStopPassiveDetected: true } },
    null,
    { stopStreamFn: async () => { stopClicked += 1; } }
  );
  assert.equal(completeRes.recovered, true);
  assert.equal(completeRes.passiveRecovery, true);
  assert.equal(completeRes.stopClicked, false);
  assert.equal(completeRes.nextStep?.type, "EVAL_TURN");
  assert.equal(stopClicked, 0);

  const reloadRes = await SprintHandoffRecoveryHelper.recoverThinkingStall(
    ctrl,
    { stopVisible: true, visibleChars: 420, stuckStopPassiveDetected: true, stuckStopRecoveryAction: "passive_reload_suggested" },
    null,
    { stopStreamFn: async () => { stopClicked += 1; }, allowReload: true, reloadFn: async () => { reloaded += 1; } }
  );
  assert.equal(reloadRes.recovered, true);
  assert.equal(reloadRes.passiveRecovery, true);
  assert.equal(reloadRes.stopClicked, false);
  assert.equal(reloadRes.reloaded, true);
  assert.equal(reloaded, 1);
  assert.equal(stopClicked, 0);
});
