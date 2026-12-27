import { CdkThinkingProbe } from "./CdkThinkingProbe.js";

/** Captures collapsed and inline thinking payloads on live turn settlement with toggle restoration. */

const THOUGHT_SEL =
  'model-thoughts, thought-view, .model-thoughts, .thoughts-container, .thoughts-content, .thinking-process, .thought-panel, [data-test-id*="thought" i], [data-test-id*="thinking" i], [class*="thought-container" i], [class*="model-thought" i]';
const INLINE_THOUGHT_BTN_SEL =
  'model-thoughts button, thought-view button, .model-thoughts button, .thoughts-container button, .thinking-process button, .thought-panel button, [data-test-id*="thought" i] button, [data-test-id*="thinking" i] button, button.thoughts-header, .thoughts-header[role="button"], model-thoughts summary, thought-view summary, details summary';
const THOUGHT_CHROME_SEL =
  "#wmc-gemx-root, [data-gemx-injected], mat-icon, .material-icons, .google-symbols, script, style, .thoughts-header, summary";
const INJECTED_SKIP_SEL =
  "#wmc-gemx-root, [data-gemx-injected], message-actions, pre, code, code-block";
const THOUGHT_BTN_TEXT_RE =
  /\b(?:thought\s+for|show\s+thinking|hide\s+thinking|thinking\s+process)\b/i;

/** Extracts and restores collapsed/inline Gemini thinking blocks on settled turns. */
export class HarvestSettlementThinkingHelper {
  static THOUGHT_SELECTOR = THOUGHT_SEL;
  static INLINE_TOGGLE_SELECTOR = INLINE_THOUGHT_BTN_SEL;
  static THOUGHT_CHROME_SELECTOR = THOUGHT_CHROME_SEL;

  /** Filters an element collection to outermost non-nested elements. */
  static filterTopLevel(elements = []) {
    const arr = Array.from(elements || []).filter(Boolean);
    return arr.filter((el) => !arr.some((other) => other !== el && other.contains?.(el)));
  }

