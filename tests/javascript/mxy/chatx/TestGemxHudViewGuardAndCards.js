import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { GemxHudView } from "../../../../lib/javascript/mxy/chatx/GemxHudView.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { installPreSendThinkingGuard } from "../../../../ext/gemx_bootstrap.js";
import { makeDomNode, collectNodes } from "./GemxHudViewTestHarness.js";

test("test_installPreSendThinkingGuard_statuses", async () => {
  const docListeners = {}, winListeners = {};
  const editorEl = { innerText: "Plain conversational question with no gear tag", closest: (sel) => (sel.includes(".ql-editor") ? editorEl : null) };
  const switcherEl = { closest: (sel) => (sel.includes("bard-mode-switcher") ? switcherEl : null) };
  const docMock = {
    documentElement: { getAttribute: () => null }, activeElement: editorEl,
    querySelector: (sel) => (sel.includes("ql-editor") ? editorEl : null),
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
  };
  const winMock = {
    __WMC_GEMX_REPLAYING_SEND__: false,
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
  };
  const hud = new GemxHudView({ doc: { getElementById: () => null }, win: winMock });
  hud.els = {
    quotaToast: makeDomNode("div"), quotaMsg: makeDomNode("span"), btnSendAnyway: makeDomNode("button"),
    btnStripAndSend: makeDomNode("button"), noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span"),
  };
  let simulatedThinkingReply = { verified: true, statusCode: "VERIFIED", quotaDowngraded: false, activeSummary: "4 Carbon / Medium" };
  const ipcMessages = [];
  const guard = installPreSendThinkingGuard({
    doc: docMock, win: winMock, hud,
    runtimeMessenger: async (msg) => { ipcMessages.push(msg); return msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB ? simulatedThinkingReply : { ok: true }; },
  });
  const fireEnter = () => {
    let prevented = false, stopped = false;
    const evt = { key: "Enter", code: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } };
    for (const fn of winListeners.keydown || []) fn(evt);
    return { prevented, stopped };
  };

  // 1. [NONE] passes straight through
  assert.deepEqual([fireEnter().prevented, ipcMessages.length], [false, 0]);

  // 2. [MED] syncs and submits, and subsequent [MED] re-verifies live mode switcher
  editorEl.innerText = "[MED]\nExecute Batch 1";
  const rMed = fireEnter();
  assert.deepEqual([rMed.prevented, rMed.stopped], [true, true]);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([ipcMessages.length, guard.getLastVerifiedEffort()], [2, "MED"]);
  ipcMessages.length = 0;
  assert.equal(fireEnter().prevented, true);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([ipcMessages.length, ipcMessages[0].type], [2, GemxConfig.MSG.ENSURE_THINKING_IN_TAB]);
  for (const fn of docListeners.click || []) fn({ isTrusted: true, target: switcherEl });
  assert.equal(guard.getLastVerifiedEffort(), null);

  // 3. QUOTA_DOWNGRADED shows quota-downgraded toast and supports Strip Gear & Send
  ipcMessages.length = 0;
  simulatedThinkingReply = { verified: false, statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED, quotaDowngraded: true, activeSummary: "2.5 Flash-Lite / Low", logMsg: "5-hour quota wall active" };
  editorEl.innerText = "[HIGH]\nRun red-team audit";
  assert.equal(fireEnter().prevented, true);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([hud.els.quotaToast.classList.contains("visible"), hud.els.quotaToast.classList.contains("warn"), hud.pendingQuotaOverride.quotaDowngraded], [true, false, true]);
  assert.match(hud.els.quotaMsg.textContent, /quota-downgraded/i);
  await hud.triggerQuotaStripAndSend();
  assert.deepEqual([ipcMessages[1].stripGearTag, hud.els.quotaToast.classList.contains("visible")], [true, false]);

  // 4a. UNVERIFIED_PICKER_UI holds unsent in quotaToast even when model pill is mounted
  ipcMessages.length = 0;
  simulatedThinkingReply = { verified: false, statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, quotaDowngraded: false, activeSummary: "4 Carbon", pillText: "4 Carbon", pillMounted: true, menuFound: false, activeSlot: "1", logMsg: "Picker popover layout unrecognized" };
  editorEl.innerText = "[HIGH]\nRun architecture review";
  fireEnter();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([hud.els.quotaToast.classList.contains("visible"), hud.els.quotaToast.classList.contains("warn"), hud.pendingQuotaOverride.statusCode, ipcMessages.length], [true, true, GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, 1]);
  assert.match(hud.els.quotaMsg.textContent, /picker unverified/i);

  // 4b. UNVERIFIED_PICKER_UI without a mounted pill also holds unsent on bare [HIGH] prompts
  ipcMessages.length = 0;
  simulatedThinkingReply = { verified: false, statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, quotaDowngraded: false, pillMounted: false, activeSummary: "", logMsg: "Picker popover layout unrecognized" };
  fireEnter();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([hud.els.quotaToast.classList.contains("visible"), hud.els.quotaToast.classList.contains("warn"), ipcMessages.length], [true, true, 1]);
  assert.match(hud.els.quotaMsg.textContent, /picker unverified/i);

  // 4c. Explicit /model switch with UNVERIFIED_PICKER_UI holds on non-quota override toast + Send Anyway
  ipcMessages.length = 0;
  editorEl.innerText = "/neon high\nSwitch model family";
  fireEnter();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([hud.els.quotaToast.classList.contains("visible"), hud.els.quotaToast.classList.contains("warn"), hud.pendingQuotaOverride.statusCode, hud.pendingQuotaOverride.quotaDowngraded], [true, true, GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, false]);
  assert.match(hud.els.quotaMsg.textContent, /picker unverified/i);
  assert.equal(/quota/i.test(hud.els.quotaMsg.textContent), false);
  await hud.triggerQuotaSendAnyway();
  assert.deepEqual([ipcMessages[1].type, ipcMessages[1].stripGearTag, hud.els.quotaToast.classList.contains("visible")], [GemxConfig.MSG.TRIGGER_SEND_IN_TAB, false, false]);

  // 5. EDITOR_BUSY shows transient busy notice WITHOUT latching quota override toast
  ipcMessages.length = 0;
  simulatedThinkingReply = { verified: false, statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY, quotaDowngraded: false, pageState: "THINKING", activeSummary: "4 Carbon", logMsg: "Cannot adjust thinking picker while Gemini page state is THINKING." };
  editorEl.innerText = "[MED]\nFollow-up while busy";
  fireEnter();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([hud.els.quotaToast.classList.contains("visible"), hud.pendingQuotaOverride, hud.els.noticeToast.classList.contains("visible"), hud.els.noticeToast.classList.contains("info")], [false, null, true, true]);
  assert.match(hud.els.noticeMsg.textContent, /THINKING/);
});

