import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintTabKeepAwake } from "../../../../lib/javascript/mxy/chatx/SprintTabKeepAwake.js";
import {
  SprintHeartbeatRegistry,
  executeAttachWorkflowRequest,
  executeSprintHandoffRequest,
  executeStageAndSendRequest,
  installBackgroundListeners,
} from "../../../../ext/background.js";

test("installBackgroundListeners registers wmc-gemx-sprint-keepalive ports, preserves active sprints across port drops, and cleans up stopped sprints onDisconnect", () => {
  let connectHandler = null;
  const heartbeats = new SprintHeartbeatRegistry({
    intervalMs: 60000,
    sleepFn: () => new Promise(() => {}),
    sendToTabFn: async () => ({ ok: true }),
  });

  const mockChrome = {
    tabs: { onRemoved: { addListener() {} } },
    runtime: {
      onMessage: { addListener() {} },
      onConnect: {
        addListener(fn) {
          connectHandler = fn;
        },
      },
    },
  };

  installBackgroundListeners(mockChrome, { heartbeatRegistry: heartbeats });
  assert.equal(typeof connectHandler, "function");

  const msgListeners = [];
  const discListeners = [];
  const acks = [];
  const mockPort = {
    name: "wmc-gemx-sprint-keepalive",
    sender: { tab: { id: 515 } },
    postMessage(payload) {
      acks.push(payload);
    },
    onMessage: {
      addListener(fn) {
        msgListeners.push(fn);
      },
    },
    onDisconnect: {
      addListener(fn) {
        discListeners.push(fn);
      },
    },
  };

  connectHandler(mockPort);
  assert.equal(heartbeats.has(515), true);

  // Active ping updates metadata and replies with KEEPALIVE_ACK
  msgListeners[0]({
    type: "KEEPALIVE_PING",
    active: true,
    sprintId: "sprint-2b",
    chatScope: "/app/chat-515",
  });
  assert.equal(acks.length, 1);
  assert.equal(acks[0].type, "KEEPALIVE_ACK");
  assert.equal(acks[0].active, true);
  assert.equal(heartbeats.list()[0].sprintId, "sprint-2b");

  // Transient MV3 port disconnect while sprint is STILL running keeps heartbeat registered
  discListeners[0]();
  assert.equal(heartbeats.has(515), true);

  // Explicit KEEPALIVE_STOP followed by disconnect unregisters cleanly
  msgListeners[0]({ type: "KEEPALIVE_STOP", active: false, stopped: true });
  discListeners[0]();
  assert.equal(heartbeats.has(515), false);
  heartbeats.dispose();
});

