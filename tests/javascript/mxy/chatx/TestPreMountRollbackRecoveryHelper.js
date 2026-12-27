import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PreMountRollbackRecoveryHelper } from "../../../../lib/javascript/mxy/chatx/PreMountRollbackRecoveryHelper.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_classifyPollFailure_disambiguatesThree", () => {
  const burst = PreMountRollbackRecoveryHelper.classifyPollFailure({
    pageState: "ERROR_RATE_BURST",
    rateBurstDetected: true,
    wipedChipCount: 2,
    restoredEditorChars: 840,
    rollbackAlertText: "Too many requests. Please try again in a few seconds.",
  });
  assert.equal(burst.kind, "ERROR_RATE_BURST");
  assert.equal(burst.wipedChipCount, 2);
  assert.equal(burst.restoredEditorChars, 840);
  assert.equal(burst.preMountRollback, true);

  const upload = PreMountRollbackRecoveryHelper.classifyPollFailure({
    pageState: "ERROR_UPLOAD_SESSION",
    uploadSessionErrorDetected: true,
    activeErrorTexts: ["Upload session expired. Please try uploading again."],
  });
  assert.equal(upload.kind, "ERROR_UPLOAD_SESSION");
  assert.match(upload.alertText, /Upload session expired/);

  const tier = PreMountRollbackRecoveryHelper.classifyPollFailure({
    pageState: "ERROR_QUOTA_TIER",
    quotaTierDetected: true,
    activeErrorTexts: ["You have reached your usage limit. Try again after 8:00 PM."],
  });
  assert.equal(tier.kind, "ERROR_QUOTA_TIER");
  assert.equal(
    PreMountRollbackRecoveryHelper.formatPillOverride({ burstCountdownRemainingSec: 32 }).label,
    "BURST 32s"
  );
  assert.equal(
    PreMountRollbackRecoveryHelper.formatPillOverride({
      status: "PAUSED_STREAM_ERROR",
      lastErrorDisambiguation: "ERROR_UPLOAD_SESSION",
    }).label,
    "UPLOAD SESSION"
  );
});

test("test_handleWaitStreamFailure_burstUploadTier", async () => {
  const sleepTicks = [];
  const messengerCalls = [];
  const notices = [];
  const seedSpec = { name: "seed_pack.txt", safeName: "seed_pack.txt", content: "# SEED\n" };

  const ctrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    sleepFn: async (ms) => {
      sleepTicks.push(ms);
    },
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    runtimeMessenger: async (msg) => {
      messengerCalls.push(msg);
      return { ok: true, staged: true, sent: Boolean(msg.shouldSend) };
    },
  });
  ctrl.burstRetryDelayMs = 3000;
  ctrl._loopRunning = true;
  ctrl._loopRunId = 1;
  ctrl.state.seedFileSpecs = [seedSpec];
  ctrl.state.lastOutbound = {
    gear: "HIGH",
    prompt: "[HIGH]\nSeed prompt",
    fileSpecs: [seedSpec],
    outboundKind: "seed_turn0",
  };

  const step1 = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(
    ctrl,
    {
      ok: false,
      reason: "RATE_BURST_ERROR",
      reasonLabel: "Too many requests",
      poll: {
        pageState: "ERROR_RATE_BURST",
        rateBurstDetected: true,
        hasNewUserTurn: false,
        hasNewModelTurn: false,
        wipedChipCount: 1,
        restoredEditorChars: 19,
        rollbackAlertText: "Too many requests",
      },
    },
    ctrl.state.lastOutbound,
    1
  );
  assert.equal(step1?.type, "SEND_OUTBOUND");
  assert.equal(step1.outboundKind, "burst_retry");
  assert.equal(step1.fileSpecs.length, 1);
  assert.equal(step1.expectedExistingPrompt, "[HIGH]\nSeed prompt");
  assert.deepEqual(sleepTicks, [1000, 1000, 1000]);
  assert.equal(messengerCalls.length, 1);
  assert.equal(messengerCalls[0].shouldSend, false);
  assert.equal(ctrl.state.burstCountdownRemainingSec, 0);

  const step2 = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(
    ctrl,
    {
      ok: false,
      reason: "RATE_BURST_ERROR",
      reasonLabel: "Too many requests",
      poll: {
        pageState: "ERROR_RATE_BURST",
        rateBurstDetected: true,
        hasNewUserTurn: false,
        hasNewModelTurn: false,
        wipedChipCount: 1,
      },
    },
    ctrl.state.lastOutbound,
    1
  );
  assert.equal(step2, null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUOTA);

  const upStep = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(
    ctrl,
    {
      ok: false,
      reason: "UPLOAD_SESSION_ERROR",
      poll: {
        pageState: "ERROR_UPLOAD_SESSION",
        uploadSessionErrorDetected: true,
        hasNewUserTurn: false,
        hasNewModelTurn: false,
        wipedChipCount: 1,
        rollbackAlertText: "Upload session expired",
      },
    },
    ctrl.state.lastOutbound,
    1
  );
  assert.equal(upStep, null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_STREAM_ERROR);
  assert.match(ctrl.state.statusDetail, /Cmd\+R/i);
  assert.match(ctrl.state.statusDetail, /re-staged 1 wiped attachment/);

  sleepTicks.length = 0;
  const tierStep = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(
    ctrl,
    {
      ok: false,
      reason: "QUOTA_TIER_ERROR",
      poll: {
        pageState: "ERROR_QUOTA_TIER",
        quotaTierDetected: true,
        hasNewUserTurn: false,
        hasNewModelTurn: false,
        wipedChipCount: 1,
        rollbackAlertText: "You have reached your usage limit. Try again after 9 PM.",
      },
    },
    ctrl.state.lastOutbound,
    1
  );
  assert.equal(tierStep, null);
  assert.deepEqual(sleepTicks, []);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUOTA);
  assert.match(ctrl.state.statusDetail, /usage limit/);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/PreMountRollbackRecoveryHelper.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "PreMountRollbackRecoveryHelper.js"),
    []
  );
});

