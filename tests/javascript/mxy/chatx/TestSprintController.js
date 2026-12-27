import test from "node:test";
import assert from "node:assert/strict";
import { ComposerDomStamper } from "../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { ProbeCardController } from "../../../../lib/javascript/mxy/chatx/ProbeCardController.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { ReadCardController } from "../../../../lib/javascript/mxy/chatx/ReadCardController.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { StagedDraftRevoker } from "../../../../lib/javascript/mxy/chatx/StagedDraftRevoker.js";
import {
  MemSessionStorage, unwrapCaptureFenceForMockBridge, makeTurnFromRawBlock,
  buildSampleManifest, defaultSettledPollsForTurn, createScriptedHarness,
} from "./SprintControllerTestHarness.js";

const F5 = "\x60".repeat(5);

test("test_designArchetype_promptAndYoloBlock", async () => {
  const stagedMsgs = [];
  const ctrl = new SprintController({
    sessionStore: new MemSessionStorage(), yoloAutoStart: true, sleepFn: async () => {},
    bridge: { async sprintLedger() { return { ok: true, data: {} }; } },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1000 };
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stagedMsgs.push(msg);
        return { ok: true, staged: true, sent: false, verified: true, statusCode: "VERIFIED" };
      }
      return { ok: true };
    },
  });
  await ctrl.startSeedDiscovery({
    sprint_id: "DES-SEED-1", title: "Collaborative Design Seed", kind: "design",
    autonomy_mode: "yolo", target_projects: ["chatx"], objective: "Audit drawer UX and present P1.1 trade-offs.",
  });
  assert.equal(ctrl.state.autonomyMode, "manual");
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(stagedMsgs.length, 1);
  assert.equal(stagedMsgs[0].shouldSend, false);
  assert.equal(stagedMsgs[0].prompt.includes("COLLABORATIVE DESIGN SPRINT"), true);
  assert.equal(stagedMsgs[0].prompt.includes("P{t}.{k}"), true);

  ctrl.resetSprint();
  const designManifestRaw = "[SPRINT]\n" + JSON.stringify({
    sprint_id: "DES-PLAN-1", title: "Design ADR Plan", kind: "design", target_projects: ["chatx"],
    batches: [{ id: "B1", title: "Draft ADR", expected_files: ["chatx/docs/ADR.md"], prompt: "Write ADR." }],
  }) + "\n[/SPRINT]";
  const settledDesignTurn = makeTurnFromRawBlock(1, `${F5}text\n${designManifestRaw}\n${F5}`);
  const yoloVerdict = await ctrl.evaluateTurnZeroYolo([settledDesignTurn], { bridgeOnline: true, composerText: "" });
  assert.equal(yoloVerdict.started, false);
  assert.equal(yoloVerdict.reason, "design_manual_only");
});

test("test_corpusArchetype_bypassAndPostBatchHook", async () => {
  const hookCalls = [], writtenDisk = new Set();
  let runTestsCalls = 0;
  const harness = createScriptedHarness((_msg, nextTurnNum) => {
    const targetRel = nextTurnNum === 1 ? "qs/data/c01/summary.md" : "qs/data/c02/summary.md";
    return { turn: makeTurnFromRawBlock(nextTurnNum, `[FILE:${targetRel}]\n# Wave ${nextTurnNum}\n[/FILE:${targetRel}]`) };
  });
  const ctrl = new SprintController({
    sessionStore: harness.store, yoloAutoStart: true, getTurns: () => harness.turns,
    getLedger: harness.getLedger, pathScopeGetter: harness.getPath, runtimeMessenger: harness.runtimeMessenger,
    onVerifiedEffort: harness.recordVerifiedEffort, sleepFn: async () => {},
    bridge: {
      async sprintLedger() { return { ok: true, data: {} }; },
      async completeSprint() { return { ok: true, data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" } }; },
      async releaseLeases() { return { ok: true, data: {} }; },
      async runTests() { runTestsCalls += 1; return { ok: true, data: { test_result: { ran: true, ok: true, project_results: {} } } }; },
      async ingestCapture(rawText) {
        const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
        for (const f of meta.filePaths) writtenDisk.add(f);
        return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths } };
      },
      async reconcileSprint(opts = {}) {
        const rawExp = opts.expectedFiles || opts.expected_files || [];
        const exp = Array.isArray(rawExp) && rawExp.length > 0 ? rawExp : Array.from(writtenDisk);
        const ver = exp.filter((f) => writtenDisk.has(f)), miss = exp.filter((f) => !writtenDisk.has(f));
        return { ok: true, data: { verified_files: ver, missing_files: miss, all_expected_verified: ver.length > 0 && miss.length === 0, pending_parts: [] } };
      },
      async corpusHook(body) {
        hookCalls.push(body);
        if (body.batch_id === "W1") {
          return { ok: true, data: { ok: true, written_files: ["qs/data/c01/index.json"], detail: "Enqueued W2", s_update: { op: "append", reason: "Wave 2 discovered", batches: [{ id: "W2", title: "Corpus Wave 2", gear: "MED", expected_files: ["qs/data/c02/summary.md"], post_batch_hook: "wave_rollup", prompt: "Synthesize c02." }] } } };
        }
        return { ok: true, data: { ok: true, s_update: null, written_files: [], detail: "Done W2" } };
      },
    },
  });
  await ctrl.startSeedDiscovery({
    sprint_id: "CORP-WAVE", title: "Pre-Seeded Corpus Runner", kind: "corpus", post_batch_hook: "wave_rollup",
    target_projects: ["qs"], batches: [{ id: "W1", title: "Corpus Wave 1", gear: "MED", expected_files: ["qs/data/c01/summary.md"], prompt: "Synthesize c01." }],
  });
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(runTestsCalls, 0);
  assert.equal(hookCalls.length, 2);
  assert.equal(hookCalls[0].hook, "wave_rollup");
  assert.equal(hookCalls[0].batch_id, "W1");
  assert.equal(hookCalls[1].batch_id, "W2");
  assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["W1", "W2"]);
  assert.deepEqual(ctrl.state.completedBatchIds, ["W1", "W2"]);
});

test("test_promoteStagedComposerSend_corpus", async () => {
  const turns = [], rawFetched = [], stageMsgs = [], written = new Set();
  const ctrl = new SprintController({
    sessionStore: new MemSessionStorage(), yoloAutoStart: true, quiescenceMs: 5, pollIntervalMs: 5,
    getTurns: () => turns,
    getLedger: () => ({ turnCount: turns.length, effectiveContextTokens: 120000, band: "GREEN", compactedDetected: false, kvFiles: [], activeBaseHashes: {} }),
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return { ok: true, baseline: { userCount: turns.length, modelCount: turns.length, lastTurnFp: { count: turns.length, tail: "" }, ts: 100 } };
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) { stageMsgs.push(msg); return { ok: true, staged: true, sent: true, statusCode: "VERIFIED" }; }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        if (stageMsgs.length === 0 && turns.length === 0) turns.push(makeTurnFromRawBlock(1, "[FILE:audio/data/m1/part02.md]\n# Transcript 1\n[/FILE:audio/data/m1/part02.md]"));
        else if (stageMsgs.length === 1 && turns.length === 1) turns.push(makeTurnFromRawBlock(2, "[FILE:audio/data/m1/part03.md]\n# Transcript 2\n[/FILE:audio/data/m1/part03.md]"));
        return { ok: true, pageState: "COMPLETE", hasNewUserTurn: true, hasNewModelTurn: true, stopVisible: false, thinkingActive: false, hasBottomActionBar: true, visibleChars: 64, thoughtChars: 0, activeErrorTexts: [] };
      }
      return { ok: true };
    },
    bridge: {
      async sprintLedger() { return { ok: true, data: {} }; },
      async completeSprint() { return { ok: true, data: {} }; },
      async releaseLeases() { return { ok: true, data: {} }; },
      async fetchRawFile(route) { rawFetched.push(route); return { ok: true }; },
      async ingestCapture(rawText) {
        const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
        for (const f of meta.filePaths) written.add(f);
        return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths } };
      },
      async reconcileSprint(opts = {}) {
        const exp = opts.expectedFiles || [];
        const ver = exp.filter((f) => written.has(f)), miss = exp.filter((f) => !written.has(f));
        return { ok: true, data: { verified_files: ver, missing_files: miss, all_expected_verified: ver.length > 0 && miss.length === 0, pending_parts: [] } };
      },
    },
  });
  await ctrl.seedStateFromHandoff({
    sent: false, staged: true, statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
    handoffPrompt: "[MED]\nTranscribe part02", handoffFileSpecs: [{ name: "part02.m4a", rel_path: "audio/data/m1/part02.m4a", is_binary: true }],
    plan: {
      sprint_id: "CORP-AUTO", title: "Corpus Auto-Advance", kind: "corpus", data_only: true, max_discovery_turns: 0,
      target_projects: ["audio"], context_files: ["AGENTS.md"], currentBatchIndex: 0,
      batches: [
        { id: "part02", title: "Part 2", gear: "MED", run_tests: false, expected_files: ["audio/data/m1/part02.md"], input_files: ["audio/data/m1/part02.m4a"], prompt: "Transcribe part02" },
        { id: "part03", title: "Part 3", gear: "MED", run_tests: false, expected_files: ["audio/data/m1/part03.md"], input_files: ["audio/data/m1/part03.m4a"], prompt: "Transcribe part03" },
      ],
    },
  });
  assert.equal(ctrl.promoteStagedComposerSend("[MED]\nTranscribe part02"), true);
  if (ctrl._activeLoopPromise) await ctrl._activeLoopPromise;
  assert.deepEqual(rawFetched, []);
  assert.equal(stageMsgs.length, 1);
  assert.equal(stageMsgs[0].fileSpecs[0].rel_path, "audio/data/m1/part03.m4a");
  assert.equal(stageMsgs[0].fileSpecs[0].raw_url, "/raw-file?rel_path=audio/data/m1/part03.m4a");
  assert.equal("content" in stageMsgs[0].fileSpecs[0], false);
  assert.equal(ctrl.state.plan.batches[0].status, "DONE");
  assert.equal(ctrl.state.plan.batches[1].status, "DONE");
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
});

test("test_completeManualActionsGate_guard", async () => {
  const ctrl = new SprintController({ sessionStore: null, sleepFn: async () => {}, bridge: { async sprintLedger() { return { ok: true, data: {} }; } } });
  ctrl.state.plan = {
    sprint_id: "SP-GUARD", title: "Guard", target_projects: ["chatx"], currentBatchIndex: 2,
    batches: [
      { id: "b1", status: "DONE", expected_files: ["chatx/lib/A.js"] },
      { id: "b2", status: "PENDING", expected_files: ["chatx/lib/B.js"] },
    ],
  };
  const blocked = await ctrl.completeManualActionsGate("Try premature complete.");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.equal(ctrl.state.plan.currentBatchIndex, 1);
  assert.notEqual(ctrl.state.status, SprintController.STATUS.COMPLETED);
  ctrl.state.plan.batches[1].status = "DONE";
  const done = await ctrl.completeManualActionsGate("All DONE.");
  assert.equal(done.ok, true);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
});

