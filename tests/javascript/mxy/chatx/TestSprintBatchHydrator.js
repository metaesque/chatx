import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { KvCacheLedger } from "../../../../lib/javascript/mxy/chatx/KvCacheLedger.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintBatchHydrator } from "../../../../lib/javascript/mxy/chatx/SprintBatchHydrator.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintRuntimeCoordinator } from "../../../../lib/javascript/mxy/chatx/SprintRuntimeCoordinator.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_hydrateBatchStepSpec_emptyCatalogNoop", async () => {
  let packCalled = 0;
  let readCalled = 0;
  const stepSpec = { gear: "HIGH", prompt: "[HIGH]\nBatch B1", fileSpecs: [] };
  const ctrl = {
    getCurrentBatch: () => ({ id: "B1", expected_files: ["chatx/lib/NewMod.js"] }),
    getWorkspaceFiles: () => [],
    getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }),
    bridge: {
      packFiles: async () => { packCalled += 1; return { ok: true, data: { file_specs: [] } }; },
      readFiles: async () => { readCalled += 1; return { ok: true, data: { files: [] } }; },
    },
  };
  const out = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, stepSpec);
  assert.equal(out, stepSpec);
  assert.equal(packCalled, 0);
  assert.equal(readCalled, 0);

  const singleQuarantine = SprintBatchHydrator.partitionUnappliedBlocks(
    [
      {
        turnNumber: 5,
        isStreaming: false,
        captureBlocks: [
          {
            blockId: "q-t5",
            isCaptureBlock: true,
            allTagsClosed: true,
            channels: ["PATCH"],
            filePaths: ["tasks/lib/B1.py"],
            patchPaths: ["tasks/lib/B1.py"],
            rawText: "[PATCH:tasks/lib/B1.py]\n@@ replace A.b\ndef b(): pass\n[/PATCH:tasks/lib/B1.py]",
          },
        ],
      },
    ],
    { minTurn: 2, lastProcessedTurnNumber: 8 }
  );
  assert.equal(singleQuarantine.fresh.length, 1);
  assert.equal(singleQuarantine.stale.length, 0);
});

test("test_invokeWaitStreamStep_resolvesWaiter", async () => {
  let pollCalls = 0;
  const ctrl = new SprintController({
    sessionStore: null,
    quiescenceMs: 5,
    pollIntervalMs: 5,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        pollCalls += 1;
        return {
          ok: true,
          hasNewUserTurn: true,
          hasNewModelTurn: true,
          stopVisible: false,
          thinkingActive: false,
          hasBottomActionBar: true,
          visibleChars: 64,
          thoughtChars: 0,
          activeErrorTexts: [],
          quotaErrorDetected: false,
          hardStopDetected: false,
          inlineErrorDetected: false,
          streamErrorDetected: false,
        };
      }
      return { ok: true };
    },
  });
  ctrl._loopRunning = true;
  ctrl._loopRunId = 1;
  ctrl._runEpoch = 1;
  const res = await SprintBatchHydrator.invokeWaitStreamStep(
    ctrl,
    { baseline: { userCount: 0, modelCount: 0, ts: 1 }, outboundCtx: { gear: "HIGH" } },
    1
  );
  assert.equal(res.ok, true);
  assert.equal(pollCalls >= 1, true);
});

test("test_collectMissingBatchFiles", () => {
  const batch = {
    id: "B2",
    expected_files: [
      "chatx/lib/javascript/mxy/chatx/Attached.js",
      "chatx/lib/javascript/mxy/chatx/UnattachedExisting.js",
      "chatx/lib/javascript/mxy/chatx/BrandNewFile.js",
    ],
  };
  const ledger = {
    activeBaseHashes: { "chatx/lib/javascript/mxy/chatx/Attached.js": "111111111111" },
    kvFiles: [],
  };
  const workspaceFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/Attached.js", sha256_12: "111111111111" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/UnattachedExisting.js", sha256_12: "222222222222" },
  ];

  const missing = SprintBatchHydrator.collectMissingBatchFiles(batch, {
    ledger,
    workspaceFiles,
  });
  assert.deepEqual(missing, ["chatx/lib/javascript/mxy/chatx/UnattachedExisting.js"]);
});

test("test_hydrateBatchStepSpec_packsMissing", async () => {
  const uploaded = [], appliedMaps = [], ingestedSpecs = [], packCalls = [];
  const ctrl = {
    hasPlan: () => true,
    state: { plan: { sprint_id: "P2.8" } },
    getCurrentBatch: () => ({
      id: "B2",
      expected_files: ["chatx/lib/javascript/mxy/chatx/AlreadyInKv.js", "chatx/lib/javascript/mxy/chatx/TargetExisting.js", "chatx/lib/javascript/mxy/chatx/NewModule.js"],
    }),
    getWorkspaceFiles: () => [
      { rel_path: "chatx/lib/javascript/mxy/chatx/AlreadyInKv.js", sha256_12: "aaaaaaaaaaaa" },
      { rel_path: "chatx/lib/javascript/mxy/chatx/TargetExisting.js", sha256_12: "bbbbbbbbbbbb" },
    ],
    getLedger: () => ({ activeBaseHashes: { "chatx/lib/javascript/mxy/chatx/AlreadyInKv.js": "aaaaaaaaaaaa" }, kvFiles: [] }),
    injector: { recordUploadedFile: (rec) => uploaded.push(rec), recordAppliedHashes: (m) => appliedMaps.push(m) },
    compactionGuard: { ingestFileSpecs: (specs) => ingestedSpecs.push(...specs) },
    bridge: {
      packFiles: async (opts) => {
        packCalls.push(opts);
        const packContent = [
          "# METACLAW MULTI-FILE PACK", "# Manifest  :",
          "  - chatx/lib/javascript/mxy/chatx/TargetExisting.js | 20 lines | 512 B | sha256:bbbbbbbbbbbb", "",
          "export class TargetExisting {}",
        ].join("\n");
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: opts.packName, content: packContent, bytes: packContent.length, lines: 5, sha256_12: "cccccccccccc", packed: true, file_pad: { file_id: "F2", slots: { 1: "abc123" } } }],
          },
        };
      },
    },
  };
  const hydrated = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "HIGH", prompt: "[HIGH]\nBatch B2", fileSpecs: [] }, { sessionId: "gemx:7" });
  assert.equal(packCalls.length, 1);
  assert.equal(packCalls[0].packName, "sp_P2.8_B2.txt");
  assert.ok(packCalls[0].packName.length <= 14);
  assert.deepEqual(packCalls[0].files, ["chatx/lib/javascript/mxy/chatx/TargetExisting.js"]);
  assert.equal(hydrated.fileSpecs.length, 1);
  assert.equal(hydrated.fileSpecs[0].name, "sp_P2.8_B2.txt");
  assert.equal(uploaded.length, 1);
  assert.equal(ingestedSpecs.length, 1);
  assert.deepEqual(appliedMaps, [{ "chatx/lib/javascript/mxy/chatx/TargetExisting.js": "bbbbbbbbbbbb" }]);
  assert.equal(ctrl.state.batchRouting?.B2?.gear, "HIGH");
});

test("test_extractReadPackSpecs", () => {
  const applied = [];
  const uploaded = [];
  const specs = SprintBatchHydrator.extractReadPackSpecs(
    {
      packed: true,
      files: [{ rel_path: "todo/a.py", exists: true, sha256_12: "123456abcdef" }],
      file_specs: [
        {
          name: "read_slices_pack.txt",
          content: "# METACLAW READ SLICES PACK\nbody\n",
          bytes: 14000,
          lines: 320,
          sha256_12: "feedface1234",
          packed: true,
        },
      ],
    },
    {
      injector: {
        recordAppliedHashes: (m) => applied.push(m),
        recordUploadedFile: (u) => uploaded.push(u),
      },
    }
  );
  assert.equal(specs.length, 1);
  assert.equal(specs[0].name, "read_slices_pack.txt");
  assert.deepEqual(applied, [{ "todo/a.py": "123456abcdef" }]);
  assert.equal(uploaded.length, 1);
});

