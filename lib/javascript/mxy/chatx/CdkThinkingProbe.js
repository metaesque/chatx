/** Probes Gemini Luminous CDK More menus and Thinking steps side-panel overlays. */

const GEMX_INJECTED_SEL = "#wmc-gemx-root, [data-gemx-injected]";
const FALLBACK_MORE_BTN_SEL = [
  'message-actions button[aria-label*="Show more options" i]',
  'message-actions button[aria-label*="More" i]',
  'button[aria-label*="Show more options" i]',
  'button[aria-label*="More options" i]',
  'button[mattooltip*="More" i]',
].join(", ");
const CDK_MENU_OVERLAY_SEL = [
  '.cdk-overlay-container [role="menu"]',
  ".cdk-overlay-container .mat-mdc-menu-panel",
  ".cdk-overlay-container .cdk-menu",
  '.cdk-overlay-container [id^="ng-menu-"]',
].join(", ");
const LEGACY_MENU_ITEMS_SEL =
  '.cdk-overlay-container [role="menuitem"], .cdk-overlay-container button, gem-menu-item';
const MENU_ITEM_SEL =
  '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], button, gem-menu-item';
const THINKING_MENU_ITEM_RE =
  /\b(?:show\s+thinking(?:\s+steps)?|thinking\s+steps|view\s+thoughts)\b/i;
const NO_THINKING_NODES = typeof WeakSet === "function" ? new WeakSet() : null;

/** Probes Luminous CDK More menus, caches non-thinking turns, and awaits side-panel population. */
export class CdkThinkingProbe {
  static THINKING_ITEM_REGEX = THINKING_MENU_ITEM_RE;

  static _isGemxInjected(el) {
    if (!el || typeof el !== "object") return false;
    if (el.id === "wmc-gemx-root") return true;
    if (el.getAttribute?.("data-gemx-injected")) return true;
    return Boolean(el.closest?.(GEMX_INJECTED_SEL));
  }

