import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QuarantineRepairController } from "../../../../lib/javascript/mxy/chatx/QuarantineRepairController.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_extractDiagnosticMetrics_and_sig", () => {
  const block = {
    blockId: "q-422",
    patchPaths: ["chatx/lib/javascript/mxy/chatx/SprintController.js"],
  };
  const metrics1 = QuarantineRepairController.extractDiagnosticMetrics(
    {
      quarantineErrors: [
        {
          jump_path: "tasks/data/.quarantine/gemx_77/files/tasks/lib/python/mxy/tasks/BigSvc.py",
          line: 1,
          message: "OoGranularityVerifier: BigSvc has 784 lines (max 750 lines); extract collaborator.",
        },
        {
          rel_path: "tasks/lib/python/mxy/tasks/BigSvc.py",
          line: 92,
          message: "Method BigSvc.run_all has 126 physical lines (ceiling: 110).",
        },
      ],
    },
    block
  );
  assert.equal(metrics1.errorCount, 2);
  assert.equal(metrics1.excessLines, 50);
  assert.deepEqual(metrics1.targetPaths, [
    "tasks/lib/python/mxy/tasks/BigSvc.py",
    "chatx/lib/javascript/mxy/chatx/SprintController.js",
  ]);

  const metricsSameOtherRun = QuarantineRepairController.extractDiagnosticMetrics(
    {
      quarantineErrors: [
        {
          jump_path: "tasks/data/.quarantine/gemx_999/files/tasks/lib/python/mxy/tasks/BigSvc.py",
          line: 1,
          message: "OoGranularityVerifier: BigSvc has 784 lines (max 750 lines); extract collaborator.",
        },
        {
          jump_path: "tasks/data/.quarantine/gemx_999/files/tasks/lib/python/mxy/tasks/BigSvc.py",
          line: 92,
          message: "Method BigSvc.run_all has 126 physical lines (ceiling: 110).",
        },
      ],
    },
    block
  );
  assert.equal(metrics1.errorSignature, metricsSameOtherRun.errorSignature);
});

test("test_resolveRepairGear_and_emacsSuppress", () => {
  assert.equal(QuarantineRepairController.MAX_YOLO_AUTO_REPAIR_ATTEMPTS, 3);
  assert.equal(QuarantineRepairController.MAX_YOLO_MONOTONIC_ATTEMPTS, 3);
  assert.equal(QuarantineRepairController.resolveRepairGear(1, "MED"), "MED");
  assert.equal(QuarantineRepairController.resolveRepairGear(2, "MED"), "HIGH");
  assert.equal(QuarantineRepairController.resolveRepairGear(3, "MED"), "HIGH");
  assert.equal(QuarantineRepairController.resolveRepairGear(2, "LOW"), "HIGH");
  assert.equal(QuarantineRepairController.resolveRepairGear(1, "HIGH"), "HIGH");
  assert.equal(QuarantineRepairController.resolveRepairGear(2, "XHIGH"), "XHIGH");

  assert.equal(
    QuarantineRepairController.shouldSuppressEmacsPause({ autonomyMode: "yolo", attempt: 1 }),
    true
  );
  assert.equal(
    QuarantineRepairController.shouldSuppressEmacsPause({ autonomyMode: "yolo", attempt: 3 }),
    true
  );
  assert.equal(
    QuarantineRepairController.shouldSuppressEmacsPause({
      autonomyMode: "yolo",
      attempt: 2,
      duplicateSignature: true,
    }),
    false
  );
  assert.equal(
    QuarantineRepairController.shouldSuppressEmacsPause({ autonomyMode: "yolo", attempt: 4 }),
    false
  );
  assert.equal(
    QuarantineRepairController.shouldSuppressEmacsPause({ autonomyMode: "manual", attempt: 1 }),
    false
  );
});

