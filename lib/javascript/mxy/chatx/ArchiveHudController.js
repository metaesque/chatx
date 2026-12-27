/*
 * GemX HUD controller for the persisted Archive: ON / PAUSED privacy toggle
 * in the Inspector Drawer header and 1-click / click-to-cancel Harvest button.
 */

import { GemxConfig } from "./GemxConfig.js";
import { GeminiChatHarvester } from "./GeminiChatHarvester.js";
import { TurnArchiveBadgeController } from "./TurnArchiveBadgeController.js";
import { TurnTelemetryTracker } from "./TurnTelemetryTracker.js";

/** Manages the Inspector Drawer Archive toggle, Top Rail Harvest button, and live hook. */
export class ArchiveHudController {
  /** Initializes HUD, shared telemetry tracker, harvester, badge controller, and storage bindings. */
  constructor(opts = {}) {
    this.doc = opts.doc || opts.hud?.doc || globalThis.document || null;
    this.win = opts.win || opts.hud?.win || globalThis.window || null;
    this.hud = opts.hud || null;
    this.bridge = opts.bridge || opts.hud?.bridge || null;
    this.storage = opts.storage !== undefined ? opts.storage : globalThis.chrome?.storage?.local || null;
    this.onNotify =
      typeof opts.onNotify === "function"
        ? opts.onNotify
        : (msg, isErr) => this.hud?.showNotice?.(msg, Boolean(isErr));
    this.telemetryTracker =
      opts.telemetryTracker ||
      this.hud?.sprintController?.telemetryTracker ||
      TurnTelemetryTracker.forContext({ doc: this.doc, win: this.win });
    this.badgeController =
      opts.badgeController ||
      new TurnArchiveBadgeController({
        doc: this.doc,
        onArchiveTurn: (turnNum) => this.archiveMissingTurn(turnNum),
        onNotify: this.onNotify,
      });
    const onTurnSaving = ({ chatId, turnIndex } = {}) => {
      this.badgeController.markSaving(chatId, turnIndex);
    };
    const onTurnArchived = ({ chatId, turnIndex, archivedTurns, savingTurns, data } = {}) => {
      this.badgeController.markArchived(
        chatId,
        turnIndex,
        data || { chat_id: chatId, archived_turns: archivedTurns, saving_turns: savingTurns }
      );
    };
    const onSelectorDrift = ({ chatId, drift, reason } = {}) => {
      this.badgeController.setDriftState(chatId, { drift, reason });
    };
    this.harvester =
      opts.harvester ||
      new GeminiChatHarvester({
        doc: this.doc,
        win: this.win,
        bridge: this.bridge,
        telemetryTracker: this.telemetryTracker,
        sleepFn: opts.sleepFn,
        archiveSaveTimeoutMs: opts.archiveSaveTimeoutMs,
        onTurnSaving,
        onTurnArchived,
        onSelectorDrift,
      });
    if (this.harvester && typeof this.harvester === "object") {
      if (!this.harvester.telemetryTracker) this.harvester.telemetryTracker = this.telemetryTracker;
      if (!this.harvester.onTurnSaving) this.harvester.onTurnSaving = onTurnSaving;
      if (!this.harvester.onTurnArchived) this.harvester.onTurnArchived = onTurnArchived;
      if (!this.harvester.onSelectorDrift) this.harvester.onSelectorDrift = onSelectorDrift;
    }
    this.archiveEnabled = Boolean(opts.defaultArchiveEnabled ?? GemxConfig.ARCHIVE.DEFAULT_ENABLED);
    this.harvester.setArchiveEnabled(this.archiveEnabled);
    this.harvesting = false;
    this.progressLabel = "";
    this.btnArchiveToggle = null;
    this.btnHarvestChat = null;
    this._stylesMounted = false;
    this._liveObservePending = false;
    this._harvestRunSeq = 0;
    this._activeCancelResolver = null;
    this.syncScope(this.win?.location?.pathname || "");
  }

