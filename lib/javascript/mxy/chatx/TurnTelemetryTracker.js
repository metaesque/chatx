/**
 * Monotonic 4-phase turn stopwatch and live bard-mode-switcher model/gear scraper.
 */

import { GeminiModelCatalogScraper } from "../core/chromex/GeminiModelCatalogScraper.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";

const CHAT_PATH_ID_RE = /^(?:\/u\/\d+)?\/app\/([A-Za-z0-9_.-]{1,128})(?:\/|$)/;
const PENDING_CHAT_KEY = "__pending__";
const MAX_CACHED_TURNS = 512;
const GEMINI_SHORT_SLUG_RE =
  /^(?:\d+(?:-\d+)?-(?:carbon|neon|argon|hydrogen|pro|flash|ultra)(?:-thinking|-lite)?|auto|carbon|neon|argon|hydrogen|pro|flash|ultra)$/;
const TRAILING_GEAR_SPLIT_RE =
  /\s*(?:[\u00b7\u2022|/\u2013\u2014-]|\()\s*(extra[\s_-]*high|x[\s_-]*high|xhigh|high|medium|med|low|non[\s_-]*thinking|fast)\)?\s*$/i;
const INLINE_GEAR_SUFFIX_RE =
  /^(.+?\b(?:carbon|neon|argon|hydrogen|pro|flash|ultra|auto))\s+(extra[\s_-]*high|x[\s_-]*high|xhigh|high|medium|med|low|non[\s_-]*thinking|fast)$/i;
const EXACT_GEAR_LABEL_RE =
  /^(?:extra[\s_-]*high|x[\s_-]*high|xhigh|high|medium|med|low|non[\s_-]*thinking|no[\s_-]*thinking|fast|none|off)$/i;
const THINKING_PILL_SEL = [
  "bard-mode-switcher [aria-pressed='true']",
  "bard-mode-switcher [aria-selected='true']",
  "[data-test-id*='thinking-level' i]",
  "[data-test-id*='thinking-toggle' i]",
  ".thinking-level-pill",
  "[role='menuitemradio'][aria-checked='true']",
  "[role='option'][aria-selected='true']",
].join(", ");

/** Tracks 4-phase millisecond turn stopwatches and scrapes live picker model/gear. */
export class TurnTelemetryTracker {
  /** Initializes document, window, monotonic clock, and bounded per-turn caches. */
  constructor(opts = {}) {
    this.doc = opts.doc !== undefined ? opts.doc : globalThis.document || null;
    this.win = opts.win !== undefined ? opts.win : globalThis.window || null;
    this._customClockFn = typeof opts.clockFn === "function" ? opts.clockFn : null;
    this.getPathScope =
      typeof opts.getPathScope === "function"
        ? opts.getPathScope
        : () => String(this.win?.location?.pathname || this.doc?.location?.href || "");
    this.maxCachedTurns = Math.max(16, Number(opts.maxCachedTurns) || MAX_CACHED_TURNS);
    this._lastClockMs = 0;
    this._inflightByKey = new Map();
    this._settledByKey = new Map();
  }

  /** Resolves a window-shared tracker instance unless an isolated clockFn is supplied. */
  static forContext(opts = {}) {
    const win = opts.win !== undefined ? opts.win : globalThis.window || null;
    const hasCustomClock = typeof opts.clockFn === "function";
    if (win && typeof win === "object" && (!hasCustomClock || opts.shared === true)) {
      if (win.__WMC_TURN_TELEMETRY_TRACKER__ instanceof TurnTelemetryTracker) {
        const existing = win.__WMC_TURN_TELEMETRY_TRACKER__;
        if (opts.doc && !existing.doc) existing.doc = opts.doc;
        return existing;
      }
      const created = new TurnTelemetryTracker(opts);
      win.__WMC_TURN_TELEMETRY_TRACKER__ = created;
      return created;
    }
    return new TurnTelemetryTracker(opts);
  }