  /** Parses a thinking duration header label into decimal seconds or null. */
  static parseThoughtDurationSec(raw = "") {
    const txt = String(raw || "").replace(/\u00a0/g, " ").trim();
    if (!txt) return null;
    const minSec = txt.match(
      /\b(\d+)\s*m(?:in(?:ute)?s?)?\s*(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?\b/i
    );
    if (minSec) {
      return Number((parseInt(minSec[1], 10) * 60 + parseFloat(minSec[2])).toFixed(1));
    }
    const sec =
      txt.match(/(?:thought|thinking|reasoned)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\b/i) ||
      txt.match(/^\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\s*$/i);
    return sec ? Number(parseFloat(sec[1]).toFixed(1)) : null;
  }

  /** Locates the inline thinking expand/collapse toggle button inside responseEl. */
  static findInlineThoughtToggle(responseEl) {
    if (!responseEl || typeof responseEl.querySelectorAll !== "function") return null;
    const okBtn = (b) => typeof b?.click === "function" && !b.closest?.(INJECTED_SKIP_SEL);
    const direct = Array.from(responseEl.querySelectorAll(INLINE_THOUGHT_BTN_SEL)).find(okBtn);
    if (direct) return direct;
    return (
      Array.from(responseEl.querySelectorAll('button, [role="button"]')).find(
        (b) =>
          okBtn(b) &&
          THOUGHT_BTN_TEXT_RE.test(
            `${b.textContent || ""} ${b.getAttribute?.("aria-label") || ""}`
          )
      ) || null
    );
  }

  /** Extracts thinking markdown body, duration, and bold step headings from responseEl. */
  static extractThoughtTextAndHeadings(responseEl, opts = {}) {
    if (!responseEl || typeof responseEl.querySelectorAll !== "function") {
      return { thinking_markdown: null, thought_duration_sec: null, step_headings: [] };
    }
    const headerLabel = String(opts.headerLabel || "").trim();
    const candBtn = opts.toggleBtn || HarvestSettlementThinkingHelper.findInlineThoughtToggle(responseEl);
    let durationSec =
      opts.durationSec ??
      HarvestSettlementThinkingHelper.parseThoughtDurationSec(
        `${headerLabel} ${candBtn?.textContent || ""} ${candBtn?.getAttribute?.("aria-label") || ""}`
      );
    const parts = [];
    const headings = Array.isArray(opts.stepHeadings) ? opts.stepHeadings.slice() : [];
    const filterFn =
      typeof opts.filterTopLevelFn === "function"
        ? opts.filterTopLevelFn
        : HarvestSettlementThinkingHelper.filterTopLevel;
    for (const container of filterFn(responseEl.querySelectorAll(THOUGHT_SEL))) {
      if (container.closest?.("#wmc-gemx-root, [data-gemx-injected]")) continue;
      if (durationSec === null) {
        durationSec = HarvestSettlementThinkingHelper.parseThoughtDurationSec(
          container.textContent || ""
        );
      }
      if (headings.length === 0 && typeof container.querySelectorAll === "function") {
        for (const h of Array.from(container.querySelectorAll("strong, b, h3, h4, .thought-heading"))) {
          const txt = String(h.textContent || "").replace(/\s+/g, " ").trim();
          if (txt && txt.length <= 120 && !headings.includes(txt)) headings.push(txt);
        }
      }
      const clone = typeof container.cloneNode === "function" ? container.cloneNode(true) : null;
      clone?.querySelectorAll?.(THOUGHT_CHROME_SEL)?.forEach((n) => n.remove());
      let full = String((clone || container).textContent || "").replace(/\u00a0/g, " ").trim();
      if (headerLabel && full.startsWith(headerLabel)) full = full.slice(headerLabel.length).trim();
      full = full.replace(/^(?:thought\s+for\s+\d+(?:m\s*\d+s|\.\d+s|s|\s*seconds?))\s*/i, "").trim();
      if (full) parts.push(full);
    }
    return {
      thinking_markdown: parts.join("\n\n").trim() || null,
      thought_duration_sec: durationSec,
      step_headings: headings,
    };
  }

  /** Locates an open Gemini Show-Thinking side-panel container outside GemX and turn nodes. */
  static findThinkingSidePanel(doc = globalThis.document) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const panelSel = [
      "thinking-panel",
      "thought-panel",
      "model-thoughts-panel",
      "mat-drawer",
      "mat-sidenav",
      "aside",
      '[role="complementary"]',
      '[role="dialog"]',
      '[data-test-id*="thought" i]',
      '[data-test-id*="thinking" i]',
      '[class*="thinking-panel" i]',
      '[class*="thought-panel" i]',
      '[class*="thoughts-drawer" i]',
      '[class*="thinking-drawer" i]',
      '[class*="thinking-steps" i]',
      '[class*="side-panel" i]',
    ].join(", ");
    const explicitTagRe = /^(?:THINKING-PANEL|THOUGHT-PANEL|MODEL-THOUGHTS-PANEL)$/;
    const explicitAttrRe = /thinking-panel|thought-panel|thoughts-drawer|thinking-drawer|thinking-steps|model-thoughts-panel/i;
    const labelRe = /\b(?:show\s+thinking|thinking(?:\s+steps|\s+process)?|thoughts|thought\s+for)\b/i;
    const candidates = HarvestSettlementThinkingHelper.filterTopLevel(doc.querySelectorAll(panelSel));
    for (const el of candidates) {
      if (el.closest?.("#wmc-gemx-root, [data-gemx-injected], model-response, user-query")) continue;
      if (el.hidden || el.getAttribute?.("aria-hidden") === "true" || el.style?.display === "none") continue;
      const text = String(el.textContent || "").replace(/\u00a0/g, " ").trim();
      if (text.length < 8) continue;
      const tag = String(el.tagName || "").toUpperCase();
      const metaStr = `${el.className || ""} ${el.getAttribute?.("data-test-id") || ""} ${el.getAttribute?.("aria-label") || ""}`;
      if (explicitTagRe.test(tag) || explicitAttrRe.test(metaStr) || labelRe.test(metaStr) || labelRe.test(text.slice(0, 160))) {
        return el;
      }
    }
    return null;
  }

