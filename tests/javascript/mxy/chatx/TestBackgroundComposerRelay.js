import test from "node:test";
import assert from "node:assert/strict";
import { BackgroundComposerRelay } from "../../../../lib/javascript/mxy/chatx/BackgroundComposerRelay.js";
import { ChatAliasHelper } from "../../../../lib/javascript/mxy/chatx/ChatAliasHelper.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { installBackgroundListeners } from "../../../../ext/background.js";

function makeChromeEnv(initialTabs = []) {
  const listeners = { activated: [], updated: [], removed: [], winFocus: [], runtimeMsg: [] };
  const tabUpdates = [], winUpdates = [], store = {};
  const tabs = initialTabs.map((t) => ({ ...t }));
  let tabQueryCount = 0;
  const chromeApi = {
    storage: {
      local: {
        async get(k) { return { [k]: store[k] }; },
        async set(o) { Object.assign(store, o); },
      },
    },
    tabs: {
      onActivated: { addListener: (fn) => listeners.activated.push(fn) },
      onUpdated: { addListener: (fn) => listeners.updated.push(fn) },
      onRemoved: { addListener: (fn) => listeners.removed.push(fn) },
      async query(q = {}) {
        tabQueryCount += 1;
        return q.windowId !== undefined ? tabs.filter((t) => t.windowId === q.windowId && (!q.active || t.active)) : tabs;
      },
      async get(tabId) {
        const hit = tabs.find((t) => t.id === tabId);
        if (!hit) throw new Error(`No tab with id ${tabId}`);
        return hit;
      },
      async update(tabId, patch) {
        tabUpdates.push({ tabId, patch });
        const hit = tabs.find((t) => t.id === tabId);
        if (hit && patch.active) tabs.forEach((o) => { if (o.windowId === hit.windowId) o.active = o.id === tabId; });
        return hit || { id: tabId, windowId: 1 };
      },
    },
    windows: {
      onFocusChanged: { addListener: (fn) => listeners.winFocus.push(fn) },
      async update(winId, patch) { winUpdates.push({ winId, patch }); return { id: winId, ...patch }; },
    },
    runtime: { id: "gemx-test", onMessage: { addListener: (fn) => listeners.runtimeMsg.push(fn) } },
  };
  return { chromeApi, listeners, tabUpdates, winUpdates, tabs, store, getTabQueryCount: () => tabQueryCount };
}

test("test_deliverClaimedItem_sendsOverDraft", async () => {
  const { executeStageAndSendRequest } = await import("../../../../ext/background.js");
  const env = makeChromeEnv([{ id: 77, windowId: 5, active: true, url: "https://gemini.google.com/app/draft_scope" }]);
  let submitClicked = false, stageArgs = null;
  env.chromeApi.scripting = {
    async executeScript(spec) {
      const fnSrc = String(spec.func);
      if (fnSrc.includes("installMainWorld")) return [{ result: "1.5.0" }];
      if (fnSrc.includes("Timed out waiting for Gemini")) return [{ result: { ok: true } }];
      if (fnSrc.includes("attachOrStageFiles") && fnSrc.includes("injectPromptAndSend")) { stageArgs = (spec.args && spec.args[0]) || {}; return [{ result: { ok: true, staged: true, uploadedCount: 0, sent: false } }]; }
      if (fnSrc.includes("ensureThinkingLevelOnly")) return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
      if (fnSrc.includes("triggerCurrentPromptSend")) { submitClicked = true; return [{ result: { ok: true, sent: true } }]; }
      return [{ result: { ok: true } }];
    },
  };
  const receipts = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") return { ok: true, data: { ok: true, summary: { pending_count: 1, claimed_count: 0 } } };
        if (opts.action === "claim") return { ok: true, data: { item: { item_id: "cmp-over-draft-1", mode: "send", should_send: true, target: "current", chat_scope: "/app/draft_scope", gear: "MED", prompt: "[MED]\n### [EXEC #1] Result\nok", file_specs: [], focus_browser: true } } };
        if (opts.action === "receipt") receipts.push(opts);
        return { ok: true, data: { ok: true } };
      },
    },
    stageAndSendFn: (msg, sender, api) => executeStageAndSendRequest(msg, sender, api),
  });
  const out = await relay.pollOnce();
  assert.deepEqual([out.ok, submitClicked, stageArgs?.requireEmptyOrExpectedDraft, out.delivery.staged, out.delivery.sent, out.delivery.userDraftProtected], [true, true, undefined, true, true, undefined]);
  assert.deepEqual([env.tabUpdates.length, receipts.length, receipts[0].ok, receipts[0].sent, receipts[0].error], [1, 1, true, true, null]);
});

