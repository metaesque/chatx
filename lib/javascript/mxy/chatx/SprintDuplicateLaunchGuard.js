/**
 * Duplicate RUNNING and COMPLETED sprint_id launch guard and tab-focus helper.
 */

import { GemxConfig } from "./GemxConfig.js";

const RUNNING_STATUSES = new Set([
  "RUNNING",
  "DISCOVERING",
  "STREAMING",
  "APPLYING",
  "TESTING",
  "HANDOFF_PACKING",
  "ACTIVE",
  "IN_PROGRESS",
]);
const COMPLETED_STATUSES = new Set(["COMPLETED", "DONE"]);
const SESSION_TAB_RE = /^(?:gemx|tab)[-_:](\d+)$/i;

/** Guards Attach and Sprint HUD cards against duplicate sprint launches. */
export class SprintDuplicateLaunchGuard {
  static FOCUS_RUNNING_TAB_LABEL = "Focus Running Tab";
  static FORCE_RELAUNCH_LABEL = "Force Re-Launch";

  /** Classify a sprint status token into RUNNING, COMPLETED, or null. */
  static classifySprintStatus(rawStatus = "") {
    const up = String(rawStatus || "").trim().toUpperCase();
    if (!up) return null;
    if (RUNNING_STATUSES.has(up)) return "RUNNING";
    if (COMPLETED_STATUSES.has(up)) return "COMPLETED";
    return null;
  }

  /** Extract a positive integer Chrome tabId from rawTabId or sessionId. */
  static parseTabId(rawTabId = null, rawSessionId = "") {
    if (rawTabId !== null && rawTabId !== undefined && rawTabId !== "" && typeof rawTabId !== "boolean") {
      const parsed = Number(rawTabId);
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    }
    const m = String(rawSessionId || "").trim().match(SESSION_TAB_RE);
    if (m) {
      const fromSess = Number(m[1]);
      if (Number.isInteger(fromSess) && fromSess > 0) return fromSess;
    }
    return null;
  }

  /** Resolve target sprint_id for an ATTACH directive, skipping handoffs. */
  static extractAttachSprintId(directive = null, effectivePrompt = "", effectiveGear = "HIGH", buildSeedFn = null) {
    if (!directive || typeof directive !== "object") return "";
    if (directive.continuation_handoff || directive.continuationHandoff) return "";
    const promptStr = String(effectivePrompt ?? directive.prompt ?? "");
    if (/AUTO-SPRINT\s+FRESH-CHAT\s+CONTINUATION/i.test(promptStr)) return "";
    const seedObj =
      (directive.sprint_seed && typeof directive.sprint_seed === "object" && directive.sprint_seed) ||
      (directive.sprintSeed && typeof directive.sprintSeed === "object" && directive.sprintSeed) ||
      null;
    const explicit = String(
      seedObj?.sprint_id || seedObj?.sprintId || directive.sprint_id || directive.sprintId || ""
    ).trim();
    if (explicit) return explicit;
    if ((directive.start_sprint_discovery || directive.startSprintDiscovery) && typeof buildSeedFn === "function") {
      const built = buildSeedFn(directive, promptStr, effectiveGear);
      return String(built?.seedManifest?.sprint_id || "").trim();
    }
    return "";
  }

