import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { TabPaceIpcGuard } from "../../../../lib/javascript/mxy/chatx/TabPaceIpcGuard.js";
import { TabPickerSeeder } from "../../../../lib/javascript/mxy/chatx/TabPickerSeeder.js";

test("test_resolvePickerRequest_modelTierAndSlash", () => {
  const hydro = TabPickerSeeder.resolvePickerRequest({ model: "4 Hydrogen", gear: "LOW" });
  assert.deepEqual([hydro.model, hydro.gear, hydro.allowFamilySwitch, hydro.needsSync], ["4 Hydrogen", "LOW", true, true]);

  const helium = TabPickerSeeder.resolvePickerRequest({ prompt: "/helium med\nQuick pass" });
  assert.deepEqual([helium.model, helium.gear, helium.allowFamilySwitch, helium.needsSync], ["4 Helium", "MED", true, true]);

  const neonTier = TabPickerSeeder.resolvePickerRequest({ tier: "standard" });
  assert.deepEqual([neonTier.model, neonTier.gear, neonTier.tier, neonTier.needsSync], ["4 Neon", "HIGH", "standard", true]);

  const carbonSlash = TabPickerSeeder.resolvePickerRequest({ prompt: "/carbon high\nRun proof" });
  assert.deepEqual([carbonSlash.model, carbonSlash.gear, carbonSlash.allowFamilySwitch], ["4 Carbon", "HIGH", true]);

  const autoModel = TabPickerSeeder.resolvePickerRequest({ model: "Auto", gear: "NONE" });
  assert.deepEqual([autoModel.model, autoModel.needsSync], ["Auto", true]);

  const gearOnly = TabPickerSeeder.resolvePickerRequest({ gear: "MED", prompt: "[MED]\nRoutine" });
  assert.deepEqual([gearOnly.model, gearOnly.gear, gearOnly.needsSync], ["", "MED", true]);

  const seedInherited = TabPickerSeeder.resolvePickerRequest(
    { prompt: "Chunk 1" },
    { plan: { currentBatchIndex: 0, batches: [{ id: "B1", tier: "fast", gear: "LOW" }] } }
  );
  assert.deepEqual([seedInherited.model, seedInherited.gear], ["4 Hydrogen", "LOW"]);
});

test("test_getMainWorldPickerRunner_modelDispatch", async () => {
  const runner = TabPickerSeeder.getMainWorldPickerRunner();
  const src = runner.toString();
  assert.equal(src.includes("ensureThinkingLevelOnly"), true);

  const calls = [];
  const runInVm = async (rt, pk, payload) => {
    const sandbox = {
      window: { __WMC_GEMINI_RUNTIME__: rt, __WMC_GEMINI_PICKER_IDENTITY__: pk },
      document: {},
    };
    const fn = vm.runInNewContext("(" + src + ")", sandbox);
    return await fn(payload);
  };

  const r1 = await runInVm(
    {
      ensureModelAndThinking: async (m, l, o) => {
        calls.push({ via: "ensureModelAndThinking", m, l, o });
        return { verified: true, statusCode: "VERIFIED", activeSummary: `${m} · ${l}` };
      },
      ensureThinkingLevelOnly: async () => ({ verified: false }),
    },
    null,
    { targetModel: "4 Neon", targetLevel: "HIGH", allowFamilySwitch: true }
  );
  assert.equal(r1.verified, true);
  assert.equal(calls[0].via, "ensureModelAndThinking");
  assert.equal(calls[0].m, "4 Neon");
  assert.equal(calls[0].l, "HIGH");

  const r2 = await runInVm(
    { ensureThinkingLevelOnly: async () => ({ verified: false }) },
    {
      runAlternatePickerSync: async (_doc, tgt, opts) => {
        calls.push({ via: "runAlternatePickerSync", tgt, model: opts.model });
        return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Hydrogen · Low" };
      },
    },
    { targetModel: "4 Hydrogen", targetLevel: "LOW" }
  );
  assert.equal(r2.verified, true);
  assert.equal(calls[1].via, "runAlternatePickerSync");
  assert.equal(calls[1].model, "4 Hydrogen");

  const r3 = await runInVm(
    {
      ensureModelSelected: async (label) => {
        calls.push({ via: "ensureModelSelected", label });
        return { verified: true, resolvedModel: "4 Carbon High" };
      },
      ensureThinkingLevelOnly: async () => ({ verified: false }),
    },
    null,
    { targetModel: "4 Carbon", targetLevel: "HIGH" }
  );
  assert.equal(r3.verified, true);
  assert.equal(calls[2].label, "4 Carbon HIGH");

  const r4 = await runInVm(
    {
      ensureThinkingLevelOnly: async (lvl) => {
        calls.push({ via: "ensureThinkingLevelOnly", lvl });
        return { verified: true, statusCode: "VERIFIED", activeSummary: "Medium" };
      },
    },
    null,
    { targetLevel: "MED" }
  );
  assert.equal(r4.verified, true);
  assert.equal(calls[3].via, "ensureThinkingLevelOnly");
});

