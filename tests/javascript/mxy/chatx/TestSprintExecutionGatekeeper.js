import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintExecutionGatekeeper } from "../../../../lib/javascript/mxy/chatx/SprintExecutionGatekeeper.js";

const LARGE_LOG_PAD_16KB = "# large test log padding line\n".repeat(560);

test("SprintExecutionGatekeeper.syncPlanWithServerUpdates unwraps SprintPlanReducer.applyUpdate envelope and handleResumeSyncHalt bounds 1-round Quarantine repair", async () => {
  const staged = [], notices = [];
  const ctrl = {
    constructor: SprintController, _quarantinedBlockIds: new Set(),
    state: {
      ...SprintController.createDefaultState(),
      plan: {
        sprint_id: "sp-gk-sync", title: "Gatekeeper Sync", target_projects: ["chatx"], currentBatchIndex: 0, authorizedControlPlaneFiles: [],
        batches: [{ id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "Build A" }],
      },
    },
    hasPlan: () => Array.isArray(ctrl.state.plan?.batches) && ctrl.state.plan.batches.length > 0,
    getCurrentBatch: () => ctrl.state.plan.batches[0],
    injector: { stageRetryPromptInComposer: async (p) => staged.push(p) },
    onNotify: (m, isErr) => notices.push({ m, isErr }),
    _setStatus: (s, d) => { ctrl.state.status = s; ctrl.state.statusDetail = d; },
    _persistState: () => {}, _emitStateChange: () => {},
  };

  const upd = { op: "append", batches: [{ id: "B2", title: "Batch 2", gear: "MED", expected_files: ["chatx/lib/B.js"], run_tests: true, prompt: "Build B" }] };
  assert.equal(SprintExecutionGatekeeper.syncPlanWithServerUpdates(ctrl, [upd]), true);
  assert.equal(ctrl.hasPlan(), true);
  assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1", "B2"]);
  assert.equal(SprintExecutionGatekeeper.syncPlanWithServerUpdates(ctrl, [upd]), false);

  const haltPayload = {
    halted: true, haltKind: "quarantine", failedTurnNumber: 4,
    failedBlock: { blockId: "b-t4", filePaths: ["chatx/lib/A.js"] },
    failedResponse: { status: 400, data: { quarantined: true, error: "SyntaxError in A.js" } },
  };
  const r1 = await SprintExecutionGatekeeper.handleResumeSyncHalt(ctrl, haltPayload, [{ turnNumber: 4, isStreaming: false }]);
  assert.equal(r1?.type, "SEND_OUTBOUND");
  const r2 = await SprintExecutionGatekeeper.handleResumeSyncHalt(ctrl, haltPayload, [{ turnNumber: 4, isStreaming: false }]);
  assert.equal(r2, null);
  assert.equal(staged.length, 1);
  assert.ok(notices.some((n) => n.isErr && n.m.includes("Turn #4") && n.m.includes("chatx/lib/A.js")));
});

test("SprintExecutionGatekeeper resets missingFilesPromptCount on strict file progress and pauses under PAUSED_INCOMPLETE_FILES on zero-progress stalls", () => {
  const batchSpec = {
    id: "b-multi",
    title: "6-file batch",
    gear: "HIGH",
    expected_files: ["a.js", "b.js", "c.js", "d.js", "e.js", "f.js"],
  };
  const notices = [];
  const fakeCtrl = {
    constructor: SprintController,
    maxMissingFilePrompts: 2,
    state: {
      ...SprintController.createDefaultState(),
      status: SprintController.STATUS.RUNNING,
      verifiedBatchFiles: ["a.js", "b.js"],
      missingFilesPromptCount: 1,
      lastVerifiedBatchFileCount: 0,
    },
    getCurrentBatch: () => batchSpec,
    _persistState: () => {},
    _renderTemplate: (_k, vars) => `[${vars.GEAR}] Missing: ${vars.MISSING_FILES_BULLETS}`,
    _setStatus(st, detail) {
      this.state.status = st;
      this.state.statusDetail = detail;
    },
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
  };

  const step1 = SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(fakeCtrl);
  assert.equal(step1.type, "SEND_OUTBOUND");
  assert.equal(fakeCtrl.state.lastVerifiedBatchFileCount, 2);
  assert.equal(fakeCtrl.state.missingFilesPromptCount, 0);

  fakeCtrl.state.missingFilesPromptCount = 1;
  fakeCtrl.state.verifiedBatchFiles = ["a.js", "b.js", "c.js", "d.js"];
  const step2 = SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(fakeCtrl);
  assert.equal(step2.type, "SEND_OUTBOUND");
  assert.equal(fakeCtrl.state.lastVerifiedBatchFileCount, 4);
  assert.equal(fakeCtrl.state.missingFilesPromptCount, 0);

  const stall1 = SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(fakeCtrl);
  assert.equal(stall1.type, "SEND_OUTBOUND");
  assert.equal(fakeCtrl.state.missingFilesPromptCount, 1);

  const stall2 = SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(fakeCtrl);
  assert.equal(stall2.type, "SEND_OUTBOUND");
  assert.equal(fakeCtrl.state.missingFilesPromptCount, 2);

  const paused = SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(fakeCtrl);
  assert.equal(paused, null);
  assert.equal(fakeCtrl.state.status, SprintController.STATUS.PAUSED_INCOMPLETE_FILES);
  assert.notEqual(fakeCtrl.state.status, SprintController.STATUS.HALTED_MAX_DEBUG);
  assert.equal(
    fakeCtrl.state.statusDetail,
    "Paused — 4/6 batch files written; click Resume to request remaining 2 file(s)."
  );
  assert.equal(notices.length, 1);
});

test("SprintExecutionGatekeeper.verifyProjectTestReceipts validates per-project ok receipts and rejects missing or failed entries", () => {
  const clean = SprintExecutionGatekeeper.verifyProjectTestReceipts(["tasks", "core", "chatx"], {
    ran: true,
    ok: true,
    project_results: {
      tasks: { ok: true, exit_code: 0, duration_sec: 4.1 },
      core: { ok: true, exit_code: 0, duration_sec: 1.2 },
      chatx: { ok: true, exit_code: 0, duration_sec: 3.5 },
    },
  });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.failedProjects, []);

  const missingGemx = SprintExecutionGatekeeper.verifyProjectTestReceipts(["tasks", "chatx"], {
    ran: true,
    ok: true,
    project_results: {
      tasks: { ok: true, exit_code: 0, duration_sec: 4.1 },
    },
  });
  assert.equal(missingGemx.ok, false);
  assert.deepEqual(missingGemx.missingProjects, ["chatx"]);
  assert.deepEqual(missingGemx.failedProjects, ["chatx"]);

  const failedProj = SprintExecutionGatekeeper.verifyProjectTestReceipts(["core", "chatx"], {
    ran: true,
    ok: true,
    project_results: {
      core: { ok: true, exit_code: 0, duration_sec: 1.0 },
      chatx: { ok: false, exit_code: 1, duration_sec: 2.3 },
    },
  });
  assert.equal(failedProj.ok, false);
  assert.deepEqual(failedProj.failedProjects, ["chatx"]);
});

