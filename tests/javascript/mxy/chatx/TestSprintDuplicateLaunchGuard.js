import test from "node:test";
import assert from "node:assert/strict";
import { AttachCardController } from "../../../../lib/javascript/mxy/chatx/AttachCardController.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintDuplicateLaunchGuard } from "../../../../lib/javascript/mxy/chatx/SprintDuplicateLaunchGuard.js";

function makeNode(tag = "div") {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(),
    id: "",
    textContent: "",
    title: "",
    disabled: false,
    style: {},
    attrs: {},
    children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    async clickAsync() { for (const fn of listeners.click || []) await fn(); },
    appendChild(ch) { this.children.push(ch); return ch; },
  };
}

test("test_classifySprintStatus_andParseTabId", () => {
  assert.equal(SprintDuplicateLaunchGuard.classifySprintStatus("running"), "RUNNING");
  assert.equal(SprintDuplicateLaunchGuard.classifySprintStatus("STREAMING"), "RUNNING");
  assert.equal(SprintDuplicateLaunchGuard.classifySprintStatus("DISCOVERING"), "RUNNING");
  assert.equal(SprintDuplicateLaunchGuard.classifySprintStatus("COMPLETED"), "COMPLETED");
  assert.equal(SprintDuplicateLaunchGuard.classifySprintStatus("done"), "COMPLETED");
  assert.equal(SprintDuplicateLaunchGuard.classifySprintStatus("IDLE"), null);
  assert.equal(SprintDuplicateLaunchGuard.classifySprintStatus("STOPPED"), null);
  assert.equal(SprintDuplicateLaunchGuard.classifySprintStatus("SUPERSEDED"), null);

  assert.equal(SprintDuplicateLaunchGuard.parseTabId(42), 42);
  assert.equal(SprintDuplicateLaunchGuard.parseTabId("77"), 77);
  assert.equal(SprintDuplicateLaunchGuard.parseTabId(null, "gemx:108"), 108);
  assert.equal(SprintDuplicateLaunchGuard.parseTabId(null, "tab-55"), 55);
  assert.equal(SprintDuplicateLaunchGuard.parseTabId(null, "cli:1"), null);
  assert.equal(SprintDuplicateLaunchGuard.parseTabId(null, "openclaw:9"), null);
  assert.equal(SprintDuplicateLaunchGuard.parseTabId(0, "cli:local"), null);
  assert.equal(SprintDuplicateLaunchGuard.parseTabId(true, ""), null);
});

test("test_extractAttachSprintId_skipsHandoffs", () => {
  assert.equal(
    SprintDuplicateLaunchGuard.extractAttachSprintId({
      sprint_id: "FENCE-RECEIPTS",
      continuation_handoff: true,
    }),
    ""
  );
  assert.equal(
    SprintDuplicateLaunchGuard.extractAttachSprintId(
      { sprint_id: "FENCE-RECEIPTS" },
      "[HIGH]\n### AUTO-SPRINT FRESH-CHAT CONTINUATION: FENCE-RECEIPTS"
    ),
    ""
  );
  assert.equal(
    SprintDuplicateLaunchGuard.extractAttachSprintId({
      start_sprint_discovery: true,
      sprint_seed: { sprint_id: "SP-SEED-1" },
    }),
    "SP-SEED-1"
  );
  assert.equal(
    SprintDuplicateLaunchGuard.extractAttachSprintId(
      { start_sprint_discovery: true, files: ["AGENTS.md"], prompt: "Audit gemx" },
      "[HIGH]\nAudit gemx",
      "HIGH",
      AttachCardController.buildDiscoverySeedState
    ).startsWith("attach-seed-"),
    true
  );
  assert.equal(SprintDuplicateLaunchGuard.extractAttachSprintId({ files: ["AGENTS.md"], prompt: "Hi" }), "");
});

