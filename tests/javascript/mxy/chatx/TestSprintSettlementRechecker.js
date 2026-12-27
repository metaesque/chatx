import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ComposerDomStamper } from "../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js";
import { SprintSettlementRechecker } from "../../../../lib/javascript/mxy/chatx/SprintSettlementRechecker.js";
import { StagedDraftRevoker } from "../../../../lib/javascript/mxy/chatx/StagedDraftRevoker.js";

test("test_inspectSettledTurnWithRecheck_hidden1500", async () => {
  const visibleSleeps = [];
  const visibleTurns = [{ turnNumber: 2, isStreaming: false, rawVisibleText: "Plain prose only.", captureBlocks: [] }];
  const visibleCtrl = {
    doc: { hidden: false },
    postSettleRecheckMs: 400,
    onRefreshDom() {},
    getTurns: () => visibleTurns,
    _sleep: async (ms) => {
      visibleSleeps.push(ms);
    },
  };
  const visSnap = await SprintSettlementRechecker.inspectSettledTurnWithRecheck(visibleCtrl, {});
  assert.deepEqual(visibleSleeps, [400], "Visible non-fenced turns perform single 400ms recheck");
  assert.equal(visSnap.captureBlocks.length, 0);

  let elapsedHidden = 0;
  const hiddenSleeps = [];
  let hiddenTurns = [
    {
      turnNumber: 4,
      isStreaming: false,
      rawVisibleText: "`````text\n[FILE:tasks/lib/A.py]\nX = 1\n[/FILE:tasks/lib/A.py]\n`````",
      captureBlocks: [],
    },
  ];
  const hiddenCtrl = {
    doc: { hidden: true },
    postSettleRecheckMs: 400,
    onRefreshDom() {
      if (elapsedHidden >= 1200) {
        hiddenTurns = [
          {
            turnNumber: 4,
            isStreaming: false,
            rawVisibleText: hiddenTurns[0].rawVisibleText,
            captureBlocks: [
              {
                blockId: "hidden-b4",
                isCaptureBlock: true,
                allTagsClosed: true,
                channels: ["FILE"],
                filePaths: ["tasks/lib/A.py"],
              },
            ],
          },
        ];
      }
    },
    getTurns: () => hiddenTurns,
    _sleep(ms) {
      if (this !== hiddenCtrl) throw new TypeError("Illegal invocation");
      hiddenSleeps.push(ms);
      elapsedHidden += ms;
      return Promise.resolve();
    },
  };

  const hidSnap = await SprintSettlementRechecker.inspectSettledTurnWithRecheck(hiddenCtrl, {});
  assert.equal(hidSnap.captureBlocks.length, 1);
  assert.equal(hidSnap.captureBlocks[0].blockId, "hidden-b4");
  assert.ok(elapsedHidden >= 1200 && elapsedHidden <= 1500);
  assert.equal(hiddenSleeps[0], 400);

  let capElapsed = 0;
  const neverMountCtrl = {
    doc: { hidden: true },
    postSettleRecheckMs: 400,
    onRefreshDom() {},
    getTurns: () => [{ turnNumber: 5, isStreaming: false, rawVisibleText: "```js\n", captureBlocks: [] }],
    _sleep: async (ms) => {
      capElapsed += ms;
    },
  };
  await SprintSettlementRechecker.inspectSettledTurnWithRecheck(neverMountCtrl, {});
  assert.equal(capElapsed, 1500, "Hidden-tab settlement recheck caps at 1,500ms");
});

