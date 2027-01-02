/**
 * State model, [FILE:...]-before-[ATTACH] coordinator, and new/current-tab
 * workflow relay for Mode B [ATTACH] directives in gemx.
 */

import { AttachSubCardHelper } from "./AttachSubCardHelper.js";
import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { ChatAliasHelper } from "./ChatAliasHelper.js";
import { GemxConfig } from "./GemxConfig.js";
import { KvGuardAutoArm } from "./KvGuardAutoArm.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";
import { SprintDuplicateLaunchGuard } from "./SprintDuplicateLaunchGuard.js";
import { SprintIdLock } from "./SprintIdLock.js";
import { SprintPackPruner } from "./SprintPackPruner.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";
import { SprintArchetypeHelper } from "./SprintArchetypeHelper.js";

const STORAGE_KEY_EXEC_PREFIX = "wmcGemxAutoAttachDone_v1::";
/** Coordinates Mode B [ATTACH] cards, companion file ingests, and new/current-tab staging. */
export class AttachCardController {
  static DEFAULT_PACK_NAME = GemxConfig.DEFAULT_PACK_NAME;
  static MAX_DEFAULT_PACK_NAME_CHARS = 20;
  static OVERRIDE_LIMIT_LABEL = "Open Anyway (Override Limit)";

  static _resolvePackName(rawPackName = "", fallbackSeed = "", directive = null) {
    const rawStr = rawPackName !== undefined && rawPackName !== null ? String(rawPackName).trim() : "";
    const explicit = rawStr && rawStr !== AttachCardController.DEFAULT_PACK_NAME ? rawStr : "";
    const rawSeed = (directive?.sprint_seed && typeof directive.sprint_seed === "object" && directive.sprint_seed) ||
      (directive?.sprintSeed && typeof directive.sprintSeed === "object" && directive.sprintSeed) || null;
    const sprintId = String(rawSeed?.sprint_id || directive?.sprint_id || "").trim();
    const batchId = String(rawSeed?.batch_id || directive?.batch_id || "").trim();
    if (!explicit && sprintId) return SprintPlanReducer.formatSprintPackName(sprintId, batchId, { maxChars: AttachCardController.MAX_DEFAULT_PACK_NAME_CHARS });
    return GemxConfig.formatShortPackName(explicit || rawStr || fallbackSeed, AttachCardController.DEFAULT_PACK_NAME, AttachCardController.MAX_DEFAULT_PACK_NAME_CHARS);
  }

  /** Initialize bridge, injector, relays, FIFO new-tab state, and history. */
  constructor(opts = {}) {
    Object.assign(this, {
      bridge: opts.bridge || null, injector: opts.injector || null, windowBoundsCtrl: opts.windowBoundsCtrl || null,
      sprintController: opts.sprintController || null, runtimeMessenger: opts.runtimeMessenger || null,
      appliedBlockIds: opts.appliedBlockIds instanceof Set ? opts.appliedBlockIds : null,
      sessionStore: opts.sessionStore !== undefined ? opts.sessionStore : globalThis.sessionStorage,
      pathScope: String(opts.pathScope || (globalThis.location && globalThis.location.pathname) || "/app"),
      maxAutoAttachChain: Number(opts.maxAutoAttachChain) || GemxConfig.UI.MAX_AUTO_ATTACH_CHAIN,
      chainCount: Math.max(0, Number(opts.initialChainCount) || 0),
      newTabAntiBurstMs: opts.newTabAntiBurstMs !== undefined ? Math.max(0, Number(opts.newTabAntiBurstMs) || 0) : null,
      nowFn: typeof opts.nowFn === "function" ? BinaryMediaSpecHydrator.bindHostCallable(opts.nowFn, globalThis) : () => Date.now(),
      sleepFn: typeof opts.sleepFn === "function" ? BinaryMediaSpecHydrator.bindHostCallable(opts.sleepFn, globalThis) : null,
    });
    this._pendingNewAttachCount = 0; this._lastNewSpawnAt = 0;
    this._claimedNewTabIds = new Map(); this.cardStates = new Map(); this.autoEvaluatedIds = this._loadAutoEvaluatedSet();
  }

  _storageKey() {
    return STORAGE_KEY_EXEC_PREFIX + this.pathScope;
  }

  _loadAutoEvaluatedSet() {
    const set = new Set();
    if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return set;
    try {
      let raw = this.sessionStore.getItem(this._storageKey());
      const mRoot = !raw ? this.pathScope.match(/^((?:\/u\/\d+)?\/app)\/[^/]+/) : null;
      if (mRoot) {
        const orphanKey = STORAGE_KEY_EXEC_PREFIX + mRoot[1];
        const orphanRaw = this.sessionStore.getItem(orphanKey);
        if (orphanRaw) {
          raw = orphanRaw;
          this.sessionStore.setItem?.(this._storageKey(), orphanRaw);
          this.sessionStore.removeItem?.(orphanKey);
        }
      }
      const arr = raw ? JSON.parse(raw) : null;
      if (Array.isArray(arr)) {
        for (const id of arr) set.add(AttachSubCardHelper.resolveCardKey(String(id)));
      }
    } catch (_) {}
    return set;
  }

  _persistAutoEvaluatedSet() {
    if (!this.sessionStore || typeof this.sessionStore.setItem !== "function") return;
    try {
      const arr = Array.from(this.autoEvaluatedIds).slice(-64);
      this.sessionStore.setItem(this._storageKey(), JSON.stringify(arr));
    } catch (_) {}
  }

  /** Migrate /app -> /app/<id> evaluated IDs or reload on chat switch. */
  syncPathScope(nextScope) {
    const cleanNext = String(nextScope || "").trim() || "/app";
    if (cleanNext === this.pathScope) return false;
    const prevScope = this.pathScope, normPrev = prevScope.replace(/\/+$/, "") || "/app";
    this.pathScope = cleanNext;
    if (/^(?:\/u\/\d+)?\/app$/.test(normPrev) && cleanNext.startsWith(normPrev + "/")) {
      for (const id of this._loadAutoEvaluatedSet()) this.autoEvaluatedIds.add(id);
      this._persistAutoEvaluatedSet();
      try {
        this.sessionStore?.removeItem?.(STORAGE_KEY_EXEC_PREFIX + prevScope);
        this.sessionStore?.removeItem?.(STORAGE_KEY_EXEC_PREFIX + normPrev);
      } catch (_) {}
      return true;
    }
    this.cardStates.clear();
    this.autoEvaluatedIds = this._loadAutoEvaluatedSet();
    return true;
  }

  /** Return true when block or sub-card key was already auto-evaluated. */
  hasAutoEvaluated(blockOrId, attachIndex = undefined) {
    return this.autoEvaluatedIds.has(AttachSubCardHelper.resolveCardKey(blockOrId, attachIndex));
  }

