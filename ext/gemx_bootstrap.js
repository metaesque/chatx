/**
 * ES6 In-Tab Bootstrapper for gemx on https://gemini.google.com/*.
 * Wires HodoBridgeClient, PromptAttachmentInjector, GemxHudView, hidden-tab
 * CustomEvent sleep bridging, MV3 sprint heartbeat ticks, optional stream
 * semaphore coordination (disabled by default), and global hotkeys.
 */

import { PromptAttachmentGuard } from "../lib/javascript/mxy/core/chromex/PromptAttachmentGuard.js";
import { PromptCatalog } from "../lib/javascript/mxy/core/prompts/PromptCatalog.js";
import { ComposerEnterKeyGuard } from "../lib/javascript/mxy/chatx/ComposerEnterKeyGuard.js";
import { GemxConfig } from "../lib/javascript/mxy/chatx/GemxConfig.js";
import { GemxRouteGate } from "../lib/javascript/mxy/chatx/GemxRouteGate.js";
import { HodoBridgeClient } from "../lib/javascript/mxy/chatx/HodoBridgeClient.js";
import { IdleTabDomPollGuard } from "../lib/javascript/mxy/chatx/IdleTabDomPollGuard.js";
import { InteractivePickerFailOpenPolicy } from "../lib/javascript/mxy/chatx/InteractivePickerFailOpenPolicy.js";
import { PreSendThinkingGuard } from "../lib/javascript/mxy/chatx/PreSendThinkingGuard.js";
import { PromptAttachmentInjector } from "../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";
import { QuotaHudPillController } from "../lib/javascript/mxy/chatx/QuotaHudPillController.js";
import { SprintTitlePin } from "../lib/javascript/mxy/chatx/SprintTitlePin.js";
import { GemxHudView } from "../lib/javascript/mxy/chatx/GemxHudView.js";

const MAX_SNIFF_HASH_BYTES = 32 * 1024 * 1024;
const MIN_BRIDGED_SLEEP_MS = 5;
const TEXT_LIKE_SNIFF_RE =
  /\.(?:md|markdown|txt|text|py|js|mjs|cjs|ts|tsx|jsx|json|html|css|dot|ics|csv|yml|yaml|toml|sh|sql|xml)$/i;

/** Sends an MV3 runtime message, resolving cleanly on invalidated context. */
export function sendRuntimeMessage(payload) {
  const rt = globalThis.chrome?.runtime, isInv = (m) => /Extension context invalidated/i.test(String(m || ""));
  if (typeof rt?.sendMessage !== "function") return Promise.reject(new Error("chrome.runtime.sendMessage unavailable."));
  return new Promise((resolve, reject) => {
    try {
      rt.sendMessage(payload, (resp) => {
        const err = globalThis.chrome?.runtime?.lastError;
        if (!err) resolve(resp);
        else if (isInv(err.message)) resolve({ ok: false, contextInvalidated: true });
        else reject(new Error(err.message || "Extension message error"));
      });
    } catch (e) { isInv(e?.message || e) ? resolve({ ok: false, contextInvalidated: true }) : reject(e); }
  });
}

