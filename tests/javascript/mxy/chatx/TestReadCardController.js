import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { GemxHudView } from "../../../../lib/javascript/mxy/chatx/GemxHudView.js";
import { ReadCardController } from "../../../../lib/javascript/mxy/chatx/ReadCardController.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";

class MemSessionStore {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

test("test_evaluateAutoRead_persistsStagedSpecs", async () => {
  const store = new MemSessionStore();
  const stagedSpecsCalls = [];
  const relayedMessages = [];
  const uploaded = [];
  const stagedHookEvents = [];

  const ctrl = new ReadCardController({
    sessionStore: store,
    pathScope: "/app",
    onSpecsStaged: (rec) => stagedHookEvents.push(rec),
    bridge: {
      async readFiles() {
        return {
          ok: true,
          status: 200,
          data: {
              packed: true, total_bytes: 16400,
              files: [{ rel_path: "tasks/lib/Big.py", exists: true, sha256_12: "aa11bb22cc33" }],
              file_specs: [ { name: "read_slices_pack.txt",
              content: "# METACLAW READ SLICES PACK\npayload\n", bytes: 16520, lines: 410,
              sha256_12: "ffeeddccbbaa", packed: true, }, ],
              formatted_reply: "### [READ] Workspace File Results (packed into read_slices_pack.txt)"
          },
        };
      },
    },
    injector: {
      recordUploadedFile(rec) {
        uploaded.push(rec);
      },
      recordAppliedHashes() {},
      async stageSpecsInComposer(specs, prompt) {
        stagedSpecsCalls.push({ specs, prompt });
      },
    },
    runtimeMessenger: async (msg) => {
      relayedMessages.push(msg);
      return { ok: true, sent: true };
    },
  });

  const rawRead = "[READ]\ntasks/lib/Big.py\n[/READ]";
  const block = {
    blockId: "pack-r1",
    turnNumber: 1,
    rawText: rawRead,
    ...GemxConfig.inspectCapturePayload(rawRead),
  };

  const stageRes = await ctrl.evaluateAutoRead(block);
  assert.equal(stageRes.ok, true);
  assert.equal(stagedSpecsCalls.length, 1);
  assert.equal(stagedSpecsCalls[0].specs.length, 1);
  assert.equal(stagedSpecsCalls[0].specs[0].name, "read_slices_pack.txt");
  assert.equal(uploaded.length, 1);
  assert.equal(stagedHookEvents.length, 1);
  assert.equal(stagedHookEvents[0].targetTurnNumber, 2);

  assert.equal(ctrl.getStagedTurnSpecs(2).length, 1);
  assert.equal(ctrl.getStagedTurnSpecs(2)[0].name, "read_slices_pack.txt");

  ctrl.syncPathScope("/app/chat_pack_r1");
  const reloaded = new ReadCardController({
    sessionStore: store,
    pathScope: "/app/chat_pack_r1",
  });
  assert.equal(reloaded.getStagedTurnSpecs(2).length, 1);
  assert.equal(reloaded.getStagedTurnSpecs(2)[0].name, "read_slices_pack.txt");

  assert.equal(reloaded.markStagedTurnSpecsCommitted(2), true);
  assert.equal(reloaded.getStagedTurnSpecs(2).length, 0);
  assert.equal(reloaded.getStagedTurnSpecs(2, { includeCommitted: true }).length, 1);

  const sendRes = await ctrl.runInteractiveRead(block, { autoSend: true, gearTag: "[HIGH]" });
  assert.equal(sendRes.sent, true);
  assert.equal(relayedMessages.length, 1);
  assert.equal(relayedMessages[0].fileSpecs.length, 1);
  assert.equal(relayedMessages[0].fileSpecs[0].name, "read_slices_pack.txt");
});

test("test_evaluateAutoRead_dedupAndDimming", async () => {
  const store = new MemSessionStore();
  const stagedPrompts = [];
  let readCalls = 0;

  const ctrl = new ReadCardController({
    sessionStore: store,
    pathScope: "/app/chat_r1",
    bridge: {
      async readFiles(opts) {
        readCalls += 1;
        return {
          ok: true,
          status: 200,
          data: {
            files: opts.files.map((f) => ({
              rel_path: f.split("#")[0],
              exists: true,
              sha256_12: "abcdef123456",
            })),
            formatted_reply: `### [READ] Slices (${opts.files.length})\nSlice body`,
          },
        };
      },
    },
    injector: {
      async stageRetryPromptInComposer(txt) {
        stagedPrompts.push(txt);
      },
    },
    runtimeMessenger: async () => ({ ok: true, sent: true }),
  });

  const rawRead = [
    "[READ]",
    "tasks/lib/python/mxy/tasks/HodoBridgeHandler.py#HodoBridgeHandler.do_POST",
    "chatx/lib/javascript/mxy/chatx/GemxConfig.js#GemxConfig.computeAdaptiveContextGates",
    "[/READ]",
  ].join("\n");
  const meta = GemxConfig.inspectCapturePayload(rawRead);
  assert.equal(meta.isReadOnlyBlock, true);

  const block = {
    blockId: "t1-read-1",
    turnNumber: 1,
    rawText: rawRead,
    ...meta,
  };
  const turn = { turnNumber: 1, isStreaming: false, failureVerdict: { isFailed: false } };

  const preState = ctrl.ensureCardState(block);
  assert.equal(preState.primaryAction.label, "Read & Stage");
  assert.equal(preState.primaryAction.dimmed, false);
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, block, true, true, false), true);
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, block, true, true, true), false);

  const autoRes = await ctrl.evaluateAutoRead(block);
  assert.equal(autoRes.ok, true);
  assert.equal(autoRes.autoStaged, true);
  assert.equal(readCalls, 1);
  assert.equal(stagedPrompts.length, 1);
  assert.match(stagedPrompts[0], /^\[HIGH\]\n### \[READ\] Slices \(2\)/);

  const postState = ctrl.ensureCardState(block);
  assert.equal(postState.status, "STAGED_AUTO");
  assert.equal(postState.primaryAction.label, "Re-read & Stage");
  assert.equal(postState.primaryAction.dimmed, true);
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, block, true, true, false), false);

  const reloaded = new ReadCardController({
    sessionStore: store,
    pathScope: "/app/chat_r1",
  });
  assert.equal(reloaded.hasAutoEvaluated("t1-read-1"), true);
  const reloadState = reloaded.ensureCardState(block);
  assert.equal(reloadState.primaryAction.label, "Re-read & Stage");
  assert.equal(reloadState.primaryAction.dimmed, true);

  const inlineRaw = "[READ] chatx/lib/javascript/mxy/chatx/ReadCardController.js#ReadCardController";
  const inlineMeta = GemxConfig.inspectCapturePayload(inlineRaw);
  const inlineBlock = { blockId: "t2-inline-read", turnNumber: 2, rawText: inlineRaw, ...inlineMeta };
  assert.equal(ctrl.shouldAutoEvaluateBlock({ turnNumber: 2, isStreaming: false }, inlineBlock, true, true, false), true);
  const inlineRes = await ctrl.evaluateAutoRead(inlineBlock);
  assert.equal(inlineRes.ok, true);
  assert.equal(readCalls, 2);

  const manualRes = await ctrl.runInteractiveRead(block, { gearTag: "[MED]" });
  assert.equal(manualRes.ok, true);
  assert.equal(readCalls, 3);
  assert.match(stagedPrompts[2], /^\[MED\]\n### \[READ\] Slices \(2\)/);

  const sentRes = await ctrl.runInteractiveRead(block, { autoSend: true, gearTag: "[HIGH]" });
  assert.equal(sentRes.sent, true);
  assert.equal(ctrl.ensureCardState(block).primaryAction.label, "Re-read & Send");
  assert.equal(ctrl.ensureCardState(block).primaryAction.dimmed, true);
});

