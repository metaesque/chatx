import test from "node:test";
import assert from "node:assert/strict";
import { SprintPackPruner } from "../../../../lib/javascript/mxy/chatx/SprintPackPruner.js";

test("test_isSyncedCommonMirror_downstreamOnly", () => {
  assert.equal(
    SprintPackPruner.isSyncedCommonMirror("chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js"),
    true
  );
  assert.equal(
    SprintPackPruner.isSyncedCommonMirror("audio/lib/javascript/mxy/core/chromex/WorkerTimer.js"),
    true
  );
  assert.equal(
    SprintPackPruner.isSyncedCommonMirror("core/lib/javascript/mxy/core/sprint/SprintPlanReducer.js"),
    false
  );
  assert.equal(
    SprintPackPruner.isSyncedCommonMirror("chatx/lib/javascript/mxy/chatx/SprintContextGate.js"),
    false
  );
});

test("test_buildDoneBatchTombstones_oneLine", () => {
  const plan = {
    sprint_id: "SPRINT-PACK-OPT",
    currentBatchIndex: 2,
    batches: [
      {
        id: "B1",
        title: "Todo Pack Guard",
        expected_files: ["tasks/lib/A.py", "tasks/tests/TestA.py"],
      },
      {
        id: "B2",
        title: "Entropy Batching",
        expected_files: ["tasks/lib/B.py", "tasks/tests/TestB.py", "tasks/lib/C.py", "tasks/tests/TestC.py"],
      },
      {
        id: "B3",
        title: "Active GemX Pruner",
        expected_files: ["chatx/lib/D.js"],
      },
    ],
  };
  const tombstones = SprintPackPruner.buildDoneBatchTombstones(plan, ["B1", "B2"]);
  assert.deepEqual(tombstones, [
    "B1 [DONE]: Todo Pack Guard (2 files)",
    "B2 [DONE]: Entropy Batching (4 files)",
  ]);
  assert.equal(
    SprintPackPruner.formatCompletedSummary(plan, ["B1", "B2"]),
    "B1 [DONE]: Todo Pack Guard (2 files)\nB2 [DONE]: Entropy Batching (4 files)"
  );
  assert.equal(SprintPackPruner.formatCompletedSummary({ currentBatchIndex: 0, batches: [] }, []), "Turn-0 architecture plan");
});

