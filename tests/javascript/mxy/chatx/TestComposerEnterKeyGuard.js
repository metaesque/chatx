import test from "node:test";
import assert from "node:assert/strict";
import { ComposerEnterKeyGuard } from "../../../../lib/javascript/mxy/chatx/ComposerEnterKeyGuard.js";
import { PromptAttachmentGuard } from "../../../../lib/javascript/mxy/core/chromex/PromptAttachmentGuard.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { installPreSendThinkingGuard } from "../../../../ext/gemx_bootstrap.js";

function createComposerMockDom({ promptText = "- bullet", chips = [], quillHandlesShiftEnter = false } = {}) {
  const winListeners = { keydown: [], click: [], popstate: [] };
  const docListeners = { keydown: [], click: [] };
  let execCalls = 0;
  let inputEvents = 0;
  const dispatchedOnEditor = [];

  const makeEl = (tag, attrs = {}) => {
    const elListeners = {};
    const attrMap = { ...attrs };
    const el = {
      tagName: String(tag || "div").toUpperCase(),
      id: attrs.id || "",
      className: attrs.className || "",
      disabled: Boolean(attrs.disabled),
      textContent: attrs.textContent ?? "",
      innerText: attrs.innerText ?? attrs.textContent ?? "",
      style: { cssText: "" },
      classList: { remove() {}, add() {} },
      parentNode: null,
      parentElement: null,
      children: [],
      childNodes: [],
      focused: false,
      clicked: 0,
      get firstChild() {
        return el.childNodes[0] || null;
      },
      get nextSibling() {
        if (!el.parentNode) return null;
        const idx = el.parentNode.childNodes.indexOf(el);
        return idx >= 0 ? el.parentNode.childNodes[idx + 1] || null : null;
      },
      getAttribute: (k) => (k in attrMap ? attrMap[k] : null),
      setAttribute: (k, v) => {
        attrMap[k] = String(v);
        if (k === "id") el.id = String(v);
      },
      appendChild(child) {
        if (child && child.__isFrag) {
          for (const c of [...child.childNodes]) el.appendChild(c);
          child.childNodes = [];
          return child;
        }
        child.parentNode = el;
        child.parentElement = el;
        el.childNodes.push(child);
        if (child.tagName) el.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = el;
        child.parentElement = el;
        const idx = ref ? el.childNodes.indexOf(ref) : -1;
        if (idx >= 0) el.childNodes.splice(idx, 0, child);
        else el.childNodes.push(child);
        if (child.tagName) {
          const cIdx = ref ? el.children.indexOf(ref) : -1;
          if (cIdx >= 0) el.children.splice(cIdx, 0, child);
          else el.children.push(child);
        }
        return child;
      },
      removeChild(child) {
        el.childNodes = el.childNodes.filter((c) => c !== child);
        el.children = el.children.filter((c) => c !== child);
        child.parentNode = null;
        child.parentElement = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      querySelector(sel) {
        if (sel === "br") return el.children.find((c) => c.tagName === "BR") || null;
        return null;
      },
      contains(node) {
        for (let cur = node; cur; cur = cur.parentNode) {
          if (cur === el) return true;
        }
        return false;
      },
      focus() {
        el.focused = true;
        doc.activeElement = el;
      },
      addEventListener(type, fn) {
        (elListeners[type] = elListeners[type] || []).push(fn);
      },
      dispatchEvent(ev) {
        dispatchedOnEditor.push(ev);
        if (ev?.type === "input") {
          inputEvents += 1;
          return true;
        }
        if (ev?.type === "keydown") {
          dispatchCapture("keydown", { ...ev, target: el });
          if (quillHandlesShiftEnter && ev.shiftKey && ev.key === "Enter" && ev.keyCode === 13) {
            el.textContent += "\n- ";
            el.innerText = el.textContent;
            ev.preventDefault?.();
            return false;
          }
        }
        return !ev?.defaultPrevented;
      },
      click() {
        el.clicked += 1;
        const clickEv = {
          type: "click",
          isTrusted: false,
          target: el,
          defaultPrevented: false,
          immediateStopped: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {},
          stopImmediatePropagation() {
            this.immediateStopped = true;
          },
        };
        dispatchCapture("click", clickEv);
        if (!clickEv.immediateStopped) {
          for (const fn of elListeners.click || []) fn(clickEv);
        }
        return clickEv;
      },
      closest(sel) {
        const s = String(sel || "");
        for (let cur = el; cur; cur = cur.parentNode) {
          if (s.includes("#wmc-gemx-root") && cur.id === "wmc-gemx-root") return cur;
          if (s.includes("data-gemx-injected") && cur.getAttribute?.("data-gemx-injected")) return cur;
          if (s.includes("wmc-attach-guard") && cur.getAttribute?.("data-wmc-attach-guard")) return cur;
          if (s.includes("ql-editor") && cur === editor) return editor;
          if (s.includes("textbox") && cur === editor) return editor;
          if (s.includes("send-button") && cur === sendBtn) return sendBtn;
        }
        return null;
      },
    };
    return el;
  };

  const body = makeEl("body");
  const editor = makeEl("div", {
    className: "ql-editor",
    contenteditable: "true",
    textContent: promptText,
    innerText: promptText,
  });
  const sendBtn = makeEl("button", {
    className: "send-button",
    "aria-label": "Send message",
  });
  const stopBtn = makeEl("button", {
    className: "send-button",
    "aria-label": "Stop response",
  });
  body.appendChild(editor);
  body.appendChild(sendBtn);
  const chipEls = chips.map((name) => makeEl("div", { "data-file-name": name, textContent: name }));

  let activeSelection = null;

  const doc = {
    body,
    activeElement: editor,
    documentElement: makeEl("html"),
    execCommand() {
      execCalls += 1;
      throw new Error("document.execCommand is strictly forbidden");
    },
    createElement: (tag) => makeEl(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null }),
    getSelection: () => activeSelection,
    getElementById(id) {
      return body.children.find((c) => c.id === id) || null;
    },
    querySelector(sel) {
      const s = String(sel || "");
      if (s.includes("wmc-attach-guard")) {
        return body.children.find((c) => c.getAttribute?.("data-wmc-attach-guard")) || null;
      }
      if (s.includes("ql-editor") || s.includes("textbox")) return editor;
      if (s.includes("send-button")) return sendBtn;
      return null;
    },
    querySelectorAll(sel) {
      const s = String(sel || "");
      if (s.includes("uploader-file-preview")) return chipEls;
      if (s.includes("send-button")) return [stopBtn, sendBtn];
      return [];
    },
    addEventListener(type, fn) {
      (docListeners[type] = docListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn);
    },
  };

  const win = {
    location: { pathname: "/app/chat_b1" },
    getSelection: () => activeSelection,
    addEventListener(type, fn) {
      (winListeners[type] = winListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      winListeners[type] = (winListeners[type] || []).filter((f) => f !== fn);
    },
  };

  function dispatchCapture(type, ev) {
    const list = [...(winListeners[type] || []), ...(docListeners[type] || [])];
    for (const fn of list) {
      fn(ev);
      if (ev.immediateStopped) break;
    }
    return ev;
  }

  return {
    doc,
    win,
    body,
    editor,
    sendBtn,
    stopBtn,
    makeEl,
    dispatchCapture,
    setSelection: (sel) => {
      activeSelection = sel;
    },
    getExecCalls: () => execCalls,
    getInputEvents: () => inputEvents,
    getDispatchedOnEditor: () => dispatchedOnEditor.slice(),
    getListenerCount: () => winListeners.keydown.length + docListeners.keydown.length,
  };
}

function makeKeyEvt(target, overrides = {}) {
  return {
    type: "keydown",
    key: "Enter",
    code: "Enter",
    isTrusted: true,
    isComposing: false,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target,
    defaultPrevented: false,
    immediateStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {
      this.immediateStopped = true;
    },
    ...overrides,
  };
}

test("test_constructor_enabledByDefault", () => {
  const env = createComposerMockDom();
  const disabledGuard = new ComposerEnterKeyGuard({ doc: env.doc, win: env.win, enabled: false }).install();
  assert.equal(disabledGuard.enabled, false);
  assert.equal(env.getListenerCount(), 0);

  const guard = new ComposerEnterKeyGuard({ doc: env.doc, win: env.win });
  assert.equal(guard.enabled, true);
  assert.equal(guard.install(), guard);
  assert.equal(guard.install(), guard);
  assert.equal(env.getListenerCount(), 2);
  guard.uninstall();
  assert.equal(env.getListenerCount(), 0);
});

test("test_resolveEditorTarget_ignoresGemxNodes", () => {
  const env = createComposerMockDom();
  assert.equal(ComposerEnterKeyGuard.resolveEditorTarget({ target: env.editor }, env.doc), env.editor);

  const hudRoot = env.makeEl("div", { id: "wmc-gemx-root" });
  const hudBtn = hudRoot.appendChild(env.makeEl("button"));
  assert.equal(ComposerEnterKeyGuard.resolveEditorTarget({ target: hudBtn }, env.doc), null);

  const modalNode = env.makeEl("div", { "data-wmc-attach-guard": "1" });
  assert.equal(ComposerEnterKeyGuard.resolveEditorTarget({ target: modalNode }, env.doc), null);
});

test("test_classifyEditorEnterKey_modifiers", () => {
  assert.equal(ComposerEnterKeyGuard.classifyEditorEnterKey({ key: "Enter" }), "newline");
  assert.equal(ComposerEnterKeyGuard.classifyEditorEnterKey({ key: "Enter", shiftKey: true }), "passthrough");
  assert.equal(ComposerEnterKeyGuard.classifyEditorEnterKey({ key: "Enter", metaKey: true }), "send");
  assert.equal(ComposerEnterKeyGuard.classifyEditorEnterKey({ key: "Enter", ctrlKey: true }), "send");
  assert.equal(ComposerEnterKeyGuard.classifyEditorEnterKey({ key: "Enter", altKey: true, shiftKey: true }), "passthrough");
  assert.equal(ComposerEnterKeyGuard.classifyEditorEnterKey({ key: "Enter", isComposing: true }), "passthrough");
  assert.equal(ComposerEnterKeyGuard.classifyEditorEnterKey({ key: "Enter", keyCode: 229 }), "passthrough");
  assert.equal(ComposerEnterKeyGuard.classifyEditorEnterKey({ key: "Tab" }), "passthrough");
});

test("test_handleKeydown_bareEnterSyntheticQuill", () => {
  const env = createComposerMockDom({ promptText: "- item one", quillHandlesShiftEnter: true });
  const guard = new ComposerEnterKeyGuard({ doc: env.doc, win: env.win }).install();

  const ev = env.dispatchCapture("keydown", makeKeyEvt(env.editor));
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev.immediateStopped, true);
  assert.equal(env.editor.textContent, "- item one\n- ");
  assert.equal(env.getInputEvents(), 0);
  assert.equal(env.getExecCalls(), 0);
  assert.equal(env.sendBtn.clicked, 0);

  const synth = env.getDispatchedOnEditor().find((d) => d?.type === "keydown");
  assert.ok(synth);
  assert.equal(synth.shiftKey, true);
  assert.equal(synth.keyCode, 13);
  assert.equal(synth.which, 13);
  guard.uninstall();
});

