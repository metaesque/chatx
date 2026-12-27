import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintContextGate } from "../../../../lib/javascript/mxy/chatx/SprintContextGate.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";

test("test_isOverContextGate_tokensAndTurn24", async () => {
  let ledger = { turnCount: 10, effectiveContextTokens: 400000, compactedDetected: false };
  const ctrlStub = { contextGateTokens: 750000, state: {}, getRemainingBatches: () => [{ id: "B2" }], getLedger: () => ledger };
  assert.equal(SprintContextGate.isOverContextGate(ctrlStub), false);
  ledger = { turnCount: 24, effectiveContextTokens: 420000, compactedDetected: false };
  assert.equal(SprintContextGate.isOverContextGate(ctrlStub, { outboundKind: "batch_step" }), true);

  // Active repair/discovery under <650k GREEN KV-intact leases automatically through Turn 27, rotating at Turn 28 or >=650k
  ctrlStub.state.inTestRepair = true;
  assert.equal(SprintContextGate.isOverContextGate(ctrlStub), false);
  assert.equal(ctrlStub.state.rotateAfterBatchPass, true);
  ledger = { turnCount: 25, effectiveContextTokens: 655000, compactedDetected: false };
  assert.equal(SprintContextGate.isOverContextGate(ctrlStub), true);
  ledger = { turnCount: 28, effectiveContextTokens: 310000, compactedDetected: false };
  assert.equal(SprintContextGate.isOverContextGate(ctrlStub), true);
  ctrlStub.state = {};
  ledger = { turnCount: 8, effectiveContextTokens: 755000, compactedDetected: false };
  assert.equal(SprintContextGate.isOverContextGate(ctrlStub), true);
  ctrlStub.getRemainingBatches = () => [];
  assert.equal(SprintContextGate.isOverContextGate(ctrlStub), false);

  let domTurns = Array.from({ length: 24 }, (_, i) => ({ turnNumber: i + 1 }));
  const vCtrl = {
    state: { plan: { sprint_id: "SP-VS", autonomy_mode: "yolo", batches: [{ id: "B1" }] }, lastProcessedTurnNumber: 6 },
    kvPossessionLedger: { maxKnownTurn: 0 }, hasPlan: () => true, getRemainingBatches: () => [{ id: "B1" }],
    getTurns: () => domTurns, getLedger: () => ({ turnCount: domTurns.length, effectiveContextTokens: 210000, compactedDetected: false }),
    spawnFreshChatAndContinue: async () => ({ ok: true, sent: true, tabId: 901 }),
  };
  assert.equal(SprintContextGate.isOverContextGate(vCtrl), true);
  assert.equal(vCtrl.state.turnWatermark, 24);
  domTurns = [{ turnNumber: 1 }, { turnNumber: 2 }];
  assert.equal(SprintContextGate.isOverContextGate(vCtrl), true, "turnWatermark survives virtual-scroll unmount");

  // Pre-gate drain applies unapplied settled Mode B blocks before evaluating Turn-28 handoff
  const drained = [], appliedSet = new Set();
  const kvOnly = {
      appliedBlockIds: appliedSet, state: {
      plan: { sprint_id: "SP-KV", autonomy_mode: "yolo", batches: [{ id: "B1", expected_files: ["chatx/lib/PreDrain.js"] }] },
      manifestTurnNumber: 1, batchStartTurnNumber: 20, lastProcessedTurnNumber: 27, verifiedBatchFiles: [], inTestRepair: true,
      }, compactionGuard: { getActiveLedger: () => ({ maxKnownTurn: 28 }) },
      hasPlan: () => true, _hasBlockApplied: (id) => appliedSet.has(id),
      getCurrentBatch: () => kvOnly.state.plan.batches[0], getRemainingBatches: () => kvOnly.state.plan.batches,
      getTurns: () => [{ turnNumber: 28, isStreaming: false, telemetry: { reportedTurn: 28 },
      captureBlocks: [{ blockId: "b-drain-28", isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"], filePaths: ["chatx/lib/PreDrain.js"], rawText: "[FILE:chatx/lib/PreDrain.js]\nexport const P = 1;\n[/FILE:chatx/lib/PreDrain.js]" }],
      }],
      getLedger: () => ({ turnCount: 1, effectiveContextTokens: 180000, compactedDetected: false }),
      bridge: { async ingestCapture(raw) { drained.push(raw); return { ok: true, status: 200, data: { counts: { FILE: 1 }, written_files: ["chatx/lib/PreDrain.js"] } }; } },
      spawnFreshChatAndContinue: async () => ({ ok: true, sent: true, tabId: 902 })
  };
  assert.equal(SprintContextGate.resolveMonotonicTurnCount(kvOnly), 28);
  const autoRes = await SprintContextGate.maybeAutoHandoffBeforeRepair(kvOnly);
  assert.equal(drained.length, 1);
  assert.deepEqual(kvOnly.state.verifiedBatchFiles, ["chatx/lib/PreDrain.js"]);
  assert.equal(autoRes.handedOff, true);
  assert.equal(autoRes.handoffResult.tabId, 902);

  const telemOnly = {
    state: { plan: { sprint_id: "SP-TEL", autonomy_mode: "manual", batches: [{ id: "B1" }] } },
    constructor: { STATUS: { PAUSED_CONTEXT_GATE: "PAUSED_CONTEXT_GATE" } },
    hasPlan: () => true, getRemainingBatches: () => [{ id: "B1" }],
    getTurns: () => [{ turnNumber: 4, telemetry: { reportedTurn: 24 } }],
    getLedger: () => ({ turnCount: 1, effectiveContextTokens: 150000, compactedDetected: false }),
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; },
  };
  const manualRes = await SprintContextGate.maybeAutoHandoffBeforeRepair(telemOnly);
  assert.equal(manualRes.handedOff, false);
  assert.equal(manualRes.gated, true);
  assert.equal(telemOnly.state.status, "PAUSED_CONTEXT_GATE");
});

test("test_evaluateLeaseEligibility_softTurn24", () => {
  assert.equal(SprintContextGate.evaluateLeaseEligibility({ turnCount: 24, effectiveContextTokens: 510000, compactedDetected: false }).allowed, true);
  assert.equal(SprintContextGate.evaluateLeaseEligibility({ turnCount: 30, effectiveContextTokens: 765000, compactedDetected: false }).allowed, true);
  const hardTokens = SprintContextGate.evaluateLeaseEligibility({ turnCount: 18, effectiveContextTokens: 785000, compactedDetected: false });
  assert.equal(hardTokens.allowed, false);
  assert.match(hardTokens.reason, /Hard compaction wall reached/);
  const compacted = SprintContextGate.evaluateLeaseEligibility({ turnCount: 12, effectiveContextTokens: 320000, compactedDetected: true, evictedSummary: "Turn 1 pad evicted" });
  assert.equal(compacted.allowed, false);
  assert.match(compacted.reason, /Turn 1 pad evicted/);
});

test("test_proceedOneMoreTurnHere_turn24Lease", async () => {
  const launchedSteps = [];
  let ledger = { turnCount: 24, effectiveContextTokens: 700000, compactedDetected: false };
  const ctrl = new SprintController({ sessionStore: null, getLedger: () => ledger, sleepFn: async () => {} });
  ctrl.state.plan = {
    sprint_id: "sp-t24-lease", title: "Turn 24 Lease", target_projects: ["chatx"], currentBatchIndex: 0,
    batches: [{ id: "B1", title: "Batch 1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Go" }],
  };
  ctrl.state.status = SprintController.STATUS.PAUSED_CONTEXT_GATE;
  ctrl._launchDriver = async (step) => { launchedSteps.push(step); return true; };

  const okLease = await SprintContextGate.proceedOneMoreTurnHere(ctrl);
  assert.equal(okLease, true);
  assert.equal(ctrl.state.singleTurnContextLease, true);
  assert.equal(ctrl.state.stickyYellowContextLease, true);
  assert.equal(ctrl.state.stickyYellowLeaseBatchId, "B1");
  assert.equal(launchedSteps.length, 1);
  assert.equal(launchedSteps[0].type, "SEND_BATCH_STEP");

  ctrl.state.singleTurnContextLease = false;
  ledger = { turnCount: 29, effectiveContextTokens: 765000, compactedDetected: false };
  assert.equal(SprintContextGate.isOverContextGate(ctrl, { outboundKind: "repair_tests" }), false);
  assert.equal(SprintContextGate.isOverContextGate(ctrl, { outboundKind: "batch_step" }), true);

  ledger = { turnCount: 25, effectiveContextTokens: 790000, compactedDetected: false };
  const blocked = await SprintContextGate.proceedOneMoreTurnHere(ctrl);
  assert.equal(blocked, false);
  assert.equal(ctrl.state.stickyYellowContextLease, false);
  assert.equal(launchedSteps.length, 1);
});

test("test_launchDriver_populatesLastError", async () => {
  const notices = [];
  const ctrl = new SprintController({
    sessionStore: null,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    locksApi: {
      async request() {
        throw new Error("WebLock acquisition rejected");
      },
    },
  });
  ctrl.state.plan = {
      sprint_id: "sp-err", title: "Driver Error Check", target_projects: ["chatx"],
      currentBatchIndex: 0,
      batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Go" }]
  };
  ctrl.state.status = SprintController.STATUS.RUNNING;

  const res = await SprintContextGate.launchDriver(ctrl, { type: "SEND_BATCH_STEP" });
  assert.equal(res, false);
  assert.equal(ctrl.state.lastError, "WebLock acquisition rejected");
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(ctrl._loopRunning, false);
  assert.equal(ctrl._activeLoopPromise, null);
  assert.equal(notices.some((n) => n.isErr && n.msg.includes("WebLock acquisition rejected")), true);
});

test("test_buildSeedPackFiles_dataOnlyBypass", () => {
  const ws = [
    "AGENTS.md", "config/prompts/profiles/gemini_web.md", "WORKSPACE_INTERFACE.md",
    "WORKSPACE_INVENTORY.md", "qs/docs/AGENTS.md", "qs/docs/INTERFACE.md", "qs/docs/INVENTORY.md",
    "qs/qs_bundle_all.txt", "qs/data/analysis/c1/transcript.md", "hcip/data/meta_operations_manual.md",
  ].map((rel_path) => ({ rel_path }));
  const codeSeedFiles = SprintContextGate.buildSeedPackFiles({
    seed: { target_projects: ["qs"], context_files: ["hcip/data/meta_operations_manual.md", "qs/docs/AGENTS.md"] },
    workspaceFiles: ws,
  });
  assert.deepEqual(codeSeedFiles, ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "qs/docs/AGENTS.md", "qs/docs/INTERFACE.md", "qs/docs/INVENTORY.md"]);
  const dataSeedFiles = SprintContextGate.buildSeedPackFiles({
    seed: { sprint_id: "W-04", name: "QS Summary Wave 04", data_only: true, target_projects: ["qs"], context_files: ["WORKSPACE_INTERFACE.md", "qs/data/analysis/c1/transcript.md"] },
    workspaceFiles: ws,
  });
  assert.deepEqual(dataSeedFiles, ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "qs/docs/AGENTS.md", "qs/data/analysis/c1/transcript.md"]);
  const zeroDiscSeedFiles = SprintContextGate.buildSeedPackFiles({
    seed: {
      sprint_id: "qs-sum-w01", name: "QS Summary Seed", data_only: true, max_discovery_turns: 0, target_projects: ["qs"],
      context_files: ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "WORKSPACE_INTERFACE.md", "qs/docs/INTERFACE.md", "qs/docs/INVENTORY.md", "qs/data/bundles/corpus_chat_summary_wave_01.md"],
    },
    workspaceFiles: ws,
  });
  assert.deepEqual(zeroDiscSeedFiles, ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "qs/data/bundles/corpus_chat_summary_wave_01.md"]);
});

