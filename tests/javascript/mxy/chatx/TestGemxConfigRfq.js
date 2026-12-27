import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { AttachCardController } from "../../../../lib/javascript/mxy/chatx/AttachCardController.js";

test("GemxConfig.inspectCapturePayload supports [RFQ], [RFQ:<project>], and backward-compatible [JSON]", () => {
  const rfqBare = GemxConfig.inspectCapturePayload(
    '[RFQ]\n{"replies_to_stage": []}\n[/RFQ]'
  );
  assert.equal(rfqBare.isCaptureBlock, true);
  assert.equal(rfqBare.hasRfqBlock, true);
  assert.deepEqual(rfqBare.channels, ["RFQ"]);
  assert.equal(rfqBare.allTagsClosed, true);
  assert.equal(GemxConfig.shouldRunTestsForCapture(rfqBare), false);

  const rfqScoped = GemxConfig.inspectCapturePayload(
    '[RFQ:hays]\n{"replies_to_stage": []}\n[/RFQ:hays]'
  );
  assert.equal(rfqScoped.isCaptureBlock, true);
  assert.equal(rfqScoped.hasRfqBlock, true);
  assert.deepEqual(rfqScoped.rfqProjects, ["hays"]);
  assert.equal(rfqScoped.allTagsClosed, true);

  const rfqShortClose = GemxConfig.inspectCapturePayload(
    '[RFQ:hcip]\n{"replies_to_stage": []}\n[/RFQ]'
  );
  assert.equal(rfqShortClose.allTagsClosed, true);
  assert.deepEqual(rfqShortClose.rfqProjects, ["hcip"]);

  const rfqMismatch = GemxConfig.inspectCapturePayload(
    '[RFQ:hcip]\n{"replies_to_stage": []}\n[/RFQ:hays]'
  );
  assert.equal(rfqMismatch.allTagsClosed, false);
  assert.equal(rfqMismatch.unclosedTag, "RFQ:hcip");

  const legacyJson = GemxConfig.inspectCapturePayload(
    '[JSON]\n{"replies_to_stage": []}\n[/JSON]'
  );
  assert.equal(legacyJson.isCaptureBlock, true);
  assert.equal(legacyJson.hasRfqBlock, true);
  assert.deepEqual(legacyJson.channels, ["JSON"]);
  assert.equal(legacyJson.allTagsClosed, true);

  const mixedAttach = AttachCardController.parseBlockAttachInfo({
    rawText:
      '[RFQ:hcip]\n{"replies_to_stage": []}\n[/RFQ:hcip]\n\n' +
      '[ATTACH]\n{"target": "new", "files": ["AGENTS.md"], "prompt": "[MED] Next"}\n[/ATTACH]',
  });
  assert.equal(mixedAttach.ok, true);
});

test("GemxConfig.parseAttachDirectiveJson validates start_sprint_discovery and UI_LABELS match AGENTS.md & DECISIONS.md", () => {
  const parsed = GemxConfig.parseAttachDirectiveJson(
    JSON.stringify({
      target: "new",
      files: ["AGENTS.md"],
      prompt: "[HIGH] Plan Sprint 3A",
      start_sprint_discovery: true,
      sprint_seed: { sprint_id: "sp-3a", title: "Sprint 3A" },
    })
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.directive.start_sprint_discovery, true);
  assert.equal(parsed.directive.sprint_seed.sprint_id, "sp-3a");

  const badBool = GemxConfig.parseAttachDirectiveJson(
    JSON.stringify({
      target: "new",
      files: ["AGENTS.md"],
      start_sprint_discovery: "yes",
    })
  );
  assert.equal(badBool.ok, false);

  const agentsMd = fs.readFileSync(
    new URL("../../../../docs/AGENTS.md", import.meta.url),
    "utf8"
  );
  const decisionsMd = fs.readFileSync(
    new URL("../../../../docs/DECISIONS.md", import.meta.url),
    "utf8"
  );
  const labels = Object.values(GemxConfig.UI_LABELS);
  assert.ok(labels.length >= 24);
  for (const lbl of labels) {
    assert.equal(
      agentsMd.includes(lbl),
      true,
      "chatx/docs/AGENTS.md missing canonical UI label: " + lbl
    );
    assert.equal(
      decisionsMd.includes(lbl),
      true,
      "chatx/docs/DECISIONS.md missing canonical UI label: " + lbl
    );
  }
});
