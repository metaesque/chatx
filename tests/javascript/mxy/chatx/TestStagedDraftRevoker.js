import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ComposerDomStamper } from "../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js";
import { FailureLogDeduplicator } from "../../../../lib/javascript/mxy/chatx/FailureLogDeduplicator.js";
import { StagedDraftRevoker } from "../../../../lib/javascript/mxy/chatx/StagedDraftRevoker.js";

function buildMockComposerDom({ initialPrompt = "", trayChips = [] } = {}) {
  const removedNames = [];
  const editor = {
    tagName: "DIV",
    className: "ql-editor",
    children: [],
    textContent: initialPrompt,
    innerText: initialPrompt,
    innerHTML: initialPrompt,
    getAttribute(k) {
      return k === "contenteditable" ? "true" : null;
    },
    dispatchEvent() {},
  };

  const chipNodes = trayChips.map((chipName) => {
    const btn = {
      tagName: "BUTTON",
      parentElement: null,
      getAttribute(k) {
        return k === "aria-label" ? `Remove ${chipName}` : null;
      },
      closest() {
        return null;
      },
      click() {
        removedNames.push(chipName);
        const idx = chipNodes.indexOf(chip);
        if (idx >= 0) chipNodes.splice(idx, 1);
      },
    };
    const chip = {
      tagName: "DIV",
      textContent: chipName,
      parentElement: null,
      getAttribute(k) {
        return k === "data-composer-chip" ? chipName : null;
      },
      querySelectorAll(sel) {
        return sel.includes("Remove") ? [btn] : [];
      },
      querySelector(sel) {
        return sel.includes("Remove") ? btn : null;
      },
      closest() {
        return null;
      },
    };
    btn.parentElement = chip;
    return chip;
  });

  const tray = {
    tagName: "DIV",
    parentElement: null,
    querySelectorAll(sel) {
      if (sel.includes("Remove")) {
        return chipNodes.map((c) => c.querySelector("Remove")).filter(Boolean);
      }
      if (sel === "[data-composer-chip]") return chipNodes.slice();
      return [];
    },
  };
  for (const c of chipNodes) c.parentElement = tray;

  let bannerRemoved = 0;
  const recoveryBanner = {
    remove() {
      bannerRemoved += 1;
    },
  };

  const doc = {
    querySelector(sel) {
      if (sel.includes("ql-editor") || sel.includes("contenteditable")) return editor;
      if (sel.startsWith('[data-gemx-recovery="turn-')) return recoveryBanner;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes("rich-textarea")) return [tray];
      if (sel.startsWith('[data-gemx-recovery="turn-')) return [recoveryBanner];
      return [];
    },
  };

  const setEditorText = (txt) => {
    editor.textContent = txt;
    editor.innerText = txt;
    editor.innerHTML = txt;
  };

  return {
    doc,
    editor,
    chipNodes,
    removedNames,
    setEditorText,
    getBannerRemoved: () => bannerRemoved,
  };
}

test("test_recordAutoStagedDraft_and_hashMatch", () => {
  const hud = {};
  const tracker = {};
  const ctrl = { hud, recoveryTracker: tracker };
  hud.sprintController = ctrl;
  hud.recoveryTracker = tracker;

  assert.equal(
    StagedDraftRevoker.recordAutoStagedDraft(ctrl, {
      turnNumber: 4,
      promptText: "Human draft",
      isHumanTyped: true,
    }),
    null
  );

  const rawPrompt = "[MED]\nRetry Batch b1-fence-settle\n* Fix item A\n* Fix item B";
  const prov = StagedDraftRevoker.recordAutoStagedDraft(ctrl, {
    turnNumber: 4,
    reason: "stream_retry",
    promptText: rawPrompt,
    fileSpecs: [
      { uploadName: "sprint_b1_fail_1.txt" },
      { name: "manifest.json" },
      { uploadName: "sprint_b1_fail_1.txt" },
    ],
  });
  assert.equal(prov.autoStagedForTurn, 4);
  assert.equal(prov.autoStagedReason, "stream_retry");
  assert.deepEqual(prov.autoStagedChipNames, ["sprint_b1_fail_1.txt", "manifest.json.txt"]);
  assert.deepEqual(StagedDraftRevoker.getAutoStagedDraft(hud), prov);
  assert.deepEqual(StagedDraftRevoker.getAutoStagedDraft(tracker), prov);

  const stampedVariant =
    "Retry Batch b1-fence-settle\n- Fix item A\n- Fix item B\n\n[WMC-KV t=5 pin=ab12cd T1#02=e06e21]";
  assert.equal(StagedDraftRevoker.computePromptHash(stampedVariant), prov.autoStagedPromptHash);

  const dom = buildMockComposerDom({ initialPrompt: stampedVariant });
  assert.equal(StagedDraftRevoker.doesComposerMatchProvenance(dom.doc, prov), true);

  dom.setEditorText("Wait, I typed my own steering instructions here.");
  assert.equal(StagedDraftRevoker.doesComposerMatchProvenance(dom.doc, prov), false);
  assert.equal(StagedDraftRevoker.clearProvenance(hud), true);
  assert.equal(StagedDraftRevoker.getAutoStagedDraft(ctrl), null);
});

