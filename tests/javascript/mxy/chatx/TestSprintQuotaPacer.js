import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintQuotaPacer } from "../../../../lib/javascript/mxy/chatx/SprintQuotaPacer.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

const FIXED_NOW = Date.parse("2026-12-07T16:00:00Z");

test("test_rewritePromptGearTag_preservesBody", () => {
  assert.equal(SprintQuotaPacer.rewritePromptGearTag("[HIGH]\nBuild module A", "MED"), "[MED]\nBuild module A");
  assert.equal(SprintQuotaPacer.rewritePromptGearTag("Untagged prompt", "MED"), "Untagged prompt");
});

test("test_evaluateQuotaDecision_softAndHard", () => {
  const below = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 68, weeklyPct: 22, sampledAt: FIXED_NOW },
    { gear: "HIGH", batch: { id: "B1", gear: "HIGH", med_eligible: true }, nowMs: FIXED_NOW }
  );
  assert.equal(below.action, "proceed");
  assert.equal(below.gear, "HIGH");

  const softEligible = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 84, weeklyPct: 22, sampledAt: FIXED_NOW },
    { gear: "HIGH", batch: { id: "B2", gear: "HIGH", med_eligible: true }, nowMs: FIXED_NOW }
  );
  assert.equal(softEligible.action, "downgrade_med");
  assert.equal(softEligible.gear, "MED");

  const softLockedHigh = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 86, weeklyPct: 22, sampledAt: FIXED_NOW },
    { gear: "HIGH", batch: { id: "B3", gear: "HIGH", med_eligible: false }, nowMs: FIXED_NOW }
  );
  assert.equal(softLockedHigh.action, "proceed");
  assert.equal(softLockedHigh.gear, "HIGH");

  const resetAt = FIXED_NOW + 25 * 60 * 1000;
  const hard5h = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 92, fiveHourResetAt: resetAt, weeklyPct: 30, sampledAt: FIXED_NOW },
    { gear: "MED", batch: { id: "B4", gear: "MED" }, nowMs: FIXED_NOW }
  );
  assert.equal(hard5h.action, "pause_quota_window");
  assert.equal(hard5h.windowKind, "5h");
  assert.equal(hard5h.resumeAt, resetAt + 61000);

  const expiredWindow = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 95, fiveHourResetAt: FIXED_NOW - 70000, weeklyPct: 20, sampledAt: FIXED_NOW - 90000 },
    { gear: "HIGH", nowMs: FIXED_NOW }
  );
  assert.equal(expiredWindow.action, "proceed");
});

test("test_evaluateQuotaDecision_weeklyAndMargin", () => {
  const wkReset = FIXED_NOW + 2 * 3600 * 1000;
  const defaultWkPause = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 45, weeklyPct: 90, weeklyResetAt: wkReset, sampledAt: FIXED_NOW },
    { gear: "HIGH", nowMs: FIXED_NOW }
  );
  assert.equal(defaultWkPause.action, "pause_quota_window");
  assert.equal(defaultWkPause.windowKind, "wk");
  assert.equal(defaultWkPause.hardPct, 90);
  assert.equal(defaultWkPause.fiveHourPausePct, 92);
  assert.equal(defaultWkPause.weeklyPausePct, 90);

  const operatorWkOverride = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 45, weeklyPct: 91, weeklyResetAt: wkReset, sampledAt: FIXED_NOW },
    { gear: "HIGH", ctrl: { weeklyPausePct: 95 }, nowMs: FIXED_NOW }
  );
  assert.equal(operatorWkOverride.action, "proceed");
  assert.equal(operatorWkOverride.weeklyPausePct, 95);

  const fhReset = FIXED_NOW + 1200000;
  const streamReserved = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 89, fiveHourResetAt: fhReset, weeklyPct: 40, activeStreamCount: 2, sampledAt: FIXED_NOW },
    { gear: "HIGH", perStreamReservationPct: 2, nowMs: FIXED_NOW }
  );
  assert.equal(streamReserved.action, "pause_quota_window");
  assert.equal(streamReserved.windowKind, "5h");
  assert.equal(streamReserved.rawPct, 89);
  assert.equal(streamReserved.reservationPct, 4);
  assert.equal(streamReserved.peakPct, 93);
  assert.ok(SprintQuotaPacer.formatPauseDetail(streamReserved, true, FIXED_NOW).includes("active-stream margin"));
});

