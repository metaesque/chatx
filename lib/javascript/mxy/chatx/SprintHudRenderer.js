/**
 * Modular UI renderer for [SPRINT], Stage-0 [SPRINT] seeds, & [SPRINT_UPDATE] (gemx v1.8.0).
 *
 * Responsibilities:
 * 1. Shadow-DOM HUD rail controls (Sprint drawer button, armable YOLO toggle,
 *    live batch/status pill, and 1-click Pause / Resume / Stop controls).
 * 2. Interactive >= 750k Context-Window Gate banner (Proceed 1 More Turn Here,
 *    Spawn Fresh Chat & Continue Sprint, and Stay Paused).
 * 3. In-page Mode B [SPRINT] Plan Cards and Stage-0 Seed Cards (Start Auto-Sprint /
 *    Start Seed Discovery + 1-click Launch in New Tab without mutating launcher tab state)
 *    plus [SPRINT_UPDATE] dynamic queue mutation badges (data-gemx-injected="1").
 * 4. Sprint inspector drawer (Turn-0 sprint_plan.md stager + live batch queue table).
 *
 * UI Hygiene Invariant (MOM v3.13 Sec 1.5):
 * Zero backticks or parenthetical text inside label or summary elements; all
 * secondary explanations use hover title attributes.
 */

import { GemxConfig } from "./GemxConfig.js";
import { HudTopRailCompactHelper } from "./HudTopRailCompactHelper.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";
import { PreMountRollbackRecoveryHelper } from "./PreMountRollbackRecoveryHelper.js";
import { PromptAttachmentInjector } from "./PromptAttachmentInjector.js";
import { SelectionGuard } from "./SelectionGuard.js";
import { SprintArchetypeHelper } from "./SprintArchetypeHelper.js";
import { SprintAudioNotifier } from "./SprintAudioNotifier.js";
import { SprintBatchTableView } from "./SprintBatchTableView.js";
import { SprintController } from "./SprintController.js";
import { SprintHandoffRecoveryHelper } from "./SprintHandoffRecoveryHelper.js";
import { SprintManualActionsView } from "./SprintManualActionsView.js";
import { SprintPlanCardView } from "./SprintPlanCardView.js";
import { SprintQuotaPacer } from "./SprintQuotaPacer.js";
import { WindowBoundsController } from "./WindowBoundsController.js";

const SPRINT_HUD_STYLES = [
  ".gx-sprint-grp { display: inline-flex; align-items: center; gap: 4px; }",
  "button.gx-btn.sprint { background: #065f46; border-color: #34d399; color: #ecfdf5; }",
  "button.gx-btn.sprint:hover { background: #047857; border-color: #6ee7b7; }",
  "button.gx-btn.sprint.active { background: #059669; border-color: #a7f3d0; color: #ffffff; }",
  "label.gx-yolo-lbl { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 6px; border: 1px solid rgba(148, 163, 184, 0.3); background: rgba(30, 41, 59, 0.85); color: #cbd5e1; font-size: 10.5px; font-weight: 700; cursor: pointer; user-select: none; white-space: nowrap; }",
  "label.gx-yolo-lbl.armed { background: rgba(180, 83, 9, 0.32); border-color: rgba(251, 191, 36, 0.65); color: #fde68a; }",
  "label.gx-yolo-lbl input { margin: 0; cursor: pointer; }",
  ".gx-sprint-pill { display: none; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 6px; font-size: 10.5px; font-weight: 700; white-space: nowrap; cursor: pointer; user-select: none; }",
  ".gx-sprint-pill.visible { display: inline-flex; }",
  ".gx-sprint-pill.run { background: rgba(14, 116, 144, 0.35); border: 1px solid rgba(56, 189, 248, 0.6); color: #bae6fd; }",
  ".gx-sprint-pill.ok { background: rgba(22, 163, 74, 0.28); border: 1px solid rgba(74, 222, 128, 0.55); color: #86efac; }",
  ".gx-sprint-pill.warn { background: rgba(217, 119, 6, 0.3); border: 1px solid rgba(251, 191, 36, 0.6); color: #fde68a; }",
  ".gx-sprint-pill.err { background: rgba(185, 28, 28, 0.34); border: 1px solid rgba(248, 113, 113, 0.65); color: #fecaca; }",
  ".gemx-toast.ctx-gate { border-color: rgba(251, 191, 36, 0.72); background: rgba(69, 26, 3, 0.95); color: #fef3c7; max-width: 650px; }",
  ".gx-sprint-box { display: flex; flex-direction: column; gap: 7px; padding: 9px 10px; border-radius: 8px; background: rgba(30, 41, 59, 0.58); border: 1px solid rgba(148, 163, 184, 0.22); }",
  ".gx-sprint-ta { width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 6px; border: 1px solid rgba(148, 163, 184, 0.35); background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif; font-size: 11.5px; resize: vertical; }",
  "#gxBtnSprint.gx-sprint-merged.run { background: rgba(30, 64, 175, 0.36); border-color: rgba(96, 165, 250, 0.72); color: #bfdbfe; }",
  "#gxBtnSprint.gx-sprint-merged.warn { background: rgba(146, 64, 14, 0.36); border-color: rgba(251, 191, 36, 0.72); color: #fde68a; }",
  "#gxBtnSprint.gx-sprint-merged.err { background: rgba(153, 27, 27, 0.42); border-color: rgba(248, 113, 113, 0.8); color: #fecaca; }",
  "#gxBtnSprint.gx-sprint-merged.ok { background: rgba(6, 95, 70, 0.36); border-color: rgba(52, 211, 153, 0.7); color: #a7f3d0; }",
  ".gx-drift-badge { display: none; align-items: center; gap: 3px; padding: 2px 6px; border-radius: 6px; font-size: 10px; font-weight: 700; white-space: nowrap; background: rgba(217, 119, 6, 0.28); border: 1px solid rgba(251, 191, 36, 0.65); color: #fde68a; cursor: pointer; }",
  ".gx-drift-badge.visible { display: inline-flex; }",
].join("\n");

