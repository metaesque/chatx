/** Zero-asset Web Audio sprint chimes, MV3 notifications, and Sound pill. */

import { GemxConfig } from "./GemxConfig.js";

const ACTIVE_EXEC_STATUSES = new Set([
  "RUNNING",
  "DISCOVERING",
  "STREAMING",
  "TESTING",
  "INGESTING",
  "PACKING",
  "HANDOFF_PACKING",
  "WAITING_STREAM",
  "RETRYING",
  "APPLYING",
  "STAGE0_DISCOVERY",
  "STAGE4_TESTING",
]);

const NON_ACTIVE_PREFIX_RE =
  /^(?:IDLE|STOPPED|COMPLETED|SUPERSEDED|HANDOFF_DONE|AWAITING_MANUAL_ACTIONS|PAUSED|HALTED|ERROR|RUNNER_ERROR|FAILED)(?:_|$)/i;
const ALERT_TARGET_RE =
  /^(?:PAUSED|HALTED|AWAITING_MANUAL_ACTIONS|ERROR|RUNNER_ERROR|FAILED)(?:_|$)/i;
const CLICK_BOUND_APIS = new WeakSet();
const NOTIF_TAB_MAP = new Map();

const SOUND_PILL_STYLES = `
  button.gx-btn.gx-sound-pill { font-size: 10.5px; font-weight: 700; padding: 2px 7px; white-space: nowrap; }
  button.gx-btn.gx-sound-pill.gx-sound-on { background: rgba(6, 95, 70, 0.55); border-color: rgba(52, 211, 153, 0.65); color: #a7f3d0; }
  button.gx-btn.gx-sound-pill.gx-sound-mute { background: rgba(51, 65, 85, 0.75); border-color: rgba(148, 163, 184, 0.45); color: #94a3b8; }
`;

/** Synthesizes Web Audio sprint chimes, MV3 notifications, and Sound pill. */
export class SprintAudioNotifier {
  static MSG_NOTIFY = "GEMX_SPRINT_NOTIFICATION";
  static SETTINGS_FIELD = "sprintSoundEnabled";
  static DEFAULT_SOUND_ENABLED = true;
  static ALERT_TONES_HZ = Object.freeze([659.25, 523.25, 392.0]);
  static COMPLETE_TONES_HZ = Object.freeze([523.25, 659.25]);
  static ICON_DATA_URL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  /** Initialize sound state, Web Audio factory, storage, and transition state. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.storage =
      opts.storage !== undefined ? opts.storage : globalThis.chrome?.storage?.local || null;
    this.runtimeMessenger = opts.runtimeMessenger || null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    this.audioContextFactory =
      typeof opts.audioContextFactory === "function" ? opts.audioContextFactory : null;
    this.soundEnabled =
      opts.soundEnabled !== undefined
        ? Boolean(opts.soundEnabled)
        : SprintAudioNotifier.DEFAULT_SOUND_ENABLED;
    this._audioCtx = null;
    this._pillEl = null;
    this._lastSprintKey = "";
    this._lastStatus = "";
    this._wasActive = false;
    this._lastErrorSig = "";
  }

  /** Return Shadow-DOM CSS rules for the Sprint Drawer Sound ON/MUTE pill. */
  static getStyles() {
    return SOUND_PILL_STYLES;
  }

  /** Format persistent Sprint Drawer pill text as Sound: ON or Sound: MUTE. */
  static formatPillLabel(enabled = true) {
    return enabled ? "Sound: ON" : "Sound: MUTE";
  }

  /** Return true when status represents active sprint execution. */
  static isActiveStatus(status = "") {
    const clean = String(status || "").trim().toUpperCase();
    if (!clean || NON_ACTIVE_PREFIX_RE.test(clean)) return false;
    return ACTIVE_EXEC_STATUSES.has(clean);
  }