  /** Extracts thinking markdown, duration, and bold step headings from an open Show-Thinking side-panel. */
  static extractSidePanelThoughts(panelEl, opts = {}) {
    if (!panelEl || typeof panelEl.querySelectorAll !== "function") {
      return { thinking_markdown: null, thought_duration_sec: null, step_headings: [] };
    }
    const rawPanelText = String(panelEl.textContent || "").replace(/\u00a0/g, " ").trim();
    const durationSec =
      opts.durationSec ?? HarvestSettlementThinkingHelper.parseThoughtDurationSec(rawPanelText);
    const genericTitleRe = /^(?:show\s+thinking|hide\s+thinking|thinking(?:\s+steps|\s+process)?|thoughts|thought\s+for\s+[^\n]+)$/i;
    const headings = Array.isArray(opts.stepHeadings) ? opts.stepHeadings.slice() : [];
    for (const h of Array.from(panelEl.querySelectorAll("strong, b, h2, h3, h4, .thought-heading"))) {
      if (h.closest?.("#wmc-gemx-root, [data-gemx-injected], button, [role='button'], header")) continue;
      const txt = String(h.textContent || "").replace(/\s+/g, " ").trim();
      if (txt && txt.length <= 120 && !genericTitleRe.test(txt) && !headings.includes(txt)) {
        headings.push(txt);
      }
    }
    const chromeSel = [
      THOUGHT_CHROME_SEL,
      "button",
      '[role="button"]',
      "header",
      ".panel-header",
      ".drawer-header",
      ".close-button",
    ].join(", ");
    const clone = typeof panelEl.cloneNode === "function" ? panelEl.cloneNode(true) : null;
    clone?.querySelectorAll?.(chromeSel)?.forEach((n) => n.remove?.());
    let body = String((clone || panelEl).textContent || "").replace(/\u00a0/g, " ").trim();
    body = body
      .replace(/^(?:show\s+thinking(?:\s+steps)?|thinking\s+steps|thinking\s+process|thinking|thoughts)\b[\s:.-]*/i, "")
      .replace(/^(?:thought\s+for\s+\d+(?:m\s*\d+(?:\.\d+)?s|\.\d+s|s|\s*seconds?))\s*/i, "")
      .trim();
    return {
      thinking_markdown: body || null,
      thought_duration_sec: durationSec,
      step_headings: headings,
    };
  }

  /** Closes an open Show-Thinking side-panel via its close button or an Escape keydown fallback. */
  static closeThinkingSidePanel(panelEl, doc = globalThis.document) {
    if (!panelEl) return false;
    const closeSel = [
      'button[aria-label*="Close" i]',
      'button[aria-label*="Dismiss" i]',
      'button[mattooltip*="Close" i]',
      'button[data-test-id*="close" i]',
      'button.close-button',
      '[role="button"][aria-label*="Close" i]',
    ].join(", ");
    const direct = typeof panelEl.querySelector === "function" ? panelEl.querySelector(closeSel) : null;
    if (direct && typeof direct.click === "function") {
      direct.click();
      return true;
    }
    if (typeof panelEl.querySelectorAll === "function") {
      const byText = Array.from(panelEl.querySelectorAll('button, [role="button"]')).find(
        (b) => typeof b?.click === "function" && /^(?:close|dismiss|\u00d7|x)$/i.test(String(b.textContent || "").trim())
      );
      if (byText) {
        byText.click();
        return true;
      }
    }
    if (typeof doc?.dispatchEvent === "function") {
      try {
        const EvtCtor = doc?.defaultView?.KeyboardEvent || globalThis.KeyboardEvent;
        const ev = typeof EvtCtor === "function"
          ? new EvtCtor("keydown", { key: "Escape", code: "Escape", bubbles: true })
          : { type: "keydown", key: "Escape", code: "Escape", bubbles: true };
        doc.dispatchEvent(ev);
        return true;
      } catch (_) {}
    }
    return false;
  }