test("test_seedSprintState_toastAutoHideAndStage0", async () => {
  const hud = new GemxHudView({
    doc: { getElementById: () => null },
    win: { innerHeight: 900, location: { pathname: "/app/auto-hide-test" } },
    sessionStore: null,
  });
  hud.els = {
    quotaToast: makeDomNode("div"),
    quotaMsg: makeDomNode("span"),
    btnSendAnyway: makeDomNode("button"),
    btnStripAndSend: makeDomNode("button"),
    noticeToast: makeDomNode("div"),
    noticeMsg: makeDomNode("span"),
    band: makeDomNode("span"),
    turnLbl: makeDomNode("span"),
  };

  hud.showQuotaOverrideToast({
    gear: "HIGH",
    statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
    quotaDowngraded: false,
    activeSummary: "4 Carbon",
    onSendAnyway: async () => {},
  });
  assert.equal(hud.els.quotaToast.classList.contains("visible"), true);
  assert.ok(hud.pendingQuotaOverride);

  hud.turns = [
    {
      turnNumber: 1,
      isStreaming: false,
      thinking: { present: true, isThinkingActive: false },
      captureBlocks: [],
      failureVerdict: { isFailed: false },
    },
  ];
  hud.refreshFromDom();
  assert.equal(hud.els.quotaToast.classList.contains("visible"), true);

  hud.turns = [
    {
      turnNumber: 2,
      isStreaming: false,
      thinking: { present: true, isThinkingActive: true },
      captureBlocks: [],
      failureVerdict: { isFailed: false },
    },
  ];
  hud.refreshFromDom();
  assert.equal(hud.els.quotaToast.classList.contains("visible"), false);
  assert.equal(hud.pendingQuotaOverride, null);

  hud.showQuotaOverrideToast({
    gear: "MED",
    statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED,
    quotaDowngraded: true,
    activeSummary: "2.5 Flash-Lite",
    onSendAnyway: async () => {},
  });
  assert.equal(hud.els.quotaToast.classList.contains("visible"), true);

  hud.turns = [
    {
      turnNumber: 3,
      isStreaming: true,
      thinking: { present: false, isThinkingActive: false },
      captureBlocks: [],
      failureVerdict: { isFailed: false },
    },
  ];
  hud.refreshFromDom();
  assert.equal(hud.els.quotaToast.classList.contains("visible"), false);
  assert.equal(hud.pendingQuotaOverride, null);

  hud.turns = [];
  const discoverySeedCalls = [];
  const handoffPlanCalls = [];
  hud.sprintController.seedDiscoveryFromLaunch = async (payload) => {
    discoverySeedCalls.push(payload);
    return true;
  };
  hud.sprintController.seedStateFromHandoff = async (payload) => {
    handoffPlanCalls.push(payload);
    return true;
  };

  await hud.seedSprintState({
    seedManifest: {
      sprint_id: "seed-routed-01",
      title: "Seed Routed",
      target_projects: ["chatx"],
      gear: "HIGH",
      prompt: "Plan.",
    },
    sent: false,
    statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
    quotaDowngraded: false,
    activeSummary: "4 Carbon",
    logMsg: "Picker item missing",
  });

  assert.equal(discoverySeedCalls.length, 1);
  assert.equal(handoffPlanCalls.length, 0);
  assert.equal(hud.els.quotaToast.classList.contains("visible"), true);
  assert.equal(hud.els.quotaToast.classList.contains("warn"), true);
  assert.match(hud.els.quotaMsg.textContent, /picker unverified/i);

  hud.hideQuotaOverrideToast();
  await hud.seedSprintState({
    seedManifest: {
      sprint_id: "seed-routed-busy",
      title: "Seed Busy",
      target_projects: ["chatx"],
      gear: "HIGH",
      prompt: "Plan.",
    },
    sent: false,
    statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY,
    pageState: "UPLOADING",
    quotaDowngraded: false,
  });
  assert.equal(discoverySeedCalls.length, 2);
  assert.equal(hud.els.quotaToast.classList.contains("visible"), false);
  assert.equal(hud.pendingQuotaOverride, null);
  assert.equal(hud.els.noticeToast.classList.contains("visible"), true);
  assert.match(hud.els.noticeMsg.textContent, /UPLOADING/);
});