test("test_deliverClaimedItem_failOpen", async () => {
  const { executeStageAndSendRequest } = await import("../../../../ext/background.js");
  const env = makeChromeEnv([{ id: 81, windowId: 7, active: true, url: "https://gemini.google.com/u/1/app/fo_scope" }]);
  const notices = [], receipts = [];
  let pickerReply = { verified: false, statusCode: "UNVERIFIED_PICKER_UI", quotaDowngraded: false, pageState: "IDLE", activeSummary: "4 Carbon", pillText: "4 Carbon", pillMounted: true, menuFound: false, activeSlot: "1", logMsg: "Picker UI unverified [pillText='4 Carbon', menuFound=false, activeSlot=1]" };
  env.chromeApi.scripting = {
    async executeScript(spec) {
      const s = String(spec.func);
      if (s.includes("installMainWorld")) return [{ result: "1.5.0" }];
      if (s.includes("Timed out waiting for Gemini") || (s.includes("attachOrStageFiles") && s.includes("injectPromptAndSend"))) return [{ result: { ok: true, staged: true, sent: false } }];
      if (s.includes("ensureThinkingLevelOnly")) return [{ result: pickerReply }];
      if (s.includes("triggerCurrentPromptSend")) return [{ result: { ok: true, sent: true } }];
      return [{ result: { ok: true } }];
    },
  };
  const queue = [
    { item_id: "cmp-fo-1", mode: "send", should_send: true, target: "current", chat_scope: "/u/1/app/fo_scope", gear: "HIGH", prompt: "[HIGH]\nInteractive Carbon send", file_specs: [] },
    { item_id: "cmp-fo-2", mode: "send", should_send: true, target: "current", chat_scope: "/u/1/app/fo_scope", gear: "HIGH", start_sprint_discovery: true, prompt: "[HIGH]\nStrict YOLO discovery", file_specs: [] },
  ];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    notifyStageErrorFn: async (tabId, text, opts) => { notices.push({ tabId, text, kind: opts.kind, isError: opts.opts?.isError }); },
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") return { ok: true, data: { ok: true, summary: { pending_count: queue.length, claimed_count: 0 } } };
        if (opts.action === "claim") return { ok: true, data: { item: queue.shift() || null } };
        if (opts.action === "receipt") receipts.push(opts);
        return { ok: true, data: { ok: true } };
      },
    },
    stageAndSendFn: (msg, sender, api) => executeStageAndSendRequest(msg, sender, api),
  });
  const r1 = await relay.pollOnce();
  assert.deepEqual([r1.ok, r1.delivery.sent, r1.delivery.failOpenUnverified, receipts[0].ok, receipts[0].sent], [false, false, undefined, false, false]);
  assert.equal(String(r1.delivery.error || "").includes("activeSlot=1") && String(receipts[0].error || "").includes("activeSlot=1"), true);
  assert.equal(notices.length, 0);
  const r2 = await relay.pollOnce();
  assert.deepEqual([r2.ok, r2.delivery.sent, receipts[1].ok, receipts[1].sent], [false, false, false, false]);
});