  static async _captureViaSidePanel(responseEl, opts, baseExtracted, meta, sleepFn, expandDelayMs) {
    const cacheOpts = { turnKey: opts.turnKey || "", noThinkingKeys: opts.noThinkingKeys || null };
    const forceReharvest = Boolean(opts.forceReharvest);
    if (!forceReharvest && CdkThinkingProbe.hasNoThinkingMenu(responseEl, cacheOpts)) {
      return { ...baseExtracted, has_no_thinking_menu: true };
    }
    const probeOpts = {
      ...cacheOpts,
      forceReharvest,
      sleepFn,
      win: opts.win,
      pollIntervalMs: opts.menuPollMs ?? (expandDelayMs > 0 ? Math.min(40, expandDelayMs) : 0),
      maxWaitMs: opts.menuWaitMs ?? (expandDelayMs > 0 ? Math.max(400, expandDelayMs * 4) : 0),
    };
    let revealOut = null;
    if (typeof opts.revealViaMoreFn === "function") {
      revealOut = await opts.revealViaMoreFn(responseEl, opts.doc, probeOpts);
    } else {
      revealOut = await CdkThinkingProbe.openMoreMenuAndFindThinking(responseEl, opts.doc, probeOpts);
    }
    const opened = typeof revealOut === "object" && revealOut !== null ? Boolean(revealOut.opened) : Boolean(revealOut);
    if (!opened) {
      const noMenu = Boolean(revealOut?.has_no_thinking_menu) || CdkThinkingProbe.hasNoThinkingMenu(responseEl, cacheOpts);
      if (!noMenu && CdkThinkingProbe.findMoreMenuButton(responseEl)) {
        CdkThinkingProbe.markNoThinkingMenu(responseEl, cacheOpts);
        return { ...baseExtracted, has_no_thinking_menu: true };
      }
      return { ...baseExtracted, has_no_thinking_menu: noMenu };
    }
    if (expandDelayMs > 0) await sleepFn(expandDelayMs);
    const refreshedMeta =
      typeof opts.inspectThinkingFn === "function" ? opts.inspectThinkingFn(responseEl, { doc: opts.doc }) : meta;
    const inlineRetry = HarvestSettlementThinkingHelper.extractThoughtTextAndHeadings(responseEl, {
      headerLabel: refreshedMeta.headerLabel,
      durationSec: refreshedMeta.durationSec ?? baseExtracted.thought_duration_sec,
      stepHeadings: refreshedMeta.stepHeadings,
      filterTopLevelFn: opts.filterTopLevelFn,
    });
    if (inlineRetry.thinking_markdown) {
      const strayPanel = HarvestSettlementThinkingHelper.findThinkingSidePanel(opts.doc);
      if (opts.restoreCollapsed !== false && strayPanel) {
        HarvestSettlementThinkingHelper.closeThinkingSidePanel(strayPanel, opts.doc);
      }
      return { ...inlineRetry, has_no_thinking_menu: false };
    }
    const waitRes = await CdkThinkingProbe.waitForThinkingSidePanel(opts.doc, {
      sleepFn,
      win: opts.win,
      pollIntervalMs: opts.sidePanelPollMs ?? (expandDelayMs > 0 ? Math.min(50, expandDelayMs) : 0),
      maxWaitMs: opts.sidePanelWaitMs ?? (expandDelayMs > 0 ? Math.max(800, expandDelayMs * 8) : 0),
      findPanelFn: (d) => HarvestSettlementThinkingHelper.findThinkingSidePanel(d),
      extractPanelFn: (p) =>
        HarvestSettlementThinkingHelper.extractSidePanelThoughts(p, {
          durationSec: refreshedMeta.durationSec ?? baseExtracted.thought_duration_sec,
          stepHeadings: baseExtracted.step_headings,
        }),
    });
    if (!waitRes.panel) return { ...baseExtracted, has_no_thinking_menu: false };
    const panelRes = waitRes.extracted || { thinking_markdown: null, thought_duration_sec: null, step_headings: [] };
    if (opts.restoreCollapsed !== false) {
      HarvestSettlementThinkingHelper.closeThinkingSidePanel(waitRes.panel, opts.doc);
    }
    return {
      thinking_markdown: panelRes.thinking_markdown || baseExtracted.thinking_markdown || null,
      thought_duration_sec: panelRes.thought_duration_sec ?? baseExtracted.thought_duration_sec ?? null,
      step_headings: panelRes.step_headings?.length > 0 ? panelRes.step_headings : baseExtracted.step_headings,
      has_no_thinking_menu: false,
    };
  }

