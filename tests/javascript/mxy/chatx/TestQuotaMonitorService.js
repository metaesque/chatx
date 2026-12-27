import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { QuotaMonitorService } from "../../../../lib/javascript/mxy/chatx/QuotaMonitorService.js";
import { StreamLockAutoPolicy } from "../../../../lib/javascript/mxy/chatx/StreamLockAutoPolicy.js";
import { SafeTabSpawner } from "../../../../lib/javascript/mxy/core/chromex/SafeTabSpawner.js";
import {
  CrossTabStreamSemaphore,
  SprintHeartbeatRegistry,
  installBackgroundListeners,
} from "../../../../ext/background.js";

function createMockChrome({ initialTabs = [], initialStorage = {} } = {}) {
  const alarmsMap = new Map();
  const alarmListeners = [];
  const msgListeners = [];
  const tabRemovedListeners = [];
  const storageData = { ...initialStorage };
  let openTabs = [...initialTabs];

  const chromeApi = {
    runtime: {
      id: "gemx-test-ext",
      onMessage: {
        addListener(fn) {
          msgListeners.push(fn);
        },
      },
      onConnect: { addListener() {} },
    },
    alarms: {
      create(name, spec) {
        alarmsMap.set(name, { name, ...spec });
      },
      clear(name) {
        const had = alarmsMap.delete(name);
        return Promise.resolve(had);
      },
      onAlarm: {
        addListener(fn) {
          alarmListeners.push(fn);
        },
      },
    },
    tabs: {
      query(_q, cb) {
        if (typeof cb === "function") cb(openTabs.slice());
        return Promise.resolve(openTabs.slice());
      },
      onRemoved: {
        addListener(fn) {
          tabRemovedListeners.push(fn);
        },
      },
      onUpdated: { addListener() {} },
      onActivated: { addListener() {} },
    },
    windows: { onFocusChanged: { addListener() {} } },
    debugger: { onEvent: { addListener() {} }, onDetach: { addListener() {} } },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const k of Array.isArray(keys) ? keys : [keys]) {
            if (k in storageData) out[k] = storageData[k];
          }
          if (typeof cb === "function") cb(out);
          return Promise.resolve(out);
        },
        set(obj, cb) {
          Object.assign(storageData, obj);
          if (typeof cb === "function") cb();
          return Promise.resolve();
        },
      },
      session: {
        get(_k, cb) {
          if (typeof cb === "function") cb({});
          return Promise.resolve({});
        },
        set(_o, cb) {
          if (typeof cb === "function") cb();
          return Promise.resolve();
        },
      },
    },
  };

  return {
    chromeApi,
    alarmsMap,
    alarmListeners,
    storageData,
    setOpenTabs(next) {
      openTabs = [...next];
    },
    async fireAlarm(name) {
      for (const fn of alarmListeners) await fn({ name });
    },
    async fireTabRemoved(tabId) {
      openTabs = openTabs.filter((t) => t.id !== tabId);
      for (const fn of tabRemovedListeners) await fn(tabId);
    },
    sendMessage(msg, sender = {}) {
      return new Promise((resolve) => {
        for (const fn of msgListeners) {
          const res = fn(msg, sender, resolve);
          if (res === true) return;
        }
      });
    },
  };
}

function buildUsagePageHtml({ fhPct = 42, fhMin = 90, wkPct = 12, wkDays = 3 } = {}) {
  return [
    "\x3csection\x3e\x3ch2\x3e5-hour usage\x3c/h2\x3e",
    `\x3cdiv role="progressbar" aria-valuenow="${fhPct}"\x3e\x3c/div\x3e`,
    `\x3cp\x3e${fhPct}% used · Resets in ${fhMin} min\x3c/p\x3e\x3c/section\x3e`,
    "\x3csection\x3e\x3ch2\x3eWeekly usage\x3c/h2\x3e",
    `\x3cdiv role="progressbar" aria-valuenow="${wkPct}"\x3e\x3c/div\x3e`,
    `\x3cp\x3e${wkPct}% used · Resets in ${wkDays} days\x3c/p\x3e\x3c/section\x3e`,
  ].join("\n");
}

