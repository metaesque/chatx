import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import {
  MemSessionStorage,
  makeTurnFromRawBlock,
  defaultSettledPollsForTurn,
  createScriptedHarness,
} from "./SprintControllerTestHarness.js";

test("test_flow_sendPollOrphanGateAndSliceRepair", async () => {
  // 1. Transient SEND_ERROR where _pollTurnStream shows turn already accepted -> ZERO second stage-and-send
  let sendCallsAccepted = 0;
  const sleepDurations = [];
  const fullBlock = "[FILE:chatx/lib/RetryMod.js]\nexport const R = 1;\n[/FILE:chatx/lib/RetryMod.js]";
  const hAccepted = createScriptedHarness(
    async () => ({ turn: null }),
    {
      onStageAndSend: async () => {
        sendCallsAccepted++;
        hAccepted.turns.push(makeTurnFromRawBlock(1, fullBlock));
        hAccepted.setPolls([
          {
            pageState: "STREAMING",
            userCount: 1,
            modelCount: 1,
            hasNewUserTurn: true,
            hasNewModelTurn: true,
            stopVisible: true,
            thinkingActive: false,
            uploadInProgress: false,
            hasBottomActionBar: false,
            visibleChars: 40,
            thoughtChars: 10,
            activeErrorTexts: [],
          },
          ...defaultSettledPollsForTurn(1, true).slice(2),
        ]);
        return {
          ok: false,
          sent: false,
          statusCode: "VERIFIED",
          logMsg: "✓ Closed mode pill",
          error: "Transient DOM click race",
        };
      },
    }
  );
  const ctrlAccepted = new SprintController({
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async ingestCapture() {
        return {
          ok: true,
          status: 200,
          data: {
            counts: { FILE: 1 },
            written_files: ["chatx/lib/RetryMod.js"],
            updated_sha12: {},
            has_incomplete_parts: false,
            pending_parts: [],
          },
        };
      },
      async runTests() {
        return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
      },
    },
    injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: hAccepted.runtimeMessenger,
    sessionStore: null,
    getTurns: () => hAccepted.turns,
    getLedger: hAccepted.getLedger,
    sleepFn: async (ms) => { sleepDurations.push(ms); },
  });

  await ctrlAccepted.startSprintFromManifest({
    sprint_id: "accepted-poll-sprint",
    title: "Accepted Poll Sprint",
    target_projects: ["chatx"],
    batches: [{ id: "1", title: "RetryMod", gear: "MED", expected_files: ["chatx/lib/RetryMod.js"], prompt: "Go" }],
  });
  assert.equal(sendCallsAccepted, 1, "Must NOT double-send when poll shows prior send accepted");
  assert.equal(sleepDurations.includes(2000), true);
  assert.equal(ctrlAccepted.state.status, SprintController.STATUS.COMPLETED);

  // 2. Orphaned root /u/1/app sessionStorage adoption on Cmd+R reload onto /u/1/app/new_slug + notifyProbeCompleted from any paused state
  const orphanStore = new MemSessionStorage();
  orphanStore.setItem(
    "wmcGemxSprintState_v1::/u/1/app",
    JSON.stringify({
      ...SprintController.createDefaultState(),
      status: SprintController.STATUS.STREAMING,
      plan: {
        sprint_id: "orphan-reload-sprint",
        title: "Orphan Reload Sprint",
        target_projects: ["chatx"],
        batches: [{ id: "1", title: "B1", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }],
        currentBatchIndex: 0,
      },
    })
  );
  const reloadedFromOrphan = new SprintController({
    sessionStore: orphanStore,
    getPathScope: () => "/u/1/app/new_slug",
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        return { ok: false, error: "halt stream poll" };
      }
      return { ok: true };
    },
    sleepFn: async () => {},
  });
  assert.equal(reloadedFromOrphan.state.status, SprintController.STATUS.PAUSED);
  assert.equal(reloadedFromOrphan.state.plan.sprint_id, "orphan-reload-sprint");
  assert.equal(orphanStore.getItem("wmcGemxSprintState_v1::/u/1/app"), null);
  assert.ok(orphanStore.getItem("wmcGemxSprintState_v1::/u/1/app/new_slug"));

  reloadedFromOrphan.state.status = SprintController.STATUS.PAUSED_STREAM_ERROR;
  reloadedFromOrphan.maxStreamRetries = 0;
  const resumedFromPausedErr = await reloadedFromOrphan.notifyProbeCompleted({
    sent: true,
    baseline: { userCount: 1, modelCount: 0, ts: 100 },
  });
  assert.notEqual(resumedFromPausedErr, false);

  // 3. Adaptive softGateTokens (680k) + explicit maxTestRepairAttempts: 1 override + tracebackSlices forwarding
  assert.equal(
    new SprintController({ sessionStore: null }).maxTestRepairAttempts,
    GemxConfig.SPRINT.MAX_TEST_REPAIR_ATTEMPTS
  );

  const repairSpecCalls = [];
  const origBuildRepairSpec = PromptAttachmentInjector.buildSprintTestRepairSpec;
  PromptAttachmentInjector.buildSprintTestRepairSpec = function (opts) {
    repairSpecCalls.push(opts);
    return origBuildRepairSpec.call(this, opts);
  };

  try {
    let batchFailCount = 0;
    const hAdaptive = createScriptedHarness(
      async (_msg, nextTurnNum) => ({
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          "[FILE:chatx/lib/GateMod.js]\nexport const G = 1;\n[/FILE:chatx/lib/GateMod.js]"
        ),
      }),
      {
        initialLedger: {
          band: "GREEN",
          effectiveContextTokens: 690000,
          softGateTokens: 680000,
          hardWallTokens: 780000,
        },
      }
    );
    const ctrlAdaptive = new SprintController({
      bridge: {
        async getPrompts() { return { ok: true, data: { prompts: {} } }; },
        async ingestCapture() {
          return {
            ok: true,
            status: 200,
            data: {
              counts: { FILE: 1 },
              written_files: ["chatx/lib/GateMod.js"],
              updated_sha12: {},
              has_incomplete_parts: false,
              pending_parts: [],
            },
          };
        },
        async getLastTestOutput() {
          return {
            ok: true,
            data: {
              output: "AssertionError: 1 !== 2",
              traceback_slices: [
                {
                  rel_path: "chatx/lib/GateMod.js",
                  symbol: "GateMod",
                  start_line: 1,
                  end_line: 1,
                  failing_line: 1,
                  snippet: "export const G = 1;",
                  source: "export const G = 1;",
                  content: "export const G = 1;",
                },
              ],
            },
          };
        },
        async runTests() {
          batchFailCount++;
          return {
            ok: true,
            status: 200,
            data: {
              test_result: {
                ran: true,
                ok: false,
                projects: ["chatx"],
                failed_projects: ["chatx"],
                output: "",
              },
            },
          };
        },
      },
      maxTestRepairAttempts: 1,
      injector: new PromptAttachmentInjector({ sessionStore: null }),
      runtimeMessenger: hAdaptive.runtimeMessenger,
      sessionStore: null,
      getTurns: () => hAdaptive.turns,
      getLedger: hAdaptive.getLedger,
      sleepFn: async () => {},
    });

    assert.equal(ctrlAdaptive.maxTestRepairAttempts, 1);
    assert.equal(ctrlAdaptive.maxRepairAttempts, 3);

    await ctrlAdaptive.startSprintFromManifest({
      sprint_id: "adaptive-gate-sprint",
      title: "Adaptive Gate Sprint",
      target_projects: ["chatx"],
      batches: [{ id: "1", title: "GateMod", gear: "MED", expected_files: ["chatx/lib/GateMod.js"], prompt: "Go" }],
    });
    assert.equal(ctrlAdaptive.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
    assert.equal(hAdaptive.sentMessages.length, 0);

    hAdaptive.setLedger({ effectiveContextTokens: 300000 });
    await ctrlAdaptive.proceedOneMoreTurnHere();
    assert.equal(batchFailCount, 2);
    assert.equal(repairSpecCalls.length, 1);
    assert.equal(repairSpecCalls[0].attempt, 1);
    assert.equal(repairSpecCalls[0].maxAttempts, 1);
    assert.equal(repairSpecCalls[0].tracebackSlices[0].rel_path, "chatx/lib/GateMod.js");
    assert.equal(hAdaptive.sentMessages.length, 2);
    assert.equal(hAdaptive.sentMessages[1].fileSpecs[0].safeName, "last_test_output_1_try1.txt");
    assert.match(hAdaptive.sentMessages[1].prompt, /GateMod\.js/);
    assert.equal(ctrlAdaptive.state.status, SprintController.STATUS.HALTED_MAX_DEBUG);
  } finally {
    PromptAttachmentInjector.buildSprintTestRepairSpec = origBuildRepairSpec;
  }
});

