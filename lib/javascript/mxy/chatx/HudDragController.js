/** Viewport-clamped pointer drag controller and 720px drawer shift guard for GemX Top Rail. */

import { GemxConfig } from "./GemxConfig.js";

/** Manages GemX Top Rail placement, right/left viewport anchoring, drawer clamping, and persistence. */
export class HudDragController {
  static DEFAULT_POS = Object.freeze({ top: 50, right: 16 });
  static MIN_EDGE_PX = 8;

  /** Initializes DOM references, storage handle, and bound window resize listener. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.storage = opts.storage !== undefined ? opts.storage : globalThis.chrome?.storage?.local || null;
    this.storageKey = opts.storageKey || GemxConfig.STORAGE_KEY_HUD_POS || "wmcGemxHudPos_v1";
    this.shellEl = null;
    this.railEl = null;
    this.gripEl = null;
    this.position = { mode: "default", ...HudDragController.DEFAULT_POS };
    this._dragOrigin = null;
    this._onResize = () => { if (this.position.mode === "custom") this.applyPosition(this.position); };
  }

  /** Returns Shadow-DOM CSS rules setting top:50px default, drawer shift transform, and grip styles. */
  static getStyles() {
    return [
      ".gemx-shell { top: 50px; right: 16px; }",
      ".gemx-drawer { transform: translateX(var(--gx-drawer-shift-x, 0px)); }",
      ".gemx-drag-grip { cursor: grab; color: #94a3b8; font-size: 13px; line-height: 1; padding: 2px 4px; border-radius: 4px; user-select: none; touch-action: none; }",
      ".gemx-drag-grip:hover { color: #f8fafc; background: rgba(148, 163, 184, 0.18); }",
      ".gemx-drag-grip.dragging { cursor: grabbing; color: #38bdf8; }",
    ].join("\n");
  }

  /** Clamps candidate { top, left } coordinates strictly inside viewport bounds. */
  static clampPosition({ top, left, width = 320, height = 38, viewWidth = 1280, viewHeight = 800 }) {
    const pad = HudDragController.MIN_EDGE_PX;
    const maxLeft = Math.max(pad, Number(viewWidth || 1280) - Math.max(80, Number(width || 320)) - pad);
    const maxTop = Math.max(pad, Number(viewHeight || 800) - Math.max(28, Number(height || 38)) - pad);
    return { top: Math.min(maxTop, Math.max(pad, Math.round(Number(top) || 0))), left: Math.min(maxLeft, Math.max(pad, Math.round(Number(left) || 0))) };
  }

  /** Computes horizontal translateX shift so a 720px drawer stays inside [8px, viewWidth - 8px]. */
  static computeDrawerShiftX({ left = 0, width = 320, viewWidth = 1280, alignEnd = true }) {
    const pad = HudDragController.MIN_EDGE_PX;
    const vw = Math.max(96, Number(viewWidth) || 1280);
    const maxDrawerW = Math.max(0, Math.min(720, vw - 24));
    const dLeft = alignEnd ? left + width - maxDrawerW : left;
    const dRight = alignEnd ? left + width : left + maxDrawerW;
    if (dLeft < pad) return Math.round(pad - dLeft);
    if (dRight > vw - pad) return Math.round(vw - pad - dRight);
    return 0;
  }

  /** Mounts styles and drag grip onto railEl, applies top:50px default, and loads saved coords. */
  attach(shadowRoot, shellEl, railEl) {
    if (!shellEl || !railEl || !this.doc) return null;
    this.shellEl = shellEl;
    this.railEl = railEl;
    if (shadowRoot && !shadowRoot.getElementById?.("gxDragStyles") && typeof this.doc.createElement === "function") {
      shadowRoot.appendChild?.(Object.assign(this.doc.createElement("style"), { id: "gxDragStyles", textContent: HudDragController.getStyles() }));
    }
    this.applyPosition({ mode: "default", ...HudDragController.DEFAULT_POS });
    const existing = shadowRoot?.getElementById?.("gxDragGrip") || null;
    if (existing) this.gripEl = existing;
    else if (typeof this.doc.createElement === "function") {
      const grip = Object.assign(this.doc.createElement("span"), { id: "gxDragGrip", className: "gemx-drag-grip", textContent: "⠿", title: "Drag to move GemX HUD — double-click to reset to (50px, 16px)" });
      this._bindGripEvents(grip);
      if (railEl.firstChild && typeof railEl.insertBefore === "function") railEl.insertBefore(grip, railEl.firstChild);
      else railEl.appendChild?.(grip);
      this.gripEl = grip;
    }
    this.win?.addEventListener?.("resize", this._onResize);
    this.loadSavedPosition();
    return this.gripEl;
  }

