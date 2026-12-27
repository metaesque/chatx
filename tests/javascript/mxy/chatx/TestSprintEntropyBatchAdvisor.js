import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintEntropyBatchAdvisor } from "../../../../lib/javascript/mxy/chatx/SprintEntropyBatchAdvisor.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

test("test_calibrateBatch_patchVsComplexAndDrops", () => {
  const patchFiles = Array.from({ length: 6 }, (_, i) => ({
    rel_path: `chatx/lib/javascript/mxy/chatx/Mod${i}.js`,
    exists: true,
    lines: 300,
    bytes: 16384,
    mode: "PATCH",
  }));
  const mech = SprintEntropyBatchAdvisor.calibrateBatch(patchFiles, {
    gear: "MED",
    consecutiveStreamDrops: 1,
  });
  assert.equal(mech.entropyTier, "mechanical_patch");
  assert.equal(mech.turnCapacityTarget, "80-90%");
  assert.equal(mech.steppedDown, false);
  assert.equal(mech.targetMinKb, 18);
  assert.equal(mech.targetMaxKb, 28);
  assert.equal(mech.recommendedMinFiles, 5);
  assert.equal(mech.recommendedMaxFiles, 6);

  const cfgWeighted = [
    ...patchFiles.slice(0, 5),
    { rel_path: "chatx/manifest.json", exists: true, lines: 40, bytes: 1200, mode: "FILE" },
    { rel_path: "chatx/package.json", exists: true, lines: 30, bytes: 900, mode: "FILE" },
    { rel_path: "chatx/docs/CHANGELOG.md", exists: true, lines: 90, bytes: 3400, mode: "FILE" },
  ];
  const mech8 = SprintEntropyBatchAdvisor.calibrateBatch(cfgWeighted, { gear: "MED" });
  assert.equal(mech8.validatorFileCap, 8);
  assert.equal(mech8.recommendedMaxFiles, 8);

  const complexFiles = [
    { rel_path: "chatx/lib/javascript/mxy/chatx/NewAdvisor.js", exists: false, lines: 0, bytes: 0, mode: "FILE" },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestNewAdvisor.js", exists: false, lines: 0, bytes: 0, mode: "FILE" },
    patchFiles[0],
  ];
  const comp = SprintEntropyBatchAdvisor.calibrateBatch(complexFiles, { gear: "MED", consecutiveStreamDrops: 1 });
  assert.equal(comp.entropyTier, "complex_file");
  assert.equal(comp.steppedDown, false);
  assert.equal(comp.targetMinKb, 20);
  assert.equal(comp.targetMaxKb, 30);
  assert.equal(comp.recommendedMaxFiles, 4);

  const stepped = SprintEntropyBatchAdvisor.calibrateBatch(complexFiles, {
    gear: "MED",
    consecutiveStreamDrops: 2,
  });
  assert.equal(stepped.steppedDown, true);
  assert.equal(stepped.targetMinKb, 12);
  assert.equal(stepped.targetMaxKb, 15);
  assert.equal(stepped.recommendedMaxFiles, 3);
});