/** Renders Shadow-DOM Sprint HUD controls, in-page Plan/Seed Cards, and Sprint Drawer. */
export class SprintHudRenderer {
  /** Binds DOM factory, SprintController, bridge/messenger relays, and HUD callbacks. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document;
    this.shadowRoot = opts.shadowRoot || null;
    this.sprintController = opts.sprintController || null;
    this.injector = opts.injector || this.sprintController?.injector || null;
    this.bridge = opts.bridge || this.sprintController?.bridge || this.injector?.bridge || null;
    this.runtimeMessenger = opts.runtimeMessenger || this.sprintController?.runtimeMessenger || this.injector?.runtimeMessenger || null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : this.sprintController?.onNotify || (() => {});
    this.onToggleSprintDrawer = typeof opts.onToggleSprintDrawer === "function" ? opts.onToggleSprintDrawer : () => {};
    this.onDecorateBlocks = typeof opts.onDecorateBlocks === "function" ? opts.onDecorateBlocks : () => {};
    this.onForceOverwriteConflict = typeof opts.onForceOverwriteConflict === "function" ? opts.onForceOverwriteConflict : null;
    Object.assign(this, { catalogDrift: opts.catalogDrift || null, draftTaskObjective: "", _launchingBlockIds: new Set(), _cardLaunchGuards: new Map() });
    this.windowBoundsCtrl = opts.windowBoundsController || new WindowBoundsController({
      doc: this.doc, chromeStorage: opts.chromeStorage, runtimeMessenger: (m) => this._resolveRuntimeMessenger()?.(m), onNotify: this.onNotify,
    });
    this.els = {
      groupWrap: null, btnSprint: null, yoloLabel: null, yoloCheck: null, statusPill: null, driftBadge: null, btnPause: null,
      btnResume: null, btnStop: null, ctxGateToast: null, ctxGateMsg: null, btnCtxLease: null, btnCtxHandoff: null, btnCtxStay: null,
    };
  }

  /** Returns true when shadowRoot or doc holds a non-collapsed selection inside drawerEl. */
  static hasActiveDrawerSelection(drawerEl, doc = globalThis.document, shadowRoot = null) {
    return SelectionGuard.hasSelectionIn(drawerEl, doc, shadowRoot);
  }

  /** Formats Sprint drawer header title with Safe-Branch Sprint prefix stripped. */
  static formatDrawerTitle(state = null, { hasPlan = false, hasSeed = false } = {}) {
    const stripPrefix = (raw = "") =>
      String(raw || "").replace(/^\s*Safe-Branch\s+Sprint\s*(?:\u2014|\u2013|--|-)\s*/i, "").trim();
    if (hasPlan && state?.plan) {
      const cleanPlan = stripPrefix(state.plan.title) || state.plan.sprint_id || "Sprint";
      return `${cleanPlan} (${state.status})`;
    }
    if (hasSeed && state?.seedManifest) {
      const cleanSeed = stripPrefix(state.seedManifest.title) || state.seedManifest.sprint_id || "Seed";
      return `Stage-0 Sprint Discovery — ${cleanSeed} (${state.status})`;
    }
    return "Sprint Drawer";
  }

  /** Returns Shadow-DOM CSS rules for the merged Sprint rail button, drawer, Model column, and toast. */
  static getStyles() {
    return `${SPRINT_HUD_STYLES}\n${SprintBatchTableView.getStyles()}`;
  }

