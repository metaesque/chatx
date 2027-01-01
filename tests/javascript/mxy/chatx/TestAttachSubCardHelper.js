import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AttachSubCardHelper } from "../../../../lib/javascript/mxy/chatx/AttachSubCardHelper.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_resolveCardKey_formatsAndNormalizes", () => {
  assert.equal(AttachSubCardHelper.resolveCardKey("t2-b1"), "t2-b1::0");
  assert.equal(AttachSubCardHelper.resolveCardKey("t2-b1", 2), "t2-b1::2");
  assert.equal(AttachSubCardHelper.resolveCardKey("t2-b1::2"), "t2-b1::2");
  assert.equal(AttachSubCardHelper.resolveCardKey({ blockId: "t2-b1" }), "t2-b1::0");
  assert.equal(AttachSubCardHelper.resolveCardKey({ blockId: "t2-b1", attachIndex: 1 }), "t2-b1::1");
  assert.equal(AttachSubCardHelper.resolveCardKey({ blockId: "t2-b1::1", attachIndex: 1 }), "t2-b1::1");
  assert.equal(AttachSubCardHelper.resolveRootBlockId({ blockId: "t2-b1::2", parentBlockId: "t2-b1" }), "t2-b1");
  assert.equal(AttachSubCardHelper.resolveRootBlockId("t2-b1::3"), "t2-b1");

  const states = new Map([["m#1::0", { id: "first" }], ["b-multi::1", { id: "second" }]]);
  assert.equal(AttachSubCardHelper.lookupCardState(states, "m#1")?.id, "first");
  assert.equal(AttachSubCardHelper.lookupCardState(states, "b-multi#2")?.id, "second");
  assert.equal(AttachSubCardHelper.lookupCardState(states, "b-multi::1")?.id, "second");
});

test("test_parseBlockAttachInfo_indexedSiblings", () => {
  const rawFence = [
    "[FILE:tasks/docs/ROADMAP.md]", "# Roadmap", "[/FILE:tasks/docs/ROADMAP.md]", "[ATTACH]",
    JSON.stringify({ target: "new", pack_name: "custom_s1.txt", gear: "HIGH", start_sprint_discovery: true, sprint_id: "SP-ALPHA", files: ["AGENTS.md"], prompt: "[HIGH]\nLaunch SP-ALPHA" }),
    "[/ATTACH]", "[ATTACH]",
    JSON.stringify({ target: "new", gear: "MED", start_sprint_discovery: true, sprint_id: "SP-BETA", files: ["AGENTS.md", "Makefile"], prompt: "[MED]\nLaunch SP-BETA" }),
    "[/ATTACH]",
  ].join("\n");
  const meta = GemxConfig.inspectCapturePayload(rawFence);
  const defaultInfo = AttachSubCardHelper.parseBlockAttachInfo({ blockId: "blk-sib", rawText: rawFence, ...meta });
  assert.equal(defaultInfo.ok, true);
  assert.equal(defaultInfo.attachIndex, 0);
  assert.equal(defaultInfo.directive.sprint_id, "SP-ALPHA");
  assert.equal(defaultInfo.companionFileCount, 1);
  assert.equal(defaultInfo.companionSummary, "+1 companion file(s) (1 FILE)");
  assert.equal(/"pack_name"\s*:/.test(defaultInfo.rawPayload), true);

  const secondInfo = AttachSubCardHelper.parseBlockAttachInfo({ blockId: "blk-sib", attachIndex: 1, rawText: rawFence, ...meta });
  assert.equal(secondInfo.ok, true);
  assert.equal(secondInfo.attachIndex, 1);
  assert.equal(secondInfo.directive.sprint_id, "SP-BETA");
  assert.equal(/"pack_name"\s*:/.test(secondInfo.rawPayload), false);
});

