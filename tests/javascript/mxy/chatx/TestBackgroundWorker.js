import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { GeminiPageRuntime } from "../../../../lib/javascript/mxy/core/chromex/GeminiPageRuntime.js";
import { ExtensionReloader } from "../../../../lib/javascript/mxy/chatx/ExtensionReloader.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { TabPaceIpcGuard } from "../../../../lib/javascript/mxy/chatx/TabPaceIpcGuard.js";
import { checkJsDocCoverage } from "../../../../bin/check_chatx.js";
import { SprintHeartbeatRegistry, CrossTabStreamSemaphore, defaultStreamSemaphore, resolveVerifiedNewChatUrl, verifyExtensionContextPreflight, deduplicateStageFileSpecs, executeAttachWorkflowRequest, executeSprintHandoffRequest, executeStageAndSendRequest, installBackgroundListeners } from "../../../../ext/background.js";
import { installMainWorldSleepBridge, installPreSendThinkingGuard } from "../../../../ext/gemx_bootstrap.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

test("Micro-Sprint 2C-R6: cold-tab ATTACHMENT_FAILED escalates via keepAwake.uploadFilesViaDebugger, and persistent stage failures surface GEMX_SHOW_NOTICE + MAIN-world fallback banner BEFORE debugger release", async () => {
  const order = [];
  let cdpFixedChips = false;
  const chromeEscalated = {
    runtime: { id: "gemx-ext-id" },
    tabs: {
      async create(spec) { order.push("tabs.create:" + spec.url); return { id: 808, status: "complete", url: spec.url }; },
      async get(id) { return { id, status: "complete" }; },
      sendMessage(_tabId, msg, cb) { order.push("sendMessage:" + msg.type); if (typeof cb === "function") cb({ ok: true }); },
    },
    scripting: {
      async executeScript(spec) {
        const fnSrc = String(spec.func);
        if (fnSrc.includes("installMainWorld")) return [{ result: "ok" }];
        if (fnSrc.includes("extractVerifiedAccountIdentity")) return [{ result: { verifiedEmail: "wade@hq.example.com", urlUserIndex: 0 } }];
        if (fnSrc.includes("waitForEditorReady")) { order.push("waitForEditorReady"); return [{ result: { ok: true } }]; }
        if (fnSrc.includes("attachAndPopulateOrSend")) {
          order.push("stage:" + (cdpFixedChips ? "ok" : "fail"));
          return [{ result: cdpFixedChips ? { ok: true, staged: true, uploadedCount: 1, sent: false } : { ok: false, staged: false, error: "ATTACHMENT_FAILED: saw 0/1 chips" } }];
        }
        if (fnSrc.includes("ensureThinkingLevelOnly")) return [{ result: { verified: true, statusCode: "VERIFIED", quotaDowngraded: false, pageState: "IDLE" } }];
        return [{ result: { ok: true } }];
      },
    },
  };
  const keepAwakeStub = {
    isHeld: () => false,
    async acquire(tabId) { order.push("keepAwake.acquire:" + tabId); return { ok: true, attached: true }; },
    async uploadFilesViaDebugger(tabId, specs) { order.push("keepAwake.cdpUpload:" + tabId + ":" + specs.length); cdpFixedChips = true; return { ok: true, uploadedCount: specs.length, method: "DOM.setFileInputFiles" }; },
    async release(tabId, reason) { order.push("keepAwake.release:" + tabId + ":" + reason); return { ok: true, detached: true }; },
  };
  const recovered = await executeAttachWorkflowRequest(
    { target: "new", gear: "HIGH", shouldSend: false, fileSpecs: [{ name: "sprint_6_seed_pack.txt", content: "pack" }], prompt: "[HIGH]\nStage cold tab" },
    { tab: { id: 11, url: "https://gemini.google.com/app" } }, chromeEscalated,
    { tabKeepAwake: keepAwakeStub, coldRetryDelayMs: 0, noticeRetryDelayMs: 0 }
  );
  assert.equal(recovered.ok, true);
  assert.equal(recovered.stagedCount, 1);
  assert.ok(order.includes("keepAwake.cdpUpload:808:1"));

  order.length = 0; cdpFixedChips = false;
  const fakeBodyChildren = [], seededPayloads = [];
  const fakeDoc = {
    body: { appendChild: (el) => fakeBodyChildren.push(el) },
    getElementById: () => null,
    createElement(tag) {
      return { tagName: tag.toUpperCase(), id: "", textContent: "", style: { cssText: "" }, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); }, remove() {} };
    },
  };
  const chromeUnbootedHud = {
    runtime: { id: "gemx-ext-id", lastError: null },
    tabs: {
      async create(spec) { return { id: 909, status: "complete", url: spec.url }; },
      async get(id) { return { id, status: "complete" }; },
      sendMessage(_tabId, msg, cb) {
        order.push("sendMessage:" + msg.type);
        if (msg.type === GemxConfig.MSG.SEED_SPRINT_STATE) seededPayloads.push(msg.seedSprintState);
        if (msg.type === "GEMX_SHOW_NOTICE") { chromeUnbootedHud.runtime.lastError = { message: "Receiving end does not exist." }; cb(); chromeUnbootedHud.runtime.lastError = null; return; }
        cb({ ok: true });
      },
    },
    scripting: {
      async executeScript(spec) {
        const fnSrc = String(spec.func);
        if (fnSrc.includes("wmc-gemx-stage-error-banner")) {
          order.push("fallbackBannerInMainWorld");
          const prevDoc = globalThis.document; globalThis.document = fakeDoc;
          try { return [{ result: spec.func(...(spec.args || [])) }]; } finally { globalThis.document = prevDoc; }
        }
        if (fnSrc.includes("waitForEditorReady")) return [{ result: { ok: true } }];
        if (fnSrc.includes("attachAndPopulateOrSend")) { order.push("stageAttempt"); return [{ result: { ok: false, staged: false, error: "ATTACHMENT_FAILED: Could not verify sprint_6_pack.txt" } }]; }
        return [{ result: "ok" }];
      },
    },
  };
  const keepAwakeFailStub = {
    isHeld: () => false,
    async acquire(tabId) { order.push("keepAwake.acquire:" + tabId); return { ok: true, attached: true }; },
    async uploadFilesViaDebugger(tabId) { order.push("keepAwake.cdpUploadFail:" + tabId); return { ok: false, uploadedCount: 0, error: "no input" }; },
    async release(tabId, reason) { order.push("keepAwake.release:" + tabId + ":" + reason); return { ok: true, detached: true }; },
  };
  const failedHandoff = await executeSprintHandoffRequest(
    { gear: "HIGH", shouldSend: true, fileSpecs: [{ name: "sprint_6_pack.txt", content: "pack" }], prompt: "[HIGH]\nHandoff", seedSprintState: { plan: { sprintId: "sp-6" } } },
    { tab: { id: 11, url: "https://gemini.google.com/app" } }, chromeUnbootedHud,
    { tabKeepAwake: keepAwakeFailStub, coldRetryDelayMs: 0, noticeRetryDelayMs: 0 }
  );
  assert.equal(failedHandoff.ok, false);
  assert.equal(fakeBodyChildren.length, 1);
  assert.equal(fakeBodyChildren[0].id, "wmc-gemx-stage-error-banner");
  assert.equal(fakeBodyChildren[0].attrs["data-gemx-injected"], "1");
  assert.match(fakeBodyChildren[0].children[0].textContent, /sprint_6_pack\.txt/);
  assert.match(fakeBodyChildren[0].children[0].textContent, /ATTACHMENT_FAILED/);
  const bannerIdx = order.indexOf("fallbackBannerInMainWorld"), releaseIdx = order.findIndex((x) => x.startsWith("keepAwake.release:909:"));
  assert.ok(bannerIdx > 0 && releaseIdx > bannerIdx, `Banner (${bannerIdx}) MUST render BEFORE keepAwake.release (${releaseIdx})`);
  assert.equal(seededPayloads.length, 1, "Failed handoff must still seed PAUSED sprint state so tab never orphans");
  assert.equal(seededPayloads[0].status, "PAUSED");
  assert.equal(seededPayloads[0].sent, false);
  assert.equal(seededPayloads[0].pendingOutbound.fileSpecs.length, 1);
});