test("test_syncPathScope_and_sprintReadResume", async () => {
  const store = new MemSessionStore();
  const locationObj = { pathname: "/u/1/app" };
  const staged = [];
  const resumedEvents = [];

  const hud = new GemxHudView({
    doc: {},
    win: { location: locationObj },
    sessionStore: store,
    bridge: {
      async readFiles(opts) {
        return {
          ok: true,
          status: 200,
          data: { formatted_reply: `### [READ] (${opts.files.join(", ")})\nBody` },
        };
      },
    },
    injector: {
      uploadedRegistry: new Map(),
      async stageRetryPromptInComposer(txt) {
        staged.push(txt);
      },
    },
    runtimeMessenger: async () => ({
      ok: true,
      sent: true,
      baseline: { userCount: 2, modelCount: 2, ts: 500 },
    }),
  });

  assert.ok(hud.readController instanceof ReadCardController);
  assert.ok(hud.runtimeCoordinator);

  hud.bridgeOnline = true;
  const rawInline = "[READ] AGENTS.md";
  const meta = GemxConfig.inspectCapturePayload(rawInline);
  const readBlock = {
    blockId: "hud-r1",
    turnNumber: 1,
    rawText: rawInline,
    lineCount: 2,
    byteCount: 16,
    ...meta,
  };
  const slug1Turns = [{ turnNumber: 1, isStreaming: false, captureBlocks: [readBlock] }];
  hud.turns = slug1Turns;
  hud.refreshFromDom();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(staged.length, 1);

  locationObj.pathname = "/u/1/app/slug_1";
  hud.refreshFromDom();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(staged.length, 1);
  assert.equal(hud.readController.hasAutoEvaluated("hud-r1"), true);
  assert.equal(store.getItem("wmcGemxExecutedReads_v1::/u/1/app"), null);

  locationObj.pathname = "/u/1/app/slug_2";
  hud.turns = [];
  hud.refreshFromDom();
  assert.equal(hud.readController.cardStates.size, 0);
  assert.equal(hud.readController.hasAutoEvaluated("hud-r1"), false);

  locationObj.pathname = "/u/1/app/slug_1";
  hud.turns = slug1Turns;
  hud.refreshFromDom();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hud.readController.hasAutoEvaluated("hud-r1"), true);
  assert.equal(staged.length, 1);

  hud.sprintController.state.plan = {
    sprint_id: "sp-read-resume",
    title: "Read Resume Sprint",
    target_projects: ["chatx"],
    batches: [{ id: "1", title: "B1", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }],
    currentBatchIndex: 0,
  };
  hud.sprintController.state.status = SprintController.STATUS.PAUSED;
  hud.sprintController.notifyProbeCompleted = async (ev) => {
    resumedEvents.push(ev);
    hud.sprintController.state.status = SprintController.STATUS.STREAMING;
    return true;
  };

  const clickRes = await hud._handleReadRunClick(readBlock);
  assert.equal(clickRes.ok, true);
  assert.equal(clickRes.sent, true);
  assert.equal(resumedEvents.length, 1);
  assert.equal(resumedEvents[0].sent, true);
  assert.deepEqual(resumedEvents[0].baseline, { userCount: 2, modelCount: 2, ts: 500 });
});