test("test_evaluateYoloRepairDecision_threeRound", () => {
  const sig1 = "chatx/lib/A.js:10:Missing 1-line JSDoc on alpha";
  const sig2 = "chatx/lib/A.js:44:Missing 1-line JSDoc on beta";
  const sig3 = "chatx/lib/A.js:88:Method gamma has 114 physical lines (ceiling: 110)";
  const sig4 = "chatx/lib/A.js:90:Unexpected helper call";

  const round1 = QuarantineRepairController.evaluateYoloRepairDecision({
    attempt: 1,
    currentMetrics: { errorCount: 1, excessLines: 0, errorSignature: sig1 },
    autonomyMode: "yolo",
    baseGear: "MED",
    batchId: "b7",
  });
  assert.equal(round1.allowAutoSend, true);
  assert.equal(round1.repairGear, "MED");
  assert.equal(round1.escalatedGear, false);
  assert.equal(round1.suppressEmacsPause, true);
  assert.equal(round1.effectiveMaxAttempts, 3);

  // Attempt 2 has same errorCount (1->1, non-monotonic) but a DISTINCT signature -> allowed & escalated to HIGH
  const round2Distinct = QuarantineRepairController.evaluateYoloRepairDecision({
    attempt: 2,
    baselineMetrics: { errorCount: 1, excessLines: 0, errorSignature: sig1 },
    currentMetrics: { errorCount: 1, excessLines: 0, errorSignature: sig2 },
    previousSignatures: [sig1],
    autonomyMode: "yolo",
    baseGear: "MED",
    batchId: "b7",
  });
  assert.equal(round2Distinct.allowAutoSend, true);
  assert.equal(round2Distinct.pauseAndStage, false);
  assert.equal(round2Distinct.repairGear, "HIGH");
  assert.equal(round2Distinct.escalatedGear, true);
  assert.equal(round2Distinct.suppressEmacsPause, true);

  // Attempt 3 has HIGHER excessLines (0->4) but DISTINCT signature -> allowed as 3rd automatic repair turn in HIGH
  const round3Distinct = QuarantineRepairController.evaluateYoloRepairDecision({
    attempt: 3,
    baselineMetrics: { errorCount: 1, excessLines: 0, errorSignature: sig2 },
    currentMetrics: { errorCount: 1, excessLines: 4, errorSignature: sig3 },
    previousSignatures: [sig1, sig2],
    autonomyMode: "yolo",
    baseGear: "MED",
    batchId: "b7",
  });
  assert.equal(round3Distinct.allowAutoSend, true);
  assert.equal(round3Distinct.repairGear, "HIGH");
  assert.equal(round3Distinct.suppressEmacsPause, true);

  // Duplicate identical error signature (matching Round 1 even on Attempt 3) -> halts early
  const dupHalt = QuarantineRepairController.evaluateYoloRepairDecision({
    attempt: 3,
    baselineMetrics: { errorCount: 1, excessLines: 0, errorSignature: sig2 },
    currentMetrics: { errorCount: 1, excessLines: 0, errorSignature: sig1 },
    previousSignatures: [sig1, sig2],
    autonomyMode: "yolo",
    baseGear: "MED",
    batchId: "b7",
  });
  assert.equal(dupHalt.allowAutoSend, false);
  assert.equal(dupHalt.pauseAndStage, true);
  assert.equal(dupHalt.duplicateSignature, true);
  assert.equal(dupHalt.suppressEmacsPause, false);
  assert.equal(dupHalt.reason, "duplicate_error_signature");

  // Attempt 4 (> 3 cap) pauses and allows Fix in Emacs / manual edit
  const round4Cap = QuarantineRepairController.evaluateYoloRepairDecision({
    attempt: 4,
    baselineMetrics: { errorCount: 1, excessLines: 4, errorSignature: sig3 },
    currentMetrics: { errorCount: 1, excessLines: 1, errorSignature: sig4 },
    previousSignatures: [sig1, sig2, sig3],
    autonomyMode: "yolo",
    baseGear: "MED",
    batchId: "b7",
  });
  assert.equal(round4Cap.allowAutoSend, false);
  assert.equal(round4Cap.pauseAndStage, true);
  assert.equal(round4Cap.suppressEmacsPause, false);
  assert.equal(round4Cap.reason, "max_attempts_reached");
});