test("test_executeStageAndSendRequest_relayedSend", async () => {
  const bgSrc = fs.readFileSync(path.join(GEMX_ROOT, "ext/background.js"), "utf8");
  assert.equal(bgSrc.includes("USER_COMPOSER_DRAFT_PRESENT"), false);
  let sendTriggers = 0; const stagePayloads = [];
  const relayedChrome = {
    runtime: { id: "gemx-ext-id" },
    scripting: {
      async executeScript(spec) {
        const fnSrc = String(spec.func);
        if (fnSrc.includes("installMainWorld")) return [{ result: "1.5.0" }];
        if (fnSrc.includes("Timed out waiting for Gemini")) return [{ result: { ok: true } }];
        if (fnSrc.includes("attachOrStageFiles") && fnSrc.includes("injectPromptAndSend")) { stagePayloads.push((spec.args && spec.args[0]) || {}); return [{ result: { ok: true, staged: true, uploadedCount: 0, sent: false } }]; }
        if (fnSrc.includes("ensureThinkingLevelOnly")) return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
        if (fnSrc.includes("triggerCurrentPromptSend")) { sendTriggers += 1; return [{ result: { ok: true } }]; }
        return [{ result: { ok: true } }];
      },
    },
  };
  const res1 = await executeStageAndSendRequest({ mode: "send", isComposerRelay: true, requireEmptyOrExpectedDraft: true, gear: "MED", prompt: "[MED]\nRelayed EXEC output", shouldSend: true }, { tab: { id: 301 } }, relayedChrome);
  assert.deepEqual([res1.ok && res1.staged && res1.sent, res1.userDraftProtected, stagePayloads[0].requireEmptyOrExpectedDraft, sendTriggers], [true, undefined, undefined, 1]);
  const res2 = await executeStageAndSendRequest({ mode: "stage", isComposerRelay: true, gear: "HIGH", prompt: "[HIGH]\nRestage over prior staged GemX prompt", shouldSend: false }, { tab: { id: 302 } }, relayedChrome);
  assert.deepEqual([res2.ok && res2.staged, res2.sent, sendTriggers], [true, false, 1]);
});

test("test_executeStageAndSendRequest_failOpen", async () => {
  const bootSrc = fs.readFileSync(path.join(GEMX_ROOT, "ext/gemx_bootstrap.js"), "utf8");
  assert.equal(bootSrc.includes("evaluateBootstrapGuardFailure"), true);
  let sendTriggers = 0;
  const unvChrome = {
    runtime: { id: "gemx-ext-id" },
    scripting: {
      async executeScript(spec) {
        const s = String(spec.func);
        if (s.includes("installMainWorld")) return [{ result: "1.5.0" }];
        if (s.includes("Timed out waiting for Gemini") || (s.includes("attachOrStageFiles") && s.includes("injectPromptAndSend"))) return [{ result: { ok: true, staged: true, sent: false } }];
        if (s.includes("ensureThinkingLevelOnly")) return [{ result: { verified: false, statusCode: "UNVERIFIED_PICKER_UI", quotaDowngraded: false, pageState: "IDLE", activeSummary: "4 Carbon", pillText: "4 Carbon", pillMounted: true, menuFound: false, activeSlot: "1", logMsg: "Picker UI unverified [pillText='4 Carbon', menuFound=false, activeSlot=1]" } }];
        if (s.includes("triggerCurrentPromptSend")) { sendTriggers += 1; return [{ result: { ok: true } }]; }
        return [{ result: { ok: true } }];
      },
    },
  };
  const heldRes = await executeStageAndSendRequest({ gear: "HIGH", prompt: "[HIGH]\nInteractive Carbon prompt", shouldSend: true }, { tab: { id: 410 } }, unvChrome);
  assert.deepEqual([heldRes.ok, heldRes.sent, heldRes.statusCode, sendTriggers], [false, false, "UNVERIFIED_PICKER_UI", 0]);
  assert.equal(String(heldRes.logMsg || "").includes("activeSlot=1"), true);
  const yoloRes = await executeStageAndSendRequest({ gear: "HIGH", model: "4 Neon", allowFamilySwitch: true, isSprintTurn: true, prompt: "[HIGH]\nYOLO worker", shouldSend: true }, { tab: { id: 411 } }, unvChrome);
  assert.deepEqual([yoloRes.ok, yoloRes.sent, sendTriggers], [false, false, 0]);
  const slashRes = await executeStageAndSendRequest({ gear: "HIGH", prompt: "/carbon high\nExplicit switch", shouldSend: true }, { tab: { id: 412 } }, unvChrome);
  assert.deepEqual([slashRes.ok, slashRes.sent, sendTriggers], [false, false, 0]);
});

function createMockScripting({
  senderEmail = "wade@hq.example.com", targetEmail = "wade@hq.example.com", pickerVerified = true, pickerStatusCode = null,
  quotaDowngraded = false, editorReady = true, stageOk = true, stageError = "", sendOk = true,
  pollPageState = "IDLE", inspectPageStates = null, stagedCalls = [], callLog = [],
}) {
  return {
    async executeScript(opts) {
      const fnSrc = String(opts.func), arg0 = (opts.args && opts.args[0]) || {};
      if (fnSrc.includes("installMainWorld")) return [{ result: "1.5.0" }];
      if (fnSrc.includes("extractVerifiedAccountIdentity")) {
        callLog.push({ step: "accountIdentity", tabId: opts.target.tabId });
        const email = opts.target.tabId === 10 ? senderEmail : targetEmail;
        return [{ result: { ok: true, identity: { verified: Boolean(email), conflict: false, email, gaiaId: "112233445566", userIndex: 1, authuserParam: email, sources: ["wiz_oPEP7c", "one_google_bar"] } } }];
      }
      if (fnSrc.includes("Timed out waiting for Gemini .ql-editor")) { callLog.push({ step: "waitForEditorReady", tabId: opts.target.tabId, maxWaitMs: arg0.maxWaitMs }); return [{ result: editorReady ? { ok: true } : { ok: false, error: "Timed out after 15000ms waiting for Gemini .ql-editor." } }]; }
      if (fnSrc.includes("attachOrStageFiles") && fnSrc.includes("injectPromptAndSend")) {
        callLog.push({ step: "stagePayload", tabId: opts.target.tabId, shouldSend: Boolean(arg0.shouldSend), fileCount: (arg0.fileSpecs || []).length });
        stagedCalls.push({ tabId: opts.target.tabId, payload: arg0 });
        return [{ result: stageOk ? { ok: true, stagedCount: (arg0.fileSpecs || []).length, sent: Boolean(arg0.shouldSend) } : { ok: false, error: stageError || "Quill populate error." } }];
      }
      if (fnSrc.includes("ensureThinkingLevelOnly")) {
        callLog.push({ step: "ensureThinking", fnName: String(opts.func?.name || ""), tabId: opts.target.tabId, targetLevel: arg0.targetLevel || "", targetModel: arg0.targetModel || arg0.model || "", tier: arg0.tier || "", allowFamilySwitch: Boolean(arg0.allowFamilySwitch || arg0.opts?.allowFamilySwitch) });
        return [{ result: { verified: pickerVerified, statusCode: pickerStatusCode || (pickerVerified ? "VERIFIED" : "UNVERIFIED_PICKER_UI"), quotaDowngraded: Boolean(quotaDowngraded), pageState: "IDLE", activeSummary: pickerVerified ? (arg0.targetModel ? `${arg0.targetModel} · ${arg0.targetLevel}` : "High") : "2.5 Flash", logMsg: pickerVerified ? "" : "Picker verification failed." } }];
      }
      if (fnSrc.includes("triggerCurrentPromptSend")) { callLog.push({ step: "triggerSend", tabId: opts.target.tabId }); return [{ result: sendOk ? { ok: true } : { ok: false, error: "Send button disabled." } }]; }
      if (fnSrc.includes("captureTurnBaseline")) { callLog.push({ step: "captureBaseline", tabId: opts.target.tabId }); return [{ result: { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1000 } }]; }
      if (fnSrc.includes("pollTurnStreamState")) return [{ result: { ok: true, pageState: pollPageState } }];
      if (fnSrc.includes("bard-mode-switcher") && fnSrc.includes("getPageState")) {
        const nextState = Array.isArray(inspectPageStates) && inspectPageStates.length > 0 ? inspectPageStates.shift() : pollPageState;
        return [{ result: { ok: true, summary: "High", promptText: "", pageState: nextState } }];
      }
      return [{ result: { ok: true } }];
    },
  };
}

/** Verifies cold picker-before-upload event ordering across attachOrStageFiles mocks. */
class Sprint2cR3StageFirstMockOrderSuite {
  static {
    test("Sprint 2C-R3 B2 repair: executeAttachWorkflowRequest emits SEED_UPLOAD_RECORDS -> ensureThinking -> shouldSend=false -> shouldSend=true", async () => {
      const eventOrder = [];
      const mockChrome = {
        runtime: { id: "gemx-ext-id", lastError: null },
        tabs: {
          async create({ url }) { eventOrder.push(`tabs.create:${url}`); return { id: 505 }; },
          async get() { return { id: 505, status: "complete" }; },
          sendMessage(_tabId, payload, cb) { eventOrder.push(`tabs.sendMessage:${payload.type}`); cb({ ok: true }); },
        },
        scripting: {
          async executeScript({ func, args }) {
            const fnSrc = String(func);
            if (fnSrc.includes("installMainWorldGeminiRuntime") || fnSrc.includes("installMainWorldWellnessAndIdlePatch") || fnSrc.includes("installMainWorldPickerAndIdentity") || fnSrc.includes("installMainWorldSleepBridge")) return [{ result: "1.5.0" }];
            if (fnSrc.includes("Timed out waiting for Gemini")) { eventOrder.push("waitForEditorReady"); return [{ result: { ok: true } }]; }
            if (fnSrc.includes("ensureThinkingLevelOnly")) { eventOrder.push("ensureThinking"); return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }]; }
            if (fnSrc.includes("attachOrStageFiles")) { eventOrder.push(`attachAndPopulate:shouldSend=${Boolean(args[0].shouldSend)}`); return [{ result: { ok: true, stagedCount: (args[0].fileSpecs || []).length, sent: Boolean(args[0].shouldSend) } }]; }
            return [{ result: { ok: true } }];
          },
        },
      };
      const res = await executeAttachWorkflowRequest(
        { target: "new", gear: "MED", shouldSend: true, fileSpecs: [{ name: "pack.txt", safeName: "pack.txt", content: "# PACK" }], prompt: "[MED]\nGo", senderUrl: "https://gemini.google.com/u/2/app/abc" },
        null, mockChrome
      );
      assert.equal(res.ok && res.sent, true);
      assert.deepEqual(eventOrder.slice(1), [
        "waitForEditorReady", "tabs.sendMessage:GEMX_SEED_UPLOAD_RECORDS",
        "ensureThinking", "attachAndPopulate:shouldSend=false", "attachAndPopulate:shouldSend=true",
      ]);
    });
  }
}