test("test_buildSeedPackFiles_caps240kAndRouters", () => {
  const bloatedWs = [
    { rel_path: "AGENTS.md", bytes: 23000 },
    { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 3672 },
    { rel_path: "WORKSPACE_INTERFACE.md", bytes: 380000 },
    { rel_path: "WORKSPACE_INVENTORY.md", bytes: 210000 },
    { rel_path: "tasks/docs/AGENTS.md", bytes: 4200 },
    { rel_path: "tasks/docs/INTERFACE.md", bytes: 155000 },
    { rel_path: "tasks/docs/INVENTORY.md", bytes: 42000 },
    { rel_path: "chatx/docs/AGENTS.md", bytes: 4500 },
    { rel_path: "chatx/docs/INTERFACE.md", bytes: 140000 },
    { rel_path: "chatx/docs/INVENTORY.md", bytes: 36000 },
    { rel_path: "big/docs/AGENTS.md", bytes: 4000 },
    { rel_path: "big/docs/INTERFACE.md", bytes: 40000 },
    { rel_path: "big/docs/INVENTORY.md", bytes: 80000 },
  ];
  const byRel = new Map(bloatedWs.map((w) => [w.rel_path, w.bytes]));

  const seedFiles = SprintContextGate.buildSeedPackFiles({
    seed: { target_projects: ["tasks", "chatx", "big"], context_files: ["WORKSPACE_INTERFACE.md"] },
    workspaceFiles: bloatedWs,
  });
  assert.equal(seedFiles.includes("WORKSPACE_INTERFACE.md"), false);
  assert.equal(seedFiles.includes("WORKSPACE_INVENTORY.md"), false);
  assert.equal(seedFiles.includes("tasks/docs/INVENTORY.md"), true);
  assert.equal(seedFiles.includes("chatx/docs/INVENTORY.md"), true);
  assert.equal(seedFiles.includes("big/docs/INVENTORY.md"), false);
  assert.equal(seedFiles.includes("tasks/docs/AGENTS.md"), true);
  assert.equal(seedFiles.includes("chatx/docs/AGENTS.md"), true);
  const seedBytes = seedFiles.reduce((acc, f) => acc + (byRel.get(f) || 0), 0);
  assert.ok(seedBytes <= 245760, "Expected seed pack <= 245760 B, got " + seedBytes);

  const rootOnlyWs = [
    { rel_path: "AGENTS.md", bytes: 23000 },
    { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 3600 },
    { rel_path: "WORKSPACE_INTERFACE.md", bytes: 170000 },
    { rel_path: "WORKSPACE_INVENTORY.md", bytes: 90000 },
    { rel_path: "alpha/docs/AGENTS.md", bytes: 4000 },
  ];
  const fallbackSeed = SprintContextGate.buildSeedPackFiles({
    seed: { target_projects: ["alpha"] },
    workspaceFiles: rootOnlyWs,
  });
  assert.deepEqual(fallbackSeed, ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "WORKSPACE_INTERFACE.md", "alpha/docs/AGENTS.md"]);
  assert.equal(typeof SprintContextGate._buildExplicitContextHandoffFiles, "undefined");
  assert.equal(typeof SprintContextGate._buildBundleFallbackHandoffFiles, "undefined");
});

