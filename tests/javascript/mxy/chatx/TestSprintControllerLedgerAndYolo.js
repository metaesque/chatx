import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { ProbeCardController } from "../../../../lib/javascript/mxy/chatx/ProbeCardController.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import {
  F5,
  MemSessionStorage,
  unwrapCaptureFenceForMockBridge,
  makeTurnFromRawBlock,
  buildSampleManifest,
  defaultSettledPollsForTurn,
  createScriptedHarness,
} from "./SprintControllerTestHarness.js";

test("test_flow_baselineUnwrapAndSeedIdempotency", async () => {
  const fullMv3Baseline = {
    userCount: 4,
    modelCount: 4,
    lastUserUid: "u-4",
    lastUserMessageId: "q_msg_4",
    lastUserFp: { count: 4, uid: "u-4", messageId: "q_msg_4", head: "Prompt 4", tail: "end", length: 8 },
    lastModelUid: "m-4",
    lastModelMessageId: "r_msg_4",
    lastTurnFp: { count: 4, uid: "m-4", messageId: "r_msg_4", head: "Reply 4", tail: "done", length: 7 },
    ts: 4200,
  };
  let baselineMode = "envelope";
  const ctrlP01 = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    getTurns: () => [{ turnNumber: 1, responseEl: {} }],
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        if (baselineMode === "envelope") return { ok: true, baseline: fullMv3Baseline };
        return { ok: false, error: "No active Gemini tab ID." };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        return { ok: false, error: "__WMC_GEMINI_RUNTIME__.pollTurnStreamState missing in MAIN world." };
      }
      return { ok: true };
    },
  });

  const unwrapped = await ctrlP01._captureTurnBaseline();
  assert.deepEqual(unwrapped, fullMv3Baseline);
  assert.equal(unwrapped.lastModelUid, "m-4");
  assert.equal(unwrapped.lastModelMessageId, "r_msg_4");

  baselineMode = "error";
  const fallbackBase = await ctrlP01._captureTurnBaseline();
  assert.equal(fallbackBase.userCount, 1);
  assert.equal(fallbackBase.modelCount, 1);

  await assert.rejects(() => ctrlP01._pollTurnStream(fullMv3Baseline), /pollTurnStreamState missing/);
  const settleErr = await ctrlP01._waitForTurnStreamToSettle(fullMv3Baseline, ctrlP01._runEpoch);
  assert.equal(settleErr.ok, false);
  assert.equal(settleErr.reason, "POLL_ERROR");
  assert.match(settleErr.reasonLabel, /pollTurnStreamState missing/);

  let releaseFirstPoll;
  const firstPollGate = new Promise((r) => {
    releaseFirstPoll = r;
  });
  let pollEntered = false;
  const ctrlSeed = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        pollEntered = true;
        await firstPollGate;
        return { ok: false, error: "halt after gate" };
      }
      return { ok: true };
    },
  });

  const seedAck = await ctrlSeed.seedDiscoveryFromLaunch({
    seedManifest: {
      sprint_id: "p02-seed-idempotent",
      title: "P0-2 Non-Blocking Seed",
      target_projects: ["chatx"],
      gear: "HIGH",
      max_discovery_turns: 2,
      objective: "Verify immediate ack.",
    },
    sent: true,
  });
  assert.equal(seedAck, true);
  assert.equal(ctrlSeed._loopRunning, true);
  assert.ok(ctrlSeed._activeLoopPromise, "_activeLoopPromise must be set synchronously");

  ctrlSeed.state.discoveryTurnCount = 1;
  const dupSeedAck = await ctrlSeed.seedDiscoveryFromLaunch({
    seedManifest: {
      sprint_id: "p02-seed-idempotent",
      title: "Duplicate Retry Should Not Wipe State",
      target_projects: ["chatx"],
      gear: "HIGH",
      max_discovery_turns: 2,
      objective: "Retry.",
    },
    sent: true,
  });
  assert.equal(dupSeedAck, true);
  assert.equal(ctrlSeed.state.discoveryTurnCount, 1, "Duplicate retry must NOT wipe in-flight discovery state");
  assert.equal(ctrlSeed.state.seedManifest.title, "P0-2 Non-Blocking Seed");

  ctrlSeed.pauseSprint("Clean stop");
  releaseFirstPoll();
  await ctrlSeed._activeLoopPromise;
  assert.equal(pollEntered, true);

  let releaseHandoffPoll;
  const handoffPollGate = new Promise((r) => {
    releaseHandoffPoll = r;
  });
  const ctrlHandoff = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        await handoffPollGate;
        return { ok: false, error: "halt handoff" };
      }
      return { ok: true };
    },
  });

  const handoffPlan = {
    sprint_id: "p02-handoff-idempotent",
    title: "P0-2 Non-Blocking Handoff",
    target_projects: ["chatx"],
    batches: [
      { id: "2A", title: "Batch 2A", gear: "MED", expected_files: ["chatx/lib/X.js"], prompt: "Build X." },
    ],
    currentBatchIndex: 0,
  };
  const handoffAck = await ctrlHandoff.seedStateFromHandoff({
    plan: handoffPlan,
    completedBatchIds: ["1A"],
    sent: true,
    nextGear: "MED",
    handoffPrompt: "[MED]\nBatch 2A",
  });
  assert.equal(handoffAck, true);
  assert.equal(ctrlHandoff._loopRunning, true);
  assert.ok(ctrlHandoff._activeLoopPromise);

  ctrlHandoff.state.completedBatchIds.push("1B");
  const dupHandoffAck = await ctrlHandoff.seedStateFromHandoff({
    plan: { ...handoffPlan, title: "Stale Retry Title" },
    completedBatchIds: [],
    sent: true,
  });
  assert.equal(dupHandoffAck, true);
  assert.deepEqual(ctrlHandoff.state.completedBatchIds, ["1A", "1B"]);
  assert.equal(ctrlHandoff.state.plan.title, "P0-2 Non-Blocking Handoff");

  ctrlHandoff.pauseSprint("Clean stop");
  releaseHandoffPoll();
  await ctrlHandoff._activeLoopPromise;
});