test("SprintExecutionGatekeeper inlines <=15 KB chat-scoped failure logs with fileSpecs: [] across repair & HALTED_MAX_DEBUG without extra repair-round spec calls, stamps Mode B badges, and gates Stage-4", async () => {
  const stagedPayloads = [];
  const recordedFailureLogs = [];
  const testOutputArgs = [];
  const barUpdates = new Map();
  let repairRoundSpecCalls = 0;
  const origBuildRepair = PromptAttachmentInjector.buildSprintTestRepairSpec;
  PromptAttachmentInjector.buildSprintTestRepairSpec = (opts) => {
    repairRoundSpecCalls += 1;
    return origBuildRepair.call(PromptAttachmentInjector, opts);
  };

  try {
    const fakeCtrl = {
      constructor: SprintController,
      tabId: 55,
      sessionId: "gemx:55",
      maxTestRepairAttempts: 1,
      pathScopeGetter: () => "/app/chat-55",
      state: {
        ...SprintController.createDefaultState(),
        testRepairAttempts: 0,
      },
      bridge: {
        getLastTestOutput: async (prov) => {
          testOutputArgs.push(prov);
          return {
            ok: true,
            data: {
              output: "AssertionError: scoped chat-55 failure\n",
              traceback_slices: [{ rel_path: "gemx/Demo.js", symbol: "Demo.run", code: "throw 1;" }],
            },
          };
        },
      },
      injector: {
        promptTemplates: null,
        recordSprintFailureLog: (rec) => recordedFailureLogs.push(rec),
        stageSpecsInComposer: async (specs, prompt) => {
          stagedPayloads.push({ specs, prompt });
        },
      },
      readController: { markEvaluated: () => {} },
      probeController: { markEvaluated: () => {} },
      onBlockStateUpdate: (bid, patch) => barUpdates.set(bid, patch),
      onNotify: () => {},
      getCurrentBatch: () => ({ id: "b1" }),
      _ensurePromptsLoaded: async () => {},
      _persistState: () => {},
      _now: () => 9000,
      _setStatus(st, detail) {
        this.state.status = st;
        this.state.statusDetail = detail;
      },
    };

    const round1 = await SprintExecutionGatekeeper.handleFailedTestGate(fakeCtrl, {
      gateKind: "batch",
      gateLabel: "Batch b1 (gemx)",
      batchId: "b1",
      testResult: { ran: true, ok: false, failed_projects: ["chatx"] },
    });
    assert.equal(round1.type, "SEND_OUTBOUND");
    assert.deepEqual(round1.fileSpecs, [], "<= 15 KB repair turn must inline log with fileSpecs: []");
    assert.match(round1.prompt, /scoped chat-55 failure/);
    assert.equal(recordedFailureLogs.length, 0);
    assert.equal(repairRoundSpecCalls, 1);

    const res = await SprintExecutionGatekeeper.handleFailedTestGate(fakeCtrl, {
      gateKind: "batch",
      gateLabel: "Batch b1 (gemx)",
      batchId: "b1",
      testResult: { ran: true, ok: false, failed_projects: ["chatx"] },
    });
    assert.equal(res, null);
    assert.equal(repairRoundSpecCalls, 1);
    assert.equal(fakeCtrl.state.status, SprintController.STATUS.HALTED_MAX_DEBUG);
    assert.equal(testOutputArgs.length, 2);
    assert.deepEqual(testOutputArgs[1], {
      sessionId: "gemx:55",
      tabId: 55,
      chatScope: "/app/chat-55",
    });
    assert.equal(stagedPayloads.length, 1);
    assert.deepEqual(stagedPayloads[0].specs, []);
    assert.match(stagedPayloads[0].prompt, /scoped chat-55 failure/);
    assert.equal(recordedFailureLogs.length, 0);

    const readBlk = { blockId: "rd-1", hasReadBlock: true, channels: ["READ"] };
    SprintExecutionGatekeeper.stampDiscoveryBlocks(fakeCtrl, [readBlk], "running", "READ");
    assert.equal(barUpdates.get("rd-1").badgeText, "⏳ Auto-Sprint running READ…");
    SprintExecutionGatekeeper.stampDiscoveryBlocks(fakeCtrl, [readBlk], "done", "READ");
    assert.equal(barUpdates.get("rd-1").badgeText, "✅ Auto-Sprint Executed & Sent");

    SprintExecutionGatekeeper.recordBatchAppliedBlocks(fakeCtrl, [{ blockId: "fl-1" }], "2 FILE");
    SprintExecutionGatekeeper.updateBatchTestBlockBadges(fakeCtrl, "running", ["chatx"]);
    assert.match(barUpdates.get("fl-1").badgeText, /Running Seatbelt tests/);
    SprintExecutionGatekeeper.updateBatchTestBlockBadges(fakeCtrl, "pass", ["chatx"]);
    assert.equal(barUpdates.get("fl-1").badgeText, "✅ Sprint Applied (2 FILE) · Tests PASS (chatx)");

    const turns = [
      { turnNumber: 1, isStreaming: false, uid: "m-1" },
      { turnNumber: 2, isStreaming: true, uid: "m-2-streaming" },
    ];
    const armed = await SprintExecutionGatekeeper.detectActiveStreamForResume(fakeCtrl, turns, turns[1]);
    assert.equal(fakeCtrl.state.status, SprintController.STATUS.STREAMING);
    assert.equal(armed.modelCount, 1);
    assert.equal(armed.lastModelUid, "");
    assert.equal(armed.lastTurnFp.uid, "");
    assert.equal(armed.lastTurnFp.count, 1);

    const s4 = SprintExecutionGatekeeper.buildStage4VerificationPrompt(
      { title: "Sprint 2C-R" },
      [{ title: "Restart daemon", command: "python3 tasks/bin/sync_todos.py --serve", note: "v1.12.6" }]
    );
    assert.match(s4, /```bash\npython3 tasks\/bin\/sync_todos\.py --serve\n```/);
    assert.equal(GemxConfig.parsePromptGearTag(s4), "LOW");
  } finally {
    PromptAttachmentInjector.buildSprintTestRepairSpec = origBuildRepair;
  }
});

test("Sprint 2C-R3/R5: handleFailedTestGate attaches and deduplicates >15 KB failure logs across repair attempts and HALTED_MAX_DEBUG while uploading distinct >15 KB logs", async () => {
  const stagedComposerCalls = [];
  const realInjector = new PromptAttachmentInjector({
    sessionStore: null,
    getPathScope: () => "/app/chat-b3-gate",
    runtimeMessenger: async (msg) => {
      stagedComposerCalls.push(msg);
      return { ok: true };
    },
  });

  const ctrl = {
    constructor: SprintController,
    tabId: 88,
    sessionId: "gemx:88",
    maxTestRepairAttempts: 2,
    pathScopeGetter: () => "/app/chat-b3-gate",
    state: {
      ...SprintController.createDefaultState(),
      testRepairAttempts: 0,
    },
    injector: realInjector,
    getTurns: () => [
      {
        turnNumber: 1,
        attachedChips: ["last_test_output_B3_try1.txt"],
        promptText: "[MED]\nAttempt 1",
        visibleOutputTokens: 150,
      },
    ],
    onNotify: () => {},
    _ensurePromptsLoaded: async () => {},
    _persistState: () => {},
    _now: () => 5000,
    _setStatus(st, detail) {
      this.state.status = st;
      this.state.statusDetail = detail;
    },
  };

  const sameLog = "FAIL: TestAlpha\nAssertionError: identical failure log\n" + LARGE_LOG_PAD_16KB;

  const try1 = await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch",
    gateLabel: "Batch B3 (gemx)",
    batchId: "B3",
    testResult: { ran: true, ok: false, output: sameLog, failed_projects: ["chatx"] },
  });
  assert.equal(try1.type, "SEND_OUTBOUND");
  assert.equal(try1.fileSpecs.length, 1);
  assert.equal(try1.fileSpecs[0].name, "last_test_output_B3_try1.txt");

  const try2 = await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch",
    gateLabel: "Batch B3 (gemx)",
    batchId: "B3",
    testResult: { ran: true, ok: false, output: sameLog, failed_projects: ["chatx"] },
  });
  assert.equal(try2.type, "SEND_OUTBOUND");
  assert.deepEqual(try2.fileSpecs, []);
  assert.match(try2.prompt, /Already attached in this chat is .*last_test_output_B3_try1\.txt/);

  const halted = await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch",
    gateLabel: "Batch B3 (gemx)",
    batchId: "B3",
    testResult: { ran: true, ok: false, output: sameLog, failed_projects: ["chatx"] },
  });
  assert.equal(halted, null);
  assert.equal(ctrl.state.status, SprintController.STATUS.HALTED_MAX_DEBUG);
  assert.equal(stagedComposerCalls.length, 1);
  assert.deepEqual(stagedComposerCalls[0].fileSpecs, []);
  assert.match(stagedComposerCalls[0].promptSnippet, /Already attached in this chat is last_test_output_B3_try1\.txt/);

  ctrl.state.testRepairAttempts = 2;
  const distinctLog = "FAIL: TestBeta\nReferenceError: brandNewBug is not defined\n" + LARGE_LOG_PAD_16KB;
  await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch",
    gateLabel: "Batch B3 (gemx)",
    batchId: "B3",
    testResult: { ran: true, ok: false, output: distinctLog, failed_projects: ["chatx"] },
  });
  assert.equal(stagedComposerCalls.length, 2);
  assert.equal(stagedComposerCalls[1].fileSpecs.length, 1);
  assert.equal(stagedComposerCalls[1].fileSpecs[0].name, "last_test_output_B3_try3.txt");
});

test("Sprint 2C-R3 B4: resolveStage4TargetProjects and runStage4FinalAllGate scope tests strictly to target_projects (+ audiox, compactorx, gemx when common touched)", async () => {
  const scopedNoCommon = SprintExecutionGatekeeper.resolveStage4TargetProjects({
    target_projects: ["chatx", "tasks"],
  });
  assert.equal(scopedNoCommon.allProjects, false);
  assert.deepEqual(scopedNoCommon.projects, ["chatx", "tasks"]);

  const inferredFromBatches = SprintExecutionGatekeeper.resolveStage4TargetProjects({
    target_projects: [],
    batches: [{ expected_files: ["core/lib/A.js", "tasks/lib/B.py"] }],
  });
  assert.equal(inferredFromBatches.allProjects, false);
  assert.deepEqual(inferredFromBatches.projects, [
    "core",
    "tasks",
    "audio",
    "compactorx",
    "chatx",
  ]);

  const scopedWithCommon = SprintExecutionGatekeeper.resolveStage4TargetProjects({
    target_projects: ["core", "chatx", "tasks"],
  });
  assert.equal(scopedWithCommon.allProjects, false);
  assert.deepEqual(scopedWithCommon.projects, [
    "core",
    "chatx",
    "tasks",
    "audio",
    "compactorx",
  ]);

  const explicitAll = SprintExecutionGatekeeper.resolveStage4TargetProjects({
    target_projects: ["tasks"],
    all_projects: true,
  });
  assert.equal(explicitAll.allProjects, true);
  assert.equal(explicitAll.label, "--all");

  const runCalls = [];
  let completedReason = "";
  const ctrl = {
    constructor: SprintController,
    tabId: 71,
    sessionId: "gemx:71",
    pathScopeGetter: () => "/app/c71",
    state: {
      ...SprintController.createDefaultState(),
      plan: {
        sprint_id: "sp-scoped-final",
        title: "Scoped Gate",
        target_projects: ["core", "tasks"],
        batches: [],
      },
    },
    bridge: {
      runTests: async (payload) => {
        runCalls.push(payload);
        return {
          ok: true,
          data: {
            test_result: {
              ran: true,
              ok: true,
              project_results: {
                core: { ok: true },
                tasks: { ok: true },
                audio: { ok: true },
                compactorx: { ok: true },
                chatx: { ok: true },
              },
            },
          },
        };
      },
    },
    getManualActions: () => [],
    completeManualActionsGate: async (reason) => {
      completedReason = reason;
    },
    _setStatus(st, detail) {
      this.state.status = st;
      this.state.statusDetail = detail;
    },
    onNotify: () => {},
  };

  await SprintExecutionGatekeeper.runStage4FinalAllGate(ctrl);
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0].allProjects, false);
  assert.deepEqual(runCalls[0].projects, ["core", "tasks", "audio", "compactorx", "chatx"]);
  assert.match(completedReason, /final \(core, tasks, audio, compactorx, chatx\)/);
  assert.equal(completedReason.includes("--all"), false);
});

