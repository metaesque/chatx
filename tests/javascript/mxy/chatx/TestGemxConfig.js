import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import {
  findJsDocViolationsInSource,
  checkJsDocCoverage,
} from "../../../../bin/check_chatx.js";
test("test_syncVersion1132_and_quotaThresholds", () => {
  const expectedVer = JSON.parse(
    fs.readFileSync(new URL("../../../../manifest.json", import.meta.url), "utf8")
  ).version;
  assert.match(expectedVer, /^\d+\.\d+\.\d+$/);
  assert.equal(GemxConfig.syncVersion1132(), expectedVer);
  assert.equal(GemxConfig.FALLBACK_VERSION, expectedVer);
  assert.equal(Object.isFrozen(GemxConfig.QUOTA), true);
  assert.equal(GemxConfig.QUOTA.FIVE_HOUR_PAUSE_PCT, 92);
  assert.equal(GemxConfig.QUOTA.WEEKLY_PAUSE_PCT, 90);
  assert.equal(GemxConfig.QUOTA.PER_STREAM_RESERVATION_PCT, 2);
  assert.equal(GemxConfig.QUOTA.AUTO_STREAM_LOCK_FIVE_HOUR_PCT, 75);
  assert.equal(GemxConfig.QUOTA.AUTO_STREAM_LOCK_WEEKLY_PCT, 85);
  assert.equal(GemxConfig.QUOTA.AUTO_STREAM_LOCK_CONCURRENT_YOLO, 2);
});

