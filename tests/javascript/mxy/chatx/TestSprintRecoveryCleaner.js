import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ComposerDomStamper } from "../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js";
import { SprintRecoveryCleaner } from "../../../../lib/javascript/mxy/chatx/SprintRecoveryCleaner.js";
import { StagedDraftRevoker } from "../../../../lib/javascript/mxy/chatx/StagedDraftRevoker.js";

function buildMockRecoveryDom({ prompt = "", chips = [] } = {}) {
  const removed = [];
  const editor = {
    tagName: "DIV",
    className: "ql-editor",
    children: [],
    textContent: prompt,
    innerText: prompt,
    innerHTML: prompt,
    getAttribute: (k) => (k === "contenteditable" ? "true" : null),
    dispatchEvent() {},
  };
  const chipBtns = chips.map((name) => ({
    tagName: "BUTTON",
    getAttribute: (k) => (k === "aria-label" ? `Remove ${name}` : null),
    closest: () => null,
    click() {
      removed.push(name);
    },
  }));
  const tray = {
    querySelectorAll(sel) {
      if (sel.includes("Remove")) return chipBtns.slice();
      return [];
    },
  };
  let bannerRemoved = 0;
  const banner = { remove: () => { bannerRemoved += 1; } };
  const doc = {
    querySelector(sel) {
      if (sel.includes("ql-editor") || sel.includes("contenteditable")) return editor;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes("rich-textarea")) return [tray];
      if (sel.includes("data-gemx-recovery")) return [banner];
      return [];
    },
  };
  return {
    doc,
    editor,
    removed,
    getBannerRemoved: () => bannerRemoved,
    setPrompt(txt) {
      editor.textContent = txt;
      editor.innerText = txt;
      editor.innerHTML = txt;
    },
  };
}

test("test_bindStreamRetryCallbacks_hostVsOwned", async () => {
  const seen = [];
  const owner = {
    id: "owned-controller",
    async messenger(msg) {
      if (this === globalThis) throw new TypeError("Illegal invocation: globalThis");
      seen.push(`msg:${this?.id}:${msg.type}`);
      return { ok: true };
    },
    async onDom(turn) {
      if (this === globalThis) throw new TypeError("Illegal invocation: domCallback");
      seen.push(`dom:${this?.id}:${turn.turnNumber}`);
    },
    getLatest(n) {
      if (this === globalThis) throw new TypeError("Illegal invocation: getLatestTurn");
      seen.push(`latest:${this?.id}:${n}`);
      return { turnNumber: n };
    },
  };

  const bindings = SprintRecoveryCleaner.bindStreamRetryCallbacks({
    fetchFn(url) {
      assert.equal(this, globalThis);
      seen.push(`fetch:${url}`);
      return Promise.resolve({ ok: true });
    },
    setTimeoutFn(cb) {
      assert.equal(this, globalThis);
      cb();
      return 7;
    },
    clearTimeoutFn(id) {
      assert.equal(this, globalThis);
      seen.push(`clear:${id}`);
    },
    requestAnimationFrameFn(cb) {
      assert.equal(this, globalThis);
      cb(16);
      return 1;
    },
    runtimeMessenger: owner.messenger.bind(owner),
    domCallback: owner.onDom.bind(owner),
    getLatestTurn: owner.getLatest.bind(owner),
  });

  await bindings.fetch("http://127.0.0.1:8766/ping");
  bindings.setTimeout(function () {
    assert.equal(this, globalThis);
    seen.push("timerCb");
  }, 0);
  bindings.clearTimeout(7);
  bindings.requestAnimationFrame(function () {
    assert.equal(this, globalThis);
    seen.push("rafCb");
  });
  const { runtimeMessenger, domCallback, getLatestTurn } = bindings;
  await runtimeMessenger({ type: "STAGE" });
  await domCallback({ turnNumber: 4 });
  assert.equal(getLatestTurn(4).turnNumber, 4);
  assert.deepEqual(seen, [
    "fetch:http://127.0.0.1:8766/ping",
    "timerCb",
    "clear:7",
    "rafCb",
    "msg:owned-controller:STAGE",
    "dom:owned-controller:4",
    "latest:owned-controller:4",
  ]);
});

test("test_normalizeBridgeError_illegalInvoke", () => {
  const ill = SprintRecoveryCleaner.normalizeBridgeError(new TypeError("Illegal invocation"));
  assert.equal(ill.illegalInvocation, true);
  assert.equal(ill.invalidated, false);
  assert.match(ill.message, /Illegal invocation/i);

  const inv = SprintRecoveryCleaner.normalizeBridgeError(new Error("Extension context invalidated."));
  assert.equal(inv.invalidated, true);
  assert.equal(inv.illegalInvocation, false);
});