  /** Record block or sub-card key as evaluated in bounded sessionStorage. */
  markEvaluated(blockOrId, attachIndex = undefined) {
    this.autoEvaluatedIds.add(AttachSubCardHelper.resolveCardKey(blockOrId, attachIndex));
    this._persistAutoEvaluatedSet();
  }

  /** Sets the consecutive auto-attach chain count seeded from a parent handoff tab. */
  setChainCount(count) {
    this.chainCount = Math.max(0, Math.floor(Number(count) || 0));
  }

  /** Resets the consecutive auto-attach chain counter back to zero on manual user turns. */
  resetChainCount() {
    this.chainCount = 0;
  }

  /** Format a compact companion mutation count hint for an [ATTACH] card. */
  static formatCompanionSummary(infoOrState = null) {
    return AttachSubCardHelper.formatCompanionSummary(infoOrState);
  }

  /** Parse and validate Mode B [ATTACH] JSON payload(s) and companion counts. */
  static parseBlockAttachInfo(block) {
    return AttachSubCardHelper.parseBlockAttachInfo(block);
  }

  /** Formats the primary action button label for new, current, or alias targets. */
  static formatPrimaryButtonLabel(target = "new", shouldSend = false) {
    if (ChatAliasHelper.isAliasTarget(target)) return ChatAliasHelper.formatPrimaryButtonLabel(target, shouldSend);
    const isNew = String(target || "new").toLowerCase() === "new";
    return shouldSend ? (isNew ? "🚀 Open New Chat & Auto-Send" : "🚀 Attach & Send Here") : (isNew ? "🚀 Open New Chat & Stage" : "📎 Attach & Stage Here");
  }

  static _resolveDiscoverySeedRouting(directive = {}, rawSeed = {}, effectivePrompt = "", effectiveGear = "") {
    const isDataOnly = Boolean(rawSeed.data_only || rawSeed.dataOnly || directive.data_only || directive.dataOnly);
    const rawKind = String(rawSeed.kind || directive.kind || (isDataOnly ? "corpus" : "impl")).trim().toLowerCase() || "impl";
    const explicitTier = ModelTierExecutionHelper.normalizeTier(rawSeed.tier || directive.tier || "");
    const explicitModel = String(rawSeed.model || directive.model || "").trim();
    const explicitFam = ModelTierExecutionHelper.extractModelFamily(explicitModel);
    const normGear = (val) => { const up = String(val || "").trim().toUpperCase(); return ["XHIGH", "HIGH", "MED", "LOW"].includes(up) ? up : ""; };
    const promptGear = GemxConfig.GEAR_PREFIX_RE.test(effectivePrompt) ? normGear(GemxConfig.parsePromptGearTag(effectivePrompt)) : "";
    const explicitGear = normGear(rawSeed.gear) || normGear(effectiveGear) || normGear(directive.gear) || promptGear;
    const isFrontier = explicitTier === GemxConfig.MODEL_TIERS.FRONTIER || explicitGear === "XHIGH";
    if (isFrontier || explicitFam === "carbon") {
      const gear = ["HIGH", "MED", "LOW"].includes(explicitGear) ? explicitGear : "HIGH";
      const seedPrompt = GemxConfig.GEAR_PREFIX_RE.test(effectivePrompt) ? ModelTierExecutionHelper.applyGearTagToPrompt(effectivePrompt, gear) : effectivePrompt;
      return { tier: isFrontier ? GemxConfig.MODEL_TIERS.FRONTIER : (explicitTier || ModelTierExecutionHelper.RECON_ROUTING.tier), model: "4 Carbon", gear, ...(isFrontier ? {} : { baselineModel: ModelTierExecutionHelper.RECON_ROUTING.baselineModel }), seedPrompt };
    }
    const routed = ModelTierExecutionHelper.resolveBatchRouting({ tier: explicitTier, model: explicitModel, gear: explicitGear, kind: rawKind, role: "recon" });
    const gear = ["HIGH", "MED", "LOW"].includes(routed.gear) ? routed.gear : "HIGH";
    const seedPrompt = GemxConfig.GEAR_PREFIX_RE.test(effectivePrompt) ? ModelTierExecutionHelper.applyGearTagToPrompt(effectivePrompt, gear) : effectivePrompt;
    return { tier: routed.tier, model: routed.model, gear, baselineModel: routed.baselineModel || ModelTierExecutionHelper.RECON_ROUTING.baselineModel, seedPrompt };
  }

