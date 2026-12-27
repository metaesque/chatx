import test from "node:test";
import assert from "node:assert/strict";

import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { WindowBoundsController } from "../../../../lib/javascript/mxy/chatx/WindowBoundsController.js";

function createMockEl(tag = "div") {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(),
    id: "",
    value: "",
    textContent: "",
    title: "",
    className: "",
    disabled: false,
    style: {},
    attrs: {},
    children: [],
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return this.attrs[k] ?? null;
    },
    appendChild(ch) {
      this.children.push(ch);
      return ch;
    },
    addEventListener(ev, fn) {
      (listeners[ev] = listeners[ev] || []).push(fn);
    },
    dispatch(ev) {
      for (const fn of listeners[ev] || []) fn();
    },
    async clickAsync() {
      for (const fn of listeners.click || []) await fn();
    },
  };
}

test("test_normalizeSpawnMode_and_sanitizeBounds", () => {
  assert.equal(WindowBoundsController.normalizeSpawnMode(""), "same_window_tab");
  assert.equal(WindowBoundsController.normalizeSpawnMode("same_window_tab"), "same_window_tab");
  assert.equal(WindowBoundsController.normalizeSpawnMode("right_docked_window"), "right_docked_window");
  assert.equal(WindowBoundsController.normalizeSpawnMode("window"), "right_docked_window");

  assert.deepEqual(
    WindowBoundsController.sanitizeBounds({ left: 1199.6, top: 24.2, width: 200, height: 980 }),
    { left: 1200, top: 24, width: 320, height: 980 }
  );
  assert.equal(WindowBoundsController.sanitizeBounds(null), null);
  assert.equal(WindowBoundsController.formatBoundsSummary(null), "Bounds: default");
  assert.equal(
    WindowBoundsController.formatBoundsSummary({ left: 1200, top: 24, width: 820, height: 980 }),
    "Bounds: 820x980 @ 1200,24"
  );
});

test("test_loadPreferences_and_savePreferences", async () => {
  const backing = {};
  const storage = {
    get(_keys, cb) {
      cb({ ...backing });
    },
    set(obj, cb) {
      Object.assign(backing, obj);
      if (cb) cb();
    },
  };
  const ctrl = new WindowBoundsController({ chromeStorage: storage });
  await ctrl.savePreferences({
    spawnMode: "right_docked_window",
    windowBounds: { left: 960, top: 40, width: 860, height: 1020 },
  });
  assert.equal(backing[WindowBoundsController.STORAGE_KEY].spawnMode, "right_docked_window");

  const reloaded = new WindowBoundsController({ chromeStorage: storage });
  const prefs = await reloaded.loadPreferences();
  assert.equal(prefs.spawnMode, "right_docked_window");
  assert.deepEqual(prefs.windowBounds, { left: 960, top: 40, width: 860, height: 1020 });
});

test("test_captureCurrentWindowBounds_and_resolve", async () => {
  const backing = {};
  const notices = [];
  const storage = {
    get(_keys, cb) {
      cb({ ...backing });
    },
    set(obj, cb) {
      Object.assign(backing, obj);
      if (cb) cb();
    },
  };
  const ctrl = new WindowBoundsController({
    chromeStorage: storage,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    runtimeMessenger: async (msg) => {
      assert.equal(msg.type, GemxConfig.MSG.CAPTURE_WINDOW_BOUNDS);
      return { ok: true, windowBounds: { left: 1400, top: 25, width: 780, height: 1080 } };
    },
  });

  const cap = await ctrl.captureCurrentWindowBounds();
  assert.equal(cap.ok, true);
  assert.deepEqual(cap.windowBounds, { left: 1400, top: 25, width: 780, height: 1080 });
  assert.equal(notices[0].isErr, false);

  const sameTabPayload = await ctrl.resolveSpawnPayload();
  assert.deepEqual(sameTabPayload, { spawnMode: "same_window_tab" });

  await ctrl.setSpawnMode("right_docked_window");
  const winPayload = await ctrl.resolveSpawnPayload();
  assert.deepEqual(winPayload, {
    target: "window",
    spawnMode: "right_docked_window",
    windowBounds: { left: 1400, top: 25, width: 780, height: 1080 },
  });
});

test("test_mountControls_selectorAndSaveClick", async () => {
  const backing = {};
  const storage = {
    get(_keys, cb) {
      cb({ ...backing });
    },
    set(obj, cb) {
      Object.assign(backing, obj);
      if (cb) cb();
    },
  };
  const doc = { createElement: (t) => createMockEl(t) };
  const parent = createMockEl("div");
  const ctrl = new WindowBoundsController({
    doc,
    chromeStorage: storage,
    chromeApi: {
      windows: {
        async getCurrent() {
          return { left: 1100, top: 10, width: 900, height: 1000 };
        },
      },
    },
  });
  const box = ctrl.mountControls(parent);
  assert.ok(box);
  assert.equal(ctrl.els.select.children.length, 2);
  assert.equal(ctrl.els.select.children[0].textContent, "Same-Window Tab");
  assert.equal(ctrl.els.select.children[1].textContent, "Right-Docked Window");
  assert.equal(ctrl.els.saveBtn.textContent, "Save Current Window Bounds");

  ctrl.els.select.value = "right_docked_window";
  ctrl.els.select.dispatch("change");
  await ctrl.els.saveBtn.clickAsync();

  assert.equal(ctrl.spawnMode, "right_docked_window");
  assert.deepEqual(ctrl.windowBounds, { left: 1100, top: 10, width: 900, height: 1000 });
  assert.equal(ctrl.els.summary.textContent, "Bounds: 900x1000 @ 1100,10");
});

