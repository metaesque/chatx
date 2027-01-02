import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintPlanReducer } from "../../../../lib/javascript/mxy/core/sprint/SprintPlanReducer.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { ModelTierExecutionHelper } from "../../../../lib/javascript/mxy/chatx/ModelTierExecutionHelper.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";

test("test_slugifyModel_and_extractModelFamily", () => {
  assert.equal(ModelTierExecutionHelper.slugifyModel(""), "");
  assert.equal(ModelTierExecutionHelper.slugifyModel("   "), "");
  assert.equal(ModelTierExecutionHelper.slugifyModel("Gemini 4 Neon"), "4-neon");
  assert.equal(ModelTierExecutionHelper.slugifyModel("4 Carbon"), "4-carbon");
  assert.equal(ModelTierExecutionHelper.slugifyModel("4 Helium"), "4-helium");
  assert.equal(ModelTierExecutionHelper.slugifyModel("helium"), "4-helium");
  assert.equal(ModelTierExecutionHelper.extractModelFamily(""), "");
  assert.equal(ModelTierExecutionHelper.extractModelFamily("Gemini 4 Neon"), "neon");
  assert.equal(ModelTierExecutionHelper.extractModelFamily("4-neon"), "neon");
  assert.equal(ModelTierExecutionHelper.extractModelFamily("4 Carbon"), "carbon");
  assert.equal(ModelTierExecutionHelper.extractModelFamily("4-helium"), "helium");
});

test("test_normalizeTier_and_normalizeGear", () => {
  assert.equal(ModelTierExecutionHelper.normalizeTier("FRONTIER"), "frontier");
  assert.equal(ModelTierExecutionHelper.normalizeTier(" standard "), "standard");
  assert.equal(ModelTierExecutionHelper.normalizeTier("Mechanical"), "mechanical");
  assert.equal(ModelTierExecutionHelper.normalizeTier("fast"), "fast");
  assert.equal(ModelTierExecutionHelper.normalizeTier("invalid", "standard"), "standard");
  assert.equal(ModelTierExecutionHelper.normalizeTier("invalid"), "");

  assert.equal(ModelTierExecutionHelper.normalizeGear("[xhigh]"), "XHIGH");
  assert.equal(ModelTierExecutionHelper.normalizeGear("Extra High"), "XHIGH");
  assert.equal(ModelTierExecutionHelper.normalizeGear("high"), "HIGH");
  assert.equal(ModelTierExecutionHelper.normalizeGear("Medium"), "MED");
  assert.equal(ModelTierExecutionHelper.normalizeGear("low"), "LOW");
  assert.equal(ModelTierExecutionHelper.normalizeGear("non-thinking"), "NONE");
  assert.equal(ModelTierExecutionHelper.normalizeGear("bogus", "MED"), "MED");
  assert.equal(ModelTierExecutionHelper.normalizeGear("bogus"), "");
});

test("test_formatGearTag_and_applyGearTagToPrompt", () => {
  assert.equal(ModelTierExecutionHelper.formatGearTag("XHIGH"), "[XHIGH]");
  assert.equal(ModelTierExecutionHelper.formatGearTag("high"), "[HIGH]");
  assert.equal(ModelTierExecutionHelper.formatGearTag("MED"), "[MED]");
  assert.equal(ModelTierExecutionHelper.formatGearTag("LOW"), "[LOW]");
  assert.equal(ModelTierExecutionHelper.formatGearTag("NONE"), "");

  assert.equal(
    ModelTierExecutionHelper.formatGearTag("XHIGH", "[MED]\nImplement state machine"),
    "[XHIGH]\nImplement state machine"
  );
  assert.equal(
    ModelTierExecutionHelper.applyGearTagToPrompt("[XHIGH]\nRun task", "HIGH"),
    "[HIGH]\nRun task"
  );
  assert.equal(
    ModelTierExecutionHelper.applyGearTagToPrompt("[HIGH]\nPlain fast prompt", "NONE"),
    "Plain fast prompt"
  );
  assert.equal(ModelTierExecutionHelper.applyGearTagToPrompt("", "XHIGH"), "[XHIGH]");
});