test("test_formatRolloverAlarmName_roundTrip", () => {
  const name5h = QuotaMonitorService.formatRolloverAlarmName("5h", 2);
  assert.equal(name5h, "wmc-gemx-quota-rollover-5h-u2");
  assert.deepEqual(QuotaMonitorService.parseRolloverAlarmName(name5h), {
    windowKind: "5h",
    accountSlot: 2,
  });

  const nameWk = QuotaMonitorService.formatRolloverAlarmName("wk", "/u/0/app");
  assert.equal(nameWk, "wmc-gemx-quota-rollover-wk-u0");
  assert.deepEqual(QuotaMonitorService.parseRolloverAlarmName(nameWk), {
    windowKind: "wk",
    accountSlot: 0,
  });
  assert.equal(QuotaMonitorService.parseRolloverAlarmName("wmc-gemx-sprint-heartbeat"), null);
});

test("test_pollSlot_singleLeaderAndBridgeSync", async () => {
  const fixedNow = Date.parse("2026-12-07T08:00:00Z");
  const { chromeApi, alarmsMap, storageData } = createMockChrome();
  const usageCalls = [];
  const bridgePosts = [];

  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/quota-status")) {
      bridgePosts.push({
        url: u,
        clientHdr: init.headers?.[GemxConfig.BRIDGE.CLIENT_HEADER],
        body: JSON.parse(init.body),
      });
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ ok: true }),
        json: async () => ({ ok: true }),
      };
    }
    usageCalls.push(u);
    await new Promise((r) => setTimeout(r, 15));
    return {
      ok: true,
      status: 200,
      url: u,
      text: async () => buildUsagePageHtml({ fhPct: 48, fhMin: 60, wkPct: 19, wkDays: 4 }),
    };
  };

  const svc = new QuotaMonitorService({
    chromeApi,
    fetchFn,
    nowFn: () => fixedNow,
  });
  svc.bindChromeApi(chromeApi);

  const [r1, r2, r3] = await Promise.all([
    svc.pollSlot(1),
    svc.pollSlot("https://gemini.google.com/u/1/app/c1"),
    svc.pollSlot(1),
  ]);

  assert.equal(usageCalls.length, 1);
  assert.equal(usageCalls[0], "https://gemini.google.com/u/1/usage");
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);
  assert.equal(r1.snapshot.fiveHourPct, 48);
  assert.equal(r1.snapshot.weeklyPct, 19);

  const expected5hReset = fixedNow + 60 * 60 * 1000;
  const expectedWkReset = fixedNow + 4 * 86400 * 1000;
  assert.equal(
    alarmsMap.get("wmc-gemx-quota-rollover-5h-u1")?.when,
    expected5hReset + 61000
  );
  assert.equal(
    alarmsMap.get("wmc-gemx-quota-rollover-wk-u1")?.when,
    expectedWkReset + 61000
  );

  assert.equal(bridgePosts.length, 1);
  assert.equal(bridgePosts[0].clientHdr, GemxConfig.BRIDGE.CLIENT_ID);
  assert.equal(bridgePosts[0].body.accountSlot, 1);
  assert.equal(bridgePosts[0].body.fiveHourPct, 48);
  assert.equal(storageData[GemxConfig.QUOTA.STORAGE_KEY].accounts["1"].fiveHourPct, 48);

  const cachedRes = await svc.pollSlot(1);
  assert.equal(cachedRes.cached, true);
  assert.equal(usageCalls.length, 1);
  svc.dispose();
});

test("test_schedulePostTurnPoll_debounces2000ms", async () => {
  const fixedNow = Date.parse("2026-12-07T09:00:00Z");
  const { chromeApi } = createMockChrome();
  const scheduled = new Map();
  let nextTimerId = 1;
  let usageFetches = 0;

  const svc = new QuotaMonitorService({
    chromeApi,
    nowFn: () => fixedNow,
    setTimerFn: (fn, delayMs) => {
      const id = nextTimerId++;
      scheduled.set(id, { fn, delayMs });
      return id;
    },
    clearTimerFn: (id) => {
      scheduled.delete(id);
    },
    fetchFn: async (url) => {
      if (String(url).includes("/usage")) usageFetches += 1;
      return {
        ok: true,
        status: 200,
        url: String(url),
        headers: { get: () => "application/json" },
        text: async () =>
          String(url).includes("/usage")
            ? buildUsagePageHtml({ fhPct: 85, fhMin: 30, wkPct: 22, wkDays: 2 })
            : JSON.stringify({ ok: true }),
      };
    },
  });

  svc.observeTabPageState(10, GemxConfig.PAGE_STATES.STREAMING, "https://gemini.google.com/u/2/app/x");
  assert.equal(scheduled.size, 0);
  svc.observeTabPageState(10, GemxConfig.PAGE_STATES.COMPLETE, "https://gemini.google.com/u/2/app/x");
  svc.schedulePostTurnPoll({ accountSlot: 2, reason: "duplicate_settle" });
  assert.equal(scheduled.size, 1);

  const [onlyTimer] = Array.from(scheduled.values());
  assert.equal(onlyTimer.delayMs, 2000);
  onlyTimer.fn();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(usageFetches, 1);
  assert.equal(svc.getSnapshot(2)?.fiveHourPct, 85);
  svc.dispose();
});

