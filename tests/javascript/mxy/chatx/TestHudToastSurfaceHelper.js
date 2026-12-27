import test from "node:test";
import assert from "node:assert/strict";
import { HudToastSurfaceHelper } from "../../../../lib/javascript/mxy/chatx/HudToastSurfaceHelper.js";

class MemSessionStore {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
}

function makeToastNode() {
  const attrs = new Map();
  const classes = new Set();
  return {
    inert: false,
    attrs,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        const on = force !== undefined ? Boolean(force) : !classes.has(c);
        if (on) classes.add(c);
        else classes.delete(c);
        return on;
      },
    },
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    contains: (node) => node === childBtn,
  };
}

const childBtn = {
  blurred: false,
  blur() {
    this.blurred = true;
  },
};

test("test_setToastVisible", () => {
  const toast = makeToastNode();
  childBtn.blurred = false;
  const doc = { activeElement: childBtn };

  assert.equal(HudToastSurfaceHelper.setToastVisible(toast, false, doc), false);
  assert.equal(toast.inert, true);
  assert.equal(toast.getAttribute("aria-hidden"), "true");
  assert.equal(toast.classList.contains("visible"), false);
  assert.equal(childBtn.blurred, true);

  assert.equal(HudToastSurfaceHelper.setToastVisible(toast, true, doc), true);
  assert.equal(toast.inert, false);
  assert.equal(toast.getAttribute("aria-hidden"), "false");
  assert.equal(toast.classList.contains("visible"), true);
});

test("test_normalizeChatScope", () => {
  assert.equal(HudToastSurfaceHelper.normalizeChatScope("https://gemini.google.com/u/1/app/abc123/"), "/u/1/app/abc123");
  assert.equal(HudToastSurfaceHelper.normalizeChatScope("/app/chat9?foo=1"), "/app/chat9");
  assert.equal(HudToastSurfaceHelper.normalizeChatScope(""), "/app");
});

test("test_resolveTestLogProvenance", () => {
  const merged = HudToastSurfaceHelper.resolveTestLogProvenance(
    { session_id: "gemx:42", tab_id: 42, chat_scope: "/app/chatA", test_run_id: 7, mtime: 1734567890 },
    { pathname: "/app/chatB", bridge: { sessionContext: { session_id: "gemx:99", tab_id: 99, chat_scope: "/app/chatB" } } }
  );
  assert.deepEqual(merged, {
    session_id: "gemx:42",
    tab_id: 42,
    chat_scope: "/app/chatA",
    test_run_id: 7,
    mtime: 1734567890,
  });

  const promoted = HudToastSurfaceHelper.resolveTestLogProvenance(
    { chat_scope: "/app", test_run_id: 9 },
    { win: { location: { pathname: "/app/promoted42" } }, bridge: { sessionContext: { session_id: "gemx:12", tab_id: 12 } } }
  );
  assert.deepEqual(promoted, {
    session_id: "gemx:12",
    tab_id: 12,
    chat_scope: "/app/promoted42",
    test_run_id: 9,
  });
});

test("test_markAbortDismissed_persist", () => {
  const store = new MemSessionStore();
  assert.equal(HudToastSurfaceHelper.isAbortDismissed("/app/chat1", 3, store), false);
  const key = HudToastSurfaceHelper.markAbortDismissed("/app/chat1/", 3, store);
  assert.equal(key, "/app/chat1#t3");
  assert.equal(HudToastSurfaceHelper.isAbortDismissed("/app/chat1", 3, store), true);
  assert.equal(HudToastSurfaceHelper.isAbortDismissed("/app/chat1", 4, store), false);
  assert.equal(HudToastSurfaceHelper.isAbortDismissed("/app/chat2", 3, store), false);

  for (let i = 1; i <= 40; i++) {
    HudToastSurfaceHelper.markAbortDismissed(`/app/chat${i}`, 1, store);
  }
  const loaded = HudToastSurfaceHelper.loadDismissedAborts(store);
  assert.equal(loaded.size, HudToastSurfaceHelper.MAX_DISMISSED_ABORTS);
});

