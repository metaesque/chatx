import test from "node:test";
import assert from "node:assert/strict";

import { RefusalStrikeLedger } from "../../../../lib/javascript/mxy/chatx/RefusalStrikeLedger.js";

test("test_isRefusalText_and_isRefusalTurn", () => {
  assert.equal(RefusalStrikeLedger.isRefusalText("I'm having a hard time fulfilling your request."), true);
  assert.equal(RefusalStrikeLedger.isRefusalText("Can I help you with something else?"), true);
  assert.equal(
    RefusalStrikeLedger.isRefusalText("I seem to be encountering an error. Can I try something else for you?"),
    true
  );
  assert.equal(RefusalStrikeLedger.isRefusalText("An error occurred"), false);
  assert.equal(RefusalStrikeLedger.isRefusalText("Normal architectural summary"), false);

  assert.equal(
    RefusalStrikeLedger.isRefusalTurn({
      isStreaming: false,
      rawVisibleText: "I seem to be encountering an error. Can I try something else for you?",
      captureBlocks: [],
    }),
    true
  );
  assert.equal(
    RefusalStrikeLedger.isRefusalTurn({
      isStreaming: false,
      rawVisibleText: "```js\nconst msg = 'Can I help you with something else?';\n```",
      captureBlocks: [],
    }),
    false
  );
});

test("test_loadMap_saveMap_and_migrateScope", () => {
  const backing = new Map();
  const store = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
  };
  const map1 = new Map([["/u/1/app", { turns: [1], count: 1 }]]);
  const saved = RefusalStrikeLedger.saveMap(store, map1, 12);
  assert.equal(saved.size, 1);

  const map2 = new Map();
  assert.equal(RefusalStrikeLedger.loadMap(store, map2), true);
  assert.equal(RefusalStrikeLedger.migrateScope(map2, ["/u/1/app", "/u/1/app/"], "/u/1/app/c1"), true);
  assert.equal(map2.has("/u/1/app"), false);
  assert.deepEqual(map2.get("/u/1/app/c1").turns, [1]);
});

test("test_recordStrike_and_clearAfterTurn", () => {
  let persists = 0;
  const fakeTracker = {
    pathScope: "/app/c9",
    refusalStrikes: new Map(),
    _persistToSessionStorage() {
      persists += 1;
    },
  };
  assert.equal(RefusalStrikeLedger.recordStrike(fakeTracker, 2), 1);
  assert.equal(RefusalStrikeLedger.recordStrike(fakeTracker, 2), 1);
  assert.equal(RefusalStrikeLedger.recordStrike(fakeTracker, 3), 2);
  assert.equal(persists, 2);

  assert.equal(RefusalStrikeLedger.clearAfterTurn(fakeTracker, 3), false);
  assert.equal(RefusalStrikeLedger.clearAfterTurn(fakeTracker, 4), true);
  assert.equal(fakeTracker.refusalStrikes.has("/app/c9"), false);
});

test("test_buildVerdict_and_resolveState", () => {
  const fakeTracker = { pathScope: "/app/c5", refusalStrikes: new Map() };
  const t1 = {
    turnNumber: 1,
    isStreaming: false,
    rawVisibleText: "I seem to be encountering an error. Can I try something else for you?",
    captureBlocks: [],
  };
  const v1 = RefusalStrikeLedger.buildVerdict(fakeTracker, t1, null);
  assert.equal(v1.reasonCode, "REFUSAL_STUB");
  assert.equal(v1.refusalStrike, 1);
  assert.equal(v1.retryDelayMs, 4000);
  assert.equal(v1.pauseRequired, false);
  assert.deepEqual(v1.routing, {
    sameModel: true,
    allowFamilySwitch: false,
    forcePickerReselect: false,
    slashHeader: "",
    retryDelayMs: 4000,
  });

  const s1 = RefusalStrikeLedger.resolveState(t1, v1, t1.rawVisibleText, fakeTracker, {});
  assert.equal(s1.routing.sameModel, true);
  assert.equal(s1.routing.allowFamilySwitch, false);
  assert.equal(s1.routing.forcePickerReselect, false);
  assert.equal(s1.routing.model, undefined);
  assert.equal(s1.retryDelayMs, 4000);

  const t2 = { turnNumber: 2, isStreaming: false, refusalStubDetected: true, rawVisibleText: "Stub", captureBlocks: [] };
  const s2 = RefusalStrikeLedger.resolveState(t2, null, "Stub", fakeTracker, {});
  assert.equal(s2.refusalStrike, 2);
  assert.equal(s2.retryDelayMs, 120000);
  assert.equal(s2.pauseRequired, false);
  assert.equal(s2.routing.sameModel, true);

  const t3 = { turnNumber: 3, isStreaming: false, refusalStubDetected: true, rawVisibleText: "Stub", captureBlocks: [] };
  const s3 = RefusalStrikeLedger.resolveState(t3, null, "Stub", fakeTracker, {});
  assert.equal(s3.refusalStrike, 3);
  assert.equal(s3.retryDelayMs, 300000);
  assert.equal(s3.pauseRequired, false);
  assert.equal(s3.routing.sameModel, true);

  const t4 = { turnNumber: 4, isStreaming: false, refusalStubDetected: true, rawVisibleText: "Stub", captureBlocks: [] };
  const s4 = RefusalStrikeLedger.resolveState(t4, null, "Stub", fakeTracker, {});
  assert.equal(s4.isRefusalStub, true);
  assert.equal(s4.refusalStrike, 4);
  assert.equal(s4.retryDelayMs, 0);
  assert.equal(s4.pauseRequired, true);
  assert.equal(s4.routing, null);
});