test("test_syncTabPicker_and_attachRouting", async () => {
  const seen = [];
  const res = await TabPickerSeeder.syncTabPicker(
    44,
    { model: "4 Neon", gear: "MED", tier: "mechanical", allowFamilySwitch: true },
    {},
    {
      executeInMainWorld: async (tabId, fn, payload) => {
        seen.push({ tabId, hasRunner: typeof fn === "function", payload });
        return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Neon · Medium" };
      },
    }
  );
  assert.equal(res.result.verified, true);
  assert.equal(res.req.model, "4 Neon");
  assert.equal(seen[0].tabId, 44);
  assert.equal(seen[0].payload.targetModel, "4 Neon");
  assert.equal(seen[0].payload.targetLevel, "MED");
  assert.equal(seen[0].payload.opts.allowFamilySwitch, true);

  const noop = await TabPickerSeeder.syncTabPicker(44, { gear: "NONE" }, {}, {
    executeInMainWorld: async () => { throw new Error("Should not execute for NONE"); },
  });
  assert.equal(noop.result.verified, true);

  const attached = TabPickerSeeder.attachRoutingToMessage(
    { type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, prompt: "Go" },
    { model: "4 Hydrogen", gear: "low", tier: "fast", allowFamilySwitch: true }
  );
  assert.equal(attached.model, "4 Hydrogen");
  assert.equal(attached.gear, "LOW");
  assert.equal(attached.tier, "fast");
  assert.equal(attached.allowFamilySwitch, true);
});

test("test_seedHandoffState_pausedPendingOutbound", async () => {
  const seeded = [];
  const out = await TabPickerSeeder.seedHandoffState(
    909,
    { plan: { sprint_id: "CORPUS-M4A" }, gear: "MED" },
    {
      staged: false,
      sent: false,
      stageError: "ATTACHMENT_FAILED: saw 1/2 chips",
      prompt: "[MED]\nTranscribe chunk 1",
      fileSpecs: [{ name: "pack.txt" }, { name: "chunk_01.m4a", is_binary: true }],
      pickerReq: { model: "4 Neon", gear: "MED", tier: "mechanical", allowFamilySwitch: true },
      statusCode: GemxConfig.PICKER_STATUS.VERIFIED,
      pageState: GemxConfig.PAGE_STATES.IDLE,
    },
    async (tabId, payload) => { seeded.push({ tabId, payload }); }
  );
  assert.equal(out.seeded, true);
  assert.equal(seeded.length, 1);
  assert.equal(seeded[0].tabId, 909);
  assert.equal(seeded[0].payload.status, "PAUSED");
  assert.equal(seeded[0].payload.sent, false);
  assert.equal(seeded[0].payload.stageError, "ATTACHMENT_FAILED: saw 1/2 chips");
  assert.equal(seeded[0].payload.pendingOutbound.prompt, "[MED]\nTranscribe chunk 1");
  assert.equal(seeded[0].payload.pendingOutbound.fileSpecs.length, 2);
  assert.equal(seeded[0].payload.pendingOutbound.model, "4 Neon");

  const okSeed = TabPickerSeeder.buildHandoffSeedPayload(
    { plan: { sprint_id: "CORPUS-M4A" } },
    { staged: true, sent: true, pickerReq: { model: "4 Hydrogen", gear: "LOW" } }
  );
  assert.equal(okSeed.sent, true);
  assert.equal(okSeed.status, undefined);
  assert.equal(okSeed.pendingOutbound, undefined);
  assert.equal(okSeed.model, "4 Hydrogen");
});

test("test_normalizeModelPrefix_versions", () => {
  assert.equal(TabPickerSeeder.normalizeModelPrefix("4 Neon"), "Neon");
  assert.equal(TabPickerSeeder.normalizeModelPrefix("4-neon"), "Neon");
  assert.equal(TabPickerSeeder.normalizeModelPrefix("4 Carbon"), "Carbon");
  assert.equal(TabPickerSeeder.normalizeModelPrefix("4-carbon"), "Carbon");
  assert.equal(TabPickerSeeder.normalizeModelPrefix("4 Hydrogen"), "Hydrogen");
  assert.equal(TabPickerSeeder.normalizeModelPrefix("4 Helium"), "Helium");
  assert.equal(TabPickerSeeder.normalizeModelPrefix("4-helium"), "Helium");
  assert.equal(TabPickerSeeder.normalizeModelPrefix("Gemini 4.0 Neon"), "Neon");
  assert.equal(TabPickerSeeder.normalizeModelPrefix("Auto"), "Auto");
});

