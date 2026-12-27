import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { RetryDraftFormatter } from "../../../../lib/javascript/mxy/chatx/RetryDraftFormatter.js";

const F5 = "\x60".repeat(5);

test("test_isCannedErrorText_detectsGeminiSaid", () => {
  assert.equal(
    RetryDraftFormatter.isCannedErrorText("Gemini said I encountered an error doing what you asked. Could you try again?"),
    true
  );
  assert.equal(RetryDraftFormatter.isCannedErrorText("An error occurred"), true);
  assert.equal(RetryDraftFormatter.isCannedErrorText("Something went wrong."), true);
  assert.equal(RetryDraftFormatter.isCannedErrorText("Root cause verified in SprintHudRenderer."), false);
});

test("test_hasUnclosedModeBTag_detectsTags", () => {
  assert.equal(RetryDraftFormatter.hasUnclosedModeBTag("Short heading only."), false);
  assert.equal(
    RetryDraftFormatter.hasUnclosedModeBTag("[FILE:chatx/lib/A.js]\nexport const a = 1;"),
    true
  );
  assert.equal(
    RetryDraftFormatter.hasUnclosedModeBTag(F5 + "text\n[PATCH:chatx/lib/A.js]\n@@ replace A.x"),
    true
  );
  assert.equal(
    RetryDraftFormatter.hasUnclosedModeBTag("[READ]\nchatx/lib/A.js\n[/READ]"),
    false
  );
});

test("test_buildRetryDraft_shortStubCleanResend", () => {
  const prompt = "[HIGH]\n# ARCH-SWEEP-GEMX\nInspect SprintHudRenderer.js";
  const emptyResend = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: prompt,
    preCodeProse: "",
    reasonCode: "EXPLICIT_ERROR",
  });
  assert.equal(emptyResend, prompt);

  const geminiSaidResend = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: prompt,
    preCodeProse: "Gemini said I encountered an error doing what you asked. Could you try again?",
    reasonCode: "EXPLICIT_ERROR",
  });
  assert.equal(geminiSaidResend, prompt);

  const shortStubResend = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: prompt,
    preCodeProse: "Short pre-fence stub under 160 chars without tags.",
    reasonCode: "MISSING_ACTION_BAR",
  });
  assert.equal(shortStubResend, prompt);
  assert.equal(shortStubResend.includes("IMPORTANT:"), false);
  assert.equal(RetryDraftFormatter.buildRetryDraft({}), "");
});

test("test_buildRetryDraft_unclosedTagPreserved", () => {
  const partialTag = "[PATCH:chatx/lib/A.js]\n@@ replace A.run\n  run() { return 1;";
  const draft = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: "[MED]\nAUTO-SPRINT BATCH B1-retry-draft",
    preCodeProse: partialTag,
    batchId: "B1-retry-draft",
    reasonCode: "UNCLOSED_CAPTURE_TAG",
    reasonLabel: "Truncated mid-block (unclosed [PATCH:chatx/lib/A.js])",
  });
  assert.ok(draft.includes("Truncated mid-block (unclosed [PATCH:chatx/lib/A.js])"));
  assert.ok(draft.includes("Please emit Batch B1-retry-draft."));
  assert.ok(draft.endsWith(partialTag));
  assert.equal(draft.includes("started creating some [FILE] blocks"), false);
});

