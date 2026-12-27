import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { GemxHudView } from "../../../../lib/javascript/mxy/chatx/GemxHudView.js";
import { ReadCardController } from "../../../../lib/javascript/mxy/chatx/ReadCardController.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintRuntimeCoordinator } from "../../../../lib/javascript/mxy/chatx/SprintRuntimeCoordinator.js";
import { installPreSendThinkingGuard } from "../../../../ext/gemx_bootstrap.js";
import { makeDomNode } from "./GemxHudViewTestHarness.js";

test("test_handleCaptureApply_forwardsSprintUpdates", async () => {
  const docMock = {
      body: makeDomNode("body"), getElementById: () => null, createElement: (t) => makeDomNode(t)
  };
  let nextIngestMode = "ok";
  let nextQuarMode = "ok";
  let batchSeq = 1;
  const makeUpdate = (id) => ({
    op: "append",
    batches: [
      {
        id,
        title: `Appended ${id}`,
        gear: "MED",
        expected_files: [`chatx/lib/${id}.js`],
        run_tests: true,
        prompt: `Build ${id}`,
      },
    ],
  });

  const hud = new GemxHudView({
    doc: docMock,
    win: { location: { pathname: "/app/manual-sprint-upd" } },
    sessionStore: null,
    bridge: {
      async getStatus() {
        return { ok: true, data: { active_version: "1.12.7" } };
      },
      async listWorkspaceFiles() {
        return { ok: true, data: { files: [] } };
      },
      async ingestCapture(_raw, opts) {
        if (nextIngestMode === "409" && !opts.forceOverwrite) {
          return { ok: false, status: 409, data: { conflict: true, error: "Disk conflict" } };
        }
        const id = `B-ing-${batchSeq++}`;
        return {
            ok: true, status: 200, data: { counts: { FILE: 1, SPRINT_UPDATE: 1 },
            written_files: ["chatx/lib/A.js"], sprint_updates: [makeUpdate(id)],
            test_result: opts.runTests ? { ran: true, ok: true, projects: ["chatx"] } : null, }
        };
      },
      async applyQuarantine(opts) {
        if (nextQuarMode === "409" && !opts.forceOverwrite) {
          return { ok: false, status: 409, data: { conflict: true, error: "Conflict" } };
        }
        const id = `B-quar-${batchSeq++}`;
        return {
          ok: true,
          status: 200,
          data: {
            counts: { FILE: 1, SPRINT_UPDATE: 1 },
            written_files: ["chatx/lib/Q.js"],
            sprint_updates: [makeUpdate(id)],
          },
        };
      },
    },
  });
  hud.bridgeOnline = true;
  hud.sprintController.state.plan = {
    sprint_id: "sp-manual-upd",
    title: "Manual SPRINT_UPDATE Sync",
    target_projects: ["chatx"],
    batches: [
      { id: "B1", title: "Initial", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "Go" },
    ],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: [],
    updateHistory: [],
  };
  hud.sprintController.state.status = SprintController.STATUS.IDLE;

  const makeBlock = (blockId) => ({
    blockId,
    turnNumber: 2,
    isCaptureBlock: true,
    hasAttachBlock: false,
    rawText: "[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]",
  });

  // 1. Manual Apply via hodo (runTests: false)
  await hud._handleCaptureApply(makeBlock("blk-apply"), { runTests: false });
  // 2. Manual Apply & Test (runTests: true)
  await hud._handleCaptureApply(makeBlock("blk-apply-test"), { runTests: true });
  // 3. Manual Force Overwrite after 409
  nextIngestMode = "409";
  await hud._handleCaptureApply(makeBlock("blk-force"), { runTests: false });
  await hud._handleCaptureApply(makeBlock("blk-force"), { runTests: false, forceOverwrite: true });
  // 4. Manual Promote Quarantine
  await hud._handleQuarantinePromote(makeBlock("blk-promote"), { runTests: false });

  assert.deepEqual(
    hud.sprintController.state.plan.batches.map((b) => b.id),
    ["B1", "B-ing-1", "B-ing-2", "B-ing-3", "B-quar-4"]
  );
});

