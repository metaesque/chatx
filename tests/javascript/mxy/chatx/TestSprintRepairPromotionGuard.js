import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintBatchHydrator } from "../../../../lib/javascript/mxy/chatx/SprintBatchHydrator.js";
import { SprintRepairPromotionGuard } from "../../../../lib/javascript/mxy/chatx/SprintRepairPromotionGuard.js";
import { SprintTurnWatermarkGuard } from "../../../../lib/javascript/mxy/chatx/SprintTurnWatermarkGuard.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_verifyRepairPromotion_zeroWritesFailsClosed", () => {
  const ctrl = { state: { inTestRepair: true } };
  const failRes = SprintRepairPromotionGuard.verifyRepairPromotion(
    ctrl,
    { counts: { FILE: 0, PATCH: 0 }, written_files: [] },
    [{ blockId: "blk-noop", patchPaths: ["chatx/lib/javascript/mxy/chatx/Widget.js"] }]
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.promotedCount, 0);
  assert.match(failRes.diagnostic, /promoted 0 writes/);
  assert.match(failRes.diagnostic, /without re-running tests/);

  const okRes = SprintRepairPromotionGuard.verifyRepairPromotion(
    ctrl,
    { counts: { PATCH: 1 }, written_files: ["chatx/lib/javascript/mxy/chatx/Widget.js"] },
    [{ blockId: "blk-ok", patchPaths: ["chatx/lib/javascript/mxy/chatx/Widget.js"] }]
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.promotedCount, 1);
});

test("test_validateRepairWriteTargets_callerTestPatch", () => {
  const ctrl = {
    state: {
      inTestRepair: true,
      plan: {
        sprint_id: "SP-AUTH",
        target_projects: ["tasks", "chatx"],
        currentBatchIndex: 0,
        batches: [
          {
            id: "b6",
            expected_files: ["chatx/lib/javascript/mxy/chatx/SprintExecutionGatekeeper.js"],
          },
        ],
      },
      failingCallerTestFiles: [],
    },
    hasPlan: () => true,
    getCurrentBatch: () => ctrl.state.plan.batches[0],
  };

  const recorded = SprintRepairPromotionGuard.recordFailingCallerTests(
    ctrl,
    null,
    "FAIL: chatx/tests/javascript/mxy/chatx/TestAttachCardController.js\nFAIL: mail/tests/python/mxy/mail/TestOutOfScope.py"
  );
  assert.deepEqual(recorded, ["chatx/tests/javascript/mxy/chatx/TestAttachCardController.js"]);

  const okCaller = SprintRepairPromotionGuard.validateRepairWriteTargets(ctrl, [
    {
      patchPaths: [
        "chatx/lib/javascript/mxy/chatx/SprintExecutionGatekeeper.js",
        "chatx/tests/javascript/mxy/chatx/TestAttachCardController.js",
      ],
    },
  ]);
  assert.equal(okCaller.ok, true);
  assert.deepEqual(okCaller.authorizedCallerTests, [
    "chatx/tests/javascript/mxy/chatx/TestAttachCardController.js",
  ]);

  const badForeign = SprintRepairPromotionGuard.validateRepairWriteTargets(ctrl, [
    { patchPaths: ["mail/tests/python/mxy/mail/TestOutOfScope.py"] },
  ]);
  assert.equal(badForeign.ok, false);
  assert.match(badForeign.error, /outside target_projects/);
});

test("test_deduplicatePromptBeforeStage_headerHash", () => {
  const turns = [{ turnNumber: 2 }];
  const ctrl = { _loopRunId: 1, state: {}, getTurns: () => turns };
  const promptA =
    "[MED]\n### AUTO-SPRINT BATCH b6: Repair Integrity\nImplement zero-write guard.\n\n### PRE-BATCH MECHANICAL CONTRACT:\n- a: 10L";
  const rec = { prompt: promptA, outboundKind: "batch_step", shouldSend: true };

  assert.equal(SprintRepairPromotionGuard.deduplicatePromptBeforeStage(ctrl, rec).duplicate, false);
  SprintRepairPromotionGuard.recordPromptHeaderStage(ctrl, rec);
  assert.equal(SprintRepairPromotionGuard.deduplicatePromptBeforeStage(ctrl, rec).duplicate, true);

  ctrl._loopRunId = 2;
  assert.equal(SprintRepairPromotionGuard.deduplicatePromptBeforeStage(ctrl, rec).duplicate, false);
  SprintRepairPromotionGuard.recordPromptHeaderStage(ctrl, rec);
  turns.push({ turnNumber: 3 });
  assert.equal(SprintRepairPromotionGuard.deduplicatePromptBeforeStage(ctrl, rec).duplicate, false);
});