test("test_handleAlarm_rolloverAndPeriodic", async () => {
  const fixedNow = Date.parse("2026-12-07T10:00:00Z");
  const { chromeApi, alarmsMap, fireAlarm, fireTabRemoved } = createMockChrome({
    initialTabs: [
      { id: 101, url: "https://gemini.google.com/u/0/app/chat_a" },
      { id: 102, url: "https://gemini.google.com/u/2/app/chat_b" },
    ],
  });
  const polledUrls = [];

  const svc = new QuotaMonitorService({
    chromeApi,
    nowFn: () => fixedNow,
    fetchFn: async (url) => {
      const u = String(url);
      if (u.includes("/usage")) {
        await new Promise((r) => setTimeout(r, 5));
        polledUrls.push(u);
      }
      return {
        ok: true,
        status: 200,
        url: u,
        headers: { get: () => "application/json" },
        text: async () =>
          u.includes("/usage")
            ? buildUsagePageHtml({ fhPct: 14, fhMin: 240, wkPct: 9, wkDays: 6 })
            : JSON.stringify({ ok: true }),
      };
    },
  });
  svc.bindChromeApi(chromeApi);
  await svc.initialize();

  const periodicSpec = alarmsMap.get(GemxConfig.QUOTA.PERIODIC_ALARM_NAME);
  assert.ok(periodicSpec);
  assert.equal(periodicSpec.periodInMinutes, 5);

  await fireAlarm(GemxConfig.QUOTA.PERIODIC_ALARM_NAME);
  assert.deepEqual(polledUrls, [
    "https://gemini.google.com/u/0/usage",
    "https://gemini.google.com/u/2/usage",
  ]);

  await fireAlarm("wmc-gemx-quota-rollover-5h-u2");
  assert.equal(polledUrls.length, 3);
  assert.equal(polledUrls[2], "https://gemini.google.com/u/2/usage");

  await fireTabRemoved(101);
  assert.equal(alarmsMap.has(GemxConfig.QUOTA.PERIODIC_ALARM_NAME), true);
  await fireTabRemoved(102);
  assert.equal(alarmsMap.has(GemxConfig.QUOTA.PERIODIC_ALARM_NAME), false);
  svc.dispose();
});

test("test_pollSlot_honorsAndRecordsWafBlocks", async () => {
  let nowMs = 1_765_100_000_000;
  const { chromeApi, alarmsMap } = createMockChrome({
    initialTabs: [{ id: 7, url: "https://gemini.google.com/u/0/app" }],
  });
  const spawner = new SafeTabSpawner({ nowFn: () => nowMs });
  let fetchCount = 0;

  const svc = new QuotaMonitorService({
    chromeApi,
    safeTabSpawner: spawner,
    nowFn: () => nowMs,
    fetchFn: async () => {
      fetchCount += 1;
      return {
        ok: true,
        status: 200,
        url: "https://www.google.com/sorry/index?continue=gemini",
        text: async () => "Unusual traffic from your computer network",
      };
    },
  });
  svc.bindChromeApi(chromeApi);
  await svc.syncPeriodicAlarm();
  assert.equal(alarmsMap.has(GemxConfig.QUOTA.PERIODIC_ALARM_NAME), true);

  const first = await svc.pollSlot(0);
  assert.equal(first.ok, false);
  assert.equal(first.wafBlocked, true);
  assert.equal(spawner.getWafStatus(chromeApi).blocked, true);
  assert.equal(alarmsMap.has(GemxConfig.QUOTA.PERIODIC_ALARM_NAME), false);

  const second = await svc.pollSlot(0, { force: true });
  assert.equal(second.wafBlocked, true);
  assert.equal(fetchCount, 1);
  svc.dispose();
});

