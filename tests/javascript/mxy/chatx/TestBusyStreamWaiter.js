import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BusyStreamWaiter } from "../../../../lib/javascript/mxy/chatx/BusyStreamWaiter.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_isBusyStageResult_and_extractState", () => {
  assert.equal(BusyStreamWaiter.isBusyStageResult(null), false);
  assert.equal(
    BusyStreamWaiter.isBusyStageResult({
      ok: false,
      statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY,
      pageState: "THINKING",
    }),
    true
  );
  const busyToastErr = {
    ok: false,
    staged: false,
    sent: false,
    statusCode: "VERIFIED",
    error: "Gemini is still busy (STREAMING) on a previous response.",
  };
  assert.equal(BusyStreamWaiter.isBusyStageResult(busyToastErr), true);
  assert.equal(BusyStreamWaiter.extractBusyPageState(busyToastErr), "STREAMING");
  assert.equal(
    BusyStreamWaiter.isBusyStageResult({
      ok: false,
      statusCode: "VERIFIED",
      error: "SEND_NOT_ACCEPTED: Send button stayed disabled.",
    }),
    false
  );
});

test("test_isActiveBusyPoll_allLifecycleStates", () => {
  assert.equal(BusyStreamWaiter.isActiveBusyPoll(null), false);
  for (const pageState of ["THINKING", "STREAMING", "UPLOADING", "SUBMITTED_PRE_MOUNT"]) {
    assert.equal(BusyStreamWaiter.isBusyPageState(pageState), true);
    assert.equal(BusyStreamWaiter.isActiveBusyPoll({ pageState }), true);
  }
  assert.equal(BusyStreamWaiter.isActiveBusyPoll({ pageState: "IDLE", stopVisible: true }), true);
  assert.equal(BusyStreamWaiter.isActiveBusyPoll({ pageState: "IDLE", thinkingActive: true }), true);
  assert.equal(BusyStreamWaiter.isActiveBusyPoll({ pageState: "IDLE", uploadInProgress: true }), true);
  assert.equal(BusyStreamWaiter.isActiveBusyPoll({ pageState: "IDLE" }), false);
  assert.equal(BusyStreamWaiter.isActiveBusyPoll({ pageState: "COMPLETE" }), false);
});

test("test_resolveWaitConfig_defaults600sAndJsdoc", () => {
  assert.equal(BusyStreamWaiter.DEFAULT_MAX_WAIT_MS, 600000);
  const cfg = BusyStreamWaiter.resolveWaitConfig({});
  assert.equal(cfg.maxWaitMs, 600000);
  assert.equal(cfg.delayMs, 1200);
  const deducted = BusyStreamWaiter.resolveWaitConfig(
    { editorBusyTimeoutMs: 600000, editorBusyRetryDelayMs: 500 },
    { deductWaitedMs: 45000 }
  );
  assert.equal(deducted.maxWaitMs, 555000);
  assert.equal(deducted.delayMs, 500);
  assert.equal(deducted.stepMs, 500);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/BusyStreamWaiter.js"
  );
  const src = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(src, "BusyStreamWaiter.js"), []);
});