test("executeAttachWorkflowRequest seeds zero-touch Stage-0 Sprint Discovery in new ?authuser= tab when startSprintDiscovery is true", async () => {
  const sentTabMessages = [];
  const mockChrome = {
    tabs: {
      async create({ url }) {
        return { id: 808, url, status: "complete" };
      },
      async get(tabId) {
        return { id: tabId, status: "complete", url: "https://gemini.google.com/app?authuser=wade@hq.example.com" };
      },
      sendMessage(tabId, payload, cb) {
        sentTabMessages.push({ tabId, payload });
        if (typeof cb === "function") cb({ ok: true });
      },
    },
    scripting: {
      async executeScript({ func }) {
        const src = String(func);
        if (src.includes("installMainWorldGeminiRuntime")) {
          return [{ result: "1.5.0" }];
        }
        if (src.includes("extractVerifiedAccountIdentity")) {
          return [{ result: { verifiedEmail: "wade@hq.example.com", authUserIndex: "0" } }];
        }
        if (src.includes("waitForEditorReady") || src.includes("waitUntilEditorReady") || src.includes("maxWaitMs")) {
          return [{ result: { ok: true } }];
        }
        if (src.includes("ensureThinking")) {
          return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
        }
        if (src.includes("captureTurnBaseline")) {
          return [{ result: { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" } } }];
        }
        return [{ result: { ok: true, sent: true } }];
      },
    },
    runtime: { lastError: null },
  };

  const res = await executeAttachWorkflowRequest(
    {
      target: "new",
      gear: "HIGH",
      shouldSend: true,
      accountEmail: "wade@hq.example.com",
      fileSpecs: [{ name: "seed_pack.txt", rel_path: "tasks/data/.packs/seed_pack.txt", content: "# pack\n" }],
      prompt: "[HIGH]\nPlan Sprint 3A.",
      startSprintDiscovery: true,
      seedDiscoveryState: {
        seedManifest: {
          sprint_id: "sprint-3a",
          title: "Sprint 3A",
          target_projects: ["hcip"],
          gear: "HIGH",
          autonomy_mode: "yolo",
          max_discovery_turns: 2,
          context_files: ["AGENTS.md"],
          manual_actions: [],
          objective: "Plan Sprint 3A.",
        },
        yoloAutoStart: true,
      },
    },
    { tab: { id: 101, url: "https://gemini.google.com/app" } },
    mockChrome
  );

  assert.equal(res.ok, true);
  assert.equal(res.sent, true);
  assert.equal(res.sprintDiscoverySeeded, true);

  const seedMsgs = sentTabMessages.filter(
    (m) =>
      m.tabId === 808 &&
      (m.payload.type === GemxConfig.MSG.SEED_SPRINT_STATE ||
        m.payload.type === GemxConfig.MSG.SEED_SPRINT_DISCOVERY)
  );
  assert.equal(seedMsgs.length, 1);
  const seeded = seedMsgs[0].payload.seedSprintState || seedMsgs[0].payload.seedDiscoveryState;
  assert.equal(seeded.sent, true);
  assert.equal(seeded.seedManifest.sprint_id, "sprint-3a");
  assert.equal(seeded.yoloAutoStart, true);
});

test("P0-1 & P0-2: GEMX_CAPTURE_TURN_BASELINE passes { ok: false } through un-nested and live SprintController acknowledges GEMX_SEED_SPRINT_STATE on Attempt 1", async () => {
  let msgListener = null;
  let simulateMissingRuntime = true;
  const mockChrome = {
    tabs: { onRemoved: { addListener() {} } },
    runtime: {
      onMessage: {
        addListener(fn) {
          msgListener = fn;
        },
      },
    },
    scripting: {
      async executeScript({ func }) {
        const src = String(func);
        if (src.includes("installMainWorldGeminiRuntime")) {
          return [{ result: "1.5.0" }];
        }
        if (src.includes("captureTurnBaseline")) {
          if (simulateMissingRuntime) {
            return [{ result: { ok: false, error: "__WMC_GEMINI_RUNTIME__.captureTurnBaseline missing in MAIN world." } }];
          }
          return [
            {
              result: {
                userCount: 2,
                modelCount: 2,
                lastUserUid: "u-2",
                lastModelUid: "m-2",
                lastTurnFp: { count: 2, uid: "m-2", head: "ok", tail: "ok", length: 2 },
                ts: 9000,
              },
            },
          ];
        }
        return [{ result: { ok: true } }];
      },
    },
  };

  const { heartbeats } = installBackgroundListeners(mockChrome, { enableComposerRelay: false });
  const errResp = await new Promise((resolve) => {
    msgListener({ type: GemxConfig.MSG.CAPTURE_TURN_BASELINE }, { tab: { id: 303 } }, resolve);
  });
  assert.equal(errResp.ok, false);
  assert.equal(errResp.baseline, undefined);
  assert.match(errResp.error, /captureTurnBaseline missing/);

  simulateMissingRuntime = false;
  const okResp = await new Promise((resolve) => {
    msgListener({ type: GemxConfig.MSG.CAPTURE_TURN_BASELINE }, { tab: { id: 303 } }, resolve);
  });
  assert.equal(okResp.ok, true);
  assert.equal(okResp.baseline.lastModelUid, "m-2");
  assert.equal(okResp.baseline.modelCount, 2);
  heartbeats.dispose();

  let releaseStreamGate;
  const streamGate = new Promise((r) => {
    releaseStreamGate = r;
  });
  const liveCtrl = new SprintController({
    sessionStore: null,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        await streamGate;
        return { ok: false, error: "closed" };
      }
      return { ok: true };
    },
  });

  const handoffHeartbeats = new SprintHeartbeatRegistry({
    intervalMs: 60000,
    sleepFn: () => new Promise(() => {}),
    sendToTabFn: async () => ({ ok: true }),
  });
  const seedSendCalls = [];
  const liveSeedChrome = {
    runtime: { lastError: null },
    tabs: {
      async create({ url }) {
        return { id: 909, url, status: "complete" };
      },
      async get(tabId) {
        return { id: tabId, status: "complete", url: "https://gemini.google.com/app?authuser=wade%40hq.example.com" };
      },
      sendMessage(tabId, payload, cb) {
        if (payload.type === GemxConfig.MSG.SEED_SPRINT_STATE) {
          seedSendCalls.push({ tabId, payload });
          liveCtrl
            .seedStateFromHandoff(payload.seedSprintState)
            .then(() => cb({ ok: true }))
            .catch((e) => cb({ ok: false, error: String(e) }));
          return;
        }
        cb({ ok: true });
      },
    },
    scripting: {
      async executeScript({ func }) {
        const src = String(func);
        if (src.includes("installMainWorldGeminiRuntime")) return [{ result: "1.5.0" }];
        if (src.includes("extractVerifiedAccountIdentity")) {
          return [{ result: { ok: true, identity: { verified: true, conflict: false, email: "wade@hq.example.com" } } }];
        }
        if (src.includes("maxWaitMs")) return [{ result: { ok: true } }];
        if (src.includes("ensureThinkingLevelOnly")) {
          return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
        }
        if (src.includes("captureTurnBaseline")) {
          return [{ result: { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1 } }];
        }
        return [{ result: { ok: true, sent: true } }];
      },
    },
  };

  const handoffRes = await executeSprintHandoffRequest(
    {
      gear: "MED",
      accountEmail: "wade@hq.example.com",
      fileSpecs: [{ name: "pack.txt", safeName: "pack.txt", content: "# pack\n" }],
      prompt: "[MED]\nExecute Batch 1",
      shouldSend: true,
      seedSprintState: {
        plan: {
          sprint_id: "live-ack-sprint",
          title: "Live Attempt-1 Ack Sprint",
          target_projects: ["chatx"],
          batches: [{ id: "1", title: "B1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Go" }],
          currentBatchIndex: 0,
        },
        completedBatchIds: [],
        handoffPrompt: "[MED]\nExecute Batch 1",
        nextGear: "MED",
      },
    },
    { tab: { id: 101, url: "https://gemini.google.com/app" } },
    liveSeedChrome,
    { heartbeatRegistry: handoffHeartbeats }
  );

  assert.equal(handoffRes.ok, true);
  assert.equal(handoffRes.sent, true);
  assert.equal(handoffHeartbeats.has(909), true);
  assert.equal(seedSendCalls.length, 1, "Must acknowledge GEMX_SEED_SPRINT_STATE on Attempt 1 without retrying");
  assert.equal(liveCtrl._loopRunning, true);
  assert.equal(liveCtrl.state.status, SprintController.STATUS.STREAMING);

  liveCtrl.pauseSprint("Done");
  releaseStreamGate();
  await liveCtrl._activeLoopPromise;
  handoffHeartbeats.dispose();
});

test("test_executeSprintHandoff_preSprintKeepAwake", async () => {
  const heartbeats = new SprintHeartbeatRegistry({
    intervalMs: 60000,
    sleepFn: () => new Promise(() => {}),
    sendToTabFn: async () => ({ ok: true }),
  });
  let observedDuringTabLoad = null;
  let nextTabId = 950;
  let failStage = false;
  const dbgAttached = new Set();

  const mockChrome = {
    runtime: { id: "gemx-keepawake-test", lastError: null },
    debugger: {
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
      async attach({ tabId }) {
        dbgAttached.add(tabId);
      },
      async sendCommand() {
        return {};
      },
      async detach({ tabId }) {
        dbgAttached.delete(tabId);
      },
    },
    tabs: {
      onRemoved: { addListener() {} },
      async create({ url }) {
        const id = ++nextTabId;
        return { id, url, status: "loading" };
      },
      async get(tabId) {
        observedDuringTabLoad = {
          heartbeatHeld: heartbeats.has(tabId),
          debuggerHeld: dbgAttached.has(tabId),
        };
        return { id: tabId, status: "complete", url: "https://gemini.google.com/app" };
      },
      sendMessage(_tabId, _payload, cb) {
        if (typeof cb === "function") cb({ ok: true });
      },
    },
    scripting: {
      async executeScript({ func }) {
        const src = String(func);
        if (src.includes("installMainWorldGeminiRuntime")) return [{ result: "1.5.0" }];
        if (src.includes("maxWaitMs")) return [{ result: { ok: true } }];
        if (failStage && src.includes("attachOrStageFiles")) {
          return [{ result: { ok: false, error: "ATTACHMENT_FAILED: simulated cold drop failure" } }];
        }
        return [{ result: { ok: true, sent: true } }];
      },
    },
  };
  const keepAwake = new SprintTabKeepAwake({ chromeApi: mockChrome });

  const discSentRes = await executeAttachWorkflowRequest(
    {
      target: "new",
      gear: "NONE",
      shouldSend: true,
      start_sprint_discovery: true,
      sprintId: "pre-sprint-01",
      fileSpecs: [],
      prompt: "[HIGH]\nPlan pre-SPRINT discovery turn",
    },
    { tab: { id: 101, url: "https://gemini.google.com/app" } },
    mockChrome,
    { heartbeatRegistry: heartbeats, tabKeepAwake: keepAwake }
  );
  assert.equal(discSentRes.ok, true);
  assert.equal(discSentRes.sent, true);
  assert.deepEqual(observedDuringTabLoad, { heartbeatHeld: true, debuggerHeld: true });
  assert.equal(heartbeats.has(951), true);
  assert.equal(keepAwake.isHeld(951), true);

  observedDuringTabLoad = null;
  const discStageOnly = await executeAttachWorkflowRequest(
    {
      target: "new",
      gear: "NONE",
      shouldSend: false,
      start_sprint_discovery: true,
      sprintId: "pre-sprint-stage-only",
      fileSpecs: [],
      prompt: "[HIGH]\nStage-only discovery turn",
    },
    { tab: { id: 101, url: "https://gemini.google.com/app" } },
    mockChrome,
    { heartbeatRegistry: heartbeats, tabKeepAwake: keepAwake }
  );
  assert.equal(discStageOnly.ok, true);
  assert.equal(discStageOnly.sent, false);
  assert.deepEqual(observedDuringTabLoad, { heartbeatHeld: true, debuggerHeld: true });
  assert.equal(heartbeats.has(952), false);
  assert.equal(keepAwake.isHeld(952), false);

  failStage = true;
  const failHandoff = await executeSprintHandoffRequest(
    {
      gear: "NONE",
      shouldSend: true,
      sprintId: "failed-handoff",
      fileSpecs: [{ name: "pack.txt", safeName: "pack.txt", content: "x" }],
      prompt: "Fail stage",
    },
    { tab: { id: 101, url: "https://gemini.google.com/app" } },
    mockChrome,
    { heartbeatRegistry: heartbeats, tabKeepAwake: keepAwake, coldRetryDelayMs: 0 }
  );
  assert.equal(failHandoff.ok, false);
  assert.equal(heartbeats.has(953), false);
  assert.equal(keepAwake.isHeld(953), false);

  await keepAwake.releaseAll("cleanup");
  heartbeats.dispose();
});

test("test_stageAttachHandoff_cleanSlateForwarding", async () => {
  const stagePayloads = [];
  const spawnOpts = [];
  let nextId = 600;
  const mockChrome = {
    runtime: { id: "gemx-clean-slate-test", lastError: null },
    tabs: {
      async create({ url }) { return { id: ++nextId, url, status: "complete" }; },
      async get(tabId) { return { id: tabId, status: "complete", url: "https://gemini.google.com/app" }; },
      sendMessage(_tabId, _msg, cb) { cb?.({ ok: true }); },
    },
    scripting: {
      async executeScript({ func, args }) {
        const fnName = String(func?.name || "");
        const src = String(func);
        if (!Array.isArray(args) || args.length === 0) return [{ result: "1.5.0" }];
        if (fnName === "waitForEditorReadyInMainWorld") return [{ result: { ok: true } }];
        if (fnName === "attachAndPopulateOrSendInMainWorld" || src.includes("Failed staging payload in MAIN world")) {
          stagePayloads.push(args[0]);
          return [{ result: { ok: true, staged: true, stagedCount: (args[0].fileSpecs || []).length, sent: false } }];
        }
        if (fnName === "ensureThinkingInMainWorld") return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
        if (fnName === "captureTurnBaselineInMainWorld") return [{ result: { userCount: 0, modelCount: 0, ts: 1 } }];
        return [{ result: { ok: true, sent: true } }];
      },
    },
  };
  const spawner = {
    async openGeminiTab(opts) {
      spawnOpts.push(opts);
      return { ok: true, tabId: ++nextId };
    },
    async inspectTabForWaf() { return { wafBlocked: false }; },
  };

  const attRes = await executeAttachWorkflowRequest(
    {
      target: "new", gear: "NONE", shouldSend: false, prompt: "[HIGH]\nNew attach",
      fileSpecs: [{ name: "att.txt", content: "1" }],
      queueAcrossBurstWindow: true, exclusiveClaim: true, claimId: "claim-att-1",
    },
    { tab: { id: 10, url: "https://gemini.google.com/app" } },
    mockChrome,
    { safeTabSpawner: spawner }
  );
  assert.equal(attRes.ok, true);
  assert.equal(spawnOpts[0].queueAcrossBurstWindow, true);
  assert.equal(spawnOpts[0].exclusiveClaim, true);
  assert.equal(spawnOpts[0].claimId, "claim-att-1");
  assert.equal(stagePayloads[0].cleanSlate, true);
  assert.equal(stagePayloads[0].clearExistingChips, true);
  assert.equal(stagePayloads[0].replaceDraft, true);
  assert.equal(stagePayloads[0].queueAcrossBurstWindow, true);
  assert.equal(stagePayloads[0].exclusiveClaim, true);
  assert.equal(stagePayloads[0].claimId, "claim-att-1");

  const hndRes = await executeSprintHandoffRequest(
    {
      gear: "MED", shouldSend: false, prompt: "[MED]\nHandoff",
      fileSpecs: [{ name: "hnd.txt", content: "2" }],
      queueAcrossBurstWindow: true, exclusiveClaim: true, claimId: "claim-hnd-2",
    },
    { tab: { id: 10, url: "https://gemini.google.com/app" } },
    mockChrome,
    { safeTabSpawner: spawner }
  );
  assert.equal(hndRes.ok, true);
  assert.equal(spawnOpts[1].queueAcrossBurstWindow, true);
  assert.equal(spawnOpts[1].exclusiveClaim, true);
  assert.equal(spawnOpts[1].claimId, "claim-hnd-2");
  assert.equal(stagePayloads[1].cleanSlate, true);
  assert.equal(stagePayloads[1].clearExistingChips, true);
  assert.equal(stagePayloads[1].replaceDraft, true);
  assert.equal(stagePayloads[1].claimId, "claim-hnd-2");

  const stgRes = await executeStageAndSendRequest(
    {
      tabId: 10, gear: "NONE", shouldSend: false, isSprintTurn: true,
      prompt: "[HIGH]\nSprint turn", fileSpecs: [{ name: "sp.txt", content: "3" }],
      cleanSlate: true, queueAcrossBurstWindow: true, exclusiveClaim: true, claimId: "claim-sp-3",
    },
    { tab: { id: 10 } },
    mockChrome
  );
  assert.equal(stgRes.ok, true);
  assert.equal(stagePayloads[2].cleanSlate, true);
  assert.equal(stagePayloads[2].clearExistingChips, true);
  assert.equal(stagePayloads[2].replaceDraft, true);
  assert.equal(stagePayloads[2].queueAcrossBurstWindow, true);
  assert.equal(stagePayloads[2].exclusiveClaim, true);
  assert.equal(stagePayloads[2].claimId, "claim-sp-3");
});

test("test_executeStageAndSend_coldSyncReload", async () => {
  const mkChrome = ({ failFirstReady = false, failFirstStage = false } = {}) => {
    const order = [];
    let readyCount = 0;
    let stageCount = 0;
    const chromeApi = {
      runtime: { id: "gemx-stage-reload-test", lastError: null },
      tabs: {
        async reload(tabId) { order.push(`tabs.reload:${tabId}`); },
        async get(tabId) { return { id: tabId, status: "complete", url: "https://gemini.google.com/app/c1" }; },
      },
      scripting: {
        async executeScript({ func, args }) {
          const fnName = String(func?.name || "");
          const src = String(func);
          if (!Array.isArray(args) || args.length === 0) return [{ result: "1.5.0" }];
          if (fnName === "waitForEditorReadyInMainWorld" || src.includes("Timed out waiting for Gemini")) {
            readyCount += 1;
            order.push(`ready:${readyCount}`);
            if (failFirstReady && readyCount === 1) {
              return [{ result: { ok: false, error: "Timed out after 15000ms waiting for Gemini .ql-editor." } }];
            }
            return [{ result: { ok: true } }];
          }
          if (src.includes("ensureThinkingLevelOnly")) {
            order.push("picker");
            return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
          }
          if (fnName === "attachAndPopulateOrSendInMainWorld" || src.includes("Failed staging payload in MAIN world")) {
            stageCount += 1;
            order.push(`stage:${stageCount}`);
            if (failFirstStage && stageCount === 1) {
              return [{ result: { ok: false, error: "Gemini .ql-editor unmounted during staging." } }];
            }
            return [{ result: { ok: true, staged: true, stagedCount: (args[0].fileSpecs || []).length, sent: false } }];
          }
          if (fnName === "triggerSendInMainWorld" || src.includes("triggerCurrentPromptSend")) {
            order.push("send");
            return [{ result: { ok: true, sent: true } }];
          }
          return [{ result: { ok: true } }];
        },
      },
    };
    return { chromeApi, order };
  };

  const cold = mkChrome();
  const coldRes = await executeStageAndSendRequest(
    { tabId: 401, gear: "HIGH", isColdTab: true, shouldSend: true, prompt: "[HIGH]\nCold upload", fileSpecs: [{ name: "a.txt", content: "1" }] },
    { tab: { id: 401 } },
    cold.chromeApi
  );
  assert.equal(coldRes.ok && coldRes.sent, true);
  assert.deepEqual(cold.order, ["ready:1", "picker", "stage:1", "send"]);

  const warm = mkChrome();
  const warmRes = await executeStageAndSendRequest(
    { tabId: 402, gear: "MED", isColdTab: false, shouldSend: true, prompt: "[MED]\nWarm upload", fileSpecs: [{ name: "b.txt", content: "2" }] },
    { tab: { id: 402 } },
    warm.chromeApi
  );
  assert.equal(warmRes.ok && warmRes.sent, true);
  assert.deepEqual(warm.order, ["ready:1", "stage:1", "picker", "send"]);

  const readyRetry = mkChrome({ failFirstReady: true });
  const readyRes = await executeStageAndSendRequest(
    { tabId: 403, gear: "HIGH", isRetry: true, shouldSend: true, prompt: "[HIGH]\nRetry after ready unmount", fileSpecs: [] },
    { tab: { id: 403 } },
    readyRetry.chromeApi
  );
  assert.equal(readyRes.ok && readyRes.sent, true);
  assert.deepEqual(readyRetry.order, ["ready:1", "tabs.reload:403", "ready:2", "stage:1", "picker", "send"]);

  const stageRetry = mkChrome({ failFirstStage: true });
  const stageRes = await executeStageAndSendRequest(
    { tabId: 404, gear: "HIGH", isColdTab: true, retryAttempt: 1, shouldSend: true, prompt: "[HIGH]\nRetry after stage unmount", fileSpecs: [{ name: "c.txt", content: "3" }] },
    { tab: { id: 404 } },
    stageRetry.chromeApi
  );
  assert.equal(stageRes.ok && stageRes.sent, true);
  assert.deepEqual(stageRetry.order, ["ready:1", "picker", "stage:1", "tabs.reload:404", "ready:2", "picker", "stage:2", "send"]);
});

test("test_executeAttachWorkflowRequest_warmupTurn1", async () => {
  let nextId = 940;
  const staged = [], pickerReqs = [], seeded = [];
  const chromeApi = {
    runtime: { id: "gemx-warmup-test", lastError: null },
    tabs: {
      async create({ url }) { return { id: ++nextId, url, status: "complete" }; },
      async get(tabId) { return { id: tabId, status: "complete", url: "https://gemini.google.com/app" }; },
      sendMessage(_tabId, msg, cb) { if (msg?.type === GemxConfig.MSG.SEED_SPRINT_STATE) seeded.push(msg.seedSprintState); cb?.({ ok: true }); },
    },
    scripting: {
      async executeScript({ func, args }) {
        const fnName = String(func?.name || ""), src = String(func);
        if (!Array.isArray(args) || args.length === 0) return [{ result: "1.5.0" }];
        if (fnName === "waitForEditorReadyInMainWorld") return [{ result: { ok: true } }];
        if (fnName === "attachAndPopulateOrSendInMainWorld" || src.includes("Failed staging payload in MAIN world")) {
          staged.push(args[0]);
          return [{ result: { ok: true, staged: true, stagedCount: (args[0].fileSpecs || []).length, sent: false } }];
        }
        if (fnName === "ensureThinkingInMainWorld") {
          pickerReqs.push(args[0]);
          return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
        }
        if (fnName === "captureTurnBaselineInMainWorld") return [{ result: { userCount: 0, modelCount: 0, ts: 1 } }];
        return [{ result: { ok: true, sent: true } }];
      },
    },
  };
  const spawner = {
    async openGeminiTab() { return { ok: true, tabId: ++nextId }; },
    async inspectTabForWaf() { return { wafBlocked: false }; },
  };
  const kvPad = "[WMC-KV-PAD v1 chat=root_app: 01=0f74e2 02=bdd565]";
  const basePayload = {
    target: "new", gear: "MED", model: "4 Neon", shouldSend: true, startSprintDiscovery: true,
    packName: "mvip.txt", fileSpecs: [{ name: "mvip.txt", content: "# mvip\n" }],
    prompt: "[MED]\nRun Turn-1 Recon.\n\n" + kvPad,
    seedDiscoveryState: { seedManifest: { sprint_id: "CHELAX-WARMUP-T1", title: "Warmup", target_projects: ["chatx"], max_discovery_turns: 2, objective: "Test" }, autonomyMode: "yolo" },
  };

  const directRes = await executeAttachWorkflowRequest({ ...basePayload, warmupTurn1: false }, { tab: { id: 10, url: "https://gemini.google.com/app" } }, chromeApi, { safeTabSpawner: spawner, skipHumanPace: true });
  assert.equal(directRes.ok && directRes.sent, true);
  assert.equal(staged[0].fileSpecs.length, 1);
  assert.equal(staged[0].prompt.includes("Run Turn-1 Recon."), true);
  assert.equal(seeded[0].status, undefined);

  const warmRes = await executeAttachWorkflowRequest({ ...basePayload, warmupTurn1: true }, { tab: { id: 10, url: "https://gemini.google.com/app" } }, chromeApi, { safeTabSpawner: spawner, skipHumanPace: true });
  assert.deepEqual([warmRes.ok, warmRes.sent, warmRes.warmUpPerformed, warmRes.warmupTurn1], [true, true, true, true]);
  assert.deepEqual(staged[1].fileSpecs, []);
  assert.equal(staged[1].prompt.startsWith("/neon low\nReply ONLY with READY and zero other text."), true);
  assert.equal(staged[1].prompt.includes(kvPad), true);
  assert.deepEqual([pickerReqs[1].targetModel, pickerReqs[1].targetLevel], ["4 Neon", "LOW"]);
  assert.equal(seeded[1].status, "WARMING_TAB");
  assert.equal(seeded[1].discoveryTurnCount, 0);
  assert.equal(seeded[1].maxDiscoveryTurns, 2);
  assert.equal(seeded[1].warmupPending.fileSpecs.length, 1);
  assert.equal(seeded[1].warmupPending.prompt, "[MED]\nRun Turn-1 Recon.");
});
