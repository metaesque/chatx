import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { SprintSessionBackupStore } from "../../../../lib/javascript/mxy/chatx/SprintSessionBackupStore.js";

function makeCoordFixture(scope = "/u/1/app", tabId = null, sessMap = {}, localMap = {}) {
  let curScope = scope;
  const storage = {
    get(keys, cb) {
      const out = {};
      for (const k of keys) if (k in localMap) out[k] = localMap[k];
      cb(out);
    },
    set(obj) {
      Object.assign(localMap, obj);
    },
  };
  const sessionStorageArea = {
    get(keys, cb) {
      const out = {};
      for (const k of keys) if (k in sessMap) out[k] = sessMap[k];
      cb?.(out);
      return Promise.resolve(out);
    },
    set(obj, cb) {
      Object.assign(sessMap, obj);
      cb?.();
      return Promise.resolve();
    },
    remove(keys, cb) {
      for (const k of keys) delete sessMap[k];
      cb?.();
      return Promise.resolve();
    },
  };
  const ctrl = {
    tabId: null,
    state: { status: "IDLE", plan: null, seedManifest: null },
    hasPlanOrSeed() {
      return Boolean(this.state.plan || this.state.seedManifest);
    },
    pathScopeGetter: () => curScope,
    setScope: (next) => {
      curScope = next;
    },
    _persistState() {},
    _emitStateChange() {},
    constructor: { isBusyStatus: (s) => s === "RUNNING" || s === "STREAMING" },
  };
  const coord = {
    tabId,
    storage,
    sessionStorageArea,
    _ephemeralRootBackup: null,
    _prunedLegacyRootBackups: false,
    _rehydrateAttemptedScopes: new Set(),
    _resolvingTabIdPromise: null,
    _rootRehydratePromise: null,
    hud: {
      sprintController: ctrl,
      drawerMode: "sprint",
      _syncSprintHud() {},
      renderDrawer() {},
    },
  };
  return { coord, ctrl, sessMap, localMap };
}

test("test_resolveBackupScopeKey_stripsQuery", () => {
  assert.equal(SprintSessionBackupStore.resolveBackupScopeKey(""), "");
  assert.equal(SprintSessionBackupStore.resolveBackupScopeKey("/app?hl=en"), "__root_app__");
  assert.equal(SprintSessionBackupStore.resolveBackupScopeKey("/u/2/app/#new"), "__root_app__");
  assert.equal(
    SprintSessionBackupStore.resolveBackupScopeKey("/u/1/app/chat_99?pli=1"),
    "/u/1/app/chat_99"
  );
});

test("test_resolveTabId_syncAndJsdoc", () => {
  const { coord, ctrl } = makeCoordFixture("/u/1/app", null);
  assert.equal(SprintSessionBackupStore.resolveTabId(coord), null);
  ctrl.tabId = 314;
  assert.equal(SprintSessionBackupStore.resolveTabId(coord), 314);
  coord.tabId = true;
  assert.equal(SprintSessionBackupStore.resolveTabId(coord), null);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintSessionBackupStore.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "SprintSessionBackupStore.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(
    ServiceWorkerImportVerifier.inspectSourceImports(srcText, "SprintSessionBackupStore.js")[violKey],
    []
  );
});