  /** Maps a SprintController.STATUS value to {label, icon, tone} pill metadata. */
  static describeStatus(status) {
    const S = SprintController.STATUS;
    const table = {
      [S.WARMING_TAB]: { label: "WARM-UP", icon: "🔥", tone: "run" }, [S.DISCOVERING]: { label: "DISCOVER", icon: "🔎", tone: "run" },
      [S.RUNNING]: { label: "RUN", icon: "🚀", tone: "run" },
      [S.STREAMING]: { label: "STREAM", icon: "📡", tone: "run" },
      [S.APPLYING]: { label: "APPLY", icon: "⚡", tone: "run" },
      [S.TESTING]: { label: "TEST", icon: "🧪", tone: "run" },
      [S.HANDOFF_PACKING]: { label: "PACKING", icon: "📦", tone: "warn" },
      [S.HANDOFF_DONE]: { label: "HANDOFF", icon: "🔀", tone: "ok" },
      [S.PAUSED_CONTEXT_GATE]: { label: "750K GATE", icon: "🧭", tone: "warn" },
      [S.PAUSED_QUOTA]: { label: "QUOTA", icon: "⏸", tone: "warn" },
      [S.PAUSED_QUOTA_WINDOW]: { label: "QUOTA WAIT", icon: "⏳", tone: "warn" },
      [S.PAUSED_PROBE_GATE]: { label: "PROBE", icon: "🔬", tone: "warn" },
      [S.PAUSED_CONFLICT]: { label: "409 GATE", icon: "⚠️", tone: "err" },
      [S.PAUSED_HIGH_RISK]: { label: "422 GATE", icon: "🛡️", tone: "err" },
      [S.PAUSED_QUARANTINE]: { label: "QUARANTINE", icon: "🛠️", tone: "err" },
      [S.PAUSED_INCOMPLETE_FILES]: { label: "INCOMPLETE FILES", icon: "⏸", tone: "paused" },
      [S.PAUSED_MISSING_FILES]: { label: "INCOMPLETE", icon: "⏸", tone: "warn" },
      [S.PAUSED_STREAM_ERROR]: { label: "RETRY", icon: "⚠️", tone: "warn" },
      [S.AWAITING_MANUAL_ACTIONS]: { label: "HOST ACTIONS", icon: "🛠️", tone: "paused" },
      [S.PAUSED]: { label: "PAUSED", icon: "⏸", tone: "warn" },
      [S.HALTED_MAX_DEBUG]: { label: "MAX DEBUG", icon: "🛑", tone: "err" },
      [S.HALTED_HARD_STOP]: { label: "HARD STOP", icon: "🛑", tone: "err" },
      [S.COMPLETED]: { label: "DONE", icon: "✅", tone: "ok" },
      [S.STOPPED]: { label: "STOPPED", icon: "⏹", tone: "warn" },
    };
    return table[status] || { label: "IDLE", icon: "🏁", tone: "ok" };
  }

  /** Parses a Mode B [SPRINT] block as either a Turn-0 manifest or a Stage-0 batchless seed. */
  static parseBlockSprintSpec(block) {
    return SprintPlanCardView.parseBlockSprintSpec(block);
  }

  /** Format a compact Mode B bottom-bar summary string for SPRINT blocks. */
  static formatCaptureChannelSummary(block) {
    return SprintPlanCardView.formatCaptureChannelSummary(block);
  }

  /** Builds lean workspace paths to pack when launching a Seed or Manifest card in a new tab. */
  static buildCardLaunchPackFiles(opts = {}) {
    return SprintPlanCardView.buildCardLaunchPackFiles(opts);
  }

  _resolveBridge() {
    return this.bridge || this.sprintController?.bridge || this.injector?.bridge || null;
  }

  _resolveRuntimeMessenger() {
    return this.runtimeMessenger || this.sprintController?.runtimeMessenger || this.injector?.runtimeMessenger || null;
  }

  _renderLaunchPromptTemplate(templateKey, vars = {}) {
    if (this.injector && typeof this.injector.renderPrompt === "function") {
      const rendered = this.injector.renderPrompt(templateKey, vars);
      if (rendered && rendered.trim()) return rendered;
    }
    const fallback = PromptAttachmentInjector.renderPromptTemplate(templateKey, vars, null);
    if (fallback && fallback.trim()) return fallback;
    return templateKey === "sprint_design"
      ? SprintArchetypeHelper.buildFallbackDesignPrompt(vars.TASK_DESCRIPTION || "")
      : fallback;
  }

  _syncYoloControlState() {
    const ctrl = this.sprintController;
    const hasActive = Boolean(ctrl && (ctrl.hasPlan?.() || ctrl.hasSeed?.() || ctrl.state?.seedManifest));
    const isDesign = Boolean(hasActive && SprintArchetypeHelper.isDesignBlockedForYolo(ctrl.state));
    const yoloArmed = Boolean(!isDesign && ctrl && ctrl.yoloAutoStart);
    if (this.els.yoloCheck) Object.assign(this.els.yoloCheck, { checked: yoloArmed, disabled: isDesign });
    if (this.els.yoloLabel) {
      this.els.yoloLabel.classList?.toggle?.("armed", yoloArmed);
      this.els.yoloLabel.classList?.toggle?.("design-locked", isDesign);
    }
    this.audioNotifier?.syncPill?.(this.els.soundPill);
  }

