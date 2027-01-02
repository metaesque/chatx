import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { WarmupHandshakeHelper } from "../../../../lib/javascript/mxy/chatx/WarmupHandshakeHelper.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_resolveWarmupFlag_defaults", () => {
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({}), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ target: "new" }), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ target: "new", warmup_turn1: "true" }), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ target: "new", warmupTurn1: 1 }), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ target: "new" }, { warmupTurn1: "yes" }), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ directive: { target: "new" }, draftWarmUp: false }), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ target: "current", warmup_turn1: true }), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ warmup_turn1: true }, {}, false), false);
});

test("test_resolveWarmupFlag_override", () => {
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ target: "new", warmup_turn1: true }), true);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ target: "new", warmupTurn1: true }), true);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ target: "new", warm_up: true }), true);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ directive: { target: "new", warmup_turn1: true }, draftWarmUp: false }), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ directive: { target: "new" }, draftWarmUp: true }), true);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ draftWarmUp: true }, { warmupTurn1: false }), false);
  assert.equal(WarmupHandshakeHelper.resolveWarmupFlag({ draftWarmUp: false }, { warmupTurn1: true }), true);
});

test("test_mountWarmupCheckbox_unchecked", () => {
  const inserted = [];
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
        tagName: tag.toUpperCase(), style: {}, attrs: {}, children: [], listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        appendChild(ch) { this.children.push(ch); },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
      };
    },
  };
  const st = { valid: true, busy: false, draftWarmUp: false };
  const wrap = WarmupHandshakeHelper.mountWarmupCheckbox(mockDoc, { blockId: "b1", domCardId: "b1::0" }, st, null, { autoSendEl });
  assert.equal(wrap.labelSpan.textContent, "Warm-up");
  assert.equal(wrap.checkbox.checked, false);
  assert.equal(wrap.checkbox.disabled, false);
  assert.equal(wrap.checkbox.attrs["data-attach-warmup"], "b1::0");
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].ref, autoSendEl.nextSibling);
});

test("test_mountWarmupCheckbox_toggle", () => {
  const events = [];
  const mockDoc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(), style: {}, attrs: {}, children: [], listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        appendChild(ch) { this.children.push(ch); },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
      };
    },
  };
  const st = { valid: true, busy: false, draftWarmUp: false };
  const wrap = WarmupHandshakeHelper.mountWarmupCheckbox(mockDoc, { blockId: "b2" }, st, (blk, val) => events.push([blk.blockId, val]));
  wrap.checkbox.checked = true;
  for (const fn of wrap.checkbox.listeners.change || []) fn();
  assert.equal(st.draftWarmUp, true);
  assert.deepEqual(events, [["b2", true]]);
});

test("test_buildWarmupTurn1Prompt_kvpad", () => {
  const padLine = "[WMC-KV-PAD v1 chat=root_app: 01=a1b2c3 02=d4e5f6]\n[WMC-KV t=1 pin=112233]";
  const srcPrompt = "[MED]\nRun Recon now.\n\n" + padLine;
  const t1 = WarmupHandshakeHelper.buildWarmupTurn1Prompt({ sourcePrompt: srcPrompt });
  assert.equal(t1.startsWith("/neon low\nReply ONLY with READY and zero other text."), true);
  assert.equal(t1.includes("[WMC-KV-PAD v1 chat=root_app: 01=a1b2c3 02=d4e5f6]"), true);
  assert.equal(t1.includes("[WMC-KV t=1 pin=112233]"), true);
  const stripped = WarmupHandshakeHelper.stripKvPadTrailer(srcPrompt);
  assert.equal(stripped, "[MED]\nRun Recon now.");
  const viaGuard = WarmupHandshakeHelper.buildWarmupTurn1Prompt({
    kvGuardActive: true,
    compactionGuard: { stampOutboundText: (txt, o) => txt + "\n\n[WMC-KV-PAD v1 chat=g: 01=abcdef] #" + o.turnIndex },
  });
  assert.equal(viaGuard.includes("[WMC-KV-PAD v1 chat=g: 01=abcdef] #1"), true);
});