test("test_deliverClaimedItem_downgradesHuman", async () => {
  const { executeStageAndSendRequest } = await import("../../../../ext/background.js");
  const env = makeChromeEnv([
    { id: 78, windowId: 6, active: true, url: "https://gemini.google.com/app/human_draft_scope" },
  ]);
  const tabNotices = [];
  env.chromeApi.tabs.sendMessage = (tabId, payload, cb) => {
    tabNotices.push({ tabId, payload });
    if (typeof cb === "function") cb({ ok: true });
    return Promise.resolve({ ok: true });
  };
  let submitClicked = false;
  env.chromeApi.scripting = {
    async executeScript(spec) {
      const fnSrc = String(spec.func);
      if (
        fnSrc.includes("installMainWorldGeminiRuntime") ||
        fnSrc.includes("installMainWorldWellnessAndIdlePatch") ||
        fnSrc.includes("installMainWorldPickerAndIdentity") ||
        fnSrc.includes("installMainWorldSleepBridge")
      ) {
        return [{ result: "1.5.0" }];
      }
      if (fnSrc.includes("Timed out waiting for Gemini")) {
        return [{ result: { ok: true } }];
      }
      if (fnSrc.includes("attachOrStageFiles") && fnSrc.includes("injectPromptAndSend")) {
        return [{
          result: {
            ok: true,
            staged: true,
            appended: true,
            uploadedCount: 0,
            sent: false,
            downgradedFromSend: true,
            humanDraftPresent: true,
            warning: "Unsent human draft detected in composer; appended prompt unsent instead of sending.",
          },
        }];
      }
      if (fnSrc.includes("triggerCurrentPromptSend")) {
        submitClicked = true;
        return [{ result: { ok: true, sent: true } }];
      }
      return [{ result: { ok: true } }];
    },
  };

  const receipts = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") {
          return { ok: true, data: { ok: true, summary: { pending_count: 1, claimed_count: 0 } } };
        }
        if (opts.action === "claim") {
          return {
            ok: true,
            data: {
              item: {
                item_id: "cmp-human-downgrade-1",
                mode: "send",
                should_send: true,
                target: "current",
                chat_scope: "/app/human_draft_scope",
                gear: "HIGH",
                prompt: "[HIGH]\nRelayed prompt from Emacs",
                pack_name: "exec_out.txt",
                file_specs: [],
                focus_browser: false,
              },
            },
          };
        }
        if (opts.action === "receipt") receipts.push(opts);
        return { ok: true, data: { ok: true } };
      },
    },
    stageAndSendFn: (msg, sender, api) => executeStageAndSendRequest(msg, sender, api),
  });

  const out = await relay.pollOnce();
  assert.equal(out.ok, true);
  assert.equal(submitClicked, false, "Must never click Send when unsent human text is in .ql-editor");
  assert.equal(out.delivery.staged, true);
  assert.equal(out.delivery.sent, false);
  assert.equal(out.delivery.downgradedFromSend, true);
  assert.equal(tabNotices.length, 1);
  assert.equal(tabNotices[0].tabId, 78);
  assert.equal(tabNotices[0].payload.isError, false);
  assert.match(tabNotices[0].payload.message, /composer guard/i);
  assert.match(tabNotices[0].payload.message, /Unsent human draft/i);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].ok, true);
  assert.equal(receipts[0].staged, true);
  assert.equal(receipts[0].sent, false);
  assert.equal(receipts[0].error, null);
});

test("test_recordTabActivity_tracksLastFocused", async () => {
  const env = makeChromeEnv([
    { id: 11, windowId: 1, active: false, url: "https://gemini.google.com/app/chat_a" },
    { id: 22, windowId: 2, active: true, url: "https://gemini.google.com/u/1/app/chat_b" },
    { id: 33, windowId: 2, active: true, url: "https://example.com/other" },
  ]);
  const relay = new BackgroundComposerRelay({ chromeApi: env.chromeApi }).bindChromeApi(env.chromeApi);

  env.listeners.activated[0]({ tabId: 33 });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(relay.lastFocusedGeminiTabId, null);

  env.listeners.activated[0]({ tabId: 11 });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(relay.lastFocusedGeminiTabId, 11);

  env.listeners.winFocus[0](2);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(relay.lastFocusedGeminiTabId, 22);

  env.listeners.removed[0](22);
  assert.equal(relay.lastFocusedGeminiTabId, null);
});

test("test_pollOnce_idlePeekSkipsTabsAndClaim", async () => {
  const env = makeChromeEnv([{ id: 44, windowId: 3, active: true, url: "https://gemini.google.com/app/chat_44" }]);
  const queueCalls = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) {
        queueCalls.push(opts);
        return { ok: true, data: { ok: true, summary: { pending_count: 0, claimed_count: 0 } } };
      },
    },
  });
  const res = await relay.pollOnce();
  assert.equal(res.ok, true);
  assert.equal(res.claimed, false);
  assert.equal(queueCalls.length, 1);
  assert.equal(queueCalls[0].action, "peek");
  assert.equal(queueCalls[0].timeoutMs, 2500);
  assert.equal(env.getTabQueryCount(), 0);
});