test("test_flow_ledgerFastForwardAndReadProbe", async () => {
  const manifest = buildSampleManifest();
  const ledgerOps = [];
  const runtimeMsgs = [];
  const runTestCalls = [];
  let completedCalls = 0;

  const turns = [];
  let reconcileMode = "normal";
  const probeCtrl = new ProbeCardController({ sessionStore: null });

  const bridge = {
    async getPrompts() {
      return { ok: true, status: 200, data: { prompts: {} } };
    },
    async sprintLedger(payload) {
      ledgerOps.push(payload);
      return { ok: true, status: 200, data: { ok: true, has_ledger: true } };
    },
    async reconcileSprint() {
      if (reconcileMode === "fast_forward_to_b2_verified") {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            has_ledger: true,
            sprint_id: manifest.sprint_id,
            fast_forwarded_batches: ["1"],
            current_batch_index: 1,
            all_batches_complete: false,
            all_expected_verified: true,
            skip_reprompt_run_tests: true,
            verified_files: manifest.batches[1].expected_files.slice(),
            missing_files: [],
            pending_parts: [],
            has_incomplete_parts: false,
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          ok: true,
          has_ledger: true,
          sprint_id: manifest.sprint_id,
          fast_forwarded_batches: [],
          all_batches_complete: false,
          all_expected_verified: false,
          skip_reprompt_run_tests: false,
          verified_files: [],
          missing_files: manifest.batches[0].expected_files.slice(),
          pending_parts: [],
          has_incomplete_parts: false,
        },
      };
    },
    async readFiles(opts) {
      return {
        ok: true,
        status: 200,
        data: { formatted_reply: `### [READ] Results for ${(opts.files || []).join(", ")}` },
      };
    },
    async runProbe(_raw, opts) {
      return {
        ok: true,
        status: 200,
        data: { formatted_reply: `${opts.gearTag}\n### [PROBE] Results (exit 0)` },
      };
    },
    async runTests(opts) {
      runTestCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          test_result: {
            ran: true,
            ok: true,
            projects: opts.allProjects ? ["common", "todo", "gemx"] : ["gemx"],
          },
        },
      };
    },
    async completeSprint() {
      completedCalls += 1;
      return {
        ok: true,
        status: 200,
        data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" },
      };
    },
  };

  let ctrl = null;
  let sendCount = 0;
  let pollIdx = 0;
  let currentPolls = [];

  ctrl = new SprintController({
    tabId: 42,
    sessionStore: new MemSessionStorage(),
    bridge,
    injector: new PromptAttachmentInjector({ sessionStore: null, bridge }),
    probeController: probeCtrl,
    enableBackgroundHeartbeat: true,
    enableStreamSemaphore: true,
    sleepFn: async () => {},
    getTurns: () => turns,
    runtimeMessenger: async (msg) => {
      runtimeMsgs.push(msg);
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return {
          userCount: turns.length,
          modelCount: turns.length,
          lastTurnFp: { count: turns.length, tail: "" },
          ts: 1000,
        };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        sendCount += 1;
        const nextNum = turns.length + 1;
        if (sendCount === 1) {
          const combinedRaw = [
            `${F5}text`,
            "[READ]",
            "Makefile",
            "[/READ]",
            "[PROBE]",
            "cmd: git status -sb",
            "[/PROBE]",
            F5,
          ].join("\n");
          turns.push(makeTurnFromRawBlock(nextNum, combinedRaw));
          currentPolls = defaultSettledPollsForTurn(nextNum, true);
          pollIdx = 0;
        } else {
          ctrl.pauseSprint("Simulating CLI hodo promotion between turns.");
        }
        return {
          ok: true,
          sent: true,
          statusCode: GemxConfig.PICKER_STATUS.VERIFIED,
          quotaDowngraded: false,
        };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        const snap = currentPolls[Math.min(pollIdx, currentPolls.length - 1)];
        pollIdx += 1;
        return snap;
      }
      return { ok: true };
    },
  });

  await ctrl.startSprintFromManifest(manifest);

  assert.equal(ledgerOps[0].op, "register");
  assert.equal(ledgerOps[0].sprintId, manifest.sprint_id);
  assert.equal(
    runtimeMsgs.some((m) => m.type === GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT),
    true
  );
  const stageMsgs = runtimeMsgs.filter(
    (m) => m.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB
  );
  assert.equal(stageMsgs.length, 2);
  assert.equal(stageMsgs[0].enforceStreamSemaphore, true);
  assert.equal(stageMsgs[0].isSprintTurn, true);
  assert.match(stageMsgs[1].prompt, /\[READ\] Results for Makefile/);
  assert.match(stageMsgs[1].prompt, /\[PROBE\] Results \(exit 0\)/);
  assert.equal(probeCtrl.hasAutoEvaluated("t1-b1"), true);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);

  const skipRes = await ctrl.mutateSprintBatch("skip_batch", "2");
  assert.equal(skipRes.ok, true);
  assert.equal(ctrl.state.skippedBatchIds.includes("2"), true);
  const startRes = await ctrl.mutateSprintBatch("start_here", "1");
  assert.equal(startRes.ok, true);
  assert.equal(ctrl.state.plan.currentBatchIndex, 0);
  assert.equal(ctrl.state.skippedBatchIds.includes("2"), false);

  reconcileMode = "fast_forward_to_b2_verified";
  ctrl.state.status = SprintController.STATUS.RUNNING;
  const sendCountBeforeWake = sendCount;
  const hbWake = await ctrl.onHeartbeatTick({ ts: 1764009999000 });
  assert.equal(hbWake.ok, true);
  assert.equal(hbWake.resumed, true);
  assert.equal(
    sendCount,
    sendCountBeforeWake,
    "Smart test-only resume must NOT re-prompt Gemini when Batch 2 files are verified on disk"
  );
  assert.equal(ctrl.state.completedBatchIds.includes("1"), true);
  assert.equal(ctrl.state.completedBatchIds.includes("2"), true);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(completedCalls, 1);
  assert.equal(runTestCalls.length, 2);
  assert.equal(
    ledgerOps.some((op) => op.op === "record_test_result" && op.batchId === "2" && op.passed === true),
    true
  );
  assert.equal(
    runtimeMsgs.some((m) => m.type === GemxConfig.MSG.UNREGISTER_SPRINT_HEARTBEAT),
    true
  );
});