test("test_hasExplicitDataOnlyContextBypass_waves", () => {
  const ws = [
      { rel_path: "AGENTS.md" }, { rel_path: "config/prompts/profiles/gemini_web.md" },
      { rel_path: "config/prompts/corpus_chat_summary_turn1_v11.md" },
      { rel_path: "WORKSPACE_INTERFACE.md" }, { rel_path: "WORKSPACE_INVENTORY.md" },
      { rel_path: "qs/docs/AGENTS.md" }, { rel_path: "qs/docs/INTERFACE.md" },
      { rel_path: "qs/docs/INVENTORY.md" }, { rel_path: "qs/data/analysis/c01/summary.md" },
      { rel_path: "qs/data/bundles/corpus_chat_summary_wave_01.md" }
  ];

  const bypassWave = {
    sprint_id: "qs-sum-w01",
    name: "QS Summary Wave 01",
    title: "QS Summary Wave 01",
    data_only: true,
    target_projects: ["qs"],
    max_discovery_turns: 0,
    context_files: [
        "AGENTS.md", "config/prompts/profiles/gemini_web.md",
        "config/prompts/corpus_chat_summary_turn1_v11.md",
        "qs/data/bundles/corpus_chat_summary_wave_01.md"
    ],
    batches: [
        { id: "C01-c01", title: "Chat c01", gear: "HIGH",
        expected_files: ["qs/data/analysis/c01/summary.md"], run_tests: false,
        prompt: "Follow Master Prompt B.", }
    ],
  };

  assert.equal(SprintContextGate.hasExplicitDataOnlyContextBypass(bypassWave), true);
  assert.equal(
    SprintContextGate.hasExplicitDataOnlyContextBypass({ ...bypassWave, max_discovery_turns: 1 }),
    false
  );
  assert.equal(
      SprintContextGate.hasExplicitDataOnlyContextBypass({ ...bypassWave,
      batches: [{ ...bypassWave.batches[0], run_tests: true }], }), false
  );
  assert.equal(
    SprintContextGate.hasExplicitDataOnlyContextBypass({ ...bypassWave, context_files: [] }),
    false
  );

  const handoffFiles = SprintContextGate.buildHandoffPackFiles({
    plan: bypassWave,
    remainingManifest: bypassWave,
    workspaceFiles: ws,
  });
  assert.deepEqual(handoffFiles, [
    "AGENTS.md",
    "config/prompts/profiles/gemini_web.md",
    "config/prompts/corpus_chat_summary_turn1_v11.md",
    "qs/data/bundles/corpus_chat_summary_wave_01.md",
  ]);
  assert.equal(handoffFiles.includes("qs/docs/AGENTS.md"), false);
  assert.equal(handoffFiles.includes("qs/data/analysis/c01/summary.md"), false);
});

