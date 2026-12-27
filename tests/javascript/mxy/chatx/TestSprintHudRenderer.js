import test from "node:test";
import assert from "node:assert/strict";
import { ExtensionReloader } from "../../../../lib/javascript/mxy/chatx/ExtensionReloader.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintHudRenderer } from "../../../../lib/javascript/mxy/chatx/SprintHudRenderer.js";
import { WindowBoundsController } from "../../../../lib/javascript/mxy/chatx/WindowBoundsController.js";
import { normalizeThinkingSyncResult, executeStageAndSendRequest, executeAttachWorkflowRequest, executeSprintHandoffRequest } from "../../../../ext/background.js";

function makeDomNode(tag = "div") {
  const listeners = {};
  const node = {
    tagName: tag.toUpperCase(), id: "", type: "", value: "", checked: false, rows: 0,
    placeholder: "", className: "", textContent: "", title: "", disabled: false,
    style: {}, attrs: {}, children: [], parentNode: null, parentElement: null,
    nextSibling: null, firstChild: null,
    classList: {
      _set: new Set(),
      add(...classes) { for (const c of classes) if (c) this._set.add(c); },
      remove(...classes) { for (const c of classes) this._set.delete(c); },
      toggle(c, force) {
        const next = force === undefined ? !this._set.has(c) : Boolean(force);
        if (next) this._set.add(c);
        else this._set.delete(c);
      },
      contains(c) { return this._set.has(c); },
    },
    set innerHTML(val) {
      this._html = val;
      if (val === "") {
        this.children = [];
        this.firstChild = null;
      }
    },
    get innerHTML() { return this._html || ""; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatch(ev, evtObj = {}) { for (const fn of listeners[ev] || []) fn(evtObj); },
    async clickAsync() { for (const fn of listeners.click || []) await fn(); },
    click() { for (const fn of listeners.click || []) fn(); },
    _relink() {
      this.firstChild = this.children[0] || null;
      for (let i = 0; i < this.children.length; i++) {
        this.children[i].parentNode = this;
        this.children[i].parentElement = this;
        this.children[i].nextSibling = this.children[i + 1] || null;
      }
    },
    appendChild(child) {
      this.children.push(child);
      this._relink();
      return child;
    },
    insertBefore(child, ref) {
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      this._relink();
      return child;
    },
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode._relink();
      }
    },
    querySelector(sel) {
      const mAttr = sel.match(/^\[([a-zA-Z0-9_-]+)="(.+)"\]$/);
      for (const ch of this.children) {
        if (mAttr && ch.attrs[mAttr[1]] === mAttr[2]) return ch;
        if (sel.startsWith("#") && ch.id === sel.slice(1)) return ch;
        const nested = ch.querySelector ? ch.querySelector(sel) : null;
        if (nested) return nested;
      }
      return null;
    },
  };
  return node;
}

test("test_formatDrawerTitle_stripsPrefix", () => {
  assert.equal(SprintHudRenderer.formatDrawerTitle({ status: "RUNNING", plan: { sprint_id: "2C-R9", title: "Safe-Branch Sprint — Hydration & HUD Polish" } }, { hasPlan: true }), "Hydration & HUD Polish (RUNNING)");
  assert.equal(SprintHudRenderer.formatDrawerTitle({ status: "PAUSED_CONFLICT", plan: { sprint_id: "2C-R9", title: "Hydration & HUD Polish" } }, { hasPlan: true }), "Hydration & HUD Polish (PAUSED_CONFLICT)");
  assert.equal(SprintHudRenderer.formatDrawerTitle({ status: "IDLE" }, {}), "Sprint Drawer");
});

test("test_renderSprintDrawer_selectionAnd409", async () => {
  let activeSelection = null;
  const mockDoc = {
    createElement: (tag) => makeDomNode(tag),
    getSelection: () => null,
  };
  const mockShadow = {
    getSelection: () => activeSelection,
  };

  const ingestCalls = [];
  const resolvedCalls = [];
  const appliedHashes = [];
  const conflictBlock = {
    blockId: "blk-409",
    turnNumber: 4,
    isCaptureBlock: true,
    channels: ["FILE"],
    rawText: "[FILE:chatx/lib/Demo.js]\nexport const demo = 1;\n[/FILE:chatx/lib/Demo.js]",
  };

  const ctrl = new SprintController({
    sessionStore: null,
    getTurns: () => [{ turnNumber: 4, isStreaming: false, captureBlocks: [conflictBlock] }],
    bridge: {
      ingestCapture: async (raw, opts) => {
        ingestCalls.push({ raw, opts });
        return {
          ok: true,
          status: 200,
          data: { counts: { FILE: 1 }, updated_sha12: { "chatx/lib/Demo.js": "abcdef123456" } },
        };
      },
    },
    injector: {
      recordAppliedHashes: (m) => appliedHashes.push(m),
    },
  });
  ctrl.state.plan = {
    sprint_id: "2C-R9",
    title: "Safe-Branch Sprint — Clean Drawer Title",
    target_projects: ["chatx"],
    authorizedControlPlaneFiles: ["chatx/lib/Demo.js"],
    batches: [{ id: "B1", title: "Demo", gear: "HIGH", expected_files: ["chatx/lib/Demo.js"], prompt: "go" }],
    currentBatchIndex: 0,
  };
  ctrl.state.status = SprintController.STATUS.PAUSED_CONFLICT;
  ctrl.state.pendingBlockId = "blk-409";
  ctrl.notifyManualBlockResolved = async (blk, data) => {
    resolvedCalls.push({ blk, data });
    ctrl.state.status = SprintController.STATUS.RUNNING;
    return true;
  };

  const renderer = new SprintHudRenderer({
    doc: mockDoc,
    shadowRoot: mockShadow,
    sprintController: ctrl,
  });

  const drawerShell = makeDomNode("div");
  drawerShell.className = "gx-drawer";
  const titleEl = makeDomNode("div");
  const bodyEl = makeDomNode("div");
  drawerShell.appendChild(titleEl);
  drawerShell.appendChild(bodyEl);

  renderer.renderSprintDrawer(titleEl, bodyEl, null);
  assert.equal(titleEl.textContent, "Clean Drawer Title (PAUSED_CONFLICT)");
  assert.equal(titleEl.textContent.includes("Safe-Branch Sprint — "), false);

  const firstRenderBox = bodyEl.children[0];
  assert.ok(firstRenderBox);

  // Active non-collapsed selection inside drawer skips innerHTML rebuild on background refresh
  activeSelection = {
    isCollapsed: false,
    anchorNode: firstRenderBox,
    focusNode: firstRenderBox,
    toString: () => "2C-R9",
  };
  ctrl.state.statusDetail = "Updated while user selecting text";
  renderer.renderSprintDrawer(titleEl, bodyEl, null);
  assert.equal(bodyEl.children[0], firstRenderBox);

  // Collapsed selection permits normal rebuild
  activeSelection = { isCollapsed: true, anchorNode: firstRenderBox, focusNode: firstRenderBox, toString: () => "" };
  renderer.renderSprintDrawer(titleEl, bodyEl, null);
  assert.notEqual(bodyEl.children[0], firstRenderBox);

  // Find and click 1-click Force Overwrite button on HTTP 409 conflict halt
  const findById = (root, id) => {
    if (!root) return null;
    if (root.id === id) return root;
    for (const ch of root.children || []) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };
  const forceBtn = findById(bodyEl, "gxDrawerForceOverwrite");
  assert.ok(forceBtn, "Expected 1-click ⚠️ Force Overwrite button on PAUSED_CONFLICT");
  assert.equal(forceBtn.textContent, "⚠️ Force Overwrite");

  await forceBtn.dispatchEvent({ type: "click" });
  assert.equal(ingestCalls.length, 1);
  assert.equal(ingestCalls[0].opts.forceOverwrite, true);
  assert.deepEqual(appliedHashes, [{ "chatx/lib/Demo.js": "abcdef123456" }]);
  assert.equal(resolvedCalls.length, 1);
});

function collectNodes(root, predicate, out = []) {
  if (!root) return out;
  if (predicate(root)) out.push(root);
  for (const ch of root.children || []) {
    collectNodes(ch, predicate, out);
  }
  return out;
}

function collectVisibleText(node) {
  if (!node) return "";
  const parts = [];
  if (node.textContent) parts.push(node.textContent);
  for (const ch of node.children || []) {
    const sub = collectVisibleText(ch);
    if (sub) parts.push(sub);
  }
  return parts.join(" ").trim();
}

