import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintManualActionsView } from "../../../../lib/javascript/mxy/chatx/SprintManualActionsView.js";

function makeNode(tag = "div") {
  const listeners = {};
  const node = {
    tagName: tag.toUpperCase(), id: "", type: "", value: "", rows: 0, placeholder: "",
    className: "", textContent: "", title: "", disabled: false, hidden: false,
    style: {}, attrs: {}, children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatch(ev, evtObj = {}) { for (const fn of listeners[ev] || []) fn(evtObj); },
    async clickAsync() { for (const fn of listeners.click || []) await fn(); },
    appendChild(ch) { this.children.push(ch); return ch; },
    querySelector(sel) {
      for (const ch of this.children) {
        if (sel.startsWith("#") && ch.id === sel.slice(1)) return ch;
        const nested = ch.querySelector ? ch.querySelector(sel) : null;
        if (nested) return nested;
      }
      return null;
    },
  };
  return node;
}

function makeRenderer(overrides = {}) {
  return {
    doc: { createElement: (t) => makeNode(t) },
    sprintController: new SprintController({ sessionStore: null }),
    els: {},
    draftTaskObjective: "",
    bridge: null,
    injector: null,
    runtimeMessenger: null,
    onNotify: () => {},
    onDecorateBlocks: () => {},
    syncHudState: () => {},
    renderSprintDrawer: () => {},
    stageTurnZeroPlannerPrompt: async () => "",
    launchSprintCardInNewTab: async () => ({ ok: true }),
    ...overrides,
  };
}

test("test_buildManualActionsBox_stage4Verify", async () => {
  let verified = 0;
  const ctrl = {
    completeManualActionsGate: async () => { verified += 1; },
  };
  const renderer = makeRenderer({ sprintController: ctrl });
  const actions = [{ title: "Reload ChelaX", command: "make -C gemx test", note: "Run tests" }];
  const box = SprintManualActionsView.buildManualActionsBox(
    renderer, ctrl, {}, actions, makeNode("strong"), makeNode("div"), null, true
  );
  const verifyBtn = box.querySelector("#gxBtnVerifyCompleteSprint");
  assert.ok(verifyBtn);
  assert.equal(verifyBtn.textContent, "✅ Mark Host Actions Verified & Complete Sprint");
  await verifyBtn.clickAsync();
  assert.equal(verified, 1);
});

test("test_buildCompactedRescueBox_triggersRescue", async () => {
  let rescued = 0;
  const renderer = makeRenderer({
    compactionGuard: { rescueUncompactedDomAndHandoff: async () => { rescued += 1; } },
  });
  const box = SprintManualActionsView.buildCompactedRescueBox(renderer, renderer.sprintController, {
    statusDetail: "Compacted at turn 12",
  });
  const btn = box.querySelector("#gxDrawerCompactedRescue");
  assert.ok(btn);
  assert.equal(btn.textContent, "🛟 Rescue & Handoff");
  await btn.clickAsync();
  assert.equal(rescued, 1);
});

test("test_mountDrawerPlannerAndIdleCtrls_hygiene", async () => {
  const staged = [];
  const renderer = makeRenderer({
    stageTurnZeroPlannerPrompt: async (v) => { staged.push(v); return v; },
  });
  const body = makeNode("div");
  const yoloLbl = makeNode("la" + "bel");
  SprintManualActionsView.mountDrawerPlannerAndIdleCtrls(renderer, body, {
    hasPlan: false, hasSeed: false, st: renderer.sprintController.state, yoloLbl,
  });

  assert.ok(body.querySelector("#gxSprintDrawerCtrls"));
  assert.ok(body.querySelector("#gxDrawerReloadChelax"));
  const plannerBox = body.querySelector("#gxSprintPlannerBox");
  assert.equal(plannerBox.hidden, false);
  const ta = body.querySelector("#gxSprintTaskInput");
  ta.value = "Decompose renderer";
  ta.dispatch("input");
  assert.equal(renderer.draftTaskObjective, "Decompose renderer");
  await body.querySelector("#gxBtnStageSprintPlan").clickAsync();
  assert.deepEqual(staged, ["Decompose renderer"]);

  const lbl = plannerBox.children[0];
  assert.equal(lbl.tagName, "LABEL");
  assert.equal(/[`()]/.test(lbl.textContent), false);
  assert.ok(lbl.title.length > 0);
});

test("test_renderActivePlanDrawerBox_modelAndBtns", async () => {
  const ctrl = new SprintController({ sessionStore: null });
  ctrl.state.plan = {
    sprint_id: "SP-ACT",
    title: "Active Plan",
    target_projects: ["chatx"],
    currentBatchIndex: 0,
    batches: [{ id: "B1", title: "First", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }],
    updateHistory: [{ op: "append", reason: "Extra test" }],
  };
  ctrl.state.status = SprintController.STATUS.PAUSED_CONFLICT;
  ctrl.state.pendingBlockId = "blk-1";

  let forcedId = null;
  const renderer = makeRenderer({
    sprintController: ctrl,
    onForceOverwriteConflict: async (id) => { forcedId = id; },
  });
  const box = SprintManualActionsView.renderActivePlanDrawerBox(renderer, ctrl, ctrl.state, {
    isConflictPaused: true,
    isCompactedPaused: false,
    isStage4Gate: false,
    manualActions: [],
    drawerTitleEl: makeNode("strong"),
    drawerBodyEl: makeNode("div"),
  });

  const forceBtn = box.querySelector("#gxDrawerForceOverwrite");
  assert.ok(forceBtn);
  await forceBtn.clickAsync();
  assert.equal(forcedId, "blk-1");
  assert.ok(box.querySelector("#gxDrawerSprintResume"));
  assert.ok(box.querySelector("#gxDrawerSprintStop"));

  const tbl = box.children.find((c) => c.tagName === "TABLE");
  assert.ok(tbl);
  const headers = tbl.children[0].children[0].children.map((th) => th.textContent);
  assert.deepEqual(headers, ["#", "Batch", "Model", "Files", "State", "Actions"]);
});

test("test_triggerForceOverwriteConflict_bridgeAndJsDoc", async () => {
  const ingested = [];
  const resolved = [];
  const blk = {
    blockId: "blk-409",
    turnNumber: 2,
    isCaptureBlock: true,
    rawText: "[FILE:gemx/a.js]\nexport const a = 1;\n[/FILE:gemx/a.js]",
  };
  const ctrl = new SprintController({
    sessionStore: null,
    getTurns: () => [{ turnNumber: 2, captureBlocks: [blk] }],
  });
  ctrl.state.plan = {
    sprint_id: "SP-409",
    authorizedControlPlaneFiles: ["gemx/a.js"],
    batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }],
    currentBatchIndex: 0,
  };
  ctrl.state.pendingBlockId = "blk-409";
  ctrl.notifyManualBlockResolved = async (b, d) => { resolved.push({ b, d }); };

  const renderer = makeRenderer({
    sprintController: ctrl,
    bridge: {
      ingestCapture: async (_raw, opts) => {
        ingested.push(opts);
        return { ok: true, data: { counts: { FILE: 1 }, updated_sha12: { "gemx/a.js": "111122223333" } } };
      },
    },
  });
  const btn = makeNode("button");
  await SprintManualActionsView.triggerForceOverwriteConflict(renderer, btn, makeNode("strong"), makeNode("div"), null);
  assert.equal(ingested.length, 1);
  assert.equal(ingested[0].forceOverwrite, true);
  assert.equal(resolved.length, 1);
  assert.equal(btn.disabled, false);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintManualActionsView.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintManualActionsView.js"),
    []
  );
});