test("test_loadCachedSnapshots_and_backgroundMsg", async () => {
  const fixedNow = Date.parse("2026-12-07T12:00:00Z");
  const { chromeApi, alarmListeners, fireAlarm, sendMessage } = createMockChrome({
    initialTabs: [{ id: 55, url: "https://gemini.google.com/u/1/app/c55" }],
    initialStorage: {
      [GemxConfig.QUOTA.STORAGE_KEY]: {
        schemaVersion: 1,
        accounts: {
          "1": {
            accountSlot: 1,
            fiveHourPct: 63,
            fiveHourResetAt: fixedNow + 3600000,
            weeklyPct: 28,
            weeklyResetAt: fixedNow + 86400000,
            sampledAt: fixedNow - 5000,
          },
        },
      },
    },
  });

  const { quotaMonitor, composerRelay, heartbeats } = installBackgroundListeners(chromeApi, {
    enableComposerRelay: false,
    fetchFn: async (url) => ({
      ok: true,
      status: 200,
      url: String(url),
      headers: { get: () => "application/json" },
      text: async () =>
        String(url).includes("/usage")
          ? buildUsagePageHtml({ fhPct: 91, fhMin: 20, wkPct: 33, wkDays: 2 })
          : JSON.stringify({ ok: true }),
    }),
  });
  assert.equal(alarmListeners.length, 1);
  await new Promise((r) => setTimeout(r, 15));

  const getRes = await sendMessage(
    { type: GemxConfig.MSG.GET_QUOTA_STATUS },
    { tab: { id: 55, url: "https://gemini.google.com/u/1/app/c55" } }
  );
  assert.equal(getRes.ok, true);
  assert.equal(getRes.accountSlot, 1);
  assert.equal(getRes.snapshot.fiveHourPct, 63);

  await fireAlarm("wmc-gemx-quota-rollover-5h-u1");
  assert.equal(quotaMonitor.getSnapshot(1)?.fiveHourPct, 91);

  const refRes = await sendMessage(
    { type: GemxConfig.MSG.REFRESH_QUOTA_STATUS, force: true },
    { tab: { id: 55, url: "https://gemini.google.com/u/1/app/c55" } }
  );
  assert.equal(refRes.ok, true);
  assert.equal(refRes.snapshot.fiveHourPct, 91);

  const settleRes = await sendMessage(
    { type: GemxConfig.MSG.NOTIFY_TURN_SETTLED },
    { tab: { id: 55, url: "https://gemini.google.com/u/1/app/c55" } }
  );
  assert.equal(settleRes.ok, true);
  assert.equal(settleRes.scheduled, true);

  quotaMonitor.dispose();
  composerRelay.stop();
  heartbeats.dispose();
});

