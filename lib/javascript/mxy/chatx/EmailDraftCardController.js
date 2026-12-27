/** Human-gated editable Mode B [EMAIL_DRAFT] Shadow-DOM card controller. */

import { SelectionGuard } from "./SelectionGuard.js";

const EMAIL_DRAFT_RE = /\[EMAIL_DRAFT\]([\s\S]*?)\[\/EMAIL_DRAFT\]/gi;
const VALID_STAGE_MODES = new Set(["imap_or_eml", "imap", "eml"]);
const FORBIDDEN_KEYS = new Set([
  "send", "auto_send", "autosend", "smtp", "smtp_host",
  "smtp_port", "smtp_user", "smtp_password", "expunge", "auto_yolo",
]);
const DEFAULT_SETUP_CMD = "python3 core/bin/init_mail_credentials.py --init";

/** Coordinates strictly human-gated editable [EMAIL_DRAFT] cards via POST /email-draft. */
export class EmailDraftCardController {
  static PANEL_CLASS = "gx-email-draft-host";
  static STAGE_IMAP_LABEL = "📥 Stage IMAP Draft";
  static STAGE_EML_LABEL = "💾 Save .eml Only";
  static COPY_BODY_LABEL = "📋 Copy Body";

  /** Initializes bridge, account cache, notification hook, and per-card state map. */
  constructor(opts = {}) {
    this.bridge = opts.bridge || null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : () => {};
    this.copyFn = typeof opts.copyFn === "function" ? opts.copyFn : SelectionGuard.copyText;
    this.cardStates = new Map();
    this.accountsCache = null;
    this.accountsPromise = null;
  }

  /** Hardcoded false: Mode B [EMAIL_DRAFT] MUST NEVER auto-run under any mode. */
  shouldAutoEvaluateBlock(_turn, _block, _isLastTurn, _bridgeOnline, _compactedDetected) {
    return false;
  }

  static _normalizeAddresses(rawVal, required = false) {
    if (rawVal === undefined || rawVal === null || rawVal === "") {
      return required ? { list: null, error: "[EMAIL_DRAFT] field 'to' is required." } : { list: [], error: null };
    }
    const items = typeof rawVal === "string"
      ? rawVal.split(",").map((s) => s.trim()).filter(Boolean)
      : Array.isArray(rawVal)
        ? rawVal.map((s) => String(s || "").trim()).filter(Boolean)
        : null;
    if (!items) return { list: null, error: "[EMAIL_DRAFT] recipient field must be string or list." };
    if (required && !items.length) return { list: null, error: "[EMAIL_DRAFT] field 'to' must be non-empty." };
    for (const addr of items) {
      if (!addr.includes("@") || /[\r\n]/.test(addr)) {
        return { list: null, error: `[EMAIL_DRAFT] invalid email address: ${addr}` };
      }
    }
    return { list: items, error: null };
  }

  static _parseSingleDraft(rawBody) {
    const text = String(rawBody || "").trim();
    if (!text) return { draft: null, error: "Empty [EMAIL_DRAFT] block." };
    let obj;
    try {
      obj = JSON.parse(text);
    } catch (err) {
      return { draft: null, error: `Invalid JSON in [EMAIL_DRAFT]: ${err?.message || String(err)}` };
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return { draft: null, error: "[EMAIL_DRAFT] payload must be a JSON object." };
    }
    for (const key of Object.keys(obj)) {
      const low = String(key).trim().toLowerCase();
      if (FORBIDDEN_KEYS.has(low) || low.includes("smtp")) {
        return {
          draft: null,
          error: `Forbidden key '${key}' in [EMAIL_DRAFT]: only human-gated Drafts or .eml staging is allowed.`,
        };
      }
    }
    const toRes = EmailDraftCardController._normalizeAddresses(obj.to, true);
    if (toRes.error) return { draft: null, error: toRes.error };
    const ccRes = EmailDraftCardController._normalizeAddresses(obj.cc, false);
    if (ccRes.error) return { draft: null, error: ccRes.error };
    const subject = String(obj.subject || "").trim();
    if (!subject || /[\r\n]/.test(subject)) {
      return { draft: null, error: "[EMAIL_DRAFT] requires a single-line 'subject'." };
    }
    const bodyMd = String(obj.body_md || "").trim();
    if (!bodyMd) return { draft: null, error: "[EMAIL_DRAFT] requires a non-empty 'body_md'." };
    const stageMode = String(obj.stage_mode || "imap_or_eml").trim().toLowerCase();
    if (!VALID_STAGE_MODES.has(stageMode)) {
      return { draft: null, error: `[EMAIL_DRAFT] invalid stage_mode '${stageMode}'.` };
    }
    const refs = Array.isArray(obj.references)
      ? obj.references.map((r) => String(r || "").trim()).filter(Boolean)
      : typeof obj.references === "string"
        ? obj.references.split(/\s+/).map((r) => r.trim()).filter(Boolean)
        : [];
    const forb = Array.isArray(obj.forbidden_terms)
      ? obj.forbidden_terms.map((t) => String(t || "").trim()).filter(Boolean)
      : [];
    return {
      draft: {
        account: String(obj.account || "").trim(),
        to: toRes.list,
        cc: ccRes.list,
        subject,
        body_md: bodyMd,
        in_reply_to: String(obj.in_reply_to || "").trim(),
        references: refs,
        slug: String(obj.slug || "").trim(),
        forbidden_terms: forb,
        stage_mode: stageMode,
      },
      error: null,
    };
  }

