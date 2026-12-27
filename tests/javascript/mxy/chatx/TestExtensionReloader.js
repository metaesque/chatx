import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExtensionReloader } from "../../../../lib/javascript/mxy/chatx/ExtensionReloader.js";
import { SprintCompletionAutomator } from "../../../../lib/javascript/mxy/chatx/SprintCompletionAutomator.js";
import {
  checkServiceWorkerImports,
  findJsDocViolationsInSource,
} from "../../../../bin/check_chatx.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

test("test_isBusyPageState_and_sources", () => {
  for (const st of ["UPLOADING", "SUBMITTED_PRE_MOUNT", "THINKING", "STREAMING"]) {
    assert.equal(ExtensionReloader.isBusyPageState(st), true);
  }
  for (const st of ["IDLE", "COMPLETE", "ERROR_QUOTA", "ERROR_STREAM", ""]) {
    assert.equal(ExtensionReloader.isBusyPageState(st), false);
  }
  const sem = {
    activeLeases: new Map([[22, {}], [7, {}]]),
    getStatus: () => ({ activeTabIds: [22, 14] }),
  };
  assert.deepEqual(ExtensionReloader.inspectSemaphoreBusyTabs(sem), [7, 14, 22]);
  const qm = { _activeStreamTabs: new Set([31, 9]) };
  assert.deepEqual(ExtensionReloader.inspectQuotaMonitorBusyTabs(qm), [9, 31]);
});

test("test_inspectLiveGeminiTabs_statesAndStop", async () => {
  const tabsByState = new Map([
    [10, { pageState: "IDLE", stopVisible: false }],
    [11, { pageState: "COMPLETE", stopVisible: false }],
    [12, { pageState: "THINKING", stopVisible: false }],
    [13, { pageState: "IDLE", stopVisible: true }],
  ]);
  const chromeApi = {
    tabs: {
      async query() {
        return [
          { id: 10, url: "https://gemini.google.com/app/a" },
          { id: 11, url: "https://gemini.google.com/u/1/app/b" },
          { id: 12, url: "https://gemini.google.com/app/c" },
          { id: 13, url: "https://gemini.google.com/app/d" },
          { id: 99, url: "https://example.com/non-gemini" },
        ];
      },
    },
  };
  const live = await ExtensionReloader.inspectLiveGeminiTabs(chromeApi, {
    probeTabFn: async (tabId) => tabsByState.get(tabId),
  });
  assert.deepEqual(live.checkedTabIds, [10, 11, 12, 13]);
  assert.deepEqual(
    live.busyTabs.map((t) => ({ tabId: t.tabId, stopVisible: t.stopVisible })),
    [
      { tabId: 12, stopVisible: false },
      { tabId: 13, stopVisible: true },
    ]
  );
});