test("test_shouldAutoEvaluateBlock_twelveFileCap", async () => {
  const ctrl = new ReadCardController({ sessionStore: null });
  const mixedRaw = "[READ] AGENTS.md\n[PROBE]\ncmd: pwd\n[/PROBE]";
  const mixedMeta = GemxConfig.inspectCapturePayload(mixedRaw);
  const mixedBlock = { blockId: "mix-1", turnNumber: 1, rawText: mixedRaw, ...mixedMeta };
  const turn = { turnNumber: 1, isStreaming: false };
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, mixedBlock, true, true, false), false);

  const thirteen = Array.from({ length: 13 }, (_, i) => `todo/file_${i}.py`).join("\n");
  const overRaw = `[READ]\n${thirteen}\n[/READ]`;
  const overMeta = GemxConfig.inspectCapturePayload(overRaw);
  const overBlock = { blockId: "over-13", turnNumber: 1, rawText: overRaw, ...overMeta };
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, overBlock, true, true, false), false);
  const errRes = await ctrl.evaluateAutoRead(overBlock);
  assert.equal(errRes.ok, false);
  assert.match(ctrl.ensureCardState(overBlock).badgeText, /maximum 12/);
});

test("test_shouldAutoEvaluateBlock_yieldsToProbe", () => {
  const ctrl = new ReadCardController({ sessionStore: null });
  const rawRead = "[READ]\nAGENTS.md\n[/READ]";
  const readBlk = {
    blockId: "turn-sep-read",
    turnNumber: 2,
    rawText: rawRead,
    ...GemxConfig.inspectCapturePayload(rawRead),
  };
  const rawProbe = "[PROBE]\ncmd: git status -sb\n[/PROBE]";
  const probeBlk = {
    blockId: "turn-sep-probe",
    turnNumber: 2,
    rawText: rawProbe,
    ...GemxConfig.inspectCapturePayload(rawProbe),
  };

  const readOnlyTurn = { turnNumber: 2, isStreaming: false, captureBlocks: [readBlk] };
  assert.equal(ctrl.shouldAutoEvaluateBlock(readOnlyTurn, readBlk, true, true, false), true);

  const splitProbeTurn = {
    turnNumber: 2,
    isStreaming: false,
    captureBlocks: [readBlk, probeBlk],
  };
  assert.equal(
    ctrl.shouldAutoEvaluateBlock(splitProbeTurn, readBlk, true, true, false),
    false,
    "ReadCardController must yield when another block on the turn carries PROBE"
  );

  const rawUntaggedProbeTurn = {
    turnNumber: 2,
    isStreaming: false,
    captureBlocks: [readBlk, { blockId: "raw-probe", turnNumber: 2, rawText: rawProbe }],
  };
  assert.equal(
    ctrl.shouldAutoEvaluateBlock(rawUntaggedProbeTurn, readBlk, true, true, false),
    false
  );
});

