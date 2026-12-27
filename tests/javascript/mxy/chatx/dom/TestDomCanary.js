import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../../bin/check_chatx.js";
import { DomCanary } from "../../../../../lib/javascript/mxy/chatx/dom/DomCanary.js";
import { main as runAuditCli } from "../../../../../bin/dom_audit.js";

const GEMX_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const GOLDENS_PATH = path.join(GEMX_ROOT, "data", "dom_canary_goldens.json");

test("test_getContracts_fiveSurfaces", () => {
  const ids = DomCanary.getContracts().map((c) => c.id);
  assert.deepEqual(ids, [
    "turn_action_bar",
    "cdk_more_menu",
    "thinking_drawer",
    "model_picker",
    "composer",
  ]);
});

test("test_auditGoldenBundle_passes", () => {
  const goldens = JSON.parse(fs.readFileSync(GOLDENS_PATH, "utf8"));
  const canary = new DomCanary();
  const report = canary.auditGoldenBundle(goldens);
  assert.equal(report.ok, true);
  assert.equal(report.checkedCount, 5);
  assert.equal(report.failedCount, 0);
  assert.deepEqual(report.driftedIds, []);
  for (const row of report.results) {
    assert.equal(row.status, "OK");
    assert.equal(row.drifted, false);
  }
});

test("test_auditSurface_primaryMiss", () => {
  const html = [
    "<main><article><model-response>",
    '<div class="new-actions-wrapper"><gem-icon-button data-test-id="more-menu-button"><button aria-label="More"></button></gem-icon-button></div>',
    "</model-response></article></main>",
  ].join("");
  const canary = new DomCanary({ ancestorDepth: 2 });
  const report = canary.auditHtml(html, JSON.parse(fs.readFileSync(GOLDENS_PATH, "utf8")), {
    surfaceIds: ["turn_action_bar"],
  });
  assert.equal(report.ok, false);
  const res = report.results[0];
  assert.equal(res.status, "PRIMARY_MISS");
  assert.equal(res.fallbackMatched, '[data-test-id="more-menu-button"]');
  assert.ok(res.ancestorCapture);
  assert.equal(res.ancestorCapture.levelsClimbed, 2);
  assert.deepEqual(res.ancestorCapture.tagPath, ["model-response", "div", "gem-icon-button"]);
  assert.equal(res.ancestorCapture.skeleton.includes("new-actions-wrapper"), true);
});

test("test_auditSurface_skeletonDrift", () => {
  const goldens = JSON.parse(fs.readFileSync(GOLDENS_PATH, "utf8"));
  const driftedHtml = '<header><bard-mode-switcher data-model-id="gemini-5-quartz"><div class="unexpected-shell"></div></bard-mode-switcher></header>';
  const canary = new DomCanary();
  const report = canary.auditHtml(driftedHtml, goldens, { surfaceIds: ["model_picker"] });
  assert.equal(report.ok, false);
  assert.equal(report.results[0].status, "SKELETON_DRIFT");
  assert.equal(report.results[0].drifted, true);
  assert.ok(report.results[0].ancestorCapture);
  assert.equal(report.results[0].ancestorCapture.skeleton.includes("unexpected-shell"), true);
});

test("test_auditGoldenBundle_cli", () => {
  const chunks = [];
  const rc = runAuditCli(["--json"], {
    out: { write(s) { chunks.push(s); } },
    err: { write() {} },
  });
  assert.equal(rc, 0);
  const parsed = JSON.parse(chunks.join(""));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.checkedCount, 5);

  const srcPath = path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/dom/DomCanary.js");
  assert.deepEqual(findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "DomCanary.js"), []);
  const cliPath = path.join(GEMX_ROOT, "bin/dom_audit.js");
  assert.deepEqual(findJsDocViolationsInSource(fs.readFileSync(cliPath, "utf8"), "dom_audit.js"), []);
});