test("test_getMainWorldPickerRunner_closedPill", async () => {
  const src = TabPickerSeeder.getMainWorldPickerRunner().toString();
  const runInVm = async (rt, pk, payload) => {
    const sandbox = { window: { __WMC_GEMINI_RUNTIME__: rt, __WMC_GEMINI_PICKER_IDENTITY__: pk }, document: {} };
    return await vm.runInNewContext("(" + src + ")", sandbox)(payload);
  };

  const levelCalls = [];
  const neonClosedRes = await runInVm(
    {
      findModeSwitcherButton: () => ({}),
      getClosedModeSummary: () => "Neon",
      ensureModelSelected: async () => ({ verified: false, logMsg: "closed pill lacks level" }),
      ensureThinkingLevelOnly: async (lvl) => {
        levelCalls.push(lvl);
        return { verified: true, statusCode: "VERIFIED", activeSummary: "Neon / High" };
      },
    },
    null,
    { targetModel: "4 Neon", targetLevel: "HIGH" }
  );
  assert.equal(neonClosedRes.verified, true);
  assert.equal(neonClosedRes.statusCode, "VERIFIED");
  assert.equal(neonClosedRes.activeSummary, "Neon / High");
  assert.deepEqual(levelCalls, ["HIGH"]);

  const wrongModelRes = await runInVm(
    {
      findModeSwitcherButton: () => ({}),
      getClosedModeSummary: () => "4 Carbon High",
      ensureModelSelected: async () => ({ verified: false, logMsg: "still carbon" }),
      ensureThinkingLevelOnly: async () => ({ verified: true }),
    },
    null,
    { targetModel: "4 Neon", targetLevel: "HIGH" }
  );
  assert.equal(wrongModelRes.verified, false);
  assert.equal(wrongModelRes.activeSummary, "4 Carbon High");
});

test("test_resolvePickerRequest_defaults", () => {
  const implSeed = TabPickerSeeder.resolvePickerRequest(
    { type: GemxConfig.MSG.LAUNCH_SEED_SPRINT, prompt: "[HIGH]\nDiscover targets" },
    { seedManifest: { sprint_id: "HM43", kind: "impl" } }
  );
  assert.deepEqual([implSeed.tier, implSeed.model, implSeed.gear, implSeed.allowFamilySwitch, implSeed.warmupTurn1, implSeed.needsSync], ["mechanical", "4 Carbon", "HIGH", true, false, true]);

  const attachDisc = TabPickerSeeder.resolvePickerRequest({
    target: "new", start_sprint_discovery: true, prompt: "Recon Turn 1",
  });
  assert.deepEqual([attachDisc.tier, attachDisc.model, attachDisc.gear, attachDisc.allowFamilySwitch, attachDisc.warmupTurn1], ["mechanical", "4 Carbon", "HIGH", true, false]);

  const attachWarm = TabPickerSeeder.resolvePickerRequest({
    target: "new", start_sprint_discovery: true, warmup_turn1: true, prompt: "/carbon high\nRecon Turn 1",
  });
  assert.deepEqual([attachWarm.model, attachWarm.gear, attachWarm.warmupTurn1], ["4 Carbon", "HIGH", true]);

  const overriddenSeed = TabPickerSeeder.resolvePickerRequest({
    target: "new", start_sprint_discovery: true, gear: "HIGH", prompt: "[HIGH]\nExplicit high seed",
  });
  assert.deepEqual([overriddenSeed.tier, overriddenSeed.model, overriddenSeed.gear, overriddenSeed.allowFamilySwitch], ["standard", "4 Neon", "HIGH", true]);

  const blueprint = TabPickerSeeder.resolvePickerRequest({
    target: "new", kind: "impl", role: "blueprint", prompt: "Emit sprint manifest",
  });
  assert.deepEqual([blueprint.tier, blueprint.model, blueprint.gear, blueprint.allowFamilySwitch], ["standard", "4 Neon", "HIGH", true]);

  const handoffBatch = TabPickerSeeder.resolvePickerRequest(
    { type: GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF, prompt: "Execute B1" },
    { plan: { sprint_id: "HM43", kind: "impl", currentBatchIndex: 0, batches: [{ id: "B1", expected_files: ["tasks/lib/A.py"] }] } }
  );
  assert.deepEqual([handoffBatch.tier, handoffBatch.model, handoffBatch.gear, handoffBatch.allowFamilySwitch], ["mechanical", "4 Neon", "MED", true]);

  const explicitNone = TabPickerSeeder.resolvePickerRequest({
    target: "new", gear: "NONE", start_sprint_discovery: true, prompt: "[HIGH]\nPlan pre-SPRINT discovery turn",
  });
  assert.deepEqual([explicitNone.needsSync, explicitNone.gear, explicitNone.model], [false, "NONE", ""]);
});

