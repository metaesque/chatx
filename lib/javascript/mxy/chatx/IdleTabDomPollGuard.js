/** Pauses DOM-clone polling on idle unfocused non-sprint tabs and resumes on focus or sprint start. */

import { GemxConfig } from "./GemxConfig.js";
import { SprintTitlePin } from "./SprintTitlePin.js";

const ACTIVE_SPRINT_STATUS_RE =
  /^(?:RUNNING|DISCOVERING|STREAMING|WAITING|REPAIRING|TESTING|FINAL_GATE)/i;

/** Tracks focus, visibility, idle elapsed time, and sprint/stream state to gate DOM polling. */
export class IdleTabDomPollGuard {
  static DEFAULT_IDLE_THRESHOLD_MS = 15000;
  static DEFAULT_REFRESH_DEBOUNCE_MS = 320;
  static DEFAULT_STREAMING_DEBOUNCE_MS = 1000;

  /** Initializes document, window, sprint controller, clock, and resume callback bindings. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.sprintController = opts.sprintController || null;
    this.isSprintActiveFn =
      typeof opts.isSprintActiveFn === "function" ? opts.isSprintActiveFn : null;
    this.isStreamingFn = typeof opts.isStreamingFn === "function" ? opts.isStreamingFn : null;
    this.onResume = typeof opts.onResume === "function" ? opts.onResume : null;
    this.nowFn = typeof opts.nowFn === "function" ? opts.nowFn : () => Date.now();
    this.idleThresholdMs =
      opts.idleThresholdMs !== undefined
        ? Math.max(0, Number(opts.idleThresholdMs) || 0)
        : IdleTabDomPollGuard.DEFAULT_IDLE_THRESHOLD_MS;
    this._focused = typeof opts.focused === "boolean" ? opts.focused : null;
    this._lastActivityMs = this.nowFn();
    this._paused = false;
    this._listeners = [];
  }

  /** Returns true when ctrlOrState represents an actively executing sprint or discovery run. */
  static isActiveSprintState(ctrlOrState = null) {
    if (!ctrlOrState || typeof ctrlOrState !== "object") return false;
    if (typeof ctrlOrState.isRunning === "function") {
      try {
        if (ctrlOrState.isRunning()) return true;
      } catch (_) {}
    }
    const stObj = ctrlOrState.state && typeof ctrlOrState.state === "object"
      ? ctrlOrState.state
      : ctrlOrState;
    const status = String(stObj?.status || "").trim();
    return Boolean(status && ACTIVE_SPRINT_STATUS_RE.test(status));
  }

  /** Returns true when the MAIN-world Gemini runtime reports an active turn stream or thinking. */
  static isStreamingRuntime(win = globalThis.window) {
    const rt = win?.__WMC_GEMINI_RUNTIME__;
    if (typeof rt?.getPageState !== "function") return false;
    const st = rt.getPageState();
    return (
      st === GemxConfig.PAGE_STATES.SUBMITTED_PRE_MOUNT ||
      st === GemxConfig.PAGE_STATES.THINKING ||
      st === GemxConfig.PAGE_STATES.STREAMING
    );
  }

  /** Returns true when GeminiChatHarvester.observeLiveDom should skip DOM cloning while idle. */
  static shouldSkipHarvesterPoll(harvester = null, opts = {}) {
    if (!harvester || opts?.force === true || opts?.ignoreIdleGuard === true) return false;
    const guard = opts?.idlePollGuard || harvester.idlePollGuard || null;
    if (!guard || typeof guard.shouldPausePoll !== "function") return false;
    return Boolean(guard.shouldPausePoll(opts));
  }

  /** Records user, focus, or sprint activity timestamp to reset idle tracking. */
  markActivity(reason = "activity") {
    this._lastActivityMs = this.nowFn();
    const wasPaused = this._paused;
    this._paused = false;
    if (wasPaused && this.onResume) this.onResume(reason);
    return this._lastActivityMs;
  }