/** Computes a 12-character lowercase hex SHA-256 prefix for uint8Bytes via WebCrypto. */
export async function computeSha12Hex(uint8Bytes, subtleApi = globalThis.crypto?.subtle) {
  if (typeof subtleApi?.digest !== "function" || !uint8Bytes) return null;
  const digestArr = new Uint8Array(await subtleApi.digest("SHA-256", uint8Bytes));
  return Array.from(digestArr.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Inspects a browser File object to extract LF-normalized sha256_12 and # METACLAW manifest rows. */
export async function inspectBrowserFileForKv(fileObj, subtleApi = globalThis.crypto?.subtle) {
  if (!fileObj || !fileObj.name) return null;
  const rawName = String(fileObj.name), sizeBytes = Number.isFinite(fileObj.size) ? fileObj.size : 0;
  const lower = rawName.toLowerCase();
  const isTextLike = TEXT_LIKE_SNIFF_RE.test(lower) || lower === "makefile" || lower === "dockerfile" || lower.startsWith(".");
  let sha256_12 = null, manifestEntries = null;
  if (sizeBytes > 0 && sizeBytes <= MAX_SNIFF_HASH_BYTES && typeof fileObj.arrayBuffer === "function") {
    try {
      const rawBuf = await fileObj.arrayBuffer();
      if (isTextLike && typeof TextDecoder === "function" && typeof TextEncoder === "function") {
        const decoded = new TextDecoder("utf-8", { fatal: false }).decode(rawBuf).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        sha256_12 = await computeSha12Hex(new TextEncoder().encode(decoded), subtleApi);
        if (decoded.trimStart().startsWith("# METACLAW ")) {
          const parsed = HodoBridgeClient.parseBundleManifestEntries(decoded);
          if (parsed.length > 0) manifestEntries = parsed;
        }
      } else {
        sha256_12 = await computeSha12Hex(new Uint8Array(rawBuf), subtleApi);
      }
    } catch (_) {}
  }
  return {
    name: rawName, uploadName: rawName, bytes: sizeBytes,
    mtime: fileObj.lastModified ? fileObj.lastModified / 1000 : Date.now() / 1000,
    sha256_12, manifestEntries, isActualUpload: true,
  };
}

/** Bridges MAIN-world hidden-tab sleep requests (>= 5ms) via DOM CustomEvent to GEMX_SLEEP_MS. */
export function installMainWorldSleepBridge({
  doc = globalThis.document,
  win = globalThis.window,
  runtimeMessenger = sendRuntimeMessage,
  onInvalidated = null,
  setTimeoutFn = null,
} = {}) {
  const rootEl = doc?.documentElement || null;
  rootEl?.setAttribute?.("data-wmc-gemx-sleep-bridge", "1");
  const target = typeof win?.addEventListener === "function" ? win : doc;
  if (typeof target?.addEventListener !== "function") return { dispose() {}, isDisposed: () => true };

  const inFlightIds = new Set();
  const isInvalidatedErr = (err) => /extension context invalidated|context invalidated/i.test(String(err?.message || err || ""));
  const fallbackSleep = (ms) => new Promise((resolve) => {
    if (typeof setTimeoutFn === "function") { setTimeoutFn(resolve, ms); return; }
    if (typeof win?.setTimeout === "function") { Reflect.apply(win.setTimeout, win, [resolve, ms]); return; }
    Reflect.apply(globalThis.setTimeout, globalThis, [resolve, ms]);
  });
  let disposed = false;
  const teardown = (notifyInvalidated = false) => {
    if (disposed) return false;
    disposed = true;
    target.removeEventListener?.("wmc:gemx-sleep-req", onSleepReq);
    rootEl?.removeAttribute?.("data-wmc-gemx-sleep-bridge");
    if (notifyInvalidated && typeof onInvalidated === "function") {
      try { onInvalidated(); } catch (_) {}
    }
    return true;
  };
  const onSleepReq = (ev) => {
    if (disposed) return;
    let parsed = ev?.detail && typeof ev.detail === "object" ? ev.detail : null;
    if (!parsed && typeof ev?.detail === "string") { try { parsed = JSON.parse(ev.detail); } catch (_) {} }
    if (!parsed && typeof rootEl?.getAttribute === "function") {
      const attrRaw = rootEl.getAttribute("data-wmc-sleep-req") || "";
      if (attrRaw) { try { parsed = JSON.parse(attrRaw); } catch (_) {} }
    }
    const reqId = parsed?.reqId ? String(parsed.reqId) : "";
    if (!reqId || inFlightIds.has(reqId)) return;
    inFlightIds.add(reqId);
    const ms = Math.max(MIN_BRIDGED_SLEEP_MS, Number(parsed.ms) || MIN_BRIDGED_SLEEP_MS);
    let invalidated = false;
    Promise.resolve()
      .then(() => runtimeMessenger({ type: GemxConfig.MSG.SLEEP_MS, ms }))
      .then((res) => {
        if (res?.contextInvalidated === true) {
          invalidated = true;
          teardown(true);
          return fallbackSleep(ms);
        }
        return res;
      })
      .catch((err) => {
        if (isInvalidatedErr(err)) { invalidated = true; teardown(true); }
        return fallbackSleep(ms);
      })
      .finally(() => {
        inFlightIds.delete(reqId);
        try { rootEl?.setAttribute?.("data-wmc-sleep-done", reqId); } catch (_) {}
        const dispatchTarget = typeof doc?.dispatchEvent === "function" ? doc : target;
        const EvtCtor = win?.CustomEvent || (typeof CustomEvent === "function" ? CustomEvent : null);
        if (typeof EvtCtor === "function" && typeof dispatchTarget?.dispatchEvent === "function") {
          const detail = invalidated ? { reqId, contextInvalidated: true } : { reqId };
          dispatchTarget.dispatchEvent(new EvtCtor("wmc:gemx-sleep-done", { bubbles: true, detail: JSON.stringify(detail) }));
        }
      });
  };

  target.addEventListener("wmc:gemx-sleep-req", onSleepReq);
  return { dispose: () => teardown(false), isDisposed: () => disposed };
}

function installManualUploadSniffer(doc, injector, hud) {
  if (typeof doc?.addEventListener !== "function") return;
  const ingestFileList = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => f && f.name);
    if (files.length === 0) return;
    for (let idx = 0; idx < files.length; idx++) {
      const meta = await inspectBrowserFileForKv(files[idx]);
      if (meta) {
        injector.recordUploadedFile({
          ...meta,
          workspaceFiles: hud.workspaceFiles,
          allowDuplicateImmediate: idx > 0,
        });
      }
    }
    hud.refreshFromDom();
  };

  doc.addEventListener("change", (evt) => {
    const t = evt?.isTrusted !== false ? evt?.target : null;
    if (t?.tagName === "INPUT" && String(t.type || "").toLowerCase() === "file" && t.files?.length > 0) {
      ingestFileList(t.files).catch(() => {});
    }
  }, true);
  doc.addEventListener("drop", (evt) => {
    if (evt?.isTrusted !== false && evt?.dataTransfer?.files?.length > 0) {
      ingestFileList(evt.dataTransfer.files).catch(() => {});
    }
  }, true);
  doc.addEventListener("paste", (evt) => {
    if (evt?.isTrusted !== false && evt?.clipboardData?.files?.length > 0) {
      ingestFileList(evt.clipboardData.files).catch(() => {});
    }
  }, true);
}

