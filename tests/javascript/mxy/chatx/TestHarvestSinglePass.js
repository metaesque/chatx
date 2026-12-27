import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { GeminiChatHarvester } from "../../../../lib/javascript/mxy/chatx/GeminiChatHarvester.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { HarvestSinglePass } from "../../../../lib/javascript/mxy/chatx/HarvestSinglePass.js";
import { HodoBridgeClient } from "../../../../lib/javascript/mxy/chatx/HodoBridgeClient.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";

function makeNode(tag, attrs = {}, text = "") {
  const map = { ...attrs };
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    className: String(attrs.class || ""),
    _text: text,
    children: [],
    parentElement: null,
    get childNodes() { return this.children; },
    get textContent() { return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(" ").trim(); },
    set textContent(v) { this._text = String(v || ""); },
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    },
    contains(other) {
      for (let c = other; c; c = c.parentElement) if (c === this) return true;
      return false;
    },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(map, k) ? String(map[k]) : null; },
    matches(sel) {
      return String(sel).split(",").map((s) => s.trim()).some((s) => {
        if (s.startsWith(".")) return this.className.split(/\s+/).includes(s.slice(1));
        if (s.startsWith("[href")) return Boolean(this.getAttribute("href"));
        return this.tagName === s.replace(/\[.*\]/, "").toUpperCase();
      });
    },
    closest(sel) { for (let c = this; c; c = c.parentElement) if (c.matches(sel)) return c; return null; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    cloneNode(deep = false) {
      const copy = makeNode(this.tagName, map, this._text);
      if (deep) for (const c of this.children) copy.appendChild(c.cloneNode(true));
      return copy;
    },
  };
  return node;
}

function makeChatDoc(chatId, sidebarTitle, turnSpecs = []) {
  const doc = makeNode("document");
  doc.title = "Google Gemini";
  const link = doc.appendChild(makeNode("a", { href: `/app/${chatId}` }, sidebarTitle));
  const scroller = doc.appendChild(makeNode("infinite-scroller"));
  scroller.scrollTop = 0;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 600;
  for (const spec of turnSpecs) {
    const u = scroller.appendChild(makeNode("user-query", { "data-message-id": `u-${spec.id}` }, spec.prompt));
    const r = scroller.appendChild(makeNode("model-response", { "data-message-id": `m-${spec.id}` }, spec.response));
    r.appendChild(makeNode("message-actions", {}, "Copy"));
    if (spec.expandedThought) {
      const mt = r.appendChild(makeNode("model-thoughts", { class: "thoughts-container" }));
      mt.appendChild(makeNode("div", { class: "thoughts-content" }, spec.expandedThought));
    }
    void u;
  }
  doc._sidebarLink = link;
  return doc;
}

test("test_resolveTurnPaceMs_defaults", () => {
  assert.equal(HarvestSinglePass.DEFAULT_TURN_PACE_MS, 1200);
  assert.equal(HarvestSinglePass.resolveTurnPaceMs({ stepDelayMs: 140, expandDelayMs: 90 }, { includeThoughts: true }), 1200);
  assert.equal(HarvestSinglePass.resolveTurnPaceMs({ stepDelayMs: 140, expandDelayMs: 90 }, {}), 0);
  assert.equal(HarvestSinglePass.resolveTurnPaceMs({ stepDelayMs: 0, expandDelayMs: 0 }, { includeThoughts: true }), 0);
  assert.equal(HarvestSinglePass.resolveTurnPaceMs({ stepDelayMs: 0, expandDelayMs: 0 }, { singlePass: true }), 1200);
  assert.equal(HarvestSinglePass.resolveTurnPaceMs({ stepDelayMs: 140 }, { turnPaceMs: 450 }), 450);
});

