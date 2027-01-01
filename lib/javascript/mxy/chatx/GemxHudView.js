/**
 * Isolated Shadow-DOM HUD controller for gemx (v1.12.2) inside gemini.google.com:
 * - Floating top-right rail: scroll-to-very-top (Alt+Home), live scroll-synced
 *   turn/reply navigator (72px top alignment + Expand text), Triage Track A/B gate,
 *   Sprint + YOLO safe-branch controls (Alt+S), TOC, compact KV drawer (Auto-Attach
 *   header mode), and hodo:8766 status dot.
 * - Pre-send thinking-effort sync notices + statusCode-aware Picker/Quota Override Toast
 *   (distinguishing QUOTA_DOWNGRADED, UNVERIFIED_PICKER_UI, and EDITOR_BUSY, and
 *   auto-hiding stale override toasts as soon as active thinking or streaming begins) +
 *   >= 750k Sprint Context-Window Gate banner (1-turn lease vs. fresh-chat handoff).
 * - Expandable KV file table: disambiguates duplicate basenames and expands
 *   constituent files inside bundle, data, and pack archives.
 * - Bottom-anchored Mode B 5-backtick control & receipt bar + [SPRINT] Plan/Seed Cards +
 *   [SPRINT_UPDATE] badges + multi-error Quarantine repair/promote panel + [PROBE]
 *   workbench cards + [ATTACH] handoff cards + aborted-turn retry banners.
 */

import { AttachCardController } from "./AttachCardController.js";
import { AttachSubCardHelper } from "./AttachSubCardHelper.js";
import { BlockDispositionTracker } from "./BlockDispositionTracker.js";
import { CompactionGuardController } from "./CompactionGuardController.js";
import { ExecCardController } from "./ExecCardController.js";
import { FailedTurnRecoveryTracker } from "./FailedTurnRecoveryTracker.js";
import { FormCaptureController } from "./FormCaptureController.js";
import { GemxConfig } from "./GemxConfig.js";
import { HudActionsMenuController } from "./HudActionsMenuController.js";
import { HudToastSurfaceHelper } from "./HudToastSurfaceHelper.js";
import { HudTopRailCompactHelper } from "./HudTopRailCompactHelper.js";
import { KvCacheLedger } from "./KvCacheLedger.js";
import { ProbeCardController } from "./ProbeCardController.js";
import { QuarantineView } from "./QuarantineView.js";
import { ReadCardController } from "./ReadCardController.js";
import { SelectionGuard } from "./SelectionGuard.js";
import { SprintController } from "./SprintController.js";
import { SprintDiscoveryCoalescer } from "./SprintDiscoveryCoalescer.js";
import { SprintRuntimeCoordinator } from "./SprintRuntimeCoordinator.js";
import { SprintHudRenderer } from "./SprintHudRenderer.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";
import { StagedDraftRevoker } from "./StagedDraftRevoker.js";
import { TurnAndThoughtInspector } from "./TurnAndThoughtInspector.js";
import { PromptAttachmentGuard } from "../core/chromex/PromptAttachmentGuard.js";
import { ResponseActionBarController } from "./ResponseActionBarController.js";
import { EmailCardMountAdapter } from "./EmailCardMountAdapter.js";
import { RetryFileSpecRelay } from "./RetryFileSpecRelay.js";
import { TabTelemetryReporter } from "./TabTelemetryReporter.js";
import { IngestReceiptDrawer } from "./IngestReceiptDrawer.js";

const PROMPT_TOP_OFFSET_PX = GemxConfig.UI.PROMPT_TOP_OFFSET_PX;
const TALL_BLOCK_JUMP_MIN_LINES = GemxConfig.UI.TALL_BLOCK_JUMP_MIN_LINES;

const HUD_STYLES = `
  :host {
    all: initial;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
    color: #e2e8f0;
  }
  .gemx-shell {
    position: fixed; top: 50px; right: 16px; z-index: 2147483640;
    display: flex; flex-direction: column; align-items: flex-end; gap: 6px; pointer-events: none;
  }
  .gemx-toast-viewport {
    position: fixed; top: 102px; left: 0; right: 0; z-index: 2147483641;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 6px; pointer-events: none;
  }
  .gemx-rail, .gemx-toast, .gemx-drawer {
    pointer-events: auto; background: rgba(15, 23, 42, 0.94);
    border: 1px solid rgba(148, 163, 184, 0.28); border-radius: 10px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42); backdrop-filter: blur(8px);
  }
  .gemx-rail { display: flex; align-items: center; gap: 5px; padding: 5px 8px; }
  .gemx-dot { width: 8px; height: 8px; border-radius: 50%; background: #64748b; flex-shrink: 0; }
  .gemx-dot.online { background: #22c55e; }
  .gemx-dot.offline { background: #f59e0b; }
  .gemx-dot.invalidated { background: #ef4444; }
  .gemx-band {
    font-weight: 700; font-size: 11px; padding: 2px 7px; border-radius: 6px;
    cursor: pointer; user-select: none; white-space: nowrap;
  }
  .gemx-band.GREEN { background: rgba(22, 163, 74, 0.22); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.45); }
  .gemx-band.YELLOW { background: rgba(217, 119, 6, 0.25); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.5); }
  .gemx-band.RED { background: rgba(220, 38, 38, 0.32); color: #fca5a5; border: 1px solid rgba(248, 113, 113, 0.65); }
  button.gx-btn {
    appearance: none; border: 1px solid rgba(148, 163, 184, 0.3);
    background: rgba(30, 41, 59, 0.9); color: #f1f5f9; border-radius: 6px;
    padding: 3px 7px; font-size: 11px; font-weight: 600;
    cursor: pointer; line-height: 1.3; white-space: nowrap;
  }
  button.gx-btn:hover { background: rgba(51, 65, 85, 0.95); border-color: #94a3b8; }
  button.gx-btn.active { background: #1d4ed8; border-color: #60a5fa; color: #fff; }
  button.gx-btn.danger { background: #991b1b; border-color: #f87171; color: #fff; }
  button.gx-btn.ok { background: #166534; border-color: #4ade80; color: #fff; }
  button.gx-btn.sci { background: #4c1d95; border-color: #a78bfa; color: #f5f3ff; }
  button.gx-btn.sci:hover { background: #5b21b6; border-color: #c4b5fd; }
  button.gx-exp-btn {
    appearance: none; border: 1px solid rgba(148, 163, 184, 0.28);
    background: rgba(30, 41, 59, 0.75); color: #93c5fd; border-radius: 4px;
    padding: 0 5px; margin-right: 5px; font-size: 10px; font-weight: 700;
    cursor: pointer; line-height: 1.4;
  }
  button.gx-exp-btn:hover { background: rgba(51, 65, 85, 0.95); color: #bfdbfe; }
  .gx-ambig-pill {
    display: inline-block; margin-left: 5px; padding: 1px 5px; border-radius: 4px;
    font-size: 10px; font-weight: 600; background: rgba(217, 119, 6, 0.24);
    color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.45); cursor: help;
  }
  .gx-bundle-meta { color: #94a3b8; font-size: 10px; margin-left: 4px; }
  tr.gx-sub-row td { background: rgba(15, 23, 42, 0.52); font-size: 10.5px; color: #cbd5e1; }
  .gemx-turn-lbl { font-size: 11px; color: #cbd5e1; padding: 0 3px; font-variant-numeric: tabular-nums; }
  .gemx-toast {
    display: none; align-items: center; flex-wrap: wrap; gap: 8px; padding: 7px 10px;
    max-width: calc(100vw - 24px); width: fit-content; box-sizing: border-box; pointer-events: auto;
    border-color: rgba(248, 113, 113, 0.65); background: rgba(69, 10, 10, 0.94); color: #fecaca; font-size: 11.5px;
  }
  .gemx-toast.visible { display: flex; }
  .gemx-toast.warn { border-color: rgba(251, 191, 36, 0.68); background: rgba(69, 26, 3, 0.95); color: #fef3c7; }
  .gemx-toast.info { border-color: rgba(56, 189, 248, 0.55); background: rgba(12, 74, 110, 0.94); color: #bae6fd; }
  .gemx-drawer {
    display: none; width: min(720px, calc(100vw - 36px));
    max-height: min(74vh, 640px); overflow: hidden; flex-direction: column;
  }
  .gemx-drawer.visible { display: flex; }
  .gemx-drawer-hdr {
    display: flex; justify-content: space-between; align-items: center; gap: 8px;
    padding: 8px 12px; border-bottom: 1px solid rgba(148, 163, 184, 0.2); background: rgba(30, 41, 59, 0.75);
  }
  .gemx-hdr-ctrl { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: #cbd5e1; }
  .gemx-hdr-ctrl select {
    background: #0f172a; color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.35);
    border-radius: 5px; padding: 2px 5px; font-size: 11px;
  }
  .gemx-drawer-body { padding: 10px 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
  .gemx-attach-row { display: flex; gap: 6px; align-items: center; }
  select.gx-sel {
    flex: 1; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.35);
    border-radius: 6px; padding: 4px 6px; font-size: 11.5px;
  }
  table.gx-tbl { width: 100%; border-collapse: collapse; font-size: 11px; }
  table.gx-tbl th, table.gx-tbl td {
    text-align: left; padding: 5px 6px; border-bottom: 1px solid rgba(148, 163, 184, 0.16); vertical-align: top;
  }
  table.gx-tbl th { color: #94a3b8; font-weight: 700; background: rgba(15, 23, 42, 0.6); }
  .gx-sec-title { font-size: 11.5px; font-weight: 700; color: #93c5fd; margin: 0 0 4px 0; }
  .st-pill { display: inline-block; padding: 1px 5px; border-radius: 4px; font-weight: 700; font-size: 10px; }
  .st-ACTIVE { background: rgba(22, 163, 74, 0.25); color: #86efac; }
  .st-NEAR_HORIZON { background: rgba(217, 119, 6, 0.25); color: #fcd34d; }
  .st-COMPACTED { background: rgba(220, 38, 38, 0.3); color: #fca5a5; }
  .st-STALE_ON_DISK { background: rgba(234, 88, 12, 0.3); color: #fdba74; }
  .toc-row {
    display: flex; justify-content: space-between; align-items: center; gap: 8px;
    padding: 6px 8px; border-radius: 6px; background: rgba(30, 41, 59, 0.55); cursor: pointer;
  }
  .toc-row:hover { background: rgba(51, 65, 85, 0.85); }
`;

/** Coordinates Shadow-DOM HUD rail, drawers, override toasts, and in-page Mode B cards. */
export class GemxHudView {
  /** Initialize HUD controllers, sub-renderers, KV ledger, and storage. */
  constructor(opts = {}) {
    Object.assign(this, {
      doc: opts.doc || globalThis.document, win: opts.win || globalThis.window, bridge: opts.bridge || null, injector: opts.injector || null,
      onVerifiedEffort: typeof opts.onVerifiedEffort === "function" ? opts.onVerifiedEffort : () => {},
      chromeStorage: opts.chromeStorage !== undefined ? opts.chromeStorage : globalThis.chrome?.storage?.local || null,
      sessionStore: opts.sessionStore !== undefined ? opts.sessionStore : globalThis.sessionStorage || null,
    });
    this.tabId = Number(opts.tabId) || Number(this.bridge?.tabId) || null;
    const rawMessenger = opts.runtimeMessenger || this.injector?.runtimeMessenger || null;
    const getLivePathScope = () => this.win?.location?.pathname || "/app", pathScope = getLivePathScope();
    const notifyFn = (msg, isErr) => this.showNotice(msg, Boolean(isErr));
    this.compactionGuard = opts.compactionGuard || new CompactionGuardController({
      hud: this, doc: this.doc, win: this.win, bridge: this.bridge, injector: this.injector, storage: this.chromeStorage, getPathScope: getLivePathScope,
    });
    this.runtimeMessenger = this.compactionGuard ? this.compactionGuard.wrapRuntimeMessenger(rawMessenger) : rawMessenger;
    if (this.injector && this.runtimeMessenger) this.injector.runtimeMessenger = this.runtimeMessenger;
    this.appliedBlockIds = opts.appliedBlockIds instanceof Set ? opts.appliedBlockIds : new Set();
    this._appliedScopePath = pathScope;
    this.dispositionTracker = opts.dispositionTracker || new BlockDispositionTracker({ sessionStore: this.sessionStore, pathScope });
    this.autoAttachMode = GemxConfig.normalizeAutoAttachMode(opts.autoAttachMode || "off");
    this.autoOpenQuarantineInEmacs = Boolean(opts.autoOpenQuarantineInEmacs);
    this._autoOpenedQuarantineBlockIds = new Set();
    this.recoveryTracker = opts.recoveryTracker || new FailedTurnRecoveryTracker({ sessionStore: this.sessionStore, pathScope });
    this.responseActionBar = opts.responseActionBar || new ResponseActionBarController({ doc: this.doc, win: this.win, onNotify: notifyFn });
    this.readController = opts.readController || new ReadCardController({ bridge: this.bridge, injector: this.injector, runtimeMessenger: this.runtimeMessenger, sessionStore: this.sessionStore, pathScope });
    this.probeController = opts.probeController || new ProbeCardController({ bridge: this.bridge, injector: this.injector, readController: this.readController, runtimeMessenger: this.runtimeMessenger, sessionStore: this.sessionStore, pathScope });
    if (this.probeController && !this.probeController.readController) this.probeController.readController = this.readController;
    this.execController = opts.execController || new ExecCardController({ bridge: this.bridge, runtimeMessenger: this.runtimeMessenger, getPathScope: getLivePathScope, onNotify: notifyFn });
    this.formCaptureController = opts.formCaptureController || new FormCaptureController({ doc: this.doc, win: this.win, bridge: this.bridge, runtimeMessenger: this.runtimeMessenger, getPathScope: getLivePathScope, onNotify: notifyFn });
    this.emailMountAdapter = opts.emailMountAdapter || new EmailCardMountAdapter({ bridge: this.bridge, injector: this.injector, runtimeMessenger: this.runtimeMessenger, getPathScope: getLivePathScope, sessionStorage: this.sessionStore, onNotify: notifyFn });
    this.emailReadController = this.emailMountAdapter.emailReadController; this.emailDraftController = this.emailMountAdapter.emailDraftController;
    this.attachController = opts.attachController || new AttachCardController({
      bridge: this.bridge, injector: this.injector, runtimeMessenger: this.runtimeMessenger, appliedBlockIds: this.appliedBlockIds,
      sessionStore: this.sessionStore, pathScope, maxAutoAttachChain: Number(opts.maxAutoAttachChain) || GemxConfig.UI.MAX_AUTO_ATTACH_CHAIN, initialChainCount: Number(opts.initialChainCount) || 0,
    });
    for (const subCtrl of [this.probeController, this.readController, this.execController, this.attachController, this.formCaptureController, this.emailReadController]) {
      if (subCtrl && this.runtimeMessenger) subCtrl.runtimeMessenger = this.runtimeMessenger;
    }
    Object.assign(this, {
      turns: [], workspaceFiles: [], ledger: KvCacheLedger.computeLedger([], [], new Map()), bridgeOnline: false, _notifiedInvalidated: false,
      activeTurnIndex: -1, drawerMode: this._loadPersistedDrawerMode(), collapsed: false, lastAlignedOffsetPx: null, lastScrollDeltaPx: null,
      lastSeenTestMtime: 0, dismissedTestMtime: 0, dismissedTestRunId: 0, lastIngestSeq: 0, lastTestRunId: 0, pendingFailedTestMeta: null,
      pendingQuotaOverride: null, blockStates: new Map(), expandedKvBundles: new Set(), hostEl: null, shadow: null, els: {},
    });
    this.sprintController = opts.sprintController || new SprintController({
      doc: this.doc, hud: this, bridge: this.bridge, tabId: this.tabId, injector: this.injector, probeController: this.probeController,
      readController: this.readController, recoveryTracker: this.recoveryTracker, runtimeMessenger: this.runtimeMessenger,
      chromeStorage: this.chromeStorage, sessionStore: this.sessionStore, appliedBlockIds: this.appliedBlockIds,
      yoloAutoStart: Boolean(opts.yoloAutoStart), sleepFn: opts.sprintSleepFn, getPathScope: getLivePathScope,
      getTurns: () => this.turns, getLedger: () => this.ledger, getWorkspaceFiles: () => this.workspaceFiles,
      onRefreshDom: () => this.refreshFromDom(), onPollBridgeStatus: (rf) => this.pollBridgeStatus(rf),
      onStateChange: () => { this._syncSprintHud(); if (this.drawerMode === "sprint") this.renderDrawer(); },
      onNotify: notifyFn, onDismissTestFailureToast: (o) => this.dismissTestFailureToast(o),
      onVerifiedEffort: (gear) => this.onVerifiedEffort?.(gear), onQuotaThrottled: (toastOpts) => this.showQuotaOverrideToast(toastOpts),
      onOpenSprintDrawer: () => { if (this.collapsed) this.toggleCollapsed(); if (this.drawerMode !== "sprint") this.toggleDrawer("sprint"); else this.renderDrawer(); },
      onBlockStateUpdate: (blockId, patch) => { this.blockStates.set(blockId, { ...(this.blockStates.get(blockId) || {}), ...patch }); this._decorateCaptureBlocks(); },
    });
    if (this.sprintController) {
      Object.assign(this.sprintController, { hud: this, doc: this.sprintController.doc || this.doc });
      if (!this.sprintController.onDismissTestFailureToast) this.sprintController.onDismissTestFailureToast = (o) => this.dismissTestFailureToast(o);
      if (this.runtimeMessenger) this.sprintController.runtimeMessenger = this.runtimeMessenger;
      this.compactionGuard?.bindSprintController?.(this.sprintController);
      if (this.sprintController.appliedBlockIds instanceof Set && opts.appliedBlockIds === undefined) {
        for (const bid of this.sprintController.appliedBlockIds) this.appliedBlockIds.add(bid);
        this.appliedBlockIds = this.sprintController.appliedBlockIds;
      } else this.sprintController.appliedBlockIds = this.appliedBlockIds;
    }
    if (this.attachController) Object.assign(this.attachController, { appliedBlockIds: this.appliedBlockIds, sprintController: this.sprintController });
    this._initYoloAndAttachmentGuards(opts, getLivePathScope);
    this.sprintRenderer = opts.sprintRenderer || new SprintHudRenderer({ doc: this.doc, sprintController: this.sprintController, injector: this.injector, bridge: this.bridge, runtimeMessenger: this.runtimeMessenger, onNotify: notifyFn, onToggleSprintDrawer: () => this.toggleDrawer("sprint"), onDecorateBlocks: () => this._decorateCaptureBlocks() });
    if (this.sprintRenderer && this.runtimeMessenger) this.sprintRenderer.runtimeMessenger = this.runtimeMessenger;
    this.runtimeCoordinator = opts.runtimeCoordinator || new SprintRuntimeCoordinator({ hud: this, storage: this.chromeStorage });
  }

  _syncSprintHud() {
    const sc = this.sprintController, st = sc?.state;
    const autoClear = Boolean(st && (st.inTestRepair || st.inQuarantineRepair) && sc.isRunning?.());
    if (autoClear && (this.pendingFailedTestMeta || this.els?.testToast?.classList?.contains?.("visible"))) {
      this.dismissTestFailureToast({ ackServer: true, clearForActiveRepair: true });
    } else if (this.pendingFailedTestMeta && !this.els?.testToast?.classList?.contains?.("visible") && HudToastSurfaceHelper.shouldKeepTestFailureToast(this, { meta: this.pendingFailedTestMeta })) {
      this._surfaceFailedTestRun(this.pendingFailedTestMeta, { verifiedScope: true });
    }
    if (this.sprintRenderer) this.sprintRenderer.syncHudState(this.ledger, this.collapsed, this.drawerMode === "sprint");
  }

  _drawerSessionKey() {
    return this.tabId ? `wmcGemxDrawerMode_v1::tab:${this.tabId}` : "wmcGemxDrawerMode_v1";
  }

  _loadPersistedDrawerMode() {
    if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return null;
    try {
      const raw = String(this.sessionStore.getItem(this._drawerSessionKey()) || this.sessionStore.getItem("wmcGemxDrawerMode_v1") || "").trim().toLowerCase();
      return ["seed", "sprint", "toc", "kv"].includes(raw) ? raw : null;
    } catch (_) {
      return null;
    }
  }

  _persistDrawerMode(mode = this.drawerMode) {
    if (!this.sessionStore) return;
    try {
      const key = this._drawerSessionKey();
      const norm = mode ? String(mode).trim().toLowerCase() : "";
      if (["seed", "sprint", "toc", "kv"].includes(norm)) {
        this.sessionStore.setItem?.(key, norm);
        if (key !== "wmcGemxDrawerMode_v1") this.sessionStore.setItem?.("wmcGemxDrawerMode_v1", norm);
      } else {
        this.sessionStore.removeItem?.(key);
        if (key !== "wmcGemxDrawerMode_v1") this.sessionStore.removeItem?.("wmcGemxDrawerMode_v1");
      }
    } catch (_) {}
  }

  _syncSurfaceHidden(el, hidden) {
    return SelectionGuard.syncAriaHiddenWithInert(el, hidden, this.doc);
  }

  _applyDrawerDomState(mode = this.drawerMode) {
    const active = mode && ["seed", "sprint", "toc", "kv"].includes(mode) ? mode : null;
    this.drawerMode = active;
    if (this.els?.btnToc) this.els.btnToc.classList.toggle("active", active === "toc");
    if (this.els?.btnKv) this.els.btnKv.classList.toggle("active", active === "kv");
    if (this.els?.btnSeed) this.els.btnSeed.classList.toggle("active", active === "seed");
    if (this.seedRenderer) this.seedRenderer.syncRailState(active);
    if (this.els?.drawer) {
      this._syncSurfaceHidden(this.els.drawer, !active);
      this.els.drawer.classList.toggle("visible", Boolean(active));
    }
    this._syncSprintHud();
    this.actionsMenu?.syncState?.({ collapsed: this.collapsed, activeDrawer: active, drawerOpen: Boolean(active) });
  }

  /** Computes the target 0-indexed turn index for prev or next prompt navigation. */
  static computeScrollTargetTurnIndex(turns, currentIdx, direction, promptScrolledAboveTop = false) {
    const n = Array.isArray(turns) ? turns.length : 0;
    if (n === 0) return -1;
    const safeCur = currentIdx >= 0 && currentIdx < n ? currentIdx : n - 1;
    if (direction === "prev") return promptScrolledAboveTop ? safeCur : Math.max(0, safeCur - 1);
    return direction === "next" ? Math.min(n - 1, safeCur + 1) : safeCur;
  }