test("test_syncHeartbeatRegistration_keepalivePort", async () => {
  const sleepMsgs = [], createdPorts = [];
  const mockBridge = {
    async sprintLedger() { return { ok: true, data: { ok: true, ledger: {} } }; },
    async sessionSync() { return { ok: true, data: { ok: true } }; },
    async releaseLeases() { return { ok: true, data: { ok: true } }; },
    async reconcileSprint() { return { ok: true, data: { ok: true, all_verified: false, verified_files: [] } }; },
  };
  const sc = new SprintController({
    bridge: mockBridge, enableBackgroundHeartbeat: true, pathScopeGetter: () => "/app/chat-keepalive-1",
    runtimeMessenger: async (msg) => {
      if (msg?.type === GemxConfig.MSG.SLEEP_MS) { sleepMsgs.push(msg.ms); return { ok: true }; }
      if (msg?.type === GemxConfig.MSG.POLL_TURN_STREAM) return { ok: true, pageState: GemxConfig.PAGE_STATES.THINKING };
      return { ok: true };
    },
  });
  sc.keepaliveConnector = (info) => {
    const disconnectListeners = [], posted = [];
    const port = {
      name: info.name, posted, disconnected: false,
      postMessage(m) { posted.push(m); },
      disconnect() { this.disconnected = true; },
      onDisconnect: { addListener(fn) { disconnectListeners.push(fn); } },
      triggerServerDisconnect() { for (const fn of disconnectListeners) fn(); },
    };
    createdPorts.push(port);
    return port;
  };
  await sc._sleep(250);
  assert.deepEqual(sleepMsgs, [250]);
  await sc.seedDiscoveryFromLaunch({
    seedManifest: {
      sprint_id: "sp-keepalive-2b", title: "Keepalive Seed", target_projects: ["chatx"], gear: "HIGH",
      autonomy_mode: "yolo", max_discovery_turns: 2, context_files: ["AGENTS.md"], manual_actions: [],
      objective: "Verify keepalive port lifecycle.",
    },
    sent: false,
  });
  assert.equal(createdPorts.length, 0);
  sc.state.status = SprintController.STATUS.STREAMING;
  sc._syncHeartbeatRegistration();
  assert.equal(createdPorts.length, 1);
  assert.equal(createdPorts[0].name, "wmc-gemx-sprint-keepalive");
  assert.equal(createdPorts[0].posted[0].active, true);
  assert.equal(createdPorts[0].posted[0].sprintId, "sp-keepalive-2b");
  createdPorts[0].triggerServerDisconnect();
  sc._syncHeartbeatRegistration();
  assert.equal(createdPorts.length, 2);
  assert.equal(createdPorts[1].disconnected, false);
  sc.pauseSprint("Paused test");
  assert.equal(createdPorts[1].disconnected, true);
  assert.equal(createdPorts[1].posted.some((m) => m.type === "KEEPALIVE_STOP" && m.active === false), true);
});

test("test_isPausedStatus_manualAndIncomplete", () => {
  assert.equal(SprintController.isPausedStatus(SprintController.STATUS.PAUSED_INCOMPLETE_FILES), true);
  assert.equal(SprintController.isPausedStatus(SprintController.STATUS.AWAITING_MANUAL_ACTIONS), true);
  assert.equal(SprintController.isActiveOrPausedStatus(SprintController.STATUS.COMPLETED), false);
});

class Sprint2cR2ErrorStreamDraftSuite {
  static {
    test("test_streamRetry_reattachesPacks", async () => {
      const { FailedTurnRecoveryTracker: Tracker } = await import("../../../../lib/javascript/mxy/chatx/FailedTurnRecoveryTracker.js");
      const { SprintController: Ctrl } = await import("../../../../lib/javascript/mxy/chatx/SprintController.js");

      const tracker = new Tracker({ sessionStore: new MemSessionStorage(), pathScope: "/app/sp-err-stream" });
      tracker.recordTurnObservation({
        turnNumber: 3,
        isStreaming: true,
        promptText: "[HIGH]\nExecute Batch B2-patch-test",
        preCodeProse: "Identified zero-width insert_before span at line 1038. Verified SymbolPatchApplier anchor ordering, confirmed hunk boundary invariants, and isolated unit test regression cases.",
        visibleOutputChars: 640,
      });

      const healthyTurn1 = {
        turnNumber: 1,
        isStreaming: false,
        attachedChips: ["already_committed_seed.txt"],
        hasBottomActionBar: true,
        visibleOutputChars: 400,
        failureVerdict: { isFailed: false },
      };
      const wipedTurn3 = {
        turnNumber: 3,
        isStreaming: false,
        promptText: "[HIGH]\nExecute Batch B2-patch-test",
        attachedChips: ["read_slices_pack.txt"],
        preCodeProse: "",
        explicitErrorText: "An error occurred",
        captureBlocks: [],
      };
      const ctrl = new Ctrl({
        sessionStore: new MemSessionStorage(),
        recoveryTracker: tracker,
        enableBackgroundHeartbeat: false,
        getTurns: () => [healthyTurn1, wipedTurn3],
        sleepFn: async () => {},
      });
      ctrl.state.plan = {
        sprint_id: "sp-b4-err",
        title: "Stream Retry Sprint",
        target_projects: ["tasks"],
        currentBatchIndex: 0,
        batches: [
          {
            id: "B2-patch-test",
            title: "Patch & Test",
            gear: "HIGH",
            expected_files: ["tasks/lib/python/mxy/tasks/SymbolPatchApplier.py"],
            run_tests: true,
            prompt: "Patch SymbolPatchApplier.",
          },
        ],
      };
      ctrl.state.lastOutbound = {
        gear: "HIGH",
        prompt: "[HIGH]\nExecute Batch B2-patch-test",
        fileSpecs: [
          { name: "already_committed_seed.txt", safeName: "already_committed_seed.txt", content: "# seed" },
          { name: "read_slices_pack.txt", safeName: "read_slices_pack.txt", content: "# slices" },
        ],
      };

      const retryStep = ctrl._buildStreamRetryNextStep(
        'Stream error ("An error occurred")',
        { hasNewUserTurn: true, stopVisible: false },
        null
      );
      assert.equal(retryStep?.type, "SEND_OUTBOUND");
      assert.equal(retryStep?.gear, "HIGH");
      assert.equal(retryStep?.fileSpecs.length, 1);
      assert.equal(retryStep?.fileSpecs[0].name, "read_slices_pack.txt");
      assert.match(retryStep.prompt, /IMPORTANT: The previous attempt failed due to/);
      assert.match(retryStep.prompt, /Please emit Batch B2-patch-test\./);
      assert.match(retryStep.prompt, /Identified zero-width insert_before span at line 1038\./);
    });
  }
}

test("test_getManualActions_dedupAcrossFlow", async () => {
  const ctrl = new SprintController({ sessionStore: null, sleepFn: async () => {} });
  await ctrl.seedStateFromHandoff({
    plan: {
      sprint_id: "sp-dedup-flow",
      title: "Dedup Flow",
      target_projects: ["chatx"],
      manual_actions: [
        "Restart hodo-serve",
        {
          title: "Reload GemX unpacked extension",
          command: "open -a 'Google Chrome' 'chrome://extensions'",
          note: "Load v1.13.13",
        },
      ],
      batches: [{ id: "B1", title: "One", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" }],
      currentBatchIndex: 0,
    },
    manualActions: [
      { title: "Restart hodo-serve", command: "make hodo-serve", note: "Upgrade seed item" },
      { title: "Reload extension in Chrome", command: "open -a 'Google Chrome' 'chrome://extensions'", note: "Same cmd" },
    ],
    sent: false,
  });

  const actions = ctrl.getManualActions();
  assert.equal(actions.length, 2);
  assert.equal(actions[0].title, "Restart hodo-serve");
  assert.equal(actions[0].command, "make hodo-serve");
  assert.equal(actions[1].command, "open -a 'Google Chrome' 'chrome://extensions'");
});

test("test_createDefaultState_cleanAppliedIds", () => {
  const st = SprintController.createDefaultState();
  assert.equal(st.status, SprintController.STATUS.IDLE);
  assert.deepEqual(st.appliedBlockIds, []);
});

test("test_isBusyStatus_discoveringAndRunning", () => {
  assert.equal(SprintController.isBusyStatus(SprintController.STATUS.RUNNING), true);
  assert.equal(SprintController.isBusyStatus(SprintController.STATUS.DISCOVERING), true);
});
test("test_seedStateFromHandoff_delegatesStage0", async () => {
  const ctrl = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
  });

  const delegatedUnverified = await ctrl.seedStateFromHandoff({
    seedManifest: {
      sprint_id: "delegated-seed-1",
      title: "Delegated Stage-0 Seed",
      target_projects: ["chatx"],
      gear: "HIGH",
      max_discovery_turns: 2,
      prompt: "Inspect files and emit [SPRINT].",
    },
    sent: false,
    statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
    quotaDowngraded: false,
  });
  assert.equal(delegatedUnverified, true);
  assert.equal(ctrl.hasSeed(), true);
  assert.equal(ctrl.hasPlan(), false);
  assert.equal(ctrl.state.seedManifest.sprint_id, "delegated-seed-1");
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.ok(ctrl.state.pendingOutbound);
  assert.equal(ctrl.state.pendingOutbound.outboundKind, "seed_turn0");

  const delegatedQuota = await ctrl.seedStateFromHandoff({
    seedManifest: {
      sprint_id: "delegated-seed-2",
      title: "Quota Throttled Seed",
      target_projects: ["chatx"],
      gear: "HIGH",
      prompt: "Plan.",
    },
    sent: false,
    statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED,
    quotaDowngraded: true,
  });
  assert.equal(delegatedQuota, true);
  assert.equal(ctrl.hasSeed(), true);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUOTA);
});

test("test_focusContinuationTab_dispatchesFocusMsg", async () => {
  const sent = [];
  const notices = [];
  const ctrl = new SprintController({
    sessionStore: null,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    runtimeMessenger: async (msg) => {
      sent.push(msg);
      return msg.tabId === 909 ? { ok: true, tabId: 909 } : { ok: false, error: "Tab closed" };
    },
  });

  const missingRes = await ctrl.focusContinuationTab();
  assert.equal(missingRes.ok, false);

  ctrl.state.handoffTabId = 909;
  const okRes = await ctrl.focusContinuationTab();
  assert.equal(okRes.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, GemxConfig.MSG.FOCUS_TAB);
  assert.equal(sent[0].tabId, 909);

  ctrl.state.handoffTabId = 999;
  const errRes = await ctrl.focusContinuationTab();
  assert.equal(errRes.ok, false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].isErr, true);
});

