import test from "node:test";
import assert from "node:assert/strict";
import { ChatAliasHelper } from "../../../../lib/javascript/mxy/chatx/ChatAliasHelper.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { HodoBridgeClient } from "../../../../lib/javascript/mxy/chatx/HodoBridgeClient.js";
import { SeedHudRenderer } from "../../../../lib/javascript/mxy/chatx/SeedHudRenderer.js";

function createMiniDom() {
  class MiniEl {
    constructor(tag) {
      this.tagName = String(tag || "DIV").toUpperCase();
      this.id = "";
      this.className = "";
      this.textContent = "";
      this.value = "";
      this.title = "";
      this.type = "";
      this.checked = false;
      this.disabled = false;
      this.placeholder = "";
      this.style = {};
      this.parentNode = null;
      this.children = [];
      this.listeners = new Map();
      this._innerHTML = "";
      const self = this;
      this.classList = {
        add(...tokens) {
          const cur = new Set(self.className.split(/\s+/).filter(Boolean));
          tokens.forEach((t) => cur.add(t));
          self.className = Array.from(cur).join(" ");
        },
        remove(...tokens) {
          const cur = new Set(self.className.split(/\s+/).filter(Boolean));
          tokens.forEach((t) => cur.delete(t));
          self.className = Array.from(cur).join(" ");
        },
        toggle(tok, force) {
          const cur = new Set(self.className.split(/\s+/).filter(Boolean));
          const shouldHave = force !== undefined ? Boolean(force) : !cur.has(tok);
          if (shouldHave) cur.add(tok);
          else cur.delete(tok);
          self.className = Array.from(cur).join(" ");
        },
        contains(tok) {
          return self.className.split(/\s+/).filter(Boolean).includes(tok);
        },
      };
    }
    set innerHTML(val) {
      this._innerHTML = String(val || "");
      if (this._innerHTML === "") this.children = [];
    }
    get innerHTML() {
      return this._innerHTML;
    }
    appendChild(ch) {
      ch.parentNode = this;
      this.children.push(ch);
      return ch;
    }
    insertBefore(ch, ref) {
      ch.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, ch);
      else this.children.push(ch);
      return ch;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async trigger(type) {
      for (const fn of this.listeners.get(type) || []) {
        await fn({ target: this });
      }
    }
  }
  return {
    createElement: (tag) => new MiniEl(tag),
  };
}

function makePresetCatalog() {
  return {
    projects: ["hcip", "hays", "tasks", "chatx"],
    tiers: ["baseline", "dev", "comprehensive", "rfq"],
    presets: [
      {
        id: "hcip:baseline",
        project: "hcip",
        tier: "baseline",
        category: "project",
        label: "hcip — Baseline",
        resolved_files: ["AGENTS.md", "hcip/docs/AGENTS.md"],
        skipped_optional: [],
        estimated_tokens: 18500,
      },
      {
        id: "hcip:dev",
        project: "hcip",
        tier: "dev",
        category: "project",
        label: "hcip — Dev",
        resolved_files: ["AGENTS.md", "@bundle:hcip"],
        skipped_optional: ["hcip/data/hcip_cpa_v11.json"],
        estimated_tokens: 92000,
      },
      {
        id: "hcip:comprehensive",
        project: "hcip",
        tier: "comprehensive",
        category: "project",
        label: "hcip — Comprehensive",
        resolved_files: ["AGENTS.md", "@bundle_all:hcip"],
        skipped_optional: [],
        estimated_tokens: 210000,
      },
      {
        id: "hcip:rfq",
        project: "hcip",
        tier: "rfq",
        category: "project",
        label: "hcip — RFQ",
        resolved_files: ["AGENTS.md", "hcip/data/mail/rfq_config.json"],
        skipped_optional: [],
        estimated_tokens: 64000,
      },
      {
        id: "hays75:rfq",
        project: "hays",
        tier: "rfq",
        category: "project",
        label: "hays75 — RFQ",
        resolved_files: ["AGENTS.md", "hays/data/mail/rfq_config.json"],
        skipped_optional: [],
        estimated_tokens: 38000,
      },
      {
        id: "todo:dev",
        project: "tasks",
        tier: "dev",
        category: "project",
        label: "todo — Dev",
        resolved_files: ["AGENTS.md", "@bundle:tasks"],
        skipped_optional: [],
        estimated_tokens: 55000,
      },
      {
        id: "gemx:comprehensive",
        project: "chatx",
        tier: "comprehensive",
        category: "project",
        label: "gemx — Comprehensive",
        resolved_files: ["AGENTS.md", "@bundle_all:chatx"],
        skipped_optional: [],
        estimated_tokens: 88000,
      },
      {
        id: "audiox_cross_meeting_rollup",
        project: "audio",
        tier: "comprehensive",
        category: "workflow",
        label: "AudioX Cross-Meeting Rollup",
        resolved_files: ["AGENTS.md", "hcip/data/audio/hcip_meetings_bundle.md"],
        skipped_optional: [],
        estimated_tokens: 140000,
      },
      {
        id: "hcip_red_team_audit",
        project: "hcip",
        tier: "comprehensive",
        category: "workflow",
        label: "HCIP Red-Team Audit",
        resolved_files: ["AGENTS.md", "@bundle_all:hcip"],
        skipped_optional: [],
        estimated_tokens: 195000,
      },
    ],
  };
}