test("test_resolveBatchRouting_fourTierLadder", () => {
  const frontier = ModelTierExecutionHelper.resolveBatchRouting({
    tier: "frontier",
    prompt: "Design kernel",
  });
  assert.equal(frontier.tier, "frontier");
  assert.equal(frontier.model, "4 Carbon");
  assert.equal(frontier.modelSlug, "4-carbon");
  assert.equal(frontier.family, "carbon");
  assert.equal(frontier.gear, "HIGH");
  assert.equal(frontier.gearTag, "[HIGH]");
  assert.equal(frontier.slashHeader, "/carbon high");
  assert.equal(frontier.promptPrefix, "/carbon high\n");
  assert.equal(frontier.prompt, "/carbon high\nDesign kernel");
  assert.equal(frontier.atCeiling, true);

  const apiFrontier = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "frontier", prompt: "API proof" },
    { profile: "openclaw_api" }
  );
  assert.equal(apiFrontier.model, "4 Carbon");
  assert.equal(apiFrontier.gear, "XHIGH");
  assert.equal(apiFrontier.slashHeader, "/carbon xhigh");
  assert.equal(apiFrontier.atCeiling, true);

  const standard = ModelTierExecutionHelper.resolveBatchRouting({ tier: "standard" });
  assert.equal(standard.tier, "standard");
  assert.equal(standard.model, "4 Neon");
  assert.equal(standard.modelSlug, "4-neon");
  assert.equal(standard.gear, "HIGH");
  assert.equal(standard.slashHeader, "/neon high");

  const mechanical = ModelTierExecutionHelper.resolveBatchRouting({ tier: "mechanical", prompt: "Batch 1" });
  assert.equal(mechanical.tier, "mechanical");
  assert.equal(mechanical.model, "4 Neon");
  assert.equal(mechanical.modelSlug, "4-neon");
  assert.equal(mechanical.gear, "MED");
  assert.equal(mechanical.slashHeader, "/neon med");
  assert.equal(mechanical.prompt, "/neon med\nBatch 1");

  const fast = ModelTierExecutionHelper.resolveBatchRouting({ tier: "fast" });
  assert.equal(fast.tier, "fast");
  assert.equal(fast.model, "4 Hydrogen");
  assert.equal(fast.modelSlug, "4-hydrogen");
  assert.equal(fast.gear, "LOW");
  assert.equal(fast.slashHeader, "/hydrogen low");
});

test("test_resolveBatchRouting_explicitOverrides", () => {
  const bareHigh = ModelTierExecutionHelper.resolveBatchRouting({ gear: "HIGH" });
  assert.deepEqual([bareHigh.tier, bareHigh.model, bareHigh.gear], ["standard", "4 Neon", "HIGH"]);

  const bareMed = ModelTierExecutionHelper.resolveBatchRouting({ gear: "MED" });
  assert.deepEqual([bareMed.tier, bareMed.model, bareMed.gear], ["mechanical", "4 Neon", "MED"]);

  const bareXhigh = ModelTierExecutionHelper.resolveBatchRouting({ gear: "XHIGH" });
  assert.deepEqual([bareXhigh.tier, bareXhigh.model, bareXhigh.gear], ["frontier", "4 Carbon", "XHIGH"]);

  const routineSeed = ModelTierExecutionHelper.resolveBatchRouting({ kind: "impl" });
  assert.deepEqual([routineSeed.tier, routineSeed.model, routineSeed.gear], ["mechanical", "4 Neon", "MED"]);

  const routineRecon = ModelTierExecutionHelper.resolveBatchRouting({ kind: "impl", role: "recon" });
  assert.deepEqual(
    [routineRecon.tier, routineRecon.model, routineRecon.gear, routineRecon.slashHeader, routineRecon.allowFamilySwitch, routineRecon.baselineModel],
    ["mechanical", "4 Carbon", "HIGH", "/carbon high", true, "4 Neon"]
  );

  const routineBlueprint = ModelTierExecutionHelper.resolveBatchRouting(
    { kind: "impl", role: "blueprint", prompt: "[MED]\nDiscovery results" },
    { activeModel: "4 Carbon" }
  );
  assert.deepEqual(
    [routineBlueprint.tier, routineBlueprint.model, routineBlueprint.gear, routineBlueprint.slashHeader, routineBlueprint.allowFamilySwitch, routineBlueprint.baselineModel],
    ["standard", "4 Neon", "HIGH", "/neon high", true, "4 Neon"]
  );

  const routineBatch = ModelTierExecutionHelper.resolveBatchRouting({ kind: "impl" }, { isBatchStep: true });
  assert.deepEqual([routineBatch.tier, routineBatch.model, routineBatch.gear], ["mechanical", "4 Neon", "MED"]);

  const strike1 = ModelTierExecutionHelper.resolveBatchRouting(
    { gear: "MED", prompt: "Fix strike 1" },
    { activeModel: "4 Neon", testRepairAttempts: 1 }
  );
  assert.deepEqual([strike1.tier, strike1.model, strike1.escalated], ["mechanical", "4 Neon", false]);

  const strike2 = ModelTierExecutionHelper.resolveBatchRouting(
    { gear: "MED", prompt: "Fix strike 2" },
    { activeModel: "4 Neon", syntaxRepairAttempts: 2 }
  );
  assert.deepEqual([strike2.tier, strike2.model, strike2.gear, strike2.escalated, strike2.kvAffinityApplied], ["frontier", "4 Carbon", "HIGH", true, false]);
});

