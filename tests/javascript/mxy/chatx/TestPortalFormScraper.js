import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PortalFormScraper } from "../../../../lib/javascript/mxy/chatx/PortalFormScraper.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

function mkEl(spec = {}) {
  const attrs = { ...(spec.attrs || {}) };
  if (spec.id && attrs.id === undefined) attrs.id = spec.id;
  if (spec.name && attrs.name === undefined) attrs.name = spec.name;
  if (spec.type && attrs.type === undefined) attrs.type = spec.type;
  if (spec.maxLength !== undefined && attrs.maxlength === undefined) {
    attrs.maxlength = String(spec.maxLength);
  }
  const el = {
    tagName: String(spec.tagName || "INPUT").toUpperCase(),
    id: spec.id || "",
    name: spec.name || "",
    type: spec.type || "",
    value: spec.value ?? "",
    checked: Boolean(spec.checked),
    disabled: Boolean(spec.disabled),
    hidden: Boolean(spec.hidden),
    required: Boolean(spec.required),
    placeholder: spec.placeholder || "",
    textContent: spec.textContent || "",
    isContentEditable: Boolean(spec.isContentEditable),
    options: spec.options || null,
    parentElement: spec.parentElement || null,
    previousElementSibling: spec.previousElementSibling || null,
    getAttribute: (k) => (attrs[k] !== undefined ? String(attrs[k]) : null),
    closest: (sel) => {
      if (spec.closestMap && spec.closestMap[sel]) return spec.closestMap[sel];
      if (sel === '[data-wmc-form-assist="1"]') {
        for (let cur = el; cur; cur = cur.parentElement) {
          if (cur.getAttribute?.("data-wmc-form-assist") === "1") return cur;
        }
      }
      return null;
    },
    getBoundingClientRect: () =>
      spec.rect || { width: 180, height: 32, top: 10, left: 10 },
  };
  return el;
}

function mkDoc(controls, { byId = {}, labelByFor = {}, url = "https://portal.example.ca/apply", title = "Grant Portal" } = {}) {
  return {
    title,
    location: { href: url },
    querySelectorAll: () => controls,
    getElementById: (id) => byId[id] || null,
    querySelector: (sel) => {
      const m = sel.match(/^label\[for="([^"]+)"\]$/);
      return m ? labelByFor[m[1]] || null : null;
    },
  };
}

test("test_isSensitiveKey", () => {
  for (const bad of [
    "user_password",
    "credit_card_number",
    "cvv",
    "mfa_code",
    "totp",
    "__VIEWSTATE",
    "csrf_token",
    "RequestVerificationToken",
  ]) {
    assert.equal(PortalFormScraper.isSensitiveKey(bad), true, `Expected sensitive: ${bad}`);
  }
  for (const ok of ["applicant_name", "project_summary", "province", "grant_budget"]) {
    assert.equal(PortalFormScraper.isSensitiveKey(ok), false, `False positive: ${ok}`);
  }
});

test("test_extractBudgets", () => {
  const ta = mkEl({ tagName: "TEXTAREA", maxLength: 500 });
  assert.deepEqual(
    PortalFormScraper.extractBudgets(ta, "Project Summary", "Up to 80 words"),
    { max_chars: 500, max_words: 80 }
  );

  const plain = mkEl({ tagName: "TEXTAREA" });
  assert.deepEqual(
    PortalFormScraper.extractBudgets(plain, "Bio (0/1,200 characters)", "200-word limit"),
    { max_chars: 1200, max_words: 200 }
  );
});

test("test_resolveLabel", () => {
  const doc = mkDoc([], {
    byId: { lbl_org: { textContent: "Legal Organization" }, hint_org: { textContent: "Max 120 chars" } },
    labelByFor: { city_in: { textContent: "Municipality" } },
  });
  const ariaEl = mkEl({ id: "org", attrs: { "aria-labelledby": "lbl_org", "aria-describedby": "hint_org" } });
  assert.deepEqual(PortalFormScraper.resolveLabel(ariaEl, doc), {
    label: "Legal Organization",
    hint: "Max 120 chars",
  });

  const forEl = mkEl({ id: "city_in" });
  assert.equal(PortalFormScraper.resolveLabel(forEl, doc).label, "Municipality");

  const headingEl = mkEl({
    name: "notes",
    previousElementSibling: { tagName: "H3", textContent: "Additional Notes" },
  });
  assert.equal(PortalFormScraper.resolveLabel(headingEl, doc).label, "Additional Notes");
});