class Sprint2cR3ConfigAndRootStage4MappingSuite {
  static {
    test("Sprint 2C-R3 B4 repair: resolveStage4TargetProjects maps config slug and root expected_files to todo and strips ./ prefixes", () => {
      const mapped = SprintExecutionGatekeeper.resolveStage4TargetProjects({
        target_projects: ["core", "./chatx", "config"],
        batches: [
          { expected_files: ["core/package.json"] },
          { expected_files: ["Makefile", "chatx/tests/TestDemoView.js"] },
        ],
      });
      assert.equal(mapped.allProjects, false);
      assert.deepEqual(mapped.projects, ["core", "chatx", "tasks", "audio", "compactorx"]);
      assert.equal(mapped.projects.includes("config"), false);
    });
  }
}

class Sprint2cR4GatekeeperAndBadgeStateSuite {
  static {
    test("Sprint 2C-R4 B1: syncPlanWithServerUpdates deduplicates batch rows and tracks applied/rejected SPRINT_UPDATE blockIds, and renderSprintUpdateBadge renders Pending/Applied/Rejected", async () => {
      const { SprintHudRenderer } = await import("../../../../lib/javascript/mxy/chatx/SprintHudRenderer.js");

      const ctrl = {
        constructor: SprintController,
        appliedBlockIds: new Set(),
        state: {
          ...SprintController.createDefaultState(),
          plan: {
            sprint_id: "sp-r4-dedup",
            title: "R4 Dedup",
            target_projects: ["chatx"],
            currentBatchIndex: 0,
            authorizedControlPlaneFiles: [],
            batches: [
              { id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "A" },
              { id: "b1", title: "Duplicate B1", gear: "HIGH", expected_files: ["chatx/tests/TestA.js"], run_tests: true, prompt: "A" },
            ],
          },
        },
        hasPlan: () => true,
        _persistState: () => {},
        _emitStateChange: () => {},
      };

      const splitUpd = {
        op: "split_current",
        reason: "Split under 45 KB",
        current_batch: { id: "B1", expected_files: ["chatx/lib/A.js"] },
        insert_batches: [
          { id: "b1", title: "Self repeat", gear: "HIGH", expected_files: ["chatx/tests/TestA.js"], prompt: "A" },
          { id: "B1B", title: "Batch 1B", gear: "MED", expected_files: ["chatx/lib/B.js", "chatx/tests/TestB.js"], prompt: "B" },
        ],
      };

      const mkNode = (tag) => ({
        tagName: tag.toUpperCase(),
        style: { cssText: "" },
        attrs: new Map(),
        children: [],
        parentNode: null,
        textContent: "",
        set innerHTML(v) {
          if (v === "") this.children = [];
        },
        setAttribute(k, v) {
          this.attrs.set(k, String(v));
        },
        getAttribute(k) {
          return this.attrs.has(k) ? this.attrs.get(k) : null;
        },
        appendChild(ch) {
          ch.parentNode = this;
          this.children.push(ch);
          return ch;
        },
        insertBefore(ch, ref) {
          ch.parentNode = this;
          const idx = ref ? this.children.indexOf(ref) : -1;
          if (idx >= 0) this.children.splice(idx, 0, ch);
          else this.children.push(ch);
          return ch;
        },
        querySelector(sel) {
          const m = sel.match(/^\[data-gemx-sprint-update="([^"]+)"\]$/);
          if (!m) return null;
          return this.children.find((c) => c.getAttribute?.("data-gemx-sprint-update") === m[1]) || null;
        },
      });

      const doc = { createElement: (t) => mkNode(t) };
      const renderer = new SprintHudRenderer({ doc, sprintController: ctrl });
      const scope = mkNode("div");
      const bottomBar = mkNode("div");
      scope.appendChild(bottomBar);

      const block = {
        blockId: "blk-upd-1",
        hasSprintUpdateBlock: true,
        sprintUpdatePayloads: [JSON.stringify(splitUpd)],
      };

      const bPending = renderer.renderSprintUpdateBadge(block, bottomBar, scope);
      assert.equal(bPending.getAttribute("data-sprint-update-state"), "pending");
      assert.match(bPending.children[0].textContent, /⏳ Pending/);

      assert.equal(SprintExecutionGatekeeper.syncPlanWithServerUpdates(ctrl, [splitUpd], null, "blk-upd-1"), true);
      assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1", "B1B"]);
      assert.ok(ctrl.state.appliedSprintUpdateBlockIds.includes("blk-upd-1"));

      assert.equal(
        SprintExecutionGatekeeper.syncPlanWithServerUpdates(
          ctrl,
          [{ op: "append", batches: [{ id: "B99", title: "Should skip", gear: "LOW", expected_files: ["chatx/lib/Z.js"], prompt: "Z" }] }],
          null,
          "blk-upd-1"
        ),
        false
      );
      assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1", "B1B"]);

      const bApplied = renderer.renderSprintUpdateBadge(block, bottomBar, scope);
      assert.equal(bApplied.getAttribute("data-sprint-update-state"), "applied");
      assert.match(bApplied.children[0].textContent, /✅ Applied/);

      const badBlock = {
        blockId: "blk-upd-bad",
        hasSprintUpdateBlock: true,
        sprintUpdatePayloads: [JSON.stringify({ op: "append", batches: [{ id: "B1", title: "Conflict", gear: "MED", expected_files: ["chatx/lib/Other.js"], prompt: "X" }] })],
      };
      SprintExecutionGatekeeper.syncPlanWithServerUpdates(ctrl, badBlock.sprintUpdatePayloads, null, "blk-upd-bad");
      const bRejected = renderer.renderSprintUpdateBadge(badBlock, bottomBar, scope);
      assert.equal(bRejected.getAttribute("data-sprint-update-state"), "rejected");
      assert.match(bRejected.children[0].textContent, /❌ Rejected/);

      SprintExecutionGatekeeper.syncPlanWithServerUpdates(ctrl, [], {
        current_batch_index: 0,
        batches: [
          { id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js", "chatx/tests/TestA.js"], run_tests: true, prompt: "A" },
          { id: "B1B", title: "Batch 1B", gear: "MED", expected_files: ["chatx/lib/B.js"], run_tests: true, prompt: "B" },
          { id: "b1b", title: "Dup B1B", gear: "MED", expected_files: ["chatx/tests/TestB.js"], run_tests: true, prompt: "B" },
        ],
      });
      assert.deepEqual(ctrl.state.plan.batches.map((b) => b.id), ["B1", "B1B"]);
    });
  }
}

class Sprint2cR5HudWiredControllerInlineLogSuite {
  static {
    test("Sprint 2C-R5 B4: real HUD-wired SprintController instance inlines <=15 KB failure logs with fileSpecs: [], attaches >15 KB logs, and keeps handleFailedTestGate <= 90 lines", async () => {
      const fsMod = await import("node:fs");
      const gkSrc = fsMod.default
        .readFileSync(
          new URL("../../../../lib/javascript/mxy/chatx/SprintExecutionGatekeeper.js", import.meta.url),
          "utf8"
        )
        .replace(/\r\n/g, "\n");
      const totalLines = gkSrc.endsWith("\n") ? gkSrc.split("\n").length - 1 : gkSrc.split("\n").length;
      assert.ok(totalLines <= 750, `SprintExecutionGatekeeper.js must stay <= 750 lines, saw ${totalLines}`);
      const fnBodyLines = String(SprintExecutionGatekeeper.handleFailedTestGate).split("\n").length;
      assert.ok(fnBodyLines <= 90, `handleFailedTestGate must stay <= 90 lines, saw ${fnBodyLines}`);

      const stagedCalls = [];
      const hudInjector = new PromptAttachmentInjector({
        sessionStore: null,
        getPathScope: () => "/app/chat-hud-live",
        runtimeMessenger: async (msg) => {
          stagedCalls.push(msg);
          return { ok: true };
        },
      });
      const liveCtrl = new SprintController({
        tabId: 901,
        pathScope: "/app/chat-hud-live",
        sessionStore: null,
        enableBackgroundHeartbeat: false,
        maxTestRepairAttempts: 1,
        injector: hudInjector,
        onOpenSprintDrawer: () => {},
        sleepFn: async () => {},
      });

      const smallStep = await SprintExecutionGatekeeper.handleFailedTestGate(liveCtrl, {
        gateKind: "batch",
        gateLabel: "Batch B4 (gemx)",
        batchId: "B4",
        testResult: { ran: true, ok: false, output: "FAIL: TestLive\nAssertionError: 1 !== 2\n", failed_projects: ["chatx"] },
      });
      assert.equal(smallStep.type, "SEND_OUTBOUND");
      assert.deepEqual(smallStep.fileSpecs, []);
      assert.match(smallStep.prompt, /INLINE FAILURE LOG OUTPUT/);

      const haltedSmall = await SprintExecutionGatekeeper.handleFailedTestGate(liveCtrl, {
        gateKind: "batch",
        gateLabel: "Batch B4 (gemx)",
        batchId: "B4",
        testResult: { ran: true, ok: false, output: "FAIL: TestLive\nAssertionError: 1 !== 2\n", failed_projects: ["chatx"] },
      });
      assert.equal(haltedSmall, null);
      assert.equal(liveCtrl.state.status, SprintController.STATUS.HALTED_MAX_DEBUG);
      assert.equal(stagedCalls.length, 1);
      assert.deepEqual(stagedCalls[0].fileSpecs, []);
      assert.match(stagedCalls[0].promptSnippet, /AssertionError: 1 !== 2/);
    });
  }
}

class Sprint2e1bDraftYoloChangedFilesAndCheckGemxSuite {
  static {
    test("test_executeStageAndSend_and_batchGate", async () => {
      const fsMod = await import("node:fs"), osMod = await import("node:os"), pathMod = await import("node:path");
      const { executeStageAndSendRequest } = await import("../../../../ext/background.js");
      const { checkAllJsSyntax } = await import("../../../../bin/check_chatx.js");
      assert.equal(SprintExecutionGatekeeper._pauseForProtectedUserDraft, undefined);
      const tmpDir = fsMod.default.mkdtempSync(pathMod.default.join(osMod.default.tmpdir(), "wmc-check-gemx-"));
      const libSub = pathMod.default.join(tmpDir, "lib"), createdTempFiles = [];
      try {
        fsMod.default.mkdirSync(libSub);
        for (let i = 0; i < 12; i++) {
          const modPath = pathMod.default.join(libSub, `Mod${i}.js`);
          fsMod.default.writeFileSync(modPath, `export const v${i} = ${i} + 1;\n`);
          createdTempFiles.push(modPath);
        }
        const t0 = Date.now();
        assert.equal(checkAllJsSyntax(tmpDir), 12);
        assert.ok(Date.now() - t0 < 1500, "Batched VM syntax check should complete rapidly");
        const brokenPath = pathMod.default.join(libSub, "Broken.js");
        fsMod.default.writeFileSync(brokenPath, "export function bad( {\n  return 1;\n}\n");
        createdTempFiles.push(brokenPath);
        assert.throws(() => checkAllJsSyntax(tmpDir), /Syntax error in lib\/Broken\.js[\s\S]*\^/);
      } finally {
        for (const fp of createdTempFiles) if (fsMod.default.existsSync(fp)) fsMod.default.unlinkSync(fp);
        if (fsMod.default.existsSync(libSub)) fsMod.default.rmdirSync(libSub);
        if (fsMod.default.existsSync(tmpDir)) fsMod.default.rmdirSync(tmpDir);
      }
      let mainWorldStageCalls = 0;
      const bgRes = await executeStageAndSendRequest(
        { type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear: "HIGH", prompt: "[HIGH]\nAuto nudge", fileSpecs: [{ name: "a.txt", content: "1" }], requireEmptyOrExpectedDraft: true, shouldSend: true },
        { tab: { id: 303 } },
        {
          runtime: { id: "gemx-test" },
          scripting: {
            async executeScript({ func, args }) {
              if (func.name === "waitForEditorReadyInMainWorld") return [{ result: { ok: true } }];
              if (func.name === "attachAndPopulateOrSendInMainWorld") { mainWorldStageCalls += 1; assert.equal(args[0].requireEmptyOrExpectedDraft, undefined); return [{ result: { ok: true, staged: true, stagedCount: 1, sent: false } }]; }
              if (func.name === "ensureThinkingInMainWorld") return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
              if (func.name === "triggerSendInMainWorld") return [{ result: { ok: true, sent: true } }];
              return [{ result: "1.5.0" }];
            },
          },
        },
        { tabKeepAwake: { isHeld: () => false, acquire: async () => {}, release: async () => {}, uploadFilesViaDebugger: async () => ({ ok: true }) } }
      );
      assert.equal(bgRes.ok, true); assert.equal(bgRes.staged, true); assert.equal(bgRes.sent, true); assert.equal(bgRes.userDraftProtected, undefined); assert.equal(mainWorldStageCalls, 1);
      const notices = [], stageZeroSends = [];
      const discCtrl = new SprintController({
        tabId: 405, pathScope: "/app/chat-disc-yolo", sessionStore: null, enableBackgroundHeartbeat: false,
        onOpenSprintDrawer: () => {}, onNotify: (msg, isErr) => notices.push({ msg, isErr }), sleepFn: async () => {},
        runtimeMessenger: async (msg) => {
          if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return { ok: true, baseline: { userCount: 1, modelCount: 1, lastTurnFp: { count: 1, tail: "" }, ts: 2000 } };
          if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) { stageZeroSends.push(msg); return { ok: true, staged: true, sent: Boolean(msg.shouldSend), statusCode: GemxConfig.PICKER_STATUS.VERIFIED }; }
          return { ok: true };
        },
      });
      await discCtrl.setYoloAutoStart(false);
      discCtrl.state.seedManifest = { sprint_id: "sp-disc", title: "Disc", target_projects: ["chatx"], gear: "HIGH", autonomy_mode: "yolo", max_discovery_turns: 1 };
      discCtrl.state.status = SprintController.STATUS.DISCOVERING;
      const zeroBlockStep = await discCtrl._evaluateDiscoveryTurn([], [{ turnNumber: 1 }], { turnNumber: 1 });
      assert.equal(zeroBlockStep.outboundKind, "discovery_converge");
      const unsentOut = await discCtrl._sendStageAndSubmit(zeroBlockStep);
      assert.equal(unsentOut.paused, true); assert.equal(unsentOut.stagedUnsent, true); assert.equal(stageZeroSends.length, 1); assert.equal(stageZeroSends[0].shouldSend, false); assert.equal(stageZeroSends[0].requireEmptyOrExpectedDraft, undefined); assert.equal(discCtrl.state.status, SprintController.STATUS.PAUSED); assert.ok(discCtrl.isStagedSprintPrompt(zeroBlockStep.prompt));
      await discCtrl.setYoloAutoStart(true); discCtrl.state.autonomyMode = "manual";
      const manualOut = await discCtrl._sendStageAndSubmit({ gear: "HIGH", prompt: "[HIGH]\nDiscovery round 1 results", fileSpecs: [], outboundKind: "discovery_followup" });
      assert.equal(manualOut.stagedUnsent, true); assert.equal(stageZeroSends[1].shouldSend, false);
      const headlessCtrl = new SprintController({ sessionStore: null, enableBackgroundHeartbeat: false, sleepFn: async () => {} });
      headlessCtrl.state.autonomyMode = "manual";
      assert.equal(SprintExecutionGatekeeper._shouldStageDiscoveryUnsent(headlessCtrl, "discovery_probe_bounce"), false);
      const bridgeRunCalls = [];
      const batchCtrl = new SprintController({
        tabId: 406, pathScope: "/app/chat-fast-tests", sessionStore: null, enableBackgroundHeartbeat: false, sleepFn: async () => {},
        bridge: {
          runTests: async (opts) => { bridgeRunCalls.push(opts); return { ok: true, data: { test_result: { ran: true, ok: true, project_results: { tasks: { ok: true }, chatx: { ok: true } } } } }; },
          sprintLedger: async () => ({ ok: true, data: {} }),
        },
      });
      batchCtrl.state.plan = {
        sprint_id: "sp-fast-2e1b", title: "Fast Tests", target_projects: ["tasks", "chatx"], currentBatchIndex: 0,
        batches: [{ id: "B2", title: "Batch 2", gear: "HIGH", expected_files: ["tasks/lib/python/mxy/tasks/ProjectTestShardRunner.py"], run_tests: true, prompt: "Upgrade runner" }],
      };
      batchCtrl.state.verifiedBatchFiles = ["tasks/lib/python/mxy/tasks/ProjectTestShardRunner.py", "tasks/tests/python/mxy/tasks/TestProjectTestShardRunner.py"];
      batchCtrl._advanceAfterBatchPassed = async () => ({ advanced: true });
      await batchCtrl._runCurrentBatchTestsStep();
      assert.equal(bridgeRunCalls.length, 1);
      assert.deepEqual(bridgeRunCalls[0].changedFiles, ["tasks/lib/python/mxy/tasks/ProjectTestShardRunner.py", "tasks/tests/python/mxy/tasks/TestProjectTestShardRunner.py"]);
      batchCtrl.state.plan.batches[0].status = "DONE";
      batchCtrl.completeManualActionsGate = async () => {};
      await SprintExecutionGatekeeper.runStage4FinalAllGate(batchCtrl);
      assert.equal(bridgeRunCalls.length, 2);
      assert.equal("changedFiles" in bridgeRunCalls[1], false);
    });
  }
}