test("test_flow_sprintPlanCardsProbeAnd422Resume", async () => {
  const docMock = {
    body: makeDomNode("body"),
    getElementById: () => null,
    createElement: (tag) => makeDomNode(tag),
  };

  const winListeners = {};
  const winMock = {
    innerHeight: 900,
    location: { pathname: "/u/1/app/sprint-hud" },
    addEventListener(type, fn) {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    },
  };

  let standaloneAutoProbeCalls = 0;
  let standaloneAutoAttachCalls = 0;
  let manualResolvedCalls = 0;
  let probeCompletedCalls = 0;
  const relayCalls = [];

  const hud = new GemxHudView({
    doc: docMock,
    win: winMock,
    sessionStore: null,
    autoAttachMode: "send",
    bridge: {
      async getStatus() {
        return { ok: true, data: { active_version: 11 } };
      },
      async listWorkspaceFiles() {
        return { ok: true, data: { files: [] } };
      },
      async ingestCapture(_raw, opts) {
        assert.deepEqual(opts.authorizedControlPlaneFiles, ["chatx/package.json"]);
        return {
          ok: true,
          status: 200,
          data: {
            counts: { FILE: 1, SPRINT_UPDATE: 1 },
            written_files: ["Makefile"],
            updated_sha12: { Makefile: "mk_sha_99" },
          },
        };
      },
      async runProbe(_raw, opts) {
        return {
          ok: true,
          status: 200,
          data: {
            sandbox_mode: "macos-seatbelt-ro",
            results: [{ index: 1, kind: "CMD", returncode: 0, duration_ms: 5 }],
            formatted_reply: `${opts.gearTag}\n### \`[PROBE]\` Execution Results`,
          },
        };
      },
    },
    injector: {
      uploadedRegistry: new Map(),
      workspaceFiles: [],
      recordAppliedHashes() {},
      syncSessionScopeIfChanged() {},
    },
    runtimeMessenger: async (msg) => {
      relayCalls.push(msg);
      return { ok: true, sent: true };
    },
  });
  hud.bridgeOnline = true;
  hud.els = {
    drawer: makeDomNode("div"),
    drawerTitle: makeDomNode("strong"),
    drawerBody: makeDomNode("div"),
    btnToc: makeDomNode("button"),
    btnKv: makeDomNode("button"),
    autoAttachWrap: makeDomNode("span"),
    autoAttachSel: makeDomNode("select"),
    noticeToast: makeDomNode("div"),
    noticeMsg: makeDomNode("span"),
    band: makeDomNode("span"),
    turnLbl: makeDomNode("span"),
  };

  hud.probeController.evaluateAutoProbe = async () => {
    standaloneAutoProbeCalls++;
    return { autoStaged: true };
  };
  hud.attachController.evaluateAutoAttach = async () => {
    standaloneAutoAttachCalls++;
    return { ok: true };
  };

  hud.sprintController.notifyManualBlockResolved = async (_blk, data) => {
    manualResolvedCalls++;
    assert.deepEqual(data.written_files, ["Makefile"]);
    hud.sprintController.state.status = SprintController.STATUS.COMPLETED;
    return true;
  };
  hud.sprintController.notifyProbeCompleted = async (ev) => {
    probeCompletedCalls++;
    assert.equal(ev.sent, true);
    hud.sprintController.state.status = SprintController.STATUS.STREAMING;
    return true;
  };

  const sprintRaw =
    "[SPRINT]\n" +
    JSON.stringify({
      sprint_id: "hud-s1",
      title: "HUD Sprint",
      target_projects: ["chatx"],
      batches: [
        {
          id: "1A",
          title: "Pkg",
          gear: "MED",
          expected_files: ["chatx/package.json"],
          run_tests: true,
          prompt: "Update pkg.",
        },
      ],
    }) +
    "\n[/SPRINT]";
  const sprintMeta = GemxConfig.inspectCapturePayload(sprintRaw);
  const cbSprint = makeDomNode("code-block");
  const preSprint = makeDomNode("pre");
  cbSprint.appendChild(preSprint);
  const respSprint = makeDomNode("model-response");
  respSprint.appendChild(cbSprint);

  hud.sprintController.state.plan = {
    sprint_id: "hud-s1",
    title: "HUD Sprint",
    target_projects: ["chatx"],
    batches: [
      { id: "1A", title: "Pkg", gear: "MED", expected_files: ["chatx/package.json"], prompt: "Go" },
    ],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: ["chatx/package.json"],
    updateHistory: [],
  };
  hud.sprintController.state.status = SprintController.STATUS.PAUSED_PROBE_GATE;

  const probeRaw = '[PROBE]\ncmd: python3 -c "print(1)"\n[/PROBE]';
  const probeMeta = GemxConfig.inspectCapturePayload(probeRaw);
  const cbProbe = makeDomNode("code-block");
  const preProbe = makeDomNode("pre");
  cbProbe.appendChild(preProbe);

  const attachRaw =
    '[ATTACH]\n{"target":"new","gear":"MED","auto_send":true,"files":["AGENTS.md"],"prompt":"[MED] Go"}\n[/ATTACH]';
  const attachMeta = GemxConfig.inspectCapturePayload(attachRaw);
  const cbAttach = makeDomNode("code-block");
  const preAttach = makeDomNode("pre");
  cbAttach.appendChild(preAttach);

  const respTurn2 = makeDomNode("model-response");
  respTurn2.appendChild(cbProbe);
  respTurn2.appendChild(cbAttach);

  hud.turns = [
    {
      turnNumber: 1,
      isStreaming: false,
      responseEl: respSprint,
      promptText: "[HIGH] Plan",
      promptGear: "HIGH",
      promptPreview: "[HIGH] Plan",
      attachedChips: [],
      thinking: { thoughtTokens: 100 },
      visibleOutputTokens: 200,
      outputCeilingPct: 1,
      captureBlocks: [
        {
          blockId: "t1-sprint",
          turnNumber: 1,
          containerEl: cbSprint,
          preEl: preSprint,
          rawText: sprintRaw,
          lineCount: 12,
          byteCount: sprintRaw.length,
          ...sprintMeta,
        },
      ],
      failureVerdict: { isFailed: false },
    },
    {
      turnNumber: 2,
      isStreaming: false,
      responseEl: respTurn2,
      promptText: "[HIGH] Triage",
      promptGear: "HIGH",
      promptPreview: "[HIGH] Triage",
      attachedChips: [],
      thinking: { thoughtTokens: 100 },
      visibleOutputTokens: 200,
      outputCeilingPct: 1,
      captureBlocks: [
        {
          blockId: "t2-probe",
          turnNumber: 2,
          containerEl: cbProbe,
          preEl: preProbe,
          rawText: probeRaw,
          lineCount: 4,
          byteCount: probeRaw.length,
          ...probeMeta,
        },
        {
          blockId: "t2-attach",
          turnNumber: 2,
          containerEl: cbAttach,
          preEl: preAttach,
          rawText: attachRaw,
          lineCount: 4,
          byteCount: attachRaw.length,
          ...attachMeta,
        },
      ],
      failureVerdict: { isFailed: false },
    },
  ];

  hud.refreshFromDom();

  assert.equal(standaloneAutoProbeCalls, 0);
  assert.equal(standaloneAutoAttachCalls, 0);

  assert.ok(cbSprint.querySelector('[data-gemx-sprint="t1-sprint"]'));
  const sprintBarBtns = cbSprint
    .querySelector('[data-gemx-bottom="t1-sprint"]')
    .children[1].children.map((b) => b.textContent);
  assert.equal(sprintBarBtns.some((t) => t.includes("Apply")), false);

  const probeBar = cbProbe.querySelector('[data-gemx-bottom="t2-probe"]');
  const probeAutoChk = probeBar.children[1].querySelector('[data-probe-autosend="t2-probe"]');
  assert.equal(Boolean(probeAutoChk && probeAutoChk.checked), true);
  const runAndSendBtn = probeBar.children[1].children.find(
    (b) => b.textContent === "Run & Send"
  );
  assert.ok(runAndSendBtn);
  await runAndSendBtn.clickAsync();
  assert.equal(probeCompletedCalls, 1);
  assert.equal(relayCalls.at(-1).type, GemxConfig.MSG.STAGE_AND_SEND_IN_TAB);

  assert.equal(hud.sprintController.state.status, SprintController.STATUS.STREAMING);
  const pausedByUser = hud.notifyManualUserSend();
  assert.equal(pausedByUser, true);
  assert.equal(hud.sprintController.state.status, SprintController.STATUS.PAUSED);

  hud.sprintController.state.status = SprintController.STATUS.PAUSED_HIGH_RISK;
  const updFileRaw = [
    "[SPRINT_UPDATE]",
    '{"op":"append","batches":[{"id":"1B","title":"Docs","gear":"LOW","expected_files":["chatx/docs/ROADMAP.md"],"prompt":"Docs"}]}',
    "[/SPRINT_UPDATE]",
    "[FILE:Makefile]\nall:\n[/FILE:Makefile]",
  ].join("\n");
  const updFileMeta = GemxConfig.inspectCapturePayload(updFileRaw);
  const cb422 = makeDomNode("code-block");
  const pre422 = makeDomNode("pre");
  cb422.appendChild(pre422);
  const resp3 = makeDomNode("model-response");
  resp3.appendChild(cb422);

  hud.blockStates.set("t3-422", {
    highRiskBlocked: true,
    pendingSource: "ingest",
    badgeText: "Paused on 422",
    badgeTone: "err",
  });
  hud.turns.push({
    turnNumber: 3,
    isStreaming: false,
    responseEl: resp3,
    promptText: "[MED] Step",
    promptGear: "MED",
    promptPreview: "[MED] Step",
    attachedChips: [],
    thinking: { thoughtTokens: 50 },
    visibleOutputTokens: 100,
    outputCeilingPct: 1,
    captureBlocks: [
      {
        blockId: "t3-422",
        turnNumber: 3,
        containerEl: cb422,
        preEl: pre422,
        rawText: updFileRaw,
        lineCount: 8,
        byteCount: updFileRaw.length,
        ...updFileMeta,
      },
    ],
    failureVerdict: { isFailed: false },
  });

  hud._decorateCaptureBlocks();
  assert.ok(cb422.querySelector('[data-gemx-sprint-update="t3-422"]'));

  const bar422 = cb422.querySelector('[data-gemx-bottom="t3-422"]');
  const confirm422Btn = bar422.children[1].children.find(
    (b) => b.textContent === "🛡️ Confirm Privileged Apply"
  );
  assert.ok(confirm422Btn);
  await confirm422Btn.clickAsync();
  assert.equal(manualResolvedCalls, 1);

  const editorStub = { closest: () => null };
  installPreSendThinkingGuard({
    doc: {
      documentElement: { getAttribute: () => null },
      activeElement: editorStub,
      addEventListener() {},
    },
    win: winMock,
    hud,
    runtimeMessenger: async () => ({ ok: true }),
  });

  for (const fn of winListeners.keydown || []) {
    fn({
      key: "s",
      code: "KeyS",
      altKey: true,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault() {},
    });
  }
  assert.equal(hud.drawerMode, "sprint");
  assert.equal(hud.els.drawerTitle.textContent, "HUD Sprint (COMPLETED)");

  hud.toggleDrawer("toc");
  const tocText = collectNodes(hud.els.drawerBody, (n) => Boolean(n.textContent))
    .map((n) => n.textContent)
    .join(" ");
  assert.match(tocText, /🏁Sprint/);
});

