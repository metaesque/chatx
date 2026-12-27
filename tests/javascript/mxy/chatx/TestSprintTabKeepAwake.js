import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CdpTabKeepAwake } from "../../../../lib/javascript/mxy/core/chromex/CdpTabKeepAwake.js";
import { SprintTabKeepAwake } from "../../../../lib/javascript/mxy/chatx/SprintTabKeepAwake.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintRuntimeCoordinator } from "../../../../lib/javascript/mxy/chatx/SprintRuntimeCoordinator.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import {
  SprintHeartbeatRegistry,
  executeAttachWorkflowRequest,
  installBackgroundListeners,
} from "../../../../ext/background.js";
import { checkJsDocCoverage } from "../../../../bin/check_chatx.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

function createMockDebuggerChrome({
  attachError = null,
  commandError = null,
  callbackStyle = false,
  commandResponder = null,
} = {}) {
  const calls = [];
  const eventListeners = [];
  const detachListeners = [];
  const removedListeners = [];
  const runtime = { lastError: null };

  const resolveCmd = (target, method, params) => {
    if (typeof commandResponder === "function") {
      const custom = commandResponder(target, method, params);
      if (custom !== undefined) return custom;
    }
    return {};
  };

  const debuggerApi = callbackStyle
    ? {
        attach(target, version, cb) {
          calls.push({ op: "attach", tabId: target.tabId, version });
          if (attachError) { runtime.lastError = { message: attachError }; cb(); runtime.lastError = null; return; }
          cb();
        },
        sendCommand(target, method, params, cb) {
          calls.push({ op: "sendCommand", tabId: target.tabId, method, params });
          if (commandError) { runtime.lastError = { message: commandError }; cb(); runtime.lastError = null; return; }
          cb(resolveCmd(target, method, params));
        },
        detach(target, cb) { calls.push({ op: "detach", tabId: target.tabId }); cb(); },
        onEvent: { addListener(fn) { eventListeners.push(fn); } },
        onDetach: { addListener(fn) { detachListeners.push(fn); } },
      }
    : {
        async attach(target, version) {
          calls.push({ op: "attach", tabId: target.tabId, version });
          if (attachError) throw new Error(attachError);
        },
        async sendCommand(target, method, params) {
          calls.push({ op: "sendCommand", tabId: target.tabId, method, params });
          if (commandError) throw new Error(commandError);
          return resolveCmd(target, method, params);
        },
        async detach(target) { calls.push({ op: "detach", tabId: target.tabId }); },
        onEvent: { addListener(fn) { eventListeners.push(fn); } },
        onDetach: { addListener(fn) { detachListeners.push(fn); } },
      };

  return {
    calls, eventListeners, detachListeners, removedListeners,
    chromeApi: {
      runtime,
      debugger: debuggerApi,
      tabs: { onRemoved: { addListener(fn) { removedListeners.push(fn); } } },
    },
  };
}