test("test_tryAutoIngestSettledBlocksBeforePause", async () => {
  let waitedMs = 0;
  const ingestedPayloads = [];
  const appliedSet = new Set();
  const blockBadges = [];

  let liveTurns = [
    {
      turnNumber: 6,
      isStreaming: false,
      rawVisibleText: "`````text\n[FILE:chatx/lib/NewCollab.js]\nexport const K = 1;\n[/FILE:chatx/lib/NewCollab.js]\n`````",
      captureBlocks: [],
    },
  ];

  const ctrl = {
    doc: { hidden: true },
    appliedBlockIds: appliedSet,
    state: {
      batchStartTurnNumber: 5,
      manifestTurnNumber: 2,
      lastProcessedTurnNumber: 5,
      verifiedBatchFiles: [],
      pendingOutbound: { gear: "MED", prompt: "stale" },
      streamRetryCount: 1,
      plan: {
        sprint_id: "CORPUS-BRIDGE",
        authorizedControlPlaneFiles: ["Makefile"],
      },
    },
    hasPlan: () => true,
    _hasBlockApplied: (bid) => appliedSet.has(bid),
    onRefreshDom() {
      if (waitedMs >= 950 && liveTurns[0]?.turnNumber === 6 && liveTurns[0].captureBlocks.length === 0) {
        liveTurns = [
          {
            turnNumber: 6,
            isStreaming: false,
            rawVisibleText: liveTurns[0].rawVisibleText,
            captureBlocks: [
              {
                blockId: "late-prepause-b6",
                isCaptureBlock: true,
                allTagsClosed: true,
                channels: ["FILE"],
                filePaths: ["chatx/lib/NewCollab.js"],
                rawText: "[FILE:chatx/lib/NewCollab.js]\nexport const K = 1;\n[/FILE:chatx/lib/NewCollab.js]",
              },
            ],
          },
        ];
      }
    },
    getTurns: () => liveTurns,
    _sleep: async (ms) => {
      waitedMs += ms;
    },
    _persistState() {},
    onBlockStateUpdate: (bid, patch) => blockBadges.push({ bid, patch }),
    bridge: {
      async ingestCapture(rawText, opts) {
        ingestedPayloads.push({ rawText, opts });
        return {
          ok: true,
          status: 200,
          data: {
            written_files: ["chatx/lib/NewCollab.js"],
            updated_sha12: { "chatx/lib/NewCollab.js": "112233445566" },
          },
        };
      },
    },
    _reconcileCurrentBatchWithDisk: async () => ({
      allBatchesComplete: false,
      allVerified: true,
    }),
  };

  const out = await SprintSettlementRechecker.tryAutoIngestSettledBlocksBeforePause(ctrl, {
    provenance: { sessionId: "gemx:77", tabId: 77, chatScope: "/app/c77" },
  });

  assert.equal(out.ingested, true);
  assert.equal(out.appliedCount, 1);
  assert.deepEqual(ctrl.state.verifiedBatchFiles, ["chatx/lib/NewCollab.js"]);
  assert.equal(ctrl.state.lastProcessedTurnNumber, 6);
  assert.equal(appliedSet.has("late-prepause-b6"), true);
  assert.equal(ingestedPayloads.length, 1);
  assert.equal(ingestedPayloads[0].opts.sprintId, "CORPUS-BRIDGE");
  assert.equal(out.nextStep?.type, "RUN_BATCH_TESTS");
  assert.equal(blockBadges.length, 1);
  assert.equal(blockBadges[0].patch.badgeTone, "ok");

  ctrl.state.inTestRepair = true;
  ctrl.state.testRepairAttempts = 1;
  liveTurns = [
    {
      turnNumber: 7,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "repair-patch-b7",
          isCaptureBlock: true,
          allTagsClosed: true,
          channels: ["PATCH"],
          patchPaths: ["chatx/lib/NewCollab.js"],
          rawText: "[PATCH:chatx/lib/NewCollab.js]\n@@ replace K\nexport const K = 2;\n[/PATCH:chatx/lib/NewCollab.js]",
        },
      ],
    },
  ];
  const peeked = SprintSettlementRechecker.collectFreshValidModeBBlocks(ctrl, liveTurns);
  assert.equal(peeked.length, 1);
  assert.equal(appliedSet.has("repair-patch-b7"), false);

  const repairOut = await SprintSettlementRechecker.tryAutoIngestSettledBlocksBeforePause(ctrl);
  assert.equal(repairOut.ingested, true);
  assert.equal(ingestedPayloads.length, 2);
  assert.equal(ctrl.state.lastProcessedTurnNumber, 7);
});

