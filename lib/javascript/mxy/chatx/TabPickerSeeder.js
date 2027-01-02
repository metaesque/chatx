/** Coordinates MAIN-world model+thinking picker sync and unconditional paused handoff seeding. */

import { GemxConfig } from "./GemxConfig.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";
import { TabPaceIpcGuard } from "./TabPaceIpcGuard.js";
import { GeminiPageRuntime } from "../core/chromex/GeminiPageRuntime.js";

const VALID_STATUS_CODES = new Set(Object.values(GemxConfig.PICKER_STATUS || {}));
let _pickerMutexTail = Promise.resolve();
let _pickerMutexActive = false;
let _pickerMutexPendingCount = 0;

const DEFAULT_PICKER_MUTEX_LEASE_MS = 15000;
const _verifiedTabPickerCache = new Map();

let _defaultIpcGuard = new TabPaceIpcGuard();

function _resolveIpcGuard(opts = {}) {
  if (opts?.ipcGuard) return opts.ipcGuard;
  if (opts?.keepAwake || opts?.chromeApi || opts?.ipcTimeoutMs || opts?.setTimeoutFn) {
    return new TabPaceIpcGuard({
      chromeApi: opts.chromeApi || globalThis.chrome || null,
      keepAwake: opts.keepAwake || null,
      breaker: opts.breaker || opts.ipcBreaker || opts.keepAwake?.ipcBreaker || null,
      timeoutMs: opts.ipcTimeoutMs,
      setTimeoutFn: opts.setTimeoutFn,
      clearTimeoutFn: opts.clearTimeoutFn,
    });
  }
  return _defaultIpcGuard;
}

async function _execGuardedScript(guard, tabId, spec, effChrome, timeoutMs) {
  if (typeof guard?.executeScript === "function") {
    return await guard.executeScript(tabId, spec, { chromeApi: effChrome, timeoutMs });
  }
  const brk = guard?.breaker || guard?.ipcBreaker || null;
  if (typeof brk?.executeScript === "function") {
    return await brk.executeScript(tabId, spec, { chromeApi: effChrome, timeoutMs });
  }
  return { ok: true, results: await effChrome.scripting.executeScript(spec) };
}

async function _runWithPickerMutex(taskFn, opts = {}) {
  const leaseMs = Number.isFinite(Number(opts?.leaseTimeoutMs))
    ? Math.max(0, Number(opts.leaseTimeoutMs))
    : DEFAULT_PICKER_MUTEX_LEASE_MS;
  const setFn = typeof opts?.setTimeoutFn === "function" ? opts.setTimeoutFn : globalThis.setTimeout;
  const clrFn = typeof opts?.clearTimeoutFn === "function" ? opts.clearTimeoutFn : globalThis.clearTimeout;
  const prev = _pickerMutexTail;
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  _pickerMutexTail = prev.catch(() => {}).then(() => gate);
  _pickerMutexPendingCount += 1;
  await prev.catch(() => {});
  _pickerMutexActive = true;
  let timerId = null;
  try {
    const taskPromise = Promise.resolve().then(() => taskFn());
    taskPromise.catch(() => {});
    if (leaseMs <= 0 || typeof setFn !== "function") return await taskPromise;
    const timeoutPromise = new Promise((_resolve, reject) => {
      timerId = Reflect.apply(setFn, globalThis, [
        () => reject(new Error(`PICKER_MUTEX_LEASE_TIMEOUT: picker sync exceeded ${leaseMs}ms lease.`)),
        leaseMs,
      ]);
    });
    return await Promise.race([taskPromise, timeoutPromise]);
  } finally {
    if (timerId !== null && typeof clrFn === "function") {
      try {
        Reflect.apply(clrFn, globalThis, [timerId]);
      } catch (_) {}
    }
    _pickerMutexActive = false;
    _pickerMutexPendingCount = Math.max(0, _pickerMutexPendingCount - 1);
    release();
  }
}