  /** Applies default or clamped custom coordinates with right/left half anchoring and drawer shift. */
  applyPosition(pos = {}) {
    const st = this.shellEl?.style;
    if (!st) return this.position;
    const m = this._measureViewportAndRail();
    if (pos.mode !== "custom" || !Number.isFinite(Number(pos.left))) {
      const topPx = Number.isFinite(Number(pos.top)) ? Math.round(Number(pos.top)) : HudDragController.DEFAULT_POS.top;
      const rightPx = Number.isFinite(Number(pos.right)) ? Math.round(Number(pos.right)) : HudDragController.DEFAULT_POS.right;
      st.top = `${topPx}px`;
      st.right = `${rightPx}px`;
      st.left = "auto";
      st.alignItems = "flex-end";
      this._setDrawerShift(HudDragController.computeDrawerShiftX({ left: m.viewWidth - m.width - rightPx, width: m.width, viewWidth: m.viewWidth, alignEnd: true }));
      this.position = { mode: "default", top: topPx, right: rightPx };
      return this.position;
    }
    const clamped = HudDragController.clampPosition({ top: pos.top, left: pos.left, ...m });
    const rightHalf = clamped.left + m.width / 2 >= m.viewWidth / 2;
    st.top = `${clamped.top}px`;
    st.left = rightHalf ? "auto" : `${clamped.left}px`;
    st.right = rightHalf ? `${Math.round(m.viewWidth - (clamped.left + m.width))}px` : "auto";
    st.alignItems = rightHalf ? "flex-end" : "flex-start";
    this._setDrawerShift(HudDragController.computeDrawerShiftX({ left: clamped.left, width: m.width, viewWidth: m.viewWidth, alignEnd: rightHalf }));
    this.position = { mode: "custom", top: clamped.top, left: clamped.left };
    return this.position;
  }

  /** Resets HUD coordinates back to default (top: 50px, right: 16px) and clears saved overrides. */
  resetToDefault() {
    const next = this.applyPosition({ mode: "default", ...HudDragController.DEFAULT_POS });
    try { this.storage?.remove?.([this.storageKey]); } catch (_) {}
    return next;
  }

  /** Restores any previously persisted custom HUD coordinates from chrome.storage.local. */
  loadSavedPosition() {
    if (typeof this.storage?.get !== "function") return Promise.resolve(this.position);
    return new Promise((resolve) => {
      try {
        this.storage.get([this.storageKey], (items) => {
          const s = items?.[this.storageKey];
          const valid = s?.mode === "custom" && Number.isFinite(Number(s.top)) && Number.isFinite(Number(s.left));
          resolve(valid ? this.applyPosition(s) : this.position);
        });
      } catch (_) { resolve(this.position); }
    });
  }

  /** Detaches window resize listener when unmounting HUD. */
  destroy() { this.win?.removeEventListener?.("resize", this._onResize); }

  _setDrawerShift(px) {
    const val = `${Math.round(Number(px) || 0)}px`;
    this.shellEl.style.setProperty?.("--gx-drawer-shift-x", val);
    this.shellEl.style["--gx-drawer-shift-x"] = val;
  }

  _bindGripEvents(grip) {
    grip.addEventListener("dblclick", (ev) => { ev?.preventDefault?.(); ev?.stopPropagation?.(); this.resetToDefault(); });
    grip.addEventListener("pointerdown", (ev) => {
      if (ev?.button !== undefined && ev.button !== 0) return;
      ev?.preventDefault?.();
      const m = this._measureViewportAndRail();
      const rect = this.railEl?.getBoundingClientRect?.() || this.shellEl?.getBoundingClientRect?.() || null;
      const startTop = this.position.mode === "custom" && Number.isFinite(Number(this.position.top)) ? Number(this.position.top) : rect ? rect.top : HudDragController.DEFAULT_POS.top;
      const startLeft = this.position.mode === "custom" && Number.isFinite(Number(this.position.left)) ? Number(this.position.left) : rect && Number.isFinite(rect.left) ? rect.left : m.viewWidth - m.width - HudDragController.DEFAULT_POS.right;
      this._dragOrigin = { startX: Number(ev?.clientX) || 0, startY: Number(ev?.clientY) || 0, startTop, startLeft, moved: false };
      grip.classList?.add?.("dragging");
      grip.setPointerCapture?.(ev?.pointerId);
    });
    grip.addEventListener("pointermove", (ev) => {
      if (!this._dragOrigin) return;
      const dx = (Number(ev?.clientX) || 0) - this._dragOrigin.startX;
      const dy = (Number(ev?.clientY) || 0) - this._dragOrigin.startY;
      if (!this._dragOrigin.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      this._dragOrigin.moved = true;
      this.applyPosition({ mode: "custom", top: this._dragOrigin.startTop + dy, left: this._dragOrigin.startLeft + dx });
    });
    const finish = (ev) => {
      if (!this._dragOrigin) return;
      const moved = this._dragOrigin.moved;
      this._dragOrigin = null;
      grip.classList?.remove?.("dragging");
      if (ev?.pointerId !== undefined) grip.releasePointerCapture?.(ev.pointerId);
      if (moved) { try { this.storage?.set?.({ [this.storageKey]: { ...this.position } }); } catch (_) {} }
    };
    grip.addEventListener("pointerup", finish);
    grip.addEventListener("pointercancel", finish);
  }

  _measureViewportAndRail() {
    const rect = this.railEl?.getBoundingClientRect?.() || null;
    return { viewWidth: Number(this.win?.innerWidth) || 1280, viewHeight: Number(this.win?.innerHeight) || 800, width: rect && rect.width > 0 ? rect.width : 320, height: rect && rect.height > 0 ? rect.height : 38 };
  }
}
