/**
 * Capture-phase Quill Enter guard restoring bare-Enter newlines and Cmd/Ctrl+Enter sends.
 */

const SYNTHETIC_SHIFT_ENTER_FLAG = "__wmcSyntheticShiftEnter";

const EXCLUDED_GUARD_ANCESTOR_SEL = [
  "#wmc-gemx-root",
  "[data-gemx-injected]",
  "[data-wmc-attach-guard]",
].join(", ");

const SEND_BUTTON_FALLBACK_SEL = [
  "button.send-button",
  'button[data-test-id*="send" i]',
  'button[aria-label*="Send message" i]',
  'button[aria-label*="Submit" i]',
  'button[aria-label*="Send" i]',
  'button[mattooltip*="Send" i]',
].join(", ");

const BLOCK_SPLIT_TAGS = new Set(["P", "DIV", "LI"]);

function _snapshotSelection(editor, doc, win) {
  const sel = win?.getSelection?.() || doc?.getSelection?.() || null;
  if (!sel || !sel.anchorNode) return null;
  if (typeof editor?.contains === "function" && !editor.contains(sel.anchorNode)) {
    return null;
  }
  return {
    anchorNode: sel.anchorNode,
    anchorOffset: sel.anchorOffset,
    focusNode: sel.focusNode,
    focusOffset: sel.focusOffset,
  };
}

function _didEditorOrSelectionMutate(editor, before, doc, win) {
  if (before.html !== null && typeof editor.innerHTML === "string" && editor.innerHTML !== before.html) {
    return true;
  }
  if (String(editor.textContent ?? "") !== before.text) return true;
  const curCount = editor.childNodes ? editor.childNodes.length : 0;
  if (curCount !== before.childCount) return true;
  const afterSel = _snapshotSelection(editor, doc, win);
  if (!before.sel && !afterSel) return false;
  if (!before.sel || !afterSel) return true;
  return (
    before.sel.anchorNode !== afterSel.anchorNode ||
    before.sel.anchorOffset !== afterSel.anchorOffset ||
    before.sel.focusNode !== afterSel.focusNode ||
    before.sel.focusOffset !== afterSel.focusOffset
  );
}