test("test_resolvePickerRequest_strikes", () => {
  const strike1 = TabPickerSeeder.resolvePickerRequest({
    kind: "impl",
    isBatch: true,
    repairStrikes: 1,
  });
  assert.equal(strike1.tier, "mechanical");
  assert.equal(strike1.model, "4 Neon");
  assert.equal(strike1.gear, "MED");

  const strike2 = TabPickerSeeder.resolvePickerRequest({
    kind: "impl",
    isBatch: true,
    repairStrikes: 2,
  });
  assert.equal(strike2.tier, "frontier");
  assert.equal(strike2.model, "4 Carbon");
  assert.equal(strike2.gear, "HIGH");
  assert.equal(strike2.allowFamilySwitch, true);
});

test("test_preWakeDiscoveryTab_cdpWakeup", async () => {
  const events = [];
  const keepAwake = {
    async acquire(tabId, opts) {
      events.push({ op: "acquire", tabId, explicitStart: opts.explicitStart, armSleepBridge: opts.armSleepBridge, enableScreencast: opts.enableScreencast, reason: opts.reason });
      return { ok: true, attached: true, screencastActive: Boolean(opts.enableScreencast), sleepBridgeArmed: true };
    },
  };
  const heartbeats = { register: (tabId, meta) => events.push({ op: "heartbeat", tabId, sprintId: meta.sprintId, chatScope: meta.chatScope }) };
  const waitCompleteFn = async (tabId, _chromeApi, timeoutMs) => events.push({ op: "waitComplete", tabId, timeoutMs });
  const res = await TabPickerSeeder.preWakeDiscoveryTab(77, {
    keepAwake, heartbeats, registerHeartbeat: true, sprintId: "QUOTA-HUD-FOCUS", chatScope: "/app", reason: "sprint_discovery", waitCompleteFn, editorWaitMs: 12000,
  });
  assert.deepEqual([res.ok, res.sleepBridgeArmed, res.scriptingArmed], [true, true, false]);
  assert.deepEqual(events.map((e) => e.op), ["heartbeat", "acquire", "waitComplete"]);
  assert.deepEqual([events[1].explicitStart, events[1].armSleepBridge, events[1].enableScreencast], [true, true, false]);
  const optIn = await TabPickerSeeder.preWakeDiscoveryTab(78, { keepAwake, enableScreencast: true });
  assert.equal(optIn.keepAwakeResult.screencastActive, true);
  assert.equal(events[3].enableScreencast, true);
});

test("test_preWakeDiscoveryTab_scripting", async () => {
  const attrs = new Map(), scriptCalls = [], detached = [], timers = new Map();
  let nextTid = 1;
  const sandbox = {
    window: {},
    document: {
      hidden: false, hasFocus: () => false,
      documentElement: { getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null), setAttribute: (k, v) => attrs.set(k, String(v)), removeAttribute: (k) => attrs.delete(k) },
    },
  };
  const scriptingApi = {
    async executeScript({ target, world, func, args }) {
      scriptCalls.push({ tabId: target.tabId, world, name: func.name });
      const fn = vm.runInNewContext("(" + func.toString() + ")", sandbox);
      return [{ result: fn(...(args || [])) }];
    },
  };
  const keepAwake = { async acquire() { return { ok: true, attached: false, externalDebugger: true }; }, async release(tabId, reason) { detached.push({ tabId, reason }); } };
  const res = await TabPickerSeeder.preWakeDiscoveryTab(88, { keepAwake, scriptingApi, reason: "right_docked_window" });
  assert.deepEqual([res.ok, res.sleepBridgeArmed, res.scriptingArmed, scriptCalls.length], [true, true, true, 2]);
  assert.equal(attrs.get("data-wmc-gemx-force-sleep-bridge"), "1");
  assert.equal(sandbox.window.__WMC_GEMX_FORCE_SLEEP_BRIDGE__, true);
  const disRes = vm.runInNewContext("(" + TabPickerSeeder.getMainWorldWakeBridgeRunner().toString() + ")", sandbox)(false);
  assert.deepEqual([disRes.armed, attrs.has("data-wmc-gemx-force-sleep-bridge"), sandbox.window.__WMC_GEMX_FORCE_SLEEP_BRIDGE__], [false, false, undefined]);

  const guard = new TabPaceIpcGuard({
    keepAwake,
    setTimeoutFn: (fn, ms) => { const id = nextTid++; timers.set(id, { fn, ms }); return id; },
    clearTimeoutFn: (id) => timers.delete(id),
  });
  const hungP = TabPickerSeeder.preWakeDiscoveryTab(89, { keepAwake, ipcGuard: guard, scriptingApi: { executeScript: () => new Promise(() => {}) } });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(Array.from(timers.values())[0].ms, 4000);
  for (const t of Array.from(timers.values())) await t.fn();
  const hungRes = await hungP;
  assert.deepEqual([hungRes.ok, hungRes.timedOut, hungRes.hung, hungRes.scriptingArmed, guard.shouldSkipTick(89)], [false, true, true, false, true]);
  assert.deepEqual(detached, [{ tabId: 89, reason: "ipc_timeout_hung_tab" }]);
});