  /** Returns true when the tab is hidden or unfocused based on document and focus events. */
  isTabUnfocusedOrHidden() {
    if (this.doc?.hidden === true) return true;
    if (String(this.doc?.visibilityState || "").toLowerCase() === "hidden") return true;
    if (this._focused === false) return true;
    if (typeof this.doc?.hasFocus === "function") {
      try {
        return !this.doc.hasFocus();
      } catch (_) {}
    }
    return false;
  }

  /** Returns true when elapsed time since last activity meets or exceeds idleThresholdMs. */
  isIdle() {
    if (this.idleThresholdMs <= 0) return true;
    return Math.max(0, this.nowFn() - this._lastActivityMs) >= this.idleThresholdMs;
  }

  /** Returns true when DOM-clone polling should pause on this unfocused idle non-sprint tab. */
  shouldPausePoll(opts = {}) {
    if (opts?.force === true) {
      this._paused = false;
      return false;
    }
    const sprintActive = this.isSprintActiveFn
      ? Boolean(this.isSprintActiveFn())
      : IdleTabDomPollGuard.isActiveSprintState(this.sprintController);
    if (sprintActive) {
      this._paused = false;
      return false;
    }
    const streaming = this.isStreamingFn
      ? Boolean(this.isStreamingFn())
      : IdleTabDomPollGuard.isStreamingRuntime(this.win);
    if (streaming) {
      this._paused = false;
      return false;
    }
    const pause = this.isTabUnfocusedOrHidden() && this.isIdle();
    this._paused = pause;
    return pause;
  }

  /** Marks an active sprint transition and immediately wakes paused polling observers. */
  notifySprintActive(reason = "sprint_active") {
    this._lastActivityMs = this.nowFn();
    const wasPaused = this._paused;
    this._paused = false;
    if (wasPaused && this.onResume) this.onResume(reason);
    return true;
  }

  /** Subscribes to window focus/blur and document visibilitychange for instant resume. */
  installListeners() {
    if (this._listeners.length > 0) return this;
    const bind = (target, ev, fn) => {
      if (!target || typeof target.addEventListener !== "function") return;
      target.addEventListener(ev, fn);
      this._listeners.push({ target, ev, fn });
    };
    bind(this.win, "focus", () => {
      this._focused = true;
      this.markActivity("focus");
    });
    bind(this.win, "blur", () => {
      this._focused = false;
      this.shouldPausePoll();
    });
    bind(this.doc, "visibilitychange", () => {
      const hidden =
        this.doc?.hidden === true ||
        String(this.doc?.visibilityState || "").toLowerCase() === "hidden";
      if (!hidden) {
        this.markActivity("visibilitychange");
      } else {
        this.shouldPausePoll();
      }
    });
    return this;
  }

  /** Removes attached focus, blur, and visibilitychange listeners cleanly. */
  dispose() {
    for (const { target, ev, fn } of this._listeners) {
      try {
        target.removeEventListener?.(ev, fn);
      } catch (_) {}
    }
    this._listeners = [];
  }

  static _bindSprintTitleWake(hud, titlePin, pollGuard, isDisposed = () => false) {
    if (!hud?.sprintController) return () => {};
    const sc = hud.sprintController;
    const syncSprintPinAndWake = () => {
      if (isDisposed()) return;
      const liveSc = hud.sprintController;
      if (!liveSc) return;
      const planOrSeed = liveSc.state?.plan || liveSc.state?.seedManifest || null;
      if (planOrSeed) {
        void titlePin.syncForSprint(planOrSeed, { syncSidebar: Boolean(globalThis.chrome?.runtime?.id) });
      }
      if (IdleTabDomPollGuard.isActiveSprintState(liveSc)) pollGuard.notifySprintActive("sprint_state");
    };
    const prevOnState = sc.onStateChange;
    const wrappedOnState = (...args) => {
      if (typeof prevOnState === "function") prevOnState(...args);
      syncSprintPinAndWake();
    };
    sc.onStateChange = wrappedOnState;
    syncSprintPinAndWake();
    return () => {
      if (sc.onStateChange === wrappedOnState) sc.onStateChange = prevOnState;
    };
  }

