/**
 * MV3 Service-Worker southbound composer queue poller, tab tracker, and focus router.
 */

import { ChatAliasHelper } from "./ChatAliasHelper.js";
import { GemxConfig } from "./GemxConfig.js";
import { InteractivePickerFailOpenPolicy } from "./InteractivePickerFailOpenPolicy.js";
import { RelayAttachMapper } from "./RelayAttachMapper.js";
import { SprintCorpusWaveHydrator } from "./SprintCorpusWaveHydrator.js";
import { SprintTabKeepAwake } from "./SprintTabKeepAwake.js";

const GEMINI_ORIGIN_RE = /^https:\/\/gemini\.google\.com(\/|$)/i;

/** Polls hodo-serve every 1,500ms to stage or send queued composer items and post receipts. */
export class BackgroundComposerRelay {
  static DEFAULT_POLL_INTERVAL_MS = 1500;

  /** Initializes Chrome API handles, bridge client, callbacks, and poller. */
  constructor(opts = {}) {
    this.chromeApi = opts.chromeApi || globalThis.chrome || null;
    this.bridgeClient = opts.bridgeClient || null;
    this.storage = opts.storage !== undefined ? opts.storage : null;
    this.pollIntervalMs = Math.max(
      100,
      Number(opts.pollIntervalMs) || BackgroundComposerRelay.DEFAULT_POLL_INTERVAL_MS
    );
    this.maxClaimedLedger = Math.max(16, Number(opts.maxClaimedLedger) || 256);
    this.stageAndSendFn = typeof opts.stageAndSendFn === "function" ? opts.stageAndSendFn : null;
    this.executeAttachFn = typeof opts.executeAttachFn === "function" ? opts.executeAttachFn : null;
    this.executeSprintHandoffFn =
      typeof opts.executeSprintHandoffFn === "function" ? opts.executeSprintHandoffFn : null;
    this.seedUploadRecordsFn =
      typeof opts.seedUploadRecordsFn === "function" ? opts.seedUploadRecordsFn : null;
    this.notifyStageErrorFn =
      typeof opts.notifyStageErrorFn === "function"
        ? opts.notifyStageErrorFn
        : (tabId, errText, notifyOpts) =>
            SprintTabKeepAwake.notifyStageErrorInTab(tabId, errText, notifyOpts);
    this.setIntervalFn =
      typeof opts.setIntervalFn === "function"
        ? opts.setIntervalFn
        : (fn, ms) => setInterval(fn, ms);
    this.clearIntervalFn =
      typeof opts.clearIntervalFn === "function"
        ? opts.clearIntervalFn
        : (id) => clearInterval(id);
    this.lastFocusedGeminiTabId =
      Number.isInteger(opts.lastFocusedGeminiTabId) ? opts.lastFocusedGeminiTabId : null;
    this._timerId = null;
    this._pollInFlight = false;
    this._listenersBound = false;
    this._tabsDirty = false;
    this._claimedDeliveries = new Map();
    this._inFlightItemIds = new Set();
    this._tabTelemetry = new Map();
  }

  /** Returns true when urlStr belongs to https://gemini.google.com. */
  static isGeminiUrl(urlStr = "") {
    return GEMINI_ORIGIN_RE.test(String(urlStr || "").trim());
  }

  /** Extracts the normalized pathname chat scope from a Gemini tab URL. */
  static extractChatScope(urlStr = "") {
    const raw = String(urlStr || "").trim();
    if (!raw) return "/app";
    try {
      const parsed = new URL(raw, "https://gemini.google.com");
      return parsed.pathname || "/app";
    } catch (_) {
      return "/app";
    }
  }

