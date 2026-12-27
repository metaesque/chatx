/**
- Indexes conversation turns, user attachment chips (preserving same-turn duplicate
- basenames, badge-first .txt / ellipsis-truncated chips, and size badges), prompt
- expand/collapse buttons, model-thoughts metrics (including collapsed active thinking),
- bottom action-bar / strict non-code error state, 5-backtick Mode B capture blocks
- (including surgical [PATCH:...] and #Symbol [READ] slices), and Context Telemetry.
 */

import { GemxConfig } from "./GemxConfig.js";
import { FailedTurnRecoveryTracker } from "./FailedTurnRecoveryTracker.js";
import { HarvestSettlementThinkingHelper } from "./HarvestSettlementThinkingHelper.js";
import { CdkThinkingProbe } from "./CdkThinkingProbe.js";
import { GeminiPageStateMonitor } from "../core/chromex/GeminiPageStateMonitor.js";

const END = String.fromCharCode(36);
const USER_TURN_SEL = 'user-query, .user-query-container, [data-test-id*="user-query" i]';
const MODEL_TURN_SEL = "model-response, message-content";
const THOUGHT_CONTAINER_SEL = 'model-thoughts, .thoughts-container, [data-test-id*="thought" i]';
const GEMX_INJECTED_SEL = "#wmc-gemx-root, [data-gemx-injected]";

const USER_CHIP_SEL = "user-query-file-preview, uploader-file-preview, xap-file-upload-preview, " +
  '.file-preview-chip, .attachment-preview, [data-test-id*="file-preview" i], [data-test-id*="attachment" i]';

const NON_PROSE_UI_SEL = 'model-thoughts, .thoughts-container, [data-test-id*="thought" i], ' +
  "message-actions, .code-block-decoration, .code-block-header, #wmc-gemx-root, [data-gemx-injected], " +
  "mat-icon, .material-icons, .google-symbols, script, style";

const EXCLUDED_CODE_AND_THOUGHT_ANCESTOR_SEL = 'model-thoughts, .thoughts-container, [data-test-id*="thought" i], ' +
  "executable-code, code-execution, code-execution-result, .code-execution-container, .executable-code-container, " +
  "tool-code, #wmc-gemx-root, [data-gemx-injected]";

const EXCLUDED_TURN_ALERT_ANCESTOR_SEL = 'pre, code, code-block, model-thoughts, .thoughts-container, ' +
  '[data-test-id*="thought" i], executable-code, code-execution, code-execution-result, #wmc-gemx-root, [data-gemx-injected]';

const EXCLUDED_OUTSIDE_ALERT_ANCESTOR_SEL =
  "model-response, user-query, message-content, pre, code, code-block, #wmc-gemx-root, [data-gemx-injected]";

const OUTSIDE_ALERT_QUERY_SEL = 'simple-snack-bar, .mat-mdc-snack-bar-label, [role="alert"], ' +
  '.error-banner, .quota-banner, [data-test-id*="quota" i], [data-test-id*="error-banner" i]';

const TURN_ALERT_QUERY_SEL = '[role="alert"], .error-message, [data-test-id*="error-message" i]';

const PROGRESS_SPINNER_SEL = 'mat-progress-spinner, mat-spinner, mat-progress-bar, [role="progressbar"], .thinking-spinner, .loading-spinner';

const CHIP_REMOVE_NOISE_SEL = 'mat-icon, .material-icons, .google-symbols, svg, script, style, ' +
  'button[aria-label*="Remove" i], button[aria-label*="Delete" i], button[aria-label*="Close" i], [data-test-id*="remove" i], [data-test-id*="cancel" i]';

const EXPLICIT_FILENAME_WITH_EXT_RE = new RegExp(
    "([A-Za-z0-9_./-]+?\\.(?:md|markdown|txt|text|json|js|mjs|cjs|ts|tsx|jsx|py|html|css|dot|ics|csv|yml|yaml|toml|sh|pdf|xlsx|docx|png|jpg|jpeg|m4a|mp3)(?:\\.txt)?)(?=" +
    END + "|[\\s\"')\\]])", "i"
);

const CHIP_BADGE_EXT_MAP = Object.freeze({
  txt: ".txt", md: ".md", markdown: ".md", js: ".js", javascript: ".js",
  mjs: ".mjs", cjs: ".cjs", ts: ".ts", typescript: ".ts", tsx: ".tsx", jsx: ".jsx",
  py: ".py", python: ".py", json: ".json", html: ".html", css: ".css", dot: ".dot",
  ics: ".ics", csv: ".csv", yml: ".yml", yaml: ".yaml", toml: ".toml", sh: ".sh",
  pdf: ".pdf", xlsx: ".xlsx", docx: ".docx", m4a: ".m4a", mp3: ".mp3",
});

const CHIP_UI_NOISE_WORDS = new Set([
  "remove", "delete", "close", "cancel", "file", "files", "preview", "open",
  "plain", "text", "code", "binary", "document", "attachment", "uploaded",
  "bytes", "kb", "mb", "gb", "tb",
]);

const KNOWN_EXTENSIONLESS_RE = new RegExp("^(?:makefile|dockerfile|\\.[a-z0-9_.-]+)" + END, "i");
const SIZE_TOKEN_RE = new RegExp("^\\d+(?:\\.\\d+)?(?:[kmgt]?b)?" + END, "i");
const EXPLICIT_SIZE_BADGE_RE = new RegExp("(?:^|\\b)(\\d[\\d,]*(?:\\.\\d+)?)\\s*(bytes|kb|mb|gb|tb|b|[kmgt])\\b", "i");

