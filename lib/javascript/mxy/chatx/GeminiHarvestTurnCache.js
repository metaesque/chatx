/** In-memory per-chat settled turn cache and prepend-spinner filter. */

import { TurnAndThoughtInspector } from "./TurnAndThoughtInspector.js";
import { GeminiPageStateMonitor } from "../core/chromex/GeminiPageStateMonitor.js";

const SCROLLER_REJECT_ANC_SEL = "mat-sidenav, gem-sidenav-list, #wmc-gemx-root";
const LOAD_SPINNER_SEL = 'mat-progress-spinner, mat-spinner, [role="progressbar"]';
const TURN_OR_SPINNER_SEL =
  'user-query, model-response, mat-progress-spinner, mat-spinner, [role="progressbar"]';
const INNER_REJECT_TAGS = new Set([
  "PRE",
  "CODE",
  "CODE-BLOCK",
  "USER-QUERY",
  "MODEL-RESPONSE",
  "MESSAGE-CONTENT",
  "MESSAGE-ACTIONS",
  "MODEL-THOUGHTS",
  "THOUGHT-VIEW",
  "AUDIO",
  "VIDEO",
  "IFRAME",
  "AUDIO-PREVIEW",
  "MEDIA-PREVIEW",
  "XAP-AUDIO-PREVIEW",
  "XAP-MEDIA-UPLOAD-PREVIEW",
  "UPLOADER-FILE-PREVIEW",
  "XAP-FILE-UPLOAD-PREVIEW",
  "INPUT-CONTAINER",
  "RICH-TEXTAREA",
  "MAT-SIDENAV",
  "GEM-SIDENAV-LIST",
]);
const INNER_CLASS_OR_TESTID_RE =
  /(?:user-query|model-response|thought|thinking|media|audio|video|player|input-area)/i;

const LAZY_PREPEND_PAIR_THRESHOLD = 8;

/** Caches settled immutable turns 1..N-1 per chatId and filters spinners. */
export class GeminiHarvestTurnCache {
  static DEFAULT_MAX_CHATS = 24;

  /** Initialize per-chat turn cache storage and bounded LRU capacity. */
  constructor(opts = {}) {
    const cap = Number(opts.maxChats);
    this.maxChats = Number.isFinite(cap) && cap >= 1 ? Math.trunc(cap) : GeminiHarvestTurnCache.DEFAULT_MAX_CHATS;
    this._byChat = new Map();
    this._userNodeMemo = new WeakMap();
    this._respNodeMemo = new WeakMap();
  }

  /** Normalize a Gemini chatId slug to lowercase trimmed form. */
  static normalizeChatId(chatId = "") {
    return String(chatId || "").trim().toLowerCase();
  }

  static _fnv1aHex8(str = "", seed = 0x811c9dc5) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  /** Build a deterministic content-hash turn key when server IDs are absent. */
  static buildContentTurnKey(promptText = "", responseText = "", occurrence = 1) {
    const pNorm = String(promptText || "").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
    const rNorm = String(responseText || "").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
    if (!pNorm && !rNorm) return "";
    const payload = `${pNorm.length}:${pNorm}\n||\n${rNorm.length}:${rNorm}`;
    const base = `ch:${GeminiHarvestTurnCache._fnv1aHex8(payload, 0x811c9dc5)}${GeminiHarvestTurnCache._fnv1aHex8(payload, 0x9e3779b9)}`;
    const occ = Math.max(1, Math.trunc(Number(occurrence) || 1));
    return occ > 1 ? `${base}:${occ}` : base;
  }

  /** Disambiguate duplicate content-hash keys across an ordered key sequence. */
  static disambiguateContentKeys(rawKeys = [], priorCounts = null) {
    const counts = priorCounts instanceof Map ? priorCounts : new Map();
    return (Array.isArray(rawKeys) ? rawKeys : []).map((raw) => {
      const k = String(raw || "").trim();
      if (!k.startsWith("ch:") || /^ch:[0-9a-f]{16}:\d+$/i.test(k)) return k;
      const next = (counts.get(k) || 0) + 1;
      counts.set(k, next);
      return next > 1 ? `${k}:${next}` : k;
    });
  }

  static _baseContentKey(key = "") {
    const clean = String(key || "").trim();
    const m = clean.match(/^(ch:[0-9a-f]{16}):\d+$/i);
    return m ? m[1].toLowerCase() : clean;
  }

  static _createWalkState(prefixEntries = []) {
    const historyKeys = [];
    const occurrenceCounts = new Map();
    for (const item of Array.isArray(prefixEntries) ? prefixEntries : []) {
      const key = String(item?.key || "").trim();
      if (!key) continue;
      historyKeys.push(key);
      if (key.startsWith("ch:")) {
        const base = GeminiHarvestTurnCache._baseContentKey(key);
        occurrenceCounts.set(base, (occurrenceCounts.get(base) || 0) + 1);
      }
    }
    return { historyKeys, occurrenceCounts };
  }

