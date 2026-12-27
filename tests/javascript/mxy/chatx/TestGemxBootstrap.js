import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { GemxHudView } from "../../../../lib/javascript/mxy/chatx/GemxHudView.js";
import { IdleTabDomPollGuard } from "../../../../lib/javascript/mxy/chatx/IdleTabDomPollGuard.js";
import {
  sendRuntimeMessage,
  computeSha12Hex,
  inspectBrowserFileForKv,
  installMainWorldSleepBridge,
  bindBootstrapLifecycleTeardown,
  installPreSendThinkingGuard,
  handleRuntimeShowNoticeMessage,
} from "../../../../ext/gemx_bootstrap.js";

function expectedSha12(str) {
  return crypto.createHash("sha256").update(str, "utf8").digest("hex").slice(0, 12);
}

test("test_inspectBrowserFileForKv_crlfAndManifest", async () => {
  const bytes = new TextEncoder().encode("alpha\nbeta\n");
  const digest = await computeSha12Hex(bytes);
  assert.equal(digest, expectedSha12("alpha\nbeta\n"));

  const packBody = [
    "# METACLAW MULTI-FILE PACK",
    "# Manifest  :",
    "  - AGENTS.md | 182 lines | 11,348 B | sha256:57387a065f16",
    "========================================================================================",
    "FILE: AGENTS.md",
    "========================================================================================",
    "# Directives",
    "",
  ].join("\r\n");
  const packBytes = new TextEncoder().encode(packBody);
  const fakeFile = {
    name: "seed_pack.txt",
    size: packBytes.byteLength,
    lastModified: 1765000000000,
    async arrayBuffer() {
      return packBytes.buffer.slice(
        packBytes.byteOffset,
        packBytes.byteOffset + packBytes.byteLength
      );
    },
  };
  const meta = await inspectBrowserFileForKv(fakeFile);
  assert.equal(meta.sha256_12, expectedSha12(packBody.replace(/\r\n/g, "\n")));
  assert.equal(Array.isArray(meta.manifestEntries), true);
  assert.equal(meta.manifestEntries.length, 1);
  assert.equal(meta.manifestEntries[0].rel_path, "AGENTS.md");
});