test("test_seedPreset_bridgeProvenanceAndRfq", async () => {
  const seen = [];
  const bridge = new HodoBridgeClient({
    sessionId: "gemx:404",
    tabId: 404,
    chatScope: "/app/c-404",
    runtimeMessenger: async (msg) => {
      seen.push(msg);
      return { ok: true, status: 200, data: { ok: true } };
    },
  });

  await bridge.getPromptRegistry({ profile: "gemini_web", projects: ["core", "chatx"] });
  await bridge.getPresets({ project: "hcip", tier: "rfq" });
  await bridge.seedPreset({
    project: "hcip",
    tier: "rfq",
    steeringNote: "Audit BOM rows.",
    includeAuditSuffix: false,
  });

  assert.equal(seen.length, 3);
  assert.equal(seen[0].route, "/prompt-registry?profile=gemini_web&projects=core%2Cchatx");
  assert.equal(seen[1].route, "/presets?project=hcip&tier=rfq");
  assert.equal(seen[2].route, "/seed-preset");
  assert.equal(seen[2].method, "POST");
  assert.equal(seen[2].body.project, "hcip");
  assert.equal(seen[2].body.tier, "rfq");
  assert.equal(seen[2].body.include_audit_suffix, false);
  assert.equal(seen[2].body.steering_note, "Audit BOM rows.");
  assert.equal(seen[2].body.session_id, "gemx:404");
  assert.equal(seen[2].body.tab_id, 404);
});