function readComposerPromptText(doc) {
  return PreSendThinkingGuard.readComposerPromptText(doc);
}

async function runFallbackUiSnapshot(hud, runtimeMessenger) {
  if (typeof hud?.triggerUiSnapshot === "function") return await hud.triggerUiSnapshot();
  const snapRes = await runtimeMessenger({ type: GemxConfig.MSG.CAPTURE_UI_SNAPSHOT, reason: "hotkey_snap_ui" });
  if (!snapRes?.ok || !snapRes.snapshot) {
    throw new Error(snapRes?.error || "Failed to capture UI snapshot.");
  }
  if (typeof hud?.bridge?.saveUiSnapshot === "function") {
    const saved = await hud.bridge.saveUiSnapshot(snapRes.snapshot, { reason: "hotkey_snap_ui" });
    if (saved?.ok) {
      hud.showNotice?.(`📸 Saved UI snapshot -> ${saved.data?.rel_path || "tasks/data/ui_snapshots/"}`, false);
    }
    return saved;
  }
  return snapRes;
}

async function runFallbackReportIssue(hud, runtimeMessenger) {
  if (typeof hud?.triggerReportIssue === "function") return await hud.triggerReportIssue();
  const diag = await runtimeMessenger({ type: GemxConfig.MSG.CAPTURE_ISSUE_DIAGNOSTICS, reason: "hotkey_report_issue" });
  if (!diag?.ok) throw new Error(diag?.error || "Failed to collect issue diagnostics.");
  if (typeof hud?.bridge?.reportIssue === "function") {
    const saved = await hud.bridge.reportIssue({
      note: "Captured via Alt+Shift+B hotkey",
      source: "gemx-hotkey",
      pageState: diag.pageState || "IDLE",
      uiSnapshot: diag.uiSnapshot || null,
      flightEvents: diag.flightEvents || [],
    });
    if (saved?.ok) {
      hud.showNotice?.("🧾 Recorded diagnostic issue bundle (attach via @issue:latest).", false);
    }
    return saved;
  }
  return diag;
}

/** Installs pre-send gear sync, sprint promotion, stream queue, & hotkeys. */
export function installPreSendThinkingGuard({
  doc = globalThis.document,
  win = globalThis.window,
  hud,
  attachmentGuard = null,
  enterKeyGuard = null,
  runtimeMessenger = sendRuntimeMessage,
  enableStreamSemaphore = GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE,
} = {}) {
  return PreSendThinkingGuard.install({
    doc,
    win,
    hud,
    attachmentGuard,
    enterKeyGuard,
    runtimeMessenger,
    enableStreamSemaphore,
    onReportIssue: () => runFallbackReportIssue(hud, runtimeMessenger),
    onUiSnapshot: () => runFallbackUiSnapshot(hud, runtimeMessenger),
    evaluateBootstrapGuardFailure:
      InteractivePickerFailOpenPolicy.evaluateBootstrapGuardFailure,
  });
}