test("test_installPreSendThinkingGuard_sendAndKeys", async () => {
  const clickListeners = [];
  const keyListeners = [];
  let composerText = "[HIGH]\n### STAGE-0 SPRINT DISCOVERY SEED";
  let stagedPromptText = composerText;
  const promotedPrompts = [];
  const pausedPrompts = [];
  const ensureCalls = [];
  const notices = [];
  let quotaToastSpec = null;
  let pickerVerified = true;

  const editorNode = {
    get innerText() {
      return composerText;
    },
    get textContent() {
      return composerText;
    },
    closest: (sel) => (String(sel).includes(".ql-editor") ? editorNode : null),
  };

  const sendBtn = {
    closest: (sel) => (String(sel).includes("send-button") ? sendBtn : null),
  };

  const mockDoc = {
    documentElement: { getAttribute: () => null },
    activeElement: editorNode,
    querySelector: (sel) => (String(sel).includes("ql-editor") ? editorNode : null),
    addEventListener(type, fn) {
      if (type === "click") clickListeners.push(fn);
    },
  };

  const mockWin = {
    location: { pathname: "/app/chat_b4" },
    addEventListener(type, fn) {
      if (type === "keydown") keyListeners.push(fn);
    },
  };

  const sprintCtrlStub = {
    isStagedSprintPrompt: (txt) =>
      Boolean(stagedPromptText && String(txt || "").trim() === stagedPromptText.trim()),
    promoteStagedComposerSend(txt) {
      if (!this.isStagedSprintPrompt(txt)) return false;
      promotedPrompts.push(txt);
      stagedPromptText = "";
      return true;
    },
    pauseForManualUserSend(txt) {
      pausedPrompts.push(txt);
      return true;
    },
  };

  const hudStub = {
    sprintController: sprintCtrlStub,
    attachController: { resetChainCount() {} },
    els: { noticeToast: { classList: { remove() {} } } },
    _syncSprintHud() {},
    hideQuotaOverrideToast() {
      quotaToastSpec = null;
    },
    showQuotaOverrideToast(spec) {
      quotaToastSpec = spec;
    },
    showNotice(msg, isErr) {
      notices.push({ msg, isErr });
    },
    notifyManualUserSend: GemxHudView.prototype.notifyManualUserSend,
  };

  const guard = installPreSendThinkingGuard({
    doc: mockDoc,
    win: mockWin,
    hud: hudStub,
    enableStreamSemaphore: false,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
        ensureCalls.push(msg.targetLevel);
        return pickerVerified
          ? { verified: true, statusCode: "VERIFIED" }
          : {
              verified: false,
              statusCode: "QUOTA_DOWNGRADED",
              quotaDowngraded: true,
              pageState: "IDLE",
            };
      }
      if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) {
        return { ok: true };
      }
      return { ok: true };
    },
  });

  let shiftEnterPrevented = false;
  let shiftEnterStopped = false;
  keyListeners[0]({
    key: "Enter",
    code: "Enter",
    shiftKey: true,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    preventDefault() {
      shiftEnterPrevented = true;
    },
    stopImmediatePropagation() {
      shiftEnterStopped = true;
    },
  });
  assert.equal(shiftEnterPrevented, false);
  assert.equal(shiftEnterStopped, false);
  assert.equal(promotedPrompts.length, 0);

  let prevented = false;
  clickListeners[0]({
    isTrusted: true,
    target: sendBtn,
    preventDefault() {
      prevented = true;
    },
    stopImmediatePropagation() {},
  });
  assert.equal(prevented, true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ensureCalls.length, 1);
  assert.equal(promotedPrompts.length, 1);
  assert.equal(pausedPrompts.length, 0);

  composerText = "[HIGH]\n### AUTO-SPRINT BATCH B1";
  stagedPromptText = composerText;
  guard.setVerifiedEffort("HIGH");
  let enterPrevented = false;
  keyListeners[0]({
    key: "Enter",
    code: "Enter",
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    preventDefault() {
      enterPrevented = true;
    },
    stopImmediatePropagation() {},
  });
  assert.equal(enterPrevented, true, "Must intercept [HIGH] even when lastVerifiedEffort === HIGH");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ensureCalls.length, 2, "Must re-verify live mode switcher on staged sprint submit");
  assert.equal(promotedPrompts.length, 2);
  assert.equal(pausedPrompts.length, 0);

  guard.setVerifiedEffort("HIGH");
  pickerVerified = false;
  composerText = "[HIGH]\n### AUTO-SPRINT BATCH B2";
  stagedPromptText = composerText;
  clickListeners[0]({
    isTrusted: true,
    target: sendBtn,
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ensureCalls.length, 3);
  assert.equal(guard.getLastVerifiedEffort(), null);
  assert.ok(quotaToastSpec, "Expected quota override toast even when lastVerifiedEffort was HIGH");
  assert.equal(pausedPrompts.length, 0);
  await quotaToastSpec.onStripGearAndSend();
  assert.equal(promotedPrompts.length, 3);
  assert.equal(pausedPrompts.length, 0);

  stagedPromptText = "";
  composerText = "Manual operator question mid-sprint";
  clickListeners[0]({
    isTrusted: true,
    target: sendBtn,
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  assert.equal(pausedPrompts.length, 1);
  assert.ok(notices.some((n) => n.msg.includes("Auto-Sprint paused")));
});

test("test_installPreSendThinkingGuard_liveRecheck", async () => {
  const clickListeners = [];
  let composerText = "";
  const ensureTargets = [];
  let sendCount = 0;

  const editorNode = {
    get innerText() {
      return composerText;
    },
    get textContent() {
      return composerText;
    },
    closest: (sel) => (String(sel).includes(".ql-editor") ? editorNode : null),
  };
  const sendBtn = {
    closest: (sel) => (String(sel).includes("send-button") ? sendBtn : null),
  };
  const mockDoc = {
    documentElement: { getAttribute: () => null },
    activeElement: editorNode,
    querySelector: (sel) => (String(sel).includes("ql-editor") ? editorNode : null),
    addEventListener(type, fn) {
      if (type === "click") clickListeners.push(fn);
    },
  };
  const mockWin = {
    location: { pathname: "/app/chat_recheck" },
    addEventListener() {},
  };
  const hudStub = {
    attachController: { resetChainCount() {} },
    els: { noticeToast: { classList: { remove() {} } } },
    hideQuotaOverrideToast() {},
    showQuotaOverrideToast() {},
    showNotice() {},
  };

  const guard = installPreSendThinkingGuard({
    doc: mockDoc,
    win: mockWin,
    hud: hudStub,
    enableStreamSemaphore: false,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
        ensureTargets.push(msg.targetLevel);
        return { verified: true, statusCode: "VERIFIED" };
      }
      if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) {
        sendCount += 1;
        return { ok: true };
      }
      return { ok: true };
    },
  });

  for (const gear of ["HIGH", "MED", "LOW"]) {
    guard.setVerifiedEffort(gear);
    composerText = `[${gear}]\nVerify live switcher`;
    await guard.submitEditorPrompt(editorNode);
  }
  assert.deepEqual(ensureTargets, ["HIGH", "MED", "LOW"]);
  assert.equal(sendCount, 3);

  guard.setVerifiedEffort("MED");
  composerText = "[MED]\nClick native submit while cached";
  let clickPrevented = false;
  clickListeners[0]({
    isTrusted: true,
    target: sendBtn,
    preventDefault() {
      clickPrevented = true;
    },
    stopImmediatePropagation() {},
  });
  assert.equal(clickPrevented, true);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(ensureTargets, ["HIGH", "MED", "LOW", "MED"]);
  assert.equal(sendCount, 4);
});