test("test_buildSeedTaskDescription_fastRecon", () => {
  assert.equal(SprintController.buildSeedTaskDescription(null), "");
  const tick = String.fromCharCode(96);
  const rendered = SprintController.buildSeedTaskDescription({
    sprint_id: "sprint-2f-1",
    title: "Quick-Seed & Recon Sync",
    target_projects: ["core", "tasks", "chatx"],
    max_discovery_turns: 1,
    context_files: ["AGENTS.md", "WORKSPACE_INTERFACE.md"],
    manual_actions: [{ title: "Restart hodo-serve" }, "Reload GemX"],
    objective: `Sync ${tick}SeedHudRenderer${tick} and fast Turn-1 Recon.`,
  });

  assert.equal(rendered.includes(tick), false, "Must contain zero inline backticks");
  assert.match(rendered, /- \*\*Sprint ID:\*\* sprint-2f-1/);
  assert.match(rendered, /- \*\*Target Projects:\*\* core, tasks, chatx/);
  assert.match(rendered, /Turn-1 Recon Guard:.*4-6 terse target-lookup bullets/);
  assert.match(rendered, /zero pre-code architectural design sketch/);
  assert.match(rendered, /- \*\*Seed context_files:\*\* AGENTS\.md, WORKSPACE_INTERFACE\.md/);
  assert.match(rendered, /- \*\*Seed manual_actions:\*\* Restart hodo-serve; Reload GemX/);
  assert.match(rendered, /Sync SeedHudRenderer and fast Turn-1 Recon\./);
});

test("test_executeLoopSteps_burstRetryAndRestage", async () => {
  const sleepCalls = [];
  const stageSendCalls = [];
  const seedPack = { name: "recon_seed_pack.txt", safeName: "recon_seed_pack.txt", content: "# SEED\n" };
  let streamAttempt = 0;

  const manifestJson = JSON.stringify({
    sprint_id: "sp-burst-restage",
    title: "Burst Recovery Sprint",
    target_projects: ["chatx"],
    autonomy_mode: "manual",
    batches: [{ id: "B1", title: "Batch 1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Build A" }],
  });

  const turns = [];
  const ctrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    pollIntervalMs: 10,
    quiescenceMs: 5,
    getTurns: () => turns,
    sleepFn: async (ms) => {
      sleepCalls.push(ms);
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stageSendCalls.push(msg);
        return { ok: true, staged: true, sent: Boolean(msg.shouldSend), statusCode: "VERIFIED" };
      }
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: 0, modelCount: 0, stagedChipCount: 1, ts: 100 };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        streamAttempt += 1;
        if (streamAttempt === 1) {
          return {
            pageState: "ERROR_RATE_BURST",
            rateBurstDetected: true,
            hasNewUserTurn: false,
            hasNewModelTurn: false,
            stopVisible: false,
            thinkingActive: false,
            wipedChipCount: 1,
            restoredEditorChars: 42,
            preMountRollback: true,
            rollbackAlertText: "Too many requests right now. Try again shortly.",
          };
        }
        if (turns.length === 0) {
          turns.push(makeTurnFromRawBlock(1, `[SPRINT]\n${manifestJson}\n[/SPRINT]`));
        }
        return {
          pageState: "COMPLETE",
          hasNewUserTurn: true,
          hasNewModelTurn: true,
          stopVisible: false,
          thinkingActive: false,
          hasBottomActionBar: true,
          visibleChars: 160,
          thoughtChars: 20,
          activeErrorTexts: [],
        };
      }
      return { ok: true };
    },
  });
  ctrl.burstRetryDelayMs = 2000;

  await ctrl.seedDiscoveryFromLaunch({
    seedManifest: {
      sprint_id: "sp-burst-restage",
      title: "Burst Recovery Sprint",
      target_projects: ["chatx"],
      gear: "HIGH",
      autonomy_mode: "manual",
      max_discovery_turns: 1,
      objective: "Verify pre-mount rollback re-stage + 45s burst retry.",
    },
    seedPrompt: "[HIGH]\n### RECON SEED",
    seedFileSpecs: [seedPack],
    sent: true,
  });
  if (ctrl._activeLoopPromise) await ctrl._activeLoopPromise;

  assert.equal(stageSendCalls.length, 2);
  assert.equal(stageSendCalls[0].shouldSend, false, "First call re-stages wiped seedFileSpecs unsent");
  assert.equal(stageSendCalls[0].fileSpecs.length, 1);
  assert.equal(stageSendCalls[1].shouldSend, true, "Second call auto-submits after burst countdown");
  assert.equal(stageSendCalls[1].fileSpecs.length, 1);
  assert.ok(sleepCalls.filter((ms) => ms === 1000).length >= 2);
  assert.equal(ctrl.hasPlan(), true);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
});

test("test_sendStageAndSubmit_unblocksDraft", async () => {
  assert.equal(
    SprintController._classifySendFailureStatus({
      ok: false,
      userDraftProtected: true,
      statusCode: "USER_COMPOSER_DRAFT_PRESENT",
      error: "USER_COMPOSER_DRAFT_PRESENT",
    }),
    "SEND_ERROR"
  );

  const dispatched = [];
  const ctrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        dispatched.push(msg);
        return { ok: true, staged: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
      }
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: 1, modelCount: 1, lastTurnFp: { count: 1, tail: "" }, ts: 500 };
      }
      return { ok: true };
    },
  });

  const stepRes = await ctrl._sendStageAndSubmit({
    gear: "HIGH",
    prompt: "[HIGH]\nExecute Batch B3 cleanly",
    fileSpecs: [],
    outboundKind: "batch_step",
  });
  assert.equal(stepRes.paused, false);
  assert.equal(stepRes.userDraftProtected, undefined);
  assert.equal(dispatched.length, 1);
  assert.equal("requireEmptyOrExpectedDraft" in dispatched[0], false);
  assert.equal("expectedExistingPrompt" in dispatched[0], false);

  const rollbackStep = ctrl._buildStreamRetryNextStep("pre-mount rollback", { hasNewUserTurn: false }, null);
  assert.equal(rollbackStep.expectedExistingPrompt, "[HIGH]\nExecute Batch B3 cleanly");
  await ctrl._sendStageAndSubmit(rollbackStep);
  assert.equal(dispatched.length, 2);
  assert.equal("requireEmptyOrExpectedDraft" in dispatched[1], false);
  assert.equal(dispatched[1].expectedExistingPrompt, "[HIGH]\nExecute Batch B3 cleanly");

  const probeOut = await ctrl._sendProbeReplyDuringSprint("[HIGH]\n### [PROBE] Results\nok", "[HIGH]", []);
  assert.equal(probeOut.ok, true);
  assert.equal(probeOut.sent, true);
  assert.equal(probeOut.userDraftProtected, undefined);
  assert.equal(dispatched.length, 3);
  assert.equal("requireEmptyOrExpectedDraft" in dispatched[2], false);
});

test("test_proceedOneMoreTurnHere_turn24AndErr", async () => {
  const manifest = {
    sprint_id: "sp-p2-turn24-lease",
    title: "Turn-24 Soft Lease & Driver Error",
    target_projects: ["chatx"],
    autonomy_mode: "manual",
    batches: [
      { id: "B1", title: "Batch 1", gear: "MED", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "Build A" },
      { id: "B2", title: "Batch 2", gear: "MED", expected_files: ["chatx/lib/B.js"], run_tests: true, prompt: "Build B" },
      { id: "B3", title: "Batch 3", gear: "MED", expected_files: ["chatx/lib/C.js"], run_tests: true, prompt: "Build C" },
    ],
  };

  const harness = createScriptedHarness(
    async (_msg, nextTurnNum, sendIdx) => {
      if (sendIdx === 1) {
        return {
          turn: makeTurnFromRawBlock(nextTurnNum, "[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]"),
          ledgerPatch: { turnCount: 24, effectiveContextTokens: 460000, band: "RED" },
        };
      }
      return {
        turn: makeTurnFromRawBlock(nextTurnNum, "[FILE:chatx/lib/B.js]\nexport const B = 2;\n[/FILE:chatx/lib/B.js]"),
        ledgerPatch: { turnCount: 25, effectiveContextTokens: 485000, band: "RED" },
      };
    },
    { initialLedger: { turnCount: 23, effectiveContextTokens: 430000, band: "YELLOW" } }
  );

  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async ingestCapture(rawText) {
      const unwrapped = unwrapCaptureFenceForMockBridge(rawText);
      const meta = GemxConfig.inspectCapturePayload(unwrapped);
      return {
        ok: true,
        status: 200,
        data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths, updated_sha12: {}, has_incomplete_parts: false, pending_parts: [] },
      };
    },
    async runTests() {
      return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
    },
  };

  const store = new MemSessionStorage();
  const ctrl = new SprintController({
    bridge,
    injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: store,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    sleepFn: async () => {},
    autonomyMode: "manual",
  });

  await ctrl.startSprintFromManifest(manifest, { autonomyMode: "manual" });
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(ctrl.getCurrentBatch().id, "B2");
  assert.equal(harness.sentMessages.length, 1);

  const leaseGranted = await ctrl.proceedOneMoreTurnHere();
  assert.equal(leaseGranted, true);
  assert.equal(ctrl.state.singleTurnContextLease, false, "1-turn lease must be consumed on the leased outbound turn");
  assert.equal(harness.sentMessages.length, 2);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(ctrl.getCurrentBatch().id, "B3");

  harness.setLedger({ turnCount: 25, effectiveContextTokens: 785000 });
  const blockedAtHardWall = await ctrl.proceedOneMoreTurnHere();
  assert.equal(blockedAtHardWall, false);
  assert.equal(harness.sentMessages.length, 2);

  const errNotices = [];
  const errStore = new MemSessionStorage();
  const throwCtrl = new SprintController({
    sessionStore: errStore,
    getPathScope: () => "/app/chat_driver_err",
    onNotify: (msg, isErr) => errNotices.push({ msg, isErr }),
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        throw new Error("SQLITE_IOERR: simulated uncaught driver crash");
      }
      return { ok: true };
    },
  });
  const okCrash = await throwCtrl.startSprintFromManifest({
    sprint_id: "sp-driver-crash",
    title: "Driver Crash Capture",
    target_projects: ["chatx"],
    batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Go" }],
  });
  assert.equal(okCrash, false);
  assert.equal(throwCtrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(throwCtrl.state.lastError, "SQLITE_IOERR: simulated uncaught driver crash");
  assert.equal(throwCtrl._loopRunning, false);
  assert.equal(errNotices.some((n) => n.isErr && n.msg.includes("SQLITE_IOERR")), true);
  const persisted = JSON.parse(errStore.getItem("wmcGemxSprintState_v1::/app/chat_driver_err"));
  assert.equal(persisted.lastError, "SQLITE_IOERR: simulated uncaught driver crash");
});