  /** Align visible viewport base keys against walk history across remounts. */
  static resolveViewportTurnKeys(rawKeys = [], walkState = null) {
    const state = walkState || GeminiHarvestTurnCache._createWalkState();
    const history = state.historyKeys;
    const counts = state.occurrenceCounts;
    const list = Array.isArray(rawKeys) ? rawKeys.map((k) => String(k || "").trim()) : [];
    if (list.length === 0) return [];
    const baseOf = (k) => (k.startsWith("ch:") ? GeminiHarvestTurnCache._baseContentKey(k) : k);
    const histBases = history.map(baseOf);
    const curBases = list.map(baseOf);
    const assignNext = (raw) => {
      if (!raw) return "";
      if (!raw.startsWith("ch:")) {
        if (!history.includes(raw)) history.push(raw);
        return raw;
      }
      const base = baseOf(raw);
      const next = (counts.get(base) || 0) + 1;
      counts.set(base, next);
      const resolved = next > 1 ? `${base}:${next}` : base;
      history.push(resolved);
      return resolved;
    };
    for (let s = histBases.length - curBases.length; s >= 0; s--) {
      let match = true;
      for (let j = 0; j < curBases.length; j++) {
        if (!curBases[j] || histBases[s + j] !== curBases[j]) { match = false; break; }
      }
      if (match) return history.slice(s, s + curBases.length);
    }
    let overlap = 0;
    for (let ov = Math.min(histBases.length, curBases.length); ov >= 1; ov--) {
      let ok = true;
      for (let j = 0; j < ov; j++) {
        if (!curBases[j] || histBases[histBases.length - ov + j] !== curBases[j]) { ok = false; break; }
      }
      if (ok) { overlap = ov; break; }
    }
    const reused = overlap > 0 ? history.slice(histBases.length - overlap) : [];
    const added = [];
    for (let j = overlap; j < list.length; j++) added.push(assignNext(list[j]));
    return [...reused, ...added];
  }

  /** Return a defensive deep clone of a harvested turn payload. */
  static cloneTurnRecord(turn) {
    if (!turn || typeof turn !== "object") return null;
    return {
        ...turn, attachments: Array.isArray(turn.attachments)
        ? turn.attachments.map((a) => ({ ...a })) : [],
        step_headings: Array.isArray(turn.step_headings) ? turn.step_headings.slice() : []
    };
  }

  static _isTurnBoundaryNode(el) {
    const tag = String(el?.tagName || "").toUpperCase();
    return tag === "USER-QUERY" || tag === "MODEL-RESPONSE";
  }