test("test_resolveBatchRouting_kvFamilyAffinity", () => {
  const sameNeonFamily = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "mechanical", prompt: "Routine Neon MED batch" },
    { activeModel: "4 Neon" }
  );
  assert.equal(sameNeonFamily.kvAffinityApplied, false);
  assert.equal(sameNeonFamily.recommendFreshChat, false);
  assert.equal(sameNeonFamily.model, "4 Neon");
  assert.equal(sameNeonFamily.gear, "MED");

  const pinnedNeon = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "frontier", prompt: "[HIGH]\nMid-chat frontier batch" },
    { activeModel: "4 Neon" }
  );
  assert.equal(pinnedNeon.kvAffinityApplied, true);
  assert.equal(pinnedNeon.recommendFreshChat, true);
  assert.equal(pinnedNeon.model, "4 Neon");
  assert.equal(pinnedNeon.modelSlug, "4-neon");
  assert.equal(pinnedNeon.family, "neon");
  assert.equal(pinnedNeon.tier, "standard");
  assert.equal(pinnedNeon.gear, "HIGH");
  assert.equal(pinnedNeon.requestedModel, "4 Carbon");

  const freshAllowed = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "frontier" },
    { activeModel: "4 Neon", freshChat: true }
  );
  assert.equal(freshAllowed.kvAffinityApplied, false);
  assert.equal(freshAllowed.model, "4 Carbon");
  assert.equal(freshAllowed.gear, "HIGH");

  const pinnedCarbon = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "mechanical" },
    { activeModel: "4 Carbon" }
  );
  assert.equal(pinnedCarbon.kvAffinityApplied, true);
  assert.equal(pinnedCarbon.model, "4 Carbon");
  assert.equal(pinnedCarbon.gear, "MED");
});

test("test_parseHomeRowHeader_closedGrammar", () => {
  const cHigh = ModelTierExecutionHelper.parseHomeRowHeader("/Carbon High\nSolve architecture");
  assert.equal(cHigh.provider, "gemini");
  assert.equal(cHigh.model, "4 Carbon");
  assert.equal(cHigh.modelSlug, "4-carbon");
  assert.equal(cHigh.gear, "HIGH");
  assert.equal(cHigh.supportsThinking, true);
  assert.equal(cHigh.hasExplicitGear, true);
  assert.equal(cHigh.allowFamilySwitch, true);
  assert.equal(cHigh.promptBody, "Solve architecture");

  const nMed = ModelTierExecutionHelper.parseHomeRowHeader("/neon medium\nRefactor module");
  const gMed = ModelTierExecutionHelper.parseHomeRowHeader("/gemini neon med\nRefactor module");
  assert.equal(nMed.provider, "gemini");
  assert.equal(nMed.model, "4 Neon");
  assert.equal(nMed.gear, "MED");
  assert.equal(gMed.provider, "gemini");
  assert.equal(gMed.modelSlug, nMed.modelSlug);
  assert.equal(gMed.gear, nMed.gear);
  assert.equal(gMed.promptBody, "Refactor module");

  const aOnly = ModelTierExecutionHelper.parseHomeRowHeader("/argon\nAudit theorem");
  assert.equal(aOnly.model, "4 Argon");
  assert.equal(aOnly.modelSlug, "4-argon");
  assert.equal(aOnly.gear, "");
  assert.equal(aOnly.effectiveGear, "HIGH");
  assert.equal(aOnly.hasExplicitGear, false);

  const gemmaE4b = ModelTierExecutionHelper.parseHomeRowHeader("/gemma e4b med\nLocal summary");
  assert.equal(gemmaE4b.provider, "gemma");
  assert.equal(gemmaE4b.model, "Gemma E4B");
  assert.equal(gemmaE4b.modelSlug, "gemma-e4b");
  assert.equal(gemmaE4b.gear, "MED");
  assert.equal(gemmaE4b.supportsThinking, true);

  const gemma31b = ModelTierExecutionHelper.parseHomeRowHeader("/gemma 31b high\nDeep check");
  assert.equal(gemma31b.provider, "gemma");
  assert.equal(gemma31b.modelSlug, "gemma-31b");
  assert.equal(gemma31b.gear, "HIGH");

  const scout = ModelTierExecutionHelper.parseHomeRowHeader("/llama scout\nAnalyze logs");
  assert.equal(scout.provider, "llama");
  assert.equal(scout.model, "Llama Scout");
  assert.equal(scout.modelSlug, "llama-scout");
  assert.equal(scout.supportsThinking, false);
  assert.equal(scout.gear, "");
  assert.equal(scout.effectiveGear, "NONE");
  assert.equal(scout.promptBody, "Analyze logs");

  const maverick = ModelTierExecutionHelper.parseHomeRowHeader("/llama maverick\nDraft plan");
  assert.equal(maverick.modelSlug, "llama-maverick");
  assert.equal(maverick.effectiveGear, "NONE");

  const qwen = ModelTierExecutionHelper.parseHomeRowHeader("/qwen 32b\nParse table");
  assert.equal(qwen.provider, "qwen");
  assert.equal(qwen.modelSlug, "qwen-32b");
  assert.equal(qwen.supportsThinking, false);
  assert.equal(qwen.effectiveGear, "NONE");

  const claude = ModelTierExecutionHelper.parseHomeRowHeader("/claude sonnet high\nReview patch");
  assert.equal(claude.provider, "claude");
  assert.equal(claude.model, "Claude Sonnet");
  assert.equal(claude.modelSlug, "claude-sonnet");
  assert.equal(claude.gear, "HIGH");
  assert.equal(claude.supportsThinking, true);

  for (const nonHeader of [
    "/Users/alice/src/project/file.py",
    "/mnt/nas/backup.tar",
    "/auto/dir/mount",
    "/gemini/neon/med",
    "/llama/scout",
    "/llama unknown\nUnknown model",
    "/llama scout trailing words",
    " /carbon high\nIndented slash",
    "Line 1\n/neon med\nLine 3",
    "/auto mount failed on boot",
  ]) {
    assert.equal(ModelTierExecutionHelper.parseHomeRowHeader(nonHeader), null, nonHeader);
  }
});

