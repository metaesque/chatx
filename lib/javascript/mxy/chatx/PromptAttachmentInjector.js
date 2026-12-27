/**
 * Coordinates one-click workspace file and unit-test log uploads (with collision-safe
 * __-disambiguated upload names), multi-account FIFO upload identity tracking persisted
 * in sessionStorage, live config/prompts/{triage_*,sprint_*}.md loading and single-pass
 * {{UPPER_SNAKE}} hydration, sprint failure-log KV recording and Track A/B repair escalation,
 * aborted-turn retry and [PROBE] output staging (without auto-sending), and mode-picker guards.
 */

import { FailureLogDeduplicator } from "./FailureLogDeduplicator.js";
import { GemxConfig } from "./GemxConfig.js";
import { HodoBridgeClient } from "./HodoBridgeClient.js";
import { HudToastSurfaceHelper } from "./HudToastSurfaceHelper.js";
import { InteractivePickerFailOpenPolicy } from "./InteractivePickerFailOpenPolicy.js";
import { GeminiPageRuntime } from "../core/chromex/GeminiPageRuntime.js";
import { PromptCatalog } from "../core/prompts/PromptCatalog.js";

const FIVE_TICKS = "\x60".repeat(5);
const NEW_CHAT_ROOT_RE = /^(?:\/u\/\d+)?\/app$/;
const TEMPLATE_VAR_RE = /\{\{([A-Z][A-Z0-9_]*)\}\}/g;

const COMPLEX_FAILURE_SIGNAL_RE =
  /\b(LookupError|UnicodeDecodeError|TimeoutError|Deadlock|race\s+condition|Segmentation\s+fault|ECONNREFUSED|conflict|409|encoding|sanitizer|compaction|DOMException)\b/i;

const KNOWN_MULTI_PROJECT_BASENAMES = new Set([
  "agents.md",
  "design.md",
  "implementation.md",
  "roadmap.md",
  "changelog.md",
  "interface.md",
  "makefile",
  ".makefile.inherit",
  "package.json",
  "manifest.json",
  "pyproject.toml",
  "requirements.txt",
  "rfq_config.json",
  "rfq_template.txt",
  "rfq_vendors.json",
  "vendor_quotes_ledger.json",
  "vendor_quotes_vs_bom.md",
  "pending_draft_prompt.md",
  "status_dashboard.md",
  "bounce_report.md",
]);

const FALLBACK_SPRINT_TEMPLATES = Object.freeze([
  "triage_track_a",
  "triage_track_b",
  "sprint_plan",
  "sprint_batch_step",
  "sprint_part_continue",
  "sprint_missing_files",
  "sprint_repair_syntax",
  "sprint_repair_tests",
  "sprint_stream_retry",
  "sprint_handoff_new_chat",
]);

/** Manages FIFO upload tracking, prompt template hydration, bug triage, and composer staging. */
export class PromptAttachmentInjector {
  static STORAGE_KEY_PREFIX = "wmcGemxUploads_v1::";
  static MAX_UPLOAD_EVENTS = 64;
  static NEW_CHAT_ROOT_RE = NEW_CHAT_ROOT_RE;
  static _getCatalogTemplate(templateKey) {
    const cleanKey = String(templateKey || "").trim().replace(/\.md$/i, "");
    if (!cleanKey) return "";
    try {
      return PromptCatalog.getTemplate(cleanKey, { strict: false }).trim();
    } catch (_) {
      return "";
    }
  }

  /** Returns canonical fallback prompt templates from PromptCatalog. */
  static get FALLBACK_PROMPT_TEMPLATES() {
    const out = {};
    for (const key of FALLBACK_SPRINT_TEMPLATES) {
      out[key] = PromptAttachmentInjector._getCatalogTemplate(key);
    }
    return Object.freeze(out);
  }

  static INLINE_FAILURE_LOG_MAX_BYTES = 15360;

  static _formatInlineFailureLogSection(rawLogText = "") {
    const norm = FailureLogDeduplicator.normalizeLogText(String(rawLogText ?? "")).replace(/\s+$/, "");
    if (!norm) return "";
    const fence = norm.includes("\x60\x60\x60\x60") ? "~~~~" : "\x60\x60\x60\x60";
    return `\n\n### INLINE FAILURE LOG OUTPUT:\n${fence}text\n${norm}\n${fence}`;
  }

  _resolveBridgeProvenance(extra = {}) {
    const src = extra && typeof extra === "object" ? extra : {};
    const m = src.meta && typeof src.meta === "object" ? src.meta : src;
    const normMeta = { ...m, chat_scope: m.chat_scope || m.chatScope || m.origin_chat_scope || "", session_id: m.session_id || m.sessionId || m.origin_session_id || "", tab_id: m.tab_id ?? m.tabId ?? m.origin_tab_id ?? null };
    const bridgeScope = typeof this.bridge?.getChatScope === "function" ? this.bridge.getChatScope() : this.bridge?.chatScope;
    const p = HudToastSurfaceHelper.resolveTestLogProvenance(normMeta, { pathname: src.pathname || src.livePathname || this.pathScopeGetter?.() || "", chatScope: src.chatScope || src.chat_scope || bridgeScope || "", tabId: src.tabId ?? src.tab_id ?? this.tabId ?? this.bridge?.tabId ?? null, sessionId: src.sessionId || src.session_id || this.sessionId || this.bridge?.sessionId || "", bridge: this.bridge });
    const tabId = p.tab_id ?? null;
    return { chatScope: p.chat_scope || null, tabId, sessionId: p.session_id || (tabId !== null ? `gemx:${tabId}` : null) };
  }

  /** Initializes bridge/runtime relays, chat-scoped upload registry, and prompt template cache. */
  constructor(opts = {}) {
    this.bridge = opts.bridge || null;
    this.runtimeMessenger = opts.runtimeMessenger || null;
    this.sessionStore = opts.sessionStore !== undefined ? opts.sessionStore : globalThis.sessionStorage;
    this.pathScopeGetter =
      typeof opts.getPathScope === "function"
        ? opts.getPathScope
        : () => String(opts.pathScope || globalThis.location?.pathname || "/app");
    this.workspaceFiles = Array.isArray(opts.workspaceFiles) ? opts.workspaceFiles.slice() : [];
    this.promptTemplates = Object.assign({}, opts.promptTemplates || {});
    this.uploadedRegistry = opts.uploadedRegistry instanceof Map ? opts.uploadedRegistry : new Map();
    this._ensureUploadStoreMetadata(this.uploadedRegistry);
    this.committedUploadNames = this.uploadedRegistry.committedUploadNames;
    this._lastScopePath = this.pathScopeGetter();
    const origLoad = this._loadFromSessionStorage.bind(this);
    this._loadFromSessionStorage = () => {
      this.uploadedRegistry.committedUploadNames?.clear?.();
      origLoad();
      this._loadCommittedFromStorage();
    };
    this._loadFromSessionStorage();
  }

  /** Returns true when scopePath points to a root new-chat route (/app or /u/<N>/app). */
  static isNewChatRootScope(scopePath = "") {
    return NEW_CHAT_ROOT_RE.test(String(scopePath || "").trim());
  }

  /** Expands {{UPPER_SNAKE}} and {{FIVE_TICKS}} placeholders in a single simultaneous pass. */
  static expandTemplateVars(templateStr = "", vars = {}) {
    const effVars = { FIVE_TICKS };
    if (vars && typeof vars === "object") {
      for (const [k, v] of Object.entries(vars)) if (v !== undefined && v !== null) effVars[k] = String(v);
    }
    return String(templateStr ?? "").replace(TEMPLATE_VAR_RE, (m, k) =>
      Object.prototype.hasOwnProperty.call(effVars, k) ? effVars[k] : m
    );
  }

