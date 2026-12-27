import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintBatchHydrator } from "../../../../lib/javascript/mxy/chatx/SprintBatchHydrator.js";
import { SprintTurnWatermarkGuard } from "../../../../lib/javascript/mxy/chatx/SprintTurnWatermarkGuard.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_isNewestSettledTurn_boundsAndGate", () => {
  const turns = [
    { turnNumber: 1, isStreaming: false },
    { turnNumber: 2, isStreaming: false },
  ];
  assert.equal(SprintTurnWatermarkGuard.isNewestSettledTurn(turns, 0), false);
  assert.equal(SprintTurnWatermarkGuard.isNewestSettledTurn(turns, 1), true);
  assert.equal(
    SprintTurnWatermarkGuard.isNewestSettledTurn(turns, 1, { inFinalAllGate: true }),
    false
  );
  assert.equal(
    SprintTurnWatermarkGuard.isNewestSettledTurn(
      [turns[0], { turnNumber: 2, isStreaming: true }],
      1
    ),
    false
  );
});

test("test_computeTurnSignature_reindexedDom", () => {
  const turnAt18 = {
    turnNumber: 18,
    isStreaming: false,
    responseText: "Applied surgical patch.",
    captureBlocks: [
      {
        blockId: "turn-18-block-0-abcd",
        channels: ["PATCH"],
        patchPaths: ["chatx/lib/Widget.js"],
        rawText: "[PATCH:chatx/lib/Widget.js]\n@@ replace Widget.run\nrun(){}\n[/PATCH:chatx/lib/Widget.js]",
      },
    ],
  };
  const sameTurnReindexedAt5 = {
    ...turnAt18,
    turnNumber: 5,
    captureBlocks: [{ ...turnAt18.captureBlocks[0], blockId: "turn-5-block-0-abcd" }],
  };
  const nextTurnAt5 = {
    ...sameTurnReindexedAt5,
    responseText: "Applied second follow-up fix.",
    captureBlocks: [
      {
        ...sameTurnReindexedAt5.captureBlocks[0],
        rawText: "[PATCH:chatx/lib/Widget.js]\n@@ replace Widget.run\nrun(){return 2;}\n[/PATCH:chatx/lib/Widget.js]",
      },
    ],
  };

  const sig18 = SprintTurnWatermarkGuard.computeTurnSignature(turnAt18);
  assert.equal(sig18.length, 16);
  assert.equal(SprintTurnWatermarkGuard.computeTurnSignature(sameTurnReindexedAt5), sig18);
  assert.notEqual(SprintTurnWatermarkGuard.computeTurnSignature(nextTurnAt5), sig18);
});

test("test_shouldBypassWatermark_equalWmAndMin", () => {
  const oldTurn = {
    turnNumber: 8,
    isStreaming: false,
    responseText: "Turn A output",
    captureBlocks: [{ blockId: "blk-a", channels: ["PATCH"], patchPaths: ["a.js"], rawText: "A" }],
  };
  const newTurnSameIdx = {
    turnNumber: 8,
    isStreaming: false,
    responseText: "Turn B output",
    captureBlocks: [{ blockId: "blk-b", channels: ["PATCH"], patchPaths: ["a.js"], rawText: "B" }],
  };
  const oldSig = SprintTurnWatermarkGuard.computeTurnSignature(oldTurn);

  assert.equal(
    SprintTurnWatermarkGuard.shouldBypassWatermark([oldTurn], 0, {
      minTurn: 10,
      lastProcessedTurnNumber: 8,
      lastProcessedTurnSig: oldSig,
    }),
    false
  );
  assert.equal(
    SprintTurnWatermarkGuard.shouldBypassWatermark([newTurnSameIdx], 0, {
      minTurn: 10,
      lastProcessedTurnNumber: 8,
      lastProcessedTurnSig: oldSig,
    }),
    true
  );
  assert.equal(
    SprintTurnWatermarkGuard.shouldBypassWatermark([newTurnSameIdx], 0, {
      minTurn: 10,
      lastProcessedTurnNumber: 8,
      lastProcessedTurnSig: oldSig,
      awaitingInitialStageCommit: true,
    }),
    false
  );
});