const F3 = "\x60".repeat(3);
const F5 = "\x60".repeat(5);
const F6 = "\x60".repeat(6);
const PIPE = String.fromCharCode(124);
const GEMX_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function compareSemver(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

test("test_sprintPlanPrompt_blueprintCap", async () => {
  const sprintPlanPath = path.resolve(GEMX_ROOT, "../config/prompts/sprint_plan.md");
  const sprintPlanTxt = fs.readFileSync(sprintPlanPath, "utf8");
  assert.equal(sprintPlanTxt.includes("\x60"), false, "sprint_plan.md must contain zero inline backticks");
  assert.equal(sprintPlanTxt.includes("\u2014"), false, "sprint_plan.md must contain zero em-dashes");
  for (const pat of [/Live-Corpus Verifier Calibration/, /candidate deltas/, /6-10\s+concise/, /1,500\s+chars/, /MAX_EXPECTED_FILES = 6/, /up to 8/, /4 Neon HIGH/, /4 Neon MED/, /2 consecutive test or 422 repair/]) {
    assert.match(sprintPlanTxt, pat);
  }
  const tiersCfg = JSON.parse(fs.readFileSync(path.resolve(GEMX_ROOT, "../config/model_tiers.json"), "utf8"));
  assert.deepEqual([tiersCfg.routine_defaults.impl.seed_tier, tiersCfg.routine_defaults.impl.recon_tier], ["mechanical", "mechanical"]);
  assert.deepEqual([tiersCfg.routine_defaults.impl.blueprint_tier, tiersCfg.routine_defaults.impl.batch_tier], ["standard", "mechanical"]);
  assert.equal(tiersCfg.repair_escalation.consecutive_strikes, 2);
  assert.equal(tiersCfg.repair_escalation.target_tier, "frontier");
  assert.ok(tiersCfg.neon_quota_fallback.source_gears.includes("MED"));

  const changelogTxt = fs.readFileSync(path.join(GEMX_ROOT, "docs/CHANGELOG.md"), "utf8");
  assert.equal(changelogTxt.includes("\x60"), false);
  const over80 = changelogTxt.split("\n").map((ln, i) => ({ line: i + 1, len: ln.length })).filter((x) => x.len > 80);
  assert.deepEqual(over80, []);

  const { SprintPlanReducer } = await import("../../../../lib/javascript/mxy/core/sprint/SprintPlanReducer.js");
  assert.equal(SprintPlanReducer.MAX_EXPECTED_FILES, 6);
  assert.equal(SprintPlanReducer.MAX_EXPECTED_FILES_WITH_CONFIG, 8);
});

test("test_VERSION_lockstepDynamic", () => {
  const wsRoot = path.resolve(GEMX_ROOT, "..");
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(wsRoot, rel), "utf8"));
  const commonProj = readJson("core/project.json");
  const todoProj = readJson("tasks/project.json");
  const gemxProj = readJson("chatx/project.json");
  const manifest = readJson("chatx/manifest.json");
  const pkg = readJson("chatx/package.json");
  const defaults = readJson("chatx/data/gemx_defaults.json");
  const changelog = fs.readFileSync(path.join(GEMX_ROOT, "docs/CHANGELOG.md"), "utf8");
  const bridgeSrc = fs.readFileSync(path.join(wsRoot, "tasks/lib/python/mxy/tasks/HodoBridgeHandler.py"), "utf8");
  const bridgeVerMatch = bridgeSrc.match(/^\s*BRIDGE_VERSION\s*=\s*["']([^"']+)["']/m);
  const topHeadingMatch = changelog.match(/^##\s+v(\d+\.\d+\.\d+)\b/m);
  const [, topVer] = topHeadingMatch || [];
  const lockVer = String(manifest.version || "");

  assert.match(lockVer, /^\d+\.\d+\.\d+$/);
  assert.ok(compareSemver(lockVer, "1.13.44") >= 0);
  const [mMaj, mMin, mPat] = lockVer.split(".").map((n) => parseInt(n, 10) || 0);
  const prevPatchVer = mPat > 0 ? mMaj + "." + mMin + "." + (mPat - 1) : lockVer;
  const assertPeerVer = (actual, label) =>
    assert.ok(actual === lockVer || actual === prevPatchVer, label + " " + actual + " != " + lockVer + " (or " + prevPatchVer + ")");
  const assertSiblingSemver = (actual, label) => {
    assert.match(String(actual || ""), /^\d+\.\d+\.\d+$/, label);
    assert.ok(compareSemver(String(actual), "1.13.44") >= 0, label + " " + actual + " < 1.13.44");
  };
  assertSiblingSemver(commonProj.version, "core/project.json");
  assertSiblingSemver(todoProj.version, "tasks/project.json");
  assert.equal(gemxProj.version, lockVer);
  assertPeerVer(pkg.version, "chatx/package.json");
  assertPeerVer(defaults.version, "chatx/data/gemx_defaults.json");
  assertSiblingSemver(bridgeVerMatch?.[1] || "", "HodoBridgeHandler.py");
  assert.equal(GemxConfig.FALLBACK_VERSION, lockVer);
  assert.equal(GemxConfig.VERSION, lockVer);
  assert.equal(GemxConfig.syncVersion1132(), lockVer);
  assert.ok(Array.isArray(manifest.permissions) && manifest.permissions.includes("alarms"));
  assert.ok(Array.isArray(manifest.permissions) && manifest.permissions.includes("debugger"));
  assert.ok(!(Array.isArray(manifest.optional_permissions) && manifest.optional_permissions.includes("debugger")));
  assert.ok(Array.isArray(manifest.permissions) && manifest.permissions.includes("notifications"));
  assert.equal(defaults.enableStreamSemaphore, false);
  assert.equal(defaults.autoOpenQuarantineInEmacs, false);
  assert.equal(GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE, false);
  assert.equal(GemxConfig.STORAGE_KEY_QUICK_SEED, "wmcGemxQuickSeed_v1");
  assert.equal(GemxConfig.CONTEXT.TURN_AMBER_THRESHOLD, 20);
  assert.equal(GemxConfig.CONTEXT.TURN_RED_THRESHOLD, 24);
  assert.equal(GemxConfig.SPRINT.TURN_AMBER_THRESHOLD, 20);
  assert.equal(GemxConfig.SPRINT.TURN_RED_THRESHOLD, 24);
  assert.equal(GemxConfig.SPRINT.BURST_RETRY_DELAY_MS, 45000);
  assert.equal(GemxConfig.classifyContextBand(100000, false, 19), "GREEN");
  assert.equal(GemxConfig.classifyContextBand(100000, false, 20), "YELLOW");
  assert.equal(GemxConfig.classifyContextBand(100000, false, 23), "YELLOW");
  assert.equal(GemxConfig.classifyContextBand(100000, false, 24), "RED");
  assert.equal(GemxConfig.MSG.SYNC_TAB_KEEP_AWAKE, "GEMX_SYNC_TAB_KEEP_AWAKE");
  assert.equal(GemxConfig.MSG.SHOW_NOTICE, "GEMX_SHOW_NOTICE");
  assert.equal(GemxConfig.MSG.FOCUS_TAB, "GEMX_FOCUS_TAB");
  assert.equal(GemxConfig.QUARANTINE_LABELS.OPEN_IN_EMACS, "📝 Open in Emacs");
  assert.equal(GemxConfig.UI_LABELS.EXEC_QUEUE_IN_HODO, "📥 Queue in hodo-serve");
  assert.equal(GemxConfig.UI_LABELS.EXEC_AUTO_SEND_AFTER_APPROVAL, "Auto-send after host approval");
  assert.deepEqual(GemxConfig.RETRY_LABELS, {
    STAGE_DRAFT: "🔁 Retry w/ Pre-Wipe Draft",
    SEND_DRAFT: "🚀 Retry w/ Draft & Send",
  });
  assert.equal(GemxConfig.SPRINT_HEARTBEAT_ALARM_NAME, "wmc-gemx-sprint-heartbeat");
  assert.equal(GemxConfig.ARCHIVE.STORAGE_KEY, "wmcGemxArchiveLive_v1");
  assert.equal(GemxConfig.ARCHIVE.LABEL_HARVEST_IDLE, "Harvest");
  assert.equal(GemxConfig.UI_LABELS.RAIL_HARVEST, "Harvest");
  assert.ok(topHeadingMatch, "CHANGELOG.md must contain a ## vX.Y.Z release heading");
  assert.ok(compareSemver(topVer, "1.13.33") >= 0);
  assert.ok(compareSemver(mMaj + "." + mMin + "." + (mPat + 1), topVer) >= 0);
  assert.equal(changelog.includes("\x60"), false, "CHANGELOG.md must contain zero inline backticks");
  for (const [idx, ln] of changelog.split("\n").entries()) {
    assert.ok(ln.length <= 80, "chatx/docs/CHANGELOG.md line " + (idx + 1) + " exceeds 80 columns (" + ln.length + ")");
  }

  const prevChrome = globalThis.chrome;
  try {
    globalThis.chrome = { runtime: { getManifest: () => ({ version: "9.9.9-runtime" }) } };
    assert.equal(GemxConfig.VERSION, "9.9.9-runtime");
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test("test_syncVersion1132_fallbackLockstep", () => {
  const expectedVer = JSON.parse(
    fs.readFileSync(new URL("../../../../manifest.json", import.meta.url), "utf8")
  ).version;
  const gemxSrc = fs.readFileSync(
    new URL("../../../../lib/javascript/mxy/chatx/GemxConfig.js", import.meta.url),
    "utf8"
  );
  const needle = `static FALLBACK_VERSION = "${expectedVer}";`;
  assert.equal(
    gemxSrc.includes(needle),
    true,
    `Missing ${needle} in ${gemxSrc.length}B (head=${gemxSrc.slice(0, 120)})`
  );
  const prevFallback = GemxConfig.FALLBACK_VERSION;
  try {
    GemxConfig.FALLBACK_VERSION = "0.0.0-stale";
    assert.equal(GemxConfig.syncVersion1132(), expectedVer);
    assert.equal(GemxConfig.FALLBACK_VERSION, expectedVer);
  } finally {
    GemxConfig.FALLBACK_VERSION = prevFallback;
  }
});

test("GemxConfig exposes heartbeat, stream-semaphore, FROZEN_STREAM_STALL_MS, adaptive context gates, MAX_TEST_REPAIR_ATTEMPTS=2, MAX_PROBE_SUBTURNS=1, and PROBE.MAX_STEPS=24", () => {
  assert.equal(GemxConfig.SPRINT.MOUNT_TIMEOUT_MS, 90000);
  assert.equal(GemxConfig.SPRINT.FROZEN_STREAM_STALL_MS, 180000);
  assert.equal(GemxConfig.SPRINT.HEARTBEAT_INTERVAL_MS, 2500);
  assert.equal(GemxConfig.SPRINT.DEFAULT_MAX_CONCURRENT_STREAMS, 1);
  assert.equal(GemxConfig.SPRINT.STREAM_LEASE_TTL_MS, 420000);
  assert.equal(GemxConfig.PROBE.MAX_STEPS, 24);
  assert.equal(GemxConfig.SPRINT.MAX_TEST_REPAIR_ATTEMPTS, 2);
  assert.equal(GemxConfig.SPRINT.MAX_PROBE_SUBTURNS, 1);
  assert.equal(GemxConfig.SPRINT.MAX_REPAIR_ATTEMPTS, 3);
  assert.equal(GemxConfig.SPRINT.HARD_WALL_TOKENS, 780000);

  assert.deepEqual(GemxConfig.computeAdaptiveContextGates(90000), {
    seedTokens: 90000,
    softGateTokens: 680000,
    hardWallTokens: 780000,
  });
  assert.deepEqual(GemxConfig.computeAdaptiveContextGates(410000), {
    seedTokens: 410000,
    softGateTokens: 710000,
    hardWallTokens: 780000,
  });
  assert.deepEqual(GemxConfig.computeAdaptiveContextGates(495000), {
    seedTokens: 495000,
    softGateTokens: 740000,
    hardWallTokens: 780000,
  });

  assert.deepEqual(GemxConfig.PICKER_STATUS, {
    VERIFIED: "VERIFIED",
    QUOTA_DOWNGRADED: "QUOTA_DOWNGRADED",
    ERROR_QUOTA_GEAR_LOCKED: "ERROR_QUOTA_GEAR_LOCKED",
    UNVERIFIED_PICKER_UI: "UNVERIFIED_PICKER_UI",
    EDITOR_BUSY: "EDITOR_BUSY",
  });
  assert.equal(Object.isFrozen(GemxConfig.QUOTA), true);
  assert.equal(GemxConfig.QUOTA.SOFT_DOWNGRADE_PCT, 82);
  assert.equal(GemxConfig.QUOTA.HARD_PAUSE_PCT, 92);
  assert.equal(GemxConfig.QUOTA.POST_TURN_SETTLE_DELAY_MS, 2000);
  assert.equal(GemxConfig.QUOTA.ROLLOVER_LAG_MS, 61000);
  assert.equal(GemxConfig.QUOTA.PERIODIC_INTERVAL_MINUTES, 5);
  assert.equal(GemxConfig.QUOTA.PILL_AMBER_PCT, 75);
  assert.equal(GemxConfig.QUOTA.PILL_RED_PCT, 90);
  assert.equal(GemxConfig.MSG.GET_QUOTA_STATUS, "GEMX_GET_QUOTA_STATUS");
  assert.equal(GemxConfig.MSG.REFRESH_QUOTA_STATUS, "GEMX_REFRESH_QUOTA_STATUS");
  assert.equal(GemxConfig.MSG.NOTIFY_TURN_SETTLED, "GEMX_NOTIFY_TURN_SETTLED");

  assert.deepEqual(GemxConfig.PAGE_STATES, {
    IDLE: "IDLE",
    UPLOADING: "UPLOADING",
    SUBMITTED_PRE_MOUNT: "SUBMITTED_PRE_MOUNT",
    THINKING: "THINKING",
    STREAMING: "STREAMING",
    COMPLETE: "COMPLETE",
    ERROR_QUOTA: "ERROR_QUOTA",
    ERROR_QUOTA_TIER: "ERROR_QUOTA_TIER",
    ERROR_RATE_BURST: "ERROR_RATE_BURST",
    ERROR_UPLOAD_SESSION: "ERROR_UPLOAD_SESSION",
    ERROR_STREAM: "ERROR_STREAM",
  });
});

test("check_gemx --check-jsdoc enforces 1-line /** ... */ JSDoc across all public gemx modules", () => {
  const validSample = [
    "/** Module overview comment",
    " * spanning two lines.",
    " */",
    "",
    "/** Sample controller class. */",
    "export class SampleController {",
    "  static VERSION = '1.0.0';",
    "",
    "  /** Initializes SampleController. */",
    "  constructor() { this.ok = true; }",
    "",
    "  /** Runs a public step. */",
    "  async runStep(id) { return id; }",
    "",
    "  _privateHelper() { return 0; }",
    "}",
    "",
    "/** Exported helper function. */",
    "export function formatLabel(x) { return String(x); }",
  ].join("\n");
  assert.deepEqual(findJsDocViolationsInSource(validSample, "Sample.js"), []);

  const invalidSample = [
    "export class MissingClassDoc {",
    "  /** Multi-line method JSDoc",
    "   * is disallowed.",
    "   */",
    "  badMultiLine() {}",
    "  missingMethodDoc() {}",
    "}",
    "export function missingFnDoc() {}",
  ].join("\n");
  const violations = findJsDocViolationsInSource(invalidSample, "Broken.js");
  assert.equal(violations.length, 4);

  const liveRes = checkJsDocCoverage(GEMX_ROOT, {
    throwOnViolation: true,
  });
  assert.ok(liveRes.checkedFiles >= 18);
  assert.deepEqual(liveRes.violations, []);

  const attachSrc = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/AttachCardController.js"),
    "utf8"
  );
  assert.equal(attachSrc.includes("\x60"), false);
});

test("GemxConfig._scanCaptureTagStream strips outer 5-to-6 backtick fences and ignores inner triple-backticks inside [FILE:...] and [PATCH:...]", () => {
  const wrappedFileAndPatch = [
    F5 + "text",
    "[FILE:chatx/lib/TemplateSample.js]",
    "export function buildDraft(code) {",
    "  return \x60Header\\n" + F3 + "text\\n\\${code}\\n" + F3 + "\x60;",
    "}",
    "[/FILE:chatx/lib/TemplateSample.js]",
    "",
    "[PATCH:tasks/lib/python/mxy/tasks/DocSample.py]",
    "@@ replace DocSample.render",
    "def render(self):",
    '    """Example fence:',
    "    " + F3 + "python",
    "    x = 1",
    '    """',
    "    return 1",
    "[/PATCH:tasks/lib/python/mxy/tasks/DocSample.py]",
    F5,
    "",
  ].join("\n");

  const meta5 = GemxConfig.inspectCapturePayload(wrappedFileAndPatch);
  assert.equal(meta5.isCaptureBlock, true);
  assert.equal(meta5.allTagsClosed, true);
  assert.equal(meta5.unclosedTag, null);
  assert.deepEqual(meta5.filePaths, [
    "chatx/lib/TemplateSample.js",
    "tasks/lib/python/mxy/tasks/DocSample.py",
  ]);
  assert.deepEqual(meta5.patchPaths, ["tasks/lib/python/mxy/tasks/DocSample.py"]);

  const wrappedSixTicks = [
    F6 + "markdown",
    "[SPRINT]",
    '{"sprint_id":"s1","title":"Six Tick Fence"}',
    "[/SPRINT]",
    F6,
  ].join("\n");
  const meta6 = GemxConfig.inspectCapturePayload(wrappedSixTicks);
  assert.equal(meta6.isSprintOnlyBlock, true);
  assert.equal(meta6.allTagsClosed, true);
  assert.equal(meta6.sprintPayloads.length, 1);
});

test("GemxConfig parses gears, 1-round probe/discovery defaults, Turn #N telemetry, [PROBE], [READ], [ATTACH], and [SPRINT]", () => {
  assert.equal(GemxConfig.UI.PROMPT_TOP_OFFSET_PX, 72);
  assert.equal(GemxConfig.UI.MAX_AUTO_PROBE_ROUNDS, 1);
  assert.equal(GemxConfig.UI.MAX_AUTO_ATTACH_CHAIN, 5);
  assert.equal(GemxConfig.SPRINT.CONTEXT_GATE_TOKENS, 750000);
  assert.equal(GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS, 1);
  assert.equal(GemxConfig.SPRINT.MAX_DISCOVERY_TURNS_CAP, 3);
  assert.equal(GemxConfig.SPRINT.MAX_READ_FILES, 12);
  assert.equal(GemxConfig.parsePromptGearTag("[HIGH]\nAudit gate 1"), "HIGH");
  assert.equal(GemxConfig.parsePromptGearTag("  [med] build module"), "MED");
  assert.equal(GemxConfig.parsePromptGearTag("Plain prompt"), "NONE");
  assert.equal(GemxConfig.stripLeadingGearTag("[HIGH]\nAudit gate 1"), "Audit gate 1");

  const telOk = GemxConfig.parseTelemetryFooter(
    "Done.\n📊 Context Telemetry: Turn: #8 " +
      PIPE +
      " Model: Gemini UI (unverified) " +
      PIPE +
      " Prompt Gear: [HIGH] " +
      PIPE +
      " Runtime Effort: HIGH (1.00) " +
      PIPE +
      " KV-Proof: KV-ACK " +
      PIPE +
      " Context: ~418,000 / 1,048,576 tok (39.9% ceiling — 🟢 GREEN)"
  );
  assert.equal(telOk.present, true);
  assert.equal(telOk.reportedTurn, 8);
  assert.equal(telOk.turn1Anchor, "KV-ACK");
  assert.equal(telOk.reportedTokens, 418000);

  const capReadProbe = GemxConfig.inspectCapturePayload(
    [
      "[READ]",
      "- \x60./WORKSPACE_INVENTORY.md\x60",
      "1. core/lib/javascript/mxy/core/sprint/SprintPlanReducer.js",
      "[/READ]",
      "[PROBE]",
      "cmd: git status -sb",
      "[/PROBE]",
    ].join("\n")
  );
  assert.equal(capReadProbe.hasReadBlock, true);
  assert.equal(capReadProbe.isReadOnlyBlock, false);
  assert.equal(capReadProbe.isProbeBlock, true);
  assert.equal(capReadProbe.isReadOnlyDiscoveryBlock, true);

  assert.equal(GemxConfig.hasUnclosedCodeFence(F5 + "text\n[FILE:a.py]\nx=1"), true);
  assert.equal(
    GemxConfig.hasUnclosedCodeFence(F5 + "text\n[TODO]\n[/TODO]\n" + F5),
    false
  );
});

test("GemxConfig recognizes [PATCH:...], single-line [READ] path#Symbol, and block #Symbol [READ] slices", () => {
  const capPatchOnly = GemxConfig.inspectCapturePayload(
    [
      "[PATCH:./core/lib/javascript/mxy/core/markdown/MarkdownFenceCodec.js]",
      "@@ replace MarkdownFenceCodec.normalizePipeEscapes",
      "static normalizePipeEscapes(text) { return String(text); }",
      "[/PATCH:./core/lib/javascript/mxy/core/markdown/MarkdownFenceCodec.js]",
    ].join("\n")
  );
  assert.equal(capPatchOnly.hasPatchBlock, true);
  assert.equal(GemxConfig.shouldRunTestsForCapture(capPatchOnly), true);

  const readSliceBlock = GemxConfig.inspectCapturePayload(
    [
      "[READ]",
      "- \x60./chatx/lib/javascript/mxy/chatx/SprintController.js#SprintController.resume\x60",
      "1. WORKSPACE_INVENTORY.md",
      "[/READ]",
    ].join("\n")
  );
  assert.equal(readSliceBlock.isReadOnlyBlock, true);
  assert.deepEqual(readSliceBlock.readPaths, [
    "chatx/lib/javascript/mxy/chatx/SprintController.js#SprintController.resume",
    "WORKSPACE_INVENTORY.md",
  ]);

  const inlineRead = GemxConfig.inspectCapturePayload(
    [
      "[READ] ./chatx/lib/javascript/mxy/chatx/ProbeCardController.js#ProbeCardController.lexProbeBlock",
      "[READ:tasks/lib/python/mxy/tasks/ProbeRunner.py#ProbeRunner.parse_probe_block]",
    ].join("\n")
  );
  assert.equal(inlineRead.isCaptureBlock, true);
  assert.equal(inlineRead.isReadOnlyBlock, true);
  assert.equal(inlineRead.allTagsClosed, true);
  assert.deepEqual(inlineRead.readPaths, [
    "chatx/lib/javascript/mxy/chatx/ProbeCardController.js#ProbeCardController.lexProbeBlock",
    "tasks/lib/python/mxy/tasks/ProbeRunner.py#ProbeRunner.parse_probe_block",
  ]);
});

test("parseTelemetryFooter detects emoji banners, anti-gag COMPACTED line 1, and KV-ACK COMPACTED while ignoring code", () => {
  const alertBanner = "\uD83D\uDD34\uD83D\\uDEA8 COMPACTED! \\uD83D\\uDEA8\\uD83D\uDD34".replace(
    /\\u([0-9A-Fa-f]{4})/g,
    (_, hex) => String.fromCharCode(parseInt(hex, 16))
  );
  const realTopAlert = GemxConfig.parseTelemetryFooter(
    "**" + alertBanner + "**\n\nTurn-1 attachments were evicted."
  );
  assert.equal(realTopAlert.compacted, true);

  const gagOverride = GemxConfig.parseTelemetryFooter("COMPACTED\n[KV-ACK: COMPACTED]");
  assert.equal(gagOverride.compacted, true);
  assert.equal(gagOverride.turn1Anchor, "COMPACTED");
});

test("GemxConfig.inspectCapturePayload supports [RFQ], [RFQ:<project>], and backward-compatible [JSON]", () => {
  const rfqScoped = GemxConfig.inspectCapturePayload(
    '[RFQ:hcip]\n{"action":"draft"}\n[/RFQ:hcip]'
  );
  assert.equal(rfqScoped.isCaptureBlock, true);
  assert.equal(rfqScoped.hasRfqBlock, true);
  assert.deepEqual(rfqScoped.rfqProjects, ["hcip"]);
  assert.equal(rfqScoped.allTagsClosed, true);

  const legacyJson = GemxConfig.inspectCapturePayload(
    '[JSON]\n{"replies":[]}\n[/JSON]'
  );
  assert.equal(legacyJson.hasRfqBlock, true);
  assert.equal(legacyJson.allTagsClosed, true);
});

test("test_UI_LABELS_matchAgentsAndDecisionsDocs", () => {
  const validDisc = GemxConfig.parseAttachDirectiveJson(
    JSON.stringify({
      target: "new",
      gear: "HIGH",
      files: ["AGENTS.md"],
      prompt: "[HIGH] Discover",
      start_sprint_discovery: true,
      sprint_seed: { sprint_id: "s-1", title: "Seed", target_projects: ["chatx"] },
    })
  );
  assert.equal(validDisc.ok, true);
  assert.equal(validDisc.directive.start_sprint_discovery, true);
  assert.equal(validDisc.directive.sprint_seed.sprint_id, "s-1");

  const agentsDoc = fs.readFileSync(path.join(GEMX_ROOT, "docs/AGENTS.md"), "utf8");
  const decisionsDoc = fs.readFileSync(path.join(GEMX_ROOT, "docs/DECISIONS.md"), "utf8");
  assert.equal(agentsDoc.includes("\x60"), false, "chatx/docs/AGENTS.md must contain zero inline backticks");
  assert.equal(decisionsDoc.includes("\x60"), false, "chatx/docs/DECISIONS.md must contain zero inline backticks");
  for (const [docName, docText] of [
    ["chatx/docs/AGENTS.md", agentsDoc],
    ["chatx/docs/DECISIONS.md", decisionsDoc],
  ]) {
    for (const [idx, ln] of docText.split("\n").entries()) {
      assert.ok(ln.length <= 80, `${docName}:${idx + 1} exceeds 80 columns (${ln.length})`);
    }
  }
  for (const label of Object.values(GemxConfig.UI_LABELS)) {
    assert.ok(agentsDoc.includes(label), `Missing UI_LABEL in chatx/docs/AGENTS.md: ${label}`);
    assert.ok(decisionsDoc.includes(label), `Missing UI_LABEL in chatx/docs/DECISIONS.md: ${label}`);
  }
});

test("test_inspectCapturePayload_execAndFocusMsg", () => {
  assert.equal(Object.isFrozen(GemxConfig.MSG), true);
  assert.equal(GemxConfig.MSG.FOCUS_TAB, "GEMX_FOCUS_TAB");
  const execCap = GemxConfig.inspectCapturePayload("[EXEC]\ncwd: tasks\npython3 bin/chatx_exec.py --list\n[/EXEC]");
  assert.deepEqual([execCap.isCaptureBlock, execCap.hasExecBlock, execCap.isExecOnlyBlock, execCap.allTagsClosed, execCap.execPayloads.length], [true, true, true, true, 1]);

  const formCap = GemxConfig.inspectCapturePayload('[FORM]\n{"form_title":"Grant","fields":[{"field_id":"org","value":"HCIP"}]}\n[/FORM]');
  assert.deepEqual([formCap.isCaptureBlock, formCap.hasFormBlock, formCap.isFormOnlyBlock, formCap.allTagsClosed, formCap.formPayloads.length, GemxConfig.shouldRunTestsForCapture(formCap)], [true, true, true, true, 1, false]);

  const emailReadCap = GemxConfig.inspectCapturePayload('[READ]\nAGENTS.md\n[/READ]\n[EMAIL_READ]\n{"query":"from:alice@example.com"}\n[/EMAIL_READ]');
  assert.deepEqual([emailReadCap.hasEmailReadBlock, emailReadCap.isReadOnlyDiscoveryBlock, emailReadCap.emailReadPayloads.length, GemxConfig.shouldRunTestsForCapture(emailReadCap)], [true, true, 1, false]);

  const emailDraftCap = GemxConfig.inspectCapturePayload('[EMAIL_DRAFT]\n{"to":["a@example.com"],"subject":"Hi","body_md":"Body."}\n[/EMAIL_DRAFT]');
  assert.deepEqual([emailDraftCap.hasEmailDraftBlock, emailDraftCap.isEmailDraftOnlyBlock, emailDraftCap.isReadOnlyDiscoveryBlock, emailDraftCap.emailDraftPayloads.length, GemxConfig.shouldRunTestsForCapture(emailDraftCap)], [true, true, false, 1, false]);
});

test("test_inspectCapturePayload_appendChannel", () => {
  const appendCap = GemxConfig.inspectCapturePayload(
    [
      F5 + "text",
      "[APPEND:./chatx/docs/CHANGELOG.md]",
      "## v1.13.11 — 2026-12-03",
      "",
      F3 + "sh",
      "[/APPEND:ignored_inside_fence.md]",
      F3,
      "- Added APPEND channel.",
      "[/APPEND:./chatx/docs/CHANGELOG.md]",
      "",
      "[APPEND:tasks/data/events.jsonl]",
      '{"seq":1}',
      "[/APPEND]",
      F5,
    ].join("\n")
  );
  assert.equal(appendCap.isCaptureBlock, true);
  assert.equal(appendCap.hasAppendBlock, true);
  assert.equal(appendCap.allTagsClosed, true);
  assert.equal(appendCap.unclosedTag, null);
  assert.deepEqual(appendCap.channels, ["APPEND"]);
  assert.deepEqual(appendCap.appendPaths, [
    "chatx/docs/CHANGELOG.md",
    "tasks/data/events.jsonl",
  ]);
  assert.deepEqual(appendCap.filePaths, [
    "chatx/docs/CHANGELOG.md",
    "tasks/data/events.jsonl",
  ]);
  assert.equal(GemxConfig.shouldRunTestsForCapture(appendCap), false);
});

test("test_inspectCapturePayload_memChannel", () => {
  const memOnly = GemxConfig.inspectCapturePayload(
    [
      F5 + "text",
      "[MEM]",
      '{"kind":"MEM","scope":"user","category":"notation","slug":"meta_x","summary":"Meta(X) parameterized abstraction family."}',
      "[/MEM]",
      F5,
    ].join("\n")
  );
  assert.equal(memOnly.isCaptureBlock, true);
  assert.equal(memOnly.hasMemBlock, true);
  assert.equal(memOnly.isMemOnlyBlock, true);
  assert.equal(memOnly.isReadOnlyDiscoveryBlock, false);
  assert.equal(memOnly.allTagsClosed, true);
  assert.equal(memOnly.unclosedTag, null);
  assert.deepEqual(memOnly.channels, ["MEM"]);
  assert.equal(memOnly.memPayloads.length, 1);
  assert.equal(GemxConfig.shouldRunTestsForCapture(memOnly), false);

  const memWithFile = GemxConfig.inspectCapturePayload(
    [
      "[FILE:qs/docs/notes.md]",
      "# Notes",
      "[/FILE:qs/docs/notes.md]",
      "[MEM]",
      '{"kind":"STORY","story_slug":"kodiak_tent","summary":"Sleeps in Kodiak tent."}',
      "[/MEM]",
    ].join("\n")
  );
  assert.equal(memWithFile.hasMemBlock, true);
  assert.equal(memWithFile.isMemOnlyBlock, false);
  assert.deepEqual(memWithFile.channels, ["FILE", "MEM"]);
  assert.equal(memWithFile.allTagsClosed, true);

  const unclosedMem = GemxConfig.inspectCapturePayload('[MEM]\n{"slug":"open"}');
  assert.equal(unclosedMem.hasMemBlock, true);
  assert.equal(unclosedMem.allTagsClosed, false);
  assert.equal(unclosedMem.unclosedTag, "MEM");

  const expandSnips = (raw) =>
    String(raw).replace(/\{\{SNIPPET:([A-Za-z0-9_.-]+)\}\}/g, (_, stem) =>
      fs.readFileSync(
        path.resolve(GEMX_ROOT, `../config/prompts/snippets/${stem.replace(/\.md$/i, "")}.md`),
        "utf8"
      )
    );
  for (const rel of [
    "../config/prompts/corpus_chat_summary_turn1_v11.md",
    "../config/prompts/corpus_recording_synthesis_v28.md",
  ]) {
    const promptTxt = expandSnips(fs.readFileSync(path.resolve(GEMX_ROOT, rel), "utf8"));
    assert.equal(promptTxt.includes("\x60"), false, rel + " must contain zero backticks");
    assert.equal(promptTxt.includes("\u2014"), false, rel + " must contain zero em-dashes");
    assert.match(promptTxt, /kind\s*:?\s*"MEM"/);
    assert.match(promptTxt, /kind\s*:?\s*"STORY"/);
    assert.match(promptTxt, /Meta\(X\)/);
  }
  const rootAgents = fs.readFileSync(path.resolve(GEMX_ROOT, "../AGENTS.md"), "utf8");
  assert.ok(
    Buffer.byteLength(rootAgents, "utf8") <= 25600,
    "Root AGENTS.md must stay within the 25,600-byte (25 KB) ceiling"
  );
  assert.match(rootAgents, /\[MEM\]/);
  assert.match(rootAgents, /Tracked vs\.\s+Gitignored/);
});

test("test_ACTIONS_MENU_LABELS_and_shortcuts", () => {
  assert.equal(GemxConfig.MSG.RESTORE_DRAFT_IN_TAB, "GEMX_RESTORE_DRAFT_IN_TAB");

  assert.equal(Object.isFrozen(GemxConfig.ACTIONS_MENU_LABELS), true);
  assert.equal(GemxConfig.ACTIONS_MENU_LABELS.RAIL_ACTIONS, "Actions");
  assert.equal(GemxConfig.ACTIONS_MENU_LABELS.ITEM_RESTORE_DRAFT, "Restore Draft");
  assert.equal(GemxConfig.ACTIONS_MENU_LABELS.ITEM_SHORTCUTS, "Shortcuts (?)");
  assert.equal(GemxConfig.ACTIONS_MENU_LABELS.MODAL_TITLE, "GemX Keyboard Shortcuts");

  assert.equal(Object.isFrozen(GemxConfig.SHORTCUT_HOTKEYS), true);
  assert.equal(GemxConfig.SHORTCUT_HOTKEYS.MODAL_QUESTION, "?");
  assert.equal(GemxConfig.SHORTCUT_HOTKEYS.MODAL_GLOBAL, "Alt+Shift+/");
  assert.equal(GemxConfig.SHORTCUT_HOTKEYS.ACTIONS_MENU, "Alt+A");
  assert.equal(GemxConfig.SHORTCUT_HOTKEYS.SEED_DRAWER, "Alt+G");
  assert.equal(GemxConfig.SHORTCUT_HOTKEYS.HARVEST_CHAT, "Alt+H");
  assert.equal(GemxConfig.SHORTCUT_HOTKEYS.RESTORE_DRAFT, "Alt+Z");
});

test("test_formatShortPackName_caps20Chars", () => {
  assert.equal(GemxConfig.DEFAULT_PACK_NAME, "attach_pack.txt");
  assert.equal(GemxConfig.MAX_DEFAULT_PACK_NAME_CHARS, 20);
  assert.equal(GemxConfig.formatShortPackName(""), "attach_pack.txt");
  assert.equal(GemxConfig.formatShortPackName("attach_pack.txt"), "attach_pack.txt");
  assert.equal(GemxConfig.formatShortPackName("sprint_P2.8.txt"), "sprint_P2.8.txt");

  const p1 = GemxConfig.formatShortPackName("sprint_p2_6_oneshot_engine_part1_seed.txt");
  const p2 = GemxConfig.formatShortPackName("sprint_p2_6_oneshot_engine_part2_seed.txt");
  assert.ok(p1.length <= 20, `Expected <= 20 chars, got ${p1.length} (${p1})`);
  assert.ok(p2.length <= 20, `Expected <= 20 chars, got ${p2.length} (${p2})`);
  assert.match(p1, /^[A-Za-z0-9_.-]+\.txt$/);
  assert.equal(p1.includes(".."), false);
  assert.notEqual(p1, p2, "Disambiguating suffix must keep long sibling pack names distinct");

  const attachFromSprintId = GemxConfig.parseAttachDirectiveJson(
    JSON.stringify({
      target: "new",
      sprint_id: "P2.8",
      name: "Human Name For UI Only",
      data_only: true,
      files: ["AGENTS.md"],
      prompt: "[MED] Launch",
    })
  );
  assert.equal(attachFromSprintId.ok, true);
  assert.equal(attachFromSprintId.directive.pack_name, "sprint_P2.8.txt");
  assert.equal(attachFromSprintId.directive.name, "Human Name For UI Only");
  assert.equal(attachFromSprintId.directive.data_only, true);

  const attachOverlong = GemxConfig.parseAttachDirectiveJson(
    JSON.stringify({
      target: "new",
      pack_name: "sprint_extremely_long_custom_pack_name_v19.txt",
      files: ["AGENTS.md"],
      prompt: "[MED] Overlong",
    })
  );
  assert.equal(attachOverlong.ok, true);
  assert.ok(attachOverlong.directive.pack_name.length <= 20);
});

test("test_MODEL_TIERS_and_xhighGearParsing", () => {
  assert.deepEqual(GemxConfig.VALID_GEARS, ["XHIGH", "HIGH", "MED", "LOW", "NONE"]);
  assert.deepEqual(GemxConfig.SPRINT_GEARS, ["XHIGH", "HIGH", "MED", "LOW"]);
  assert.equal(Object.isFrozen(GemxConfig.MODEL_TIERS), true);
  assert.deepEqual(GemxConfig.MODEL_TIERS.ORDER, ["fast", "mechanical", "standard", "frontier"]);
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.frontier.model, "4 Carbon");
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.frontier.gear, "HIGH");
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.frontier.apiGear, "XHIGH");
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.standard.model, "4 Neon");
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.standard.gear, "HIGH");
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.mechanical.model, "4 Neon");
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.mechanical.gear, "MED");
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.fast.model, "4 Hydrogen");
  assert.equal(GemxConfig.MODEL_TIERS.TIERS.fast.gear, "LOW");
  assert.equal(GemxConfig.MODEL_TIERS.NEON_FALLBACK.tier, "frontier");
  assert.equal(GemxConfig.MODEL_TIERS.NEON_FALLBACK.model, "4 Carbon");
  assert.equal(GemxConfig.MODEL_TIERS.NEON_FALLBACK.gear, "HIGH");
  assert.equal(GemxConfig.MODEL_TIERS.CATALOG_DRIFT_BADGE, "CATALOG DRIFT");
  assert.equal(GemxConfig.parsePromptGearTag("[XHIGH]\nSolve state machine"), "XHIGH");
  assert.equal(GemxConfig.parsePromptGearTag("  [xhigh] lower"), "XHIGH");
  assert.equal(GemxConfig.stripLeadingGearTag("[XHIGH]\nSolve state machine"), "Solve state machine");
});