  /** Returns Shadow-DOM CSS rules for the Archive toggle, Harvest button, turn badge, and drift pill. */
  static getStyles() {
    return [
      "#gxBtnArchiveToggle.gx-archive-on {",
      "  border-color: rgba(52, 211, 153, 0.55);",
      "  background: rgba(16, 185, 129, 0.16);",
      "  color: #6ee7b7;",
      "}",
      "#gxBtnArchiveToggle.gx-archive-paused {",
      "  border-color: rgba(248, 113, 113, 0.55);",
      "  background: rgba(239, 68, 68, 0.16);",
      "  color: #fca5a5;",
      "}",
      "#gxBtnHarvestChat.gx-harvest-active {",
      "  border-color: rgba(248, 113, 113, 0.65);",
      "  background: rgba(239, 68, 68, 0.18);",
      "  color: #fca5a5;",
      "  cursor: pointer;",
      "}",
      "#gxTurnLbl.gx-turn-archived { color: #34d399; }",
      "#gxTurnLbl.gx-turn-saving { color: #fbbf24; }",
      "#gxTurnLbl.gx-turn-missing { color: #f87171; cursor: pointer; }",
      TurnArchiveBadgeController.getStyles(),
    ].join("\n");
  }

  /** Formats the single-word Archive pill label for the Inspector Drawer header toggle. */
  static formatToggleLabel(_enabled = false) {
    return "Archive";
  }

  /** Formats the Top Rail label string for the 1-click / click-to-stop Harvest button. */
  static formatHarvestLabel(harvesting = false, current = 0, total = 0, statusText = "") {
    if (!harvesting) return GemxConfig.ARCHIVE.LABEL_HARVEST_IDLE;
    const custom = String(statusText || "").trim();
    if (custom) return `\u23F9 ${custom}`;
    if (current > 0 && total > 0) return `\u23F9 Stop Harvest (T#${current}/${total})`;
    if (current > 0) return `\u23F9 Stop Harvest (T#${current})`;
    return "\u23F9 Stop Harvest";
  }

  /** Mounts Archive toggle into #gxDrawerHdrBar (if present), drift pill, and Harvest button onto railEl. */
  mountRailControls(railEl = null, beforeEl = null, drawerHdrEl = null, drawerBeforeEl = null) {
    const targetRail = railEl || this.hud?.els?.rail || this.hud?.railEl || null;
    if (!this.doc || typeof this.doc.createElement !== "function" || !targetRail) return null;

    const shadow = this.hud?.shadow || null;
    if (shadow && typeof shadow.appendChild === "function" && !this._stylesMounted) {
      const styleEl = this.doc.createElement("style");
      styleEl.textContent = ArchiveHudController.getStyles();
      shadow.appendChild(styleEl);
      this._stylesMounted = true;
    }

    const resolvedDrawerHdr =
      drawerHdrEl ||
      this.hud?.els?.drawerHdrBar ||
      (typeof shadow?.getElementById === "function" ? shadow.getElementById("gxDrawerHdrBar") : null);
    const toggleHost = resolvedDrawerHdr || targetRail;
    const toggleAnchor = resolvedDrawerHdr
      ? drawerBeforeEl ||
        this.hud?.els?.btnRefreshBridge ||
        (typeof shadow?.getElementById === "function" ? shadow.getElementById("gxBtnRefreshBridge") : null)
      : beforeEl || this.hud?.els?.btnToc || null;

    if (!this.btnArchiveToggle || this.btnArchiveToggle.parentNode !== toggleHost) {
      const toggleBtn = this.doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "gx-btn";
      toggleBtn.id = "gxBtnArchiveToggle";
      toggleBtn.addEventListener("click", () => {
        this.toggleArchiveEnabled().catch(() => {});
      });
      this._insertIntoContainer(toggleHost, toggleBtn, toggleAnchor);
      this.btnArchiveToggle = toggleBtn;
    }

    if (!this.btnHarvestChat || this.btnHarvestChat.parentNode !== targetRail) {
      const harvestBtn = this.doc.createElement("button");
      harvestBtn.type = "button";
      harvestBtn.className = "gx-btn";
      harvestBtn.id = "gxBtnHarvestChat";
      harvestBtn.addEventListener("click", () => {
        this.runHarvestChat().catch(() => {});
      });
      this._insertIntoContainer(targetRail, harvestBtn, beforeEl || this.hud?.els?.btnToc || null);
      this.btnHarvestChat = harvestBtn;
    }

    const turnLblEl = this.hud?.els?.turnLbl || null;
    if (turnLblEl && turnLblEl.parentNode === targetRail) {
      this.badgeController.mountDriftPill(targetRail, turnLblEl);
    }

    this.syncScope(this.win?.location?.pathname || "");
    this.syncRailState();
    return { toggleBtn: this.btnArchiveToggle, harvestBtn: this.btnHarvestChat };
  }

