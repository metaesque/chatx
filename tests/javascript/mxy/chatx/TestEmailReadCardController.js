import test from "node:test";
import assert from "node:assert/strict";
import { EmailReadCardController } from "../../../../lib/javascript/mxy/chatx/EmailReadCardController.js";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

function makeFakeDoc() {
  function makeEl(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      disabled: false,
      type: "",
      attrs: {},
      children: [],
      listeners: {},
      parentNode: null,
      nextSibling: null,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      insertBefore(child, _ref) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      addEventListener(evt, fn) {
        this.listeners[evt] = this.listeners[evt] || [];
        this.listeners[evt].push(fn);
      },
      querySelector() { return null; },
    };
    return el;
  }
  return { createElement: makeEl };
}

test("test_parseBlockEmailReadInfo_validAndInvalid", () => {
  const raw =
    '[EMAIL_READ]\n{"account":"work","query":"from:alice@example.com","max_messages":5}\n[/EMAIL_READ]\n' +
    '[EMAIL_READ]\n{"query":"subject:quote","redact_tokens":false,"mode":"headers"}\n[/EMAIL_READ]';
  const info = EmailReadCardController.parseBlockEmailReadInfo({ rawText: raw });
  assert.equal(info.hasEmailRead, true);
  assert.equal(info.errors.length, 0);
  assert.equal(info.requests.length, 2);
  assert.equal(info.requests[0].mailbox, "[Gmail]/All Mail");
  assert.equal(info.requests[0].redact_tokens, true);
  assert.equal(info.requests[1].redact_tokens, false);
  assert.equal(info.requests[1].mode, "headers");

  const bad = EmailReadCardController.parseBlockEmailReadInfo({
    rawText: '[EMAIL_READ]\n{"query":"","max_messages":99}\n[/EMAIL_READ]',
  });
  assert.equal(bad.requests.length, 0);
  assert.equal(bad.errors.length, 1);
});

test("test_syncPathScope_and_autoEvaluateGuards", () => {
  const store = makeMemoryStorage();
  const ctrl = new EmailReadCardController({
    sessionStorage: store,
    getPathScope: () => "/app",
  });
  const block = {
    blockId: "t1_er_0",
    isClosed: true,
    rawText: '[EMAIL_READ]\n{"query":"newer_than:7d"}\n[/EMAIL_READ]',
  };
  assert.equal(
    ctrl.shouldAutoEvaluateBlock({ isStreaming: false }, block, true, true, false),
    true
  );
  assert.equal(
    ctrl.shouldAutoEvaluateBlock({ isStreaming: false }, block, true, true, true),
    false
  );
  ctrl.markEvaluated("t1_er_0");
  assert.equal(ctrl.hasAutoEvaluated("t1_er_0"), true);
  ctrl.syncPathScope("/app/chat99");
  assert.equal(ctrl.hasAutoEvaluated("t1_er_0"), true);
  ctrl.syncPathScope("/app/otherchat");
  assert.equal(ctrl.hasAutoEvaluated("t1_er_0"), false);
});

test("test_runEmailRead_inlineAndPackedCoalescing", async () => {
  const calls = [];
  const staged = [];
  const sentMsgs = [];
  const ctrl = new EmailReadCardController({
    sessionStorage: makeMemoryStorage(),
    getPathScope: () => "/app/chat1",
    bridge: {
      async emailRequest(method, route, payload) {
        calls.push({ method, route, payload });
        if (payload.requests[0].query.includes("big")) {
          return {
            ok: true,
            data: {
              ok: true,
              packed: true,
              pack_name: "email_read_t2_abc123.txt",
              total_bytes: 18400,
              results: [{ returned_messages: 4 }],
              reply_markdown: "### Packed",
              file_specs: [{ name: "email_read_t2_abc123.txt", content: "pack" }],
            },
          };
        }
        return {
          ok: true,
          data: {
            ok: true,
            packed: false,
            total_bytes: 320,
            results: [{ returned_messages: 1 }],
            reply_markdown: "### Inline",
            file_specs: [],
          },
        };
      },
    },
    injector: {
      async stageSpecsInComposer(specs, prompt) {
        staged.push({ specs, prompt });
        return { ok: true };
      },
    },
    runtimeMessenger: async (msg) => {
      sentMsgs.push(msg);
      return { ok: true };
    },
  });

  const smallBlk = {
    blockId: "b1",
    turnNumber: 1,
    isClosed: true,
    rawText: '[EMAIL_READ]\n{"query":"from:alice@example.com"}\n[/EMAIL_READ]',
  };
  const r1 = await ctrl.runEmailRead(smallBlk, { autoSend: false });
  assert.equal(r1.ok, true);
  assert.equal(calls[0].route, "/email-read");
  assert.equal(staged.length, 1);
  assert.equal(staged[0].specs.length, 0);

  const bigBlk = {
    blockId: "b2",
    turnNumber: 2,
    isClosed: true,
    rawText: '[EMAIL_READ]\n{"query":"big spec"}\n[/EMAIL_READ]',
  };
  const r2 = await ctrl.evaluateAutoRead(bigBlk, { autoSend: true, gearTag: "[MED]" });
  assert.equal(r2.ok, true);
  assert.equal(ctrl.hasAutoEvaluated("b2"), true);
  assert.equal(sentMsgs.length, 1);
  assert.equal(sentMsgs[0].fileSpecs.length, 1);
  assert.equal(ctrl.getStagedTurnSpecs(2).length, 1);
  ctrl.markStagedTurnSpecsCommitted(2);
  assert.equal(ctrl.getStagedTurnSpecs(2).length, 0);
});

test("test_renderWorkbenchPanel_injectedCardAndPackReceipt", () => {
  const doc = makeFakeDoc();
  const host = doc.createElement("div");
  const bar = doc.createElement("div");
  host.appendChild(bar);
  const ctrl = new EmailReadCardController({ sessionStorage: makeMemoryStorage() });
  const blk = {
    blockId: "b_ui",
    turnNumber: 1,
    isClosed: true,
    rawText: '[EMAIL_READ]\n{"account":"work","query":"from:bob@example.com"}\n[/EMAIL_READ]',
  };
  const st = ctrl.ensureCardState(blk);
  st.packed = true;
  st.packName = "email_read_t1_deadbe.txt";
  st.totalBytes = 14000;
  const panel = ctrl.renderWorkbenchPanel(doc, blk, bar);
  assert.equal(panel.getAttribute("data-gemx-injected"), "1");
  assert.match(panel.children[0].textContent, /Account: work/);
  assert.match(panel.children[0].textContent, /Tokens Redacted/);
  assert.match(panel.children[1].textContent, /email_read_t1_deadbe\.txt/);
});