async function _syncModelAndThinkingInMainWorld(payload) {
  const rt = window.__WMC_GEMINI_RUNTIME__, pk = window.__WMC_GEMINI_PICKER_IDENTITY__;
  const doc = typeof document !== "undefined" ? document : window?.document || null;
  const P = (rt && rt.PICKER_STATUS) || { VERIFIED: "VERIFIED", QUOTA_DOWNGRADED: "QUOTA_DOWNGRADED", ERROR_QUOTA_GEAR_LOCKED: "ERROR_QUOTA_GEAR_LOCKED", UNVERIFIED_PICKER_UI: "UNVERIFIED_PICKER_UI", EDITOR_BUSY: "EDITOR_BUSY" };
  const targetModel = String((payload && (payload.targetModel || payload.model)) || "").trim();
  const targetLevel = String((payload && (payload.targetLevel || payload.gear)) || "").trim();
  const baseOpts = payload && payload.opts && typeof payload.opts === "object" ? payload.opts : {};
  const mergedOpts = Object.assign({}, baseOpts, targetModel ? { model: targetModel } : {}, payload?.tier ? { tier: payload.tier } : {}, payload?.allowFamilySwitch ? { allowFamilySwitch: true } : {});
  const pageStateNow = () => (rt && typeof rt.getPageState === "function" ? rt.getPageState() : "IDLE");
  const normModel = (s) => String(s || "").replace(/(?:keyboard_arrow_down|arrow_drop_down|expand_more|chevron_right)/gi, " ").replace(/[-_]+/g, " ").replace(/\b(carbon|neon|argon|hydrogen|helium|flash|lite)(extra\s+high|xhigh|high|medium|med|low|minimal)\b/gi, "$1 $2").replace(/\b(?:gemini\s+)?(?:4(?:\.0)?|3\.5|3\.1|2\.5)\s+(?=(?:carbon|neon|argon|hydrogen|helium|flash|lite|auto)\b)/gi, "").replace(/\s+/g, " ").trim().toLowerCase();
  const readClosed = () => {
    if (!rt || typeof rt.getClosedModeSummary !== "function") return "";
    const btn = typeof rt.findModeSwitcherButton === "function" ? rt.findModeSwitcherButton("") : null;
    const sum = String(rt.getClosedModeSummary(btn) || "").trim();
    return sum && sum !== "none detected" ? sum : "";
  };
  const pillMatchesModel = (closedTxt, wantModel) => {
    const fam = normModel(wantModel).split(/\s+/)[0] || "", low = normModel(closedTxt);
    return Boolean(fam && low && new RegExp("\\b" + fam.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(low) && !new RegExp("\\b(" + ["carbon", "neon", "argon", "hydrogen", "helium", "flash", "lite"].filter((t) => t !== fam).join("|") + ")\\b", "i").test(low));
  };
  const pillMatchesBareLow = (closedTxt, wantModel, wantLevel) => {
    const g = String(wantLevel || "").trim().toUpperCase(), low = normModel(closedTxt);
    if ((g !== "LOW" && g !== "MINIMAL") || !low || /\b(?:extra\s+high|xhigh|x-high|high|medium|med)\b/i.test(low)) return false;
    return wantModel ? pillMatchesModel(low, wantModel) : /\b(?:carbon|neon|argon|hydrogen|helium|flash|lite)\b/i.test(low);
  };
  const isTerminal = (r) => Boolean(r && (r.verified || r.quotaDowngraded || r.statusCode === P.EDITOR_BUSY));
  const shouldColdRetry = (r) => Boolean(r && !r.verified && !r.quotaDowngraded && mergedOpts.disableColdRetry !== true && (mergedOpts.isColdTab === true || r.statusCode === P.EDITOR_BUSY || Boolean(doc?.querySelector?.('uploader-file-preview, [data-test-id*="upload-chip" i], mat-progress-spinner, [role="progressbar"]')) || Boolean(typeof doc?.querySelector === "function" && !doc.querySelector('.ql-editor, [contenteditable="true"]')) || !readClosed()));
  const waitQuiescence = async () => {
    if (typeof rt?.waitUntilGeminiIdle === "function") await rt.waitUntilGeminiIdle(Number(mergedOpts.coldIdleWaitMs) || 2500).catch(() => {});
    const ms = Number.isFinite(Number(mergedOpts.coldRetryDelayMs)) ? Math.max(0, Number(mergedOpts.coldRetryDelayMs)) : 350;
    if (ms > 0 && typeof rt?.sleep === "function") await rt.sleep(ms);
    else if (ms > 0 && typeof window?.setTimeout === "function") await new Promise((res) => Reflect.apply(window.setTimeout, window, [res, ms]));
  };
  const withColdRetry = async (fn) => { let r = await fn(); if (shouldColdRetry(r)) { await waitQuiescence(); r = await fn(); } return r; };
  const failRes = (logMsg) => ({ verified: false, statusCode: P.UNVERIFIED_PICKER_UI, quotaDowngraded: false, pageState: pageStateNow(), activeSummary: readClosed(), logMsg });
  const finishRes = (raw) => {
    const res = raw && typeof raw === "object" ? Object.assign({}, raw) : failRes("Empty picker result.");
    if (res.verified && typeof rt?.recordVerifiedPickerState === "function") rt.recordVerifiedPickerState({ model: res.resolvedModel || targetModel, gear: targetLevel, pillText: res.pillText || res.activeSummary || readClosed() }, { doc, activeSlot: mergedOpts.accountSlot });
    const diag = typeof rt?.buildPickerDiagnostics === "function" ? rt.buildPickerDiagnostics(doc, { activeSlot: mergedOpts.accountSlot }) : null;
    if (diag) {
      if (res.pillText === undefined) res.pillText = diag.pillText;
      if (res.pillMounted === undefined) res.pillMounted = diag.pillMounted;
      if (res.menuFound === undefined) res.menuFound = diag.menuFound;
      if (res.activeSlot === undefined) res.activeSlot = diag.activeSlot;
      if (!res.verified && !res.quotaDowngraded && res.statusCode !== P.EDITOR_BUSY && typeof rt.formatFailureDetail === "function" && !String(res.logMsg || "").includes("pillText=")) res.logMsg = rt.formatFailureDetail(diag, res.logMsg || "Picker UI unverified");
    }
    return res;
  };
  const tryClosedSplit = () => {
    if (mergedOpts.forcePickerReselect === true || typeof rt?.resolveClosedOrSplitPill !== "function") return null;
    const st = pageStateNow();
    if (st !== "IDLE" && st !== "COMPLETE" && st !== "ERROR_QUOTA" && mergedOpts.allowWhenBusy !== true) return null;
    if (mergedOpts.cachedTabState && typeof rt.recordVerifiedPickerState === "function" && (!rt.__wmcVerifiedPickerCache || Object.keys(rt.__wmcVerifiedPickerCache).length === 0)) rt.recordVerifiedPickerState(mergedOpts.cachedTabState, { doc, nowMs: mergedOpts.cachedTabState.verifiedAtMs });
    const hit = rt.resolveClosedOrSplitPill(doc, { model: targetModel, gear: targetLevel, pageState: st }, mergedOpts);
    if (!hit) return null;
    const dg = hit.diagnostics || {};
    if (hit.quotaDowngraded) return { verified: false, statusCode: P.QUOTA_DOWNGRADED, quotaDowngraded: true, pageState: st, activeSummary: hit.activeSummary || readClosed(), pillText: dg.pillText || "", pillMounted: Boolean(dg.pillMounted), menuFound: Boolean(dg.menuFound), activeSlot: String(dg.activeSlot ?? "0"), logMsg: "Quota-throttled model detected (" + (hit.activeSummary || "none") + ")." };
    return hit.matched ? { verified: true, statusCode: P.VERIFIED, quotaDowngraded: false, pageState: st, activeSummary: hit.activeSummary || readClosed(), resolvedModel: targetModel || hit.family || "", pillText: dg.pillText || "", pillMounted: Boolean(dg.pillMounted), menuFound: Boolean(dg.menuFound), activeSlot: String(dg.activeSlot ?? "0"), logMsg: "✓ Verified via " + hit.source + " (" + (hit.activeSummary || "") + ")." } : null;
  };
  const runPrimaryModel = async () => {
    const lvlTok = targetLevel && targetLevel.toUpperCase() !== "NONE" ? targetLevel : "";
    const mRes = await rt.ensureModelSelected(lvlTok ? targetModel + " " + lvlTok : targetModel, Boolean(mergedOpts.verifyOnly), mergedOpts);
    let ok = Boolean(mRes?.verified), quotaDowngraded = Boolean(mRes?.quotaDowngraded), statusCode = mRes?.statusCode || (ok ? P.VERIFIED : P.UNVERIFIED_PICKER_UI);
    let liveSummary = String(mRes?.activeSummary || readClosed() || ""), logMsg = String(mRes?.logMsg || "");
    const modelVerified = Boolean(mRes?.modelVerified || ok || pillMatchesModel(liveSummary, targetModel));
    if (!ok && !quotaDowngraded && statusCode !== P.EDITOR_BUSY && modelVerified) {
      if (!lvlTok || pillMatchesBareLow(liveSummary, targetModel, lvlTok)) { ok = true; statusCode = P.VERIFIED; }
      else if (typeof rt.ensureThinkingLevelOnly === "function") {
        const lvRes = await rt.ensureThinkingLevelOnly(lvlTok, mergedOpts);
        if (lvRes) {
          ok = Boolean(lvRes.verified); statusCode = ok ? P.VERIFIED : (lvRes.statusCode || statusCode);
          quotaDowngraded = Boolean(!ok && lvRes.quotaDowngraded); liveSummary = String(lvRes.activeSummary || liveSummary); logMsg = String(lvRes.logMsg || logMsg);
          if (!ok && !quotaDowngraded && statusCode !== P.EDITOR_BUSY && pillMatchesBareLow(liveSummary, targetModel, lvlTok)) { ok = true; statusCode = P.VERIFIED; }
        }
      }
    }
    return { verified: ok, modelVerified, statusCode, quotaDowngraded, pageState: mRes?.pageState || pageStateNow(), activeSummary: liveSummary || String((ok && mRes?.resolvedModel) || targetModel), resolvedModel: String(mRes?.resolvedModel || targetModel), logMsg };
  };
  const runPrimaryLevel = async () => {
    const lv = await rt.ensureThinkingLevelOnly(targetLevel, mergedOpts), sum = String(lv?.activeSummary || readClosed() || "");
    return lv && !lv.verified && !lv.quotaDowngraded && lv.statusCode !== P.EDITOR_BUSY && pillMatchesBareLow(sum, "", targetLevel) ? Object.assign({}, lv, { verified: true, statusCode: P.VERIFIED, activeSummary: sum }) : lv;
  };
  try {
    const fast = tryClosedSplit();
    if (fast) return finishRes(fast);
    if (targetModel) {
      if (rt && typeof rt.ensureModelAndThinking === "function") return finishRes(await withColdRetry(() => rt.ensureModelAndThinking(targetModel, targetLevel, mergedOpts)));
      const priRes = rt && typeof rt.ensureModelSelected === "function" ? await withColdRetry(runPrimaryModel) : null;
      if (isTerminal(priRes)) return finishRes(priRes);
      if (pk && typeof pk.runAlternatePickerSync === "function") {
        const altOpts = priRes?.modelVerified ? Object.assign({}, mergedOpts, { skipModelSwitch: true }) : mergedOpts;
        const altRes = await pk.runAlternatePickerSync(doc, targetLevel && targetLevel.toUpperCase() !== "NONE" ? targetLevel : targetModel, altOpts, rt);
        if (isTerminal(altRes) || !priRes) return finishRes(Object.assign({ resolvedModel: targetModel }, altRes));
        if (!priRes.activeSummary && altRes?.activeSummary) priRes.activeSummary = altRes.activeSummary;
      }
      if (priRes) return finishRes(priRes);
    }
    if (rt && typeof rt.ensureThinkingLevelOnly === "function") {
      const lv = await withColdRetry(runPrimaryLevel);
      if (isTerminal(lv) || !pk || typeof pk.runAlternatePickerSync !== "function") return finishRes(lv);
      const altLv = await pk.runAlternatePickerSync(doc, targetLevel, mergedOpts, rt);
      return finishRes(isTerminal(altLv) ? altLv : lv);
    }
    if (pk && typeof pk.runAlternatePickerSync === "function") return finishRes(await pk.runAlternatePickerSync(doc, targetLevel, mergedOpts, rt));
    return finishRes(failRes("__WMC_GEMINI_RUNTIME__.ensureThinkingLevelOnly missing in MAIN world."));
  } catch (err) { return finishRes(failRes(err && err.message ? err.message : String(err))); }
}

function _armUnfocusedSleepBridgeInMainWorld(active = true) {
  const win = typeof window !== "undefined" ? window : null;
  const doc = typeof document !== "undefined" ? document : win?.document || null;
  const on = active !== false;
  if (win) {
    if (on) win.__WMC_GEMX_FORCE_SLEEP_BRIDGE__ = true;
    else delete win.__WMC_GEMX_FORCE_SLEEP_BRIDGE__;
  }
  try {
    if (on) doc?.documentElement?.setAttribute?.("data-wmc-gemx-force-sleep-bridge", "1");
    else doc?.documentElement?.removeAttribute?.("data-wmc-gemx-force-sleep-bridge");
  } catch (_) {}
  return {
    ok: true,
    armed: on,
    hidden: Boolean(doc?.hidden),
    hasFocus: typeof doc?.hasFocus === "function" ? Boolean(doc.hasFocus()) : null,
  };
}

/** Coordinates MAIN-world model+thinking picker sync and unconditional paused handoff seeding. */
export class TabPickerSeeder {
  static DEFAULT_PICKER_MUTEX_LEASE_MS = DEFAULT_PICKER_MUTEX_LEASE_MS;

  /** Returns the zero-closure MAIN-world model and thinking picker runner function. */
  static getMainWorldPickerRunner() {
    return _syncModelAndThinkingInMainWorld;
  }

  /** Returns the zero-closure MAIN-world unfocused sleep-bridge arming function. */
  static getMainWorldWakeBridgeRunner() {
    return _armUnfocusedSleepBridgeInMainWorld;
  }

  /** Pre-attaches CDP focus keep-awake (screencast off by default) and arms sleep bridge. */
  static async preWakeDiscoveryTab(tabId, opts = {}) {
    if (!tabId) {
      return { ok: false, tabId: null, keepAwakeResult: null, sleepBridgeArmed: false, scriptingArmed: false };
    }
    const chromeApi = opts.chromeApi || globalThis.chrome;
    const armSleepBridge = opts.armSleepBridge !== false;
    const enableScreencast = opts.enableScreencast === true;
    const explicitStart = opts.explicitStart !== undefined ? Boolean(opts.explicitStart) : true;
    const sprintId = String(opts.sprintId || "");
    const chatScope = String(opts.chatScope || "");
    const reason = String(opts.reason || "pre_discovery_wakeup");
    if (opts.registerHeartbeat && typeof opts.heartbeats?.register === "function") {
      opts.heartbeats.register(tabId, { sprintId, chatScope });
    }
    let keepAwakeResult = null;
    if (typeof opts.keepAwake?.acquire === "function") {
      keepAwakeResult = await Promise.resolve(
        opts.keepAwake.acquire(tabId, {
          chromeApi,
          reason,
          sprintId,
          explicitStart,
          armSleepBridge,
          enableScreencast,
        })
      ).catch(() => null);
    }
    if (typeof opts.waitCompleteFn === "function") {
      await opts.waitCompleteFn(tabId, chromeApi, opts.editorWaitMs);
    }
    const effScripting = opts.scriptingApi || chromeApi?.scripting || null;
    const shouldArmViaScripting = Boolean(
      armSleepBridge &&
        typeof effScripting?.executeScript === "function" &&
        (opts.armViaScripting === true ||
          Boolean(opts.scriptingApi) ||
          keepAwakeResult?.externalDebugger === true ||
          keepAwakeResult?.suppressed === true)
    );
    let scriptingArmed = false;
    if (shouldArmViaScripting) {
      const effChrome = { ...(chromeApi || {}), scripting: effScripting };
      const guard = _resolveIpcGuard({ ...opts, chromeApi: effChrome });
      const sleepBoot = GeminiPageRuntime.getMainWorldSleepBootstrap?.();
      if (typeof sleepBoot === "function") {
        const bootEx = await _execGuardedScript(
          guard,
          tabId,
          { target: { tabId }, world: "MAIN", func: sleepBoot },
          effChrome,
          opts.ipcTimeoutMs
        ).catch(() => ({ ok: false }));
        if (bootEx?.timedOut || bootEx?.hung || bootEx?.inFlight) {
          return {
            ok: false,
            tabId,
            keepAwakeResult,
            sleepBridgeArmed: Boolean(keepAwakeResult?.sleepBridgeArmed),
            scriptingArmed: false,
            timedOut: Boolean(bootEx.timedOut),
            hung: Boolean(bootEx.hung),
            reason: bootEx.reason || "ipc_timeout",
          };
        }
      }
      const armEx = await _execGuardedScript(
        guard,
        tabId,
        {
          target: { tabId },
          world: "MAIN",
          func: _armUnfocusedSleepBridgeInMainWorld,
          args: [true],
        },
        effChrome,
        opts.ipcTimeoutMs
      ).catch(() => ({ ok: false }));
      if (armEx?.timedOut || armEx?.hung || armEx?.inFlight) {
        return {
          ok: false,
          tabId,
          keepAwakeResult,
          sleepBridgeArmed: Boolean(keepAwakeResult?.sleepBridgeArmed),
          scriptingArmed: false,
          timedOut: Boolean(armEx.timedOut),
          hung: Boolean(armEx.hung),
          reason: armEx.reason || "ipc_timeout",
        };
      }
      const armRes = Array.isArray(armEx) ? armEx : armEx?.results;
      scriptingArmed = Boolean(armEx?.ok && (armRes?.[0]?.result?.armed ?? armRes));
    }
    return {
      ok: true,
      tabId,
      keepAwakeResult,
      sleepBridgeArmed: Boolean(keepAwakeResult?.sleepBridgeArmed || scriptingArmed),
      scriptingArmed,
    };
  }

  /** Normalizes leading Gemini version prefixes and hyphens into a canonical family label. */
  static normalizeModelPrefix(rawModel = "") {
    const cleaned = String(rawModel || "")
      .replace(/[-_]+/g, " ")
      .replace(/\b(?:gemini\s+)?(?:4(?:\.0)?|3\.5|3\.1|2\.5)\s+(?=(?:carbon|neon|argon|hydrogen|helium|flash|lite|auto)\b)/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    return cleaned ? cleaned.replace(/\b([a-z])/g, (m) => m.toUpperCase()) : "";
  }

  /** Normalizes MAIN-world model and thinking picker output without coercing unverified UI. */
  static normalizePickerResult(rawRes = {}) {
    const src = rawRes && typeof rawRes === "object" ? rawRes : {};
    const diag = src.diagnostics && typeof src.diagnostics === "object" ? src.diagnostics : {};
    const verified = Boolean(src.verified);
    const rawCode = String(src.statusCode || "").trim().toUpperCase();
    let statusCode = GemxConfig.PICKER_STATUS.VERIFIED;
    if (!verified) {
      if (VALID_STATUS_CODES.has(rawCode) && rawCode !== GemxConfig.PICKER_STATUS.VERIFIED) {
        statusCode = rawCode;
      } else if (src.quotaDowngraded === true) {
        statusCode = GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED;
      } else {
        statusCode = GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI;
      }
    }
    const quotaDowngraded = Boolean(
      !verified &&
        (statusCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED || src.quotaDowngraded === true)
    );
    const activeSummary = String(src.activeSummary || "");
    const pillText = String(src.pillText ?? diag.pillText ?? "").trim();
    const pillMounted = typeof src.pillMounted === "boolean"
      ? src.pillMounted
      : typeof diag.pillMounted === "boolean"
        ? diag.pillMounted
        : Boolean(pillText || (activeSummary && activeSummary !== "none detected"));
    const out = {
      verified,
      statusCode,
      quotaDowngraded,
      pageState: String(src.pageState || GemxConfig.PAGE_STATES.IDLE),
      activeSummary,
      pillText,
      pillMounted,
      menuFound: Boolean(src.menuFound ?? diag.menuFound ?? false),
      activeSlot: String(src.activeSlot ?? diag.activeSlot ?? "0"),
      logMsg: String(src.logMsg || src.error || ""),
    };
    if (src.resolvedModel) out.resolvedModel = String(src.resolvedModel);
    return out;
  }

  static _extractSeedRouting(seedState = null) {
    if (!seedState || typeof seedState !== "object") return {};
    const plan = seedState.plan && typeof seedState.plan === "object" ? seedState.plan : null;
    const batches = Array.isArray(plan?.batches) ? plan.batches : [];
    const curIdx = Number.isInteger(plan?.currentBatchIndex) ? plan.currentBatchIndex : 0;
    const activeBatch = batches[curIdx] || batches[0] || null;
    const seedMan = seedState.seedManifest && typeof seedState.seedManifest === "object" ? seedState.seedManifest : null;
    const isBatch = Boolean(activeBatch && !activeBatch.synthetic && String(activeBatch.id || "") !== "0");
    const isSeed = Boolean(!isBatch && (seedMan || seedState.seedPrompt || seedState.startSprintDiscovery || activeBatch?.synthetic));
    return {
      hasSeedState: Boolean(plan || seedMan || seedState.seedPrompt || seedState.handoffPrompt || seedState.kind || seedState.tier || seedState.model),
      isBatch,
      isSeed,
      kind: String(seedState.kind || activeBatch?.kind || plan?.kind || seedMan?.kind || "").trim().toLowerCase(),
      model: String(seedState.model || activeBatch?.model || plan?.model || seedMan?.model || "").trim(),
      tier: String(seedState.tier || activeBatch?.tier || plan?.tier || seedMan?.tier || "").trim(),
      gear: String(seedState.gear || activeBatch?.gear || plan?.gear || seedMan?.gear || "").trim(),
      repairStrikes: ModelTierExecutionHelper.countRepairStrikes(seedState),
      allowFamilySwitch: Boolean(
        seedState.allowFamilySwitch || activeBatch?.allowFamilySwitch || plan?.allowFamilySwitch || seedMan?.allowFamilySwitch
      ),
    };
  }

  /** Resolves explicit or Turn-1 Carbon Recon / 4-Neon default picker routing. */
  static resolvePickerRequest(msg = {}, seedState = null) {
    const src = msg && typeof msg === "object" ? msg : {};
    const effSeed = seedState || src.seedSprintState || src.seedDiscoveryState || null;
    const seed = TabPickerSeeder._extractSeedRouting(effSeed);
    const slash = typeof src.prompt === "string" ? ModelTierExecutionHelper.parseHomeRowHeader(src.prompt) : null;
    const explicitModel = String(src.model || src.targetModel || slash?.model || seed.model || "").trim();
    const explicitTier = ModelTierExecutionHelper.normalizeTier(src.tier || seed.tier || "");
    const rawGear = ModelTierExecutionHelper.normalizeGear(
      src.gear || src.targetLevel || (slash?.hasExplicitGear ? slash.gear : "") || seed.gear || "",
      ""
    );
    const rawTarget = String(src.target || "").trim().toLowerCase();
    const warmupTurn1 = rawTarget === "current" ? false : Boolean(src.warmupTurn1 === true || src.warmup_turn1 === true);
    const msgType = String(src.type || "").trim();
    const isFreshTab = Boolean(
      src.freshChat === true || src.freshTab === true || rawTarget === "new" || rawTarget === "window" ||
        msgType === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF || msgType === GemxConfig.MSG.LAUNCH_SEED_SPRINT ||
        msgType === GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW || seed.hasSeedState
    );
    const explicitKind = String(src.kind || seed.kind || "").trim().toLowerCase();
    const outKind = String(src.outboundKind || "").trim().toLowerCase();
    const role = String(src.role || "").trim().toLowerCase();
    const isBatch = Boolean(
      src.isBatch === true || src.isBatchStep === true || role === "batch" || seed.isBatch ||
        outKind === "batch_step" || outKind === "part_continue" || outKind === "missing_files"
    );
    const isBlueprint = Boolean(!isBatch && (src.isBlueprint === true || role === "blueprint" || outKind === "discovery_followup"));
    const isDiscoverySeed = Boolean(
      !isBatch && !isBlueprint && (src.isSeed === true || role === "seed" || role === "recon" ||
        src.start_sprint_discovery === true || src.startSprintDiscovery === true ||
        Boolean(src.seedDiscoveryState) || seed.isSeed || msgType === GemxConfig.MSG.LAUNCH_SEED_SPRINT)
    );
    const isSeed = Boolean(isBlueprint || isDiscoverySeed);
    const strikes = Math.max(ModelTierExecutionHelper.countRepairStrikes(src), Number(seed.repairStrikes) || 0);
    const strikeEsc = strikes >= ModelTierExecutionHelper.REPAIR_ESCALATION_STRIKES;
    const explicitNoneGear = rawGear === "NONE" && !explicitModel && !explicitTier && !strikeEsc;
    const allowFamilySwitch = Boolean(
      src.allowFamilySwitch === true || src.allow_family_switch === true ||
        slash?.model || explicitModel || seed.allowFamilySwitch || isFreshTab || isDiscoverySeed || isBlueprint || strikeEsc
    );
    const isImplOrCorpusRecon = !explicitKind || explicitKind === "impl" || explicitKind === "corpus";
    if (!explicitNoneGear && isDiscoverySeed && isImplOrCorpusRecon && !explicitModel && !explicitTier && (!rawGear || rawGear === "MED") && !strikeEsc) {
      return {
        model: ModelTierExecutionHelper.RECON_ROUTING.model,
        tier: ModelTierExecutionHelper.RECON_ROUTING.tier,
        gear: ModelTierExecutionHelper.RECON_ROUTING.gear,
        allowFamilySwitch: true,
        warmupTurn1,
        needsSync: true,
      };
    }
    const hasRoutineDefault = Boolean(
      !explicitNoneGear &&
        (explicitModel || explicitTier || explicitKind || isBatch || isSeed || seed.hasSeedState ||
          strikeEsc || (isFreshTab && rawGear && rawGear !== "NONE"))
    );
    if (hasRoutineDefault) {
      const effRole = role || (isBatch ? "batch" : isBlueprint ? "blueprint" : isDiscoverySeed ? "recon" : "seed");
      const effTier = explicitTier || (
        explicitModel
          ? ""
          : ModelTierExecutionHelper.resolveRoutineTier(
              { kind: explicitKind || "impl", role: effRole, isBatch, gear: rawGear, prompt: src.prompt },
              { isBatchStep: isBatch }
            )
      );
      const routed = ModelTierExecutionHelper.resolveBatchRouting(
        {
          model: explicitModel,
          tier: effTier,
          gear: rawGear,
          kind: explicitKind || "impl",
          role: effRole,
          isBatch,
          allowFamilySwitch,
          prompt: typeof src.prompt === "string" ? src.prompt : undefined,
        },
        { allowFamilySwitch, freshChat: isFreshTab, isBatchStep: isBatch, repairStrikes: strikes }
      );
      const gear = strikeEsc ? routed.gear : (rawGear || routed.gear || "NONE");
      return {
        model: routed.model || explicitModel,
        tier: routed.tier || effTier,
        gear,
        allowFamilySwitch: Boolean(allowFamilySwitch || routed.allowFamilySwitch),
        warmupTurn1,
        needsSync: Boolean(routed.model || explicitModel || ["XHIGH", "HIGH", "MED", "LOW"].includes(gear)),
      };
    }
    const gear = rawGear || "NONE";
    return { model: "", tier: "", gear, allowFamilySwitch: false, warmupTurn1, needsSync: ["XHIGH", "HIGH", "MED", "LOW"].includes(gear) };
  }

  /** Builds a normalized MAIN-world picker execution payload from a request message. */
  static buildPickerPayload(msg = {}, seedState = null) {
    const req = TabPickerSeeder.resolvePickerRequest(msg, seedState);
    const baseOpts = msg?.thinkingOpts && typeof msg.thinkingOpts === "object" ? msg.thinkingOpts : {};
    const opts = {
      ...baseOpts,
      ...(req.model ? { model: req.model } : {}),
      ...(req.tier ? { tier: req.tier } : {}),
      ...(req.allowFamilySwitch ? { allowFamilySwitch: true } : {}),
    };
    return {
      req,
      payload: {
        targetLevel: req.gear,
        ...(req.model ? { targetModel: req.model, model: req.model } : {}),
        ...(req.tier ? { tier: req.tier } : {}),
        ...(req.allowFamilySwitch ? { allowFamilySwitch: true } : {}),
        opts,
      },
    };
  }

  /** Resets the cross-tab FIFO picker mutex, default IPC guard, and verified tab cache. */
  static resetPickerMutex() {
    _pickerMutexTail = Promise.resolve();
    _pickerMutexActive = false;
    _pickerMutexPendingCount = 0;
    _verifiedTabPickerCache.clear();
    _defaultIpcGuard = new TabPaceIpcGuard();
    return { active: false, pending: 0 };
  }

  /** Synchronizes target model and thinking level in tabId via MAIN-world picker runtime. */
  static async syncTabPicker(tabId, msg = {}, scriptingApi = globalThis.chrome?.scripting, opts = {}) {
    const { req, payload } = TabPickerSeeder.buildPickerPayload(msg, opts.seedState || null);
    if (!req.needsSync) {
      return {
        req,
        result: TabPickerSeeder.normalizePickerResult({
          verified: true,
          statusCode: GemxConfig.PICKER_STATUS.VERIFIED,
          quotaDowngraded: false,
          pageState: GemxConfig.PAGE_STATES.IDLE,
        }),
      };
    }
    const cachedTab = tabId != null ? _verifiedTabPickerCache.get(tabId) || null : null;
    if (cachedTab && !msg?.forcePickerReselect && !payload.opts.cachedTabState) {
      payload.opts = { ...payload.opts, cachedTabState: cachedTab };
    }
    const execFn = typeof opts.executeInMainWorld === "function"
      ? opts.executeInMainWorld
      : GeminiPageRuntime.executeInMainWorld;
    const guard = _resolveIpcGuard(opts);
    const execOpts = {
      ipcBreaker: opts.ipcBreaker || opts.breaker || guard?.breaker || guard,
      chromeApi: opts.chromeApi || globalThis.chrome || null,
      keepAwake: opts.keepAwake || null,
      timeoutMs: opts.ipcTimeoutMs,
    };
    const leaseOpts = {
      leaseTimeoutMs: opts.leaseTimeoutMs ?? opts.pickerLeaseTimeoutMs,
      setTimeoutFn: opts.setTimeoutFn,
      clearTimeoutFn: opts.clearTimeoutFn,
    };
    const rawRes = await _runWithPickerMutex(
      () => execFn(tabId, _syncModelAndThinkingInMainWorld, payload, scriptingApi, execOpts),
      leaseOpts
    );
    const result = TabPickerSeeder.normalizePickerResult(rawRes);
    if (tabId != null) {
      if (result.verified) {
        _verifiedTabPickerCache.set(tabId, {
          model: result.resolvedModel || req.model || cachedTab?.model || "",
          gear: req.gear,
          pillText: result.pillText || result.activeSummary || "",
          activeSlot: result.activeSlot || "0",
          verifiedAtMs: Date.now(),
        });
      } else if (result.quotaDowngraded || result.statusCode === GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED) {
        _verifiedTabPickerCache.delete(tabId);
      }
    }
    return { req, result };
  }

  /** Merges resolved model, tier, gear, and allowFamilySwitch onto an outbound message. */
  static attachRoutingToMessage(msg = {}, routing = null) {
    const base = msg && typeof msg === "object" ? { ...msg } : {};
    if (!routing || typeof routing !== "object") return base;
    if (routing.gear) base.gear = String(routing.gear).trim().toUpperCase();
    if (routing.model) base.model = String(routing.model).trim();
    if (routing.tier) base.tier = String(routing.tier).trim().toLowerCase();
    if (routing.allowFamilySwitch === true || routing.allow_family_switch === true) {
      base.allowFamilySwitch = true;
    }
    return base;
  }

  /** Constructs a handoff sprint seed payload, forcing PAUSED and pendingOutbound on failure. */
  static buildHandoffSeedPayload(rawSeedSprintState, ctx = {}) {
    const base = rawSeedSprintState && typeof rawSeedSprintState === "object" ? { ...rawSeedSprintState } : {};
    const staged = Boolean(ctx.staged);
    const sent = Boolean(ctx.sent);
    const thinkRes = ctx.thinkRes || {};
    const pickerReq = ctx.pickerReq || {};
    const accountMismatch = Boolean(ctx.accountMismatch);
    const cleanErr = String(ctx.stageError || "").trim();
    const failed = Boolean(!sent && (cleanErr || !staged || accountMismatch || thinkRes.verified === false));
    const fileSpecs = Array.isArray(ctx.fileSpecs) ? ctx.fileSpecs.map((s) => ({ ...s })) : [];
    const prompt = String(ctx.prompt || base.seedPrompt || base.handoffPrompt || "");
    const effGear = String(pickerReq.gear || base.gear || "MED").trim().toUpperCase();
    const effModel = String(pickerReq.model || base.model || "").trim();
    const effTier = String(pickerReq.tier || base.tier || "").trim();
    const effSwitch = Boolean(pickerReq.allowFamilySwitch || base.allowFamilySwitch);
    const payload = {
      ...base,
      staged,
      sent,
      gear: effGear,
      ...(effModel ? { model: effModel } : {}),
      ...(effTier ? { tier: effTier } : {}),
      ...(effSwitch ? { allowFamilySwitch: true } : {}),
      accountMismatch,
      expectedEmail: ctx.expectedEmail || null,
      actualEmail: ctx.actualEmail || null,
      statusCode: ctx.statusCode || thinkRes.statusCode || GemxConfig.PICKER_STATUS.VERIFIED,
      pageState: ctx.pageState || thinkRes.pageState || GemxConfig.PAGE_STATES.IDLE,
      quotaDowngraded: Boolean(ctx.quotaDowngraded ?? thinkRes.quotaDowngraded),
      activeSummary: String(ctx.activeSummary ?? thinkRes.activeSummary ?? ""),
      logMsg: String(ctx.logMsg ?? thinkRes.logMsg ?? cleanErr),
      baseline: ctx.baseline || null,
    };
    if (failed) {
      const reason = cleanErr || payload.logMsg || "Handoff staging paused before send.";
      payload.status = "PAUSED";
      payload.stageError = reason;
      payload.lastError = reason;
      payload.pendingOutbound = {
        kind: base.pendingOutbound?.kind || (base.plan ? "batch" : "seed"),
        prompt,
        gear: effGear,
        ...(effModel ? { model: effModel } : {}),
        ...(effTier ? { tier: effTier } : {}),
        ...(effSwitch ? { allowFamilySwitch: true } : {}),
        fileSpecs,
        stageError: reason,
      };
    }
    return payload;
  }

  /** Unconditionally seeds a handoff tab with sprint state whenever rawSeedSprintState exists. */
  static async seedHandoffState(tabId, rawSeedSprintState, ctx = {}, seedFn = null) {
    if (!tabId || !rawSeedSprintState || typeof rawSeedSprintState !== "object") {
      return { seeded: false, payload: null };
    }
    const payload = TabPickerSeeder.buildHandoffSeedPayload(rawSeedSprintState, ctx);
    if (typeof seedFn !== "function") return { seeded: false, payload };
    try {
      await seedFn(tabId, payload);
      return { seeded: true, payload };
    } catch (err) {
      return { seeded: false, payload, error: err && err.message ? err.message : String(err) };
    }
  }
}