  /** Build a validated Stage-0 seedDiscoveryState for [ATTACH] handoffs. */
  static buildDiscoverySeedState(directive = {}, effectivePrompt = "", effectiveGear = "") {
    const rawSeed = (directive.sprint_seed && typeof directive.sprint_seed === "object" && directive.sprint_seed) ||
      (directive.sprintSeed && typeof directive.sprintSeed === "object" && directive.sprintSeed) || {};
    const normRel = (rawPath) => {
      const clean = String(rawPath || "").trim().replace(/^(?:\.\/)+/, "");
      return !clean || clean.startsWith("/") || clean.startsWith("~") || clean.includes("\\") || clean.includes("..") ? "" : clean;
    };
    const files = Array.isArray(directive.files) ? directive.files : [];
    const inferredProjects = [], safeContextFiles = [];
    for (const rawTok of files) {
      const tok = String(rawTok || "").trim(), mBundle = tok.match(/^@(?:bundle_all|bundle|data):([A-Za-z0-9_-]+)$/i);
      if (mBundle) {
        if (!inferredProjects.includes(mBundle[1])) inferredProjects.push(mBundle[1]);
        continue;
      }
      const norm = normRel(tok);
      if (!norm) continue;
      if (!safeContextFiles.includes(norm)) safeContextFiles.push(norm);
      const seg = norm.includes("/") ? norm.split("/")[0] : "";
      if (seg && seg !== "config" && !inferredProjects.includes(seg)) inferredProjects.push(seg);
    }
    const cleanObjective = String(rawSeed.objective || rawSeed.prompt || directive.objective || "").trim() ||
      GemxConfig.stripLeadingGearTag(effectivePrompt) || "Inspect workspace context and emit a Turn-0 [SPRINT] manifest.";
    const seedRoute = AttachCardController._resolveDiscoverySeedRouting(directive, rawSeed, effectivePrompt, effectiveGear);
    const autonomyMode = String(rawSeed.autonomy_mode || directive.autonomy_mode || "yolo").trim().toLowerCase() === "manual" ? "manual" : "yolo";
    const rawMaxTurns = Number.isInteger(rawSeed.max_discovery_turns) ? rawSeed.max_discovery_turns
      : (Number.isInteger(directive.max_discovery_turns) ? directive.max_discovery_turns : GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS);
    const maxDiscoveryTurns = Math.min(GemxConfig.SPRINT.MAX_DISCOVERY_TURNS_CAP, Math.max(0, rawMaxTurns));
    const rawProjects = (Array.isArray(rawSeed.target_projects) && rawSeed.target_projects.length > 0 && rawSeed.target_projects) ||
      (Array.isArray(directive.target_projects) && directive.target_projects.length > 0 && directive.target_projects) || null;
    const rawCtxFiles = (Array.isArray(rawSeed.context_files) && rawSeed.context_files.length > 0 && rawSeed.context_files) ||
      (Array.isArray(directive.context_files) && directive.context_files.length > 0 && directive.context_files) || null;
    const rawActions = (Array.isArray(rawSeed.manual_actions) && rawSeed.manual_actions.length > 0 && rawSeed.manual_actions) ||
      (Array.isArray(directive.manual_actions) ? directive.manual_actions : []);
    const displayName = String(rawSeed.name || directive.name || rawSeed.title || directive.title || "Zero-Touch Attached Sprint Discovery").trim();
    const seedManifest = {
      sprint_id: String(rawSeed.sprint_id || directive.sprint_id || "").trim() || "attach-seed-" + GemxConfig.fnv1aHex(cleanObjective || files.join(",")),
      name: displayName, title: String(rawSeed.title || directive.title || displayName).trim(),
      data_only: Boolean(rawSeed.data_only || rawSeed.dataOnly || directive.data_only || directive.dataOnly),
      target_projects: rawProjects ? rawProjects.map((p) => String(p).trim()).filter(Boolean) : (inferredProjects.length > 0 ? inferredProjects : ["tasks"]),
      tier: seedRoute.tier, model: seedRoute.model, gear: seedRoute.gear,
      autonomy_mode: autonomyMode, max_discovery_turns: maxDiscoveryTurns,
      context_files: rawCtxFiles ? rawCtxFiles.map(normRel).filter(Boolean) : safeContextFiles,
      manual_actions: rawActions, objective: cleanObjective,
    };
    const enriched = SprintArchetypeHelper.enrichDiscoverySeedState(
      {
        seedManifest, tier: seedRoute.tier, model: seedRoute.model, gear: seedRoute.gear, ...(seedRoute.baselineModel ? { baselineModel: seedRoute.baselineModel } : {}),
        autonomyMode, yoloAutoStart: autonomyMode === "yolo", handoffPrompt: seedRoute.seedPrompt, seedPrompt: seedRoute.seedPrompt,
      },
      directive
    );
    if (enriched && typeof enriched === "object") {
      enriched.tier = enriched.tier || seedRoute.tier;
      enriched.model = enriched.model || seedRoute.model;
      if (seedRoute.baselineModel && !enriched.baselineModel) enriched.baselineModel = seedRoute.baselineModel;
      if (enriched.seedManifest && typeof enriched.seedManifest === "object") {
        enriched.seedManifest.tier = enriched.seedManifest.tier || seedRoute.tier;
        enriched.seedManifest.model = enriched.seedManifest.model || seedRoute.model;
      }
    }
    return SprintIdLock.applyToSeedState(enriched, directive);
  }

  /** Lint new-chat [ATTACH] prompts for back-references, AGENTS.md, and MVIP discovery seeds. */
  static evaluateContextSelfContainment(directive = {}, promptText = undefined) {
    const dir = directive && typeof directive === "object" ? directive : {};
    const target = String(dir.target || "new").trim().toLowerCase();
    const effectivePrompt = promptText !== undefined && promptText !== null ? String(promptText) : String(dir.prompt || "");
    const warnings = [];
    if (target !== "new") return { ok: true, warnings };
    const backrefMatch = effectivePrompt.match(/\b(?:as we discussed|earlier in this chat|from our previous turn|the bug above|see above)\b/i);
    if (backrefMatch) {
      warnings.push(
        "New-chat prompt contains dangling back-reference ('" +
          backrefMatch[0] +
          "') invisible to fresh tab."
      );
    }
    const files = Array.isArray(dir.files) ? dir.files : [];
    const hasAnchor = files.some((rawItem) => {
      const tok = String(rawItem || "").trim();
      return tok.replace(/^(?:\.\/)+/, "") === "AGENTS.md" || /^@bundle(?:_all)?(?::|$)/i.test(tok);
    });
    if (!hasAnchor) warnings.push("New-chat [ATTACH] omits AGENTS.md and any @bundle shorthand.");
    warnings.push(...AttachSubCardHelper._lintMvipDiscoveryFiles(dir));
    return { ok: warnings.length === 0, warnings };
  }

  _applySelfContainmentLint(state, baseCompanionSummary = "") {
    const lint = AttachCardController.evaluateContextSelfContainment({ ...state.directive, target: state.draftTarget }, state.draftPrompt);
    state.selfContainment = lint;
    state.selfContainmentWarnings = lint.warnings;
    const warnHint = lint.warnings.length > 0 ? "⚠️ " + lint.warnings.join(" · ") : "";
    state.companionSummary = warnHint && baseCompanionSummary ? baseCompanionSummary + " · " + warnHint : warnHint || baseCompanionSummary;
    if (state.valid && state.status === "IDLE") {
      state.badgeText = state.companionSummary;
      state.badgeTone = lint.warnings.length > 0 ? "warn" : "info";
    }
  }

  _isBlockAlreadyApplied(block, explicitSet = null) {
    const activeSet = explicitSet instanceof Set ? explicitSet : this.appliedBlockIds;
    if (!(activeSet instanceof Set) || !block) return false;
    const rootId = AttachSubCardHelper.resolveRootBlockId(block);
    const bid = block.blockId ? AttachSubCardHelper.splitSubCardKey(block.blockId).baseBlockId : "";
    return Boolean((rootId && activeSet.has(rootId)) || (bid && activeSet.has(bid)));
  }

  _recordBlockApplied(block, explicitSet = null) {
    const rootId = AttachSubCardHelper.resolveRootBlockId(block);
    const bid = block?.blockId ? AttachSubCardHelper.splitSubCardKey(block.blockId).baseBlockId : "";
    if (rootId) this.markCompanionIngested(rootId);
    if (bid && bid !== rootId) this.markCompanionIngested(bid);
    for (const setObj of [explicitSet, this.appliedBlockIds]) {
      if (!(setObj instanceof Set)) continue;
      if (rootId) setObj.add(rootId);
      if (bid) setObj.add(bid);
    }
  }