test("test_hydrateBatch1_splitAndRetry_readScope", async () => {
  const { ReadCardController } = await import("../../../../lib/javascript/mxy/chatx/ReadCardController.js");

  const wsFiles = [
    { rel_path: "chatx/lib/BigA.js", bytes: 20 * 1024, sha256_12: "aaaa11112222" },
    { rel_path: "chatx/tests/TestBigA.js", bytes: 8 * 1024, sha256_12: "bbbb11112222" },
    { rel_path: "chatx/lib/BigB.js", bytes: 22 * 1024, sha256_12: "cccc11112222" },
    { rel_path: "chatx/tests/TestBigB.js", bytes: 9 * 1024, sha256_12: "dddd11112222" },
  ];
  const packCalls = [];
  let abortB1BOnce = true;

  const harness = createScriptedHarness(async (_msg, nextTurnNum, sendIdx) => {
    if (sendIdx === 1) {
      const splitUpd = {
        op: "split_current",
        current_batch: { id: "B1A", title: "Part A", expected_files: ["chatx/lib/BigA.js", "chatx/tests/TestBigA.js"] },
        insert_batches: [
          {
            id: "B1B",
            title: "Part B",
            gear: "MED",
            expected_files: ["chatx/lib/BigB.js", "chatx/tests/TestBigB.js"],
            run_tests: true,
            prompt: "Patch BigB and TestBigB.",
          },
        ],
      };
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          [
            "[SPRINT_UPDATE]",
            JSON.stringify(splitUpd),
            "[/SPRINT_UPDATE]",
            "[FILE:chatx/lib/BigA.js]\nexport class BigA {}\n[/FILE:chatx/lib/BigA.js]",
            "[FILE:chatx/tests/TestBigA.js]\n// test A\n[/FILE:chatx/tests/TestBigA.js]",
          ].join("\n")
        ),
      };
    }
    if (sendIdx === 2 && abortB1BOnce) {
      abortB1BOnce = false;
      return {
        turn: makeTurnFromRawBlock(nextTurnNum, "", {
          rawVisibleText: "An error occurred",
          hasBottomActionBar: false,
          failureVerdict: { isFailed: true, reasonCode: "EXPLICIT_ERROR", reasonLabel: "An error occurred" },
        }),
        hasBottomActionBar: false,
      };
    }
    return {
      turn: makeTurnFromRawBlock(
        nextTurnNum,
        "[FILE:chatx/lib/BigB.js]\nexport class BigB {}\n[/FILE:chatx/lib/BigB.js]\n[FILE:chatx/tests/TestBigB.js]\n// test B\n[/FILE:chatx/tests/TestBigB.js]"
      ),
    };
  });

  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: wsFiles } }; },
    async packFiles(opts) {
      packCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          packed: true,
          file_specs: [
            {
              name: opts.packName,
              content: "# METACLAW MULTI-FILE PACK\n",
              bytes: 30000,
              lines: 100,
              packed: true,
              sha256_12: `pack_${packCalls.length}`,
              manifest_files: opts.files.map((f) => ({ rel_path: f, bytes: 1024, sha256_12: "123456abcdef" })),
            },
          ],
        },
      };
    },
    async readFiles() {
      return {
        ok: true,
        status: 200,
        data: {
          packed: true,
          files: [{ rel_path: "chatx/lib/BigA.js", exists: true, sha256_12: "aaaa11112222" }],
          file_specs: [{ name: "read_b1_slice.txt", content: "# READ\n", bytes: 14000, packed: true, sha256_12: "readsha11111" }],
          formatted_reply: "### [READ] BigA",
        },
      };
    },
    async ingestCapture(rawText) {
      const unwrapped = unwrapCaptureFenceForMockBridge(rawText);
      const meta = GemxConfig.inspectCapturePayload(unwrapped);
      return {
        ok: true,
        status: 200,
        data: {
          counts: { FILE: meta.filePaths.length, SPRINT_UPDATE: meta.sprintUpdatePayloads.length },
          written_files: meta.filePaths,
          updated_sha12: {},
          sprint_updates: meta.sprintUpdatePayloads.map((s) => JSON.parse(s)),
        },
      };
    },
    async runTests() {
      return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
    },
  };

  const injector = new PromptAttachmentInjector({ bridge, sessionStore: null });
  const readController = new ReadCardController({ bridge, injector, sessionStore: null });
  const ctrl = new SprintController({
    bridge,
    injector,
    readController,
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    getWorkspaceFiles: () => wsFiles,
    sleepFn: async () => {},
  });

  // Stage a B1 read slice before split_current; it must NOT replay on B1B
  readController.setActiveSprintScope("P2.5", "B1");
  await readController.evaluateAutoRead({
    blockId: "prior-b1-read",
    turnNumber: 2,
    rawText: "[READ]\nchatx/lib/BigA.js\n[/READ]",
    ...GemxConfig.inspectCapturePayload("[READ]\nchatx/lib/BigA.js\n[/READ]"),
  });
  assert.equal(readController.getStagedTurnSpecs(3, { sprintId: "P2.5", batchId: "B1" }).length, 1);

  await ctrl.startSprintFromManifest({
    sprint_id: "P2.5",
    title: "Hydrate Batch1 Split Retry",
    target_projects: ["chatx"],
    batches: [
      {
        id: "B1",
        title: "Initial Combined",
        gear: "MED",
        expected_files: ["chatx/lib/BigA.js", "chatx/tests/TestBigA.js"],
        run_tests: true,
        prompt: "Patch BigA and TestBigA.",
      },
    ],
  });

  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(harness.sentMessages.length, 3);
  assert.equal(harness.sentMessages[0].fileSpecs.length, 1);
  assert.equal(harness.sentMessages[0].fileSpecs[0].name, "sp_P2.5_B1.txt");
  assert.equal(harness.sentMessages[1].fileSpecs.length, 1);
  assert.equal(harness.sentMessages[1].fileSpecs[0].name, "P2.5_B1B.txt");
  assert.equal(harness.sentMessages[2].fileSpecs.some((s) => s.name === "read_b1_slice.txt"), false);
  assert.equal(harness.sentMessages[2].fileSpecs.some((s) => s.name === "P2.5_B1B.txt"), true);
});

test("test_repairReadAndProbe_noTestRerun", async () => {
  let batchTestRuns = 0, readCalls = 0, probeCalls = 0;
  const observedRepairAttempts = [];
  const harness = createScriptedHarness(async (_msg, nextTurnNum, sendIdx) => {
    if (sendIdx === 1) return { turn: makeTurnFromRawBlock(nextTurnNum, "[FILE:chatx/lib/FixMe.js]\nexport const v = 0;\n[/FILE:chatx/lib/FixMe.js]") };
    if (sendIdx === 2) return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nchatx/lib/FixMe.js\n[/READ]") };
    if (sendIdx === 3) return { turn: makeTurnFromRawBlock(nextTurnNum, "[PROBE]\ncmd: git status -sb\n[/PROBE]") };
    return { turn: makeTurnFromRawBlock(nextTurnNum, "[FILE:chatx/lib/FixMe.js]\nexport const v = 1;\n[/FILE:chatx/lib/FixMe.js]\n[PATCH:chatx/tests/javascript/mxy/chatx/TestReverseCaller.js]\n@@ replace test('ok')\ntest('ok', () => {});\n[/PATCH:chatx/tests/javascript/mxy/chatx/TestReverseCaller.js]") };
  });
  let ctrl = null;
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async readFiles(opts) {
      readCalls += 1;
      observedRepairAttempts.push(ctrl.state.testRepairAttempts);
      return { ok: true, status: 200, data: { formatted_reply: `### [READ] Slice (${opts.files.join(",")})` } };
    },
    async runProbe() {
      probeCalls += 1;
      observedRepairAttempts.push(ctrl.state.testRepairAttempts);
      return { ok: true, status: 200, data: { formatted_reply: "[HIGH]\n### [PROBE] Output\nclean" } };
    },
    async ingestCapture(rawText) {
      const unwrapped = unwrapCaptureFenceForMockBridge(rawText), meta = GemxConfig.inspectCapturePayload(unwrapped);
      const written = [...meta.filePaths, ...(meta.patchPaths || [])];
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length, PATCH: (meta.patchPaths || []).length }, written_files: written, updated_sha12: {} } };
    },
    async runTests(opts) {
      if (opts.batchId === "final_all") return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
      batchTestRuns += 1;
      const ok = batchTestRuns >= 2;
      return { ok: true, status: 200, data: { test_result: { ran: true, ok, projects: ["chatx"], failed_projects: ok ? [] : ["gemx"], output: ok ? "PASS" : "FAIL: chatx/tests/javascript/mxy/chatx/TestReverseCaller.js\nAssertionError: 0 !== 1\n" } } };
    },
  };
  ctrl = new SprintController({
    bridge, injector: new PromptAttachmentInjector({ bridge, sessionStore: null }), maxTestRepairAttempts: 1,
    runtimeMessenger: harness.runtimeMessenger, sessionStore: null, getTurns: () => harness.turns, getLedger: harness.getLedger, sleepFn: async () => {},
  });
  await ctrl.startSprintFromManifest({
    sprint_id: "P2.5-repair-disc", title: "Repair Discovery Routing", target_projects: ["chatx"],
    batches: [{ id: "B1", title: "FixMe", gear: "HIGH", expected_files: ["chatx/lib/FixMe.js"], run_tests: true, prompt: "Build FixMe" }],
  });
  assert.equal(readCalls, 1);
  assert.equal(probeCalls, 1);
  assert.deepEqual(observedRepairAttempts, [1, 1]);
  assert.equal(batchTestRuns, 2);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);

  // Fail closed on 0-write repair, deduplicate header-hashed stage, and run mid-batch [READ] before batch restage
  let zeroTestRuns = 0, midReads = 0, rawStageSends = 0;
  const zTurns = [makeTurnFromRawBlock(2, "[PATCH:chatx/lib/FixMe.js]\n@@ replace v\nexport const v = 0;\n[/PATCH:chatx/lib/FixMe.js]")];
  const zCtrl = new SprintController({
    sessionStore: null, getTurns: () => zTurns, sleepFn: async () => {},
    runtimeMessenger: async (m) => { if (m.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) rawStageSends += 1; return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED }; },
    bridge: {
      async ingestCapture() { return { ok: true, status: 200, data: { counts: { FILE: 0, PATCH: 0 }, written_files: [] } }; },
      async readFiles() { midReads += 1; return { ok: true, status: 200, data: { formatted_reply: "### [READ] ok" } }; },
      async runTests() { zeroTestRuns += 1; return { ok: true, data: { test_result: { ran: true, ok: true } } }; },
    },
  });
  zCtrl.state.plan = { sprint_id: "ZERO-PROM", title: "Zero", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["chatx/lib/FixMe.js"], run_tests: true, prompt: "Go" }] };
  zCtrl.state.inTestRepair = true;
  assert.equal(await zCtrl._evaluateSettledTurn({}, {}), null);
  assert.equal(zeroTestRuns, 0);
  assert.equal(zCtrl.state.status, SprintController.STATUS.PAUSED);
  await zCtrl._sendStageAndSubmit({ gear: "MED", prompt: "[MED]\nUnique header prompt", outboundKind: "batch_step" });
  const dupOut = await zCtrl._sendStageAndSubmit({ gear: "MED", prompt: "[MED]\nUnique header prompt", outboundKind: "batch_step" });
  assert.equal(dupOut.deduplicatedPrompt, true);
  assert.equal(rawStageSends, 1);
  zTurns.push(makeTurnFromRawBlock(3, "[READ]\nchatx/lib/FixMe.js\n[/READ]"));
  const interceptOut = await zCtrl._sendStageAndSubmit({ gear: "MED", prompt: "[MED]\nRestage batch", outboundKind: "batch_step" });
  assert.equal(interceptOut.interceptedByUnappliedBlock, true);
  assert.equal(midReads, 1);
});

