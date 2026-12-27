import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { ReadCardController } from "../../../../lib/javascript/mxy/chatx/ReadCardController.js";
import { SprintUploadScope } from "../../../../lib/javascript/mxy/chatx/SprintUploadScope.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_recordCommittedUploads_and_purge", () => {
  const injector = new PromptAttachmentInjector({ sessionStore: null, getPathScope: () => "/app/u1" });
  const readCtrl = new ReadCardController({
    sessionStore: null,
    pathScope: "/app/u1",
    injector,
    sprintId: "SP-UP",
    batchId: "B1",
  });
  readCtrl._recordStagedTurnSpecs(
    { blockId: "rd-1", turnNumber: 2 },
    [{ name: "read_t2.txt" }],
    "### [READ]",
    false,
    { sprintId: "SP-UP", batchId: "B1", targetTurnNumber: 3 }
  );
  const probeCtrl = {
    cardStates: new Map([["pr-1", { lastFileSpecs: [{ name: "probe_t2.txt" }] }]]),
  };
  const ctrl = {
    injector,
    readController: readCtrl,
    probeController: probeCtrl,
    state: {
      plan: { sprint_id: "SP-UP" },
      stagedTurnFileSpecs: { "3": [{ name: "read_t2.txt" }] },
      committedUploadNames: [],
    },
    hasPlanOrSeed: () => true,
    getTurns: () => [{ turnNumber: 1, isStreaming: false, attachedChips: ["sp_b1.txt"] }],
    _persistState() {},
  };

  SprintUploadScope.bindReadControllerScope(ctrl, () => ({ sprintId: "SP-UP", batchId: "B1" }));
  const committed = SprintUploadScope.recordCommittedUploads(ctrl, [{ name: "extra_pack.txt" }]);
  assert.equal(committed.includes("sp_b1.txt"), true);
  assert.equal(committed.includes("extra_pack.txt"), true);
  assert.equal(injector.committedUploadNames.has("sp_b1.txt"), true);

  SprintUploadScope.resetBatchGateProgress(ctrl.state, "B2");
  SprintUploadScope.syncReadScope(ctrl, "B2", () => ({ sprintId: "SP-UP", batchId: "B2" }));
  assert.deepEqual(ctrl.state.stagedTurnFileSpecs, {});
  assert.equal(readCtrl.stagedTurnSpecs.size, 0);
  assert.deepEqual(probeCtrl.cardStates.get("pr-1").lastFileSpecs, []);
  assert.equal(ctrl.state.committedUploadNames.includes("sp_b1.txt"), true);
});

test("test_maybeAutoRetryEffortHardStop_retries", async () => {
  const pillChecks = [];
  const ctrl = {
    hardStopRetryDelayMs: 0,
    state: {
      activeModel: "4 Neon",
      hardStopRetryCount: 0,
      hardStopRetryTurns: {},
      lastOutbound: { gear: "HIGH", model: "4 Neon", prompt: "[HIGH]\nBatch B1", fileSpecs: [] },
    },
    hasPlan: () => false,
    hasSeed: () => false,
    getCurrentBatch: () => null,
    _sleep: async () => {},
    _persistState() {},
    onNotify() {},
    runtimeMessenger: async (msg) => {
      pillChecks.push(msg);
      return { ok: true, verified: true };
    },
  };
  const turn = {
    turnNumber: 2,
    rawVisibleText: "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
  };
  const first = await SprintUploadScope.maybeAutoRetryEffortHardStop(ctrl, {}, turn);
  assert.equal(first.isEffortHardStop, true);
  assert.equal(first.exhausted, false);
  assert.equal(first.nextStep?.outboundKind, "hard_stop_retry");
  assert.equal(first.nextStep?.allowFamilySwitch, true);
  assert.equal(first.nextStep?.forcePickerReselect, true);
  assert.equal(first.nextStep?.verifyOnly, false);
  assert.equal(first.nextStep?.model, "4 Neon");
  assert.equal(pillChecks.length, 1);
  assert.equal(pillChecks[0].targetLevel, "HIGH");
  assert.equal(pillChecks[0].targetModel, "4 Neon");
  assert.equal(pillChecks[0].verifyOnly, false);
  assert.equal(pillChecks[0].allowFamilySwitch, true);
  assert.equal(pillChecks[0].forcePickerReselect, true);

  const second = await SprintUploadScope.maybeAutoRetryEffortHardStop(ctrl, {}, turn);
  assert.equal(second.exhausted, true);
  assert.equal(second.nextStep, null);
});

test("test_maybeAutoRetryEffortHardStop_pause", async () => {
  const statuses = [];
  const staged = [];
  const ctrl = {
    hardStopRetryDelayMs: 0,
    constructor: { STATUS: { PAUSED_QUOTA_WINDOW: "PAUSED_QUOTA_WINDOW", PAUSED: "PAUSED" } },
    state: {
      activeModel: "4 Carbon",
      hardStopRetryCount: 0,
      hardStopRetryTurns: {},
      lastOutbound: { gear: "HIGH", prompt: "[HIGH]\nBatch B2", fileSpecs: [] },
    },
    injector: {
      async stageRetryPromptInComposer(prompt) {
        staged.push(prompt);
      },
    },
    hasPlan: () => false,
    hasSeed: () => false,
    getCurrentBatch: () => null,
    _sleep: async () => {},
    _persistState() {},
    _setStatus(st, detail) {
      statuses.push({ st, detail });
    },
    onNotify() {},
    runtimeMessenger: async () => ({ ok: true, verified: false, statusCode: "UNVERIFIED_PICKER_UI" }),
  };
  const turn = {
    turnNumber: 4,
    rawVisibleText: "HARD STOP — EFFORT CHECK FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
  };
  const res = await SprintUploadScope.maybeAutoRetryEffortHardStop(ctrl, {}, turn);
  assert.equal(res.isEffortHardStop, true);
  assert.equal(res.pickerVerificationFailed, true);
  assert.equal(res.nextStep, null);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].st, "PAUSED_QUOTA_WINDOW");
  assert.equal(ctrl.state.pendingOutbound?.forcePickerReselect, true);
  assert.equal(ctrl.state.pendingOutbound?.allowFamilySwitch, true);
  assert.equal(staged.length, 1);
});

test("test_installCommitAndRetryHooks_jsdoc", () => {
  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintUploadScope.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintUploadScope.js"),
    []
  );
});
