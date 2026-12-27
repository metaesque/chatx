import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PromptPicklistController } from "../../../../lib/javascript/mxy/chatx/PromptPicklistController.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

function makeNode(tag = "div", id = "") {
  const listeners = {};
  const attrs = {};
  return {
    tagName: String(tag).toUpperCase(),
    id,
    type: "",
    className: "",
    textContent: "",
    innerHTML: "",
    value: "",
    placeholder: "",
    disabled: false,
    parentNode: null,
    children: [],
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    appendChild(ch) {
      ch.parentNode = this;
      this.children.push(ch);
      return ch;
    },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    dispatch(type, ev = {}) {
      for (const fn of listeners[type] || []) fn({ target: this, ...ev });
    },
    click() { this.dispatch("click"); },
  };
}

test("test_filterTemplates", () => {
  const rows = [
    { slug: "sprint_plan", title: "Sprint Plan", summary: "Turn-0 planner" },
    { slug: "alpha_triage", title: "Incident Triage", summary: "Track B debugging" },
    { slug: "hcip_gate", title: "HCIP Gate", summary: "C5 prompts" },
  ];
  assert.equal(PromptPicklistController.filterTemplates(rows, "").length, 3);
  const bySlug = PromptPicklistController.filterTemplates(rows, "triage track");
  assert.deepEqual(bySlug.map((r) => r.slug), ["alpha_triage"]);
  const byTitle = PromptPicklistController.filterTemplates(rows, "HCIP");
  assert.deepEqual(byTitle.map((r) => r.slug), ["hcip_gate"]);
});

test("test_fetchCatalog_relay", async () => {
  const calls = [];
  const ctrl = new PromptPicklistController({
    runtimeMessenger: async (msg) => {
      calls.push(msg);
      return {
        ok: true,
        data: {
          ok: true,
          count: 2,
          templates: [
            { slug: "alpha", title: "Alpha", summary: "First" },
            { slug: "beta", title: "Beta", summary: "Second" },
          ],
        },
      };
    },
  });

  const res = await ctrl.fetchCatalog();
  assert.equal(res.ok, true);
  assert.equal(res.count, 2);
  assert.equal(calls[0].route, "/prompts-catalog");
  assert.equal(calls[0].method, "GET");
  assert.equal(ctrl.templates.length, 2);
});

test("test_fetchCatalog_http", async () => {
  const urls = [];
  const payload = {
    ok: true,
    count: 1,
    templates: [{ slug: "gamma", title: "Gamma", body: "# Gamma\nBody" }],
  };
  const ctrl = new PromptPicklistController({
    baseUrl: "http://127.0.0.1:8766",
    fetchFn: async (url) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        async json() { return payload; },
        async text() { return JSON.stringify(payload); },
      };
    },
  });

  const bodyRes = await ctrl.fetchTemplateBody("gamma");
  assert.equal(bodyRes.ok, true);
  assert.equal(bodyRes.body, "# Gamma\nBody");
  assert.match(urls[0], /\/prompts-catalog\?slug=gamma&include_body=1$/);
});

test("test_insertPromptBySlug_injector", async () => {
  const staged = [];
  const notices = [];
  const ctrl = new PromptPicklistController({
    templates: [{ slug: "sprint_plan", title: "Sprint Plan", summary: "Planner" }],
    fetchCatalogFn: async () => ({
      ok: true,
      templates: [{ slug: "sprint_plan", body: "[HIGH]\nDraft template body" }],
    }),
    injector: {
      async stageRetryPromptInComposer(text, opts) {
        staged.push({ text, opts });
        return { ok: true };
      },
    },
    onNotify: (msg, isErr) => notices.push({ msg, isErr: Boolean(isErr) }),
  });

  const res = await ctrl.insertPromptBySlug("sprint_plan");
  assert.equal(res.ok, true);
  assert.equal(res.inserted, true);
  assert.equal(res.sent, false);
  assert.equal(res.method, "injector");
  assert.equal(staged.length, 1);
  assert.equal(staged[0].text, "[HIGH]\nDraft template body");
  assert.equal(notices[0].isErr, false);
  assert.match(notices[0].msg, /unsent/);
});

test("test_insertPromptBySlug_fallback", async () => {
  const editor = makeNode("div");
  editor.className = "ql-editor";
  editor.childNodes = [];
  editor.dispatchEvent = () => true;
  const doc = {
    createElement: (tag) => makeNode(tag),
    querySelector: (sel) => (sel.includes("ql-editor") ? editor : null),
  };
  const ctrl = new PromptPicklistController({
    doc,
    templates: [{ slug: "quick_note", title: "Quick", body: "Line one\nLine two" }],
  });

  const res = await ctrl.insertPromptBySlug("quick_note");
  assert.equal(res.ok, true);
  assert.equal(res.inserted, true);
  assert.equal(res.sent, false);
  assert.equal(res.method, "composer_dom");
  assert.equal(editor.children.length > 0 || editor.textContent.includes("Line one"), true);
});

test("test_renderDrawer_search", async () => {
  const doc = makeNode("document");
  doc.createElement = (tag) => makeNode(tag);
  const shadow = makeNode("shadow");
  const titleEl = makeNode("div");
  const bodyEl = makeNode("div");
  const staged = [];

  const ctrl = new PromptPicklistController({
    doc,
    shadowRoot: shadow,
    fetchCatalogFn: async (route) => {
      if (route.includes("slug=alpha_triage")) {
        return { ok: true, templates: [{ slug: "alpha_triage", body: "Triage body" }] };
      }
      return {
        ok: true,
        templates: [
          { slug: "alpha_triage", title: "Alpha Triage", summary: "Debug guide" },
          { slug: "beta_review", title: "Beta Review", summary: "Code review" },
        ],
      };
    },
    injector: {
      async stageRetryPromptInComposer(text) {
        staged.push(text);
        return { ok: true };
      },
    },
  });

  const els = ctrl.renderDrawer(titleEl, bodyEl);
  assert.equal(titleEl.textContent, "Insert Named Prompt");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(els.listEl.children.length, 2);

  els.search.value = "triage";
  els.search.dispatch("input");
  assert.equal(els.listEl.children.length, 1);
  assert.equal(els.listEl.children[0].getAttribute("data-prompt-slug"), "alpha_triage");

  const insertBtn = els.listEl.children[0].children[1];
  insertBtn.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(staged, ["Triage body"]);
});

test("test_flow_jsdoc", () => {
  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/PromptPicklistController.js"
  );
  const src = fs.readFileSync(srcPath, "utf8");
  assert.equal(src.includes("\x60"), false);
  assert.deepEqual(findJsDocViolationsInSource(src, "PromptPicklistController.js"), []);
});
