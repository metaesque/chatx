import { GeminiModelCatalogScraper } from "../core/chromex/GeminiModelCatalogScraper.js";
import { GemxConfig } from "./GemxConfig.js";

/** Resolves 4-tier routing, KV affinity, escalation, quota fallback, and drift. */
export class ModelTierExecutionHelper {
  static REPAIR_ESCALATION_STRIKES = 2;

  static DEFAULT_TIERS = Object.freeze({
    frontier: Object.freeze({ tier: "frontier", model: "4 Carbon", modelSlug: "4-carbon", family: "carbon", gear: "HIGH", apiGear: "XHIGH" }),
    standard: Object.freeze({ tier: "standard", model: "4 Neon", modelSlug: "4-neon", family: "neon", gear: "HIGH" }),
    mechanical: Object.freeze({ tier: "mechanical", model: "4 Neon", modelSlug: "4-neon", family: "neon", gear: "MED" }),
    fast: Object.freeze({ tier: "fast", model: "4 Hydrogen", modelSlug: "4-hydrogen", family: "hydrogen", gear: "LOW" }),
  });

  static DEFAULT_NEON_FALLBACK = Object.freeze({ tier: "frontier", model: "4 Carbon", modelSlug: "4-carbon", family: "carbon", gear: "HIGH" });

  static DEFAULT_FAMILY_GEARS = Object.freeze({
    carbon: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
    neon: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
    hydrogen: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
    helium: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
    argon: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
    auto: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
    gemma: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
    llama: Object.freeze(["NONE"]),
    qwen: Object.freeze(["NONE"]),
    claude: Object.freeze(["XHIGH", "HIGH", "MED", "LOW", "NONE"]),
  });

  static HOME_ROW_MODELS = Object.freeze({
    carbon: Object.freeze({ modelKey: "carbon", model: "4 Carbon", modelSlug: "4-carbon", family: "carbon", defaultGear: "HIGH" }),
    neon: Object.freeze({ modelKey: "neon", model: "4 Neon", modelSlug: "4-neon", family: "neon", defaultGear: "HIGH" }),
    hydrogen: Object.freeze({ modelKey: "hydrogen", model: "4 Hydrogen", modelSlug: "4-hydrogen", family: "hydrogen", defaultGear: "LOW" }),
    helium: Object.freeze({ modelKey: "helium", model: "4 Helium", modelSlug: "4-helium", family: "helium", defaultGear: "LOW" }),
    argon: Object.freeze({ modelKey: "argon", model: "4 Argon", modelSlug: "4-argon", family: "argon", defaultGear: "HIGH" }),
    auto: Object.freeze({ modelKey: "auto", model: "Auto", modelSlug: "auto", family: "auto", defaultGear: "MED" }),
  });

  static DEFAULT_ROUTINE_DEFAULTS = Object.freeze({
    impl: Object.freeze({ seed_tier: "mechanical", recon_tier: "mechanical", blueprint_tier: "standard", state_machine_tier: "standard", batch_tier: "mechanical" }),
    design: Object.freeze({ seed_tier: "standard", batch_tier: "standard" }),
    audit: Object.freeze({ seed_tier: "standard", batch_tier: "standard" }),
    corpus: Object.freeze({ seed_tier: "mechanical", batch_tier: "mechanical" }),
  });
  static RECON_ROUTING = Object.freeze({
    tier: "mechanical", model: "4 Carbon", modelSlug: "4-carbon", family: "carbon",
    gear: "HIGH", slashHeader: "/carbon high", baselineModel: "4 Neon",
  });

  static BLUEPRINT_ROUTING = Object.freeze({
    tier: "standard", model: "4 Neon", modelSlug: "4-neon", family: "neon",
    gear: "HIGH", slashHeader: "/neon high", baselineModel: "4 Neon",
  });

  static _isReconSpec(src = {}, options = {}) {
    const role = String(src.role || options.role || "").trim().toLowerCase();
    const outKind = String(src.outboundKind || options.outboundKind || "").trim().toLowerCase();
    if (role === "blueprint" || outKind === "blueprint" || outKind === "discovery_followup") return false;
    return role === "recon" || outKind === "seed_discovery";
  }

  static _isBlueprintSpec(src = {}, options = {}) {
    const role = String(src.role || options.role || "").trim().toLowerCase();
    const outKind = String(src.outboundKind || options.outboundKind || "").trim().toLowerCase();
    return role === "blueprint" || outKind === "blueprint" || outKind === "discovery_followup";
  }

  /** Normalizes a model label or ID into a canonical lowercase slug. */
  static slugifyModel(rawModel = "") {
    const clean = String(rawModel ?? "").trim();
    if (!clean) return "";
    const low = clean.toLowerCase();
    if (ModelTierExecutionHelper.HOME_ROW_MODELS[low]) {
      return ModelTierExecutionHelper.HOME_ROW_MODELS[low].modelSlug;
    }
    const normSlug = GeminiModelCatalogScraper.slugifyModelLabel(clean);
    for (const models of Object.values(GemxConfig.SLASH_PROVIDER_MODELS || {})) {
      for (const spec of Object.values(models)) {
        if (low === spec.model.toLowerCase() || normSlug === spec.modelSlug) return spec.modelSlug;
      }
    }
    return normSlug === "unknown-model" ? "" : normSlug;
  }

  /** Extracts the KV-cache model family key (such as neon or carbon). */
  static extractModelFamily(rawModel = "") {
    const slug = ModelTierExecutionHelper.slugifyModel(rawModel);
    if (!slug) return "";
    for (const fam of ["neon", "carbon", "argon", "hydrogen", "helium", "auto", "gemma", "llama", "qwen", "claude", "flash-lite", "flash", "pro", "ultra"]) {
      if (slug === fam || slug.endsWith("-" + fam) || slug.includes(fam)) return fam;
    }
    return slug.replace(/^\d+(?:-\d+)?-/, "") || slug;
  }

