import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";

test("test_pauseSprint_cancelsInFlightFinalGate", async () => {
  const notices = [];
  let resolveStaleRunTests = null;
  let runTestsCallCount = 0;

  const manifest = {
    sprint_id: "sp-loop-runid",
    title: "LoopRunId Cancellation",
    target_projects: ["chatx", "tasks"],
    batches: [
      {
        id: "B1",
        title: "Batch 1",
        gear: "MED",
        expected_files: ["chatx/lib/Demo.js"],
        run_tests: true,
        prompt: "Build Demo.",
      },
    ],
  };

  const ctrl = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    bridge: {
      reconcileSprint: async () => ({
        ok: true,
        data: {
          has_ledger: true,
          all_batches_complete: true,
          verified_files: ["chatx/lib/Demo.js"],
          missing_files: [],
          pending_parts: [],
        },
      }),
      runTests: (opts) => {
        runTestsCallCount += 1;
        assert.equal(opts.allProjects, false);
        assert.deepEqual(opts.projects, ["chatx", "tasks"]);
        if (runTestsCallCount === 1) {
          return new Promise((resolve) => {
            resolveStaleRunTests = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          data: {
            test_result: {
              ran: true,
              ok: true,
              projects: ["chatx", "tasks"],
              project_results: { chatx: { ok: true }, tasks: { ok: true } },
            },
          },
        });
      },
      completeSprint: async () => ({ ok: true, data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" } }),
    },
  });

  const firstRunPromise = ctrl.startSprintFromManifest(manifest);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(runTestsCallCount, 1);
  assert.equal(ctrl.state.inFinalAllGate, true);
  assert.equal(ctrl._loopRunning, true);

  assert.equal(ctrl.pauseSprint("Operator paused final gate."), true);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(ctrl._loopRunning, false);

  const resumeRes = await ctrl.resumeSprint();
  assert.equal(resumeRes, true);
  assert.equal(runTestsCallCount, 2);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(
    notices.some((n) => n.msg.includes("already actively running")),
    false
  );

  resolveStaleRunTests({
    ok: true,
    status: 200,
    data: { test_result: { ran: true, ok: false, failed_projects: ["chatx"] } },
  });
  await firstRunPromise;
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(ctrl._loopRunning, false);
});

test("test_promoteStagedComposerSend_andRollback", async () => {
  const notices = [];
  let stageShouldFail = true;

  const ctrl = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 100 };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        if (stageShouldFail) {
          return {
            ok: false,
            staged: false,
            sent: false,
            error: "Timed out after 15000ms waiting for Gemini .ql-editor.",
          };
        }
        return {
          ok: false,
          staged: true,
          sent: false,
          statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
          logMsg: "Picker menu closed",
        };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        return {
          pageState: "COMPLETE",
          hasNewUserTurn: true,
          hasNewModelTurn: true,
          stopVisible: false,
          thinkingActive: false,
          hasBottomActionBar: true,
          visibleChars: 80,
          thoughtChars: 0,
          activeErrorTexts: [],
        };
      }
      return { ok: true };
    },
  });

  const seedResFail = await ctrl.startSeedDiscovery({
    sprint_id: "sp-stage-abort",
    title: "Stage Abort Seed",
    target_projects: ["chatx"],
    prompt: "Discover seams.",
  });
  assert.equal(seedResFail, false);
  assert.equal(ctrl.state.status, SprintController.STATUS.IDLE);
  assert.equal(ctrl.hasSeed(), false);
  assert.equal(ctrl._loopRunning, false);

  stageShouldFail = false;
  await ctrl.startSeedDiscovery({
    sprint_id: "sp-stage-kept",
    title: "Stage Kept Seed",
    target_projects: ["chatx"],
    prompt: "Discover seams.",
  });
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(ctrl.hasSeed(), true);
  assert.ok(ctrl.state.stagedBySprintInComposer);

  const seeded = await ctrl.seedDiscoveryFromLaunch({
    seedManifest: {
      sprint_id: "sp-open-and-stage",
      title: "Open & Stage Seed",
      target_projects: ["core", "chatx"],
      gear: "HIGH",
      prompt: "Inspect files.",
    },
    seedPrompt: "[HIGH]\n### STAGE-0 SEED PROMPT",
    staged: true,
    sent: false,
  });
  assert.equal(seeded, true);
  assert.equal(ctrl._loopRunning, false);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(ctrl.isStagedSprintPrompt("[HIGH]\n### STAGE-0 SEED PROMPT"), true);
  assert.equal(ctrl.isStagedSprintPrompt("Unrelated manual question"), false);

  const promoted = ctrl.promoteStagedComposerSend("[HIGH]\n### STAGE-0 SEED PROMPT");
  assert.equal(promoted, true);
  assert.equal(ctrl.state.status, SprintController.STATUS.DISCOVERING);
  assert.equal(ctrl.state.stagedBySprintInComposer, null);
  if (ctrl._activeLoopPromise) await ctrl._activeLoopPromise;
});

