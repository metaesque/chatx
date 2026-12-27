import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PromptCatalog } from "../../../../lib/javascript/mxy/core/prompts/PromptCatalog.js";
import { FailedTurnRecoveryTracker } from "../../../../lib/javascript/mxy/chatx/FailedTurnRecoveryTracker.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintAudioNotifier } from "../../../../lib/javascript/mxy/chatx/SprintAudioNotifier.js";
import { SprintRuntimeCoordinator } from "../../../../lib/javascript/mxy/chatx/SprintRuntimeCoordinator.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { installBackgroundListeners } from "../../../../ext/background.js";
import { preloadGemxPrompts } from "../../../../ext/gemx_bootstrap.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

function makeFakeAudioContext() {
  const scheduled = [];
  let resumed = 0;
  const ctx = {
    state: "suspended",
    currentTime: 1.0,
    destination: { kind: "speakers" },
    resume() {
      resumed += 1;
      this.state = "running";
      return Promise.resolve();
    },
    createOscillator() {
      const rec = { type: "sine", freq: 0, startAt: 0, stopAt: 0, gains: [] };
      scheduled.push(rec);
      return {
        set type(v) { rec.type = v; },
        get type() { return rec.type; },
        frequency: { setValueAtTime(hz, t) { rec.freq = hz; rec.freqAt = t; } },
        connect(gainNode) { rec.gainNode = gainNode; },
        start(t) { rec.startAt = t; },
        stop(t) { rec.stopAt = t; },
      };
    },
    createGain() {
      const steps = [];
      return {
        steps,
        gain: {
          setValueAtTime(v, t) { steps.push(["set", v, t]); },
          linearRampToValueAtTime(v, t) { steps.push(["lin", v, t]); },
          exponentialRampToValueAtTime(v, t) { steps.push(["exp", v, t]); },
        },
        connect() {},
      };
    },
  };
  return { ctx, scheduled, getResumed: () => resumed };
}

function makeFakeDomNode(tag = "DIV") {
  const classes = new Set();
  const listeners = new Map();
  const attrs = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    title: "",
    dataset: {},
    parentNode: null,
    children: [],
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length ? this.parentNode.children[idx + 1] : null;
    },
    classList: {
      toggle(cls, force) {
        const on = force !== undefined ? Boolean(force) : !classes.has(cls);
        if (on) classes.add(cls);
        else classes.delete(cls);
        return on;
      },
      contains: (cls) => classes.has(cls),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    click() { listeners.get("click")?.(); },
    appendChild(child) {
      child.parentNode = this;
      if (!this.children.includes(child)) this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentNode = this;
      const existIdx = this.children.indexOf(child);
      if (existIdx !== -1) this.children.splice(existIdx, 1);
      const refIdx = this.children.indexOf(ref);
      if (refIdx === -1) this.children.push(child);
      else this.children.splice(refIdx, 0, child);
      return child;
    },
  };
  return node;
}

test("test_playChime_descendingAlertAndAscendingDone", () => {
  const alertAudio = makeFakeAudioContext();
  const notifier = new SprintAudioNotifier({ audioContextFactory: () => alertAudio.ctx });
  assert.equal(notifier.soundEnabled, true);

  const alertRes = notifier.playChime("alert");
  assert.equal(alertRes.played, true);
  assert.equal(alertAudio.getResumed(), 1);
  assert.equal(alertAudio.scheduled.length, 3);
  assert.ok(alertAudio.scheduled[0].freq > alertAudio.scheduled[1].freq);
  assert.ok(alertAudio.scheduled[1].freq > alertAudio.scheduled[2].freq);

  const doneAudio = makeFakeAudioContext();
  const doneNotifier = new SprintAudioNotifier({ audioContextFactory: () => doneAudio.ctx });
  const doneRes = doneNotifier.playChime("complete");
  assert.equal(doneRes.played, true);
  assert.equal(doneAudio.scheduled.length, 2);
  assert.ok(doneAudio.scheduled[0].freq < doneAudio.scheduled[1].freq);
});