test("test_renderWorkbenchPanel_freezeAndCopyErr", async () => {
  const seenReadPayloads = [];
  const ctrl = new ReadCardController({
    sessionStore: null,
    bridge: {
      async readFiles(opts) {
        seenReadPayloads.push(opts);
        return { ok: false, status: 400, error: "Unsafe path outside workspace" };
      },
    },
  });

  const rawRead = "[READ]\nAGENTS.md\n[/READ]";
  const block = { blockId: "rd-sel-4", turnNumber: 4, rawText: rawRead, ...GemxConfig.inspectCapturePayload(rawRead) };
  const failRes = await ctrl.evaluateAutoRead(block);
  assert.equal(failRes.ok, false);
  assert.equal(seenReadPayloads[0].turnNumber, 4);

  const mkDom = (tag) => {
    const listeners = {};
    return {
      tagName: tag.toUpperCase(), textContent: "", style: { cssText: "" }, attrs: {}, children: [], parentNode: null, parentElement: null,
      set innerHTML(v) { if (v === "") this.children = []; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
      appendChild(c) { c.parentNode = this; c.parentElement = this; this.children.push(c); return c; },
      insertBefore(c) { return this.appendChild(c); },
      contains(o) { for (let x = o; x; x = x.parentNode) if (x === this) return true; return false; },
      querySelector(sel) {
        const m = sel.match(/\[data-gemx-read="([^"]+)"\]/);
        return m ? this.children.find((c) => c.getAttribute("data-gemx-read") === m[1]) || null : null;
      },
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      click() { for (const fn of listeners.click || []) fn({ stopPropagation() {} }); },
    };
  };

  let activeSelNode = null, copiedText = "";
  const prevNav = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { async writeText(v) { copiedText = v; } } },
  });

  try {
    const mockDoc = {
      createElement: (t) => mkDom(t),
      getSelection: () =>
        activeSelNode
          ? { isCollapsed: false, anchorNode: activeSelNode, focusNode: activeSelNode, toString: () => "Unsafe" }
          : { isCollapsed: true, anchorNode: null, focusNode: null, toString: () => "" },
    };
    const scope = mkDom("div"), bar = mkDom("div");
    scope.appendChild(bar);

    const panel = ctrl.renderWorkbenchPanel(mockDoc, block, bar, scope);
    assert.ok(panel);
    const errBanner = panel.children.find((c) => c.getAttribute("data-gemx-read-err") === "rd-sel-4");
    assert.ok(errBanner);
    errBanner.children[1].click();
    await new Promise((r) => setTimeout(r, 10));
    assert.match(copiedText, /Unsafe path outside workspace/);

    const preservedFirstChild = panel.children[0];
    activeSelNode = errBanner.children[0];
    ctrl.ensureCardState(block).status = "STAGED_MANUAL";
    ctrl.ensureCardState(block).badgeTone = "ok";
    const deferredPanel = ctrl.renderWorkbenchPanel(mockDoc, block, bar, scope);
    assert.equal(deferredPanel, panel);
    assert.equal(panel.children[0], preservedFirstChild);

    activeSelNode = null;
    ctrl.renderWorkbenchPanel(mockDoc, block, bar, scope);
    assert.notEqual(panel.children[0], preservedFirstChild);
  } finally {
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
  }
});

