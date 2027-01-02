/**
 * 3-Tier Quick-Seed HUD & Drawer Renderer for gemx (v1.11.0).
 */

import { ChatAliasHelper } from "./ChatAliasHelper.js";
import { GemxConfig } from "./GemxConfig.js";
import { AttachCardController } from "./AttachCardController.js";

/** Renders the 3-tier Quick-Seed launcher drawer and dispatches /seed-preset workflows. */
export class SeedHudRenderer {
  static OVERRIDE_LIMIT_LABEL = AttachCardController.OVERRIDE_LIMIT_LABEL || "Open Anyway (Override Limit)";
  static AUDIT_SPRINTS_PRESET_ID = "qs_sprint_audit";
  static AUDIT_SPRINTS_LABEL = "Audit Sprints";

  /** Initializes Quick-Seed state, storage persistence, DOM factory, and bridge bindings. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.bridge = opts.bridge || null;
    this.injector = opts.injector || null;
    this.runtimeMessenger = opts.runtimeMessenger || null;
    this.storage = opts.storage !== undefined ? opts.storage : globalThis.chrome?.storage?.local || null;
    this.compactionGuard = opts.compactionGuard || null;
    this.kvGuardHelper = opts.kvGuardHelper || null;
    this.onAutoArmKvGuard = typeof opts.onAutoArmKvGuard === "function" ? opts.onAutoArmKvGuard : null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : () => {};

    this.presets = [];
    this.projects = [];
    this.tiers = ["baseline", "dev", "comprehensive", "rfq", "version"];
    this.modeKind = "project";
    this.selectedProject = "hcip";
    this.selectedTier = "dev";
    this.selectedWorkflowId = "";
    this.targetTab = "new";
    this.gearOverride = "AUTO";
    this.autoSend = false;
    this.includeAuditSuffix = true;
    this.startSprintDiscovery = false;
    this.steeringNote = "";
    this.loading = false;
    this.launching = false;
    this.lastError = "";
    this.rateLimited = false;
    this.rateLimitCooldownMs = 0;
    this.pendingOverrideOpts = null;
    this.btnRailSeed = null;
    this._dirtyFields = new Set();
    this._hydratedStorage = false;
    this._loadPromise = this.loadPersistentState();
  }

  /** Returns Shadow-DOM CSS rules for the 3-tier Quick-Seed drawer controls. */
  static getStyles() {
    return [
      ".gx-seed-wrap { display:flex; flex-direction:column; gap:8px; font-size:11.5px; color:#e2e8f0; }",
      ".gx-seed-grid { display:grid; grid-template-columns:1fr 1fr; gap:6px; align-items:center; }",
      ".gx-seed-row { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }",
      ".gx-seed-note { width:100%; min-height:46px; background:#0f172a; color:#f8fafc; border:1px solid #334155; border-radius:5px; padding:5px 7px; font-size:11px; resize:vertical; }",
      ".gx-seed-badge { padding:4px 8px; border-radius:5px; background:#0f172a; border:1px solid #334155; font-size:11px; color:#93c5fd; }",
      ".gx-seed-badge.err { color:#fca5a5; border-color:#991b1b; }",
    ].join("\n");
  }

  /** Mounts the canonical Seed button onto the GemX top-right HUD rail. */
  mountRailButton(railEl, beforeEl = null, onToggle = null) {
    if (!this.doc || typeof this.doc.createElement !== "function" || !railEl) return null;
    if (this.btnRailSeed && this.btnRailSeed.parentNode === railEl) return this.btnRailSeed;

    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.className = "gx-btn";
    btn.id = "gxBtnSeed";
    btn.textContent = GemxConfig.UI_LABELS.RAIL_SEED;
    btn.title = "Toggle 3-Tier Quick-Seed Launcher";
    if (typeof onToggle === "function") {
      btn.addEventListener("click", () => onToggle("seed"));
    }
    if (beforeEl && beforeEl.parentNode === railEl && typeof railEl.insertBefore === "function") {
      railEl.insertBefore(btn, beforeEl);
    } else if (typeof railEl.appendChild === "function") {
      railEl.appendChild(btn);
    }
    this.btnRailSeed = btn;
    return btn;
  }

