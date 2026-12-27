/**
 * Shared selection-freeze detector, inert/aria-hidden focus guard, and 1-click error copy helper.
 */

const GEMX_DATA_ATTRS = Object.freeze([
  "data-gemx-injected",
  "data-gemx-bar",
  "data-gemx-probe",
  "data-gemx-read",
  "data-gemx-quarantine",
  "data-gemx-attach",
  "data-gemx-exec",
  "data-gemx-sprint",
  "data-gemx-recovery",
  "data-gemx-error-banner",
]);

/** Detects active GemX text selections and guards HUD focus/inert transitions. */
export class SelectionGuard {
  static COPY_ERROR_LABEL = "Copy Error";
  static COPIED_LABEL = "Copied!";

  /** Returns true when node is equal to or nested inside container across DOM/Shadow trees. */
  static containsNode(container, node) {
    if (!container || !node) return false;
    if (container === node) return true;
    if (typeof container.contains === "function") {
      try {
        if (container.contains(node)) return true;
      } catch (_) {}
    }
    for (let cur = node; cur; cur = cur.parentNode || cur.parentElement || cur.host || null) {
      if (cur === container) return true;
    }
    return false;
  }

  /** Returns true when node lies inside #wmc-gemx-root or any GemX-injected bar, card, or banner. */
  static isGemxNode(node) {
    for (let cur = node; cur; cur = cur.parentNode || cur.parentElement || cur.host || null) {
      if (cur.id === "wmc-gemx-root") return true;
      if (typeof cur.hasAttribute === "function") {
        if (GEMX_DATA_ATTRS.some((a) => cur.hasAttribute(a))) return true;
      } else if (cur.attrs && typeof cur.attrs === "object") {
        if (GEMX_DATA_ATTRS.some((a) => Object.prototype.hasOwnProperty.call(cur.attrs, a))) return true;
      }
      const cls = typeof cur.className === "string" ? cur.className : String(cur.getAttribute?.("class") || "");
      if (cls && /\bgemx-/.test(cls)) return true;
    }
    return false;
  }

  /** Blurs focused descendants and syncs inert before aria-hidden. */
  static syncAriaHiddenWithInert(containerEl, hidden, doc = globalThis.document) {
    if (!containerEl || typeof containerEl !== "object") return false;
    const isHidden = Boolean(hidden);
    const shadow = containerEl.shadowRoot || containerEl.shadow || null;
    if (isHidden) {
      let rootNode = null;
      if (typeof containerEl.getRootNode === "function") {
        try { rootNode = containerEl.getRootNode(); } catch (_) { rootNode = null; }
      }
      const roots = [shadow, rootNode, containerEl.ownerDocument, doc];
      const candidates = [];
      for (const r of roots) {
        let cur = r?.activeElement || null;
        const chain = [];
        while (cur && !chain.includes(cur)) {
          chain.push(cur);
          cur = (cur.shadowRoot || cur.shadow)?.activeElement || null;
        }
        for (let i = chain.length - 1; i >= 0; i -= 1) {
          if (!candidates.includes(chain[i])) candidates.push(chain[i]);
        }
      }
      for (const activeEl of candidates) {
        const insideContainer =
          SelectionGuard.containsNode(containerEl, activeEl) ||
          (shadow && SelectionGuard.containsNode(shadow, activeEl));
        if (insideContainer && typeof activeEl.blur === "function") {
          try { activeEl.blur(); } catch (_) {}
        }
      }
      try { containerEl.inert = true; } catch (_) {}
      if (typeof containerEl.setAttribute === "function") {
        containerEl.setAttribute("inert", "");
        containerEl.setAttribute("aria-hidden", "true");
      } else if (containerEl.attrs && typeof containerEl.attrs === "object") {
        containerEl.attrs.inert = "";
        containerEl.attrs["aria-hidden"] = "true";
      }
      return true;
    }
    try { containerEl.inert = false; } catch (_) {}
    if (typeof containerEl.removeAttribute === "function") {
      containerEl.removeAttribute("inert");
    } else if (containerEl.attrs && typeof containerEl.attrs === "object") {
      delete containerEl.attrs.inert;
    }
    if (typeof containerEl.setAttribute === "function") {
      containerEl.setAttribute("aria-hidden", "false");
    } else if (containerEl.attrs && typeof containerEl.attrs === "object") {
      containerEl.attrs["aria-hidden"] = "false";
    }
    return false;
  }

  /** Collects distinct non-collapsed Selection objects across shadowRoot, document, and window. */
  static collectSelections(doc = globalThis.document, shadowRoot = null, win = globalThis.window, rootHint = null) {
    const sources = [shadowRoot, rootHint && rootHint !== doc ? rootHint : null, doc, doc?.defaultView, win, globalThis];
    const out = [];
    for (const src of sources) {
      if (!src || typeof src.getSelection !== "function") continue;
      let sel = null;
      try { sel = src.getSelection(); } catch (_) { sel = null; }
      if (!sel || out.includes(sel)) continue;
      const txt = typeof sel.toString === "function" ? String(sel.toString()) : "";
      if (sel.isCollapsed === false || (txt.length > 0 && sel.isCollapsed !== true)) out.push(sel);
    }
    return out;
  }

  static _selectionCandidateNodes(sel) {
    const nodes = [sel?.anchorNode || null, sel?.focusNode || null];
    if (Number(sel?.rangeCount) > 0 && typeof sel.getRangeAt === "function") {
      try {
        const rng = sel.getRangeAt(0);
        nodes.push(rng?.commonAncestorContainer || null, rng?.startContainer || null, rng?.endContainer || null);
      } catch (_) {}
    }
    return nodes.filter(Boolean);
  }

