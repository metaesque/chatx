import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FormCaptureController } from "../../../../lib/javascript/mxy/chatx/FormCaptureController.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

function mkNode(tagName, ownerDoc) {
  const attrs = {};
  const listeners = {};
  const node = {
    tagName: String(tagName || "DIV").toUpperCase(),
    id: "",
    className: "",
    type: "",
    value: "",
    checked: false,
    selected: false,
    _text: "",
    style: {},
    ownerDocument: ownerDoc,
    children: [],
    parentNode: null,
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ""); this.children = []; },
    setAttribute(k, v) { attrs[k] = String(v); if (k === "id") this.id = String(v); },
    getAttribute(k) { return attrs[k] !== undefined ? attrs[k] : null; },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      if (this.tagName === "SELECT" && child.tagName === "OPTION" && (child.selected || !this.value)) {
        this.value = child.value;
      }
      return child;
    },
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    async click() { for (const fn of listeners.click || []) await fn({ target: this }); },
    async triggerChange() { for (const fn of listeners.change || []) await fn({ target: this }); },
    focus() {},
    select() {},
  };
  return node;
}

function findAll(root, pred, out = []) {
  if (!root) return out;
  if (pred(root)) out.push(root);
  for (const ch of root.children || []) findAll(ch, pred, out);
  return out;
}

function mkDoc() {
  const doc = {
    title: "AAFC Grant Prep",
    body: null,
    execCalls: [],
    createElement(tag) { return mkNode(tag, doc); },
    getElementById(id) { return findAll(doc.body, (n) => n.id === id)[0] || null; },
    execCommand(cmd) { doc.execCalls.push(cmd); return true; },
  };
  doc.body = mkNode("BODY", doc);
  return doc;
}

test("test_parseFormDirectiveJson", () => {
  const ok = FormCaptureController.parseFormDirectiveJson(
    JSON.stringify({
      target_url: "https://portal.agr.gc.ca/apply",
      form_title: "Step 1",
      fields: [
        { field_id: "org", selector: "#org", kind: "text", value: "Acme Ag-Energy" },
        { field_id: "prov", selector: "[role='combobox']", kind: "copy_only", value: "Alberta" },
      ],
    })
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.form.non_disk, true);
  assert.equal(ok.form.fields.length, 2);
  assert.equal(ok.form.fields[1].copy_only, true);

  assert.equal(FormCaptureController.parseFormDirectiveJson("{bad").ok, false);
  assert.equal(FormCaptureController.parseFormDirectiveJson('{"fields":[]}').ok, false);
});

test("test_capturePortalTab_andModal", async () => {
  const doc = mkDoc();
  const sent = [];
  const notices = [];
  const ctrl = new FormCaptureController({
    doc,
    getPathScope: () => "/app/chat42",
    getTitle: () => "AAFC Prep",
    promptResolver: async () => "Prompt from portal_form_capture.md",
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    runtimeMessenger: async (msg) => {
      sent.push(msg);
      if (msg.type === FormCaptureController.MSG.LIST_PORTAL_TABS) {
        return {
          ok: true,
          tabs: [{ tabId: 77, title: "AAFC Portal", url: "https://portal.agr.gc.ca/step1", link: { chatScope: "/app/chat42" } }],
        };
      }
      if (msg.type === FormCaptureController.MSG.CAPTURE_PORTAL_TAB) {
        return { ok: true, screenshotAttached: Boolean(msg.includeScreenshot), scraped: { total_fields: 5 } };
      }
      return { ok: true };
    },
  });

  const opened = await ctrl.openCaptureModal(doc);
  assert.equal(opened.ok, true);
  assert.equal(opened.tabCount, 1);

  const chkPng = findAll(opened.modal, (n) => n.getAttribute("data-role") === "include-png")[0];
  chkPng.checked = true;
  await chkPng.triggerChange();
  const btnCap = findAll(opened.modal, (n) => n.getAttribute("data-action") === "capture-stage")[0];
  await btnCap.click();

  const capMsg = sent.find((m) => m.type === FormCaptureController.MSG.CAPTURE_PORTAL_TAB);
  assert.equal(capMsg.portalTabId, 77);
  assert.equal(capMsg.includeScreenshot, true);
  assert.equal(capMsg.chatScope, "/app/chat42");
  assert.equal(capMsg.promptText, "Prompt from portal_form_capture.md");
  assert.equal(notices[0].isErr, false);
  assert.equal(doc.getElementById(FormCaptureController.MODAL_ID), null);
});

