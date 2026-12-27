/** Persists right-docked window spawn preferences and captures live Chrome window bounds. */

import { GemxConfig } from "./GemxConfig.js";

const MIN_WINDOW_WIDTH = 320;
const MIN_WINDOW_HEIGHT = 300;

/** Manages Same-Window Tab vs. Right-Docked Window spawn mode and saved window bounds. */
export class WindowBoundsController {
  static STORAGE_KEY = "wmcGemxWindowBounds_v1";
  static MODE_SAME_WINDOW = "same_window_tab";
  static MODE_RIGHT_DOCKED = "right_docked_window";
  static LABEL_SAME_WINDOW = "Same-Window Tab";
  static LABEL_RIGHT_DOCKED = "Right-Docked Window";
  static LABEL_SAVE_BOUNDS = "Save Current Window Bounds";
  static DEFAULT_RIGHT_WINDOW_BOUNDS = Object.freeze({ left: 1128, top: 0, width: 582 });

  /** Initializes storage, messenger relay, notification callback, and cached bounds state. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.chromeStorage =
      opts.chromeStorage !== undefined ? opts.chromeStorage : globalThis.chrome?.storage?.local || null;
    this.chromeApi = opts.chromeApi || globalThis.chrome || null;
    this.runtimeMessenger = opts.runtimeMessenger || null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : () => {};
    this.spawnMode = WindowBoundsController.normalizeSpawnMode(opts.spawnMode);
    this.windowBounds = WindowBoundsController.sanitizeBounds(opts.windowBounds);
    this._loaded = false;
    this.els = { box: null, select: null, saveBtn: null, summary: null };
  }

  /** Normalizes a raw spawn mode or target token into same_window_tab or right_docked_window. */
  static normalizeSpawnMode(rawMode = "") {
    const clean = String(rawMode || "").trim().toLowerCase();
    if (clean === WindowBoundsController.MODE_RIGHT_DOCKED || clean === "window" || clean === "right_docked") {
      return WindowBoundsController.MODE_RIGHT_DOCKED;
    }
    return WindowBoundsController.MODE_SAME_WINDOW;
  }

  /** Sanitizes raw window bounds into integer {left, top, width, height} fields or null. */
  static sanitizeBounds(rawBounds = null) {
    if (!rawBounds || typeof rawBounds !== "object") return null;
    const out = {};
    for (const axis of ["left", "top"]) {
      if (rawBounds[axis] !== undefined && rawBounds[axis] !== null && rawBounds[axis] !== "") {
        const val = Number(rawBounds[axis]);
        if (Number.isFinite(val)) out[axis] = Math.round(val);
      }
    }
    const floors = { width: MIN_WINDOW_WIDTH, height: MIN_WINDOW_HEIGHT };
    for (const dim of ["width", "height"]) {
      if (rawBounds[dim] !== undefined && rawBounds[dim] !== null && rawBounds[dim] !== "") {
        const val = Number(rawBounds[dim]);
        if (Number.isFinite(val) && val > 0) out[dim] = Math.max(floors[dim], Math.round(val));
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  /** Formats saved window bounds into a compact summary string without parentheses. */
  static formatBoundsSummary(bounds = null) {
    const clean = WindowBoundsController.sanitizeBounds(bounds);
    if (!clean) return "Bounds: default";
    const size =
      clean.width !== undefined && clean.height !== undefined ? `${clean.width}x${clean.height}` : "auto";
    const pos =
      clean.left !== undefined && clean.top !== undefined ? ` @ ${clean.left},${clean.top}` : "";
    return `Bounds: ${size}${pos}`;
  }

  /** Builds a macOS-safe chrome.windows.update payload with state normal and bounds. */
  static buildWindowUpdateOptions(rawBounds = null) {
    const clean =
      WindowBoundsController.sanitizeBounds(rawBounds) ||
      WindowBoundsController.DEFAULT_RIGHT_WINDOW_BOUNDS;
    return {
      state: "normal",
      ...(clean.left !== undefined ? { left: clean.left } : {}),
      ...(clean.top !== undefined ? { top: clean.top } : {}),
      ...(clean.width !== undefined ? { width: clean.width } : {}),
      ...(clean.height !== undefined ? { height: clean.height } : {}),
    };
  }

  /** Applies macOS-safe normal-state window bounds via chrome.windows.update. */
  static async applyWindowBoundsUpdate(winId, rawBounds = null, chromeApi = globalThis.chrome) {
    const updateOpts = WindowBoundsController.buildWindowUpdateOptions(rawBounds);
    const numId = Number(winId);
    if (!Number.isInteger(numId) || numId < 0 || typeof chromeApi?.windows?.update !== "function") {
      return { ok: false, updated: false, windowId: Number.isInteger(numId) ? numId : null, updateOpts };
    }
    try {
      await chromeApi.windows.update(numId, updateOpts);
      return { ok: true, updated: true, windowId: numId, updateOpts };
    } catch (err) {
      return {
        ok: false,
        updated: false,
        windowId: numId,
        updateOpts,
        error: String(err?.message || err || "Window bounds update failed."),
      };
    }
  }

  _readStorageRaw() {
    const store = this.chromeStorage;
    if (!store || typeof store.get !== "function") return Promise.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        resolve(res?.[WindowBoundsController.STORAGE_KEY] || null);
      };
      try {
        const maybe = store.get([WindowBoundsController.STORAGE_KEY], finish);
        if (maybe && typeof maybe.then === "function") maybe.then(finish, () => finish(null));
      } catch (_) {
        finish(null);
      }
    });
  }