  _ensureYoloControls() {
    if (!this.doc || typeof this.doc.createElement !== "function") return null;
    if (!this.els.yoloLabel || !this.els.yoloCheck) {
      const yoloLabel = Object.assign(this.doc.createElement("la" + "bel"), {
        className: "gx-yolo-lbl", id: "gxLblYolo",
        title: "When armed, GemX automatically starts safe-branch execution as soon as a valid Turn-0 SPRINT manifest finishes streaming",
      });
      const yoloCheck = Object.assign(this.doc.createElement("input"), {
        type: "checkbox", id: "gxChkYolo", checked: Boolean(this.sprintController?.yoloAutoStart),
      });
      yoloCheck.addEventListener("change", () => {
        if (!this.sprintController || SprintArchetypeHelper.isDesignBlockedForYolo(this.sprintController.state)) {
          this._syncYoloControlState();
          return;
        }
        this.sprintController.setYoloAutoStart(yoloCheck.checked).then((armed) => {
          this.syncHudState();
          const msg = armed ? "⚡ YOLO Auto-Start armed for Turn-0 [SPRINT] manifests." : "YOLO Auto-Start disarmed — click Start Auto-Sprint on Plan Cards.";
          this.onNotify(msg, false);
        });
      });
      yoloLabel.appendChild(yoloCheck);
      yoloLabel.appendChild(Object.assign(this.doc.createElement("span"), { textContent: "⚡ YOLO" }));
      Object.assign(this.els, { yoloLabel, yoloCheck });
    }
    this._syncYoloControlState();
    return this.els.yoloLabel;
  }

  _triggerResumeAction(btnEl = null, errPrefix = "Sprint resume error") {
    const ctrl = this.sprintController;
    if (!ctrl) return Promise.resolve(false);
    const p = ctrl.resumeSprint();
    this.syncHudState();
    const lockDisabled = Boolean(ctrl.isRunning?.() || ctrl._resumePending);
    if (btnEl) btnEl.disabled = lockDisabled;
    if (this.els.btnResume) this.els.btnResume.disabled = lockDisabled;
    if (this.els.statusPill && ctrl.state?.statusDetail) this.els.statusPill.title = ctrl.state.statusDetail;
    return Promise.resolve(p)
      .catch((err) => { this.onNotify(`${errPrefix}: ${err.message}`, true); })
      .finally(() => {
        const stillBusy = Boolean(ctrl.isRunning?.() || ctrl._resumePending);
        if (btnEl) btnEl.disabled = stillBusy;
        if (this.els.btnResume) this.els.btnResume.disabled = stillBusy;
        this.syncHudState();
        this.onDecorateBlocks();
      });
  }

  _ensureDetachedActionHandles() {
    if (!this.doc || typeof this.doc.createElement !== "function") return;
    if (!this.els.btnPause) {
      const btnPause = Object.assign(this.doc.createElement("button"), {
        type: "button", className: "gx-btn", id: "gxBtnSprintPause", textContent: "⏸", title: "Pause Auto-Sprint after current step",
      });
      btnPause.style.display = "none";
      btnPause.addEventListener("click", () => {
        if (!this.sprintController) return;
        this.sprintController.pauseSprint("Sprint paused from HUD.");
        this.syncHudState();
      });
      this.els.btnPause = btnPause;
    }
    if (!this.els.btnResume) {
      const btnResume = Object.assign(this.doc.createElement("button"), {
        type: "button", className: "gx-btn ok", id: "gxBtnSprintResume", textContent: "▶", title: "Resume paused or halted Auto-Sprint",
      });
      btnResume.style.display = "none";
      btnResume.addEventListener("click", () => this._triggerResumeAction(btnResume, "Sprint resume error"));
      this.els.btnResume = btnResume;
    }
    if (!this.els.btnStop) {
      const btnStop = Object.assign(this.doc.createElement("button"), {
        type: "button", className: "gx-btn danger", id: "gxBtnSprintStop", textContent: "⏹", title: "Stop and clear active Auto-Sprint state",
      });
      btnStop.style.display = "none";
      btnStop.addEventListener("click", () => {
        if (!this.sprintController) return;
        this.sprintController.stopSprint("Sprint stopped from HUD.");
        this.syncHudState();
        this.onDecorateBlocks();
      });
      this.els.btnStop = btnStop;
    }
  }

  _resolveCatalogDriftInfo() {
    const ctrl = this.sprintController, bridge = this._resolveBridge();
    const raw =
      this.catalogDrift || ctrl?.state?.catalogDrift || ctrl?.state?.catalog_drift || ctrl?.catalogDrift ||
      bridge?.lastStatusData?.catalog_drift || bridge?.lastStatusData?.catalogDrift || bridge?.catalog_drift || bridge?.catalogDrift || null;
    return ModelTierExecutionHelper.formatCatalogDriftBadge(raw);
  }

  _syncDriftBadgeEl(el, drift) {
    if (!el) return;
    el.textContent = drift.visible ? `⚠️ ${drift.badgeText}` : "";
    el.title = drift.visible ? drift.tooltip : "";
    el.hidden = !drift.visible;
    if (el.style) el.style.display = drift.visible ? "" : "none";
    el.setAttribute?.("data-drift-count", String(drift.count || 0));
    el.classList?.toggle?.("visible", drift.visible);
  }

