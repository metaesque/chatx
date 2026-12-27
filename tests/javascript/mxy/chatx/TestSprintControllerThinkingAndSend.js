import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import {
  unwrapCaptureFenceForMockBridge,
  makeTurnFromRawBlock,
  createScriptedHarness,
} from "./SprintControllerTestHarness.js";

test("test_maybeClaimPendingLaunch_andPackFiles", async () => {
  let claimCalls = 0;
  const packCalls = [];
  const launchedRelays = [];

  const wsFiles = [
    { rel_path: "AGENTS.md", name: "AGENTS.md" },
    { rel_path: "config/prompts/profiles/gemini_web.md", name: "gemini_web.md" },
    { rel_path: "hcip/data/meta_operations_manual.md", name: "meta_operations_manual.md" },
    { rel_path: "WORKSPACE_INTERFACE.md", name: "WORKSPACE_INTERFACE.md" },
    { rel_path: "WORKSPACE_INVENTORY.md", name: "WORKSPACE_INVENTORY.md" },
    { rel_path: "chatx/docs/AGENTS.md", name: "AGENTS.md" },
    { rel_path: "chatx/docs/INTERFACE.md", name: "INTERFACE.md" },
    { rel_path: "chatx/docs/INVENTORY.md", name: "INVENTORY.md" },
    {
      rel_path: "chatx/chatx_bundle_all.txt",
      name: "chatx_bundle_all.txt",
      manifest_files: [
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/SprintController.js",
          sha256_12: "aaaa1111bbbb",
          live_disk_sha12: "aaaa1111bbbb",
        },
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/ExistingExpected.js",
          sha256_12: "cccc2222dddd",
          live_disk_sha12: "cccc2222dddd",
        },
      ],
    },
  ];

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async claimSprintLaunch(launchId) {
      claimCalls++;
      await new Promise((r) => setTimeout(r, 15));
      return {
        ok: true,
        status: 200,
        data: {
          claimed: claimCalls === 1,
          launch:
            claimCalls === 1
              ? {
                  launch_id: launchId,
                  kind: "seed",
                  sprint_id: "sprint-2-quick-seed",
                  title: "Sprint 2 Quick Seed",
                  payload: {
                    sprint_id: "sprint-2-quick-seed",
                    title: "Sprint 2 Quick Seed",
                    target_projects: ["chatx"],
                    objective: "Migrate quick-seed presets.",
                    context_files: [
                      "chatx/lib/javascript/mxy/chatx/SprintController.js",
                      "chatx/lib/javascript/mxy/chatx/FutureUncreatedFile.js",
                    ],
                  },
                }
              : null,
        },
      };
    },
    async listWorkspaceFiles() {
      return { ok: true, data: { files: wsFiles } };
    },
    async packFiles(opts) {
      packCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          packed: true,
          file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# SEED PACK\n" }],
        },
      };
    },
  };

  const ctrl = new SprintController({
    bridge,
    injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: async (msg) => {
      launchedRelays.push(msg);
      return {
        ok: true,
        sent: true,
        statusCode: GemxConfig.PICKER_STATUS.VERIFIED,
        tabId: 912,
      };
    },
    sessionStore: null,
    getWorkspaceFiles: () => wsFiles,
    sleepFn: async () => {},
  });

  const statusPayload = {
    pending_sprint_launch: {
      launch_id: "launch-sprint-2-abc123",
      kind: "seed",
      sprint_id: "sprint-2-quick-seed",
    },
  };

  const [r1, r2] = await Promise.all([
    ctrl.maybeClaimPendingLaunch(statusPayload),
    ctrl.maybeClaimPendingLaunch(statusPayload),
  ]);
  assert.equal(r1.claimed, true);
  assert.equal(r1.ok, true);
  assert.equal(r1.tabId, 912);
  assert.equal(r2.claimed, false);
  assert.equal(r2.reason, "claim_in_flight");
  assert.equal(claimCalls, 1);
  assert.equal(launchedRelays.length, 1);
  assert.equal(launchedRelays[0].type, GemxConfig.MSG.LAUNCH_SEED_SPRINT);

  const r3 = await ctrl.maybeClaimPendingLaunch(statusPayload);
  assert.equal(r3.claimed, false);
  assert.equal(r3.reason, "already_claimed_locally");

  assert.equal(packCalls[0].files.includes("hcip/data/meta_operations_manual.md"), false);
  assert.deepEqual(packCalls[0].files, [
    "AGENTS.md",
    "config/prompts/profiles/gemini_web.md",
    "chatx/docs/AGENTS.md",
    "chatx/docs/INTERFACE.md",
    "chatx/docs/INVENTORY.md",
    "chatx/lib/javascript/mxy/chatx/SprintController.js",
  ]);

  const leanFiles2Proj = SprintController.buildHandoffPackFiles({
    plan: {
      sprint_id: "lean-handoff",
      target_projects: ["core", "chatx"],
      context_files: ["chatx/lib/javascript/mxy/chatx/SprintController.js"],
    },
    remainingManifest: {
      batches: [
        {
          id: "6",
          expected_files: [
            "chatx/lib/javascript/mxy/chatx/ExistingExpected.js",
            "chatx/lib/javascript/mxy/chatx/BrandNewFile.js",
          ],
        },
      ],
    },
    workspaceFiles: wsFiles,
  });

  assert.equal(leanFiles2Proj.includes("hcip/data/meta_operations_manual.md"), false);
  assert.equal(leanFiles2Proj.includes("@bundle_all:chatx"), false);
  assert.equal(leanFiles2Proj.includes("chatx/lib/javascript/mxy/chatx/BrandNewFile.js"), false);
  assert.deepEqual(leanFiles2Proj, [
    "AGENTS.md",
    "config/prompts/profiles/gemini_web.md",
    "chatx/docs/AGENTS.md",
    "chatx/docs/INTERFACE.md",
    "chatx/docs/INVENTORY.md",
    "chatx/lib/javascript/mxy/chatx/SprintController.js",
    "chatx/lib/javascript/mxy/chatx/ExistingExpected.js",
  ]);

  const leanFiles3Proj = SprintController.buildHandoffPackFiles({
    plan: {
      sprint_id: "lean-handoff-3",
      target_projects: ["core", "tasks", "chatx"],
      context_files: ["chatx/lib/javascript/mxy/chatx/SprintController.js"],
    },
    remainingManifest: {
      batches: [{ id: "6", expected_files: ["chatx/lib/javascript/mxy/chatx/ExistingExpected.js"] }],
    },
    workspaceFiles: wsFiles,
  });
  assert.equal(leanFiles3Proj.includes("WORKSPACE_INTERFACE.md"), true);
  assert.equal(leanFiles3Proj.includes("WORKSPACE_INVENTORY.md"), true);
  assert.equal(leanFiles3Proj.includes("hcip/data/meta_operations_manual.md"), false);
});