  static _isSpinnerNode(el) {
    if (!el) return false;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "MAT-PROGRESS-SPINNER" || tag === "MAT-SPINNER") return true;
    return String(el.getAttribute?.("role") || "").toLowerCase() === "progressbar";
  }

  static _isVisibleSpinner(sp) {
    if (!sp || sp.hidden === true) return false;
    if (sp.getAttribute?.("hidden") !== null && sp.getAttribute?.("hidden") !== undefined) return false;
    if (String(sp.getAttribute?.("aria-hidden") || "").toLowerCase() === "true") return false;
    if (sp.style?.display === "none" || sp.style?.visibility === "hidden") return false;
    return true;
  }

  static _isInsideInnerSubtree(sp, scroller) {
    for (let cur = sp; cur && cur !== scroller; cur = cur.parentElement || cur.parentNode || null) {
      if (cur.id === "wmc-gemx-root") return true;
      if (cur.getAttribute?.("data-gemx-injected") !== null && cur.getAttribute?.("data-gemx-injected") !== undefined) {
        return true;
      }
      const tag = String(cur.tagName || "").toUpperCase();
      if (INNER_REJECT_TAGS.has(tag)) return true;
      const cls = `${cur.className || ""} ${cur.getAttribute?.("class") || ""} ${cur.getAttribute?.("data-test-id") || ""}`;
      if (INNER_CLASS_OR_TESTID_RE.test(cls)) return true;
    }
    return false;
  }

  /** Return true only for top-level conversation-prepend load spinners. */
  static hasTopLevelPrependSpinner(scroller) {
    if (!scroller || typeof scroller.querySelectorAll !== "function") return false;
    if (scroller.querySelectorAll(LOAD_SPINNER_SEL).length === 0) return false;
    const ordered = Array.from(scroller.querySelectorAll(TURN_OR_SPINNER_SEL));
    const firstTurnIdx = ordered.findIndex((el) => GeminiHarvestTurnCache._isTurnBoundaryNode(el));
    for (let idx = 0; idx < ordered.length; idx++) {
      const el = ordered[idx];
      if (!GeminiHarvestTurnCache._isSpinnerNode(el)) continue;
      if (!GeminiHarvestTurnCache._isVisibleSpinner(el)) continue;
      if (GeminiHarvestTurnCache._isInsideInnerSubtree(el, scroller)) continue;
      if (firstTurnIdx !== -1 && idx > firstTurnIdx) continue;
      return true;
    }
    return false;
  }

  /** Measure top-level mounted turn count and leading turn signature. */
  static measureTopTurnState(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") return { count: 0, firstSig: "" };
    const nodes = TurnAndThoughtInspector.filterTopLevelElements(
      doc.querySelectorAll("user-query, model-response")
    ).filter((n) => !n.closest?.(SCROLLER_REJECT_ANC_SEL));
    const first = nodes[0] || null;
    if (!first) return { count: 0, firstSig: "" };
    const msgId = GeminiPageStateMonitor.extractNodeMessageId(first) || "";
    const head = String(first.textContent || "").replace(/\s+/g, " ").trim().slice(0, 64);
    return { count: nodes.length, firstSig: `${msgId}|${head}` };
  }

  /** Dispatch a synthetic scroll event on scroller safely. */
  static dispatchScrollEvent(scroller, win = globalThis.window) {
    if (!scroller || typeof scroller.dispatchEvent !== "function") return;
    try {
      const Ev = win?.Event || globalThis.Event;
      const evObj = typeof Ev === "function" ? new Ev("scroll", { bubbles: true }) : { type: "scroll", bubbles: true };
      scroller.dispatchEvent(evObj);
    } catch (_) {}
  }

  /** Scroll scroller to Turn 1 awaiting top-level prepend stability. */
  static async scrollToTopUntilStable(scroller, opts = {}) {
    if (!scroller) return { reachedTop: true, passes: 0, prependedCount: 0 };
    const isCancelled = typeof opts.isCancelled === "function" ? opts.isCancelled : () => false;
    const sleepFn = typeof opts.sleepFn === "function" ? opts.sleepFn : () => Promise.resolve();
    const prependWaitMs = Math.max(0, Number(opts.prependWaitMs) || 0);
    const initState = GeminiHarvestTurnCache.measureTopTurnState(opts.doc);
    let stableCount = 0;
    let lastCount = initState.count;
    let passes = 0;
    for (let pass = 0; pass < 60 && !isCancelled(); pass++) {
      passes = pass + 1;
      opts.onProgress?.({ current: 0, total: 0, phase: "scroll_top", statusText: "Scrolling to Turn 1..." });
      const prevHeight = Number(scroller.scrollHeight) || 0;
      const clientH = Number(scroller.clientHeight) || 0;
      const { count: prevCount, firstSig } = GeminiHarvestTurnCache.measureTopTurnState(opts.doc);
      const curBefore = Number(scroller.scrollTop) || 0;
      const nudgeTop = curBefore > 160 ? 80 : (pass === 0 || stableCount === 1) && prevHeight > clientH + 4 ? Math.min(80, Math.max(24, prevHeight - clientH)) : 0;
      if (nudgeTop > 0) {
        scroller.scrollTo?.({ top: nudgeTop, behavior: "instant" });
        scroller.scrollTop = nudgeTop;
        GeminiHarvestTurnCache.dispatchScrollEvent(scroller, opts.win);
      }
      scroller.scrollTo?.({ top: 0, behavior: "instant" });
      scroller.scrollTop = 0;
      GeminiHarvestTurnCache.dispatchScrollEvent(scroller, opts.win);
      if (prependWaitMs > 0) await sleepFn(prependWaitMs);
      else await Promise.resolve();
      const pollMs = Math.max(20, Math.min(100, prependWaitMs || 50));
      let sawSpinner = false;
      for (let waited = 0; waited < 2500 && !isCancelled() && GeminiHarvestTurnCache.hasTopLevelPrependSpinner(scroller); waited += pollMs) {
        sawSpinner = true;
        await sleepFn(pollMs);
      }
      if (sawSpinner && !isCancelled() && prependWaitMs > 0) await sleepFn(Math.min(200, prependWaitMs));
      if (isCancelled()) break;
      const curTop = Number(scroller.scrollTop) || 0;
      const curHeight = Number(scroller.scrollHeight) || 0;
      const { count: curCount, firstSig: nextSig } = GeminiHarvestTurnCache.measureTopTurnState(opts.doc);
      lastCount = curCount;
      if (sawSpinner || curHeight !== prevHeight || curCount !== prevCount || nextSig !== firstSig || curTop > 4) {
        stableCount = 0;
        continue;
      }
      if (curTop <= 2 && ++stableCount >= 3) break;
      if (curTop > 2) stableCount = 0;
    }
    return {
        reachedTop: Boolean(!isCancelled() && (Number(scroller.scrollTop) || 0) <= 2), passes,
        prependedCount: Math.max(0, lastCount - initState.count)
    };
  }

  static _hasCollapsedPromptToggle(userEl) {
    if (!userEl || typeof userEl.querySelectorAll !== "function") return false;
    for (const btn of Array.from(userEl.querySelectorAll("button, [role='button']"))) {
      const exp = String(btn.getAttribute?.("aria-expanded") || "").toLowerCase();
      const lbl = `${btn.getAttribute?.("aria-label") || ""} ${btn.textContent || ""}`.trim();
      if (exp === "false" && /\b(?:expand|more)\b/i.test(lbl)) return true;
    }
    return false;
  }

  static _domStamp(el) {
    if (!el || typeof el !== "object") return null;
    const kids = el.children || [];
    const n = kids.length;
    const c0 = kids[0] || null;
    const cLast = n > 0 ? kids[n - 1] : null;
    const own = typeof el._ownText === "string" ? el._ownText.length : -1;
    const c0Own = c0 && typeof c0._ownText === "string" ? c0._ownText.length : -1;
    return { n, c0, cLast, own, c0Own };
  }

  static _sameDomStamp(a, b) {
    return Boolean(
      a && b && a.n === b.n && a.c0 === b.c0 && a.cLast === b.cLast && a.own === b.own && a.c0Own === b.c0Own
    );
  }

  static _containsElement(container, node) {
    if (!container || !node) return false;
    if (typeof container.contains === "function") {
      try { return Boolean(container.contains(node)); } catch (_) {}
    }
    for (let cur = node; cur; cur = cur.parentElement || cur.parentNode || null) {
      if (cur === container) return true;
    }
    return false;
  }

  static _hasTransformOffsetAncestor(node, scroller) {
    for (let cur = node; cur && cur !== scroller; cur = cur.parentElement || cur.parentNode || null) {
      const tf = String(cur.style?.transform || "").trim();
      if (tf && tf !== "none" && /(?:translate|matrix)/i.test(tf) && !/translate(?:3d|Y)?\(\s*0(?:px)?(?:\s*,\s*0(?:px)?)*\s*\)/i.test(tf)) {
        return true;
      }
    }
    return false;
  }

  static _measureNodeOffsetsInScroller(node, scroller) {
    if (!node || typeof node !== "object") return null;
    if (typeof node.getBoundingClientRect === "function" && typeof scroller?.getBoundingClientRect === "function") {
      try {
        const nr = node.getBoundingClientRect();
        const sr = scroller.getBoundingClientRect();
        if (nr && sr && Number.isFinite(nr.top) && Number.isFinite(sr.top) && (nr.height > 0 || nr.bottom > nr.top || nr.top !== sr.top)) {
          const top = nr.top - sr.top + Math.max(0, Number(scroller.scrollTop) || 0);
          const height = Number.isFinite(nr.height) ? nr.height : Math.max(0, (Number(nr.bottom) || nr.top) - nr.top);
          return { top, bottom: top + Math.max(0, height) };
        }
      } catch (_) {}
    }
    if (typeof node.offsetTop === "number" && Number.isFinite(node.offsetTop)) {
      let top = node.offsetTop;
      let cur = node.offsetParent || null;
      while (cur && cur !== scroller && GeminiHarvestTurnCache._containsElement(scroller, cur)) {
        if (typeof cur.offsetTop === "number" && Number.isFinite(cur.offsetTop)) top += cur.offsetTop;
        cur = cur.offsetParent || null;
      }
      if (cur !== scroller && typeof scroller?.offsetTop === "number" && Number.isFinite(scroller.offsetTop)) {
        if (!node.offsetParent || node.offsetParent === scroller.offsetParent) top -= scroller.offsetTop;
      }
      const rawH = Number(node.offsetHeight ?? node.clientHeight);
      return { top, bottom: top + (Number.isFinite(rawH) && rawH > 0 ? rawH : 0) };
    }
    return null;
  }

  static _inspectMountedHistoryBounds(scroller, firstStartEl, lastEndEl, opts = {}) {
    if (!firstStartEl || GeminiHarvestTurnCache.hasTopLevelPrependSpinner(scroller)) {
      return { turn1Mounted: false, allTurnsMounted: false, firstOffsets: null, lastOffsets: null };
    }
    if (!scroller) return { turn1Mounted: true, allTurnsMounted: true, firstOffsets: null, lastOffsets: null };
    const sTop = Math.max(0, Number(scroller.scrollTop) || 0);
    const clientH = Math.max(0, Number(scroller.clientHeight) || 0);
    const scrollH = Math.max(0, Number(scroller.scrollHeight) || 0);
    if (clientH > 0 && scrollH > 0 && scrollH <= clientH + 4 && sTop <= 2) {
      return { turn1Mounted: true, allTurnsMounted: true, firstOffsets: null, lastOffsets: null };
    }
    const firstOffsets = GeminiHarvestTurnCache._measureNodeOffsetsInScroller(firstStartEl, scroller);
    const lastOffsets = GeminiHarvestTurnCache._measureNodeOffsetsInScroller(lastEndEl || firstStartEl, scroller);
    const noTf = !GeminiHarvestTurnCache._hasTransformOffsetAncestor(firstStartEl, scroller);
    const geomTurn1 = Boolean(noTf && firstOffsets && firstOffsets.top >= -16 && firstOffsets.top <= 160);
    const attrTurn1 = firstStartEl.getAttribute?.("data-turn-index") === "1" || firstStartEl.getAttribute?.("data-turn-number") === "1";
    const expKey = String(opts.expectedFirstKey || "").trim();
    const visKey = String(opts.firstVisibleKey || "").trim();
    const cachedTurn1 = Boolean(expKey && visKey && GeminiHarvestTurnCache._matchesTurnKey(visKey, expKey));
    const kvPadTurn1 = Boolean(
      opts.firstPromptText && /\[WMC-KV-PAD\b/i.test(opts.firstPromptText) && !/\banchor_turn=(?:[2-9]|\d{2,})\b/i.test(opts.firstPromptText)
    );
    const pairCount = Math.max(0, Number(opts.mountedPairCount) || 0);
    const shortFastPath = Boolean(pairCount > 0 && pairCount < LAZY_PREPEND_PAIR_THRESHOLD && (sTop <= 2 || geomTurn1));
    const turn1Mounted = Boolean(opts.verifiedFromTop === true || attrTurn1 || cachedTurn1 || kvPadTurn1 || shortFastPath);
    if (!turn1Mounted) return { turn1Mounted: false, allTurnsMounted: false, firstOffsets, lastOffsets };
    const bottomTol = Math.max(160, Math.floor((clientH || 600) * 0.25));
    const geomBottom = Boolean(lastOffsets && lastOffsets.bottom > 0 && scrollH > 0 && lastOffsets.bottom >= scrollH - bottomTol);
    const atBottom = Boolean(
      clientH > 0 && scrollH > 0 && sTop + clientH >= scrollH - 8 && (!lastOffsets || lastOffsets.bottom <= 0 || lastOffsets.bottom >= scrollH - Math.max(220, bottomTol))
    );
    return { turn1Mounted: true, allTurnsMounted: Boolean(scrollH <= 0 || geomBottom || atBottom), firstOffsets, lastOffsets };
  }

  static _inspectVisiblePairsBounds(scroller, pairs, memoizeFn, expectedFirstKey = "") {
    const count = Number(pairs?.count) || 0;
    if (count === 0) return { turn1Mounted: false, allTurnsMounted: false };
    const u0 = pairs.userEls?.[0] || null, r0 = pairs.respEls?.[0] || null;
    const lastEnd = pairs.respEls?.[count - 1] || pairs.userEls?.[count - 1] || u0 || r0;
    const canPeek0 = Boolean(expectedFirstKey || (u0 && !GeminiHarvestTurnCache._hasCollapsedPromptToggle(u0)));
    const m0 = canPeek0 && typeof memoizeFn === "function" ? memoizeFn(u0, r0) : null;
    return GeminiHarvestTurnCache._inspectMountedHistoryBounds(scroller, u0 || r0, lastEnd, {
      expectedFirstKey, firstVisibleKey: m0?.baseKey || "", firstPromptText: m0?.promptMarkdown || "", mountedPairCount: count,
    });
  }

  static _computeNextVirtualScrollTop(scroller, lastStartEl, lastEndEl, currentTop, clientH, maxTop, lastTurnSettled = false) {
    const fallbackStep = Math.max(480, Math.floor(clientH * 0.9));
    const startBox = GeminiHarvestTurnCache._measureNodeOffsetsInScroller(lastStartEl, scroller);
    const endBox = lastEndEl && lastEndEl !== lastStartEl ? GeminiHarvestTurnCache._measureNodeOffsetsInScroller(lastEndEl, scroller) : startBox;
    if (startBox && Number.isFinite(startBox.top) && startBox.top > currentTop + 16) {
      return Math.min(maxTop, Math.floor(startBox.top));
    }
    const endEdge = endBox ? Math.max(Number(endBox.bottom) || 0, Number(endBox.top) || 0) : 0;
    if (lastTurnSettled && endEdge > currentTop + 32) {
      const overlapKeep = Math.min(80, Math.max(24, Math.floor(clientH * 0.12)));
      const candidate = Math.floor(endEdge - overlapKeep);
      if (candidate > currentTop + 16) return Math.min(maxTop, candidate);
    }
    if (endEdge > currentTop + fallbackStep) return Math.min(maxTop, Math.floor(endEdge));
    return Math.min(maxTop, currentTop + fallbackStep);
  }

  static _mergeMemoizedTurn(collectedMap, key, memo, thought, wantDeep = false) {
    let payload = memo.getTurnPayload(wantDeep);
    if (!payload) {
      if (memo.respMemo && memo.settled && thought) memo.respMemo[wantDeep ? "thoughtDeep" : "thoughtFast"] = thought;
      payload = {
        prompt_markdown: memo.promptMarkdown, prompt_gear: memo.promptGear, attachments: memo.attachments,
        thinking_markdown: thought?.thinking_markdown || null, thought_duration_sec: thought?.thought_duration_sec ?? null,
        step_headings: thought?.step_headings || [], response_markdown: memo.responseMarkdown, capture_source: "gemx_harvest",
      };
      if (memo.settled) memo.setTurnPayload(wantDeep, payload);
    }
    const prev = collectedMap.get(key);
    if (!prev || payload.prompt_markdown.length >= prev.prompt_markdown.length || payload.response_markdown.length >= prev.response_markdown.length) {
      collectedMap.set(key, {
        ...payload,
        prompt_markdown: prev && prev.prompt_markdown.length > payload.prompt_markdown.length ? prev.prompt_markdown : payload.prompt_markdown,
        attachments: payload.attachments.length > 0 ? payload.attachments : prev?.attachments || [],
        thinking_markdown: payload.thinking_markdown || prev?.thinking_markdown || null,
        thought_duration_sec: payload.thought_duration_sec ?? prev?.thought_duration_sec ?? null,
        step_headings: payload.step_headings.length > 0 ? payload.step_headings : prev?.step_headings || [],
        response_markdown: prev && prev.response_markdown.length > payload.response_markdown.length ? prev.response_markdown : payload.response_markdown,
      });
    }
    return payload;
  }

  /** Memoize serialized turn fields and content keys in WeakMaps by DOM node. */
  memoizeMountedTurn(userEl, responseEl, opts = {}) {
    const uObj = userEl && typeof userEl === "object" ? userEl : null;
    const rObj = responseEl && typeof responseEl === "object" ? responseEl : null;
    const collapsed = GeminiHarvestTurnCache._hasCollapsedPromptToggle(uObj);
    const uStamp = GeminiHarvestTurnCache._domStamp(uObj);
    let uRec = uObj ? this._userNodeMemo.get(uObj) : null;
    const userHit = Boolean(uRec && !collapsed && !uRec.collapsed && GeminiHarvestTurnCache._sameDomStamp(uRec.stamp, uStamp));
    if (!userHit) {
      const promptMarkdown = uObj && typeof opts.serializePrompt === "function" ? opts.serializePrompt(uObj) : "";
      uRec = {
        msgId: uObj ? GeminiPageStateMonitor.extractNodeMessageId(uObj) || "" : "",
        promptMarkdown, promptGear: typeof opts.parseGear === "function" ? opts.parseGear(promptMarkdown) : "",
        attachments: opts.includeAttachments !== false && uObj && typeof opts.extractAttachments === "function" ? opts.extractAttachments(uObj) : null,
        collapsed, stamp: uStamp, soloKey: "",
      };
      if (uObj && !collapsed) this._userNodeMemo.set(uObj, uRec);
    } else if (opts.includeAttachments !== false && uRec.attachments === null && typeof opts.extractAttachments === "function") {
      uRec.attachments = opts.extractAttachments(uObj);
    }

    const rStamp = GeminiHarvestTurnCache._domStamp(rObj);
    let rRec = rObj ? this._respNodeMemo.get(rObj) : null;
    const respHit = Boolean(rRec && rRec.settled && GeminiHarvestTurnCache._sameDomStamp(rRec.stamp, rStamp));
    if (!respHit) {
      const actionBar = Boolean(rObj && (typeof opts.hasActionBar === "function" ? opts.hasActionBar(rObj) : TurnAndThoughtInspector.hasBottomActionBar(rObj)));
      const responseMarkdown = rObj && typeof opts.serializeResponse === "function" ? opts.serializeResponse(rObj) : "";
      const settled = Boolean(actionBar || (opts.allowUnsettledCache === true && responseMarkdown.length > 0));
      rRec = {
        msgId: rObj ? GeminiPageStateMonitor.extractNodeMessageId(rObj) || "" : "",
        responseMarkdown, actionBar, settled, stamp: rStamp,
        keyByUser: new WeakMap(), turnByUser: new WeakMap(), soloKey: "", thoughtFast: null, thoughtDeep: null,
      };
      if (rObj && settled) this._respNodeMemo.set(rObj, rRec);
    }

    const msgId = uRec.msgId || rRec.msgId || "";
    let baseKey = msgId ? `msg:${msgId}` : "", keyHit = Boolean(msgId && (userHit || respHit));
    if (!msgId) {
      if (uObj && rObj && !uRec.collapsed && rRec.settled) {
        const hit = rRec.keyByUser.get(uObj);
        if (hit) { baseKey = hit; keyHit = true; }
        else { baseKey = GeminiHarvestTurnCache.buildContentTurnKey(uRec.promptMarkdown, rRec.responseMarkdown); if (baseKey) rRec.keyByUser.set(uObj, baseKey); }
      } else if (!rObj && uObj && !uRec.collapsed && uRec.soloKey) { baseKey = uRec.soloKey; keyHit = true; }
      else if (!uObj && rObj && rRec.settled && rRec.soloKey) { baseKey = rRec.soloKey; keyHit = true; }
      else {
        baseKey = GeminiHarvestTurnCache.buildContentTurnKey(uRec.promptMarkdown, rRec.responseMarkdown);
        if (!rObj && uObj && !uRec.collapsed) uRec.soloKey = baseKey;
        if (!uObj && rObj && rRec.settled) rRec.soloKey = baseKey;
      }
    }
    const pairOwner = uObj || rObj;
    return {
      promptMarkdown: uRec.promptMarkdown, promptGear: uRec.promptGear, attachments: uRec.attachments || [],
      responseMarkdown: rRec.responseMarkdown, actionBar: rRec.actionBar, settled: Boolean(!uRec.collapsed && rRec.settled),
      baseKey, userHit, respHit, keyHit, respMemo: rRec,
      getTurnPayload: (deep = false) => {
        if (!pairOwner || !rRec.settled || uRec.collapsed) return null;
        const slot = rRec.turnByUser.get(pairOwner);
        const hit = deep ? slot?.deep : (slot?.fast || slot?.deep);
        return hit ? GeminiHarvestTurnCache.cloneTurnRecord(hit) : null;
      },
      setTurnPayload: (deep = false, payload = null) => {
        if (!pairOwner || !payload || !rRec.settled || uRec.collapsed) return;
        const prev = rRec.turnByUser.get(pairOwner) || {};
        prev[deep ? "deep" : "fast"] = GeminiHarvestTurnCache.cloneTurnRecord(payload);
        rRec.turnByUser.set(pairOwner, prev);
      },
    };
  }

  /** Return true when chatId currently holds a cached harvest entry. */
  hasChat(chatId) {
    return this._byChat.has(GeminiHarvestTurnCache.normalizeChatId(chatId));
  }

  /** Return cloned cached prefix state for chatId, or null on miss. */
  getChatState(chatId) {
    const id = GeminiHarvestTurnCache.normalizeChatId(chatId);
    const rec = id ? this._byChat.get(id) : null;
    if (!rec) return null;
    this._byChat.delete(id);
    this._byChat.set(id, rec);
    return {
        chatId: id, firstTurnKey: rec.firstTurnKey, anchorKey: rec.anchorKey,
        includeThoughts: rec.includeThoughts, verifiedFromTop: rec.verifiedFromTop !== false,
        prefixEntries: rec.prefixEntries.map((e) => ({ key: e.key,
        turn: GeminiHarvestTurnCache.cloneTurnRecord(e.turn), }))
    };
  }

  /** Return cloned settled immutable prefix turns 1..N-1 for chatId. */
  getPrefixTurns(chatId) {
    const st = this.getChatState(chatId);
    return st ? st.prefixEntries.map((e) => e.turn) : [];
  }

  /** Cache contiguous settled immutable turns 1..N-1 for chatId. */
  storeHarvest(chatId, entries = [], opts = {}) {
    const id = GeminiHarvestTurnCache.normalizeChatId(chatId);
    if (!id || !Array.isArray(entries) || entries.length === 0) return 0;
    if (opts.verifiedFromTop === false) {
      this._byChat.delete(id);
      return 0;
    }
    const firstTurnKey = String(entries[0]?.key || "").trim();
    if (!firstTurnKey) return 0;
    const prefixLimit = Math.max(0, entries.length - 1);
    const prefixEntries = [];
    const seen = new Set();
    for (let i = 0; i < prefixLimit; i++) {
      const item = entries[i];
      const key = String(item?.key || "").trim();
      const hasBody = Boolean(item?.turn && (item.turn.prompt_markdown || item.turn.response_markdown));
      if (!key || seen.has(key) || item.settled === false || !hasBody) break;
      seen.add(key);
      prefixEntries.push({
        key,
        turn: GeminiHarvestTurnCache.cloneTurnRecord(item.turn),
      });
    }
    const anchorKey = prefixEntries.length > 0 ? prefixEntries[prefixEntries.length - 1].key : "";
    this._byChat.delete(id);
    this._byChat.set(id, {
      chatId: id,
      firstTurnKey,
      anchorKey,
      includeThoughts: Boolean(opts.includeThoughts),
      verifiedFromTop: true,
      prefixEntries,
    });
    while (this._byChat.size > this.maxChats) {
      const oldestKey = this._byChat.keys().next().value;
      if (!oldestKey) break;
      this._byChat.delete(oldestKey);
    }
    return prefixEntries.length;
  }

  /** Clear cached harvest state for one chatId or all cached chats. */
  clear(chatId = null) {
    if (chatId === null || chatId === undefined) {
      const n = this._byChat.size;
      this._byChat.clear();
      this._userNodeMemo = new WeakMap();
      this._respNodeMemo = new WeakMap();
      return n > 0;
    }
    return this._byChat.delete(GeminiHarvestTurnCache.normalizeChatId(chatId));
  }

  static _seedPrefixMaps(prefixEntries) {
    const collected = new Map();
    const settledKeys = new Set();
    for (const { key, turn } of prefixEntries) {
      collected.set(key, GeminiHarvestTurnCache.cloneTurnRecord(turn));
      settledKeys.add(key);
    }
    const walkState = GeminiHarvestTurnCache._createWalkState(prefixEntries);
    return { collected, settledKeys, occurrenceCounts: walkState.occurrenceCounts, walkState };
  }

  static _matchesTurnKey(visKey, targetKey) {
    return Boolean(
        visKey && targetKey && (visKey === targetKey || (targetKey.startsWith("ch:") &&
        GeminiHarvestTurnCache._baseContentKey(visKey) ===
        GeminiHarvestTurnCache._baseContentKey(targetKey)))
    );
  }

  static _buildEmptyWalkResult(scroller, skipScroll = false, verifiedFromTop = true) {
    const walkState = GeminiHarvestTurnCache._createWalkState();
    return {
      cacheHit: false, cachedCount: 0, anchorKey: "", verifiedFromTop: Boolean(verifiedFromTop),
      collected: new Map(), settledKeys: new Set(), occurrenceCounts: walkState.occurrenceCounts, walkState,
      startTop: scroller ? Math.max(0, Number(scroller.scrollTop) || 0) : 0, skipScroll: Boolean(skipScroll),
    };
  }

  async _seekCachedAnchor(chatId, entry, ctx, opts) {
    const { scroller, peekKeys, inspectBounds, hitResult, hasBeforeFirst, hasAnchor, hasAnyPrefix } = ctx;
    const isCancelled = typeof opts.isCancelled === "function" ? opts.isCancelled : () => false;
    const sleepFn = typeof opts.sleepFn === "function" ? opts.sleepFn : () => Promise.resolve();
    const resetToTop = async () => {
      this.clear(chatId);
      const topRes = await GeminiHarvestTurnCache.scrollToTopUntilStable(scroller, opts);
      return GeminiHarvestTurnCache._buildEmptyWalkResult(scroller, false, Boolean(topRes?.reachedTop));
    };
    const initBounds = inspectBounds(entry.firstTurnKey);
    let visKeys = peekKeys();
    if (hasBeforeFirst(visKeys)) return await resetToTop();
    if (hasAnchor(visKeys)) return hitResult(initBounds.turn1Mounted && initBounds.allTurnsMounted);
    if (scroller && hasAnyPrefix(visKeys)) {
      const maxTop = Math.max(0, (Number(scroller.scrollHeight) || 0) - Math.max(240, Number(scroller.clientHeight) || 600));
      scroller.scrollTo?.({ top: maxTop, behavior: "instant" }); scroller.scrollTop = maxTop;
      GeminiHarvestTurnCache.dispatchScrollEvent(scroller, opts.win);
      if ((Number(opts.stepDelayMs) || 0) > 0) await sleepFn(Number(opts.stepDelayMs));
      visKeys = peekKeys();
      if (!hasBeforeFirst(visKeys) && (hasAnchor(visKeys) || hasAnyPrefix(visKeys))) return hitResult(false);
    }
    if (!scroller) { this.clear(chatId); return GeminiHarvestTurnCache._buildEmptyWalkResult(scroller, false, true); }
    const stepDelay = Math.max(0, Number(opts.stepDelayMs) || 0);
    for (let pass = 0; pass < 60 && !isCancelled(); pass++) {
      const curTop = Math.max(0, Number(scroller.scrollTop) || 0);
      if (curTop <= 0) break;
      const nextTop = Math.max(0, curTop - Math.max(240, Math.floor(Math.max(240, Number(scroller.clientHeight) || 600) * 0.75)));
      scroller.scrollTo?.({ top: nextTop, behavior: "instant" }); scroller.scrollTop = nextTop;
      GeminiHarvestTurnCache.dispatchScrollEvent(scroller, opts.win);
      if (stepDelay > 0) await sleepFn(stepDelay);
      visKeys = peekKeys();
      if (hasBeforeFirst(visKeys)) return await resetToTop();
      if (hasAnchor(visKeys) || hasAnyPrefix(visKeys)) return hitResult(false);
    }
    const topRes = await GeminiHarvestTurnCache.scrollToTopUntilStable(scroller, opts);
    const topKeys = peekKeys();
    if (GeminiHarvestTurnCache._matchesTurnKey(topKeys[0], entry.firstTurnKey) && hasAnchor(topKeys)) return hitResult(false);
    this.clear(chatId);
    return GeminiHarvestTurnCache._buildEmptyWalkResult(scroller, false, Boolean(topRes?.reachedTop));
  }

  /** Seed cached prefix 1..N-1 and seek minimally to the tail boundary. */
  async prepareIncrementalWalk(chatId, opts = {}) {
    const scroller = opts.scroller || null;
    const peekKeys = typeof opts.peekVisibleKeys === "function" ? opts.peekVisibleKeys : () => [];
    const inspectBounds = (expFirstKey = "") => {
      if (typeof opts.inspectVisibleBounds === "function") return opts.inspectVisibleBounds(expFirstKey);
      if (!opts.doc || typeof opts.doc.querySelectorAll !== "function") return { turn1Mounted: false, allTurnsMounted: false };
      const nodes = TurnAndThoughtInspector.filterTopLevelElements(
        opts.doc.querySelectorAll("user-query, model-response")
      ).filter((n) => !n.closest?.(SCROLLER_REJECT_ANC_SEL));
      const uCount = nodes.filter((n) => String(n.tagName || "").toUpperCase() === "USER-QUERY").length;
      const rCount = nodes.filter((n) => String(n.tagName || "").toUpperCase() === "MODEL-RESPONSE").length;
      return GeminiHarvestTurnCache._inspectMountedHistoryBounds(scroller, nodes[0] || null, nodes[nodes.length - 1] || null, {
        expectedFirstKey: expFirstKey, mountedPairCount: Math.max(uCount, rCount),
      });
    };
    const rawEntry = this.getChatState(chatId);
    const validRaw = rawEntry && rawEntry.verifiedFromTop !== false ? rawEntry : null;
    if (rawEntry && rawEntry.verifiedFromTop === false) this.clear(chatId);
    const entry = !opts.forceFull ? validRaw : null;
    if (!entry || (opts.includeThoughts && !entry.includeThoughts)) {
      const bounds = inspectBounds(validRaw?.firstTurnKey || "");
      const topRes = !bounds.turn1Mounted ? await GeminiHarvestTurnCache.scrollToTopUntilStable(scroller, opts) : null;
      return GeminiHarvestTurnCache._buildEmptyWalkResult(scroller, bounds.turn1Mounted && bounds.allTurnsMounted, bounds.turn1Mounted || Boolean(topRes?.reachedTop));
    }
    const prefixList = entry.prefixEntries;
    const hasBeforeFirst = (keys) => keys.findIndex((k) => GeminiHarvestTurnCache._matchesTurnKey(k, entry.firstTurnKey)) > 0;
    if (prefixList.length === 0) {
      const bounds = inspectBounds(entry.firstTurnKey);
      const vis0 = peekKeys();
      const atTopReady = !hasBeforeFirst(vis0) && (bounds.turn1Mounted || (GeminiHarvestTurnCache._matchesTurnKey(vis0[0], entry.firstTurnKey) && (!scroller || (Number(scroller.scrollTop) || 0) <= 2) && !GeminiHarvestTurnCache.hasTopLevelPrependSpinner(scroller)));
      const topRes = !atTopReady ? await GeminiHarvestTurnCache.scrollToTopUntilStable(scroller, opts) : null;
      return GeminiHarvestTurnCache._buildEmptyWalkResult(scroller, bounds.turn1Mounted && bounds.allTurnsMounted, atTopReady || Boolean(topRes?.reachedTop));
    }
    const anchorKey = entry.anchorKey;
    const prefixSet = new Set(prefixList.map((e) => e.key));
    const prefixBaseSet = new Set(prefixList.map((e) => GeminiHarvestTurnCache._baseContentKey(e.key)));
    const hasAnchor = (keys) => keys.some((k) => GeminiHarvestTurnCache._matchesTurnKey(k, anchorKey));
    const hasAnyPrefix = (keys) => keys.some((k) => prefixSet.has(k) || (String(k || "").startsWith("ch:") && prefixBaseSet.has(GeminiHarvestTurnCache._baseContentKey(k))));
    const hitResult = (skipScroll = false) => ({
      cacheHit: true, cachedCount: prefixList.length, anchorKey, verifiedFromTop: true,
      ...GeminiHarvestTurnCache._seedPrefixMaps(prefixList),
      startTop: scroller ? Math.max(0, Number(scroller.scrollTop) || 0) : 0, skipScroll: Boolean(skipScroll),
    });
    return await this._seekCachedAnchor(chatId, entry, { scroller, peekKeys, inspectBounds, hitResult, hasBeforeFirst, hasAnchor, hasAnyPrefix }, opts);
  }
}
