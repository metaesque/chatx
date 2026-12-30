import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ComposerDomStamper } from "../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { QuarantineView } from "../../../../lib/javascript/mxy/chatx/QuarantineView.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintPlanReducer } from "../../../../lib/javascript/mxy/core/sprint/SprintPlanReducer.js";
import { StagedDraftRevoker } from "../../../../lib/javascript/mxy/chatx/StagedDraftRevoker.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import {
  createScriptedHarness,
  makeTurnFromRawBlock,
  unwrapCaptureFenceForMockBridge,
} from "./SprintControllerTestHarness.js";

function makeNode(tag) {
  const listeners = {};
  return {
    tagName: String(tag || "DIV").toUpperCase(),
    textContent: "",
    title: "",
    disabled: false,
    style: { cssText: "" },
    attrs: {},
    children: [],
    parentNode: null,
    parentElement: null,
    set innerHTML(v) {
      if (v === "") this.children = [];
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k);
    },
    appendChild(c) {
      c.parentNode = this;
      c.parentElement = this;
      this.children.push(c);
      return c;
    },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
        this.parentElement = null;
        this.parentNode = null;
      }
    },
    contains(o) {
      for (let x = o; x; x = x.parentNode || x.parentElement) if (x === this) return true;
      return false;
    },
    querySelector(sel) {
      const m = sel.match(/\[([^=\]]+)="([^"]+)"\]/);
      if (!m) return null;
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.getAttribute(m[1]) === m[2]) return c;
          const sub = walk(c);
          if (sub) return sub;
        }
        return null;
      };
      return walk(this);
    },
    addEventListener(t, fn) {
      (listeners[t] = listeners[t] || []).push(fn);
    },
    click() {
      for (const fn of listeners.click || []) fn({ stopPropagation() {} });
    },
  };
}

test("test_formatErrorCopyText_withQuarantine", () => {
  const formatted = QuarantineView.formatErrorCopyText({
    badgeText: "🛠️ Quarantined (2 error(s))",
    quarantineErrors: [
      { jump_path: "tasks/lib/Mod.py", line: 12, message: "SyntaxError: invalid syntax" },
      { rel_path: "chatx/lib/View.js", line: 44, message: "Missing JSDoc" },
    ],
  });
  assert.match(formatted, /Quarantined \(2 error\(s\)\)/);
  assert.match(formatted, /tasks\/lib\/Mod\.py:12 - SyntaxError: invalid syntax/);
  assert.match(formatted, /chatx\/lib\/View\.js:44 - Missing JSDoc/);
});

test("test_openInEmacs_onlineAndOffline", async () => {
  const notices = [];
  const hudOffline = {
    bridgeOnline: false,
    bridge: {},
    showNotice(msg, isErr) {
      notices.push({ msg, isErr });
    },
  };
  assert.equal((await QuarantineView.openInEmacs(hudOffline, "ERRORS.txt", 1)).ok, false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].isErr, true);

  const hudOnline = {
    bridgeOnline: true,
    bridge: {
      async openInEmacs({ relPath, line }) {
        return { ok: true, data: { rel_path: relPath, line } };
      },
    },
    showNotice(msg, isErr) {
      notices.push({ msg, isErr });
    },
  };
  const okRes = await QuarantineView.openInEmacs(hudOnline, "tasks/data/.quarantine/ERRORS.txt", 8);
  assert.equal(okRes.ok, true);
  assert.match(notices.at(-1).msg, /ERRORS\.txt:8/);
});

test("test_promoteQuarantine_gatesAndSuccess", async () => {
  let nextResp = { status: 409, ok: false, data: { conflict: true, error: "Conflict!" } };
  let decorated = 0;
  let ingestedSuccess = 0;
  const hud = {
    bridgeOnline: true,
    ledger: { activeBaseHashes: {} },
    blockStates: new Map(),
    bridge: {
      async applyQuarantine() {
        return nextResp;
      },
    },
    _decorateCaptureBlocks() {
      decorated += 1;
    },
    _resolveSprintAuthorizedFiles() {
      return [];
    },
    _recordIngestedSuccess(_b, st) {
      ingestedSuccess += 1;
      hud.blockStates.set("b1", {
        ...st,
        busy: false,
        quarantined: false,
        badgeText: "✅ Promoted Quarantine",
        badgeTone: "ok",
      });
    },
    showNotice() {},
    pollBridgeStatus: async () => {},
    _notifySprintAfterManualIngest: async () => {},
  };

  const block = { blockId: "b1", turnNumber: 2 };
  await QuarantineView.promoteQuarantine(hud, block);
  assert.equal(hud.blockStates.get("b1").conflict, true);

  nextResp = { status: 422, ok: false, data: { high_risk_blocked: true, error: "422 Gate" } };
  await QuarantineView.promoteQuarantine(hud, block);
  assert.equal(hud.blockStates.get("b1").highRiskBlocked, true);

  nextResp = { status: 200, ok: true, data: { written_files: ["a.py"] } };
  await QuarantineView.promoteQuarantine(hud, block);
  assert.equal(ingestedSuccess, 1);
  assert.ok(decorated >= 4);
});

