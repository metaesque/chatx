import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { ProbeCardController } from "../../../../lib/javascript/mxy/chatx/ProbeCardController.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import {
  MemSessionStorage,
  unwrapCaptureFenceForMockBridge,
  makeTurnFromRawBlock,
  createScriptedHarness,
} from "./SprintControllerTestHarness.js";

test("test_flow_quotaOverride422AndStreamAbort", async () => {
  const store = new MemSessionStorage();
  let throttleFirstSend = true;
  let quotaToastCallbacks = null;
  let blockFirstIngest422 = true;

  const harness = createScriptedHarness(
    async (_msg, nextTurnNum, sendIdx) => {
      if (sendIdx === 2) {
        return {
          turn: makeTurnFromRawBlock(nextTurnNum, "", {
            rawVisibleText: "An error occurred",
            preCodeProse: "Key root-cause design note before stream cutoff. Audited Makefile targets, verified high-risk 422 gate expectations, and mapped exact atomic patch targets for quota override recovery.",
            hasBottomActionBar: false,
            failureVerdict: {
              isFailed: true,
              reasonCode: "EXPLICIT_ERROR",
              reasonLabel: 'Stream error ("An error occurred")',
              snapshot: { preCodeProse: "Key root-cause design note before stream cutoff. Audited Makefile targets, verified high-risk 422 gate expectations, and mapped exact atomic patch targets for quota override recovery." },
            },
          }),
          hasBottomActionBar: false,
        };
      }
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          "[FILE:Makefile]\nall:\n[/FILE:Makefile]"
        ),
      };
    },
    {
      sessionStore: store,
      initialPath: "/app/chat_q",
      onStageAndSend: async () => {
        if (throttleFirstSend) {
          throttleFirstSend = false;
          return {
            ok: false,
            sent: false,
            statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED,
            quotaDowngraded: true,
            activeSummary: "2.5 Flash-Lite",
            error: "Quota wall active",
          };
        }
        return null;
      },
      onTriggerSend: async (_msg, turns, setPolls) => {
        const nextTurnNum = turns.length + 1;
        turns.push(
          makeTurnFromRawBlock(nextTurnNum, "", {
            rawVisibleText: "An error occurred",
            preCodeProse: "Key root-cause design note before stream cutoff. Audited Makefile targets, verified high-risk 422 gate expectations, and mapped exact atomic patch targets for quota override recovery.",
            hasBottomActionBar: false,
            failureVerdict: {
              isFailed: true,
              reasonCode: "EXPLICIT_ERROR",
              reasonLabel: 'Stream error ("An error occurred")',
              snapshot: { preCodeProse: "Key root-cause design note before stream cutoff. Audited Makefile targets, verified high-risk 422 gate expectations, and mapped exact atomic patch targets for quota override recovery." },
            },
          })
        );
        const noBarTick = {
          pageState: "IDLE",
          userCount: nextTurnNum,
          modelCount: nextTurnNum,
          hasNewUserTurn: true,
          hasNewModelTurn: true,
          stopVisible: false,
          thinkingActive: false,
          hasBottomActionBar: false,
          visibleChars: 17,
          thoughtChars: 0,
          activeErrorTexts: [],
          quotaErrorDetected: false,
          hardStopDetected: false,
          inlineErrorDetected: false,
          streamErrorDetected: false,
        };
        setPolls([noBarTick, noBarTick, noBarTick, noBarTick, noBarTick]);
        return { ok: true };
      },
    }
  );

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async ingestCapture() {
      if (blockFirstIngest422) {
        blockFirstIngest422 = false;
        return {
          ok: false,
          status: 422,
          data: {
            high_risk_blocked: true,
            error: "Security gate: contains sudo in Makefile",
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          counts: { FILE: 1 },
          written_files: ["Makefile"],
          updated_sha12: { Makefile: "make_sha_123" },
          has_incomplete_parts: false,
          pending_parts: [],
        },
      };
    },
    async runTests() {
      return {
        ok: true,
        status: 200,
        data: { test_result: { ran: true, ok: true, projects: ["tasks"] } },
      };
    },
  };

  const ctrl = new SprintController({
    bridge,
    injector: new PromptAttachmentInjector({
      bridge,
      sessionStore: store,
      pathScope: "/app/chat_q",
    }),
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: store,
    getPathScope: () => "/app/chat_q",
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    onQuotaThrottled: (opts) => {
      quotaToastCallbacks = opts;
    },
    sleepFn: async () => {},
  });

  await ctrl.startSprintFromManifest({
    sprint_id: "q-sprint",
    title: "Quota & 422 Sprint",
    target_projects: ["tasks"],
    batches: [
      {
        id: "1",
        title: "Makefile",
        gear: "HIGH",
        expected_files: ["Makefile"],
        prompt: "Update Makefile",
      },
    ],
  });
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUOTA);
  assert.ok(quotaToastCallbacks);
  assert.equal(quotaToastCallbacks.statusCode, GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED);
  assert.equal(quotaToastCallbacks.quotaDowngraded, true);

  await quotaToastCallbacks.onSendAnyway();
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_HIGH_RISK);
  assert.match(
    harness.sentMessages[2].prompt,
    /Key root-cause design note before stream cutoff/
  );

  store.setItem(
    "wmcGemxSprintState_v1::/app/chat_reload",
    JSON.stringify({
      ...ctrl.state,
      status: SprintController.STATUS.STREAMING,
    })
  );
  const reloadedCtrl = new SprintController({
    sessionStore: store,
    getPathScope: () => "/app/chat_reload",
  });
  assert.equal(reloadedCtrl.state.status, SprintController.STATUS.PAUSED);

  const lastBlock = harness.turns.at(-1).captureBlocks[0];
  await ctrl.notifyManualBlockResolved(lastBlock, {
    counts: { FILE: 1 },
    written_files: ["Makefile"],
    updated_sha12: { Makefile: "make_sha_123" },
    has_incomplete_parts: false,
    pending_parts: [],
  });
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
});