test("test_isLatestSettledTurn_virtualScroll", () => {
  const preSprintBaseline = [
    {
      turnNumber: 1,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "b1-baseline",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["FILE"],
          filePaths: ["tasks/data/ok.txt"],
        },
      ],
    },
  ];
  const baseSig = SprintTurnWatermarkGuard.computeTurnSignature(preSprintBaseline[0]);
  for (const opts of [
    { minTurn: 1, lastProcessedTurnNumber: 0 },
    { minTurn: 2, lastProcessedTurnNumber: 1, lastProcessedTurnSig: baseSig },
    { minTurn: 2, lastProcessedTurnNumber: 5, awaitingInitialStageCommit: true },
  ]) {
    const basePart = SprintBatchHydrator.partitionUnappliedBlocks(preSprintBaseline, opts);
    assert.equal(basePart.fresh.length, 0);
    assert.equal(basePart.stale.length, 0);
  }

  // Sliding-window virtual scroll where tNum === rawWm && tNum <= minTurn on a new turn
  const eqWmPart = SprintBatchHydrator.partitionUnappliedBlocks(
    [
      {
        turnNumber: 5,
        isStreaming: false,
        captureBlocks: [
          {
            blockId: "blk-eq-wm-fresh",
            isCaptureBlock: true,
            allTagsClosed: true,
            channels: ["PATCH"],
            patchPaths: ["chatx/lib/Alpha.js"],
          },
        ],
      },
    ],
    { minTurn: 8, lastProcessedTurnNumber: 5, lastProcessedTurnSig: baseSig }
  );
  assert.deepEqual(eqWmPart.fresh.map((i) => i.block.blockId), ["blk-eq-wm-fresh"]);
  assert.equal(eqWmPart.stale.length, 0);

  const turns = [
    {
      turnNumber: 14,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "blk-old-applied",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["PATCH"],
          patchPaths: ["chatx/lib/Alpha.js"],
        },
      ],
    },
    {
      turnNumber: 4,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "blk-reindexed-latest",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["PATCH"],
          patchPaths: ["chatx/lib/Alpha.js"],
        },
      ],
    },
  ];
  assert.equal(SprintRepairPromotionGuard.isLatestSettledTurn(turns, 0), false);
  assert.equal(SprintRepairPromotionGuard.isLatestSettledTurn(turns, 1), true);
  assert.equal(
    SprintRepairPromotionGuard.isLatestSettledTurn(turns, 1, { inFinalAllGate: true }),
    false
  );
  assert.equal(
    SprintRepairPromotionGuard.isLatestSettledTurn(
      [turns[0], { ...turns[1], isStreaming: true }],
      1
    ),
    false
  );

  const part = SprintBatchHydrator.partitionUnappliedBlocks(turns, {
    minTurn: 12,
    lastProcessedTurnNumber: 18,
    verifiedRels: ["chatx/lib/Alpha.js"],
    hasAppliedFn: (id) => id === "blk-old-applied",
  });
  assert.deepEqual(part.fresh.map((i) => i.block.blockId), ["blk-reindexed-latest"]);
  assert.equal(part.stale.length, 0);
});

