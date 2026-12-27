import test from "node:test";
import assert from "node:assert/strict";
import { KvGuardAutoArm } from "../../../../lib/javascript/mxy/chatx/KvGuardAutoArm.js";

function makeMockStorage(initial = {}) {
  const store = JSON.parse(JSON.stringify(initial));
  return {
    raw: store,
    get(keys, cb) {
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
      }
      cb?.(out);
      return Promise.resolve(out);
    },
    set(patch, cb) {
      Object.assign(store, JSON.parse(JSON.stringify(patch)));
      cb?.();
      return Promise.resolve();
    },
  };
}

test("test_shouldAutoArm_quickSeed", () => {
  assert.equal(KvGuardAutoArm.shouldAutoArm({ autoArmKvGuard: true }), true);
  assert.equal(KvGuardAutoArm.shouldAutoArm({ autoArmKvGuard: false, presetId: "hcip:dev" }), false);
  assert.equal(KvGuardAutoArm.shouldAutoArm({ presetId: "hcip:dev" }), true);
  assert.equal(KvGuardAutoArm.shouldAutoArm({ seedMode: "project" }), true);
  assert.equal(KvGuardAutoArm.shouldAutoArm({ source: "quick_seed" }), true);
  assert.equal(KvGuardAutoArm.shouldAutoArm({}), false);
  assert.equal(KvGuardAutoArm.shouldAutoArm({ prompt: "Casual chat question", files: ["AGENTS.md"] }), false);
});

test("test_shouldAutoArm_missionControl", () => {
  assert.equal(
    KvGuardAutoArm.shouldAutoArm({
      packName: "mc_20261222_pack.txt",
      files: ["AGENTS.md"],
    }),
    true
  );
  assert.equal(
    KvGuardAutoArm.shouldAutoArm({
      files: ["AGENTS.md", "chatx/data/handoffs/mc_20261221_pm.md"],
    }),
    true
  );
  assert.equal(
    KvGuardAutoArm.shouldAutoArm({
      prompt: "[HIGH]\n# Mission Control Handoff\nContinue queue triage.",
    }),
    true
  );
  assert.equal(
    KvGuardAutoArm.shouldAutoArm({
      packName: "todo_bugfix_pack.txt",
      files: ["AGENTS.md", "tasks/docs/INTERFACE.md"],
      prompt: "[MED]\nFix parser edge case.",
    }),
    false
  );
});

test("test_armPendingTab_consumeAndPrune", async () => {
  const storage = makeMockStorage();
  const t0 = 1_700_000_000_000;

  const armed = await KvGuardAutoArm.armPendingTab(storage, {
    tabId: 88,
    chatScope: "https://gemini.google.com/u/0/app?foo=1",
    reason: "quick_seed",
    ttlMs: 30_000,
    nowMs: t0,
  });
  assert.ok(armed);
  assert.deepEqual(armed.keys, ["tab:88", "scope:/u/0/app"]);

  // Unrelated tab/scope does not match and leaves pending token intact
  const miss = await KvGuardAutoArm.consumePendingTab(storage, {
    tabId: 99,
    chatScope: "/u/1/app/manual_chat",
    nowMs: t0 + 1000,
  });
  assert.equal(miss, null);

  // Matching tab consumes both linked tab and scope keys atomically
  const hit = await KvGuardAutoArm.consumePendingTab(storage, {
    tabId: 88,
    chatScope: "/u/0/app",
    nowMs: t0 + 2000,
  });
  assert.equal(hit?.reason, "quick_seed");
  assert.deepEqual(storage.raw[KvGuardAutoArm.STORAGE_KEY_PENDING], {});

  // Expired tokens are pruned automatically and never arm
  await KvGuardAutoArm.armPendingTab(storage, {
    tabId: 77,
    reason: "mission_control",
    ttlMs: 5000,
    nowMs: t0,
  });
  const expired = await KvGuardAutoArm.consumePendingTab(storage, {
    tabId: 77,
    nowMs: t0 + 6000,
  });
  assert.equal(expired, null);
  assert.deepEqual(storage.raw[KvGuardAutoArm.STORAGE_KEY_PENDING], {});
});