test("test_resolveTabIdAsync_fetchesSenderTab", async () => {
  const prevChrome = globalThis.chrome;
  const fakeRt = {
    sendMessage(msg) {
      if (this !== fakeRt) throw new TypeError("Illegal invocation");
      if (msg?.type === GemxConfig.MSG.GET_SENDER_TAB_CONTEXT) {
        return Promise.resolve({ ok: true, tabId: 515 });
      }
      return Promise.resolve({ ok: true });
    },
  };
  globalThis.chrome = { runtime: fakeRt };
  try {
    const { coord, ctrl } = makeCoordFixture("/u/1/app", null);
    coord.hud.runtimeMessenger = fakeRt.sendMessage;
    const [r1, r2] = await Promise.all([
      SprintSessionBackupStore.resolveTabIdAsync(coord),
      SprintSessionBackupStore.resolveTabIdAsync(coord),
    ]);
    assert.equal(r1, 515);
    assert.equal(r2, 515);
    assert.equal(coord.tabId, 515);
    assert.equal(ctrl.tabId, 515);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test("test_applyRehydratedSprintState_syncsHud", () => {
  let hudSynced = 0;
  let drawerRendered = 0;
  const { coord, ctrl } = makeCoordFixture("/u/1/app/c1", 77);
  coord.hud._syncSprintHud = () => {
    hudSynced += 1;
  };
  coord.hud.renderDrawer = () => {
    drawerRendered += 1;
  };
  SprintSessionBackupStore.applyRehydratedSprintState(coord, ctrl, {
    status: "PAUSED",
    plan: { sprint_id: "SP-SYNC", batches: [] },
  });
  assert.equal(ctrl.state.plan.sprint_id, "SP-SYNC");
  assert.equal(hudSynced, 1);
  assert.equal(drawerRendered, 1);
});

test("test_backupSprintState_isolatesRootTab", async () => {
  const sessMap = {};
  const localMap = {
    wmcGemxSprintBackups_v1: {
      "/u/1/app": { savedAt: 1, state: { status: "PAUSED", plan: { sprint_id: "stale" } } },
    },
  };
  const f401 = makeCoordFixture("/u/1/app?hl=en", 401, sessMap, localMap);
  SprintSessionBackupStore.backupSprintState(f401.coord, {
    status: "STREAMING",
    lastOutbound: { gear: "HIGH", prompt: "[HIGH]\nTurn 1", fileSpecs: [] },
    plan: { sprint_id: "SP-401", batches: [{ id: "B1", expected_files: ["a.js"] }] },
  });
  await new Promise((r) => setTimeout(r, 5));

  const f402 = makeCoordFixture("/u/1/app", 402, sessMap, localMap);
  assert.equal(await SprintSessionBackupStore.tryRehydrateReloadedSprint(f402.coord), false);
  assert.equal("/u/1/app" in localMap.wmcGemxSprintBackups_v1, false);

  const f401Reload = makeCoordFixture("/u/1/app", 401, sessMap, localMap);
  assert.equal(await SprintSessionBackupStore.tryRehydrateReloadedSprint(f401Reload.coord), true);
  assert.equal(f401Reload.ctrl.state.status, "PAUSED");
  assert.equal(f401Reload.ctrl.state.pendingOutbound?.prompt, "[HIGH]\nTurn 1");
});

test("test_tryRehydrateReloadedSprint_promotes", async () => {
  const sessMap = {};
  const localMap = {};
  const root = makeCoordFixture("/u/1/app?hl=en#composer", 612, sessMap, localMap);
  SprintSessionBackupStore.backupSprintState(root.coord, {
    status: "RUNNING",
    plan: { sprint_id: "SP-PROMO", batches: [{ id: "B1", expected_files: ["a.js"] }] },
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(Object.keys(sessMap).length, 1);

  const promoted = makeCoordFixture("/u/1/app/chat_xyz?pli=1", 612, sessMap, localMap);
  SprintSessionBackupStore.backupSprintState(promoted.coord, promoted.ctrl.state);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(Object.keys(sessMap).length, 1);

  assert.equal(await SprintSessionBackupStore.tryRehydrateReloadedSprint(promoted.coord), true);
  assert.equal(promoted.ctrl.state.plan.sprint_id, "SP-PROMO");
  assert.equal(promoted.ctrl.state.status, "PAUSED");
  assert.ok(localMap.wmcGemxSprintBackups_v1["/u/1/app/chat_xyz"]);
  assert.equal(Object.keys(sessMap).length, 0);
});

test("test_storageGuards_disallowedContext", async () => {
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    runtime: { lastError: { message: "Access to storage is not allowed from this context." } },
  };
  try {
    const { coord } = makeCoordFixture("/u/1/app/chat_denied", 808);
    coord.storage = {
      get(_keys, cb) {
        cb?.(undefined);
        return Promise.reject(new Error("Access to storage is not allowed"));
      },
      set(_obj, cb) {
        cb?.();
        return Promise.reject(new Error("Access to storage is not allowed"));
      },
    };
    coord.sessionStorageArea = null;
    SprintSessionBackupStore.backupSprintState(coord, {
      status: "RUNNING",
      plan: { sprint_id: "SP-DENIED", batches: [] },
    });
    const rehydrated = await SprintSessionBackupStore.tryRehydrateReloadedSprint(coord);
    assert.equal(rehydrated, false);
  } finally {
    globalThis.chrome = prevChrome;
  }
});