/** Verifies Sprint 2C-R5 chrome.debugger pre-hydration keep-awake across attach, handoff, stage-and-send, and listeners. */
class Sprint2cR5BackgroundKeepAwakeSuite {
  static {
    test("Sprint 2C-R5 B3: manifest declares debugger permission, and attach/handoff/stage workflows acquire keep-awake BEFORE waitForEditorReady & stage (releasing when !sentOk and no active sprint)", async () => {
      const { SprintTabKeepAwake } = await import(
        "../../../../lib/javascript/mxy/chatx/SprintTabKeepAwake.js"
      );
      const manifest = JSON.parse(
        fs.readFileSync(path.join(GEMX_ROOT, "manifest.json"), "utf8")
      );
      assert.ok(
        Array.isArray(manifest.permissions) && manifest.permissions.includes("debugger") && !(Array.isArray(manifest.optional_permissions) && manifest.optional_permissions.includes("debugger")),
        "manifest.json permissions must include 'debugger' (not optional_permissions)"
      );

      const timeline = [];
      const detachListeners = [];
      const removedListeners = [];
      let msgListener = null;

      const makeChrome = () => ({
        runtime: {
          id: "gemx-ext-id",
          lastError: null,
          onMessage: {
            addListener(fn) {
              msgListener = fn;
            },
          },
        },
        debugger: {
          async attach(target, ver) {
            timeline.push(`debugger.attach:${target.tabId}:${ver}`);
          },
          async sendCommand(target, method, params) {
            timeline.push(`cdp:${target.tabId}:${method}:${JSON.stringify(params)}`);
            return {};
          },
          async detach(target) {
            timeline.push(`debugger.detach:${target.tabId}`);
          },
          onDetach: {
            addListener(fn) {
              detachListeners.push(fn);
            },
          },
        },
        tabs: {
          async create({ url }) {
            timeline.push(`tabs.create:${url}`);
            return { id: 610, status: "complete", url };
          },
          async get(id) {
            return { id, status: "complete" };
          },
          sendMessage(_tabId, payload, cb) {
            timeline.push(`tabs.sendMessage:${payload.type}`);
            cb({ ok: true });
          },
          onRemoved: {
            addListener(fn) {
              removedListeners.push(fn);
            },
          },
        },
        scripting: {
          async executeScript({ target, func, args }) {
            const fnSrc = String(func);
            if (
              fnSrc.includes("installMainWorldGeminiRuntime") ||
              fnSrc.includes("installMainWorldWellnessAndIdlePatch") ||
              fnSrc.includes("installMainWorldPickerAndIdentity")
            ) {
              return [{ result: "1.5.0" }];
            }
            if (fnSrc.includes("extractVerifiedAccountIdentity")) {
              return [
                {
                  result: {
                    ok: true,
                    identity: { verified: true, conflict: false, email: "wade@hq.example.com" },
                  },
                },
              ];
            }
            if (fnSrc.includes("Timed out waiting for Gemini")) {
              timeline.push(`waitForEditorReady:${target.tabId}:forUpload=${Boolean(args[0]?.forUpload)}`);
              return [{ result: { ok: true } }];
            }
            if (fnSrc.includes("ensureThinkingLevelOnly")) {
              timeline.push(`ensureThinking:${target.tabId}`);
              return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
            }
            if (fnSrc.includes("captureTurnBaseline")) {
              return [{ result: { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1 } }];
            }
            if (fnSrc.includes("attachOrStageFiles") && fnSrc.includes("injectPromptAndSend")) {
              timeline.push(`attachAndPopulate:${target.tabId}:shouldSend=${Boolean(args[0]?.shouldSend)}`);
              return [{ result: { ok: true, stagedCount: (args[0]?.fileSpecs || []).length, sent: false } }];
            }
            if (fnSrc.includes("triggerCurrentPromptSend")) {
              timeline.push(`triggerSend:${target.tabId}`);
              return [{ result: { ok: true, sent: true } }];
            }
            return [{ result: { ok: true } }];
          },
        },
      });

      const mockChrome = makeChrome();
      const hb = new SprintHeartbeatRegistry({ sendToTabFn: async () => ({ ok: true }) });
      const keepAwake = new SprintTabKeepAwake({ chromeApi: mockChrome });
      installBackgroundListeners(mockChrome, { heartbeatRegistry: hb, tabKeepAwake: keepAwake });

      // 1. Open New Chat & Stage (shouldSend: false): acquires keep-awake BEFORE waitForEditorReady & attachAndPopulate, then detaches!
      const stageOnlyAttach = await executeAttachWorkflowRequest(
        {
          target: "new",
          gear: "HIGH",
          shouldSend: false,
          fileSpecs: [{ name: "cold_pack.txt", safeName: "cold_pack.txt", content: "seed" }],
          prompt: "[HIGH]\nStage unsent in background tab",
          senderUrl: "https://gemini.google.com/app",
        },
        { tab: { id: 10, url: "https://gemini.google.com/app" } },
        mockChrome,
        { heartbeatRegistry: hb, tabKeepAwake: keepAwake }
      );
      assert.equal(stageOnlyAttach.ok, true);
      assert.equal(stageOnlyAttach.staged, true);
      assert.equal(stageOnlyAttach.sent, false);
      assert.equal(keepAwake.isHeld(610), false, "Must release debugger keep-awake after unsent Open New Chat & Stage");

      const attachIdx = timeline.indexOf("debugger.attach:610:1.3");
      const lifecycleIdx = timeline.indexOf('cdp:610:Page.setWebLifecycleState:{"state":"active"}');
      const editorIdx = timeline.indexOf("waitForEditorReady:610:forUpload=true");
      const stageIdx = timeline.indexOf("attachAndPopulate:610:shouldSend=false");
      const detachIdx = timeline.indexOf("debugger.detach:610");
      assert.ok(attachIdx >= 0 && lifecycleIdx > attachIdx, "Must enable CDP active lifecycle after debugger.attach");
      assert.ok(editorIdx > lifecycleIdx, "Must acquire keep-awake strictly BEFORE waitForEditorReadyInMainWorld");
      assert.ok(stageIdx > editorIdx, "Must run attachAndPopulateOrSendInMainWorld after waitForEditorReady");
      assert.ok(detachIdx > stageIdx, "Must detach keep-awake after staging when !sentOk and no active sprint");

      // 2. Sprint Handoff (shouldSend: true with seedSprintState): keeps debugger attached after send!
      timeline.length = 0;
      const sentHandoff = await executeSprintHandoffRequest(
        {
          gear: "HIGH",
          shouldSend: true,
          fileSpecs: [{ name: "sprint_seed.txt", safeName: "sprint_seed.txt", content: "s" }],
          prompt: "[HIGH]\nLaunch Turn 1",
          seedSprintState: { plan: { sprint_id: "sp-keep-awake" } },
        },
        { tab: { id: 10, url: "https://gemini.google.com/app" } },
        mockChrome,
        { heartbeatRegistry: hb, tabKeepAwake: keepAwake }
      );
      assert.equal(sentHandoff.ok, true);
      assert.equal(sentHandoff.sent, true);
      assert.equal(keepAwake.isHeld(610), true, "Must retain debugger keep-awake while seeded sprint is active");
      assert.equal(timeline.includes("debugger.detach:610"), false);

      // 3. Runtime GEMX_SYNC_TAB_KEEP_AWAKE inactive transition (pause/halt/stop/complete) detaches cleanly
      const syncOff = await new Promise((resolve) => {
        msgListener(
          { type: SprintTabKeepAwake.MSG_SYNC, active: false, reason: "sprint_paused" },
          { tab: { id: 610 } },
          resolve
        );
      });
      assert.equal(syncOff.ok, true);
      assert.equal(syncOff.detached, true);
      assert.equal(keepAwake.isHeld(610), false);

      // 4. executeStageAndSendRequest acquires before editor ready and releases when !sentOk and no active sprint
      timeline.length = 0;
      const stageUnsentTab = await executeStageAndSendRequest(
        {
          gear: "MED",
          shouldSend: false,
          fileSpecs: [{ name: "repair.txt", content: "log" }],
          prompt: "[MED]\nUnsent draft",
          explicitStart: true,
        },
        { tab: { id: 720 } },
        mockChrome,
        { heartbeatRegistry: hb, tabKeepAwake: keepAwake }
      );
      assert.equal(stageUnsentTab.ok, true);
      assert.equal(stageUnsentTab.sent, false);
      assert.equal(keepAwake.isHeld(720), false);
      assert.ok(
        timeline.indexOf("debugger.attach:720:1.3") <
          timeline.indexOf("waitForEditorReady:720:forUpload=true")
      );
      assert.ok(timeline.includes("debugger.detach:720"));
      hb.dispose();
    });
  }
}