test("test_handleRuntimeShowNoticeMessage_routes", () => {
  const notices = [];
  let fallbackRemoved = false;
  const fakeDoc = {
    getElementById(id) {
      if (id === "wmc-gemx-stage-error-banner") {
        return {
          remove() {
            fallbackRemoved = true;
          },
        };
      }
      return null;
    },
  };
  const hudStub = {
    showNotice(msg, isErr) {
      notices.push({ msg, isErr });
    },
  };

  assert.equal(handleRuntimeShowNoticeMessage({ type: "OTHER_MSG" }, hudStub, fakeDoc).handled, false);

  const res = handleRuntimeShowNoticeMessage(
    {
      type: "GEMX_SHOW_NOTICE",
      message: "❌ GemX stage failed (sprint_6_pack.txt): ATTACHMENT_FAILED",
      isError: true,
    },
    hudStub,
    fakeDoc
  );
  assert.equal(res.ok, true);
  assert.equal(res.handled, true);
  assert.equal(fallbackRemoved, true);
  assert.deepEqual(notices, [
    {
      msg: "❌ GemX stage failed (sprint_6_pack.txt): ATTACHMENT_FAILED",
      isErr: true,
    },
  ]);
});

function makeBootNode(tag, attrs = {}, children = []) {
  const listeners = {}, attrMap = { ...attrs };
  const node = {
    nodeType: 1, tagName: String(tag).toUpperCase(), nodeName: String(tag).toUpperCase(),
    id: attrMap.id || "", className: attrMap.class || "", style: {}, parentNode: null, childNodes: [],
    get children() { return this.childNodes.filter((c) => c.nodeType === 1); },
    get firstChild() { return this.childNodes[0] || null; },
    get firstElementChild() { return this.children[0] || null; },
    get lastElementChild() { return this.children[this.children.length - 1] || null; },
    get textContent() { return this.childNodes.map((c) => c.textContent).join(""); },
    set textContent(v) {
      this.childNodes = v === "" ? [] : [{ nodeType: 3, nodeValue: String(v), textContent: String(v), parentNode: this }];
    },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null; },
    setAttribute(k, v) { attrMap[k] = String(v); if (k === "id") this.id = String(v); if (k === "class") this.className = String(v); },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    async clickAsync() { for (const fn of listeners.click || []) await fn(); },
    appendChild(ch) {
      const n = typeof ch === "string" ? { nodeType: 3, nodeValue: ch, textContent: ch, parentNode: this } : ch;
      n.parentNode?.removeChild?.(n); n.parentNode = this; this.childNodes.push(n); return n;
    },
    removeChild(ch) { const i = this.childNodes.indexOf(ch); if (i >= 0) { this.childNodes.splice(i, 1); ch.parentNode = null; } },
    remove() { this.parentNode?.removeChild?.(this); },
    closest(sel) { return String(sel).includes(".ql-editor") && this.className.includes("ql-editor") ? this : null; },
    querySelector(sel) {
      if (sel.startsWith("#") && this.id === sel.slice(1)) return this;
      if (String(sel).includes("ql-editor") && this.className.includes("ql-editor")) return this;
      for (const c of this.children) { const hit = c.querySelector?.(sel); if (hit) return hit; }
      return null;
    },
    dispatchEvent() { return true; },
  };
  for (const ch of children) node.appendChild(ch);
  return node;
}