  /** Return or initialize mutable UI card state keyed by blockId::attachIndex. */
  ensureCardState(block) {
    const cardKey = AttachSubCardHelper.resolveCardKey(block);
    const rootId = AttachSubCardHelper.resolveRootBlockId(block) || String(block?.blockId || "");
    const info = AttachCardController.parseBlockAttachInfo(block);
    const alreadyApplied = this._isBlockAlreadyApplied(block);
    const existing = this.cardStates.get(cardKey);
    if (existing) {
      Object.assign(existing, {
        hasCompanionMutations: info.hasCompanionMutations, companionFileCount: info.companionFileCount,
        companionPatchCount: info.companionPatchCount, companionOtherCount: info.companionOtherCount,
        companionMutationCount: info.companionMutationCount, _baseCompanionSummary: info.companionSummary,
        ...(alreadyApplied ? { companionIngested: true } : {}),
      });
      this._applySelfContainmentLint(existing, info.companionSummary);
      return existing;
    }
    const rawPayloadText = info.rawPayload || block?.rawAttachPayload || block?.rawText || "";
    const hadExplicitPackKey = /"pack_name"\s*:/.test(rawPayloadText);
    const dir = info.directive
      ? { ...info.directive, pack_name: AttachCardController._resolvePackName(hadExplicitPackKey ? info.directive.pack_name : "", "", info.directive) }
      : { target: "new", mode: "auto", pack_name: AttachCardController._resolvePackName(""), gear: "NONE", auto_send: false, files: [], prompt: "" };
    const attachIndex = AttachSubCardHelper.normalizeAttachIndex(block?.attachIndex, info.attachIndex);
    const state = {
      subCardKey: cardKey, attachIndex, blockId: block?.blockId || rootId, parentBlockId: rootId,
      turnNumber: block?.turnNumber || 1, valid: info.ok, parseError: info.error, directive: dir,
      draftTarget: dir.target, draftGear: dir.gear, draftPrompt: dir.prompt, draftAutoSend: Boolean(dir.auto_send),
      draftWarmUp: Boolean(dir.warmup_turn1 || dir.warmupTurn1 || dir.warm_up || dir.warmUp),
      hasCompanionMutations: info.hasCompanionMutations, companionFileCount: info.companionFileCount,
      companionPatchCount: info.companionPatchCount, companionOtherCount: info.companionOtherCount,
      companionMutationCount: info.companionMutationCount, _baseCompanionSummary: info.companionSummary,
      companionSummary: info.companionSummary, selfContainment: { ok: true, warnings: [] }, selfContainmentWarnings: [],
      companionIngested: alreadyApplied, rateLimited: false, rateLimitCooldownMs: 0, humanOverrideAvailable: false,
      lastShouldSend: false, lastOpenRightWindow: false, lastSpawnMode: "", lastWindowBounds: null,
      overrideActionLabel: "", retryWithHumanOverride: null, statusCode: "",
      busy: false, status: info.ok ? "IDLE" : "ERROR",
      badgeText: info.ok ? info.companionSummary : "⚠️ " + info.error, badgeTone: info.ok ? "info" : "err",
    };
    SprintDuplicateLaunchGuard.clearAttachGuardState(state);
    this._applySelfContainmentLint(state, info.companionSummary);
    this.cardStates.set(cardKey, state);
    return state;
  }

  /** Update user-edited target tab mode ('new', 'current', or 'alias:<slug>') on card state. */
  setDraftTarget(blockOrKey, target) {
    const st = AttachSubCardHelper.lookupCardState(this.cardStates, blockOrKey);
    if (!st) return;
    const v = ChatAliasHelper.validateAttachTarget(target, ["new", "current"]);
    st.draftTarget = v.ok ? v.target : (String(target || "new").toLowerCase() === "current" ? "current" : "new");
    this._applySelfContainmentLint(st, st._baseCompanionSummary || "");
  }

  /** Update user-edited thinking gear ('HIGH', 'MED', 'LOW', or 'NONE'). */
  setDraftGear(blockOrKey, gear) {
    const st = AttachSubCardHelper.lookupCardState(this.cardStates, blockOrKey);
    if (!st) return;
    const up = String(gear || "NONE").trim().toUpperCase();
    if (["HIGH", "MED", "LOW", "NONE"].includes(up)) st.draftGear = up;
  }

  /** Update user-edited outgoing prompt draft text on card state. */
  setDraftPrompt(blockOrKey, promptText) {
    const st = AttachSubCardHelper.lookupCardState(this.cardStates, blockOrKey);
    if (!st) return;
    st.draftPrompt = String(promptText ?? "");
    this._applySelfContainmentLint(st, st._baseCompanionSummary || "");
  }

  /** Update inline Auto-send checkbox boolean on card state. */
  setDraftAutoSend(blockOrKey, autoSend) {
    const st = AttachSubCardHelper.lookupCardState(this.cardStates, blockOrKey);
    if (st) st.draftAutoSend = SprintArchetypeHelper.isDesignBlockedForYolo(st.directive) ? false : Boolean(autoSend);
    return st || null;
  }

  _setDraftWarmUp(blockOrKey, warmUp) {
    return AttachSubCardHelper._setDraftWarmUp(this.cardStates, blockOrKey, warmUp);
  }

  /** Mark companion [FILE:...] mutations on root block and sibling sub-cards applied. */
  markCompanionIngested(blockOrId) {
    const rootId = AttachSubCardHelper.resolveRootBlockId(blockOrId);
    const exactKey = AttachSubCardHelper.resolveCardKey(blockOrId);
    for (const [k, st] of this.cardStates.entries()) {
      if (k === exactKey || st.blockId === rootId || st.parentBlockId === rootId) {
        st.companionIngested = true;
      }
    }
  }

  /** Return true when sub-card qualifies for automatic [ATTACH] stage/send. */
  shouldAutoEvaluateBlock(turn, block, isLastTurn, bridgeOnline, compactedDetected, autoAttachMode = "off") {
    if (GemxConfig.normalizeAutoAttachMode(autoAttachMode) === "off") return false;
    if (!isLastTurn || !turn || turn.isStreaming || !bridgeOnline || compactedDetected) return false;
    if (turn.failureVerdict?.isFailed || !block?.hasAttachBlock || block.allTagsClosed === false) return false;
    if (block.hasIncompletePart || this.hasAutoEvaluated(block)) return false;
    return Boolean(this.ensureCardState(block)?.valid);
  }