test("test_capturePortalTab_denied", async () => {
  const notices = [];
  const ctrl = new FormCaptureController({
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    runtimeMessenger: async () => ({
      ok: false,
      permissionDenied: true,
      error: "Site access not granted for https://portal-portail.agr.gc.ca/*.",
    }),
  });
  ctrl.lastPortalTabs = [{ tabId: 77, title: "AAFC Portal", url: "https://portal-portail.agr.gc.ca/app" }];
  const res = await ctrl.capturePortalTab(77);
  assert.equal(res.ok, false);
  assert.equal(res.permissionDenied, true);
  assert.equal(notices[0].isErr, true);
  assert.match(notices[0].msg, /Site access denied/);
});

test("test_loadCapturePromptText_catalog", async () => {
  const { PromptCatalog } = await import("../../../../lib/javascript/mxy/core/prompts/PromptCatalog.js");
  const prevCat = (() => { try { return PromptCatalog.getCatalog(); } catch { return null; } })();
  try {
    PromptCatalog.setCatalog({
      prompts: {
        portal_form_capture: {
          content: "# Portal Form Capture\nEmit [FORM] with schema_version and fields.",
        },
      },
    });
    const ctrl = new FormCaptureController({});
    const loaded = await ctrl.loadCapturePromptText();
    assert.match(loaded, /Portal Form Capture/);
    assert.match(loaded, /schema_version/);

    PromptCatalog.setCatalog({ prompts: {} });
    const bridgeCtrl = new FormCaptureController({
      bridge: {
        async getPrompts() {
          return { ok: true, data: { prompts: { portal_form_capture: { body: "Bridge form template" } } } };
        },
      },
    });
    assert.equal(await bridgeCtrl.loadCapturePromptText(), "Bridge form template");
  } finally {
    if (prevCat) PromptCatalog.setCatalog(prevCat);
    else PromptCatalog.resetCache();
  }
});

test("test_renderFormCard_pushNoIngest", async () => {
  const doc = mkDoc();
  const sent = [];
  const ingestCalls = [];
  const ctrl = new FormCaptureController({
    doc,
    bridge: { ingestCapture: () => ingestCalls.push("called") },
    getPathScope: () => "/app/chat42",
    getTitle: () => "AAFC Prep",
    runtimeMessenger: async (msg) => {
      sent.push(msg);
      if (msg.type === FormCaptureController.MSG.LIST_PORTAL_TABS) {
        return { ok: true, tabs: [{ tabId: 88, title: "Grant Form", url: "https://portal.example.ca" }] };
      }
      return { ok: true, fieldCount: 2 };
    },
  });

  const block = {
    blockId: "form-blk-1",
    rawText: [
      "[FORM]",
      JSON.stringify({
        form_title: "Grant Form",
        fields: [
          { field_id: "org", selector: "#org", kind: "text", value: "HCIP" },
          { field_id: "sector", selector: "[role='combobox']", kind: "copy_only", value: "Ag" },
        ],
      }),
      "[/FORM]",
    ].join("\n"),
  };
  const anchor = mkNode("DIV", doc);
  const card = ctrl.renderFormCard(doc, block, anchor);
  assert.ok(card);
  assert.equal(card.getAttribute("data-gemx-injected"), "1");

  const btnPush = findAll(card, (n) => n.getAttribute("data-action") === "push-portal")[0];
  const btnCopy = findAll(card, (n) => n.getAttribute("data-action") === "copy-form-json")[0];
  await btnPush.click();
  await btnCopy.click();

  const pushMsg = sent.find((m) => m.type === FormCaptureController.MSG.PUSH_FORM_TO_PORTAL);
  assert.equal(pushMsg.portalTabId, 88);
  assert.equal(pushMsg.form.fields.length, 2);
  assert.equal(ingestCalls.length, 0);
  assert.deepEqual(doc.execCalls, ["copy"]);
});

test("test_renderFormCard_jsdoc", () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/FormCaptureController.js"),
    "utf8"
  );
  assert.deepEqual(findJsDocViolationsInSource(src, "FormCaptureController.js"), []);
});
