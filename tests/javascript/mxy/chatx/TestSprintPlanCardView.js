import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";
import { SprintPlanCardView } from "../../../../lib/javascript/mxy/chatx/SprintPlanCardView.js";

function makeNode(tag = "div") {
  const listeners = {};
  const node = {
    tagName: tag.toUpperCase(), id: "", type: "", className: "", textContent: "",
    title: "", disabled: false, style: {}, attrs: {}, children: [],
    parentNode: null, nextSibling: null, firstChild: null,
    set innerHTML(v) { this._html = v; if (v === "") { this.children = []; this.firstChild = null; } },
    get innerHTML() { return this._html || ""; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    async clickAsync() { for (const fn of listeners.click || []) await fn(); },
    _relink() {
      this.firstChild = this.children[0] || null;
      for (let i = 0; i < this.children.length; i++) {
        this.children[i].parentNode = this;
        this.children[i].nextSibling = this.children[i + 1] || null;
      }
    },
    appendChild(ch) { this.children.push(ch); this._relink(); return ch; },
    insertBefore(ch, ref) {
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx === -1) this.children.push(ch);
      else this.children.splice(idx, 0, ch);
      this._relink();
      return ch;
    },
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode._relink();
      }
    },
    querySelector(sel) {
      const mAttr = sel.match(/^\[([a-zA-Z0-9_-]+)="(.+)"\]$/);
      for (const ch of this.children) {
        if (mAttr && ch.attrs[mAttr[1]] === mAttr[2]) return ch;
        const nested = ch.querySelector ? ch.querySelector(sel) : null;
        if (nested) return nested;
      }
      return null;
    },
  };
  return node;
}

function makeRenderer(overrides = {}) {
  return {
    doc: { createElement: (t) => makeNode(t) },
    sprintController: new SprintController({ sessionStore: null }),
    injector: null,
    bridge: null,
    runtimeMessenger: null,
    windowBoundsCtrl: null,
    _launchingBlockIds: new Set(),
    _cardLaunchGuards: new Map(),
    onNotify: () => {},
    onDecorateBlocks: () => {},
    syncHudState: () => {},
    ...overrides,
  };
}

test("test_parseBlockSprintSpec_seedAndManifest", () => {
  const seedRaw = `[SPRINT]\n${JSON.stringify({
    sprint_id: "SEED-1", title: "Seed One", target_projects: ["chatx"], prompt: "Inspect gemx.",
  })}\n[/SPRINT]`;
  const seedBlock = { blockId: "b-seed", rawText: seedRaw, ...GemxConfig.inspectCapturePayload(seedRaw) };
  const parsedSeed = SprintPlanCardView.parseBlockSprintSpec(seedBlock);
  assert.equal(parsedSeed.ok, true);
  assert.equal(parsedSeed.kind, "seed");
  assert.equal(SprintPlanCardView.formatCaptureChannelSummary(seedBlock), "Mode B [SPRINT] · Stage-0 seed");

  const manRaw = `[SPRINT]\n${JSON.stringify({
    sprint_id: "MAN-1", title: "Manifest One", target_projects: ["chatx"],
    batches: [{ id: "B1", title: "One", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }],
  })}\n[/SPRINT]`;
  const manBlock = { blockId: "b-man", rawText: manRaw, ...GemxConfig.inspectCapturePayload(manRaw) };
  const parsedMan = SprintPlanCardView.parseBlockSprintSpec(manBlock);
  assert.equal(parsedMan.ok, true);
  assert.equal(parsedMan.kind, "manifest");
  assert.equal(SprintPlanCardView.formatCaptureChannelSummary(manBlock), "Mode B [SPRINT] · 1 batch(es)");

  const mixedRes = SprintPlanCardView.parseBlockSprintSpec({
    channels: ["SPRINT", "FILE"], sprintPayloads: ["{}"],
  });
  assert.equal(mixedRes.ok, false);
});