test("test_asyncStaleCallback_and_effortRetry", async () => {
  const recordedSleeps = [];
  const pillSyncs = [];
  let hardStopHits = 0;

  const harness = createScriptedHarness(async (_msg, nextTurnNum) => {
    if (hardStopHits === 0) {
      hardStopHits += 1;
      return {
        turn: makeTurnFromRawBlock(nextTurnNum, "", {
          rawVisibleText: "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
        }),
      };
    }
    return {
      turn: makeTurnFromRawBlock(nextTurnNum, "[FILE:chatx/lib/Target.js]\nexport const T = 1;\n[/FILE:chatx/lib/Target.js]"),
    };
  });

  const origMessenger = harness.runtimeMessenger;
  const wrappedMessenger = async (msg) => {
    if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
      pillSyncs.push(msg.targetLevel);
      return { ok: true, verified: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
    }
    return await origMessenger(msg);
  };

  const wsFiles = [{ rel_path: "chatx/lib/Target.js", bytes: 18 * 1024, sha256_12: "998877665544" }];
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: wsFiles } }; },
    async packFiles(opts) {
      return {
        ok: true,
        status: 200,
        data: {
          packed: true,
          file_specs: [{ name: opts.packName, content: "# PACK\n", bytes: 18432, packed: true, sha256_12: "pack99887766" }],
        },
      };
    },
    async ingestCapture(rawText) {
      const unwrapped = unwrapCaptureFenceForMockBridge(rawText);
      const meta = GemxConfig.inspectCapturePayload(unwrapped);
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths, updated_sha12: {} } };
    },
    async runTests(opts) {
      assert.ok(opts.sprintId === "P2.5-effort");
      assert.ok(opts.batchId === "B1" || opts.batchId === "final_all");
      return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
    },
  };

  const ctrl = new SprintController({
    bridge,
    injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: wrappedMessenger,
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    getWorkspaceFiles: () => wsFiles,
    sleepFn: async (ms) => recordedSleeps.push(ms),
  });

  await ctrl.startSprintFromManifest({
    sprint_id: "P2.5-effort",
    title: "Effort Auto-Retry & Stale Guard",
    target_projects: ["chatx"],
    batches: [{ id: "B1", title: "Target", gear: "HIGH", expected_files: ["chatx/lib/Target.js"], run_tests: true, prompt: "Patch Target." }],
  });

  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.deepEqual(pillSyncs, ["HIGH"]);
  assert.ok(recordedSleeps.some((ms) => ms >= 2700 && ms <= 3300));
  assert.equal(harness.sentMessages.length, 2);
  assert.equal(harness.sentMessages[1].prompt, harness.sentMessages[0].prompt);
  assert.equal(harness.sentMessages[1].fileSpecs.length, 1);

  // Stale manual/async ingest callback from old batch B0 is dropped cleanly
  ctrl.state.status = SprintController.STATUS.PAUSED;
  ctrl.state.plan.batches.push({ id: "B2", title: "Next", gear: "MED", expected_files: ["chatx/lib/Next.js"], prompt: "Next" });
  ctrl.state.plan.currentBatchIndex = 1;
  const staleManual = await ctrl.notifyManualBlockResolved(
    { blockId: "stale-b0", turnNumber: 1 },
    { batch_id: "B1", sprint_id: "P2.5-effort", counts: { FILE: 1 }, written_files: ["chatx/lib/Target.js"] }
  );
  assert.equal(staleManual, false);
});

test("test_maybeClaimPendingLaunch_dataOnlyBypass", async () => {
  const packCalls = [], stageMsgs = [];
  const wsFiles = [
    { rel_path: "AGENTS.md", sha256_12: "111111111111" },
    { rel_path: "config/prompts/profiles/gemini_web.md", sha256_12: "222222222222" },
    { rel_path: "WORKSPACE_INTERFACE.md", sha256_12: "333333333333" },
    { rel_path: "WORKSPACE_INVENTORY.md", sha256_12: "444444444444" },
    { rel_path: "qs/docs/AGENTS.md", sha256_12: "555555555555" },
    { rel_path: "qs/docs/INTERFACE.md", sha256_12: "666666666666" },
    { rel_path: "qs/docs/INVENTORY.md", sha256_12: "777777777777" },
    { rel_path: "qs/data/analysis/c1/summary.md", sha256_12: "888888888888" },
    { rel_path: "qs/data/bundles/corpus_chat_summary_wave_01.md", sha256_12: "999999999999" },
  ];
  const bypassManifest = {
    sprint_id: "qs-sum-w01", name: "QS Summary Wave 01", title: "QS Summary Wave 01",
    data_only: true, target_projects: ["qs"], max_discovery_turns: 0,
    context_files: ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "qs/data/bundles/corpus_chat_summary_wave_01.md"],
    batches: [{ id: "C01-c1", title: "Summary c1", gear: "HIGH", expected_files: ["qs/data/analysis/c1/summary.md"], run_tests: false, prompt: "Follow Master Prompt B." }],
  };
  const ctrl = new SprintController({
    sessionStore: new MemSessionStorage(), enableBackgroundHeartbeat: false, sleepFn: async () => {}, getWorkspaceFiles: () => wsFiles,
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: wsFiles } }; },
      async claimSprintLaunch(id) { return { ok: true, data: { claimed: true, launch: { launch_id: id, kind: "manifest", payload: bypassManifest } } }; },
      async packFiles(opts) { packCalls.push(opts); return { ok: true, data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# PACK\n" }] } }; },
      async reconcileSprint() { return { ok: true, data: { verified_files: [], missing_files: ["qs/data/analysis/c1/summary.md"], pending_parts: [] } }; },
      async sprintLedger() { return { ok: true, data: {} }; },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stageMsgs.push(msg);
        return { ok: false, sent: false, staged: true, statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED, quotaDowngraded: true };
      }
      return { ok: true, sent: true, tabId: 808 };
    },
  });
  const claimRes = await ctrl.maybeClaimPendingLaunch({ pending_sprint_launch: { launch_id: "lnch-bypass-01" } });
  assert.equal(claimRes.claimed, true);
  assert.equal(claimRes.ok, true);
  assert.equal(packCalls.length, 1);
  assert.deepEqual(packCalls[0].files, ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "qs/data/bundles/corpus_chat_summary_wave_01.md"]);

  await ctrl.startSprintFromManifest(bypassManifest);
  assert.equal(packCalls.length, 1, "Explicit data-only bypass must not pre-hydrate expected_files via /pack");
  assert.equal(stageMsgs.length, 1);
  assert.equal(stageMsgs[0].cleanSlate, true);
  assert.deepEqual(stageMsgs[0].fileSpecs, []);
});

test("test_yolo422Quarantine_monotonic2ndRepairAndPause", async () => {
  const buildScripted422Ctrl = ({ preflightLines, onIngest, notices }) => {
    const writtenFiles = new Set();
    const harness = createScriptedHarness(
      (_msg, nextTurnNum) => {
        const rawBlock = `[FILE:chatx/lib/A.js]\nexport const v = ${nextTurnNum};\n[/FILE:chatx/lib/A.js]`;
        return { turn: makeTurnFromRawBlock(nextTurnNum, rawBlock) };
      },
      {
        onStageAndSend(msg) {
          if (msg.shouldSend === false) {
            return { ok: true, staged: true, sent: false, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false };
          }
          return null;
        },
      }
    );
    const ctrl = new SprintController({
      sessionStore: harness.store,
      yoloAutoStart: true,
      maxRepairAttempts: 1,
      getTurns: () => harness.turns,
      getLedger: harness.getLedger,
      pathScopeGetter: harness.getPath,
      runtimeMessenger: harness.runtimeMessenger,
      onVerifiedEffort: harness.recordVerifiedEffort,
      onNotify: (msg, isErr) => notices.push({ msg, isErr }),
      sleepFn: async () => {},
      bridge: {
        async getPrompts() { return { ok: true, data: { prompts: {} } }; },
        async sprintLedger() { return { ok: true, data: {} }; },
        async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
        async packFiles() { return { ok: true, data: { file_specs: [] } }; },
        async completeSprint() { return { ok: true, data: {} }; },
        async releaseLeases() { return { ok: true, data: {} }; },
        async batchPreflight({ files }) {
          return {
            ok: true,
            data: {
              files: files.map((f) => ({ rel_path: f, exists: true, lines: preflightLines, bytes: 20000, mandatory_patch: true })),
              contract_markdown: `### PRE-BATCH MECHANICAL CONTRACT:\n- chatx/lib/A.js: ${preflightLines}L`,
            },
          };
        },
        ingestCapture: (rawText, opts) => onIngest(rawText, opts, writtenFiles),
        async reconcileSprint() {
          const hasA = writtenFiles.has("chatx/lib/A.js");
          return { ok: true, data: { verified_files: hasA ? ["chatx/lib/A.js"] : [], missing_files: hasA ? [] : ["chatx/lib/A.js"], pending_parts: [] } };
        },
        async runTests() {
          return {
            ok: true, status: 200,
            data: {
              ok: true, ran: true, project_results: { chatx: { ok: true, ran: true } },
              test_result: { ran: true, ok: true, project_results: { chatx: { ok: true, ran: true } } },
            },
          };
        },
      },
    });
    return { ctrl, harness, writtenFiles };
  };

  let ingestCall = 0;
  const notices1 = [];
  const { ctrl: ctrl1, harness: harness1 } = buildScripted422Ctrl({
    preflightLines: 740,
    notices: notices1,
    async onIngest(_rawText, _opts, writtenFiles) {
      ingestCall += 1;
      if (ingestCall <= 2) {
        const lines = ingestCall === 1 ? 784 : 758;
        return {
          ok: false, status: 422, error: `Class spans ${lines} lines (max 750).`,
          data: {
            ok: false, quarantined: true,
            quarantine: { file_count: 1, files_dir: "tasks/data/.quarantine/files" },
            error: `Class spans ${lines} lines (max 750).`,
            errors: [{ rel_path: "chatx/lib/A.js", line: lines, message: `Class spans ${lines} lines (max 750).` }],
          },
        };
      }
      writtenFiles.add("chatx/lib/A.js");
      return {
        ok: true, status: 200,
        data: { counts: { FILE: 1 }, written_files: ["chatx/lib/A.js"], updated_sha12: { "chatx/lib/A.js": "111122223333" } },
      };
    },
  });
  await ctrl1.startSprintFromManifest({
    sprint_id: "MONO-OK",
    title: "3-Round 422 Auto-Repair",
    target_projects: ["chatx"],
    autonomy_mode: "yolo",
    batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["chatx/lib/A.js"], run_tests: false, prompt: "Write A" }],
  });
  assert.equal(ingestCall, 3, "Expected initial attempt + 2 repair turns -> 200 OK");
  assert.equal(ctrl1.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(notices1.some((n) => /launching 2nd repair/.test(n.msg)), true);
  assert.equal(harness1.sentMessages.at(-1)?.gear, "HIGH");

  let stalledIngest = 0;
  const notices2 = [];
  const { ctrl: ctrl2, harness: harness2 } = buildScripted422Ctrl({
    preflightLines: 750,
    notices: notices2,
    async onIngest() {
      stalledIngest += 1;
      const lines = stalledIngest === 1 ? 770 : 775;
      return {
        ok: false, status: 422, error: `Class spans ${lines} lines (max 750).`,
        data: {
          ok: false, quarantined: true,
          quarantine: { file_count: 1, files_dir: "tasks/data/.quarantine/files" },
          error: `Class spans ${lines} lines (max 750).`,
          errors: [
            { rel_path: "chatx/lib/A.js", line: lines, message: `Class spans ${lines} lines (max 750).` },
            { rel_path: "chatx/lib/A.js", line: 120, message: "Method run spans 120 lines (max 110)." },
          ],
        },
      };
    },
  });
  await ctrl2.startSprintFromManifest({
    sprint_id: "MONO-HALT",
    title: "Duplicate Signature Early Halt",
    target_projects: ["chatx"],
    autonomy_mode: "yolo",
    batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["chatx/lib/A.js"], run_tests: false, prompt: "Write A" }],
  });
  assert.equal(stalledIngest, 3, "Allows non-monotonic distinct Attempt 2 in HIGH then halts early on duplicate Attempt 3 signature");
  assert.equal(ctrl2.state.status, SprintController.STATUS.PAUSED_QUARANTINE);
  assert.equal(harness2.sentMessages.at(-1)?.shouldSend, false, "Must stage unsent repair draft in composer");
  assert.equal(harness2.sentMessages.at(-1)?.gear, "HIGH");
  assert.match(harness2.sentMessages.at(-1)?.prompt || "", /\[OO-HEADROOM: 750 \/ 750L \(\+0 max net lines -- FROZEN MONOLITH\)\]/);
  assert.equal(notices2.some((n) => n.isErr && /duplicate identical error signature/.test(n.msg) && /staged unsent/.test(n.msg)), true);
});