test("test_getMainWorldPickerRunner_bareLow", async () => {
  const runnerSrc = "(" + TabPickerSeeder.getMainWorldPickerRunner().toString() + ")";
  const runInVm = async (rtStub, payload) => {
    const sandbox = { window: { __WMC_GEMINI_RUNTIME__: rtStub }, document: {} };
    const fn = vm.runInNewContext(runnerSrc, sandbox);
    return await fn(payload);
  };

  let levelCalls = 0;
  const bareLowRes = await runInVm(
    {
      getPageState: () => "IDLE",
      getClosedModeSummary: () => "Open mode picker, currently Neon",
      ensureModelSelected: async () => ({
        verified: false,
        statusCode: "UNVERIFIED_PICKER_UI",
        activeSummary: "Neon",
      }),
      ensureThinkingLevelOnly: async () => {
        levelCalls += 1;
        return { verified: false, statusCode: "UNVERIFIED_PICKER_UI", activeSummary: "Neon" };
      },
    },
    { targetModel: "4 Neon", targetLevel: "LOW" }
  );
  assert.equal(bareLowRes.verified, true);
  assert.equal(bareLowRes.statusCode, "VERIFIED");
  assert.equal(bareLowRes.resolvedModel, "4 Neon");
  assert.equal(levelCalls, 0);

  const highNotBareLow = await runInVm(
    {
      getPageState: () => "IDLE",
      getClosedModeSummary: () => "CarbonHighkeyboard_arrow_down",
      ensureModelSelected: async () => ({
        verified: false,
        statusCode: "UNVERIFIED_PICKER_UI",
        activeSummary: "CarbonHighkeyboard_arrow_down",
      }),
      ensureThinkingLevelOnly: async () => {
        levelCalls += 1;
        return { verified: true, statusCode: "VERIFIED", activeSummary: "Carbon" };
      },
    },
    { targetModel: "4 Carbon", targetLevel: "LOW" }
  );
  assert.equal(highNotBareLow.verified, true);
  assert.equal(highNotBareLow.statusCode, "VERIFIED");
  assert.equal(levelCalls, 1);

  const medNotBareLow = await runInVm(
    {
      getPageState: () => "IDLE",
      getClosedModeSummary: () => "NeonMediumkeyboard_arrow_down",
      ensureModelSelected: async () => ({
        verified: false,
        statusCode: "UNVERIFIED_PICKER_UI",
        activeSummary: "NeonMediumkeyboard_arrow_down",
      }),
      ensureThinkingLevelOnly: async () => {
        levelCalls += 1;
        return { verified: true, statusCode: "VERIFIED", activeSummary: "Neon" };
      },
    },
    { targetModel: "4 Neon", targetLevel: "LOW" }
  );
  assert.equal(medNotBareLow.verified, true);
  assert.equal(medNotBareLow.statusCode, "VERIFIED");
  assert.equal(levelCalls, 2);

  const levelOnlyBare = await runInVm(
    {
      getPageState: () => "IDLE",
      getClosedModeSummary: () => "Carbon",
      ensureThinkingLevelOnly: async () => ({
        verified: false,
        statusCode: "UNVERIFIED_PICKER_UI",
        activeSummary: "Carbon",
      }),
    },
    { targetLevel: "LOW" }
  );
  assert.equal(levelOnlyBare.verified, true);
  assert.equal(levelOnlyBare.statusCode, "VERIFIED");
});