test("test_partitionUnappliedBlocks_skipsStale", async () => {
  const appliedIds = new Set(["b-turn15-applied"]);
  const badgeUpdates = [], ingestedPayloads = [];
  const mkTurn = (turnNumber, blockId, ch, relPath, rawText) => ({
    turnNumber, isStreaming: false,
    captureBlocks: [{
      blockId, isCaptureBlock: true, allTagsClosed: true, channels: [ch],
      filePaths: [relPath], ...(ch === "PATCH" ? { patchPaths: [relPath] } : {}), rawText,
    }],
  });
  let liveTurns = [
    mkTurn(12, "b-turn12-stale", "PATCH", "chatx/lib/Foo.js", "[PATCH:chatx/lib/Foo.js]\n@@ replace Foo.a\na(){return 0;}\n[/PATCH:chatx/lib/Foo.js]"),
    mkTurn(15, "b-turn15-applied", "PATCH", "chatx/lib/Foo.js", "[PATCH:chatx/lib/Foo.js]\n@@ replace Foo.a\na(){return 1;}\n[/PATCH:chatx/lib/Foo.js]"),
    mkTurn(16, "b-turn16-fresh", "FILE", "chatx/lib/Bar.js", "[FILE:chatx/lib/Bar.js]\nexport const bar = 2;\n[/FILE:chatx/lib/Bar.js]"),
  ];

  // Unapplied healthy older block on an un-superseded path stays fresh despite rawWm=15
  const unsupersededTurns = [
    mkTurn(12, "b-turn12-unsup", "FILE", "chatx/lib/KeepMe.js", "[FILE:chatx/lib/KeepMe.js]\nexport const k = 1;\n[/FILE:chatx/lib/KeepMe.js]"),
    liveTurns[1],
    liveTurns[2],
  ];
  const unsupPart = SprintBatchHydrator.partitionUnappliedBlocks(unsupersededTurns, {
    minTurn: 2, lastProcessedTurnNumber: 15, hasAppliedFn: (id) => appliedIds.has(id),
  });
  assert.deepEqual(unsupPart.stale, []);
  assert.deepEqual(unsupPart.fresh.map((i) => i.block.blockId), ["b-turn12-unsup", "b-turn16-fresh"]);

  const part = SprintBatchHydrator.partitionUnappliedBlocks(liveTurns, {
    minTurn: 2, lastProcessedTurnNumber: 15, hasAppliedFn: (id) => appliedIds.has(id),
  });
  assert.deepEqual(part.stale.map((i) => i.block.blockId), ["b-turn12-stale"]);
  assert.deepEqual(part.fresh.map((i) => i.block.blockId), ["b-turn16-fresh"]);

  const ctrl = new SprintController({
    sessionStore: null,
    bridge: {
      ingestCapture: async (raw) => {
        ingestedPayloads.push(raw);
        return { ok: true, status: 200, data: { counts: { PATCH: 1 }, written_files: ["chatx/lib/Bar.js"], updated_sha12: { "chatx/lib/Bar.js": "999999999999" } } };
      },
      readFiles: async () => ({ ok: true, data: { formatted_reply: "[HIGH]\n### [READ]\nok", files: [], file_specs: [] } }),
    },
    getTurns: () => liveTurns,
    onBlockStateUpdate: (id, patch) => badgeUpdates.push({ id, patch }),
  });
  ctrl.state.plan = {
    sprint_id: "2C-R9", title: "Stale Guard Test", target_projects: ["chatx"],
    batches: [{ id: "B1", title: "B1", gear: "HIGH", expected_files: ["chatx/lib/Bar.js"], prompt: "go" }],
    currentBatchIndex: 0,
  };
  Object.assign(ctrl.state, { manifestTurnNumber: 2, batchStartTurnNumber: 2, lastProcessedTurnNumber: 15 });
  ctrl.appliedBlockIds.add("b-turn15-applied");

  assert.equal(SprintRuntimeCoordinator.hasEligibleUnappliedBlocks(ctrl, [liveTurns[0], liveTurns[1]]), false);
  assert.equal(SprintRuntimeCoordinator.hasEligibleUnappliedBlocks(ctrl, liveTurns), true);

  const syncRes = await ctrl._syncChronologicalUnappliedBlocksOnResume(liveTurns, []);
  assert.equal(syncRes.appliedCount, 1);
  assert.match(ingestedPayloads[0], /Bar\.js/);
  assert.equal(ctrl._hasBlockApplied("b-turn12-stale"), true);
  assert.equal(badgeUpdates.some((u) => u.id === "b-turn12-stale" && /Skipped stale/.test(u.patch.badgeText || "")), true);

  liveTurns = [...liveTurns, mkTurn(17, "b-turn17-samefile", "PATCH", "chatx/lib/Bar.js", "[PATCH:chatx/lib/Bar.js]\n@@ replace bar\nexport const bar = 3;\n[/PATCH:chatx/lib/Bar.js]")];
  const sameFileRes = await ctrl._syncChronologicalUnappliedBlocksOnResume(liveTurns, ["chatx/lib/Bar.js"]);
  assert.equal(sameFileRes.appliedCount, 1);
  assert.equal(badgeUpdates.some((u) => u.id === "b-turn17-samefile" && /Skipped stale/.test(u.patch.badgeText || "")), false);

  // Virtual-scroll tNum <= rawWm && tNum <= minTurn (including tNum === rawWm) never marks newest turn stale
  Object.assign(ctrl.state, { batchStartTurnNumber: 12, lastProcessedTurnNumber: 4 });
  liveTurns = [liveTurns[1], mkTurn(4, "b-turn4-vscroll-eq", "PATCH", "chatx/lib/Bar.js", "[PATCH:chatx/lib/Bar.js]\n@@ replace bar\nexport const bar = 4;\n[/PATCH:chatx/lib/Bar.js]")];
  const vscrollRes = await ctrl._syncChronologicalUnappliedBlocksOnResume(liveTurns, ["chatx/lib/Bar.js"]);
  assert.equal(vscrollRes.appliedCount, 1);
  assert.equal(badgeUpdates.some((u) => u.id === "b-turn4-vscroll-eq" && /Skipped stale/.test(u.patch.badgeText || "")), false);

  ctrl.state.inTestRepair = true;
  ctrl.state.lastOutbound = {
    gear: "HIGH", prompt: "[HIGH]\nRepair", outboundKind: "repair_tests",
    fileSpecs: [{ name: "sp_2C_B1.txt", packed: true }, { name: "last_test_output_B1_try1.txt", isFailureLog: true }],
  };
  const readBlk = { blockId: "b-read-19", isCaptureBlock: true, allTagsClosed: true, hasReadBlock: true, channels: ["READ"], readPaths: ["AGENTS.md"], rawText: "[READ]\nAGENTS.md\n[/READ]" };
  const midRes = await ctrl._evaluateMidBatchReadOrProbe([readBlk], liveTurns, 19);
  assert.equal(midRes.matched, true);
  assert.deepEqual(ctrl.state.lastOutbound.fileSpecs.map((s) => s.name), ["sp_2C_B1.txt"]);
});

test("test_computeByteCeilingHint_gears", () => {
  assert.equal(SprintController.computeByteCeilingHint("HIGH", { band: "GREEN", effectiveContextTokens: 120000 }), "<= 22-28 KB");
  assert.equal(SprintController.computeByteCeilingHint("MED", { band: "GREEN", effectiveContextTokens: 120000 }), "<= 35-45 KB");
  assert.equal(SprintController.computeByteCeilingHint("MED", { band: "YELLOW", effectiveContextTokens: 700000 }), "<= 22-28 KB");
});

test("test_hydrateBatchStepSpec_injectsContract", async () => {
  const preflightCalls = [];
  const ctrl = {
    state: { plan: { target_projects: ["tasks", "chatx"] } },
    getCurrentBatch: () => ({
      id: "B3",
      gear: "HIGH",
      expected_files: ["tasks/lib/python/mxy/tasks/NewInspector.py"],
    }),
    getWorkspaceFiles: () => [],
    getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }),
    bridge: {
      batchPreflight: async (opts) => {
        preflightCalls.push(opts);
        return {
          ok: true,
          data: {
            contract_markdown: [
              "### PRE-BATCH MECHANICAL CONTRACT (AUTO-VERIFIED BY HODO-SERVE):",
              "- `tasks/lib/python/mxy/tasks/NewInspector.py`: NEW (ceiling 750L / 16m) | mode: FILE (< 12 KB or new)",
              "- Impacted Unit Tests: tasks/tests/python/mxy/tasks/TestNewInspector.py",
            ].join("\n"),
          },
        };
      },
      packFiles: async () => ({ ok: true, data: { file_specs: [] } }),
    },
  };

  const basePrompt = [
    "[HIGH]",
    "### AUTO-SPRINT BATCH B3 (3/4): Inspector",
    "### BATCH B3 IMPLEMENTATION INSTRUCTIONS:",
    "Implement NewInspector.",
    "",
    "### PRE-EMIT MECHANICAL GATE CHECKLIST (VERIFY BEFORE OPENING FENCE):",
    "- Keep classes <= 750L.",
  ].join("\n");

  const stepSpec = { gear: "HIGH", prompt: basePrompt, fileSpecs: [] };
  const hydrated = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, stepSpec, {
    sessionId: "gemx:31",
  });
  assert.equal(preflightCalls.length, 1);
  assert.equal(preflightCalls[0].batchId, "B3");
  assert.equal(preflightCalls[0].sessionId, "gemx:31");
  assert.equal(hydrated.prompt.includes("`"), false, "Injected contract must contain zero backticks");
  const contractIdx = hydrated.prompt.indexOf("### PRE-BATCH MECHANICAL CONTRACT");
  const checklistIdx = hydrated.prompt.indexOf("### PRE-EMIT MECHANICAL GATE CHECKLIST");
  assert.ok(contractIdx > 0 && contractIdx < checklistIdx);

  const secondPass = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, hydrated);
  assert.equal(secondPass.prompt, hydrated.prompt, "Contract injection must be idempotent");
});