test("test_neonRoutine_softMedAndGearLockPause", async () => {
  const resetAt = FIXED_NOW + 1200000;
  const neonSoftMed = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 85, fiveHourResetAt: resetAt, weeklyPct: 20, sampledAt: FIXED_NOW },
    { tier: "standard", model: "4 Neon", gear: "HIGH", batch: { id: "B-n1", gear: "HIGH", med_eligible: true }, nowMs: FIXED_NOW }
  );
  assert.equal(neonSoftMed.action, "downgrade_med");
  assert.equal(neonSoftMed.gear, "MED");

  const neonExhaustedFb = SprintQuotaPacer.evaluateQuotaDecision(
    { fiveHourPct: 50, weeklyPct: 20, sampledAt: FIXED_NOW },
    { tier: "mechanical", model: "4 Neon", gear: "MED", neonQuotaExhausted: true, nowMs: FIXED_NOW }
  );
  assert.equal(neonExhaustedFb.action, "fallback_neon_to_carbon");
  assert.equal(neonExhaustedFb.model, "4 Carbon");
  assert.equal(neonExhaustedFb.tier, "frontier");
  assert.equal(neonExhaustedFb.gear, "HIGH");

  let throttledToast = null;
  const fakeCtrl = {
    yoloAutoStart: true,
    _customNowFn: () => FIXED_NOW,
    runtimeMessenger: async () => ({
      ok: true,
      snapshot: { accountSlot: 0, fiveHourPct: 85, fiveHourResetAt: resetAt, weeklyPct: 20, sampledAt: FIXED_NOW },
    }),
    state: { status: "RUNNING", neonQuotaExhausted: false, pendingOutbound: null },
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; },
    onQuotaThrottled(opts) { throttledToast = opts; },
    onNotify() {},
  };
  const lockPause = await SprintQuotaPacer.handleGearLockedFailure(
    fakeCtrl,
    { tier: "mechanical", model: "4 Neon", gear: "MED", prompt: "[MED]\nBuild Q" },
    { quotaGearLocked: true }
  );
  assert.equal(lockPause.paused, true);
  assert.equal(fakeCtrl.state.status, "PAUSED_QUOTA_WINDOW");
  assert.equal(fakeCtrl.state.quotaWindowResumeAt, resetAt + 61000);
  assert.equal(fakeCtrl.state.neonQuotaExhausted, false);
  assert.ok(throttledToast?.quotaGearLocked);

  const modelLockFb = await SprintQuotaPacer.handleGearLockedFailure(
    fakeCtrl,
    { tier: "standard", model: "4 Neon", gear: "HIGH", prompt: "[HIGH]\nBuild N" },
    { neonModelLocked: true }
  );
  assert.equal(modelLockFb.paused, false);
  assert.equal(modelLockFb.neonFallback, true);
  assert.equal(fakeCtrl.state.neonQuotaExhausted, true);
  assert.equal(modelLockFb.fallbackSpec.model, "4 Carbon");
});

