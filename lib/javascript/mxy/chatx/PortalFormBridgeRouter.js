/** MV3 service-worker router for portal form capture, chat linking, and Tier-2 auto-fill. */
import { PortalFormAssistOverlay } from "./PortalFormAssistOverlay.js";
import { PortalFormFiller } from "./PortalFormFiller.js";
import { PortalFormScraper } from "./PortalFormScraper.js";

/** Coordinates MV3 action, contextMenus, tab linking, and on-demand portal form scripts. */
export class PortalFormBridgeRouter {
  static STORAGE_KEY_LINKS = "wmcGemxPortalLinks_v1";
  static CONTEXT_MENU_ID = "wmc-chelax-capture-portal-form";
  static MSG = Object.freeze({
    LIST_PORTAL_TABS: "GEMX_PORTAL_LIST_TABS",
    CAPTURE_PORTAL_TAB: "GEMX_PORTAL_CAPTURE_TAB",
    PUSH_FORM_TO_PORTAL: "GEMX_PORTAL_PUSH_FORM",
    FILL_FIELDS: "GEMX_PORTAL_FILL_FIELDS",
    UNDO_FILL: "GEMX_PORTAL_UNDO_FILL",
    RECAPTURE_PAGE: "GEMX_PORTAL_RECAPTURE_PAGE",
    GET_PORTAL_LINK: "GEMX_PORTAL_GET_LINK",
    SET_PORTAL_LINK: "GEMX_PORTAL_SET_LINK",
    GRANT_COMPLETE: "GEMX_PORTAL_GRANT_COMPLETE",
  });

  /** Binds MV3 chrome APIs, fetch seam, and Gemini staging callbacks for portal form routing. */
  constructor(opts = {}) {
    this.chromeApi = opts.chromeApi !== undefined ? opts.chromeApi : globalThis.chrome || null;
    this.stageAndSendFn = typeof opts.stageAndSendFn === "function" ? opts.stageAndSendFn : null;
    this.executeAttachFn = typeof opts.executeAttachFn === "function" ? opts.executeAttachFn : null;
    this.fetchFn = typeof opts.fetchFn === "function" ? opts.fetchFn : globalThis.fetch;
    this.storageKey = String(opts.storageKey || PortalFormBridgeRouter.STORAGE_KEY_LINKS);
    this.grantTimeoutMs = Math.max(500, Number(opts.grantTimeoutMs) || 120000);
    this._cachedPromptText = "";
    this._pendingGrants = new Map();
    this._grantSeq = 0;
    this._installed = false;
  }