test("test_evaluateLaunch_localStatusAndLedger", async () => {
  const localCtrl = {
    tabId: 51,
    pathScopeGetter: () => "/app/chat_51",
    state: { status: "STREAMING", plan: { sprint_id: "SP-LOCAL", title: "Local Plan" } },
  };
  const vLocal = await SprintDuplicateLaunchGuard.evaluateLaunch({
    sprintId: "SP-LOCAL",
    sprintController: localCtrl,
  });
  assert.equal(vLocal.duplicate, true);
  assert.equal(vLocal.duplicateStatus, "RUNNING");
  assert.equal(vLocal.tabId, 51);
  assert.equal(vLocal.source, "local");
  assert.match(vLocal.message, /Tab #51/);

  const bridgeRunning = {
    async getStatus() {
      return {
        ok: true,
        data: {
          open_tabs: [{ tab_id: 94, chat_scope: "/u/1/app/c94" }],
          active_sprint: { sessions: { s1: { sprint_id: "SP-REMOTE", status: "TESTING", session_id: "cli:1", chat_scope: "/u/1/app/c94" } } },
        },
      };
    },
    async sprintLedger() {
      return { ok: true, data: { ledger: { sprint_id: "SP-REMOTE", status: "COMPLETED" } } };
    },
  };
  const vRemote = await SprintDuplicateLaunchGuard.evaluateLaunch({ sprintId: "SP-REMOTE", bridge: bridgeRunning });
  assert.equal(vRemote.duplicate, true);
  assert.equal(vRemote.duplicateStatus, "RUNNING");
  assert.equal(vRemote.tabId, 94);

  const bridgeDone = {
    async getStatus() { return { ok: true, data: {} }; },
    async sprintLedger() { return { ok: true, data: { ledger: { sprint_id: "SP-DONE", status: "COMPLETED" } } }; },
  };
  const vDone = await SprintDuplicateLaunchGuard.evaluateLaunch({ sprintId: "SP-DONE", bridge: bridgeDone });
  assert.equal(vDone.duplicate, true);
  assert.equal(vDone.duplicateStatus, "COMPLETED");
  assert.equal(vDone.tabId, null);

  const vForced = await SprintDuplicateLaunchGuard.evaluateLaunch({
    sprintId: "SP-DONE",
    bridge: bridgeDone,
    forceRelaunch: true,
  });
  assert.equal(vForced.duplicate, false);
});

test("test_focusRunningTab_messengerAndFallback", async () => {
  const sentMsgs = [];
  const res1 = await SprintDuplicateLaunchGuard.focusRunningTab({
    tabId: 88,
    chatScope: "/app/c88",
    sprintId: "SP-88",
    runtimeMessenger: async (msg) => {
      sentMsgs.push(msg);
      return { ok: true, focused: true };
    },
  });
  assert.equal(res1.ok, true);
  assert.equal(sentMsgs.length, 1);
  assert.equal(sentMsgs[0].type, "GEMX_FOCUS_TAB");
  assert.equal(sentMsgs[0].tabId, 88);

  const queueCalls = [];
  const res2 = await SprintDuplicateLaunchGuard.focusRunningTab({
    tabId: null,
    chatScope: "/app/c99",
    bridge: {
      async composerQueue(payload) {
        queueCalls.push(payload);
        return { ok: true };
      },
    },
  });
  assert.equal(res2.ok, true);
  assert.equal(queueCalls[0].action, "switch_tab");
  assert.equal(queueCalls[0].selector, "/app/c99");
});

test("test_guardHudCard_bannerFocusAndForce", async () => {
  let syncHookAssign = null;
  const syncPromise = SprintDuplicateLaunchGuard.guardHudCardAction(
    { bridge: {}, sprintController: { state: { status: "IDLE" } } },
    { blockId: "blk-sync" },
    "SP-SYNC",
    "in_tab",
    { onAllowed: () => new Promise((res) => { syncHookAssign = res; }) }
  );
  assert.equal(typeof syncHookAssign, "function");
  syncHookAssign({ ok: true });
  assert.deepEqual(await syncPromise, { ok: true });

  const focused = [];
  const forcedCalls = [];
  const notices = [];
  const renderer = {
    doc: { createElement: (t) => makeNode(t) },
    bridge: {
      async getStatus() {
        return { ok: true, data: { active_sprint: { sprint_id: "SP-CARD", status: "RUNNING", tab_id: 303 } } };
      },
      async sprintLedger() { return { ok: false, status: 404 }; },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === "GEMX_FOCUS_TAB") focused.push(msg.tabId);
      return { ok: true };
    },
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    onDecorateBlocks: () => {},
    syncHudState: () => {},
    launchSprintCardInNewTab: async (_blk, opts) => { forcedCalls.push(opts); return { ok: true }; },
  };
  const block = { blockId: "blk-card-1" };
  const blocked = await SprintDuplicateLaunchGuard.guardHudCardAction(renderer, block, "SP-CARD", "new_tab");
  assert.equal(blocked.blocked, true);
  assert.match(SprintDuplicateLaunchGuard.getCardGuardSig(renderer, "blk-card-1"), /^dup:SP-CARD:RUNNING:303/);
  assert.equal(notices.length, 1);

  const panel = makeNode("div");
  const banner = SprintDuplicateLaunchGuard.renderCardGuardBanner(renderer, panel, block);
  assert.ok(banner);
  const btnRow = banner.children[1];
  assert.equal(btnRow.children[0].textContent, "Focus Running Tab");
  assert.equal(btnRow.children[1].textContent, "Force Re-Launch");

  await btnRow.children[0].clickAsync();
  assert.deepEqual(focused, [303]);

  await btnRow.children[1].clickAsync();
  assert.equal(forcedCalls.length, 1);
  assert.equal(forcedCalls[0].forceRelaunch, true);
  assert.equal(SprintDuplicateLaunchGuard.getCardGuardSig(renderer, "blk-card-1"), "dup0");
});