  /** Normalizes a capability tier name into one of the 4 canonical tiers. */
  static normalizeTier(rawTier = "", fallback = "") {
    const clean = String(rawTier ?? "").trim().toLowerCase();
    const order = GemxConfig.MODEL_TIERS.ORDER;
    if (order.includes(clean)) return clean;
    const fb = String(fallback ?? "").trim().toLowerCase();
    return order.includes(fb) ? fb : "";
  }

  /** Normalizes a thinking gear into XHIGH, HIGH, MED, LOW, or NONE. */
  static normalizeGear(rawGear = "", fallback = "") {
    const clean = String(rawGear ?? "").trim();
    if (clean) {
      const norm = GeminiModelCatalogScraper.normalizeThinkingLevel(clean);
      if (GemxConfig.VALID_GEARS.includes(norm)) return norm;
    }
    const fb = String(fallback ?? "").trim().toUpperCase();
    return GemxConfig.VALID_GEARS.includes(fb) ? fb : "";
  }

  /** Parses a line-1 column-0 /[provider] <model> [level] header, or null. */
  static parseHomeRowHeader(promptText = "") {
    const raw = String(promptText ?? "");
    const parsed = GemxConfig._parseHomeRowHeader(raw);
    if (!parsed) return null;
    return {
        provider: parsed.provider, modelKey: parsed.modelKey, model: parsed.model,
        modelSlug: parsed.modelSlug, family: parsed.family,
        supportsThinking: parsed.supportsThinking, gear: parsed.gear,
        defaultGear: parsed.defaultGear, effectiveGear: parsed.effectiveGear,
        hasExplicitGear: parsed.hasExplicitGear, allowFamilySwitch: true,
        headerText: parsed.headerText, promptBody: GemxConfig.stripLeadingGearTag(raw)
    };
  }

  /** Formats a bracketed [GEAR] tag or prefixes promptText when given. */
  static formatGearTag(rawGear = "MED", promptText = null) {
    const gear = ModelTierExecutionHelper.normalizeGear(rawGear, "MED") || "MED";
    const tag = gear === "NONE" ? "" : "[" + gear + "]";
    if (typeof promptText === "string") {
      return ModelTierExecutionHelper.applyGearTagToPrompt(promptText, gear);
    }
    return tag;
  }

  /** Replaces or prepends a leading [GEAR] tag on promptText cleanly. */
  static applyGearTagToPrompt(promptText = "", rawGear = "MED") {
    const gear = ModelTierExecutionHelper.normalizeGear(rawGear, "MED") || "MED";
    const tag = gear === "NONE" ? "" : "[" + gear + "]";
    const body = GemxConfig.stripLeadingGearTag(String(promptText ?? ""));
    if (!tag) return body;
    return body ? tag + "\n" + body : tag;
  }

  /** Formats a canonical /[provider] <model> [level] header (or /neon med shorthand). */
  static formatSlashHeader(rawModel = "", rawGear = "", promptText = null) {
    const slug =
      rawModel && typeof rawModel === "object"
        ? ModelTierExecutionHelper.slugifyModel(rawModel.modelSlug || rawModel.model || rawModel.modelKey || "")
        : ModelTierExecutionHelper.slugifyModel(rawModel);
    let spec = null;
    if (slug) {
      for (const models of Object.values(GemxConfig.SLASH_PROVIDER_MODELS || {})) {
        for (const cand of Object.values(models)) {
          if (cand.modelSlug === slug) { spec = cand; break; }
        }
        if (spec) break;
      }
    }
    const gear = ModelTierExecutionHelper.normalizeGear(rawGear);
    let header = "";
    if (spec) {
      const base = spec.provider === "gemini" ? "/" + spec.modelKey : "/" + spec.provider + " " + spec.modelKey;
      if (!spec.supportsThinking || !gear) header = base;
      else header = base + " " + gear.toLowerCase();
    } else {
      header = ModelTierExecutionHelper.formatGearTag(gear || "MED");
    }
    if (typeof promptText === "string") {
      return ModelTierExecutionHelper.applySlashHeaderToPrompt(promptText, rawModel, rawGear);
    }
    return header;
  }

  /** Replaces or prepends a canonical slash model header on promptText cleanly. */
  static applySlashHeaderToPrompt(promptText = "", rawModel = "", rawGear = "") {
    const header = ModelTierExecutionHelper.formatSlashHeader(rawModel, rawGear);
    const body = GemxConfig.stripLeadingGearTag(String(promptText ?? ""));
    if (!header) return body;
    return body ? header + "\n" + body : header;
  }

  /** Counts active consecutive test or 422 quarantine repair strikes. */
  static countRepairStrikes(stateOrOpts = {}) {
    const src = stateOrOpts && typeof stateOrOpts === "object" ? stateOrOpts : {};
    const direct = src.repairStrikes ?? src.consecutiveRepairStrikes;
    if (direct !== undefined && direct !== null && Number.isFinite(Number(direct))) {
      return Math.max(0, Math.trunc(Number(direct)));
    }
    const testActive = src.inTestRepair !== false;
    const syntaxActive = src.inQuarantineRepair !== false || Boolean(src.in422QuarantineRepair);
    const testCnt = testActive ? Math.max(0, Math.trunc(Number(src.testRepairAttempts) || 0)) : 0;
    const syntaxCnt = syntaxActive ? Math.max(0, Math.trunc(Number(src.syntaxRepairAttempts) || 0)) : 0;
    return testCnt + syntaxCnt;
  }

