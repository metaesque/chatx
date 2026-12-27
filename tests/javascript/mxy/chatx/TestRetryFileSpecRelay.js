import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { RetryFileSpecRelay } from "../../../../lib/javascript/mxy/chatx/RetryFileSpecRelay.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";

test("test_normalizeFileSpecs_dedupes", () => {
  const out = RetryFileSpecRelay.normalizeFileSpecs([
    null,
    { name: "pack_a.txt", content: "alpha" },
    { name: "PACK_A.TXT", content: "dup" },
    { rel_path: "gemx/a.js", safeName: "a.js", content: "beta" },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].name, "pack_a.txt");
  assert.equal(out[1].rel_path, "gemx/a.js");
});

test("test_collectCandidateSpecs_isolation", () => {
  const seedSpec = { name: "mvip_seed.txt", content: "seed" };
  const batchSpec = { name: "batch_pack.txt", content: "batch" };
  const probeSpec = { name: "probe_t1.txt", content: "probe" };
  const specFromTurn = { name: "spec_chip.txt", content: "from-spec" };
  const probeStates = new Map([["p1", { turnNumber: 1, lastFileSpecs: [probeSpec] }]]);

  const postPlan = RetryFileSpecRelay.collectCandidateSpecs({
    spec: { fileSpecs: [specFromTurn] },
    lastOut: { outboundKind: "batch_step", fileSpecs: [batchSpec, seedSpec] },
    seedFileSpecs: [seedSpec],
    hasPlan: true,
    probeController: { cardStates: probeStates },
    turnNumber: 2,
  });
  const postNames = postPlan.map((s) => s.name);
  assert.deepEqual(postNames, ["spec_chip.txt", "batch_pack.txt", "probe_t1.txt"]);

  const prePlan = RetryFileSpecRelay.collectCandidateSpecs({
    lastOut: { outboundKind: "seed_turn0", fileSpecs: [] },
    seedFileSpecs: [seedSpec],
    hasPlan: false,
    turnNumber: 1,
  });
  assert.deepEqual(prePlan.map((s) => s.name), ["mvip_seed.txt"]);
});

test("test_buildAbortedRetryForwardOpts", () => {
  const ctrl = new SprintController({ sessionStore: null, getTurns: () => [{ turnNumber: 1, attachedChips: ["committed.txt"] }] });
  ctrl.state.plan = {
    sprint_id: "CHELAX-PACE",
    target_projects: ["chatx"],
    currentBatchIndex: 0,
    tier: "standard",
    batches: [{ id: "B1", title: "One", gear: "HIGH", model: "4 Carbon", tier: "frontier", expected_files: ["gemx/a.js"], prompt: "Go" }],
  };
  ctrl.state.status = SprintController.STATUS.PAUSED_STREAM_ERROR;
  ctrl.state.lastOutbound = {
    outboundKind: "batch_step",
    model: "4 Carbon",
    modelSlug: "4-carbon",
    tier: "frontier",
    fileSpecs: [
      { name: "committed.txt", content: "old" },
      { name: "batch_b1.txt", content: "fresh" },
    ],
  };

  const fwd = RetryFileSpecRelay.buildAbortedRetryForwardOpts({
    turn: { turnNumber: 2 },
    sprintController: ctrl,
    fileSpecs: [{ name: "batch_b1.txt", content: "dup" }, { name: "extra_pack.txt", content: "extra" }],
  });
  assert.equal(fwd.model, "4 Carbon");
  assert.equal(fwd.modelSlug, "4-carbon");
  assert.equal(fwd.tier, "frontier");
  assert.equal(fwd.allowFamilySwitch, true);
  assert.deepEqual(fwd.fileSpecs.map((s) => s.name), ["batch_b1.txt", "extra_pack.txt"]);

  const sameModel = RetryFileSpecRelay.buildAbortedRetryForwardOpts({
    spec: { sameModel: true, allowFamilySwitch: false },
    turn: { turnNumber: 2 },
  });
  assert.equal(sameModel.model, undefined);
  assert.equal(sameModel.tier, undefined);
  assert.equal(sameModel.allowFamilySwitch, false);
  assert.deepEqual(sameModel.fileSpecs, []);
});

test("test_forwardToStep_merges", () => {
  const step = RetryFileSpecRelay.forwardToStep(
    { type: "SEND_OUTBOUND", gear: "HIGH", prompt: "retry", fileSpecs: [{ name: "a.txt", content: "1" }] },
    { fileSpecs: [{ name: "a.txt", content: "1" }, { name: "b.txt", content: "2" }] }
  );
  assert.equal(step.type, "SEND_OUTBOUND");
  assert.deepEqual(step.fileSpecs.map((s) => s.name), ["a.txt", "b.txt"]);
});

test("test_resolveForController_forwards", () => {
  const doc = { title: "Google Gemini" };
  const ctrl = new SprintController({
    doc,
    sessionStore: null,
    getTurns: () => [
      { turnNumber: 1, attachedChips: ["old_committed.txt"] },
      { turnNumber: 2, attachedChips: [], spec: { fileSpecs: [{ name: "retry_spec.txt", content: "body" }] } },
    ],
  });
  ctrl.state.lastOutbound = {
    gear: "HIGH",
    prompt: "[HIGH]\nRun batch b4.",
    fileSpecs: [{ name: "old_committed.txt", content: "old" }],
    outboundKind: "batch_step",
  };
  const nextStep = ctrl._buildStreamRetryNextStep(
    "stream interrupted",
    { hasNewUserTurn: true, stopVisible: false },
    { turnNumber: 2, spec: { fileSpecs: [{ name: "retry_spec.txt", content: "body" }] } }
  );
  assert.equal(nextStep.type, "SEND_OUTBOUND");
  assert.deepEqual(nextStep.fileSpecs.map((s) => s.name), ["retry_spec.txt"]);

  ctrl._pinSprintTitle({ target_projects: ["chatx"], sprint_id: "CHELAX-DOM-HARV" });
  assert.equal(doc.title, "chatx: Sprint CHELAX-DOM-HARV");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/RetryFileSpecRelay.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "RetryFileSpecRelay.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(srcText, "RetryFileSpecRelay.js")[violKey], []);
});