test("test_handleSprintIngestFailure_yolo3Round", async () => {
  class FakeCtrl {
    static STATUS = {
      PAUSED: "PAUSED",
      PAUSED_CONFLICT: "PAUSED_CONFLICT",
      PAUSED_HIGH_RISK: "PAUSED_HIGH_RISK",
      PAUSED_QUARANTINE: "PAUSED_QUARANTINE",
      HALTED_MAX_DEBUG: "HALTED_MAX_DEBUG",
    };
    constructor() {
      this.maxRepairAttempts = 1;
      this.blockUpdates = [];
      this.preflightGears = [];
      this.stagedPayloads = [];
      this.state = {
        plan: { autonomy_mode: "yolo" },
        status: "STREAMING",
        statusDetail: "",
        syntaxRepairAttempts: 0,
      };
      this.bridge = {
        batchPreflight: async ({ files, gear }) => {
          this.preflightGears.push(gear);
          return {
            ok: true,
            data: {
              files: files.map((f) => ({ rel_path: f, exists: true, lines: 400, bytes: 18000, mandatory_patch: true })),
            },
          };
        },
      };
      this.runtimeMessenger = async (msg) => {
        this.stagedPayloads.push(msg);
        return { ok: true };
      };
    }
    getCurrentBatch() {
      return { id: "b7-yolo", gear: "MED" };
    }
    onBlockStateUpdate(blockId, patch) {
      this.blockUpdates.push({ blockId, ...patch });
    }
    _setStatus(st, detail) {
      this.state.status = st;
      this.state.statusDetail = detail;
    }
    _renderTemplate(_key, vars) {
      return `[MED]\nRepair Batch ${vars.BATCH_ID} (${vars.REPAIR_ATTEMPT}/${vars.MAX_REPAIR_ATTEMPTS}): ${vars.ERROR_SUMMARY}`;
    }
  }

  const ctrl = new FakeCtrl();
  const blk = { blockId: "blk-422", patchPaths: ["chatx/lib/javascript/mxy/chatx/Foo.js"] };
  const mk422 = (runId, line, message) => ({
    ok: false,
    status: 422,
    data: {
      quarantined: true,
      quarantine: { files_dir: `tasks/data/.quarantine/${runId}/files`, error_count: 1 },
      errors: [{ jump_path: `tasks/data/.quarantine/${runId}/files/chatx/lib/javascript/mxy/chatx/Foo.js`, line, message }],
      error: message,
    },
  });

  // Round 1 -> MED, suppresses Emacs pause (even though ctrl.maxRepairAttempts === 1)
  const step1 = await QuarantineRepairController.handleSprintIngestFailure(
    ctrl, mk422("r1", 12, "Missing 1-line JSDoc on firstMethod"), [blk], blk
  );
  assert.equal(step1?.type, "SEND_OUTBOUND");
  assert.equal(step1.gear, "MED");
  assert.match(step1.prompt, /^\[MED\]/);
  assert.equal(ctrl.state.suppressEmacsQuarantinePause, true);
  assert.equal(ctrl.blockUpdates.at(-1).suppressEmacsPause, true);
  assert.equal(ctrl.blockUpdates.at(-1).yoloAutoRepairActive, true);

  // Round 2 (distinct error, same count=1) -> escalates MED -> HIGH, rewrites template [MED] -> [HIGH]
  const step2 = await QuarantineRepairController.handleSprintIngestFailure(
    ctrl, mk422("r2", 48, "Missing 1-line JSDoc on secondMethod"), [blk], blk
  );
  assert.equal(step2?.type, "SEND_OUTBOUND");
  assert.equal(step2.gear, "HIGH");
  assert.match(step2.prompt, /^\[HIGH\]/);
  assert.equal(ctrl.preflightGears.at(-1), "HIGH");
  assert.equal(ctrl.state.suppressEmacsQuarantinePause, true);

  // Round 3 (distinct error) -> 3rd automatic repair turn in HIGH
  const step3 = await QuarantineRepairController.handleSprintIngestFailure(
    ctrl, mk422("r3", 99, "Method thirdMethod has 115 physical lines (ceiling: 110)"), [blk], blk
  );
  assert.equal(step3?.type, "SEND_OUTBOUND");
  assert.equal(step3.gear, "HIGH");
  assert.equal(ctrl.state.suppressEmacsQuarantinePause, true);

  // Round 4 (cap 3 reached) -> pauses in PAUSED_QUARANTINE, stages HIGH draft unsent, releases Emacs suppression
  const step4 = await QuarantineRepairController.handleSprintIngestFailure(
    ctrl, mk422("r4", 104, "Remaining line cap issue"), [blk], blk
  );
  assert.equal(step4, null);
  assert.equal(ctrl.state.status, "PAUSED_QUARANTINE");
  assert.equal(ctrl.state.suppressEmacsQuarantinePause, false);
  assert.equal(ctrl.blockUpdates.at(-1).suppressEmacsPause, false);
  assert.equal(ctrl.stagedPayloads.length, 1);
  assert.equal(ctrl.stagedPayloads[0].shouldSend, false);
  assert.equal(ctrl.stagedPayloads[0].gear, "HIGH");

  // Reset and verify early halt on duplicate identical error signature on Attempt 2
  QuarantineRepairController.resetControllerQuarantineState(ctrl);
  assert.deepEqual(ctrl.state.quarantineErrorSignatures, []);
  const dup1 = await QuarantineRepairController.handleSprintIngestFailure(
    ctrl, mk422("d1", 20, "Patch target Foo.missing not found"), [blk], blk
  );
  assert.equal(dup1?.type, "SEND_OUTBOUND");
  const dup2 = await QuarantineRepairController.handleSprintIngestFailure(
    ctrl, mk422("d2", 20, "Patch target Foo.missing not found"), [blk], blk
  );
  assert.equal(dup2, null);
  assert.equal(ctrl.state.status, "PAUSED_QUARANTINE");
  assert.match(ctrl.state.statusDetail, /duplicate identical error signature/);
  assert.equal(ctrl.state.suppressEmacsQuarantinePause, false);
});

