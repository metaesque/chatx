import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import {
  MemSessionStorage,
  makeTurnFromRawBlock,
} from "./SprintControllerTestHarness.js";

test("test_flow_preSendGateRefreshAndHaltedResume", async () => {
  const Cfg = GemxConfig;
  const Ctrl = SprintController;

  // 1. Pre-send & post-EDITOR_BUSY unapplied-block hard gate aborts redundant send and applies settled block
  let stageSendCount = 0;
  let ingestCount = 0;
  const recordedHashes = [];
  let verifiedOnDisk = false;
  let domTurns = [
    { turnNumber: 1, isStreaming: false, hasBottomActionBar: true, visibleOutputChars: 80, captureBlocks: [] },
  ];
  let busyChecks = 1;

  const manifest = {
      sprint_id: "sp-presend-gate", title: "Pre-Send Unapplied Gate", target_projects: ["chatx"],
      batches: [ { id: "b1", title: "Write target", gear: "HIGH",
      expected_files: ["chatx/data/gemx_defaults.json"], run_tests: false,
      prompt: "Update defaults.", }, ]
  };

  const gateCtrl = new Ctrl({
    sessionStore: new MemSessionStorage(),
    enableBackgroundHeartbeat: false,
    editorBusyRetryDelayMs: 10,
    sleepFn: async () => {},
    getTurns: () => domTurns,
    injector: {
      workspaceFiles: [],
      recordAppliedHashes: (m) => recordedHashes.push(m),
    },
    bridge: {
      reconcileSprint: async () => ({
        ok: true,
        data: {
          verified_files: verifiedOnDisk ? ["chatx/data/gemx_defaults.json"] : [],
          missing_files: verifiedOnDisk ? [] : ["chatx/data/gemx_defaults.json"],
          pending_parts: [],
        },
      }),
      ingestCapture: async () => {
        ingestCount += 1;
        verifiedOnDisk = true;
        return {
          ok: true,
          status: 200,
          data: {
            counts: { FILE: 1 },
            written_files: ["chatx/data/gemx_defaults.json"],
            updated_sha12: { "chatx/data/gemx_defaults.json": "123456abcdef" },
          },
        };
      },
      runTests: async () => ({
        ok: true,
        status: 200,
        data: { test_result: { ran: true, ok: true, projects: ["chatx"] } },
      }),
      completeSprint: async () => ({ ok: true, data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" } }),
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === Cfg.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: 1, modelCount: 1, lastTurnFp: { count: 1, tail: "" }, ts: 1000 };
      }
      if (msg.type === Cfg.MSG.STAGE_AND_SEND_IN_TAB) {
        stageSendCount += 1;
        if (busyChecks > 0) {
          return { ok: false, sent: false, statusCode: Cfg.PICKER_STATUS.EDITOR_BUSY, pageState: "STREAMING" };
        }
        return { ok: true, sent: true, statusCode: Cfg.PICKER_STATUS.VERIFIED };
      }
      if (msg.type === Cfg.MSG.POLL_TURN_STREAM) {
        busyChecks -= 1;
        domTurns = [
          ...domTurns,
          {
            turnNumber: 2,
            isStreaming: false,
            hasBottomActionBar: true,
            visibleOutputChars: 140,
            captureBlocks: [
              {
                blockId: "t2-settled-b1",
                isCaptureBlock: true,
                allTagsClosed: true,
                channels: ["FILE"],
                filePaths: ["chatx/data/gemx_defaults.json"],
                rawText: '[FILE:chatx/data/gemx_defaults.json]\n{"version":"1.12.5"}\n[/FILE:chatx/data/gemx_defaults.json]',
              },
            ],
          },
        ];
        return { pageState: "IDLE", hasNewModelTurn: false, stopVisible: false, thinkingActive: false };
      }
      return { ok: true };
    },
  });

  assert.equal(gateCtrl.maxTestRepairAttempts, Cfg.SPRINT.MAX_TEST_REPAIR_ATTEMPTS);
  assert.equal(gateCtrl.maxProbeSubturns, Cfg.SPRINT.MAX_PROBE_SUBTURNS);

  await gateCtrl.startSprintFromManifest(manifest);
  assert.equal(stageSendCount, 1, "Post-busy wakeup gate must abort the 2nd STAGE_AND_SEND_IN_TAB");
  assert.equal(ingestCount, 1);
  assert.equal(gateCtrl.appliedBlockIds.has("t2-settled-b1"), true);
  assert.deepEqual(recordedHashes, [{ "chatx/data/gemx_defaults.json": "123456abcdef" }]);
  assert.equal(gateCtrl.state.status, Ctrl.STATUS.COMPLETED);

  // Direct _sendStageAndSubmit pre-send check when unapplied block is already present -> 0 stage calls
  verifiedOnDisk = false;
  stageSendCount = 0;
  gateCtrl.appliedBlockIds.clear();
  gateCtrl.state.appliedBlockIds = [];
  gateCtrl.state.batchStartTurnNumber = 1;
  gateCtrl.state.manifestTurnNumber = 1;
  gateCtrl.state.status = Ctrl.STATUS.PAUSED;
  gateCtrl.state.verifiedBatchFiles = [];
  gateCtrl.state.plan = {
    ...manifest,
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: ["chatx/data/gemx_defaults.json"],
  };
  const directGate = await gateCtrl._sendStageAndSubmit({
    gear: "HIGH",
    prompt: "[HIGH]\nRedundant retry",
    outboundKind: "stream_retry",
  });
  assert.equal(directGate.interceptedByUnappliedBlock, true);
  assert.equal(stageSendCount, 0);

  // 2. 2000ms live onRefreshDom throttle during stream + immediate refresh on settle + 400ms 0-block recheck
  let clockMs = 1000;
  let refreshCalls = 0;
  const sleepHistory = [];
  let pollIdx = 0;
  const streamPolls = [
    { hasNewModelTurn: true, stopVisible: true, visibleChars: 100, thoughtChars: 20, pageState: "STREAMING" },
    { hasNewModelTurn: true, stopVisible: true, visibleChars: 220, thoughtChars: 20, pageState: "STREAMING" },
    { hasNewModelTurn: true, stopVisible: true, visibleChars: 340, thoughtChars: 20, pageState: "STREAMING" },
    { hasNewModelTurn: true, stopVisible: true, visibleChars: 480, thoughtChars: 20, pageState: "STREAMING" },
    { hasNewModelTurn: true, stopVisible: true, visibleChars: 610, thoughtChars: 20, pageState: "STREAMING" },
    { hasNewModelTurn: true, stopVisible: false, hasBottomActionBar: true, visibleChars: 610, thoughtChars: 20, pageState: "COMPLETE" },
    { hasNewModelTurn: true, stopVisible: false, hasBottomActionBar: true, visibleChars: 610, thoughtChars: 20, pageState: "COMPLETE" },
  ];

  let settleTurns = [{ turnNumber: 2, isStreaming: false, rawVisibleText: "Done", captureBlocks: [] }];
  const throttleCtrl = new Ctrl({
    sessionStore: new MemSessionStorage(),
    enableBackgroundHeartbeat: false,
    pollIntervalMs: 500,
    quiescenceMs: 400,
    nowFn: () => clockMs,
    sleepFn: async (ms) => {
      sleepHistory.push(ms);
      clockMs += ms;
      if (ms === 400) {
        settleTurns = [
          {
            turnNumber: 2,
            isStreaming: false,
            rawVisibleText: "Done",
            captureBlocks: [
              {
                blockId: "recheck-blk-1",
                isCaptureBlock: true,
                allTagsClosed: true,
                channels: ["FILE"],
                filePaths: ["gemx/a.js"],
                rawText: "[FILE:gemx/a.js]\nexport const ok = 1;\n[/FILE:gemx/a.js]",
              },
            ],
          },
        ];
      }
    },
    onRefreshDom: () => {
      refreshCalls += 1;
    },
    getTurns: () => settleTurns,
    bridge: {
      ingestCapture: async () => ({
        ok: true,
        status: 200,
        data: { counts: { FILE: 1 }, written_files: ["gemx/a.js"], updated_sha12: { "gemx/a.js": "abcdef999999" } },
      }),
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === Cfg.MSG.POLL_TURN_STREAM) {
        return streamPolls[Math.min(pollIdx++, streamPolls.length - 1)];
      }
      return { ok: true };
    },
  });
  throttleCtrl.state.plan = {
    sprint_id: "sp-throttle",
    title: "Throttle & Recheck",
    target_projects: ["chatx"],
    batches: [{ id: "1", title: "B1", gear: "MED", expected_files: ["gemx/a.js"], run_tests: true, prompt: "Go" }],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: ["gemx/a.js"],
  };

  const settleRes = await throttleCtrl._waitForTurnStreamToSettle({ userCount: 1, modelCount: 1 }, throttleCtrl._runEpoch);
  assert.equal(settleRes.ok, true);
  assert.equal(refreshCalls, 3, "Expected 2 throttled live refreshes (t=1000, t=3000) + 1 immediate settle refresh");

  const evalStep = await throttleCtrl._evaluateSettledTurn(settleRes.poll, {});
  assert.ok(sleepHistory.includes(400), "Expected 400ms post-settle DOM double-check when 0 blocks initially");
  assert.equal(evalStep.type, "CONTINUE_AFTER_INGEST");
  assert.equal(throttleCtrl.appliedBlockIds.has("recheck-blk-1"), true);

  // 3. Manual block resolution clears non-stream_retry pendingOutbound and HALTED_HARD_STOP resume recovers
  let hardStopSent = 0;
  const hardStopTurns = [
    {
      turnNumber: 3,
      isStreaming: false,
      hasBottomActionBar: true,
      rawVisibleText: "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
      captureBlocks: [],
    },
  ];
  const haltedCtrl = new Ctrl({
    sessionStore: new MemSessionStorage(),
    enableBackgroundHeartbeat: false,
    sleepFn: async () => {},
    getTurns: () => hardStopTurns,
    bridge: {
      reconcileSprint: async () => ({
        ok: true,
        data: {
          has_ledger: true,
          all_batches_complete: true,
          verified_files: ["gemx/a.js"],
          missing_files: [],
          pending_parts: [],
        },
      }),
      runTests: async () => ({ ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } }),
      completeSprint: async () => ({ ok: true, data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" } }),
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === Cfg.MSG.STAGE_AND_SEND_IN_TAB) hardStopSent += 1;
      return { ok: true, sent: true, statusCode: Cfg.PICKER_STATUS.VERIFIED };
    },
  });
  haltedCtrl.state.plan = throttleCtrl.state.plan;
  haltedCtrl.state.status = Ctrl.STATUS.HALTED_MAX_DEBUG;
  haltedCtrl.state.testRepairAttempts = 2;
  haltedCtrl.state.syntaxRepairAttempts = 3;
  haltedCtrl.state.pendingOutbound = { gear: "HIGH", prompt: "stale repair", outboundKind: "repair_test" };

  await haltedCtrl.notifyManualBlockResolved(
    { blockId: "manual-fix-1", turnNumber: 3, filePaths: ["gemx/a.js"] },
    { counts: { FILE: 1 }, written_files: ["gemx/a.js"] }
  );
  assert.equal(haltedCtrl.state.pendingOutbound, null);
  assert.equal(haltedCtrl.state.testRepairAttempts, 0);
  assert.equal(haltedCtrl.state.syntaxRepairAttempts, 0);

  haltedCtrl.state.status = Ctrl.STATUS.HALTED_HARD_STOP;
  haltedCtrl.state.inFinalAllGate = false;
  haltedCtrl.state.testRepairAttempts = 2;
  haltedCtrl.state.syntaxRepairAttempts = 2;
  await haltedCtrl.resumeSprint();
  assert.equal(haltedCtrl.state.testRepairAttempts, 0);
  assert.equal(haltedCtrl.state.syntaxRepairAttempts, 0);
  assert.equal(hardStopSent, 0);
  assert.equal(haltedCtrl.state.status, Ctrl.STATUS.COMPLETED);
});