test("test_flow_thinkingSafePreMountAndStableSnap", async () => {
  let completedTurnMounted = false;
  let ingestCount = 0;
  const makePoll = (overrides = {}) => ({
    pageState: "THINKING", userCount: 1, modelCount: 0, hasNewUserTurn: true, hasNewModelTurn: false,
    stopVisible: false, thinkingActive: false, uploadInProgress: false, hasBottomActionBar: false,
    visibleChars: 0, thoughtChars: 0, activeErrorTexts: [], quotaErrorDetected: false,
    hardStopDetected: false, inlineErrorDetected: false, streamErrorDetected: false, ...overrides,
  });
  const allPolls = [
    ...Array.from({ length: 8 }, () => makePoll({ pageState: "UPLOADING", uploadInProgress: true })),
    ...Array.from({ length: 14 }, () => makePoll({ pageState: "THINKING", thinkingActive: true })),
    ...Array.from({ length: 4 }, () => makePoll({ pageState: "THINKING", modelCount: 1, hasNewModelTurn: true, thinkingActive: true })),
    ...Array.from({ length: 2 }, () => makePoll({ pageState: "COMPLETE", modelCount: 1, hasNewModelTurn: true, hasBottomActionBar: true, visibleChars: 120, thoughtChars: 640 })),
  ];
  const fullBlock = "[FILE:chatx/lib/ThinkSafe.js]\nexport const OK = 1;\n[/FILE:chatx/lib/ThinkSafe.js]";
  const harness = createScriptedHarness(async () => ({ turn: null, polls: allPolls }), {
    onPollTick: (poll, _idx, turnsArr) => {
      if (poll.pageState === "COMPLETE" && !completedTurnMounted) {
        completedTurnMounted = true;
        turnsArr.push(makeTurnFromRawBlock(1, fullBlock));
      }
    },
  });
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async ingestCapture(rawText) {
      ingestCount++;
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      return {
        ok: true, status: 200,
        data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths, updated_sha12: { "chatx/lib/ThinkSafe.js": "thinksha1234" }, has_incomplete_parts: false, pending_parts: [] },
      };
    },
    async runTests() { return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } }; },
  };
  const ctrl = new SprintController({
    bridge, injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: harness.runtimeMessenger, sessionStore: null,
    pollIntervalMs: 5000, mountTimeoutMs: 90000, streamTimeoutMs: 360000, quiescenceMs: 750, noActionBarSettleMs: 2500,
    getTurns: () => harness.turns, getLedger: harness.getLedger, sleepFn: async () => {},
  });
  await ctrl.startSprintFromManifest({
    sprint_id: "think-safe-sprint", title: "Think Safe Sprint", target_projects: ["chatx"],
    batches: [{ id: "1", title: "ThinkSafe", gear: "HIGH", expected_files: ["chatx/lib/ThinkSafe.js"], run_tests: true, prompt: "Implement ThinkSafe." }],
  });
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(harness.sentMessages.length, 1, "Zero premature timeout or retry sends");
  assert.equal(ingestCount, 1);

  const stuckPolls = Array.from({ length: 12 }, () => makePoll({ pageState: "SUBMITTED_PRE_MOUNT" }));
  const stuckHarness = createScriptedHarness(async () => ({ turn: null, polls: stuckPolls }));
  const stuckCtrl = new SprintController({
    bridge, injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: stuckHarness.runtimeMessenger, sessionStore: null,
    pollIntervalMs: 10000, mountTimeoutMs: 90000, maxStreamRetries: 0,
    getTurns: () => stuckHarness.turns, getLedger: stuckHarness.getLedger, sleepFn: async () => {},
  });
  await stuckCtrl.startSprintFromManifest({
    sprint_id: "stuck-mount-sprint", title: "Stuck Mount Check", target_projects: ["chatx"],
    batches: [{ id: "1", title: "Stuck", gear: "MED", expected_files: ["chatx/lib/ThinkSafe.js"], run_tests: true, prompt: "Go." }],
  });
  assert.equal(stuckCtrl.state.status, SprintController.STATUS.PAUSED_STREAM_ERROR);
  assert.match(stuckCtrl.state.statusDetail, /Timed out after 90s/);
});