  /** Resolves default tier for routine seeds, discovery, and batches. */
  static resolveRoutineTier(spec = {}, opts = {}) {
    const src = spec && typeof spec === "object" ? spec : {};
    const options = opts && typeof opts === "object" ? opts : {};
    const slash =
      options.ignorePromptGear !== true && typeof src.prompt === "string"
        ? ModelTierExecutionHelper.parseHomeRowHeader(src.prompt)
        : null;
    const rawModel = typeof src.model === "string" ? src.model.trim() : "";
    const explicitTier = !rawModel && slash?.model ? "" : ModelTierExecutionHelper.normalizeTier(src.tier);
    if (explicitTier) return explicitTier;
    const explicitModel = rawModel || slash?.model || "";
    const rawGear = ModelTierExecutionHelper.normalizeGear(src.gear);
    let explicitGear = !rawModel && slash?.hasExplicitGear ? slash.gear : rawGear || slash?.gear || "";
    if (!explicitModel && !explicitGear && options.ignorePromptGear !== true && typeof src.prompt === "string") {
      if (GemxConfig.GEAR_PREFIX_RE.test(src.prompt)) {
        explicitGear = GemxConfig.parsePromptGearTag(src.prompt);
      }
    }
    if (explicitModel || explicitGear) {
      return ModelTierExecutionHelper._inferTier(explicitModel, explicitGear, options);
    }
    const kind = String(src.kind || options.kind || "impl").trim().toLowerCase() || "impl";
    const outKind = String(src.outboundKind || options.outboundKind || "").trim().toLowerCase();
    const role = String(src.role || options.role || "").trim().toLowerCase();
    const isBatch = Boolean(
      src.isBatch || options.isBatchStep || role === "batch" ||
        outKind === "batch_step" || outKind === "part_continue" || outKind === "missing_files"
    );
    const defRoutine = ModelTierExecutionHelper.DEFAULT_ROUTINE_DEFAULTS[kind] || ModelTierExecutionHelper.DEFAULT_ROUTINE_DEFAULTS.impl;
    const rawRoutine = options?.tierConfig?.routine_defaults?.[kind];
    const cfgRoutine = rawRoutine && typeof rawRoutine === "object" ? { ...defRoutine, ...rawRoutine } : defRoutine;
    const picked = isBatch ? cfgRoutine?.batch_tier : (cfgRoutine?.[role + "_tier"] || cfgRoutine?.seed_tier);
    const fb = isBatch && (kind === "impl" || kind === "corpus") ? "mechanical" : "standard";
    const norm = ModelTierExecutionHelper.normalizeTier(picked, fb);
    return norm === GemxConfig.MODEL_TIERS.FRONTIER ? fb : norm;
  }

  static _buildTierTable(opts = {}) {
    const base = ModelTierExecutionHelper.DEFAULT_TIERS;
    const isApi = ModelTierExecutionHelper._isApiProfile(opts);
    const rawTiers = opts?.tierConfig?.tier_defaults || opts?.tierConfig?.tiers || opts?.tiers || null;
    const profName = String(opts?.profile || "").trim().toLowerCase();
    const profTiers = profName ? opts?.tierConfig?.profile_overrides?.[profName]?.tier_defaults : null;
    const merged = {};
    for (const tier of GemxConfig.MODEL_TIERS.ORDER) {
      const def = base[tier];
      const ov = {
        ...(rawTiers && typeof rawTiers[tier] === "object" ? rawTiers[tier] : {}),
        ...(profTiers && typeof profTiers[tier] === "object" ? profTiers[tier] : {}),
      };
      const model = String(ov.model || ov.label || def.model).trim() || def.model;
      const modelSlug = ModelTierExecutionHelper.slugifyModel(ov.slug || ov.modelSlug || model) || def.modelSlug;
      const family = ModelTierExecutionHelper.extractModelFamily(modelSlug) || def.family;
      const fallbackGear = isApi && def.apiGear ? def.apiGear : def.gear;
      const rawGear = (isApi && ov.api_gear) || ov.gear || ov.default_gear || "";
      const gear = ModelTierExecutionHelper.normalizeGear(rawGear, fallbackGear) || fallbackGear;
      merged[tier] = { tier, model, modelSlug, family, gear };
    }
    return merged;
  }

  static _inferTier(explicitModel = "", explicitGear = "", opts = {}) {
    const fam = ModelTierExecutionHelper.extractModelFamily(explicitModel);
    const gear = ModelTierExecutionHelper.normalizeGear(explicitGear);
    if (fam === "carbon" || fam === "argon") {
      if (gear === "MED") return GemxConfig.MODEL_TIERS.MECHANICAL;
      if (gear === "LOW" || gear === "NONE") return GemxConfig.MODEL_TIERS.FAST;
      return GemxConfig.MODEL_TIERS.FRONTIER;
    }
    if (fam === "neon" || fam === "claude" || fam === "gemma") {
      if (gear === "MED") return GemxConfig.MODEL_TIERS.MECHANICAL;
      if (gear === "LOW" || gear === "NONE") return GemxConfig.MODEL_TIERS.FAST;
      return GemxConfig.MODEL_TIERS.STANDARD;
    }
    if (fam === "hydrogen" || fam === "helium" || fam === "llama" || fam === "qwen") {
      if (gear === "XHIGH") return GemxConfig.MODEL_TIERS.FRONTIER;
      if (gear === "HIGH") return GemxConfig.MODEL_TIERS.STANDARD;
      if (gear === "MED") return GemxConfig.MODEL_TIERS.MECHANICAL;
      return GemxConfig.MODEL_TIERS.FAST;
    }
    if (fam === "auto") {
      if (gear === "XHIGH") return GemxConfig.MODEL_TIERS.FRONTIER;
      if (gear === "HIGH") return GemxConfig.MODEL_TIERS.STANDARD;
      if (gear === "LOW" || gear === "NONE") return GemxConfig.MODEL_TIERS.FAST;
      return GemxConfig.MODEL_TIERS.MECHANICAL;
    }
    if (gear === "XHIGH") return GemxConfig.MODEL_TIERS.FRONTIER;
    if (gear === "HIGH") return GemxConfig.MODEL_TIERS.STANDARD;
    if (gear === "MED") return GemxConfig.MODEL_TIERS.MECHANICAL;
    if (gear === "LOW" || gear === "NONE") return GemxConfig.MODEL_TIERS.FAST;
    return ModelTierExecutionHelper.normalizeTier(opts?.defaultTier, GemxConfig.MODEL_TIERS.STANDARD);
  }