test("test_getMainWorldPickerRunner_primaryFirst", async () => {
  const src = "(" + TabPickerSeeder.getMainWorldPickerRunner().toString() + ")";
  const calls = [];
  const runInVm = async (rt, pk, payload) => {
    const sandbox = { window: { __WMC_GEMINI_RUNTIME__: rt, __WMC_GEMINI_PICKER_IDENTITY__: pk }, document: {} };
    return await vm.runInNewContext(src, sandbox)(payload);
  };

  const okPri = await runInVm(
    {
      getClosedModeSummary: () => "4 Neon High",
      ensureModelSelected: async (lbl) => {
        calls.push("primary:" + lbl);
        return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Neon High", resolvedModel: "4 Neon" };
      },
      ensureThinkingLevelOnly: async () => ({ verified: true }),
    },
    {
      runAlternatePickerSync: async () => {
        calls.push("alternate");
        return { verified: true, statusCode: "VERIFIED" };
      },
    },
    { targetModel: "4 Neon", targetLevel: "HIGH" }
  );
  assert.equal(okPri.verified, true);
  assert.deepEqual(calls, ["primary:4 Neon HIGH"]);

  calls.length = 0;
  const fallbackRes = await runInVm(
    {
      getClosedModeSummary: () => "4 Carbon High",
      ensureModelSelected: async () => {
        calls.push("primary_fail");
        return { verified: false, statusCode: "UNVERIFIED_PICKER_UI", activeSummary: "4 Carbon High" };
      },
      ensureThinkingLevelOnly: async () => ({ verified: false }),
    },
    {
      runAlternatePickerSync: async (_doc, tgt, opts) => {
        calls.push("alternate:" + opts.model + ":" + tgt);
        return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Neon High" };
      },
    },
    { targetModel: "4 Neon", targetLevel: "HIGH" }
  );
  assert.equal(fallbackRes.verified, true);
  assert.deepEqual(calls, ["primary_fail", "alternate:4 Neon:HIGH"]);
});

test("test_getMainWorldPickerRunner_skipModel", async () => {
  const src = "(" + TabPickerSeeder.getMainWorldPickerRunner().toString() + ")";
  const seenOpts = [];
  const runInVm = async (rt, pk, payload) => {
    const sandbox = { window: { __WMC_GEMINI_RUNTIME__: rt, __WMC_GEMINI_PICKER_IDENTITY__: pk }, document: {} };
    return await vm.runInNewContext(src, sandbox)(payload);
  };

  const res = await runInVm(
    {
      getClosedModeSummary: () => "Open mode picker, currently Neon Medium",
      ensureModelSelected: async () => ({
        verified: false,
        modelVerified: true,
        statusCode: "UNVERIFIED_PICKER_UI",
        activeSummary: "Open mode picker, currently Neon Medium",
      }),
      ensureThinkingLevelOnly: async () => ({ verified: false, statusCode: "UNVERIFIED_PICKER_UI", activeSummary: "Neon Medium" }),
    },
    {
      runAlternatePickerSync: async (_doc, tgt, opts) => {
        seenOpts.push({ tgt, skipModelSwitch: opts.skipModelSwitch, model: opts.model });
        return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Neon High" };
      },
    },
    { targetModel: "4 Neon", targetLevel: "HIGH" }
  );
  assert.equal(res.verified, true);
  assert.deepEqual(seenOpts, [{ tgt: "HIGH", skipModelSwitch: true, model: "4 Neon" }]);

  const heliumLow = await runInVm(
    {
      getClosedModeSummary: () => "Open mode picker, currently Helium",
      ensureModelSelected: async () => ({ verified: false, statusCode: "UNVERIFIED_PICKER_UI", activeSummary: "Helium" }),
    },
    null,
    { targetModel: "4 Helium", targetLevel: "LOW" }
  );
  assert.equal(heliumLow.verified, true);
  assert.equal(heliumLow.statusCode, "VERIFIED");
});

