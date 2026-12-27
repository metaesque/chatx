/**
 * Standalone Mode B [READ] controller for gemx:
 * - Parses 1..12 workspace file or #Symbol slice specs from [READ] ... [/READ]
 *   blocks and single-line [READ] path#Symbol or [READ:path#Symbol] directives.
 * - Auto-evaluates standalone [READ] blocks once on the latest settled turn via POST /read-files.
 * - Renders inline [READ] slice cards, stages slices into Gemini's composer, and dims to Re-read & Stage.
 */

import { GemxConfig } from "./GemxConfig.js";
import { InteractivePickerFailOpenPolicy } from "./InteractivePickerFailOpenPolicy.js";
import { SelectionGuard } from "./SelectionGuard.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintDiscoveryCoalescer } from "./SprintDiscoveryCoalescer.js";

const STORAGE_KEY_PREFIX = "wmcGemxExecutedReads_v1::";
const MAX_STORED_READ_IDS = 64;

/** Coordinates standalone Mode B [READ] cards, POST /read-files calls, and composer staging. */
export class ReadCardController {
  /** Initializes bridge/injector bindings, sessionStorage deduplication, and scoped pack store. */
  constructor(opts = {}) {
    this.bridge = opts.bridge || null;
    this.injector = opts.injector || null;
    this.compactionGuard = opts.compactionGuard || null;
    this.sprintController = opts.sprintController || null;
    this.isYoloTabOwned = typeof opts.isYoloTabOwned === "function" ? opts.isYoloTabOwned : null;
    this.onSpecsStaged = typeof opts.onSpecsStaged === "function" ? opts.onSpecsStaged : null;
    this.sprintScopeGetter =
      typeof opts.sprintScopeGetter === "function" ? opts.sprintScopeGetter : null;
    this.activeSprintId = String(opts.sprintId || "").trim();
    this.activeBatchId = String(opts.batchId || "").trim();
    this.runtimeMessenger =
      opts.runtimeMessenger || (this.injector && this.injector.runtimeMessenger) || null;
    this.sessionStore =
      opts.sessionStore !== undefined ? opts.sessionStore : globalThis.sessionStorage;
    this.pathScope = String(
      opts.pathScope || (globalThis.location && globalThis.location.pathname) || "/app"
    );
    this.maxReadFiles =
      Number(opts.maxReadFiles) || GemxConfig.SPRINT.MAX_READ_FILES || 12;
    this.executedBlockIds = this._loadExecutedSet();
    this.stagedTurnSpecs = this._loadStagedTurnSpecs();
    this.cardStates = new Map();
    this.setDraftAutoSend = (blockId, autoSend) => this._setDraftAutoSend(blockId, autoSend);
  }

  static _clampTurn(rawTurn, fallback = 1) {
    const fb = Number.isFinite(Number(fallback)) && Number(fallback) >= 1 ? Math.trunc(Number(fallback)) : 1;
    if (rawTurn === null || rawTurn === undefined || typeof rawTurn === "boolean") return fb;
    const n = Math.trunc(Number(rawTurn));
    return Number.isFinite(n) && n >= 1 ? n : fb;
  }

  static _normalizePackSpecTurn(spec, turnNum, replyText = "") {
    const oldName = String(spec?.name || spec?.upload_name || "");
    const m = oldName.match(/^((?:read|probe|discovery)_t)0(_[0-9a-f]{6}\.txt)$/i);
    if (!m) return { spec, replyText };
    const name = `${m[1]}${turnNum}${m[2]}`;
    const content = String(spec.content || "").split(`file=${oldName}`).join(`file=${name}`);
    const filePad = spec.file_pad ? { ...spec.file_pad, file_name: name } : spec.file_pad;
    const nextSpec = {
      ...spec, name, upload_name: name, content, file_pad: filePad,
      rel_path: spec.rel_path ? String(spec.rel_path).split(oldName).join(name) : `tasks/data/.packs/${name}`,
    };
    return { spec: nextSpec, replyText: String(replyText || "").split(oldName).join(name) };
  }

  /** Builds canonical (sprintId, batchId, turnNumber) key with turn >= 1. */
  static buildStagedPackKey(sprintId = "", batchId = "", turnNumber = 1) {
    const sid = String(sprintId || "").trim() || "_standalone";
    const bid = String(batchId || "").trim() || "_none";
    const tNum = ReadCardController._clampTurn(turnNumber, 1);
    return `${sid}::${bid}::${tNum}`;
  }