test("test_structuralReadiness_600sAndMultiLlm", async () => {
  // 1. Structural signals stay busy at 320s (> old 180s cap) and clear once completion bar + submit mount
  const active320s = BusyStreamWaiter.evaluatePollReadiness(
    {
      hasTurnCompletionBar: false,
      activeStopAffordance: true,
      composerAcceptsSubmit: false,
      explicitErrorAlert: "",
      domMutatedAtMs: 1000,
    },
    { nowMs: 321000 }
  );
  assert.equal(active320s.busy, true);
  assert.equal(active320s.timedOut, false);
  assert.equal(BusyStreamWaiter.isActiveBusyPoll({}, { verdict: active320s }), true);

  // 2. Phantom stop clears after 6s once hasTurnCompletionBar is true
  const phantomDone = BusyStreamWaiter.evaluatePollReadiness(
    {
      hasTurnCompletionBar: true,
      activeStopAffordance: true,
      composerAcceptsSubmit: false,
      explicitErrorAlert: "",
      domMutatedAtMs: 1000,
    },
    { nowMs: 8000 }
  );
  assert.equal(phantomDone.busy, false);
  assert.equal(phantomDone.completed, true);
  assert.equal(phantomDone.phantomStopCleared, true);

  // 3. Explicit error alert settles immediately without hanging for 600s
  const errDone = BusyStreamWaiter.evaluatePollReadiness({
    hasTurnCompletionBar: false,
    activeStopAffordance: true,
    composerAcceptsSubmit: false,
    explicitErrorAlert: "Upstream connection lost",
    domMutatedAtMs: 1000,
  });
  assert.equal(errDone.busy, false);
  assert.equal(errDone.hasError, true);

  // 4. Dead-socket backstop trips at >= 600,000ms without DOM mutations
  let fakeNow = 1000;
  const deadCtrl = {
    _pauseRequested: false,
    provider: "claude",
    state: { statusDetail: "" },
    _sleep: async () => {
      fakeNow += 600000;
    },
    _emitStateChange: () => {},
    runtimeMessenger: async (msg) => {
      assert.equal(msg.type, GemxConfig.MSG.POLL_TURN_STREAM);
      return {
        hasTurnCompletionBar: false,
        activeStopAffordance: true,
        composerAcceptsSubmit: false,
        explicitErrorAlert: "",
        domMutatedAtMs: 1000,
      };
    },
  };
  const deadRes = await BusyStreamWaiter.waitForActiveStreamToSettle(deadCtrl, {
    gear: "HIGH",
    stepMs: 1000,
    nowFn: () => fakeNow,
  });
  assert.equal(deadRes.settled, false);
  assert.equal(deadRes.timedOut, true);
  assert.equal(deadRes.readiness?.state, "BACKSTOP_TIMEOUT");
  assert.equal(deadRes.structuralSignals?.activeStopAffordance, true);

  // 5. Multi-provider stop affordance detection in hasPreStageBusySignal (ChatGPT data-testid="stop-button")
  const chatgptCtrl = {
    provider: "chatgpt",
    getTurns: () => [],
    doc: {
      querySelectorAll: (sel) =>
        String(sel).includes('[data-testid="stop-button"]') ? [{}] : [],
    },
  };
  assert.equal(BusyStreamWaiter.hasPreStageBusySignal(chatgptCtrl), true);
  assert.equal(
    BusyStreamWaiter.hasPreStageBusySignal(
      { getTurns: () => [], doc: { querySelectorAll: () => [] } },
      {
        structuralSignals: {
          hasTurnCompletionBar: true,
          activeStopAffordance: false,
          composerAcceptsSubmit: true,
          explicitErrorAlert: "",
          domMutatedAtMs: 2000,
        },
      }
    ),
    false
  );
});

test("test_waitBeforeStage_preStageAndIntercept", async () => {
  const pollBaselines = [];
  let turns = [{ turnNumber: 1, isStreaming: true, captureBlocks: [] }];
  let pollsLeft = 3;
  let interceptedCalls = 0;

  class FakeCoord {
    static async guardPreSendUnappliedBlocks(ctrl) {
      const hasReadyBlock = turns.some(
        (t) => !t.isStreaming && Array.isArray(t.captureBlocks) && t.captureBlocks.length > 0
      );
      if (!hasReadyBlock) return { intercepted: false };
      interceptedCalls += 1;
      const nextStep = { type: "RUN_BATCH_TESTS" };
      ctrl._interceptedNextStep = nextStep;
      return { intercepted: true, halted: false, appliedCount: 1, nextStep };
    }
  }

  const ctrl = {
    _loopRunning: true,
    _pauseRequested: false,
    editorBusyTimeoutMs: 600000,
    editorBusyRetryDelayMs: 10000,
    state: { statusDetail: "" },
    getTurns: () => turns,
    onRefreshDom: () => {
      if (pollsLeft === 0) {
        turns = [
          {
            turnNumber: 1,
            isStreaming: false,
            captureBlocks: [{ blockId: "b-1", isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"] }],
          },
        ];
      }
    },
    _resolveCoordinatorClass: async () => FakeCoord,
    _sleep: async () => {},
    _emitStateChange: () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        pollBaselines.push(msg.baseline);
        if (pollsLeft > 0) {
          pollsLeft -= 1;
          return { pageState: pollsLeft === 1 ? "STREAMING" : "THINKING", thinkingActive: pollsLeft > 0 };
        }
        return { pageState: "COMPLETE", stopVisible: false, thinkingActive: false };
      }
      return { ok: true };
    },
  };

  const gate = await BusyStreamWaiter.waitBeforeStage(ctrl, {
    gear: "HIGH",
    outboundKind: "batch_step",
  });
  assert.equal(gate.intercepted, true);
  assert.equal(gate.settledFromBusy, true);
  assert.equal(interceptedCalls, 1);
  assert.deepEqual(gate.nextStep, { type: "RUN_BATCH_TESTS" });
  assert.equal(pollBaselines.length, 4);
  assert.deepEqual(pollBaselines[0], { userCount: 0, modelCount: 0 });
});