test("test_getMainWorldPickerRunner_coldRetry", async () => {
  const src = "(" + TabPickerSeeder.getMainWorldPickerRunner().toString() + ")";
  let attempts = 0, idleWaits = 0, sleeps = 0, altCalls = 0;
  const doc = {
    querySelector: (sel) => (String(sel).includes("uploader-file-preview") && attempts < 2 ? {} : String(sel).includes("ql-editor") ? {} : null),
  };
  const rt = {
    getPageState: () => (attempts < 2 ? "EDITOR_BUSY" : "IDLE"),
    getClosedModeSummary: () => (attempts < 2 ? "" : "4 Neon Medium"),
    waitUntilGeminiIdle: async () => { idleWaits += 1; return "IDLE"; },
    sleep: async () => { sleeps += 1; },
    ensureModelSelected: async () => {
      attempts += 1;
      return attempts === 1
        ? { verified: false, statusCode: "EDITOR_BUSY", activeSummary: "" }
        : { verified: true, statusCode: "VERIFIED", activeSummary: "4 Neon Medium", resolvedModel: "4 Neon" };
    },
    ensureThinkingLevelOnly: async () => ({ verified: true }),
  };
  const pk = {
    runAlternatePickerSync: async () => { altCalls += 1; return { verified: false }; },
  };
  const fn = vm.runInNewContext(src, { window: { __WMC_GEMINI_RUNTIME__: rt, __WMC_GEMINI_PICKER_IDENTITY__: pk }, document: doc });
  const res = await fn({ targetModel: "4 Neon", targetLevel: "MED", opts: { isColdTab: true, coldRetryDelayMs: 10 } });
  assert.equal(res.verified, true);
  assert.equal(attempts, 2);
  assert.equal(idleWaits, 1);
  assert.equal(sleeps, 1);
  assert.equal(altCalls, 0);
});

test("test_syncTabPicker_fifo", async () => {
  TabPickerSeeder.resetPickerMutex();
  const events = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  let releaseFirst = () => {};
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const execFn = async (tabId) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    events.push(`start:${tabId}`);
    if (tabId === 101) {
      await firstGate;
    } else {
      await new Promise((r) => setTimeout(r, 5));
    }
    events.push(`end:${tabId}`);
    inFlight -= 1;
    return { verified: true, statusCode: "VERIFIED", activeSummary: `Tab ${tabId}` };
  };

  const p1 = TabPickerSeeder.syncTabPicker(101, { model: "4 Neon", gear: "HIGH" }, {}, { executeInMainWorld: execFn });
  const p2 = TabPickerSeeder.syncTabPicker(102, { model: "4 Neon", gear: "MED" }, {}, { executeInMainWorld: execFn });
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(events, ["start:101"]);

  releaseFirst();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.result.verified, true);
  assert.equal(r2.result.verified, true);
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(events, ["start:101", "end:101", "start:102", "end:102"]);
  TabPickerSeeder.resetPickerMutex();
});

test("test_syncTabPicker_reject", async () => {
  TabPickerSeeder.resetPickerMutex();
  const events = [];
  let releaseFail = () => {};
  const failGate = new Promise((resolve) => {
    releaseFail = resolve;
  });

  const execFn = async (tabId) => {
    events.push(`start:${tabId}`);
    if (tabId === 201) {
      await failGate;
      events.push("throw:201");
      throw new Error("Simulated picker crash");
    }
    events.push(`end:${tabId}`);
    return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Neon Medium" };
  };

  const pFail = TabPickerSeeder.syncTabPicker(201, { model: "4 Neon", gear: "HIGH" }, {}, { executeInMainWorld: execFn });
  const pNext = TabPickerSeeder.syncTabPicker(202, { model: "4 Neon", gear: "MED" }, {}, { executeInMainWorld: execFn });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(events, ["start:201"]);

  releaseFail();
  await assert.rejects(() => pFail, /Simulated picker crash/);
  const nextRes = await pNext;
  assert.equal(nextRes.result.verified, true);
  assert.deepEqual(events, ["start:201", "throw:201", "start:202", "end:202"]);
  assert.deepEqual(TabPickerSeeder.resetPickerMutex(), { active: false, pending: 0 });
});

test("test_syncTabPicker_lease", async () => {
  TabPickerSeeder.resetPickerMutex();
  assert.equal(TabPickerSeeder.DEFAULT_PICKER_MUTEX_LEASE_MS, 15000);
  const events = [];
  const execFn = async (tabId) => {
    events.push(`start:${tabId}`);
    if (tabId === 301) {
      return await new Promise(() => {});
    }
    events.push(`end:${tabId}`);
    return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Neon High" };
  };

  const pHung = TabPickerSeeder.syncTabPicker(
    301,
    { model: "4 Neon", gear: "HIGH" },
    {},
    { executeInMainWorld: execFn, leaseTimeoutMs: 25 }
  );
  const pNext = TabPickerSeeder.syncTabPicker(
    302,
    { model: "4 Neon", gear: "MED" },
    {},
    { executeInMainWorld: execFn, leaseTimeoutMs: 500 }
  );

  await assert.rejects(() => pHung, /PICKER_MUTEX_LEASE_TIMEOUT/);
  const nextRes = await pNext;
  assert.equal(nextRes.result.verified, true);
  assert.deepEqual(events, ["start:301", "start:302", "end:302"]);
  assert.deepEqual(TabPickerSeeder.resetPickerMutex(), { active: false, pending: 0 });
});