test("test_resumeSprint_activeStreamAndStage4Gate", async () => {
  const Cfg = GemxConfig;
  const Ctrl = SprintController;

  assert.equal(Ctrl.isPausedStatus(Ctrl.STATUS.PAUSED_INCOMPLETE_FILES), true);
  assert.equal(Ctrl.isPausedStatus(Ctrl.STATUS.AWAITING_MANUAL_ACTIONS), true);
  assert.equal(Ctrl.isActiveOrPausedStatus(Ctrl.STATUS.PAUSED_INCOMPLETE_FILES), true);
  assert.equal(Ctrl.isActiveOrPausedStatus(Ctrl.STATUS.AWAITING_MANUAL_ACTIONS), true);

  const notices = [];
  const barStates = new Map();
  const ledgerOps = [];
  const stagedUnsentPrompts = [];
  let drawerOpened = 0;
  const runTestsCalls = [];

  let liveTurns = [
    {
      turnNumber: 2,
      isStreaming: true,
      uid: "m-streaming-turn2",
      visibleOutputChars: 50,
      captureBlocks: [],
    },
  ];
  let pollCount = 0;
  const streamPolls = [
    { hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: true, visibleChars: 120, pageState: "STREAMING" },
    { hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: false, hasBottomActionBar: true, visibleChars: 240, pageState: "COMPLETE" },
    { hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: false, hasBottomActionBar: true, visibleChars: 240, pageState: "COMPLETE" },
  ];

  const resumeCtrl = new Ctrl({
    tabId: 303,
    pathScope: "/app/chat-303",
    sessionStore: new MemSessionStorage(),
    enableBackgroundHeartbeat: false,
    pollIntervalMs: 10,
    quiescenceMs: 5,
    sleepFn: async () => {},
    getTurns: () => liveTurns,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    onBlockStateUpdate: (bid, patch) => barStates.set(bid, patch),
    onOpenSprintDrawer: () => {
      drawerOpened += 1;
    },
    injector: {
      workspaceFiles: [],
      recordAppliedHashes: () => {},
      stageRetryPromptInComposer: async (p) => stagedUnsentPrompts.push(p),
    },
    bridge: {
      ingestCapture: async () => ({
        ok: true,
        status: 200,
        data: {
          counts: { FILE: 1 },
          written_files: ["chatx/lib/javascript/mxy/chatx/Demo.js"],
          updated_sha12: { "chatx/lib/javascript/mxy/chatx/Demo.js": "abcdef112233" },
        },
      }),
      runTests: async (opts) => {
        runTestsCalls.push(opts);
        return {
          ok: true,
          status: 200,
          data: {
            test_result: {
              ran: true,
              ok: true,
              projects: ["chatx"],
              project_results: {
                chatx: { ok: true, exit_code: 0, duration_sec: 1.4 },
              },
            },
          },
        };
      },
      completeSprint: async () => ({
        ok: true,
        data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" },
      }),
      sprintLedger: async (opts) => {
        ledgerOps.push(opts);
        return { ok: true, data: {} };
      },
      releaseLeases: async () => ({ ok: true }),
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === Cfg.MSG.POLL_TURN_STREAM) {
        const p = streamPolls[Math.min(pollCount++, streamPolls.length - 1)];
        if (pollCount >= 2) {
          liveTurns = [
            {
              turnNumber: 2,
              isStreaming: false,
              hasBottomActionBar: true,
              visibleOutputChars: 240,
              captureBlocks: [
                {
                  blockId: "t2-demo-file",
                  isCaptureBlock: true,
                  allTagsClosed: true,
                  channels: ["FILE"],
                  filePaths: ["chatx/lib/javascript/mxy/chatx/Demo.js"],
                  rawText: "[FILE:chatx/lib/javascript/mxy/chatx/Demo.js]\nexport const x = 1;\n[/FILE:chatx/lib/javascript/mxy/chatx/Demo.js]",
                },
              ],
            },
          ];
        }
        return { ...p, capturedBaseline: msg.baseline };
      }
      return { ok: true };
    },
  });

  resumeCtrl.state.plan = {
    sprint_id: "sp-stage4-gate",
    title: "Stage-4 Gate Sprint",
    target_projects: ["chatx"],
    manual_actions: [{ title: "Reload GemX", command: "node chatx/bin/check_chatx.js --check-jsdoc", note: "Verify JSDoc" }],
    batches: [
      {
        id: "b1",
        title: "Demo batch",
        gear: "HIGH",
        expected_files: ["chatx/lib/javascript/mxy/chatx/Demo.js"],
        run_tests: true,
        prompt: "Write Demo.js",
      },
    ],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: [],
  };
  resumeCtrl.state.manualActions = [...resumeCtrl.state.plan.manual_actions];

  // Active _loopRunning guard while genuinely RUNNING returns true with informational notice
  resumeCtrl.state.status = Ctrl.STATUS.RUNNING;
  resumeCtrl._loopRunning = true;
  const alreadyRunning = await resumeCtrl.resumeSprint();
  assert.equal(alreadyRunning, true);
  assert.ok(notices.some((n) => n.msg === "Sprint is already actively running." && n.isErr === false));

  // Wedged _loopRunning=true while PAUSED clears _loopRunning=false and watches active stream!
  resumeCtrl.state.status = Ctrl.STATUS.PAUSED;
  resumeCtrl._loopRunning = true;
  const resumedOk = await resumeCtrl.resumeSprint();
  assert.equal(resumedOk, true);
  assert.ok(notices.some((n) => /Armed — watching active stream/.test(n.msg)));
  assert.equal(barStates.get("t2-demo-file")?.badgeText, "✅ Sprint Applied (1 FILE) · Tests PASS (chatx)");
  assert.equal(runTestsCalls.length, 2);
  assert.equal(runTestsCalls[0].sessionId, "gemx:303");
  assert.equal(runTestsCalls[0].chatScope, "/app/chat-303");
  assert.equal(resumeCtrl.state.status, Ctrl.STATUS.AWAITING_MANUAL_ACTIONS);
  assert.equal(drawerOpened, 1);
  assert.equal(stagedUnsentPrompts.length, 0);

  const doneRes = await resumeCtrl.completeManualActionsGate("Verified via test.");
  assert.equal(doneRes.ok, true);
  assert.equal(resumeCtrl.state.status, Ctrl.STATUS.COMPLETED);
  assert.ok(ledgerOps.some((o) => o.op === "complete" && o.sprintId === "sp-stage4-gate"));

  const stagedComposerCalls = [];
  const failCtrl = new Ctrl({
    tabId: 404,
    pathScope: "/app/chat-404",
    sessionStore: new MemSessionStorage(),
    enableBackgroundHeartbeat: false,
    maxTestRepairAttempts: 1,
    sleepFn: async () => {},
    injector: {
      workspaceFiles: [],
      promptTemplates: null,
      recordSprintFailureLog: () => {},
      stageSpecsInComposer: async (specs, prompt) => stagedComposerCalls.push({ specs, prompt }),
    },
    bridge: {
      getLastTestOutput: async (prov) => ({
        ok: true,
        data: { output: `Scoped log for ${prov.chatScope}\n` },
      }),
    },
  });
  failCtrl.state.testRepairAttempts = 1;
  const haltNext = await failCtrl._handleFailedTestGate({
    gateKind: "batch",
    gateLabel: "Batch b1 (gemx)",
    batchId: "b1",
    testResult: { ran: true, ok: false, failed_projects: ["chatx"] },
  });
  assert.equal(haltNext, null);
  assert.equal(failCtrl.state.status, Ctrl.STATUS.HALTED_MAX_DEBUG);
  assert.equal(stagedComposerCalls.length, 1);
  assert.match(stagedComposerCalls[0].specs[0].content, /Scoped log for \/app\/chat-404/);
});