test("test_installPreSendThinkingGuard_blockGate", async () => {
  const { BlockDispositionTracker } = await import("../../../../lib/javascript/mxy/chatx/BlockDispositionTracker.js");
  const { ComposerDomStamper } = await import("../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js");
  const clickListeners = [];
  const bulletList = makeBootNode("ul", {}, [makeBootNode("li", { "data-list": "bullet" }, ["Keep Quill list node"])]);
  const editor = makeBootNode("div", { class: "ql-editor" }, [makeBootNode("p", {}, ["[HIGH]"]), bulletList]);
  const body = makeBootNode("body", {}, [editor]);
  const sendBtn = { closest: (sel) => (String(sel).includes("send-button") ? sendBtn : null) };
  const doc = {
    body, documentElement: { getAttribute: () => null }, activeElement: editor,
    createElement: (t) => makeBootNode(t),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelector: (s) => body.querySelector(s),
    addEventListener(type, fn) { if (type === "click") clickListeners.push(fn); },
  };
  let decorateCalls = 0, sendTriggers = 0;
  const tracker = new BlockDispositionTracker({ sessionStore: null, pathScope: "/app/c_gate" });
  const hud = {
    appliedBlockIds: new Set(["t1-b1"]),
    dispositionTracker: tracker,
    compactionGuard: {
      stampComposerDomSync(d) {
        ComposerDomStamper.stampComposerDomSync(d, {
          stampTextFn: (txt) => ({ stamped: true, promptText: `${txt}\n\n[WMC-KV t=2 pin=abcdef]` }),
        });
      },
    },
    attachController: { resetChainCount() {} },
    els: { noticeToast: { classList: { remove() {} } } },
    _decorateCaptureBlocks() { decorateCalls += 1; },
    hideQuotaOverrideToast() {}, showQuotaOverrideToast() {}, showNotice() {},
    turns: [{
      turnNumber: 1, isStreaming: false,
      captureBlocks: [
        { blockId: "t1-b1", turnNumber: 1, isCaptureBlock: true, channels: ["FILE"] },
        { blockId: "t1-b2", turnNumber: 1, isCaptureBlock: true, channels: ["EXEC"] },
      ],
    }],
  };
  const guard = installPreSendThinkingGuard({
    doc, win: { location: { pathname: "/app/c_gate" }, addEventListener() {} }, hud,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) return { verified: true, statusCode: "VERIFIED" };
      if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) { sendTriggers += 1; return { ok: true }; }
      return { ok: true };
    },
  });

  let prevented = false;
  clickListeners[0]({ isTrusted: true, target: sendBtn, preventDefault() { prevented = true; }, stopImmediatePropagation() {} });
  assert.equal(prevented, true);
  assert.equal(sendTriggers, 0);
  assert.ok(body.querySelector("#wmc-gemx-unhandled-blocks-modal"));

  await body.querySelector("#gxBtnUnhandledCancel").clickAsync();
  assert.equal(body.querySelector("#wmc-gemx-unhandled-blocks-modal"), null);
  assert.equal(sendTriggers, 0);

  const subRes = await guard.submitEditorPrompt(editor);
  assert.equal(subRes.blockedByUnhandledBlocks, true);
  await body.querySelector("#gxBtnSkipAllAndSend").clickAsync();
  assert.equal(sendTriggers, 1);
  assert.equal(decorateCalls, 1);
  assert.equal(bulletList.parentNode, editor);
  const trailers = editor.children.filter((c) => c.getAttribute("data-wmc-kv-trailer") === "1");
  assert.equal(trailers.length, 2);
  assert.equal(trailers[0].textContent, "[WMC-BLOCK-RECEIPTS v1 t=2: T1#1=APPLIED(FILE) T1#2=SKIPPED(EXEC)]");
  assert.ok(GemxConfig.utf8ByteLength(trailers[0].textContent) <= 400);
  assert.equal(trailers[1].textContent, "[WMC-KV t=2 pin=abcdef]");
});