test("test_sleepMs_hiddenTabAndOpenSprintDrawer", async () => {
  const sleepMsgs = [];
  const docMock = {
    hidden: true,
    getElementById: () => null,
    createElement: (t) => makeDomNode(t),
  };

  const hud = new GemxHudView({
    doc: docMock,
    win: { location: { pathname: "/app/hud-2cr" } },
    sessionStore: null,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.SLEEP_MS) sleepMsgs.push(msg.ms);
      return { ok: true };
    },
  });
  hud.els = {
    rail: makeDomNode("div"),
    drawer: makeDomNode("div"),
    drawerTitle: makeDomNode("strong"),
    drawerBody: makeDomNode("div"),
    btnToc: makeDomNode("button"),
    btnKv: makeDomNode("button"),
    btnMin: makeDomNode("button"),
    autoAttachWrap: makeDomNode("span"),
    autoAttachSel: makeDomNode("select"),
  };

  assert.equal(hud.sprintController.readController, hud.readController);
  assert.equal(typeof hud.sprintController.onOpenSprintDrawer, "function");

  await hud._sleepMs(60);
  await hud._sleepMs(4);
  docMock.hidden = false;
  await hud._sleepMs(10);
  assert.deepEqual(sleepMsgs, [60]);

  hud.collapsed = true;
  hud.sprintController.onOpenSprintDrawer();
  assert.equal(hud.collapsed, false);
  assert.equal(hud.drawerMode, "sprint");
});

test("test_refreshFromDom_syncScopeAndEffortReset", async () => {
  const loc = { pathname: "/app" };
  const syncedScopes = { recovery: [], probe: [], read: [], attach: [] };
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: loc },
    sessionStore: null,
  });

  assert.ok(hud.readController instanceof ReadCardController);
  assert.ok(hud.runtimeCoordinator instanceof SprintRuntimeCoordinator);

  const wrapSync = (obj, bucket) => {
    const orig = obj.syncPathScope.bind(obj);
    obj.syncPathScope = (next) => {
      bucket.push(next);
      return orig(next);
    };
  };
  wrapSync(hud.recoveryTracker, syncedScopes.recovery);
  wrapSync(hud.probeController, syncedScopes.probe);
  wrapSync(hud.readController, syncedScopes.read);
  wrapSync(hud.attachController, syncedScopes.attach);

  loc.pathname = "/app/chat_spa_1";
  hud.refreshFromDom();
  assert.deepEqual(syncedScopes.recovery, ["/app/chat_spa_1"]);
  assert.deepEqual(syncedScopes.probe, ["/app/chat_spa_1"]);
  assert.deepEqual(syncedScopes.read, ["/app/chat_spa_1"]);
  assert.deepEqual(syncedScopes.attach, ["/app/chat_spa_1"]);

  // Verify PATCH and RFQ counts appear in _recordIngestedSuccess summary badge
  const blkPatchRfq = { blockId: "b-patch-rfq", hasAttachBlock: false };
  hud._recordIngestedSuccess(
    blkPatchRfq,
    {},
    { counts: { FILE: 1, PATCH: 2, RFQ: 1 } },
    "Applied"
  );
  assert.equal(
    hud.blockStates.get("b-patch-rfq").badgeText,
    "✅ Applied (1 FILE, 2 PATCH, 1 RFQ)"
  );

  // Verify installPreSendThinkingGuard invalidates lastVerifiedEffort when pathname changes
  const winListeners = {};
  const editorEl = {
    innerText: "[MED]\nTurn 1",
    closest: (sel) => (sel.includes(".ql-editor") ? editorEl : null),
  };
  const guardWin = {
    location: { pathname: "/app/chat_a" },
    addEventListener(type, fn) {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    },
  };
  const ensureCalls = [];
  const guard = installPreSendThinkingGuard({
    doc: {
      documentElement: { getAttribute: () => null },
      activeElement: editorEl,
      querySelector: () => editorEl,
      addEventListener() {},
    },
    win: guardWin,
    hud,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) ensureCalls.push(msg.targetLevel);
      return { ok: true, verified: true, statusCode: "VERIFIED" };
    },
  });

  guard.setVerifiedEffort("MED");
  assert.equal(guard.getLastVerifiedEffort(), "MED");

  // Switch chat URL -> cached effort invalidates to null and Enter intercepts to re-sync [MED]
  guardWin.location.pathname = "/app/chat_b";
  assert.equal(guard.getLastVerifiedEffort(), null);

  let prevented = false;
  for (const fn of winListeners.keydown || []) {
    fn({
      key: "Enter",
      code: "Enter",
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      preventDefault() { prevented = true; },
      stopImmediatePropagation() {},
    });
  }
  assert.equal(prevented, true);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(ensureCalls, ["MED"]);
});