  /** Returns true when a settled live turn should run automatic collapsed-thought capture. */
  static shouldCaptureOnSettlement(turn, prevSnap = null, opts = {}) {
    if (!turn || turn.isStreaming || turn.explicitErrorText) return false;
    if (!turn.hasBottomActionBar && !turn.telemetry?.present) return false;
    if (!turn.responseEl || typeof turn.responseEl.querySelectorAll !== "function") return false;
    const forceReharvest = Boolean(opts.forceReharvest);
    if (!forceReharvest && Boolean(String(prevSnap?.thinking_markdown || "").trim())) return false;
    const hasInline = Boolean(
      HarvestSettlementThinkingHelper.findInlineThoughtToggle(turn.responseEl) ||
        turn.responseEl.querySelectorAll(THOUGHT_SEL).length > 0 ||
        turn.thinking?.present
    );
    if (hasInline) return true;
    if (!forceReharvest && CdkThinkingProbe.hasNoThinkingMenu(turn.responseEl, opts)) return false;
    return Boolean(turn.thinking?.hasMoreMenuButton || CdkThinkingProbe.findMoreMenuButton(turn.responseEl));
  }

  static _defaultSleep(ms, win = globalThis.window) {
    const delay = Math.max(0, Number(ms) || 0);
    if (delay <= 0) return Promise.resolve();
    const hasWin = typeof win?.setTimeout === "function";
    const fn = hasWin ? win.setTimeout : globalThis?.setTimeout;
    if (typeof fn !== "function") return Promise.resolve();
    return new Promise((resolve) => Reflect.apply(fn, hasWin ? win : globalThis, [resolve, delay]));
  }