  /** Renders templateKey via customTemplates or synced PromptCatalog. */
  static renderPromptTemplate(templateKey, vars = {}, customTemplates = null) {
    const cleanKey = String(templateKey || "").trim().replace(/\.md$/i, "");
    if (!cleanKey) return "";
    const customRaw = typeof customTemplates?.[cleanKey] === "string" ? customTemplates[cleanKey].trim() : "";
    if (customRaw) {
      return PromptAttachmentInjector.expandTemplateVars(customRaw, vars).trim();
    }
    try {
      return PromptCatalog.render(cleanKey, vars, { strict: false }).trim();
    } catch (_) {
      return "";
    }
  }

  /** Renders templateKey against this instance's cached canonical promptTemplates. */
  renderPrompt(templateKey, vars = {}) {
    return PromptAttachmentInjector.renderPromptTemplate(
      templateKey,
      vars,
      this.promptTemplates
    );
  }

  /** Formats a unique attachment filename for a sprint batch test-failure log attempt. */
  static formatSprintFailureLogName(batchId = "batch", attempt = 1) {
    const safeSlug = String(batchId ?? "").trim().replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^[_.]+|[_.]+$/g, "").slice(0, 48) || "batch";
    return `last_test_output_${safeSlug}_try${Math.max(1, Math.floor(Number(attempt) || 1))}.txt`;
  }

  static _ensureStoreFields(regMap) {
    if (!Array.isArray(regMap.uploadEvents)) regMap.uploadEvents = [];
    if (!(regMap.byRelPath instanceof Map)) regMap.byRelPath = new Map();
    if (!(regMap.appliedShaByRel instanceof Map)) regMap.appliedShaByRel = new Map();
    if (!(regMap.committedUploadNames instanceof Set)) regMap.committedUploadNames = new Set();
    return regMap;
  }

  _ensureUploadStoreMetadata(regMap) {
    return PromptAttachmentInjector._ensureStoreFields(regMap);
  }

  _storageKeyForScope(scopePath) {
    return `${PromptAttachmentInjector.STORAGE_KEY_PREFIX}${scopePath || "/app"}`;
  }

  /** Migrates or reloads sessionStorage upload records when Gemini's URL pathname changes. */
  syncSessionScopeIfChanged() {
    const currentScope = this.pathScopeGetter();
    if (!currentScope || currentScope === this._lastScopePath) return;

    const prevScope = this._lastScopePath;
    this._lastScopePath = currentScope;

    if (NEW_CHAT_ROOT_RE.test(prevScope) && currentScope.startsWith(`${prevScope}/`)) { if (this.sessionStore && typeof this.sessionStore.removeItem === "function") { try { this.sessionStore.removeItem(this._storageKeyForScope(prevScope)); } catch (_) {} } this._persistToSessionStorage(); return; }  this.uploadedRegistry.clear(); this.uploadedRegistry.uploadEvents = []; this.uploadedRegistry.byRelPath.clear(); this.uploadedRegistry.appliedShaByRel.clear(); this._loadFromSessionStorage(); }  _loadFromSessionStorage() { if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return; try { const scopeKey = this._storageKeyForScope(this.pathScopeGetter()); const raw = this.sessionStore.getItem(scopeKey); if (!raw) return; const parsed = JSON.parse(raw); if (!parsed || typeof parsed !== "object") return;  if (Array.isArray(parsed.uploadEvents)) { this.uploadedRegistry.uploadEvents = parsed.uploadEvents.slice( -PromptAttachmentInjector.MAX_UPLOAD_EVENTS ); for (const ev of this.uploadedRegistry.uploadEvents) { if (!ev) continue; if (ev.rel_path) { this.uploadedRegistry.byRelPath.set(ev.rel_path, ev); this.uploadedRegistry.set(`rel:${String(ev.rel_path).toLowerCase()}`, ev);
          }
          if (ev.uploadName) {
            this.uploadedRegistry.set(ev.uploadName, ev);
            this.uploadedRegistry.set(String(ev.uploadName).toLowerCase(), ev);
          }
          if (ev.safeName) {
            this.uploadedRegistry.set(String(ev.safeName).toLowerCase(), ev);
          }
        }
      }
      if (parsed.appliedShaByRel && typeof parsed.appliedShaByRel === "object") {
        for (const [relP, sha] of Object.entries(parsed.appliedShaByRel)) {
          if (relP && sha) {
            this.uploadedRegistry.appliedShaByRel.set(relP, String(sha));
          }
        }
      }
    } catch (_) {}
  }

  _loadCommittedFromStorage() {
    this._ensureUploadStoreMetadata(this.uploadedRegistry);
    this.committedUploadNames = this.uploadedRegistry.committedUploadNames;
    if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return;
    try {
      const raw = this.sessionStore.getItem(this._storageKeyForScope(this.pathScopeGetter()));
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed?.committedUploadNames)) {
        for (const nm of parsed.committedUploadNames.slice(-256)) {
          const clean = String(nm || "").trim().toLowerCase();
          if (clean) this.uploadedRegistry.committedUploadNames.add(clean);
        }
      }
    } catch (_) {}
  }

  _recordCommittedUploads(items = [], persist = true) {
    this.syncSessionScopeIfChanged();
    this._ensureUploadStoreMetadata(this.uploadedRegistry);
    const set = (this.committedUploadNames = this.uploadedRegistry.committedUploadNames);
    let changed = false;
    const addRaw = (val) => {
      const clean = String(val || "").trim();
      if (!clean) return;
      for (const cand of [clean.toLowerCase(), GeminiPageRuntime.toSafeUploadName(clean).trim().toLowerCase()]) {
        if (cand && !set.has(cand)) { set.add(cand); changed = true; }
      }
    };
    for (const it of items && typeof items[Symbol.iterator] === "function" ? items : []) {
      if (typeof it === "string") addRaw(it);
      else if (it && typeof it === "object") {
        if (Array.isArray(it.attachedChips)) {
          if (it.isStreaming || it.explicitErrorText || it.hasExplicitError || it.aborted || it.isAborted || it.streamError || it.hasUnclosedFence || it.failureVerdict?.isFailed) continue;
          for (const chip of it.attachedChips) addRaw(chip);
        } else {
          for (const fld of [it.uploadName, it.upload_name, it.safeName, it.name]) addRaw(fld);
        }
      }
    }
    while (set.size > 256) { set.delete(set.values().next().value); changed = true; }
    if (changed && persist !== false) this._persistToSessionStorage();
    return Array.from(set);
  }

  _persistToSessionStorage() {
    if (!this.sessionStore || typeof this.sessionStore.setItem !== "function") return;
    try {
      this._ensureUploadStoreMetadata(this.uploadedRegistry);
      const events = this.uploadedRegistry.uploadEvents.slice(-PromptAttachmentInjector.MAX_UPLOAD_EVENTS);
      this.uploadedRegistry.uploadEvents = events;
      const payload = {
        uploadEvents: events,
        appliedShaByRel: Object.fromEntries(this.uploadedRegistry.appliedShaByRel),
        committedUploadNames: Array.from(this.uploadedRegistry.committedUploadNames).slice(-256),
      };
      this.sessionStore.setItem(this._storageKeyForScope(this.pathScopeGetter()), JSON.stringify(payload));
    } catch (_) {}
  }

  /** Updates cached workspace file metadata and retroactively binds sniffed upload rel_paths. */
  setWorkspaceFiles(files = []) {
    this.syncSessionScopeIfChanged();
    this.workspaceFiles = Array.isArray(files) ? files.slice() : [];
    if (this.workspaceFiles.length === 0) return;
    let mutated = false;
    for (const ev of this.uploadedRegistry.uploadEvents) {
      if (!ev || ev.rel_path || !ev.sha256_12) continue;
      const resolved = PromptAttachmentInjector.resolveRelPathBySha(ev.name, ev.sha256_12, this.workspaceFiles);
      if (resolved) {
        ev.rel_path = resolved.rel_path;
        if (!ev.manifestEntries && Array.isArray(resolved.manifest_files)) {
          ev.manifestEntries = resolved.manifest_files;
          ev.manifestFileHashes = Object.fromEntries(resolved.manifest_files.map((m) => [m.rel_path, m.sha256_12]));
        }
        this.uploadedRegistry.byRelPath.set(ev.rel_path, ev);
        mutated = true;
      }
    }
    if (mutated) this._persistToSessionStorage();
  }

  /** Resolves a unique workspace file entry matching sha12 (and rawName on SHA ties). */
  static resolveRelPathBySha(rawName = "", sha12 = "", workspaceFiles = []) {
    const cleanSha = String(sha12 || "").trim().toLowerCase();
    if (!cleanSha || !Array.isArray(workspaceFiles) || workspaceFiles.length === 0) {
      return null;
    }
    const lowName = String(rawName || "").trim().toLowerCase();
    const safeLow = GeminiPageRuntime.toSafeUploadName(rawName).toLowerCase();

    const shaMatches = workspaceFiles.filter(
      (f) =>
        f &&
        !f.external_only &&
        f.rel_path &&
        String(f.sha256_12 || "").toLowerCase() === cleanSha
    );
    if (shaMatches.length === 0) return null;
    if (shaMatches.length === 1) return shaMatches[0];

    const nameFiltered = shaMatches.filter((f) => {
      const fLow = String(f.name || "").toLowerCase();
      const fSafe = GeminiPageRuntime.toSafeUploadName(f.name || f.rel_path).toLowerCase();
      return fLow === lowName || fSafe === safeLow;
    });
    return nameFiltered.length === 1 ? nameFiltered[0] : null;
  }

  /** Returns a __-disambiguated upload filename when rawName collides across workspace projects. */
  static buildDisambiguatedUploadName(relPath = "", rawName = "", workspaceFiles = []) {
    const cleanRel = String(relPath || "")
      .trim()
      .replace(/^\.\/+/, "")
      .replace(/^\/+/, "");
    const leaf = String(rawName || cleanRel.split("/").pop() || "attachment.txt").trim();
    if (!cleanRel || !cleanRel.includes("/")) {
      return leaf;
    }

    const leafLow = leaf.toLowerCase();
    const safeLeafLow = GeminiPageRuntime.toSafeUploadName(leaf).toLowerCase();
    let collidesInWorkspace = KNOWN_MULTI_PROJECT_BASENAMES.has(leafLow);

    if (!collidesInWorkspace && Array.isArray(workspaceFiles) && workspaceFiles.length > 0) {
      let sameNameCount = 0;
      for (const wf of workspaceFiles) {
        if (!wf || wf.external_only || !wf.rel_path) continue;
        const wfNameLow = String(wf.name || wf.rel_path.split("/").pop() || "").toLowerCase();
        const wfSafeLow = GeminiPageRuntime.toSafeUploadName(wfNameLow).toLowerCase();
        if (wfNameLow === leafLow || wfSafeLow === safeLeafLow) {
          sameNameCount++;
          if (sameNameCount > 1) {
            collidesInWorkspace = true;
            break;
          }
        }
      }
    }

    return collidesInWorkspace ? cleanRel.replace(/\//g, "__") : leaf;
  }

  static _extractFailedProjects(testMeta = null) {
    if (!testMeta || typeof testMeta !== "object") return [];
    if (Array.isArray(testMeta.failed_projects)) return testMeta.failed_projects;
    if (testMeta.meta && Array.isArray(testMeta.meta.failed_projects)) {
      return testMeta.meta.failed_projects;
    }
    return [];
  }

  static _extractTestSummary(testMeta = null) {
    if (!testMeta || typeof testMeta !== "object") return "";
    if (typeof testMeta.summary === "string" && testMeta.summary.trim()) {
      return testMeta.summary.trim();
    }
    if (
      testMeta.meta &&
      typeof testMeta.meta.summary === "string" &&
      testMeta.meta.summary.trim()
    ) {
      return testMeta.meta.summary.trim();
    }
    return "";
  }

  /** Classifies a test failure into Track A ([MED]) vs Track B ([HIGH]) scientific triage. */
  static classifyBugTrack(testMeta = null, logText = "") {
    const failedProjects = PromptAttachmentInjector._extractFailedProjects(testMeta);
    const cleanLog = String(logText || "");
    const failCount = (cleanLog.match(/^(?:FAIL|ERROR):|not ok \d+/gm) || []).length;

    if (failedProjects.length > 1) {
      return {
        track: "B",
        recommendedGear: "[HIGH]",
        reason: `Multi-project failure (${failedProjects.join(", ")})`, }; } if (failCount >= 3) { return { track: "B", recommendedGear: "[HIGH]", reason: `${failCount} failing test cases in suite`,
      };
    }
    if (COMPLEX_FAILURE_SIGNAL_RE.test(cleanLog)) {
      return {
        track: "B",
        recommendedGear: "[HIGH]",
        reason: "Non-trivial runtime/encoding/state failure signature",
      };
    }
    return {
      track: "A",
      recommendedGear: "[MED]",
      reason: "Localized single-project test failure",
    };
  }

  /** Formats extracted traceback symbol slices from hodo-serve into fenced code blocks. */
  static formatTracebackSlicesMarkdown(tracebackSlices = []) {
    if (!Array.isArray(tracebackSlices) || tracebackSlices.length === 0) {
      return "";
    }
    const fence4 = "\x60".repeat(4);
    const sections = [];
    for (const item of tracebackSlices) {
      if (!item || typeof item !== "object" || !item.content) continue;
      const spec = String(item.spec || item.rel_path || "slice").trim();
      const relPath = String(item.rel_path || spec.split("#")[0] || "");
      const startLn = Number(item.start_line) || 1;
      const endLn = Number(item.end_line) || startLn;
      const errLn = Number(item.error_line) || startLn;
      const lang = relPath.endsWith(".py") ? "python" : "javascript";
      const body = String(item.content).replace(/\s+$/, "");
      sections.push(
        "#### Extracted Failing Slice — " +
          spec +
          " (L" +
          startLn +
          "-L" +
          endLn +
          ", failing line L" +
          errLn +
          ")\n" +
          fence4 +
          lang +
          "\n" +
          body +
          "\n" +
          fence4
      );
    }
    if (sections.length === 0) return "";
    return (
      "\n\n### AUTO-EXTRACTED FAILING SYMBOL SLICES (0 PROBES NEEDED IF ROOT CAUSE IS PROVEN BELOW):\n" +
      sections.join("\n\n")
    );
  }

  /** Builds a Track A or Track B triage prompt from logs and metadata. */
  static buildScientificTriagePrompt({
    symptomSummary = "",
    testMeta = null,
    logText = "",
    tracebackSlices = null,
    forceTrack = null,
    gearTag = null,
    hasAttachedLog = false,
    inlineLog = false,
    attachedLogName = "last_test_output.txt",
    deduplicatedLog = false,
    customTemplates = null,
  } = {}) {
    const normLog = FailureLogDeduplicator.normalizeLogText(String(logText || ""));
    const classification = PromptAttachmentInjector.classifyBugTrack(testMeta, normLog);
    const activeTrack = forceTrack || (testMeta ? classification.track : "B");
    const effectiveGear = gearTag || (activeTrack === "B" ? "[HIGH]" : classification.recommendedGear);
    const failedProjects = PromptAttachmentInjector._extractFailedProjects(testMeta);
    const failedList = failedProjects.length > 0 ? failedProjects.join(", ") : null;
    const rawSummary = PromptAttachmentInjector._extractTestSummary(testMeta);
    const summaryNote = rawSummary ? ` (${rawSummary})` : "";
    const effLogName = String(attachedLogName || "last_test_output.txt").trim() || "last_test_output.txt";
    const leadVerb = deduplicatedLog ? "Already attached in this chat is" : "Attached is";
    const contextHeader = inlineLog
      ? `Inline below is the unit-test failure output${failedList ? ` failing in ${failedList}` : ""}${summaryNote}.`
      : hasAttachedLog
      ? `${leadVerb} ${effLogName}${failedList ? ` failing in ${failedList}` : ""}${summaryNote}.`
      : "Triage the bug described below against our attached workspace context.";

    const customKey = activeTrack === "A" ? "triage_track_a" : "triage_track_b";
    const rawCustom = typeof customTemplates?.[customKey] === "string" ? customTemplates[customKey].trim() : "";
    const trackDirective = rawCustom || PromptAttachmentInjector._getCatalogTemplate(customKey);
    const effSlices = Array.isArray(tracebackSlices)
      ? tracebackSlices
      : Array.isArray(testMeta?.traceback_slices) ? testMeta.traceback_slices : [];
    const inlineSection = inlineLog ? PromptAttachmentInjector._formatInlineFailureLogSection(normLog) : "";
    const slicesBlock = `${inlineSection}${PromptAttachmentInjector.formatTracebackSlicesMarkdown(effSlices)}`;
    const symptomTail = String(symptomSummary || "").trim()
      ? `\n\n### OBSERVED SYMPTOM / REPRO:\n${String(symptomSummary).trim()}`
      : hasAttachedLog || inlineLog ? "" : "\n\n### OBSERVED SYMPTOM / REPRO:\n- ";

    if (trackDirective.includes("{{CONTEXT_HEADER}}") || trackDirective.includes("{{GEAR}}") || trackDirective.includes("{{SYMPTOM_TAIL}}")) {
      const expanded = PromptAttachmentInjector.expandTemplateVars(trackDirective, {
        GEAR: effectiveGear, CONTEXT_HEADER: contextHeader, SYMPTOM_TAIL: symptomTail, TRACEBACK_SLICES_SECTION: slicesBlock,
      }).trim();
      return trackDirective.includes("{{TRACEBACK_SLICES_SECTION}}") ? expanded : `${expanded}${slicesBlock}`;
    }
    const hydratedDirective = PromptAttachmentInjector.expandTemplateVars(trackDirective, { TRACEBACK_SLICES_SECTION: slicesBlock });
    const suffixSlices = trackDirective.includes("{{TRACEBACK_SLICES_SECTION}}") ? "" : slicesBlock;
    return `${effectiveGear}\n${contextHeader}\n\n${hydratedDirective}${suffixSlices}${symptomTail}`;
  }

  /** Builds a test-failure repair prompt with inline <=15 KB logs or hasAttachedLog and tracebackSlices. */
  static buildTestFailurePrompt(testMeta = null, gearTag = null, logText = "", customTemplates = null, tracebackSlices = null, opts = {}) {
    const normLog = FailureLogDeduplicator.normalizeLogText(String(logText || ""));
    const useInline =
      opts?.inlineLog !== undefined
        ? Boolean(opts.inlineLog)
        : Boolean(!opts?.deduplicatedLog && normLog && GemxConfig.utf8ByteLength(normLog) <= PromptAttachmentInjector.INLINE_FAILURE_LOG_MAX_BYTES);
    return PromptAttachmentInjector.buildScientificTriagePrompt({
      testMeta, logText: normLog, tracebackSlices, gearTag,
      hasAttachedLog: !useInline, inlineLog: useInline, customTemplates,
      attachedLogName: opts?.attachedLogName || "last_test_output.txt",
      deduplicatedLog: Boolean(!useInline && opts?.deduplicatedLog),
    });
  }

  /** Builds a sprint test-repair spec with inline or deduped logs. */
  static buildSprintTestRepairSpec({
    batchId = "batch",
    attempt = 1,
    maxAttempts = GemxConfig.SPRINT.MAX_TEST_REPAIR_ATTEMPTS,
    gateLabel = "",
    testMeta = null,
    logText = "",
    tracebackSlices = null,
    customTemplates = null,
    existingLogName = "",
    dedupSources = null,
    inlineMaxBytes = PromptAttachmentInjector.INLINE_FAILURE_LOG_MAX_BYTES,
  } = {}) {
    const cleanBatchId = String(batchId || "batch").trim() || "batch";
    const attemptNum = Math.max(1, Math.floor(Number(attempt) || 1));
    const defaultMax = GemxConfig.SPRINT.MAX_TEST_REPAIR_ATTEMPTS || GemxConfig.SPRINT.MAX_REPAIR_ATTEMPTS || 1;
    const maxAttemptNum = Math.max(attemptNum, Math.floor(Number(maxAttempts) || defaultMax));
    const cleanLogText = FailureLogDeduplicator.normalizeLogText(String(logText ?? ""));
    const classification = PromptAttachmentInjector.classifyBugTrack(testMeta, cleanLogText);
    const bugTrack = attemptNum >= 2 ? "B" : classification.track;
    const gear = bugTrack === "B" ? "HIGH" : "MED", gearTag = `[${gear}]`;
    const preferredName = PromptAttachmentInjector.formatSprintFailureLogName(cleanBatchId, attemptNum);
    const effInlineCap = Number.isFinite(Number(inlineMaxBytes))
      ? Number(inlineMaxBytes)
      : PromptAttachmentInjector.INLINE_FAILURE_LOG_MAX_BYTES;
    const inlined = effInlineCap >= 0 && GemxConfig.utf8ByteLength(cleanLogText) <= effInlineCap;
    const logSpec = inlined
      ? { deduplicated: false, sha12: FailureLogDeduplicator.computeLogSha12(cleanLogText), fileName: preferredName, fileSpec: null, fileSpecs: [] }
      : FailureLogDeduplicator.resolveFailureLogSpec({
          rawLogText: cleanLogText, preferredName,
          sources: Boolean(existingLogName || dedupSources) ? { ...(dedupSources || {}), existingLogName } : {},
        });
    const uploadName = logSpec.fileName, fileSpec = logSpec.fileSpec;
    const fileSpecs = logSpec.fileSpecs || (fileSpec ? [fileSpec] : []);
    const effectiveGateLabel = (String(gateLabel || "").trim() || `Batch ${cleanBatchId}`).replace(/`/g, "'");
    const failedProjects = PromptAttachmentInjector._extractFailedProjects(testMeta);
    const rawSummary = PromptAttachmentInjector._extractTestSummary(testMeta);
    const cleanSummary = (rawSummary || (failedProjects.length > 0 ? `FAIL in ${failedProjects.join(", ")}` : "unit-test / static-verifier failure")).replace(/`/g, "'");
    const effSlices = Array.isArray(tracebackSlices) ? tracebackSlices : Array.isArray(testMeta?.traceback_slices) ? testMeta.traceback_slices : [];
    const slicesMarkdown = `${inlined ? PromptAttachmentInjector._formatInlineFailureLogSection(cleanLogText) : ""}${PromptAttachmentInjector.formatTracebackSlicesMarkdown(effSlices)}`;
    const trackDirective = PromptAttachmentInjector.renderPromptTemplate(bugTrack === "A" ? "triage_track_a" : "triage_track_b", {}, customTemplates);
    const customRepair = typeof customTemplates?.sprint_repair_tests === "string" ? customTemplates.sprint_repair_tests.trim() : "";
    const rawTemplate = customRepair || PromptAttachmentInjector._getCatalogTemplate("sprint_repair_tests");
    let basePrompt = PromptAttachmentInjector.renderPromptTemplate(
      "sprint_repair_tests",
      {
        GEAR: gear, GATE_LABEL: effectiveGateLabel, REPAIR_ATTEMPT: attemptNum, MAX_REPAIR_ATTEMPTS: maxAttemptNum,
        BUG_TRACK: bugTrack, LOG_ATTACHMENT_NAME: inlined ? "the inline failure log" : uploadName, TEST_SUMMARY: cleanSummary,
        TRACK_DIRECTIVE: trackDirective, TRACEBACK_SLICES_SECTION: slicesMarkdown,
      },
      customTemplates
    );
    if (inlined) basePrompt = basePrompt.replace(/\bAttached is `?the inline failure log`?/i, "Inline below is the failure log");
    else if (logSpec.deduplicated) basePrompt = basePrompt.replace(/\bAttached is (?=`?)/, "Already attached in this chat is ");
    const prompt = !String(rawTemplate).includes("{{TRACEBACK_SLICES_SECTION}}") && slicesMarkdown ? `${basePrompt}${slicesMarkdown}` : basePrompt;
    return {
      gear, gearTag, bugTrack, maxAttempts: maxAttemptNum, tracebackSliceCount: effSlices.length,
      reason: attemptNum >= 2 && classification.track === "A" ? `Escalated to Track B on repair attempt ${attemptNum}/${maxAttemptNum}` : classification.reason,
      sha12: logSpec.sha12, inlined, deduplicated: Boolean(logSpec.deduplicated), uploadName, fileSpec, fileSpecs, prompt,
    };
  }

  /** Checks whether activeModeSummary satisfies the [HIGH] or [MED] gear tag in promptText. */
  static evaluateGearMismatch(promptText = "", activeModeSummary = "") {
    const gear = GemxConfig.parsePromptGearTag(promptText);
    if (gear !== "HIGH" && gear !== "MED") {
      return { mismatch: false, gear, reason: null };
    }
    const summary = String(activeModeSummary || "").toLowerCase();
    if (!summary || summary === "none detected") {
      return { mismatch: false, gear, reason: null };
    }

    if (/\b(flash|lite|quick\s+answers)\b/i.test(summary)) {
      return {
        mismatch: true,
        gear,
        reason: `Prompt requests [${gear}], but Gemini mode picker shows Fast/Flash (${activeModeSummary}).`,
      };
    }
    if (
      gear === "HIGH" &&
      /\b(low|minimal|medium)\b/i.test(summary) &&
      !/\bhigh\b/i.test(summary)
    ) {
      return {
        mismatch: true,
        gear,
        reason: `Prompt requests [HIGH], but Gemini thinking picker is not set to High (${activeModeSummary}).`,
      };
    }
    if (
      gear === "MED" &&
      /\b(low|minimal)\b/i.test(summary) &&
      !/\b(medium|high)\b/i.test(summary)
    ) {
      return {
        mismatch: true,
        gear,
        reason: `Prompt requests [MED], but Gemini thinking picker is throttled to Low (${activeModeSummary}).`,
      };
    }

    return { mismatch: false, gear, reason: null };
  }

  /** Preloads MV3 PromptCatalog and refreshes bridge prompt templates. */
  async refreshCanonicalPrompts(opts = {}) {
    const chromeApi = opts.chromeApi ?? this.chromeApi ?? globalThis.chrome;
    const customFetch = opts.fetchFn ?? this.fetchFn;
    const catalogUrl = typeof chromeApi?.runtime?.getURL === "function" ? chromeApi.runtime.getURL("data/prompts_catalog.json") : undefined;
    try {
      await PromptCatalog.preload({
        ...(catalogUrl ? { url: catalogUrl, chromeApi } : {}),
        ...(typeof customFetch === "function" ? { fetchFn: customFetch } : {}),
        ...(opts.force ? { force: true } : {}),
      });
    } catch (_) {}
    if (!this.bridge || typeof this.bridge.getPrompts !== "function") return this.promptTemplates;
    try {
      const res = await this.bridge.getPrompts();
      if (res?.ok && res.data?.prompts && typeof res.data.prompts === "object") {
        try { PromptCatalog.getCatalog(); } catch (_) { PromptCatalog.setCatalog(res.data); }
        for (const [key, item] of Object.entries(res.data.prompts)) {
          if (item && typeof item.content === "string" && item.content.trim()) {
            this.promptTemplates[key] = item.content.trim();
          }
        }
      }
    } catch (_) {}
    return this.promptTemplates;
  }

  /** Records post-ingest SHA-256 base hashes across appliedShaByRel, workspaceFiles, and pack manifests. */
  recordAppliedHashes(updatedSha12Map = {}) {
    if (!updatedSha12Map || typeof updatedSha12Map !== "object") return;
    this.syncSessionScopeIfChanged();
    this._ensureUploadStoreMetadata(this.uploadedRegistry);
    const norm = (p) => String(p || "").trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
    let changed = false;
    for (const [rawRel, sha] of Object.entries(updatedSha12Map)) {
      const relP = norm(rawRel);
      const cleanSha = String(sha || "").trim().toLowerCase().slice(0, 12);
      if (!relP || !cleanSha) continue;
      const relLow = relP.toLowerCase();
      for (const k of Array.from(this.uploadedRegistry.appliedShaByRel.keys())) {
        if (k !== relP && norm(k).toLowerCase() === relLow) this.uploadedRegistry.appliedShaByRel.delete(k);
      }
      this.uploadedRegistry.appliedShaByRel.set(relP, cleanSha);
      for (const ev of this.uploadedRegistry.uploadEvents || []) {
        if (!ev || typeof ev !== "object") continue;
        if (ev.rel_path && norm(ev.rel_path).toLowerCase() === relLow) ev.sha256_12 = cleanSha;
        for (const mKey of Object.keys(ev.manifestFileHashes || {})) {
          if (norm(mKey).toLowerCase() === relLow) ev.manifestFileHashes[mKey] = cleanSha;
        }
        for (const item of Array.isArray(ev.manifestEntries) ? ev.manifestEntries : []) {
          if (item && norm(item.rel_path).toLowerCase() === relLow) item.sha256_12 = cleanSha;
        }
      }
      for (const wf of Array.isArray(this.workspaceFiles) ? this.workspaceFiles : []) {
        if (!wf || typeof wf !== "object") continue;
        if (wf.rel_path && norm(wf.rel_path).toLowerCase() === relLow) wf.sha256_12 = cleanSha;
        for (const mf of Array.isArray(wf.manifest_files) ? wf.manifest_files : []) {
          if (mf && norm(mf.rel_path).toLowerCase() === relLow) mf.sha256_12 = cleanSha;
        }
      }
      changed = true;
    }
    if (changed) this._persistToSessionStorage();
  }

  /** Records an isolated sprint failure log upload entry without polluting workspace rel_paths. */
  recordSprintFailureLog({
    uploadName = "",
    batchId = "batch",
    attempt = 1,
    content = "",
    logSha12 = null,
    mtime = null,
  } = {}) {
    const cleanUploadName = String(uploadName || "").trim() || PromptAttachmentInjector.formatSprintFailureLogName(batchId, attempt);
    const cleanContent = String(content ?? "");
    return this.recordUploadedFile({
      name: cleanUploadName, uploadName: cleanUploadName, rel_path: null, sha256_12: null,
      logSha12: logSha12 || FailureLogDeduplicator.computeLogSha12(cleanContent),
      content: cleanContent, bytes: GemxConfig.utf8ByteLength(cleanContent),
      mtime: mtime || Date.now() / 1000, isActualUpload: true,
      disableManifestSniff: true, allowDuplicateImmediate: true,
    });
  }

  /** Records a staged or manually uploaded file in FIFO order and persists to sessionStorage. */
  recordUploadedFile(fileMeta) {
    if (!fileMeta || !fileMeta.name) return null;
    this.syncSessionScopeIfChanged();
    this._ensureUploadStoreMetadata(this.uploadedRegistry);
    const norm = (p) => String(p || "").trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
    const unwrapSafe = (s) => String(s || "").replace(/\.(json|dot)\.txt$/i, ".$1");

    if (fileMeta.bytes === 0 && !fileMeta.content && !fileMeta.isActualUpload && fileMeta.rel_path && fileMeta.sha256_12) {
      this.recordAppliedHashes({ [fileMeta.rel_path]: fileMeta.sha256_12 });
      return null;
    }

    const content = typeof fileMeta.content === "string" ? fileMeta.content : "";
    const uploadName = String(fileMeta.uploadName || fileMeta.name).trim();
    const safeName = GeminiPageRuntime.toSafeUploadName(uploadName);
    const origSafeName = GeminiPageRuntime.toSafeUploadName(fileMeta.name);
    const wsPool = Array.isArray(fileMeta.workspaceFiles) ? fileMeta.workspaceFiles : this.workspaceFiles;

    let resolvedRel = fileMeta.rel_path ? norm(fileMeta.rel_path) : null;
    let matchedWs = null;
    if (!resolvedRel && fileMeta.sha256_12) {
      matchedWs = PromptAttachmentInjector.resolveRelPathBySha(fileMeta.name, fileMeta.sha256_12, wsPool);
      if (matchedWs) resolvedRel = norm(matchedWs.rel_path);
    }

    const rawLeafLow = unwrapSafe(String(fileMeta.name || "").trim()).toLowerCase();
    const origSafeLow = origSafeName.toLowerCase();
    const disambigTail = uploadName.includes("__") ? uploadName.replace(/__/g, "/").toLowerCase() : "";
    const cleanTail = disambigTail ? unwrapSafe(disambigTail).toLowerCase() : "";
    const matchesLeaf = (relStr) => {
      const cleanRel = norm(relStr);
      if (!cleanRel) return false;
      const relLow = cleanRel.toLowerCase();
      if (disambigTail) {
        return relLow === disambigTail || relLow.endsWith(`/${disambigTail}`) || relLow === cleanTail || relLow.endsWith(`/${cleanTail}`);
      }
      const leaf = cleanRel.split("/").pop() || "";
      const leafLow = leaf.toLowerCase();
      const leafSafe = GeminiPageRuntime.toSafeUploadName(leaf).toLowerCase();
      return leafLow === rawLeafLow || leafSafe === origSafeLow || leafSafe === safeName.toLowerCase();
    };

    if (!resolvedRel && !fileMeta.isSprintFailureLog) {
      const wsMatches = (wsPool || []).filter((w) => w && w.rel_path && matchesLeaf(w.rel_path));
      const uniqueWsRels = Array.from(new Set(wsMatches.map((w) => norm(w.rel_path)).filter(Boolean)));
      if (uniqueWsRels.length === 1) {
        resolvedRel = uniqueWsRels[0];
        matchedWs = wsMatches[0];
      } else if (uniqueWsRels.length === 0) {
        const knownRels = new Set([
          ...this.uploadedRegistry.appliedShaByRel.keys(),
          ...this.uploadedRegistry.byRelPath.keys(),
        ]);
        for (const ev of this.uploadedRegistry.uploadEvents || []) {
          if (ev?.rel_path) knownRels.add(ev.rel_path);
          for (const mk of Object.keys(ev?.manifestFileHashes || {})) knownRels.add(mk);
        }
        const knownMatches = Array.from(knownRels).map(norm).filter((r) => r && matchesLeaf(r));
        const uniqueKnown = Array.from(new Set(knownMatches));
        if (uniqueKnown.length === 1) resolvedRel = uniqueKnown[0];
      }
    }

    let manifestEntries = null;
    if (!fileMeta.disableManifestSniff) {
      if (Array.isArray(fileMeta.manifest_files) && fileMeta.manifest_files.length > 0) {
        manifestEntries = fileMeta.manifest_files.map((m) => ({ rel_path: m.rel_path, lines: m.lines || 0, bytes: m.bytes || 0, sha256_12: m.sha256_12 }));
      } else if (Array.isArray(fileMeta.manifestEntries) && fileMeta.manifestEntries.length > 0) {
        manifestEntries = fileMeta.manifestEntries.slice();
      } else if (content && content.trimStart().startsWith("# METACLAW ")) {
        const parsedEntries = HodoBridgeClient.parseBundleManifestEntries(content);
        if (parsedEntries.length > 0) manifestEntries = parsedEntries;
      } else if (matchedWs && Array.isArray(matchedWs.manifest_files)) {
        manifestEntries = matchedWs.manifest_files.map((m) => ({ rel_path: m.rel_path, lines: m.lines || 0, bytes: m.bytes || 0, sha256_12: m.sha256_12 }));
      }
    }

    const manifestFileHashes = fileMeta.disableManifestSniff
      ? null
      : fileMeta.manifestFileHashes || (manifestEntries ? Object.fromEntries(manifestEntries.map((m) => [m.rel_path, m.sha256_12])) : null);
    const sha12Val = fileMeta.sha256_12 ? String(fileMeta.sha256_12).toLowerCase() : null;
    const logSha12 = fileMeta.logSha12
      ? String(fileMeta.logSha12).toLowerCase()
      : content ? FailureLogDeduplicator.computeLogSha12(content) : sha12Val;

    const refreshRelHashMap = new Map();
    if (resolvedRel) refreshRelHashMap.set(resolvedRel.toLowerCase(), sha12Val);
    if (manifestFileHashes && typeof manifestFileHashes === "object") {
      for (const [mRel, mSha] of Object.entries(manifestFileHashes)) {
        const cleanMRel = norm(mRel);
        if (cleanMRel) refreshRelHashMap.set(cleanMRel.toLowerCase(), mSha ? String(mSha).toLowerCase() : null);
      }
    }
    if (refreshRelHashMap.size > 0) {
      for (const k of Array.from(this.uploadedRegistry.appliedShaByRel.keys())) {
        if (refreshRelHashMap.has(norm(k).toLowerCase())) this.uploadedRegistry.appliedShaByRel.delete(k);
      }
      for (const ev of this.uploadedRegistry.uploadEvents || []) {
        if (!ev || typeof ev !== "object") continue;
        if (ev.rel_path) {
          const evLow = norm(ev.rel_path).toLowerCase();
          if (refreshRelHashMap.get(evLow)) ev.sha256_12 = refreshRelHashMap.get(evLow);
        }
        for (const mKey of Object.keys(ev.manifestFileHashes || {})) {
          const mLow = norm(mKey).toLowerCase();
          if (refreshRelHashMap.get(mLow)) ev.manifestFileHashes[mKey] = refreshRelHashMap.get(mLow);
        }
        for (const item of Array.isArray(ev.manifestEntries) ? ev.manifestEntries : []) {
          const iLow = item ? norm(item.rel_path).toLowerCase() : "";
          if (iLow && refreshRelHashMap.get(iLow)) item.sha256_12 = refreshRelHashMap.get(iLow);
        }
      }
    }

    const record = {
      seq: Date.now() + Math.random(), name: fileMeta.name, uploadName, safeName, origSafeName,
      rel_path: resolvedRel, bytes: Number.isFinite(fileMeta.bytes) ? fileMeta.bytes : GemxConfig.utf8ByteLength(content),
      mtime: fileMeta.mtime || Date.now() / 1000, sha256_12: sha12Val, logSha12, manifestEntries, manifestFileHashes,
    };

    const lastEv = this.uploadedRegistry.uploadEvents[this.uploadedRegistry.uploadEvents.length - 1];
    if (
      lastEv && lastEv.uploadName === record.uploadName && lastEv.sha256_12 &&
      lastEv.sha256_12 === record.sha256_12 && Math.abs((record.mtime || 0) - (lastEv.mtime || 0)) < 1.5 &&
      !fileMeta.allowDuplicateImmediate
    ) {
      this._persistToSessionStorage();
      return lastEv;
    }

    this.uploadedRegistry.uploadEvents.push(record);
    if (resolvedRel) {
      this.uploadedRegistry.byRelPath.set(resolvedRel, record);
      this.uploadedRegistry.set(`rel:${resolvedRel.toLowerCase()}`, record);
    }
    this.uploadedRegistry.set(uploadName, record);
    this.uploadedRegistry.set(uploadName.toLowerCase(), record);
    this.uploadedRegistry.set(safeName.toLowerCase(), record);
    this._persistToSessionStorage();
    return record;
  }

  /** Reads relPath from hodo-serve, disambiguates its upload name, and stages it in composer. */
  async stageFileFromBridge(relPath, promptSnippet = "", workspaceFiles = null) {
    if (!this.bridge) {
      throw new Error("HodoBridgeClient is not configured.");
    }
    const res = await this.bridge.readWorkspaceFile(relPath);
    if (!res.ok || !res.data) {
      throw new Error(res.error || `Could not read ${relPath} from hodo bridge.`);
    }

    const fileData = res.data;
    const wsList = Array.isArray(workspaceFiles) ? workspaceFiles : this.workspaceFiles;
    const uploadName = PromptAttachmentInjector.buildDisambiguatedUploadName(
      fileData.rel_path || relPath,
      fileData.name,
      wsList
    );

    this.recordUploadedFile({
      ...fileData,
      uploadName,
      workspaceFiles: wsList,
      isActualUpload: true,
      allowDuplicateImmediate: true,
    });

    const safeUploadName = GeminiPageRuntime.toSafeUploadName(uploadName);
    const fileSpec = {
      name: uploadName,
      safeName: safeUploadName,
      content: fileData.content,
      mimeType: fileData.name.endsWith(".md") ? "text/markdown" : "text/plain",
    };

    await this.stageSpecsInComposer([fileSpec], promptSnippet);
    return fileData;
  }

  /** Fetches chat-scoped last_test_output.txt + traceback_slices and stages inline <=15 KB or deduplicated >15 KB triage prompt. */
  async stageLatestTestFailureLog(gearTag = null, dedupOpts = {}) {
    if (!this.bridge) throw new Error("HodoBridgeClient is not configured.");
    await this.refreshCanonicalPrompts();
    const prov = this._resolveBridgeProvenance(dedupOpts || {});
    const res = await this.bridge.getLastTestOutput(prov);
    if (!res.ok || !res.data || !res.data.output) {
      throw new Error(res.error || "No unit-test output log available for this chat scope.");
    }
    const meta = res.data.meta || {}, tracebackSlices = Array.isArray(res.data.traceback_slices) ? res.data.traceback_slices : [];
    const normLog = FailureLogDeduplicator.normalizeLogText(res.data.output);
    if (GemxConfig.utf8ByteLength(normLog) <= PromptAttachmentInjector.INLINE_FAILURE_LOG_MAX_BYTES) {
      const snippet = PromptAttachmentInjector.buildTestFailurePrompt(meta, gearTag, normLog, this.promptTemplates, tracebackSlices, { inlineLog: true });
      await this.stageSpecsInComposer([], snippet);
      return meta;
    }
    const logSpec = FailureLogDeduplicator.resolveFailureLogSpec({
      rawLogText: normLog, preferredName: "last_test_output.txt", sources: { injector: this, ...(dedupOpts || {}) },
    });
    if (!logSpec.deduplicated) {
      this.recordUploadedFile({
        name: "last_test_output.txt", uploadName: "last_test_output.txt",
        rel_path: res.data.rel_path || "tasks/data/last_test_output.txt",
        content: normLog, bytes: GemxConfig.utf8ByteLength(normLog),
        mtime: meta.mtime || Date.now() / 1000, sha256_12: null, logSha12: logSpec.sha12, isActualUpload: true,
      });
    }
    const snippet = PromptAttachmentInjector.buildTestFailurePrompt(
      meta, gearTag, normLog, this.promptTemplates, tracebackSlices,
      { inlineLog: false, attachedLogName: logSpec.fileName, deduplicatedLog: logSpec.deduplicated }
    );
    await this.stageSpecsInComposer(logSpec.fileSpecs, snippet);
    return meta;
  }

  /** Stages a [HIGH] Track B bug-triage prompt (inlining <=15 KB logs or deduplicating >15 KB attachments). */
  async stageBugTriageInComposer(opts = {}) {
    const symptomSummary = String(opts.symptomSummary || ""), gearTag = opts.gearTag || "[HIGH]";
    await this.refreshCanonicalPrompts();
    if (this.bridge && typeof this.bridge.getLastTestOutput === "function") {
      try {
        const res = await this.bridge.getLastTestOutput(this._resolveBridgeProvenance(opts));
        if (res && res.ok && res.data && res.data.output && res.data.meta && res.data.meta.ok === false) {
          const meta = res.data.meta, tracebackSlices = Array.isArray(res.data.traceback_slices) ? res.data.traceback_slices : [];
          const normLog = FailureLogDeduplicator.normalizeLogText(res.data.output);
          if (GemxConfig.utf8ByteLength(normLog) <= PromptAttachmentInjector.INLINE_FAILURE_LOG_MAX_BYTES) {
            const prompt = PromptAttachmentInjector.buildScientificTriagePrompt({
              symptomSummary, testMeta: meta, logText: normLog, tracebackSlices, forceTrack: "B", gearTag,
              hasAttachedLog: false, inlineLog: true, customTemplates: this.promptTemplates,
            });
            await this.stageSpecsInComposer([], prompt);
            return { attachedLog: false, inlinedLog: true, deduplicatedLog: false, logFileName: null, track: "B", meta, tracebackSliceCount: tracebackSlices.length };
          }
          const logSpec = FailureLogDeduplicator.resolveFailureLogSpec({
            rawLogText: normLog, preferredName: "last_test_output.txt",
            sources: { injector: this, turns: opts.turns || null, kvLedger: opts.kvLedger || null, doc: opts.doc || null },
          });
          if (!logSpec.deduplicated) {
            this.recordUploadedFile({
              name: "last_test_output.txt", uploadName: "last_test_output.txt",
              rel_path: res.data.rel_path || "tasks/data/last_test_output.txt",
              content: normLog, bytes: GemxConfig.utf8ByteLength(normLog),
              mtime: meta.mtime || Date.now() / 1000, sha256_12: null, logSha12: logSpec.sha12, isActualUpload: true,
            });
          }
          const prompt = PromptAttachmentInjector.buildScientificTriagePrompt({
            symptomSummary, testMeta: meta, logText: normLog, tracebackSlices, forceTrack: "B", gearTag,
            hasAttachedLog: true, inlineLog: false, attachedLogName: logSpec.fileName, deduplicatedLog: logSpec.deduplicated, customTemplates: this.promptTemplates,
          });
          await this.stageSpecsInComposer(logSpec.fileSpecs, prompt);
          return { attachedLog: !logSpec.deduplicated, inlinedLog: false, deduplicatedLog: logSpec.deduplicated, logFileName: logSpec.fileName, track: "B", meta, tracebackSliceCount: tracebackSlices.length };
        }
      } catch (_) {}
    }
    const prompt = PromptAttachmentInjector.buildScientificTriagePrompt({
      symptomSummary, forceTrack: "B", gearTag, hasAttachedLog: false, customTemplates: this.promptTemplates,
    });
    await this.stageRetryPromptInComposer(prompt);
    return { attachedLog: false, inlinedLog: false, deduplicatedLog: false, logFileName: null, track: "B", meta: null, tracebackSliceCount: 0 };
  }

  /** Pre-fills or appends promptText unsent in Gemini's Quill composer via MV3 relay or MAIN runtime. */
  async stageRetryPromptInComposer(promptText = "", opts = {}) {
    const cleanText = String(promptText || "").trim();
    if (!cleanText) throw new Error("Retry prompt text is empty.");
    const replaceDraft = Boolean(opts?.replaceDraft), expectedExistingPrompt = String(opts?.expectedExistingPrompt || "");
    if (typeof this.runtimeMessenger === "function") {
      const resp = await this.runtimeMessenger({
        type: GemxConfig.MSG.INJECT_PROMPT_IN_TAB, promptText: cleanText,
        ...(replaceDraft ? { replaceDraft: true } : {}), ...(expectedExistingPrompt ? { expectedExistingPrompt } : {}),
      });
      const fo = InteractivePickerFailOpenPolicy.normalizeRelayOrInjectorOutcome(resp, { ...opts, prompt: cleanText });
      if (resp?.ok) return fo.failOpen ? { ...resp, failOpenUnverified: true, pickerWarning: fo.warning, warning: resp.warning || fo.warning } : resp;
      if (fo.failOpen) return { ...resp, ok: true, failOpenUnverified: true, pickerWarning: fo.warning, warning: fo.warning };
      throw new Error((resp && resp.error) || "Failed to pre-fill retry prompt in Gemini tab.");
    }
    const rt = globalThis.window && globalThis.window.__WMC_GEMINI_RUNTIME__;
    if (rt && typeof rt.injectPromptPreFillOnly === "function") { await rt.injectPromptPreFillOnly(cleanText, { replaceDraft, expectedExistingPrompt }); return { ok: true }; }
    throw new Error("Neither extension runtime relay nor __WMC_GEMINI_RUNTIME__ is available.");
  }

  /** Uploads fileSpecs and non-destructively appends promptSnippet unsent into Gemini's composer. */
  async stageSpecsInComposer(fileSpecs = [], promptSnippet = "", opts = {}) {
    this.syncSessionScopeIfChanged();
    if (Array.isArray(fileSpecs) && fileSpecs.length > 0) FailureLogDeduplicator.recordComposerStagedSpecs(this, fileSpecs, this.pathScopeGetter());
    const replaceDraft = Boolean(opts?.replaceDraft), expectedExistingPrompt = String(opts?.expectedExistingPrompt || "");
    const cleanSnippet = String(promptSnippet || ""), wantSend = opts?.shouldSend === true;
    if (typeof this.runtimeMessenger === "function") {
      const payload = wantSend
        ? { type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, fileSpecs, prompt: cleanSnippet, gear: opts?.gear || GemxConfig.parsePromptGearTag(cleanSnippet), shouldSend: true, ...(opts?.isSprintTurn ? { isSprintTurn: true } : {}), ...(opts?.model ? { model: opts.model } : {}), ...(opts?.allowFamilySwitch ? { allowFamilySwitch: true } : {}), ...(replaceDraft ? { replaceDraft: true } : {}), ...(expectedExistingPrompt ? { expectedExistingPrompt } : {}) }
        : { type: GemxConfig.MSG.STAGE_FILES_IN_TAB, fileSpecs, promptSnippet: cleanSnippet, ...(replaceDraft ? { replaceDraft: true } : {}), ...(expectedExistingPrompt ? { expectedExistingPrompt } : {}) };
      const resp = await this.runtimeMessenger(payload);
      const fo = InteractivePickerFailOpenPolicy.normalizeRelayOrInjectorOutcome(resp, { ...opts, prompt: cleanSnippet });
      if (resp?.ok) return fo.failOpen ? { ...resp, failOpenUnverified: true, pickerWarning: fo.warning, warning: resp.warning || fo.warning } : resp;
      if (fo.failOpen) return { ...resp, ok: true, staged: Boolean(resp?.staged ?? true), sent: Boolean(resp?.sent ?? wantSend), failOpenUnverified: true, pickerWarning: fo.warning, warning: fo.warning };
      throw new Error((resp && resp.error) || "Failed to stage attachment in Gemini tab.");
    }
    const rt = globalThis.window && globalThis.window.__WMC_GEMINI_RUNTIME__;
    if (rt && typeof rt.attachAndPopulateOrSendInMainWorld === "function") {
      const res = await rt.attachAndPopulateOrSendInMainWorld({ fileSpecs: Array.isArray(fileSpecs) ? fileSpecs : [], prompt: cleanSnippet, shouldSend: wantSend, replaceDraft, expectedExistingPrompt });
      if (!res || !res.ok) throw new Error((res && res.error) || "Failed to stage attachment in Gemini tab.");
      return res;
    }
    if (rt && (typeof rt.attachOrStageFiles === "function" || typeof rt.injectPromptPreFillOnly === "function")) {
      if (cleanSnippet && typeof rt.injectPromptPreFillOnly === "function") await rt.injectPromptPreFillOnly(cleanSnippet, { replaceDraft, expectedExistingPrompt });
      if (Array.isArray(fileSpecs) && fileSpecs.length > 0 && typeof rt.attachOrStageFiles === "function") await rt.attachOrStageFiles(fileSpecs, { waitForUploadComplete: true, preservePromptText: cleanSnippet });
      return { ok: true };
    }
    throw new Error("Neither extension runtime relay nor __WMC_GEMINI_RUNTIME__ is available.");
  }
}