test("test_resolveBatchRouting_homeRowKvSwitch", () => {
  const switchToCarbon = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "mechanical", gear: "MED", prompt: "/carbon high\nOverride mid-chat Neon" },
    { activeModel: "4 Neon" }
  );
  assert.deepEqual([switchToCarbon.allowFamilySwitch, switchToCarbon.kvAffinityApplied, switchToCarbon.model, switchToCarbon.modelSlug, switchToCarbon.family, switchToCarbon.tier, switchToCarbon.gear], [true, false, "4 Carbon", "4-carbon", "carbon", "frontier", "HIGH"]);
  assert.equal(switchToCarbon.prompt, "/carbon high\nOverride mid-chat Neon");

  const switchToHydrogen = ModelTierExecutionHelper.resolveBatchRouting(
    { prompt: "/hydrogen low\nFast check mid-chat" },
    { activeModel: "4 Carbon" }
  );
  assert.deepEqual([switchToHydrogen.allowFamilySwitch, switchToHydrogen.kvAffinityApplied, switchToHydrogen.model, switchToHydrogen.modelSlug, switchToHydrogen.tier, switchToHydrogen.gear], [true, false, "4 Hydrogen", "4-hydrogen", "fast", "LOW"]);
  assert.equal(switchToHydrogen.prompt, "/hydrogen low\nFast check mid-chat");

  const switchToHelium = ModelTierExecutionHelper.resolveBatchRouting(
    { prompt: "/helium med\nLightweight check mid-chat" },
    { activeModel: "4 Carbon" }
  );
  assert.deepEqual([switchToHelium.allowFamilySwitch, switchToHelium.kvAffinityApplied, switchToHelium.model, switchToHelium.modelSlug, switchToHelium.family, switchToHelium.tier, switchToHelium.gear], [true, false, "4 Helium", "4-helium", "helium", "mechanical", "MED"]);
  assert.equal(switchToHelium.prompt, "/helium med\nLightweight check mid-chat");

  const switchToAuto = ModelTierExecutionHelper.resolveBatchRouting(
    { prompt: "/auto\nUse Auto picker" },
    { activeModel: "4 Neon" }
  );
  assert.deepEqual([switchToAuto.allowFamilySwitch, switchToAuto.kvAffinityApplied, switchToAuto.model, switchToAuto.modelSlug, switchToAuto.gear], [true, false, "Auto", "auto", "MED"]);
  assert.equal(switchToAuto.prompt, "/auto med\nUse Auto picker");

  const localLlama = ModelTierExecutionHelper.resolveBatchRouting({ prompt: "/llama scout\nLocal batch" });
  assert.deepEqual([localLlama.provider, localLlama.model, localLlama.gear, localLlama.supportsThinking, localLlama.slashHeader], ["llama", "Llama Scout", "NONE", false, "/llama scout"]);
  assert.equal(localLlama.prompt, "/llama scout\nLocal batch");

  const posixUntouched = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "frontier", prompt: "/Users/alice/src/GemxConfig.js needs audit" },
    { activeModel: "4 Neon" }
  );
  assert.deepEqual([posixUntouched.allowFamilySwitch, posixUntouched.kvAffinityApplied, posixUntouched.model], [false, true, "4 Neon"]);
  assert.equal(posixUntouched.prompt, "/neon high\n/Users/alice/src/GemxConfig.js needs audit");
});

test("test_resolveBatchRouting_liveCatalogDisabled", () => {
  const discoveredCatalog = {
    accountSlot: 0,
    models: [
      { slug: "4-neon", label: "4 Neon", disabled: true, thinkingLevels: ["HIGH", "MED", "LOW"] },
      { slug: "4-carbon", label: "4 Carbon", disabled: false, selected: true, thinkingLevels: ["HIGH", "MED", "LOW"] },
    ],
  };
  const routed = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "standard" },
    { discoveredCatalog }
  );
  assert.equal(routed.fallbackApplied, true);
  assert.equal(routed.fallbackReason, "live_catalog_disabled");
  assert.equal(routed.modelSlug, "4-carbon");
  assert.equal(routed.gear, "HIGH");
});

