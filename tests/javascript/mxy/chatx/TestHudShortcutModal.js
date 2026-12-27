import test from "node:test";
import assert from "node:assert/strict";
import { HudShortcutModal } from "../../../../lib/javascript/mxy/chatx/HudShortcutModal.js";

function makeModalNode(tag = "div", attrs = {}) {
  const listeners = {};
  const attrMap = { ...attrs };
  const classes = new Set(String(attrs.class || "").split(/\s+/).filter(Boolean));
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || "",
    type: attrs.type || "",
    value: "",
    textContent: "",
    title: "",
    focused: false,
    isContentEditable: Boolean(attrs.isContentEditable),
    parentElement: null,
    parentNode: null,
    children: [],
    _className: String(attrs.class || ""),
    get className() {
      return this._className;
    },
    set className(v) {
      this._className = String(v || "");
      classes.clear();
      for (const tok of this._className.split(/\s+/).filter(Boolean)) classes.add(tok);
    },
    classList: {
      add: (...cs) => {
        for (const c of cs) classes.add(c);
        node._className = Array.from(classes).join(" ");
      },
      remove: (...cs) => {
        for (const c of cs) classes.delete(c);
        node._className = Array.from(classes).join(" ");
      },
      toggle: (c, force) => {
        const want = force === undefined ? !classes.has(c) : Boolean(force);
        if (want) classes.add(c);
        else classes.delete(c);
        node._className = Array.from(classes).join(" ");
        return want;
      },
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) {
      attrMap[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null;
    },
    appendChild(child) {
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    focus() {
      this.focused = true;
    },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    },
    dispatch(type, ev = {}) {
      for (const fn of listeners[type] || []) fn({ target: this, ...ev });
    },
    click() {
      this.dispatch("click");
    },
  };
  return node;
}

test("test_isEditableTarget_guardsAllInputs", () => {
  const qlEditor = makeModalNode("div", { class: "ql-editor", contenteditable: "true" });
  const qlChild = makeModalNode("p");
  qlEditor.appendChild(qlChild);

  const inputEl = makeModalNode("input", { type: "text" });
  const textareaEl = makeModalNode("textarea");
  const ceDiv = makeModalNode("div", { contenteditable: "plaintext-only" });
  const ceFalseDiv = makeModalNode("div", { contenteditable: "false" });
  const plainBtn = makeModalNode("button");

  assert.equal(HudShortcutModal.isEditableTarget({ target: qlChild }), true);
  assert.equal(HudShortcutModal.isEditableTarget({ target: inputEl }), true);
  assert.equal(HudShortcutModal.isEditableTarget({ target: textareaEl }), true);
  assert.equal(HudShortcutModal.isEditableTarget({ target: ceDiv }), true);
  assert.equal(HudShortcutModal.isEditableTarget({ target: ceFalseDiv }), false);
  assert.equal(HudShortcutModal.isEditableTarget({ target: plainBtn }), false);
  assert.equal(
    HudShortcutModal.isEditableTarget({ target: plainBtn }, { activeElement: qlEditor }),
    true
  );
});

test("test_handleKeydown_questionAndAltShiftSlash", () => {
  const doc = makeModalNode("document");
  doc.createElement = (tag) => makeModalNode(tag);
  const win = makeModalNode("window");
  const shell = makeModalNode("div");
  const qlEditor = makeModalNode("div", { class: "ql-editor", contenteditable: "true" });
  const body = makeModalNode("body");

  const modal = new HudShortcutModal({ doc, win });
  modal.mount(shell, { keyTarget: win });
  assert.equal(modal.isOpen(), false);

  let qlPrevented = false;
  win.dispatch("keydown", {
    key: "?",
    code: "Slash",
    shiftKey: true,
    target: qlEditor,
    preventDefault() { qlPrevented = true; },
  });
  assert.equal(qlPrevented, false);
  assert.equal(modal.isOpen(), false);

  const textarea = makeModalNode("textarea");
  win.dispatch("keydown", { key: "?", shiftKey: true, target: textarea });
  assert.equal(modal.isOpen(), false);

  let bodyPrevented = false;
  win.dispatch("keydown", {
    key: "?",
    code: "Slash",
    shiftKey: true,
    target: body,
    preventDefault() { bodyPrevented = true; },
  });
  assert.equal(bodyPrevented, true);
  assert.equal(modal.isOpen(), true);

  win.dispatch("keydown", { key: "?", shiftKey: true, target: body });
  assert.equal(modal.isOpen(), false);

  // Alt+Shift+/ works everywhere, including when typing inside .ql-editor
  win.dispatch("keydown", {
    key: "\u00bf",
    code: "Slash",
    altKey: true,
    shiftKey: true,
    target: qlEditor,
  });
  assert.equal(modal.isOpen(), true);

  win.dispatch("keydown", { key: "Escape", code: "Escape", target: qlEditor });
  assert.equal(modal.isOpen(), false);
  modal.destroy();
});

