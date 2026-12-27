import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintRepairDiskGuard } from "../../../../lib/javascript/mxy/chatx/SprintRepairDiskGuard.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_hasNewDiskWritesSinceLastTest_digests", () => {
  const batch = { expected_files: ["chatx/lib/Alpha.js"] };
  const injector = new PromptAttachmentInjector({ sessionStore: null });
  injector.recordAppliedHashes({ "chatx/lib/Alpha.js": "111111111111" });
  const ctrl = {
    injector,
    state: {
      lastIngestSeq: 7,
      inTestRepair: true,
      verifiedBatchFiles: ["chatx/lib/Alpha.js"],
      appliedFileDigests: { "chatx/lib/alpha.js": "111111111111" },
    },
    getCurrentBatch: () => batch,
  };

  SprintRepairDiskGuard.snapshotPreTestDiskState(ctrl, batch);
  assert.equal(SprintRepairDiskGuard.hasNewDiskWritesSinceLastTest(ctrl, batch), false);

  // Real PromptAttachmentInjector stores hashes under uploadedRegistry.appliedShaByRel
  injector.recordAppliedHashes({ "chatx/lib/Alpha.js": "222222222222" });
  assert.equal(SprintRepairDiskGuard.hasNewDiskWritesSinceLastTest(ctrl, batch), true);

  SprintRepairDiskGuard.snapshotPreTestDiskState(ctrl, batch);
  assert.equal(SprintRepairDiskGuard.hasNewDiskWritesSinceLastTest(ctrl, batch), false);
  SprintRepairDiskGuard.recordDiskWriteDigestUpdates(ctrl, { counts: { PATCH: 1 } });
  assert.equal(SprintRepairDiskGuard.hasNewDiskWritesSinceLastTest(ctrl, batch), true);
});

test("test_hasUnprocessedSettledTurn_virtualScroll", () => {
  const turn = {
    turnNumber: 4,
    isStreaming: false,
    responseText: "Re-indexed turn",
    captureBlocks: [
      {
        blockId: "blk-vs-4",
        isCaptureBlock: true,
        allTagsClosed: true,
        channels: ["PATCH"],
      },
    ],
  };
  const ctrl = {
    state: {
      manifestTurnNumber: 2,
      batchStartTurnNumber: 10,
      lastProcessedTurnNumber: 14,
      lastProcessedTurnSig: "older_sig",
    },
    getTurns: () => [turn],
    _hasBlockApplied: () => false,
  };

  assert.equal(SprintRepairDiskGuard.hasUnprocessedSettledTurn(ctrl, [turn], turn, false), true);
  SprintRepairDiskGuard.recordProcessedTurnWatermark(ctrl, 4, turn.captureBlocks);
  assert.equal(SprintRepairDiskGuard.hasUnprocessedSettledTurn(ctrl, [turn], turn, false), false);
});

test("test_abortStreamRetryIfClosedFence_aborts", () => {
  const applied = new Set();
  const closedTurn = {
    turnNumber: 3,
    isStreaming: false,
    captureBlocks: [
      {
        blockId: "blk-closed",
        isCaptureBlock: true,
        allTagsClosed: true,
        channels: ["FILE"],
        rawText: "[FILE:chatx/lib/Ok.js]\nexport const ok = 1;\n[/FILE:chatx/lib/Ok.js]",
      },
    ],
  };
  const drops = new Map([["/app/chat1", 2]]);
  const ctrl = {
    _consecutiveDropsByScope: drops,
    pathScopeGetter: () => "/app/chat1",
    _hasBlockApplied: (id) => applied.has(id),
    state: {
      consecutiveStreamDrops: 2,
      streamRetryCount: 1,
      pendingOutbound: { outboundKind: "stream_retry", prompt: "retry" },
      lastOutbound: { gear: "MED", prompt: "batch" },
    },
    getTurns: () => [closedTurn],
  };

  const step = SprintRepairDiskGuard.abortStreamRetryIfClosedFence(
    ctrl,
    { streamErrorDetected: true },
    closedTurn
  );
  assert.equal(step?.type, "EVALUATE_LAST_TURN");
  assert.equal(ctrl.state.consecutiveStreamDrops, 0);
  assert.equal(ctrl.state.streamRetryCount, 0);
  assert.equal(ctrl.state.pendingOutbound, null);
  assert.equal(drops.has("/app/chat1"), false);

  applied.add("blk-closed");
  assert.equal(
    SprintRepairDiskGuard.abortStreamRetryIfClosedFence(
      ctrl,
      { hasNewModelTurn: false, streamErrorDetected: true },
      closedTurn
    ),
    null
  );
});

test("test_collectCurrentFileDigests_jsdocCheck", () => {
  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintRepairDiskGuard.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(
      fs.readFileSync(srcPath, "utf8"),
      "SprintRepairDiskGuard.js"
    ),
    []
  );
});
