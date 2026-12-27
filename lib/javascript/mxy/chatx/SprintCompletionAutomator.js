/** Automates end-of-sprint sidebar renaming, final Harvest, title sync, and clean tab closure. */

import { GeminiPageRuntime } from "../core/chromex/GeminiPageRuntime.js";
import { SprintTitlePin } from "./SprintTitlePin.js";
import { SprintVcsReceiptView } from "./SprintVcsReceiptView.js";

const CHAT_ID_PATH_RE = /\/app\/([A-Za-z0-9_.-]{4,128})(?:\/|$)/i;

/** Coordinates zero-monkey-work end-of-sprint rename, harvest, drawer controls, and tab closing. */
export class SprintCompletionAutomator {
  static STORAGE_KEY_AUTO_CLOSE = "wmcGemxAutoCloseCleanWorkers_v1";
  static MSG_CLOSE_CURRENT_TAB = "GEMX_CLOSE_CURRENT_TAB";
  static MSG_RENAME_CHAT_SIDEBAR = "GEMX_RENAME_CHAT_SIDEBAR";
  static FINISHER_BAR_ID = "gxSprintFinisherBar";
  static BTN_COMPLETE_HARVEST_CLOSE_ID = "gxBtnCompleteHarvestClose";
  static CHK_AUTO_CLOSE_WORKERS_ID = "gxChkAutoCloseCleanWorkers";
  static LABEL_COMPLETE_HARVEST_CLOSE = "Complete, Harvest & Close Tab";
  static LABEL_AUTO_CLOSE_WORKERS = "Auto-Close Clean Worker Tabs";

  /** Initializes HUD, storage, bridge, harvester, and idempotent end-of-sprint tracking. */
  constructor(opts = {}) {
    this.hud = opts.hud || null;
    this.doc = opts.doc || this.hud?.doc || globalThis.document || null;
    this.win = opts.win || this.hud?.win || globalThis.window || null;
    this.storage = opts.storage !== undefined ? opts.storage : this.hud?.chromeStorage || globalThis.chrome?.storage?.local || null;
    this.bridge = opts.bridge || this.hud?.bridge || null;
    this.harvester = opts.harvester || this.hud?.archiveController?.harvester || null;
    this.runtimeMessenger = typeof opts.runtimeMessenger === "function"
      ? opts.runtimeMessenger
      : typeof this.hud?.runtimeMessenger === "function" ? this.hud.runtimeMessenger : null;
    this.onNotify = typeof opts.onNotify === "function"
      ? opts.onNotify
      : typeof this.hud?.showNotice === "function" ? (m, err) => this.hud.showNotice(m, err) : () => {};
    this.autoCloseCleanWorkers = Boolean(opts.autoCloseCleanWorkers);
    this.titlePin = opts.titlePin || new SprintTitlePin({
      doc: this.doc,
      win: this.win,
      runtimeMessenger: this.runtimeMessenger,
      MutationObserverCtor: opts.MutationObserverCtor,
      renameSidebarFn: (rOpts) => this.renameChatInSidebar(rOpts, rOpts?.ctrl || null),
    });
    this._processedKeys = new Set();
    this._inFlightKeys = new Set();
    this._busyButton = false;
  }

  /** Formats canonical '<primary_project>: Sprint <sprint_id>' from a sprint plan or state. */
  static formatCanonicalTitle(planOrState = null) {
    const plan = planOrState?.plan && typeof planOrState.plan === "object" ? planOrState.plan : planOrState;
    if (!plan || typeof plan !== "object") return "";
    const rawTargets = Array.isArray(plan.target_projects)
      ? plan.target_projects
      : Array.isArray(plan.targetProjects) ? plan.targetProjects : [];
    const firstProj = rawTargets.map((p) => String(p || "").trim()).find((p) => p && p.toLowerCase() !== "config") || "";
    const proj = String(plan.primary_project || plan.primaryProject || firstProj || "workspace")
      .replace(/[`\u2014\u2013]/g, "").replace(/\s+/g, " ").trim().toLowerCase() || "workspace";
    const sid = String(plan.sprint_id || plan.sprintId || "")
      .replace(/[`\u2014\u2013]/g, "").replace(/\s+/g, " ").trim();
    return sid ? `${proj}: Sprint ${sid}` : "";
  }

