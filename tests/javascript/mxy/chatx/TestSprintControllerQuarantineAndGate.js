import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { ProbeCardController } from "../../../../lib/javascript/mxy/chatx/ProbeCardController.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import {
  F5,
  unwrapCaptureFenceForMockBridge,
  makeTurnFromRawBlock,
  createScriptedHarness,
} from "./SprintControllerTestHarness.js";

test("test_flow_quarantineEscalationProbeAndHalt", async () => {
  const manifest = {
    sprint_id: "repair-sprint",
    title: "Repair & Probe Sprint",
    target_projects: ["chatx"],
    batches: [
      {
        id: "1A",
        title: "Widget",
        gear: "MED",
        expected_files: ["chatx/lib/Widget.js", "chatx/tests/TestWidget.js"],
        run_tests: true,
        prompt: "Build Widget.",
      },
    ],
  };

  const ingestCalls = [];
  let testAttemptCounter = 0;

  const harness = createScriptedHarness(async (_msg, nextTurnNum, sendIdx) => {
    if (sendIdx === 1) {
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          "[FILE:chatx/lib/Widget.js]\nexport broken\n[/FILE:chatx/lib/Widget.js]\n[FILE:chatx/tests/TestWidget.js]\n// ok\n[/FILE:chatx/tests/TestWidget.js]"
        ),
      };
    }
    if (sendIdx === 2) {
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          "[FILE:chatx/lib/Widget.js]\nexport class Widget {}\n[/FILE:chatx/lib/Widget.js]"
        ),
      };
    }
    if (sendIdx === 3) {
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          "[FILE:chatx/lib/Widget.js]\nexport class Widget { v = 1; }\n[/FILE:chatx/lib/Widget.js]"
        ),
      };
    }
    if (sendIdx === 4) {
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          "[PROBE]\ncmd: git status -sb\n[/PROBE]"
        ),
      };
    }
    if (sendIdx === 5) {
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          '[PROBE]\ncmd: python3 -c "print(42)"\n[/PROBE]'
        ),
      };
    }
    return {
      turn: makeTurnFromRawBlock(
        nextTurnNum,
        "[FILE:chatx/lib/Widget.js]\nexport class Widget { v = 42; }\n[/FILE:chatx/lib/Widget.js]"
      ),
    };
  });

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async ingestCapture(rawText, opts) {
      ingestCalls.push({ rawText, opts });
      if (ingestCalls.length === 1) {
        return {
          ok: false,
          status: 400,
          data: {
            quarantined: true,
            quarantine: {
              files_dir: "tasks/data/.quarantine/files",
              file_count: 2,
              error_count: 1,
            },
            errors: [{ rel_path: "chatx/lib/Widget.js", line: 1, message: "SyntaxError" }],
            error: "1. chatx/lib/Widget.js (line 1): SyntaxError",
          },
        };
      }
      if (ingestCalls.length === 2) {
        assert.equal(opts.mergeQuarantine, true);
        return {
          ok: true,
          status: 200,
          data: {
            promoted_from_quarantine: true,
            counts: { FILE: 2 },
            written_files: ["chatx/lib/Widget.js", "chatx/tests/TestWidget.js"],
            updated_sha12: {
              "chatx/lib/Widget.js": "sha_w1",
              "chatx/tests/TestWidget.js": "sha_tw1",
            },
            has_incomplete_parts: false,
            pending_parts: [],
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          counts: { FILE: 1 },
          written_files: ["chatx/lib/Widget.js"],
          updated_sha12: { "chatx/lib/Widget.js": "sha_w_fixed" },
          has_incomplete_parts: false,
          pending_parts: [],
        },
      };
    },
    async runTests(opts) {
      if (opts.allProjects) {
        return {
          ok: true,
          status: 200,
          data: { test_result: { ran: true, ok: true, projects: ["chatx"] } },
        };
      }
      testAttemptCounter++;
      if (testAttemptCounter <= 2) {
        return {
          ok: true,
          status: 200,
          data: {
            test_result: {
              ran: true,
              ok: false,
              projects: ["chatx"],
              failed_projects: ["chatx"],
              meta: { failed_projects: ["chatx"], summary: "FAIL: 0/1 (gemx)" },
              output: "not ok 1 - TestWidget\nAssertionError: 1 !== 42\n",
            },
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: { test_result: { ran: true, ok: true, projects: ["chatx"] } },
      };
    },
    async runProbe(rawText, opts) {
      if (rawText.includes("python3 -c") && !opts.allowNonAllowlist) {
        return {
          ok: false,
          status: 422,
          data: {
            requires_interaction: true,
            overall_tier: "APPROVAL_REQUIRED",
            parsed: {
              steps: [
                { index: 1, kind: "CMD", raw: 'python3 -c "print(42)"', tier: "APPROVAL_REQUIRED" },
              ],
            },
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          sandbox_mode: "macos-seatbelt-ro",
          results: [{ index: 1, kind: "CMD", returncode: 0, duration_ms: 9 }],
          formatted_reply: `[HIGH]\n### \`[PROBE]\` Execution Results (round: \`${opts.probeRound}/${opts.maxRounds}\`)`,
        },
      };
    },
  };

  const injector = new PromptAttachmentInjector({ bridge, sessionStore: null });
  const probeController = new ProbeCardController({ bridge, injector, sessionStore: null });

  const ctrl = new SprintController({
    bridge,
    injector,
    probeController,
    maxTestRepairAttempts: 3,
    maxProbeSubturns: 3,
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    sleepFn: async () => {},
  });

  await ctrl.startSprintFromManifest(manifest);

  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_PROBE_GATE);
  assert.equal(harness.sentMessages[1].gear, "MED");
  assert.equal(harness.sentMessages[2].gear, "MED");
  assert.equal(harness.sentMessages[2].fileSpecs[0].safeName, "last_test_output_1A_try1.txt");
  assert.equal(harness.sentMessages[3].gear, "HIGH");
  assert.equal(harness.sentMessages[3].fileSpecs[0].safeName, "last_test_output_1A_try2.txt");

  const pausedProbeBlock = harness.turns.at(-1).captureBlocks[0];
  const probeOpts = {
    bridgeOnline: true,
    ...ctrl.getInteractiveProbeOptions(pausedProbeBlock),
  };

  const probeRunRes = await probeController.runInteractiveProbe(
    pausedProbeBlock,
    harness.turns,
    probeOpts
  );
  assert.equal(probeRunRes.ok, true);
  assert.equal(probeRunRes.sent, true);

  if (ctrl._activeLoopPromise) {
    await ctrl._activeLoopPromise;
  }
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.deepEqual(ctrl.getRemainingBatches(), []);

  const always400Harness = createScriptedHarness(async (_m, tNum) => ({
    turn: makeTurnFromRawBlock(tNum, "[FILE:chatx/lib/Bad.js]\nbad(\n[/FILE:chatx/lib/Bad.js]"),
  }));
  const ctrlHalt = new SprintController({
    bridge: {
      async getPrompts() {
        return { ok: true, data: { prompts: {} } };
      },
      async ingestCapture() {
        return {
          ok: false,
          status: 400,
          data: {
            quarantined: true,
            quarantine: { files_dir: "tasks/data/.quarantine/files" },
            error: "SyntaxError",
          },
        };
      },
    },
    injector: new PromptAttachmentInjector({ sessionStore: null }),
    runtimeMessenger: always400Harness.runtimeMessenger,
    sessionStore: null,
    getTurns: () => always400Harness.turns,
    getLedger: always400Harness.getLedger,
    sleepFn: async () => {},
  });
  await ctrlHalt.startSprintFromManifest({
    sprint_id: "halt-s",
    title: "Halt Check",
    target_projects: ["chatx"],
    batches: [
      { id: "1", title: "Bad", gear: "MED", expected_files: ["chatx/lib/Bad.js"], prompt: "Go" },
    ],
  });
  assert.equal(ctrlHalt.state.status, SprintController.STATUS.HALTED_MAX_DEBUG);
  assert.equal(always400Harness.sentMessages.length, 4);
});