  _insertIntoContainer(hostEl, btn, anchorEl) {
    if (anchorEl && anchorEl.parentNode === hostEl && typeof hostEl.insertBefore === "function") {
      hostEl.insertBefore(btn, anchorEl);
    } else if (typeof hostEl.appendChild === "function") {
      hostEl.appendChild(btn);
    }
  }

  /** Synchronizes Archive toggle and Top Rail Harvest button text, styling, and cancel state. */
  syncRailState() {
    if (this.btnArchiveToggle) {
      this.btnArchiveToggle.textContent = ArchiveHudController.formatToggleLabel(this.archiveEnabled);
      this.btnArchiveToggle.title = this.archiveEnabled
        ? "Archive active: live Gemini turn & thought archiving is ON (click to pause)"
        : "Archive paused: live Gemini turn & thought archiving is PAUSED (click to enable)";
      this.btnArchiveToggle.classList?.toggle?.("gx-archive-on", Boolean(this.archiveEnabled));
      this.btnArchiveToggle.classList?.toggle?.("gx-archive-paused", !this.archiveEnabled);
      this.btnArchiveToggle.className = `gx-btn ${this.archiveEnabled ? "gx-archive-on" : "gx-archive-paused"}`;
      this.btnArchiveToggle.setAttribute?.("aria-pressed", this.archiveEnabled ? "true" : "false");
    }
    if (this.btnHarvestChat) {
      this.btnHarvestChat.textContent =
        this.harvesting && this.progressLabel
          ? this.progressLabel
          : ArchiveHudController.formatHarvestLabel(this.harvesting);
      this.btnHarvestChat.disabled = false;
      this.btnHarvestChat.classList?.toggle?.("gx-harvest-active", Boolean(this.harvesting));
      this.btnHarvestChat.title = this.harvesting
        ? "Click to cancel the in-flight Harvest walk or save immediately"
        : "Walk Turn 1..N from top to bottom and archive full conversation to mxy.qs";
    }
  }

  /** Loads the persisted Archive: ON / PAUSED setting from chrome.storage.local. */
  async loadPersistentSetting() {
    if (!this.storage || typeof this.storage.get !== "function") return this.archiveEnabled;
    const key = GemxConfig.ARCHIVE.STORAGE_KEY;
    const raw = await new Promise((resolve) => {
      try {
        const maybe = this.storage.get([key], (items) => resolve(items || {}));
        if (maybe && typeof maybe.then === "function") maybe.then((v) => resolve(v || {})).catch(() => resolve({}));
      } catch (_) {
        resolve({});
      }
    });
    const stored = raw?.[key];
    if (typeof stored === "boolean") {
      this.archiveEnabled = stored;
    } else if (stored && typeof stored === "object" && typeof stored.enabled === "boolean") {
      this.archiveEnabled = stored.enabled;
    }
    this.harvester.setArchiveEnabled(this.archiveEnabled);
    this.syncRailState();
    return this.archiveEnabled;
  }

