import test from "node:test";
import assert from "node:assert/strict";
import { ExecCardController } from "../../../../lib/javascript/mxy/chatx/ExecCardController.js";

function makeDocHarness() {
  const els = [];
  const createElement = (tag) => {
    const el = {
      tag,
      type: "",
      className: "",
      textContent: "",
      value: "",
      checked: false,
      disabled: false,
      style: {},
      children: [],
      listeners: {},
      setAttribute() {},
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(type, fn) {
        this.listeners[type] = fn;
      },
    };
    els.push(el);
    return el;
  };
  return { doc: { createElement }, els, createElement };
}

test("test_shouldAutoEvaluateBlock_alwaysFalse", () => {
  const ctrl = new ExecCardController();
  assert.equal(
    ctrl.shouldAutoEvaluateBlock({ turnNumber: 1 }, { blockId: "b1" }, true, true, false),
    false
  );
});

test("test_parseBlockExecInfo_fenceSafe", () => {
  const ticks5 = "\x60".repeat(5);
  const ticks3 = "\x60".repeat(3);
  const block = {
    blockId: "exec-b1",
    rawText: [
      ticks5 + "text",
      "[EXEC]",
      "# Verify git status with pipe",
      "cwd: todo",
      "git status -sb | head -n 3",
      "[/EXEC]",
      ticks3 + "sh",
      "[EXEC]",
      "echo ignored_inside_code_fence",
      "[/EXEC]",
      ticks3,
      ticks5,
    ].join("\n"),
  };
  const info = ExecCardController.parseBlockExecInfo(block);
  assert.equal(info.hasExec, true);
  assert.equal(info.valid, true);
  assert.equal(info.items.length, 1);
  assert.equal(info.first.cwd, "todo");
  assert.equal(info.first.command, "git status -sb | head -n 3");
});

test("test_renderWorkbenchPanel_queueOnlyAndDedup", async () => {
  const calls = [];
  const notices = [];
  let seq = 0;
  const bridge = {
    async execQueue(opts) {
      calls.push(opts);
      seq += 1;
      return {
        ok: true,
        data: {
          ok: true,
          item: { seq, selector: "#" + seq, status: "PENDING", mode: opts.mode },
        },
      };
    },
  };
  const ctrl = new ExecCardController({
    bridge,
    getPathScope: () => "/app/chat-exec",
    onNotify: (msg, err) => notices.push({ msg, err }),
  });
  const block = {
    blockId: "exec-card-1",
    rawText: "[EXEC]\ncwd: chatx\nnode --version\n[/EXEC]",
  };

  const { doc, els, createElement } = makeDocHarness();
  const bottomBar = createElement("div");
  const panel = ctrl.renderWorkbenchPanel(doc, block, bottomBar);
  assert.ok(panel);

  assert.equal(els.find((e) => e.className === "gx-exec-stage"), undefined);
  assert.equal(els.find((e) => e.className === "gx-exec-send"), undefined);
  assert.equal(els.find((e) => e.className === "gx-exec-kill"), undefined);

  const qBtn = els.find((e) => e.className === "gx-exec-queue");
  const autoChk = els.find((e) => e.className === "gx-exec-autosend");
  const autoTxt = els.find((e) => e.className === "gx-exec-autosend-text");
  const hdr = els.find((e) => e.className === "gx-exec-header");
  assert.ok(qBtn);
  assert.equal(qBtn.textContent, "📥 Queue in hodo-serve");
  assert.ok(autoChk);
  assert.equal(autoChk.type, "checkbox");
  assert.equal(autoChk.checked, false);
  assert.equal(autoTxt.textContent, "Auto-send after host approval");

  ctrl.setDraftCommand("exec-card-1", "npm test");
  await qBtn.listeners.click();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "enqueue");
  assert.equal(calls[0].mode, "stage");
  assert.equal(calls[0].command, "npm test");
  assert.equal(calls[0].cwd, "chatx");
  assert.equal(calls[0].chatScope, "/app/chat-exec");
  assert.equal(
    ctrl.ensureCardState(block).badgeText,
    "Queued as #1 PENDING - approve via :run #1 in gemclaw-serve or Emacs"
  );
  assert.match(hdr.textContent, /Queued as #1 PENDING - approve via :run #1 in gemclaw-serve or Emacs/);
  assert.equal(qBtn.disabled, true);

  await qBtn.listeners.click();
  assert.equal(calls.length, 1, "Repeat clicks on identical block state must deduplicate");
  assert.equal(notices.length, 1);
});

test("test_enqueueInteractiveExec_autoSendAndErr", async () => {
  const calls = [];
  const ctrl = new ExecCardController({
    bridge: {
      async execQueue(opts) {
        calls.push(opts);
        return {
          ok: true,
          data: { ok: true, item: { seq: 4, selector: "#4", status: "PENDING", mode: opts.mode } },
        };
      },
    },
    getPathScope: () => "/app/chat-send",
  });
  const block = {
    blockId: "exec-card-send",
    rawText: "[EXEC]\ncwd: tasks\nmake test\n[/EXEC]",
  };
  const { doc, els, createElement } = makeDocHarness();
  ctrl.renderWorkbenchPanel(doc, block, createElement("div"));
  const qBtn = els.find((e) => e.className === "gx-exec-queue");
  const autoChk = els.find((e) => e.className === "gx-exec-autosend");

  autoChk.checked = true;
  autoChk.listeners.change({ target: { checked: true } });
  await qBtn.listeners.click();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "enqueue");
  assert.equal(calls[0].mode, "send");
  assert.equal(
    ctrl.ensureCardState(block).badgeText,
    "Queued as #4 PENDING - approve via :run #4 in gemclaw-serve or Emacs"
  );

  const dup = await ctrl.runInteractiveExec(block);
  assert.equal(dup.ok, true);
  assert.equal(dup.deduplicated, true);
  assert.equal(calls.length, 1);

  const offlineCtrl = new ExecCardController({ bridge: null });
  const offRes = await offlineCtrl.enqueueInteractiveExec(block);
  assert.equal(offRes.ok, false);
  assert.equal(offRes.offline, true);
  assert.match(offlineCtrl.ensureCardState(block).badgeText, /make gemclaw-serve/);
});