test("test_handleWaitStreamFailure_streamFallback", async () => {
  const stagedCalls = [];
  const batchSpec = { name: "batch_hydrate.txt", safeName: "batch_hydrate.txt", content: "# B\n" };
  const ctrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    maxStreamRetries: 0,
    sleepFn: async () => {},
    injector: {
      async stageSpecsInComposer(specs, prompt) {
        stagedCalls.push({ specs, prompt });
      },
    },
  });
  ctrl.state.lastOutbound = {
    gear: "MED",
    prompt: "[MED]\nExecute Batch B4",
    fileSpecs: [batchSpec],
    outboundKind: "batch_step",
  };

  const out = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(
    ctrl,
    {
      ok: false,
      reason: "STREAM_ERROR",
      reasonLabel: "Something went wrong",
      poll: {
        pageState: "ERROR_STREAM",
        streamErrorDetected: true,
        hasNewUserTurn: false,
        hasNewModelTurn: false,
        wipedChipCount: 1,
      },
    },
    ctrl.state.lastOutbound,
    0
  );
  assert.equal(out, null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_STREAM_ERROR);
  assert.equal(stagedCalls.length, 1);
  assert.equal(stagedCalls[0].specs.length, 1);
});

test("test_resolveRollbackFileSpecs_postPlanIsol", async () => {
  const prevChrome = globalThis.chrome;
  const sentPayloads = [];
  const fakeRuntime = {
    id: "gemx-rollback-test",
    sendMessage(msg) {
      if (this !== fakeRuntime) throw new TypeError("Illegal invocation");
      sentPayloads.push(msg);
      return Promise.resolve({ ok: true, staged: true });
    },
  };
  globalThis.chrome = { runtime: fakeRuntime };
  try {
    const seedSpec = { name: "seed_flow.txt", safeName: "seed_flow.txt", content: "# seed\n" };
    const committedSpec = { name: "sp_B1.txt", safeName: "sp_B1.txt", content: "# b1\n" };
    const freshSpec = { name: "sp_B2.txt", safeName: "sp_B2.txt", content: "# b2\n" };

    const ctrl = new SprintController({
      sessionStore: null,
      enableBackgroundHeartbeat: false,
      runtimeMessenger: fakeRuntime.sendMessage,
      getTurns: () => [],
      sleepFn: async () => {},
    });
    ctrl.state.seedFileSpecs = [seedSpec];
    ctrl.state.committedUploadNames = ["sp_B1.txt"];
    ctrl.state.plan = {
      sprint_id: "SPRINT-FLOW-FIX",
      title: "Post Plan Seed Isolation",
      target_projects: ["chatx"],
      currentBatchIndex: 1,
      batches: [
        { id: "B1", title: "B1", gear: "HIGH", expected_files: ["gemx/a.js"], prompt: "A" },
        { id: "B2", title: "B2", gear: "MED", expected_files: ["gemx/b.js"], prompt: "B" },
      ],
    };
    ctrl.state.lastOutbound = {
      gear: "HIGH",
      prompt: "[HIGH]\nSeed prompt",
      fileSpecs: [seedSpec],
      outboundKind: "seed_turn0",
    };

    assert.equal(ctrl.hasPlan(), true);
    assert.deepEqual(
      PreMountRollbackRecoveryHelper.resolveRollbackFileSpecs(
        ctrl,
        { gear: "MED", prompt: "[MED]\nBatch B2", fileSpecs: [], outboundKind: "batch_step" },
        { hasNewUserTurn: false, wipedChipCount: 1 }
      ),
      []
    );
    assert.deepEqual(
      PreMountRollbackRecoveryHelper.resolveRollbackFileSpecs(
        ctrl,
        null,
        { hasNewUserTurn: false, wipedChipCount: 1 }
      ),
      []
    );

    const filtered = PreMountRollbackRecoveryHelper.resolveRollbackFileSpecs(
      ctrl,
      {
        gear: "MED",
        prompt: "[MED]\nBatch B2",
        fileSpecs: [seedSpec, committedSpec, freshSpec],
        outboundKind: "batch_step",
      },
      { hasNewUserTurn: false, wipedChipCount: 2 }
    );
    assert.deepEqual(filtered.map((s) => s.name), ["sp_B2.txt"]);

    const reStagedCount = await PreMountRollbackRecoveryHelper.reStageWipedSpecsIfNeeded(
      ctrl,
      filtered,
      "[MED]\nBatch B2",
      "MED"
    );
    assert.equal(reStagedCount, 1);
    assert.equal(sentPayloads.length, 1);
    assert.deepEqual(sentPayloads[0].fileSpecs.map((s) => s.name), ["sp_B2.txt"]);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test("test_handleWaitStreamFailure_neonEsc", async () => {
  assert.equal(
    PreMountRollbackRecoveryHelper.formatPillOverride({ neonBackoffRemainingSec: 15 }).label,
    "ESCALATE 15s"
  );
  const sleepTicks = [];
  const pillSnapshots = [];
  const seedSpec = { name: "mvip_pack.txt", safeName: "mvip_pack.txt", content: "# MVIP\n" };
  const neonErr = "I seem to be encountering an error. Can I try something else for you?";

  const ctrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    sleepFn: async (ms) => {
      sleepTicks.push(ms);
      pillSnapshots.push(ctrl.state.neonBackoffRemainingSec);
    },
    runtimeMessenger: async () => ({ ok: true, staged: true }),
  });
  ctrl._loopRunning = true;
  ctrl._loopRunId = 7;
  ctrl.state.seedFileSpecs = [seedSpec];
  ctrl.state.lastOutbound = {
    gear: "HIGH",
    prompt: "/neon high\n# CHELAX-NEON-ESC\nIn Turn 1 Recon, localize targets.",
    fileSpecs: [seedSpec],
    outboundKind: "seed_turn0",
  };

  const mkErr = (wiped = 0) => ({
    ok: false,
    reason: "STREAM_ERROR",
    reasonLabel: neonErr,
    poll: {
      pageState: "ERROR_STREAM",
      streamErrorDetected: true,
      hasNewUserTurn: false,
      hasNewModelTurn: false,
      wipedChipCount: wiped,
      rollbackAlertText: neonErr,
    },
  });

  const step1 = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(ctrl, mkErr(1), ctrl.state.lastOutbound, 7);
  assert.equal(step1?.type, "SEND_OUTBOUND");
  assert.equal(step1.outboundKind, "neon_stub_escalation");
  assert.equal(step1.gear, "HIGH");
  assert.equal(step1.tier, undefined);
  assert.equal(step1.model, undefined);
  assert.equal(step1.allowFamilySwitch, false);
  assert.equal(step1.forcePickerReselect, false);
  assert.equal(step1.refusalStrike, 1);
  assert.equal(step1.backoffMs, 4000);
  assert.equal(step1.prompt.startsWith("/neon high\n"), true);
  assert.equal(step1.prompt.includes("/carbon high"), false);
  assert.equal(step1.fileSpecs.length, 1);
  assert.equal(sleepTicks.reduce((a, b) => a + b, 0), 4000);
  assert.equal(pillSnapshots[0], 4);
  assert.equal(ctrl.state.neonBackoffRemainingSec, 0);

  sleepTicks.length = 0;
  const step2 = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(ctrl, mkErr(0), ctrl.state.lastOutbound, 7);
  assert.equal(step2?.type, "SEND_OUTBOUND");
  assert.equal(step2.refusalStrike, 2);
  assert.equal(step2.backoffMs, 120000);
  assert.equal(step2.allowFamilySwitch, false);
  assert.equal(sleepTicks.reduce((a, b) => a + b, 0), 120000);

  sleepTicks.length = 0;
  const step3 = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(ctrl, mkErr(0), ctrl.state.lastOutbound, 7);
  assert.equal(step3?.type, "SEND_OUTBOUND");
  assert.equal(step3.refusalStrike, 3);
  assert.equal(step3.backoffMs, 300000);
  assert.equal(step3.allowFamilySwitch, false);
  assert.equal(sleepTicks.reduce((a, b) => a + b, 0), 300000);

  const step4 = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(ctrl, mkErr(0), ctrl.state.lastOutbound, 7);
  assert.equal(step4, null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_STREAM_ERROR);
  assert.match(ctrl.state.statusDetail, /Strike 4\/3/);
  assert.equal(ctrl.state.pendingOutbound.gear, "HIGH");
  assert.equal(ctrl.state.pendingOutbound.model, undefined);
  assert.equal(ctrl.state.pendingOutbound.allowFamilySwitch, false);

  const cancelTicks = [];
  const cancelCtrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    sleepFn: async (ms) => {
      cancelTicks.push(ms);
      if (cancelTicks.length === 2) cancelCtrl._pauseRequested = true;
    },
  });
  cancelCtrl._loopRunning = true;
  cancelCtrl._loopRunId = 9;
  cancelCtrl.state.lastOutbound = { gear: "HIGH", prompt: "/neon high\nRun B1", fileSpecs: [] };
  const canceled = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(
    cancelCtrl,
    mkErr(0),
    cancelCtrl.state.lastOutbound,
    9
  );
  assert.equal(canceled, null);
  assert.equal(cancelTicks.length, 2);
  assert.equal(cancelCtrl.state.neonBackoffRemainingSec, 0);
});