test("test_detectSilentEffortClamp_nonCodeOnly", () => {
  const carbonBanner = SprintQuotaPacer.detectSilentEffortClamp(
    "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
    { requestedGear: "HIGH", uiModeSynced: true }
  );
  assert.equal(carbonBanner.detected, true);
  assert.equal(carbonBanner.runtimeEffort, 0.05);
  assert.equal(carbonBanner.diagnostic, "Backend throttled thinking effort to 0.05");

  const asciiDashClamp = SprintQuotaPacer.detectSilentEffortClamp(
    "HARD STOP -- CARBON HIGH VERIFICATION FAILED (Prompt Gear: MED | Runtime Effort: 0.10)",
    { requestedGear: "MED", pickerStatus: "VERIFIED" }
  );
  assert.equal(asciiDashClamp.detected, true);
  assert.equal(asciiDashClamp.runtimeEffort, 0.1);
  assert.ok(asciiDashClamp.diagnostic.includes("Backend throttled thinking effort to 0.05"));

  const codeFenceFalsePositive = SprintQuotaPacer.detectSilentEffortClamp(
    "Summary prose.\n````text\nHARD STOP — CARBON HIGH VERIFICATION FAILED (Runtime Effort: 0.05)\n````",
    { requestedGear: "HIGH", uiModeSynced: true }
  );
  assert.equal(codeFenceFalsePositive.detected, false);

  const captureTurn = SprintQuotaPacer.detectSilentEffortClamp(
    { rawVisibleText: "HARD STOP — CARBON HIGH VERIFICATION FAILED", captureBlocks: [{ isCaptureBlock: true, allTagsClosed: true }] },
    { requestedGear: "HIGH" }
  );
  assert.equal(captureTurn.detected, false);

  const unsyncedUi = SprintQuotaPacer.detectSilentEffortClamp(
    "HARD STOP — CARBON HIGH VERIFICATION FAILED (Runtime Effort: 0.05)",
    { requestedGear: "HIGH", pickerStatus: "QUOTA_DOWNGRADED" }
  );
  assert.equal(unsyncedUi.detected, false);
});

test("test_handleSilentEffortClamp_pausesNoRetry", async () => {
  const resetAt = FIXED_NOW + 20 * 60 * 1000;
  const notices = [];
  const fakeCtrl = {
    yoloAutoStart: true,
    _customNowFn: () => FIXED_NOW,
    pathScopeGetter: () => "/u/1/app/chat_clamp",
    runtimeMessenger: async () => ({
      ok: true,
      snapshot: { accountSlot: 1, fiveHourPct: 88, fiveHourResetAt: resetAt, weeklyPct: 62, sampledAt: FIXED_NOW },
    }),
    state: {
      status: "STREAMING", streamRetryCount: 0, repairAttempts: 0,
      lastOutbound: { gear: "HIGH", prompt: "[HIGH]\nExecute Batch B3", fileSpecs: [{ name: "b3_pack.txt" }], outboundKind: "batch_step" },
      pendingOutbound: null,
    },
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; },
    onNotify(msg, isErr) { notices.push({ msg, isErr }); },
  };

  const res = await SprintQuotaPacer.handleSilentEffortClamp(fakeCtrl, null, {
    text: "HARD STOP — CARBON HIGH VERIFICATION FAILED (Prompt Gear: [HIGH] | Runtime Effort: 0.05)",
    pickerStatus: "VERIFIED",
  });
  assert.equal(res.paused, true);
  assert.equal(res.silentEffortClamp, true);
  assert.equal(fakeCtrl.state.status, "PAUSED_QUOTA_WINDOW");
  assert.equal(fakeCtrl.state.quotaWindowResumeAt, resetAt + 61000);
  assert.equal(fakeCtrl.state.streamRetryCount, 0);
  assert.equal(fakeCtrl.state.repairAttempts, 0);
  assert.equal(fakeCtrl.state.pendingOutbound.fileSpecs.length, 1);
  assert.ok(fakeCtrl.state.statusDetail.includes("Backend throttled thinking effort to 0.05"));
  assert.equal(notices.length, 1);
});

