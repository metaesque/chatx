import test from "node:test";
import assert from "node:assert/strict";
import { BridgeSocketPool } from "../../../../lib/javascript/mxy/chatx/BridgeSocketPool.js";
import { TabPaceIpcGuard } from "../../../../lib/javascript/mxy/chatx/TabPaceIpcGuard.js";

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("test_normalizeRoute_stripsQueryAndSlash", () => {
  assert.equal(BridgeSocketPool.normalizeRoute("/workspace-files?x=1"), "/workspace-files");
  assert.equal(BridgeSocketPool.normalizeRoute("read-files/?tab_id=8#top"), "/read-files");
  assert.equal(BridgeSocketPool.normalizeRoute("http://127.0.0.1:8766/probe/?a=b"), "/probe");
  assert.equal(
    BridgeSocketPool.normalizeRoute("/raw-file?rel_path=audio/data/chunk.m4a"),
    "/raw-file"
  );
  assert.equal(BridgeSocketPool.normalizeRoute("/"), "/");

  const pool = new BridgeSocketPool();
  for (const r of [
    "/workspace-files?t=1",
    "/ingest",
    "/run-tests",
    "/pack",
    "/probe",
    "/read-files",
    "/raw-file?rel_path=audio/data/chunk.m4a",
    "/email-read",
    "/email-draft",
  ]) {
    assert.equal(pool.isHeavyRoute(r), true, `Expected heavy route: ${r}`);
  }
  for (const r of [
    "/status?session_id=gemx:1",
    "/ping",
    "/sprint-ledger",
    "/read-file",
    "/email-accounts",
  ]) {
    assert.equal(pool.isHeavyRoute(r), false, `Expected light route: ${r}`);
  }
  assert.equal(BridgeSocketPool.isRetryableRoute("/email-draft"), false);
});

test("test_execute_capsHeavyAtThreeAndFifo", async () => {
  const started = [];
  const gates = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const pool = new BridgeSocketPool({
    performFn: async ({ route }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const gate = makeDeferred();
      started.push(route);
      gates.push(gate);
      try {
        return await gate.promise;
      } finally {
        inFlight -= 1;
      }
    },
  });

  const routes = [
    "/workspace-files?refresh=1",
    "/ingest",
    "/run-tests",
    "/pack",
    "/probe",
    "/raw-file?rel_path=a.m4a",
  ];
  const pending = routes.map((route) => pool.execute({ route }));
  await new Promise((r) => setTimeout(r, 5));

  assert.equal(maxInFlight, 3);
  assert.deepEqual(started, ["/workspace-files?refresh=1", "/ingest", "/run-tests"]);
  assert.equal(pool.getStatus().activeHeavyCount, 3);
  assert.equal(pool.getStatus().queuedHeavyCount, 3);

  gates[0].resolve({ ok: true, slot: 1 });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(maxInFlight, 3);
  assert.deepEqual(started.slice(0, 4), [
    "/workspace-files?refresh=1",
    "/ingest",
    "/run-tests",
    "/pack",
  ]);

  gates[1].resolve({ ok: true, slot: 2 });
  gates[2].resolve({ ok: true, slot: 3 });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(started.length, 6);
  assert.equal(maxInFlight, 3);

  gates[3].resolve({ ok: true, slot: 4 });
  gates[4].resolve({ ok: true, slot: 5 });
  gates[5].resolve({ ok: true, slot: 6 });
  const results = await Promise.all(pending);
  assert.equal(results.length, 6);
  assert.equal(pool.getStatus().activeHeavyCount, 0);
  assert.equal(pool.getStatus().queuedHeavyCount, 0);
});

test("test_execute_lightRoutesBypassQueue", async () => {
  const heavyGates = [];
  const lightCompleted = [];

  const pool = new BridgeSocketPool({
    performFn: async ({ route }) => {
      if (pool.isHeavyRoute(route)) {
        const g = makeDeferred();
        heavyGates.push(g);
        return await g.promise;
      }
      lightCompleted.push(route);
      return { ok: true, route };
    },
  });

  const hPromises = [
    pool.execute({ route: "/run-tests" }),
    pool.execute({ route: "/ingest" }),
    pool.execute({ route: "/workspace-files" }),
    pool.execute({ route: "/raw-file?rel_path=b.m4a" }),
  ];
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(pool.getStatus().activeHeavyCount, 3);
  assert.equal(pool.getStatus().queuedHeavyCount, 1);

  const l1 = await pool.execute({ route: "/status?session_id=gemx:9" });
  const l2 = await pool.execute({ route: "/ping" });
  const l3 = await pool.execute({ route: "/sprint-ledger" });
  assert.equal(l1.ok, true);
  assert.equal(l2.ok, true);
  assert.equal(l3.ok, true);
  assert.deepEqual(lightCompleted, ["/status?session_id=gemx:9", "/ping", "/sprint-ledger"]);

  for (const g of heavyGates) g.resolve({ ok: true });
  await new Promise((r) => setTimeout(r, 5));
  for (const g of heavyGates) g.resolve({ ok: true });
  await Promise.all(hPromises);
});

