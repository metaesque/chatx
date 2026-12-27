import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PromptCatalog } from "../../../../lib/javascript/mxy/core/prompts/PromptCatalog.js";
import { KvCacheLedger } from "../../../../lib/javascript/mxy/chatx/KvCacheLedger.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";

const F5 = "\x60".repeat(5);
const GEMX_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const LARGE_PAD_16KB = "# failure log line padding\n".repeat(620);

class MemSessionStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

test("test_recordAppliedHashes_syncsWorkspace", () => {
  const store = new MemSessionStorage();
  const injector = new PromptAttachmentInjector({
    sessionStore: store,
    pathScopeGetter: () => "/app/chat_hash_sync",
  });
  const wsFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/Widget.js", name: "Widget.js", sha256_12: "111111111111" },
    {
      rel_path: "chatx/chatx_bundle.txt",
      name: "chatx_bundle.txt",
      sha256_12: "aaaaaaaaaaaa",
      manifest_files: [
        { rel_path: "chatx/lib/javascript/mxy/chatx/Widget.js", lines: 20, bytes: 400, sha256_12: "111111111111" },
      ],
    },
  ];
  injector.setWorkspaceFiles(wsFiles);
  injector.recordUploadedFile({
    name: "chatx_bundle.txt",
    rel_path: "chatx/chatx_bundle.txt",
    bytes: 4000,
    sha256_12: "aaaaaaaaaaaa",
    manifestEntries: [
      { rel_path: "chatx/lib/javascript/mxy/chatx/Widget.js", lines: 20, bytes: 400, sha256_12: "111111111111" },
    ],
    isActualUpload: true,
  });

  injector.recordAppliedHashes({
    "./chatx/lib/javascript/mxy/chatx/Widget.js": "222222222222fedcba",
  });

  const ledger = KvCacheLedger.computeLedger(
    [{ turnNumber: 1, attachedChips: ["chatx_bundle.txt"], promptText: "T1", thinking: {}, visibleOutputTokens: 10 }],
    injector.workspaceFiles,
    injector.uploadedRegistry
  );
  assert.equal(ledger.activeBaseHashes["chatx/lib/javascript/mxy/chatx/Widget.js"], "222222222222");
  assert.equal(injector.workspaceFiles[0].sha256_12, "222222222222");
});