test("test_insertNewlineInEditor_domSplitList", () => {
  const env = createComposerMockDom({ promptText: "", quillHandlesShiftEnter: false });
  const li = env.makeEl("li", { className: "ql-indent-1", "data-list": "bullet" });
  const txtNode = env.doc.createTextNode("alpha beta");
  li.appendChild(txtNode);
  env.editor.appendChild(li);

  let appliedRange = null;
  env.doc.createRange = () => ({
    startContainer: txtNode,
    endContainer: txtNode,
    startOffset: 5,
    endOffset: 5,
    collapsed: true,
    selectNodeContents(node) {
      this._target = node;
    },
    setStart(node, offset) {
      this.startContainer = node;
      this.startOffset = offset;
    },
    collapse() {
      this.collapsed = true;
    },
    extractContents() {
      const rest = txtNode.textContent.slice(this.startOffset);
      txtNode.textContent = txtNode.textContent.slice(0, this.startOffset);
      return { __isFrag: true, childNodes: [env.doc.createTextNode(rest)] };
    },
  });
  env.setSelection({
    anchorNode: txtNode,
    anchorOffset: 5,
    focusNode: txtNode,
    focusOffset: 5,
    rangeCount: 1,
    getRangeAt: () => ({
      startContainer: txtNode,
      endContainer: txtNode,
      startOffset: 5,
      endOffset: 5,
      collapsed: true,
    }),
    removeAllRanges() {},
    addRange(r) {
      appliedRange = r;
    },
  });

  const ok = ComposerEnterKeyGuard.insertNewlineInEditor(env.editor, env.doc, env.win);
  assert.equal(ok, true);
  assert.equal(env.editor.children.length, 2);
  assert.equal(txtNode.textContent, "alpha");
  const secondLi = env.editor.children[1];
  assert.equal(secondLi.tagName, "LI");
  assert.equal(secondLi.className, "ql-indent-1");
  assert.equal(secondLi.getAttribute("data-list"), "bullet");
  assert.equal(secondLi.childNodes[0].textContent, " beta");
  assert.equal(appliedRange.startContainer, secondLi);
  assert.equal(appliedRange.startOffset, 0);
  assert.equal(env.getInputEvents(), 1);
  assert.equal(env.getExecCalls(), 0);
});