test("test_buildCardLaunchPackFiles_leanPaths", () => {
  const workspaceFiles = [
    { rel_path: "AGENTS.md" },
    { rel_path: "config/prompts/profiles/gemini_web.md" },
    { rel_path: "WORKSPACE_INTERFACE.md" },
    { rel_path: "WORKSPACE_INVENTORY.md" },
    { rel_path: "chatx/docs/AGENTS.md" },
    { rel_path: "chatx/docs/INTERFACE.md" },
    { rel_path: "chatx/docs/INVENTORY.md" },
    { rel_path: "chatx/lib/javascript/mxy/chatx/Existing.js" },
  ];
  const manifest = {
    sprint_id: "PACK-1", title: "Pack One", target_projects: ["chatx", "config"],
    batches: [{ id: "B1", title: "B1", gear: "MED", expected_files: ["chatx/lib/javascript/mxy/chatx/Existing.js", "chatx/lib/javascript/mxy/chatx/NewFile.js"], prompt: "Go" }],
  };
  const files = SprintPlanCardView.buildCardLaunchPackFiles({ kind: "manifest", manifest, workspaceFiles });
  assert.equal(files.includes("AGENTS.md"), true);
  assert.equal(files.includes("chatx/docs/INTERFACE.md"), true);
  assert.equal(files.includes("chatx/lib/javascript/mxy/chatx/Existing.js"), true);
  assert.equal(files.includes("chatx/lib/javascript/mxy/chatx/NewFile.js"), false);
  assert.equal(files.includes("config/docs/INTERFACE.md"), false);
});

test("test_renderSprintPlanCard_attrsAndLaunch", async () => {
  const handoffs = [];
  const bridge = {
    async listWorkspaceFiles() { return { ok: true, data: { files: [{ rel_path: "AGENTS.md" }] } }; },
    async packFiles(opts) { return { ok: true, data: { file_specs: [{ name: opts.packName, content: "# pack" }] } }; },
    async getStatus() { return { ok: true, data: {} }; },
    async sprintLedger() { return { ok: false, status: 404 }; },
  };
  const runtimeMessenger = async (msg) => {
    handoffs.push(msg);
    return { ok: true, sent: true, tabId: 404 };
  };
  const renderer = makeRenderer({ bridge, runtimeMessenger });

  const manRaw = `[SPRINT]\n${JSON.stringify({
    sprint_id: "CARD-1", title: "Card Plan", target_projects: ["chatx"],
    batches: [{ id: "B1", title: "First", gear: "MED", expected_files: ["gemx/a.js"], prompt: "Go" }],
  })}\n[/SPRINT]`;
  const block = { blockId: "t1-card", turnNumber: 1, rawText: manRaw, ...GemxConfig.inspectCapturePayload(manRaw) };
  const scope = makeNode("div");
  const bar = makeNode("div");
  scope.appendChild(bar);

  const card = SprintPlanCardView.renderSprintPlanCard(renderer, block, bar, scope);
  assert.ok(card);
  assert.equal(card.getAttribute("data-gemx-injected"), "1");
  assert.equal(card.getAttribute("data-gemx-sprint"), "t1-card");
  assert.ok(card.querySelector('[data-sprint-submeta="t1-card"]'));
  assert.ok(card.querySelector('[data-sprint-start="t1-card"]'));
  assert.ok(card.querySelector('[data-sprint-batch-row="B1"]'));

  const launchBtn = card.querySelector('[data-sprint-launch-new-tab="t1-card"]');
  assert.ok(launchBtn);
  await launchBtn.clickAsync();
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0].type, GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF);

  const supCard = SprintPlanCardView.renderSprintPlanCard(renderer, { ...block, superseded: true }, bar, scope);
  assert.ok(supCard.querySelector('[data-sprint-superseded="t1-card"]'));
});

test("test_renderSprintUpdateBadge_statesAndJsDoc", () => {
  const renderer = makeRenderer();
  const scope = makeNode("div");
  const bar = makeNode("div");
  scope.appendChild(bar);

  const updRaw = `[SPRINT_UPDATE]\n${JSON.stringify({
    op: "append_manual_actions",
    reason: "Reload extension",
    append_manual_actions: [{ title: "Reload ChelaX", command: "", note: "Refresh tabs" }],
  })}\n[/SPRINT_UPDATE]`;
  const block = {
    blockId: "t2-upd",
    sprintUpdateStatus: "applied",
    rawText: updRaw,
    ...GemxConfig.inspectCapturePayload(updRaw),
  };
  const badge = SprintPlanCardView.renderSprintUpdateBadge(renderer, block, bar, scope);
  assert.ok(badge);
  assert.equal(badge.getAttribute("data-gemx-sprint-update"), "t2-upd");
  assert.equal(badge.getAttribute("data-sprint-update-state"), "applied");
  assert.ok(badge.children[0].textContent.includes("+1 manual action(s)"));

  const rejBadge = SprintPlanCardView.renderSprintUpdateBadge(
    renderer,
    { ...block, sprintUpdateStatus: "rejected", sprintUpdateError: "quota cap" },
    bar,
    scope
  );
  assert.equal(rejBadge.getAttribute("data-sprint-update-state"), "rejected");
  assert.ok(rejBadge.children[0].textContent.includes("quota cap"));

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintPlanCardView.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintPlanCardView.js"),
    []
  );
});