  static _canonicalModelLabel(rawModel = "", tierTable = ModelTierExecutionHelper.DEFAULT_TIERS) {
    const clean = String(rawModel ?? "").trim();
    const slug = ModelTierExecutionHelper.slugifyModel(clean);
    for (const tier of GemxConfig.MODEL_TIERS.ORDER) {
      if (tierTable[tier]?.modelSlug === slug) return tierTable[tier].model;
    }
    for (const models of Object.values(GemxConfig.SLASH_PROVIDER_MODELS || {})) {
      for (const spec of Object.values(models)) {
        if (spec.modelSlug === slug) return spec.model;
      }
    }
    return clean || "4 Neon";
  }

  static _clampGearForFamily(desiredGear, family, modelSlug, discoveredCatalog = null, opts = {}) {
    const snap = discoveredCatalog?.bySlug
      ? discoveredCatalog
      : discoveredCatalog?.models
      ? GeminiModelCatalogScraper.buildSlotCatalogSnapshot(discoveredCatalog)
      : null;
    const liveLevels = snap?.bySlug?.[modelSlug]?.thinkingLevels;
    const baseAllowed = ModelTierExecutionHelper.DEFAULT_FAMILY_GEARS[family] || ["HIGH", "MED", "LOW", "NONE"];
    const allowed =
      Array.isArray(liveLevels) && liveLevels.length > 0
        ? liveLevels
        : family === "carbon" && ModelTierExecutionHelper._isApiProfile(opts)
        ? ["XHIGH", ...baseAllowed]
        : baseAllowed;
    if (allowed.includes(desiredGear)) return desiredGear;
    const rank = GemxConfig.VALID_GEARS;
    const idx = Math.max(0, rank.indexOf(desiredGear));
    return (
        rank.slice(idx).find((g) => allowed.includes(g)) ||
        rank.slice(0, idx).reverse().find((g) => allowed.includes(g)) || allowed[0] || "HIGH"
    );
  }

  /** Resolves sticky-safe sprint baseline model across seeds and batches. */
  static resolveBaselineModel(spec = {}, opts = {}) {
    const src = spec && typeof spec === "object" ? spec : {};
    const options = opts && typeof opts === "object" ? opts : {};
    const table = ModelTierExecutionHelper._buildTierTable(options);
    const isReconOrBlueprint =
      ModelTierExecutionHelper._isReconSpec(src, options) ||
      ModelTierExecutionHelper._isBlueprintSpec(src, options) ||
      options.fromRecon === true;
    for (const cand of [src.baselineModel, options.baselineModel, isReconOrBlueprint ? "" : src.model]) {
      const clean = String(cand ?? "").trim();
      if (clean && ModelTierExecutionHelper.extractModelFamily(clean)) {
        return ModelTierExecutionHelper._canonicalModelLabel(clean, table);
      }
    }
    const expTier = ModelTierExecutionHelper.normalizeTier(src.tier);
    if (!isReconOrBlueprint && expTier && table[expTier]) return table[expTier].model;
    const activeClean = String(options.activeModel ?? "").trim();
    if (!isReconOrBlueprint && !options.isRepair && options.freshChat !== true && activeClean && ModelTierExecutionHelper.extractModelFamily(activeClean)) {
      return ModelTierExecutionHelper._canonicalModelLabel(activeClean, table);
    }
    if (options.hasSprint === false) return "";
    const rTier = ModelTierExecutionHelper.resolveRoutineTier(
        { kind: src.kind || options.kind || "impl", role: "blueprint" }, options
    );
    return (table[rTier] || table[GemxConfig.MODEL_TIERS.STANDARD]).model;
  }

  static _resolveBaselineSwitch(state, table, options = {}) {
    if (options.neonQuotaExhausted === true || options.escalateToFrontier === true) return null;
    if (ModelTierExecutionHelper.countRepairStrikes(options) > 0) return null;
    const baseRaw = String(options.baselineModel || "").trim(), actRaw = String(options.activeModel || "").trim();
    const baseFam = ModelTierExecutionHelper.extractModelFamily(baseRaw);
    const actFam = ModelTierExecutionHelper.extractModelFamily(actRaw);
    if (!baseFam || !actFam || baseFam === actFam) return null;
    if (state.explicitModel && ModelTierExecutionHelper.extractModelFamily(state.explicitModel) !== baseFam) return null;
    if (state.explicitFrontierSwitch) return null;
    const model = ModelTierExecutionHelper._canonicalModelLabel(baseRaw, table);
    const modelSlug = ModelTierExecutionHelper.slugifyModel(model);
    const gear = ModelTierExecutionHelper._clampGearForFamily(state.gear, baseFam, modelSlug, options.discoveredCatalog, options);
    const tier = ModelTierExecutionHelper._inferTier(model, gear, options);
    return { tier, model, modelSlug, family: baseFam, gear };
  }