test("test_forceDomLayoutRead_and_measureChars", () => {
  let rectReads = 0;
  let offsetReads = 0;
  const scroller = {
    get scrollHeight() {
      return 1840;
    },
    clientHeight: 900,
    scrollTop: 940,
  };
  const responseEl = {
    parentElement: scroller,
    get offsetHeight() {
      offsetReads += 1;
      return 420;
    },
    scrollHeight: 420,
    getBoundingClientRect() {
      rectReads += 1;
      return { top: 0, height: 420 };
    },
  };
  const flush = SprintSettlementRechecker.forceDomLayoutRead(
    { doc: { scrollingElement: scroller } },
    { responseEl }
  );
  assert.ok(flush.flushedCount >= 2);
  assert.equal(flush.lastScrollHeight, 1840);
  assert.equal(offsetReads, 1);
  assert.equal(rectReads, 1);
  assert.equal(SprintSettlementRechecker.measureResponseChars({ rawVisibleText: "abcde" }), 5);
  assert.equal(SprintSettlementRechecker.measureResponseChars({ visibleOutputChars: 42 }), 42);
  assert.equal(SprintSettlementRechecker.measureResponseChars(null), 0);
});

test("test_confirmPostIdleFenceStability_1200ms", async () => {
  let stableSleeps = [];
  let layoutFlushes = 0;
  const responseEl = {
    get offsetHeight() {
      layoutFlushes += 1;
      return 160;
    },
    scrollHeight: 160,
  };
  const noFenceTurns = [
    { turnNumber: 3, isStreaming: false, rawVisibleText: "Analysis only without fences.", responseEl, captureBlocks: [] },
  ];
  const stableCtrl = {
    doc: { hidden: false },
    hasPlan: () => true,
    onRefreshDom() {},
    getTurns: () => noFenceTurns,
    _sleep: async (ms) => {
      stableSleeps.push(ms);
    },
  };
  const stableRes = await SprintSettlementRechecker.confirmPostIdleFenceStability(stableCtrl, {});
  assert.equal(stableRes.stabilized, true);
  assert.equal(stableRes.foundModeB, false);
  assert.equal(stableRes.polls, 2);
  assert.deepEqual(stableSleeps, [1200]);
  assert.ok(layoutFlushes >= 2);

  let growPoll = 0;
  const growSleeps = [];
  let growTurns = [
    { turnNumber: 4, isStreaming: false, rawVisibleText: "Mounting heavy pre subtree...", captureBlocks: [] },
  ];
  const growCtrl = {
    doc: { hidden: false },
    hasPlan: () => true,
    onRefreshDom() {
      growPoll += 1;
      if (growPoll === 2) {
        growTurns = [
          {
            turnNumber: 4,
            isStreaming: false,
            rawVisibleText: "Mounting heavy pre subtree... partial tail flush",
            captureBlocks: [],
          },
        ];
      }
    },
    getTurns: () => growTurns,
    _sleep: async (ms) => {
      growSleeps.push(ms);
    },
  };
  const growRes = await SprintSettlementRechecker.settleTurnBeforeErrorOrIncomplete(growCtrl, {});
  assert.equal(growRes.stabilized, true);
  assert.equal(growRes.foundModeB, false);
  assert.equal(growRes.polls, 3);
  assert.deepEqual(growSleeps, [1200, 1200]);

  let mountElapsed = 0;
  let pulledOutTurns = [
    { turnNumber: 5, isStreaming: false, rawVisibleText: "Summary before pulled-out fence mount.", captureBlocks: [] },
  ];
  const pulledOutCtrl = {
    doc: { hidden: false },
    hasPlan: () => true,
    onRefreshDom() {
      if (mountElapsed >= 1200) {
        pulledOutTurns = [
          {
            turnNumber: 5,
            isStreaming: false,
            rawVisibleText: "Summary\n`````text\n[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]\n`````",
            captureBlocks: [
              {
                blockId: "pulled-b5",
                isCaptureBlock: true,
                allTagsClosed: true,
                channels: ["FILE"],
                filePaths: ["chatx/lib/A.js"],
              },
            ],
          },
        ];
      }
    },
    getTurns: () => pulledOutTurns,
    _sleep: async (ms) => {
      mountElapsed += ms;
    },
  };
  const mountRes = await SprintSettlementRechecker.settleTurnBeforeErrorOrIncomplete(pulledOutCtrl, {
    streamErrorDetected: true,
  });
  assert.equal(mountRes.foundModeB, true);
  assert.equal(mountRes.captureBlocks.length, 1);
  assert.equal(mountRes.captureBlocks[0].blockId, "pulled-b5");
});