test("test_renderSeedDrawer_rfqTierAndLaunch", async () => {
  const doc = createMiniDom();
  const relayed = [];
  const seedCalls = [];
  const mockBridge = {
    async getPresets() {
      return { ok: true, data: makePresetCatalog() };
    },
    async seedPreset(opts) {
      seedCalls.push(opts);
      const proj = opts.project || "audio";
      return {
        ok: true,
        data: {
          preset: { id: opts.presetId, project: proj, tier: opts.tier || "comprehensive", label: opts.presetId },
          gear: "HIGH",
          prompt: "[HIGH]\n\nSeeded preset.",
          resolved_files: ["AGENTS.md"],
          file_specs: [{ name: "seed_pack.txt", rel_path: "tasks/data/.packs/seed_pack.txt", content: "# ok\n" }],
        },
      };
    },
  };

  const renderer = new SeedHudRenderer({
    doc,
    storage: null,
    bridge: mockBridge,
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, sent: true };
    },
  });

  const rail = doc.createElement("div");
  const tocBtn = rail.appendChild(doc.createElement("button"));
  const seedBtn = renderer.mountRailButton(rail, tocBtn);
  assert.equal(seedBtn.textContent, GemxConfig.UI_LABELS.RAIL_SEED);
  assert.equal(rail.children[0], seedBtn);

  await renderer.refreshPresets(true);
  assert.deepEqual(renderer.getAvailableTiersForProject("hcip"), ["baseline", "dev", "comprehensive", "rfq"]);
  assert.deepEqual(renderer.getAvailableTiersForProject("hays"), ["rfq"]);
  assert.deepEqual(renderer.getAvailableTiersForProject("tasks"), ["dev"]);
  assert.equal(renderer.getSelectedPreset().id, "hcip:dev");
  assert.match(renderer.formatPreflightSummary(), /2 input\(s\) · ~92\.0k tok · GREEN · 1 optional skipped/);

  const titleEl = doc.createElement("strong");
  const bodyEl = doc.createElement("div");
  renderer.selectedTier = "rfq";
  renderer.renderSeedDrawer(titleEl, bodyEl);
  assert.equal(titleEl.textContent, GemxConfig.UI_LABELS.DRAWER_SEED_TITLE);
  assert.equal(renderer.getSelectedPreset().id, "hcip:rfq");

  const pickerRow = bodyEl.children[0].children[1];
  const projSelect = pickerRow.children[0];
  projSelect.value = "hays";
  await projSelect.trigger("change");
  assert.equal(renderer.selectedTier, "rfq");
  assert.equal(renderer.getSelectedPreset().id, "hays75:rfq");

  const rfqLaunch = await renderer.launchSelectedPreset();
  assert.equal(rfqLaunch.ok, true);
  assert.equal(seedCalls[0].presetId, "hays75:rfq");
  assert.equal(seedCalls[0].project, "hays");
  assert.equal(seedCalls[0].tier, "rfq");

  const pickerRowAfterHays = bodyEl.children[0].children[1];
  const projSelect2 = pickerRowAfterHays.children[0];
  projSelect2.value = "tasks";
  await projSelect2.trigger("change");
  assert.equal(renderer.selectedTier, "dev");
  assert.equal(renderer.getSelectedPreset().id, "todo:dev");

  renderer.modeKind = "workflow";
  renderer.selectedWorkflowId = "audiox_cross_meeting_rollup";
  renderer.autoSend = true;
  renderer.startSprintDiscovery = true;
  renderer.steeringNote = "Check transformer lead times.";
  renderer.renderSeedDrawer(titleEl, bodyEl);

  const launchRes = await renderer.launchSelectedPreset();
  assert.equal(launchRes.ok, true);
  assert.equal(seedCalls.length, 2);
  assert.equal(seedCalls[1].presetId, "audiox_cross_meeting_rollup");
  assert.equal(seedCalls[1].steeringNote, "Check transformer lead times.");
  assert.equal(relayed.length, 2);
  assert.equal(relayed[1].type, GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW);
  assert.equal(relayed[1].startSprintDiscovery, true);
  assert.equal(relayed[1].seedDiscoveryState.seedManifest.target_projects[0], "audio");
});