  _hasActiveStreamingTurn(ctrl) {
    const turns = ctrl?.getTurns?.() || [];
    const last = turns.length > 0 ? turns[turns.length - 1] : null;
    return Boolean(last && (last.isStreaming || last.thinking?.isThinking || last.thinking?.isThinkingActive));
  }

  _isHandedOffParentState(st) {
    if (!st || (!st.plan && !st.seedManifest) || st.status === SprintController.STATUS.HANDOFF_PACKING) return false;
    if (SprintHandoffRecoveryHelper.isHandedOffParentState(st)) {
      st.isHandedOffParent = true;
      return true;
    }
    return Boolean(
      st.isHandedOffParent &&
        !SprintController.isBusyStatus(st.status) &&
        st.status !== SprintController.STATUS.COMPLETED &&
        st.status !== SprintController.STATUS.STOPPED
    );
  }

  /** Mounts the unified #gxBtnSprint button (and continuation focus button) onto #gxRail. */
  mountRailControls(railEl, beforeEl = null) {
    if (!railEl || !this.doc || typeof this.doc.createElement !== "function") return this.els;
    this._ensureYoloControls();
    this._ensureDetachedActionHandles();
    const wrap = Object.assign(this.doc.createElement("span"), { className: "gx-sprint-grp", id: "gxSprintRailGrp" });
    const btnSprint = Object.assign(this.doc.createElement("button"), {
      type: "button", className: "gx-btn ok sprint", id: "gxBtnSprint",
      textContent: GemxConfig.UI_LABELS?.RAIL_SPRINT || "Sprint",
      title: "Toggle Safe-Branch Sprint planner, queue inspector, and execution controls — Alt+S",
    });
    btnSprint.classList?.add?.("gx-btn", "ok", "sprint");
    btnSprint.addEventListener("click", () => this.onToggleSprintDrawer());
    wrap.appendChild(btnSprint);

    const driftBadge = Object.assign(this.doc.createElement("span"), { className: "gx-drift-badge", id: "gxCatalogDriftBadge" });
    driftBadge.setAttribute?.("data-gemx-catalog-drift", "1");
    driftBadge.style.display = "none";
    driftBadge.addEventListener?.("click", () => this.onToggleSprintDrawer());
    wrap.appendChild(driftBadge);

    const btnFocusTab = Object.assign(this.doc.createElement("button"), {
      type: "button", className: "gx-btn sprint", id: "gxBtnFocusContinuationTab", textContent: "↗ Focus Continuation Tab",
      title: "Switch Chrome focus to the spawned continuation Gemini tab",
    });
    btnFocusTab.style.display = "none";
    btnFocusTab.addEventListener("click", () => { this.sprintController?.focusContinuationTab?.().catch((e) => this.onNotify(e.message, true)); });
    wrap.appendChild(btnFocusTab);

    if (beforeEl && beforeEl.parentNode === railEl) railEl.insertBefore(wrap, beforeEl);
    else railEl.appendChild(wrap);
    Object.assign(this.els, { groupWrap: wrap, btnSprint, statusPill: btnSprint, driftBadge, btnFocusTab });
    this.syncHudState();
    return this.els;
  }

  /** Mounts the interactive >= 750k Context-Window Gate toast inside the Shadow-DOM shell. */
  mountContextGateBanner(shellEl, beforeEl = null) {
    if (!shellEl || !this.doc || typeof this.doc.createElement !== "function") return null;
    const toast = Object.assign(this.doc.createElement("div"), { className: "gemx-toast ctx-gate", id: "gxSprintCtxToast" });
    const msgSpan = Object.assign(this.doc.createElement("span"), {
      id: "gxSprintCtxMsg", textContent: "🧭 Context >= 750k tokens — choose whether to run 1 more turn here or spawn a fresh chat.",
    });
    toast.appendChild(msgSpan);

    const btnLease = Object.assign(this.doc.createElement("button"), {
      type: "button", className: "gx-btn ok", id: "gxBtnSprintLease", textContent: "▶ Proceed 1 More Turn Here",
      title: "Grant a strict 1-outbound-turn context lease in this chat and re-check on the next turn boundary",
    });
    btnLease.addEventListener("click", async () => {
      if (!this.sprintController) return;
      try { btnLease.disabled = true; await this.sprintController.proceedOneMoreTurnHere(); }
      catch (err) { this.onNotify(`Context lease error: ${err.message}`, true); }
      finally { btnLease.disabled = false; this.syncHudState(); }
    });
    toast.appendChild(btnLease);

    const btnHandoff = Object.assign(this.doc.createElement("button"), {
      type: "button", className: "gx-btn sprint", id: "gxBtnSprintHandoff", textContent: "🔀 Spawn Fresh Chat & Continue Sprint",
      title: "Pack completed bundles + remaining SPRINT manifest via hodo and auto-continue in an account-scoped fresh Gemini tab",
    });
    btnHandoff.addEventListener("click", async () => {
      if (!this.sprintController) return;
      try { btnHandoff.disabled = true; await this.sprintController.spawnFreshChatAndContinue(); }
      catch (err) { this.onNotify(`Sprint handoff error: ${err.message}`, true); }
      finally { btnHandoff.disabled = false; this.syncHudState(); }
    });
    toast.appendChild(btnHandoff);

    const btnStay = Object.assign(this.doc.createElement("button"), {
      type: "button", className: "gx-btn", id: "gxBtnSprintCtxStay", textContent: "⏸ Stay Paused",
      title: "Keep sprint paused in this tab without sending or packing",
    });
    btnStay.addEventListener("click", () => {
      if (!this.sprintController) return;
      this.sprintController.pauseSprint("Paused manually at 750k context gate.");
      this.syncHudState();
    });
    toast.appendChild(btnStay);

    if (beforeEl && beforeEl.parentNode === shellEl) shellEl.insertBefore(toast, beforeEl);
    else shellEl.appendChild(toast);
    Object.assign(this.els, { ctxGateToast: toast, ctxGateMsg: msgSpan, btnCtxLease: btnLease, btnCtxHandoff: btnHandoff, btnCtxStay: btnStay });
    this.syncHudState();
    return toast;
  }