test("test_observeSprintState_transitionsAndRunnerErr", () => {
  const audio = makeFakeAudioContext();
  const relayed = [];
  const notifier = new SprintAudioNotifier({
    audioContextFactory: () => audio.ctx,
    runtimeMessenger: (msg) => { relayed.push(msg); return Promise.resolve({ ok: true }); },
  });
  const plan = { sprint_id: "SP-AUDIO", title: "Audio Sprint" };

  assert.equal(notifier.observeSprintState({ status: "PAUSED", plan }).triggered, false);
  assert.equal(audio.scheduled.length, 0);

  for (const target of ["PAUSED_QUARANTINE", "HALTED_MAX_DEBUG", "AWAITING_MANUAL_ACTIONS"]) {
    notifier.observeSprintState({ status: "RUNNING", plan });
    const hit = notifier.observeSprintState({ status: target, statusDetail: target, plan });
    assert.equal(hit.triggered, true);
    assert.equal(hit.kind, "alert");
    assert.equal(notifier.observeSprintState({ status: target, plan }).triggered, false);
  }
  assert.equal(relayed.length, 3);

  const done = notifier.observeSprintState({ status: "COMPLETED", plan });
  assert.equal(done.triggered, true);
  assert.equal(done.kind, "complete");
  assert.equal(notifier.observeSprintState({ status: "COMPLETED", plan }).triggered, false);

  notifier.observeSprintState({ status: "STREAMING", plan });
  const errHit = notifier.notifyRunnerError("Unhandled TypeError in batch driver", { status: "STREAMING", plan });
  assert.equal(errHit.triggered, true);
  assert.equal(errHit.kind, "alert");
  assert.equal(relayed[relayed.length - 1].type, SprintAudioNotifier.MSG_NOTIFY);
});

test("test_mountDrawerHeaderPill_and_storagePersist", async () => {
  const store = {};
  const fakeStorage = {
    get(_keys, cb) { cb({ ...store }); },
    set(obj, cb) { Object.assign(store, obj); cb?.(); },
  };
  const notices = [];
  const hdrRow = makeFakeDomNode("DIV");
  const yoloLbl = hdrRow.appendChild(Object.assign(makeFakeDomNode("LABEL"), { id: "gxLblYolo" }));
  const pauseBtn = hdrRow.appendChild(Object.assign(makeFakeDomNode("BUTTON"), { id: "gxPause" }));
  const shadowRoot = makeFakeDomNode("DIV");
  shadowRoot.getElementById = (id) => shadowRoot.children.find((c) => c.id === id) || null;

  const audio = makeFakeAudioContext();
  const notifier = new SprintAudioNotifier({
    storage: fakeStorage,
    audioContextFactory: () => audio.ctx,
    onNotify: (m) => notices.push(m),
  });
  const renderer = {
    doc: { createElement: (t) => makeFakeDomNode(t) },
    shadowRoot,
    els: {},
    audioNotifier: notifier,
    onNotify: (m) => notices.push(m),
  };

  const pill = SprintAudioNotifier.mountDrawerHeaderPill(renderer, yoloLbl, null);
  assert.equal(pill.id, "gxBtnSprintSound");
  assert.equal(pill.textContent, "Sound: ON");
  assert.equal(pill.classList.contains("gx-sound-on"), true);
  assert.deepEqual(hdrRow.children.map((c) => c.id), ["gxLblYolo", "gxBtnSprintSound", "gxPause"]);

  await notifier.toggleSoundEnabled();
  assert.equal(pill.textContent, "Sound: MUTE");
  assert.equal(pill.classList.contains("gx-sound-mute"), true);
  assert.equal(store[GemxConfig.STORAGE_KEY_SETTINGS].sprintSoundEnabled, false);
  assert.equal(notifier.playChime("alert").muted, true);
  assert.equal(audio.scheduled.length, 0);

  const reloaded = new SprintAudioNotifier({ storage: fakeStorage });
  assert.equal(await reloaded.loadPersistentSetting(), false);
});

