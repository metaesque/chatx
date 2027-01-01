import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { GemxHudView } from "../../../../lib/javascript/mxy/chatx/GemxHudView.js";
import { KvCacheLedger } from "../../../../lib/javascript/mxy/chatx/KvCacheLedger.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { makeDomNode, collectNodes } from "./GemxHudViewTestHarness.js";

test("test_flow_quarantinePanelPromoteAnd422Gate", async () => {
  const docMock = {
    body: makeDomNode("body"),
    getElementById: () => null,
    createElement: (tag) => makeDomNode(tag),
  };

  const promoteCalls = [];
  const appliedShaUpdates = [];
  const hud = new GemxHudView({
    doc: docMock,
    win: { innerHeight: 900, location: { pathname: "/app/quarantine-test" } },
    bridge: {
      async getStatus() {
        return { ok: true, data: { active_version: 11 } };
      },
      async listWorkspaceFiles() {
        return { ok: true, data: { files: [] } };
      },
      async ingestCapture() {
        return {
          ok: false,
          status: 400,
          data: {
            quarantined: true,
            quarantine: {
              files_dir: "tasks/data/.quarantine/files",
              errors_path: "tasks/data/.quarantine/ERRORS.txt",
              file_count: 3,
              error_count: 2,
            },
            errors: [
              {
                jump_path: "tasks/data/.quarantine/files/hcip/data/mail/rfq_config.json",
                line: 46,
                message: "JSON syntax error: Expecting ',' delimiter",
              },
              {
                jump_path: "tasks/data/.quarantine/files/mail/lib/python/mxy/mail/Catalog.py",
                line: 12,
                message: "Python syntax error: invalid syntax",
              },
            ],
          },
        };
      },
      async applyQuarantine(opts) {
        promoteCalls.push(opts);
        if (!opts.allowHighRisk) {
          return {
            ok: false,
            status: 422,
            data: {
              high_risk_blocked: true,
              error: "Security gate paused quarantine promotion: Makefile",
            },
          };
        }
        return {
          ok: true,
          status: 200,
          data: {
            counts: { FILE: 3 },
            updated_sha12: { "hcip/data/mail/rfq_config.json": "fixed_sha123" },
            test_result: { ran: true, ok: true, projects: ["mail"] },
          },
        };
      },
    },
    injector: {
      uploadedRegistry: new Map(),
      recordAppliedHashes(map) {
        appliedShaUpdates.push(map);
      },
    },
  });
  hud.bridgeOnline = true;

  const pre = makeDomNode("pre");
  const cb = makeDomNode("code-block");
  cb.appendChild(pre);
  const resp = makeDomNode("model-response");
  resp.appendChild(cb);

  hud.turns = [
    {
      turnNumber: 1,
      isStreaming: false,
      responseEl: resp,
      promptText: "Emit batch",
      captureBlocks: [
        {
          blockId: "t1-quar-1",
          turnNumber: 1,
          containerEl: cb,
          preEl: pre,
          rawText:
            "[FILE:mail/lib/python/mxy/mail/Catalog.py]\nx=\n[/FILE:mail/lib/python/mxy/mail/Catalog.py]",
          lineCount: 8,
          byteCount: 120,
          isCaptureBlock: true,
          channels: ["FILE"],
          filePaths: ["mail/lib/python/mxy/mail/Catalog.py"],
          hasIncompletePart: false,
          shouldRunTests: true,
          allTagsClosed: true,
        },
      ],
      failureVerdict: { isFailed: false },
    },
  ];

  hud._decorateCaptureBlocks();
  const barInit = cb.querySelector('[data-gemx-bottom="t1-quar-1"]');
  const applyBtn = barInit.children[1].children[0];
  await applyBtn.clickAsync();

  const quarPanel = cb.querySelector('[data-gemx-quarantine="t1-quar-1"]');
  assert.ok(quarPanel);
  const codeNodes = collectNodes(quarPanel, (n) => n.tagName === "CODE");
  assert.equal(codeNodes.length, 2);
  assert.match(codeNodes[0].textContent, /rfq_config\.json \(line 46\)/);
  assert.match(codeNodes[1].textContent, /Catalog\.py \(line 12\)/);

  const barAfterFail = cb.querySelector('[data-gemx-bottom="t1-quar-1"]');
  const promoteBtn = barAfterFail.children[1].children.find(
    (b) => b.textContent === "🔧 Promote & Test"
  );
  assert.ok(promoteBtn);

  await promoteBtn.clickAsync();
  assert.equal(promoteCalls.length, 1);
  assert.equal(promoteCalls[0].runTests, true);
  assert.equal(promoteCalls[0].allowHighRisk, false);

  const barAfter422 = cb.querySelector('[data-gemx-bottom="t1-quar-1"]');
  const confirmBtn = barAfter422.children[1].children.find(
    (n) => n.textContent === "🛡️ Confirm Privileged Apply"
  );
  assert.ok(confirmBtn);
  await confirmBtn.clickAsync();

  assert.equal(promoteCalls.length, 2);
  assert.equal(promoteCalls[1].allowHighRisk, true);
  assert.deepEqual(appliedShaUpdates, [{ "hcip/data/mail/rfq_config.json": "fixed_sha123" }]);
  assert.equal(hud.turns.length, 1);
  assert.equal(cb.querySelector('[data-gemx-quarantine="t1-quar-1"]'), null);

  const barFinal = cb.querySelector('[data-gemx-bottom="t1-quar-1"]');
  const finalTexts = barFinal.children[1].children.map((n) => n.textContent);
  assert.ok(
    finalTexts.some((t) => t.includes("✅ Promoted Quarantine (3 FILE) · Tests PASS (mail)"))
  );
  assert.equal(finalTexts.includes("🔧 Promote & Test"), false);
  const reenabledApply = barFinal.children[1].children.find(
    (n) => n.textContent === "⚡ Apply & Test"
  );
  assert.ok(reenabledApply);
  assert.equal(reenabledApply.disabled, false);
});

