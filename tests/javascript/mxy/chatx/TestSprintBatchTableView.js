import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { SprintBatchTableView } from "../../../../lib/javascript/mxy/chatx/SprintBatchTableView.js";

function makeNode(tag = "div") {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    title: "",
    disabled: false,
    style: {},
    attrs: {},
    children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    async clickAsync() { for (const fn of listeners.click || []) await fn(); },
    appendChild(ch) { this.children.push(ch); return ch; },
  };
}

test("test_getStyles_modelColWidthAndWrap", () => {
  const css = SprintBatchTableView.getStyles();
  assert.ok(css.includes(".gx-col-model"));
  assert.ok(css.includes("box-sizing: content-box"));
  assert.ok(css.includes("width: 8ch"));
  assert.ok(css.includes("white-space: normal"));
  assert.ok(css.includes("word-break: normal"));
  assert.ok(css.includes("overflow-wrap: normal"));
  assert.ok(css.includes("tr.gx-batch-active td"));
  assert.ok(css.includes("tr.gx-batch-done td"));
});

test("test_formatModelLabel_geminiAndProviders", () => {
  assert.equal(SprintBatchTableView.formatModelLabel({ provider: "gemini", model: "4 Carbon", gear: "HIGH" }), "carbon high");
  assert.equal(SprintBatchTableView.formatModelLabel({ provider: "gemini", model: "4 Neon", gear: "MED" }), "neon med");
  assert.equal(SprintBatchTableView.formatModelLabel({ provider: "gemini", model: "4 Hydrogen", gear: "LOW" }), "hydrogen low");
  assert.equal(SprintBatchTableView.formatModelLabel({ provider: "llama", family: "llama", model: "Llama Scout", gear: "MED" }), "llama scout med");
  assert.equal(SprintBatchTableView.formatModelLabel({ provider: "llama", family: "llama", model: "Llama Scout", gear: "NONE" }), "llama scout");
  assert.equal(SprintBatchTableView.formatModelLabel({ provider: "gemma", family: "gemma", model: "Gemma E4B", gear: "MED" }), "gemma e4b med");
  assert.equal(SprintBatchTableView.formatModelLabel({ provider: "claude", family: "claude", model: "Claude Sonnet", gear: "HIGH" }), "claude sonnet high");
});

test("test_recordBatchRouting_executedVsPlanned", () => {
  const ctrl = {
    hasPlan: () => true,
    getCurrentBatch: () => ctrl.state.plan.batches[1],
    state: {
      status: "RUNNING",
      activeModel: "4 Neon",
      baselineModel: "4 Neon",
      completedBatchIds: ["B1"],
      skippedBatchIds: [],
      plan: {
        sprint_id: "SP-1",
        kind: "impl",
        currentBatchIndex: 1,
        batches: [
          { id: "B1", title: "Done batch", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" },
          { id: "B2", title: "Active batch", gear: "MED", expected_files: ["gemx/b.js"], prompt: "Go" },
          { id: "B3", title: "Queued llama", model: "Llama Scout", gear: "MED", expected_files: ["gemx/c.js"], prompt: "/llama scout\nGo" },
          { id: "B4", title: "Queued bare llama", expected_files: ["gemx/d.js"], prompt: "/llama scout\nGo" },
        ],
      },
    },
  };
  SprintBatchTableView.recordBatchRouting(ctrl, "B1", { provider: "gemini", model: "4 Carbon", gear: "HIGH", escalated: true });
  SprintBatchTableView.recordBatchRouting(ctrl, "B2", { provider: "gemini", model: "4 Neon", gear: "MED" });

  const r1 = SprintBatchTableView.resolveBatchRowRouting(ctrl, ctrl.state, ctrl.state.plan.batches[0], "DONE");
  assert.equal(SprintBatchTableView.formatModelLabel(r1), "carbon high");
  assert.equal(r1.escalated, true);

  const r2 = SprintBatchTableView.resolveBatchRowRouting(ctrl, ctrl.state, ctrl.state.plan.batches[1], "ACTIVE");
  assert.equal(SprintBatchTableView.formatModelLabel(r2), "neon med");

  const r3 = SprintBatchTableView.resolveBatchRowRouting(ctrl, ctrl.state, ctrl.state.plan.batches[2], "QUEUED");
  assert.equal(SprintBatchTableView.formatModelLabel(r3), "llama scout med");
  assert.equal(r3.source, "planned");

  const r4 = SprintBatchTableView.resolveBatchRowRouting(ctrl, ctrl.state, ctrl.state.plan.batches[3], "QUEUED");
  assert.equal(SprintBatchTableView.formatModelLabel(r4), "llama scout");
  assert.equal(r4.source, "planned");
});

test("test_buildPlanBatchesTable_modelColAndActions", async () => {
  const doc = { createElement: (t) => makeNode(t) };
  const mutated = [];
  let refreshCount = 0;
  const ctrl = {
    hasPlan: () => true,
    getCurrentBatch: () => ctrl.state.plan.batches[1],
    mutateSprintBatch: async (act, bid) => { mutated.push(`${act}:${bid}`); return { ok: true }; },
    state: {
      status: "PAUSED",
      completedBatchIds: [],
      skippedBatchIds: [],
      batchRouting: {
        B1: { provider: "gemini", model: "4 Carbon", gear: "HIGH", escalated: true },
      },
      plan: {
        sprint_id: "SP-TBL",
        kind: "impl",
        currentBatchIndex: 1,
        batches: [
          { id: "0", synthetic: true, title: "Discovery", gear: "HIGH", expected_files: [] },
          { id: "B1", title: "First", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" },
          { id: "B2", title: "Second", gear: "LOW", tier: "fast", expected_files: ["gemx/b.js"], prompt: "Go" },
        ],
      },
    },
  };

  const tbl = SprintBatchTableView.buildPlanBatchesTable({
    doc, ctrl, st: ctrl.state, onMutateDone: () => { refreshCount += 1; },
  });
  assert.equal(tbl.className, "gx-tbl");
  const headers = tbl.children[0].children[0].children.map((th) => th.textContent);
  assert.deepEqual(headers, ["#", "Batch", "Model", "Files", "State", "Actions"]);
  assert.equal(tbl.children[0].children[0].children[2].className, "gx-col-model");

  const rows = tbl.children[1].children;
  assert.equal(rows.length, 3);
  assert.equal(rows[0].getAttribute("data-batch-zero"), "1");
  assert.equal(rows[1].className, "gx-batch-active");
  assert.equal(rows[1].children[2].className, "gx-col-model");
  assert.equal(rows[1].children[2].textContent, "carbon high");
  assert.ok(rows[1].children[2].title.includes("escalated"));
  assert.equal(rows[2].children[2].textContent, "hydrogen low");

  const startBtn = rows[1].children[5].children[0];
  await startBtn.clickAsync();
  assert.deepEqual(mutated, ["start_here:B1"]);
  assert.equal(refreshCount, 1);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintBatchTableView.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintBatchTableView.js"),
    []
  );
});