test("test_escalateOneTier_ladderAndKvAffinity", () => {
  const step1 = ModelTierExecutionHelper.escalateOneTier({
    tier: "fast",
    prompt: "[LOW]\nFix unit test",
  });
  assert.equal(step1.escalated, true);
  assert.equal(step1.previousTier, "fast");
  assert.equal(step1.tier, "mechanical");
  assert.equal(step1.model, "4 Neon");
  assert.equal(step1.gear, "MED");
  assert.equal(step1.prompt, "/neon med\nFix unit test");

  const step2 = ModelTierExecutionHelper.escalateOneTier(step1);
  assert.equal(step2.escalated, true);
  assert.equal(step2.tier, "standard");
  assert.equal(step2.model, "4 Neon");
  assert.equal(step2.gear, "HIGH");

  const step3Pinned = ModelTierExecutionHelper.escalateOneTier(step2, {
    activeModel: "4 Neon",
  });
  assert.equal(step3Pinned.targetTier, "frontier");
  assert.equal(step3Pinned.requestedTier, "frontier");
  assert.equal(step3Pinned.tier, "standard");
  assert.equal(step3Pinned.kvAffinityApplied, true);
  assert.equal(step3Pinned.recommendFreshChat, true);
  assert.equal(step3Pinned.model, "4 Neon");
  assert.equal(step3Pinned.gear, "HIGH");
  assert.equal(step3Pinned.escalated, false);

  const strike2Esc = ModelTierExecutionHelper.escalateOneTier(step1, {
    activeModel: "4 Neon",
    repairStrikes: 2,
  });
  assert.equal(strike2Esc.escalated, true);
  assert.equal(strike2Esc.tier, "frontier");
  assert.equal(strike2Esc.model, "4 Carbon");
  assert.equal(strike2Esc.gear, "HIGH");
  assert.equal(strike2Esc.slashHeader, "/carbon high");
  assert.equal(strike2Esc.atCeiling, true);

  const ceiling = ModelTierExecutionHelper.escalateOneTier(strike2Esc);
  assert.equal(ceiling.escalated, false);
  assert.equal(ceiling.atCeiling, true);
});

test("test_applyNeonQuotaFallback_cases", () => {
  const neonMedRoute = ModelTierExecutionHelper.resolveBatchRouting({
    tier: "mechanical",
    prompt: "[MED]\nRoutine feature batch",
  });

  const healthy = ModelTierExecutionHelper.applyNeonQuotaFallback(neonMedRoute, {
    fiveHourPct: 38,
    weeklyPct: 24,
  });
  assert.equal(healthy.fallbackApplied, false);
  assert.equal(healthy.model, "4 Neon");
  assert.equal(healthy.gear, "MED");

  const overSoft = ModelTierExecutionHelper.applyNeonQuotaFallback(neonMedRoute, {
    fiveHourPct: 85,
    weeklyPct: 40,
  });
  assert.equal(overSoft.fallbackApplied, true);
  assert.equal(overSoft.fallbackReason, "neon_quota_threshold");
  assert.equal(overSoft.tier, "frontier");
  assert.equal(overSoft.model, "4 Carbon");
  assert.equal(overSoft.modelSlug, "4-carbon");
  assert.equal(overSoft.gear, "HIGH");
  assert.equal(overSoft.gearTag, "[HIGH]");
  assert.equal(overSoft.slashHeader, "/carbon high");
  assert.equal(overSoft.prompt, "/carbon high\nRoutine feature batch");

  const xhighPickerLocked = ModelTierExecutionHelper.applyNeonQuotaFallback(
    { tier: "standard", gear: "XHIGH", prompt: "[XHIGH]\nState machine" },
    { pickerStatus: GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED }
  );
  assert.equal(xhighPickerLocked.fallbackApplied, true);
  assert.equal(xhighPickerLocked.fallbackReason, "neon_picker_locked");
  assert.equal(xhighPickerLocked.model, "4 Carbon");
  assert.equal(xhighPickerLocked.gear, "HIGH");

  const medPickerLocked = ModelTierExecutionHelper.applyNeonQuotaFallback(neonMedRoute, {
    pickerStatus: GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED,
  });
  assert.equal(medPickerLocked.fallbackApplied, false);

  const downgradedNoRetry = ModelTierExecutionHelper.applyNeonQuotaFallback(
    { tier: "standard", prompt: "[HIGH]\nRoutine high" },
    { pickerStatus: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED }
  );
  assert.equal(downgradedNoRetry.fallbackApplied, false);

  const carbonNoop = ModelTierExecutionHelper.applyNeonQuotaFallback({
    tier: "frontier",
    gear: "HIGH",
  });
  assert.equal(carbonNoop.fallbackApplied, false);
  assert.equal(carbonNoop.model, "4 Carbon");
  assert.equal(carbonNoop.gear, "HIGH");
});

test("test_formatCatalogDriftBadge_nonBlocking", () => {
  const clean = ModelTierExecutionHelper.formatCatalogDriftBadge({
    has_drift: false,
    drift_count: 0,
    items: [],
  });
  assert.equal(clean.visible, false);
  assert.equal(clean.hasDrift, false);
  assert.equal(clean.blocking, false);
  assert.equal(clean.badgeText, "");

  const wrappedStatus = ModelTierExecutionHelper.formatCatalogDriftBadge({
    ok: true,
    catalog_drift: {
      has_drift: true,
      drift_count: 2,
      items: [
        { kind: "new_model", slug: "4-argon", detail: "New live model 4 Argon" },
        { kind: "new_thinking_level", slug: "4-neon", detail: "New thinking level XHIGH" },
      ],
      review_files: ["config/model_tiers.json", "AGENTS.md"],
    },
  });
  assert.equal(wrappedStatus.visible, true);
  assert.equal(wrappedStatus.hasDrift, true);
  assert.equal(wrappedStatus.blocking, false);
  assert.equal(wrappedStatus.severity, "warn");
  assert.equal(wrappedStatus.count, 2);
  assert.equal(wrappedStatus.label, "CATALOG DRIFT");
  assert.equal(wrappedStatus.badgeText, "CATALOG DRIFT (2)");
  assert.ok(wrappedStatus.tooltip.includes("New live model 4 Argon"));
  assert.ok(wrappedStatus.tooltip.includes("models --check"));
  assert.deepEqual(wrappedStatus.reviewFiles, ["config/model_tiers.json", "AGENTS.md"]);
});