test("test_observeTabPageState_activeStreamCounts", async () => {
  const fixedNow = Date.parse("2026-12-08T14:00:00Z");
  const { chromeApi } = createMockChrome({
    initialStorage: {
      [GemxConfig.QUOTA.STORAGE_KEY]: {
        schemaVersion: 1,
        accounts: {
          "2": {
            accountSlot: 2,
            fiveHourPct: 76,
            fiveHourResetAt: fixedNow + 3600000,
            weeklyPct: 31,
            weeklyResetAt: fixedNow + 86400000,
            sampledAt: fixedNow - 2000,
          },
        },
      },
    },
  });
  const semaphore = new CrossTabStreamSemaphore({ enabled: false, nowFn: () => fixedNow });
  const policy = new StreamLockAutoPolicy({ nowFn: () => fixedNow });
  semaphore._bindAutoPolicy(policy);

  const svc = new QuotaMonitorService({
    chromeApi,
    streamLockPolicy: policy,
    streamSemaphore: semaphore,
    nowFn: () => fixedNow,
    setTimerFn: () => 1,
    clearTimerFn: () => {},
    fetchFn: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ ok: true }),
    }),
  });
  policy.bindCollaborators({ quotaMonitor: svc });

  await svc.loadCachedSnapshots();
  assert.equal(semaphore.enabled, true);
  assert.equal(svc.getSnapshot(2)?.activeStreamCount, 0);

  svc.observeTabPageState(41, GemxConfig.PAGE_STATES.STREAMING, "https://gemini.google.com/u/2/app/a");
  svc.observeTabPageState(42, GemxConfig.PAGE_STATES.THINKING, "https://gemini.google.com/u/2/app/b");
  assert.equal(svc.getSnapshot(2)?.activeStreamCount, 2);
  assert.equal(svc.getStatusPayload(2).active_stream_count, 2);
  assert.equal(svc.getStatusPayload(2).active_streams_by_slot["2"], 2);

  svc.observeTabPageState(41, GemxConfig.PAGE_STATES.ERROR_STREAM, "https://gemini.google.com/u/2/app/a");
  assert.equal(svc.getSnapshot(2)?.activeStreamCount, 1);

  svc.observeTabPageState(42, GemxConfig.PAGE_STATES.COMPLETE, "https://gemini.google.com/u/2/app/b");
  assert.equal(svc.getSnapshot(2)?.activeStreamCount, 0);
  svc.dispose();
  assert.equal(semaphore.enabled, false);
});

test("test_installBackgroundListeners_autoLock", async () => {
  const fixedNow = Date.parse("2026-12-08T15:00:00Z");
  const mock = createMockChrome({
    initialTabs: [
      { id: 71, url: "https://gemini.google.com/u/2/app/sprint_a" },
      { id: 72, url: "https://gemini.google.com/u/2/app/sprint_b" },
    ],
  });
  const { chromeApi, sendMessage } = mock;
  let onMsgAddCalls = 0;
  const origAdd = chromeApi.runtime.onMessage.addListener;
  chromeApi.runtime.onMessage.addListener = (fn) => {
    onMsgAddCalls += 1;
    return origAdd(fn);
  };
  let fhPct = 40;
  let wkPct = 30;
  let wakeHb = null;
  const semaphore = new CrossTabStreamSemaphore({ enabled: false, nowFn: () => fixedNow });
  const heartbeats = new SprintHeartbeatRegistry({
    sleepFn: () =>
      new Promise((resolve) => {
        wakeHb = resolve;
      }),
  });

  const { quotaMonitor, composerRelay } = installBackgroundListeners(chromeApi, {
    enableComposerRelay: false,
    streamSemaphore: semaphore,
    heartbeatRegistry: heartbeats,
    fetchFn: async (url) => ({
      ok: true,
      status: 200,
      url: String(url),
      headers: { get: () => "application/json" },
      text: async () =>
        String(url).includes("/usage")
          ? buildUsagePageHtml({ fhPct, fhMin: 45, wkPct, wkDays: 3 })
          : JSON.stringify({ ok: true }),
    }),
  });

  assert.equal(onMsgAddCalls, 1);
  assert.equal(semaphore.enabled, false);

  await sendMessage(
    {
      type: GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT,
      sprintId: "SP-A",
      chatScope: "/u/2/app/sprint_a",
      yolo: true,
      status: "RUNNING",
    },
    { tab: { id: 71, url: "https://gemini.google.com/u/2/app/sprint_a" } }
  );
  assert.equal(semaphore.enabled, false);

  await sendMessage(
    {
      type: GemxConfig.MSG.REGISTER_SPRINT_HEARTBEAT,
      sprintId: "SP-B",
      chatScope: "/u/2/app/sprint_b",
      yolo: true,
      status: "STREAMING",
    },
    { tab: { id: 72, url: "https://gemini.google.com/u/2/app/sprint_b" } }
  );
  assert.equal(semaphore.enabled, true);
  const stYolo = await sendMessage(
    { type: GemxConfig.MSG.GET_STREAM_SEMAPHORE_STATUS },
    { tab: { id: 71 } }
  );
  assert.equal(stYolo.autoEnabled, true);
  assert.deepEqual(stYolo.triggeredSlots, [2]);

  await sendMessage({ type: GemxConfig.MSG.UNREGISTER_SPRINT_HEARTBEAT }, { tab: { id: 72 } });
  assert.equal(semaphore.enabled, false);

  wkPct = 86;
  await sendMessage(
    { type: GemxConfig.MSG.REFRESH_QUOTA_STATUS, force: true },
    { tab: { id: 71, url: "https://gemini.google.com/u/2/app/sprint_a" } }
  );
  assert.equal(semaphore.enabled, true);

  await sendMessage({ type: GemxConfig.MSG_SET_STREAM_SEMAPHORE, enabled: false });
  assert.equal(semaphore.enabled, false);

  semaphore.enabled = true;
  assert.equal(semaphore.enabled, true);
  semaphore.enabled = false;
  assert.equal(semaphore.enabled, false);

  wkPct = 30;
  fhPct = 30;
  await sendMessage(
    { type: GemxConfig.MSG.REFRESH_QUOTA_STATUS, force: true },
    { tab: { id: 71, url: "https://gemini.google.com/u/2/app/sprint_a" } }
  );
  assert.equal(semaphore.enabled, false);

  fhPct = 77;
  await sendMessage(
    { type: GemxConfig.MSG.REFRESH_QUOTA_STATUS, force: true },
    { tab: { id: 71, url: "https://gemini.google.com/u/2/app/sprint_a" } }
  );
  assert.equal(semaphore.enabled, true);

  quotaMonitor.dispose();
  composerRelay.stop();
  heartbeats.dispose();
  wakeHb?.();
});