function assertCleanLabelsAndSummaries(rootNode) {
  const labelAndSummaryNodes = collectNodes(
    rootNode,
    (n) => n.tagName === "LABEL" || n.tagName === "SUMMARY"
  );
  for (const el of labelAndSummaryNodes) {
    const visibleText = collectVisibleText(el);
    assert.equal(
      /[`()]/.test(visibleText),
      false,
      `Label hygiene violation: <${el.tagName.toLowerCase()}> must not contain backticks or parentheses (got "${visibleText}")`
    );
    assert.ok(
      typeof el.title === "string" && el.title.length > 0,
      `<${el.tagName.toLowerCase()}> should carry a descriptive hover title attribute`
    );
  }
}

test("test_renderSprintDrawer_restoresPlannerIdle", () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  const ctrl = new SprintController({ sessionStore: null });
  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
  const drawerTitle = makeDomNode("strong");
  const drawerBody = makeDomNode("div");

  ctrl.state.plan = {
    sprint_id: "plan-toggle-planner",
    title: "Toggle Planner Visibility",
    target_projects: ["chatx"],
    batches: [{ id: "B1", title: "Batch 1", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: [],
  };
  ctrl.state.status = SprintController.STATUS.RUNNING;
  renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
  assert.equal(drawerBody.querySelector("#gxSprintPlannerBox").style.display, "none");
  assert.equal(drawerBody.querySelector("#gxSprintPlannerBox").hidden, true);

  ctrl.stopSprint("Stopped to return to Turn-0 planner.");
  renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
  assert.equal(drawerBody.querySelector("#gxSprintPlannerBox").style.display, "");
  assert.equal(drawerBody.querySelector("#gxSprintPlannerBox").hidden, false);
});

test("test_mountRailControls_yoloInDrawerOnly", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  let savedSettings = {};
  const ctrl = new SprintController({
    sessionStore: null,
    chromeStorage: {
      get(_k, cb) { cb({ [GemxConfig.STORAGE_KEY_SETTINGS]: savedSettings }); },
      set(obj, cb) { savedSettings = obj[GemxConfig.STORAGE_KEY_SETTINGS]; cb?.(); },
    },
  });
  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
  const rail = makeDomNode("div");
  const btnToc = makeDomNode("button");
  rail.appendChild(btnToc);

  renderer.mountRailControls(rail, btnToc);
  assert.equal(rail.querySelector("#gxLblYolo"), null, "YOLO label must not mount inside #gxRail");
  assert.equal(rail.querySelector("#gxChkYolo"), null, "YOLO checkbox must not mount inside #gxRail");

  const drawerTitle = makeDomNode("strong");
  const drawerBody = makeDomNode("div");
  renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
  assert.equal(drawerBody.querySelector("#gxLblYolo"), renderer.els.yoloLabel);
  assert.equal(drawerBody.querySelector("#gxChkYolo"), renderer.els.yoloCheck);
  assert.equal(drawerBody.querySelector("#gxSprintPlannerBox").style.display, "");

  ctrl.state.seedManifest = {
    sprint_id: "seed-hide-planner",
    title: "Seed Hides Planner",
    target_projects: ["chatx"],
  };
  ctrl.state.status = SprintController.STATUS.DISCOVERING;
  renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
  assert.equal(drawerBody.querySelector("#gxLblYolo"), renderer.els.yoloLabel);
  assert.equal(drawerBody.querySelector("#gxSprintPlannerBox").style.display, "none");

  ctrl.state.seedManifest = null;
  ctrl.state.plan = {
    sprint_id: "plan-hide-planner",
    title: "Plan Hides Planner",
    target_projects: ["chatx"],
    batches: [{ id: "B1", title: "Batch 1", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: [],
  };
  ctrl.state.status = SprintController.STATUS.PAUSED;
  renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
  const ctrlsBar = drawerBody.querySelector("#gxSprintDrawerCtrls");
  assert.ok(ctrlsBar);
  assert.equal(ctrlsBar.querySelector("#gxLblYolo"), renderer.els.yoloLabel);
  assert.equal(drawerBody.querySelector("#gxSprintPlannerBox").style.display, "none");

  renderer.els.yoloCheck.checked = true;
  renderer.els.yoloCheck.dispatch("change");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(savedSettings.yoloAutoStart, true);
  assert.equal(renderer.els.yoloLabel.classList.contains("armed"), true);
});

test("test_mountRailControls_mergedSprintBtn", () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  let drawerToggles = 0;
  const ctrl = new SprintController({ sessionStore: null });
  const renderer = new SprintHudRenderer({
    doc: docMock,
    sprintController: ctrl,
    onToggleSprintDrawer: () => {
      drawerToggles += 1;
    },
  });
  const rail = makeDomNode("div");
  renderer.mountRailControls(rail, null);

  assert.equal(rail.querySelector("#gxSprintStatusPill"), null);
  assert.equal(rail.querySelector("#gxBtnSprintPause"), null);
  assert.equal(rail.querySelector("#gxBtnSprintResume"), null);
  assert.equal(rail.querySelector("#gxBtnSprintStop"), null);

  const btnSprint = rail.querySelector("#gxBtnSprint");
  assert.ok(btnSprint);
  assert.equal(btnSprint.textContent, "Sprint");
  assert.equal(btnSprint.classList.contains("ok"), true);

  btnSprint.click();
  assert.equal(drawerToggles, 1);

  ctrl.state.plan = {
    sprint_id: "P1B",
    title: "Compact Rail Sprint",
    target_projects: ["chatx"],
    currentBatchIndex: 0,
    batches: [
      { id: "B4", title: "Merged Sprint", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Go" },
    ],
  };
  ctrl.state.status = SprintController.STATUS.STREAMING;
  renderer.syncHudState(null, false, true);
  assert.match(btnSprint.textContent, /STREAM B4 1\/1/);
  assert.equal(btnSprint.classList.contains("run"), true);
  assert.equal(btnSprint.classList.contains("active"), true);

  ctrl.state.status = SprintController.STATUS.PAUSED;
  renderer.syncHudState(null, false, false);
  assert.match(btnSprint.textContent, /PAUSED B4 1\/1/);
  assert.equal(btnSprint.classList.contains("warn"), true);
  btnSprint.click();
  assert.equal(drawerToggles, 2);

  ctrl.resetSprint();
  renderer.syncHudState(null, false, false);
  assert.equal(btnSprint.textContent, "Sprint");
  assert.equal(btnSprint.classList.contains("ok"), true);
});

test("test_syncHudState_trunc", () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  const ctrl = new SprintController({ sessionStore: null });
  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
  const rail = makeDomNode("div");
  renderer.mountRailControls(rail, null);
  const fullBatchTitle = "Auto-Skip Historical Stale Blocks on Start Here";
  ctrl.state.plan = {
    sprint_id: "HUD-QUOTA-RES-46",
    title: "Compact Top Rail Sprint",
    target_projects: ["chatx"],
    currentBatchIndex: 0,
    batches: [
      {
        id: "B3-start-here-auto-skip",
        title: fullBatchTitle,
        gear: "HIGH",
        expected_files: ["chatx/lib/A.js"],
        prompt: "Go",
      },
    ],
  };
  ctrl.state.status = SprintController.STATUS.STREAMING;
  ctrl.state.statusDetail = "Streaming batch B3-start-here-auto-skip";
  renderer.syncHudState(null, false, false);

  const btnSprint = rail.querySelector("#gxBtnSprint");
  assert.ok(btnSprint.textContent.endsWith("$"), "Long top-rail Sprint label truncates with single-char '$'");
  assert.ok(btnSprint.textContent.length <= 22, "Top-rail Sprint label respects 22-char compact cap");
  assert.equal(btnSprint.textContent.includes("..."), false, "Avoids multi-char ellipsis");
  assert.ok(btnSprint.title.includes(fullBatchTitle), "Preserves full batch title in hover tooltip");
});

test("test_handoff_preserves_specs_rollback_draft_and_ignores_64pct_quota_meter", async () => {
  const { GeminiStreamAndStopRuntime } = await import(
    "../../../../lib/javascript/mxy/core/chromex/GeminiStreamAndStopRuntime.js"
  );
  const streamRt = {};
  GeminiStreamAndStopRuntime.installInCurrentContext(streamRt);
  assert.equal(streamRt.isQuotaErrorText("64% of quota used · Resets in 20 minutes"), false);
  assert.equal(streamRt.isQuotaErrorText("You have reached your usage limit"), true);
  assert.equal(streamRt.isQuotaErrorText("Quota limit reached for Thinking"), true);

  const packSpec = {
    name: "wave_01_launch_pack.txt",
    safeName: "wave_01_launch_pack.txt",
    localPath: "/tmp/wave_01_launch_pack.txt",
    content: "# METACLAW PACK\n",
  };
  const stageMsgs = [];
  const ctrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    runtimeMessenger: async (msg) => {
      if (msg && msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) stageMsgs.push(msg);
      return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
    },
  });
  ctrl._launchDriver = async () => true;

  await ctrl.seedStateFromHandoff({
    plan: {
      sprint_id: "wave-01-test",
      title: "Wave 01",
      target_projects: ["qs"],
      batches: [{ id: "C01", title: "C01", gear: "HIGH", expected_files: ["qs/data/out.md"], prompt: "go" }],
    },
    sent: true,
    handoffPrompt: "[HIGH]\nOriginal Turn 1 Launch Prompt",
    handoffFileSpecs: [packSpec],
    nextGear: "HIGH",
  });
  assert.equal(ctrl.state.lastOutbound.fileSpecs.length, 1);
  assert.equal(ctrl.state.lastOutbound.fileSpecs[0].localPath, "/tmp/wave_01_launch_pack.txt");

  const retryStep = ctrl._buildStreamRetryNextStep("pre-mount rollback", { hasNewUserTurn: false }, null);
  assert.equal(retryStep.fileSpecs.length, 1);
  assert.equal(retryStep.expectedExistingPrompt, "[HIGH]\nOriginal Turn 1 Launch Prompt");

  await ctrl._sendStageAndSubmit(retryStep);
  assert.equal(stageMsgs.length, 1);
  assert.equal(stageMsgs[0].expectedExistingPrompt, "[HIGH]\nOriginal Turn 1 Launch Prompt");
  assert.equal(stageMsgs[0].fileSpecs.length, 1);
});

test("test_launchPacks_excludeUncreatedCodeAndMom", () => {
  const existingCode = "chatx/lib/javascript/mxy/chatx/SprintController.js";
  const uncreatedCode = "chatx/lib/javascript/mxy/chatx/FutureUncreatedFile.js";
  const collapsedWave = "qs/data/bundles/corpus_chat_wave_01.md";
  const backlogCfg = "config/SPRINTS_BACKLOG.md";
  const gatedProbe = "config/probe/allowlist.json";
  const retiredMom = "hcip/data/meta_operations_manual.md";
  const workspaceFiles = [
    { rel_path: "AGENTS.md", sha256_12: "111111111111" },
    {
      rel_path: "chatx/chatx_bundle_all.txt",
      manifest_files: [{ rel_path: existingCode, sha256_12: "aaaaaaaaaaaa", live_disk_sha12: "aaaaaaaaaaaa" }],
    },
  ];
  const ctxList = [existingCode, uncreatedCode, collapsedWave, backlogCfg, gatedProbe, retiredMom];
  const seedOut = SprintController.buildSeedPackFiles({ seed: { target_projects: ["chatx"], context_files: ctxList }, workspaceFiles });
  for (const okRel of [existingCode, collapsedWave, backlogCfg]) assert.equal(seedOut.includes(okRel), true);
  for (const noRel of [uncreatedCode, gatedProbe, retiredMom]) assert.equal(seedOut.includes(noRel), false);

  const manifest = {
    sprint_id: "sp-filter-check", title: "Filter Check", target_projects: ["chatx"], context_files: ctxList,
    batches: [{ id: "B1", title: "B1", gear: "HIGH", expected_files: [uncreatedCode], prompt: "go" }],
  };
  const handoffOut = SprintController.buildHandoffPackFiles({ plan: manifest, remainingManifest: manifest, workspaceFiles });
  for (const okRel of [existingCode, collapsedWave, backlogCfg]) assert.equal(handoffOut.includes(okRel), true);
  for (const noRel of [uncreatedCode, gatedProbe, retiredMom]) assert.equal(handoffOut.includes(noRel), false);
});

test("test_launchPacks_keepCollapsedContextFiles", () => {
  const workspaceFiles = [
    { rel_path: "AGENTS.md", sha256_12: "111111111111" },
    { rel_path: "config/prompts/profiles/gemini_web.md", sha256_12: "222222222222" },
    { rel_path: "qs/docs/AGENTS.md", sha256_12: "333333333333" },
    { rel_path: "qs/docs/INTERFACE.md", sha256_12: "444444444444" },
    { rel_path: "qs/docs/INVENTORY.md", sha256_12: "555555555555" },
    { rel_path: "hcip/data/hcip_analysis.md", sha256_12: "666666666666" },
  ];
  const qsWaveRel = "qs/data/bundles/corpus_chat_wave_01.md";
  const axWaveRel = "hcip/data/audio/sprint_waves/corpus_audiox_wave_01.md";
  const gatedRel = "config/probe/allowlist.json";
  const uncreatedOut = "qs/data/analysis/3778c712597b4624/summary.md";

  const manifest = {
    sprint_id: "hcip-qs-chats-v11-wave-01",
    title: "Wave 01",
    target_projects: ["qs"],
    context_files: ["AGENTS.md", "hcip/data/hcip_analysis.md", qsWaveRel, axWaveRel],
    batches: [{ id: "C01", title: "Chat 1", gear: "HIGH", expected_files: [uncreatedOut], prompt: "go" }],
  };

  const handoffFiles = SprintController.buildHandoffPackFiles({
    plan: manifest,
    remainingManifest: manifest,
    workspaceFiles,
  });
  assert.equal(handoffFiles.includes(qsWaveRel), true);
  assert.equal(handoffFiles.includes(axWaveRel), true);
  assert.equal(handoffFiles.includes(uncreatedOut), false);

  const cardFiles = SprintHudRenderer.buildCardLaunchPackFiles({
    kind: "manifest",
    manifest,
    workspaceFiles,
  });
  assert.equal(cardFiles.includes(qsWaveRel), true);
  assert.equal(cardFiles.includes(axWaveRel), true);
  assert.equal(cardFiles.includes(uncreatedOut), false);

  const seedFiles = SprintController.buildSeedPackFiles({
    seed: { target_projects: ["qs"], context_files: [qsWaveRel, gatedRel, "../bad.txt"] },
    workspaceFiles,
  });
  assert.equal(seedFiles.includes(qsWaveRel), true);
  assert.equal(seedFiles.includes("../bad.txt"), false);
});

test("test_buildCardLaunchPackFiles_dataOnlyBypass", () => {
  const workspaceFiles = [
    "AGENTS.md", "config/prompts/profiles/gemini_web.md", "WORKSPACE_INTERFACE.md", "WORKSPACE_INVENTORY.md",
    "hcip/docs/AGENTS.md", "hcip/docs/INTERFACE.md", "hcip/docs/INVENTORY.md",
    "hcip/data/audio/hcip_primer.md", "hcip/data/audio/meetings/m1/summary.md",
  ].map((rel_path, idx) => ({ rel_path, sha256_12: String(idx + 1).repeat(12) }));
  const waveRel = "hcip/data/audio/sprint_waves/corpus_audiox_summary_wave_01.md";
  const manifest = {
    sprint_id: "ax-sum-w01", name: "AudioX Summary Wave 01", title: "AudioX Summary Wave 01",
    data_only: true, target_projects: ["hcip"], max_discovery_turns: 0,
    context_files: [
      "AGENTS.md", "config/prompts/profiles/gemini_web.md", "hcip/data/audio/hcip_primer.md",
      "WORKSPACE_INTERFACE.md", "hcip/docs/INTERFACE.md", waveRel,
    ],
    batches: [{
      id: "A01-m1", title: "Meeting m1", gear: "HIGH",
      expected_files: ["hcip/data/audio/meetings/m1/summary.md"], run_tests: false, prompt: "Follow Master Prompt A.",
    }],
  };
  const cardFiles = SprintHudRenderer.buildCardLaunchPackFiles({ kind: "manifest", manifest, workspaceFiles });
  assert.deepEqual(cardFiles, ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "hcip/data/audio/hcip_primer.md", waveRel]);
  for (const skipped of ["WORKSPACE_INTERFACE.md", "WORKSPACE_INVENTORY.md", "hcip/docs/AGENTS.md", "hcip/docs/INTERFACE.md", "hcip/docs/INVENTORY.md"]) {
    assert.equal(cardFiles.includes(skipped), false);
  }
});

class Batch2cHaltedResumeHudSuite {
  static {
    test("SprintHudRenderer enables rail and drawer Resume on HALTED_MAX_DEBUG and HALTED_HARD_STOP and resets repair counters", async () => {
      const docMock = { createElement: (tag) => makeDomNode(tag) };
      const launchedSteps = [];
      let simTurns = [];

      const ctrl = new SprintController({
        sessionStore: null,
        enableBackgroundHeartbeat: false,
        getTurns: () => simTurns,
        bridge: {
          reconcileSprint: async () => ({
            ok: true,
            data: { verified_files: [], missing_files: ["gemx/x.js"], pending_parts: [] },
          }),
        },
      });
      ctrl._launchDriver = async (step) => {
        launchedSteps.push(step);
        ctrl.state.status = SprintController.STATUS.RUNNING;
        return true;
      };
      ctrl.state.plan = {
        sprint_id: "sp-halted-escape",
        title: "Halted Escape Hatch",
        target_projects: ["chatx"],
        batches: [{ id: "1", title: "Batch 1", gear: "HIGH", expected_files: ["gemx/x.js"], prompt: "Fix x.js" }],
        currentBatchIndex: 0,
        authorizedControlPlaneFiles: ["gemx/x.js"],
      };

      const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
      const rail = makeDomNode("div");
      renderer.mountRailControls(rail, null);

      ctrl.state.status = SprintController.STATUS.HALTED_MAX_DEBUG;
      ctrl.state.testRepairAttempts = 2;
      ctrl.state.syntaxRepairAttempts = 3;
      renderer.syncHudState(null, false, true);

      assert.equal(renderer.els.btnResume.style.display, "");
      assert.equal(renderer.els.btnResume.disabled, false);
      assert.match(renderer.els.statusPill.textContent, /MAX DEBUG/);

      await renderer.els.btnResume.clickAsync();
      assert.equal(ctrl.state.testRepairAttempts, 0);
      assert.equal(ctrl.state.syntaxRepairAttempts, 0);
      assert.equal(launchedSteps.length, 1);
      assert.equal(launchedSteps[0].type, "SEND_BATCH_STEP");

      simTurns = [
        {
          turnNumber: 2,
          isStreaming: false,
          hasBottomActionBar: true,
          rawVisibleText:
            "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
          captureBlocks: [],
        },
      ];
      ctrl.state.status = SprintController.STATUS.HALTED_HARD_STOP;
      ctrl.state.testRepairAttempts = 2;
      ctrl.state.syntaxRepairAttempts = 1;
      ctrl.state.lastOutbound = {
        gear: "HIGH",
        prompt: "[HIGH]\nExecute Batch 1",
        fileSpecs: [],
        outboundKind: "batch_step",
      };
      renderer.syncHudState(null, false, true);
      assert.equal(renderer.els.btnResume.style.display, "");
      assert.equal(renderer.els.btnResume.disabled, false);
      assert.match(renderer.els.statusPill.textContent, /HARD STOP/);

      const drawerTitle = makeDomNode("strong");
      const drawerBody = makeDomNode("div");
      renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
      const drawerResumeBtn = drawerBody.querySelector("#gxDrawerSprintResume");
      assert.ok(drawerResumeBtn);
      assert.equal(drawerResumeBtn.disabled, false);

      await drawerResumeBtn.clickAsync();
      assert.equal(ctrl.state.testRepairAttempts, 0);
      assert.equal(ctrl.state.syntaxRepairAttempts, 0);
      assert.equal(ctrl.state.lastProcessedTurnNumber, 2);
      assert.equal(launchedSteps.length, 2);
      assert.equal(launchedSteps[1].type, "SEND_OUTBOUND");
    });

    test("Sprint 2C-R Batch 4: SprintHudRenderer describes PAUSED_INCOMPLETE_FILES + AWAITING_MANUAL_ACTIONS, renders Stage-4 pre/code verification card, and enables Resume on streaming turns", async () => {
      assert.deepEqual(SprintHudRenderer.describeStatus(SprintController.STATUS.PAUSED_INCOMPLETE_FILES), {
        label: "INCOMPLETE FILES",
        icon: "⏸",
        tone: "paused",
      });
      assert.deepEqual(SprintHudRenderer.describeStatus(SprintController.STATUS.AWAITING_MANUAL_ACTIONS), {
        label: "HOST ACTIONS",
        icon: "🛠️",
        tone: "paused",
      });

      const docMock = { createElement: (tag) => makeDomNode(tag) };
      const ledgerOps = [];
      let liveTurns = [];

      const ctrl = new SprintController({
        sessionStore: null,
        enableBackgroundHeartbeat: false,
        getTurns: () => liveTurns,
        bridge: {
          sprintLedger: async (op) => {
            ledgerOps.push(op);
            return { ok: true, data: {} };
          },
          releaseLeases: async () => ({ ok: true }),
        },
      });
      ctrl.state.plan = {
        sprint_id: "sp-stage4-ui",
        title: "Stage 4 UI Verification",
        target_projects: ["chatx"],
        manual_actions: [
          {
            title: "Restart hodo-serve",
            command: "python3 tasks/bin/sync_todos.py --serve",
            note: "Loads v1.12.6",
          },
        ],
        batches: [{ id: "b1", title: "Batch 1", gear: "HIGH", expected_files: ["gemx/a.js"], prompt: "Go" }],
        currentBatchIndex: 0,
        authorizedControlPlaneFiles: [],
      };
      ctrl.state.manualActions = [...ctrl.state.plan.manual_actions];
      ctrl.state.completedBatchIds = ["b1"];
      ctrl.state.status = SprintController.STATUS.AWAITING_MANUAL_ACTIONS;

      const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
      const rail = makeDomNode("div");
      renderer.mountRailControls(rail, null);
      renderer.syncHudState(null, false, true);
      assert.match(renderer.els.statusPill.textContent, /HOST ACTIONS/);

      const drawerTitle = makeDomNode("strong");
      const drawerBody = makeDomNode("div");
      renderer.renderSprintDrawer(drawerTitle, drawerBody, null);

      const verifyBtn = drawerBody.querySelector("#gxBtnVerifyCompleteSprint");
      assert.ok(verifyBtn, "Expected prominent Stage-4 verification button inside Sprint Drawer");
      assert.equal(verifyBtn.textContent, "✅ Mark Host Actions Verified & Complete Sprint");

      const findPreCode = (node) => {
        if (node.tagName === "PRE" && node.children?.[0]?.tagName === "CODE") return node.children[0];
        for (const ch of node.children || []) {
          const hit = findPreCode(ch);
          if (hit) return hit;
        }
        return null;
      };
      const codeEl = findPreCode(drawerBody);
      assert.ok(codeEl, "Expected standalone pre > code command block in Stage-4 drawer card");
      assert.equal(codeEl.textContent, "python3 tasks/bin/sync_todos.py --serve");

      await verifyBtn.clickAsync();
      assert.equal(ctrl.state.status, SprintController.STATUS.COMPLETED);
      assert.ok(ledgerOps.some((o) => o.op === "complete" && o.sprintId === "sp-stage4-ui"));

      // Streaming user turn while STOPPED still enables Resume to arm onto the live stream safely
      let armedStep = null;
      ctrl._launchDriver = async (step) => {
        armedStep = step;
        return true;
      };
      ctrl.state.status = SprintController.STATUS.STOPPED;
      liveTurns = [{ turnNumber: 3, isStreaming: true, uid: "m-live-3", captureBlocks: [] }];
      renderer.syncHudState(null, false, true);
      assert.equal(renderer.els.btnResume.style.display, "");
      assert.equal(renderer.els.btnResume.disabled, false);
      await renderer.els.btnResume.clickAsync();
      assert.equal(ctrl.state.status, SprintController.STATUS.STREAMING);
      assert.equal(armedStep?.type, "WAIT_STREAM");
    });
  }
}

class Sprint2cR3ScopedStage4PillSuite {
  static {
    test("Sprint 2C-R3 B4: SprintHudRenderer.syncHudState renders scoped target projects (mapping config -> todo) on final gate pill instead of --all", () => {
      const ctrl = new SprintController({ sessionStore: null, sleepFn: async () => {} });
      ctrl.state.plan = {
        sprint_id: "sp-pill-scope",
        title: "Scoped Pill",
        target_projects: ["core", "chatx", "config"],
        currentBatchIndex: 0,
        batches: [
          {
            id: "B1",
            title: "Batch 1",
            gear: "HIGH",
            expected_files: ["chatx/lib/A.js"],
            run_tests: true,
            prompt: "A",
          },
        ],
      };
      ctrl.state.status = SprintController.STATUS.TESTING;
      ctrl.state.inFinalAllGate = true;

      const renderer = new SprintHudRenderer({
        doc: { createElement: (t) => makeDomNode(t) },
        sprintController: ctrl,
      });
      const rail = makeDomNode("div");
      renderer.mountRailControls(rail);
      renderer.syncHudState(null, false, false);

      assert.match(renderer.els.statusPill.textContent, /final:core,chatx,tasks,audio,compactorx/);
      assert.equal(renderer.els.statusPill.textContent.includes("--all"), false);

      ctrl.state.plan.all_projects = true;
      renderer.syncHudState(null, false, false);
      assert.match(renderer.els.statusPill.textContent, /--all/);
    });
  }
}

class Sprint2cR4bResumeStartUxAndNonceSuite {
  static {
    test("Sprint 2C-R4b B2: Resume & Start render immediate synchronous (<16ms, pre-await) statusDetail and disabled-button feedback, restore cleanly on abort, and isolate fallback tab lock nonces", async () => {
      const docMock = { createElement: (tag) => makeDomNode(tag) };
      const requestedLocks = [];
      const mockLocks = {
        async request(lockName, fn) {
          requestedLocks.push(lockName);
          return await fn();
        },
      };

      const ctrlA = new SprintController({ sessionStore: null, locksApi: mockLocks, enableBackgroundHeartbeat: false });
      const ctrlB = new SprintController({ sessionStore: null, locksApi: mockLocks, enableBackgroundHeartbeat: false });
      assert.equal(ctrlA.tabId, null);
      assert.equal(ctrlB.tabId, null);
      assert.notEqual(ctrlA._instanceLockNonce, ctrlB._instanceLockNonce);

      await ctrlA._launchDriver(null);
      await ctrlB._launchDriver(null);
      assert.equal(requestedLocks.length, 2);
      assert.equal(requestedLocks[0].includes("unpinned"), false);
      assert.equal(requestedLocks[1].includes("unpinned"), false);
      assert.notEqual(requestedLocks[0], requestedLocks[1]);

      // Gate reconcileSprint behind an explicit deferred promise so we inspect state BEFORE first await resolves
      let resolveReconcile = null;
      const ctrl = new SprintController({
        sessionStore: null,
        locksApi: mockLocks,
        enableBackgroundHeartbeat: false,
        bridge: {
          reconcileSprint: () =>
            new Promise((resolve) => {
              resolveReconcile = resolve;
            }),
        },
      });
      ctrl.state.plan = {
        sprint_id: "sp-sync-resume",
        title: "Sync Resume UX",
        target_projects: ["chatx"],
        currentBatchIndex: 0,
        authorizedControlPlaneFiles: [],
        batches: [{ id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "A" }],
      };
      ctrl.state.status = SprintController.STATUS.PAUSED;
      ctrl.state.statusDetail = "Paused prior to reconcile.";

      // Make _syncChronologicalUnappliedBlocksOnResume halt without repair step so resume aborts cleanly -> restores!
      ctrl._syncChronologicalUnappliedBlocksOnResume = async () => ({ halted: true });
      ctrl._resolveCoordinatorClass = async () => ({
        prepareManualOrHaltedRecovery: () => ({ wasHalted: false, wasHardStop: false, wasQuarantine: false }),
        handleResumeSyncHalt: async () => null,
      });

      const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
      const rail = makeDomNode("div");
      renderer.mountRailControls(rail, null);
      renderer.syncHudState(null, false, true);

      const drawerTitle = makeDomNode("strong");
      const drawerBody = makeDomNode("div");
      renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
      const drawerResumeBtn = drawerBody.querySelector("#gxDrawerSprintResume");
      assert.equal(renderer.els.btnResume.disabled, false);
      assert.equal(drawerResumeBtn.disabled, false);

      // Click drawer Resume WITHOUT awaiting yet -> must synchronously disable buttons & set statusDetail
      const clickPromise = drawerResumeBtn.clickAsync();
      assert.equal(ctrl.state.statusDetail, "Resuming sprint — reconciling disk ledger...");
      assert.equal(drawerResumeBtn.disabled, true);
      assert.equal(renderer.els.btnResume.disabled, true);

      for (let i = 0; i < 10 && !resolveReconcile; i++) {
        await Promise.resolve();
      }
      assert.equal(typeof resolveReconcile, "function");

      // Resolve reconcile -> aborted resume restores previous statusDetail and re-enables Resume buttons
      resolveReconcile({ ok: true, data: { verified_files: [], missing_files: ["chatx/lib/A.js"], pending_parts: [] } });
      await clickPromise;
      assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
      assert.equal(ctrl.state.statusDetail, "Paused prior to reconcile.");
      assert.equal(renderer.els.btnResume.disabled, false);

      // Start button on Plan Card disables synchronously and restores cleanly when startSprintFromBlock rejects
      let rejectStart = null;
      ctrl.startSprintFromBlock = () =>
        new Promise((_, rej) => {
          rejectStart = rej;
        });
      const manifestRaw = `[SPRINT]\n${JSON.stringify({
        sprint_id: "sp-start-abort",
        title: "Start Abort Check",
        target_projects: ["chatx"],
        batches: [{ id: "B1", title: "Batch 1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "A" }],
      })}\n[/SPRINT]`;
      const blk = { blockId: "t1-start-ux", turnNumber: 1, rawText: manifestRaw, ...GemxConfig.inspectCapturePayload(manifestRaw) };
      const scope = makeDomNode("div");
      const bar = makeDomNode("div");
      scope.appendChild(bar);
      const card = renderer.renderSprintPlanCard(blk, bar, scope);
      const startBtn = card.querySelector('[data-sprint-start="t1-start-ux"]');
      assert.equal(startBtn.disabled, false);

      const startClickPromise = startBtn.clickAsync();
      assert.equal(startBtn.disabled, true);
      assert.match(ctrl.state.statusDetail, /Starting sprint 'Start Abort Check'/);

      rejectStart(new Error("Simulated staging abort"));
      await startClickPromise;
      assert.equal(startBtn.disabled, false);
      assert.equal(ctrl.state.statusDetail, "Paused prior to reconcile.");
    });
  }
}

class Sprint2e1bR2DrawerCompactedRescueSuite {
  static {
    test("Micro-Sprint 2E-1B-R2: SprintHudRenderer renders 1-click Rescue & Handoff button inside Sprint Drawer on PAUSED_COMPACTED for both plans and Stage-0 seeds", async () => {
      const { CompactionGuardController } = await import("../../../../lib/javascript/mxy/chatx/CompactionGuardController.js");
      const docMock = { createElement: (tag) => makeDomNode(tag) };
      let rescueCount = 0;

      const ctrl = new SprintController({ sessionStore: null, enableBackgroundHeartbeat: false });
      const guard = new CompactionGuardController({ doc: docMock, storage: null, getPathScope: () => "/app/drawer_rescue" });
      guard.rescueUncompactedDomAndHandoff = async () => {
        rescueCount += 1;
        return { ok: true };
      };
      guard.bindSprintController(ctrl);

      ctrl.state.plan = {
        sprint_id: "sp-drawer-rescue",
        title: "Drawer Rescue UI",
        target_projects: ["chatx"],
        currentBatchIndex: 0,
        authorizedControlPlaneFiles: [],
        batches: [{ id: "B1", title: "Batch 1", gear: "HIGH", expected_files: ["chatx/lib/A.js"], run_tests: true, prompt: "A" }],
      };
      ctrl.state.status = SprintController.STATUS.PAUSED_COMPACTED;
      ctrl.state.statusDetail = "🚨 PAUSED_COMPACTED @ Turn #8: KV Anchor Evicted.";

      const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
      const drawerTitle = makeDomNode("strong");
      const drawerBody = makeDomNode("div");
      renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
      assertCleanLabelsAndSummaries(drawerBody);

      const rescueBtn = drawerBody.querySelector("#gxDrawerCompactedRescue");
      assert.ok(rescueBtn, "Expected #gxDrawerCompactedRescue button when status === PAUSED_COMPACTED");
      assert.equal(rescueBtn.textContent, "🛟 Rescue & Handoff");
      await rescueBtn.clickAsync();
      assert.equal(rescueCount, 1);

      // Verify hidden when status is PAUSED, and rendered for Stage-0 seed discovery on PAUSED_COMPACTED
      ctrl.state.status = SprintController.STATUS.PAUSED;
      renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
      assert.equal(drawerBody.querySelector("#gxDrawerCompactedRescue"), null);

      ctrl.state.plan = null;
      ctrl.state.seedManifest = { sprint_id: "sp-seed-compacted", title: "Seed Rescue", target_projects: ["chatx"] };
      ctrl.state.status = SprintController.STATUS.PAUSED_COMPACTED;
      renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
      const seedRescueBtn = drawerBody.querySelector("#gxDrawerCompactedRescue");
      assert.ok(seedRescueBtn);
      await seedRescueBtn.clickAsync();
      assert.equal(rescueCount, 2);
    });
  }
}

test("SprintHudRenderer badges older [SPRINT] cards SUPERSEDED and wires Start Here, Mark Done, and Skip Batch drawer overrides", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };

  const manifestOld = {
    sprint_id: "sprint-old-draft",
    title: "Draft Sprint Plan",
    target_projects: ["chatx"],
    batches: [
      { id: "1", title: "Old Batch 1", gear: "MED", expected_files: ["gemx/a.js"], run_tests: true, prompt: "Build a.js" },
    ],
  };
  const manifestNew = {
    sprint_id: "sprint-final-plan",
    title: "Final Sprint Plan",
    target_projects: ["chatx"],
    batches: [
      { id: "1", title: "Batch One", gear: "MED", expected_files: ["gemx/b1.js"], run_tests: true, prompt: "Build b1.js" },
      { id: "2", title: "Batch Two", gear: "MED", expected_files: ["gemx/b2.js"], run_tests: true, prompt: "Build b2.js" },
      { id: "3", title: "Batch Three", gear: "HIGH", expected_files: ["gemx/b3.js"], run_tests: true, prompt: "Build b3.js" },
    ],
  };

  const blkOld = {
    blockId: "t1-sprint-old",
    turnNumber: 1,
    rawText: `[SPRINT]\n${JSON.stringify(manifestOld)}\n[/SPRINT]`,
    hasSprintBlock: true,
    isSprintOnlyBlock: true,
    channels: ["SPRINT"],
    sprintPayloads: [JSON.stringify(manifestOld)],
  };
  const blkNew = {
    blockId: "t3-sprint-new",
    turnNumber: 3,
    rawText: `[SPRINT]\n${JSON.stringify(manifestNew)}\n[/SPRINT]`,
    hasSprintBlock: true,
    isSprintOnlyBlock: true,
    channels: ["SPRINT"],
    sprintPayloads: [JSON.stringify(manifestNew)],
  };

  const ledgerCalls = [];
  const ctrl = new SprintController({
    sessionStore: null,
    enableBackgroundHeartbeat: false,
    getTurns: () => [
      { turnNumber: 1, captureBlocks: [blkOld] },
      { turnNumber: 3, captureBlocks: [blkNew] },
    ],
    bridge: {
      async sprintLedger(payload) {
        ledgerCalls.push(payload);
        return { ok: true, status: 200, data: { ok: true } };
      },
    },
  });

  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });

  const scopeOld = makeDomNode("div");
  const barOld = makeDomNode("div");
  scopeOld.appendChild(barOld);
  const cardOld = renderer.renderSprintPlanCard(blkOld, barOld, scopeOld);
  const oldSupersededNodes = collectNodes(
    cardOld,
    (n) => n.getAttribute && n.getAttribute("data-sprint-superseded") === "t1-sprint-old"
  );
  assert.equal(oldSupersededNodes.length, 1);
  assert.equal(oldSupersededNodes[0].textContent, "SUPERSEDED");

  const scopeNew = makeDomNode("div");
  const barNew = makeDomNode("div");
  scopeNew.appendChild(barNew);
  const cardNew = renderer.renderSprintPlanCard(blkNew, barNew, scopeNew);
  const newSupersededNodes = collectNodes(
    cardNew,
    (n) => Boolean(n.getAttribute && n.getAttribute("data-sprint-superseded"))
  );
  assert.equal(newSupersededNodes.length, 0);

  ctrl.state.plan = {
    ...manifestNew,
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: [],
    updateHistory: [],
  };
  ctrl.state.status = SprintController.STATUS.PAUSED;

  const drawerTitle = makeDomNode("strong");
  const drawerBody = makeDomNode("div");
  renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
  assertCleanLabelsAndSummaries(drawerBody);

  const findOverrideBtn = (action, batchId) =>
    collectNodes(
      drawerBody,
      (n) =>
        n.getAttribute &&
        n.getAttribute("data-batch-action") === action &&
        n.getAttribute("data-batch-id") === batchId
    )[0];

  await findOverrideBtn("mark_done", "1").clickAsync();
  assert.equal(ctrl.state.plan.currentBatchIndex, 1);
  assert.equal(ctrl.state.completedBatchIds.includes("1"), true);

  await findOverrideBtn("skip_batch", "2").clickAsync();
  assert.equal(ctrl.state.plan.currentBatchIndex, 2);
  assert.equal(ctrl.state.skippedBatchIds.includes("2"), true);

  await findOverrideBtn("start_here", "2").clickAsync();
  assert.equal(ctrl.state.plan.currentBatchIndex, 1);
  assert.equal(ctrl.state.skippedBatchIds.includes("2"), false);

  assert.deepEqual(
    ledgerCalls.map((c) => `${c.op}:${c.batchId}`),
    ["mark_done:1", "skip_batch:2", "start_here:2"]
  );
});

test("SprintHudRenderer mounts rail controls, enforces label hygiene, toggles YOLO, and drives >= 750k Context Gate actions", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  assert.match(SprintHudRenderer.getStyles(), /\.gemx-toast\.ctx-gate/);

  let storedSettings = {};
  const mockStorage = {
    get(_k, cb) {
      cb({ [GemxConfig.STORAGE_KEY_SETTINGS]: storedSettings });
    },
    set(obj, cb) {
      storedSettings = obj[GemxConfig.STORAGE_KEY_SETTINGS];
      if (cb) cb();
    },
  };

  let leaseCalls = 0;
  let handoffCalls = 0;
  let drawerToggles = 0;

  const ctrl = new SprintController({ sessionStore: null, chromeStorage: mockStorage });
  ctrl.proceedOneMoreTurnHere = async () => {
    leaseCalls++;
    ctrl.state.status = SprintController.STATUS.STREAMING;
    return true;
  };
  ctrl.spawnFreshChatAndContinue = async () => {
    handoffCalls++;
    ctrl.state.status = SprintController.STATUS.HANDOFF_DONE;
    return { ok: true, sent: true, tabId: 901 };
  };

  const renderer = new SprintHudRenderer({
    doc: docMock,
    sprintController: ctrl,
    onToggleSprintDrawer: () => { drawerToggles++; },
  });

  const shell = makeDomNode("div");
  const rail = makeDomNode("div");
  const btnToc = makeDomNode("button");
  rail.appendChild(btnToc);
  shell.appendChild(rail);

  renderer.mountRailControls(rail, btnToc);
  renderer.mountContextGateBanner(shell, null);

  assert.equal(rail.children[0].id, "gxSprintRailGrp");
  assert.equal(rail.children[1], btnToc);
  assertCleanLabelsAndSummaries(shell);

  renderer.els.yoloCheck.checked = true;
  renderer.els.yoloCheck.dispatch("change");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(storedSettings.yoloAutoStart, true);
  assert.equal(renderer.els.yoloLabel.classList.contains("armed"), true);

  renderer.els.btnSprint.click();
  assert.equal(drawerToggles, 1);

  ctrl.state.plan = {
    sprint_id: "s-1",
    title: "Demo",
    target_projects: ["chatx"],
    batches: [
      { id: "1A", title: "First", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" },
      { id: "1B", title: "Second", gear: "HIGH", expected_files: ["gemx/b.js"], prompt: "Go" },
    ],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: ["gemx/a.js", "gemx/b.js"],
  };
  ctrl.state.status = SprintController.STATUS.STREAMING;
  renderer.syncHudState({ effectiveContextTokens: 320000 }, false, true);

  assert.equal(renderer.els.btnSprint.classList.contains("active"), true);
  assert.equal(renderer.els.statusPill.classList.contains("visible"), true);
  assert.match(renderer.els.statusPill.textContent, /STREAM 1A 1\/2/);
  assert.equal(renderer.els.btnPause.style.display, "");
  assert.equal(renderer.els.btnResume.style.display, "none");
  assert.equal(renderer.els.btnStop.style.display, "");
  assert.equal(renderer.els.ctxGateToast.classList.contains("visible"), false);

  renderer.els.btnPause.click();
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(renderer.els.btnPause.style.display, "none");
  assert.equal(renderer.els.btnResume.style.display, "");

  ctrl.state.plan.currentBatchIndex = 1;
  ctrl.state.status = SprintController.STATUS.PAUSED_CONTEXT_GATE;
  renderer.syncHudState({ effectiveContextTokens: 768400 }, false, false);

  assert.equal(renderer.els.ctxGateToast.classList.contains("visible"), true);
  assert.match(renderer.els.ctxGateMsg.textContent, /768\.4k tok/);
  assert.match(renderer.els.ctxGateMsg.textContent, /next: 1B/);
  assert.equal(renderer.els.btnResume.style.display, "none");

  await renderer.els.btnCtxLease.clickAsync();
  assert.equal(leaseCalls, 1);

  ctrl.state.status = SprintController.STATUS.PAUSED_CONTEXT_GATE;
  renderer.syncHudState({ effectiveContextTokens: 790000 });
  await renderer.els.btnCtxHandoff.clickAsync();
  assert.equal(handoffCalls, 1);
});

test("SprintHudRenderer renders [SPRINT] Plan Cards, [SPRINT_UPDATE] badges, malformed errors, and Sprint Drawer planner", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };

  const stagedPrompts = [];
  const injector = new PromptAttachmentInjector({
    sessionStore: null,
    bridge: {
      async getPrompts() {
        return {
          ok: true,
          data: {
            prompts: {
              sprint_plan: {
                content: "[HIGH]\n### CANONICAL SPRINT PLANNER\nScope:\n{{TASK_DESCRIPTION}}",
              },
            },
          },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      stagedPrompts.push(msg.promptText);
      return { ok: true };
    },
  });

  let startedBlock = null;
  const ctrl = new SprintController({ injector, sessionStore: null });
  ctrl.startSprintFromBlock = async (blk) => {
    startedBlock = blk;
    ctrl.state.plan = {
      sprint_id: "card-sprint",
      title: "Card Sprint",
      target_projects: ["core", "chatx"],
      batches: [
        { id: "1", title: "Batch One", gear: "MED", expected_files: ["common/a.js"], prompt: "A" },
        { id: "2", title: "Batch Two", gear: "HIGH", expected_files: ["gemx/b.js"], prompt: "B" },
      ],
      currentBatchIndex: 1,
      authorizedControlPlaneFiles: ["common/a.js", "gemx/b.js"],
      updateHistory: [{ op: "split_current", reason: "Byte ceiling guard" }],
      manual_actions: [
        { title: "Reload unpacked GemX extension", command: "chrome://extensions", note: "" },
      ],
    };
    ctrl.state.manualActions = ctrl.state.plan.manual_actions.slice();
    ctrl.state.completedBatchIds = ["1"];
    ctrl.state.status = SprintController.STATUS.PAUSED;
    ctrl.state.statusDetail = "Paused on Batch 2.";
  };

  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl, injector });

  const validManifestRaw = [
    "[SPRINT]",
    JSON.stringify({
      sprint_id: "card-sprint",
      title: "Card Sprint",
      target_projects: ["core", "chatx"],
      batches: [
        { id: "1", title: "Batch One", gear: "MED", expected_files: ["common/a.js", "config/probe/allowlist.json"], run_tests: true, prompt: "Implement A." },
        { id: "2", title: "Batch Two", gear: "HIGH", expected_files: ["gemx/b.js"], run_tests: true, prompt: "Implement B." },
      ],
    }),
    "[/SPRINT]",
  ].join("\n");
  const validMeta = GemxConfig.inspectCapturePayload(validManifestRaw);
  const validBlock = { blockId: "t1-sprint-card", turnNumber: 1, rawText: validManifestRaw, ...validMeta };

  assert.equal(SprintHudRenderer.formatCaptureChannelSummary(validBlock), "Mode B [SPRINT] · 2 batch(es)");

  const cb1 = makeDomNode("code-block");
  const bar1 = makeDomNode("div");
  cb1.appendChild(bar1);

  const card = renderer.renderSprintPlanCard(validBlock, bar1, cb1);
  assert.ok(card);
  assert.equal(card.getAttribute("data-gemx-injected"), "1");
  assertCleanLabelsAndSummaries(card);
  assert.match(collectVisibleText(card), /2 pre-authorized path\(s\)/);

  const subMetaEl = card.querySelector('[data-sprint-submeta="t1-sprint-card"]');
  assert.ok(subMetaEl);
  assert.ok(subMetaEl.title.includes("common/a.js"));
  assert.ok(subMetaEl.title.includes("gemx/b.js"));
  assert.equal(subMetaEl.title.includes("config/probe/allowlist.json"), false);

  const launchBtnOnManifest = card.querySelector('[data-sprint-launch-new-tab="t1-sprint-card"]');
  assert.ok(launchBtnOnManifest);
  assert.equal(launchBtnOnManifest.textContent, "🔀 Launch in New Tab");

  const startBtn = card.querySelector('[data-sprint-start="t1-sprint-card"]');
  assert.ok(startBtn);
  assert.equal(startBtn.textContent, "🚀 Start Auto-Sprint");
  await startBtn.clickAsync();
  assert.equal(startedBlock, validBlock);

  renderer.renderSprintPlanCard(validBlock, bar1, cb1);
  const resumeBtn = card.querySelector('[data-sprint-resume="t1-sprint-card"]');
  assert.ok(resumeBtn);

  const badRaw = '[SPRINT]\n{"sprint_id":"bad"}\n[/SPRINT]';
  const badMeta = GemxConfig.inspectCapturePayload(badRaw);
  const badBlock = { blockId: "t2-bad-sprint", turnNumber: 2, rawText: badRaw, ...badMeta };
  const cbBad = makeDomNode("code-block");
  const barBad = makeDomNode("div");
  cbBad.appendChild(barBad);
  const badCard = renderer.renderSprintPlanCard(badBlock, barBad, cbBad);
  assert.match(collectVisibleText(badCard), /Invalid \[SPRINT\] Manifest/);

  const updRaw = [
    "[SPRINT_UPDATE]",
    JSON.stringify({
      op: "split_current",
      reason: "Keep visible output <= 75 KB",
      current_batch: { id: "2A", expected_files: ["gemx/b1.js"] },
      insert_batches: [
        { id: "2B", title: "Part B", gear: "MED", expected_files: ["gemx/b2.js"], prompt: "Go" },
      ],
    }),
    "[/SPRINT_UPDATE]",
    "[FILE:gemx/b1.js]\nexport const b1 = 1;\n[/FILE:gemx/b1.js]",
  ].join("\n");
  const updMeta = GemxConfig.inspectCapturePayload(updRaw);
  const updBlock = { blockId: "t3-upd", turnNumber: 3, rawText: updRaw, ...updMeta };
  const cbUpd = makeDomNode("code-block");
  const barUpd = makeDomNode("div");
  cbUpd.appendChild(barUpd);

  const updBadge = renderer.renderSprintUpdateBadge(updBlock, barUpd, cbUpd);
  assert.ok(updBadge);
  assert.match(collectVisibleText(updBadge), /split_current -> current re-scoped to 2A; queued \[2B\]/);
  assert.match(collectVisibleText(updBadge), /Keep visible output <= 75 KB/);

  const drawerTitle = makeDomNode("strong");
  const drawerBody = makeDomNode("div");
  renderer.renderSprintDrawer(drawerTitle, drawerBody, { effectiveContextTokens: 310000 });

  assert.match(drawerTitle.textContent, /Card Sprint \(PAUSED\)/);
  assertCleanLabelsAndSummaries(drawerBody);
  assert.match(collectVisibleText(drawerBody), /Queue Updates: split_current/);
  assert.match(collectVisibleText(drawerBody), /Post-Sprint Manual Actions/);

  const taskInput = drawerBody.querySelector("#gxSprintTaskInput");
  const stagePlanBtn = drawerBody.querySelector("#gxBtnStageSprintPlan");
  taskInput.value = "Implement safe-branch sprint UI across gemx.";
  taskInput.dispatch("input");
  await stagePlanBtn.clickAsync();

  assert.equal(stagedPrompts.length, 1);
  assert.match(stagedPrompts[0], /^\[HIGH\]\n### CANONICAL SPRINT PLANNER/);
  assert.match(stagedPrompts[0], /Implement safe-branch sprint UI across gemx\./);
});

test("SprintHudRenderer packs AGENTS.md + gemini_web.md + <proj>/docs/AGENTS.md (never retired MOM) and launches seed/manifest cards in new tab cleanly", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };

  const wsFiles = [
    { rel_path: "AGENTS.md", name: "AGENTS.md" },
    { rel_path: "config/prompts/profiles/gemini_web.md", name: "gemini_web.md" },
    { rel_path: "hcip/data/meta_operations_manual.md", name: "meta_operations_manual.md" },
    { rel_path: "WORKSPACE_INTERFACE.md", name: "WORKSPACE_INTERFACE.md" },
    { rel_path: "WORKSPACE_INVENTORY.md", name: "WORKSPACE_INVENTORY.md" },
    { rel_path: "core/docs/AGENTS.md", name: "AGENTS.md" },
    { rel_path: "core/docs/INTERFACE.md", name: "INTERFACE.md" },
    { rel_path: "core/docs/INVENTORY.md", name: "INVENTORY.md" },
    { rel_path: "chatx/docs/AGENTS.md", name: "AGENTS.md" },
    { rel_path: "chatx/docs/INTERFACE.md", name: "INTERFACE.md" },
    { rel_path: "chatx/docs/INVENTORY.md", name: "INVENTORY.md" },
    {
      rel_path: "chatx/chatx_bundle_all.txt",
      name: "chatx_bundle_all.txt",
      manifest_files: [
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/GemxConfig.js",
          sha256_12: "cfg111222333",
          live_disk_sha12: "cfg111222333",
        },
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/SprintHudRenderer.js",
          sha256_12: "hud444555666",
          live_disk_sha12: "hud444555666",
        },
      ],
    },
  ];

  const packCalls = [];
  const handoffCalls = [];
  const notices = [];

  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async listWorkspaceFiles() {
      return { ok: true, data: { files: wsFiles } };
    },
    async packFiles(opts) {
      packCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          packed: true,
          file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# PACK\n" }],
        },
      };
    },
  };

  const runtimeMessenger = async (msg) => {
    handoffCalls.push(msg);
    return {
      ok: true,
      sent: true,
      statusCode: GemxConfig.PICKER_STATUS.VERIFIED,
      tabId: 500 + handoffCalls.length,
    };
  };

  const injector = new PromptAttachmentInjector({ bridge, runtimeMessenger, sessionStore: null });
  const launcherCtrl = new SprintController({
    bridge,
    injector,
    runtimeMessenger,
    sessionStore: null,
    getWorkspaceFiles: () => wsFiles,
  });

  const renderer = new SprintHudRenderer({
    doc: docMock,
    sprintController: launcherCtrl,
    injector,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
  });

  const seedRaw = [
    "[SPRINT]",
    JSON.stringify({
      sprint_id: "seed-card-launch",
      title: "Seed Card Launch Test",
      target_projects: ["chatx"],
      gear: "HIGH",
      max_discovery_turns: 2,
      context_files: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"],
      prompt: "Inspect GemxConfig and design Batch 1.",
    }),
    "[/SPRINT]",
  ].join("\n");
  const seedMeta = GemxConfig.inspectCapturePayload(seedRaw);
  const seedBlock = { blockId: "t1-seed-card", turnNumber: 1, rawText: seedRaw, ...seedMeta };

  const cbSeed = makeDomNode("code-block");
  const barSeed = makeDomNode("div");
  cbSeed.appendChild(barSeed);
  const seedCard = renderer.renderSprintPlanCard(seedBlock, barSeed, cbSeed);
  const seedLaunchBtn = seedCard.querySelector('[data-sprint-launch-new-tab="t1-seed-card"]');
  await seedLaunchBtn.clickAsync();

  assert.equal(launcherCtrl.state.status, SprintController.STATUS.IDLE);
  assert.equal(packCalls[0].files.includes("hcip/data/meta_operations_manual.md"), false);
  assert.deepEqual(packCalls[0].files, [
    "AGENTS.md",
    "config/prompts/profiles/gemini_web.md",
    "chatx/docs/AGENTS.md",
    "chatx/docs/INTERFACE.md",
    "chatx/docs/INVENTORY.md",
    "chatx/lib/javascript/mxy/chatx/GemxConfig.js",
  ]);

  const manifestRaw = [
    "[SPRINT]",
    JSON.stringify({
      sprint_id: "manifest-card-launch",
      title: "Manifest Card Launch Test",
      target_projects: ["core", "chatx"],
      context_files: [],
      batches: [
        {
          id: "1A",
          title: "Update Renderer",
          gear: "MED",
          expected_files: [
            "chatx/lib/javascript/mxy/chatx/SprintHudRenderer.js",
            "chatx/lib/javascript/mxy/chatx/BrandNewCardHelper.js",
          ],
          run_tests: true,
          prompt: "Update SprintHudRenderer and add BrandNewCardHelper.",
        },
      ],
    }),
    "[/SPRINT]",
  ].join("\n");
  const manifestMeta = GemxConfig.inspectCapturePayload(manifestRaw);
  const manifestBlock = { blockId: "t2-manifest-card", turnNumber: 2, rawText: manifestRaw, ...manifestMeta };

  const cbMan = makeDomNode("code-block");
  const barMan = makeDomNode("div");
  cbMan.appendChild(barMan);
  const manCard = renderer.renderSprintPlanCard(manifestBlock, barMan, cbMan);
  await manCard.querySelector('[data-sprint-launch-new-tab="t2-manifest-card"]').clickAsync();

  assert.equal(packCalls[1].files.includes("hcip/data/meta_operations_manual.md"), false);
  assert.deepEqual(packCalls[1].files, [
    "AGENTS.md",
    "config/prompts/profiles/gemini_web.md",
    "WORKSPACE_INTERFACE.md",
    "WORKSPACE_INVENTORY.md",
    "core/docs/AGENTS.md",
    "core/docs/INTERFACE.md",
    "core/docs/INVENTORY.md",
    "chatx/docs/AGENTS.md",
    "chatx/docs/INTERFACE.md",
    "chatx/docs/INVENTORY.md",
    "chatx/lib/javascript/mxy/chatx/SprintHudRenderer.js",
  ]);
  assert.equal(notices.at(-1).isErr, false);
});

test("background.js propagates statusCode, maps DOM '/still busy/i' to EDITOR_BUSY, never masks DOM send errors with VERIFIED logMsg, and routes LAUNCH_SEED_SPRINT", async () => {
  const normUnverified = normalizeThinkingSyncResult({ verified: false, statusCode: "UNVERIFIED_PICKER_UI", quotaDowngraded: false, activeSummary: "Custom Menu UI", logMsg: "High option not found" });
  assert.deepEqual([normUnverified.statusCode, normUnverified.quotaDowngraded], [GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, false]);

  const eventOrder = [], seededTabPayloads = [];
  let simulatedThinkResult = { verified: false, statusCode: "UNVERIFIED_PICKER_UI", quotaDowngraded: false, pageState: "IDLE", activeSummary: "4 Carbon", logMsg: "Picker item missing" };
  let simulatedDomAttachResult = null;
  const mockChrome = {
    runtime: { lastError: null },
    tabs: {
      async create({ url }) { eventOrder.push(`tabs.create:${url}`); return { id: 404 }; },
      async get() { return { id: 404, status: "complete" }; },
      sendMessage(tabId, payload, cb) { eventOrder.push(`tabs.sendMessage:${payload.type}`); seededTabPayloads.push({ tabId, payload }); cb({ ok: true }); },
    },
    scripting: {
      async executeScript({ func, args }) {
        const fnSrc = String(func);
        if (fnSrc.includes("installMainWorldGeminiRuntime")) return [{ result: "1.5.0" }];
        if (fnSrc.includes("waitForEditorReadyInMainWorld") || fnSrc.includes("Timed out waiting for Gemini")) { eventOrder.push("waitForEditorReady"); return [{ result: { ok: true } }]; }
        if (fnSrc.includes("ensureThinkingLevelOnly")) { eventOrder.push("ensureThinking"); return [{ result: simulatedThinkResult }]; }
        if (fnSrc.includes("captureTurnBaseline")) { eventOrder.push("captureTurnBaseline"); return [{ result: { userCount: 0, modelCount: 0, ts: 123 } }]; }
        if (fnSrc.includes("attachOrStageFiles")) {
          eventOrder.push(`attachAndPopulate:shouldSend=${Boolean(args[0].shouldSend)}`);
          if (simulatedDomAttachResult) return [{ result: simulatedDomAttachResult }];
          return [{ result: { ok: true, stagedCount: (args[0].fileSpecs || []).length, sent: Boolean(args[0].shouldSend) } }];
        }
        return [{ result: { ok: true } }];
      },
    },
  };

  // 1a. Interactive UNVERIFIED_PICKER_UI strictly holds unsent with quotaDowngraded === false
  const stageHeld = await executeStageAndSendRequest({ tabId: 101, gear: "HIGH", fileSpecs: [{ name: "a.txt", safeName: "a.txt", content: "hi" }], prompt: "[HIGH]\nTest" }, null, mockChrome);
  assert.deepEqual([stageHeld.ok, stageHeld.sent, stageHeld.failOpenUnverified, stageHeld.statusCode, stageHeld.quotaDowngraded], [false, false, undefined, GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, false]);

  // 1b. Strict sprint UNVERIFIED_PICKER_UI holds unsent and stays quotaDowngraded === false
  const stageUnverified = await executeStageAndSendRequest({ tabId: 101, gear: "HIGH", isSprintTurn: true, fileSpecs: [{ name: "a.txt", safeName: "a.txt", content: "hi" }], prompt: "[HIGH]\nTest" }, null, mockChrome);
  assert.deepEqual([stageUnverified.ok, stageUnverified.statusCode, stageUnverified.quotaDowngraded], [false, GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, false]);

  // 2. Picker VERIFIED ("✓ Closed mode pill") + DOM send failure -> NEVER masks DOM error with VERIFIED logMsg!
  simulatedThinkResult = { verified: true, statusCode: "VERIFIED", quotaDowngraded: false, pageState: "IDLE", activeSummary: "Medium", logMsg: "✓ Closed mode pill and selected Medium" };
  simulatedDomAttachResult = { ok: false, error: "SEND_NOT_ACCEPTED: Send button remained disabled" };
  const stageDomErr = await executeStageAndSendRequest({ tabId: 101, gear: "MED", fileSpecs: [], prompt: "[MED]\nStep" }, null, mockChrome);
  assert.deepEqual([stageDomErr.ok, stageDomErr.error, stageDomErr.logMsg, stageDomErr.logMsg.includes("Closed mode pill")], [false, "SEND_NOT_ACCEPTED: Send button remained disabled", "SEND_NOT_ACCEPTED: Send button remained disabled", false]);

  // 3. DOM error matching /still busy/i maps statusCode -> EDITOR_BUSY
  simulatedDomAttachResult = { ok: false, error: "Gemini composer is still busy generating previous reply." };
  const stageDomBusy = await executeStageAndSendRequest({ tabId: 101, gear: "MED", fileSpecs: [], prompt: "[MED]\nStep" }, null, mockChrome);
  assert.deepEqual([stageDomBusy.ok, stageDomBusy.statusCode, stageDomBusy.quotaDowngraded], [false, GemxConfig.PICKER_STATUS.EDITOR_BUSY, false]);
  simulatedDomAttachResult = null;

  // 4. executeAttachWorkflowRequest (target="new") awaits SEED_UPLOAD_RECORDS BEFORE attachAndPopulate
  eventOrder.length = 0;
  const attachRes = await executeAttachWorkflowRequest({ target: "new", gear: "MED", shouldSend: true, fileSpecs: [{ name: "pack.txt", safeName: "pack.txt", content: "# PACK" }], prompt: "[MED]\nGo", senderUrl: "https://gemini.google.com/u/2/app/abc" }, null, mockChrome);
  assert.deepEqual([attachRes.ok, attachRes.sent], [true, true]);
  const idxSeedAttach = eventOrder.indexOf("tabs.sendMessage:GEMX_SEED_UPLOAD_RECORDS"), idxDomAttach = eventOrder.indexOf("attachAndPopulate:shouldSend=true");
  assert.ok(idxSeedAttach > -1 && idxSeedAttach < idxDomAttach);

  // 5. executeSprintHandoffRequest handles LAUNCH_SEED_SPRINT + UNVERIFIED_PICKER_UI
  eventOrder.length = 0; seededTabPayloads.length = 0;
  simulatedThinkResult = { verified: false, statusCode: "UNVERIFIED_PICKER_UI", quotaDowngraded: false, pageState: "IDLE", activeSummary: "4 Carbon", logMsg: "Picker layout changed" };
  const seedHandoffRes = await executeSprintHandoffRequest({
    type: GemxConfig.MSG.LAUNCH_SEED_SPRINT, gear: "HIGH", shouldSend: true,
    fileSpecs: [{ name: "seed_pack.txt", safeName: "seed_pack.txt", content: "# SEED" }], prompt: "[HIGH]\nPlan seed",
    seedDiscoveryState: { launchId: "launch-01", seedManifest: { sprint_id: "s-seed", title: "Seed" }, gear: "HIGH" },
    senderUrl: "https://gemini.google.com/u/1/app/xyz",
  }, null, mockChrome);
  assert.deepEqual([seedHandoffRes.ok, seedHandoffRes.statusCode, seedHandoffRes.quotaDowngraded], [false, GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, false]);
});

test("test_syncHudState_focusTabAndRetiredGuard", async () => {
  const { ComposerEnterKeyGuard } = await import("../../../../lib/javascript/mxy/chatx/ComposerEnterKeyGuard.js");
  const { installPreSendThinkingGuard } = await import("../../../../ext/gemx_bootstrap.js");

  const focusedTabs = [];
  const ctrl = new SprintController({
    sessionStore: null,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.FOCUS_TAB || msg.type === "GEMX_FOCUS_TAB") {
        focusedTabs.push(msg.tabId);
      }
      return { ok: true, focused: true };
    },
  });
  ctrl.state.plan = {
    sprint_id: "sp-focus-tab",
    title: "Focus Continuation Tab",
    target_projects: ["chatx"],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: [],
    batches: [{ id: "B1", title: "Batch 1", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Go" }],
  };
  ctrl.state.status = SprintController.STATUS.HANDOFF_DONE;

  const docMock = { createElement: (tag) => makeDomNode(tag) };
  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
  const rail = makeDomNode("div");
  renderer.mountRailControls(rail);
  assert.equal(renderer.els.btnFocusTab.style.display, "none");

  ctrl.state.handoffTabId = 717;
  renderer.syncHudState();
  assert.equal(renderer.els.btnFocusTab.style.display, "");
  renderer.els.btnFocusTab.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(focusedTabs, [717]);

  const drawerTitle = makeDomNode("strong");
  const drawerBody = makeDomNode("div");
  renderer.renderSprintDrawer(drawerTitle, drawerBody, null);
  const drawerFocusBtn = drawerBody.querySelector("#gxDrawerFocusContinuationTab");
  assert.ok(drawerFocusBtn);
  drawerFocusBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(focusedTabs, [717, 717]);

  const keyListeners = [];
  let stampedCalls = 0;
  let execCalls = 0;
  const sentMsgs = [];
  const editorEl = {
    textContent: "[HIGH]\nSubmit via Cmd+Enter",
    get innerText() { return this.textContent; },
    set innerText(val) { this.textContent = val; },
    closest: (sel) => (sel.includes(".ql-editor") ? editorEl : null),
    dispatchEvent() {},
  };
  const guardDoc = {
    activeElement: editorEl,
    documentElement: { getAttribute: () => null },
    querySelector: () => editorEl,
    execCommand: () => {
      execCalls += 1;
      return true;
    },
    addEventListener() {},
  };
  const guardWin = {
    location: { pathname: "/app/cmd-enter" },
    addEventListener(type, fn) { if (type === "keydown") keyListeners.push(fn); },
  };
  const disabledGuard = new ComposerEnterKeyGuard({ doc: guardDoc, win: guardWin, enabled: false }).install();
  assert.equal(disabledGuard.enabled, false);
  assert.equal(keyListeners.length, 0);

  const activeEnterGuard = new ComposerEnterKeyGuard({ doc: guardDoc, win: guardWin }).install();
  assert.equal(activeEnterGuard.enabled, true);
  assert.equal(keyListeners.length, 1);

  installPreSendThinkingGuard({
    doc: guardDoc,
    win: guardWin,
    enterKeyGuard: activeEnterGuard,
    hud: {
      compactionGuard: { stampComposerDomSync() { stampedCalls += 1; } },
      attachController: { resetChainCount() {} },
      els: { noticeToast: { classList: { remove() {} } } },
      hideQuotaOverrideToast() {},
      showNotice() {},
    },
    runtimeMessenger: async (msg) => {
      sentMsgs.push(msg.type);
      return { ok: true, verified: true, statusCode: "VERIFIED" };
    },
  });
  assert.equal(keyListeners.length, 2);

  const dispatchCaptureKey = (ev) => {
    for (const fn of keyListeners) {
      fn(ev);
      if (ev.immediateStopped) break;
    }
  };

  dispatchCaptureKey({
    key: "Enter", code: "Enter", shiftKey: false, target: editorEl,
    preventDefault() {}, stopPropagation() {},
    stopImmediatePropagation() { this.immediateStopped = true; },
  });
  assert.equal(execCalls, 0);
  assert.equal(sentMsgs.length, 0);

  dispatchCaptureKey({
    key: "Enter", code: "Enter", shiftKey: true, target: editorEl,
    preventDefault() {}, stopPropagation() {},
    stopImmediatePropagation() { this.immediateStopped = true; },
  });
  assert.equal(execCalls, 0);
  assert.equal(sentMsgs.length, 0);

  dispatchCaptureKey({
    key: "Enter", code: "Enter", metaKey: true, target: editorEl,
    preventDefault() {}, stopPropagation() {},
    stopImmediatePropagation() { this.immediateStopped = true; },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(execCalls, 0);
  assert.equal(stampedCalls, 1);
  assert.deepEqual(sentMsgs, [GemxConfig.MSG.ENSURE_THINKING_IN_TAB, GemxConfig.MSG.TRIGGER_SEND_IN_TAB]);
});

test("test_syncHudState_burstCountdownAndUploadErr", () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  const ctrl = new SprintController({ sessionStore: null });
  ctrl.state.seedManifest = {
    sprint_id: "sp-hud-burst",
    title: "HUD Burst Pill",
    target_projects: ["chatx"],
  };
  ctrl.state.maxDiscoveryTurns = 1;
  ctrl.state.status = SprintController.STATUS.DISCOVERING;
  ctrl.state.burstCountdownRemainingSec = 41;
  ctrl.state.statusDetail = "⏳ Rate-burst backoff (41s) — re-staged 1 wiped chip(s) · auto-retrying 1/1";

  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
  const rail = makeDomNode("div");
  renderer.mountRailControls(rail);
  renderer.syncHudState();

  assert.match(renderer.els.statusPill.textContent, /BURST 41s 0\/1/);
  assert.equal(renderer.els.statusPill.classList.contains("warn"), true);
  assert.match(renderer.els.statusPill.title, /re-staged 1 wiped chip/);

  ctrl.state.burstCountdownRemainingSec = 0;
  ctrl.state.status = SprintController.STATUS.PAUSED_STREAM_ERROR;
  ctrl.state.lastErrorDisambiguation = "ERROR_UPLOAD_SESSION";
  ctrl.state.statusDetail = "Upload session error — refresh this Gemini tab (Cmd+R) and click Resume.";
  renderer.syncHudState();

  assert.match(renderer.els.statusPill.textContent, /UPLOAD SESSION 0\/1/);
  assert.equal(renderer.els.statusPill.classList.contains("err"), true);
});

test("test_syncHudState_pausedQuotaWindowCountdown", () => {
  const fixedNow = Date.parse("2026-12-07T19:00:00Z");
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  const ctrl = new SprintController({
    sessionStore: null,
    yoloAutoStart: true,
    nowFn: () => fixedNow,
  });
  ctrl.state.plan = {
    sprint_id: "QUOTA-HUD",
    title: "Quota Window HUD",
    target_projects: ["chatx"],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: [],
    batches: [{ id: "B6", title: "Pacer", gear: "HIGH", expected_files: ["chatx/lib/P.js"], prompt: "Go" }],
  };
  ctrl.state.status = SprintController.STATUS.PAUSED_QUOTA_WINDOW;
  ctrl.state.quotaWindowSnapshot = { accountSlot: 0, fiveHourPct: 93.5 };
  ctrl.state.quotaWindowResumeAt = fixedNow + 24 * 60 * 1000;

  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl });
  const rail = makeDomNode("div");
  renderer.mountRailControls(rail);
  renderer.syncHudState();

  assert.match(renderer.els.statusPill.textContent, /QUOTA 24m B6 1\/1/);
  assert.equal(renderer.els.statusPill.classList.contains("warn"), true);
  assert.match(renderer.els.statusPill.title, /93\.5% >= 92%/);
  assert.match(renderer.els.statusPill.title, /auto-resuming in 24m/);
});

test("test_renderSprintPlanCard_kindBadgesAndDesign", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  const stagedPrompts = [];
  const relayedHandoffs = [];
  const bridge = {
    async getPrompts() {
      return {
        ok: true,
        data: {
          prompts: {
            sprint_design: { content: "[HIGH]\n### CANONICAL DESIGN TEMPLATE\n{{TASK_DESCRIPTION}}" },
          },
        },
      };
    },
    async listWorkspaceFiles() {
      return { ok: true, data: { files: [{ rel_path: "AGENTS.md", name: "AGENTS.md" }] } };
    },
    async packFiles(opts) {
      return {
        ok: true,
        data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# pack\n" }] },
      };
    },
  };
  const runtimeMessenger = async (msg) => {
    if (msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF) {
      relayedHandoffs.push(msg);
      return { ok: true, sent: Boolean(msg.shouldSend), tabId: 812 };
    }
    stagedPrompts.push(msg.promptText);
    return { ok: true };
  };
  const injector = new PromptAttachmentInjector({ bridge, runtimeMessenger, sessionStore: null });
  const ctrl = new SprintController({ bridge, injector, runtimeMessenger, sessionStore: null });
  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl, injector });

  const stagedDesign = await renderer.stageTurnZeroPlannerPrompt("Audit corpus hooks", { kind: "design" });
  assert.equal(stagedDesign.includes("CANONICAL DESIGN TEMPLATE"), true);
  assert.equal(stagedPrompts.length, 1);

  const designSeedRaw = `[SPRINT]\n${JSON.stringify({
    sprint_id: "DES-CARD-1",
    title: "Design Seed Card",
    kind: "design",
    target_projects: ["chatx"],
    prompt: "Evaluate P1.1 options.",
  })}\n[/SPRINT]`;
  const seedBlk = { blockId: "t1-des-seed", turnNumber: 1, rawText: designSeedRaw, ...GemxConfig.inspectCapturePayload(designSeedRaw) };
  const seedScope = makeDomNode("div");
  const seedBar = makeDomNode("div");
  seedScope.appendChild(seedBar);
  const seedCard = renderer.renderSprintPlanCard(seedBlk, seedBar, seedScope);
  const seedBadges = collectNodes(seedCard, (n) => n.getAttribute?.("data-sprint-kind") === "design");
  assert.equal(seedBadges.length, 1);
  await seedCard.querySelector('[data-sprint-launch-new-tab="t1-des-seed"]').clickAsync();
  assert.equal(relayedHandoffs.length, 1);
  assert.equal(relayedHandoffs[0].shouldSend, false);
  assert.equal(relayedHandoffs[0].prompt.includes("CANONICAL DESIGN TEMPLATE"), true);
  assert.equal(relayedHandoffs[0].seedSprintState.autonomyMode, "manual");

  const corpusPlanRaw = `[SPRINT]\n${JSON.stringify({
    sprint_id: "CORP-CARD-1",
    title: "Corpus Wave Card",
    kind: "corpus",
    target_projects: ["qs"],
    batches: [{ id: "W1", title: "Wave 1", expected_files: ["qs/data/w1.md"], prompt: "Synthesize W1." }],
  })}\n[/SPRINT]`;
  const corpBlk = { blockId: "t2-corp-plan", turnNumber: 2, rawText: corpusPlanRaw, ...GemxConfig.inspectCapturePayload(corpusPlanRaw) };
  const corpScope = makeDomNode("div");
  const corpBar = makeDomNode("div");
  corpScope.appendChild(corpBar);
  const corpCard = renderer.renderSprintPlanCard(corpBlk, corpBar, corpScope);
  const corpBadges = collectNodes(corpCard, (n) => n.getAttribute?.("data-sprint-kind") === "corpus");
  assert.equal(corpBadges.length, 1);
});

test("test_renderSprintDrawer_designAndImplHandoff", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  let liveTurns = [
    {
      turnNumber: 1,
      responseText: "### Open Design Questions\n- **P1.1**: Choose sync vs async /corpus-hook?\n",
    },
  ];
  const relayedHandoffs = [];
  const bridge = {
    async getPrompts() {
      return { ok: true, data: { prompts: {} } };
    },
    async listWorkspaceFiles() {
      return { ok: true, data: { files: [{ rel_path: "AGENTS.md", name: "AGENTS.md" }] } };
    },
    async packFiles(opts) {
      return {
        ok: true,
        data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# impl\n" }] },
      };
    },
  };
  const runtimeMessenger = async (msg) => {
    if (msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF) relayedHandoffs.push(msg);
    return { ok: true, sent: Boolean(msg.shouldSend), tabId: 905 };
  };
  const ctrl = new SprintController({
    sessionStore: null,
    yoloAutoStart: true,
    bridge,
    runtimeMessenger,
    getTurns: () => liveTurns,
  });
  ctrl.state.seedManifest = {
    sprint_id: "ADR-7-DES",
    title: "Corpus Hook ADR",
    kind: "design",
    autonomy_mode: "manual",
    target_projects: ["tasks", "chatx"],
    context_files: ["AGENTS.md"],
    prompt: "Design /corpus-hook.",
  };
  ctrl.state.status = SprintController.STATUS.PAUSED;

  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl, bridge, runtimeMessenger });
  const titleEl = makeDomNode("strong");
  const bodyEl = makeDomNode("div");
  renderer.renderSprintDrawer(titleEl, bodyEl, null);

  assert.equal(renderer.els.yoloCheck.checked, false);
  assert.equal(renderer.els.yoloCheck.disabled, true);
  assert.equal(
    collectNodes(bodyEl, (n) => n.getAttribute?.("data-sprint-kind") === "design").length,
    1
  );
  const openSpawnBtn = collectNodes(bodyEl, (n) => n.className?.includes("gx-spawn-impl-btn"))[0];
  assert.ok(openSpawnBtn);
  assert.equal(openSpawnBtn.disabled, true);

  liveTurns = [
    ...liveTurns,
    {
      turnNumber: 2,
      responseText: "### Locked Design Decisions\n- **P1.1**: LOCKED — Use synchronous POST /corpus-hook.\n",
    },
  ];
  renderer.renderSprintDrawer(titleEl, bodyEl, null, { forceRebuild: true });
  const lockedSpawnBtn = collectNodes(bodyEl, (n) => n.className?.includes("gx-spawn-impl-btn"))[0];
  assert.ok(lockedSpawnBtn);
  assert.equal(lockedSpawnBtn.disabled, false);
  await lockedSpawnBtn.clickAsync();

  assert.equal(relayedHandoffs.length, 1);
  assert.equal(relayedHandoffs[0].shouldSend, true);
  assert.equal(relayedHandoffs[0].seedSprintState.seedManifest.kind, "impl");
  assert.equal(relayedHandoffs[0].seedSprintState.seedManifest.sprint_id, "ADR-7-IMPL");
  assert.deepEqual(relayedHandoffs[0].seedSprintState.seedManifest.target_projects, ["tasks", "chatx"]);
});

test("test_renderSprintPlanCard_seedAndLocalDup", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) }, focusedTabs = [], handoffs = [];
  let seedStarts = 0;
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: [{ rel_path: "AGENTS.md", name: "AGENTS.md" }] } }; },
    async packFiles(opts) { return { ok: true, data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# s\n" }] } }; },
    async getStatus() { return { ok: true, data: {} }; },
    async sprintLedger() { return { ok: false, status: 404 }; },
  };
  const runtimeMessenger = async (msg) => {
    if (msg.type === "GEMX_FOCUS_TAB") { focusedTabs.push(msg.tabId); return { ok: true, focused: true }; }
    if (msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF) handoffs.push(msg);
    return { ok: true, sent: true, tabId: 910 };
  };
  const ctrl = new SprintController({ sessionStore: null, bridge, runtimeMessenger, tabId: 311 });
  Object.assign(ctrl.state, { seedManifest: { sprint_id: "SEED-DUP", title: "Seed Dup", target_projects: ["chatx"] }, status: SprintController.STATUS.HANDOFF_DONE, handoffTabId: 512 });
  ctrl.startSeedDiscovery = async () => { seedStarts += 1; return true; };

  const scope = makeDomNode("div"), bar = makeDomNode("div");
  scope.appendChild(bar);
  const seedRaw = `[SPRINT]\n${JSON.stringify({ sprint_id: "SEED-DUP", title: "Seed Dup", target_projects: ["chatx"], prompt: "Inspect gemx." })}\n[/SPRINT]`;
  const blk = { blockId: "t1-seed-dup", turnNumber: 1, rawText: seedRaw, ...GemxConfig.inspectCapturePayload(seedRaw) };
  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl, bridge, runtimeMessenger, onDecorateBlocks: () => renderer.renderSprintPlanCard(blk, bar, scope) });
  const card = renderer.renderSprintPlanCard(blk, bar, scope);
  await card.querySelector('[data-sprint-start="t1-seed-dup"]').clickAsync();
  assert.equal(seedStarts, 0);
  assert.ok(card.querySelector('[data-sprint-dup-banner="t1-seed-dup"]'));
  await card.querySelector('[data-sprint-focus-running="t1-seed-dup"]').clickAsync();
  assert.deepEqual(focusedTabs, [512]);
  await card.querySelector('[data-sprint-force-relaunch="t1-seed-dup"]').clickAsync();
  assert.equal(seedStarts, 1);
  assert.equal(card.querySelector('[data-sprint-dup-banner="t1-seed-dup"]'), null);
});

test("test_sprintCard_dupLaunchFocusAndForce", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) };
  const focusedTabs = [], handoffs = [], notices = [];
  let startedInTab = 0, resumedInParent = 0, remoteStatus = "RUNNING", failNextHandoff = false, ledgerTokens = 420000;
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: [{ rel_path: "AGENTS.md", name: "AGENTS.md" }] } }; },
    async packFiles(opts) { return { ok: true, data: { file_specs: [{ name: opts.packName, safeName: opts.packName, content: "# p\n" }] } }; },
    async getStatus() { return remoteStatus === "RUNNING" ? { ok: true, data: { active_sprint: { sprint_id: "DUP-HUD", status: "RUNNING", tab_id: 415 } } } : { ok: true, data: {} }; },
    async sprintLedger() { return { ok: true, data: { ledger: { sprint_id: "DUP-HUD", status: remoteStatus } } }; },
  };
  const runtimeMessenger = async (msg) => {
    if (msg.type === "GEMX_FOCUS_TAB") return (focusedTabs.push(msg.tabId), { ok: true, focused: true });
    if (msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF) return failNextHandoff ? { ok: false, error: "Simulated tab spawn failure" } : (handoffs.push(msg), { ok: true, sent: true, tabId: 820 });
    return { ok: true, sent: true, tabId: 820 };
  };
  const ctrl = new SprintController({ sessionStore: null, bridge, runtimeMessenger, getLedger: () => ({ effectiveContextTokens: ledgerTokens, compactedDetected: false }) });
  ctrl.startSprintFromBlock = async () => ((startedInTab += 1), true);
  ctrl.resumeSprint = async () => ((resumedInParent += 1), (ctrl.state.status = SprintController.STATUS.RUNNING), true);
  const scope = makeDomNode("div"), bar = makeDomNode("div");
  scope.appendChild(bar);
  const planObj = { sprint_id: "DUP-HUD", title: "Dup HUD Plan", target_projects: ["chatx"], batches: [{ id: "B1", title: "B1", gear: "HIGH", expected_files: ["gemx/a.js"], prompt: "Go" }] };
  const raw = `[SPRINT]\n${JSON.stringify(planObj)}\n[/SPRINT]`;
  const blk = { blockId: "t1-dup-hud", turnNumber: 1, rawText: raw, ...GemxConfig.inspectCapturePayload(raw) };
  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: ctrl, bridge, runtimeMessenger, onNotify: (m, isErr) => notices.push({ m, isErr }), onDecorateBlocks: () => renderer.renderSprintPlanCard(blk, bar, scope) });
  const card = renderer.renderSprintPlanCard(blk, bar, scope);
  await card.querySelector('[data-sprint-launch-new-tab="t1-dup-hud"]').clickAsync();
  assert.equal(handoffs.length, 0);
  assert.ok(card.querySelector('[data-sprint-dup-banner="t1-dup-hud"]'));
  await card.querySelector('[data-sprint-focus-running="t1-dup-hud"]').clickAsync();
  assert.deepEqual(focusedTabs, [415]);
  await card.querySelector('[data-sprint-force-relaunch="t1-dup-hud"]').clickAsync();
  assert.equal(handoffs.length, 1);
  remoteStatus = "COMPLETED";
  await card.querySelector('[data-sprint-start="t1-dup-hud"]').clickAsync();
  assert.equal(startedInTab, 0);
  assert.equal(card.querySelector('[data-sprint-focus-running="t1-dup-hud"]'), null);
  await card.querySelector('[data-sprint-force-relaunch="t1-dup-hud"]').clickAsync();
  assert.equal(startedInTab, 1);
  assert.equal(notices.some((n) => n.isErr), true);
  Object.assign(ctrl.state, { plan: { ...planObj, currentBatchIndex: 0 }, status: SprintController.STATUS.HANDOFF_DONE, handoffTabId: 820 });
  const dTitle = makeDomNode("strong"), dBody = makeDomNode("div");
  renderer.renderSprintDrawer(dTitle, dBody, null);
  assertCleanLabelsAndSummaries(dBody);
  failNextHandoff = true;
  await collectNodes(dBody, (n) => n.id === "gxDrawerRespawnContinuation")[0].clickAsync();
  assert.equal(ctrl.state.handoffTabId, 820);
  failNextHandoff = false;
  await collectNodes(dBody, (n) => n.id === "gxDrawerRespawnContinuation")[0].clickAsync();
  assert.equal(handoffs.length, 2);
  ctrl.state.handoffTabId = null;
  ledgerTokens = 795000;
  await collectNodes(dBody, (n) => n.id === "gxDrawerReclaimHere")[0].clickAsync();
  assert.equal(resumedInParent, 0);
  ledgerTokens = 420000;
  await collectNodes(dBody, (n) => n.id === "gxDrawerReclaimHere")[0].clickAsync();
  assert.equal(resumedInParent, 1);
  assert.equal(collectNodes(dBody, (n) => n.id === "gxDrawerRespawnContinuation").length, 0);
});

test("test_reloadChelax_idleAndBusyNotices", async () => {
  const docMock = { createElement: (tag) => makeDomNode(tag) }, notices = [], sentMsgs = [];
  let nextReply = { ok: false, busy: true, reloading: false, activeTabIds: [19, 42] };
  const renderer = new SprintHudRenderer({
    doc: docMock, sprintController: new SprintController({ sessionStore: null }),
    runtimeMessenger: async (msg) => (sentMsgs.push(msg), nextReply), onNotify: (msg, isErr) => notices.push({ msg, isErr }),
  });
  const dTitle = makeDomNode("strong"), dBody = makeDomNode("div");
  renderer.renderSprintDrawer(dTitle, dBody, null);
  assertCleanLabelsAndSummaries(dBody);
  const idleBtn = collectNodes(dBody, (n) => n.id === "gxDrawerReloadChelax")[0];
  assert.equal(idleBtn?.textContent, "Reload ChelaX");
  await idleBtn.clickAsync();
  assert.equal(sentMsgs[0].type, ExtensionReloader.MSG_RELOAD_IF_IDLE);
  assert.equal(idleBtn.disabled, false);
  assert.match(notices[0].msg, /#19, #42/);
  Object.assign(renderer.sprintController.state, { plan: { sprint_id: "RL-1", title: "Reload Plan", target_projects: ["chatx"], currentBatchIndex: 0, batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }] }, status: SprintController.STATUS.PAUSED });
  renderer.renderSprintDrawer(dTitle, dBody, null, { forceRebuild: true });
  nextReply = { ok: true, reloading: true, busy: false, activeTabIds: [] };
  const planBtn = collectNodes(dBody, (n) => n.id === "gxDrawerReloadChelax")[0];
  await planBtn.clickAsync();
  assert.equal(planBtn.disabled, true);
  assert.match(notices[1].msg, /Reloading ChelaX/);
});

test("test_windowBounds_drawerAndCardLaunch", async () => {
  const store = {}, handoffs = [], docMock = { activeElement: null, createElement: (t) => makeDomNode(t) };
  const storage = { get: (_k, cb) => cb({ ...store }), set: (o, cb) => (Object.assign(store, o), cb?.()) };
  const bridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async listWorkspaceFiles() { return { ok: true, data: { files: [] } }; },
    async packFiles() { return { ok: true, data: { file_specs: [] } }; },
    async getStatus() { return { ok: true, data: {} }; },
    async sprintLedger() { return { ok: true, data: {} }; },
  };
  const runtimeMessenger = async (msg) => msg.type === GemxConfig.MSG.CAPTURE_WINDOW_BOUNDS
    ? { ok: true, windowBounds: { left: 1200, top: 30, width: 840, height: 1040 } }
    : (handoffs.push(msg), { ok: true, sent: true, tabId: 901 });
  const renderer = new SprintHudRenderer({ doc: docMock, sprintController: new SprintController({ sessionStore: null, bridge, runtimeMessenger }), bridge, runtimeMessenger, chromeStorage: storage });
  const dTitle = makeDomNode("strong"), dBody = makeDomNode("div");
  renderer.renderSprintDrawer(dTitle, dBody, null);
  assert.equal(dTitle.textContent, "Sprint Drawer");
  assertCleanLabelsAndSummaries(dBody);
  const sel = dBody.querySelector("#gxSelSpawnMode");
  docMock.activeElement = sel;
  renderer.renderSprintDrawer(dTitle, dBody, null);
  assert.equal(dBody.querySelector("#gxSelSpawnMode"), sel);
  docMock.activeElement = null;
  sel.value = WindowBoundsController.MODE_RIGHT_DOCKED; sel.dispatch("change");
  await dBody.querySelector("#gxBtnSaveWindowBounds").clickAsync();
  const raw = `[SPRINT]\n${JSON.stringify({ sprint_id: "WB-1", title: "Win Plan", target_projects: ["chatx"], batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }] })}\n[/SPRINT]`;
  await renderer.launchSprintCardInNewTab({ blockId: "b-wb", turnNumber: 1, rawText: raw, ...GemxConfig.inspectCapturePayload(raw) });
  assert.equal(handoffs[0].target, "window");
  assert.deepEqual(handoffs[0].windowBounds, { left: 1200, top: 30, width: 840, height: 1040 });
});