  _syncSprintRailButton(ctrl, st, { hasPlan, hasSeed, hasPlanOrSeed, yoloArmed, drawerOpen, nowMs }) {
    const sprintBtn = this.els.btnSprint || this.els.statusPill;
    if (!sprintBtn) return;
    const showLive = hasPlanOrSeed || st.status === SprintController.STATUS.COMPLETED || st.status === SprintController.STATUS.HANDOFF_DONE;
    for (const c of ["ok", "visible", "run", "warn", "err", "paused", "gx-sprint-merged", "active"]) sprintBtn.classList?.remove?.(c);
    if (!showLive) {
      const idleCls = ["gx-btn", "ok", "sprint", ...(drawerOpen ? ["active"] : [])];
      sprintBtn.className = idleCls.join(" ");
      for (const c of idleCls) sprintBtn.classList?.add?.(c);
      sprintBtn.textContent = GemxConfig.UI_LABELS?.RAIL_SPRINT || "Sprint";
      sprintBtn.title = "Toggle Safe-Branch Sprint planner, queue inspector, and execution controls — Alt+S";
      return;
    }
    const desc = PreMountRollbackRecoveryHelper.formatPillOverride(st) || SprintQuotaPacer.formatPillOverride(st, nowMs) || SprintHudRenderer.describeStatus(st.status);
    const cssTone = desc.tone === "paused" ? "warn" : desc.tone;
    const clsList = ["gx-btn", "sprint", "gx-sprint-merged", "visible", cssTone, ...(desc.tone === "paused" ? ["paused"] : []), ...(drawerOpen ? ["active"] : [])];
    sprintBtn.className = clsList.join(" ");
    for (const c of clsList) sprintBtn.classList?.add?.(c);
    let batchTag = "", curBatchTitle = "";
    if (hasPlan && st.plan) {
      if (st.inFinalAllGate) {
        const scope = SprintController.resolveStage4Scope(st.plan);
        batchTag = scope.allProjects ? " --all" : ` final:${scope.projects.join(",")}`;
      } else {
        const cur = ctrl.getCurrentBatch(), totalB = st.plan.batches.length;
        const idx = Math.min(totalB, (Number(st.plan.currentBatchIndex) || 0) + 1);
        batchTag = cur ? ` ${cur.id} ${idx}/${totalB}` : ` ${totalB}/${totalB}`;
        curBatchTitle = cur?.title || "";
      }
    } else if (hasSeed) {
      batchTag = ` ${Number(st.discoveryTurnCount) || 0}/${Number(st.maxDiscoveryTurns) || 0}`;
    }
    const rawTitle = st.status === SprintController.STATUS.PAUSED_QUOTA_WINDOW && st.quotaWindowResumeAt
      ? SprintQuotaPacer.formatPauseDetail({ windowKind: "5h", peakPct: st.quotaWindowSnapshot?.fiveHourPct ?? null, hardPct: 92, resumeAt: st.quotaWindowResumeAt }, yoloArmed, nowMs)
      : st.statusDetail || `Sprint status: ${st.status}`;
    HudTopRailCompactHelper.applyCompactSprintButton(sprintBtn, `${desc.icon} ${desc.label}${batchTag}`, {
      batchTitle: curBatchTitle, fullTooltip: rawTitle, maxChars: st.inFinalAllGate ? 64 : undefined,
    });
  }