test("test_buildRetryDraft_longProseTruthful", () => {
  const longProse =
    "1. Audited SprintHudRenderer.js and mapped cohesive view seams across PlanCard, BatchTable, and ManualActions. " +
    "2. Verified ModelTierExecutionHelper routing outputs lowercase family/model/level tokens cleanly.";
  assert.ok(longProse.length >= RetryDraftFormatter.MIN_PRESERVED_PROSE_CHARS);

  const draft = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: "[HIGH]\nDecompose SprintHudRenderer.js",
    preCodeProse: longProse,
    reasonCode: "STOPPED_RESPONSE_STALL",
    reasonLabel: 'Server-severed stream ("You stopped this response")',
    batchId: "B5-slim-renderer",
  });
  assert.ok(draft.includes('Server-severed stream ("You stopped this response")'));
  assert.ok(draft.includes("Please emit Batch B5-slim-renderer."));
  assert.ok(draft.endsWith(longProse));
  assert.equal(draft.includes("started creating some [FILE] blocks"), false);
  assert.equal(draft.includes('timed out with "An error occurred"'), false);

  const stage0Draft = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: "[HIGH]\n# ARCH-SWEEP-GEMX\nLocate files",
    preCodeProse: longProse,
    reasonCode: "MISSING_ACTION_BAR",
    isStage0Discovery: true,
  });
  assert.ok(stage0Draft.includes("an aborted stream"));
  assert.ok(stage0Draft.includes("Stage-0 discovery [READ]/[PROBE] block or Turn-2 [SPRINT] manifest"));
  assert.equal(stage0Draft.includes("started creating some [FILE] blocks"), false);
});

test("test_buildRetryDraft_thoughtsAndRefusal", () => {
  const thoughtDraft = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: "[MED]\nBuildMod",
    preCodeProse: "",
    thoughtSummary: "Inspect imports -> Plan patch",
    batchId: "B2",
    reasonCode: "EXPLICIT_ERROR",
  });
  assert.ok(thoughtDraft.includes("a stream error"));
  assert.ok(thoughtDraft.includes("Inspect imports -> Plan patch"));
  assert.ok(thoughtDraft.endsWith("Please emit Batch B2."));
  assert.equal(thoughtDraft.includes("pasted below"), false);

  const refusalDraft = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: "/neon high\nAUTO-SPRINT BATCH B1",
    refusalStub: true,
    batchId: "B1",
  });
  assert.equal(refusalDraft.startsWith("/neon high\n"), true);
  assert.equal(refusalDraft.includes("/carbon high"), false);
  assert.ok(refusalDraft.includes("Please emit Batch B1."));

  const corpusRefusalDraft = RetryDraftFormatter.buildRetryDraft({
    originalPrompt: "/neon med\nTranscribe chunk 02",
    refusalStub: true,
    sprintController: { state: { plan: { kind: "corpus" } } },
  });
  assert.equal(corpusRefusalDraft.startsWith("/neon med\n"), true);
  assert.equal(corpusRefusalDraft.includes("/carbon high"), false);
  assert.equal(corpusRefusalDraft.includes("PATCH"), false);
  assert.ok(corpusRefusalDraft.includes("requested corpus deliverables"));

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/RetryDraftFormatter.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "RetryDraftFormatter.js"),
    []
  );
});

test("test_isCannedErrorText_neonStub", () => {
  const neonStub = "I seem to be encountering an error. Can I try something else for you?";
  assert.equal(RetryDraftFormatter.isCannedErrorText(neonStub), true);
  assert.equal(RetryDraftFormatter.isCannedErrorText(`Gemini said\n${neonStub}`), true);
  assert.equal(RetryDraftFormatter.stripCannedErrorLines(neonStub), "");
  assert.equal(
    RetryDraftFormatter.stripCannedErrorLines(`Verified root cause.\n${neonStub}`),
    "Verified root cause."
  );
  assert.equal(RetryDraftFormatter.isShortWipedStub(neonStub), true);

  const retryTplPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../../config/prompts/retry_aborted_with_draft.md"
  );
  const retryTpl = fs.readFileSync(retryTplPath, "utf8");
  assert.equal(retryTpl.includes("{{ORIGINAL_PROMPT}}"), true);
  assert.equal(retryTpl.includes("{{EMIT_TARGET_SENTENCE}}"), true);
  assert.equal(retryTpl.includes("{{PRE_CODE_PROSE}}"), true);
  assert.equal(retryTpl.includes("\x60"), false);
  assert.equal(retryTpl.includes("\u2014"), false);
});