test("test_installPreSendThinkingGuard_yoloAndCap", async () => {
  const { BlockDispositionTracker } = await import("../../../../lib/javascript/mxy/chatx/BlockDispositionTracker.js");
  const editor = makeBootNode("div", { class: "ql-editor" }, [makeBootNode("p", {}, ["[MED]"]), makeBootNode("p", {}, ["Continue"])]);
  const body = makeBootNode("body", {}, [editor]);
  const doc = {
    body, documentElement: { getAttribute: () => null }, activeElement: editor,
    createElement: (t) => makeBootNode(t),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelector: (s) => body.querySelector(s),
    addEventListener() {},
  };
  let sprintRunning = false, sendTriggers = 0;
  const manyBlocks = Array.from({ length: 26 }, (_, i) => ({
    blockId: `t2-b${i + 1}`, turnNumber: 2, isCaptureBlock: true, channels: i === 25 ? ["PATCH"] : ["FILE"],
  }));
  const applied = new Set(manyBlocks.slice(0, 25).map((b) => b.blockId));
  const hud = {
    appliedBlockIds: applied,
    dispositionTracker: new BlockDispositionTracker({ sessionStore: null, pathScope: "/app/c_cap" }),
    sprintController: { isRunning: () => sprintRunning, isStagedSprintPrompt: () => false },
    attachController: { resetChainCount() {} },
    els: { noticeToast: { classList: { remove() {} } } },
    hideQuotaOverrideToast() {}, showQuotaOverrideToast() {}, showNotice() {},
    turns: [{ turnNumber: 2, isStreaming: false, captureBlocks: manyBlocks }],
  };
  const guard = installPreSendThinkingGuard({
    doc, win: { location: { pathname: "/app/c_cap" }, addEventListener() {} }, hud,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) return { verified: true, statusCode: "VERIFIED" };
      if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) { sendTriggers += 1; return { ok: true }; }
      return { ok: true };
    },
  });

  await guard.submitEditorPrompt(editor);
  assert.equal(sendTriggers, 0);
  await body.querySelector("#gxBtnUnhandledSendAnyway").clickAsync();
  assert.equal(sendTriggers, 1);
  const receiptNode = editor.children.find((c) => c.getAttribute("data-wmc-kv-trailer") === "1");
  assert.ok(receiptNode);
  assert.ok(GemxConfig.utf8ByteLength(receiptNode.textContent) <= 400);
  assert.match(receiptNode.textContent, /T2#26=PENDING\(PATCH\)\]$/);

  sprintRunning = true;
  await guard.submitEditorPrompt(editor);
  assert.equal(body.querySelector("#wmc-gemx-unhandled-blocks-modal"), null);
  assert.equal(sendTriggers, 2);
});