test("SprintTabKeepAwake stays <= 160L subclass of CdpTabKeepAwake, satisfies 1-line JSDoc coverage, and acks screencast frames", async () => {
  const jsdoc = checkJsDocCoverage(GEMX_ROOT, {
    files: [
      "lib/javascript/mxy/chatx/SprintTabKeepAwake.js",
      "lib/javascript/mxy/chatx/SprintRuntimeCoordinator.js",
      "ext/background.js",
    ],
    throwOnViolation: true,
  });
  assert.deepEqual(jsdoc.violations, []);

  let fakeNow = 1700000001000;
  const mock = createMockDebuggerChrome();
  const mgr = new SprintTabKeepAwake({ chromeApi: mock.chromeApi, nowFn: () => fakeNow });
  assert.equal(mgr instanceof CdpTabKeepAwake, true);

  const acq = await mgr.acquire(301, { reason: "sprint_start", sprintId: "sp-1" });
  assert.equal(acq.ok, true);
  assert.equal(acq.attached, true);
  assert.equal(acq.screencastActive, false);
  assert.equal(mgr.isHeld(301), true);
  assert.deepEqual(mock.calls, [
    { op: "attach", tabId: 301, version: "1.3" },
    { op: "sendCommand", tabId: 301, method: "Emulation.setFocusEmulationEnabled", params: { enabled: true } },
    { op: "sendCommand", tabId: 301, method: "Page.enable", params: {} },
    { op: "sendCommand", tabId: 301, method: "Page.setWebLifecycleState", params: { state: "active" } },
  ]);

  mock.calls.length = 0;
  const optIn = await mgr.acquire(301, { reason: "sprint_screencast_opt_in", sprintId: "sp-1", enableScreencast: true });
  assert.equal(optIn.ok, true);
  assert.equal(optIn.screencastActive, true);
  assert.deepEqual(mock.calls, [
    {
      op: "sendCommand", tabId: 301, method: "Page.startScreencast",
      params: { format: "jpeg", quality: 1, maxWidth: 64, maxHeight: 64, everyNthFrame: 30 },
    },
  ]);

  mock.calls.length = 0;
  fakeNow = 1700000002500;
  mock.eventListeners[0]({ tabId: 301 }, "Page.screencastFrame", { sessionId: 41 });
  fakeNow = 1700000003750;
  mock.eventListeners[0]({ tabId: 301 }, "Page.screencastFrame", { sessionId: 42 });
  assert.equal(mgr.getTabStatus(301).screencastFramesAcked, 2);

  mock.calls.length = 0;
  const rel = await mgr.syncActive(301, false, { reason: "sprint_paused" });
  assert.equal(rel.ok, true);
  assert.equal(rel.detached, true);
  assert.equal(mgr.isHeld(301), false);
});

test("SprintTabKeepAwake handles external DevTools, canceled_by_user, CDP upload escalation, and GEMX_SHOW_NOTICE banners", async () => {
  const extMock = createMockDebuggerChrome({
    attachError: "Another debugger is already attached to the tab with id: 412.",
    callbackStyle: true,
  });
  const extMgr = new SprintTabKeepAwake({ chromeApi: extMock.chromeApi });
  const extRes = await extMgr.acquire(412, { reason: "cold_stage" });
  assert.equal(extRes.ok, true);
  assert.equal(extRes.externalDebugger, true);
  assert.equal((await extMgr.uploadFilesViaDebugger(412, [{ name: "pack.txt", content: "x" }])).reason, "external_debugger");
  extMock.calls.length = 0;
  await extMgr.release(412, "stage_done");
  assert.equal(extMock.calls.length, 0);

  let mountedNodeId = 0;
  const cdpMock = createMockDebuggerChrome({
    commandResponder(_target, method, params) {
      if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
      if (method === "DOM.querySelector") return { nodeId: mountedNodeId };
      if (method === "Runtime.evaluate") {
        if (String(params?.expression || "").includes("upload-card-button")) {
          mountedNodeId = 77;
          return { result: { value: true } };
        }
        return { result: { value: { ok: true, uploadedCount: 1, method: "Runtime.evaluate:attachOrStageFiles" } } };
      }
      return {};
    },
  });
  const mgr = new SprintTabKeepAwake({ chromeApi: cdpMock.chromeApi });
  await mgr.acquire(701, { reason: "attach_new_tab", explicitStart: true });
  cdpMock.detachListeners[0]({ tabId: 701 }, "canceled_by_user");
  assert.equal(mgr.isSuppressedByUser(701), true);
  await mgr.acquire(701, { reason: "explicit_resume", explicitStart: true });

  const hostRes = await mgr.uploadFilesViaDebugger(
    701,
    [{ name: "pack_a.txt", localPath: "/tmp/metaclaw/pack_a.txt" }],
    { prompt: "[HIGH]\nSeed" }
  );
  assert.equal(hostRes.ok, true);
  assert.equal(hostRes.method, "DOM.setFileInputFiles");
  assert.equal(hostRes.nodeId, 77);

  let stageAttempts = 0;
  const coldRetryRes = await SprintTabKeepAwake.stageWithColdEscalation(702, {
    runStageFn: async () => (++stageAttempts < 2 ? { ok: false, error: "ATTACHMENT_FAILED: saw 0/1 chips" } : { ok: true, staged: true, uploadedCount: 1 }),
    runReadyFn: async () => ({ ok: true }),
    fileSpecs: [{ name: "cold.txt", content: "ok" }],
    isColdTab: true,
    opts: { coldRetryDelayMs: 0 },
  });
  assert.equal(coldRetryRes.ok, true);

  let sentNoticePayload = null;
  const hudNoticeRes = await SprintTabKeepAwake.notifyStageErrorInTab(702, "ATTACHMENT_FAILED", {
    fileSpecs: [{ name: "sprint_6_pack.txt" }],
    chromeApi: { tabs: { sendMessage(_id, payload, cb) { sentNoticePayload = payload; cb({ ok: true }); } } },
    opts: { noticeRetryDelayMs: 0 },
  });
  assert.equal(hudNoticeRes.ok, true);
  assert.equal(hudNoticeRes.via, "hud_notice");
  assert.equal(sentNoticePayload.type, "GEMX_SHOW_NOTICE");
  assert.match(hudNoticeRes.message, /GemX stage failed \(sprint_6_pack\.txt\)/);
});

