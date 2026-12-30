import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ComposerDomStamper } from "../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { GemxHudView } from "../../../../lib/javascript/mxy/chatx/GemxHudView.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { StagedDraftRevoker } from "../../../../lib/javascript/mxy/chatx/StagedDraftRevoker.js";
import { makeDomNode } from "./GemxHudViewTestHarness.js";
test("test_selectionFreeze_and_copyError", async () => {
  const { GemxHudView: HudCls } = await import("../../../../lib/javascript/mxy/chatx/GemxHudView.js");
  const listeners = {};
  const mkNode = (tag) => {
    const evs = {};
    return {
      tagName: String(tag || "DIV").toUpperCase(), textContent: "", title: "", disabled: false, className: "", value: "", type: "", selected: false,
      style: { cssText: "" }, classList: { add() {}, remove() {}, toggle() {} }, attrs: {}, children: [], parentNode: null, parentElement: null, shadowRoot: null,
      set innerHTML(v) { if (v === "") this.children = []; },
      get firstChild() { return this.children[0] || null; },
      attachShadow() { this.shadowRoot = mkNode("shadow-root"); return this.shadowRoot; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      removeAttribute(k) { delete this.attrs[k]; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
      appendChild(c) { c.parentNode = this; c.parentElement = this; this.children.push(c); return c; },
      insertBefore(c) { return this.appendChild(c); },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
          this.parentElement = null; this.parentNode = null;
        }
      },
      contains(o) { for (let x = o; x; x = x.parentNode || x.parentElement) if (x === this) return true; return false; },
      querySelector(sel) {
        const m = sel.match(/\[([^=\]]+)="([^"]+)"\]/);
        if (!m) return null;
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.getAttribute(m[1]) === m[2]) return c;
            const hit = walk(c);
            if (hit) return hit;
          }
          return null;
        };
        return walk(this);
      },
      addEventListener(t, fn) { (evs[t] = evs[t] || []).push(fn); },
      click() { for (const fn of evs.click || []) fn({ stopPropagation() {} }); },
    };
  };

  let activeSelNode = null, copiedText = "";
  const emailCalls = [];
  const docStub = {
    createElement: (t) => mkNode(t),
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    getSelection: () =>
      activeSelNode
        ? { isCollapsed: false, anchorNode: activeSelNode, focusNode: activeSelNode, toString: () => "Error: 422" }
        : { isCollapsed: true, anchorNode: null, focusNode: null, toString: () => "" },
  };
  const winStub = {
    location: { pathname: "/app/chat_freeze" },
    navigator: { clipboard: { async writeText(v) { copiedText = v; } } },
  };
  const hud = new HudCls({
    doc: docStub, win: winStub, sessionStore: null,
    bridge: {
      async getStatus() { return { ok: true, data: { active_version: 1 } }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
      async emailRequest(method, route, payload) {
        emailCalls.push({ method, route, payload });
        return { ok: true, data: { ok: true, configured: false, accounts: [], setup_command: "init" } };
      },
    },
  });
  hud.bridgeOnline = true;

  const respEl = mkNode("model-response"), cbEl = mkNode("div"), preEl = mkNode("pre");
  cbEl.appendChild(preEl); respEl.appendChild(cbEl);
  const draftEl = mkNode("div"), draftPre = mkNode("pre");
  draftEl.appendChild(draftPre); respEl.appendChild(draftEl);
  const draftRaw = '[EMAIL_DRAFT]\n{"to":["alice@example.com"],"subject":"Hi","body_md":"Body."}\n[/EMAIL_DRAFT]';

  hud.blockStates.set("blk-err-1", { badgeText: "Error: 422 preflight rejected", badgeTone: "err" });
  hud.turns = [
    {
      turnNumber: 1, isStreaming: false, responseEl: respEl, explicitErrorText: "Stream interrupted mid-fence",
      failureVerdict: { isFailed: true, reasonCode: "EXPLICIT_ERROR", reasonLabel: 'Stream error ("Stream interrupted")' },
      captureBlocks: [
        {
          blockId: "blk-err-1", turnNumber: 1, containerEl: cbEl, preEl, isCaptureBlock: true, allTagsClosed: true,
          channels: ["FILE"], filePaths: ["todo/A.py"], rawText: "[FILE:todo/A.py]\nx = 1\n[/FILE:todo/A.py]", lineCount: 3, byteCount: 40,
        },
        {
          blockId: "blk-ed-1", turnNumber: 1, containerEl: draftEl, preEl: draftPre, rawText: draftRaw, lineCount: 3, byteCount: draftRaw.length,
          ...GemxConfig.inspectCapturePayload(draftRaw),
        },
      ],
    },
  ];

  hud.refreshFromDom();
  const bottomBar = cbEl.querySelector('[data-gemx-bottom="blk-err-1"]');
  assert.ok(bottomBar);
  assert.equal(bottomBar.getAttribute("data-gemx-error-banner"), "1");
  const barCopyBtn = bottomBar.querySelector('[data-gemx-copy-error="1"]');
  assert.ok(barCopyBtn, "Expected 1-click Copy Error button on red Mode B bottom bar");
  barCopyBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(copiedText, "Error: 422 preflight rejected");

  const draftHost = draftEl.querySelector('[data-block-id="blk-ed-1"]');
  assert.ok(draftHost && draftHost.shadowRoot, "Expected isolated Shadow-DOM EMAIL_DRAFT card");
  assert.equal(emailCalls.some((c) => c.route === "/email-draft"), false, "EMAIL_DRAFT must NEVER auto-run");

  const recBanner = respEl.querySelector('[data-gemx-recovery="turn-1"]');
  assert.ok(recBanner);
  const recCopyBtn = recBanner.querySelector('[data-gemx-copy-error="1"]');
  assert.ok(recCopyBtn, "Expected 1-click Copy Error button on red aborted-turn banner");
  recCopyBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(copiedText, /Turn #1 Aborted/);

  const origBadgeNode = bottomBar.children[1].children[0];
  activeSelNode = origBadgeNode;
  hud.blockStates.set("blk-err-1", { badgeText: "✅ Applied after fix", badgeTone: "ok" });
  await hud.pollBridgeStatus(false);
  hud._decorateCaptureBlocks();
  assert.equal(bottomBar.children[1].children[0], origBadgeNode, "400ms status poll must defer DOM wipe during selection");

  activeSelNode = null;
  for (const fn of listeners.selectionchange || []) fn();
  assert.equal(bottomBar.children[1].children[0].textContent, "✅ Applied after fix");
  assert.equal(bottomBar.getAttribute("data-gemx-error-banner"), null);
});

test("test_handleCaptureApply_stamps200OkOnly", async () => {
  const fsMod = await import("node:fs");
  const hudSrc = fsMod.readFileSync(new URL("../../../../lib/javascript/mxy/chatx/GemxHudView.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const srcLines = hudSrc.split("\n"), topHeader = srcLines.slice(0, 36).join("\n"), topImports = srcLines.slice(0, 42).join("\n");
  assert.match(topHeader, /import \{ ReadCardController \} from "\.\/ReadCardController\.js";/);
  assert.match(topHeader, /import \{ SprintRuntimeCoordinator \} from "\.\/SprintRuntimeCoordinator\.js";/);
  assert.match(topImports, /import \{ SprintRecoveryCleaner \} from "\.\/SprintRecoveryCleaner\.js";/);
  assert.equal(/import\s+\{/.test(srcLines.slice(-15).join("\n")), false, "Must have zero bottom-of-file ES6 imports");

  let nextResp = { ok: false, status: 500, error: "Server busy" };
  const seenIngestOpts = [];
  const bridgeStub = {
    async ingestCapture(_raw, opts) { seenIngestOpts.push(opts); return nextResp; },
    async getStatus() { return { ok: true, data: { active_version: "1.12.2" } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
  };
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/chat_ledger_1" } }, bridge: bridgeStub, sessionStore: null,
  });
  hud.bridgeOnline = true;
  assert.equal(hud.appliedBlockIds, hud.sprintController.appliedBlockIds);
  const sampleBlock = { blockId: "blk-manual-1", turnNumber: 4, isCaptureBlock: true, hasAttachBlock: false, rawText: "[PATCH:chatx/lib/A.js]\n@@ replace f\nfunction f() {}\n[/PATCH:chatx/lib/A.js]" };

  await hud._handleCaptureApply(sampleBlock, { runTests: false });
  assert.equal(hud.appliedBlockIds.has("blk-manual-1"), false, "500 response must NOT stamp appliedBlockIds");
  assert.equal("mergeQuarantine" in seenIngestOpts[0], false);

  nextResp = { ok: true, status: 200, data: { counts: { PATCH: 2, RFQ: 1 } } };
  await hud._handleCaptureApply(sampleBlock, { runTests: false });
  assert.equal(hud.appliedBlockIds.has("blk-manual-1"), true);
  assert.equal(hud.sprintController._hasBlockApplied("blk-manual-1"), true);
  assert.equal(hud.blockStates.get("blk-manual-1").badgeText, "✅ Applied (2 PATCH, 1 RFQ)");

  nextResp = { ok: false, status: 400, data: { quarantined: true, quarantine_id: "gemx_7_t9_abcdef", staged_files: ["tasks/lib/a.py", "tasks/lib/b.py"], quarantine: { files_dir: "tasks/data/.quarantine/gemx_7/files" }, errors: [{ rel_path: "tasks/lib/bad.py", line: 1, message: "err" }] } };
  await hud._handleCaptureApply({ blockId: "blk-q9", turnNumber: 9, rawText: "[FILE:tasks/lib/bad.py]\nx(\n[/FILE:tasks/lib/bad.py]" }, { runTests: false });
  assert.equal(hud.pendingQuarantine?.quarantineId, "gemx_7_t9_abcdef");
  assert.deepEqual(hud.pendingQuarantine?.stagedFiles, ["tasks/lib/a.py", "tasks/lib/b.py"]);

  nextResp = { ok: true, status: 200, data: { promoted_from_quarantine: true, quarantine_id: "gemx_7_t9_abcdef", direct_files_written: [], quarantine_files_promoted: ["tasks/lib/a.py", "tasks/lib/b.py"], structured_records_applied: { total: 1, counts: { MEM: 1 }, ledger_paths: [] }, noop_identical_files: [], total_mutations: 3, op_receipts: [{ op: "MEM", rel_path: "qs/data/memory/memories.jsonl", pre_sha8: "none", post_sha8: "12345678", line_delta: 1 }] } };
  await hud._handleCaptureApply({ blockId: "blk-q11", turnNumber: 11, rawText: "[MEM]\n{}\n[/MEM]" }, { runTests: false, mergeQuarantine: true, quarantineId: "gemx_7_t9_abcdef" });
  assert.equal(seenIngestOpts.at(-1).mergeQuarantine, true);
  assert.equal(seenIngestOpts.at(-1).quarantineId, "gemx_7_t9_abcdef");
  assert.equal(hud.pendingQuarantine, null);
  assert.equal(hud.blockStates.get("blk-q11").badgeText, "✅ Applied 3 changes: 2 promoted from quarantine + 1 MEM");
});

test("test_handleCaptureApply_sub300msBgRefresh", async () => {
  let releaseWorkspaceFiles = null;
  let workspaceListCalls = 0;
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/chat_fast_apply" } },
    sessionStore: null,
    bridge: {
      async ingestCapture() {
        return {
          ok: true, status: 200,
          data: {
            counts: { PATCH: 1 }, written_files: ["tasks/docs/NOTES.md"],
            updated_sha12: { "tasks/docs/NOTES.md": "112233445566" },
            timings_ms: { queued_ms: 0, validate_ms: 2, write_ms: 4, symbol_index_ms: 2, interface_inventory_ms: 5, bundle_ms: 0, test_ms: 0, total_ms: 13 },
          },
        };
      },
      async getStatus() { return { ok: true, data: { active_version: 11 } }; },
      async listWorkspaceFiles() {
        workspaceListCalls += 1;
        await new Promise((resolve) => { releaseWorkspaceFiles = resolve; });
        return { ok: true, data: { files: [{ rel_path: "tasks/docs/NOTES.md", bytes: 128, sha256_12: "112233445566" }] } };
      },
    },
  });
  hud.bridgeOnline = true;
  hud.els = { noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span"), dot: makeDomNode("span"), band: makeDomNode("span"), turnLbl: makeDomNode("span") };

  const cb = makeDomNode("code-block"), pre = makeDomNode("pre"), resp = makeDomNode("model-response");
  cb.appendChild(pre);
  resp.appendChild(cb);
  const block = {
    blockId: "fast-hodo-1", turnNumber: 2, containerEl: cb, preEl: pre,
    rawText: "[PATCH:tasks/docs/NOTES.md]\n@@ replace Notes >> Intro\n## Intro\nFast.\n[/PATCH:tasks/docs/NOTES.md]",
    lineCount: 6, byteCount: 98, isCaptureBlock: true, channels: ["PATCH"],
    filePaths: ["tasks/docs/NOTES.md"], patchPaths: ["tasks/docs/NOTES.md"],
    hasIncompletePart: false, shouldRunTests: false, allTagsClosed: true,
  };
  hud.turns = [{ turnNumber: 2, isStreaming: false, responseEl: resp, captureBlocks: [block], failureVerdict: { isFailed: false } }];
  hud._decorateCaptureBlocks();

  const barInit = cb.querySelector('[data-gemx-bottom="fast-hodo-1"]');
  const applyHodoBtn = barInit.children[1].children.find((n) => n.textContent === "⬇️ Apply via hodo");
  assert.ok(applyHodoBtn);

  const t0 = performance.now();
  await applyHodoBtn.clickAsync();
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 300, `Expected Apply via hodo UI settlement < 300ms, got ${elapsedMs.toFixed(1)}ms`);
  assert.equal(hud.workspaceFiles.length, 0);
  const st = hud.blockStates.get("fast-hodo-1");
  assert.equal(st.busy, false);
  assert.equal(typeof st.clientRttMs, "number");
  assert.match(st.badgeText, /✅ Applied \(1 PATCH\)/);
  assert.match(st.badgeText, /sym 2ms/);
  assert.match(st.badgeText, /rtt \d+ms/);
  assert.equal(hud.els.noticeToast.classList.contains("visible"), true);
  assert.match(hud.els.noticeMsg.textContent, /rtt \d+ms/i);

  for (let i = 0; i < 5 && typeof releaseWorkspaceFiles !== "function"; i++) await new Promise((r) => setTimeout(r, 2));
  assert.equal(workspaceListCalls, 1);
  releaseWorkspaceFiles();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hud.workspaceFiles.length, 1);
});

