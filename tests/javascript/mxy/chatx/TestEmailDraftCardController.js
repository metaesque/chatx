import test from "node:test";
import assert from "node:assert/strict";
import { EmailDraftCardController } from "../../../../lib/javascript/mxy/chatx/EmailDraftCardController.js";

function makeFakeDoc() {
  function makeEl(tag) {
    let _text = "";
    const el = {
      tagName: tag.toUpperCase(),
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
      querySelector() { return null; },
    };
    return el;
  }
  return { createElement: makeEl };
}

function collectNodes(root, out = []) {
  if (!root) return out;
  out.push(root);
  for (const ch of root.children || []) collectNodes(ch, out);
  return out;
}

test("test_shouldAutoEvaluateBlock_alwaysFalse", () => {
  const ctrl = new EmailDraftCardController();
  const blk = {
    blockId: "ed_1",
    isClosed: true,
    rawText: '[EMAIL_DRAFT]\n{"to":["a@example.com"],"subject":"Hi","body_md":"Body"}\n[/EMAIL_DRAFT]',
  };
  assert.equal(ctrl.shouldAutoEvaluateBlock({ isStreaming: false }, blk, true, true, false), false);
  assert.equal(ctrl.shouldAutoEvaluateBlock({ isStreaming: false }, blk, true, true, true), false);
});

test("test_parseBlockEmailDraftInfo_validAndForbiddenKeys", () => {
  const ok = EmailDraftCardController.parseBlockEmailDraftInfo({
    rawText:
      '[EMAIL_DRAFT]\n{"account":"work","to":"alice@example.com, bob@example.com","cc":["c@example.com"],' +
      '"subject":"Re: Quote","body_md":"Thanks **Alice**.","forbidden_terms":["TOP_SECRET"],"stage_mode":"eml"}\n[/EMAIL_DRAFT]',
  });
  assert.equal(ok.hasEmailDraft, true);
  assert.equal(ok.errors.length, 0);
  assert.deepEqual(ok.primary.to, ["alice@example.com", "bob@example.com"]);
  assert.deepEqual(ok.primary.cc, ["c@example.com"]);
  assert.equal(ok.primary.stage_mode, "eml");

  for (const badKey of ["send", "auto_send", "smtp_host", "expunge"]) {
    const raw = `[EMAIL_DRAFT]\n{"to":["a@example.com"],"subject":"Hi","body_md":"Body","${badKey}":true}\n[/EMAIL_DRAFT]`;
    const parsed = EmailDraftCardController.parseBlockEmailDraftInfo({ rawText: raw });
    assert.equal(parsed.drafts.length, 0);
    assert.match(parsed.errors[0], /Forbidden key/);
  }
});

test("test_stageDraft_blocksUnconfirmedYoloAndOpsec", async () => {
  const calls = [];
  const ctrl = new EmailDraftCardController({
    bridge: {
      async emailRequest(method, route, payload) {
        calls.push({ method, route, payload });
        if (payload.body_md.includes("SECRET")) {
          return { ok: false, status: 422, data: { error: "OPSEC check failed: SECRET" } };
        }
        return {
          ok: true,
          status: 200,
          data: { ok: true, staged_via: payload.stage_mode, account: payload.account, eml_path: "tasks/data/.email_drafts/a.eml" },
        };
      },
    },
  });
  const blk = {
    blockId: "ed_gate",
    rawText: '[EMAIL_DRAFT]\n{"account":"work","to":["a@example.com"],"subject":"Hi","body_md":"Contains SECRET"}\n[/EMAIL_DRAFT]',
  };
  const rNoConf = await ctrl.stageDraft(blk, {});
  assert.equal(rNoConf.ok, false);
  assert.equal(rNoConf.status, 403);
  assert.equal(calls.length, 0);

  const rYolo = await ctrl.stageDraft(blk, { humanConfirmed: true, autoYolo: true });
  assert.equal(rYolo.ok, false);
  assert.equal(rYolo.status, 403);
  assert.equal(calls.length, 0);

  const rOpsec = await ctrl.stageDraft(blk, { humanConfirmed: true, stageMode: "imap_or_eml" });
  assert.equal(rOpsec.ok, false);
  assert.equal(rOpsec.status, 422);
  assert.match(ctrl.cardStates.get("ed_gate").lastError, /OPSEC/);

  ctrl.updateDraftField("ed_gate", "bodyMd", "Clean approved prose.");
  const rOk = await ctrl.stageDraft(blk, { humanConfirmed: true, stageMode: "eml" });
  assert.equal(rOk.ok, true);
  assert.equal(calls[1].route, "/email-draft");
  assert.equal(calls[1].payload.human_confirmed, true);
  assert.equal(calls[1].payload.stage_mode, "eml");
});

test("test_renderWorkbenchPanel_shadowDomHydrationAndActions", async () => {
  const doc = makeFakeDoc();
  const hostParent = doc.createElement("div");
  const bottomBar = doc.createElement("div");
  hostParent.appendChild(bottomBar);
  const copied = [];
  const reqs = [];
  const ctrl = new EmailDraftCardController({
    copyFn: async (txt) => {
      copied.push(txt);
      return true;
    },
    bridge: {
      async emailRequest(method, route, payload) {
        reqs.push({ method, route, payload });
        if (route === "/email-accounts") {
          return {
            ok: true,
            data: {
              configured: false,
              default_account: "",
              accounts: [],
              setup_command: "python3 core/bin/init_mail_credentials.py --init",
            },
          };
        }
        return {
          ok: true,
          data: { ok: true, staged_via: "eml", account: "local", eml_path: "tasks/data/.email_drafts/draft.eml" },
        };
      },
    },
  });
  await ctrl.loadAccounts();
  const blk = {
    blockId: "ed_ui",
    rawText: '[EMAIL_DRAFT]\n{"to":["alice@example.com"],"subject":"Hello","body_md":"Draft text."}\n[/EMAIL_DRAFT]',
  };
  const cardHost = ctrl.renderWorkbenchPanel(doc, blk, bottomBar);
  assert.equal(cardHost.getAttribute("data-gemx-injected"), "1");
  assert.ok(cardHost.shadowRoot);

  const nodes = collectNodes(cardHost.shadowRoot);
  const hint = nodes.find((n) => n.className === "gx-ed-hint");
  assert.ok(hint);
  assert.match(hint.textContent, /init_mail_credentials\.py/);

  const buttons = nodes.filter((n) => n.tagName === "BUTTON");
  const emlBtn = buttons.find((b) => b.textContent === EmailDraftCardController.STAGE_EML_LABEL);
  const copyBtn = buttons.find((b) => b.textContent === EmailDraftCardController.COPY_BODY_LABEL);
  assert.ok(emlBtn && copyBtn);

  await copyBtn.listeners.click[0]();
  assert.deepEqual(copied, ["Draft text."]);

  await emlBtn.listeners.click[0]();
  const draftCall = reqs.find((r) => r.route === "/email-draft");
  assert.ok(draftCall);
  assert.equal(draftCall.payload.human_confirmed, true);
  assert.equal(draftCall.payload.stage_mode, "eml");
  const afterNodes = collectNodes(cardHost.shadowRoot);
  const okBanner = afterNodes.find((n) => n.className === "gx-ed-ok");
  assert.ok(okBanner);
  assert.match(okBanner.textContent, /draft\.eml/);
});