  async _ingestCompanionIfNeeded(block, state, opts = {}) {
    if (!state.hasCompanionMutations || state.companionIngested) return { ok: true };
    if (this._isBlockAlreadyApplied(block, opts.appliedBlockIds)) {
      this._recordBlockApplied(block, opts.appliedBlockIds);
      return { ok: true, skippedAlreadyApplied: true };
    }
    if (!this.bridge || typeof this.bridge.ingestCapture !== "function") {
      return { ok: false, error: "hodo bridge unavailable to apply companion [FILE:...] block." };
    }
    if (!this._companionIngestInFlight) this._companionIngestInFlight = new Map();
    const rootId = AttachSubCardHelper.resolveRootBlockId(block);
    if (rootId && this._companionIngestInFlight.has(rootId)) {
      return await this._companionIngestInFlight.get(rootId);
    }
    const runIngest = async () => {
      state.status = "INGESTING"; state.badgeTone = "info";
      state.badgeText = "Applying companion [FILE:...] via hodo…";
      const fiveTicks = "\x60".repeat(5);
      const wrapped = fiveTicks + "text\n" + String(block.rawText || "").trim() + "\n" + fiveTicks + "\n";
      const runTests = block.shouldRunTests !== undefined ? Boolean(block.shouldRunTests) : GemxConfig.shouldRunTestsForCapture(block);
      const ingRes = await this.bridge.ingestCapture(wrapped, {
        sourceLabel: "gemx-attach-turn-" + (block.turnNumber || 1), baseHashes: opts.baseHashes || null,
        forceOverwrite: Boolean(opts.forceOverwrite), allowHighRisk: Boolean(opts.allowHighRisk), runTests,
      });
      if (ingRes.status === 409 && ingRes.data?.conflict) {
        state.status = "CONFLICT"; state.badgeTone = "err";
        state.badgeText = ingRes.data.error || "Disk conflict on companion [FILE:...]!";
        return { ok: false, conflict: true, ingestResult: ingRes };
      }
      if (ingRes.status === 422 && ingRes.data?.high_risk_blocked) {
        state.status = "HIGH_RISK"; state.badgeTone = "err";
        state.badgeText = ingRes.data.error || "Security gate paused companion [FILE:...] — approve on Mode B bar first.";
        return { ok: false, highRiskBlocked: true, ingestResult: ingRes };
      }
      if (!ingRes.ok || !ingRes.data) {
        state.status = "ERROR"; state.badgeTone = "err";
        state.badgeText = "Ingest error: " + (ingRes.error || "rejected");
        return { ok: false, ingestResult: ingRes };
      }
      if (ingRes.data.updated_sha12) this.injector?.recordAppliedHashes?.(ingRes.data.updated_sha12);
      this._recordBlockApplied(block, opts.appliedBlockIds);
      if (opts.haltOnTestFailure && ingRes.data.test_result?.ran && !ingRes.data.test_result.ok) {
        state.status = "ERROR"; state.badgeTone = "err";
        state.badgeText = "❌ Companion unit tests failed — halted [ATTACH] handoff.";
        return { ok: false, testFailed: true, ingestResult: ingRes };
      }
      opts.onCompanionIngested?.(ingRes.data);
      return { ok: true, ingestResult: ingRes };
    };
    const promise = runIngest();
    if (rootId) this._companionIngestInFlight.set(rootId, promise);
    try { return await promise; }
    finally { if (rootId) this._companionIngestInFlight.delete(rootId); }
  }

  _recordCurrentTabUploads(fileSpecs = [], workspaceFiles = null) {
    if (!this.injector || typeof this.injector.recordUploadedFile !== "function") return;
    const wsFiles = Array.isArray(workspaceFiles) ? workspaceFiles : this.injector.workspaceFiles;
    for (let i = 0; i < fileSpecs.length; i++) {
      const spec = fileSpecs[i];
      if (!spec || !spec.name) continue;
      this.injector.recordUploadedFile({ ...spec, uploadName: spec.uploadName || spec.name, workspaceFiles: wsFiles, isActualUpload: true, allowDuplicateImmediate: i > 0 });
    }
  }

  _clearRateLimitState(state) {
    if (!state) return;
    Object.assign(state, {
      rateLimited: false, rateLimitCooldownMs: 0, humanOverrideAvailable: false,
      lastOpenRightWindow: false, lastSpawnMode: "", lastWindowBounds: null,
      overrideActionLabel: "", retryWithHumanOverride: null, statusCode: "",
    });
  }

  _handleRelayFailure(block, state, effectiveTarget, fileSpecs, relayRes, opts, isAuto, humanOverride, onNotify, notifyErr) {
    if (relayRes && relayRes.quotaDowngraded) {
      if (effectiveTarget === "current" && fileSpecs.length > 0 && relayRes.staged) {
        this._recordCurrentTabUploads(fileSpecs, opts.workspaceFiles);
      }
      state.status = "QUOTA_HALT"; state.badgeTone = "warn";
      state.badgeText = "⚠️ Quota/Gear mismatch (" + (relayRes.activeSummary || "Fast/Low") + "): staged unsent — review in tab.";
      notifyErr(state.badgeText);
      return { ok: false, quotaDowngraded: true, relayRes };
    }
    const rawErr = String((relayRes && relayRes.error) || "unknown error");
    const isRateLim = Boolean(relayRes && (relayRes.statusCode === "TAB_SPAWN_RATE_LIMITED" || /TAB_SPAWN_RATE_LIMITED/.test(rawErr)));
    if (isRateLim) {
      const canOverride = Boolean(!isAuto && !humanOverride && block);
      const cooldownMs = Math.max(0, Number(relayRes?.cooldownMs) || 0);
      const spawnMem = AttachSubCardHelper.captureSpawnMemory(state, opts);
      const retryFn = canOverride
        ? (extraOpts = {}, retryNotify = onNotify) =>
            this.executeAttach(block, AttachSubCardHelper.buildHumanOverrideOptions(state, {
              ...opts, ...(extraOpts && typeof extraOpts === "object" ? extraOpts : {}),
              shouldSend: extraOpts?.shouldSend !== undefined ? Boolean(extraOpts.shouldSend) : Boolean(opts.shouldSend),
            }), retryNotify)
        : null;
      Object.assign(state, {
        status: "RATE_LIMITED", badgeTone: canOverride ? "warn" : "err", badgeText: "⏳ " + rawErr,
        rateLimited: true, statusCode: "TAB_SPAWN_RATE_LIMITED", rateLimitCooldownMs: cooldownMs,
        humanOverrideAvailable: canOverride, lastShouldSend: Boolean(opts.shouldSend), ...spawnMem,
        overrideActionLabel: canOverride ? AttachCardController.OVERRIDE_LIMIT_LABEL : "", retryWithHumanOverride: retryFn,
      });
      notifyErr(state.badgeText);
      return { ok: false, rateLimited: true, statusCode: "TAB_SPAWN_RATE_LIMITED", cooldownMs, humanOverrideAvailable: canOverride, overrideActionLabel: state.overrideActionLabel, retryWithHumanOverride: retryFn, relayRes, error: state.badgeText };
    }
    state.status = "ERROR"; state.badgeTone = "err"; state.badgeText = "Stage error: " + rawErr;
    notifyErr(state.badgeText);
    return { ok: false, error: state.badgeText };
  }