  static _buildBareGearResult(src, gear, table, options = {}) {
    const activeRaw = String(options.activeModel || "").trim();
    const activeFam = ModelTierExecutionHelper.extractModelFamily(activeRaw);
    const model = activeFam ? ModelTierExecutionHelper._canonicalModelLabel(activeRaw, table) : "";
    const modelSlug = model ? ModelTierExecutionHelper.slugifyModel(model) : "";
    const effGear = activeFam
      ? ModelTierExecutionHelper._clampGearForFamily(gear, activeFam, modelSlug, options.discoveredCatalog, options)
      : gear;
    const tier = ModelTierExecutionHelper._inferTier(model, effGear, options);
    const gearTag = ModelTierExecutionHelper.formatGearTag(effGear);
    const provider = ["gemma", "llama", "qwen", "claude"].includes(activeFam) ? activeFam : "gemini";
    return {
      tier, model, modelSlug, family: activeFam || "", provider,
      supportsThinking: activeFam !== "llama" && activeFam !== "qwen",
      gear: effGear, gearTag, slashHeader: "", promptPrefix: gearTag ? gearTag + "\n" : "",
      prompt: typeof src.prompt === "string" ? ModelTierExecutionHelper.applyGearTagToPrompt(src.prompt, effGear) : null,
      requestedTier: tier, requestedModel: model, requestedGear: gear,
      levelOnly: true, baselineReset: false, allowFamilySwitch: false,
      kvAffinityApplied: false, recommendFreshChat: false,
      fallbackApplied: false, fallbackReason: null, escalated: false, escalationReason: null, atCeiling: false,
    };
  }

  static _resolveStageDefaults(src, slash, table, options = {}) {
    const isRecon = ModelTierExecutionHelper._isReconSpec(src, options);
    const isBlueprint = ModelTierExecutionHelper._isBlueprintSpec(src, options);
    const role = String(src.role || options.role || "").trim().toLowerCase();
    const kind = String(src.kind || options.kind || "impl").trim().toLowerCase() || "impl";
    const rawModel = typeof src.model === "string" ? src.model.trim() : "";
    const explicitTier = !rawModel && slash?.model ? "" : ModelTierExecutionHelper.normalizeTier(src.tier);
    const explicitModel = rawModel || slash?.model || "";
    const rawGear = ModelTierExecutionHelper.normalizeGear(src.gear);
    const hasBarePromptTag = typeof src.prompt === "string" && !slash && GemxConfig.GEAR_PREFIX_RE.test(src.prompt);
    const promptGear = hasBarePromptTag && !isBlueprint ? GemxConfig.parsePromptGearTag(src.prompt) : "";
    let explicitGear = !rawModel && slash?.hasExplicitGear
      ? slash.gear
      : rawGear || slash?.gear || (!explicitTier && !explicitModel ? promptGear : "");
    if (!rawModel && slash && !slash.supportsThinking) explicitGear = "NONE";
    if (isBlueprint && !explicitModel && (!explicitTier || explicitTier === GemxConfig.MODEL_TIERS.STANDARD)) {
      if (!rawGear || rawGear === "MED") explicitGear = "HIGH";
    }
    const useCarbonRecon = Boolean(
      isRecon && (kind === "impl" || kind === "corpus") && !explicitModel &&
      (!explicitTier || explicitTier === GemxConfig.MODEL_TIERS.MECHANICAL) &&
      (!explicitGear || explicitGear === "MED" || explicitGear === "HIGH")
    );
    const explicitFrontierSwitch =
      explicitTier === GemxConfig.MODEL_TIERS.FRONTIER && Boolean(src.allowFamilySwitch || src.allow_family_switch);
    const requestedTier = useCarbonRecon
      ? GemxConfig.MODEL_TIERS.MECHANICAL
      : isBlueprint && !explicitTier && !explicitModel
      ? GemxConfig.MODEL_TIERS.STANDARD
      : ModelTierExecutionHelper.resolveRoutineTier(
          { ...src, tier: explicitTier, model: explicitModel, gear: explicitGear },
          { ...options, ignorePromptGear: isBlueprint }
        );
    const profile = table[requestedTier] || table[GemxConfig.MODEL_TIERS.STANDARD];
    const requestedGear = useCarbonRecon ? ModelTierExecutionHelper.RECON_ROUTING.gear : explicitGear || profile.gear;
    const suppressBareGear = Boolean(isRecon || isBlueprint || role === "batch");
    return {
      isRecon, isBlueprint, useCarbonRecon, suppressBareGear, hasBarePromptTag,
      explicitTier, explicitModel, explicitFrontierSwitch, requestedTier, profile, requestedGear,
    };
  }