test("test_handleFailedTestGate_staticMedGear", async () => {
  const injector = new PromptAttachmentInjector({
    sessionStore: null, getPathScope: () => "/app/chat-static-med",
    runtimeMessenger: async () => ({ ok: true }),
  });
  let spawned = 0;
  const ctrl = {
    constructor: SprintController, tabId: 91, sessionId: "gemx:91", maxTestRepairAttempts: 2,
    pathScopeGetter: () => "/app/chat-static-med",
    state: { ...SprintController.createDefaultState(), testRepairAttempts: 1, plan: { sprint_id: "sp-med", autonomy_mode: "yolo", batches: [{ id: "B4" }] } },
    injector, getTurns: () => [], onNotify: () => {}, _ensurePromptsLoaded: async () => {}, _persistState: () => {}, _now: () => 4000,
    hasPlan: () => true, getCurrentBatch: () => ctrl.state.plan.batches[0], getRemainingBatches: () => [{ id: "B4" }],
    getLedger: () => ({ turnCount: ctrl.state.turnWatermark || 2, effectiveContextTokens: 180000, compactedDetected: false }),
    spawnFreshChatAndContinue: async () => { spawned += 1; return { ok: true, sent: true, tabId: 612 }; },
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; },
  };
  const ooStep = await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch", gateLabel: "Batch B4 (todo)", batchId: "B4",
    testResult: {
      ran: true, ok: false, failed_projects: ["tasks"], static_checks: [{ id: "oo_granularity", ok: false }],
      meta: { summary: "FAIL: 0/1 (todo) [static failed: oo_granularity]" },
      output: "FAIL: InterfaceGeneratorWarmCache.satisfies_oo_granularity_bounds\n[FAIL] OoGranularityVerifier found 1 violation(s):\n- [FILE_LINE_CEILING_EXCEEDED] InterfaceGenerator.py:1\n",
    },
  });
  assert.equal(ooStep.type, "SEND_OUTBOUND");
  assert.equal(ooStep.gear, "MED");
  assert.equal(GemxConfig.parsePromptGearTag(ooStep.prompt), "MED");

  ctrl.state.testRepairAttempts = 1;
  const logicStep = await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch", gateLabel: "Batch B4 (todo)", batchId: "B4",
    testResult: { ran: true, ok: false, failed_projects: ["tasks"], static_checks: [{ id: "oo_granularity", ok: true }], output: "FAIL: TestWidget.test_compute\nAssertionError: 42 != 99\n" },
  });
  assert.equal(logicStep.gear, "HIGH");
  assert.equal(GemxConfig.parsePromptGearTag(logicStep.prompt), "HIGH");

  Object.assign(ctrl.state, { testRepairAttempts: 0, turnWatermark: 24 });
  const lease24 = await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch", gateLabel: "Batch B4 (todo)", batchId: "B4",
    testResult: { ran: true, ok: false, failed_projects: ["tasks"], output: "FAIL: TestWidget.test_compute\nAssertionError: 1 != 2\n" },
  });
  assert.equal(lease24?.type, "SEND_OUTBOUND");
  assert.equal(spawned, 0);
  assert.equal(ctrl.state.rotateAfterBatchPass, true);

  Object.assign(ctrl.state, { testRepairAttempts: 0, turnWatermark: 28 });
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch", gateLabel: "Batch B4 (todo)", batchId: "B4",
    testResult: { ran: true, ok: false, failed_projects: ["tasks"], output: "FAIL: TestWidget.test_compute\nAssertionError: 2 != 3\n" },
  }), null);
  assert.equal(spawned, 1);
});