test("test_partitionUnappliedBlocks_turn16Stale", () => {
  const turns = [
    {
      turnNumber: 16,
      isStreaming: false,
      failureVerdict: { isFailed: true, reason: "quarantine_error" },
      captureBlocks: [
        {
          blockId: "b-turn16-failed-split",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["SPRINT_UPDATE", "PATCH"],
          hasSprintUpdateBlock: true,
          filePaths: ["chatx/lib/Foo.js", "chatx/lib/Bar.js"],
          patchPaths: ["chatx/lib/Foo.js", "chatx/lib/Bar.js"],
          rawText: "[SPRINT_UPDATE]{}[/SPRINT_UPDATE]\n[PATCH:chatx/lib/Foo.js]\n[/PATCH:chatx/lib/Foo.js]",
        },
      ],
    },
    {
      turnNumber: 17,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "b-turn17-repair",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["PATCH"],
          filePaths: ["chatx/lib/Foo.js"],
          patchPaths: ["chatx/lib/Foo.js"],
          rawText: "[PATCH:chatx/lib/Foo.js]\n[/PATCH:chatx/lib/Foo.js]",
        },
      ],
    },
  ];

  // 1. Turn 16 failed/processed watermark with Turn 17 present: Turn 16 is stale, Turn 17 is fresh
  const resumePart = SprintBatchHydrator.partitionUnappliedBlocks(turns, {
    minTurn: 2,
    lastProcessedTurnNumber: 16,
    hasAppliedFn: () => false,
  });
  assert.deepEqual(resumePart.stale.map((i) => i.block.blockId), ["b-turn16-failed-split"]);
  assert.deepEqual(resumePart.fresh.map((i) => i.block.blockId), ["b-turn17-repair"]);

  // 2. Stage-4 (inFinalAllGate: true) suppresses all historical FILE/PATCH replays
  const stage4Part = SprintBatchHydrator.partitionUnappliedBlocks(turns, {
    minTurn: 2,
    lastProcessedTurnNumber: 17,
    hasAppliedFn: (id) => id === "b-turn17-repair",
    inFinalAllGate: true,
  });
  assert.equal(stage4Part.fresh.length, 0);
  assert.deepEqual(stage4Part.stale.map((i) => i.block.blockId), ["b-turn16-failed-split"]);
});

test("test_evaluateControllerUnappliedBlocks", () => {
  const applied = new Set();
  const badges = [];
  const turns = [
    {
      turnNumber: 16,
      isStreaming: false,
      failureVerdict: { isFailed: true, reason: "quarantine" },
      captureBlocks: [
        {
          blockId: "blk-16-stale",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["PATCH"],
          filePaths: ["chatx/lib/Alpha.js"],
          patchPaths: ["chatx/lib/Alpha.js"],
        },
      ],
    },
    {
      turnNumber: 17,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "blk-17-fresh",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["PATCH"],
          filePaths: ["chatx/lib/Alpha.js"],
          patchPaths: ["chatx/lib/Alpha.js"],
        },
      ],
    },
  ];

  const ctrl = {
    appliedBlockIds: applied,
    state: {
      status: "PAUSED",
      inFinalAllGate: false,
      manifestTurnNumber: 2,
      batchStartTurnNumber: 15,
      lastProcessedTurnNumber: 16,
      verifiedBatchFiles: [],
    },
    hasPlan: () => true,
    _hasBlockApplied: (id) => applied.has(id),
    getTurns: () => turns,
    onBlockStateUpdate: (id, patch) => badges.push({ id, patch }),
    _persistState() {},
  };

  assert.equal(SprintBatchHydrator.evaluateControllerUnappliedBlocks(ctrl, turns), true);
  assert.equal(applied.has("blk-16-stale"), true);
  assert.equal(applied.has("blk-17-fresh"), false);
  assert.ok(badges.some((b) => b.id === "blk-16-stale"));

  ctrl.state.inFinalAllGate = true;
  assert.equal(SprintBatchHydrator.evaluateControllerUnappliedBlocks(ctrl, turns), false);
  assert.equal(applied.has("blk-17-fresh"), true);
});

test("test_partitionUnappliedBlocks_skipIds", () => {
  const turns = [
    {
      turnNumber: 3, isStreaming: false,
      captureBlocks: [{ blockId: "blk-t3-skip", isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"], patchPaths: ["chatx/lib/X.js"] }],
    },
    {
      turnNumber: 4, isStreaming: false,
      captureBlocks: [{ blockId: "blk-t4-skip", isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"], patchPaths: ["chatx/lib/Y.js"] }],
    },
    {
      turnNumber: 5, isStreaming: false,
      captureBlocks: [{ blockId: "blk-t5-keep", isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"], patchPaths: ["chatx/lib/Z.js"] }],
    },
  ];
  const res = SprintBatchHydrator.partitionUnappliedBlocks(turns, {
    minTurn: 2,
    skippedBlockIds: ["blk-t3-skip", "blk-t4-skip"],
  });
  assert.deepEqual(res.fresh.map((i) => i.block.blockId), ["blk-t5-keep"]);
  assert.deepEqual(res.stale, []);
});

test("test_prioritizeAndCapBatchFiles_orderAndCap", () => {
  const workspaceFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/SmallUtil.js", bytes: 4 * 1024 },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestSmallUtil.js", bytes: 5 * 1024 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/BigEngine.js", bytes: 75 * 1024 },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestBigEngine.js", bytes: 70 * 1024 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/HugeOverflow.js", bytes: 60 * 1024 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/MegaMonolith.js", bytes: 95 * 1024 },
  ];
  const batch = {
    id: "B3",
    expected_files: [
      "chatx/lib/javascript/mxy/chatx/SmallUtil.js",
      "chatx/tests/javascript/mxy/chatx/TestSmallUtil.js",
      "chatx/lib/javascript/mxy/chatx/HugeOverflow.js",
      "chatx/tests/javascript/mxy/chatx/TestBigEngine.js",
      "chatx/lib/javascript/mxy/chatx/BigEngine.js",
      "chatx/lib/javascript/mxy/chatx/MegaMonolith.js",
    ],
  };

  const selected = SprintBatchHydrator.collectMissingBatchFiles(batch, {
    ledger: { activeBaseHashes: {}, kvFiles: [] },
    workspaceFiles,
  });
  // MegaMonolith (95 KB > 80 KB) skips full hydration; HugeOverflow (60K) + BigEngine (75K) = 135K;
  // TestBigEngine (70K) skipped (>180K); TestSmallUtil (5K) + SmallUtil (4K) -> 144K <= 180K.
  assert.deepEqual(selected, [
    "chatx/lib/javascript/mxy/chatx/HugeOverflow.js",
    "chatx/lib/javascript/mxy/chatx/BigEngine.js",
    "chatx/tests/javascript/mxy/chatx/TestSmallUtil.js",
    "chatx/lib/javascript/mxy/chatx/SmallUtil.js",
  ]);

  const orderedUnderGenerousCap = SprintBatchHydrator.collectMissingBatchFiles(batch, {
    ledger: { activeBaseHashes: {}, kvFiles: [] },
    workspaceFiles,
    maxPackBytes: 400 * 1024,
  });
  assert.deepEqual(orderedUnderGenerousCap, [
    "chatx/lib/javascript/mxy/chatx/HugeOverflow.js",
    "chatx/lib/javascript/mxy/chatx/BigEngine.js",
    "chatx/tests/javascript/mxy/chatx/TestBigEngine.js",
    "chatx/tests/javascript/mxy/chatx/TestSmallUtil.js",
    "chatx/lib/javascript/mxy/chatx/SmallUtil.js",
  ]);
});

test("test_hydrateRetryStepSpec_batchSplitAndRetry", async () => {
  const packCalls = [], scopeCalls = [];
  const ctrl = {
    state: { plan: { sprint_id: "P2.5", target_projects: ["chatx"] } },
    getCurrentBatch: () => ({
      id: "B3B", gear: "HIGH",
      expected_files: ["chatx/lib/javascript/mxy/chatx/AlreadyStaged.js", "chatx/lib/javascript/mxy/chatx/AbortedTarget.js", "chatx/tests/javascript/mxy/chatx/TestAbortedTarget.js"],
    }),
    getWorkspaceFiles: () => [
      { rel_path: "chatx/lib/javascript/mxy/chatx/AlreadyStaged.js", bytes: 16 * 1024, sha256_12: "111111111111" },
      { rel_path: "chatx/lib/javascript/mxy/chatx/AbortedTarget.js", bytes: 20 * 1024, sha256_12: "222222222222" },
      { rel_path: "chatx/tests/javascript/mxy/chatx/TestAbortedTarget.js", bytes: 8 * 1024, sha256_12: "333333333333" },
    ],
    getLedger: () => ({
      activeBaseHashes: { "chatx/lib/javascript/mxy/chatx/AbortedTarget.js": "222222222222", "chatx/tests/javascript/mxy/chatx/TestAbortedTarget.js": "333333333333" },
      kvFiles: [{ rel_path: "chatx/lib/javascript/mxy/chatx/AbortedTarget.js", turnNumber: 4 }],
    }),
    getTurns: () => [{ turnNumber: 4, isStreaming: false, responseText: "HARD STOP — CARBON HIGH VERIFICATION FAILED", failureVerdict: { isFailed: true } }],
    readController: { setActiveSprintScope: (sid, bid) => scopeCalls.push({ sid, bid }) },
    bridge: {
      packFiles: async (opts) => {
        packCalls.push(opts);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: opts.packName, content: "# METACLAW MULTI-FILE PACK\n", bytes: 28 * 1024, lines: 120, sha256_12: "abcdefabcdef", packed: true, manifest_files: opts.files.map((f) => ({ rel_path: f, bytes: 1024, sha256_12: "abcdef123456" })) }],
          },
        };
      },
    },
  };
  const retryStep = {
    gear: "HIGH", prompt: "[HIGH]\nRetry Batch B3B",
    fileSpecs: [{ name: "existing_spec.txt", rel_path: "chatx/lib/javascript/mxy/chatx/AlreadyStaged.js", sha256_12: "111111111111" }],
  };
  const hydrated = await SprintBatchHydrator.hydrateRetryStepSpec(ctrl, retryStep, { sprintId: "P2.5" });
  assert.deepEqual(scopeCalls, [{ sid: "P2.5", bid: "B3B" }]);
  assert.equal(packCalls.length, 1);
  assert.deepEqual(packCalls[0].files, ["chatx/lib/javascript/mxy/chatx/AbortedTarget.js", "chatx/tests/javascript/mxy/chatx/TestAbortedTarget.js"]);
  assert.equal(hydrated.fileSpecs.length, 2);
});