  /** Returns true when a non-collapsed selection is anchored inside targetEl (or array of targets). */
  static hasSelectionIn(targets, doc = globalThis.document, shadowRoot = null, win = globalThis.window) {
    const rawList = Array.isArray(targets) ? targets : [targets];
    const expanded = [];
    let rootHint = null;
    for (const item of rawList) {
      if (!item) continue;
      expanded.push(item);
      if (item.parentElement && String(item.parentElement.className || "").includes("drawer")) {
        expanded.push(item.parentElement);
      }
      if (!rootHint && typeof item.getRootNode === "function") {
        try { rootHint = item.getRootNode(); } catch (_) {}
      }
    }
    if (expanded.length === 0) return false;
    for (const sel of SelectionGuard.collectSelections(doc, shadowRoot, win, rootHint)) {
      for (const node of SelectionGuard._selectionCandidateNodes(sel)) {
        if (expanded.some((c) => SelectionGuard.containsNode(c, node))) return true;
      }
    }
    return false;
  }

  /** Returns true when any non-collapsed selection is anchored inside any GemX HUD or Mode B node. */
  static hasActiveGemxSelection(doc = globalThis.document, shadowRoot = null, win = globalThis.window) {
    for (const sel of SelectionGuard.collectSelections(doc, shadowRoot, win, shadowRoot)) {
      for (const node of SelectionGuard._selectionCandidateNodes(sel)) {
        if ((shadowRoot && SelectionGuard.containsNode(shadowRoot, node)) || SelectionGuard.isGemxNode(node)) {
          return true;
        }
      }
    }
    return false;
  }

  /** Copies text to clipboard via navigator.clipboard.writeText with execCommand('copy') fallback. */
  static async copyText(text, opts = {}) {
    const payload = String(text ?? "");
    if (!payload) return false;
    const win = opts.win || globalThis.window || null;
    const doc = opts.doc || win?.document || globalThis.document || null;
    const nav = opts.nav || win?.navigator || globalThis.navigator || null;
    if (typeof nav?.clipboard?.writeText === "function") {
      try { await nav.clipboard.writeText(payload); return true; } catch (_) {}
    }
    if (!doc || typeof doc.createElement !== "function" || typeof doc.execCommand !== "function") return false;
    let ta = null;
    try {
      ta = doc.createElement("textarea");
      ta.value = payload;
      ta.setAttribute?.("readonly", "readonly");
      ta.setAttribute?.("data-gemx-injected", "1");
      if (ta.style) ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none;";
      (doc.body || doc.documentElement)?.appendChild?.(ta);
      ta.focus?.();
      ta.select?.();
      return Boolean(doc.execCommand("copy"));
    } catch (_) {
      return false;
    } finally {
      ta?.remove?.();
    }
  }

  /** Creates a 1-click 'Copy Error' button for red Mode B error banners and cards. */
  static createCopyErrorButton(doc = globalThis.document, errorText = "", opts = {}) {
    if (!doc || typeof doc.createElement !== "function") return null;
    const label = String(opts.label || SelectionGuard.COPY_ERROR_LABEL);
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    btn.title = String(opts.title || "Copy full error message to clipboard");
    btn.setAttribute?.("data-gemx-injected", "1");
    btn.setAttribute?.("data-gemx-copy-error", "1");
    if (btn.style) {
      btn.style.cssText =
        opts.styleCss ||
        "padding:2px 8px;border-radius:5px;border:1px solid #f87171;background:#7f1d1d;" +
          "color:#fee2e2;font-size:10.5px;font-weight:600;cursor:pointer;flex-shrink:0;";
    }
    const flashMs = opts.flashMs !== undefined ? Math.max(0, Number(opts.flashMs) || 0) : 900;
    btn.addEventListener?.("click", (evt) => {
      evt?.stopPropagation?.();
      const resolved = typeof errorText === "function" ? String(errorText() || "") : String(errorText || "");
      Promise.resolve(SelectionGuard.copyText(resolved, { doc, win: opts.win, nav: opts.nav }))
        .then((ok) => {
          if (ok && flashMs > 0) {
            btn.textContent = SelectionGuard.COPIED_LABEL;
            const t = setTimeout(() => { btn.textContent = label; }, flashMs);
            t?.unref?.();
          }
          if (typeof opts.onCopy === "function") opts.onCopy(resolved, ok);
        })
        .catch(() => { if (typeof opts.onCopy === "function") opts.onCopy(resolved, false); });
    });
    return btn;
  }

  /** Builds a selectable red Mode B error banner containing errorText and a 1-click Copy Error button. */
  static buildErrorBanner(doc = globalThis.document, errorText = "", opts = {}) {
    const cleanErr = String(errorText || "").trim();
    if (!doc || typeof doc.createElement !== "function" || !cleanErr) return null;
    const banner = doc.createElement("div");
    banner.setAttribute?.("data-gemx-injected", "1");
    banner.setAttribute?.("data-gemx-error-banner", "1");
    if (opts.bannerAttr && opts.bannerId) banner.setAttribute?.(opts.bannerAttr, String(opts.bannerId));
    if (banner.style) {
      banner.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;" +
        "border-radius:6px;background:#450a0a;border:1px solid #ef4444;color:#fecaca;" +
        "font-size:11px;line-height:1.4;user-select:text;-webkit-user-select:text;";
    }
    const msgSpan = doc.createElement("span");
    msgSpan.textContent = cleanErr;
    if (msgSpan.style) msgSpan.style.cssText = "flex:1;min-width:0;word-break:break-word;user-select:text;";
    banner.appendChild(msgSpan);
    const copyBtn = SelectionGuard.createCopyErrorButton(doc, cleanErr, opts);
    if (copyBtn) banner.appendChild(copyBtn);
    return banner;
  }
}
