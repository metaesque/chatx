import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { FailedTurnRecoveryTracker } from "../../../../lib/javascript/mxy/chatx/FailedTurnRecoveryTracker.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { StagedDraftRevoker } from "../../../../lib/javascript/mxy/chatx/StagedDraftRevoker.js";

const F5 = "\x60".repeat(5);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

class MemSessionStorage {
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

test("test_recordStagedFileSpecs_and_reattach", async () => {
  const store = new MemSessionStorage();
  const chromeBag = new Map();
  const chromeSessionStore = {
    async get(k) { return chromeBag.has(k) ? { [k]: chromeBag.get(k) } : {}; },
    async set(obj) { for (const [k, v] of Object.entries(obj)) chromeBag.set(k, v); },
    async remove(k) { chromeBag.delete(k); },
  };
  const tracker = new FailedTurnRecoveryTracker({ sessionStore: store, chromeSessionStore, pathScope: "/u/1/app", tabId: 101 });
  const tabB = new FailedTurnRecoveryTracker({ sessionStore: new MemSessionStorage(), chromeSessionStore, pathScope: "/u/1/app", tabId: 202 });
  const seedPack = { name: "seed_pack.txt", safeName: "seed_pack.txt", rel_path: "tasks/data/.packs/seed_pack.txt", content: "# seed\n" };
  const readPack = { name: "read_slices_pack.txt", safeName: "read_slices_pack.txt", rel_path: "tasks/data/.packs/read_slices_pack.txt", content: "# METACLAW READ SLICES PACK\n" };
  await tracker._savePreTurn1SeedState({ promptText: "[MED]\nRecon Turn 1", fileSpecs: [{ name: "seed_pack.txt", rel_path: "tasks/data/.packs/seed_pack.txt" }], gear: "MED", model: "4 Neon", tier: "mechanical" });
  await tabB._savePreTurn1SeedState({ promptText: "[MED]\nTab B Recon", fileSpecs: [{ name: "tab_b.txt", rel_path: "tasks/data/.packs/tab_b.txt" }] });
  assert.equal(chromeBag.has("wmcGemxPreTurn1Seed_v1::tab:101"), true);
  assert.equal(chromeBag.has("wmcGemxPreTurn1Seed_v1::tab:202"), true);
  const reloadedApp = new FailedTurnRecoveryTracker({ sessionStore: new MemSessionStorage(), chromeSessionStore, pathScope: "/u/1/app", tabId: 101 });
  const recA = await reloadedApp._loadPreTurn1SeedState();
  assert.deepEqual([recA.tabId, recA.gear, recA.tier, recA.promptText], [101, "MED", "mechanical", "[MED]\nRecon Turn 1"]);
  assert.equal(reloadedApp.getUncommittedSpecsForTurn(1)[0].rel_path, "tasks/data/.packs/seed_pack.txt");
  reloadedApp.markStagedSpecsCommitted(1);
  await Promise.resolve();
  assert.deepEqual([chromeBag.has("wmcGemxPreTurn1Seed_v1::tab:101"), chromeBag.has("wmcGemxPreTurn1Seed_v1::tab:202")], [false, true]);

  tracker.recordStagedFileSpecs(2, [seedPack, readPack]);
  tracker.recordTurnObservation({
    turnNumber: 2, isStreaming: true, promptText: "[HIGH]\nBlueprint turn",
    preCodeProse: "- Bullet 1 before abort: audited SprintHudRenderer collaborator boundaries, confirmed 8ch model column layout, and verified unit test parity across gemx modules.", visibleOutputChars: 170,
  });
  tracker.syncPathScope("/u/1/app/chat_reattach");
  const healthyTurn1 = { turnNumber: 1, isStreaming: false, attachedChips: ["seed_pack.txt"], visibleOutputChars: 300, hasBottomActionBar: true, failureVerdict: { isFailed: false } };
  const abortedTurn2 = { turnNumber: 2, isStreaming: false, promptText: "[HIGH]\nBlueprint turn", attachedChips: ["read_slices_pack.txt"], explicitErrorText: "An error occurred", hasBottomActionBar: false, visibleOutputChars: 17 };
  abortedTurn2.failureVerdict = tracker.classifyTurnFailure(abortedTurn2, true);
  assert.equal(abortedTurn2.failureVerdict.isFailed, true);
  const reloaded = new FailedTurnRecoveryTracker({ sessionStore: store, pathScope: "/u/1/app/chat_reattach" });
  const spec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(abortedTurn2, { tracker: reloaded, turns: [healthyTurn1, abortedTurn2] });
  assert.deepEqual([spec.fileSpecs.length, spec.fileSpecs[0].name], [1, "read_slices_pack.txt"]);
  assert.match(spec.draft, /Bullet 1 before abort/);
  assert.equal(reloaded.classifyTurnFailure({ turnNumber: 2, isStreaming: false, responseEl: {}, visibleOutputChars: 600, hasBottomActionBar: true, telemetry: { present: true } }, true).isFailed, false);
  assert.deepEqual(reloaded.getUncommittedSpecsForTurn(2), []);
});

test("test_dispatchAbortedTurnRetry_sendSpecs", async () => {
  const tracker = new FailedTurnRecoveryTracker({ sessionStore: null, pathScope: "/app/c9" });
  const probePack = { name: "probe_output_pack.txt", safeName: "probe_output_pack.txt", content: "# PROBE PACK\n" };
  tracker.recordStagedFileSpecs(3, [probePack]);
  const abortedTurn = { turnNumber: 3, isStreaming: false, promptText: "[MED]\nAnalyze probe output", preCodeProse: "Confirmed hypothesis H1.", explicitErrorText: "An error occurred" };
  abortedTurn.failureVerdict = tracker.classifyTurnFailure(abortedTurn, false);
  const stagedCalls = [], relayCalls = [];
  const stageRes = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(abortedTurn, {
    shouldSend: false, tracker,
    injector: { async stageSpecsInComposer(specs, draft) { stagedCalls.push({ specs, draft }); } },
  });
  assert.deepEqual([stageRes.ok, stageRes.sent, stagedCalls.length, stagedCalls[0].specs[0].name], [true, false, 1, "probe_output_pack.txt"]);

  const fakeSprint = {
    hasPlan: () => true, isActiveOrPaused: () => true, getTurns: () => [],
    getCurrentBatch: () => ({ id: "B3", model: "4 Carbon", tier: "frontier" }),
    state: { lastOutbound: { outboundKind: "batch_step", model: "4 Carbon", tier: "frontier", fileSpecs: [{ name: "batch_b3.txt", content: "b3" }] }, plan: { sprint_id: "SP-3", tier: "standard" } },
  };
  const sendRes = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(abortedTurn, {
    shouldSend: true, tracker, sprintController: fakeSprint,
    runtimeMessenger: async (msg) => { relayCalls.push(msg); return { ok: true, sent: true }; },
  });
  assert.deepEqual([sendRes.ok, sendRes.sent, relayCalls.length, relayCalls[0].gear], [true, true, 1, "MED"]);
  assert.deepEqual([relayCalls[0].model, relayCalls[0].tier, relayCalls[0].allowFamilySwitch], ["4 Carbon", "frontier", true]);
  assert.deepEqual(relayCalls[0].fileSpecs.map((s) => s.name), ["probe_output_pack.txt", "batch_b3.txt"]);

  const strippedTracker = new FailedTurnRecoveryTracker({ sessionStore: null, pathScope: "/app/c10" });
  strippedTracker.recordStagedFileSpecs(1, [{ name: "read_t1.txt", safeName: "read_t1.txt", rel_path: "tasks/data/.packs/read_t1.txt" }]);
  const t1Abort = { turnNumber: 1, isStreaming: false, promptText: "[MED]\nTurn 1 Recon", explicitErrorText: "An error occurred" };
  t1Abort.failureVerdict = strippedTracker.classifyTurnFailure(t1Abort, false);
  const hydratedBody = "# FULL UTF-8 PACK\nRestored non-empty bytes.\n";
  const stageStripped = [];
  const retryHyd = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(t1Abort, {
    shouldSend: false, tracker: strippedTracker,
    bridge: { async fetchRawFile(route) { assert.equal(route, "/raw-file?rel_path=tasks/data/.packs/read_t1.txt"); return { ok: true, bytes: new TextEncoder().encode(hydratedBody) }; } },
    injector: { async stageSpecsInComposer(specs) { stageStripped.push(specs); } },
  });
  assert.deepEqual([retryHyd.ok, retryHyd.fileSpecs[0].content, stageStripped[0][0].content], [true, hydratedBody, hydratedBody]);
});

test("test_classifyTurnFailure_clearsTailWarn", () => {
  const tracker = new FailedTurnRecoveryTracker({
    sessionStore: new MemSessionStorage(), pathScope: "/app/chat_tail_settle",
  });
  const transientTailTurn = {
    turnNumber: 3, isStreaming: false, responseEl: {}, promptText: "[HIGH] Batch step",
    rawVisibleText: "Design notes before progressive footer flush.", explicitErrorText: null,
    hasBottomActionBar: undefined, captureBlocks: [{ isCaptureBlock: true, allTagsClosed: true }],
    visibleOutputChars: 540, telemetry: { present: false },
  };
  const vTransient = tracker.classifyTurnFailure(transientTailTurn, true);
  assert.equal(vTransient.isFailed, true);
  assert.equal(vTransient.reasonCode, "MISSING_TELEMETRY_FOOTER");

  const vSettledBar = tracker.classifyTurnFailure({ ...transientTailTurn, hasBottomActionBar: true }, true);
  assert.equal(vSettledBar.isFailed, false);
  assert.equal(vSettledBar.reasonCode, null);
  assert.equal(vSettledBar.snapshot.tailWarningCleared, true);

  const vSettledTel = tracker.classifyTurnFailure(
    { ...transientTailTurn, hasBottomActionBar: undefined, telemetry: { present: true, reportedTurn: 3 } },
    true
  );
  assert.equal(vSettledTel.isFailed, false);
  assert.equal(vSettledTel.reasonCode, null);
});

test("FailedTurnRecoveryTracker preserves pre-code prose across post-error DOM wipes and hydrates canonical retry_aborted_with_draft.md", () => {
  const canonicalPath = path.join(REPO_ROOT, "config/prompts/retry_aborted_with_draft.md");
  const canonicalTemplate = fs.readFileSync(canonicalPath, "utf8").trim();
  assert.equal(canonicalTemplate, FailedTurnRecoveryTracker.DEFAULT_RETRY_TEMPLATE);

  const store = new MemSessionStorage();
  const tracker = new FailedTurnRecoveryTracker({ sessionStore: store, pathScope: "/app/chat123" });
  const longProse =
    "1. Bottom controls align with your eye position across all drawer states and narrow viewports.\n" +
    "2. Single smart apply button preserves selection state and avoids duplicate toolbar chrome.";

  tracker.recordTurnObservation({
    turnNumber: 4, isStreaming: true, promptText: "[HIGH]\nUpdate GemxHudView buttons and explain pros/cons.",
    attachedChips: ["chatx_bundle.txt"], preCodeProse: longProse,
    thinking: { stepHeadings: ["Analyzing Controls", "Drafting Code"] }, visibleOutputChars: 1450,
  });

  const abortedTurn = {
    turnNumber: 4, isStreaming: false, responseEl: {},
    promptText: "[HIGH]\nUpdate GemxHudView buttons and explain pros/cons.",
    attachedChips: ["chatx_bundle.txt"], preCodeProse: "", explicitErrorText: "An error occurred",
    hasBottomActionBar: false, captureBlocks: [], visibleOutputChars: 17, telemetry: { present: false },
  };
  const verdict = tracker.classifyTurnFailure(abortedTurn, true);
  assert.equal(verdict.isFailed, true);
  assert.equal(verdict.reasonCode, "EXPLICIT_ERROR");
  assert.ok(verdict.snapshot.preCodeProse.includes("Bottom controls align"));

  const snap = new FailedTurnRecoveryTracker({ sessionStore: store, pathScope: "/app/chat123" }).getSnapshotForTurn(4);
  assert.ok(snap.preCodeProse.includes("Single smart apply button"));

  const standaloneDraft = FailedTurnRecoveryTracker.buildRetryDraft({
    originalPrompt: snap.promptText, preCodeProse: snap.preCodeProse,
    thoughtSummary: snap.thoughtSummary, reasonLabel: verdict.reasonLabel, band: "YELLOW",
  });
  assert.ok(standaloneDraft.startsWith("[HIGH]\nUpdate GemxHudView buttons and explain pros/cons.\n\n---\nIMPORTANT:"));
  assert.ok(standaloneDraft.includes(verdict.reasonLabel));
  assert.ok(standaloneDraft.includes("Please emit the complete Mode B block directly."));
  assert.equal(standaloneDraft.includes("started creating some [FILE] blocks"), false);
  assert.ok(standaloneDraft.endsWith(longProse));

  const batchDraft = FailedTurnRecoveryTracker.buildRetryDraft({
    originalPrompt: snap.promptText, preCodeProse: snap.preCodeProse, batchId: "B4-retry-ui",
  });
  assert.ok(batchDraft.includes("Please emit Batch B4-retry-ui."));
  assert.ok(batchDraft.endsWith(longProse));

  const emptyProseWithThoughts = FailedTurnRecoveryTracker.buildRetryDraft({
    originalPrompt: "[MED]\nBuildMod", preCodeProse: "", thoughtSummary: "Step A -> Step B", batchId: "B2",
  });
  assert.ok(emptyProseWithThoughts.startsWith("[MED]\nBuildMod\n\n---\nIMPORTANT:"));
  assert.equal(emptyProseWithThoughts.includes("pasted below"), false);
  assert.ok(emptyProseWithThoughts.includes("Step A -> Step B"));
  assert.ok(emptyProseWithThoughts.endsWith("Please emit Batch B2."));

  assert.equal(
    FailedTurnRecoveryTracker.buildRetryDraft({ originalPrompt: "Plain prompt without gear", preCodeProse: "" }),
    "Plain prompt without gear"
  );
  assert.equal(FailedTurnRecoveryTracker.buildRetryDraft({}), "");
});

test("FailedTurnRecoveryTracker stops preCodeProse before PATCH, READ, RFQ, SPRINT, SPRINT_UPDATE, and ATTACH markers and syncs SPA pathScope", () => {
  const markerCases = [
      "[PATCH:chatx/lib/Foo.js]\n@@ replace Foo.bar", "[READ]\nchatx/lib/Foo.js\n[/READ]",
      "[READ] chatx/lib/Foo.js#Foo.bar", '[RFQ:hcip]\n{"action":"draft"}\n[/RFQ:hcip]',
      '[SPRINT]\n{"sprint_id":"s1"}\n[/SPRINT]',
      '[SPRINT_UPDATE]\n{"op":"append"}\n[/SPRINT_UPDATE]', '[ATTACH]\n{"target":"new"}\n[/ATTACH]'
  ];

  for (const tail of markerCases) {
    const prose = FailedTurnRecoveryTracker.extractPreCodeProse(
      `Root cause verified at line 42.\n${tail}`
    );
    assert.equal(prose, "Root cause verified at line 42.");
  }

  const store = new MemSessionStorage();
  const tracker = new FailedTurnRecoveryTracker({
    sessionStore: store,
    pathScope: "/u/1/app",
  });
  tracker.recordTurnObservation({
    turnNumber: 1,
    isStreaming: true,
    promptText: "[HIGH] Turn 1",
    preCodeProse: "Turn 1 analysis on root /u/1/app.",
    visibleOutputChars: 200,
  });

  assert.equal(tracker.syncPathScope("/u/1/app/slug_a"), true);
  assert.equal(tracker.getSnapshotForTurn(1)?.preCodeProse, "Turn 1 analysis on root /u/1/app.");

  assert.equal(tracker.syncPathScope("/u/1/app/slug_b"), true);
  assert.equal(tracker.getSnapshotForTurn(1), null);

  assert.equal(tracker.syncPathScope("/u/1/app/slug_a"), true);
  assert.equal(tracker.getSnapshotForTurn(1)?.preCodeProse, "Turn 1 analysis on root /u/1/app.");
});

test("FailedTurnRecoveryTracker flags real mid-block cutoffs and never false-triggers on Turn #7 nested pre fences", () => {
  const tracker = new FailedTurnRecoveryTracker({ sessionStore: null, pathScope: "/app/c2" });
  const silentCutoffTurn = {
    turnNumber: 2, isStreaming: false, responseEl: {}, promptText: "do batch 2",
    preCodeProse: "Batch 2 summary:", explicitErrorText: null, hasBottomActionBar: true,
    captureBlocks: [{ isCaptureBlock: true, allTagsClosed: false, unclosedTag: "FILE:chatx/lib/GemxHudView.js" }],
    visibleOutputChars: 8200, telemetry: { present: false },
  };
  const vCutoff = tracker.classifyTurnFailure(silentCutoffTurn, true);
  assert.equal(vCutoff.isFailed, true);
  assert.equal(vCutoff.reasonCode, "UNCLOSED_CAPTURE_TAG");
  assert.match(vCutoff.reasonLabel, /GemxHudView\.js/);

  const innerBlockRaw = F5 + "text\n[PROBE]\ncmd: git status -sb\n[/PROBE]";
  const turn7Healthy = {
    turnNumber: 7, isStreaming: false, responseEl: {}, promptText: "[HIGH] Design Turn-0 spec",
    preCodeProse: "## 1. Turn-0 Architecture Contract",
    rawVisibleText: `## 1. Turn-0 Architecture Contract\n${innerBlockRaw}\n## 3. Byte-Budget Plan\n📊 Context Telemetry: Turn: #7 | Model: Gemini UI | Prompt Gear: [HIGH] | Runtime Effort: HIGH (1.00) | Turn-1 Anchor: INTACT | Context: ~334,000 / 1,048,576 tok`,
    explicitErrorText: null, hasBottomActionBar: true,
    captureBlocks: [{ rawText: innerBlockRaw, isCaptureBlock: true, allTagsClosed: true, unclosedTag: null }],
    visibleOutputChars: 7200, telemetry: { present: true, reportedTurn: 7 },
  };
  const vHealthy = tracker.classifyTurnFailure(turn7Healthy, true);
  assert.equal(vHealthy.isFailed, false);
  assert.equal(vHealthy.reasonCode, null);
});

test("test_classifyTurnFailure_stoppedAndClamp", () => {
  const tracker = new FailedTurnRecoveryTracker({
    sessionStore: new MemSessionStorage(),
    pathScope: "/u/2/app/chat_b6",
  });
  tracker.recordStagedFileSpecs(1, [{ name: "b6_pack.txt", safeName: "b6_pack.txt" }]);

  const stoppedTurn = {
      turnNumber: 1, isStreaming: false, responseEl: {}, promptText: "[MED]\nEmit Batch B6",
      rawVisibleText: "1. Verified root cause in stream monitor.\nYou stopped this response",
      hasBottomActionBar: true, captureBlocks: [], visibleOutputChars: 68,
      telemetry: { present: false }
  };
  const vStopped = tracker.classifyTurnFailure(stoppedTurn, false);
  assert.equal(vStopped.isFailed, true);
  assert.equal(vStopped.recoverableStreamStop, true);
  assert.equal(vStopped.reasonCode, "STOPPED_RESPONSE_STALL");
  assert.equal(
    FailedTurnRecoveryTracker.extractPreCodeProse(stoppedTurn.rawVisibleText),
    "1. Verified root cause in stream monitor."
  );
  assert.equal(tracker.getUncommittedSpecsForTurn(1).length, 1);

  const codeBlockRaw = F5 + "text\nconst msg = 'You stopped this response';\n" + F5;
  const healthyCodeTurn = {
      turnNumber: 2, isStreaming: false, responseEl: {},
      rawVisibleText: "Clean prose.\n" + codeBlockRaw, proseOnlyText: "Clean prose.",
      hasBottomActionBar: true,
      captureBlocks: [{ rawText: codeBlockRaw, isCaptureBlock: false, allTagsClosed: true }],
      visibleOutputChars: 96, telemetry: { present: true }
  };
  assert.equal(tracker.classifyTurnFailure(healthyCodeTurn, true).isFailed, false);

  tracker.recordStagedFileSpecs(3, [{ name: "clamp_pack.txt", safeName: "clamp_pack.txt" }]);
  const clampTurn = {
      turnNumber: 3, isStreaming: false, responseEl: {}, promptText: "[HIGH]\nDesign blueprint",
      rawVisibleText:
      "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
      explicitErrorText:
      "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
      hasBottomActionBar: false, captureBlocks: [], visibleOutputChars: 87,
      telemetry: { present: false }
  };
  const vClamp = tracker.classifyTurnFailure(clampTurn, true);
  assert.equal(vClamp.isFailed, false);
  assert.equal(vClamp.silentEffortClamp, true);
  assert.equal(vClamp.reasonCode, "SILENT_EFFORT_CLAMP");
  assert.ok(vClamp.reasonLabel.includes("Backend throttled thinking effort to 0.05"));
  assert.equal(tracker.getUncommittedSpecsForTurn(3).length, 1);
});

test("test_sprintCtrl_effortClampAndStreamDrops", async () => {
  const fixedNow = Date.parse("2026-12-08T19:00:00Z");
  let activeScope = "/u/2/app/chat_drops";
  let liveTurns = [];
  const sentMessages = [];
  const store = new MemSessionStorage();

  const ctrl = new SprintController({
    sessionStore: store,
    enableBackgroundHeartbeat: true,
    yoloAutoStart: false,
    maxStreamRetries: 1,
    nowFn: () => fixedNow,
    sleepFn: async () => {},
    getPathScope: () => activeScope,
    getTurns: () => liveTurns,
    chromeStorage: {
        get(_keys, cb) { cb({ [GemxConfig.STORAGE_KEY_SETTINGS]: { yoloAutoStart: true,
        fiveHourPausePct: 91, weeklyPausePct: 88, }, }); }
    },
    runtimeMessenger: async (msg) => {
      sentMessages.push(msg);
      if (msg.type === GemxConfig.MSG.REFRESH_QUOTA_STATUS) {
        return {
            ok: true, snapshot: { accountSlot: 2, fiveHourPct: 84,
            fiveHourResetAt: fixedNow + 1200000, weeklyPct: 50, sampledAt: fixedNow, }
        };
      }
      return { ok: true };
    },
  });

  await ctrl.loadSettings();
  assert.equal(ctrl.yoloAutoStart, true);
  assert.equal(ctrl.fiveHourPausePct, 91);
  assert.equal(ctrl.weeklyPausePct, 88);

  ctrl.state.plan = {
      sprint_id: "SG-B6", title: "Stream Guard B6", autonomy_mode: "yolo",
      target_projects: ["chatx"],
      batches: [{ id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["gemx/a.js"], run_tests: false }]
  };
  ctrl.state.lastOutbound = {
      gear: "HIGH", prompt: "[HIGH]\nExecute Batch B1", fileSpecs: [{ name: "b1_pack.txt" }],
      outboundKind: "batch_step"
  };
  ctrl._setStatus(SprintController.STATUS.STREAMING, "Streaming B1");
  ctrl._syncHeartbeatRegistration(false);

  const hbMsg = sentMessages.find((m) => m.type === GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT);
  assert.ok(hbMsg);
  assert.equal(hbMsg.yolo, true);
  assert.equal(hbMsg.accountSlot, 2);
  assert.equal(hbMsg.status, "STREAMING");

  // 1. Silent 0.05 effort clamp pauses directly in PAUSED_QUOTA_WINDOW with 0 retries burned
  const clampTurn = {
      turnNumber: 1, isStreaming: false, promptText: "[HIGH]\nExecute Batch B1", rawVisibleText:
      "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
      captureBlocks: []
  };
  liveTurns = [clampTurn];
  const clampStep = await ctrl._evaluateSettledTurn({ hardStopDetected: true }, ctrl.state.lastOutbound);
  assert.equal(clampStep, null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUOTA_WINDOW);
  assert.ok(ctrl.state.statusDetail.includes("Backend throttled thinking effort to 0.05"));
  assert.equal(ctrl.state.quotaWindowResumeAt, fixedNow + 1200000 + 61000);
  assert.equal(ctrl.state.hardStopRetryCount, 0);
  assert.equal(ctrl.state.streamRetryCount, 0);
  const hbMsgs = sentMessages.filter((m) => m.type === GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT);
  assert.equal(hbMsgs[hbMsgs.length - 1].status, "PAUSED_QUOTA_WINDOW");

  // 2. Wedged-stop 'You stopped this response' turn auto-retries once and increments consecutiveStreamDrops
  ctrl._setStatus(SprintController.STATUS.STREAMING, "Streaming B1 retry");
  const tracker = new FailedTurnRecoveryTracker({ sessionStore: store, pathScope: activeScope });
  const wedgedTurn = {
      turnNumber: 2, isStreaming: false, promptText: "[HIGH]\nExecute Batch B1",
      rawVisibleText: "Partial notes\nYou stopped this response", wedgedStopDetected: true,
      captureBlocks: []
  };
  wedgedTurn.failureVerdict = tracker.classifyTurnFailure(wedgedTurn, false);
  liveTurns = [wedgedTurn];

  const retryStep1 = await ctrl._evaluateSettledTurn(
      { pageState: "ERROR_STREAM", stopVisible: true, wedgedStopDetected: true,
      streamErrorDetected: true, activeErrorTexts: ["You stopped this response"], },
      ctrl.state.lastOutbound
  );
  assert.equal(retryStep1?.type, "SEND_OUTBOUND");
  assert.equal(retryStep1.outboundKind, "stream_retry");
  assert.equal(ctrl.state.streamRetryCount, 1);
  assert.equal(ctrl.state.consecutiveStreamDrops, 1);

  const retryStep2 = await ctrl._evaluateSettledTurn(
    { pageState: "ERROR_STREAM", streamErrorDetected: true, activeErrorTexts: ["An error occurred"] },
    ctrl.state.lastOutbound
  );
  assert.equal(retryStep2, null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_STREAM_ERROR);
  assert.equal(ctrl.state.consecutiveStreamDrops, 2);

  // 3. Scope isolation and clean-turn reset
  activeScope = "/u/2/app/other_chat";
  ctrl.syncSessionScopeIfChanged();
  assert.equal(ctrl.state.consecutiveStreamDrops, 0);

  activeScope = "/u/2/app/chat_drops";
  ctrl.syncSessionScopeIfChanged();
  assert.equal(ctrl.state.consecutiveStreamDrops, 2);

  ctrl._markSettledTurnSpecsCommitted(3);
  assert.equal(ctrl.state.consecutiveStreamDrops, 0);
});

test("test_classifyTurnFailure_closedModeBNoBar", async () => {
  const tracker = new FailedTurnRecoveryTracker({
    sessionStore: new MemSessionStorage(),
    pathScope: "/app/chat_late_bar",
  });
  tracker.recordStagedFileSpecs(4, [{ name: "batch_b1_pack.txt", safeName: "batch_b1_pack.txt" }]);

  const closedBlockTurn = {
    turnNumber: 4,
    isStreaming: false,
    responseEl: {},
    promptText: "[MED]\nAUTO-SPRINT BATCH b1-fence-settle",
    rawVisibleText: "Notes\n" + F5 + "text\n[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]\n" + F5,
    proseOnlyText: "Notes",
    explicitErrorText: null,
    hasBottomActionBar: false,
    captureBlocks: [
        { blockId: "b4-closed", isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"],
        filePaths: ["chatx/lib/A.js"], }
    ],
    visibleOutputChars: 140,
    telemetry: { present: false },
  };
  const verdictOk = tracker.classifyTurnFailure(closedBlockTurn, false);
  assert.equal(verdictOk.isFailed, false);
  assert.equal(verdictOk.reasonCode, null);
  assert.deepEqual(tracker.getUncommittedSpecsForTurn(4), []);

  let removedBanner = 0;
  const fakeHost = {
    querySelector: () => ({
      remove() {
        removedBanner += 1;
      },
    }),
    appendChild() {},
  };
  const staleTurnWithVerdict = {
    ...closedBlockTurn,
    failureVerdict: { isFailed: true, reasonCode: "MISSING_ACTION_BAR", reasonLabel: "Aborted" },
  };
  const bannerRes = FailedTurnRecoveryTracker.renderRecoveryBanner(
      { createElement: () => ({}) }, staleTurnWithVerdict, fakeHost, { isLastTurn: true }
  );
  assert.equal(bannerRes, null);
  assert.equal(removedBanner, 1);

  const realAbortedTurn = {
      turnNumber: 5, isStreaming: false, responseEl: {},
      promptText: "[MED]\nAUTO-SPRINT BATCH b2-sprint-wire",
      preCodeProse: "Partial thoughts before stream cut.", explicitErrorText: null,
      hasBottomActionBar: false, captureBlocks: [], visibleOutputChars: 64,
      telemetry: { present: false }
  };
  tracker.recordStagedFileSpecs(5, [{ uploadName: "read_t5_pack.txt" }]);
  realAbortedTurn.failureVerdict = tracker.classifyTurnFailure(realAbortedTurn, false);
  assert.equal(realAbortedTurn.failureVerdict.isFailed, true);
  assert.equal(realAbortedTurn.failureVerdict.reasonCode, "MISSING_ACTION_BAR");

  const hud = {};
  const stageRes = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(realAbortedTurn, {
    shouldSend: false,
    tracker,
    hud,
    injector: {async stageSpecsInComposer() {}},
  });
  assert.equal(stageRes.ok, true);
  const prov = StagedDraftRevoker.getAutoStagedDraft(hud);
  assert.equal(prov?.autoStagedForTurn, 5);
  assert.equal(prov?.autoStagedReason, "stream_retry");
  assert.deepEqual(prov?.autoStagedChipNames, ["read_t5_pack.txt"]);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/FailedTurnRecoveryTracker.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "FailedTurnRecoveryTracker.js"),
    []
  );
});

