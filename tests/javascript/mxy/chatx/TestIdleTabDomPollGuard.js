import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { GeminiChatHarvester } from "../../../../lib/javascript/mxy/chatx/GeminiChatHarvester.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { IdleTabDomPollGuard } from "../../../../lib/javascript/mxy/chatx/IdleTabDomPollGuard.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";

function makeEventTarget(extra = {}) {
  const map = new Map();
  return {
    ...extra,
    _listenerMap: map,
    addEventListener(ev, fn) {
      if (!map.has(ev)) map.set(ev, new Set());
      map.get(ev).add(fn);
    },
    removeEventListener(ev, fn) {
      map.get(ev)?.delete(fn);
    },
    listenerCount(ev) {
      return map.get(ev)?.size || 0;
    },
    emit(ev, payload = {}) {
      for (const fn of Array.from(map.get(ev) || [])) fn(payload);
    },
  };
}

test("test_shouldPausePoll_states", () => {
  let nowMs = 10000;
  const doc = { hidden: false, visibilityState: "visible", hasFocus: () => true };
  const win = { __WMC_GEMINI_RUNTIME__: { getPageState: () => GemxConfig.PAGE_STATES.IDLE } };
  const sprintCtrl = { state: { status: "IDLE" }, isRunning: () => false };
  const guard = new IdleTabDomPollGuard({
    doc,
    win,
    sprintController: sprintCtrl,
    nowFn: () => nowMs,
    idleThresholdMs: 5000,
  });

  assert.equal(guard.shouldPausePoll(), false);

  doc.hidden = true;
  doc.visibilityState = "hidden";
  assert.equal(guard.shouldPausePoll(), false);

  nowMs += 5000;
  assert.equal(guard.shouldPausePoll(), true);

  sprintCtrl.state.status = "RUNNING";
  sprintCtrl.isRunning = () => true;
  assert.equal(guard.shouldPausePoll(), false);

  sprintCtrl.state.status = "IDLE";
  sprintCtrl.isRunning = () => false;
  win.__WMC_GEMINI_RUNTIME__.getPageState = () => GemxConfig.PAGE_STATES.STREAMING;
  assert.equal(guard.shouldPausePoll(), false);

  win.__WMC_GEMINI_RUNTIME__.getPageState = () => GemxConfig.PAGE_STATES.IDLE;
  assert.equal(guard.shouldPausePoll(), true);
  assert.equal(guard.shouldPausePoll({ force: true }), false);
});

test("test_installListeners_resume", () => {
  let nowMs = 20000;
  const resumes = [];
  const doc = makeEventTarget({ hidden: false, visibilityState: "visible" });
  const win = makeEventTarget({});
  const guard = new IdleTabDomPollGuard({
    doc,
    win,
    nowFn: () => nowMs,
    idleThresholdMs: 3000,
    onResume: (reason) => resumes.push(reason),
  }).installListeners();

  win.emit("blur");
  nowMs += 4000;
  assert.equal(guard.shouldPausePoll(), true);

  win.emit("focus");
  assert.equal(guard.shouldPausePoll(), false);
  assert.deepEqual(resumes, ["focus"]);

  doc.hidden = true;
  doc.visibilityState = "hidden";
  doc.emit("visibilitychange");
  nowMs += 4000;
  assert.equal(guard.shouldPausePoll(), true);

  doc.hidden = false;
  doc.visibilityState = "visible";
  doc.emit("visibilitychange");
  assert.equal(guard.shouldPausePoll(), false);
  assert.deepEqual(resumes, ["focus", "visibilitychange"]);

  doc.hidden = true;
  doc.visibilityState = "hidden";
  nowMs += 4000;
  assert.equal(guard.shouldPausePoll(), true);
  guard.notifySprintActive("sprint_start");
  assert.equal(resumes[2], "sprint_start");
  guard.dispose();
});

test("test_shouldSkipHarvesterPoll_gates", async () => {
  let nowMs = 50000;
  let cloneCount = 0;
  const doc = makeEventTarget({
    hidden: true,
    visibilityState: "hidden",
    querySelectorAll: () => {
      cloneCount += 1;
      return [];
    },
  });
  const win = makeEventTarget({
    location: { href: "https://gemini.google.com/app/idlechat1", pathname: "/app/idlechat1" },
  });
  const guard = new IdleTabDomPollGuard({
    doc,
    win,
    nowFn: () => nowMs,
    idleThresholdMs: 1000,
  });
  nowMs += 2000;

  const harvester = new GeminiChatHarvester({
    doc,
    win,
    bridge: { async archiveTurn() { return { ok: true }; } },
    archiveEnabled: true,
    idlePollGuard: guard,
  });

  const pausedRes = await harvester.observeLiveDom();
  assert.equal(pausedRes.pausedIdle, true);
  assert.equal(pausedRes.archived, 0);
  assert.equal(cloneCount, 0);

  doc.hidden = false;
  doc.visibilityState = "visible";
  const activeRes = await harvester.observeLiveDom();
  assert.equal(activeRes.pausedIdle, undefined);
  assert.ok(cloneCount >= 1);
});