test("test_run_singlePassPaceAndSkip", async () => {
  const doc = makeChatDoc("chat1pass", "Initial Title", [
    { id: 1, prompt: "Prompt 1", response: "Answer 1", expandedThought: "Already expanded reasoning 1" },
    { id: 2, prompt: "Prompt 2", response: "Answer 2", expandedThought: "Already expanded reasoning 2" },
    { id: 3, prompt: "Prompt 3", response: "Answer 3", expandedThought: "Already expanded reasoning 3" },
  ]);
  const sleeps = [];
  const savedPayloads = [];
  let extractCalls = 0;
  let fakeNow = 10000;
  const bridge = {
    async archiveChat(payload, opts) {
      savedPayloads.push({ payload, opts });
      return { ok: true, data: { archived_turns: [1, 2, 3], shorthand: "@chat:chat1pass" } };
    },
  };
  const harvester = new GeminiChatHarvester({
    doc,
    win: { location: { href: "https://gemini.google.com/app/chat1pass", pathname: "/app/chat1pass" } },
    bridge,
    sleepFn: async (ms) => { sleeps.push(ms); fakeNow += ms; },
  });
  harvester.extractThinkingPayload = async () => {
    extractCalls += 1;
    return { thinking_markdown: "clicked", thought_duration_sec: 1, step_headings: [] };
  };

  assert.equal(GemxConfig.BRIDGE.ARCHIVE_CHAT_TIMEOUT_MS, 90000);
  assert.equal(GeminiChatHarvester.DEFAULT_ARCHIVE_SAVE_TIMEOUT_MS, 90000);
  assert.equal(harvester.archiveSaveTimeoutMs, 90000);

  const res = await harvester.harvestFullChat({ includeThoughts: true, nowFn: () => fakeNow });
  assert.equal(res.ok, true);
  assert.equal(res.turnCount, 3);
  assert.equal(extractCalls, 0);
  assert.deepEqual(sleeps, [1200, 1200]);
  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].opts.timeoutMs, 90000);
  assert.equal(savedPayloads[0].payload.turns[0].thinking_markdown, "Already expanded reasoning 1");
  assert.equal(savedPayloads[0].payload.force_title, undefined);
});

test("test_resolveTitleSync_sidebarRename", async () => {
  const doc = makeChatDoc("chatren", "Old Sidebar Name", [
    { id: 1, prompt: "P1", response: "R1" },
  ]);
  const payloads = [];
  const bridge = {
    async archiveChat(payload, opts) {
      payloads.push({ payload, opts });
      return { ok: true, data: { archived_turns: [1] } };
    },
  };
  const harvester = new GeminiChatHarvester({
    doc,
    win: { location: { href: "https://gemini.google.com/app/chatren", pathname: "/app/chatren" } },
    bridge,
    stepDelayMs: 0,
    expandDelayMs: 0,
    prependWaitMs: 0,
  });

  const first = await harvester.harvestFullChat({});
  assert.equal(first.ok, true);
  assert.equal(first.title, "Old Sidebar Name");
  assert.equal(payloads[0].payload.force_title, undefined);

  doc._sidebarLink.textContent = "chatx: Sprint CHELAX-DOM-HARV";
  const second = await harvester.harvestFullChat({});
  assert.equal(second.ok, true);
  assert.equal(second.title, "chatx: Sprint CHELAX-DOM-HARV");
  assert.equal(second.forceTitle, true);
  assert.equal(second.sidebarRenamed, true);
  assert.equal(payloads[1].payload.force_title, true);
  assert.equal(payloads[1].payload.canonical_title, "chatx: Sprint CHELAX-DOM-HARV");

  doc._sidebarLink.textContent = "chatx: Sprint RENAMED-2";
  const direct = await HarvestSinglePass.syncSidebarRename(harvester);
  assert.equal(direct.ok, true);
  assert.equal(direct.renamed, true);
  assert.equal(payloads[2].payload.force_title, true);
  assert.equal(payloads[2].payload.canonical_title, "chatx: Sprint RENAMED-2");
});

test("test_archiveChat_timeout90s", async () => {
  const seen = [];
  const client = new HodoBridgeClient({
    runtimeMessenger: async (msg) => {
      seen.push(msg);
      return { ok: true, status: 200, data: { ok: true } };
    },
  });
  const res = await client.archiveChat({ chat_id: "c90", turns: [] });
  assert.equal(res.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].route, "/archive-chat");
  assert.equal(seen[0].timeoutMs, 90000);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/HarvestSinglePass.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "HarvestSinglePass.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(srcText, "HarvestSinglePass.js")[violKey], []);
});
