/** Maintains O(1) archived/saving turn Sets for coloring k in T{k}/{N} and rendering ARCHIVE DRIFT. */

const CHAT_PATH_RE = /^(?:\/u\/\d+)?\/app\/([A-Za-z0-9_.-]{1,128})(?:\/|$)/i;
const ROOT_APP_RE = /^(?:\/u\/\d+)?\/app\/?$/i;

/** Colors T{k}/{N} green/amber/red in O(1) with zero scroll-time HTTP calls and surfaces ARCHIVE DRIFT. */
export class TurnArchiveBadgeController {
  /** Initializes per-chat O(1) Sets, click-to-archive handler, and drift pill bindings. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.onArchiveTurn = typeof opts.onArchiveTurn === "function" ? opts.onArchiveTurn : null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    this.activeChatId = "";
    this._chats = new Map();
    this._lastTurnBadgeEl = null;
    this._lastTurnNum = 0;
    this._lastTotalTurns = 0;
    this.driftPillEl = null;
  }

  /** Returns Shadow-DOM CSS rules for T{k}/{N} archive states and the amber ARCHIVE DRIFT pill. */
  static getStyles() {
    return [
      "#gxTurnBadge.gx-turn-archived .gx-turn-k, #gxTurnBadge.gx-turn-archived { color: #34d399; }",
      "#gxTurnBadge.gx-turn-saving .gx-turn-k, #gxTurnBadge.gx-turn-saving { color: #fbbf24; }",
      "#gxTurnBadge.gx-turn-missing .gx-turn-k, #gxTurnBadge.gx-turn-missing { color: #f87171; cursor: pointer; }",
      "#gxArchiveDriftPill {",
      "  display: none; align-items: center; padding: 2px 6px; border-radius: 999px;",
      "  font-size: 10px; font-weight: 700; letter-spacing: 0.03em;",
      "  border: 1px solid rgba(251, 191, 36, 0.65); background: rgba(245, 158, 11, 0.18); color: #fcd34d;",
      "}",
      "#gxArchiveDriftPill.gx-drift-visible { display: inline-flex; }",
    ].join("\n");
  }

  /** Extracts a lowercase Gemini chat_id from a pathname, URL, or bare ID, else empty string. */
  static extractChatId(rawScopeOrId = "") {
    const raw = String(rawScopeOrId || "").trim();
    if (!raw) return "";
    let clean = raw;
    try {
      clean = /^https?:\/\//i.test(raw) ? new URL(raw).pathname : raw.split(/[?#]/)[0];
    } catch (_) {}
    if (!clean || ROOT_APP_RE.test(clean)) return "";
    const m = clean.match(CHAT_PATH_RE);
    if (m && m[1]) return m[1].toLowerCase();
    return /^[A-Za-z0-9_.-]{1,128}$/.test(clean) && !clean.includes("..") && clean !== "." && clean.toLowerCase() !== "app"
      ? clean.toLowerCase()
      : "";
  }

  /** Switches the active chat scope and refreshes the drift pill without HTTP calls. */
  syncScope(scopeOrChatId = "") {
    const cid = TurnArchiveBadgeController.extractChatId(scopeOrChatId);
    this.activeChatId = cid;
    if (cid) this._ensureChat(cid);
    this._syncDriftPill();
    return cid;
  }

  /** Hydrates O(1) archivedTurns and savingTurns Sets from /status, /session-sync, or /archive-* payloads. */
  hydrateFromPayload(payload = null, explicitChatId = "") {
    if (!payload || typeof payload !== "object") return false;
    const src = payload.archive_status || payload.data?.archive_status || payload.data || payload;
    const cid = TurnArchiveBadgeController.extractChatId(
      explicitChatId || src.chat_id || payload.chat_id || payload.chat_scope || this.activeChatId
    );
    if (!cid) return false;
    const st = this._ensureChat(cid);
    let changed = false;
    const archivedList = Array.isArray(src.archived_turns)
      ? src.archived_turns
      : Array.isArray(payload.archived_turns)
      ? payload.archived_turns
      : null;
    const savingList = Array.isArray(src.saving_turns)
      ? src.saving_turns
      : Array.isArray(payload.saving_turns)
      ? payload.saving_turns
      : null;
    if (archivedList) {
      st.archivedTurns = new Set(archivedList.filter((n) => Number.isInteger(n) && n >= 1));
      for (const n of st.archivedTurns) st.savingTurns.delete(n);
      changed = true;
    }
    if (savingList) {
      st.savingTurns = new Set(savingList.filter((n) => Number.isInteger(n) && n >= 1 && !st.archivedTurns.has(n)));
      changed = true;
    }
    if (changed && cid === this.activeChatId && this._lastTurnBadgeEl && this._lastTurnNum >= 1) {
      this.applyTurnBadge(this._lastTurnBadgeEl, this._lastTurnNum, this._lastTotalTurns);
    }
    return changed;
  }

  /** Marks turnIndex as in-flight saving (amber) in O(1) for chatId. */
  markSaving(chatId, turnIndex) {
    const cid = TurnArchiveBadgeController.extractChatId(chatId || this.activeChatId);
    const idx = Number(turnIndex);
    if (!cid || !Number.isInteger(idx) || idx < 1) return false;
    const st = this._ensureChat(cid);
    st.savingTurns.add(idx);
    if (cid === this.activeChatId && this._lastTurnBadgeEl && this._lastTurnNum === idx) {
      this.applyTurnBadge(this._lastTurnBadgeEl, this._lastTurnNum, this._lastTotalTurns);
    }
    return true;
  }

