import test from "node:test";
import assert from "node:assert/strict";
import { SafeTabSpawner } from "../../../../lib/javascript/mxy/core/chromex/SafeTabSpawner.js";
import { AttachCardController } from "../../../../lib/javascript/mxy/chatx/AttachCardController.js";
import { AttachSubCardHelper } from "../../../../lib/javascript/mxy/chatx/AttachSubCardHelper.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { executeAttachWorkflowRequest } from "../../../../ext/background.js";

test("Micro-Sprint 2C-R6: AttachCardController.executeAttach invokes onNotify(badgeText, true) on non-quota stage failures, /pack errors, and offline bridge", async () => {
  const notifications = [];
  const rawAttach = "[ATTACH]\n" + JSON.stringify({
    target: "new", pack_name: "sprint_6_seed_pack.txt", gear: "HIGH", files: ["AGENTS.md"], prompt: "[HIGH]\nSeed fresh tab",
  }) + "\n[/ATTACH]";
  const block = { blockId: "blk-r6-err", turnNumber: 2, rawText: rawAttach, ...GemxConfig.inspectCapturePayload(rawAttach) };
  let packShouldFail = false, relayThrow = false;
  const ctrl = new AttachCardController({
    bridge: {
      async packFiles() {
        if (packShouldFail) return { ok: false, error: "missing file in pack" };
        return { ok: true, data: { file_specs: [{ name: "sprint_6_seed_pack.txt", content: "body" }] } };
      },
    },
    runtimeMessenger: async () => {
      if (relayThrow) throw new Error("Simulated background relay disconnect");
      return { ok: false, staged: false, error: "ATTACHMENT_FAILED: saw 0/1 chips" };
    },
  });
  const notify = (msg, isErr) => notifications.push({ msg, isErr });
  const stageFail = await ctrl.executeAttach(block, { bridgeOnline: true }, notify);
  assert.equal(stageFail.ok, false);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].isErr, true);
  assert.match(notifications[0].msg, /ATTACHMENT_FAILED/);

  notifications.length = 0; packShouldFail = true;
  const packFail = await ctrl.executeAttach(block, { bridgeOnline: true }, notify);
  assert.equal(packFail.ok, false);
  assert.equal(notifications[0].isErr, true);
  assert.match(notifications[0].msg, /Pack failed/);

  notifications.length = 0;
  const offlineFail = await ctrl.executeAttach(block, { bridgeOnline: false }, notify);
  assert.equal(offlineFail.ok, false);
  assert.equal(offlineFail.offline, true);
  assert.match(notifications[0].msg, /make gemclaw-serve/);

  notifications.length = 0; packShouldFail = false; relayThrow = true;
  const thrownFail = await ctrl.executeAttach(block, { bridgeOnline: true }, notify);
  assert.equal(thrownFail.ok, false);
  assert.equal(notifications[0].isErr, true);
  assert.match(notifications[0].msg, /Simulated background relay disconnect/);
});

test("AttachCardController v1.11.0 forwards startSprintDiscovery and validated seedDiscoveryState on zero-touch [ATTACH]", async () => {
  const relayed = [];
  let nextTabId = 810;
  const ctrl = new AttachCardController({
    bridge: { async packFiles(opts) { return { ok: true, data: { file_specs: opts.files.map((f) => ({ name: f, rel_path: f, content: "# ok\n" })) } }; } },
    runtimeMessenger: async (msg) => { relayed.push(msg); return { ok: true, tabId: msg.tabId || ++nextTabId, sent: true, sprintDiscoverySeeded: true }; },
  });
  const mkBlk = (id, payload) => ({ blockId: id, rawText: "[ATTACH]\n" + JSON.stringify(payload) + "\n[/ATTACH]", channels: ["ATTACH"] });
  const hiBlk = mkBlk("blk-zero-touch-1", {
    target: "new", mode: "pack", pack_name: "sprint_3a_seed_pack.txt", gear: "HIGH", auto_send: true, start_sprint_discovery: true,
    sprint_seed: { sprint_id: "sprint-3a-master-bom", title: "Sprint 3A Master BOM", target_projects: ["hcip", "mail"], max_discovery_turns: 2 },
    files: ["AGENTS.md", "@bundle:hcip"], prompt: "[HIGH]\nDesign Sprint 3A Master BOM.",
  });
  const res = await ctrl.executeAttach(hiBlk, { shouldSend: true, bridgeOnline: true });
  assert.deepEqual([res.ok, res.sent, res.sprintDiscoverySeeded, relayed.length], [true, true, true, 1]);
  assert.deepEqual([relayed[0].tier, relayed[0].model, relayed[0].gear], ["mechanical", "4 Carbon", "HIGH"]);
  assert.deepEqual([relayed[0].seedDiscoveryState.tier, relayed[0].seedDiscoveryState.model, relayed[0].seedDiscoveryState.baselineModel, relayed[0].seedDiscoveryState.yoloAutoStart], ["mechanical", "4 Carbon", "4 Neon", true]);
  assert.deepEqual([relayed[0].seedDiscoveryState.seedManifest.sprint_id, relayed[0].seedDiscoveryState.seedManifest.target_projects, relayed[0].seedDiscoveryState.seedManifest.context_files], ["sprint-3a-master-bom", ["hcip", "mail"], ["AGENTS.md"]]);

  const defBlk = mkBlk("blk-recon-med", { target: "new", start_sprint_discovery: true, sprint_id: "RECON-DEF", files: ["AGENTS.md", "tasks/docs/AGENTS.md"], prompt: "Localize target slices." });
  const defSt = ctrl.ensureCardState(defBlk);
  assert.equal(defSt.draftWarmUp, false);
  const medRes = await ctrl.executeAttach(defBlk, { shouldSend: true, bridgeOnline: true });
  assert.equal(medRes.ok, true);
  assert.deepEqual([relayed[1].tier, relayed[1].model, relayed[1].gear], ["mechanical", "4 Carbon", "HIGH"]);
  assert.deepEqual([relayed[1].seedDiscoveryState.tier, relayed[1].seedDiscoveryState.gear, relayed[1].seedDiscoveryState.baselineModel, relayed[1].seedDiscoveryState.seedManifest.max_discovery_turns], ["mechanical", "HIGH", "4 Neon", 1]);

  assert.equal(relayed[1].warmupTurn1, false);
  ctrl._setDraftWarmUp(defBlk, true);
  const warmRes = await ctrl.executeAttach(defBlk, { shouldSend: true, bridgeOnline: true });
  assert.deepEqual([warmRes.ok, relayed.length, relayed[2].warmupTurn1, relayed[2].target, relayed[2].gear], [true, 3, true, "new", "HIGH"]);
  assert.equal(relayed[2].fileSpecs.length, 2);

  const designSeed = AttachCardController.buildDiscoverySeedState({ target: "new", kind: "design", files: ["AGENTS.md"], prompt: "Audit architecture" }, "Audit architecture");
  const auditSeed = AttachCardController.buildDiscoverySeedState({ target: "new", kind: "audit", files: ["AGENTS.md"], prompt: "Audit sprint" }, "Audit sprint");
  const frontierSeed = AttachCardController.buildDiscoverySeedState({ target: "new", kind: "impl", tier: "frontier", files: ["AGENTS.md"], prompt: "[HIGH]\nProof" }, "[HIGH]\nProof", "HIGH");
  const carbonSeed = AttachCardController.buildDiscoverySeedState({ target: "new", kind: "impl", model: "4 Carbon", files: ["AGENTS.md"], prompt: "[HIGH]\nCarbon" }, "[HIGH]\nCarbon", "HIGH");
  assert.deepEqual([designSeed.tier, designSeed.gear, auditSeed.tier, auditSeed.gear], ["standard", "HIGH", "standard", "HIGH"]);
  assert.deepEqual([frontierSeed.tier, frontierSeed.model, frontierSeed.baselineModel, carbonSeed.tier, carbonSeed.model, carbonSeed.gear, carbonSeed.baselineModel], ["frontier", "4 Carbon", undefined, "mechanical", "4 Carbon", "HIGH", "4 Neon"]);
});