test("test_singlePackDiscovery_reconBatchRepair", async () => {
  let readFilesCount = 0;
  let testRuns = 0;
  const probeReqs = [];
  const writtenFiles = new Set();
  const manifestJson = JSON.stringify({
    sprint_id: "sp-single-pack",
    title: "Single-Pack Discovery",
    target_projects: ["chatx"],
    batches: [
      {
        id: "B1",
        title: "Batch 1",
        gear: "MED",
        expected_files: ["chatx/lib/A.js"],
        run_tests: true,
        prompt: "Write A.js",
      },
    ],
  });

  const harness = createScriptedHarness(async (_msg, nextTurnNum, sendIdx) => {
    if (sendIdx === 1) {
      return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nAGENTS.md\n[/READ]\n[PROBE]\ncmd: pwd\n[/PROBE]") };
    }
    if (sendIdx === 2) {
      return { turn: makeTurnFromRawBlock(nextTurnNum, `[SPRINT]\n${manifestJson}\n[/SPRINT]`) };
    }
    if (sendIdx === 3) {
      return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nchatx/Makefile\n[/READ]\n[PROBE]\ncmd: ls\n[/PROBE]") };
    }
    if (sendIdx === 4) {
      return { turn: makeTurnFromRawBlock(nextTurnNum, "[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]") };
    }
    if (sendIdx === 5) {
      return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nchatx/lib/A.js\n[/READ]\n[PROBE]\ncmd: git status -sb\n[/PROBE]") };
    }
    return { turn: makeTurnFromRawBlock(nextTurnNum, "[FILE:chatx/lib/A.js]\nexport const A = 2;\n[/FILE:chatx/lib/A.js]") };
  });

  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
    async packFiles(opts) {
      return { ok: true, data: { packed: true, file_specs: [{ name: opts.packName, content: "# SEED\n" }] } };
    },
    async readFiles() {
      readFilesCount += 1;
      return { ok: true, data: { formatted_reply: "unexpected /read-files call" } };
    },
    async runProbe(_raw, opts) {
      probeReqs.push(opts);
      const pName = `discovery_t${opts.turnNumber}_ab12cd.txt`;
      return {
        ok: true,
        status: 200,
        data: {
          coalesced_read: true,
          packed: true,
          file_specs: [{ name: pName, rel_path: `tasks/data/.packs/${pName}`, packed: true, content: `# PACK ${pName}\n` }],
          formatted_reply: `${opts.gearTag}\n### [READ] + [PROBE] Discovery Results (packed into ${pName})`,
        },
      };
    },
    async ingestCapture(rawText) {
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      for (const rel of meta.filePaths) writtenFiles.add(rel);
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths, updated_sha12: {} } };
    },
    async reconcileSprint() {
      const hasA = writtenFiles.has("chatx/lib/A.js");
      return { ok: true, data: { verified_files: hasA ? ["chatx/lib/A.js"] : [], missing_files: hasA ? [] : ["chatx/lib/A.js"], pending_parts: [] } };
    },
    async sprintLedger() { return { ok: true, data: {} }; },
    async runTests(opts) {
      if (opts.batchId === "final_all") {
        return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
      }
      testRuns += 1;
      const ok = testRuns >= 2;
      return {
        ok: true,
        status: 200,
        data: { test_result: { ran: true, ok, projects: ["chatx"], failed_projects: ok ? [] : ["gemx"], output: ok ? "PASS" : "AssertionError: A" } },
      };
    },
  };

  const store = new MemSessionStorage();
  const injector = new PromptAttachmentInjector({ bridge, sessionStore: null });
  const readCtrl = new ReadCardController({ sessionStore: store, pathScope: "/app/c_disc", bridge, injector });
  const probeCtrl = new ProbeCardController({ sessionStore: store, pathScope: "/app/c_disc", bridge, injector, readController: readCtrl });

  const ctrl = new SprintController({
    bridge,
    injector,
    readController: readCtrl,
    probeController: probeCtrl,
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: store,
    getPathScope: () => "/app/c_disc",
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    getWorkspaceFiles: () => [],
    maxProbeSubturns: 3,
    maxTestRepairAttempts: 1,
    sleepFn: async () => {},
  });

  await ctrl.startSeedDiscovery({
    sprint_id: "sp-single-pack",
    title: "Single-Pack Discovery",
    target_projects: ["chatx"],
    autonomy_mode: "yolo",
    max_discovery_turns: 1,
    prompt: "Discover and implement A.js.",
  });

  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(readFilesCount, 0, "Stage-0, mid-batch, and repair READ+PROBE must coalesce via POST /probe");
  assert.equal(probeReqs.length, 3);
  assert.deepEqual(probeReqs[0].readFiles, ["AGENTS.md"]);
  assert.deepEqual(probeReqs[1].readFiles, ["chatx/Makefile"]);
  assert.deepEqual(probeReqs[2].readFiles, ["chatx/lib/A.js"]);

  const discSends = harness.sentMessages.filter(
    (m) => Array.isArray(m.fileSpecs) && m.fileSpecs.some((s) => /^discovery_t\d+_/.test(s.name || ""))
  );
  assert.equal(discSends.length, 3);
  for (const msg of discSends) {
    assert.equal(msg.fileSpecs.length, 1);
    assert.match(msg.fileSpecs[0].name, /^discovery_t[1-9]\d*_[0-9a-f]{6}\.txt$/);
  }
  for (const turnIdx of [1, 3, 5]) {
    const blk = harness.turns[turnIdx - 1].captureBlocks[0];
    assert.equal(readCtrl.hasAutoEvaluated(blk.blockId), true);
    assert.equal(probeCtrl.hasAutoEvaluated(blk.blockId), true);
  }

  harness.turns.push({
    turnNumber: 7,
    isStreaming: false,
    captureBlocks: [
      { blockId: "sep-r7", turnNumber: 7, rawText: "[READ]\ncore/Makefile\n[/READ]", hasReadBlock: true, channels: ["READ"] },
      { blockId: "sep-p7", turnNumber: 7, rawText: "[PROBE]\ncmd: uname\n[/PROBE]", isProbeBlock: true, channels: ["PROBE"] },
    ],
  });
  ctrl.state.lastProcessedTurnNumber = 6;
  ctrl.state.probeSubturnCount = 0;
  const combStep = await ctrl._maybeEvaluateCombinedBatchReadAndProbe();
  assert.equal(combStep.type, "SEND_OUTBOUND");
  assert.equal(readFilesCount, 0);
  assert.equal(combStep.fileSpecs.length, 1);
  assert.equal(combStep.fileSpecs[0].name, "discovery_t7_ab12cd.txt");
  assert.equal(readCtrl.hasAutoEvaluated("sep-r7"), true);
  assert.equal(probeCtrl.hasAutoEvaluated("sep-p7"), true);
});