  /** Synchronizes active highlight state on the Seed HUD rail button. */
  syncRailState(drawerMode = null) {
    if (this.btnRailSeed && this.btnRailSeed.classList) {
      this.btnRailSeed.classList.toggle("active", drawerMode === "seed");
    }
  }

  static STORAGE_KEY_QUICK_SEED = "wmcGemxQuickSeed_v1";

  _storageKey() {
    return GemxConfig.STORAGE_KEY_QUICK_SEED || SeedHudRenderer.STORAGE_KEY_QUICK_SEED;
  }

  /** Loads persisted Quick-Seed selections and steeringNote from chrome.storage.local. */
  async loadPersistentState() {
    if (!this.storage || typeof this.storage.get !== "function") {
      this._hydratedStorage = true;
      return this._snapshotPersistedFields();
    }
    const key = this._storageKey();
    const raw = await new Promise((resolve) => {
      let settled = false;
      const done = (val) => { if (!settled) { settled = true; resolve(val || {}); } };
      try {
        const maybe = this.storage.get([key], (items) => done(items));
        if (maybe && typeof maybe.then === "function") maybe.then(done).catch(() => done({}));
      } catch (_) {
        done({});
      }
    });
    const saved = raw?.[key];
    if (saved && typeof saved === "object") {
      if (typeof saved.modeKind === "string" && (saved.modeKind === "project" || saved.modeKind === "workflow") && !this._dirtyFields.has("modeKind")) {
        this.modeKind = saved.modeKind;
      }
      if (typeof saved.selectedProject === "string" && saved.selectedProject.trim() && !this._dirtyFields.has("selectedProject")) {
        this.selectedProject = saved.selectedProject.trim();
      }
      if (typeof saved.selectedTier === "string" && saved.selectedTier.trim() && !this._dirtyFields.has("selectedTier")) {
        this.selectedTier = saved.selectedTier.trim();
      }
      if (typeof saved.selectedWorkflowId === "string" && !this._dirtyFields.has("selectedWorkflowId")) {
        this.selectedWorkflowId = saved.selectedWorkflowId.trim();
      }
      if (typeof saved.steeringNote === "string" && !this._dirtyFields.has("steeringNote")) {
        this.steeringNote = saved.steeringNote;
      }
    }
    this._hydratedStorage = true;
    return this._snapshotPersistedFields();
  }

  /** Persists Quick-Seed selections and steeringNote into chrome.storage.local. */
  async savePersistentState() {
    const snap = this._snapshotPersistedFields();
    if (!this.storage || typeof this.storage.set !== "function") return snap;
    const key = this._storageKey();
    await new Promise((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      try {
        const maybe = this.storage.set({ [key]: snap }, () => done());
        if (maybe && typeof maybe.then === "function") maybe.then(done).catch(done);
      } catch (_) {
        done();
      }
    });
    return snap;
  }

  _snapshotPersistedFields() {
    return {
      steeringNote: String(this.steeringNote || ""),
      selectedProject: String(this.selectedProject || ""),
      selectedTier: String(this.selectedTier || ""),
      modeKind: this.modeKind === "workflow" ? "workflow" : "project",
      selectedWorkflowId: String(this.selectedWorkflowId || ""),
    };
  }

  _markDirtyAndPersist(...fields) {
    for (const f of fields) if (f) this._dirtyFields.add(f);
    void this.savePersistentState();
  }

