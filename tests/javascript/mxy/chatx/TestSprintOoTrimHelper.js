import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintExecutionGatekeeper } from "../../../../lib/javascript/mxy/chatx/SprintExecutionGatekeeper.js";
import { SprintOoTrimHelper } from "../../../../lib/javascript/mxy/chatx/SprintOoTrimHelper.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_evaluatePostIngestOoTrim_hydratesOneFile", async () => {
  const packCalls = [];
  const runCalls = [];
  const ctrl = new SprintController({
    tabId: 88,
    pathScope: "/app/chat-oo-trim",
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    sleepFn: async () => {},
    bridge: {
      packFiles: async (opts) => {
        packCalls.push(opts.files.slice());
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [
              {
                name: opts.packName,
                content: "# METACLAW MULTI-FILE PACK\n",
                manifest_files: [{ rel_path: opts.files[0], lines: 790, bytes: 28000, sha256_12: "aabbccddeeff" }],
              },
            ],
          },
        };
      },
      batchPreflight: async ({ files }) => ({
        ok: true,
        data: { contract_markdown: `- ${files[0]}: 790L [OO-HEADROOM: 790 / 750L]` },
      }),
      runTests: async (opts) => {
        runCalls.push(opts);
        return {
          ok: true,
          data: { test_result: { ran: true, ok: true, project_results: { tasks: { ok: true } } } },
        };
      },
      sprintLedger: async () => ({ ok: true, data: {} }),
    },
  });

  ctrl.state.plan = {
    sprint_id: "SP-OOTRIM",
    title: "OO Trim Sprint",
    target_projects: ["tasks"],
    currentBatchIndex: 0,
    batches: [
      {
        id: "B1",
        title: "Build Heavy",
        gear: "HIGH",
        expected_files: [
          "tasks/lib/python/mxy/tasks/HeavySvc.py",
          "tasks/lib/python/mxy/tasks/OtherClean.py",
          "tasks/tests/python/mxy/tasks/TestHeavySvc.py",
        ],
        run_tests: true,
        prompt: "Build HeavySvc",
      },
    ],
  };

  const ingestData = {
    counts: { FILE: 3 },
    written_files: [
      "tasks/lib/python/mxy/tasks/HeavySvc.py",
      "tasks/lib/python/mxy/tasks/OtherClean.py",
      "tasks/tests/python/mxy/tasks/TestHeavySvc.py",
    ],
    oo_debt_items: [
      {
        rel_path: "tasks/lib/python/mxy/tasks/HeavySvc.py",
        file_lines: 790,
        line_ceiling: 750,
        excess_lines: 40,
        codes: ["CLASS_LINE_CEILING_EXCEEDED"],
        test_mirror_rel: "tasks/tests/python/mxy/tasks/TestHeavySvc.py",
        violations: [{ code: "CLASS_LINE_CEILING_EXCEEDED", line: 1, message: "HeavySvc is 790L (max 750L)." }],
      },
    ],
  };

  assert.equal(SprintExecutionGatekeeper._verifyRepairPromotionOrPause(ctrl, ingestData, []).ok, true);
  const step1 = await ctrl._continueAfterVerifiedIngest(null, ingestData);
  assert.equal(step1?.type, "SEND_OUTBOUND");
  assert.equal(step1.outboundKind, "oo_trim");
  assert.equal(ctrl.state.inOoTrim, true);
  assert.deepEqual(packCalls, [["tasks/lib/python/mxy/tasks/HeavySvc.py"]]);
  assert.equal(step1.prompt.includes("\x60"), false);
  assert.equal(step1.prompt.includes("OtherClean.py"), false);
  assert.ok(step1.prompt.includes("HeavySvc.py"));

  const hydrated = await SprintExecutionGatekeeper._hydrateOutboundStepIfNeeded(ctrl, step1);
  assert.deepEqual(packCalls, [["tasks/lib/python/mxy/tasks/HeavySvc.py"]]);
  assert.equal(hydrated.fileSpecs.length, 1);

  const authOk = SprintExecutionGatekeeper._authorizeRepairWriteTargets(ctrl, [
    {
      patchPaths: ["tasks/lib/python/mxy/tasks/HeavySvc.py"],
      filePaths: [
        "tasks/lib/python/mxy/tasks/HeavyHelper.py",
        "tasks/tests/python/mxy/tasks/TestHeavyHelper.py",
      ],
    },
  ]);
  assert.equal(authOk.ok, true);

  const trimIngest = {
    counts: { PATCH: 1, FILE: 2 },
    written_files: [
      "tasks/lib/python/mxy/tasks/HeavySvc.py",
      "tasks/lib/python/mxy/tasks/HeavyHelper.py",
      "tasks/tests/python/mxy/tasks/TestHeavyHelper.py",
    ],
    oo_debt_items: [],
  };
  assert.equal(SprintExecutionGatekeeper._verifyRepairPromotionOrPause(ctrl, trimIngest, []).ok, true);
  assert.equal(ctrl.state.inOoTrim, false);

  const step2 = await ctrl._continueAfterVerifiedIngest(null, trimIngest);
  assert.deepEqual(step2, { type: "RUN_BATCH_TESTS" });

  ctrl._advanceAfterBatchPassed = async () => null;
  await ctrl._runCurrentBatchTestsStep();
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0].skipOoGranularity, true);
  assert.ok(runCalls[0].changedFiles.includes("tasks/lib/python/mxy/tasks/HeavyHelper.py"));
  assert.ok(runCalls[0].changedFiles.includes("tasks/tests/python/mxy/tasks/TestHeavyHelper.py"));

  ctrl.completeManualActionsGate = async () => {};
  await SprintExecutionGatekeeper.runStage4FinalAllGate(ctrl);
  assert.equal(runCalls.length, 2);
  assert.equal(runCalls[1].skipOoGranularity, false);
});

