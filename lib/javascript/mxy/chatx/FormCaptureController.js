/** Gemini-side controller for Capture Page modal, portal linking, and [FORM] cards. */
/** Gemini-side controller for Capture Page modal, portal linking, and [FORM] cards. */
import { PromptCatalog } from "../core/prompts/PromptCatalog.js";
import { GemxConfig } from "./GemxConfig.js";
import { PortalFormAssistOverlay } from "./PortalFormAssistOverlay.js";

/** Coordinates Capture Page triggers and in-page [FORM] Mode B cards on Gemini tabs. */
export class FormCaptureController {
  static PROMPT_TEMPLATE_NAME = "portal_form_capture";
  static MODAL_ID = "wmc-gemx-form-capture-modal";
  static MSG = Object.freeze({
    LIST_PORTAL_TABS: "GEMX_PORTAL_LIST_TABS",
    CAPTURE_PORTAL_TAB: "GEMX_PORTAL_CAPTURE_TAB",
    PUSH_FORM_TO_PORTAL: "GEMX_PORTAL_PUSH_FORM",
    GET_PORTAL_LINK: "GEMX_PORTAL_GET_LINK",
    SET_PORTAL_LINK: "GEMX_PORTAL_SET_LINK",
  });
  static DEFAULT_PROMPT_FALLBACK =
    "Fill safe visible fields from portal_form_schema.txt using verified chat facts and emit one [FORM] JSON object " +
    "with schema_version, target_url, form_title, and fields array (field_id, selector, label, kind, value, max_chars, max_words, copy_only).";

