import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PortalFormAssistOverlay } from "../../../../lib/javascript/mxy/chatx/PortalFormAssistOverlay.js";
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
    _text: "",
    value: "",
    disabled: false,
    style: {},
    children: [],
    parentNode: null,
    shadowRoot: null,
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ""); this.children = []; },
    setAttribute(k, v) { attrs[k] = String(v); if (k === "id") this.id = String(v); },
    getAttribute(k) { return attrs[k] !== undefined ? attrs[k] : null; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    },
    attachShadow() { this.shadowRoot = mkNode("#shadow", ownerDoc); return this.shadowRoot; },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    async click() { for (const fn of listeners.click || []) await fn({ target: this }); },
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

function mkDoc(opts = {}) {
  const doc = {
    execCalls: [],
    body: null,
    createElement(tag) { return mkNode(tag, doc); },
    getElementById(id) { return findAll(doc.body, (n) => n.id === id)[0] || null; },
    execCommand(cmd) { doc.execCalls.push(cmd); return opts.execOk !== false; },
  };
  doc.body = mkNode("BODY", doc);
  return doc;
}

test("test_countWords", () => {
  assert.equal(PortalFormAssistOverlay.countWords(""), 0);
  assert.equal(PortalFormAssistOverlay.countWords("   "), 0);
  assert.equal(PortalFormAssistOverlay.countWords("Acme Ag-Energy Corp."), 3);
  assert.equal(PortalFormAssistOverlay.countWords("line1\n  line2\tline3"), 3);
});

test("test_evaluateBudget", () => {
  assert.equal(PortalFormAssistOverlay.evaluateBudget("Hello").status, "none");
  const ok = PortalFormAssistOverlay.evaluateBudget("Hello world", 50, 20);
  assert.equal(ok.status, "ok");
  assert.equal(ok.label, "11/50 ch · 2/20 w");

  const warn = PortalFormAssistOverlay.evaluateBudget("123456789", 10, null);
  assert.equal(warn.status, "warn");
  assert.equal(warn.label, "9/10 ch");

  const over = PortalFormAssistOverlay.evaluateBudget("one two three four", 100, 3);
  assert.equal(over.status, "over");
  assert.equal(over.label, "18/100 ch · 4/3 w");
});

test("test_copyValue", async () => {
  const copied = [];
  const resClip = await PortalFormAssistOverlay.copyValue("Alberta", {
    clipboard: { writeText: async (t) => { copied.push(t); } },
  });
  assert.deepEqual(resClip, { ok: true, method: "clipboard" });
  assert.deepEqual(copied, ["Alberta"]);

  const doc = mkDoc();
  let seenAssistAttr = null;
  const origAppend = doc.body.appendChild.bind(doc.body);
  doc.body.appendChild = (ch) => {
    seenAssistAttr = ch.getAttribute("data-wmc-form-assist");
    return origAppend(ch);
  };
  const resFb = await PortalFormAssistOverlay.copyValue("Fallback text", { clipboard: null, doc });
  assert.deepEqual(resFb, { ok: true, method: "execCommand" });
  assert.equal(seenAssistAttr, "1");
  assert.deepEqual(doc.execCalls, ["copy"]);
});