test("test_parseAttachDirectiveJson_xhighAndTier", () => {
  assert.equal(GemxConfig.MSG.CAPTURE_WINDOW_BOUNDS, "GEMX_CAPTURE_WINDOW_BOUNDS");
  const xhighAttach = GemxConfig.parseAttachDirectiveJson(JSON.stringify({
    target: "new", gear: "XHIGH", tier: "frontier", model: "4 Carbon",
    files: ["AGENTS.md"], prompt: "[XHIGH]\nDeep architecture audit",
  }));
  assert.equal(xhighAttach.ok, true);
  assert.equal(xhighAttach.directive.gear, "XHIGH");
  assert.equal(xhighAttach.directive.tier, "frontier");
  assert.equal(xhighAttach.directive.model, "4 Carbon");

  const winAttach = GemxConfig.parseAttachDirectiveJson(JSON.stringify({
    target: "window", files: ["AGENTS.md"], prompt: "/gemma e4b med\nRight-docked run",
  }));
  assert.equal(winAttach.ok, true);
  assert.equal(winAttach.directive.target, "window");
  assert.equal(winAttach.directive.model, "Gemma E4B");
  assert.equal(winAttach.directive.gear, "MED");

  const aliasAttach = GemxConfig.parseAttachDirectiveJson(JSON.stringify({
    target: "alias:Mods", files: ["AGENTS.md"], prompt: "Route to mods.",
  }));
  assert.deepEqual([aliasAttach.ok, aliasAttach.directive.target], [true, "alias:mods"]);
  assert.equal(GemxConfig.parseAttachDirectiveJson(JSON.stringify({ target: "alias:new", prompt: "Bad" })).ok, false);

  const tierInferred = GemxConfig.parseAttachDirectiveJson(JSON.stringify({
    target: "new", tier: "frontier", files: ["AGENTS.md"], prompt: "Infer frontier HIGH gear",
  }));
  assert.equal(tierInferred.ok, true);
  assert.equal(tierInferred.directive.tier, "frontier");
  assert.equal(tierInferred.directive.gear, "HIGH");
  assert.equal(GemxConfig.parseAttachDirectiveJson(JSON.stringify({ target: "new", tier: "ultra_max", files: ["AGENTS.md"], prompt: "Bad" })).ok, false);
  assert.equal(GemxConfig.parseAttachDirectiveJson(JSON.stringify({ target: "new", model: "   ", files: ["AGENTS.md"], prompt: "Empty" })).ok, false);
});