test("test_yoloTwoConsecutiveReads_nudgeAndAutoSend", async () => {
  const writtenFiles = new Set();
  const manifestJson = JSON.stringify({
    sprint_id: "P2.10-NUDGE",
    title: "Two-Read Convergence Nudge",
    target_projects: ["chatx"],
    autonomy_mode: "yolo",
    batches: [
      {
        id: "B1",
        title: "Converge Batch",
        gear: "MED",
        expected_files: ["chatx/lib/Converged.js"],
        run_tests: true,
        prompt: "Write Converged.js.",
      },
    ],
  });

  const harness = createScriptedHarness(async (_msg, nextTurnNum, sendIdx) => {
    if (sendIdx === 1) return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nAGENTS.md\n[/READ]") };
    if (sendIdx === 2) return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nMakefile\n[/READ]") };
    if (sendIdx === 3) return { turn: makeTurnFromRawBlock(nextTurnNum, `[SPRINT]\n${manifestJson}\n[/SPRINT]`) };
    if (sendIdx === 4) return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nchatx/Makefile\n[/READ]") };
    if (sendIdx === 5) return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nchatx/package.json\n[/READ]") };
    return {
      turn: makeTurnFromRawBlock(
        nextTurnNum,
        "[FILE:chatx/lib/Converged.js]\nexport const CONVERGED = 1;\n[/FILE:chatx/lib/Converged.js]"
      ),
    };
  });

  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
    async readFiles(opts) {
      return {
        ok: true,
        status: 200,
        data: {
          files: opts.files.map((f) => ({ rel_path: f, exists: true, sha256_12: "abcdef123456" })),
          formatted_reply: `### [READ] Slice (${opts.files.join(", ")})`,
        },
      };
    },
    async ingestCapture(rawText) {
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      for (const rel of meta.filePaths) writtenFiles.add(rel);
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths, updated_sha12: {} } };
    },
    async reconcileSprint() {
      const hasFile = writtenFiles.has("chatx/lib/Converged.js");
      return { ok: true, data: { verified_files: hasFile ? ["chatx/lib/Converged.js"] : [], missing_files: hasFile ? [] : ["chatx/lib/Converged.js"], pending_parts: [] } };
    },
    async sprintLedger() { return { ok: true, data: {} }; },
    async runTests() {
      return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
    },
  };

  const ctrl = new SprintController({
    bridge,
    injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    sleepFn: async () => {},
  });

  await ctrl.startSeedDiscovery({
    sprint_id: "P2.10-NUDGE",
    title: "Two-Read Convergence Nudge",
    target_projects: ["chatx"],
    autonomy_mode: "yolo",
    max_discovery_turns: 2,
    prompt: "Inspect and emit manifest.",
  });

  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(harness.sentMessages.length, 6);
  for (const msg of harness.sentMessages) assert.equal(msg.shouldSend, true);

  assert.equal(harness.sentMessages[1].prompt.includes("CONVERGENCE NUDGE"), false);
  assert.match(harness.sentMessages[2].prompt, /CONVERGENCE NUDGE \(2 consecutive \[READ\] turns\):/);
  assert.match(harness.sentMessages[2].prompt, /\[SPRINT\] \.\.\. \[\/SPRINT\] JSON manifest/);

  assert.equal(harness.sentMessages[4].prompt.includes("CONVERGENCE NUDGE"), false);
  assert.match(harness.sentMessages[5].prompt, /CONVERGENCE NUDGE \(2 consecutive \[READ\] turns\):/);
  assert.match(harness.sentMessages[5].prompt, /\[PATCH:\.\.\.\] or \[FILE:\.\.\.\]/);

  // Explicit setYoloAutoStart(false) during Stage-0 discovery still honors unsent staging
  const stagedMsgs = [];
  const manualToggleCtrl = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { ok: true, baseline: { userCount: 1, modelCount: 1, lastTurnFp: { count: 1, tail: "" }, ts: 1 } };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stagedMsgs.push(msg);
        return { ok: true, staged: true, sent: Boolean(msg.shouldSend), statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
      }
      return { ok: true };
    },
  });
  await manualToggleCtrl.setYoloAutoStart(false);
  manualToggleCtrl.state.seedManifest = { sprint_id: "sp-off", title: "Off", target_projects: ["chatx"], autonomy_mode: "yolo" };
  manualToggleCtrl.state.status = SprintController.STATUS.DISCOVERING;
  const stagedRes = await manualToggleCtrl._sendStageAndSubmit({
    gear: "HIGH",
    prompt: "[HIGH]\nConverge",
    fileSpecs: [],
    outboundKind: "discovery_converge",
  });
  assert.equal(stagedRes.paused, true);
  assert.equal(stagedRes.stagedUnsent, true);
  assert.equal(stagedMsgs[0].shouldSend, false);
});

test("test_quotaPacer_92PauseSoftMedAndAutoResume", async () => {
  let nowMs = Date.parse("2026-12-07T18:00:00Z");
  const resetAt = nowMs + 20 * 60 * 1000;
  let liveQuota = { accountSlot: 0, fiveHourPct: 93, fiveHourResetAt: resetAt, weeklyPct: 16, sampledAt: nowMs };
  let packCalls = 0;
  const stagedAndSent = [];
  const ctrl = new SprintController({
    sessionStore: null, yoloAutoStart: true, nowFn: () => nowMs, sleepFn: async () => {},
    bridge: {
      lastStatusData: { quota_status: { primary: liveQuota } },
      async getStatus() {
        this.lastStatusData = { quota_status: { primary: liveQuota } };
        return { ok: true, data: this.lastStatusData };
      },
      async sprintLedger() { return { ok: true, data: {} }; },
      async reconcileSprint() { return { ok: true, data: { verified_files: [], missing_files: ["chatx/lib/Q.js"], pending_parts: [] } }; },
      async batchPreflight() { return { ok: true, data: { contract_markdown: "### PRE-BATCH CONTRACT" } }; },
      async packFiles() { packCalls += 1; return { ok: true, data: { file_specs: [{ name: "q_pack.txt", content: "// q" }] } }; },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.REFRESH_QUOTA_STATUS) return { ok: true, snapshot: liveQuota };
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return { ok: true, baseline: { userCount: 1, modelCount: 1, lastTurnFp: { count: 1, tail: "" }, ts: nowMs } };
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stagedAndSent.push(msg);
        return { ok: false, staged: true, sent: false, statusCode: GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED, quotaGearLocked: true };
      }
      return { ok: true };
    },
  });
  await ctrl.startSprintFromManifest({
    sprint_id: "QUOTA-PACER", title: "Quota Pacer Test", target_projects: ["chatx"], autonomy_mode: "yolo",
    batches: [{ id: "B1-q", title: "Soft MED Eligible Batch", gear: "HIGH", expected_files: ["chatx/lib/Q.js"], run_tests: false, prompt: "Build Q" }],
  });
  ctrl.state.plan.batches[0].med_eligible = true;
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUOTA_WINDOW);
  assert.equal(ctrl.state.quotaWindowResumeAt, resetAt + 61000);
  assert.equal(packCalls, 0);
  assert.equal(stagedAndSent.length, 0);
  nowMs = resetAt + 30000;
  assert.equal((await ctrl.onHeartbeatTick({ ts: nowMs })).resumed, false);
  assert.equal(stagedAndSent.length, 0);
  nowMs = resetAt + 61000;
  liveQuota = { accountSlot: 0, fiveHourPct: 85, fiveHourResetAt: nowMs + 5 * 3600 * 1000, weeklyPct: 17, sampledAt: nowMs };
  assert.equal((await ctrl.onHeartbeatTick({ ts: nowMs })).resumed, true);
  assert.equal(stagedAndSent.length, 1);
  assert.equal(stagedAndSent[0].gear, "MED");
  assert.match(stagedAndSent[0].prompt, /^\[MED\]/);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUOTA_WINDOW);
});

test("test_settleDoublePoll_and_revokeDraft", async () => {
  let sleptMs = 0;
  let editorTxt = "[MED]\nMissing files draft";
  const written = new Set();
  let turns = [{ turnNumber: 2, isStreaming: false, rawVisibleText: "Mounting fence...", hasBottomActionBar: false, captureBlocks: [] }];
  const doc = {
    hidden: false,
    querySelector: (s) => (s.includes("ql-editor") ? { textContent: editorTxt, innerText: editorTxt, children: [], getAttribute: () => "true", dispatchEvent() {} } : null),
    querySelectorAll: () => [],
  };
  const ctrl = new SprintController({
    doc, sessionStore: null, yoloAutoStart: true,
    getTurns: () => turns,
    onRefreshDom: () => {
      if (sleptMs >= 1600 && turns[0].captureBlocks.length === 0) {
        turns = [makeTurnFromRawBlock(2, "[FILE:chatx/lib/Late.js]\nexport const L = 1;\n[/FILE:chatx/lib/Late.js]")];
      }
    },
    sleepFn: async (ms) => { sleptMs += ms; },
    bridge: {
      async ingestCapture() { written.add("chatx/lib/Late.js"); return { ok: true, status: 200, data: { written_files: ["chatx/lib/Late.js"], counts: { FILE: 1 } } }; },
      async reconcileSprint() { return { ok: true, data: { verified_files: Array.from(written), missing_files: written.size ? [] : ["chatx/lib/Late.js"], pending_parts: [] } }; },
      async sprintLedger() { return { ok: true, data: {} }; },
    },
  });
  ctrl.state.plan = { sprint_id: "SETTLE-1", title: "Settle", autonomy_mode: "yolo", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["chatx/lib/Late.js"], run_tests: false }] };
  ctrl.recordStagedComposerPrompt(editorTxt, { gear: "MED", outboundKind: "missing_files", turnNumber: 2, fileSpecs: [{ name: "diag.txt" }] });
  assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl)?.autoStagedForTurn, 2);
  const step = await ctrl._evaluateSettledTurn({ streamErrorDetected: false }, { gear: "MED", prompt: "Do B1" });
  assert.equal(step?.type, "CONTINUE_AFTER_INGEST");
  assert.ok(sleptMs >= 1600);
  assert.equal(written.has("chatx/lib/Late.js"), true);
  assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl), null);
});