test("test_syncPlanWithServerUpdates_dedupActions", () => {
  const batches = [{ id: "B1", title: "One", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" }];
  const ctrl = {
    constructor: SprintController,
    state: {
      ...SprintController.createDefaultState(), manualActions: ["Reload unpacked GemX extension", "Restart hodo-serve daemon"],
      plan: { sprint_id: "sp-dedup-act", title: "Dedup Actions", target_projects: ["chatx"], currentBatchIndex: 0, manual_actions: [{ title: "Reload unpacked GemX extension", command: "open -a 'Google Chrome' 'chrome://extensions'", note: "Upgrades seed title with command." }], batches },
    },
    hasPlan: () => true, _persistState: () => {}, _emitStateChange: () => {},
  };
  SprintExecutionGatekeeper.syncPlanWithServerUpdates(
    ctrl,
    [{ op: "append_manual_actions", append_manual_actions: [{ title: "Reload GemX in Chrome", command: "open -a  'Google Chrome'  'chrome://extensions'", note: "Duplicate command with extra spaces." }] }],
    { sprint_id: "sp-dedup-act", current_batch_index: 0, manual_actions: [{ title: "Restart hodo-serve daemon", command: "make hodo-serve", note: "Upgrades ledger command." }], batches }
  );
  assert.equal(ctrl.state.manualActions.length, 2);
  assert.deepEqual(ctrl.state.manualActions, ctrl.state.plan.manual_actions);
  assert.equal(ctrl.state.manualActions[0].command, "open -a 'Google Chrome' 'chrome://extensions'");
  assert.equal(ctrl.state.manualActions[1].command, "make hodo-serve");
  assert.equal(SprintExecutionGatekeeper._areAllPlanBatchesDone(ctrl), false);
  SprintExecutionGatekeeper._ensureUpdateBlockSets(ctrl).appliedSet.add("u-shim");
  SprintExecutionGatekeeper._persistUpdateBlockSets(ctrl);
  assert.deepEqual(ctrl.state.appliedSprintUpdateBlockIds, ["u-shim"]);
  assert.equal(SprintExecutionGatekeeper._applySingleUpdateIdempotent(ctrl.state.plan, { op: "replace_remaining", batches: [] }, ctrl.state).ok, true);
});

test("test_batchCallbackToken_dropsStale", async () => {
  const ctrl = {
    constructor: SprintController,
    state: {
      ...SprintController.createDefaultState(),
      plan: {
        sprint_id: "P2.5", title: "Token Guard", target_projects: ["chatx"], currentBatchIndex: 1,
        batches: [
          { id: "B1", title: "One", gear: "MED", status: "DONE", expected_files: ["chatx/lib/A.js"], prompt: "A" },
          { id: "B2", title: "Two", gear: "HIGH", status: "DONE", expected_files: ["chatx/lib/B.js"], prompt: "B" },
        ],
      },
    },
    hasPlan: () => true, getCurrentBatch: () => ctrl.state.plan.batches[ctrl.state.plan.currentBatchIndex],
    onNotify: () => {}, _ensurePromptsLoaded: async () => {}, _persistState: () => {}, _now: () => 1000,
    _setStatus(st, d) { this.state.status = st; this.state.statusDetail = d; },
  };
  const activeTok = SprintExecutionGatekeeper._captureBatchCallbackToken(ctrl);
  assert.deepEqual(activeTok, { sprintId: "P2.5", batchId: "B2" });
  assert.equal(SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, { sprintId: "P2.5", batchId: "B1" }), false);
  assert.equal(SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, activeTok, { data: { batch_id: "B1" } }), false);
  assert.equal(SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, activeTok, { data: { sprint_id: "P2.4" } }), false);
  assert.equal(SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, activeTok, { data: { sprint_id: "P2.5", batch_id: "B2" } }), true);
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch", gateLabel: "Batch B1 (gemx)", batchId: "B1",
    testResult: { ran: true, ok: false, failed_projects: ["chatx"], output: "FAIL: stale B1" },
  }), null);
  assert.equal(ctrl.state.inTestRepair, false);
  assert.equal(ctrl.state.testRepairAttempts, 0);
  let finalRunCalls = 0;
  ctrl.bridge = {
    runTests: async (payload) => {
      finalRunCalls += 1;
      assert.equal(payload.batchId, "final_all");
      ctrl.state.inFinalAllGate = false;
      ctrl.state.plan.currentBatchIndex = 1;
      return { ok: true, data: { test_result: { ran: true, ok: false, failed_projects: ["chatx"], output: "FAIL: stale final_all" } } };
    },
  };
  assert.equal(await SprintExecutionGatekeeper.runStage4FinalAllGate(ctrl), null);
  assert.equal(finalRunCalls, 1);
  assert.equal(ctrl.state.testRepairAttempts, 0);
});

