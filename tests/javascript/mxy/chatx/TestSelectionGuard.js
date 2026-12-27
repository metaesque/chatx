import test from "node:test";
import assert from "node:assert/strict";
import { SelectionGuard } from "../../../../lib/javascript/mxy/chatx/SelectionGuard.js";

function makeNode(tag, attrs = {}, className = "") {
  const listeners = {};
  return {
    tagName: String(tag || "DIV").toUpperCase(),
    id: attrs.id || "",
    className,
    textContent: "",
    value: "",
    inert: false,
    style: { cssText: "" },
    attrs: { ...attrs },
    children: [],
    parentNode: null,
    parentElement: null,
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    appendChild(c) { c.parentNode = this; c.parentElement = this; this.children.push(c); return c; },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
        this.parentElement = null;
        this.parentNode = null;
      }
    },
    contains(o) { for (let x = o; x; x = x.parentNode || x.parentElement) if (x === this) return true; return false; },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    click() { for (const fn of listeners.click || []) fn({ stopPropagation() {} }); },
    focus() {},
    blur() {},
    select() {},
  };
}

test("test_containsNode_and_isGemxNode", () => {
  const root = makeNode("div", { id: "wmc-gemx-root" });
  const child = makeNode("span");
  root.appendChild(child);
  assert.equal(SelectionGuard.containsNode(root, child), true);
  assert.equal(SelectionGuard.isGemxNode(child), true);

  const bar = makeNode("div", { "data-gemx-injected": "1" });
  const badge = makeNode("span");
  bar.appendChild(badge);
  assert.equal(SelectionGuard.isGemxNode(badge), true);
  assert.equal(SelectionGuard.isGemxNode(makeNode("p")), false);
});

test("test_syncAriaHiddenWithInert_orderAndShadow", () => {
  const ops = [];
  const host = makeNode("div", { id: "wmc-gemx-root" });
  const origSetAttr = host.setAttribute.bind(host);
  host.setAttribute = (k, v) => {
    ops.push(`set:${k}=${v}`);
    origSetAttr(k, v);
  };
  host.blur = () => ops.push("blur:host");

  const shadowRoot = makeNode("shadow-root");
  const drawer = makeNode("div", { id: "gxDrawer" });
  const innerBtn = makeNode("button", { id: "gxBtnCloseDrawer" });
  innerBtn.blur = () => {
    ops.push("blur:innerBtn");
    shadowRoot.activeElement = null;
  };
  drawer.appendChild(innerBtn);
  shadowRoot.appendChild(drawer);
  shadowRoot.activeElement = innerBtn;
  host.shadowRoot = shadowRoot;

  const doc = { activeElement: host };
  assert.equal(SelectionGuard.syncAriaHiddenWithInert(host, true, doc), true);
  assert.deepEqual(ops, ["blur:innerBtn", "blur:host", "set:inert=", "set:aria-hidden=true"]);
  assert.equal(host.inert, true);
  assert.equal(host.hasAttribute("inert"), true);
  assert.equal(host.getAttribute("aria-hidden"), "true");

  assert.equal(SelectionGuard.syncAriaHiddenWithInert(host, false, doc), false);
  assert.equal(host.inert, false);
  assert.equal(host.hasAttribute("inert"), false);
  assert.equal(host.getAttribute("aria-hidden"), "false");

  // Unrelated focused composer node outside container must NOT blur when drawer hides
  let composerBlurred = false;
  const composerEl = makeNode("div", {}, "ql-editor");
  composerEl.blur = () => { composerBlurred = true; };
  SelectionGuard.syncAriaHiddenWithInert(drawer, true, { activeElement: composerEl });
  assert.equal(composerBlurred, false);
  assert.equal(drawer.getAttribute("aria-hidden"), "true");
  assert.equal(drawer.hasAttribute("inert"), true);
});

test("test_hasSelectionIn_windowAndShadowRoot", () => {
  const drawerShell = makeNode("div", {}, "gemx-drawer");
  const drawerBody = makeNode("div");
  const textLeaf = makeNode("span");
  drawerShell.appendChild(drawerBody);
  drawerBody.appendChild(textLeaf);

  const collapsedDoc = {
    getSelection: () => ({ isCollapsed: true, anchorNode: textLeaf, focusNode: textLeaf, toString: () => "" }),
  };
  assert.equal(SelectionGuard.hasSelectionIn(drawerBody, collapsedDoc), false);

  const shadowRoot = {
    getSelection: () => ({ isCollapsed: false, anchorNode: drawerShell, focusNode: textLeaf, toString: () => "Err" }),
  };
  assert.equal(SelectionGuard.hasSelectionIn(drawerBody, collapsedDoc, shadowRoot), true);
});

test("test_hasActiveGemxSelection_barsAndCards", () => {
  const card = makeNode("div", { "data-gemx-read": "b1", "data-gemx-injected": "1" });
  const errSpan = makeNode("span");
  card.appendChild(errSpan);
  const outsideNode = makeNode("p");

  const winCard = {
    getSelection: () => ({
      isCollapsed: false,
      anchorNode: outsideNode,
      focusNode: null,
      rangeCount: 1,
      getRangeAt: () => ({ commonAncestorContainer: errSpan, startContainer: errSpan, endContainer: errSpan }),
      toString: () => "Error: Read failed",
    }),
  };
  assert.equal(SelectionGuard.hasActiveGemxSelection(null, null, winCard), true);

  const winOutside = {
    getSelection: () => ({ isCollapsed: false, anchorNode: outsideNode, focusNode: outsideNode, rangeCount: 0, toString: () => "Prose" }),
  };
  assert.equal(SelectionGuard.hasActiveGemxSelection(null, null, winOutside), false);
});

test("test_copyText_clipboardAndExecFallback", async () => {
  let clipVal = "";
  const okClip = await SelectionGuard.copyText("Clipboard error", {
    nav: { clipboard: { async writeText(v) { clipVal = v; } } },
  });
  assert.equal(okClip, true);
  assert.equal(clipVal, "Clipboard error");

  let execCopied = "";
  const body = makeNode("body");
  const mockDoc = {
    body,
    createElement: (tag) => makeNode(tag),
    execCommand(cmd) {
      if (cmd === "copy") { execCopied = body.children[0]?.value || ""; return true; }
      return false;
    },
  };
  const okFb = await SelectionGuard.copyText("Fallback error", {
    doc: mockDoc,
    nav: { clipboard: { async writeText() { throw new Error("Denied"); } } },
  });
  assert.equal(okFb, true);
  assert.equal(execCopied, "Fallback error");
  assert.equal(body.children.length, 0);
});

test("test_createCopyErrorButton_and_banner", async () => {
  let copiedOut = "";
  let copyStatus = false;
  const banner = SelectionGuard.buildErrorBanner({ createElement: (t) => makeNode(t) }, "Error: Syntax", {
    bannerAttr: "data-gemx-probe-err",
    bannerId: "blk-9",
    flashMs: 0,
    nav: { clipboard: { async writeText(v) { copiedOut = v; } } },
    onCopy: (_txt, ok) => { copyStatus = ok; },
  });
  assert.ok(banner);
  assert.equal(banner.getAttribute("data-gemx-probe-err"), "blk-9");
  banner.children[1].click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(copyStatus, true);
  assert.equal(copiedOut, "Error: Syntax");
});