test("test_mountOverlay_shadow", async () => {
  const doc = mkDoc();
  const events = [];
  const state = {
    linkedChat: { title: "AAFC Grant Prep", chatScope: "/app/abc123" },
    undoAvailable: false,
    form: {
      form_title: "Grant Step 1",
      fields: [
        { field_id: "org", label: "Organization", kind: "text", value: "Acme Ag-Energy Corp.", max_chars: 120 },
        { field_id: "summary", label: "Summary", kind: "textarea", value: "one two three four", max_words: 3 },
        { field_id: "province", label: "Province", kind: "copy_only", copy_only: true, value: "Alberta" },
      ],
    },
  };
  const res = PortalFormAssistOverlay.mountOverlay(doc, state, {
    onFillAll: async (fields) => {
      events.push(["fillAll", fields.length]);
      return { ok: true, counts: { filled: fields.length }, undoAvailable: true };
    },
    onFillOne: async (f) => { events.push(["fillOne", f.field_id]); return { ok: true }; },
    onUndo: async () => { events.push(["undo"]); return { ok: true, restoredCount: 2, remainingBatches: 0 }; },
    onRecapture: async () => { events.push(["recapture"]); return { ok: true }; },
    onCopy: async (val) => { events.push(["copy", val]); return { ok: true }; },
    onClose: () => { events.push(["close"]); },
  });

  assert.equal(res.ok, true);
  assert.equal(res.fieldCount, 3);
  assert.equal(res.copyOnlyCount, 1);
  assert.equal(res.host.getAttribute("data-wmc-form-assist"), "1");
  assert.ok(res.shadow);

  const overBadges = findAll(res.shadow, (n) => n.className.includes("wfa-badge-over"));
  assert.equal(overBadges.length, 1);
  const ariaBtns = findAll(res.shadow, (n) => n.className.includes("wfa-btn-copy-primary"));
  assert.equal(ariaBtns.length, 1);

  const btnFillAll = findAll(res.shadow, (n) => n.getAttribute("data-action") === "fill-all")[0];
  const btnUndo = findAll(res.shadow, (n) => n.getAttribute("data-action") === "undo-fill")[0];
  const btnRecap = findAll(res.shadow, (n) => n.getAttribute("data-action") === "recapture")[0];
  const btnClose = findAll(res.shadow, (n) => n.getAttribute("data-action") === "close")[0];

  assert.equal(btnUndo.disabled, true);
  await btnFillAll.click();
  assert.equal(btnUndo.disabled, false);
  await btnUndo.click();
  assert.equal(btnUndo.disabled, true);
  await btnRecap.click();
  await ariaBtns[0].click();
  await btnClose.click();

  assert.deepEqual(events, [
    ["fillAll", 2],
    ["undo"],
    ["recapture"],
    ["copy", "Alberta"],
    ["close"],
  ]);
  assert.equal(doc.getElementById(PortalFormAssistOverlay.HOST_ID), null);
});

test("test_unmountOverlay", () => {
  const doc = mkDoc();
  PortalFormAssistOverlay.mountOverlay(doc, { form: { fields: [] } });
  assert.deepEqual(PortalFormAssistOverlay.unmountOverlay(doc), { ok: true, removed: true });
  assert.deepEqual(PortalFormAssistOverlay.unmountOverlay(doc), { ok: true, removed: false });
});

test("test_getInjectedOverlayFn_exec", async () => {
  const doc = mkDoc();
  const sent = [];
  const runner = new Function(`return (${PortalFormAssistOverlay.getInjectedOverlayFn().toString()});`)();
  const mounted = runner(
    {
      styles: PortalFormAssistOverlay.getStyles(),
      linkedChat: { title: "Linked Chat" },
      form: {
        form_title: "Portal Form",
        fields: [
          { field_id: "org", label: "Org", kind: "text", value: "HCIP", max_chars: 20 },
          { field_id: "prov", label: "Prov", kind: "copy_only", copy_only: true, value: "AB" },
        ],
      },
      sendMessage: (msg) => {
        sent.push(msg.type);
        if (msg.type === "GEMX_PORTAL_FILL_FIELDS") return { ok: true, counts: { filled: 1 }, undoAvailable: true };
        return { ok: true, restoredCount: 1, remainingBatches: 0 };
      },
    },
    doc
  );
  assert.deepEqual(mounted, { ok: true, fieldCount: 2, copyOnlyCount: 1 });
  const host = doc.getElementById(PortalFormAssistOverlay.HOST_ID);
  assert.equal(host.getAttribute("data-wmc-form-assist"), "1");
  const btnAll = findAll(host.shadowRoot, (n) => n.getAttribute("data-action") === "fill-all")[0];
  const btnUndo = findAll(host.shadowRoot, (n) => n.getAttribute("data-action") === "undo-fill")[0];
  await btnAll.click();
  await btnUndo.click();
  assert.deepEqual(sent, ["GEMX_PORTAL_FILL_FIELDS", "GEMX_PORTAL_UNDO_FILL"]);
  assert.deepEqual(runner({ action: "unmount" }, doc), { ok: true, removed: true });
});

test("test_mountOverlay_jsdoc", () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/PortalFormAssistOverlay.js"),
    "utf8"
  );
  assert.deepEqual(findJsDocViolationsInSource(src, "PortalFormAssistOverlay.js"), []);
});
