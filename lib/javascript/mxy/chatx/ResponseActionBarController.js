/** Renders data-gemx-injected 1-click Copy Raw MD and Copy 4-Tick Fence controls on turn bars. */

import { GeminiResponseActionBar } from "../core/chromex/GeminiResponseActionBar.js";
import { SelectionGuard } from "./SelectionGuard.js";

const BAR_STYLE =
  "display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;margin:6px 0 4px 0;" +
  "padding:3px 6px;border-radius:6px;background:rgba(15,23,42,0.82);" +
  "border:1px solid rgba(148,163,184,0.28);font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;";

const BTN_STYLE =
  "appearance:none;border:1px solid rgba(148,163,184,0.35);background:rgba(30,41,59,0.92);" +
  "color:#e2e8f0;border-radius:5px;padding:2px 8px;font-size:11px;font-weight:600;" +
  "cursor:pointer;line-height:1.3;white-space:nowrap;";

/** Injects reusable Copy Raw MD and Copy 4-Tick Fence turn action controls inside Gemini chats. */
export class ResponseActionBarController {
  static BAR_ATTR = "data-gemx-turn-actions";
  static ACTION_ATTR = "data-gemx-copy-action";
  static ACTION_IDS = GeminiResponseActionBar.ACTION_IDS;
  static LABELS = GeminiResponseActionBar.LABELS;

  /** Binds DOM document, window/navigator clipboard seams, and HUD notification callback. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.nav = opts.nav !== undefined ? opts.nav : null;
    this.runtime = opts.runtime || null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : () => {};
    this._turnsByBarId = new Map();
  }

  /** Returns true when turn is settled and exposes an appendable response container. */
  static shouldDecorateTurn(turn) {
    return Boolean(
      turn &&
        !turn.isStreaming &&
        turn.responseEl &&
        typeof turn.responseEl.appendChild === "function"
    );
  }

  /** Resolves the native message-actions container when available, else turn.responseEl. */
  static resolveBarHost(turn) {
    const resp = turn?.responseEl || null;
    if (!resp) return null;
    const nativeBar =
      typeof resp.querySelector === "function"
        ? resp.querySelector("message-actions, .message-actions")
        : null;
    return nativeBar && typeof nativeBar.appendChild === "function" ? nativeBar : resp;
  }

  _resolveNavigator(opts = {}) {
    if (opts.nav !== undefined) return opts.nav;
    if (this.nav !== null && this.nav !== undefined) return this.nav;
    return this.win?.navigator || globalThis.navigator || null;
  }

  /** Extracts raw or >= 4-tick fenced turn Markdown, copies it to clipboard, and emits notice. */
  async copyTurnAction(turn, actionId = GeminiResponseActionBar.ACTION_IDS.COPY_RAW_MD, opts = {}) {
    const tNum = Math.max(1, Number(turn?.turnNumber) || 1);
    const runtime = opts.runtime || this.runtime || this.win?.__WMC_GEMINI_RUNTIME__ || null;
    const payload = GeminiResponseActionBar.buildCopyPayload(turn, actionId, {
      doc: this.doc,
      runtime,
      lang: opts.lang,
      minTicks: opts.minTicks,
    });
    if (payload.empty) {
      this.onNotify(`Turn #${tNum} has no Markdown output to copy.`, true);
      return { ok: false, empty: true, actionId: payload.actionId, chars: 0, byteLength: 0 };
    }
    const copyRes = await GeminiResponseActionBar.copyTextToClipboard(payload.text, {
      doc: this.doc,
      nav: this._resolveNavigator(opts),
    });
    if (!copyRes.ok) {
      this.onNotify(copyRes.error || "Clipboard copy failed.", true);
      return { ...copyRes, actionId: payload.actionId, byteLength: payload.byteLength };
    }
    const kindLabel =
      payload.actionId === GeminiResponseActionBar.ACTION_IDS.COPY_FENCE_4
        ? "4-tick fenced Markdown"
        : "raw Markdown";
    this.onNotify(`Copied Turn #${tNum} ${kindLabel} (${payload.byteLength} B).`, false);
    return { ...copyRes, actionId: payload.actionId, byteLength: payload.byteLength };
  }

  _createActionButton(barId, desc) {
    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.textContent = desc.label;
    btn.title = desc.title;
    btn.setAttribute("data-gemx-injected", "1");
    btn.setAttribute(ResponseActionBarController.ACTION_ATTR, desc.id);
    if (btn.style) btn.style.cssText = BTN_STYLE;
    btn.addEventListener("click", async (ev) => {
      ev?.stopPropagation?.();
      const liveTurn = this._turnsByBarId.get(barId);
      try {
        btn.disabled = true;
        const res = await this.copyTurnAction(liveTurn, desc.id);
        btn.setAttribute("data-copy-state", res.ok ? "copied" : "error");
      } finally {
        btn.disabled = false;
      }
    });
    return btn;
  }

  /** Mounts or updates the 1-click Copy Raw MD and Copy 4-Tick Fence bar for one turn. */
  decorateTurn(turn, opts = {}) {
    if (!this.doc || typeof this.doc.createElement !== "function" || !turn) return null;
    const barId = `turn-${Math.max(1, Number(turn.turnNumber) || 1)}`;
    const host = ResponseActionBarController.resolveBarHost(turn);
    if (!host) return null;
    const sel = `[${ResponseActionBarController.BAR_ATTR}="${barId}"]`;
    const existing =
      (typeof host.querySelector === "function" && host.querySelector(sel)) ||
      (turn.responseEl !== host &&
        typeof turn.responseEl?.querySelector === "function" &&
        turn.responseEl.querySelector(sel)) ||
      null;
    if (!ResponseActionBarController.shouldDecorateTurn(turn)) {
      existing?.remove?.();
      this._turnsByBarId.delete(barId);
      return null;
    }
    this._turnsByBarId.set(barId, turn);
    if (existing && !opts.force) return existing;
    if (
      existing &&
      SelectionGuard.hasSelectionIn(
        existing,
        this.doc,
        opts.shadowRoot || null,
        opts.win || this.win || null
      )
    ) {
      return existing;
    }
    const bar = existing || this.doc.createElement("div");
    bar.setAttribute("data-gemx-injected", "1");
    bar.setAttribute(ResponseActionBarController.BAR_ATTR, barId);
    if (bar.style) bar.style.cssText = BAR_STYLE;
    bar.innerHTML = "";
    const descriptors = GeminiResponseActionBar.buildActionDescriptors(turn, {
      doc: this.doc,
      nav: this._resolveNavigator(opts),
    });
    for (const desc of descriptors) {
      bar.appendChild(this._createActionButton(barId, desc));
    }
    if (!existing) host.appendChild(bar);
    return bar;
  }

  /** Decorates all settled turns in turns with Copy Raw MD and Copy 4-Tick Fence bars. */
  decorateTurns(turns = [], opts = {}) {
    const mounted = [];
    for (const turn of Array.isArray(turns) ? turns : []) {
      const bar = this.decorateTurn(turn, opts);
      if (bar) mounted.push(bar);
    }
    return mounted;
  }
}