test("test_getStrike1Routing_and_formatRetryDraft", () => {
  const r1 = RefusalStrikeLedger.getStrike1Routing(1);
  assert.equal(r1.sameModel, true);
  assert.equal(r1.allowFamilySwitch, false);
  assert.equal(r1.forcePickerReselect, false);
  assert.equal(r1.slashHeader, "");
  assert.equal(r1.retryDelayMs, 4000);
  assert.equal(r1.model, undefined);
  r1.allowFamilySwitch = true;
  assert.equal(RefusalStrikeLedger.SAME_MODEL_ROUTING.allowFamilySwitch, false);
  assert.equal(RefusalStrikeLedger.getStrike1Routing(2).retryDelayMs, 120000);
  assert.equal(RefusalStrikeLedger.getStrike1Routing(3).retryDelayMs, 300000);
  assert.equal(RefusalStrikeLedger.getStrike1Routing(4), null);

  const draft = RefusalStrikeLedger.formatRetryDraft("/neon high\nImplement B5", "Please emit Batch B5.");
  assert.equal(draft.startsWith("/neon high\nImplement B5\n\n---\nIMPORTANT:"), true);
  assert.equal(draft.includes("/carbon high"), false);
  assert.match(draft, /Output zero prose/i);
  assert.match(draft, /surgical \[PATCH:rel_path\]/);
  assert.equal(draft.endsWith("Please emit Batch B5."), true);

  const rewrapped = RefusalStrikeLedger.formatRetryDraft(draft, "Please emit Batch B5.");
  assert.equal((rewrapped.match(/canned zero-code refusal stub/g) || []).length, 1);
});

test("test_formatRetryDraft_discovery", () => {
  const reconPrompt = "[HIGH]\n# CHELAX-WAKE-FIX\nIn Turn 1 Recon, read target slices.";
  assert.equal(RefusalStrikeLedger.isStage0Discovery(reconPrompt), true);

  const discDraft = RefusalStrikeLedger.formatRetryDraft(reconPrompt);
  assert.equal(discDraft.startsWith("[HIGH]\n# CHELAX-WAKE-FIX"), true);
  assert.equal(discDraft.includes("/carbon high"), false);
  assert.match(discDraft, /5-backtick Mode B discovery text fence/);
  assert.match(discDraft, /\[READ\][\s\S]*\[PROBE\]/);
  assert.equal(discDraft.includes("surgical [PATCH:rel_path]"), false);

  const ctrlDraft = RefusalStrikeLedger.formatRetryDraft("Locate targets", "", {
    sprintController: { isDiscovering: () => true },
  });
  assert.match(ctrlDraft, /Stage-0 discovery is active/);
  assert.equal((RefusalStrikeLedger.formatRetryDraft(ctrlDraft, "", { isStage0Discovery: true }).match(/canned zero-code refusal stub/g) || []).length, 1);

  const exhaustedBlueprint = "[HIGH]\n### SPRINT TURN-0 DISCOVERY RESULTS (ROUND 1 OF 1 - 0 REMAINING)\nCONVERGE ON VALIDATED [SPRINT] JSON MANIFEST";
  assert.equal(
    RefusalStrikeLedger.isStage0Discovery(exhaustedBlueprint, {
      sprintController: { isDiscovering: () => true },
    }),
    false
  );
});