test("test_execute_releasesSlotOnFailure", async () => {
  let calls = 0;
  const pool = new BridgeSocketPool({
    maxConcurrentHeavy: 1,
    performFn: async () => {
      calls += 1;
      if (calls === 1) throw new Error("Simulated socket reset");
      return { ok: true, status: 200 };
    },
  });

  const errRes = await pool.relayBridgeMessage({ route: "/ingest" });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.offline, true);
  assert.match(errRes.error, /Simulated socket reset/);
  assert.equal(pool.getStatus().activeHeavyCount, 0);

  const nextRes = await pool.relayBridgeMessage({ route: "/probe" });
  assert.equal(nextRes.ok, true);
});

test("test_relayBridgeMessage_and_pooledClient", async () => {
  const seen = [];
  const pool = new BridgeSocketPool({
    fetchFn: async (url) => {
      seen.push(url);
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true };
        },
      };
    },
  });
  const client = pool.createPooledBridgeClient({ baseUrl: "http://127.0.0.1:8766" });
  const packRes = await client.packFiles({ files: ["AGENTS.md"] });
  assert.equal(packRes.ok, true);
  assert.equal(seen[0], "http://127.0.0.1:8766/pack");
});

test("test_bindLifecycleListeners_and_seedRetry", async () => {
  let attempts = 0;
  let sleepCalls = 0;
  function strictGlobalSleep(_ms) {
    if (this !== globalThis) throw new TypeError("Illegal invocation");
    sleepCalls += 1;
    return Promise.resolve();
  }

  const seeded = await BridgeSocketPool.seedTabWithRetry(
    44,
    { type: "GEMX_SEED_SPRINT_STATE" },
    {
      delayMs: 0,
      maxAttempts: 4,
      sleepFn: strictGlobalSleep,
      chromeApi: {
        runtime: { lastError: null },
        tabs: {
          sendMessage(_id, _msg, cb) {
            attempts += 1;
            cb(attempts >= 2 ? { ok: true } : null);
          },
        },
      },
    }
  );
  assert.equal(seeded, true);
  assert.equal(attempts, 2);
  assert.equal(sleepCalls, 1);

  let removedFn = null;
  const released = [];
  BridgeSocketPool.bindLifecycleListeners({
    chromeApi: {
      tabs: { onRemoved: { addListener: (fn) => { removedFn = fn; } } },
    },
    leaseBridge: {
      async releaseLeases(arg) {
        released.push(arg);
      },
    },
  });
  removedFn(77);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(released.length, 1);
  assert.equal(released[0].sessionId, "gemx:77");
});

test("test_relayBridgeMessage_binaryAndBoundFetch", async () => {
  const rawAudio = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

  function strictGlobalFetch(url) {
    if (this !== globalThis) throw new TypeError("Illegal invocation");
    assert.match(url, /\/raw-file\?rel_path=audio\/data\/part01\.m4a$/);
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === "content-type" ? "audio/mp4" : null) },
      async arrayBuffer() {
        return rawAudio.buffer.slice(
          rawAudio.byteOffset,
          rawAudio.byteOffset + rawAudio.byteLength
        );
      },
    });
  }

  const pool = new BridgeSocketPool({ fetchFn: strictGlobalFetch });
  const relayed = await pool.relayBridgeMessage({
    baseUrl: "http://127.0.0.1:8766",
    method: "GET",
    route: "/raw-file?rel_path=audio/data/part01.m4a",
    responseType: "binary",
  });
  assert.equal(relayed.ok, true);
  assert.equal(relayed.mimeType, "audio/mp4");
  assert.equal(relayed.sizeBytes, rawAudio.byteLength);
  assert.equal(relayed.base64, Buffer.from(rawAudio).toString("base64"));

  const client = pool.createPooledBridgeClient({ baseUrl: "http://127.0.0.1:8766" });
  const clientRes = await client.fetchRawFile("audio/data/part01.m4a");
  assert.equal(clientRes.ok, true);
  assert.deepEqual(clientRes.bytes, rawAudio);
});

