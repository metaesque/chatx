/** Mode B [EMAIL_READ] discovery card controller with >12 KB pack staging. */

import { GemxConfig } from "./GemxConfig.js";
import { SelectionGuard } from "./SelectionGuard.js";

const DEFAULT_MAILBOX = "[Gmail]/All Mail";
const DEFAULT_MODE = "threads";
const VALID_MODES = new Set(["threads", "messages", "headers"]);
const EMAIL_READ_RE = /\[EMAIL_READ\]([\s\S]*?)\[\/EMAIL_READ\]/gi;
const STORAGE_PREFIX = "wmc_gemx_email_read_eval:";

/** Coordinates Mode B [EMAIL_READ] discovery cards, /email-read calls, and pack staging. */
export class EmailReadCardController {
  static PANEL_CLASS = "gx-email-read-panel";
  static STAGE_BTN_LABEL = "📧 Read & Stage";
  static SEND_BTN_LABEL = "🚀 Read & Send";

  /** Initializes bridge, injector, storage, and chat-scoped pack tracking. */
  constructor(opts = {}) {
    this.bridge = opts.bridge || null;
    this.injector = opts.injector || null;
    this.runtimeMessenger = typeof opts.runtimeMessenger === "function" ? opts.runtimeMessenger : null;
    this.getPathScope = typeof opts.getPathScope === "function" ? opts.getPathScope : () => "/app";
    this.sessionStorage = opts.sessionStorage || globalThis.sessionStorage || null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : () => {};
    this.onEmailReadCompleted =
      typeof opts.onEmailReadCompleted === "function" ? opts.onEmailReadCompleted : null;
    this.pathScope = this._normalizeScope(this.getPathScope());
    this.cardStates = new Map();
    this.stagedPacks = new Map();
    this.evaluatedIds = this._loadEvaluatedSet(this.pathScope);
  }

  _normalizeScope(raw) {
    const s = String(raw || "/app").trim();
    return s || "/app";
  }

  _storageKey(scope) {
    return STORAGE_PREFIX + this._normalizeScope(scope);
  }