test("test_mutateSprintBatch_syncPruneAndQRepair", async () => {
  const Cfg = GemxConfig;
  const Ctrl = SprintController;

  const sentOutbound = [];
  const stagedUnsent = [];
  const notices = [];
  let turnList = [];
  let ingestBehavior = "quarantine_422";
  let serverLedgerBatches = [
    { id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["tasks/lib/A.py"], run_tests: true, prompt: "Build A" },
    { id: "B2", title: "Batch 2", gear: "HIGH", expected_files: ["tasks/lib/B.py"], run_tests: true, prompt: "Build B" },
    { id: "B3", title: "Batch 3", gear: "MED", expected_files: ["chatx/lib/C.js"], run_tests: true, prompt: "Build C" },
    { id: "B4", title: "Batch 4", gear: "MED", expected_files: ["chatx/lib/D.js"], run_tests: true, prompt: "Build D" },
  ];

  const ctrl = new Ctrl({
    sessionStore: new MemSessionStorage(),
    enableBackgroundHeartbeat: false,
    sleepFn: async () => {},
    getTurns: () => turnList,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    injector: {
      workspaceFiles: [],
      promptTemplates: null,
      recordAppliedHashes: () => {},
      stageRetryPromptInComposer: async (txt) => stagedUnsent.push(txt),
    },
    bridge: {
      getPrompts: async () => ({ ok: true, data: { prompts: {} } }),
      sprintLedger: async () => ({ ok: true, data: { ok: true } }),
      reconcileSprint: async () => ({
        ok: true,
        status: 200,
        data: {
          ok: true,
          has_ledger: true,
          sprint_id: "sp-2c-r2",
          current_batch_index: 1,
          all_batches_complete: false,
          all_expected_verified: false,
          verified_files: [],
          missing_files: ["tasks/lib/B1.py"],
          pending_parts: [],
          ledger: {
            sprint_id: "sp-2c-r2",
            current_batch_index: 1,
            batches: serverLedgerBatches,
          },
        },
      }),
      ingestCapture: async () => {
        if (ingestBehavior === "quarantine_422") {
          return {
            ok: false,
            status: 422,
            data: {
              quarantined: true,
              quarantine: { files_dir: "tasks/data/.quarantine/files", error_count: 1 },
              errors: [{ rel_path: "tasks/lib/B1.py", line: 19, message: "Overlapping hunks" }],
              error: "Overlapping hunks between Class and Class.method in B1.py",
            },
          };
        }
        return {
          ok: true,
          status: 200,
          data: { counts: { FILE: 1 }, written_files: ["tasks/lib/B1.py"] },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === Cfg.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: turnList.length, modelCount: turnList.length, lastTurnFp: { count: turnList.length, tail: "" }, ts: 100 };
      }
      if (msg.type === Cfg.MSG.STAGE_AND_SEND_IN_TAB) {
        sentOutbound.push(msg);
        ctrl.pauseSprint("Inspecting after 1-round repair send.");
        return { ok: true, sent: true, statusCode: Cfg.PICKER_STATUS.VERIFIED };
      }
      return { ok: true };
    },
  });

  ctrl.state.plan = {
    sprint_id: "sp-2c-r2",
    title: "Sprint 2C-R2 Sync & Prune",
    target_projects: ["tasks", "chatx"],
    batches: serverLedgerBatches.map((b) => ({ ...b })),
    currentBatchIndex: 3,
    authorizedControlPlaneFiles: [],
  };
  ctrl.state.completedBatchIds = ["B1", "B2", "B3", "B4", "stale-orphan-id"];
  ctrl.state.skippedBatchIds = ["B3"];

  // 1. mutateSprintBatch('start_here', 'B2') prunes B2, B3, B4, and orphans from completedBatchIds
  const mutRes = await ctrl.mutateSprintBatch("start_here", "B2");
  assert.equal(mutRes.ok, true);
  assert.deepEqual(ctrl.state.completedBatchIds, ["B1"]);
  assert.deepEqual(ctrl.state.skippedBatchIds, []);
  assert.equal(ctrl.state.plan.currentBatchIndex, 1);

  // 2. applyServerSprintUpdates applies manual Mode B SPRINT_UPDATE idempotently
  const splitUpd = {
    op: "split_current",
    current_batch: { id: "B2A", title: "Batch 2A", expected_files: ["tasks/lib/B1.py"] },
    insert_batches: [{ id: "B2B", title: "Batch 2B", gear: "MED", expected_files: ["tasks/lib/B2.py"], run_tests: true, prompt: "Build B2" }],
  };
  assert.equal(ctrl.applyServerSprintUpdates([splitUpd]), true);
  assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1", "B2A", "B2B", "B3", "B4"]);
  assert.equal(ctrl.applyServerSprintUpdates([splitUpd]), false);

  // 3. _reconcileCurrentBatchWithDisk syncs new server ledger batches (e.g. B2C inserted via CLI)
  serverLedgerBatches = [
    { id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["tasks/lib/A.py"], run_tests: true, prompt: "A" },
    { id: "B2A", title: "Batch 2A", gear: "HIGH", expected_files: ["tasks/lib/B1.py"], run_tests: true, prompt: "B1" },
    { id: "B2B", title: "Batch 2B", gear: "MED", expected_files: ["tasks/lib/B2.py"], run_tests: true, prompt: "B2" },
    { id: "B2C", title: "Batch 2C", gear: "MED", expected_files: ["tasks/lib/B3.py"], run_tests: true, prompt: "B3" },
    { id: "B3", title: "Batch 3", gear: "MED", expected_files: ["chatx/lib/C.js"], run_tests: true, prompt: "C" },
    { id: "B4", title: "Batch 4", gear: "MED", expected_files: ["chatx/lib/D.js"], run_tests: true, prompt: "D" },
  ];
  await ctrl._reconcileCurrentBatchWithDisk();
  assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1", "B2A", "B2B", "B2C", "B3", "B4"]);

  // 4. Resume from PAUSED_QUARANTINE with wedged _loopRunning=true resets counters & launches 1-round Quarantine repair
  turnList = [
    makeTurnFromRawBlock(
      5,
      "[PATCH:tasks/lib/B1.py]\n@@ insert_before Cls\nX = 1\n@@ replace Cls.m\ndef m(self): pass\n[/PATCH:tasks/lib/B1.py]"
    ),
  ];
  ctrl.state.batchStartTurnNumber = 2;
  ctrl.state.manifestTurnNumber = 1;
  ctrl.state.status = Ctrl.STATUS.PAUSED_QUARANTINE;
  ctrl.state.syntaxRepairAttempts = 3;
  ctrl.state.inQuarantineRepair = true;
  ctrl._loopRunning = true;

  await ctrl.resumeSprint();
  assert.equal(sentOutbound.length, 1, "1st Resume quarantine hit must auto-send 1-round repair prompt");
  assert.match(sentOutbound[0].prompt, /Overlapping hunks/);
  assert.equal(stagedUnsent.length, 0);

  // 5. Second Resume when 1-round Quarantine repair was ALREADY attempted stages unsent + error toast with Turn & file
  ctrl.state.status = Ctrl.STATUS.PAUSED_QUARANTINE;
  ctrl._loopRunning = true;
  const secondResume = await ctrl.resumeSprint();
  assert.equal(secondResume, false);
  assert.equal(sentOutbound.length, 1, "Must NOT auto-send a 2nd quarantine repair loop");
  assert.equal(stagedUnsent.length, 1);
  assert.match(stagedUnsent[0], /Overlapping hunks/);
  assert.ok(
    notices.some(
      (n) => n.isErr === true && n.msg.includes("Turn #5") && n.msg.includes("tasks/lib/B1.py")
    ),
    "Must display clear error toast naming Turn #5 and tasks/lib/B1.py"
  );
});

