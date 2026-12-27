/** Unit tests for SprintTurnSublistRenderer Batch 0 lifecycle, live sub-rows, and event deduplication. */

import assert from "node:assert/strict";
import test from "node:test";
import { SprintHudRenderer } from "../../../../lib/javascript/mxy/chatx/SprintHudRenderer.js";
import { SprintTurnSublistRenderer } from "../../../../lib/javascript/mxy/chatx/SprintTurnSublistRenderer.js";

/** Creates a minimal recursive DOM node stub supporting querySelector and table rendering. */
function makeDomFactory() {
  const mkNode = (tag) => {
    const attrs = new Map();
    const node = {
      tagName: String(tag || "div").toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      title: "",
      value: "",
      style: {},
      children: [],
      parentNode: null,
      get firstChild() {
        return this.children[0] || null;
      },
      get nextSibling() {
        if (!this.parentNode) return null;
        const i = this.parentNode.children.indexOf(this);
        return i >= 0 ? this.parentNode.children[i + 1] || null : null;
      },
      set innerHTML(_v) {
        this.children = [];
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      },
      addEventListener() {},
      querySelector(sel) {
        const match = (el) => {
          if (sel === "table.gx-tbl") return el.tagName === "TABLE" && el.className.includes("gx-tbl");
          if (sel === "tbody") return el.tagName === "TBODY";
          if (sel === ".gx-sprint-box") return el.className.includes("gx-sprint-box");
          if (sel === "tr.gx-batch-active") return el.tagName === "TR" && el.className.includes("gx-batch-active");
          if (sel === "tr.gx-batch-subrow") return el.tagName === "TR" && el.className.includes("gx-batch-subrow");
          if (sel === 'tr[data-batch-zero="1"]') return el.tagName === "TR" && el.getAttribute("data-batch-zero") === "1";
          return false;
        };
        const walk = (root) => {
          for (const ch of root.children || []) {
            if (match(ch)) return ch;
            const hit = walk(ch);
            if (hit) return hit;
          }
          return null;
        };
        return walk(this);
      },
    };
    return node;
  };
  return { createElement: (t) => mkNode(t), mkNode };
}

test("SprintTurnSublistRenderer renders Batch 0 during pre-manifest discovery and transitions Batch 0 to DONE with live sub-rows under ACTIVE batch", () => {
  const dom = makeDomFactory();
  const mockCtrl = {
    state: {
      status: "DISCOVERING",
      statusDetail: "Discovering Round 1/1",
      seedManifest: { sprint_id: "sp-0", title: "Seed 0", gear: "HIGH", target_projects: ["chatx"] },
      plan: null,
      discoveryTurnCount: 0,
      completedBatchIds: [],
      skippedBatchIds: [],
      verifiedBatchFiles: ["chatx/manifest.json"],
      batchTurnLogs: {},
    },
    hasPlan() {
      return Boolean(this.state.plan);
    },
    hasSeed() {
      return Boolean(this.state.seedManifest && !this.state.plan);
    },
    isRunning() {
      return true;
    },
    isPaused() {
      return false;
    },
    getCurrentBatch() {
      return this.state.plan ? this.state.plan.batches[this.state.plan.currentBatchIndex] : null;
    },
    getManualActions() {
      return [];
    },
    onStateChange: () => {},
  };

  const sprintRenderer = new SprintHudRenderer({ doc: dom, sprintController: mockCtrl });
  const hud = {
    doc: dom,
    turns: [{ turnNumber: 1 }],
    shadow: { getElementById: () => null, appendChild() {} },
    sprintController: mockCtrl,
    sprintRenderer,
  };
  const sublist = new SprintTurnSublistRenderer({ doc: dom });
  assert.equal(sublist.installOnHud(hud), true);

  const titleEl = dom.mkNode("strong");
  const bodyEl = dom.mkNode("div");
  hud.sprintRenderer.renderSprintDrawer(titleEl, bodyEl, null);

  const seedZeroRow = bodyEl.querySelector('tr[data-batch-zero="1"]');
  assert.notEqual(seedZeroRow, null);
  assert.equal(seedZeroRow.className, "gx-batch-active");
  assert.equal(seedZeroRow.children[1].textContent, "0: Discovery & Sprint Plan");
  const seedSubrow = bodyEl.querySelector("tr.gx-batch-subrow");
  assert.notEqual(seedSubrow, null);

  mockCtrl.state.status = "RUNNING";
  mockCtrl.state.statusDetail = "Applying Batch 1 via hodo…";
  mockCtrl.state.seedManifest = null;
  mockCtrl.state.plan = {
    sprint_id: "sp-locked",
    title: "Locked Plan",
    currentBatchIndex: 0,
    batches: [
      {
        id: "1",
        title: "Batch One",
        gear: "MED",
        expected_files: ["chatx/manifest.json", "chatx/package.json"],
        run_tests: true,
        prompt: "Build Batch 1",
      },
    ],
  };
  mockCtrl.onStateChange(mockCtrl.state);
  hud.sprintRenderer.renderSprintDrawer(titleEl, bodyEl, null);

  const tbody = bodyEl.querySelector("tbody");
  assert.notEqual(tbody, null);
  assert.equal(tbody.children[0].getAttribute("data-batch-zero"), "1");
  assert.equal(tbody.children[0].className, "gx-batch-done");
  assert.equal(tbody.children[0].children[4].textContent, "✓ DONE");
  assert.equal(tbody.children[1].className, "gx-batch-active");
  assert.equal(tbody.children[2].className, "gx-batch-subrow");

  for (let i = 0; i < 20; i++) {
    SprintTurnSublistRenderer.recordTurnEvent(mockCtrl.state, {
      batchId: "1",
      turnNumber: i + 1,
      text: `Event ${i + 1}`,
    });
  }
  assert.equal(mockCtrl.state.batchTurnLogs["1"].length, SprintTurnSublistRenderer.MAX_EVENTS_PER_BATCH);
});