  _loadEvaluatedSet(scope) {
    const out = new Set();
    try {
      const raw = this.sessionStorage?.getItem?.(this._storageKey(scope));
      if (!raw) return out;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const id of arr.slice(-80)) {
          if (typeof id === "string" && id) out.add(id);
        }
      }
    } catch (_) {}
    return out;
  }

  _saveEvaluatedSet() {
    try {
      const arr = Array.from(this.evaluatedIds).slice(-80);
      this.sessionStorage?.setItem?.(this._storageKey(this.pathScope), JSON.stringify(arr));
    } catch (_) {}
  }

  /** Migrates /app evaluated IDs on chat promotion or reloads on chat switch. */
  syncPathScope(nextScope) {
    const clean = this._normalizeScope(nextScope);
    if (clean === this.pathScope) return;
    const wasRoot = this.pathScope === "/app" || /^\/u\/\d+\/app$/.test(this.pathScope);
    if (wasRoot && clean.includes("/app/")) {
      const prev = Array.from(this.evaluatedIds);
      this.pathScope = clean;
      for (const id of prev) this.evaluatedIds.add(id);
      this._saveEvaluatedSet();
      return;
    }
    this.pathScope = clean;
    this.evaluatedIds = this._loadEvaluatedSet(clean);
    this.stagedPacks.clear();
  }

  /** Returns true when blockId has already been auto-evaluated in this chat. */
  hasAutoEvaluated(blockId) {
    const key = String(blockId || "").trim();
    return Boolean(key && this.evaluatedIds.has(key));
  }

  /** Persists blockId as evaluated in bounded chat-scoped sessionStorage. */
  markEvaluated(blockId) {
    const key = String(blockId || "").trim();
    if (!key) return;
    this.evaluatedIds.add(key);
    this._saveEvaluatedSet();
  }

  /** Returns uncommitted >12 KB email pack fileSpecs for targetTurnNumber. */
  getStagedTurnSpecs(targetTurnNumber = null, opts = {}) {
    const includeCommitted = Boolean(opts.includeCommitted);
    const out = [];
    for (const entry of this.stagedPacks.values()) {
      if (!includeCommitted && entry.committed) continue;
      if (targetTurnNumber !== null && entry.turnNumber !== Number(targetTurnNumber)) continue;
      for (const spec of entry.fileSpecs || []) out.push({ ...spec });
    }
    return out;
  }

  /** Marks staged >12 KB email pack fileSpecs committed for targetTurnNumber. */
  markStagedTurnSpecsCommitted(targetTurnNumber = null) {
    for (const entry of this.stagedPacks.values()) {
      if (targetTurnNumber === null || entry.turnNumber <= Number(targetTurnNumber)) {
        entry.committed = true;
      }
    }
  }

  /** Parses Mode B [EMAIL_READ] JSON directives into normalized request specs. */
  static parseBlockEmailReadInfo(block) {
    const rawText = typeof block === "string" ? block : String(block?.rawText || "");
    const requests = [];
    const errors = [];
    const re = new RegExp(EMAIL_READ_RE.source, "gi");
    let m;
    while ((m = re.exec(rawText)) !== null) {
      const body = String(m[1] || "").trim();
      if (!body) {
        errors.push("Empty [EMAIL_READ] block.");
        continue;
      }
      let obj;
      try {
        obj = JSON.parse(body);
      } catch (err) {
        errors.push(`Invalid JSON in [EMAIL_READ]: ${err?.message || String(err)}`);
        continue;
      }
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        errors.push("[EMAIL_READ] payload must be a JSON object.");
        continue;
      }
      const query = String(obj.query || "").trim();
      if (!query) {
        errors.push("[EMAIL_READ] requires a non-empty 'query' string.");
        continue;
      }
      const maxMsgs = Number.isInteger(obj.max_messages) ? obj.max_messages : 10;
      const maxThr = Number.isInteger(obj.max_threads) ? obj.max_threads : 5;
      const mode = String(obj.mode || DEFAULT_MODE).trim().toLowerCase();
      if (maxMsgs < 1 || maxMsgs > 25 || maxThr < 1 || maxThr > 10 || !VALID_MODES.has(mode)) {
        errors.push("[EMAIL_READ] bounds or mode invalid.");
        continue;
      }
      requests.push({
        account: String(obj.account || "").trim(),
        query,
        mailbox: String(obj.mailbox || DEFAULT_MAILBOX).trim() || DEFAULT_MAILBOX,
        max_messages: maxMsgs,
        max_threads: maxThr,
        redact_tokens: obj.redact_tokens !== false,
        mode,
      });
    }
    return {
      hasEmailRead: requests.length > 0 || errors.length > 0,
      requests,
      errors,
      primary: requests[0] || null,
    };
  }

  /** Creates or updates mutable UI card state for a Mode B [EMAIL_READ] block. */
  ensureCardState(block) {
    const blockId = String(block?.blockId || "email_read_0");
    const info = EmailReadCardController.parseBlockEmailReadInfo(block);
    const prev = this.cardStates.get(blockId) || {};
    const state = {
      blockId,
      turnNumber: Number(block?.turnNumber) || 1,
      requests: info.requests,
      errors: info.errors,
      primary: info.primary,
      status: prev.status || (info.errors.length ? "error" : "idle"),
      packed: Boolean(prev.packed),
      packName: prev.packName || "",
      totalBytes: Number(prev.totalBytes) || 0,
      messageCount: Number(prev.messageCount) || 0,
      lastError: prev.lastError || (info.errors[0] || ""),
    };
    this.cardStates.set(blockId, state);
    return state;
  }

  /** Returns true when a settled last-turn [EMAIL_READ] block should auto-run. */
  shouldAutoEvaluateBlock(turn, block, isLastTurn, bridgeOnline, compactedDetected) {
    if (!turn || !block || !isLastTurn || !bridgeOnline || compactedDetected) return false;
    if (turn.isStreaming || !block.isClosed) return false;
    const info = EmailReadCardController.parseBlockEmailReadInfo(block);
    if (!info.requests.length || info.errors.length) return false;
    return !this.hasAutoEvaluated(block.blockId);
  }

  async _dispatchComposerPayload(replyMd, fileSpecs, shouldSend, gearTag) {
    const promptText = gearTag ? `${gearTag}\n${replyMd}` : replyMd;
    if (shouldSend && this.runtimeMessenger) {
      return await this.runtimeMessenger({
        type: GemxConfig.MSG.STAGE_AND_SEND,
        prompt: promptText,
        fileSpecs: fileSpecs || [],
        shouldSend: true,
        gear: String(gearTag || "").replace(/^\[|\]$/g, "") || "MED",
      });
    }
    if (this.injector && typeof this.injector.stageSpecsInComposer === "function") {
      return await this.injector.stageSpecsInComposer(fileSpecs || [], promptText, {
        shouldSend: false,
      });
    }
    return { ok: true, staged: true };
  }

  /** Executes POST /email-read and stages inline or >12 KB pack output. */
  async runEmailRead(block, opts = {}, onNotify = null) {
    const notify = typeof onNotify === "function" ? onNotify : this.onNotify;
    const state = this.ensureCardState(block);
    if (!state.requests.length) {
      state.status = "error";
      state.lastError = state.errors[0] || "No valid [EMAIL_READ] directives.";
      notify(state.lastError, true);
      return { ok: false, error: state.lastError };
    }
    if (!this.bridge || typeof this.bridge.emailRequest !== "function") {
      state.status = "error";
      state.lastError = "Bridge emailRequest unavailable.";
      notify(state.lastError, true);
      return { ok: false, error: state.lastError };
    }
    state.status = "running";
    state.lastError = "";
    const turnNum = Math.max(1, Number(opts.turnNumber || state.turnNumber) || 1);
    const res = await this.bridge.emailRequest(
      "POST",
      "/email-read",
      {
        requests: state.requests,
        turn_number: turnNum,
        chat_scope: this.pathScope,
      },
      Number(opts.timeoutMs) || 30000
    );
    if (!res || !res.ok || !res.data) {
      state.status = "error";
      state.lastError = String(res?.error || res?.data?.error || "EMAIL_READ bridge error.");
      notify(`EMAIL_READ failed: ${state.lastError}`, true);
      return { ok: false, error: state.lastError };
    }
    const data = res.data;
    const fileSpecs = Array.isArray(data.file_specs) ? data.file_specs : [];
    state.packed = Boolean(data.packed);
    state.packName = String(data.pack_name || "");
    state.totalBytes = Number(data.total_bytes) || 0;
    state.messageCount = (data.results || []).reduce(
      (sum, item) => sum + (Number(item?.returned_messages) || 0),
      0
    );
    if (fileSpecs.length > 0) {
      this.stagedPacks.set(`${state.blockId}:${turnNum}`, {
        turnNumber: turnNum,
        fileSpecs,
        committed: false,
      });
    }
    const shouldSend = Boolean(opts.autoSend);
    const stageRes = await this._dispatchComposerPayload(
      String(data.reply_markdown || ""),
      fileSpecs,
      shouldSend,
      opts.gearTag || ""
    );
    state.status = stageRes && stageRes.ok === false ? "error" : "done";
    if (state.status === "error") {
      state.lastError = String(stageRes?.error || "Failed to stage EMAIL_READ result.");
      notify(state.lastError, true);
      return { ok: false, error: state.lastError };
    }
    const detail = state.packed
      ? `packed ${state.packName} (${state.totalBytes} B)`
      : `${state.messageCount} message(s) inline`;
    notify(`📧 EMAIL_READ ${shouldSend ? "sent" : "staged"}: ${detail}`, false);
    if (this.onEmailReadCompleted) {
      await this.onEmailReadCompleted({ block, state, data, shouldSend });
    }
    return { ok: true, state, data, fileSpecs };
  }

  /** Evaluates an eligible [EMAIL_READ] discovery block automatically once. */
  async evaluateAutoRead(block, opts = {}, onNotify = null) {
    this.markEvaluated(block?.blockId);
    return await this.runEmailRead(block, { ...opts, isAuto: true }, onNotify);
  }

  /** Renders a compact data-gemx-injected=1 [EMAIL_READ] card under bottomBar. */
  renderWorkbenchPanel(doc, block, bottomBar, onRefresh = null) {
    if (!doc || !bottomBar || !bottomBar.parentNode) return null;
    const state = this.ensureCardState(block);
    const parent = bottomBar.parentNode;
    let panel = parent.querySelector?.(
      `.${EmailReadCardController.PANEL_CLASS}[data-block-id="${state.blockId}"]`
    );
    if (panel && SelectionGuard.hasSelectionIn(panel, doc)) return panel;
    if (!panel) {
      panel = doc.createElement("div");
      panel.className = EmailReadCardController.PANEL_CLASS;
      panel.setAttribute("data-gemx-injected", "1");
      panel.setAttribute("data-block-id", state.blockId);
      parent.insertBefore(panel, bottomBar.nextSibling);
    }
    panel.textContent = "";
    const req = state.primary;
    const meta = doc.createElement("div");
    meta.className = "gx-email-meta";
    const acct = req?.account || "default";
    const redactBadge = req?.redact_tokens === false ? "Tokens: RAW" : "🔒 Tokens Redacted";
    meta.textContent = req
      ? `Account: ${acct} | Mailbox: ${req.mailbox} | Query: ${req.query} | ${redactBadge}`
      : "Invalid [EMAIL_READ] block";
    panel.appendChild(meta);

    if (state.packed && state.packName) {
      const packEl = doc.createElement("div");
      packEl.className = "gx-email-pack-receipt";
      packEl.textContent = `📦 Coalesced >12 KB pack: ${state.packName} (${state.totalBytes} B)`;
      panel.appendChild(packEl);
    }
    if (state.lastError) {
      const errEl = doc.createElement("div");
      errEl.className = "gx-email-error";
      errEl.textContent = state.lastError;
      panel.appendChild(errEl);
    }

    const actions = doc.createElement("div");
    actions.className = "gx-email-actions";
    const stageBtn = doc.createElement("button");
    stageBtn.type = "button";
    stageBtn.className = "gx-email-read-stage";
    stageBtn.textContent = EmailReadCardController.STAGE_BTN_LABEL;
    stageBtn.disabled = state.status === "running" || !state.requests.length;
    stageBtn.addEventListener("click", async () => {
      await this.runEmailRead(block, { autoSend: false });
      if (typeof onRefresh === "function") onRefresh();
    });
    const sendBtn = doc.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "gx-email-read-send";
    sendBtn.textContent = EmailReadCardController.SEND_BTN_LABEL;
    sendBtn.disabled = state.status === "running" || !state.requests.length;
    sendBtn.addEventListener("click", async () => {
      await this.runEmailRead(block, { autoSend: true });
      if (typeof onRefresh === "function") onRefresh();
    });
    actions.appendChild(stageBtn);
    actions.appendChild(sendBtn);
    panel.appendChild(actions);
    return panel;
  }
}
