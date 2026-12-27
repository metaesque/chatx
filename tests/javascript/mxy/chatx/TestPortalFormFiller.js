import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PortalFormFiller } from "../../../../lib/javascript/mxy/chatx/PortalFormFiller.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

function mkWinEnv() {
  const protoCalls = [];
  class FakeEvent {
    constructor(type, opts = {}) {
      this.type = type;
      this.bubbles = Boolean(opts.bubbles);
    }
  }
  class FakeInput {}
  Object.defineProperty(FakeInput.prototype, "value", {
    get() { return this._val ?? ""; },
    set(v) { protoCalls.push(["input.value", this.id, v]); this._val = v; },
    configurable: true,
  });
  Object.defineProperty(FakeInput.prototype, "checked", {
    get() { return Boolean(this._chk); },
    set(v) { protoCalls.push(["input.checked", this.id, v]); this._chk = Boolean(v); },
    configurable: true,
  });
  class FakeTextArea {}
  Object.defineProperty(FakeTextArea.prototype, "value", {
    get() { return this._val ?? ""; },
    set(v) { protoCalls.push(["textarea.value", this.id, v]); this._val = v; },
    configurable: true,
  });
  class FakeSelect {}
  Object.defineProperty(FakeSelect.prototype, "value", {
    get() { return this._val ?? ""; },
    set(v) { protoCalls.push(["select.value", this.id, v]); this._val = v; },
    configurable: true,
  });
  return {
    protoCalls,
    win: {
      Event: FakeEvent,
      HTMLInputElement: FakeInput,
      HTMLTextAreaElement: FakeTextArea,
      HTMLSelectElement: FakeSelect,
    },
  };
}

function mkControl(spec = {}, win = null) {
  const attrs = { ...(spec.attrs || {}) };
  if (spec.type && attrs.type === undefined) attrs.type = spec.type;
  const events = [];
  const trackerLog = [];
  const proto =
    spec.tagName === "TEXTAREA"
      ? win?.HTMLTextAreaElement?.prototype
      : spec.tagName === "SELECT"
        ? win?.HTMLSelectElement?.prototype
        : spec.tagName === "INPUT"
          ? win?.HTMLInputElement?.prototype
          : Object.prototype;
  const el = Object.create(proto || Object.prototype);
  Object.assign(el, {
    tagName: String(spec.tagName || "INPUT").toUpperCase(),
    id: spec.id || "",
    name: spec.name || "",
    type: spec.type || "",
    _val: spec.value ?? "",
    _chk: Boolean(spec.checked),
    disabled: Boolean(spec.disabled),
    readOnly: Boolean(spec.readOnly),
    hidden: Boolean(spec.hidden),
    textContent: spec.textContent || "",
    isContentEditable: Boolean(spec.isContentEditable),
    options: spec.options || null,
    parentElement: spec.parentElement || null,
    ownerDocument: { defaultView: win },
    events,
    trackerLog,
    _valueTracker: spec.withTracker ? { setValue: (v) => trackerLog.push(v) } : null,
    getAttribute: (k) => (attrs[k] !== undefined ? String(attrs[k]) : null),
    closest: (sel) => {
      if (sel === '[data-wmc-form-assist="1"]') {
        for (let cur = el; cur; cur = cur.parentElement) {
          if (cur.getAttribute?.("data-wmc-form-assist") === "1") return cur;
        }
      }
      return null;
    },
    dispatchEvent: (ev) => { events.push(`${ev.type}:${ev.bubbles}`); return true; },
  });
  if (!proto || proto === Object.prototype) {
    el.value = spec.value ?? "";
    el.checked = Boolean(spec.checked);
  }
  return el;
}

function mkDoc(map, win = null) {
  return {
    defaultView: win,
    querySelector: (sel) => map[sel] || null,
    getElementById: (id) => map[`#${id}`] || null,
  };
}

test("test_isBlockedTarget", () => {
  const assistHost = mkControl({ tagName: "DIV", attrs: { "data-wmc-form-assist": "1" } });
  const cases = [
    [mkControl({ tagName: "INPUT", type: "password", id: "pw" }), {}, "sensitive_input_type"],
    [mkControl({ tagName: "INPUT", type: "hidden", id: "__VIEWSTATE" }), {}, "sensitive_input_type"],
    [mkControl({ tagName: "INPUT", type: "submit", id: "go" }), {}, "submit_or_navigation"],
    [mkControl({ tagName: "BUTTON", textContent: "Continue" }), {}, "submit_or_navigation"],
    [mkControl({ tagName: "INPUT", type: "text", id: "card_cvv" }), {}, "sensitive_field_key"],
    [mkControl({ tagName: "INPUT", type: "text", name: "mfa_otp" }), {}, "sensitive_field_key"],
    [mkControl({ tagName: "INPUT", type: "text", name: "csrf_token" }), {}, "sensitive_field_key"],
    [mkControl({ tagName: "INPUT", type: "text", id: "drawer_in", parentElement: assistHost }), {}, "assist_overlay"],
  ];
  for (const [el, spec, expectedReason] of cases) {
    const res = PortalFormFiller.isBlockedTarget(el, spec);
    assert.equal(res.blocked, true);
    assert.equal(res.reason, expectedReason);
  }
  const safe = mkControl({ tagName: "INPUT", type: "text", id: "org_name" });
  assert.deepEqual(PortalFormFiller.isBlockedTarget(safe, { field_id: "org_name" }), {
    blocked: false,
    reason: "",
  });
});