test("test_renderQuarantinePanel_freezeAndCopy", async () => {
  let activeSelNode = null;
  let copied = "";
  const dispatched = [];
  const doc = {
    createElement: (t) => makeNode(t),
    getSelection: () =>
      activeSelNode
        ? {
            isCollapsed: false,
            anchorNode: activeSelNode,
            focusNode: activeSelNode,
            toString: () => "SyntaxError",
          }
        : { isCollapsed: true, anchorNode: null, focusNode: null, toString: () => "" },
  };
  const win = {
    navigator: {
      clipboard: {
        async writeText(v) {
          copied = v;
        },
      },
    },
  };
  const hud = {
    doc,
    win,
    bridgeOnline: true,
    bridge: {
      async batchPreflight({ files }) {
        return {
          ok: true,
          data: {
            files: files.map((f) => ({
              rel_path: f,
              exists: true,
              lines: 740,
              bytes: 34000,
              mandatory_patch: true,
            })),
          },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      dispatched.push(msg);
      return { ok: true, sent: true };
    },
    showNotice() {},
    blockStates: new Map([
      [
        "q1",
        {
          quarantined: true,
          quarantineInfo: {
            file_count: 1,
            files_dir: "tasks/data/.quarantine/files",
            errors_path: "tasks/data/.quarantine/ERRORS.txt",
          },
          quarantineErrors: [
            {
              jump_path: "tasks/data/.quarantine/files/tasks/lib/python/mxy/tasks/A.py",
              line: 9,
              message: "SyntaxError",
            },
          ],
        },
      ],
    ]),
  };
  const scope = makeNode("div");
  const bar = makeNode("div");
  scope.appendChild(bar);

  const panel = QuarantineView.renderQuarantinePanel(hud, { blockId: "q1" }, bar, scope);
  assert.ok(panel);
  const copyBtn = panel.querySelector('[data-gemx-copy-error="1"]');
  assert.ok(copyBtn);
  copyBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(copied, /A\.py:9 - SyntaxError/);

  const sendFixBtn = panel.querySelector('[data-gemx-send-fix="q1"]');
  assert.ok(sendFixBtn);
  assert.equal(sendFixBtn.textContent, "[Send Error to Fix]");
  sendFixBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(dispatched.length, 1);
  assert.match(dispatched[0].prompt, /\[OO-HEADROOM: 740 \/ 750L \(\+10 max net lines\)\]/);
  assert.match(dispatched[0].prompt, /A\.py:9 - SyntaxError/);

  const origHdr = panel.children[0];
  activeSelNode = origHdr;
  hud.blockStates.set("q1", {
    quarantined: true,
    quarantineInfo: { file_count: 2 },
    quarantineErrors: [{ jump_path: "tasks/lib/B.py", line: 3, message: "NewError" }],
  });
  QuarantineView.renderQuarantinePanel(hud, { blockId: "q1" }, bar, scope);
  assert.equal(panel.children[0], origHdr);
  assert.equal(hud._selectionFreezePending, true);

  activeSelNode = null;
  QuarantineView.renderQuarantinePanel(hud, { blockId: "q1" }, bar, scope);
  assert.notEqual(panel.children[0], origHdr);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/QuarantineView.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "QuarantineView.js"),
    []
  );
});