test("test_handleKeydown_modEnterClicksSend", () => {
  const env = createComposerMockDom({ promptText: "Ship v1.13.26" });
  const guard = new ComposerEnterKeyGuard({ doc: env.doc, win: env.win }).install();

  const cmdEv = env.dispatchCapture("keydown", makeKeyEvt(env.editor, { metaKey: true }));
  assert.equal(cmdEv.defaultPrevented, true);
  assert.equal(cmdEv.immediateStopped, true);
  assert.equal(env.stopBtn.clicked, 0);
  assert.equal(env.sendBtn.clicked, 1);

  const ctrlEv = env.dispatchCapture("keydown", makeKeyEvt(env.editor, { ctrlKey: true }));
  assert.equal(ctrlEv.defaultPrevented, true);
  assert.equal(env.sendBtn.clicked, 2);
  assert.equal(env.getExecCalls(), 0);
  guard.uninstall();
});

test("test_isAttachmentModalOpen_ignoresEditorStub", () => {
  const env = createComposerMockDom({ promptText: "Line 1" });
  env.doc.querySelector = () => env.editor;
  const guard = new ComposerEnterKeyGuard({ doc: env.doc, win: env.win }).install();
  assert.equal(guard.isAttachmentModalOpen(), false);
  guard.uninstall();
});

