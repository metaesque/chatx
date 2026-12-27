import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintHydrationSlicePlanner } from "../../../../lib/javascript/mxy/chatx/SprintHydrationSlicePlanner.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_isUnconditionalConfigPath_cases", () => {
  assert.equal(SprintHydrationSlicePlanner.isUnconditionalConfigPath(".gitignore"), true);
  assert.equal(SprintHydrationSlicePlanner.isUnconditionalConfigPath(".Makefile.inherit"), true);
  assert.equal(SprintHydrationSlicePlanner.isUnconditionalConfigPath("project.json"), true);
  assert.equal(SprintHydrationSlicePlanner.isUnconditionalConfigPath("tasks/project.json"), true);
  assert.equal(SprintHydrationSlicePlanner.isUnconditionalConfigPath("chatx/project.json"), true);
  assert.equal(SprintHydrationSlicePlanner.isUnconditionalConfigPath("tasks/lib/Mod.py"), false);
  assert.equal(SprintHydrationSlicePlanner.isUnconditionalConfigPath("../.gitignore"), false);
});

test("test_extractAstSymbolsFromSource_pyAndJs", () => {
  const pySrc = [
    "import os",
    "from pathlib import Path",
    "",
    "TOP_LIMIT = 42",
    "",
    "class Worker:",
    "    MAX_RETRIES = 3",
    "    def runStep(self):",
    "        return 1",
    "    async def _pollLoop(self):",
    "        return 2",
  ].join("\n");
  assert.deepEqual(
    SprintHydrationSlicePlanner.extractAstSymbolsFromSource("tasks/lib/Worker.py", pySrc),
    ["__imports__", "TOP_LIMIT", "Worker", "Worker.MAX_RETRIES", "Worker.runStep", "Worker._pollLoop"]
  );

  const jsSrc = [
    "import { GemxConfig } from './GemxConfig.js';",
    "export const DEFAULT_CAP = 64;",
    "export class Controller {",
    "  static MAX_TURNS = 3;",
    "  handleTurn() { return 1; }",
    "  async _stageRetry() { return 2; }",
    "}",
    "test('handles neon default', () => {});",
  ].join("\n");
  assert.deepEqual(
    SprintHydrationSlicePlanner.extractAstSymbolsFromSource("chatx/lib/Controller.js", jsSrc),
    ["__imports__", "DEFAULT_CAP", "Controller", "Controller.MAX_TURNS", "Controller.handleTurn", "Controller._stageRetry", "test('handles neon default')"]
  );
});

test("test_selectMonolithSliceSpecs_over60kb", () => {
  const rel = "chatx/lib/javascript/mxy/chatx/BigController.js";
  const batch = {
    id: "b5",
    expected_files: [rel],
    prompt: "Update MAX_TURNS and _stageRetry in BigController.js without touching render.",
  };
  const boilerplatePrompt = [
    "[MED]",
    "### BATCH b5 IMPLEMENTATION INSTRUCTIONS:",
    batch.prompt,
    "",
    "### PRE-BATCH MECHANICAL CONTRACT (AUTO-VERIFIED BY HODO-SERVE):",
    "- patch symbols: __imports__, BigController, BigController.MAX_TURNS, BigController.unrelatedMethod, BigController._stageRetry",
    "",
    "### MANDATORY EMISSION & DYNAMIC-SPLIT RULES:",
    "1. Do not match unrelatedMethod from contract boilerplate.",
  ].join("\n");

  const specs = SprintHydrationSlicePlanner.selectMonolithSliceSpecs([rel], {
    batch,
    promptText: boilerplatePrompt,
    preflightFiles: [
      {
        rel_path: rel,
        patchable_symbols: [
          "BigController",
          "BigController.MAX_TURNS",
          "BigController.unrelatedMethod",
          "BigController._stageRetry",
        ],
      },
    ],
  });
  assert.deepEqual(specs, [
    `${rel}#__imports__`,
    `${rel}#BigController.MAX_TURNS`,
    `${rel}#BigController._stageRetry`,
  ]);

  const noPreflightSpecs = SprintHydrationSlicePlanner.selectMonolithSliceSpecs([rel], {
    batch,
    promptText: "",
    preflightFiles: [],
  });
  assert.equal(noPreflightSpecs[0], `${rel}#__imports__`);
  assert.equal(noPreflightSpecs.includes(`${rel}#BigController.MAX_TURNS`), true);
  assert.equal(noPreflightSpecs.includes(`${rel}#BigController._stageRetry`), true);
});