  /** Resolves tier, model, gear, slash header prefix, and KV-family affinity. */
  static resolveBatchRouting(batchOrSpec = {}, opts = {}) {
    const src = batchOrSpec && typeof batchOrSpec === "object" ? batchOrSpec : {};
    const options = opts && typeof opts === "object" ? opts : {};
    const table = ModelTierExecutionHelper._buildTierTable(options);
    const strikes = ModelTierExecutionHelper.countRepairStrikes(options);
    const strikeLimit = Number(options?.tierConfig?.repair_escalation?.consecutive_strikes) || ModelTierExecutionHelper.REPAIR_ESCALATION_STRIKES;
    const strikeEscalated = strikes >= strikeLimit || options.escalateToFrontier === true;
    const slash = typeof src.prompt === "string" ? ModelTierExecutionHelper.parseHomeRowHeader(src.prompt) : null;
    const st = ModelTierExecutionHelper._resolveStageDefaults(src, slash, table, options);
    const requestedTier = strikeEscalated ? GemxConfig.MODEL_TIERS.FRONTIER : st.requestedTier;
    const profile = table[requestedTier] || table[GemxConfig.MODEL_TIERS.STANDARD];
    const requestedGear = strikeEscalated ? profile.gear : st.requestedGear;
    const baselineSw = !strikeEscalated && !st.useCarbonRecon
      ? ModelTierExecutionHelper._resolveBaselineSwitch({ explicitModel: st.explicitModel, explicitFrontierSwitch: st.explicitFrontierSwitch, gear: requestedGear }, table, options)
      : null;
    const isBareGear = !strikeEscalated && !baselineSw && !st.suppressBareGear && options.neonQuotaExhausted !== true &&
      options.freshChat !== true && !st.explicitTier && !st.explicitModel && !slash && ["LOW", "MED", "HIGH"].includes(requestedGear) &&
      Boolean(options.levelOnly === true || src.levelOnly === true || st.hasBarePromptTag);
    if (isBareGear) return ModelTierExecutionHelper._buildBareGearResult(src, requestedGear, table, options);
    const requestedModel = baselineSw
      ? baselineSw.model
      : !strikeEscalated && st.useCarbonRecon
      ? ModelTierExecutionHelper.RECON_ROUTING.model
      : !strikeEscalated && st.explicitModel
      ? ModelTierExecutionHelper._canonicalModelLabel(st.explicitModel, table)
      : profile.model;
    const allowFamilySwitch = Boolean(
      options.freshChat === true || strikeEscalated || baselineSw || st.useCarbonRecon || st.isBlueprint ||
      options.allowFamilySwitch === true || src.allowFamilySwitch === true || src.allow_family_switch === true || slash?.model
    );
    const effOpts = allowFamilySwitch ? { ...options, allowFamilySwitch: true } : options;
    const seedState = baselineSw
      ? { ...baselineSw, kvAffinityApplied: false, recommendFreshChat: false }
      : ModelTierExecutionHelper._applyKvFamilyAffinity(
          { tier: requestedTier, model: requestedModel,
          modelSlug: ModelTierExecutionHelper.slugifyModel(requestedModel) || profile.modelSlug,
          family: ModelTierExecutionHelper.extractModelFamily(requestedModel) || profile.family,
          gear: requestedGear, }, table, effOpts
      );
    const live = ModelTierExecutionHelper._applyLiveCatalogFallback(seedState, effOpts);
    const isApi = ModelTierExecutionHelper._isApiProfile(effOpts);
    const gearTag = ModelTierExecutionHelper.formatGearTag(live.gear);
    const slashHeader = ModelTierExecutionHelper.formatSlashHeader(live.model, live.gear);
    const outHeader = slashHeader || gearTag;
    const baselineModel = ModelTierExecutionHelper.resolveBaselineModel(src, options);
    const result = {
      tier: live.tier, model: live.model, modelSlug: live.modelSlug, family: live.family, baselineModel,
      provider: slash && live.modelSlug === slash.modelSlug ? slash.provider : (["gemma", "llama", "qwen", "claude"].includes(live.family) ? live.family : "gemini"),
      supportsThinking: live.family !== "llama" && live.family !== "qwen",
      gear: live.gear, gearTag, slashHeader, promptPrefix: outHeader ? outHeader + "\n" : "",
      prompt: typeof src.prompt === "string" ? ModelTierExecutionHelper.applySlashHeaderToPrompt(src.prompt, live.model, live.gear) : null,
      requestedTier, requestedModel, requestedGear,
      levelOnly: false, baselineReset: Boolean(baselineSw), allowFamilySwitch,
      kvAffinityApplied: Boolean(live.kvAffinityApplied), recommendFreshChat: Boolean(live.recommendFreshChat),
      fallbackApplied: live.fallbackApplied, fallbackReason: live.fallbackReason,
      escalated: strikeEscalated, escalationReason: strikeEscalated ? "repair_strikes_" + Math.max(strikes, strikeLimit) : null,
      atCeiling: live.tier === GemxConfig.MODEL_TIERS.FRONTIER && (live.gear === "XHIGH" || (!isApi && live.gear === "HIGH")),
    };
    if (effOpts.neonQuotaExhausted === true) {
      return ModelTierExecutionHelper.applyNeonQuotaFallback(result, { neonExhausted: true, tierConfig: effOpts.tierConfig });
    }
    return result;
  }

  /** Escalates routing +1 capability tier or to frontier on 2 strikes. */
  static escalateOneTier(currentOrBatch = {}, opts = {}) {
    const options = opts && typeof opts === "object" ? opts : {};
    const strikes = ModelTierExecutionHelper.countRepairStrikes(options);
    const strikeLimit =
      Number(options?.tierConfig?.repair_escalation?.consecutive_strikes) ||
      ModelTierExecutionHelper.REPAIR_ESCALATION_STRIKES;
    const baseOpts = { ...options, repairStrikes: 0, escalateToFrontier: false };
    const current = ModelTierExecutionHelper.resolveBatchRouting(currentOrBatch, baseOpts);
    const unpinned = ModelTierExecutionHelper.resolveBatchRouting(currentOrBatch, {
      ...baseOpts,
      enforceKvAffinity: false,
      neonQuotaExhausted: false,
    });
    const order = GemxConfig.MODEL_TIERS.ORDER;
    const isApi = ModelTierExecutionHelper._isApiProfile(options);
    const forceFrontier = strikes >= strikeLimit || options.escalateToFrontier === true;
    const steps = Math.max(1, Math.trunc(Number(options.steps ?? 1) || 1));
    const baseIdx = Math.max(0, order.indexOf(unpinned.tier));
    const targetTier = forceFrontier
      ? GemxConfig.MODEL_TIERS.FRONTIER
      : order[Math.min(order.length - 1, baseIdx + steps)];
    const promptSrc =
      typeof currentOrBatch?.prompt === "string"
        ? currentOrBatch.prompt
        : typeof options.prompt === "string"
        ? options.prompt
        : null;
    const nextSpec = { tier: targetTier };
    if (targetTier === GemxConfig.MODEL_TIERS.FRONTIER && unpinned.tier === GemxConfig.MODEL_TIERS.FRONTIER && (isApi || unpinned.gear === "XHIGH")) {
      nextSpec.gear = "XHIGH";
    }
    if (promptSrc !== null) nextSpec.prompt = GemxConfig.stripLeadingGearTag(promptSrc);
    const routeOpts = forceFrontier ? { ...baseOpts, allowFamilySwitch: true } : baseOpts;
    const routed = ModelTierExecutionHelper.resolveBatchRouting(nextSpec, routeOpts);
    const escalated = routed.modelSlug !== current.modelSlug || routed.gear !== current.gear;
    return {
        ...routed, previousTier: current.tier, previousModel: current.model,
        previousGear: current.gear, targetTier, escalated,
        escalationReason: forceFrontier ? "repair_strikes_" + Math.max(strikes, strikeLimit) : routed.escalationReason,
        atCeiling: targetTier === GemxConfig.MODEL_TIERS.FRONTIER && routed.family === "carbon" &&
        (routed.gear === "XHIGH" || (!isApi && routed.gear === "HIGH"))
    };
  }