test("test_pollBridgeStatus_scopedToastAndIssue", async () => {
  const ackCalls = [];
  const snapCalls = [];
  const issueCalls = [];
  let statusPayload = {
    active_version: 11,
    active_operation: null,
    last_test_run: {
      mtime: 1764001000,
      ok: false,
      acknowledged: false,
      failed_projects: ["tasks"],
      summary: "FAIL: 0/1 passed",
      origin_tab_id: 999,
      origin_session_id: "gemx:999",
      origin_chat_scope: "/app/other-tab",
    },
  };

  const bridgeMock = {
    tabId: 101,
    sessionId: "gemx:101",
    getChatScope: () => "/app/chat-101",
    async getStatus() {
      return { ok: true, status: 200, data: statusPayload };
    },
    async listWorkspaceFiles() {
      return { ok: true, status: 200, data: { files: [] } };
    },
    async ackTestRun(opts) {
      ackCalls.push(opts);
      statusPayload.last_test_run.acknowledged = true;
      return { ok: true, status: 200, data: { updated: true } };
    },
    async saveUiSnapshot(snap, opts) {
      snapCalls.push({ snap, opts });
      return {
        ok: true,
        status: 200,
        data: { rel_path: "tasks/data/ui_snapshots/ui_snapshot_test.json" },
      };
    },
    async reportIssue(opts) {
      issueCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          shorthand: "@issue:latest",
          rel_path: "tasks/data/issues/LATEST_ISSUE.txt",
        },
      };
    },
  };

  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/chat-101" } },
    bridge: bridgeMock,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_UI_SNAPSHOT) {
        return { ok: true, snapshot: { nodes: [{ tag: "button", label: "Mode" }] } };
      }
      if (msg.type === GemxConfig.MSG.CAPTURE_ISSUE_DIAGNOSTICS) {
        return {
          ok: true,
          pageState: "IDLE",
          uiSnapshot: { nodes: [{ tag: "div", label: "Composer" }] },
          flightEvents: [{ seq: 1, kind: "state_transition", from: "THINKING", to: "IDLE" }],
          accountIdentity: { verified: true, email: "wade@hq.example.com" },
        };
      }
      return { ok: true };
    },
  });

  hud.els = {
    rail: makeDomNode("div"),
    dot: makeDomNode("span"),
    band: makeDomNode("span"),
    turnLbl: makeDomNode("span"),
    btnTop: makeDomNode("button"),
    btnPrev: makeDomNode("button"),
    btnReply: makeDomNode("button"),
    btnNext: makeDomNode("button"),
    btnTriage: makeDomNode("button"),
    btnToc: makeDomNode("button"),
    btnKv: makeDomNode("button"),
    btnMin: makeDomNode("button"),
    quotaToast: makeDomNode("div"),
    quotaMsg: makeDomNode("span"),
    btnSendAnyway: makeDomNode("button"),
    btnStripAndSend: makeDomNode("button"),
    btnDismissQuota: makeDomNode("button"),
    testToast: makeDomNode("div"),
    testMsg: makeDomNode("span"),
    btnAttachTest: makeDomNode("button"),
    btnDismissTest: makeDomNode("button"),
    noticeToast: makeDomNode("div"),
    noticeMsg: makeDomNode("span"),
    btnDismissNotice: makeDomNode("button"),
    btnCloseDrawer: makeDomNode("button"),
    btnRefreshBridge: makeDomNode("button"),
  };
  hud.els.rail.appendChild(hud.els.btnMin);
  hud._bindHudEvents();
  assert.ok(hud.els.btnIssue, "Expected 1-click Issue rail button to mount");

  await hud.pollBridgeStatus(false);
  assert.equal(hud.els.testToast.classList.contains("visible"), false);

  statusPayload = {
    ...statusPayload,
    last_test_run: {
      mtime: 1764002000,
      ok: false,
      acknowledged: false,
      failed_projects: ["chatx"],
      summary: "FAIL: 0/1 passed",
      origin_tab_id: 101,
      origin_session_id: "gemx:101",
      origin_chat_scope: "/app/chat-101",
    },
  };
  await hud.pollBridgeStatus(false);
  assert.equal(hud.els.testToast.classList.contains("visible"), true);
  assert.match(hud.els.testMsg.textContent, /chatx/);

  hud.els.btnDismissTest.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hud.els.testToast.classList.contains("visible"), false);
  assert.equal(ackCalls.length, 1);
  assert.equal(ackCalls[0].mtime, 1764002000);

  const cbHost = makeDomNode("div");
  const preEl = makeDomNode("pre");
  cbHost.appendChild(preEl);
  const blockObj = {
    blockId: "b-live-op",
    turnNumber: 1,
    containerEl: cbHost,
    preEl,
    rawText: "[FILE:gemx/a.js]\nexport const a = 1;\n[/FILE:gemx/a.js]",
    isCaptureBlock: true,
    channels: ["FILE"],
    filePaths: ["gemx/a.js"],
    lineCount: 3,
    byteCount: 52,
    allTagsClosed: true,
  };
  hud.turns = [{ turnNumber: 1, isStreaming: false, captureBlocks: [blockObj] }];
  hud.blockStates.set("b-live-op", { busy: true, badgeText: "Applying…", badgeTone: "info" });

  statusPayload.active_operation = {
    route: "/ingest",
    phase: "testing",
    elapsed_ms: 3400,
  };
  await hud.pollBridgeStatus(false);
  assert.match(hud.blockStates.get("b-live-op").badgeText, /\/ingest · testing \(3\.4s\)/);
  assert.match(hud.els.dot.title, /testing \(3\.4s\)/);

  hud._recordIngestedSuccess(
    blockObj,
    hud.blockStates.get("b-live-op"),
    {
      counts: { FILE: 1 },
      test_result: { ran: true, ok: true, projects: ["chatx"] },
      timings_ms: {
        queued_ms: 18,
        validate_ms: 3,
        write_ms: 5,
        interface_inventory_ms: 7,
        bundle_ms: 11,
        test_ms: 420,
        total_ms: 464,
      },
    },
    "Applied"
  );
  const doneBadge = hud.blockStates.get("b-live-op").badgeText;
  assert.match(doneBadge, /✅ Applied \(1 FILE\) · Tests PASS \(chatx\) · ⏱ 464ms/);
  assert.match(doneBadge, /queue 18ms/);
  assert.match(doneBadge, /test 420ms/);

  const snapOut = await hud.triggerUiSnapshot("hotkey_test");
  assert.equal(snapOut.ok, true);
  assert.equal(snapCalls.length, 1);
  assert.equal(snapCalls[0].opts.reason, "hotkey_test");

  await hud.els.btnIssue.clickAsync();
  assert.equal(issueCalls.length, 1);
  assert.equal(issueCalls[0].extraContext.account_email, "wade@hq.example.com");
  assert.equal(issueCalls[0].flightEvents.length, 1);
});