function _buildSyntheticShiftEnterEvent(win) {
  const init = {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  let evt = null;
  const KbdCtor = win?.KeyboardEvent || globalThis.KeyboardEvent;
  if (typeof KbdCtor === "function") {
    try {
      evt = new KbdCtor("keydown", init);
    } catch (_) {}
  }
  if (!evt) {
    evt = {
      type: "keydown",
      ...init,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
  }
  for (const prop of ["keyCode", "which"]) {
    try {
      if (evt[prop] !== 13) {
        Object.defineProperty(evt, prop, { get: () => 13, configurable: true });
      }
    } catch (_) {}
  }
  try {
    Object.defineProperty(evt, SYNTHETIC_SHIFT_ENTER_FLAG, { value: true, configurable: true });
  } catch (_) {
    evt[SYNTHETIC_SHIFT_ENTER_FLAG] = true;
  }
  return evt;
}

function _ensureNonEmptyBlock(blockEl, doc) {
  const txt = String(blockEl?.textContent || "");
  const hasBr = Boolean(blockEl?.querySelector?.("br"));
  if (!txt && !hasBr && typeof doc?.createElement === "function") {
    blockEl.appendChild(doc.createElement("br"));
  }
}

function _dispatchEditorInputEvent(editor, win) {
  if (typeof editor?.dispatchEvent !== "function") return;
  let inputEvt = null;
  const EvtCtor = win?.InputEvent || win?.Event || globalThis.InputEvent || globalThis.Event;
  if (typeof EvtCtor === "function") {
    try {
      inputEvt = new EvtCtor("input", { bubbles: true, cancelable: false });
    } catch (_) {}
  }
  try {
    editor.dispatchEvent(inputEvt || { type: "input", bubbles: true });
  } catch (_) {
    editor.dispatchEvent({ type: "input", bubbles: true });
  }
}

function _splitEditorDomAtSelection(editor, doc, win) {
  const sel = win?.getSelection?.() || doc?.getSelection?.() || null;
  if (
    sel &&
    sel.rangeCount > 0 &&
    typeof doc?.createRange === "function" &&
    typeof doc?.createElement === "function"
  ) {
    const range = sel.getRangeAt(0);
    const inEditor =
      typeof editor.contains === "function" ? editor.contains(range.startContainer) : true;
    if (inEditor) {
      if (!range.collapsed) range.deleteContents?.();
      let blockEl = range.startContainer;
      while (blockEl && blockEl.parentNode && blockEl.parentNode !== editor) {
        blockEl = blockEl.parentNode;
      }
      const tag = String(blockEl?.tagName || "").toUpperCase();
      if (blockEl && blockEl.parentNode === editor && BLOCK_SPLIT_TAGS.has(tag)) {
        if (blockEl.childNodes?.length === 1 && String(blockEl.firstChild?.tagName || "").toUpperCase() === "BR") {
          blockEl.removeChild(blockEl.firstChild);
        }
        const tailRange = doc.createRange();
        tailRange.selectNodeContents(blockEl);
        tailRange.setStart(range.endContainer, range.endOffset);
        const tailFrag = tailRange.extractContents();
        const nextBlock = doc.createElement(tag.toLowerCase());
        if (blockEl.className) nextBlock.className = blockEl.className;
        const dataList = blockEl.getAttribute?.("data-list");
        if (dataList) nextBlock.setAttribute("data-list", dataList);
        nextBlock.appendChild(tailFrag);
        _ensureNonEmptyBlock(blockEl, doc);
        _ensureNonEmptyBlock(nextBlock, doc);
        editor.insertBefore(nextBlock, blockEl.nextSibling || null);
        const caret = doc.createRange();
        caret.setStart(nextBlock, 0);
        caret.collapse(true);
        sel.removeAllRanges?.();
        sel.addRange?.(caret);
        _dispatchEditorInputEvent(editor, win);
        return true;
      }
      if (typeof doc.createTextNode === "function" && typeof range.insertNode === "function") {
        const nl = doc.createTextNode("\n");
        range.insertNode(nl);
        const caret = doc.createRange();
        caret.setStartAfter(nl);
        caret.collapse(true);
        sel.removeAllRanges?.();
        sel.addRange?.(caret);
        _dispatchEditorInputEvent(editor, win);
        return true;
      }
    }
  }
  if (typeof editor.textContent === "string") {
    const nextTxt = `${editor.textContent}\n`;
    editor.textContent = nextTxt;
    if (typeof editor.innerText === "string") editor.innerText = nextTxt;
    _dispatchEditorInputEvent(editor, win);
    return true;
  }
  return false;
}

function _isGuardModalElement(el) {
  if (!el || typeof el !== "object") return false;
  if (el.id === "wmc-attach-guard-modal") return true;
  return Boolean(el.getAttribute?.("data-wmc-attach-guard"));
}

/** Intercepts bare Enter for blot-safe Quill newlines and Cmd/Ctrl+Enter for Send. */
export class ComposerEnterKeyGuard {
  /** Initializes composer Enter key guard with enabled defaulting to true. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.attachmentGuard = opts.attachmentGuard || null;
    this.isModalOpenFn = typeof opts.isModalOpen === "function" ? opts.isModalOpen : null;
    this.onSubmitSend = typeof opts.onSubmitSend === "function" ? opts.onSubmitSend : null;
    this.isReplaySendActive =
      typeof opts.isReplaySendActive === "function" ? opts.isReplaySendActive : null;
    this.enabled = opts.enabled !== undefined ? Boolean(opts.enabled) : true;
    this._installed = false;
    this._modInstalled = false;
    this._boundKeydown = (evt) => this.handleKeydown(evt);
    this._boundModKeydown = (evt) => this._handleDeferredModEnter(evt);
    this._seenEvents = typeof WeakSet === "function" ? new WeakSet() : null;
    this._seenModEvents = typeof WeakSet === "function" ? new WeakSet() : null;
  }

  /** Resolves the enclosing .ql-editor element outside GemX HUD or modal nodes. */
  static resolveEditorTarget(evt, doc = globalThis.document) {
    const raw = evt?.target || doc?.activeElement || null;
    const cand = typeof raw?.closest === "function" ? raw : raw?.parentElement || null;
    if (cand && typeof cand.closest === "function") {
      if (cand.closest(EXCLUDED_GUARD_ANCESTOR_SEL)) return null;
      const hit = cand.closest(".ql-editor");
      if (hit) return hit;
    }
    const active = doc?.activeElement;
    if (active && typeof active.closest === "function") {
      if (active.closest(EXCLUDED_GUARD_ANCESTOR_SEL)) return null;
      return active.closest(".ql-editor");
    }
    return null;
  }

  /** Classifies a keydown event into newline, send, or passthrough. */
  static classifyEditorEnterKey(evt) {
    if (!evt || evt[SYNTHETIC_SHIFT_ENTER_FLAG]) return "passthrough";
    const isEnter =
      evt.key === "Enter" || evt.code === "Enter" || evt.code === "NumpadEnter";
    if (!isEnter || evt.isComposing || evt.keyCode === 229) return "passthrough";
    if (evt.altKey || evt.shiftKey) return "passthrough";
    if (evt.metaKey || evt.ctrlKey) return "send";
    return "newline";
  }

  /** Dispatches synthetic Shift+Enter with pure Selection/DOM fallback if unchanged. */
  static insertNewlineInEditor(editor, doc = globalThis.document, win = globalThis.window) {
    if (!editor) return false;
    const before = {
      html: typeof editor.innerHTML === "string" ? editor.innerHTML : null,
      text: String(editor.textContent ?? ""),
      childCount: editor.childNodes ? editor.childNodes.length : 0,
      sel: _snapshotSelection(editor, doc, win),
    };
    const synthEvt = _buildSyntheticShiftEnterEvent(win);
    if (typeof editor.dispatchEvent === "function") {
      editor.dispatchEvent(synthEvt);
    }
    if (_didEditorOrSelectionMutate(editor, before, doc, win)) {
      return true;
    }
    return _splitEditorDomAtSelection(editor, doc, win);
  }

  /** Clicks Gemini's enabled Send button without triggering Stop or HUD buttons. */
  static clickSendButtonFallback(doc = globalThis.document) {
    if (!doc) return false;
    const list =
      typeof doc.querySelectorAll === "function"
        ? Array.from(doc.querySelectorAll(SEND_BUTTON_FALLBACK_SEL))
        : [];
    if (list.length === 0 && typeof doc.querySelector === "function") {
      const single = doc.querySelector(SEND_BUTTON_FALLBACK_SEL);
      if (single) list.push(single);
    }
    for (const btn of list) {
      if (!btn || btn.disabled === true) continue;
      if (btn.getAttribute?.("aria-disabled") === "true") continue;
      if (typeof btn.closest === "function" && btn.closest(EXCLUDED_GUARD_ANCESTOR_SEL)) {
        continue;
      }
      const label = [
        btn.getAttribute?.("aria-label") || "",
        btn.getAttribute?.("mattooltip") || "",
        btn.textContent || "",
      ].join(" ");
      if (/\bstop\b/i.test(label)) continue;
      if (typeof btn.getBoundingClientRect === "function") {
        const rect = btn.getBoundingClientRect();
        if (rect && rect.width === 0 && rect.height === 0) continue;
      }
      if (typeof btn.click === "function") {
        btn.click();
        return true;
      }
    }
    return false;
  }

  /** Returns true when PromptAttachmentGuard's missing-file modal is open. */
  isAttachmentModalOpen() {
    if (this.attachmentGuard?._modalBackdrop) return true;
    if (this.isModalOpenFn?.()) return true;
    if (typeof this.doc?.getElementById === "function") {
      if (_isGuardModalElement(this.doc.getElementById("wmc-attach-guard-modal"))) return true;
    }
    if (typeof this.doc?.querySelector === "function") {
      if (_isGuardModalElement(this.doc.querySelector("[data-wmc-attach-guard]"))) return true;
    }
    return false;
  }

  _isReplayBypassActive() {
    return Boolean(
      this.isReplaySendActive?.() ||
        this.win?.__WMC_GEMX_REPLAYING_SEND__ ||
        this.doc?.documentElement?.getAttribute?.("data-wmc-gemx-replaying-send") === "1"
    );
  }

  _routeSendFromEditor(editor, evt) {
    evt.preventDefault?.();
    evt.stopPropagation?.();
    evt.stopImmediatePropagation?.();
    if (ComposerEnterKeyGuard.clickSendButtonFallback(this.doc)) return true;
    if (typeof this.onSubmitSend === "function") {
      this.onSubmitSend(editor, evt);
      return true;
    }
    return false;
  }

  _handleDeferredModEnter(evt) {
    if (!this.enabled || !evt || evt.defaultPrevented) return false;
    if (this._seenModEvents && typeof evt === "object") {
      if (this._seenModEvents.has(evt)) return false;
      this._seenModEvents.add(evt);
    }
    if (this._isReplayBypassActive() || this.isAttachmentModalOpen()) return false;
    if (ComposerEnterKeyGuard.classifyEditorEnterKey(evt) !== "send") return false;
    const editor = ComposerEnterKeyGuard.resolveEditorTarget(evt, this.doc);
    if (!editor) return false;
    return this._routeSendFromEditor(editor, evt);
  }

  /** Intercepts bare Enter for newline and Cmd/Ctrl+Enter for Send on .ql-editor. */
  handleKeydown(evt) {
    if (!this.enabled || !evt || evt.defaultPrevented) return false;
    if (this._seenEvents && typeof evt === "object") {
      if (this._seenEvents.has(evt)) return false;
      this._seenEvents.add(evt);
    }
    if (this._isReplayBypassActive() || this.isAttachmentModalOpen()) return false;
    const action = ComposerEnterKeyGuard.classifyEditorEnterKey(evt);
    if (action === "passthrough") return false;
    const editor = ComposerEnterKeyGuard.resolveEditorTarget(evt, this.doc);
    if (!editor) return false;

    if (action === "newline") {
      evt.preventDefault?.();
      evt.stopPropagation?.();
      evt.stopImmediatePropagation?.();
      return ComposerEnterKeyGuard.insertNewlineInEditor(editor, this.doc, this.win);
    }
    if (this._modInstalled && this.attachmentGuard?._installed) {
      return false;
    }
    return this._routeSendFromEditor(editor, evt);
  }

  /** Binds PromptAttachmentGuard and orders Cmd/Ctrl+Enter right after its capture hook. */
  bindAttachmentGuard(attachmentGuard = null) {
    this.attachmentGuard = attachmentGuard || null;
    if (!this.attachmentGuard || !this._installed || !this.enabled) return this;
    if (!this.attachmentGuard._installed && typeof this.attachmentGuard.install === "function") {
      this.attachmentGuard.install();
    }
    if (!this._modInstalled) {
      if (typeof this.win?.addEventListener === "function") {
        this.win.addEventListener("keydown", this._boundModKeydown, true);
      }
      if (typeof this.doc?.addEventListener === "function" && this.doc !== this.win) {
        this.doc.addEventListener("keydown", this._boundModKeydown, true);
      }
      this._modInstalled = true;
    }
    return this;
  }

  /** Attaches capture-phase keydown listeners onto window and document idempotently. */
  install() {
    if (this._installed || !this.enabled) return this;
    if (typeof this.win?.addEventListener === "function") {
      this.win.addEventListener("keydown", this._boundKeydown, true);
    }
    if (typeof this.doc?.addEventListener === "function" && this.doc !== this.win) {
      this.doc.addEventListener("keydown", this._boundKeydown, true);
    }
    this._installed = true;
    return this;
  }

  /** Detaches all capture-phase keydown listeners from window and document cleanly. */
  uninstall() {
    if (this._installed) {
      this.win?.removeEventListener?.("keydown", this._boundKeydown, true);
      if (this.doc !== this.win) {
        this.doc?.removeEventListener?.("keydown", this._boundKeydown, true);
      }
      this._installed = false;
    }
    if (this._modInstalled) {
      this.win?.removeEventListener?.("keydown", this._boundModKeydown, true);
      if (this.doc !== this.win) {
        this.doc?.removeEventListener?.("keydown", this._boundModKeydown, true);
      }
      this._modInstalled = false;
    }
  }
}