  /** Marks turnIndex archived (green) in O(1) and reconciles optional server archived_turns arrays. */
  markArchived(chatId, turnIndex = null, serverPayload = null) {
    const cid = TurnArchiveBadgeController.extractChatId(chatId || this.activeChatId);
    if (!cid) return false;
    const st = this._ensureChat(cid);
    if (serverPayload && typeof serverPayload === "object") {
      this.hydrateFromPayload(serverPayload, cid);
    }
    const idx = Number(turnIndex);
    if (Number.isInteger(idx) && idx >= 1) {
      st.savingTurns.delete(idx);
      st.archivedTurns.add(idx);
    }
    if (cid === this.activeChatId && this._lastTurnBadgeEl && this._lastTurnNum >= 1) {
      this.applyTurnBadge(this._lastTurnBadgeEl, this._lastTurnNum, this._lastTotalTurns);
    }
    return true;
  }

  /** Updates the selector-drift canary state for chatId and synchronizes the amber HUD pill. */
  setDriftState(chatId, driftInfo = null) {
    const cid = TurnArchiveBadgeController.extractChatId(chatId || this.activeChatId);
    if (!cid) return false;
    const st = this._ensureChat(cid);
    st.drift = Boolean(driftInfo?.drift);
    st.driftReason = String(driftInfo?.reason || (st.drift ? "ARCHIVE DRIFT: 0 turns matched" : ""));
    if (cid === this.activeChatId) this._syncDriftPill();
    return st.drift;
  }

  /** Returns O(1) disk archive state ('archived', 'saving', 'missing', or 'unscoped') for turnIndex. */
  getTurnStatus(turnIndex, chatId = this.activeChatId) {
    const cid = TurnArchiveBadgeController.extractChatId(chatId || this.activeChatId);
    const idx = Number(turnIndex);
    if (!cid || !Number.isInteger(idx) || idx < 1) return "unscoped";
    const st = this._chats.get(cid);
    if (st?.savingTurns.has(idx)) return "saving";
    if (st?.archivedTurns.has(idx)) return "archived";
    return "missing";
  }

  /** Colors k in T{k}/{N} green, amber, or red (click to archive) in O(1) with zero HTTP calls. */
  applyTurnBadge(badgeEl, currentTurn, totalTurns, opts = {}) {
    if (!badgeEl) return "unscoped";
    const k = Math.max(0, Number(currentTurn) || 0);
    const n = Math.max(0, Number(totalTurns) || 0);
    this._lastTurnBadgeEl = badgeEl;
    this._lastTurnNum = k;
    this._lastTotalTurns = n;
    const cid = TurnArchiveBadgeController.extractChatId(opts.chatId || this.activeChatId);
    const status = k >= 1 && n >= 1 ? this.getTurnStatus(k, cid) : "unscoped";
    badgeEl.textContent = `T${k}/${n}`;
    badgeEl.setAttribute?.("data-turn-index", String(k));
    badgeEl.setAttribute?.("data-archive-state", status);
    badgeEl.classList?.toggle?.("gx-turn-archived", status === "archived");
    badgeEl.classList?.toggle?.("gx-turn-saving", status === "saving");
    badgeEl.classList?.toggle?.("gx-turn-missing", status === "missing");
    if (status === "archived") {
      badgeEl.title = `Turn ${k} of ${n} archived on disk (green).`;
    } else if (status === "saving") {
      badgeEl.title = `Turn ${k} of ${n} saving to disk (amber).`;
    } else if (status === "missing") {
      badgeEl.title = `Turn ${k} of ${n} not archived on disk (red) - click to archive Turn ${k}.`;
    } else {
      badgeEl.title = `Turn ${k} of ${n}`;
    }
    return status;
  }

  /** Mounts the amber ARCHIVE DRIFT canary pill onto railEl idempotently. */
  mountDriftPill(railEl, beforeEl = null) {
    if (!this.doc || typeof this.doc.createElement !== "function" || !railEl) return null;
    if (!this.driftPillEl || this.driftPillEl.parentNode !== railEl) {
      const pill = this.doc.createElement("span");
      pill.id = "gxArchiveDriftPill";
      pill.className = "gx-pill";
      pill.textContent = "ARCHIVE DRIFT";
      if (beforeEl && beforeEl.parentNode === railEl && typeof railEl.insertBefore === "function") {
        railEl.insertBefore(pill, beforeEl);
      } else if (typeof railEl.appendChild === "function") {
        railEl.appendChild(pill);
      }
      this.driftPillEl = pill;
    }
    this._syncDriftPill();
    return this.driftPillEl;
  }

  /** Triggers 1-click single-turn archiving when clicking a missing (red) turn badge. */
  async handleBadgeClick(turnIndex = null) {
    const k = Number(turnIndex ?? this._lastTurnNum);
    if (!Number.isInteger(k) || k < 1 || !this.activeChatId) return { ok: false, skipped: true };
    if (this.getTurnStatus(k, this.activeChatId) !== "missing") return { ok: false, skipped: true };
    if (!this.onArchiveTurn) return { ok: false, skipped: true };
    this.markSaving(this.activeChatId, k);
    return await this.onArchiveTurn(k);
  }

  _ensureChat(cid) {
    let st = this._chats.get(cid);
    if (!st) {
      st = { archivedTurns: new Set(), savingTurns: new Set(), drift: false, driftReason: "" };
      this._chats.set(cid, st);
    }
    return st;
  }

  _syncDriftPill() {
    if (!this.driftPillEl) return;
    const st = this.activeChatId ? this._chats.get(this.activeChatId) : null;
    const visible = Boolean(st?.drift);
    this.driftPillEl.classList?.toggle?.("gx-drift-visible", visible);
    this.driftPillEl.title = visible ? st.driftReason : "";
  }
}
