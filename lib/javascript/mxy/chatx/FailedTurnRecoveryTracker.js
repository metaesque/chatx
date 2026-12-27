/**
 * Tracks live streaming turns in memory and sessionStorage so pre-code prose and
 * thinking summaries survive post-error DOM wipes, classifies aborted/truncated
 * turns, and formats operator-proven pre-wipe continuation drafts.
 */

import { BackgroundMediaHydrator } from "./BackgroundMediaHydrator.js";
import { GemxConfig } from "./GemxConfig.js";
import { RefusalStrikeLedger } from "./RefusalStrikeLedger.js";
import { RetryDraftFormatter } from "./RetryDraftFormatter.js";
import { RetryFileSpecRelay } from "./RetryFileSpecRelay.js";
import { SelectionGuard } from "./SelectionGuard.js";
import { SprintQuotaPacer } from "./SprintQuotaPacer.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";
import { StagedDraftRevoker } from "./StagedDraftRevoker.js";
import { PromptCatalog } from "../core/prompts/PromptCatalog.js";

const END = String.fromCharCode(36);
const LBR = String.fromCharCode(91);
const RBR = String.fromCharCode(93);
const NEW_CHAT_ROOT_SCOPE_RE = /^(?:\/u\/\d+)?\/app$/;
const PROMPT_BATCH_ID_RE = /\bAUTO-SPRINT\s+BATCH\s+([A-Za-z0-9_.-]{1,24})\b/i;

const FIRST_CAPTURE_MARKER_RE = new RegExp(
  "^\\s*(?:`{4,6}\\s*(?:text|markdown|hcip_extracted)?\\s*" + END +
    "|\\" + LBR + "(?:(?:FILE|PATCH):[^\\" + RBR + "]+\\" + RBR + "\\s*" + END +
    "|READ(?::[^\\" + RBR + "]*)?\\" + RBR + "(?:\\s+.*)?\\s*" + END +
    "|RFQ(?::[^\\" + RBR + "]*)?\\" + RBR + "\\s*" + END +
    "|(?:TODO|REM|ADD|JSON|PROBE|SPRINT_UPDATE|SPRINT|ATTACH)\\" + RBR + "\\s*" + END + "))",
  "im"
);