  _resolveSleepFn(opts = {}) {
    if (typeof opts?.sleepFn === "function") return BinaryMediaSpecHydrator.bindHostCallable(opts.sleepFn, globalThis);
    if (this.sleepFn) return this.sleepFn;
    const st = BinaryMediaSpecHydrator.bindHostCallable(globalThis.setTimeout, globalThis);
    return (ms) => new Promise((r) => st(r, Math.max(0, Number(ms) || 0)));
  }

  _claimSpawnedNewTab(relayRes, claimId) {
    const tabId = Number(relayRes?.tabId ?? relayRes?.targetTabId ?? relayRes?.tab?.id);
    if (!Number.isInteger(tabId) || tabId <= 0) return null;
    const existing = this._claimedNewTabIds.get(tabId);
    if (existing && existing !== claimId) {
      return "TAB_ALREADY_CLAIMED: Gemini tab " + tabId + " was already claimed by " + existing + ".";
    }
    this._claimedNewTabIds.set(tabId, claimId);
    return null;
  }

  async _runNewTabAttachFifo(state, opts, runCoreFn) {
    const isBurstQueued = this._pendingNewAttachCount > 0;
    this._pendingNewAttachCount += 1;
    if (isBurstQueued) {
      state.status = "QUEUED"; state.badgeTone = "info";
      state.badgeText = "⏳ Queued in FIFO order across new-tab anti-burst window…";
    }
    const explicitBurst = opts.antiBurstMs ?? this.newTabAntiBurstMs;
    const burstMs = explicitBurst !== null && explicitBurst !== undefined ? Math.max(0, Number(explicitBurst) || 0) : (isBurstQueued ? BinaryMediaSpecHydrator.DEFAULT_ANTI_BURST_MS : 0);
    const slp = this._resolveSleepFn(opts);
    try {
      return await BinaryMediaSpecHydrator.enqueueTargetNewAttach(this, async (fifoCtx) => {
        if (!opts.humanOverride && burstMs > 0 && this._lastNewSpawnAt > 0) {
          const rem = burstMs - Math.max(0, this.nowFn() - this._lastNewSpawnAt);
          if (rem > 0) await slp(rem);
        }
        return await runCoreFn(fifoCtx);
      }, { minIntervalMs: 0, nowFn: this.nowFn, sleepFn: slp });
    } finally {
      this._pendingNewAttachCount = Math.max(0, this._pendingNewAttachCount - 1);
    }
  }

  _resolveTargetSpec(state, opts = {}) {
    const raw = String(opts?.target || state?.draftTarget || state?.directive?.target || "new").trim().toLowerCase();
    const aliasSlug = ChatAliasHelper.parseAliasTarget(raw);
    return aliasSlug ? { effectiveTarget: "alias:" + aliasSlug, aliasSlug, isNewWindowOrTab: false, spawnMode: "", windowBounds: null } : AttachSubCardHelper.normalizeRelayTarget(state, opts);
  }