test("test_flow_sendFalseStatusRoutingAndRetries", async () => {
  const sampleManifest = {
    sprint_id: "status-route-sprint",
    title: "Status Routing Sprint",
    target_projects: ["chatx"],
    batches: [{ id: "1A", title: "Mod", gear: "HIGH", expected_files: ["chatx/lib/StatusMod.js"], run_tests: true, prompt: "Build StatusMod." }],
  };
  const makeSimpleBridge = () => ({
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async ingestCapture(rawText) {
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths, updated_sha12: {}, has_incomplete_parts: false, pending_parts: [] } };
    },
    async runTests() { return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } }; },
  });

  const toasts1 = [];
  const okBlk = "[FILE:chatx/lib/StatusMod.js]\nexport const S = 1;\n[/FILE:chatx/lib/StatusMod.js]";
  const hUnverified = createScriptedHarness(async (_m, tNum) => ({ turn: makeTurnFromRawBlock(tNum, okBlk) }), {
    onStageAndSend: async () => ({
      ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
      quotaDowngraded: false, activeSummary: "4 Carbon (Custom Popover)", logMsg: "High level item missing from menu",
    }),
  });
  const ctrlUnverified = new SprintController({
    bridge: makeSimpleBridge(), injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: hUnverified.runtimeMessenger, sessionStore: null,
    getTurns: () => hUnverified.turns, getLedger: hUnverified.getLedger,
    onQuotaThrottled: (t) => toasts1.push(t), sleepFn: async () => {},
  });
  await ctrlUnverified.startSprintFromManifest(sampleManifest);
  assert.equal(ctrlUnverified.state.status, SprintController.STATUS.PAUSED);
  assert.equal(toasts1.length, 1);
  assert.equal(toasts1[0].statusCode, GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI);
  assert.equal(toasts1[0].quotaDowngraded, false);

  let busySendAttempt = 0;
  const hBusyOnce = createScriptedHarness(async (_m, tNum) => ({ turn: makeTurnFromRawBlock(tNum, okBlk) }), {
    onStageAndSend: async () => (++busySendAttempt === 1
      ? { ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY, pageState: "THINKING", quotaDowngraded: false, logMsg: "Cannot adjust thinking picker while THINKING." }
      : null),
  });
  const ctrlBusyOnce = new SprintController({
    bridge: makeSimpleBridge(), injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: hBusyOnce.runtimeMessenger, sessionStore: null, editorBusyRetryDelayMs: 500,
    getTurns: () => hBusyOnce.turns, getLedger: hBusyOnce.getLedger, sleepFn: async () => {},
  });
  await ctrlBusyOnce.startSprintFromManifest(sampleManifest);
  assert.equal(busySendAttempt, 2);
  assert.equal(ctrlBusyOnce.state.status, SprintController.STATUS.COMPLETED);

  let persistentBusyCount = 0;
  const notices3 = [];
  const hBusyTwice = createScriptedHarness(async () => ({ turn: null }), {
    onStageAndSend: async () => {
      persistentBusyCount++;
      return { ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY, pageState: "STREAMING", quotaDowngraded: false, logMsg: "Editor stayed STREAMING." };
    },
  });
  const ctrlBusyTwice = new SprintController({
    bridge: makeSimpleBridge(), injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: hBusyTwice.runtimeMessenger, sessionStore: null, editorBusyRetryDelayMs: 500,
    getTurns: () => hBusyTwice.turns, getLedger: hBusyTwice.getLedger,
    onNotify: (m, isErr) => notices3.push({ m, isErr }), sleepFn: async () => {},
  });
  await ctrlBusyTwice.startSprintFromManifest(sampleManifest);
  assert.equal(persistentBusyCount, 2);
  assert.equal(ctrlBusyTwice.state.status, SprintController.STATUS.PAUSED);
  assert.equal(notices3.some((n) => n.isErr && /STREAMING/.test(n.m)), true);

  let genericSendCount = 0;
  const notices4 = [];
  const hGenericErr = createScriptedHarness(async () => ({ turn: null }), {
    onStageAndSend: async () => {
      genericSendCount++;
      return { ok: false, sent: false, statusCode: "VERIFIED", logMsg: "✓ Closed mode pill", error: "SEND_NOT_ACCEPTED: Send button stayed disabled." };
    },
  });
  const ctrlGenericErr = new SprintController({
    bridge: makeSimpleBridge(), injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: hGenericErr.runtimeMessenger, sessionStore: null,
    getTurns: () => hGenericErr.turns, getLedger: hGenericErr.getLedger,
    onNotify: (m, isErr) => notices4.push({ m, isErr }), sleepFn: async () => {},
  });
  await ctrlGenericErr.startSprintFromManifest(sampleManifest);
  assert.equal(genericSendCount, 3);
  assert.equal(ctrlGenericErr.state.status, SprintController.STATUS.PAUSED);
  assert.equal(ctrlGenericErr.state.statusDetail.includes("Closed mode pill"), false);
  assert.match(ctrlGenericErr.state.statusDetail, /SEND_NOT_ACCEPTED/);
  assert.equal(notices4.some((n) => n.isErr && /SEND_NOT_ACCEPTED/.test(n.m)), true);
});