test("test_buildContinuationPackFiles_prunesAndCaps", () => {
  const ws = [
    { rel_path: "AGENTS.md", bytes: 23000 },
    { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 3600 },
    { rel_path: "Makefile", bytes: 7800 },
    { rel_path: "tasks/docs/AGENTS.md", bytes: 4200 },
    { rel_path: "tasks/docs/INTERFACE.md", bytes: 217000 },
    { rel_path: "tasks/docs/INVENTORY.md", bytes: 42000 },
    { rel_path: "chatx/docs/AGENTS.md", bytes: 4500 },
    { rel_path: "chatx/docs/INTERFACE.md", bytes: 155000 },
    { rel_path: "chatx/docs/INVENTORY.md", bytes: 36000 },
    { rel_path: "tasks/lib/python/mxy/tasks/DoneOnlyB1.py", bytes: 9000 },
    { rel_path: "tasks/lib/python/mxy/tasks/SharedCtxB1.py", bytes: 6000 },
    { rel_path: "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js", bytes: 22000 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/ActiveB2.js", bytes: 18000 },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestActiveB2.js", bytes: 12000 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/DownstreamB3.js", bytes: 25000 },
  ];
  const plan = {
    sprint_id: "SP-OPT",
    target_projects: ["tasks", "chatx"],
    context_files: [
      "AGENTS.md",
      "Makefile",
      "tasks/lib/python/mxy/tasks/SharedCtxB1.py",
      "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js",
    ],
    currentBatchIndex: 1,
    batches: [
      {
        id: "B1",
        title: "Done Batch",
        expected_files: [
          "tasks/lib/python/mxy/tasks/DoneOnlyB1.py",
          "tasks/lib/python/mxy/tasks/SharedCtxB1.py",
        ],
      },
      {
        id: "B2",
        title: "Immediate Active Batch",
        expected_files: [
          "chatx/lib/javascript/mxy/chatx/ActiveB2.js",
          "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js",
        ],
      },
      {
        id: "B3",
        title: "Downstream Batch",
        expected_files: ["chatx/lib/javascript/mxy/chatx/DownstreamB3.js"],
      },
    ],
  };
  const remainingManifest = { ...plan, batches: plan.batches.slice(1) };

  const files = SprintPackPruner.buildContinuationPackFiles({
    plan,
    remainingManifest,
    workspaceFiles: ws,
    completedBatchIds: ["B1"],
  });

  assert.equal(files.includes("tasks/lib/python/mxy/tasks/DoneOnlyB1.py"), false);
  assert.equal(files.includes("chatx/lib/javascript/mxy/chatx/DownstreamB3.js"), false);
  assert.equal(files.includes("chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js"), false);
  assert.equal(files.includes("tasks/lib/python/mxy/tasks/SharedCtxB1.py"), true);
  assert.equal(files.includes("chatx/lib/javascript/mxy/chatx/ActiveB2.js"), true);
  assert.equal(files.includes("chatx/tests/javascript/mxy/chatx/TestActiveB2.js"), true);
  assert.equal(files.includes("chatx/docs/AGENTS.md"), true);

  const byRel = new Map(ws.map((w) => [w.rel_path, w.bytes]));
  const totalBytes = files.reduce((acc, f) => acc + (byRel.get(f) || 0), 0);
  assert.ok(
    totalBytes <= SprintPackPruner.CONTINUATION_PACK_CAP_BYTES,
    "Expected totalBytes <= 245760, got " + totalBytes
  );
});

test("test_evaluateTurn1PackGuard_and_trim", () => {
  const overData = {
    total_pack_bytes: 342000,
    over_turn1_rollback_guard: true,
    constituent_bytes: {
      "AGENTS.md": 23000,
      "config/prompts/profiles/gemini_web.md": 3600,
      "chatx/docs/AGENTS.md": 4500,
      "chatx/lib/javascript/mxy/chatx/Active.js": 15000,
      "chatx/docs/INTERFACE.md": 155000,
      "hcip/data/bulk_reference.md": 140900,
    },
  };
  const guard = SprintPackPruner.evaluateTurn1PackGuard(overData, [{ bytes: 342000 }]);
  assert.equal(guard.overContinuationCap, true);
  assert.equal(guard.overRollbackGuard, true);
  assert.match(guard.warningMessage, /300 KB/);

  const flagOnlyGuard = SprintPackPruner.evaluateTurn1PackGuard({ over_continuation_cap: true }, []);
  assert.equal(flagOnlyGuard.overContinuationCap, true);
  assert.equal(flagOnlyGuard.overRollbackGuard, false);

  const trimRes = SprintPackPruner.trimPackFilesForGuard(
    [
      "AGENTS.md",
      "config/prompts/profiles/gemini_web.md",
      "WORKSPACE_INTERFACE.md",
      "WORKSPACE_INVENTORY.md",
      "chatx/docs/AGENTS.md",
      "chatx/lib/javascript/mxy/chatx/Active.js",
      "chatx/docs/INTERFACE.md",
      "chatx/docs/INVENTORY.md",
      "hcip/data/bulk_reference.md",
      "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js",
    ],
    {
      ...overData,
      total_pack_bytes: 590000,
      constituent_bytes: {
        ...overData.constituent_bytes,
        "WORKSPACE_INTERFACE.md": 150000,
        "WORKSPACE_INVENTORY.md": 60000,
        "chatx/docs/INVENTORY.md": 38000,
      },
    },
    {
      targetBytes: SprintPackPruner.CONTINUATION_PACK_CAP_BYTES,
      activeBatchFiles: ["chatx/lib/javascript/mxy/chatx/Active.js"],
    }
  );
  assert.equal(trimRes.trimmed, true);
  assert.equal(trimRes.files.includes("AGENTS.md"), true);
  assert.equal(trimRes.files.includes("chatx/docs/AGENTS.md"), true);
  assert.equal(trimRes.files.includes("chatx/docs/INTERFACE.md"), true);
  assert.equal(trimRes.files.includes("chatx/lib/javascript/mxy/chatx/Active.js"), true);
  assert.equal(trimRes.files.includes("WORKSPACE_INTERFACE.md"), false);
  assert.equal(trimRes.files.includes("WORKSPACE_INVENTORY.md"), false);
  assert.equal(trimRes.files.includes("chatx/docs/INVENTORY.md"), false);
  assert.equal(trimRes.files.includes("hcip/data/bulk_reference.md"), false);
  assert.equal(trimRes.files.includes("chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js"), false);
  assert.ok(trimRes.estimatedBytes <= SprintPackPruner.CONTINUATION_PACK_CAP_BYTES);
});

test("test_buildContinuationPackFiles_orderAndLegacy", () => {
  const wsRouters = [
    { rel_path: "AGENTS.md" },
    { rel_path: "config/prompts/profiles/gemini_web.md" },
    { rel_path: "WORKSPACE_INTERFACE.md" },
    { rel_path: "WORKSPACE_INVENTORY.md" },
    { rel_path: "chatx/docs/AGENTS.md" },
    { rel_path: "chatx/docs/INTERFACE.md" },
    { rel_path: "chatx/docs/INVENTORY.md" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/SprintController.js" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/ExistingExpected.js" },
  ];
  const ordered2Proj = SprintPackPruner.buildContinuationPackFiles({
    plan: {
      target_projects: ["core", "chatx"],
      context_files: ["chatx/lib/javascript/mxy/chatx/SprintController.js"],
    },
    remainingManifest: {
      batches: [{ id: "6", expected_files: ["chatx/lib/javascript/mxy/chatx/ExistingExpected.js"] }],
    },
    workspaceFiles: wsRouters,
  });
  assert.deepEqual(ordered2Proj, [
    "AGENTS.md",
    "config/prompts/profiles/gemini_web.md",
    "chatx/docs/AGENTS.md",
    "chatx/docs/INTERFACE.md",
    "chatx/docs/INVENTORY.md",
    "chatx/lib/javascript/mxy/chatx/SprintController.js",
    "chatx/lib/javascript/mxy/chatx/ExistingExpected.js",
  ]);

  const ordered3ProjMock = SprintPackPruner.buildContinuationPackFiles({
    plan: {
      target_projects: ["core", "tasks", "chatx"],
      context_files: ["chatx/lib/javascript/mxy/chatx/SprintController.js"],
    },
    remainingManifest: {
      batches: [{ id: "6", expected_files: ["chatx/lib/javascript/mxy/chatx/ExistingExpected.js"] }],
    },
    workspaceFiles: wsRouters,
  });
  assert.equal(ordered3ProjMock.includes("WORKSPACE_INTERFACE.md"), true);
  assert.equal(ordered3ProjMock.includes("WORKSPACE_INVENTORY.md"), true);

  const measured3Proj = SprintPackPruner.buildContinuationPackFiles({
    plan: {
      target_projects: ["core", "tasks", "chatx"],
      context_files: ["WORKSPACE_INTERFACE.md", "chatx/lib/javascript/mxy/chatx/SprintController.js"],
    },
    remainingManifest: {
      batches: [{ id: "6", expected_files: ["chatx/lib/javascript/mxy/chatx/ExistingExpected.js"] }],
    },
    workspaceFiles: [
      { rel_path: "AGENTS.md", bytes: 23000 },
      { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 3600 },
      { rel_path: "WORKSPACE_INTERFACE.md", bytes: 210000 },
      { rel_path: "WORKSPACE_INVENTORY.md", bytes: 95000 },
      { rel_path: "chatx/docs/AGENTS.md", bytes: 4500 },
      { rel_path: "chatx/docs/INTERFACE.md", bytes: 145000 },
      { rel_path: "chatx/docs/INVENTORY.md", bytes: 36000 },
      { rel_path: "chatx/lib/javascript/mxy/chatx/SprintController.js", bytes: 20000 },
      { rel_path: "chatx/lib/javascript/mxy/chatx/ExistingExpected.js", bytes: 8000 },
    ],
  });
  assert.equal(measured3Proj.includes("chatx/docs/INTERFACE.md"), true);
  assert.equal(measured3Proj.includes("WORKSPACE_INTERFACE.md"), false);
  assert.equal(measured3Proj.includes("WORKSPACE_INVENTORY.md"), false);
  assert.equal(measured3Proj.includes("chatx/docs/INVENTORY.md"), false);

  const rootFallbackOnly = SprintPackPruner.buildContinuationPackFiles({
    plan: { target_projects: ["config"], context_files: [] },
    remainingManifest: {
      batches: [{ id: "7", expected_files: ["config/prompts/new_prompt.md"] }],
    },
    workspaceFiles: [
      { rel_path: "AGENTS.md", bytes: 23000 },
      { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 3600 },
      { rel_path: "WORKSPACE_INTERFACE.md", bytes: 165000 },
      { rel_path: "WORKSPACE_INVENTORY.md", bytes: 90000 },
    ],
  });
  assert.equal(rootFallbackOnly.includes("WORKSPACE_INTERFACE.md"), true);
  assert.equal(rootFallbackOnly.includes("WORKSPACE_INVENTORY.md"), false);

  const bundleOnlyWs = [
    { rel_path: "AGENTS.md" },
    { rel_path: "config/prompts/profiles/gemini_web.md" },
    { rel_path: "WORKSPACE_INTERFACE.md" },
    { rel_path: "core/docs/AGENTS.md" },
    { rel_path: "chatx/docs/AGENTS.md" },
    { rel_path: "core/core_bundle_all.txt" },
    { rel_path: "chatx/chatx_bundle_all.txt" },
    { rel_path: "config/prompts/sprint_plan.md" },
  ];
  const fallbackFiles = SprintPackPruner.buildContinuationPackFiles({
    plan: {
      target_projects: ["core", "chatx", "config"],
      context_files: [],
      currentBatchIndex: 2,
      batches: [
        { id: "1", expected_files: ["core/lib/A.js"] },
        { id: "2", expected_files: ["chatx/lib/B.js"] },
        { id: "3", expected_files: ["config/prompts/new_uncreated_prompt.md"] },
      ],
    },
    remainingManifest: {
      batches: [{ id: "3", expected_files: ["config/prompts/new_uncreated_prompt.md"] }],
    },
    workspaceFiles: bundleOnlyWs,
    completedBatchIds: ["1", "2"],
  });
  assert.equal(fallbackFiles.includes("WORKSPACE_INTERFACE.md"), true);
  assert.equal(fallbackFiles.includes("@bundle_all:core"), true);
  assert.equal(fallbackFiles.includes("@bundle_all:chatx"), true);
  assert.equal(fallbackFiles.includes("config/prompts/sprint_plan.md"), true);
  assert.equal(fallbackFiles.includes("@bundle_all:config"), false);
});

test("test_admitAndOrderCandidates_unmeasuredCap", () => {
  const unmeasuredWs = [
    { rel_path: "AGENTS.md" },
    { rel_path: "config/prompts/profiles/gemini_web.md" },
    { rel_path: "tasks/docs/AGENTS.md" },
    { rel_path: "tasks/docs/INTERFACE.md" },
    { rel_path: "tasks/docs/INVENTORY.md" },
    { rel_path: "chatx/docs/AGENTS.md" },
    { rel_path: "chatx/docs/INTERFACE.md" },
    { rel_path: "chatx/docs/INVENTORY.md" },
    { rel_path: "core/docs/AGENTS.md" },
    { rel_path: "core/docs/INTERFACE.md" },
    { rel_path: "core/docs/INVENTORY.md" },
    { rel_path: "tasks/lib/python/mxy/tasks/A.py" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/B.js" },
    { rel_path: "core/lib/javascript/mxy/core/C.js" },
  ];
  const packed = SprintPackPruner.buildContinuationPackFiles({
    plan: { target_projects: ["tasks", "chatx", "core"] },
    remainingManifest: {
      batches: [
        {
          id: "B1",
          expected_files: [
            "tasks/lib/python/mxy/tasks/A.py",
            "chatx/lib/javascript/mxy/chatx/B.js",
            "core/lib/javascript/mxy/core/C.js",
          ],
        },
      ],
    },
    workspaceFiles: unmeasuredWs,
  });
  assert.equal(packed.includes("tasks/docs/INTERFACE.md"), true);
  assert.equal(packed.includes("chatx/docs/INTERFACE.md"), true);
  assert.equal(packed.includes("core/docs/INTERFACE.md"), false);
  assert.equal(packed.includes("tasks/docs/INVENTORY.md"), false);
  assert.equal(packed.includes("chatx/docs/INVENTORY.md"), false);
  const estTotal = packed.reduce((acc, f) => acc + SprintPackPruner.estimateFallbackBytes(f), 0);
  assert.ok(estTotal <= SprintPackPruner.CONTINUATION_PACK_CAP_BYTES);
});

test("test_buildContinuationPackFiles_context", () => {
  const ws = [
    { rel_path: "AGENTS.md", bytes: 24000 },
    { rel_path: "config/prompts/profiles/gemini_web.md", bytes: 4000 },
    { rel_path: "config/model_tiers.json", bytes: 4000 },
    { rel_path: "chatx/docs/AGENTS.md", bytes: 5000 },
    { rel_path: "chatx/docs/DESIGN.md", bytes: 18000 },
    { rel_path: "chatx/docs/INTERFACE.md", bytes: 165000 },
    { rel_path: "chatx/lib/javascript/mxy/chatx/Active.js", bytes: 20000 },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestActive.js", bytes: 45000 },
    { rel_path: "hcip/data/huge_optional.md", bytes: 220000 },
  ];
  const plan = {
    sprint_id: "HM43",
    target_projects: ["chatx"],
    context_files: ["config/model_tiers.json", "chatx/docs/DESIGN.md"],
    currentBatchIndex: 0,
    batches: [{ id: "B3", expected_files: ["chatx/lib/javascript/mxy/chatx/Active.js"] }],
  };
  const remainingManifest = {
    ...plan,
    context_files: ["config/model_tiers.json"],
  };
  const kept = SprintPackPruner.buildContinuationPackFiles({
    plan,
    remainingManifest,
    workspaceFiles: ws,
  });
  assert.equal(kept.includes("config/model_tiers.json"), true);
  assert.equal(kept.includes("chatx/docs/DESIGN.md"), true);
  assert.equal(kept.includes("chatx/lib/javascript/mxy/chatx/Active.js"), true);
  const byRel = new Map(ws.map((w) => [w.rel_path, w.bytes]));
  const totalBytes = kept.reduce((acc, f) => acc + (byRel.get(f) || 0), 0);
  assert.ok(totalBytes <= SprintPackPruner.CONTINUATION_PACK_CAP_BYTES);

  const overCap = SprintPackPruner.buildContinuationPackFiles({
    plan: { ...plan, context_files: ["config/model_tiers.json", "hcip/data/huge_optional.md"] },
    remainingManifest: { ...remainingManifest, context_files: [] },
    workspaceFiles: ws,
  });
  assert.equal(overCap.includes("config/model_tiers.json"), true);
  assert.equal(overCap.includes("hcip/data/huge_optional.md"), false);
});

test("test_trimPackFilesForGuard_context", () => {
  const packData = {
    total_pack_bytes: 270000,
    over_continuation_cap: true,
    constituent_bytes: {
      "AGENTS.md": 24000,
      "config/prompts/profiles/gemini_web.md": 4000,
      "chatx/docs/AGENTS.md": 4000,
      "chatx/lib/javascript/mxy/chatx/Active.js": 12000,
      "config/model_tiers.json": 4000,
      "chatx/docs/DESIGN.md": 16000,
      "chatx/docs/INTERFACE.md": 150000,
      "chatx/docs/INVENTORY.md": 36000,
      "hcip/data/undeclared_bulk.md": 20000,
    },
  };
  const res = SprintPackPruner.trimPackFilesForGuard(
    Object.keys(packData.constituent_bytes),
    packData,
    {
      targetBytes: SprintPackPruner.CONTINUATION_PACK_CAP_BYTES,
      activeBatchFiles: ["chatx/lib/javascript/mxy/chatx/Active.js"],
      contextFiles: ["config/model_tiers.json", "chatx/docs/DESIGN.md"],
    }
  );
  assert.equal(res.trimmed, true);
  assert.equal(res.files.includes("config/model_tiers.json"), true);
  assert.equal(res.files.includes("chatx/docs/DESIGN.md"), true);
  assert.equal(res.files.includes("hcip/data/undeclared_bulk.md"), false);
  assert.equal(res.files.includes("chatx/docs/INVENTORY.md"), false);
  assert.ok(res.estimatedBytes <= SprintPackPruner.CONTINUATION_PACK_CAP_BYTES);
});