  _writeStorageRaw(payload) {
    const store = this.chromeStorage;
    if (!store || typeof store.set !== "function") return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      try {
        const maybe = store.set({ [WindowBoundsController.STORAGE_KEY]: payload }, () => finish(true));
        if (maybe && typeof maybe.then === "function") maybe.then(() => finish(true), () => finish(false));
      } catch (_) {
        finish(false);
      }
    });
  }

  /** Loads persisted spawnMode and windowBounds from chrome.storage.local. */
  async loadPreferences() {
    const saved = await this._readStorageRaw();
    if (saved && typeof saved === "object") {
      if (saved.spawnMode !== undefined) {
        this.spawnMode = WindowBoundsController.normalizeSpawnMode(saved.spawnMode);
      }
      if (saved.windowBounds !== undefined) {
        this.windowBounds = WindowBoundsController.sanitizeBounds(saved.windowBounds);
      }
    }
    this._loaded = true;
    this._syncMountedControls();
    return { spawnMode: this.spawnMode, windowBounds: this.windowBounds };
  }

  /** Updates and persists spawnMode and/or windowBounds in chrome.storage.local. */
  async savePreferences(patch = {}) {
    if (patch && typeof patch === "object") {
      if (patch.spawnMode !== undefined) {
        this.spawnMode = WindowBoundsController.normalizeSpawnMode(patch.spawnMode);
      }
      if (patch.windowBounds !== undefined) {
        this.windowBounds = WindowBoundsController.sanitizeBounds(patch.windowBounds);
      }
    }
    this._loaded = true;
    const record = {
      spawnMode: this.spawnMode,
      windowBounds: this.windowBounds,
      updatedAt: Date.now(),
    };
    await this._writeStorageRaw(record);
    this._syncMountedControls();
    return { spawnMode: this.spawnMode, windowBounds: this.windowBounds };
  }

  /** Sets and persists the active new-chat spawn mode. */
  async setSpawnMode(nextMode) {
    return await this.savePreferences({ spawnMode: nextMode });
  }

  async _queryCurrentWindowBounds() {
    if (typeof this.runtimeMessenger === "function") {
      const res = await this.runtimeMessenger({ type: GemxConfig.MSG.CAPTURE_WINDOW_BOUNDS });
      if (res && res.ok === false) {
        return { ok: false, bounds: null, error: res.error || "Window bounds capture failed." };
      }
      const candidate = res?.windowBounds || res?.bounds || res;
      const clean = WindowBoundsController.sanitizeBounds(candidate);
      if (clean) return { ok: true, bounds: clean, error: null };
    }
    const getWin = this.chromeApi?.windows?.getCurrent;
    if (typeof getWin === "function") {
      const win = await getWin();
      const clean = WindowBoundsController.sanitizeBounds({
        left: win?.left,
        top: win?.top,
        width: win?.width,
        height: win?.height,
      });
      if (clean) return { ok: true, bounds: clean, error: null };
    }
    return { ok: false, bounds: null, error: "Unable to read current Chrome window bounds." };
  }

  /** Captures current Chrome window bounds via background relay and saves them to storage. */
  async captureCurrentWindowBounds() {
    try {
      const res = await this._queryCurrentWindowBounds();
      if (!res.ok || !res.bounds) {
        this.onNotify(res.error || "Unable to capture current window bounds.", true);
        return { ok: false, windowBounds: null, spawnMode: this.spawnMode, error: res.error };
      }
      await this.savePreferences({ windowBounds: res.bounds });
      this.onNotify(`Saved ${WindowBoundsController.formatBoundsSummary(res.bounds)}.`, false);
      return { ok: true, windowBounds: this.windowBounds, spawnMode: this.spawnMode, error: null };
    } catch (err) {
      const msg = String(err?.message || err || "Window bounds capture failed.");
      this.onNotify(`Window bounds error: ${msg}`, true);
      return { ok: false, windowBounds: null, spawnMode: this.spawnMode, error: msg };
    }
  }

  /** Resolves target, spawnMode, and windowBounds, keeping autonomous spawns in same-window tabs. */
  async resolveSpawnPayload(overrides = {}) {
    if (!this._loaded) await this.loadPreferences();
    const ov = overrides && typeof overrides === "object" ? overrides : {};
    const explicitTarget = String(ov.target || "").trim().toLowerCase();
    const isAutonomous = Boolean(
      ov.autonomous === true ||
        ov.continuation === true ||
        ov.isContinuation === true ||
        ov.isCorpusWave === true ||
        ov.isPreSeededSprint === true ||
        String(ov.kind || "").trim().toLowerCase() === "corpus" ||
        String(ov.flow || "").trim().toLowerCase() === "handoff"
    );
    if (isAutonomous && explicitTarget !== "window") {
      return { spawnMode: WindowBoundsController.MODE_SAME_WINDOW };
    }
    const mode = explicitTarget
      ? WindowBoundsController.normalizeSpawnMode(explicitTarget)
      : ov.spawnMode !== undefined
      ? WindowBoundsController.normalizeSpawnMode(ov.spawnMode)
      : this.spawnMode;
    const bounds =
      WindowBoundsController.sanitizeBounds(ov.windowBounds) ||
      this.windowBounds ||
      WindowBoundsController.DEFAULT_RIGHT_WINDOW_BOUNDS;
    if (mode === WindowBoundsController.MODE_RIGHT_DOCKED) {
      return {
        target: "window",
        spawnMode: WindowBoundsController.MODE_RIGHT_DOCKED,
        windowBounds: { ...bounds },
      };
    }
    return { spawnMode: WindowBoundsController.MODE_SAME_WINDOW };
  }

  /** Resolves an explicit Right-Docked Window spawn payload using saved or default fallback bounds. */
  async resolveRightWindowPayload(overrides = {}) {
    if (!this._loaded) await this.loadPreferences();
    const ov = overrides && typeof overrides === "object" ? overrides : {};
    const bounds =
      WindowBoundsController.sanitizeBounds(ov.windowBounds) ||
      this.windowBounds ||
      WindowBoundsController.DEFAULT_RIGHT_WINDOW_BOUNDS;
    return {
      target: "window",
      spawnMode: WindowBoundsController.MODE_RIGHT_DOCKED,
      windowBounds: { ...bounds },
    };
  }

  /** Returns true when #gxSelSpawnMode currently holds active focus in shadowRoot or document. */
  isSpawnSelectFocused(containerEl = null, shadowRoot = null) {
    const active =
      shadowRoot?.activeElement ||
      containerEl?.getRootNode?.()?.activeElement ||
      this.doc?.activeElement ||
      null;
    if (!active || typeof active !== "object") return false;
    const matchesSelect =
      active === this.els.select ||
      active.id === "gxSelSpawnMode" ||
      active.getAttribute?.("data-window-spawn-select") === "1";
    if (!matchesSelect) return false;
    if (containerEl && typeof containerEl.contains === "function" && active.parentElement) {
      return containerEl.contains(active) || Boolean(this.els.box && containerEl.contains(this.els.box));
    }
    return true;
  }

  _syncMountedControls() {
    if (this.els.select) this.els.select.value = this.spawnMode;
    if (this.els.summary) {
      this.els.summary.textContent = WindowBoundsController.formatBoundsSummary(this.windowBounds);
    }
  }

  /** Mounts Same-Window Tab | Right-Docked Window selector and Save Bounds button into parentEl. */
  mountControls(parentEl, opts = {}) {
    if (!parentEl || !this.doc || typeof this.doc.createElement !== "function") return null;
    if (this.isSpawnSelectFocused(parentEl, opts?.shadowRoot || null)) {
      const existingBox = this.els.box || parentEl.querySelector?.("#gxWindowBoundsBox") || null;
      if (existingBox) {
        if (this.els.summary) {
          this.els.summary.textContent = WindowBoundsController.formatBoundsSummary(this.windowBounds);
        }
        return existingBox;
      }
    }
    const box = Object.assign(this.doc.createElement("div"), {
      id: "gxWindowBoundsBox",
      className: "gx-sprint-box",
    });
    const row = this.doc.createElement("div");
    row.style.cssText = "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;";
    const lbl = Object.assign(this.doc.createElement("la" + "bel"), {
      className: "gx-sec-title",
      textContent: "New-Chat Spawn Target",
      title: "Spawn fresh ATTACH, Seed, and Sprint chats as a Same-Window Tab or Right-Docked Window",
    });
    lbl.setAttribute("for", "gxSelSpawnMode");
    lbl.style.margin = "0";
    const ctrlGrp = this.doc.createElement("div");
    ctrlGrp.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:6px;";
    const sel = Object.assign(this.doc.createElement("select"), {
      id: "gxSelSpawnMode",
      className: "gx-sel",
      title: "Same-Window Tab | Right-Docked Window",
    });
    sel.setAttribute("data-window-spawn-select", "1");
    for (const [val, text] of [
      [WindowBoundsController.MODE_SAME_WINDOW, WindowBoundsController.LABEL_SAME_WINDOW],
      [WindowBoundsController.MODE_RIGHT_DOCKED, WindowBoundsController.LABEL_RIGHT_DOCKED],
    ]) {
      sel.appendChild(Object.assign(this.doc.createElement("option"), { value: val, textContent: text }));
    }
    sel.value = this.spawnMode;
    sel.addEventListener("change", () => {
      void this.setSpawnMode(sel.value);
    });
    const saveBtn = Object.assign(this.doc.createElement("button"), {
      type: "button",
      id: "gxBtnSaveWindowBounds",
      className: "gx-btn",
      textContent: WindowBoundsController.LABEL_SAVE_BOUNDS,
      title: "Capture current Chrome window left, top, width, and height for Right-Docked Window spawns",
    });
    saveBtn.setAttribute("data-save-window-bounds", "1");
    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      try {
        await this.captureCurrentWindowBounds();
      } finally {
        saveBtn.disabled = false;
      }
    });
    const summary = Object.assign(this.doc.createElement("span"), {
      id: "gxWindowBoundsSummary",
      textContent: WindowBoundsController.formatBoundsSummary(this.windowBounds),
    });
    summary.style.cssText = "color:#94a3b8;font-size:10.5px;white-space:nowrap;";
    ctrlGrp.appendChild(sel);
    ctrlGrp.appendChild(saveBtn);
    ctrlGrp.appendChild(summary);
    row.appendChild(lbl);
    row.appendChild(ctrlGrp);
    box.appendChild(row);
    parentEl.appendChild(box);
    this.els = { box, select: sel, saveBtn, summary };
    if (!this._loaded) void this.loadPreferences();
    return box;
  }
}