test("test_clearBeforeManualResume_wipesAndGuards", () => {
  const debugDraft = "[MED]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR — Batch b2";
  const dom = buildMockRecoveryDom({
    prompt: debugDraft,
    chips: ["last_test_output.txt", "SP_b2_pack.txt"],
  });
  let testToastVisible = true;
  let abortToastVisible = true;
  const hud = {
    doc: dom.doc,
    pendingFailedTestMeta: { test_run_id: 9, mtime: 100.5 },
    els: {
      testToast: { classList: { remove: (c) => { if (c === "visible") testToastVisible = false; } } },
      abortToast: { classList: { remove: (c) => { if (c === "visible") abortToastVisible = false; } } },
    },
  };
  const ctrl = {
    doc: dom.doc,
    hud,
    state: {
      pendingOutbound: { prompt: debugDraft, outboundKind: "repair_tests" },
      stagedBySprintInComposer: { hash: "1122" },
      streamRetryCount: 1,
    },
    _persistState() {},
  };
  hud.sprintController = ctrl;

  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_d, txt) => dom.setPrompt(txt);
  try {
    const res = SprintRecoveryCleaner.clearBeforeManualResume({ ctrl, hud, doc: dom.doc });
    assert.equal(res.composerCleared, true);
    assert.equal(res.preservedHumanText, false);
    assert.equal(dom.editor.textContent, "");
    assert.deepEqual(dom.removed, ["last_test_output.txt", "SP_b2_pack.txt"]);
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(ctrl.state.stagedBySprintInComposer, null);
    assert.equal(testToastVisible, false);
    assert.equal(abortToastVisible, false);
    assert.equal(hud.pendingFailedTestMeta, null);
    assert.equal(dom.getBannerRemoved(), 1);

    dom.setPrompt("My custom operator guidance — keep intact.");
    ctrl.state.pendingOutbound = { prompt: debugDraft, outboundKind: "stream_retry" };
    const humanRes = SprintRecoveryCleaner.clearBeforeManualResume({ ctrl, hud, doc: dom.doc });
    assert.equal(humanRes.composerCleared, false);
    assert.equal(humanRes.preservedHumanText, true);
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(dom.editor.textContent, "My custom operator guidance — keep intact.");
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});

test("test_clearStalePendingOnDiscovery_readProbe", () => {
  const dom = buildMockRecoveryDom({
    prompt: "[HIGH]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR",
    chips: ["sprint_b3_fail_1.txt"],
  });
  const ctrl = {
    doc: dom.doc,
    state: {
      pendingOutbound: { prompt: dom.editor.textContent, outboundKind: "repair_tests" },
    },
    _persistState() {},
  };
  StagedDraftRevoker.recordAutoStagedDraft(ctrl, {
    turnNumber: 4,
    reason: "repair_tests",
    promptText: dom.editor.textContent,
    fileSpecs: [{ name: "sprint_b3_fail_1.txt" }],
  });

  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_d, txt) => dom.setPrompt(txt);
  try {
    const noDisc = SprintRecoveryCleaner.clearStalePendingOnDiscovery(ctrl, [
      { isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"] },
    ]);
    assert.equal(noDisc.cleared, false);
    assert.ok(ctrl.state.pendingOutbound);

    const cleared = SprintRecoveryCleaner.clearStalePendingOnDiscovery(ctrl, [
      { isCaptureBlock: true, allTagsClosed: true, hasReadBlock: true, channels: ["READ"] },
    ]);
    assert.equal(cleared.cleared, true);
    assert.equal(cleared.clearedKind, "repair_tests");
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl), null);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});

test("test_recordAndCheckTestWatermark_monotonic", () => {
  const state = { lastIngestSeq: 0, lastTestRunId: 0 };
  SprintRecoveryCleaner.recordAndCheckTestWatermark(state, { ingest_seq: 3 }, { kind: "ingest" });
  assert.equal(state.lastIngestSeq, 3);

  const staleByIngest = SprintRecoveryCleaner.recordAndCheckTestWatermark(state, {
    test_run_id: 5,
    ingest_seq: 2,
  });
  assert.equal(staleByIngest.stale, true);
  assert.equal(staleByIngest.reason, "superseded_by_newer_ingest");

  const fresh = SprintRecoveryCleaner.recordAndCheckTestWatermark(state, {
    test_run_id: 6,
    ingest_seq: 3,
  });
  assert.equal(fresh.stale, false);
  assert.equal(state.lastTestRunId, 6);

  const olderRun = SprintRecoveryCleaner.recordAndCheckTestWatermark(state, {
    test_run_id: 5,
    ingest_seq: 3,
  });
  assert.equal(olderRun.stale, true);
  assert.equal(olderRun.reason, "older_test_run_id");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintRecoveryCleaner.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintRecoveryCleaner.js"),
    []
  );
});