test("test_relayBridgeMessage_watchdogRetries", async () => {
  const sleeps = [];
  let fetchCalls = 0;
  const pool = new BridgeSocketPool({
    maxConcurrentHeavy: 1,
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
    fetchFn: async (url) => {
      fetchCalls += 1;
      if (url.endsWith("/run-tests") && fetchCalls <= 3) {
        throw new TypeError("Failed to fetch");
      }
      if (url.endsWith("/pack")) {
        throw new Error("ECONNRESET");
      }
      if (url.endsWith("/apply-quarantine")) {
        throw new TypeError("Failed to fetch");
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, recovered: true };
        },
      };
    },
  });

  const okRes = await pool.relayBridgeMessage({
    baseUrl: "http://127.0.0.1:8766",
    method: "POST",
    route: "/run-tests",
    body: { projects: ["chatx"] },
  });
  assert.equal(okRes.ok, true);
  assert.equal(fetchCalls, 4, "Pool + performHttpRequest must not double-retry 4x4");
  assert.deepEqual(sleeps, [350, 800, 1600]);

  sleeps.length = 0;
  fetchCalls = 0;
  const packFail = await pool.relayBridgeMessage({
    baseUrl: "http://127.0.0.1:8766",
    method: "POST",
    route: "/pack",
    body: { files: ["AGENTS.md"] },
  });
  assert.equal(packFail.ok, false);
  assert.equal(packFail.offline, true);
  assert.equal(fetchCalls, 4);
  assert.deepEqual(sleeps, [350, 800, 1600]);
  assert.equal(pool.getStatus().activeHeavyCount, 0);

  sleeps.length = 0;
  fetchCalls = 0;
  const quarFail = await pool.relayBridgeMessage({
    baseUrl: "http://127.0.0.1:8766",
    method: "POST",
    route: "/apply-quarantine",
  });
  assert.equal(quarFail.ok, false);
  assert.equal(fetchCalls, 1);
  assert.deepEqual(sleeps, []);

  let invCalls = 0;
  const invPool = new BridgeSocketPool({
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
    performFn: async () => {
      invCalls += 1;
      throw new Error("Extension context invalidated.");
    },
  });
  const invRes = await invPool.relayBridgeMessage({ route: "/status" });
  assert.equal(invRes.ok, false);
  assert.equal(invRes.invalidated, true);
  assert.equal(invCalls, 1);
  assert.deepEqual(sleeps, []);
});

test("test_relayBridgeMessage_stripBytes", async () => {
  const sample = new Uint8Array([0x41, 0x42, 0x43, 0x44, 0x45, 0x46]);
  const poolWithB64 = new BridgeSocketPool({
    performFn: async () => ({
      ok: true,
      status: 200,
      mimeType: "audio/mp4",
      sizeBytes: sample.byteLength,
      bytes: sample,
      base64: Buffer.from(sample).toString("base64"),
    }),
  });
  const res1 = await poolWithB64.relayBridgeMessage({
    route: "/raw-file?rel_path=audio/data/chunk1.m4a",
    responseType: "binary",
  });
  assert.equal(res1.ok, true);
  assert.equal("bytes" in res1, false);
  assert.equal(res1.base64, Buffer.from(sample).toString("base64"));

  const poolRawOnly = new BridgeSocketPool({
    performFn: async () => ({
      ok: true,
      status: 200,
      mimeType: "audio/mp4",
      sizeBytes: sample.byteLength,
      bytes: sample,
    }),
  });
  const res2 = await poolRawOnly.relayBridgeMessage({
    route: "/raw-file?rel_path=audio/data/chunk2.m4a",
    responseType: "binary",
  });
  assert.equal(res2.ok, true);
  assert.equal("bytes" in res2, false);
  assert.equal(res2.base64, Buffer.from(sample).toString("base64"));
});