test("test_loadPersistentState_reloadAndDirtyGuard", async () => {
  const doc = createMiniDom();
  const storeObj = {};
  const mockStorage = {
    get(keys, cb) {
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (k in storeObj) out[k] = JSON.parse(JSON.stringify(storeObj[k]));
      }
      cb?.(out);
      return Promise.resolve(out);
    },
    set(patch, cb) {
      Object.assign(storeObj, JSON.parse(JSON.stringify(patch)));
      cb?.();
      return Promise.resolve();
    },
  };

  let releasePresets = null;
  const mockBridge = {
    async getPresets() {
      if (releasePresets) {
        await new Promise((r) => {
          releasePresets = r;
        });
      }
      return { ok: true, data: makePresetCatalog() };
    },
  };

  // 1. User configures all 5 persisted fields via UI events
  const r1 = new SeedHudRenderer({ doc, storage: mockStorage, bridge: mockBridge });
  await r1.refreshPresets(true);
  const titleEl = doc.createElement("strong");
  const bodyEl = doc.createElement("div");
  r1.renderSeedDrawer(titleEl, bodyEl);

  const projSel = bodyEl.children[0].children[1].children[0];
  projSel.value = "chatx";
  await projSel.trigger("change");

  const tierSel = bodyEl.children[0].children[1].children[1];
  tierSel.value = "comprehensive";
  await tierSel.trigger("change");

  const modeSel = bodyEl.children[0].children[0].children[0];
  modeSel.value = "workflow";
  await modeSel.trigger("change");

  const wfSel = bodyEl.children[0].children[1].children[0];
  wfSel.value = "hcip_red_team_audit";
  await wfSel.trigger("change");

  const noteArea = bodyEl.children[0].children[3];
  noteArea.value = "Persist this steering objective across reloads.";
  await noteArea.trigger("input");

  // 2. Simulate page reload: fresh SeedHudRenderer restores all 5 fields from chrome.storage.local
  const r2 = new SeedHudRenderer({ doc, storage: mockStorage, bridge: mockBridge });
  await r2.refreshPresets(true);
  assert.equal(r2.steeringNote, "Persist this steering objective across reloads.");
  assert.equal(r2.selectedProject, "chatx");
  assert.equal(r2.selectedTier, "comprehensive");
  assert.equal(r2.modeKind, "workflow");
  assert.equal(r2.selectedWorkflowId, "hcip_red_team_audit");

  // 3. Dirty-edit race guard: user types while refreshPresets is in-flight -> never clobbered
  releasePresets = true;
  const r3 = new SeedHudRenderer({ doc, storage: mockStorage, bridge: mockBridge });
  const body3 = doc.createElement("div");
  r3.renderSeedDrawer(titleEl, body3);
  const pendingRefresh = r3.refreshPresets(true);
  for (let i = 0; i < 5 && typeof releasePresets !== "function"; i++) {
    await Promise.resolve();
  }
  const liveNote = body3.children[0].children[3];
  liveNote.value = "Dirty in-flight edit must win.";
  await liveNote.trigger("input");
  if (typeof releasePresets === "function") releasePresets();
  await pendingRefresh;

  assert.equal(r3.steeringNote, "Dirty in-flight edit must win.");
});

test("test_formatPreflightSummary_offlineNotice", async () => {
  const doc = createMiniDom();
  const renderer = new SeedHudRenderer({ doc, storage: null, bridge: null });
  const summary = renderer.formatPreflightSummary(null);
  assert.equal(summary, "No preset loaded - verify gemclaw-serve is running.");
  assert.equal(summary.includes("\u2014"), false);
  assert.equal(summary.includes("\x60"), false);

  const refRes = await renderer.refreshPresets(true);
  assert.equal(refRes.ok, false);
  assert.match(refRes.error, /gemclaw-serve/);
});

