import test from "node:test";
import assert from "node:assert/strict";
import { EmailCardMountAdapter } from "../../../../lib/javascript/mxy/chatx/EmailCardMountAdapter.js";
import { EmailDraftCardController } from "../../../../lib/javascript/mxy/chatx/EmailDraftCardController.js";
import { EmailReadCardController } from "../../../../lib/javascript/mxy/chatx/EmailReadCardController.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";

function makeFakeDoc() {
  function makeEl(tag) {
    let _text = "";
    return {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      value: "",
      type: "",
      disabled: false,
      selected: false,
      attrs: {},
      children: [],
      listeners: {},
      parentNode: null,
      nextSibling: null,
      shadowRoot: null,
      get textContent() { return _text; },
      set textContent(v) {
        _text = String(v ?? "");
        if (_text === "") this.children = [];
      },
      attachShadow() {
        this.shadowRoot = makeEl("shadow-root");
        return this.shadowRoot;
      },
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
      querySelector(sel) {
        if (sel.startsWith("#")) {
          return this.children.find((c) => c.id === sel.slice(1)) || null;
        }
        return null;
      },
    };
  }
  return { createElement: makeEl };
}

test("test_enrichCaptureMeta_and_summaries", () => {
  assert.equal(EmailCardMountAdapter.LABELS.READ_STAGE, EmailReadCardController.STAGE_BTN_LABEL);
  assert.equal(EmailCardMountAdapter.LABELS.READ_SEND, EmailReadCardController.SEND_BTN_LABEL);
  assert.equal(EmailCardMountAdapter.LABELS.DRAFT_IMAP, EmailDraftCardController.STAGE_IMAP_LABEL);
  assert.equal(EmailCardMountAdapter.LABELS.DRAFT_EML, EmailDraftCardController.STAGE_EML_LABEL);
  assert.equal(EmailCardMountAdapter.LABELS.DRAFT_COPY, EmailDraftCardController.COPY_BODY_LABEL);

  const readRaw = '[EMAIL_READ]\n{"query":"from:alice@example.com"}\n[/EMAIL_READ]';
  const readMeta = GemxConfig.inspectCapturePayload(readRaw);
  assert.equal(readMeta.hasEmailReadBlock, true);
  assert.equal(readMeta.isEmailReadOnlyBlock, true);
  assert.equal(readMeta.hasEmailDraftBlock, false);
  assert.equal(readMeta.isReadOnlyDiscoveryBlock, true);
  assert.equal(readMeta.emailReadPayloads.length, 1);
  assert.equal(EmailCardMountAdapter.isEmailOnlyBlock(readMeta), true);
  assert.match(EmailCardMountAdapter.formatChannelSummary({ ...readMeta, rawText: readRaw }), /EMAIL_READ/);

  const draftRaw = '[EMAIL_DRAFT]\n{"to":["a@example.com"],"subject":"Hi","body_md":"Body"}\n[/EMAIL_DRAFT]';
  const draftMeta = GemxConfig.inspectCapturePayload(draftRaw);
  assert.equal(draftMeta.hasEmailDraftBlock, true);
  assert.equal(draftMeta.isEmailDraftOnlyBlock, true);
  assert.equal(draftMeta.isReadOnlyDiscoveryBlock, false);
  assert.equal(draftMeta.emailDraftPayloads.length, 1);
  assert.equal(EmailCardMountAdapter.isEmailOnlyBlock(draftMeta), true);
  assert.match(EmailCardMountAdapter.formatChannelSummary({ ...draftMeta, rawText: draftRaw }), /Human-Gated/);
});

test("test_mountStyles_and_decorateBlock", () => {
  const doc = makeFakeDoc();
  const shadow = doc.createElement("shadow-root");
  const adapter = new EmailCardMountAdapter();
  const s1 = adapter.mountStyles(shadow, doc);
  const s2 = adapter.mountStyles(shadow, doc);
  assert.ok(s1 && s1 === s2);
  assert.match(s1.textContent, /gx-email-read-panel/);
  assert.match(s1.textContent, /gx-ed-card/);

  const host = doc.createElement("div");
  const bar = doc.createElement("div");
  host.appendChild(bar);
  const readRaw = '[EMAIL_READ]\n{"query":"subject:quote"}\n[/EMAIL_READ]';
  const readBlk = { blockId: "er_1", rawText: readRaw, ...GemxConfig.inspectCapturePayload(readRaw) };
  const rDec = adapter.decorateBlock(doc, readBlk, bar);
  assert.equal(rDec.mountedRead, true);
  assert.equal(rDec.mountedDraft, false);

  const draftRaw = '[EMAIL_DRAFT]\n{"to":["a@example.com"],"subject":"Hi","body_md":"Body"}\n[/EMAIL_DRAFT]';
  const draftBlk = { blockId: "ed_1", rawText: draftRaw, ...GemxConfig.inspectCapturePayload(draftRaw) };
  const dDec = adapter.decorateBlock(doc, draftBlk, bar);
  assert.equal(dDec.mountedRead, false);
  assert.equal(dDec.mountedDraft, true);
  assert.ok(dDec.draftHost.shadowRoot);
});

test("test_evaluateAutoEmailRead_runsReadAndBlocksDraft", async () => {
  const calls = [];
  const adapter = new EmailCardMountAdapter({
    bridge: {
      async emailRequest(method, route, payload) {
        calls.push({ method, route, payload });
        return {
          ok: true,
          data: {
            ok: true,
            packed: false,
            total_bytes: 120,
            results: [{ returned_messages: 1 }],
            reply_markdown: "### Read OK",
            file_specs: [],
          },
        };
      },
    },
    injector: { async stageSpecsInComposer() { return { ok: true }; } },
  });

  const draftRaw = '[EMAIL_DRAFT]\n{"to":["a@example.com"],"subject":"Hi","body_md":"Body"}\n[/EMAIL_DRAFT]';
  const draftBlk = { blockId: "ed_skip", isClosed: true, rawText: draftRaw, ...GemxConfig.inspectCapturePayload(draftRaw) };
  const draftRes = await adapter.evaluateAutoEmailRead(
    { isStreaming: false, turnNumber: 2 },
    draftBlk,
    { isLastTurn: true, bridgeOnline: true, compactedDetected: false }
  );
  assert.equal(draftRes.skipped, true);
  assert.equal(calls.length, 0);

  const readRaw = '[EMAIL_READ]\n{"query":"from:bob@example.com"}\n[/EMAIL_READ]';
  const readBlk = { blockId: "er_auto", isClosed: true, turnNumber: 3, rawText: readRaw, ...GemxConfig.inspectCapturePayload(readRaw) };
  const readRes = await adapter.evaluateAutoEmailRead(
    { isStreaming: false, turnNumber: 3 },
    readBlk,
    { isLastTurn: true, bridgeOnline: true, compactedDetected: false }
  );
  assert.equal(readRes.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].route, "/email-read");
});
