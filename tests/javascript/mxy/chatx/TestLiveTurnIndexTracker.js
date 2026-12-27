import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { LiveTurnIndexTracker } from "../../../../lib/javascript/mxy/chatx/LiveTurnIndexTracker.js";

function makeTurn(num, opts = {}) {
  const attrs = { ...(opts.attrs || {}) };
  const makeEl = (idAttr) => ({
    getAttribute(k) {
      return k === "data-message-id" ? idAttr : attrs[k] || null;
    },
  });
  return {
    turnNumber: num,
    userEl: opts.userEl || makeEl(opts.userId || ""),
    responseEl: opts.responseEl || makeEl(opts.respId || ""),
    promptText: opts.promptText || `Prompt body for logical item ${num}`,
    rawVisibleText: opts.rawVisibleText || `Response body for logical item ${num}`,
    proseOnlyText: opts.proseOnlyText || opts.rawVisibleText || "",
    telemetry: opts.telemetry || null,
  };
}

test("test_extractPromptKvTurn_parses", () => {
  assert.equal(LiveTurnIndexTracker.extractPromptKvTurn("Run batch\n[WMC-KV t=18 pin=abcdef]"), 18);
  assert.equal(
    LiveTurnIndexTracker.extractPromptKvTurn("```text\n[WMC-KV t=99 pin=111111]\n```\nReal [WMC-KV t=7 pin=222222]"),
    7
  );
  assert.equal(LiveTurnIndexTracker.extractPromptKvTurn("Plain prompt without tag"), null);
});

test("test_extractTelemetryTurn_parses", () => {
  assert.equal(LiveTurnIndexTracker.extractTelemetryTurn({ telemetry: { turnCount: 22 } }), 22);
  assert.equal(
    LiveTurnIndexTracker.extractTelemetryTurn({
      proseOnlyText: "All done.\nContext Telemetry | Turn 19 | Model: 4 Neon",
    }),
    19
  );
  assert.equal(LiveTurnIndexTracker.extractTelemetryTurn({ proseOnlyText: "No footer" }), null);
});

test("test_resolveTurnIndices_virtual", () => {
  const tracker = new LiveTurnIndexTracker();
  const mounted = [
    makeTurn(1, { respId: "r-17", promptText: "Turn 17 prompt [WMC-KV t=17 pin=aaa111]" }),
    makeTurn(2, { respId: "r-18", promptText: "Turn 18 prompt without tag" }),
    makeTurn(3, { respId: "r-19", proseOnlyText: "Context Telemetry | Turn 19 | Model: 4 Neon" }),
  ];
  const indices = tracker.resolveTurnIndices("chatVirtual", mounted);
  assert.deepEqual(indices, [17, 18, 19]);
  assert.equal(tracker.getHighWater("chatVirtual"), 19);

  // Virtual scroll prunes Turn 17 and mounts Turn 20 without tags -> must anchor on r-18/r-19
  const nextWindow = [
    mounted[1],
    mounted[2],
    makeTurn(3, { respId: "r-20", promptText: "Brand new turn twenty prompt" }),
  ];
  assert.deepEqual(tracker.resolveTurnIndices("chatVirtual", nextWindow), [18, 19, 20]);
});

test("test_resolveTurnIndices_highwater", () => {
  const tracker = new LiveTurnIndexTracker();
  tracker.seedHighWater("chatReload", [1, 2, 16, 17]);
  assert.equal(tracker.getHighWater("chatReload"), 17);

  // Only 9 virtual-scrolled turns mounted with no KV/telemetry tags -> last turn becomes 18, not 9 or 10
  const unanchored = Array.from({ length: 9 }, (_, i) =>
    makeTurn(i + 1, { promptText: `Scrolled prompt ${i + 10}` })
  );
  const resolved = tracker.resolveTurnIndices("chatReload", unanchored);
  assert.equal(resolved[resolved.length - 1], 18);
  assert.equal(resolved[0], 10);
});

test("test_bufferLiveTurn_preserves", () => {
  const tracker = new LiveTurnIndexTracker();
  tracker.bufferLiveTurn("chatBuf", 18, {
    prompt_markdown: "Analyze virtual scroll",
    thinking_markdown: "Step 1: check high-water mark\nStep 2: preserve thoughts",
    thought_duration_sec: 11.2,
    step_headings: ["Check high-water"],
    response_markdown: "Partial stream",
    stopwatch: { staged_at_ms: 1000, sent_at_ms: 1200, first_chunk_at_ms: 2100 },
  });
  // On settlement, Gemini collapses thinking to empty string; buffer must preserve pre-collapse trace
  const settled = tracker.bufferLiveTurn("chatBuf", 18, {
    thinking_markdown: "",
    response_markdown: "Partial stream completed with full answer.",
    stopwatch: { completed_at_ms: 5400 },
  });
  assert.ok(settled.thinking_markdown.includes("preserve thoughts"));
  assert.equal(settled.thought_duration_sec, 11.2);
  assert.deepEqual(settled.step_headings, ["Check high-water"]);
  assert.equal(settled.stopwatch.staged_at_ms, 1000);
  assert.equal(settled.stopwatch.first_chunk_at_ms, 2100);
  assert.equal(settled.stopwatch.completed_at_ms, 5400);
  assert.equal(tracker.getBufferedTurn("chatBuf", 18).response_markdown, "Partial stream completed with full answer.");
});

test("test_evaluateSelectorDrift_canary", () => {
  const tracker = new LiveTurnIndexTracker({ driftThreshold: 2, minDriftProseChars: 40 });
  const fakeMain = {
    textContent: "This is a populated Gemini conversation shell whose DOM turn tags changed.",
    cloneNode() {
      return { textContent: this.textContent, querySelectorAll: () => [] };
    },
  };
  const fakeDoc = { querySelector: () => fakeMain };

  const first = tracker.evaluateSelectorDrift({ chatId: "drift01", doc: fakeDoc, turns: [] });
  assert.equal(first.drift, false);
  assert.equal(first.consecutiveEmpty, 1);

  const second = tracker.evaluateSelectorDrift({ chatId: "drift01", doc: fakeDoc, turns: [] });
  assert.equal(second.drift, true);
  assert.match(second.reason, /ARCHIVE DRIFT/);
  assert.equal(tracker.getDriftState("drift01").drift, true);

  const healed = tracker.evaluateSelectorDrift({ chatId: "drift01", doc: fakeDoc, turns: [makeTurn(1)] });
  assert.equal(healed.drift, false);
  assert.equal(healed.consecutiveEmpty, 0);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/LiveTurnIndexTracker.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "LiveTurnIndexTracker.js"),
    []
  );
});
