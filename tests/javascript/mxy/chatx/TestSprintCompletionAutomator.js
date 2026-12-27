import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { SprintCompletionAutomator } from "../../../../lib/javascript/mxy/chatx/SprintCompletionAutomator.js";

function makeMockEl(tag = "div") {
  const listeners = new Map();
  return {
    tagName: String(tag).toUpperCase(),
    id: "",
    type: "",
    className: "",
    textContent: "",
    checked: false,
    disabled: false,
    style: { cssText: "" },
    children: [],
    parentElement: null,
    appendChild(ch) {
      ch.parentElement = this;
      this.children.push(ch);
      return ch;
    },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    },
    querySelector(sel) {
      const targetId = String(sel || "").startsWith("#") ? String(sel).slice(1) : "";
      const walk = (n) => {
        for (const ch of n.children) {
          if (targetId && ch.id === targetId) return ch;
          const sub = walk(ch);
          if (sub) return sub;
        }
        return null;
      };
      return walk(this);
    },
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    },
    async trigger(ev) {
      const fn = listeners.get(ev);
      if (fn) return await fn({ target: this });
      return undefined;
    },
  };
}

test("test_formatCanonicalTitle_and_guards", () => {
  assert.equal(
    SprintCompletionAutomator.formatCanonicalTitle({
      target_projects: ["config", "chatx", "qs"],
      sprint_id: "SPRINT-FINISHER",
    }),
    "chatx: Sprint SPRINT-FINISHER"
  );
  assert.equal(SprintCompletionAutomator.formatCanonicalTitle({ target_projects: ["qs"] }), "");
  assert.equal(SprintCompletionAutomator.extractChatId("https://gemini.google.com/u/1/app/abc123def"), "abc123def");
  assert.equal(SprintCompletionAutomator.isCompletionStatus("AWAITING_MANUAL_ACTIONS"), true);
  assert.equal(SprintCompletionAutomator.isCompletionStatus("COMPLETED"), true);
  assert.equal(SprintCompletionAutomator.isCompletionStatus("RUNNING"), false);
  assert.equal(SprintCompletionAutomator.isCleanCompletedWorker({ status: "COMPLETED", manualActions: [] }), true);
  assert.equal(
    SprintCompletionAutomator.isCleanCompletedWorker({ status: "COMPLETED", manualActions: [{ title: "Reload" }] }),
    false
  );
  assert.equal(SprintCompletionAutomator.isCleanCompletedWorker({ status: "AWAITING_MANUAL_ACTIONS", manualActions: [] }), false);
});

test("test_loadSettings_and_setAutoClose", async () => {
  const backing = {};
  const storage = {
    get: (keys, cb) => cb({ ...backing }),
    set: (items, cb) => { Object.assign(backing, items); cb(); },
  };
  const auto = new SprintCompletionAutomator({ storage });
  assert.equal(await auto.loadSettings(), false);
  assert.equal(await auto.setAutoCloseCleanWorkers(true, true), true);
  assert.equal(backing[SprintCompletionAutomator.STORAGE_KEY_AUTO_CLOSE], true);

  const auto2 = new SprintCompletionAutomator({ storage });
  assert.equal(await auto2.loadSettings(), true);
});

test("test_runAutoFinish_idempotentAndAutoClose", async () => {
  const harvestCalls = [];
  const renameCalls = [];
  const relayed = [];
  const doc = { title: "Google Gemini" };
  const auto = new SprintCompletionAutomator({
    doc,
    autoCloseCleanWorkers: true,
    win: {
      location: { href: "https://gemini.google.com/u/1/app/chat778899", pathname: "/u/1/app/chat778899" },
      __WMC_GEMINI_RUNTIME__: {
        async renameChatInSidebar(opts) {
          renameCalls.push(opts);
          return { ok: true, renamed: true, sidebarMounted: true, title: opts.title };
        },
      },
    },
    harvester: {
      async harvestFullChat(opts) {
        harvestCalls.push(opts);
        return { ok: true, chatId: "chat778899", turnCount: 6, title: opts.titleOverride };
      },
    },
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, closed: true, tabId: 44 };
    },
  });

  const ctrl = {
    state: {
      status: "COMPLETED",
      manualActions: [],
      plan: { sprint_id: "SPRINT-FINISHER", target_projects: ["chatx", "qs"], manual_actions: [] },
    },
    getManualActions: () => [],
  };
  const first = await auto.runAutoFinish(ctrl);
  assert.equal(first.ok, true);
  assert.equal(first.skipped, false);
  assert.equal(first.title, "chatx: Sprint SPRINT-FINISHER");
  assert.equal(doc.title, "chatx: Sprint SPRINT-FINISHER");
  assert.equal(first.harvestOk, true);
  assert.equal(first.autoClosed, true);
  assert.equal(renameCalls.length, 1);
  assert.equal(harvestCalls.length, 1);
  assert.equal(harvestCalls[0].titleOverride, "chatx: Sprint SPRINT-FINISHER");
  assert.equal(harvestCalls[0].forceTitle, true);
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].type, SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB);

  const dup = await auto.runAutoFinish(ctrl);
  assert.equal(dup.skipped, true);
  assert.equal(harvestCalls.length, 1);
  assert.equal(relayed.length, 1);
});