  /** Returns true when rawUrl is a capturable external HTTP(S) portal URL. */
  static isExternalPortalUrl(rawUrl = "") {
    const u = String(rawUrl || "").trim();
    if (!/^https?:\/\//i.test(u)) return false;
    return !/^https:\/\/gemini\.google\.com(?:\/|$)/i.test(u);
  }

  /** Derives a narrow https://host/* or http://host/* optional host permission pattern. */
  static toOriginPattern(rawUrl = "") {
    const clean = String(rawUrl || "").trim();
    if (!PortalFormBridgeRouter.isExternalPortalUrl(clean)) return "";
    try {
      const parsed = new URL(clean);
      return `${parsed.origin}/*`;
    } catch {
      return "";
    }
  }

  async _resolvePortalTabMeta(portalTabId, fallbackUrl = "", fallbackTitle = "") {
    const pid = Number(portalTabId);
    let url = String(fallbackUrl || "").trim();
    let title = String(fallbackTitle || "").trim();
    let windowId = null;
    const getTab = this.chromeApi?.tabs?.get;
    if (Number.isFinite(pid) && typeof getTab === "function") {
      const tab = await new Promise((resolve) => {
        try {
          const out = getTab.call(this.chromeApi.tabs, pid, (t) => {
            void this.chromeApi?.runtime?.lastError;
            resolve(t || null);
          });
          if (out && typeof out.then === "function") out.then((t) => resolve(t || null), () => resolve(null));
        } catch {
          resolve(null);
        }
      });
      if (tab) {
        if (tab.url) url = String(tab.url);
        if (tab.title) title = String(tab.title);
        if (tab.windowId !== undefined) windowId = tab.windowId;
      }
    }
    if (!url && Number.isFinite(pid)) {
      const prev = await this.getLink({ portalTabId: pid });
      if (prev?.portalUrl) url = prev.portalUrl;
      if (!title && prev?.portalTitle) title = prev.portalTitle;
    }
    return { url, title, windowId };
  }

  async _hasOriginPermission(originPattern) {
    const containsFn = this.chromeApi?.permissions?.contains;
    if (typeof containsFn !== "function") return true;
    return await new Promise((resolve) => {
      try {
        const out = containsFn.call(this.chromeApi.permissions, { origins: [originPattern] }, (ok) => {
          void this.chromeApi?.runtime?.lastError;
          resolve(Boolean(ok));
        });
        if (out && typeof out.then === "function") out.then((ok) => resolve(Boolean(ok)), () => resolve(false));
      } catch {
        resolve(false);
      }
    });
  }

  _resolvePendingGrant(grantId, outcome) {
    const rec = this._pendingGrants.get(grantId);
    if (!rec) return false;
    this._pendingGrants.delete(grantId);
    if (rec.timer) clearTimeout(rec.timer);
    rec.resolve(outcome);
    return true;
  }

  async _openGrantPopup(originPattern) {
    const api = this.chromeApi;
    const getUrl = api?.runtime?.getURL;
    const createWin = api?.windows?.create;
    if (typeof getUrl !== "function" || typeof createWin !== "function") {
      return { granted: false, error: `Site access required for ${originPattern} (popup API unavailable).` };
    }
    const grantId = `wmc_grant_${Date.now()}_${++this._grantSeq}`;
    const popupUrl = getUrl.call(
      api.runtime,
      `ext/portal_grant.html?grantId=${encodeURIComponent(grantId)}&origin=${encodeURIComponent(originPattern)}`
    );
    return await new Promise((resolve) => {
      const rec = {
        grantId,
        originPattern,
        windowId: null,
        resolve,
        timer: setTimeout(() => {
          this._resolvePendingGrant(grantId, { granted: false, error: `Timed out waiting for site access on ${originPattern}.` });
        }, this.grantTimeoutMs),
      };
      this._pendingGrants.set(grantId, rec);
      const onCreated = (win) => {
        const err = api.runtime?.lastError?.message || "";
        if (err || !win) {
          this._resolvePendingGrant(grantId, { granted: false, error: err || `Could not open permission prompt for ${originPattern}.` });
          return;
        }
        rec.windowId = win.id ?? null;
      };
      try {
        const out = createWin.call(api.windows, { url: popupUrl, type: "popup", width: 460, height: 270, focused: true }, onCreated);
        if (out && typeof out.then === "function") out.then(onCreated, (e) => this._resolvePendingGrant(grantId, { granted: false, error: String(e?.message || e) }));
      } catch (err) {
        this._resolvePendingGrant(grantId, { granted: false, error: String(err?.message || err) });
      }
    });
  }

  /** Verifies per-origin host permission and prompts once via extension popup when ungranted. */
  async ensureOriginPermission(rawUrl = "", opts = {}) {
    if (opts.fromActiveTab) return { ok: true, granted: true, via: "activeTab", originPattern: "" };
    const originPattern = PortalFormBridgeRouter.toOriginPattern(rawUrl);
    if (!originPattern) {
      return { ok: false, granted: false, permissionDenied: true, error: "Unsupported or non-HTTP(S) portal URL." };
    }
    if (await this._hasOriginPermission(originPattern)) {
      return { ok: true, granted: true, via: "existing", originPattern };
    }
    const popupRes = await this._openGrantPopup(originPattern);
    if (popupRes?.granted) {
      return { ok: true, granted: true, via: "popup", originPattern };
    }
    return {
      ok: false,
      granted: false,
      permissionDenied: true,
      originPattern,
      error: popupRes?.error || `Site access not granted for ${originPattern}.`,
    };
  }

  /** Registers MV3 action click, context menu, popup close, and tab-removal listeners. */
  install(chromeApi = this.chromeApi || globalThis.chrome) {
    this.chromeApi = chromeApi || this.chromeApi;
    if (this._installed || !this.chromeApi) return this;
    this._installed = true;
    const api = this.chromeApi;
    if (typeof api.contextMenus?.create === "function") {
      const createMenu = () => {
        try {
          api.contextMenus.create(
            {
              id: PortalFormBridgeRouter.CONTEXT_MENU_ID,
              title: "ChelaX: Capture Form to Gemini",
              contexts: ["page", "editable"],
              documentUrlPatterns: ["https://*/*", "http://*/*"],
            },
            () => { void api.runtime?.lastError; }
          );
        } catch {
          // Ignore duplicate context menu creation on hot worker wake.
        }
      };
      if (typeof api.contextMenus.remove === "function") {
        try {
          api.contextMenus.remove(PortalFormBridgeRouter.CONTEXT_MENU_ID, () => {
            void api.runtime?.lastError;
            createMenu();
          });
        } catch {
          createMenu();
        }
      } else {
        createMenu();
      }
    }
    api.contextMenus?.onClicked?.addListener?.((info, tab) => {
      if (info?.menuItemId !== PortalFormBridgeRouter.CONTEXT_MENU_ID || !tab?.id) return;
      this.capturePortalToGemini({ portalTabId: tab.id, portalUrl: tab.url || "", portalTitle: tab.title || "", fromActiveTab: true }).catch(() => {});
    });
    api.action?.onClicked?.addListener?.((tab) => {
      if (!tab?.id || !PortalFormBridgeRouter.isExternalPortalUrl(tab.url || "")) return;
      this.capturePortalToGemini({ portalTabId: tab.id, portalUrl: tab.url || "", portalTitle: tab.title || "", fromActiveTab: true }).catch(() => {});
    });
    api.tabs?.onRemoved?.addListener?.((tabId) => {
      this.pruneTabLink(tabId).catch(() => {});
    });
    api.windows?.onRemoved?.addListener?.((windowId) => {
      for (const [gid, rec] of this._pendingGrants.entries()) {
        if (rec.windowId !== null && Number(rec.windowId) === Number(windowId)) {
          this._resolvePendingGrant(gid, { granted: false, error: `Site access prompt closed for ${rec.originPattern}.` });
        }
      }
    });
    return this;
  }

  async _storageGet() {
    const st = this.chromeApi?.storage?.local;
    if (!st || typeof st.get !== "function") return { byPortal: {} };
    const raw = await new Promise((resolve) => {
      try {
        const res = st.get([this.storageKey], (items) => resolve(items || {}));
        if (res && typeof res.then === "function") res.then((v) => resolve(v || {}), () => resolve({}));
      } catch {
        resolve({});
      }
    });
    const rec = raw?.[this.storageKey];
    return rec && typeof rec === "object" && rec.byPortal ? rec : { byPortal: {} };
  }

  async _storageSet(data) {
    const st = this.chromeApi?.storage?.local;
    if (!st || typeof st.set !== "function") return;
    await new Promise((resolve) => {
      try {
        const res = st.set({ [this.storageKey]: data }, () => resolve());
        if (res && typeof res.then === "function") res.then(() => resolve(), () => resolve());
      } catch {
        resolve();
      }
    });
  }

  /** Persists a bidirectional portal-tab to Gemini-chat link in chrome.storage.local. */
  async linkPortalToGemini(portalTabId, geminiMeta = {}) {
    const pKey = String(portalTabId || "").trim();
    if (!pKey) return { ok: false, error: "Missing portalTabId." };
    const state = await this._storageGet();
    const prev = state.byPortal[pKey] || {};
    const entry = {
      portalTabId: Number(portalTabId),
      portalUrl: String(geminiMeta.portalUrl || prev.portalUrl || ""),
      portalTitle: String(geminiMeta.portalTitle || prev.portalTitle || ""),
      geminiTabId: geminiMeta.geminiTabId !== undefined ? Number(geminiMeta.geminiTabId) : prev.geminiTabId ?? null,
      chatScope: String(geminiMeta.chatScope || prev.chatScope || ""),
      title: String(geminiMeta.title || prev.title || ""),
      updatedAt: Date.now(),
    };
    state.byPortal[pKey] = entry;
    await this._storageSet(state);
    return { ok: true, link: entry };
  }

  /** Resolves the stored link record for a portal tabId or Gemini tabId. */
  async getLink({ portalTabId = null, geminiTabId = null } = {}) {
    const state = await this._storageGet();
    if (portalTabId !== null && portalTabId !== undefined) {
      return state.byPortal[String(portalTabId)] || null;
    }
    if (geminiTabId !== null && geminiTabId !== undefined) {
      const target = Number(geminiTabId);
      const matches = Object.values(state.byPortal).filter((e) => Number(e.geminiTabId) === target);
      matches.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
      return matches[0] || null;
    }
    return null;
  }

  /** Removes stored link records referencing a closed portal or Gemini tabId. */
  async pruneTabLink(tabId) {
    const numId = Number(tabId);
    if (!Number.isFinite(numId)) return { ok: true, pruned: 0 };
    const state = await this._storageGet();
    let pruned = 0;
    for (const [key, entry] of Object.entries(state.byPortal)) {
      if (Number(key) === numId || Number(entry?.geminiTabId) === numId) {
        delete state.byPortal[key];
        pruned += 1;
      }
    }
    if (pruned > 0) await this._storageSet(state);
    return { ok: true, pruned };
  }

  /** Lists open non-Gemini HTTP(S) portal tabs enriched with stored Gemini link metadata. */
  async listOpenPortalTabs() {
    const queryFn = this.chromeApi?.tabs?.query;
    if (typeof queryFn !== "function") return { ok: true, tabs: [] };
    const rawTabs = await new Promise((resolve) => {
      try {
        const res = queryFn.call(this.chromeApi.tabs, {}, (list) => resolve(Array.isArray(list) ? list : []));
        if (res && typeof res.then === "function") res.then((v) => resolve(Array.isArray(v) ? v : []), () => resolve([]));
      } catch {
        resolve([]);
      }
    });
    const state = await this._storageGet();
    const tabs = rawTabs
      .filter((t) => t?.id && PortalFormBridgeRouter.isExternalPortalUrl(t.url || ""))
      .map((t) => ({
        tabId: t.id,
        windowId: t.windowId ?? null,
        title: String(t.title || t.url || `Tab ${t.id}`),
        url: String(t.url || ""),
        active: Boolean(t.active),
        link: state.byPortal[String(t.id)] || null,
      }));
    return { ok: true, tabs };
  }

  async _execInTab(tabId, func, args = [], world = null) {
    const exec = this.chromeApi?.scripting?.executeScript;
    if (typeof exec !== "function") throw new Error("chrome.scripting.executeScript unavailable.");
    const spec = { target: { tabId: Number(tabId) }, func, args, ...(world ? { world } : {}) };
    const res = await exec.call(this.chromeApi.scripting, spec);
    const first = Array.isArray(res) ? res[0] : res;
    return first?.result !== undefined ? first.result : first;
  }

  /** Captures an optional visible-tab PNG attachment spec for visual portal context. */
  async captureVisibleTabPng(windowId = null) {
    const capFn = this.chromeApi?.tabs?.captureVisibleTab;
    if (typeof capFn !== "function") return null;
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const cb = (uri) => (this.chromeApi?.runtime?.lastError ? reject(new Error(this.chromeApi.runtime.lastError.message)) : resolve(uri));
        const out = capFn.call(this.chromeApi.tabs, windowId ?? undefined, { format: "png" }, cb);
        if (out && typeof out.then === "function") out.then(resolve, reject);
      });
      const match = String(dataUrl || "").match(/^data:(image\/png);base64,(.+)$/i);
      if (!match) return null;
      return { name: "portal_viewport.png", mimeType: "image/png", isBinary: true, base64: match[2] };
    } catch {
      return null;
    }
  }

  /** Loads portal_form_capture from bundled data/prompts_catalog.json with schema fallback. */
  async loadCapturePromptText() {
    if (this._cachedPromptText) return this._cachedPromptText;
    const getUrl = this.chromeApi?.runtime?.getURL;
    if (typeof getUrl === "function" && typeof this.fetchFn === "function") {
      try {
        const url = getUrl.call(this.chromeApi.runtime, "data/prompts_catalog.json");
        const resp = await this.fetchFn(url);
        if (resp?.ok) {
          const catalog = await resp.json();
          const entry = catalog?.prompts?.portal_form_capture;
          const body = typeof entry === "string" ? entry : entry?.text || entry?.body || entry?.content || "";
          if (String(body).trim()) {
            this._cachedPromptText = String(body).trim();
            return this._cachedPromptText;
          }
        }
      } catch {
        // Fall through to compact schema fallback.
      }
    }
    return (
      "Fill safe visible fields from portal_form_schema.txt using verified chat facts and emit one [FORM] JSON object " +
      "with schema_version, target_url, form_title, and fields array (field_id, selector, label, kind, value, max_chars, max_words, copy_only)."
    );
  }

  /** Scrapes a portal tab on demand, optionally captures PNG, links Gemini, and stages composer. */
  async capturePortalToGemini(req = {}) {
    const portalTabId = Number(req.portalTabId);
    if (!Number.isFinite(portalTabId)) return { ok: false, error: "Missing portalTabId." };
    const tabMeta = await this._resolvePortalTabMeta(portalTabId, req.portalUrl || "", req.portalTitle || "");
    const perm = await this.ensureOriginPermission(tabMeta.url, { fromActiveTab: Boolean(req.fromActiveTab) });
    if (!perm.ok) return perm;
    const scraped = await this._execInTab(portalTabId, PortalFormScraper.getInjectedScraperFn(), [{ maxFields: req.maxFields || 120 }]);
    if (!scraped || scraped.ok === false) {
      return { ok: false, error: scraped?.error || "Portal form scrape failed." };
    }
    const prevLink = await this.getLink({ portalTabId });
    const geminiTabId = req.geminiTabId ?? prevLink?.geminiTabId ?? null;
    const chatScope = String(req.chatScope || prevLink?.chatScope || "");
    const geminiTitle = String(req.geminiTitle || prevLink?.title || "");
    if (geminiTabId !== null) {
      await this.linkPortalToGemini(portalTabId, {
        portalUrl: scraped.url || tabMeta.url || "",
        portalTitle: scraped.title || tabMeta.title || "",
        geminiTabId,
        chatScope,
        title: geminiTitle,
      });
    }
    const fileSpecs = [
      { name: "portal_form_schema.txt", mimeType: "text/plain", content: JSON.stringify(scraped, null, 2) },
    ];
    if (req.includeScreenshot) {
      const pngSpec = await this.captureVisibleTabPng(req.windowId ?? tabMeta.windowId ?? null);
      if (pngSpec) fileSpecs.push(pngSpec);
    }
    const promptText = String(req.promptText || "").trim() || (await this.loadCapturePromptText());
    let staged = false;
    if (geminiTabId !== null && this.stageAndSendFn) {
      const res = await this.stageAndSendFn(
        { prompt: promptText, fileSpecs, shouldSend: Boolean(req.shouldSend), replaceDraft: Boolean(req.replaceDraft) },
        { tab: { id: Number(geminiTabId) } },
        this.chromeApi
      );
      staged = Boolean(res?.ok !== false);
    } else if (geminiTabId === null && this.executeAttachFn) {
      const res = await this.executeAttachFn(
        { target: "new", prompt: promptText, fileSpecs, shouldSend: Boolean(req.shouldSend) },
        { tab: { id: portalTabId } },
        this.chromeApi
      );
      staged = Boolean(res?.ok !== false);
      if (res?.targetTabId) {
        await this.linkPortalToGemini(portalTabId, {
          portalUrl: scraped.url || tabMeta.url || "",
          portalTitle: scraped.title || tabMeta.title || "",
          geminiTabId: res.targetTabId,
        });
      }
    }
    return { ok: true, portalTabId, geminiTabId, staged, screenshotAttached: fileSpecs.length > 1, scraped };
  }

  /** Injects the Shadow-DOM Portal Form Assist overlay into portalTabId with a FORM payload. */
  async pushFormToPortal(portalTabId, form = {}, opts = {}) {
    const pid = Number(portalTabId);
    if (!Number.isFinite(pid)) return { ok: false, error: "Missing portalTabId." };
    const tabMeta = await this._resolvePortalTabMeta(pid, opts.portalUrl || form?.target_url || "");
    const perm = await this.ensureOriginPermission(tabMeta.url, { fromActiveTab: Boolean(opts.fromActiveTab) });
    if (!perm.ok) return perm;
    const link = await this.getLink({ portalTabId: pid });
    const payload = {
      action: "mount",
      styles: PortalFormAssistOverlay.getStyles(),
      form,
      linkedChat: opts.linkedChat || (link ? { title: link.title, chatScope: link.chatScope } : null),
      undoAvailable: Boolean(opts.undoAvailable),
    };
    const res = await this._execInTab(pid, PortalFormAssistOverlay.getInjectedOverlayFn(), [payload]);
    if (opts.focusPortalTab && typeof this.chromeApi?.tabs?.update === "function") {
      try { await this.chromeApi.tabs.update(pid, { active: true }); } catch {}
    }
    return { ok: Boolean(res?.ok !== false), portalTabId: pid, ...(res || {}) };
  }

  /** Runs PortalFormFiller fill or undo in MAIN world inside portalTabId for React/Angular sync. */
  async runFillerInPortal(portalTabId, action = "fill", fields = [], opts = {}) {
    const pid = Number(portalTabId);
    if (!Number.isFinite(pid)) return { ok: false, error: "Missing portalTabId." };
    const tabMeta = await this._resolvePortalTabMeta(pid, opts.portalUrl || "");
    const perm = await this.ensureOriginPermission(tabMeta.url, { fromActiveTab: Boolean(opts.fromActiveTab) });
    if (!perm.ok) return perm;
    const req = action === "undo" ? { action: "undo" } : { action: "fill", fields: Array.isArray(fields) ? fields : [] };
    const res = await this._execInTab(pid, PortalFormFiller.getInjectedFillerFn(), [req], "MAIN");
    return res && typeof res === "object" ? res : { ok: false, error: "Empty filler result." };
  }

  /** Dispatches portal form MV3 runtime messages, returning true/false if handled or null. */
  handleBackgroundMessage(msg, sender, sendResponse) {
    if (!msg || typeof msg !== "object") return null;
    const M = PortalFormBridgeRouter.MSG;
    const reply = (promise) => {
      Promise.resolve(promise)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    };
    const senderTabId = sender?.tab?.id ?? msg.tabId ?? null;
    if (msg.type === M.GRANT_COMPLETE) {
      const matched = this._resolvePendingGrant(String(msg.grantId || ""), {
        granted: Boolean(msg.granted),
        error: String(msg.error || ""),
      });
      sendResponse({ ok: true, matched });
      return false;
    }
    if (msg.type === M.LIST_PORTAL_TABS) return reply(this.listOpenPortalTabs());
    if (msg.type === M.GET_PORTAL_LINK) {
      return reply(this.getLink({ portalTabId: msg.portalTabId, geminiTabId: msg.geminiTabId ?? senderTabId }).then((link) => ({ ok: true, link })));
    }
    if (msg.type === M.SET_PORTAL_LINK) {
      return reply(this.linkPortalToGemini(msg.portalTabId, { ...msg, geminiTabId: msg.geminiTabId ?? senderTabId }));
    }
    if (msg.type === M.CAPTURE_PORTAL_TAB) {
      return reply(this.capturePortalToGemini({ ...msg, geminiTabId: msg.geminiTabId ?? senderTabId }));
    }
    if (msg.type === M.PUSH_FORM_TO_PORTAL) {
      return reply(this.pushFormToPortal(msg.portalTabId, msg.form, { portalUrl: msg.portalUrl || "", linkedChat: msg.linkedChat, focusPortalTab: msg.focusPortalTab !== false }));
    }
    if (msg.type === M.FILL_FIELDS) {
      return reply(this.runFillerInPortal(msg.portalTabId ?? senderTabId, "fill", msg.fields, { portalUrl: sender?.tab?.url || msg.portalUrl || "" }));
    }
    if (msg.type === M.UNDO_FILL) {
      return reply(this.runFillerInPortal(msg.portalTabId ?? senderTabId, "undo", [], { portalUrl: sender?.tab?.url || msg.portalUrl || "" }));
    }
    if (msg.type === M.RECAPTURE_PAGE) {
      return reply(this.capturePortalToGemini({ portalTabId: msg.portalTabId ?? senderTabId, portalUrl: sender?.tab?.url || msg.portalUrl || "", includeScreenshot: Boolean(msg.includeScreenshot) }));
    }
    return null;
  }
}