test("test_expandAttachSubBlocks_singleAndMulti", () => {
  const singleRaw = '[ATTACH]\n{"target":"new","gear":"HIGH","files":["AGENTS.md"],"prompt":"[HIGH] One"}\n[/ATTACH]';
  const singleBlk = { blockId: "blk-one", rawText: singleRaw, ...GemxConfig.inspectCapturePayload(singleRaw) };
  const singleExpanded = AttachSubCardHelper.expandAttachSubBlocks(singleBlk);
  assert.equal(singleExpanded.length, 1);
  assert.equal(singleExpanded[0].blockId, "blk-one");
  assert.equal(singleExpanded[0].domCardId, "blk-one");
  assert.equal(singleExpanded[0].subCardKey, "blk-one::0");
  assert.equal(singleExpanded[0].attachIndex, 0);

  const multiRaw = [
    '[ATTACH]\n{"target":"new","sprint_id":"S1","files":["AGENTS.md"],"prompt":"[HIGH] S1"}\n[/ATTACH]',
    '[ATTACH]\n{"target":"new","sprint_id":"S2","files":["AGENTS.md"],"prompt":"[MED] S2"}\n[/ATTACH]',
    '[ATTACH]\n{"target":"new","sprint_id":"S3","files":["AGENTS.md"],"prompt":"[LOW] S3"}\n[/ATTACH]',
  ].join("\n");
  const multiBlk = { blockId: "blk-three", rawText: multiRaw, ...GemxConfig.inspectCapturePayload(multiRaw) };
  const expanded = AttachSubCardHelper.expandAttachSubBlocks(multiBlk);
  assert.equal(expanded.length, 3);
  assert.deepEqual(expanded.map((b) => b.subCardKey), ["blk-three::0", "blk-three::1", "blk-three::2"]);
  assert.deepEqual(expanded.map((b) => b.domCardId), ["blk-three::0", "blk-three::1", "blk-three::2"]);
  assert.deepEqual(expanded.map((b) => b.attachIndex), [0, 1, 2]);
  assert.equal(AttachSubCardHelper.expandAttachSubBlocks(expanded[1]).length, 1);
});

test("test_summarizeAttachStates_andZeroBacktick", () => {
  const sum = AttachSubCardHelper.summarizeAttachStates([
    { status: "SENT", badgeText: "Sent 1", badgeTone: "ok" },
    { status: "IDLE", badgeText: "", badgeTone: "info" },
  ]);
  assert.equal(sum.badgeTone, "ok");
  assert.match(sum.badgeText, /1\/2 \[ATTACH\] cards staged\/launched/);
  const srcPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../lib/javascript/mxy/chatx/AttachSubCardHelper.js");
  const src = fs.readFileSync(srcPath, "utf8");
  assert.equal(src.includes("\x60"), false);
  assert.deepEqual(findJsDocViolationsInSource(src, "AttachSubCardHelper.js"), []);
});

test("test_resolveRightWindowOptions_bounds", async () => {
  const saved = { left: 1260, top: 32, width: 820, height: 1020 };
  const viaRight = await AttachSubCardHelper.resolveRightWindowOptions({
    async resolveRightWindowPayload() { return { target: "window", spawnMode: "right_docked_window", windowBounds: saved }; },
  });
  assert.deepEqual(viaRight, { target: "window", spawnMode: "right_docked_window", windowBounds: saved });
  const viaFallback = await AttachSubCardHelper.resolveRightWindowOptions(null, { windowBounds: saved });
  assert.deepEqual(viaFallback, { target: "window", spawnMode: "right_docked_window", windowBounds: saved });
});

test("test_normalizeRelayTarget_window", () => {
  const winSpec = AttachSubCardHelper.normalizeRelayTarget({ draftTarget: "new" }, { openRightWindow: true, windowBounds: { left: 1200, top: 20, width: 800, height: 980 } });
  assert.equal(winSpec.effectiveTarget, "window");
  assert.equal(winSpec.isNewWindowOrTab, true);
  assert.equal(winSpec.spawnMode, "right_docked_window");
  assert.deepEqual(winSpec.windowBounds, { left: 1200, top: 20, width: 800, height: 980 });
  const curSpec = AttachSubCardHelper.normalizeRelayTarget({ draftTarget: "current" }, {});
  assert.equal(curSpec.effectiveTarget, "current");
  assert.equal(curSpec.isNewWindowOrTab, false);
});

test("test_createRightWindowButton_click", () => {
  const clicked = [], listeners = {};
  const mockDoc = {
    createElement(tag) {
      return { tagName: tag.toUpperCase(), style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); } };
    },
  };
  const btn = AttachSubCardHelper.createRightWindowButton(mockDoc, { blockId: "blk-rw", domCardId: "blk-rw::0" }, { valid: true, busy: false }, (b) => clicked.push(b.blockId));
  assert.equal(btn.textContent, "Open Right Window");
  assert.equal(btn.attrs["data-attach-right-window"], "blk-rw::0");
  assert.equal(btn.disabled, false);
  for (const fn of listeners.click || []) fn();
  assert.deepEqual(clicked, ["blk-rw"]);
});