test("test_sendErrorToFix_directHelperCall", async () => {
  const relayed = [];
  let editorVal = "";
  let nextSent = false;
  const editor = {
    tagName: "DIV",
    className: "ql-editor",
    children: [],
    get textContent() { return editorVal; },
    get innerText() { return editorVal; },
    getAttribute: () => "true",
    dispatchEvent() {},
  };
  const hud = {
    doc: {
      querySelector: (s) => (s.includes("ql-editor") ? editor : null),
      querySelectorAll: () => [],
    },
    bridgeOnline: true,
    ledger: { activeBaseHashes: {} },
    workspaceFiles: [
      { rel_path: "chatx/lib/javascript/mxy/chatx/QuarantineView.js", lines: 330, bytes: 17000 },
    ],
    blockStates: new Map([
      [
        "q-direct",
        {
          quarantined: true,
          quarantineInfo: { files_dir: "tasks/data/.quarantine/files" },
          quarantineErrors: [
            {
              rel_path: "chatx/lib/javascript/mxy/chatx/QuarantineView.js",
              line: 12,
              message: "Method spans 115 lines (max 110).",
            },
          ],
        },
      ],
    ]),
    bridge: {
      async applyQuarantine() {
        return { ok: true, status: 200, data: { written_files: ["chatx/lib/javascript/mxy/chatx/QuarantineView.js"] } };
      },
    },
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      editorVal = nextSent ? "" : msg.prompt;
      return { ok: true, sent: nextSent };
    },
    showNotice() {},
  };

  const block = { blockId: "q-direct", turnNumber: 6 };
  const out = await QuarantineView.sendErrorToFix(hud, block, { shouldSend: false, gear: "HIGH" });
  assert.equal(out.ok, true);
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].shouldSend, false);
  assert.match(relayed[0].prompt, /^\[HIGH\]/);
  assert.match(relayed[0].prompt, /\[OO-HEADROOM: 330 \/ 750L \(\+420 max net lines\)\]/);

  const prov = StagedDraftRevoker.getAutoStagedDraft(hud);
  assert.equal(prov?.autoStagedForTurn, 6);
  assert.equal(prov?.autoStagedReason, "quarantine_repair");

  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_doc, nextTxt) => { editorVal = nextTxt; };
  try {
    await QuarantineView.promoteQuarantine(hud, block);
    assert.equal(editorVal, "");
    assert.equal(StagedDraftRevoker.getAutoStagedDraft(hud), null);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }

  StagedDraftRevoker.recordAutoStagedDraft(hud, {
    turnNumber: 6,
    reason: "quarantine_repair",
    promptText: "[HIGH]\nStale draft before direct send",
  });
  nextSent = true;
  const sentOut = await QuarantineView.sendErrorToFix(hud, block, { shouldSend: true, gear: "MED" });
  assert.equal(sentOut.ok, true);
  assert.equal(StagedDraftRevoker.getAutoStagedDraft(hud), null);
});