  /** Binds active (sprintId, batchId) scope so prior-batch read packs never replay later. */
  setActiveSprintScope(sprintId = "", batchId = "", opts = {}) {
    this.activeSprintId = String(sprintId || "").trim();
    this.activeBatchId = String(batchId || "").trim();
    if (opts && (opts.purgeStaged === true || opts.clearStaged === true)) {
      this._purgeStagedTurnSpecs({
        sprintId: this.activeSprintId,
        keepBatchId: opts.purgeAll ? null : this.activeBatchId,
      });
    }
    return { sprintId: this.activeSprintId, batchId: this.activeBatchId };
  }

  _purgeStagedTurnSpecs({ sprintId = undefined, keepBatchId = null } = {}) {
    const wantSid = sprintId !== undefined ? String(sprintId || "").trim() : "";
    const keepBid = keepBatchId !== null && keepBatchId !== undefined ? String(keepBatchId || "").trim() : "";
    let changed = false;
    for (const [k, rec] of Array.from(this.stagedTurnSpecs.entries())) {
      const recSid = String(rec?.sprintId || "").trim();
      const recBid = String(rec?.batchId || "").trim();
      const sameSprint = !wantSid || !recSid || recSid === wantSid;
      if (sameSprint && (!keepBid || recBid !== keepBid)) {
        this.stagedTurnSpecs.delete(k);
        changed = true;
      }
    }
    for (const st of this.cardStates.values()) {
      if (st && Array.isArray(st.lastFileSpecs) && st.lastFileSpecs.length > 0) {
        st.lastFileSpecs = [];
      }
    }
    if (changed) this._persistStagedTurnSpecs();
    return changed;
  }

  _resolveSprintScope(opts = {}) {
    const fromGetter =
      typeof this.sprintScopeGetter === "function" ? this.sprintScopeGetter() || {} : {};
    const rawSprint =
      opts && opts.sprintId !== undefined
        ? opts.sprintId
        : fromGetter.sprintId !== undefined
        ? fromGetter.sprintId
        : this.activeSprintId;
    const rawBatch =
      opts && opts.batchId !== undefined
        ? opts.batchId
        : fromGetter.batchId !== undefined
        ? fromGetter.batchId
        : this.activeBatchId;
    return {
      sprintId: String(rawSprint || "").trim(),
      batchId: String(rawBatch || "").trim(),
    };
  }

  static _matchesSprintScope(rec, sprintId = "", batchId = "") {
    if (!rec || typeof rec !== "object") return false;
    return (
      String(rec.sprintId || "").trim() === String(sprintId || "").trim() &&
      String(rec.batchId || "").trim() === String(batchId || "").trim()
    );
  }

  _storageKey() {
    return STORAGE_KEY_PREFIX + this.pathScope;
  }