test("test_shouldBypassVerifiedSkip_latestRepair", () => {
  const olderBlk = {
    blockId: "blk-t10-verified",
    isCaptureBlock: true,
    allTagsClosed: true,
    channels: ["PATCH"],
    patchPaths: ["chatx/lib/Widget.js"],
  };
  const latestBlk = {
    blockId: "blk-t11-samefile-repair",
    isCaptureBlock: true,
    allTagsClosed: true,
    channels: ["PATCH"],
    patchPaths: ["chatx/lib/Widget.js"],
  };
  const turns = [
    { turnNumber: 10, isStreaming: false, captureBlocks: [olderBlk] },
    { turnNumber: 11, isStreaming: false, captureBlocks: [latestBlk] },
  ];
  assert.equal(
    SprintRepairPromotionGuard.shouldBypassVerifiedSkip({ block: olderBlk }, turns),
    false
  );
  assert.equal(
    SprintRepairPromotionGuard.shouldBypassVerifiedSkip({ block: latestBlk }, turns),
    true
  );
  assert.equal(
    SprintRepairPromotionGuard.shouldBypassVerifiedSkip({ block: latestBlk }, turns, {
      inFinalAllGate: true,
    }),
    false
  );

  const part = SprintBatchHydrator.partitionUnappliedBlocks(turns, {
    minTurn: 2,
    lastProcessedTurnNumber: 10,
    verifiedRels: ["chatx/lib/Widget.js"],
    hasAppliedFn: () => false,
  });
  assert.deepEqual(part.stale.map((i) => i.block.blockId), ["blk-t10-verified"]);
  assert.deepEqual(part.fresh.map((i) => i.block.blockId), ["blk-t11-samefile-repair"]);
});

test("test_clearSubturnFailureSpecs_readAndProbe", async () => {
  let persisted = 0;
  let midEvaluated = 0;
  const keepPack = { name: "sp_PATH_B1.txt", packed: true, sha256_12: "112233445566" };
  const failSpecA = { name: "last_test_output_b1_try1.txt", logSha12: "deadbeef1234" };
  const failSpecB = { upload_name: "sprint_fail_gemx.txt", isFailureLog: true };
  assert.equal(SprintRepairPromotionGuard.isTestFailureFileSpec(keepPack), false);
  assert.equal(SprintRepairPromotionGuard.isTestFailureFileSpec(failSpecA), true);
  assert.equal(SprintRepairPromotionGuard.isTestFailureFileSpec(failSpecB), true);

  // Virtual-scroll re-indexed turn (turnNumber: 4 <= minTurn: 8 and <= lastProcessedTurnNumber: 12)
  const readTurn = {
    turnNumber: 4,
    isStreaming: false,
    responseText: "Mid-batch virtual-scroll read request",
    captureBlocks: [
      {
        blockId: "blk-t4-vscroll-read",
        isCaptureBlock: true,
        allTagsClosed: true,
        hasReadBlock: true,
        channels: ["READ"],
        readPaths: ["AGENTS.md"],
      },
    ],
  };
  const ctrl = {
    state: {
      inFinalAllGate: false,
      manifestTurnNumber: 2,
      batchStartTurnNumber: 8,
      lastProcessedTurnNumber: 12,
      lastProcessedTurnSig: "prior_turn_digest",
      lastOutbound: {
        gear: "HIGH",
        prompt: "[HIGH]\nRepair test failure",
        outboundKind: "repair_tests",
        fileSpecs: [keepPack, failSpecA, failSpecB],
      },
    },
    hasPlan: () => true,
    _hasBlockApplied: () => false,
    getTurns: () => [readTurn],
    _persistState: () => {
      persisted += 1;
    },
    _evaluateMidBatchReadOrProbe: async () => {
      midEvaluated += 1;
      return { matched: true, nextStep: { type: "SEND_OUTBOUND" } };
    },
  };

  const res = await SprintRepairPromotionGuard.interceptPendingMidBatchDiscovery(ctrl);
  assert.equal(res?.matched, true);
  assert.equal(midEvaluated, 1);
  assert.equal(persisted, 1);
  assert.deepEqual(ctrl.state.lastOutbound.fileSpecs, [keepPack]);

  // Same processed turn signature is deduplicated on repeat checks
  SprintTurnWatermarkGuard.recordProcessedTurn(ctrl.state, readTurn);
  assert.equal(await SprintRepairPromotionGuard.interceptPendingMidBatchDiscovery(ctrl), null);
  assert.equal(midEvaluated, 1);
  assert.equal(SprintRepairPromotionGuard.clearSubturnFailureSpecs(ctrl), false);
});

test("test_computePromptHeaderHashes_jsdoc", () => {
  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintRepairPromotionGuard.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(
      fs.readFileSync(srcPath, "utf8"),
      "SprintRepairPromotionGuard.js"
    ),
    []
  );
});