  _syncContextGateToast(ctrl, st, ledger) {
    if (!this.els.ctxGateToast) return;
    const isGateVisible = st.status === SprintController.STATUS.PAUSED_CONTEXT_GATE || st.status === SprintController.STATUS.HANDOFF_PACKING;
    this.els.ctxGateToast.classList.toggle("visible", isGateVisible);
    if (!isGateVisible) return;
    const isPacking = st.status === SprintController.STATUS.HANDOFF_PACKING;
    const curBatch = ctrl ? ctrl.getCurrentBatch() : null, remCount = ctrl ? ctrl.getRemainingBatches().length : 0;
    const tokLabel = ledger && Number.isFinite(ledger.effectiveContextTokens) ? GemxConfig.formatCompactTokens(ledger.effectiveContextTokens) : ">= 750k";
    if (this.els.ctxGateMsg) {
      this.els.ctxGateMsg.textContent = isPacking
        ? st.statusDetail || "📦 Packing workspace context for fresh-chat handoff…"
        : `🧭 Context Gate (${tokLabel} tok · ${remCount} batch(es) left${curBatch ? `, next: ${curBatch.id}` : ""}) — stay for 1 leased turn or spawn a fresh chat:`;
    }
    if (this.els.btnCtxLease) this.els.btnCtxLease.disabled = isPacking;
    if (this.els.btnCtxHandoff) {
      this.els.btnCtxHandoff.disabled = isPacking;
      this.els.btnCtxHandoff.textContent = isPacking ? "📦 Packing & Opening Tab…" : "🔀 Spawn Fresh Chat & Continue Sprint";
    }
    if (this.els.btnCtxStay) this.els.btnCtxStay.disabled = isPacking;
  }

  /** Synchronizes #gxBtnSprint pill, quota/burst countdowns, drift badge, and Context Gate. */
  syncHudState(ledger = null, collapsed = false, drawerOpen = false) {
    const ctrl = this.sprintController, st = ctrl ? ctrl.state : SprintController.createDefaultState();
    const hasPlan = Boolean(ctrl && ctrl.hasPlan());
    const hasSeed = Boolean(ctrl && (typeof ctrl.hasSeed === "function" ? ctrl.hasSeed() : Boolean(st.seedManifest)));
    const hasPlanOrSeed = Boolean(hasPlan || hasSeed);
    const isRunning = Boolean(ctrl && ctrl.isRunning()), isPaused = Boolean(ctrl && ctrl.isPaused());
    const isHalted = SprintController.isHaltedStatus(st.status), yoloArmed = Boolean(ctrl && ctrl.yoloAutoStart);
    const turnStreaming = this._hasActiveStreamingTurn(ctrl);
    const nowMs = typeof ctrl?._customNowFn === "function" ? ctrl._customNowFn() : Date.now();
    this._isHandedOffParentState(st);
    if (this.els.groupWrap) this.els.groupWrap.style.display = collapsed ? "none" : "";
    if (this.els.yoloCheck) this.els.yoloCheck.checked = yoloArmed;
    if (this.els.yoloLabel) this.els.yoloLabel.classList.toggle("armed", yoloArmed);
    this._syncDriftBadgeEl(this.els.driftBadge, this._resolveCatalogDriftInfo());
    this._syncSprintRailButton(ctrl, st, { hasPlan, hasSeed, hasPlanOrSeed, yoloArmed, drawerOpen, nowMs });
    if (this.els.btnFocusTab) {
      const hasHandoffTab = st.handoffTabId !== null && st.handoffTabId !== undefined && st.handoffTabId !== "";
      this.els.btnFocusTab.style.display = hasHandoffTab ? "" : "none";
      if (hasHandoffTab) this.els.btnFocusTab.title = `Focus continuation Tab #${st.handoffTabId}`;
    }
    if (this.els.btnPause) this.els.btnPause.style.display = hasPlanOrSeed && isRunning && st.status !== SprintController.STATUS.HANDOFF_PACKING ? "" : "none";
    if (this.els.btnResume) {
      const canResume = hasPlanOrSeed && !isRunning && (isPaused || isHalted || turnStreaming) && st.status !== SprintController.STATUS.PAUSED_CONTEXT_GATE;
      this.els.btnResume.style.display = canResume ? "" : "none";
      this.els.btnResume.disabled = !canResume;
      this.els.btnResume.title = isHalted ? "Reset repair counters and resume halted Auto-Sprint" : turnStreaming ? "Watch active stream and auto-apply when settled" : "Resume paused or halted Auto-Sprint";
    }
    if (this.els.btnStop) this.els.btnStop.style.display = hasPlanOrSeed && (isRunning || isPaused || isHalted) ? "" : "none";
    this._syncContextGateToast(ctrl, st, ledger);
  }

  /** Hydrates config/prompts/sprint_plan.md (or sprint_design.md) in HIGH gear and stages unsent. */
  async stageTurnZeroPlannerPrompt(taskDescription = "", opts = {}) {
    if (!this.injector) throw new Error("PromptAttachmentInjector is not configured.");
    if (typeof this.injector.refreshCanonicalPrompts === "function") await this.injector.refreshCanonicalPrompts();
    const cleanTask = String(taskDescription || "").trim() || "- [Describe target projects, classes, and invariants for this sprint]";
    const tplKey = SprintArchetypeHelper.selectSeedTemplateKey(opts?.kind || this.sprintController?.state);
    const rendered = this._renderLaunchPromptTemplate(tplKey, { TASK_DESCRIPTION: cleanTask });
    await this.injector.stageRetryPromptInComposer(rendered);
    this.sprintController?.recordStagedComposerPrompt?.(rendered, { gear: "HIGH", outboundKind: "turn0_planner" });
    this.onNotify("📋 Staged [HIGH] Turn-0 [SPRINT] planner prompt in composer — attach bundles & press Send.", false);
    return rendered;
  }