  /** Computes the target 0-indexed turn index for replyTop navigation. */
  static computeReplyTargetTurnIndex(turns, currentIdx, replyBelowReadingLine = true) {
    const n = Array.isArray(turns) ? turns.length : 0;
    if (n === 0) return -1;
    const safeCur = currentIdx >= 0 && currentIdx < n ? currentIdx : 0;
    if (replyBelowReadingLine && turns[safeCur]?.responseEl) return safeCur;
    for (let i = safeCur + 1; i < n; i++) if (turns[i]?.responseEl) return i;
    return Math.min(n - 1, safeCur + 1);
  }

  /** Load persisted autoAttach, Emacs quarantine, and YOLO settings. */
  async loadPersistentSettings() {
    if (typeof this.chromeStorage?.get !== "function") return this.autoAttachMode;
    return new Promise((resolve) => {
      try {
        this.chromeStorage.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
          const saved = items?.[GemxConfig.STORAGE_KEY_SETTINGS];
          if (saved && typeof saved === "object") {
            if (saved.autoAttachMode) {
              this.autoAttachMode = GemxConfig.normalizeAutoAttachMode(saved.autoAttachMode);
              if (this.els.autoAttachSel) this.els.autoAttachSel.value = this.autoAttachMode;
            }
            if (saved.autoOpenQuarantineInEmacs !== undefined) {
              this.autoOpenQuarantineInEmacs = Boolean(saved.autoOpenQuarantineInEmacs);
              if (this.els.autoOpenQuarChk) this.els.autoOpenQuarChk.checked = this.autoOpenQuarantineInEmacs;
            }
            if (saved.yoloAutoStart !== undefined && this.sprintController) {
              this.sprintController.yoloAutoStart = Boolean(saved.yoloAutoStart);
              this._syncSprintHud();
            }
          }
          resolve(this.autoAttachMode);
        });
      } catch (_) {
        resolve(this.autoAttachMode);
      }
    });
  }

  /** Update and persist autoAttachMode in chrome.storage.local. */
  async setAutoAttachMode(nextMode) {
    this.autoAttachMode = GemxConfig.normalizeAutoAttachMode(nextMode);
    if (this.els.autoAttachSel) this.els.autoAttachSel.value = this.autoAttachMode;
    if (typeof this.chromeStorage?.get === "function") {
      try {
        this.chromeStorage.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
          const prev = (items && typeof items[GemxConfig.STORAGE_KEY_SETTINGS] === "object" && items[GemxConfig.STORAGE_KEY_SETTINGS]) || {};
          this.chromeStorage.set?.({ [GemxConfig.STORAGE_KEY_SETTINGS]: { ...prev, autoAttachMode: this.autoAttachMode } });
        });
      } catch (_) {}
    }
    return this.autoAttachMode;
  }

  /** Update and persist interactive autoOpenQuarantineInEmacs setting. */
  async setAutoOpenQuarantineInEmacs(enabled) {
    this.autoOpenQuarantineInEmacs = Boolean(enabled);
    if (this.els.autoOpenQuarChk) this.els.autoOpenQuarChk.checked = this.autoOpenQuarantineInEmacs;
    if (typeof this.chromeStorage?.get === "function") {
      try {
        this.chromeStorage.get([GemxConfig.STORAGE_KEY_SETTINGS], (items) => {
          const prev = (items && typeof items[GemxConfig.STORAGE_KEY_SETTINGS] === "object" && items[GemxConfig.STORAGE_KEY_SETTINGS]) || {};
          this.chromeStorage.set?.({ [GemxConfig.STORAGE_KEY_SETTINGS]: { ...prev, autoOpenQuarantineInEmacs: this.autoOpenQuarantineInEmacs } });
        });
      } catch (_) {}
    }
    return this.autoOpenQuarantineInEmacs;
  }

  _isAutonomousSprintTurnActive() {
    const sc = this.sprintController;
    if (!sc) return false;
    if (typeof sc.isRunning === "function" && sc.isRunning()) return true;
    const st = sc.state || {};
    const autonomy = String(
      st.autonomyMode || st.plan?.autonomy_mode || st.seedManifest?.autonomy_mode || "yolo"
    ).toLowerCase();
    const active = typeof sc.isActiveOrPaused === "function" ? sc.isActiveOrPaused() : false;
    if (Boolean(sc._loopRunning)) return true;
    if ((active || st.inQuarantineRepair || st.inTestRepair) && autonomy === "yolo") return true;
    return false;
  }

  _isYoloOwnedBySprint() {
    return Boolean(
      this.sprintController?.isActiveOrPaused?.() ||
        SprintDiscoveryCoalescer.ownsYoloTab(this.sprintController, this.turns)
    );
  }

  _shouldBypassAttachmentGuard() {
    if (typeof this._isReplaySendActive === "function" && this._isReplaySendActive()) return true;
    if (this._isAutonomousSprintTurnActive() || SprintDiscoveryCoalescer.ownsYoloTab(this.sprintController, this.turns)) {
      return true;
    }
    const ed = this.doc?.querySelector?.('rich-textarea div.ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]');
    const txt = String(ed?.innerText ?? ed?.textContent ?? "").trim();
    return Boolean(txt && this.sprintController?.isStagedSprintPrompt?.(txt));
  }

  _initYoloAndAttachmentGuards(opts = {}, getLivePathScope = () => "/app") {
    for (const c of [this.readController, this.probeController]) {
      if (!c) continue;
      c.sprintController = this.sprintController;
      if (!c.isYoloTabOwned) c.isYoloTabOwned = () => this._isYoloOwnedBySprint();
    }
    this.attachmentGuard =
      opts.attachmentGuard !== undefined
        ? opts.attachmentGuard
        : new PromptAttachmentGuard({
            doc: this.doc, win: this.win,
            getUploadedRegistry: () => this.injector?.uploadedRegistry || null,
            getPathScope: getLivePathScope,
            shouldBypass: () => this._shouldBypassAttachmentGuard(),
          });
    if (this.attachmentGuard && typeof this.attachmentGuard === "object") {
      if (!this.attachmentGuard.getUploadedRegistry) {
        this.attachmentGuard.getUploadedRegistry = () => this.injector?.uploadedRegistry || null;
      }
      const prevBypass = this.attachmentGuard.shouldBypass;
      this.attachmentGuard.shouldBypass = (evt) =>
        Boolean((typeof prevBypass === "function" && prevBypass(evt)) || this._shouldBypassAttachmentGuard());
    }
  }

  async _handleOpenInEmacs(relPath = null, line = 1, opts = {}) {
    return await QuarantineView.openInEmacs(this, relPath, line, opts);
  }

  async _handleDrawerForceOverwrite(pendingBlockId = null) {
    const targetId = pendingBlockId || this.sprintController?.state?.pendingBlockId || null;
    const allBlocks = (this.turns || []).flatMap((t) =>
      (t?.captureBlocks || []).map((b) => ({ ...b, turnNumber: b.turnNumber || t.turnNumber || 1 }))
    );
    const block =
      (targetId && allBlocks.find((b) => b.blockId === targetId)) ||
      allBlocks.find((b) => this.blockStates.get(b.blockId)?.conflict) ||
      allBlocks.filter((b) => b?.isCaptureBlock && !b.isSprintOnlyBlock && !b.isReadOnlyDiscoveryBlock).at(-1) ||
      null;
    if (!block) {
      this.showNotice("No pending 409 conflict block found to overwrite.", true);
      return;
    }
    const st = this.blockStates.get(block.blockId) || {};
    const autoRunTests =
      block.shouldRunTests !== undefined ? Boolean(block.shouldRunTests) : GemxConfig.shouldRunTestsForCapture(block);
    const overrideOpts = {
      runTests: autoRunTests,
      forceOverwrite: true,
      allowHighRisk: Boolean(st.highRiskBlocked),
    };
    if (st.pendingSource === "quarantine" || this.sprintController?.state?.inQuarantineRepair) {
      await this._handleQuarantinePromote(block, overrideOpts);
    } else {
      await this._handleCaptureApply(block, overrideOpts);
    }
  }

  /** Mounts the isolated Shadow-DOM HUD rail at top:50px right:16px, toasts, and inspector drawer. */
  mount() {
    if (!this.doc || !this.doc.body) return false;
    this.doc.getElementById("wmc-gemx-root")?.remove?.();
    this.hostEl = Object.assign(this.doc.createElement("div"), { id: "wmc-gemx-root" });
    this.hostEl.setAttribute("data-gemx-injected", "1");
    this.shadow = this.hostEl.attachShadow({ mode: "open" });
    this._syncSurfaceHidden(this.hostEl, false);
    this.shadow.appendChild(Object.assign(this.doc.createElement("style"), {
      textContent: `${HUD_STYLES}\n${SprintHudRenderer.getStyles()}\n.gemx-shell { top: 50px; right: 16px; }\n${HudTopRailCompactHelper.getCompactRailStyles()}\n${EmailCardMountAdapter.getStyles()}`,
    }));

    const shell = Object.assign(this.doc.createElement("div"), { className: "gemx-shell" });
    if (shell.style) { shell.style.top = "50px"; shell.style.right = "16px"; }
    const O = "\x3c", C = "\x3c/", lblTag = "la" + "bel";
    shell.innerHTML = [
      `${O}div class="gemx-rail" id="gxRail">`,
      `  ${O}span class="gemx-dot offline" id="gxDot" title="hodo bridge status (127.0.0.1:8766)">${C}span>`,
      `  ${O}span class="gemx-band GREEN" id="gxBand" title="Estimated retained KV-cache context (click to inspect KV & thinking stats)">0 tok${C}span>`,
      `  ${O}span class="gemx-turn-lbl" id="gxTurnLbl" title="Live scroll-synced active turn / total turns">T0/0${C}span>`,
      `  ${O}button class="gx-btn" id="gxBtnTop" title="Scroll to very top of chat (Alt+Home)">⤒${C}button>`,
      `  ${O}button class="gx-btn" id="gxBtnPrev" title="Scroll to top of current/previous prompt at 72px & auto-expand collapsed text (Alt+Up)">◀${C}button>`,
      `  ${O}button class="gx-btn" id="gxBtnReply" title="Jump to current model reply at 72px — press again to advance to next reply (Alt+R)">⬇${C}button>`,
      `  ${O}button class="gx-btn" id="gxBtnNext" title="Next turn prompt at 72px & auto-expand collapsed text (Alt+Down)">▶${C}button>`,
      `  ${O}button class="gx-btn sci" id="gxBtnTriage" title="Stage Track A / Track B scientific-method bug-triage prompt — auto-attaches failed test log if present (Alt+B)">Triage${C}button>`,
      `  ${O}button class="gx-btn" id="gxBtnToc" title="Toggle Turn Table of Contents (Alt+T)">TOC${C}button>`,
      `  ${O}button class="gx-btn" id="gxBtnKv" title="Toggle Chat Token Stats, Thinking Steps & KV-Cache Files (Alt+K)">KV${C}button>`,
      `  ${O}button class="gx-btn" id="gxBtnMin" title="Collapse or expand GemX rail">—${C}button>`,
      `${C}div>`,
      `${O}div class="gemx-toast-viewport" id="gxToastViewport">`,
      `  ${O}div class="gemx-toast" id="gxQuotaToast">${O}span id="gxQuotaMsg">⚠️ Requested thinking effort unavailable${C}span>`,
      `    ${O}button class="gx-btn danger" id="gxBtnSendAnyway" title="Bypass thinking-level check once and submit prompt verbatim (Alt+Shift+Enter)">🚀 Send Anyway${C}button>`,
      `    ${O}button class="gx-btn ok" id="gxBtnStripAndSend" title="Strip leading [HIGH]/[MED] tag in Quill so AGENTS.md does not HARD STOP, then submit">✏️ Strip Gear &amp; Send${C}button>`,
      `    ${O}button class="gx-btn" id="gxBtnDismissQuota" title="Keep prompt and attachments unsent in composer">✕${C}button>${C}div>`,
      `  ${O}div class="gemx-toast" id="gxTestToast">${O}span id="gxTestMsg">⚠️ Unit tests failed${C}span>`,
      `    ${O}button class="gx-btn danger" id="gxBtnAttachTest" title="Attach last_test_output.txt and pre-fill Track A/B triage fix prompt">📎 Attach Log & Fix${C}button>`,
      `    ${O}button class="gx-btn" id="gxBtnDismissTest" title="Dismiss test alert">✕${C}button>${C}div>`,
      `  ${O}div class="gemx-toast" id="gxAbortToast">${O}span id="gxAbortMsg">⚠️ Latest turn aborted${C}span>`,
      `    ${O}button class="gx-btn" id="gxBtnAbortStage" title="Stage continuation prompt with preserved pre-wipe output unsent in composer">🔁 Retry w/ Pre-Wipe Draft${C}button>`,
      `    ${O}button class="gx-btn danger" id="gxBtnAbortSend" title="Send continuation prompt immediately in MED or original gear without duplicating attachments">🚀 Retry w/ Draft &amp; Send${C}button>`,
      `    ${O}button class="gx-btn" id="gxBtnDismissAbort" title="Dismiss aborted-turn retry banner">✕${C}button>${C}div>`,
      `  ${O}div class="gemx-toast info" id="gxNoticeToast">${O}span id="gxNoticeMsg">${C}span>${O}button class="gx-btn" id="gxBtnDismissNotice" title="Dismiss notice">✕${C}button>${C}div>`,
      `${C}div>`,
      `${O}div class="gemx-drawer" id="gxDrawer">`,
      `  ${O}div class="gemx-drawer-hdr">${O}strong id="gxDrawerTitle">GemX Inspector${C}strong>`,
      `    ${O}div class="gemx-drawer-hdr-bar" id="gxDrawerHdrBar" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">`,
      `      ${O}span class="gemx-hdr-ctrl" id="gxKvAutoAttachWrap">${O}${lblTag} for="gxSelAutoAttach" title="Control whether Mode B ATTACH directives require 1-click approval, auto-stage files/prompt, or auto-send">Auto-Attach${C}${lblTag}>`,
      `        ${O}select id="gxSelAutoAttach" title="Off = 1-click button on ATTACH card; Auto-Stage = zero-click attach & prefill without sending; Auto-Send = autonomous attach & send when auto_send is true">`,
      `          ${O}option value="off">Off: 1-Click${C}option>${O}option value="stage">Auto-Stage${C}option>${O}option value="send">Auto-Send${C}option>${C}select>${C}span>`,
      `      ${O}button class="gx-btn" id="gxBtnRefreshBridge" title="Re-sync workspace files & test status from hodo:8766">↻ Sync${C}button>`,
      `      ${O}button class="gx-btn" id="gxBtnCloseDrawer" title="Close drawer">✕${C}button>${C}div>${C}div>`,
      `  ${O}div class="gemx-drawer-body" id="gxDrawerBody">${C}div>${C}div>`,
    ].join("\n");
    this.shadow.appendChild(shell);
    this.doc.body.appendChild(this.hostEl);

    const q = (id) => this.shadow.getElementById(id), railEl = q("gxRail"), toastVp = q("gxToastViewport");
    this.els = {
      shell, rail: railEl, toastViewport: toastVp, dot: q("gxDot"), band: q("gxBand"), turnLbl: q("gxTurnLbl"),
      btnTop: q("gxBtnTop"), btnPrev: q("gxBtnPrev"), btnReply: q("gxBtnReply"), btnNext: q("gxBtnNext"),
      btnTriage: q("gxBtnTriage"), btnToc: q("gxBtnToc"), btnKv: q("gxBtnKv"), btnMin: q("gxBtnMin"),
      quotaToast: q("gxQuotaToast"), quotaMsg: q("gxQuotaMsg"), btnSendAnyway: q("gxBtnSendAnyway"),
      btnStripAndSend: q("gxBtnStripAndSend"), btnDismissQuota: q("gxBtnDismissQuota"),
      testToast: q("gxTestToast"), testMsg: q("gxTestMsg"), btnAttachTest: q("gxBtnAttachTest"), btnDismissTest: q("gxBtnDismissTest"),
      abortToast: q("gxAbortToast"), abortMsg: q("gxAbortMsg"), btnAbortStage: q("gxBtnAbortStage"),
      btnAbortSend: q("gxBtnAbortSend"), btnDismissAbort: q("gxBtnDismissAbort"),
      noticeToast: q("gxNoticeToast"), noticeMsg: q("gxNoticeMsg"), btnDismissNotice: q("gxBtnDismissNotice"),
      drawer: q("gxDrawer"), drawerTitle: q("gxDrawerTitle"), drawerHdrBar: q("gxDrawerHdrBar"), drawerBody: q("gxDrawerBody"),
      autoAttachWrap: q("gxKvAutoAttachWrap"), autoAttachSel: q("gxSelAutoAttach"),
      btnRefreshBridge: q("gxBtnRefreshBridge"), btnCloseDrawer: q("gxBtnCloseDrawer"),
    };
    for (const el of [this.els.quotaToast, this.els.testToast, this.els.abortToast, this.els.noticeToast, this.els.drawer]) this._syncSurfaceHidden(el, true);

    const gateHost = toastVp && typeof toastVp.appendChild === "function" ? toastVp : shell;
    this.compactionGuard?.mountUi?.(this.shadow, gateHost, this.els.quotaToast);
    if (this.sprintRenderer) {
      this.sprintRenderer.shadowRoot = this.shadow;
      if (!this.sprintRenderer.onForceOverwriteConflict) this.sprintRenderer.onForceOverwriteConflict = (bid) => this._handleDrawerForceOverwrite(bid);
      if (railEl && typeof railEl.appendChild === "function") this.sprintRenderer.mountRailControls(railEl, this.els.btnToc);
      if (gateHost && typeof gateHost.appendChild === "function") this.sprintRenderer.mountContextGateBanner(gateHost, this.els.quotaToast);
    }
    if (this.els.autoAttachSel) this.els.autoAttachSel.value = this.autoAttachMode;
    this._bindHudEvents();
    this.loadPersistentSettings().catch(() => {});
    return true;
  }

  _bindHudEvents() {
    this.attachmentGuard?.install?.();
    if (this.doc && typeof this.doc.createElement === "function" && this.els.rail && !this.els.btnIssue) {
      this.els.btnIssue = Object.assign(this.doc.createElement("button"), {
        type: "button", className: "gx-btn", id: "gxBtnIssue", textContent: "Issue",
        title: "Record sanitized UI snapshot, flight ring buffer, and turn diagnostics to @issue:latest — Alt+Shift+B",
      });
    }
    if (this.doc && typeof this.doc.createElement === "function" && this.els.drawerHdrBar && !this.els.autoOpenQuarChk) {
      const wrap = Object.assign(this.doc.createElement("la" + "bel"), {
        className: "gemx-hdr-ctrl", id: "gxAutoOpenQuarWrap",
        title: "Interactive-only: auto-open quarantine ERRORS.txt in Emacs on manual Apply failure (suppressed during YOLO sprints)",
      });
      wrap.style.cursor = "pointer";
      const chk = Object.assign(this.doc.createElement("input"), {
        type: "checkbox", id: "gxChkAutoOpenQuar", checked: Boolean(this.autoOpenQuarantineInEmacs),
      });
      chk.addEventListener("change", () => { this.setAutoOpenQuarantineInEmacs(chk.checked).catch(() => {}); });
      wrap.appendChild(chk);
      wrap.appendChild(Object.assign(this.doc.createElement("span"), { textContent: "Auto-Emacs Quarantine" }));
      if (this.els.btnRefreshBridge?.parentNode === this.els.drawerHdrBar) this.els.drawerHdrBar.insertBefore(wrap, this.els.btnRefreshBridge);
      else this.els.drawerHdrBar.appendChild?.(wrap);
      Object.assign(this.els, { autoOpenQuarWrap: wrap, autoOpenQuarChk: chk });
    }
    if (this.doc && typeof this.doc.createElement === "function" && this.els.quotaToast?.parentNode && !this.els.streamQueueToast) {
      const qToast = Object.assign(this.doc.createElement("div"), { className: "gemx-toast warn", id: "gxStreamQueueToast" });
      const qMsg = Object.assign(this.doc.createElement("span"), { id: "gxStreamQueueMsg", textContent: "⏳ Queued behind active Gemini stream in another tab" });
      const btnSendNow = Object.assign(this.doc.createElement("button"), {
        type: "button", className: "gx-btn ok", id: "gxBtnStreamSendNow", textContent: "⚡ Send Now",
        title: "Override cross-tab stream queue immediately — Alt+Shift+Enter",
      });
      btnSendNow.addEventListener("click", () => {
        if (typeof this._pendingStreamSendNow !== "function") return;
        const fn = this._pendingStreamSendNow;
        this.hideStreamQueueToast();
        Promise.resolve(fn()).catch((err) => this.showNotice(`Stream override error: ${err.message}`, true));
      });
      qToast.appendChild(qMsg);
      qToast.appendChild(btnSendNow);
      this.els.quotaToast.parentNode.insertBefore(qToast, this.els.quotaToast.nextSibling);
      HudToastSurfaceHelper.setToastVisible(qToast, false, this.doc);
      Object.assign(this.els, { streamQueueToast: qToast, streamQueueMsg: qMsg, btnStreamSendNow: btnSendNow });
    }
    this._ensureAbortToastMounted();

    this.els.btnTop.addEventListener("click", () => this.scrollToChatTop());
    this.els.btnPrev.addEventListener("click", () => this.navigateTurn("prev"));
    this.els.btnReply.addEventListener("click", () => this.navigateTurn("replyTop"));
    this.els.btnNext.addEventListener("click", () => this.navigateTurn("next"));
    this.els.btnTriage.addEventListener("click", () => this.triggerBugTriage());
    this.els.turnLbl?.addEventListener("click", () => { this.archiveController?.handleTurnBadgeClick?.().catch(() => {}); });
    this.els.btnIssue?.addEventListener("click", () => {
      this.triggerReportIssue().catch((err) => this.showNotice(`Report Issue error: ${err.message}`, true));
    });
    this.els.band.addEventListener("click", (ev) => { if (ev?.isTrusted !== false) this.toggleDrawer("kv"); });
    this.els.btnToc.addEventListener("click", (ev) => { if (ev?.isTrusted !== false) this.toggleDrawer("toc"); });
    this.els.btnKv.addEventListener("click", (ev) => { if (ev?.isTrusted !== false) this.toggleDrawer("kv"); });
    this.els.btnCloseDrawer.addEventListener("click", (ev) => { if (ev?.isTrusted !== false) this.toggleDrawer(null); });
    this.els.btnMin.addEventListener("click", () => this.toggleCollapsed());
    this.els.autoAttachSel?.addEventListener("change", () => {
      this.setAutoAttachMode(this.els.autoAttachSel.value).then((mode) => this.showNotice(`Auto-Attach mode set to '${mode}'.`, false));
    });
    this.els.btnSendAnyway?.addEventListener("click", () => this.triggerQuotaSendAnyway());
    this.els.btnStripAndSend?.addEventListener("click", () => this.triggerQuotaStripAndSend());
    this.els.btnDismissQuota?.addEventListener("click", () => this.hideQuotaOverrideToast());
    this.els.btnDismissNotice.addEventListener("click", () => HudToastSurfaceHelper.setToastVisible(this.els.noticeToast, false, this.doc));
    this.els.btnDismissTest.addEventListener("click", () => this.acknowledgeTestRun(this.pendingFailedTestMeta).catch(() => {}));
    this.els.btnAttachTest.addEventListener("click", async () => {
      if (!this.injector) return;
      const meta = this.pendingFailedTestMeta, pathname = this.win?.location?.pathname || this._appliedScopePath || "/app";
      const normMeta = meta && typeof meta === "object" ? { ...meta, chat_scope: meta.chat_scope || meta.origin_chat_scope, session_id: meta.session_id || meta.origin_session_id, tab_id: meta.tab_id ?? meta.origin_tab_id } : meta;
      const prov = HudToastSurfaceHelper.resolveTestLogProvenance(normMeta, { pathname, tabId: this.tabId, bridge: this.bridge });
      try {
        this.els.btnAttachTest.disabled = true; this.els.btnAttachTest.textContent = "Attaching…";
        await this.injector.stageLatestTestFailureLog(null, { ...prov, meta, pathname });
        await this.acknowledgeTestRun(meta);
        this.showNotice("Attached last_test_output.txt with Track A/B triage prompt.");
      } catch (err) {
        this.showNotice(`Test log attach error: ${err.message}`, true);
      } finally {
        this.els.btnAttachTest.disabled = false; this.els.btnAttachTest.textContent = "📎 Attach Log & Fix";
      }
    });
    this.els.btnRefreshBridge.addEventListener("click", async () => { await this.pollBridgeStatus(true); this.refreshFromDom(); });
    HudActionsMenuController.installOnHud(this);
    const sm = this.shortcutModal;
    if (sm && !sm._inertWrapped && typeof sm.open === "function" && typeof sm.close === "function") {
      sm._inertWrapped = true;
      const modalEl = () => sm.backdropEl || sm.modalEl || this.shadow?.getElementById?.("gxShortcutModal") || null;
      this._syncSurfaceHidden(modalEl(), !sm.isOpen?.());
      const origOpen = sm.open.bind(sm), origClose = sm.close.bind(sm);
      sm.open = (...a) => { const r = origOpen(...a); this._syncSurfaceHidden(modalEl(), false); return r; };
      sm.close = (...a) => { this._syncSurfaceHidden(modalEl(), true); return origClose(...a); };
    }
    const restoredMode = this.drawerMode || this._loadPersistedDrawerMode();
    if (restoredMode) {
      if (restoredMode === "seed") this.mountSeedControls();
      this._applyDrawerDomState(restoredMode);
      this.renderDrawer();
    }
  }

  /** Surfaces picker or quota override toast for gear locks and downgrades. */
  showQuotaOverrideToast({
    gear = "HIGH", statusCode = "", quotaDowngraded = null, pageState = "",
    activeSummary = "", logMsg = "", onSendAnyway = null, onStripGearAndSend = null,
  } = {}) {
    const rawCode = String(statusCode || "").trim().toUpperCase();
    const effectiveCode = rawCode || (quotaDowngraded === false ? GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI : GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED);
    if (effectiveCode === GemxConfig.PICKER_STATUS.EDITOR_BUSY) {
      this.hideQuotaOverrideToast();
      this.showNotice(logMsg || `⏳ Gemini is still busy (${pageState || "active turn"}) — wait for turn completion before syncing [${gear}].`, false);
      return;
    }
    const isUnverified = effectiveCode === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI;
    const isGearLocked = effectiveCode === GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED;
    this.pendingQuotaOverride = {
      gear, statusCode: effectiveCode, quotaDowngraded: !isUnverified, quotaGearLocked: isGearLocked,
      activeSummary, logMsg, onSendAnyway, onStripGearAndSend,
    };
    HudToastSurfaceHelper.setToastVisible(this.els.noticeToast, false, this.doc);
    if (!this.els.quotaToast || !this.els.quotaMsg) return;
    const cleanSummary = activeSummary && activeSummary !== "none detected" ? activeSummary : "";
    this.els.quotaMsg.textContent = isUnverified
      ? `⚙️ [${gear}] picker unverified (${cleanSummary || "picker UI unverified"}) — prompt & attachments held unsent.`
      : isGearLocked
      ? `🔒 [${gear}] gear locked near quota limit (${cleanSummary || "94% reservation cliff"}) — prompt & attachments held unsent.`
      : `⚠️ [${gear}] quota-downgraded (${cleanSummary || "quota-downgraded UI"}) — prompt & attachments held unsent.`;
    if (logMsg) this.els.quotaMsg.title = logMsg;
    this.els.quotaToast.classList?.toggle?.("warn", isUnverified);
    HudToastSurfaceHelper.syncQuotaDumpDomButton(this, isUnverified);
    HudToastSurfaceHelper.setToastVisible(this.els.quotaToast, true, this.doc);
  }

  /** Displays the cross-tab active-stream queue banner with a 1-click Send Now override button. */
  showStreamQueueToast({ activeTabIds = [], onSendNow = null } = {}) {
    this._pendingStreamSendNow = typeof onSendNow === "function" ? onSendNow : null;
    const tabLbl = Array.isArray(activeTabIds) && activeTabIds.length > 0 ? `Tab #${activeTabIds.join(", #")}` : "another tab";
    const copy = `⏳ Queued behind active Gemini stream in ${tabLbl}`;
    if (this.els && this.els.streamQueueToast && this.els.streamQueueMsg) {
      this.els.streamQueueMsg.textContent = copy;
      HudToastSurfaceHelper.setToastVisible(this.els.streamQueueToast, true, this.doc);
    } else {
      this.showNotice(`${copy} (Alt+Shift+Enter to Send Now).`, false);
    }
  }

  /** Hides the cross-tab active-stream queue banner and clears pending override callbacks. */
  hideStreamQueueToast() {
    this._pendingStreamSendNow = null;
    HudToastSurfaceHelper.setToastVisible(this.els?.streamQueueToast, false, this.doc);
  }

  /** Hides any visible quota/picker override toast and clears pending override callbacks. */
  hideQuotaOverrideToast() {
    this.pendingQuotaOverride = null;
    if (this.els.quotaToast) {
      HudToastSurfaceHelper.setToastVisible(this.els.quotaToast, false, this.doc);
      this.els.quotaToast.classList?.remove?.("warn");
    }
  }

  /** Executes the 1-click Send Anyway override handler on the active picker/quota toast. */
  async triggerQuotaSendAnyway() {
    if (!this.pendingQuotaOverride || typeof this.pendingQuotaOverride.onSendAnyway !== "function") {
      return false;
    }
    const handler = this.pendingQuotaOverride.onSendAnyway;
    try {
      if (this.els.btnSendAnyway) this.els.btnSendAnyway.disabled = true;
      if (this.els.btnStripAndSend) this.els.btnStripAndSend.disabled = true;
      this.hideQuotaOverrideToast();
      await handler();
      return true;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      this.showNotice(`Send Anyway error: ${msg}`, true);
      return true;
    } finally {
      if (this.els.btnSendAnyway) this.els.btnSendAnyway.disabled = false;
      if (this.els.btnStripAndSend) this.els.btnStripAndSend.disabled = false;
    }
  }

  /** Executes the 1-click Strip Gear & Send override handler on the active picker/quota toast. */
  async triggerQuotaStripAndSend() {
    if (
      !this.pendingQuotaOverride ||
      typeof this.pendingQuotaOverride.onStripGearAndSend !== "function"
    ) {
      return false;
    }
    const handler = this.pendingQuotaOverride.onStripGearAndSend;
    try {
      if (this.els.btnSendAnyway) this.els.btnSendAnyway.disabled = true;
      if (this.els.btnStripAndSend) this.els.btnStripAndSend.disabled = true;
      this.hideQuotaOverrideToast();
      await handler();
      return true;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      this.showNotice(`Strip Gear & Send error: ${msg}`, true);
      return true;
    } finally {
      if (this.els.btnSendAnyway) this.els.btnSendAnyway.disabled = false;
      if (this.els.btnStripAndSend) this.els.btnStripAndSend.disabled = false;
    }
  }

  /** Stages a Track B scientific bug-triage prompt (and failed test log if present) in composer. */
  async triggerBugTriage() {
    if (!this.injector) return;
    try {
      if (this.els.btnTriage) this.els.btnTriage.disabled = true;
      const myScope = String((this.bridge?.getChatScope?.() || this.bridge?.chatScope) || this.win?.location?.pathname || "").trim();
      const res = await this.injector.stageBugTriageInComposer({
        chatScope: myScope || null, tabId: this.tabId ?? null, sessionId: this.sessionId || null,
        turns: this.turns, kvLedger: this.ledger, doc: this.doc,
      });
      const lastTurnNum = this.turns.length > 0 ? Number(this.turns[this.turns.length - 1]?.turnNumber) || 1 : 1;
      const chips = res?.fileSpecs || (res?.attachedLog && res?.attachedLogName ? [res.attachedLogName] : []);
      if (res?.prompt) StagedDraftRevoker.recordAutoStagedDraft(this, { turnNumber: lastTurnNum, reason: "bug_triage", promptText: res.prompt, fileSpecs: chips });
      if (res && (res.attachedLog || res.inlinedLog || res.deduplicatedLog)) {
        await this.acknowledgeTestRun(res.meta || this.pendingFailedTestMeta);
        this.showNotice(res.inlinedLog ? "Staged [HIGH] Track B triage prompt with inline failure log." : "Staged [HIGH] Track B scientific-method triage prompt + last_test_output.txt.");
      } else {
        this.showNotice("Staged [HIGH] Track B scientific-method bug-triage prompt in composer.");
      }
    } catch (err) {
      this.showNotice(`Bug triage stage error: ${err.message}`, true);
    } finally {
      if (this.els.btnTriage) this.els.btnTriage.disabled = false;
    }
  }

  /** Auto-dismiss the failed-test toast and optionally ack on server. */
  dismissTestFailureToast(opts = {}) {
    if (HudToastSurfaceHelper.shouldKeepTestFailureToast(this, opts)) return false;
    const meta = opts?.meta || this.pendingFailedTestMeta || null;
    const mtime = Number(meta?.mtime) || 0, runId = Math.max(0, Math.trunc(Number(meta?.test_run_id ?? meta?.testRunId) || 0));
    if (mtime > 0) this.dismissedTestMtime = Math.max(this.dismissedTestMtime || 0, mtime);
    if (runId > 0) this.dismissedTestRunId = Math.max(this.dismissedTestRunId || 0, runId);
    HudToastSurfaceHelper.setToastVisible(this.els?.testToast, false, this.doc);
    const res = SprintRecoveryCleaner.dismissTestFailureToast(this, { ...opts, ackServer: false, force: true });
    if (opts?.ackServer === true && meta) this.acknowledgeTestRun(meta).catch(() => {});
    return res;
  }

  /** Acknowledge a failed test run locally and via POST /ack-test-run. */
  async acknowledgeTestRun(meta = this.pendingFailedTestMeta) {
    const normMeta = meta && typeof meta === "object" ? { ...meta, chat_scope: meta.chat_scope || meta.origin_chat_scope, session_id: meta.session_id || meta.origin_session_id, tab_id: meta.tab_id ?? meta.origin_tab_id } : meta;
    this.dismissTestFailureToast({ meta, ackServer: false, force: true });
    if (typeof this.bridge?.ackTestRun === "function") {
      const payload = HudToastSurfaceHelper.resolveTestLogProvenance(normMeta, { pathname: this.win?.location?.pathname || this._appliedScopePath, tabId: this.tabId, bridge: this.bridge });
      try { await this.bridge.ackTestRun(payload); } catch (_) {}
    }
    return true;
  }

  /** Captures a sanitized <= 16 KB UI skeleton snapshot and saves it via POST /ui-snapshot (Alt+Shift+D). */
  async triggerUiSnapshot(reason = "manual_snap_ui") {
    const effReason = String((reason && typeof reason === "object" ? reason.reason : reason) || "manual_snap_ui").trim() || "manual_snap_ui";
    let snapshot = null;
    if (typeof this.runtimeMessenger === "function") {
      try {
        const res = await this.runtimeMessenger({ type: GemxConfig.MSG.CAPTURE_UI_SNAPSHOT, reason: effReason });
        if (res && res.ok && res.snapshot && typeof res.snapshot === "object") snapshot = res.snapshot;
      } catch (_) {}
    }
    if (!snapshot) {
      snapshot = { reason: effReason, turnCount: this.turns.length, contextBand: (this.ledger && this.ledger.band) || "GREEN", nodes: [] };
    }
    if (!this.bridge || typeof this.bridge.saveUiSnapshot !== "function") {
      this.showNotice("hodo bridge unavailable for UI snapshot.", true);
      return { ok: false, snapshot };
    }
    const saveRes = await this.bridge.saveUiSnapshot(snapshot, { reason: effReason });
    if (!saveRes || !saveRes.ok) {
      const errMsg = (saveRes && saveRes.error) || "UI snapshot save failed.";
      this.showNotice(`Snap UI failed: ${errMsg}`, true);
      return { ok: false, error: errMsg };
    }
    const relPath = (saveRes.data && saveRes.data.rel_path) || "tasks/data/ui_snapshots/";
    this.showNotice(`📸 Saved UI snapshot -> ${relPath}`, false);
    return { ok: true, relPath, snapshot, data: saveRes.data };
  }

  /** Records a sanitized black-box diagnostic issue bundle via POST /report-issue (Alt+Shift+B). */
  async triggerReportIssue(note = "") {
    let diag = null;
    if (typeof this.runtimeMessenger === "function") {
      try {
        const dRes = await this.runtimeMessenger({
          type: GemxConfig.MSG.CAPTURE_ISSUE_DIAGNOSTICS,
          reason: "report_issue",
        });
        if (dRes && dRes.ok) {
          diag = dRes;
        }
      } catch (_) {}
    }

    const consoleErrors = Array.isArray(this.recentConsoleErrors)
      ? this.recentConsoleErrors.slice(-20)
      : [];
    const lastTurn = this.turns.length > 0 ? this.turns[this.turns.length - 1] : null;
    if (lastTurn && lastTurn.failureVerdict && lastTurn.failureVerdict.isFailed) {
      consoleErrors.push(
        `Turn #${lastTurn.turnNumber} failure: ${lastTurn.failureVerdict.reasonLabel || lastTurn.failureVerdict.reasonCode}`
      );
    }

    const activeSprintId =
      this.sprintController && this.sprintController.state
        ? (this.sprintController.state.plan &&
            this.sprintController.state.plan.sprint_id) ||
          (this.sprintController.state.seedManifest &&
            this.sprintController.state.seedManifest.sprint_id) ||
          null
        : null;

    const extraContext = {
      turn_count: this.turns.length,
      context_tokens: (this.ledger && this.ledger.effectiveContextTokens) || 0,
      context_band: (this.ledger && this.ledger.band) || "GREEN",
      bridge_online: Boolean(this.bridgeOnline),
      sprint_status:
        (this.sprintController && this.sprintController.state.status) || "IDLE",
      account_email:
        (diag && diag.accountIdentity && diag.accountIdentity.email) || null,
    };

    if (!this.bridge || typeof this.bridge.reportIssue !== "function") {
      this.showNotice("hodo bridge unavailable for Report Issue.", true);
      return { ok: false };
    }

    const repRes = await this.bridge.reportIssue({
      note: String(note || "Reported from GemX HUD"),
      source: "gemx-hud",
      sprintId: activeSprintId,
      pageState: (diag && diag.pageState) || "IDLE",
      uiSnapshot:
        (diag && diag.uiSnapshot) || {
          reason: "report_issue_fallback",
          turnCount: this.turns.length,
          nodes: [],
        },
      flightEvents: (diag && diag.flightEvents) || [],
      consoleErrors,
      extraContext,
    });

    if (!repRes || !repRes.ok) {
      const errMsg = (repRes && repRes.error) || "Report Issue failed.";
      this.showNotice(`Report Issue failed: ${errMsg}`, true);
      return { ok: false, error: errMsg };
    }

    const relPath =
      (repRes.data && repRes.data.rel_path) || "tasks/data/issues/LATEST_ISSUE.txt";
    this.showNotice(
      `🧾 Issue bundle recorded -> @issue:latest (${relPath})`,
      false
    );
    return {
      ok: true,
      shorthand: "@issue:latest",
      relPath,
      data: repRes.data,
    };
  }

  /** Forwards MV3 background heartbeat wake ticks into SprintRuntimeCoordinator or SprintController. */
  async onSprintHeartbeatTick(msg = {}) {
    if (typeof this.runtimeCoordinator?.handleHeartbeatTick === "function") {
      return await this.runtimeCoordinator.handleHeartbeatTick(msg);
    }
    if (typeof this.sprintController?.onHeartbeatTick === "function") {
      return await this.sprintController.onHeartbeatTick(msg);
    }
    this.refreshFromDom();
    return { ok: true };
  }

  /** Promotes a GemX-staged sprint prompt on native Submit or pauses Auto-Sprint on manual send. */
  notifyManualUserSend(promptText = "") {
    if (!this.sprintController) return false;
    if (this.sprintController.promoteStagedComposerSend?.(promptText)) { this._syncSprintHud(); return false; }
    const paused = this.sprintController.pauseForManualUserSend(promptText);
    if (paused) {
      this._syncSprintHud();
      this.showNotice("⏸ Auto-Sprint paused because a manual prompt was submitted.", false);
    }
    return paused;
  }

  /** Seeds a fresh tab with either a multi-batch SPRINT plan or a Stage-0 discovery seed. */
  async seedSprintState(seedState = {}) {
    if (!this.sprintController) return false;
    const src = seedState && typeof seedState === "object" ? seedState : {};
    const isSeedLaunch = Boolean(
      !src.plan && (src.seedManifest || src.seed || src.payload)
    );

    const res =
      isSeedLaunch && typeof this.sprintController.seedDiscoveryFromLaunch === "function"
        ? await this.sprintController.seedDiscoveryFromLaunch(src)
        : await this.sprintController.seedStateFromHandoff(src);

    if (!src.sent) {
      const rawStatus = String(src.statusCode || "").trim().toUpperCase();
      const effStatus =
        rawStatus ||
        (src.quotaDowngraded ? GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED : "");
      const gear =
        src.nextGear ||
        src.gear ||
        (src.seedManifest && src.seedManifest.gear) ||
        "MED";

      if (effStatus === GemxConfig.PICKER_STATUS.EDITOR_BUSY) {
        const pageLbl = src.pageState || "busy";
        const busyNote =
          src.logMsg ||
          `⏳ Sprint handoff staged unsent because Gemini tab was ${pageLbl} — click Resume when idle.`;
        this.showNotice(busyNote, false);
      } else if (
        effStatus === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED ||
        effStatus === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI ||
        src.quotaDowngraded
      ) {
        this.showQuotaOverrideToast({
          gear,
          statusCode: effStatus,
          quotaDowngraded: Boolean(
            src.quotaDowngraded ||
              effStatus === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED
          ),
          pageState: src.pageState || "",
          activeSummary: src.activeSummary || "",
          logMsg: src.logMsg || "",
          onSendAnyway: async () => {
            await this.sprintController.resumeFromQuotaOverride(false);
          },
          onStripGearAndSend: async () => {
            await this.sprintController.resumeFromQuotaOverride(true);
          },
        });
      }
    }

    this.refreshFromDom();
    return res;
  }

  /** Collapses or expands the top-right GemX HUD rail. */
  toggleCollapsed() {
    this.collapsed = !this.collapsed;
    const hideList = [
      this.els.turnLbl, this.els.btnTop, this.els.btnPrev, this.els.btnReply,
      this.els.btnNext, this.els.btnTriage, this.els.btnToc, this.els.btnKv,
    ];
    for (const el of hideList) {
      if (el) el.style.display = this.collapsed ? "none" : "";
    }
    if (this.els.btnMin) this.els.btnMin.textContent = this.collapsed ? "+" : "—";
    this._syncSurfaceHidden(this.hostEl, false);
    this._syncSprintHud();
    if (this.collapsed) this.toggleDrawer(null);
  }

  /** Displays an informational or error toast banner under the GemX HUD rail. */
  showNotice(message, isError = false, actionSpec = null) {
    if (!this.els.noticeToast) return;
    this.els.noticeMsg.textContent = String(message || "");
    this.els.noticeToast.querySelector?.("#gxBtnNoticeOverride")?.remove?.();
    if (actionSpec?.label && typeof actionSpec.onClick === "function" && typeof this.doc?.createElement === "function") {
      const btn = Object.assign(this.doc.createElement("button"), { type: "button", className: "gx-btn warn", id: "gxBtnNoticeOverride", textContent: String(actionSpec.label) });
      btn.addEventListener("click", () => { btn.remove?.(); actionSpec.onClick(); });
      this._insertAfterNode(this.els.noticeToast, this.els.noticeMsg, btn);
    }
    this.els.noticeToast.classList.toggle("info", !isError);
    HudToastSurfaceHelper.setToastVisible(this.els.noticeToast, true, this.doc);
  }

  /** Mounts 3-Tier Quick-Seed button, phase hooks, and SprintRuntimeCoordinator ergonomics. */
  mountSeedControls(seedRenderer = null) {
    if (seedRenderer) this.seedRenderer = seedRenderer;
    this._ensureBridgePhaseHook();
    if (!this.runtimeCoordinator) {
      this.runtimeCoordinator = new SprintRuntimeCoordinator({ hud: this, storage: this.chromeStorage });
    }
    this.runtimeCoordinator.install?.();
    if (this.runtimeMessenger) {
      for (const target of [
        this.injector,
        this.seedRenderer,
        this.probeController,
        this.readController,
        this.execController,
        this.attachController,
        this.sprintController,
        this.sprintRenderer,
      ]) {
        if (target) target.runtimeMessenger = this.runtimeMessenger;
      }
    }
    if (!this.els?.rail || !this.doc) return null;
    if (typeof this.seedRenderer?.mountRailButton === "function") {
      if (this.shadow?.appendChild && !this._seedStylesMounted && typeof this.doc.createElement === "function") {
        const css = this.seedRenderer.constructor?.getStyles?.() || "";
        if (css) this.shadow.appendChild(Object.assign(this.doc.createElement("style"), { textContent: css }));
        this._seedStylesMounted = true;
      }
      return (this.els.btnSeed = this.seedRenderer.mountRailButton(this.els.rail, this.els.btnToc, (m) => this.toggleDrawer(m)));
    }
    if (!this.els.btnSeed && typeof this.doc.createElement === "function") {
      const btn = Object.assign(this.doc.createElement("button"), {
        type: "button", className: "gx-btn", id: "gxBtnSeed",
        textContent: GemxConfig.UI_LABELS?.RAIL_SEED || "Seed", title: "Toggle 3-Tier Quick-Seed Launcher",
      });
      btn.addEventListener("click", () => this.toggleDrawer("seed"));
      if (this.els.btnToc?.parentNode === this.els.rail) this.els.rail.insertBefore(btn, this.els.btnToc);
      else this.els.rail.appendChild?.(btn);
      this.els.btnSeed = btn;
    }
    return this.els.btnSeed || null;
  }

  _ensureBridgePhaseHook() {
    if (!this.bridge || this._phaseHookedBridge === this.bridge) return;
    this._phaseHookedBridge = this.bridge;
    this._inFlightApplyCount = this._inFlightApplyCount || 0;
    for (const fnName of ["ingestCapture", "applyQuarantine", "runTests"]) {
      const orig = this.bridge[fnName];
      if (typeof orig !== "function") continue;
      this.bridge[fnName] = async (...args) => {
        this._inFlightApplyCount = (this._inFlightApplyCount || 0) + 1;
        this._syncInFlightStatusPoller();
        try { return await orig.apply(this.bridge, args); } finally {
          this._inFlightApplyCount = Math.max(0, (this._inFlightApplyCount || 1) - 1);
          this._syncInFlightStatusPoller();
        }
      };
    }
  }

  _syncInFlightStatusPoller() {
    if ((this._inFlightApplyCount || 0) <= 0) {
      this.stopInFlightPhasePolling();
      return;
    }
    if (this._inFlightPollTimer) return;
    const setInt = this.win?.setInterval ? this.win.setInterval.bind(this.win) : setInterval;
    const ms = GemxConfig.BRIDGE?.IN_FLIGHT_POLL_INTERVAL_MS || GemxConfig.IN_FLIGHT_POLL_INTERVAL_MS || 400;
    this._inFlightPollTimer = setInt(() => {
      if ((this._inFlightApplyCount || 0) <= 0) {
        this.stopInFlightPhasePolling();
        return Promise.resolve();
      }
      if (this._inFlightPollBusy) return this._inFlightPollPromise || Promise.resolve();
      this._inFlightPollBusy = true;
      this._inFlightPollPromise = Promise.resolve(this.pollBridgeStatus(false))
        .catch(() => {})
        .finally(() => {
          this._inFlightPollBusy = false;
          this._inFlightPollPromise = null;
          if ((this._inFlightApplyCount || 0) <= 0) this.stopInFlightPhasePolling();
        });
      return this._inFlightPollPromise;
    }, ms);
    this._inFlightPollTimer?.unref?.();
  }

  /** Stops the fast 400ms in-flight GET /status phase poller when mutations finish. */
  stopInFlightPhasePolling() {
    if (!this._inFlightPollTimer) return;
    const clrInt = this.win?.clearInterval ? this.win.clearInterval.bind(this.win) : clearInterval;
    clrInt(this._inFlightPollTimer);
    this._inFlightPollTimer = null;
  }

  /** Opens, switches, or closes the GemX inspector drawer (seed, sprint, toc, or kv). */
  toggleDrawer(mode) {
    this.mountSeedControls();
    const nextMode = !mode || this.drawerMode === mode ? null : String(mode).trim().toLowerCase();
    this._applyDrawerDomState(nextMode);
    this._persistDrawerMode(this.drawerMode);
    if (this.drawerMode) this.renderDrawer();
  }

  /** Scrolls the active Gemini conversation container to the very top (0px). */
  scrollToChatTop() {
    const firstTurn = this.turns[0] || null;
    const probeEl =
      (firstTurn && (firstTurn.userEl || firstTurn.responseEl)) ||
      (this.doc && typeof this.doc.querySelector === "function"
        ? this.doc.querySelector(
            "user-query, model-response, chat-window-content, infinite-scroller"
          )
        : null);

    const scroller = probeEl ? this._findScrollContainer(probeEl) : null;
    if (scroller) {
      if (typeof scroller.scrollTo === "function") {
        scroller.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        scroller.scrollTop = 0;
      }
    }
    if (this.win && typeof this.win.scrollTo === "function") {
      this.win.scrollTo({ top: 0, behavior: "smooth" });
    }
    this.lastAlignedOffsetPx = 0;
    this.activeTurnIndex = this.turns.length > 0 ? 0 : -1;
    this._updateRailSummary();
  }

  _detectTurnNearViewport() {
    if (this.turns.length === 0) return -1;
    const vh = (this.win && Number(this.win.innerHeight)) || 900;
    const readingLine = PROMPT_TOP_OFFSET_PX + 24;

    for (let i = 0; i < this.turns.length; i++) {
      const uRect =
        this.turns[i].userEl && typeof this.turns[i].userEl.getBoundingClientRect === "function"
          ? this.turns[i].userEl.getBoundingClientRect()
          : null;
      const rRect =
        this.turns[i].responseEl &&
        typeof this.turns[i].responseEl.getBoundingClientRect === "function"
          ? this.turns[i].responseEl.getBoundingClientRect()
          : null;
      const top = Math.min(uRect ? uRect.top : 99999, rRect ? rRect.top : 99999);
      const bottom = Math.max(uRect ? uRect.bottom : -9999, rRect ? rRect.bottom : -9999);
      if (top <= readingLine && bottom >= readingLine) {
        return i;
      }
    }

    for (let i = 0; i < this.turns.length; i++) {
      const uRect =
        this.turns[i].userEl && typeof this.turns[i].userEl.getBoundingClientRect === "function"
          ? this.turns[i].userEl.getBoundingClientRect()
          : null;
      const rRect =
        this.turns[i].responseEl &&
        typeof this.turns[i].responseEl.getBoundingClientRect === "function"
          ? this.turns[i].responseEl.getBoundingClientRect()
          : null;
      const bottom = Math.max(uRect ? uRect.bottom : -9999, rRect ? rRect.bottom : -9999);
      const top = Math.min(uRect ? uRect.top : 99999, rRect ? rRect.top : 99999);
      if (bottom > PROMPT_TOP_OFFSET_PX && top < vh * 0.75) {
        return i;
      }
    }

    for (let i = this.turns.length - 1; i >= 0; i--) {
      const target = this.turns[i].userEl || this.turns[i].responseEl;
      if (target && typeof target.getBoundingClientRect === "function") {
        if (target.getBoundingClientRect().top <= 240) return i;
      }
    }
    return 0;
  }

  _isTurnCurrentlyOnScreen(idx) {
    if (idx < 0 || idx >= this.turns.length) return false;
    const vh = (this.win && Number(this.win.innerHeight)) || 900;
    const t = this.turns[idx];
    for (const el of [t.userEl, t.responseEl]) {
      if (el && typeof el.getBoundingClientRect === "function") {
        const r = el.getBoundingClientRect();
        if (r.bottom > 40 && r.top < vh - 40) return true;
      }
    }
    return false;
  }

  /** Synchronizes activeTurnIndex and the T<k>/<N> HUD rail badge with viewport scroll position. */
  syncActiveTurnFromScroll() {
    if (this.turns.length === 0) return -1;
    const detected = this._detectTurnNearViewport();
    if (detected >= 0 && detected !== this.activeTurnIndex) {
      this.activeTurnIndex = detected;
      this._updateRailSummary();
    }
    return this.activeTurnIndex;
  }

  _findScrollContainer(el) {
    if (!this.win || typeof this.win.getComputedStyle !== "function") return null;
    let cur = el ? el.parentElement : null;
    while (
      cur &&
      cur !== (this.doc && this.doc.body) &&
      cur !== (this.doc && this.doc.documentElement)
    ) {
      const st = this.win.getComputedStyle(cur);
      if (
        st &&
        /(auto|scroll|overlay)/i.test(st.overflowY || "") &&
        cur.scrollHeight > cur.clientHeight + 4
      ) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  _scrollElementToTopOffset(targetEl, offsetPx = PROMPT_TOP_OFFSET_PX) {
    if (!targetEl) return;
    this.lastAlignedOffsetPx = offsetPx;

    if (typeof targetEl.getBoundingClientRect === "function") {
      const rect = targetEl.getBoundingClientRect();
      const scroller = this._findScrollContainer(targetEl);
      if (scroller && typeof scroller.scrollTo === "function") {
        const scrollerRect = scroller.getBoundingClientRect();
        const delta = rect.top - scrollerRect.top - offsetPx;
        this.lastScrollDeltaPx = delta;
        scroller.scrollTo({
          top: Math.max(0, scroller.scrollTop + delta),
          behavior: "smooth",
        });
        return;
      }
      if (this.win && typeof this.win.scrollBy === "function") {
        const delta = rect.top - offsetPx;
        this.lastScrollDeltaPx = delta;
        this.win.scrollBy({ top: delta, behavior: "smooth" });
        return;
      }
    }

    if (typeof targetEl.scrollIntoView === "function") {
      targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  _sleepMs(ms) {
    const delay = Math.max(0, Number(ms) || 0);
    const sched = typeof this.win?.setTimeout === "function" ? this.win.setTimeout.bind(this.win) : setTimeout;
    if (this.doc?.hidden === true && delay >= 5 && typeof this.runtimeMessenger === "function") {
      return Promise.resolve(this.runtimeMessenger({ type: GemxConfig.MSG.SLEEP_MS, ms: delay })).catch(
        () => new Promise((r) => sched(r, delay))
      );
    }
    return new Promise((r) => sched(r, delay));
  }

  /** Navigates to top, prev prompt, next prompt, or replyTop at 72px offset. */
  navigateTurn(direction) {
    if (this.turns.length === 0) return;
    if (direction === "top") {
      this.scrollToChatTop();
      return;
    }
    if (this.activeTurnIndex < 0 || this.activeTurnIndex >= this.turns.length || !this._isTurnCurrentlyOnScreen(this.activeTurnIndex)) {
      this.activeTurnIndex = this._detectTurnNearViewport();
    }

    const curTurn = this.turns[this.activeTurnIndex];

    if (direction === "replyTop") {
      const rRect = curTurn?.responseEl?.getBoundingClientRect?.() || null;
      const replyBelowReadingLine = Boolean(rRect && rRect.top > PROMPT_TOP_OFFSET_PX + 28);
      const replyIdx = GemxHudView.computeReplyTargetTurnIndex(this.turns, this.activeTurnIndex, replyBelowReadingLine);
      if (replyIdx < 0) return;
      this.activeTurnIndex = replyIdx;
      const replyTurn = this.turns[replyIdx];
      this._scrollElementToTopOffset(replyTurn?.responseEl || replyTurn?.userEl || null, PROMPT_TOP_OFFSET_PX);
      this._updateRailSummary();
      return;
    }

    const uRect = curTurn?.userEl?.getBoundingClientRect?.() || null;
    const promptScrolledAboveTop = Boolean(uRect && uRect.top < PROMPT_TOP_OFFSET_PX - 40);
    const nextIdx = GemxHudView.computeScrollTargetTurnIndex(this.turns, this.activeTurnIndex, direction, promptScrolledAboveTop);
    if (nextIdx < 0) return;
    this.activeTurnIndex = nextIdx;
    const targetTurn = this.turns[nextIdx];

    let didExpand = false;
    if ((direction === "next" || direction === "prev") && targetTurn?.userEl) {
      didExpand = TurnAndThoughtInspector.expandUserPromptIfCollapsed(targetTurn.userEl, this.doc);
    }

    const scrollEl = targetTurn.userEl || targetTurn.responseEl;
    this._scrollElementToTopOffset(scrollEl, PROMPT_TOP_OFFSET_PX);
    if (didExpand && (this.doc?.hidden === true || typeof this.win?.setTimeout === "function")) {
      this._sleepMs(60).then(() => {
        this._scrollElementToTopOffset(scrollEl, PROMPT_TOP_OFFSET_PX);
      });
    }
    this._updateRailSummary();
  }

  /** Formats a compact human-readable phase timing breakdown from POST /ingest timings_ms. */
  static formatTimingsSummary(timingsMs = null, clientRttMs = null) {
    if (!timingsMs || typeof timingsMs !== "object") return "";
    const total = Number(timingsMs.total_ms);
    if (!Number.isFinite(total) || total < 0) return "";

    const fmtDur = (ms) => {
      const val = Math.max(0, Math.round(Number(ms) || 0));
      return val >= 1000 ? `${(val / 1000).toFixed(2)}s` : `${val}ms`;
    };

    const details = [];
    if ((Number(timingsMs.queued_ms) || 0) >= 5) details.push(`queue ${fmtDur(timingsMs.queued_ms)}`);
    if ((Number(timingsMs.write_ms) || 0) > 0) details.push(`write ${fmtDur(timingsMs.write_ms)}`);
    if ((Number(timingsMs.symbol_index_ms) || 0) > 0) details.push(`sym ${fmtDur(timingsMs.symbol_index_ms)}`);
    if ((Number(timingsMs.interface_inventory_ms) || 0) > 0) details.push(`idx ${fmtDur(timingsMs.interface_inventory_ms)}`);
    if ((Number(timingsMs.bundle_ms) || 0) > 0) details.push(`bundle ${fmtDur(timingsMs.bundle_ms)}`);
    if ((Number(timingsMs.test_ms) || 0) > 0) details.push(`test ${fmtDur(timingsMs.test_ms)}`);
    if (clientRttMs !== null && clientRttMs !== undefined && Number.isFinite(Number(clientRttMs))) {
      details.push(`rtt ${fmtDur(clientRttMs)}`);
    }
    const detailSuffix = details.length > 0 ? ` [${details.join(", ")}]` : "";
    return `⏱ ${fmtDur(total)}${detailSuffix}`;
  }

  _doesTestMetaMatchTabScope(meta) {
    if (!meta || typeof meta !== "object") return false;
    const originScope = String(meta.origin_chat_scope || "").trim();
    const myScope = String(
      (typeof this.bridge?.getChatScope === "function" ? this.bridge.getChatScope() : this.bridge?.chatScope) ||
        this.win?.location?.pathname || ""
    ).trim();
    if (!originScope || !myScope || originScope !== myScope) return false;
    if (/^(?:\/u\/\d+)?\/app\/?$/i.test(myScope)) {
      const originTab = meta.origin_tab_id !== undefined && meta.origin_tab_id !== null && meta.origin_tab_id !== "" ? String(meta.origin_tab_id) : "";
      const myRawTab = this.tabId ?? this.bridge?.tabId ?? this.sprintController?.tabId ?? null;
      const myTab = myRawTab !== undefined && myRawTab !== null && myRawTab !== "" ? String(myRawTab) : "";
      if (originTab && myTab && originTab !== myTab) return false;
      const originSession = String(meta.origin_session_id || "").trim();
      const mySession = String(this.sessionId || this.bridge?.sessionId || (myTab ? `gemx:${myTab}` : "")).trim();
      if (originSession && mySession && originSession !== mySession) return false;
    }
    return true;
  }

  _isTestRunScopedToCurrentTab(meta) {
    return Boolean(meta && typeof meta === "object" && meta.ok === false && meta.acknowledged !== true && this._doesTestMetaMatchTabScope(meta));
  }

  _syncActiveBridgeOperation(activeOp = null) {
    this.activeBridgeOperation = activeOp && typeof activeOp === "object" ? activeOp : null;
    this._syncInFlightStatusPoller();
    if (!this.activeBridgeOperation) return;

    const routeLbl = String(this.activeBridgeOperation.route || "/ingest");
    const phaseLbl = String(this.activeBridgeOperation.phase || "running");
    const elapsedSec = (Math.max(0, Number(this.activeBridgeOperation.elapsed_ms) || 0) / 1000).toFixed(1);
    const liveBadge = `⏳ ${routeLbl} · ${phaseLbl} (${elapsedSec}s)…`;

    let updatedAnyBusyBlock = false;
    for (const [blockId, st] of this.blockStates.entries()) {
      if (st && st.busy) {
        this.blockStates.set(blockId, { ...st, badgeText: liveBadge, badgeTone: "info" });
        updatedAnyBusyBlock = true;
      }
    }
    if (updatedAnyBusyBlock) this._decorateCaptureBlocks();
  }

  _hasActiveGemxSelection() {
    return SelectionGuard.hasActiveGemxSelection(this.doc, this.shadow || null, this.win || null);
  }

  _ensureSelectionClearListener() {
    if (this._selectionClearListenerBound || typeof this.doc?.addEventListener !== "function") return;
    this._selectionClearListenerBound = true;
    this._onDocSelectionChange = () => {
      if (this._hasActiveGemxSelection()) {
        this._hadActiveGemxSelection = true;
        return;
      }
      if (this._selectionFreezePending || this._hadActiveGemxSelection) {
        this._selectionFreezePending = false;
        this._hadActiveGemxSelection = false;
        this._flushDeferredSelectionRefresh();
      }
    };
    this.doc.addEventListener("selectionchange", this._onDocSelectionChange);
  }

  _flushDeferredSelectionRefresh() {
    if (this._hasActiveGemxSelection()) {
      this._selectionFreezePending = true;
      return false;
    }
    this._selectionFreezePending = false;
    this._decorateCaptureBlocks({ force: true });
    this._decorateAbortedTurns({ force: true });
    if (this.drawerMode) this.renderDrawer();
    return true;
  }

  _syncViewsAfterRefresh(runAutoHooks) {
    StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ hud: this, trigger: "dom_mount" });
    this._ensureSelectionClearListener();
    this._updateRailSummary();
    if (this._hasActiveGemxSelection()) {
      Object.assign(this, { _selectionFreezePending: true, _hadActiveGemxSelection: true });
      if (typeof runAutoHooks === "function") runAutoHooks();
      return;
    }
    Object.assign(this, { _selectionFreezePending: false, _hadActiveGemxSelection: false });
    this._decorateCaptureBlocks();
    this._decorateAbortedTurns();
    if (typeof runAutoHooks === "function") runAutoHooks();
    if (this.drawerMode) this.renderDrawer();
  }

  /** Poll GET /status on gemclaw-serve for ops, quota, and test runs. */
  async pollBridgeStatus(refreshFiles = false) {
    if (!this.bridge) return;
    this.mountSeedControls();
    if (this.injector) {
      if (this.tabId) this.injector.tabId = this.tabId;
      if (this.sessionId) this.injector.sessionId = this.sessionId;
    }
    TabTelemetryReporter.emitHeartbeat(this);
    const stRes = await this.bridge.getStatus();
    const wasOnline = this.bridgeOnline, isInvalidated = Boolean(stRes?.invalidated);
    this.bridgeOnline = Boolean(stRes?.ok);
    const activeOp = this.bridgeOnline && stRes?.data ? stRes.data.active_operation || null : null;
    this._syncActiveBridgeOperation(activeOp);
    if ((this._selectionFreezePending || this._hadActiveGemxSelection) && !this._hasActiveGemxSelection()) {
      this._hadActiveGemxSelection = false;
      this._flushDeferredSelectionRefresh();
    }
    if (this.els.dot) {
      const dotCls = this.bridgeOnline ? "online" : isInvalidated ? "invalidated" : "offline";
      this.els.dot.className = `gemx-dot ${dotCls}`;
      const activeVer = stRes?.data?.active_version || "?";
      const baseTitle = this.bridgeOnline && activeOp
        ? `gemclaw bridge online (v${activeVer}) - ${activeOp.route} · ${activeOp.phase} (${(Math.max(0, Number(activeOp.elapsed_ms) || 0) / 1000).toFixed(1)}s)`
        : this.bridgeOnline ? `gemclaw bridge online (v${activeVer})`
        : isInvalidated ? stRes.error || "Extension reloaded - refresh tab (Cmd+R)"
        : "gemclaw bridge offline - start with make gemclaw-serve (falling back to browser download)";
      TabTelemetryReporter.applyDotTooltip(this.els.dot, { baseTitle, statusData: stRes?.data || null, hud: this });
    }
    if (isInvalidated && !this._notifiedInvalidated) {
      this._notifiedInvalidated = true;
      this.showNotice(stRes.error || "GemX extension was reloaded - refresh this tab (Cmd+R) to reconnect.", true);
      return;
    }
    if (this.bridgeOnline && stRes.data) {
      const scopePath = this.win?.location?.pathname || "";
      this.lastStatusData = stRes.data;
      const prevPendingId = this.pendingQuarantine?.quarantineId || "";
      this.pendingQuarantine = IngestReceiptDrawer.getOrCreate(this).syncFromStatus(stRes.data, scopePath);
      if ((this.pendingQuarantine?.quarantineId || "") !== prevPendingId && this.turns.length > 0) this._decorateCaptureBlocks();
      this.quotaSnapshot = stRes.data.quota_status || null;
      this.quotaPillController?.syncFromBridgeStatus?.(stRes.data, scopePath);
      this.archiveController?.syncFromBridgePayload?.(stRes.data, scopePath);
      const srvIngestSeq = Math.max(Number(stRes.data.ingest_seq) || 0, Number(stRes.data.current_ingest_seq) || 0);
      this.lastIngestSeq = Math.max(Number(this.lastIngestSeq) || 0, Number(this.sprintController?.state?.lastIngestSeq) || 0, srvIngestSeq);
      this.lastTestRunId = Math.max(Number(this.lastTestRunId) || 0, Number(this.sprintController?.state?.lastTestRunId) || 0);
      const meta = stRes.data.last_test_run || null;
      if (!meta || !this._doesTestMetaMatchTabScope(meta)) {
        this.pendingFailedTestMeta = null; HudToastSurfaceHelper.setToastVisible(this.els?.testToast, false, this.doc);
        if (meta && (Number(meta.mtime) || 0) > this.lastSeenTestMtime) this.lastSeenTestMtime = Number(meta.mtime) || 0;
      } else if (meta.ok === true || meta.acknowledged === true) {
        const mtime = Number(meta.mtime) || 0;
        if (mtime > this.lastSeenTestMtime) this.lastSeenTestMtime = mtime;
        SprintRecoveryCleaner.recordAndCheckTestWatermark(this, { test_result: { meta }, current_ingest_seq: this.lastIngestSeq });
        this.dismissTestFailureToast({ meta, ackServer: false });
      } else {
        const mtime = Number(meta.mtime) || 0, prevRunId = Number(this.lastTestRunId) || 0, runId = Math.max(0, Math.trunc(Number(meta.test_run_id) || 0));
        const wm = SprintRecoveryCleaner.recordAndCheckTestWatermark(this, { test_result: { meta }, current_ingest_seq: this.lastIngestSeq }, { advance: false });
        const dismissed = (runId > 0 && runId <= (Number(this.dismissedTestRunId) || 0)) || (runId === 0 && mtime > 0 && mtime <= (Number(this.dismissedTestMtime) || 0));
        if (wm.stale || dismissed) this.els.testToast?.classList?.remove?.("visible");
        else {
          SprintRecoveryCleaner.recordAndCheckTestWatermark(this, { test_result: { meta }, current_ingest_seq: this.lastIngestSeq }, { advance: true });
          const isNew = (this.lastSeenTestMtime === 0 && mtime > this.dismissedTestMtime) || mtime > this.lastSeenTestMtime || (runId > 0 && runId > prevRunId);
          if (mtime > this.lastSeenTestMtime) this.lastSeenTestMtime = mtime;
          if (isNew || (HudToastSurfaceHelper.shouldKeepTestFailureToast(this, { meta }) && !this.els.testToast?.classList?.contains?.("visible"))) this._surfaceFailedTestRun(meta, { verifiedScope: true });
        }
      }
    }
    if (this.bridgeOnline && stRes.data?.pending_sprint_launch && typeof this.sprintController?.maybeClaimPendingLaunch === "function") {
      this.sprintController.maybeClaimPendingLaunch(stRes.data).catch(() => {});
    }
    if (this.bridgeOnline && (refreshFiles || !wasOnline || this.workspaceFiles.length === 0)) {
      const wfRes = await this.bridge.listWorkspaceFiles();
      if (wfRes.ok && Array.isArray(wfRes.data?.files)) {
        this.workspaceFiles = wfRes.data.files;
        this.injector?.setWorkspaceFiles?.(this.workspaceFiles);
        this.refreshFromDom();
      }
    }
  }

  _surfaceFailedTestRun(meta, opts = {}) {
    if (!meta || meta.acknowledged === true) return;
    if (!Boolean(opts?.verifiedScope || opts?.forceLocalOrigin) && !this._isTestRunScopedToCurrentTab(meta)) return;
    const runId = Math.max(0, Math.trunc(Number(meta.test_run_id) || 0));
    if (runId > 0 && runId <= (Number(this.dismissedTestRunId) || 0)) return;
    this.pendingFailedTestMeta = meta;
    if (this.sprintController?.isRunning?.()) {
      HudToastSurfaceHelper.setToastVisible(this.els?.testToast, false, this.doc);
      return;
    }
    if (!this.els.testToast) return;
    const failed = Array.isArray(meta.failed_projects) && meta.failed_projects.length > 0 ? meta.failed_projects.join(", ") : "suite";
    this.els.testMsg.textContent = `⚠️ Tests Failed (${failed}): ${meta.summary || "exit 1"}`;
    HudToastSurfaceHelper.setToastVisible(this.els.testToast, true, this.doc);
  }

  _hasActiveThinkingOrStreaming(turns = this.turns) {
    if (!Array.isArray(turns) || turns.length === 0) return false;
    return turns.some(
      (t) =>
        Boolean(t) &&
        (Boolean(t.isStreaming) || Boolean(t.thinking && t.thinking.isThinkingActive))
    );
  }

  /** Re-inspects the conversation DOM, syncs SPA scopes, hides stale override toasts, and updates HUD/cards. */
  refreshFromDom() {
    const liveScope = this.win?.location?.pathname || "/app";
    if (liveScope !== this._appliedScopePath) {
      const prevScope = this._appliedScopePath || "/app";
      this._appliedScopePath = liveScope;
      HudToastSurfaceHelper.migrateAbortDismissScope(prevScope, liveScope, this.sessionStore);
      if (!(/^(?:\/u\/\d+)?\/app$/i.test(prevScope) && liveScope.startsWith(`${prevScope}/`))) { this.appliedBlockIds.clear(); this.blockStates.clear(); }
    }
    this.compactionGuard?.syncPathScope?.(liveScope);
    this.recoveryTracker?.syncPathScope?.(liveScope);
    this.archiveController?.syncScope?.(liveScope);
    this.emailMountAdapter?.syncPathScope?.(liveScope);
    for (const sub of [this.probeController, this.readController, this.execController, this.attachController, this.emailReadController, this.emailDraftController]) {
      if (!sub) continue;
      sub.bridge = this.bridge;
      if ("injector" in sub) sub.injector = this.injector;
      if ("sprintController" in sub) sub.sprintController = this.sprintController;
      if (this.runtimeMessenger && "runtimeMessenger" in sub) sub.runtimeMessenger = this.runtimeMessenger;
      sub.syncPathScope?.(liveScope);
    }
    if (this.probeController && this.readController) this.probeController.readController = this.readController;
    if (this.attachController) this.attachController.appliedBlockIds = this.appliedBlockIds;
    if (this.sprintController) {
      Object.assign(this.sprintController, {
        bridge: this.bridge, injector: this.injector, probeController: this.probeController,
        readController: this.readController, recoveryTracker: this.recoveryTracker, appliedBlockIds: this.appliedBlockIds,
      });
      if (this.runtimeMessenger) this.sprintController.runtimeMessenger = this.runtimeMessenger;
      this.sprintController.syncSessionScopeIfChanged?.();
    }
    if (this.sprintRenderer) {
      Object.assign(this.sprintRenderer, { sprintController: this.sprintController, injector: this.injector, bridge: this.bridge });
      if (this.runtimeMessenger) this.sprintRenderer.runtimeMessenger = this.runtimeMessenger;
    }
    if (this.seedRenderer && this.runtimeMessenger) this.seedRenderer.runtimeMessenger = this.runtimeMessenger;
    this.injector?.syncSessionScopeIfChanged?.();
    if (!this.drawerMode) {
      const savedDrawer = this._loadPersistedDrawerMode();
      if (savedDrawer) this._applyDrawerDomState(savedDrawer);
    } else if (this.els?.drawer && !this.els.drawer.classList?.contains?.("visible")) this._applyDrawerDomState(this.drawerMode);

    const runStandaloneAutoHooks = () => {
      if (this.runtimeCoordinator?._deferAutoHooks) return;
      if (!this.sprintController?.isActiveOrPaused()) this._checkTurnZeroSprintYolo();
      if (this._isYoloOwnedBySprint()) return;
      this._checkLatestTurnAutoProbe(); this._checkLatestTurnAutoRead(); this._checkLatestTurnAutoAttach();
      const lastTurn = this.turns[this.turns.length - 1];
      if (lastTurn && !lastTurn.isStreaming && this.emailMountAdapter) {
        for (const blk of lastTurn.captureBlocks || []) {
          if (blk.hasEmailReadBlock && !blk.hasEmailDraftBlock) {
            this.emailMountAdapter.evaluateAutoEmailRead(lastTurn, blk, { isLastTurn: true, bridgeOnline: this.bridgeOnline, compactedDetected: Boolean(this.ledger?.compactedDetected) }).catch(() => {});
          }
        }
      }
    };

    if (!this.doc || typeof this.doc.querySelectorAll !== "function") {
      if (this._hasActiveThinkingOrStreaming(this.turns)) this.hideQuotaOverrideToast();
      this.pendingQuarantine = IngestReceiptDrawer.getOrCreate(this).getPendingQuarantine(liveScope, this.turns);
      this._syncViewsAfterRefresh(runStandaloneAutoHooks);
      return;
    }
    this.turns = TurnAndThoughtInspector.inspectConversationDom(this.doc);
    this.pendingQuarantine = IngestReceiptDrawer.getOrCreate(this).getPendingQuarantine(liveScope, this.turns);
    if (this._hasActiveThinkingOrStreaming(this.turns)) this.hideQuotaOverrideToast();
    if (this.activeTurnIndex < 0 || this.activeTurnIndex >= this.turns.length) this.activeTurnIndex = Math.max(0, this.turns.length - 1);
    else if (!this._isTurnCurrentlyOnScreen(this.activeTurnIndex)) {
      const detected = this._detectTurnNearViewport();
      if (detected >= 0) this.activeTurnIndex = detected;
    }

    const kvGuardSummary = this.compactionGuard?.evaluateDomTurns?.(this.turns) || null;
    const chatUsesTelemetry = this.turns.some((t) => t.telemetry && t.telemetry.present);
    for (const turn of this.turns) {
      if (turn.isStreaming) {
        this.recoveryTracker.recordTurnObservation(turn);
        turn.failureVerdict = { isFailed: false, reasonCode: null, reasonLabel: null, snapshot: null };
      } else turn.failureVerdict = this.recoveryTracker.classifyTurnFailure(turn, chatUsesTelemetry);
    }
    const reg = this.injector ? this.injector.uploadedRegistry : new Map();
    this.ledger = KvCacheLedger.computeLedger(this.turns, this.workspaceFiles, reg, kvGuardSummary);
    this.compactionGuard?.syncHudBanner?.(this.ledger);
    this._syncViewsAfterRefresh(runStandaloneAutoHooks);
  }

  _checkTurnZeroSprintYolo() {
    if (!this.sprintController || !this.sprintController.yoloAutoStart || this.turns.length === 0) return;
    const ed = this.doc?.querySelector?.('rich-textarea div.ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], .ql-editor') || null;
    const composerText = ed ? String(ed.innerText ?? ed.textContent ?? "") : "";
    this.sprintController
      .evaluateTurnZeroYolo(this.turns, {
        bridgeOnline: this.bridgeOnline,
        compactedDetected: Boolean(this.ledger && this.ledger.compactedDetected),
        composerText,
        doc: this.doc,
      })
      .then((res) => {
        if (res && res.started) {
          this._syncSprintHud();
          this._decorateCaptureBlocks();
        }
      })
      .catch((err) => {
        this.showNotice(`YOLO Sprint error: ${err?.message || String(err)}`, true);
      });
  }

  _checkLatestTurnAutoProbe() {
    if (this._isYoloOwnedBySprint() || this.turns.length === 0) return;
    const lastTurn = this.turns[this.turns.length - 1];
    if (!lastTurn || lastTurn.isStreaming) return;
    for (const block of lastTurn.captureBlocks || []) {
      const isProbe = Boolean(block.isProbeBlock) || (Array.isArray(block.channels) && block.channels.includes("PROBE"));
      if (!isProbe) continue;
      if (this.probeController.shouldAutoEvaluateBlock(lastTurn, block, true, this.bridgeOnline, this.ledger.compactedDetected)) {
        this.probeController
          .evaluateAutoProbe(block, this.turns, (msg) => this.showNotice(msg, false))
          .then(() => this._decorateCaptureBlocks())
          .catch((err) => {
            this.showNotice(`Probe error: ${err?.message || String(err)}`, true);
            this._decorateCaptureBlocks();
          });
      }
    }
  }

  _checkLatestTurnAutoRead() {
    if (!this.readController || this._isYoloOwnedBySprint() || this.turns.length === 0) return;
    const lastTurn = this.turns[this.turns.length - 1];
    if (!lastTurn || lastTurn.isStreaming) return;
    for (const block of lastTurn.captureBlocks || []) {
      const compacted = Boolean(this.ledger && this.ledger.compactedDetected);
      if (this.readController.shouldAutoEvaluateBlock(lastTurn, block, true, this.bridgeOnline, compacted)) {
        this.readController
          .evaluateAutoRead(block, (msg) => this.showNotice(msg, false))
          .then(() => this._decorateCaptureBlocks())
          .catch((err) => {
            this.showNotice(`Read error: ${err?.message || String(err)}`, true);
            this._decorateCaptureBlocks();
          });
      }
    }
  }

  async _handleReadRunClick(block) {
    if (!this.readController) return null;
    const rState = this.readController.ensureCardState(block);
    const autoSend = rState._draftAutoSendTouched ? Boolean(rState.draftAutoSend) : Boolean(rState.draftAutoSend || this.sprintController?.isActiveOrPaused());
    this._decorateCaptureBlocks();
    const runPromise = this.readController.runInteractiveRead(block, { autoSend, gearTag: "[HIGH]" }, (msg) => this.showNotice(msg, false));
    this._decorateCaptureBlocks();
    const res = await runPromise;
    if (autoSend && res?.ok && res?.sent && this.sprintController?.isPaused?.()) {
      await this.sprintController.notifyProbeCompleted({ sent: true, baseline: res.baseline || null });
    }
    this._decorateCaptureBlocks();
    return res;
  }

  _checkLatestTurnAutoAttach() {
    if (this._isYoloOwnedBySprint() || this.turns.length === 0 || this.autoAttachMode === "off") return;
    const lastTurn = this.turns[this.turns.length - 1];
    if (!lastTurn || lastTurn.isStreaming) return;
    for (const block of lastTurn.captureBlocks || []) {
      if (!block.hasAttachBlock) continue;
      for (const subBlock of this._expandAttachCardBlocks(block)) {
        if (!this.attachController.shouldAutoEvaluateBlock(lastTurn, subBlock, true, this.bridgeOnline, this.ledger.compactedDetected, this.autoAttachMode)) {
          continue;
        }
        this.attachController
          .evaluateAutoAttach(
            subBlock,
            {
              bridgeOnline: this.bridgeOnline, autoAttachMode: this.autoAttachMode,
              appliedBlockIds: this.appliedBlockIds, baseHashes: this.ledger.activeBaseHashes,
              workspaceFiles: this.workspaceFiles, onCompanionIngested: () => this.pollBridgeStatus(true),
            },
            (msg, isWarn) => this.showNotice(msg, Boolean(isWarn))
          )
          .then(() => this._decorateCaptureBlocks())
          .catch((err) => {
            this.showNotice(`Auto-Attach error: ${err?.message || String(err)}`, true);
            this._decorateCaptureBlocks();
          });
      }
    }
  }

  _updateRailSummary() {
    this._syncSprintHud();
    this.actionsMenu?.syncState({ collapsed: this.collapsed, activeDrawer: this.drawerMode, drawerOpen: Boolean(this.drawerMode) });
    if (!this.els.band) return;
    if (this.compactionGuard) {
      this.compactionGuard.applyDualKvBadge(this.els.band, this.ledger);
    } else {
      const { band, effectiveContextTokens, compactedDetected } = this.ledger;
      const icon = band === "RED" ? "🔴" : band === "YELLOW" ? "🟡" : "🟢";
      const tokLbl = GemxConfig.formatCompactTokens(effectiveContextTokens);
      this.els.band.className = `gemx-band ${band}`;
      this.els.band.textContent = compactedDetected ? `🔴 COMPACTED! (${tokLbl})` : `${icon} ${tokLbl} tok`;
    }
    const { turnCount } = this.ledger;
    const curDisp = turnCount === 0 ? 0 : Math.min(turnCount, this.activeTurnIndex + 1);
    if (this.archiveController?.syncTurnBadge) this.archiveController.syncTurnBadge(this.els.turnLbl, curDisp, turnCount);
    else this.els.turnLbl.textContent = `T${curDisp}/${turnCount}`;
  }

  _downloadFallbackFile(rawText, blockId) {
    if (!this.doc || typeof Blob !== "function" || typeof URL === "undefined") return;
    const blob = new Blob(["`````text\n" + String(rawText || "").trim() + "\n`````\n"], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(this.doc.createElement("a"), { href: url, download: `gemini-code-${Date.now()}-${blockId}.txt` });
    this.doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  _recordIngestedSuccess(block, state, d, labelPrefix = "Applied", clientRttMs = null) {
    SprintRecoveryCleaner.recordAndCheckTestWatermark(this, d, { kind: "ingest" });
    if (this.sprintController?.state) SprintRecoveryCleaner.recordAndCheckTestWatermark(this.sprintController.state, d, { kind: "ingest" });
    this.pendingQuarantine = IngestReceiptDrawer.getOrCreate(this).recordIngestOutcome(d, this.win?.location?.pathname || "/app");
    if (block && block.blockId) {
      this.appliedBlockIds.add(block.blockId);
      StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ hud: this, block, trigger: "apply_success" });
      if (this.sprintController) SprintRuntimeCoordinator.prepareManualOrHaltedRecovery(this.sprintController, "manual_apply", block);
    }
    const serverSprintUpdates =
      Array.isArray(d?.sprint_updates) && d.sprint_updates.length > 0 ? d.sprint_updates
      : d?.counts?.SPRINT_UPDATE > 0 && Array.isArray(block?.sprintUpdatePayloads) ? block.sprintUpdatePayloads : null;
    if (serverSprintUpdates && this.sprintController) {
      SprintRuntimeCoordinator.syncPlanWithServerUpdates(this.sprintController, serverSprintUpdates, null, block?.blockId);
    }
    if (d.updated_sha12 && this.injector) {
      if (typeof this.injector.recordAppliedHashes === "function") this.injector.recordAppliedHashes(d.updated_sha12);
      else if (typeof this.injector.recordUploadedFile === "function") {
        for (const [relP, sha] of Object.entries(d.updated_sha12)) this.injector.recordUploadedFile({ name: relP.split("/").pop(), rel_path: relP, sha256_12: sha, bytes: 0 });
      }
    }
    if (block.hasAttachBlock) this.attachController.markCompanionIngested(block.blockId);
    const hasBuckets = Array.isArray(d?.direct_files_written) || Array.isArray(d?.quarantine_files_promoted) || Array.isArray(d?.noop_identical_files) || (d?.structured_records_applied && typeof d.structured_records_applied === "object");
    const legacyParts = ["FILE", "PATCH", "APPEND", "MEM", "RFQ", "SPRINT_UPDATE", "TODO", "ADD", "REM", "JSON"].filter((k) => d.counts && d.counts[k] > 0).map((k) => `${d.counts[k]} ${k}`);
    let summary = hasBuckets ? `✅ ${IngestReceiptDrawer.formatReceiptSummary(d, labelPrefix)}` : `✅ ${labelPrefix} (${legacyParts.join(", ") || "0 changes"})`, tone = "ok";
    if (d.test_result && d.test_result.ran) {
      const projList = (d.test_result.projects || []).join(", ");
      if (d.test_result.ok) {
        summary += ` · Tests PASS (${projList})`;
        this.dismissTestFailureToast({ meta: d.test_result.meta || d.test_result, ackServer: true });
      } else {
        summary += ` · ❌ Tests FAIL (${projList})`;
        tone = "err";
        const wm = SprintRecoveryCleaner.recordAndCheckTestWatermark(this, d, { advance: false });
        if (!wm.stale && d.test_result.meta) {
          SprintRecoveryCleaner.recordAndCheckTestWatermark(this, d, { advance: true });
          this._surfaceFailedTestRun(d.test_result.meta, { forceLocalOrigin: true });
        }
      }
    } else if ((Number(d?.ingest_seq) || 0) > 0 && this.pendingFailedTestMeta?.ingest_seq !== undefined && Number(this.pendingFailedTestMeta.ingest_seq) < Number(d.ingest_seq)) {
      this.dismissTestFailureToast({ ackServer: false });
    }
    const cleanRtt = clientRttMs !== null && clientRttMs !== undefined && Number.isFinite(Number(clientRttMs)) ? Math.max(0, Math.round(Number(clientRttMs))) : null;
    const timingNote = GemxHudView.formatTimingsSummary(d.timings_ms, cleanRtt);
    if (timingNote) summary += ` · ${timingNote}`;
    this.blockStates.set(block.blockId, {
      ...state, applied: true, busy: false, conflict: false, highRiskBlocked: false, quarantined: false,
      quarantineInfo: null, quarantineErrors: [], pendingSource: null, clientRttMs: cleanRtt,
      receiptData: d, receiptPrefix: labelPrefix, pendingQuarantineWarning: String(d?.pending_quarantine_warning || ""),
      badgeText: summary, badgeTone: tone,
    });
  }

  _resolveSprintAuthorizedFiles() {
    if (!this.sprintController || !this.sprintController.hasPlan()) return null;
    const st = this.sprintController.state;
    if (
      !this.sprintController.isActiveOrPaused() &&
      !SprintController.isHaltedStatus(st.status)
    ) {
      return null;
    }
    return st.plan && Array.isArray(st.plan.authorizedControlPlaneFiles)
      ? st.plan.authorizedControlPlaneFiles
      : null;
  }

  async _notifySprintAfterManualIngest(block, ingestData) {
    if (!this.sprintController || !this.sprintController.hasPlan()) return;
    await this.sprintController.notifyManualBlockResolved(block, ingestData);
  }

  async _handleCaptureApply(block, opts = {}) {
    const runTests = Boolean(opts.runTests), forceOverwrite = Boolean(opts.forceOverwrite), allowHighRisk = Boolean(opts.allowHighRisk);
    const state = this.blockStates.get(block.blockId) || {};
    if (!this.bridge || !this.bridgeOnline) {
      this._downloadFallbackFile(block.rawText, block.blockId);
      this.blockStates.set(block.blockId, { ...state, badgeText: "Downloaded .txt (hodo offline — run hodo in terminal)", badgeTone: "warn", conflict: false, highRiskBlocked: false, quarantined: false });
      this._decorateCaptureBlocks();
      return;
    }
    this.blockStates.set(block.blockId, { ...state, busy: true, badgeTone: "info", badgeText: runTests ? "Applying & running tests…" : "Applying via hodo…" });
    this._decorateCaptureBlocks();

    const cleanBody = SprintController._stripOuterCaptureFence(block.rawText);
    const f5 = "\x60".repeat(5);
    const nowFn = () => (typeof performance?.now === "function" ? performance.now() : Date.now());
    const rttStart = nowFn();
    const ingestOpts = {
      sourceLabel: `gemx-turn-${block.turnNumber}`, baseHashes: this.ledger.activeBaseHashes,
      forceOverwrite, allowHighRisk, authorizedControlPlaneFiles: this._resolveSprintAuthorizedFiles(),
      runTests, sprintId: this.sprintController?.state?.plan?.sprint_id || null, turnNumber: block.turnNumber,
    };
    if (typeof opts.mergeQuarantine === "boolean") ingestOpts.mergeQuarantine = opts.mergeQuarantine;
    if (opts.quarantineId) ingestOpts.quarantineId = opts.quarantineId;
    const res = await this.bridge.ingestCapture(`${f5}text\n${cleanBody}\n${f5}\n`, ingestOpts);
    const clientRttMs = Math.max(0, Math.round(nowFn() - rttStart));

    if (res.status === 409 && res.data?.conflict) {
      this.blockStates.set(block.blockId, { ...state, busy: false, conflict: true, highRiskBlocked: false, quarantined: false, pendingSource: "ingest", badgeText: res.data.error || "Disk conflict (modified externally by agy)!", badgeTone: "err" });
      this._decorateCaptureBlocks();
      return;
    }
    if (res.status === 422 && res.data?.high_risk_blocked) {
      this.blockStates.set(block.blockId, { ...state, busy: false, conflict: false, highRiskBlocked: true, quarantined: false, pendingSource: "ingest", badgeText: res.data.error || "Security gate blocked control-plane or high-risk code payload!", badgeTone: "err" });
      this._decorateCaptureBlocks();
      return;
    }
    if (!res.ok || !res.data || (res.status !== undefined && res.status !== 200)) {
      const isUnpacked = Boolean(res.data?.quarantined);
      if (isUnpacked || res.status === 422) {
        const qInfo = res.data?.quarantine || {}, rawErrs = Array.isArray(res.data?.errors) ? res.data.errors : [];
        const fallbackMsg = res.data?.error || res.error || "422 validation error";
        const targetRel = block.patchPaths?.[0] || block.filePaths?.[0] || "raw_capture.txt";
        const qErrors = rawErrs.length > 0 ? rawErrs : [{ rel_path: targetRel, line: 1, message: fallbackMsg }];
        const errCnt = (isUnpacked ? rawErrs.length : qErrors.length) || qInfo.error_count || 1;
        const qFilesDir = qInfo.files_dir || "tasks/data/.quarantine/files";
        const pendingQ = IngestReceiptDrawer.getOrCreate(this).recordQuarantineFailure(res.data, this.win?.location?.pathname || "/app", { turnNumber: block.turnNumber });
        if (pendingQ) this.pendingQuarantine = pendingQ;
        this.blockStates.set(block.blockId, {
          ...state, busy: false, conflict: false, highRiskBlocked: false, quarantined: true,
          quarantineId: pendingQ?.quarantineId || res.data?.quarantine_id || qInfo.quarantine_id || null,
          quarantineInfo: qInfo, quarantineErrors: isUnpacked ? rawErrs : qErrors,
          stagedFiles: pendingQ?.stagedFiles || [], pendingSource: isUnpacked ? "quarantine" : "ingest",
          badgeText: isUnpacked ? `🛠️ Quarantined (${errCnt} error(s)) -> ${qFilesDir}` : `Error: ${fallbackMsg}`, badgeTone: "err",
        });
        this._decorateCaptureBlocks();
        if (isUnpacked && this.autoOpenQuarantineInEmacs && !opts.isAutonomous && !this._isAutonomousSprintTurnActive() && !this._autoOpenedQuarantineBlockIds.has(block.blockId)) {
          this._autoOpenedQuarantineBlockIds.add(block.blockId);
          const jumpRel = qInfo.errors_path || rawErrs[0]?.jump_path || null;
          void this._handleOpenInEmacs(jumpRel, qInfo.errors_path ? 1 : (Number(rawErrs[0]?.line) || 1), { silent: true }).catch(() => {});
        }
        return;
      }
      this.blockStates.set(block.blockId, { ...state, busy: false, conflict: false, highRiskBlocked: false, quarantined: false, pendingSource: null, badgeText: `Error: ${res.error || "Ingest rejected"}`, badgeTone: "err" });
      this._decorateCaptureBlocks();
      return;
    }

    this._recordIngestedSuccess(block, state, res.data, "Applied", clientRttMs);
    this._decorateCaptureBlocks();
    const doneBadge = (this.blockStates.get(block.blockId) || {}).badgeText || "✅ Applied";
    const rttSuffix = /\brtt\s+\d+/i.test(doneBadge) ? "" : ` · RTT ${clientRttMs}ms`;
    this.showNotice(`${doneBadge}${rttSuffix}`, Boolean(res.data?.test_result?.ran && !res.data.test_result.ok));
    void this.pollBridgeStatus(true).catch(() => {});
    await this._notifySprintAfterManualIngest(block, res.data);
  }

  async _handleQuarantinePromote(block, opts = {}) {
    return await QuarantineView.promoteQuarantine(this, block, opts);
  }

  async _handleProbeRunClick(block, allowCatastrophic = false) {
    this._decorateCaptureBlocks();
    const pState = this.probeController.ensureCardState(block, this.turns);
    const sprintProbeOpts = this.sprintController ? this.sprintController.getInteractiveProbeOptions(block) : { autoSend: false };
    const effAutoSend = pState._draftAutoSendTouched ? Boolean(pState.draftAutoSend) : Boolean(pState.draftAutoSend || sprintProbeOpts.autoSend);
    const runPromise = this.probeController.runInteractiveProbe(
      block,
      this.turns,
      { bridgeOnline: this.bridgeOnline, allowCatastrophic, ...sprintProbeOpts, autoSend: effAutoSend },
      (msg) => this.showNotice(msg, false)
    );
    this._decorateCaptureBlocks();
    const res = await runPromise;
    this._decorateCaptureBlocks();
    return res;
  }

  async _handleAttachRunClick(block, shouldSend = false, extraOpts = {}) {
    this._decorateCaptureBlocks();
    const aSt = this.attachController.ensureCardState(block), onNotice = (msg, isWarn) => this.showNotice(msg, Boolean(isWarn));
    const isOv = Boolean(extraOpts?.humanOverride), effOpts = isOv ? AttachSubCardHelper.buildHumanOverrideOptions(aSt, extraOpts) : (extraOpts || {});
    const runOpts = {
      bridgeOnline: this.bridgeOnline, shouldSend, appliedBlockIds: this.appliedBlockIds, baseHashes: this.ledger.activeBaseHashes,
      workspaceFiles: this.workspaceFiles, windowBoundsCtrl: this.sprintRenderer?.windowBoundsCtrl || null,
      onCompanionIngested: () => this.pollBridgeStatus(true), ...effOpts,
    };
    const runPromise = isOv && typeof aSt?.retryWithHumanOverride === "function"
      ? aSt.retryWithHumanOverride(runOpts, onNotice)
      : this.attachController.executeAttach(block, runOpts, onNotice);
    this._decorateCaptureBlocks();
    const res = await runPromise;
    if (res?.rateLimited && res.humanOverrideAvailable) {
      const ovOpts = AttachSubCardHelper.buildHumanOverrideOptions(this.attachController.ensureCardState(block), effOpts);
      this.showNotice(res.error || "Tab spawn rate limit reached.", true, {
        label: res.overrideActionLabel || AttachCardController.OVERRIDE_LIMIT_LABEL,
        onClick: () => this._handleAttachRunClick(block, shouldSend, ovOpts),
      });
    }
    await this.pollBridgeStatus(true);
    this._decorateCaptureBlocks();
    return res;
  }

  _insertAfterNode(parentEl, refEl, newEl) {
    if (!parentEl) return;
    if (refEl && refEl.parentNode === parentEl) {
      parentEl.insertBefore(newEl, refEl.nextSibling);
    } else {
      parentEl.appendChild(newEl);
    }
  }

  _insertAfterPreOrAppend(host, preEl, barEl) {
    if (host === preEl && host.parentNode) {
      host.parentNode.insertBefore(barEl, host.nextSibling);
      return;
    }
    if (preEl && preEl.parentNode === host) {
      host.insertBefore(barEl, preEl.nextSibling);
    } else {
      host.appendChild(barEl);
    }
  }

  _renderQuarantinePanel(block, bottomBar, barScope) {
    return QuarantineView.renderQuarantinePanel(this, block, bottomBar, barScope);
  }

  async _handleSendQuarantineToFix(block, opts = {}) {
    const gear = opts.gear || this.sprintController?.getCurrentBatch?.()?.gear || "MED";
    return await QuarantineView.sendErrorToFix(this, block, { turnNumber: block?.turnNumber, ...opts, gear });
  }

  async _dispatchQuarantineRepairPrompt(prompt, { gear = "MED", shouldSend = true, targetPaths = [], turnNumber = null } = {}) {
    const effTurn = Number(turnNumber) || (this.turns.length > 0 ? Number(this.turns[this.turns.length - 1]?.turnNumber) || 1 : 1);
    if (typeof this.runtimeMessenger === "function") {
      const res = await this.runtimeMessenger({ type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear, prompt, fileSpecs: [], shouldSend });
      const sent = Boolean(res?.ok && shouldSend && res.sent !== false);
      if (sent) { StagedDraftRevoker.clearProvenance(this); this.onVerifiedEffort?.(gear); }
      else if (res?.staged !== false) StagedDraftRevoker.recordAutoStagedDraft(this, { turnNumber: effTurn, reason: "quarantine_repair", promptText: prompt });
      this.showNotice(res?.ok ? (sent ? "🛠️ Sent 422 quarantine repair prompt to Gemini." : "🛠️ Staged 422 quarantine repair prompt in composer.") : `Quarantine fix failed: ${res?.error || "relay error"}`, !res?.ok);
      return { ok: Boolean(res?.ok), sent, prompt, targetPaths, relayRes: res };
    }
    if (typeof this.injector?.stageRetryPromptInComposer === "function") {
      const stRes = await this.injector.stageRetryPromptInComposer(prompt, { replaceExisting: true });
      const ok = stRes?.ok !== false;
      if (ok) StagedDraftRevoker.recordAutoStagedDraft(this, { turnNumber: effTurn, reason: "quarantine_repair", promptText: prompt });
      this.showNotice(ok ? "🛠️ Staged 422 quarantine repair prompt in composer." : "Failed staging quarantine repair prompt.", !ok);
      return { ok, sent: false, staged: ok, prompt, targetPaths };
    }
    this.showNotice("Composer relay unavailable — cannot send quarantine repair prompt.", true);
    return { ok: false, error: "Composer relay unavailable.", prompt, targetPaths };
  }

  _expandAttachCardBlocks(block) {
    return AttachSubCardHelper.expandAttachSubBlocks(block);
  }

  _buildInlineAutoSendToggle(cardBlock, cardState, disabled = false, kind = "attach", defaultChecked = null) {
    const domId = cardBlock.domCardId || cardBlock.blockId;
    const wrap = this.doc.createElement("la" + "bel");
    wrap.setAttribute(`data-${kind}-autosend-wrap`, domId);
    wrap.title = `Toggle [${kind.toUpperCase()}] primary action between staging unsent and auto-sending`;
    wrap.style.cssText = "display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-size:11px;font-weight:600;color:#bae6fd;user-select:none;";
    const chk = this.doc.createElement("input");
    chk.type = "checkbox";
    chk.checked = typeof defaultChecked === "boolean" ? defaultChecked : Boolean(cardState.draftAutoSend || (kind === "attach" && this.autoAttachMode === "send"));
    chk.disabled = Boolean(disabled);
    chk.setAttribute(`data-${kind}-autosend`, domId);
    chk.addEventListener("change", () => {
      const ctrl = kind === "probe" ? this.probeController : kind === "read" ? this.readController : this.attachController;
      ctrl?.setDraftAutoSend?.(kind === "attach" ? cardBlock : domId, chk.checked);
      this._decorateCaptureBlocks();
    });
    wrap.appendChild(chk);
    wrap.appendChild(Object.assign(this.doc.createElement("span"), { textContent: "Auto-send" }));
    return wrap;
  }

  _renderAttachWorkbenchPanel(block, bottomBar, barScope, afterEl = null, showCardRunBtn = false) {
    const domId = block.domCardId || block.subCardKey || block.blockId;
    const aState = this.attachController.ensureCardState(block), dir = aState.directive;
    const effAutoSend = Boolean(aState.draftAutoSend || this.autoAttachMode === "send");
    const renderSig = [
      aState.status, aState.busy ? "1" : "0", aState.valid ? "1" : "0", aState.humanOverrideAvailable ? "1" : "0",
      aState.draftTarget, aState.draftGear, effAutoSend ? "1" : "0", aState.draftWarmUp ? "1" : "0", showCardRunBtn ? "1" : "0", aState.companionIngested ? "1" : "0", (dir.files || []).join(","),
    ].join("#");
    let panel = typeof barScope.querySelector === "function" ? barScope.querySelector(`[data-gemx-attach="${domId}"]`) : null;
    if (panel && panel.getAttribute("data-render-sig") === renderSig) return panel;
    if (!panel) {
      panel = this.doc.createElement("div");
      panel.setAttribute("data-gemx-injected", "1"); panel.setAttribute("data-gemx-attach", domId);
      panel.style.cssText = "display:flex;flex-direction:column;gap:8px;padding:10px 12px;margin:0 0 12px 0;border-radius:8px;background:#0f172a;border:1px solid #38bdf8;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11.5px;";
      this._insertAfterNode(bottomBar.parentNode || barScope, afterEl || bottomBar, panel);
    }
    panel.setAttribute("data-render-sig", renderSig); panel.innerHTML = "";
    const hdrRow = this.doc.createElement("div"), titleBadge = this.doc.createElement("span"), ctrlRow = this.doc.createElement("div");
    hdrRow.style.cssText = "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;";
    titleBadge.style.cssText = "color:#7dd3fc;font-weight:700;font-size:11px;";
    const ordLbl = block.cardTotal > 1 ? ` #${block.cardOrdinal}/${block.cardTotal}` : "";
    const companionSuffix = aState.hasCompanionMutations ? (aState.companionIngested ? " · companion files applied ✓" : " · applies companion files first") : "";
    titleBadge.textContent = `📎 Autonomous Handoff${ordLbl} · mode: ${dir.mode} · pack: ${dir.pack_name}${companionSuffix}`;
    hdrRow.appendChild(titleBadge);
    ctrlRow.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
    const mkSel = (attr, items, curVal, onChg) => {
      const sel = this.doc.createElement("select");
      sel.setAttribute(attr, domId); sel.disabled = Boolean(aState.busy || !aState.valid);
      sel.style.cssText = "background:#020617;color:#f8fafc;border:1px solid #475569;border-radius:5px;padding:2px 6px;font-size:11px;";
      for (const [val, lbl] of items) { const opt = this.doc.createElement("option"); opt.value = val; opt.textContent = lbl; opt.selected = curVal === val; sel.appendChild(opt); }
      sel.addEventListener("change", () => { onChg(sel.value); this._decorateCaptureBlocks(); });
      return sel;
    };
    ctrlRow.appendChild(mkSel("data-attach-target", [["new", "Target: New Chat Tab"], ["current", "Target: Current Chat"]], aState.draftTarget, (v) => this.attachController.setDraftTarget(block, v)));
    ctrlRow.appendChild(mkSel("data-attach-gear", ["HIGH", "MED", "LOW", "NONE"].map((g) => [g, `Gear: [${g}]`]), aState.draftGear, (v) => this.attachController.setDraftGear(block, v)));
    ctrlRow.appendChild(this._buildInlineAutoSendToggle(block, aState, Boolean(aState.busy || !aState.valid)));
    const wuEl = AttachSubCardHelper._createWarmUpCheckbox(this.doc, block, aState, (blk, next) => { this.attachController._setDraftWarmUp(blk, next); this._decorateCaptureBlocks(); });
    if (wuEl) ctrlRow.appendChild(wuEl);
    if (showCardRunBtn) {
      const primaryBtn = Object.assign(this.doc.createElement("button"), { type: "button", disabled: Boolean(aState.busy || !aState.valid), textContent: AttachCardController.formatPrimaryButtonLabel(aState.draftTarget, effAutoSend) });
      primaryBtn.setAttribute("data-attach-primary", domId);
      primaryBtn.style.cssText = `border:1px solid #475569;background:${effAutoSend ? "#4c1d95" : "#0369a1"};color:#fff;border-radius:5px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;`;
      primaryBtn.addEventListener("click", () => this._handleAttachRunClick(block, effAutoSend));
      ctrlRow.appendChild(primaryBtn);
    }
    const rwBtn = AttachSubCardHelper.createRightWindowButton(this.doc, block, aState, () => this._handleAttachRunClick(block, effAutoSend, { openRightWindow: true }));
    if (rwBtn) ctrlRow.appendChild(rwBtn);
    if (aState.rateLimited && aState.humanOverrideAvailable) {
      const ovBtn = Object.assign(this.doc.createElement("button"), { type: "button", disabled: Boolean(aState.busy), textContent: aState.overrideActionLabel || AttachCardController.OVERRIDE_LIMIT_LABEL });
      ovBtn.setAttribute("data-attach-override-limit", domId);
      ovBtn.style.cssText = "border:1px solid #d97706;background:#92400e;color:#fff;border-radius:5px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;";
      ovBtn.addEventListener("click", () => this._handleAttachRunClick(block, Boolean(aState.lastShouldSend ?? effAutoSend), { humanOverride: true }));
      ctrlRow.appendChild(ovBtn);
    }
    hdrRow.appendChild(ctrlRow); panel.appendChild(hdrRow);
    if (Array.isArray(dir.files) && dir.files.length > 0) {
      const filesWrap = this.doc.createElement("div"); filesWrap.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;align-items:center;";
      for (const fTok of dir.files) {
        const chip = this.doc.createElement("code"); chip.textContent = fTok; chip.style.cssText = "padding:2px 6px;border-radius:4px;background:#1e293b;border:1px solid #334155;color:#bae6fd;font-size:10.5px;";
        filesWrap.appendChild(chip);
      }
      panel.appendChild(filesWrap);
    }
    const promptArea = Object.assign(this.doc.createElement("textarea"), { rows: 3, value: aState.draftPrompt, disabled: Boolean(aState.busy || !aState.valid), placeholder: "Prompt to pre-fill or send with attached context…" });
    promptArea.setAttribute("data-attach-prompt", domId);
    promptArea.style.cssText = "width:100%;box-sizing:border-box;padding:5px 8px;border-radius:5px;border:1px solid #475569;background:#020617;color:#f8fafc;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;resize:vertical;";
    promptArea.addEventListener("input", () => { this.attachController.setDraftPrompt(block, promptArea.value); });
    panel.appendChild(promptArea);
    return panel;
  }

  _renderProbeWorkbenchPanel(block, bottomBar, barScope) {
    const pState = this.probeController.ensureCardState(block, this.turns);
    const steps = this.probeController.getEffectiveSteps(block.blockId);

    const stepsSig = steps
      .map((s) => {
        const resTag = s.result ? `${s.result.returncode}/${s.result.duration_ms}` : "-";
        return [String(s.index), s.kind, s.tier, resTag].join(":");
      })
      .join(",");
    const renderSig = [
      pState.status,
      pState.busy ? "1" : "0",
      pState.catastrophicBlocked ? "1" : "0",
      pState.useSandbox ? "1" : "0",
      pState.probeRound,
      stepsSig,
    ].join("#");

    let panel =
      typeof barScope.querySelector === "function"
        ? barScope.querySelector(`[data-gemx-probe="${block.blockId}"]`)
        : null;

    if (panel && panel.getAttribute("data-render-sig") === renderSig) {
      return panel;
    }

    if (!panel) {
      panel = this.doc.createElement("div");
      panel.setAttribute("data-gemx-injected", "1");
      panel.setAttribute("data-gemx-probe", block.blockId);
      panel.style.cssText =
        "display:flex;flex-direction:column;gap:8px;padding:10px 12px;margin:0 0 12px 0;" +
        "border-radius:8px;background:#111827;border:1px solid #374151;color:#e2e8f0;" +
        "font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11.5px;";
      panel.addEventListener("copy", (ev) => {
        this.probeController?.handleWorkbenchCopyEvent?.(ev, panel, block.blockId, this.doc);
      });
      this._insertAfterNode(bottomBar.parentNode || barScope, bottomBar, panel);
    }

    panel.setAttribute("data-render-sig", renderSig);
    panel.innerHTML = "";

    const hdrRow = this.doc.createElement("div");
    hdrRow.style.cssText =
      "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;";

    const cwdBadge = this.doc.createElement("span");
    cwdBadge.style.cssText = "color:#93c5fd;font-weight:600;font-size:11px;";
    const hypCount = pState.parsedClient.hypotheses.length;
    const hypSuffix = hypCount > 0 ? ` · ${hypCount} hypothesis note(s)` : "";
    cwdBadge.textContent = `🔬 Diagnostic Workbench · cwd: ${pState.parsedClient.cwdRel}${hypSuffix}`;
    hdrRow.appendChild(cwdBadge);

    if (pState.parsedClient.hasCmdSteps) {
      const sbLabel = this.doc.createElement("label");
      sbLabel.title = "Execute diagnostic commands inside macOS sandbox-exec denying all disk writes and credential reads";
      sbLabel.style.cssText =
        "display:inline-flex;align-items:center;gap:5px;cursor:pointer;" +
        "font-size:11px;font-weight:600;color:#86efac;user-select:none;";
      const sbCheck = this.doc.createElement("input");
      sbCheck.type = "checkbox";
      sbCheck.checked = Boolean(pState.useSandbox);
      sbCheck.disabled = Boolean(pState.busy);
      sbCheck.addEventListener("change", () => {
        this.probeController.setSandboxEnabled(block.blockId, sbCheck.checked);
        sbLabel.style.color = sbCheck.checked ? "#86efac" : "#fcd34d";
      });
      sbLabel.appendChild(sbCheck);
      const sbTxt = this.doc.createElement("span");
      sbTxt.textContent = "🔒 Read-Only Sandbox";
      sbLabel.appendChild(sbTxt);
      hdrRow.appendChild(sbLabel);
    }
    panel.appendChild(hdrRow);

    for (const step of steps) {
      const row = this.doc.createElement("div");
      row.setAttribute("data-probe-step-row", String(step.index));
      row.style.cssText = "display:flex;flex-direction:column;gap:4px;";

      const metaLine = this.doc.createElement("div");
      metaLine.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";

      const pill = this.doc.createElement("span");
      let pillTxt = "CMD";
      let pillStyle = "background:rgba(59,130,246,0.22);color:#93c5fd;";
      if (step.kind === "ASK") {
        pillTxt = "OBSERVE";
        pillStyle = "background:rgba(139,92,246,0.28);color:#ddd6fe;";
      } else if (step.tier === "AUTO_SAFE") {
        pillTxt = "AUTO SAFE";
        pillStyle = "background:rgba(22,163,74,0.24);color:#86efac;";
      } else if (step.tier === "CATASTROPHIC_RISK") {
        pillTxt = "HIGH RISK";
        pillStyle = "background:rgba(220,38,38,0.32);color:#fca5a5;";
      } else if (step.tier === "APPROVAL_REQUIRED") {
        pillTxt = "REVIEW & APPROVE";
        pillStyle = "background:rgba(217,119,6,0.28);color:#fcd34d;";
      }
      pill.textContent = `#${step.index} ${pillTxt}`;
      if (step.reason) pill.title = step.reason;
      pill.style.cssText = `padding:1px 6px;border-radius:4px;font-size:10.5px;font-weight:700;${pillStyle}`;
      metaLine.appendChild(pill);

      if (step.kind === "ASK") {
        const qSpan = this.doc.createElement("span");
        qSpan.style.cssText = "font-weight:600;color:#f1f5f9;";
        qSpan.textContent = step.raw;
        metaLine.appendChild(qSpan);
      } else if (step.result && step.result.returncode !== undefined && step.result.returncode !== null) {
        const rcSpan = this.doc.createElement("span");
        const okRc = step.result.returncode === 0;
        const rcColor = okRc ? "#86efac" : "#fca5a5";
        const durMs = step.result.duration_ms || 0;
        rcSpan.style.cssText = `font-size:10.5px;font-weight:600;color:${rcColor};`;
        rcSpan.textContent = `exit ${step.result.returncode} (${durMs} ms)`;
        metaLine.appendChild(rcSpan);
      }

      row.appendChild(metaLine);

      if (step.kind === "CMD") {
        const cmdEl = this.doc.createElement("code");
        const editable = !pState.busy;
        cmdEl.setAttribute("contenteditable", editable ? "plaintext-only" : "false");
        cmdEl.spellcheck = false;
        cmdEl.disabled = Boolean(pState.busy);
        cmdEl.setAttribute("role", "textbox");
        cmdEl.setAttribute("data-probe-cmd-index", String(step.index));
        cmdEl.textContent = step.draftValue;
        cmdEl.value = step.draftValue;
        cmdEl.style.cssText =
          "display:block;width:100%;box-sizing:border-box;padding:5px 8px;border-radius:5px;" +
          "border:1px solid #475569;background:#020617;color:#f8fafc;white-space:pre-wrap;" +
          "word-break:break-all;user-select:text;-webkit-user-select:text;outline:none;" +
          "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;";
        cmdEl.addEventListener("input", () => {
          const nextVal = String(cmdEl.textContent ?? cmdEl.value ?? "").replace(/\r\n/g, "\n").replace(/\n+/g, " ");
          cmdEl.value = nextVal;
          this.probeController.setDraftCommand(block.blockId, step.index, nextVal);
        });
        row.appendChild(cmdEl);
      } else {
        const ta = this.doc.createElement("textarea");
        ta.rows = 2;
        ta.value = step.draftValue;
        ta.disabled = Boolean(pState.busy);
        ta.placeholder = "Enter what you observe in the UI / Emacs…";
        ta.setAttribute("data-probe-ask-index", String(step.index));
        ta.style.cssText =
          "width:100%;box-sizing:border-box;padding:5px 8px;border-radius:5px;" +
          "border:1px solid #475569;background:#020617;color:#f8fafc;" +
          "font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11.5px;resize:vertical;";
        ta.addEventListener("input", () => {
          this.probeController.setDraftObservation(block.blockId, step.index, ta.value);
        });
        row.appendChild(ta);
      }

      panel.appendChild(row);
    }

    return panel;
  }

  _formatCaptureBarSummary(block, d) {
    if (d.isProbeBlock) return `Mode B [PROBE] · ${d.pState.parsedClient.steps.length} step(s) · Round ${d.pState.probeRound}/${this.probeController.maxRounds}`;
    if (d.isReadOnly) return this.readController ? this.readController.formatBarSummary(block, d.rState) : `Mode B [READ] · ${(block.readPaths || []).length} slice(s)`;
    if (d.isExecOnly) return `Mode B [EXEC] · human-only (${d.eState?.cwd || "."})`;
    if (d.isFormOnly) return `Mode B [FORM] · non-disk portal auto-fill`;
    if (d.isSprintOnly) return SprintHudRenderer.formatCaptureChannelSummary(block);
    if (d.isAttachOnly && d.aState) return d.attachCardBlocks.length > 1 ? `Mode B [ATTACH] · ${d.attachCardBlocks.length} directives` : `Mode B [ATTACH] · ${(d.aState.directive.files || []).length} input(s) -> ${d.aState.draftTarget} tab`;
    return block.isCaptureBlock ? `Mode B [${d.channels.join("+")}] · ${(block.filePaths || []).length} file(s)` : "Code Block";
  }

  _appendCaptureBarActions(block, right, mkBtn, d, sprintActiveOrPaused) {
    if (d.isProbeBlock) {
      const effSend = d.pState._draftAutoSendTouched ? Boolean(d.pState.draftAutoSend) : Boolean(d.pState.draftAutoSend || sprintActiveOrPaused);
      right.appendChild(this._buildInlineAutoSendToggle(block, d.pState, d.isBusy, "probe", effSend));
      const act = ProbeCardController.formatPrimaryButtonLabel(d.pState, effSend);
      const btn = mkBtn(act.label, effSend ? "#065f46" : "#4c1d95", effSend ? "Execute commands / observations and submit reply automatically" : "Execute commands / observations and stage output in composer", () => this._handleProbeRunClick(block, false));
      btn.setAttribute("data-probe-primary", block.blockId); if (act.dimmed) btn.style.opacity = "0.78"; right.appendChild(btn);
      if (d.pState.catastrophicBlocked) right.appendChild(mkBtn("⚠️ Confirm High-Risk Command & Run", "#991b1b", "Explicitly override catastrophic-risk guard for the edited command above", () => this._handleProbeRunClick(block, true)));
      return;
    }
    if (d.isReadOnly && d.rState && this.readController) {
      const effSend = d.rState._draftAutoSendTouched ? Boolean(d.rState.draftAutoSend) : Boolean(d.rState.draftAutoSend || sprintActiveOrPaused);
      right.appendChild(this._buildInlineAutoSendToggle(block, d.rState, d.isBusy || !d.rState.valid, "read", effSend));
      const act = this.readController.getActionSpec(d.rState, effSend);
      const btn = mkBtn(act.label, effSend ? "#065f46" : "#0369a1", effSend ? "Read workspace slices and submit reply automatically" : "Read workspace slices via POST /read-files and stage in composer", () => this._handleReadRunClick(block), d.isBusy || !d.rState.valid);
      btn.setAttribute("data-read-primary", block.blockId); if (act.dimmed) btn.style.opacity = "0.78"; right.appendChild(btn);
      return;
    }
    if (block.isCaptureBlock && !d.isAttachOnly && !d.isSprintOnly && !d.isExecOnly && !d.isFormOnly) QuarantineView.appendCaptureGateButtons(this, block, d.st, right, mkBtn);
    if (d.hasAttachBlock && d.attachCardBlocks.length === 1 && d.aState) {
      const subBlk = d.attachCardBlocks[0], effSend = Boolean(d.aState.draftAutoSend || this.autoAttachMode === "send");
      right.appendChild(this._buildInlineAutoSendToggle(subBlk, d.aState, d.isBusy || !d.aState.valid));
      right.appendChild(mkBtn(AttachCardController.formatPrimaryButtonLabel(d.aState.draftTarget, effSend), effSend ? "#4c1d95" : "#0369a1", "Pack and stage or submit [ATTACH] handoff", () => this._handleAttachRunClick(subBlk, effSend), d.isBusy || !d.aState.valid));
      const rwBtn = AttachSubCardHelper.createRightWindowButton(this.doc, subBlk, d.aState, () => this._handleAttachRunClick(subBlk, effSend, { openRightWindow: true }));
      if (rwBtn) right.appendChild(rwBtn);
      if (d.aState.rateLimited && d.aState.humanOverrideAvailable) {
        const ovBtn = mkBtn(d.aState.overrideActionLabel || AttachCardController.OVERRIDE_LIMIT_LABEL, "#92400e", "Bypass tab spawn rate limit for this explicit click", () => this._handleAttachRunClick(subBlk, Boolean(d.aState.lastShouldSend ?? effSend), AttachSubCardHelper.buildHumanOverrideOptions(d.aState)), d.isBusy);
        ovBtn.setAttribute("data-attach-bar-override", subBlk.blockId); right.appendChild(ovBtn);
      }
    }
  }

  _renderCaptureWorkbenches(block, bottomBar, barScope, d) {
    if (d.isProbeBlock) { this._renderProbeWorkbenchPanel(block, bottomBar, barScope); return; }
    if (d.isReadOnly && this.readController) { this.readController.renderWorkbenchPanel(this.doc, block, bottomBar, barScope); return; }
    if (d.hasFormBlock && this.formCaptureController) {
      barScope.querySelector?.(`[data-gemx-form="${block.blockId}"]`)?.remove();
      const formCard = this.formCaptureController.renderFormCard(this.doc, block, bottomBar, () => this._decorateCaptureBlocks());
      if (formCard) formCard.setAttribute("data-gemx-form", block.blockId);
      if (d.isFormOnly) return;
    }
    if (this.sprintRenderer) { this.sprintRenderer.renderSprintPlanCard(block, bottomBar, barScope); this.sprintRenderer.renderSprintUpdateBadge(block, bottomBar, barScope); }
    if (d.hasExecBlock && this.execController) {
      barScope.querySelector?.(`[data-gemx-exec="${block.blockId}"]`)?.remove();
      const execPanel = this.execController.renderWorkbenchPanel(this.doc, block, bottomBar, () => this._decorateCaptureBlocks());
      if (execPanel) execPanel.setAttribute("data-gemx-exec", block.blockId);
    }
    if (d.hasAttachBlock) {
      let anchor = bottomBar;
      for (const subBlock of d.attachCardBlocks) anchor = this._renderAttachWorkbenchPanel(subBlock, bottomBar, barScope, anchor, d.attachCardBlocks.length > 1) || anchor;
    }
    this._renderQuarantinePanel(block, bottomBar, barScope);
  }

  _decorateCaptureBlocks(opts = {}) {
    if (!opts?.force && this._hasActiveGemxSelection()) {
      this._selectionFreezePending = true; this._ensureSelectionClearListener(); return;
    }
    this.dispositionTracker?.syncPathScope?.(this.win?.location?.pathname || "/app");
    const sprintActiveOrPaused = Boolean(this.sprintController?.isActiveOrPaused());
    for (const turn of this.turns) {
      if (turn.isStreaming) continue;
      let captureOrdinal = 0;
      for (const block of turn.captureBlocks) {
        if (block.isCaptureBlock) captureOrdinal += 1;
        if (!block.isCaptureBlock && block.lineCount < 25) continue;
        const host = block.containerEl;
        if (!host || !host.parentNode || typeof this.doc.createElement !== "function") continue;
        const barScope = host === block.preEl ? host.parentNode : host;
        barScope.querySelector?.('[data-gemx-bar="1"]')?.remove();
        const channels = Array.isArray(block.channels) ? block.channels : [];
        const isProbeBlock = Boolean(block.isProbeBlock) || channels.includes("PROBE");
        const isReadOnly = !isProbeBlock && (Boolean(block.isReadOnlyBlock) || ((Boolean(block.hasReadBlock) || channels.includes("READ")) && channels.length === 1));
        const hasExecBlock = Boolean(block.hasExecBlock) || channels.includes("EXEC"), isExecOnly = Boolean(block.isExecOnlyBlock) || (hasExecBlock && channels.length === 1);
        const hasAttachBlock = Boolean(block.hasAttachBlock) || channels.includes("ATTACH"), isAttachOnly = Boolean(block.isAttachOnlyBlock) || (hasAttachBlock && channels.length === 1);
        const hasFormBlock = Boolean(block.hasFormBlock) || channels.includes("FORM"), isFormOnly = Boolean(block.isFormOnlyBlock) || (hasFormBlock && channels.length === 1);
        const isSprintOnly = Boolean(block.isSprintOnlyBlock) || ((Boolean(block.hasSprintBlock) || channels.includes("SPRINT")) && channels.length === 1);
        const attachCardBlocks = hasAttachBlock ? this._expandAttachCardBlocks(block) : [];
        const attachStates = attachCardBlocks.map((cb) => this.attachController.ensureCardState(cb));
        const aState = attachStates[0] || null;
        const aBadge = attachStates.length > 1 ? AttachSubCardHelper.summarizeAttachStates(attachStates) : aState;
        const eState = hasExecBlock && this.execController ? this.execController.ensureCardState(block) : null;
        if (eState && (eState.enqueued || eState.execId || eState.status === "ENQUEUED") && eState.queued === undefined) eState.queued = true;
        const st = this.blockStates.get(block.blockId) || {};
        if (st.highRiskBlocked && !st.highRisk) st.highRisk = true;
        const pState = isProbeBlock ? this.probeController.ensureCardState(block, this.turns) : null;
        const rState = isReadOnly && this.readController ? this.readController.ensureCardState(block) : null;
        const isBusy = isProbeBlock ? Boolean(pState.busy) : isReadOnly ? Boolean(rState?.busy) : Boolean(st.busy || eState?.busy || attachStates.some((as) => as.busy));
        const d = { channels, isProbeBlock, isReadOnly, hasExecBlock, isExecOnly, hasAttachBlock, isAttachOnly, hasFormBlock, isFormOnly, isSprintOnly, attachCardBlocks, aState, eState, st, pState, rState, isBusy };
        const folded = Boolean(st.folded);
        if (block.preEl?.style) { block.preEl.style.maxHeight = folded ? "135px" : ""; block.preEl.style.overflowY = folded ? "hidden" : ""; }
        const activeBadgeText = isProbeBlock ? pState.badgeText : isReadOnly ? rState?.badgeText : st.badgeText || aBadge?.badgeText || eState?.badgeText;
        const activeBadgeTone = isProbeBlock ? pState.badgeTone : isReadOnly ? rState?.badgeTone : st.badgeText ? st.badgeTone : aBadge?.badgeText ? aBadge.badgeTone : st.badgeTone;
        const isErrBanner = Boolean(activeBadgeText && activeBadgeTone === "err");
        if (isErrBanner && block.isCaptureBlock && !this.appliedBlockIds.has(block.blockId) && st.highRisk === undefined) st.highRisk = true;
        let bottomBar = typeof barScope.querySelector === "function" ? barScope.querySelector(`[data-gemx-bottom="${block.blockId}"]`) : null;
        if (!bottomBar) {
          bottomBar = this.doc.createElement("div");
          bottomBar.setAttribute("data-gemx-injected", "1"); bottomBar.setAttribute("data-gemx-bottom", block.blockId);
          this._insertAfterPreOrAppend(host, block.preEl, bottomBar);
        }
        if (isErrBanner) bottomBar.setAttribute?.("data-gemx-error-banner", "1");
        else bottomBar.removeAttribute?.("data-gemx-error-banner");
        bottomBar.style.cssText =
          "display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:7px 11px;margin:6px 0 8px 0;border-radius:8px;" +
          (isErrBanner ? "background:rgba(69,10,10,0.88);border:1px solid rgba(248,113,113,0.65);" : "background:#0f172a;border:1px solid #334155;") +
          "color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11.5px;user-select:text;";
        bottomBar.innerHTML = "";
        const leftWrap = this.doc.createElement("div"), isEmailOnly = EmailCardMountAdapter.isEmailOnlyBlock(block);
        const chanSummary = isEmailOnly ? EmailCardMountAdapter.formatChannelSummary(block) : this._formatCaptureBarSummary(block, d);
        leftWrap.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
        const titleSpan = Object.assign(this.doc.createElement("span"), { textContent: `${chanSummary} (${block.lineCount}L, ${(block.byteCount / 1024).toFixed(1)} KB)` });
        titleSpan.style.fontWeight = "600";
        leftWrap.appendChild(titleSpan);
        if (block.isCaptureBlock) {
          const integrityPill = this.doc.createElement("span"), closedOk = block.allTagsClosed !== false;
          integrityPill.textContent = closedOk ? "✓ Complete" : `⚠️ Unclosed [${block.unclosedTag || "TAG"}]`;
          integrityPill.style.cssText = closedOk
            ? "padding:1px 6px;border-radius:4px;font-size:10.5px;font-weight:700;background:rgba(22,163,74,0.22);color:#86efac;border:1px solid rgba(34,197,94,0.4);"
            : "padding:1px 6px;border-radius:4px;font-size:10.5px;font-weight:700;background:rgba(217,119,6,0.28);color:#fcd34d;border:1px solid rgba(245,158,11,0.55);";
          leftWrap.appendChild(integrityPill);
          const dispBlock = block.ordinal ? block : { ...block, turnNumber: block.turnNumber || turn.turnNumber || 1, ordinal: captureOrdinal };
          this.dispositionTracker?.renderBarControls?.(this.doc, dispBlock, leftWrap, { inferCtx: this, onChange: () => this._decorateCaptureBlocks({ force: true }) });
        }
        bottomBar.appendChild(leftWrap);
        const right = this.doc.createElement("div");
        right.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;";
        if (activeBadgeText) {
          const color = activeBadgeTone === "ok" ? "#86efac" : activeBadgeTone === "err" ? "#fca5a5" : activeBadgeTone === "warn" ? "#fcd34d" : "#bae6fd";
          const badge = Object.assign(this.doc.createElement("span"), { textContent: activeBadgeText });
          badge.style.cssText = `font-weight:600;color:${color};`;
          right.appendChild(badge);
        }
        const mkBtn = (label, bg, title, onClick, disabledOverride = null) => {
          const b = Object.assign(this.doc.createElement("button"), { type: "button", textContent: label, disabled: disabledOverride !== null ? Boolean(disabledOverride) : isBusy });
          if (title) b.title = title;
          b.style.cssText = `border:1px solid #475569;background:${bg};color:#fff;border-radius:5px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;`;
          b.addEventListener("click", onClick);
          return b;
        };
        const toggleFoldAnchored = (anchorEl) => {
          const curEntry = this.blockStates.get(block.blockId) || {};
          this.blockStates.set(block.blockId, { ...curEntry, folded: !Boolean(curEntry.folded) });
          this._decorateCaptureBlocks({ force: true });
          anchorEl?.scrollIntoView?.({ behavior: "auto", block: "nearest" });
        };
        if (!isEmailOnly) this._appendCaptureBarActions(block, right, mkBtn, d, sprintActiveOrPaused);
        if (isErrBanner) QuarantineView.appendCopyErrorButton(this.doc, right, st.quarantined ? QuarantineView.formatErrorCopyText(st, activeBadgeText) : activeBadgeText, { win: this.win });
        right.appendChild(mkBtn(folded ? "↕ Expand" : "↕ Fold", "#334155", "Toggle block height", () => toggleFoldAnchored(bottomBar)));
        bottomBar.appendChild(right);
        this._renderCaptureWorkbenches(block, bottomBar, barScope, d);
        IngestReceiptDrawer.renderReceiptDrawer(this, block, bottomBar, barScope);
        if (block.hasEmailReadBlock || block.hasEmailDraftBlock) this.emailMountAdapter?.decorateBlock?.(this.doc, block, bottomBar, { onRefresh: () => this._decorateCaptureBlocks({ force: true }) });
        QuarantineView.syncTallBlockTopStrip(this, block, host, barScope, bottomBar, chanSummary, folded, TALL_BLOCK_JUMP_MIN_LINES, mkBtn, toggleFoldAnchored);
      }
    }
  }

  _ensureAbortToastMounted() {
    const anchorParent = this.els?.shell || this.els?.testToast?.parentNode || this.els?.quotaToast?.parentNode || null;
    if (!this.els.abortToast && anchorParent && this.doc && typeof this.doc.createElement === "function") {
      const aToast = Object.assign(this.doc.createElement("div"), { className: "gemx-toast", id: "gxAbortToast" });
      const aMsg = Object.assign(this.doc.createElement("span"), { id: "gxAbortMsg", textContent: "⚠️ Latest turn aborted" });
      const btnStage = Object.assign(this.doc.createElement("button"), { type: "button", className: "gx-btn", id: "gxBtnAbortStage", textContent: FailedTurnRecoveryTracker.LABEL_STAGE_DRAFT });
      const btnSend = Object.assign(this.doc.createElement("button"), { type: "button", className: "gx-btn danger", id: "gxBtnAbortSend", textContent: FailedTurnRecoveryTracker.LABEL_SEND_DRAFT });
      const btnDis = Object.assign(this.doc.createElement("button"), { type: "button", className: "gx-btn", id: "gxBtnDismissAbort", textContent: "✕" });
      aToast.appendChild(aMsg); aToast.appendChild(btnStage); aToast.appendChild(btnSend); aToast.appendChild(btnDis);
      const refEl = this.els.testToast || this.els.quotaToast || null;
      if (refEl && refEl.parentNode === anchorParent) anchorParent.insertBefore(aToast, refEl.nextSibling);
      else anchorParent.appendChild(aToast);
      HudToastSurfaceHelper.setToastVisible(aToast, false, this.doc);
      Object.assign(this.els, { abortToast: aToast, abortMsg: aMsg, btnAbortStage: btnStage, btnAbortSend: btnSend, btnDismissAbort: btnDis });
    }
    if (this.els.btnAbortStage && !this._abortToastListenersBound) {
      this._abortToastListenersBound = true;
      this.els.btnAbortStage.addEventListener("click", () => { if (this._activeAbortTurn) this._triggerAbortedTurnRetry(this._activeAbortTurn, false); });
      this.els.btnAbortSend?.addEventListener("click", () => { if (this._activeAbortTurn) this._triggerAbortedTurnRetry(this._activeAbortTurn, true); });
      this.els.btnDismissAbort?.addEventListener("click", () => {
        if (this._activeAbortKey) this._dismissedAbortTurnKey = this._activeAbortKey;
        if (this._activeAbortTurn) HudToastSurfaceHelper.markAbortDismissed(this.win?.location?.pathname || this._appliedScopePath || "/app", this._activeAbortTurn.turnNumber, this.sessionStore);
        HudToastSurfaceHelper.setToastVisible(this.els.abortToast, false, this.doc);
      });
    }
  }

  _buildAbortTurnKey(turn) {
    if (!turn) return "";
    const rsn = turn.explicitErrorText || turn.failureVerdict?.reasonCode || "failed";
    return `${this._appliedScopePath || "/app"}#t${turn.turnNumber}:${rsn}`;
  }

  _syncLatestAbortedTurnToast() {
    StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ hud: this, trigger: "dom_mount" });
    this._ensureAbortToastMounted();
    if (!this.els?.abortToast) return false;
    const lastTurn = this.turns.length > 0 ? this.turns[this.turns.length - 1] : null;
    const verdict = lastTurn?.failureVerdict || null;
    const hasClosedCapture = (lastTurn?.captureBlocks || []).some((b) => b && b.isCaptureBlock && b.allTagsClosed !== false);
    const benignCaptureWarn = hasClosedCapture && !lastTurn?.explicitErrorText && (verdict?.reasonCode === "MISSING_ACTION_BAR" || verdict?.reasonCode === "MISSING_TELEMETRY_FOOTER");
    const isAborted = Boolean(lastTurn && !lastTurn.isStreaming && !benignCaptureWarn && !this._hasActiveThinkingOrStreaming(this.turns) && ((verdict && verdict.isFailed) || lastTurn.explicitErrorText));
    const liveScope = this.win?.location?.pathname || this._appliedScopePath || "/app", abortKey = this._buildAbortTurnKey(lastTurn);
    const dismissed = Boolean(abortKey && (this._dismissedAbortTurnKey === abortKey || HudToastSurfaceHelper.isAbortDismissed(liveScope, lastTurn.turnNumber, this.sessionStore)));
    if (!isAborted || this.sprintController?.isRunning?.() || dismissed) {
      Object.assign(this, { _activeAbortTurn: null, _activeAbortKey: "" });
      HudToastSurfaceHelper.setToastVisible(this.els.abortToast, false, this.doc);
      return false;
    }
    Object.assign(this, { _activeAbortTurn: lastTurn, _activeAbortKey: abortKey });
    const spec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(lastTurn, {
      tracker: this.recoveryTracker, sprintController: this.sprintController, injector: this.injector, ledger: this.ledger,
    });
    const savedSuffix = spec.preservedChars > 0 ? ` · ${spec.preservedChars.toLocaleString()} pre-wipe chars` : "";
    if (this.els.abortMsg) this.els.abortMsg.textContent = `⚠️ Turn #${lastTurn.turnNumber} aborted (${spec.reasonLabel})${savedSuffix}`;
    HudToastSurfaceHelper.setToastVisible(this.els.abortToast, true, this.doc);
    return true;
  }

  async _triggerAbortedTurnRetry(turn, shouldSend = false) {
    const ctx = {
      tracker: this.recoveryTracker, sprintController: this.sprintController,
      readController: this.readController, probeController: this.probeController,
      injector: this.injector, ledger: this.ledger, turns: this.turns,
    };
    const spec = FailedTurnRecoveryTracker.resolveTurnRecoverySpec(turn, ctx);
    if (!spec.draft) {
      this.showNotice("No prompt or pre-wipe draft available to retry.", true);
      return { ok: false };
    }
    const fwd = RetryFileSpecRelay.buildAbortedRetryForwardOpts({ ...ctx, spec, snap: spec.snap, turn });
    this._dismissedAbortTurnKey = this._buildAbortTurnKey(turn);
    HudToastSurfaceHelper.markAbortDismissed(this.win?.location?.pathname || this._appliedScopePath || "/app", turn?.turnNumber, this.sessionStore);
    HudToastSurfaceHelper.setToastVisible(this.els?.abortToast, false, this.doc);
    const res = await FailedTurnRecoveryTracker.dispatchAbortedTurnRetry(turn, {
      ...ctx, ...fwd, hud: this, shouldSend: Boolean(shouldSend), retryDelayMs: 0, runtimeMessenger: this.runtimeMessenger,
    });
    const meta = { fileSpecs: res?.fileSpecs || fwd.fileSpecs, ...(fwd.model ? { model: fwd.model } : {}), ...(fwd.tier ? { tier: fwd.tier } : {}) };
    if (!shouldSend || typeof this.runtimeMessenger !== "function") {
      if (!res?.ok) return { ok: false };
      this.showNotice(`Staged Turn #${turn.turnNumber} pre-wipe retry draft in composer (review & press Send).`, false);
      return { ok: true, sent: false, draft: spec.draft, gear: spec.sendGear, ...meta };
    }
    const sendRes = res?.relayResult || null, stCode = String(sendRes?.statusCode || "").toUpperCase();
    if (sendRes && sendRes.sent === false && (sendRes.quotaDowngraded || stCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED || stCode === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI)) {
      this.showQuotaOverrideToast({
        gear: spec.sendGear, statusCode: stCode, quotaDowngraded: Boolean(sendRes.quotaDowngraded || stCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED),
        pageState: sendRes.pageState || "", activeSummary: sendRes.activeSummary || "", logMsg: sendRes.logMsg || "",
        onSendAnyway: () => this.runtimeMessenger({ type: GemxConfig.MSG.TRIGGER_SEND_IN_TAB, stripGearTag: false }),
        onStripGearAndSend: () => this.runtimeMessenger({ type: GemxConfig.MSG.TRIGGER_SEND_IN_TAB, stripGearTag: true }),
      });
      return { ok: false, heldForPicker: true, draft: spec.draft, gear: spec.sendGear };
    }
    if (!sendRes || !sendRes.ok) {
      this.showNotice(`Retry send error: ${(sendRes && sendRes.error) || "send failed"}`, true);
      return { ok: false, error: sendRes?.error || "send failed" };
    }
    this.onVerifiedEffort?.(spec.sendGear);
    this.showNotice(`🚀 Sent Turn #${turn.turnNumber} retry w/ pre-wipe draft [${spec.sendGear}].`, false);
    return { ok: true, sent: true, draft: spec.draft, gear: spec.sendGear, ...meta };
  }

  _decorateAbortedTurns(opts = {}) {
    this._syncLatestAbortedTurnToast();
    if (!opts?.force && this._hasActiveGemxSelection()) {
      this._selectionFreezePending = true;
      this._ensureSelectionClearListener();
      return;
    }
    if (!this.doc || typeof this.doc.createElement !== "function") return;
    this.responseActionBar?.decorateTurns(this.turns, { force: Boolean(opts?.force), shadowRoot: this.shadow || null, win: this.win || null });
    for (let i = 0; i < this.turns.length; i++) {
      const turn = this.turns[i];
      const host = turn.responseEl || (turn.userEl && (turn.userEl.parentNode || turn.userEl)) || null;
      if (!host || typeof host.appendChild !== "function") continue;
      FailedTurnRecoveryTracker.renderRecoveryBanner(this.doc, turn, host, {
        isLastTurn: i === this.turns.length - 1, force: Boolean(opts?.force), shadowRoot: this.shadow || null, win: this.win || null,
        tracker: this.recoveryTracker, sprintController: this.sprintController, injector: this.injector, ledger: this.ledger,
        onTriggerRetry: (t, sendNow) => this._triggerAbortedTurnRetry(t, sendNow), onNotify: (msg, isErr) => this.showNotice(msg, Boolean(isErr)),
        onSelectionDeferred: () => { this._selectionFreezePending = true; this._ensureSelectionClearListener(); },
      });
    }
  }

  _appendKvFileRows(tb, f) {
    const tr = this.doc.createElement("tr");
    const constituents = Array.isArray(f.constituentFiles) ? f.constituentFiles : [];
    const hasConstituents = constituents.length > 0;
    const bundleKey = f.rowKey || f.relPath || f.chipName;
    const isExpanded = hasConstituents && this.expandedKvBundles.has(bundleKey);

    const fileTd = this.doc.createElement("td");
    if (hasConstituents) {
      const expBtn = this.doc.createElement("button");
      expBtn.type = "button";
      expBtn.className = "gx-exp-btn";
      expBtn.setAttribute("data-kv-expand", bundleKey);
      expBtn.textContent = isExpanded ? "▼" : "▶";
      expBtn.title = isExpanded
        ? "Collapse constituent files inside this bundle/pack"
        : `Expand ${constituents.length} constituent file(s) inside this bundle/pack`;
      expBtn.addEventListener("click", () => {
        if (this.expandedKvBundles.has(bundleKey)) this.expandedKvBundles.delete(bundleKey);
        else this.expandedKvBundles.add(bundleKey);
        this.renderDrawer();
      });
      fileTd.appendChild(expBtn);
    }

    const codeEl = this.doc.createElement("code");
    codeEl.textContent = f.relPath || f.chipName;
    fileTd.appendChild(codeEl);

    if (hasConstituents) {
      const countSpan = this.doc.createElement("span");
      countSpan.className = "gx-bundle-meta";
      const staleNote = f.staleConstituentCount > 0 ? `, ${f.staleConstituentCount} stale` : "";
      countSpan.textContent = `(${constituents.length} files${staleNote})`;
      fileTd.appendChild(countSpan);
    }

    if (!f.relPath && (f.isAmbiguous || (f.ambiguousCandidates && f.ambiguousCandidates.length > 1))) {
      const ambPill = this.doc.createElement("span");
      ambPill.className = "gx-ambig-pill";
      ambPill.textContent = "(ambiguous path)";
      const candList =
        Array.isArray(f.ambiguousCandidates) && f.ambiguousCandidates.length > 0
          ? f.ambiguousCandidates.join(", ")
          : "multiple workspace files";
      ambPill.title =
        `Multiple workspace files share basename '${f.chipName}': ${candList}. ` +
        "Attach via Quick-Attach above or re-upload to bind exact path.";
      fileTd.appendChild(ambPill);
    }
    tr.appendChild(fileTd);

    const turnTd = this.doc.createElement("td");
    turnTd.textContent = `#${f.uploadedTurn}`;
    tr.appendChild(turnTd);

    const tokTd = this.doc.createElement("td");
    tokTd.textContent = f.estTokens > 0 ? GemxConfig.formatCompactTokens(f.estTokens) : "?";
    tr.appendChild(tokTd);

    const ageTd = this.doc.createElement("td");
    ageTd.textContent = GemxConfig.formatCompactTokens(f.tokensSinceUpload);
    tr.appendChild(ageTd);

    const stTd = this.doc.createElement("td");
    const stPill = this.doc.createElement("span");
    stPill.className = `st-pill st-${f.status}`;
    stPill.textContent = f.status;
    stTd.appendChild(stPill);
    tr.appendChild(stTd);

    const actTd = this.doc.createElement("td");
    if (f.relPath && !f.isAmbiguous && this.bridgeOnline && this.injector) {
      const rb = this.doc.createElement("button");
      rb.className = f.needsReattach ? "gx-btn danger" : "gx-btn";
      rb.textContent = f.status === "STALE_ON_DISK" ? "Re-Attach Fresh" : "Re-Attach";
      rb.addEventListener("click", async () => {
        try {
          await this.injector.stageFileFromBridge(f.relPath, "", this.workspaceFiles);
          this.showNotice(`Re-attached fresh ${f.relPath}.`);
        } catch (err) {
          this.showNotice(err.message, true);
        }
      });
      actTd.appendChild(rb);
    } else {
      actTd.textContent = "—";
    }
    tr.appendChild(actTd);
    tb.appendChild(tr);

    if (isExpanded) {
      for (const cf of constituents) {
        const subTr = this.doc.createElement("tr");
        subTr.className = "gx-sub-row";
        subTr.setAttribute("data-constituent-of", bundleKey);

        const subFileTd = this.doc.createElement("td");
        subFileTd.style.paddingLeft = "22px";
        const arrowSpan = this.doc.createElement("span");
        arrowSpan.style.color = "#64748b";
        arrowSpan.textContent = "↳ ";
        const subCode = this.doc.createElement("code");
        subCode.textContent = cf.relPath;
        subFileTd.appendChild(arrowSpan);
        subFileTd.appendChild(subCode);
        subTr.appendChild(subFileTd);

        const subTurnTd = this.doc.createElement("td");
        subTurnTd.style.color = "#64748b";
        subTurnTd.textContent = `#${f.uploadedTurn}`;
        subTr.appendChild(subTurnTd);

        const subTokTd = this.doc.createElement("td");
        subTokTd.textContent = cf.estTokens > 0 ? GemxConfig.formatCompactTokens(cf.estTokens) : "0";
        subTr.appendChild(subTokTd);

        const subAgeTd = this.doc.createElement("td");
        subAgeTd.style.color = "#64748b";
        subAgeTd.textContent = GemxConfig.formatCompactTokens(f.tokensSinceUpload);
        subTr.appendChild(subAgeTd);

        const subStTd = this.doc.createElement("td");
        const subPill = this.doc.createElement("span");
        subPill.className = `st-pill st-${cf.status}`;
        subPill.textContent = cf.status;
        subStTd.appendChild(subPill);
        subTr.appendChild(subStTd);

        const subActTd = this.doc.createElement("td");
        if (cf.relPath && this.bridgeOnline && this.injector) {
          const cb = this.doc.createElement("button");
          cb.className = cf.needsReattach ? "gx-btn danger" : "gx-btn";
          cb.textContent = cf.status === "STALE_ON_DISK" ? "Re-Attach Fresh" : "Attach";
          cb.addEventListener("click", async () => {
            try {
              await this.injector.stageFileFromBridge(cf.relPath, "", this.workspaceFiles);
              this.showNotice(`Attached ${cf.relPath} in prompt tray.`);
            } catch (err) {
              this.showNotice(err.message, true);
            }
          });
          subActTd.appendChild(cb);
        } else {
          subActTd.textContent = "—";
        }
        subTr.appendChild(subActTd);
        tb.appendChild(subTr);
      }
    }
  }

  /** Renders the currently open GemX drawer (seed, sprint, toc, or kv). */
  renderDrawer() {
    if (!this.drawerMode || !this.els.drawerBody) return;
    const body = this.els.drawerBody;
    const hasDrawerContent =
      (Array.isArray(body.children) && body.children.length > 0) ||
      Boolean(body.firstChild || body.innerHTML);
    if (
      hasDrawerContent &&
      SprintHudRenderer.hasActiveDrawerSelection(body, this.doc, this.shadow)
    ) {
      return;
    }
    body.innerHTML = "";
    if (this.els.autoAttachWrap) this.els.autoAttachWrap.style.display = this.drawerMode === "kv" ? "inline-flex" : "none";
    if (this.els.autoOpenQuarWrap) this.els.autoOpenQuarWrap.style.display = this.drawerMode === "kv" ? "inline-flex" : "none";
    if (this.els.autoAttachSel) this.els.autoAttachSel.value = this.autoAttachMode;
    if (this.els.autoOpenQuarChk) this.els.autoOpenQuarChk.checked = Boolean(this.autoOpenQuarantineInEmacs);

    if (this.drawerMode === "seed") {
      if (this.seedRenderer) {
        this.seedRenderer.renderSeedDrawer(this.els.drawerTitle, body);
      } else {
        this.els.drawerTitle.textContent = GemxConfig.UI_LABELS?.DRAWER_SEED_TITLE || "3-Tier Quick-Seed Launcher";
        body.textContent = "Loading Quick-Seeds…";
        import("./SeedHudRenderer.js").then(({ SeedHudRenderer }) => {
          if (!this.seedRenderer) {
            this.mountSeedControls(new SeedHudRenderer({ doc: this.doc, bridge: this.bridge, injector: this.injector, runtimeMessenger: this.runtimeMessenger, onNotify: (m, e) => this.showNotice(m, e) }));
          }
          if (this.drawerMode === "seed") this.renderDrawer();
        }).catch(() => {});
      }
      return;
    }
    if (this.drawerMode === "sprint") {
      this.sprintRenderer?.renderSprintDrawer(this.els.drawerTitle, body, this.ledger);
      return;
    }
    if (this.drawerMode === "toc") {
      this.els.drawerTitle.textContent = `Conversation Turn Navigator (${this.turns.length} Turns)`;
      if (this.turns.length === 0) {
        body.textContent = "No conversation turns in this tab yet.";
        return;
      }
      for (let idx = 0; idx < this.turns.length; idx++) {
        const t = this.turns[idx];
        const m = this.ledger.turnMetrics[idx];
        const row = this.doc.createElement("div");
        row.className = "toc-row";
        const capCount = t.captureBlocks.filter((b) => b.isCaptureBlock).length;
        const hasProbe = t.captureBlocks.some((b) => b.isProbeBlock || b.channels?.includes("PROBE"));
        const hasSprint = t.captureBlocks.some((b) => b.hasSprintBlock || b.channels?.includes("SPRINT"));
        const hasAttach = t.captureBlocks.some((b) => b.hasAttachBlock || b.channels?.includes("ATTACH"));
        const badges = [
          t.promptGear !== "NONE" ? `[${t.promptGear}]` : "",
          t.attachedChips.length > 0 ? `📎${t.attachedChips.length}` : "",
          hasProbe ? "🔬Probe" : hasSprint ? "🏁Sprint" : hasAttach ? "📎Attach" : capCount > 0 ? `📦${capCount}` : "",
          t.failureVerdict?.isFailed ? "⚠️Aborted" : "",
          m ? `${GemxConfig.formatCompactTokens(m.retainedTurnTokens)} tok` : "",
        ].filter(Boolean).join(" · ");
        const left = this.doc.createElement("span");
        left.textContent = `#${t.turnNumber}: ${t.promptPreview}`;
        const right = this.doc.createElement("span");
        right.style.cssText = "color:#93c5fd;font-size:10.5px;white-space:nowrap;";
        right.textContent = badges;
        row.appendChild(left);
        row.appendChild(right);
        row.addEventListener("click", () => {
          this.activeTurnIndex = idx;
          if (t.userEl) TurnAndThoughtInspector.expandUserPromptIfCollapsed(t.userEl, this.doc);
          this._scrollElementToTopOffset(t.userEl || t.responseEl, PROMPT_TOP_OFFSET_PX);
          this._updateRailSummary();
        });
        body.appendChild(row);
      }
      return;
    }

    const effTokLbl = GemxConfig.formatCompactTokens(this.ledger.effectiveContextTokens);
    this.els.drawerTitle.textContent = `KV-Cache & Turn Token Telemetry — ${effTokLbl} / 1.05M (${this.ledger.ceilingPct}%)`;
    const attachableFiles = this.workspaceFiles.filter((wf) => wf && !wf.external_only && wf.rel_path);
    if (attachableFiles.length > 0 && this.injector) {
      const attachWrap = this.doc.createElement("div");
      const title = this.doc.createElement("div");
      title.className = "gx-sec-title";
      title.textContent = "1. Quick-Attach Workspace Bundle or Spec (Zero Finder Dialog)";
      attachWrap.appendChild(title);
      const row = this.doc.createElement("div");
      row.className = "gemx-attach-row";
      const sel = this.doc.createElement("select");
      sel.className = "gx-sel";
      for (const wf of attachableFiles) {
        const opt = this.doc.createElement("option");
        opt.value = wf.rel_path;
        opt.textContent = `[${wf.category}] ${wf.rel_path} (${(wf.bytes / 1024).toFixed(1)} KB)`;
        sel.appendChild(opt);
      }
      const btn = this.doc.createElement("button");
      btn.className = "gx-btn ok";
      btn.textContent = "+ Attach to Prompt";
      btn.addEventListener("click", async () => {
        if (!sel.value) return;
        try {
          btn.disabled = true;
          btn.textContent = "Uploading…";
          await this.injector.stageFileFromBridge(sel.value, "", this.workspaceFiles);
          this.showNotice(`Staged ${sel.value} in Gemini prompt tray.`);
        } catch (err) {
          this.showNotice(`Upload failed: ${err.message}`, true);
        } finally {
          btn.disabled = false;
          btn.textContent = "+ Attach to Prompt";
        }
      });
      row.appendChild(sel);
      row.appendChild(btn);
      attachWrap.appendChild(row);
      body.appendChild(attachWrap);
    }

    const kvWrap = this.doc.createElement("div");
    const kvTitle = this.doc.createElement("div");
    kvTitle.className = "gx-sec-title";
    kvTitle.textContent = `2. Files in KV Cache (${this.ledger.kvFiles.length} Tracked)`;
    kvWrap.appendChild(kvTitle);
    if (this.ledger.kvFiles.length === 0) {
      const empty = this.doc.createElement("div");
      empty.style.color = "#94a3b8";
      empty.textContent = "No attached files detected in this chat.";
      kvWrap.appendChild(empty);
    } else {
      const tbl = this.doc.createElement("table");
      tbl.className = "gx-tbl";
      tbl.innerHTML = "<thead><tr><th>File</th><th>Turn</th><th>Est. Tok</th><th>Age Tok</th><th>KV Status</th><th>Action</th></tr></thead>";
      const tb = this.doc.createElement("tbody");
      for (const f of this.ledger.kvFiles) this._appendKvFileRows(tb, f);
      tbl.appendChild(tb);
      kvWrap.appendChild(tbl);
    }
    body.appendChild(kvWrap);

    const turnWrap = this.doc.createElement("div");
    const turnTitle = this.doc.createElement("div");
    turnTitle.className = "gx-sec-title";
    turnTitle.textContent = "3. Per-Turn Input / Thinking / Output Tokens & 65.5k Gen Ceiling";
    turnWrap.appendChild(turnTitle);
    const tTbl = this.doc.createElement("table");
    tTbl.className = "gx-tbl";
    tTbl.innerHTML = "<thead><tr><th>Turn</th><th>Gear</th><th>In Tok</th><th>Thought Tok / Steps</th><th>Out Tok</th><th>Gen %</th><th>Cum KV</th></tr></thead>";
    const tTb = this.doc.createElement("tbody");
    for (let i = 0; i < this.ledger.turnMetrics.length; i++) {
      const m = this.ledger.turnMetrics[i];
      const rawTurn = this.turns[i];
      const tr = this.doc.createElement("tr");
      const dur = m.thoughtDurationSec !== null ? ` (${m.thoughtDurationSec}s)` : "";
      const headings = rawTurn?.thinking?.stepHeadings?.length > 0 ? rawTurn.thinking.stepHeadings.slice(0, 3).join(" → ") : "";
      const headingsHtml = headings ? `<div style="color:#94a3b8;font-size:10px;">${headings}</div>` : "";
      tr.innerHTML =
        `<td>#${m.turnNumber}</td><td>${m.runtimeEffort || m.promptGear}</td>` +
        `<td>${GemxConfig.formatCompactTokens(m.inputTokens)}</td>` +
        `<td class="th-cell">${GemxConfig.formatCompactTokens(m.thoughtTokens)}${dur}${headingsHtml}</td>` +
        `<td>${GemxConfig.formatCompactTokens(m.outputTokens)}</td>` +
        `<td>${m.outputCeilingPct}%</td><td>${GemxConfig.formatCompactTokens(m.cumulativeKvTokens)}</td>`;
      if (rawTurn?.responseEl && m.thoughtTokens === 0 && (rawTurn.thinking?.present || rawTurn.thinking?.hasMoreMenuButton)) {
        const revBtn = this.doc.createElement("button");
        revBtn.className = "gx-btn";
        revBtn.style.marginLeft = "6px";
        revBtn.textContent = "Reveal Steps";
        revBtn.addEventListener("click", async () => {
          await TurnAndThoughtInspector.revealThinkingViaMoreMenu(rawTurn.responseEl, this.doc);
          setTimeout(() => this.refreshFromDom(), 350);
        });
        tr.querySelector(".th-cell")?.appendChild(revBtn);
      }
      tTb.appendChild(tr);
    }
    tTbl.appendChild(tTb);
    turnWrap.appendChild(tTbl);
    body.appendChild(turnWrap);
  }
}