test("test_hydrate_counterpartAndMonolithSlices", async () => {
  assert.equal(
    SprintBatchHydrator.deriveLibCounterpartPath("tasks/tests/python/mxy/tasks/TestWidget.py"),
    "tasks/lib/python/mxy/tasks/Widget.py"
  );
  assert.equal(
    SprintBatchHydrator.deriveLibCounterpartPath("chatx/tests/javascript/mxy/chatx/TestPanel.js"),
    "chatx/lib/javascript/mxy/chatx/Panel.js"
  );
  assert.equal(SprintBatchHydrator.deriveLibCounterpartPath("chatx/lib/javascript/mxy/chatx/Panel.js"), null);

  const packCalls = [];
  const readCalls = [];
  const appliedHashes = [];
  const batch = {
    id: "B3-mono",
    gear: "HIGH",
    expected_files: [
      "tasks/tests/python/mxy/tasks/TestWidget.py",
      "tasks/tests/python/mxy/tasks/TestOversizedLib.py",
      "chatx/lib/javascript/mxy/chatx/MegaController.js",
    ],
    prompt: "Add unit tests for Widget and patch syncState and handleRetry in MegaController.js.",
  };
  const workspaceFiles = [
    { rel_path: "tasks/tests/python/mxy/tasks/TestWidget.py", bytes: 6 * 1024, sha256_12: "111111111111" },
    { rel_path: "tasks/lib/python/mxy/tasks/Widget.py", bytes: 22 * 1024, sha256_12: "222222222222" },
    { rel_path: "tasks/tests/python/mxy/tasks/TestOversizedLib.py", bytes: 8 * 1024, sha256_12: "333333333333" },
    { rel_path: "tasks/lib/python/mxy/tasks/OversizedLib.py", bytes: 68 * 1024, sha256_12: "444444444444" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/MegaController.js", bytes: 110 * 1024, sha256_12: "555555555555" },
  ];
  const ctrl = {
    state: { plan: { sprint_id: "P2.6", target_projects: ["tasks", "chatx"] } },
    getCurrentBatch: () => batch,
    getWorkspaceFiles: () => workspaceFiles,
    getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }),
    injector: {
      recordUploadedFile() {},
      recordAppliedHashes: (m) => appliedHashes.push(m),
    },
    bridge: {
      batchPreflight: async () => ({
        ok: true,
        data: {
          files: [
            {
              rel_path: "chatx/lib/javascript/mxy/chatx/MegaController.js",
              bytes: 110 * 1024,
              patchable_symbols: [
                "__imports__",
                "MegaController",
                "MegaController.syncState",
                "MegaController.unrelatedMethod",
                "MegaController.handleRetry",
              ],
            },
          ],
          contract_markdown: "### PRE-BATCH MECHANICAL CONTRACT:\n- MegaController.js: PATCH",
        },
      }),
      packFiles: async (opts) => {
        packCalls.push(opts);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [
              {
                name: opts.packName,
                content: "# METACLAW MULTI-FILE PACK\n",
                bytes: 36 * 1024,
                packed: true,
                sha256_12: "aaaaaaaaaaaa",
                manifest_files: opts.files.map((f) => ({ rel_path: f, bytes: 1024, sha256_12: "111111111111" })),
              },
            ],
          },
        };
      },
      readFiles: async (opts) => {
        readCalls.push(opts);
        return {
          ok: true,
          data: {
            packed: true,
            files: opts.files.map((spec) => ({
              rel_path: "chatx/lib/javascript/mxy/chatx/MegaController.js",
              requested_spec: spec,
              exists: true,
              symbol_found: true,
              sha256_12: "555555555555",
            })),
            file_specs: [
              {
                name: "read_t1_abcdef.txt",
                content: "# METACLAW READ SLICES PACK\n",
                bytes: 16 * 1024,
                packed: true,
                sha256_12: "bbbbbbbbbbbb",
                manifest_files: opts.files.map((spec) => ({
                  rel_path: "chatx/lib/javascript/mxy/chatx/MegaController.js",
                  requested_spec: spec,
                  is_slice: true,
                  bytes: 512,
                  sha256_12: "555555555555",
                })),
              },
            ],
          },
        };
      },
    },
  };

  const out = await SprintBatchHydrator.hydrateBatchStepSpec(
    ctrl,
    { gear: "HIGH", prompt: "[HIGH]\nExecute B3-mono: " + batch.prompt, fileSpecs: [] },
    { sessionId: "gemx:12", sprintId: "P2.6" }
  );
  assert.equal(packCalls.length, 1);
  assert.ok(packCalls[0].packName.length <= 20);
  assert.deepEqual(packCalls[0].files, [
    "tasks/tests/python/mxy/tasks/TestWidget.py",
    "tasks/tests/python/mxy/tasks/TestOversizedLib.py",
    "tasks/lib/python/mxy/tasks/Widget.py",
  ]);
  assert.equal(readCalls.length, 1);
  assert.deepEqual(readCalls[0].files, [
    "chatx/lib/javascript/mxy/chatx/MegaController.js#__imports__",
    "chatx/lib/javascript/mxy/chatx/MegaController.js#MegaController.syncState",
    "chatx/lib/javascript/mxy/chatx/MegaController.js#MegaController.handleRetry",
  ]);
  assert.equal(out.fileSpecs.length, 2);
  assert.ok(
    appliedHashes.some(
      (m) => m["chatx/lib/javascript/mxy/chatx/MegaController.js#MegaController.syncState"] === "555555555555"
    )
  );
  assert.equal(
    appliedHashes.some((m) => m["chatx/lib/javascript/mxy/chatx/MegaController.js"] !== undefined),
    false
  );
});

test("test_flow_sliceReadNeverPoisonsHydration", async () => {
  const workspaceFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/TargetMod.js", name: "TargetMod.js", bytes: 24 * 1024, sha256_12: "112233445566" },
    { rel_path: "tasks/lib/python/mxy/tasks/OtherMod.py", name: "OtherMod.py", bytes: 18 * 1024, sha256_12: "778899aabbcc" },
  ];
  const injector = new PromptAttachmentInjector({ sessionStore: null, workspaceFiles });

  SprintBatchHydrator.extractReadPackSpecs(
    {
      packed: true,
      files: [
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/TargetMod.js",
          requested_spec: "chatx/lib/javascript/mxy/chatx/TargetMod.js#TargetMod.helperA",
          symbol: "TargetMod.helperA",
          is_slice: true,
          exists: true,
          sha256_12: "112233445566",
        },
        {
          rel_path: "tasks/lib/python/mxy/tasks/OtherMod.py",
          requested_spec: "tasks/lib/python/mxy/tasks/OtherMod.py#L12-L48",
          line_range: [12, 48],
          is_slice: true,
          exists: true,
          sha256_12: "778899aabbcc",
        },
      ],
      file_specs: [
        {
          name: "read_t0_77aa11.txt",
          packed: true,
          bytes: 13500,
          sha256_12: "read_pack_99",
          content: [
            "# METACLAW READ SLICES PACK",
            "# Manifest  :",
            "  - chatx/lib/javascript/mxy/chatx/TargetMod.js | 30 lines | 980 B | sha256:112233445566",
            "  - tasks/lib/python/mxy/tasks/OtherMod.py | 37 lines | 1,120 B | sha256:778899aabbcc",
            "#### chatx/lib/javascript/mxy/chatx/TargetMod.js#TargetMod.helperA",
            "#### tasks/lib/python/mxy/tasks/OtherMod.py#L12-L48",
          ].join("\n"),
        },
      ],
    },
    { injector }
  );

  const turns = [
    {
      turnNumber: 1,
      attachedChips: ["read_t0_77aa11.txt"],
      promptText: "[HIGH]\nTurn-1 Recon slice results",
      promptGear: "HIGH",
      promptPreview: "[HIGH] Recon",
      thinking: { thoughtTokens: 400 },
      visibleOutputTokens: 700,
      outputCeilingPct: 1.1,
    },
  ];
  const ledger = KvCacheLedger.computeLedger(turns, workspaceFiles, injector.uploadedRegistry);
  assert.equal(ledger.activeBaseHashes["chatx/lib/javascript/mxy/chatx/TargetMod.js"], undefined);
  assert.equal(ledger.activeBaseHashes["tasks/lib/python/mxy/tasks/OtherMod.py"], undefined);

  const packCalls = [];
  const ctrl = {
    state: { plan: { sprint_id: "P2.8", target_projects: ["tasks", "chatx"] } },
    getCurrentBatch: () => ({
      id: "B2",
      gear: "MED",
      expected_files: [
        "chatx/lib/javascript/mxy/chatx/TargetMod.js",
        "tasks/lib/python/mxy/tasks/OtherMod.py",
      ],
    }),
    getWorkspaceFiles: () => workspaceFiles,
    getLedger: () => ledger,
    injector,
    bridge: {
      packFiles: async (opts) => {
        packCalls.push(opts);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [
              {
                name: opts.packName,
                packed: true,
                bytes: 42 * 1024,
                sha256_12: "full_pack_02",
                content: "# METACLAW MULTI-FILE PACK\n",
                manifest_files: [
                  { rel_path: "chatx/lib/javascript/mxy/chatx/TargetMod.js", bytes: 24576, sha256_12: "112233445566" },
                  { rel_path: "tasks/lib/python/mxy/tasks/OtherMod.py", bytes: 18432, sha256_12: "778899aabbcc" },
                ],
              },
            ],
          },
        };
      },
    },
  };

  const hydrated = await SprintBatchHydrator.hydrateBatchStepSpec(
    ctrl,
    { gear: "MED", prompt: "[MED]\nEdit other methods in TargetMod and OtherMod", fileSpecs: [] },
    { sprintId: "P2.8" }
  );
  assert.equal(packCalls.length, 1);
  assert.equal(packCalls[0].packName, "sp_P2.8_B2.txt");
  assert.ok(packCalls[0].packName.length <= 14);
  assert.deepEqual(packCalls[0].files, [
    "chatx/lib/javascript/mxy/chatx/TargetMod.js",
    "tasks/lib/python/mxy/tasks/OtherMod.py",
  ]);
  assert.equal(hydrated.fileSpecs.length, 1);
});