test("test_mount_compactRailAndDrawerHdrBar", () => {
  const shadowNodes = [], idNodes = new Map();
  const getOrMake = (id) => {
    if (!idNodes.has(id)) {
      const tag = id.startsWith("gxBtn") ? "button" : id.startsWith("gxSel") ? "select" : "div";
      const n = makeDomNode(tag); n.id = id; idNodes.set(id, n);
    }
    return idNodes.get(id);
  };
  const railNode = getOrMake("gxRail"), hdrBarNode = getOrMake("gxDrawerHdrBar");
  railNode.appendChild(getOrMake("gxBtnToc"));
  hdrBarNode.appendChild(getOrMake("gxKvAutoAttachWrap"));
  hdrBarNode.appendChild(getOrMake("gxBtnRefreshBridge"));

  const docForMount = {
    body: makeDomNode("body"), getElementById: () => null,
    createElement: (tag) => {
      const el = makeDomNode(tag);
      if (tag === "div") {
        el.attachShadow = () => {
          const sr = makeDomNode("shadow-root");
          sr.appendChild = (ch) => (shadowNodes.push(ch), ch);
          sr.getElementById = (id) => getOrMake(id);
          return sr;
        };
      }
      return el;
    },
  };

  const hud = new GemxHudView({
    doc: docForMount, win: { innerWidth: 768, innerHeight: 900, location: { pathname: "/app/compact-rail" } }, sessionStore: null,
  });
  assert.equal(hud.mount(), true);
  assert.ok(hud.emailMountAdapter && hud.emailReadController && hud.emailDraftController);

  const styleNode = shadowNodes.find((n) => n.tagName === "STYLE");
  const shellNode = shadowNodes.find((n) => n.className === "gemx-shell");
  assert.ok(styleNode && shellNode);
  assert.deepEqual([shellNode.style.top, shellNode.style.right], ["50px", "16px"]);
  assert.match(styleNode.textContent, /\.gemx-shell\s*\{\s*top:\s*50px;\s*right:\s*16px;\s*\}/);
  assert.match(styleNode.textContent, /\.gx-email-read-panel/);
  assert.match(styleNode.textContent, /\.gx-ed-card/);
  assert.equal(shellNode.innerHTML.includes("0 tok (0%)"), false);
  assert.equal(shellNode.innerHTML.includes(">0 tok\x3c/span>"), true);
  assert.equal(shellNode.innerHTML.includes('id="gxDrawerHdrBar"'), true);
  assert.match(styleNode.textContent, /#gxBtnTop,\s*#gxBtnPrev,\s*#gxBtnReply,\s*#gxBtnNext\s*\{[^}]*border:\s*0/);
  assert.match(styleNode.textContent, /#gxBtnSprint\s*\{[^}]*max-width:\s*170px/);
  assert.equal(railNode.querySelector("#gxBtnKvGuardToggle"), null);
  assert.equal(railNode.querySelector("#gxLblYolo"), null);
  assert.ok(hdrBarNode.querySelector("#gxBtnKvGuardToggle"));
  hud.ledger = { band: "GREEN", effectiveContextTokens: 142300, ceilingPct: 14, compactedDetected: false, turnCount: 4 };
  hud.activeTurnIndex = 3;
  hud._updateRailSummary();
  assert.equal(hud.els.band.textContent.includes("(14%)"), false);
  assert.match(hud.els.band.textContent, /142\.3k/);
  hud.compactionGuard = null;
  hud._updateRailSummary();
  assert.equal(hud.els.band.textContent, "🟢 142.3k tok");
});

test("test_notifyManualUserSend_promotesSeed", async () => {
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/chat_b4_hud" } },
    bridge: {
      async getStatus() { return { ok: true, data: {} }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
        return {
          pageState: "COMPLETE",
          hasNewUserTurn: true,
          hasNewModelTurn: true,
          stopVisible: false,
          thinkingActive: false,
          hasBottomActionBar: true,
          visibleChars: 64,
          thoughtChars: 0,
          activeErrorTexts: [],
        };
      }
      return { ok: true };
    },
  });
  hud.mount();
  hud.sprintController._customSleepFn = async () => {};

  await hud.seedSprintState({
    seedManifest: {
      sprint_id: "sp-hud-native-sub",
      title: "HUD Native Submit",
      target_projects: ["chatx"],
      gear: "HIGH",
      prompt: "Discover.",
    },
    seedPrompt: "[HIGH]\n### STAGE-0 HUD SEED",
    staged: true,
    sent: false,
  });
  assert.equal(hud.sprintController._loopRunning, false);
  assert.equal(hud.sprintController.state.status, SprintController.STATUS.PAUSED);
  assert.ok(hud.sprintController.state.stagedBySprintInComposer);

  const pausedOnStaged = hud.notifyManualUserSend("[HIGH]\n### STAGE-0 HUD SEED");
  assert.equal(pausedOnStaged, false);
  assert.equal(hud.sprintController.state.status, SprintController.STATUS.DISCOVERING);
  assert.equal(hud.sprintController.state.stagedBySprintInComposer, null);

  const pausedOnManual = hud.notifyManualUserSend("Hold on — manual operator question");
  assert.equal(pausedOnManual, true);
  assert.equal(hud.sprintController.state.status, SprintController.STATUS.PAUSED);
  assert.equal(hud.sprintController._loopRunning, false);
});

test("test_mount_tabIdToastViewportAndSprintId", async () => {
  const ingestCalls = [];
  const bridgeStub = {
    tabId: 808,
    async ingestCapture(rawText, opts) { ingestCalls.push({ rawText, opts }); return { ok: true, status: 200, data: { counts: { FILE: 1 } } }; },
    async getStatus() { return { ok: true, data: { active_version: "1.12.9" } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
  };
  const hudFromBridge = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { innerWidth: 800, innerHeight: 900, location: { pathname: "/app/chat-808" } }, bridge: bridgeStub, sessionStore: null,
  });
  assert.equal(hudFromBridge.tabId, 808);
  assert.equal(hudFromBridge.sprintController.tabId, 808);

  const shadowNodes = [];
  const docForMount = {
    body: makeDomNode("body"), getElementById: () => null,
    createElement: (tag) => {
      const el = makeDomNode(tag);
      if (tag === "div") {
        el.attachShadow = () => {
          const sr = makeDomNode("shadow-root");
          sr.appendChild = (ch) => (shadowNodes.push(ch), ch);
          sr.getElementById = (id) => {
            const map = (sr._idMap = sr._idMap || new Map());
            if (!map.has(id)) {
              const n = makeDomNode(id.startsWith("gxBtn") ? "button" : id.startsWith("gxSel") ? "select" : "div");
              n.id = id; map.set(id, n);
            }
            return map.get(id);
          };
          return sr;
        };
      }
      return el;
    },
  };
  const hud = new GemxHudView({
    doc: docForMount, win: { innerWidth: 800, innerHeight: 900, location: { pathname: "/app/chat-707" } },
    tabId: "707", bridge: bridgeStub, sessionStore: null,
  });
  assert.equal(hud.tabId, 707);
  assert.equal(hud.sprintController.tabId, 707);
  assert.equal(hud.mount(), true);
  const styleNode = shadowNodes.find((n) => n.tagName === "STYLE"), shellNode = shadowNodes.find((n) => n.className === "gemx-shell");
  assert.ok(styleNode && shellNode);
  assert.match(styleNode.textContent, /\.gemx-toast-viewport\s*\{[^}]*left:\s*0;\s*right:\s*0;/);
  assert.match(styleNode.textContent, /\.gemx-toast-viewport\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*center;[^}]*pointer-events:\s*none;/);
  assert.match(styleNode.textContent, /\.gemx-toast\s*\{[^}]*max-width:\s*calc\(100vw\s*-\s*24px\);[^}]*width:\s*fit-content;[^}]*box-sizing:\s*border-box;[^}]*pointer-events:\s*auto;/);
  assert.match(shellNode.innerHTML, /class="gemx-toast-viewport"\s+id="gxToastViewport"/);

  hud.bridgeOnline = true;
  const sampleBlock = { blockId: "blk-sid-1", turnNumber: 2, rawText: "[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]" };
  await hud._handleCaptureApply(sampleBlock);
  assert.equal(ingestCalls.length, 1);
  assert.equal(ingestCalls[0].opts.sprintId, null);

  hud.sprintController.state.plan = { sprint_id: "sprint-2c-r4b-clean-ledger-v1-12-9", title: "2C-R4b", batches: [], authorizedControlPlaneFiles: [] };
  await hud._handleCaptureApply({ ...sampleBlock, blockId: "blk-sid-2", turnNumber: 3 });
  assert.equal(ingestCalls.length, 2);
  assert.equal(ingestCalls[1].opts.sprintId, "sprint-2c-r4b-clean-ledger-v1-12-9");
});

