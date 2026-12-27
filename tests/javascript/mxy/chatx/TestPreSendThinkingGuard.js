import test from "node:test";
import assert from "node:assert/strict";
import { ComposerEnterKeyGuard } from "../../../../lib/javascript/mxy/chatx/ComposerEnterKeyGuard.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { PreSendThinkingGuard } from "../../../../lib/javascript/mxy/chatx/PreSendThinkingGuard.js";

function makeBtn(attrs = {}, children = []) {
  return {
    tagName: "BUTTON",
    attrs: { ...attrs },
    className: String(attrs.class || ""),
    children,
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? String(this.attrs[k]) : null;
    },
    closest(sel) {
      return String(sel).includes("send-button") || String(sel).includes("Send") ? this : null;
    },
    querySelectorAll() {
      return this.children;
    },
  };
}

test("test_resolveManualPickerRequest_slash", () => {
  const cHigh = PreSendThinkingGuard.resolveManualPickerRequest("/carbon high\nDesign system");
  assert.equal(cHigh.hasSlashHeader, true);
  assert.equal(cHigh.model, "4 Carbon");
  assert.equal(cHigh.modelFamily, "carbon");
  assert.equal(cHigh.gear, "HIGH");
  assert.equal(cHigh.allowFamilySwitch, true);
  assert.deepEqual(PreSendThinkingGuard.buildEnsureThinkingMessage(cHigh), {
    type: GemxConfig.MSG.ENSURE_THINKING_IN_TAB,
    targetLevel: "HIGH",
    model: "4 Carbon",
    targetModel: "4 Carbon",
    allowFamilySwitch: true,
  });

  const nMed = PreSendThinkingGuard.resolveManualPickerRequest("/neon med\nImplement batch");
  assert.equal(nMed.model, "4 Neon");
  assert.equal(nMed.gear, "MED");
  assert.equal(nMed.allowFamilySwitch, true);

  const hydroDef = PreSendThinkingGuard.resolveManualPickerRequest("/hydrogen\nFast lookup");
  assert.equal(hydroDef.model, "4 Hydrogen");
  assert.equal(hydroDef.gear, "LOW");
  assert.equal(hydroDef.allowFamilySwitch, true);

  const slashPlusTag = PreSendThinkingGuard.resolveManualPickerRequest("/carbon\n[MED]\nBody");
  assert.equal(slashPlusTag.model, "4 Carbon");
  assert.equal(slashPlusTag.gear, "MED");
  assert.equal(slashPlusTag.allowFamilySwitch, true);

  const bareHigh = PreSendThinkingGuard.resolveManualPickerRequest("[HIGH]\nKeep current family");
  assert.equal(bareHigh.hasSlashHeader, false);
  assert.equal(bareHigh.model, "");
  assert.equal(bareHigh.gear, "HIGH");
  assert.equal(bareHigh.allowFamilySwitch, false);
  assert.deepEqual(PreSendThinkingGuard.buildEnsureThinkingMessage(bareHigh), {
    type: GemxConfig.MSG.ENSURE_THINKING_IN_TAB,
    targetLevel: "HIGH",
  });

  const posixPath = PreSendThinkingGuard.resolveManualPickerRequest("/Users/alice/project/file.js");
  assert.equal(posixPath.hasSlashHeader, false);
  assert.equal(posixPath.model, "");
  assert.equal(posixPath.gear, "NONE");
  assert.equal(posixPath.allowFamilySwitch, false);
});

test("test_isStopResponseButton_variants", () => {
  const stopAria = makeBtn({ class: "send-button", "aria-label": "Stop response" });
  assert.equal(PreSendThinkingGuard.isStopResponseButton(stopAria), true);

  const stopTooltip = makeBtn({ class: "send-button", mattooltip: "Stop generating" });
  assert.equal(PreSendThinkingGuard.isStopResponseButton(stopTooltip), true);

  const stopCls = makeBtn({ class: "send-button stop", "aria-label": "Send message" });
  assert.equal(PreSendThinkingGuard.isStopResponseButton(stopCls), true);

  const stopIconChild = {
    tagName: "MAT-ICON",
    attrs: { "aria-hidden": "true", fonticon: "stop" },
    textContent: "stop",
    getAttribute(k) { return this.attrs[k] || null; },
    getBoundingClientRect: () => ({ width: 20, height: 20 }),
  };
  const iconOnlyStop = makeBtn({ class: "send-button" }, [stopIconChild]);
  assert.equal(PreSendThinkingGuard.isStopResponseButton(iconOnlyStop, stopIconChild), true);

  const zeroRectHiddenStop = {
    tagName: "DIV",
    attrs: { class: "stop-icon" },
    className: "stop-icon",
    getAttribute(k) { return this.attrs[k] || null; },
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
  };
  const normalSend = makeBtn({ class: "send-button submit", "aria-label": "Send message" }, [zeroRectHiddenStop]);
  assert.equal(PreSendThinkingGuard.isStopResponseButton(normalSend), false);
});