test("test_pollSlot_domFallback", async () => {
  const fixedNow = Date.parse("2026-12-17T18:00:00Z");
  const { chromeApi } = createMockChrome();
  const fallbackCalls = [];
  const bridgePosts = [];
  let mode = "ok";

  const svc = new QuotaMonitorService({
    chromeApi,
    nowFn: () => fixedNow,
    bridgeSyncFn: async (snap) => {
      bridgePosts.push(snap);
    },
    fetchFn: async (url) => ({
      ok: true,
      status: 200,
      url: String(url),
      text: async () => "\x3chtml\x3e\x3cbody\x3e\x3cdiv id='app'\x3eLoading usage...\x3c/div\x3e\x3c/body\x3e\x3c/html\x3e",
    }),
    domFallbackScraper: async ({ slot, url }) => {
      fallbackCalls.push({ slot, url });
      if (mode === "waf") {
        return { finalUrl: "https://www.google.com/sorry/index", html: "Unusual traffic" };
      }
      return {
        finalUrl: url,
        html: buildUsagePageHtml({ fhPct: 54, fhMin: 120, wkPct: 27, wkDays: 5 }),
      };
    },
  });

  const [r1, r2] = await Promise.all([svc.pollSlot(1), svc.pollSlot(1)]);
  assert.equal(fallbackCalls.length, 1);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r1.snapshot.fiveHourPct, 54);
  assert.equal(r1.snapshot.weeklyPct, 27);
  assert.equal(r1.snapshot.source, "leader_poll:dom_fallback");
  assert.equal(bridgePosts.length, 1);

  const spawner = new SafeTabSpawner({ nowFn: () => fixedNow });
  svc.safeTabSpawner = spawner;
  mode = "waf";
  const wafRes = await svc.pollSlot(1, { force: true });
  assert.equal(wafRes.ok, false);
  assert.equal(wafRes.wafBlocked, true);
  assert.equal(spawner.getWafStatus(chromeApi).blocked, true);
  assert.equal(svc.getStatusPayload(1).last_error, "waf_blocked");
  svc.dispose();
});