  static _shouldFallbackNeon(quotaOrOpts, baseGear = "") {
    if (quotaOrOpts === undefined || quotaOrOpts === null || quotaOrOpts === true) {
      return { trigger: true, reason: "neon_quota_fallback" };
    }
    if (quotaOrOpts === false || typeof quotaOrOpts !== "object") {
      return { trigger: false, reason: null };
    }
    if (
      quotaOrOpts.force === true ||
      quotaOrOpts.neonExhausted === true ||
      quotaOrOpts.neonQuotaExhausted === true ||
      quotaOrOpts.exhausted === true ||
      quotaOrOpts.locked === true ||
      quotaOrOpts.neonAvailable === false
    ) {
      return { trigger: true, reason: "neon_quota_exhausted" };
    }
    const normBaseGear = ModelTierExecutionHelper.normalizeGear(baseGear);
    const pickerSt = String(quotaOrOpts.pickerStatus || "").toUpperCase();
    if (pickerSt === GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED || pickerSt === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED) {
      if (normBaseGear === "XHIGH" || quotaOrOpts.neonModelLocked === true) {
        return { trigger: true, reason: "neon_picker_locked" };
      }
      return { trigger: false, reason: null };
    }
    const pageSt = String(quotaOrOpts.pageState || "").toUpperCase();
    if (pageSt === GemxConfig.PAGE_STATES.ERROR_QUOTA_TIER || pageSt === GemxConfig.PAGE_STATES.ERROR_QUOTA) {
      return { trigger: true, reason: "neon_page_quota_error" };
    }
    if (Array.isArray(quotaOrOpts.disabledModels)) {
      const slugs = quotaOrOpts.disabledModels.map((m) => ModelTierExecutionHelper.slugifyModel(m));
      if (slugs.includes("4-neon")) return { trigger: true, reason: "neon_model_disabled" };
    }
    const rem = quotaOrOpts.neonRemaining ?? quotaOrOpts.remaining;
    if (rem !== undefined && rem !== null && Number(rem) <= 0) {
      return { trigger: true, reason: "neon_remaining_zero" };
    }
    const threshold = Number.isFinite(Number(quotaOrOpts.thresholdPct))
      ? Number(quotaOrOpts.thresholdPct)
      : GemxConfig.QUOTA.SOFT_DOWNGRADE_PCT;
    const pctCandidates = [
      quotaOrOpts.neonPct,
      quotaOrOpts.neonUsedPct,
      quotaOrOpts.tierUsedPct,
      quotaOrOpts.fiveHourPct,
      quotaOrOpts.usedPct,
    ].filter((v) => v !== undefined && v !== null && Number.isFinite(Number(v)));
    if (pctCandidates.some((v) => Number(v) >= threshold)) {
      return { trigger: true, reason: "neon_quota_threshold" };
    }
    const hasHealthySignal =
      pctCandidates.length > 0 ||
      Number.isFinite(Number(quotaOrOpts.weeklyPct)) ||
      (rem !== undefined && rem !== null && Number(rem) > 0) ||
      quotaOrOpts.neonExhausted === false ||
      quotaOrOpts.neonQuotaExhausted === false ||
      quotaOrOpts.neonAvailable === true;
    if (hasHealthySignal) return { trigger: false, reason: null };
    return { trigger: true, reason: "neon_quota_fallback" };
  }

  static _isApiProfile(opts = {}) {
    const prof = String(opts?.profile || "").trim().toLowerCase();
    const apiList = opts?.tierConfig?.api_profiles || ["openclaw_api", "api"];
    return Boolean(opts?.allowApiGears === true || (prof && apiList.includes(prof)));
  }

  static _applyKvFamilyAffinity(state, table, options = {}) {
    const out = { ...state, kvAffinityApplied: false, recommendFreshChat: false };
    const activeRaw = String(options.activeModel || "").trim();
    const enforceKv =
      Boolean(activeRaw) &&
      options.freshChat !== true &&
      options.enforceKvAffinity !== false &&
      options.allowFamilySwitch !== true;
    if (!enforceKv) return out;
    const activeFamily = ModelTierExecutionHelper.extractModelFamily(activeRaw);
    if (activeFamily && out.family && activeFamily !== out.family) {
      out.model = ModelTierExecutionHelper._canonicalModelLabel(activeRaw, table);
      out.modelSlug = ModelTierExecutionHelper.slugifyModel(out.model);
      out.family = activeFamily;
      out.gear = ModelTierExecutionHelper._clampGearForFamily(out.gear, out.family, out.modelSlug, options.discoveredCatalog, options);
      out.tier = ModelTierExecutionHelper._inferTier(out.model, out.gear, options);
      out.kvAffinityApplied = true;
      out.recommendFreshChat = true;
    }
    return out;
  }