test("test_isCopyOnlyWidget", () => {
  const combo = mkControl({ tagName: "DIV", attrs: { role: "combobox" } });
  const rich = mkControl({ tagName: "DIV", isContentEditable: true });
  const nativeIn = mkControl({ tagName: "INPUT", type: "text" });
  assert.equal(PortalFormFiller.isCopyOnlyWidget(combo), true);
  assert.equal(PortalFormFiller.isCopyOnlyWidget(rich), true);
  assert.equal(PortalFormFiller.isCopyOnlyWidget(nativeIn), false);
  assert.equal(PortalFormFiller.isCopyOnlyWidget(nativeIn, { copy_only: true }), true);
});

test("test_applyNativeValue_proto", () => {
  const { protoCalls, win } = mkWinEnv();
  const inp = mkControl({ tagName: "INPUT", type: "text", id: "org", value: "Old", withTracker: true }, win);
  const resIn = PortalFormFiller.applyNativeValue(inp, "Acme Ag-Energy Corp.", { win });
  assert.equal(resIn.ok, true);
  assert.equal(inp.value, "Acme Ag-Energy Corp.");
  assert.deepEqual(inp.trackerLog, ["Old"]);
  assert.deepEqual(inp.events, ["input:true", "change:true", "blur:true"]);
  assert.deepEqual(protoCalls[0], ["input.value", "org", "Acme Ag-Energy Corp."]);

  const sel = mkControl({
    tagName: "SELECT",
    id: "prov",
    value: "BC",
    options: [{ value: "AB", textContent: "Alberta" }, { value: "BC", textContent: "British Columbia" }],
  }, win);
  assert.equal(PortalFormFiller.applyNativeValue(sel, "Alberta", { win }).ok, true);
  assert.equal(sel.value, "AB");
  assert.equal(PortalFormFiller.applyNativeValue(sel, "Mars", { win }).ok, false);

  const chk = mkControl({ tagName: "INPUT", type: "checkbox", id: "agree", checked: false }, win);
  assert.equal(PortalFormFiller.applyNativeValue(chk, true, { win }).ok, true);
  assert.equal(chk.checked, true);
});

test("test_flow_fillUndoLifecycle", () => {
  const { win } = mkWinEnv();
  const org = mkControl({ tagName: "INPUT", type: "text", id: "org", value: "Initial Corp" }, win);
  const summary = mkControl({ tagName: "TEXTAREA", id: "summary", value: "" }, win);
  const agree = mkControl({ tagName: "INPUT", type: "checkbox", id: "agree", checked: false }, win);
  const combo = mkControl({ tagName: "DIV", id: "sector", attrs: { role: "combobox" }, textContent: "Pick" }, win);
  const pwd = mkControl({ tagName: "INPUT", type: "password", id: "pw", value: "keep" }, win);
  const submit = mkControl({ tagName: "INPUT", type: "submit", id: "submit_btn", value: "Submit" }, win);
  const doc = mkDoc(
    { "#org": org, "#summary": summary, "#agree": agree, "#sector": combo, "#pw": pwd, "#submit_btn": submit },
    win
  );

  const fillRes = PortalFormFiller.fillFields(
    doc,
    [
      { field_id: "org", selector: "#org", kind: "text", value: "Acme Ag-Energy Corp." },
      { field_id: "summary", selector: "#summary", kind: "textarea", value: "Waste-heat greenhouse." },
      { field_id: "agree", selector: "#agree", kind: "checkbox", value: true },
      { field_id: "sector", selector: "#sector", kind: "copy_only", value: "Agriculture" },
      { field_id: "pw", selector: "#pw", kind: "text", value: "override" },
      { field_id: "submit_btn", selector: "#submit_btn", kind: "text", value: "Click" },
    ],
    { win }
  );
  assert.equal(fillRes.counts.filled, 3);
  assert.equal(fillRes.counts.copy_only, 1);
  assert.equal(fillRes.counts.blocked, 2);
  assert.equal(org.value, "Acme Ag-Energy Corp.");
  assert.equal(summary.value, "Waste-heat greenhouse.");
  assert.equal(agree.checked, true);
  assert.equal(combo.textContent, "Pick");
  assert.equal(pwd.value, "keep");

  const undoRes = PortalFormFiller.undoFill(doc, null, { win });
  assert.equal(undoRes.ok, true);
  assert.equal(undoRes.restoredCount, 3);
  assert.equal(org.value, "Initial Corp");
  assert.equal(summary.value, "");
  assert.equal(agree.checked, false);
});

test("test_getInjectedFillerFn_exec", () => {
  const { win } = mkWinEnv();
  const title = mkControl({ tagName: "INPUT", type: "text", id: "title", value: "Draft" }, win);
  const doc = mkDoc({ "#title": title }, win);
  const runner = new Function(`return (${PortalFormFiller.getInjectedFillerFn().toString()});`)();

  const fillOut = runner({ action: "fill", fields: [{ field_id: "title", selector: "#title", value: "HCIP" }] }, doc);
  assert.equal(fillOut.ok, true);
  assert.equal(fillOut.counts.filled, 1);
  assert.equal(title.value, "HCIP");

  const undoOut = runner({ action: "undo" }, doc);
  assert.equal(undoOut.ok, true);
  assert.equal(undoOut.restoredCount, 1);
  assert.equal(title.value, "Draft");
});

test("test_fillFields_jsdoc", () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/PortalFormFiller.js"),
    "utf8"
  );
  assert.deepEqual(findJsDocViolationsInSource(src, "PortalFormFiller.js"), []);
});