test("test_reconcileSprint_skipsStalePartAndPromo", async () => {
  let cliAssembledPart2OnDisk = false;
  const reconcileCalls = [];
  const runTestsCalls = [];
  const recordedHashes = [];

  const harness = createScriptedHarness(async (_msg, nextTurnNum) => ({
    turn: makeTurnFromRawBlock(
      nextTurnNum,
      "[FILE:chatx/lib/ChunkedMod.js PART=1/2]\nexport const A = 1;\n[/FILE:chatx/lib/ChunkedMod.js]"
    ),
    ledgerPatch: { effectiveContextTokens: 775000, band: "YELLOW" },
  }));

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async reconcileSprint(opts) {
      reconcileCalls.push(opts);
      if (cliAssembledPart2OnDisk) {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            sprint_id: opts.sprintId,
            verified_files: ["chatx/lib/ChunkedMod.js"],
            missing_files: [],
            updated_sha12: { "chatx/lib/ChunkedMod.js": "assembled123" },
            pending_parts: [],
            has_incomplete_parts: false,
            assembled_part_receipts: [
              { rel_path: "chatx/lib/ChunkedMod.js", total_parts: 2, sha256_12: "assembled123" },
            ],
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          ok: true,
          sprint_id: opts.sprintId,
          verified_files: [],
          missing_files: ["chatx/lib/ChunkedMod.js"],
          updated_sha12: {},
          pending_parts: [],
          has_incomplete_parts: false,
          assembled_part_receipts: [],
        },
      };
    },
    async ingestCapture() {
      return {
        ok: true,
        status: 200,
        data: {
          counts: { FILE: 0 },
          written_files: [],
          updated_sha12: {},
          has_incomplete_parts: true,
          pending_parts: [
            {
              rel_path: "chatx/lib/ChunkedMod.js",
              received_parts: [1],
              next_part: 2,
              total_parts: 2,
            },
          ],
        },
      };
    },
    async runTests(opts) {
      runTestsCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: { test_result: { ran: true, ok: true, projects: ["chatx"] } },
      };
    },
  };

  const injector = new PromptAttachmentInjector({ bridge, sessionStore: null });
  const origRecordHashes = injector.recordAppliedHashes.bind(injector);
  injector.recordAppliedHashes = (map) => {
    recordedHashes.push(map);
    origRecordHashes(map);
  };

  const ctrl = new SprintController({
    bridge,
    injector,
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    sleepFn: async () => {},
  });

  await ctrl.startSprintFromManifest({
    sprint_id: "reconcile-part-sprint",
    title: "Reconcile Part Sprint",
    target_projects: ["chatx"],
    batches: [
      {
        id: "1A",
        title: "ChunkedMod",
        gear: "MED",
        expected_files: ["chatx/lib/ChunkedMod.js"],
        run_tests: true,
        prompt: "Emit ChunkedMod.",
      },
    ],
  });

  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(ctrl.state.pendingOutbound.outboundKind, "part_continue");
  assert.equal(harness.sentMessages.length, 1);

  cliAssembledPart2OnDisk = true;
  await ctrl.proceedOneMoreTurnHere();

  assert.equal(harness.sentMessages.length, 1);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.ok(reconcileCalls.length >= 2);
  assert.ok(reconcileCalls.at(-1).startedAtEpoch > 0);
  assert.deepEqual(reconcileCalls.at(-1).expectedFiles, ["chatx/lib/ChunkedMod.js"]);
  assert.equal(
    recordedHashes.some((m) => m["chatx/lib/ChunkedMod.js"] === "assembled123"),
    true
  );
  assert.equal(runTestsCalls.length, 2);

  let hodoDashQPromoted = false;
  const resumeSentMsgs = [];
  const resumeTestCalls = [];

  const ctrlResume = new SprintController({
    bridge: {
      async getPrompts() {
        return { ok: true, data: { prompts: {} } };
      },
      async reconcileSprint(opts) {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            sprint_id: opts.sprintId,
            verified_files: hodoDashQPromoted ? ["chatx/lib/Promoted.js"] : [],
            missing_files: hodoDashQPromoted ? [] : ["chatx/lib/Promoted.js"],
            updated_sha12: hodoDashQPromoted ? { "chatx/lib/Promoted.js": "promosha8888" } : {},
            pending_parts: [],
            has_incomplete_parts: false,
          },
        };
      },
      async runTests(opts) {
        resumeTestCalls.push(opts);
        return {
          ok: true,
          status: 200,
          data: { test_result: { ran: true, ok: true, projects: ["chatx"] } },
        };
      },
    },
    injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        resumeSentMsgs.push(msg);
      }
      return { ok: true, sent: true };
    },
    sessionStore: null,
    getTurns: () => [],
    getLedger: () => ({ band: "GREEN", effectiveContextTokens: 100000 }),
    sleepFn: async () => {},
  });

  ctrlResume.state = {
    ...SprintController.createDefaultState(),
    status: SprintController.STATUS.PAUSED_QUARANTINE,
    statusDetail: "Quarantined — fix in Emacs and run hodo -Q",
    inQuarantineRepair: true,
    syntaxRepairAttempts: 2,
    sprintStartedAtEpoch: 1763950000000,
    batchStartedAtEpoch: 1763950005000,
    plan: {
      sprint_id: "resume-q-sprint",
      title: "Resume Quarantine Sprint",
      target_projects: ["chatx"],
      batches: [
        {
          id: "1",
          title: "Promoted",
          gear: "MED",
          expected_files: ["chatx/lib/Promoted.js"],
          run_tests: true,
          prompt: "Implement Promoted.",
        },
      ],
      currentBatchIndex: 0,
      authorizedControlPlaneFiles: ["chatx/lib/Promoted.js"],
    },
    pendingOutbound: {
      gear: "MED",
      prompt: "[MED] Stale repair prompt",
      fileSpecs: [],
      outboundKind: "repair_syntax",
    },
  };

  hodoDashQPromoted = true;
  await ctrlResume.resumeSprint();

  assert.equal(resumeSentMsgs.length, 0, "Must skip re-prompting Gemini when hodo -Q already wrote files");
  assert.equal(ctrlResume.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(ctrlResume.state.inQuarantineRepair, false);
  assert.equal(resumeTestCalls.length, 2);
});