test("test_flow_contextGateLeaseAndFallbackHandoff", async () => {
  const manifest = {
    sprint_id: "ctx-gate-sprint",
    title: "Context Gate Sprint",
    target_projects: ["core", "chatx", "config"],
    batches: [
      {
        id: "1",
        title: "Batch 1",
        gear: "MED",
        expected_files: ["core/lib/A.js"],
        run_tests: true,
        prompt: "Build A.",
      },
      {
        id: "2",
        title: "Batch 2",
        gear: "MED",
        expected_files: ["chatx/lib/B.js"],
        run_tests: true,
        prompt: "Build B.",
      },
      {
        id: "3",
        title: "Batch 3",
        gear: "HIGH",
        expected_files: ["config/prompts/new_uncreated_prompt.md", "chatx/lib/C.js"],
        run_tests: true,
        prompt: "Build C and new prompt.",
      },
    ],
  };

  const packCalls = [];
  let handoffMsg = null;

  const harness = createScriptedHarness(
    async (_msg, nextTurnNum, sendIdx) => {
      if (sendIdx === 1) {
        return {
          turn: makeTurnFromRawBlock(
            nextTurnNum,
            "[FILE:core/lib/A.js]\nexport const A = 1;\n[/FILE:core/lib/A.js]"
          ),
          ledgerPatch: { effectiveContextTokens: 762000, band: "YELLOW" },
        };
      }
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          "[FILE:chatx/lib/B.js]\nexport const B = 2;\n[/FILE:chatx/lib/B.js]"
        ),
        ledgerPatch: { effectiveContextTokens: 795000, band: "YELLOW" },
      };
    },
    {
      onHandoff: async (msg) => {
        handoffMsg = msg;
        return {
          ok: true,
          sent: true,
          statusCode: GemxConfig.PICKER_STATUS.VERIFIED,
          quotaDowngraded: false,
          tabId: 888,
        };
      },
    }
  );

  const wsInventory = [
    { rel_path: "AGENTS.md", name: "AGENTS.md" },
    { rel_path: "config/prompts/profiles/gemini_web.md", name: "gemini_web.md" },
    { rel_path: "WORKSPACE_INTERFACE.md", name: "WORKSPACE_INTERFACE.md" },
    { rel_path: "WORKSPACE_INVENTORY.md", name: "WORKSPACE_INVENTORY.md" },
    { rel_path: "hcip/data/meta_operations_manual.md", name: "meta_operations_manual.md" },
    { rel_path: "core/docs/AGENTS.md", name: "AGENTS.md" },
    { rel_path: "chatx/docs/AGENTS.md", name: "AGENTS.md" },
    { rel_path: "core/core_bundle_all.txt", name: "core_bundle_all.txt" },
    { rel_path: "chatx/chatx_bundle_all.txt", name: "chatx_bundle_all.txt" },
    { rel_path: "config/prompts/sprint_plan.md", name: "sprint_plan.md" },
    {
      rel_path: "config/prompts/snippets/mode_b_capture_rules.md",
      name: "mode_b_capture_rules.md",
    },
  ];

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async listWorkspaceFiles() {
      return { ok: true, data: { files: wsInventory } };
    },
    async ingestCapture(rawText) {
      const unwrapped = unwrapCaptureFenceForMockBridge(rawText);
      const meta = GemxConfig.inspectCapturePayload(unwrapped);
      return {
        ok: true,
        status: 200,
        data: {
          counts: { FILE: meta.filePaths.length },
          written_files: meta.filePaths,
          updated_sha12: {},
          has_incomplete_parts: false,
          pending_parts: [],
        },
      };
    },
    async runTests() {
      return {
        ok: true,
        status: 200,
        data: { test_result: { ran: true, ok: true, projects: ["core", "chatx"] } },
      };
    },
    async packFiles(opts) {
      packCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          packed: true,
          file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# PACK\n" }],
        },
      };
    },
  };

  const ctrl = new SprintController({
    bridge,
    injector: new PromptAttachmentInjector({ bridge, sessionStore: null }),
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    getWorkspaceFiles: () => wsInventory,
    sleepFn: async () => {},
  });

  await ctrl.startSprintFromManifest(manifest);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(ctrl.getCurrentBatch().id, "2");
  assert.equal(harness.sentMessages.length, 1);
  assert.equal(packCalls.length, 0);

  await ctrl.proceedOneMoreTurnHere();
  assert.equal(ctrl.state.singleTurnContextLease, false);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(ctrl.getCurrentBatch().id, "3");
  assert.equal(harness.sentMessages.length, 2);
  assert.equal(packCalls.length, 0);

  const blockedAtWall = await ctrl.proceedOneMoreTurnHere();
  assert.equal(blockedAtWall, false);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(harness.sentMessages.length, 2);

  const handoffRes = await ctrl.spawnFreshChatAndContinue();
  assert.equal(handoffRes.ok, true);
  assert.equal(handoffRes.tabId, 888);
  assert.equal(ctrl.state.status, SprintController.STATUS.HANDOFF_DONE);
  assert.equal(packCalls.length, 1);
  assert.equal(packCalls[0].files.includes("@bundle_all:config"), false);
  assert.equal(packCalls[0].files.includes("config/prompts/new_uncreated_prompt.md"), false);
  assert.equal(packCalls[0].files.includes("hcip/data/meta_operations_manual.md"), false);
  assert.ok(packCalls[0].files.includes("AGENTS.md"));
  assert.ok(packCalls[0].files.includes("config/prompts/profiles/gemini_web.md"));
  assert.ok(packCalls[0].files.includes("WORKSPACE_INTERFACE.md"));
  assert.ok(packCalls[0].files.includes("core/docs/AGENTS.md"));
  assert.ok(packCalls[0].files.includes("chatx/docs/AGENTS.md"));
  assert.ok(packCalls[0].files.includes("@bundle_all:core"));
  assert.ok(packCalls[0].files.includes("@bundle_all:chatx"));
  assert.ok(packCalls[0].files.includes("config/prompts/sprint_plan.md"));

  assert.ok(handoffMsg);
  assert.equal(handoffMsg.gear, "HIGH");
  assert.match(handoffMsg.prompt, /^\[HIGH\]/);
  assert.match(handoffMsg.prompt, /EXECUTE BATCH 3: Batch 3/);
  assert.deepEqual(handoffMsg.seedSprintState.completedBatchIds, ["1", "2"]);
  assert.deepEqual(
    handoffMsg.seedSprintState.plan.batches.map((b) => b.id),
    ["3"]
  );
  assert.ok(
    handoffMsg.seedSprintState.plan.authorizedControlPlaneFiles.includes("core/lib/A.js")
  );
});