test("test_mount_compactActionsRailAndShortcuts", async () => {
  const { GemxHudView } = await import("../../../../lib/javascript/mxy/chatx/GemxHudView.js");
  const { SeedHudRenderer } = await import("../../../../lib/javascript/mxy/chatx/SeedHudRenderer.js");
  const { ArchiveHudController } = await import("../../../../lib/javascript/mxy/chatx/ArchiveHudController.js");

  const winKeyListeners = [];
  const winMock = {
    location: { pathname: "/app/chat_compact_rail" },
    addEventListener(type, fn) {
      if (type === "keydown") winKeyListeners.push(fn);
    },
    removeEventListener() {},
  };

  const idMap = new Map();
  const makeHudEl = (tag = "div", id = "") => {
    const listeners = {};
    const attrs = {};
    const classes = new Set();
    const node = {
      tagName: tag.toUpperCase(),
      id,
      type: "",
      value: "",
      textContent: "",
      title: "",
      style: {},
      parentNode: null,
      parentElement: null,
      children: [],
      _className: "",
      get className() { return this._className; },
      set className(v) {
        this._className = String(v || "");
        classes.clear();
        for (const c of this._className.split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add: (...cs) => { for (const c of cs) classes.add(c); node._className = Array.from(classes).join(" "); },
        remove: (...cs) => { for (const c of cs) classes.delete(c); node._className = Array.from(classes).join(" "); },
        toggle: (c, f) => {
          const want = f === undefined ? !classes.has(c) : Boolean(f);
          if (want) classes.add(c); else classes.delete(c);
          node._className = Array.from(classes).join(" ");
          return want;
        },
        contains: (c) => classes.has(c),
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      appendChild(ch) {
        if (ch.parentNode?.children) ch.parentNode.children = ch.parentNode.children.filter((x) => x !== ch);
        ch.parentNode = this; ch.parentElement = this;
        this.children.push(ch);
        if (ch.id) idMap.set(ch.id, ch);
        return ch;
      },
      insertBefore(ch, ref) {
        if (ch.parentNode?.children) ch.parentNode.children = ch.parentNode.children.filter((x) => x !== ch);
        ch.parentNode = this; ch.parentElement = this;
        const i = this.children.indexOf(ref);
        if (i >= 0) this.children.splice(i, 0, ch); else this.children.push(ch);
        if (ch.id) idMap.set(ch.id, ch);
        return ch;
      },
      remove() {
        if (this.parentNode?.children) this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
        this.parentNode = null; this.parentElement = null;
      },
      focus() {},
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      removeEventListener() {},
      click() { for (const fn of listeners.click || []) fn({ target: this, stopPropagation() {} }); },
      querySelector(sel) {
        if (sel.startsWith("#")) return idMap.get(sel.slice(1)) || null;
        return null;
      },
    };
    if (id) idMap.set(id, node);
    return node;
  };

  const shadowRoot = makeHudEl("div", "shadow");
  const getOrCreateId = (id, tag = "button") => idMap.get(id) || makeHudEl(tag, id);
  const railEl = getOrCreateId("gxRail", "div");
  for (const [id, txt] of [
    ["gxDot", ""], ["gxBand", "0 tok"], ["gxTurnLbl", "T0/0"],
    ["gxBtnTop", "⤒"], ["gxBtnPrev", "◀"], ["gxBtnReply", "⬇"], ["gxBtnNext", "▶"],
    ["gxBtnTriage", "Triage"], ["gxBtnToc", "TOC"], ["gxBtnKv", "KV"], ["gxBtnMin", "—"],
  ]) {
    const el = getOrCreateId(id, id.startsWith("gxBtn") ? "button" : "span");
    el.textContent = txt;
    railEl.appendChild(el);
  }
  const hdrBar = getOrCreateId("gxDrawerHdrBar", "div");
  hdrBar.appendChild(getOrCreateId("gxKvAutoAttachWrap", "span"));
  hdrBar.appendChild(getOrCreateId("gxBtnRefreshBridge", "button"));
  for (const id of [
    "gxToastViewport", "gxQuotaToast", "gxQuotaMsg", "gxBtnSendAnyway", "gxBtnStripAndSend",
    "gxBtnDismissQuota", "gxTestToast", "gxTestMsg", "gxBtnAttachTest", "gxBtnDismissTest",
    "gxAbortToast", "gxAbortMsg", "gxBtnAbortStage", "gxBtnAbortSend", "gxBtnDismissAbort",
    "gxNoticeToast", "gxNoticeMsg", "gxBtnDismissNotice", "gxDrawer", "gxDrawerTitle",
    "gxDrawerBody", "gxSelAutoAttach", "gxBtnCloseDrawer",
  ]) {
    getOrCreateId(id, "div");
  }
  shadowRoot.getElementById = (id) => idMap.get(id) || null;

  const docMock = {
    body: makeHudEl("body"),
    activeElement: null,
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) {
      const el = makeHudEl(tag);
      if (tag === "div") el.attachShadow = () => shadowRoot;
      return el;
    },
  };

  const hud = new GemxHudView({ doc: docMock, win: winMock, sessionStore: null, chromeStorage: null });
  assert.equal(hud.mount(), true);

  const seedRenderer = new SeedHudRenderer({ doc: docMock });
  hud.mountSeedControls(seedRenderer);
  const archiveCtrl = new ArchiveHudController({ doc: docMock, win: winMock, hud });
  archiveCtrl.mountRailControls(hud.els.rail, hud.els.btnToc);
  hud.archiveController = archiveCtrl;

  const railChildIds = hud.els.rail.children.map((c) => c.id);
  for (const movedId of ["gxBtnTriage", "gxBtnToc", "gxBtnKv", "gxBtnRestoreDraft", "gxBtnIssue", "gxBtnTestUi", "gxBtnSeed", "gxBtnInsertPrompt", "gxBtnCapturePage", "gxBtnHarvestChat"]) {
    assert.equal(railChildIds.includes(movedId), false);
  }
  assert.equal(railChildIds.includes("gxActionsWrap"), true);
  assert.deepEqual(
    hud.els.actionsMenu.children.map((c) => c.id),
    [
      "gxBtnSeed", "gxBtnInsertPrompt", "gxBtnCapturePage", "gxBtnHarvestChat",
      "gxBtnTriage", "gxBtnToc", "gxBtnKv", "gxBtnRestoreDraft",
      "gxBtnIssue", "gxBtnTestUi", "gxBtnShortcuts",
    ]
  );

  const qlEditor = makeHudEl("div");
  qlEditor.className = "ql-editor";
  qlEditor.setAttribute("contenteditable", "true");

  for (const fn of winKeyListeners) fn({ key: "?", code: "Slash", shiftKey: true, target: qlEditor });
  assert.equal(hud.shortcutModal.isOpen(), false);

  for (const fn of winKeyListeners) fn({ key: "?", code: "Slash", shiftKey: true, target: docMock.body });
  assert.equal(hud.shortcutModal.isOpen(), true);

  for (const fn of winKeyListeners) fn({ key: "Escape", code: "Escape", target: docMock.body });
  assert.equal(hud.shortcutModal.isOpen(), false);

  for (const fn of winKeyListeners) fn({ key: "?", code: "Slash", altKey: true, shiftKey: true, target: qlEditor });
  assert.equal(hud.shortcutModal.isOpen(), true);
});

test("test_pollBridgeStatus_scopeAndYoloGuard", async () => {
  const Ctrl = SprintController;
  let currentPath = "/app/chat-beta", composerDraft = "Wait, do not auto-launch sprint while I am typing!";
  let statusLastTestRun = { mtime: 1765500100, ok: false, acknowledged: false, failed_projects: ["tasks"], summary: "FAIL: Chat Alpha failure", origin_tab_id: 210, origin_session_id: "gemx:210", origin_chat_scope: "/app/chat-alpha" };
  let statusPendingQuarantine = { quarantine_id: "gemx_210_t9_abcdef", status: "pending", turn_index: 9, staged_files: ["agent/bin/a.py"] };
  const mockEditor = { get innerText() { return composerDraft; }, get textContent() { return composerDraft; } };
  const relayMsgs = [], hbMsgs = [];
  const sampleTelem = { tab_count: 2, stale_tab_count: 0, tab: { tab_id: 210, title: "todo: Sprint CHELAX-TABS", sprint_id: "CHELAX-TABS", sprint_status: "RUNNING", js_heap_used_mb: 100, windows: { "1m": { commands: { count: 2, avg_wall_ms: 45, avg_cpu_ms: 8 }, polls: { count: 9, avg_wall_ms: 1.2, avg_cpu_ms: 0.2 } } } } };
  const hud = new GemxHudView({
    tabId: 210,
    doc: { title: "todo: Sprint CHELAX-TABS", getElementById: () => null, createElement: (t) => makeDomNode(t), querySelector: (sel) => (String(sel).includes("ql-editor") ? mockEditor : null) },
    win: { location: { get pathname() { return currentPath; } }, performance: { memory: { usedJSHeapSize: 104857600, jsHeapSizeLimit: 4294967296 } } },
    bridge: {
      tabId: 210, sessionId: "gemx:210", getChatScope: () => currentPath,
      async getStatus() { return { ok: true, status: 200, data: { active_version: 11, last_test_run: statusLastTestRun, pending_quarantine: statusPendingQuarantine, tab_telemetry: sampleTelem } }; },
      async listWorkspaceFiles() { return { ok: true, status: 200, data: { files: [] } }; },
      async sprintLedger() { return { ok: true, data: {} }; },
      async reconcileSprint() { return { ok: true, data: { verified_files: [], missing_files: ["chatx/lib/X.js"], pending_parts: [] } }; },
    },
    runtimeMessenger: async (msg) => {
      relayMsgs.push(msg);
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) return { ok: true, baseline: { userCount: 1, modelCount: 1, lastTurnFp: { count: 1, tail: "" }, ts: 1 } };
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) return { ok: false, staged: true, sent: false, statusCode: "QUOTA_DOWNGRADED", quotaDowngraded: true };
      return { ok: true };
    },
  });
  hud.telemetryMessenger = (msg) => { hbMsgs.push(msg); return Promise.resolve({ ok: true }); };
  hud.els = {
    rail: makeDomNode("div"), dot: makeDomNode("span"), band: makeDomNode("span"), turnLbl: makeDomNode("span"),
    quotaToast: makeDomNode("div"), quotaMsg: makeDomNode("span"), btnSendAnyway: makeDomNode("button"),
    btnStripAndSend: makeDomNode("button"), btnDismissQuota: makeDomNode("button"), testToast: makeDomNode("div"),
    testMsg: makeDomNode("span"), btnAttachTest: makeDomNode("button"), btnDismissTest: makeDomNode("button"),
    noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span"), btnDismissNotice: makeDomNode("button"),
  };
  await hud.pollBridgeStatus(false);
  assert.equal(hud.els.testToast.classList.contains("visible"), false);
  assert.equal(hud.pendingQuarantine?.quarantineId, "gemx_210_t9_abcdef");
  assert.ok(hud.els.dot.title.includes("gemclaw bridge online (v11)") && hud.els.dot.title.includes("JS Heap: 100.0 MB") && hud.els.dot.title.includes("Live Tabs: 2") && hud.els.dot.title.includes("1m: cmd=2"));
  assert.ok(hbMsgs.some((m) => m.type === "GEMX_TAB_TELEMETRY_HEARTBEAT" && m.telemetry?.title === "todo: Sprint CHELAX-TABS" && m.telemetry?.js_heap?.usedJSHeapSize === 104857600));
  assert.equal(relayMsgs.length, 0);
  statusLastTestRun = { ...statusLastTestRun, mtime: 1765500200, origin_chat_scope: "/app/chat-beta" };
  await hud.pollBridgeStatus(false);
  assert.equal(hud.els.testToast.classList.contains("visible"), true);
  currentPath = "/app/chat-gamma"; statusLastTestRun = null; statusPendingQuarantine = null;
  await hud.pollBridgeStatus(false);
  assert.equal(hud.els.testToast.classList.contains("visible"), false);
  assert.equal(hud.pendingQuarantine, null);

  const validManifestRaw = ["[SPRINT]", JSON.stringify({ sprint_id: "sp-yolo-guard", title: "YOLO Guard Test", target_projects: ["chatx"], batches: [{ id: "B1", title: "Batch 1", gear: "MED", expected_files: ["chatx/lib/X.js"], run_tests: true, prompt: "Build X" }] }), "[/SPRINT]"].join("\n");
  const sprintBlockMeta = GemxConfig.inspectCapturePayload(validManifestRaw);
  const makeManifestTurn = (num) => ({ turnNumber: num, isStreaming: false, failureVerdict: { isFailed: false }, captureBlocks: [{ blockId: `blk-sp-t${num}`, turnNumber: num, rawText: validManifestRaw, ...sprintBlockMeta }] });
  const ctrl = hud.sprintController;
  ctrl.yoloAutoStart = true;
  hud.turns = [makeManifestTurn(1)];
  hud._checkTurnZeroSprintYolo();
  await Promise.resolve();
  assert.equal(ctrl.state.status, Ctrl.STATUS.IDLE);
  const blockedByComposer = await ctrl.evaluateTurnZeroYolo([makeManifestTurn(1)], { bridgeOnline: true, compactedDetected: false, composerText: composerDraft });
  assert.equal(blockedByComposer.started, false); assert.equal(blockedByComposer.reason, "composer_has_user_text");
  composerDraft = "";
  const blockedByTurnCount = await ctrl.evaluateTurnZeroYolo([{ turnNumber: 1, isStreaming: false, captureBlocks: [] }, { turnNumber: 2, isStreaming: false, captureBlocks: [] }, makeManifestTurn(3)], { bridgeOnline: true, compactedDetected: false, composerText: "" });
  assert.equal(blockedByTurnCount.started, false); assert.equal(blockedByTurnCount.reason, "exceeds_turn_zero_window");
  ctrl.state.seedManifest = { sprint_id: "sp-yolo-guard", title: "Seeded", target_projects: ["chatx"] };
  assert.equal(ctrl.hasSeed(), true);
  const allowedWithSeed = await ctrl.evaluateTurnZeroYolo([{ turnNumber: 1, isStreaming: false, captureBlocks: [] }, { turnNumber: 2, isStreaming: false, captureBlocks: [] }, makeManifestTurn(3)], { bridgeOnline: true, compactedDetected: false, composerText: "ignored when seeded" });
  assert.equal(allowedWithSeed.started, true); assert.equal(ctrl.state.status, Ctrl.STATUS.PAUSED_QUOTA);
  ctrl.resetSprint(); relayMsgs.length = 0;
  const allowedTurn2Empty = await ctrl.evaluateTurnZeroYolo([{ turnNumber: 1, isStreaming: false, captureBlocks: [] }, makeManifestTurn(2)], { bridgeOnline: true, compactedDetected: false, composerText: "\n" });
  assert.equal(allowedTurn2Empty.started, true);
  const keepAwakeEvents = relayMsgs.filter((m) => m.type === GemxConfig.MSG.SYNC_TAB_KEEP_AWAKE);
  assert.ok(keepAwakeEvents.some((e) => e.active === true && e.explicitStart === true));
  assert.ok(keepAwakeEvents.some((e) => e.active === false));
});