test("test_filterShortcuts_and_dispatchHandlers", () => {
  const doc = makeModalNode("document");
  doc.createElement = (tag) => makeModalNode(tag);
  const shell = makeModalNode("div");
  const fired = [];

  const modal = new HudShortcutModal({
    doc,
    handlers: {
      sprint: () => fired.push("sprint"),
      actions: () => fired.push("actions"),
      seed: () => fired.push("seed"),
      harvest: () => fired.push("harvest"),
      toc: () => fired.push("toc"),
      kv: () => fired.push("kv"),
      restore_draft: () => fired.push("restore_draft"),
      issue: () => fired.push("issue"),
    },
  });
  modal.mount(shell, { installKeys: false });

  assert.ok(modal.els.tbody.children.length >= 17);
  modal.els.searchInput.value = "Restore Draft";
  modal.els.searchInput.dispatch("input");
  assert.equal(modal.els.tbody.children.length, 1);
  assert.equal(modal.els.tbody.children[0].getAttribute("data-shortcut-id"), "restore_draft");

  modal.handleKeydown({ key: "\u00df", code: "KeyS", altKey: true });
  modal.handleKeydown({ key: "a", code: "KeyA", altKey: true });
  modal.handleKeydown({ key: "g", code: "KeyG", altKey: true });
  modal.handleKeydown({ key: "h", code: "KeyH", altKey: true });
  modal.handleKeydown({ key: "t", code: "KeyT", altKey: true });
  modal.handleKeydown({ key: "k", code: "KeyK", altKey: true });
  modal.handleKeydown({ key: "B", code: "KeyB", altKey: true, shiftKey: true });

  assert.deepEqual(fired, ["sprint", "actions", "seed", "harvest", "toc", "kv", "issue"]);
});

test("test_handleKeydown_altZInEditorAndMacOptionZ", () => {
  const doc = makeModalNode("document");
  doc.createElement = (tag) => makeModalNode(tag);
  const qlEditor = makeModalNode("div", { class: "ql-editor", contenteditable: "true" });
  doc.activeElement = qlEditor;

  let restoreCount = 0;
  const modal = new HudShortcutModal({
    doc,
    handlers: {
      restore_draft: () => { restoreCount += 1; },
    },
  });

  let preventedStandard = false;
  assert.equal(
    modal.handleKeydown({
      key: "z",
      code: "KeyZ",
      altKey: true,
      target: qlEditor,
      preventDefault() { preventedStandard = true; },
    }),
    true
  );
  assert.equal(preventedStandard, true);
  assert.equal(restoreCount, 1);

  let preventedMacKeyZ = false;
  assert.equal(
    modal.handleKeydown({
      key: "\u03a9",
      code: "KeyZ",
      altKey: true,
      target: qlEditor,
      preventDefault() { preventedMacKeyZ = true; },
    }),
    true
  );
  assert.equal(preventedMacKeyZ, true);
  assert.equal(restoreCount, 2);

  assert.equal(
    modal.handleKeydown({
      key: "\u03a9",
      code: "",
      altKey: true,
      target: qlEditor,
    }),
    true
  );
  assert.equal(restoreCount, 3);

  assert.equal(
    modal.handleKeydown({
      key: "z",
      code: "KeyZ",
      ctrlKey: true,
      altKey: false,
      target: qlEditor,
    }),
    false
  );
  assert.equal(restoreCount, 3);
});