test("test_pollOnce_claimedCountTriggersClaim", async () => {
  const env = makeChromeEnv([{ id: 45, windowId: 3, active: true, url: "https://gemini.google.com/app/chat_45" }]);
  const queueCalls = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) {
        queueCalls.push(opts);
        return opts.action === "peek"
          ? { ok: true, data: { ok: true, summary: { pending_count: 0, claimed_count: 1 } } }
          : { ok: true, data: { ok: true, item: null } };
      },
    },
  });
  const res = await relay.pollOnce();
  assert.equal(res.ok, true);
  assert.equal(res.claimed, false);
  assert.deepEqual(queueCalls.map((c) => c.action), ["peek", "claim"]);
  assert.equal(env.getTabQueryCount(), 1);
});

test("test_pollOnce_peekFailureSkipsClaim", async () => {
  const env = makeChromeEnv([{ id: 46, windowId: 3, active: true, url: "https://gemini.google.com/app/chat_46" }]);
  const queueCalls = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) { queueCalls.push(opts); return { ok: false, error: "offline" }; },
    },
  });
  const res = await relay.pollOnce();
  assert.equal(res.ok, false);
  assert.equal(res.claimed, false);
  assert.equal(queueCalls.length, 1);
  assert.equal(env.getTabQueryCount(), 0);
});

test("test_pollOnce_stagesCurrentWithoutFocus", async () => {
  const env = makeChromeEnv([{ id: 44, windowId: 3, active: true, url: "https://gemini.google.com/app/chat_44" }]);
  const queueCalls = [], stagedCalls = [], seededCalls = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) {
        queueCalls.push(opts);
        if (opts.action === "peek") return { ok: true, data: { ok: true, summary: { pending_count: 1, claimed_count: 0 } } };
        if (opts.action === "claim") {
          return {
            ok: true,
            data: {
              item: {
                item_id: "cmp-0001", mode: "stage", should_send: false, target: "current",
                gear: "HIGH", prompt: "[HIGH]\nStage from Emacs",
                file_specs: [{ name: "AGENTS.md", content: "# Agents" }], focus_browser: false,
              },
            },
          };
        }
        return { ok: true, data: { ok: true } };
      },
    },
    seedUploadRecordsFn: async (tid, specs) => seededCalls.push({ tid, count: specs.length }),
    stageAndSendFn: async (msg) => { stagedCalls.push(msg); return { ok: true, staged: true, sent: false }; },
  });
  const res = await relay.pollOnce();
  assert.deepEqual([res.ok, res.claimed, stagedCalls.length, stagedCalls[0].tabId, stagedCalls[0].shouldSend, seededCalls.length], [true, true, 1, 44, false, 1]);
  assert.deepEqual([env.tabUpdates.length, env.winUpdates.length], [0, 0]);
  assert.deepEqual(queueCalls.map((c) => c.action), ["peek", "claim", "receipt"]);
  assert.deepEqual([queueCalls[2].ok, queueCalls[2].staged, queueCalls[2].sent, queueCalls[2].focused], [true, true, false, false]);
});

test("test_pollOnce_sendsAndHonorsFocusBrowser", async () => {
  const env = makeChromeEnv([
    { id: 10, windowId: 1, active: true, url: "https://gemini.google.com/app/other" },
    { id: 77, windowId: 5, active: false, url: "https://gemini.google.com/app/target_scope" },
  ]);
  const receipts = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    lastFocusedGeminiTabId: 10,
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") return { ok: true, data: { ok: true, summary: { pending_count: 1, claimed_count: 0 } } };
        if (opts.action === "claim") {
          return {
            ok: true,
            data: {
              item: {
                item_id: "cmp-0002", mode: "send", should_send: true, target: "current",
                chat_scope: "/app/target_scope", gear: "MED", prompt: "[MED]\nAuto send result",
                file_specs: [], focus_browser: true,
              },
            },
          };
        }
        receipts.push(opts);
        return { ok: true, data: { ok: true } };
      },
    },
    stageAndSendFn: async (msg) => ({ ok: true, staged: true, sent: Boolean(msg.shouldSend) }),
  });
  const res = await relay.pollOnce();
  assert.equal(res.ok, true);
  assert.equal(env.tabUpdates[0].tabId, 77);
  assert.equal(env.winUpdates[0].winId, 5);
  assert.equal(receipts[0].tabId, 77);
  assert.equal(receipts[0].sent, true);
  assert.equal(receipts[0].focused, true);
});

