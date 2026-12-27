import test from "node:test";
import assert from "node:assert/strict";
import { HudTopRailCompactHelper } from "../../../../lib/javascript/mxy/chatx/HudTopRailCompactHelper.js";

test("test_getCompactRailStyles", () => {
  const css = HudTopRailCompactHelper.getCompactRailStyles();
  assert.equal(typeof css, "string");
  assert.ok(css.includes("#gxBtnTop, #gxBtnPrev, #gxBtnReply, #gxBtnNext"), "Targets all 4 nav arrow buttons");
  assert.ok(css.includes("border: 0"), "Removes button border boxes on nav arrows");
  assert.ok(css.includes("background: transparent"), "Makes nav arrows transparent");
  assert.ok(css.includes("#gxDot"), "Tightens status dot margins");
  assert.ok(css.includes("#gxBand"), "Tightens token badge padding/margins");
  assert.ok(css.includes("#gxBtnSprint") && css.includes("max-width: 170px"), "Caps top-rail Sprint width");
});

test("test_formatCompactSprintLabel_short", () => {
  const res = HudTopRailCompactHelper.formatCompactSprintLabel("Sprint 2/8", 22);
  assert.equal(res.text, "Sprint 2/8");
  assert.equal(res.fullTitle, "Sprint 2/8");
  assert.equal(res.truncated, false);
  assert.equal(res.maxChars, 22);
});

test("test_formatCompactSprintLabel_trunc", () => {
  const full = "Sprint 3/8: Auto-Skip Historical Stale Blocks on Start Here";
  const res = HudTopRailCompactHelper.formatCompactSprintLabel(full, 20);
  assert.equal(res.truncated, true);
  assert.equal(res.fullTitle, full);
  assert.ok(res.text.endsWith("$"), "Truncates with single-char '$' marker");
  assert.ok(res.text.length <= 20, "Enforces maxChars ceiling");
  assert.equal(res.text.includes("..."), false, "Avoids multi-char ellipsis");
});

test("test_applyCompactSprintButton", () => {
  const attrs = {};
  const btn = {
    textContent: "",
    title: "",
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
  };
  const batchTitle = "Batch B3-start-here: Auto-Skip Historical Stale Blocks on Start Here";
  const out = HudTopRailCompactHelper.applyCompactSprintButton(
    btn,
    "RUN 3/8 B3-start-here: Auto-Skip Historical Stale Blocks",
    {
      maxChars: 18,
      batchTitle,
      tooltipSuffix: "Alt+S",
    }
  );
  assert.equal(out.truncated, true);
  assert.ok(btn.textContent.endsWith("$"));
  assert.ok(btn.textContent.length <= 18);
  assert.ok(btn.title.includes(batchTitle), "Preserves full batch title in hover tooltip");
  assert.ok(btn.title.includes("Alt+S"), "Preserves shortcut suffix in hover tooltip");
  assert.equal(attrs["data-truncated"], "1");
  assert.equal(attrs["data-full-label"], "RUN 3/8 B3-start-here: Auto-Skip Historical Stale Blocks");
});