  /** Initializes FormCaptureController with runtime messaging, bridge, and HUD callbacks. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.bridge = opts.bridge || null;
    this.runtimeMessenger = typeof opts.runtimeMessenger === "function" ? opts.runtimeMessenger : null;
    this.promptResolver = typeof opts.promptResolver === "function" ? opts.promptResolver : null;
    this.getPathScope = typeof opts.getPathScope === "function" ? opts.getPathScope : () => this.win?.location?.pathname || "/app";
    this.getTitle = typeof opts.getTitle === "function" ? opts.getTitle : () => String(this.doc?.title || "Gemini Chat");
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : () => {};
    this.selectedPortalTabId = null;
    this.includeScreenshot = false;
    this.lastPortalTabs = [];
    this.cardStates = new Map();
  }

  /** Parses and validates one [FORM] JSON payload into a normalized form descriptor. */
  static parseFormDirectiveJson(rawJsonText = "") {
    let trimmed = String(rawJsonText || "").trim();
    if (!trimmed) return { ok: false, form: null, error: "Empty [FORM] JSON payload." };
    const fence = trimmed.match(/^`{3,6}[a-z0-9_-]*\n([\s\S]*?)\n`{3,6}$/i);
    if (fence) trimmed = fence[1].trim();
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, form: null, error: "Invalid [FORM] JSON: " + String(err?.message || err) };
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return { ok: false, form: null, error: "[FORM] payload must be a JSON object." };
    }
    if (!Array.isArray(obj.fields) || obj.fields.length === 0) {
      return { ok: false, form: null, error: "[FORM] payload requires a non-empty fields array." };
    }
    const fields = [];
    for (let i = 0; i < obj.fields.length; i += 1) {
      const f = obj.fields[i];
      if (!f || typeof f !== "object" || (!String(f.field_id || "").trim() && !String(f.selector || "").trim())) {
        return { ok: false, form: null, error: "[FORM] fields[" + i + "] requires field_id or selector." };
      }
      const kind = String(f.kind || "text").trim().toLowerCase();
      fields.push({
        ...f,
        field_id: String(f.field_id || f.selector).trim(),
        selector: String(f.selector || "").trim(),
        label: String(f.label || f.field_id || f.selector).trim(),
        kind,
        copy_only: Boolean(f.copy_only) || kind === "copy_only",
      });
    }
    return {
      ok: true,
      error: null,
      form: {
        schema_version: Number(obj.schema_version) || 1,
        target_url: String(obj.target_url || obj.url || "").trim(),
        form_title: String(obj.form_title || obj.title || "Portal Form").trim(),
        non_disk: true,
        fields,
      },
    };
  }

  /** Extracts parsed [FORM] payload(s) from a Mode B capture block descriptor. */
  static extractFormPayloads(block = {}) {
    const rawList = Array.isArray(block?.formPayloads) && block.formPayloads.length > 0
      ? block.formPayloads
      : GemxConfig.inspectCapturePayload(String(block?.rawText || "")).formPayloads || [];
    return rawList.map((raw) => ({
      rawText: raw,
      ...FormCaptureController.parseFormDirectiveJson(raw),
    }));
  }

  async _sendRuntime(msg) {
    if (this.runtimeMessenger) return await this.runtimeMessenger(msg);
    if (globalThis.chrome?.runtime?.sendMessage) {
      return await new Promise((resolve) => {
        try {
          globalThis.chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false, error: "Empty response." }));
        } catch (err) {
          resolve({ ok: false, error: String(err?.message || err) });
        }
      });
    }
    return { ok: false, error: "Extension runtime messenger unavailable." };
  }

  /** Resolves the portal_form_capture template from PromptCatalog or bridge with schema fallback. */
  async loadCapturePromptText() {
    const key = FormCaptureController.PROMPT_TEMPLATE_NAME;
    if (this.promptResolver) {
      try {
        const resolved = await this.promptResolver(key);
        if (typeof resolved === "string" && resolved.trim()) return resolved.trim();
      } catch {
        // Fall through to PromptCatalog and bridge lookups.
      }
    }
    try {
      const fromCatalog = PromptCatalog.getTemplate(key, { strict: false });
      if (typeof fromCatalog === "string" && fromCatalog.trim()) return fromCatalog.trim();
    } catch {
      // PromptCatalog may be cold in isolated tests; try bridge next.
    }
    if (typeof this.bridge?.getPrompts === "function") {
      try {
        const res = await this.bridge.getPrompts();
        const promptsMap = res?.data?.prompts || res?.prompts || null;
        if (res?.ok && res?.data?.prompts) {
          try { PromptCatalog.setCatalog(res.data); } catch {}
        }
        const entry = promptsMap?.[key];
        const body = typeof entry === "string" ? entry : entry?.text || entry?.body || entry?.content || "";
        if (String(body).trim()) return String(body).trim();
      } catch {
        // Fall through to compact schema fallback.
      }
    }
    return FormCaptureController.DEFAULT_PROMPT_FALLBACK;
  }

  /** Queries the background router for open external portal tabs and caches them. */
  async listPortalTabs() {
    const res = await this._sendRuntime({ type: FormCaptureController.MSG.LIST_PORTAL_TABS });
    if (res?.ok && Array.isArray(res.tabs)) {
      this.lastPortalTabs = res.tabs;
      if (!this.selectedPortalTabId && res.tabs.length > 0) {
        const linked = res.tabs.find((t) => t.link?.chatScope === this.getPathScope());
        this.selectedPortalTabId = (linked || res.tabs[0]).tabId;
      }
      return { ok: true, tabs: res.tabs };
    }
    return { ok: false, tabs: [], error: res?.error || "Failed listing open portal tabs." };
  }

  /** Scrapes portalTabId via background router, links it to this chat, and stages composer. */
  async capturePortalTab(portalTabId, opts = {}) {
    const pid = Number(portalTabId ?? this.selectedPortalTabId);
    if (!Number.isFinite(pid)) {
      const msg = "Select an open external portal tab to capture.";
      this.onNotify(msg, true);
      return { ok: false, error: msg };
    }
    this.selectedPortalTabId = pid;
    const tabInfo = this.lastPortalTabs.find((t) => Number(t.tabId) === pid) || null;
    const includeScreenshot = opts.includeScreenshot !== undefined ? Boolean(opts.includeScreenshot) : this.includeScreenshot;
    const promptText = String(opts.promptText || "").trim() || (await this.loadCapturePromptText());
    const res = await this._sendRuntime({
      type: FormCaptureController.MSG.CAPTURE_PORTAL_TAB,
      portalTabId: pid,
      portalUrl: String(opts.portalUrl || tabInfo?.url || ""),
      portalTitle: String(opts.portalTitle || tabInfo?.title || ""),
      includeScreenshot,
      chatScope: this.getPathScope(),
      geminiTitle: this.getTitle(),
      promptText,
      shouldSend: Boolean(opts.shouldSend),
    });
    if (res?.ok) {
      const n = Number(res?.scraped?.total_fields ?? 0);
      this.onNotify("Captured " + n + " form field(s)" + (res.screenshotAttached ? " + PNG" : "") + " into composer.", false);
    } else if (res?.permissionDenied) {
      this.onNotify("Site access denied: " + (res.error || "approve the permission popup to capture this portal."), true);
    } else {
      this.onNotify("Portal form capture failed: " + (res?.error || "unknown error"), true);
    }
    return res;
  }

  /** Pushes a validated [FORM] directive to the Shadow-DOM Form Assist overlay on portalTabId. */
  async pushFormToPortal(portalTabId, form, opts = {}) {
    const pid = Number(portalTabId ?? this.selectedPortalTabId);
    if (!Number.isFinite(pid)) {
      const msg = "Select a target portal tab before pushing [FORM].";
      this.onNotify(msg, true);
      return { ok: false, error: msg };
    }
    this.selectedPortalTabId = pid;
    const tabInfo = this.lastPortalTabs.find((t) => Number(t.tabId) === pid) || null;
    const res = await this._sendRuntime({
      type: FormCaptureController.MSG.PUSH_FORM_TO_PORTAL,
      portalTabId: pid,
      portalUrl: String(opts.portalUrl || tabInfo?.url || form?.target_url || ""),
      form,
      linkedChat: { chatScope: this.getPathScope(), title: this.getTitle() },
      focusPortalTab: opts.focusPortalTab !== false,
    });
    if (res?.ok) {
      this.onNotify("Pushed " + (form?.fields?.length || 0) + " field(s) to Portal Form Assist.", false);
    } else if (res?.permissionDenied) {
      this.onNotify("Site access denied: " + (res.error || "approve the permission popup to push form assist."), true);
    } else {
      this.onNotify("Push to Portal Assist failed: " + (res?.error || "unknown error"), true);
    }
    return res;
  }

  _mk(doc, tag, cls = "", text = "") {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  }

  _populateTabSelect(selEl, tabs) {
    selEl.textContent = "";
    if (!tabs || tabs.length === 0) {
      const opt = this._mk(selEl.ownerDocument || this.doc, "option", "", "No external portal tabs open");
      opt.value = "";
      selEl.appendChild(opt);
      return;
    }
    for (const t of tabs) {
      const opt = this._mk(selEl.ownerDocument || this.doc, "option", "", (t.title || t.url || "Tab " + t.tabId).slice(0, 72));
      opt.value = String(t.tabId);
      if (Number(t.tabId) === Number(this.selectedPortalTabId)) opt.selected = true;
      selEl.appendChild(opt);
    }
  }

  /** Opens an in-page Capture Page modal allowing portal tab selection and PNG toggle. */
  async openCaptureModal(doc = this.doc) {
    if (!doc || typeof doc.createElement !== "function") return { ok: false, error: "Document unavailable." };
    doc.getElementById?.(FormCaptureController.MODAL_ID)?.remove?.();
    const listRes = await this.listPortalTabs();
    const host = this._mk(doc, "div", "gx-form-capture-modal");
    host.id = FormCaptureController.MODAL_ID;
    host.setAttribute("data-gemx-injected", "1");
    host.style.cssText =
      "position:fixed;top:64px;right:20px;z-index:2147483644;width:min(380px,calc(100vw - 32px));" +
      "background:#0f172a;color:#e2e8f0;border:1px solid #475569;border-radius:10px;padding:12px;" +
      "box-shadow:0 12px 28px rgba(0,0,0,0.45);display:flex;flex-direction:column;gap:8px;font-family:sans-serif;font-size:12px;";
    const hdr = this._mk(doc, "div");
    hdr.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
    hdr.appendChild(this._mk(doc, "strong", "", "Capture External Portal Form"));
    const btnClose = this._mk(doc, "button", "gx-btn", "Close");
    btnClose.setAttribute("data-action", "close-modal");
    btnClose.addEventListener("click", () => host.remove?.());
    hdr.appendChild(btnClose);
    host.appendChild(hdr);

    const sel = this._mk(doc, "select", "gx-sel");
    sel.setAttribute("data-role", "portal-tab-select");
    this._populateTabSelect(sel, listRes.tabs);
    sel.addEventListener("change", () => { this.selectedPortalTabId = Number(sel.value) || null; });
    host.appendChild(sel);

    const pngRow = this._mk(doc, "label");
    pngRow.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;";
    const chkPng = doc.createElement("input");
    chkPng.type = "checkbox";
    chkPng.checked = Boolean(this.includeScreenshot);
    chkPng.setAttribute("data-role", "include-png");
    chkPng.addEventListener("change", () => { this.includeScreenshot = Boolean(chkPng.checked); });
    pngRow.appendChild(chkPng);
    pngRow.appendChild(this._mk(doc, "span", "", "Attach visible viewport PNG screenshot"));
    host.appendChild(pngRow);

    const statusEl = this._mk(doc, "div", "gx-form-capture-status", "");
    statusEl.style.cssText = "font-size:11px;color:#93c5fd;min-height:14px;";
    host.appendChild(statusEl);

    const actions = this._mk(doc, "div");
    actions.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
    const btnRefresh = this._mk(doc, "button", "gx-btn", "Refresh Tabs");
    btnRefresh.setAttribute("data-action", "refresh-tabs");
    btnRefresh.addEventListener("click", async () => {
      const next = await this.listPortalTabs();
      this._populateTabSelect(sel, next.tabs);
    });
    const btnCapture = this._mk(doc, "button", "gx-btn active", "Capture & Stage");
    btnCapture.setAttribute("data-action", "capture-stage");
    btnCapture.addEventListener("click", async () => {
      const targetId = Number(sel.value) || this.selectedPortalTabId;
      btnCapture.disabled = true;
      statusEl.textContent = "Capturing form (approve site access popup if prompted)...";
      const capRes = await this.capturePortalTab(targetId, { includeScreenshot: Boolean(chkPng.checked) });
      btnCapture.disabled = false;
      if (capRes?.ok) host.remove?.();
      else statusEl.textContent = capRes?.error || "Capture failed.";
    });
    actions.appendChild(btnCapture);
    actions.appendChild(btnRefresh);
    host.appendChild(actions);
    (doc.body || doc.documentElement)?.appendChild?.(host);
    return { ok: true, modal: host, tabCount: listRes.tabs.length };
  }

  /** Renders an in-page [FORM] Mode B card below bottomBar without routing to disk /ingest. */
  renderFormCard(doc, block, anchorEl, onStateChange = null) {
    if (!doc || !block) return null;
    const parsedList = FormCaptureController.extractFormPayloads(block);
    const first = parsedList[0] || { ok: false, form: null, rawText: "", error: "No [FORM] payload found." };
    const card = this._mk(doc, "div", "gx-form-card");
    card.setAttribute("data-gemx-injected", "1");
    card.setAttribute("data-form-block-id", String(block.blockId || ""));
    card.style.cssText =
      "margin-top:6px;padding:8px 10px;border-radius:8px;background:rgba(15,23,42,0.92);" +
      "border:1px solid rgba(56,189,248,0.45);color:#e2e8f0;display:flex;flex-direction:column;gap:6px;font-size:11.5px;";

    if (!first.ok || !first.form) {
      card.appendChild(this._mk(doc, "div", "", "FORM directive error: " + (first.error || "Invalid JSON")));
      anchorEl?.appendChild?.(card);
      return card;
    }
    const form = first.form;
    const ariaCount = form.fields.filter((f) => f.copy_only).length;
    const safeCount = form.fields.length - ariaCount;
    const titleLine = this._mk(
      doc,
      "div",
      "",
      "FORM: " + form.form_title + " · " + form.fields.length + " field(s) (" + safeCount + " auto-fill, " + ariaCount + " ARIA copy)"
    );
    titleLine.style.fontWeight = "700";
    card.appendChild(titleLine);

    const row = this._mk(doc, "div");
    row.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;";
    const sel = this._mk(doc, "select", "gx-sel");
    sel.setAttribute("data-role", "form-target-tab");
    this._populateTabSelect(sel, this.lastPortalTabs);
    sel.addEventListener("change", () => { this.selectedPortalTabId = Number(sel.value) || null; });
    row.appendChild(sel);

    const status = this._mk(doc, "span", "", this.cardStates.get(block.blockId)?.status || "");
    const btnPush = this._mk(doc, "button", "gx-btn active", "Push to Portal Assist");
    btnPush.setAttribute("data-action", "push-portal");
    btnPush.addEventListener("click", async () => {
      if (this.lastPortalTabs.length === 0) {
        const listed = await this.listPortalTabs();
        this._populateTabSelect(sel, listed.tabs);
      }
      const targetId = Number(sel.value) || this.selectedPortalTabId;
      const res = await this.pushFormToPortal(targetId, form);
      const stMsg = res?.ok ? "Pushed to tab #" + targetId : "Push failed: " + (res?.error || "error");
      this.cardStates.set(block.blockId, { status: stMsg, pushed: Boolean(res?.ok) });
      status.textContent = stMsg;
      onStateChange?.();
    });

    const btnCopy = this._mk(doc, "button", "gx-btn", "Copy JSON");
    btnCopy.setAttribute("data-action", "copy-form-json");
    btnCopy.addEventListener("click", async () => {
      const jsonOut = JSON.stringify(form, null, 2);
      const res = await PortalFormAssistOverlay.copyValue(jsonOut, { doc });
      status.textContent = res?.ok ? "Copied FORM JSON." : "Copy failed.";
    });

    row.appendChild(btnPush);
    row.appendChild(btnCopy);
    card.appendChild(row);
    card.appendChild(status);
    anchorEl?.appendChild?.(card);
    return card;
  }
}