test("test_handleWaitStreamFailure_corpus", async () => {
  const neonErr = "I seem to be encountering an error. Can I try something else for you?";
  const ctrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    sleepFn: async () => {},
  });
  ctrl._loopRunning = true;
  ctrl._loopRunId = 11;
  ctrl.state.plan = {
    sprint_id: "AX-CORPUS",
    kind: "corpus",
    data_only: true,
    target_projects: ["audio"],
    currentBatchIndex: 0,
    batches: [{ id: "b1", gear: "MED", expected_files: ["audio/data/p1.md"], prompt: "Transcribe" }],
  };
  ctrl.state.lastOutbound = {
    gear: "MED",
    prompt: "/neon med\nTranscribe audio chunk 01.",
    fileSpecs: [],
    outboundKind: "batch_step",
  };
  const step = await PreMountRollbackRecoveryHelper.handleWaitStreamFailure(
    ctrl,
    {
      ok: false,
      reason: "STREAM_ERROR",
      reasonLabel: neonErr,
      poll: { pageState: "ERROR_STREAM", streamErrorDetected: true, rollbackAlertText: neonErr },
    },
    ctrl.state.lastOutbound,
    11
  );
  assert.equal(step?.type, "SEND_OUTBOUND");
  assert.equal(step.gear, "MED");
  assert.equal(step.backoffMs, 4000);
  assert.equal(step.allowFamilySwitch, false);
  assert.equal(step.prompt.startsWith("/neon med\n"), true);
  assert.equal(step.prompt.includes("/carbon high"), false);
  assert.equal(step.prompt.includes("PATCH"), false);
});