test("test_handleBackgroundMessage_and_coordinatorHook", async () => {
  const created = [];
  let clickHandler = null;
  let listenerFn = null;
  const focused = [];
  const fakeChrome = {
    runtime: { id: "gemx-ext", onMessage: { addListener: (fn) => { listenerFn = fn; } } },
    notifications: {
      create(id, opts, cb) { created.push({ id, opts }); cb(id); },
      clear() {},
      onClicked: { addListener: (fn) => { clickHandler = fn; } },
    },
  };
  installBackgroundListeners(fakeChrome, {
    enableQuotaMonitor: false,
    enableComposerRelay: false,
    composerRelay: { bindChromeApi() {}, focusTab: async (tabId) => { focused.push(tabId); } },
  });

  let bgAck = null;
  const keepOpen = listenerFn(
    { type: SprintAudioNotifier.MSG_NOTIFY, kind: "alert", sprintId: "SP-1", title: "Paused", message: "422 gate" },
    { tab: { id: 55, url: "https://gemini.google.com/app/abc" } },
    (res) => { bgAck = res; }
  );
  assert.equal(keepOpen, true);
  assert.equal(bgAck.ok, true);
  assert.equal(created.length, 1);
  assert.equal(created[0].opts.priority, 2);
  assert.ok(created[0].opts.iconUrl.startsWith("data:image/png;base64,"));
  clickHandler(created[0].id);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(focused, [55]);

  const coordAudio = makeFakeAudioContext();
  const fakeCtrl = { state: { status: "IDLE" }, onStateChange: null };
  const fakeHud = { sprintController: fakeCtrl, shadow: null, els: {}, runtimeMessenger: async () => ({ ok: true }) };
  const coord = new SprintRuntimeCoordinator({
    hud: fakeHud,
    audioNotifier: new SprintAudioNotifier({ audioContextFactory: () => coordAudio.ctx }),
  });
  coord.install();
  fakeCtrl.onStateChange({ status: "RUNNING", plan: { sprint_id: "SP-2", title: "Run" } });
  fakeCtrl.onStateChange({ status: "PAUSED_CONFLICT", statusDetail: "409 hash conflict", plan: { sprint_id: "SP-2", title: "Run" } });
  assert.equal(coordAudio.scheduled.length, 3);

  const manifestPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../manifest.json");
  const manifestObj = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.ok(manifestObj.permissions.includes("notifications"));

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintAudioNotifier.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "SprintAudioNotifier.js"), []);
  const badProbe = ServiceWorkerImportVerifier.inspectSourceImports(
    "const lazy = import('./lazy.js');",
    "probe.js"
  );
  const violKey = Object.keys(badProbe).find(
    (k) => Array.isArray(badProbe[k]) && badProbe[k].length === 1
  );
  assert.ok(violKey);
  const swCheck = ServiceWorkerImportVerifier.inspectSourceImports(
    srcText,
    "SprintAudioNotifier.js"
  );
  assert.deepEqual(swCheck[violKey], []);
});

test("test_preloadGemxPrompts_and_sessionAccess", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bootSrc = fs.readFileSync(path.resolve(here, "../../../../ext/gemx_bootstrap.js"), "utf8");
  const bgSrc = fs.readFileSync(path.resolve(here, "../../../../ext/background.js"), "utf8");
  assert.deepEqual(findJsDocViolationsInSource(bootSrc, "gemx_bootstrap.js"), []);
  assert.deepEqual(findJsDocViolationsInSource(bgSrc, "background.js"), []);

  const accessLevels = [];
  installBackgroundListeners(
    {
      runtime: { id: "gemx-ext", onMessage: { addListener() {} } },
      storage: { session: { setAccessLevel: (cfg) => { accessLevels.push(cfg); return Promise.resolve(); } } },
    },
    { enableQuotaMonitor: false, enableComposerRelay: false, composerRelay: { bindChromeApi() {} } }
  );
  assert.deepEqual(accessLevels, [{ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" }]);

  let fetchedUrl = "";
  try {
    PromptCatalog.resetCache();
    await preloadGemxPrompts({
      useNodeSync: false,
      force: true,
      chromeApi: { runtime: { getURL: (rel) => `chrome-extension://gemx-test/${rel}` } },
      fetchFn: async (url) => {
        fetchedUrl = url;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            schema_version: 1,
            prompts: { retry_aborted_with_draft: { content: "Retry {{ORIGINAL_PROMPT}}" } },
          }),
        };
      },
    });
    assert.equal(fetchedUrl, "chrome-extension://gemx-test/data/prompts_catalog.json");
    assert.equal(FailedTurnRecoveryTracker.DEFAULT_RETRY_TEMPLATE, "Retry {{ORIGINAL_PROMPT}}");

    PromptCatalog.resetCache();
    await preloadGemxPrompts({
      useNodeSync: false,
      force: true,
      fetchFn: async () => { throw new Error("CSP blocked"); },
      bridge: {
        getPrompts: async () => ({
          ok: true,
          data: { prompts: { retry_aborted_with_draft: { content: "Bridge {{ORIGINAL_PROMPT}}" } } },
        }),
      },
    });
    assert.equal(FailedTurnRecoveryTracker.DEFAULT_RETRY_TEMPLATE, "Bridge {{ORIGINAL_PROMPT}}");
  } finally {
    PromptCatalog.resetCache();
    PromptCatalog.getCatalog();
  }
});