  async _relayAttachStage(state, fileSpecs, effectivePackName, opts, notifyErr, block = null, onNotify = null, fifoCtx = null) {
    const tSpec = this._resolveTargetSpec(state, opts), effectiveTarget = tSpec.effectiveTarget, isNewSpawn = tSpec.isNewWindowOrTab, aliasSlug = tSpec.aliasSlug || null;
    const rawDraftPrompt = state.draftPrompt ?? state.directive.prompt ?? "";
    const rawDraftGear = state.draftGear && state.draftGear !== "NONE" ? state.draftGear : GemxConfig.parsePromptGearTag(rawDraftPrompt);
    const wantSprintDiscovery = Boolean(isNewSpawn && (state.directive.start_sprint_discovery || state.directive.startSprintDiscovery));
    const seedDiscoveryState = wantSprintDiscovery ? AttachCardController.buildDiscoverySeedState(state.directive, rawDraftPrompt, rawDraftGear) : null;
    const effectiveGear = wantSprintDiscovery && seedDiscoveryState?.gear ? seedDiscoveryState.gear : rawDraftGear;
    const effectivePrompt = wantSprintDiscovery && seedDiscoveryState?.seedPrompt ? seedDiscoveryState.seedPrompt : rawDraftPrompt;
    const relayTier = (wantSprintDiscovery && seedDiscoveryState?.tier) || state.directive.tier || "";
    const relayModel = (wantSprintDiscovery && seedDiscoveryState?.model) || state.directive.model || "";
    const isAuto = Boolean(opts.autoAttach || opts.autonomous || opts.yolo), humanOverride = Boolean(opts.humanOverride === true && !isAuto);
    const autoArmKvGuard = KvGuardAutoArm.shouldAutoArm({ ...state.directive, packName: effectivePackName, prompt: effectivePrompt, fileSpecs });
    let shouldSend = Boolean(opts.shouldSend) && !SprintArchetypeHelper.isDesignBlockedForYolo(state.directive), chainHalted = false;
    if (shouldSend && this.chainCount >= this.maxAutoAttachChain) { shouldSend = false; chainHalted = true; }
    state.status = "STAGING"; state.badgeTone = "info"; state.lastShouldSend = shouldSend;
    state.badgeText = aliasSlug ? "Routing " + effectiveTarget + " via /composer-queue…" : (isNewSpawn ? "Opening fresh Gemini chat & staging…" : "Staging in current composer…");
    const nextChainCount = shouldSend ? this.chainCount + 1 : this.chainCount;
    let relayRes = null;
    if (aliasSlug) {
      if (!this.bridge || typeof this.bridge.composerQueue !== "function") throw new Error("Bridge /composer-queue unavailable for " + effectiveTarget + ".");
      const qRes = await this.bridge.composerQueue({
        action: "enqueue", target: effectiveTarget, mode: shouldSend ? "send" : "stage", should_send: shouldSend, gear: effectiveGear,
        prompt: effectivePrompt, file_specs: fileSpecs, pack_name: effectivePackName, focus_browser: true, source_label: "gemx-attach-alias",
        ...(relayTier ? { tier: relayTier } : {}), ...(relayModel ? { model: relayModel } : {}),
      });
      if (!qRes || !qRes.ok) {
        const status = Number(qRes?.status || 0), errText = String(qRes?.data?.error || qRes?.error || "enqueue failed");
        state.status = status === 422 ? "UNBOUND_ALIAS" : "ERROR"; state.badgeTone = "err";
        state.badgeText = (status === 422 ? "Unbound " + effectiveTarget + ": " : "Alias enqueue error: ") + errText;
        notifyErr(state.badgeText);
        return { ok: false, status, unboundAlias: status === 422, target: effectiveTarget, error: state.badgeText, queueRes: qRes };
      }
      relayRes = { ok: true, queued: true, item: qRes.data?.item || null };
    } else if (typeof this.runtimeMessenger === "function") {
      const relayMsg = {
        type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW, target: effectiveTarget, gear: effectiveGear, shouldSend,
        fileSpecs, packName: effectivePackName, prompt: effectivePrompt, chainCount: nextChainCount,
        ...(autoArmKvGuard ? { autoArmKvGuard: true } : {}), ...(tSpec.spawnMode ? { spawnMode: tSpec.spawnMode } : {}),
        ...(tSpec.windowBounds ? { windowBounds: tSpec.windowBounds } : {}), ...(relayTier ? { tier: relayTier } : {}),
        ...(relayModel ? { model: relayModel } : {}), ...(isAuto ? { autoAttach: true } : {}), ...(humanOverride ? { humanOverride: true } : {}),
        ...(isNewSpawn ? { cleanSlate: true, exclusiveClaim: true, queueAcrossBurstWindow: Boolean(isAuto), ...(fifoCtx?.claimId ? { claimId: fifoCtx.claimId } : {}) } : {}),
        ...(wantSprintDiscovery && seedDiscoveryState ? { startSprintDiscovery: true, seedDiscoveryState } : {}),
      };
      relayRes = await AttachSubCardHelper._dispatchRelayWithWarmUp({
        runtimeMessenger: this.runtimeMessenger, relayMsg, state, opts, isNewSpawn, isAuto, humanOverride,
        antiBurstMs: opts.antiBurstMs ?? this.newTabAntiBurstMs, defaultBurstMs: BinaryMediaSpecHydrator.DEFAULT_ANTI_BURST_MS, sleepFn: this._resolveSleepFn(opts),
      });
    } else if (effectiveTarget === "current" && !shouldSend && this.injector) {
      if (fileSpecs.length > 0) relayRes = await this.injector.stageSpecsInComposer(fileSpecs, effectivePrompt);
      else if (effectivePrompt.trim()) relayRes = await this.injector.stageRetryPromptInComposer(effectivePrompt);
      else relayRes = { ok: true };
    } else {
      throw new Error("Extension background relay unavailable for [ATTACH] workflow.");
    }
    const claimErr = relayRes?.ok && isNewSpawn && fifoCtx?.claimId ? this._claimSpawnedNewTab(relayRes, fifoCtx.claimId) : null;
    if (claimErr) relayRes = { ok: false, statusCode: "TAB_ALREADY_CLAIMED", error: claimErr };
    if (!relayRes || !relayRes.ok) return this._handleRelayFailure(block, state, effectiveTarget, fileSpecs, relayRes, opts, isAuto, humanOverride, onNotify, notifyErr);
    if (isNewSpawn) this._lastNewSpawnAt = this.nowFn();
    this._clearRateLimitState(state);
    if (effectiveTarget === "current" && fileSpecs.length > 0) this._recordCurrentTabUploads(fileSpecs, opts.workspaceFiles);
    if (shouldSend) {
      this.chainCount = nextChainCount; state.status = "SENT"; state.badgeTone = "ok";
      const chainSuffix = fileSpecs.length + " attachment(s), chain " + this.chainCount + "/" + this.maxAutoAttachChain + ")";
      state.badgeText = aliasSlug ? "✅ Queued send to " + effectiveTarget + " (" + chainSuffix
        : (wantSprintDiscovery ? "🚀 Opened new chat & launched Stage-0 Sprint Discovery (" + chainSuffix : (isNewSpawn ? "✅ Opened new chat & sent (" + chainSuffix : "✅ Attached & sent (" + chainSuffix));
    } else if (chainHalted) {
      state.status = "STAGED"; state.badgeTone = "warn";
      state.badgeText = "⏸ Max auto-send chain (" + this.maxAutoAttachChain + ") reached — staged unsent for review.";
    } else {
      state.status = "STAGED"; state.badgeTone = "ok";
      state.badgeText = aliasSlug ? "✅ Queued stage in " + effectiveTarget + " (" + fileSpecs.length + " attachment(s))"
        : (isNewSpawn ? "✅ Staged " + fileSpecs.length + " attachment(s) in new chat tab" : "✅ Staged " + fileSpecs.length + " attachment(s) in composer");
    }
    return { ok: true, target: effectiveTarget, sent: shouldSend, stagedCount: fileSpecs.length, chainHalted, sprintDiscoverySeeded: Boolean(relayRes?.sprintDiscoverySeeded), ...(aliasSlug ? { alias: aliasSlug, queued: true, item: relayRes.item || null } : {}), ...(relayRes?.warmUpPerformed ? { warmUpPerformed: true } : {}), ...(humanOverride ? { humanOverride: true } : {}) };
  }

  async _packAndGuardAttachSpecs(state, filesInput, effectiveTarget, effectivePackName, opts = {}) {
    let files = (filesInput || []).slice();
    let packRes = await this.bridge.packFiles({ files, mode: state.directive.mode, packName: effectivePackName });
    if (!packRes.ok || !packRes.data || !Array.isArray(packRes.data.file_specs)) {
      state.status = "ERROR"; state.badgeTone = "err";
      state.badgeText = "Pack failed: " + (packRes.error || "invalid /pack response");
      return { ok: false, error: state.badgeText };
    }
    const dir = state.directive || {};
    const isSeedOrCont = Boolean(
      effectiveTarget === "new" &&
        (dir.start_sprint_discovery || dir.startSprintDiscovery || dir.sprint_seed || dir.sprintSeed || dir.continuation_handoff)
    );
    const isAutoBulk = Boolean(effectiveTarget === "new" && (opts.autoAttach || opts.autonomous || opts.yolo || opts.autoTrimOversized));
    let packGuard = SprintPackPruner.evaluateTurn1PackGuard(packRes.data, packRes.data.file_specs);
    let trimmedFiles = [];
    const needTrim = (isSeedOrCont && (packGuard.overContinuationCap || packGuard.overRollbackGuard)) || (isAutoBulk && packGuard.overRollbackGuard);
    if (needTrim && files.length > 1) {
      const trimPlan = SprintPackPruner.trimPackFilesForGuard(files, packRes.data, {
        targetBytes: SprintPackPruner.CONTINUATION_PACK_CAP_BYTES,
        workspaceFiles: opts.workspaceFiles || this.injector?.workspaceFiles || [],
      });
      if (trimPlan.trimmed && trimPlan.files.length > 0) {
        const rePack = await this.bridge.packFiles({ files: trimPlan.files, mode: dir.mode, packName: effectivePackName });
        if (rePack.ok && rePack.data && Array.isArray(rePack.data.file_specs)) {
          packRes = rePack; files = trimPlan.files; trimmedFiles = trimPlan.droppedFiles;
          packGuard = SprintPackPruner.evaluateTurn1PackGuard(packRes.data, packRes.data.file_specs);
        }
      }
    }
    const fileSpecs = await BinaryMediaSpecHydrator.hydrateFileSpecs(packRes.data.file_specs, this.bridge, opts);
    if (effectiveTarget === "new") packGuard = SprintPackPruner.evaluateTurn1PackGuard(packRes.data, fileSpecs);
    return { ok: true, fileSpecs, packGuard, trimmedFiles };
  }