test("test_evaluateTurnZeroYolo_splitAndPartGate", async () => {
  let savedSettings = {};
  const chromeStorage = {
    get(_keys, cb) {
      cb({ [GemxConfig.STORAGE_KEY_SETTINGS]: savedSettings });
    },
    set(obj, cb) {
      savedSettings = obj[GemxConfig.STORAGE_KEY_SETTINGS];
      if (cb) cb();
    },
  };

  const manifest = buildSampleManifest();
  const turn0Raw = `[SPRINT]\n${JSON.stringify(manifest, null, 2)}\n[/SPRINT]`;
  const turn0 = makeTurnFromRawBlock(1, turn0Raw, { promptText: "[HIGH]\nPlan sprint" });

  const ingestPayloads = [];
  const runTestsCalls = [];
  const recordedBatchResults = [];

  const harness = createScriptedHarness(
    async (_msg, nextTurnNum, sendIdx) => {
      if (sendIdx === 1) {
        return {
          turn: makeTurnFromRawBlock(
            nextTurnNum,
            [
              "[FILE:core/package.json]",
              '{"version":"1.5.0"}',
              "[/FILE:core/package.json]",
              "[FILE:core/lib/javascript/mxy/core/sprint/DemoHelper.js]",
              "export class DemoHelper {}",
              "[/FILE:core/lib/javascript/mxy/core/sprint/DemoHelper.js]",
            ].join("\n")
          ),
        };
      }
      if (sendIdx === 2) {
        const splitUpdate = {
          op: "split_current",
          reason: "Split view and tests cleanly",
          current_batch: {
            id: "2A",
            title: "GemX DemoView",
            expected_files: ["chatx/lib/javascript/mxy/chatx/DemoView.js"],
          },
          insert_batches: [
            {
              id: "2B",
              title: "GemX TestDemoView",
              gear: "MED",
              expected_files: [
                "Makefile",
                "chatx/tests/javascript/mxy/chatx/TestDemoView.js",
              ],
              run_tests: true,
              prompt: "Implement TestDemoView and Makefile.",
            },
          ],
        };
        return {
          turn: makeTurnFromRawBlock(
            nextTurnNum,
            [
              "[SPRINT_UPDATE]",
              JSON.stringify(splitUpdate),
              "[/SPRINT_UPDATE]",
              "[FILE:chatx/lib/javascript/mxy/chatx/DemoView.js PART=1/2]",
              "export class DemoView {",
              "[/FILE:chatx/lib/javascript/mxy/chatx/DemoView.js]",
            ].join("\n")
          ),
        };
      }
      if (sendIdx === 3) {
        return {
          turn: makeTurnFromRawBlock(
            nextTurnNum,
            [
              "[FILE:chatx/lib/javascript/mxy/chatx/DemoView.js PART=2/2]",
              "}",
              "[/FILE:chatx/lib/javascript/mxy/chatx/DemoView.js]",
            ].join("\n")
          ),
        };
      }
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          [
            "[FILE:Makefile]",
            "all:",
            "[/FILE:Makefile]",
            "[FILE:chatx/tests/javascript/mxy/chatx/TestDemoView.js]",
            "// test",
            "[/FILE:chatx/tests/javascript/mxy/chatx/TestDemoView.js]",
          ].join("\n")
        ),
      };
    },
    { initialTurns: [turn0], initialPath: "/u/1/app" }
  );

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async sprintLedger(payload) {
      if (payload.op === "record_test_result") recordedBatchResults.push(payload.batchId);
      return { ok: true, status: 200, data: { ok: true } };
    },
    async ingestCapture(rawText, opts) {
      ingestPayloads.push({ rawText, opts });
      const unwrapped = unwrapCaptureFenceForMockBridge(rawText);
      const meta = GemxConfig.inspectCapturePayload(unwrapped);
      const sprintUpdates = meta.sprintUpdatePayloads.map((s) => JSON.parse(s));
      if (meta.hasIncompletePart) {
        return {
          ok: true,
          status: 200,
          data: {
            counts: { FILE: 0, SPRINT_UPDATE: sprintUpdates.length },
            written_files: [],
            updated_sha12: {},
            sprint_updates: sprintUpdates,
            has_incomplete_parts: true,
            pending_parts: [
              {
                rel_path: "chatx/lib/javascript/mxy/chatx/DemoView.js",
                received_parts: [1],
                next_part: 2,
                total_parts: 2,
              },
            ],
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          counts: { FILE: meta.filePaths.length, SPRINT_UPDATE: sprintUpdates.length },
          written_files: meta.filePaths,
          updated_sha12: Object.fromEntries(meta.filePaths.map((p) => [p, "sha_ok_12345"])),
          sprint_updates: sprintUpdates,
          has_incomplete_parts: false,
          pending_parts: [],
        },
      };
    },
    async runTests(opts) {
      runTestsCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          test_result: {
            ran: true,
            ok: true,
            projects: opts.allProjects ? ["common", "todo", "gemx"] : opts.projects,
          },
        },
      };
    },
  };

  const injector = new PromptAttachmentInjector({
    bridge,
    sessionStore: harness.store,
    getPathScope: harness.getPath,
  });

  const ctrl = new SprintController({
    bridge,
    injector,
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: harness.store,
    chromeStorage,
    getPathScope: harness.getPath,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    onRefreshDom: () => ctrl.syncSessionScopeIfChanged(),
    onVerifiedEffort: harness.recordVerifiedEffort,
    sleepFn: async () => {},
  });

  assert.equal(ctrl.mountTimeoutMs, 90000);

  await ctrl.setYoloAutoStart(true);
  assert.equal(savedSettings.yoloAutoStart, true);

  const yoloRes = await ctrl.evaluateTurnZeroYolo(harness.turns, {
    bridgeOnline: true,
    compactedDetected: false,
  });
  assert.equal(yoloRes.started, true);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.deepEqual(ctrl.state.completedBatchIds, ["1", "2A", "2B"]);
  assert.deepEqual(recordedBatchResults, ["1", "2A", "2B"]);

  assert.equal(harness.store.getItem("wmcGemxSprintState_v1::/u/1/app"), null);
  assert.ok(harness.store.getItem("wmcGemxSprintState_v1::/u/1/app/chat_sprint_1"));

  assert.deepEqual(ingestPayloads[0].opts.authorizedControlPlaneFiles, [
    "chatx/lib/javascript/mxy/chatx/DemoView.js",
    "chatx/tests/javascript/mxy/chatx/TestDemoView.js",
    "core/lib/javascript/mxy/core/sprint/DemoHelper.js",
    "core/package.json",
  ]);
  assert.equal(
    ingestPayloads.at(-1).opts.authorizedControlPlaneFiles.includes("Makefile"),
    false
  );
  assert.deepEqual(ingestPayloads[0].opts.syncCommonTargets, ["chatx"]);

  assert.match(
    harness.sentMessages[2].prompt,
    /\[FILE:chatx\/lib\/javascript\/mxy\/chatx\/DemoView\.js PART=2\/2\]/
  );

  assert.equal(runTestsCalls.length, 4);
  assert.deepEqual(runTestsCalls[0].projects, ["core"]);
  assert.deepEqual(runTestsCalls[1].projects, ["chatx"]);
  assert.deepEqual(runTestsCalls[2].projects, ["tasks", "chatx"]);

  assert.equal(runTestsCalls[3].allProjects, false);
  assert.deepEqual(
    new Set(runTestsCalls[3].projects),
    new Set(["core", "tasks", "chatx", "audio", "compactorx"])
  );

  assert.deepEqual(harness.verifiedEfforts, ["MED", "HIGH", "HIGH", "MED"]);
});