  /** Parses Mode B [EMAIL_DRAFT] JSON blocks and rejects forbidden send/SMTP keys. */
  static parseBlockEmailDraftInfo(block) {
    const rawText = typeof block === "string" ? block : String(block?.rawText || "");
    const drafts = [];
    const errors = [];
    const re = new RegExp(EMAIL_DRAFT_RE.source, "gi");
    let m;
    while ((m = re.exec(rawText)) !== null) {
      const { draft, error } = EmailDraftCardController._parseSingleDraft(m[1]);
      if (error) errors.push(error);
      else if (draft) drafts.push(draft);
    }
    return {
      hasEmailDraft: drafts.length > 0 || errors.length > 0,
      drafts,
      errors,
      primary: drafts[0] || null,
    };
  }

  /** Returns isolated Shadow-DOM CSS rules for editable [EMAIL_DRAFT] cards. */
  static getStyles() {
    return [
      ".gx-ed-card{font:12px/1.4 system-ui,sans-serif;background:#161b22;color:#e6edf3;border:1px solid #30363d;border-radius:8px;padding:10px;margin-top:6px}",
      ".gx-ed-hdr{display:flex;justify-content:space-between;align-items:center;font-weight:600;margin-bottom:6px;color:#f0b429}",
      ".gx-ed-grid{display:grid;grid-template-columns:64px 1fr;gap:5px 8px;align-items:center}",
      ".gx-ed-lbl{font-size:11px;color:#8b949e}",
      ".gx-ed-in,.gx-ed-sel,.gx-ed-ta{width:100%;box-sizing:border-box;background:#0d1117;color:#e6edf3;border:1px solid #30363d;border-radius:4px;padding:4px 6px;font:12px/1.35 ui-monospace,monospace}",
      ".gx-ed-ta{min-height:108px;resize:vertical;margin-top:6px}",
      ".gx-ed-hint{margin-top:6px;padding:5px 7px;background:#2b2111;border:1px solid #9e6a03;border-radius:4px;color:#f2cc60;font-size:11px}",
      ".gx-ed-err{margin-top:6px;padding:6px 8px;background:#3a1619;border:1px solid #f85149;border-radius:4px;color:#ffa198;font-size:11px}",
      ".gx-ed-ok{margin-top:6px;padding:6px 8px;background:#122d1e;border:1px solid #2ea043;border-radius:4px;color:#7ee787;font-size:11px}",
      ".gx-ed-bar{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}",
      ".gx-ed-btn{cursor:pointer;border:1px solid #30363d;border-radius:5px;padding:4px 9px;background:#21262d;color:#e6edf3;font-size:12px}",
      ".gx-ed-btn.primary{background:#1f6feb;border-color:#388bfd;color:#fff}",
      ".gx-ed-btn:disabled{opacity:.5;cursor:not-allowed}",
    ].join("\n");
  }

