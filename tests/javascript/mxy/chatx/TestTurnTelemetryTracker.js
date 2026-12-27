import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { TurnTelemetryTracker } from "../../../../lib/javascript/mxy/chatx/TurnTelemetryTracker.js";
import { SprintPlanReducer } from "../../../../lib/javascript/mxy/core/sprint/SprintPlanReducer.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

function makeMockPickerDoc({ triggerText = "", attrModel = "", attrGear = "", menuItems = [], pillText = "" } = {}) {
  const switcher = {
    innerText: triggerText,
    textContent: triggerText,
    getAttribute(name) {
      if (name === "data-model-id") return attrModel || null;
      if (name === "data-thinking-level") return attrGear || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes("menuitem") || sel.includes("model-option")) return menuItems;
      return [];
    },
  };
  const pillNodes = pillText
    ? [{ innerText: pillText, textContent: pillText, getAttribute: () => null }]
    : [];
  return {
    location: { href: "https://gemini.google.com/u/1/app/chat42abc" },
    querySelector(sel) {
      if (sel.includes("bard-mode-switcher")) return switcher;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes("bard-mode-switcher") && sel.includes("cdk-overlay-container")) return [switcher];
      if (sel.includes("thinking-level") || sel.includes("thinking-level-pill")) return pillNodes;
      return [];
    },
  };
}

test("test_normalizeModelSlug_and_normalizeGear", () => {
  assert.equal(TurnTelemetryTracker.normalizeModelSlug(""), "");
  assert.equal(TurnTelemetryTracker.normalizeModelSlug("Gemini UI (unverified)"), "");
  assert.equal(TurnTelemetryTracker.normalizeModelSlug("unknown-model"), "");
  assert.equal(TurnTelemetryTracker.normalizeModelSlug("Gemini 4 Carbon"), "gemini-4-carbon");
  assert.equal(TurnTelemetryTracker.normalizeModelSlug("4 Neon · Extra High"), "gemini-4-neon");
  assert.equal(TurnTelemetryTracker.normalizeModelSlug("4 Carbon High"), "gemini-4-carbon");
  assert.equal(TurnTelemetryTracker.normalizeModelSlug("4 Hydrogen Thinking"), "gemini-4-hydrogen-thinking");
  assert.equal(TurnTelemetryTracker.normalizeModelSlug("Auto"), "gemini-auto");
  assert.equal(TurnTelemetryTracker.normalizeModelSlug("gemini-4-argon"), "gemini-4-argon");

  assert.equal(TurnTelemetryTracker.normalizeGear("Extra High"), "XHIGH");
  assert.equal(TurnTelemetryTracker.normalizeGear("[high]"), "HIGH");
  assert.equal(TurnTelemetryTracker.normalizeGear("Medium"), "MED");
  assert.equal(TurnTelemetryTracker.normalizeGear("low"), "LOW");
  assert.equal(TurnTelemetryTracker.normalizeGear("Non-thinking"), "NONE");
  assert.equal(TurnTelemetryTracker.normalizeGear("", "MED"), "MED");
});

test("test_extractChatId_and_forContext", () => {
  assert.equal(TurnTelemetryTracker.extractChatId(""), "");
  assert.equal(TurnTelemetryTracker.extractChatId("/app"), "");
  assert.equal(TurnTelemetryTracker.extractChatId("/u/2/app/AbC123_def?hl=en"), "abc123_def");
  assert.equal(
    TurnTelemetryTracker.extractChatId("https://gemini.google.com/u/0/app/9988aabbccdd/"),
    "9988aabbccdd"
  );

  const fakeWin = { location: { pathname: "/app/winchat01" } };
  const sharedA = TurnTelemetryTracker.forContext({ win: fakeWin });
  const sharedB = TurnTelemetryTracker.forContext({ win: fakeWin });
  assert.equal(sharedA, sharedB);

  const isolated = TurnTelemetryTracker.forContext({ win: fakeWin, clockFn: () => 5000 });
  assert.notEqual(isolated, sharedA);
});