test("test_stabilizeSettledRepairTurn_beforeEmpty", async () => {
  let waitedMs = 0;
  let repairTurns = [
    {
      turnNumber: 9,
      isStreaming: false,
      rawVisibleText: "Track A diagnosis before deferred code-block mount.",
      captureBlocks: [],
    },
  ];
  const repairCtrl = {
    doc: { hidden: false },
    postSettleRecheckMs: 400,
    state: {
      inTestRepair: true,
      testRepairAttempts: 1,
      batchStartTurnNumber: 8,
      lastProcessedTurnNumber: 8,
      verifiedBatchFiles: [],
    },
    hasPlan: () => true,
    onRefreshDom() {
      if (waitedMs >= 2600) {
        repairTurns = [
          {
            turnNumber: 9,
            isStreaming: false,
            rawVisibleText: "Track A diagnosis + mounted PATCH fence",
            captureBlocks: [
              {
                blockId: "repair-late-t9",
                isCaptureBlock: true,
                allTagsClosed: true,
                channels: ["PATCH"],
                patchPaths: ["chatx/lib/Target.js"],
              },
            ],
          },
        ];
      }
    },
    getTurns: () => repairTurns,
    _sleep: async (ms) => {
      waitedMs += ms;
    },
  };

  const settled = await SprintSettlementRechecker.stabilizeSettledRepairTurn(repairCtrl, {});
  assert.equal(settled.captureBlocks.length, 1);
  assert.equal(settled.captureBlocks[0].blockId, "repair-late-t9");
  assert.ok(waitedMs >= 2600, "Repair turn waits through post-idle stability before empty check");
});

test("test_rescueIncompleteBatchBeforeDraft", async () => {
  let waited = 0;
  const applied = new Set();
  let turns = [{ turnNumber: 8, isStreaming: false, rawVisibleText: "Design notes.", captureBlocks: [] }];
  const ctrl = {
    doc: { hidden: false },
    appliedBlockIds: applied,
    state: {
      batchStartTurnNumber: 7,
      manifestTurnNumber: 1,
      lastProcessedTurnNumber: 7,
      verifiedBatchFiles: [],
      plan: { sprint_id: "SETTLE-FIX" },
    },
    hasPlan: () => true,
    _hasBlockApplied: (id) => applied.has(id),
    onRefreshDom() {
      if (waited >= 1200) {
        turns = [
          {
            turnNumber: 8,
            isStreaming: false,
            rawVisibleText: "Design notes + block",
            captureBlocks: [
              {
                blockId: "late-b8",
                isCaptureBlock: true,
                allTagsClosed: true,
                channels: ["FILE"],
                filePaths: ["chatx/lib/B.js"],
                rawText: "[FILE:chatx/lib/B.js]\nexport const B = 2;\n[/FILE:chatx/lib/B.js]",
              },
            ],
          },
        ];
      }
    },
    getTurns: () => turns,
    _sleep: async (ms) => {
      waited += ms;
    },
    _persistState() {},
    bridge: {
      async ingestCapture() {
        return { ok: true, status: 200, data: { written_files: ["chatx/lib/B.js"] } };
      },
    },
    _reconcileCurrentBatchWithDisk: async () => ({ allBatchesComplete: false, allVerified: true }),
  };

  const rescued = await SprintSettlementRechecker.rescueIncompleteBatchBeforeDraft(ctrl);
  assert.equal(rescued.rescued, true);
  assert.equal(rescued.ingested, true);
  assert.equal(rescued.nextStep?.type, "RUN_BATCH_TESTS");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintSettlementRechecker.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintSettlementRechecker.js"),
    []
  );
});