/** Routes a background GEMX_SHOW_NOTICE payload into GemxHudView.showNotice and clears fallback banners. */
export function handleRuntimeShowNoticeMessage(msg, hud, doc = globalThis.document) {
  const noticeType = (GemxConfig.MSG && GemxConfig.MSG.SHOW_NOTICE) || "GEMX_SHOW_NOTICE";
  if (!msg || (msg.type !== "GEMX_SHOW_NOTICE" && msg.type !== noticeType)) return { ok: false, handled: false };
  if (!hud || typeof hud.showNotice !== "function") return { ok: false, handled: true, error: "HUD unavailable." };
  const fb = doc?.getElementById ? doc.getElementById("wmc-gemx-stage-error-banner") : null;
  if (fb && typeof fb.remove === "function") fb.remove();
  const text = String(msg.message || msg.error || "GemX stage notice").trim();
  hud.showNotice(text, msg.isError !== false);
  return { ok: true, handled: true };
}

function _bindBootstrapRuntimeMessages(hud, injector, onVerifiedEffort) {
  if (!globalThis.chrome?.runtime?.onMessage) return;
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;
    const noticeRes = handleRuntimeShowNoticeMessage(msg, hud, document);
    if (noticeRes.handled) {
      sendResponse({ ok: noticeRes.ok, error: noticeRes.error || "" });
      return false;
    }
    if (msg.type === GemxConfig.MSG.SPRINT_HEARTBEAT_TICK) {
      Promise.resolve()
        .then(async () => {
          hud.sprintController?._syncHeartbeatRegistration();
          if (typeof hud.onSprintHeartbeatTick === "function") await hud.onSprintHeartbeatTick(msg);
          else if (typeof hud.sprintController?.onHeartbeatTick === "function") await hud.sprintController.onHeartbeatTick(msg);
          else hud.refreshFromDom?.();
        })
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === GemxConfig.MSG.SEED_UPLOAD_RECORDS) {
      const specs = Array.isArray(msg.fileSpecs) ? msg.fileSpecs : [];
      hud.compactionGuard?.ingestFileSpecs?.(specs);
      specs.forEach((spec, idx) => {
        injector.recordUploadedFile({
          ...spec,
          uploadName: spec.uploadName || spec.name,
          workspaceFiles: hud.workspaceFiles,
          isActualUpload: true,
          allowDuplicateImmediate: idx > 0,
        });
      });
      if (Number.isFinite(msg.chainCount) && hud.attachController) hud.attachController.setChainCount(msg.chainCount);
      hud.refreshFromDom();
      sendResponse({ ok: true, seeded: specs.length });
      return false;
    }
    if (msg.type === GemxConfig.MSG.SEED_SPRINT_STATE || msg.type === GemxConfig.MSG.SEED_SPRINT_DISCOVERY) {
      const seedState = msg.seedSprintState || msg.seedDiscoveryState || {};
      const seededGear = seedState.nextGear || seedState.gear || seedState.seedManifest?.gear || "";
      if (seedState.sent && seededGear) onVerifiedEffort(seededGear);
      const isSeedLaunch = Boolean(!seedState.plan && (seedState.seedManifest || seedState.seed || seedState.payload));
      const applySeedPromise =
        typeof hud.seedSprintState === "function"
          ? hud.seedSprintState(seedState)
          : hud.sprintController
          ? (isSeedLaunch && typeof hud.sprintController.seedDiscoveryFromLaunch === "function"
              ? hud.sprintController.seedDiscoveryFromLaunch(seedState)
              : hud.sprintController.seedStateFromHandoff(seedState)
            ).then((res) => {
              if (!seedState.sent && seedState.accountMismatch) {
                hud.showNotice?.(
                  `⚠️ Account mismatch (expected ${seedState.expectedEmail}, found ${seedState.actualEmail}): sprint staged unsent.`,
                  true
                );
              }
              hud.refreshFromDom();
              return res;
            })
          : Promise.reject(new Error("SprintController not initialized on HUD."));
      applySeedPromise
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    return false;
  });
}