test("Sprint 2C-R Batch 4: SprintHeartbeatRegistry schedules chrome.alarms wakeups, wakes registered tabs on onAlarm, and clears alarm when empty", async () => {
  const createdAlarms = [];
  const clearedAlarms = [];
  const alarmListeners = [];
  const wokenTabs = [];

  const mockChrome = {
    alarms: {
      create(name, info) {
        createdAlarms.push({ name, info });
      },
      async clear(name) {
        clearedAlarms.push(name);
        return true;
      },
      onAlarm: {
        addListener(fn) {
          alarmListeners.push(fn);
        },
      },
    },
    runtime: {
      onMessage: {
        addListener() {},
      },
    },
  };

  const hb = new SprintHeartbeatRegistry({
    intervalMs: 60000,
    sleepFn: async () => new Promise(() => {}),
    sendToTabFn: async (tabId, msg) => {
      wokenTabs.push({ tabId, seq: msg.tickSeq });
      return { ok: true };
    },
  });

  installBackgroundListeners(mockChrome, { heartbeatRegistry: hb });
  assert.equal(alarmListeners.length, 1);

  hb.register(91, { sprintId: "sp-alarm-91", chatScope: "/app/c91" });
  hb.register(92, { sprintId: "sp-alarm-92", chatScope: "/app/c92" });
  assert.equal(createdAlarms.length, 1);
  assert.equal(createdAlarms[0].name, "wmc-gemx-sprint-heartbeat");
  assert.equal(createdAlarms[0].info.periodInMinutes, 0.5);

  alarmListeners[0]({ name: "wmc-gemx-sprint-heartbeat" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(wokenTabs.length, 2);

  hb.unregister(91);
  assert.equal(clearedAlarms.length, 0);

  hb.unregister(92);
  assert.deepEqual(clearedAlarms, ["wmc-gemx-sprint-heartbeat"]);
  hb.dispose();
});

test("SprintHeartbeatRegistry drives unthrottled ticks, evicts closed tabs, and stops when empty", async () => {
  const sentTicks = []; let sleepCalls = 0;
  const registry = new SprintHeartbeatRegistry({
    intervalMs: 250,
    sleepFn: async () => { sleepCalls += 1; await new Promise((r) => setTimeout(r, 5)); },
    sendToTabFn: async (tabId, msg) => {
      if (tabId === 404) throw new Error("No tab with id: 404.");
      sentTicks.push({ tabId, msg });
      if (sentTicks.length >= 2) registry.unregister(tabId);
      return { ok: true };
    },
  });
  registry.register(21, { sprintId: "sprint-hb", chatScope: "/app/c21" });
  registry.register(404, { sprintId: "sprint-dead" });
  const hbDeadline = Date.now() + 2000;
  while ((registry.has(404) || registry.has(21)) && Date.now() < hbDeadline) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([registry.has(404), registry.has(21), sentTicks.length >= 2, sleepCalls >= 2], [false, false, true, true]);
  registry.dispose();

  const timers = new Map(), detached = []; let tidSeq = 1, hungSends = 0;
  const keepAwake = { async release(id, reason) { detached.push({ id, reason }); } };
  const ipcGuard = new TabPaceIpcGuard({
    keepAwake,
    setTimeoutFn: (fn, ms) => { const k = tidSeq++; timers.set(k, { fn, ms }); return k; },
    clearTimeoutFn: (k) => { timers.delete(k); },
  });
  const hungReg = new SprintHeartbeatRegistry({ intervalMs: 60000, tabKeepAwake: keepAwake, ipcGuard, sendToTabFn: () => { hungSends += 1; return new Promise(() => {}); } });
  hungReg.register(99, { sprintId: "sp-hung" });
  const firstTick = hungReg.tickAll();
  assert.equal(Array.from(timers.values())[0].ms, 4000);
  for (const t of Array.from(timers.values())) await t.fn();
  const r1 = await firstTick, r2 = await hungReg.tickAll();
  assert.deepEqual([r1.paused, r2.paused, hungSends, detached], [[99], [99], 1, [{ id: 99, reason: "ipc_timeout_hung_tab" }]]);
  hungReg.dispose();
});

test("CrossTabStreamSemaphore defaults to disabled and enforces FIFO queueing + overrideNow when manually enabled", async () => {
  assert.equal(defaultStreamSemaphore.enabled, false);
  const disabledSem = new CrossTabStreamSemaphore();
  assert.equal(disabledSem.enabled, false);
  const b1 = await disabledSem.acquire(11, { gear: "HIGH", kind: "sprint" });
  const b2 = await disabledSem.acquire(12, { gear: "HIGH", kind: "manual" });
  assert.equal(b1.acquired, true);
  assert.equal(b1.bypassed, true);
  assert.equal(b2.acquired, true);
  assert.equal(b2.bypassed, true);
  assert.equal(disabledSem.getStatus(11).holdsLease, false);

  let fakeNow = 10000;
  const sem = new CrossTabStreamSemaphore({
    enabled: true,
    maxConcurrentStreams: 1,
    leaseTtlMs: 60000,
    nowFn: () => fakeNow,
  });

  const a1 = await sem.acquire(101, { gear: "HIGH", kind: "sprint" });
  assert.equal(a1.acquired, true);

  const p102 = sem.acquire(102, { gear: "HIGH", kind: "sprint" });
  const p103 = sem.acquire(103, { gear: "HIGH", kind: "manual" });
  await Promise.resolve();
  assert.deepEqual(sem.getStatus(102).queuedTabIds, [102, 103]);

  fakeNow = 12500;
  const ov = sem.overrideNow(103);
  assert.equal(ov.overridden, true);
  await p103;

  sem.release(103, "done");
  fakeNow = 15000;
  sem.release(101, "stream_complete");
  const r102 = await p102;
  assert.equal(r102.acquired, true);
});

test("Hidden-tab GeminiPageRuntime sleep >= 5ms bridges via CustomEvent while executeInMainWorld preserves 4-call contract", async () => {
  const mainWorldCalls = [];
  await GeminiPageRuntime.executeInMainWorld(
    12,
    () => ({ ok: true }),
    {},
    {
      async executeScript(opts) {
        mainWorldCalls.push(opts);
        if (opts.func === GeminiPageRuntime.getMainWorldBootstrap()) {
          return [{ result: GeminiPageRuntime.VERSION }];
        }
        return [{ result: { ok: true } }];
      },
    }
  );
  assert.equal(mainWorldCalls.length, 4);

  const attrs = new Map();
  const winListeners = new Map();
  const sleepWorkerCalls = [];

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.detail = init.detail !== undefined ? init.detail : null;
    }
  }

  const mockDoc = {
    hidden: true,
    documentElement: {
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
      return true;
    },
  };

  let slowSetTimeoutUsed = 0;
  const mockWin = {
    document: mockDoc,
    CustomEvent: MockCustomEvent,
    setTimeout: (fn, ms) => {
      if (Number(ms) >= 5 && Number(ms) < 5000 && mockDoc.hidden) slowSetTimeoutUsed += 1;
      return setTimeout(fn, Math.min(20, Number(ms) || 0));
    },
    clearTimeout: (h) => clearTimeout(h),
    addEventListener: mockDoc.addEventListener.bind(mockDoc),
    removeEventListener(type, fn) {
      const list = (winListeners.get(type) || []).filter((f) => f !== fn);
      winListeners.set(type, list);
    },
    dispatchEvent: mockDoc.dispatchEvent.bind(mockDoc),
  };

  const bridgeHandle = installMainWorldSleepBridge({
    doc: mockDoc,
    win: mockWin,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.SLEEP_MS) {
        sleepWorkerCalls.push(msg.ms);
      }
      return { ok: true };
    },
  });

  const ctx = vm.createContext({
    window: mockWin,
    document: mockDoc,
    CustomEvent: MockCustomEvent,
    setTimeout: (...args) => mockWin.setTimeout(...args),
    clearTimeout: (...args) => mockWin.clearTimeout(...args),
    Date,
    Math,
    Promise,
  });
  vm.runInContext(
    `(${GeminiPageRuntime.getMainWorldSleepBootstrap().toString()})();` +
      `(${GeminiPageRuntime.getMainWorldBootstrap().toString()})();` +
      `(${GeminiPageRuntime.getMainWorldWellnessBootstrap().toString()})();`,
    ctx
  );

  await vm.runInContext(`window.__WMC_GEMINI_RUNTIME__.sleep(75)`, ctx);
  assert.deepEqual(sleepWorkerCalls, [75]);
  assert.equal(slowSetTimeoutUsed, 0);

  await vm.runInContext(`window.__WMC_GEMINI_RUNTIME__.sleep(15)`, ctx);
  assert.deepEqual(sleepWorkerCalls, [75, 15]);
  assert.equal(slowSetTimeoutUsed, 0);

  await vm.runInContext(`window.__WMC_GEMINI_RUNTIME__.sleep(4)`, ctx);
  assert.deepEqual(sleepWorkerCalls, [75, 15]);

  mockDoc.hidden = false;
  await vm.runInContext(`window.__WMC_GEMINI_RUNTIME__.sleep(60)`, ctx);
  assert.deepEqual(sleepWorkerCalls, [75, 15]);

  bridgeHandle.dispose();
});