test("test_nullBatchGuard_discoveryAndAllDone", async () => {
  const idleCtrl = new SprintController({ sessionStore: null, sleepFn: async () => {} });
  assert.throws(() => idleCtrl._buildCurrentBatchStepSpec(), /No active sprint batch available/);

  const stage0Ctrl = new SprintController({ sessionStore: null, sleepFn: async () => {}, bridge: { async sprintLedger() { return { ok: true, data: {} }; } } });
  stage0Ctrl.state.seedManifest = { sprint_id: "STAGE0-UPD", title: "Stage-0 Update Seed", target_projects: ["chatx"], gear: "HIGH", max_discovery_turns: 1, objective: "Discover Stage-0 targets." };
  const stage0Step = await stage0Ctrl._continueAfterVerifiedIngest(null, { sprint_updates: [{ op: "append_manual_actions", append_manual_actions: [{ title: "Reload GemX", command: "", note: "Reload extension" }] }] });
  assert.deepEqual(stage0Step, { type: "SEND_SEED_PLAN" });
  assert.equal(stage0Ctrl.getManualActions().length, 1);
  assert.equal(stage0Ctrl._buildCurrentBatchStepSpec().outboundKind, "seed_turn0");

  const discCtrl = new SprintController({ sessionStore: null, sleepFn: async () => {}, bridge: { async sprintLedger() { return { ok: true, data: {} }; } } });
  discCtrl.state.plan = { sprint_id: "NULL-TO-SEED", title: "Empty Queue To Seed", target_projects: ["chatx"], currentBatchIndex: 0, batches: [] };
  const discStep = await discCtrl._continueAfterVerifiedIngest(null, {});
  assert.deepEqual(discStep, { type: "SEND_SEED_PLAN" });
  assert.equal(discCtrl.hasSeed(), true);
  assert.equal(discCtrl.state.plan, null);
  assert.equal(discCtrl._buildCurrentBatchStepSpec().outboundKind, "seed_turn0");

  const ingested = [], finalTests = [];
  const turns = [makeTurnFromRawBlock(3, "[FILE:chatx/lib/FinalSettled.js]\nexport const F = 1;\n[/FILE:chatx/lib/FinalSettled.js]")];
  const doneCtrl = new SprintController({
    sessionStore: null, yoloAutoStart: true, postSettleRecheckMs: 0, getTurns: () => turns, sleepFn: async () => {},
    bridge: {
      async ingestCapture(raw) { ingested.push(raw); return { ok: true, status: 200, data: { written_files: ["chatx/lib/FinalSettled.js"], counts: { FILE: 1 } } }; },
      async runTests(payload) { finalTests.push(payload); return { ok: true, data: { test_result: { ran: true, ok: true, failed_projects: [], project_results: { chatx: { ok: true } } } } }; },
      async completeSprint() { return { ok: true, data: {} }; },
      async sprintLedger() { return { ok: true, data: {} }; },
    },
  });
  doneCtrl.state.plan = { sprint_id: "ALL-DONE-GUARD", title: "All Done Null Guard", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B1", title: "Finished", gear: "MED", expected_files: ["chatx/lib/FinalSettled.js"], prompt: "Done" }] };
  Object.assign(doneCtrl.state, { completedBatchIds: ["B1"], manifestTurnNumber: 1, batchStartTurnNumber: 2, lastProcessedTurnNumber: 2 });
  assert.equal(doneCtrl.getCurrentBatch(), null);
  assert.equal(doneCtrl._buildCurrentBatchStepSpec().outboundKind, "stage4_fallback");
  doneCtrl.state.inFinalAllGate = false;
  assert.equal(await doneCtrl._handleSendBatchLoopStep(doneCtrl, doneCtrl._loopRunId), null);
  assert.equal(ingested.length, 1);
  assert.equal(finalTests.length, 1);
  assert.equal(finalTests[0].batchId, "final_all");
  assert.equal(doneCtrl.state.status, SprintController.STATUS.COMPLETED);
});

test("test_recoveryCleanSlateSettleAndSeqGuards", async () => {
  let editorTxt = "", toastVisible = true, sleptMs = 0;
  const removedChips = [], sentStageMsgs = [], ackedRuns = [];
  const editor = { tagName: "DIV", className: "ql-editor", children: [], get textContent() { return editorTxt; }, set textContent(v) { editorTxt = v; }, get innerText() { return editorTxt; }, set innerText(v) { editorTxt = v; }, innerHTML: "", getAttribute: (k) => (k === "contenteditable" ? "true" : null), dispatchEvent() {} };
  const tray = { querySelectorAll: (s) => (s.includes("Remove") ? [{ tagName: "BUTTON", getAttribute: (k) => (k === "aria-label" ? "Remove stale_fail.txt" : null), closest: () => null, click: () => removedChips.push("stale_fail.txt") }] : []) };
  const doc = { hidden: false, querySelector: (s) => (s.includes("ql-editor") ? editor : null), querySelectorAll: (s) => (s.includes("rich-textarea") ? [tray] : []) };
  const hud = {
    doc, pendingFailedTestMeta: { mtime: 55.2, test_run_id: 9 },
    bridge: { ackTestRun: async (p) => (ackedRuns.push(p), { ok: true }) },
    els: { testToast: { classList: { contains: (c) => c === "visible" && toastVisible, remove: (c) => { if (c === "visible") toastVisible = false; } } } },
  };
  let turns = [{ turnNumber: 4, isStreaming: false, promptText: "[HIGH]\nDo B8", rawVisibleText: "Partial", explicitErrorText: "Stream cut", captureBlocks: [] }];
  let nextTestRes = { ran: true, ok: false, test_run_id: 8, ingest_seq: 3, failed_projects: ["chatx"], output: "FAIL: stale\n" };
  const ctrl = new SprintController({
    doc, hud, sessionStore: null, maxStreamRetries: 0, getTurns: () => turns,
    onRefreshDom: () => {
      if (sleptMs >= 1600 && ctrl.state.inTestRepair && turns[0]?.turnNumber === 6 && turns[0].captureBlocks.length === 0) {
        turns = [makeTurnFromRawBlock(6, "[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]")];
      }
    },
    sleepFn: async (ms) => { sleptMs += ms; },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return { userCount: 4, modelCount: 4, lastTurnFp: { count: 4, tail: "" }, ts: 100 };
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) { sentStageMsgs.push(msg); return { ok: true, staged: true, sent: Boolean(msg.shouldSend), statusCode: GemxConfig.PICKER_STATUS.VERIFIED }; }
      return { ok: true };
    },
    bridge: {
      async readFiles() { return { ok: true, status: 200, data: { formatted_reply: "### [READ] Slice" } }; },
      async ingestCapture() { return { ok: true, status: 200, data: { ingest_seq: 5, counts: { FILE: 1 }, written_files: ["chatx/lib/A.js"] } }; },
      async reconcileSprint() { return { ok: true, data: { verified_files: ["chatx/lib/A.js"], missing_files: [], pending_parts: [] } }; },
      async runTests() { return { ok: true, status: 200, data: { test_result: nextTestRes } }; },
      async sprintLedger() { return { ok: true, data: {} }; },
    },
  });
  ctrl.state.plan = { sprint_id: "SP-B8B", title: "B8B Guards", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B8", title: "B8", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "Patch A" }] };
  ctrl.state.lastOutbound = { gear: "HIGH", prompt: "[HIGH]\nDo B8", fileSpecs: [{ name: "stale_fail.txt" }] };

  // 1. _buildStreamRetryNextStep records StagedDraftRevoker provenance when setting pendingOutbound
  assert.equal(ctrl._buildStreamRetryNextStep("Stream cut", { hasNewUserTurn: true, stopVisible: false }, turns[0]), null);
  assert.equal(ctrl.state.pendingOutbound?.outboundKind, "stream_retry");
  assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl)?.autoStagedForTurn, 4);
  assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl)?.autoStagedReason, "stream_retry");

  // 2. Settled [READ] clears stale pre-discovery pendingOutbound, and fresh automated staging passes cleanSlate: true
  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_d, txt) => { editorTxt = txt; };
  try {
    editorTxt = ctrl.state.pendingOutbound.prompt;
    turns = [makeTurnFromRawBlock(5, "[READ]\nchatx/lib/A.js\n[/READ]")];
    const readStep = await ctrl._evaluateSettledTurn({}, ctrl.state.lastOutbound);
    assert.equal(readStep?.type, "SEND_OUTBOUND");
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl), null);
    assert.equal(editorTxt, "");

    await ctrl._sendStageAndSubmit({ gear: "HIGH", prompt: "[HIGH]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR", outboundKind: "repair_tests" });
    assert.equal(sentStageMsgs.at(-1)?.cleanSlate, true);
    assert.equal(toastVisible, false, "Auto-repair send dismisses failed-test toast");
    await ctrl._sendStageAndSubmit({ gear: "MED", prompt: "[MED]\nRollback retry", expectedExistingPrompt: "[MED]\nOrig", outboundKind: "stream_retry" });
    assert.equal(sentStageMsgs.at(-1)?.cleanSlate, undefined);

    // 3. Settled repair turn stabilizes late Mode B block before empty check, and stale test_run_id/ingest_seq is rejected
    sleptMs = 0;
    Object.assign(ctrl.state, { inTestRepair: true, testRepairAttempts: 1, lastTestRunId: 9, lastIngestSeq: 4 });
    turns = [{ turnNumber: 6, isStreaming: false, rawVisibleText: "Late repair mount...", captureBlocks: [] }];
    const settledRepair = await ctrl._evaluateSettledTurn({}, ctrl.state.lastOutbound);
    assert.equal(settledRepair?.type, "CONTINUE_AFTER_INGEST");
    assert.equal(ctrl.state.lastIngestSeq, 5);
    assert.equal(await ctrl._runCurrentBatchTestsStep(), null, "Stale test_run_id/ingest_seq must be dropped");

    // 4. notifyManualBlockResolved runs SprintRecoveryCleaner BEFORE resuming and passing tests dismiss toast
    editorTxt = "[HIGH]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR - stale";
    removedChips.length = 0;
    toastVisible = true;
    hud.pendingFailedTestMeta = { mtime: 66.0, test_run_id: 10 };
    ctrl.state.pendingOutbound = { gear: "HIGH", prompt: editorTxt, outboundKind: "repair_tests" };
    ctrl.state.status = SprintController.STATUS.PAUSED_QUARANTINE;
    let cleanedBeforeResume = false;
    ctrl._launchDriver = async () => {
      cleanedBeforeResume = editorTxt === "" && ctrl.state.pendingOutbound === null && !toastVisible && removedChips.includes("stale_fail.txt");
      return true;
    };
    assert.equal(await ctrl.notifyManualBlockResolved({ blockId: "m-6", turnNumber: 6 }, { ingest_seq: 6, counts: { FILE: 1 }, written_files: ["chatx/lib/A.js"] }), true);
    assert.equal(cleanedBeforeResume, true);
    assert.equal(ctrl.state.lastIngestSeq, 6);

    toastVisible = true;
    hud.pendingFailedTestMeta = { mtime: 70.0, test_run_id: 11 };
    nextTestRes = { ran: true, ok: true, test_run_id: 12, ingest_seq: 6, projects: ["chatx"], project_results: { chatx: { ok: true } } };
    await ctrl._runCurrentBatchTestsStep();
    assert.equal(toastVisible, false);
    assert.equal(ctrl.state.lastTestRunId, 12);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});

test("test_retryTransientSendError_lateMountGuard", async () => {
  let waitedMs = 0, stageCalls = 0, editorTxt = "";
  const editor = {
    tagName: "DIV", className: "ql-editor", children: [],
    get textContent() { return editorTxt; }, set textContent(v) { editorTxt = v; },
    get innerText() { return editorTxt; }, set innerText(v) { editorTxt = v; },
    innerHTML: "", getAttribute: (k) => (k === "contenteditable" ? "true" : null), dispatchEvent() {},
  };
  const doc = { hidden: false, querySelector: (s) => (s.includes("ql-editor") ? editor : null), querySelectorAll: () => [] };
  const turns = [{ turnNumber: 2, isStreaming: false }];
  const ctrl = new SprintController({
    doc, sessionStore: null, enableBackgroundHeartbeat: false, getTurns: () => turns,
    onRefreshDom: () => { if (waitedMs >= 4000 && turns.length === 1) turns.push({ turnNumber: 3, isStreaming: true }); },
    sleepFn: async (ms) => { waitedMs += ms; },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return { userCount: 2, modelCount: 2, ts: 100 };
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stageCalls += 1;
        editorTxt = msg.prompt;
        return { ok: false, staged: true, sent: false, statusCode: "SEND_ERROR", error: "SEND_NOT_ACCEPTED: Send click did not start a new turn." };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        return waitedMs >= 4000
          ? { hasNewUserTurn: true, stopVisible: true, thinkingActive: true, pageState: "STREAMING" }
          : { hasNewUserTurn: false, hasNewModelTurn: false, stopVisible: false, thinkingActive: false, pageState: "IDLE" };
      }
      return { ok: true };
    },
  });
  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_d, txt) => { editorTxt = txt; };
  try {
    const out = await ctrl._sendStageAndSubmit({
      gear: "HIGH",
      prompt: "[HIGH]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR - Turn 2",
      fileSpecs: [],
      outboundKind: "repair_tests",
    });
    assert.equal(out.paused, false);
    assert.equal(stageCalls, 1, "Must never re-stage Turn k-1 failure prompt after >6s late Turn k mount");
    assert.equal(editorTxt, "");
    assert.equal(ctrl.state.pendingOutbound, null);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});