test("Micro-Sprint 2C-R7: Open New Chat & Stage -> native Submit re-acquires screencast keep-awake and surfaces heartbeat + issue diagnostics", async () => {
  const mock = createMockDebuggerChrome();
  const runtimeListeners = [];
  const heartbeatDeliveries = [];
  const createdTabId = 808;

  const chromeApi = {
    ...mock.chromeApi,
    runtime: { ...mock.chromeApi.runtime, id: "gemx-test-ext", onMessage: { addListener: (fn) => runtimeListeners.push(fn) } },
    tabs: {
      ...mock.chromeApi.tabs,
      async create({ url }) { return { id: createdTabId, url, status: "complete" }; },
      async get(id) { return { id, status: "complete", url: "https://gemini.google.com/app" }; },
      sendMessage(_id, payload, cb) { if (typeof cb === "function") cb({ ok: true, echoed: payload?.type }); return Promise.resolve({ ok: true }); },
    },
    scripting: {
      async executeScript() {
        return [{ result: { ok: true, verified: true, statusCode: "VERIFIED", pageState: "IDLE", staged: true, uploadedCount: 1, email: "wade@hq.example.com", consoleErrors: [] } }];
      },
    },
  };

  const keepAwake = new SprintTabKeepAwake({ chromeApi, nowFn: () => 1700000010000 });
  const heartbeats = new SprintHeartbeatRegistry({
    chromeApi, intervalMs: 60000, sleepFn: () => new Promise(() => {}),
    sendToTabFn: async (tabId, msg) => { heartbeatDeliveries.push({ tabId, msg }); },
  });
  installBackgroundListeners(chromeApi, { heartbeatRegistry: heartbeats, tabKeepAwake: keepAwake });

  const dispatchToBackground = (msg, tabId = createdTabId) =>
    new Promise((resolve) => {
      let asyncHandled = false;
      for (const listener of runtimeListeners) {
        if (listener(msg, { tab: { id: tabId, url: "https://gemini.google.com/app" } }, resolve) === true) asyncHandled = true;
      }
      if (!asyncHandled) resolve({ ok: true });
    });

  const stageOnlyRes = await executeAttachWorkflowRequest(
    {
      target: "new", gear: "HIGH", shouldSend: false, startSprintDiscovery: true,
      seedDiscoveryState: { kind: "seed", seedManifest: { sprint_id: "sp-r7-stage", title: "Stage Only Seed", target_projects: ["chatx"], objective: "Verify native submit re-acquire" } },
      fileSpecs: [{ name: "seed.txt", content: "# SEED\n" }], prompt: "[HIGH]\nSeed discovery prompt",
    },
    { tab: { id: 101, url: "https://gemini.google.com/app" } },
    chromeApi,
    { heartbeatRegistry: heartbeats, tabKeepAwake: keepAwake }
  );
  assert.equal(stageOnlyRes.ok, true);
  assert.equal(keepAwake.isHeld(createdTabId), false);

  mock.detachListeners[0]({ tabId: createdTabId }, "canceled_by_user");
  assert.equal(keepAwake.isSuppressedByUser(createdTabId), true);

  const sentRuntimeMsgs = [];
  const runtimeMessenger = async (msg) => { sentRuntimeMsgs.push(msg); return await dispatchToBackground(msg, createdTabId); };
  const ctrl = new SprintController({ tabId: createdTabId, enableBackgroundHeartbeat: true, runtimeMessenger, sessionStore: null, chromeStorage: null });
  ctrl._launchDriver = async () => {};
  const coordinator = new SprintRuntimeCoordinator({ hud: { sprintController: ctrl, runtimeMessenger, turns: [], els: {}, refreshFromDom() {} }, storage: null });
  coordinator.install();

  ctrl.state.seedManifest = { sprint_id: "sp-r7-stage", title: "Stage Only Seed", target_projects: ["chatx"], objective: "Verify native submit re-acquire" };
  ctrl.state.status = SprintController.STATUS.PAUSED;
  const stagedPrompt = "[HIGH]\nSeed discovery prompt";
  ctrl.recordStagedComposerPrompt(stagedPrompt, { gear: "HIGH", outboundKind: "seed" });
  assert.equal(ctrl.promoteStagedComposerSend(stagedPrompt), true);

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(keepAwake.isHeld(createdTabId), true);
  assert.equal(heartbeats.has(createdTabId), true);
  assert.equal(keepAwake.isSuppressedByUser(createdTabId), false);

  mock.eventListeners[0]({ tabId: createdTabId }, "Page.screencastFrame", { sessionId: 501 });
  mock.eventListeners[0]({ tabId: createdTabId }, "Page.screencastFrame", { sessionId: 502 });
  await heartbeats.tickAll(chromeApi);
  assert.equal(heartbeatDeliveries[0].msg.screencastFramesAcked, 2);

  ctrl.pauseSprint("Operator pause check");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(heartbeats.has(createdTabId), false);
  assert.equal(keepAwake.isHeld(createdTabId), false);

  heartbeats.dispose();
  await keepAwake.releaseAll();
});