test("test_scrapeLivePicker_domAndFallbacks", () => {
  const domInline = makeMockPickerDoc({ triggerText: "4 Neon · Extra High" });
  const tInline = new TurnTelemetryTracker({ doc: domInline, win: null, clockFn: () => 1000 });
  const sInline = tInline.scrapeLivePicker();
  assert.equal(sInline.model_slug, "gemini-4-neon");
  assert.equal(sInline.gear, "XHIGH");
  assert.equal(sInline.model_source, "bard_mode_switcher");

  const selectedItem = {
    innerText: "4 Carbon",
    textContent: "4 Carbon",
    className: "mat-mdc-menu-item selected",
    disabled: false,
    getAttribute(k) {
      if (k === "aria-selected") return "true";
      if (k === "data-thinking-levels") return "HIGH,MED,LOW";
      return null;
    },
    querySelector: () => null,
  };
  const domMenu = makeMockPickerDoc({
    triggerText: "4 Carbon",
    menuItems: [selectedItem],
    pillText: "Medium",
  });
  const tMenu = new TurnTelemetryTracker({ doc: domMenu, win: null, clockFn: () => 2000 });
  const sMenu = tMenu.scrapeLivePicker();
  assert.equal(sMenu.model_slug, "gemini-4-carbon");
  assert.equal(sMenu.gear, "MED");
  assert.equal(sMenu.model_source, "bard_mode_switcher");

  const overlayOnly = makeMockPickerDoc({
    triggerText: "",
    menuItems: [
      selectedItem,
      {
        innerText: "High",
        textContent: "High",
        className: "mat-mdc-menu-item",
        getAttribute: (k) => (k === "aria-checked" ? "true" : null),
        querySelector: () => null,
      },
    ],
  });
  const tOverlay = new TurnTelemetryTracker({ doc: overlayOnly, win: null, clockFn: () => 2500 });
  const sOverlay = tOverlay.scrapeLivePicker();
  assert.equal(sOverlay.model_slug, "gemini-4-carbon");
  assert.equal(sOverlay.gear, "HIGH");

  const tHeadless = new TurnTelemetryTracker({ doc: null, win: null, clockFn: () => 3000 });
  const sFallback = tHeadless.scrapeLivePicker({ fallbackModel: "4 Carbon", fallbackGear: "HIGH" });
  assert.equal(sFallback.model_slug, "gemini-4-carbon");
  assert.equal(sFallback.gear, "HIGH");
  assert.equal(sFallback.model_source, "runtime_fallback");
});

test("test_settleTurn_monotonicFourPhaseStopwatch", () => {
  let nowMs = 10_000;
  let currentPath = "/u/1/app";
  const doc = makeMockPickerDoc({ triggerText: "4 Carbon High" });
  const tracker = new TurnTelemetryTracker({
    doc,
    win: null,
    clockFn: () => nowMs,
    getPathScope: () => currentPath,
  });

  tracker.markStaged({ turnIndex: 1, gear: "HIGH", model: "4 Carbon" });
  nowMs = 10_450;
  tracker.markSent({ turnIndex: 1 });
  nowMs = 12_150;
  currentPath = "/u/1/app/promoted77aa";
  tracker.markFirstChunk({ turnIndex: 1 });
  nowMs = 11_900; // simulate slight backward jitter -> clamped monotonically to >= 12_150
  const settled = tracker.settleTurn({ turnIndex: 1 });

  assert.equal(settled.chat_id, "promoted77aa");
  assert.equal(settled.turn_index, 1);
  assert.equal(settled.staged_at_ms, 10_000);
  assert.equal(settled.sent_at_ms, 10_450);
  assert.equal(settled.first_chunk_at_ms, 12_150);
  assert.equal(settled.completed_at_ms, 12_150);
  assert.equal(settled.ttft_ms, 1_700);
  assert.equal(settled.stream_ms >= 0, true);
  assert.equal(settled.turn_wall_ms, 2_150);
  assert.equal(settled.model_slug, "gemini-4-carbon");
  assert.equal(settled.gear, "HIGH");

  nowMs = 19_000;
  const resettled = tracker.settleTurn({ chatId: "promoted77aa", turnIndex: 1 });
  assert.equal(resettled.completed_at_ms, 12_150);
  assert.deepEqual(tracker.getTurnTelemetry("promoted77aa", 1), resettled);
});