test("test_dismissTestFailureToast_seqAndAutoHide", async () => {
  const acked = [];
  let statusPayload = {
    active_version: 11, ingest_seq: 3,
    last_test_run: { mtime: 100.1, test_run_id: 4, ingest_seq: 3, ok: false, acknowledged: false, failed_projects: ["chatx"], summary: "FAIL: B8", origin_chat_scope: "/app/c-b8" },
  };
  let nextIngestData = { ingest_seq: 4, counts: { PATCH: 1 }, test_result: { ran: true, ok: true, test_run_id: 7, ingest_seq: 4, projects: ["chatx"], meta: { mtime: 105.0, test_run_id: 7, ingest_seq: 4, ok: true } } };
  const hud = new GemxHudView({
    tabId: 312, doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/c-b8" } }, sessionStore: null,
    bridge: {
      tabId: 312, getChatScope: () => "/app/c-b8",
      async getStatus() { return { ok: true, status: 200, data: statusPayload }; },
      async listWorkspaceFiles() { return { ok: true, status: 200, data: { files: [] } }; },
      async ackTestRun(p) { acked.push(p); return { ok: true }; },
      async ingestCapture() { return { ok: true, status: 200, data: nextIngestData }; },
    },
  });
  hud.bridgeOnline = true;
  hud.els = { dot: makeDomNode("span"), testToast: makeDomNode("div"), testMsg: makeDomNode("span"), noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span") };
  hud.els.testToast.inert = true;

  await hud.pollBridgeStatus(false);
  assert.deepEqual([hud.els.testToast.classList.contains("visible"), hud.els.testToast.inert, hud.pendingFailedTestMeta?.test_run_id], [true, false, 4]);
  assert.equal(hud.dismissTestFailureToast({ ackServer: false }), false, "Idle unacked failure stays visible");

  Object.assign(hud.sprintController.state, { inTestRepair: true, status: SprintController.STATUS.RUNNING });
  hud.sprintController._emitStateChange();
  assert.deepEqual([hud.els.testToast.classList.contains("visible"), hud.pendingFailedTestMeta, acked.at(-1)?.test_run_id], [false, null, 4]);

  Object.assign(hud.sprintController.state, { inTestRepair: false, status: SprintController.STATUS.RUNNING });
  statusPayload = { active_version: 11, ingest_seq: 4, last_test_run: { ...statusPayload.last_test_run, mtime: 101.0, test_run_id: 5, ingest_seq: 2 } };
  await hud.pollBridgeStatus(false);
  assert.equal(hud.els.testToast.classList.contains("visible"), false, "Superseded ingest_seq failure must not surface");

  statusPayload = { active_version: 11, ingest_seq: 4, last_test_run: { ...statusPayload.last_test_run, mtime: 102.0, test_run_id: 6, ingest_seq: 4 } };
  await hud.pollBridgeStatus(false);
  assert.equal(hud.els.testToast.classList.contains("visible"), false, "Hidden while sprint RUNNING");
  Object.assign(hud.sprintController.state, { status: SprintController.STATUS.HALTED_TESTS || "HALTED_TESTS" });
  hud.sprintController._emitStateChange();
  assert.equal(hud.els.testToast.classList.contains("visible"), true, "Halted sprint resurfaces #gxTestToast");
  assert.equal(hud.dismissTestFailureToast({ ackServer: false }), false, "Halted failure resists non-forced dismiss");

  Object.assign(hud.sprintController.state, { status: SprintController.STATUS.COMPLETED });
  hud.sprintController._emitStateChange();
  assert.equal(hud.els.testToast.classList.contains("visible"), true, "Post-sprint COMPLETED keeps #gxTestToast");

  await hud._handleCaptureApply({ blockId: "b8-pass", turnNumber: 4, rawText: "[PATCH:chatx/lib/A.js]\n@@ replace f\nfunction f() {}\n[/PATCH:chatx/lib/A.js]" }, { runTests: true });
  assert.equal(hud.els.testToast.classList.contains("visible"), false, "Passing post-apply tests auto-dismiss toast");
  await hud.pollBridgeStatus(false);
  assert.equal(hud.els.testToast.classList.contains("visible"), false, "Older failed test_run_id 6 must not resurface after run 7");
});

test("test_decorateAbortedTurns_recoveryAndCopy", async () => {
  const docMock = { body: makeDomNode("body"), getElementById: () => null, createElement: (t) => makeDomNode(t) };
  const stagedPrompts = [], stagedSpecs = [], sentMessages = [], verifiedGears = [];
  const hud = new GemxHudView({
    doc: docMock,
    win: { location: { pathname: "/app/wiped-retry-test" } },
    sessionStore: null,
    injector: {
      uploadedRegistry: new Map(),
      promptTemplates: null,
      stageRetryPromptInComposer: async (txt) => stagedPrompts.push(txt),
      stageSpecsInComposer: async (specs, txt) => stagedSpecs.push({ specs, txt }),
    },
    runtimeMessenger: async (msg) => {
      sentMessages.push(msg);
      return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
    },
    onVerifiedEffort: (g) => verifiedGears.push(g),
  });
  hud.els = {
    shell: makeDomNode("div"), rail: makeDomNode("div"), quotaToast: makeDomNode("div"),
    testToast: makeDomNode("div"), noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span"),
    band: makeDomNode("span"), turnLbl: makeDomNode("span"),
  };
  hud.els.shell.appendChild(hud.els.quotaToast);
  hud.els.shell.appendChild(hud.els.testToast);

  hud.recoveryTracker.recordTurnObservation({
    turnNumber: 3, isStreaming: true, promptText: "Refactor GemxHudView retry bar without gear prefix",
    attachedChips: ["sprint_pack.txt"], visibleOutputChars: 920,
    preCodeProse: "Verified root cause in _decorateAbortedTurns at line 1482. Confirmed banner host fallback, audited uncommitted file-spec deduplication, and verified composer retry staging contract.",
  });
  const wipedRespEl = makeDomNode("model-response");
  hud.turns = [
    { turnNumber: 2, isStreaming: false, hasBottomActionBar: true, visibleOutputChars: 120, attachedChips: ["sprint_pack.txt"], captureBlocks: [] },
    {
      turnNumber: 3, isStreaming: false, responseEl: wipedRespEl, promptGear: "NONE",
      promptText: "Refactor GemxHudView retry bar without gear prefix", attachedChips: ["sprint_pack.txt"],
      preCodeProse: "", explicitErrorText: "An error occurred", captureBlocks: [], visibleOutputChars: 17, failureVerdict: null,
    },
  ];

  hud._decorateAbortedTurns();
  const bar = wipedRespEl.querySelector('[data-gemx-recovery="turn-3"]');
  assert.ok(bar, "Expected in-page recovery bar on wiped turn");
  const btns = bar.children.filter((c) => c.tagName === "BUTTON");
  assert.deepEqual(btns.map((b) => b.textContent), ["🔁 Retry w/ Pre-Wipe Draft", "🚀 Retry w/ Draft & Send", "Copy Error"]);
  assert.equal(hud.els.abortToast.classList.contains("visible"), true);
  assert.match(hud.els.abortMsg.textContent, /Turn #3 aborted/);

  await btns[0].clickAsync();
  assert.equal(stagedPrompts.length, 1);
  assert.match(stagedPrompts[0], /IMPORTANT: The previous attempt failed due to/);
  assert.match(stagedPrompts[0], /Please emit the complete Mode B block directly\./);
  assert.match(stagedPrompts[0], /Verified root cause in _decorateAbortedTurns at line 1482\./);
  assert.equal(hud.els.abortToast.classList.contains("visible"), false);

  await btns[1].clickAsync();
  assert.equal(sentMessages.length, 1);
  assert.deepEqual([sentMessages[0].type, sentMessages[0].gear, sentMessages[0].shouldSend], [GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, "MED", true]);
  assert.deepEqual(sentMessages[0].fileSpecs, [], "Must NEVER duplicate previously attached chips");
  assert.deepEqual(verifiedGears, ["MED"]);

  hud.sprintController.state.plan = {
    sprint_id: "sp-b4", title: "B4 Retry", target_projects: ["chatx"], currentBatchIndex: 0, tier: "standard",
    batches: [{ id: "B4-retry-ui", title: "Retry UI", gear: "HIGH", model: "4 Carbon", tier: "frontier", expected_files: ["chatx/manifest.json"], prompt: "Go" }],
  };
  hud.sprintController.state.lastOutbound = {
    outboundKind: "batch_step", model: "4 Carbon", tier: "frontier",
    fileSpecs: [{ name: "sprint_pack.txt", content: "old" }, { name: "b4_retry_pack.txt", content: "fresh" }],
  };
  hud.sprintController.state.status = SprintController.STATUS.PAUSED_STREAM_ERROR;
  const userHostWrap = makeDomNode("div"), userOnlyEl = makeDomNode("user-query");
  userHostWrap.appendChild(userOnlyEl);
  const turn4 = {
    turnNumber: 4, isStreaming: false, userEl: userOnlyEl, responseEl: null, promptGear: "HIGH",
    promptText: "[HIGH]\n### AUTO-SPRINT BATCH B4-retry-ui", explicitErrorText: "An error occurred", captureBlocks: [],
    preCodeProse: "Pre-wipe Sprint B4 outline. Audited manifest.json permissions, verified retry banner userEl host fallback, and prepared complete batch diff without repeating prior analysis.",
    failureVerdict: { isFailed: true, reasonCode: "EXPLICIT_ERROR", reasonLabel: 'Stream error ("An error occurred")' },
  };
  hud.turns.push(turn4);

  hud._decorateAbortedTurns();
  assert.ok(userHostWrap.querySelector('[data-gemx-recovery="turn-4"]'), "Falls back to userEl parent when responseEl was wiped");
  assert.equal(hud.els.abortToast.classList.contains("visible"), true);
  hud.els.btnAbortSend.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentMessages.length, 2);
  assert.deepEqual([sentMessages[1].gear, sentMessages[1].model, sentMessages[1].tier, sentMessages[1].allowFamilySwitch], ["HIGH", "4 Carbon", "frontier", true]);
  assert.deepEqual(sentMessages[1].fileSpecs.map((s) => s.name), ["b4_retry_pack.txt"]);
  assert.match(sentMessages[1].prompt, /Please emit Batch B4-retry-ui\./);
  assert.match(sentMessages[1].prompt, /Pre-wipe Sprint B4 outline\./);

  const stage4 = await hud._triggerAbortedTurnRetry(turn4, false);
  assert.deepEqual([stage4.ok, stage4.sent, stage4.model, stage4.tier], [true, false, "4 Carbon", "frontier"]);
  assert.equal(stagedSpecs.length, 1);
  assert.deepEqual(stagedSpecs[0].specs.map((s) => s.name), ["b4_retry_pack.txt"]);
});

test("test_scrollToChatTop_resetsActiveIndex", () => {
  const tops = [];
  const hud = new GemxHudView({ doc: { getElementById: () => null }, win: { scrollTo: ({ top }) => tops.push(top) } });
  hud.activeTurnIndex = 2;
  hud.scrollToChatTop();
  assert.equal(hud.activeTurnIndex, -1);
  hud.turns = [{ turnNumber: 1 }, { turnNumber: 2 }];
  hud.activeTurnIndex = 1;
  hud.scrollToChatTop();
  assert.equal(hud.activeTurnIndex, 0);
  assert.deepEqual(tops, [0, 0]);
});

test("test_computeScrollTargetTurnIndex_prevInView", () => {
  const turns = [{ turnNumber: 1 }, { turnNumber: 2 }];
  assert.equal(GemxHudView.computeScrollTargetTurnIndex(turns, 1, "prev", true), 1);
  assert.equal(GemxHudView.computeScrollTargetTurnIndex(turns, 1, "prev", false), 0);
});

test("test_computeReplyTargetTurnIndex_advances", () => {
  const turns = [{ turnNumber: 1, responseEl: {} }, { turnNumber: 2, responseEl: {} }];
  assert.equal(GemxHudView.computeReplyTargetTurnIndex(turns, 0, true), 0);
  assert.equal(GemxHudView.computeReplyTargetTurnIndex(turns, 0, false), 1);
});

test("test_computeScrollTargetTurnIndex_bounds", () => {
  assert.equal(GemxHudView.computeScrollTargetTurnIndex([], 0, "next", false), -1);
  assert.equal(GemxHudView.computeScrollTargetTurnIndex([{}, {}], 0, "next", false), 1);
});

test("test_setAutoAttachMode_normalizesMode", async () => {
  const hud = new GemxHudView({ doc: { getElementById: () => null }, win: { location: { pathname: "/app/a" } } });
  await hud.setAutoAttachMode("send");
  assert.equal(hud.autoAttachMode, "send");
});

test("test_hideQuotaOverrideToast_clearsPending", () => {
  const hud = new GemxHudView({ doc: { getElementById: () => null }, win: { location: { pathname: "/app/q" } } });
  hud.els = { quotaToast: makeDomNode("div") };
  hud.pendingQuotaOverride = { gear: "HIGH" };
  hud.hideQuotaOverrideToast();
  assert.equal(hud.pendingQuotaOverride, null);
});

test("test_showQuotaOverrideToast_gearLockAndPill", async () => {
  const { QuotaHudPillController } = await import("../../../../lib/javascript/mxy/chatx/QuotaHudPillController.js");
  let liveQuotaStatus = null;
  const docStub = { getElementById: () => null, createElement: (t) => makeDomNode(t) };
  const hud = new GemxHudView({
    doc: docStub, win: { location: { pathname: "/u/0/app/chat_gear_lock" } }, sessionStore: null,
    bridge: {
      async getStatus() { return { ok: true, status: 200, data: { active_version: 11, quota_status: liveQuotaStatus } }; },
      async listWorkspaceFiles() { return { ok: true, status: 200, data: { files: [] } }; },
    },
  });
  hud.els = {
    rail: makeDomNode("div"), dot: makeDomNode("span"), band: makeDomNode("span"), turnLbl: makeDomNode("span"),
    quotaToast: makeDomNode("div"), quotaMsg: makeDomNode("span"), noticeToast: makeDomNode("div"),
    noticeMsg: makeDomNode("span"), testToast: makeDomNode("div"),
  };
  hud.els.rail.appendChild(hud.els.band);
  hud.els.rail.appendChild(hud.els.turnLbl);

  const fixedNow = Date.parse("2026-12-07T15:00:00Z");
  const quotaPill = new QuotaHudPillController({ doc: docStub, win: hud.win, nowFn: () => fixedNow });
  quotaPill.mount(hud.els.rail, { beforeEl: hud.els.turnLbl });
  hud.quotaPillController = quotaPill;
  assert.equal(quotaPill.pillEl.textContent, "-- / --");

  hud.showQuotaOverrideToast({
    gear: "HIGH", statusCode: GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED,
    activeSummary: "4 Carbon / Low", logMsg: "Thinking level 'High' is disabled/locked in gem-menu.",
  });
  assert.equal(hud.pendingQuotaOverride.statusCode, "ERROR_QUOTA_GEAR_LOCKED");
  assert.equal(hud.pendingQuotaOverride.quotaDowngraded, true);
  assert.equal(hud.pendingQuotaOverride.quotaGearLocked, true);
  assert.equal(hud.els.quotaToast.classList.contains("visible"), true);
  assert.match(hud.els.quotaMsg.textContent, /gear locked near quota limit/);

  hud.showQuotaOverrideToast({ gear: "MED", statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED, activeSummary: "2.5 Flash" });
  assert.equal(hud.pendingQuotaOverride.quotaGearLocked, false);
  assert.match(hud.els.quotaMsg.textContent, /quota-downgraded/);

  liveQuotaStatus = {
    account_slot: 0,
    primary: { accountSlot: 0, fiveHourPct: 92, fiveHourResetAt: fixedNow + 30 * 60 * 1000, weeklyPct: 18, weeklyResetAt: fixedNow + 3 * 86400 * 1000, sampledAt: fixedNow },
    accounts: {},
  };
  await hud.pollBridgeStatus(false);
  assert.equal(quotaPill.pillEl.textContent, "92% / 18%");
  assert.equal(quotaPill.pillEl.getAttribute("data-quota-tone"), "red");
  assert.match(quotaPill.pillEl.title, /resets in 30m/);
});

test("test_syncAriaHiddenWithInert_hudSurfaces", async () => {
  const mem = new Map(), sessionStore = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const makeMountCtx = (pathname, opts = {}) => {
    const idMap = new Map(), shadow = makeDomNode("shadow-root");
    shadow.getElementById = (id) => idMap.get(id) || (idMap.set(id, Object.assign(makeDomNode(id.startsWith("gxBtn") ? "button" : id.startsWith("gxSel") ? "select" : "div"), { id })), idMap.get(id));
    for (const id of ["gxBtnToc", "gxBtnKv", "gxBtnMin"]) shadow.getElementById("gxRail").appendChild(shadow.getElementById(id));
    shadow.getElementById("gxDrawerHdrBar").appendChild(shadow.getElementById("gxKvAutoAttachWrap"));
    shadow.getElementById("gxDrawerHdrBar").appendChild(shadow.getElementById("gxBtnRefreshBridge"));
    const docMock = { body: makeDomNode("body"), activeElement: null, getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, createElement(tag) { const el = makeDomNode(tag); if (tag === "div") el.attachShadow = () => shadow; return el; } };
    const winMock = { location: { pathname }, addEventListener() {}, removeEventListener() {} };
    const hud = new GemxHudView({ doc: docMock, win: winMock, sessionStore, ...opts });
    return { hud, docMock, winMock };
  };
  const stagedCalls = [], ackCalls = [];
  const { hud, docMock, winMock } = makeMountCtx("/app", {
    tabId: 88,
    bridge: { tabId: 88, async ackTestRun(p) { ackCalls.push(p); return { ok: true }; } },
    injector: { uploadedRegistry: new Map(), async stageLatestTestFailureLog(g, o) { stagedCalls.push({ g, o }); return {}; } },
  });
  assert.equal(hud.mount(), true);
  assert.deepEqual([hud.hostEl.getAttribute("aria-hidden"), hud.els.drawer.inert, hud.els.testToast.inert, hud.els.abortToast.inert], ["false", true, true, true]);
  let blurred = 0;
  hud.els.drawer.appendChild(hud.els.btnCloseDrawer);
  hud.els.btnCloseDrawer.blur = () => { blurred += 1; };
  hud.toggleDrawer("toc");
  assert.equal(hud.els.drawer.inert, false);
  docMock.activeElement = hud.els.btnCloseDrawer;
  hud.toggleDrawer(null);
  assert.deepEqual([blurred, hud.els.drawer.inert, hud.els.drawer.getAttribute("aria-hidden")], [1, true, "true"]);
  hud.showNotice("Ready", false);
  assert.deepEqual([hud.els.noticeToast.getAttribute("aria-hidden"), hud.els.noticeToast.inert], ["false", false]);
  hud.showQuotaOverrideToast({ gear: "HIGH", statusCode: "QUOTA_DOWNGRADED" });
  assert.deepEqual([hud.els.noticeToast.inert, hud.els.quotaToast.inert], [true, false]);
  hud.hideQuotaOverrideToast();
  assert.equal(hud.els.quotaToast.inert, true);
  hud._surfaceFailedTestRun({ ok: false, test_run_id: 12, mtime: 400, origin_chat_scope: "/app/scoped88", failed_projects: ["chatx"], summary: "FAIL" }, { verifiedScope: true });
  assert.deepEqual([hud.els.testToast.classList.contains("visible"), hud.els.testToast.inert], [true, false]);
  hud.els.btnAttachTest.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([stagedCalls[0]?.o?.chat_scope, stagedCalls[0]?.o?.pathname, ackCalls[0]?.chat_scope, hud.els.testToast.inert], ["/app/scoped88", "/app", "/app/scoped88", true]);
  hud.turns = [{ turnNumber: 2, isStreaming: false, explicitErrorText: "An error occurred", failureVerdict: { isFailed: true, reasonCode: "EXPLICIT_ERROR", reasonLabel: "An error occurred" }, captureBlocks: [] }];
  assert.equal(hud._syncLatestAbortedTurnToast(), true);
  assert.deepEqual([hud.els.abortToast.classList.contains("visible"), hud.els.abortToast.inert], [true, false]);
  hud.els.btnDismissAbort.click();
  assert.deepEqual([hud.els.abortToast.classList.contains("visible"), hud.els.abortToast.inert], [false, true]);
  winMock.location.pathname = "/app/chat_migrated";
  hud.refreshFromDom();
  const { hud: hud2 } = makeMountCtx("/app/chat_migrated");
  assert.equal(hud2.mount(), true);
  hud2.turns = hud.turns;
  assert.equal(hud2._syncLatestAbortedTurnToast(), false);
});

test("test_computeReplyTargetTurnIndex_emptyAndEnd", () => {
  assert.equal(GemxHudView.computeReplyTargetTurnIndex([], 0, false), -1);
  assert.equal(GemxHudView.computeReplyTargetTurnIndex([{}], 0, true), 0);
});

test("test_pollBridgeStatus_offlineGemclawServeNotice", async () => {
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/offline-check" } }, sessionStore: null,
    bridge: { async getStatus() { return { ok: false, offline: true, error: "ECONNREFUSED" }; } },
  });
  hud.els = { dot: makeDomNode("span") };
  await hud.pollBridgeStatus(false);
  assert.equal(hud.bridgeOnline, false);
  assert.equal(hud.els.dot.className, "gemx-dot offline");
  assert.match(hud.els.dot.title, /make gemclaw-serve/);
});