test("test_hasDebuggerPermission_optional", async () => {
  let permCalls = 0;
  const noDebuggerChrome = {
    runtime: { lastError: null },
    permissions: {
      async contains() {
        permCalls += 1;
        return true;
      },
    },
  };
  const deniedMgr = new SprintTabKeepAwake({ chromeApi: noDebuggerChrome });
  assert.equal(await SprintTabKeepAwake.hasDebuggerPermission(noDebuggerChrome), false);

  const acqDenied = await deniedMgr.acquire(901, { reason: "interactive" });
  assert.equal(acqDenied.ok, false);
  assert.equal(acqDenied.skipped, true);
  assert.equal(acqDenied.reason, "debugger_permission_not_granted");

  const upDenied = await deniedMgr.uploadFilesViaDebugger(901, [{ name: "a.txt", content: "x" }]);
  assert.equal(upDenied.ok, false);
  assert.equal(upDenied.skipped, true);
  assert.equal(upDenied.reason, "debugger_permission_not_granted");

  const okMock = createMockDebuggerChrome();
  okMock.chromeApi.permissions = {
    async contains() {
      permCalls += 1;
      return false;
    },
  };
  const okMgr = new SprintTabKeepAwake({ chromeApi: okMock.chromeApi });
  assert.equal(await SprintTabKeepAwake.hasDebuggerPermission(okMock.chromeApi), true);
  const acqOk = await okMgr.acquire(901, { reason: "sprint_opt_in" });
  assert.equal(acqOk.ok, true);
  assert.equal(acqOk.attached, true);
  assert.equal(permCalls, 0);
  await okMgr.releaseAll();
});