  /** Fetches available project and workflow presets (including rfq tier) from GET /presets. */
  async refreshPresets(force = false) {
    if (!this._hydratedStorage && this._loadPromise) {
      await this._loadPromise.catch(() => {});
    }
    if (!this.bridge || typeof this.bridge.getPresets !== "function") {
      this.lastError = "gemclaw bridge unavailable - run make gemclaw-serve.";
      return { ok: false, error: this.lastError };
    }
    if (this.presets.length > 0 && !force) return { ok: true, presets: this.presets };
    this.loading = true;
    this.lastError = "";
    try {
      const res = await this.bridge.getPresets();
      if (!res || !res.ok || !res.data || !Array.isArray(res.data.presets)) {
        this.lastError = (res && res.error) || "Failed to load /presets.";
        return { ok: false, error: this.lastError };
      }
      this.presets = res.data.presets;
      this.projects = Array.isArray(res.data.projects) ? res.data.projects : [];
      if (Array.isArray(res.data.tiers) && res.data.tiers.length > 0) this.tiers = res.data.tiers;
      if (!this._dirtyFields.has("selectedProject") && this.projects.length > 0 && !this.projects.includes(this.selectedProject)) {
        this.selectedProject = this.projects[0];
      }
      const availTiers = this.getAvailableTiersForProject(this.selectedProject);
      if (!this._dirtyFields.has("selectedTier") && availTiers.length > 0 && !availTiers.includes(this.selectedTier)) {
        this.selectedTier = availTiers.includes("dev") ? "dev" : availTiers[0];
      }
      const workflows = this.presets.filter((p) => p && p.category === "workflow");
      if (
        !this._dirtyFields.has("selectedWorkflowId") &&
        workflows.length > 0 &&
        (!this.selectedWorkflowId || !workflows.some((w) => w.id === this.selectedWorkflowId))
      ) {
        this.selectedWorkflowId = workflows[0].id;
      }
      return { ok: true, presets: this.presets };
    } finally {
      this.loading = false;
    }
  }

  /** Formats a Quick-Seed tier slug into its selector option label. */
  static formatTierLabel(tier = "") {
    const clean = String(tier || "").trim();
    if (clean.toLowerCase() === "version") return "Tier: Update Version";
    return "Tier: " + clean;
  }

  /** Returns ordered Quick-Seed tiers supported by project (filtering rfq to RFQ campaigns). */
  getAvailableTiersForProject(project = this.selectedProject) {
    const proj = String(project || "").trim();
    const projectTiers = new Set(
      (Array.isArray(this.presets) ? this.presets : [])
        .filter((p) => p && p.category === "project" && p.project === proj && p.tier)
        .map((p) => p.tier)
    );
    if (projectTiers.size > 0) {
      const ordered = this.tiers.filter((t) => projectTiers.has(t));
      for (const extra of projectTiers) {
        if (!ordered.includes(extra)) ordered.push(extra);
      }
      return ordered;
    }
    return this.tiers.filter((t) => t !== "rfq" || proj === "hcip" || proj === "hays");
  }

  /** Returns the active preset descriptor matching current project/tier or workflow selection. */
  getSelectedPreset() {
    if (!Array.isArray(this.presets) || this.presets.length === 0) return null;
    if (this.modeKind === "workflow") {
      return (
        this.presets.find((p) => p && p.id === this.selectedWorkflowId) ||
        this.presets.find((p) => p && p.category === "workflow") ||
        this.presets[0]
      );
    }
    const targetId = this.selectedProject + ":" + this.selectedTier;
    return (
      this.presets.find((p) => p && p.id === targetId) ||
      this.presets.find((p) => p && p.project === this.selectedProject) ||
      this.presets[0]
    );
  }

  /** Formats a concise file-count and KV token preflight summary string for preset. */
  formatPreflightSummary(preset = this.getSelectedPreset()) {
    if (!preset) return "No preset loaded - verify gemclaw-serve is running.";
    const filesCnt = Array.isArray(preset.resolved_files) ? preset.resolved_files.length : 0;
    const skippedCnt = Array.isArray(preset.skipped_optional) ? preset.skipped_optional.length : 0;
    const estTok = Number(preset.estimated_tokens) || 0;
    const band = GemxConfig.classifyContextBand(estTok, false);
    const tokLbl = GemxConfig.formatCompactTokens(estTok);
    const skipSuffix = skippedCnt > 0 ? " · " + skippedCnt + " optional skipped" : "";
    return filesCnt + " input(s) · ~" + tokLbl + " tok · " + band + skipSuffix;
  }

  _buildRelayPayload(data, effTarget, effSend, effGear, wantDisc, humanOverride = false, isAuto = false) {
    const presetAlias = String((data.preset && data.preset.alias) || "").trim();
    const msg = {
      type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW,
      target: effTarget,
      gear: effGear,
      shouldSend: effSend,
      fileSpecs: data.file_specs,
      prompt: data.prompt || "",
      chainCount: 0,
      autoArmKvGuard: true,
      presetId: (data.preset && data.preset.id) || "",
      ...(presetAlias ? { alias: presetAlias } : {}),
      ...(isAuto ? { autonomous: true } : {}),
      ...(humanOverride && !isAuto ? { humanOverride: true } : {}),
    };
    if (wantDisc) {
      msg.startSprintDiscovery = true;
      msg.seedDiscoveryState = AttachCardController.buildDiscoverySeedState(
        {
          files: data.resolved_files || [],
          sprint_seed: {
            title: (data.preset && data.preset.label) || "Quick-Seed Sprint Discovery",
            target_projects: data.preset && data.preset.project ? [data.preset.project] : ["tasks"],
            gear: effGear,
          },
        },
        data.prompt || "",
        effGear
      );
    }
    return msg;
  }