test("test_validateOoTrimWriteTargets_siblingCap", () => {
  const ctrl = {
    state: {
      inOoTrim: true,
      ooTrimTargetRel: "chatx/lib/javascript/mxy/chatx/BigController.js",
      authorizedOoTrimFiles: [],
    },
    getCurrentBatch: () => ({ expected_files: ["chatx/lib/javascript/mxy/chatx/BigController.js"] }),
  };

  const inPlaceSplit = SprintOoTrimHelper.validateOoTrimWriteTargets(ctrl, [
    { patchPaths: ["chatx/lib/javascript/mxy/chatx/BigController.js"] },
  ]);
  assert.equal(inPlaceSplit.ok, true);

  const missingTest = SprintOoTrimHelper.validateOoTrimWriteTargets(ctrl, [
    {
      patchPaths: ["chatx/lib/javascript/mxy/chatx/BigController.js"],
      filePaths: ["chatx/lib/javascript/mxy/chatx/BigHelper.js"],
    },
  ]);
  assert.equal(missingTest.ok, false);
  assert.match(missingTest.error, /TestBigHelper\.js/);

  const twoSiblings = SprintOoTrimHelper.validateOoTrimWriteTargets(ctrl, [
    {
      patchPaths: ["chatx/lib/javascript/mxy/chatx/BigController.js"],
      filePaths: [
        "chatx/lib/javascript/mxy/chatx/HelperOne.js",
        "chatx/lib/javascript/mxy/chatx/HelperTwo.js",
        "chatx/tests/javascript/mxy/chatx/TestHelperOne.js",
        "chatx/tests/javascript/mxy/chatx/TestHelperTwo.js",
      ],
    },
  ]);
  assert.equal(twoSiblings.ok, false);
  assert.match(twoSiblings.error, /max 1 allowed/);

  const wrongProj = SprintOoTrimHelper.validateOoTrimWriteTargets(ctrl, [
    {
      filePaths: [
        "tasks/lib/python/mxy/tasks/Foreign.py",
        "tasks/tests/python/mxy/tasks/TestForeign.py",
      ],
    },
  ]);
  assert.equal(wrongProj.ok, false);
});