test("test_installBootstrapPolls_pauses", () => {
  let nowMs = 70000;
  const doc = makeEventTarget({
    title: "Google Gemini",
    hidden: false,
    visibilityState: "visible",
    body: { tagName: "BODY" },
    querySelector: () => null,
  });
  const win = makeEventTarget({
    location: { href: "https://gemini.google.com/app/boot1", pathname: "/app/boot1" },
  });
  let refreshCount = 0;
  let observeCount = 0;
  let bridgePollCount = 0;
  let obsCb = null;
  class FakeMutationObserver {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const sprintController = {
    state: { status: "IDLE", plan: null, seedManifest: null },
    isRunning: () => sprintController.state.status === "RUNNING",
    onStateChange: () => {},
  };
  const hud = {
    sprintController,
    refreshFromDom: () => { refreshCount += 1; },
    pollBridgeStatus: async () => { bridgePollCount += 1; },
    syncActiveTurnFromScroll: () => {},
  };
  const archiveCtrl = {
    harvester: {},
    observeLiveTurns: async () => { observeCount += 1; },
  };
  const hooks = IdleTabDomPollGuard.installBootstrapPolls({
    doc,
    win,
    hud,
    getArchiveController: () => archiveCtrl,
    nowFn: () => nowMs,
    idleThresholdMs: 2000,
    MutationObserverCtor: FakeMutationObserver,
    setTimeoutFn: (fn) => { fn(); return 1; },
    setIntervalFn: () => 42,
    clearIntervalFn: () => {},
  });

  assert.equal(archiveCtrl.harvester.idlePollGuard, hooks.pollGuard);
  assert.equal(hooks.pollTick(), true);
  assert.equal(observeCount, 1);
  assert.equal(bridgePollCount, 1);

  doc.hidden = true;
  doc.visibilityState = "hidden";
  nowMs += 3000;
  assert.equal(hooks.pollTick(), false);
  obsCb([{ target: { closest: () => null } }]);
  assert.equal(observeCount, 1);
  assert.equal(bridgePollCount, 1);
  assert.equal(refreshCount, 0);

  sprintController.state.status = "RUNNING";
  sprintController.state.plan = { sprint_id: "CHELAX-DOM-HARV", target_projects: ["chatx"] };
  sprintController.onStateChange();
  assert.equal(doc.title, "chatx: Sprint CHELAX-DOM-HARV");
  assert.equal(refreshCount, 1);
  assert.equal(hooks.pollTick(), true);

  hooks.dispose();

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/IdleTabDomPollGuard.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "IdleTabDomPollGuard.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(srcText, "IdleTabDomPollGuard.js")[violKey], []);
});

test("test_installBootstrapPolls_dispose", () => {
  const doc = makeEventTarget({
    title: "Google Gemini",
    hidden: false,
    visibilityState: "visible",
    body: { tagName: "BODY" },
    querySelector: () => null,
  });
  const win = makeEventTarget({
    location: { href: "https://gemini.google.com/app/disp1", pathname: "/app/disp1" },
  });
  let obsCb = null;
  let disconnectCount = 0;
  const clearedIntervals = [];
  const clearedTimeouts = [];
  const canceledRafs = [];
  let unpinCount = 0;
  let refreshCount = 0;
  let scrollSyncCount = 0;
  let origOnStateCalls = 0;

  class TrackingObserver {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() { disconnectCount += 1; }
  }
  const titlePinStub = {
    syncForSprint: async () => {},
    ensurePinned: () => {},
    unpin: () => { unpinCount += 1; },
  };
  const origOnState = () => { origOnStateCalls += 1; };
  const sprintController = {
    state: { status: "IDLE", plan: null, seedManifest: null },
    isRunning: () => false,
    onStateChange: origOnState,
  };
  const hud = {
    sprintController,
    refreshFromDom: () => { refreshCount += 1; },
    pollBridgeStatus: async () => {},
    syncActiveTurnFromScroll: () => { scrollSyncCount += 1; },
  };

  let timeoutSeq = 100;
  let rafSeq = 200;
  const hooks = IdleTabDomPollGuard.installBootstrapPolls({
    doc,
    win,
    hud,
    titlePin: titlePinStub,
    MutationObserverCtor: TrackingObserver,
    setTimeoutFn: () => ++timeoutSeq,
    clearTimeoutFn: (id) => clearedTimeouts.push(id),
    setIntervalFn: () => 777,
    clearIntervalFn: (id) => clearedIntervals.push(id),
    rafFn: () => ++rafSeq,
    cancelRafFn: (id) => canceledRafs.push(id),
  });

  // Queue both a pending debounce timeout and a pending scroll rAF before disposing.
  obsCb([{ target: { closest: () => null } }]);
  doc.emit("scroll", { target: { closest: () => null } });
  assert.equal(doc.listenerCount("scroll"), 1);
  assert.equal(doc.listenerCount("visibilitychange"), 1);
  assert.equal(win.listenerCount("focus"), 1);
  assert.equal(win.listenerCount("blur"), 1);

  assert.equal(hooks.dispose(), true);
  assert.equal(hooks.dispose(), false, "Second dispose() call must be an idempotent no-op");
  assert.equal(disconnectCount, 1);
  assert.deepEqual(clearedIntervals, [777]);
  assert.deepEqual(clearedTimeouts, [101]);
  assert.deepEqual(canceledRafs, [201]);
  assert.equal(unpinCount, 1);
  assert.equal(doc.listenerCount("scroll"), 0);
  assert.equal(doc.listenerCount("visibilitychange"), 0);
  assert.equal(win.listenerCount("focus"), 0);
  assert.equal(win.listenerCount("blur"), 0);
  assert.equal(sprintController.onStateChange, origOnState);

  // Post-dispose calls must not execute callbacks or polls.
  assert.equal(hooks.pollTick(), false);
  obsCb([{ target: { closest: () => null } }]);
  doc.emit("scroll", { target: { closest: () => null } });
  sprintController.onStateChange();
  assert.equal(origOnStateCalls, 1);
  assert.equal(refreshCount, 0);
  assert.equal(scrollSyncCount, 0);
});

test("test_installBootstrapPolls_coalesce", () => {
  const doc = makeEventTarget({
    title: "Google Gemini",
    hidden: false,
    visibilityState: "visible",
    body: { tagName: "BODY" },
    querySelector: () => null,
  });
  let pageState = GemxConfig.PAGE_STATES.STREAMING;
  const win = makeEventTarget({
    location: { href: "https://gemini.google.com/app/burst1", pathname: "/app/burst1" },
    __WMC_GEMINI_RUNTIME__: { getPageState: () => pageState },
  });
  let obsCb = null;
  let refreshCount = 0;
  let observeCount = 0;
  const pendingTimers = [];
  const scheduledDelays = [];
  class FakeObserver {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const hud = {
    refreshFromDom: () => { refreshCount += 1; },
    pollBridgeStatus: async () => {},
    syncActiveTurnFromScroll: () => {},
  };
  const archiveCtrl = {
    harvester: {},
    observeLiveTurns: async () => { observeCount += 1; },
  };
  const hooks = IdleTabDomPollGuard.installBootstrapPolls({
    doc,
    win,
    hud,
    getArchiveController: () => archiveCtrl,
    MutationObserverCtor: FakeObserver,
    setTimeoutFn: (fn, ms) => {
      const id = scheduledDelays.length + 1;
      scheduledDelays.push(ms);
      pendingTimers.push({ id, fn });
      return id;
    },
    clearTimeoutFn: (id) => {
      const idx = pendingTimers.findIndex((t) => t.id === id);
      if (idx >= 0) pendingTimers.splice(idx, 1);
    },
    setIntervalFn: () => 55,
    clearIntervalFn: () => {},
  });

  // Burst of 10 streaming mutations must coalesce into one 1000ms timer and one refresh pass.
  for (let i = 0; i < 10; i += 1) {
    obsCb([{ target: { closest: () => null } }]);
  }
  assert.deepEqual(scheduledDelays, [IdleTabDomPollGuard.DEFAULT_STREAMING_DEBOUNCE_MS]);
  assert.equal(pendingTimers.length, 1);
  assert.equal(refreshCount, 0);

  pendingTimers.shift().fn();
  assert.equal(refreshCount, 1);
  assert.equal(observeCount, 1);

  // Idle (non-streaming) mutations use the responsive 320ms debounce window.
  pageState = GemxConfig.PAGE_STATES.IDLE;
  obsCb([{ target: { closest: () => null } }]);
  assert.deepEqual(scheduledDelays, [
    IdleTabDomPollGuard.DEFAULT_STREAMING_DEBOUNCE_MS,
    IdleTabDomPollGuard.DEFAULT_REFRESH_DEBOUNCE_MS,
  ]);
  hooks.dispose();
  assert.equal(pendingTimers.length, 0);
});