test("test_advanceAfterBatchPassed_postLeaseRotate", async () => {
  const handoffs = [];
  let testCall = 0;
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: [{ rel_path: "AGENTS.md", name: "AGENTS.md" }] } }; },
    async packFiles(opts) { return { ok: true, data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# hnd\n" }] } }; },
    async sprintLedger() { return { ok: true, data: {} }; },
    async ingestCapture(rawText) {
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths } };
    },
    async runTests() {
      testCall += 1;
      if (testCall === 1) return { ok: true, data: { test_result: { ran: true, ok: false, failed_projects: ["chatx"], output: "FAIL: TestB1\n" } } };
      return { ok: true, data: { test_result: { ran: true, ok: true, project_results: { chatx: { ok: true } } } } };
    },
  };
  const harness = createScriptedHarness(async (msg, tNum) => {
    assert.equal(/Batch B2/.test(msg.prompt || ""), false, "B2 must rotate to fresh chat after leased B1 pass");
    return { turn: makeTurnFromRawBlock(tNum + 23, "[FILE:chatx/lib/B1.js]\nexport const B1 = 1;\n[/FILE:chatx/lib/B1.js]") };
  });
  const ctrl = new SprintController({
    bridge,
    injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF) {
        handoffs.push(msg);
        return { ok: true, sent: true, tabId: 944, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
      }
      return await harness.runtimeMessenger(msg);
    },
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: () => ({ turnCount: harness.turns.length + 23, effectiveContextTokens: 310000, band: "RED", tokenBand: "GREEN", compactedDetected: false }),
    sleepFn: async () => {},
  });
  await ctrl.startSprintFromManifest({
    sprint_id: "LEASE-ROT",
    title: "Post Lease Rotation",
    target_projects: ["chatx"],
    batches: [
      { id: "B1", title: "Batch B1", gear: "HIGH", expected_files: ["chatx/lib/B1.js"], prompt: "Build B1" },
      { id: "B2", title: "Batch B2", gear: "MED", expected_files: ["chatx/lib/B2.js"], prompt: "Build B2" },
    ],
  });
  assert.equal(testCall, 2);
  assert.equal(harness.sentMessages.length, 2);
  assert.equal(handoffs.length, 1);
  assert.equal(ctrl.state.status, SprintController.STATUS.HANDOFF_DONE);
  assert.equal(ctrl.state.handoffTabId, 944);
  assert.deepEqual(ctrl.state.completedBatchIds, ["B1"]);
  assert.equal(ctrl.state.plan.currentBatchIndex, 1);
  assert.equal(ctrl.state.rotateAfterBatchPass, false);
  assert.equal(ctrl.state.intraBatchTurnLeaseActive, false);
});