  async _enableCurrentTabKvGuard(reason = "quick_seed") {
    if (this.onAutoArmKvGuard) {
      await this.onAutoArmKvGuard(reason);
      return true;
    }
    if (this.kvGuardHelper && typeof this.kvGuardHelper.setEnabled === "function") {
      await this.kvGuardHelper.setEnabled(true, false);
      return true;
    }
    const guard = this.compactionGuard;
    if (guard && typeof guard.setKvGuardEnabled === "function") {
      await guard.setKvGuardEnabled(true, false);
      return true;
    }
    if (guard && typeof guard.setEnabled === "function") {
      await guard.setEnabled(true, false);
      return true;
    }
    if (guard?.storageHelper && typeof guard.storageHelper.setEnabled === "function") {
      await guard.storageHelper.setEnabled(true, false);
      return true;
    }
    return false;
  }

  async _armPresetAliasIfNeeded(alias, presetId, relayRes) {
    const cleanAlias = String(alias || "").trim();
    const tabId = relayRes?.tabId ?? relayRes?.targetTabId ?? relayRes?.tab?.id ?? null;
    if (!cleanAlias || tabId === null || tabId === undefined) return null;
    const armed = await ChatAliasHelper.armPendingAliasBind(this.storage, {
      tabId,
      alias: cleanAlias,
      presetId: String(presetId || "").trim(),
    });
    const mountedUrl = String(relayRes?.url || relayRes?.chatScope || "").trim();
    if (armed && mountedUrl) {
      await ChatAliasHelper.maybeBindMountedTab({
        tabId,
        url: mountedUrl,
        storage: this.storage,
        bridgeClient: this.bridge,
      });
    }
    return armed;
  }

