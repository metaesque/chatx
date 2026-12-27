import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { SprintPlanLedgerSync } from "../../../../lib/javascript/mxy/chatx/SprintPlanLedgerSync.js";

test("test_dedupeManualActions_mergesCommands", () => {
  const merged = SprintPlanLedgerSync.dedupeManualActions(
    ["Reload GemX in Chrome", { title: "Verify lockstep", command: "", note: "" }],
    [
      {
        title: "Reload GemX in Chrome",
        command: "python3 tasks/bin/chatx_sprint.py actions",
        note: "Inspect runbook.",
      },
      {
        title: "Duplicate command row",
        command: "python3  tasks/bin/chatx_sprint.py  actions",
        note: "Ignored duplicate.",
      },
    ]
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].command, "python3 tasks/bin/chatx_sprint.py actions");
  assert.equal(merged[0].note, "Inspect runbook.");
});

test("test_collectCreditedBatchFiles_filters", () => {
  const batch = {
    id: "b7",
    external_writes: [{ rel_path: "chatx/lib/A.js", sha256: "123" }],
  };
  const ctrl = {
    state: {
      verifiedBatchFiles: ["./chatx/lib/B.js"],
      plan: { sprint_id: "SP-SYNC" },
      assembledPartReceipts: [
        { rel_path: "chatx/tests/TestA.js", total_parts: 2, sprint_id: "SP-SYNC", batch_id: "b7" },
        { rel_path: "chatx/tests/TestOld.js", total_parts: 2, sprint_id: "SP-SYNC", batch_id: "b1" },
      ],
    },
  };
  const files = SprintPlanLedgerSync.collectCreditedBatchFiles(ctrl, batch);
  assert.deepEqual(files, ["chatx/lib/B.js", "chatx/lib/A.js", "chatx/tests/TestA.js"]);
});