test("test_flow_sprintControllerEscalationAndKv", async () => {
  const sent = [];
  const ctrl = new SprintController({
    bridge: { lastStatusData: null },
    injector: null,
    sessionStore: null,
    getTurns: () => [],
    getLedger: () => null,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { ok: true, baseline: { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1 } };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        sent.push(msg);
        return { ok: true, sent: true };
      }
      return { ok: true };
    },
  });
  ctrl.state.plan = SprintPlanReducer.createRuntimePlan({
    sprint_id: "T-ESC",
    title: "Tier Escalation & KV Affinity",
    target_projects: ["chatx"],
    batches: [
      { id: "1A", title: "Batch 1A", tier: "mechanical", gear: "MED", expected_files: ["chatx/lib/A.js"], prompt: "Build A" },
      { id: "1B", title: "Batch 1B", tier: "frontier", gear: "HIGH", expected_files: ["chatx/lib/B.js"], prompt: "Build B" },
    ],
  });
  ctrl.state.status = SprintController.STATUS.RUNNING;

  await ctrl._sendStageAndSubmit({ tier: "mechanical", gear: "MED", prompt: "[MED]\nBuild A", outboundKind: "batch_step" });
  assert.equal(sent[0].gear, "MED");
  assert.equal(ctrl.state.activeModel, "4 Neon");

  ctrl.state.inTestRepair = true;
  ctrl.state.testRepairAttempts = 1;
  await ctrl._sendStageAndSubmit({ tier: "mechanical", gear: "MED", prompt: "[MED]\nFix try1", outboundKind: "test_repair" });
  assert.equal(sent[1].gear, "MED");

  ctrl.state.testRepairAttempts = 2;
  await ctrl._sendStageAndSubmit({ tier: "mechanical", gear: "MED", prompt: "[MED]\nFix try2", outboundKind: "test_repair" });
  assert.equal(sent[2].gear, "HIGH");
  assert.equal(GemxConfig.parsePromptGearTag(sent[2].prompt), "HIGH");

  const neonSent = [];
  const ctrlNeon = new SprintController({
    bridge: { lastStatusData: null },
    injector: null,
    sessionStore: null,
    getTurns: () => [],
    getLedger: () => null,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
        return { ok: true, baseline: { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1 } };
      }
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        neonSent.push(msg);
        if (msg.gear === "XHIGH") {
          return { ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED };
        }
        return { ok: true, sent: true };
      }
      return { ok: true };
    },
  });
  ctrlNeon.state.plan = SprintPlanReducer.createRuntimePlan({
    sprint_id: "T-NEON",
    title: "Neon Fallback",
    target_projects: ["chatx"],
    batches: [{ id: "B1", title: "Standard XHIGH", tier: "standard", gear: "XHIGH", expected_files: ["chatx/lib/N.js"], prompt: "Standard task" }],
  });
  ctrlNeon.state.status = SprintController.STATUS.RUNNING;
  await ctrlNeon._sendStageAndSubmit({ tier: "standard", gear: "XHIGH", prompt: "Standard task", outboundKind: "batch_step" });
  assert.equal(neonSent.length, 2);
  assert.equal(neonSent[0].gear, "XHIGH");
  assert.equal(neonSent[1].gear, "HIGH");
  assert.equal(ctrlNeon.state.neonQuotaExhausted, true);
  assert.equal(ctrlNeon.state.activeModel, "4 Carbon");
});

test("test_formatSlashHeader_and_applySlashHeaderToPrompt", () => {
  assert.equal(ModelTierExecutionHelper.formatSlashHeader("4 Neon", "MED"), "/neon med");
  assert.equal(ModelTierExecutionHelper.formatSlashHeader("4 Carbon", "HIGH"), "/carbon high");
  assert.equal(ModelTierExecutionHelper.formatSlashHeader("4 Helium", "LOW"), "/helium low");
  assert.equal(ModelTierExecutionHelper.formatSlashHeader("Gemma E4B", "MED"), "/gemma e4b med");
  assert.equal(ModelTierExecutionHelper.formatSlashHeader("Llama Scout", "NONE"), "/llama scout");
  assert.equal(ModelTierExecutionHelper.formatSlashHeader("Qwen 32B", "HIGH"), "/qwen 32b");
  assert.equal(ModelTierExecutionHelper.formatSlashHeader("Claude Sonnet", "HIGH"), "/claude sonnet high");
  assert.equal(ModelTierExecutionHelper.applySlashHeaderToPrompt("[MED]\nBuild feature", "4 Neon", "MED"), "/neon med\nBuild feature");
  assert.equal(ModelTierExecutionHelper.applySlashHeaderToPrompt("/gemma 31b high\nSummarize", "Llama Scout", "NONE"), "/llama scout\nSummarize");
});