test("test_flow_sprintControllerTurnStopwatches", async () => {
  let virtualNow = 50_000;
  let pollStep = 0;
  const pickerDoc = makeMockPickerDoc({ triggerText: "4 Carbon · Medium" });

  const ctrl = new SprintController({
    doc: pickerDoc,
    win: null,
    bridge: { lastStatusData: null },
    injector: null,
    sessionStore: null,
    pathScope: "/u/0/app/spchat42",
    pollIntervalMs: 50,
    quiescenceMs: 100,
    nowFn: () => virtualNow,
    sleepFn: async (ms) => {
      virtualNow += Math.max(10, Number(ms) || 10);
    },
    getTurns: () => [],
    getLedger: () => null,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { ok: true, baseline: { userCount: 0, modelCount: 0, ts: virtualNow } };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        virtualNow += 320;
        return { ok: true, staged: true, sent: true };
      }
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        pollStep += 1;
        if (pollStep === 1) {
          virtualNow += 900;
          return {
            ok: true,
            hasNewModelTurn: false,
            thinkingActive: true,
            thoughtChars: 45,
            visibleChars: 0,
            stopVisible: true,
            pageState: GemxConfig.PAGE_STATES.THINKING,
          };
        }
        if (pollStep === 2) {
          virtualNow += 1_500;
          return {
            ok: true,
            hasNewModelTurn: true,
            thinkingActive: false,
            thoughtChars: 120,
            visibleChars: 380,
            stopVisible: false,
            hasBottomActionBar: true,
            pageState: GemxConfig.PAGE_STATES.IDLE,
          };
        }
        virtualNow += 150;
        return {
          ok: true,
          hasNewModelTurn: true,
          thinkingActive: false,
          thoughtChars: 120,
          visibleChars: 380,
          stopVisible: false,
          hasBottomActionBar: true,
          pageState: GemxConfig.PAGE_STATES.IDLE,
        };
      }
      return { ok: true };
    },
  });

  ctrl.state.plan = SprintPlanReducer.createRuntimePlan({
    sprint_id: "T-SW",
    title: "Stopwatch Hook Test",
    target_projects: ["chatx"],
    batches: [
      { id: "B1", title: "Batch 1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Build A" },
    ],
  });
  ctrl.state.status = SprintController.STATUS.RUNNING;

  const sendOut = await ctrl._sendStageAndSubmit({
    gear: "MED",
    prompt: "[MED]\nBuild A",
    outboundKind: "batch_step",
  });
  assert.equal(sendOut.paused, false);

  const settleRes = await ctrl._waitForTurnStreamToSettle(sendOut.baseline, ctrl._runEpoch);
  assert.equal(settleRes.ok, true);

  const telem = ctrl.telemetryTracker.getTurnTelemetry("spchat42", 1);
  assert.ok(telem);
  assert.equal(telem.chat_id, "spchat42");
  assert.equal(telem.turn_index, 1);
  assert.equal(telem.staged_at_ms, 50_000);
  assert.equal(telem.sent_at_ms, 50_320);
  assert.equal(telem.first_chunk_at_ms, 51_220);
  assert.equal(telem.completed_at_ms > telem.first_chunk_at_ms, true);
  assert.equal(telem.ttft_ms, 900);
  assert.equal(telem.stream_ms > 0, true);
  assert.equal(telem.turn_wall_ms, telem.completed_at_ms - telem.staged_at_ms);
  assert.equal(telem.model_slug, "gemini-4-carbon");
  assert.equal(telem.gear, "MED");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/TurnTelemetryTracker.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "TurnTelemetryTracker.js"), []);
});
