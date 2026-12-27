/**
 * Per-block Mode B disposition tracker, 1-click Skip toggle, pre-send warning
 * helper, and <= 400B [WMC-BLOCK-RECEIPTS ...] outbound prompt stamper.
 */

import { GemxConfig } from "./GemxConfig.js";

const STORAGE_KEY_PREFIX = "wmcGemxBlockDispositions_v1::";
const RECEIPT_LINE_RE = /^\[WMC-BLOCK-RECEIPTS(?:\s+(?:v\d+|t=\d+))*:\s*[^\r\n\[\]]+\]$/i;
const KV_TAIL_LINE_RE = /^\[WMC-KV(?:-PAD|-FILE-PAD)?\s+[^\r\n]*\]$/i;
const FENCE_TOGGLE_RE = /^[ \t]*(`{3,6}|~{3,6})/;
const ACTIONABLE_CHANNELS = new Set([
  "FILE", "FILE_PART", "PATCH", "APPEND", "READ", "PROBE", "EXEC",
  "ATTACH", "SPRINT", "SPRINT_UPDATE", "MEM", "RFQ", "JSON", "TODO", "REM", "ADD",
]);

/** Manages Mode B block dispositions, Skip controls, pre-send gates, and receipts. */
export class BlockDispositionTracker {
  static MAX_RECEIPT_BYTES = 400;
  static MODAL_ID = "wmc-gemx-unhandled-blocks-modal";
  static DISPOSITIONS = Object.freeze({
    PENDING: "PENDING",
    APPLIED: "APPLIED",
    RAN: "RAN",
    QUEUED: "QUEUED",
    SKIPPED: "SKIPPED",
    FAILED: "FAILED",
  });

  /** Initialize per-chat disposition storage, byte cap, and watermark state. */
  constructor(opts = {}) {
    this.sessionStore = opts.sessionStore !== undefined ? opts.sessionStore : globalThis.sessionStorage || null;
    this.pathScope = String(opts.pathScope || globalThis.location?.pathname || "/app").trim() || "/app";
    this.maxReceiptBytes = Math.min(
      BlockDispositionTracker.MAX_RECEIPT_BYTES,
      Math.max(64, Number(opts.maxReceiptBytes) || BlockDispositionTracker.MAX_RECEIPT_BYTES)
    );
    this.lastStampedTurn = 0;
    this.dispositions = new Map();
    this._loadFromStorage();
  }

  /** Return true when line is a bracketed WMC-BLOCK-RECEIPTS trailer stamp. */
  static isReceiptLine(line = "") {
    const clean = String(line ?? "").replace(/[\u200b\ufeff]/g, "").replace(/\u00a0/g, " ").trim();
    return Boolean(clean && RECEIPT_LINE_RE.test(clean));
  }

  /** Strip WMC-BLOCK-RECEIPTS lines outside fenced code blocks cleanly. */
  static stripBlockReceipts(rawText = "") {
    const src = String(rawText ?? "");
    if (!src || !/WMC-BLOCK-RECEIPTS/i.test(src)) return src;
    const norm = src.replace(/\r\n?/g, "\n");
    const lines = norm.split("\n");
    const kept = [];
    let fenceChar = "";
    let fenceLen = 0;
    let removedAny = false;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const mFence = ln.match(FENCE_TOGGLE_RE);
      if (mFence) {
        const tok = mFence[1];
        if (!fenceChar) {
          fenceChar = tok[0];
          fenceLen = tok.length;
        } else if (tok[0] === fenceChar && tok.length >= fenceLen && ln.trim() === tok) {
          fenceChar = "";
          fenceLen = 0;
        }
        kept.push(ln);
        continue;
      }
      if (!fenceChar && BlockDispositionTracker.isReceiptLine(ln)) {
        removedAny = true;
        continue;
      }
      kept.push(ln);
    }
    if (!removedAny) return src;
    while (kept.length > 0 && !kept[kept.length - 1].trim()) kept.pop();
    return kept.join("\n").replace(/\n{3,}/g, "\n\n");
  }

  /** Migrate /app -> /app/<id> dispositions or reload state on chat switch. */
  syncPathScope(nextScope) {
    const cleanNext = String(nextScope || "").trim() || "/app";
    if (cleanNext === this.pathScope) return false;
    const prev = this.pathScope;
    const normPrev = prev.replace(/\/+$/, "") || "/app";
    this.pathScope = cleanNext;
    if (/^(?:\/u\/\d+)?\/app$/.test(normPrev) && cleanNext.startsWith(normPrev + "/")) {
      this._persistToStorage();
      try {
        this.sessionStore?.removeItem?.(STORAGE_KEY_PREFIX + prev);
        this.sessionStore?.removeItem?.(STORAGE_KEY_PREFIX + normPrev);
      } catch (_) {}
      return true;
    }
    this.dispositions.clear();
    this.lastStampedTurn = 0;
    this._loadFromStorage();
    return true;
  }

  /** Record a canonical disposition status for a Mode B block or blockId. */
  recordDisposition(blockOrId, status, meta = {}) {
    const normStatus = BlockDispositionTracker._normalizeStatus(status);
    const info = BlockDispositionTracker._extractBlockMeta(blockOrId, meta);
    if (!info.blockId) return null;
    const prev = this.dispositions.get(info.blockId) || null;
    const record = {
      blockId: info.blockId,
      parentBlockId: info.parentBlockId || prev?.parentBlockId || info.blockId,
      turnNumber: info.turnNumber || prev?.turnNumber || 1,
      ordinal: info.ordinal || prev?.ordinal || 1,
      ref: BlockDispositionTracker._formatRef(info.turnNumber || prev?.turnNumber || 1, info.ordinal || prev?.ordinal || 1),
      channel: info.channel || prev?.channel || "FILE",
      status: normStatus,
      prevStatus: meta.prevStatus !== undefined ? meta.prevStatus : prev?.prevStatus || null,
      committedTurn: normStatus === "PENDING" ? 0 : (meta.committedTurn ?? 0),
    };
    this.dispositions.set(info.blockId, record);
    this._persistToStorage();
    return { ...record };
  }

  /** Resolve stored or live-inferred disposition metadata for blockOrId. */
  getDisposition(blockOrId, inferCtx = null) {
    const info = BlockDispositionTracker._extractBlockMeta(blockOrId);
    const stored = info.blockId ? this.dispositions.get(info.blockId) || null : null;
    if (stored && stored.status === "SKIPPED") return { ...stored };
    const inferredStatus = BlockDispositionTracker._inferLiveStatus(blockOrId, info, inferCtx);
    if (inferredStatus) {
      return {
        blockId: info.blockId,
        parentBlockId: info.parentBlockId || info.blockId,
        turnNumber: info.turnNumber || stored?.turnNumber || 1,
        ordinal: info.ordinal || stored?.ordinal || 1,
        ref: BlockDispositionTracker._formatRef(info.turnNumber || stored?.turnNumber || 1, info.ordinal || stored?.ordinal || 1),
        channel: info.channel || stored?.channel || "FILE",
        status: inferredStatus,
        prevStatus: stored?.prevStatus || null,
        committedTurn: stored?.committedTurn || 0,
      };
    }
    if (stored) return { ...stored };
    return {
      blockId: info.blockId,
      parentBlockId: info.parentBlockId || info.blockId,
      turnNumber: info.turnNumber || 1,
      ordinal: info.ordinal || 1,
      ref: BlockDispositionTracker._formatRef(info.turnNumber || 1, info.ordinal || 1),
      channel: info.channel || "FILE",
      status: BlockDispositionTracker.DISPOSITIONS.PENDING,
      prevStatus: null,
      committedTurn: 0,
    };
  }

  /** Toggle 1-click Skip state on blockOrId and restore prior status on unskip. */
  toggleSkip(blockOrId, meta = {}) {
    const cur = this.getDisposition(blockOrId, meta.inferCtx || meta);
    if (!cur.blockId) return { skipped: false, status: "PENDING", record: cur };
    if (cur.status === "SKIPPED") {
      const fallback = cur.prevStatus && cur.prevStatus !== "SKIPPED" ? cur.prevStatus : "PENDING";
      if (fallback === "PENDING") {
        this.dispositions.delete(cur.blockId);
        this._persistToStorage();
        const restored = this.getDisposition(blockOrId, meta.inferCtx || meta);
        return { skipped: false, status: restored.status, record: restored };
      }
      const rec = this.recordDisposition(blockOrId, fallback, { ...meta, prevStatus: null });
      return { skipped: false, status: rec.status, record: rec };
    }
    const rec = this.recordDisposition(blockOrId, "SKIPPED", { ...meta, prevStatus: cur.status });
    return { skipped: true, status: "SKIPPED", record: rec };
  }

  /** Evaluate settled turns or blocks for unhandled PENDING Mode B blocks. */
  evaluatePreSend(turnsOrBlocks = [], opts = {}) {
    const blocks = BlockDispositionTracker._collectScopedBlocks(turnsOrBlocks, opts);
    if (opts.bypassWarning || opts.yoloActive) {
      return { ok: true, shouldWarn: false, bypassed: true, unhandledBlocks: [], allBlocks: blocks, warningMessage: "", skipAll: () => 0 };
    }
    const evaluated = blocks.map((b) => this.getDisposition(b, opts.inferCtx || opts));
    const unhandled = evaluated.filter((d) => d.status === "PENDING");
    const refs = unhandled.map((u) => `${u.ref} (${u.channel})`).join(", ");
    const warningMessage = unhandled.length > 0
      ? `Unhandled Mode B block(s) on settled turn: ${refs}. Apply, Skip, or confirm Send Anyway.`
      : "";
    const skipAll = () => {
      for (const item of unhandled) this.recordDisposition(item, "SKIPPED");
      return unhandled.length;
    };
    return { ok: unhandled.length === 0, shouldWarn: unhandled.length > 0, bypassed: false, unhandledBlocks: unhandled, allBlocks: evaluated, warningMessage, skipAll };
  }

  /** Render or replace the pre-send unhandled-block confirmation modal in doc. */
  showPreSendWarningModal(doc, verdict, callbacks = {}) {
    if (!doc || typeof doc.createElement !== "function" || !verdict?.shouldWarn) return null;
    BlockDispositionTracker._removeExistingModal(doc);
    const modal = Object.assign(doc.createElement("div"), { id: BlockDispositionTracker.MODAL_ID });
    modal.setAttribute?.("data-gemx-injected", "1");
    modal.setAttribute?.("role", "dialog");
    modal.style.cssText = "position:fixed;top:112px;right:18px;z-index:2147483646;max-width:460px;padding:12px 14px;border-radius:9px;background:#1e1b4b;border:1px solid #f59e0b;color:#fef3c7;box-shadow:0 12px 30px rgba(0,0,0,0.55);display:flex;flex-direction:column;gap:8px;font-size:12px;";
    const titleEl = Object.assign(doc.createElement("strong"), { textContent: "⚠️ Unhandled Mode B Capture Block(s)" });
    const msgEl = Object.assign(doc.createElement("div"), { textContent: verdict.warningMessage });
    const btnRow = doc.createElement("div");
    btnRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;";
    const close = () => BlockDispositionTracker._removeExistingModal(doc, modal);
    const addBtn = (id, label, bg, border, onClick) => {
      const btn = Object.assign(doc.createElement("button"), { type: "button", id, textContent: label });
      btn.style.cssText = `padding:4px 10px;border-radius:6px;border:1px solid ${border};background:${bg};color:#fff;font-size:11px;font-weight:700;cursor:pointer;`;
      btn.addEventListener?.("click", async () => { close(); await onClick?.(); });
      btnRow.appendChild(btn);
    };
    addBtn("gxBtnSkipAllAndSend", "⏭ Skip All & Send", "#065f46", "#34d399", async () => {
      verdict.skipAll?.();
      await callbacks.onSkipAllAndSend?.();
    });
    addBtn("gxBtnUnhandledSendAnyway", "🚀 Send Anyway", "#92400e", "#fbbf24", callbacks.onSendAnyway);
    addBtn("gxBtnUnhandledCancel", "Cancel", "#334155", "#94a3b8", callbacks.onCancel);
    modal.appendChild(titleEl);
    modal.appendChild(msgEl);
    modal.appendChild(btnRow);
    (optsHost(doc, callbacks.hostEl))?.appendChild?.(modal);
    return { modal, close };
  }

  /** Render disposition badge and 1-click Skip toggle button onto a Mode B bar. */
  renderBarControls(doc, block, hostEl, opts = {}) {
    if (!doc || !block || !hostEl || typeof doc.createElement !== "function") return null;
    const disp = this.getDisposition(block, opts.inferCtx || opts);
    if (!disp.blockId) return null;
    let wrap = typeof hostEl.querySelector === "function"
      ? hostEl.querySelector(`[data-block-disp-wrap="${disp.blockId}"]`)
      : null;
    if (!wrap) {
      wrap = doc.createElement("span");
      wrap.setAttribute?.("data-gemx-injected", "1");
      wrap.setAttribute?.("data-block-disp-wrap", disp.blockId);
      wrap.style.cssText = "display:inline-flex;align-items:center;gap:5px;";
      hostEl.appendChild(wrap);
    }
    wrap.innerHTML = "";
    const meta = BlockDispositionTracker._describeStatusUi(disp.status);
    const badge = Object.assign(doc.createElement("span"), { textContent: meta.badgeText, title: `Disposition ${disp.ref}: ${disp.status}` });
    badge.setAttribute?.("data-block-disposition", disp.status);
    badge.style.cssText = `padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;color:${meta.fg};background:${meta.bg};border:1px solid ${meta.border};`;
    const isSkipped = disp.status === "SKIPPED";
    const skipBtn = Object.assign(doc.createElement("button"), {
      type: "button",
      textContent: isSkipped ? "↩ Unskip" : "Skip",
      title: isSkipped ? "Restore block to active disposition" : "Skip this Mode B block and stamp receipt",
    });
    skipBtn.setAttribute?.("data-block-skip-btn", disp.blockId);
    skipBtn.style.cssText = "padding:2px 7px;border-radius:5px;border:1px solid rgba(148,163,184,0.45);background:#1e293b;color:#e2e8f0;font-size:10.5px;font-weight:700;cursor:pointer;";
    skipBtn.addEventListener?.("click", () => {
      const next = this.toggleSkip(block, opts);
      this.renderBarControls(doc, block, hostEl, opts);
      opts.onChange?.(next);
    });
    wrap.appendChild(badge);
    wrap.appendChild(skipBtn);
    return wrap;
  }

  /** Format a single-line <= 400B WMC-BLOCK-RECEIPTS summary string. */
  formatReceiptLine(opts = {}) {
    const entries = this._collectReceiptEntries(opts);
    if (entries.length === 0) return "";
    const maxBytes = Math.min(
      BlockDispositionTracker.MAX_RECEIPT_BYTES,
      Math.max(64, Number(opts.maxBytes) || this.maxReceiptBytes)
    );
    const tNum = Number(opts.turnIndex ?? opts.turnNumber);
    const prefix = Number.isInteger(tNum) && tNum > 0
      ? `[WMC-BLOCK-RECEIPTS v1 t=${tNum}: `
      : "[WMC-BLOCK-RECEIPTS v1: ";
    const tokens = entries.map((e) => {
      const ch = BlockDispositionTracker._sanitizeToken(e.channel, 14);
      const st = BlockDispositionTracker._sanitizeToken(e.status, 12) || "PENDING";
      return ch ? `${e.ref}=${st}(${ch})` : `${e.ref}=${st}`;
    });
    const full = `${prefix}${tokens.join(" ")}]`;
    if (GemxConfig.utf8ByteLength(full) <= maxBytes) return full;
    const kept = [];
    for (let i = tokens.length - 1; i >= 0; i--) {
      const candKept = [tokens[i], ...kept];
      const omitted = tokens.length - candKept.length;
      const body = omitted > 0 ? `...+${omitted} ${candKept.join(" ")}` : candKept.join(" ");
      if (GemxConfig.utf8ByteLength(`${prefix}${body}]`) <= maxBytes) {
        kept.unshift(tokens[i]);
      } else {
        break;
      }
    }
    if (kept.length > 0) {
      const omitted = tokens.length - kept.length;
      return `${prefix}${omitted > 0 ? `...+${omitted} ` : ""}${kept.join(" ")}]`;
    }
    const shortLast = entries[entries.length - 1];
    const minBody = tokens.length > 1
      ? `...+${tokens.length - 1} ${shortLast.ref}=${BlockDispositionTracker._sanitizeToken(shortLast.status, 12)}`
      : `${shortLast.ref}=${BlockDispositionTracker._sanitizeToken(shortLast.status, 12)}`;
    const minLine = `${prefix}${minBody}]`;
    return GemxConfig.utf8ByteLength(minLine) <= maxBytes ? minLine : `${prefix}...+${tokens.length}]`;
  }

  /** Stamp <= 400B WMC-BLOCK-RECEIPTS idempotently ahead of any WMC-KV tail. */
  stampOutboundPrompt(promptText = "", opts = {}) {
    const cleanInput = BlockDispositionTracker.stripBlockReceipts(String(promptText ?? ""));
    if (!cleanInput.trim()) return { stamped: false, receiptLine: "", byteLength: 0, promptText: cleanInput };
    const receiptLine = this.formatReceiptLine(opts);
    if (!receiptLine) {
      const hadOld = cleanInput !== String(promptText ?? "").replace(/\r\n?/g, "\n");
      return { stamped: hadOld, receiptLine: "", byteLength: 0, promptText: cleanInput };
    }
    const lines = cleanInput.split("\n");
    const kvTail = [];
    while (lines.length > 0) {
      const tail = lines[lines.length - 1].trim();
      if (!tail && kvTail.length === 0) { lines.pop(); continue; }
      if (KV_TAIL_LINE_RE.test(tail)) { kvTail.unshift(lines.pop().trim()); continue; }
      break;
    }
    while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
    const body = lines.join("\n");
    const trailer = [receiptLine, ...kvTail].join("\n");
    const nextPrompt = body ? `${body}\n\n${trailer}` : trailer;
    if (opts.commit !== false) this._markEntriesCommitted(opts);
    return {
      stamped: true,
      receiptLine,
      byteLength: GemxConfig.utf8ByteLength(receiptLine),
      promptText: nextPrompt,
    };
  }

  _collectReceiptEntries(opts = {}) {
    if (Array.isArray(opts.entries)) return opts.entries.map((e, i) => this.getDisposition(e, opts.inferCtx || opts) || e).filter((e) => e?.ref);
    const hasTurnsInput = Array.isArray(opts.turns) || Array.isArray(opts.blocks);
    if (hasTurnsInput) {
      const blocks = BlockDispositionTracker._collectScopedBlocks(opts.turns || opts.blocks, opts);
      return blocks.map((b) => this.getDisposition(b, opts.inferCtx || opts));
    }
    const out = [];
    for (const rec of this.dispositions.values()) {
      if (!opts.includeCommitted && rec.committedTurn > 0) continue;
      if (rec.status === "PENDING" && opts.onlyHandled) continue;
      out.push({ ...rec });
    }
    return out.sort((a, b) => (a.turnNumber - b.turnNumber) || (a.ordinal - b.ordinal));
  }

  _markEntriesCommitted(opts = {}) {
    const tNum = Math.max(1, Number(opts.turnIndex ?? opts.turnNumber) || (this.lastStampedTurn + 1));
    this.lastStampedTurn = Math.max(this.lastStampedTurn, tNum);
    for (const rec of this.dispositions.values()) {
      if (!rec.committedTurn) rec.committedTurn = tNum;
    }
    this._persistToStorage();
  }

  _storageKey() {
    return STORAGE_KEY_PREFIX + this.pathScope;
  }

  _loadFromStorage() {
    if (typeof this.sessionStore?.getItem !== "function") return;
    try {
      const raw = this.sessionStore.getItem(this._storageKey());
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.items)) {
        this.lastStampedTurn = Math.max(0, Number(parsed.lastStampedTurn) || 0);
        for (const item of parsed.items) {
          if (item?.blockId) this.dispositions.set(String(item.blockId), item);
        }
      }
    } catch (_) {}
  }

  _persistToStorage() {
    if (typeof this.sessionStore?.setItem !== "function") return;
    try {
      const items = Array.from(this.dispositions.values()).slice(-96);
      this.sessionStore.setItem(this._storageKey(), JSON.stringify({ lastStampedTurn: this.lastStampedTurn, items }));
    } catch (_) {}
  }

  static _normalizeStatus(rawStatus = "") {
    const up = String(rawStatus || "").trim().toUpperCase();
    return BlockDispositionTracker.DISPOSITIONS[up] || BlockDispositionTracker.DISPOSITIONS.PENDING;
  }

  static _sanitizeToken(raw = "", maxLen = 14) {
    return String(raw || "").toUpperCase().replace(/[^A-Z0-9_+]/g, "").slice(0, maxLen);
  }

  static _formatRef(turnNumber = 1, ordinal = 1) {
    const t = Math.max(1, Math.trunc(Number(turnNumber) || 1));
    const o = Math.max(1, Math.trunc(Number(ordinal) || 1));
    return `T${t}#${o}`;
  }

  static _extractBlockMeta(blockOrId, extra = {}) {
    if (typeof blockOrId === "string") {
      const bid = blockOrId.trim();
      const mTurn = bid.match(/(?:^|[-_])t(?:urn)?[-_]?(\d+)/i);
      const mOrd = bid.match(/(?:#|[-_]b(?:lk|lock)?[-_]?)(\d+)$/i);
      return {
        blockId: bid,
        parentBlockId: String(extra.parentBlockId || bid),
        turnNumber: Number(extra.turnNumber) || (mTurn ? Number(mTurn[1]) : 1),
        ordinal: Number(extra.ordinal ?? extra.blockIndex) || (mOrd ? Number(mOrd[1]) : 1),
        channel: BlockDispositionTracker._resolveChannel(extra),
      };
    }
    const blk = blockOrId && typeof blockOrId === "object" ? blockOrId : {};
    const bid = String(blk.blockId || extra.blockId || "").trim();
    const mTurn = bid.match(/(?:^|[-_])t(?:urn)?[-_]?(\d+)/i);
    const mOrd = bid.match(/(?:#|[-_]b(?:lk|lock)?[-_]?)(\d+)$/i);
    return {
      blockId: bid,
      parentBlockId: String(blk.parentBlockId || extra.parentBlockId || bid),
      turnNumber: Number(blk.turnNumber ?? extra.turnNumber) || (mTurn ? Number(mTurn[1]) : 1),
      ordinal: Number(blk.ordinal ?? blk.blockIndex ?? extra.ordinal) || (mOrd ? Number(mOrd[1]) : 1),
      channel: BlockDispositionTracker._resolveChannel(blk, extra),
    };
  }

  static _resolveChannel(blk = {}, extra = {}) {
    if (typeof extra.channel === "string" && extra.channel.trim()) return extra.channel.trim().toUpperCase();
    if (typeof blk.channel === "string" && blk.channel.trim()) return blk.channel.trim().toUpperCase();
    const chs = Array.isArray(blk.channels) && blk.channels.length > 0
      ? blk.channels
      : (typeof blk.rawText === "string" ? GemxConfig.inspectCapturePayload(blk.rawText).channels : []);
    const filtered = (chs || []).map((c) => String(c || "").toUpperCase()).filter((c) => ACTIONABLE_CHANNELS.has(c));
    return filtered.length > 0 ? filtered.slice(0, 2).join("+") : "FILE";
  }

  static _inferLiveStatus(blockOrId, info, ctx) {
    if (!ctx || typeof ctx !== "object" || !info.blockId) return null;
    const bid = info.blockId;
    const pid = info.parentBlockId || bid;
    if (ctx.appliedBlockIds instanceof Set && (ctx.appliedBlockIds.has(bid) || ctx.appliedBlockIds.has(pid))) return "APPLIED";
    const bs = ctx.blockStates instanceof Map ? ctx.blockStates.get(bid) : ctx.blockStates?.[bid];
    if (bs?.applied) return "APPLIED";
    if (bs?.quarantined || bs?.conflict || bs?.highRisk) return "FAILED";
    const ch = info.channel;
    if (ch.includes("EXEC") && (ctx.execController?.cardStates?.get?.(bid)?.queued || ctx.execController?.cardStates?.get?.(bid)?.status === "QUEUED")) return "QUEUED";
    if (ch.includes("READ") && (ctx.readController?.hasAutoEvaluated?.(bid) || ctx.readController?.cardStates?.get?.(bid)?.evaluated)) return "RAN";
    if (ch.includes("PROBE") && (ctx.probeController?.hasAutoEvaluated?.(bid) || ctx.probeController?.cardStates?.get?.(bid)?.lastResult)) return "RAN";
    if (ch.includes("ATTACH") && (ctx.attachController?.hasAutoEvaluated?.(bid) || ["STAGED", "SENT"].includes(ctx.attachController?.cardStates?.get?.(bid)?.status))) return "RAN";
    if (ch === "SPRINT" && ctx.sprintController?.hasPlanOrSeed?.()) return "RAN";
    return null;
  }

  static _isActionableBlock(blk) {
    if (!blk || typeof blk !== "object" || blk.isCaptureBlock === false) return false;
    const chs = Array.isArray(blk.channels) ? blk.channels : (typeof blk.rawText === "string" ? GemxConfig.inspectCapturePayload(blk.rawText).channels : []);
    return Array.isArray(chs) && chs.some((c) => ACTIONABLE_CHANNELS.has(String(c || "").toUpperCase()));
  }

  static _collectScopedBlocks(turnsOrBlocks = [], opts = {}) {
    if (!Array.isArray(turnsOrBlocks) || turnsOrBlocks.length === 0) return [];
    const looksLikeTurns = turnsOrBlocks.some((x) => x && typeof x === "object" && Array.isArray(x.captureBlocks));
    if (!looksLikeTurns) {
      return turnsOrBlocks
        .filter((b) => BlockDispositionTracker._isActionableBlock(b))
        .map((b, idx) => ({ ...b, ordinal: b.ordinal || b.blockIndex || idx + 1 }));
    }
    const settled = turnsOrBlocks.filter((t) => t && !t.isStreaming);
    if (settled.length === 0) return [];
    const targetTurns = opts.allTurns ? settled : [settled[settled.length - 1]];
    const out = [];
    for (const t of targetTurns) {
      const tNum = Number(t.turnNumber) || 1;
      let ord = 0;
      for (const blk of t.captureBlocks || []) {
        if (!BlockDispositionTracker._isActionableBlock(blk)) continue;
        ord += 1;
        out.push({ ...blk, turnNumber: blk.turnNumber || tNum, ordinal: blk.ordinal || blk.blockIndex || ord });
      }
    }
    return out;
  }

  static _describeStatusUi(status) {
    const table = {
      APPLIED: { badgeText: "✓ Applied", fg: "#86efac", bg: "rgba(22,163,74,0.22)", border: "#4ade80" },
      RAN: { badgeText: "✓ Ran", fg: "#93c5fd", bg: "rgba(30,64,175,0.26)", border: "#60a5fa" },
      QUEUED: { badgeText: "📥 Queued", fg: "#c4b5fd", bg: "rgba(91,33,182,0.26)", border: "#a78bfa" },
      SKIPPED: { badgeText: "⏭ Skipped", fg: "#cbd5e1", bg: "rgba(71,85,105,0.38)", border: "#94a3b8" },
      FAILED: { badgeText: "⚠ Failed", fg: "#fca5a5", bg: "rgba(153,27,27,0.32)", border: "#f87171" },
      PENDING: { badgeText: "● Unhandled", fg: "#fde68a", bg: "rgba(146,64,14,0.3)", border: "#fbbf24" },
    };
    return table[status] || table.PENDING;
  }

  static _removeExistingModal(doc, explicitNode = null) {
    const existing = explicitNode || doc?.getElementById?.(BlockDispositionTracker.MODAL_ID) || doc?.querySelector?.(`#${BlockDispositionTracker.MODAL_ID}`);
    existing?.remove?.();
    if (existing?.parentNode?.removeChild) existing.parentNode.removeChild(existing);
  }
}

function optsHost(doc, explicitHost = null) {
  return explicitHost || doc?.body || doc?.documentElement || null;
}