const INLINE_ERROR_CLEAN_RE =
  /^(?:an error occurred|something went wrong|i(?:'m| am) having trouble|try again later)\b/i;

const FENCED_SPAN_RE = new RegExp("(\\x60{3,6}|~{3,6})[^\\n]*\\n[\\s\\S]*?(?:\\1|" + END + ")", "g");
const STOPPED_RESPONSE_LINE_RE = new RegExp(
  "^\\s*(?:you\\s+stopped\\s+this\\s+response|(?:response|generation|stream)\\s+(?:was\\s+)?(?:stopped|aborted)(?!\\s+unexpectedly))[.!]*\\s*" + END,
  "i"
);
const HARD_STOP_HEAD_CLEAN_RE = /^\s*(?:#+\s*)?(?:\*\*)?HARD(?:\s|_|-)+STOP\s*(?:\u2014|\u2013|--|-|:)/i;
/** Snapshots streaming turns, classifies aborted/cut-off responses, and builds retry drafts. */
export class FailedTurnRecoveryTracker {
  static STORAGE_KEY = "wmcGemxStreamSnapshots_v1";
  static PRE_TURN1_SEED_KEY_PREFIX = "wmcGemxPreTurn1Seed_v1::tab:";
  static REFUSAL_STORAGE_KEY = RefusalStrikeLedger.STORAGE_KEY;
  static MAX_SNAPSHOTS = 12;
  static MAX_PROSE_CHARS = 18000;
  /** Returns canonical retry_aborted_with_draft template from catalog. */
  static get DEFAULT_RETRY_TEMPLATE() {
    return PromptCatalog.getTemplate("retry_aborted_with_draft").trim();
  }
  static LABEL_STAGE_DRAFT = "🔁 Retry w/ Pre-Wipe Draft";
  static LABEL_SEND_DRAFT = "🚀 Retry w/ Draft & Send";

  /** Initializes snapshot store, refusal-strike ledger, pathScope, and retry bindings. */
  constructor(opts = {}) {
    this.sessionStore = opts.sessionStore !== undefined ? opts.sessionStore : globalThis.sessionStorage;
    this.chromeSessionStore = opts.chromeSessionStore !== undefined ? opts.chromeSessionStore : (globalThis.chrome?.storage?.session || null);
    this.tabId = FailedTurnRecoveryTracker._normalizeTabId(opts.tabId);
    this.pathScope = String(opts.pathScope || globalThis.location?.pathname || "/app");
    this._hostBindings = FailedTurnRecoveryTracker._bindStreamRetryCallbacks(opts);
    this.snapshots = new Map();
    this.stagedTurnSpecs = new Map();
    this.refusalStrikes = new Map();
    this._loadFromSessionStorage();
  }

  _makeKey(turnNumber) {
    return `${this.pathScope}#t${Number(turnNumber) || 1}`;
  }

  static _normalizeTabId(rawTabId) {
    const n = Number(rawTabId);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  static _preTurn1SeedKey(tabId) {
    const clean = FailedTurnRecoveryTracker._normalizeTabId(tabId);
    return clean ? FailedTurnRecoveryTracker.PRE_TURN1_SEED_KEY_PREFIX + clean : "";
  }

  async _savePreTurn1SeedState(seedState = {}, opts = {}) {
    const tabId = FailedTurnRecoveryTracker._normalizeTabId(opts.tabId ?? this.tabId);
    const store = opts.chromeSessionStore ?? this.chromeSessionStore ?? globalThis.chrome?.storage?.session ?? null;
    if (!tabId || !store || typeof store.set !== "function") return null;
    const rawSpecs = Array.isArray(seedState.fileSpecs) ? seedState.fileSpecs : (Array.isArray(seedState.stagedFileSpecs) ? seedState.stagedFileSpecs : []);
    const fileSpecs = rawSpecs.filter((s) => s && typeof s === "object").map((s) => BackgroundMediaHydrator.stripNonSerializableFields(s));
    const rec = {
      tabId, pathScope: String(seedState.pathScope || this.pathScope || "/app"),
      promptText: String(seedState.promptText || ""), fileSpecs,
      ...(seedState.seedDiscoveryState ? { seedDiscoveryState: seedState.seedDiscoveryState } : {}),
      ...(seedState.gear ? { gear: String(seedState.gear) } : {}),
      ...(seedState.model ? { model: String(seedState.model) } : {}),
      ...(seedState.tier ? { tier: String(seedState.tier) } : {}),
      updatedAt: Date.now(),
    };
    await store.set({ [FailedTurnRecoveryTracker._preTurn1SeedKey(tabId)]: rec });
    return rec;
  }

  async _loadPreTurn1SeedState(opts = {}) {
    const tabId = FailedTurnRecoveryTracker._normalizeTabId(opts.tabId ?? this.tabId);
    const store = opts.chromeSessionStore ?? this.chromeSessionStore ?? globalThis.chrome?.storage?.session ?? null;
    if (!tabId || !store || typeof store.get !== "function") return null;
    const key = FailedTurnRecoveryTracker._preTurn1SeedKey(tabId);
    const bag = await store.get(key);
    const rec = bag && typeof bag === "object" ? (bag[key] || null) : null;
    if (!rec || typeof rec !== "object") return null;
    if (opts.restore !== false) {
      if (Array.isArray(rec.fileSpecs) && rec.fileSpecs.length > 0 && this.getUncommittedSpecsForTurn(1).length === 0) {
        this.recordStagedFileSpecs(1, rec.fileSpecs, { committed: false, skipPreTurn1Persist: true });
      }
      if (rec.promptText && !this.getSnapshotForTurn(1)?.promptText) {
        this.recordTurnObservation({ turnNumber: 1, promptText: rec.promptText, stagedFileSpecs: rec.fileSpecs || [] });
      }
    }
    return rec;
  }

  async _clearPreTurn1SeedState(opts = {}) {
    const tabId = FailedTurnRecoveryTracker._normalizeTabId(opts.tabId ?? this.tabId);
    const store = opts.chromeSessionStore ?? this.chromeSessionStore ?? globalThis.chrome?.storage?.session ?? null;
    if (!tabId || !store || typeof store.remove !== "function") return false;
    await store.remove(FailedTurnRecoveryTracker._preTurn1SeedKey(tabId));
    return true;
  }

  _adoptOrphanedRootSnapshots(targetScope = this.pathScope) {
    const cleanScope = String(targetScope || "").trim();
    const m = cleanScope.match(/^((?:\/u\/\d+)?\/app)\/[^/]+/);
    if (!m) return false;
    const rootScope = m[1];
    let migrated = false;
    for (const storeMap of [this.snapshots, this.stagedTurnSpecs]) {
      for (const [k, v] of Array.from(storeMap.entries())) {
        if (k.startsWith(rootScope + "#t") || k.startsWith(rootScope + "/#t")) {
          const nextKey = cleanScope + k.slice(k.indexOf("#t"));
          if (!storeMap.has(nextKey)) storeMap.set(nextKey, v);
          storeMap.delete(k);
          migrated = true;
        }
      }
    }
    if (RefusalStrikeLedger.migrateScope(this.refusalStrikes, [rootScope, rootScope + "/"], cleanScope)) {
      migrated = true;
    }
    return migrated;
  }

  _loadFromSessionStorage() {
    if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return;
    try {
      const raw = this.sessionStore.getItem(FailedTurnRecoveryTracker.STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          for (const [k, v] of Object.entries(parsed)) if (v && typeof v === "object") this.snapshots.set(k, v);
        }
      }
      RefusalStrikeLedger.loadMap(this.sessionStore, this.refusalStrikes);
      if (this._adoptOrphanedRootSnapshots(this.pathScope)) this._persistToSessionStorage();
    } catch (_) {}
  }

  _persistToSessionStorage() {
    if (!this.sessionStore || typeof this.sessionStore.setItem !== "function") return;
    try {
      const entries = Array.from(this.snapshots.entries());
      this.snapshots = new Map(entries.slice(Math.max(0, entries.length - FailedTurnRecoveryTracker.MAX_SNAPSHOTS)));
      this.sessionStore.setItem(FailedTurnRecoveryTracker.STORAGE_KEY, JSON.stringify(Object.fromEntries(this.snapshots)));
      const trimmedRef = RefusalStrikeLedger.saveMap(this.sessionStore, this.refusalStrikes, FailedTurnRecoveryTracker.MAX_SNAPSHOTS);
      if (trimmedRef) this.refusalStrikes = trimmedRef;
    } catch (_) {}
  }

  /** Migrates /app -> /app/<id> turn snapshots and refusal strikes or reloads on chat switch. */
  syncPathScope(nextScope) {
    const cleanNext = String(nextScope || "").trim() || "/app";
    if (cleanNext === this.pathScope) return false;
    const prevScope = this.pathScope;
    const normPrev = prevScope.replace(/\/+$/, "") || "/app";
    this.pathScope = cleanNext;
    if (NEW_CHAT_ROOT_SCOPE_RE.test(normPrev) && cleanNext.startsWith(normPrev + "/")) {
      let moved = false;
      for (const storeMap of [this.snapshots, this.stagedTurnSpecs]) {
        for (const [k, v] of Array.from(storeMap.entries())) {
          if (k.startsWith(prevScope + "#t") || k.startsWith(normPrev + "#t")) {
            const targetKey = cleanNext + k.slice(k.indexOf("#t"));
            if (!storeMap.has(targetKey)) storeMap.set(targetKey, v);
            storeMap.delete(k);
            moved = true;
          }
        }
      }
      if (RefusalStrikeLedger.migrateScope(this.refusalStrikes, [prevScope, normPrev], cleanNext)) moved = true;
      if (moved) this._persistToSessionStorage();
      return true;
    }
    this.snapshots.clear();
    this.stagedTurnSpecs.clear();
    this.refusalStrikes.clear();
    this._loadFromSessionStorage();
    return true;
  }

  /** Persists staged fileSpecs for turnNumber so uncommitted packs survive stream aborts. */
  recordStagedFileSpecs(turnNumber, fileSpecs = [], opts = {}) {
    const specs = Array.isArray(fileSpecs) ? fileSpecs.filter((s) => s && typeof s === "object") : [];
    if (specs.length === 0) return [];
    const tNum = Math.max(1, Number(turnNumber) || 1);
    const key = this._makeKey(tNum);
    const cloned = specs.map((s) => ({ ...s }));
    this.stagedTurnSpecs.set(key, {
      turnNumber: tNum,
      fileSpecs: cloned,
      committed: Boolean(opts.committed),
      updatedAt: Date.now(),
    });
    const snap = this.snapshots.get(key);
    if (snap) {
      snap.stagedFileSpecs = cloned;
      snap.specsCommitted = Boolean(opts.committed);
      this._persistToSessionStorage();
    }
    const normScope = this.pathScope.replace(/\/+$/, "") || "/app";
    if (tNum === 1 && !opts.committed && !opts.skipPreTurn1Persist && this.tabId && NEW_CHAT_ROOT_SCOPE_RE.test(normScope)) {
      Promise.resolve(this._savePreTurn1SeedState({ ...opts, fileSpecs: cloned })).catch(() => {});
    }
    return cloned;
  }

  /** Marks staged fileSpecs for turnNumber (and prior turns) committed once settled cleanly. */
  markStagedSpecsCommitted(turnNumber) {
    const maxTurn = Math.max(1, Number(turnNumber) || 1);
    let mutated = false;
    for (let t = 1; t <= maxTurn; t++) {
      const key = this._makeKey(t);
      const mem = this.stagedTurnSpecs.get(key);
      if (mem && !mem.committed) {
        mem.committed = true;
        mutated = true;
      }
      const snap = this.snapshots.get(key);
      if (snap && Array.isArray(snap.stagedFileSpecs) && !snap.specsCommitted) {
        snap.specsCommitted = true;
        mutated = true;
      }
    }
    if (mutated) this._persistToSessionStorage();
    if (maxTurn >= 1 && this.tabId) Promise.resolve(this._clearPreTurn1SeedState()).catch(() => {});
    return mutated;
  }

  /** Returns persisted uncommitted staged fileSpecs for turnNumber, or []. */
  getUncommittedSpecsForTurn(turnNumber) {
    const key = this._makeKey(turnNumber);
    const mem = this.stagedTurnSpecs.get(key);
    if (mem && !mem.committed && Array.isArray(mem.fileSpecs) && mem.fileSpecs.length > 0) {
      return mem.fileSpecs.map((s) => ({ ...s }));
    }
    const snap = this.snapshots.get(key);
    if (snap && !snap.specsCommitted && Array.isArray(snap.stagedFileSpecs) && snap.stagedFileSpecs.length > 0) {
      return snap.stagedFileSpecs.map((s) => ({ ...s }));
    }
    return [];
  }

  /** Deduplicates candidateSpecs and strips files committed on prior turns. */
  static filterUncommittedSpecs(candidateSpecs = [], turns = [], abortedTurnNumber = null, extraCommitted = null) {
    const extraOpts =
      extraCommitted &&
      typeof extraCommitted === "object" &&
      !Array.isArray(extraCommitted) &&
      !(extraCommitted instanceof Set)
        ? extraCommitted
        : { committedUploadNames: extraCommitted };
    const committedChips = SprintRecoveryCleaner.collectCommittedUploadNames({
      turns,
      abortedTurnNumber,
      ...extraOpts,
    });
    const out = [];
    const seen = new Set();
    for (const sp of Array.isArray(candidateSpecs) ? candidateSpecs : []) {
      if (!sp || typeof sp !== "object") continue;
      const specNames = SprintRecoveryCleaner.collectCommittedUploadNames({
        committedUploadNames: [sp],
      });
      if (Array.from(specNames).some((n) => committedChips.has(n))) continue;
      const primary =
        [sp.uploadName, sp.upload_name, sp.safeName, sp.name]
          .map((v) => String(v || "").trim().toLowerCase())
          .find(Boolean) || "";
      const dedupeKey = String(sp.rel_path || primary || sp.sha256_12 || "").toLowerCase();
      if (dedupeKey && seen.has(dedupeKey)) continue;
      if (dedupeKey) seen.add(dedupeKey);
      out.push({ ...sp });
    }
    return out;
  }

  /** Extracts bounded pre-code prose generated prior to the first Mode B fence or tag. */
  static extractPreCodeProse(fullVisibleText = "") {
    const raw = String(fullVisibleText || "").replace(/\r\n/g, "\n");
    if (!raw.trim()) return "";
    const kept = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (FIRST_CAPTURE_MARKER_RE.test(trimmed)) break;
      if (
        /^\s*\uD83D\uDCCA\s*Context Telemetry:/i.test(line) ||
        STOPPED_RESPONSE_LINE_RE.test(trimmed) ||
        (trimmed.length <= 200 && RetryDraftFormatter.isCannedErrorText(trimmed))
      ) continue;
      kept.push(line);
    }
    const joined = kept.join("\n").trim();
    if (!joined || RetryDraftFormatter.isCannedErrorText(joined) || HARD_STOP_HEAD_CLEAN_RE.test(joined)) return "";
    if (RefusalStrikeLedger.isRefusalText(joined)) return "";
    return joined.length > FailedTurnRecoveryTracker.MAX_PROSE_CHARS
      ? joined.slice(0, FailedTurnRecoveryTracker.MAX_PROSE_CHARS).trimEnd()
      : joined;
  }

  /** Returns visible turn text outside rendered pre capture blocks to avoid nested-fence false positives. */
  static extractOutsidePreProse(turn) {
    if (!turn) return "";
    if (typeof turn.proseOnlyText === "string") {
      return turn.proseOnlyText;
    }
    let text = String(turn.rawVisibleText || "");
    if (!text) return "";
    for (const blk of turn.captureBlocks || []) {
      if (blk && blk.rawText) {
        text = text.replace(blk.rawText, "");
      }
    }
    return text;
  }

  /** Records live pre-code prose, staged packs, and thought headings without post-wipe loss. */
  recordTurnObservation(turn) {
    if (!turn || !turn.turnNumber) return null;
    const key = this._makeKey(turn.turnNumber);
    const memSpecs = this.stagedTurnSpecs.get(key);
    const prev = this.snapshots.get(key) || {
      turnNumber: turn.turnNumber, promptText: "", attachedChips: [],
      stagedFileSpecs: memSpecs?.fileSpecs ? memSpecs.fileSpecs.slice() : [],
      specsCommitted: Boolean(memSpecs?.committed), preCodeProse: "",
      thoughtSummary: "", maxVisibleChars: 0, tailWarningCleared: false, updatedAt: 0,
    };
    const incomingPrompt = String(turn.promptText || "").trim();
    const incomingChips = Array.isArray(turn.attachedChips) ? turn.attachedChips : [];
    const incomingSpecs = Array.isArray(turn.stagedFileSpecs) ? turn.stagedFileSpecs.filter(Boolean) : [];
    if (incomingSpecs.length > 0) {
      this.stagedTurnSpecs.set(key, {
        turnNumber: turn.turnNumber, fileSpecs: incomingSpecs.map((s) => ({ ...s })),
        committed: Boolean(prev.specsCommitted), updatedAt: Date.now(),
      });
    }
    const hasExplicitErr = Boolean(turn.explicitErrorText);
    const rawCandidate = FailedTurnRecoveryTracker.extractPreCodeProse(
      turn.preCodeProse !== undefined ? turn.preCodeProse : turn.rawVisibleText || ""
    );
    const candidateProse = RefusalStrikeLedger.isWipedH1Stub(rawCandidate, {
      requireExplicitStreamError: true, hasExplicitStreamError: hasExplicitErr,
    }) ? "" : rawCandidate;
    const basePrevProse = RefusalStrikeLedger.isWipedH1Stub(prev.preCodeProse, {
      requireExplicitStreamError: true, hasExplicitStreamError: hasExplicitErr,
    }) ? "" : prev.preCodeProse;
    const headings = Array.isArray(turn.thinking?.stepHeadings) ? turn.thinking.stepHeadings.join(" -> ") : "";
    const isErrorWipe = hasExplicitErr && (turn.visibleOutputChars || 0) < (prev.maxVisibleChars || 0);
    const tailSettledCleanly =
      !turn.isStreaming && !hasExplicitErr &&
      Boolean(turn.telemetry?.present || turn.hasBottomActionBar === true);
    const effSpecs =
      incomingSpecs.length > 0
        ? incomingSpecs.map((s) => ({ ...s }))
        : Array.isArray(prev.stagedFileSpecs) && prev.stagedFileSpecs.length > 0
        ? prev.stagedFileSpecs
        : memSpecs?.fileSpecs || [];
    const nextSnap = {
      turnNumber: turn.turnNumber,
      promptText: incomingPrompt || prev.promptText,
      attachedChips: incomingChips.length > 0 ? incomingChips.slice() : prev.attachedChips,
      stagedFileSpecs: effSpecs,
      specsCommitted: Boolean(prev.specsCommitted),
      preCodeProse: !isErrorWipe && candidateProse.length >= basePrevProse.length ? candidateProse : basePrevProse,
      thoughtSummary: headings.length >= prev.thoughtSummary.length ? headings : prev.thoughtSummary,
      maxVisibleChars: Math.max(prev.maxVisibleChars || 0, Number(turn.visibleOutputChars) || 0),
      tailWarningCleared: Boolean(prev.tailWarningCleared || tailSettledCleanly),
      updatedAt: Date.now(),
    };
    const changed =
      nextSnap.promptText !== prev.promptText || nextSnap.preCodeProse !== prev.preCodeProse ||
      nextSnap.maxVisibleChars !== prev.maxVisibleChars || nextSnap.tailWarningCleared !== prev.tailWarningCleared ||
      (nextSnap.stagedFileSpecs?.length || 0) !== (prev.stagedFileSpecs?.length || 0);
    this.snapshots.set(key, nextSnap);
    if (changed) this._persistToSessionStorage();
    return nextSnap;
  }

  /** Retrieves the persisted stream observation snapshot for turnNumber, or null if absent. */
  getSnapshotForTurn(turnNumber) {
    return this.snapshots.get(this._makeKey(turnNumber)) || null;
  }

  static _bindGlobalFn(fn) {
    return SprintRecoveryCleaner.bindHostGlobal(fn, globalThis);
  }

  static _bindStreamRetryCallbacks(opts = {}) {
    return SprintRecoveryCleaner.bindStreamRetryCallbacks(opts);
  }

  static _hasBalancedModeBFenceInText(rawText = "") {
    const src = String(rawText || "").replace(/\r\n/g, "\n");
    if (!src.trim()) return false;
    const closedRe = /(?:^|\n)[ \t]*(\x60{4,6}|~{4,6})[^\n]*\n([\s\S]*?)\n[ \t]*\1[ \t]*(?=\n|$)/g;
    let m, found = false;
    while ((m = closedRe.exec(src)) !== null) {
      const body = m[2] || "";
      const openRe = /^\s*\[((?:FILE|PATCH|APPEND):[^\]]+|RFQ(?::[^\]]+)?|READ(?::[^\]]+)?|PROBE|EXEC|SPRINT_UPDATE|SPRINT|ATTACH|MEM|TODO|REM|ADD|JSON)\]\s*$/gim;
      const opens = [];
      let om;
      while ((om = openRe.exec(body)) !== null) {
        opens.push({ tag: om[1].replace(/^((?:FILE|PATCH|APPEND):[^\]]+?)\s+PART=\d+\/\d+\s*$/i, "$1").trim(), idx: om.index + om[0].length });
      }
      if (opens.length === 0 && !/^\s*\[READ\]\s+\S+/im.test(body)) continue;
      if (opens.every(({ tag, idx }) => new RegExp("^\\s*\\[\\/" + tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\]\\s*$", "im").test(body.slice(idx)))) found = true;
    }
    return found && !/(?:^|\n)[ \t]*(\x60{4,6}|~{4,6})[^\n]*\n/.test(src.replace(closedRe, "\n"));
  }

  /** Returns true when a settled turn has a complete closed Mode B fence. */
  static hasCompleteModeBFence(turn) {
    if (!turn || turn.isStreaming) return false;
    const blocks = Array.isArray(turn.captureBlocks) ? turn.captureBlocks : [];
    if (blocks.some((b) => b && b.isCaptureBlock && b.allTagsClosed === false)) return false;
    const outsidePre = FailedTurnRecoveryTracker.extractOutsidePreProse(turn);
    if (outsidePre && GemxConfig.hasUnclosedCodeFence(outsidePre)) return false;
    if (turn.hasCompleteModeBFence === true) return true;
    const closed = blocks.filter((b) => b && b.isCaptureBlock && b.allTagsClosed !== false);
    if (
      closed.some(
          (b) => b.fenceClosed === true || b.outerFenceClosed === true ||
          FailedTurnRecoveryTracker._hasBalancedModeBFenceInText(b.rawText || "")
      )
    ) {
      return true;
    }
    return FailedTurnRecoveryTracker._hasBalancedModeBFenceInText(String(turn.rawVisibleText || ""));
  }

  static _isRecoverableStoppedTurn(turn, outsidePreText, completedWithTelemetry) {
    if (FailedTurnRecoveryTracker.hasCompleteModeBFence(turn)) return false;
    if ((turn.captureBlocks || []).some((b) => b && b.isCaptureBlock && b.allTagsClosed !== false)) return false;
    if (turn.wedgedStopDetected || turn.stoppedBannerDetected) return true;
    if (STOPPED_RESPONSE_LINE_RE.test(String(turn.explicitErrorText || "").trim())) return true;
    if (completedWithTelemetry) return false;
    return String(outsidePreText || "")
      .replace(FENCED_SPAN_RE, " ")
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter((ln) => ln && !/Context Telemetry\s*:|\[KV-ACK\s*:/i.test(ln))
      .some((ln) => ln.length <= 64 && STOPPED_RESPONSE_LINE_RE.test(ln));
  }

  /** Classifies settled turn failure unless a complete Mode B fence closed. */
  classifyTurnFailure(turn, chatUsesTelemetry = false) {
    if (!turn) return { isFailed: false, reasonCode: null, reasonLabel: null, snapshot: null };
    const snapshot = this.recordTurnObservation(turn);
    if (turn.isStreaming) return { isFailed: false, reasonCode: null, reasonLabel: null, snapshot };
    const clamp = SprintQuotaPacer.detectSilentEffortClamp(turn);
    if (clamp.detected) {
      return { isFailed: false, silentEffortClamp: true, reasonCode: "SILENT_EFFORT_CLAMP", reasonLabel: clamp.diagnostic, effortClamp: clamp, snapshot };
    }
    if (FailedTurnRecoveryTracker.hasCompleteModeBFence(turn)) {
      this.markStagedSpecsCommitted(turn.turnNumber);
      RefusalStrikeLedger.clearAfterTurn(this, turn.turnNumber);
      return { isFailed: false, completeModeBFence: true, reasonCode: null, reasonLabel: null, snapshot };
    }
    const rawTail = String(turn.rawVisibleText || "");
    const hasInlineFooterOrAck = Boolean(turn.telemetry?.present) || /Context Telemetry\s*:|\[KV-ACK\s*:/i.test(rawTail);
    const settledActionBarOk = turn.hasBottomActionBar === true;
    const completedWithTelemetry = Boolean(hasInlineFooterOrAck && turn.hasBottomActionBar !== false);
    const outsidePreText = FailedTurnRecoveryTracker.extractOutsidePreProse(turn);
    const hasClosedCapture = (turn.captureBlocks || []).some((b) => b && b.isCaptureBlock && b.allTagsClosed !== false);

    if (RefusalStrikeLedger.isRefusalTurn(turn, outsidePreText)) {
      return RefusalStrikeLedger.buildVerdict(this, turn, snapshot);
    }
    if (FailedTurnRecoveryTracker._isRecoverableStoppedTurn(turn, outsidePreText, completedWithTelemetry)) {
      return { isFailed: true, recoverableStreamStop: true, reasonCode: "STOPPED_RESPONSE_STALL", reasonLabel: 'Server-severed stream ("You stopped this response")', snapshot };
    }
    if (turn.explicitErrorText) {
      return { isFailed: true, reasonCode: "EXPLICIT_ERROR", reasonLabel: 'Stream error ("' + String(turn.explicitErrorText).slice(0, 64) + '")', snapshot };
    }
    const unclosedBlock = (turn.captureBlocks || []).find((b) => b.isCaptureBlock && b.allTagsClosed === false);
    if (unclosedBlock && !completedWithTelemetry) {
      return { isFailed: true, reasonCode: "UNCLOSED_CAPTURE_TAG", reasonLabel: "Truncated mid-block (unclosed [" + (unclosedBlock.unclosedTag || "TAG") + "])", snapshot };
    }
    if (!completedWithTelemetry && outsidePreText && GemxConfig.hasUnclosedCodeFence(outsidePreText)) {
      return { isFailed: true, reasonCode: "UNCLOSED_CODE_FENCE", reasonLabel: "Truncated mid-stream (unclosed code fence)", snapshot };
    }
    if (!hasClosedCapture && turn.responseEl && turn.hasBottomActionBar === false && (turn.visibleOutputChars > 0 || snapshot?.maxVisibleChars > 0)) {
      return { isFailed: true, reasonCode: "MISSING_ACTION_BAR", reasonLabel: "Aborted stream (missing response completion bar)", snapshot };
    }
    if (chatUsesTelemetry && turn.responseEl && turn.visibleOutputChars > 0 && !hasInlineFooterOrAck && !settledActionBarOk) {
      return { isFailed: true, reasonCode: "MISSING_TELEMETRY_FOOTER", reasonLabel: "Cut off before Context Telemetry footer", snapshot };
    }
    if (turn.visibleOutputChars > 0 || settledActionBarOk || hasClosedCapture) {
      this.markStagedSpecsCommitted(turn.turnNumber);
      RefusalStrikeLedger.clearAfterTurn(this, turn.turnNumber);
    }
    return { isFailed: false, reasonCode: null, reasonLabel: null, snapshot };
  }

  /** Builds a continuation prompt reusing preserved pre-wipe prose or Neon MED refusal recovery. */
  static buildRetryDraft(opts = {}) {
    return RetryDraftFormatter.buildRetryDraft(opts);
  }

  /** Resolves retry draft, uncommitted specs, gear, refusal-strike routing, and host bindings. */
  static resolveTurnRecoverySpec(
    turn,
    { tracker = null, sprintController = null, readController = null, probeController = null, injector = null, ledger = null, turns = null, ...restOpts } = {}
  ) {
    const tNum = Number(turn?.turnNumber) || 1;
    const verdict = turn?.failureVerdict || null;
    const snap = verdict?.snapshot || (typeof tracker?.getSnapshotForTurn === "function" ? tracker.getSnapshotForTurn(tNum) : null);
    const originalPrompt = String(snap?.promptText || turn?.promptText || "").trim();
    const outsidePre = FailedTurnRecoveryTracker.extractOutsidePreProse(turn);
    const { isRefusalStub, refusalStrike, retryDelayMs, pauseRequired, defaultLabel, routing } = RefusalStrikeLedger.resolveState(
      turn, verdict, outsidePre, tracker, restOpts
    );
    const strikeRouting = isRefusalStub && !pauseRequired ? (routing || RefusalStrikeLedger.getStrike1Routing(refusalStrike)) : null;
    const backoffMs = strikeRouting
      ? (Number.isFinite(Number(restOpts.backoffMs))
        ? Math.max(0, Math.round(Number(restOpts.backoffMs)))
        : (Number(retryDelayMs) || RefusalStrikeLedger.computeJitteredBackoffMs({ strike: refusalStrike, minMs: restOpts.backoffMinMs, maxMs: restOpts.backoffMaxMs, rngFn: restOpts.rngFn })))
      : 0;
    const hasExplicitStreamError = Boolean(
      turn?.explicitErrorText || verdict?.reasonCode === "EXPLICIT_ERROR" || /^Stream error\b/i.test(String(verdict?.reasonLabel || ""))
    );
    const rawPreProse = String(
      snap?.preCodeProse || turn?.preCodeProse || FailedTurnRecoveryTracker.extractPreCodeProse(turn?.proseOnlyText || "") || ""
    ).trim();
    const preCodeProse = RefusalStrikeLedger.isWipedH1Stub(rawPreProse, {
      requireExplicitStreamError: true, hasExplicitStreamError,
    }) ? "" : rawPreProse;
    const thoughtSummary = String(snap?.thoughtSummary || (turn?.thinking?.stepHeadings ? turn.thinking.stepHeadings.join(" -> ") : "")).trim();
    const reasonLabel = String(
      verdict?.reasonLabel || (isRefusalStub ? defaultLabel : turn?.explicitErrorText ? `Stream error ("${String(turn.explicitErrorText).slice(0, 64)}")` : "stream interruption")
    );
    const hasPlan = Boolean(sprintController?.hasPlan?.());
    let batchId = hasPlan && !sprintController.state?.inFinalAllGate && sprintController.isActiveOrPaused?.()
      ? String(sprintController.getCurrentBatch?.()?.id || "").trim()
      : "";
    if (!batchId && originalPrompt) batchId = (originalPrompt.match(PROMPT_BATCH_ID_RE) || [])[1] || "";

    const fwd = RetryFileSpecRelay.buildAbortedRetryForwardOpts({
      spec: strikeRouting, snap, turn, sprintController, tracker, readController, probeController, injector, turns,
      fileSpecs: restOpts.fileSpecs, model: restOpts.model, modelSlug: restOpts.modelSlug, tier: restOpts.tier,
      allowFamilySwitch: restOpts.allowFamilySwitch, committedUploadNames: restOpts.committedUploadNames || null,
      filterSpecsFn: FailedTurnRecoveryTracker.filterUncommittedSpecs,
    });
    const completeModeBFence = FailedTurnRecoveryTracker.hasCompleteModeBFence(turn);
    const forbidStreamRetry = Boolean(completeModeBFence || pauseRequired || verdict?.forbidStreamRetry);
    const draft = completeModeBFence
      ? ""
      : FailedTurnRecoveryTracker.buildRetryDraft({
          originalPrompt, preCodeProse, thoughtSummary, reasonLabel, refusalStub: isRefusalStub,
          reasonCode: isRefusalStub ? "REFUSAL_STUB" : verdict?.reasonCode || "",
          band: ledger?.band || "GREEN", batchId, customTemplates: injector?.promptTemplates || null,
          sprintController, isStage0Discovery: restOpts.isStage0Discovery, isCorpus: restOpts.isCorpus, kind: restOpts.kind, hasExplicitStreamError,
        });
    const promptGear = GemxConfig.parsePromptGearTag(originalPrompt);
    const sendGear = strikeRouting?.gear || (promptGear !== "NONE" ? promptGear : turn?.promptGear && turn.promptGear !== "NONE" ? turn.promptGear : "MED");
    const hostBindings = FailedTurnRecoveryTracker._bindStreamRetryCallbacks({ tracker, sprintController, injector, ...restOpts });
    return {
      snap, originalPrompt, preCodeProse, preservedChars: preCodeProse.length, reasonLabel,
      batchId, draft, sendGear, fileSpecs: fwd.fileSpecs, completeModeBFence, forbidStreamRetry, pauseRequired,
      refusalStub: isRefusalStub, refusalStrike, backoffMs,
      ...(fwd.tier ? { tier: fwd.tier } : {}),
      ...(fwd.model ? { model: fwd.model, ...(fwd.modelSlug ? { modelSlug: fwd.modelSlug } : {}) } : {}),
      ...(fwd.allowFamilySwitch ? { allowFamilySwitch: true } : {}),
      ...(strikeRouting ? { forcePickerReselect: Boolean(strikeRouting.forcePickerReselect), sameModel: Boolean(strikeRouting.sameModel) } : {}),
      hostBindings,
    };
  }

  /** Dispatches or stages aborted-turn retry unless Mode B fence closed or refusal retries exhausted. */
  static async dispatchAbortedTurnRetry(turn, opts = {}) {
    const shouldSend = Boolean(opts.shouldSend);
    const spec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(turn, opts);
    const bindings = spec.hostBindings || FailedTurnRecoveryTracker._bindStreamRetryCallbacks(opts);
    const {
      sleep: sleepFn, requestAnimationFrame: raf, domCallback: domCb,
      getLatestTurn: getLatest, fetch: fetchFn, runtimeMessenger: messenger,
    } = bindings;
    if (spec.completeModeBFence || FailedTurnRecoveryTracker.hasCompleteModeBFence(turn)) {
      return { ok: false, staged: false, sent: false, skippedCompleteFence: true, forbidStreamRetry: true, spec };
    }
    if (spec.pauseRequired || spec.forbidStreamRetry) {
      return {
        ok: false, staged: false, sent: false, forbidStreamRetry: true,
        pauseRequired: Boolean(spec.pauseRequired), refusalStrike: spec.refusalStrike || 0, spec,
      };
    }
    const effDelayMs = opts.retryDelayMs !== undefined ? Number(opts.retryDelayMs) : (shouldSend ? Number(spec.backoffMs) || 0 : 0);
    if (effDelayMs > 0 && typeof sleepFn === "function") await sleepFn(effDelayMs);
    if (opts.awaitAnimationFrame && typeof raf === "function") {
      await new Promise((resolve) => raf(() => resolve()));
    }
    if (typeof domCb === "function") await domCb(turn);
    const tNum = Number(turn?.turnNumber) || 1;
    const latestTurn =
      typeof getLatest === "function"
        ? await getLatest(tNum)
        : (opts.sprintController?.getTurns?.() || []).find((t) => Number(t?.turnNumber) === tNum) || null;
    if (latestTurn && FailedTurnRecoveryTracker.hasCompleteModeBFence(latestTurn)) {
      opts.tracker?.markStagedSpecsCommitted?.(tNum);
      return { ok: false, staged: false, sent: false, skippedCompleteFence: true, forbidStreamRetry: true, spec };
    }
    if (!spec.draft) return { ok: false, sent: false, spec };
    const hydratedSpecs = await BackgroundMediaHydrator.hydrateRetryTextSpecs(spec.fileSpecs, {
      fetchFn,
      bridge: opts.bridge || opts.bridgeClient || opts.sprintController?.bridge || opts.injector?.bridge || null,
      bridgeBaseUrl: opts.bridgeBaseUrl,
    });
    const injector = opts.injector || opts.sprintController?.injector || null;
    const provTarget = opts.hud || opts.sprintController || opts.tracker || injector;
    const recordProv = () =>
      StagedDraftRevoker.recordAutoStagedDraft(provTarget, {
        turnNumber: tNum, reason: opts.reason || "stream_retry", promptText: spec.draft,
        fileSpecs: hydratedSpecs, hud: opts.hud, sprintController: opts.sprintController, tracker: opts.tracker,
      });
    if (!shouldSend || typeof messenger !== "function") {
      if (hydratedSpecs.length > 0 && typeof injector?.stageSpecsInComposer === "function") {
        await injector.stageSpecsInComposer(hydratedSpecs, spec.draft, bindings);
      } else if (typeof injector?.stageRetryPromptInComposer === "function") {
        await injector.stageRetryPromptInComposer(spec.draft, bindings);
      } else {
        return { ok: false, sent: false, spec };
      }
      return { ok: true, staged: true, sent: false, fileSpecs: hydratedSpecs, provenance: recordProv(), spec };
    }
    const relayRes = await messenger({
      type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB,
      gear: spec.sendGear,
      ...(spec.tier ? { tier: spec.tier } : {}),
      ...(spec.model ? { model: spec.model, ...(spec.modelSlug ? { modelSlug: spec.modelSlug } : {}) } : {}),
      ...(spec.allowFamilySwitch ? { allowFamilySwitch: true } : {}),
      ...(spec.forcePickerReselect ? { forcePickerReselect: true } : {}),
      ...(spec.backoffMs > 0 ? { backoffMs: spec.backoffMs } : {}),
      prompt: spec.draft,
      fileSpecs: hydratedSpecs,
      shouldSend: true,
    });
    const sent = Boolean(relayRes && relayRes.sent !== false);
    if (!sent && relayRes?.staged !== false) recordProv();
    else if (relayRes?.ok && sent) StagedDraftRevoker.clearProvenance(provTarget, opts);
    return { ok: Boolean(relayRes?.ok), sent, fileSpecs: hydratedSpecs, relayResult: relayRes || null, spec };
  }

  /** Formats the full aborted-turn error text for 1-click clipboard copy. */
  static formatFailureCopyText(turn, spec = null) {
    const tNum = Number(turn?.turnNumber) || 1;
    const rsn = String(spec?.reasonLabel || turn?.failureVerdict?.reasonLabel || "stream interruption").trim();
    const rawErr = String(turn?.explicitErrorText || "").trim();
    const head = `Turn #${tNum} Aborted: ${rsn}`;
    return rawErr && !head.includes(rawErr) ? `${head}\n${rawErr}` : head;
  }

  /** Renders in-page recovery banner unless a complete Mode B fence closed. */
  static renderRecoveryBanner(doc, turn, host, opts = {}) {
    if (!doc || typeof doc.createElement !== "function" || !turn || !host) return null;
    const bannerId = `turn-${turn.turnNumber}`;
    const existing = typeof host.querySelector === "function" ? host.querySelector(`[data-gemx-recovery="${bannerId}"]`) : null;
    const verdict = turn.failureVerdict;
    const hasClosedCapture = (turn.captureBlocks || []).some((b) => b && b.isCaptureBlock && b.allTagsClosed !== false);
    const benignCaptureWarn =
      FailedTurnRecoveryTracker.hasCompleteModeBFence(turn) ||
      (hasClosedCapture && !turn.explicitErrorText &&
        Boolean(verdict && (verdict.reasonCode === "MISSING_ACTION_BAR" || verdict.reasonCode === "MISSING_TELEMETRY_FOOTER")));
    const shouldShow =
      Boolean(verdict?.isFailed || turn.explicitErrorText) && !turn.isStreaming && !benignCaptureWarn &&
      (Boolean(opts.isLastTurn) || !verdict || verdict.reasonCode !== "MISSING_TELEMETRY_FOOTER");
    if (!shouldShow) {
      if (existing) existing.remove();
      return null;
    }
    const onSelDeferred = typeof opts.onSelectionDeferred === "function" ? opts.onSelectionDeferred : null;
    const onTriggerRetry = typeof opts.onTriggerRetry === "function" ? opts.onTriggerRetry : null;
    const onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    if (!opts.force && existing && SelectionGuard.hasSelectionIn(existing, doc, opts.shadowRoot || null, opts.win || null)) {
      if (onSelDeferred) onSelDeferred();
      return existing;
    }
    let banner = existing;
    if (!banner) {
      banner = doc.createElement("div");
      banner.setAttribute("data-gemx-injected", "1");
      banner.setAttribute("data-gemx-recovery", bannerId);
      banner.setAttribute("data-gemx-error-banner", "1");
      banner.style.cssText =
        "display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;margin:8px 0 12px 0;" +
        "border-radius:8px;background:rgba(69,10,10,0.92);border:1px solid rgba(248,113,113,0.6);color:#fecaca;" +
        "font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11.5px;user-select:text;";
      host.appendChild(banner);
    }
    banner.innerHTML = "";
    const spec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(turn, opts);
    const preservedSuffix = spec.preservedChars > 0 ? ` · Preserved ${spec.preservedChars.toLocaleString()} chars of pre-block analysis` : "";
    const msgSpan = doc.createElement("span");
    msgSpan.style.cssText = "font-weight:600;flex:1;min-width:200px;user-select:text;";
    msgSpan.textContent = `⚠️ Turn #${turn.turnNumber} Aborted: ${spec.reasonLabel}${preservedSuffix}`;
    const mkRetryBtn = (label, action, bg, border, tip, sendNow) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.title = tip;
      btn.setAttribute("data-gemx-retry-action", action);
      btn.style.cssText = `border:1px solid ${border};background:${bg};color:#fff;border-radius:6px;padding:4px 10px;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;`;
      btn.addEventListener("click", async () => {
        try {
          btn.disabled = true;
          btn.textContent = sendNow ? "Sending…" : "Staging…";
          if (onTriggerRetry) await onTriggerRetry(turn, sendNow);
        } catch (err) {
          if (onNotify) onNotify(`Retry error: ${err.message}`, true);
        } finally {
          btn.disabled = false;
          btn.textContent = label;
        }
      });
      return btn;
    };
    banner.appendChild(msgSpan);
    banner.appendChild(mkRetryBtn(FailedTurnRecoveryTracker.LABEL_STAGE_DRAFT, "stage", "#1e3a8a", "#60a5fa", "Pre-fill composer with your original prompt + preserved pre-wipe output (does not auto-send)", false));
    banner.appendChild(mkRetryBtn(FailedTurnRecoveryTracker.LABEL_SEND_DRAFT, "send", "#991b1b", "#f87171", "Send original prompt + preserved pre-wipe output immediately in MED or original gear without duplicating attachments", true));
    const copyBtn = SelectionGuard.createCopyErrorButton(doc, FailedTurnRecoveryTracker.formatFailureCopyText(turn, spec), { win: opts.win, nav: opts.nav });
    if (copyBtn) banner.appendChild(copyBtn);
    return banner;
  }
}