test("test_clearStalePreDiscoveryPending_readProbe", async () => {
  const stalePrompt = "[HIGH]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR - Batch b7";
  const editor = {
    tagName: "DIV",
    className: "ql-editor",
    children: [],
    textContent: stalePrompt,
    innerText: stalePrompt,
    innerHTML: stalePrompt,
    getAttribute: (k) => (k === "contenteditable" ? "true" : null),
  };
  const removedChips = [];
  const tray = {
    querySelectorAll: (sel) =>
      sel.includes("Remove")
        ? [
            {
              tagName: "BUTTON",
              getAttribute: (k) => (k === "aria-label" ? "Remove fail_log.txt" : null),
              closest: () => null,
              click: () => removedChips.push("fail_log.txt"),
            },
          ]
        : [],
  };
  const doc = {
    hidden: false,
    querySelector: (sel) => (sel.includes("ql-editor") ? editor : null),
    querySelectorAll: (sel) => (sel.includes("rich-textarea") ? [tray] : []),
  };
  let turns = [
    {
      turnNumber: 10,
      isStreaming: false,
      captureBlocks: [
        {
          blockId: "disc-read-t10",
          isCaptureBlock: true,
          allTagsClosed: true,
          hasReadBlock: true,
          channels: ["READ"],
        },
      ],
    },
  ];
  const ctrl = {
    doc,
    postSettleRecheckMs: 400,
    state: {
      inTestRepair: true,
      testRepairAttempts: 1,
      pendingOutbound: { gear: "HIGH", prompt: stalePrompt, outboundKind: "repair_tests" },
      streamRetryCount: 1,
    },
    hasPlan: () => true,
    onRefreshDom() {},
    getTurns: () => turns,
    _sleep: async () => {},
    _persistState() {},
  };
  StagedDraftRevoker.recordAutoStagedDraft(ctrl, {
    turnNumber: 9,
    reason: "stream_retry",
    promptText: stalePrompt,
    fileSpecs: [{ name: "fail_log.txt" }],
  });

  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_d, txt) => {
    editor.textContent = txt;
    editor.innerText = txt;
    editor.innerHTML = txt;
  };
  try {
    const snap = await SprintSettlementRechecker.inspectSettledTurnWithRecheck(ctrl, {});
    assert.equal(snap.captureBlocks.length, 1);
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(ctrl.state.streamRetryCount, 0);
    assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl), null);
    assert.equal(editor.textContent, "");
    assert.deepEqual(removedChips, ["fail_log.txt"]);

    ctrl.state.pendingOutbound = { gear: "MED", prompt: stalePrompt, outboundKind: "stream_retry" };
    const unclosedProbe = SprintSettlementRechecker.clearStalePreDiscoveryPending(ctrl, [
      { isCaptureBlock: true, allTagsClosed: false, isProbeBlock: true, channels: ["PROBE"] },
    ]);
    assert.equal(unclosedProbe.cleared, false);
    assert.ok(ctrl.state.pendingOutbound);

    const closedProbe = SprintSettlementRechecker.clearStalePreDiscoveryPending(ctrl, [
      { isCaptureBlock: true, allTagsClosed: true, isProbeBlock: true, channels: ["PROBE"] },
    ]);
    assert.equal(closedProbe.cleared, true);
    assert.equal(closedProbe.clearedKind, "stream_retry");
    assert.equal(ctrl.state.pendingOutbound, null);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});