test("test_retryWhileEditorBusy_postMount600s", async () => {
  const seenBaselines = [];
  const pollStates = [
    "SUBMITTED_PRE_MOUNT",
    "UPLOADING",
    "THINKING",
    "THINKING",
    "STREAMING",
    "COMPLETE",
  ];
  let pollIdx = 0;
  let dispatchCalls = 0;

  const ctrl = {
    constructor: {
      _classifySendFailureStatus: (res) =>
        BusyStreamWaiter.isBusyStageResult(res) ? GemxConfig.PICKER_STATUS.EDITOR_BUSY : "SEND_ERROR",
    },
    _pauseRequested: false,
    editorBusyTimeoutMs: 600000,
    editorBusyRetryDelayMs: 60000,
    state: { statusDetail: "" },
    getTurns: () => [],
    onRefreshDom: () => {},
    _resolveCoordinatorClass: async () => ({
      guardPreSendUnappliedBlocks: async () => ({ intercepted: false }),
    }),
    _captureTurnBaseline: async () => ({ userCount: 2, modelCount: 2 }),
    _dispatchRawStageAndSend: async () => {
      dispatchCalls += 1;
      return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
    },
    _sleep: async () => {},
    _emitStateChange: () => {},
    runtimeMessenger: async (msg) => {
      seenBaselines.push(msg.baseline);
      const pageState = pollStates[Math.min(pollIdx++, pollStates.length - 1)];
      return { pageState, modelCount: pageState === "COMPLETE" ? 2 : 1 };
    },
  };

  const outboundRecord = {
    gear: "HIGH",
    outboundKind: "batch_step",
    shouldSend: true,
    baseline: { userCount: 1, modelCount: 1, lastModelUid: "m-post-mount" },
  };
  const res = await BusyStreamWaiter.retryWhileEditorBusy(ctrl, outboundRecord, {
    ok: false,
    staged: false,
    sent: false,
    error: "Gemini is still busy (THINKING) on a previous response.",
  });
  assert.equal(res.ok, true);
  assert.equal(res.sent, true);
  assert.equal(dispatchCalls, 1);
  assert.equal(seenBaselines.length, 6);
  assert.deepEqual(seenBaselines[0], { userCount: 0, modelCount: 0 });
  assert.equal(outboundRecord.baseline.modelCount, 2);
});

test("test_retryWhileEditorBusy_settledAutoIngest", async () => {
  let domRefreshed = false;
  let dispatchCalls = 0;
  let polls = 0;

  const ctrl = {
    constructor: {
      _classifySendFailureStatus: () => GemxConfig.PICKER_STATUS.EDITOR_BUSY,
    },
    _loopRunning: true,
    _awaitingInitialStageCommit: true,
    _pauseRequested: false,
    editorBusyTimeoutMs: 600000,
    editorBusyRetryDelayMs: 5000,
    state: { statusDetail: "" },
    getTurns: () => [],
    onRefreshDom: () => {
      if (polls >= 2) domRefreshed = true;
    },
    _resolveCoordinatorClass: async () => ({
      guardPreSendUnappliedBlocks: async () =>
        domRefreshed
          ? { intercepted: true, halted: false, nextStep: { type: "CONTINUE_AFTER_INGEST" } }
          : { intercepted: false },
    }),
    _dispatchRawStageAndSend: async () => {
      dispatchCalls += 1;
      return { ok: true, sent: true };
    },
    _sleep: async () => {},
    _emitStateChange: () => {},
    runtimeMessenger: async () => {
      polls += 1;
      return polls === 1
        ? { pageState: "STREAMING", stopVisible: true }
        : { pageState: "COMPLETE", stopVisible: false };
    },
  };

  const res = await BusyStreamWaiter.retryWhileEditorBusy(
    ctrl,
    { gear: "MED", outboundKind: "batch_step", baseline: { userCount: 1, modelCount: 1 } },
    { ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY, pageState: "STREAMING" }
  );
  assert.equal(res.interceptedByUnappliedGate, true);
  assert.deepEqual(res.nextStep, { type: "CONTINUE_AFTER_INGEST" });
  assert.equal(ctrl._awaitingInitialStageCommit, false);
  assert.equal(dispatchCalls, 0);
});