test("test_pollSlot_boundFetch", async () => {
  const fixedNow = Date.parse("2026-12-17T21:00:00Z");
  const { chromeApi } = createMockChrome();
  const origFetch = globalThis.fetch;
  let fetchHits = 0;
  globalThis.fetch = function strictWorkerFetch(url) {
    if (this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation");
    fetchHits += 1;
    const u = String(url);
    return Promise.resolve({
      ok: true, status: 200, url: u, headers: { get: () => "application/json" },
      text: async () => (u.includes("/usage") ? buildUsagePageHtml({ fhPct: 33, fhMin: 110, wkPct: 14, wkDays: 5 }) : JSON.stringify({ ok: true })),
    });
  };
  try {
    const svc = new QuotaMonitorService({ chromeApi, nowFn: () => fixedNow });
    const res = await svc.pollSlot(0, { force: true });
    assert.deepEqual([res.ok, res.snapshot.fiveHourPct, res.snapshot.weeklyPct, fetchHits >= 1], [true, 33, 14, true]);
    svc.dispose();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("test_handleMessage_passive", async () => {
  const fixedNow = Date.parse("2026-12-17T21:05:00Z");
  const { chromeApi, storageData } = createMockChrome();
  const synced = [];
  let fetchCalls = 0;
  const svc = new QuotaMonitorService({
    chromeApi, nowFn: () => fixedNow,
    fetchFn: async () => { fetchCalls += 1; return { ok: true, status: 200, text: async () => "" }; },
    bridgeSyncFn: async (snap) => { synced.push(snap); },
  });
  const reply = await new Promise((resolve) => {
    const meta = svc.handleMessage(
      {
        type: GemxConfig.MSG.GET_QUOTA_STATUS, accountSlot: 2, url: "https://gemini.google.com/u/2/usage", reason: "passive_usage_page",
        passiveSnapshot: { ok: true, accountSlot: 2, fiveHourPct: 58, fiveHourResetAt: fixedNow + 3600000, weeklyPct: 21, weeklyResetAt: fixedNow + 86400000, sampledAt: fixedNow },
      },
      { tab: { id: 91, url: "https://gemini.google.com/u/2/usage" } },
      resolve
    );
    assert.deepEqual([meta.handled, meta.async], [true, true]);
  });
  assert.deepEqual([reply.ok, reply.passiveIngested, reply.snapshot.fiveHourPct, reply.snapshot.source, fetchCalls, synced.length, storageData[GemxConfig.QUOTA.STORAGE_KEY].accounts["2"].fiveHourPct], [true, true, 58, "passive_usage_page", 0, 1, 58]);
  svc.dispose();
});

test("test_pollSlot_redirect", async () => {
  const fixedNow = Date.parse("2026-12-23T17:00:00Z");
  const { chromeApi } = createMockChrome({ initialTabs: [{ id: 12, url: "https://gemini.google.com/u/0/app" }] });
  const spawner = new SafeTabSpawner({ nowFn: () => fixedNow });
  const seenInits = [];
  let mode = "opaque", textReads = 0, fallbackCalls = 0;
  const svc = new QuotaMonitorService({
    chromeApi, safeTabSpawner: spawner, nowFn: () => fixedNow,
    domFallbackScraper: async () => { fallbackCalls += 1; return { ok: false }; },
    fetchFn: async (url, init = {}) => {
      seenInits.push({ url: String(url), redirect: init.redirect });
      const text = async () => { textReads += 1; return "<html>redirected</html>"; };
      if (mode === "opaque") return { ok: false, status: 0, type: "opaqueredirect", url: String(url), text };
      if (mode === "signin302") {
        return { ok: false, status: 302, url: String(url), headers: { get: (k) => (String(k).toLowerCase() === "location" ? "https://accounts.google.com/ServiceLogin" : null) }, text };
      }
      return { ok: false, status: 302, url: String(url), headers: { get: (k) => (String(k).toLowerCase() === "location" ? "https://www.google.com/sorry/index?continue=gemini" : null) }, text };
    },
  });
  const opq = await svc.pollSlot(0, { force: true });
  assert.deepEqual([opq.ok, opq.authOrParseBlocked, opq.signInRequired, opq.redirected, svc.getStatusPayload(0).last_error], [false, true, true, true, "sign_in_required"]);
  mode = "signin302";
  const signIn = await svc.pollSlot(0, { force: true });
  assert.deepEqual([signIn.ok, signIn.authOrParseBlocked, signIn.signInRequired, signIn.redirected, spawner.getWafStatus(chromeApi).blocked], [false, true, true, true, false]);
  mode = "sorry302";
  const waf = await svc.pollSlot(0, { force: true });
  assert.deepEqual([waf.ok, waf.wafBlocked, spawner.getWafStatus(chromeApi).blocked, svc.getStatusPayload(0).last_error], [false, true, true, "waf_blocked"]);
  assert.deepEqual([textReads, fallbackCalls], [0, 0]);
  assert.equal(seenInits.length, 3);
  assert.ok(seenInits.every((x) => x.url === "https://gemini.google.com/u/0/usage" && x.redirect === "manual"));
  svc.dispose();
});