test("test_startSeedDiscovery_readProbeAndComplete", async () => {
  assert.equal(SprintController.isBusyStatus(SprintController.STATUS.DISCOVERING), true);

  const readRequests = [];
  const probeRequests = [];
  const completeSprintCalls = [];
  const ledgerOps = [];

  const harness = createScriptedHarness(async (_msg, nextTurnNum, sendIdx) => {
    if (sendIdx === 1) {
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          [
            "[READ]",
            "- ./chatx/lib/javascript/mxy/chatx/GemxConfig.js",
            "- Makefile",
            "[/READ]",
            "[PROBE]",
            "cmd: git status -sb",
            "[/PROBE]",
          ].join("\n")
        ),
      };
    }
    if (sendIdx === 2) {
      const manifest = {
        sprint_id: "seed-lifecycle-sprint",
        title: "Seed Lifecycle Sprint",
        target_projects: ["chatx"],
        context_files: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"],
        manual_actions: [
          {
            title: "Reload unpacked GemX extension",
            command: "chrome://extensions",
            note: "Activates new lifecycle controller.",
          },
        ],
        batches: [
          {
            id: "1",
            title: "Build FeatureMod",
            gear: "MED",
            expected_files: ["chatx/lib/FeatureMod.js"],
            run_tests: true,
            prompt: "Implement FeatureMod.js",
          },
        ],
      };
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          `[SPRINT]\n${JSON.stringify(manifest, null, 2)}\n[/SPRINT]`
        ),
      };
    }
    return {
      turn: makeTurnFromRawBlock(
        nextTurnNum,
        [
          "[SPRINT_UPDATE]",
          JSON.stringify({
            append_manual_actions: [
              {
                title: "Refresh workspace bundles",
                command: "python3 tasks/bin/bundle_project.py --all",
              },
            ],
          }),
          "[/SPRINT_UPDATE]",
          "[FILE:chatx/lib/FeatureMod.js]",
          "export const FEATURE_READY = true;",
          "[/FILE:chatx/lib/FeatureMod.js]",
        ].join("\n")
      ),
    };
  });

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async sprintLedger(payload) {
      ledgerOps.push(payload);
      return { ok: true, status: 200, data: { ok: true } };
    },
    async readFiles(opts) {
      readRequests.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          files: [
            {
              rel_path: "chatx/lib/javascript/mxy/chatx/GemxConfig.js",
              exists: true,
              sha256_12: "cfgsha123456",
            },
            { rel_path: "Makefile", exists: true, sha256_12: "mksha1234567" },
          ],
          formatted_reply:
            "### `[READ]` Workspace File Results (2 requested)\n#### `Makefile`\nall:\n",
        },
      };
    },
    async runProbe(rawText, opts) {
      probeRequests.push({ rawText, opts });
      return {
        ok: true,
        status: 200,
        data: {
          formatted_reply:
            "[HIGH]\n### `[PROBE]` Execution Results\n`## main...origin/main`",
        },
      };
    },
    async ingestCapture(rawText) {
      const unwrapped = unwrapCaptureFenceForMockBridge(rawText);
      const meta = GemxConfig.inspectCapturePayload(unwrapped);
      const sprintUpdates = meta.sprintUpdatePayloads.map((s) => JSON.parse(s));
      return {
        ok: true,
        status: 200,
        data: {
          counts: { FILE: meta.filePaths.length, SPRINT_UPDATE: sprintUpdates.length },
          written_files: meta.filePaths,
          updated_sha12: { "chatx/lib/FeatureMod.js": "featsha12345" },
          sprint_updates: sprintUpdates,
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
    async completeSprint(payload) {
      completeSprintCalls.push(payload);
      return {
        ok: true,
        status: 200,
        data: {
          rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md",
          action_count: payload.manualActions.length,
        },
      };
    },
  };

  const injector = new PromptAttachmentInjector({ bridge, sessionStore: null });
  const ctrl = new SprintController({
    bridge,
    injector,
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    sleepFn: async () => {},
  });

  await ctrl.startSeedDiscovery({
    sprint_id: "seed-lifecycle-sprint",
    title: "Seed Lifecycle Sprint",
    target_projects: ["chatx"],
    objective: "Inspect GemxConfig + Makefile and build FeatureMod.",
    autonomy_mode: "yolo",
    max_discovery_turns: 2,
    context_files: ["WORKSPACE_INVENTORY.md"],
    manual_actions: ["Restart hodo-serve daemon"],
  });

  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(ctrl.state.seedManifest, null);
  assert.equal(ctrl.state.baselineModel, "4 Neon");
  assert.equal(ctrl.state.activeModel, "4 Neon");
  assert.deepEqual([harness.sentMessages[0].model, harness.sentMessages[0].gear, harness.sentMessages[0].allowFamilySwitch], ["4 Carbon", "HIGH", true]);
  assert.match(harness.sentMessages[0].prompt, /^\/carbon high\n/);
  assert.deepEqual([harness.sentMessages[1].model, harness.sentMessages[1].gear, harness.sentMessages[1].tier, harness.sentMessages[1].allowFamilySwitch], ["4 Neon", "HIGH", "standard", true]);
  assert.match(harness.sentMessages[1].prompt, /^\/neon high\n/);
  assert.deepEqual([harness.sentMessages[2].model, harness.sentMessages[2].gear, harness.sentMessages[2].tier], ["4 Neon", "MED", "mechanical"]);
  assert.match(harness.sentMessages[2].prompt, /^\/neon med\n/);
  assert.ok(ctrl.state.sprintStartedAtEpoch > 0);
  assert.ok(ctrl.state.batchStartedAtEpoch > 0);
  assert.equal(
    ledgerOps.some((op) => op.op === "register" && op.sprintId === "seed-lifecycle-sprint" && op.manifestTurnNumber === 2 && op.status === "RUNNING"),
    true
  );
  assert.equal(
    ledgerOps.some((op) => op.op === "record_test_result" && op.batchId === "1" && op.passed === true),
    true
  );
  assert.equal(readRequests.length, 1);
  assert.deepEqual(readRequests[0].files, ["chatx/lib/javascript/mxy/chatx/GemxConfig.js", "Makefile"]);
  assert.equal(probeRequests.length, 1);
  assert.match(probeRequests[0].rawText, /cmd: git status -sb/);
  assert.match(harness.sentMessages[1].prompt, /ROUND `1` OF `2` · `1` REMAINING/);
  assert.match(harness.sentMessages[1].prompt, /Workspace File Results/);
  assert.match(harness.sentMessages[1].prompt, /## main\.\.\.origin\/main/);
  assert.deepEqual(ctrl.state.plan.context_files, ["WORKSPACE_INVENTORY.md", "chatx/lib/javascript/mxy/chatx/GemxConfig.js"]);
  assert.equal(completeSprintCalls.length, 1);
  assert.equal(completeSprintCalls[0].sprintId, "seed-lifecycle-sprint");
  assert.equal(completeSprintCalls[0].manualActions.length, 3);
  assert.equal(ctrl.state.completedActionsRelPath, "tasks/data/LAST_SPRINT_ACTIONS.md");
});

test("test_startSeedDiscovery_bounce422AndManual", async () => {
  let probeCallCount = 0;
  const ledgerOps = [];

  const harness = createScriptedHarness(async (_msg, nextTurnNum, sendIdx) => {
    if (sendIdx === 1) {
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          '[PROBE]\ncmd: grep -rn "Sprint" chatx/lib | head -n 5\n[/PROBE]'
        ),
      };
    }
    if (sendIdx === 2) {
      return {
        turn: makeTurnFromRawBlock(
          nextTurnNum,
          '[PROBE]\ncmd: python3 -c "print(99)"\n[/PROBE]'
        ),
      };
    }
    return {
      turn: makeTurnFromRawBlock(
        nextTurnNum,
        `[SPRINT]\n${JSON.stringify({
          sprint_id: "manual-mode-sprint",
          title: "Manual Mode Sprint",
          target_projects: ["chatx"],
          batches: [
            {
              id: "1",
              title: "Batch One",
              gear: "MED",
              expected_files: ["chatx/lib/ManualMod.js"],
              prompt: "Implement ManualMod.js",
            },
          ],
        })}\n[/SPRINT]`
      ),
    };
  });

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async sprintLedger(payload) {
      ledgerOps.push(payload);
      return { ok: true, status: 200, data: { ok: true } };
    },
    async runProbe(rawText, opts) {
      probeCallCount++;
      if (!opts.allowNonAllowlist) {
        return {
          ok: false,
          status: 422,
          data: {
            requires_interaction: true,
            overall_tier: "APPROVAL_REQUIRED",
            parsed: {
              steps: [
                {
                  index: 1,
                  kind: "CMD",
                  raw: rawText.includes("grep")
                    ? 'grep -rn "Sprint" chatx/lib | head -n 5'
                    : 'python3 -c "print(99)"',
                  tier: "APPROVAL_REQUIRED",
                },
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
          results: [{ index: 1, kind: "CMD", returncode: 0, duration_ms: 5 }],
          formatted_reply: "[HIGH]\n### `[PROBE]` Execution Results\n99",
        },
      };
    },
  };

  const injector = new PromptAttachmentInjector({ bridge, sessionStore: null });
  const probeController = new ProbeCardController({
    bridge,
    injector,
    sessionStore: null,
  });
  const ctrl = new SprintController({
    bridge,
    injector,
    probeController,
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: null,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    sleepFn: async () => {},
  });

  await ctrl.startSeedDiscovery({
    sprint_id: "manual-mode-sprint",
    title: "Manual Mode Sprint",
    target_projects: ["chatx"],
    objective: "Test 1x bounce, 2nd 422 pause, and manual mode Plan Card pause.",
    autonomy_mode: "manual",
    max_discovery_turns: 2,
  });

  assert.equal(probeCallCount >= 2, true);
  assert.equal(ctrl.state.discoveryBounceUsed, true);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_PROBE_GATE);
  assert.match(
    harness.sentMessages[1].prompt,
    /Auto-Bounce Notice \(`1\/1` — Non-Allowlisted or Piped Shell Syntax\)/
  );

  const pausedBlk = harness.turns.at(-1).captureBlocks[0];
  const pRes = await probeController.runInteractiveProbe(pausedBlk, harness.turns, {
    bridgeOnline: true,
    ...ctrl.getInteractiveProbeOptions(pausedBlk),
  });
  assert.equal(pRes.ok, true);
  assert.equal(pRes.sent, true);

  if (ctrl._activeLoopPromise) {
    await ctrl._activeLoopPromise;
  }

  assert.equal(ctrl.hasPlan(), true);
  assert.equal(ctrl.hasSeed(), false);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.match(ctrl.state.statusDetail, /manual mode/);
  assert.equal(
    ledgerOps.some(
      (op) => op.op === "register" && op.sprintId === "manual-mode-sprint" && op.status === "PAUSED"
    ),
    true
  );
  assert.equal(harness.sentMessages.length, 3);
});