test("test_clearAutoStagedComposerAndChips_humanGuard", () => {
  const retryText = "[HIGH]\nMissing expected_files in Batch B2 — emit remaining files.";
  const prov = StagedDraftRevoker.recordAutoStagedDraft(
    {},
    {
      turnNumber: 3,
      reason: "incomplete_batch",
      promptText: retryText,
      fileSpecs: [{ uploadName: "sprint_b2_fail_1.txt" }],
    }
  );

  const humanDom = buildMockComposerDom({
    initialPrompt: "My manual composer note — never wipe this!",
    trayChips: ["sprint_b2_fail_1.txt", "my_manual_spec.txt"],
  });
  const humanRes = StagedDraftRevoker.clearAutoStagedComposerAndChips(humanDom.doc, prov);
  assert.equal(humanRes.composerCleared, false);
  assert.equal(humanRes.preservedHumanText, true);
  assert.equal(humanDom.editor.textContent, "My manual composer note — never wipe this!");
  assert.equal(humanDom.chipNodes.length, 2);

  const injector = {};
  FailureLogDeduplicator.recordComposerStagedSpecs(
    injector,
    [{ uploadName: "sprint_b2_fail_1.txt", content: "Traceback..." }],
    "/app/c1"
  );
  const autoDom = buildMockComposerDom({
    initialPrompt: retryText + "\n[WMC-KV t=4 pin=112233]",
    trayChips: ["my_manual_spec.txt", "sprint_b2_fail_1.txt"],
  });
  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_doc, nextTxt) => autoDom.setEditorText(nextTxt);
  try {
    const autoRes = StagedDraftRevoker.clearAutoStagedComposerAndChips(autoDom.doc, prov, { injector });
    assert.equal(autoRes.composerCleared, true);
    assert.equal(autoRes.preservedHumanText, false);
    assert.deepEqual(autoRes.removedChips, ["sprint_b2_fail_1.txt"]);
    assert.equal(autoDom.editor.textContent, "");
    assert.equal(autoDom.chipNodes.length, 1);
    assert.equal(autoDom.chipNodes[0].textContent, "my_manual_spec.txt");
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});