  /** Packs the selected preset via POST /seed-preset and stages or launches the target chat. */
  async launchSelectedPreset(opts = {}) {
    if (this.launching) return { ok: false, error: "Quick-Seed launch already in progress." };
    if (!this.bridge || typeof this.bridge.seedPreset !== "function") {
      return { ok: false, error: "hodo bridge unavailable for /seed-preset." };
    }
    const isAuto = Boolean(opts.autonomous || opts.yolo || opts.autoAttach);
    const humanOverride = Boolean(opts.humanOverride === true && !isAuto);
    const hasExplicitPreset = Boolean(opts.presetId);
    const effProject =
      opts.project || (!hasExplicitPreset && this.modeKind === "project" ? this.selectedProject : undefined);
    const effTier =
      opts.tier || (!hasExplicitPreset && this.modeKind === "project" ? this.selectedTier : undefined);
    const preset = hasExplicitPreset
      ? (this.presets || []).find((p) => p && p.id === opts.presetId) || null
      : opts.project || opts.tier
      ? (this.presets || []).find((p) => p && p.id === `${effProject}:${effTier}`) || null
      : this.getSelectedPreset();
    const reqOpts = {
      presetId: opts.presetId || (preset ? preset.id : null),
      project: effProject,
      tier: effTier,
      gear: opts.gear || (this.gearOverride !== "AUTO" ? this.gearOverride : undefined),
      includeAuditSuffix: Boolean(this.includeAuditSuffix),
      steeringNote: opts.steeringNote !== undefined ? String(opts.steeringNote) : this.steeringNote,
    };

    this.launching = true;
    this.lastError = "";
    this.rateLimited = false;
    this.rateLimitCooldownMs = 0;
    this.pendingOverrideOpts = null;
    try {
      const seedRes = await this.bridge.seedPreset(reqOpts);
      if (!seedRes || !seedRes.ok || !seedRes.data || !Array.isArray(seedRes.data.file_specs)) {
        this.lastError = (seedRes && seedRes.error) || "POST /seed-preset failed.";
        this.onNotify(this.lastError, true);
        return { ok: false, error: this.lastError };
      }

      const data = seedRes.data;
      const effTarget = opts.target || this.targetTab || "new";
      const effSend = opts.shouldSend !== undefined ? Boolean(opts.shouldSend) : Boolean(this.autoSend);
      const effGear = String(data.gear || "HIGH").toUpperCase();
      const wantDisc = Boolean(effTarget === "new" && !hasExplicitPreset && this.startSprintDiscovery);

      if (effTarget === "current") {
        await this._enableCurrentTabKvGuard("quick_seed");
      }

      if (typeof this.runtimeMessenger === "function") {
        const msg = this._buildRelayPayload(data, effTarget, effSend, effGear, wantDisc, humanOverride, isAuto);
        const relayRes = await this.runtimeMessenger(msg);
        if (!relayRes || !relayRes.ok) {
          this.lastError = (relayRes && relayRes.error) || "Quick-Seed tab staging failed.";
          const isRateLim = Boolean(relayRes && (relayRes.statusCode === "TAB_SPAWN_RATE_LIMITED" || /TAB_SPAWN_RATE_LIMITED/.test(this.lastError)));
          if (isRateLim && !isAuto && !humanOverride) {
            this.rateLimited = true;
            this.rateLimitCooldownMs = Math.max(0, Number(relayRes?.cooldownMs) || 0);
            this.pendingOverrideOpts = { ...opts, target: effTarget, shouldSend: effSend, humanOverride: true };
          }
          this.onNotify(this.lastError, true);
          return {
            ok: false,
            error: this.lastError,
            ...(isRateLim ? { rateLimited: true, statusCode: "TAB_SPAWN_RATE_LIMITED", cooldownMs: this.rateLimitCooldownMs, humanOverrideAvailable: this.rateLimited } : {}),
            relayRes,
          };
        }
        const presetAlias = String(opts.alias || data.preset?.alias || preset?.alias || "").trim();
        if (effTarget !== "current" && presetAlias) {
          await this._armPresetAliasIfNeeded(presetAlias, data.preset?.id || preset?.id || "", relayRes);
        }
        const label = (data.preset && (data.preset.label || data.preset.id)) || "preset";
        this.onNotify("Seeded " + label + " (" + data.file_specs.length + " attachment(s)).", false);
        return { ok: true, target: effTarget, sent: Boolean(relayRes.sent), ...(humanOverride ? { humanOverride: true } : {}), data, relayRes };
      }

      if (effTarget === "current" && !effSend && this.injector) {
        await this.injector.stageSpecsInComposer(data.file_specs, data.prompt || "");
        this.onNotify("Staged Quick-Seed in current composer.", false);
        return { ok: true, target: "current", sent: false, data };
      }

      this.lastError = "Background runtime messenger unavailable for Quick-Seed.";
      return { ok: false, error: this.lastError };
    } finally {
      this.launching = false;
    }
  }

  /** Launches the 1-click Audit Sprints workflow backed by the <=120 KB delta bundle. */
  async launchAuditSprints(opts = {}) {
    this.modeKind = "workflow";
    this.selectedWorkflowId = SeedHudRenderer.AUDIT_SPRINTS_PRESET_ID;
    this._markDirtyAndPersist("modeKind", "selectedWorkflowId");
    return await this.launchSelectedPreset({
      ...opts,
      presetId: SeedHudRenderer.AUDIT_SPRINTS_PRESET_ID,
    });
  }

  _buildSelect(options, currentVal, onChange) {
    const sel = this.doc.createElement("select");
    sel.className = "gx-sel";
    for (const [val, text] of options) {
      const opt = this.doc.createElement("option");
      opt.value = val;
      opt.textContent = text;
      sel.appendChild(opt);
    }
    sel.value = currentVal;
    sel.addEventListener("change", () => onChange(sel.value));
    return sel;
  }

  _buildCheck(labelText, titleText, checked, onChange) {
    const lbl = this.doc.createElement("label");
    lbl.style.cssText = "display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-size:11px;";
    if (titleText) lbl.title = titleText;
    const chk = this.doc.createElement("input");
    chk.type = "checkbox";
    chk.checked = Boolean(checked);
    chk.addEventListener("change", () => onChange(Boolean(chk.checked)));
    const span = this.doc.createElement("span");
    span.textContent = labelText;
    lbl.appendChild(chk);
    lbl.appendChild(span);
    return lbl;
  }