test("test_handleFailedTestGate_staleAndToast", async () => {
  let toastVisible = true;
  const acked = [];
  const hud = {
    pendingFailedTestMeta: { mtime: 88.2, test_run_id: 10 },
    bridge: { ackTestRun: async (p) => (acked.push(p), { ok: true }) },
    els: { testToast: { classList: { contains: (c) => c === "visible" && toastVisible, remove: (c) => { if (c === "visible") toastVisible = false; } } } },
  };
  const lazyTestOut = { output: "FAIL: stale lazy output\n", test_run_id: 9, ingest_seq: 4 };
  const ctrl = {
    constructor: SprintController, hud, maxTestRepairAttempts: 1,
    state: {
      ...SprintController.createDefaultState(), lastIngestSeq: 5, lastTestRunId: 10,
      plan: { sprint_id: "SP-SEQ", title: "Seq", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B7", title: "Gate", gear: "HIGH", expected_files: ["chatx/lib/A.js"], prompt: "A" }] },
    },
    hasPlan: () => true, getCurrentBatch: () => ctrl.state.plan.batches[0],
    bridge: { getLastTestOutput: async () => ({ ok: true, data: lazyTestOut }), runTests: async () => ({ ok: true, data: { test_result: { ran: true, ok: true, test_run_id: 16, ingest_seq: 6, project_results: { chatx: { ok: true } } } } }) },
    injector: { promptTemplates: null, stageSpecsInComposer: async () => {}, stageRetryPromptInComposer: async () => {} },
    getManualActions: () => [], completeManualActionsGate: async () => {},
    onNotify: () => {}, _ensurePromptsLoaded: async () => {}, _persistState: () => {}, _now: () => 5000,
    _setStatus(st, d) { this.state.status = st; this.state.statusDetail = d; },
  };
  const tok = SprintExecutionGatekeeper._captureBatchCallbackToken(ctrl);
  assert.equal(SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, tok, { data: { ingest_seq: 6, written_files: ["chatx/lib/A.js"] } }), true);
  assert.equal(ctrl.state.lastIngestSeq, 6);
  assert.equal(SprintExecutionGatekeeper._isBatchCallbackTokenValid(ctrl, tok, { data: { test_result: { ran: true, ok: false, test_run_id: 11, ingest_seq: 5 } } }), false);
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false, output: "FAIL", test_run_id: 9, ingest_seq: 6 } }), null);
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false } }), null);
  assert.equal(ctrl.state.testRepairAttempts, 0);
  assert.equal(toastVisible, true);
  const freshRepair = await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false, output: "FAIL: TestA\n", test_run_id: 11, ingest_seq: 6 } });
  assert.equal(freshRepair?.type, "SEND_OUTBOUND");
  assert.equal(toastVisible, false);
  assert.equal(hud.pendingFailedTestMeta, null);
  assert.equal(acked.length, 1);
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false, output: "FAIL: TestA\n", test_run_id: 11, ingest_seq: 6 } }), null);
  toastVisible = true; hud.pendingFailedTestMeta = { mtime: 90.0, test_run_id: 13 };
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false, output: "FAIL: TestA\n", test_run_id: 13, ingest_seq: 6 } }), null);
  assert.equal(toastVisible, true);
  SprintExecutionGatekeeper.updateBatchTestBlockBadges(ctrl, "pass", ["chatx"]);
  assert.equal(toastVisible, false);
  toastVisible = true; hud.pendingFailedTestMeta = { mtime: 92.0, test_run_id: 14 }; ctrl.state.inFinalAllGate = true;
  await SprintExecutionGatekeeper._hydrateOutboundStepIfNeeded(ctrl, { outboundKind: "repair_tests", prompt: "fix" });
  assert.equal(toastVisible, false);
  toastVisible = true; hud.pendingFailedTestMeta = { mtime: 94.0, test_run_id: 15 };
  await SprintExecutionGatekeeper.handleResumeSyncHalt(ctrl, { halted: true, haltKind: "quarantine", failedTurnNumber: 4, failedBlock: { blockId: "q4", filePaths: ["chatx/lib/A.js"] }, failedResponse: { data: { error: "SyntaxError" } } }, [{ turnNumber: 4, isStreaming: false }]);
  assert.equal(toastVisible, false);
  toastVisible = true; hud.pendingFailedTestMeta = { mtime: 96.0, test_run_id: 15 }; ctrl.state.plan.batches[0].status = "DONE";
  await SprintExecutionGatekeeper.runStage4FinalAllGate(ctrl);
  assert.equal(toastVisible, false);
});

test("test_handleFailedTestGate_crossTurnRace", async () => {
  const staged = [];
  let lazyHook = async () => ({ ok: true, data: { output: "FAIL: foreign\n", batch_id: "B6", test_run_id: 21, ingest_seq: 8 } });
  const ctrl = {
    constructor: SprintController, maxTestRepairAttempts: 0,
    state: {
      ...SprintController.createDefaultState(), lastIngestSeq: 8, lastTestRunId: 20, lastProcessedTurnNumber: 5,
      plan: { sprint_id: "SP-RACE", title: "Race", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B7", title: "Gate", gear: "HIGH", expected_files: ["chatx/lib/A.js"], prompt: "A" }] },
    },
    hasPlan: () => true, getCurrentBatch: () => ctrl.state.plan.batches[0],
    bridge: { getLastTestOutput: async () => await lazyHook() },
    injector: { promptTemplates: null, stageSpecsInComposer: async (specs, prompt) => staged.push({ specs, prompt }) },
    onNotify: () => {}, _ensurePromptsLoaded: async () => {}, _persistState: () => {}, _now: () => 5000,
    _setStatus(st, d) { this.state.status = st; this.state.statusDetail = d; },
  };
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false, output: "FAIL\n", test_run_id: 21, ingest_seq: 8, turn_number: 4 } }), null);
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false } }), null);
  assert.equal(staged.length, 0);
  assert.equal(ctrl.state.testRepairAttempts, 0);

  lazyHook = async () => {
    ctrl.state.lastIngestSeq = 9;
    ctrl.state.lastProcessedTurnNumber = 6;
    return { ok: true, data: { output: "FAIL: mid-flight superseded\n", test_run_id: 22, ingest_seq: 8 } };
  };
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false, test_run_id: 22, ingest_seq: 8 } }), null);
  assert.equal(staged.length, 0);
  assert.equal(ctrl.state.testRepairAttempts, 0);

  SprintExecutionGatekeeper._verifyRepairPromotionOrPause(ctrl, { ingest_seq: 11, counts: { PATCH: 1 }, written_files: ["chatx/lib/A.js"] }, [{ blockId: "p1", patchPaths: ["chatx/lib/A.js"] }]);
  assert.equal(ctrl.state.lastIngestSeq, 11);
  ctrl.state.lastTestRunId = 25;
  ctrl.state.lastFailedTestRunId = 25;
  SprintExecutionGatekeeper.resetBatchGateProgress(ctrl.state, "B8");
  assert.equal(ctrl.state.lastIngestSeq, 11);
  assert.equal(ctrl.state.lastTestRunId, 25);
  assert.equal(await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, { gateKind: "batch", gateLabel: "Batch B7", batchId: "B7", testResult: { ran: true, ok: false, output: "FAIL\n", test_run_id: 25, ingest_seq: 11 } }), null);
});

test("test_effortHardStop_autoRetriesOnce", async () => {
  const sleeps = [], pillChecks = [], stagedUnsent = [], packCalls = [];
  const ctrl = {
    constructor: SprintController,
    state: {
      ...SprintController.createDefaultState(),
      plan: { sprint_id: "P2.5", title: "Effort Retry", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B4", title: "Gate", gear: "HIGH", expected_files: ["chatx/lib/BigTarget.js"], prompt: "Patch BigTarget" }] },
      lastOutbound: { gear: "HIGH", prompt: "[HIGH]\nExact Batch B4 Prompt", fileSpecs: [] },
    },
    hasPlan: () => true, getCurrentBatch: () => ctrl.state.plan.batches[0],
    getWorkspaceFiles: () => [{ rel_path: "chatx/lib/BigTarget.js", bytes: 24 * 1024, sha256_12: "abcdef123456" }],
    getLedger: () => ({ activeBaseHashes: { "chatx/lib/BigTarget.js": "abcdef123456" }, kvFiles: [] }),
    getTurns: () => [], _resolveUncommittedRetrySpecs: () => [], _sleep: async (ms) => sleeps.push(ms),
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) pillChecks.push(msg.targetLevel);
      return { ok: true, verified: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
    },
    injector: { recordUploadedFile() {}, recordAppliedHashes() {}, stageSpecsInComposer: async (specs, prompt) => stagedUnsent.push({ specs, prompt }) },
    bridge: { packFiles: async (opts) => (packCalls.push(opts), { ok: true, data: { packed: true, file_specs: [{ name: opts.packName, content: "# PACK\n", bytes: 24576, packed: true, sha256_12: "112233445566" }] } }) },
    onVerifiedEffort: () => {}, onNotify: () => {}, _persistState: () => {},
  };
  const nonEffort = await SprintExecutionGatekeeper._maybeAutoRetryEffortHardStop(ctrl, { hardStopDetected: true }, { turnNumber: 3, rawVisibleText: "HARD STOP: Context token ceiling exceeded." });
  assert.equal(nonEffort.isEffortHardStop, false);

  const errTxt = "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)";
  const firstTry = await SprintExecutionGatekeeper._maybeAutoRetryEffortHardStop(ctrl, { hardStopDetected: true }, { turnNumber: 4, rawVisibleText: errTxt }, ctrl.state.lastOutbound);
  assert.equal(firstTry.isEffortHardStop, true);
  assert.equal(firstTry.exhausted, false);
  assert.equal(sleeps.length, 1);
  assert.ok(sleeps[0] >= 2700 && sleeps[0] <= 3300, `Expected ~3s jittered sleep, got ${sleeps[0]}ms`);
  assert.deepEqual(pillChecks, ["HIGH"]);
  assert.equal(packCalls.length, 1);
  assert.equal(firstTry.nextStep?.type, "SEND_OUTBOUND");
  assert.equal(firstTry.nextStep?.prompt, "[HIGH]\nExact Batch B4 Prompt");
  assert.equal(firstTry.nextStep?.fileSpecs.length, 1);

  const secondTry = await SprintExecutionGatekeeper._maybeAutoRetryEffortHardStop(ctrl, { hardStopDetected: true }, { turnNumber: 5, rawVisibleText: errTxt }, ctrl.state.lastOutbound);
  assert.equal(secondTry.isEffortHardStop, true);
  assert.equal(secondTry.exhausted, true);
  assert.equal(secondTry.nextStep, null);
  assert.equal(stagedUnsent.length, 1);
  assert.equal(stagedUnsent[0].prompt, "[HIGH]\nExact Batch B4 Prompt");
});