test("test_dispatchSendErrorToFix_and_jsdoc", async () => {
  const relayed = [];
  const notices = [];
  const hud = {
    bridgeOnline: true,
    blockStates: new Map([
      [
        "blk-q1",
        {
          quarantined: true,
          quarantineInfo: { files_dir: "tasks/data/.quarantine/files" },
          quarantineErrors: [
            {
              jump_path: "tasks/data/.quarantine/files/chatx/lib/javascript/mxy/chatx/SprintController.js",
              line: 3730,
              message: "Monolith exceeds 3729 lines (max 3729).",
            },
            {
              rel_path: "chatx/lib/javascript/mxy/chatx/QuarantineView.js",
              line: 40,
              message: "Missing 1-line JSDoc on public method.",
            },
          ],
        },
      ],
    ]),
    bridge: {
      async batchPreflight({ files }) {
        return {
          ok: true,
          data: {
            files: files.map((f) =>
              f.endsWith("SprintController.js")
                ? { rel_path: f, exists: true, lines: 3729, bytes: 198863, mandatory_patch: true }
                : { rel_path: f, exists: true, lines: 289, bytes: 15120, mandatory_patch: true }
            ),
          },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, sent: true };
    },
    showNotice: (msg, isErr) => notices.push({ msg, isErr }),
  };

  const res = await QuarantineRepairController.dispatchSendErrorToFix(hud, { blockId: "blk-q1" });
  assert.equal(res.ok, true);
  assert.equal(res.sent, true);
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].shouldSend, true);
  assert.equal(relayed[0].prompt.includes("\x60"), false);
  assert.match(
    relayed[0].prompt,
    /\[OO-HEADROOM: 3729 \/ 750L \(\+0 max net lines -- FROZEN MONOLITH\)\]/
  );
  assert.match(relayed[0].prompt, /\[OO-HEADROOM: 289 \/ 750L \(\+461 max net lines\)\]/);
  assert.equal(notices.at(-1)?.isErr, false);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/QuarantineRepairController.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "QuarantineRepairController.js"),
    []
  );
});