test("test_buildSelector", () => {
  assert.deepEqual(PortalFormScraper.buildSelector(mkEl({ id: "applicant_name" }), 0), {
    field_id: "applicant_name",
    selector: "#applicant_name",
  });
  assert.deepEqual(
    PortalFormScraper.buildSelector(mkEl({ tagName: "INPUT", type: "radio", name: "tier", value: "gold" }), 1),
    { field_id: "tier_gold", selector: 'input[name="tier"][value="gold"]' }
  );
  assert.deepEqual(
    PortalFormScraper.buildSelector(mkEl({ tagName: "DIV", attrs: { role: "combobox", "aria-label": "Province" } }), 2),
    { field_id: "combobox_province", selector: '[role="combobox"][aria-label="Province"]' }
  );
});

test("test_scrapeDocument", () => {
  const assistHost = mkEl({ tagName: "DIV", attrs: { "data-wmc-form-assist": "1" } });
  const controls = [
    mkEl({ id: "org_name", tagName: "INPUT", type: "text", value: "Acme Ag-Energy", maxLength: 120, required: true }),
    mkEl({ id: "summary", tagName: "TEXTAREA", attrs: { "aria-describedby": "sum_hint" }, value: "" }),
    mkEl({
      id: "province",
      tagName: "SELECT",
      value: "AB",
      options: [{ value: "AB", textContent: "Alberta" }, { value: "BC", textContent: "British Columbia" }],
    }),
    mkEl({ tagName: "DIV", attrs: { role: "combobox", "aria-label": "Sector" }, textContent: "Agriculture" }),
    mkEl({ id: "pwd_in", tagName: "INPUT", type: "password", value: "secret" }),
    mkEl({ id: "__VIEWSTATE", tagName: "INPUT", type: "hidden", value: "tok" }),
    mkEl({ id: "card_cvv", tagName: "INPUT", type: "text", value: "123" }),
    mkEl({ id: "submit_btn", tagName: "INPUT", type: "submit", value: "Submit" }),
    mkEl({ id: "hidden_box", tagName: "INPUT", type: "text", rect: { width: 0, height: 0 } }),
    mkEl({ id: "drawer_in", tagName: "INPUT", type: "text", parentElement: assistHost }),
  ];
  const doc = mkDoc(controls, {
    byId: { sum_hint: { textContent: "Max 250 words" } },
    labelByFor: { org_name: { textContent: "Organization" }, summary: { textContent: "Summary" } },
  });

  const res = PortalFormScraper.scrapeDocument(doc);
  assert.equal(res.ok, true);
  assert.equal(res.total_fields, 4);
  assert.equal(res.skipped_sensitive, 3);
  assert.equal(res.skipped_hidden, 1);
  assert.deepEqual(
    res.fields.map((f) => f.field_id),
    ["org_name", "summary", "province", "combobox_sector"]
  );
  assert.equal(res.fields[0].max_chars, 120);
  assert.equal(res.fields[1].max_words, 250);
  assert.equal(res.fields[2].options.length, 2);
  assert.equal(res.fields[3].copy_only, true);
});

test("test_getInjectedScraperFn_zeroClosure", () => {
  const fn = PortalFormScraper.getInjectedScraperFn();
  const rehydrated = new Function(`return (${fn.toString()});`)();
  const controls = [
    mkEl({ id: "grant_title", tagName: "INPUT", type: "text", value: "HCIP", maxLength: 80 }),
    mkEl({ id: "otp_code", tagName: "INPUT", type: "text", value: "999999" }),
    mkEl({ tagName: "DIV", attrs: { role: "listbox", "aria-label": "Region" } }),
  ];
  const doc = mkDoc(controls, {
    labelByFor: { grant_title: { textContent: "Grant Title" } },
  });
  const res = rehydrated({ maxFields: 20 }, doc);
  assert.equal(res.ok, true);
  assert.equal(res.total_fields, 2);
  assert.equal(res.skipped_sensitive, 1);
  assert.equal(res.fields[0].max_chars, 80);
  assert.equal(res.fields[1].copy_only, true);
});

test("test_scrapeDocument_jsdoc", () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/PortalFormScraper.js"),
    "utf8"
  );
  assert.deepEqual(findJsDocViolationsInSource(src, "PortalFormScraper.js"), []);
});