test("test_retryWhileEditorBusy_preExistingTurn", async () => {
  let dispatchCalls = 0;
  let polls = 0;
  const staticTurns = [
    {
      turnNumber: 1,
      isStreaming: false,
      captureBlocks: [{ blockId: "b-pre", isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"] }],
    },
  ];
  const ctrl = {
    constructor: {
      _classifySendFailureStatus: (res) =>
        BusyStreamWaiter.isBusyStageResult(res) ? GemxConfig.PICKER_STATUS.EDITOR_BUSY : null,
    },
    _loopRunning: true,
    _awaitingInitialStageCommit: true,
    _pauseRequested: false,
    editorBusyTimeoutMs: 90000,
    editorBusyRetryDelayMs: 1500,
    state: { statusDetail: "" },
    getTurns: () => staticTurns,
    onRefreshDom: () => {},
    _resolveCoordinatorClass: async () => ({
      guardPreSendUnappliedBlocks: async (c) =>
        c._awaitingInitialStageCommit
          ? { intercepted: false }
          : { intercepted: true, nextStep: { type: "CONTINUE_AFTER_INGEST" } },
    }),
    _dispatchRawStageAndSend: async () => {
      dispatchCalls += 1;
      return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
    },
    _sleep: async () => {},
    _emitStateChange: () => {},
    runtimeMessenger: async () => {
      polls += 1;
      return { pageState: polls === 1 ? "STREAMING" : "IDLE", hasNewModelTurn: false };
    },
  };

  await BusyStreamWaiter.waitBeforeStage(ctrl, { gear: "MED", outboundKind: "batch_step" });
  const res = await BusyStreamWaiter.retryWhileEditorBusy(
    ctrl,
    { gear: "MED", outboundKind: "batch_step", shouldSend: true, baseline: { userCount: 0, modelCount: 0 } },
    { ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY, pageState: "STREAMING" }
  );
  assert.equal(res.ok, true);
  assert.equal(res.sent, true);
  assert.equal(ctrl._awaitingInitialStageCommit, true);
  assert.equal(dispatchCalls, 1);
});

test("test_waitForActiveStreamToSettle_hostBind", async () => {
  let timerCalls = 0;
  let clockCalls = 0;
  const strictWin = {};
  strictWin.setTimeout = function strictSetTimeout(fn) {
    if (this !== strictWin) throw new TypeError("Illegal invocation");
    timerCalls += 1;
    fn();
    return 1;
  };
  const strictClock = {
    now() {
      if (this !== strictClock) throw new TypeError("Illegal invocation");
      clockCalls += 1;
      return 5000 + clockCalls * 100;
    },
  };
  let pollCount = 0;
  const ctrl = {
    _pauseRequested: false,
    win: strictWin,
    state: { statusDetail: "" },
    _emitStateChange: () => {},
    onRefreshDom: () => {},
    runtimeMessenger: async () => {
      pollCount += 1;
      return pollCount === 1
        ? { pageState: "STREAMING", stopVisible: true }
        : { pageState: "COMPLETE", stopVisible: false, hasBottomActionBar: true };
    },
  };
  const res = await BusyStreamWaiter.waitForActiveStreamToSettle(ctrl, {
    maxWaitMs: 5000,
    delayMs: 15,
    stepMs: 15,
    nowFn: strictClock.now,
    nowReceiver: strictClock,
  });
  assert.equal(res.settled, true);
  assert.equal(timerCalls, 2);
  assert.equal(clockCalls, 2);
});