test("test_selectMonolithSliceSpecs_monolith", () => {
  const rel = "chatx/tests/javascript/mxy/chatx/TestBigMonolith.js";
  const batch = {
    id: "b2",
    title: "Fix HelperFn and test('syncs neon default')",
    expected_files: [rel],
    prompt: "Update BigClass.firstMethod and BigClass.secondMethod in TestBigMonolith.js.",
  };
  const serverSpecs = SprintHydrationSlicePlanner.selectMonolithSliceSpecs([rel], {
    batch,
    preflightData: {
      monolith_slice_specs: [
        `${rel}#__imports__`,
        `${rel}#BigClass.firstMethod`,
        `${rel}#test('syncs neon default')`,
        `${rel}#BigClass.secondMethod`,
      ],
      monolith_slices: [
        { spec: `${rel}#BigClass.firstMethod`, bytes: 14 * 1024 },
        { spec: `${rel}#test('syncs neon default')`, bytes: 8 * 1024 },
        { spec: `${rel}#BigClass.secondMethod`, bytes: 10 * 1024 },
      ],
    },
    maxSliceBytes: 24 * 1024,
  });
  assert.deepEqual(serverSpecs, [
    `${rel}#__imports__`,
    `${rel}#BigClass.firstMethod`,
    `${rel}#test('syncs neon default')`,
  ]);

  const localSpecs = SprintHydrationSlicePlanner.selectMonolithSliceSpecs([rel], {
    batch,
    preflightFiles: [
      {
        rel_path: rel,
        lines: 820,
        patchable_symbols: ["__imports__", "BigClass", "BigClass.firstMethod", "HelperFn", "test('syncs neon default')", "unusedFn"],
      },
    ],
  });
  assert.deepEqual(localSpecs, [
    `${rel}#__imports__`,
    `${rel}#BigClass.firstMethod`,
    `${rel}#HelperFn`,
    `${rel}#test('syncs neon default')`,
  ]);
});

test("test_shouldPreferSliceHydration_lines", () => {
  const rel = "tasks/lib/python/mxy/tasks/SmallBytesBigLines.py";
  assert.equal(
    SprintHydrationSlicePlanner.shouldPreferSliceHydration(rel, 28 * 1024, { lines: 760 }),
    true
  );
  assert.equal(
    SprintHydrationSlicePlanner.shouldPreferSliceHydration(rel, 28 * 1024, { lines: 420 }),
    false
  );
});

test("test_collectReadOnlyPromptFiles_cap", () => {
  const disk = [
    ["tasks/lib/python/mxy/tasks/ExtractSrc.py", 24 * 1024],
    ["tasks/data/fixture_extra.json", 20 * 1024],
    ["tasks/lib/python/mxy/tasks/InKv.py", 2 * 1024],
    ["tasks/lib/python/mxy/tasks/TargetOut.py", 2 * 1024],
  ];
  const existingOnDiskLow = new Set(disk.map(([r]) => r.toLowerCase()));
  const canonicalByLow = new Map(disk.map(([r]) => [r.toLowerCase(), r]));
  const bytesByLow = new Map(disk.map(([r, b]) => [r.toLowerCase(), b]));
  const batch = {
    id: "b2",
    expected_files: ["tasks/lib/python/mxy/tasks/TargetOut.py"],
    prompt:
      "Extract from tasks/lib/python/mxy/tasks/ExtractSrc.py. Also check tasks/data/fixture_extra.json, tasks/lib/python/mxy/tasks/InKv.py, and tasks/lib/python/mxy/tasks/Missing.py.",
  };

  const localRes = SprintHydrationSlicePlanner.collectReadOnlyPromptFiles(batch, {
    existingOnDiskLow,
    canonicalByLow,
    bytesByLow,
    attachedLow: new Set(["tasks/lib/python/mxy/tasks/inkv.py"]),
    maxBytes: 40 * 1024,
  });
  assert.deepEqual(localRes, ["tasks/lib/python/mxy/tasks/ExtractSrc.py"]);

  const srvRes = SprintHydrationSlicePlanner.collectReadOnlyPromptFiles(batch, {
    preflightData: {
      readonly_input_files: ["tasks/data/server_only_fixture.json"],
      readonly_input_entries: [{ rel_path: "tasks/data/server_only_fixture.json", bytes: 4 * 1024 }],
    },
    existingOnDiskLow: new Set(),
    attachedLow: new Set(),
    maxBytes: 40 * 1024,
  });
  assert.deepEqual(srvRes, ["tasks/data/server_only_fixture.json"]);
});

