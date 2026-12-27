import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { StagePayloadNormalizer } from "../../../../lib/javascript/mxy/chatx/StagePayloadNormalizer.js";

test("test_isNewTabTarget_and_isAutomatedSprint", () => {
  assert.equal(StagePayloadNormalizer.isNewTabTarget({}, { flow: "stage" }), false);
  assert.equal(StagePayloadNormalizer.isNewTabTarget({}, { flow: "attach" }), true);
  assert.equal(
    StagePayloadNormalizer.isNewTabTarget({ target: "current" }, { flow: "attach" }),
    false
  );
  assert.equal(
    StagePayloadNormalizer.isNewTabTarget({ target: "current" }, { flow: "handoff" }),
    true
  );

  assert.equal(StagePayloadNormalizer.isAutomatedSprintTurn({ isSprintTurn: true }), true);
  assert.equal(
    StagePayloadNormalizer.isAutomatedSprintTurn({ isSprintTurn: true, isComposerRelay: true }),
    false
  );
  assert.equal(
    StagePayloadNormalizer.isAutomatedSprintTurn({ start_sprint_discovery: true }),
    true
  );
  assert.equal(StagePayloadNormalizer.isAutomatedSprintTurn({}, { flow: "handoff" }), true);
});

test("test_normalize_stageAttachAndHandoff", () => {
  const manualStage = StagePayloadNormalizer.normalize({ prompt: "hello" }, { flow: "stage" });
  assert.equal(manualStage.target, "current");
  assert.equal(manualStage.cleanSlate, false);
  assert.equal(manualStage.clearExistingChips, false);
  assert.equal(manualStage.replaceDraft, false);

  const sprintTurn = StagePayloadNormalizer.normalize(
    { prompt: "[HIGH]\nBatch B7", isSprintTurn: true },
    { flow: "stage" }
  );
  assert.equal(sprintTurn.isAutomatedSprintTurn, true);
  assert.equal(sprintTurn.clearExistingChips, true);
  assert.equal(sprintTurn.replaceDraft, true);
  assert.equal(sprintTurn.cleanSlate, false);

  const attachNew = StagePayloadNormalizer.normalize(
    { target: "new", prompt: "[HIGH]\nNew chat" },
    { flow: "attach" }
  );
  assert.equal(attachNew.target, "new");
  assert.equal(attachNew.cleanSlate, true);
  assert.equal(attachNew.clearExistingChips, true);
  assert.equal(attachNew.replaceDraft, true);

  const attachCurrentClean = StagePayloadNormalizer.normalize(
    {
      target: "current",
      clean_slate: true,
      queue_across_burst_window: true,
      exclusive_claim: true,
      claim_id: "  claim-99 ",
    },
    { flow: "attach" }
  );
  assert.equal(attachCurrentClean.target, "current");
  assert.equal(attachCurrentClean.cleanSlate, true);
  assert.equal(attachCurrentClean.clearExistingChips, true);
  assert.equal(attachCurrentClean.replaceDraft, true);
  assert.equal(attachCurrentClean.queueAcrossBurstWindow, true);
  assert.equal(attachCurrentClean.exclusiveClaim, true);
  assert.equal(attachCurrentClean.claimId, "claim-99");

  const handoff = StagePayloadNormalizer.normalize({ prompt: "[MED]\nCont" }, { flow: "handoff" });
  assert.equal(handoff.target, "new");
  assert.equal(handoff.cleanSlate, true);
  assert.equal(handoff.clearExistingChips, true);
  assert.equal(handoff.replaceDraft, true);
});

test("test_normalize_relayHandoffAndSeedState", () => {
  const relayHandoff = StagePayloadNormalizer.buildStagePayload(
    {
      isComposerRelay: true,
      seedSprintState: { plan: { sprint_id: "AX-WAVE-01" } },
      prompt: "[HIGH]\nTranscribe part01.m4a",
      shouldSend: true,
    },
    { flow: "handoff", shouldSend: false, intentToSend: true }
  );
  assert.equal(relayHandoff.cleanSlate, true);
  assert.equal(relayHandoff.clearExistingChips, true);
  assert.equal(relayHandoff.replaceDraft, true);
  assert.equal("isComposerRelay" in relayHandoff, false);

  const relaySeedStage = StagePayloadNormalizer.normalize(
    {
      is_composer_relay: true,
      seed_sprint_state: { plan: { sprint_id: "AX-WAVE-01" } },
    },
    { flow: "stage" }
  );
  assert.equal(relaySeedStage.isAutomatedSprintTurn, true);
  assert.equal(relaySeedStage.isComposerRelay, false);
  assert.equal(relaySeedStage.cleanSlate, true);
  assert.equal(relaySeedStage.clearExistingChips, true);
  assert.equal(relaySeedStage.replaceDraft, true);
});

test("test_extractBurstClaimOpts_camelAndSnake", () => {
  assert.deepEqual(StagePayloadNormalizer.extractBurstClaimOpts({}), {});
  assert.deepEqual(
    StagePayloadNormalizer.extractBurstClaimOpts({
      queueAcrossBurstWindow: false,
      exclusive_claim: true,
      claimId: "  c-12 ",
    }),
    { queueAcrossBurstWindow: false, exclusiveClaim: true, claimId: "c-12" }
  );
});