test("test_resolveOutboundTierRouting_neon2Strike", async () => {
  const ctrl = new SprintController({
    bridge: { lastStatusData: null },
    injector: null,
    sessionStore: null,
    getTurns: () => [],
    getLedger: () => null,
    sleepFn: async () => {},
  });

  ctrl.state.seedManifest = {
    sprint_id: "neon-seed-1",
    title: "Routine Impl Seed",
    kind: "impl",
    target_projects: ["chatx"],
    objective: "Recon on Carbon HIGH, Blueprint on Neon HIGH",
  };
  const reconRoute = ctrl._resolveOutboundTierRouting({
    prompt: "[MED]\nRun Turn-1 Recon",
    outboundKind: "seed_plan",
  });
  assert.deepEqual([reconRoute.tier, reconRoute.model, reconRoute.gear, reconRoute.allowFamilySwitch], ["mechanical", "4 Carbon", "HIGH", true]);
  assert.match(reconRoute.prompt, /^\/carbon high\n/);

  ctrl.state.activeModel = "4 Carbon";
  const bpRoute = ctrl._resolveOutboundTierRouting({
    prompt: "[MED]\nDiscovery results",
    outboundKind: "discovery_followup",
  });
  assert.deepEqual([bpRoute.tier, bpRoute.model, bpRoute.gear, bpRoute.allowFamilySwitch, ctrl.state.baselineModel], ["standard", "4 Neon", "HIGH", true, "4 Neon"]);
  assert.match(bpRoute.prompt, /^\/neon high\n/);

  ctrl.state.activeModel = "4 Neon";
  ctrl.state.seedManifest = null;
  ctrl.state.plan = {
    sprint_id: "neon-seed-1",
    title: "Routine Impl Plan",
    kind: "impl",
    tier: "standard",
    target_projects: ["chatx"],
    currentBatchIndex: 0,
    batches: [
      { id: "b1-code", title: "Routine Code Batch", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Build A" },
      { id: "b2-sm", title: "State Machine Batch", gear: "HIGH", expected_files: ["chatx/lib/B.js"], prompt: "Build SM" },
    ],
  };

  const medBatch = ctrl._resolveOutboundTierRouting({
    gear: "MED",
    prompt: "[MED]\nBuild A",
    outboundKind: "batch_step",
  });
  assert.deepEqual([medBatch.tier, medBatch.model, medBatch.gear], ["mechanical", "4 Neon", "MED"]);
  assert.match(medBatch.prompt, /^\/neon med\n/);

  ctrl.state.plan.currentBatchIndex = 1;
  const highBatch = ctrl._resolveOutboundTierRouting({
    gear: "HIGH",
    prompt: "[HIGH]\nBuild SM",
    outboundKind: "batch_step",
  });
  assert.deepEqual([highBatch.tier, highBatch.model, highBatch.gear], ["standard", "4 Neon", "HIGH"]);

  ctrl.state.plan.currentBatchIndex = 0;
  ctrl.state.inQuarantineRepair = true;
  ctrl.state.syntaxRepairAttempts = 1;
  const strike1 = ctrl._resolveOutboundTierRouting({
    gear: "MED",
    prompt: "[MED]\nFix 422 strike 1",
    outboundKind: "quarantine_repair",
  });
  assert.deepEqual([strike1.tier, strike1.model, strike1.gear], ["mechanical", "4 Neon", "MED"]);

  ctrl.state.inQuarantineRepair = false;
  ctrl.state.inTestRepair = true;
  ctrl.state.testRepairAttempts = 1;
  const strike2Combined = ctrl._resolveOutboundTierRouting({
    gear: "MED",
    prompt: "[MED]\nFix test after 422 strike",
    outboundKind: "test_repair",
  });
  assert.deepEqual([strike2Combined.tier, strike2Combined.model, strike2Combined.gear], ["frontier", "4 Carbon", "HIGH"]);
  assert.match(strike2Combined.prompt, /^\[HIGH\]\n/);

  ctrl.state.inTestRepair = false;
  ctrl.state.syntaxRepairAttempts = 0;
  ctrl.state.testRepairAttempts = 0;
  ctrl.state.neonQuotaExhausted = true;
  const quotaLocked = ctrl._resolveOutboundTierRouting({
    gear: "MED",
    prompt: "[MED]\nBuild under Neon lock",
    outboundKind: "batch_step",
  });
  assert.deepEqual([quotaLocked.tier, quotaLocked.model, quotaLocked.gear], ["frontier", "4 Carbon", "HIGH"]);
});

test("test_seedDiscoveryFromLaunch_carbonHighNeonGuard", async () => {
  const ctrl = new SprintController({
    bridge: { lastStatusData: null },
    injector: null,
    sessionStore: null,
    getTurns: () => [],
    getLedger: () => null,
    sleepFn: async () => {},
    runtimeMessenger: async () => ({ ok: true }),
  });
  await ctrl.seedDiscoveryFromLaunch({
    sent: false,
    staged: true,
    model: "4 Carbon",
    gear: "HIGH",
    seedManifest: { sprint_id: "CB-GUARD", title: "Carbon High T1", kind: "impl", model: "4 Carbon", gear: "HIGH", target_projects: ["chatx"], objective: "Guard Neon T2+" },
  });
  assert.equal(ctrl.state.baselineModel, "4 Neon");
  ctrl.state.activeModel = "4 Carbon";
  const bp = ctrl._resolveOutboundTierRouting({ prompt: "/carbon high\nDiscovery pack", outboundKind: "discovery_followup" });
  assert.deepEqual([bp.tier, bp.model, bp.gear, bp.allowFamilySwitch, ctrl.state.baselineModel], ["standard", "4 Neon", "HIGH", true, "4 Neon"]);
  assert.match(bp.prompt, /^\/neon high\n/);
  ctrl.state.seedManifest = null;
  ctrl.state.plan = {
    sprint_id: "CB-GUARD", title: "Carbon High T1", kind: "impl", target_projects: ["chatx"], currentBatchIndex: 0,
    batches: [{ id: "B1", title: "Routine batch", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Implement A" }],
  };
  const b1 = ctrl._resolveOutboundTierRouting({ gear: "MED", prompt: "[MED]\nImplement A", outboundKind: "batch_step" });
  assert.deepEqual([b1.tier, b1.model, b1.gear, b1.allowFamilySwitch], ["mechanical", "4 Neon", "MED", true]);
  assert.match(b1.prompt, /^\/neon med\n/);
});

test("test_seedDiscoveryFromLaunch_sprintLock", async () => {
  const lockedDesc = SprintController.buildSeedTaskDescription({ sprint_id: "HOSTMON-INIT", title: "Host Monitor Init", target_projects: ["qs"], objective: "Build host monitor." });
  assert.match(lockedDesc, /^Authoritative sprint_id: HOSTMON-INIT /);
  const autoDesc = SprintController.buildSeedTaskDescription({ sprint_id: "attach-seed-deadbeef", title: "Auto Seed", target_projects: ["qs"], objective: "Unnamed seed." });
  assert.equal(autoDesc.includes("Authoritative sprint_id:"), false);
  const ledgerOps = [], completeCalls = [];
  const harness = createScriptedHarness(async (_msg, nextTurnNum, sendIdx) => {
    if (sendIdx === 1) return { turn: makeTurnFromRawBlock(nextTurnNum, "[READ]\nMakefile\n[/READ]") };
    if (sendIdx === 2) {
      const renamedManifest = { sprint_id: "HOSTMON-BOOT", title: "Host Monitor Boot", target_projects: ["qs"], batches: [{ id: "b1", title: "Init", gear: "MED", expected_files: ["qs/lib/HostMon.py"], prompt: "Build HostMon" }] };
      return { turn: makeTurnFromRawBlock(nextTurnNum, `[SPRINT]\n${JSON.stringify(renamedManifest)}\n[/SPRINT]`) };
    }
    return { turn: makeTurnFromRawBlock(nextTurnNum, "[FILE:qs/lib/HostMon.py]\nclass HostMon:\n    pass\n[/FILE:qs/lib/HostMon.py]") };
  });
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async sprintLedger(p) { ledgerOps.push(p); return { ok: true, status: 200, data: { ok: true } }; },
    async readFiles() { return { ok: true, status: 200, data: { files: [{ rel_path: "Makefile", exists: true }], formatted_reply: "#### Makefile\nall:\n" } }; },
    async ingestCapture(rawText) {
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      return { ok: true, status: 200, data: { counts: { FILE: meta.filePaths.length }, written_files: meta.filePaths, updated_sha12: { "qs/lib/HostMon.py": "abc123456789" }, has_incomplete_parts: false, pending_parts: [] } };
    },
    async runTests() { return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["qs"] } } }; },
    async completeSprint(p) { completeCalls.push(p); return { ok: true, status: 200, data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md", action_count: 0 } }; },
  };
  const ctrl = new SprintController({ bridge, injector: new PromptAttachmentInjector({ bridge, sessionStore: null }), runtimeMessenger: harness.runtimeMessenger, sessionStore: null, getTurns: () => harness.turns, getLedger: harness.getLedger, sleepFn: async () => {} });
  await ctrl.startSeedDiscovery({ sprint_id: "HOSTMON-INIT", title: "Host Monitor Init", target_projects: ["qs"], objective: "Inspect Makefile and build HostMon.", autonomy_mode: "yolo", max_discovery_turns: 2 });
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.match(harness.sentMessages[1].prompt, /^\/neon high\n# HOSTMON-INIT\nAuthoritative sprint_id: HOSTMON-INIT /);
  assert.match(harness.sentMessages[2].prompt, /^\/neon med\n/);
  assert.deepEqual([ctrl.state.plan.sprint_id, ctrl.state.plan.sprintId, completeCalls[0]?.sprintId], ["HOSTMON-INIT", "HOSTMON-INIT", "HOSTMON-INIT"]);
  const regOp = ledgerOps.find((op) => op.op === "register");
  assert.deepEqual([regOp?.sprintId, regOp?.manifest?.sprint_id], ["HOSTMON-INIT", "HOSTMON-INIT"]);
  await ctrl.startSprintFromManifest({ sprint_id: "NEXT-STANDALONE", title: "Next Standalone", target_projects: ["qs"], batches: [{ id: "b1", title: "Next", gear: "MED", expected_files: ["qs/lib/HostMon.py"], prompt: "Update" }] });
  assert.equal(ctrl.state.plan.sprint_id, "NEXT-STANDALONE");
});

test("test_seedStateFromHandoff_warmingTab", async () => {
  assert.equal(SprintController.STATUS.WARMING_TAB, "WARMING_TAB");
  assert.equal(SprintController.isBusyStatus("WARMING_TAB"), true);
  let activeScope = "/u/0/app/chat_wu_99";
  const ctrl = new SprintController({
    sessionStore: null,
    getPathScope: () => activeScope,
    getTurns: () => [{ turnNumber: 1, rawVisibleText: "READY", captureBlocks: [] }],
    sleepFn: async () => {},
  });
  let launchedStep = null;
  ctrl._launchDriver = async (step) => { launchedStep = step; };
  const ok = await ctrl.seedStateFromHandoff({
    status: "WARMING_TAB", sent: true,
    warmupPending: {
      prompt: "[MED]\nRun Turn-2 Recon.", fileSpecs: [{ name: "mvip.txt", content: "# pack\n" }],
      packName: "mvip.txt", gear: "MED", model: "4 Neon", tier: "mechanical", shouldSend: true, startSprintDiscovery: true,
      seedDiscoveryState: { seedManifest: { sprint_id: "WU-TEST", title: "Warmup", target_projects: ["chatx"], max_discovery_turns: 2, objective: "Test" }, autonomyMode: "yolo" },
    },
  });
  assert.deepEqual([ok, ctrl.state.status, ctrl.state.discoveryTurnCount, ctrl.state.maxDiscoveryTurns, launchedStep?.type], [true, "WARMING_TAB", 0, 2, "WAIT_STREAM"]);
  const nextStep = await ctrl._evaluateSettledTurn({ pageState: "IDLE", modelCount: 1 }, launchedStep.outboundCtx);
  assert.deepEqual([ctrl.state.status, ctrl.state.warmupPending, ctrl.state.discoveryTurnCount, ctrl.state.maxDiscoveryTurns], ["DISCOVERING", null, 0, 2]);
  assert.deepEqual([nextStep.type, nextStep.prompt, nextStep.fileSpecs.length, nextStep.gear], ["SEND_OUTBOUND", "[MED]\nRun Turn-2 Recon.", 1, "MED"]);
});
