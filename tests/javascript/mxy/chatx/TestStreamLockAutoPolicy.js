import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StreamLockAutoPolicy } from "../../../../lib/javascript/mxy/chatx/StreamLockAutoPolicy.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

const FIXED_NOW = Date.parse("2026-12-08T18:00:00Z");

test("test_evaluateTriggers_yoloQuota", () => {
  const calmSplitSlots = StreamLockAutoPolicy.evaluateTriggers({
    snapshots: { "0": { accountSlot: 0, fiveHourPct: 74.9, weeklyPct: 84.9, sampledAt: FIXED_NOW } },
    heartbeatEntries: [
      { tabId: 10, chatScope: "/u/0/app/a", yolo: true, status: "STREAMING" },
      { tabId: 11, chatScope: "/u/1/app/b", yolo: true, status: "RUNNING" },
    ],
    nowMs: FIXED_NOW,
  });
  assert.equal(calmSplitSlots.autoEnabled, false);
  assert.deepEqual(calmSplitSlots.triggeredSlots, []);
  assert.equal(calmSplitSlots.reason, "");
  assert.equal(calmSplitSlots.yoloCountsBySlot["0"], 1);
  assert.equal(calmSplitSlots.yoloCountsBySlot["1"], 1);

  const fhHit = StreamLockAutoPolicy.evaluateTriggers({
    snapshots: [{ accountSlot: 1, fiveHourPct: 75, weeklyPct: 30, sampledAt: FIXED_NOW }],
    nowMs: FIXED_NOW,
  });
  assert.equal(fhHit.autoEnabled, true);
  assert.deepEqual(fhHit.triggeredSlots, [1]);
  assert.ok(fhHit.reason.includes("/u/1: 5h 75% >= 75%"));

  const wkHit = StreamLockAutoPolicy.evaluateTriggers({
    snapshots: {
      accounts: { "2": { accountSlot: 2, fiveHourPct: 20, weeklyPct: 85, sampledAt: FIXED_NOW } },
    },
    nowMs: FIXED_NOW,
  });
  assert.equal(wkHit.autoEnabled, true);
  assert.deepEqual(wkHit.triggeredSlots, [2]);
  assert.ok(wkHit.reason.includes("/u/2: weekly 85% >= 85%"));

  const sameSlotYolo = StreamLockAutoPolicy.evaluateTriggers({
    heartbeatEntries: [
      {
        tabId: 21,
        url: "https://gemini.google.com/u/3/app/c1",
        autonomyMode: "yolo",
        status: "RUNNING",
      },
      { tabId: 22, chatScope: "/u/3/app/c2", yoloAutoStart: true, status: "STREAMING" },
    ],
    nowMs: FIXED_NOW,
  });
  assert.equal(sameSlotYolo.autoEnabled, true);
  assert.deepEqual(sameSlotYolo.triggeredSlots, [3]);
  assert.ok(sameSlotYolo.reason.includes("/u/3: 2 YOLO sprints >= 2"));
  assert.equal(sameSlotYolo.yoloCountsBySlot["3"], 2);
});

test("test_evaluateTriggers_expired", () => {
  const rolledOver = StreamLockAutoPolicy.evaluateTriggers({
    snapshots: [
      {
        accountSlot: 0,
        fiveHourPct: 88,
        fiveHourResetAt: FIXED_NOW - 70000,
        weeklyPct: 40,
        sampledAt: FIXED_NOW - 90000,
      },
    ],
    heartbeatEntries: [
      { tabId: 31, accountSlot: 0, yolo: true, status: "RUNNING" },
      { tabId: 32, accountSlot: 0, autonomyMode: "manual", status: "RUNNING" },
      { tabId: 33, accountSlot: 0, yolo: true, status: "PAUSED_QUOTA_WINDOW" },
      { tabId: 34, accountSlot: 0, yolo: true, status: "HALTED_HARD_STOP" },
    ],
    nowMs: FIXED_NOW,
  });
  assert.equal(rolledOver.autoEnabled, false);
  assert.deepEqual(rolledOver.triggeredSlots, []);
  assert.equal(rolledOver.yoloCountsBySlot["0"], 1);
});