test("test_renderDrawer_kvAmbiguousAndPackExpand", async () => {
  const docMock = {
    body: makeDomNode("body"),
    getElementById: () => null,
    createElement: (tag) => makeDomNode(tag),
  };

  const stagedRels = [];
  const hud = new GemxHudView({
    doc: docMock,
    win: { innerHeight: 900, location: { pathname: "/app/kv-test" } },
    injector: {
      uploadedRegistry: new Map(),
      async stageFileFromBridge(relP) {
        stagedRels.push(relP);
      },
    },
  });
  hud.bridgeOnline = true;
  hud.drawerMode = "kv";
  hud.els = {
    drawerTitle: makeDomNode("strong"),
    drawerBody: makeDomNode("div"),
    autoAttachWrap: makeDomNode("span"),
    autoAttachSel: makeDomNode("select"),
  };

  hud.workspaceFiles = [
    { rel_path: "AGENTS.md", name: "AGENTS.md", category: "doc", bytes: 3810, sha256_12: "a1" },
    {
      rel_path: "tasks/docs/AGENTS.md",
      name: "AGENTS.md",
      category: "doc",
      bytes: 1277,
      sha256_12: "a2",
    },
    {
      rel_path: "tasks/bin/sync_todos.py",
      name: "sync_todos.py",
      category: "spec",
      bytes: 12877,
      sha256_12: "new_sha",
    },
    {
      rel_path: null,
      external_only: true,
      name: "unified_handoff_pack.txt",
      category: "external_pack",
      bytes: 1196038,
      sha256_12: "pack_sha",
      manifest_files: [
        {
          rel_path: "tasks/docs/AGENTS.md",
          lines: 20,
          bytes: 1277,
          sha256_12: "a2",
          live_disk_sha12: "a2",
        },
        {
          rel_path: "tasks/bin/sync_todos.py",
          lines: 304,
          bytes: 12877,
          sha256_12: "old_sha",
          live_disk_sha12: "new_sha",
        },
      ],
    },
  ];

  hud.turns = [
    {
      turnNumber: 1,
      attachedChips: ["AGENTS.md", "AGENTS.md", "unified_handoff_pack.txt"],
      promptText: "[HIGH] Audit",
      promptGear: "HIGH",
      promptPreview: "[HIGH] Audit",
      thinking: { thoughtTokens: 1000, stepHeadings: [] },
      visibleOutputTokens: 500,
      outputCeilingPct: 2.3,
    },
  ];
  hud.ledger = KvCacheLedger.computeLedger(hud.turns, hud.workspaceFiles, new Map());

  hud.renderDrawer();
  assert.equal(hud.els.autoAttachWrap.style.display, "inline-flex");

  const sel = hud.els.drawerBody.querySelector("select");
  assert.ok(sel);
  const optValues = sel.children.map((o) => o.value);
  assert.deepEqual(optValues, [
    "AGENTS.md",
    "tasks/docs/AGENTS.md",
    "tasks/bin/sync_todos.py",
  ]);

  const ambigPills = collectNodes(hud.els.drawerBody, (n) => n.className === "gx-ambig-pill");
  assert.equal(ambigPills.length, 2);
  assert.match(ambigPills[0].title, /tasks\/docs\/AGENTS\.md/);

  const packExpBtn = hud.els.drawerBody.querySelector(
    '[data-kv-expand="ext:unified_handoff_pack.txt"]'
  );
  assert.ok(packExpBtn);
  assert.equal(packExpBtn.textContent, "▶");

  packExpBtn.click();

  const expandedSubRows = collectNodes(hud.els.drawerBody, (n) => n.className === "gx-sub-row");
  assert.equal(expandedSubRows.length, 2);

  const reattachFreshBtns = collectNodes(
      hud.els.drawerBody, (n) => n.tagName === "BUTTON" && n.textContent === "Re-Attach Fresh"
  );
  assert.equal(reattachFreshBtns.length, 1);
  await reattachFreshBtns[0].clickAsync();
  assert.deepEqual(stagedRels, ["tasks/bin/sync_todos.py"]);

  const collapseBtn = hud.els.drawerBody.querySelector(
    '[data-kv-expand="ext:unified_handoff_pack.txt"]'
  );
  assert.equal(collapseBtn.textContent, "▼");
  collapseBtn.click();
  const collapsedSubRows = collectNodes(hud.els.drawerBody, (n) => n.className === "gx-sub-row");
  assert.equal(collapsedSubRows.length, 0);
});