test("test_toggleDrawer_persistsAcrossTurnsAndSpa", () => {
  const storeMap = new Map();
  const sessionStore = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
  };

  const docListeners = {};
  const winListeners = {};
  const loc = { pathname: "/u/1/app" };

  const buildMountedHud = () => {
    const idMap = new Map();
    const shadow = makeDomNode("shadow-root");
    shadow.getElementById = (id) => {
      if (!idMap.has(id)) {
        const n = makeDomNode(id.startsWith("gxBtn") ? "button" : id.startsWith("gxSel") ? "select" : "div");
        n.id = id;
        idMap.set(id, n);
      }
      return idMap.get(id);
    };
    const rail = shadow.getElementById("gxRail");
    rail.appendChild(shadow.getElementById("gxBtnToc"));
    rail.appendChild(shadow.getElementById("gxBtnKv"));
    rail.appendChild(shadow.getElementById("gxBtnMin"));
    const hdr = shadow.getElementById("gxDrawerHdrBar");
    hdr.appendChild(shadow.getElementById("gxKvAutoAttachWrap"));
    hdr.appendChild(shadow.getElementById("gxBtnRefreshBridge"));

    const docMock = {
      body: makeDomNode("body"),
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
      removeEventListener() {},
      createElement(tag) {
        const el = makeDomNode(tag);
        if (tag === "div") el.attachShadow = () => shadow;
        return el;
      },
    };
    const winMock = {
      location: loc,
      addEventListener(t, fn) { (winListeners[t] = winListeners[t] || []).push(fn); },
      removeEventListener() {},
    };
    const hud = new GemxHudView({
      tabId: 404,
      doc: docMock,
      win: winMock,
      sessionStore,
      chromeStorage: null,
    });
    assert.equal(hud.probeController.readController, hud.readController);
    assert.equal(hud.mount(), true);
    return hud;
  };

  const hud = buildMountedHud();
  hud.toggleDrawer("sprint");
  assert.equal(hud.drawerMode, "sprint");
  assert.equal(hud.els.drawer.classList.contains("visible"), true);
  assert.equal(sessionStore.getItem("wmcGemxDrawerMode_v1::tab:404"), "sprint");

  // Open Actions menu and fire synthetic outside click + synthetic Escape (background picker/upload)
  hud.actionsMenu.open();
  assert.equal(hud.actionsMenu.isOpen(), true);
  for (const fn of docListeners.click || []) fn({ target: hud.doc.body, isTrusted: false });
  assert.equal(hud.actionsMenu.isOpen(), false, "Outside click closes #gxActionsMenu");
  assert.equal(hud.drawerMode, "sprint", "Synthetic outside click must NEVER close #gxDrawer");
  assert.equal(hud.els.drawer.classList.contains("visible"), true);

  for (const fn of winListeners.keydown || []) {
    fn({ key: "Escape", code: "Escape", isTrusted: false, target: hud.doc.body });
  }
  assert.equal(hud.drawerMode, "sprint", "Untrusted background Escape must NEVER close #gxDrawer");

  // SPA /app -> /app/{id} promotion preserves open #gxDrawer
  loc.pathname = "/u/1/app/chat_promoted_404";
  hud.refreshFromDom();
  assert.equal(hud.drawerMode, "sprint");
  assert.equal(hud.els.drawer.classList.contains("visible"), true);

  // Remount / page reload restores open drawerMode from sessionStorage
  const reloadedHud = buildMountedHud();
  assert.equal(reloadedHud.drawerMode, "sprint");
  assert.equal(reloadedHud.els.drawer.classList.contains("visible"), true);

  // Explicit user toggle closes #gxDrawer and clears sessionStorage
  reloadedHud.toggleDrawer("sprint");
  assert.equal(reloadedHud.drawerMode, null);
  assert.equal(reloadedHud.els.drawer.classList.contains("visible"), false);
  assert.equal(sessionStore.getItem("wmcGemxDrawerMode_v1::tab:404"), null);
});