test("test_parsePromptGearTag_homeRowAndPosix", () => {
  assert.equal(GemxConfig.parsePromptGearTag("/carbon high\nDesign kernel"), "HIGH");
  assert.equal(GemxConfig.parsePromptGearTag("/gemini neon med\nImplement batch"), "MED");
  assert.equal(GemxConfig.parsePromptGearTag("/NEON MEDIUM\nImplement batch"), "MED");
  assert.equal(GemxConfig.parsePromptGearTag("/gemma e4b med\nLocal summary"), "MED");
  assert.equal(GemxConfig.parsePromptGearTag("/gemma 31b high\nLocal audit"), "HIGH");
  assert.equal(GemxConfig.parsePromptGearTag("/llama scout\nNo thinking level"), "NONE");
  assert.equal(GemxConfig.parsePromptGearTag("/llama maverick\nDraft plan"), "NONE");
  assert.equal(GemxConfig.parsePromptGearTag("/qwen 32b\nParse table"), "NONE");
  assert.equal(GemxConfig.parsePromptGearTag("/claude sonnet high\nReview patch"), "HIGH");
  assert.equal(GemxConfig.parsePromptGearTag("/hydrogen\nModel default"), "LOW");
  assert.equal(GemxConfig.parsePromptGearTag("/argon xhigh\nFormal proof"), "XHIGH");
  assert.equal(GemxConfig.parsePromptGearTag("/auto none\nFast"), "NONE");
  assert.equal(GemxConfig.stripLeadingGearTag("/neon\nRun batch"), "Run batch");
  assert.equal(GemxConfig.stripLeadingGearTag("/carbon high\nDesign kernel"), "Design kernel");
  assert.equal(GemxConfig.stripLeadingGearTag("/carbon\n[MED]\nBody"), "[MED]\nBody");
  assert.equal(GemxConfig.stripLeadingGearTag("/gemini neon med\nDesign kernel"), "Design kernel");
  assert.equal(GemxConfig.stripLeadingGearTag("/llama scout\nAnalyze logs"), "Analyze logs");
  assert.equal(GemxConfig.stripLeadingGearTag("/claude sonnet high\nReview"), "Review");
  for (const posix of ["/Users/alice/src/a.js", "/mnt/data/b.py", "/auto/dir/c.txt", "/gemini/neon/med", "/llama/scout", "/llama unknown\nBody", " /carbon high\nNot col0", "/auto mount failed"]) {
    assert.equal(GemxConfig.parsePromptGearTag(posix), "NONE", posix);
    assert.equal(GemxConfig.stripLeadingGearTag(posix), posix, posix);
  }
});