test("test_buildHandoffPackFiles_dataOnlyWave", () => {
  const ws = [
      { rel_path: "AGENTS.md" }, { rel_path: "config/prompts/profiles/gemini_web.md" },
      { rel_path: "WORKSPACE_INTERFACE.md" }, { rel_path: "WORKSPACE_INVENTORY.md" },
      { rel_path: "qs/docs/AGENTS.md" }, { rel_path: "qs/docs/INTERFACE.md" },
      { rel_path: "qs/docs/INVENTORY.md" }, { rel_path: "qs/qs_bundle_all.txt" },
      { rel_path: "audio/docs/AGENTS.md" }, { rel_path: "audio/docs/INTERFACE.md" },
      { rel_path: "audio/audio_bundle_all.txt" }, { rel_path: "qs/data/analysis/c01/summary.md" }
  ];

  const autoDataWave = {
      sprint_id: "W-08", name: "Corpus Summary Wave", target_projects: ["qs", "audio", "tasks"],
      context_files: [], batches: [ { id: "B2", name: "Summaries", expected_files: [
      "qs/data/analysis/c01/summary.md", "qs/data/analysis/c02/summary.md",
      "audio/data/calls/m1/transcript.md", ], }, ]
  };

  const fallbackFiles = SprintContextGate.buildHandoffPackFiles({
    plan: autoDataWave,
    remainingManifest: autoDataWave,
    workspaceFiles: ws,
  });
  assert.equal(fallbackFiles.includes("WORKSPACE_INTERFACE.md"), false);
  assert.equal(fallbackFiles.includes("WORKSPACE_INVENTORY.md"), false);
  assert.equal(fallbackFiles.some((f) => f.startsWith("@bundle")), false);
  assert.equal(fallbackFiles.includes("qs/docs/INTERFACE.md"), false);
  assert.equal(fallbackFiles.includes("qs/docs/AGENTS.md"), true);
  assert.equal(fallbackFiles.includes("qs/data/analysis/c01/summary.md"), true);

  const explicitCtxWave = {
      ...autoDataWave, data_only: true, max_discovery_turns: 1,
      context_files: ["qs/data/analysis/c01/summary.md"]
  };
  const explicitFiles = SprintContextGate.buildHandoffPackFiles({
    plan: explicitCtxWave,
    remainingManifest: explicitCtxWave,
    workspaceFiles: ws,
  });
  assert.equal(explicitFiles.includes("WORKSPACE_INTERFACE.md"), false);
  assert.equal(explicitFiles.includes("WORKSPACE_INVENTORY.md"), false);
  assert.equal(explicitFiles.includes("qs/docs/INVENTORY.md"), false);
  assert.equal(explicitFiles.includes("qs/docs/AGENTS.md"), true);
});