test("test_sendTabMessage_timeout", async () => {
  let nextTimer = 1;
  const scheduled = new Map();
  const detached = [];
  const keepAwake = { async release(tabId, reason) { detached.push({ tabId, reason }); } };
  const guard = new TabPaceIpcGuard({
    keepAwake,
    setTimeoutFn: (fn, ms) => { const id = nextTimer++; scheduled.set(id, { fn, ms }); return id; },
    clearTimeoutFn: (id) => { scheduled.delete(id); },
  });
  const hangingChrome = { tabs: { sendMessage: () => new Promise(() => {}) } };

  const pending = BridgeSocketPool.sendTabMessage(61, { type: "PING" }, hangingChrome, { ipcGuard: guard });
  const inFlightErr = await BridgeSocketPool.sendTabMessage(61, { type: "DUP" }, hangingChrome, { ipcGuard: guard }).catch((e) => e);
  assert.equal(inFlightErr.inFlight, true);
  assert.equal(inFlightErr.reason, "ipc_in_flight");
  assert.equal(Array.from(scheduled.values())[0].ms, 4000);

  for (const item of Array.from(scheduled.values())) await item.fn();
  const timeoutErr = await pending.catch((e) => e);
  assert.equal(timeoutErr.timedOut, true);
  assert.equal(timeoutErr.hung, true);
  assert.equal(timeoutErr.reason, "ipc_timeout");
  assert.equal(guard.shouldSkipTick(61), true);
  assert.deepEqual(detached, [{ tabId: 61, reason: "ipc_timeout_hung_tab" }]);

  const pausedErr = await BridgeSocketPool.sendTabMessage(61, { type: "AFTER" }, hangingChrome, { ipcGuard: guard }).catch((e) => e);
  assert.equal(pausedErr.hung, true);
  assert.equal(pausedErr.reason, "tab_hung_paused");
});

test("test_seedTabWithRetry_hung", async () => {
  let nextTimer = 1;
  const scheduled = new Map();
  const sleeps = [];
  let attempts = 0;
  const detached = [];
  const guard = new TabPaceIpcGuard({
    keepAwake: { async release(tabId, reason) { detached.push({ tabId, reason }); } },
    setTimeoutFn: (fn, ms) => { const id = nextTimer++; scheduled.set(id, { fn, ms }); return id; },
    clearTimeoutFn: (id) => { scheduled.delete(id); },
  });
  const chromeApi = {
    tabs: {
      sendMessage() {
        attempts += 1;
        return new Promise(() => {});
      },
    },
  };

  const p = BridgeSocketPool.seedTabWithRetry(62, { type: "SEED" }, {
    chromeApi,
    ipcGuard: guard,
    maxAttempts: 5,
    delayMs: 10,
    sleepFn: async (ms) => { sleeps.push(ms); },
  });
  await Promise.resolve();
  for (const item of Array.from(scheduled.values())) await item.fn();
  const ok = await p;
  assert.equal(ok, false);
  assert.equal(attempts, 1);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(detached, [{ tabId: 62, reason: "ipc_timeout_hung_tab" }]);
});

test("test_bindLifecycleListeners_clear", async () => {
  let nextTimer = 1;
  const scheduled = new Map();
  const guard = new TabPaceIpcGuard({
    setTimeoutFn: (fn, ms) => { const id = nextTimer++; scheduled.set(id, { fn, ms }); return id; },
    clearTimeoutFn: (id) => { scheduled.delete(id); },
  });
  let removedFn = null;
  let connectFn = null;
  const chromeApi = {
    tabs: {
      sendMessage: () => new Promise(() => {}),
      onRemoved: { addListener: (fn) => { removedFn = fn; } },
    },
    runtime: {
      onConnect: { addListener: (fn) => { connectFn = fn; } },
    },
  };
  BridgeSocketPool.bindLifecycleListeners({ chromeApi, ipcGuard: guard });

  const hang = guard.sendTabMessage(63, { type: "TICK" }, { chromeApi });
  for (const item of Array.from(scheduled.values())) await item.fn();
  await hang;
  assert.equal(guard.shouldSkipTick(63), true);

  let msgListener = null;
  connectFn({
    name: "wmc-gemx-sprint-keepalive",
    sender: { tab: { id: 63 } },
    onMessage: { addListener: (fn) => { msgListener = fn; } },
    onDisconnect: { addListener() {} },
    postMessage() {},
  });
  msgListener({ active: true, explicitStart: true });
  assert.equal(guard.shouldSkipTick(63), false);

  const hang2 = guard.sendTabMessage(64, { type: "TICK" }, { chromeApi });
  for (const item of Array.from(scheduled.values())) await item.fn();
  await hang2;
  assert.equal(guard.shouldSkipTick(64), true);
  removedFn(64);
  assert.equal(guard.shouldSkipTick(64), false);
});