test("test_checkPreRepairContextGate_turn24Handoff", async () => {
  let spawned = 0;
  let effTokens = 220000;
  const applied = new Set();
  const drainedPayloads = [];
  const turns = [
    {
      turnNumber: 24,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "oo-pre-drain-24",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["PATCH"],
          patchPaths: ["chatx/lib/TrimTarget.js"],
          rawText: "[PATCH:chatx/lib/TrimTarget.js]\n@@ replace A.b\nb(){}\n[/PATCH:chatx/lib/TrimTarget.js]",
        },
      ],
    },
  ];
  const ctrl = {
    appliedBlockIds: applied,
    state: {
      plan: {
        sprint_id: "SP-T24",
        autonomy_mode: "yolo",
        batches: [{ id: "B1", expected_files: ["chatx/lib/TrimTarget.js"] }],
      },
      manifestTurnNumber: 1,
      batchStartTurnNumber: 20,
      lastProcessedTurnNumber: 23,
      turnWatermark: 24,
      verifiedBatchFiles: [],
    },
    _hasBlockApplied: (id) => applied.has(id),
    getTurns: () => turns,
    getCurrentBatch: () => ctrl.state.plan.batches[0],
    getLedger: () => ({ turnCount: 3, effectiveContextTokens: effTokens, compactedDetected: false }),
    bridge: {
      async ingestCapture(raw) {
        drainedPayloads.push(raw);
        return {
          ok: true,
          status: 200,
          data: { counts: { PATCH: 1 }, written_files: ["chatx/lib/TrimTarget.js"] },
        };
      },
    },
    spawnFreshChatAndContinue: async () => {
      spawned += 1;
      return { ok: true, tabId: 404 };
    },
  };

  // 1. Clean batch boundary at Turn 24 drains settled Mode B block first and rotates
  const cleanBoundary = await SprintOoTrimHelper.checkPreRepairContextGate(ctrl, {
    prefixNote: "Batch boundary gate",
    outboundKind: "batch_step",
  });
  assert.equal(drainedPayloads.length, 1);
  assert.deepEqual(ctrl.state.verifiedBatchFiles, ["chatx/lib/TrimTarget.js"]);
  assert.equal(cleanBoundary.gated, true);
  assert.equal(cleanBoundary.handedOff, true);
  assert.equal(spawned, 1);

  // 2. Active OO-Trim / repair at Turn 24..27 with <650k GREEN KV-intact grants intra-batch lease
  const leasedTrim = await SprintOoTrimHelper.checkPreRepairContextGate(ctrl, {
    prefixNote: "OO-Trim lease",
    outboundKind: "oo_trim",
  });
  assert.equal(leasedTrim.gated, false);
  assert.equal(leasedTrim.handedOff, false);
  assert.equal(leasedTrim.leaseGranted, true);
  assert.equal(ctrl.state.rotateAfterBatchPass, true);
  assert.equal(spawned, 1);

  // 3. Context >= 650k tokens during OO-Trim revokes lease and rotates
  effTokens = 665000;
  const overGreen = await SprintOoTrimHelper.checkPreRepairContextGate(ctrl, {
    prefixNote: "OO-Trim over 650k",
    outboundKind: "oo_trim",
  });
  assert.equal(overGreen.gated, true);
  assert.equal(overGreen.handedOff, true);
  assert.equal(spawned, 2);

  // 4. Turn >= 28 cap under GREEN context rotates
  effTokens = 240000;
  ctrl.state.turnWatermark = 28;
  const capped28 = await SprintOoTrimHelper.checkPreRepairContextGate(ctrl, {
    prefixNote: "OO-Trim Turn 28 cap",
    outboundKind: "oo_trim",
  });
  assert.equal(capped28.gated, true);
  assert.equal(capped28.handedOff, true);
  assert.equal(spawned, 3);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintOoTrimHelper.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "SprintOoTrimHelper.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(srcText, "SprintOoTrimHelper.js")[violKey], []);
});
