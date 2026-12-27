/* Retroactive virtual-scroll Gemini conversation harvester and live turn observer (v1.12.4). */
import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { BlockDispositionTracker } from "./BlockDispositionTracker.js";
import { GeminiHarvestTurnCache } from "./GeminiHarvestTurnCache.js";
import { GemxConfig } from "./GemxConfig.js";
import { HarvestSettlementThinkingHelper } from "./HarvestSettlementThinkingHelper.js";
import { HarvestSinglePass } from "./HarvestSinglePass.js";
import { IdleTabDomPollGuard } from "./IdleTabDomPollGuard.js";
import { LiveTurnIndexTracker } from "./LiveTurnIndexTracker.js";
import { MarkdownTurnSanitizer } from "./MarkdownTurnSanitizer.js";
import { TurnAndThoughtInspector } from "./TurnAndThoughtInspector.js";
import { TurnTelemetryTracker } from "./TurnTelemetryTracker.js";
import { GeminiPageStateMonitor } from "../core/chromex/GeminiPageStateMonitor.js";
import { extractVerifiedAccountIdentity } from "../core/chromex/GeminiPickerAndIdentity.js";
import { WorkerTimer } from "../core/chromex/WorkerTimer.js";

const CHAT_PATH_ID_RE = /^(?:\/u\/\d+)?\/app\/([A-Za-z0-9_.-]{1,128})(?:\/|$)/;
const USER_TURN_SEL = 'user-query, .user-query-container, [data-test-id*="user-query" i]';
const THOUGHT_SEL = 'model-thoughts, thought-view, .model-thoughts, .thoughts-container, .thoughts-content, .thinking-process, .thought-panel, [data-test-id*="thought" i], [data-test-id*="thinking" i], [class*="thought-container" i], [class*="model-thought" i]';
const INLINE_THOUGHT_BTN_SEL = 'model-thoughts button, thought-view button, .model-thoughts button, .thoughts-container button, .thinking-process button, .thought-panel button, [data-test-id*="thought" i] button, [data-test-id*="thinking" i] button, button.thoughts-header, .thoughts-header[role="button"], model-thoughts summary, thought-view summary, details summary';
const SCROLLER_REJECT_ANC_SEL = "mat-sidenav, gem-sidenav-list, #wmc-gemx-root";
const FALLBACK_SCROLLER_SEL = 'infinite-scroller, chat-window-content, [data-test-id="chat-history-container"]';
const LOAD_SPINNER_SEL = 'mat-progress-spinner, mat-spinner, [role="progressbar"]';
const STRIP_RESPONSE_CHROME_SEL = '#wmc-gemx-root, [data-gemx-injected], model-thoughts, thought-view, .model-thoughts, .thoughts-container, .thoughts-content, .thinking-process, .thought-panel, [data-test-id*="thought" i], [data-test-id*="thinking" i], message-actions, mat-icon, .material-icons, .google-symbols, .cdk-visually-hidden, .visually-hidden, .sr-only, script, style';
const TITLE_NOISE_SEL = "mat-icon, .material-icons, .google-symbols, button, [role='button'], script, style, #wmc-gemx-root, [data-gemx-injected]";
const THOUGHT_CHROME_SEL = "#wmc-gemx-root, [data-gemx-injected], mat-icon, .material-icons, .google-symbols, script, style, .thoughts-header, summary";
const CODE_HEADER_SEL = ".code-block-decoration, .code-block-header, [data-test-id*='code-block-header' i]";
const LANG_NOISE_RE = /\b(?:copy(?:\s+code)?|copied|apply|run|download|wrap|collapse|expand)\b/gi;
const SIDEBAR_ICON_LIGATURES_RE = /\b(?:push_pin|keep|more_vert|more_horiz|chat_bubble(?:_outline)?|edit|delete|share)\b/gi;
const GENERIC_CHAT_TITLE_RE = /^(?:google\s+gemini|gemini|new\s+chat|recent|chats|pinned)$/i;
const GEMINI_SAID_HEADING_RE = /^(?:#{1,6}\s+)?gemini\s+said\s*:?[ \t]*(?:\n+|$)/i;
const YOU_SAID_HEADING_RE = /^(?:#{1,6}\s+)?you\s+said\s*:?[ \t]*(?:\n+|$)/i;
const INLINE_CITATION_BADGE_RE = /^[ \t]*[A-Za-z0-9_.-]+\.(?:md|txt|json|py|js)\+\s*\d+[ \t]*$/gm;
const FENCED_BLOCK_SPLIT_RE = /(^`{3,}[^\n]*\n[\s\S]*?\n`{3,}[ \t]*$)/gm;

/** Harvests full Gemini chats across virtual scroll and observes live/aborted turns. */
export class GeminiChatHarvester {
  static DEFAULT_ARCHIVE_SAVE_TIMEOUT_MS = GemxConfig.BRIDGE.ARCHIVE_CHAT_TIMEOUT_MS || 90000;

  /** Initialize harvester bindings, WorkerTimer sleep, turn cache, and live index tracker. */
  constructor(opts = {}) {
    Object.assign(this, { doc: opts.doc || globalThis.document || null, win: opts.win || globalThis.window || null, bridge: opts.bridge || null });
    this.turnCache = opts.turnCache || new GeminiHarvestTurnCache();
    this.liveIndexTracker = opts.liveIndexTracker || new LiveTurnIndexTracker();
    this.telemetryTracker = opts.telemetryTracker !== undefined ? opts.telemetryTracker : TurnTelemetryTracker.forContext({ doc: this.doc, win: this.win });
    this.sleepFn = typeof opts.sleepFn === "function" ? opts.sleepFn : (ms) => WorkerTimer.sleep(Math.max(0, Number(ms) || 0));
    this.onTurnSaving = typeof opts.onTurnSaving === "function" ? opts.onTurnSaving : null;
    this.onTurnArchived = typeof opts.onTurnArchived === "function" ? opts.onTurnArchived : null;
    this.onSelectorDrift = typeof opts.onSelectorDrift === "function" ? opts.onSelectorDrift : null;
    const numOr = (v, d) => (v !== undefined ? Math.max(0, Number(v) || 0) : d);
    const defTimeout = GeminiChatHarvester.DEFAULT_ARCHIVE_SAVE_TIMEOUT_MS;
    Object.assign(this, { stepDelayMs: numOr(opts.stepDelayMs, 140), expandDelayMs: numOr(opts.expandDelayMs, 90), prependWaitMs: numOr(opts.prependWaitMs, 450), archiveSaveTimeoutMs: numOr(opts.archiveSaveTimeoutMs, defTimeout) || defTimeout });
    Object.assign(this, { archiveEnabled: Boolean(opts.archiveEnabled), harvestInFlight: false, cancelRequested: false, _cancelSaveResolvers: new Set(), idlePollGuard: opts.idlePollGuard || null });
    Object.assign(this, { monitor: new GeminiPageStateMonitor(), _archivedLiveKeys: new Set(), _abortedSigs: new Set(), _streamSnapshots: new Map(), _noThinkingMenuByChat: new Map(), _harvestedThoughtsByChat: new Map(), _lastHarvestedTitleByChat: new Map() });
  }

  /** Enables or pauses passive live and aborted turn archiving. */
  setArchiveEnabled(enabled) {
    this.archiveEnabled = Boolean(enabled);
    return this.archiveEnabled;
  }

  /** Signals an in-flight harvestFullChat traversal or /archive-chat save to abort immediately. */
  cancelHarvest() {
    if (!this.harvestInFlight) return false;
    this.cancelRequested = true;
    for (const resolveCancel of Array.from(this._cancelSaveResolvers)) resolveCancel();
    this._cancelSaveResolvers.clear();
    return true;
  }

  /** Extracts the lowercase Gemini chat_id from a URL or pathname, or null on /app root. */
  static extractChatId(urlOrPath = "") {
    const raw = String(urlOrPath || "").trim();
    if (!raw) return null;
    let pathname = raw;
    try { pathname = /^https?:\/\//i.test(raw) ? new URL(raw).pathname : raw.split(/[?#]/)[0]; } catch (_) {}
    const m = pathname.match(CHAT_PATH_ID_RE);
    return m && m[1] ? m[1].toLowerCase() : null;
  }

  static _cleanTitleCandidate(rawNodeOrText) {
    let raw = String(rawNodeOrText || "");
    if (rawNodeOrText && typeof rawNodeOrText === "object") {
      const target = rawNodeOrText.querySelector?.('.conversation-title, [data-test-id*="conversation-title" i]') || rawNodeOrText;
      const cl = typeof target.cloneNode === "function" ? target.cloneNode(true) : null;
      cl?.querySelectorAll?.(TITLE_NOISE_SEL)?.forEach((n) => n.remove());
      raw = String((cl || target).textContent || "");
    }
    const cleaned = raw.replace(/\u00a0/g, " ").replace(SIDEBAR_ICON_LIGATURES_RE, " ").replace(/\s*[-|]\s*Google\s+Gemini$/i, "").replace(/\s+/g, " ").trim();
    return !cleaned || GENERIC_CHAT_TITLE_RE.test(cleaned) ? "" : cleaned;
  }

  /** Extracts a user-defined sidebar conversation title for chatId before falling back to doc.title. */
  static extractCustomChatTitle(doc = globalThis.document, chatId = "") {
    const normId = String(chatId || "").trim().toLowerCase();
    const excludedSel = "#wmc-gemx-root, [data-gemx-injected], user-query, model-response";
    if (doc && typeof doc.querySelectorAll === "function") {
      for (const link of normId ? Array.from(doc.querySelectorAll('a[href*="/app/"]')) : []) {
        if (!link.closest?.(excludedSel) && GeminiChatHarvester.extractChatId(link.getAttribute?.("href") || "") === normId) {
          const fromLink = GeminiChatHarvester._cleanTitleCandidate(link);
          if (fromLink) return fromLink;
        }
      }
      const activeSel = '[aria-current="page"], [aria-selected="true"], .selected, [data-test-id*="conversation-title" i]';
      for (const el of Array.from(doc.querySelectorAll(activeSel))) {
        if (el.closest?.(excludedSel)) continue;
        const isTitle = String(el.className || "").includes("conversation-title") ||
          String(el.getAttribute?.("data-test-id") || "").toLowerCase().includes("conversation-title");
        const anc = el.parentElement;
        if (isTitle && anc && !String(anc.className || "").includes("selected") &&
            anc.getAttribute?.("aria-current") !== "page" && anc.getAttribute?.("aria-selected") !== "true") continue;
        const cleaned = GeminiChatHarvester._cleanTitleCandidate(el);
        if (cleaned) return cleaned;
      }
    }
    return GeminiChatHarvester._cleanTitleCandidate(doc?.title || "");
  }

  /** Resolves verified Google account identity metadata for archive scoping. */
  resolveAccountIdentity() {
    const id = extractVerifiedAccountIdentity(this.doc, this.win, String(this.win?.location?.href || this.doc?.location?.href || "")) || {};
    const slot = Number.isInteger(id.userIndex) && id.userIndex >= 0 ? String(id.userIndex) : id.authUserSlot !== undefined && id.authUserSlot !== null ? String(id.authUserSlot) : null;
    return { account_email: id.email || id.accountEmail || null, gaia_user_id: id.gaiaId || id.gaiaUserId || id.obfuscatedGaiaId || null, url_user_slot: slot };
  }

  /** Locates the scrollable conversation container strictly by walking turn ancestors upward. */
  static findConversationScroller(doc = globalThis.document, win = globalThis.window) {
    if (!doc) return null;
    let seed = doc.querySelector?.("model-response, user-query") || null;
    if (seed?.closest?.(SCROLLER_REJECT_ANC_SEL) && typeof doc.querySelectorAll === "function") {
      seed = Array.from(doc.querySelectorAll("model-response, user-query")).find((n) => !n.closest?.(SCROLLER_REJECT_ANC_SEL)) || null;
    }
    let cur = seed ? seed.parentElement : null, sawComputed = false, fallbackAnc = null, firstOverflowAnc = null;
    const gcs = BinaryMediaSpecHydrator.bindHostCallable(win?.getComputedStyle, win);
    while (cur && cur !== doc.body && cur !== doc.documentElement) {
      if (cur.matches?.(SCROLLER_REJECT_ANC_SEL) || cur.closest?.(SCROLLER_REJECT_ANC_SEL)) break;
      const sh = Number(cur.scrollHeight) || 0, ch = Number(cur.clientHeight) || 0;
      const canScroll = sh > ch + 4 || (Number(cur.scrollTop) || 0) > 0;
      let oy = "";
      if (gcs) { try { oy = String(gcs(cur)?.overflowY || "").trim().toLowerCase(); } catch (_) {} }
      if (oy) sawComputed = true;
      if (oy === "auto" || oy === "scroll" || oy === "overlay") {
        if (canScroll) return cur;
        if (!firstOverflowAnc) firstOverflowAnc = cur;
      }
      if (!fallbackAnc && cur.matches?.(FALLBACK_SCROLLER_SEL) && (canScroll || sh >= ch)) fallbackAnc = cur;
      cur = cur.parentElement;
    }
    if (fallbackAnc && (!gcs || !sawComputed || (Number(fallbackAnc.scrollHeight) || 0) > (Number(fallbackAnc.clientHeight) || 0) + 4)) {
      return fallbackAnc;
    }
    return firstOverflowAnc || fallbackAnc || doc.scrollingElement || doc.documentElement || doc.body || null;
  }

  static _chooseFenceForCode(codeText = "") {
    let longest = 2;
    for (const m of String(codeText || "").matchAll(/`+/g)) if (m[0].length > longest) longest = m[0].length;
    return "`".repeat(Math.max(3, longest + 1));
  }

  static _extractCodeBlockLang(blockEl, codeEl) {
    for (const cand of [codeEl, blockEl]) {
      if (!cand || typeof cand.getAttribute !== "function") continue;
      const explicit = (cand.getAttribute("data-language") || cand.getAttribute("lang") || "").trim();
      if (explicit && /^[A-Za-z0-9_+-]{1,24}$/.test(explicit)) return explicit.toLowerCase();
      const mCls = String(cand.className || "").match(/(?:language|lang)-([A-Za-z0-9_+-]+)/i);
      if (mCls && mCls[1]) return mCls[1].toLowerCase();
    }
    const tok = String(blockEl?.querySelector?.(CODE_HEADER_SEL)?.textContent || "").replace(LANG_NOISE_RE, " ").trim().split(/\s+/)[0] || "";
    return /^[A-Za-z0-9_+-]{1,20}$/.test(tok) ? tok.toLowerCase() : "";
  }

  static _serializeDomSubtree(node, listDepth = 0) {
    if (!node) return "";
    if (node.nodeType === 3) return String(node.nodeValue || "").replace(/[\u200b\ufeff]/g, "").replace(/\u00a0/g, " ");
    if (node.nodeType !== 1 || MarkdownTurnSanitizer.isAttachmentChipElement(node)) return "";
    const tag = String(node.tagName || "").toUpperCase();
    if (tag === "BR") return "\n";
    if (tag === "HR") return "\n\n---\n\n";
    if (tag === "CODE-BLOCK" || tag === "PRE") {
      const codeNode = node.querySelector?.("pre code") || node.querySelector?.("code") || node;
      const lang = GeminiChatHarvester._extractCodeBlockLang(node, codeNode);
      let cloneCode = codeNode;
      if (codeNode === node && typeof node.cloneNode === "function") {
        cloneCode = node.cloneNode(true);
        cloneCode.querySelectorAll?.(CODE_HEADER_SEL)?.forEach((n) => n.remove());
      }
      const rawCode = String(cloneCode.textContent || "").replace(/\u00a0/g, " ").replace(/\r\n/g, "\n").replace(/\n+$/, "");
      if (/^`{5,6}[A-Za-z0-9_+-]*\n[\s\S]*\n`{5,6}$/.test(rawCode.trim())) return `\n\n${rawCode.trim()}\n\n`;
      const fence = GeminiChatHarvester._chooseFenceForCode(rawCode);
      return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`;
    }
    if (tag === "UL" || tag === "OL") {
      let ord = Math.max(1, Number(node.getAttribute?.("start")) || 1) - 1;
      const rows = [];
      for (const li of Array.from(node.children || [])) {
        const lTag = String(li.tagName || "").toUpperCase();
        if (lTag === "UL" || lTag === "OL") { rows.push(GeminiChatHarvester._serializeDomSubtree(li, listDepth + 1).trim()); continue; }
        if (lTag !== "LI") continue;
        const dList = String(li.getAttribute?.("data-list") || "").toLowerCase();
        const isBul = dList ? dList === "bullet" : tag === "UL";
        if (isBul) ord = 0;
        const mInd = String(li.className || "").match(/\bql-indent-(\d+)\b/);
        const dEff = mInd ? Number(mInd[1]) : listDepth;
        const body = Array.from(li.childNodes || []).filter((c) => !/^(?:UL|OL)$/i.test(c?.tagName || "")).map((c) => GeminiChatHarvester._serializeDomSubtree(c, dEff)).join("").trim();
        rows.push(`${"  ".repeat(Math.max(0, dEff))}${isBul ? "- " : `${++ord}. `}${body}`);
        for (const sub of Array.from(li.children || [])) if (/^(?:UL|OL)$/i.test(sub.tagName || "")) rows.push(GeminiChatHarvester._serializeDomSubtree(sub, dEff + 1).trim());
      }
      return rows.length ? `\n\n${rows.filter(Boolean).join("\n")}\n\n` : "";
    }
    const kids = node.childNodes?.length ? Array.from(node.childNodes) : node.children?.length ? node.children : null;
    const inner = kids ? kids.map((c) => GeminiChatHarvester._serializeDomSubtree(c, listDepth)).join("") : String(node.textContent || "").replace(/\u00a0/g, " ");
    if (/^H[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${inner.trim()}\n\n`;
    if (tag === "CODE") return `\`${inner.trim()}\``;
    if (tag === "STRONG" || tag === "B") return MarkdownTurnSanitizer.formatInlineBold(inner);
    if (tag === "EM" || tag === "I") return inner.trim() ? `*${inner.trim()}*` : "";
    if (tag === "LI") return `\n- ${inner.trim()}`;
    if (tag === "BLOCKQUOTE") return `\n\n${inner.trim().split("\n").map((l) => `> ${l}`).join("\n")}\n\n`;
    if (tag === "TR") {
      const cells = Array.from(node.children || []).map((c) => GeminiChatHarvester._serializeDomSubtree(c, listDepth).trim().replace(/\n+/g, " "));
      return cells.length ? `\n| ${cells.join(" | ")} |` : inner;
    }
    return /^(?:P|DIV|SECTION|ARTICLE|TABLE)$/.test(tag) ? `\n\n${inner.trim()}\n\n` : inner;
  }

  static _cleanTurnNoise(md = "", headingRe = GEMINI_SAID_HEADING_RE) {
    const isUserPrompt = headingRe === YOU_SAID_HEADING_RE;
    const lineHeadRe = isUserPrompt
      ? /^(?:[ \t]*(?:#{1,6}[ \t]+)?you[ \t]+said[ \t]*:?[ \t]*(?:\n+|$))+/i
      : /^(?:[ \t]*(?:#{1,6}[ \t]+)?gemini[ \t]+said[ \t]*:?[ \t]*(?:\n+|$))+/i;
    let body = String(md || "").replace(/[\u200b\ufeff]/g, "").replace(/^(?:[ \t]*\n)+/, "").trimEnd();
    body = body.replace(lineHeadRe, "").replace(/^(?:[ \t]*\n)+/, "");
    return body.split(FENCED_BLOCK_SPLIT_RE)
      .map((seg, idx) => {
        if (idx % 2 === 1) return seg;
        const noCite = seg.replace(INLINE_CITATION_BADGE_RE, "");
        return isUserPrompt ? BlockDispositionTracker.stripBlockReceipts(noCite) : noCite;
      })
      .join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")
      .replace(/^(?:[ \t]*\n)+/, "").replace(/^[ \t]+(?!(?:[-*+]|\d+\.)\s)/, "").trimEnd();
  }

  /** Serializes a user-query element to Markdown without clipping leading characters or list markers. */
  static serializePromptMarkdown(userEl) {
    if (!userEl) return "";
    return GeminiChatHarvester._cleanTurnNoise(TurnAndThoughtInspector.extractUserPromptText(userEl), YOU_SAID_HEADING_RE);
  }

  /** Serializes a model-response element to Markdown stripping GemX chrome, chips, and dunder corruption. */
  static serializeResponseMarkdown(responseEl, opts = {}) {
    if (!responseEl) return "";
    let rawMd = "";
    if (typeof responseEl.cloneNode === "function") {
      const clone = responseEl.cloneNode(true);
      clone.querySelectorAll?.(STRIP_RESPONSE_CHROME_SEL)?.forEach((n) => n.remove());
      MarkdownTurnSanitizer.stripAttachmentChipNodes(clone);
      if (clone.childNodes?.length || clone.children?.length) {
        rawMd = GeminiChatHarvester._cleanTurnNoise(GeminiChatHarvester._serializeDomSubtree(clone));
      }
      if (!rawMd) {
        clone.querySelectorAll?.(CODE_HEADER_SEL)?.forEach((n) => n.remove());
        rawMd = GeminiChatHarvester._cleanTurnNoise(String(clone.textContent || "").replace(/\u00a0/g, " "));
      }
    } else {
      rawMd = GeminiChatHarvester._cleanTurnNoise(TurnAndThoughtInspector.extractCleanText(responseEl));
    }
    return MarkdownTurnSanitizer.sanitizeResponseMarkdown(rawMd, { chipNames: opts.chipNames || [] });
  }

  static _parseThoughtDurationSec(raw = "") {
    const txt = String(raw || "").replace(/\u00a0/g, " ").trim();
    const ms = txt && txt.match(/\b(\d+)\s*m(?:in(?:ute)?s?)?\s*(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?\b/i);
    if (ms) return Number((parseInt(ms[1], 10) * 60 + parseFloat(ms[2])).toFixed(1));
    const sec = txt && (txt.match(/(?:thought|thinking|reasoned)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\b/i) || txt.match(/^\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\s*$/i));
    return sec ? Number(parseFloat(sec[1]).toFixed(1)) : null;
  }

  static _findInlineThoughtToggle(responseEl) {
    if (!responseEl || typeof responseEl.querySelectorAll !== "function") return null;
    const skip = "#wmc-gemx-root, [data-gemx-injected], message-actions, pre, code, code-block";
    const okBtn = (b) => typeof b.click === "function" && !b.closest?.(skip);
    return Array.from(responseEl.querySelectorAll(INLINE_THOUGHT_BTN_SEL)).find(okBtn) ||
      Array.from(responseEl.querySelectorAll("button")).find((b) => okBtn(b) && /\b(?:thought\s+for|show\s+thinking|thinking\s+process)\b/i.test(`${b.textContent || ""} ${b.getAttribute?.("aria-label") || ""}`)) || null;
  }

  _getNoThinkingSet(chatId = "") {
    const cid = String(chatId || "__default__").trim().toLowerCase() || "__default__";
    if (!this._noThinkingMenuByChat.has(cid)) this._noThinkingMenuByChat.set(cid, new Set());
    return this._noThinkingMenuByChat.get(cid);
  }

  _getHarvestedThoughtsMap(chatId = "") {
    const cid = String(chatId || "__default__").trim().toLowerCase() || "__default__";
    if (!this._harvestedThoughtsByChat.has(cid)) this._harvestedThoughtsByChat.set(cid, new Map());
    return this._harvestedThoughtsByChat.get(cid);
  }

  _getCachedThinking(chatId = "", turnKey = "", memo = null) {
    const key = String(turnKey || "").trim();
    const mapHit = key ? this._getHarvestedThoughtsMap(chatId).get(key) : null;
    if (String(mapHit?.thinking_markdown || "").trim()) {
      return {
        thinking_markdown: mapHit.thinking_markdown,
        thought_duration_sec: mapHit.thought_duration_sec ?? null,
        step_headings: Array.isArray(mapHit.step_headings) ? mapHit.step_headings.slice() : [],
        has_no_thinking_menu: false,
      };
    }
    const memoHit =
      (String(memo?.respMemo?.thoughtDeep?.thinking_markdown || "").trim() && memo.respMemo.thoughtDeep) ||
      (String(memo?.respMemo?.thoughtFast?.thinking_markdown || "").trim() && memo.respMemo.thoughtFast) ||
      null;
    return memoHit || null;
  }

  _recordHarvestedThought(chatId = "", turnKey = "", thought = null) {
    const key = String(turnKey || "").trim();
    const body = String(thought?.thinking_markdown || "").trim();
    if (!key || !body) return false;
    this._getHarvestedThoughtsMap(chatId).set(key, {
      thinking_markdown: thought.thinking_markdown,
      thought_duration_sec: thought.thought_duration_sec ?? null,
      step_headings: Array.isArray(thought.step_headings) ? thought.step_headings.slice() : [],
    });
    this._getNoThinkingSet(chatId).delete(key);
    return true;
  }

  /** Extracts thinking Markdown and duration across broad Gemini thought containers and toggles. */
  async extractThinkingPayload(responseEl, opts = {}) {
    const chatId =
      opts.chatId ||
      GeminiChatHarvester.extractChatId(opts.url || this.win?.location?.href || this.win?.location?.pathname || "") ||
      "__default__";
    const turnKey = String(opts.turnKey || "").trim();
    const forceReharvest = Boolean(opts.forceReharvest);
    const noThinkingKeys = opts.noThinkingKeys || this._getNoThinkingSet(chatId);
    const existingThought = forceReharvest
      ? null
      : (opts.existingThought || (turnKey ? this._getCachedThinking(chatId, turnKey) : null));
    const res = await HarvestSettlementThinkingHelper.captureThinkingPayload(responseEl, {
      ...opts,
      doc: this.doc,
      win: this.win,
      expandDelayMs: opts.expandDelayMs ?? this.expandDelayMs,
      sleepFn: this.sleepFn,
      forceReharvest,
      turnKey,
      noThinkingKeys,
      existingThought,
      inspectThinkingFn: TurnAndThoughtInspector.inspectThinkingSection,
      revealViaMoreFn: opts.revealViaMoreFn || TurnAndThoughtInspector.revealThinkingViaMoreMenu,
      filterTopLevelFn: TurnAndThoughtInspector.filterTopLevelElements,
    });
    if (res?.thinking_markdown && turnKey) this._recordHarvestedThought(chatId, turnKey, res);
    else if (res?.has_no_thinking_menu && turnKey) noThinkingKeys.add(turnKey);
    return res;
  }

  _queryVisibleTurnPairs() {
    if (!this.doc || typeof this.doc.querySelectorAll !== "function") return { userEls: [], respEls: [], count: 0 };
    const topMain = (sel) => TurnAndThoughtInspector.filterTopLevelElements(this.doc.querySelectorAll(sel))
      .filter((n) => !n.closest?.(SCROLLER_REJECT_ANC_SEL));
    const userEls = topMain(USER_TURN_SEL), primaryRes = topMain("model-response");
    const respEls = primaryRes.length > 0 ? primaryRes : topMain("model-response, message-content");
    return { userEls, respEls, count: Math.max(userEls.length, respEls.length) };
  }

  _memoizeTurnPair(userEl, respEl, allowUnsettledCache = true, includeAttachments = true) {
    return this.turnCache.memoizeMountedTurn(userEl, respEl, {
      allowUnsettledCache, includeAttachments, serializePrompt: (u) => GeminiChatHarvester.serializePromptMarkdown(u),
      parseGear: (p) => GemxConfig.parsePromptGearTag(p), serializeResponse: (r) => GeminiChatHarvester.serializeResponseMarkdown(r),
      extractAttachments: (u) => TurnAndThoughtInspector.extractUserAttachmentMeta(u, this.doc).map((m) => ({ filename: m.name, approx_bytes: m.approxBytes || 0 })),
      hasActionBar: (r) => TurnAndThoughtInspector.hasBottomActionBar(r),
    });
  }

  _peekVisibleTurnKeys() {
    const { userEls, respEls, count } = this._queryVisibleTurnPairs(), raw = [];
    for (let i = 0; i < count; i++) raw.push(this._peekStableTurnKey(userEls[i] || null, respEls[i] || null));
    return GeminiHarvestTurnCache.disambiguateContentKeys(raw).filter(Boolean);
  }

  _peekStableTurnKey(userEl, responseEl) {
    return this._memoizeTurnPair(userEl, responseEl, true, false).baseKey;
  }

  _buildStableTurnKey(userEl, responseEl, fallbackIdx, promptText, responseText = "", occurrence = 1) {
    const msgId = GeminiPageStateMonitor.extractNodeMessageId(userEl) || GeminiPageStateMonitor.extractNodeMessageId(responseEl);
    if (msgId) return `msg:${msgId}`;
    const pTxt = promptText || (userEl ? GeminiChatHarvester.serializePromptMarkdown(userEl) : "");
    const rTxt = responseText || (responseEl ? GeminiChatHarvester.serializeResponseMarkdown(responseEl) : "");
    return GeminiHarvestTurnCache.buildContentTurnKey(pTxt, rTxt, occurrence) ||
      `fp:${GeminiPageStateMonitor.buildTurnFingerprint({ count: fallbackIdx, cleanText: pTxt })}`;
  }

  _measureTopTurnState() {
    return GeminiHarvestTurnCache.measureTopTurnState(this.doc);
  }

  _hasActiveLoadSpinner(scroller) {
    return GeminiHarvestTurnCache.hasTopLevelPrependSpinner(scroller);
  }

  _dispatchScrollEvent(scroller) {
    GeminiHarvestTurnCache.dispatchScrollEvent(scroller, this.win);
  }

  async _scrollToTopUntilStable(scroller, onProgress = null) {
    await GeminiHarvestTurnCache.scrollToTopUntilStable(scroller, {
      doc: this.doc, win: this.win, sleepFn: this.sleepFn, prependWaitMs: this.prependWaitMs,
      isCancelled: () => this.cancelRequested, onProgress,
    });
  }

  async _collectVisibleTurnsIntoMap(collectedMap, settledKeys, walkOpts = {}) {
    return await HarvestSinglePass.collectVisibleTurns(this, collectedMap, settledKeys, walkOpts);
  }

  async _walkScrollerMonotonically(scroller, collected, settledKeys, walkOpts, initialView = null) {
    if (!scroller) return;
    let targetTop = Math.max(0, Number(walkOpts?.startTop ?? scroller.scrollTop) || 0), prevActualTop = targetTop, stagnantAtBottom = 0;
    let view = initialView || this._queryVisibleTurnPairs();
    for (let step = 0; step < 400 && !this.cancelRequested; step++) {
      const clientH = Math.max(240, Number(scroller.clientHeight) || 600), maxTop = Math.max(0, (Number(scroller.scrollHeight) || 0) - clientH);
      if (maxTop <= 0 || targetTop >= maxTop) break;
      const lastIdx = Math.max(0, (Number(view?.count) || 0) - 1), lastStart = view?.userEls?.[lastIdx] || view?.respEls?.[lastIdx] || null;
      const lastEnd = view?.respEls?.[lastIdx] || lastStart, lastKey = view?.keys?.[lastIdx] || "";
      targetTop = GeminiHarvestTurnCache._computeNextVirtualScrollTop(scroller, lastStart, lastEnd, targetTop, clientH, maxTop, Boolean(lastKey && settledKeys.has(lastKey)));
      scroller.scrollTo?.({ top: targetTop, behavior: "instant" });
      if (Number(scroller.scrollTop) !== targetTop) scroller.scrollTop = targetTop;
      this._dispatchScrollEvent(scroller);
      if (this.stepDelayMs > 0) await this.sleepFn(this.stepDelayMs);
      if (this.cancelRequested) break;
      const actualTop = Number(scroller.scrollTop) || 0;
      view = await this._collectVisibleTurnsIntoMap(collected, settledKeys, walkOpts);
      if (this.cancelRequested || targetTop >= Math.max(0, (Number(scroller.scrollHeight) || 0) - clientH)) break;
      if (actualTop <= prevActualTop) { if (++stagnantAtBottom >= 2) break; }
      else { stagnantAtBottom = 0; prevActualTop = actualTop; }
    }
  }

  async _raceArchiveChatSave(payload, timeoutMs) {
    if (this.cancelRequested) return { ok: false, cancelled: true, error: "Harvest cancelled." };
    const safeMs = Math.max(10, Number(timeoutMs) || this.archiveSaveTimeoutMs || GeminiChatHarvester.DEFAULT_ARCHIVE_SAVE_TIMEOUT_MS);
    const setT = BinaryMediaSpecHydrator.bindHostCallable(this.win?.setTimeout, this.win) || BinaryMediaSpecHydrator.bindHostCallable(globalThis?.setTimeout, globalThis);
    const clrT = BinaryMediaSpecHydrator.bindHostCallable(this.win?.clearTimeout, this.win) || BinaryMediaSpecHydrator.bindHostCallable(globalThis?.clearTimeout, globalThis);
    let timerId = null, cancelResolver = null, settled = false;
    const cancelP = new Promise((r) => { cancelResolver = () => r({ kind: "cancelled" }); this._cancelSaveResolvers.add(cancelResolver); });
    const localTimerP = new Promise((r) => { timerId = setT ? setT(() => r({ kind: "timeout" }), safeMs) : null; timerId?.unref?.(); });
    const racers = [
      Promise.resolve().then(() => this.bridge.archiveChat(payload, { timeoutMs: safeMs })).then((res) => ({ kind: "done", res }), (err) => ({ kind: "error", err })),
      cancelP,
      localTimerP,
    ];
    if (this.doc?.hidden === true && typeof this.bridge?.runtimeMessenger === "function") {
      racers.push((async () => { const t0 = Date.now(); while (!settled && Date.now() - t0 < safeMs) await this.bridge.runtimeMessenger({ type: GemxConfig.MSG.SLEEP_MS, ms: Math.min(1000, Math.max(25, safeMs - (Date.now() - t0))) }).catch(() => {}); return { kind: "timeout" }; })());
    }
    try {
      const out = await Promise.race(racers);
      if (out.kind === "cancelled" || this.cancelRequested) return { ok: false, cancelled: true, error: "Harvest cancelled." };
      if (out.kind === "timeout") return { ok: false, timedOut: true, error: `Archive save timed out after ${Math.max(1, Math.round(safeMs / 1000))}s.` };
      return out.kind === "error" ? { ok: false, error: out.err?.message || String(out.err) } : { ok: true, res: out.res };
    } finally { settled = true; if (timerId !== null && clrT) clrT(timerId); if (cancelResolver) this._cancelSaveResolvers.delete(cancelResolver); }
  }

  _resolveTurnTelemetryFields(chatId, turnIndex, opts = {}) {
    const tail = String(opts.responseMarkdown || "").slice(-2048);
    const fModel = TurnTelemetryTracker.normalizeModelSlug(tail.match(/\bModel:\s*([^|\r\n]+)/i)?.[1] || "");
    const fGear = TurnTelemetryTracker.normalizeGear(tail.match(/\bPrompt\s+Gear:\s*\[?([A-Za-z_-]+)\]?/i)?.[1] || "");
    const pGear = TurnTelemetryTracker.normalizeGear(opts.promptGear || "") || fGear;
    const fbModel = fModel || opts.fallbackModel || "", fbGear = pGear || opts.fallbackGear || "";
    const tr = this.telemetryTracker;
    const st = opts.settleLive
      ? tr?.settleTurn?.({ chatId, turnIndex, doc: this.doc, fallbackModel: fbModel, fallbackGear: fbGear })
      : tr?.getTurnTelemetry?.(chatId, turnIndex);
    const sc = !st ? tr?.scrapeLivePicker?.({ doc: this.doc, fallbackModel: fbModel, fallbackGear: fbGear }) : null;
    return {
      staged_at_ms: Number.isInteger(st?.staged_at_ms) ? st.staged_at_ms : null,
      sent_at_ms: Number.isInteger(st?.sent_at_ms) ? st.sent_at_ms : null,
      first_chunk_at_ms: Number.isInteger(st?.first_chunk_at_ms) ? st.first_chunk_at_ms : null,
      completed_at_ms: Number.isInteger(st?.completed_at_ms) ? st.completed_at_ms : null,
      model_slug: st?.model_slug || fModel || sc?.model_slug || TurnTelemetryTracker.normalizeModelSlug(fbModel) || null,
      prompt_gear: pGear || st?.gear || sc?.gear || TurnTelemetryTracker.normalizeGear(fbGear) || null,
    };
  }

  /** Walk or incrementally tail-scrape chat (with optional deep side-panel thoughts) and save via /archive-chat. */
  async harvestFullChat(opts = {}) {
    return await HarvestSinglePass.run(this, opts);
  }

  async _archiveSettledLiveTurn(chatId, t, turnIdx, ctx) {
    const { cleanPrompt, liveRespMd, liveThought, chips, prevSnap, memo, identity, opts, expandSidePanel } = ctx;
    const turnKey = ctx.turnKey || this._buildStableTurnKey(t.userEl, t.responseEl, turnIdx, cleanPrompt, liveRespMd);
    const forceReharvest = Boolean(opts?.forceReharvest);
    const noThinkingKeys = this._getNoThinkingSet(chatId);
    const cachedThinking = forceReharvest ? null : this._getCachedThinking(chatId, turnKey, memo);
    const existingThought = liveThought?.thinking_markdown ? liveThought : cachedThinking;
    this.onTurnSaving?.({ chatId, turnIndex: turnIdx });
    const settledThought = await HarvestSettlementThinkingHelper.captureForSettledTurn(t, {
      prevSnap, existingThought, doc: this.doc, win: this.win, expandDelayMs: this.expandDelayMs, sleepFn: this.sleepFn,
      expandSidePanel: Boolean(expandSidePanel), forceReharvest, turnKey, noThinkingKeys,
      inspectThinkingFn: TurnAndThoughtInspector.inspectThinkingSection, revealViaMoreFn: TurnAndThoughtInspector.revealThinkingViaMoreMenu,
      filterTopLevelFn: TurnAndThoughtInspector.filterTopLevelElements,
    });
    if (settledThought?.thinking_markdown) this._recordHarvestedThought(chatId, turnKey, settledThought);
    else if (settledThought?.has_no_thinking_menu) noThinkingKeys.add(turnKey);
    if (memo?.respMemo && settledThought.capturedOnSettlement) memo.respMemo.thoughtDeep = settledThought;
    const telem = this._resolveTurnTelemetryFields(chatId, turnIdx, {
      settleLive: true, promptGear: t.promptGear || GemxConfig.parsePromptGearTag(cleanPrompt),
      responseMarkdown: liveRespMd, fallbackModel: t.telemetry?.model || opts.activeModel, fallbackGear: opts.activeGear,
    });
    const prevSw = prevSnap?.stopwatch || {};
    const mergedTelem = {
      ...telem,
      staged_at_ms: telem.staged_at_ms ?? prevSw.staged_at_ms ?? null,
      sent_at_ms: telem.sent_at_ms ?? prevSw.sent_at_ms ?? null,
      first_chunk_at_ms: telem.first_chunk_at_ms ?? prevSw.first_chunk_at_ms ?? null,
      completed_at_ms: telem.completed_at_ms ?? prevSw.completed_at_ms ?? null,
    };
    const res = await this.bridge.archiveTurn({
      chat_id: chatId, turn_index: turnIdx, prompt_markdown: cleanPrompt, attachments: chips,
      thinking_markdown: settledThought.thinking_markdown, thought_duration_sec: settledThought.thought_duration_sec,
      step_headings: settledThought.step_headings, response_markdown: liveRespMd,
      capture_source: "gemx_live", sprint_id: opts.sprintId || null, ...mergedTelem, ...identity,
    });
    if (res?.ok) {
      const srvArchived = Array.isArray(res.data?.archived_turns) ? res.data.archived_turns : null;
      this.liveIndexTracker.seedHighWater(chatId, srvArchived || [turnIdx]);
      this.onTurnArchived?.({
        chatId, turnIndex: turnIdx, archivedTurns: srvArchived,
        savingTurns: Array.isArray(res.data?.saving_turns) ? res.data.saving_turns : null, data: res.data || null,
      });
    }
    return res;
  }

  /** Archives a single mounted conversation turn by monotonic turnNumber for 1-click missing-turn repair. */
  async archiveSingleTurn(turnNumber, opts = {}) {
    const targetIdx = Number(turnNumber);
    if (!Number.isInteger(targetIdx) || targetIdx < 1) return { ok: false, error: "Invalid turn number." };
    if (!this.bridge?.archiveTurn) return { ok: false, error: "HodoBridgeClient.archiveTurn unavailable." };
    const chatId = GeminiChatHarvester.extractChatId(opts.url || this.win?.location?.href || this.win?.location?.pathname || "");
    if (!chatId) return { ok: false, error: "Open a saved Gemini conversation (/app/<chat_id>) first." };
    const turns = TurnAndThoughtInspector.inspectConversationDom(this.doc);
    const resolved = this.liveIndexTracker.resolveTurnIndices(chatId, turns);
    let pos = resolved.indexOf(targetIdx);
    if (pos < 0) pos = turns.findIndex((t) => t.turnNumber === targetIdx);
    if (pos < 0) return { ok: false, notMounted: true, chatId, turnIndex: targetIdx, error: `Turn ${targetIdx} is not mounted in viewport.` };
    const t = turns[pos];
    const cleanPrompt = GeminiChatHarvester._cleanTurnNoise(t.promptText || "", YOU_SAID_HEADING_RE);
    const chips = (t.attachedChipHints || []).map((m) => ({ filename: m.name, approx_bytes: m.approxBytes || 0 }));
    const liveRespMd = GeminiChatHarvester.serializeResponseMarkdown(t.responseEl, { chipNames: chips.map((c) => c.filename) });
    const turnKey = this._buildStableTurnKey(t.userEl, t.responseEl, targetIdx, cleanPrompt, liveRespMd);
    const liveThought = await this.extractThinkingPayload(t.responseEl, { chatId, turnKey, forceReharvest: Boolean(opts.forceReharvest), expandThoughts: false });
    const prevSnap = this.liveIndexTracker.getBufferedTurn(chatId, targetIdx) || this._streamSnapshots.get(`${chatId}#${targetIdx}`);
    const res = await this._archiveSettledLiveTurn(chatId, t, targetIdx, {
      cleanPrompt, liveRespMd, liveThought, chips, prevSnap, memo: null, identity: this.resolveAccountIdentity(),
      opts, turnKey, expandSidePanel: opts.expandSidePanel !== false,
    });
    if (res?.ok) {
      this._archivedLiveKeys.add(`${chatId}#${turnKey}`);
      return { ok: true, chatId, turnIndex: targetIdx, data: res.data || null };
    }
    return { ok: false, chatId, turnIndex: targetIdx, error: res?.error || "Bridge /archive-turn failed." };
  }

  /** Passively archives newly settled live turns with monotonic indices and pre-collapse thought capture. */
  async observeLiveDom(opts = {}) {
    if (!this.archiveEnabled || this.harvestInFlight || !this.bridge?.archiveTurn) return { archived: 0, aborted: 0 };
    if (IdleTabDomPollGuard.shouldSkipHarvesterPoll(this, opts)) return { archived: 0, aborted: 0, pausedIdle: true };
    const chatId = GeminiChatHarvester.extractChatId(opts.url || this.win?.location?.href || this.win?.location?.pathname || "");
    if (!chatId) return { archived: 0, aborted: 0 };
    const turns = TurnAndThoughtInspector.inspectConversationDom(this.doc);
    const drift = this.liveIndexTracker.evaluateSelectorDrift({ chatId, doc: this.doc, turns });
    this.onSelectorDrift?.({ chatId, ...drift });
    if (turns.length === 0) return { archived: 0, aborted: 0, drift };
    const resolvedIndices = this.liveIndexTracker.resolveTurnIndices(chatId, turns);
    const identity = this.resolveAccountIdentity();
    const forceReharvest = Boolean(opts.forceReharvest);
    const noThinkingKeys = this._getNoThinkingSet(chatId);
    let archived = 0, aborted = 0;
    for (let i = 0; i < turns.length; i++) {
      const t = turns[i], turnIdx = resolvedIndices[i] || t.turnNumber;
      const snapKey = `${chatId}#${turnIdx}`, cleanPrompt = GeminiChatHarvester._cleanTurnNoise(t.promptText || "", YOU_SAID_HEADING_RE);
      const chips = (t.attachedChipHints || []).map((m) => ({ filename: m.name, approx_bytes: m.approxBytes || 0 }));
      const memo = !t.isStreaming && t.hasBottomActionBar && !t.explicitErrorText ? this._memoizeTurnPair(t.userEl, t.responseEl, false, false) : null;
      const liveRespMd = memo ? memo.responseMarkdown : GeminiChatHarvester.serializeResponseMarkdown(t.responseEl, { chipNames: chips.map((c) => c.filename) });
      const turnKey = memo?.baseKey || this._buildStableTurnKey(t.userEl, t.responseEl, turnIdx, cleanPrompt, liveRespMd);
      const liveThought = (!forceReharvest && memo?.respMemo?.thoughtFast) || await this.extractThinkingPayload(t.responseEl, { chatId, turnKey, noThinkingKeys, forceReharvest, expandThoughts: false });
      if (memo?.respMemo && !memo.respMemo.thoughtFast) memo.respMemo.thoughtFast = liveThought;
      const prevSnap = this.liveIndexTracker.getBufferedTurn(chatId, turnIdx) || this._streamSnapshots.get(snapKey);
      if (t.isStreaming && (liveRespMd.length > 0 || Boolean(liveThought.thinking_markdown))) this.telemetryTracker?.markFirstChunk?.({ chatId, turnIndex: turnIdx });
      if (t.isStreaming || (!t.explicitErrorText && liveRespMd.length > (prevSnap?.response_markdown?.length || 0))) {
        const curSw = this.telemetryTracker?.getTurnTelemetry?.(chatId, turnIdx) || null;
        const buffered = this.liveIndexTracker.bufferLiveTurn(chatId, turnIdx, {
          prompt_markdown: cleanPrompt, thinking_markdown: liveThought.thinking_markdown, thought_duration_sec: liveThought.thought_duration_sec,
          step_headings: liveThought.step_headings, response_markdown: liveRespMd, attachments: chips, stopwatch: curSw || undefined,
        });
        if (buffered) this._streamSnapshots.set(snapKey, buffered);
      }
      if (t.isStreaming) continue;
      const wiped = Boolean(prevSnap && prevSnap.response_markdown.length > 0 && liveRespMd.length === 0 && !t.hasBottomActionBar);
      if (t.explicitErrorText || wiped) {
        const best = this.liveIndexTracker.getBufferedTurn(chatId, turnIdx) || prevSnap || {}, sig = `${snapKey}|${t.explicitErrorText || "wiped"}|${(best.response_markdown || liveRespMd).length}`;
        if (!this._abortedSigs.has(sig)) {
          this._abortedSigs.add(sig);
          const abRes = await this.bridge.archiveTurn({ chat_id: chatId, aborted: true, turn_index: turnIdx, prompt_markdown: best.prompt_markdown || cleanPrompt, thinking_markdown: best.thinking_markdown || liveThought.thinking_markdown || null, response_markdown: best.response_markdown || liveRespMd || "", error_text: t.explicitErrorText || "stream_wiped_before_action_bar", capture_source: "gemx_live", ...identity });
          if (abRes?.ok) aborted += 1;
        }
        continue;
      }
      if (!t.hasBottomActionBar && !t.telemetry?.present) continue;
      const liveKey = `${chatId}#${turnKey}`;
      if (this._archivedLiveKeys.has(liveKey)) continue;
      const res = await this._archiveSettledLiveTurn(chatId, t, turnIdx, { cleanPrompt, liveRespMd, liveThought, chips, prevSnap, memo, identity, opts, turnKey, expandSidePanel: Boolean(opts.expandSidePanel) });
      if (res?.ok) { this._archivedLiveKeys.add(liveKey); archived += 1; }
    }
    return { archived, aborted, drift };
  }
}