test("test_retryTransientSendWithLateMountGuard", async () => {
  const repairPrompt = "[HIGH]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR - Turn 3";
  const dom = buildMockRecoveryDom({
    prompt: repairPrompt,
    chips: ["last_test_output_b1_try1.txt"],
  });
  let elapsedMs = 0;
  let stageDispatchCount = 0;
  const turns = [{ turnNumber: 3, isStreaming: false }];
  const ctrl = {
    doc: dom.doc,
    _pauseRequested: false,
    state: {
      pendingOutbound: { prompt: repairPrompt, outboundKind: "repair_tests" },
      stagedBySprintInComposer: { hash: "abcd" },
    },
    getTurns: () => turns,
    onRefreshDom() {
      if (elapsedMs >= 6000 && turns.length === 1) {
        turns.push({ turnNumber: 4, isStreaming: true });
      }
    },
    async _sleep(ms) {
      elapsedMs += ms;
    },
    async _pollTurnStream() {
      if (elapsedMs >= 6000) {
        return { hasNewUserTurn: true, stopVisible: true, thinkingActive: true, pageState: "STREAMING" };
      }
      return { hasNewUserTurn: false, hasNewModelTurn: false, stopVisible: false, thinkingActive: false, pageState: "IDLE" };
    },
    async _dispatchRawStageAndSend() {
      stageDispatchCount += 1;
      return { ok: true, sent: true, statusCode: "VERIFIED" };
    },
  };
  StagedDraftRevoker.recordAutoStagedDraft(ctrl, {
    turnNumber: 3,
    reason: "repair_tests",
    promptText: repairPrompt,
    fileSpecs: [{ name: "last_test_output_b1_try1.txt" }],
  });

  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_d, txt) => dom.setPrompt(txt);
  try {
    const res = await SprintRecoveryCleaner.retryTransientSendWithLateMountGuard(
      ctrl,
      { prompt: repairPrompt, baseline: { userCount: 3, modelCount: 3 } },
      { ok: false, sent: false, statusCode: "SEND_ERROR", error: "SEND_NOT_ACCEPTED: Send click did not start a new turn." }
    );
    assert.equal(res.ok, true);
    assert.equal(res.sent, true);
    assert.equal(res.lateTurnMounted, true);
    assert.equal(stageDispatchCount, 0);
    assert.equal(dom.editor.textContent, "");
    assert.deepEqual(dom.removed, ["last_test_output_b1_try1.txt"]);
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl), null);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});