  /** Extracts the lowercase Gemini chat_id from a URL or pathname, or empty string. */
  static extractChatId(urlOrPath = "") {
    const m = String(urlOrPath || "").trim().match(CHAT_ID_PATH_RE);
    return m && m[1] ? m[1].toLowerCase() : "";
  }

  /** Returns true when sprint status is AWAITING_MANUAL_ACTIONS or COMPLETED. */
  static isCompletionStatus(status = "") {
    const norm = String(status || "").trim().toUpperCase();
    return norm === "AWAITING_MANUAL_ACTIONS" || norm === "COMPLETED";
  }

  /** Returns true when sprint state is COMPLETED with zero pending manual actions. */
  static isCleanCompletedWorker(state = null, manualActions = null) {
    if (!state || String(state.status || "").trim().toUpperCase() !== "COMPLETED") return false;
    const actions = Array.isArray(manualActions)
      ? manualActions
      : Array.isArray(state.manualActions)
      ? state.manualActions
      : Array.isArray(state.plan?.manual_actions) ? state.plan.manual_actions : [];
    return actions.length === 0;
  }

  _resolveMessenger(ctrl = null) {
    return this.runtimeMessenger || ctrl?.runtimeMessenger || this.hud?.runtimeMessenger || null;
  }

  _resolveHarvester(ctrl = null) {
    return this.harvester || this.hud?.archiveController?.harvester || ctrl?.harvester || null;
  }

  _resolveBridge(ctrl = null) {
    return this.bridge || ctrl?.bridge || this.hud?.bridge || null;
  }

  _resolveChatId(ctrl = null, explicitChatId = "") {
    const explicit = String(explicitChatId || "").trim().toLowerCase();
    if (explicit) return explicit;
    const scope = ctrl?.pathScopeGetter?.() || this.win?.location?.pathname || this.win?.location?.href || "";
    return SprintCompletionAutomator.extractChatId(scope);
  }

  /** Loads persisted Auto-Close Clean Worker Tabs toggle from chrome.storage.local. */
  async loadSettings() {
    const key = SprintCompletionAutomator.STORAGE_KEY_AUTO_CLOSE;
    if (!this.storage || typeof this.storage.get !== "function") return this.autoCloseCleanWorkers;
    return await new Promise((resolve) => {
      let done = false;
      const finish = (items) => {
        if (done) return;
        done = true;
        const val = items && typeof items === "object" ? items[key] : undefined;
        if (typeof val === "boolean") this.autoCloseCleanWorkers = val;
        else if (val && typeof val === "object" && typeof val.enabled === "boolean") this.autoCloseCleanWorkers = val.enabled;
        resolve(this.autoCloseCleanWorkers);
      };
      try {
        const ret = this.storage.get([key], (items) => finish(items));
        if (ret && typeof ret.then === "function") ret.then(finish, () => finish({}));
      } catch (_) {
        finish({});
      }
    });
  }