test("test_hydrateBatchStepSpec_discoverySlice60kb", async () => {
  const workspaceFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/SmallSliceMod.js", name: "SmallSliceMod.js", bytes: 52 * 1024, sha256_12: "aa11bb22cc33" },
    { rel_path: "tasks/lib/python/mxy/tasks/LineRangeMod.py", name: "LineRangeMod.py", bytes: 28 * 1024, sha256_12: "dd44ee55ff66" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js", name: "OverSixtySliceMod.js", bytes: 68 * 1024, sha256_12: "77889900aabb" },
  ];
  const injector = new PromptAttachmentInjector({ sessionStore: null, workspaceFiles });

  SprintBatchHydrator.extractReadPackSpecs(
    {
      packed: true,
      read_files: [
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/SmallSliceMod.js",
          requested_spec: "chatx/lib/javascript/mxy/chatx/SmallSliceMod.js#SmallSliceMod.boot",
          is_slice: true,
          exists: true,
          sha256_12: "aa11bb22cc33",
        },
        {
          rel_path: "tasks/lib/python/mxy/tasks/LineRangeMod.py",
          requested_spec: "tasks/lib/python/mxy/tasks/LineRangeMod.py#L10-L45",
          line_range: [10, 45],
          is_slice: true,
          exists: true,
          sha256_12: "dd44ee55ff66",
        },
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js",
          requested_spec: "chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js#L1-L30",
          line_range: [1, 30],
          is_slice: true,
          exists: true,
          sha256_12: "77889900aabb",
        },
      ],
      file_specs: [
        {
          name: "discovery_t1_99aa11.txt",
          packed: true,
          bytes: 16200,
          sha256_12: "disc_pack_01",
          content: [
            "# METACLAW DISCOVERY PACK",
            "# Manifest  :",
            "  - chatx/lib/javascript/mxy/chatx/SmallSliceMod.js | 28 lines | 940 B | sha256:aa11bb22cc33",
            "  - tasks/lib/python/mxy/tasks/LineRangeMod.py | 36 lines | 1,100 B | sha256:dd44ee55ff66",
            "  - chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js | 30 lines | 980 B | sha256:77889900aabb",
            "#### chatx/lib/javascript/mxy/chatx/SmallSliceMod.js#SmallSliceMod.boot",
            "#### tasks/lib/python/mxy/tasks/LineRangeMod.py#L10-L45",
            "#### chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js#L1-L30",
          ].join("\n"),
        },
      ],
    },
    { injector }
  );

  const turns = [
    {
      turnNumber: 1,
      attachedChips: ["discovery_t1_99aa11.txt"],
      promptText: "[HIGH]\nDiscovery pack results",
      promptGear: "HIGH",
      promptPreview: "[HIGH] Discovery",
      thinking: { thoughtTokens: 300 },
      visibleOutputTokens: 500,
      outputCeilingPct: 0.9,
    },
  ];
  const ledger = KvCacheLedger.computeLedger(turns, workspaceFiles, injector.uploadedRegistry);
  assert.equal(ledger.activeBaseHashes["chatx/lib/javascript/mxy/chatx/SmallSliceMod.js"], undefined);
  assert.equal(ledger.activeBaseHashes["tasks/lib/python/mxy/tasks/LineRangeMod.py"], undefined);

  // Even if activeBaseHashes had a stale plain-path key alongside slice metadata, <= 60 KB targets still hydrate
  ledger.activeBaseHashes["tasks/lib/python/mxy/tasks/LineRangeMod.py"] = "dd44ee55ff66";

  const packCalls = [];
  const readCalls = [];
  const ctrl = {
    state: { plan: { sprint_id: "P2.10", target_projects: ["tasks", "chatx"] } },
    getCurrentBatch: () => ({
      id: "B11",
      gear: "MED",
      expected_files: [
        "chatx/lib/javascript/mxy/chatx/SmallSliceMod.js",
        "tasks/lib/python/mxy/tasks/LineRangeMod.py",
        "chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js",
      ],
      prompt: "Patch SmallSliceMod, LineRangeMod, and syncView in OverSixtySliceMod.js.",
    }),
    getWorkspaceFiles: () => workspaceFiles,
    getLedger: () => ledger,
    injector,
    bridge: {
      batchPreflight: async () => ({
        ok: true,
        data: {
          files: [
            {
              rel_path: "chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js",
              bytes: 68 * 1024,
              patchable_symbols: ["__imports__", "OverSixtySliceMod", "OverSixtySliceMod.syncView"],
            },
          ],
        },
      }),
      packFiles: async (opts) => {
        packCalls.push(opts);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: opts.packName, packed: true, bytes: 80 * 1024, sha256_12: "b11_pack_full", content: "# METACLAW MULTI-FILE PACK\n" }],
          },
        };
      },
      readFiles: async (opts) => {
        readCalls.push(opts);
        return { ok: true, data: { formatted_reply: "### [READ] OverSixtySliceMod#syncView" } };
      },
    },
  };

  await SprintBatchHydrator.hydrateBatchStepSpec(
    ctrl,
    { gear: "MED", prompt: "[MED]\nPatch SmallSliceMod, LineRangeMod, and syncView in OverSixtySliceMod.js.", fileSpecs: [] },
    { sprintId: "P2.10" }
  );

  assert.equal(packCalls.length, 1);
  assert.deepEqual(packCalls[0].files, [
    "chatx/lib/javascript/mxy/chatx/SmallSliceMod.js",
    "tasks/lib/python/mxy/tasks/LineRangeMod.py",
  ]);
  assert.equal(readCalls.length, 1);
  assert.deepEqual(readCalls[0].files, [
    "chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js#__imports__",
    "chatx/lib/javascript/mxy/chatx/OverSixtySliceMod.js#OverSixtySliceMod.syncView",
  ]);
});

test("test_collectHandoffTargetFiles_priorAndRem", async () => {
  const workspaceFiles = [
    { rel_path: "tasks/lib/python/mxy/tasks/Hop1Created.py", bytes: 6 * 1024, sha256_12: "111111111111" },
    { rel_path: "tasks/lib/python/mxy/tasks/Hop2Modified.py", bytes: 9 * 1024, sha256_12: "222222222222" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/TargetB3.js", bytes: 14 * 1024, sha256_12: "333333333333" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/WidgetB3.js", bytes: 12 * 1024, sha256_12: "444444444444" },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestWidgetB3.js", bytes: 5 * 1024, sha256_12: "555555555555" },
    { rel_path: "chatx/lib/javascript/mxy/core/chromex/SyncedSkip.js", bytes: 4 * 1024, sha256_12: "666666666666" },
  ];
  const plan = {
    sprint_id: "P2.9",
    priorBatchFiles: ["tasks/lib/python/mxy/tasks/Hop1Created.py"],
    currentBatchIndex: 1,
    batches: [
      {
        id: "B2",
        expected_files: [
          "tasks/lib/python/mxy/tasks/Hop2Modified.py",
          "chatx/lib/javascript/mxy/core/chromex/SyncedSkip.js",
        ],
      },
      {
        id: "B3",
        expected_files: [
          "chatx/lib/javascript/mxy/chatx/TargetB3.js",
          "chatx/tests/javascript/mxy/chatx/TestWidgetB3.js",
        ],
      },
    ],
  };

  const targets = SprintBatchHydrator.collectHandoffTargetFiles(plan, {
    remainingManifest: { batches: [plan.batches[1]] },
    workspaceFiles,
  });
  assert.deepEqual(targets.priorFiles, [
    "tasks/lib/python/mxy/tasks/Hop1Created.py",
    "tasks/lib/python/mxy/tasks/Hop2Modified.py",
  ]);
  assert.deepEqual(targets.remainingFiles, [
    "chatx/lib/javascript/mxy/chatx/TargetB3.js",
    "chatx/tests/javascript/mxy/chatx/TestWidgetB3.js",
  ]);
  assert.deepEqual(targets.counterpartFiles, ["chatx/lib/javascript/mxy/chatx/WidgetB3.js"]);

  const packCalls = [];
  const ctrl = {
    state: {
      plan: {
        sprint_id: "P2.9",
        target_projects: ["tasks", "chatx"],
        priorBatchFiles: targets.priorFiles,
      },
    },
    getCurrentBatch: () => plan.batches[1],
    getWorkspaceFiles: () => workspaceFiles,
    getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }),
    getTurns: () => [{ turnNumber: 1, aborted: true, failureVerdict: { isFailed: true } }],
    bridge: {
      packFiles: async (opts) => {
        packCalls.push(opts);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: opts.packName, packed: true, bytes: 32768, sha256_12: "abcdef012345", content: "# pack\n" }],
          },
        };
      },
    },
  };

  await SprintBatchHydrator.hydrateRetryStepSpec(
    ctrl,
    { gear: "MED", prompt: "[MED]\nRetry handoff B3", fileSpecs: [] },
    { sprintId: "P2.9" }
  );
  assert.equal(packCalls.length, 1);
  assert.deepEqual(packCalls[0].files, [
    "chatx/lib/javascript/mxy/chatx/TargetB3.js",
    "chatx/tests/javascript/mxy/chatx/TestWidgetB3.js",
    "chatx/lib/javascript/mxy/chatx/WidgetB3.js",
    "tasks/lib/python/mxy/tasks/Hop1Created.py",
    "tasks/lib/python/mxy/tasks/Hop2Modified.py",
  ]);
});