  _loadExecutedSet() {
    const out = new Set();
    if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return out;
    try {
      let raw = this.sessionStore.getItem(this._storageKey());
      if (!raw) {
        const mRoot = this.pathScope.match(/^((?:\/u\/\d+)?\/app)\/[^/]+/);
        if (mRoot) {
          const orphanKey = STORAGE_KEY_PREFIX + mRoot[1];
          const orphanRaw = this.sessionStore.getItem(orphanKey);
          if (orphanRaw) {
            raw = orphanRaw;
            this.sessionStore.setItem?.(this._storageKey(), orphanRaw);
            this.sessionStore.removeItem?.(orphanKey);
          }
        }
      }
      if (!raw) return out;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const id of arr) out.add(String(id));
      }
    } catch (_) {}
    return out;
  }

  _persistExecutedSet() {
    if (!this.sessionStore || typeof this.sessionStore.setItem !== "function") return;
    try {
      const bounded = Array.from(this.executedBlockIds).slice(-MAX_STORED_READ_IDS);
      this.sessionStore.setItem(this._storageKey(), JSON.stringify(bounded));
    } catch (_) {}
  }

  _stagedStorageKey(scope = this.pathScope) {
    return "wmcGemxStagedReadSpecs_v1::" + scope;
  }

  _loadStagedTurnSpecs() {
    const out = new Map();
    if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return out;
    try {
      let raw = this.sessionStore.getItem(this._stagedStorageKey());
      if (!raw) {
        const mRoot = this.pathScope.match(/^((?:\/u\/\d+)?\/app)\/[^/]+/);
        if (mRoot) {
          const orphanKey = this._stagedStorageKey(mRoot[1]);
          const orphanRaw = this.sessionStore.getItem(orphanKey);
          if (orphanRaw) {
            raw = orphanRaw;
            this.sessionStore.setItem?.(this._stagedStorageKey(), orphanRaw);
            this.sessionStore.removeItem?.(orphanKey);
          }
        }
      }
      if (!raw) return out;
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        for (const [k, rec] of Object.entries(obj)) {
          if (rec && Array.isArray(rec.fileSpecs) && rec.fileSpecs.length > 0) {
            const sid = String(rec.sprintId || "").trim();
            const bid = String(rec.batchId || "").trim();
            const srcTurn = ReadCardController._clampTurn(rec.sourceTurnNumber, 1);
            const tNum = ReadCardController._clampTurn(rec.targetTurnNumber ?? k, 1);
            const normKey = ReadCardController.buildStagedPackKey(sid, bid, tNum);
            out.set(normKey, { ...rec, key: normKey, sprintId: sid, batchId: bid, sourceTurnNumber: srcTurn, targetTurnNumber: tNum });
          }
        }
      }
    } catch (_) {}
    return out;
  }

  _persistStagedTurnSpecs() {
    if (!this.sessionStore || typeof this.sessionStore.setItem !== "function") return;
    try {
      const entries = Array.from(this.stagedTurnSpecs.entries()).slice(-16);
      this.stagedTurnSpecs = new Map(entries);
      this.sessionStore.setItem(
        this._stagedStorageKey(),
        JSON.stringify(Object.fromEntries(this.stagedTurnSpecs))
      );
    } catch (_) {}
  }

  _recordStagedTurnSpecs(block, fileSpecs, formattedReply, committed = false, scopeOpts = {}) {
    const specs = Array.isArray(fileSpecs) ? fileSpecs.filter(Boolean) : [];
    const srcTurn = ReadCardController._clampTurn(block?.turnNumber, 1);
    const hasExplicitTarget = scopeOpts?.targetTurnNumber !== undefined && scopeOpts?.targetTurnNumber !== null;
    const targetTurn = hasExplicitTarget ? ReadCardController._clampTurn(scopeOpts.targetTurnNumber, 1) : srcTurn + 1;
    if (specs.length === 0) return;
    const { sprintId, batchId } = this._resolveSprintScope(scopeOpts);
    const key = ReadCardController.buildStagedPackKey(sprintId, batchId, targetTurn);
    const rec = {
      key,
      sprintId,
      batchId,
      sourceTurnNumber: srcTurn,
      targetTurnNumber: targetTurn,
      blockId: String(block?.blockId || ""),
      fileSpecs: specs.map((s) => ({ ...s })),
      formattedReply: String(formattedReply || ""),
      committed: Boolean(committed),
      updatedAt: Date.now(),
    };
    this.stagedTurnSpecs.set(key, rec);
    this._persistStagedTurnSpecs();
    if (this.onSpecsStaged) {
      try {
        this.onSpecsStaged(rec);
      } catch (_) {}
    }
  }

  /** Returns uncommitted fileSpecs matching (sprintId, batchId, turnNumber). */
  getStagedTurnSpecs(
    targetTurnNumber = null,
    { includeCommitted = false, sprintId = undefined, batchId = undefined } = {}
  ) {
    const { sprintId: effSid, batchId: effBid } = this._resolveSprintScope({ sprintId, batchId });
    if (targetTurnNumber !== null && targetTurnNumber !== undefined) {
      const rawNum = Number(targetTurnNumber);
      if (!Number.isFinite(rawNum) || typeof targetTurnNumber === "boolean") return [];
      const num = ReadCardController._clampTurn(rawNum, 1);
      const key = ReadCardController.buildStagedPackKey(effSid, effBid, num);
      const direct = this.stagedTurnSpecs.get(key);
      if (
        direct &&
        ReadCardController._matchesSprintScope(direct, effSid, effBid) &&
        (includeCommitted || !direct.committed)
      ) {
        return direct.fileSpecs.map((s) => ({ ...s }));
      }
      for (const rec of this.stagedTurnSpecs.values()) {
        if (
          ReadCardController._matchesSprintScope(rec, effSid, effBid) &&
          Number(rec.targetTurnNumber) === num &&
          (includeCommitted || !rec.committed)
        ) {
          return rec.fileSpecs.map((s) => ({ ...s }));
        }
      }
      return [];
    }
    const all = Array.from(this.stagedTurnSpecs.values());
    for (let i = all.length - 1; i >= 0; i--) {
      const rec = all[i];
      if (
        ReadCardController._matchesSprintScope(rec, effSid, effBid) &&
        (includeCommitted || !rec.committed) &&
        Array.isArray(rec.fileSpecs)
      ) {
        return rec.fileSpecs.map((s) => ({ ...s }));
      }
    }
    return [];
  }

  /** Marks staged fileSpecs for (sprintId, batchId, turnNumber) committed. */
  markStagedTurnSpecsCommitted(
    targetTurnNumber = null,
    { sprintId = undefined, batchId = undefined } = {}
  ) {
    const { sprintId: effSid, batchId: effBid } = this._resolveSprintScope({ sprintId, batchId });
    const hasTurn = targetTurnNumber !== null && targetTurnNumber !== undefined;
    const rawNum = hasTurn ? Number(targetTurnNumber) : NaN;
    const wantTurn =
      hasTurn && Number.isFinite(rawNum) && typeof targetTurnNumber !== "boolean"
        ? ReadCardController._clampTurn(rawNum, 1)
        : null;
    if (hasTurn && wantTurn === null) return false;
    const exactKey = wantTurn !== null ? ReadCardController.buildStagedPackKey(effSid, effBid, wantTurn) : null;
    const committedSpecs = [];
    let changed = false;
    for (const [k, rec] of this.stagedTurnSpecs.entries()) {
      if (!rec || rec.committed) continue;
      if (!ReadCardController._matchesSprintScope(rec, effSid, effBid)) continue;
      if (!hasTurn || Number(rec.targetTurnNumber) === wantTurn || k === exactKey) {
        rec.committed = true;
        if (Array.isArray(rec.fileSpecs)) committedSpecs.push(...rec.fileSpecs);
        changed = true;
      }
    }
    if (committedSpecs.length > 0) {
      this.injector?._recordCommittedUploads?.(committedSpecs);
    }
    if (changed) this._persistStagedTurnSpecs();
    return changed;
  }

  /** Migrates /app -> /app/<id> evaluated IDs and staged packs or reloads on chat switch. */
  syncPathScope(nextScope) {
    const cleanNext = String(nextScope || "").trim() || "/app";
    if (cleanNext === this.pathScope) return false;
    const prevScope = this.pathScope;
    const normPrev = prevScope.replace(/\/+$/, "") || "/app";
    this.pathScope = cleanNext;

    if (/^(?:\/u\/\d+)?\/app$/.test(normPrev) && cleanNext.startsWith(normPrev + "/")) {
      for (const id of this._loadExecutedSet()) this.executedBlockIds.add(id);
      this._persistExecutedSet();
      for (const [k, rec] of this._loadStagedTurnSpecs().entries()) {
        if (!this.stagedTurnSpecs.has(k)) this.stagedTurnSpecs.set(k, rec);
      }
      this._persistStagedTurnSpecs();
      try {
        this.sessionStore?.removeItem?.(STORAGE_KEY_PREFIX + prevScope);
        this.sessionStore?.removeItem?.(STORAGE_KEY_PREFIX + normPrev);
        this.sessionStore?.removeItem?.(this._stagedStorageKey(prevScope));
        this.sessionStore?.removeItem?.(this._stagedStorageKey(normPrev));
      } catch (_) {}
      return true;
    }

    this.cardStates.clear();
    this.executedBlockIds = this._loadExecutedSet();
    this.stagedTurnSpecs = this._loadStagedTurnSpecs();
    return true;
  }

  /** Returns true when blockId has already been evaluated in the active chat path scope. */
  hasAutoEvaluated(blockId) {
    return this.executedBlockIds.has(String(blockId));
  }

  /** Marks blockId as evaluated and persists the bounded set to sessionStorage. */
  markEvaluated(blockId) {
    this.executedBlockIds.add(String(blockId));
    this._persistExecutedSet();
  }

  /** Parses a Mode B [READ] block or single-line spec into deduplicated file/#Symbol specs and caps. */
  static parseBlockReadInfo(block, maxFiles = GemxConfig.SPRINT.MAX_READ_FILES) {
    const rawText = block && typeof block.rawText === "string" ? block.rawText : "";
    const meta = GemxConfig.inspectCapturePayload(rawText);
    let readPaths =
      block && Array.isArray(block.readPaths) && block.readPaths.length > 0
        ? block.readPaths.slice()
        : meta.readPaths.slice();
    if (readPaths.length === 0 && rawText.trim()) {
      readPaths = GemxConfig.parseReadPaths(rawText);
    }
    const channels =
      block && Array.isArray(block.channels) && block.channels.length > 0
        ? block.channels
        : meta.channels;
    const hasSiblingProbe =
      Boolean(block && block.isProbeBlock) || channels.includes("PROBE");
    const cap = Math.max(1, Number(maxFiles) || 12);
    const exceedsMaxFiles = readPaths.length > cap;
    let error = null;
    if (readPaths.length === 0) {
      error = "No workspace paths or #Symbol slices found inside [READ] block.";
    } else if (exceedsMaxFiles) {
      error = `[READ] block requests ${readPaths.length} entries (maximum ${cap} per turn).`;
    }
    return {
      ok: error === null,
      readPaths,
      hasSiblingProbe,
      exceedsMaxFiles,
      maxFiles: cap,
      error,
    };
  }

  /** Formats primary button label and dimmed state (Read & Stage vs dimmed Re-read & Stage). */
  static formatPrimaryButtonLabel(cardState = null, autoSend = null) {
    const doneStatuses = new Set(["STAGED_AUTO", "STAGED_MANUAL", "SENT_AUTO", "SENT_MANUAL"]);
    const effectiveSend =
      typeof autoSend === "boolean"
        ? autoSend
        : cardState && cardState._draftAutoSendTouched
        ? Boolean(cardState.draftAutoSend)
        : Boolean(
            cardState &&
              (cardState.draftAutoSend === true ||
                cardState.status === "SENT_AUTO" ||
                cardState.status === "SENT_MANUAL")
          );
    const isRerun = Boolean(
      cardState &&
        (doneStatuses.has(cardState.status) || cardState.alreadyEvaluated === true)
    );
    if (isRerun) {
      return {
        label: effectiveSend ? "Re-read & Send" : "Re-read & Stage",
        dimmed: true,
      };
    }
    return {
      label: effectiveSend ? "Read & Send" : "Read & Stage",
      dimmed: false,
    };
  }

  /** Formats the Mode B bottom-bar summary label for a standalone [READ] block. */
  formatBarSummary(block, cardState = null) {
    const cnt =
      cardState && Array.isArray(cardState.readPaths)
        ? cardState.readPaths.length
        : block && Array.isArray(block.readPaths)
        ? block.readPaths.length
        : 0;
    return `Mode B [READ] · ${cnt} slice(s)`;
  }

  /** Returns primary button label and dimmed state for cardState and autoSend mode. */
  getActionSpec(cardState = null, autoSend = null) {
    return ReadCardController.formatPrimaryButtonLabel(cardState, autoSend);
  }

  _setDraftAutoSend(blockId, autoSend) {
    const st = this.cardStates.get(blockId);
    if (!st) return null;
    st.draftAutoSend = Boolean(autoSend);
    st._draftAutoSendTouched = true;
    st.primaryAction = ReadCardController.formatPrimaryButtonLabel(st, st.draftAutoSend);
    return st;
  }

  /** Creates or updates per-block card state for a Mode B [READ] block. */
  ensureCardState(block) {
    const info = ReadCardController.parseBlockReadInfo(block, this.maxReadFiles);
    const clampedTurn = ReadCardController._clampTurn(block?.turnNumber, 1);
    const alreadyEvaluated = this.hasAutoEvaluated(block.blockId);
    let st = this.cardStates.get(block.blockId);
    if (!st) {
      st = {
        blockId: block.blockId,
        turnNumber: clampedTurn,
        readPaths: info.readPaths,
        hasSiblingProbe: info.hasSiblingProbe,
        exceedsMaxFiles: info.exceedsMaxFiles,
        valid: info.ok,
        alreadyEvaluated,
        draftAutoSend: false,
        _draftAutoSendTouched: false,
        busy: false,
        status: info.ok ? "IDLE" : "ERROR",
        badgeText: info.ok ? "" : `Error: ${info.error}`,
        badgeTone: info.ok ? "info" : "err",
        primaryAction: null,
      };
      st.primaryAction = ReadCardController.formatPrimaryButtonLabel(st);
      this.cardStates.set(block.blockId, st);
    } else {
      st.turnNumber = clampedTurn;
      st.readPaths = info.readPaths;
      st.hasSiblingProbe = info.hasSiblingProbe;
      st.exceedsMaxFiles = info.exceedsMaxFiles;
      st.valid = info.ok;
      st.alreadyEvaluated = alreadyEvaluated || st.alreadyEvaluated;
      if (typeof st.draftAutoSend !== "boolean") st.draftAutoSend = false;
      if (!info.ok && st.status === "IDLE") {
        st.status = "ERROR";
        st.badgeTone = "err";
        st.badgeText = `Error: ${info.error}`;
      }
      st.primaryAction = ReadCardController.formatPrimaryButtonLabel(st);
    }
    return st;
  }

  /** Renders a concise in-page [READ] slice list card beneath bottomBar, deferring on selection. */
  renderWorkbenchPanel(doc, block, bottomBar, barScope) {
    if (!doc || typeof doc.createElement !== "function" || !bottomBar || !barScope) return null;
    const rState = this.ensureCardState(block);
    const isErr = rState.status === "ERROR" || rState.badgeTone === "err";
    const renderSig = [rState.status, rState.busy ? "1" : "0", rState.valid ? "1" : "0", isErr ? String(rState.badgeText || "") : "", rState.readPaths.join(",")].join("#");

    let panel = typeof barScope.querySelector === "function" ? barScope.querySelector(`[data-gemx-read="${block.blockId}"]`) : null;
    if (panel && SelectionGuard.hasSelectionIn([panel, bottomBar], doc)) return panel;
    if (panel && panel.getAttribute("data-render-sig") === renderSig) return panel;
    if (!panel) {
      panel = doc.createElement("div");
      panel.setAttribute("data-gemx-injected", "1");
      panel.setAttribute("data-gemx-read", block.blockId);
      panel.style.cssText =
        "display:flex;flex-direction:column;gap:6px;padding:9px 12px;margin:0 0 12px 0;" +
        "border-radius:8px;background:#0f172a;border:1px solid #38bdf8;color:#e2e8f0;" +
        "font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11.5px;";
      const parent = bottomBar.parentNode || barScope;
      if (bottomBar.parentNode === parent && typeof parent.insertBefore === "function") parent.insertBefore(panel, bottomBar.nextSibling);
      else parent.appendChild?.(panel);
    }
    panel.setAttribute("data-render-sig", renderSig);
    panel.innerHTML = "";

    const hdr = doc.createElement("div");
    hdr.style.cssText = "color:#7dd3fc;font-weight:700;font-size:11px;";
    hdr.textContent = `📖 Workspace [READ] Slices (${rState.readPaths.length}/${this.maxReadFiles} max)`;
    panel.appendChild(hdr);

    if (rState.readPaths.length > 0) {
      const wrap = doc.createElement("div");
      wrap.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;align-items:center;";
      for (const spec of rState.readPaths) {
        const chip = doc.createElement("code");
        chip.textContent = spec;
        chip.style.cssText = "padding:2px 6px;border-radius:4px;background:#1e293b;border:1px solid #334155;color:#bae6fd;font-size:10.5px;";
        wrap.appendChild(chip);
      }
      panel.appendChild(wrap);
    }
    if (isErr && rState.badgeText) {
      const errBanner = SelectionGuard.buildErrorBanner(doc, rState.badgeText, { bannerAttr: "data-gemx-read-err", bannerId: block.blockId });
      if (errBanner) panel.appendChild(errBanner);
    }
    return panel;
  }

  static _blockHasProbe(block) {
    if (!block || typeof block !== "object") return false;
    if (block.isProbeBlock) return true;
    if (Array.isArray(block.channels) && block.channels.includes("PROBE")) return true;
    return /^\s*\[PROBE\]\s*$/im.test(String(block.rawText || ""));
  }

  _markCoalescedWithProbe(blocks = [], status = "STAGED_AUTO", autoSend = false) {
    for (const rb of Array.isArray(blocks) ? blocks : []) {
      if (!rb?.blockId) continue;
      this.markEvaluated(rb.blockId);
      const rst = this.ensureCardState(rb);
      Object.assign(rst, {
        busy: false,
        alreadyEvaluated: true,
        status,
        badgeTone: "ok",
        badgeText: "✅ Coalesced with sibling [PROBE]",
      });
      rst.primaryAction = ReadCardController.formatPrimaryButtonLabel(rst, autoSend);
    }
  }

  async _dispatchAutoSendRead(formattedReply, gearTag, fileSpecs, effOpts = {}) {
    const safeSpecs = Array.isArray(fileSpecs) ? fileSpecs : [];
    const rawGear = GemxConfig.parsePromptGearTag(formattedReply), gear = rawGear === "NONE" ? "HIGH" : rawGear;
    const sendCtx = { gear, prompt: formattedReply, isSprintTurn: Boolean(effOpts.isSprintTurn || this.sprintController?.isRunning?.()) };
    const mapOk = (rawRes) => {
      const fo = InteractivePickerFailOpenPolicy.normalizeRelayOrInjectorOutcome(rawRes, sendCtx);
      return { ok: true, sent: true, baseline: rawRes?.baseline || null, ...(fo.failOpen ? { failOpenUnverified: true, pickerWarning: fo.warning } : {}), relayResult: rawRes || null };
    };
    if (typeof effOpts.onAutoSendReply === "function") {
      const cbRes = await effOpts.onAutoSendReply(formattedReply, gearTag, safeSpecs);
      if (cbRes === undefined || cbRes === null || cbRes === true || (typeof cbRes === "object" && cbRes.ok !== false && cbRes.sent !== false)) return mapOk(cbRes);
      return { ok: false, sent: false, error: cbRes?.error || "Auto-send held unsent", relayResult: cbRes || null };
    }
    const messenger = effOpts.runtimeMessenger || this.runtimeMessenger || this.injector?.runtimeMessenger || null;
    if (typeof messenger === "function") {
      const relayRes = await messenger({
        type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear, fileSpecs: safeSpecs, prompt: formattedReply, shouldSend: true,
        ...(sendCtx.isSprintTurn ? { isSprintTurn: true } : {}),
      });
      if (relayRes && relayRes.ok && relayRes.sent !== false) return mapOk(relayRes);
      return { ok: false, sent: false, error: relayRes?.error || "Auto-send held unsent", relayResult: relayRes || null };
    }
    const rt = globalThis.window?.__WMC_GEMINI_RUNTIME__;
    if (typeof rt?.injectPromptAndSend === "function") {
      await rt.injectPromptAndSend(formattedReply);
      return { ok: true, sent: true, baseline: null, relayResult: { ok: true, sent: true } };
    }
    return { ok: false, sent: false, error: "Auto-send relay unavailable", relayResult: null };
  }

  /** Returns true when a standalone settled [READ] block on the last turn should auto-evaluate. */
  shouldAutoEvaluateBlock(turn, block, isLastTurn, bridgeOnline, compactedDetected) {
    if (!isLastTurn || !turn || turn.isStreaming) return false;
    if (!bridgeOnline || compactedDetected) return false;
    if (typeof this.isYoloTabOwned === "function" && this.isYoloTabOwned(turn)) return false;
    if (SprintDiscoveryCoalescer.ownsYoloTab(this.sprintController, [turn])) return false;
    if (turn.failureVerdict && turn.failureVerdict.isFailed) return false;
    if (!block || block.allTagsClosed === false) return false;
    if (ReadCardController._blockHasProbe(block)) return false;
    if (
      Array.isArray(turn.captureBlocks) &&
      turn.captureBlocks.some((b) => ReadCardController._blockHasProbe(b))
    ) {
      return false;
    }
    const hasRead =
      Boolean(block.hasReadBlock) ||
      (Array.isArray(block.channels) && block.channels.includes("READ"));
    if (!hasRead || this.hasAutoEvaluated(block.blockId)) return false;
    const st = this.ensureCardState(block);
    if (st.busy || !st.valid || st.hasSiblingProbe) return false;
    if (Array.isArray(block.channels) && block.channels.some((c) => c !== "READ")) {
      return false;
    }
    return true;
  }

  async _executeReadRequest(block, opts = {}, isAuto = false, onNotify = null) {
    const effOpts = opts && typeof opts === "object" ? opts : {};
    const gearTag = String(effOpts.gearTag || "[HIGH]").trim() || "[HIGH]";
    const turnNum = ReadCardController._clampTurn(effOpts.turnNumber ?? block?.turnNumber, 1);
    const st = this.ensureCardState(block);
    const autoSend = effOpts.autoSend !== undefined ? Boolean(effOpts.autoSend) : (!isAuto && Boolean(st.draftAutoSend));
    const guard = this.compactionGuard || effOpts.compactionGuard || this.injector?.compactionGuard || null;
    const filePadId = SprintDiscoveryCoalescer.resolveNextFilePadId(guard);
    this.markEvaluated(block.blockId);
    st.alreadyEvaluated = true;
    if (!st.valid) { Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err" }); return { ok: false, sent: false, error: st.badgeText }; }
    if (!this.bridge || typeof this.bridge.readFiles !== "function") { Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: "hodo bridge unavailable" }); return { ok: false, sent: false, error: st.badgeText }; }
    Object.assign(st, { busy: true, status: "RUNNING", badgeTone: "info", badgeText: `Reading ${st.readPaths.length} workspace slice(s) via hodo…` });
    try {
      const res = await this.bridge.readFiles({ files: st.readPaths, turnNumber: turnNum, chatScope: this.pathScope, file_pad_id: filePadId });
      if (!res || !res.ok || !res.data || !res.data.formatted_reply) {
        Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${res?.data?.error || res?.error || "Read failed"}` });
        return { ok: false, sent: false, error: st.badgeText };
      }
      let rawReply = String(res.data.formatted_reply).trim();
      const normSpecs = (Array.isArray(res.data.file_specs) ? res.data.file_specs : []).map((sp) => {
        const norm = ReadCardController._normalizePackSpecTurn(sp, turnNum, rawReply);
        rawReply = norm.replyText;
        return norm.spec;
      });
      const fileSpecs = SprintBatchHydrator.extractReadPackSpecs({ ...res.data, file_specs: normSpecs }, {
        injector: this.injector || null, compactionGuard: guard,
      });
      const formattedReply = GemxConfig.parsePromptGearTag(rawReply) !== "NONE" ? rawReply : `${gearTag}\n${rawReply}`;
      st.lastFileSpecs = fileSpecs.slice();
      this._recordStagedTurnSpecs({ ...block, turnNumber: turnNum }, fileSpecs, formattedReply, false, effOpts);
      if (autoSend) {
        const sendRes = await this._dispatchAutoSendRead(formattedReply, gearTag, fileSpecs, effOpts);
        st.busy = false;
        if (!sendRes.ok) { Object.assign(st, { status: "ERROR", badgeTone: "err", badgeText: sendRes.error || "Auto-send held unsent" }); return { ok: false, sent: false, fileSpecs, error: st.badgeText }; }
        const foNotice = InteractivePickerFailOpenPolicy.formatCardNotice("READ", sendRes, { gear: gearTag, prompt: formattedReply });
        st.status = isAuto ? "SENT_AUTO" : "SENT_MANUAL";
        st.badgeTone = "ok";
        st.badgeText = foNotice ? `⚠️ Read ${st.readPaths.length} slice(s) & sent (picker unverified)` : `✅ Read ${st.readPaths.length} slice(s) & sent reply`;
        st.primaryAction = ReadCardController.formatPrimaryButtonLabel(st, true);
        if (foNotice && typeof onNotify === "function") onNotify(foNotice, false);
        return { ok: true, autoSent: isAuto, sent: true, ...(sendRes.failOpenUnverified ? { failOpenUnverified: true, pickerWarning: sendRes.pickerWarning } : {}), baseline: sendRes.baseline, formattedReply, fileSpecs, data: res.data };
      }
      if (fileSpecs.length > 0 && typeof this.injector?.stageSpecsInComposer === "function") await this.injector.stageSpecsInComposer(fileSpecs, formattedReply);
      else if (typeof this.injector?.stageRetryPromptInComposer === "function") await this.injector.stageRetryPromptInComposer(formattedReply);
      st.busy = false;
      st.status = isAuto ? "STAGED_AUTO" : "STAGED_MANUAL";
      st.badgeTone = "ok";
      st.badgeText = fileSpecs.length > 0 ? `✅ Attached ${fileSpecs[0].name || "read pack"} & staged summary` : `✅ Staged ${st.readPaths.length} [READ] slice(s) in composer`;
      st.primaryAction = ReadCardController.formatPrimaryButtonLabel(st, false);
      if (typeof onNotify === "function") onNotify(`📖 Staged ${st.readPaths.length} [READ] slice(s) in prompt box — review & press Enter.`);
      return { ok: true, autoStaged: isAuto, autoSent: false, sent: false, formattedReply, fileSpecs, data: res.data };
    } catch (err) {
      Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${err?.message || String(err)}` });
      return { ok: false, sent: false, error: st.badgeText };
    }
  }

  /** Evaluates a standalone [READ] block automatically and stages or sends slices. */
  async evaluateAutoRead(block, onNotify = null, opts = {}) {
    if (onNotify && typeof onNotify === "object" && (!opts || Object.keys(opts).length === 0)) {
      opts = onNotify;
      onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    }
    return await this._executeReadRequest(block, opts, true, onNotify);
  }

  /** Evaluates or re-reads a [READ] block interactively on button click. */
  async runInteractiveRead(block, opts = {}, onNotify = null) {
    return await this._executeReadRequest(block, opts, false, onNotify);
  }
}
