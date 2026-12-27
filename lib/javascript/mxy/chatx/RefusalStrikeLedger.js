/** Tracks zero-code refusal-stub strikes per chat scope and formats same-model retries. */

const REFUSAL_STUB_RE =
  /\b(?:having\s+a\s+hard\s+time\s+fulfilling\s+your\s+request|can\s+i\s+help\s+you\s+with\s+something\s+else|i\s+seem\s+to\s+be\s+encountering\s+an\s+error|encountering\s+an\s+error|can\s+i\s+try\s+something\s+else)\b/i;
const MAX_REFUSAL_STUB_CHARS = 360;
const MAX_WIPED_H1_STUB_CHARS = 120;
const PRIOR_REFUSAL_WRAPPER_RE =
  /\n*---\nIMPORTANT:\s+The previous attempt returned a canned zero-code refusal stub\.[\s\S]*$/i;
const STAGE0_EXHAUSTED_RE =
  /(?:FINAL\s+DISCOVERY\s+ROUND\s+COMPLETE|CONVERGE\s+ON\s+VALIDATED\s+\[SPRINT\]|\b0\s+REMAINING\)|###\s+AUTO-SPRINT\s+BATCH\b)/i;
const STAGE0_PROMPT_RE =
  /(?:###\s+STAGE-0\s+SPRINT\s+DISCOVERY\s+SEED\b|###\s+METACLAW\s+SPRINT\s+WORKER\s+\(RECON\s*->\s*BLUEPRINT|\bIn\s+Turn\s+1\s+Recon\b)/i;
const CORPUS_PROMPT_RE =
  /(?:"kind"\s*:\s*"corpus"|\bcorpus_(?:chat|recording|wave|batch|audiox)\b|^\s*###\s+(?:CORPUS|TRANSCRIPT)\b|\bverbatim\s+transcript(?:ion)?\b)/im;
const MODE_B_TAG_OR_FENCE_RE =
  /(?:`{3,}|~{3,}|\[(?:FILE|PATCH|APPEND|READ|PROBE|SPRINT|SPRINT_UPDATE|ATTACH|EXEC|MEM)\b)/i;

/** Classifies zero-code refusal stubs, persists per-scope strikes, and builds same-model retry drafts. */
export class RefusalStrikeLedger {
  static STORAGE_KEY = "wmcGemxRefusalStrikes_v1";
  static MAX_WIPED_H1_STUB_CHARS = MAX_WIPED_H1_STUB_CHARS;
  static RETRY_BACKOFF_MS = Object.freeze([4000, 120000, 300000]);
  static MAX_AUTO_RETRIES = 3;
  static BACKOFF_MIN_MS = 4000;
  static BACKOFF_MAX_MS = 300000;
  static SAME_MODEL_ROUTING = Object.freeze({
    sameModel: true,
    allowFamilySwitch: false,
    forcePickerReselect: false,
    slashHeader: "",
  });
  static STRIKE1_ROUTING = RefusalStrikeLedger.SAME_MODEL_ROUTING;

  /** Returns the same-model retry backoff delay in ms for strike 1..3, or null when exhausted. */
  static getRetryDelayMs(strike = 1) {
    const n = Math.floor(Number(strike));
    if (!Number.isFinite(n) || n < 1) return RefusalStrikeLedger.RETRY_BACKOFF_MS[0];
    if (n > RefusalStrikeLedger.RETRY_BACKOFF_MS.length) return null;
    return RefusalStrikeLedger.RETRY_BACKOFF_MS[n - 1];
  }

  /** Returns a fresh copy of same-model refusal retry routing metadata for strike 1..3. */
  static getStrike1Routing(strike = 1) {
    const retryDelayMs = RefusalStrikeLedger.getRetryDelayMs(strike);
    if (retryDelayMs === null) return null;
    return { ...RefusalStrikeLedger.SAME_MODEL_ROUTING, retryDelayMs };
  }

  /** Computes a strike-indexed or bounded jittered backoff delay in milliseconds. */
  static computeJitteredBackoffMs({
    strike = null,
    minMs = undefined,
    maxMs = undefined,
    rngFn = Math.random,
  } = {}) {
    if (strike !== null && strike !== undefined) {
      const scheduled = RefusalStrikeLedger.getRetryDelayMs(strike);
      if (scheduled !== null) return scheduled;
      return RefusalStrikeLedger.RETRY_BACKOFF_MS[RefusalStrikeLedger.RETRY_BACKOFF_MS.length - 1];
    }
    if (minMs === undefined && maxMs === undefined) {
      return RefusalStrikeLedger.getRetryDelayMs(1);
    }
    const rawMin = Number(minMs);
    const rawMax = Number(maxMs);
    const lo = Number.isFinite(rawMin) ? Math.max(0, Math.round(rawMin)) : RefusalStrikeLedger.BACKOFF_MIN_MS;
    const hi = Number.isFinite(rawMax) ? Math.max(lo, Math.round(rawMax)) : Math.max(lo, RefusalStrikeLedger.BACKOFF_MAX_MS);
    const sample = typeof rngFn === "function" ? Number(rngFn()) : Math.random();
    const clamped = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
    return lo + Math.round((hi - lo) * clamped);
  }

  /** Returns true when plain non-code text is a short canned refusal stub. */
  static isRefusalText(text = "") {
    const clean = String(text || "").trim();
    return Boolean(clean && clean.length <= MAX_REFUSAL_STUB_CHARS && REFUSAL_STUB_RE.test(clean));
  }

  /** Returns true when text is a single-line <= 120-char H1 heading stub without prose or blocks. */
  static isWipedH1Stub(text = "", opts = {}) {
    if (opts?.requireExplicitStreamError === true && !opts?.hasExplicitStreamError) return false;
    const cap = Number(opts?.maxChars) > 0 ? Number(opts.maxChars) : MAX_WIPED_H1_STUB_CHARS;
    const clean = String(text || "").trim();
    if (!clean || clean.length > cap || clean.includes("\n")) return false;
    if (MODE_B_TAG_OR_FENCE_RE.test(clean)) return false;
    return /^#(?!#)\s*\S/.test(clean);
  }

  /** Returns true when promptText or opts represents an active Stage-0 discovery turn. */
  static isStage0Discovery(promptText = "", opts = {}) {
    const options = opts && typeof opts === "object" ? opts : {};
    if (options.isStage0Discovery === false || options.inDiscovery === false) return false;
    const raw = String(promptText || "");
    if (STAGE0_EXHAUSTED_RE.test(raw)) return false;
    if (options.isStage0Discovery === true || options.inDiscovery === true || options.stage0Discovery === true) {
      return true;
    }
    if (typeof options.sprintController?.isDiscovering === "function" && options.sprintController.isDiscovering()) {
      return true;
    }
    return STAGE0_PROMPT_RE.test(raw);
  }

  /** Returns true when promptText or sprint options represent a corpus sprint or transcription run. */
  static isCorpusContext(promptText = "", opts = {}) {
    const options = opts && typeof opts === "object" ? opts : {};
    if (options.isCorpus === false) return false;
    if (options.isCorpus === true) return true;
    const st = options.sprintController?.state || null;
    const explicitKind = String(
      options.kind ||
        options.plan?.kind ||
        options.seed?.kind ||
        st?.plan?.kind ||
        st?.seed?.kind ||
        st?.manifest?.kind ||
        ""
    )
      .trim()
      .toLowerCase();
    if (explicitKind) return explicitKind === "corpus";
    if (options.dataOnly === true || st?.plan?.data_only === true || st?.seed?.data_only === true) {
      return true;
    }
    return CORPUS_PROMPT_RE.test(String(promptText || ""));
  }

  /** Returns true when a settled turn contains a zero-code canned refusal stub. */
  static isRefusalTurn(turn, outsidePreText = "") {
    if (!turn || turn.isStreaming || turn.hasCodeBlocks === true) return false;
    const blocks = Array.isArray(turn.captureBlocks) ? turn.captureBlocks : [];
    const rawVis = String(turn.rawVisibleText || "");
    if (blocks.length > 0 || /(?:`{3,}|~{3,})/.test(rawVis)) return false;
    if (turn.refusalStubDetected === true) return true;
    const prose = String(outsidePreText || rawVis)
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter((ln) => ln && !/Context Telemetry\s*:|\[KV-ACK\s*:/i.test(ln))
      .join(" ")
      .trim();
    if (RefusalStrikeLedger.isRefusalText(prose)) return true;
    const errTxt = String(turn.explicitErrorText || "").trim();
    return Boolean(!prose && RefusalStrikeLedger.isRefusalText(errTxt));
  }

  /** Hydrates persisted scope strike records from sessionStore into targetMap. */
  static loadMap(sessionStore, targetMap) {
    if (!sessionStore || typeof sessionStore.getItem !== "function" || !(targetMap instanceof Map)) return false;
    const raw = sessionStore.getItem(RefusalStrikeLedger.STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return false;
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === "object") targetMap.set(k, v);
    }
    return true;
  }

  /** Trims and persists scope strike records from targetMap into sessionStore. */
  static saveMap(sessionStore, targetMap, maxEntries = 12) {
    if (!sessionStore || typeof sessionStore.setItem !== "function" || !(targetMap instanceof Map)) return null;
    const cap = Math.max(1, Number(maxEntries) || 12);
    const trimmed = new Map(Array.from(targetMap.entries()).slice(-cap));
    sessionStore.setItem(RefusalStrikeLedger.STORAGE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
    return trimmed;
  }

  /** Migrates root /app strike entries onto a newly assigned /app/chat_id scope. */
  static migrateScope(targetMap, fromKeys = [], toScope = "") {
    if (!(targetMap instanceof Map) || !toScope) return false;
    let moved = false;
    for (const rKey of fromKeys) {
      if (targetMap.has(rKey)) {
        if (!targetMap.has(toScope)) targetMap.set(toScope, targetMap.get(rKey));
        targetMap.delete(rKey);
        moved = true;
      }
    }
    return moved;
  }

  /** Records an idempotent refusal strike for turnNumber in tracker's active scope. */
  static recordStrike(tracker, turnNumber) {
    if (!tracker || !(tracker.refusalStrikes instanceof Map)) return 1;
    const tNum = Math.max(1, Number(turnNumber) || 1);
    const scope = String(tracker.pathScope || "/app");
    const cur = tracker.refusalStrikes.get(scope);
    const turns = Array.isArray(cur?.turns) ? cur.turns.slice() : [];
    const idx = turns.indexOf(tNum);
    if (idx >= 0) return idx + 1;
    turns.push(tNum);
    tracker.refusalStrikes.set(scope, { turns, count: turns.length, updatedAt: Date.now() });
    tracker._persistToSessionStorage?.();
    return turns.length;
  }

  /** Clears recorded refusal strikes once a later turn settles with valid output. */
  static clearAfterTurn(tracker, turnNumber) {
    if (!tracker || !(tracker.refusalStrikes instanceof Map)) return false;
    const scope = String(tracker.pathScope || "/app");
    const turns = Array.isArray(tracker.refusalStrikes.get(scope)?.turns)
      ? tracker.refusalStrikes.get(scope).turns
      : [];
    if (turns.length > 0 && (Number(turnNumber) || 1) > Math.max(...turns)) {
      tracker.refusalStrikes.delete(scope);
      tracker._persistToSessionStorage?.();
      return true;
    }
    return false;
  }

  /** Builds the classifyTurnFailure REFUSAL_STUB verdict for a zero-code refusal turn. */
  static buildVerdict(tracker, turn, snapshot = null) {
    const maxRetries = RefusalStrikeLedger.MAX_AUTO_RETRIES;
    const refusalStrike = RefusalStrikeLedger.recordStrike(tracker, turn?.turnNumber);
    const pauseRequired = refusalStrike > maxRetries;
    const retryDelayMs = pauseRequired ? 0 : RefusalStrikeLedger.getRetryDelayMs(refusalStrike);
    const routing = pauseRequired ? null : RefusalStrikeLedger.getStrike1Routing(refusalStrike);
    const reasonLabel = pauseRequired
      ? `Canned refusal stub (Strike ${refusalStrike}/${maxRetries} - auto-retry paused)`
      : `Canned refusal stub (Strike ${refusalStrike}/${maxRetries} - same-model retry in ${Math.round(retryDelayMs / 1000)}s)`;
    return {
      isFailed: true,
      refusalStub: true,
      refusalStrike,
      maxAutoRetries: maxRetries,
      retryDelayMs,
      forbidStreamRetry: pauseRequired,
      pauseRequired,
      routing,
      reasonCode: "REFUSAL_STUB",
      reasonLabel,
      snapshot,
    };
  }

  /** Resolves refusal-strike routing metadata for resolveTurnRecoverySpec. */
  static resolveState(turn, verdict, outsidePreText, tracker = null, restOpts = {}) {
    const maxRetries = RefusalStrikeLedger.MAX_AUTO_RETRIES;
    const tNum = Number(turn?.turnNumber) || 1;
    const isRefusalStub = Boolean(
      verdict?.reasonCode === "REFUSAL_STUB" ||
        verdict?.refusalStub ||
        RefusalStrikeLedger.isRefusalTurn(turn, outsidePreText)
    );
    if (!isRefusalStub) {
      return {
        isRefusalStub: false,
        refusalStrike: 0,
        maxAutoRetries: maxRetries,
        retryDelayMs: 0,
        pauseRequired: false,
        defaultLabel: "",
        routing: null,
      };
    }
    const refusalStrike = Math.max(
      1,
      Number(restOpts.refusalStrike || verdict?.refusalStrike || RefusalStrikeLedger.recordStrike(tracker, tNum)) || 1
    );
    const pauseRequired = Boolean(verdict?.pauseRequired || refusalStrike > maxRetries);
    const retryDelayMs = pauseRequired ? 0 : RefusalStrikeLedger.getRetryDelayMs(refusalStrike);
    const routing = pauseRequired ? null : RefusalStrikeLedger.getStrike1Routing(refusalStrike);
    const defaultLabel = pauseRequired
      ? `Canned refusal stub (Strike ${refusalStrike}/${maxRetries} - auto-retry paused)`
      : `Canned refusal stub (Strike ${refusalStrike}/${maxRetries} - same-model retry in ${Math.round(retryDelayMs / 1000)}s)`;
    return {
      isRefusalStub: true,
      refusalStrike,
      maxAutoRetries: maxRetries,
      retryDelayMs,
      pauseRequired,
      defaultLabel,
      routing,
    };
  }

  /** Formats a same-model refusal recovery prompt for discovery, corpus, or code turns. */
  static formatRetryDraft(cleanPrompt = "", emitTargetSentence = "", opts = {}) {
    const basePrompt = String(cleanPrompt || "")
      .replace(PRIOR_REFUSAL_WRAPPER_RE, "")
      .trim();
    const inStage0 = RefusalStrikeLedger.isStage0Discovery(basePrompt, opts);
    const inCorpus = !inStage0 && RefusalStrikeLedger.isCorpusContext(basePrompt, opts);
    const defaultTarget = inStage0
      ? "Please emit the Stage-0 discovery [READ] and/or [PROBE] fence directly."
      : inCorpus
        ? "Please emit the requested corpus output directly."
        : "Please emit the complete Mode B block directly.";
    const target = String(emitTargetSentence || defaultTarget).trim();
    const retryDirective = inStage0
      ? "IMPORTANT: The previous attempt returned a canned zero-code refusal stub. " +
        "Stage-0 discovery is active — emit ONLY one 5-backtick Mode B discovery text fence " +
        "containing [READ] (#Symbol or #Lx-Ly slices) and/or allowlisted pipe-free [PROBE] checks " +
        "(zero [FILE:...], [PATCH:...], or [SPRINT] blocks). " +
        target
      : inCorpus
        ? "IMPORTANT: The previous attempt returned a canned zero-code refusal stub. " +
          "Output zero refusal commentary and emit the requested corpus deliverables inside one Mode B text fence. " +
          target
        : "IMPORTANT: The previous attempt returned a canned zero-code refusal stub. " +
          "Output zero prose and zero commentary — emit ONLY concise surgical [PATCH:rel_path] hunks " +
          "(or minimal [FILE:rel_path] blocks for new/< 12 KB files) inside one Mode B text fence. " +
          target;
    return basePrompt ? `${basePrompt}\n\n---\n${retryDirective}` : retryDirective;
  }
}