test("test_hasCompleteModeBFence_forbidsRetry", async () => {
  const tracker = new FailedTurnRecoveryTracker({
    sessionStore: new MemSessionStorage(),
    pathScope: "/app/chat_fence_guard",
  });
  tracker.recordStagedFileSpecs(6, [{ name: "b7_pack.txt", safeName: "b7_pack.txt" }]);

  const closedFenceText =
    "Analysis complete.\n" +
    F5 +
    "text\n[PATCH:chatx/lib/A.js]\n@@ replace A.run\n  run() { return 1; }\n[/PATCH:chatx/lib/A.js]\n" +
    F5;

  assert.equal(
    FailedTurnRecoveryTracker.hasCompleteModeBFence({ turnNumber: 6, isStreaming: true, rawVisibleText: closedFenceText }),
    false
  );
  assert.equal(
      FailedTurnRecoveryTracker.hasCompleteModeBFence({
      turnNumber: 6, isStreaming: false, rawVisibleText: "Notes\n" + F5 + "text\n[FILE:chatx/lib/A.js]\nconst a = 1;\n" + F5,
      }), false
  );
  assert.equal(
      FailedTurnRecoveryTracker.hasCompleteModeBFence({
      turnNumber: 6, isStreaming: false, rawVisibleText: "Notes\n" + F5 + "js\nconst plainSnippet = 1;\n" + F5,
      }), false
  );

  const settledCompleteWithTailErr = {
      turnNumber: 6, isStreaming: false,
      promptText: "[MED]\nAUTO-SPRINT BATCH b7-retry-bind-3round",
      rawVisibleText: closedFenceText + "\nAn error occurred",
      proseOnlyText: "Analysis complete.\nAn error occurred",
      explicitErrorText: "An error occurred", wedgedStopDetected: true, hasBottomActionBar: false,
      captureBlocks: [{ blockId: "b6-patch", isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"], patchPaths: ["chatx/lib/A.js"] }],
      visibleOutputChars: 210
  };

  assert.equal(FailedTurnRecoveryTracker.hasCompleteModeBFence(settledCompleteWithTailErr), true);
  const verdict = tracker.classifyTurnFailure(settledCompleteWithTailErr, true);
  assert.equal(verdict.isFailed, false);
  assert.equal(verdict.completeModeBFence, true);
  assert.deepEqual(tracker.getUncommittedSpecsForTurn(6), []);

  let stageCount = 0;
  let sendCount = 0;
  const stageBlocked = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(settledCompleteWithTailErr, {
    shouldSend: false,
    tracker,
    injector: {
      async stageSpecsInComposer() { stageCount += 1; },
      async stageRetryPromptInComposer() { stageCount += 1; },
    },
  });
  assert.equal(stageBlocked.ok, false);
  assert.equal(stageBlocked.staged, false);
  assert.equal(stageBlocked.skippedCompleteFence, true);
  assert.equal(stageCount, 0);

  const sendBlocked = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(settledCompleteWithTailErr, {
    shouldSend: true,
    tracker,
    runtimeMessenger: async () => { sendCount += 1; return { ok: true, sent: true }; },
  });
  assert.equal(sendBlocked.ok, false);
  assert.equal(sendBlocked.sent, false);
  assert.equal(sendBlocked.skippedCompleteFence, true);
  assert.equal(sendCount, 0);

  const lateOwner = {
    tag: "turn-reader",
    readLatest() {
      assert.equal(this, lateOwner);
      return {
          turnNumber: 7, isStreaming: false,
          rawVisibleText: F5 + "text\n[FILE:chatx/lib/B.js PART=1/2]\nexport const B = 2;\n[/FILE:chatx/lib/B.js]\n" + F5
      };
    },
  };
  const lateSettledInitial = {
    turnNumber: 7, isStreaming: false, promptText: "[MED]\nAUTO-SPRINT BATCH b7",
    preCodeProse: "Initial partial view", explicitErrorText: "An error occurred", captureBlocks: [],
  };
  const lateBlocked = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(lateSettledInitial, {
    shouldSend: false,
    retryDelayMs: 5,
    sleepFn: async function () { assert.notEqual(this, globalThis); },
    getLatestTurn: lateOwner.readLatest.bind(lateOwner),
    injector: { async stageRetryPromptInComposer() { stageCount += 1; } },
  });
  assert.equal(lateBlocked.ok, false);
  assert.equal(lateBlocked.skippedCompleteFence, true);
  assert.equal(stageCount, 0);
});

test("test_dispatchAbortedTurnRetry_globalBind", async () => {
  const seenReceivers = [];
  const mkGlobalFn = (tag, retVal = undefined, invokeCb = false) => function (cb) {
    assert.equal(this, globalThis);
    seenReceivers.push(tag);
    if (invokeCb && typeof cb === "function") cb(16);
    return retVal;
  };
  const strictFetch = async function (url) {
    assert.equal(this, globalThis);
    seenReceivers.push(`fetch:${url}`);
    return { async text() { return "# hydrated pack body\n"; } };
  };
  const cbOwner = {
    role: "owned-receiver",
    async sleep(ms) { assert.equal(this, cbOwner); seenReceivers.push(`sleep:${ms}`); },
    async onDom(turn) { assert.equal(this, cbOwner); seenReceivers.push(`dom:${turn.turnNumber}`); },
    getLatest(tNum) { assert.equal(this, cbOwner); seenReceivers.push(`latest:${tNum}`); return null; },
    async messenger(msg) { assert.equal(this, cbOwner); seenReceivers.push(`msg:${msg.gear}`); return { ok: true, sent: true }; },
  };
  const tracker = new FailedTurnRecoveryTracker({
    sessionStore: new MemSessionStorage(), pathScope: "/app/chat_strict_bind",
    setTimeout: mkGlobalFn("setTimeout", 41, true), clearTimeout: mkGlobalFn("clearTimeout"),
    setInterval: mkGlobalFn("setInterval", 52, true), clearInterval: mkGlobalFn("clearInterval"),
    requestAnimationFrame: mkGlobalFn("raf", 1, true), fetch: strictFetch,
  });
  tracker.recordStagedFileSpecs(2, [{ name: "remote_pack.txt", safeName: "remote_pack.txt", fetchUrl: "http://127.0.0.1:8766/pack/2" }]);
  const abortedTurn = { turnNumber: 2, isStreaming: false, promptText: "[MED]\nAUTO-SPRINT BATCH b7-bind", preCodeProse: "Pre-wipe analysis line.", explicitErrorText: "An error occurred", captureBlocks: [] };
  abortedTurn.failureVerdict = tracker.classifyTurnFailure(abortedTurn, false);
  let stagedArgs = null;
  const stageRes = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(abortedTurn, {
    shouldSend: false, tracker, retryDelayMs: 12, awaitAnimationFrame: true,
    sleepFn: cbOwner.sleep.bind(cbOwner), domCallback: cbOwner.onDom.bind(cbOwner), getLatestTurn: cbOwner.getLatest.bind(cbOwner),
    injector: {
      async stageSpecsInComposer(specs, draft, bindings) {
        bindings.setTimeout(function () { assert.equal(this, globalThis); }, 0);
        bindings.clearTimeout(41);
        bindings.setInterval(function () { assert.equal(this, globalThis); }, 10);
        bindings.clearInterval(52);
        bindings.requestAnimationFrame(function () { assert.equal(this, globalThis); });
        stagedArgs = { specs, draft };
      },
    },
  });
  assert.deepEqual([stageRes.ok, stagedArgs.specs[0].content], [true, "# hydrated pack body\n"]);
  for (const exp of ["sleep:12", "raf", "dom:2", "latest:2", "fetch:http://127.0.0.1:8766/pack/2", "setTimeout", "clearTimeout", "setInterval", "clearInterval"]) {
    assert.ok(seenReceivers.includes(exp), `Missing ${exp}`);
  }
  const unboundCheck = FailedTurnRecoveryTracker._bindStreamRetryCallbacks({
    runtimeMessenger: function () { return this; }, domCallback: function () { return this; }, getLatestTurn: function () { return this; },
  });
  assert.deepEqual([unboundCheck.runtimeMessenger(), unboundCheck.domCallback(), unboundCheck.getLatestTurn()], [undefined, undefined, undefined]);
  const sendRes = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(abortedTurn, { shouldSend: true, tracker, runtimeMessenger: cbOwner.messenger.bind(cbOwner) });
  assert.equal(sendRes.ok && sendRes.sent, true);
  assert.ok(seenReceivers.includes("msg:MED"));

  const prevChrome = globalThis.chrome;
  const fakeRt = { sendMessage(msg) { assert.equal(this, fakeRt); return Promise.resolve({ ok: true, sent: true, prompt: msg.prompt }); } };
  globalThis.chrome = { runtime: fakeRt };
  try {
    const seedSp = { name: "seed_pack.txt", safeName: "seed_pack.txt", content: "s" };
    const commSp = { name: "committed_b1.txt", safeName: "committed_b1.txt", content: "c" };
    const freshSp = { name: "fresh_b2.txt", safeName: "fresh_b2.txt", content: "f" };
    const fakeCtrl = {
      runtimeMessenger: fakeRt.sendMessage, hasPlan: () => true, isActiveOrPaused: () => true, getCurrentBatch: () => ({ id: "B2" }), getTurns: () => [],
      state: { seedFileSpecs: [seedSp], committedUploadNames: ["committed_b1.txt"], stagedTurnFileSpecs: { "9": [seedSp, commSp, freshSp] }, lastOutbound: { outboundKind: "seed_turn0", fileSpecs: [seedSp] } },
    };
    const postPlanRes = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(
      { turnNumber: 9, isStreaming: false, promptText: "[HIGH]\nBatch B2", explicitErrorText: "An error occurred" },
      { shouldSend: true, sprintController: fakeCtrl }
    );
    assert.deepEqual([postPlanRes.ok, postPlanRes.fileSpecs.map((s) => s.name)], [true, ["fresh_b2.txt"]]);
  } finally {
    globalThis.chrome = prevChrome;
  }

  const retryClickHandlers = [];
  const mkNode = (tag) => ({
    tag, style: {}, attrs: {}, children: [], disabled: false, textContent: "", innerHTML: "",
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(ch) { this.children.push(ch); },
    addEventListener(ev, fn) { if (ev === "click" && this.attrs["data-gemx-retry-action"]) retryClickHandlers.push(fn); },
  });
  let triggerCalls = 0, notifyCalls = 0;
  const banner = FailedTurnRecoveryTracker.renderRecoveryBanner(
      { createElement: (t) => mkNode(t) }, abortedTurn, { querySelector: () => null, appendChild() {} },
      { isLastTurn: true, tracker, win: { navigator: { clipboard: { async writeText() {} } } },
      onTriggerRetry: async function (_t, sendNow) { assert.equal(this, cbOwner); triggerCalls += 1; if (sendNow) throw new Error("fail"); }.bind(cbOwner),
      onNotify: function (_m, isErr) { assert.equal(this, cbOwner); if (isErr) notifyCalls += 1; }.bind(cbOwner),
      }
  );
  assert.ok(banner && retryClickHandlers.length === 2);
  await retryClickHandlers[0].call({ elementReceiver: true });
  await retryClickHandlers[1].call({ elementReceiver: true });
  assert.deepEqual([triggerCalls, notifyCalls], [2, 1]);
});

test("test_classifyTurnFailure_refusalStubStrikes", async () => {
  const store = new MemSessionStorage(), tracker = new FailedTurnRecoveryTracker({ sessionStore: store, pathScope: "/u/1/app" });
  assert.equal(FailedTurnRecoveryTracker.extractPreCodeProse("I seem to be encountering an error. Can I try something else for you?"), "");
  const codeTurn = {
    turnNumber: 1, isStreaming: false, responseEl: {}, hasBottomActionBar: true, visibleOutputChars: 90, telemetry: { present: true },
    rawVisibleText: "Regex:\n```js\nconst s = 'having a hard time fulfilling your request';\n```",
    captureBlocks: [{ rawText: "```js\n```", isCaptureBlock: false, allTagsClosed: true }],
  };
  assert.equal(tracker.classifyTurnFailure(codeTurn, true).isFailed, false);
  const mkStub = (turnNumber, promptText, rawVisibleText = "Can I help you with something else?") => ({
    turnNumber, isStreaming: false, responseEl: {}, hasBottomActionBar: true, visibleOutputChars: 48,
    captureBlocks: [], promptText, rawVisibleText,
  });
  const strike1Turn = mkStub(2, "/neon high\nAUTO-SPRINT BATCH B5-refusal-recovery", "I seem to be encountering an error. Can I try something else for you?");
  strike1Turn.failureVerdict = tracker.classifyTurnFailure(strike1Turn, false);
  assert.deepEqual([strike1Turn.failureVerdict.isFailed, strike1Turn.failureVerdict.reasonCode, strike1Turn.failureVerdict.refusalStrike, strike1Turn.failureVerdict.retryDelayMs, strike1Turn.failureVerdict.pauseRequired], [true, "REFUSAL_STUB", 1, 4000, false]);
  assert.equal(tracker.classifyTurnFailure(strike1Turn, false).refusalStrike, 1);

  tracker.syncPathScope("/u/1/app/chat_refusal");
  const reloaded = new FailedTurnRecoveryTracker({ sessionStore: store, pathScope: "/u/1/app/chat_refusal" }), sentMsgs = [], sleptMs = [];
  const dispatch = (turn) => FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(turn, {
    shouldSend: true, tracker: reloaded, sleepFn: async (ms) => { sleptMs.push(ms); },
    runtimeMessenger: async (msg) => { sentMsgs.push(msg); return { ok: true, sent: true }; },
  });
  const res1 = await dispatch(strike1Turn);
  assert.deepEqual([res1.ok && res1.sent, Boolean(res1.spec.forcePickerReselect), sentMsgs[0].gear, sentMsgs[0].tier, sentMsgs[0].model, Boolean(sentMsgs[0].allowFamilySwitch)], [true, false, "HIGH", undefined, undefined, false]);
  assert.equal(sentMsgs[0].prompt.startsWith("/neon high\n") && !sentMsgs[0].prompt.includes("/carbon high"), true);
  assert.match(sentMsgs[0].prompt, /Output zero prose[\s\S]*surgical \[PATCH:rel_path\]/i);

  const s2 = mkStub(3, sentMsgs[0].prompt); s2.failureVerdict = reloaded.classifyTurnFailure(s2, false);
  const s3 = mkStub(4, sentMsgs[0].prompt); s3.failureVerdict = reloaded.classifyTurnFailure(s3, false);
  assert.equal((await dispatch(s2)).sent && (await dispatch(s3)).sent, true);
  assert.deepEqual(sleptMs, [4000, 120000, 300000]);

  const s4 = mkStub(5, sentMsgs[0].prompt); s4.failureVerdict = reloaded.classifyTurnFailure(s4, false);
  assert.deepEqual([s4.failureVerdict.refusalStrike, s4.failureVerdict.forbidStreamRetry && s4.failureVerdict.pauseRequired], [4, true]);
  const res4 = await dispatch(s4);
  assert.deepEqual([res4.ok || res4.sent, res4.forbidStreamRetry && res4.pauseRequired, sentMsgs.length], [false, true, 3]);

  assert.equal(reloaded.classifyTurnFailure({ turnNumber: 6, isStreaming: false, responseEl: {}, hasBottomActionBar: true, visibleOutputChars: 400 }, false).isFailed, false);
  const corpusTurn = mkStub(7, "/neon med\nTranscribe audio part 01.");
  const corpusSpec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(corpusTurn, { tracker: reloaded, sprintController: { state: { plan: { kind: "corpus" } } } });
  assert.deepEqual([corpusSpec.refusalStrike, corpusSpec.sendGear, corpusSpec.backoffMs, corpusSpec.draft.includes("PATCH"), corpusSpec.draft.includes("/carbon high")], [1, "MED", 4000, false, false]);
});

test("test_extractPreCodeProse_cannedErrors", () => {
  assert.equal(FailedTurnRecoveryTracker.extractPreCodeProse("An error occurred"), "");
  assert.equal(FailedTurnRecoveryTracker.extractPreCodeProse("Something went wrong. Please try again later."), "");
  assert.equal(FailedTurnRecoveryTracker.extractPreCodeProse("I'm having trouble connecting right now."), "");
  assert.equal(FailedTurnRecoveryTracker.extractPreCodeProse("You stopped this response."), "");
  const mixed = "Root cause identified in parser.\nAn error occurred\nSomething went wrong.\nYou stopped this response.";
  assert.equal(FailedTurnRecoveryTracker.extractPreCodeProse(mixed), "Root cause identified in parser.");
  const tracker = new FailedTurnRecoveryTracker({ sessionStore: new MemSessionStorage(), pathScope: "/app/canned1" });
  tracker.recordTurnObservation({ turnNumber: 2, promptText: "[HIGH]\nFix bug", rawVisibleText: "Root cause identified.", visibleOutputChars: 22 });
  const after = tracker.recordTurnObservation({ turnNumber: 2, preCodeProse: "An error occurred. Please try again later.", visibleOutputChars: 42 });
  assert.equal(after.preCodeProse, "Root cause identified.");
});

test("test_resolveTurnRecoverySpec_stage0Wipe", () => {
  const tracker = new FailedTurnRecoveryTracker({ sessionStore: new MemSessionStorage(), pathScope: "/u/1/app/c_s0" });
  const discTurn = { turnNumber: 1, isStreaming: false, promptText: "[HIGH]\n# CHELAX-WAKE-FIX\nLocate slices", rawVisibleText: "Can I help you with something else?", captureBlocks: [] };
  discTurn.failureVerdict = tracker.classifyTurnFailure(discTurn, false);
  const discSpec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(discTurn, { tracker, sprintController: { isDiscovering: () => true, hasPlan: () => false } });
  assert.match(discSpec.draft, /Stage-0 discovery is active[\s\S]*\[READ\][\s\S]*\[PROBE\]/);
  assert.equal(discSpec.draft.includes("surgical [PATCH:rel_path]"), false);

  tracker.recordTurnObservation({ turnNumber: 2, isStreaming: true, promptText: "[HIGH]\nEmit fix", rawVisibleText: "# Sprint CHELAX-WAKE-FIX: Plan", visibleOutputChars: 30 });
  const wipedTurn = { turnNumber: 2, isStreaming: false, promptText: "[HIGH]\nEmit fix", explicitErrorText: "Something went wrong", rawVisibleText: "", visibleOutputChars: 0, captureBlocks: [] };
  wipedTurn.failureVerdict = tracker.classifyTurnFailure(wipedTurn, false);
  const wipedSpec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(wipedTurn, { tracker });
  assert.deepEqual([wipedSpec.preCodeProse, wipedSpec.preservedChars, wipedSpec.draft.includes("# Sprint CHELAX-WAKE-FIX: Plan")], ["", 0, false]);

  tracker.recordTurnObservation({ turnNumber: 3, isStreaming: true, promptText: "[HIGH]\nEmit fix", rawVisibleText: "# Sprint CHELAX-WAKE-FIX\n- Root cause verified in module", visibleOutputChars: 56 });
  const realTurn = { turnNumber: 3, isStreaming: false, promptText: "[HIGH]\nEmit fix", explicitErrorText: "Something went wrong", rawVisibleText: "", visibleOutputChars: 0, captureBlocks: [] };
  realTurn.failureVerdict = tracker.classifyTurnFailure(realTurn, false);
  const realSpec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(realTurn, { tracker });
  assert.equal(realSpec.preCodeProse.includes("Root cause verified in module"), true);
});