test("test_isTurnBlockedByWatermark_dedupSig", () => {
  const state = { lastProcessedTurnNumber: 0, lastProcessedTurnSig: "" };
  const turnA = {
    turnNumber: 6,
    isStreaming: false,
    responseText: "Read request A",
    captureBlocks: [{ blockId: "r-a", channels: ["READ"], readPaths: ["AGENTS.md"] }],
  };
  const turnB = {
    turnNumber: 6,
    isStreaming: false,
    responseText: "Read request B",
    captureBlocks: [{ blockId: "r-b", channels: ["READ"], readPaths: ["Makefile"] }],
  };

  SprintTurnWatermarkGuard.recordProcessedTurn(state, turnA);
  assert.equal(state.lastProcessedTurnNumber, 6);
  assert.equal(
    SprintTurnWatermarkGuard.isTurnBlockedByWatermark([turnA], 0, {
      minTurn: 4,
      lastProcessedTurnNumber: state.lastProcessedTurnNumber,
      lastProcessedTurnSig: state.lastProcessedTurnSig,
    }),
    true
  );
  assert.equal(
    SprintTurnWatermarkGuard.isTurnBlockedByWatermark([turnB], 0, {
      minTurn: 4,
      lastProcessedTurnNumber: state.lastProcessedTurnNumber,
      lastProcessedTurnSig: state.lastProcessedTurnSig,
    }),
    false
  );
});

test("test_classifyHistoricalCandidate_appliedOnly", () => {
  const item = {
    turnNumber: 12,
    turnIndex: 0,
    isLatestSettled: false,
    block: { blockId: "b12", channels: ["PATCH"] },
    normFiles: ["chatx/lib/Foo.js"],
    turnFailed: false,
  };
  const unappliedVerdict = SprintTurnWatermarkGuard.classifyHistoricalCandidate(item, {
    turnCount: 3,
    maxDomTurn: 16,
    newestAppliedIdxByRel: new Map([["chatx/lib/other.js", 1]]),
    verifiedLow: new Set(),
  });
  assert.equal(unappliedVerdict.isStale, false);

  const supersededVerdict = SprintTurnWatermarkGuard.classifyHistoricalCandidate(item, {
    turnCount: 3,
    maxDomTurn: 16,
    newestAppliedIdxByRel: new Map([["chatx/lib/foo.js", 1]]),
    verifiedLow: new Set(),
  });
  assert.equal(supersededVerdict.isStale, true);
  assert.equal(supersededVerdict.supersededByApplied, true);
  assert.match(
    SprintTurnWatermarkGuard.formatStaleBlockBadge(supersededVerdict),
    /Skipped stale historical block/
  );
  assert.equal(
    /Skipped stale historical block/.test(
      SprintTurnWatermarkGuard.formatStaleBlockBadge({ staleReason: "failed_turn" })
    ),
    false
  );
});

test("test_classifyHistoricalCandidate_fullOverwrite", () => {
  const applied = new Set();
  const badges = [];
  const turns = [
    {
      turnNumber: 2,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "b-t2-file",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["FILE"],
          filePaths: ["chatx/lib/TargetA.js"],
          patchPaths: [],
        },
      ],
    },
    {
      turnNumber: 3,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "b-t3-file-and-patch",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["FILE", "PATCH"],
          filePaths: ["chatx/lib/TargetA.js", "chatx/lib/TargetB.js"],
          patchPaths: ["chatx/lib/TargetB.js"],
        },
      ],
    },
  ];

  // Before Turn 3 applies: Turn 2 is deferred out of fresh without stamping Skipped stale badge
  const preApply = SprintBatchHydrator.partitionUnappliedBlocks(turns, {
    minTurn: 1,
    hasAppliedFn: (id) => applied.has(id),
  });
  assert.deepEqual(preApply.fresh.map((i) => i.block.blockId), ["b-t3-file-and-patch"]);
  assert.equal(preApply.stale[0].staleReason, "overwritten_by_newer_file");
  assert.equal(preApply.stale[0].supersededByApplied, false);

  const ctrl = {
    appliedBlockIds: applied,
    state: {},
    onBlockStateUpdate: (id, patch) => badges.push({ id, patch }),
    _persistState() {},
  };
  assert.equal(SprintBatchHydrator.resolveSupersededBlocks(ctrl, preApply.stale), 0);
  assert.equal(applied.has("b-t2-file"), false);
  assert.equal(badges.length, 0);

  // Once Turn 3 applies: Turn 2 becomes supersededByApplied and receives the Skipped stale badge
  applied.add("b-t3-file-and-patch");
  const postApply = SprintBatchHydrator.partitionUnappliedBlocks(turns, {
    minTurn: 1,
    hasAppliedFn: (id) => applied.has(id),
  });
  assert.equal(postApply.stale[0].supersededByApplied, true);
  assert.equal(SprintBatchHydrator.resolveSupersededBlocks(ctrl, postApply.stale), 1);
  assert.equal(applied.has("b-t2-file"), true);
  assert.match(badges[0].patch.badgeText, /Skipped stale historical block/);
});