test("test_pollOnce_routesNewTabAndSinglePoller", async () => {
  const env = makeChromeEnv([
    { id: 51, windowId: 2, active: true, url: "https://gemini.google.com/u/2/app/src" },
  ]);
  let intervalsCreated = 0;
  let attachCalled = 0;

  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    setIntervalFn: (_fn, ms) => {
      assert.equal(ms, 1500);
      intervalsCreated += 1;
      return { id: intervalsCreated, unref() {} };
    },
    clearIntervalFn: () => {},
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") {
          return {
            ok: true,
            data: { ok: true, summary: { pending_count: 1, claimed_count: 0 } },
          };
        }
        if (opts.action === "claim") {
          return {
            ok: true,
            data: {
              item: {
                item_id: "cmp-new",
                mode: "send",
                should_send: true,
                target: "new",
                gear: "HIGH",
                prompt: "[HIGH]\nNew chat",
                file_specs: [],
                focus_browser: true,
              },
            },
          };
        }
        return { ok: true, data: {} };
      },
    },
    executeAttachFn: async (_msg, sender) => {
      attachCalled += 1;
      assert.equal(sender.tab.id, 51);
      env.tabs.push({ id: 88, windowId: 2, active: false, url: "https://gemini.google.com/u/2/app" });
      return { ok: true, sent: true, tabId: 88 };
    },
  });

  relay.start().start();
  assert.equal(intervalsCreated, 1, "start() must maintain a single 1,500ms poller");
  const out = await relay.pollOnce();
  assert.equal(out.ok, true);
  assert.equal(attachCalled, 1);
  assert.equal(relay.lastFocusedGeminiTabId, 88);
  relay.stop();
});

test("test_pollOnce_preSeededSprintHandoffAndM4a", async () => {
  const env = makeChromeEnv([{ id: 51, windowId: 2, active: true, url: "https://gemini.google.com/u/2/app/src" }]);
  const b5 = "\x60".repeat(5), m4aBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  const manifest = {
    sprint_id: "AX-W1", title: "AudioX Wave 1", kind: "corpus", target_projects: ["audio"],
    context_files: ["AGENTS.md", "audio/data/m1/brief.md"],
    batches: [
      { id: "b1", title: "Part 1", gear: "HIGH", expected_files: ["audio/data/m1/p1.md"], input_files: ["audio/data/m1/part01.m4a"], prompt: "Transcribe part01.m4a." },
      { id: "b2", title: "Part 2", gear: "MED", expected_files: ["audio/data/m1/p2.md"], input_files: ["audio/data/m1/part02.m4a"], prompt: "Transcribe part02.m4a." },
    ],
  };
  const handoffMsgs = [], attachMsgs = [], stageMsgs = [], receipts = [], rawRoutes = [];
  const queueItems = [
    { item_id: "cmp-wave-1", mode: "send", should_send: true, target: "new", focus_browser: true, file_specs: [], prompt: `${b5}text\n[SPRINT]\n${JSON.stringify(manifest)}\n[/SPRINT]\n${b5}` },
    { item_id: "cmp-cur-m4a", mode: "stage", should_send: false, target: "current", gear: "MED", prompt: "[MED]\nCheck clip", file_specs: [{ name: "clip.m4a", rel_path: "audio/data/m1/clip.m4a", is_binary: true, raw_url: "/raw-file?rel_path=audio/data/m1/clip.m4a" }] },
  ];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") return { ok: true, data: { summary: { pending_count: queueItems.length, claimed_count: 0 } } };
        if (opts.action === "claim") return { ok: true, data: { item: queueItems.shift() || null } };
        if (opts.action === "receipt") receipts.push(opts);
        return { ok: true, data: {} };
      },
      async packFiles(opts) {
        return { ok: true, data: { file_specs: [{ name: opts.packName, encoding: "utf-8", content: "# Shared Brief\n" }] } };
      },
      async fetchRawFile(route) {
        rawRoutes.push(route);
        return { ok: true, status: 200, mimeType: "audio/mp4", sizeBytes: m4aBytes.byteLength, bytes: m4aBytes };
      },
    },
    executeAttachFn: async (msg) => { attachMsgs.push(msg); return { ok: true, tabId: 90 }; },
    executeSprintHandoffFn: async (msg, sender) => {
      handoffMsgs.push({ msg, sender });
      env.tabs.push({ id: 95, windowId: 2, active: false, url: "https://gemini.google.com/u/2/app" });
      return { ok: true, staged: true, sent: true, tabId: 95 };
    },
    stageAndSendFn: async (msg) => { stageMsgs.push(msg); return { ok: true, staged: true, sent: false }; },
  });

  const r1 = await relay.pollOnce();
  assert.equal(r1.ok, true);
  assert.equal(attachMsgs.length, 0, "Pre-seeded [SPRINT] must bypass raw executeAttachFn");
  assert.equal(handoffMsgs.length, 1);
  assert.equal(handoffMsgs[0].sender.tab.id, 51);
  assert.equal(handoffMsgs[0].msg.type, GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF);
  assert.equal(handoffMsgs[0].msg.prompt, "[HIGH]\nTranscribe part01.m4a.");
  assert.equal(handoffMsgs[0].msg.fileSpecs.length, 2);
  assert.equal(handoffMsgs[0].msg.fileSpecs[1].is_binary, true);
  assert.equal(handoffMsgs[0].msg.fileSpecs[1].raw_url, "/raw-file?rel_path=audio/data/m1/part01.m4a");
  assert.equal("content" in handoffMsgs[0].msg.fileSpecs[1], false);
  assert.equal(handoffMsgs[0].msg.seedSprintState.plan.sprint_id, "AX-W1");
  assert.equal(receipts[0].tabId, 95);
  assert.equal(receipts[0].sent, true);

  const r2 = await relay.pollOnce();
  assert.equal(r2.ok, true);
  assert.equal(stageMsgs.length, 1);
  assert.equal(stageMsgs[0].fileSpecs[0].is_binary, true);
  assert.equal(stageMsgs[0].fileSpecs[0].raw_url, "/raw-file?rel_path=audio/data/m1/clip.m4a");
  assert.equal("content" in stageMsgs[0].fileSpecs[0], false);
  assert.deepEqual(rawRoutes, []);
});