test("test_syncTitleForSprint_pins", async () => {
  const titleEl = { textContent: "Gemini" };
  const doc = {
    title: "Gemini",
    querySelector: (s) => (String(s || "").includes("title") ? titleEl : null),
  };
  let obsCb = null;
  class FakeObserver {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const renameCalls = [];
  const win = {
    location: { href: "https://gemini.google.com/u/1/app/chat4455", pathname: "/u/1/app/chat4455" },
    __WMC_GEMINI_RUNTIME__: {
      async renameChatInSidebar(opts) {
        renameCalls.push(opts);
        return { ok: true, renamed: true, sidebarMounted: true, title: opts.title };
      },
    },
  };
  const auto = new SprintCompletionAutomator({ doc, win, MutationObserverCtor: FakeObserver });
  const ctrl = {
    state: {
      status: "RUNNING",
      plan: { sprint_id: "CHELAX-DOM-HARV", target_projects: ["chatx", "core"] },
    },
  };

  const first = await auto.syncTitleForSprint(ctrl);
  assert.equal(first.pinned, true);
  assert.equal(first.title, "chatx: Sprint CHELAX-DOM-HARV");
  assert.equal(doc.title, "chatx: Sprint CHELAX-DOM-HARV");
  assert.equal(titleEl.textContent, "chatx: Sprint CHELAX-DOM-HARV");
  assert.equal(first.sidebar.ok, true);
  assert.equal(renameCalls.length, 1);

  doc.title = "Google Gemini";
  obsCb();
  assert.equal(doc.title, "chatx: Sprint CHELAX-DOM-HARV");

  const second = await auto.syncTitleForSprint(ctrl);
  assert.equal(second.pinned, true);
  assert.equal(second.sidebar.skipped, true);
  assert.equal(renameCalls.length, 1);
});

test("test_runAutoFinish_diskTitleSyncFallback", async () => {
  const archiveCalls = [];
  const auto = new SprintCompletionAutomator({
    autoCloseCleanWorkers: true,
    win: { location: { href: "https://gemini.google.com/app/chat5566", pathname: "/app/chat5566" } },
    harvester: { async harvestFullChat() { return { ok: false, error: "scroll timeout" }; } },
    bridge: {
      async archiveChat(payload) {
        archiveCalls.push(payload);
        return { ok: true };
      },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === SprintCompletionAutomator.MSG_RENAME_CHAT_SIDEBAR) {
        return { ok: false, renamed: false, sidebarMounted: false, reason: "sidebar_unmounted" };
      }
      return { ok: true, closed: true };
    },
  });
  const ctrl = {
    state: {
      status: "COMPLETED",
      manualActions: [],
      plan: { sprint_id: "SP-SYNC", target_projects: ["core"] },
    },
    getManualActions: () => [],
  };
  const res = await auto.runAutoFinish(ctrl);
  assert.equal(res.harvestOk, false);
  assert.equal(res.diskTitleSynced, true);
  assert.equal(res.autoClosed, false);
  assert.equal(archiveCalls.length, 1);
  assert.equal(archiveCalls[0].force_title, true);
  assert.equal(archiveCalls[0].canonical_title, "core: Sprint SP-SYNC");
});