test("test_setActiveSprintScope_blocksReplay", async () => {
  const store = new MemSessionStore();
  const committedViaInjector = [];
  let packIdx = 0;
  const ctrl = new ReadCardController({
    sessionStore: store,
    pathScope: "/app/chat_scoped_reads",
    bridge: {
      async readFiles() {
        packIdx += 1;
        return {
          ok: true, status: 200,
          data: {
            packed: true,
            files: [{ rel_path: `chatx/lib/Mod${packIdx}.js`, exists: true, sha256_12: `11223344550${packIdx}` }],
            file_specs: [{
              name: `read_b${packIdx}_pack.txt`, content: "# METACLAW READ SLICES PACK\npayload\n",
              bytes: 14 * 1024, lines: 300, sha256_12: `aabbccdd000${packIdx}`, packed: true,
            }],
            formatted_reply: `### [READ] Pack ${packIdx}`,
          },
        };
      },
    },
    injector: {
      recordUploadedFile() {},
      recordAppliedHashes() {},
      _recordCommittedUploads(specs) { committedViaInjector.push(...specs); },
      async stageSpecsInComposer() {},
    },
  });

  assert.equal(ReadCardController.buildStagedPackKey("P2.5", "B1", 4), "P2.5::B1::4");
  assert.equal(ReadCardController.buildStagedPackKey("", "", 2), "_standalone::_none::2");

  ctrl.setActiveSprintScope("P2.5", "B1");
  const rawRead = "[READ]\nchatx/lib/Mod1.js\n[/READ]";
  const blkB1 = { blockId: "scoped-r-b1", turnNumber: 3, rawText: rawRead, ...GemxConfig.inspectCapturePayload(rawRead) };
  await ctrl.evaluateAutoRead(blkB1);

  assert.equal(ctrl.getStagedTurnSpecs(4).length, 1);
  assert.equal(ctrl.getStagedTurnSpecs(4)[0].name, "read_b1_pack.txt");
  assert.equal(ctrl.getStagedTurnSpecs(3).length, 0, "Source turn must never match targetTurn key");
  assert.equal(ctrl.getStagedTurnSpecs(5).length, 0);

  // Advance to Batch B2 without purgeStaged: active scope hides B1 while explicit B1 query still works
  ctrl.setActiveSprintScope("P2.5", "B2");
  assert.equal(ctrl.getStagedTurnSpecs(4).length, 0);
  assert.equal(ctrl.getStagedTurnSpecs().length, 0);
  assert.equal(ctrl.getStagedTurnSpecs(4, { sprintId: "P2.5", batchId: "B1" }).length, 1);
  assert.equal(ctrl.markStagedTurnSpecsCommitted(4), false);
  assert.equal(ctrl.markStagedTurnSpecsCommitted(4, { sprintId: "P2.5", batchId: "B1" }), true);
  assert.deepEqual(committedViaInjector.map((s) => s.name), ["read_b1_pack.txt"]);
  assert.equal(ctrl.getStagedTurnSpecs(4, { sprintId: "P2.5", batchId: "B1" }).length, 0);

  const reloaded = new ReadCardController({
    sessionStore: store, pathScope: "/app/chat_scoped_reads", sprintId: "P2.5", batchId: "B2",
  });
  assert.equal(reloaded.getStagedTurnSpecs(4).length, 0);
  assert.equal(reloaded.getStagedTurnSpecs(4, { sprintId: "P2.5", batchId: "B1", includeCommitted: true }).length, 1);

  // Batch advance with purgeStaged: true wipes prior-batch stagedTurnSpecs and cardStates.lastFileSpecs
  await ctrl.evaluateAutoRead({ ...blkB1, blockId: "scoped-r-b2", turnNumber: 5 });
  assert.equal(ctrl.getStagedTurnSpecs(6).length, 1);
  assert.equal(ctrl.ensureCardState({ ...blkB1, blockId: "scoped-r-b2", turnNumber: 5 }).lastFileSpecs.length, 1);
  ctrl.setActiveSprintScope("P2.5", "B3", { purgeStaged: true });
  assert.equal(ctrl.getStagedTurnSpecs(6, { sprintId: "P2.5", batchId: "B2", includeCommitted: true }).length, 0);
  assert.equal(ctrl.getStagedTurnSpecs(4, { sprintId: "P2.5", batchId: "B1", includeCommitted: true }).length, 0);
  assert.deepEqual(ctrl.cardStates.get("scoped-r-b2").lastFileSpecs, []);
});