  /** Expands collapsed, inline, or side-panel thinking blocks if requested and restores toggle state. */
  static async captureThinkingPayload(responseEl, opts = {}) {
    if (!responseEl || typeof responseEl.querySelectorAll !== "function") {
      return { thinking_markdown: null, thought_duration_sec: null, step_headings: [], has_no_thinking_menu: false };
    }
    const forceReharvest = Boolean(opts.forceReharvest);
    const existing = opts.existingThought || opts.existingThinking || null;
    if (!forceReharvest && String(existing?.thinking_markdown || "").trim()) {
      return {
        thinking_markdown: existing.thinking_markdown,
        thought_duration_sec: existing.thought_duration_sec ?? null,
        step_headings: Array.isArray(existing.step_headings) ? existing.step_headings.slice() : [],
        has_no_thinking_menu: false,
      };
    }
    const expandInline = Boolean(opts.expandInline ?? opts.expandThoughts);
    const expandSidePanel = Boolean(opts.expandSidePanel);
    const expandMoreMenu = Boolean(opts.expandMoreMenu ?? opts.expandThoughts ?? expandSidePanel);
    const restoreCollapsed = opts.restoreCollapsed !== false;
    const expandDelayMs = Math.max(0, Number(opts.expandDelayMs) || 0);
    const sleepFn =
      typeof opts.sleepFn === "function"
        ? opts.sleepFn
        : (ms) => HarvestSettlementThinkingHelper._defaultSleep(ms, opts.win);
    const inspectFn = typeof opts.inspectThinkingFn === "function" ? opts.inspectThinkingFn : null;
    const candBtn = HarvestSettlementThinkingHelper.findInlineThoughtToggle(responseEl);
    const hasBroad = responseEl.querySelectorAll(THOUGHT_SEL).length > 0 || Boolean(candBtn);
    if (!hasBroad && !expandMoreMenu && !expandSidePanel) {
      return { thinking_markdown: null, thought_duration_sec: null, step_headings: [], has_no_thinking_menu: false };
    }
    let meta = inspectFn
      ? inspectFn(responseEl, { doc: opts.doc })
      : { present: hasBroad, expanded: false, headerLabel: "", durationSec: null, stepHeadings: [], hasMoreMenuButton: false };
    let extracted = HarvestSettlementThinkingHelper.extractThoughtTextAndHeadings(responseEl, {
      headerLabel: meta.headerLabel,
      durationSec: meta.durationSec,
      stepHeadings: meta.stepHeadings,
      toggleBtn: candBtn,
      filterTopLevelFn: opts.filterTopLevelFn,
    });
    if (extracted.thinking_markdown) {
      return { ...extracted, has_no_thinking_menu: false };
    }
    const wasExpanded = Boolean(meta.expanded || candBtn?.getAttribute?.("aria-expanded") === "true");
    let toggledBtn = null;
    if (expandInline && (meta.present || hasBroad) && !wasExpanded && candBtn) {
      toggledBtn = candBtn;
      toggledBtn.click();
      if (expandDelayMs > 0) await sleepFn(expandDelayMs);
      if (inspectFn) meta = inspectFn(responseEl, { doc: opts.doc });
      extracted = HarvestSettlementThinkingHelper.extractThoughtTextAndHeadings(responseEl, {
        headerLabel: meta.headerLabel,
        durationSec: meta.durationSec,
        stepHeadings: meta.stepHeadings,
        toggleBtn: candBtn,
        filterTopLevelFn: opts.filterTopLevelFn,
      });
    }
    if (restoreCollapsed && !wasExpanded && toggledBtn) {
      const closeBtn = HarvestSettlementThinkingHelper.findInlineThoughtToggle(responseEl) || toggledBtn;
      if (closeBtn && (closeBtn.getAttribute?.("aria-expanded") === "true" || meta.expanded || toggledBtn)) {
        closeBtn.click();
      }
    }
    if (extracted.thinking_markdown) {
      return { ...extracted, has_no_thinking_menu: false };
    }
    const hasMoreBtn = Boolean(meta.hasMoreMenuButton || CdkThinkingProbe.findMoreMenuButton(responseEl));
    const needMoreFallback =
      !extracted.thinking_markdown &&
      (expandSidePanel || (expandMoreMenu && !meta.present && !hasBroad && hasMoreBtn));
    if (needMoreFallback) {
      return await HarvestSettlementThinkingHelper._captureViaSidePanel(
        responseEl, opts, extracted, meta, sleepFn, expandDelayMs
      );
    }
    return { ...extracted, has_no_thinking_menu: false };
  }

  /** Automatically captures collapsed/inline thinking when a live turn settles and merges prior snapshots. */
  static async captureForSettledTurn(turn, opts = {}) {
    const prevSnap = opts.prevSnap || null;
    const baseThought = opts.existingThought || null;
    const forceReharvest = Boolean(opts.forceReharvest);
    let captured = baseThought;
    let capturedOnSettlement = false;
    if (
      (forceReharvest || !captured?.thinking_markdown) &&
      HarvestSettlementThinkingHelper.shouldCaptureOnSettlement(turn, prevSnap, opts)
    ) {
      captured = await HarvestSettlementThinkingHelper.captureThinkingPayload(turn.responseEl, {
        ...opts,
        existingThought: forceReharvest ? null : baseThought,
        expandInline: true,
        expandMoreMenu: Boolean(opts.expandMoreMenu),
        expandSidePanel: Boolean(opts.expandSidePanel),
        restoreCollapsed: opts.restoreCollapsed !== false,
      });
      capturedOnSettlement = Boolean(captured?.thinking_markdown);
    }
    return {
      thinking_markdown: captured?.thinking_markdown || prevSnap?.thinking_markdown || null,
      thought_duration_sec: captured?.thought_duration_sec ?? prevSnap?.thought_duration_sec ?? null,
      step_headings:
        Array.isArray(captured?.step_headings) && captured.step_headings.length > 0
          ? captured.step_headings
          : Array.isArray(prevSnap?.step_headings)
          ? prevSnap.step_headings
          : [],
      capturedOnSettlement,
      has_no_thinking_menu: Boolean(captured?.has_no_thinking_menu),
    };
  }
}