test("test_buildWarmupLaunchPlan_bypass", () => {
  const msg = { target: "new", gear: "MED", prompt: "[MED]\nDirect", fileSpecs: [{ name: "a.txt", content: "hi" }] };
  const plan = WarmupHandshakeHelper.buildWarmupLaunchPlan(msg);
  assert.equal(plan.shouldWarmup, false);
  assert.equal(plan.turn1Msg, msg);
  assert.equal(plan.deferredPayload, null);
});

test("test_buildWarmupLaunchPlan_warmup", () => {
  const pad = "[WMC-KV-PAD v1 chat=app: 01=0f74e2]";
  const msg = {
    type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW,
    target: "new",
    warmupTurn1: true,
    gear: "MED",
    model: "4 Neon",
    tier: "mechanical",
    shouldSend: true,
    startSprintDiscovery: true,
    packName: "mvip.txt",
    fileSpecs: [{ name: "mvip.txt", content: "# pack\n" }],
    prompt: "[MED]\nStart Recon.\n\n" + pad,
    seedDiscoveryState: { seedManifest: { sprint_id: "SP-1", max_discovery_turns: 2 }, autonomyMode: "yolo" },
  };
  const plan = WarmupHandshakeHelper.buildWarmupLaunchPlan(msg);
  assert.equal(plan.shouldWarmup, true);
  assert.deepEqual(plan.turn1Msg.fileSpecs, []);
  assert.equal(plan.turn1Msg.packName, "");
  assert.equal(plan.turn1Msg.model, "4 Neon");
  assert.equal(plan.turn1Msg.gear, "LOW");
  assert.equal(plan.turn1Msg.shouldSend, true);
  assert.equal(plan.turn1Msg.prompt.includes("Reply ONLY with READY and zero other text."), true);
  assert.equal(plan.turn1Msg.prompt.includes(pad), true);
  assert.equal(plan.deferredPayload.prompt, "[MED]\nStart Recon.");
  assert.equal(plan.deferredPayload.fileSpecs.length, 1);
  assert.equal(plan.seedSprintState.status, "WARMING_TAB");
  assert.equal(plan.seedSprintState.discoveryTurnCount, 0);
  assert.equal(plan.seedSprintState.maxDiscoveryTurns, 2);
});

test("test_isChatIdMounted_routes", () => {
  assert.equal(WarmupHandshakeHelper.isChatIdMounted("/app"), false);
  assert.equal(WarmupHandshakeHelper.isChatIdMounted("/u/0/app"), false);
  assert.equal(WarmupHandshakeHelper.isChatIdMounted("/u/1/app/"), false);
  assert.equal(WarmupHandshakeHelper.isChatIdMounted("/app/abc123def"), true);
  assert.equal(WarmupHandshakeHelper.isChatIdMounted("/u/2/app/chat_9988"), true);
  assert.equal(WarmupHandshakeHelper.isChatIdMounted("https://gemini.google.com/u/0/app/deadbeef01?foo=1"), true);
});

test("test_initWarmingTabState_seed", () => {
  let persisted = 0, heartbeats = 0;
  const ctrl = {
    state: { status: "IDLE", discoveryTurnCount: 0, maxDiscoveryTurns: 1 },
    _persistState() { persisted += 1; },
    _syncHeartbeatRegistration() { heartbeats += 1; },
    onStateChange() {},
  };
  const res = WarmupHandshakeHelper.initWarmingTabState(ctrl, {
    warmupPending: {
      prompt: "/carbon med\nRecon prompt",
      fileSpecs: [{ name: "mvip.txt", content: "x" }],
      gear: "MED",
      model: "4 Carbon",
      shouldSend: true,
      startSprintDiscovery: true,
      seedDiscoveryState: { seedManifest: { sprint_id: "SP-W", max_discovery_turns: 2 }, autonomyMode: "yolo" },
    },
  });
  assert.equal(res.ok, true);
  assert.equal(ctrl.state.status, "WARMING_TAB");
  assert.equal(ctrl.state.baselineModel, "4 Neon");
  assert.equal(ctrl.state.discoveryTurnCount, 0);
  assert.equal(ctrl.state.maxDiscoveryTurns, 2);
  assert.equal(res.initialStep.kind, "WAIT_STREAM");
  assert.equal(persisted, 1);
  assert.equal(heartbeats, 1);
});