test("test_buildStagedPackKey_clampsTurnAtLeastOne", async () => {
  assert.equal(ReadCardController.buildStagedPackKey("P2.9", "B3", 0), "P2.9::B3::1");
  assert.equal(ReadCardController.buildStagedPackKey("P2.9", "B3", -5), "P2.9::B3::1");
  assert.equal(ReadCardController.buildStagedPackKey("", "", null), "_standalone::_none::1");

  const seenReadReqs = [];
  const stagedSpecs = [];
  const store = new MemSessionStore();
  const ctrl = new ReadCardController({
    sessionStore: store,
    pathScope: "/app/chat_t1_clamp",
    sprintId: "P2.9",
    batchId: "B3",
    bridge: {
      async readFiles(opts) {
        seenReadReqs.push(opts);
        return {
          ok: true,
          status: 200,
          data: {
            packed: true,
            files: [{ rel_path: "AGENTS.md", exists: true, sha256_12: "3f75a81e3894" }],
            file_specs: [
              {
                name: "read_t0_e228ac.txt",
                rel_path: "tasks/data/.packs/read_t0_e228ac.txt",
                packed: true,
                bytes: 15000,
                lines: 301,
                sha256_12: "aa22bb33cc44",
                content: "# METACLAW READ SLICES PACK\n[WMC-FILE-PAD id=F1 file=read_t0_e228ac.txt: 1=3adfda]\n",
                file_pad: { file_id: "F1", file_name: "read_t0_e228ac.txt", slots: { "1": "3adfda" } },
              },
            ],
            formatted_reply: "### [READ] Results (packed into read_t0_e228ac.txt)",
          },
        };
      },
    },
    injector: {
      recordUploadedFile() {},
      recordAppliedHashes() {},
      async stageSpecsInComposer(specs, promptText) {
        stagedSpecs.push({ specs, promptText });
      },
    },
  });

  const rawRead = "[READ]\nAGENTS.md\n[/READ]";
  const turnZeroBlk = {
    blockId: "turn-zero-read",
    turnNumber: 0,
    rawText: rawRead,
    ...GemxConfig.inspectCapturePayload(rawRead),
  };
  assert.equal(ctrl.ensureCardState(turnZeroBlk).turnNumber, 1);

  const res = await ctrl.evaluateAutoRead(turnZeroBlk, null, { targetTurnNumber: 0 });
  assert.equal(res.ok, true);
  assert.equal(seenReadReqs[0].turnNumber, 1);
  assert.equal(seenReadReqs[0].chatScope, "/app/chat_t1_clamp");
  assert.equal(stagedSpecs[0].specs.length, 1);
  assert.equal(stagedSpecs[0].specs[0].name, "read_t1_e228ac.txt");
  assert.ok(stagedSpecs[0].promptText.includes("read_t1_e228ac.txt"));
  assert.equal(stagedSpecs[0].promptText.includes("read_t0_e228ac.txt"), false);

  assert.equal(ctrl.getStagedTurnSpecs(0).length, 1);
  assert.equal(ctrl.getStagedTurnSpecs(1)[0].name, "read_t1_e228ac.txt");
  assert.equal(ctrl.markStagedTurnSpecsCommitted(0), true);
  assert.equal(ctrl.getStagedTurnSpecs(1).length, 0);
});