test("Sprint 2C-R8A: buildDiscoverySeedState honors top-level directive fields without sprint_seed and preserves retry seedFileSpecs", async () => {
  const topLevelDirective = {
    target: "new",
    gear: "HIGH",
    start_sprint_discovery: true,
    sprint_id: "sprint-2c-r8a-top-level",
    title: "Top-Level Stage-0 Seed Launch",
    target_projects: ["core", "tasks", "chatx"],
    autonomy_mode: "manual",
    max_discovery_turns: 0,
    context_files: ["./AGENTS.md", "core/docs/INTERFACE.md", "../escape.txt"],
    manual_actions: [{ title: "Sync common", command: "make sync-common", note: "Propagate JS" }],
    files: ["AGENTS.md", "@bundle:tasks"],
    prompt: "[HIGH]\nInitialize Stage-0 discovery.",
  };

  const built = AttachCardController.buildDiscoverySeedState(
    topLevelDirective,
    "[HIGH]\nInitialize Stage-0 discovery.",
    "HIGH"
  );
  assert.equal(built.authoritativeSprintId, "sprint-2c-r8a-top-level");
  assert.equal(built.seedManifest.sprint_id, "sprint-2c-r8a-top-level");
  assert.equal(built.seedManifest.title, "Top-Level Stage-0 Seed Launch");
  assert.deepEqual(built.seedManifest.target_projects, ["core", "tasks", "chatx"]);
  assert.equal(built.seedManifest.autonomy_mode, "manual");
  assert.equal(built.autonomyMode, "manual");
  assert.equal(built.yoloAutoStart, false);
  assert.equal(built.seedManifest.max_discovery_turns, 0);
  assert.deepEqual(built.seedManifest.context_files, ["AGENTS.md", "core/docs/INTERFACE.md"]);
  assert.equal(built.seedManifest.manual_actions.length, 1);
  assert.equal(built.seedManifest.manual_actions[0].command, "make sync-common");
  assert.equal(
    built.seedPrompt,
    "[HIGH]\n# sprint-2c-r8a-top-level\nAuthoritative sprint_id: sprint-2c-r8a-top-level (preserve this exact sprint_id in your [SPRINT] manifest; do not rename it).\nInitialize Stage-0 discovery."
  );

  const seedSpecs = [{ name: "sprint_seed_pack.txt", safeName: "sprint_seed_pack.txt", content: "# pack\n" }];
  const sprintCtrl = new SprintController({
    runtimeMessenger: async () => ({ ok: true }),
  });
  const seeded = await sprintCtrl.seedDiscoveryFromLaunch({
    ...built,
    seedPrompt: "[HIGH]\nInitialize Stage-0 discovery.\n\n[WMC-KV t=1 pin=abc123]",
    seedFileSpecs: seedSpecs,
    staged: true,
    sent: false,
    statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED,
    quotaDowngraded: true,
  });
  assert.equal(seeded, true);
  assert.equal(sprintCtrl.state.status, SprintController.STATUS.PAUSED_QUOTA);
  assert.equal(
    sprintCtrl.state.lastOutbound.prompt,
    "[HIGH]\nInitialize Stage-0 discovery.\n\n[WMC-KV t=1 pin=abc123]"
  );
  assert.equal(sprintCtrl.state.lastOutbound.fileSpecs.length, 1);
  assert.equal(sprintCtrl.state.lastOutbound.fileSpecs[0].name, "sprint_seed_pack.txt");
  assert.equal(sprintCtrl.state.pendingOutbound.fileSpecs.length, 1);
});