test("test_resolveAttachBurstBehavior_manual", () => {
  const rateRes = { ok: false, statusCode: "TAB_SPAWN_RATE_LIMITED", cooldownMs: 6000 };
  const manual = AttachSubCardHelper.resolveAttachBurstBehavior({ isNewSpawn: true, isAuto: false, humanOverride: false, relayRes: rateRes, defaultBurstMs: 8000 });
  assert.deepEqual([manual.queueAcrossBurstWindow, manual.shouldRetryBurst, manual.retryDelayMs], [false, false, 0]);
  const auto = AttachSubCardHelper.resolveAttachBurstBehavior({ isNewSpawn: true, isAuto: true, humanOverride: false, relayRes: rateRes, defaultBurstMs: 8000 });
  assert.deepEqual([auto.queueAcrossBurstWindow, auto.shouldRetryBurst, auto.retryDelayMs], [true, true, 6000]);
  const autoOverCap = AttachSubCardHelper.resolveAttachBurstBehavior({ isNewSpawn: true, isAuto: true, humanOverride: false, relayRes: { ok: false, statusCode: "TAB_SPAWN_RATE_LIMITED", cooldownMs: 45000 }, defaultBurstMs: 8000 });
  assert.equal(autoOverCap.shouldRetryBurst, false);
});

test("test_captureSpawnMemory_override", () => {
  const bounds = { left: 1280, top: 24, width: 780, height: 1000 }, st = { draftTarget: "new" };
  const mem = AttachSubCardHelper.captureSpawnMemory(st, { openRightWindow: true, windowBounds: bounds });
  assert.deepEqual([mem.lastOpenRightWindow, mem.lastSpawnMode, st.lastOpenRightWindow], [true, "right_docked_window", true]);
  assert.deepEqual(mem.lastWindowBounds, bounds);
  const ov = AttachSubCardHelper.buildHumanOverrideOptions(st, { shouldSend: false });
  assert.deepEqual([ov.humanOverride, ov.openRightWindow, ov.target, ov.spawnMode, ov.autoAttach], [true, true, "window", "right_docked_window", false]);
  assert.deepEqual(ov.windowBounds, bounds);
  const explicitTab = AttachSubCardHelper.buildHumanOverrideOptions(st, { target: "new", openRightWindow: false });
  assert.deepEqual([explicitTab.target, explicitTab.openRightWindow, explicitTab.humanOverride], ["new", false, true]);
});

test("test_lintMvipDiscoveryFiles_rawCode", () => {
  assert.deepEqual(AttachSubCardHelper._lintMvipDiscoveryFiles({ start_sprint_discovery: false, files: ["chatx/lib/javascript/mxy/chatx/GemxHudView.js", "@bundle:chatx"] }), []);
  assert.deepEqual(AttachSubCardHelper._lintMvipDiscoveryFiles({ start_sprint_discovery: true, files: ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "Makefile", ".Makefile.inherit", "chatx/Makefile", "chatx/docs/AGENTS.md", "chatx/docs/INTERFACE.md"] }), []);
  const warns = AttachSubCardHelper._lintMvipDiscoveryFiles({
    start_sprint_discovery: true,
    files: ["AGENTS.md", "@bundle:chatx", "@bundle_all:tasks", "chatx/lib/javascript/mxy/chatx/GemxHudView.js", "chatx/ext/background.js", "chatx/bin/check_chatx.js", "tasks/tests/TestFoo.py"],
  });
  assert.equal(warns.length, 2);
  assert.match(warns[0], /full code bundles.*@bundle:chatx/i);
  assert.match(warns[1], /raw code files.*GemxHudView\.js/i);
});

test("test_createWarmUpCheckbox_default", () => {
  const inserted = [], changes = [];
  const parentNode = {
    children: [],
    insertBefore(node, ref) {
      inserted.push({ node, ref });
      this.children.push(node);
    },
  };
  const autoSendEl = { parentNode, nextSibling: { tagName: "BUTTON" } };
  const mockDoc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        style: {},
        attrs: {},
        children: [],
        listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        appendChild(ch) { this.children.push(ch); },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
      };
    },
  };
  const st = { valid: true, busy: false, draftWarmUp: false };
  const wrap = AttachSubCardHelper._createWarmUpCheckbox(
    mockDoc,
    { blockId: "blk-wu", domCardId: "blk-wu::0" },
    st,
    (blk, next) => changes.push({ id: blk.blockId, next }),
    { autoSendEl }
  );
  assert.equal(wrap.labelSpan.textContent, "Warm-up");
  assert.equal(wrap.checkbox.checked, false);
  assert.equal(wrap.checkbox.disabled, false);
  assert.equal(wrap.attrs["data-attach-warmup-wrap"], "blk-wu::0");
  assert.equal(wrap.checkbox.attrs["data-attach-warmup"], "blk-wu::0");
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].node, wrap);
  assert.equal(inserted[0].ref, autoSendEl.nextSibling);

  wrap.checkbox.checked = true;
  for (const fn of wrap.checkbox.listeners.change || []) fn();
  assert.equal(st.draftWarmUp, true);
  assert.deepEqual(changes, [{ id: "blk-wu", next: true }]);
});