test("test_bindRuntimeMessenger_noCtrlBind", async () => {
  const prevChrome = globalThis.chrome;
  const fakeRuntime = {
    id: "gemx-ext",
    sendMessage(payload) {
      if (this !== fakeRuntime) {
        throw new TypeError("Illegal invocation");
      }
      return Promise.resolve({ ok: true, echoed: payload.type });
    },
  };
  globalThis.chrome = { runtime: fakeRuntime };
  try {
    const fakeCtrl = {
      isCtrl: true,
      runtimeMessenger: fakeRuntime.sendMessage,
    };
    const safeRaw = SprintRecoveryCleaner.bindRuntimeMessenger(fakeCtrl.runtimeMessenger);
    const rawRes = await safeRaw({ type: "PING_SW" });
    assert.equal(rawRes.ok, true);
    assert.equal(rawRes.echoed, "PING_SW");

    const plainMessenger = function (msg) {
      if (this === fakeCtrl || this === globalThis) {
        throw new TypeError("Messenger must never bind to ctrl or globalThis");
      }
      return { ok: true, receiver: this, type: msg.type };
    };
    fakeCtrl.runtimeMessenger = plainMessenger;
    const retryBound = SprintRecoveryCleaner.bindStreamRetryCallbacks({
      sprintController: fakeCtrl,
    });
    const plainRes = retryBound.runtimeMessenger({ type: "STAGE_TURN" });
    assert.equal(plainRes.ok, true);
    assert.equal(plainRes.receiver, undefined);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test("test_collectCommittedUploadNames_vscroll", () => {
  const names = SprintRecoveryCleaner.collectCommittedUploadNames({
    turns: [
      { turnNumber: 2, isStreaming: false, attachedChips: ["sp_flow_b1.txt"] },
      { turnNumber: 5, isStreaming: false, explicitErrorText: "An error occurred", attachedChips: ["wiped_b2.txt"] },
    ],
    abortedTurnNumber: 5,
    sprintController: {
      state: {
        committedUploadNames: ["seed_flow_fix_v2.txt", "manifest.json"],
      },
    },
  });
  assert.equal(names.has("sp_flow_b1.txt"), true);
  assert.equal(names.has("seed_flow_fix_v2.txt"), true);
  assert.equal(names.has("manifest.json"), true);
  assert.equal(names.has("manifest.json.txt"), true);
  assert.equal(names.has("wiped_b2.txt"), false);
});

test("test_dismissErrorAndTestToasts_chipsSettle", () => {
  const bannerId = ["wmc", "gemx", "stage", "error", "banner"].join("-");
  const liveChips = [];
  let stageBannerMounted = true;
  const stageBannerEl = {
    id: bannerId,
    textContent: "❌ GemX stage failed (CO_b7_7ebe.txt): ATTACHMENT_FAILED: Could not verify (CO_b7_7ebe.txt) in the Gemini prompt tray.",
    remove() { stageBannerMounted = false; },
  };
  const classes = new Set(["visible", "error"]);
  let hideCalled = 0;
  const hud = {
    hideNotice() { hideCalled += 1; },
    els: {
      noticeToast: {
        textContent: "❌ GemX stage failed (CO_b7_7ebe.txt): ATTACHMENT_FAILED: Could not verify (CO_b7_7ebe.txt) in the Gemini prompt tray.",
        classList: {
          contains: (c) => classes.has(c),
          remove: (c) => classes.delete(c),
        },
      },
    },
  };
  const doc = {
    body: { get children() { return stageBannerMounted ? [stageBannerEl] : []; } },
    getElementById: (id) => (id === bannerId && stageBannerMounted ? stageBannerEl : null),
    querySelector: (sel) => (sel === "#" + bannerId && stageBannerMounted ? stageBannerEl : null),
    querySelectorAll(sel) {
      if (sel.includes("rich-textarea")) {
        return [{
          querySelectorAll: () => liveChips.map((lbl) => ({
            textContent: lbl,
            getAttribute: () => null,
            closest: () => null,
          })),
        }];
      }
      return [];
    },
  };
  hud.doc = doc;

  const beforeMount = SprintRecoveryCleaner.dismissErrorAndTestToasts(hud, {
    doc,
    expectedSpecs: [{ name: "CO_b7_7ebe.txt" }],
  });
  assert.equal(beforeMount, 0);
  assert.equal(classes.has("visible"), true);
  assert.equal(stageBannerMounted, true);

  liveChips.push("co_b7_… TXT");
  const afterSettle = SprintRecoveryCleaner.dismissErrorAndTestToasts(hud, { doc });
  assert.equal(afterSettle, 2);
  assert.equal(classes.has("visible"), false);
  assert.equal(stageBannerMounted, false);
  assert.equal(hideCalled, 1);
});

test("test_dismissTestFailureToast_keepHalted", () => {
  const mkHud = (status) => {
    const classes = new Set(["visible"]);
    return {
      classes,
      pendingFailedTestMeta: { test_run_id: 14, mtime: 210, ok: false, acknowledged: false },
      sprintController: { state: { status }, isRunning: () => false },
      els: { testToast: { classList: { contains: (c) => classes.has(c), remove: (c) => classes.delete(c) } } },
    };
  };

  const haltedHud = mkHud("HALTED_TESTS");
  assert.equal(SprintRecoveryCleaner.dismissTestFailureToast(haltedHud), false);
  assert.equal(haltedHud.classes.has("visible"), true);
  assert.equal(haltedHud.pendingFailedTestMeta?.test_run_id, 14);
  assert.equal(SprintRecoveryCleaner.dismissTestFailureToast(haltedHud, { force: true }), true);
  assert.equal(haltedHud.classes.has("visible"), false);
  assert.equal(haltedHud.pendingFailedTestMeta, null);

  const postHud = mkHud("COMPLETED");
  assert.equal(SprintRecoveryCleaner.dismissErrorAndTestToasts(postHud), 0);
  assert.equal(postHud.classes.has("visible"), true);
  assert.equal(SprintRecoveryCleaner.dismissTestFailureToast(postHud, { meta: { ok: true, test_run_id: 15 } }), true);
  assert.equal(postHud.classes.has("visible"), false);
});