  _appendSelectorRows(wrap, rerender) {
    const modeRow = this.doc.createElement("div");
    modeRow.className = "gx-seed-grid";
    modeRow.appendChild(
      this._buildSelect(
        [["project", "Mode: Project 3-Tier"], ["workflow", "Mode: Domain Workflow"]],
        this.modeKind,
        (v) => {
          this.modeKind = v;
          this._markDirtyAndPersist("modeKind");
          rerender();
        }
      )
    );
    modeRow.appendChild(
      this._buildSelect(
        [["new", "Target: New Tab"], ["current", "Target: Current Tab"]],
        this.targetTab,
        (v) => {
          this.targetTab = v;
          rerender();
        }
      )
    );
    wrap.appendChild(modeRow);

    const pickerRow = this.doc.createElement("div");
    pickerRow.className = "gx-seed-grid";
    if (this.modeKind === "workflow") {
      const wfOpts = this.presets
        .filter((p) => p && p.category === "workflow")
        .map((p) => [p.id, p.label || p.id]);
      pickerRow.appendChild(
        this._buildSelect(wfOpts.length > 0 ? wfOpts : [["", "No workflows"]], this.selectedWorkflowId, (v) => {
          this.selectedWorkflowId = v;
          this._markDirtyAndPersist("selectedWorkflowId");
          rerender();
        })
      );
    } else {
      const projOpts = (this.projects.length > 0 ? this.projects : ["hcip", "hays", "tasks", "chatx"]).map(
        (p) => [p, "Project: " + p]
      );
      pickerRow.appendChild(
        this._buildSelect(projOpts, this.selectedProject, (v) => {
          this.selectedProject = v;
          const nextTiers = this.getAvailableTiersForProject(v);
          if (nextTiers.length > 0 && !nextTiers.includes(this.selectedTier)) {
            this.selectedTier = nextTiers.includes("dev") ? "dev" : nextTiers[0];
          }
          this._markDirtyAndPersist("selectedProject", "selectedTier");
          rerender();
        })
      );
      const availTiers = this.getAvailableTiersForProject(this.selectedProject);
      if (!this._dirtyFields.has("selectedTier") && availTiers.length > 0 && !availTiers.includes(this.selectedTier)) {
        this.selectedTier = availTiers.includes("dev") ? "dev" : availTiers[0];
      }
      pickerRow.appendChild(
        this._buildSelect(
          availTiers.map((t) => [t, SeedHudRenderer.formatTierLabel(t)]),
          this.selectedTier,
          (v) => {
            this.selectedTier = v;
            this._markDirtyAndPersist("selectedTier");
            rerender();
          }
        )
      );
    }
    wrap.appendChild(pickerRow);
  }