test("test_flow_modelTierPromptsAndDocs80c", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(here, "../../../../..");
  for (const rel of ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "config/prompts/sprint_plan.md"]) {
    const txt = fs.readFileSync(path.join(rootDir, rel), "utf8").replace(/\r\n/g, "\n");
    assert.equal(txt.includes("\x60"), false, rel + " must have zero inline backticks");
    assert.equal(txt.includes("\u2014"), false, rel + " must have zero em-dashes");
    const over80 = txt
      .split("\n")
      .map((ln, idx) => ({ line: idx + 1, len: ln.length }))
      .filter((row) => row.len > 80);
    assert.deepEqual(over80, [], rel + " exceeds 80 columns");
    assert.match(txt, /XHIGH/);
    assert.match(txt, /config\/model_tiers\.json/);
  }
  const sprintPlanTxt = fs.readFileSync(path.join(rootDir, "config/prompts/sprint_plan.md"), "utf8");
  assert.match(sprintPlanTxt, /Tracked vs\. Gitignored/);
  assert.match(sprintPlanTxt, /models --check/);

  const batchStepTxt = fs.readFileSync(path.join(rootDir, "config/prompts/sprint_batch_step.md"), "utf8");
  assert.equal(batchStepTxt.includes("\x60"), false);
  assert.equal(batchStepTxt.includes("\u2014"), false);
  assert.match(batchStepTxt, /\[XHIGH\]/);
  assert.match(batchStepTxt, /config\/model_tiers\.json/);
});

test("test_resolveBaselineModel_routine", () => {
  assert.equal(ModelTierExecutionHelper.resolveBaselineModel({ kind: "impl" }), "4 Neon");
  assert.equal(
    ModelTierExecutionHelper.resolveBaselineModel({ kind: "impl" }, { activeModel: "4 Carbon", isRepair: true }),
    "4 Neon"
  );
  assert.equal(
    ModelTierExecutionHelper.resolveBaselineModel({ baselineModel: "4 Neon" }, { activeModel: "4 Carbon" }),
    "4 Neon"
  );
  assert.equal(
    ModelTierExecutionHelper.resolveBaselineModel({ role: "recon", model: "4 Carbon" }, { activeModel: "4 Carbon" }),
    "4 Neon"
  );
  assert.equal(
    ModelTierExecutionHelper.resolveBaselineModel({ role: "blueprint" }, { activeModel: "4 Carbon" }),
    "4 Neon"
  );
  assert.equal(ModelTierExecutionHelper.resolveBaselineModel({ tier: "frontier" }), "4 Carbon");
  assert.equal(ModelTierExecutionHelper.resolveBaselineModel({ model: "4 Hydrogen" }), "4 Hydrogen");
  assert.equal(
    ModelTierExecutionHelper.resolveBaselineModel({}, { activeModel: "4 Carbon", isRepair: false }),
    "4 Carbon"
  );
});

test("test_resolveBatchRouting_baselineReset", () => {
  const esc = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "mechanical", gear: "MED", prompt: "[MED]\nRepair batch" },
    { activeModel: "4 Neon", baselineModel: "4 Neon", testRepairAttempts: 2 }
  );
  assert.equal(esc.model, "4 Carbon");
  assert.equal(esc.gear, "HIGH");
  assert.equal(esc.escalated, true);
  assert.equal(esc.allowFamilySwitch, true);

  const resetMed = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "mechanical", gear: "MED", prompt: "[MED]\nNext routine batch" },
    { activeModel: "4 Carbon", baselineModel: "4 Neon", repairStrikes: 0 }
  );
  assert.equal(resetMed.baselineReset, true);
  assert.equal(resetMed.allowFamilySwitch, true);
  assert.equal(resetMed.kvAffinityApplied, false);
  assert.equal(resetMed.model, "4 Neon");
  assert.equal(resetMed.gear, "MED");
  assert.equal(resetMed.slashHeader, "/neon med");
  assert.equal(resetMed.prompt, "/neon med\nNext routine batch");

  const resetHigh = ModelTierExecutionHelper.resolveBatchRouting(
    { prompt: "[HIGH]\nNext state-machine batch" },
    { activeModel: "4 Carbon", baselineModel: "4 Neon", repairStrikes: 0 }
  );
  assert.equal(resetHigh.baselineReset, true);
  assert.equal(resetHigh.allowFamilySwitch, true);
  assert.equal(resetHigh.model, "4 Neon");
  assert.equal(resetHigh.gear, "HIGH");
  assert.equal(resetHigh.slashHeader, "/neon high");
  assert.equal(resetHigh.prompt, "/neon high\nNext state-machine batch");

  const quotaPinned = ModelTierExecutionHelper.resolveBatchRouting(
    { tier: "mechanical", gear: "MED", prompt: "[MED]\nQuota locked batch" },
    { activeModel: "4 Carbon", baselineModel: "4 Neon", repairStrikes: 0, neonQuotaExhausted: true }
  );
  assert.equal(quotaPinned.model, "4 Carbon");
  assert.equal(quotaPinned.gear, "HIGH");
});