function _startBootstrapObserversAndPolls(hud, thinkingGuard, getArchiveController) {
  const titlePin = new SprintTitlePin({
    doc: document,
    win: window,
    runtimeMessenger: hud?.runtimeMessenger || sendRuntimeMessage,
  });
  return IdleTabDomPollGuard.installBootstrapPolls({
    doc: document,
    win: window,
    hud,
    thinkingGuard,
    getArchiveController,
    titlePin,
    sendRuntimeMessage,
  });
}

/** Binds idempotent pagehide and invalidation disposal for bootstrap hooks. */
export function bindBootstrapLifecycleTeardown({ win = globalThis.window } = {}) {
  let disposed = false;
  const cleanups = [];
  const dispose = () => {
    if (disposed) return false;
    disposed = true;
    try { win?.removeEventListener?.("pagehide", onPageHide); } catch (_) {}
    for (const fn of cleanups.splice(0)) {
      try { fn(); } catch (_) {}
    }
    return true;
  };
  const onPageHide = () => { dispose(); };
  win?.addEventListener?.("pagehide", onPageHide, { once: true });
  return {
    add(fn) {
      if (typeof fn !== "function") return;
      if (disposed) { try { fn(); } catch (_) {} return; }
      cleanups.push(fn);
    },
    dispose,
    isDisposed: () => disposed,
  };
}

function _bindBootstrapStorageAndSprint(hud, thinkingGuard, getArchiveController, onVerifiedEffort) {
  const syncSavedStreamSetting = (settingsObj) => {
    const enabled =
      settingsObj?.enableStreamSemaphore !== undefined
        ? Boolean(settingsObj.enableStreamSemaphore)
        : Boolean(GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE);
    thinkingGuard?.setStreamSemaphoreEnabled?.(enabled);
    if (hud.sprintController) hud.sprintController.enableStreamSemaphore = enabled;
    sendRuntimeMessage({ type: GemxConfig.MSG_SET_STREAM_SEMAPHORE, enabled }).catch(() => {});
  };
  if (globalThis.chrome?.storage?.local) {
    try {
      chrome.storage.local.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
        syncSavedStreamSetting(items?.[GemxConfig.STORAGE_KEY_SETTINGS]);
      });
      chrome.storage.onChanged?.addListener?.((changes, area) => {
        if (area === "local" && changes?.[GemxConfig.STORAGE_KEY_SETTINGS]) {
          syncSavedStreamSetting(changes[GemxConfig.STORAGE_KEY_SETTINGS].newValue);
        }
        if (area === "local" && changes?.[GemxConfig.ARCHIVE.STORAGE_KEY]) {
          getArchiveController()?.loadPersistentSetting?.().catch(() => {});
        }
      });
    } catch (_) {}
  }
  if (hud.sprintController) {
    hud.sprintController.onVerifiedEffort = onVerifiedEffort;
    if (typeof chrome?.runtime?.connect === "function") {
      hud.sprintController.keepaliveConnector = (info) => chrome.runtime.connect(info);
      hud.sprintController._syncHeartbeatRegistration();
    }
  }
}

function _mountBootstrapQuotaPill(hud, getLiveChatScope) {
  const quotaPill = new QuotaHudPillController({
    doc: document, win: window, runtimeMessenger: sendRuntimeMessage,
    getPathScope: getLiveChatScope, onNotify: (m, err) => hud.showNotice(m, err),
  });
  quotaPill.mount(hud.els?.rail || hud.railEl, { shadowRoot: hud.shadow, beforeEl: hud.els?.turnLbl || hud.els?.btnTop || null });
  hud.quotaPillController = quotaPill;
  quotaPill.loadInitialSnapshot().catch(() => {});
  return quotaPill;
}

/** Preloads MV3 PromptCatalog from extension assets with hodo-serve /prompts fallback. */
export async function preloadGemxPrompts(opts = {}) {
  if (opts.useNodeSync !== false && globalThis.process?.versions?.node && !opts.chromeApi && !opts.fetchFn && !opts.url) {
    try { return PromptCatalog.getCatalog(); } catch (_) {}
  }
  try { return await PromptCatalog.preload(opts); } catch (_) {}
  try {
    const res = await opts.bridge?.getPrompts?.();
    if (res?.ok && res.data?.prompts) return PromptCatalog.setCatalog(res.data);
  } catch (_) {}
  return null;
}