test("test_stageLatestTestFailureLog_inlineAndTriage", async () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/PromptAttachmentInjector.js"),
    "utf8"
  );
  assert.equal(/\bMOM\b/.test(src), false, "PromptAttachmentInjector.js must contain zero retired MOM references");

  const m1 = PromptAttachmentInjector.evaluateGearMismatch(
    "[HIGH]\nRun gate 1",
    "Gemini Carbon / Low"
  );
  assert.equal(m1.mismatch, true);

  const trackA = PromptAttachmentInjector.classifyBugTrack(
    { failed_projects: ["tasks"], summary: "FAIL: 0/1" },
    "FAIL: test_math (TestDemo)\nAssertionError: 1 != 2\n"
  );
  assert.equal(trackA.track, "A");
  assert.equal(trackA.recommendedGear, "[MED]");

  const stagedPayloads = [];
  const bridgeOutputCalls = [];
  let bridgeTestOk = false;
  let customTrackB = "";
  const sampleSlices = [
    {
      spec: "tasks/lib/python/mxy/tasks/Demo.py#Demo.compute",
      rel_path: "tasks/lib/python/mxy/tasks/Demo.py",
      start_line: 10,
      end_line: 16,
      error_line: 13,
      content: "    def compute(self, x: int) -> int:\n        return x / 0\n",
    },
  ];
  const fakeBridge = {
    tabId: 77,
    sessionId: "gemx:77",
    chatScope: "/app/chat_inline_77",
    async getPrompts() {
      return {
        ok: true,
        data: {
          prompts: customTrackB
            ? { triage_track_b: { content: customTrackB } }
            : {},
        },
      };
    },
    async getLastTestOutput(prov) {
      bridgeOutputCalls.push(prov);
      return {
        ok: true,
        data: {
          rel_path: "tasks/data/.test_runs/app_chat_inline_77/last_test_output.txt",
          output: bridgeTestOk
            ? "OK\n"
            : "ERROR: test_scan\nLookupError: unknown encoding: =\n",
          traceback_slices: bridgeTestOk ? [] : sampleSlices,
          meta: {
            ok: bridgeTestOk,
            mtime: 1763390000,
            failed_projects: bridgeTestOk ? [] : ["tasks"],
            summary: bridgeTestOk
              ? "PASS: 1/1"
              : "FAIL: 0/1 project(s) passed in 0.41s (todo)",
          },
        },
      };
    },
  };

  const injector = new PromptAttachmentInjector({
    bridge: fakeBridge,
    sessionStore: null,
    getPathScope: () => "/app/chat_inline_77",
    runtimeMessenger: async (msg) => {
      stagedPayloads.push(msg);
      return { ok: true };
    },
  });

  await injector.stageLatestTestFailureLog(null, {
    chatScope: "/app/chat_explicit_91",
    tabId: 91,
    sessionId: "gemx:91",
  });
  assert.deepEqual(bridgeOutputCalls[0], {
    chatScope: "/app/chat_explicit_91",
    tabId: 91,
    sessionId: "gemx:91",
  });
  assert.equal(stagedPayloads.length, 1);
  assert.deepEqual(stagedPayloads[0].fileSpecs, [], "<= 15 KB failure log must stage inline with fileSpecs: []");
  assert.match(stagedPayloads[0].promptSnippet, /^\[HIGH\]/);
  assert.match(stagedPayloads[0].promptSnippet, /INLINE FAILURE LOG OUTPUT/);
  assert.match(stagedPayloads[0].promptSnippet, /LookupError: unknown encoding: =/);
  assert.match(stagedPayloads[0].promptSnippet, /Competing Hypotheses/);
  assert.match(stagedPayloads[0].promptSnippet, /Demo\.py#Demo\.compute/);
  assert.match(stagedPayloads[0].promptSnippet, /return x \/ 0/);

  customTrackB = "CUSTOM EMACS TRACK-B DIRECTIVE: Propose unconstrained [PROBE] steps.";
  bridgeTestOk = true;
  const triageCustom = await injector.stageBugTriageInComposer();
  assert.equal(triageCustom.attachedLog, false);
  assert.deepEqual(bridgeOutputCalls[1], {
    chatScope: "/app/chat_inline_77",
    tabId: 77,
    sessionId: "gemx:77",
  });
  assert.equal(stagedPayloads.length, 2);
  assert.match(stagedPayloads[1].promptText, /CUSTOM EMACS TRACK-B DIRECTIVE/);
});

test("PromptAttachmentInjector disambiguates colliding Quick-Attach basenames and migrates multi-account /u/<N>/app scopes cleanly", async () => {
  const store = new MemSessionStorage();
  let curPath = "/u/1/app";
  const stagedSpecs = [];
  const wsFiles = [
    { rel_path: "AGENTS.md", name: "AGENTS.md", bytes: 3810, sha256_12: "root_ag_sha1" },
    { rel_path: "tasks/docs/AGENTS.md", name: "AGENTS.md", bytes: 1277, sha256_12: "todo_ag_sha2" },
  ];
  const filesByRel = {
    "AGENTS.md": { rel_path: "AGENTS.md", name: "AGENTS.md", bytes: 3810, sha256_12: "root_ag_sha1", content: "# Root\n" },
    "tasks/docs/AGENTS.md": { rel_path: "tasks/docs/AGENTS.md", name: "AGENTS.md", bytes: 1277, sha256_12: "todo_ag_sha2", content: "# Todo\n" },
  };

  const injector = new PromptAttachmentInjector({
    sessionStore: store,
    getPathScope: () => curPath,
    workspaceFiles: wsFiles,
    bridge: { async readWorkspaceFile(relP) { return { ok: true, data: filesByRel[relP] }; } },
    runtimeMessenger: async (msg) => { stagedSpecs.push(msg.fileSpecs[0]); return { ok: true }; },
  });

  await injector.stageFileFromBridge("AGENTS.md");
  await injector.stageFileFromBridge("tasks/docs/AGENTS.md");
  assert.equal(stagedSpecs[0].safeName, "AGENTS.md");
  assert.equal(stagedSpecs[1].safeName, "tasks__docs__AGENTS.md");

  curPath = "/u/1/app/chat_abc";
  injector.syncSessionScopeIfChanged();
  assert.equal(store.getItem("wmcGemxUploads_v1::/u/1/app"), null);
  assert.ok(store.getItem("wmcGemxUploads_v1::/u/1/app/chat_abc"));
});