  /** Creates or updates mutable editable card state for a Mode B [EMAIL_DRAFT] block. */
  ensureCardState(block) {
    const blockId = String(block?.blockId || "email_draft_0");
    const info = EmailDraftCardController.parseBlockEmailDraftInfo(block);
    const p = info.primary;
    const prev = this.cardStates.get(blockId);
    if (prev) {
      prev.errors = info.errors;
      prev.valid = Boolean(p && !info.errors.length);
      if (!prev.userEdited && p) {
        prev.account = prev.account || p.account || "";
        prev.toText = p.to.join(", ");
        prev.ccText = p.cc.join(", ");
        prev.subject = p.subject;
        prev.bodyMd = p.body_md;
      }
      return prev;
    }
    const state = {
      blockId,
      errors: info.errors,
      valid: Boolean(p && !info.errors.length),
      userEdited: false,
      account: p?.account || "",
      toText: p ? p.to.join(", ") : "",
      ccText: p ? p.cc.join(", ") : "",
      subject: p?.subject || "",
      bodyMd: p?.body_md || "",
      inReplyTo: p?.in_reply_to || "",
      references: p?.references || [],
      slug: p?.slug || "",
      forbiddenTerms: p?.forbidden_terms || [],
      stageMode: p?.stage_mode || "imap_or_eml",
      status: info.errors.length ? "error" : "idle",
      lastError: info.errors[0] || "",
      receipt: null,
    };
    this.cardStates.set(blockId, state);
    return state;
  }

  /** Updates an editable field on blockId's draft state and marks userEdited. */
  updateDraftField(blockId, field, value) {
    const state = this.cardStates.get(String(blockId || ""));
    if (!state) return null;
    if (["account", "toText", "ccText", "subject", "bodyMd"].includes(field)) {
      state[field] = String(value ?? "");
      state.userEdited = true;
    }
    return state;
  }

  /** Hydrates redacted accounts from GET /email-accounts with setup hint fallback. */
  async loadAccounts(force = false) {
    if (!force && this.accountsCache) return this.accountsCache;
    if (!force && this.accountsPromise) return await this.accountsPromise;
    if (!this.bridge || typeof this.bridge.emailRequest !== "function") {
      this.accountsCache = {
        configured: false,
        defaultAccount: "",
        accounts: [],
        setupCommand: DEFAULT_SETUP_CMD,
      };
      return this.accountsCache;
    }
    this.accountsPromise = (async () => {
      const res = await this.bridge.emailRequest("GET", "/email-accounts", null, 8000);
      const data = res && res.ok && res.data ? res.data : {};
      this.accountsCache = {
        configured: Boolean(data.configured),
        defaultAccount: String(data.default_account || ""),
        accounts: Array.isArray(data.accounts) ? data.accounts : [],
        setupCommand: String(data.setup_command || DEFAULT_SETUP_CMD),
        error: data.error ? String(data.error) : "",
      };
      this.accountsPromise = null;
      return this.accountsCache;
    })();
    return await this.accountsPromise;
  }