test("SprintController retries EDITOR_BUSY across active STREAMING polls up to 90s without pausing and stops after 1 retry when already IDLE", async () => {
  const sleepCalls = [];
  const statusHistory = [];
  let busyPollsRemaining = 4;
  let stageAttempts = 0;

  const manifest = {
    sprint_id: "sp-zero-pause-busy",
    title: "Zero Pause Busy Retry",
    target_projects: ["tasks"],
    batches: [
      {
        id: "1",
        title: "Write ok.txt",
        gear: "MED",
        expected_files: ["tasks/data/ok.txt"],
        run_tests: false,
        prompt: "Write ok.txt.",
      },
    ],
  };

  const ctrl = new SprintController({
    sessionStore: null,
    editorBusyRetryDelayMs: 1500,
    editorBusyTimeoutMs: 90000,
    onStateChange: (st) => statusHistory.push(st.status),
    getTurns: () => [
      {
        turnNumber: 1,
        isStreaming: false,
        hasBottomActionBar: true,
        visibleOutputChars: 120,
        captureBlocks: [
          {
            blockId: "b1",
            isCaptureBlock: true,
            allTagsClosed: true,
            channels: ["FILE"],
            filePaths: ["tasks/data/ok.txt"],
            rawText: "[FILE:tasks/data/ok.txt]\nok\n[/FILE:tasks/data/ok.txt]",
          },
        ],
      },
    ],
    bridge: {
      reconcileSprint: async () => ({
        ok: true,
        data: { verified_files: [], missing_files: ["tasks/data/ok.txt"], pending_parts: [] },
      }),
      ingestCapture: async () => ({
        ok: true,
        status: 200,
        data: { counts: { FILE: 1 }, written_files: ["tasks/data/ok.txt"], updated_sha12: {} },
      }),
      runTests: async () => ({
        ok: true,
        status: 200,
        data: { test_result: { ran: true, ok: true, projects: ["tasks"] } },
      }),
      completeSprint: async () => ({ ok: true, data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" } }),
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.SLEEP_MS) {
        sleepCalls.push(msg.ms);
        return { ok: true };
      }
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1000 };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        stageAttempts += 1;
        assert.equal(msg.enforceStreamSemaphore, false);
        if (busyPollsRemaining > 0) {
          return {
            ok: false,
            sent: false,
            statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY,
            pageState: "STREAMING",
            logMsg: "Gemini page state is STREAMING.",
          };
        }
        return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        if (busyPollsRemaining > 0) {
          busyPollsRemaining -= 1;
          return {
            pageState: busyPollsRemaining > 0 ? "STREAMING" : "IDLE",
            hasNewModelTurn: false,
          };
        }
        return {
          pageState: "COMPLETE",
          hasNewUserTurn: true,
          hasNewModelTurn: true,
          stopVisible: false,
          thinkingActive: false,
          hasBottomActionBar: true,
          visibleChars: 120,
          thoughtChars: 0,
          activeErrorTexts: [],
        };
      }
      return { ok: true };
    },
  });

  await ctrl.startSprintFromManifest(manifest);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
  assert.equal(statusHistory.includes(SprintController.STATUS.PAUSED), false);
  assert.equal(stageAttempts, 2);
  assert.equal(sleepCalls.filter((ms) => ms === 1500).length, 4);

  let idleBusyCalls = 0;
  const ctrlIdleStuck = new SprintController({
    sessionStore: null,
    editorBusyRetryDelayMs: 500,
    sleepFn: async () => {},
    bridge: {
      reconcileSprint: async () => ({
        ok: true,
        data: { verified_files: [], missing_files: ["tasks/data/ok.txt"], pending_parts: [] },
      }),
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1000 };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        return { hasNewModelTurn: false, stopVisible: false, thinkingActive: false };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        idleBusyCalls += 1;
        return {
          ok: false,
          sent: false,
          statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY,
          pageState: "STREAMING",
          logMsg: "Editor stayed STREAMING.",
        };
      }
      return { ok: true };
    },
  });
  await ctrlIdleStuck.startSprintFromManifest(manifest);
  assert.equal(idleBusyCalls, 2);
  assert.equal(ctrlIdleStuck.state.status, SprintController.STATUS.PAUSED);
});

test("Verified account handoffs prefer same-origin /u/N URLs, fall back to ?authuser=email, and halt unsent on account mismatch", async () => {
  const createdUrls = [];
  const stagedCalls = [];
  const seededSprintPayloads = [];

  const makeChrome = (targetEmail) => ({
    runtime: { lastError: null },
    tabs: {
      async create({ url }) {
        createdUrls.push(url);
        return { id: 55, status: "complete", url };
      },
      async get(id) {
        return { id, status: "complete" };
      },
      sendMessage(_tabId, msg, cb) {
        if (msg.type === GemxConfig.MSG.SEED_SPRINT_STATE) {
          seededSprintPayloads.push(msg.seedSprintState);
        }
        cb({ ok: true });
      },
    },
    scripting: createMockScripting({
      senderEmail: "wade@hq.example.com",
      targetEmail,
      stagedCalls,
    }),
  });

  const chromeMatch = makeChrome("wade@hq.example.com");
  const resolved = await resolveVerifiedNewChatUrl({
    senderTabId: 10,
    senderUrl: "https://gemini.google.com/u/2/app/xyz",
    chromeApi: chromeMatch,
  });
  assert.equal(resolved.newChatUrl, "https://gemini.google.com/u/1/app");
  assert.equal(resolved.expectedEmail, "wade@hq.example.com");

  const resolvedExplicit = await resolveVerifiedNewChatUrl({
    senderTabId: 10,
    senderUrl: "https://gemini.google.com/app/xyz",
    explicitAccountEmail: "wade@hq.example.com",
    chromeApi: chromeMatch,
  });
  assert.equal(resolvedExplicit.newChatUrl, "https://gemini.google.com/app?authuser=wade%40hq.example.com");

  const attachOk = await executeAttachWorkflowRequest(
    {
      target: "new",
      gear: "MED",
      fileSpecs: [{ name: "pack.txt", safeName: "pack.txt" }],
      prompt: "[MED]\nProceed",
      shouldSend: true,
    },
    { tab: { id: 10, url: "https://gemini.google.com/u/2/app/xyz" } },
    chromeMatch
  );
  assert.equal(attachOk.ok, true);
  assert.equal(attachOk.sent, true);

  const chromeMismatch = makeChrome("personal.wrong@gmail.com");
  const sprintMismatch = await executeSprintHandoffRequest(
    {
      gear: "HIGH",
      fileSpecs: [{ name: "sprint_pack.txt", safeName: "sprint_pack.txt" }],
      prompt: "[HIGH]\nBatch 1 prompt",
      shouldSend: true,
      seedSprintState: { plan: { sprintId: "sprint-auth-guard" } },
    },
    { tab: { id: 10, url: "https://gemini.google.com/u/2/app/xyz" } },
    chromeMismatch
  );
  assert.equal(sprintMismatch.ok, false);
  assert.equal(sprintMismatch.accountMismatch, true);
  assert.equal(sprintMismatch.staged, true);
  assert.equal(sprintMismatch.sent, false);
});