test("test_hydrateBatchStepSpec_streamDropHint", async () => {
  const pfCalls = [];
  const scopeMap = new Map([["/u/1/app/chat_drops", 1]]);
  let serverIncludesDropAdv = false;
  const ctrl = {
    _consecutiveDropsByScope: scopeMap,
    pathScopeGetter: () => "/u/1/app/chat_drops",
    state: {
      consecutiveStreamDrops: 1,
      plan: { sprint_id: "SG", target_projects: ["chatx"] },
    },
    getCurrentBatch: () => ({
      id: "B8",
      gear: "MED",
      expected_files: ["chatx/lib/javascript/mxy/chatx/SprintBatchHydrator.js"],
    }),
    getWorkspaceFiles: () => [],
    getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }),
    bridge: {
      batchPreflight: async (opts) => {
        pfCalls.push(opts);
        const lines = [
          "### PRE-BATCH MECHANICAL CONTRACT (AUTO-VERIFIED BY HODO-SERVE):",
          "- chatx/lib/javascript/mxy/chatx/SprintBatchHydrator.js: 724L | mode: PATCH mandatory",
        ];
        if (serverIncludesDropAdv) {
          lines.push(
            "- Advisory: CONSECUTIVE_STREAM_DROP_MICRO_BATCH_SPLIT: 2 consecutive ERROR_STREAM cutoffs on /u/1/app/chat_drops; cap visible Mode B output <= 15 KB or emit SPRINT_UPDATE op='split_current' micro-batches."
          );
        }
        return { ok: true, data: { contract_markdown: lines.join("\n") } };
      },
    },
  };

  const basePrompt = [
    "[MED]",
    "### AUTO-SPRINT BATCH B8 (8/9): Stream Drop Hint",
    "Implement hint.",
    "",
    "### PRE-EMIT MECHANICAL GATE CHECKLIST (VERIFY BEFORE OPENING FENCE):",
    "- Keep methods <= 90L.",
  ].join("\n");

  // 1 drop -> forwards consecutive_stream_drops: 1, does NOT inject split advisory
  const oneDrop = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, {
    gear: "MED",
    prompt: basePrompt,
    fileSpecs: [],
  });
  assert.equal(pfCalls.length, 1);
  assert.equal(pfCalls[0].consecutive_stream_drops, 1);
  assert.equal(pfCalls[0].chatScope, "/u/1/app/chat_drops");
  assert.equal(oneDrop.prompt.includes("CONSECUTIVE_STREAM_DROP_MICRO_BATCH_SPLIT"), false);

  // 2 drops in scope map -> forwards 2 and injects zero-backtick <= 15 KB split advisory once
  scopeMap.set("/u/1/app/chat_drops", 2);
  const twoDrops = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, {
    gear: "MED",
    prompt: basePrompt,
    fileSpecs: [],
  });
  assert.equal(pfCalls[1].consecutive_stream_drops, 2);
  assert.equal(twoDrops.prompt.includes("<= 15 KB"), true);
  assert.equal(twoDrops.prompt.includes("ERROR_STREAM"), true);
  assert.equal(twoDrops.prompt.includes("split_current"), true);
  assert.equal(twoDrops.prompt.includes("\x60"), false);
  const advMatches = twoDrops.prompt.match(/CONSECUTIVE_STREAM_DROP_MICRO_BATCH_SPLIT/g) || [];
  assert.equal(advMatches.length, 1);
  assert.ok(
    twoDrops.prompt.indexOf("CONSECUTIVE_STREAM_DROP_MICRO_BATCH_SPLIT") <
      twoDrops.prompt.indexOf("### PRE-EMIT MECHANICAL GATE CHECKLIST")
  );

  // Server contract already containing advisory + repeat hydration stays strictly single-copy idempotent
  serverIncludesDropAdv = true;
  const fromServer = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, {
    gear: "MED",
    prompt: basePrompt,
    fileSpecs: [],
  });
  assert.equal(
    (fromServer.prompt.match(/CONSECUTIVE_STREAM_DROP_MICRO_BATCH_SPLIT/g) || []).length,
    1
  );
  const repeatPass = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, fromServer);
  assert.equal(repeatPass.prompt, fromServer.prompt);
});

test("test_hydrateRetryStepSpec_streamDropHint", async () => {
  const pfCalls = [];
  const ctrl = {
    pathScopeGetter: () => "/u/2/app/retry_scope",
    state: {
      consecutiveStreamDrops: 2,
      plan: { sprint_id: "SG", target_projects: ["chatx"] },
    },
    getCurrentBatch: () => ({
      id: "B8-retry",
      gear: "MED",
      expected_files: ["chatx/lib/javascript/mxy/chatx/Target.js"],
    }),
    getWorkspaceFiles: () => [],
    getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }),
    getTurns: () => [],
    bridge: {
      batchPreflight: async (opts) => {
        pfCalls.push(opts);
        return {
          ok: true,
          data: {
            contract_markdown: "### PRE-BATCH MECHANICAL CONTRACT:\n- Target.js: PATCH",
          },
        };
      },
    },
  };

  // Simulate a retry draft that already carries Attempt-1's PRE-BATCH MECHANICAL CONTRACT
  const retryPromptWithPriorContract = [
    "[MED]",
    "### AUTO-SPRINT BATCH B8-retry: Retry after 2nd cutoff",
    "### PRE-BATCH MECHANICAL CONTRACT (AUTO-VERIFIED BY HODO-SERVE):",
    "- Target.js: 500L | mode: PATCH mandatory",
    "",
    "### PRE-EMIT MECHANICAL GATE CHECKLIST (VERIFY BEFORE OPENING FENCE):",
    "- Keep classes <= 750L.",
    "",
    "---",
    "IMPORTANT: Response timed out last time. Please emit Batch B8-retry.",
  ].join("\n");

  const out = await SprintBatchHydrator.hydrateRetryStepSpec(
    ctrl,
    { gear: "MED", prompt: retryPromptWithPriorContract, fileSpecs: [] },
    { chatScope: "/u/2/app/retry_scope" }
  );
  assert.equal(pfCalls.length, 1);
  assert.equal(pfCalls[0].consecutive_stream_drops, 2);
  assert.equal(out.prompt.includes("<= 15 KB"), true);
  assert.equal(out.prompt.includes("/u/2/app/retry_scope"), true);
  assert.equal(out.prompt.includes("\x60"), false);
  assert.equal(
    (out.prompt.match(/CONSECUTIVE_STREAM_DROP_MICRO_BATCH_SPLIT/g) || []).length,
    1
  );

  const again = await SprintBatchHydrator.hydrateRetryStepSpec(ctrl, out, {
    chatScope: "/u/2/app/retry_scope",
  });
  assert.equal(again.prompt, out.prompt);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintBatchHydrator.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintBatchHydrator.js"),
    []
  );
});

test("test_hydrateBatchStepSpec_binaryAndReflect", async () => {
  class StrictReceiverController {
    constructor() { this._marker = "strict-ctrl"; }
    async _waitCustomStream(baseline, outboundCtx, runId) {
      const quiescenceMs = 5;
      if (this !== strictCtrl || this._marker !== "strict-ctrl") throw new TypeError("Illegal invocation");
      return { ok: true, quiescenceMs, baseline, outboundCtx, runId };
    }
  }
  const strictCtrl = new StrictReceiverController();
  const waitRes = await SprintBatchHydrator.invokeWaitStreamStep(
    strictCtrl, { baseline: { userCount: 1 }, outboundCtx: { gear: "MED" } }, 7
  );
  assert.equal(waitRes.ok, true);
  assert.equal(waitRes.runId, 7);

  const largeAudioBytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41]);
  const packCalls = [];
  let readFilesCalls = 0, rawFetchCalls = 0;
  const workspaceFiles = [
    { rel_path: "AGENTS.md", bytes: 4 * 1024, sha256_12: "111111111111" },
    { rel_path: "audio/data/chunks/chunk_01.m4a", bytes: 6 * 1024 * 1024, sha256_12: "222222222222" },
    { rel_path: "hcip/data/quotes/vendor.pdf", bytes: 2 * 1024 * 1024, sha256_12: "333333333333" },
  ];
  const batch = {
    id: "B-media", gear: "MED",
    expected_files: ["AGENTS.md", "audio/data/chunks/chunk_01.m4a", "hcip/data/quotes/vendor.pdf"],
  };
  assert.deepEqual(
    SprintBatchHydrator.collectMissingBatchFiles(batch, { ledger: { activeBaseHashes: {}, kvFiles: [] }, workspaceFiles }),
    ["AGENTS.md", "audio/data/chunks/chunk_01.m4a", "hcip/data/quotes/vendor.pdf"]
  );

  const mediaCtrl = {
    state: { plan: { sprint_id: "CORP", target_projects: ["tasks"] } },
    getCurrentBatch: () => batch,
    getWorkspaceFiles: () => workspaceFiles,
    getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }),
    bridge: {
      packFiles: async (opts) => {
        packCalls.push(opts);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [
              {
                name: opts.packName, packed: true, bytes: 4096, sha256_12: "aaaa11112222",
                content: "# METACLAW MULTI-FILE PACK\n",
                manifest_files: [{ rel_path: "AGENTS.md", bytes: 4096, sha256_12: "111111111111" }],
              },
              {
                name: "chunk_01.m4a", rel_path: "audio/data/chunks/chunk_01.m4a", mime_type: "audio/mp4",
                size_bytes: largeAudioBytes.byteLength, sha256_12: "222222222222", is_binary: true,
                raw_url: "/raw-file?rel_path=audio/data/chunks/chunk_01.m4a",
              },
            ],
          },
        };
      },
      fetchRawFile: async () => { rawFetchCalls += 1; return { ok: true }; },
      readFiles: async () => { readFilesCalls += 1; return { ok: true, data: {} }; },
    },
  };
  const hydrated = await SprintBatchHydrator.hydrateBatchStepSpec(mediaCtrl, {
    gear: "MED", prompt: "[MED]\nTranscribe chunk_01.m4a", fileSpecs: [],
  });
  assert.equal(packCalls.length, 1);
  assert.equal(rawFetchCalls, 0);
  assert.equal(readFilesCalls, 0);
  assert.equal(hydrated.fileSpecs.length, 2);
  assert.equal(hydrated.fileSpecs[1].is_binary, true);
  assert.equal(hydrated.fileSpecs[1].raw_url, "/raw-file?rel_path=audio/data/chunks/chunk_01.m4a");
  assert.equal("content" in hydrated.fileSpecs[1], false);
  assert.equal("file" in hydrated.fileSpecs[1], false);
});