test("test_waitForTurnStreamToSettle_stall180s", async () => {
  const makeBridge = () => ({
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async ingestCapture(rawText) {
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths } };
    },
    async runTests() { return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } }; },
  });
  const okBlk = "[FILE:chatx/lib/StallRecovered.js]\nexport const R = 1;\n[/FILE:chatx/lib/StallRecovered.js]";
  let sendAttemptA = 0, stopClicks = 0;
  const activeStallPolls = Array.from({ length: 8 }, () => ({
    pageState: "THINKING", userCount: 1, modelCount: 1, hasNewUserTurn: true, hasNewModelTurn: true,
    stopVisible: true, thinkingActive: true, hasBottomActionBar: false, visibleChars: 0, thoughtChars: 0, activeErrorTexts: [],
  }));
  const hActive = createScriptedHarness(async (_m, tNum) => {
    sendAttemptA += 1;
    return sendAttemptA === 1 ? { turn: null, polls: activeStallPolls } : { turn: makeTurnFromRawBlock(tNum, okBlk) };
  });
  const ctrlA = new SprintController({
    bridge: makeBridge(), injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: hActive.runtimeMessenger, sessionStore: null,
    pollIntervalMs: 30000, maxStreamRetries: 1, getTurns: () => hActive.turns, getLedger: hActive.getLedger, sleepFn: async () => {},
  });
  ctrlA._stopActiveStream = async () => { stopClicks += 1; };
  await ctrlA.startSprintFromManifest({
    sprint_id: "STALL-ACT", title: "Active Stall Recovery", target_projects: ["chatx"],
    batches: [{ id: "1", title: "B1", gear: "HIGH", expected_files: ["chatx/lib/StallRecovered.js"], prompt: "Build." }],
  });
  assert.equal(stopClicks, 1);
  assert.equal(sendAttemptA, 2);
  assert.equal(ctrlA.state.status, SprintController.STATUS.COMPLETED);

  let sendAttemptB = 0;
  const vanishedStopPolls = Array.from({ length: 8 }, () => ({
    pageState: "IDLE", userCount: 1, modelCount: 1, hasNewUserTurn: true, hasNewModelTurn: true,
    stopVisible: false, thinkingActive: false, hasBottomActionBar: false, thoughtHeaderText: "Thinking...",
    visibleChars: 0, thoughtChars: 240, activeErrorTexts: [],
  }));
  const hVanished = createScriptedHarness(async () => {
    sendAttemptB += 1;
    return { turn: null, polls: vanishedStopPolls };
  });
  const ctrlB = new SprintController({
    bridge: makeBridge(), injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: hVanished.runtimeMessenger, sessionStore: null,
    pollIntervalMs: 30000, noActionBarSettleMs: 2500, maxStreamRetries: 1,
    getTurns: () => hVanished.turns, getLedger: hVanished.getLedger, sleepFn: async () => {},
  });
  await ctrlB.startSprintFromManifest({
    sprint_id: "STALL-VAN", title: "Vanished Stop Stall", target_projects: ["chatx"],
    batches: [{ id: "1", title: "B1", gear: "HIGH", expected_files: ["chatx/lib/StallRecovered.js"], prompt: "Build." }],
  });
  assert.equal(sendAttemptB, 2);
  assert.equal(ctrlB.state.status, SprintController.STATUS.PAUSED_STREAM_ERROR);
  assert.match(ctrlB.state.statusDetail, /Stop button vanished with frozen thinking label/);
  assert.equal(ctrlB.state.pendingOutbound?.outboundKind, "stream_retry");
});