test("test_formatRetryDraft_corpus", () => {
  const corpusPrompt = "/neon med\nTranscribe audio part 01 verbatim.";
  const ctrl = { state: { plan: { kind: "corpus", data_only: true } } };
  assert.equal(RefusalStrikeLedger.isCorpusContext(corpusPrompt, { sprintController: ctrl }), true);
  assert.equal(RefusalStrikeLedger.isCorpusContext("Audit corpus hooks", { kind: "impl" }), false);

  const corpusDraft = RefusalStrikeLedger.formatRetryDraft(corpusPrompt, "", { sprintController: ctrl });
  assert.equal(corpusDraft.startsWith("/neon med\nTranscribe audio part 01 verbatim.\n\n---\nIMPORTANT:"), true);
  assert.equal(corpusDraft.includes("/carbon high"), false);
  assert.equal(corpusDraft.includes("PATCH"), false);
  assert.match(corpusDraft, /requested corpus deliverables/i);
  assert.equal(corpusDraft.endsWith("Please emit the requested corpus output directly."), true);

  const rewrapped = RefusalStrikeLedger.formatRetryDraft(corpusDraft, "", { sprintController: ctrl });
  assert.equal((rewrapped.match(/canned zero-code refusal stub/g) || []).length, 1);
});

test("test_isWipedH1Stub_bounds", () => {
  assert.equal(
    RefusalStrikeLedger.isWipedH1Stub("# Sprint CHELAX-WAKE-FIX: Mobile Header Picker Discovery"),
    true
  );
  assert.equal(
    RefusalStrikeLedger.isWipedH1Stub("# CHELAX-WAKE-FIX", {
      requireExplicitStreamError: true,
      hasExplicitStreamError: true,
    }),
    true
  );
  assert.equal(
    RefusalStrikeLedger.isWipedH1Stub("# CHELAX-WAKE-FIX", {
      requireExplicitStreamError: true,
      hasExplicitStreamError: false,
    }),
    false
  );
  assert.equal(RefusalStrikeLedger.isWipedH1Stub("# " + "A".repeat(119)), false);
  assert.equal(RefusalStrikeLedger.isWipedH1Stub("## Not an H1 stub"), false);
  assert.equal(RefusalStrikeLedger.isWipedH1Stub("# Sprint ID\n- Preserved analysis bullet"), false);
  assert.equal(RefusalStrikeLedger.isWipedH1Stub("Preserved plain analysis prose."), false);
});

test("test_computeJitteredBackoffMs_bounds", () => {
  assert.deepEqual(RefusalStrikeLedger.RETRY_BACKOFF_MS, [4000, 120000, 300000]);
  assert.equal(RefusalStrikeLedger.MAX_AUTO_RETRIES, 3);
  assert.equal(RefusalStrikeLedger.getRetryDelayMs(1), 4000);
  assert.equal(RefusalStrikeLedger.getRetryDelayMs(2), 120000);
  assert.equal(RefusalStrikeLedger.getRetryDelayMs(3), 300000);
  assert.equal(RefusalStrikeLedger.getRetryDelayMs(4), null);
  assert.equal(RefusalStrikeLedger.computeJitteredBackoffMs({ strike: 1 }), 4000);
  assert.equal(RefusalStrikeLedger.computeJitteredBackoffMs({ strike: 2 }), 120000);
  assert.equal(RefusalStrikeLedger.computeJitteredBackoffMs({ strike: 3 }), 300000);
  assert.equal(RefusalStrikeLedger.computeJitteredBackoffMs({ minMs: 4000, maxMs: 6000, rngFn: () => 0 }), 4000);
  assert.equal(RefusalStrikeLedger.computeJitteredBackoffMs({ minMs: 4000, maxMs: 6000, rngFn: () => 0.25 }), 4500);
  assert.equal(RefusalStrikeLedger.computeJitteredBackoffMs({ minMs: 4000, maxMs: 6000, rngFn: () => 1 }), 6000);
});