test("test_hydrateBatchStepSpec_corpusWaveInputs", async () => {
  const { installBackgroundListeners } = await import("../../../../ext/background.js");
  const bgOut = installBackgroundListeners(
    { tabs: { onRemoved: { addListener() {} } }, runtime: { id: "gemx", onMessage: { addListener() {} } } },
    { enableComposerRelay: false, enableQuotaMonitor: false }
  );
  assert.equal(typeof bgOut.composerRelay.executeSprintHandoffFn, "function");

  const rawRoutes = [], packCalls = [], uploaded = [];
  const plan = {
    sprint_id: "AX-W2", kind: "corpus", data_only: true, target_projects: ["audio"],
    batches: [
      { id: "b1", gear: "HIGH", expected_files: ["audio/data/m1/p1.md"], input_files: [{ name: "part01.m4a", rel_path: "audio/data/m1/part01.m4a", is_binary: true, size_bytes: 7300000, duration_sec: 1800 }, "audio/data/m1/notes.md"], prompt: "Transcribe p1" },
      { id: "b2", gear: "MED", expected_files: ["audio/data/m1/p2.md"], input_files: [{ name: "part02.m4a", rel_path: "audio/data/m1/part02.m4a", is_binary: true, size_bytes: 7300000, duration_sec: 1800 }], prompt: "Transcribe p2" },
    ],
  };
  let curBatch = plan.batches[0], ledger = { activeBaseHashes: {}, kvFiles: [] }, turns = [];
  const ctrl = {
    state: { plan },
    getCurrentBatch: () => curBatch, getWorkspaceFiles: () => [], getLedger: () => ledger, getTurns: () => turns,
    injector: { recordUploadedFile: (r) => uploaded.push(r) },
    bridge: {
      packFiles: async (opts) => { packCalls.push(opts.files); return { ok: true, data: { file_specs: [{ name: opts.packName, encoding: "utf-8", content: "# notes\n", manifest_files: opts.files.map((f) => ({ rel_path: f })) }] } }; },
      fetchRawFile: async (route) => { rawRoutes.push(route); return { ok: true }; },
    },
  };
  const b1Out = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "HIGH", prompt: "[HIGH]\nTranscribe p1", fileSpecs: [] });
  assert.equal(b1Out.fileSpecs.length, 2);
  assert.deepEqual(packCalls, [["audio/data/m1/notes.md"]]);
  assert.deepEqual(rawRoutes, []);
  assert.equal(b1Out.fileSpecs[1].raw_url, "/raw-file?rel_path=audio/data/m1/part01.m4a");
  assert.equal(uploaded.find((u) => u.rel_path === "audio/data/m1/part01.m4a")?.duration_sec, 1800);

  curBatch = plan.batches[1];
  ledger = { activeBaseHashes: {}, kvFiles: [{ rel_path: "audio/data/m1/part01.m4a", name: "part01.m4a", turnNumber: 1 }] };
  const staleCarry = [{ name: "part01.m4a", rel_path: "audio/data/m1/part01.m4a", is_binary: true }];
  const b2Out = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nTranscribe p2", fileSpecs: staleCarry });
  assert.equal(b2Out.fileSpecs.length, 1);
  assert.equal(b2Out.fileSpecs[0].rel_path, "audio/data/m1/part02.m4a");
  const b2Json = JSON.parse(JSON.stringify(b2Out.fileSpecs[0]));
  assert.equal(b2Json.is_binary, true);
  assert.equal(b2Json.raw_url, "/raw-file?rel_path=audio/data/m1/part02.m4a");
  assert.equal("content" in b2Json, false);

  turns = [{ turnNumber: 1, isStreaming: false }, { turnNumber: 2, isStreaming: false, aborted: true, failureVerdict: { isFailed: true } }];
  ledger.kvFiles.push({ rel_path: "audio/data/m1/part02.m4a", name: "part02.m4a", turnNumber: 2 });
  const b2Retry = await SprintBatchHydrator.hydrateRetryStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nRetry p2", fileSpecs: [] });
  assert.equal(b2Retry.fileSpecs.length, 1);
  assert.equal(b2Retry.fileSpecs[0].rel_path, "audio/data/m1/part02.m4a");
  assert.equal(uploaded.length, 4);
  assert.equal(uploaded[3].durationSec, 1800);
});

test("test_hydrateBatchStepSpec_lazyDownstreamHeadroom", async () => {
  const sep = "=".repeat(56), packCalls = [];
  const wsFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/DownstreamB3.js", bytes: 18432, lines: 420, sha256_12: "333333333333" },
    { rel_path: "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js", bytes: 22174, lines: 452, sha256_12: "444444444444" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/FrozenMonolith.js", bytes: 102400, lines: 1344, sha256_12: "555555555555" },
  ];
  const batchB3 = {
    id: "B3", gear: "MED",
    expected_files: ["chatx/lib/javascript/mxy/chatx/DownstreamB3.js", "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js", "chatx/lib/javascript/mxy/chatx/FrozenMonolith.js"],
    prompt: "Patch DownstreamB3 and syncState in FrozenMonolith.js.",
  };
  const ctrl = {
    state: { plan: { sprint_id: "SP-OPT", target_projects: ["chatx"] } },
    getCurrentBatch: () => batchB3, getWorkspaceFiles: () => wsFiles,
    getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }),
    bridge: {
      batchPreflight: async () => ({
        ok: true,
        data: {
          files: [
            { rel_path: "chatx/lib/javascript/mxy/chatx/DownstreamB3.js", exists: true, lines: 420, bytes: 18432 },
            { rel_path: "chatx/lib/javascript/mxy/chatx/FrozenMonolith.js", exists: true, lines: 1344, bytes: 102400, patchable_symbols: ["__imports__", "FrozenMonolith.syncState"] },
          ],
          contract_markdown: "### PRE-BATCH MECHANICAL CONTRACT:\n- DownstreamB3.js: 420L",
        },
      }),
      packFiles: async (opts) => {
        packCalls.push(opts.files.slice());
        const rawPack = [sep, "FILE: chatx/lib/javascript/mxy/chatx/DownstreamB3.js (420 lines, 18,432 bytes)", sep, "export class DownstreamB3 {}"].join("\n");
        return { ok: true, data: { packed: true, file_specs: [{ name: opts.packName, packed: true, bytes: rawPack.length, content: rawPack }] } };
      },
      readFiles: async () => ({
        ok: true,
        data: { formatted_reply: "#### chatx/lib/javascript/mxy/chatx/FrozenMonolith.js#FrozenMonolith.syncState (lines 80-95, 16 lines, 480 bytes, file_sha256:555555555555)\nbody" },
      }),
    },
  };
  const out = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nPatch DownstreamB3 and syncState in FrozenMonolith.js.", fileSpecs: [] });
  assert.deepEqual(packCalls, [["chatx/lib/javascript/mxy/chatx/DownstreamB3.js"]]);
  assert.match(out.fileSpecs[0].content, /\[OO-HEADROOM: 420 \/ 750L \(\+330 max net lines\)\]/);
  assert.match(out.prompt, /\[OO-HEADROOM: 1344 \/ 750L \(\+0 max net lines -- FROZEN MONOLITH\)\]/);
});