test("test_flow_manualSlashEnterAndClick", async () => {
  const clickListeners = [];
  const keyListeners = [];
  const docKeyListeners = [];
  let composerText = "/carbon high\nManual Enter slash prompt";
  const ensureMsgs = [];
  const notices = [];
  let sendCount = 0;

  const editor = {
    get innerText() { return composerText; },
    get textContent() { return composerText; },
    closest: (sel) => (String(sel).includes(".ql-editor") ? editor : null),
  };
  const sendBtn = makeBtn({ class: "send-button submit", "aria-label": "Send message" });
  const doc = {
    documentElement: { getAttribute: () => null },
    activeElement: editor,
    querySelector: (sel) => (String(sel).includes("ql-editor") ? editor : null),
    addEventListener(type, fn) {
      if (type === "click") clickListeners.push(fn);
      if (type === "keydown") docKeyListeners.push(fn);
    },
    removeEventListener() {},
  };
  const win = {
    location: { pathname: "/u/1/app/chat_slash" },
    addEventListener(type, fn) { if (type === "keydown") keyListeners.push(fn); },
    removeEventListener() {},
  };
  const hud = {
    attachController: { resetChainCount() {} },
    els: { noticeToast: { classList: { remove() {} } } },
    hideQuotaOverrideToast() {},
    showQuotaOverrideToast() {},
    showNotice(msg) { notices.push(msg); },
  };

  const enterGuard = new ComposerEnterKeyGuard({ doc, win });
  const guard = PreSendThinkingGuard.install({
    doc,
    win,
    hud,
    enterKeyGuard: enterGuard,
    enableStreamSemaphore: false,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
        ensureMsgs.push({ ...msg });
        return { verified: true, statusCode: "VERIFIED" };
      }
      if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) {
        sendCount += 1;
        return { ok: true };
      }
      return { ok: true };
    },
  });

  // 1. Cmd+Enter through ComposerEnterKeyGuard -> submitEditorPrompt
  keyListeners[0]({
    key: "Enter", code: "Enter", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false,
    isComposing: false, target: editor, preventDefault() {}, stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ensureMsgs.length, 1);
  assert.equal(ensureMsgs[0].model, "4 Carbon");
  assert.equal(ensureMsgs[0].targetLevel, "HIGH");
  assert.equal(ensureMsgs[0].allowFamilySwitch, true);
  assert.equal(guard.getLastVerifiedEffort(), "HIGH");
  assert.equal(guard.getLastVerifiedModel(), "carbon");
  assert.equal(sendCount, 1);

  // 2. Switching model family with same HIGH gear invalidates effort cache & syncs /neon high on Send click
  notices.length = 0;
  composerText = "/neon high\nSwitch family via Send click";
  clickListeners[0]({
    isTrusted: true, target: sendBtn, preventDefault() {}, stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ensureMsgs.length, 2);
  assert.equal(ensureMsgs[1].model, "4 Neon");
  assert.equal(ensureMsgs[1].targetLevel, "HIGH");
  assert.equal(ensureMsgs[1].allowFamilySwitch, true);
  assert.equal(guard.getLastVerifiedModel(), "neon");
  assert.ok(notices.some((m) => m.includes("4 Neon")));
  assert.equal(sendCount, 2);

  // 3. Bare Enter key listener (without ComposerEnterKeyGuard interception) with /hydrogen
  enterGuard.uninstall();
  composerText = "/hydrogen\nBare Enter slash send";
  const bareWinGuard = keyListeners[keyListeners.length - 1];
  bareWinGuard({
    key: "Enter", code: "Enter", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
    isComposing: false, target: editor, preventDefault() {}, stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ensureMsgs.length, 3);
  assert.equal(ensureMsgs[2].model, "4 Hydrogen");
  assert.equal(ensureMsgs[2].targetLevel, "LOW");
  assert.equal(ensureMsgs[2].allowFamilySwitch, true);
  assert.equal(sendCount, 3);
});

test("test_flow_stopButtonClickBypass", async () => {
  const clickListeners = [];
  let ensureCalls = 0;
  let sendCalls = 0;
  let paused = 0;
  let stamped = 0;
  const editor = {
    innerText: "/carbon high\nDraft typed while streaming",
    textContent: "/carbon high\nDraft typed while streaming",
    closest: (sel) => (String(sel).includes(".ql-editor") ? editor : null),
  };
  const stopBtn = makeBtn({ class: "send-button stop", "aria-label": "Stop response" });
  const doc = {
    documentElement: { getAttribute: () => null },
    activeElement: editor,
    querySelector: (sel) => (String(sel).includes("ql-editor") ? editor : null),
    addEventListener(type, fn) { if (type === "click") clickListeners.push(fn); },
  };
  const hud = {
    compactionGuard: { stampComposerDomSync() { stamped += 1; } },
    sprintController: {
      isStagedSprintPrompt: () => false,
      promoteStagedComposerSend: () => false,
      pauseForManualUserSend() { paused += 1; return true; },
    },
    showNotice() {},
  };

  PreSendThinkingGuard.install({
    doc,
    win: { location: { pathname: "/app/c_stop" }, addEventListener() {} },
    hud,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) ensureCalls += 1;
      if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) sendCalls += 1;
      return { ok: true, verified: true };
    },
  });

  let prevented = false;
  let stoppedProp = false;
  clickListeners[0]({
    isTrusted: true,
    target: stopBtn,
    preventDefault() { prevented = true; },
    stopImmediatePropagation() { stoppedProp = true; },
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(prevented, false);
  assert.equal(stoppedProp, false);
  assert.equal(ensureCalls, 0);
  assert.equal(sendCalls, 0);
  assert.equal(paused, 0);
  assert.equal(stamped, 0);
});
