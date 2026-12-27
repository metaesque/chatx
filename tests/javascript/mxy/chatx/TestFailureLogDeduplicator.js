import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { FailureLogDeduplicator } from "../../../../lib/javascript/mxy/chatx/FailureLogDeduplicator.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";

function nodeSha12(str) {
  return crypto.createHash("sha256").update(str, "utf8").digest("hex").slice(0, 12);
}

/** Regression suite verifying unmounted upload events never suppress logs when DOM turns lack chips. */
class Sprint2cR3UnmountedUploadGuardSuite {
  static {
    test("Sprint 2C-R3 B3 repair: findExistingLogAttachment re-attaches when DOM turns lack chip while resolving canonical uploadName on ellipsis kvFiles", () => {
      const logText = "not ok 1 - TestWidget\nAssertionError: 1 !== 42\n";
      const injector = new PromptAttachmentInjector({ sessionStore: null });
      injector.recordSprintFailureLog({
        uploadName: "last_test_output_1A_try1.txt",
        batchId: "1A",
        attempt: 1,
        content: logText,
      });

      const unmountedTurns = [{ turnNumber: 1, attachedChips: [], promptText: "[MED]\nAttempt 1" }];
      const unmountedCheck = FailureLogDeduplicator.findExistingLogAttachment(logText, {
        injector,
        turns: unmountedTurns,
        kvLedger: { retainedKvTokens: 1200, band: "GREEN" },
      });
      assert.equal(unmountedCheck.alreadyAttached, false);

      const ledgerOnlyCheck = FailureLogDeduplicator.findExistingLogAttachment(logText, {
        injector,
        kvLedger: {
          compactedDetected: false,
          kvFiles: [{ name: "last_test_out\u2026_try1.txt", uploadedTurn: 1, sha256_12: null }],
        },
      });
      assert.equal(ledgerOnlyCheck.alreadyAttached, true);
      assert.equal(ledgerOnlyCheck.fileName, "last_test_output_1A_try1.txt");
    });
  }
}

test("FailureLogDeduplicator.computeLogSha12 matches Node crypto SHA-256 across BOM, CRLF/LF, multi-block UTF-8, and empty strings", () => {
  assert.equal(FailureLogDeduplicator.computeLogSha12(""), nodeSha12(""));

  const sampleAscii = "FAIL: test_demo\nAssertionError: expected 1 to equal 2\n";
  assert.equal(FailureLogDeduplicator.computeLogSha12(sampleAscii), nodeSha12(sampleAscii));

  const sampleCrlfWithBom = "\uFEFFFAIL: test_demo\r\nAssertionError: expected 1 to equal 2\r\n";
  assert.equal(
    FailureLogDeduplicator.computeLogSha12(sampleCrlfWithBom),
    nodeSha12(sampleAscii),
    "CRLF + UTF-8 BOM must normalize to identical LF SHA-12"
  );

  const multiBlockUnicode = ("✔ Unicode check — Δt=42ms · π≈3.14159 🚀\n").repeat(35);
  assert.equal(
    FailureLogDeduplicator.computeLogSha12(multiBlockUnicode),
    nodeSha12(multiBlockUnicode)
  );

  const emptyLookup = FailureLogDeduplicator.findExistingLogAttachment("   \n  ", {});
  assert.equal(emptyLookup.alreadyAttached, false);
});

test("FailureLogDeduplicator detects matching SHA-12 across composer staging, live DOM chip verification, upload registry, and ellipsis-truncated KvCacheLedger turns", () => {
  const logText = "=== JavaScript unit tests for gemx ===\n✖ AssertionError: boom\n";
  const sha12 = FailureLogDeduplicator.computeLogSha12(logText);

  // 1. Composer staging match + optional DOM chip presence check
  const store = {};
  FailureLogDeduplicator.recordComposerStagedSpecs(
    store,
    [{ name: "last_test_output_B3_try1.txt", content: logText }],
    "/app/chat_b3"
  );
  const compHit = FailureLogDeduplicator.findMatchInComposer(sha12, {
    injector: { _composerStagedScope: "/app/chat_b3", _composerStagedSpecs: store._composerStagedSpecs },
    scopePath: "/app/chat_b3",
  });
  assert.equal(compHit?.source, "composer");
  assert.equal(compHit?.fileName, "last_test_output_B3_try1.txt");

  // When a live composer DOM container exists and the user removed the chip, composer match returns null
  const emptyTrayDoc = {
    querySelector: () => ({ querySelectorAll: () => [] }),
  };
  assert.equal(
    FailureLogDeduplicator.findMatchInComposer(sha12, {
      composerSpecs: store._composerStagedSpecs,
      doc: emptyTrayDoc,
    }),
    null
  );

  // When a <=28-char middle-ellipsis chip is still mounted in the composer tray, it matches cleanly
  const ellipsisTrayDoc = {
    querySelector: () => ({
      querySelectorAll: () => [
        {
          getAttribute: () => "Remove file last_test_out…_try1.txt",
          textContent: "",
        },
      ],
    }),
  };
  const liveTrayHit = FailureLogDeduplicator.findMatchInComposer(sha12, {
    composerSpecs: store._composerStagedSpecs,
    doc: ellipsisTrayDoc,
  });
  assert.equal(liveTrayHit?.fileName, "last_test_output_B3_try1.txt");

  // 2. KvCacheLedger turn matching resolves middle-ellipsis turn chips back to uploadEvents SHA-12
  const injector = new PromptAttachmentInjector({
    sessionStore: null,
    getPathScope: () => "/app/chat_b3",
  });
  injector.recordSprintFailureLog({
    uploadName: "last_test_output_B3-log-dedup_try1.txt",
    batchId: "B3-log-dedup",
    attempt: 1,
    content: logText,
    mtime: 1700000000,
  });

  const turns = [
    {
      turnNumber: 1,
      attachedChips: ["last_test_output_b3-l\u2026_try1.txt"],
      promptText: "[MED]\nRepair",
      promptGear: "MED",
      promptPreview: "Repair",
      visibleOutputTokens: 200,
    },
  ];
  const kvResolved = FailureLogDeduplicator.resolveFailureLogSpec({
    rawLogText: logText,
    preferredName: "last_test_output_B3-log-dedup_try2.txt",
    sources: { injector, turns },
  });
  assert.equal(kvResolved.deduplicated, true);
  assert.equal(kvResolved.source, "kv_ledger");
  assert.equal(kvResolved.fileName, "last_test_output_B3-log-dedup_try1.txt");
  assert.deepEqual(kvResolved.fileSpecs, []);
  assert.equal(kvResolved.fileSpec, null);

  // 3. Post-compaction guard: if Turn 1 was evicted by compaction at Turn 3, re-attaches fresh spec!
  const compactedTurns = [
    ...turns,
    {
      turnNumber: 3,
      attachedChips: [],
      promptText: "[HIGH]\nContinue",
      promptGear: "HIGH",
      visibleOutputTokens: 300,
      telemetry: { compacted: true },
    },
  ];
  const postCompactSpec = FailureLogDeduplicator.resolveFailureLogSpec({
    rawLogText: logText,
    preferredName: "last_test_output_B3-log-dedup_try2.txt",
    sources: { injector, turns: compactedTurns },
  });
  assert.equal(postCompactSpec.deduplicated, false);
  assert.equal(postCompactSpec.fileSpecs.length, 1);
  assert.equal(postCompactSpec.fileName, "last_test_output_B3-log-dedup_try2.txt");

  FailureLogDeduplicator.clearComposerStagedSpecs(store, "/app/chat_b3");
  assert.deepEqual(store._composerStagedSpecs, []);
});