test("test_hydrateBatchStepSpec_slicePlanner", async () => {
  const sep = "=".repeat(56);
  const packCalls = [], readCalls = [];
  const wsFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/Over60kTarget.js", bytes: 65536, lines: 920, sha256_12: "111122223333" },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestOver60kTarget.js", bytes: 4096, lines: 95, sha256_12: "444455556666" },
    { rel_path: "chatx/tests/javascript/mxy/chatx/Over60kTestHarness.js", bytes: 3072, lines: 70, sha256_12: "777788889999" },
  ];
  const batch = {
    id: "b5", gear: "MED",
    expected_files: [".gitignore", "chatx/project.json", "chatx/lib/javascript/mxy/chatx/Over60kTarget.js", "chatx/tests/javascript/mxy/chatx/TestOver60kTarget.js"],
    prompt: "Update MAX_QUOTA and syncQuota in Over60kTarget.js.",
  };
  const ctrl = {
    state: { plan: { sprint_id: "SP-B5", target_projects: ["chatx"] } },
    getCurrentBatch: () => batch,
    getWorkspaceFiles: () => wsFiles,
    getLedger: () => ({ activeBaseHashes: { ".gitignore": "aaaa00001111", "chatx/project.json": "bbbb00002222" }, kvFiles: [] }),
    bridge: {
      batchPreflight: async () => ({
        ok: true,
        data: {
          files: [
            { rel_path: ".gitignore", exists: true, lines: 25, bytes: 512 },
            { rel_path: "chatx/project.json", exists: true, lines: 18, bytes: 420 },
            { rel_path: "chatx/lib/javascript/mxy/chatx/Over60kTarget.js", exists: true, lines: 920, bytes: 65536, patchable_symbols: ["Over60kTarget", "Over60kTarget.MAX_QUOTA", "Over60kTarget.syncQuota", "Over60kTarget.other"] },
          ],
        },
      }),
      packFiles: async (opts) => {
        packCalls.push(opts.files.slice());
        const content = opts.files.includes("chatx/tests/javascript/mxy/chatx/TestOver60kTarget.js")
          ? `${sep}\nFILE: chatx/tests/javascript/mxy/chatx/TestOver60kTarget.js (95 lines, 4,096 bytes)\n${sep}\nimport { boot } from "./Over60kTestHarness.js";\n`
          : `${sep}\nFILE: chatx/tests/javascript/mxy/chatx/Over60kTestHarness.js (70 lines, 3,072 bytes)\n${sep}\nexport function boot() {}\n`;
        return { ok: true, data: { packed: true, file_specs: [{ name: opts.packName, packed: true, bytes: content.length, content, manifest_files: opts.files.map((f) => ({ rel_path: f, bytes: 512 })) }] } };
      },
      readFiles: async (opts) => {
        readCalls.push(opts.files.slice());
        return { ok: true, data: { formatted_reply: "#### chatx/lib/javascript/mxy/chatx/Over60kTarget.js#Over60kTarget.syncQuota\nbody" } };
      },
    },
  };
  const out = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nRun b5", fileSpecs: [] });
  assert.deepEqual(packCalls[0], [".gitignore", "chatx/project.json", "chatx/tests/javascript/mxy/chatx/TestOver60kTarget.js"]);
  assert.deepEqual(packCalls[1], ["chatx/tests/javascript/mxy/chatx/Over60kTestHarness.js"]);
  assert.deepEqual(readCalls[0], [
    "chatx/lib/javascript/mxy/chatx/Over60kTarget.js#__imports__",
    "chatx/lib/javascript/mxy/chatx/Over60kTarget.js#Over60kTarget.MAX_QUOTA",
    "chatx/lib/javascript/mxy/chatx/Over60kTarget.js#Over60kTarget.syncQuota",
  ]);
  assert.equal(out.fileSpecs.length, 2);
});

test("test_hydrateBatchStepSpec_neonAnd2Strike", async () => {
  let curBatch = { id: "b1-sm", gear: "HIGH", expected_files: ["chatx/lib/Sm.js"], prompt: "State machine" };
  const st = { plan: { sprint_id: "SP-NEON", kind: "impl", tier: "standard", target_projects: ["chatx"] }, activeModel: "4 Neon", neonQuotaExhausted: false, testRepairAttempts: 0, syntaxRepairAttempts: 0 };
  const ctrl = { state: st, getCurrentBatch: () => curBatch, getWorkspaceFiles: () => [], getLedger: () => ({ activeBaseHashes: {}, kvFiles: [] }), bridge: {} };
  const highOut = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "HIGH", prompt: "[HIGH]\nState machine", fileSpecs: [] });
  assert.equal(highOut.tier, "standard");
  assert.equal(highOut.model, "4 Neon");
  assert.equal(highOut.gear, "HIGH");
  curBatch = { id: "b2-code", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Implement A" };
  const medOut = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nImplement A", fileSpecs: [] });
  assert.equal(medOut.tier, "mechanical");
  assert.equal(medOut.model, "4 Neon");
  assert.equal(medOut.gear, "MED");
  st.testRepairAttempts = 1;
  const strike1 = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nFix 1", fileSpecs: [] });
  assert.equal(strike1.model, "4 Neon");
  st.syntaxRepairAttempts = 1;
  const strike2 = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nFix 2", fileSpecs: [] });
  assert.equal(strike2.tier, "frontier");
  assert.equal(strike2.model, "4 Carbon");
  assert.equal(strike2.gear, "HIGH");
  assert.equal(strike2.escalated, true);
  assert.match(strike2.prompt, /^\[HIGH\]\nFix 2$/);
  Object.assign(st, { testRepairAttempts: 0, syntaxRepairAttempts: 0, neonQuotaExhausted: true });
  const lockedOut = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nLocked", fileSpecs: [] });
  assert.equal(lockedOut.tier, "frontier");
  assert.equal(lockedOut.model, "4 Carbon");
  assert.equal(lockedOut.fallbackApplied, true);
});

test("test_hydrateBatchStepSpec_monolith", async () => {
  const pfCalls = [], packCalls = [], readCalls = [];
  const monoRel = "chatx/lib/javascript/mxy/chatx/CompactMonolith.js";
  const batch = {
    id: "B2",
    title: "Update CompactMonolith.syncModel",
    gear: "HIGH",
    expected_files: [monoRel],
    prompt: "Patch CompactMonolith.syncModel and test('uses neon').",
  };
  const ctrl = {
    state: { plan: { sprint_id: "HM43", target_projects: ["chatx"] } },
    getCurrentBatch: () => batch,
    getWorkspaceFiles: () => [{ rel_path: monoRel, bytes: 32 * 1024, lines: 780, sha256_12: "111111111111" }],
    getLedger: () => ({ activeBaseHashes: { "AGENTS.md": "aaaaaaaaaaaa" }, kvFiles: [] }),
    bridge: {
      batchPreflight: async (opts) => {
        pfCalls.push(opts);
        return {
          ok: true,
          data: {
            files: [{ rel_path: monoRel, exists: true, bytes: 32 * 1024, lines: 780 }],
            monolith_slice_specs: [`${monoRel}#__imports__`, `${monoRel}#CompactMonolith.syncModel`],
            monolith_slices: [{ spec: `${monoRel}#CompactMonolith.syncModel`, bytes: 1800 }],
          },
        };
      },
      packFiles: async (opts) => { packCalls.push(opts); return { ok: true, data: { file_specs: [] } }; },
      readFiles: async (opts) => {
        readCalls.push(opts.files.slice());
        return { ok: true, data: { formatted_reply: `#### ${monoRel}#CompactMonolith.syncModel\nbody` } };
      },
    },
  };
  const out = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "HIGH", prompt: "[HIGH]\nRun B2", fileSpecs: [] });
  assert.equal(pfCalls[0].title, "Update CompactMonolith.syncModel");
  assert.equal(pfCalls[0].prompt, batch.prompt);
  assert.deepEqual(pfCalls[0].active_kv_files, ["AGENTS.md"]);
  assert.equal(packCalls.length, 0);
  assert.deepEqual(readCalls, [[`${monoRel}#__imports__`, `${monoRel}#CompactMonolith.syncModel`]]);
  assert.match(out.prompt, /CompactMonolith\.syncModel/);
});

test("test_hydrateBatchStepSpec_readonly", async () => {
  const packCalls = [];
  const srcRel = "tasks/lib/python/mxy/tasks/ExtractSource.py";
  const kvRel = "tasks/lib/python/mxy/tasks/AlreadyInKv.py";
  const batch = {
    id: "B2r",
    gear: "MED",
    expected_files: ["tasks/lib/python/mxy/tasks/TargetEdit.py"],
    prompt: `Extract parser from ${srcRel} while ignoring ${kvRel}.`,
  };
  const ctrl = {
    state: { plan: { sprint_id: "HM43", target_projects: ["tasks"] } },
    getCurrentBatch: () => batch,
    getWorkspaceFiles: () => [
      { rel_path: "tasks/lib/python/mxy/tasks/TargetEdit.py", bytes: 4 * 1024, lines: 90 },
      { rel_path: srcRel, bytes: 18 * 1024, lines: 320 },
      { rel_path: kvRel, bytes: 4 * 1024, lines: 80 },
    ],
    getLedger: () => ({ activeBaseHashes: { [kvRel]: "bbbbbbbbbbbb" }, kvFiles: [] }),
    bridge: {
      batchPreflight: async () => ({
        ok: true,
        data: {
          files: [{ rel_path: "tasks/lib/python/mxy/tasks/TargetEdit.py", exists: true, bytes: 4 * 1024, lines: 90 }],
          readonly_input_files: [srcRel],
          readonly_input_entries: [{ rel_path: srcRel, bytes: 18 * 1024, lines: 320 }],
        },
      }),
      packFiles: async (opts) => {
        packCalls.push(opts.files.slice());
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: opts.packName, packed: true, bytes: 4096, content: "# pack\n", manifest_files: opts.files.map((f) => ({ rel_path: f, bytes: 1024 })) }],
          },
        };
      },
    },
  };
  const out = await SprintBatchHydrator.hydrateBatchStepSpec(ctrl, { gear: "MED", prompt: "[MED]\nRun B2r", fileSpecs: [] });
  assert.deepEqual(packCalls, [["tasks/lib/python/mxy/tasks/TargetEdit.py"], [srcRel]]);
  assert.equal(out.fileSpecs.length, 2);
  assert.equal(out.fileSpecs[1].read_only, true);
});