test("test_normalizePickerResult_diag", () => {
  const norm = TabPickerSeeder.normalizePickerResult({
    verified: false,
    statusCode: "UNVERIFIED_PICKER_UI",
    activeSummary: "4 Carbon",
    diagnostics: { pillText: "4 Carbon", pillMounted: true, menuFound: false, activeSlot: "2" },
    logMsg: "Picker UI unverified [pillText='4 Carbon', menuFound=false, activeSlot=2]",
  });
  assert.equal(norm.verified, false);
  assert.equal(norm.pillText, "4 Carbon");
  assert.equal(norm.pillMounted, true);
  assert.equal(norm.menuFound, false);
  assert.equal(norm.activeSlot, "2");
});

test("test_getMainWorldPickerRunner_split", async () => {
  const src = "(" + TabPickerSeeder.getMainWorldPickerRunner().toString() + ")";
  const recorded = [];
  const rt = {
    getPageState: () => "IDLE",
    resolveClosedOrSplitPill: () => ({
      matched: true,
      source: "sibling_pill",
      family: "carbon",
      gear: "HIGH",
      activeSummary: "4 Carbon / High",
      diagnostics: { pillText: "4 Carbon", pillMounted: true, menuFound: false, activeSlot: "1" },
    }),
    recordVerifiedPickerState: (st) => recorded.push(st),
    buildPickerDiagnostics: () => ({ pillText: "4 Carbon", pillMounted: true, menuFound: false, activeSlot: "1" }),
    ensureThinkingLevelOnly: async () => { throw new Error("Should not open menu on split match"); },
  };
  const fn = vm.runInNewContext(src, { window: { __WMC_GEMINI_RUNTIME__: rt }, document: {} });
  const res = await fn({ targetLevel: "HIGH" });
  assert.equal(res.verified, true);
  assert.equal(res.pillText, "4 Carbon");
  assert.equal(res.pillMounted, true);
  assert.equal(res.activeSlot, "1");
  assert.equal(recorded.length, 1);
});

test("test_syncTabPicker_cache", async () => {
  TabPickerSeeder.resetPickerMutex();
  const seen = [];
  const execFn = async (_tabId, _fn, payload) => {
    seen.push(payload.opts.cachedTabState || null);
    if (seen.length === 1) {
      return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Carbon / High", pillText: "4 Carbon", pillMounted: true, activeSlot: "1" };
    }
    if (seen.length === 2) {
      return { verified: false, statusCode: "QUOTA_DOWNGRADED", quotaDowngraded: true, activeSummary: "Flash" };
    }
    return { verified: true, statusCode: "VERIFIED", activeSummary: "4 Carbon / High" };
  };
  await TabPickerSeeder.syncTabPicker(505, { gear: "HIGH" }, {}, { executeInMainWorld: execFn });
  await TabPickerSeeder.syncTabPicker(505, { gear: "HIGH" }, {}, { executeInMainWorld: execFn });
  await TabPickerSeeder.syncTabPicker(505, { gear: "HIGH" }, {}, { executeInMainWorld: execFn });
  assert.equal(seen[0], null);
  assert.equal(seen[1]?.gear, "HIGH");
  assert.equal(seen[1]?.pillText, "4 Carbon");
  assert.equal(seen[2], null);
  TabPickerSeeder.resetPickerMutex();
});

test("test_syncTabPicker_ipcGuard", async () => {
  TabPickerSeeder.resetPickerMutex();
  let nextTid = 1;
  const timers = new Map(), detached = [];
  const keepAwake = { async release(tabId, reason) { detached.push({ tabId, reason }); } };
  const guard = new TabPaceIpcGuard({
    keepAwake,
    setTimeoutFn: (fn, ms) => { const id = nextTid++; timers.set(id, { fn, ms }); return id; },
    clearTimeoutFn: (id) => timers.delete(id),
  });
  const hangScripting = { executeScript: () => new Promise(() => {}) };
  const p = TabPickerSeeder.syncTabPicker(601, { model: "4 Neon", gear: "MED" }, hangScripting, { ipcGuard: guard, keepAwake });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(Array.from(timers.values())[0].ms, 4000);
  for (const t of Array.from(timers.values())) await t.fn();
  const err = await p.catch((e) => e);
  assert.equal(err instanceof Error, true);
  assert.deepEqual([err.timedOut, err.hung, guard.shouldSkipTick(601)], [true, true, true]);
  assert.deepEqual(detached, [{ tabId: 601, reason: "ipc_timeout_hung_tab" }]);
  TabPickerSeeder.resetPickerMutex();
});
