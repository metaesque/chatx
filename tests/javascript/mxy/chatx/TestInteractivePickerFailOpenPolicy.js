import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { InteractivePickerFailOpenPolicy } from "../../../../lib/javascript/mxy/chatx/InteractivePickerFailOpenPolicy.js";

const UNV_CARBON = {
  verified: false,
  statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
  quotaDowngraded: false,
  pageState: GemxConfig.PAGE_STATES.IDLE,
  activeSummary: "4 Carbon",
  pillText: "4 Carbon",
  pillMounted: true,
  menuFound: false,
  activeSlot: "1",
};

const UNV_NO_PILL = {
  verified: false,
  statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
  quotaDowngraded: false,
  pageState: GemxConfig.PAGE_STATES.IDLE,
  activeSummary: "",
  pillText: "",
  pillMounted: false,
  menuFound: false,
  activeSlot: "0",
};

test("test_hasExplicitModelSwitch", () => {
  assert.equal(InteractivePickerFailOpenPolicy.hasExplicitModelSwitch({ gear: "HIGH" }, { prompt: "[HIGH]\nCheck pill" }), false);
  assert.equal(InteractivePickerFailOpenPolicy.hasExplicitModelSwitch({ model: "4 Neon", gear: "HIGH", allowFamilySwitch: false }, { prompt: "[HIGH]\nImplicit" }), false);
  assert.equal(InteractivePickerFailOpenPolicy.hasExplicitModelSwitch({ gear: "HIGH" }, { prompt: "/neon high\nSwitch" }), true);
  assert.equal(InteractivePickerFailOpenPolicy.hasExplicitModelSwitch({ model: "4 Neon", gear: "HIGH" }, {}), true);
  assert.equal(InteractivePickerFailOpenPolicy.hasExplicitModelSwitch({ allowFamilySwitch: true }, {}), true);
  assert.equal(InteractivePickerFailOpenPolicy.hasExplicitModelSwitch({ model: "4 Neon", allowFamilySwitch: false }, { model: "4 Carbon" }), true);
});

test("test_isInteractiveNonYolo", () => {
  assert.equal(InteractivePickerFailOpenPolicy.isInteractiveNonYolo({ gear: "HIGH", prompt: "[HIGH]\nHello" }), true);
  assert.equal(InteractivePickerFailOpenPolicy.isInteractiveNonYolo({ isSprintTurn: true }), false);
  assert.equal(InteractivePickerFailOpenPolicy.isInteractiveNonYolo({ startSprintDiscovery: true }), false);
  assert.equal(InteractivePickerFailOpenPolicy.isInteractiveNonYolo({ freshTab: true }), false);
  assert.equal(InteractivePickerFailOpenPolicy.isInteractiveNonYolo({ target: "new" }), false);
  assert.equal(InteractivePickerFailOpenPolicy.isInteractiveNonYolo({ seedSprintState: { plan: {} } }), false);
  assert.equal(InteractivePickerFailOpenPolicy.isInteractiveNonYolo({ autonomyMode: "yolo" }), false);
  assert.equal(InteractivePickerFailOpenPolicy.isInteractiveNonYolo({ type: GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF }), false);
});

test("test_hasMountedModelPill", () => {
  assert.equal(InteractivePickerFailOpenPolicy.hasMountedModelPill({ pillMounted: true, pillText: "4 Carbon" }), true);
  assert.equal(InteractivePickerFailOpenPolicy.hasMountedModelPill({ pillMounted: false, activeSummary: "4 Carbon" }), false);
  assert.equal(InteractivePickerFailOpenPolicy.hasMountedModelPill({ activeSummary: "none detected" }), false);
  assert.equal(InteractivePickerFailOpenPolicy.hasMountedModelPill({ activeSummary: "4 Carbon" }), true);
});

test("test_shouldFailOpen_strictHold", () => {
  assert.equal(
    InteractivePickerFailOpenPolicy.shouldFailOpen(
      { model: "", gear: "HIGH", allowFamilySwitch: false },
      UNV_CARBON,
      { prompt: "[HIGH]\nContinue chat", shouldSend: true }
    ),
    false
  );
  assert.equal(
    InteractivePickerFailOpenPolicy.shouldFailOpen(
      { model: "", gear: "HIGH", allowFamilySwitch: false },
      UNV_NO_PILL,
      { prompt: "[HIGH]\nUnmounted pill", shouldSend: true }
    ),
    false
  );
  assert.equal(
    InteractivePickerFailOpenPolicy.shouldFailOpen(
      { model: "", gear: "HIGH", allowFamilySwitch: false },
      { ...UNV_CARBON, statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED, quotaDowngraded: true },
      { prompt: "[HIGH]\nQuota" }
    ),
    false
  );
  assert.equal(
    InteractivePickerFailOpenPolicy.shouldFailOpen(
      { model: "", gear: "HIGH", allowFamilySwitch: false },
      { ...UNV_CARBON, statusCode: GemxConfig.PICKER_STATUS.EDITOR_BUSY },
      { prompt: "[HIGH]\nBusy" }
    ),
    false
  );
  assert.equal(
    InteractivePickerFailOpenPolicy.shouldFailOpen(
      { model: "4 Neon", gear: "HIGH", allowFamilySwitch: true },
      UNV_CARBON,
      { isSprintTurn: true, freshTab: true }
    ),
    false
  );
});