test("test_retryStageWhileEditorBusy_180sIngest", async () => {
  const manifest = {
    sprint_id: "BUSY-180",
    title: "Busy Wait 180s Auto-Ingest",
    target_projects: ["chatx"],
    batches: [{ id: "1", title: "BusyFix", gear: "HIGH", expected_files: ["chatx/lib/BusyFix.js"], run_tests: true, prompt: "Emit BusyFix." }],
  };
  const settledBlk = "[FILE:chatx/lib/BusyFix.js]\nexport const BF = 1;\n[/FILE:chatx/lib/BusyFix.js]";
  const errNotices = [];
  const pollBaselines = [];
  let stageCalls = 0;
  let ingested = 0;
  let polls = 0;
  let turns = [];

  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async ingestCapture(rawText) {
      ingested += 1;
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths } };
    },
    async runTests() { return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } }; },
  };
  const ctrl = new SprintController({
    bridge,
    injector: new PromptAttachmentInjector({ sessionStore: null }),
    sessionStore: null,
    editorBusyRetryDelayMs: 30000,
    getTurns: () => turns,
    onRefreshDom: () => {
      if (polls >= 5 && turns.length === 0) turns = [makeTurnFromRawBlock(1, settledBlk)];
    },
    onNotify: (msg, isErr) => { if (isErr) errNotices.push(msg); },
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: 1, modelCount: 1, lastModelUid: "m-mounted", ts: 1000 };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stageCalls += 1;
        return { ok: false, staged: false, sent: false, statusCode: "VERIFIED", error: "Gemini is still busy (STREAMING) on a previous response." };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        pollBaselines.push(msg.baseline);
        polls += 1;
        if (polls <= 2) return { pageState: "THINKING", thinkingActive: true };
        if (polls <= 4) return { pageState: "STREAMING", stopVisible: true };
        return { pageState: "COMPLETE", stopVisible: false, thinkingActive: false };
      }
      return { ok: true };
    },
  });
  assert.equal(ctrl.editorBusyTimeoutMs, 600000);
  await ctrl.startSprintFromManifest(manifest);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(stageCalls, 1);
  assert.equal(ingested, 1);
  assert.equal(polls, 5);
  assert.deepEqual(pollBaselines[0], { userCount: 0, modelCount: 0 });
  assert.deepEqual(errNotices, []);
});