test("test_maybeRevokeOnValidTurnOrApply_domAndApply", () => {
  const stagedPrompt = "[MED]\nIMPORTANT: Turn #5 aborted — retry Batch B1.";
  const dom = buildMockComposerDom({
    initialPrompt: stagedPrompt,
    trayChips: ["read_slices_pack.txt", "user_context.txt"],
  });

  let resumedCount = 0;
  let toastVisible = true;
  const turn5 = {
    turnNumber: 5,
    isStreaming: false,
    failureVerdict: { isFailed: true, reasonCode: "MISSING_ACTION_BAR", reasonLabel: "Aborted" },
    captureBlocks: [],
  };
  const hud = {
    doc: dom.doc,
    turns: [turn5],
    appliedBlockIds: new Set(),
    _activeAbortTurn: turn5,
    _activeAbortKey: "/app/c5#t5:MISSING_ACTION_BAR",
    els: {
      abortToast: {
        classList: {
          remove(cls) {
            if (cls === "visible") toastVisible = false;
          },
        },
      },
    },
  };
  const ctrl = {
    doc: dom.doc,
    hud,
    appliedBlockIds: hud.appliedBlockIds,
    state: {
      status: "PAUSED_STREAM_ERROR",
      autonomyMode: "yolo",
      pendingOutbound: { prompt: stagedPrompt },
      stagedBySprintInComposer: { hash: "abc" },
      streamRetryCount: 1,
    },
    hasPlan: () => true,
    hasPlanOrSeed: () => true,
    getTurns: () => hud.turns,
    _persistState() {},
    resumeSprint() {
      resumedCount += 1;
      return Promise.resolve(true);
    },
  };
  hud.sprintController = ctrl;

  StagedDraftRevoker.recordAutoStagedDraft(ctrl, {
    turnNumber: 5,
    reason: "stream_retry",
    promptText: stagedPrompt,
    fileSpecs: [{ name: "read_slices_pack.txt" }],
  });

  const premature = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ hud, ctrl, trigger: "dom_mount" });
  assert.equal(premature.revoked, false);
  assert.equal(premature.reason, "no_valid_block");

  turn5.captureBlocks = [
    { blockId: "b5-late", isCaptureBlock: true, allTagsClosed: true, channels: ["FILE"] },
  ];
  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_doc, nextTxt) => dom.setEditorText(nextTxt);
  try {
    const healed = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ hud, ctrl, trigger: "dom_mount" });
    assert.equal(healed.revoked, true);
    assert.equal(healed.composerCleared, true);
    assert.deepEqual(healed.removedChips, ["read_slices_pack.txt"]);
    assert.equal(healed.yoloResumed, true);
    assert.equal(resumedCount, 1);
    assert.equal(toastVisible, false);
    assert.equal(dom.getBannerRemoved() >= 1, true);
    assert.equal(turn5.failureVerdict.isFailed, false);
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(ctrl.state.streamRetryCount, 0);
    assert.equal(StagedDraftRevoker.getAutoStagedDraft(hud), null);

    dom.setEditorText("[HIGH]\n422 repair draft for Turn #5");
    StagedDraftRevoker.recordAutoStagedDraft(hud, {
      turnNumber: 5,
      reason: "quarantine_repair",
      promptText: "[HIGH]\n422 repair draft for Turn #5",
      fileSpecs: [],
    });
    const wrongTurn = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({
      hud,
      ctrl,
      trigger: "apply_success",
      turnNumber: 4,
    });
    assert.equal(wrongTurn.revoked, false);

    const onApply = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({
      hud,
      ctrl,
      trigger: "apply_success",
      turnNumber: 5,
    });
    assert.equal(onApply.revoked, true);
    assert.equal(onApply.composerCleared, true);
    assert.equal(onApply.yoloResumed, false);
    assert.equal(dom.editor.textContent, "");
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/StagedDraftRevoker.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "StagedDraftRevoker.js"),
    []
  );
});

test("test_revokeOnManualResolution_cleansAll", () => {
  const repairDraft = "[HIGH]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR - Batch b7";
  const dom = buildMockComposerDom({
    initialPrompt: repairDraft,
    trayChips: ["last_test_output_b7_try1.txt", "SPRIN_b7_pack.txt"],
  });
  let testToastVisible = true;
  let abortToastVisible = true;
  const ackedRuns = [];
  const turn6 = {
    turnNumber: 6,
    isStreaming: false,
    failureVerdict: { isFailed: true, reasonCode: "EMPTY", reasonLabel: "Empty" },
  };
  const hud = {
    doc: dom.doc,
    turns: [turn6],
    pendingFailedTestMeta: { mtime: 42.5, test_run_id: 14 },
    bridge: {
      ackTestRun: (arg) => {
        ackedRuns.push(arg);
        return Promise.resolve({ ok: true });
      },
    },
    els: {
      testToast: {
        classList: {
          contains: (c) => c === "visible" && testToastVisible,
          remove: (c) => {
            if (c === "visible") testToastVisible = false;
          },
        },
      },
      abortToast: {
        classList: {
          remove: (c) => {
            if (c === "visible") abortToastVisible = false;
          },
        },
      },
    },
  };
  const ctrl = {
    doc: dom.doc,
    hud,
    state: {
      pendingOutbound: { prompt: repairDraft, outboundKind: "repair_tests" },
      stagedBySprintInComposer: { hash: "beef" },
      streamRetryCount: 2,
      missingFilesPromptCount: 1,
    },
    _persistState() {},
  };
  hud.sprintController = ctrl;

  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_doc, nextTxt) => dom.setEditorText(nextTxt);
  try {
    const res = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({
      ctrl,
      hud,
      trigger: "apply_success",
      turnNumber: 6,
    });
    assert.equal(res.revoked, true);
    assert.equal(res.composerCleared, true);
    assert.equal(res.preservedHumanText, false);
    assert.equal(dom.editor.textContent, "");
    assert.deepEqual(dom.removedNames, ["last_test_output_b7_try1.txt", "SPRIN_b7_pack.txt"]);
    assert.equal(testToastVisible, false);
    assert.equal(abortToastVisible, false);
    assert.equal(hud.pendingFailedTestMeta, null);
    assert.equal(ackedRuns.length, 1);
    assert.equal(ackedRuns[0].test_run_id, 14);
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(ctrl.state.streamRetryCount, 0);
    assert.equal(turn6.failureVerdict.isFailed, false);

    dom.setEditorText("Operator custom note in composer - preserve.");
    const humanDom = buildMockComposerDom({
      initialPrompt: "Operator custom note in composer - preserve.",
      trayChips: ["operator_notes.txt"],
    });
    hud.doc = humanDom.doc;
    ctrl.doc = humanDom.doc;
    hud.pendingFailedTestMeta = { mtime: 50.1, test_run_id: 15 };
    testToastVisible = true;
    const humanRes = StagedDraftRevoker.revokeOnManualResolution({ ctrl, hud, turnNumber: 6 });
    assert.equal(humanRes.revoked, true);
    assert.equal(humanRes.composerCleared, false);
    assert.equal(humanRes.preservedHumanText, true);
    assert.equal(humanDom.editor.textContent, "Operator custom note in composer - preserve.");
    assert.equal(humanDom.chipNodes.length, 1);
    assert.equal(testToastVisible, false);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});