test("test_setAutoAttachMode_andAttachCardStage", async () => {
  const docMock = {
    body: makeDomNode("body"),
    getElementById: () => null,
    createElement: (tag) => makeDomNode(tag),
  };

  let storedSettings = {};
  const mockChromeStorage = {
    get(_keys, cb) {
      cb({ [GemxConfig.STORAGE_KEY_SETTINGS]: storedSettings });
    },
    set(obj) {
      storedSettings = obj[GemxConfig.STORAGE_KEY_SETTINGS];
    },
  };

  const relayCalls = [];
  const hud = new GemxHudView({
    doc: docMock,
    win: { innerHeight: 900, location: { pathname: "/app/attach-test" } },
    chromeStorage: mockChromeStorage,
    bridge: {
      async getStatus() {
        return { ok: true, data: { active_version: 11 } };
      },
      async listWorkspaceFiles() {
        return { ok: true, data: { files: [] } };
      },
      async packFiles(opts) {
        return {
          ok: true,
          status: 200,
          data: {
            packed: true,
            file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# PACK\n" }],
          },
        };
      },
    },
    injector: {
      uploadedRegistry: new Map(),
      workspaceFiles: [],
      recordUploadedFile() {},
    },
    runtimeMessenger: async (msg) => {
      relayCalls.push(msg);
      return { ok: true };
    },
  });
  hud.bridgeOnline = true;

  await hud.setAutoAttachMode("stage");
  assert.equal(storedSettings.autoAttachMode, "stage");

  const pre = makeDomNode("pre");
  const cb = makeDomNode("code-block");
  cb.appendChild(pre);
  const resp = makeDomNode("model-response");
  resp.appendChild(cb);

  const attachRaw =
    "[ATTACH]\n" +
    JSON.stringify({
      target: "new",
      mode: "auto",
      pack_name: "batch2_pack.txt",
      gear: "MED",
      auto_send: false,
      files: ["WORKSPACE_INTERFACE.md", "@bundle_all:mail"],
      prompt: "[MED]\nExecute Batch 2...",
    }) +
    "\n[/ATTACH]";
  const meta = GemxConfig.inspectCapturePayload(attachRaw);

  hud.turns = [
    {
      turnNumber: 1,
      isStreaming: false,
      responseEl: resp,
      promptText: "Prepare handoff",
      captureBlocks: [
        {
          blockId: "t1-attach-1",
          turnNumber: 1,
          containerEl: cb,
          preEl: pre,
          rawText: attachRaw,
          lineCount: 10,
          byteCount: attachRaw.length,
          ...meta,
        },
      ],
      failureVerdict: { isFailed: false },
    },
  ];

  hud._decorateCaptureBlocks();
  const bottomBar = cb.querySelector('[data-gemx-bottom="t1-attach-1"]');
  const attachPanel = cb.querySelector('[data-gemx-attach="t1-attach-1"]');
  assert.ok(bottomBar);
  assert.ok(attachPanel);

  const tgtSelect = attachPanel.querySelector('[data-attach-target="t1-attach-1"]');
  tgtSelect.value = "current";
  tgtSelect.dispatch("change");

  const updatedBar = cb.querySelector('[data-gemx-bottom="t1-attach-1"]');
  const hereBtn = updatedBar.children[1].children.find(
    (b) => b.textContent === "📎 Attach & Stage Here"
  );
  assert.ok(hereBtn);
  await hereBtn.clickAsync();

  assert.equal(relayCalls.length, 1);
  assert.equal(relayCalls[0].type, GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW);
  assert.equal(relayCalls[0].target, "current");
  assert.equal(relayCalls[0].gear, "MED");
  assert.equal(relayCalls[0].shouldSend, false);
});