test("test_decorateCaptureBlocks_stageFirstCheckboxes", async () => {
  const stagedPayloads = [];
  const sentMessages = [];

  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/chat_stage_first_hud" } },
    sessionStore: null,
    bridge: {
      async runProbe() {
        return {
          ok: true,
          status: 200,
          data: {
            sandbox_mode: "macos-seatbelt-ro",
            results: [{ index: 1, kind: "CMD", returncode: 0 }],
            formatted_reply: "[HIGH]\n### [PROBE] Output",
          },
        };
      },
      async readFiles() {
        return {
          ok: true,
          status: 200,
          data: {
            files: [{ rel_path: "AGENTS.md", exists: true, sha256_12: "112233445566" }],
            formatted_reply: "### [READ] Slice",
          },
        };
      },
    },
    injector: {
      uploadedRegistry: new Map(),
      async stageRetryPromptInComposer(txt) {
        stagedPayloads.push(txt);
      },
    },
    runtimeMessenger: async (msg) => {
      sentMessages.push(msg);
      return { ok: true, sent: true };
    },
  });
  hud.bridgeOnline = true;
  hud.els = { noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span") };

  const mkHostBlock = (id, rawText) => {
    const cb = makeDomNode("code-block");
    const pre = makeDomNode("pre");
    cb.appendChild(pre);
    return {
      cb,
      block: {
        blockId: id,
        turnNumber: 1,
        containerEl: cb,
        preEl: pre,
        rawText,
        lineCount: 6,
        byteCount: rawText.length,
        ...GemxConfig.inspectCapturePayload(rawText),
      },
    };
  };

  const probeItem = mkHostBlock("prb-bar-1", "[PROBE]\ncmd: pwd\n[/PROBE]");
  const readItem = mkHostBlock("rd-bar-1", "[READ]\nAGENTS.md\n[/READ]");
  const resp = makeDomNode("model-response");
  resp.appendChild(probeItem.cb);
  resp.appendChild(readItem.cb);

  hud.turns = [{ turnNumber: 1, isStreaming: false, responseEl: resp, captureBlocks: [probeItem.block, readItem.block] }];
  hud._decorateCaptureBlocks();

  // 1. [PROBE] bar renders unchecked 'Auto-send' immediately before 'Run & Stage'
  const probeBar = probeItem.cb.querySelector('[data-gemx-bottom="prb-bar-1"]');
  const probeRight = probeBar.children[1];
  const probeChkWrap = probeRight.querySelector('[data-probe-autosend-wrap="prb-bar-1"]');
  const probeChk = probeRight.querySelector('[data-probe-autosend="prb-bar-1"]');
  const probeBtn = probeRight.querySelector('[data-probe-primary="prb-bar-1"]');
  assert.ok(probeChkWrap && probeChk && probeBtn);
  assert.equal(probeChk.checked, false);
  assert.equal(probeBtn.textContent, "Run & Stage");
  assert.equal(probeRight.children.indexOf(probeChkWrap) + 1, probeRight.children.indexOf(probeBtn));

  // 2. [READ] bar renders unchecked 'Auto-send' immediately before 'Read & Stage'
  const readBar = readItem.cb.querySelector('[data-gemx-bottom="rd-bar-1"]');
  const readRight = readBar.children[1];
  const readChkWrap = readRight.querySelector('[data-read-autosend-wrap="rd-bar-1"]');
  const readChk = readRight.querySelector('[data-read-autosend="rd-bar-1"]');
  const readBtn = readRight.querySelector('[data-read-primary="rd-bar-1"]');
  assert.ok(readChkWrap && readChk && readBtn);
  assert.equal(readChk.checked, false);
  assert.equal(readBtn.textContent, "Read & Stage");
  assert.equal(readRight.children.indexOf(readChkWrap) + 1, readRight.children.indexOf(readBtn));

  // 3. Stage both blocks into composer without sending
  await probeBtn.clickAsync();
  await readBtn.clickAsync();
  assert.equal(stagedPayloads.length, 2);
  assert.equal(sentMessages.length, 0);

  // 4. Checking 'Auto-send' flips labels to 'Re-run & Send' / 'Re-read & Send' and dispatches STAGE_AND_SEND_IN_TAB
  const probeChk2 = probeItem.cb.querySelector('[data-probe-autosend="prb-bar-1"]');
  probeChk2.checked = true;
  probeChk2.dispatch("change");
  const probeSendBtn = probeItem.cb.querySelector('[data-probe-primary="prb-bar-1"]');
  assert.equal(probeSendBtn.textContent, "Re-run & Send");
  await probeSendBtn.clickAsync();
  assert.equal(sentMessages.length, 1);

  const readChk2 = readItem.cb.querySelector('[data-read-autosend="rd-bar-1"]');
  readChk2.checked = true;
  readChk2.dispatch("change");
  const readSendBtn = readItem.cb.querySelector('[data-read-primary="rd-bar-1"]');
  assert.equal(readSendBtn.textContent, "Re-read & Send");
  await readSendBtn.clickAsync();
  assert.equal(sentMessages.length, 2);
});