test("test_revokeForManualResolution_wipesChipsAndToasts", () => {
  const debugDraft = "[MED]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR — Batch b7";
  const dom = buildMockComposerDom({
    initialPrompt: debugDraft,
    trayChips: ["last_test_output.txt", "SP_b7_pack.txt"],
  });
  let testToastVisible = true;
  let abortToastVisible = true;
  const hud = {
    doc: dom.doc,
    pendingFailedTestMeta: { test_run_id: 14, mtime: 500.25 },
    els: {
      testToast: {
        classList: {
          contains: (cls) => cls === "visible" && testToastVisible,
          remove: (cls) => {
            if (cls === "visible") testToastVisible = false;
          },
        },
      },
      abortToast: {
        classList: {
          remove: (cls) => {
            if (cls === "visible") abortToastVisible = false;
          },
        },
      },
    },
  };
  const ctrl = {
    doc: dom.doc,
    hud,
    state: {
      status: "PAUSED_QUARANTINE",
      pendingOutbound: { prompt: debugDraft, outboundKind: "repair_tests" },
      stagedBySprintInComposer: { hash: "deadbeef" },
      streamRetryCount: 2,
    },
    _persistState() {},
  };
  hud.sprintController = ctrl;

  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_doc, nextTxt) => dom.setEditorText(nextTxt);
  try {
    const res = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({
      hud,
      ctrl,
      trigger: "apply_success",
      turnNumber: 6,
    });
    assert.equal(res.revoked, true);
    assert.equal(res.composerCleared, true);
    assert.deepEqual(res.removedChips, ["last_test_output.txt", "SP_b7_pack.txt"]);
    assert.equal(dom.editor.textContent, "");
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(ctrl.state.stagedBySprintInComposer, null);
    assert.equal(hud.pendingFailedTestMeta, null);
    assert.equal(testToastVisible, false);
    assert.equal(abortToastVisible, false);

    dom.setEditorText("Operator custom note — preserve me.");
    ctrl.state.pendingOutbound = { prompt: debugDraft, outboundKind: "stream_retry" };
    testToastVisible = true;
    hud.pendingFailedTestMeta = { test_run_id: 15 };
    const manualRes = StagedDraftRevoker.revokeForManualResolution({ hud, ctrl, doc: dom.doc });
    assert.equal(manualRes.revoked, true);
    assert.equal(manualRes.preservedHumanText, true);
    assert.equal(dom.editor.textContent, "Operator custom note — preserve me.");
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(hud.pendingFailedTestMeta, null);
    assert.equal(testToastVisible, false);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});