test("test_sendErrorToFix_unpausesQuarantine", async () => {
  const repairedBlk = "[FILE:chatx/lib/FixedQ.js]\nexport const Q = 1;\n[/FILE:chatx/lib/FixedQ.js]";
  let ingested = 0;
  let hudSyncs = 0;
  const harness = createScriptedHarness(async (_msg, nextTurnNum) => ({
    turn: makeTurnFromRawBlock(nextTurnNum, repairedBlk),
  }));
  harness.turns.push(
    makeTurnFromRawBlock(1, "[FILE:chatx/lib/FixedQ.js]\nbroken(\n[/FILE:chatx/lib/FixedQ.js]")
  );
  const firstBlockId = harness.turns[0]?.captureBlocks?.[0]?.blockId || "t1-b0";

  const bridge = {
    async batchPreflight({ files }) {
      return {
        ok: true,
        data: { files: files.map((f) => ({ rel_path: f, exists: true, lines: 80, bytes: 2048 })) },
      };
    },
    async ingestCapture(rawText) {
      ingested += 1;
      const meta = GemxConfig.inspectCapturePayload(unwrapCaptureFenceForMockBridge(rawText));
      return { ok: true, status: 200, data: { counts: { FILE: 1 }, written_files: meta.filePaths } };
    },
    async runTests() {
      return { ok: true, status: 200, data: { test_result: { ran: true, ok: true, projects: ["chatx"] } } };
    },
    async completeSprint() {
      return { ok: true, status: 200, data: { rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md" } };
    },
  };

  const ctrl = new SprintController({
    bridge,
    runtimeMessenger: harness.runtimeMessenger,
    sessionStore: null,
    quiescenceMs: 5,
    pollIntervalMs: 5,
    getTurns: () => harness.turns,
    getLedger: harness.getLedger,
    sleepFn: async () => {},
  });
  ctrl.state.plan = SprintPlanReducer.createRuntimePlan({
    sprint_id: "SP-QUAR",
    title: "Quarantine Unpause Sprint",
    target_projects: ["chatx"],
    batches: [{ id: "B1", title: "Fix Q", gear: "HIGH", expected_files: ["chatx/lib/FixedQ.js"], prompt: "Build Q" }],
  });
  ctrl.state.status = SprintController.STATUS.PAUSED_QUARANTINE;
  ctrl.state.lastProcessedTurnNumber = 1;
  ctrl.state.pendingBlockId = firstBlockId;

  const hud = {
    doc: { querySelector: () => null, querySelectorAll: () => [] },
    bridgeOnline: true,
    bridge,
    sprintController: ctrl,
    turns: harness.turns,
    runtimeMessenger: harness.runtimeMessenger,
    _syncSprintHud: () => { hudSyncs += 1; },
    showNotice() {},
    blockStates: new Map([
      [
        firstBlockId,
        {
          quarantined: true,
          quarantineInfo: { files_dir: "tasks/data/.quarantine/files" },
          quarantineErrors: [{ rel_path: "chatx/lib/FixedQ.js", line: 1, message: "SyntaxError" }],
        },
      ],
    ]),
  };
  const qBlock = { blockId: firstBlockId, turnNumber: 1, filePaths: ["chatx/lib/FixedQ.js"] };

  const stagedOnly = await QuarantineView.sendErrorToFix(hud, qBlock, { shouldSend: false });
  assert.equal(stagedOnly.ok, true);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_QUARANTINE);
  assert.equal(ctrl._activeLoopPromise, null);
  assert.ok(StagedDraftRevoker.getAutoStagedDraft(hud));

  const sentRes = await QuarantineView.sendErrorToFix(hud, qBlock);
  assert.equal(sentRes.ok, true);
  assert.equal(ctrl.state.inQuarantineRepair, true);
  assert.equal(ctrl.state.in422QuarantineRepair, true);
  assert.equal(ctrl._quarantinedBlockIds instanceof Set && ctrl._quarantinedBlockIds.has(firstBlockId), true);
  assert.equal(ctrl.state.status, SprintController.STATUS.STREAMING);
  assert.equal(StagedDraftRevoker.getAutoStagedDraft(hud), null);
  assert.ok(hudSyncs >= 1);
  assert.ok(ctrl._activeLoopPromise);

  await ctrl._activeLoopPromise;
  assert.equal(ingested, 1);
  assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
});

test("test_appendCaptureGateButtons_merge", () => {
  const applyCalls = [];
  const doc = { createElement: (t) => makeNode(t) };
  const hud = {
    doc,
    blockStates: new Map(),
    pendingQuarantine: {
      quarantine_id: "gemx_705989253_t9_abcdef",
      status: "pending",
      staged_files: ["agent/bin/a.py", "agent/bin/b.py", "agent/bin/c.py"],
      errors_path: "tasks/data/.quarantine/gemx_705989253/ERRORS.txt",
    },
    _handleCaptureApply(blk, opts) {
      applyCalls.push({ blockId: blk.blockId, ...opts });
    },
    _handleQuarantinePromote() {},
  };
  const mkBtn = (label, _bg, _tip, onClick) => {
    const b = makeNode("button");
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  };
  const deltaBlock = { blockId: "turn11-b0", turnNumber: 11, shouldRunTests: false };

  // Default disabled: renders standard single Apply button and zero amber banner
  assert.equal(QuarantineView.ENABLE_QUARANTINE_OVERLAY_UI, false);
  const defaultRight = makeNode("div");
  QuarantineView.appendCaptureGateButtons(hud, deltaBlock, {}, defaultRight, mkBtn);
  assert.equal(defaultRight.children.length, 1);
  assert.equal(defaultRight.children[0].textContent, "⬇️ Apply via hodo");

  const scope = makeNode("div");
  const bar = makeNode("div");
  scope.appendChild(bar);
  assert.equal(QuarantineView.renderPendingQuarantineBanner(hud, deltaBlock, bar, scope), null);

  // Opt-in enabled: renders Merge + Delta-Only on unapplied blocks, hides on applied blocks
  hud.enableQuarantineOverlayUi = true;
  const rightEl = makeNode("div");
  QuarantineView.appendCaptureGateButtons(hud, deltaBlock, {}, rightEl, mkBtn);
  assert.equal(rightEl.children.length, 2);
  assert.match(rightEl.children[0].textContent, /Apply Fix \+ Promote 3 Staged Files/);
  assert.equal(rightEl.children[1].textContent, "Apply Delta Only");

  rightEl.children[0].click();
  rightEl.children[1].click();
  assert.deepEqual(applyCalls[0], {
    blockId: "turn11-b0",
    runTests: false,
    mergeQuarantine: true,
    quarantineId: "gemx_705989253_t9_abcdef",
  });
  assert.deepEqual(applyCalls[1], {
    blockId: "turn11-b0",
    runTests: false,
    mergeQuarantine: false,
  });

  const appliedRight = makeNode("div");
  QuarantineView.appendCaptureGateButtons(hud, deltaBlock, { applied: true }, appliedRight, mkBtn);
  assert.equal(appliedRight.children.length, 1);
  assert.equal(appliedRight.children[0].textContent, "⬇️ Apply via hodo");

  const amber = QuarantineView.renderPendingQuarantineBanner(hud, deltaBlock, bar, scope);
  assert.ok(amber);
  assert.match(amber.children[0].textContent, /3 staged quarantine files remain unpromoted/);
  assert.match(amber.children[0].textContent, /gemx_705989253_t9_abcdef/);

  hud.pendingQuarantine = { ...hud.pendingQuarantine, status: "promoted" };
  const cleared = QuarantineView.renderPendingQuarantineBanner(hud, deltaBlock, bar, scope);
  assert.equal(cleared, null);
  assert.equal(scope.querySelector('[data-gemx-pending-quarantine="turn11-b0"]'), null);
});