test("test_evaluatePreStageStep_haltsBeforeStage", async () => {
  const statusEvents = [];
  const resetAt = FIXED_NOW + 1800000;
  const fakeCtrl = {
    yoloAutoStart: true,
    _customNowFn: () => FIXED_NOW,
    quotaSnapshot: { accountSlot: 0, fiveHourPct: 93.5, fiveHourResetAt: resetAt, weeklyPct: 19, sampledAt: FIXED_NOW },
    state: { status: "RUNNING", pendingOutbound: null },
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; statusEvents.push({ st, detail }); },
    onNotify() {},
  };

  const res = await SprintQuotaPacer.evaluatePreStageStep(
    fakeCtrl,
    { gear: "HIGH", prompt: "[HIGH]\nStage test", fileSpecs: [{ name: "a.txt" }], outboundKind: "batch_step" },
    { savePendingOnPause: true }
  );
  assert.equal(res.paused, true);
  assert.equal(fakeCtrl.state.status, "PAUSED_QUOTA_WINDOW");
  assert.equal(fakeCtrl.state.quotaWindowResumeAt, resetAt + 61000);
  assert.equal(fakeCtrl.state.pendingOutbound.fileSpecs.length, 1);
  assert.match(statusEvents[0].detail, /auto-resuming in 31m/);
});

test("test_maybeAutoResumeOnHeartbeat_rollover61s", async () => {
  let nowMs = FIXED_NOW;
  const resetAt = FIXED_NOW + 600000;
  let resumeCalls = 0;
  let livePct = 94;

  const fakeCtrl = {
    yoloAutoStart: true, _loopRunning: false, _resumePending: false,
    _customNowFn: () => nowMs, pathScopeGetter: () => "/u/0/app/c1",
    runtimeMessenger: async () => ({
      ok: true,
      snapshot: { accountSlot: 0, fiveHourPct: livePct, fiveHourResetAt: livePct >= 92 ? resetAt + 3600000 : FIXED_NOW + 18000000, weeklyPct: 15, sampledAt: nowMs },
    }),
    state: { status: "PAUSED_QUOTA_WINDOW", quotaWindowResumeAt: resetAt + 61000, pendingOutbound: { gear: "HIGH", prompt: "[HIGH]\nGo" } },
    _setStatus(st, detail) { this.state.status = st; this.state.statusDetail = detail; },
    async resumeSprint() { resumeCalls += 1; this.state.status = "RUNNING"; return true; },
  };

  nowMs = resetAt + 60000;
  assert.equal(await SprintQuotaPacer.maybeAutoResumeOnHeartbeat(fakeCtrl, nowMs), false);
  assert.equal(resumeCalls, 0);

  nowMs = resetAt + 61000;
  livePct = 10;
  fakeCtrl.yoloAutoStart = false;
  assert.equal(await SprintQuotaPacer.maybeAutoResumeOnHeartbeat(fakeCtrl, nowMs), false);
  assert.equal(resumeCalls, 0);

  fakeCtrl.yoloAutoStart = true;
  assert.equal(await SprintQuotaPacer.maybeAutoResumeOnHeartbeat(fakeCtrl, nowMs), true);
  assert.equal(resumeCalls, 1);
  assert.equal(fakeCtrl.state.quotaWindowResumeAt, null);
});

test("test_formatPillOverride_and_jsdocHygiene", () => {
  assert.equal(SprintQuotaPacer.formatPillOverride({ status: "PAUSED_QUOTA" }, FIXED_NOW), null);
  const ov = SprintQuotaPacer.formatPillOverride({ status: "PAUSED_QUOTA_WINDOW", quotaWindowResumeAt: FIXED_NOW + 14 * 60 * 1000 }, FIXED_NOW);
  assert.deepEqual(ov, { label: "QUOTA 14m", icon: "⏳", tone: "warn" });

  const unsampled = SprintQuotaPacer.evaluateQuotaDecision(null, { gear: "HIGH", fiveHourPausePct: 91, weeklyPausePct: 88 });
  assert.equal(unsampled.action, "proceed");
  assert.equal(unsampled.fiveHourPausePct, 91);
  assert.equal(unsampled.weeklyPausePct, 88);

  const srcPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../lib/javascript/mxy/chatx/SprintQuotaPacer.js");
  assert.deepEqual(findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintQuotaPacer.js"), []);
});