  /** Classify a status change into alert, complete, or null. */
  static classifyTransition(prevStatus = "", nextStatus = "", opts = {}) {
    const prev = String(prevStatus || "").trim().toUpperCase();
    const next = String(nextStatus || "").trim().toUpperCase();
    const hasRunnerErr = Boolean(opts?.runnerError);
    if (!next && !hasRunnerErr) return null;
    const fromActive = Boolean(opts?.fromActive) || SprintAudioNotifier.isActiveStatus(prev);
    if (hasRunnerErr && fromActive) return "alert";
    if (!next || prev === next) return null;
    if (fromActive && ALERT_TARGET_RE.test(next)) return "alert";
    if (next === "COMPLETED" && (fromActive || prev === "AWAITING_MANUAL_ACTIONS")) {
      return "complete";
    }
    return null;
  }

  /** Load persisted sprintSoundEnabled setting from chrome.storage.local. */
  async loadPersistentSetting() {
    if (typeof this.storage?.get !== "function") return this.soundEnabled;
    const key = GemxConfig.STORAGE_KEY_SETTINGS;
    return await new Promise((resolve) => {
      let settled = false;
      const finish = (items) => {
        if (settled) return;
        settled = true;
        const saved = items?.[key];
        if (saved && saved[SprintAudioNotifier.SETTINGS_FIELD] !== undefined) {
          this.soundEnabled = Boolean(saved[SprintAudioNotifier.SETTINGS_FIELD]);
        }
        this.syncPill(this._pillEl);
        resolve(this.soundEnabled);
      };
      try {
        const maybePromise = this.storage.get([key], finish);
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(finish).catch(() => finish(null));
        }
      } catch (_) {
        finish(null);
      }
    });
  }

  /** Update sprintSoundEnabled state, sync pill UI, and persist to storage. */
  async setSoundEnabled(enabled, persist = true) {
    const clean = Boolean(enabled);
    this.soundEnabled = clean;
    this.syncPill(this._pillEl);
    if (persist && typeof this.storage?.get === "function" && typeof this.storage?.set === "function") {
      const key = GemxConfig.STORAGE_KEY_SETTINGS;
      await new Promise((resolve) => {
        let done = false;
        const save = (items) => {
          if (done) return;
          done = true;
          const prev = items?.[key] && typeof items[key] === "object" ? items[key] : {};
          const payload = { [key]: { ...prev, [SprintAudioNotifier.SETTINGS_FIELD]: clean } };
          try {
            const p = this.storage.set(payload, () => resolve(clean));
            if (p && typeof p.then === "function") p.then(() => resolve(clean)).catch(() => resolve(clean));
            else if (this.storage.set.length < 2) resolve(clean);
          } catch (_) {
            resolve(clean);
          }
        };
        try {
          const g = this.storage.get([key], save);
          if (g && typeof g.then === "function") g.then(save).catch(() => save(null));
        } catch (_) {
          save(null);
        }
      });
    }
    return clean;
  }

  /** Flip sprintSoundEnabled between ON and MUTE and notify the operator. */
  async toggleSoundEnabled() {
    const next = await this.setSoundEnabled(!this.soundEnabled, true);
    this.onNotify?.(
      next
        ? "Sprint sound alerts ON (pause, error, and completion chimes enabled)."
        : "Sprint sound alerts MUTED.",
      false
    );
    return next;
  }

  /** Synchronize label, classes, and aria-pressed on a Sound pill button. */
  syncPill(pillEl = this._pillEl) {
    if (!pillEl) return null;
    this._pillEl = pillEl;
    const on = Boolean(this.soundEnabled);
    pillEl.textContent = SprintAudioNotifier.formatPillLabel(on);
    pillEl.title = on
      ? "Audible Web Audio sprint chimes enabled (click to mute)"
      : "Audible Web Audio sprint chimes muted (click to enable)";
    pillEl.setAttribute?.("aria-pressed", on ? "true" : "false");
    if (pillEl.dataset) pillEl.dataset.soundState = on ? "on" : "mute";
    pillEl.classList?.toggle?.("gx-sound-on", on);
    pillEl.classList?.toggle?.("gx-sound-mute", !on);
    return pillEl;
  }

  _resolveAudioContext() {
    if (this._audioCtx && this._audioCtx.state !== "closed") return this._audioCtx;
    try {
      if (this.audioContextFactory) {
        this._audioCtx = this.audioContextFactory();
      } else {
        const Ctor =
          this.win?.AudioContext ||
          this.win?.webkitAudioContext ||
          globalThis.AudioContext ||
          globalThis.webkitAudioContext ||
          null;
        this._audioCtx = typeof Ctor === "function" ? new Ctor() : null;
      }
    } catch (_) {
      this._audioCtx = null;
    }
    return this._audioCtx;
  }

  /** Synthesize 3-tone descending alert or 2-tone ascending completion chime. */
  playChime(kind = "alert") {
    const normKind = kind === "complete" ? "complete" : "alert";
    if (!this.soundEnabled) {
      return { played: false, muted: true, kind: normKind, tones: [] };
    }
    const ctx = this._resolveAudioContext();
    if (!ctx || typeof ctx.createOscillator !== "function" || typeof ctx.createGain !== "function") {
      return { played: false, muted: false, unavailable: true, kind: normKind, tones: [] };
    }
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      Promise.resolve(ctx.resume()).catch(() => {});
    }
    const isComplete = normKind === "complete";
    const tones = isComplete
      ? SprintAudioNotifier.COMPLETE_TONES_HZ
      : SprintAudioNotifier.ALERT_TONES_HZ;
    const wave = isComplete ? "sine" : "triangle";
    const stepSec = isComplete ? 0.14 : 0.12;
    const durSec = isComplete ? 0.16 : 0.13;
    const peakGain = isComplete ? 0.12 : 0.18;
    const baseTime = Math.max(0, Number(ctx.currentTime) || 0);

    try {
      for (let i = 0; i < tones.length; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const t0 = baseTime + i * stepSec;
        osc.type = wave;
        if (typeof osc.frequency?.setValueAtTime === "function") {
          osc.frequency.setValueAtTime(tones[i], t0);
        } else if (osc.frequency) {
          osc.frequency.value = tones[i];
        }
        gain.gain?.setValueAtTime?.(0.001, t0);
        gain.gain?.linearRampToValueAtTime?.(peakGain, t0 + 0.015);
        gain.gain?.exponentialRampToValueAtTime?.(0.001, t0 + durSec);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + durSec + 0.01);
      }
      return { played: true, muted: false, kind: normKind, tones: Array.from(tones) };
    } catch (_) {
      return { played: false, muted: false, unavailable: true, kind: normKind, tones: [] };
    }
  }

  _sendMv3Alert(kind, { status = "", sprintId = "", title = "", message = "" } = {}) {
    const fn =
      typeof this.runtimeMessenger === "function"
        ? this.runtimeMessenger
        : typeof this._messengerGetter === "function"
        ? this._messengerGetter()
        : null;
    if (typeof fn !== "function") return;
    Promise.resolve(
      fn({
        type: SprintAudioNotifier.MSG_NOTIFY,
        kind,
        status,
        sprintId,
        title,
        message,
        muted: !this.soundEnabled,
      })
    ).catch(() => {});
  }

  /** Evaluate sprint state transitions and fire chimes plus MV3 notifications. */
  observeSprintState(state = null, ctrl = null) {
    if (!state || typeof state !== "object") return { triggered: false, kind: null };
    const status = String(state.status || "").trim().toUpperCase();
    const sprintId = String(state.plan?.sprint_id || state.seedManifest?.sprint_id || "").trim();
    const sprintTitle = String(
      state.plan?.title || state.seedManifest?.title || sprintId || "Sprint"
    ).trim();
    const sprintKey = sprintId || (state.seedManifest ? "__seed__" : "");
    if (sprintKey && this._lastSprintKey && sprintKey !== this._lastSprintKey) {
      this._lastStatus = "";
      this._wasActive = false;
      this._lastErrorSig = "";
    }
    if (sprintKey) this._lastSprintKey = sprintKey;

    const errText = String(state.runnerError || state.lastRunnerError || "").trim();
    const freshErr = Boolean(errText && errText !== this._lastErrorSig);
    const verdict = SprintAudioNotifier.classifyTransition(this._lastStatus, status, {
      fromActive: this._wasActive,
      runnerError: freshErr,
    });

    if (verdict) {
      this._lastStatus = status || "RUNNER_ERROR";
      this._wasActive = false;
      if (errText) this._lastErrorSig = errText;
      const chime = this.playChime(verdict);
      const actionLbl =
        verdict === "complete"
          ? "Completed"
          : status === "AWAITING_MANUAL_ACTIONS"
          ? "Host Actions"
          : status.startsWith("HALTED")
          ? "Halted"
          : "Paused";
      const title = `GemX Sprint ${actionLbl}: ${sprintTitle}`;
      const message = String(
        errText ||
          state.statusDetail ||
          (verdict === "complete"
            ? "All batches and Stage-4 verification passed."
            : `Sprint entered ${status || "error"}.`)
      );
      this._sendMv3Alert(verdict, { status, sprintId, title, message });
      return { triggered: true, kind: verdict, chime, title, message };
    }

    const activeNow = Boolean(
      SprintAudioNotifier.isActiveStatus(status) ||
        (!NON_ACTIVE_PREFIX_RE.test(status) &&
          (ctrl?.isRunning?.() || ctrl?.constructor?.isBusyStatus?.(status)))
    );
    this._lastStatus = status;
    this._wasActive = activeNow;
    if (activeNow) this._lastErrorSig = "";
    return { triggered: false, kind: null };
  }

  /** Trigger 3-tone alert chime and MV3 notification on active runner error. */
  notifyRunnerError(errorText = "", state = null) {
    const cleanErr = String(errorText || "Unexpected sprint runner error").trim();
    const status = String(state?.status || this._lastStatus || "").trim().toUpperCase();
    const alreadyPaused =
      !this._wasActive && /^(?:PAUSED|HALTED|COMPLETED|STOPPED)(?:_|$)/i.test(this._lastStatus);
    if (alreadyPaused || (cleanErr && cleanErr === this._lastErrorSig)) {
      return { triggered: false, kind: null };
    }
    this._wasActive = false;
    this._lastStatus = "RUNNER_ERROR";
    this._lastErrorSig = cleanErr;
    const sprintId = String(state?.plan?.sprint_id || state?.seedManifest?.sprint_id || "").trim();
    const sprintTitle = String(
      state?.plan?.title || state?.seedManifest?.title || sprintId || "Sprint"
    ).trim();
    const title = `GemX Sprint Error: ${sprintTitle}`;
    const chime = this.playChime("alert");
    this._sendMv3Alert("alert", { status: status || "RUNNER_ERROR", sprintId, title, message: cleanErr });
    return { triggered: true, kind: "alert", chime, title, message: cleanErr };
  }

  /** Mount or refresh the persistent Sound ON/MUTE pill in Sprint Drawer. */
  static mountDrawerHeaderPill(renderer, yoloLbl = null, drawerTitleEl = null) {
    if (!renderer || !renderer.doc || typeof renderer.doc.createElement !== "function") return null;
    const ctrl = renderer.sprintController;
    let notifier =
      renderer.audioNotifier ||
      ctrl?.runtimeCoordinator?.audioNotifier ||
      ctrl?.audioNotifier ||
      null;
    if (!notifier) {
      notifier = new SprintAudioNotifier({
        doc: renderer.doc,
        win: renderer.doc.defaultView || globalThis.window || null,
        storage: ctrl?.chromeStorage || globalThis.chrome?.storage?.local || null,
        runtimeMessenger: ctrl?.runtimeMessenger || null,
        onNotify: renderer.onNotify,
      });
      notifier.loadPersistentSetting().catch(() => {});
    }
    renderer.audioNotifier = notifier;
    if (
      renderer.shadowRoot &&
      typeof renderer.shadowRoot.appendChild === "function" &&
      !renderer.shadowRoot.getElementById?.("gxSprintSoundStyles")
    ) {
      const styleEl = Object.assign(renderer.doc.createElement("style"), {
        id: "gxSprintSoundStyles",
        textContent: SOUND_PILL_STYLES,
      });
      renderer.shadowRoot.appendChild(styleEl);
    }
    let pill = renderer.els?.soundPill || null;
    if (!pill) {
      pill = Object.assign(renderer.doc.createElement("button"), {
        type: "button",
        id: "gxBtnSprintSound",
        className: "gx-btn gx-sound-pill gx-sound-on",
      });
      pill.addEventListener("click", () => {
        notifier.toggleSoundEnabled().catch(() => {});
      });
      if (renderer.els) renderer.els.soundPill = pill;
    }
    notifier.syncPill(pill);
    const parent =
      yoloLbl?.parentNode ||
      (drawerTitleEl?.parentNode && drawerTitleEl.parentNode.id !== "gxDrawerHdrBar"
        ? drawerTitleEl.parentNode
        : null);
    if (!parent) return pill;
    const alreadyMounted =
      pill.parentNode === parent &&
      (!Array.isArray(parent.children) || parent.children.includes(pill));
    if (!alreadyMounted) {
      if (
        yoloLbl?.parentNode === parent &&
        typeof parent.insertBefore === "function" &&
        yoloLbl.nextSibling
      ) {
        parent.insertBefore(pill, yoloLbl.nextSibling);
      } else if (typeof parent.appendChild === "function") {
        parent.appendChild(pill);
      }
    }
    return pill;
  }

  /** Dispatch MV3 chrome.notifications alerts and tab focus in background.js. */
  static handleBackgroundMessage(
    msg,
    sender,
    sendResponse,
    chromeApi = globalThis.chrome,
    composerRelay = null
  ) {
    if (!msg || msg.type !== SprintAudioNotifier.MSG_NOTIFY) return null;
    if (
      msg.contextInvalidated === true ||
      chromeApi?.runtime?.invalidated === true ||
      chromeApi?.runtime?.id === ""
    ) {
      return null;
    }
    const notifApi = chromeApi?.notifications;
    if (!notifApi || typeof notifApi.create !== "function") {
      sendResponse({ ok: false, unavailable: true });
      return false;
    }
    if (typeof notifApi.onClicked?.addListener === "function" && !CLICK_BOUND_APIS.has(notifApi)) {
      CLICK_BOUND_APIS.add(notifApi);
      notifApi.onClicked.addListener((clickedId) => {
        const tabId = NOTIF_TAB_MAP.get(clickedId);
        NOTIF_TAB_MAP.delete(clickedId);
        if (tabId !== undefined && tabId !== null) {
          if (typeof composerRelay?.focusTab === "function") {
            Promise.resolve(composerRelay.focusTab(tabId, { focusWindow: true })).catch(() => {});
          } else {
            chromeApi?.tabs?.update?.(tabId, { active: true });
          }
        }
        notifApi.clear?.(clickedId);
      });
    }
    const tabId = sender?.tab?.id ?? msg.tabId ?? null;
    const notifId = `wmc-gemx-sprint-${msg.sprintId || tabId || "alert"}-${Date.now()}`;
    if (tabId !== null) {
      NOTIF_TAB_MAP.set(notifId, tabId);
      while (NOTIF_TAB_MAP.size > 32) {
        NOTIF_TAB_MAP.delete(NOTIF_TAB_MAP.keys().next().value);
      }
    }
    const options = {
      type: "basic",
      iconUrl: SprintAudioNotifier.ICON_DATA_URL,
      title: String(
        msg.title || (msg.kind === "complete" ? "GemX Sprint Completed" : "GemX Sprint Alert")
      ),
      message: String(msg.message || msg.status || "Sprint requires operator attention."),
      priority: msg.kind === "complete" ? 1 : 2,
      silent: true,
    };
    try {
      notifApi.create(notifId, options, (createdId) => {
        sendResponse({ ok: true, notificationId: createdId || notifId });
      });
      return true;
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
      return false;
    }
  }
}