/** Boots GemX HUD, Quick-Seed, Archive controls, quota pill, and guards. */
export async function bootGemxInPage() {
  const routePath = window.location?.pathname || "/app";
  if (!GemxRouteGate.isChatRoute(routePath)) {
    await GemxRouteGate.handleNonChatRoute({ doc: document, win: window, routePath, runtimeMessenger: sendRuntimeMessage });
    return null;
  }
  const getLiveChatScope = () => window.location?.pathname || "/app";
  const lifecycle = bindBootstrapLifecycleTeardown({ win: window });
  const bridge = new HodoBridgeClient({ baseUrl: GemxConfig.BRIDGE.DEFAULT_URL, runtimeMessenger: sendRuntimeMessage, getChatScope: getLiveChatScope });
  const sleepBridge = installMainWorldSleepBridge({
    doc: document, win: window, runtimeMessenger: sendRuntimeMessage, onInvalidated: lifecycle.dispose,
  });
  lifecycle.add(() => sleepBridge.dispose());
  let senderTabId = null;
  try {
    const tabCtx = await sendRuntimeMessage({ type: GemxConfig.MSG.GET_SENDER_TAB_CONTEXT });
    if (tabCtx?.ok && tabCtx.tabId !== null && tabCtx.tabId !== undefined) {
      senderTabId = tabCtx.tabId;
      bridge.setSessionContext({ tabId: tabCtx.tabId, sessionId: tabCtx.sessionId || `gemx:${tabCtx.tabId}`, getChatScope: getLiveChatScope });
    }
  } catch (_) {}
  await preloadGemxPrompts({ bridge });
  const uploadedRegistry = new Map();
  const injector = new PromptAttachmentInjector({ bridge, runtimeMessenger: sendRuntimeMessage, uploadedRegistry, getPathScope: getLiveChatScope });
  const attachmentGuard = new PromptAttachmentGuard({ doc: document, win: window, uploadedRegistry, getPathScope: getLiveChatScope });
  const enterKeyGuard = new ComposerEnterKeyGuard({ doc: document, win: window, attachmentGuard }).install();
  lifecycle.add(() => attachmentGuard.uninstall?.());
  lifecycle.add(() => enterKeyGuard.uninstall?.());
  let thinkingGuard = null;
  const onVerifiedEffort = (gear) => thinkingGuard?.setVerifiedEffort?.(gear);
  const hud = new GemxHudView({
    doc: document, win: window, bridge, injector, attachmentGuard, runtimeMessenger: sendRuntimeMessage, onVerifiedEffort, tabId: senderTabId,
  });
  hud.enterKeyGuard = enterKeyGuard;
  if (!hud.mount()) { lifecycle.dispose(); return null; }
  hud._disposeBootstrap = lifecycle.dispose;
  _mountBootstrapQuotaPill(hud, getLiveChatScope);
  try {
    const { SeedHudRenderer } = await import("../lib/javascript/mxy/chatx/SeedHudRenderer.js");
    hud.mountSeedControls(new SeedHudRenderer({
      doc: document, bridge, injector, runtimeMessenger: hud.runtimeMessenger || sendRuntimeMessage, onNotify: (m, err) => hud.showNotice(m, err),
    }));
  } catch (_) { hud.mountSeedControls(); }
  let archiveController = null;
  try {
    const { ArchiveHudController } = await import("../lib/javascript/mxy/chatx/ArchiveHudController.js");
    archiveController = new ArchiveHudController({ doc: document, win: window, hud, bridge });
    archiveController.mountRailControls(hud.els?.rail || hud.railEl, hud.els?.btnToc || null);
    archiveController.loadPersistentSetting().catch(() => {});
    hud.archiveController = archiveController;
  } catch (_) {}
  thinkingGuard = installPreSendThinkingGuard({
    doc: document, win: window, hud, attachmentGuard, enterKeyGuard, runtimeMessenger: sendRuntimeMessage, enableStreamSemaphore: false,
  });
  _bindBootstrapStorageAndSprint(hud, thinkingGuard, () => archiveController, onVerifiedEffort);
  _bindBootstrapRuntimeMessages(hud, injector, onVerifiedEffort);
  installManualUploadSniffer(document, injector, hud);
  await hud.pollBridgeStatus(true);
  hud.refreshFromDom();
  const pollHooks = _startBootstrapObserversAndPolls(hud, thinkingGuard, () => archiveController);
  lifecycle.add(() => pollHooks?.dispose?.());
  return hud;
}

if (typeof document !== "undefined" && document && document.body) {
  bootGemxInPage().catch((err) => {
    console.error("[gemx] Bootstrap error:", err);
  });
}