test("test_requestDebuggerPermission_prompt", async () => {
  let reqCalls = 0;
  const withDebugger = {
    debugger: { attach() {} },
    permissions: {
      request() {
        reqCalls += 1;
        return Promise.resolve(false);
      },
    },
  };
  assert.equal(await SprintTabKeepAwake.requestDebuggerPermission(withDebugger), true);
  assert.equal(await SprintTabKeepAwake.requestDebuggerPermission({}), false);
  assert.equal(reqCalls, 0);
});

test("test_reloadTabAndWaitForEditor_retry", async () => {
  assert.equal(SprintTabKeepAwake.isEditorUnmountedError({ ok: true, error: ".ql-editor" }), false);
  assert.equal(SprintTabKeepAwake.isEditorUnmountedError({ ok: false, error: "Timed out waiting for Gemini .ql-editor." }), true);
  assert.equal(SprintTabKeepAwake.isEditorUnmountedError("Gemini composer editor not ready."), true);
  assert.equal(SprintTabKeepAwake.isEditorUnmountedError("ATTACHMENT_FAILED: saw 0/1 chips"), false);

  const events = [];
  const chromeApi = {
    runtime: { lastError: null },
    tabs: {
      async reload(tabId) { events.push(`reload:${tabId}`); },
      async get(tabId) { events.push(`get:${tabId}`); return { id: tabId, status: "complete" }; },
    },
  };

  let readyCalls = 0;
  const readyRecovered = await SprintTabKeepAwake.ensureEditorReadyWithReload(777, {
    isRetry: true,
    chromeApi,
    sleepFn: async () => {},
    runReadyFn: async () => (++readyCalls === 1
      ? { ok: false, error: "Timed out after 15000ms waiting for Gemini .ql-editor." }
      : { ok: true }),
  });
  assert.equal(readyRecovered.ok, true);
  assert.equal(readyRecovered.tabReloaded, true);
  assert.deepEqual(events, ["reload:777", "get:777"]);

  let nonRetryCalls = 0;
  const nonRetryRes = await SprintTabKeepAwake.ensureEditorReadyWithReload(778, {
    isRetry: false,
    chromeApi,
    runReadyFn: async () => (++nonRetryCalls, { ok: false, error: "Timed out waiting for Gemini .ql-editor." }),
  });
  assert.equal(nonRetryRes.ok, false);
  assert.equal(nonRetryCalls, 1);

  events.length = 0;
  let stageCalls = 0;
  const stageRecovered = await SprintTabKeepAwake.stageWithColdEscalation(779, {
    chromeApi,
    reloadOnEditorUnmount: true,
    waitCompleteFn: async (tid) => { events.push(`wait:${tid}`); },
    onAfterReload: async () => { events.push("afterReload"); },
    runReadyFn: async () => { events.push("ready"); return { ok: true }; },
    runStageFn: async () => {
      stageCalls += 1;
      events.push(`stage:${stageCalls}`);
      return stageCalls === 1
        ? { ok: false, error: "Gemini .ql-editor unmounted before staging." }
        : { ok: true, staged: true, stagedCount: 1 };
    },
    fileSpecs: [{ name: "pack.txt", content: "ok" }],
    prompt: "[HIGH]\nRetry turn",
  });
  assert.equal(stageRecovered.ok, true);
  assert.equal(stageRecovered.tabReloaded, true);
  assert.deepEqual(events, ["stage:1", "reload:779", "wait:779", "ready", "afterReload", "stage:2"]);
});