test("test_handleWarmingTabSettledTurn_promote", async () => {
  let scopeSynced = 0;
  const ctrl = {
    state: {
      status: "WARMING_TAB",
      discoveryTurnCount: 0,
      maxDiscoveryTurns: 1,
      lastProcessedTurnNumber: 0,
      seedManifest: { sprint_id: "SP-W", max_discovery_turns: 1 },
      warmupPending: {
        prompt: "[MED]\nRecon prompt",
        fileSpecs: [{ name: "mvip.txt", content: "ok" }],
        packName: "mvip.txt",
        gear: "MED",
        model: "4 Neon",
        tier: "mechanical",
        shouldSend: true,
        startSprintDiscovery: true,
      },
    },
    pathScopeGetter: () => "/u/0/app/cid12345",
    syncSessionScopeIfChanged() { scopeSynced += 1; },
    getTurns: () => [{ turnNumber: 1 }],
    _persistState() {},
    _syncHeartbeatRegistration() {},
    onStateChange() {},
  };
  const out = await WarmupHandshakeHelper.handleWarmingTabSettledTurn(ctrl, { pageState: "IDLE", modelCount: 1 });
  assert.equal(out.handled, true);
  assert.equal(out.promoted, true);
  assert.equal(scopeSynced, 1);
  assert.equal(ctrl.state.status, "DISCOVERING");
  assert.equal(ctrl.state.warmupPending, null);
  assert.equal(ctrl.state.discoveryTurnCount, 0);
  assert.equal(ctrl.state.maxDiscoveryTurns, 1);
  assert.equal(out.nextStep.kind, "STAGE_AND_SEND");
  assert.equal(out.nextStep.fileSpecs.length, 1);
  assert.equal(out.nextStep.prompt, "[MED]\nRecon prompt");
});

test("test_handleWarmingTabSettledTurn_staged", async () => {
  const relayed = [];
  const ctrl = {
    state: {
      status: "WARMING_TAB",
      discoveryTurnCount: 0,
      maxDiscoveryTurns: 1,
      warmupPending: {
        prompt: "[HIGH]\nReview handoff",
        fileSpecs: [{ name: "pack.txt", content: "data" }],
        gear: "HIGH",
        shouldSend: false,
        startSprintDiscovery: false,
      },
    },
    pathScopeGetter: () => "/app/chat9876",
    runtimeMessenger: async (m) => { relayed.push(m); return { ok: true }; },
    getTurns: () => [{ turnNumber: 1 }],
    _persistState() {},
    _syncHeartbeatRegistration() {},
    onStateChange() {},
  };
  const out = await WarmupHandshakeHelper.handleWarmingTabSettledTurn(ctrl, { pageState: "IDLE" });
  assert.equal(out.stagedUnsent, true);
  assert.equal(out.nextStep, null);
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].shouldSend, false);
  assert.equal(relayed[0].fileSpecs.length, 1);
  assert.equal(ctrl.state.status, "IDLE");
});

test("test_handleWarmingTabSettledTurn_wait", async () => {
  let polls = 0;
  const ctrl = {
    state: {
      status: "WARMING_TAB",
      discoveryTurnCount: 0,
      maxDiscoveryTurns: 1,
      warmupPending: { prompt: "[MED]\nGo", fileSpecs: [], gear: "MED", shouldSend: true },
    },
    pathScopeGetter: () => (polls >= 2 ? "/app/promoted99" : "/app"),
    getTurns: () => [{ turnNumber: 1 }],
    _persistState() {},
    _syncHeartbeatRegistration() {},
    onStateChange() {},
  };
  const out = await WarmupHandshakeHelper.handleWarmingTabSettledTurn(ctrl, { pageState: "IDLE" }, {
    maxChatIdWaitMs: 100,
    chatIdPollMs: 10,
    sleepFn: async () => { polls += 1; },
  });
  assert.equal(out.promoted, true);
  assert.equal(polls, 2);
  assert.equal(out.nextStep.kind, "STAGE_AND_SEND");
});

test("test_flow_warmup_jsdoc", () => {
  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/WarmupHandshakeHelper.js"
  );
  const src = fs.readFileSync(srcPath, "utf8");
  assert.equal(src.includes("\x60"), false);
  assert.deepEqual(findJsDocViolationsInSource(src, "WarmupHandshakeHelper.js"), []);
});