test("test_stagedQuarantineFiles_and_turn24Handoff", async () => {
  const sampleState = {
    quarantineInfo: {
      files_dir: "tasks/data/.quarantine/gemx_88/files",
      staged_quarantine_files: [
        "tasks/lib/python/mxy/tasks/CleanOne.py",
        "tasks/lib/python/mxy/tasks/BrokenTwo.py",
      ],
    },
    quarantineErrors: [
      { rel_path: "tasks/lib/python/mxy/tasks/BrokenTwo.py", line: 14, message: "SyntaxError: invalid syntax" },
    ],
  };

  assert.equal(QuarantineRepairController.ENABLE_QUARANTINE_OVERLAY, false);
  const fullFencePrompt = QuarantineRepairController.buildModeBRepairPrompt({
    blockState: sampleState,
    gear: "MED",
  });
  assert.equal(fullFencePrompt.includes("\x60"), false);
  assert.equal(fullFencePrompt.includes("DO NOT RE-EMIT"), false);
  assert.match(fullFencePrompt, /re-emit the complete corrected Mode B capture block/);

  const prompt = QuarantineRepairController.buildModeBRepairPrompt({
    blockState: sampleState,
    gear: "MED",
    enableOverlay: true,
  });
  assert.equal(prompt.includes("\x60"), false);
  assert.match(prompt, /ALREADY-STAGED CLEAN QUARANTINE FILES \(DO NOT RE-EMIT\)/);
  const promptLines = prompt.split("\n");
  assert.equal(promptLines.includes("- tasks/lib/python/mxy/tasks/CleanOne.py"), true);
  assert.equal(promptLines.includes("- tasks/lib/python/mxy/tasks/BrokenTwo.py"), false);

  let spawned = 0;
  const ctrl = {
    constructor: { STATUS: { PAUSED: "PAUSED", PAUSED_QUARANTINE: "PAUSED_QUARANTINE" } },
    maxRepairAttempts: 2,
    state: {
      plan: { sprint_id: "SP-Q24", autonomy_mode: "yolo", batches: [{ id: "b6", gear: "MED" }] },
      turnWatermark: 24,
      syntaxRepairAttempts: 0,
    },
    getCurrentBatch: () => ({ id: "b6", gear: "MED" }),
    getLedger: () => ({ turnCount: 2, effectiveContextTokens: 210000, compactedDetected: false }),
    spawnFreshChatAndContinue: async () => { spawned += 1; return { ok: true, sent: true, tabId: 950 }; },
    _setStatus(st, d) { this.state.status = st; this.state.statusDetail = d; },
    _renderTemplate: (_k, vars) => `[MED]\nRepair ${vars.BATCH_ID}: ${vars.ERROR_SUMMARY}`,
  };
  const blk = { blockId: "blk-t24", filePaths: ["chatx/lib/Foo.js"] };
  const ing422 = {
    ok: false,
    status: 422,
    data: {
      quarantined: true,
      staged_quarantine_files: ["chatx/lib/AlreadyClean.js"],
      quarantine: { files_dir: "tasks/data/.quarantine/files", error_count: 1 },
      errors: [{ rel_path: "chatx/lib/Foo.js", line: 5, message: "Missing JSDoc" }],
      error: "Missing JSDoc",
    },
  };
  const leased = await QuarantineRepairController.handleSprintIngestFailure(ctrl, ing422, [blk], blk);
  assert.equal(leased?.type, "SEND_OUTBOUND");
  assert.equal(ctrl.state.rotateAfterBatchPass, true);
  assert.equal(spawned, 0);

  QuarantineRepairController.resetControllerQuarantineState(ctrl);
  ctrl.state.turnWatermark = 28;
  const step = await QuarantineRepairController.handleSprintIngestFailure(ctrl, ing422, [blk], blk);
  assert.equal(step, null);
  assert.equal(spawned, 1);
});

test("test_extractQuarantineId_marker", () => {
  const binding = QuarantineRepairController.extractQuarantineBinding(
    {
      quarantine_id: "gemx_705989253_t9_abcdef",
      staged_files: ["tasks/lib/CleanOne.py", "tasks/lib/BrokenTwo.py"],
      quarantine: { files_dir: "tasks/data/.quarantine/gemx_705989253/files" },
    },
    null,
    [{ rel_path: "tasks/lib/BrokenTwo.py", line: 3, message: "SyntaxError" }]
  );
  assert.equal(binding.quarantineId, "gemx_705989253_t9_abcdef");
  assert.deepEqual(binding.stagedFiles, ["tasks/lib/CleanOne.py"]);

  const prompt = QuarantineRepairController.buildModeBRepairPrompt({
    blockState: {
      quarantineId: binding.quarantineId,
      quarantineInfo: {
        quarantine_id: binding.quarantineId,
        files_dir: binding.filesDir,
        staged_files: ["tasks/lib/CleanOne.py"],
      },
      quarantineErrors: [{ rel_path: "tasks/lib/BrokenTwo.py", line: 3, message: "SyntaxError" }],
    },
    gear: "HIGH",
    enableOverlay: true,
  });
  assert.equal(prompt.includes("\x60"), false);
  assert.match(prompt, /SELF-HEAL OVERLAY INSTRUCTIONS \(merge_quarantine=true, quarantine_id=gemx_705989253_t9_abcdef\)/);
  assert.match(prompt, /QUARANTINE_ID: gemx_705989253_t9_abcdef/);
  assert.equal(QuarantineRepairController.extractQuarantineId(prompt), "gemx_705989253_t9_abcdef");
});