test("test_resolveStage4Scope_targetsAndAllOptIn", () => {
  const scoped = SprintController.resolveStage4Scope({
    target_projects: ["core", "./chatx", "config"],
    batches: [{ expected_files: ["Makefile"] }],
  });
  assert.equal(scoped.allProjects, false);
  assert.equal(scoped.projects.includes("config"), false);
  assert.deepEqual(
    new Set(scoped.projects),
    new Set(["core", "tasks", "chatx", "audio", "compactorx"])
  );

  const explicitAll = SprintController.resolveStage4Scope({
    target_projects: ["chatx"],
    all_projects: true,
  });
  assert.equal(explicitAll.allProjects, true);
  assert.equal(explicitAll.label, "--all");
});

test("test_resumeSprint_chronologicalAppliedBlocks", async () => {
  const sharedApplied = new Set();
  const blockUpdates = [];
  const ingestedPayloads = [];
  const sentPrompts = [];
  const testRuns = [];
  let failNextIngest = true;

  const turns = [
    {
      turnNumber: 2,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "b-t2-superseded",
          turnNumber: 2,
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["FILE"],
          filePaths: ["chatx/lib/TargetA.js"],
          patchPaths: [],
          rawText: "[FILE:chatx/lib/TargetA.js]\nexport const v = 1;\n[/FILE:chatx/lib/TargetA.js]",
        },
      ],
    },
    {
      turnNumber: 3,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "b-t3-latest",
          turnNumber: 3,
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["FILE", "PATCH", "RFQ"],
          filePaths: ["chatx/lib/TargetA.js", "chatx/lib/TargetB.js"],
          patchPaths: ["chatx/lib/TargetB.js"],
          rawText:
            "[FILE:chatx/lib/TargetA.js]\nexport const v = 2;\n[/FILE:chatx/lib/TargetA.js]\n" +
            "[PATCH:chatx/lib/TargetB.js]\n@@ replace fnB\nexport function fnB() { return 2; }\n[/PATCH:chatx/lib/TargetB.js]",
        },
      ],
    },
  ];

  const bridge = {
    async reconcileSprint() {
      return {
        ok: true,
        status: 200,
        data: {
          has_ledger: true,
          all_batches_complete: false,
          all_expected_verified: ingestedPayloads.length > 0,
          verified_files: ingestedPayloads.length > 0 ? ["chatx/lib/TargetA.js", "chatx/lib/TargetB.js"] : [],
          pending_parts: [],
        },
      };
    },
    async ingestCapture(rawText) {
      if (failNextIngest) {
        return { ok: false, status: 500, error: "Temporary disk lock" };
      }
      ingestedPayloads.push(rawText);
      return {
        ok: true,
        status: 200,
        data: {
          counts: { FILE: 1, PATCH: 1, RFQ: 1 },
          written_files: ["chatx/lib/TargetA.js", "chatx/lib/TargetB.js"],
          updated_sha12: { "chatx/lib/TargetA.js": "111122223333", "chatx/lib/TargetB.js": "444455556666" },
        },
      };
    },
    async runTests(opts) {
      testRuns.push(opts);
      return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
    },
    async sprintLedger() {
      return { ok: true, status: 200, data: {} };
    },
    async completeSprint() {
      return { ok: true, status: 200, data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" } };
    },
  };

  let refreshCalls = 0;
  const ctrl = new SprintController({
    bridge,
    sessionStore: null,
    appliedBlockIds: sharedApplied,
    getTurns: () => turns,
    onRefreshDom: () => {
      refreshCalls++;
    },
    onBlockStateUpdate: (blockId, patch) => blockUpdates.push({ blockId, patch }),
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) sentPrompts.push(msg.promptText);
      return { ok: true, sent: true };
    },
    sleepFn: async () => {},
  });

  ctrl.state = {
    ...SprintController.createDefaultState(),
    status: SprintController.STATUS.PAUSED_STREAM_ERROR,
    manifestTurnNumber: 1,
    batchStartTurnNumber: 1,
    plan: {
      sprint_id: "p07-resume-sync",
      title: "P0-7 Resume Sync",
      target_projects: ["chatx"],
      batches: [
        {
          id: "1",
          title: "Batch 1",
          gear: "MED",
          projects: ["chatx"],
          expected_files: ["chatx/lib/TargetA.js", "chatx/lib/TargetB.js"],
          run_tests: true,
          prompt: "Implement TargetA and TargetB.",
        },
      ],
      currentBatchIndex: 0,
      authorizedControlPlaneFiles: ["chatx/lib/TargetA.js", "chatx/lib/TargetB.js"],
    },
    pendingOutbound: {
      gear: "MED",
      prompt: "[MED] Stale stream retry prompt that must NOT fire!",
      fileSpecs: [],
      outboundKind: "stream_retry",
    },
  };

  // 1. Non-200 ingest MUST NOT stamp appliedBlockIds or lastProcessedTurnNumber
  await ctrl._evaluateSettledTurn({ hasNewUserTurn: true, hasNewModelTurn: true }, null);
  assert.equal(sharedApplied.has("b-t3-latest"), false);
  assert.equal(ctrl.state.lastProcessedTurnNumber, 0);

  // 2. Resume after timeout refreshes DOM, skips superseded Turn 2 TargetA, applies Turn 3, clears stream_retry, and runs tests
  failNextIngest = false;
  ctrl.state.status = SprintController.STATUS.PAUSED_STREAM_ERROR;
  await ctrl.resumeSprint();

  assert.ok(refreshCalls >= 1, "resumeSprint must call onRefreshDom() before pendingOutbound");
  assert.equal(sentPrompts.length, 0, "Must NEVER re-send stale stream_retry when settled turn completed code");
  assert.equal(ingestedPayloads.length, 1, "Superseded Turn 2 write must be skipped while Turn 3 applies");
  assert.equal(sharedApplied.has("b-t3-latest"), true);
  assert.equal(ctrl.state.lastProcessedTurnNumber, 3);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(testRuns.length, 2);

  const busyUpdate = blockUpdates.find(
    (u) => u.blockId === "b-t3-latest" && u.patch.busy === true && u.patch.badgeText.includes("Auto-Sprint applying via hodo")
  );
  const doneUpdate = blockUpdates.find(
    (u) => u.blockId === "b-t3-latest" && u.patch.busy === false && u.patch.badgeText.includes("1 FILE, 1 PATCH, 1 RFQ")
  );
  assert.ok(busyUpdate, "Must emit live Mode B busy status before Auto-Sprint ingest");
  assert.ok(doneUpdate, "Must surface FILE, PATCH, and RFQ counts on Auto-Sprint receipt");
});