test("test_decorateCaptureBlocks_multiAttachExec", async () => {
  const docMock = { body: makeDomNode("body"), getElementById: () => null, createElement: (tag) => makeDomNode(tag) };
  const relayCalls = [], execCalls = [];
  let wrappedCalls = 0, tabSeq = 810;
  const customGuard = {
    wrapRuntimeMessenger(fn) { return async (msg) => { wrappedCalls += 1; return await fn(msg); }; },
    bindSprintController() {}, syncPathScope() {}, evaluateDomTurns() { return null; }, syncHudBanner() {}, applyDualKvBadge() {},
  };
  const hud = new GemxHudView({
    doc: docMock, win: { innerHeight: 900, location: { pathname: "/app/multi-attach" } }, compactionGuard: customGuard,
    bridge: {
      async getStatus() { return { ok: true, data: { active_version: 11 } }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
      async packFiles(opts) { return { ok: true, status: 200, data: { file_specs: [{ name: opts.packName || "p.txt", safeName: "p.txt", content: "x" }] } }; },
      async execQueue(opts) { execCalls.push(opts); return { ok: true, data: { ok: true, exit_code: 0, output_bytes: 12, item: { selector: "#1", status: "COMPLETED" } } }; },
    },
    injector: { uploadedRegistry: new Map(), workspaceFiles: [], recordUploadedFile() {} },
    runtimeMessenger: async (msg) => { relayCalls.push(msg); return { ok: true, tabId: ++tabSeq, staged: true, sent: Boolean(msg.shouldSend), sprintDiscoverySeeded: Boolean(msg.startSprintDiscovery) }; },
  });
  hud.bridgeOnline = true;
  hud.attachController.newTabAntiBurstMs = 0;
  hud.mountSeedControls({ mountRailButton: () => null, syncRailState: () => {} });
  assert.equal(hud.seedRenderer.runtimeMessenger, hud.runtimeMessenger);
  assert.equal(hud.execController.runtimeMessenger, hud.runtimeMessenger);
  assert.equal(hud.attachController.runtimeMessenger, hud.runtimeMessenger);

  const cbSingle = makeDomNode("code-block"), preSingle = makeDomNode("pre");
  cbSingle.appendChild(preSingle);
  const singleRaw = '[ATTACH]\n{"target":"new","gear":"HIGH","auto_send":false,"files":["AGENTS.md"],"prompt":"[HIGH] Single"}\n[/ATTACH]';
  const singleMeta = GemxConfig.inspectCapturePayload(singleRaw);
  const cbMulti = makeDomNode("code-block"), preMulti = makeDomNode("pre");
  cbMulti.appendChild(preMulti);
  const multiRaw = [
    '[ATTACH]\n{"target":"new","pack_name":"p1.txt","gear":"MED","auto_send":true,"start_sprint_discovery":true,"sprint_id":"SP-M1","files":["AGENTS.md"],"prompt":"[MED] One"}\n[/ATTACH]',
    '[ATTACH]\n{"target":"new","pack_name":"p2.txt","gear":"HIGH","auto_send":true,"warmup_turn1":true,"start_sprint_discovery":true,"sprint_id":"SP-M2","files":["AGENTS.md","Makefile"],"prompt":"[HIGH] Two"}\n[/ATTACH]',
    "[EXEC]\ncwd: tasks\necho human_only_exec\n[/EXEC]",
  ].join("\n");
  const multiMeta = GemxConfig.inspectCapturePayload(multiRaw);
  const resp = makeDomNode("model-response");
  resp.appendChild(cbSingle); resp.appendChild(cbMulti);
  hud.turns = [{
    turnNumber: 1, isStreaming: false, responseEl: resp, failureVerdict: { isFailed: false },
    captureBlocks: [
      { blockId: "b-single", turnNumber: 1, containerEl: cbSingle, preEl: preSingle, rawText: singleRaw, lineCount: 4, byteCount: singleRaw.length, ...singleMeta },
      { blockId: "b-multi", turnNumber: 1, containerEl: cbMulti, preEl: preMulti, rawText: multiRaw, lineCount: 10, byteCount: multiRaw.length, ...multiMeta },
    ],
  }];

  hud._decorateCaptureBlocks();
  assert.equal(execCalls.length, 0, "[EXEC] must never auto-evaluate on render");
  assert.equal(hud.attachController.cardStates.has("b-single::0"), true);
  assert.equal(hud.attachController.cardStates.has("b-multi::0"), true);
  assert.equal(hud.attachController.cardStates.has("b-multi::1"), true);

  const barSingle = cbSingle.querySelector('[data-gemx-bottom="b-single"]');
  const btnsBefore = collectNodes(barSingle, (n) => n.tagName === "BUTTON" && n.textContent.includes("Open New Chat"));
  assert.equal(btnsBefore.length, 1);
  assert.equal(btnsBefore[0].textContent, "🚀 Open New Chat & Stage");

  const chkSingle = collectNodes(cbSingle, (n) => n.attrs?.["data-attach-autosend"] === "b-single")[0];
  const wuSingle = collectNodes(cbSingle, (n) => n.attrs?.["data-attach-warmup"] === "b-single")[0];
  assert.ok(wuSingle, "Expected Warm-up checkbox beside Auto-send");
  assert.equal(wuSingle.checked, false, "Warm-up must default unchecked");
  chkSingle.checked = true; chkSingle.dispatch("change");
  wuSingle.checked = true; wuSingle.dispatch("change");

  const barAfter = cbSingle.querySelector('[data-gemx-bottom="b-single"]');
  const btnsAfter = collectNodes(barAfter, (n) => n.tagName === "BUTTON" && n.textContent.includes("Open New Chat"));
  assert.equal(btnsAfter.length, 1);
  assert.equal(btnsAfter[0].textContent, "🚀 Open New Chat & Auto-Send");
  await btnsAfter[0].clickAsync();
  assert.equal(relayCalls.length, 1);
  assert.equal(relayCalls[0].shouldSend, true);
  assert.equal(relayCalls[0].warmupTurn1, true);
  assert.equal(wrappedCalls, 1);

  const attachCardsMulti = collectNodes(cbMulti, (n) => Boolean(n.attrs?.["data-gemx-attach"]));
  assert.equal(attachCardsMulti.length, 2, "Expected one card per [ATTACH] directive");
  assert.ok(collectNodes(cbMulti, (n) => n.attrs?.["data-attach-primary"] === "b-multi::0")[0]);
  assert.ok(collectNodes(cbMulti, (n) => n.attrs?.["data-attach-primary"] === "b-multi::1")[0]);
  assert.equal(collectNodes(cbMulti, (n) => n.attrs?.["data-attach-warmup"] === "b-multi::0")[0]?.checked, false);
  assert.equal(collectNodes(cbMulti, (n) => n.attrs?.["data-attach-warmup"] === "b-multi::1")[0]?.checked, true);

  hud.autoAttachMode = "send";
  hud._checkLatestTurnAutoAttach();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(relayCalls.length, 3);
  assert.deepEqual(relayCalls.slice(1).map((m) => m.seedDiscoveryState?.seedManifest?.sprint_id), ["SP-M1", "SP-M2"]);
  assert.deepEqual(relayCalls.slice(1).map((m) => m.packName), ["p1.txt", "p2.txt"]);
  assert.deepEqual(relayCalls.slice(1).map((m) => m.warmupTurn1), [false, true]);
  assert.equal(collectNodes(cbMulti, (n) => n.className === "wmc-gemx-exec-card").length, 1);
});

test("test_handleAttachRunClick_idempotentCompanion", async () => {
  const docMock = {
    body: makeDomNode("body"),
    getElementById: () => null,
    createElement: (tag) => makeDomNode(tag),
  };
  let ingestCalls = 0;
  let packCalls = 0;
  let relayCalls = 0;

  const hud = new GemxHudView({
    doc: docMock,
    win: { innerHeight: 900, location: { pathname: "/app/companion-idempotent" } },
    sessionStore: null,
    bridge: {
      async getStatus() {
        return { ok: true, data: { active_version: "1.13.10" } };
      },
      async listWorkspaceFiles() {
        return { ok: true, data: { files: [] } };
      },
      async ingestCapture() {
        ingestCalls += 1;
        return {
          ok: true,
          status: 200,
          data: { counts: { PATCH: 1 }, updated_sha12: { "config/SPRINTS_BACKLOG.md": "abcdef123456" } },
        };
      },
      async packFiles(opts) {
        packCalls += 1;
        return {
          ok: true,
          status: 200,
          data: { file_specs: [{ name: opts.packName || "pack.txt", safeName: "pack.txt", content: "# ok\n" }] },
        };
      },
    },
    injector: {
      uploadedRegistry: new Map(),
      workspaceFiles: [],
      recordAppliedHashes() {},
      recordUploadedFile() {},
    },
    runtimeMessenger: async () => {
      relayCalls += 1;
      return { ok: true, sent: false };
    },
  });
  hud.bridgeOnline = true;
  assert.equal(hud.attachController.appliedBlockIds, hud.appliedBlockIds);

  const rawBlock = [
    "[PATCH:config/SPRINTS_BACKLOG.md]",
    "@@ replace Backlog >> Item",
    "### Item (Updated)",
    "Done.",
    "[/PATCH:config/SPRINTS_BACKLOG.md]",
    "[ATTACH]",
    JSON.stringify({
      target: "new",
      pack_name: "handoff.txt",
      gear: "HIGH",
      auto_send: false,
      files: ["AGENTS.md"],
      prompt: "[HIGH]\nContinue.",
    }),
    "[/ATTACH]",
  ].join("\n");
  const meta = GemxConfig.inspectCapturePayload(rawBlock);

  // Case A: Clicking Open New Chat & Stage FIRST stamps hud.appliedBlockIds so subsequent Apply via hodo or Attach skips duplicate ingest
  const blockA = { blockId: "t5-attach-first", turnNumber: 5, rawText: rawBlock, ...meta };
  await hud._handleAttachRunClick(blockA, false);
  assert.equal(ingestCalls, 1);
  assert.equal(packCalls, 1);
  assert.equal(relayCalls, 1);
  assert.equal(hud.appliedBlockIds.has("t5-attach-first"), true);
  assert.equal(hud.sprintController._hasBlockApplied("t5-attach-first"), true);

  // Reset cardStates to simulate UI re-decoration while hud.appliedBlockIds remains populated
  hud.attachController.cardStates.clear();
  await hud._handleAttachRunClick(blockA, false);
  assert.equal(ingestCalls, 1, "Must NOT re-ingest companion PATCH when blockId is already in hud.appliedBlockIds");
  assert.equal(packCalls, 2);

  // Case B: Clicking Apply via hodo FIRST stamps hud.appliedBlockIds so subsequent Attach skips duplicate ingest even if cardState was created later
  const blockB = { blockId: "t6-apply-first", turnNumber: 6, rawText: rawBlock, ...meta };
  await hud._handleCaptureApply(blockB, { runTests: false });
  assert.equal(ingestCalls, 2);
  assert.equal(hud.appliedBlockIds.has("t6-apply-first"), true);

  await hud._handleAttachRunClick(blockB, false);
  assert.equal(ingestCalls, 2, "Attach after manual Apply must skip companion ingest");
  assert.equal(packCalls, 3);
});

test("test_handleOpenInEmacs_and_yoloSuppression", async () => {
  const docMock = {
    body: makeDomNode("body"),
    getElementById: () => null,
    createElement: (tag) => makeDomNode(tag),
  };
  const openCalls = [];
  let savedSettings = {};

  const hud = new GemxHudView({
    doc: docMock,
    win: { innerHeight: 900, location: { pathname: "/app/quarantine-emacs" } },
    sessionStore: null,
    chromeStorage: {
      get(_k, cb) {
        cb({ [GemxConfig.STORAGE_KEY_SETTINGS]: savedSettings });
      },
      set(obj) {
        savedSettings = obj[GemxConfig.STORAGE_KEY_SETTINGS];
      },
    },
    bridge: {
      async getStatus() {
        return { ok: true, data: { active_version: "1.13.10" } };
      },
      async listWorkspaceFiles() {
        return { ok: true, data: { files: [] } };
      },
      async ingestCapture() {
        return {
          ok: false,
          status: 400,
          data: {
            quarantined: true,
            quarantine: {
              files_dir: "tasks/data/.quarantine/gemx_8/files",
              errors_path: "tasks/data/.quarantine/gemx_8/ERRORS.txt",
              file_count: 1,
              error_count: 1,
            },
            errors: [
              {
                jump_path: "tasks/data/.quarantine/gemx_8/files/todo/Broken.py",
                line: 29,
                message: "SyntaxError: invalid syntax",
              },
            ],
          },
        };
      },
      async openInEmacs(opts) {
        openCalls.push(opts);
        return {
          ok: true,
          status: 200,
          data: { rel_path: opts.relPath, line: opts.line },
        };
      },
    },
  });
  hud.bridgeOnline = true;
  hud.els = {
    noticeToast: makeDomNode("div"),
    noticeMsg: makeDomNode("span"),
  };

  const mkQuarBlock = (blockId) => {
    const pre = makeDomNode("pre");
    const cb = makeDomNode("code-block");
    cb.appendChild(pre);
    const resp = makeDomNode("model-response");
    resp.appendChild(cb);
    const block = {
      blockId,
      turnNumber: 2,
      containerEl: cb,
      preEl: pre,
      rawText: "[FILE:todo/Broken.py]\ndef f(:\n[/FILE:todo/Broken.py]",
      lineCount: 6,
      byteCount: 64,
      isCaptureBlock: true,
      channels: ["FILE"],
      filePaths: ["todo/Broken.py"],
      hasIncompletePart: false,
      shouldRunTests: true,
      allTagsClosed: true,
    };
    hud.turns = [{ turnNumber: 2, isStreaming: false, responseEl: resp, captureBlocks: [block], failureVerdict: { isFailed: false } }];
    hud._decorateCaptureBlocks();
    return { cb, block };
  };

  const { cb: cb1, block: blk1 } = mkQuarBlock("q-manual-off");
  await hud._handleCaptureApply(blk1, { runTests: true });
  assert.equal(openCalls.length, 0);

  const bar1 = cb1.querySelector('[data-gemx-bottom="q-manual-off"]');
  const barOpenBtn = bar1.children[1].children.find((n) => n.textContent.includes("Open in Emacs"));
  assert.ok(barOpenBtn);
  await barOpenBtn.clickAsync();
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0].relPath, "tasks/data/.quarantine/gemx_8/ERRORS.txt");
  assert.equal(openCalls[0].line, 1);

  const panel1 = cb1.querySelector('[data-gemx-quarantine="q-manual-off"]');
  const jumpCode = collectNodes(panel1, (n) => n.tagName === "CODE")[0];
  jumpCode.click();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(openCalls.length, 2);
  assert.equal(openCalls[1].relPath, "tasks/data/.quarantine/gemx_8/files/todo/Broken.py");
  assert.equal(openCalls[1].line, 29);

  await hud.setAutoOpenQuarantineInEmacs(true);
  assert.equal(savedSettings.autoOpenQuarantineInEmacs, true);
  const { block: blk2 } = mkQuarBlock("q-interactive-auto");
  await hud._handleCaptureApply(blk2, { runTests: true });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(openCalls.length, 3);
  assert.equal(openCalls[2].relPath, "tasks/data/.quarantine/gemx_8/ERRORS.txt");

  hud.sprintController.state.plan = {
    sprint_id: "sp-yolo-suppress",
    title: "YOLO Suppress",
    autonomy_mode: "yolo",
    target_projects: ["tasks"],
    batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["todo/Broken.py"], prompt: "Go" }],
  };
  hud.sprintController.state.status = SprintController.STATUS.RUNNING;
  const { block: blk3 } = mkQuarBlock("q-yolo-suppressed");
  await hud._handleCaptureApply(blk3, { runTests: true });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(openCalls.length, 3, "Must NEVER auto-open Emacs during autonomous YOLO sprint turns");

  hud.sprintController.state.status = SprintController.STATUS.IDLE;
  hud.sprintController.state.inQuarantineRepair = true;
  const { block: blk4 } = mkQuarBlock("q-yolo-repair-suppressed");
  await hud._handleCaptureApply(blk4, { runTests: true });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(openCalls.length, 3, "Must NEVER auto-open Emacs during background quarantine repair turns");
});