test("test_waitForTurnStreamToSettle_longAndStall", async () => {
  let fakeClock = 1000;
  let pollIdx = 0;
  const polls = [
    // Active streaming across >420 seconds (surpassing legacy 360s wall-clock cutoff)
    { hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: true, thinkingActive: false, visibleChars: 120, thoughtChars: 40, pageState: "STREAMING" },
    { hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: true, thinkingActive: false, visibleChars: 2400, thoughtChars: 40, pageState: "STREAMING" },
    { hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: false, thinkingActive: false, hasBottomActionBar: true, visibleChars: 4800, thoughtChars: 40, pageState: "COMPLETE" },
    { hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: false, thinkingActive: false, hasBottomActionBar: true, visibleChars: 4800, thoughtChars: 40, pageState: "COMPLETE" },
  ];

  const ctrlLong = new SprintController({
    sessionStore: null,
    pollIntervalMs: 1000,
    quiescenceMs: 500,
    frozenStreamStallMs: 5000,
    nowFn: () => fakeClock,
    sleepFn: async () => {
      fakeClock += pollIdx <= 2 ? 210000 : 800;
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        const out = polls[Math.min(pollIdx, polls.length - 1)];
        pollIdx++;
        return out;
      }
      return { ok: true };
    },
  });

  const longRes = await ctrlLong._waitForTurnStreamToSettle({ userCount: 0, modelCount: 0 }, ctrlLong._runEpoch);
  assert.equal(longRes.ok, true, "Must never cut off active generation at 360s wall clock");
  assert.ok(fakeClock > 420000);

  // Frozen socket stall: mounted with 0 visibleChars/thoughtChars, stopVisible=false, thinkingActive=false for >= frozenStreamStallMs
  let stallClock = 1000;
  const ctrlStall = new SprintController({
    sessionStore: null,
    pollIntervalMs: 1000,
    frozenStreamStallMs: 4000,
    nowFn: () => stallClock,
    sleepFn: async (ms) => {
      stallClock += ms;
    },
    runtimeMessenger: async () => ({
      hasNewUserTurn: true,
      hasNewModelTurn: true,
      stopVisible: false,
      thinkingActive: false,
      hasBottomActionBar: false,
      visibleChars: 0,
      thoughtChars: 0,
      pageState: "COMPLETE",
    }),
  });
  const stallRes = await ctrlStall._waitForTurnStreamToSettle({ userCount: 0, modelCount: 0 }, ctrlStall._runEpoch);
  assert.equal(stallRes.ok, false);
  assert.equal(stallRes.reason, "FROZEN_STREAM_STALL");

  // Guard: _buildStreamRetryNextStep MUST NEVER auto-submit a retry while stopVisible === true
  const stopRetryStep = ctrlStall._buildStreamRetryNextStep(
    "transient socket warning",
    { hasNewUserTurn: true, stopVisible: true },
    null
  );
  assert.equal(stopRetryStep, null);
  assert.equal(ctrlStall.state.status, SprintController.STATUS.PAUSED_STREAM_ERROR);
});