test("test_navigateTurn_scrollAlignAndExpandText", () => {
  const turns = [
    { turnNumber: 1, responseEl: {} },
    { turnNumber: 2, responseEl: {} },
    { turnNumber: 3, responseEl: {} },
  ];

  assert.equal(GemxHudView.computeScrollTargetTurnIndex(turns, 2, "prev", true), 2);
  assert.equal(GemxHudView.computeScrollTargetTurnIndex(turns, 2, "prev", false), 1);
  assert.equal(GemxHudView.computeScrollTargetTurnIndex(turns, 0, "prev", false), 0);
  assert.equal(GemxHudView.computeScrollTargetTurnIndex(turns, 1, "next", false), 2);

  assert.equal(GemxHudView.computeReplyTargetTurnIndex(turns, 0, true), 0);
  assert.equal(GemxHudView.computeReplyTargetTurnIndex(turns, 0, false), 1);
  assert.equal(GemxHudView.computeReplyTargetTurnIndex(turns, 2, false), 2);

  let t1ExpandClicks = 0;
  let t2ExpandClicks = 0;
  let t3CollapseClicks = 0;
  const scrollDeltas = [];
  const winScrollTos = [];

  const makePromptEl = (topPx, bottomPx, btnAriaLabel, onBtnClick) => ({
    getBoundingClientRect: () => ({ top: topPx, bottom: bottomPx }),
    querySelectorAll: (sel) =>
      sel === 'button, [role="button"]'
        ? [
            {
              getAttribute: (k) => (k === "aria-label" ? btnAriaLabel : ""),
              closest: () => null,
              querySelectorAll: () => [],
              textContent: "",
              click: onBtnClick,
            },
          ]
        : [],
  });

  const hud = new GemxHudView({
    doc: { getElementById: () => null },
    win: {
      innerHeight: 900,
      scrollBy: ({ top }) => scrollDeltas.push(top),
      scrollTo: ({ top }) => winScrollTos.push(top),
    },
  });

  hud.turns = [
    {
      turnNumber: 1,
      userEl: makePromptEl(72, 300, "Expand text", () => t1ExpandClicks++),
      responseEl: { getBoundingClientRect: () => ({ top: 320, bottom: 700 }) },
    },
    {
      turnNumber: 2,
      userEl: makePromptEl(820, 1100, "Expand text", () => t2ExpandClicks++),
      responseEl: { getBoundingClientRect: () => ({ top: 1120, bottom: 1600 }) },
    },
    {
      turnNumber: 3,
      userEl: makePromptEl(1700, 1950, "Collapse text", () => t3CollapseClicks++),
      responseEl: { getBoundingClientRect: () => ({ top: 1960, bottom: 2400 }) },
    },
  ];
  hud.activeTurnIndex = 0;

  hud.navigateTurn("next");
  assert.equal(hud.activeTurnIndex, 1);
  assert.equal(t2ExpandClicks, 1);
  assert.equal(scrollDeltas.at(-1), 820 - 72);

  hud.turns[1].userEl.getBoundingClientRect = () => ({ top: 72, bottom: 360 });
  hud.navigateTurn("next");
  assert.equal(hud.activeTurnIndex, 2);
  assert.equal(t3CollapseClicks, 0);

  hud.scrollToChatTop();
  assert.equal(hud.activeTurnIndex, 0);
  assert.deepEqual(winScrollTos, [0]);

  hud.activeTurnIndex = 1;
  hud.turns[1].userEl.getBoundingClientRect = () => ({ top: -400, bottom: 250 });
  hud.navigateTurn("prev");
  assert.equal(hud.activeTurnIndex, 1);
  assert.equal(scrollDeltas.at(-1), -400 - 72);

  hud.turns[1].userEl.getBoundingClientRect = () => ({ top: 72, bottom: 350 });
  hud.navigateTurn("prev");
  assert.equal(hud.activeTurnIndex, 0);
  assert.equal(t1ExpandClicks, 1);

  hud.navigateTurn("replyTop");
  assert.equal(hud.activeTurnIndex, 0);
  assert.equal(scrollDeltas.at(-1), 320 - 72);

  hud.turns[0].responseEl.getBoundingClientRect = () => ({ top: 72, bottom: 500 });
  hud.navigateTurn("replyTop");
  assert.equal(hud.activeTurnIndex, 1);
});