  _applyTurn1GuardOutcome(state, out, effectiveTarget, packGuard, trimmedFiles) {
    state.overTurn1RollbackGuard = false;
    state.rollbackWarning = "";
    state.trimmedFiles = trimmedFiles || [];
    if (effectiveTarget !== "new" || !packGuard) return;
    if (packGuard.overRollbackGuard && packGuard.warningMessage) {
      state.overTurn1RollbackGuard = true;
      state.rollbackWarning = packGuard.warningMessage;
      state.badgeTone = "warn";
      state.badgeText = state.badgeText + " · ⚠️ " + packGuard.warningMessage;
      out.overTurn1RollbackGuard = true;
      out.rollbackWarning = packGuard.warningMessage;
    } else if (trimmedFiles && trimmedFiles.length > 0) {
      const trimNote = "Auto-trimmed " + trimmedFiles.length + " optional bulk file(s) above 300 KB guard (" + trimmedFiles.join(", ") + ").";
      state.rollbackWarning = trimNote;
      state.badgeTone = "warn";
      state.badgeText = state.badgeText + " · ⚠️ " + trimNote;
      out.overTurn1RollbackGuard = false;
      out.rollbackWarning = trimNote;
    }
    if (trimmedFiles && trimmedFiles.length > 0) out.trimmedFiles = trimmedFiles.slice();
  }

  /** Apply companion writes, guard duplicates, pack files, and relay ATTACH. */
  async executeAttach(block, opts = {}, onNotify = null) {
    const notifyErr = (msg) => { if (typeof onNotify === "function" && msg) onNotify(msg, true); };
    const state = this.ensureCardState(block);
    if (!state.valid) {
      const errMsg = state.parseError || "Invalid [ATTACH] directive.";
      notifyErr(state.badgeText || errMsg);
      return { ok: false, error: errMsg };
    }
    if (state.busy) return { ok: false, error: "[ATTACH] workflow already in progress." };
    if (!this.bridge || opts.bridgeOnline === false) {
      state.status = "ERROR"; state.badgeTone = "warn";
      state.badgeText = "gemclaw bridge offline - run make gemclaw-serve first.";
      notifyErr(state.badgeText);
      return { ok: false, offline: true, error: state.badgeText };
    }
    const baseOpts = opts.humanOverride ? AttachSubCardHelper.buildHumanOverrideOptions(state, opts) : opts;
    state.busy = true;
    this._clearRateLimitState(state);
    SprintDuplicateLaunchGuard.clearAttachGuardState(state);
    this.markEvaluated(block);
    const wantWin = Boolean(baseOpts.openRightWindow || String(baseOpts.target || "").toLowerCase() === "window" || String(baseOpts.spawnMode || "").toLowerCase() === "right_docked_window");
    const runOpts = wantWin ? { ...baseOpts, ...(await AttachSubCardHelper.resolveRightWindowOptions(baseOpts.windowBoundsCtrl || this.windowBoundsCtrl, baseOpts)) } : baseOpts;
    const tSpec = this._resolveTargetSpec(state, runOpts), effectiveTarget = tSpec.effectiveTarget;
    AttachSubCardHelper.captureSpawnMemory(state, runOpts, tSpec);

    const runCore = async (fifoCtx = null) => {
      const ingestStep = await this._ingestCompanionIfNeeded(block, state, runOpts);
      if (!ingestStep.ok) { notifyErr(state.badgeText || ingestStep.error); return ingestStep; }
      const files = state.directive.files || [], effectivePackName = AttachCardController._resolvePackName(state.directive.pack_name, "", state.directive);
      let fileSpecs = [], packGuard = null, trimmedFiles = [];
      if (files.length > 0) {
        state.status = "PACKING"; state.badgeTone = "info";
        state.badgeText = "Packing " + files.length + " input(s) via gemclaw-serve...";
        const packed = await this._packAndGuardAttachSpecs(state, files, effectiveTarget, effectivePackName, runOpts);
        if (!packed.ok) { notifyErr(state.badgeText); return { ok: false, error: state.badgeText }; }
        fileSpecs = packed.fileSpecs; packGuard = packed.packGuard; trimmedFiles = packed.trimmedFiles;
      }
      const out = await this._relayAttachStage(state, fileSpecs, effectivePackName, runOpts, notifyErr, block, onNotify, fifoCtx);
      if (out.ok) {
        this._applyTurn1GuardOutcome(state, out, effectiveTarget, packGuard, trimmedFiles);
        if (typeof onNotify === "function") onNotify(state.badgeText, Boolean(out.chainHalted || out.overTurn1RollbackGuard));
      }
      return out;
    };

    try {
      const dupRes = await SprintDuplicateLaunchGuard.guardAttachExecution(this, block, state, runOpts, onNotify);
      if (dupRes) return dupRes;
      return tSpec.isNewWindowOrTab ? await this._runNewTabAttachFifo(state, runOpts, runCore) : await runCore(null);
    } catch (err) {
      state.status = "ERROR"; state.badgeTone = "err";
      state.badgeText = "Error: " + (err && err.message ? err.message : String(err));
      notifyErr(state.badgeText);
      return { ok: false, error: state.badgeText };
    } finally {
      state.busy = false;
    }
  }

  /** Evaluate an eligible [ATTACH] block under autoAttachMode. */
  async evaluateAutoAttach(block, opts = {}, onNotify = null) {
    const normMode = GemxConfig.normalizeAutoAttachMode(opts.autoAttachMode);
    if (normMode === "off") return { ok: false, skipped: true };
    const state = this.ensureCardState(block);
    const shouldSend = normMode === "send" && Boolean(state.directive.auto_send) && !SprintArchetypeHelper.isDesignBlockedForYolo(state.directive);
    return await this.executeAttach(block, { ...opts, autoAttach: true, humanOverride: false, shouldSend, haltOnTestFailure: true }, onNotify);
  }
}