  static _isVisible(el) {
    if (!el || typeof el !== "object" || el.hidden === true) return false;
    const hAttr = el.getAttribute?.("hidden");
    if (hAttr !== null && hAttr !== undefined && hAttr !== false) return false;
    if (el.getAttribute?.("aria-hidden") === "true") return false;
    const st = el.style;
    if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) {
      return false;
    }
    if (typeof el.getBoundingClientRect === "function") {
      const rect = el.getBoundingClientRect();
      if (rect && typeof rect.width === "number" && typeof rect.height === "number") {
        if (rect.width <= 0 && rect.height <= 0) return false;
      }
    }
    return true;
  }

  static _queryAll(root, sel) {
    if (!root) return [];
    if (typeof root.querySelectorAll === "function") {
      return Array.from(root.querySelectorAll(sel) || []).filter(Boolean);
    }
    if (typeof root.querySelector === "function") {
      const one = root.querySelector(sel);
      return one ? [one] : [];
    }
    return [];
  }

  static _defaultSleep(ms, win = globalThis.window) {
    const delay = Math.max(0, Number(ms) || 0);
    if (delay <= 0) return Promise.resolve();
    const hasWin = typeof win?.setTimeout === "function";
    const fn = hasWin ? win.setTimeout : globalThis?.setTimeout;
    if (typeof fn !== "function") return Promise.resolve();
    return new Promise((resolve) => Reflect.apply(fn, hasWin ? win : globalThis, [resolve, delay]));
  }

  static _findOverlayById(doc, controlId) {
    const id = String(controlId || "").trim();
    if (!id || !doc) return null;
    if (typeof doc.getElementById === "function") {
      const byId = doc.getElementById(id);
      if (byId) return byId;
    }
    if (/^[A-Za-z0-9_-]+$/.test(id) && typeof doc.querySelector === "function") {
      const direct = doc.querySelector(`#${id}`);
      if (direct) return direct;
    }
    const cdkNodes = CdkThinkingProbe._queryAll(doc, ".cdk-overlay-container [id], [id]");
    return cdkNodes.find((n) => (n.id || n.getAttribute?.("id")) === id) || null;
  }

  /** Locates the Luminous More-menu inner button inside responseEl before legacy fallbacks. */
  static findMoreMenuButton(responseEl) {
    if (!responseEl) return null;
    const hosts = CdkThinkingProbe._queryAll(responseEl, '[data-test-id="more-menu-button"]');
    for (const host of hosts) {
      if (CdkThinkingProbe._isGemxInjected(host) || !CdkThinkingProbe._isVisible(host)) continue;
      if (String(host.tagName || "").toUpperCase() === "BUTTON") return host;
      const inner =
        CdkThinkingProbe._queryAll(host, 'button, [role="button"]').find(
          (b) => !CdkThinkingProbe._isGemxInjected(b) && CdkThinkingProbe._isVisible(b) && typeof b.click === "function"
        ) || null;
      if (inner) return inner;
      if (typeof host.click === "function") return host;
    }
    const fallbacks = CdkThinkingProbe._queryAll(responseEl, FALLBACK_MORE_BTN_SEL);
    for (const btn of fallbacks) {
      if (CdkThinkingProbe._isGemxInjected(btn) || !CdkThinkingProbe._isVisible(btn)) continue;
      if (typeof btn.click === "function") return btn;
    }
    return null;
  }

  /** Resolves the CDK menu overlay matching aria-controls or visible role=menu fallback. */
  static resolveMenuOverlay(moreBtn, doc = globalThis.document) {
    if (!doc) return null;
    const isMenuItemNode = (el) => {
      const tag = String(el?.tagName || "").toUpperCase();
      const role = String(el?.getAttribute?.("role") || "").toLowerCase();
      return tag === "BUTTON" || tag === "GEM-MENU-ITEM" || role.startsWith("menuitem");
    };
    const rawCtrl =
      moreBtn?.getAttribute?.("aria-controls") ||
      moreBtn?.parentElement?.getAttribute?.("aria-controls") ||
      "";
    for (const id of String(rawCtrl).split(/\s+/).filter(Boolean)) {
      const target = CdkThinkingProbe._findOverlayById(doc, id);
      if (target && !CdkThinkingProbe._isGemxInjected(target) && CdkThinkingProbe._isVisible(target)) {
        return { overlay: target, matchedBy: "aria-controls", controlId: id };
      }
    }
    const overlays = CdkThinkingProbe._queryAll(doc, CDK_MENU_OVERLAY_SEL).filter(
      (el) => !CdkThinkingProbe._isGemxInjected(el) && CdkThinkingProbe._isVisible(el) && !isMenuItemNode(el)
    );
    const topOverlays = overlays.filter(
      (el) => !overlays.some((other) => other !== el && other.contains?.(el))
    );
    if (topOverlays.length > 0) {
      const chosen = topOverlays[topOverlays.length - 1];
      return {
        overlay: chosen,
        matchedBy: "cdk-fallback",
        controlId: chosen.id || chosen.getAttribute?.("id") || "",
      };
    }
    const container =
      typeof doc.querySelector === "function" ? doc.querySelector(".cdk-overlay-container") : null;
    if (container && CdkThinkingProbe._isVisible(container) && !isMenuItemNode(container)) {
      return { overlay: container, matchedBy: "cdk-container", controlId: "" };
    }
    return null;
  }

  /** Finds visible menu items and the case-insensitive Show thinking item inside overlayEl. */
  static findThinkingMenuItem(overlayEl, doc = globalThis.document) {
    const rawItems = overlayEl
      ? CdkThinkingProbe._queryAll(overlayEl, MENU_ITEM_SEL)
      : CdkThinkingProbe._queryAll(doc, LEGACY_MENU_ITEMS_SEL);
    const items = rawItems.filter(
      (el) => !CdkThinkingProbe._isGemxInjected(el) && CdkThinkingProbe._isVisible(el)
    );
    let thinkingItem = null;
    for (const item of items) {
      const label = [
        item.textContent || "",
        item.getAttribute?.("aria-label") || "",
        item.getAttribute?.("title") || "",
      ]
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (!THINKING_MENU_ITEM_RE.test(label)) continue;
      const innerBtn =
        String(item.tagName || "").toUpperCase() !== "BUTTON"
          ? CdkThinkingProbe._queryAll(item, "button").find((b) => typeof b.click === "function")
          : null;
      const target = innerBtn || item;
      if (typeof target?.click === "function") {
        thinkingItem = target;
        break;
      }
    }
    return { items, thinkingItem };
  }

  /** Dismisses an open CDK More menu cleanly via Escape or aria-expanded toggle. */
  static dismissMoreMenu(moreBtn, overlayEl = null, doc = globalThis.document) {
    let dispatched = false;
    const EvtCtor = doc?.defaultView?.KeyboardEvent || globalThis.KeyboardEvent;
    const makeEsc = () =>
      typeof EvtCtor === "function"
        ? new EvtCtor("keydown", { key: "Escape", code: "Escape", bubbles: true })
        : { type: "keydown", key: "Escape", code: "Escape", bubbles: true };
    for (const target of [overlayEl, doc]) {
      if (typeof target?.dispatchEvent === "function") {
        try {
          target.dispatchEvent(makeEsc());
          dispatched = true;
        } catch (_) {}
      }
    }
    const stillExpanded =
      String(moreBtn?.getAttribute?.("aria-expanded") || "").toLowerCase() === "true";
    if (stillExpanded && typeof moreBtn?.click === "function") {
      moreBtn.click();
      return true;
    }
    return dispatched;
  }

  /** Returns true when responseEl or turnKey is cached as lacking a thinking menu option. */
  static hasNoThinkingMenu(responseEl, opts = {}) {
    if (responseEl && NO_THINKING_NODES?.has(responseEl)) return true;
    const key = String(opts.turnKey || "").trim();
    return Boolean(key && opts.noThinkingKeys instanceof Set && opts.noThinkingKeys.has(key));
  }

  /** Records responseEl and optional turnKey in memory as has_no_thinking_menu. */
  static markNoThinkingMenu(responseEl, opts = {}) {
    if (responseEl && typeof responseEl === "object") NO_THINKING_NODES?.add(responseEl);
    const key = String(opts.turnKey || "").trim();
    if (key && opts.noThinkingKeys instanceof Set) opts.noThinkingKeys.add(key);
    return true;
  }

  /** Clears any in-memory has_no_thinking_menu marker for responseEl and optional turnKey. */
  static clearNoThinkingMenu(responseEl, opts = {}) {
    if (responseEl && typeof responseEl === "object") NO_THINKING_NODES?.delete(responseEl);
    const key = String(opts.turnKey || "").trim();
    if (key && opts.noThinkingKeys instanceof Set) opts.noThinkingKeys.delete(key);
    return true;
  }

  /** Opens More menu respecting aria-expanded, matches thinking item, and caches misses. */
  static async openMoreMenuAndFindThinking(responseEl, doc = globalThis.document, opts = {}) {
    if (!responseEl || !doc) return { opened: false, clicked: false, has_no_thinking_menu: false, reason: "missing_dom" };
    const forceReharvest = Boolean(opts.forceReharvest);
    const cacheOpts = { turnKey: opts.turnKey || "", noThinkingKeys: opts.noThinkingKeys || null };
    if (!forceReharvest && CdkThinkingProbe.hasNoThinkingMenu(responseEl, cacheOpts)) {
      return { opened: false, clicked: false, has_no_thinking_menu: true, skipped: true, reason: "cached_no_thinking_menu" };
    }
    const moreBtn = CdkThinkingProbe.findMoreMenuButton(responseEl);
    if (!moreBtn || typeof moreBtn.click !== "function") {
      return { opened: false, clicked: false, has_no_thinking_menu: false, reason: "no_more_button" };
    }
    const sleepFn =
      typeof opts.sleepFn === "function"
        ? opts.sleepFn
        : (ms) => CdkThinkingProbe._defaultSleep(ms, opts.win || doc?.defaultView);
    const pollMs = opts.pollIntervalMs !== undefined ? Math.max(0, Number(opts.pollIntervalMs) || 0) : 40;
    const maxWaitMs = opts.maxWaitMs !== undefined ? Math.max(0, Number(opts.maxWaitMs) || 0) : 400;
    const maxAttempts = pollMs > 0 ? Math.max(1, Math.ceil(maxWaitMs / pollMs) + 1) : 2;
    const wasExpanded = String(moreBtn.getAttribute?.("aria-expanded") || "").toLowerCase() === "true";
    if (!wasExpanded) {
      moreBtn.click();
      if (pollMs > 0) await sleepFn(pollMs);
    }
    let lastOverlay = null;
    let sawItemsOnce = false;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const resolved = CdkThinkingProbe.resolveMenuOverlay(moreBtn, doc);
      if (resolved?.overlay) lastOverlay = resolved.overlay;
      const { items, thinkingItem } = CdkThinkingProbe.findThinkingMenuItem(resolved?.overlay || null, doc);
      if (thinkingItem) {
        CdkThinkingProbe.clearNoThinkingMenu(responseEl, cacheOpts);
        if (opts.clickThinking !== false) thinkingItem.click();
        return {
          opened: true,
          clicked: opts.clickThinking !== false,
          has_no_thinking_menu: false,
          matchedBy: resolved?.matchedBy || "legacy",
          controlId: resolved?.controlId || "",
          itemText: String(thinkingItem.textContent || "").replace(/\s+/g, " ").trim(),
        };
      }
      if (items.length > 0) {
        if (sawItemsOnce || attempt === maxAttempts - 1) break;
        sawItemsOnce = true;
      }
      if (attempt < maxAttempts - 1) await sleepFn(pollMs);
    }
    if (!wasExpanded || lastOverlay) CdkThinkingProbe.dismissMoreMenu(moreBtn, lastOverlay, doc);
    const confirmedNoOption = Boolean(lastOverlay || sawItemsOnce);
    if (confirmedNoOption) CdkThinkingProbe.markNoThinkingMenu(responseEl, cacheOpts);
    return {
      opened: false,
      clicked: false,
      has_no_thinking_menu: confirmedNoOption,
      reason: confirmedNoOption ? "no_thinking_option" : "menu_not_mounted",
    };
  }

  /** Polls until the right-hand Thinking steps side-panel mounts and populates content. */
  static async waitForThinkingSidePanel(doc = globalThis.document, opts = {}) {
    if (!doc || typeof opts.findPanelFn !== "function") {
      return { panel: null, extracted: null, populated: false, attempts: 0 };
    }
    const sleepFn =
      typeof opts.sleepFn === "function"
        ? opts.sleepFn
        : (ms) => CdkThinkingProbe._defaultSleep(ms, opts.win || doc?.defaultView);
    const pollMs = opts.pollIntervalMs !== undefined ? Math.max(0, Number(opts.pollIntervalMs) || 0) : 50;
    const maxWaitMs = opts.maxWaitMs !== undefined ? Math.max(0, Number(opts.maxWaitMs) || 0) : 800;
    const minTextChars = Math.max(1, Number(opts.minTextChars) || 1);
    const maxAttempts = pollMs > 0 ? Math.max(1, Math.ceil(maxWaitMs / pollMs) + 1) : 2;
    let lastPanel = null;
    let lastExtracted = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const panel = opts.findPanelFn(doc);
      if (panel) {
        lastPanel = panel;
        const extracted =
          typeof opts.extractPanelFn === "function"
            ? opts.extractPanelFn(panel)
            : { thinking_markdown: String(panel.textContent || "").trim() || null, step_headings: [] };
        lastExtracted = extracted;
        const textLen = String(extracted?.thinking_markdown || "").trim().length;
        const hasSteps = Array.isArray(extracted?.step_headings) && extracted.step_headings.length > 0;
        if (textLen >= minTextChars || hasSteps) {
          return { panel, extracted, populated: true, attempts: attempt };
        }
      }
      if (attempt < maxAttempts) await sleepFn(pollMs);
    }
    return {
      panel: lastPanel,
      extracted: lastExtracted,
      populated: Boolean(String(lastExtracted?.thinking_markdown || "").trim()),
      attempts: maxAttempts,
    };
  }
}
