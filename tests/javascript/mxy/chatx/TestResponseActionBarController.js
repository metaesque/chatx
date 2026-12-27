import test from "node:test";
import assert from "node:assert/strict";

import { ResponseActionBarController } from "../../../../lib/javascript/mxy/chatx/ResponseActionBarController.js";
import { makeDomNode } from "./GemxHudViewTestHarness.js";

const B3 = String.fromCharCode(96).repeat(3);
const B4 = String.fromCharCode(96).repeat(4);
const B5 = String.fromCharCode(96).repeat(5);

test("test_shouldDecorateTurn_and_resolveBarHost", () => {
  assert.equal(ResponseActionBarController.shouldDecorateTurn(null), false);
  assert.equal(
    ResponseActionBarController.shouldDecorateTurn({ turnNumber: 1, isStreaming: true, responseEl: makeDomNode("div") }),
    false
  );
  const resp = makeDomNode("model-response");
  assert.equal(
    ResponseActionBarController.shouldDecorateTurn({ turnNumber: 1, isStreaming: false, responseEl: resp }),
    true
  );
  assert.equal(ResponseActionBarController.resolveBarHost({ responseEl: resp }), resp);
});

test("test_decorateTurn_and_copyTurnAction", async () => {
  const copied = [];
  const notices = [];
  const doc = { createElement: (t) => makeDomNode(t), getSelection: () => null };
  const win = {
    navigator: {
      clipboard: {
        async writeText(txt) {
          copied.push(txt);
        },
      },
    },
  };
  const ctrl = new ResponseActionBarController({
    doc,
    win,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
  });

  const respEl = makeDomNode("model-response");
  const mdText = "## Result\n\n" + B4 + "text\nnested four-tick block\n" + B4;
  const turn = {
    turnNumber: 2,
    isStreaming: false,
    responseEl: respEl,
    rawMarkdown: mdText,
  };

  const bar = ctrl.decorateTurn(turn);
  assert.ok(bar);
  assert.equal(bar.getAttribute("data-gemx-injected"), "1");
  assert.equal(bar.getAttribute("data-gemx-turn-actions"), "turn-2");

  // Re-decorating without force reuses the existing bar node idempotently
  assert.equal(ctrl.decorateTurn({ ...turn, rawMarkdown: mdText + "\nUpdated" }), bar);

  const rawBtn = bar.querySelector('[data-gemx-copy-action="copy_raw_md"]');
  const fenceBtn = bar.querySelector('[data-gemx-copy-action="copy_fence_4"]');
  assert.equal(rawBtn?.textContent, "Copy Raw MD");
  assert.equal(fenceBtn?.textContent, "Copy 4-Tick Fence");

  await rawBtn.clickAsync();
  assert.equal(copied[0], mdText + "\nUpdated");
  assert.equal(rawBtn.getAttribute("data-copy-state"), "copied");
  assert.equal(notices[0].isErr, false);
  assert.match(notices[0].msg, /Turn #2 raw Markdown/);

  await fenceBtn.clickAsync();
  assert.equal(copied[1].startsWith(B5 + "markdown\n"), true);
  assert.equal(copied[1].endsWith("\n" + B5), true);
  assert.equal(fenceBtn.getAttribute("data-copy-state"), "copied");
  assert.match(notices[1].msg, /Turn #2 4-tick fenced Markdown/);

  // Streaming transition removes stale bar cleanly
  assert.equal(ctrl.decorateTurn({ ...turn, isStreaming: true }), null);
  assert.equal(respEl.querySelector('[data-gemx-turn-actions="turn-2"]'), null);
});

test("test_copyTurnAction_emptyAndErrorNotices", async () => {
  const notices = [];
  const ctrl = new ResponseActionBarController({
    doc: { createElement: (t) => makeDomNode(t) },
    nav: null,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
  });

  const emptyRes = await ctrl.copyTurnAction({ turnNumber: 4, rawMarkdown: "" }, "copy_raw_md");
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.empty, true);
  assert.equal(notices[0].isErr, true);

  const errRes = await ctrl.copyTurnAction({ turnNumber: 4, rawMarkdown: "Body" }, "copy_raw_md", { nav: null });
  assert.equal(errRes.ok, false);
  assert.equal(notices[1].isErr, true);
});