test("test_formatHandoffPackName_caps20Chars", async () => {
  const shortName = SprintContextGate.formatHandoffPackName("P2.7", "B11");
  assert.equal(shortName, "P2.7_B11_hnd.txt");
  assert.ok(shortName.length <= 20);

  const longA = SprintContextGate.formatHandoffPackName(
      "sprint_p2_7_long_filename_prefix_ellipsis_matching", "B10-hud-finalA"
  );
  const longB = SprintContextGate.formatHandoffPackName(
      "sprint_p2_7_long_filename_prefix_ellipsis_matching", "B10-hud-finalB"
  );
  assert.ok(longA.length <= 20, `Expected <= 20 chars, got ${longA.length} (${longA})`);
  assert.ok(longB.length <= 20, `Expected <= 20 chars, got ${longB.length} (${longB})`);
  assert.match(longA, /^[A-Za-z0-9_.-]+\.txt$/);
  assert.notEqual(longA, longB);

  const packNames = [];
  const ctrl = new SprintController({
    sessionStore: null,
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: [{ rel_path: "AGENTS.md" }] } }; },
      async packFiles(opts) {
        packNames.push(opts.packName);
        return {
            ok: true, status: 200,
            data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# handoff\n" }] }
        };
      },
    },
    runtimeMessenger: async () => ({ ok: true, sent: true, tabId: 515 }),
    sleepFn: async () => {},
  });
  ctrl.state.plan = {
      sprint_id: "sprint_p2_7_long_filename_prefix_ellipsis_matching",
      name: "Long Human Handoff Sprint Name", title: "Long Human Handoff Sprint Name",
      target_projects: ["chatx"], currentBatchIndex: 0,
      batches: [{ id: "B11-pack-caps", title: "Pack Caps", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Go" }]
  };
  ctrl.state.status = SprintController.STATUS.PAUSED_CONTEXT_GATE;

  const res = await SprintContextGate.spawnFreshChatAndContinue(ctrl);
  assert.equal(res.ok, true);
  assert.equal(packNames.length, 1);
  assert.ok(packNames[0].length <= 20, `Expected handoff packName <= 20 chars, got ${packNames[0]}`);
});