  /** Updates and persists the Archive: ON / PAUSED privacy toggle in chrome.storage.local. */
  async setArchiveEnabled(nextEnabled, persist = true) {
    this.archiveEnabled = Boolean(nextEnabled);
    this.harvester.setArchiveEnabled(this.archiveEnabled);
    this.syncRailState();
    if (persist && this.storage && typeof this.storage.set === "function") {
      const key = GemxConfig.ARCHIVE.STORAGE_KEY;
      await new Promise((resolve) => {
        try {
          const maybe = this.storage.set({ [key]: { enabled: this.archiveEnabled } }, () => resolve());
          if (maybe && typeof maybe.then === "function") maybe.then(() => resolve()).catch(() => resolve());
        } catch (_) {
          resolve();
        }
      });
    }
    if (this.archiveEnabled) {
      this.observeLiveTurns().catch(() => {});
    }
    return this.archiveEnabled;
  }

  /** Flips the Archive: ON / PAUSED privacy toggle and notifies the operator. */
  async toggleArchiveEnabled() {
    const next = await this.setArchiveEnabled(!this.archiveEnabled, true);
    this.onNotify?.(
      next
        ? "🗄️ Live Gemini chat archiving enabled (Archive: ON)."
        : "⏸ Live Gemini chat archiving paused (Archive: PAUSED).",
      false
    );
    return next;
  }

  /** Synchronizes active chat scope onto the O(1) turn-archive badge controller. */
  syncScope(scopeOrPath = "") {
    return this.badgeController.syncScope(scopeOrPath || this.win?.location?.pathname || "");
  }

  /** Hydrates O(1) archived/saving Sets and monotonic high-water marks from bridge payloads. */
  syncFromBridgePayload(payload = null, scopeOrChatId = "") {
    if (!payload || typeof payload !== "object") return false;
    const scopeHint = scopeOrChatId || this.win?.location?.pathname || "";
    if (scopeHint) this.badgeController.syncScope(scopeHint);
    const changed = this.badgeController.hydrateFromPayload(payload, scopeHint);
    const src = payload.archive_status || payload.data?.archive_status || payload.data || payload;
    const cid = TurnArchiveBadgeController.extractChatId(
      scopeHint || src.chat_id || payload.chat_id || payload.chat_scope || this.badgeController.activeChatId
    );
    const archivedList = Array.isArray(src.archived_turns)
      ? src.archived_turns
      : Array.isArray(payload.archived_turns)
      ? payload.archived_turns
      : null;
    if (cid && archivedList && archivedList.length > 0) {
      this.harvester?.liveIndexTracker?.seedHighWater?.(cid, archivedList);
    }
    return changed;
  }

  /** Updates T{k}/{N} text and O(1) green/amber/red disk-archive color class with zero HTTP calls. */
  syncTurnBadge(badgeEl, currentTurn, totalTurns) {
    if (!badgeEl) return "unscoped";
    return this.badgeController.applyTurnBadge(badgeEl, currentTurn, totalTurns);
  }

  /** Handles clicks on the T{k}/{N} badge, archiving Turn k immediately when marked missing (red). */
  async handleTurnBadgeClick(turnNum = null) {
    return await this.badgeController.handleBadgeClick(turnNum);
  }

  /** Archives a single missing turn by monotonic turn number and updates badge state. */
  async archiveMissingTurn(turnNum, opts = {}) {
    const idx = Number(turnNum);
    if (!Number.isInteger(idx) || idx < 1 || typeof this.harvester?.archiveSingleTurn !== "function") {
      return { ok: false, error: "Single-turn archiver unavailable." };
    }
    const spState = this.hud?.sprintController?.state || null;
    const res = await this.harvester.archiveSingleTurn(idx, {
      sprintId: spState?.plan?.sprintId || spState?.plan?.sprint_id || null,
      activeModel: spState?.activeModel || null,
      activeGear: spState?.lastOutbound?.gear || null,
      expandSidePanel: true,
      forceReharvest: Boolean(opts?.forceReharvest),
    });
    if (res?.ok) {
      this.badgeController.markArchived(res.chatId, idx, res.data || null);
      this.onNotify?.(`🗄️ Archived Turn ${idx} to disk.`, false);
    } else if (res?.notMounted) {
      this.onNotify?.(`Turn ${idx} is scrolled out of view; click Harvest for full repair.`, true);
    } else if (res?.error) {
      this.onNotify?.(`Archive Turn ${idx} failed: ${res.error}`, true);
    }
    return res;
  }