test("test_evaluateBatchFiles_multipartCredit", () => {
  const expected = ["tasks/lib/PartFile.py", "tasks/tests/TestPartFile.py"];
  const ctrl = {
    constructor: SprintController,
    injector: { appliedShaByRel: new Map([["tasks/lib/partfile.py", "111111111111"], ["tasks/tests/testpartfile.py", "222222222222"]]) },
    state: {
      ...SprintController.createDefaultState(), verifiedBatchFiles: [], lastIngestSeq: 4,
      plan: { sprint_id: "P2.6", title: "Multipart Gate Credit", target_projects: ["tasks"], currentBatchIndex: 0, batches: [{ id: "B2", title: "Multipart Batch", gear: "MED", expected_files: expected, prompt: "Build PartFile" }] },
    },
    hasPlan: () => true, getCurrentBatch: () => ctrl.state.plan.batches[0],
    _persistState() {}, _emitStateChange() {}, _renderTemplate: (_k, vars) => `Missing: ${vars.MISSING_FILES_BULLETS}`,
    _setStatus(st, d) { this.state.status = st; this.state.statusDetail = d; },
  };
  const synced = SprintExecutionGatekeeper.syncPlanWithServerUpdates(ctrl, [], {
    sprint_id: "P2.6", current_batch_index: 0,
    assembled_part_receipts: [
      { rel_path: "tasks/tests/TestPartFile.py", total_parts: 2, sha256_12: "abcdef123456", sprint_id: "P2.6", batch_id: "B2" },
      { rel_path: "tasks/lib/StaleFromB1.py", total_parts: 2, sha256_12: "999999999999", sprint_id: "P2.6", batch_id: "B1" },
    ],
    batches: [{ id: "B2", title: "Multipart Batch", gear: "MED", expected_files: expected, prompt: "Build PartFile", external_writes: [{ rel_path: "tasks/lib/PartFile.py", sha256: "abc123", source: "chatx-bridge" }] }],
  });
  assert.equal(synced, true);
  assert.deepEqual(SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(ctrl), { type: "RUN_BATCH_TESTS" });
  assert.deepEqual(ctrl.state.verifiedBatchFiles, expected);
  assert.equal(ctrl.state.verifiedBatchFiles.includes("tasks/lib/StaleFromB1.py"), false);

  SprintExecutionGatekeeper._snapshotPreTestDiskState(ctrl);
  assert.equal(ctrl.state.lastTestedIngestSeq, 4);
  ctrl.state.inTestRepair = true;
  assert.equal(SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(ctrl), null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);

  ctrl.state.inTestRepair = false;
  ctrl.state.inQuarantineRepair = true;
  assert.equal(SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(ctrl), null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUARANTINE);

  ctrl.injector.appliedShaByRel.set("tasks/lib/partfile.py", "333333333333");
  assert.deepEqual(SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(ctrl), { type: "RUN_BATCH_TESTS" });
});