test("test_buildHandoffPackFiles_priorBatches", () => {
  const ws = [
    { rel_path: "AGENTS.md" },
    { rel_path: "config/prompts/profiles/gemini_web.md" },
    { rel_path: "WORKSPACE_INTERFACE.md" },
    { rel_path: "WORKSPACE_INVENTORY.md" },
    { rel_path: "core/docs/INTERFACE.md" },
    { rel_path: "tasks/docs/INTERFACE.md" },
    { rel_path: "chatx/docs/AGENTS.md" },
    { rel_path: "chatx/docs/INTERFACE.md" },
    { rel_path: "chatx/docs/INVENTORY.md" },
    { rel_path: "core/lib/javascript/mxy/core/chromex/CreatedInB1.js", bytes: 4096 },
    { rel_path: "tasks/lib/python/mxy/tasks/ModifiedInB2.py", bytes: 8192 },
    { rel_path: "tasks/lib/python/mxy/tasks/ContextSharedB2.py", bytes: 2048 },
    { rel_path: "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js", bytes: 22174 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/PartialB3Done.js", bytes: 5120 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/TargetB3Rem.js", bytes: 6144 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/CounterpartB3.js", bytes: 9216 },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestCounterpartB3.js", bytes: 3072 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/DownstreamB4.js", bytes: 7168 },
  ];

  const plan = {
    sprint_id: "SPRINT-PACK-OPT",
    title: "Pruned Continuation Handoff",
    target_projects: ["core", "tasks", "chatx"],
    context_files: [
        "AGENTS.md", "config/prompts/profiles/gemini_web.md",
        "tasks/lib/python/mxy/tasks/ContextSharedB2.py",
        "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js"
    ],
    currentBatchIndex: 2,
    batches: [
      {
        id: "B1",
        title: "Done Batch 1",
        expected_files: [
          "core/lib/javascript/mxy/core/chromex/CreatedInB1.js",
          "core/lib/javascript/mxy/core/chromex/DeletedDraft.js",
        ],
      },
      {
        id: "B2",
        title: "Done Batch 2",
        expected_files: [
          "tasks/lib/python/mxy/tasks/ModifiedInB2.py",
          "tasks/lib/python/mxy/tasks/ContextSharedB2.py",
        ],
      },
      {
        id: "B3",
        title: "Active Batch 3",
        expected_files: [
          "chatx/lib/javascript/mxy/chatx/PartialB3Done.js",
          "chatx/lib/javascript/mxy/chatx/TargetB3Rem.js",
          "chatx/tests/javascript/mxy/chatx/TestCounterpartB3.js",
          "chatx/lib/javascript/mxy/chatx/UncreatedBrandNewB3.js",
          "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js",
        ],
      },
      {
        id: "B4",
        title: "Downstream Batch 4",
        expected_files: ["chatx/lib/javascript/mxy/chatx/DownstreamB4.js"],
      },
    ],
  };
  const remainingManifest = {
      ...plan, batches: [ { ...plan.batches[2], expected_files: [
      "chatx/lib/javascript/mxy/chatx/TargetB3Rem.js",
      "chatx/tests/javascript/mxy/chatx/TestCounterpartB3.js",
      "chatx/lib/javascript/mxy/chatx/UncreatedBrandNewB3.js", ], }, plan.batches[3], ]
  };

  const explicitFiles = SprintContextGate.buildHandoffPackFiles({
    plan,
    remainingManifest,
    workspaceFiles: ws,
    completedBatchIds: ["B1", "B2"],
    verifiedBatchFiles: ["chatx/lib/javascript/mxy/chatx/PartialB3Done.js"],
  });
  assert.equal(explicitFiles.includes("core/lib/javascript/mxy/core/chromex/CreatedInB1.js"), false);
  assert.equal(explicitFiles.includes("tasks/lib/python/mxy/tasks/ModifiedInB2.py"), false);
  assert.equal(explicitFiles.includes("chatx/lib/javascript/mxy/chatx/DownstreamB4.js"), false);
  assert.equal(explicitFiles.includes("chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js"), false);
  assert.equal(explicitFiles.includes("tasks/lib/python/mxy/tasks/ContextSharedB2.py"), true);
  assert.equal(explicitFiles.includes("chatx/lib/javascript/mxy/chatx/PartialB3Done.js"), true);
  assert.equal(explicitFiles.includes("chatx/lib/javascript/mxy/chatx/TargetB3Rem.js"), true);
  assert.equal(explicitFiles.includes("chatx/lib/javascript/mxy/chatx/CounterpartB3.js"), true);
  assert.equal(explicitFiles.includes("core/lib/javascript/mxy/core/chromex/DeletedDraft.js"), false);
  assert.equal(explicitFiles.includes("chatx/lib/javascript/mxy/chatx/UncreatedBrandNewB3.js"), false);

  const fallbackPlan = { ...plan, context_files: [] };
  const fallbackRem = { ...remainingManifest, context_files: [] };
  const prunedFallback = SprintContextGate.buildHandoffPackFiles({
    plan: fallbackPlan,
    remainingManifest: fallbackRem,
    workspaceFiles: ws,
    completedBatchIds: ["B1", "B2"],
  });
  assert.equal(prunedFallback.some((f) => f.startsWith("@bundle")), false);
  assert.equal(prunedFallback.includes("core/lib/javascript/mxy/core/chromex/CreatedInB1.js"), false);
  assert.equal(prunedFallback.includes("tasks/lib/python/mxy/tasks/ModifiedInB2.py"), false);
  assert.equal(prunedFallback.includes("chatx/lib/javascript/mxy/chatx/DownstreamB4.js"), false);
  assert.equal(prunedFallback.includes("chatx/lib/javascript/mxy/chatx/TargetB3Rem.js"), true);
  assert.equal(prunedFallback.includes("chatx/docs/AGENTS.md"), true);
});

test("test_spawnFreshChat_carriesPriorBatchFiles", async () => {
  const packCalls = [];
  const relayed = [];
  const ws = [
    { rel_path: "AGENTS.md", bytes: 23000 },
    { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 3600 },
    { rel_path: "chatx/docs/AGENTS.md", bytes: 4200 },
    { rel_path: "tasks/lib/python/mxy/tasks/CreatedB1.py", bytes: 4096 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/PartialB2.js", bytes: 3072 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/RemainingB2.js", bytes: 5120 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/DownstreamB3.js", bytes: 6144 },
  ];

  const ctrl = new SprintController({
    sessionStore: null,
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: ws } }; },
      async packFiles(opts) {
        packCalls.push(opts);
        return { ok: true, status: 200, data: { file_specs: [{ name: opts.packName, content: "# handoff\n" }] } };
      },
    },
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, sent: true, tabId: 717 };
    },
    sleepFn: async () => {},
  });

  ctrl.state.completedBatchIds = ["B1"];
  ctrl.state.verifiedBatchFiles = ["chatx/lib/javascript/mxy/chatx/PartialB2.js"];
  ctrl.state.plan = {
    sprint_id: "SP-OPT",
    name: "Pruned Continuation Handoff",
    title: "Pruned Continuation Handoff",
    target_projects: ["tasks", "chatx"],
    context_files: ["AGENTS.md", "config/prompts/profiles/gemini_web.md"],
    currentBatchIndex: 1,
    batches: [
        { id: "B1", title: "Done Todo Batch", gear: "MED", expected_files: ["tasks/lib/python/mxy/tasks/CreatedB1.py"], prompt: "B1" },
        { id: "B2", title: "Active GemX Batch", gear: "MED",
        expected_files: ["chatx/lib/javascript/mxy/chatx/PartialB2.js", "chatx/lib/javascript/mxy/chatx/RemainingB2.js"],
        prompt: "B2", }, { id: "B3", title: "Downstream Batch", gear: "MED",
        expected_files: ["chatx/lib/javascript/mxy/chatx/DownstreamB3.js"], prompt: "B3", }
    ],
  };

  const res = await SprintContextGate.spawnFreshChatAndContinue(ctrl);
  assert.equal(res.ok, true);
  assert.equal(packCalls.length, 1);
  assert.equal(packCalls[0].files.includes("tasks/lib/python/mxy/tasks/CreatedB1.py"), false);
  assert.equal(packCalls[0].files.includes("chatx/lib/javascript/mxy/chatx/DownstreamB3.js"), false);
  assert.equal(packCalls[0].files.includes("chatx/lib/javascript/mxy/chatx/PartialB2.js"), true);
  assert.equal(packCalls[0].files.includes("chatx/lib/javascript/mxy/chatx/RemainingB2.js"), true);
  assert.match(relayed[0].prompt, /B1 \[DONE\]: Done Todo Batch \(1 files\)/);
  assert.deepEqual(relayed[0].seedSprintState.plan.priorBatchFiles, [
    "tasks/lib/python/mxy/tasks/CreatedB1.py",
    "chatx/lib/javascript/mxy/chatx/PartialB2.js",
  ]);
});