  /** Starts an unconditional deep Harvest pass, or cancels immediately when already active. */
  async runHarvestChat(opts = {}) {
    if (this.harvesting) {
      this.harvester?.cancelHarvest?.();
      this.progressLabel = "\u23F9 Stopping\u2026";
      this.syncRailState();
      const cancelNow = this._activeCancelResolver;
      if (typeof cancelNow === "function") {
        Promise.resolve().then(() => Promise.resolve().then(cancelNow));
      }
      return { ok: false, cancelled: true, error: "Harvest cancelled." };
    }

    const runId = ++this._harvestRunSeq;
    this.harvesting = true;
    this.progressLabel = ArchiveHudController.formatHarvestLabel(true, 0, 0);
    this.syncRailState();

    const cancelFallback = new Promise((resolve) => {
      this._activeCancelResolver = () => resolve({ ok: false, cancelled: true, error: "Harvest cancelled." });
    });

    try {
      const spState = this.hud?.sprintController?.state || null;
      const sprintId = spState?.plan?.sprintId || spState?.plan?.sprint_id || null;
      const activeModel = spState?.activeModel || null;
      const activeGear = spState?.lastOutbound?.gear || null;
      const harvestPromise = this.harvester.harvestFullChat({
        includeThoughts: opts.includeThoughts ?? true,
        expandSidePanel: opts.expandSidePanel ?? true,
        forceFull: opts.forceFull ?? true,
        forceReharvest: Boolean(opts.forceReharvest),
        sprintId,
        activeModel,
        activeGear,
        onProgress: ({ current, total, statusText }) => {
          if (runId !== this._harvestRunSeq || !this.harvesting) return;
          this.progressLabel = ArchiveHudController.formatHarvestLabel(true, current, total, statusText);
          this.syncRailState();
        },
      });
      const res = await Promise.race([harvestPromise, cancelFallback]);
      if (runId !== this._harvestRunSeq) return res;
      if (res.ok) {
        const fallbackTurns = Array.from({ length: Number(res.turnCount) || 0 }, (_, i) => i + 1);
        this.syncFromBridgePayload(res.data || { chat_id: res.chatId, archived_turns: fallbackTurns }, res.chatId);
        this.onNotify?.(
          `🗄️ Harvested ${res.turnCount} turn(s) -> ${res.shorthand} (ready for /pack or CLI digest).`,
          false
        );
      } else if (res.cancelled) {
        this.onNotify?.("\u23F9 Harvest stopped.", false);
      } else {
        this.onNotify?.(`Harvest failed: ${res.error || "Unknown error"}`, true);
      }
      return res;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      if (runId === this._harvestRunSeq) {
        this.onNotify?.(`Harvest error: ${msg}`, true);
      }
      return { ok: false, error: msg };
    } finally {
      if (runId === this._harvestRunSeq) {
        this._activeCancelResolver = null;
        this.harvesting = false;
        this.progressLabel = "";
        this.syncRailState();
      }
    }
  }

  /** Runs a non-overlapping passive live/aborted turn check when Archive: ON is enabled. */
  async observeLiveTurns() {
    if (!this.archiveEnabled || this.harvesting || this._liveObservePending) {
      return { archived: 0, aborted: 0 };
    }
    this._liveObservePending = true;
    try {
      const spState = this.hud?.sprintController?.state || null;
      const sprintId = spState?.plan?.sprintId || spState?.plan?.sprint_id || null;
      const activeModel = spState?.activeModel || null;
      const activeGear = spState?.lastOutbound?.gear || null;
      return await this.harvester.observeLiveDom({ sprintId, activeModel, activeGear });
    } finally {
      this._liveObservePending = false;
    }
  }
}