test("test_reloadIfIdle_refusesBusyTabs", async () => {
  let reloadCalls = 0;
  const chromeApi = {
    runtime: { id: "gemx-ext", reload: () => { reloadCalls += 1; } },
    tabs: {
      async query() {
        return [
          { id: 101, url: "https://gemini.google.com/app/c1" },
          { id: 102, url: "https://gemini.google.com/app/c2" },
          { id: 103, url: "https://gemini.google.com/app/c3" },
        ];
      },
    },
  };
  const res = await ExtensionReloader.reloadIfIdle({
    chromeApi,
    semaphore: { getStatus: () => ({ activeTabIds: [101] }) },
    quotaMonitor: { _activeStreamTabs: new Set([102]) },
    probeTabFn: async (tabId) =>
      tabId === 103
        ? { pageState: "STREAMING", stopVisible: true }
        : { pageState: "IDLE", stopVisible: false },
  });
  assert.equal(res.ok, false);
  assert.equal(res.busy, true);
  assert.equal(res.reloading, false);
  assert.equal(res.statusCode, "ACTIVE_STREAMS_BUSY");
  assert.deepEqual(res.activeTabIds, [101, 102, 103]);
  assert.equal(reloadCalls, 0);
  assert.match(ExtensionReloader.formatReloadNotice(res), /#101, #102, #103/);
});

test("test_reloadIfIdle_acksBeforeRuntimeReload", async () => {
  const order = [];
  const chromeApi = {
    runtime: {
      id: "gemx-ext",
      reload() {
        order.push("reload");
      },
    },
    tabs: {
      query(_q, cb) {
        cb([{ id: 44, url: "https://gemini.google.com/u/0/app/idle" }]);
      },
    },
    scripting: {
      async executeScript(spec) {
        const fnSrc = String(spec.func);
        if (fnSrc.includes("_probeLiveStreamInMainWorld")) {
          return [{ result: { ok: true, pageState: "COMPLETE", stopVisible: false } }];
        }
        return [{ result: "1.5.0" }];
      },
    },
  };

  const ackRes = await new Promise((resolve) => {
    const handled = ExtensionReloader.handleBackgroundMessage(
      { type: ExtensionReloader.MSG_RELOAD_IF_IDLE },
      { tab: { id: 44, url: "https://gemini.google.com/u/0/app/idle" } },
      (payload) => {
        order.push("ack");
        resolve(payload);
      },
      {
        chromeApi,
        semaphore: { getStatus: () => ({ activeTabIds: [] }) },
        quotaMonitor: { _activeStreamTabs: new Set() },
      }
    );
    assert.equal(handled, true);
  });

  assert.equal(ackRes.ok, true);
  assert.equal(ackRes.reloading, true);
  assert.deepEqual(ackRes.activeTabIds, []);
  assert.deepEqual(order, ["ack", "reload"]);
  assert.equal(ExtensionReloader.handleBackgroundMessage({ type: "OTHER" }, {}, () => {}), null);
});

test("test_handleBackgroundMessage_finisher", async () => {
  const removedTabs = [];
  const renamePayloads = [];
  const chromeApi = {
    tabs: { remove: (id, cb) => { removedTabs.push(id); cb(); } },
    runtime: {},
  };
  const closeRes = await new Promise((resolve) => {
    const handled = ExtensionReloader.handleBackgroundMessage(
      { type: SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB },
      { tab: { id: 707 } },
      resolve,
      { chromeApi }
    );
    assert.equal(handled, true);
  });
  assert.equal(closeRes.ok, true);
  assert.equal(closeRes.closed, true);
  assert.deepEqual(removedTabs, [707]);

  const renameRes = await new Promise((resolve) => {
    const handled = ExtensionReloader.handleBackgroundMessage(
      { type: SprintCompletionAutomator.MSG_RENAME_CHAT_SIDEBAR, title: "chatx: Sprint SPRINT-FINISHER", chatId: "chat77" },
      { tab: { id: 707 } },
      resolve,
      {
        chromeApi,
        executeInMainWorld: async (tabId, _runner, payload) => {
          renamePayloads.push({ tabId, payload });
          return { ok: true, renamed: true, title: payload.title, chatId: payload.chatId };
        },
      }
    );
    assert.equal(handled, true);
  });
  assert.equal(renameRes.ok, true);
  assert.equal(renameRes.renamed, true);
  assert.deepEqual(renamePayloads, [{ tabId: 707, payload: { title: "chatx: Sprint SPRINT-FINISHER", chatId: "chat77" } }]);
});

test("test_requestIdleReload_and_hudButton", async () => {
  const notices = [];
  let nextReply = { ok: false, busy: true, activeTabIds: [51, 62] };
  const handlers = {};
  const fakeDoc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        type: "",
        id: "",
        className: "",
        textContent: "",
        title: "",
        disabled: false,
        addEventListener(ev, fn) {
          handlers[ev] = fn;
        },
      };
    },
  };
  const btn = ExtensionReloader.createReloadButton(fakeDoc, {
    id: "gxBtnReloadChelax",
    runtimeMessenger: async (msg) => {
      assert.equal(msg.type, ExtensionReloader.MSG_RELOAD_IF_IDLE);
      return nextReply;
    },
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
  });
  assert.equal(btn.textContent, "Reload ChelaX");
  await handlers.click();
  assert.equal(btn.disabled, false);
  assert.equal(notices[0].isErr, true);
  assert.match(notices[0].msg, /#51, #62/);

  nextReply = { ok: true, reloading: true, activeTabIds: [] };
  await handlers.click();
  assert.equal(btn.disabled, true);
  assert.equal(notices[1].isErr, false);
  assert.match(notices[1].msg, /Reloading ChelaX/);
});

test("test_swImports_and_jsdocHygiene", () => {
  const relFile = path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/ExtensionReloader.js");
  const src = fs.readFileSync(relFile, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(src, "ExtensionReloader.js"), []);
  assert.equal(/\b(?:window|document|localStorage|sessionStorage)\b/.test(src), false);
  const swRes = checkServiceWorkerImports(GEMX_ROOT, { throwOnViolation: true });
  assert.equal(swRes.ok, true);
  assert.ok(swRes.visitedFiles.includes("lib/javascript/mxy/chatx/ExtensionReloader.js"));
});