test("test_spawnFreshChat_autoTrimsOver300Kb", async () => {
  const packCalls = [];
  const ctrl = new SprintController({
    sessionStore: null,
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async listWorkspaceFiles() {
        return {
            ok: true, data: { files: [ { rel_path: "AGENTS.md" },
            { rel_path: "config/prompts/profiles/gemini_web.md" },
            { rel_path: "chatx/docs/AGENTS.md" },
            { rel_path: "chatx/lib/javascript/mxy/chatx/Active.js" },
            { rel_path: "hcip/data/bulk_notes.md" }, ], }
        };
      },
      async packFiles(opts) {
        packCalls.push(opts.files.slice());
        const hasBulk = opts.files.includes("hcip/data/bulk_notes.md");
        return {
            ok: true, status: 200, data: { total_pack_bytes: hasBulk ? 330000 : 42000,
            over_turn1_rollback_guard: hasBulk, constituent_bytes: { "AGENTS.md": 23000,
            "config/prompts/profiles/gemini_web.md": 3600, "chatx/docs/AGENTS.md": 4400,
            "chatx/lib/javascript/mxy/chatx/Active.js": 11000, "hcip/data/bulk_notes.md": 288000, },
            file_specs: [{ name: opts.packName, bytes: hasBulk ? 330000 : 42000, content: "# pack\n" }],
            }
        };
      },
    },
    runtimeMessenger: async () => ({ ok: true, sent: true, tabId: 808 }),
    sleepFn: async () => {},
  });

  ctrl.state.plan = {
      sprint_id: "SP-TRIM", title: "Auto Trim Continuation", target_projects: ["chatx"],
      context_files: ["AGENTS.md", "hcip/data/bulk_notes.md"], currentBatchIndex: 0, batches: [
      { id: "B1", title: "Active", gear: "MED", expected_files: ["chatx/lib/javascript/mxy/chatx/Active.js"], prompt: "Go" },
      ]
  };

  const res = await SprintContextGate.spawnFreshChatAndContinue(ctrl);
  assert.equal(res.ok, true);
  assert.equal(packCalls.length, 2);
  assert.equal(packCalls[0].includes("hcip/data/bulk_notes.md"), true);
  assert.equal(packCalls[1].includes("hcip/data/bulk_notes.md"), false);
  assert.equal(packCalls[1].includes("chatx/lib/javascript/mxy/chatx/Active.js"), true);
  assert.deepEqual(res.trimmedFiles, ["hcip/data/bulk_notes.md"]);
  assert.equal(res.overTurn1RollbackGuard, false);
});

test("test_spawnFreshChat_trimsOver240KbCap", async () => {
  const packCalls = [];
  const ctrl = new SprintController({
    sessionStore: null,
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async listWorkspaceFiles() {
        return {
            ok: true, data: { files: [ { rel_path: "AGENTS.md" },
            { rel_path: "config/prompts/profiles/gemini_web.md" },
            { rel_path: "chatx/docs/AGENTS.md" },
            { rel_path: "chatx/lib/javascript/mxy/chatx/Active.js" },
            { rel_path: "hcip/data/mid_notes.md" }, ], }
        };
      },
      async packFiles(opts) {
        packCalls.push(opts.files.slice());
        const hasMid = opts.files.includes("hcip/data/mid_notes.md");
        return {
            ok: true, status: 200, data: { total_pack_bytes: hasMid ? 268000 : 42000,
            over_continuation_cap: hasMid, over_turn1_rollback_guard: false, constituent_bytes: {
            "AGENTS.md": 23000, "config/prompts/profiles/gemini_web.md": 3600,
            "chatx/docs/AGENTS.md": 4400, "chatx/lib/javascript/mxy/chatx/Active.js": 11000,
            "hcip/data/mid_notes.md": 226000, },
            file_specs: [{ name: opts.packName, bytes: hasMid ? 268000 : 42000, content: "# pack\n" }],
            }
        };
      },
    },
    runtimeMessenger: async () => ({ ok: true, sent: true, tabId: 809 }),
    sleepFn: async () => {},
  });
  ctrl.state.plan = {
    sprint_id: "SP-240K",
    title: "Trim Over 240 KB Continuation Cap",
    target_projects: ["chatx"],
    context_files: ["AGENTS.md", "hcip/data/mid_notes.md"],
    currentBatchIndex: 0,
    batches: [
      { id: "B1", title: "Active", gear: "MED", expected_files: ["chatx/lib/javascript/mxy/chatx/Active.js"], prompt: "Go" },
    ],
  };

  const res = await SprintContextGate.spawnFreshChatAndContinue(ctrl);
  assert.equal(res.ok, true);
  assert.equal(packCalls.length, 2);
  assert.deepEqual(res.trimmedFiles, ["hcip/data/mid_notes.md"]);
});

test("test_sprintPlanPrompt_compilerJsonBan80c", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sprintPlanPath = path.resolve(here, "../../../../../config/prompts/sprint_plan.md");
  const txt = fs.readFileSync(sprintPlanPath, "utf8").replace(/\r\n/g, "\n");
  assert.equal(txt.includes("\x60"), false);
  assert.equal(txt.includes("\u2014"), false);
  const over80 = txt
    .split("\n")
    .map((ln, idx) => ({ line: idx + 1, len: ln.length }))
    .filter((row) => row.len > 80);
  assert.deepEqual(over80, []);
  assert.match(txt, /6-10\s+concise/);
  assert.match(txt, /Tracked vs\. Gitignored/);
  assert.match(txt, /up to 8/);
  assert.match(txt, /hand-typed\s+compiler\s+output\s+JSON/);
});