test("test_setDraftAutoSend_stageVsSendLabels", async () => {
  const stagedPrompts = [];
  const relayedMessages = [];
  const ctrl = new ReadCardController({
    sessionStore: null,
    bridge: {
      async readFiles(opts) {
        return {
          ok: true,
          status: 200,
          data: {
            files: opts.files.map((f) => ({ rel_path: f, exists: true, sha256_12: "112233445566" })),
            formatted_reply: "### [READ] Stage-First Slice",
          },
        };
      },
    },
    injector: {
      async stageRetryPromptInComposer(txt) {
        stagedPrompts.push(txt);
      },
    },
    runtimeMessenger: async (msg) => {
      relayedMessages.push(msg);
      return { ok: true, sent: true };
    },
  });

  const rawRead = "[READ]\nAGENTS.md\n[/READ]";
  const block = {
    blockId: "rd-stage-first-1",
    turnNumber: 2,
    rawText: rawRead,
    ...GemxConfig.inspectCapturePayload(rawRead),
  };

  const st = ctrl.ensureCardState(block);
  assert.equal(st.draftAutoSend, false);
  assert.equal(st.primaryAction.label, "Read & Stage");
  assert.equal(st.primaryAction.dimmed, false);

  ctrl.setDraftAutoSend(block.blockId, true);
  assert.equal(st.draftAutoSend, true);
  assert.equal(st.primaryAction.label, "Read & Send");
  assert.equal(ctrl.ensureCardState(block).primaryAction.label, "Read & Send");

  const sendRes = await ctrl.runInteractiveRead(block);
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.sent, true);
  assert.equal(relayedMessages.length, 1);
  assert.equal(stagedPrompts.length, 0);
  assert.equal(st.primaryAction.label, "Re-read & Send");
  assert.equal(st.primaryAction.dimmed, true);

  ctrl.setDraftAutoSend(block.blockId, false);
  assert.equal(st.draftAutoSend, false);
  assert.equal(st.primaryAction.label, "Re-read & Stage");
  assert.equal(st.primaryAction.dimmed, true);

  const stageRes = await ctrl.runInteractiveRead(block);
  assert.equal(stageRes.ok, true);
  assert.equal(stageRes.sent, false);
  assert.equal(stagedPrompts.length, 1);
  assert.equal(relayedMessages.length, 1);
  assert.equal(st.status, "STAGED_MANUAL");
  assert.equal(st.primaryAction.label, "Re-read & Stage");
});