test("test_mount_railOrderAnd422PrivilegedGate", async () => {
  const docMock = {
    body: makeDomNode("body"),
    getElementById: () => null,
    createElement: (tag) => makeDomNode(tag),
  };

  const ingestCalls = [];
  const appliedHashUpdates = [];
  let stagedRetryDraft = "";
  const hud = new GemxHudView({
    doc: docMock,
    win: { innerHeight: 900, location: { pathname: "/app/test" } },
    bridge: {
      async getStatus() {
        return { ok: true, data: { active_version: 11 } };
      },
      async listWorkspaceFiles() {
        return { ok: true, data: { files: [] } };
      },
      async ingestCapture(_raw, opts) {
        ingestCalls.push(opts);
        if (!opts.allowHighRisk) {
          return {
            ok: false,
            status: 422,
            data: {
              high_risk_blocked: true,
              error: "Security gate: touches control-plane file Makefile",
            },
          };
        }
        return {
          ok: true,
          status: 200,
          data: { counts: { FILE: 1 }, updated_sha12: { Makefile: "new_make_sha" } },
        };
      },
    },
    injector: {
      uploadedRegistry: new Map(),
      recordAppliedHashes(map) {
        appliedHashUpdates.push(map);
      },
      async stageRetryPromptInComposer(txt) {
        stagedRetryDraft = txt;
      },
    },
  });
  hud.bridgeOnline = true;

  const hostStub = makeDomNode("div");
  hostStub.attachShadow = () => {
    const sr = makeDomNode("shadow");
    sr.getElementById = (id) => ({
      addEventListener() {},
      classList: { remove() {}, toggle() {}, add() {} },
      style: {},
      id,
    });
    return sr;
  };
  const origCreate = docMock.createElement;
  let capturedRailHtml = "";
  docMock.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "div" && !hostStub._used) {
      hostStub._used = true;
      return hostStub;
    }
    return Object.defineProperty(el, "innerHTML", {
      set(v) {
        el._html = v;
        if (String(v).includes("gxRail")) capturedRailHtml = v;
        if (v === "") el.children = [];
      },
      get() {
        return el._html || "";
      },
    });
  };
  hud.mount();
  docMock.createElement = origCreate;

  const idxTop = capturedRailHtml.indexOf('id="gxBtnTop"');
  const idxPrev = capturedRailHtml.indexOf('id="gxBtnPrev"');
  const idxReply = capturedRailHtml.indexOf('id="gxBtnReply"');
  const idxNext = capturedRailHtml.indexOf('id="gxBtnNext"');
  const idxTriage = capturedRailHtml.indexOf('id="gxBtnTriage"');
  const idxToc = capturedRailHtml.indexOf('id="gxBtnToc"');
  const idxKv = capturedRailHtml.indexOf('id="gxBtnKv"');
  assert.ok(idxTop > 0 && idxTop < idxPrev);
  assert.ok(idxPrev < idxReply);
  assert.ok(idxReply < idxNext);
  assert.ok(idxNext < idxTriage);
  assert.ok(idxTriage < idxToc);
  assert.ok(idxToc < idxKv);
  assert.match(capturedRailHtml, /id="gxBtnTop"[^>]*>⤒<\/button>/);
  assert.match(capturedRailHtml, /id="gxBtnKv"[^>]*>KV<\/button>/);
  assert.match(capturedRailHtml, /id="gxQuotaToast"/);

  const pre1 = makeDomNode("pre");
  const cb1 = makeDomNode("code-block");
  cb1.appendChild(pre1);
  const resp1 = makeDomNode("model-response");
  resp1.appendChild(cb1);

  const pre2 = makeDomNode("pre");
  const cb2 = makeDomNode("code-block");
  cb2.appendChild(pre2);
  const resp2 = makeDomNode("model-response");
  resp2.appendChild(cb2);

  hud.turns = [
    {
      turnNumber: 1,
      isStreaming: false,
      responseEl: resp1,
      promptText: "Update Makefile",
      captureBlocks: [
        {
          blockId: "t1-b1",
          turnNumber: 1,
          containerEl: cb1,
          preEl: pre1,
          rawText: "[FILE:Makefile]\nall:\n[/FILE:Makefile]",
          lineCount: 10,
          byteCount: 80,
          isCaptureBlock: true,
          channels: ["FILE"],
          filePaths: ["Makefile"],
          hasIncompletePart: false,
          shouldRunTests: true,
          allTagsClosed: true,
        },
      ],
      failureVerdict: { isFailed: false },
    },
    {
      turnNumber: 2,
      isStreaming: false,
      responseEl: resp2,
      promptText: "Update TODO and explain architecture",
      preCodeProse: "Preserved pre-cutoff design rationale. Verified TODO DAG ordering, confirmed Makefile high-risk security gate handling, and documented recovery banner wiring across active turns.",
      captureBlocks: [
        {
          blockId: "t2-b1",
          turnNumber: 2,
          containerEl: cb2,
          preEl: pre2,
          rawText: "[TODO]\n- [ ] **[X-1]** item\n[/TODO]",
          lineCount: 5,
          byteCount: 40,
          isCaptureBlock: true,
          channels: ["TODO"],
          filePaths: [],
          hasIncompletePart: false,
          shouldRunTests: false,
          allTagsClosed: true,
        },
      ],
      failureVerdict: {
        isFailed: true,
        reasonCode: "EXPLICIT_ERROR",
        reasonLabel: 'Stream error ("An error occurred")',
        snapshot: {
          promptText: "Update TODO and explain architecture",
          preCodeProse: "Preserved pre-cutoff design rationale. Verified TODO DAG ordering, confirmed Makefile high-risk security gate handling, and documented recovery banner wiring across active turns.",
          thoughtSummary: "Checking DAG",
        },
      },
    },
  ];

  hud._decorateCaptureBlocks();
  hud._decorateAbortedTurns();

  const bar1 = cb1.querySelector('[data-gemx-bottom="t1-b1"]');
  const applyBtn = bar1.children[1].children[0];
  assert.equal(applyBtn.textContent, "⚡ Apply & Test");

  await applyBtn.clickAsync();
  assert.equal(ingestCalls.length, 1);
  assert.equal(ingestCalls[0].allowHighRisk, false);

  const bar1After422 = cb1.querySelector('[data-gemx-bottom="t1-b1"]');
  const confirmBtn = bar1After422.children[1].children.find(
    (n) => n.textContent === "🛡️ Confirm Privileged Apply"
  );
  await confirmBtn.clickAsync();
  assert.equal(ingestCalls.length, 2);
  assert.equal(ingestCalls[1].allowHighRisk, true);
  assert.deepEqual(appliedHashUpdates, [{ Makefile: "new_make_sha" }]);

  const recBanner = resp2.querySelector('[data-gemx-recovery="turn-2"]');
  const retryBtn = recBanner.children[1];
  await retryBtn.clickAsync();
  assert.match(stagedRetryDraft, /Preserved pre-cutoff design rationale/);
});