test("test_buildHandoffPackFiles_context", () => {
  const ws = [
    { rel_path: "AGENTS.md", bytes: 24000 },
    { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 4000 },
    { rel_path: "config/model_tiers.json", bytes: 4000 },
    { rel_path: "chatx/docs/AGENTS.md", bytes: 4500 },
    { rel_path: "chatx/docs/DESIGN.md", bytes: 14000 },
    { rel_path: "chatx/docs/INTERFACE.md", bytes: 170000 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/Active.js", bytes: 16000 },
    { rel_path: "hcip/data/huge_ctx.md", bytes: 230000 },
  ];
  const plan = {
    sprint_id: "HM43",
    target_projects: ["chatx"],
    context_files: ["config/model_tiers.json", "chatx/docs/DESIGN.md"],
    currentBatchIndex: 0,
    batches: [{ id: "B3", expected_files: ["chatx/lib/javascript/mxy/chatx/Active.js"] }],
  };
  const files = SprintContextGate.buildHandoffPackFiles({
    plan,
    remainingManifest: { ...plan, context_files: [] },
    workspaceFiles: ws,
  });
  assert.equal(files.includes("config/model_tiers.json"), true);
  assert.equal(files.includes("chatx/docs/DESIGN.md"), true);
  const byRel = new Map(ws.map((w) => [w.rel_path, w.bytes]));
  assert.ok(files.reduce((acc, f) => acc + (byRel.get(f) || 0), 0) <= 245760);

  const trimmed = SprintContextGate.buildHandoffPackFiles({
    plan: { ...plan, context_files: ["config/model_tiers.json", "hcip/data/huge_ctx.md"] },
    remainingManifest: { ...plan, context_files: [] },
    workspaceFiles: ws,
  });
  assert.equal(trimmed.includes("config/model_tiers.json"), true);
  assert.equal(trimmed.includes("hcip/data/huge_ctx.md"), false);
});

test("test_spawnFreshChat_context", async () => {
  const packCalls = [], relayed = [];
  const ws = [
    { rel_path: "AGENTS.md", bytes: 24000 }, { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 4000 },
    { rel_path: "config/model_tiers.json", bytes: 4000 }, { rel_path: "chatx/docs/AGENTS.md", bytes: 4500 },
    { rel_path: "chatx/docs/INTERFACE.md", bytes: 160000 }, { rel_path: "chatx/docs/INVENTORY.md", bytes: 36000 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/Active.js", bytes: 18000 },
  ];
  const ctrl = new SprintController({
    sessionStore: null,
    bridge: {
      async getPrompts() { return { ok: true, data: { prompts: {} } }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: ws } }; },
      async packFiles(opts) {
        packCalls.push(opts.files.slice());
        const hasInv = opts.files.includes("chatx/docs/INVENTORY.md"), bytes = hasInv ? 255000 : 215000;
        return {
          ok: true, status: 200,
          data: {
            total_pack_bytes: bytes, over_continuation_cap: hasInv,
            constituent_bytes: Object.fromEntries(ws.map((w) => [w.rel_path, w.bytes])),
            file_specs: [{ name: opts.packName, bytes, content: "# pack\n" }],
          },
        };
      },
    },
    runtimeMessenger: async (msg) => { relayed.push(msg); return { ok: true, sent: true, tabId: 919 }; },
    sleepFn: async () => {},
  });
  ctrl.state.plan = {
    sprint_id: "HM43-CTX", title: "Retain Context Files", target_projects: ["chatx"],
    context_files: ["AGENTS.md", "config/model_tiers.json"], currentBatchIndex: 0,
    batches: [{ id: "B3", title: "Context", gear: "MED", expected_files: ["chatx/lib/javascript/mxy/chatx/Active.js"], prompt: "Go" }],
  };
  const res = await SprintContextGate.spawnFreshChatAndContinue(ctrl);
  assert.equal(res.ok, true);
  assert.equal(packCalls[packCalls.length - 1].includes("config/model_tiers.json"), true);
  assert.equal(packCalls[packCalls.length - 1].includes("chatx/docs/INVENTORY.md"), false);
  assert.deepEqual(relayed[0].seedSprintState.plan.context_files, ["AGENTS.md", "config/model_tiers.json"]);
  assert.equal(relayed[0].spawnMode, "same_window_tab");
});

test("test_spawnFreshChat_dedupDone", async () => {
  let packs = 0, spawns = 0;
  const srv = { sprint_id: "PICKER-IPC-HUD", batches: [{ id: "B6", status: "DONE", expected_files: ["chatx/lib/A.js"] }, { id: "B7", status: "DONE", expected_files: ["chatx/lib/B.js"] }] };
  const ctrl = new SprintController({
    sessionStore: null, sleepFn: async () => {},
    bridge: { async sprintLedger() { return { ok: true, data: { ledger: srv } }; }, async packFiles() { packs += 1; return { ok: true, data: { file_specs: [] } }; } },
    runtimeMessenger: async () => { spawns += 1; return { ok: true, sent: true, tabId: 99 }; },
  });
  ctrl.state.plan = { sprint_id: "PICKER-IPC-HUD", title: "Picker", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B6", title: "Six", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" }, { id: "B7", title: "Seven", gear: "MED", expected_files: ["chatx/lib/B.js"], prompt: "B" }] };
  const blocked = await SprintContextGate.spawnFreshChatAndContinue(ctrl);
  assert.equal(blocked.ok, false); assert.equal(blocked.allBatchesDone, true); assert.equal(blocked.blocked, true);
  assert.equal(packs, 0); assert.equal(spawns, 0);
});