test("test_launchSelectedPreset_rateLimitOverride", async () => {
  const doc = createMiniDom();
  const relayed = [];
  const mockBridge = {
    async getPresets() {
      return { ok: true, data: makePresetCatalog() };
    },
    async seedPreset(opts) {
      return {
        ok: true,
        data: {
          preset: { id: opts.presetId || "hcip:dev", project: "hcip", tier: "dev", label: "hcip - Dev" },
          gear: "HIGH",
          prompt: "[HIGH]\nSeed preset.",
          resolved_files: ["AGENTS.md"],
          file_specs: [{ name: "seed_pack.txt", content: "# ok\n" }],
        },
      };
    },
  };

  const renderer = new SeedHudRenderer({
    doc,
    storage: null,
    bridge: mockBridge,
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      if (msg.humanOverride === true && !msg.autonomous) {
        return { ok: true, sent: false, tabId: 801 };
      }
      return {
        ok: false,
        rateLimited: true,
        statusCode: "TAB_SPAWN_RATE_LIMITED",
        cooldownMs: 222_000,
        error: "TAB_SPAWN_RATE_LIMITED: Max 5 automated Gemini tabs per 10 min reached (retry in 3m 42s).",
      };
    },
  });

  await renderer.refreshPresets(true);
  const titleEl = doc.createElement("strong");
  const bodyEl = doc.createElement("div");
  renderer.renderSeedDrawer(titleEl, bodyEl);

  // 1. Autonomous call cannot bypass rate limit or expose override button
  const autoRes = await renderer.launchSelectedPreset({ autonomous: true, humanOverride: true });
  assert.equal(autoRes.ok, false);
  assert.equal(autoRes.rateLimited, true);
  assert.equal(autoRes.humanOverrideAvailable, false);
  assert.equal(relayed[0].autonomous, true);
  assert.equal(relayed[0].humanOverride, undefined);

  // 2. Human click in drawer hits TAB_SPAWN_RATE_LIMITED and renders 1-click 'Open Anyway (Override Limit)' button
  const actRowInitial = bodyEl.children[0].children[5];
  assert.equal(actRowInitial.children.length, 1);
  await actRowInitial.children[0].trigger("click");

  assert.equal(renderer.rateLimited, true);
  assert.equal(renderer.rateLimitCooldownMs, 222_000);
  const actRowLimited = bodyEl.children[0].children[5];
  assert.equal(actRowLimited.children.length, 2);
  const overrideBtn = actRowLimited.children[1];
  assert.equal(overrideBtn.id, "gxBtnSeedOverrideLimit");
  assert.equal(overrideBtn.textContent, "Open Anyway (Override Limit)");

  // 3. Clicking 'Open Anyway (Override Limit)' sends humanOverride: true, opens tab, and clears override button
  await overrideBtn.trigger("click");
  assert.equal(relayed.at(-1).humanOverride, true);
  assert.equal(renderer.rateLimited, false);
  assert.equal(renderer.pendingOverrideOpts, null);
  assert.equal(bodyEl.children[0].children[5].children.length, 1);
});