test("test_validateSingleShotSplit_rejectsDegenerate", () => {
  const entries8 = ["A", "B", "C", "D"].flatMap((k) => [
    { rel_path: `chatx/lib/javascript/mxy/chatx/${k}.js`, exists: false, lines: 0, bytes: 0, mode: "FILE" },
    { rel_path: `chatx/tests/javascript/mxy/chatx/Test${k}.js`, exists: false, lines: 0, bytes: 0, mode: "FILE" },
  ]);
  const kPlan2 = SprintEntropyBatchAdvisor.partitionKLeafBatches(entries8, { batchId: "b5", gear: "MED" });
  assert.equal(kPlan2.needsSplit, true);
  assert.equal(kPlan2.leafCount, 2);

  const entries10 = [
    ...entries8,
    { rel_path: "chatx/lib/javascript/mxy/chatx/E.js", exists: false, lines: 0, bytes: 0, mode: "FILE" },
    { rel_path: "chatx/tests/javascript/mxy/chatx/TestE.js", exists: false, lines: 0, bytes: 0, mode: "FILE" },
  ];
  const kPlan3 = SprintEntropyBatchAdvisor.partitionKLeafBatches(entries10, { batchId: "b5", gear: "MED" });
  assert.equal(kPlan3.needsSplit, true);
  assert.equal(kPlan3.leafCount, 3);

  const badSplit = SprintEntropyBatchAdvisor.validateSingleShotSplit(
    {
      op: "split_current",
      current_batch: {
        id: "b5A",
        expected_files: ["chatx/lib/javascript/mxy/chatx/A.js", "chatx/tests/javascript/mxy/chatx/TestA.js"],
      },
      insert_batches: [
        {
          id: "b5B",
          title: "Oversized unsplit tail",
          gear: "MED",
          expected_files: [
            "chatx/lib/javascript/mxy/chatx/B.js",
            "chatx/tests/javascript/mxy/chatx/TestB.js",
            "chatx/lib/javascript/mxy/chatx/C.js",
            "chatx/tests/javascript/mxy/chatx/TestC.js",
            "chatx/lib/javascript/mxy/chatx/D.js",
            "chatx/tests/javascript/mxy/chatx/TestD.js",
          ],
          prompt: "Too big.",
        },
      ],
    },
    entries8
  );
  assert.equal(badSplit.ok, false);
  assert.equal(badSplit.degenerateTwoWay, true);
  assert.match(badSplit.error, /ONE shot/);

  const goodSplit = SprintEntropyBatchAdvisor.validateSingleShotSplit(
    {
      op: "split_current",
      current_batch: {
        id: "b5A",
        expected_files: ["chatx/lib/javascript/mxy/chatx/A.js", "chatx/tests/javascript/mxy/chatx/TestA.js"],
      },
      insert_batches: [
        {
          id: "b5B",
          title: "Leaf B",
          gear: "MED",
          expected_files: ["chatx/lib/javascript/mxy/chatx/B.js", "chatx/tests/javascript/mxy/chatx/TestB.js"],
          prompt: "Leaf B.",
        },
        {
          id: "b5C",
          title: "Leaf C",
          gear: "MED",
          expected_files: ["chatx/lib/javascript/mxy/chatx/C.js", "chatx/tests/javascript/mxy/chatx/TestC.js"],
          prompt: "Leaf C.",
        },
      ],
    },
    entries8
  );
  assert.equal(goodSplit.ok, true);
  assert.equal(goodSplit.kLeafCount, 3);
});

test("test_stampHydratedTextHeaders_and_jsdoc", () => {
  assert.equal(
    SprintEntropyBatchAdvisor.formatHeadroomTag(706),
    "[OO-HEADROOM: 706 / 750L (+44 max net lines)]"
  );
  assert.equal(
    SprintEntropyBatchAdvisor.formatHeadroomTag(1344),
    "[OO-HEADROOM: 1344 / 750L (+0 max net lines -- FROZEN MONOLITH)]"
  );

  const sep = "=".repeat(56);
  const rawPack = [
    sep,
    "FILE: chatx/lib/javascript/mxy/chatx/View.js (755 lines, 34,000 bytes)",
    sep,
    "export class View {}",
    "#### tasks/lib/python/mxy/tasks/Mod.py#Mod.run (lines 10-20, 11 lines, 300 bytes, file_sha256:abc)",
  ].join("\n");
  const linesMap = SprintEntropyBatchAdvisor.buildLineCountLookup([
    { rel_path: "tasks/lib/python/mxy/tasks/Mod.py", exists: true, lines: 250 },
  ]);
  const stamped = SprintEntropyBatchAdvisor.stampHydratedTextHeaders(rawPack, linesMap);
  assert.match(stamped, /\[OO-HEADROOM: 755 \/ 750L \(\+0 max net lines -- FROZEN MONOLITH\)\]/);
  assert.match(stamped, /\[OO-HEADROOM: 250 \/ 750L \(\+500 max net lines\)\]/);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintEntropyBatchAdvisor.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintEntropyBatchAdvisor.js"),
    []
  );
});