test("test_handleKeydown_skipsComposingAndModal", () => {
  const env = createComposerMockDom({ promptText: "Draft line", quillHandlesShiftEnter: true });
  let modalOpen = false;
  const guard = new ComposerEnterKeyGuard({
    doc: env.doc,
    win: env.win,
    isModalOpen: () => modalOpen,
  }).install();

  const imeEv = env.dispatchCapture("keydown", makeKeyEvt(env.editor, { isComposing: true }));
  assert.equal(imeEv.defaultPrevented, false);

  modalOpen = true;
  const modalEv = env.dispatchCapture("keydown", makeKeyEvt(env.editor));
  assert.equal(modalEv.defaultPrevented, false);
  assert.equal(env.editor.textContent, "Draft line");

  modalOpen = false;
  env.win.__WMC_GEMX_REPLAYING_SEND__ = true;
  const replayEv = env.dispatchCapture("keydown", makeKeyEvt(env.editor, { metaKey: true }));
  assert.equal(replayEv.defaultPrevented, false);
  assert.equal(env.sendBtn.clicked, 0);
  guard.uninstall();
});

test("test_flow_attachmentAndThinkingGuardOrder", async () => {
  const callOrder = [];
  const env = createComposerMockDom({
    promptText: "[HIGH]\nI have attached missing_spec.pdf",
    chips: [],
    quillHandlesShiftEnter: true,
  });
  const uploadedRegistry = new Map();
  const attachmentGuard = new PromptAttachmentGuard({
    doc: env.doc,
    win: env.win,
    uploadedRegistry,
    onCancel: () => callOrder.push("modal_cancelled"),
  });
  const enterKeyGuard = new ComposerEnterKeyGuard({
    doc: env.doc,
    win: env.win,
    attachmentGuard,
  }).install();
  attachmentGuard.install();

  const hud = {
    attachmentGuard,
    enterKeyGuard,
    els: { noticeToast: { classList: { remove() {} } } },
    showNotice() {},
    hideQuotaOverrideToast() {},
    showQuotaOverrideToast() {},
    compactionGuard: {
      stampComposerDomSync: () => callOrder.push("stamp_kv"),
    },
    attachController: { resetChainCount() {} },
  };
  installPreSendThinkingGuard({
    doc: env.doc,
    win: env.win,
    hud,
    attachmentGuard,
    enterKeyGuard,
    runtimeMessenger: async (msg) => {
      callOrder.push(msg.type);
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
        return { verified: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
      }
      if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) {
        return { ok: true, sent: true };
      }
      return { ok: true };
    },
  });

  env.dispatchCapture("keydown", makeKeyEvt(env.editor));
  assert.equal(attachmentGuard._modalBackdrop, null);
  assert.equal(callOrder.length, 0);
  assert.match(env.editor.textContent, /\n- $/);

  env.dispatchCapture("keydown", makeKeyEvt(env.editor, { metaKey: true }));
  assert.ok(attachmentGuard._modalBackdrop);
  assert.equal(env.sendBtn.clicked, 0);
  assert.equal(callOrder.length, 0);

  env.dispatchCapture("keydown", makeKeyEvt(attachmentGuard._modalBackdrop, { key: "Escape", code: "Escape" }));
  assert.equal(attachmentGuard._modalBackdrop, null);
  uploadedRegistry.set("f1", { name: "missing_spec.pdf" });

  env.dispatchCapture("keydown", makeKeyEvt(env.editor, { ctrlKey: true }));
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(env.sendBtn.clicked, 1);
  assert.deepEqual(callOrder, [
    "modal_cancelled",
    GemxConfig.MSG.ENSURE_THINKING_IN_TAB,
    "stamp_kv",
    GemxConfig.MSG.TRIGGER_SEND_IN_TAB,
  ]);
  assert.equal(env.getExecCalls(), 0);

  enterKeyGuard.uninstall();
  attachmentGuard.uninstall();
});