  /** Binds MV3 tab activation, URL update, removal, and window focus listeners idempotently. */
  bindChromeApi(chromeApi = globalThis.chrome) {
    if (chromeApi) this.chromeApi = chromeApi;
    if (this._listenersBound || !this.chromeApi) return this;
    this._listenersBound = true;
    this._tabsDirty = true;

    if (typeof this.chromeApi.tabs?.onActivated?.addListener === "function") {
      this.chromeApi.tabs.onActivated.addListener((activeInfo) => {
        const tid = activeInfo?.tabId;
        if (!Number.isInteger(tid) || typeof this.chromeApi.tabs?.get !== "function") return;
        Promise.resolve(this.chromeApi.tabs.get(tid))
          .then((tab) => {
            if (tab && BackgroundComposerRelay.isGeminiUrl(tab.url || tab.pendingUrl || "")) {
              this.lastFocusedGeminiTabId = tid;
              this._tabsDirty = true;
            }
          })
          .catch(() => {});
      });
    }

    if (typeof this.chromeApi.tabs?.onUpdated?.addListener === "function") {
      this.chromeApi.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
        const url = changeInfo?.url || tab?.url || "";
        if (BackgroundComposerRelay.isGeminiUrl(url)) {
          if (tab?.active) this.lastFocusedGeminiTabId = tabId;
          if (changeInfo?.url || changeInfo?.title || changeInfo?.status === "complete") {
            this._tabsDirty = true;
          }
          if (changeInfo?.url || changeInfo?.status === "complete") {
            this._maybeAutoBindAlias(tabId, url).catch(() => {});
          }
        }
      });
    }

    if (typeof this.chromeApi.tabs?.onRemoved?.addListener === "function") {
      this.chromeApi.tabs.onRemoved.addListener((closedTabId) => {
        this._tabTelemetry.delete(closedTabId);
        if (this.lastFocusedGeminiTabId === closedTabId) {
          this.lastFocusedGeminiTabId = null;
        }
        this._tabsDirty = true;
      });
    }

    if (typeof this.chromeApi.windows?.onFocusChanged?.addListener === "function") {
      this.chromeApi.windows.onFocusChanged.addListener((windowId) => {
        if (!Number.isInteger(windowId) || windowId < 0) return;
        if (typeof this.chromeApi.tabs?.query !== "function") return;
        Promise.resolve(this.chromeApi.tabs.query({ active: true, windowId }))
          .then((tabs) => {
            const hit = Array.isArray(tabs)
              ? tabs.find((t) => BackgroundComposerRelay.isGeminiUrl(t?.url || ""))
              : null;
            if (hit && Number.isInteger(hit.id)) {
              this.lastFocusedGeminiTabId = hit.id;
              this._tabsDirty = true;
            }
          })
          .catch(() => {});
      });
    }

    const onMsg = this.chromeApi.runtime?.onMessage;
    if (typeof onMsg?.addListener === "function" && !onMsg._gemxTelemetryWrapped) {
      const origAdd = onMsg.addListener.bind(onMsg);
      const wrappedAdd = (fn) =>
        origAdd((msg, sender, sendResponse) => {
          if (msg?.type === "GEMX_TAB_TELEMETRY_HEARTBEAT") {
            return this.handleRuntimeMessage(msg, sender, sendResponse);
          }
          return typeof fn === "function" ? fn(msg, sender, sendResponse) : undefined;
        });
      try {
        onMsg._gemxTelemetryWrapped = true;
        onMsg.addListener = wrappedAdd;
      } catch (_) {
        origAdd((msg, sender, sendResponse) =>
          this.handleRuntimeMessage(msg, sender, sendResponse)
        );
      }
    }
    return this;
  }

  /** Records an observed active Gemini tab ID from content-script or tab events. */
  recordTabActivity(tabId, urlStr = "", isActive = true) {
    const numId = Number(tabId);
    if (!Number.isInteger(numId) || numId <= 0) return this.lastFocusedGeminiTabId;
    if (urlStr && !BackgroundComposerRelay.isGeminiUrl(urlStr)) return this.lastFocusedGeminiTabId;
    if (isActive || this.lastFocusedGeminiTabId === null) {
      this.lastFocusedGeminiTabId = numId;
    }
    this._tabsDirty = true;
    return this.lastFocusedGeminiTabId;
  }

  /** Caches per-tab title, sprint, and JS-heap heartbeat metadata for sync_tabs. */
  recordTabTelemetry(tabId, telemetry = {}) {
    const numId = Number(tabId);
    if (!Number.isInteger(numId) || numId <= 0 || !telemetry || typeof telemetry !== "object") {
      return null;
    }
    const prev = this._tabTelemetry.get(numId) || {};
    const next = {
      ...prev,
      ...(telemetry.title ? { title: String(telemetry.title) } : {}),
      ...(telemetry.sprint_id !== undefined ? { sprint_id: String(telemetry.sprint_id || "") } : {}),
      ...(telemetry.sprint_status !== undefined
        ? { sprint_status: String(telemetry.sprint_status || "") }
        : {}),
      ...(telemetry.batch_id !== undefined ? { batch_id: String(telemetry.batch_id || "") } : {}),
      ...(telemetry.page_state !== undefined
        ? { page_state: String(telemetry.page_state || "") }
        : {}),
      ...(telemetry.turn_count !== undefined && telemetry.turn_count !== null
        ? { turn_count: telemetry.turn_count }
        : {}),
      ...(telemetry.kv_tokens !== undefined && telemetry.kv_tokens !== null
        ? { kv_tokens: telemetry.kv_tokens }
        : {}),
      ...(telemetry.js_heap ? { js_heap: telemetry.js_heap } : {}),
      ...(telemetry.js_heap_used_mb !== undefined && telemetry.js_heap_used_mb !== null
        ? { js_heap_used_mb: telemetry.js_heap_used_mb }
        : {}),
      ...(telemetry.js_heap_limit_mb !== undefined && telemetry.js_heap_limit_mb !== null
        ? { js_heap_limit_mb: telemetry.js_heap_limit_mb }
        : {}),
    };
    this._tabTelemetry.set(numId, next);
    this._tabsDirty = true;
    return next;
  }

  /** Handles GEMX_TAB_TELEMETRY_HEARTBEAT runtime messages and caches tab telemetry. */
  handleRuntimeMessage(msg, sender = null, sendResponse = null) {
    if (msg?.type !== "GEMX_TAB_TELEMETRY_HEARTBEAT") return undefined;
    const tid = Number(sender?.tab?.id ?? msg?.tabId ?? msg?.tab_id);
    if (Number.isInteger(tid) && tid > 0) {
      this.recordTabTelemetry(tid, msg.telemetry || msg);
    }
    if (typeof sendResponse === "function") {
      sendResponse({ ok: true, tabId: Number.isInteger(tid) ? tid : null });
    }
    return false;
  }

  /** Activates tabId in Chrome and optionally focuses its enclosing browser window. */
  async focusTab(tabId, opts = {}) {
    const numId = Number(tabId);
    if (!Number.isInteger(numId) || numId <= 0) {
      return { ok: false, error: "Invalid Chrome tab ID." };
    }
    const api = this.chromeApi;
    if (!api?.tabs || typeof api.tabs.update !== "function") {
      return { ok: false, tabId: numId, error: "chrome.tabs.update unavailable." };
    }
    let winId = null;
    let tabUrl = "";
    if (typeof api.tabs.get === "function") {
      const existing = await api.tabs.get(numId);
      winId = existing?.windowId ?? null;
      tabUrl = existing?.url || "";
    }
    const updatedTab = await api.tabs.update(numId, { active: true });
    winId = updatedTab?.windowId ?? winId;
    tabUrl = updatedTab?.url || tabUrl;
    if (opts.focusWindow !== false && Number.isInteger(winId) && typeof api.windows?.update === "function") {
      await api.windows.update(winId, { focused: true });
    }
    if (!tabUrl || BackgroundComposerRelay.isGeminiUrl(tabUrl)) {
      this.lastFocusedGeminiTabId = numId;
    }
    return { ok: true, tabId: numId, windowId: winId };
  }

  /** Queries open Gemini tabs in Chrome and refreshes lastFocusedGeminiTabId fallback. */
  async collectOpenGeminiTabs() {
    const api = this.chromeApi;
    if (!api?.tabs || typeof api.tabs.query !== "function") return [];
    let rawTabs = [];
    try {
      rawTabs = (await api.tabs.query({ url: "https://gemini.google.com/*" })) || [];
    } catch (_) {
      try {
        rawTabs = (await api.tabs.query({})) || [];
      } catch (_e) {
        rawTabs = [];
      }
    }
    const geminiTabs = rawTabs
      .filter((t) => t && Number.isInteger(t.id) && (!t.url || BackgroundComposerRelay.isGeminiUrl(t.url)))
      .map((t) => {
        const meta = this._tabTelemetry.get(t.id) || null;
        return {
          ...(meta || {}),
          tab_id: t.id,
          id: t.id,
          window_id: t.windowId ?? null,
          active: Boolean(t.active),
          title: meta?.title || String(t.title || ""),
          url: t.url || "",
          chat_scope: BackgroundComposerRelay.extractChatScope(t.url || ""),
        };
      });

    if (
      this.lastFocusedGeminiTabId !== null &&
      geminiTabs.length > 0 &&
      !geminiTabs.some((t) => t.tab_id === this.lastFocusedGeminiTabId)
    ) {
      this.lastFocusedGeminiTabId = null;
    }
    if (this.lastFocusedGeminiTabId === null) {
      const activeHit = geminiTabs.find((t) => t.active) || geminiTabs[0] || null;
      if (activeHit) this.lastFocusedGeminiTabId = activeHit.tab_id;
    }
    return geminiTabs;
  }

  /** Publishes the current open Gemini tab snapshot to hodo-serve via sync_tabs. */
  async syncOpenTabs(precollectedTabs = null) {
    if (!this.bridgeClient || typeof this.bridgeClient.composerQueue !== "function") {
      return { ok: false, tabs: [] };
    }
    const openTabs = Array.isArray(precollectedTabs)
      ? precollectedTabs
      : await this.collectOpenGeminiTabs();
    this._tabsDirty = false;
    const res = await this.bridgeClient.composerQueue({
      action: "sync_tabs",
      openTabs,
      lastFocusedTabId: this.lastFocusedGeminiTabId,
      timeoutMs: 2500,
    });
    return { ok: Boolean(res?.ok), tabs: openTabs };
  }

  _rememberClaimedDelivery(itemId, delivery) {
    const cleanId = String(itemId || "").trim();
    if (!cleanId) return;
    if (this._claimedDeliveries.has(cleanId)) {
      this._claimedDeliveries.delete(cleanId);
    }
    this._claimedDeliveries.set(cleanId, { ...delivery });
    while (this._claimedDeliveries.size > this.maxClaimedLedger) {
      const oldest = this._claimedDeliveries.keys().next().value;
      if (oldest === undefined) break;
      this._claimedDeliveries.delete(oldest);
    }
  }

  static _isAliasTargetedItem(item = {}) {
    return Boolean(
      item?.target_alias ||
        ChatAliasHelper.isAliasTarget(item?.target || "") ||
        ChatAliasHelper.isAliasTarget(item?.target_selector || "")
    );
  }

  async _maybeAutoBindAlias(tabId, url = "", chatScope = "") {
    const storage = this.storage || this.chromeApi?.storage?.local || null;
    if (!storage || !this.bridgeClient) return { ok: false, bound: false };
    return await ChatAliasHelper.maybeBindMountedTab({
      tabId,
      url,
      chatScope,
      storage,
      bridgeClient: this.bridgeClient,
    });
  }

  async _deliverTabSwitchItem(item, openTabs = []) {
    const isAlias = BackgroundComposerRelay._isAliasTargetedItem(item);
    const aliasRes = isAlias ? ChatAliasHelper.resolveAliasTab(item, openTabs) : null;
    const targetTabId = isAlias ? aliasRes.tabId : this.resolveTargetTabId(item, openTabs);
    if (!targetTabId) {
      return {
        ok: false,
        tabId: null,
        chatScope: item?.chat_scope || "/app",
        staged: false,
        sent: false,
        focused: false,
        switched: false,
        error: aliasRes?.error || "No open Gemini tab matched.",
      };
    }
    const wantRaise = Boolean(item?.focus_browser || item?.raise_window);
    const fRes = await this.focusTab(targetTabId, { focusWindow: wantRaise });
    const tabMeta = openTabs.find((t) => t.tab_id === targetTabId);
    const scope = tabMeta?.chat_scope || item?.chat_scope || "/app";
    return {
      ok: Boolean(fRes?.ok),
      tabId: targetTabId,
      chatScope: scope,
      staged: false,
      sent: false,
      focused: Boolean(fRes?.ok && wantRaise),
      switched: Boolean(fRes?.ok),
      error: fRes?.ok ? null : fRes?.error || "Tab switch failed.",
    };
  }

  /** Resolves the target Gemini tab ID for a claimed current-tab composer queue item. */
  resolveTargetTabId(item, openTabs = []) {
    if (BackgroundComposerRelay._isAliasTargetedItem(item)) {
      return ChatAliasHelper.resolveAliasTab(item, openTabs).tabId;
    }
    const explicit = item?.resolved_tab_id ?? item?.tab_id ?? null;
    if (explicit !== null && explicit !== undefined && Number.isInteger(Number(explicit))) {
      return Number(explicit);
    }
    const wantScope = String(item?.chat_scope || "").trim();
    if (wantScope) {
      const scopeHit = openTabs.find(
        (t) => t.chat_scope === wantScope || (wantScope && String(t.url || "").includes(wantScope))
      );
      if (scopeHit) return scopeHit.tab_id;
    }
    if (this.lastFocusedGeminiTabId !== null) return this.lastFocusedGeminiTabId;
    return openTabs[0]?.tab_id ?? null;
  }

  async _deliverPreSeededSprintItem(item, prepared, openTabs = []) {
    if (!this.executeSprintHandoffFn) {
      return {
        ok: false,
        staged: false,
        sent: false,
        focused: false,
        error: "executeSprintHandoffFn unavailable.",
      };
    }
    const wantFocus = Boolean(item?.focus_browser);
    const refTab =
      openTabs.find((t) => t.tab_id === this.lastFocusedGeminiTabId) || openTabs[0] || null;
    const sender = refTab ? { tab: { id: refTab.tab_id, url: refTab.url } } : {};
    const res = await this.executeSprintHandoffFn(
      {
        type: GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF,
        target: "new",
        isComposerRelay: true,
        isPreSeededSprint: true,
        gear: prepared.gear,
        shouldSend: prepared.shouldSend,
        fileSpecs: prepared.fileSpecs,
        packName: prepared.packName,
        prompt: prepared.prompt,
        activateTab: wantFocus,
        activeTab: wantFocus,
        seedSprintState: prepared.seedSprintState,
        sprintId: prepared.sprintId,
      },
      sender,
      this.chromeApi
    );
    const outTabId = res?.tabId ?? null;
    const focused =
      wantFocus && outTabId
        ? Boolean((await this.focusTab(outTabId, { focusWindow: true }))?.ok)
        : false;
    return {
      ok: Boolean(res?.ok),
      tabId: outTabId,
      chatScope: "/app",
      staged: Boolean(res?.staged ?? res?.ok),
      sent: Boolean(res?.sent ?? (res?.ok && prepared.shouldSend)),
      focused,
      sprintHandoff: true,
      sprintId: prepared.sprintId,
      error: res?.ok ? null : res?.error || "Pre-seeded sprint handoff failed.",
    };
  }

  async _deliverNewTabItem(item, openTabs = [], prePrepared = null) {
    // TODO(mxy): refactor — split TestBackgroundComposerRelay.js (747/750L) and tab telemetry [when: next chatx sweep]
    const prepared =
      prePrepared ||
      (await SprintCorpusWaveHydrator.prepareRelayQueueItem(item, this.bridgeClient));
    if (prepared.isPreSeededSprint) {
      return await this._deliverPreSeededSprintItem(item, prepared, openTabs);
    }
    if (!this.executeAttachFn) {
      return { ok: false, staged: false, sent: false, focused: false, error: "executeAttachFn unavailable." };
    }
    const shouldSend = prepared.shouldSend;
    const wantFocus = Boolean(item?.focus_browser);
    const attachReq = RelayAttachMapper.buildAttachRequest(item, prepared, { wantFocus });
    const refTab = openTabs.find((t) => t.tab_id === this.lastFocusedGeminiTabId) || openTabs[0] || null;
    const sender = refTab ? { tab: { id: refTab.tab_id, url: refTab.url } } : {};
    const res = await this.executeAttachFn(attachReq, sender, this.chromeApi);
    const outTabId = res?.tabId ?? null;
    const focused =
      wantFocus && outTabId
        ? Boolean((await this.focusTab(outTabId, { focusWindow: true }))?.ok)
        : false;
    return {
      ok: Boolean(res?.ok),
      tabId: outTabId,
      chatScope: "/app",
      staged: Boolean(res?.ok || res?.staged),
      sent: Boolean(res?.sent ?? (res?.ok && shouldSend)),
      focused,
      error: res?.ok ? null : res?.error || "New-tab composer stage failed.",
    };
  }

  /** Delivers a claimed composer queue item and returns receipt telemetry. */
  async deliverClaimedItem(item, openTabs = []) {
    if (item?.mode === "tab_switch" || item?.action === "tab_switch" || item?.tab_switch) {
      return await this._deliverTabSwitchItem(item, openTabs);
    }
    const prepared = await SprintCorpusWaveHydrator.prepareRelayQueueItem(item, this.bridgeClient);
    if (prepared.isPreSeededSprint) {
      return await this._deliverPreSeededSprintItem(item, prepared, openTabs);
    }
    if (RelayAttachMapper.isNewChatTarget(item)) {
      return await this._deliverNewTabItem(item, openTabs, prepared);
    }
    const isAlias = BackgroundComposerRelay._isAliasTargetedItem(item);
    const aliasRes = isAlias ? ChatAliasHelper.resolveAliasTab(item, openTabs) : null;
    const targetTabId = isAlias ? aliasRes.tabId : this.resolveTargetTabId(item, openTabs);
    if (!targetTabId) {
      return {
        ok: false,
        tabId: null,
        chatScope: item?.chat_scope || "/app",
        staged: false,
        sent: false,
        focused: false,
        error: aliasRes?.error || "No open Gemini tab matched.",
      };
    }
    if (!this.stageAndSendFn) {
      return { ok: false, tabId: targetTabId, staged: false, sent: false, focused: false, error: "stageAndSendFn unavailable." };
    }
    const { shouldSend, fileSpecs, prompt, gear, sprintId } = prepared;
    const wantFocus = Boolean(item?.focus_browser || (isAlias && item?.focus_browser !== false));
    const replaceDraft = Boolean(item?.replace_draft || item?.replaceDraft);
    const expectedExistingPrompt = String(item?.expected_existing_prompt || item?.expectedExistingPrompt || "");
    const startSprintDiscovery = Boolean(item?.start_sprint_discovery || item?.startSprintDiscovery);
    if (fileSpecs.length > 0 && this.seedUploadRecordsFn) {
      await Promise.resolve(this.seedUploadRecordsFn(targetTabId, fileSpecs, 0, this.chromeApi)).catch(() => {});
    }
    const stageRes = await this.stageAndSendFn(
      {
        type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB,
        tabId: targetTabId,
        gear,
        mode: shouldSend ? "send" : "stage",
        shouldSend,
        isComposerRelay: true,
        fileSpecs,
        prompt,
        ...(replaceDraft ? { replaceDraft: true } : {}),
        ...(expectedExistingPrompt ? { expectedExistingPrompt } : {}),
        ...(startSprintDiscovery ? { startSprintDiscovery: true } : {}),
        ...(sprintId ? { sprintId } : {}),
      },
      { tab: { id: targetTabId } },
      this.chromeApi
    );
    const fo = InteractivePickerFailOpenPolicy.normalizeRelayOrInjectorOutcome(stageRes, {
      gear,
      prompt,
      isSprintTurn: startSprintDiscovery,
      startSprintDiscovery,
    });
    const downgraded = Boolean(shouldSend && (stageRes?.downgradedFromSend || stageRes?.humanDraftPresent));
    const warnMsg = downgraded
      ? (stageRes?.warning || "Unsent human draft detected in composer; appended prompt unsent instead of sending.")
      : (fo.failOpen ? fo.warning : "");
    if (warnMsg && this.notifyStageErrorFn) {
      await Promise.resolve(
        this.notifyStageErrorFn(targetTabId, warnMsg, {
          fileSpecs,
          msg: { packName: item?.pack_name || "" },
          kind: "warning",
          chromeApi: this.chromeApi,
          opts: { isError: false },
        })
      ).catch(() => {});
    }
    const focused =
      wantFocus && (stageRes?.ok || stageRes?.staged)
        ? Boolean((await this.focusTab(targetTabId, { focusWindow: true }))?.ok)
        : false;
    const scope = openTabs.find((t) => t.tab_id === targetTabId)?.chat_scope || item?.chat_scope || "/app";
    return {
      ok: Boolean(stageRes?.ok),
      tabId: targetTabId,
      chatScope: scope,
      staged: Boolean(stageRes?.staged ?? stageRes?.ok),
      sent: downgraded ? false : Boolean(stageRes?.sent),
      ...(downgraded ? { downgradedFromSend: true, humanDraftPresent: true, warning: warnMsg } : {}),
      ...(fo.failOpen && !downgraded ? { failOpenUnverified: true, pickerWarning: fo.warning, warning: fo.warning } : {}),
      focused,
      error: stageRes?.ok ? null : stageRes?.error || "Stage failed in Gemini tab.",
    };
  }

  /** Executes one non-overlapping poll cycle with item_id idempotency and tab-heartbeat sync. */
  async pollOnce() {
    if (this._pollInFlight || !this.bridgeClient || typeof this.bridgeClient.composerQueue !== "function") {
      return { ok: true, busy: this._pollInFlight, claimed: false };
    }
    this._pollInFlight = true;
    try {
      const peekRes = await this.bridgeClient.composerQueue({ action: "peek", timeoutMs: 2500 });
      if (!peekRes?.ok) return { ok: false, claimed: false };
      const summary = peekRes.data?.summary || peekRes.data || {};
      const hasWork = Number(summary.pending_count ?? 0) > 0 || Number(summary.claimed_count ?? 0) > 0;
      const wantTabSync = Boolean(summary.needs_tab_sync || this._tabsDirty);
      if (!hasWork) {
        if (wantTabSync) await this.syncOpenTabs();
        return { ok: true, claimed: false };
      }

      const openTabs = await this.collectOpenGeminiTabs();
      this._tabsDirty = false;
      const claimRes = await this.bridgeClient.composerQueue({
        action: "claim",
        openTabs,
        lastFocusedTabId: this.lastFocusedGeminiTabId,
        timeoutMs: 3500,
      });
      const item = claimRes?.ok ? claimRes.data?.item || null : null;
      if (!item) return { ok: Boolean(claimRes?.ok), claimed: false };

      const itemId = String(item.item_id || "").trim();
      if (itemId && this._inFlightItemIds.has(itemId)) {
        return { ok: true, claimed: false, duplicate: true, item };
      }
      let delivery = itemId ? this._claimedDeliveries.get(itemId) || null : null;
      const deduplicated = delivery !== null;
      if (!delivery) {
        if (itemId) this._inFlightItemIds.add(itemId);
        try {
          delivery = await this.deliverClaimedItem(item, openTabs);
        } catch (err) {
          delivery = {
            ok: false,
            tabId: item.resolved_tab_id ?? this.lastFocusedGeminiTabId,
            chatScope: item.chat_scope || "/app",
            staged: false,
            sent: false,
            focused: false,
            error: err?.message || String(err),
          };
        } finally {
          if (itemId) this._inFlightItemIds.delete(itemId);
        }
        if (itemId) this._rememberClaimedDelivery(itemId, delivery);
      }

      await this.bridgeClient.composerQueue({
        action: "receipt",
        itemId: item.item_id,
        ok: delivery.ok,
        tabId: delivery.tabId,
        chatScope: delivery.chatScope,
        sent: delivery.sent,
        staged: delivery.staged,
        focused: delivery.focused,
        error: delivery.error,
        timeoutMs: 5000,
      });
      if (item.mode === "tab_switch" && delivery.ok) this._tabsDirty = true;
      return { ok: delivery.ok, claimed: true, deduplicated, item, delivery };
    } catch (_) {
      return { ok: false, claimed: false };
    } finally {
      this._pollInFlight = false;
    }
  }

  /** Starts the single 1,500ms background composer relay timer idempotently. */
  start(opts = {}) {
    if (this._timerId !== null) return this;
    this._timerId = this.setIntervalFn(() => {
      this.pollOnce().catch(() => {});
    }, this.pollIntervalMs);
    this._timerId?.unref?.();
    if (opts.immediate) {
      this.pollOnce().catch(() => {});
    }
    return this;
  }

  /** Stops the background composer relay interval cleanly. */
  stop() {
    if (this._timerId !== null) {
      this.clearIntervalFn(this._timerId);
      this._timerId = null;
    }
  }
}