test("test_handleAttachRunClick_rateLimitOverrideUi", async () => {
  const relayed = [], savedBounds = { left: 1220, top: 36, width: 820, height: 1000 };
  let nextTabId = 998, limitWindow = false;
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/chat_attach_override_hud" } },
    sessionStore: null,
    bridge: {
      async packFiles() { return { ok: true, status: 200, data: { file_specs: [{ name: "pack.txt", safeName: "pack.txt", content: "# ok\n" }] } }; },
      async getStatus() { return { ok: true, data: {} }; },
      async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
    },
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      if (msg.humanOverride === true || (msg.target === "window" && !limitWindow)) return { ok: true, sent: false, tabId: ++nextTabId };
      return {
        ok: false, rateLimited: true, statusCode: "TAB_SPAWN_RATE_LIMITED", cooldownMs: 222_000,
        error: "TAB_SPAWN_RATE_LIMITED: Max 5 automated Gemini tabs per 10 min reached (retry in 3m 42s).",
      };
    },
  });
  hud.bridgeOnline = true;
  hud.sprintRenderer.windowBoundsCtrl = { isSpawnSelectFocused: () => false, mountControls() {}, async resolveRightWindowPayload() { return { target: "window", spawnMode: "right_docked_window", windowBounds: savedBounds }; } };
  hud.els = { noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span") };
  hud.els.noticeToast.appendChild(hud.els.noticeMsg);

  const rawAttach = "[ATTACH]\n" + JSON.stringify({ target: "new", gear: "HIGH", files: ["AGENTS.md"], prompt: "[HIGH]\nOpen new chat" }) + "\n[/ATTACH]";
  const cb = makeDomNode("code-block"), pre = makeDomNode("pre");
  cb.appendChild(pre);
  const block = { blockId: "att-lim-1", turnNumber: 2, containerEl: cb, preEl: pre, rawText: rawAttach, lineCount: 4, byteCount: rawAttach.length, ...GemxConfig.inspectCapturePayload(rawAttach) };
  const resp = makeDomNode("model-response");
  resp.appendChild(cb);
  hud.turns = [{ turnNumber: 2, isStreaming: false, responseEl: resp, captureBlocks: [block] }];
  hud._decorateCaptureBlocks();

  const limRes = await hud._handleAttachRunClick(block, false);
  assert.equal(limRes.ok, false);
  assert.equal(limRes.rateLimited, true);
  const barOvBtn = cb.querySelector('[data-attach-bar-override="att-lim-1"]');
  const panelOvBtn = cb.querySelector('[data-attach-override-limit="att-lim-1"]');
  const noticeOvBtn = hud.els.noticeToast.querySelector("#gxBtnNoticeOverride");
  assert.ok(barOvBtn && panelOvBtn && noticeOvBtn);
  assert.equal(barOvBtn.textContent, "Open Anyway (Override Limit)");
  assert.equal(noticeOvBtn.textContent, "Open Anyway (Override Limit)");
  await barOvBtn.clickAsync();
  assert.equal(relayed.at(-1).humanOverride, true);
  assert.equal(cb.querySelector('[data-attach-bar-override="att-lim-1"]'), null);
  assert.equal(hud.els.noticeToast.querySelector("#gxBtnNoticeOverride"), null);

  limitWindow = true;
  const rwBtn = cb.querySelector('[data-attach-right-window="att-lim-1"]');
  assert.ok(rwBtn, "Expected Open Right Window button on ATTACH card");
  assert.equal(rwBtn.textContent, "Open Right Window");
  await rwBtn.clickAsync();
  const rwState = hud.attachController.ensureCardState(block);
  assert.equal(rwState.rateLimited, true);
  assert.equal(rwState.lastOpenRightWindow, true);
  assert.equal(rwState.lastSpawnMode, "right_docked_window");
  assert.deepEqual(rwState.lastWindowBounds, savedBounds);
  const rwBarOv = cb.querySelector('[data-attach-bar-override="att-lim-1"]');
  assert.ok(rwBarOv, "Expected bar override button after rate-limited right-window click");
  await rwBarOv.clickAsync();
  assert.equal(relayed.at(-1).humanOverride, true);
  assert.equal(relayed.at(-1).target, "window");
  assert.equal(relayed.at(-1).spawnMode, "right_docked_window");
  assert.deepEqual(relayed.at(-1).windowBounds, savedBounds);
});

test("test_refreshFromDom_yoloSuppressesCardSteal", async () => {
  let standaloneReadCalls = 0;
  let standaloneProbeCalls = 0;
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/chat_b10_yolo_guard" } },
    sessionStore: null,
    yoloAutoStart: true,
    bridge: {
      async readFiles() {
        standaloneReadCalls += 1;
        return { ok: true, status: 200, data: { formatted_reply: "### [READ] stolen" } };
      },
      async runProbe() {
        standaloneProbeCalls += 1;
        return { ok: true, status: 200, data: { formatted_reply: "[HIGH]\n### [PROBE] stolen" } };
      },
    },
  });
  hud.bridgeOnline = true;
  assert.equal(hud.readController.sprintController, hud.sprintController);
  assert.equal(hud.probeController.sprintController, hud.sprintController);

  hud.sprintController.state.seedManifest = {
    sprint_id: "P2.10-SEED",
    title: "YOLO Seed Guard",
    target_projects: ["chatx"],
    autonomy_mode: "yolo",
  };
  hud.sprintController.state.status = SprintController.STATUS.DISCOVERING;

  const rawRead = "[READ]\nAGENTS.md\n[/READ]";
  const readBlk = {
    blockId: "yolo-no-steal-r1",
    turnNumber: 1,
    rawText: rawRead,
    ...GemxConfig.inspectCapturePayload(rawRead),
  };
  hud.turns = [{ turnNumber: 1, isStreaming: false, captureBlocks: [readBlk] }];
  hud.refreshFromDom();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(standaloneReadCalls, 0);
  assert.equal(standaloneProbeCalls, 0);
  assert.equal(hud.readController.hasAutoEvaluated("yolo-no-steal-r1"), false);
  assert.equal(
    hud.readController.shouldAutoEvaluateBlock(hud.turns[0], readBlk, true, true, false),
    false
  );
});

test("test_attachmentGuard_interceptsAndBypassesYolo", async () => {
  const { installPreSendThinkingGuard } = await import("../../../../ext/gemx_bootstrap.js");
  const winListeners = { keydown: [], click: [] };
  const docListeners = { keydown: [], click: [] };
  const body = makeDomNode("body");
  const docRoot = makeDomNode("html");
  let promptVal = "[HIGH]\nI have attached missing_spec.pdf.";
  const editor = makeDomNode("div");
  editor.className = "ql-editor";
  editor.setAttribute("contenteditable", "true");
  Object.defineProperty(editor, "innerText", { get: () => promptVal, set: (v) => { promptVal = v; } });
  Object.defineProperty(editor, "textContent", { get: () => promptVal, set: (v) => { promptVal = v; } });
  editor.closest = (sel) => (String(sel || "").includes("ql-editor") ? editor : null);

  const idNodes = new Map();
  const getIdNode = (id) => {
    if (!idNodes.has(id)) {
      const n = makeDomNode(id.startsWith("gxBtn") ? "button" : id.startsWith("gxSel") ? "select" : "div");
      n.id = id;
      idNodes.set(id, n);
    }
    return idNodes.get(id);
  };
  getIdNode("gxRail").appendChild(getIdNode("gxBtnToc"));
  getIdNode("gxDrawerHdrBar").appendChild(getIdNode("gxBtnRefreshBridge"));

  const docMock = {
    body,
    documentElement: docRoot,
    activeElement: editor,
    getElementById: () => null,
    querySelector: (sel) => (String(sel || "").includes("ql-editor") ? editor : null),
    querySelectorAll: () => [],
    addEventListener: (t, fn) => (docListeners[t] = docListeners[t] || []).push(fn),
    removeEventListener: () => {},
    createElement: (tag) => {
      const el = makeDomNode(tag);
      el.closest = (sel) => {
        for (let cur = el; cur; cur = cur.parentNode) {
          if (String(sel || "").includes("wmc-attach-guard") && cur.getAttribute?.("data-wmc-attach-guard") === "1") return cur;
        }
        return null;
      };
      if (tag === "div") {
        el.attachShadow = () => {
          const sr = makeDomNode("shadow-root");
          sr.getElementById = (id) => getIdNode(id);
          return sr;
        };
      }
      return el;
    },
  };
  const winMock = {
    location: { pathname: "/app/chat_b10_guard" },
    addEventListener: (t, fn) => (winListeners[t] = winListeners[t] || []).push(fn),
    removeEventListener: () => {},
  };

  const relayed = [];
  const hud = new GemxHudView({
    doc: docMock,
    win: winMock,
    sessionStore: null,
    chromeStorage: null,
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, verified: true, sent: true };
    },
  });
  assert.equal(hud.mount(), true);
  const thinkingGuard = installPreSendThinkingGuard({
    doc: docMock,
    win: winMock,
    hud,
    attachmentGuard: hud.attachmentGuard,
    runtimeMessenger: hud.runtimeMessenger,
  });
  assert.equal(thinkingGuard.attachmentGuard, hud.attachmentGuard);

  const fireKey = (key, extra = {}) => {
    const ev = {
      key,
      code: key,
      target: editor,
      defaultPrevented: false,
      immediateStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      stopImmediatePropagation() { this.immediateStopped = true; },
      ...extra,
    };
    for (const fn of [...winListeners.keydown, ...docListeners.keydown]) {
      fn(ev);
      if (ev.immediateStopped) break;
    }
    return ev;
  };

  // 1. Human Enter with missing attachment blocks send before thinking sync and opens modal
  const blockedEv = fireKey("Enter");
  assert.equal(blockedEv.defaultPrevented, true);
  assert.equal(relayed.length, 0);
  assert.ok(body.children.some((c) => c.id === "wmc-prompt-attach-guard-modal"));

  // 2. Force Submit Anyway delegates to thinkingGuard.submitEditorPrompt (syncs HIGH + sends)
  await hud.attachmentGuard.forceSubmitPending();
  assert.ok(relayed.some((m) => m.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB && m.targetLevel === "HIGH"));
  assert.ok(relayed.some((m) => m.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB));

  // 3. Active YOLO sprint bypasses PromptAttachmentGuard without modal
  relayed.length = 0;
  hud.sprintController.state.seedManifest = { sprint_id: "P2.10", autonomy_mode: "yolo" };
  hud.sprintController.state.status = SprintController.STATUS.DISCOVERING;
  const yoloEv = fireKey("Enter");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(body.children.some((c) => c.id === "wmc-prompt-attach-guard-modal"), false);
  assert.equal(yoloEv.defaultPrevented, true);
  assert.ok(relayed.some((m) => m.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB));
  hud.attachmentGuard.uninstall();
});