test("test_buildStagePayload_and_inlineFlags", () => {
  const plain = StagePayloadNormalizer.buildStagePayload(
    { prompt: "[MED]\nPlain", requireEmptyOrExpectedDraft: true },
    { flow: "stage", fileSpecs: [{ name: "a.txt" }], shouldSend: false }
  );
  assert.deepEqual(plain, {
    fileSpecs: [{ name: "a.txt", mimeType: "text/plain", mime_type: "text/plain" }],
    prompt: "[MED]\nPlain",
    shouldSend: false,
  });
  assert.equal("requireEmptyOrExpectedDraft" in plain, false);

  const full = StagePayloadNormalizer.buildStagePayload(
    {
      target: "new",
      cleanSlate: true,
      queueAcrossBurstWindow: true,
      exclusiveClaim: true,
      claimId: "handoff-7",
      expectedExistingPrompt: "old",
    },
    { flow: "attach", fileSpecs: [], prompt: "[HIGH]\nGo", shouldSend: false }
  );
  assert.equal(full.cleanSlate, true);
  assert.equal(full.clearExistingChips, true);
  assert.equal(full.replaceDraft, true);
  assert.equal(full.queueAcrossBurstWindow, true);
  assert.equal(full.exclusiveClaim, true);
  assert.equal(full.claimId, "handoff-7");
  assert.equal(full.expectedExistingPrompt, "old");
});

test("test_buildStagePayload_binaryIpc", () => {
  const rawBuf = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const payload = StagePayloadNormalizer.buildStagePayload(
    {
      target: "window",
      isPreSeededSprint: true,
      seedSprintState: { plan: { sprint_id: "AX-W2", kind: "corpus" } },
      prompt: "[HIGH]\nTranscribe chunk",
    },
    {
      flow: "handoff",
      shouldSend: true,
      fileSpecs: [
        { name: "brief.txt", content: "# Brief" },
        {
          name: "chunk02.m4a",
          rel_path: "audio/data/chunk02.m4a",
          raw_url: "/raw-file?rel_path=audio/data/chunk02.m4a",
          is_binary: true,
          size_bytes: 7300000,
          duration_sec: 1200,
          bytes: rawBuf,
          encoding: "base64",
          content: "AQIDBAUGBwg=",
        },
      ],
    }
  );
  assert.equal(payload.bridgeBaseUrl, "http://127.0.0.1:8766");
  assert.equal(payload.fileSpecs.length, 2);
  assert.equal(payload.fileSpecs[0].content, "# Brief");
  assert.equal(payload.fileSpecs[1].is_binary, true);
  assert.equal(payload.fileSpecs[1].raw_url, "/raw-file?rel_path=audio/data/chunk02.m4a");
  assert.equal(payload.fileSpecs[1].duration_sec, 1200);
  assert.equal(payload.fileSpecs[1].bytes instanceof Uint8Array, false);
  assert.equal("content" in payload.fileSpecs[1], false);

  const normWave = StagePayloadNormalizer.normalize(
    { target: "window", is_preseeded_sprint: true },
    { flow: "attach" }
  );
  assert.equal(normWave.spawnMode, "same_window_tab");
});

test("test_buildStagePayload_textMime", () => {
  const payload = StagePayloadNormalizer.buildStagePayload(
    { prompt: "[MED]\nInspect scripts" },
    {
      flow: "stage",
      shouldSend: false,
      fileSpecs: [
        { name: "metaqs.el", content: "(provide 'metaqs)\n", mimeType: "application/x-elisp" },
        { name: "metaqs.sh", content: "#!/bin/sh\necho ok\n", mimeType: "application/x-sh" },
        { name: "Makefile", content: "all:\n\t@true\n" },
        { name: "dump.gz", encoding: "base64", content: "H4sI" },
      ],
    }
  );
  assert.equal(payload.fileSpecs[0].name, "metaqs.el");
  assert.equal(payload.fileSpecs[0].mimeType, "text/plain");
  assert.equal(payload.fileSpecs[1].name, "metaqs.sh");
  assert.equal(payload.fileSpecs[1].mimeType, "text/plain");
  assert.equal(payload.fileSpecs[2].name, "Makefile");
  assert.equal(payload.fileSpecs[2].mimeType, "text/plain");
  assert.equal(payload.fileSpecs[3].mimeType, "application/gzip");
});

test("test_jsdocAndServiceWorkerStaticImports", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const normPath = path.resolve(here, "../../../../lib/javascript/mxy/chatx/StagePayloadNormalizer.js");
  const bgPath = path.resolve(here, "../../../../ext/background.js");
  const normSrc = fs.readFileSync(normPath, "utf8");
  const bgSrc = fs.readFileSync(bgPath, "utf8");

  assert.deepEqual(findJsDocViolationsInSource(normSrc, "StagePayloadNormalizer.js"), []);
  assert.match(bgSrc, /import\s+\{\s*StagePayloadNormalizer\s*\}\s+from/);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(
    ServiceWorkerImportVerifier.inspectSourceImports(normSrc, "StagePayloadNormalizer.js")[violKey],
    []
  );
  assert.deepEqual(
    ServiceWorkerImportVerifier.inspectSourceImports(bgSrc, "background.js")[violKey],
    []
  );
});