test("test_formatUnverifiedWarning", () => {
  const withPill = InteractivePickerFailOpenPolicy.formatUnverifiedWarning({ gear: "HIGH" }, UNV_CARBON, {});
  assert.ok(withPill.includes("on 4 Carbon"));
  assert.ok(withPill.includes("pillText='4 Carbon'"));

  const noPill = InteractivePickerFailOpenPolicy.formatUnverifiedWarning({ gear: "HIGH" }, UNV_NO_PILL, {});
  assert.ok(noPill.includes("(no mounted pill detected)"));
  assert.ok(noPill.includes("pillText='none'"));
});

test("test_evaluateStageResult", () => {
  const heldInteractive = InteractivePickerFailOpenPolicy.evaluateStageResult(
    { model: "", gear: "HIGH", allowFamilySwitch: false },
    UNV_CARBON,
    { prompt: "[HIGH]\nInteractive send" }
  );
  assert.equal(heldInteractive.failOpen, false);
  assert.equal(heldInteractive.statusCode, GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI);
  assert.equal(heldInteractive.quotaDowngraded, false);
  assert.equal(heldInteractive.pillText, "4 Carbon");
  assert.equal(heldInteractive.pillMounted, true);
  assert.equal(heldInteractive.menuFound, false);
  assert.equal(heldInteractive.activeSlot, "1");
  assert.ok(heldInteractive.logMsg.includes("pillText='4 Carbon'"));
  assert.ok(heldInteractive.logMsg.includes("menuFound=false"));
  assert.ok(heldInteractive.logMsg.includes("activeSlot=1"));

  const heldWithCustomMsg = InteractivePickerFailOpenPolicy.evaluateStageResult(
    { model: "", gear: "HIGH" },
    { ...UNV_CARBON, logMsg: "Submenu row missing" },
    { prompt: "[HIGH]\nCustom log" }
  );
  assert.equal(heldWithCustomMsg.failOpen, false);
  assert.ok(heldWithCustomMsg.error.includes("Submenu row missing"));
  assert.ok(heldWithCustomMsg.error.includes("activeSlot=1"));

  const heldSprint = InteractivePickerFailOpenPolicy.evaluateStageResult(
    { model: "4 Neon", gear: "HIGH", allowFamilySwitch: true },
    UNV_NO_PILL,
    { isSprintTurn: true }
  );
  assert.equal(heldSprint.failOpen, false);
  assert.equal(heldSprint.statusCode, GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI);
  assert.ok(heldSprint.error.includes("4 Neon [HIGH]"));
});

test("test_evaluateBootstrapGuardFailure", () => {
  const heldInteractive = InteractivePickerFailOpenPolicy.evaluateBootstrapGuardFailure(UNV_CARBON, {
    gear: "HIGH",
    promptText: "[HIGH]\nManual send",
    isSprintRunning: false,
  });
  assert.equal(heldInteractive.failOpen, false);
  assert.equal(heldInteractive.warning, "");

  const heldNoPill = InteractivePickerFailOpenPolicy.evaluateBootstrapGuardFailure(UNV_NO_PILL, {
    gear: "HIGH",
    promptText: "[HIGH]\nManual send without pill",
    isSprintRunning: false,
  });
  assert.equal(heldNoPill.failOpen, false);

  const blockedSlash = InteractivePickerFailOpenPolicy.evaluateBootstrapGuardFailure(UNV_NO_PILL, {
    gear: "HIGH",
    promptText: "/neon high\nSwitch family",
    isSprintRunning: false,
  });
  assert.equal(blockedSlash.failOpen, false);

  const blockedSprint = InteractivePickerFailOpenPolicy.evaluateBootstrapGuardFailure(UNV_NO_PILL, {
    gear: "HIGH",
    promptText: "[HIGH]\nActive sprint",
    isSprintRunning: true,
  });
  assert.equal(blockedSprint.failOpen, false);
});

test("test_normalizeRelayOrInjectorOutcome", () => {
  const held = InteractivePickerFailOpenPolicy.normalizeRelayOrInjectorOutcome(
    { ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, pillText: "4 Carbon" },
    { gear: "HIGH" }
  );
  assert.equal(held.failOpen, false);
  assert.equal(held.sent, false);

  const explicit = InteractivePickerFailOpenPolicy.normalizeRelayOrInjectorOutcome(
    { ok: true, sent: true, failOpenUnverified: true, pickerWarning: "Warning: unverified pill" },
    { gear: "HIGH" }
  );
  assert.equal(explicit.failOpen, true);
  assert.equal(explicit.sent, true);
  assert.equal(explicit.warning, "Warning: unverified pill");
});

test("test_formatCardNotice", () => {
  const note = InteractivePickerFailOpenPolicy.formatCardNotice(
    "PROBE",
    { ok: true, sent: true, failOpenUnverified: true, pillText: "4 Carbon", menuFound: false, activeSlot: "2" },
    { gear: "HIGH" }
  );
  assert.ok(note.startsWith("[PROBE] Sent cleanly (fail-open):"));
  assert.ok(note.includes("activeSlot=2"));
  assert.equal(InteractivePickerFailOpenPolicy.formatCardNotice("READ", { ok: true, sent: true }), "");
});
