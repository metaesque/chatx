/** Unit tests for HudDragController right/left half anchoring, 720px drawer clamping, resize, persistence, and reset. */

import assert from "node:assert/strict";
import test from "node:test";
import { HudDragController } from "../../../../lib/javascript/mxy/chatx/HudDragController.js";

/** Creates a lightweight DOM element stub supporting styles, CSS vars, classes, children, and listeners. */
function makeMockEl(tag = "div", getViewportWidth = () => 1280, shellRef = null) {
  const listeners = new Map();
  const classes = new Set();
  const styleObj = {
    setProperty(k, v) {
      this[k] = String(v);
    },
    getPropertyValue(k) {
      return this[k] || "";
    },
  };
  return {
    tagName: tag.toUpperCase(),
    id: "",
    textContent: "",
    title: "",
    style: styleObj,
    children: [],
    get firstChild() {
      return this.children[0] || null;
    },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    dispatch(type, ev = {}) {
      for (const fn of listeners.get(type) || []) fn(ev);
    },
    getBoundingClientRect() {
      const st = (shellRef && shellRef.style) || this.style;
      const vw = getViewportWidth();
      const width = 320;
      let left = 864;
      if (st.left && st.left !== "auto") {
        left = parseInt(st.left, 10);
      } else if (st.right && st.right !== "auto") {
        left = vw - width - parseInt(st.right, 10);
      }
      return {
        top: parseInt(st.top || "50", 10),
        left,
        width,
        height: 38,
      };
    },
  };
}

test("test_applyPosition_anchorsAndClampsDrawer", async () => {
  assert.match(
    HudDragController.getStyles(),
    /\.gemx-shell\s*\{\s*top:\s*50px;\s*right:\s*16px;\s*\}/
  );
  assert.match(
    HudDragController.getStyles(),
    /\.gemx-drawer\s*\{\s*transform:\s*translateX\(var\(--gx-drawer-shift-x,\s*0px\)\);\s*\}/
  );

  const store = {};
  const mockStorage = {
    get(keys, cb) {
      const out = {};
      for (const k of keys) if (k in store) out[k] = store[k];
      cb(out);
    },
    set(obj) {
      Object.assign(store, obj);
    },
    remove(keys) {
      for (const k of keys) delete store[k];
    },
  };
  const winListeners = new Map();
  const mockWin = {
    innerWidth: 1280,
    innerHeight: 700,
    addEventListener(t, fn) {
      winListeners.set(t, fn);
    },
    removeEventListener(t) {
      winListeners.delete(t);
    },
  };
  const shadow = makeMockEl("shadow", () => mockWin.innerWidth);
  shadow.getElementById = (id) => shadow.children.find((c) => c.id === id) || null;
  const mockDoc = { createElement: (t) => makeMockEl(t, () => mockWin.innerWidth) };
  const shell = makeMockEl("div", () => mockWin.innerWidth);
  const rail = makeMockEl("div", () => mockWin.innerWidth, shell);
  rail.appendChild(makeMockEl("span", () => mockWin.innerWidth));

  const ctrl = new HudDragController({ doc: mockDoc, win: mockWin, storage: mockStorage });
  const grip = ctrl.attach(shadow, shell, rail);

  assert.equal(shell.style.top, "50px");
  assert.equal(shell.style.right, "16px");
  assert.equal(shell.style.left, "auto");
  assert.equal(shell.style["--gx-drawer-shift-x"], "0px");
  assert.equal(rail.firstChild, grip);

  grip.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 944, clientY: 50 });
  grip.dispatch("pointermove", { pointerId: 1, clientX: 840, clientY: 120 });
  grip.dispatch("pointerup", { pointerId: 1 });

  assert.equal(shell.style.left, "auto");
  assert.equal(shell.style.right, "120px");
  assert.equal(shell.style.top, "120px");
  assert.equal(shell.style.alignItems, "flex-end");
  assert.equal(shell.style["--gx-drawer-shift-x"], "0px");
  assert.deepEqual(store.wmcGemxHudPos_v1, { mode: "custom", top: 120, left: 840 });

  grip.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 840, clientY: 120 });
  grip.dispatch("pointermove", { pointerId: 2, clientX: 100, clientY: 90 });
  grip.dispatch("pointerup", { pointerId: 2 });

  assert.equal(shell.style.left, "100px");
  assert.equal(shell.style.right, "auto");
  assert.equal(shell.style.top, "90px");
  assert.equal(shell.style.alignItems, "flex-start");
  assert.equal(shell.style["--gx-drawer-shift-x"], "0px");
  assert.deepEqual(store.wmcGemxHudPos_v1, { mode: "custom", top: 90, left: 100 });

  for (const vw of [1440, 1280, 960, 820, 640]) {
    mockWin.innerWidth = vw;
    const maxDrawerW = Math.min(720, vw - 24);
    for (const candidateLeft of [8, Math.round(vw * 0.28), Math.round(vw * 0.45), Math.round(vw * 0.52), vw - 328]) {
      const pos = ctrl.applyPosition({ mode: "custom", top: 50, left: candidateLeft });
      const rightHalf = pos.left + 160 >= vw / 2;
      const shiftPx = parseInt(shell.style["--gx-drawer-shift-x"], 10);
      const naturalLeft = rightHalf ? pos.left + 320 - maxDrawerW : pos.left;
      const naturalRight = rightHalf ? pos.left + 320 : pos.left + maxDrawerW;
      assert.ok(
        naturalLeft + shiftPx >= 8,
        `Drawer left ${naturalLeft + shiftPx} < 8 at vw=${vw}, left=${pos.left}`
      );
      assert.ok(
        naturalRight + shiftPx <= vw - 8,
        `Drawer right ${naturalRight + shiftPx} > ${vw - 8} at vw=${vw}, left=${pos.left}`
      );
    }
  }

  store.wmcGemxHudPos_v1 = { mode: "custom", top: 9999, left: 1400 };
  mockWin.innerWidth = 600;
  mockWin.innerHeight = 400;
  ctrl.applyPosition(store.wmcGemxHudPos_v1);
  winListeners.get("resize")?.();
  assert.equal(ctrl.position.left, 272);
  assert.equal(ctrl.position.top, 354);
  assert.equal(shell.style.right, "8px");
  assert.equal(shell.style.left, "auto");

  const shellReloaded = makeMockEl("div", () => mockWin.innerWidth);
  const railReloaded = makeMockEl("div", () => mockWin.innerWidth, shellReloaded);
  store.wmcGemxHudPos_v1 = { mode: "custom", top: 354, left: 272 };
  const ctrlReloaded = new HudDragController({ doc: mockDoc, win: mockWin, storage: mockStorage });
  ctrlReloaded.attach(makeMockEl("shadow", () => mockWin.innerWidth), shellReloaded, railReloaded);
  await ctrlReloaded.loadSavedPosition();
  assert.equal(ctrlReloaded.position.left, 272);
  assert.equal(shellReloaded.style.right, "8px");
  assert.equal(shellReloaded.style.top, "354px");

  grip.dispatch("dblclick", {});
  assert.equal(shell.style.top, "50px");
  assert.equal(shell.style.right, "16px");
  assert.equal(shell.style.left, "auto");
  assert.equal("wmcGemxHudPos_v1" in store, false);

  ctrl.destroy();
  assert.equal(winListeners.has("resize"), false);
});