test("test_setDraftWarmUp_toggle", () => {
  const st = { draftWarmUp: false, directive: {} };
  const map = new Map([["blk-w::0", st]]);
  assert.equal(AttachSubCardHelper._shouldRunWarmUp(st, {}, true), false);
  AttachSubCardHelper._setDraftWarmUp(map, "blk-w", true);
  assert.equal(st.draftWarmUp, true);
  assert.equal(AttachSubCardHelper._shouldRunWarmUp(st, {}, true), true);
  assert.equal(AttachSubCardHelper._shouldRunWarmUp(st, { warmupTurn1: false }, true), false);
  assert.equal(AttachSubCardHelper._shouldRunWarmUp(st, {}, false), false);
  const parsed = GemxConfig.parseAttachDirectiveJson(JSON.stringify({ target: "new", warmup_turn1: true, files: ["AGENTS.md"], prompt: "[MED] Go" }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.directive.warmup_turn1, true);
});

test("test_buildWarmUpRelayPayload_mint", () => {
  const base = {
    type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW,
    target: "new",
    spawnMode: "same_window_tab",
    cleanSlate: true,
    exclusiveClaim: true,
    claimId: "claim-1",
    tier: "mechanical",
    model: "4 Neon",
    gear: "MED",
    shouldSend: false,
    fileSpecs: [{ name: "seed.txt", content: "# pack\n" }],
    packName: "seed.txt",
    prompt: "[MED]\nRun Recon.",
    chainCount: 1,
    startSprintDiscovery: true,
  };
  const warm = AttachSubCardHelper._buildWarmUpRelayPayload(base);
  assert.deepEqual([warm.warmUpHandshake, warm.target, warm.model, warm.gear, warm.shouldSend], [true, "new", "4 Neon", "LOW", true]);
  assert.deepEqual([warm.fileSpecs, warm.packName, warm.claimId], [[], "", "claim-1"]);
  assert.equal(warm.prompt, "/neon low\nReply ONLY with READY and zero other text.");

  const follow = AttachSubCardHelper._buildPostWarmUpSeedPayload(base, { ok: true, tabId: 905 });
  assert.deepEqual([follow.target, follow.tabId, follow.cleanSlate, follow.warmUpCompleted], ["current", 905, false, true]);
  assert.deepEqual([follow.gear, follow.shouldSend, follow.startSprintDiscovery], ["MED", false, true]);
  assert.equal(follow.fileSpecs.length, 1);
  assert.equal(follow.spawnMode, undefined);
});

test("test_dispatchRelayWithWarmUp_abort", async () => {
  const sent = [];
  const base = {
    type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW,
    target: "new",
    gear: "MED",
    fileSpecs: [{ name: "seed.txt", content: "# ok\n" }],
    prompt: "[MED]\nRecon",
  };
  const failed = await AttachSubCardHelper._dispatchRelayWithWarmUp({
    runtimeMessenger: async (m) => { sent.push(m); return { ok: false, error: "spawn blocked" }; },
    relayMsg: base,
    state: { draftWarmUp: true },
    isNewSpawn: true,
  });
  assert.deepEqual([failed.ok, sent.length, sent[0].warmupTurn1], [false, 1, true]);
  assert.equal(sent[0].fileSpecs.length, 1);

  const direct = [];
  const bypass = await AttachSubCardHelper._dispatchRelayWithWarmUp({
    runtimeMessenger: async (m) => { direct.push(m); return { ok: true, tabId: 301 }; },
    relayMsg: base,
    state: { draftWarmUp: false },
    isNewSpawn: true,
  });
  assert.deepEqual([bypass.ok, direct.length, direct[0].warmupTurn1], [true, 1, false]);
});