test("test_prePauseAutoIngest_rescuesStallAndDebug", async () => {
  const batchSpec = {
    id: "B-late", title: "Late hidden-tab block rescue", gear: "MED",
    expected_files: ["chatx/lib/LateMod.js"], prompt: "Create LateMod.js",
  };
  const applied = new Set(), ingests = [];
  let waited = 0;
  let turns = [{
    turnNumber: 4, isStreaming: false,
    rawVisibleText: "`````text\n[FILE:chatx/lib/LateMod.js]\nexport const L = 1;\n[/FILE:chatx/lib/LateMod.js]\n`````",
    captureBlocks: [],
  }];
  const ctrl = {
    constructor: SprintController, doc: { hidden: true }, maxMissingFilePrompts: 1, maxTestRepairAttempts: 1,
    appliedBlockIds: applied,
    state: {
      ...SprintController.createDefaultState(), status: SprintController.STATUS.RUNNING,
      batchStartTurnNumber: 3, manifestTurnNumber: 1, lastProcessedTurnNumber: 3, lastProgressBatchId: "B-late",
      lastVerifiedBatchFileCount: 0, missingFilesPromptCount: 1, verifiedBatchFiles: [],
      plan: { sprint_id: "CORPUS-BRIDGE", title: "Late Rescue", target_projects: ["chatx"], currentBatchIndex: 0, batches: [batchSpec] },
    },
    hasPlan: () => true, getCurrentBatch: () => batchSpec, _hasBlockApplied: (bid) => applied.has(bid),
    onRefreshDom() {
      if (waited >= 675 && turns[0]?.turnNumber === 4 && turns[0].captureBlocks.length === 0) {
        turns = [{
          turnNumber: 4, isStreaming: false, rawVisibleText: turns[0].rawVisibleText,
          captureBlocks: [{ blockId: "late-blk-t4", isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"], filePaths: ["chatx/lib/LateMod.js"], rawText: "[FILE:chatx/lib/LateMod.js]\nexport const L = 1;\n[/FILE:chatx/lib/LateMod.js]" }],
        }];
      }
    },
    getTurns: () => turns, _sleep: async (ms) => { waited += ms; }, _persistState() {},
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; }, onNotify() {},
    bridge: {
      async ingestCapture(rawText, opts) {
        ingests.push({ rawText, opts });
        return { ok: true, status: 200, data: { written_files: ["chatx/lib/LateMod.js"], counts: { FILE: 1 }, updated_sha12: { "chatx/lib/LateMod.js": "abcdef123456" } } };
      },
    },
  };
  const stallRescueStep = await SprintExecutionGatekeeper.evaluateIncompleteBatchFiles(ctrl);
  assert.deepEqual(stallRescueStep, { type: "RUN_BATCH_TESTS" });
  assert.deepEqual(ctrl.state.verifiedBatchFiles, ["chatx/lib/LateMod.js"]);
  assert.equal(ingests.length, 1);

  turns = [{
    turnNumber: 5, isStreaming: false,
    captureBlocks: [{ blockId: "late-repair-t5", isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"], patchPaths: ["chatx/lib/LateMod.js"], rawText: "[PATCH:chatx/lib/LateMod.js]\n@@ replace L\nexport const L = 2;\n[/PATCH:chatx/lib/LateMod.js]" }],
  }];
  ctrl.state.testRepairAttempts = 1;
  ctrl._reconcileCurrentBatchWithDisk = async () => ({ allBatchesComplete: false, allVerified: true });
  const debugRescueStep = await SprintExecutionGatekeeper.handleFailedTestGate(ctrl, {
    gateKind: "batch", gateLabel: "Batch B-late (gemx)", batchId: "B-late",
    testResult: { ran: true, ok: false, failed_projects: ["chatx"], output: "FAIL: chatx/tests/javascript/mxy/chatx/TestCallerGate.js" },
  });
  assert.deepEqual(debugRescueStep, { type: "RUN_BATCH_TESTS" });
  assert.equal(ingests.length, 2);

  ctrl.state.inTestRepair = true;
  SprintExecutionGatekeeper._authorizeRepairWriteTargets(ctrl, [{ patchPaths: ["chatx/tests/javascript/mxy/chatx/TestCallerGate.js"] }]);
  assert.equal(SprintExecutionGatekeeper.collectBatchChangedFiles(ctrl).includes("chatx/tests/javascript/mxy/chatx/TestCallerGate.js"), true);
  const zeroCheck = SprintExecutionGatekeeper._verifyRepairPromotionOrPause(ctrl, { counts: {}, written_files: [] }, [{ blockId: "z1", patchPaths: ["chatx/lib/LateMod.js"] }]);
  assert.equal(zeroCheck.ok, false);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
});

test("test_runStage4FinalAllGate_vcs", async () => {
  const ctrl = {
    state: {
      status: "RUNNING",
      completedBatchIds: ["B1"],
      plan: {
        sprint_id: "SP-VCS-4",
        title: "VCS Stage-4",
        target_projects: ["tasks"],
        batches: [{ id: "B1", status: "DONE", expected_files: ["tasks/lib/A.py"] }],
      },
    },
    getManualActions: () => [],
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; },
    async completeManualActionsGate() { this.state.status = "COMPLETED"; },
    bridge: {
      async runTests() {
        return { ok: true, data: { test_result: { ran: true, ok: true, project_results: { tasks: { ok: true } } } } };
      },
      async completeSprint() {
        return {
          ok: true,
          data: {
            rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md",
            vcs_seal: { ok: true, branch: "sprint/SP-VCS-4", commit_sha12: "abc123def456", provider: "github", remote: "origin" },
          },
        };
      },
    },
  };
  await SprintExecutionGatekeeper.runStage4FinalAllGate(ctrl);
  assert.equal(ctrl.state.vcsSeal?.commit_sha12, "abc123def456");
  assert.equal(ctrl.state.vcsSeal?.branch, "sprint/SP-VCS-4");
  assert.equal(ctrl.state.status, "COMPLETED");
});

test("test_resolveNullBatchFallback_discovery", async () => {
  const idleCtrl = { constructor: SprintController, state: SprintController.createDefaultState(), hasPlan: () => false, hasSeed: () => false, getCurrentBatch: () => null };
  assert.throws(() => SprintExecutionGatekeeper.resolveNullBatchFallback(idleCtrl, { mode: "spec" }), /No active sprint batch available/);
  await assert.rejects(() => SprintExecutionGatekeeper.resolveNullBatchFallback(idleCtrl), /No active sprint batch available/);

  const emptyUpdCtrl = {
    constructor: SprintController,
    state: { ...SprintController.createDefaultState(), plan: { sprint_id: "SP-NULL-DISC", title: "Empty SPRINT_UPDATE Queue", target_projects: ["chatx"], gear: "HIGH", batches: [] } },
    hasPlan: () => Boolean(emptyUpdCtrl.state.plan?.batches?.length > 0),
    hasSeed: () => Boolean(emptyUpdCtrl.state.seedManifest?.sprint_id),
    getCurrentBatch: () => null, getManualActions: () => [],
    _buildSeedPlannerOutboundSpec: () => ({ gear: "HIGH", prompt: "[HIGH]\nDiscover SP-NULL-DISC", fileSpecs: [], outboundKind: "seed_turn0" }),
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; },
    _persistState() {},
  };
  const routed = await SprintExecutionGatekeeper.resolveNullBatchFallback(emptyUpdCtrl);
  assert.equal(routed.action, "discovery");
  assert.deepEqual(routed.step, { type: "SEND_SEED_PLAN" });
  assert.equal(emptyUpdCtrl.state.plan, null);
  assert.equal(emptyUpdCtrl.state.seedManifest?.sprint_id, "SP-NULL-DISC");
  assert.equal(emptyUpdCtrl.state.status, SprintController.STATUS.DISCOVERING);
  assert.equal(SprintExecutionGatekeeper.resolveNullBatchFallback(emptyUpdCtrl, { mode: "spec" }).outboundKind, "seed_turn0");
});

test("test_resolveNullBatchFallback_allDoneStage4", async () => {
  const applied = new Set(), ingests = [], testRuns = [], stagedPrompts = [];
  let completedReason = "", manualList = [];
  const turns = [{
    turnNumber: 4, isStreaming: false,
    captureBlocks: [{ blockId: "done-blk-t4", isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"], filePaths: ["chatx/lib/DoneTail.js"], rawText: "[FILE:chatx/lib/DoneTail.js]\nexport const D = 1;\n[/FILE:chatx/lib/DoneTail.js]" }],
  }];
  const ctrl = {
    constructor: SprintController, postSettleRecheckMs: 0, appliedBlockIds: applied, enableStage4ManualGate: true,
    injector: { async stageRetryPromptInComposer(p) { stagedPrompts.push(p); return { ok: true }; } },
    state: {
      ...SprintController.createDefaultState(), status: SprintController.STATUS.RUNNING, manifestTurnNumber: 1, batchStartTurnNumber: 3, lastProcessedTurnNumber: 3, completedBatchIds: ["B1"],
      plan: { sprint_id: "SP-ALL-DONE", title: "All Batches Done", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B1", title: "Done Batch", gear: "MED", status: "DONE", expected_files: ["chatx/lib/DoneTail.js"], prompt: "Done" }, { id: "B2", title: "Pending Tail", gear: "MED", status: "PENDING", expected_files: ["chatx/lib/Tail.js"], prompt: "Tail" }] },
    },
    hasPlan: () => true, hasSeed: () => false, getCurrentBatch: () => null, getManualActions: () => manualList, getTurns: () => turns,
    _hasBlockApplied: (bid) => applied.has(bid), onRefreshDom() {}, _persistState() {}, onNotify() {},
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; },
    async completeManualActionsGate(msg) { completedReason = msg; this.state.status = SprintController.STATUS.COMPLETED; },
    bridge: {
      async ingestCapture(rawText) { ingests.push(rawText); return { ok: true, status: 200, data: { written_files: ["chatx/lib/DoneTail.js"], counts: { FILE: 1 } } }; },
      async runTests(payload) { testRuns.push(payload); return { ok: true, data: { test_result: { ran: true, ok: true, failed_projects: [], project_results: { chatx: { ok: true } } } } }; },
      async completeSprint() { return { ok: true, data: {} }; },
    },
  };
  assert.deepEqual(await SprintExecutionGatekeeper.runStage4FinalAllGate(ctrl), { type: "SEND_BATCH_STEP" });
  assert.equal(ctrl.state.plan.currentBatchIndex, 1); assert.equal(testRuns.length, 0);
  ctrl.state.plan.batches[1].status = "DONE";
  manualList = [{ title: "Reload GemX", command: "chrome://extensions", note: "Reload." }];
  await SprintExecutionGatekeeper.runStage4FinalAllGate(ctrl);
  assert.equal(ctrl.state.status, SprintController.STATUS.AWAITING_MANUAL_ACTIONS);
  assert.equal(stagedPrompts.length, 0, "Composer must remain clean by default on AWAITING_MANUAL_ACTIONS");
  ctrl.stageVerificationDraft = true;
  await SprintExecutionGatekeeper.runStage4FinalAllGate(ctrl);
  assert.equal(stagedPrompts.length, 1);
  manualList = []; ctrl.stageVerificationDraft = false;
  const out = await SprintExecutionGatekeeper.resolveNullBatchFallback(ctrl);
  assert.equal(out.action, "stage4"); assert.equal(out.ingested, true); assert.equal(ingests.length, 1);
  assert.deepEqual(ctrl.state.verifiedBatchFiles, ["chatx/lib/DoneTail.js"]); assert.equal(testRuns.at(-1).batchId, "final_all");
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED); assert.match(completedReason, /Sprint completed/);
});

test("test_resetBatchGateProgress_purgesAndCommits", async () => {
  const { ReadCardController } = await import("../../../../lib/javascript/mxy/chatx/ReadCardController.js");
  let liveTurns = [{ turnNumber: 2, isStreaming: false, attachedChips: ["sp_flow_b1.txt"] }];
  const injector = new PromptAttachmentInjector({ sessionStore: null, getPathScope: () => "/app/chat_b4" });
  const readCtrl = new ReadCardController({ sessionStore: null, pathScope: "/app/chat_b4", injector, sprintId: "SP-B4", batchId: "B1" });
  const probeCtrl = { cardStates: new Map([["p-1", { turnNumber: 2, lastFileSpecs: [{ name: "probe_t2.txt" }] }]]) };
  const ctrl = new SprintController({
    sessionStore: null, enableBackgroundHeartbeat: false, injector,
    readController: readCtrl, probeController: probeCtrl, getTurns: () => liveTurns, sleepFn: async () => {},
  });
  ctrl.state.plan = {
    sprint_id: "SP-B4", title: "Purge & Commit", target_projects: ["chatx"], currentBatchIndex: 0,
    batches: [
      { id: "B1", title: "B1", gear: "HIGH", expected_files: ["gemx/a.js"], prompt: "A" },
      { id: "B2", title: "B2", gear: "MED", expected_files: ["gemx/b.js"], prompt: "B" },
    ],
  };
  ctrl.state.seedFileSpecs = [{ name: "seed_flow.txt", safeName: "seed_flow.txt" }];
  ctrl.state.stagedTurnFileSpecs = { "2": [{ name: "read_t2.txt" }], "3": [{ name: "stale_b1_read.txt" }] };
  ctrl.state.lastOutbound = { gear: "HIGH", prompt: "[HIGH]\nB1", fileSpecs: [{ name: "read_t2.txt" }], outboundKind: "batch_read_reply" };
  readCtrl._recordStagedTurnSpecs({ blockId: "r-2", turnNumber: 2 }, [{ name: "stale_b1_read.txt" }], "### [READ]", false, { sprintId: "SP-B4", batchId: "B1", targetTurnNumber: 3 });
  readCtrl.cardStates.set("r-2", { blockId: "r-2", lastFileSpecs: [{ name: "stale_b1_read.txt" }] });

  SprintExecutionGatekeeper._bindReadControllerScope(ctrl);
  ctrl._markSettledTurnSpecsCommitted(2);
  assert.ok(ctrl.state.committedUploadNames.includes("sp_flow_b1.txt"));
  assert.ok(ctrl.state.committedUploadNames.includes("read_t2.txt"));
  assert.ok(injector.committedUploadNames.has("sp_flow_b1.txt"));

  // Virtual scroll unmounts Turn 2; committed files + post-plan seed specs stay excluded on Batch B2 retry
  liveTurns = [{ turnNumber: 9, isStreaming: false, explicitErrorText: "An error occurred" }];
  SprintExecutionGatekeeper.resetBatchGateProgress(ctrl.state, "B2");
  SprintExecutionGatekeeper._syncReadScope(ctrl, "B2");
  assert.deepEqual(ctrl.state.stagedTurnFileSpecs, {});
  assert.equal(readCtrl.stagedTurnSpecs.size, 0);
  assert.deepEqual(readCtrl.cardStates.get("r-2").lastFileSpecs, []);
  assert.deepEqual(probeCtrl.cardStates.get("p-1").lastFileSpecs, []);
  assert.ok(ctrl.state.committedUploadNames.includes("sp_flow_b1.txt"));

  const retrySpecs = ctrl._resolveUncommittedRetrySpecs(
    { fileSpecs: [{ name: "seed_flow.txt" }, { name: "sp_flow_b1.txt" }, { name: "read_t2.txt" }, { name: "sp_flow_b2.txt" }] },
    liveTurns[0]
  );
  assert.deepEqual(retrySpecs.map((s) => s.name), ["sp_flow_b2.txt"]);
});