const DURATION_SEC_RE = /(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\b/i;
const DURATION_MIN_RE = /(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)\b/i;
const EXPAND_PROMPT_RE = /\b(expand\s+text|show\s+more)\b/i;
const COLLAPSE_PROMPT_RE = /\b(collapse(?:\s+text)?|show\s+less)\b/i;
const EXPAND_ICON_RE = /\b(expand_more|keyboard_arrow_down|unfold_more)\b/i;
const COLLAPSE_ICON_RE = /\b(expand_less|keyboard_arrow_up|unfold_less)\b/i;
const CITATION_BADGE_LINE_RE = /^[ \t]*[A-Za-z0-9_.-]+\.(?:md|txt|json|py|js)\+\s*\d+[ \t]*$/gm;

const ALERT_ERROR_TEXT_RE =
  /an error occurred|something went wrong|encounter(?:ing|ed) an error|stopped(?: generating)? unexpectedly|try again|reached your|usage limit|rate limit|quota(?:\s+exceeded|\s+limit|\s+reached)?|too many requests|limit reached|upgrade to google ai/i;

const SHORT_REFUSAL_TEXT_RE =
  /\b(?:an\s+error\s+occurred|encounter(?:ing|ed)\s+an\s+error|something\s+went\s+wrong|stopped(?:\s+generating)?\s+unexpectedly|can\s+i\s+try\s+something\s+else|could\s+you\s+try\s+again|you(?:'ve| have)\s+reached\s+your|usage\s+limit|rate\s+limit|quota\s+(?:exceeded|limit|reached)|too\s+many\s+requests|limit\s+reached|try\s+again\s+after|upgrade\s+to\s+google\s+ai)\b/i;

const THOUGHT_STALL_MAP = typeof WeakMap === "function" ? new WeakMap() : null;
const STREAM_CLONE_MAP = typeof WeakMap === "function" ? new WeakMap() : null;
const STREAM_CLONE_THROTTLE_MS = 1000;

/** Inspects Gemini conversation DOM turns, thinking activity, attachments, and capture blocks. */
export class TurnAndThoughtInspector {
  static _isGemxInjected(el) {
    if (!el || typeof el !== "object") return false;
    if (el.id === "wmc-gemx-root") return true;
    if (typeof el.getAttribute === "function" && el.getAttribute("data-gemx-injected")) return true;
    if (typeof el.closest === "function" && el.closest(GEMX_INJECTED_SEL)) return true;
    return false;
  }

  static _isElementVisible(el) {
    if (!el || typeof el !== "object") return false;
    if (el.hidden === true) return false;
    if (typeof el.getAttribute === "function") {
      if (el.getAttribute("hidden") !== null || el.getAttribute("aria-hidden") === "true") return false;
    }
    if (el.style && (el.style.display === "none" || el.style.visibility === "hidden" || el.style.opacity === "0")) {
      return false;
    }
    const win = globalThis.window;
    if (win && typeof win.getComputedStyle === "function" && el.nodeType === 1) {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0")) return false;
      } catch (_) {}
    }
    if (typeof el.getBoundingClientRect === "function") {
      const rect = el.getBoundingClientRect();
      if (rect && typeof rect.width === "number" && typeof rect.height === "number") {
        return rect.width > 0 && rect.height > 0;
      }
    }
    return true;
  }

  static _turnHasCodeElementsOrFences(responseEl, visibleText = "") {
    if (/`{3,}/.test(String(visibleText || ""))) return true;
    if (!responseEl || typeof responseEl.querySelectorAll !== "function") return false;
    for (const node of responseEl.querySelectorAll("code-block, pre, pre code, code")) {
      if (TurnAndThoughtInspector._isGemxInjected(node)) continue;
      if (typeof node.closest === "function" && node.closest(EXCLUDED_CODE_AND_THOUGHT_ANCESTOR_SEL)) continue;
      return true;
    }
    return false;
  }

  /** Filters an element collection down to outermost non-nested elements. */
  static filterTopLevelElements(elements = []) {
    const arr = Array.from(elements || []);
    return arr.filter(
      (el) => !arr.some((other) => other !== el && typeof other.contains === "function" && other.contains(el))
    );
  }

  /** Parses a compact attachment size badge (e.g. 283 KB) into an approximate byte count. */
  static parseCompactSizeBytes(rawText = "") {
    const m = String(rawText || "").match(EXPLICIT_SIZE_BADGE_RE);
    if (!m) return 0;
    const num = parseFloat(m[1].replace(/,/g, ""));
    if (!Number.isFinite(num) || num <= 0) return 0;
    const u = m[2].toLowerCase();
    const mult =
      u === "kb" || u === "k" ? 1024
      : u === "mb" || u === "m" ? 1024 ** 2
      : u === "gb" || u === "g" ? 1024 ** 3
      : u === "tb" || u === "t" ? 1024 ** 4 : 1;
    return Math.round(num * mult);
  }

  /** Clones rootEl, removes non-output chrome matching excludeSelectors, and returns trimmed text. */
  static extractCleanText(rootEl, excludeSelectors = NON_PROSE_UI_SEL, opts = null) {
    if (!rootEl) return "";
    const rawLen = String(rootEl.textContent || "").length;
    const live = Boolean(opts?.streaming && !opts?.bypassCache);
    const tMs = Math.max(0, Number(opts?.streamCloneThrottleMs ?? opts?.throttleMs ?? STREAM_CLONE_THROTTLE_MS));
    const nowMs = opts?.nowMs !== undefined && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    const key = String(excludeSelectors || ""), slot = STREAM_CLONE_MAP?.get(rootEl) || null, prev = slot?.[key];
    if (live && tMs > 0 && prev && rawLen >= prev.rawLen && nowMs - prev.ts < tMs) return prev.text;
    let text = (rootEl.textContent || "").trim();
    if (typeof rootEl.cloneNode === "function") {
      const clone = rootEl.cloneNode(true);
      if (excludeSelectors && typeof clone.querySelectorAll === "function") clone.querySelectorAll(excludeSelectors).forEach((n) => n.remove());
      text = (clone.textContent || "").replace(/\u00a0/g, " ").trim();
    }
    if (STREAM_CLONE_MAP) STREAM_CLONE_MAP.set(rootEl, Object.assign(slot || {}, { [key]: { rawLen, ts: nowMs, text } }));
    return text;
  }

  static _extractResponseTexts(responseEl, opts = null) {
    if (!responseEl) return { visibleText: "", proseOnlyText: "", proseNoInlineCode: "" };
    const rawLen = String(responseEl.textContent || "").length;
    const live = Boolean(opts?.streaming && !opts?.bypassCache);
    const tMs = Math.max(0, Number(opts?.streamCloneThrottleMs ?? opts?.throttleMs ?? STREAM_CLONE_THROTTLE_MS));
    const nowMs = opts?.nowMs !== undefined && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    const slot = STREAM_CLONE_MAP?.get(responseEl) || null, prev = slot?._bundle;
    if (live && tMs > 0 && prev && rawLen >= prev.rawLen && nowMs - prev.ts < tMs) return prev.val;
    let val;
    if (typeof responseEl.cloneNode === "function") {
      const cl = responseEl.cloneNode(true), rd = () => (cl.textContent || "").replace(/\u00a0/g, " ").trim();
      cl.querySelectorAll?.(NON_PROSE_UI_SEL)?.forEach((n) => n.remove());
      const visibleText = rd();
      cl.querySelectorAll?.("code-block, pre")?.forEach((n) => n.remove());
      const proseOnlyText = rd();
      cl.querySelectorAll?.("code")?.forEach((n) => n.remove());
      val = { visibleText, proseOnlyText, proseNoInlineCode: rd() };
    } else {
      const t = (responseEl.textContent || "").trim();
      val = { visibleText: t, proseOnlyText: t, proseNoInlineCode: t };
    }
    if (STREAM_CLONE_MAP) STREAM_CLONE_MAP.set(responseEl, Object.assign(slot || {}, { _bundle: { rawLen, ts: nowMs, val } }));
    return val;
  }

  /** Clicks an Expand text button on a collapsed user-query element without ever collapsing an open prompt. */
  static expandUserPromptIfCollapsed(userEl, doc = globalThis.document) {
    if (!userEl || typeof userEl.querySelectorAll !== "function") return false;
    for (const btn of Array.from(userEl.querySelectorAll('button, [role="button"]'))) {
      if (!btn || typeof btn.click !== "function" || TurnAndThoughtInspector._isGemxInjected(btn)) continue;
      if (typeof btn.closest === "function" && btn.closest(USER_CHIP_SEL)) continue;
      const getAttr = (name) => (typeof btn.getAttribute === "function" ? btn.getAttribute(name) || "" : "");
      const ariaExpanded = getAttr("aria-expanded").trim().toLowerCase();
      if (ariaExpanded === "true") continue;

      const labelParts = [getAttr("aria-label"), getAttr("mattooltip"), getAttr("title"), getAttr("data-test-id")];
      const describedBy = getAttr("aria-describedby").trim();
      if (describedBy && doc && typeof doc.getElementById === "function") {
        for (const id of describedBy.split(/\s+/).filter(Boolean)) {
          const tipNode = doc.getElementById(id);
          if (tipNode?.textContent) labelParts.push(tipNode.textContent.trim());
        }
      }

      let iconHint = "";
      if (typeof btn.querySelectorAll === "function") {
        iconHint = Array.from(btn.querySelectorAll("mat-icon, .material-icons, .google-symbols, [fonticon]"))
          .map((ic) => [ic.textContent || "", ic.getAttribute?.("fonticon") || "", ic.getAttribute?.("data-mat-icon-name") || ""].filter(Boolean).join(" "))
          .join(" ").trim();
      }
      const combinedLabel = labelParts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
      const rawBtnText = (btn.textContent || "").replace(/\s+/g, " ").trim();
      const fullProbe = [combinedLabel, rawBtnText].filter(Boolean).join(" ").trim();
      const iconProbe = [iconHint, rawBtnText].filter(Boolean).join(" ").trim();
      if (COLLAPSE_PROMPT_RE.test(fullProbe) || COLLAPSE_ICON_RE.test(iconProbe)) continue;
      if (EXPAND_PROMPT_RE.test(fullProbe) || (ariaExpanded === "false" && EXPAND_ICON_RE.test(iconProbe))) {
        btn.click();
        return true;
      }
    }
    return false;
  }

  /** Returns true when responseEl renders a visible bottom response action bar (Copy/Good/Bad/More/Regenerate/Redo). */
  static hasBottomActionBar(responseEl) {
    if (!responseEl || typeof responseEl.querySelectorAll !== "function") return null;
    const scope = responseEl.tagName === "MESSAGE-CONTENT" && responseEl.parentElement ? responseEl.parentElement : responseEl;
    if (typeof scope.querySelectorAll !== "function") return null;
    const btns = Array.from(
      scope.querySelectorAll(
        'message-actions button, button[aria-label*="Copy" i], button[aria-label*="Good response" i], button[aria-label*="Bad response" i], button[aria-label*="More" i], button[aria-label*="Regenerate" i], button[aria-label*="Redo" i], [data-test-id*="regenerate" i], [data-test-id*="redo" i]'
      )
    ).filter((b) => {
      if (TurnAndThoughtInspector._isGemxInjected(b)) return false;
      if (typeof b.closest === "function" && b.closest("pre, code-block, .code-block-decoration, executable-code, code-execution")) return false;
      return TurnAndThoughtInspector._isElementVisible(b);
    });
    return btns.length > 0;
  }

  /** Detects explicit non-code turn or snackbar errors while ignoring code blocks, HUD, and long prose. */
  static detectExplicitTurnError(responseEl, visibleText = "", isLastTurn = false, doc = null) {
    if (responseEl && typeof responseEl.querySelectorAll === "function") {
      const errNodes = Array.from(responseEl.querySelectorAll(TURN_ALERT_QUERY_SEL)).filter((el) => {
        if (TurnAndThoughtInspector._isGemxInjected(el)) return false;
        if (typeof el.closest === "function" && el.closest(EXCLUDED_TURN_ALERT_ANCESTOR_SEL)) return false;
        return TurnAndThoughtInspector._isElementVisible(el);
      });
      for (const node of errNodes) {
        const t = (node.textContent || "").replace(/\s+/g, " ").trim();
        if (t && t.length <= 260 && ALERT_ERROR_TEXT_RE.test(t)) return t;
      }
    }

    if (isLastTurn && doc && typeof doc.querySelectorAll === "function") {
      const outsideAlerts = Array.from(doc.querySelectorAll(OUTSIDE_ALERT_QUERY_SEL)).filter((el) => {
        if (TurnAndThoughtInspector._isGemxInjected(el)) return false;
        if (typeof el.closest === "function" && el.closest(EXCLUDED_OUTSIDE_ALERT_ANCESTOR_SEL)) return false;
        return TurnAndThoughtInspector._isElementVisible(el);
      });
      for (const alertEl of outsideAlerts) {
        const st = (alertEl.textContent || "").replace(/\s+/g, " ").trim();
        if (st && st.length <= 300 && ALERT_ERROR_TEXT_RE.test(st)) return st;
      }
    }

    const clean = String(visibleText || "").trim();
    const maxRefusalChars = GeminiPageStateMonitor.MAX_REFUSAL_CHARS || 300;
    if (clean && clean.length < maxRefusalChars && !TurnAndThoughtInspector._turnHasCodeElementsOrFences(responseEl, clean) && SHORT_REFUSAL_TEXT_RE.test(clean)) {
      return clean.replace(/\s+/g, " ");
    }
    return null;
  }

  static _collectChipTextSegments(rootClone) {
    const segments = [];
    if (!rootClone) return segments;
    const pushClean = (raw) => {
      const s = String(raw || "").replace(/\u00a0/g, " ").trim();
      if (s) segments.push(s);
    };
    if (rootClone.childNodes && typeof rootClone.childNodes[Symbol.iterator] === "function") {
      const walkDom = (node) => {
        if (!node) return;
        if (node.nodeType === 3) { pushClean(node.nodeValue); return; }
        for (const ch of node.childNodes || []) walkDom(ch);
      };
      walkDom(rootClone);
      return segments;
    }
    if (Array.isArray(rootClone.children)) {
      const walkMock = (node) => {
        if (!node) return;
        if (typeof node._ownText === "string" && node._ownText.trim()) pushClean(node._ownText);
        else if (!node.children || node.children.length === 0) { pushClean(node.textContent); return; }
        for (const ch of node.children || []) walkMock(ch);
      };
      walkMock(rootClone);
      return segments;
    }
    for (const line of String(rootClone.textContent || "").split("\n")) pushClean(line);
    return segments;
  }

  static _extractSingleChipMeta(chip, doc = globalThis.document) {
    if (!chip) return { name: "", approxBytes: 0 };
    const attrNodes = [chip, ...(typeof chip.querySelectorAll === "function" ? Array.from(chip.querySelectorAll("*")) : [])];
    const attrValues = [];
    for (const node of attrNodes) {
      if (!node || typeof node.getAttribute !== "function") continue;
      for (const attr of ["data-file-name", "data-filename", "title", "aria-label", "mattooltip", "alt"]) {
        const val = (node.getAttribute(attr) || "").trim();
        if (val) attrValues.push(val);
      }
      const descBy = (node.getAttribute("aria-describedby") || "").trim();
      if (descBy && doc && typeof doc.getElementById === "function") {
        for (const id of descBy.split(/\s+/).filter(Boolean)) {
          const tip = doc.getElementById(id);
          if (tip?.textContent) attrValues.push(tip.textContent.trim());
        }
      }
    }

    let workingRoot = chip;
    if (typeof chip.cloneNode === "function") {
      workingRoot = chip.cloneNode(true);
      workingRoot.querySelectorAll?.(CHIP_REMOVE_NOISE_SEL)?.forEach((n) => n.remove());
    }

    const segments = TurnAndThoughtInspector._collectChipTextSegments(workingRoot);
    let approxBytes = 0;
    for (const seg of [...segments, ...attrValues]) {
      if (/^\d[\d,]*(?:\.\d+)?\s*(?:bytes|[kmgt]?b)$/i.test(seg.trim())) {
        approxBytes = TurnAndThoughtInspector.parseCompactSizeBytes(seg);
        if (approxBytes > 0) break;
      }
    }

    for (const rawAttr of attrValues) {
      const m = rawAttr.match(EXPLICIT_FILENAME_WITH_EXT_RE);
      if (m && m[1]) {
        const base = m[1].split("/").pop().trim();
        if (base && !base.includes("\u2026") && !base.includes("...")) return { name: base, approxBytes };
      }
    }

    let extFromBadge = "";
    for (const seg of segments) {
      const lowSeg = seg.toLowerCase();
      if ((lowSeg === "plain text" || lowSeg === "text") && !extFromBadge) extFromBadge = ".txt";
      else if (CHIP_BADGE_EXT_MAP[lowSeg] && !extFromBadge) extFromBadge = CHIP_BADGE_EXT_MAP[lowSeg];
    }

    const tokens = [];
    for (const seg of segments) {
      if (/^\d[\d,]*(?:\.\d+)?\s*(?:bytes|[kmgt]?b)$/i.test(seg.trim())) continue;
      const cleanedSeg = seg.replace(/^(?:Remove|Delete|Preview|Open)\s+/i, "").trim();
      for (const part of cleanedSeg.split(/\s+/)) {
        const tok = part.replace(/^["'([\]]+|["')[\],;:]+$/g, "").trim();
        if (tok) tokens.push(tok);
      }
    }

    for (const tok of tokens) {
      const m = tok.match(EXPLICIT_FILENAME_WITH_EXT_RE);
      if (m && m[1]) return { name: m[1].split("/").pop().trim(), approxBytes };
      const lowTok = tok.toLowerCase();
      if (CHIP_BADGE_EXT_MAP[lowTok] && !extFromBadge) extFromBadge = CHIP_BADGE_EXT_MAP[lowTok];
    }

    const stemCandidates = tokens.filter((tok) => {
      const low = tok.toLowerCase();
      return !CHIP_BADGE_EXT_MAP[low] && !CHIP_UI_NOISE_WORDS.has(low) && !SIZE_TOKEN_RE.test(low) && /[A-Za-z0-9]/.test(tok);
    });
    const chosenStemRaw = stemCandidates.find((t) => /[A-Za-z]/.test(t)) || stemCandidates[0] || "";
    const chosenStem = chosenStemRaw.split("/").pop().trim();
    if (!chosenStem) return { name: "", approxBytes };
    if (KNOWN_EXTENSIONLESS_RE.test(chosenStem)) return { name: chosenStem, approxBytes };
    if (extFromBadge && !chosenStem.toLowerCase().endsWith(extFromBadge)) return { name: chosenStem + extFromBadge, approxBytes };
    return { name: chosenStem, approxBytes };
  }

  /** Extracts ordered attachment chip {name, approxBytes} metadata from a user-query element. */
  static extractUserAttachmentMeta(userEl, doc = globalThis.document) {
    if (!userEl || typeof userEl.querySelectorAll !== "function") return [];
    const metas = [];
    for (const chip of TurnAndThoughtInspector.filterTopLevelElements(userEl.querySelectorAll(USER_CHIP_SEL))) {
      if (TurnAndThoughtInspector._isGemxInjected(chip)) continue;
      const meta = TurnAndThoughtInspector._extractSingleChipMeta(chip, doc);
      if (meta.name) metas.push(meta);
    }
    return metas;
  }

  /** Extracts ordered attachment chip filenames from a user-query element. */
  static extractUserAttachmentNames(userEl, doc = globalThis.document) {
    return TurnAndThoughtInspector.extractUserAttachmentMeta(userEl, doc).map((m) => m.name);
  }

  static _serializePromptList(listEl, listTag, depth = 0) {
    let orderedIdx = Math.max(1, Number(listEl?.getAttribute?.("start")) || 1) - 1;
    const lines = [];
    for (const item of Array.from(listEl?.children || [])) {
      const iTag = String(item?.tagName || "").toUpperCase();
      if (iTag === "UL" || iTag === "OL") {
        const sub = TurnAndThoughtInspector._serializePromptList(item, iTag, depth + 1).trimEnd();
        if (sub) lines.push(sub);
        continue;
      }
      if (iTag !== "LI") continue;
      const dataList = String(item.getAttribute?.("data-list") || "").toLowerCase();
      const isBullet = dataList ? dataList === "bullet" : listTag === "UL";
      if (isBullet) orderedIdx = 0;
      const mInd = String(item.className || item.getAttribute?.("class") || "").match(/\bql-indent-(\d+)\b/);
      const effDepth = mInd ? Number(mInd[1]) : depth;
      const marker = isBullet ? "- " : `${Number(item.getAttribute?.("value")) || ++orderedIdx}. `;
      const kids = item.childNodes?.length ? Array.from(item.childNodes) : (item.children || []);
      const own = kids.length
        ? ((!item.childNodes && item._ownText ? String(item._ownText) : "") +
            kids.filter((c) => !/^(?:UL|OL)$/i.test(c?.tagName || "")).map((c) => TurnAndThoughtInspector._serializePromptSubtree(c, effDepth)).join("")).trim()
        : String(item.textContent || "").trim();
      lines.push(`${"  ".repeat(Math.max(0, effDepth))}${marker}${own}`);
      for (const sub of item.children || []) {
        const sTag = String(sub?.tagName || "").toUpperCase();
        if (sTag === "UL" || sTag === "OL") {
          const nested = TurnAndThoughtInspector._serializePromptList(sub, sTag, effDepth + 1).trimEnd();
          if (nested) lines.push(nested);
        }
      }
    }
    return lines.length ? `${lines.join("\n")}\n` : "";
  }

  static _serializePromptSubtree(node, listDepth = 0) {
    if (!node) return "";
    if (node.nodeType === 3) return String(node.nodeValue || "");
    if (node.nodeType !== undefined && node.nodeType !== 1) return "";
    const tag = String(node.tagName || "").toUpperCase();
    if (tag === "BR") return "\n";
    if (tag === "UL" || tag === "OL") return TurnAndThoughtInspector._serializePromptList(node, tag, listDepth);
    const hasChildNodes = Boolean(node.childNodes && node.childNodes.length > 0);
    const rawKids = hasChildNodes
      ? Array.from(node.childNodes)
      : Array.isArray(node.children) && node.children.length > 0
      ? [...(node._ownText ? [{ nodeType: 3, nodeValue: String(node._ownText) }] : []), ...node.children]
      : null;
    if (!rawKids) return String(node.textContent || "");
    let out = "";
    for (const ch of rawKids) {
      const chTag = ch?.nodeType === 1 || ch?.nodeType === undefined ? String(ch?.tagName || "").toUpperCase() : "";
      const isBlock = /^(?:P|DIV|LI|PRE|BLOCKQUOTE|SECTION|ARTICLE|TR|UL|OL|H[1-6])$/.test(chTag);
      const seg = TurnAndThoughtInspector._serializePromptSubtree(ch, listDepth);
      if (isBlock) {
        if (out && !out.endsWith("\n")) out += "\n";
        out += seg;
        if (out && !out.endsWith("\n")) out += "\n";
      } else {
        out += seg;
      }
    }
    return out;
  }

  /** Extracts clean user prompt text preserving block newlines and lists while stripping UI chrome. */
  static extractUserPromptText(userEl) {
    if (!userEl) return "";
    let raw = "";
    if (typeof userEl.cloneNode === "function") {
      const clone = userEl.cloneNode(true);
      const chromeSel =
        USER_CHIP_SEL +
        ', user-avatar, .user-avatar, .query-avatar, [data-test-id*="avatar" i], img, svg, .ql-ui' +
        ", mat-icon, .material-icons, .google-symbols, button, .cdk-visually-hidden, .visually-hidden, .sr-only, script, style, #wmc-gemx-root, [data-gemx-injected]";
      clone.querySelectorAll?.(chromeSel)?.forEach((n) => {
        if (!n.querySelector?.(".query-text, .user-query-text")) n.remove();
      });
      clone.querySelectorAll?.("h1, h2, h3, h4, h5, h6, span")?.forEach((n) => {
        if ((!n.children || n.children.length === 0) && /^you[ \t]+said[ \t]*:?$/i.test(String(n.textContent || "").trim())) {
          n.remove();
        }
      });
      raw = TurnAndThoughtInspector._serializePromptSubtree(clone);
    } else {
      raw = String(userEl.textContent || "");
    }
    return raw
      .replace(/[\u200b\ufeff]/g, "")
      .replace(/\u00a0/g, " ")
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/^(?:[ \t]*(?:#{1,6}[ \t]+)?you[ \t]+said[ \t]*:?[ \t]*(?:\n+|$))+/i, "")
      .replace(CITATION_BADGE_LINE_RE, "")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^(?:[ \t]*\n)+/, "")
      .replace(/^[ \t]+(?!(?:[-*+]|\d+\.)\s)/, "")
      .trimEnd();
  }

  /** Summarizes the first meaningful line(s) of promptText for TOC display. */
  static summarizePromptPreview(promptText = "", maxChars = 68) {
    const lines = String(promptText || "").split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return "(Attachment-only turn)";
    let first = lines[0];
    const gearOnlyRe = new RegExp("^\\[(?:HIGH|MED|LOW|NONE)\\]" + END, "i");
    if (gearOnlyRe.test(first) && lines.length > 1) first = first + " " + lines[1];
    return first.length > maxChars ? first.slice(0, maxChars - 1) + "\u2026" : first;
  }

  /** Inspects model-thoughts containers, completed duration labels, spinners, and active thinking state. */
  static inspectThinkingSection(responseEl, opts = {}) {
    if (!responseEl || typeof responseEl.querySelectorAll !== "function") {
      return {
        present: false, expanded: false, isThinkingActive: false, completedDuration: false,
        headerLabel: "", durationSec: null, thoughtChars: 0, thoughtTokens: 0,
        stepHeadings: [], hasMoreMenuButton: false,
      };
    }
    const isCodeAnc = (n) => typeof n.closest === "function" && Boolean(n.closest("pre, code, code-block"));
    const ariaBusySelf = typeof responseEl.getAttribute === "function" && responseEl.getAttribute("aria-busy") === "true";
    const ariaBusyChild = Array.from(responseEl.querySelectorAll('[aria-busy="true"]')).some(
      (bn) => !TurnAndThoughtInspector._isGemxInjected(bn) && !isCodeAnc(bn)
    );
    const hasProgressSpinner = Array.from(responseEl.querySelectorAll(PROGRESS_SPINNER_SEL)).some(
      (sp) => !TurnAndThoughtInspector._isGemxInjected(sp) && !isCodeAnc(sp) && TurnAndThoughtInspector._isElementVisible(sp)
    );
    const containers = TurnAndThoughtInspector.filterTopLevelElements(
      responseEl.querySelectorAll(THOUGHT_CONTAINER_SEL)
    ).filter((c) => !TurnAndThoughtInspector._isGemxInjected(c));

    let thoughtText = "";
    let headerLabel = "";
    let expanded = false;
    const stepHeadings = [];
    for (const c of containers) {
      const hdr = typeof c.querySelector === "function" ? c.querySelector('.thoughts-header, button, summary, [role="button"]') : null;
      if (hdr && !headerLabel) {
        headerLabel = (hdr.textContent || "").replace(/\s+/g, " ").trim();
        if (typeof hdr.getAttribute === "function") expanded = hdr.getAttribute("aria-expanded") === "true";
      }
      const fullTxt = (c.textContent || "").trim();
      if (!headerLabel && fullTxt) {
        const firstLine = fullTxt.split("\n").map((l) => l.trim()).find(Boolean);
        if (firstLine && GeminiPageStateMonitor.hasCompletedThoughtDurationLabel(firstLine)) headerLabel = firstLine.slice(0, 120);
      }
      const bodyOnly = headerLabel && fullTxt.startsWith(headerLabel) ? fullTxt.slice(headerLabel.length).trim() : fullTxt;
      thoughtText += (thoughtText ? "\n" : "") + bodyOnly;
      for (const strong of typeof c.querySelectorAll === "function" ? c.querySelectorAll("strong, b, h3, h4") : []) {
        const st = (strong.textContent || "").replace(/\s+/g, " ").trim();
        if (st && st.length >= 3 && st.length <= 90 && !stepHeadings.includes(st)) stepHeadings.push(st);
      }
    }

    const helperSec = HarvestSettlementThinkingHelper.parseThoughtDurationSec(headerLabel);
    const secMatch = helperSec === null ? headerLabel.match(DURATION_SEC_RE) : null;
    const minMatch = helperSec === null && !secMatch ? headerLabel.match(DURATION_MIN_RE) : null;
    const durationSec = helperSec ?? (secMatch ? parseFloat(secMatch[1]) : minMatch ? parseFloat(minMatch[1]) * 60 : null);
    const thoughtChars = thoughtText.length;
    if (thoughtChars > 40) expanded = true;

    const cleanVisible =
      typeof opts.visibleText === "string" ? opts.visibleText
      : opts.visibleChars === undefined ? TurnAndThoughtInspector.extractCleanText(responseEl) : "";
    const visibleChars = opts.visibleChars !== undefined ? Number(opts.visibleChars) || 0 : cleanVisible.length;
    const stopVisible = Boolean(opts.stopVisible);
    const hasActionBar =
      opts.hasBottomActionBar !== undefined && opts.hasBottomActionBar !== null
        ? Boolean(opts.hasBottomActionBar)
        : Boolean(TurnAndThoughtInspector.hasBottomActionBar(responseEl));
    const hasExplicitError =
      opts.hasExplicitError !== undefined
        ? Boolean(opts.hasExplicitError)
        : Boolean(TurnAndThoughtInspector.detectExplicitTurnError(responseEl, cleanVisible, Boolean(opts.isLastTurn), opts.doc || null));

    const ariaBusy = Boolean(ariaBusySelf || ariaBusyChild);
    let stalledMs = 0;
    if (opts.stalledMs !== undefined && Number.isFinite(Number(opts.stalledMs))) {
      stalledMs = Math.max(0, Number(opts.stalledMs));
    } else if (THOUGHT_STALL_MAP) {
      const nowMs = opts.nowMs !== undefined && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
      if (containers.length > 0 && !hasActionBar && !ariaBusy && !hasProgressSpinner) {
        const prev = THOUGHT_STALL_MAP.get(responseEl);
        if (prev && prev.headerLabel === headerLabel && prev.thoughtChars === thoughtChars && prev.visibleChars === visibleChars) {
          stalledMs = Math.max(0, nowMs - prev.sinceMs);
        } else {
          THOUGHT_STALL_MAP.set(responseEl, { headerLabel, thoughtChars, visibleChars, sinceMs: nowMs });
        }
      } else {
        THOUGHT_STALL_MAP.delete(responseEl);
      }
    }

    const activityVerdict = GeminiPageStateMonitor.evaluateThinkingActivity({
      hasThoughtsContainer: containers.length > 0, thoughtHeaderText: headerLabel,
      hasBottomActionBar: hasActionBar, ariaBusy, hasProgressSpinner,
      visibleChars, stopVisible, hasExplicitError, stalledMs,
    });
    const moreBtn = CdkThinkingProbe.findMoreMenuButton(responseEl);

    return {
      present: containers.length > 0, expanded,
      isThinkingActive: Boolean(activityVerdict.thinkingActive),
      completedDuration: Boolean(activityVerdict.completedDuration),
      headerLabel, durationSec: Number.isFinite(durationSec) ? durationSec : null,
      thoughtChars, thoughtTokens: GemxConfig.estimateTokensForText(thoughtText, false),
      stepHeadings: stepHeadings.slice(0, 12), hasMoreMenuButton: Boolean(moreBtn),
    };
  }

  /** Expands or reveals hidden thinking steps on responseEl via header button or More menu. */
  static async revealThinkingViaMoreMenu(responseEl, doc = globalThis.document, opts = {}) {
    if (!responseEl || !doc) return false;
    const thoughtBtn =
      HarvestSettlementThinkingHelper.findInlineThoughtToggle(responseEl) ||
      responseEl.querySelector?.('model-thoughts button, .thoughts-header button, [data-test-id*="thought" i] button');
    if (thoughtBtn && typeof thoughtBtn.click === "function") {
      thoughtBtn.click();
      return true;
    }
    const res = await CdkThinkingProbe.openMoreMenuAndFindThinking(responseEl, doc, opts);
    return Boolean(res.opened);
  }

  /** Extracts top-level pre/code-block payloads and Mode B channel metadata from responseEl. */
  static extractCaptureBlocks(responseEl, turnNumber = 1) {
    if (!responseEl || typeof responseEl.querySelectorAll !== "function") return [];
    const rawPreEls = Array.from(responseEl.querySelectorAll("code-block pre, pre")).filter((el) => {
      if (TurnAndThoughtInspector._isGemxInjected(el)) return false;
      return !(typeof el.closest === "function" && el.closest('model-thoughts, .thoughts-container, [data-test-id*="thought" i]'));
    });
    const topPreEls = TurnAndThoughtInspector.filterTopLevelElements(rawPreEls);
    const blocks = [];
    topPreEls.forEach((preEl, idx) => {
      const codeNode = (typeof preEl.querySelector === "function" && preEl.querySelector("code")) || preEl;
      const rawCode = (codeNode.textContent || "").replace(/\u00a0/g, " ").trim();
      if (!rawCode) return;
      const meta = GemxConfig.inspectCapturePayload(rawCode);
      const chs = Array.isArray(meta.channels) ? meta.channels : [];
      const isEmailOnlyBlock = Boolean(
        meta.isEmailOnlyBlock ?? (chs.length > 0 && chs.every((c) => c === "EMAIL_READ" || c === "EMAIL_DRAFT"))
      );
      blocks.push({
        ...meta,
        blockId: "t" + turnNumber + "-b" + (idx + 1) + "-" + GemxConfig.fnv1aHex(rawCode),
        turnNumber, indexInTurn: idx + 1,
        containerEl: (typeof preEl.closest === "function" && preEl.closest("code-block")) || preEl,
        preEl, rawText: rawCode, lineCount: rawCode.split("\n").length, byteCount: GemxConfig.utf8ByteLength(rawCode),
        isCaptureBlock: meta.isCaptureBlock, isProbeBlock: meta.isProbeBlock,
        hasPatchBlock: Boolean(meta.hasPatchBlock), hasReadBlock: Boolean(meta.hasReadBlock),
        isReadOnlyDiscoveryBlock: Boolean(meta.isReadOnlyDiscoveryBlock),
        hasAttachBlock: Boolean(meta.hasAttachBlock), isAttachOnlyBlock: Boolean(meta.isAttachOnlyBlock),
        hasSprintBlock: Boolean(meta.hasSprintBlock), isSprintOnlyBlock: Boolean(meta.isSprintOnlyBlock),
        hasSprintUpdateBlock: Boolean(meta.hasSprintUpdateBlock),
        hasEmailReadBlock: Boolean(meta.hasEmailReadBlock), isEmailReadOnlyBlock: Boolean(meta.isEmailReadOnlyBlock),
        hasEmailDraftBlock: Boolean(meta.hasEmailDraftBlock), isEmailDraftOnlyBlock: Boolean(meta.isEmailDraftOnlyBlock),
        isEmailOnlyBlock,
        readPayloads: Array.isArray(meta.readPayloads) ? meta.readPayloads : [],
        readPaths: Array.isArray(meta.readPaths) ? meta.readPaths : [],
        attachPayloads: Array.isArray(meta.attachPayloads) ? meta.attachPayloads : [],
        sprintPayloads: Array.isArray(meta.sprintPayloads) ? meta.sprintPayloads : [],
        sprintUpdatePayloads: Array.isArray(meta.sprintUpdatePayloads) ? meta.sprintUpdatePayloads : [],
        emailReadPayloads: Array.isArray(meta.emailReadPayloads) ? meta.emailReadPayloads : [],
        emailDraftPayloads: Array.isArray(meta.emailDraftPayloads) ? meta.emailDraftPayloads : [],
        channels: chs, filePaths: meta.filePaths,
        patchPaths: Array.isArray(meta.patchPaths) ? meta.patchPaths : [],
        fileParts: Array.isArray(meta.fileParts) ? meta.fileParts : [],
        hasIncompletePart: meta.hasIncompletePart, shouldRunTests: GemxConfig.shouldRunTestsForCapture(meta),
        allTagsClosed: meta.allTagsClosed, unclosedTag: meta.unclosedTag,
      });
    });
    return blocks;
  }

  /** Scans the Gemini conversation DOM into structured turn descriptors with O(1) settled-turn caching. */
  static inspectConversationDom(doc = globalThis.document, opts = {}) {
    if (!doc || typeof doc.querySelectorAll !== "function") return [];
    if (!(TurnAndThoughtInspector._settledTurnCache instanceof WeakMap) && typeof WeakMap === "function") {
      TurnAndThoughtInspector._settledTurnCache = new WeakMap();
    }
    const settledCache = TurnAndThoughtInspector._settledTurnCache || null;
    const userEls = TurnAndThoughtInspector.filterTopLevelElements(doc.querySelectorAll(USER_TURN_SEL));
    const primaryResponses = TurnAndThoughtInspector.filterTopLevelElements(doc.querySelectorAll("model-response"));
    const responseEls = primaryResponses.length > 0 ? primaryResponses : TurnAndThoughtInspector.filterTopLevelElements(doc.querySelectorAll(MODEL_TURN_SEL));
    const stopSelectors =
      'button[aria-label*="Stop response" i], button[aria-label*="Stop generating" i], button[aria-label*="Stop" i], button.stop-button, [data-test-id="stop-button"]';
    let anyStreaming = false;
    const stopCandidates = typeof doc.querySelectorAll === "function" ? Array.from(doc.querySelectorAll(stopSelectors)) : [];
    if (stopCandidates.length > 0) {
      anyStreaming = stopCandidates.some((btn) => !TurnAndThoughtInspector._isGemxInjected(btn) && TurnAndThoughtInspector._isElementVisible(btn));
    } else if (typeof doc.querySelector === "function") {
      const singleStop = doc.querySelector(stopSelectors);
      anyStreaming = Boolean(singleStop && !TurnAndThoughtInspector._isGemxInjected(singleStop) && TurnAndThoughtInspector._isElementVisible(singleStop));
    }
    const turnCount = Math.max(userEls.length, responseEls.length), turns = [];
    for (let i = 0; i < turnCount; i++) {
      const turnNumber = i + 1, isLast = i === turnCount - 1;
      const userEl = userEls[i] || null, responseEl = responseEls[i] || null;
      const respTextLen = responseEl ? String(responseEl.textContent || "").length : -1;
      const userTextLen = userEl ? String(userEl.textContent || "").length : -1;
      const hasActionBar = TurnAndThoughtInspector.hasBottomActionBar(responseEl);
      if (!isLast && responseEl && hasActionBar === true && settledCache && !opts.bypassCache) {
        const cached = settledCache.get(responseEl);
        if (
          cached && cached.turnNumber === turnNumber && cached.userEl === userEl &&
          cached.respTextLen === respTextLen && cached.userTextLen === userTextLen && cached.hasBottomActionBar === true
        ) {
          turns.push({ ...cached.descriptor, turnNumber, isStreaming: false });
          continue;
        }
      }
      const attachedChipHints = TurnAndThoughtInspector.extractUserAttachmentMeta(userEl, doc);
      const attachedChips = attachedChipHints.map((m) => m.name);
      const promptText = TurnAndThoughtInspector.extractUserPromptText(userEl);
      const promptGear = GemxConfig.parsePromptGearTag(promptText);
      const stopVisible = Boolean(isLast && anyStreaming);
      const { visibleText, proseOnlyText, proseNoInlineCode } = TurnAndThoughtInspector._extractResponseTexts(responseEl, {
        streaming: stopVisible, nowMs: opts.nowMs, streamCloneThrottleMs: opts.streamCloneThrottleMs, bypassCache: opts.bypassCache,
      });
      const candidateErr = stopVisible ? null : TurnAndThoughtInspector.detectExplicitTurnError(responseEl, visibleText, isLast, doc);
      const thinking = TurnAndThoughtInspector.inspectThinkingSection(responseEl, {
        visibleText, visibleChars: visibleText.length, stopVisible, hasBottomActionBar: hasActionBar,
        hasExplicitError: Boolean(candidateErr), isLastTurn: isLast, doc,
        nowMs: opts.nowMs, stalledMs: isLast ? opts.stalledMs : undefined,
      });
      const captureBlocks = TurnAndThoughtInspector.extractCaptureBlocks(responseEl, turnNumber);
      const preCodeProse = FailedTurnRecoveryTracker.extractPreCodeProse(proseOnlyText);
      const isActivelyStreaming = Boolean(isLast && (anyStreaming || Boolean(thinking && thinking.isThinkingActive)));
      const explicitErrorText = isActivelyStreaming ? null : candidateErr;
      const hasCodeDominance = captureBlocks.reduce((acc, b) => acc + b.rawText.length, 0) > visibleText.length * 0.5;
      const visibleOutputTokens = GemxConfig.estimateTokensForText(visibleText, hasCodeDominance);
      const telemetry = GemxConfig.parseTelemetryFooter(proseOnlyText, { plainTextNoInlineCode: proseNoInlineCode });
      const totalTurnGenTokens = thinking.thoughtTokens + visibleOutputTokens;
      const hasKvPad = /\[WMC-KV-PAD\b/i.test(promptText), hasKvChallenge = /\[WMC-KV\s+t=/i.test(promptText);
      const descriptor = {
        turnNumber, userEl, responseEl, attachedChips, attachedChipHints, promptText,
        promptChars: promptText.length, promptPreview: TurnAndThoughtInspector.summarizePromptPreview(promptText),
        promptGear, thinking, captureBlocks, rawVisibleText: visibleText, proseOnlyText, preCodeProse,
        hasBottomActionBar: hasActionBar, explicitErrorText, visibleOutputChars: visibleText.length,
        visibleOutputTokens, totalTurnGenTokens, hasKvPad, hasKvChallenge,
        outputCeilingPct: Number(((totalTurnGenTokens / GemxConfig.CONTEXT.MAX_TURN_OUTPUT_TOKENS) * 100).toFixed(1)),
        telemetry, isStreaming: isActivelyStreaming,
      };
      if (!isLast && responseEl && hasActionBar === true && !isActivelyStreaming && settledCache) {
        settledCache.set(responseEl, { turnNumber, userEl, respTextLen, userTextLen, hasBottomActionBar: true, descriptor });
      }
      turns.push(descriptor);
    }
    return turns;
  }
}
