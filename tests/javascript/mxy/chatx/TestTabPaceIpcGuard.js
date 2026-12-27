import test from "node:test";
import assert from "node:assert/strict";
import { TabPaceIpcGuard } from "../../../../lib/javascript/mxy/chatx/TabPaceIpcGuard.js";

function createFakeTimers() {
  let nextId = 1;
  const scheduled = new Map();
  return {
    scheduled,
    setTimeoutFn(fn, ms) {
      const id = nextId++;
      scheduled.set(id, { fn, ms });
      return id;
    },
    clearTimeoutFn(id) {
      scheduled.delete(id);
    },
    async fireAll() {
      const list = Array.from(scheduled.values());
      scheduled.clear();
      for (const item of list) await item.fn();
    },
  };
}

test("test_dwell_phases", async () => {
  const sleeps = [];
  const seen = [];
  const seq = [0.0, 0.25, 0.5, 0.75, 1.0];
  let idx = 0;
  const guard = new TabPaceIpcGuard({
    rngFn: () => seq[idx++ % seq.length],
    sleepFn: async (ms) => { sleeps.push(ms); },
    onDwell: (ev) => { seen.push(ev); },
  });

  for (const phase of TabPaceIpcGuard.PHASES) {
    const res = await guard.dwell(phase);
    assert.equal(res.waited, true);
    assert.equal(res.phase, phase);
    assert.ok(res.delayMs >= 1200 && res.delayMs <= 2600);
  }
  assert.deepEqual(sleeps, [1200, 1550, 1900, 2250, 2600]);
  assert.deepEqual(seen.map((e) => e.phase), ["cold_tab_ready", "picker_sync", "upload", "prompt_fill", "send"]);

  const fbSleeps = [];
  const fbRes = await guard.dwell("picker_sync", {
    forceFallback: true,
    rngFn: () => 0.5,
    sleepFn: async (ms) => { fbSleeps.push(ms); },
  });
  assert.deepEqual(fbRes, { waited: true, delayMs: 1900, phase: "picker_sync", skipped: false });
  assert.deepEqual(fbSleeps, [1900]);
});

test("test_dwell_skip", async () => {
  const sleeps = [];
  const guard = new TabPaceIpcGuard({ skipHumanPace: true, sleepFn: async (ms) => { sleeps.push(ms); } });
  const r1 = await guard.dwell("upload");
  const r2 = await guard.dwell("send", { forceFallback: true });
  assert.deepEqual([r1.waited, r1.delayMs, r2.waited, r2.delayMs], [false, 0, false, 0]);
  assert.deepEqual(sleeps, []);
});

test("test_sendTabMessage_timeout", async () => {
  const timers = createFakeTimers();
  const detached = [];
  const hungCalls = [];
  const keepAwake = { async release(tabId, reason) { detached.push({ tabId, reason }); } };
  const chromeApi = { tabs: { sendMessage: () => new Promise(() => {}) } };

  const guard = new TabPaceIpcGuard({
    chromeApi,
    keepAwake,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    onTabHung: (tabId, info) => hungCalls.push({ tabId, op: info.op }),
  });

  const pending = guard.sendTabMessage(71, { type: "GEMX_SPRINT_HEARTBEAT_TICK" });
  assert.equal(guard.shouldSkipTick(71), true);
  const dup = await guard.sendTabMessage(71, { type: "DUP" });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, "ipc_in_flight");

  assert.equal(Array.from(timers.scheduled.values())[0].ms, 4000);
  await timers.fireAll();
  const out = await pending;
  assert.equal(out.ok, false);
  assert.equal(out.timedOut, true);
  assert.equal(out.hung, true);
  assert.equal(guard.shouldSkipTick(71), true);
  assert.deepEqual(detached, [{ tabId: 71, reason: "ipc_timeout_hung_tab" }]);
  assert.deepEqual(hungCalls, [{ tabId: 71, op: "sendMessage" }]);
});

test("test_executeScript_fallback", async () => {
  const timers = createFakeTimers();
  const detached = [];
  const keepAwake = { async release(tabId, reason) { detached.push({ tabId, reason }); } };
  let calls = 0;
  const chromeApi = {
    scripting: {
      executeScript() {
        calls += 1;
        return calls === 1 ? new Promise(() => {}) : Promise.resolve([{ result: "ok" }]);
      },
    },
  };
  const guard = new TabPaceIpcGuard({
    chromeApi,
    keepAwake,
    forceFallback: true,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  const p = guard.executeScript(81, { target: { tabId: 81 }, world: "MAIN", func: () => 1 });
  await timers.fireAll();
  const timedOut = await p;
  assert.equal(timedOut.timedOut, true);
  assert.deepEqual(detached, [{ tabId: 81, reason: "ipc_timeout_hung_tab" }]);
  assert.equal(guard.getTabState(81).ticksPaused, true);

  assert.equal(guard.resetTab(81), true);
  assert.equal(guard.shouldSkipTick(81), false);
  const ok = await guard.executeScript(81, { target: { tabId: 81 }, func: () => 2 });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.results, [{ result: "ok" }]);
});

test("test_tickHeartbeatTab_pauseAndClose", async () => {
  const timers = createFakeTimers();
  const detached = [];
  const keepAwake = { async release(tabId, reason) { detached.push({ tabId, reason }); } };
  let sends = 0;
  const chromeApi = {
    runtime: { lastError: null },
    tabs: {
      sendMessage(tabId, _payload, cb) {
        sends += 1;
        if (tabId === 91) return new Promise(() => {});
        chromeApi.runtime.lastError = { message: "Could not establish connection. Receiving end does not exist." };
        cb();
        chromeApi.runtime.lastError = null;
      },
    },
  };
  const guard = new TabPaceIpcGuard({
    chromeApi,
    keepAwake,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  const first = guard.tickHeartbeatTab(91, { type: "TICK" });
  const during = await guard.tickHeartbeatTab(91, { type: "TICK" });
  assert.equal(during.skipped, true);
  assert.equal(during.paused, true);
  assert.equal(during.reason, "ipc_in_flight");

  await timers.fireAll();
  const hung = await first;
  assert.equal(hung.timedOut, true);
  assert.equal(hung.paused, true);
  assert.equal(hung.closed, false);
  assert.deepEqual(detached, [{ tabId: 91, reason: "ipc_timeout_hung_tab" }]);

  const afterHang = await guard.tickHeartbeatTab(91, { type: "TICK" });
  assert.equal(afterHang.skipped, true);
  assert.equal(afterHang.paused, true);
  assert.equal(afterHang.reason, "tab_hung_paused");
  assert.equal(sends, 1);

  const closedRes = await guard.tickHeartbeatTab(92, { type: "TICK" });
  assert.equal(closedRes.ok, false);
  assert.equal(closedRes.closed, true);
  assert.equal(closedRes.paused, false);
});

test("test_getShared_bindAndReset", () => {
  TabPaceIpcGuard.resetShared();
  const ka = { release() {} };
  const s1 = TabPaceIpcGuard.getShared({ keepAwake: ka });
  const s2 = TabPaceIpcGuard.getShared({ chromeApi: { tabs: {} } });
  assert.equal(s1, s2);
  assert.equal(s1.keepAwake, ka);
  assert.deepEqual(s1.chromeApi, { tabs: {} });
  TabPaceIpcGuard.resetShared();
  const s3 = TabPaceIpcGuard.getShared();
  assert.notEqual(s3, s1);
  TabPaceIpcGuard.resetShared();
});