test("test_formatStaleBlockBadge_jsdocCheck", () => {
  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintTurnWatermarkGuard.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(
      fs.readFileSync(srcPath, "utf8"),
      "SprintTurnWatermarkGuard.js"
    ),
    []
  );
});

test("test_applyStartHereTurnWatermark", () => {
  const badges = [];
  const turns = [
    {
      turnNumber: 3,
      isStreaming: false,
      responseText: "Turn 3 patch",
      captureBlocks: [
        { blockId: "blk-t3-unapplied", isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"], patchPaths: ["a.js"], rawText: "P3" },
      ],
    },
    {
      turnNumber: 4,
      isStreaming: false,
      responseText: "Turn 4 quarantined",
      captureBlocks: [
        { blockId: "blk-t4-quar", isCaptureBlock: true, allTagsClosed: true, quarantined: true, channels: ["PATCH"], patchPaths: ["b.js"], rawText: "P4" },
      ],
    },
  ];
  const ctrl = {
    state: {
      batchStartTurnNumber: 1,
      lastProcessedTurnNumber: 2,
      lastProcessedTurnSig: "",
      pendingBlockId: "blk-t4-quar",
      pendingQuarantineBlockId: "blk-t4-quar",
      inQuarantineRepair: true,
      skippedHistoricalBlockIds: [],
    },
    _quarantinedBlockIds: new Set(["blk-t4-quar"]),
    _hasBlockApplied: () => false,
    getTurns: () => turns,
    onBlockStateUpdate: (id, patch) => badges.push({ id, patch }),
  };

  const out = SprintTurnWatermarkGuard.applyStartHereTurnWatermark(ctrl, { id: "B3" });
  assert.equal(out.maxDomTurn, 4);
  assert.equal(ctrl.state.batchStartTurnNumber, 4);
  assert.equal(ctrl.state.lastProcessedTurnNumber, 4);
  assert.equal(ctrl.state.startHereWatermarkTurn, 4);
  assert.equal(ctrl.state.pendingBlockId, null);
  assert.equal(ctrl.state.pendingQuarantineBlockId, null);
  assert.equal(ctrl.state.inQuarantineRepair, false);
  assert.equal(ctrl._quarantinedBlockIds.size, 0);
  assert.deepEqual(ctrl.state.skippedHistoricalBlockIds, ["blk-t3-unapplied", "blk-t4-quar"]);
  assert.equal(badges.length, 2);
  assert.match(badges[0].patch.badgeText, /Start Here → B3/);
});

test("test_shouldBypassWatermark_startHere", () => {
  const staleTurn4 = {
    turnNumber: 4,
    isStreaming: false,
    responseText: "Stale Turn 4",
    captureBlocks: [{ blockId: "blk-t4-stale", channels: ["PATCH"], patchPaths: ["a.js"], rawText: "S4" }],
  };
  const freshVscrollTurn = {
    turnNumber: 4,
    isStreaming: false,
    responseText: "Fresh Turn 5 reindexed to 4",
    captureBlocks: [{ blockId: "blk-t5-fresh", channels: ["PATCH"], patchPaths: ["b.js"], rawText: "F5" }],
  };
  const sig4 = SprintTurnWatermarkGuard.computeTurnSignature(staleTurn4);

  assert.equal(
    SprintTurnWatermarkGuard.shouldBypassWatermark([staleTurn4], 0, {
      minTurn: 4,
      lastProcessedTurnNumber: 4,
      lastProcessedTurnSig: "",
      startHereWatermarkTurn: 4,
      skippedBlockIds: ["blk-t4-stale"],
    }),
    false
  );
  assert.equal(
    SprintTurnWatermarkGuard.shouldBypassWatermark([freshVscrollTurn], 0, {
      minTurn: 4,
      lastProcessedTurnNumber: 4,
      lastProcessedTurnSig: sig4,
      startHereWatermarkTurn: 4,
      skippedBlockIds: ["blk-t4-stale"],
    }),
    true
  );
});