test("test_decorateCaptureBlocks_skipAndBadges", async () => {
  const docMock = { body: makeDomNode("body"), getElementById: () => null, createElement: (tag) => makeDomNode(tag) };
  let nextIngestStatus = 200;
  const hud = new GemxHudView({
    doc: docMock,
    win: { innerHeight: 900, location: { pathname: "/app/skip-bars-chat" } },
    sessionStore: null,
    bridge: {
      async getStatus() { return { ok: true, data: { active_version: 11 } }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
      async ingestCapture() {
        if (nextIngestStatus === 409) return { ok: false, status: 409, data: { conflict: true, error: "409 conflict" } };
        return { ok: true, status: 200, data: { counts: { FILE: 1 }, written_files: ["chatx/lib/A.js"], updated_sha12: { "chatx/lib/A.js": "111122223333" } } };
      },
    },
    injector: { uploadedRegistry: new Map(), workspaceFiles: [], recordAppliedHashes() {}, syncSessionScopeIfChanged() {} },
    runtimeMessenger: async () => ({ ok: true }),
  });
  hud.bridgeOnline = true;
  hud.els = { noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span"), band: makeDomNode("span"), turnLbl: makeDomNode("span") };

  const fileRaw = "[FILE:chatx/lib/A.js]\nexport const a = 1;\n[/FILE:chatx/lib/A.js]";
  const execRaw = "[EXEC]\necho smoke\n[/EXEC]";
  const cbFile = makeDomNode("code-block"), preFile = makeDomNode("pre");
  cbFile.appendChild(preFile);
  const cbExec = makeDomNode("code-block"), preExec = makeDomNode("pre");
  cbExec.appendChild(preExec);
  const resp = makeDomNode("model-response");
  resp.appendChild(cbFile);
  resp.appendChild(cbExec);

  hud.turns = [{
    turnNumber: 1, isStreaming: false, responseEl: resp, promptText: "[HIGH] Build A", promptGear: "HIGH",
    promptPreview: "[HIGH] Build A", attachedChips: [], thinking: { thoughtTokens: 10 }, visibleOutputTokens: 40,
    outputCeilingPct: 1, failureVerdict: { isFailed: false },
    captureBlocks: [
      { blockId: "t1-file", turnNumber: 1, containerEl: cbFile, preEl: preFile, rawText: fileRaw, lineCount: 3, byteCount: fileRaw.length, ...GemxConfig.inspectCapturePayload(fileRaw) },
      { blockId: "t1-exec", turnNumber: 1, containerEl: cbExec, preEl: preExec, rawText: execRaw, lineCount: 3, byteCount: execRaw.length, ...GemxConfig.inspectCapturePayload(execRaw) },
    ],
  }];

  hud._decorateCaptureBlocks();
  const fileBar = cbFile.querySelector('[data-gemx-bottom="t1-file"]');
  const execBar = cbExec.querySelector('[data-gemx-bottom="t1-exec"]');
  assert.ok(fileBar.querySelector('[data-block-disposition="PENDING"]'));
  assert.ok(execBar.querySelector('[data-block-disposition="PENDING"]'));

  execBar.querySelector('[data-block-skip-btn="t1-exec"]').click();
  assert.ok(execBar.querySelector('[data-block-disposition="SKIPPED"]'));
  assert.equal(execBar.querySelector('[data-block-skip-btn="t1-exec"]').textContent, "↩ Unskip");
  execBar.querySelector('[data-block-skip-btn="t1-exec"]').click();
  assert.ok(execBar.querySelector('[data-block-disposition="PENDING"]'));
  execBar.querySelector('[data-block-skip-btn="t1-exec"]').click();

  nextIngestStatus = 409;
  await hud._handleCaptureApply(hud.turns[0].captureBlocks[0], { runTests: false });
  assert.ok(fileBar.querySelector('[data-block-disposition="FAILED"]'));

  nextIngestStatus = 200;
  await hud._handleCaptureApply(hud.turns[0].captureBlocks[0], { runTests: false });
  assert.ok(fileBar.querySelector('[data-block-disposition="APPLIED"]'));

  const stamped = hud.dispositionTracker.stampOutboundPrompt("[HIGH]\nProceed", { turns: hud.turns, turnIndex: 2, inferCtx: hud });
  assert.equal(stamped.stamped, true);
  assert.ok(stamped.byteLength <= 400);
  assert.match(stamped.receiptLine, /T1#1=APPLIED\(FILE\)/);
  assert.match(stamped.receiptLine, /T1#2=SKIPPED\(EXEC\)/);
});