test("test_virtualScroll_watermarkBypassAndSig", async () => {
  const probeCalls = [];
  const readCalls = [];
  const sentMsgs = [];
  let liveTurns = [];

  const ctrl = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    getTurns: () => liveTurns,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) sentMsgs.push(msg);
      return { ok: true, staged: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
    },
    bridge: {
      reconcileSprint: async () => ({
        ok: true,
        data: { has_ledger: true, all_batches_complete: false, all_expected_verified: false, verified_files: [], pending_parts: [] },
      }),
      runProbe: async (raw) => {
        probeCalls.push(raw);
        return { ok: true, data: { formatted_reply: "### [PROBE] Results\nok", file_specs: [] } };
      },
      readFiles: async (opts) => {
        readCalls.push(opts.files);
        return { ok: true, data: { formatted_reply: "### [READ] Results\nok", files: [], file_specs: [] } };
      },
    },
  });

  ctrl.state = {
    ...SprintController.createDefaultState(),
    status: SprintController.STATUS.RUNNING,
    manifestTurnNumber: 4,
    batchStartTurnNumber: 12,
    lastProcessedTurnNumber: 18,
    plan: {
      sprint_id: "sp-vscroll-wm",
      title: "Virtual Scroll Watermark",
      target_projects: ["chatx"],
      currentBatchIndex: 0,
      batches: [{ id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/VScroll.js"], prompt: "Go" }],
    },
  };

  // 1. Combined READ+PROBE at SprintController:2451 bypasses virtual-scroll turnNumber <= lastProcessedTurnNumber
  liveTurns = [
    {
      turnNumber: 5,
      isStreaming: false,
      responseText: "Checking symbols via virtual-scroll re-indexed turn.",
      captureBlocks: [
        {
          blockId: "b-comb-vscroll-5",
          isCaptureBlock: true,
          allTagsClosed: true,
          hasReadBlock: true,
          isProbeBlock: true,
          channels: ["READ", "PROBE"],
          readPaths: ["AGENTS.md"],
          rawText: "[READ]\nAGENTS.md\n[/READ]\n[PROBE]\ncmd: ls gemx\n[/PROBE]",
        },
      ],
    },
  ];

  const combStep = await ctrl._maybeEvaluateCombinedBatchReadAndProbe();
  assert.equal(combStep?.type, "SEND_OUTBOUND");
  assert.equal(probeCalls.length, 1);
  assert.deepEqual(readCalls, [["AGENTS.md"]]);
  assert.ok(ctrl.state.lastProcessedTurnSig.length === 16);

  // Repeat evaluation on the exact same turn signature is deduplicated
  assert.equal(await ctrl._maybeEvaluateCombinedBatchReadAndProbe(), undefined);
  assert.equal(readCalls.length, 1);

  // 2. Resume at SprintController:3534 recognizes a new virtual-scroll settled turn even when turnNumber <= lastProcessedTurnNumber
  ctrl.state.status = SprintController.STATUS.PAUSED;
  ctrl.state.inTestRepair = true;
  liveTurns = [
    {
      turnNumber: 5,
      isStreaming: false,
      responseText: "Follow-up repair discovery read on sliding-window turn 5.",
      captureBlocks: [
        {
          blockId: "b-resume-read-5",
          isCaptureBlock: true,
          allTagsClosed: true,
          isReadOnlyDiscoveryBlock: true,
          hasReadBlock: true,
          channels: ["READ"],
          readPaths: ["Makefile"],
          rawText: "[READ]\nMakefile\n[/READ]",
        },
      ],
    },
  ];
  ctrl._pollTurnStream = async () => ({ ok: false, error: "stop_after_reply" });
  ctrl.maxStreamRetries = 0;

  await ctrl.resumeSprint();
  assert.deepEqual(readCalls, [["AGENTS.md"], ["Makefile"]]);
  assert.equal(sentMsgs.length, 1);
});