test("test_migrateAbortDismissScope", () => {
  const store = new MemSessionStore();
  HudToastSurfaceHelper.markAbortDismissed("/u/1/app", 2, store);
  assert.equal(HudToastSurfaceHelper.migrateAbortDismissScope("/u/1/app", "/u/1/app/chat99", store), true);
  assert.equal(HudToastSurfaceHelper.isAbortDismissed("/u/1/app/chat99", 2, store), true);
  assert.equal(HudToastSurfaceHelper.isAbortDismissed("/u/1/app", 2, store), false);
  assert.equal(HudToastSurfaceHelper.migrateAbortDismissScope("/u/1/app/chat99", "/u/1/app/chat100", store), false);
});

test("test_syncQuotaDumpDomButton", async () => {
  const mkEl = (tag, id = "") => {
    const listeners = {}, attrs = {};
    const node = {
      tagName: tag.toUpperCase(),
      id,
      type: "",
      className: "",
      textContent: "",
      title: "",
      hidden: false,
      style: {},
      parentNode: null,
      children: [],
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      appendChild(ch) { ch.parentNode = this; this.children.push(ch); return ch; },
      insertBefore(ch, ref) {
        ch.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, ch);
        else this.children.push(ch);
        return ch;
      },
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      click() { for (const fn of listeners.click || []) fn({}); },
    };
    return node;
  };

  const quotaToast = mkEl("div", "gxQuotaToast");
  const btnDismissQuota = mkEl("button", "gxBtnDismissQuota");
  quotaToast.appendChild(btnDismissQuota);
  const snaps = [];
  const hud = {
    doc: { createElement: (t) => mkEl(t) },
    els: { quotaToast, btnDismissQuota },
    async triggerUiSnapshot(arg) { snaps.push(arg); return { ok: true }; },
    showNotice() {},
  };

  assert.equal(HudToastSurfaceHelper.syncQuotaDumpDomButton(hud, false), null);
  const btn = HudToastSurfaceHelper.syncQuotaDumpDomButton(hud, true);
  assert.equal(btn.id, "gxBtnDumpPickerDom");
  assert.equal(btn.textContent, "Dump Picker DOM");
  assert.equal(btn.hidden, false);
  assert.equal(btn.style.display, "");
  assert.deepEqual(quotaToast.children.map((c) => c.id), ["gxBtnDumpPickerDom", "gxBtnDismissQuota"]);

  btn.click();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(snaps, [{ reason: "unverified_picker_ui" }]);

  HudToastSurfaceHelper.syncQuotaDumpDomButton(hud, false);
  assert.equal(btn.hidden, true);
  assert.equal(btn.style.display, "none");
  assert.equal(btn.getAttribute("aria-hidden"), "true");
});

test("test_shouldKeepTestFailureToast_gates", () => {
  const failMeta = { ok: false, acknowledged: false, test_run_id: 12, mtime: 500 };
  const mkHud = (status, extraState = {}, meta = failMeta) => ({
    pendingFailedTestMeta: meta,
    sprintController: {
      state: { status, ...extraState },
      isRunning: () => status === "RUNNING" || status === "STREAMING",
    },
  });

  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("HALTED_TESTS")), true);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("HALTED_HARD_STOP")), true);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("PAUSED", { inTestRepair: true })), true);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("PAUSED", { statusDetail: "Failed test gate in gemx" })), true);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("COMPLETED")), true);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("AWAITING_MANUAL_ACTIONS")), true);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("IDLE")), true);

  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("HALTED_TESTS"), { force: true }), false);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("COMPLETED"), { explicitUserDismiss: true }), false);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("COMPLETED"), { meta: { ok: true, test_run_id: 13 } }), false);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("COMPLETED"), { meta: { ok: false, acknowledged: true } }), false);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("RUNNING", { inTestRepair: true })), false);
  assert.equal(HudToastSurfaceHelper.shouldKeepTestFailureToast(mkHud("PAUSED", { statusDetail: "Stream pause" })), false);
});