test("test_ensureUpdateBlockSets_and_idempotent", () => {
  const ctrl = { state: { manualActions: [] } };
  const sets = SprintPlanLedgerSync.ensureUpdateBlockSets(ctrl);
  sets.appliedSet.add("upd-1");
  sets.rejectedMap.set("upd-bad", "schema error");
  SprintPlanLedgerSync.persistUpdateBlockSets(ctrl);
  assert.deepEqual(ctrl.state.appliedSprintUpdateBlockIds, ["upd-1"]);
  assert.deepEqual(ctrl.state.rejectedSprintUpdateBlocks, { "upd-bad": "schema error" });

  const plan = {
    sprint_id: "SP-IDEMP",
    currentBatchIndex: 0,
    batches: [{ id: "B1", title: "One", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" }],
  };
  const applied = SprintPlanLedgerSync.applySingleUpdateIdempotent(
    plan,
    {
      op: "append",
      batches: [{ id: "B2", title: "Two", gear: "HIGH", expected_files: ["chatx/lib/B.js"], prompt: "B" }],
    },
    ctrl.state
  );
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, true);
  assert.deepEqual(
    applied.plan.batches.map((b) => b.id),
    ["B1", "B2"]
  );
});

test("test_syncPlanWithServerUpdates_applies", () => {
  let bound = 0;
  const ctrl = {
    state: {
      manualActions: [],
      plan: {
        sprint_id: "SP-UPD",
        currentBatchIndex: 0,
        batches: [{ id: "B1", title: "One", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" }],
      },
    },
    hasPlan: () => true,
    getCurrentBatch: () => ctrl.state.plan.batches[ctrl.state.plan.currentBatchIndex],
    _persistState() {},
    _emitStateChange() {},
  };
  const ledgerSnap = {
    sprint_id: "SP-UPD",
    current_batch_index: 1,
    batches: [
      { id: "B1", title: "One", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" },
      { id: "B2", title: "Two", gear: "HIGH", expected_files: ["chatx/lib/B.js"], prompt: "B" },
    ],
  };
  const changed = SprintPlanLedgerSync.syncPlanWithServerUpdates(
    ctrl,
    [
      {
        op: "append",
        batches: [{ id: "B2", title: "Two", gear: "HIGH", expected_files: ["chatx/lib/B.js"], prompt: "B" }],
      },
    ],
    ledgerSnap,
    "blk-1",
    () => {
      bound += 1;
    }
  );
  assert.equal(changed, true);
  assert.equal(bound, 1);
  assert.equal(ctrl.state.plan.currentBatchIndex, 1);
  assert.equal(SprintPlanLedgerSync.syncPlanWithServerUpdates(ctrl, [], ledgerSnap), false);
  assert.equal(SprintPlanLedgerSync.areAllPlanBatchesDone(ctrl), false);
  ctrl.state.completedBatchIds = ["B1", "B2"];
  assert.equal(SprintPlanLedgerSync.areAllPlanBatchesDone(ctrl), true);
});

test("test_resolveNullBatchFallback_routes", async () => {
  const idle = { state: {}, hasPlan: () => false, hasSeed: () => false };
  assert.throws(() => SprintPlanLedgerSync.resolveNullBatchFallback(idle, { mode: "spec" }), /No active sprint batch/);

  let stage4Runs = 0;
  const doneCtrl = {
    postSettleRecheckMs: 0,
    state: {
      completedBatchIds: ["B1"],
      plan: {
        sprint_id: "SP-DONE",
        title: "Done",
        batches: [{ id: "B1", status: "DONE", expected_files: ["chatx/lib/A.js"], prompt: "A" }],
      },
    },
    hasPlan: () => true,
    hasSeed: () => false,
    getTurns: () => [],
    _persistState() {},
  };
  const out = await SprintPlanLedgerSync.resolveNullBatchFallback(doneCtrl, {}, {
    resolveProvenance: () => ({ sprintId: "SP-DONE" }),
    runStage4: async () => {
      stage4Runs += 1;
      return null;
    },
  });
  assert.equal(out.action, "stage4");
  assert.equal(stage4Runs, 1);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintPlanLedgerSync.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintPlanLedgerSync.js"),
    []
  );
});

test("test_verifyAllBatchesDoneForStage4_blocks", () => {
  const notices = [];
  const ctrl = {
    state: {
      inFinalAllGate: true,
      completedBatchIds: ["b1", "b2", "b3", "b4"],
      plan: {
        sprint_id: "PICKER-SCOPE-41",
        currentBatchIndex: 5,
        batches: [
          { id: "b1", status: "DONE", expected_files: ["a.js"] },
          { id: "b2", status: "DONE", expected_files: ["b.js"] },
          { id: "b3", status: "DONE", expected_files: ["c.js"] },
          { id: "b4", status: "DONE", expected_files: ["d.js"] },
          { id: "b5", status: "PENDING", expected_files: ["e.js"] },
        ],
      },
    },
    _persistState() {},
    _emitStateChange() {},
    onNotify: (m, err) => notices.push({ m, err }),
  };
  assert.equal(SprintPlanLedgerSync.areAllPlanBatchesDone(ctrl), false);
  const res = SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(ctrl);
  assert.equal(res.ok, false);
  assert.equal(res.incomplete.batch.id, "b5");
  assert.deepEqual(res.nextStep, { type: "SEND_BATCH_STEP" });
  assert.equal(ctrl.state.inFinalAllGate, false);
  assert.equal(ctrl.state.plan.currentBatchIndex, 4);
  assert.equal(notices.length, 1);

  ctrl.state.plan.batches[4].status = "DONE";
  assert.equal(SprintPlanLedgerSync.areAllPlanBatchesDone(ctrl), true);
  assert.equal(SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(ctrl).ok, true);
});

test("test_prepareNativeSubmitPromotion_corpus", () => {
  const statuses = [];
  const batch2 = { id: "part02", gear: "MED", input_files: ["audio/data/part02.m4a"], expected_files: ["audio/data/part02.md"] };
  const ctrl = {
    constructor: { STATUS: { STREAMING: "STREAMING", DISCOVERING: "DISCOVERING", PAUSED: "PAUSED" }, isHaltedStatus: () => false },
    _pauseRequested: true,
    _pauseReason: "held unsent",
    _awaitingInitialStageCommit: true,
    state: {
      status: "PAUSED",
      stageError: "picker unverified (4 Neon)",
      lastError: "picker unverified (4 Neon)",
      plan: { sprint_id: "CORP-1", kind: "corpus", currentBatchIndex: 0, batches: [batch2] },
      pendingOutbound: {
        gear: "MED",
        model: "4 Neon",
        prompt: "[MED]\nTranscribe part02",
        fileSpecs: [{ name: "part02.m4a", is_binary: true }],
        outboundKind: "batch_step",
        baseline: { userCount: 1, modelCount: 1 },
      },
    },
    hasPlanOrSeed: () => true,
    hasPlan: () => true,
    hasSeed: () => false,
    isRunning: () => false,
    isStagedSprintPrompt: () => true,
    getCurrentBatch: () => batch2,
    _snapshotSyncDomBaseline: () => ({ userCount: 2, modelCount: 2, lastTurnFp: { count: 2, tail: "" }, ts: 99 }),
    _parsePromptGear: () => "MED",
    _setStatus: (s, d) => { ctrl.state.status = s; statuses.push({ s, d }); },
  };
  const out = SprintPlanLedgerSync.prepareNativeSubmitPromotion(ctrl, "[MED]\nTranscribe part02");
  assert.equal(out.promoted, true);
  assert.equal(out.step.type, "WAIT_STREAM");
  assert.equal(out.step.baseline.modelCount, 2);
  assert.equal(out.step.outboundCtx.fileSpecs.length, 1);
  assert.equal(ctrl._pauseRequested, false);
  assert.equal(ctrl.state.pendingOutbound, null);
  assert.equal(ctrl.state.status, "STREAMING");
  assert.equal(SprintPlanLedgerSync.needsBatchHydration(ctrl.state.plan, batch2, true), true);
  assert.equal(SprintPlanLedgerSync.needsBatchHydration(ctrl.state.plan, { id: "plain", expected_files: ["a.md"] }, true), false);
});

test("test_syncBatchesFromServerLedger_status", () => {
  const ctrl = {
    state: {
      completedBatchIds: [],
      manualActions: [],
      plan: {
        sprint_id: "SP-ST",
        currentBatchIndex: 0,
        batches: [
          { id: "b1", title: "One", gear: "MED", expected_files: ["a.md"], prompt: "A" },
          { id: "b2", title: "Two", gear: "MED", expected_files: ["b.md"], prompt: "B" },
        ],
      },
    },
    getCurrentBatch: () => ctrl.state.plan.batches[ctrl.state.plan.currentBatchIndex],
  };
  const changed = SprintPlanLedgerSync.syncBatchesFromServerLedger(ctrl, {
    current_batch_index: 1,
    batches: [
      { id: "b1", title: "One", gear: "MED", status: "DONE", expected_files: ["a.md"], input_files: ["a.m4a"], post_batch_hook: "transcribe_chunk", prompt: "A" },
      { id: "b2", title: "Two", gear: "MED", status: "PENDING", expected_files: ["b.md"], input_files: ["b.m4a"], prompt: "B" },
    ],
  });
  assert.equal(changed, true);
  assert.equal(ctrl.state.plan.batches[0].status, "DONE");
  assert.equal(ctrl.state.plan.batches[1].status, "PENDING");
  assert.deepEqual(ctrl.state.plan.batches[1].input_files, ["b.m4a"]);
  assert.equal(ctrl.state.plan.batches[0].post_batch_hook, "transcribe_chunk");
});

test("test_verifyAllBatchesDoneForStage4_skipped", () => {
  const notices = [];
  const ctrl = {
    constructor: { STATUS: { PAUSED: "PAUSED" } },
    state: {
      status: "RUNNING",
      completedBatchIds: ["b1"],
      skippedBatchIds: ["b2"],
      plan: {
        sprint_id: "SP-SKIP",
        currentBatchIndex: 2,
        batches: [
          { id: "b1", status: "PENDING", expected_files: ["a.js"] },
          { id: "b2", status: "PENDING", expected_files: ["b.js"] },
          { id: "b3", status: "PENDING", expected_files: ["c.js"] },
        ],
      },
    },
    _setStatus(st, detail) {
      this.state.status = st;
      this.state.statusDetail = detail;
    },
    _persistState() {},
    _emitStateChange() {},
    onNotify: (m, err) => notices.push({ m, err }),
  };

  const first = SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(ctrl);
  assert.equal(first.ok, false);
  assert.equal(first.incomplete.batch.id, "b3");
  assert.deepEqual(first.nextStep, { type: "SEND_BATCH_STEP" });
  assert.equal(ctrl.state.plan.batches[0].status, "DONE");
  assert.equal(ctrl.state.plan.batches[1].status, "SKIPPED");
  assert.equal(ctrl.state.plan.currentBatchIndex, 2);

  const repeat = SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(ctrl);
  assert.equal(repeat.ok, false);
  assert.equal(repeat.nextStep, null);
  assert.equal(ctrl.state.status, "PAUSED");

  ctrl.state.plan.batches[2].status = "DONE";
  const ok = SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(ctrl);
  assert.equal(ok.ok, true);
  assert.equal(notices.length, 2);
});

test("test_verifyAllBatchesDoneForStage4_reconcile", () => {
  const testedCtrl = {
    state: {
      inFinalAllGate: false,
      completedBatchIds: [],
      verifiedBatchFiles: ["tasks/lib/A.py"],
      plan: {
        sprint_id: "SP-TESTED",
        currentBatchIndex: 0,
        batches: [{ id: "B1", tests_passed: true, expected_files: ["tasks/lib/A.py"] }],
      },
    },
  };
  assert.equal(SprintPlanLedgerSync.areAllPlanBatchesDone(testedCtrl), false);
  assert.equal(testedCtrl.state.plan.batches[0].status, undefined);
  assert.equal(SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(testedCtrl).ok, true);
  assert.equal(testedCtrl.state.plan.batches[0].status, "DONE");

  const skipResetCtrl = {
    state: {
      completedBatchIds: ["B1"],
      skippedBatchIds: ["B2"],
      plan: {
        sprint_id: "SP-RESET",
        currentBatchIndex: 0,
        batches: [
          { id: "B1", expected_files: ["a.js"] },
          { id: "B2", expected_files: ["b.js"] },
        ],
      },
    },
  };
  assert.equal(SprintPlanLedgerSync.areAllPlanBatchesDone(skipResetCtrl), true);
  assert.equal(skipResetCtrl.state.plan.batches[0].status, undefined);
  assert.equal(skipResetCtrl.state.plan.batches[1].status, undefined);
  skipResetCtrl.state.skippedBatchIds = [];
  assert.equal(SprintPlanLedgerSync.areAllPlanBatchesDone(skipResetCtrl), false);

  const reconciledCtrl = {
    state: {
      inFinalAllGate: true,
      completedBatchIds: [],
      skippedBatchIds: [],
      plan: {
        sprint_id: "SP-REC",
        currentBatchIndex: 0,
        batches: [{ id: "B1", expected_files: ["chatx/lib/Demo.js"] }],
      },
    },
  };
  assert.equal(SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(reconciledCtrl).ok, true);
  assert.equal(reconciledCtrl.state.plan.batches[0].status, "DONE");

  const partialSkipCtrl = {
    state: {
      inFinalAllGate: true,
      completedBatchIds: ["B1"],
      skippedBatchIds: [],
      plan: {
        sprint_id: "SP-PARTIAL",
        currentBatchIndex: 2,
        batches: [
          { id: "B1", expected_files: ["chatx/lib/A.js"] },
          { id: "B2", expected_files: ["chatx/lib/B.js"] },
        ],
      },
    },
    _persistState() {},
    _emitStateChange() {},
  };
  const blocked = SprintPlanLedgerSync.verifyAllBatchesDoneForStage4(partialSkipCtrl);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.incomplete.batch.id, "B2");
});

test("test_reconcileMonotonicDoneBatches_union", () => {
  const plan = {
    sprint_id: "PICKER-IPC-HUD",
    currentBatchIndex: 1,
    batches: [
      { id: "B5", title: "Five", gear: "MED", expected_files: ["chatx/lib/A.js"], status: "DONE", prompt: "A" },
      { id: "B6", title: "Six", gear: "MED", expected_files: ["chatx/lib/B.js"], status: "PENDING", prompt: "B" },
      { id: "B7", title: "Seven", gear: "HIGH", expected_files: ["chatx/lib/C.js"], status: "PENDING", prompt: "C" },
    ],
  };
  const srv = {
    sprint_id: "PICKER-IPC-HUD",
    completed_batch_ids: ["B6"],
    batches: [
      { id: "B5", status: "PENDING", expected_files: ["chatx/lib/A.js"] },
      { id: "B6", status: "DONE", expected_files: ["chatx/lib/B.js"] },
      { id: "B7", status: "DONE", expected_files: ["chatx/lib/C.js"] },
    ],
  };
  const rec = SprintPlanLedgerSync.reconcileMonotonicDoneBatches(plan, ["B5"], srv);
  assert.equal(rec.allBatchesDone, true);
  assert.equal(rec.remainingBatches.length, 0);
  assert.deepEqual(rec.completedBatchIds, ["B5", "B6", "B7"]);
  assert.deepEqual(rec.plan.batches.map((b) => b.status), ["DONE", "DONE", "DONE"]);
});

test("test_prepareHandoffRemainingManifest_done", async () => {
  const ctrl = {
    state: {
      completedBatchIds: ["B5"],
      skippedBatchIds: [],
      plan: {
        sprint_id: "PICKER-IPC-HUD",
        title: "Picker IPC HUD",
        target_projects: ["chatx"],
        currentBatchIndex: 1,
        batches: [
          { id: "B5", title: "Five", gear: "MED", expected_files: ["chatx/lib/A.js"], status: "DONE", prompt: "A" },
          { id: "B6", title: "Six", gear: "MED", expected_files: ["chatx/lib/B.js"], status: "PENDING", prompt: "B" },
          { id: "B7", title: "Seven", gear: "HIGH", expected_files: ["chatx/lib/C.js"], status: "PENDING", prompt: "C" },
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
                { id: "B5", status: "DONE", expected_files: ["chatx/lib/A.js"] },
                { id: "B6", status: "DONE", expected_files: ["chatx/lib/B.js"] },
                { id: "B7", status: "PENDING", expected_files: ["chatx/lib/C.js"] },
              ],
            },
          },
        };
      },
    },
    _persistState() {},
    _emitStateChange() {},
  };
  const prep1 = await SprintPlanLedgerSync.prepareHandoffRemainingManifest(ctrl);
  assert.equal(prep1.ok, true);
  assert.deepEqual(prep1.remainingManifest.batches.map((b) => b.id), ["B7"]);
  ctrl.state.completedBatchIds.push("B7");
  const prep2 = await SprintPlanLedgerSync.prepareHandoffRemainingManifest(ctrl);
  assert.equal(prep2.ok, false);
  assert.equal(prep2.allBatchesDone, true);
  assert.equal(prep2.blocked, true);
});