test("test_flow_intraBatchPartGateAndOuterFence", async () => {
  const manifest = {
    sprint_id: "intra-batch-lease",
    title: "Intra-Batch Lease Guard",
    target_projects: ["chatx"],
    batches: [
      {
        id: "1",
        title: "Chunked View",
        gear: "MED",
        expected_files: ["chatx/lib/BigView.js"],
        run_tests: true,
        prompt: "Build BigView.",
      },
      {
        id: "2",
        title: "Followup",
        gear: "MED",
        expected_files: ["chatx/lib/Next.js"],
        run_tests: true,
        prompt: "Build Next.",
      },
    ],
  };

  const seenIngestTexts = [];
  const harness = createScriptedHarness(
    async (_msg, nextTurnNum, sendIdx) => {
      if (sendIdx === 1) {
        const fencedPart1 = [
          `${F5}text`,
          "[FILE:chatx/lib/BigView.js PART=1/2]",
          "export class BigView {",
          "[/FILE:chatx/lib/BigView.js]",
          F5,
        ].join("\n");
        return {
          turn: makeTurnFromRawBlock(nextTurnNum, fencedPart1),
          ledgerPatch: { effectiveContextTokens: 768000, band: "YELLOW" },
        };
      }
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          "[FILE:chatx/lib/BigView.js PART=2/2]\n}\n[/FILE:chatx/lib/BigView.js]"
        ),
        ledgerPatch: { effectiveContextTokens: 774000, band: "YELLOW" },
      };
    },
    { initialLedger: { effectiveContextTokens: 760000, band: "YELLOW" } }
  );

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async ingestCapture(rawText) {
      seenIngestTexts.push(rawText);
      const unwrapped = unwrapCaptureFenceForMockBridge(rawText);
      assert.equal(unwrapped.startsWith(F5), false, "Must never double-wrap outer 5-tick fence");
      const meta = GemxConfig.inspectCapturePayload(unwrapped);
      if (meta.hasIncompletePart) {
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
                rel_path: "chatx/lib/BigView.js",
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
          counts: { FILE: 1 },
          written_files: ["chatx/lib/BigView.js"],
          updated_sha12: {},
          has_incomplete_parts: false,
          pending_parts: [],
        },
      };
    },
    async runTests() {
      return {
        ok: true,
        status: 200,
        data: { test_result: { ran: true, ok: true, projects: ["chatx"] } },
      };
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

  await ctrl.startSprintFromManifest(manifest);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(harness.sentMessages.length, 0);

  await ctrl.proceedOneMoreTurnHere();
  assert.equal(harness.sentMessages.length, 1);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(ctrl.state.pendingOutbound.outboundKind, "part_continue");

  await ctrl.proceedOneMoreTurnHere();
  assert.equal(harness.sentMessages.length, 2);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.equal(ctrl.getCurrentBatch().id, "2");
});