  _appendOptionsAndLaunchRows(wrap, rerender) {
    const flagsRow = this.doc.createElement("div");
    flagsRow.className = "gx-seed-row";
    flagsRow.appendChild(
      this._buildSelect(
        [["AUTO", "Gear: Preset Default"], ["HIGH", "Gear: HIGH"], ["MED", "Gear: MED"], ["LOW", "Gear: LOW"]],
        this.gearOverride,
        (v) => { this.gearOverride = v; }
      )
    );
    flagsRow.appendChild(this._buildCheck("Auto-Send", "Submit Turn 1 automatically", this.autoSend, (v) => { this.autoSend = v; }));
    flagsRow.appendChild(this._buildCheck("Audit Check", "Append Turn-1 EOF readiness check", this.includeAuditSuffix, (v) => { this.includeAuditSuffix = v; }));
    flagsRow.appendChild(this._buildCheck("Zero-Touch Sprint", "Seed Stage-0 Sprint discovery", this.startSprintDiscovery, (v) => { this.startSprintDiscovery = v; }));
    wrap.appendChild(flagsRow);

    const noteArea = this.doc.createElement("textarea");
    noteArea.className = "gx-seed-note";
    noteArea.placeholder = "Optional steering note or sprint objective...";
    noteArea.value = this.steeringNote;
    noteArea.addEventListener("input", () => {
      this.steeringNote = noteArea.value || "";
      this._markDirtyAndPersist("steeringNote");
    });
    wrap.appendChild(noteArea);

    const badge = this.doc.createElement("div");
    badge.className = this.lastError ? "gx-seed-badge err" : "gx-seed-badge";
    badge.textContent = this.lastError || this.formatPreflightSummary();
    wrap.appendChild(badge);

    const actRow = this.doc.createElement("div");
    actRow.className = "gx-seed-row";
    const launchBtn = this.doc.createElement("button");
    launchBtn.type = "button";
    launchBtn.className = "gx-btn ok";
    launchBtn.disabled = this.launching || this.loading;
    launchBtn.textContent = this.launching ? "⏳ Seeding…" : GemxConfig.UI_LABELS.BTN_LAUNCH_QUICK_SEED;
    launchBtn.addEventListener("click", async () => {
      launchBtn.disabled = true;
      launchBtn.textContent = "⏳ Seeding…";
      await this.launchSelectedPreset();
      rerender();
    });
    actRow.appendChild(launchBtn);
    if (this.rateLimited && this.pendingOverrideOpts) {
      const overrideBtn = this.doc.createElement("button");
      overrideBtn.type = "button";
      overrideBtn.className = "gx-btn warn";
      overrideBtn.id = "gxBtnSeedOverrideLimit";
      overrideBtn.disabled = this.launching || this.loading;
      overrideBtn.textContent = SeedHudRenderer.OVERRIDE_LIMIT_LABEL;
      overrideBtn.addEventListener("click", async () => {
        overrideBtn.disabled = true;
        overrideBtn.textContent = "⏳ Opening…";
        await this.launchSelectedPreset({ ...this.pendingOverrideOpts, humanOverride: true });
        rerender();
      });
      actRow.appendChild(overrideBtn);
    }
    wrap.appendChild(actRow);
  }

  _appendQuickAuditRow(wrap, rerender) {
    const quickRow = this.doc.createElement("div");
    quickRow.className = "gx-seed-row";
    const auditBtn = this.doc.createElement("button");
    auditBtn.type = "button";
    auditBtn.className = "gx-btn";
    auditBtn.id = "gxBtnSeedAuditSprints";
    auditBtn.disabled = this.launching || this.loading;
    auditBtn.title = "1-click seed <=120 KB Layer-2 incremental sprint forensic delta bundle";
    auditBtn.textContent = this.launching ? "⏳ Auditing…" : SeedHudRenderer.AUDIT_SPRINTS_LABEL;
    auditBtn.addEventListener("click", async () => {
      auditBtn.disabled = true;
      auditBtn.textContent = "⏳ Auditing…";
      await this.launchAuditSprints();
      rerender();
    });
    quickRow.appendChild(auditBtn);
    wrap.appendChild(quickRow);
  }

  /** Renders the 3-Tier Quick-Seed Launcher controls into the GemX inspector drawer. */
  renderSeedDrawer(drawerTitleEl, drawerBodyEl) {
    if (drawerTitleEl) drawerTitleEl.textContent = GemxConfig.UI_LABELS.DRAWER_SEED_TITLE;
    if (!drawerBodyEl || !this.doc) return;
    drawerBodyEl.innerHTML = "";

    const rerender = () => this.renderSeedDrawer(drawerTitleEl, drawerBodyEl);
    if (!this._hydratedStorage && this._loadPromise && !this._pendingHydrateRerender) {
      this._pendingHydrateRerender = true;
      this._loadPromise.finally(() => {
        this._pendingHydrateRerender = false;
        if (this._dirtyFields.size === 0) rerender();
      });
    }
    if (this.presets.length === 0 && !this.loading && !this.lastError && !this._autoFetchedOnce) {
      this._autoFetchedOnce = true;
      this.refreshPresets(false).then(() => {
        if (!this._dirtyFields.has("steeringNote")) rerender();
      });
    }

    const wrap = this.doc.createElement("div");
    wrap.className = "gx-seed-wrap";
    this._appendSelectorRows(wrap, rerender);
    this._appendOptionsAndLaunchRows(wrap, rerender);
    this._appendQuickAuditRow(wrap, rerender);
    drawerBodyEl.appendChild(wrap);
  }
}