test("test_pollOnce_singleClaimIdempotency", async () => {
  const env = makeChromeEnv([
    { id: 44, windowId: 3, active: true, url: "https://gemini.google.com/app/chat_44" },
  ]);
  let stageCount = 0;
  const receipts = [];
  const sameItem = {
    item_id: "cmp-dup-0009",
    mode: "stage",
    should_send: false,
    target: "current",
    gear: "HIGH",
    prompt: "[HIGH]\n- Bullet staged strictly once",
    file_specs: [],
    focus_browser: false,
  };

  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    maxClaimedLedger: 16,
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") {
          return { ok: true, data: { ok: true, summary: { pending_count: 1, claimed_count: 0 } } };
        }
        if (opts.action === "claim") {
          return { ok: true, data: { ok: true, item: sameItem } };
        }
        if (opts.action === "receipt") {
          receipts.push(opts);
          return { ok: true, data: { ok: true } };
        }
        return { ok: true, data: {} };
      },
    },
    stageAndSendFn: async () => {
      stageCount += 1;
      return { ok: true, staged: true, sent: false };
    },
  });

  const first = await relay.pollOnce();
  const second = await relay.pollOnce();
  assert.equal(first.ok, true);
  assert.equal(first.deduplicated, false);
  assert.equal(second.ok, true);
  assert.equal(second.deduplicated, true);
  assert.equal(stageCount, 1);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0].itemId, "cmp-dup-0009");
  assert.equal(receipts[1].itemId, "cmp-dup-0009");
});