  /** Updates and persists the Auto-Close Clean Worker Tabs preference. */
  async setAutoCloseCleanWorkers(enabled, persist = true) {
    this.autoCloseCleanWorkers = Boolean(enabled);
    if (persist && this.storage && typeof this.storage.set === "function") {
      const payload = { [SprintCompletionAutomator.STORAGE_KEY_AUTO_CLOSE]: this.autoCloseCleanWorkers };
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        try {
          const ret = this.storage.set(payload, finish);
          if (ret && typeof ret.then === "function") ret.then(finish, finish);
        } catch (_) {
          finish();
        }
      });
    }
    return this.autoCloseCleanWorkers;
  }

  /** Renames Gemini's left-sidebar chat row to canonical title via MAIN-world runtime or MV3 relay. */
  async renameChatInSidebar(opts = {}, ctrl = null) {
    const title = String(opts.title || SprintCompletionAutomator.formatCanonicalTitle(opts.plan || ctrl?.state) || "").trim();
    const chatId = this._resolveChatId(ctrl, opts.chatId || opts.chat_id || "");
    if (!title) return { ok: false, renamed: false, sidebarMounted: false, chatId, title: "", reason: "empty_title" };
    this.titlePin?.pin(title);
    const rt = this.win?.__WMC_GEMINI_RUNTIME__;
    if (rt && typeof rt.renameChatInSidebar === "function") {
      try {
        const localRes = await rt.renameChatInSidebar({ title, chatId, stepDelayMs: opts.stepDelayMs }, this.doc);
        if (localRes && (localRes.ok || localRes.sidebarMounted)) return localRes;
      } catch (_) {}
    }
    const messenger = this._resolveMessenger(ctrl);
    if (typeof messenger === "function") {
      try {
        const relayRes = await messenger({
          type: SprintCompletionAutomator.MSG_RENAME_CHAT_SIDEBAR,
          title,
          chatId,
          ...(Number.isFinite(Number(opts.stepDelayMs)) ? { stepDelayMs: Number(opts.stepDelayMs) } : {}),
        });
        if (relayRes && typeof relayRes === "object") return relayRes;
      } catch (err) {
        return { ok: false, renamed: false, sidebarMounted: false, chatId, title, reason: err?.message || "relay_error" };
      }
    }
    return { ok: false, renamed: false, sidebarMounted: false, chatId, title, reason: "sidebar_unavailable" };
  }

  /** Pins document.title to canonical sprint title and triggers Turn-1 sidebar rename sync. */
  async syncTitleForSprint(ctrl = null, opts = {}) {
    const title = String(opts.title || SprintCompletionAutomator.formatCanonicalTitle(opts.plan || ctrl?.state) || "").trim();
    const chatId = this._resolveChatId(ctrl, opts.chatId || opts.chat_id || "");
    if (!title) return { pinned: false, title: "", chatId, sidebar: { ok: false, skipped: true, reason: "empty_title" } };
    const pinRes = this.titlePin ? this.titlePin.pin(title) : { pinned: false, title };
    if (opts.syncSidebar === false) {
      return { ...pinRes, chatId, sidebar: { ok: false, skipped: true, reason: "disabled" } };
    }
    const sidebar = this.titlePin
      ? await this.titlePin.syncSidebarTitleOnce(title, {
        chatId,
        stepDelayMs: opts.stepDelayMs,
        force: Boolean(opts.force),
        ctrl,
      })
      : { ok: false, skipped: true, reason: "title_pin_unavailable" };
    return { ...pinRes, chatId, sidebar };
  }

  async _runFinalHarvestAndTitleSync(ctrl, { title, chatId, sprintId }) {
    const harvester = this._resolveHarvester(ctrl);
    const bridge = this._resolveBridge(ctrl);
    let harvestRes = null;
    if (harvester && typeof harvester.harvestFullChat === "function" && chatId) {
      try {
        harvestRes = await harvester.harvestFullChat({
          title,
          titleOverride: title,
          forceTitle: Boolean(title),
          sprintId: sprintId || null,
          url: this.win?.location?.href || `/app/${chatId}`,
        });
      } catch (err) {
        harvestRes = { ok: false, error: err?.message || String(err) };
      }
    }
    let diskTitleSynced = Boolean(harvestRes?.ok && title);
    if (!diskTitleSynced && title && chatId && typeof bridge?.archiveChat === "function") {
      try {
        const metaRes = await bridge.archiveChat({
          chat_id: chatId,
          title,
          canonical_title: title,
          force_title: true,
          sprint_id: sprintId || null,
          capture_source: "gemx_harvest",
          url: String(this.win?.location?.href || `https://gemini.google.com/app/${chatId}`),
          turns: [],
        });
        diskTitleSynced = Boolean(metaRes?.ok);
      } catch (_) {}
    }
    return { harvestOk: Boolean(harvestRes?.ok), harvestRes, diskTitleSynced };
  }

  /** Requests MV3 background worker to close the current Gemini worker tab. */
  async closeCurrentTab(ctrl = null, opts = {}) {
    const messenger = this._resolveMessenger(ctrl);
    if (typeof messenger !== "function") return { ok: false, closed: false, error: "Extension relay unavailable for tab close." };
    try {
      const res = await messenger({
        type: SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB,
        ...(opts.tabId ? { tabId: opts.tabId } : {}),
      });
      return res && typeof res === "object" ? res : { ok: false, closed: false, error: "Empty close-tab response." };
    } catch (err) {
      return { ok: false, closed: false, error: err?.message || String(err) };
    }
  }

  /** Runs idempotent end-of-sprint sidebar rename, final Harvest, title sync, and clean auto-close. */
  async runAutoFinish(ctrl, opts = {}) {
    const st = ctrl?.state || null;
    const status = String(st?.status || "").trim().toUpperCase();
    if (!SprintCompletionAutomator.isCompletionStatus(status)) {
      return { ok: false, skipped: true, reason: "non_terminal_status" };
    }
    const plan = st?.plan || null;
    const sprintId = String(plan?.sprint_id || "").trim();
    const chatId = this._resolveChatId(ctrl, opts.chatId || "");
    const title = String(opts.title || SprintCompletionAutomator.formatCanonicalTitle(plan || st) || "").trim();
    const dedupKey = `${sprintId || "sprint"}::${status}::${chatId || "root"}`;
    if (!opts.force && (this._processedKeys.has(dedupKey) || this._inFlightKeys.has(dedupKey))) {
      if (title) this.titlePin?.pin(title);
      return { ok: true, skipped: true, reason: "already_processed", title, chatId };
    }
    this._inFlightKeys.add(dedupKey);
    try {
      if (title) this.titlePin?.pin(title);
      const renameRes = title ? await this.renameChatInSidebar({ title, chatId, plan, stepDelayMs: opts.stepDelayMs }, ctrl) : { ok: false, skipped: true };
      const { harvestOk, harvestRes, diskTitleSynced } = await this._runFinalHarvestAndTitleSync(ctrl, { title, chatId, sprintId });
      this._processedKeys.add(dedupKey);
      const manualActions = typeof ctrl?.getManualActions === "function" ? ctrl.getManualActions() : st?.manualActions || plan?.manual_actions || [];
      let autoClosed = false;
      let closeRes = null;
      if (
        opts.allowAutoClose !== false &&
        this.autoCloseCleanWorkers &&
        harvestOk &&
        SprintCompletionAutomator.isCleanCompletedWorker(st, manualActions)
      ) {
        closeRes = await this.closeCurrentTab(ctrl);
        autoClosed = Boolean(closeRes?.ok && closeRes?.closed !== false);
      }
      const bits = [];
      if (renameRes?.renamed) bits.push(`renamed '${title}'`);
      else if (diskTitleSynced && title) bits.push(`synced title '${title}'`);
      if (harvestOk) bits.push(`harvested ${harvestRes?.turnCount ?? ""} turns`.trim());
      if (autoClosed) bits.push("closed clean worker tab");
      if (bits.length > 0 && opts.silent !== true) this.onNotify(`Sprint finisher: ${bits.join(" · ")}.`, false);
      return { ok: true, skipped: false, status, sprintId, chatId, title, renameRes, harvestOk, harvestRes, diskTitleSynced, autoClosed, closeRes };
    } finally {
      this._inFlightKeys.delete(dedupKey);
    }
  }

  /** Completes host gate if needed, runs final Harvest + canonical title sync, and closes tab. */
  async completeHarvestAndClose(ctrl, opts = {}) {
    if (!ctrl?.state) return { ok: false, closed: false, error: "No sprint controller state available." };
    const status = String(ctrl.state.status || "").trim().toUpperCase();
    if (status === "AWAITING_MANUAL_ACTIONS" && typeof ctrl.completeManualActionsGate === "function") {
      await ctrl.completeManualActionsGate(opts.reason || "Host actions verified via Complete, Harvest & Close Tab.");
    }
    const finishRes = await this.runAutoFinish(ctrl, { ...opts, force: true, allowAutoClose: false, silent: true });
    const canClose = Boolean(finishRes.harvestOk || opts.closeEvenIfHarvestFailed);
    if (!canClose) {
      const msg = `Harvest failed (${finishRes.harvestRes?.error || "unable to archive chat"}) — tab kept open to protect transcript.`;
      this.onNotify(msg, true);
      return { ok: false, closed: false, finishRes, error: msg };
    }
    const closeRes = await this.closeCurrentTab(ctrl, opts);
    const closed = Boolean(closeRes?.ok && closeRes?.closed !== false);
    if (!closed) this.onNotify(`Sprint harvested, but tab close failed: ${closeRes?.error || "unknown error"}`, true);
    return { ok: closed, closed, finishRes, closeRes };
  }

  /** Mounts the Complete, Harvest & Close Tab button and Auto-Close toggle into Sprint Drawer. */
  mountDrawerControls(drawerBodyEl, ctrl, opts = {}) {
    const doc = opts.doc || this.doc;
    if (!drawerBodyEl || !doc || typeof doc.createElement !== "function") return null;
    const prev = typeof drawerBodyEl.querySelector === "function"
      ? drawerBodyEl.querySelector(`#${SprintCompletionAutomator.FINISHER_BAR_ID}`)
      : null;
    if (prev && typeof prev.remove === "function") prev.remove();

    const bar = doc.createElement("div");
    bar.id = SprintCompletionAutomator.FINISHER_BAR_ID;
    bar.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border:1px solid rgba(148,163,184,0.28);border-radius:6px;background:rgba(15,23,42,0.55);";

    const lbl = doc.createElement("label");
    lbl.style.cssText = "display:inline-flex;align-items:center;gap:5px;font-size:11px;color:#cbd5e1;cursor:pointer;";
    const chk = doc.createElement("input");
    chk.type = "checkbox";
    chk.id = SprintCompletionAutomator.CHK_AUTO_CLOSE_WORKERS_ID;
    chk.checked = Boolean(this.autoCloseCleanWorkers);
    chk.addEventListener("change", () => {
      this.setAutoCloseCleanWorkers(Boolean(chk.checked), true).catch(() => {});
    });
    const txt = doc.createElement("span");
    txt.textContent = SprintCompletionAutomator.LABEL_AUTO_CLOSE_WORKERS;
    lbl.appendChild(chk);
    lbl.appendChild(txt);
    bar.appendChild(lbl);

    const status = String(ctrl?.state?.status || "").trim().toUpperCase();
    if (SprintCompletionAutomator.isCompletionStatus(status)) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.id = SprintCompletionAutomator.BTN_COMPLETE_HARVEST_CLOSE_ID;
      btn.className = "gx-btn ok";
      btn.textContent = SprintCompletionAutomator.LABEL_COMPLETE_HARVEST_CLOSE;
      btn.disabled = Boolean(this._busyButton);
      btn.addEventListener("click", async () => {
        if (this._busyButton) return;
        this._busyButton = true;
        btn.disabled = true;
        btn.textContent = "Harvesting & Closing...";
        try {
          await this.completeHarvestAndClose(ctrl, opts);
        } finally {
          this._busyButton = false;
          btn.disabled = false;
          btn.textContent = SprintCompletionAutomator.LABEL_COMPLETE_HARVEST_CLOSE;
        }
      });
      bar.appendChild(btn);
    }

    drawerBodyEl.appendChild(bar);
    SprintVcsReceiptView.mountReceipt(drawerBodyEl, ctrl, {
      doc,
      bridge: this._resolveBridge(ctrl),
      onNotify: this.onNotify,
      vcsSeal: opts.vcsSeal,
    });
    return bar;
  }

  /** Returns a zero-closure MAIN-world sidebar rename runner for MV3 executeScript fallback. */
  static getMainWorldSidebarRenameRunner() {
    return async function runSidebarRenameInMainWorld(arg) {
      const opts = arg && typeof arg === "object" ? arg : {};
      const win = typeof window !== "undefined" ? window : null;
      const doc = typeof document !== "undefined" ? document : win?.document || null;
      const rt = win?.__WMC_GEMINI_RUNTIME__;
      if (rt && typeof rt.renameChatInSidebar === "function") {
        return await rt.renameChatInSidebar(opts, doc);
      }
      const title = String(opts.title || "").trim();
      const chatId = String(opts.chatId || "").trim().toLowerCase();
      if (!title || !doc?.querySelectorAll) {
        return { ok: false, renamed: false, sidebarMounted: false, chatId, title, reason: !title ? "empty_title" : "no_document" };
      }
      const delayMs = Number.isFinite(Number(opts.stepDelayMs)) ? Math.max(0, Number(opts.stepDelayMs)) : 120;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const root = Array.from(doc.querySelectorAll("bard-sidenav, side-navigation-v2, mat-sidenav, nav, aside, .conversations-container") || [])
        .find((el) => el && !el.hidden && (!el.getBoundingClientRect || el.getBoundingClientRect().width > 0)) || null;
      if (!root) return { ok: false, renamed: false, sidebarMounted: false, chatId, title, reason: "sidebar_unmounted" };
      const rows = Array.from(root.querySelectorAll("a[href*='/app/'], .conversation-item, .conversation, [role='listitem'], li") || []);
      const hit = rows.find((el) => {
        const href = String(el.getAttribute?.("href") || el.querySelector?.("a[href]")?.getAttribute?.("href") || "").toLowerCase();
        return chatId ? href.includes("/app/" + chatId) : (el.getAttribute?.("aria-current") === "page" || el.getAttribute?.("aria-selected") === "true");
      }) || null;
      const rowEl = hit ? (hit.closest?.(".conversation-item, .conversation, [role='listitem'], li") || hit) : null;
      if (!rowEl) return { ok: false, renamed: false, sidebarMounted: true, chatId, title, reason: "chat_row_not_found" };
      const curTitle = String(rowEl.querySelector?.(".conversation-title, span")?.textContent || rowEl.textContent || "").replace(/\s+/g, " ").trim();
      if (curTitle === title) return { ok: true, renamed: false, alreadyCanonical: true, sidebarMounted: true, chatId, previousTitle: curTitle, title, reason: "already_canonical" };
      const moreBtn = Array.from(rowEl.querySelectorAll?.("button, [role='button']") || []).find((b) => /\b(?:more|options|menu|actions)\b|more_vert/i.test(`${b.getAttribute?.("aria-label") || ""} ${b.textContent || ""}`)) || null;
      if (!moreBtn) return { ok: false, renamed: false, sidebarMounted: true, chatId, previousTitle: curTitle, title, reason: "more_button_not_found" };
      moreBtn.click?.();
      await sleep(delayMs);
      const renameItem = Array.from(doc.querySelectorAll(".cdk-overlay-container button, [role='menuitem']") || []).find((b) => /^rename\b/i.test(String(b.textContent || b.getAttribute?.("aria-label") || "").trim())) || null;
      if (!renameItem) return { ok: false, renamed: false, sidebarMounted: true, chatId, previousTitle: curTitle, title, reason: "rename_menu_item_not_found" };
      renameItem.click?.();
      await sleep(delayMs);
      const dlg = Array.from(doc.querySelectorAll("mat-dialog-container, [role='dialog']") || []).find((d) => d && !d.hidden) || null;
      const inp = dlg?.querySelector?.("input:not([type='hidden']), textarea") || null;
      if (!dlg || !inp) return { ok: false, renamed: false, sidebarMounted: true, chatId, previousTitle: curTitle, title, reason: "rename_dialog_not_found" };
      inp.focus?.();
      inp.value = title;
      inp.dispatchEvent?.(new Event("input", { bubbles: true }));
      inp.dispatchEvent?.(new Event("change", { bubbles: true }));
      const saveBtn = Array.from(dlg.querySelectorAll("button") || []).find((b) => !b.disabled && String(b.getAttribute?.("role") || "").toLowerCase() !== "menuitem" && /^(?:rename|save|confirm|ok)\b/i.test(String(b.textContent || b.getAttribute?.("aria-label") || "").trim())) || null;
      if (saveBtn) saveBtn.click?.();
      await sleep(delayMs);
      return { ok: true, renamed: true, alreadyCanonical: false, sidebarMounted: true, chatId, previousTitle: curTitle, title, reason: "renamed" };
    };
  }

  /** Handles GEMX_CLOSE_CURRENT_TAB and GEMX_RENAME_CHAT_SIDEBAR in the MV3 service worker. */
  static handleBackgroundMessage(msg, sender, sendResponse, ctx = {}) {
    const type = String(msg?.type || "");
    if (type !== SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB && type !== SprintCompletionAutomator.MSG_RENAME_CHAT_SIDEBAR) {
      return false;
    }
    const chromeApi = ctx.chromeApi || globalThis.chrome;
    const tabId = Number(msg?.tabId ?? sender?.tab?.id);
    if (!Number.isInteger(tabId) || tabId <= 0) {
      sendResponse({ ok: false, error: "Valid sender tabId is required." });
      return false;
    }
    if (type === SprintCompletionAutomator.MSG_CLOSE_CURRENT_TAB) {
      if (!chromeApi?.tabs || typeof chromeApi.tabs.remove !== "function") {
        sendResponse({ ok: false, closed: false, error: "chrome.tabs.remove is unavailable." });
        return false;
      }
      Promise.resolve()
        .then(() => new Promise((resolve, reject) => {
          try {
            const ret = chromeApi.tabs.remove(tabId, () => {
              const err = chromeApi.runtime?.lastError;
              if (err) reject(new Error(err.message || String(err)));
              else resolve(true);
            });
            if (ret && typeof ret.then === "function") ret.then(() => resolve(true), reject);
          } catch (e) {
            reject(e);
          }
        }))
        .then(() => sendResponse({ ok: true, closed: true, tabId }))
        .catch((err) => sendResponse({ ok: false, closed: false, tabId, error: err?.message || String(err) }));
      return true;
    }
    const execFn = typeof ctx.executeInMainWorld === "function"
      ? ctx.executeInMainWorld
      : (tId, runner, payload) => GeminiPageRuntime.executeInMainWorld(tId, runner, payload, chromeApi?.scripting);
    Promise.resolve()
      .then(() => execFn(tabId, SprintCompletionAutomator.getMainWorldSidebarRenameRunner(), {
        title: String(msg?.title || "").trim(),
        chatId: String(msg?.chatId || "").trim().toLowerCase(),
        ...(Number.isFinite(Number(msg?.stepDelayMs)) ? { stepDelayMs: Number(msg.stepDelayMs) } : {}),
      }))
      .then((res) => sendResponse(res && typeof res === "object" ? res : { ok: false, renamed: false, reason: "empty_result" }))
      .catch((err) => sendResponse({ ok: false, renamed: false, error: err?.message || String(err) }));
    return true;
  }
}