test("expandTemplateVars hydrates {{UPPER_SNAKE}} and {{FIVE_TICKS}} in a single simultaneous pass without re-expansion", () => {
  const template =
    "[{{GEAR}}]\n{{FIVE_TICKS}}text\n{{ERROR_SUMMARY}}\n{{FIVE_TICKS}}\nKeep {{UNRESOLVED_PLACEHOLDER}} intact.";
  const maliciousError =
    "SyntaxError near {{GEAR}}, {{FIVE_TICKS}}, {{SNIPPET:foo}}, and regex tokens $& $$ $1 $` $'";
  const out = PromptAttachmentInjector.expandTemplateVars(template, {
    GEAR: "MED",
    ERROR_SUMMARY: maliciousError,
  });
  assert.ok(out.startsWith(`[MED]\n${F5}text\n`));
  assert.ok(out.includes(maliciousError));
  assert.ok(out.endsWith("Keep {{UNRESOLVED_PLACEHOLDER}} intact."));
});

test("buildSprintTestRepairSpec inlines <= 15360B logs with fileSpecs: [] and attaches > 15360B logs while isolating repair KV chips", () => {
  const localizedMeta = {
    failed_projects: ["chatx"],
    summary: "FAIL: 0/1 project(s) passed in 0.25s (gemx)",
  };
  const exact15KbLog = "x".repeat(15360);
  const over15KbLog = "not ok 1 - TestDemo\nAssertionError: 1 !== 2\n" + "y".repeat(15361);
  const tbSlices = [
    {
      spec: "chatx/lib/javascript/mxy/chatx/Widget.js#Widget.calc",
      rel_path: "chatx/lib/javascript/mxy/chatx/Widget.js",
      start_line: 4,
      end_line: 8,
      error_line: 6,
      content: "  calc() {\n    return 1;\n  }\n",
    },
  ];

  // 1. Exact 15360-byte boundary inlines inside fenced block and emits fileSpecs: []
  const inlineBoundarySpec = PromptAttachmentInjector.buildSprintTestRepairSpec({
    batchId: "4B",
    attempt: 1,
    gateLabel: "Batch 4B",
    testMeta: localizedMeta,
    logText: exact15KbLog,
    tracebackSlices: tbSlices,
  });
  assert.equal(inlineBoundarySpec.inlined, true);
  assert.equal(inlineBoundarySpec.deduplicated, false);
  assert.equal(inlineBoundarySpec.fileSpec, null);
  assert.deepEqual(inlineBoundarySpec.fileSpecs, []);
  assert.equal(inlineBoundarySpec.maxAttempts, 2);
  assert.equal(inlineBoundarySpec.bugTrack, "A");
  assert.equal(inlineBoundarySpec.gear, "MED");
  assert.match(inlineBoundarySpec.prompt, /INLINE FAILURE LOG OUTPUT/);
  assert.match(inlineBoundarySpec.prompt, /Widget\.js#Widget\.calc/);

  // 2. > 15360-byte failure log attaches as deduplicatable fileSpec
  const defaultSpec = PromptAttachmentInjector.buildSprintTestRepairSpec({
    batchId: "4B",
    attempt: 1,
    gateLabel: "Batch 4B",
    testMeta: localizedMeta,
    logText: over15KbLog,
    tracebackSlices: tbSlices,
  });
  assert.equal(defaultSpec.inlined, false);
  assert.equal(defaultSpec.deduplicated, false);
  assert.equal(defaultSpec.fileSpecs.length, 1);
  assert.match(defaultSpec.prompt, /1\/2/);
  assert.match(defaultSpec.prompt, /Widget\.js#Widget\.calc/);

  const defaultTry2 = PromptAttachmentInjector.buildSprintTestRepairSpec({
    batchId: "4B",
    attempt: 2,
    gateLabel: "Batch 4B",
    testMeta: localizedMeta,
    logText: over15KbLog,
    tracebackSlices: tbSlices,
  });
  assert.equal(defaultTry2.maxAttempts, 2);
  assert.equal(defaultTry2.bugTrack, "B");
  assert.equal(defaultTry2.gear, "HIGH");
  assert.match(defaultTry2.prompt, /2\/2/);

  const customTemplates = {
    triage_track_b: "CUSTOM_TRACK_B_PROTOCOL",
    sprint_repair_tests:
      "[{{GEAR}}]\nGATE={{GATE_LABEL}} ATTEMPT={{REPAIR_ATTEMPT}}/{{MAX_REPAIR_ATTEMPTS}} TRACK={{BUG_TRACK}} LOG={{LOG_ATTACHMENT_NAME}}\n{{TRACK_DIRECTIVE}}{{TRACEBACK_SLICES_SECTION}}",
  };
  const try2 = PromptAttachmentInjector.buildSprintTestRepairSpec({
    batchId: "4B",
    attempt: 2,
    maxAttempts: 3,
    gateLabel: "Batch 4B",
    testMeta: localizedMeta,
    logText: over15KbLog,
    tracebackSlices: tbSlices,
    customTemplates,
  });
  assert.equal(try2.bugTrack, "B");
  assert.equal(try2.gear, "HIGH");
  assert.match(try2.prompt, /ATTEMPT=2\/3 TRACK=B/);
  assert.match(try2.prompt, /CUSTOM_TRACK_B_PROTOCOL/);
  assert.match(try2.prompt, /Widget\.js#Widget\.calc/);

  const injector = new PromptAttachmentInjector({ sessionStore: null });
  injector.recordSprintFailureLog({
    uploadName: defaultSpec.uploadName,
    content: over15KbLog,
    mtime: 1000,
  });
  const ledger = KvCacheLedger.computeLedger(
    [
      {
        turnNumber: 1,
        attachedChips: [defaultSpec.uploadName],
        promptText: defaultSpec.prompt,
        promptGear: "MED",
        promptPreview: "Repair 1",
        thinking: { thoughtTokens: 400 },
        visibleOutputTokens: 300,
        outputCeilingPct: 1.1,
      },
    ],
    [],
    injector.uploadedRegistry
  );
  assert.equal(ledger.kvFiles.length, 1);
  assert.equal(ledger.kvFiles[0].relPath, null);
  assert.deepEqual(ledger.activeBaseHashes, {});
});

test("Sprint 2C-R3/R5: >15 KB logs deduplicate identical SHA-12 attachments and cite existing filenames, while <=15 KB logs inline directly", async () => {
  const stagedCalls = [];
  let currentLog = "FAIL: TestWidget\nAssertionError: 42 !== 99\n" + LARGE_PAD_16KB;
  let currentScope = "/app/chat_dedup_1";

  const injector = new PromptAttachmentInjector({
    sessionStore: new MemSessionStorage(),
    getPathScope: () => currentScope,
    bridge: {
      async getPrompts() {
        return { ok: true, data: { prompts: {} } };
      },
      async getLastTestOutput() {
        return {
          ok: true,
          data: {
            rel_path: "tasks/data/last_test_output.txt",
            output: currentLog,
            traceback_slices: [],
            meta: { ok: false, mtime: 1765000100, failed_projects: ["chatx"], summary: "FAIL: 0/1" },
          },
        };
      },
    },
    runtimeMessenger: async (msg) => {
      stagedCalls.push(msg);
      return { ok: true };
    },
  });

  const try1 = PromptAttachmentInjector.buildSprintTestRepairSpec({
    batchId: "B3",
    attempt: 1,
    gateLabel: "Batch B3",
    testMeta: { failed_projects: ["chatx"], summary: "FAIL: 0/1" },
    logText: currentLog,
    dedupSources: { injector },
  });
  assert.equal(try1.inlined, false);
  assert.equal(try1.deduplicated, false);
  assert.equal(try1.fileSpecs.length, 1);
  injector.recordSprintFailureLog({
    uploadName: try1.uploadName,
    batchId: "B3",
    attempt: 1,
    content: currentLog,
    logSha12: try1.sha12,
  });

  const try2Dup = PromptAttachmentInjector.buildSprintTestRepairSpec({
    batchId: "B3",
    attempt: 2,
    gateLabel: "Batch B3",
    testMeta: { failed_projects: ["chatx"], summary: "FAIL: 0/1" },
    logText: currentLog,
    dedupSources: { injector },
  });
  assert.equal(try2Dup.inlined, false);
  assert.equal(try2Dup.deduplicated, true);
  assert.deepEqual(try2Dup.fileSpecs, []);
  assert.equal(try2Dup.fileSpec, null);
  assert.equal(try2Dup.uploadName, "last_test_output_B3_try1.txt");
  assert.match(try2Dup.prompt, /Already attached in this chat is .*last_test_output_B3_try1\.txt/);

  const triageRes = await injector.stageBugTriageInComposer();
  assert.equal(triageRes.attachedLog, false);
  assert.equal(triageRes.deduplicatedLog, true);
  assert.equal(triageRes.logFileName, "last_test_output_B3_try1.txt");
  assert.deepEqual(stagedCalls[0].fileSpecs, []);
  assert.match(stagedCalls[0].promptSnippet, /Already attached in this chat is last_test_output_B3_try1\.txt/);

  await injector.stageLatestTestFailureLog();
  assert.deepEqual(stagedCalls[1].fileSpecs, []);
  assert.match(stagedCalls[1].promptSnippet, /Already attached in this chat is last_test_output_B3_try1\.txt/);

  currentLog = "FAIL: TestWidget\nTypeError: undefined is not a function\n" + LARGE_PAD_16KB;
  const triageFresh = await injector.stageBugTriageInComposer();
  assert.equal(triageFresh.attachedLog, true);
  assert.equal(triageFresh.deduplicatedLog, false);
  assert.equal(stagedCalls[2].fileSpecs.length, 1);
  assert.equal(stagedCalls[2].fileSpecs[0].safeName, "last_test_output.txt");

  currentScope = "/app/chat_dedup_2";
  const triageNewChat = await injector.stageBugTriageInComposer();
  assert.equal(triageNewChat.attachedLog, true);
  assert.equal(stagedCalls[3].fileSpecs.length, 1);

  currentLog = "FAIL: SmallInlineCase\nAssertionError: expected true\n";
  const triageInline = await injector.stageBugTriageInComposer();
  assert.equal(triageInline.attachedLog, false);
  assert.equal(triageInline.inlinedLog, true);
  assert.deepEqual(stagedCalls[4].fileSpecs, []);
  assert.match(stagedCalls[4].promptSnippet, /SmallInlineCase/);
});

test("Sprint 2C-R4b B2: recordUploadedFile clears stale appliedShaByRel on newer rel_path, unambiguous basename, or pack upload without clearing ambiguous basenames", () => {
  const store = new MemSessionStorage();
  const wsFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/SoloWidget.js", name: "SoloWidget.js", bytes: 420, sha256_12: "333333333333" },
    { rel_path: "chatx/data/gemx_defaults.json", name: "gemx_defaults.json", bytes: 300, sha256_12: "555555555555" },
    { rel_path: "AGENTS.md", name: "AGENTS.md", bytes: 900, sha256_12: "aaaaaaaaaaaa" },
    { rel_path: "chatx/docs/AGENTS.md", name: "AGENTS.md", bytes: 500, sha256_12: "bbbbbbbbbbbb" },
  ];
  const injector = new PromptAttachmentInjector({
    sessionStore: store,
    getPathScope: () => "/app/chat_reupload",
    workspaceFiles: wsFiles,
  });

  injector.recordUploadedFile({
    name: "seed_pack.txt",
    bytes: 2048,
    mtime: 1000,
    manifest_files: [
      { rel_path: "chatx/lib/javascript/mxy/chatx/SoloWidget.js", lines: 20, bytes: 400, sha256_12: "111111111111" },
      { rel_path: "chatx/data/gemx_defaults.json", lines: 12, bytes: 300, sha256_12: "555555555555" },
      { rel_path: "AGENTS.md", lines: 30, bytes: 900, sha256_12: "aaaaaaaaaaaa" },
      { rel_path: "chatx/docs/AGENTS.md", lines: 15, bytes: 500, sha256_12: "bbbbbbbbbbbb" },
    ],
  });
  injector.recordAppliedHashes({
    "chatx/lib/javascript/mxy/chatx/SoloWidget.js": "222222222222",
    "chatx/data/gemx_defaults.json": "666666666666",
    "AGENTS.md": "aaaa22222222",
    "chatx/docs/AGENTS.md": "bbbb22222222",
  });
  assert.equal(injector.uploadedRegistry.appliedShaByRel.get("chatx/lib/javascript/mxy/chatx/SoloWidget.js"), "222222222222");

  const reupSolo = injector.recordUploadedFile({
    name: "SoloWidget.js",
    bytes: 460,
    mtime: 1010,
    sha256_12: "444444444444",
    isActualUpload: true,
  });
  assert.equal(reupSolo.rel_path, "chatx/lib/javascript/mxy/chatx/SoloWidget.js");
  assert.equal(injector.uploadedRegistry.appliedShaByRel.has("chatx/lib/javascript/mxy/chatx/SoloWidget.js"), false);

  const ledgerAfterSolo = KvCacheLedger.computeLedger(
    [
      { turnNumber: 1, attachedChips: ["seed_pack.txt"], promptText: "T1", thinking: {}, visibleOutputTokens: 10 },
      { turnNumber: 2, attachedChips: ["SoloWidget.js"], promptText: "T2 manual re-upload", thinking: {}, visibleOutputTokens: 10 },
    ],
    wsFiles,
    injector.uploadedRegistry
  );
  assert.equal(ledgerAfterSolo.activeBaseHashes["chatx/lib/javascript/mxy/chatx/SoloWidget.js"], "444444444444");

  injector.recordUploadedFile({
    name: "AGENTS.md",
    bytes: 999,
    mtime: 1020,
    sha256_12: "deadbeefcafe",
    isActualUpload: true,
  });
  assert.equal(injector.uploadedRegistry.appliedShaByRel.get("AGENTS.md"), "aaaa22222222");
  assert.equal(injector.uploadedRegistry.appliedShaByRel.get("chatx/docs/AGENTS.md"), "bbbb22222222");

  const reupDisambig = injector.recordUploadedFile({
    name: "AGENTS.md",
    uploadName: "chatx__docs__AGENTS.md",
    bytes: 520,
    mtime: 1030,
    sha256_12: "bbbb33333333",
    isActualUpload: true,
  });
  assert.equal(reupDisambig.rel_path, "chatx/docs/AGENTS.md");
  assert.equal(injector.uploadedRegistry.appliedShaByRel.get("AGENTS.md"), "aaaa22222222");
  assert.equal(injector.uploadedRegistry.appliedShaByRel.has("chatx/docs/AGENTS.md"), false);

  const reupJsonWrapper = injector.recordUploadedFile({
    name: "gemx_defaults.json.txt",
    bytes: 312,
    mtime: 1040,
    sha256_12: "777777777777",
    isActualUpload: true,
  });
  assert.equal(reupJsonWrapper.rel_path, "chatx/data/gemx_defaults.json");
  assert.equal(injector.uploadedRegistry.appliedShaByRel.has("chatx/data/gemx_defaults.json"), false);
});

test("test_fallbackPrompts_patchFirstZeroTicks", () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/PromptAttachmentInjector.js"),
    "utf8"
  );
  assert.equal(src.includes("DEFAULT_TRACK_A_BODY"), false);
  assert.equal(src.includes("DEFAULT_TRACK_B_BODY"), false);

  const fallbacks = PromptAttachmentInjector.FALLBACK_PROMPT_TEMPLATES;
  const zeroTickKeys = [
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
  ];
  for (const key of zeroTickKeys) {
    assert.ok(fallbacks[key].length > 0, `Catalog fallback ${key} must be non-empty`);
    assert.equal(fallbacks[key].includes("\x60"), false, `Catalog template ${key} must contain zero inline backticks`);
  }
  for (const [key, raw] of Object.entries(fallbacks)) {
    const hasRetiredFileOnlyRule =
      /Emit 100% complete \[FILE:/i.test(raw) && !raw.includes("[PATCH:");
    assert.equal(
      hasRetiredFileOnlyRule,
      false,
      `Catalog template ${key} must not contain retired FILE-only emission rule`
    );
  }
  const renderedStep = PromptAttachmentInjector.renderPromptTemplate("sprint_batch_step", {
    GEAR: "MED",
    BATCH_ID: "B4",
    BATCH_INDEX: 4,
    BATCH_TOTAL: 5,
    BATCH_TITLE: "Prompt Upgrades",
    SPRINT_ID: "P2.6",
    SPRINT_TITLE: "Velocity Engine Part 2",
    BYTE_CEILING_HINT: "<= 35-45 KB",
    EXPECTED_FILES_BULLETS: "  - config/prompts/sprint_batch_step.md",
    BATCH_PROMPT: "Upgrade prompts.",
  });
  assert.match(renderedStep, /COMPACT 6-LINE VERBATIM PATCH HEADER SYNTAX REFERENCE/);
  assert.match(renderedStep, /@@ replace/);
  assert.match(renderedStep, /H1 >> H2/);
  assert.match(renderedStep, /1:1 lib\/ counterparts are (?:already )?hydrated/);
  assert.match(renderedStep, /Path\(tmp\)\.resolve\(\)/);
  assert.match(renderedStep, /== 0/);
});

test("test_stageSpecsInComposer_nonDestructive", async () => {
  let clearCalls = 0;
  const preFillCalls = [];
  const mwCalls = [];
  const prevWin = globalThis.window;
  globalThis.window = {
    __WMC_GEMINI_RUNTIME__: {
      async clearPromptEditor() {
        clearCalls += 1;
      },
      async injectPromptPreFillOnly(txt, opts) {
        preFillCalls.push({ txt, opts });
      },
      async attachAndPopulateOrSendInMainWorld(payload) {
        mwCalls.push(payload);
        return { ok: true, staged: true, appended: !payload.replaceDraft };
      },
    },
  };
  try {
    const mwInjector = new PromptAttachmentInjector({
      sessionStore: new MemSessionStorage(),
      getPathScope: () => "/app/non_destructive_mw",
    });
    await mwInjector.stageRetryPromptInComposer("### [PROBE] Output\nok");
    assert.equal(clearCalls, 0);
    assert.equal(preFillCalls.length, 1);
    assert.equal(preFillCalls[0].opts.replaceDraft, false);

    await mwInjector.stageRetryPromptInComposer("[MED]\nReplaced bot prompt", {
      replaceDraft: true,
      expectedExistingPrompt: "[HIGH]\nOld bot prompt",
    });
    assert.equal(clearCalls, 0);
    assert.equal(preFillCalls[1].opts.replaceDraft, true);
    assert.equal(preFillCalls[1].opts.expectedExistingPrompt, "[HIGH]\nOld bot prompt");

    await mwInjector.stageSpecsInComposer([{ name: "read_pack.txt", content: "slice" }], "### [READ] Results");
    assert.equal(clearCalls, 0);
    assert.equal(mwCalls.length, 1);
    assert.equal(mwCalls[0].shouldSend, false);
    assert.equal(mwCalls[0].replaceDraft, false);

    const relayedMsgs = [];
    const relayInjector = new PromptAttachmentInjector({
      sessionStore: new MemSessionStorage(),
      getPathScope: () => "/app/non_destructive_relay",
      runtimeMessenger: async (m) => {
        relayedMsgs.push(m);
        return { ok: true };
      },
    });
    await relayInjector.stageRetryPromptInComposer("Retry prompt", {
      replaceDraft: true,
      expectedExistingPrompt: "Prior bot",
    });
    await relayInjector.stageSpecsInComposer([], "Probe output");
    assert.equal(relayedMsgs[0].replaceDraft, true);
    assert.equal(relayedMsgs[0].expectedExistingPrompt, "Prior bot");
    assert.equal(relayedMsgs[1].replaceDraft, undefined);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test("test_committedUploadNames_persistAndScope", () => {
  const store = new MemSessionStorage();
  let curScope = "/u/1/app";
  const injector = new PromptAttachmentInjector({
    sessionStore: store,
    getPathScope: () => curScope,
  });

  injector._recordCommittedUploads([
    { turnNumber: 1, isStreaming: false, attachedChips: ["seed_flow_fix_v2.txt", "manifest.json"] },
    { turnNumber: 2, isStreaming: false, explicitErrorText: "An error occurred", attachedChips: ["wiped_turn2.txt"] },
    { name: "sp_flow_b1.txt", safeName: "sp_flow_b1.txt" },
  ]);
  assert.equal(injector.committedUploadNames.has("seed_flow_fix_v2.txt"), true);
  assert.equal(injector.committedUploadNames.has("manifest.json"), true);
  assert.equal(injector.committedUploadNames.has("manifest.json.txt"), true);
  assert.equal(injector.committedUploadNames.has("sp_flow_b1.txt"), true);
  assert.equal(injector.committedUploadNames.has("wiped_turn2.txt"), false);

  // Promote /u/1/app -> /u/1/app/chat_vs and verify sessionStorage survival across virtual-scroll unmount
  curScope = "/u/1/app/chat_vs";
  injector.syncSessionScopeIfChanged();
  assert.equal(store.getItem("wmcGemxUploads_v1::/u/1/app"), null);

  const reloaded = new PromptAttachmentInjector({
    sessionStore: store,
    getPathScope: () => curScope,
  });
  assert.equal(reloaded.committedUploadNames.has("seed_flow_fix_v2.txt"), true);
  assert.equal(reloaded.committedUploadNames.has("sp_flow_b1.txt"), true);

  // Switching to an unrelated chat isolates committedUploadNames cleanly
  curScope = "/u/1/app/other_chat";
  reloaded.syncSessionScopeIfChanged();
  assert.equal(reloaded.committedUploadNames.size, 0);

  curScope = "/u/1/app/chat_vs";
  reloaded.syncSessionScopeIfChanged();
  assert.equal(reloaded.committedUploadNames.has("sp_flow_b1.txt"), true);
});

test("test_refreshCanonicalPrompts_preloadsMv3", async () => {
  const prevChrome = globalThis.chrome, prevFetch = globalThis.fetch;
  let fetchedUrl = "";
  PromptCatalog.resetCache();
  globalThis.chrome = { runtime: { getURL: (rel) => `chrome-extension://gemxmv3/${rel}` } };
  globalThis.fetch = async (url) => {
    fetchedUrl = String(url);
    return {
      ok: true, status: 200,
      async json() {
        return {
          schema_version: 1, profiles: {}, snippets: {},
          prompts: { sprint_part_continue: { content: "[{{GEAR}}] MV3 Catalog Part {{NEXT_PART}}/{{TOTAL_PARTS}} for {{REL_PATH}}" } },
        };
      },
    };
  };
  try {
    const offlineInjector = new PromptAttachmentInjector({ sessionStore: null, bridge: null });
    await offlineInjector.refreshCanonicalPrompts();
    assert.equal(fetchedUrl, "chrome-extension://gemxmv3/data/prompts_catalog.json");
    assert.equal(offlineInjector.renderPrompt("sprint_part_continue", { GEAR: "MED", NEXT_PART: 2, TOTAL_PARTS: 3, REL_PATH: "gemx/Foo.js" }), "[MED] MV3 Catalog Part 2/3 for gemx/Foo.js");
  } finally {
    PromptCatalog.resetCache();
    if (prevChrome === undefined) delete globalThis.chrome; else globalThis.chrome = prevChrome;
    if (prevFetch === undefined) delete globalThis.fetch; else globalThis.fetch = prevFetch;
  }
});

test("test_stageSpecsInComposer_failOpen", async () => {
  let reply = { ok: true, staged: true, sent: true, failOpenUnverified: true, pickerWarning: "Warning: [HIGH] picker unverified [pillText='4 Carbon', menuFound=false, activeSlot=1]" };
  const injector = new PromptAttachmentInjector({ sessionStore: null, runtimeMessenger: async () => reply });
  const okFo = await injector.stageSpecsInComposer([], "[HIGH]\nInteractive prompt", { shouldSend: true, gear: "HIGH" });
  assert.deepEqual([okFo.ok, okFo.sent, okFo.failOpenUnverified], [true, true, true]);
  assert.equal(okFo.pickerWarning.includes("activeSlot=1"), true);

  reply = { ok: false, staged: true, statusCode: "UNVERIFIED_PICKER_UI", quotaDowngraded: false, pillText: "4 Carbon", pillMounted: true, menuFound: false, activeSlot: "2", error: "picker UI unverified" };
  await assert.rejects(() => injector.stageSpecsInComposer([], "[HIGH]\nMounted pill interactive", { shouldSend: true, gear: "HIGH" }), /picker UI unverified/);
  await assert.rejects(() => injector.stageSpecsInComposer([], "/neon high\nExplicit switch", { shouldSend: true, gear: "HIGH" }), /picker UI unverified/);
  await assert.rejects(() => injector.stageSpecsInComposer([], "[HIGH]\nYOLO worker", { shouldSend: true, gear: "HIGH", isSprintTurn: true }), /picker UI unverified/);
  reply = { ok: false, statusCode: "QUOTA_DOWNGRADED", quotaDowngraded: true, error: "quota wall" };
  await assert.rejects(() => injector.stageSpecsInComposer([], "[HIGH]\nQuota hit", { shouldSend: true, gear: "HIGH" }), /quota wall/);
});

test("test_stageLatestTestFailureLog_provenance", async () => {
  const calls = [];
  const injector = new PromptAttachmentInjector({
    sessionStore: null,
    getPathScope: () => "/app/live_promoted",
    bridge: { tabId: 19, sessionId: "gemx:19", async getPrompts() { return { ok: true, data: { prompts: {} } }; }, async getLastTestOutput(p) { calls.push(p); return { ok: true, data: { output: "FAIL: x\n", meta: { ok: false, failed_projects: ["chatx"] }, traceback_slices: [] } }; } },
    runtimeMessenger: async () => ({ ok: true }),
  });
  await injector.stageLatestTestFailureLog(null, { meta: { origin_chat_scope: "/app/scoped_55", origin_tab_id: 55, origin_session_id: "gemx:55" }, pathname: "/app/live_promoted" });
  assert.deepEqual(calls[0], { chatScope: "/app/scoped_55", tabId: 55, sessionId: "gemx:55" });
  await injector.stageLatestTestFailureLog(null, { meta: { chat_scope: "/app" }, pathname: "/app/live_promoted" });
  assert.deepEqual(calls[1], { chatScope: "/app/live_promoted", tabId: 19, sessionId: "gemx:19" });
});