test("test_sendRuntimeMessage_invalidated", async () => {
  const prevChrome = globalThis.chrome;
  try {
    globalThis.chrome = {
      runtime: {
        lastError: { message: "Extension context invalidated." },
        sendMessage(_payload, cb) { cb(undefined); },
      },
    };
    const invRes = await sendRuntimeMessage({ type: "PING" });
    assert.deepEqual(invRes, { ok: false, contextInvalidated: true });

    globalThis.chrome = {
      runtime: {
        lastError: null,
        sendMessage() { throw new Error("Extension context invalidated."); },
      },
    };
    const syncInvRes = await sendRuntimeMessage({ type: "PING" });
    assert.deepEqual(syncInvRes, { ok: false, contextInvalidated: true });

    globalThis.chrome = {
      runtime: {
        lastError: { message: "Receiving end does not exist." },
        sendMessage(_payload, cb) { cb(undefined); },
      },
    };
    await assert.rejects(() => sendRuntimeMessage({ type: "PING" }), /Receiving end does not exist/);

    globalThis.chrome = {
      runtime: {
        lastError: null,
        sendMessage(payload, cb) { cb({ ok: true, echo: payload.type }); },
      },
    };
    const okRes = await sendRuntimeMessage({ type: "PING" });
    assert.deepEqual(okRes, { ok: true, echo: "PING" });
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test("test_installPreSendThinkingGuard_slashStop", async () => {
  const clickListeners = [];
  let composerText = "/neon med\nBootstrap facade slash sync";
  const ensurePayloads = [];
  let sendCount = 0;

  const editorNode = {
    get innerText() { return composerText; },
    get textContent() { return composerText; },
    closest: (sel) => (String(sel).includes(".ql-editor") ? editorNode : null),
  };
  const makeTargetBtn = (ariaLabel, cls = "send-button") => ({
    className: cls,
    getAttribute: (k) => (k === "aria-label" ? ariaLabel : k === "class" ? cls : null),
    closest(sel) {
      return String(sel).includes("send-button") ? this : null;
    },
  });
  const mockDoc = {
    documentElement: { getAttribute: () => null },
    activeElement: editorNode,
    querySelector: (sel) => (String(sel).includes("ql-editor") ? editorNode : null),
    addEventListener(type, fn) { if (type === "click") clickListeners.push(fn); },
  };

  installPreSendThinkingGuard({
    doc: mockDoc,
    win: { location: { pathname: "/app/chat_facade" }, addEventListener() {} },
    hud: {
      attachController: { resetChainCount() {} },
      els: { noticeToast: { classList: { remove() {} } } },
      hideQuotaOverrideToast() {},
      showQuotaOverrideToast() {},
      showNotice() {},
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
        ensurePayloads.push(msg);
        return { verified: true, statusCode: "VERIFIED" };
      }
      if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) {
        sendCount += 1;
        return { ok: true };
      }
      return { ok: true };
    },
  });

  let stopPrevented = false;
  clickListeners[0]({
    isTrusted: true,
    target: makeTargetBtn("Stop response", "send-button stop"),
    preventDefault() { stopPrevented = true; },
    stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(stopPrevented, false);
  assert.equal(ensurePayloads.length, 0);
  assert.equal(sendCount, 0);

  let sendPrevented = false;
  clickListeners[0]({
    isTrusted: true,
    target: makeTargetBtn("Send message", "send-button submit"),
    preventDefault() { sendPrevented = true; },
    stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sendPrevented, true);
  assert.equal(ensurePayloads.length, 1);
  assert.equal(ensurePayloads[0].model, "4 Neon");
  assert.equal(ensurePayloads[0].targetLevel, "MED");
  assert.equal(ensurePayloads[0].allowFamilySwitch, true);
  assert.equal(sendCount, 1);
});

test("test_installMainWorldSleepBridge_invalidated", async () => {
  class FakeCustomEvent {
    constructor(type, init = {}) { this.type = type; this.bubbles = Boolean(init.bubbles); this.detail = init.detail ?? null; }
  }
  const makeFixture = (messenger) => {
    const attrs = new Map(), listeners = new Map(), doneEvents = [], fallbackDelays = [];
    let invalidatedCalls = 0, msgCalls = 0;
    const doc = {
      documentElement: {
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        setAttribute: (k, v) => attrs.set(k, String(v)),
        removeAttribute: (k) => attrs.delete(k),
      },
      dispatchEvent(ev) { if (ev.type === "wmc:gemx-sleep-done") doneEvents.push(JSON.parse(ev.detail)); return true; },
    };
    const win = {
      CustomEvent: FakeCustomEvent,
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter((x) => x !== fn)); },
      emit(ev) { for (const fn of (listeners.get(ev.type) || []).slice()) fn(ev); },
    };
    win.setTimeout = function strictSet(fn, ms) {
      if (this !== win) throw new TypeError("Illegal invocation");
      fallbackDelays.push(ms); fn(); return 1;
    };
    const handle = installMainWorldSleepBridge({
      doc, win, onInvalidated: () => { invalidatedCalls += 1; },
      runtimeMessenger: async (m) => { msgCalls += 1; return await messenger(m); },
    });
    return { attrs, listeners, doneEvents, fallbackDelays, win, handle, getCounts: () => ({ invalidatedCalls, msgCalls }) };
  };

  let mode = "ok";
  const fx = makeFixture(async () => (mode === "ok" ? { ok: true } : { ok: false, contextInvalidated: true }));
  assert.equal(fx.attrs.get("data-wmc-gemx-sleep-bridge"), "1");
  fx.win.emit(new FakeCustomEvent("wmc:gemx-sleep-req", { detail: JSON.stringify({ reqId: "r-ok", ms: 25 }) }));
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(fx.doneEvents, [{ reqId: "r-ok" }]);
  assert.deepEqual(fx.fallbackDelays, []);

  mode = "invalidated";
  fx.win.emit(new FakeCustomEvent("wmc:gemx-sleep-req", { detail: JSON.stringify({ reqId: "r-inv", ms: 40 }) }));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fx.handle.isDisposed(), true);
  assert.equal(fx.attrs.has("data-wmc-gemx-sleep-bridge"), false);
  assert.equal((fx.listeners.get("wmc:gemx-sleep-req") || []).length, 0);
  assert.deepEqual(fx.fallbackDelays, [40]);
  assert.deepEqual(fx.doneEvents[1], { reqId: "r-inv", contextInvalidated: true });
  assert.deepEqual(fx.getCounts(), { invalidatedCalls: 1, msgCalls: 2 });

  // Post-teardown requests must never re-enter runtimeMessenger.
  fx.win.emit(new FakeCustomEvent("wmc:gemx-sleep-req", { detail: JSON.stringify({ reqId: "r-after", ms: 15 }) }));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fx.getCounts().msgCalls, 2);

  // Thrown invalidation error must also tear down cleanly via bound setTimeout fallback.
  const fxErr = makeFixture(async () => { throw new Error("Extension context invalidated."); });
  fxErr.win.emit(new FakeCustomEvent("wmc:gemx-sleep-req", { detail: JSON.stringify({ reqId: "r-throw", ms: 30 }) }));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fxErr.handle.isDisposed(), true);
  assert.deepEqual(fxErr.fallbackDelays, [30]);
  assert.deepEqual(fxErr.doneEvents, [{ reqId: "r-throw", contextInvalidated: true }]);
  assert.equal(fxErr.getCounts().invalidatedCalls, 1);
});