class MemSession {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

test("AttachCardController surfaces companion FILE+PATCH counts, applies companion mutations BEFORE /pack, and relays workflow", async () => {
  const callOrder = [], recordedUploads = [], appliedShas = [];
  const fakeBridge = {
    async ingestCapture(_raw, opts) {
      callOrder.push({ step: "ingest", runTests: opts.runTests });
      return {
        ok: true, status: 200,
        data: {
          counts: { FILE: 1, PATCH: 1 },
          updated_sha12: { "mail/lib/python/mxy/mail/Demo.py": "abc123456789" },
          test_result: { ran: true, ok: true, projects: ["mail"] },
        },
      };
    },
    async packFiles(opts) {
      callOrder.push({ step: "pack", files: opts.files, packName: opts.packName });
      return {
        ok: true, status: 200,
        data: {
          packed: true,
          file_specs: [{
            name: "next_task_pack.txt", safeName: "next_task_pack.txt",
            rel_path: "tasks/data/.packs/next_task_pack.txt", sha256_12: "deadbeef1234",
            content: "# METACLAW MULTI-FILE PACK\n",
            manifest_files: [{ rel_path: "mail/lib/python/mxy/mail/Demo.py", sha256_12: "abc123456789" }],
          }],
        },
      };
    },
  };
  let lastRelayMsg = null;
  const controller = new AttachCardController({
    bridge: fakeBridge,
    sessionStore: new MemSession(),
    injector: {
      workspaceFiles: [],
      recordAppliedHashes(map) { appliedShas.push(map); },
      recordUploadedFile(meta) { recordedUploads.push(meta); },
    },
    runtimeMessenger: async (msg) => {
      callOrder.push({ step: "relay", target: msg.target, shouldSend: msg.shouldSend });
      lastRelayMsg = msg;
      return { ok: true };
    },
  });
  const combinedRaw = [
    "[FILE:mail/lib/python/mxy/mail/Demo.py]\nX = 42\n[/FILE:mail/lib/python/mxy/mail/Demo.py]",
    "[PATCH:tasks/lib/python/mxy/tasks/Helper.py]\n@@ replace Helper.run\ndef run(self):\n    return 1\n[/PATCH:tasks/lib/python/mxy/tasks/Helper.py]",
    "[ATTACH]",
    JSON.stringify({
      target: "current", mode: "auto", pack_name: "next_task_pack.txt", gear: "MED",
      auto_send: false, files: ["WORKSPACE_INTERFACE.md", "@bundle_all:mail"], prompt: "[MED]\nExecute Batch 2...",
    }),
    "[/ATTACH]",
  ].join("\n");
  const meta = GemxConfig.inspectCapturePayload(combinedRaw);
  const block = { blockId: "t3-b1", turnNumber: 3, rawText: combinedRaw, ...meta, shouldRunTests: GemxConfig.shouldRunTestsForCapture(meta) };
  const cardState = controller.ensureCardState(block);
  assert.equal(cardState.hasCompanionMutations, true);
  assert.equal(cardState.companionFileCount, 1);
  assert.equal(cardState.companionPatchCount, 1);
  assert.equal(cardState.companionMutationCount, 2);
  assert.equal(cardState.companionSummary, "+2 companion file(s) (1 FILE, 1 PATCH)");

  const res = await controller.executeAttach(block, { bridgeOnline: true, shouldSend: false });
  assert.equal(res.ok, true);
  assert.equal(res.stagedCount, 1);
  assert.deepEqual(callOrder.map((c) => c.step), ["ingest", "pack", "relay"]);
  assert.equal(callOrder[0].runTests, true);
  assert.equal(appliedShas.length, 1);
  assert.equal(recordedUploads.length, 1);
  assert.equal(lastRelayMsg.type, GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW);

  callOrder.length = 0;
  await controller.executeAttach(block, { bridgeOnline: true, shouldSend: false });
  assert.deepEqual(callOrder.map((c) => c.step), ["pack", "relay"]);
});

test("AttachCardController.evaluateContextSelfContainment flags new-chat back-references and missing AGENTS.md without blocking execution, and syncPathScope migrates /app -> /app/<id>", async () => {
  const lintBackrefAndNoAgents = AttachCardController.evaluateContextSelfContainment({
    target: "new", files: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"],
    prompt: "[HIGH]\nAs we discussed earlier in this chat, fix the bug above.",
  });
  assert.deepEqual([lintBackrefAndNoAgents.ok, lintBackrefAndNoAgents.warnings.length], [false, 2]);
  assert.match(lintBackrefAndNoAgents.warnings[0], /dangling back-reference/i);
  assert.match(lintBackrefAndNoAgents.warnings[1], /AGENTS\.md/);

  const lintWithBundle = AttachCardController.evaluateContextSelfContainment({ target: "new", files: ["@bundle:chatx"], prompt: "[MED]\nImplement HudDragController clamping." });
  assert.deepEqual(lintWithBundle, { ok: true, warnings: [] });

  const lintMvipClean = AttachCardController.evaluateContextSelfContainment({ target: "new", start_sprint_discovery: true, files: ["AGENTS.md", "Makefile", "chatx/docs/AGENTS.md"], prompt: "[HIGH]\nRecon Turn 1." });
  assert.deepEqual(lintMvipClean, { ok: true, warnings: [] });
  const lintMvipBad = AttachCardController.evaluateContextSelfContainment({ target: "new", start_sprint_discovery: true, files: ["AGENTS.md", "chatx/lib/javascript/mxy/chatx/GemxConfig.js", "@bundle:chatx"], prompt: "[HIGH]\nRecon Turn 1." });
  assert.deepEqual([lintMvipBad.ok, lintMvipBad.warnings.length], [false, 2]);
  assert.match(lintMvipBad.warnings.join(" "), /full code bundles.*raw code files/i);

  const lintCurrentTab = AttachCardController.evaluateContextSelfContainment({ target: "current", files: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"], prompt: "See above and fix." });
  assert.deepEqual(lintCurrentTab, { ok: true, warnings: [] });

  const store = new MemSession();
  const ctrl = new AttachCardController({
    sessionStore: store, pathScope: "/app",
    bridge: { async packFiles() { return { ok: true, status: 200, data: { file_specs: [{ name: "p.txt", safeName: "p.txt", content: "ok" }] } }; } },
    runtimeMessenger: async () => ({ ok: true }),
  });

  const warnRaw = "[ATTACH]\n" + JSON.stringify({ target: "new", gear: "MED", auto_send: false, files: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"], prompt: "[MED]\nFrom our previous turn, update GemxConfig." }) + "\n[/ATTACH]";
  const warnBlock = { blockId: "t1-warn-attach", turnNumber: 1, rawText: warnRaw, ...GemxConfig.inspectCapturePayload(warnRaw) };
  const st = ctrl.ensureCardState(warnBlock);
  assert.deepEqual([st.valid, st.badgeTone], [true, "warn"]);
  assert.match(st.badgeText, /dangling back-reference/i);
  assert.match(st.companionSummary, /AGENTS\.md/);

  const turn = { turnNumber: 1, isStreaming: false, failureVerdict: { isFailed: false } };
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, warnBlock, true, true, false, "stage"), true);
  assert.equal((await ctrl.executeAttach(warnBlock, { bridgeOnline: true, shouldSend: false })).ok, true);

  assert.equal(ctrl.syncPathScope("/app/chat_abc"), true);
  assert.equal(ctrl.hasAutoEvaluated("t1-warn-attach"), true);
  assert.equal(store.getItem("wmcGemxAutoAttachDone_v1::/app"), null);

  assert.equal(ctrl.syncPathScope("/app/chat_other"), true);
  assert.deepEqual([ctrl.hasAutoEvaluated("t1-warn-attach"), ctrl.cardStates.size], [false, 0]);
});

test("AttachCardController enforces autoAttachMode, compacted-context halt, and maxAutoAttachChain=5", async () => {
  const relayed = [];
  const controller = new AttachCardController({
    maxAutoAttachChain: 5,
    initialChainCount: 4,
    sessionStore: new MemSession(),
    bridge: {
      async packFiles() {
        return {
          ok: true,
          status: 200,
          data: { file_specs: [{ name: "p.txt", safeName: "p.txt", content: "ok" }] },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true };
    },
  });

  const makeAttachBlock = (id, autoSend = true) => {
    const raw =
      "[ATTACH]\n" +
      JSON.stringify({
        target: "new",
        gear: "HIGH",
        auto_send: autoSend,
        files: ["AGENTS.md"],
        prompt: "[HIGH]\nContinue...",
      }) +
      "\n[/ATTACH]";
    const meta = GemxConfig.inspectCapturePayload(raw);
    return { blockId: id, turnNumber: 1, rawText: raw, ...meta };
  };

  const b1 = makeAttachBlock("blk-1", true);
  const turn = { turnNumber: 1, isStreaming: false, failureVerdict: { isFailed: false } };
  assert.equal(controller.ensureCardState(b1).companionMutationCount, 0);
  assert.equal(controller.ensureCardState(b1).companionSummary, "");

  assert.equal(controller.shouldAutoEvaluateBlock(turn, b1, true, true, false, "off"), false);
  assert.equal(controller.shouldAutoEvaluateBlock(turn, b1, true, true, true, "send"), false);
  assert.equal(controller.shouldAutoEvaluateBlock(turn, b1, true, true, false, "send"), true);

  const r5 = await controller.evaluateAutoAttach(b1, {
    bridgeOnline: true,
    autoAttachMode: "send",
  });
  assert.equal(r5.ok, true);
  assert.equal(r5.sent, true);
  assert.equal(controller.chainCount, 5);

  const b2 = makeAttachBlock("blk-2", true);
  const r6 = await controller.evaluateAutoAttach(b2, {
    bridgeOnline: true,
    autoAttachMode: "send",
  });
  assert.equal(r6.ok, true);
  assert.equal(r6.sent, false);
  assert.equal(r6.chainHalted, true);
});

test("test_parseBlockAttachInfo_multiAndAutoSend", async () => {
  const multiRaw = [
    "[ATTACH]", JSON.stringify({ target: "new", gear: "MED", auto_send: true, start_sprint_discovery: true, sprint_id: "SP-SIB-1", files: ["AGENTS.md"], prompt: "[MED] First sibling sprint" }), "[/ATTACH]",
    "[ATTACH]", JSON.stringify({ target: "new", gear: "HIGH", auto_send: true, start_sprint_discovery: true, sprint_id: "SP-SIB-2", files: ["AGENTS.md", "Makefile"], prompt: "[HIGH] Second sibling sprint" }), "[/ATTACH]",
  ].join("\n");
  const fenceBlk = { blockId: "m-fence", turnNumber: 2, rawText: multiRaw, ...GemxConfig.inspectCapturePayload(multiRaw) };
  const subBlocks = AttachSubCardHelper.expandAttachSubBlocks(fenceBlk);
  assert.deepEqual(subBlocks.map((b) => b.subCardKey), ["m-fence::0", "m-fence::1"]);
  const relayedSprints = [];
  let tabSeq = 900;
  const ctrl = new AttachCardController({
    sessionStore: new MemSession(), newTabAntiBurstMs: 0,
    bridge: { async packFiles(opts) { return { ok: true, status: 200, data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# ok\n" }] } }; } },
    runtimeMessenger: async (msg) => { relayedSprints.push(msg.seedDiscoveryState?.seedManifest?.sprint_id || ""); return { ok: true, tabId: ++tabSeq, staged: true, sent: true, sprintDiscoverySeeded: true }; },
  });
  const st0 = ctrl.ensureCardState(subBlocks[0]), st1 = ctrl.ensureCardState(subBlocks[1]);
  assert.deepEqual([ctrl.cardStates.has("m-fence::0"), ctrl.cardStates.has("m-fence::1"), st0.directive.sprint_id, st1.directive.sprint_id], [true, true, "SP-SIB-1", "SP-SIB-2"]);
  const turn = { turnNumber: 2, isStreaming: false, failureVerdict: { isFailed: false } };
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, subBlocks[0], true, true, false, "send"), true);
  await ctrl.evaluateAutoAttach(subBlocks[0], { bridgeOnline: true, autoAttachMode: "send" });
  assert.deepEqual([ctrl.hasAutoEvaluated("m-fence", 0), ctrl.hasAutoEvaluated("m-fence", 1)], [true, false]);
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, subBlocks[1], true, true, false, "send"), true);
  await ctrl.evaluateAutoAttach(subBlocks[1], { bridgeOnline: true, autoAttachMode: "send" });
  assert.deepEqual(relayedSprints, ["SP-SIB-1", "SP-SIB-2"]);
  ctrl.setDraftAutoSend("m-fence::0", false);
  ctrl.setDraftTarget("m-fence::0", "alias:Mods");
  assert.deepEqual([st0.draftAutoSend, st0.draftTarget], [false, "alias:mods"]);
  assert.equal(AttachCardController.formatPrimaryButtonLabel("alias:mods", true), "🚀 Send to alias:mods");
  assert.equal(AttachCardController.formatPrimaryButtonLabel("alias:mods", false), "📎 Stage in alias:mods");
  ctrl.markCompanionIngested("m-fence");
  assert.deepEqual([st0.companionIngested, st1.companionIngested], [true, true]);
});

test("test_executeAttach_appliedBlockIdsIdempotent", async () => {
  const sharedApplied = new Set();
  let ingestCalls = 0;
  let packCalls = 0;

  const makeCtrl = () =>
    new AttachCardController({
      appliedBlockIds: sharedApplied,
      sessionStore: new MemSession(),
      bridge: {
        async ingestCapture() {
          ingestCalls += 1;
          return {
            ok: true,
            status: 200,
            data: { counts: { PATCH: 1 }, updated_sha12: { "config/SPRINTS_BACKLOG.md": "112233445566" } },
          };
        },
        async packFiles() {
          packCalls += 1;
          return {
            ok: true,
            status: 200,
            data: { file_specs: [{ name: "seed_pack.txt", safeName: "seed_pack.txt", content: "# pack\n" }] },
          };
        },
      },
      runtimeMessenger: async () => ({ ok: true, sent: false }),
    });

  const rawCombined = [
    "[PATCH:config/SPRINTS_BACKLOG.md]",
    "@@ replace Backlog >> Sprint 2C-R11",
    "### Sprint 2C-R11 (Done)",
    "Body.",
    "[/PATCH:config/SPRINTS_BACKLOG.md]",
    "[ATTACH]",
    JSON.stringify({
      target: "new",
      gear: "HIGH",
      files: ["AGENTS.md"],
      prompt: "[HIGH]\nLaunch Sprint 2C-R11",
    }),
    "[/ATTACH]",
  ].join("\n");
  const meta = GemxConfig.inspectCapturePayload(rawCombined);
  const block = { blockId: "blk-companion-1", turnNumber: 4, rawText: rawCombined, ...meta };

  // 1. First AttachCardController instance applies companion PATCH and stamps sharedApplied
  const ctrl1 = makeCtrl();
  const r1 = await ctrl1.executeAttach(block, { bridgeOnline: true, shouldSend: false });
  assert.equal(r1.ok, true);
  assert.equal(ingestCalls, 1);
  assert.equal(packCalls, 1);
  assert.equal(sharedApplied.has("blk-companion-1"), true);

  // 2. Fresh AttachCardController instance sharing appliedBlockIds skips duplicate companion ingest
  const ctrl2 = makeCtrl();
  const r2 = await ctrl2.executeAttach(block, { bridgeOnline: true, shouldSend: false });
  assert.equal(r2.ok, true);
  assert.equal(ingestCalls, 1, "Must skip companion ingest when blockId is already in appliedBlockIds");
  assert.equal(packCalls, 2);

  // 3. Multi-attach child card (parentBlockId) also skips companion ingest when parentBlockId is in appliedBlockIds
  const childBlock = { ...block, blockId: "blk-companion-1#2", parentBlockId: "blk-companion-1" };
  const ctrl3 = makeCtrl();
  const r3 = await ctrl3.executeAttach(childBlock, { bridgeOnline: true, shouldSend: false });
  assert.equal(r3.ok, true);
  assert.equal(ingestCalls, 1);
  assert.equal(packCalls, 3);
});

test("test_ensureCardState_packCap20AndSeedMeta", async () => {
  assert.equal(AttachCardController.MAX_DEFAULT_PACK_NAME_CHARS, 20);
  const packedNames = [], relayedMsgs = [], queueCalls = [], notices = [];
  const ctrl = new AttachCardController({
    sessionStore: new MemSession(),
    bridge: {
      async packFiles(opts) {
        packedNames.push(opts.packName);
        return { ok: true, status: 200, data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# ok\n" }] } };
      },
      async composerQueue(opts) {
        queueCalls.push(opts);
        if (opts.target === "alias:missing") {
          return { ok: false, status: 422, data: { ok: false, error: "Unknown chat alias 'alias:missing'. Bind with chatx_ctl.py alias set missing <chat_id>." } };
        }
        return { ok: true, status: 200, data: { ok: true, item: { item_id: "cmp-al-1", target_alias: "mods" } } };
      },
    },
    runtimeMessenger: async (msg) => { relayedMsgs.push(msg); return { ok: true, sent: false, sprintDiscoverySeeded: true }; },
  });
  const invalidState = ctrl.ensureCardState({ blockId: "blk-invalid", rawText: "[ATTACH]\n{}\n[/ATTACH]" });
  assert.equal(invalidState.directive.pack_name, "attach_pack.txt");
  const rawDefault = "[ATTACH]\n" + JSON.stringify({ target: "new", gear: "MED", files: ["AGENTS.md"], prompt: "[MED]\nDefault short pack check" }) + "\n[/ATTACH]";
  const block = { blockId: "blk-def-pack", turnNumber: 1, rawText: rawDefault, ...GemxConfig.inspectCapturePayload(rawDefault) };
  assert.equal(ctrl.ensureCardState(block).directive.pack_name, "attach_pack.txt");
  const res = await ctrl.executeAttach(block, { bridgeOnline: true, shouldSend: false });
  assert.deepEqual([res.ok, packedNames[0], relayedMsgs[0].packName], [true, "attach_pack.txt", "attach_pack.txt"]);
  const rawOverlong = "[ATTACH]\n" + JSON.stringify({ target: "new", pack_name: "sprint_extremely_long_custom_pack_filename_v12.txt", gear: "HIGH", files: ["AGENTS.md"], prompt: "[HIGH]\nOverlong pack check" }) + "\n[/ATTACH]";
  const overlongState = ctrl.ensureCardState({ blockId: "blk-overlong-pack", turnNumber: 2, rawText: rawOverlong, ...GemxConfig.inspectCapturePayload(rawOverlong) });
  assert.ok(overlongState.directive.pack_name.length <= 20 && overlongState.directive.pack_name.endsWith(".txt"));
  const built = AttachCardController.buildDiscoverySeedState({
    target: "new", start_sprint_discovery: true, sprint_id: "P2.8", name: "Corpus Wave Discovery Seed", data_only: true,
    target_projects: ["qs"], files: ["AGENTS.md", "qs/data/analysis/c1/transcript.md"], prompt: "[HIGH]\nInspect corpus transcripts.",
  }, "[HIGH]\nInspect corpus transcripts.", "HIGH");
  assert.deepEqual([built.seedManifest.sprint_id, built.seedManifest.name, built.seedManifest.title, built.seedManifest.data_only], ["P2.8", "Corpus Wave Discovery Seed", "Corpus Wave Discovery Seed", true]);
  assert.equal(AttachCardController._resolvePackName("", "", { sprint_id: "P2.8" }), "sprint_P2.8.txt");
  const rawAlias = "[ATTACH]\n" + JSON.stringify({ target: "alias:Mods", gear: "MED", files: ["AGENTS.md"], prompt: "[MED]\nRoute to mods" }) + "\n[/ATTACH]";
  const aliasBlk = { blockId: "blk-alias-ok", turnNumber: 3, rawText: rawAlias, ...GemxConfig.inspectCapturePayload(rawAlias) };
  const aliasRes = await ctrl.executeAttach(aliasBlk, { bridgeOnline: true, shouldSend: true }, (m, e) => notices.push({ m, e }));
  assert.deepEqual([aliasRes.ok, aliasRes.target, aliasRes.alias, aliasRes.queued, aliasRes.sent, relayedMsgs.length], [true, "alias:mods", "mods", true, true, 1]);
  assert.deepEqual([queueCalls[0].action, queueCalls[0].target, queueCalls[0].mode, queueCalls[0].file_specs.length], ["enqueue", "alias:mods", "send", 1]);
  const rawUnbound = "[ATTACH]\n" + JSON.stringify({ target: "alias:missing", prompt: "Unbound target" }) + "\n[/ATTACH]";
  const unboundBlk = { blockId: "blk-alias-422", turnNumber: 4, rawText: rawUnbound, ...GemxConfig.inspectCapturePayload(rawUnbound) };
  const unboundRes = await ctrl.executeAttach(unboundBlk, { bridgeOnline: true, shouldSend: true }, (m, e) => notices.push({ m, e }));
  assert.deepEqual([unboundRes.ok, unboundRes.status, unboundRes.unboundAlias, ctrl.ensureCardState(unboundBlk).status], [false, 422, true, "UNBOUND_ALIAS"]);
  assert.match(unboundRes.error, /Unbound alias:missing.*alias set missing/);
  assert.equal(notices.at(-1).e, true);
});

test("test_executeAttach_rateLimitHumanOverride", async () => {
  let fakeNow = 2_000_000, nextTabId = 400;
  const spawner = new SafeTabSpawner({ minIntervalMs: 8000, maxPerMinute: 2, maxPerTenMinutes: 2, nowFn: () => fakeNow });
  const savedBounds = { left: 1240, top: 30, width: 820, height: 990 };
  const chromeMock = {
    runtime: { id: "gemx-test-ext" },
    windows: {
      async create(props) { return { id: 77, tabs: [{ id: ++nextTabId, windowId: 77, status: "complete", url: props.url }] }; },
      async update(id, upd) { return { id, ...upd }; },
    },
    tabs: {
      async create(props) { return { id: ++nextTabId, windowId: 9, status: "complete", url: props.url }; },
      async get(id) { return { id, status: "complete", url: "https://gemini.google.com/app" }; },
      sendMessage(_id, _msg, cb) { if (typeof cb === "function") cb({ ok: true }); return Promise.resolve({ ok: true }); },
    },
    scripting: { async executeScript() { return [{ result: { ok: true, staged: true, verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }]; } },
  };

  const tStart = fakeNow;
  assert.equal((await spawner.openGeminiTab({ enforceRateLimit: true, chromeApi: chromeMock })).ok, true);
  fakeNow = tStart + 70_000;
  assert.equal((await spawner.openGeminiTab({ enforceRateLimit: true, chromeApi: chromeMock })).ok, true);
  fakeNow = tStart + 378_000;

  const relayedMsgs = [], notices = [];
  const ctrl = new AttachCardController({
    sessionStore: new MemSession(),
    windowBoundsCtrl: { async resolveRightWindowPayload() { return { target: "window", spawnMode: "right_docked_window", windowBounds: savedBounds }; } },
    bridge: { async packFiles(opts) { return { ok: true, status: 200, data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# pack\n" }] } }; } },
    runtimeMessenger: async (msg) => {
      relayedMsgs.push(msg);
      return await executeAttachWorkflowRequest(msg, { tab: { id: 12, windowId: 9, url: "https://gemini.google.com/app/c1" } }, chromeMock, {
        safeTabSpawner: spawner, enforceRateLimit: true,
        heartbeatRegistry: { has: () => false, register() {}, unregister() {} },
        tabKeepAwake: { isHeld: () => false, async acquire() { return { ok: true }; }, async release() { return { ok: true }; } },
      });
    },
  });
  const rawAttach = "[ATTACH]\n" + JSON.stringify({ target: "new", gear: "HIGH", auto_send: true, files: ["AGENTS.md"], prompt: "[HIGH]\nOpen clean handoff tab" }) + "\n[/ATTACH]";
  const block = { blockId: "blk-rate-limit-1", turnNumber: 3, rawText: rawAttach, ...GemxConfig.inspectCapturePayload(rawAttach) };

  const autoRes = await ctrl.evaluateAutoAttach(block, { bridgeOnline: true, autoAttachMode: "send", humanOverride: true }, (m, isErr) => notices.push({ m, isErr }));
  assert.equal(autoRes.ok, false);
  assert.equal(autoRes.rateLimited, true);
  assert.equal(autoRes.statusCode, "TAB_SPAWN_RATE_LIMITED");
  assert.equal(autoRes.humanOverrideAvailable, false);
  assert.equal(autoRes.retryWithHumanOverride, null);
  assert.equal(relayedMsgs[0].autoAttach, true);
  assert.equal(relayedMsgs[0].humanOverride, undefined);
  assert.match(autoRes.error, /retry in 3m 42s/);

  const humanLimited = await ctrl.executeAttach(block, { bridgeOnline: true, shouldSend: false }, (m, isErr) => notices.push({ m, isErr }));
  const st = ctrl.ensureCardState(block);
  assert.equal(humanLimited.ok, false);
  assert.equal(humanLimited.rateLimited, true);
  assert.equal(humanLimited.humanOverrideAvailable, true);
  assert.equal(humanLimited.overrideActionLabel, "Open Anyway (Override Limit)");
  assert.equal(st.status, "RATE_LIMITED");
  assert.equal(st.rateLimited, true);
  assert.equal(st.rateLimitCooldownMs, 222_000);
  assert.equal(typeof st.retryWithHumanOverride, "function");

  const overrideRes = await st.retryWithHumanOverride();
  assert.equal(overrideRes.ok, true);
  assert.equal(overrideRes.humanOverride, true);
  assert.equal(relayedMsgs.at(-1).humanOverride, true);
  assert.equal(st.rateLimited, false);
  assert.equal(st.humanOverrideAvailable, false);
  assert.equal(st.retryWithHumanOverride, null);
  assert.equal(st.status, "STAGED");

  // Right-window click hitting rate limit remembers window mode & bounds across retryWithHumanOverride
  const rwLimited = await ctrl.executeAttach(block, { bridgeOnline: true, shouldSend: false, openRightWindow: true });
  assert.equal(rwLimited.ok, false);
  assert.equal(rwLimited.rateLimited, true);
  assert.equal(st.lastOpenRightWindow, true);
  assert.equal(st.lastSpawnMode, "right_docked_window");
  assert.deepEqual(st.lastWindowBounds, savedBounds);
  const rwOverride = await st.retryWithHumanOverride();
  assert.equal(rwOverride.ok, true);
  assert.equal(rwOverride.target, "window");
  assert.equal(relayedMsgs.at(-1).humanOverride, true);
  assert.equal(relayedMsgs.at(-1).target, "window");
  assert.equal(relayedMsgs.at(-1).spawnMode, "right_docked_window");
  assert.deepEqual(relayedMsgs.at(-1).windowBounds, savedBounds);
});

test("test_executeAttach_manualBurstImmediate", async () => {
  let fakeNow = 3_000_000;
  let nextTabId = 510;
  const sleeps = [];
  const relayedMsgs = [];
  const notices = [];
  const sleepFn = (ms) => {
    sleeps.push(ms);
    fakeNow += ms;
    return Promise.resolve();
  };
  const spawner = new SafeTabSpawner({
    minIntervalMs: 8000,
    maxPerMinute: 4,
    maxPerTenMinutes: 8,
    nowFn: () => fakeNow,
    sleepFn,
  });
  const chromeMock = {
    runtime: { id: "gemx-test-ext" },
    tabs: {
      async create(props) {
        nextTabId += 1;
        return { id: nextTabId, windowId: 9, status: "complete", url: props.url };
      },
      async get(id) {
        return { id, status: "complete", url: "https://gemini.google.com/app" };
      },
      sendMessage(_id, _msg, cb) {
        if (typeof cb === "function") cb({ ok: true });
        return Promise.resolve({ ok: true });
      },
    },
    scripting: {
      async executeScript() {
        return [{ result: { ok: true, staged: true, verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
      },
    },
  };

  const ctrl = new AttachCardController({
    sessionStore: new MemSession(),
    nowFn: () => fakeNow,
    sleepFn,
    bridge: {
      async packFiles(opts) {
        return {
          ok: true,
          status: 200,
          data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# pack\n" }] },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      relayedMsgs.push(msg);
      return await executeAttachWorkflowRequest(
        msg,
        { tab: { id: 12, windowId: 9, url: "https://gemini.google.com/app/c1" } },
        chromeMock,
        {
          safeTabSpawner: spawner,
          enforceRateLimit: true,
          heartbeatRegistry: { has: () => false, register() {}, unregister() {} },
          tabKeepAwake: { isHeld: () => false, async acquire() { return { ok: true }; }, async release() { return { ok: true }; } },
        }
      );
    },
  });

  const makeBlk = (id) => {
    const raw =
      "[ATTACH]\n" +
      JSON.stringify({ target: "new", gear: "HIGH", auto_send: false, files: ["AGENTS.md"], prompt: "[HIGH]\nRapid click" }) +
      "\n[/ATTACH]";
    return { blockId: id, turnNumber: 1, rawText: raw, ...GemxConfig.inspectCapturePayload(raw) };
  };

  const b1 = makeBlk("blk-rapid-1");
  const b2 = makeBlk("blk-rapid-2");
  const r1 = await ctrl.executeAttach(b1, { bridgeOnline: true, shouldSend: false });
  assert.equal(r1.ok, true);
  assert.equal(relayedMsgs[0].queueAcrossBurstWindow, false);

  fakeNow += 2000;
  const r2 = await ctrl.executeAttach(
    b2,
    { bridgeOnline: true, shouldSend: false },
    (m, isErr) => notices.push({ m, isErr })
  );
  assert.equal(r2.ok, false);
  assert.equal(r2.statusCode, "TAB_SPAWN_RATE_LIMITED");
  assert.equal(r2.humanOverrideAvailable, true);
  assert.equal(r2.overrideActionLabel, "Open Anyway (Override Limit)");
  assert.equal(relayedMsgs[1].queueAcrossBurstWindow, false);
  assert.deepEqual(sleeps, []);
  assert.match(notices[0].m, /Wait 6s/);

  const ovRes = await r2.retryWithHumanOverride();
  assert.equal(ovRes.ok, true);
  assert.equal(ovRes.humanOverride, true);
  assert.deepEqual(sleeps, []);

  fakeNow += 1000;
  const b3 = makeBlk("blk-auto-burst");
  const autoRes = await ctrl.evaluateAutoAttach(b3, { bridgeOnline: true, autoAttachMode: "stage" });
  assert.equal(autoRes.ok, true);
  assert.equal(relayedMsgs.at(-1).queueAcrossBurstWindow, true);
  assert.equal(sleeps.length > 0, true);
});

test("test_attachArchetype_designBlocksAutoSend", async () => {
  const relayed = [];
  const ctrl = new AttachCardController({
    sessionStore: new MemSession(),
    bridge: {
      async packFiles(opts) {
        return {
          ok: true,
          status: 200,
          data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# design\n" }] },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, sent: Boolean(msg.shouldSend), sprintDiscoverySeeded: true };
    },
  });

  const rawDesignAttach = [
    "[ATTACH]",
    JSON.stringify({
      target: "new",
      kind: "design",
      gear: "HIGH",
      auto_send: true,
      autonomy_mode: "yolo",
      post_batch_hook: "adr_hook",
      start_sprint_discovery: true,
      sprint_id: "DES-ATTACH",
      title: "Collaborative Design Attach",
      target_projects: ["chatx"],
      files: ["AGENTS.md"],
      prompt: "[HIGH]\nAudit options and list P1.1 questions.",
    }),
    "[/ATTACH]",
  ].join("\n");
  const block = {
    blockId: "blk-design-attach",
    turnNumber: 1,
    rawText: rawDesignAttach,
    ...GemxConfig.inspectCapturePayload(rawDesignAttach),
  };

  const state = ctrl.ensureCardState(block);
  assert.equal(state.valid, true);
  assert.equal(state.directive.kind, "design");
  assert.equal(state.directive.auto_send, false);
  assert.equal(state.directive.autonomy_mode, "manual");
  assert.equal(state.directive.post_batch_hook, "adr_hook");
  assert.equal(state.draftAutoSend, false);

  ctrl.setDraftAutoSend("blk-design-attach", true);
  assert.equal(state.draftAutoSend, false);

  const autoRes = await ctrl.evaluateAutoAttach(block, {
    bridgeOnline: true,
    autoAttachMode: "send",
  });
  assert.equal(autoRes.ok, true);
  assert.equal(autoRes.sent, false);
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].shouldSend, false);
  assert.equal(relayed[0].seedDiscoveryState.kind, "design");
  assert.equal(relayed[0].seedDiscoveryState.autonomyMode, "manual");
  assert.equal(relayed[0].seedDiscoveryState.yoloAutoStart, false);
  assert.equal(relayed[0].seedDiscoveryState.seedManifest.post_batch_hook, "adr_hook");

  const corpusSeed = AttachCardController.buildDiscoverySeedState(
    { target: "new", kind: "corpus", sprint_id: "CORP-AT", files: ["AGENTS.md"], prompt: "Wave" },
    "[MED]\nWave",
    "MED"
  );
  assert.equal(corpusSeed.seedManifest.kind, "corpus");
  assert.equal(corpusSeed.seedManifest.data_only, true);
});

test("test_executeAttach_binaryHydrationAndFifoNewTabs", async () => {
  let fakeNow = 500_000;
  let nextTabId = 600;
  const sleeps = [];
  const relayedPayloads = [];
  const rawAudio = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

  function strictGlobalSleep(ms) {
    if (this !== globalThis) throw new TypeError("Illegal invocation");
    sleeps.push(ms);
    fakeNow += ms;
    return Promise.resolve();
  }

  const spawner = new SafeTabSpawner({
    minIntervalMs: 8000,
    maxPerMinute: 4,
    maxPerTenMinutes: 8,
    nowFn: () => fakeNow,
    sleepFn: strictGlobalSleep,
  });

  const chromeMock = {
    tabs: {
      async create(props) {
        nextTabId += 1;
        return { id: nextTabId, windowId: 5, url: props.url };
      },
    },
  };

  let forceDuplicateTabId = null;
  const ctrl = new AttachCardController({
    sessionStore: new MemSession(),
    nowFn: () => fakeNow,
    sleepFn: strictGlobalSleep,
    bridge: {
      async packFiles(opts) {
        return {
          ok: true,
          status: 200,
          data: {
            file_specs: [
              { name: opts.packName, safeName: opts.packName, encoding: "utf-8", content: "# AGENTS\n" },
              {
                name: "chunk_01.m4a",
                rel_path: "audio/data/chunk_01.m4a",
                mime_type: "audio/mp4",
                size_bytes: rawAudio.byteLength,
                is_binary: true,
                raw_url: "/raw-file?rel_path=audio/data/chunk_01.m4a",
              },
            ],
          },
        };
      },
      async fetchRawFile(route) {
        assert.equal(route, "/raw-file?rel_path=audio/data/chunk_01.m4a");
        return {
          ok: true,
          status: 200,
          mimeType: "audio/mp4",
          sizeBytes: rawAudio.byteLength,
          bytes: rawAudio,
        };
      },
    },
    runtimeMessenger: async (msg) => {
      relayedPayloads.push(msg);
      if (forceDuplicateTabId !== null) {
        return { ok: true, tabId: forceDuplicateTabId, staged: true };
      }
      const opened = await spawner.openGeminiTab({
        url: "https://gemini.google.com/app",
        enforceRateLimit: true,
        exclusiveClaim: msg.exclusiveClaim,
        claimId: msg.claimId,
        chromeApi: chromeMock,
      });
      if (!opened.ok) return opened;
      return { ok: true, tabId: opened.tabId, staged: true };
    },
  });

  const makeNewAttachBlock = (id, label) => {
    const raw = [
      "[ATTACH]",
      JSON.stringify({
        target: "new",
        gear: "MED",
        files: ["AGENTS.md", "audio/data/chunk_01.m4a"],
        prompt: `[MED]\nCard ${label} clean-slate prompt`,
      }),
      "[/ATTACH]",
    ].join("\n");
    return {
      blockId: id,
      turnNumber: 1,
      rawText: raw,
      ...GemxConfig.inspectCapturePayload(raw),
    };
  };

  const b1 = makeNewAttachBlock("blk-fifo-1", "One");
  const b2 = makeNewAttachBlock("blk-fifo-2", "Two");

  const [res1, res2] = await Promise.all([
    ctrl.executeAttach(b1, { bridgeOnline: true, shouldSend: false }),
    ctrl.executeAttach(b2, { bridgeOnline: true, shouldSend: false }),
  ]);

  assert.equal(res1.ok, true);
  assert.equal(res2.ok, true);
  assert.equal(relayedPayloads.length, 2);
  assert.match(relayedPayloads[0].prompt, /Card One clean-slate prompt/);
  assert.match(relayedPayloads[1].prompt, /Card Two clean-slate prompt/);
  assert.equal(relayedPayloads[0].cleanSlate, true);
  assert.equal(relayedPayloads[1].cleanSlate, true);
  assert.notEqual(relayedPayloads[0].claimId, relayedPayloads[1].claimId);
  assert.deepEqual(sleeps, [8000]);

  const hydratedAudio = relayedPayloads[0].fileSpecs[1];
  assert.equal(hydratedAudio.is_binary, true);
  assert.ok(hydratedAudio.blob instanceof Blob);
  assert.ok(hydratedAudio.file instanceof File);
  assert.equal(hydratedAudio.file.name, "chunk_01.m4a");
  assert.equal(hydratedAudio.file.type, "audio/mp4");
  assert.equal(hydratedAudio.file.size, rawAudio.byteLength);

  forceDuplicateTabId = 601;
  const b3 = makeNewAttachBlock("blk-fifo-3", "Collision");
  const collisionRes = await ctrl.executeAttach(b3, { bridgeOnline: true, shouldSend: false });
  assert.equal(collisionRes.ok, false);
  assert.match(collisionRes.error, /TAB_ALREADY_CLAIMED/);
});

test("test_executeAttach_rollbackGuard300Kb", async () => {
  const notifications = [];
  const packedFileLists = [];
  let nextTabId = 770;
  let bulkBytes = 294000;
  const ctrl = new AttachCardController({
    sessionStore: new MemSession(),
    bridge: {
      async packFiles(opts) {
        packedFileLists.push(opts.files.slice());
        const hasBulk = opts.files.includes("hcip/data/bulk_dump.md");
        const total = hasBulk ? 31000 + bulkBytes : 31000;
        const over300 = total > 307200;
        return {
          ok: true,
          status: 200,
          data: {
            total_pack_bytes: total,
            over_continuation_cap: total > 245760,
            over_turn1_rollback_guard: over300,
            rollback_warning: over300 ? "Turn-1 pack size exceeds the 300 KB (307,200 B) pre-mount rollback guard." : null,
            constituent_bytes: { "AGENTS.md": 23000, "chatx/docs/AGENTS.md": 8000, "hcip/data/bulk_dump.md": bulkBytes },
            file_specs: [{ name: opts.packName, safeName: opts.packName, bytes: total, content: "# pack\n" }],
          },
        };
      },
    },
    runtimeMessenger: async () => ({ ok: true, tabId: ++nextTabId, staged: true }),
  });

  const makeBlock = (id, extra = {}) => {
    const raw =
      "[ATTACH]\n" +
      JSON.stringify({
        target: "new",
        gear: "HIGH",
        auto_send: false,
        files: ["AGENTS.md", "chatx/docs/AGENTS.md", "hcip/data/bulk_dump.md"],
        prompt: "[HIGH]\nSeed fresh tab",
        ...extra,
      }) +
      "\n[/ATTACH]";
    return { blockId: id, turnNumber: 1, rawText: raw, ...GemxConfig.inspectCapturePayload(raw) };
  };

  const manualBlk = makeBlock("blk-300k-manual");
  const manualRes = await ctrl.executeAttach(manualBlk, { bridgeOnline: true, shouldSend: false }, (msg, isErr) =>
    notifications.push({ msg, isErr })
  );
  const manualState = ctrl.ensureCardState(manualBlk);
  assert.equal(manualRes.ok, true);
  assert.equal(manualRes.overTurn1RollbackGuard, true);
  assert.equal(manualState.overTurn1RollbackGuard, true);
  assert.equal(manualState.badgeTone, "warn");
  assert.match(manualState.badgeText, /300 KB/);
  assert.equal(notifications[0].isErr, true);

  notifications.length = 0;
  packedFileLists.length = 0;
  const autoBlk = makeBlock("blk-300k-auto");
  const autoRes = await ctrl.evaluateAutoAttach(autoBlk, { bridgeOnline: true, autoAttachMode: "stage" }, (msg, isErr) =>
    notifications.push({ msg, isErr })
  );
  const autoState = ctrl.ensureCardState(autoBlk);
  assert.equal(autoRes.ok, true);
  assert.equal(packedFileLists.length, 2);
  assert.equal(packedFileLists[1].includes("hcip/data/bulk_dump.md"), false);
  assert.deepEqual(autoRes.trimmedFiles, ["hcip/data/bulk_dump.md"]);
  assert.match(autoState.badgeText, /Auto-trimmed 1 optional bulk file/);

  bulkBytes = 237000;
  packedFileLists.length = 0;
  const seedBlk = makeBlock("blk-240k-seed", { start_sprint_discovery: true, sprint_id: "SP-240" });
  const seedRes = await ctrl.executeAttach(seedBlk, { bridgeOnline: true, shouldSend: false });
  assert.equal(seedRes.ok, true);
  assert.equal(packedFileLists.length, 2);
  assert.deepEqual(seedRes.trimmedFiles, ["hcip/data/bulk_dump.md"]);

  packedFileLists.length = 0;
  const contBlk = makeBlock("blk-240k-cont", { continuation_handoff: true });
  assert.equal(ctrl.ensureCardState(contBlk).directive.continuation_handoff, true);
  const contRes = await ctrl.executeAttach(contBlk, { bridgeOnline: true, shouldSend: false });
  assert.equal(contRes.ok, true);
  assert.equal(packedFileLists.length, 2);
  assert.deepEqual(contRes.trimmedFiles, ["hcip/data/bulk_dump.md"]);
});

test("test_buildDiscoverySeedState_sprintLock", async () => {
  const locked = AttachCardController.buildDiscoverySeedState(
    { target: "new", start_sprint_discovery: true, sprint_id: "HOSTMON-INIT", files: ["AGENTS.md", "qs/docs/INVENTORY.md"], prompt: "[HIGH]\nScope and execute host monitor init." },
    "[HIGH]\nScope and execute host monitor init.", "HIGH"
  );
  assert.deepEqual([locked.authoritativeSprintId, locked.seedManifest.sprint_id, locked.seedManifest.authoritativeSprintId], ["HOSTMON-INIT", "HOSTMON-INIT", "HOSTMON-INIT"]);
  assert.equal(GemxConfig.parsePromptGearTag(locked.seedPrompt), "HIGH");
  assert.match(locked.seedPrompt, /^\[HIGH\]\n# HOSTMON-INIT\nAuthoritative sprint_id: HOSTMON-INIT /);
  const medSeed = AttachCardController.buildDiscoverySeedState(
    { target: "new", gear: "MED", start_sprint_discovery: true, sprint_id: "RECON-MED", files: ["AGENTS.md"], prompt: "[MED]\nFast recon." }, "[MED]\nFast recon.", "MED"
  );
  assert.deepEqual([medSeed.tier, medSeed.model, medSeed.gear], ["mechanical", "4 Carbon", "HIGH"]);
  assert.match(medSeed.seedPrompt, /^\[HIGH\]\n# RECON-MED\nAuthoritative sprint_id: RECON-MED /);
  const unlocked = AttachCardController.buildDiscoverySeedState(
    { target: "new", start_sprint_discovery: true, files: ["AGENTS.md"], prompt: "[HIGH]\nUnnamed discovery seed." }, "[HIGH]\nUnnamed discovery seed.", "HIGH"
  );
  assert.match(unlocked.seedManifest.sprint_id, /^attach-seed-/);
  assert.deepEqual([unlocked.authoritativeSprintId, unlocked.seedPrompt], [undefined, "[HIGH]\nUnnamed discovery seed."]);
  const relayed = [];
  const ctrl = new AttachCardController({
    bridge: { async packFiles() { return { ok: true, data: { file_specs: [{ name: "seed.txt", content: "ok", bytes: 2 }] } }; } },
    runtimeMessenger: async (msg) => { relayed.push(msg); return { ok: true, tabId: 404, sprintDiscoverySeeded: true }; },
    sessionStore: new MemSession(),
  });
  const block = {
    blockId: "t1-b1-lock", turnNumber: 1, hasAttachBlock: true,
    rawText: "[ATTACH]\n" + JSON.stringify({ target: "new", gear: "HIGH", warmup_turn1: true, start_sprint_discovery: true, sprint_id: "HOSTMON-INIT", files: ["AGENTS.md"], prompt: "[HIGH]\nScope HOSTMON-INIT." }) + "\n[/ATTACH]",
  };
  assert.equal(ctrl.ensureCardState(block).draftWarmUp, true);
  const res = await ctrl.executeAttach(block, { shouldSend: true });
  assert.deepEqual([res.ok, relayed.length, relayed[0].warmupTurn1, relayed[0].startSprintDiscovery, relayed[0].seedDiscoveryState.authoritativeSprintId], [true, 1, true, true, "HOSTMON-INIT"]);
  assert.match(relayed[0].prompt, /^\[HIGH\]\n# HOSTMON-INIT\nAuthoritative sprint_id: HOSTMON-INIT /);
  ctrl.setDraftTarget(block, "current");
  await ctrl.executeAttach(block, { shouldSend: false });
  assert.deepEqual([relayed[1].target, relayed[1].warmupTurn1], ["current", false]);
});

test("test_executeAttach_dupSprintGuard", async () => {
  const focusedTabs = [], relayed = [], notices = [];
  let packCalls = 0;
  const savedBounds = { left: 1240, top: 24, width: 840, height: 1020 };
  const ctrl = new AttachCardController({
    sessionStore: new MemSession(),
    windowBoundsCtrl: { async resolveRightWindowPayload() { return { target: "window", spawnMode: "right_docked_window", windowBounds: savedBounds }; } },
    bridge: {
      async getStatus() { return { ok: true, data: { active_sprint: { sprint_id: "FENCE-RECEIPTS", status: "RUNNING", tab_id: 612 } } }; },
      async sprintLedger() { return { ok: true, data: { ledger: { sprint_id: "FENCE-RECEIPTS", status: "RUNNING" } } }; },
      async packFiles(opts) { packCalls += 1; return { ok: true, data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# ok\n" }] } }; },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === "GEMX_FOCUS_TAB") { focusedTabs.push(msg.tabId); return { ok: true, focused: true }; }
      relayed.push(msg); return { ok: true, tabId: 700 + relayed.length, staged: true, sent: true };
    },
  });
  const raw = "[ATTACH]\n" + JSON.stringify({ target: "new", gear: "HIGH", auto_send: true, start_sprint_discovery: true, sprint_id: "FENCE-RECEIPTS", files: ["AGENTS.md"], prompt: "[HIGH]\nLaunch sprint" }) + "\n[/ATTACH]";
  const blk = { blockId: "blk-dup-1", turnNumber: 2, rawText: raw, ...GemxConfig.inspectCapturePayload(raw) };
  const blocked = await ctrl.executeAttach(blk, { bridgeOnline: true, shouldSend: true }, (m, e) => notices.push({ m, e }));
  assert.equal(blocked.ok, false); assert.equal(blocked.duplicateBlocked, true);
  assert.equal(blocked.focusRunningTabLabel, "Focus Running Tab"); assert.equal(blocked.forceRelaunchLabel, "Force Re-Launch");
  assert.equal(packCalls, 0); await blocked.focusRunningTab(); assert.deepEqual(focusedTabs, [612]);
  const forced = await blocked.forceRelaunch({ openRightWindow: true });
  assert.equal(forced.ok, true); assert.equal(packCalls, 1);
  assert.equal(relayed[0].target, "window"); assert.equal(relayed[0].spawnMode, "right_docked_window");
  assert.deepEqual(relayed[0].windowBounds, savedBounds); assert.equal(relayed[0].autoArmKvGuard, undefined);
  const mcRaw = "[ATTACH]\n" + JSON.stringify({ target: "new", gear: "HIGH", pack_name: "mc_20261222.txt", files: ["AGENTS.md", "chatx/data/handoffs/mc_20261221_pm.md"], prompt: "[HIGH]\nMission Control handoff." }) + "\n[/ATTACH]";
  const mcBlk = { blockId: "blk-mc-arm", turnNumber: 3, rawText: mcRaw, ...GemxConfig.inspectCapturePayload(mcRaw) };
  const mcRes = await ctrl.executeAttach(mcBlk, { bridgeOnline: true, shouldSend: false });
  assert.equal(mcRes.ok, true); assert.equal(relayed[1].autoArmKvGuard, true);
});

test("test_attachSource_containsZeroBackticks", async () => {
  const fsMod = await import("node:fs");
  const attachSrc = fsMod.default.readFileSync(
    new URL("../../../../lib/javascript/mxy/chatx/AttachCardController.js", import.meta.url),
    "utf8"
  );
  assert.equal(attachSrc.includes("\x60"), false);
});