test("test_formatTierLabel_versionPersistAndLaunch", async () => {
  const doc = createMiniDom();
  assert.equal(SeedHudRenderer.formatTierLabel("version"), "Tier: Update Version");
  assert.equal(SeedHudRenderer.formatTierLabel("VERSION"), "Tier: Update Version");
  assert.equal(SeedHudRenderer.formatTierLabel("dev"), "Tier: dev");

  const offlineRenderer = new SeedHudRenderer({ doc, storage: null, bridge: null });
  assert.ok(offlineRenderer.tiers.includes("version"));
  assert.deepEqual(
    offlineRenderer.getAvailableTiersForProject("tasks"),
    ["baseline", "dev", "comprehensive", "version"]
  );

  const storeObj = {};
  const mockStorage = {
    get(keys, cb) {
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (k in storeObj) out[k] = JSON.parse(JSON.stringify(storeObj[k]));
      }
      cb?.(out);
      return Promise.resolve(out);
    },
    set(patch, cb) {
      Object.assign(storeObj, JSON.parse(JSON.stringify(patch)));
      cb?.();
      return Promise.resolve();
    },
  };

  const catalog = makePresetCatalog();
  catalog.tiers = ["baseline", "dev", "comprehensive", "rfq", "version"];
  catalog.presets.push({
    id: "tasks:version",
    project: "tasks",
    tier: "version",
    category: "project",
    label: "todo - Update Version (Manifest + CHANGELOG + Docs + Git Delta)",
    resolved_files: ["AGENTS.md", "tasks/project.json", "tasks/data/.packs/version_preflight_todo.md"],
    skipped_optional: ["todo/CHANGELOG.md"],
    estimated_tokens: 14200,
  });

  const seedCalls = [];
  const relayed = [];
  const mockBridge = {
    async getPresets() {
      return { ok: true, data: catalog };
    },
    async seedPreset(opts) {
      seedCalls.push(opts);
      return {
        ok: true,
        data: {
          preset: {
            id: opts.presetId,
            project: opts.project,
            tier: opts.tier,
            label: "todo - Update Version",
          },
          gear: "HIGH",
          prompt: "[HIGH]\n\n### SESSION ROLE & WORKFLOW: TODO UPDATE VERSION\n",
          resolved_files: ["AGENTS.md", "tasks/project.json", "tasks/data/.packs/version_preflight_todo.md"],
          file_specs: [{ name: "seed_tasks_version_pack.txt", content: "# preflight\n" }],
        },
      };
    },
  };

  const r1 = new SeedHudRenderer({
    doc,
    storage: mockStorage,
    bridge: mockBridge,
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, sent: false };
    },
  });
  await r1.refreshPresets(true);
  assert.deepEqual(r1.getAvailableTiersForProject("tasks"), ["dev", "version"]);

  const titleEl = doc.createElement("strong");
  const bodyEl = doc.createElement("div");
  r1.renderSeedDrawer(titleEl, bodyEl);

  const projSel = bodyEl.children[0].children[1].children[0];
  projSel.value = "tasks";
  await projSel.trigger("change");

  const tierSel = bodyEl.children[0].children[1].children[1];
  const optionLabels = tierSel.children.map((o) => [o.value, o.textContent]);
  assert.deepEqual(optionLabels, [
    ["dev", "Tier: dev"],
    ["version", "Tier: Update Version"],
  ]);

  tierSel.value = "version";
  await tierSel.trigger("change");
  assert.equal(r1.selectedTier, "version");
  assert.equal(r1.getSelectedPreset().id, "tasks:version");

  const r2 = new SeedHudRenderer({ doc, storage: mockStorage, bridge: mockBridge });
  await r2.refreshPresets(true);
  assert.equal(r2.selectedProject, "tasks");
  assert.equal(r2.selectedTier, "version");

  const launchRes = await r1.launchSelectedPreset();
  assert.equal(launchRes.ok, true);
  assert.equal(seedCalls.length, 1);
  assert.equal(seedCalls[0].presetId, "tasks:version");
  assert.equal(seedCalls[0].project, "tasks");
  assert.equal(seedCalls[0].tier, "version");
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].fileSpecs[0].name, "seed_tasks_version_pack.txt");
});

test("test_launchAuditSprints_oneClickQuickAction", async () => {
  const doc = createMiniDom();
  const catalog = makePresetCatalog();
  catalog.presets.push({
    id: "qs_sprint_audit",
    project: "qs",
    tier: "dev",
    category: "workflow",
    label: "Audit Sprints - Incremental Layer-2 Forensic Delta",
    resolved_files: [
      "AGENTS.md",
      "config/prompts/profiles/gemini_web.md",
      "qs/data/bundles/sprint_audit_delta_pack.txt",
    ],
    skipped_optional: [],
    estimated_tokens: 28400,
  });

  const seedCalls = [];
  const relayed = [];
  const notices = [];
  const mockBridge = {
    async getPresets() {
      return { ok: true, data: catalog };
    },
    async seedPreset(opts) {
      seedCalls.push(opts);
      return {
        ok: true,
        data: {
          preset: {
            id: "qs_sprint_audit",
            project: "qs",
            tier: "dev",
            category: "workflow",
            label: "Audit Sprints - Incremental Layer-2 Forensic Delta",
          },
          gear: "HIGH",
          prompt: "[HIGH]\n\n# Sprint Engine Forensic Audit & Incremental Layer-2 Reducer\n",
          resolved_files: [
            "AGENTS.md",
            "qs/data/bundles/sprint_audit_delta_pack.txt",
          ],
          file_specs: [
            {
              name: "seed_qs_sprint_audit_pack.txt",
              rel_path: "tasks/data/.packs/seed_qs_sprint_audit_pack.txt",
              content: "# delta pack\n",
            },
          ],
        },
      };
    },
  };

  const renderer = new SeedHudRenderer({
    doc,
    storage: null,
    bridge: mockBridge,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true, sent: true };
    },
  });

  await renderer.refreshPresets(true);
  renderer.autoSend = true;
  renderer.steeringNote = "Prioritize 422 quarantine prevention.";
  const titleEl = doc.createElement("strong");
  const bodyEl = doc.createElement("div");
  renderer.renderSeedDrawer(titleEl, bodyEl);

  const quickRow = bodyEl.children[0].children[6];
  assert.ok(quickRow);
  const auditBtn = quickRow.children[0];
  assert.equal(auditBtn.id, "gxBtnSeedAuditSprints");
  assert.equal(auditBtn.textContent, "Audit Sprints");

  await auditBtn.trigger("click");

  assert.equal(renderer.modeKind, "workflow");
  assert.equal(renderer.selectedWorkflowId, "qs_sprint_audit");
  assert.equal(seedCalls.length, 1);
  assert.equal(seedCalls[0].presetId, "qs_sprint_audit");
  assert.equal(seedCalls[0].project, undefined);
  assert.equal(seedCalls[0].tier, undefined);
  assert.equal(seedCalls[0].steeringNote, "Prioritize 422 quarantine prevention.");

  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].type, GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW);
  assert.equal(relayed[0].gear, "HIGH");
  assert.equal(relayed[0].shouldSend, true);
  assert.equal(relayed[0].fileSpecs[0].name, "seed_qs_sprint_audit_pack.txt");
  assert.ok(notices.some((n) => !n.isErr && n.msg.includes("Audit Sprints")));
});