  /** Returns true when block is superseded by a newer [SPRINT] card or active sprint in this chat. */
  isSprintBlockSuperseded(block, parsedSpec = null) {
    return SprintPlanCardView.isSprintBlockSuperseded(this, block, parsedSpec);
  }

  /** Pack context files and launch a Seed or Manifest card in a fresh tab or window. */
  async launchSprintCardInNewTab(block, opts = {}) {
    return await SprintPlanCardView.launchSprintCardInNewTab(this, block, opts);
  }

  /** Render an in-page Mode B SPRINT card with superseded and launch guards. */
  renderSprintPlanCard(block, bottomBar, barScope) {
    return SprintPlanCardView.renderSprintPlanCard(this, block, bottomBar, barScope);
  }

  /** Renders an inline badge summarizing dynamic [SPRINT_UPDATE] queue or action mutations. */
  renderSprintUpdateBadge(block, bottomBar, barScope) {
    return SprintPlanCardView.renderSprintUpdateBadge(this, block, bottomBar, barScope);
  }

  /** Render Sprint drawer with YOLO, Sound, Window Bounds, planner, and 409 gate. */
  renderSprintDrawer(drawerTitleEl, drawerBodyEl, ledger = null, opts = {}) {
    if (!drawerTitleEl || !drawerBodyEl || !this.doc) return;
    const ctrl = this.sprintController, st = ctrl ? ctrl.state : SprintController.createDefaultState();
    const hasPlan = Boolean(ctrl && ctrl.hasPlan());
    const hasSeed = Boolean(ctrl && (typeof ctrl.hasSeed === "function" ? ctrl.hasSeed() : Boolean(st.seedManifest)));
    const nextTitle = SprintHudRenderer.formatDrawerTitle(st, { hasPlan, hasSeed });
    const hasExistingNodes = (Array.isArray(drawerBodyEl.children) && drawerBodyEl.children.length > 0) || Boolean(drawerBodyEl.firstChild || drawerBodyEl.innerHTML);
    if (!opts?.forceRebuild && hasExistingNodes && (SprintHudRenderer.hasActiveDrawerSelection(drawerBodyEl, this.doc, this.shadowRoot) || this.windowBoundsCtrl?.isSpawnSelectFocused?.(drawerBodyEl, this.shadowRoot))) {
      if (!SprintHudRenderer.hasActiveDrawerSelection(drawerTitleEl, this.doc, this.shadowRoot)) drawerTitleEl.textContent = nextTitle;
      return;
    }
    drawerBodyEl.innerHTML = "";
    drawerTitleEl.textContent = nextTitle;
    const yoloLbl = this._ensureYoloControls();
    const manualActions = ctrl && typeof ctrl.getManualActions === "function" ? ctrl.getManualActions() : [];
    const isStage4Gate = st.status === SprintController.STATUS.AWAITING_MANUAL_ACTIONS && manualActions.length > 0;
    const isCompactedPaused = st.status === (SprintController.STATUS.PAUSED_COMPACTED || "PAUSED_COMPACTED");
    const isConflictPaused = st.status === SprintController.STATUS.PAUSED_CONFLICT, turnStreaming = this._hasActiveStreamingTurn(ctrl);
    if (hasPlan && st.plan) {
      const boxCtx = { yoloLbl, manualActions, isStage4Gate, isCompactedPaused, isConflictPaused, turnStreaming, drawerTitleEl, drawerBodyEl, ledger, describeStatus: SprintHudRenderer.describeStatus };
      drawerBodyEl.appendChild(SprintManualActionsView.renderActivePlanDrawerBox(this, ctrl, st, boxCtx));
    } else if (isCompactedPaused) {
      drawerBodyEl.appendChild(SprintManualActionsView.buildCompactedRescueBox(this, ctrl, st));
    }
    if (manualActions.length > 0 && !isStage4Gate) {
      drawerBodyEl.appendChild(SprintManualActionsView.buildManualActionsBox(this, ctrl, st, manualActions, drawerTitleEl, drawerBodyEl, ledger, false));
    }
    SprintManualActionsView.mountDrawerPlannerAndIdleCtrls(this, drawerBodyEl, { hasPlan, hasSeed, st, yoloLbl, drawerTitleEl, ledger });
    this.windowBoundsCtrl?.mountControls(drawerBodyEl, { shadowRoot: this.shadowRoot });
    SprintAudioNotifier.mountDrawerHeaderPill(this, yoloLbl, drawerTitleEl);
  }
}