  static _applyLiveCatalogFallback(state, options = {}) {
    const out = { ...state, fallbackApplied: false, fallbackReason: null };
    if (!options.discoveredCatalog) return out;
    const snap = options.discoveredCatalog.bySlug
      ? options.discoveredCatalog
      : GeminiModelCatalogScraper.buildSlotCatalogSnapshot(options.discoveredCatalog);
    const liveEntry = snap.bySlug?.[out.modelSlug];
    if (liveEntry && liveEntry.disabled) {
      const closest = GeminiModelCatalogScraper.resolveClosestLiveOption(snap, {
        model: out.model,
        slug: out.modelSlug,
        gear: out.gear,
      });
      if (closest.found && closest.model) {
        out.model = closest.model.label || closest.model.slug;
        out.modelSlug = closest.model.slug;
        out.family = ModelTierExecutionHelper.extractModelFamily(out.modelSlug);
        out.gear = ModelTierExecutionHelper.normalizeGear(closest.gear, out.gear) || out.gear;
        out.tier = ModelTierExecutionHelper._inferTier(out.model, out.gear, options);
        out.fallbackApplied = true;
        out.fallbackReason = "live_catalog_disabled";
      }
    }
    return out;
  }

  /** Falls back from 4 Neon to 4 Carbon HIGH on Neon quota pressure. */
  static applyNeonQuotaFallback(routingOrBatch = {}, quotaOrOpts = null) {
    const base =
      routingOrBatch && typeof routingOrBatch === "object" && routingOrBatch.modelSlug && routingOrBatch.gear
        ? { ...routingOrBatch }
        : ModelTierExecutionHelper.resolveBatchRouting(
            routingOrBatch,
            quotaOrOpts && typeof quotaOrOpts === "object" ? quotaOrOpts : {}
          );
    const reqFam = ModelTierExecutionHelper.extractModelFamily(base.requestedModel || "");
    const isNeon = base.family === "neon" || reqFam === "neon" || String(base.modelSlug || "").includes("neon");
    if (!isNeon) {
      return { ...base, fallbackApplied: Boolean(base.fallbackApplied), fallbackReason: base.fallbackReason || null };
    }
    const check = ModelTierExecutionHelper._shouldFallbackNeon(quotaOrOpts, base.gear);
    if (!check.trigger) return { ...base, fallbackApplied: false, fallbackReason: null };
    const cfgFb = quotaOrOpts?.tierConfig?.neon_quota_fallback;
    const fb = cfgFb
      ? {
          tier: ModelTierExecutionHelper.normalizeTier(cfgFb.target_tier, "frontier") || "frontier",
          model: String(cfgFb.target_model || "4 Carbon").trim(),
          modelSlug: ModelTierExecutionHelper.slugifyModel(cfgFb.target_slug || cfgFb.target_model || "4-carbon") || "4-carbon",
          family: "carbon",
          gear: ModelTierExecutionHelper.normalizeGear(cfgFb.target_gear, "HIGH") || "HIGH",
        }
      : ModelTierExecutionHelper.DEFAULT_NEON_FALLBACK;
    const gearTag = ModelTierExecutionHelper.formatGearTag(fb.gear);
    const slashHeader = ModelTierExecutionHelper.formatSlashHeader(fb.model, fb.gear);
    const outHeader = slashHeader || gearTag;
    const promptSrc =
      typeof base.prompt === "string"
        ? base.prompt
        : typeof routingOrBatch?.prompt === "string"
        ? routingOrBatch.prompt
        : typeof quotaOrOpts?.prompt === "string"
        ? quotaOrOpts.prompt
        : null;
    return {
      ...base, tier: fb.tier, model: fb.model, modelSlug: fb.modelSlug, family: fb.family, gear: fb.gear,
      gearTag, slashHeader, promptPrefix: outHeader + "\n",
      prompt: promptSrc !== null ? ModelTierExecutionHelper.applySlashHeaderToPrompt(promptSrc, fb.model, fb.gear) : null,
      previousTier: base.tier, previousModel: base.model, previousGear: base.gear,
      fallbackApplied: true, fallbackReason: check.reason, atCeiling: true,
    };
  }

  /** Formats non-blocking CATALOG DRIFT HUD badge metadata from status. */
  static formatCatalogDriftBadge(catalogDrift = null) {
    const raw =
      catalogDrift && typeof catalogDrift === "object" && (catalogDrift.catalog_drift || catalogDrift.catalogDrift)
        ? catalogDrift.catalog_drift || catalogDrift.catalogDrift
        : catalogDrift;
    const empty = {
      visible: false, hasDrift: false, blocking: false, severity: "none",
      count: 0, label: "", badgeText: "", tooltip: "", reviewFiles: [],
    };
    if (!raw || typeof raw !== "object") return empty;
    const items = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.drifts) ? raw.drifts : Array.isArray(raw.issues) ? raw.issues : [];
    const rawCount = Number(raw.driftCount ?? raw.drift_count ?? items.length) || 0;
    const hasDrift = Boolean(raw.hasDrift ?? raw.has_drift ?? (rawCount > 0 || items.length > 0));
    if (!hasDrift) return empty;
    const count = Math.max(1, rawCount || items.length);
    const label = GemxConfig.MODEL_TIERS.CATALOG_DRIFT_BADGE;
    const badgeText = label + " (" + count + ")";
    const reviewFiles = Array.isArray(raw.reviewFiles)
      ? raw.reviewFiles.slice()
      : Array.isArray(raw.review_files)
      ? raw.review_files.slice()
      : [];
    const summaries = items
      .slice(0, 3)
      .map((it) => (typeof it === "string" ? it.trim() : String(it?.detail || it?.slug || it?.kind || "").trim()))
      .filter(Boolean);
    const head = summaries.length > 0 ? summaries.join(" | ") : count + " catalog drift item(s) detected.";
    const tooltip = head + " (Non-blocking; run: python3 tasks/bin/chatx_sprint.py models --check)";
    return {
      visible: true, hasDrift: true, blocking: false, severity: "warn",
      count, label, badgeText, tooltip, reviewFiles,
    };
  }
}