test("test_isSpawnSelectFocused_active", () => {
  const doc = { activeElement: null, createElement: (t) => createMockEl(t) };
  const parent = createMockEl("div");
  const ctrl = new WindowBoundsController({ doc, chromeStorage: null });
  const firstBox = ctrl.mountControls(parent);
  assert.equal(ctrl.isSpawnSelectFocused(parent, null), false);

  const shadowRoot = { activeElement: ctrl.els.select };
  assert.equal(ctrl.isSpawnSelectFocused(parent, shadowRoot), true);
  const reusedBox = ctrl.mountControls(parent, { shadowRoot });
  assert.equal(reusedBox, firstBox);
  assert.equal(parent.children.length, 1);

  shadowRoot.activeElement = null;
  doc.activeElement = ctrl.els.select;
  assert.equal(ctrl.isSpawnSelectFocused(parent, shadowRoot), true);
});

test("test_resolveSpawnPayload_autonomous", async () => {
  const ctrl = new WindowBoundsController({
    chromeStorage: null,
    spawnMode: "right_docked_window",
    windowBounds: { left: 1280, top: 20, width: 840, height: 1040 },
  });
  ctrl._loaded = true;
  assert.deepEqual(await ctrl.resolveSpawnPayload({ autonomous: true }), {
    spawnMode: "same_window_tab",
  });
  assert.deepEqual(await ctrl.resolveSpawnPayload({ continuation: true }), {
    spawnMode: "same_window_tab",
  });
  assert.deepEqual(await ctrl.resolveSpawnPayload({ kind: "corpus" }), {
    spawnMode: "same_window_tab",
  });
  assert.deepEqual(await ctrl.resolveSpawnPayload({ flow: "handoff" }), {
    spawnMode: "same_window_tab",
  });
});

test("test_resolveRightWindowPayload_bounds", async () => {
  const ctrl = new WindowBoundsController({
    chromeStorage: null,
    spawnMode: "same_window_tab",
    windowBounds: { left: 1320, top: 28, width: 820, height: 1020 },
  });
  ctrl._loaded = true;
  assert.deepEqual(await ctrl.resolveRightWindowPayload(), {
    target: "window",
    spawnMode: "right_docked_window",
    windowBounds: { left: 1320, top: 28, width: 820, height: 1020 },
  });
  assert.deepEqual(
    await ctrl.resolveRightWindowPayload({
      windowBounds: { left: 1500, top: 40, width: 760, height: 960 },
    }),
    {
      target: "window",
      spawnMode: "right_docked_window",
      windowBounds: { left: 1500, top: 40, width: 760, height: 960 },
    }
  );
});

test("test_resolveSpawnPayload_defaultBounds", async () => {
  const ctrl = new WindowBoundsController({
    chromeStorage: null,
    spawnMode: "right_docked_window",
    windowBounds: null,
  });
  ctrl._loaded = true;
  assert.deepEqual(WindowBoundsController.DEFAULT_RIGHT_WINDOW_BOUNDS, { left: 1128, top: 0, width: 582 });
  assert.deepEqual(await ctrl.resolveSpawnPayload(), {
    target: "window",
    spawnMode: "right_docked_window",
    windowBounds: { left: 1128, top: 0, width: 582 },
  });
  assert.deepEqual(await ctrl.resolveRightWindowPayload(), {
    target: "window",
    spawnMode: "right_docked_window",
    windowBounds: { left: 1128, top: 0, width: 582 },
  });
});

test("test_buildWindowUpdateOptions", () => {
  assert.deepEqual(WindowBoundsController.buildWindowUpdateOptions(), {
    state: "normal",
    left: 1128,
    top: 0,
    width: 582,
  });
  assert.deepEqual(
    WindowBoundsController.buildWindowUpdateOptions({
      left: 1128,
      top: 0,
      width: 582,
      height: 980,
    }),
    {
      state: "normal",
      left: 1128,
      top: 0,
      width: 582,
      height: 980,
    }
  );
});

test("test_applyWindowBoundsUpdate", async () => {
  const calls = [];
  let shouldThrow = false;
  const chromeMock = {
    windows: {
      async update(winId, info) {
        calls.push({ winId, info });
        if (shouldThrow) throw new Error("Simulated macOS bounds failure");
        return { id: winId, ...info };
      },
    },
  };

  const defRes = await WindowBoundsController.applyWindowBoundsUpdate(411, null, chromeMock);
  assert.equal(defRes.ok, true);
  assert.equal(defRes.updated, true);
  assert.deepEqual(calls[0], {
    winId: 411,
    info: { state: "normal", left: 1128, top: 0, width: 582 },
  });

  const customRes = await WindowBoundsController.applyWindowBoundsUpdate(
    412,
    { left: 1200, top: 20, width: 640, height: 900 },
    chromeMock
  );
  assert.equal(customRes.ok, true);
  assert.deepEqual(calls[1], {
    winId: 412,
    info: { state: "normal", left: 1200, top: 20, width: 640, height: 900 },
  });

  const missingApi = await WindowBoundsController.applyWindowBoundsUpdate(413, null, {});
  assert.equal(missingApi.ok, false);
  assert.equal(missingApi.updated, false);

  const badId = await WindowBoundsController.applyWindowBoundsUpdate(-1, null, chromeMock);
  assert.equal(badId.ok, false);
  assert.equal(badId.updated, false);

  shouldThrow = true;
  const errRes = await WindowBoundsController.applyWindowBoundsUpdate(414, null, chromeMock);
  assert.equal(errRes.ok, false);
  assert.equal(errRes.updated, false);
  assert.equal(errRes.error.includes("Simulated macOS bounds failure"), true);
});