test("test_launchSelectedPreset_kvAutoArm", async () => {
  const doc = createMiniDom();
  const relayed = [], kvCalls = [], staged = [], storeObj = {};
  const mockStorage = {
    async get(k) { return { [k]: storeObj[k] }; },
    async set(o) { Object.assign(storeObj, o); },
  };
  const mockBridge = {
    async getPresets() { return { ok: true, data: makePresetCatalog() }; },
    async seedPreset(opts) {
      return {
        ok: true,
        data: {
          preset: { id: opts.presetId || "hcip:dev", project: "hcip", tier: "dev", label: "hcip - Dev", alias: "mc" },
          gear: "HIGH",
          prompt: "[HIGH]\nSeed preset.",
          resolved_files: ["AGENTS.md"],
          file_specs: [{ name: "seed_pack.txt", content: "# ok\n" }],
        },
      };
    },
  };

  const newTabRenderer = new SeedHudRenderer({
    doc,
    storage: mockStorage,
    bridge: mockBridge,
    runtimeMessenger: async (msg) => { relayed.push(msg); return { ok: true, sent: false, tabId: 505 }; },
  });
  await newTabRenderer.refreshPresets(true);
  const resNew = await newTabRenderer.launchSelectedPreset({ target: "new" });
  assert.deepEqual([resNew.ok, relayed[0].autoArmKvGuard, relayed[0].presetId, relayed[0].alias], [true, true, "hcip:dev", "mc"]);
  const pendingAlias = await ChatAliasHelper.consumePendingAliasBind(mockStorage, { tabId: 505, peekOnly: true });
  assert.deepEqual([pendingAlias?.alias, pendingAlias?.tabId, pendingAlias?.presetId], ["mc", 505, "hcip:dev"]);

  const curRenderer = new SeedHudRenderer({
    doc,
    storage: null,
    bridge: mockBridge,
    kvGuardHelper: { async setEnabled(val, persist) { kvCalls.push({ val, persist }); } },
    injector: { async stageSpecsInComposer(specs, prompt) { staged.push({ specs, prompt }); } },
  });
  await curRenderer.refreshPresets(true);
  const resCur = await curRenderer.launchSelectedPreset({ target: "current", shouldSend: false });
  assert.deepEqual([resCur.ok, kvCalls, staged.length], [true, [{ val: true, persist: false }], 1]);
});