test("Background listeners auto-release manual leases via DOM-idle polling, respect OO ratchets, and pass JSDoc checks", async () => {
  const countLines = (src) => src.replace(/\r\n/g, "\n").split("\n").length - (src.endsWith("\n") ? 1 : 0);
  const bootstrapSrc = fs.readFileSync(path.join(GEMX_ROOT, "ext/gemx_bootstrap.js"), "utf8");
  assert.ok(countLines(bootstrapSrc) <= 970, "gemx_bootstrap.js exceeds 970-line ratchet");
  const runtimeSrc = fs.readFileSync(
    path.join(GEMX_ROOT, "../core/lib/javascript/mxy/core/chromex/GeminiPageRuntime.js"),
    "utf8"
  );
  assert.ok(countLines(runtimeSrc) <= 3570, "GeminiPageRuntime.js exceeds 3570-line ratchet");
  const bgSrc = fs.readFileSync(path.join(GEMX_ROOT, "ext/background.js"), "utf8");
  assert.ok(countLines(bgSrc) <= 1770, "background.js exceeds 1770-line ratchet");

  let msgHandler = null;
  let removedHandler = null;
  const stagedCalls = [];
  const releasedLeaseCalls = [];
  const inspectStates = ["STREAMING", "IDLE"];
  const mockChrome = {
    runtime: {
      onMessage: {
        addListener(fn) {
          msgHandler = fn;
        },
      },
    },
    tabs: {
      onRemoved: {
        addListener(fn) {
          removedHandler = fn;
        },
      },
    },
    scripting: createMockScripting({
      pollPageState: "COMPLETE",
      inspectPageStates: inspectStates,
      stagedCalls,
    }),
  };

  const hb = new SprintHeartbeatRegistry({ sendToTabFn: async () => ({ ok: true }) });
  const sem = new CrossTabStreamSemaphore({ enabled: false, maxConcurrentStreams: 1 });
  installBackgroundListeners(mockChrome, {
    heartbeatRegistry: hb,
    streamSemaphore: sem,
    idlePollGraceMs: 0,
    idlePollIntervalMs: 10,
    sleepFn: async (ms) => new Promise((r) => setTimeout(r, Math.min(10, Number(ms) || 1))),
    bridgeClient: {
      async releaseLeases(opts) {
        releasedLeaseCalls.push(opts);
        return { ok: true };
      },
    },
  });

  const defaultStageRes = await executeStageAndSendRequest(
    {
      gear: "HIGH",
      prompt: "[HIGH]\nIndependent tab send",
      shouldSend: true,
      enforceStreamSemaphore: true,
      isSprintTurn: true,
    },
    { tab: { id: 77 } },
    mockChrome,
    { streamSemaphore: sem }
  );
  assert.equal(defaultStageRes.ok, true);
  assert.equal(defaultStageRes.sent, true);
  assert.equal(sem.getStatus(77).holdsLease, false);

  msgHandler(
    { type: GemxConfig.MSG_SET_STREAM_SEMAPHORE, enabled: true },
    { tab: { id: 77 } },
    () => {}
  );
  assert.equal(sem.enabled, true);

  await new Promise((resolve) => {
    msgHandler(
      { type: GemxConfig.MSG.ACQUIRE_STREAM_SLOT, gear: "HIGH", kind: "manual_high" },
      { tab: { id: 88 } },
      (resp) => {
        assert.equal(resp.acquired, true);
        resolve();
      }
    );
  });
  assert.equal(sem.getStatus(88).holdsLease, true);
  const leaseDeadline = Date.now() + 2000;
  while (sem.getStatus(88).holdsLease && Date.now() < leaseDeadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(sem.getStatus(88).holdsLease, false);

  msgHandler(
    { type: GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT, sprintId: "s77" },
    { tab: { id: 77 } },
    () => {}
  );
  assert.equal(hb.has(77), true);
  removedHandler(77);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hb.has(77), false);
  assert.equal(releasedLeaseCalls.length, 1);
  hb.dispose();

  await sem.acquire(201, { gear: "HIGH", kind: "sprint" });
  const keyListeners = [];
  const editorNode = {
    innerText: "[HIGH]\nQueued turn",
    closest: (sel) => (sel.includes(".ql-editor") ? editorNode : null),
  };
  const guardDefault = installPreSendThinkingGuard({
    doc: {
      documentElement: { getAttribute: () => null },
      activeElement: editorNode,
      querySelector: () => editorNode,
      addEventListener() {},
    },
    win: { addEventListener() {} },
    hud: {},
    runtimeMessenger: async () => ({ ok: true }),
  });
  assert.equal(guardDefault.isStreamSemaphoreEnabled(), false);

  installPreSendThinkingGuard({
    doc: {
      documentElement: { getAttribute: () => null },
      activeElement: editorNode,
      querySelector: () => editorNode,
      addEventListener() {},
    },
    win: {
      addEventListener(type, fn) {
        if (type === "keydown") keyListeners.push(fn);
      },
    },
    hud: {
      showNotice() {},
      async triggerReportIssue() {},
      async triggerUiSnapshot() {},
    },
    enableStreamSemaphore: true,
    runtimeMessenger: async (m) => {
      if (m.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
        return { verified: true, statusCode: "VERIFIED" };
      }
      if (m.type === GemxConfig.MSG.GET_STREAM_SEMAPHORE_STATUS) {
        return { ok: true, ...sem.getStatus(202) };
      }
      if (m.type === GemxConfig.MSG.ACQUIRE_STREAM_SLOT) {
        return await sem.acquire(202, { gear: "HIGH", kind: "manual_high", wait: true });
      }
      if (m.type === GemxConfig.MSG.OVERRIDE_STREAM_SLOT) {
        return sem.overrideNow(202, { gear: "HIGH" });
      }
      return { ok: true };
    },
  });

  keyListeners[0]({
    key: "Enter",
    code: "Enter",
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sem.getStatus(202).queuePosition, 1);

  const jsdocRes = checkJsDocCoverage(GEMX_ROOT, {
    files: [
      "lib/javascript/mxy/chatx/HodoBridgeClient.js",
      "ext/background.js",
      "ext/gemx_bootstrap.js",
    ],
    throwOnViolation: true,
  });
  assert.equal(jsdocRes.checkedFiles, 3);
  assert.deepEqual(jsdocRes.violations, []);
});

test("Sprint 2C-R3 B2: Stage-First Picker-Second order stages deduplicated files + prompt BEFORE picker check, preserves unsent composer + releases lease on failure, and withholds sprint state on stage failure", async () => {
  const deduped = deduplicateStageFileSpecs([
    { name: "sprint_pack.txt", content: "v1" },
    { name: "dir/SPRINT_PACK.TXT", content: "dup" },
    { name: "config.json", content: "{}" },
    { safeName: "config.json.txt", content: "dup2" },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].content, "v1");
  assert.equal(deduped[1].name, "config.json");

  const sem = new CrossTabStreamSemaphore({ enabled: true, maxConcurrentStreams: 1 });
  const callLog1 = [], stagedCalls1 = [];
  const unverifiedRes = await executeStageAndSendRequest(
    { gear: "HIGH", fileSpecs: [{ name: "pack.txt", content: "a" }, { name: "PACK.txt", content: "b" }], prompt: "[HIGH]\nRun Batch 2", shouldSend: true, enforceStreamSemaphore: true, isSprintTurn: true },
    { tab: { id: 41 } },
    { runtime: { id: "gemx-ext-id" }, scripting: createMockScripting({ pickerVerified: false, pickerStatusCode: "UNVERIFIED_PICKER_UI", stagedCalls: stagedCalls1, callLog: callLog1 }) },
    { streamSemaphore: sem }
  );
  assert.equal(unverifiedRes.ok, false);
  assert.equal(unverifiedRes.staged, true);
  assert.equal(unverifiedRes.stagedCount, 1);
  assert.equal(unverifiedRes.sent, false);
  assert.equal(unverifiedRes.statusCode, "UNVERIFIED_PICKER_UI");
  assert.equal(sem.getStatus(41).holdsLease, false, "Must release stream lease when picker fails");
  assert.deepEqual(callLog1.map((c) => c.step), ["waitForEditorReady", "stagePayload", "ensureThinking"]);
  assert.equal(callLog1[0].maxWaitMs, 15000);
  assert.equal(stagedCalls1[0].payload.shouldSend, false);

  const callLog2 = [];
  const sentRes = await executeStageAndSendRequest(
    { gear: "MED", fileSpecs: [{ name: "slice.txt", content: "code" }], prompt: "[MED]\nApply patch", shouldSend: true },
    { tab: { id: 42 } },
    { runtime: { id: "gemx-ext-id" }, scripting: createMockScripting({ pickerVerified: true, callLog: callLog2 }) }
  );
  assert.equal(sentRes.ok, true);
  assert.equal(sentRes.staged, true);
  assert.equal(sentRes.sent, true);
  assert.deepEqual(callLog2.map((c) => c.step), ["waitForEditorReady", "stagePayload", "ensureThinking", "triggerSend"]);

  const attachLog = [];
  const attachQuota = await executeAttachWorkflowRequest(
    { target: "current", gear: "HIGH", fileSpecs: [{ name: "a.txt", content: "1" }, { name: "a.txt", content: "2" }], prompt: "[HIGH]\nInspect", shouldSend: true },
    { tab: { id: 43, url: "https://gemini.google.com/app/abc" } },
    { runtime: { id: "gemx-ext-id" }, scripting: createMockScripting({ pickerVerified: false, pickerStatusCode: "QUOTA_DOWNGRADED", quotaDowngraded: true, callLog: attachLog }) }
  );
  assert.equal(attachQuota.ok, false);
  assert.equal(attachQuota.staged, true);
  assert.equal(attachQuota.stagedCount, 1);
  assert.equal(attachQuota.sent, false);
  assert.equal(attachQuota.quotaDowngraded, true);
  assert.deepEqual(attachLog.map((c) => c.step), ["waitForEditorReady", "stagePayload", "ensureThinking"]);

  const seededStates = [];
  const stageFailHandoff = await executeSprintHandoffRequest(
    { gear: "HIGH", fileSpecs: [{ name: "seed_pack.txt", content: "x" }], prompt: "[HIGH]\nSeed Turn 1", shouldSend: true, seedSprintState: { plan: { sprint_id: "sp-no-wedge" } } },
    { tab: { id: 10, url: "https://gemini.google.com/app" } },
    {
      runtime: { id: "gemx-ext-id" },
      tabs: {
        async create({ url }) { return { id: 70, status: "complete", url }; },
        async get(id) { return { id, status: "complete" }; },
        sendMessage(_tabId, msg, cb) { if (msg.type === GemxConfig.MSG.SEED_SPRINT_STATE) seededStates.push(msg.seedSprintState); cb({ ok: true }); },
      },
      scripting: createMockScripting({ stageOk: false, stageError: "EDITOR_POPULATE_FAILED: Composer frozen" }),
    }
  );
  assert.equal(stageFailHandoff.ok, false);
  assert.equal(stageFailHandoff.staged, false);
  assert.equal(seededStates.length, 1, "Must unconditionally seed PAUSED state when staging fails");
  assert.equal(seededStates[0].status, "PAUSED");
  assert.equal(seededStates[0].sent, false);
  assert.match(seededStates[0].stageError, /EDITOR_POPULATE_FAILED/);
  assert.equal(seededStates[0].pendingOutbound.prompt, "[HIGH]\nSeed Turn 1");
  assert.equal(seededStates[0].pendingOutbound.fileSpecs.length, 1);
});

test("Sprint 2C-R3 B2: verifyExtensionContextPreflight and invalidated runtime errors return actionable Cmd+R reload notice before mutating state", async () => {
  const brokenChromeGetter = {
    get runtime() {
      throw new Error("Extension context invalidated.");
    },
  };
  const pfBroken = verifyExtensionContextPreflight(brokenChromeGetter);
  assert.equal(pfBroken.ok, false);
  assert.equal(pfBroken.contextInvalidated, true);
  assert.match(pfBroken.error, /Cmd\+R/);

  const sem = new CrossTabStreamSemaphore({ enabled: true, maxConcurrentStreams: 1 });
  let acquireCalled = false;
  const trackedSem = {
    enabled: true,
    async acquire() {
      acquireCalled = true;
      return { acquired: true };
    },
    release() {},
  };

  const preflightStage = await executeStageAndSendRequest(
    { gear: "HIGH", prompt: "[HIGH]\nTest", shouldSend: true, enforceStreamSemaphore: true },
    { tab: { id: 99 } },
    { runtime: { id: "" }, scripting: { async executeScript() {} } },
    { streamSemaphore: trackedSem }
  );
  assert.equal(preflightStage.ok, false);
  assert.equal(preflightStage.contextInvalidated, true);
  assert.equal(acquireCalled, false, "Must reject invalidated context before acquiring semaphore");
  assert.match(preflightStage.error, /Cmd\+R/);

  const midFlightInvalidated = await executeAttachWorkflowRequest(
    { target: "current", gear: "MED", prompt: "[MED]\nHello", shouldSend: true },
    { tab: { id: 99 } },
    {
      runtime: { id: "gemx-live" },
      scripting: {
        async executeScript() {
          throw new Error("Extension context invalidated.");
        },
      },
    }
  );
  assert.equal(midFlightInvalidated.ok, false);
  assert.equal(midFlightInvalidated.contextInvalidated, true);
  assert.match(midFlightInvalidated.error, /Cmd\+R/);
  assert.equal(sem.getStatus(99).holdsLease, false);
});

test("test_installBackgroundListeners_socketPool", async () => {
  const { BridgeSocketPool } = await import("../../../../lib/javascript/mxy/chatx/BridgeSocketPool.js");
  let msgHandler = null, activeHeavyFetches = 0, maxHeavyFetches = 0;
  const heavyResolvers = [];
  const pool = new BridgeSocketPool({
    performFn: async ({ route }) => {
      if (!pool.isHeavyRoute(route)) return { ok: true, status: 200, data: { route, fast: true } };
      activeHeavyFetches += 1;
      maxHeavyFetches = Math.max(maxHeavyFetches, activeHeavyFetches);
      return await new Promise((resolve) => {
        heavyResolvers.push(() => { activeHeavyFetches -= 1; resolve({ ok: true, status: 200, data: { route } }); });
      });
    },
  });
  const installed = installBackgroundListeners(
    { runtime: { id: "gemx-pool-test", onMessage: { addListener(fn) { msgHandler = fn; } } } },
    { socketPool: pool, enableComposerRelay: false }
  );
  assert.equal(installed.socketPool, pool);
  const dispatchBridge = (route) =>
    new Promise((resolve) => msgHandler({ type: GemxConfig.MSG.BRIDGE_REQUEST, method: "POST", route }, { tab: { id: 12 } }, resolve));
  const heavyCalls = ["/workspace-files?x=1", "/ingest", "/run-tests", "/pack", "/probe"].map(dispatchBridge);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(maxHeavyFetches, 3);
  assert.equal(pool.getStatus().queuedHeavyCount, 2);
  assert.equal((await dispatchBridge("/status?session_id=gemx:12")).data.fast, true);
  assert.equal((await dispatchBridge("/ping")).data.fast, true);
  assert.equal((await dispatchBridge("/sprint-ledger")).data.fast, true);
  while (heavyResolvers.length > 0) {
    heavyResolvers.shift()();
    await new Promise((r) => setTimeout(r, 5));
  }
  await Promise.all(heavyCalls);
  assert.equal(maxHeavyFetches, 3);
  const jsdocRes = checkJsDocCoverage(GEMX_ROOT, {
    files: ["lib/javascript/mxy/chatx/BridgeSocketPool.js", "lib/javascript/mxy/chatx/ExtensionReloader.js", "ext/background.js"],
    throwOnViolation: true,
  });
  assert.deepEqual(jsdocRes.violations, []);
});

test("test_reloadExtensionIfIdle_backgroundGuard", async () => {
  let msgHandler = null;
  let liveStateByTab = { 31: { pageState: "IDLE", stopVisible: false }, 32: { pageState: "STREAMING", stopVisible: true } };
  const events = [];
  const sem = new CrossTabStreamSemaphore({ enabled: true, maxConcurrentStreams: 2 });
  const mockChrome = {
    runtime: {
      id: "gemx-reload-test",
      reload() { events.push("reload"); },
      onMessage: { addListener(fn) { msgHandler = fn; } },
    },
    tabs: {
      async query() {
        return [
          { id: 31, url: "https://gemini.google.com/u/0/app/a" },
          { id: 32, url: "https://gemini.google.com/u/1/app/b" },
        ];
      },
    },
    scripting: {
      async executeScript(spec) {
        if (String(spec.func).includes("_probeLiveStreamInMainWorld")) {
          return [{ result: { ok: true, ...(liveStateByTab[spec.target.tabId] || { pageState: "IDLE", stopVisible: false }) } }];
        }
        return [{ result: "1.5.0" }];
      },
    },
  };
  const { quotaMonitor } = installBackgroundListeners(mockChrome, {
    streamSemaphore: sem, enableComposerRelay: false, enableQuotaMonitor: false,
  });
  const sendReload = () =>
    new Promise((resolve) => msgHandler({ type: ExtensionReloader.MSG_RELOAD_IF_IDLE }, { tab: { id: 31 } }, (r) => { events.push("ack"); resolve(r); }));

  await sem.acquire(31, { gear: "HIGH", kind: "sprint" });
  quotaMonitor.observeTabPageState(31, GemxConfig.PAGE_STATES.THINKING, "https://gemini.google.com/u/0/app/a");
  const busyRes = await sendReload();
  assert.equal(busyRes.ok, false);
  assert.equal(busyRes.busy, true);
  assert.deepEqual(busyRes.activeTabIds, [31, 32]);
  assert.deepEqual(events, ["ack"]);

  events.length = 0;
  sem.release(31, "done");
  quotaMonitor.observeTabPageState(31, GemxConfig.PAGE_STATES.COMPLETE, "https://gemini.google.com/u/0/app/a");
  liveStateByTab = { 31: { pageState: "COMPLETE", stopVisible: false }, 32: { pageState: "IDLE", stopVisible: false } };
  const idleRes = await sendReload();
  assert.equal(idleRes.ok, true);
  assert.equal(idleRes.reloading, true);
  assert.deepEqual(idleRes.activeTabIds, []);
  assert.deepEqual(events, ["ack", "reload"]);
});

test("test_background_modelSyncAndPausedHandoffSeed", async () => {
  const stageLog = [];
  const hydroRes = await executeStageAndSendRequest(
    { model: "4 Hydrogen", gear: "LOW", tier: "fast", allowFamilySwitch: true, prompt: "[LOW]\nQuick check", shouldSend: true },
    { tab: { id: 51 } },
    { runtime: { id: "gemx-ext-id" }, scripting: createMockScripting({ pickerVerified: true, callLog: stageLog }) }
  );
  assert.equal(hydroRes.ok, true);
  const hydroPick = stageLog.find((c) => c.step === "ensureThinking");
  assert.deepEqual([hydroPick.fnName, hydroPick.targetModel, hydroPick.targetLevel, hydroPick.allowFamilySwitch], ["ensureThinkingInMainWorld", "4 Hydrogen", "LOW", true]);

  const attachLog = [];
  const neonRes = await executeAttachWorkflowRequest(
    { target: "current", model: "4 Neon", gear: "HIGH", tier: "standard", prompt: "[HIGH]\nBuild module", shouldSend: true },
    { tab: { id: 52, url: "https://gemini.google.com/app/c52" } },
    { runtime: { id: "gemx-ext-id" }, scripting: createMockScripting({ pickerVerified: true, callLog: attachLog }) }
  );
  assert.equal(neonRes.ok, true);
  const neonPick = attachLog.find((c) => c.step === "ensureThinking");
  assert.deepEqual([neonPick.targetModel, neonPick.targetLevel], ["4 Neon", "HIGH"]);

  const seededSendFail = [], sendFailLog = [], dwells = [];
  const paceGuard = new TabPaceIpcGuard({ rngFn: () => 0.5, sleepFn: async () => {}, onDwell: (ev) => dwells.push(ev) });
  const sendFail = await executeSprintHandoffRequest(
    { model: "4 Carbon", gear: "HIGH", fileSpecs: [{ name: "chunk01.m4a", is_binary: true }], prompt: "[HIGH]\nTranscribe", shouldSend: true, seedSprintState: { plan: { sprint_id: "CORPUS-1" } } },
    { tab: { id: 10, url: "https://gemini.google.com/app" } },
    {
      runtime: { id: "gemx-ext-id" },
      tabs: {
        async create({ url }) { return { id: 71, status: "complete", url }; },
        async get(id) { return { id, status: "complete" }; },
        sendMessage(_tid, m, cb) { if (m.type === GemxConfig.MSG.SEED_SPRINT_STATE) seededSendFail.push(m.seedSprintState); cb({ ok: true }); },
      },
      scripting: createMockScripting({ pickerVerified: true, sendOk: false, callLog: sendFailLog }),
    },
    { ipcGuard: paceGuard }
  );
  assert.deepEqual([sendFail.ok, sendFail.sprintSeeded], [false, true]);
  assert.deepEqual(dwells, [{ phase: "cold_tab_ready", delayMs: 1900 }, { phase: "picker_sync", delayMs: 1900 }, { phase: "send", delayMs: 1900 }]);
  const carbonPickIdx = sendFailLog.findIndex((c) => c.step === "ensureThinking"), stageIdx = sendFailLog.findIndex((c) => c.step === "stagePayload");
  assert.ok(carbonPickIdx >= 0 && stageIdx > carbonPickIdx, "Cold handoff must sync picker BEFORE upload");
  assert.deepEqual([sendFailLog[carbonPickIdx].targetModel, sendFailLog[carbonPickIdx].targetLevel], ["4 Carbon", "HIGH"]);
  assert.deepEqual([seededSendFail.length, seededSendFail[0].status, seededSendFail[0].staged, seededSendFail[0].sent, seededSendFail[0].pendingOutbound.model], [1, "PAUSED", true, false, "4 Carbon"]);

  const seededReadyFail = [];
  const readyFail = await executeSprintHandoffRequest(
    { gear: "MED", fileSpecs: [{ name: "chunk02.m4a", is_binary: true }], prompt: "[MED]\nChunk 2", shouldSend: true, seedSprintState: { plan: { sprint_id: "CORPUS-2" } } },
    { tab: { id: 10, url: "https://gemini.google.com/app" } },
    {
      runtime: { id: "gemx-ext-id" },
      tabs: {
        async create({ url }) { return { id: 72, status: "complete", url }; },
        async get(id) { return { id, status: "complete" }; },
        sendMessage(_tid, m, cb) { if (m.type === GemxConfig.MSG.SEED_SPRINT_STATE) seededReadyFail.push(m.seedSprintState); cb({ ok: true }); },
      },
      scripting: createMockScripting({ editorReady: false }),
    }
  );
  assert.deepEqual([readyFail.ok, seededReadyFail.length, seededReadyFail[0].status, seededReadyFail[0].staged, seededReadyFail[0].pendingOutbound.fileSpecs.length], [false, 1, "PAUSED", false, 1]);
});

test("test_windowBoundsCapture_and_dockedRelay", async () => {
  let msgHandler = null, nextTabId = 940;
  const spawnCalls = [], winCreates = [], localStore = {};
  const spawnerStub = {
    async openGeminiTab(opts) {
      spawnCalls.push(opts); nextTabId += 1;
      if (opts.target === "window" || opts.spawnMode === "right_docked_window") {
        const w = await opts.chromeApi.windows.create({ url: opts.url, ...(opts.windowBounds || {}) });
        return { ok: true, tabId: w.tabs[0].id, windowId: w.id, spawnedWindow: true, windowBounds: opts.windowBounds };
      }
      return { ok: true, tabId: nextTabId, windowId: 10, spawnedWindow: false };
    },
    async inspectTabForWaf() { return { wafBlocked: false, url: "https://gemini.google.com/u/1/app" }; },
  };
  const mockChrome = {
    runtime: { id: "gemx-win-test", lastError: null, onMessage: { addListener(fn) { msgHandler = fn; } } },
    storage: { local: { get(_k, cb) { cb({ ...localStore }); }, set(o, cb) { Object.assign(localStore, o); cb?.(); } } },
    windows: {
      async getCurrent() { return { id: 77, left: 1279.6, top: 24.2, width: 280, height: 1039.8 }; },
      async create(props) { winCreates.push(props); nextTabId += 1; return { id: 501, tabs: [{ id: nextTabId, windowId: 501, url: props.url }] }; },
    },
    tabs: {
      async create({ url }) { nextTabId += 1; return { id: nextTabId, status: "complete", url }; },
      async get(id) { return { id, status: "complete", url: "https://gemini.google.com/u/1/app" }; },
      sendMessage(_tid, _m, cb) { cb?.({ ok: true }); },
    },
    scripting: createMockScripting({ pickerVerified: true }),
  };
  installBackgroundListeners(mockChrome, { safeTabSpawner: spawnerStub, enableComposerRelay: false, enableQuotaMonitor: false });
  const dispatch = (msg) => new Promise((resolve) => msgHandler(msg, { tab: { id: 10, url: "https://gemini.google.com/u/1/app/src" } }, resolve));
  const capRes = await dispatch({ type: GemxConfig.MSG.CAPTURE_WINDOW_BOUNDS });
  assert.equal(capRes.ok, true); assert.deepEqual(capRes.windowBounds, { left: 1280, top: 24, width: 320, height: 1040 });
  const attachWin = await dispatch({
    type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW, target: "window", gear: "MED", presetId: "hcip:dev", autoArmKvGuard: true,
    windowBounds: { left: 1300, top: 30, width: 840, height: 1020 }, prompt: "/neon med\nDocked attach", shouldSend: false,
  });
  assert.equal(attachWin.ok && attachWin.spawnedWindow, true);
  assert.equal(localStore.wmcGemxKvAutoArmPending_v1[`tab:${attachWin.tabId}`]?.reason, "quick_seed");
  assert.equal(spawnCalls[0].spawnMode, "right_docked_window");
  assert.deepEqual(spawnCalls[0].windowBounds, { left: 1300, top: 30, width: 840, height: 1020 });
  delete localStore.wmcGemxKvAutoArmPending_v1;
  localStore.wmcGemxWindowBounds_v1 = { spawnMode: "right_docked_window", windowBounds: { left: 1240, top: 20, width: 820, height: 1060 } };
  const handoffWin = await dispatch({ type: GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF, gear: "HIGH", packName: "mc_20261222.txt", prompt: "/neon high\nHandoff", shouldSend: true });
  assert.equal(localStore.wmcGemxKvAutoArmPending_v1[`tab:${handoffWin.tabId}`]?.reason, "mission_control");
  delete localStore.wmcGemxKvAutoArmPending_v1;
  const seedWin = await dispatch({ type: GemxConfig.MSG.LAUNCH_SEED_SPRINT, gear: "HIGH", prompt: "/neon high\nSeed", shouldSend: true });
  assert.equal(localStore.wmcGemxKvAutoArmPending_v1, undefined);
  assert.equal(handoffWin.ok && handoffWin.spawnedWindow && seedWin.ok && seedWin.spawnedWindow, true);
  assert.equal(spawnCalls[1].spawnMode, "right_docked_window"); assert.deepEqual(spawnCalls[1].windowBounds, { left: 1240, top: 20, width: 820, height: 1060 });
  assert.equal(spawnCalls[2].spawnMode, "right_docked_window"); assert.deepEqual(spawnCalls[2].windowBounds, { left: 1240, top: 20, width: 820, height: 1060 });
  assert.equal(winCreates.length, 3);
});