test("test_seedAndDispatch_modelAndPausedRecovery", async () => {
  const sentMsgs = [];
  const harness = createScriptedHarness(async (msg, tNum) => {
    sentMsgs.push(msg);
    return { turn: makeTurnFromRawBlock(tNum, "[FILE:audio/data/out.md]\n# ok\n[/FILE:audio/data/out.md]") };
  });
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async reconcileSprint() { return { ok: true, data: { verified_files: [], missing_files: ["audio/data/out.md"], pending_parts: [] } }; },
    async ingestCapture() { return { ok: true, status: 200, data: { counts: { FILE: 1 }, written_files: ["audio/data/out.md"], updated_sha12: {} } }; },
    async runTests() { return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["audio"] } } }; },
    async completeSprint() { return { ok: true, data: {} }; },
  };
  const ctrl = new SprintController({
    bridge, injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: harness.runtimeMessenger, sessionStore: null,
    getTurns: () => harness.turns, getLedger: harness.getLedger, sleepFn: async () => {},
  });
  const okSeed = await ctrl.seedStateFromHandoff({
    plan: { sprint_id: "CORPUS-M4A", title: "Audio Wave", target_projects: ["audio"], batches: [{ id: "C1", title: "Chunk 1", tier: "mechanical", gear: "MED", expected_files: ["audio/data/out.md"], run_tests: false, prompt: "Transcribe." }] },
    status: "PAUSED", staged: false, sent: false, stageError: "ATTACHMENT_FAILED: saw 1/2 chips",
    pendingOutbound: { kind: "batch", prompt: "[MED]\nTranscribe chunk 1", gear: "MED", model: "4 Neon", tier: "mechanical", allowFamilySwitch: true, fileSpecs: [{ name: "chunk01.m4a", is_binary: true }] },
  });
  assert.equal(okSeed, true);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(ctrl.state.stagedBySprintInComposer, null);
  assert.equal(ctrl.state.pendingOutbound.model, "4 Neon");
  assert.equal(ctrl.state.pendingOutbound.fileSpecs.length, 1);
  assert.match(ctrl.state.statusDetail, /ATTACHMENT_FAILED/);

  await ctrl.resumeSprint();
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(sentMsgs.length, 1);
  assert.equal(sentMsgs[0].model, "4 Neon");
  assert.equal(sentMsgs[0].gear, "MED");
  assert.equal(sentMsgs[0].tier, "mechanical");
  assert.equal(sentMsgs[0].allowFamilySwitch, true);

  const discCtrl = new SprintController({ sessionStore: null, sleepFn: async () => {} });
  const okDisc = await discCtrl.seedDiscoveryFromLaunch({
    seedManifest: { sprint_id: "SEED-HYD", title: "Hydrogen Seed", target_projects: ["chatx"], tier: "fast", gear: "LOW", prompt: "Recon." },
    status: "PAUSED", staged: false, sent: false, stageError: "Editor timeout",
    pendingOutbound: { prompt: "[LOW]\nRecon.", gear: "LOW", model: "4 Hydrogen", tier: "fast", allowFamilySwitch: true, fileSpecs: [{ name: "seed.txt", content: "x" }] },
  });
  assert.equal(okDisc, true);
  assert.equal(discCtrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(discCtrl.state.pendingOutbound.model, "4 Hydrogen");
  assert.equal(discCtrl.state.pendingOutbound.gear, "LOW");
});