test("test_sync_autoArms", () => {
  const semCalls = [];
  const fakeSemaphore = {
    enabled: false,
    setEnabled(val) {
      this.enabled = Boolean(val);
      semCalls.push(this.enabled);
      return this.enabled;
    },
    getStatus() {
      return { activeCount: 0, queuedCount: 0 };
    },
  };
  let fhPct = 50;
  let wkPct = 20;
  let hbList = [{ tabId: 1, accountSlot: 0, yolo: true, status: "STREAMING" }];
  const policy = new StreamLockAutoPolicy({
    semaphore: fakeSemaphore,
    nowFn: () => FIXED_NOW,
    quotaMonitor: {
      getStatusPayload: () => ({
        account_slot: 0,
        accounts: {
          "0": { accountSlot: 0, fiveHourPct: fhPct, weeklyPct: wkPct, sampledAt: FIXED_NOW },
        },
      }),
    },
    heartbeatRegistry: { list: () => hbList },
  });

  assert.equal(policy.sync().enabled, false);
  assert.equal(semCalls.length, 0);

  hbList = [
    { tabId: 1, accountSlot: 0, yolo: true, status: "STREAMING" },
    { tabId: 2, accountSlot: 0, yolo: true, status: "RUNNING" },
  ];
  const armedYolo = policy.sync();
  assert.equal(armedYolo.enabled, true);
  assert.equal(armedYolo.autoEnabled, true);
  assert.ok(armedYolo.reason.includes("2 YOLO sprints >= 2"));
  assert.equal(fakeSemaphore.enabled, true);
  assert.deepEqual(semCalls, [true]);

  policy.sync();
  assert.equal(semCalls.length, 1);

  hbList = [{ tabId: 1, accountSlot: 0, yolo: true, status: "STREAMING" }];
  const disarmed = policy.sync();
  assert.equal(disarmed.enabled, false);
  assert.equal(disarmed.autoEnabled, false);
  assert.deepEqual(semCalls, [true, false]);

  fhPct = 78;
  assert.equal(policy.sync().enabled, true);
  fhPct = 20;
  wkPct = 86;
  hbList = [];
  const rearmedWeekly = policy.sync();
  assert.equal(rearmedWeekly.enabled, true);
  assert.deepEqual(rearmedWeekly.triggeredSlots, [0]);
  assert.deepEqual(semCalls, [true, false, true]);
});

test("test_setManualEnabled_overrides", () => {
  const fakeSemaphore = {
    enabled: false,
    setEnabled(v) {
      this.enabled = Boolean(v);
      return this.enabled;
    },
    getStatus() {
      return { activeCount: 1, queuedCount: 0 };
    },
  };
  let wkPct = 30;
  const policy = new StreamLockAutoPolicy({
    semaphore: fakeSemaphore,
    nowFn: () => FIXED_NOW,
    quotaMonitor: {
      getStatusPayload: () => ({
        accounts: {
          "0": { accountSlot: 0, fiveHourPct: 10, weeklyPct: wkPct, sampledAt: FIXED_NOW },
        },
      }),
    },
  });

  policy.setManualEnabled(true);
  assert.equal(fakeSemaphore.enabled, true);
  wkPct = 89;
  assert.equal(policy.sync().autoEnabled, true);
  wkPct = 25;
  const afterClear = policy.sync();
  assert.equal(afterClear.autoEnabled, false);
  assert.equal(afterClear.enabled, true);

  policy.setManualEnabled(false);
  assert.equal(fakeSemaphore.enabled, false);
  wkPct = 90;
  assert.equal(policy.sync().enabled, true);
  const suppressed = policy.setManualEnabled(false, { userInitiated: true });
  assert.equal(suppressed.enabled, false);
  assert.ok(suppressed.reason.includes("manual_override_off"));

  wkPct = 40;
  assert.equal(policy.sync().enabled, false);
  wkPct = 86;
  assert.equal(policy.sync().enabled, true);

  policy.setManualOverride(false);
  assert.equal(fakeSemaphore.enabled, false);
  policy.setManualOverride(null);
  assert.equal(fakeSemaphore.enabled, true);
});

test("test_getStatus_swHygiene", () => {
  const policy = new StreamLockAutoPolicy().bindCollaborators({
    semaphore: {
      enabled: true,
      setEnabled(v) {
        this.enabled = Boolean(v);
      },
      getStatus(tabId) {
        return { holdsLease: tabId === 7, activeTabIds: [7] };
      },
    },
  });
  const st = policy.getStatus(7);
  assert.equal(st.holdsLease, true);
  assert.equal(st.enabled, false);
  assert.deepEqual(st.triggeredSlots, []);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/StreamLockAutoPolicy.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "StreamLockAutoPolicy.js"), []);

  const badProbe = ServiceWorkerImportVerifier.inspectSourceImports(
    "const lazy = import('./lazy.js');",
    "probe.js"
  );
  const violKey = Object.keys(badProbe).find(
    (k) => Array.isArray(badProbe[k]) && badProbe[k].length === 1
  );
  assert.ok(violKey);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(srcText, "StreamLockAutoPolicy.js")[violKey], []);
});