test("test_shouldAutoEvaluateBlock_yoloGuard", async () => {
  const relayed = [];
  const sprintCtrl = {
    yoloAutoStart: true,
    state: {
      status: "DISCOVERING",
      autonomyMode: "yolo",
      plan: null,
      seedManifest: { sprint_id: "sp-yolo-r", autonomy_mode: "yolo" },
    },
  };
  const ctrl = new ReadCardController({
    sessionStore: null,
    sprintController: sprintCtrl,
    bridge: {
      async readFiles() {
        return {
          ok: true,
          status: 200,
          data: {
            files: [{ rel_path: "AGENTS.md", exists: true, sha256_12: "abcdef112233" }],
            formatted_reply: "### [READ] YOLO Auto-Send Slice",
          },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, baseline: { userCount: 2, modelCount: 2 } };
    },
  });

  const rawRead = "[READ]\nAGENTS.md\n[/READ]";
  const block = {
    blockId: "rd-yolo-guard-1",
    turnNumber: 1,
    rawText: rawRead,
    ...GemxConfig.inspectCapturePayload(rawRead),
  };
  const turn = { turnNumber: 1, isStreaming: false, captureBlocks: [block] };

  assert.equal(
    ctrl.shouldAutoEvaluateBlock(turn, block, true, true, false),
    false,
    "Active YOLO seed must block standalone autoSend=false ReadCardController theft"
  );

  sprintCtrl.state.seedManifest = null;
  sprintCtrl.state.plan = { sprint_id: "sp-yolo-p", batches: [{ id: "B1" }] };
  sprintCtrl.state.status = "RUNNING";
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, block, true, true, false), false);

  sprintCtrl.state.plan = null;
  sprintCtrl.state.status = "IDLE";
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, block, true, true, false), true);

  const sendRes = await ctrl.evaluateAutoRead(block, { autoSend: true, gearTag: "[HIGH]" });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.sent, true);
  assert.equal(sendRes.autoSent, true);
  assert.deepEqual(sendRes.baseline, { userCount: 2, modelCount: 2 });
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].shouldSend, true);
  assert.equal(ctrl.ensureCardState(block).status, "SENT_AUTO");
});

test("test_runInteractiveRead_failOpen", async () => {
  const notices = [];
  let relayReply = { ok: true, sent: true, failOpenUnverified: true, pickerWarning: "Warning: [HIGH] picker unverified [pillText='4 Carbon', menuFound=false, activeSlot=1]" };
  const ctrl = new ReadCardController({
    sessionStore: null,
    bridge: { async readFiles() { return { ok: true, status: 200, data: { files: [{ rel_path: "AGENTS.md", exists: true }], formatted_reply: "### [READ] Slice" } }; } },
    runtimeMessenger: async () => relayReply,
  });
  const raw = "[READ]\nAGENTS.md\n[/READ]";
  const blk = { blockId: "rd-fo-1", turnNumber: 1, rawText: raw, ...GemxConfig.inspectCapturePayload(raw) };
  const okRes = await ctrl.runInteractiveRead(blk, { autoSend: true, gearTag: "[HIGH]" }, (m, isErr) => notices.push({ m, isErr }));
  assert.deepEqual([okRes.ok, okRes.sent, okRes.failOpenUnverified, ctrl.ensureCardState(blk).status], [true, true, true, "SENT_MANUAL"]);
  assert.deepEqual([notices.length, notices[0].isErr, notices[0].m.includes("activeSlot=1")], [1, false, true]);

  relayReply = { ok: false, sent: false, statusCode: "QUOTA_DOWNGRADED", quotaDowngraded: true, error: "Quota wall" };
  const qRes = await ctrl.runInteractiveRead(blk, { autoSend: true, gearTag: "[HIGH]" });
  assert.deepEqual([qRes.ok, qRes.sent, ctrl.ensureCardState(blk).status], [false, false, "ERROR"]);
});

test("test_evaluateAutoRead_filePadId", async () => {
  const seen = [];
  const mkCtrl = (compactionGuard) => new ReadCardController({
    sessionStore: null, compactionGuard,
    bridge: { async readFiles(opts) { seen.push(opts.file_pad_id); return { ok: true, status: 200, data: { files: [], formatted_reply: "### [READ] Ok" } }; } },
  });
  const blk = (id) => ({ blockId: id, turnNumber: 2, rawText: "[READ]\nAGENTS.md\n[/READ]", ...GemxConfig.inspectCapturePayload("[READ]\nAGENTS.md\n[/READ]") });
  await mkCtrl(null).evaluateAutoRead(blk("fp-1"));
  await mkCtrl({ nextFilePadId: () => "F3" }).evaluateAutoRead(blk("fp-2"));
  await mkCtrl({ getLedger: () => ({ nextFilePadId: () => "F4" }) }).evaluateAutoRead(blk("fp-3"));
  assert.deepEqual(seen, ["F1", "F3", "F4"]);
});