test("test_mutateSprintBatch_startHere", async () => {
  let ingestCalls = 0;
  const sentPrompts = [];
  const turn3 = makeTurnFromRawBlock(3, "[PATCH:chatx/lib/A.js]\n@@ replace A.x\nx(){}\n[/PATCH:chatx/lib/A.js]");
  const turn4 = makeTurnFromRawBlock(4, "[PATCH:chatx/lib/B.js]\n@@ replace B.y\ny(){}\n[/PATCH:chatx/lib/B.js]");
  const ctrl = new SprintController({
    sessionStore: new MemSessionStorage(), enableBackgroundHeartbeat: false, sleepFn: async () => {},
    getTurns: () => [turn3, turn4],
    bridge: {
      sprintLedger: async () => ({ ok: true, data: { ok: true } }),
      reconcileSprint: async () => ({ ok: true, data: { has_ledger: true, verified_files: [], missing_files: ["chatx/lib/C.js"], pending_parts: [] } }),
      ingestCapture: async () => { ingestCalls += 1; return { ok: true, status: 200, data: { counts: { PATCH: 1 } } }; },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return { userCount: 4, modelCount: 4, lastTurnFp: { count: 4, tail: "" }, ts: 100 };
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) { sentPrompts.push(msg.prompt); ctrl.pauseSprint("done"); return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED }; }
      return { ok: true };
    },
  });
  ctrl.state.plan = {
    sprint_id: "sp-sh-skip", title: "Start Here Skip", target_projects: ["chatx"], currentBatchIndex: 0, authorizedControlPlaneFiles: [],
    batches: [
      { id: "B1", title: "B1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" },
      { id: "B2", title: "B2", gear: "HIGH", expected_files: ["chatx/lib/C.js"], prompt: "Build C" },
    ],
  };
  ctrl.state.batchStartTurnNumber = 1;
  ctrl._quarantinedBlockIds = new Set([turn4.captureBlocks[0].blockId]);
  const res = await ctrl.mutateSprintBatch("start_here", "B2");
  assert.equal(res.ok, true);
  assert.equal(ctrl.state.batchStartTurnNumber, 4);
  assert.equal(ctrl.state.skippedHistoricalBlockIds.includes(turn3.captureBlocks[0].blockId), true);
  assert.equal(ctrl.state.skippedHistoricalBlockIds.includes(turn4.captureBlocks[0].blockId), true);
  await ctrl.resumeSprint();
  assert.equal(ingestCalls, 0);
  assert.equal(sentPrompts.length, 1);
  assert.match(sentPrompts[0], /Build C/);
});