test("test_streamRetry_closedFenceAndUnpatchedDisk", async () => {
  const ingested = [];
  let testRunCount = 0;
  let stageSendCount = 0;
  const closedBlockRaw = "[FILE:chatx/lib/FenceOk.js]\nexport const F = 42;\n[/FILE:chatx/lib/FenceOk.js]";
  const closedTurn = makeTurnFromRawBlock(1, closedBlockRaw);

  let pollIdx = 0;
  const ctrl = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    maxStreamRetries: 1,
    maxTestRepairAttempts: 1,
    getTurns: () => [closedTurn],
    getLedger: () => ({ band: "GREEN", effectiveContextTokens: 80000 }),
    injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 100 };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stageSendCount += 1;
        return { ok: true, staged: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        pollIdx += 1;
        return {
          pageState: "ERROR_STREAM",
          hasNewUserTurn: true,
          hasNewModelTurn: false,
          stopVisible: false,
          thinkingActive: false,
          streamErrorDetected: true,
          activeErrorTexts: ["Something went wrong"],
        };
      }
      return { ok: true };
    },
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async ingestCapture(raw) {
        ingested.push(raw);
        return {
          ok: true,
          status: 200,
          data: {
            ingest_seq: 10,
            counts: { FILE: 1 },
            written_files: ["chatx/lib/FenceOk.js"],
            updated_sha12: { "chatx/lib/FenceOk.js": "aaaa11112222" },
          },
        };
      },
      async runTests() {
        testRunCount += 1;
        return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
      },
    },
  });

  await ctrl.startSprintFromManifest({
    sprint_id: "closed-fence-sprint",
    title: "Closed Fence Abort Retry",
    target_projects: ["chatx"],
    batches: [{ id: "1", title: "FenceOk", gear: "MED", expected_files: ["chatx/lib/FenceOk.js"], prompt: "Emit FenceOk." }],
  });

  assert.ok(pollIdx >= 1);
  assert.equal(stageSendCount, 1, "Closed Mode B fence must abort stream_retry and never re-send");
  assert.equal(ctrl.state.streamRetryCount, 0);
  assert.equal(ctrl.state.consecutiveStreamDrops, 0);
  assert.equal(ingested.length, 1);
  assert.equal(testRunCount, 2);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);

  // Unpatched-disk repair turn + Resume / evaluateIncompleteBatchFiles must NOT re-trigger RUN_BATCH_TESTS
  let repairTestRuns = 0;
  let turnSeq = 0;
  let diskSha12 = "bbbb11112222";
  let testsPass = false;
  const repairTurns = [];
  const ctrlRepair = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    maxTestRepairAttempts: 2,
    getTurns: () => repairTurns,
    getLedger: () => ({ band: "GREEN", effectiveContextTokens: 90000 }),
    injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: turnSeq, modelCount: turnSeq, lastTurnFp: { count: turnSeq, tail: "" }, ts: 200 };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        turnSeq += 1;
        if (turnSeq === 1) {
          repairTurns.push(makeTurnFromRawBlock(1, "[FILE:chatx/lib/Broken.js]\nexport const B = 1;\n[/FILE:chatx/lib/Broken.js]"));
        } else {
          repairTurns.push({
            turnNumber: 2,
            isStreaming: false,
            hasBottomActionBar: true,
            rawVisibleText: "I analyzed the failure above without emitting a patch block.",
            responseText: "I analyzed the failure above without emitting a patch block.",
            proseOnlyText: "I analyzed the failure above without emitting a patch block.",
            visibleOutputChars: 62,
            captureBlocks: [],
          });
        }
        return { ok: true, staged: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        return {
          pageState: "COMPLETE",
          hasNewUserTurn: true,
          hasNewModelTurn: true,
          stopVisible: false,
          thinkingActive: false,
          hasBottomActionBar: true,
          visibleChars: 62,
          thoughtChars: 0,
          activeErrorTexts: [],
        };
      }
      return { ok: true };
    },
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async reconcileSprint(opts) {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            sprint_id: opts.sprintId,
            verified_files: turnSeq >= 1 ? ["chatx/lib/Broken.js"] : [],
            missing_files: turnSeq >= 1 ? [] : ["chatx/lib/Broken.js"],
            updated_sha12: turnSeq >= 1 ? { "chatx/lib/Broken.js": diskSha12 } : {},
            pending_parts: [],
            has_incomplete_parts: false,
          },
        };
      },
      async ingestCapture() {
        return {
          ok: true,
          status: 200,
          data: {
            ingest_seq: 21,
            counts: { FILE: 1 },
            written_files: ["chatx/lib/Broken.js"],
            updated_sha12: { "chatx/lib/Broken.js": diskSha12 },
          },
        };
      },
      async runTests() {
        repairTestRuns += 1;
        if (testsPass) {
          return {
            ok: true,
            status: 200,
            data: { test_result: { ran: true, ok: true, test_run_id: 40 + repairTestRuns, ingest_seq: 22, projects: ["chatx"] } },
          };
        }
        return {
          ok: true,
          status: 200,
          data: {
            test_result: {
              ran: true,
              ok: false,
              test_run_id: 30 + repairTestRuns,
              ingest_seq: 21,
              failed_projects: ["chatx"],
              output: "FAIL: TestBroken\nAssertionError: 1 !== 2\n",
            },
          },
        };
      },
    },
  });

  await ctrlRepair.startSprintFromManifest({
    sprint_id: "unpatched-retest-guard",
    title: "Unpatched Retest Guard",
    target_projects: ["chatx"],
    batches: [{ id: "1", title: "Broken", gear: "MED", expected_files: ["chatx/lib/Broken.js"], prompt: "Emit Broken." }],
  });

  assert.equal(repairTestRuns, 1, "Zero-block repair turn must pause without re-running tests");
  assert.equal(ctrlRepair.state.status, SprintController.STATUS.PAUSED);

  // Resuming while Broken.js on disk is still unpatched must block RUN_BATCH_TESTS via evaluateIncompleteBatchFiles
  await ctrlRepair.resumeSprint();
  assert.equal(repairTestRuns, 1, "Must NOT re-run RUN_BATCH_TESTS when disk digest has not changed since failed test");
  assert.equal(ctrlRepair.state.status, SprintController.STATUS.PAUSED);
  assert.match(ctrlRepair.state.statusDetail, /no new Mode B disk writes landed/i);

  // Once a real disk write mutates Broken.js digest, Resume runs tests and completes
  diskSha12 = "cccc33334444";
  testsPass = true;
  await ctrlRepair.resumeSprint();
  assert.equal(repairTestRuns, 3);
  assert.equal(ctrlRepair.state.status, SprintController.STATUS.COMPLETED);
});