test("test_startSprintFromManifest_baselineReset", async () => {
  const sent = [];
  let testCalls = 0;
  const blocks = [
    "[FILE:chatx/lib/A.js]\nexport const A = 0;\n[/FILE:chatx/lib/A.js]",
    "[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]",
    "[FILE:chatx/lib/A.js]\nexport const A = 2;\n[/FILE:chatx/lib/A.js]",
    "[FILE:chatx/lib/B.js]\nexport const B = 1;\n[/FILE:chatx/lib/B.js]",
    "[FILE:chatx/lib/C.js]\nexport const C = 1;\n[/FILE:chatx/lib/C.js]",
  ];
  const harness = createScriptedHarness(async (msg, tNum) => {
    sent.push(msg);
    return { turn: makeTurnFromRawBlock(tNum, blocks[tNum - 1]) };
  });
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async sprintLedger() { return { ok: true, data: {} }; },
    async completeSprint() { return { ok: true, data: {} }; },
    async ingestCapture(rawText) {
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths } };
    },
    async runTests() {
      testCalls += 1;
      if (testCalls <= 2) return { ok: true, data: { test_result: { ran: true, ok: false, failed_projects: ["chatx"], output: `FAIL #${testCalls}\n` } } };
      return { ok: true, data: { test_result: { ran: true, ok: true, project_results: { chatx: { ok: true } } } } };
    },
  };
  const ctrl = new SprintController({
    bridge, injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: harness.runtimeMessenger, sessionStore: null,
    getTurns: () => harness.turns, getLedger: harness.getLedger, sleepFn: async () => {},
  });
  await ctrl.startSprintFromManifest({
    sprint_id: "STICKY-RST", title: "Sticky Carbon Reset", target_projects: ["chatx"],
    batches: [
      { id: "B1", title: "Batch 1", tier: "mechanical", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Build A" },
      { id: "B2", title: "Batch 2", tier: "mechanical", gear: "MED", expected_files: ["chatx/lib/B.js"], prompt: "Build B" },
      { id: "B3", title: "Batch 3", gear: "LOW", expected_files: ["chatx/lib/C.js"], prompt: "Build C" },
    ],
  });
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(ctrl.state.baselineModel, "4 Neon");
  assert.equal(ctrl.state.activeModel, "4 Neon");
  assert.equal(sent.length, 5);
  assert.equal(sent[0].model, "4 Neon");
  assert.equal(sent[1].model, "4 Neon");
  assert.equal(sent[2].model, "4 Carbon");
  assert.equal(sent[2].gear, "HIGH");
  assert.equal(sent[2].allowFamilySwitch, true);
  assert.equal(sent[3].model, "4 Neon");
  assert.equal(sent[3].gear, "MED");
  assert.equal(sent[3].allowFamilySwitch, true);
  assert.match(sent[3].prompt, /^\/neon med\n/);
  assert.equal(sent[4].model, undefined);
  assert.equal(sent[4].allowFamilySwitch, undefined);
  assert.equal(sent[4].gear, "LOW");
  assert.match(sent[4].prompt, /^\[LOW\]\n/);
});

test("test_collectBatchTestProjects_scoped", () => {
  const ctrl = new SprintController({ sessionStore: null, sleepFn: async () => {} });
  ctrl.state.plan = { sprint_id: "SCOPED-41", target_projects: ["core", "tasks", "chatx"] };
  ctrl.state.verifiedBatchFiles = [
    "config/prompts/sprint_plan.md",
    "compactorx/data/prompts_catalog.json",
    "audio/data/prompts_catalog.json",
    "chatx/data/prompts_catalog.json",
  ];
  const scoped = ctrl._collectBatchTestProjects({
    id: "b4",
    expected_files: ["config/prompts/sprint_plan.md"],
  });
  assert.deepEqual(scoped, ["core", "tasks", "chatx"]);

  ctrl.state.plan = { sprint_id: "ROOT-EXP", target_projects: ["core", "chatx"] };
  ctrl.state.verifiedBatchFiles = ["compactorx/data/prompts_catalog.json"];
  const rootExp = ctrl._collectBatchTestProjects({
    id: "b2",
    expected_files: ["AGENTS.md", "chatx/lib/DemoView.js"],
  });
  assert.deepEqual(rootExp, ["tasks", "chatx"]);

  ctrl.state.plan = null;
  ctrl.state.verifiedBatchFiles = [];
  const legacy = ctrl._collectBatchTestProjects({
    id: "b4-legacy",
    expected_files: ["config/prompts/sprint_plan.md", "AGENTS.md"],
  });
  assert.deepEqual(legacy, ["compactorx", "tasks"]);
});