  /** Extracts lowercase Gemini chat_id from a URL or pathname, or empty string on /app. */
  static extractChatId(pathOrUrl = "") {
    const raw = String(pathOrUrl || "").trim();
    if (!raw) return "";
    let pathname = raw;
    try {
      pathname = /^https?:\/\//i.test(raw) ? new URL(raw).pathname : raw.split(/[?#]/)[0];
    } catch (_) {
      pathname = raw.split(/[?#]/)[0];
    }
    const match = pathname.match(CHAT_PATH_ID_RE);
    return match && match[1] ? match[1].toLowerCase() : "";
  }

  /** Normalizes a raw picker label or model ID into a canonical lowercase model_slug. */
  static normalizeModelSlug(rawModel = "") {
    let clean = String(rawModel ?? "").replace(/\s+/g, " ").trim();
    if (!clean || /\bunverified\b|^unknown(?:[\s_-]*model)?$/i.test(clean)) return "";
    const splitMatch = clean.match(TRAILING_GEAR_SPLIT_RE);
    if (splitMatch) clean = clean.slice(0, splitMatch.index).trim();
    const inlineMatch = clean.match(INLINE_GEAR_SUFFIX_RE);
    if (inlineMatch) clean = inlineMatch[1].trim();
    if (EXACT_GEAR_LABEL_RE.test(clean)) return "";
    const base = GeminiModelCatalogScraper.slugifyModelLabel(clean);
    if (!base || base === "unknown-model") return "";
    if (base.startsWith("gemini-")) return base;
    if (GEMINI_SHORT_SLUG_RE.test(base)) return "gemini-" + base;
    return base;
  }

  /** Normalizes a thinking effort label or tag into XHIGH, HIGH, MED, LOW, or NONE. */
  static normalizeGear(rawGear = "", fallback = "") {
    return ModelTierExecutionHelper.normalizeGear(rawGear, fallback);
  }

  static _splitTriggerModelAndGear(rawTrigger = "") {
    const clean = String(rawTrigger || "").replace(/\s+/g, " ").trim();
    if (!clean) return { modelLabel: "", gear: "" };
    if (EXACT_GEAR_LABEL_RE.test(clean)) {
      return { modelLabel: "", gear: TurnTelemetryTracker.normalizeGear(clean) };
    }
    const sepMatch = clean.match(TRAILING_GEAR_SPLIT_RE);
    if (sepMatch) {
      return {
        modelLabel: clean.slice(0, sepMatch.index).trim(),
        gear: TurnTelemetryTracker.normalizeGear(sepMatch[1]),
      };
    }
    const inlineMatch = clean.match(INLINE_GEAR_SUFFIX_RE);
    if (inlineMatch) {
      return {
        modelLabel: inlineMatch[1].trim(),
        gear: TurnTelemetryTracker.normalizeGear(inlineMatch[2]),
      };
    }
    return { modelLabel: clean, gear: "" };
  }

  static _scrapeActiveGearPill(targetDoc) {
    if (!targetDoc || typeof targetDoc.querySelectorAll !== "function") return "";
    const nodes = Array.from(targetDoc.querySelectorAll(THINKING_PILL_SEL) || []);
    for (const el of nodes) {
      const attrLvl = String(el?.getAttribute?.("data-thinking-level") || el?.getAttribute?.("data-gear") || "").trim();
      if (attrLvl && EXACT_GEAR_LABEL_RE.test(attrLvl)) {
        return TurnTelemetryTracker.normalizeGear(attrLvl);
      }
      const txt = String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
      if (txt && EXACT_GEAR_LABEL_RE.test(txt)) {
        return TurnTelemetryTracker.normalizeGear(txt);
      }
    }
    return "";
  }

  static _scrapeSelectedPickerOption(targetDoc) {
    if (!targetDoc || typeof targetDoc.querySelectorAll !== "function") {
      return { modelRaw: "", defaultGear: "", selectedGear: "" };
    }
    const containers = Array.from(
      targetDoc.querySelectorAll(
        "bard-mode-switcher, .cdk-overlay-container, [role='menu'], [role='listbox'], [role='dialog']"
      ) || []
    );
    const roots = containers.length > 0 ? containers : [targetDoc];
    const itemSel =
      "[role='menuitem'], [role='menuitemradio'], [role='option'], button.mat-mdc-menu-item, [data-test-id*='model-option']";
    let modelRaw = "";
    let defaultGear = "";
    let selectedGear = "";
    for (const root of roots) {
      const items = Array.from(root?.querySelectorAll?.(itemSel) || []);
      for (const el of items) {
        const cls = String(el?.className || "").toLowerCase();
        const isSelected =
          String(el?.getAttribute?.("aria-selected") || "").toLowerCase() === "true" ||
          String(el?.getAttribute?.("aria-checked") || "").toLowerCase() === "true" ||
          /\bselected\b|\bactive\b|\bis-selected\b/.test(cls);
        if (!isSelected) continue;
        const titleEl = el.querySelector?.(
          "[data-test-id='model-name'], .model-name, .gds-title-s, .mdc-list-item__primary-text"
        );
        const subEl = el.querySelector?.(
          "[data-test-id='model-subtitle'], .model-subtitle, .gds-body-s, .mdc-list-item__secondary-text"
        );
        const fullText = String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
        const titleText = String(titleEl?.innerText || titleEl?.textContent || "").replace(/\s+/g, " ").trim();
        const subText = String(subEl?.innerText || subEl?.textContent || "").replace(/\s+/g, " ").trim();
        const label =
          titleText ||
          (subText && fullText.endsWith(subText) ? fullText.slice(0, -subText.length).trim() : fullText);
        if (label && EXACT_GEAR_LABEL_RE.test(label)) {
          if (!selectedGear) selectedGear = TurnTelemetryTracker.normalizeGear(label);
          continue;
        }
        const rawId = String(
          el?.getAttribute?.("data-model-id") || el?.getAttribute?.("data-value") || ""
        ).trim();
        if (!modelRaw && (label || rawId)) {
          modelRaw = label || rawId;
          const explicitDef = String(el?.getAttribute?.("data-default-thinking") || "").trim();
          const rawLevels = String(el?.getAttribute?.("data-thinking-levels") || "").trim();
          const firstLvl = rawLevels ? rawLevels.split(",")[0].trim() : "";
          defaultGear = TurnTelemetryTracker.normalizeGear(explicitDef || firstLvl);
        }
      }
    }
    return { modelRaw, defaultGear, selectedGear };
  }

  /** Scrapes live bard-mode-switcher DOM for active model_slug and thinking gear. */
  scrapeLivePicker(opts = {}) {
    const targetDoc = opts.doc !== undefined ? opts.doc : this.doc;
    let domModelRaw = "";
    let domGearRaw = "";
    if (targetDoc && typeof targetDoc.querySelector === "function") {
      const switcher = targetDoc.querySelector(
        "bard-mode-switcher, [data-test-id='bard-mode-switcher'], .bard-mode-switcher"
      );
      const attrModel = String(
        switcher?.getAttribute?.("data-model-id") || switcher?.getAttribute?.("data-model-slug") || ""
      ).trim();
      const attrGear = String(
        switcher?.getAttribute?.("data-thinking-level") || switcher?.getAttribute?.("data-gear") || ""
      ).trim();
      const picked = TurnTelemetryTracker._scrapeSelectedPickerOption(targetDoc);
      const rawTrigger = String(switcher?.innerText || switcher?.textContent || "").trim();
      const parsedTrigger = TurnTelemetryTracker._splitTriggerModelAndGear(rawTrigger);
      domModelRaw = attrModel || picked.modelRaw || parsedTrigger.modelLabel || "";
      domGearRaw =
        (attrGear ? TurnTelemetryTracker.normalizeGear(attrGear) : "") ||
        TurnTelemetryTracker._scrapeActiveGearPill(targetDoc) ||
        picked.selectedGear ||
        parsedTrigger.gear ||
        picked.defaultGear ||
        "";
    }
    const domSlug = TurnTelemetryTracker.normalizeModelSlug(domModelRaw);
    const fbSlug = TurnTelemetryTracker.normalizeModelSlug(opts.fallbackModel || "");
    const modelSlug = domSlug || fbSlug || null;
    const modelSource = domSlug ? "bard_mode_switcher" : fbSlug ? "runtime_fallback" : "unverified";
    const gear =
      TurnTelemetryTracker.normalizeGear(domGearRaw) ||
      TurnTelemetryTracker.normalizeGear(opts.fallbackGear || "") ||
      null;
    const modelLabel = String(domModelRaw || opts.fallbackModel || "").replace(/\s+/g, " ").trim() || null;
    return { model_slug: modelSlug, model_label: modelLabel, gear, model_source: modelSource };
  }

  _now(explicitMs = null) {
    const raw =
      explicitMs !== null && explicitMs !== undefined && Number.isFinite(Number(explicitMs))
        ? Number(explicitMs)
        : this._customClockFn
        ? Number(this._customClockFn())
        : Date.now();
    const rounded = Math.max(1, Math.round(Number.isFinite(raw) ? raw : Date.now()));
    this._lastClockMs = Math.max(this._lastClockMs, rounded);
    return this._lastClockMs;
  }

  _resolveKeyParts(ctx = {}) {
    const rawChat =
      ctx.chatId ||
      ctx.chat_id ||
      TurnTelemetryTracker.extractChatId(ctx.pathScope || this.getPathScope?.() || "");
    const chatId = String(rawChat || "").trim().toLowerCase();
    const rawIdx = Number(ctx.turnIndex ?? ctx.turn_index);
    const turnIndex = Number.isInteger(rawIdx) && rawIdx > 0 ? rawIdx : 1;
    const scopeKey = (chatId || PENDING_CHAT_KEY) + "#" + String(turnIndex);
    if (chatId && !this._inflightByKey.has(scopeKey)) {
      const pendingKey = PENDING_CHAT_KEY + "#" + String(turnIndex);
      if (this._inflightByKey.has(pendingKey)) {
        const promoted = this._inflightByKey.get(pendingKey);
        this._inflightByKey.delete(pendingKey);
        promoted.chat_id = chatId;
        this._inflightByKey.set(scopeKey, promoted);
      }
    }
    return { chatId, turnIndex, scopeKey };
  }

  /** Starts or updates the staged_at_ms phase for an outbound turn. */
  markStaged(ctx = {}) {
    const { chatId, turnIndex, scopeKey } = this._resolveKeyParts(ctx);
    const nowMs = this._now(ctx.atMs ?? ctx.staged_at_ms);
    const prev = this._inflightByKey.get(scopeKey);
    const rec = prev && !prev.sent_at_ms && ctx.reset !== true
      ? prev
      : {
          chat_id: chatId || null,
          turn_index: turnIndex,
          staged_at_ms: nowMs,
          sent_at_ms: null,
          first_chunk_at_ms: null,
          completed_at_ms: null,
          fallback_model: "",
          fallback_gear: "",
        };
    if (!rec.staged_at_ms) rec.staged_at_ms = nowMs;
    if (ctx.model) rec.fallback_model = String(ctx.model);
    if (ctx.gear) rec.fallback_gear = String(ctx.gear);
    this._inflightByKey.set(scopeKey, rec);
    return { ...rec };
  }

  /** Records monotonic sent_at_ms (>= staged_at_ms) when prompt submission succeeds. */
  markSent(ctx = {}) {
    const { chatId, turnIndex, scopeKey } = this._resolveKeyParts(ctx);
    const nowMs = this._now(ctx.atMs ?? ctx.sent_at_ms);
    let rec = this._inflightByKey.get(scopeKey);
    if (!rec) {
      rec = {
        chat_id: chatId || null,
        turn_index: turnIndex,
        staged_at_ms: nowMs,
        sent_at_ms: nowMs,
        first_chunk_at_ms: null,
        completed_at_ms: null,
        fallback_model: "",
        fallback_gear: "",
      };
      this._inflightByKey.set(scopeKey, rec);
    }
    rec.chat_id = chatId || rec.chat_id || null;
    rec.staged_at_ms = Math.min(rec.staged_at_ms || nowMs, nowMs);
    rec.sent_at_ms = Math.max(rec.staged_at_ms, nowMs);
    if (ctx.model) rec.fallback_model = String(ctx.model);
    if (ctx.gear) rec.fallback_gear = String(ctx.gear);
    return { ...rec };
  }

  /** Records monotonic first_chunk_at_ms (>= sent_at_ms) on initial stream delta. */
  markFirstChunk(ctx = {}) {
    const { chatId, turnIndex, scopeKey } = this._resolveKeyParts(ctx);
    const nowMs = this._now(ctx.atMs ?? ctx.first_chunk_at_ms);
    let rec = this._inflightByKey.get(scopeKey);
    if (!rec) {
      rec = {
        chat_id: chatId || null,
        turn_index: turnIndex,
        staged_at_ms: nowMs,
        sent_at_ms: nowMs,
        first_chunk_at_ms: nowMs,
        completed_at_ms: null,
        fallback_model: "",
        fallback_gear: "",
      };
      this._inflightByKey.set(scopeKey, rec);
      return { ...rec };
    }
    rec.chat_id = chatId || rec.chat_id || null;
    if (!rec.sent_at_ms) rec.sent_at_ms = Math.max(rec.staged_at_ms || nowMs, nowMs);
    if (!rec.first_chunk_at_ms) rec.first_chunk_at_ms = Math.max(rec.sent_at_ms, nowMs);
    return { ...rec };
  }

  /** Finalizes completed_at_ms, scrapes live picker model/gear, and caches by chat/turn. */
  settleTurn(ctx = {}) {
    const { chatId, turnIndex, scopeKey } = this._resolveKeyParts(ctx);
    const existing = this._settledByKey.get(scopeKey) || (chatId ? this._settledByKey.get(PENDING_CHAT_KEY + "#" + String(turnIndex)) : null);
    const inflight = this._inflightByKey.get(scopeKey);
    if (existing && !inflight && ctx.overwrite !== true) {
      const scrapedUpd = this.scrapeLivePicker({
        doc: ctx.doc,
        fallbackModel: ctx.fallbackModel || existing.model_slug || "",
        fallbackGear: ctx.fallbackGear || existing.gear || "",
      });
      const merged = {
        ...existing,
        chat_id: chatId || existing.chat_id || null,
        model_slug: existing.model_slug || scrapedUpd.model_slug || null,
        model_label: existing.model_label || scrapedUpd.model_label || null,
        gear: existing.gear || scrapedUpd.gear || null,
        prompt_gear: existing.gear || scrapedUpd.gear || null,
      };
      this._storeSettled(scopeKey, chatId, turnIndex, merged);
      return { ...merged };
    }
    const nowMs = this._now(ctx.atMs ?? ctx.completed_at_ms);
    const stagedMs = inflight?.staged_at_ms ? Math.min(inflight.staged_at_ms, nowMs) : nowMs;
    const sentMs = inflight?.sent_at_ms ? Math.max(stagedMs, Math.min(inflight.sent_at_ms, nowMs)) : stagedMs;
    const firstMs = inflight?.first_chunk_at_ms
      ? Math.max(sentMs, Math.min(inflight.first_chunk_at_ms, nowMs))
      : sentMs;
    const completedMs = Math.max(firstMs, nowMs);
    const scraped = this.scrapeLivePicker({
      doc: ctx.doc,
      fallbackModel: ctx.fallbackModel || inflight?.fallback_model || "",
      fallbackGear: ctx.fallbackGear || inflight?.fallback_gear || "",
    });
    const record = {
      chat_id: chatId || inflight?.chat_id || null,
      turn_index: turnIndex,
      staged_at_ms: stagedMs,
      sent_at_ms: sentMs,
      first_chunk_at_ms: firstMs,
      completed_at_ms: completedMs,
      ttft_ms: firstMs - sentMs,
      stream_ms: completedMs - firstMs,
      turn_wall_ms: completedMs - stagedMs,
      model_slug: scraped.model_slug,
      model_label: scraped.model_label,
      gear: scraped.gear,
      prompt_gear: scraped.gear,
      model_source: scraped.model_source,
    };
    this._inflightByKey.delete(scopeKey);
    this._storeSettled(scopeKey, chatId, turnIndex, record);
    return { ...record };
  }

  _storeSettled(scopeKey, chatId, turnIndex, record) {
    if (chatId) this._settledByKey.delete(PENDING_CHAT_KEY + "#" + String(turnIndex));
    if (this._settledByKey.has(scopeKey)) this._settledByKey.delete(scopeKey);
    this._settledByKey.set(scopeKey, record);
    while (this._settledByKey.size > this.maxCachedTurns) {
      const oldestKey = this._settledByKey.keys().next().value;
      this._settledByKey.delete(oldestKey);
    }
  }

  /** Retrieves cached settled turn telemetry for (chatId, turnIndex) or null when absent. */
  getTurnTelemetry(chatId = "", turnIndex = 1) {
    const cleanId =
      TurnTelemetryTracker.extractChatId(chatId) || String(chatId || "").trim().toLowerCase();
    const idx = Number.isInteger(Number(turnIndex)) && Number(turnIndex) > 0 ? Number(turnIndex) : 1;
    const direct = cleanId ? this._settledByKey.get(cleanId + "#" + String(idx)) : null;
    if (direct) return { ...direct };
    const pending = this._settledByKey.get(PENDING_CHAT_KEY + "#" + String(idx));
    if (pending) {
      return cleanId ? { ...pending, chat_id: cleanId } : { ...pending };
    }
    return null;
  }
}