test("test_pollOnce_tabSwitchSilentAndRaise", async () => {
  const env = makeChromeEnv([
    { id: 10, windowId: 1, active: true, title: "Alpha Chat", url: "https://gemini.google.com/app/alpha" },
    { id: 77, windowId: 5, active: false, title: "Beta Sprint", url: "https://gemini.google.com/app/beta" },
  ]);
  const syncPayloads = [];
  const receipts = [];
  const queuedSwitches = [
    { item_id: "sw-1", mode: "tab_switch", target: "current", chat_scope: "/app/beta", focus_browser: false },
    { item_id: "sw-2", mode: "tab_switch", target: "current", tab_id: 10, focus_browser: true },
  ];
  let stageCalled = 0;

  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") {
          return {
            ok: true,
            data: {
              ok: true,
              summary: {
                pending_count: queuedSwitches.length,
                claimed_count: 0,
                needs_tab_sync: syncPayloads.length === 0 && queuedSwitches.length === 0,
              },
            },
          };
        }
        if (opts.action === "claim") {
          return { ok: true, data: { ok: true, item: queuedSwitches.shift() || null } };
        }
        if (opts.action === "sync_tabs") {
          syncPayloads.push(opts);
          return { ok: true, data: { ok: true } };
        }
        if (opts.action === "receipt") {
          receipts.push(opts);
          return { ok: true, data: { ok: true } };
        }
        return { ok: true, data: {} };
      },
    },
    stageAndSendFn: async () => {
      stageCalled += 1;
      return { ok: true };
    },
  });

  const r1 = await relay.pollOnce();
  assert.equal(r1.ok, true);
  assert.equal(stageCalled, 0);
  assert.equal(env.tabUpdates.length, 1);
  assert.equal(env.tabUpdates[0].tabId, 77);
  assert.equal(env.winUpdates.length, 0);
  assert.equal(receipts[0].focused, false);

  const r2 = await relay.pollOnce();
  assert.equal(r2.ok, true);
  assert.equal(env.tabUpdates.length, 2);
  assert.equal(env.tabUpdates[1].tabId, 10);
  assert.equal(env.winUpdates.length, 1);
  assert.equal(env.winUpdates[0].winId, 1);
  assert.equal(receipts[1].focused, true);

  const r3 = await relay.pollOnce();
  assert.equal(r3.ok, true);
  assert.equal(syncPayloads.length, 1);
  assert.equal(syncPayloads[0].openTabs[0].title, "Alpha Chat");
});

test("test_installBackgroundListeners_focusTabMsg", async () => {
  const env = makeChromeEnv([
    { id: 64, windowId: 9, active: false, url: "https://gemini.google.com/app/cont" },
  ]);
  const { composerRelay } = installBackgroundListeners(env.chromeApi, {
    enableComposerRelay: false,
  });

  const resp = await new Promise((resolve) => {
    env.listeners.runtimeMsg[0](
      { type: GemxConfig.MSG.FOCUS_TAB, tabId: 64 },
      { tab: { id: 12 } },
      resolve
    );
  });
  assert.equal(resp.ok, true);
  assert.equal(resp.tabId, 64);
  assert.equal(env.tabUpdates[0].tabId, 64);
  assert.equal(env.winUpdates[0].winId, 9);
  composerRelay.stop();
});

test("test_installBackgroundListeners_restoreDraft", async () => {
  const env = makeChromeEnv([
    { id: 92, windowId: 4, active: true, url: "https://gemini.google.com/app/restore_tab" },
  ]);
  const mwExecuted = [];
  env.chromeApi.scripting = {
    async executeScript(spec) {
      const fnSrc = String(spec.func);
      if (fnSrc.includes("restoreLatestDraftInEditor") && !fnSrc.includes("attachOrStageFiles")) {
        mwExecuted.push({ kind: "restore", args: spec.args?.[0] || {} });
        return [{ result: { ok: true, restored: true, text: "Rescued human draft", slotIndex: 1, total: 3 } }];
      }
      if (fnSrc.includes("injectPromptPreFillOnly") && !fnSrc.includes("attachOrStageFiles")) {
        assert.equal(fnSrc.includes("clearPromptEditor"), false);
        mwExecuted.push({ kind: "inject", args: spec.args?.[0] || {} });
        return [{ result: { ok: true } }];
      }
      return [{ result: "1.5.0" }];
    },
  };
  const { composerRelay, heartbeats } = installBackgroundListeners(env.chromeApi, { enableComposerRelay: false });

  const restoreResp = await new Promise((resolve) => {
    env.listeners.runtimeMsg[0](
      { type: "GEMX_RESTORE_DRAFT_IN_TAB", slotIndex: 1 },
      { tab: { id: 92 } },
      resolve
    );
  });
  assert.equal(restoreResp.ok, true);
  assert.equal(restoreResp.restored, true);
  assert.equal(restoreResp.text, "Rescued human draft");
  assert.deepEqual(mwExecuted[0], { kind: "restore", args: { slotIndex: 1 } });

  const injectResp = await new Promise((resolve) => {
    env.listeners.runtimeMsg[0](
      { type: GemxConfig.MSG.INJECT_PROMPT_IN_TAB, promptText: "### [EXEC] Output", replaceDraft: true, expectedExistingPrompt: "Old" },
      { tab: { id: 92 } },
      resolve
    );
  });
  assert.equal(injectResp.ok, true);
  assert.deepEqual(mwExecuted[1], {
    kind: "inject",
    args: { promptText: "### [EXEC] Output", replaceDraft: true, expectedExistingPrompt: "Old" },
  });
  composerRelay.stop();
  heartbeats.dispose();
});