  /** Stages an edited draft via POST /email-draft strictly with humanConfirmed=true. */
  async stageDraft(block, opts = {}, onNotify = null) {
    const notify = typeof onNotify === "function" ? onNotify : this.onNotify;
    if (opts.autoYolo === true) {
      const msg = "EMAIL_DRAFT is strictly human-gated and forbidden under YOLO.";
      notify(msg, true);
      return { ok: false, status: 403, error: msg };
    }
    if (opts.humanConfirmed !== true) {
      const msg = "EMAIL_DRAFT requires explicit humanConfirmed=true from an operator click.";
      notify(msg, true);
      return { ok: false, status: 403, error: msg };
    }
    const state = this.ensureCardState(block);
    const toRes = EmailDraftCardController._normalizeAddresses(state.toText, true);
    if (toRes.error) {
      state.status = "error";
      state.lastError = toRes.error;
      notify(toRes.error, true);
      return { ok: false, status: 422, error: toRes.error };
    }
    const ccRes = EmailDraftCardController._normalizeAddresses(state.ccText, false);
    if (ccRes.error) {
      state.status = "error";
      state.lastError = ccRes.error;
      notify(ccRes.error, true);
      return { ok: false, status: 422, error: ccRes.error };
    }
    if (!state.subject.trim() || !state.bodyMd.trim()) {
      const msg = "EMAIL_DRAFT requires non-empty Subject and Markdown body.";
      state.status = "error";
      state.lastError = msg;
      notify(msg, true);
      return { ok: false, status: 422, error: msg };
    }
    if (!this.bridge || typeof this.bridge.emailRequest !== "function") {
      const msg = "Bridge emailRequest unavailable.";
      state.status = "error";
      state.lastError = msg;
      notify(msg, true);
      return { ok: false, status: 0, error: msg };
    }
    const stageMode = VALID_STAGE_MODES.has(opts.stageMode) ? opts.stageMode : "imap_or_eml";
    state.status = "staging";
    state.lastError = "";
    const payload = {
      human_confirmed: true,
      account: state.account || this.accountsCache?.defaultAccount || "",
      to: toRes.list,
      cc: ccRes.list,
      subject: state.subject.trim(),
      body_md: state.bodyMd,
      in_reply_to: state.inReplyTo,
      references: state.references,
      slug: state.slug,
      forbidden_terms: state.forbiddenTerms,
      stage_mode: stageMode,
    };
    const res = await this.bridge.emailRequest(
      "POST",
      "/email-draft",
      payload,
      Number(opts.timeoutMs) || 30000
    );
    if (!res || !res.ok || !res.data) {
      state.status = "error";
      state.lastError = String(res?.data?.error || res?.error || "EMAIL_DRAFT staging failed.");
      notify(`EMAIL_DRAFT blocked: ${state.lastError}`, true);
      return { ok: false, status: Number(res?.status) || 0, error: state.lastError };
    }
    state.status = "staged";
    state.receipt = res.data;
    const via = res.data.staged_via || stageMode;
    const loc = res.data.eml_path ? ` (${res.data.eml_path})` : "";
    notify(`📥 Email draft staged via ${via}${loc}.`, false);
    return { ok: true, state, data: res.data };
  }

  /** Copies the current editable Markdown body to clipboard without staging. */
  async copyDraftBody(blockOrId, onNotify = null) {
    const notify = typeof onNotify === "function" ? onNotify : this.onNotify;
    const key = typeof blockOrId === "string" ? blockOrId : String(blockOrId?.blockId || "");
    const state = this.cardStates.get(key) || (typeof blockOrId === "object" ? this.ensureCardState(blockOrId) : null);
    const body = String(state?.bodyMd || "");
    if (!body) return false;
    const ok = await this.copyFn(body);
    notify(ok ? "📋 Copied draft body to clipboard." : "Failed to copy draft body.", !ok);
    return Boolean(ok);
  }

