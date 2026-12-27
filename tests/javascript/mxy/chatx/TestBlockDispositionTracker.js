import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BlockDispositionTracker } from "../../../../lib/javascript/mxy/chatx/BlockDispositionTracker.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

class MemStore {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

function makeMockNode(tag = "div") {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(), id: "", textContent: "", title: "", style: {}, attrs: {}, children: [], parentNode: null,
    set innerHTML(v) { if (v === "") this.children = []; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    async clickAsync() { for (const fn of listeners.click || []) await fn(); },
    appendChild(ch) { ch.parentNode = this; this.children.push(ch); return ch; },
    removeChild(ch) { this.children = this.children.filter((x) => x !== ch); ch.parentNode = null; },
    remove() { this.parentNode?.removeChild?.(this); },
    querySelector(sel) {
      const mAttr = sel.match(/^\[([a-zA-Z0-9_-]+)="(.+)"\]$/);
      for (const ch of this.children) {
        if (mAttr && ch.attrs[mAttr[1]] === mAttr[2]) return ch;
        if (sel.startsWith("#") && ch.id === sel.slice(1)) return ch;
        const hit = ch.querySelector?.(sel);
        if (hit) return hit;
      }
      return null;
    },
  };
}

test("test_toggleSkip_andSyncPathScope", () => {
  const store = new MemStore();
  const tracker = new BlockDispositionTracker({ sessionStore: store, pathScope: "/app" });
  const blk = { blockId: "t2-b1", turnNumber: 2, ordinal: 1, channels: ["EXEC"] };
  assert.equal(tracker.getDisposition(blk).status, "PENDING");

  const s1 = tracker.toggleSkip(blk);
  assert.equal(s1.skipped, true);
  assert.equal(s1.status, "SKIPPED");
  assert.equal(tracker.getDisposition("t2-b1").status, "SKIPPED");

  const s2 = tracker.toggleSkip(blk);
  assert.equal(s2.skipped, false);
  assert.equal(s2.status, "PENDING");

  const appliedSet = new Set(["t2-b2"]);
  const fileBlk = { blockId: "t2-b2", turnNumber: 2, ordinal: 2, channels: ["FILE"] };
  assert.equal(tracker.getDisposition(fileBlk, { appliedBlockIds: appliedSet }).status, "APPLIED");
  assert.equal(tracker.toggleSkip(fileBlk, { appliedBlockIds: appliedSet }).status, "SKIPPED");
  assert.equal(tracker.toggleSkip(fileBlk, { appliedBlockIds: appliedSet }).status, "APPLIED");

  tracker.recordDisposition(blk, "QUEUED");
  assert.equal(tracker.syncPathScope("/app/chat_77"), true);
  assert.equal(tracker.getDisposition("t2-b1").status, "QUEUED");
  assert.equal(tracker.syncPathScope("/app/other_chat"), true);
  assert.equal(tracker.getDisposition("t2-b1").status, "PENDING");
});

test("test_evaluatePreSend_modalAndBarSkip", async () => {
  const tracker = new BlockDispositionTracker({ sessionStore: new MemStore() });
  const appliedBlockIds = new Set(["t2-b1"]);
  const turns = [{
    turnNumber: 2,
    isStreaming: false,
    captureBlocks: [
      { blockId: "t2-b1", isCaptureBlock: true, channels: ["FILE"] },
      { blockId: "t2-b2", isCaptureBlock: true, channels: ["EXEC"] },
    ],
  }];

  const verdict = tracker.evaluatePreSend(turns, { appliedBlockIds });
  assert.equal(verdict.shouldWarn, true);
  assert.equal(verdict.unhandledBlocks.length, 1);
  assert.equal(verdict.unhandledBlocks[0].ref, "T2#2");
  assert.equal(tracker.evaluatePreSend(turns, { appliedBlockIds, yoloActive: true }).shouldWarn, false);

  const body = makeMockNode("body");
  const doc = { body, createElement: (t) => makeMockNode(t), querySelector: (s) => body.querySelector(s) };
  const barHost = makeMockNode("div");
  tracker.renderBarControls(doc, turns[0].captureBlocks[1], barHost, { appliedBlockIds });
  const skipBtn = barHost.querySelector('[data-block-skip-btn="t2-b2"]');
  assert.equal(skipBtn.textContent, "Skip");

  let skipAndSent = 0;
  const handle = tracker.showPreSendWarningModal(doc, verdict, {
    onSkipAllAndSend: () => { skipAndSent += 1; },
  });
  assert.ok(handle?.modal);
  await body.querySelector("#gxBtnSkipAllAndSend").clickAsync();
  assert.equal(skipAndSent, 1);
  assert.equal(tracker.evaluatePreSend(turns, { appliedBlockIds }).shouldWarn, false);
  tracker.renderBarControls(doc, turns[0].captureBlocks[1], barHost, { appliedBlockIds });
  assert.equal(barHost.querySelector('[data-block-skip-btn="t2-b2"]').textContent, "↩ Unskip");
});

test("test_stampOutboundPrompt_cap400AndStrip", () => {
  const tracker = new BlockDispositionTracker({ sessionStore: new MemStore() });
  for (let i = 1; i <= 28; i++) {
    tracker.recordDisposition({ blockId: `t4-b${i}`, turnNumber: 4, ordinal: i, channels: ["FILE", "PATCH"] }, i % 2 === 0 ? "SKIPPED" : "APPLIED");
  }
  const basePrompt = "[HIGH]\nContinue with next batch and keep [NOTE] intact.\n\n[WMC-KV t=5 pin=abcdef]";
  const stamped = tracker.stampOutboundPrompt(basePrompt, { turnIndex: 5, commit: false });
  assert.equal(stamped.stamped, true);
  assert.ok(stamped.byteLength <= 400, `Expected <= 400B receipt, got ${stamped.byteLength}B`);
  assert.match(stamped.receiptLine, /^\[WMC-BLOCK-RECEIPTS v1 t=5: \.\.\.\+\d+ /);
  assert.ok(stamped.promptText.endsWith(`${stamped.receiptLine}\n[WMC-KV t=5 pin=abcdef]`));

  const restamped = tracker.stampOutboundPrompt(stamped.promptText, { turnIndex: 5 });
  assert.equal((restamped.promptText.match(/WMC-BLOCK-RECEIPTS/g) || []).length, 1);

  const fencedPrompt = [
    "[HIGH]",
    "Keep fenced example:",
    "```text",
    "[WMC-BLOCK-RECEIPTS v1 t=2: T1#1=SKIPPED(EXEC)]",
    "```",
    "",
    stamped.receiptLine,
  ].join("\n");
  const stripped = BlockDispositionTracker.stripBlockReceipts(fencedPrompt);
  assert.equal(stripped.includes(stamped.receiptLine), false);
  assert.equal(stripped.includes("[WMC-BLOCK-RECEIPTS v1 t=2: T1#1=SKIPPED(EXEC)]"), true);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/BlockDispositionTracker.js"
  );
  assert.deepEqual(findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "BlockDispositionTracker.js"), []);
});
