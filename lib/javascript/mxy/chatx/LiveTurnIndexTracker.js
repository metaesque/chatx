/** Tracks monotonic live turn indices across virtual scroll, buffers pre-collapse thoughts, and detects selector drift. */

const KV_TURN_RE = /\[WMC-KV\s+t=(\d+)\b/i;
const TELEM_TURN_RE = /Context\s+Telemetry[\s\S]{0,160}?\bTurn\s+(\d+)\b/i;
const DRIFT_IGNORE_SEL =
  "#wmc-gemx-root, [data-gemx-injected], header, nav, aside, footer, script, style, noscript, .ql-editor, [contenteditable='true']";

/** Resolves monotonic 1-based turn indices, buffers live thoughts/stopwatches, and flags 0-turn drift. */
export class LiveTurnIndexTracker {
  static DEFAULT_DRIFT_THRESHOLD = 2;
  static MIN_DRIFT_PROSE_CHARS = 120;

  /** Initializes per-chat high-water marks, anchor maps, pre-collapse buffers, and drift counters. */
  constructor(opts = {}) {
    this.driftThreshold = Math.max(1, Number(opts.driftThreshold) || LiveTurnIndexTracker.DEFAULT_DRIFT_THRESHOLD);
    this.minDriftProseChars = Math.max(
      20,
      Number(opts.minDriftProseChars) || LiveTurnIndexTracker.MIN_DRIFT_PROSE_CHARS
    );
    this._chats = new Map();
  }

  /** Extracts an explicit 1-based turn index from a prompt WMC-KV t=N tag outside fences. */
  static extractPromptKvTurn(promptText = "") {
    const clean = LiveTurnIndexTracker._stripFences(String(promptText || ""));
    const matches = clean.match(/\[WMC-KV\s+t=(\d+)\b/gi);
    if (!matches || matches.length === 0) return null;
    const last = matches[matches.length - 1].match(KV_TURN_RE);
    const num = last ? parseInt(last[1], 10) : 0;
    return Number.isFinite(num) && num >= 1 ? num : null;
  }

  /** Extracts an explicit 1-based turn index from Context Telemetry metadata or response text. */
  static extractTelemetryTurn(turn = null) {
    if (!turn || typeof turn !== "object") return null;
    const direct = Number(turn.telemetry?.turnCount || turn.telemetry?.turnNumber || turn.telemetry?.turn || 0);
    if (Number.isInteger(direct) && direct >= 1) return direct;
    const raw = String(turn.proseOnlyText || turn.rawVisibleText || turn.response_markdown || "");
    if (!raw) return null;
    const tail = raw.slice(-2048);
    const m = tail.match(TELEM_TURN_RE);
    const num = m ? parseInt(m[1], 10) : 0;
    return Number.isFinite(num) && num >= 1 ? num : null;
  }

  /** Derives a stable anchor key from message IDs, turn UIDs, or normalized prompt prefix. */
  static extractTurnNodeKey(turn = null) {
    if (!turn || typeof turn !== "object") return "";
    for (const el of [turn.responseEl, turn.userEl]) {
      if (!el || typeof el.getAttribute !== "function") continue;
      for (const attr of ["data-message-id", "data-turn-id", "data-response-id", "data-wmc-turn-uid", "id"]) {
        const val = String(el.getAttribute(attr) || "").trim();
        if (val && !/^cdk-/i.test(val)) return `${attr}:${val}`;
      }
    }
    const prompt = String(turn.promptText || turn.prompt_markdown || "")
      .replace(/\[WMC-KV[^\]]*\]/gi, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (prompt.length >= 12) return `p:${prompt.slice(0, 120)}`; const resp = String(turn.rawVisibleText || turn.response_markdown || "") .replace(/\s+/g, " ") .trim() .toLowerCase(); return resp.length >= 16 ? `r:${resp.slice(0, 120)}` : "";
  }

  /** Seeds the per-chat high-water mark from archived turn integers or a known turn count. */
  seedHighWater(chatId, archivedTurnsOrMax) {
    const st = this._ensureChat(chatId);
    if (!st) return 0;
    let peak = st.highWater;
    if (Array.isArray(archivedTurnsOrMax) || archivedTurnsOrMax instanceof Set) {
      for (const n of archivedTurnsOrMax) {
        if (Number.isInteger(n) && n > peak) peak = n;
      }
    } else if (Number.isInteger(archivedTurnsOrMax) && archivedTurnsOrMax > peak) {
      peak = archivedTurnsOrMax;
    }
    st.highWater = peak;
    return st.highWater;
  }

  /** Returns the current monotonic high-water turn number recorded for chatId. */
  getHighWater(chatId) {
    const st = this._chats.get(LiveTurnIndexTracker._normChatId(chatId));
    return st ? st.highWater : 0;
  }

  /** Resolves monotonic 1-based turn indices for mounted DOM turns without slot regressions. */
  resolveTurnIndices(chatId, turns = []) {
    const list = Array.isArray(turns) ? turns : [];
    const st = this._ensureChat(chatId);
    if (!st || list.length === 0) return [];
    const resolved = new Array(list.length).fill(null);
    const keys = list.map((t) => LiveTurnIndexTracker.extractTurnNodeKey(t));

    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const explicit =
        LiveTurnIndexTracker.extractPromptKvTurn(t.promptText || t.prompt_markdown || "") ||
        LiveTurnIndexTracker.extractTelemetryTurn(t);
      if (explicit) {
        resolved[i] = explicit;
        continue;
      }
      const byNode = (t.responseEl && st.nodeToIndex.get(t.responseEl)) || (t.userEl && st.nodeToIndex.get(t.userEl));
      if (Number.isInteger(byNode) && byNode >= 1) {
        resolved[i] = byNode;
        continue;
      }
      if (keys[i] && st.keyToIndex.has(keys[i])) {
        resolved[i] = st.keyToIndex.get(keys[i]);
      }
    }

    this._propagateAnchoredIndices(resolved, st);
    this._recordResolvedAnchors(st, list, keys, resolved);
    return resolved;
  }

  /** Buffers live pre-collapse thoughts, response text, and 4-phase stopwatch timestamps. */
  bufferLiveTurn(chatId, turnIndex, snapshot = {}) {
    const st = this._ensureChat(chatId);
    const idx = Number(turnIndex);
    if (!st || !Number.isInteger(idx) || idx < 1) return null;
    const prev = st.buffers.get(idx) || {
      turn_index: idx,
      prompt_markdown: "",
      thinking_markdown: null,
      thought_duration_sec: null,
      step_headings: [],
      response_markdown: "",
      attachments: [],
      stopwatch: { staged_at_ms: null, sent_at_ms: null, first_chunk_at_ms: null, completed_at_ms: null },
    };
    const nextPrompt = String(snapshot.prompt_markdown || "");
    const nextResp = String(snapshot.response_markdown || "");
    const nextThink = String(snapshot.thinking_markdown || "").trim();
    const prevThink = String(prev.thinking_markdown || "").trim();
    const nextHeads = Array.isArray(snapshot.step_headings) ? snapshot.step_headings.filter(Boolean) : [];
    const mergedHeads = prev.step_headings.slice();
    for (const h of nextHeads) if (!mergedHeads.includes(h)) mergedHeads.push(h);
    const nextDur = Number.isFinite(Number(snapshot.thought_duration_sec)) ? Number(snapshot.thought_duration_sec) : null;
    const mergedSw = LiveTurnIndexTracker._mergeStopwatch(prev.stopwatch, snapshot.stopwatch || snapshot);
    const merged = {
      turn_index: idx,
      prompt_markdown: nextPrompt.length >= prev.prompt_markdown.length ? nextPrompt : prev.prompt_markdown,
      thinking_markdown: nextThink.length >= prevThink.length ? (nextThink || null) : prev.thinking_markdown,
      thought_duration_sec: nextDur ?? prev.thought_duration_sec,
      step_headings: mergedHeads,
      response_markdown: nextResp.length >= prev.response_markdown.length ? nextResp : prev.response_markdown,
      attachments:
        Array.isArray(snapshot.attachments) && snapshot.attachments.length > 0
          ? snapshot.attachments.slice()
          : prev.attachments,
      stopwatch: mergedSw,
    };
    st.buffers.set(idx, merged);
    if (idx > st.highWater) st.highWater = idx;
    return merged;
  }

  /** Returns the pre-collapse buffered turn snapshot for (chatId, turnIndex) or null. */
  getBufferedTurn(chatId, turnIndex) {
    const st = this._chats.get(LiveTurnIndexTracker._normChatId(chatId));
    return st ? st.buffers.get(Number(turnIndex)) || null : null;
  }

  /** Evaluates whether a saved chat DOM shows visible prose with zero matched turn selectors. */
  evaluateSelectorDrift({ chatId = "", doc = null, turns = [], immediate = false } = {}) {
    const st = this._ensureChat(chatId);
    if (!st) return { drift: false, consecutiveEmpty: 0, proseChars: 0, reason: "" };
    if (Array.isArray(turns) && turns.length > 0) {
      st.drift = { drift: false, consecutiveEmpty: 0, proseChars: 0, reason: "" };
      return st.drift;
    }
    const proseChars = LiveTurnIndexTracker._measureMainProseChars(doc);
    if (proseChars < this.minDriftProseChars) {
      st.drift = { drift: false, consecutiveEmpty: 0, proseChars, reason: "" };
      return st.drift;
    }
    const nextCount = (st.drift?.consecutiveEmpty || 0) + 1;
    const isDrift = immediate || nextCount >= this.driftThreshold;
    st.drift = {
      drift: isDrift,
      consecutiveEmpty: nextCount,
      proseChars,
      reason: isDrift ? `ARCHIVE DRIFT: 0 turns matched on ${proseChars}c chat DOM` : "",
    };
    return st.drift;
  }

  /** Returns the latest selector-drift canary status for chatId. */
  getDriftState(chatId) {
    const st = this._chats.get(LiveTurnIndexTracker._normChatId(chatId));
    return st ? { ...st.drift } : { drift: false, consecutiveEmpty: 0, proseChars: 0, reason: "" };
  }

  /** Clears cached indices, buffers, and drift state for chatId (or all chats if omitted). */
  clearChat(chatId = "") {
    if (!chatId) {
      this._chats.clear();
      return;
    }
    this._chats.delete(LiveTurnIndexTracker._normChatId(chatId));
  }

  _ensureChat(chatId) {
    const key = LiveTurnIndexTracker._normChatId(chatId);
    if (!key) return null;
    let st = this._chats.get(key);
    if (!st) {
      st = {
        highWater: 0,
        nodeToIndex: new WeakMap(),
        keyToIndex: new Map(),
        buffers: new Map(),
        drift: { drift: false, consecutiveEmpty: 0, proseChars: 0, reason: "" },
      };
      this._chats.set(key, st);
    }
    return st;
  }

  _propagateAnchoredIndices(resolved, st) {
    const anchorIdx = resolved.findIndex((v) => Number.isInteger(v) && v >= 1);
    if (anchorIdx >= 0) {
      for (let i = anchorIdx - 1; i >= 0; i--) {
        if (resolved[i] === null) resolved[i] = Math.max(1, resolved[i + 1] - 1);
      }
      for (let i = anchorIdx + 1; i < resolved.length; i++) {
        if (resolved[i] === null) resolved[i] = Math.max(resolved[i - 1] + 1, 1);
        else if (resolved[i] <= resolved[i - 1]) resolved[i] = resolved[i - 1] + 1;
      }
      return;
    }
    const baseStart = st.highWater > resolved.length ? st.highWater - resolved.length + 2 : 1;
    for (let i = 0; i < resolved.length; i++) {
      resolved[i] = baseStart + i;
    }
  }

  _recordResolvedAnchors(st, list, keys, resolved) {
    for (let i = 0; i < list.length; i++) {
      const idx = resolved[i];
      if (!Number.isInteger(idx) || idx < 1) continue;
      if (idx > st.highWater) st.highWater = idx;
      if (list[i].responseEl && typeof list[i].responseEl === "object") st.nodeToIndex.set(list[i].responseEl, idx);
      if (list[i].userEl && typeof list[i].userEl === "object") st.nodeToIndex.set(list[i].userEl, idx);
      if (keys[i]) st.keyToIndex.set(keys[i], idx);
    }
  }

  static _mergeStopwatch(prev = {}, incoming = {}) {
    const out = {};
    let floor = null;
    for (const k of ["staged_at_ms", "sent_at_ms", "first_chunk_at_ms", "completed_at_ms"]) {
      const pVal = Number(prev?.[k]);
      const iVal = Number(incoming?.[k]);
      const chosen =
        Number.isFinite(pVal) && pVal > 0
          ? pVal
          : Number.isFinite(iVal) && iVal > 0
          ? Math.round(iVal)
          : null;
      if (chosen !== null) {
        floor = floor === null ? chosen : Math.max(floor, chosen);
        out[k] = floor;
      } else {
        out[k] = null;
      }
    }
    return out;
  }

  static _measureMainProseChars(doc) {
    if (!doc) return 0;
    const root = doc.querySelector?.("main, [role='main'], infinite-scroller, .chat-history") || doc.body || null;
    if (!root) return 0;
    if (typeof root.cloneNode === "function") {
      const clone = root.cloneNode(true);
      clone.querySelectorAll?.(DRIFT_IGNORE_SEL)?.forEach((n) => n.remove?.());
      return String(clone.textContent || "").replace(/\s+/g, " ").trim().length;
    }
    return String(root.textContent || "").replace(/\s+/g, " ").trim().length;
  }

  static _stripFences(raw) {
    return String(raw || "").replace(/(^|\n)[ \t]*(`{3,6}|~{3,6})[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "\n");
  }

  static _normChatId(chatId) {
    return String(chatId || "").trim().toLowerCase();
  }
}