test("test_discoverImportedHarnessFiles_jsAndPy", () => {
  const sep = "=".repeat(56);
  const packedJs = [
    sep,
    "FILE: chatx/tests/javascript/mxy/chatx/TestGemxHudViewGuardAndCards.js (120 lines, 4,200 bytes)",
    sep,
    'import test from "node:test";',
    'import { createHudHarness } from "./GemxHudViewTestHarness.js";',
    'import { SAMPLE_DOM } from "../fixtures/HudDomFixture.js";',
    'import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";',
    sep,
    "FILE: tasks/tests/python/mxy/tasks/TestBridgeRoutes.py (90 lines, 3,100 bytes)",
    sep,
    "from .BridgeRouteTestHarness import BridgeRouteTestHarness",
    "from mxy.tasks.MockPayloadFixture import MockPayloadFixture",
  ].join("\n");

  const diskRels = [
    "chatx/tests/javascript/mxy/chatx/GemxHudViewTestHarness.js",
    "chatx/tests/javascript/mxy/fixtures/HudDomFixture.js",
    "chatx/lib/javascript/mxy/chatx/GemxConfig.js",
    "tasks/tests/python/mxy/tasks/BridgeRouteTestHarness.py",
    "tasks/tests/python/mxy/tasks/MockPayloadFixture.py",
  ];
  const existingOnDiskLow = new Set(diskRels.map((r) => r.toLowerCase()));
  const canonicalByLow = new Map(diskRels.map((r) => [r.toLowerCase(), r]));
  const bytesByLow = new Map(diskRels.map((r) => [r.toLowerCase(), 4096]));

  const found = SprintHydrationSlicePlanner.discoverImportedHarnessFiles({
    fileSpecs: [{ name: "pack.txt", packed: true, content: packedJs }],
    existingOnDiskLow,
    bytesByLow,
    canonicalByLow,
    attachedLow: new Set(),
  });
  assert.deepEqual(found, [
    "chatx/tests/javascript/mxy/chatx/GemxHudViewTestHarness.js",
    "chatx/tests/javascript/mxy/fixtures/HudDomFixture.js",
    "tasks/tests/python/mxy/tasks/BridgeRouteTestHarness.py",
    "tasks/tests/python/mxy/tasks/MockPayloadFixture.py",
  ]);
});

test("test_collectAllNewPromptRefs_verbatim", () => {
  const diskRels = [
    "tasks/lib/python/mxy/tasks/BridgeBatchPreflightInspector.py",
    "chatx/lib/javascript/mxy/chatx/SprintBatchHydrator.js",
    "chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js",
  ];
  const existingOnDiskLow = new Set(diskRels.map((r) => r.toLowerCase()));
  const canonicalByLow = new Map(diskRels.map((r) => [r.toLowerCase(), r]));

  const allNewBatch = {
    id: "b3",
    expected_files: [
      "chatx/lib/javascript/mxy/chatx/NewCollaborator.js",
      "chatx/tests/javascript/mxy/chatx/TestNewCollaborator.js",
    ],
    prompt:
      "Extract logic from SprintBatchHydrator.js and tasks/lib/python/mxy/tasks/BridgeBatchPreflightInspector.py.",
  };
  const refs = SprintHydrationSlicePlanner.collectAllNewPromptReferencedFiles(allNewBatch, {
    existingOnDiskLow,
    canonicalByLow,
    targetProjects: ["chatx", "tasks"],
  });
  assert.deepEqual(refs, [
    "tasks/lib/python/mxy/tasks/BridgeBatchPreflightInspector.py",
    "chatx/lib/javascript/mxy/chatx/SprintBatchHydrator.js",
  ]);

  const mixedBatch = {
    id: "b4",
    expected_files: [
      "chatx/lib/javascript/mxy/chatx/SprintBatchHydrator.js",
      "chatx/lib/javascript/mxy/chatx/NewCollaborator.js",
    ],
    prompt: "Extract from BridgeBatchPreflightInspector.py.",
  };
  assert.deepEqual(
    SprintHydrationSlicePlanner.collectAllNewPromptReferencedFiles(mixedBatch, {
      existingOnDiskLow,
      canonicalByLow,
    }),
    []
  );
});

test("test_selectMonolithSliceSpecs_jsdoc", () => {
  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintHydrationSlicePlanner.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintHydrationSlicePlanner.js"),
    []
  );
});