test("test_resolveBatchRouting_bareGear", () => {
  for (const [tag, expGear, expTier] of [
    ["[LOW]", "LOW", "fast"],
    ["[MED]", "MED", "mechanical"],
    ["[HIGH]", "HIGH", "standard"],
  ]) {
    const unknownPicker = ModelTierExecutionHelper.resolveBatchRouting({
      prompt: `${tag}\nKeep current picker model`,
    });
    assert.equal(unknownPicker.levelOnly, true);
    assert.equal(unknownPicker.allowFamilySwitch, false);
    assert.equal(unknownPicker.model, "");
    assert.equal(unknownPicker.modelSlug, "");
    assert.equal(unknownPicker.slashHeader, "");
    assert.equal(unknownPicker.gear, expGear);
    assert.equal(unknownPicker.tier, expTier);
    assert.equal(unknownPicker.gearTag, tag);
    assert.equal(unknownPicker.promptPrefix, `${tag}\n`);
    assert.equal(unknownPicker.prompt, `${tag}\nKeep current picker model`);

    const activeCarbon = ModelTierExecutionHelper.resolveBatchRouting(
      { prompt: `${tag}\nKeep current Carbon picker` },
      { activeModel: "4 Carbon" }
    );
    assert.equal(activeCarbon.levelOnly, true);
    assert.equal(activeCarbon.allowFamilySwitch, false);
    assert.equal(activeCarbon.model, "4 Carbon");
    assert.equal(activeCarbon.slashHeader, "");
    assert.equal(activeCarbon.gear, expGear);
    assert.equal(activeCarbon.prompt, `${tag}\nKeep current Carbon picker`);
  }
});

test("test_resolveRoutineTier_defaults", () => {
  assert.equal(ModelTierExecutionHelper.resolveRoutineTier({ kind: "impl", role: "seed" }), "mechanical");
  assert.equal(ModelTierExecutionHelper.resolveRoutineTier({ kind: "impl", role: "recon" }), "mechanical");
  assert.equal(ModelTierExecutionHelper.resolveRoutineTier({ kind: "impl", role: "blueprint" }), "standard");
  assert.equal(ModelTierExecutionHelper.resolveRoutineTier({ kind: "impl", role: "state_machine" }), "standard");
  assert.equal(ModelTierExecutionHelper.resolveRoutineTier({ kind: "impl", role: "batch" }), "mechanical");
  assert.equal(ModelTierExecutionHelper.resolveRoutineTier({ kind: "design", role: "seed" }), "standard");
  assert.equal(
    ModelTierExecutionHelper.resolveRoutineTier(
      { kind: "impl", role: "seed" },
      { tierConfig: { routine_defaults: { impl: { seed_tier: "frontier" } } } }
    ),
    "standard"
  );
  assert.equal(
    ModelTierExecutionHelper.resolveBaselineModel({ kind: "impl" }, { activeModel: "4 Carbon", freshChat: true }),
    "4 Neon"
  );
});

test("test_resolveBatchRouting_fresh", () => {
  const recon = ModelTierExecutionHelper.resolveBatchRouting(
    { kind: "impl", role: "recon", prompt: "[MED]\nLocalize target files" },
    { activeModel: "4 Neon" }
  );
  assert.deepEqual([recon.tier, recon.model, recon.gear, recon.allowFamilySwitch, recon.baselineModel], ["mechanical", "4 Carbon", "HIGH", true, "4 Neon"]);
  assert.equal(recon.prompt, "/carbon high\nLocalize target files");

  const reconHigh = ModelTierExecutionHelper.resolveBatchRouting({ kind: "impl", role: "recon", gear: "HIGH" });
  assert.deepEqual([reconHigh.tier, reconHigh.model, reconHigh.gear, reconHigh.slashHeader, reconHigh.baselineModel], ["mechanical", "4 Carbon", "HIGH", "/carbon high", "4 Neon"]);

  const blueprint = ModelTierExecutionHelper.resolveBatchRouting(
    { outboundKind: "discovery_followup", gear: "MED", prompt: "[MED]\nDraft blueprint" },
    { activeModel: "4 Carbon" }
  );
  assert.deepEqual([blueprint.tier, blueprint.model, blueprint.gear, blueprint.allowFamilySwitch, blueprint.baselineModel], ["standard", "4 Neon", "HIGH", true, "4 Neon"]);
  assert.equal(blueprint.prompt, "/neon high\nDraft blueprint");

  const t3FromCarbon = ModelTierExecutionHelper.resolveBatchRouting(
    { role: "batch", prompt: "[MED]\nRun routine batch" },
    { activeModel: "4 Carbon", baselineModel: "4 Neon" }
  );
  assert.deepEqual([t3FromCarbon.tier, t3FromCarbon.model, t3FromCarbon.gear, t3FromCarbon.allowFamilySwitch], ["mechanical", "4 Neon", "MED", true]);
  assert.equal(t3FromCarbon.prompt, "/neon med\nRun routine batch");

  const t3SteadyNeon = ModelTierExecutionHelper.resolveBatchRouting(
    { role: "batch", prompt: "[MED]\nRun batch 2" },
    { activeModel: "4 Neon", baselineModel: "4 Neon" }
  );
  assert.deepEqual([t3SteadyNeon.model, t3SteadyNeon.gear, t3SteadyNeon.slashHeader], ["4 Neon", "MED", "/neon med"]);
});