  static _indexScopeTabs(statusData = null) {
    const scopeToTab = new Map();
    if (!statusData || typeof statusData !== "object") return scopeToTab;
    const lists = [statusData.open_tabs, statusData.tabs, statusData.composer_queue?.open_tabs];
    for (const arr of lists) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        const tid = SprintDuplicateLaunchGuard.parseTabId(item?.tab_id ?? item?.tabId ?? item?.id);
        const scope = String(item?.chat_scope || item?.chatScope || "").trim();
        if (tid && scope && !scopeToTab.has(scope)) scopeToTab.set(scope, tid);
      }
    }
    return scopeToTab;
  }

  static _pushContainerItems(out, container) {
    if (!container || typeof container !== "object") return;
    if (Array.isArray(container)) {
      for (const item of container) if (item && typeof item === "object") out.push(item);
      return;
    }
    if (container.sprint_id || container.sprintId) out.push(container);
    for (const val of Object.values(container)) {
      if (val && typeof val === "object" && (val.sprint_id || val.sprintId)) out.push(val);
    }
  }

  /** Collect matching sprint status records and tab maps from GET /status. */
  static collectStatusRecords(statusData = null, targetSprintId = "", sourceLabel = "status") {
    const wantId = String(targetSprintId || "").trim();
    if (!statusData || typeof statusData !== "object" || !wantId) return [];
    const scopeToTab = SprintDuplicateLaunchGuard._indexScopeTabs(statusData);
    const rawItems = [];
    for (const direct of [statusData, statusData.active_sprint, statusData.activeSprint, statusData.sprint, statusData.ledger]) {
      if (direct && typeof direct === "object" && (direct.sprint_id || direct.sprintId)) rawItems.push(direct);
    }
    for (const group of [
      statusData.sprints, statusData.active_sprints, statusData.sessions, statusData.chat_scopes,
      statusData.active_sprint?.sessions, statusData.active_sprint?.chat_scopes, statusData.active_sprint?.sprints,
      statusData.leases?.holders, statusData.leases?.sessions, statusData.leases,
      statusData.session_broker?.sessions, statusData.broker?.sessions,
    ]) {
      SprintDuplicateLaunchGuard._pushContainerItems(rawItems, group);
    }
    const records = [];
    for (const rec of rawItems) {
      const sid = String(rec.sprint_id || rec.sprintId || "").trim();
      if (sid !== wantId) continue;
      const dupStatus = SprintDuplicateLaunchGuard.classifySprintStatus(rec.status || rec.sprint_status || rec.state);
      if (!dupStatus) continue;
      const chatScope = String(rec.chat_scope || rec.chatScope || "").trim();
      const sessionId = String(rec.session_id || rec.sessionId || "").trim();
      const tabId =
        SprintDuplicateLaunchGuard.parseTabId(rec.tab_id ?? rec.tabId, sessionId) ||
        (chatScope ? scopeToTab.get(chatScope) || null : null);
      records.push({
        sprintId: sid,
        duplicateStatus: dupStatus,
        tabId,
        chatScope,
        sessionId,
        title: String(rec.title || rec.name || "").trim(),
        source: sourceLabel,
      });
    }
    return records;
  }

  static _formatDuplicateMessage(sprintId, dupStatus, tabId = null, chatScope = "") {
    if (dupStatus === "RUNNING") {
      const where = tabId ? " in Tab #" + tabId : chatScope ? " in " + chatScope : "";
      return "⚠️ Sprint '" + sprintId + "' is already RUNNING" + where + " — focus running tab or Force Re-Launch.";
    }
    return "⚠️ Sprint '" + sprintId + "' is already COMPLETED — click Force Re-Launch to run it again.";
  }

  static _selectBestVerdict(sprintId, records = [], scopeToTab = null) {
    if (!records.length) {
      return { duplicate: false, sprintId, duplicateStatus: null, tabId: null, chatScope: "", source: null, message: "" };
    }
    const hasRunning = records.some((r) => r.duplicateStatus === "RUNNING");
    const chosenStatus = hasRunning ? "RUNNING" : "COMPLETED";
    const pool = records.filter((r) => r.duplicateStatus === chosenStatus);
    let tabId = null, chatScope = "", title = "", source = pool[0].source;
    for (const item of pool) {
      if (!chatScope && item.chatScope) chatScope = item.chatScope;
      const resolvedTab = item.tabId || (item.chatScope && scopeToTab instanceof Map ? scopeToTab.get(item.chatScope) || null : null);
      if (!tabId && resolvedTab) { tabId = resolvedTab; source = item.source; }
      if (!title && item.title) title = item.title;
    }
    if (!tabId && chatScope && scopeToTab instanceof Map) tabId = scopeToTab.get(chatScope) || null;
    return {
      duplicate: true,
      sprintId,
      duplicateStatus: chosenStatus,
      tabId,
      chatScope,
      title,
      source,
      message: SprintDuplicateLaunchGuard._formatDuplicateMessage(sprintId, chosenStatus, tabId, chatScope),
    };
  }

  /** Synchronously check local SprintController and cached bridge status. */
  static evaluateLaunchSync(opts = {}) {
    const sprintId = String(opts?.sprintId || opts?.sprint_id || "").trim();
    if (!sprintId || opts?.forceRelaunch || opts?.force) {
      return { duplicate: false, sprintId, duplicateStatus: null, tabId: null, chatScope: "", source: null, message: "" };
    }
    const records = [];
    const ctrl = opts?.sprintController || null;
    if (ctrl && ctrl.state) {
      const localId = String(ctrl.state.plan?.sprint_id || ctrl.state.seedManifest?.sprint_id || "").trim();
      if (localId === sprintId) {
        let kind = SprintDuplicateLaunchGuard.classifySprintStatus(ctrl.state.status);
        let tabId = SprintDuplicateLaunchGuard.parseTabId(ctrl.tabId, ctrl.sessionId);
        if (!kind && ctrl.state.status === "HANDOFF_DONE" && ctrl.state.handoffTabId) {
          kind = "RUNNING";
          tabId = SprintDuplicateLaunchGuard.parseTabId(ctrl.state.handoffTabId) || tabId;
        }
        const chatScope = typeof ctrl.pathScopeGetter === "function" ? String(ctrl.pathScopeGetter() || "").trim() : "";
        if (kind) {
          records.push({
            sprintId, duplicateStatus: kind, tabId, chatScope,
            title: String(ctrl.state.plan?.title || ctrl.state.seedManifest?.title || "").trim(),
            source: "local",
          });
        }
      }
    }
    const statusData = opts?.statusData || opts?.bridge?.lastStatusData || null;
    const scopeToTab = SprintDuplicateLaunchGuard._indexScopeTabs(statusData);
    records.push(...SprintDuplicateLaunchGuard.collectStatusRecords(statusData, sprintId, "status"));
    if (opts?.ledgerData) {
      records.push(...SprintDuplicateLaunchGuard.collectStatusRecords(opts.ledgerData, sprintId, "sprint_ledger"));
    }
    return SprintDuplicateLaunchGuard._selectBestVerdict(sprintId, records, scopeToTab);
  }

  /** Check local state, GET /status, and /sprint-ledger for duplicates. */
  static async evaluateLaunch(opts = {}) {
    const sprintId = String(opts?.sprintId || opts?.sprint_id || "").trim();
    if (!sprintId || opts?.forceRelaunch || opts?.force) return SprintDuplicateLaunchGuard.evaluateLaunchSync(opts);
    const bridge = opts?.bridge || opts?.sprintController?.bridge || null;
    let statusData = opts?.statusData || null;
    let ledgerData = opts?.ledgerData || null;
    const statusTask = !statusData && typeof bridge?.getStatus === "function"
      ? Promise.resolve(bridge.getStatus({ timeoutMs: 4000 })).catch(() => null)
      : Promise.resolve(null);
    const ledgerTask = !ledgerData && typeof bridge?.sprintLedger === "function"
      ? Promise.resolve(bridge.sprintLedger({ op: "get", sprintId })).catch(() => null)
      : Promise.resolve(null);
    const [stRes, lgRes] = await Promise.all([statusTask, ledgerTask]);
    if (stRes?.ok && stRes.data && typeof stRes.data === "object") statusData = stRes.data;
    else if (!statusData) statusData = bridge?.lastStatusData || null;
    if (lgRes?.ok && lgRes.data && typeof lgRes.data === "object") ledgerData = lgRes.data;
    return SprintDuplicateLaunchGuard.evaluateLaunchSync({ ...opts, sprintId, statusData, ledgerData });
  }

  /** Focus an existing running sprint tab via GEMX_FOCUS_TAB or bridge. */
  static async focusRunningTab({ tabId = null, chatScope = "", sprintId = "", runtimeMessenger = null, bridge = null } = {}) {
    const parsedTabId = SprintDuplicateLaunchGuard.parseTabId(tabId);
    const cleanScope = String(chatScope || "").trim();
    const cleanSprint = String(sprintId || "").trim();
    const msgType = GemxConfig.MSG?.FOCUS_TAB || "GEMX_FOCUS_TAB";
    if (typeof runtimeMessenger === "function") {
      const res = await runtimeMessenger({
        type: msgType,
        tabId: parsedTabId,
        ...(cleanScope ? { chatScope: cleanScope } : {}),
        ...(cleanSprint ? { sprintId: cleanSprint } : {}),
      });
      if (res && res.ok !== false) return { ok: true, tabId: res.tabId ?? parsedTabId, focused: true };
      if (!bridge || typeof bridge.composerQueue !== "function") {
        return { ok: false, tabId: parsedTabId, error: res?.error || "Unable to focus running tab." };
      }
    }
    if (bridge && typeof bridge.composerQueue === "function" && (parsedTabId || cleanScope)) {
      const qRes = await bridge.composerQueue({ action: "switch_tab", selector: parsedTabId || cleanScope, focusBrowser: true });
      return { ok: Boolean(qRes?.ok), tabId: parsedTabId, focused: Boolean(qRes?.ok), ...(qRes?.error ? { error: qRes.error } : {}) };
    }
    return { ok: false, tabId: parsedTabId, error: "No running tab handle available to focus." };
  }

  /** Clear duplicate-launch guard fields on an AttachCardController card. */
  static clearAttachGuardState(state) {
    if (!state || typeof state !== "object") return;
    Object.assign(state, {
      duplicateLaunchBlocked: false, duplicateSprintId: "", duplicateSprintStatus: "",
      duplicateTabId: null, duplicateChatScope: "", focusRunningTabLabel: "",
      forceRelaunchLabel: "", focusRunningTab: null, forceRelaunch: null,
    });
  }

  /** Evaluate and populate duplicate-launch guard state for executeAttach. */
  static async guardAttachExecution(attachCtrl, block, state, opts = {}, onNotify = null) {
    if (!state || opts?.forceRelaunch || opts?.force) return null;
    const promptText = state.draftPrompt ?? state.directive?.prompt ?? "";
    const gear = state.draftGear && state.draftGear !== "NONE" ? state.draftGear : GemxConfig.parsePromptGearTag(promptText);
    const sprintId = SprintDuplicateLaunchGuard.extractAttachSprintId(
      state.directive, promptText, gear, attachCtrl?.constructor?.buildDiscoverySeedState
    );
    if (!sprintId) return null;
    const verdict = await SprintDuplicateLaunchGuard.evaluateLaunch({
      sprintId,
      sprintController: opts?.sprintController || attachCtrl?.sprintController || null,
      bridge: attachCtrl?.bridge || null,
    });
    if (!verdict.duplicate) return null;
    const isRunning = verdict.duplicateStatus === "RUNNING";
    const statusCode = isRunning ? "DUPLICATE_SPRINT_RUNNING" : "DUPLICATE_SPRINT_COMPLETED";
    const focusFn = isRunning
      ? () => SprintDuplicateLaunchGuard.focusRunningTab({
          tabId: verdict.tabId, chatScope: verdict.chatScope, sprintId: verdict.sprintId,
          runtimeMessenger: attachCtrl?.runtimeMessenger || null, bridge: attachCtrl?.bridge || null,
        })
      : null;
    const forceFn = (extraOpts = {}, retryNotify = onNotify) =>
      attachCtrl.executeAttach(block, {
        ...opts, ...(extraOpts && typeof extraOpts === "object" ? extraOpts : {}),
        autoAttach: false, autonomous: false, yolo: false, forceRelaunch: true,
      }, retryNotify);
    Object.assign(state, {
      status: "DUPLICATE_SPRINT", statusCode, badgeTone: "warn", badgeText: verdict.message,
      duplicateLaunchBlocked: true, duplicateSprintId: verdict.sprintId,
      duplicateSprintStatus: verdict.duplicateStatus, duplicateTabId: verdict.tabId,
      duplicateChatScope: verdict.chatScope,
      focusRunningTabLabel: isRunning ? SprintDuplicateLaunchGuard.FOCUS_RUNNING_TAB_LABEL : "",
      forceRelaunchLabel: SprintDuplicateLaunchGuard.FORCE_RELAUNCH_LABEL,
      focusRunningTab: focusFn, forceRelaunch: forceFn,
    });
    if (typeof onNotify === "function") onNotify(state.badgeText, true);
    return {
      ok: false, duplicateBlocked: true, duplicateStatus: verdict.duplicateStatus,
      sprintId: verdict.sprintId, tabId: verdict.tabId, chatScope: verdict.chatScope,
      statusCode, focusRunningTabLabel: state.focusRunningTabLabel,
      forceRelaunchLabel: state.forceRelaunchLabel, focusRunningTab: focusFn,
      forceRelaunch: forceFn, error: state.badgeText,
    };
  }

  /** Build a deterministic render signature segment for a HUD card guard. */
  static getCardGuardSig(renderer, blockId = "") {
    const g = renderer?._cardLaunchGuards instanceof Map ? renderer._cardLaunchGuards.get(String(blockId || "")) : null;
    return g ? ["dup", g.sprintId, g.duplicateStatus, g.tabId || 0, g.actionMode || ""].join(":") : "dup0";
  }

  /** Guard SprintHudRenderer new-tab or in-tab launches against duplicates. */
  static guardHudCardAction(renderer, block, sprintId, actionMode = "new_tab", opts = {}) {
    const bid = String(block?.blockId || "");
    const guards = renderer?._cardLaunchGuards instanceof Map
      ? renderer._cardLaunchGuards
      : (renderer && (renderer._cardLaunchGuards = new Map()));
    const finish = (verdict) => {
      if (!verdict?.duplicate) {
        guards?.delete(bid);
        return typeof opts?.onAllowed === "function"
          ? opts.onAllowed()
          : { ok: true, blocked: false, duplicateBlocked: false };
      }
      const entry = { ...verdict, blockId: bid, actionMode };
      if (bid && guards) guards.set(bid, entry);
      renderer?.onNotify?.(verdict.message, true);
      renderer?.onDecorateBlocks?.();
      return { ok: false, blocked: true, duplicateBlocked: true, ...entry, error: verdict.message };
    };
    if (opts?.forceRelaunch || opts?.force) {
      try { return Promise.resolve(finish({ duplicate: false })); }
      catch (err) { return Promise.reject(err); }
    }
    const bridge = typeof renderer?._resolveBridge === "function" ? renderer._resolveBridge() : renderer?.bridge || null;
    if (typeof bridge?.getStatus !== "function" && typeof bridge?.sprintLedger !== "function") {
      try {
        const verdict = SprintDuplicateLaunchGuard.evaluateLaunchSync({
          sprintId, sprintController: renderer?.sprintController || null, bridge,
        });
        return Promise.resolve(finish(verdict));
      } catch (err) {
        return Promise.reject(err);
      }
    }
    return SprintDuplicateLaunchGuard.evaluateLaunch({
      sprintId, sprintController: renderer?.sprintController || null, bridge,
    }).then(finish);
  }

  /** Render inline Focus Running Tab and Force Re-Launch controls on card. */
  static renderCardGuardBanner(renderer, panel, block, onForceInTab = null) {
    const bid = String(block?.blockId || "");
    const guard = bid && renderer?._cardLaunchGuards instanceof Map ? renderer._cardLaunchGuards.get(bid) : null;
    if (!guard || !panel || !renderer?.doc) return null;
    const doc = renderer.doc;
    const banner = Object.assign(doc.createElement("div"), { id: "gxSprintDupBanner-" + bid });
    banner.setAttribute("data-gemx-injected", "1");
    banner.setAttribute("data-sprint-dup-banner", bid);
    banner.style.cssText =
      "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:6px 9px;" +
      "border-radius:6px;background:rgba(146,64,14,0.34);border:1px solid #f59e0b;color:#fef3c7;font-size:11px;";
    banner.appendChild(Object.assign(doc.createElement("span"), { textContent: guard.message }));
    const btnRow = doc.createElement("div");
    btnRow.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
    if (guard.duplicateStatus === "RUNNING") {
      const focusBtn = Object.assign(doc.createElement("button"), {
        type: "button", id: "gxSprintDupFocus-" + bid,
        textContent: SprintDuplicateLaunchGuard.FOCUS_RUNNING_TAB_LABEL,
        title: "Focus the Gemini tab currently running this sprint",
      });
      focusBtn.setAttribute("data-sprint-focus-running", bid);
      focusBtn.style.cssText = "border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;border-radius:5px;padding:3px 9px;font-size:10.5px;font-weight:700;cursor:pointer;";
      focusBtn.addEventListener("click", async () => {
        const res = await SprintDuplicateLaunchGuard.focusRunningTab({
          tabId: guard.tabId, chatScope: guard.chatScope, sprintId: guard.sprintId,
          runtimeMessenger: typeof renderer._resolveRuntimeMessenger === "function" ? renderer._resolveRuntimeMessenger() : renderer.runtimeMessenger,
          bridge: typeof renderer._resolveBridge === "function" ? renderer._resolveBridge() : renderer.bridge,
        });
        if (!res.ok) renderer.onNotify?.(res.error || "Unable to focus running sprint tab.", true);
      });
      btnRow.appendChild(focusBtn);
    }
    const forceBtn = Object.assign(doc.createElement("button"), {
      type: "button", id: "gxSprintDupForce-" + bid,
      textContent: SprintDuplicateLaunchGuard.FORCE_RELAUNCH_LABEL,
      title: "Override duplicate sprint guard and force a fresh launch",
    });
    forceBtn.setAttribute("data-sprint-force-relaunch", bid);
    forceBtn.style.cssText = "border:1px solid #fbbf24;background:#78350f;color:#fef3c7;border-radius:5px;padding:3px 9px;font-size:10.5px;font-weight:700;cursor:pointer;";
    forceBtn.addEventListener("click", async () => {
      renderer._cardLaunchGuards?.delete(bid);
      renderer.onDecorateBlocks?.();
      try {
        if (guard.actionMode === "in_tab" && typeof onForceInTab === "function") await onForceInTab();
        else await renderer.launchSprintCardInNewTab(block, { forceRelaunch: true });
      } catch (err) {
        renderer.onNotify?.("Force Re-Launch error: " + (err?.message || String(err)), true);
      } finally {
        renderer.syncHudState?.();
        renderer.onDecorateBlocks?.();
      }
    });
    btnRow.appendChild(forceBtn);
    banner.appendChild(btnRow);
    panel.appendChild(banner);
    return banner;
  }
}