  _buildAccountControl(doc, state) {
    const info = this.accountsCache;
    const accounts = Array.isArray(info?.accounts) ? info.accounts : [];
    const sel = doc.createElement("select");
    sel.className = "gx-ed-sel";
    const optsList = accounts.length
      ? accounts.map((a) => ({ val: a.account_id, label: `${a.account_id} (${a.email})` }))
      : [{ val: state.account || "", label: state.account || "(unconfigured — .eml only)" }];
    for (const item of optsList) {
      const opt = doc.createElement("option");
      opt.value = item.val;
      opt.textContent = item.label;
      if (item.val === (state.account || info?.defaultAccount || "")) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.value = state.account || info?.defaultAccount || optsList[0].val;
    sel.addEventListener("change", (ev) => {
      this.updateDraftField(state.blockId, "account", ev?.target?.value ?? sel.value);
    });
    return sel;
  }

  _buildCardDom(doc, root, block, state, onRefresh) {
    root.textContent = "";
    const styleEl = doc.createElement("style");
    styleEl.textContent = EmailDraftCardController.getStyles();
    root.appendChild(styleEl);

    const card = doc.createElement("div");
    card.className = "gx-ed-card";
    const hdr = doc.createElement("div");
    hdr.className = "gx-ed-hdr";
    hdr.textContent = "✉️ Human-Gated Email Draft (Never Auto-Sent / Never YOLO)";
    card.appendChild(hdr);

    const grid = doc.createElement("div");
    grid.className = "gx-ed-grid";
    const addRow = (lblText, ctrlEl) => {
      const lbl = doc.createElement("span");
      lbl.className = "gx-ed-lbl";
      lbl.textContent = lblText;
      grid.appendChild(lbl);
      grid.appendChild(ctrlEl);
    };
    addRow("Account", this._buildAccountControl(doc, state));
    for (const [lbl, field] of [["To", "toText"], ["Cc", "ccText"], ["Subject", "subject"]]) {
      const inp = doc.createElement("input");
      inp.type = "text";
      inp.className = "gx-ed-in";
      inp.value = state[field];
      inp.addEventListener("input", (ev) => {
        this.updateDraftField(state.blockId, field, ev?.target?.value ?? inp.value);
      });
      addRow(lbl, inp);
    }
    card.appendChild(grid);

    const ta = doc.createElement("textarea");
    ta.className = "gx-ed-ta";
    ta.value = state.bodyMd;
    ta.addEventListener("input", (ev) => {
      this.updateDraftField(state.blockId, "bodyMd", ev?.target?.value ?? ta.value);
    });
    card.appendChild(ta);

    if (this.accountsCache && !this.accountsCache.configured) {
      const hint = doc.createElement("div");
      hint.className = "gx-ed-hint";
      hint.textContent = `Mail credentials not configured. Run: ${this.accountsCache.setupCommand}`;
      card.appendChild(hint);
    }
    if (state.lastError) {
      const errEl = doc.createElement("div");
      errEl.className = "gx-ed-err";
      errEl.textContent = state.lastError;
      card.appendChild(errEl);
    }
    if (state.receipt) {
      const okEl = doc.createElement("div");
      okEl.className = "gx-ed-ok";
      const via = state.receipt.staged_via || state.receipt.stage_mode || "staged";
      const eml = state.receipt.eml_path ? ` | file: ${state.receipt.eml_path}` : "";
      okEl.textContent = `✅ Staged via ${via} (account: ${state.receipt.account || "local"})${eml}`;
      card.appendChild(okEl);
    }

    const bar = doc.createElement("div");
    bar.className = "gx-ed-bar";
    const mkBtn = (label, cls, disabled, onClick) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = `gx-ed-btn ${cls}`.trim();
      btn.textContent = label;
      btn.disabled = disabled;
      btn.addEventListener("click", onClick);
      bar.appendChild(btn);
      return btn;
    };
    const busy = state.status === "staging" || !state.valid;
    mkBtn(EmailDraftCardController.STAGE_IMAP_LABEL, "primary", busy, async () => {
      await this.stageDraft(block, { humanConfirmed: true, stageMode: "imap_or_eml" });
      this._buildCardDom(doc, root, block, this.cardStates.get(state.blockId) || state, onRefresh);
      if (typeof onRefresh === "function") onRefresh();
    });
    mkBtn(EmailDraftCardController.STAGE_EML_LABEL, "", busy, async () => {
      await this.stageDraft(block, { humanConfirmed: true, stageMode: "eml" });
      this._buildCardDom(doc, root, block, this.cardStates.get(state.blockId) || state, onRefresh);
      if (typeof onRefresh === "function") onRefresh();
    });
    mkBtn(EmailDraftCardController.COPY_BODY_LABEL, "", !state.bodyMd.trim(), async () => {
      await this.copyDraftBody(state.blockId);
    });
    card.appendChild(bar);
    root.appendChild(card);
  }

  /** Renders an isolated Shadow-DOM editable [EMAIL_DRAFT] card beneath bottomBar. */
  renderWorkbenchPanel(doc, block, bottomBar, onRefresh = null) {
    if (!doc || !bottomBar || !bottomBar.parentNode) return null;
    const state = this.ensureCardState(block);
    const parent = bottomBar.parentNode;
    let host = parent.querySelector?.(
      `.${EmailDraftCardController.PANEL_CLASS}[data-block-id="${state.blockId}"]`
    );
    if (host && SelectionGuard.hasSelectionIn(host, doc, host.shadowRoot || null)) return host;
    if (!host) {
      host = doc.createElement("div");
      host.className = EmailDraftCardController.PANEL_CLASS;
      host.setAttribute("data-gemx-injected", "1");
      host.setAttribute("data-block-id", state.blockId);
      if (typeof host.attachShadow === "function") {
        host.attachShadow({ mode: "open" });
      }
      parent.insertBefore(host, bottomBar.nextSibling);
    }
    const root = host.shadowRoot || host;
    this._buildCardDom(doc, root, block, state, onRefresh);
    if (!this.accountsCache && this.bridge) {
      this.loadAccounts().then(() => {
        if (!state.userEdited) this._buildCardDom(doc, root, block, state, onRefresh);
      });
    }
    return host;
  }
}