test("test_maybeRevokeOnValidTurnOrApply_crossTurn", () => {
  const stalePrompt = "[HIGH]\n### SPRINT AUTOMATED 1-ROUND TRACEBACK REPAIR - Turn 4";
  const dom = buildMockComposerDom({
    initialPrompt: stalePrompt + "\n[WMC-BLOCK-RECEIPTS v1 t=4: T3#1=APPLIED]\n[WMC-KV t=5 pin=ab12cd]",
    trayChips: ["last_test_output_b1_try1.txt", "sprint_b1_fail_2.txt", "user_context.txt"],
  });
  let testToastVisible = true;
  let abortToastVisible = true;
  const turn4 = {
    turnNumber: 4,
    isStreaming: false,
    failureVerdict: { isFailed: true, reasonCode: "TEST_FAIL", reasonLabel: "Failed" },
    captureBlocks: [],
  };
  const turn5 = {
    turnNumber: 5,
    isStreaming: false,
    failureVerdict: { isFailed: false },
    captureBlocks: [{ blockId: "b5-fix", isCaptureBlock: true, allTagsClosed: true, channels: ["PATCH"] }],
  };
  const hud = {
    doc: dom.doc,
    turns: [turn4, turn5],
    appliedBlockIds: new Set(),
    pendingFailedTestMeta: { test_run_id: 21, mtime: 88.4 },
    _activeAbortTurn: turn4,
    els: {
      testToast: {
        classList: {
          contains: (c) => c === "visible" && testToastVisible,
          remove: (c) => { if (c === "visible") testToastVisible = false; },
        },
      },
      abortToast: {
        classList: { remove: (c) => { if (c === "visible") abortToastVisible = false; } },
      },
    },
  };
  const ctrl = {
    doc: dom.doc,
    hud,
    appliedBlockIds: hud.appliedBlockIds,
    state: {
      status: "PAUSED",
      autonomyMode: "manual",
      pendingOutbound: { prompt: stalePrompt, outboundKind: "repair_tests" },
      stagedBySprintInComposer: { hash: "cafe" },
    },
    hasPlan: () => true,
    hasPlanOrSeed: () => true,
    getTurns: () => hud.turns,
    _persistState() {},
  };
  hud.sprintController = ctrl;

  StagedDraftRevoker.recordAutoStagedDraft(ctrl, {
    turnNumber: 4,
    reason: "stream_retry",
    promptText: stalePrompt,
    fileSpecs: [{ uploadName: "last_test_output_b1_try1.txt" }],
  });

  const origReplace = ComposerDomStamper.replaceStagedComposerDom;
  ComposerDomStamper.replaceStagedComposerDom = (_d, nextTxt) => dom.setEditorText(nextTxt);
  try {
    const olderTurn = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({
      hud, ctrl, trigger: "dom_mount", turnNumber: 3,
    });
    assert.equal(olderTurn.revoked, false);
    assert.equal(olderTurn.reason, "turn_mismatch");

    const mountedTurn5 = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({
      hud, ctrl, trigger: "dom_mount",
    });
    assert.equal(mountedTurn5.revoked, true);
    assert.equal(mountedTurn5.turnNumber, 5);
    assert.equal(mountedTurn5.composerCleared, true);
    assert.deepEqual(mountedTurn5.removedChips, ["last_test_output_b1_try1.txt", "sprint_b1_fail_2.txt"]);
    assert.equal(dom.chipNodes.length, 1);
    assert.equal(dom.chipNodes[0].textContent, "user_context.txt");
    assert.equal(ctrl.state.pendingOutbound, null);
    assert.equal(testToastVisible, false);
    assert.equal(abortToastVisible, false);
    assert.equal(turn4.failureVerdict.isFailed, false);

    dom.setEditorText(stalePrompt);
    testToastVisible = true;
    hud.pendingFailedTestMeta = { test_run_id: 22, mtime: 91.0 };
    StagedDraftRevoker.recordAutoStagedDraft(ctrl, {
      turnNumber: 4,
      reason: "quarantine_repair",
      promptText: stalePrompt,
      fileSpecs: [],
    });
    const crossTurnApply = StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({
      hud, ctrl, trigger: "apply_success", turnNumber: 5,
    });
    assert.equal(crossTurnApply.revoked, true);
    assert.equal(crossTurnApply.turnNumber, 5);
    assert.equal(crossTurnApply.composerCleared, true);
    assert.equal(dom.editor.textContent, "");
    assert.equal(testToastVisible, false);
  } finally {
    ComposerDomStamper.replaceStagedComposerDom = origReplace;
  }
});