test("test_completeHarvestAndClose_and_drawerUi", async () => {
  let gateCompleted = 0;
  let closeCalls = 0;
  let harvestOkFlag = false;
  const doc = { createElement: (t) => makeMockEl(t) };
  const auto = new SprintCompletionAutomator({
    doc,
    win: { location: { href: "https://gemini.google.com/app/chat9900", pathname: "/app/chat9900" } },
    harvester: {
      async harvestFullChat() {
        return harvestOkFlag ? { ok: true, turnCount: 4 } : { ok: false, error: "bridge offline" };
      },
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB) {
        closeCalls += 1;
        return { ok: true, closed: true, tabId: 88 };
      }
      return { ok: true, renamed: true };
    },
  });
  const ctrl = {
    state: {
      status: "AWAITING_MANUAL_ACTIONS",
      manualActions: [{ title: "Reload" }],
      plan: { sprint_id: "SPRINT-FINISHER", target_projects: ["chatx"] },
    },
    async completeManualActionsGate() {
      gateCompleted += 1;
      this.state.status = "COMPLETED";
    },
  };

  const drawer = makeMockEl("div");
  auto.mountDrawerControls(drawer, ctrl);
  const chk = drawer.querySelector(`#${SprintCompletionAutomator.CHK_AUTO_CLOSE_WORKERS_ID}`);
  const btn = drawer.querySelector(`#${SprintCompletionAutomator.BTN_COMPLETE_HARVEST_CLOSE_ID}`);
  assert.ok(chk && btn);
  assert.equal(btn.textContent, SprintCompletionAutomator.LABEL_COMPLETE_HARVEST_CLOSE);
  chk.checked = true;
  await chk.trigger("change");
  assert.equal(auto.autoCloseCleanWorkers, true);

  const blocked = await auto.completeHarvestAndClose(ctrl);
  assert.equal(gateCompleted, 1);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.closed, false);
  assert.equal(closeCalls, 0);

  harvestOkFlag = true;
  const closed = await auto.completeHarvestAndClose(ctrl);
  assert.equal(closed.ok, true);
  assert.equal(closed.closed, true);
  assert.equal(closeCalls, 1);
});

test("test_handleBackgroundMessage_and_staticSw", async () => {
  const removedTabs = [];
  const chromeApi = {
    tabs: { remove: (id, cb) => { removedTabs.push(id); cb(); } },
    runtime: {},
  };
  const closeResp = await new Promise((resolve) => {
    const handled = SprintCompletionAutomator.handleBackgroundMessage(
      { type: SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB },
      { tab: { id: 505 } },
      resolve,
      { chromeApi }
    );
    assert.equal(handled, true);
  });
  assert.equal(closeResp.ok, true);
  assert.equal(closeResp.closed, true);
  assert.deepEqual(removedTabs, [505]);

  const renameResp = await new Promise((resolve) => {
    const handled = SprintCompletionAutomator.handleBackgroundMessage(
      { type: SprintCompletionAutomator.MSG_RENAME_CHAT_SIDEBAR, title: "chatx: Sprint S1", chatId: "c1" },
      { tab: { id: 505 } },
      resolve,
      {
        chromeApi,
        executeInMainWorld: async (_tid, runner, payload) => {
          const sandbox = {
            window: {
              __WMC_GEMINI_RUNTIME__: {
                renameChatInSidebar: async (o) => ({ ok: true, renamed: true, title: o.title, chatId: o.chatId }),
              },
            },
            document: {},
          };
          const fnSrc = Function.prototype.toString.call(runner);
          return await vm.runInNewContext(`(${fnSrc})(${JSON.stringify(payload)})`, sandbox);
        },
      }
    );
    assert.equal(handled, true);
  });
  assert.equal(renameResp.ok, true);
  assert.equal(renameResp.renamed, true);
  assert.equal(renameResp.title, "chatx: Sprint S1");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintCompletionAutomator.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "SprintCompletionAutomator.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(srcText, "SprintCompletionAutomator.js")[violKey], []);
});

test("test_mountDrawerControls_vcs", () => {
  const doc = { createElement: (t) => makeMockEl(t) };
  const auto = new SprintCompletionAutomator({ doc });
  const ctrl = {
    state: {
      status: "COMPLETED",
      plan: { sprint_id: "CHELAX-GITHUB-1", target_projects: ["tasks", "chatx"] },
      vcsSeal: {
        ok: true,
        branch: "sprint/CHELAX-GITHUB-1",
        commit_sha12: "cafebabe1234",
        provider: "github",
        remote: "origin",
      },
    },
  };
  const drawer = makeMockEl("div");
  auto.mountDrawerControls(drawer, ctrl);
  const receipt = drawer.querySelector("#gxSprintVcsReceipt");
  assert.ok(receipt);
  const summaryText = receipt.children[0].children[1].textContent;
  assert.equal(summaryText, "Sealed sprint/CHELAX-GITHUB-1 (cafebabe1234)");
});