test("test_bindBootstrapLifecycleTeardown_pagehide", () => {
  const winMap = new Map(), docMap = new Map();
  const win = {
    location: { href: "https://gemini.google.com/app/ph1", pathname: "/app/ph1" },
    addEventListener(ev, fn) { winMap.set(ev, [...(winMap.get(ev) || []), fn]); },
    removeEventListener(ev, fn) { winMap.set(ev, (winMap.get(ev) || []).filter((x) => x !== fn)); },
    emit(ev) { for (const fn of (winMap.get(ev) || []).slice()) fn({ type: ev }); },
  };
  const doc = {
    title: "Google Gemini", hidden: false, visibilityState: "visible", body: { tagName: "BODY" },
    querySelector: () => null,
    addEventListener(ev, fn) { docMap.set(ev, [...(docMap.get(ev) || []), fn]); },
    removeEventListener(ev, fn) { docMap.set(ev, (docMap.get(ev) || []).filter((x) => x !== fn)); },
  };
  let obsDisconnected = 0, clearedInt = null, lateDisposed = 0;
  class TrackingObs { observe() {} disconnect() { obsDisconnected += 1; } }
  const lifecycle = bindBootstrapLifecycleTeardown({ win });
  const hooks = IdleTabDomPollGuard.installBootstrapPolls({
    doc, win,
    hud: { refreshFromDom() {}, pollBridgeStatus: async () => {}, syncActiveTurnFromScroll() {} },
    MutationObserverCtor: TrackingObs,
    setTimeoutFn: () => 1, clearTimeoutFn: () => {},
    setIntervalFn: () => 99, clearIntervalFn: (id) => { clearedInt = id; },
  });
  lifecycle.add(() => hooks.dispose());
  win.emit("pagehide");
  assert.equal(lifecycle.isDisposed(), true);
  assert.equal(obsDisconnected, 1);
  assert.equal(clearedInt, 99);
  assert.equal((winMap.get("pagehide") || []).length, 0);
  // Adding a cleanup after disposal must invoke it immediately so late mounts cannot leak.
  lifecycle.add(() => { lateDisposed += 1; });
  assert.equal(lateDisposed, 1);
});