test("test_bindChromeApi_telemetryHeartbeat", async () => {
  const env = makeChromeEnv([{ id: 61, windowId: 1, active: true, title: "Gemini", url: "https://gemini.google.com/app/t61" }]);
  const relay = new BackgroundComposerRelay({ chromeApi: env.chromeApi }).bindChromeApi(env.chromeApi);
  env.chromeApi.runtime.onMessage.addListener((m, _s, send) => { send({ ok: true, passthrough: m.type }); return false; });
  assert.equal(env.listeners.runtimeMsg.length, 1);
  const reply = await new Promise((res) => env.listeners.runtimeMsg[0]({ type: "GEMX_TAB_TELEMETRY_HEARTBEAT", telemetry: { title: "todo: Sprint CHELAX-TABS", sprint_id: "CHELAX-TABS", js_heap: { usedJSHeapSize: 104857600 } } }, { tab: { id: 61 } }, res));
  const pass = await new Promise((res) => env.listeners.runtimeMsg[0]({ type: "OTHER_MSG" }, { tab: { id: 61 } }, res));
  assert.deepEqual([reply.ok, pass.passthrough], [true, "OTHER_MSG"]);
  const tabs = await relay.collectOpenGeminiTabs();
  assert.deepEqual([tabs[0].title, tabs[0].sprint_id, tabs[0].js_heap.usedJSHeapSize], ["todo: Sprint CHELAX-TABS", "CHELAX-TABS", 104857600]);
  env.listeners.removed[0](61);
  assert.equal(relay._tabTelemetry.has(61), false);
});

test("test_deliverClaimedItem_alias", async () => {
  const env = makeChromeEnv([{ id: 88, windowId: 4, active: false, url: "https://gemini.google.com/u/1/app/mods_1" }]);
  const staged = [], aliasCalls = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: env.chromeApi,
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "alias") aliasCalls.push(opts);
        return { ok: true, data: { ok: true } };
      },
    },
    stageAndSendFn: async (msg) => { staged.push(msg); return { ok: true, staged: true, sent: Boolean(msg.shouldSend) }; },
  }).bindChromeApi(env.chromeApi);

  const openTabs = await relay.collectOpenGeminiTabs();
  const okRes = await relay.deliverClaimedItem(
    { item_id: "cmp-al-1", mode: "send", should_send: true, target: "current", target_alias: "mods", chat_scope: "/app/mods_1", gear: "MED", prompt: "[MED]\nPing mods", file_specs: [] },
    openTabs
  );
  assert.deepEqual([okRes.ok, okRes.tabId, okRes.focused, staged.length, staged[0].tabId], [true, 88, true, 1, 88]);

  const missRes = await relay.deliverClaimedItem(
    { item_id: "cmp-al-closed", mode: "send", should_send: true, target: "current", target_alias: "mc", chat_scope: "/app/closed_mc", tab_id: 999, gear: "MED", prompt: "Hi", file_specs: [] },
    openTabs
  );
  assert.deepEqual([missRes.ok, missRes.tabId, staged.length], [false, null, 1]);
  assert.match(missRes.error, /No open Gemini tab matched alias 'mc'/);

  await ChatAliasHelper.armPendingAliasBind(env.chromeApi.storage.local, { tabId: 88, alias: "mc", presetId: "mission_control" });
  env.listeners.updated[0](88, { url: "https://gemini.google.com/u/1/app/mc_settled" }, { id: 88, url: "https://gemini.google.com/u/1/app/mc_settled" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(aliasCalls.length, 1);
  assert.deepEqual([aliasCalls[0].alias, aliasCalls[0].chat_id, aliasCalls[0].chat_scope], ["mc", "mc_settled", "/u/1/app/mc_settled"]);
});