  static _createIdleReleaseChecker(win, sendMsg) {
    let lastKnownStreaming = false;
    return () => {
      const rt = win?.__WMC_GEMINI_RUNTIME__;
      if (typeof rt?.getPageState !== "function") return;
      const st = rt.getPageState();
      const active = IdleTabDomPollGuard.isStreamingRuntime(win);
      if (lastKnownStreaming && !active) {
        sendMsg({ type: GemxConfig.MSG.RELEASE_STREAM_SLOT, reason: `dom_${st}` }).catch(() => {});
        sendMsg({
          type: GemxConfig.MSG.NOTIFY_TURN_SETTLED,
          chatScope: win?.location?.pathname || "/app",
          url: win?.location?.href || "",
          reason: `dom_${st}`,
        }).catch(() => {});
      }
      lastKnownStreaming = active;
    };
  }

  static _mountDomAndScrollObservers({ doc, win, hud, pollGuard, runRefreshAndObserve, checkIdleRelease, ctx }) {
    const bindTimer = (customFn, hostFn, recv = globalThis) =>
      typeof customFn === "function"
        ? customFn
        : (typeof hostFn === "function" ? (...a) => Reflect.apply(hostFn, recv, a) : null);
    const setT = bindTimer(ctx.setTimeoutFn, globalThis.setTimeout, globalThis);
    const clrT = bindTimer(ctx.clearTimeoutFn, globalThis.clearTimeout, globalThis);
    const rafHost = typeof win?.requestAnimationFrame === "function" ? win : globalThis;
    const raf = bindTimer(ctx.rafFn, rafHost?.requestAnimationFrame, rafHost) || ((fn) => { fn(); return null; });
    const cafHost = typeof win?.cancelAnimationFrame === "function" ? win : globalThis;
    const caf = bindTimer(ctx.cancelRafFn, cafHost?.cancelAnimationFrame, cafHost);
    const idleMs = Math.max(0, Number(ctx.refreshDebounceMs ?? IdleTabDomPollGuard.DEFAULT_REFRESH_DEBOUNCE_MS) || 0);
    const streamMs = Math.max(idleMs, Number(ctx.streamingRefreshDebounceMs ?? IdleTabDomPollGuard.DEFAULT_STREAMING_DEBOUNCE_MS) || 0);
    let disposed = false, refreshTimer = null, scrollSyncQueued = false, scrollRafId = null;

    const scheduleRefresh = () => {
      if (disposed || refreshTimer !== null || pollGuard.shouldPausePoll()) return;
      checkIdleRelease();
      const delayMs = IdleTabDomPollGuard.isStreamingRuntime(win) ? streamMs : idleMs;
      let ranSync = false;
      const id = setT(() => {
        ranSync = true;
        refreshTimer = null;
        if (disposed || pollGuard.shouldPausePoll()) return;
        runRefreshAndObserve();
        checkIdleRelease();
      }, delayMs);
      if (!ranSync && !disposed) refreshTimer = id;
    };

    const ObsCtor = ctx.MutationObserverCtor || win?.MutationObserver || globalThis.MutationObserver;
    let observer = null;
    if (typeof ObsCtor === "function" && doc?.body) {
      observer = new ObsCtor((mutations) => {
        if (disposed || refreshTimer !== null) return;
        for (const m of mutations || []) {
          if (m.target?.closest?.("#wmc-gemx-root") || m.target?.closest?.("[data-gemx-injected]")) continue;
          scheduleRefresh();
          break;
        }
      });
      observer.observe(doc.body, { childList: true, subtree: true, characterData: true });
    }

    const onScroll = (evt) => {
      if (disposed || evt?.target?.closest?.("#wmc-gemx-root") || scrollSyncQueued) return;
      scrollSyncQueued = true;
      let ranSync = false;
      const id = raf(() => {
        ranSync = true;
        scrollRafId = null;
        scrollSyncQueued = false;
        if (!disposed) hud?.syncActiveTurnFromScroll?.();
      });
      if (!ranSync && !disposed) scrollRafId = id;
    };
    doc?.addEventListener?.("scroll", onScroll, { capture: true, passive: true });

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      try { observer?.disconnect?.(); } catch (_) {}
      observer = null;
      if (refreshTimer !== null) { try { clrT?.(refreshTimer); } catch (_) {} refreshTimer = null; }
      if (scrollRafId !== null) { try { caf?.(scrollRafId); } catch (_) {} scrollRafId = null; }
      scrollSyncQueued = false;
      try { doc?.removeEventListener?.("scroll", onScroll, { capture: true }); } catch (_) {}
    };
    return { observer, dispose };
  }

  /** Installs guarded bootstrap MutationObserver, scroll sync, title pin, and poll interval. */
  static installBootstrapPolls(ctx = {}) {
    const doc = ctx.doc || globalThis.document || null;
    const win = ctx.win || globalThis.window || null;
    const hud = ctx.hud || null;
    const thinkingGuard = ctx.thinkingGuard || null;
    const getArchiveController =
      typeof ctx.getArchiveController === "function" ? ctx.getArchiveController : () => null;
    const sendMsg =
      typeof ctx.sendRuntimeMessage === "function" ? ctx.sendRuntimeMessage : async () => ({});
    const titlePin =
      ctx.titlePin ||
      new SprintTitlePin({ doc, win, runtimeMessenger: hud?.runtimeMessenger || sendMsg });
    let disposed = false;
    const attachGuard = (guard) => {
      const archiveCtrl = getArchiveController();
      if (archiveCtrl?.harvester && !archiveCtrl.harvester.idlePollGuard) {
        archiveCtrl.harvester.idlePollGuard = guard;
      }
      return archiveCtrl;
    };
    const runRefreshAndObserve = () => {
      if (disposed) return;
      hud?.refreshFromDom?.();
      attachGuard(pollGuard)?.observeLiveTurns?.().catch(() => {});
      titlePin?.ensurePinned?.();
    };
    const pollGuard =
      ctx.pollGuard ||
      new IdleTabDomPollGuard({
        doc,
        win,
        sprintController: hud?.sprintController || null,
        nowFn: ctx.nowFn,
        idleThresholdMs: ctx.idleThresholdMs,
        onResume: () => runRefreshAndObserve(),
      });
    pollGuard.installListeners();
    if (hud) {
      hud.idlePollGuard = pollGuard;
      hud.sprintTitlePin = titlePin;
    }
    attachGuard(pollGuard);
    const unbindSprintWake = IdleTabDomPollGuard._bindSprintTitleWake(hud, titlePin, pollGuard, () => disposed);
    const checkIdleRelease = IdleTabDomPollGuard._createIdleReleaseChecker(win, sendMsg);
    const domObs = IdleTabDomPollGuard._mountDomAndScrollObservers({
      doc, win, hud, pollGuard, runRefreshAndObserve, checkIdleRelease, ctx,
    });
    const setInt = typeof ctx.setIntervalFn === "function"
      ? ctx.setIntervalFn
      : (...a) => Reflect.apply(globalThis.setInterval, globalThis, a);
    const clrInt = typeof ctx.clearIntervalFn === "function"
      ? ctx.clearIntervalFn
      : (...a) => Reflect.apply(globalThis.clearInterval, globalThis, a);
    const pollTick = () => {
      if (disposed) return false;
      const archiveCtrl = attachGuard(pollGuard);
      if (thinkingGuard?.isStreamSemaphoreEnabled?.()) checkIdleRelease();
      titlePin?.ensurePinned?.();
      if (pollGuard.shouldPausePoll()) return false;
      archiveCtrl?.observeLiveTurns?.().catch(() => {});
      hud?.pollBridgeStatus?.(false)?.catch?.(() => {});
      return true;
    };
    let intervalId = setInt(pollTick, GemxConfig.BRIDGE.POLL_INTERVAL_MS);
    const dispose = () => {
      if (disposed) return false;
      disposed = true;
      if (intervalId !== null && intervalId !== undefined) {
        try { clrInt(intervalId); } catch (_) {}
        intervalId = null;
      }
      domObs.dispose();
      unbindSprintWake();
      pollGuard.dispose();
      if (typeof titlePin?.dispose === "function") titlePin.dispose();
      else titlePin?.unpin?.();
      return true;
    };
    return { pollGuard, titlePin, observer: domObs.observer, intervalId, pollTick, dispose };
  }
}