test("test_handleCaptureApply_422SendErrorToFix", async () => {
  const sentMessages = [];
  const verifiedGears = [];
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t) },
    win: { location: { pathname: "/app/chat_422_send_fix" } },
    sessionStore: null,
    onVerifiedEffort: (g) => verifiedGears.push(g),
    bridge: {
      async ingestCapture() {
        return {
          ok: false,
          status: 422,
          error: "[CLASS_LINE_CEILING_EXCEEDED] GemxHudView.js spans 3095 lines (max 3093).",
          data: {
            ok: false,
            quarantined: true,
            quarantine: { file_count: 1, files_dir: "tasks/data/.quarantine/files", errors_path: "tasks/data/.quarantine/ERRORS.txt" },
            errors: [
              {
                rel_path: "chatx/lib/javascript/mxy/chatx/GemxHudView.js",
                line: 3095,
                message: "[CLASS_LINE_CEILING_EXCEEDED] GemxHudView.js spans 3095 lines (max 3093).",
              },
            ],
          },
        };
      },
      async batchPreflight({ files }) {
        return {
          ok: true,
          data: {
            files: files.map((f) => ({
              rel_path: f,
              exists: true,
              lines: 3093,
              bytes: 152833,
              mandatory_patch: true,
            })),
          },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      sentMessages.push(msg);
      return { ok: true, sent: true };
    },
  });
  hud.bridgeOnline = true;
  hud.els = { noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span") };

  const cb = makeDomNode("code-block");
  const pre = makeDomNode("pre");
  cb.appendChild(pre);
  const resp = makeDomNode("model-response");
  resp.appendChild(cb);
  const block = {
    blockId: "blk-422-fix",
    turnNumber: 3,
    containerEl: cb,
    preEl: pre,
    rawText: "[PATCH:chatx/lib/javascript/mxy/chatx/GemxHudView.js]\n@@ replace GemxHudView.mount\nmount() {}\n[/PATCH:chatx/lib/javascript/mxy/chatx/GemxHudView.js]",
    lineCount: 4,
    byteCount: 132,
    isCaptureBlock: true,
    channels: ["PATCH"],
    filePaths: ["chatx/lib/javascript/mxy/chatx/GemxHudView.js"],
    patchPaths: ["chatx/lib/javascript/mxy/chatx/GemxHudView.js"],
    allTagsClosed: true,
  };
  hud.turns = [{ turnNumber: 3, isStreaming: false, responseEl: resp, captureBlocks: [block] }];

  await hud._handleCaptureApply(block, { runTests: false });
  const qPanel = cb.querySelector('[data-gemx-quarantine="blk-422-fix"]');
  assert.ok(qPanel, "Expected quarantine panel on 422 response");
  const fixBtn = qPanel.querySelector('[data-gemx-send-fix="blk-422-fix"]');
  assert.ok(fixBtn, "Expected 1-click [Send Error to Fix] button on quarantine panel");
  assert.equal(fixBtn.textContent, "[Send Error to Fix]");

  await hud._handleSendQuarantineToFix(block);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, GemxConfig.MSG.STAGE_AND_SEND_IN_TAB);
  assert.equal(sentMessages[0].shouldSend, true);
  assert.match(sentMessages[0].prompt, /\[OO-HEADROOM: 3093 \/ 750L \(\+0 max net lines -- FROZEN MONOLITH\)\]/);
  assert.match(sentMessages[0].prompt, /CLASS_LINE_CEILING_EXCEEDED/);
  assert.deepEqual(verifiedGears, ["MED"]);
});

test("test_stagedDraftRevoke_onMountAndApply", async () => {
  let editorVal = "";
  let chipRemoved = false;
  const chipBtn = { tagName: "BUTTON", getAttribute: (k) => (k === "aria-label" ? "Remove last_test_output.txt" : null), closest: () => null, click() { chipRemoved = true; } };
  const chipEl = { tagName: "DIV", textContent: "last_test_output.txt", getAttribute: (k) => (k === "data-composer-chip" ? "last_test_output.txt" : null), querySelectorAll: () => [chipBtn], querySelector: () => chipBtn, closest: () => null };
  chipBtn.parentElement = chipEl;
  const editor = { tagName: "DIV", className: "ql-editor", children: [], get textContent() { return editorVal; }, get innerText() { return editorVal; }, getAttribute: () => "true", dispatchEvent() {} };
  const tray = { tagName: "DIV", querySelectorAll: (s) => (s.includes("Remove") ? (chipRemoved ? [] : [chipBtn]) : []) };
  const docStub = { getElementById: () => null, createElement: (t) => makeDomNode(t), querySelector: (s) => (s.includes("ql-editor") ? editor : null), querySelectorAll: (s) => (s.includes("rich-textarea") ? [tray] : []) };
  const hud = new GemxHudView({
    doc: docStub, win: { location: { pathname: "/app/chat_self_heal" } }, sessionStore: null,
    injector: { uploadedRegistry: new Map(), stageRetryPromptInComposer: async (txt) => { editorVal = txt; }, stageBugTriageInComposer: async () => ({ prompt: "[HIGH]\nTrack B triage", attachedLog: true, attachedLogName: "last_test_output.txt" }) },
    bridge: { async ingestCapture() { return { ok: true, status: 200, data: { counts: { FILE: 1 } } }; }, async ackTestRun() { return { ok: true }; } },
  });
  hud.bridgeOnline = true;
  hud.els = { shell: makeDomNode("div"), rail: makeDomNode("div"), abortToast: makeDomNode("div"), abortMsg: makeDomNode("span"), noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span"), testToast: makeDomNode("div"), band: makeDomNode("span"), turnLbl: makeDomNode("span") };
  const turn2 = { turnNumber: 2, isStreaming: false, promptText: "[MED]\nDo B1", preCodeProse: "Notes", explicitErrorText: "Stream cut", captureBlocks: [] };
  hud.turns = [turn2];
  await hud._triggerAbortedTurnRetry(turn2, false);
  assert.equal(StagedDraftRevoker.getAutoStagedDraft(hud)?.autoStagedForTurn, 2);
  let resumed = 0;
  Object.assign(hud.sprintController.state, { status: SprintController.STATUS.PAUSED_STREAM_ERROR, autonomyMode: "yolo", plan: { sprint_id: "S1", batches: [{ id: "B1", expected_files: ["gemx/A.js"] }] } });
  hud.sprintController.resumeSprint = async () => { resumed += 1; return true; };
  const origRep = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_d, next) => { editorVal = next; };
  try {
    turn2.explicitErrorText = null;
    turn2.captureBlocks = [{ blockId: "b2-ok", turnNumber: 2, isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"], filePaths: ["gemx/A.js"], rawText: "[FILE:gemx/A.js]\nexport const A = 1;\n[/FILE:gemx/A.js]" }];
    hud._syncViewsAfterRefresh();
    assert.equal(editorVal, "");
    assert.equal(resumed, 1);
    assert.equal(StagedDraftRevoker.getAutoStagedDraft(hud), null);
    editorVal = "[HIGH]\nTrack B triage";
    await hud.triggerBugTriage();
    assert.equal(StagedDraftRevoker.getAutoStagedDraft(hud)?.autoStagedReason, "bug_triage");
    await hud._handleCaptureApply(turn2.captureBlocks[0], { runTests: false });
    assert.equal(editorVal, "");
    assert.equal(chipRemoved, true);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origRep;
  }
});

test("test_decorateTurnActionBars_copyRawAndFence", async () => {
  const copied = [], B3 = "\x60\x60\x60", B4 = "\x60\x60\x60\x60";
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t), getSelection: () => null },
    win: { location: { pathname: "/app/chat_copy_md" }, navigator: { clipboard: { async writeText(v) { copied.push(v); } } } },
    sessionStore: null,
  });
  hud.els = { noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span"), band: makeDomNode("span"), turnLbl: makeDomNode("span") };
  const respEl = makeDomNode("model-response");
  hud.turns = [{ turnNumber: 1, isStreaming: false, responseEl: respEl, rawVisibleText: "Summary\n\n" + B3 + "js\nconst a = 1;\n" + B3, captureBlocks: [] }];
  hud._syncViewsAfterRefresh();
  const actionBar = respEl.querySelector('[data-gemx-turn-actions="turn-1"]');
  assert.ok(actionBar);
  assert.equal(actionBar.getAttribute("data-gemx-injected"), "1");
  await actionBar.querySelector('[data-gemx-copy-action="copy_raw_md"]').clickAsync();
  await actionBar.querySelector('[data-gemx-copy-action="copy_fence_4"]').clickAsync();
  assert.equal(copied[0], "Summary\n\n" + B3 + "js\nconst a = 1;\n" + B3);
  assert.equal(copied[1].startsWith(B4 + "markdown\n"), true);
  assert.match(hud.els.noticeMsg.textContent, /4-tick fenced Markdown/);
});

test("test_pollBridgeStatus_archiveBadge", async () => {
  const hudSrc = fs.readFileSync(new URL("../../../../lib/javascript/mxy/chatx/GemxHudView.js", import.meta.url), "utf8");
  assert.equal(/\bMOM\b/.test(hudSrc), false, "GemxHudView.js must have zero MOM strings");
  const scopes = [], synced = [], badges = [], clicks = [];
  const hud = new GemxHudView({
    doc: { getElementById: () => null, createElement: (t) => makeDomNode(t), getSelection: () => null },
    win: { location: { pathname: "/u/0/app/hudArch18" } }, sessionStore: null,
    bridge: {
      async getStatus() { return { ok: true, status: 200, data: { active_version: 12, archive_status: { chat_id: "hudarch18", archived_turns: [1, 2], saving_turns: [] } } }; },
      async listWorkspaceFiles() { return { ok: true, status: 200, data: { files: [] } }; },
    },
  });
  hud.els = { rail: makeDomNode("div"), dot: makeDomNode("span"), band: makeDomNode("span"), turnLbl: makeDomNode("span"), testToast: makeDomNode("div"), noticeToast: makeDomNode("div"), noticeMsg: makeDomNode("span") };
  hud.archiveController = {
    syncScope: (s) => scopes.push(s),
    syncFromBridgePayload: (d, s) => synced.push({ chatId: d?.archive_status?.chat_id, s }),
    syncTurnBadge: (el, k, n) => { badges.push({ k, n }); el.textContent = `T${k}/${n}`; },
    handleTurnBadgeClick: async () => { clicks.push(1); return { ok: true }; },
  };
  await hud.pollBridgeStatus(false);
  hud.ledger = { ...hud.ledger, turnCount: 4 }; hud.activeTurnIndex = 1; hud.refreshFromDom();
  assert.equal(synced[0].chatId, "hudarch18"); assert.ok(scopes.includes("/u/0/app/hudArch18"));
  assert.equal(badges.at(-1).k, 2); assert.equal(badges.at(-1).n, 4); assert.equal(hud.els.turnLbl.textContent, "T2/4");
});
