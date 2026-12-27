/** Sanitizes harvested turn Markdown by stripping attachment-chip labels and preserving Python dunders. */

const ATTACHMENT_CHIP_SEL = [
  "file-preview-chip",
  "uploader-file-preview",
  "user-query-file-preview",
  "file-chip",
  "attachment-chip",
  ".file-preview-chip",
  ".file-chip",
  ".attachment-chip",
  ".uploader-file-preview-container",
  "[data-test-id*='file-chip' i]",
  "[data-test-id*='attachment-chip' i]",
  "[data-test-id*='uploaded-file' i]",
].join(", ");

const UNAMBIGUOUS_DUNDERS = new Set([
  "init", "getattr", "setattr", "delattr", "getattribute", "slots", "imports",
  "post_init", "getitem", "setitem", "delitem", "repr", "qualname", "annotations",
  "builtins", "subclasses", "mro", "aenter", "aexit", "truediv", "floordiv",
  "deepcopy", "getstate", "setstate", "orig_bases", "type_params", "radd", "rsub",
  "rmul", "iadd", "isub", "imul", "iter", "aiter", "anext", "fspath", "sizeof",
  "reduce", "reduce_ex", "subclasscheck", "instancecheck", "init_subclass",
  "set_name", "class_getitem", "missing", "reversed", "contains", "matmul",
  "divmod", "lshift", "rshift", "invert", "trunc", "dict", "weakref", "bases",
  "module", "package", "spec", "loader", "cached", "future", "debug", "version",
]);

const CONTEXTUAL_DUNDERS = new Set([
  "all", "name", "main", "file", "path", "str", "bytes", "bool", "len", "next",
  "call", "new", "del", "enter", "exit", "eq", "ne", "lt", "le", "gt", "ge",
  "hash", "dir", "doc", "class", "format", "copy", "add", "sub", "mul",
]);

const FENCE_RE = /^[ \t]*(`{3,6}|~{3,6})/;
const CHIP_SIZE_BADGE_RE = /^(?:[A-Za-z0-9_.-]+\.(?:txt|md|py|js|json|csv|pdf|png|jpg|jpeg|m4a|mp3|wav|zip|html|css|yml|yaml|toml|sh|dot))(?:\s*(?:\(|\[)?\s*\d+(?:\.\d+)?\s*(?:B|KB|MB|GB)\s*(?:\)|\])?)?$/i;

/** Strips non-prose attachment chips and repairs bold-corrupted Python dunder identifiers. */
export class MarkdownTurnSanitizer {
  static ATTACHMENT_CHIP_SELECTOR = ATTACHMENT_CHIP_SEL;

  /** Returns true when node is a non-prose Gemini attachment-chip DOM element. */
  static isAttachmentChipElement(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.matches === "function") {
      try {
        if (node.matches(ATTACHMENT_CHIP_SEL)) return true;
      } catch (_) {}
    }
    const tag = String(node.tagName || "").toUpperCase();
    if (/^(?:FILE-PREVIEW-CHIP|UPLOADER-FILE-PREVIEW|USER-QUERY-FILE-PREVIEW|FILE-CHIP|ATTACHMENT-CHIP)$/.test(tag)) {
      return true;
    }
    const cls = String(node.className || "").toLowerCase();
    const tid = String(node.getAttribute?.("data-test-id") || "").toLowerCase();
    return /\b(?:file-preview-chip|file-chip|attachment-chip)\b/.test(cls) || /file-chip|attachment-chip|uploaded-file/.test(tid);
  }

  /** Removes non-prose attachment-chip DOM nodes from a cloned turn container in place. */
  static stripAttachmentChipNodes(rootClone) {
    if (!rootClone || typeof rootClone.querySelectorAll !== "function") return 0;
    let removed = 0;
    const nodes = Array.from(rootClone.querySelectorAll(ATTACHMENT_CHIP_SEL));
    for (const node of nodes) {
      if (typeof node?.remove === "function") {
        node.remove();
        removed += 1;
      }
    }
    return removed;
  }

  /** Formats inline strong/bold text, preserving Python dunder identifiers when bold-corrupted. */
  static formatInlineBold(innerText = "", prevText = "", nextText = "") {
    const trimmed = String(innerText || "").trim();
    if (!trimmed) return "";
    if (MarkdownTurnSanitizer._shouldRestoreDunder(trimmed, prevText, nextText, false)) {
      return `__${trimmed}__`;
    }
    return `**${trimmed}**`;
  }

  /** Strips standalone attachment-chip filename lines outside fenced code blocks. */
  static stripAttachmentChipLines(markdown = "", chipNames = []) {
    const text = String(markdown || "");
    if (!text) return "";
    const normalizedChips = MarkdownTurnSanitizer._buildChipMatchSet(chipNames);
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let fenceCh = "";
    let fenceLen = 0;
    for (const line of lines) {
      const mFence = line.match(FENCE_RE);
      if (mFence) {
        const tok = mFence[1];
        if (!fenceCh) {
          fenceCh = tok[0];
          fenceLen = tok.length;
        } else if (tok[0] === fenceCh && tok.length >= fenceLen && line.trim() === tok) {
          fenceCh = "";
          fenceLen = 0;
        }
        out.push(line);
        continue;
      }
      if (!fenceCh && MarkdownTurnSanitizer._isStandaloneChipLine(line, normalizedChips)) continue;
      out.push(line);
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /** Restores bold-corrupted Python dunders (**init** -> __init__) outside fences and inline code. */
  static restoreDunderIdentifiers(markdown = "") {
    const text = String(markdown || "");
    if (!text || !text.includes("**")) return text;
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let fenceCh = "";
    let fenceLen = 0;
    for (const line of lines) {
      const mFence = line.match(FENCE_RE);
      if (mFence) {
        const tok = mFence[1];
        if (!fenceCh) {
          fenceCh = tok[0];
          fenceLen = tok.length;
        } else if (tok[0] === fenceCh && tok.length >= fenceLen && line.trim() === tok) {
          fenceCh = "";
          fenceLen = 0;
        }
        out.push(line);
        continue;
      }
      out.push(fenceCh ? line : MarkdownTurnSanitizer._restoreLineDunders(line));
    }
    return out.join("\n");
  }

  /** Runs attachment-chip line stripping and Python dunder restoration on serialized Markdown. */
  static sanitizeResponseMarkdown(markdown = "", opts = {}) {
    const chips = Array.isArray(opts.chipNames) ? opts.chipNames : [];
    const stripped = MarkdownTurnSanitizer.stripAttachmentChipLines(markdown, chips);
    return MarkdownTurnSanitizer.restoreDunderIdentifiers(stripped);
  }

  static _buildChipMatchSet(chipNames = []) {
    const set = new Set();
    for (const item of Array.isArray(chipNames) ? chipNames : []) {
      const raw = typeof item === "string" ? item : item?.filename || item?.name || "";
      const norm = String(raw).trim().toLowerCase();
      if (!norm) continue;
      set.add(norm);
      if (norm.endsWith(".txt")) set.add(norm.slice(0, -4));
    }
    return set;
  }

  static _isStandaloneChipLine(line, chipSet) {
    const trimmed = String(line || "").trim();
    if (!trimmed || trimmed.length > 160) return false;
    const clean = trimmed.replace(/^[*_]+|[*_]+$/g, "").trim();
    const low = clean.toLowerCase();
    if (chipSet.has(low)) return true;
    const withoutSize = low.replace(/\s*(?:\(|\[)?\s*\d+(?:\.\d+)?\s*(?:b|kb|mb|gb)\s*(?:\)|\])?$/i, "").trim();
    if (withoutSize && chipSet.has(withoutSize)) return true;
    if (chipSet.size === 0 && CHIP_SIZE_BADGE_RE.test(clean) && /\d+(?:\.\d+)?\s*(?:B|KB|MB|GB)\s*(?:\)|\])?$/i.test(clean)) {
      return true;
    }
    return false;
  }

  static _restoreLineDunders(line) {
    if (!line.includes("**")) return line;
    const segments = line.split(/(`+[^`]*`+)/g);
    let lineHasDunder = /__[a-z][a-z0-9_]*__/.test(line);
    const firstPass = segments.map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg.replace(/\*\*([a-z][a-z0-9_]{1,20})\*\*/g, (full, word, offset, str) => {
        const prev = str.slice(Math.max(0, offset - 20), offset);
        const next = str.slice(offset + full.length, offset + full.length + 12);
        if (MarkdownTurnSanitizer._shouldRestoreDunder(word, prev, next, lineHasDunder)) {
          lineHasDunder = true;
          return `__${word}__`;
        }
        return full;
      });
    });
    return firstPass.join("");
  }

  static _shouldRestoreDunder(word, prevText, nextText, lineHasDunder) {
    const low = String(word || "");
    if (UNAMBIGUOUS_DUNDERS.has(low)) return true;
    if (!CONTEXTUAL_DUNDERS.has(low)) return false;
    if (lineHasDunder) return true;
    const prev = String(prevText || "");
    const next = String(nextText || "");
    if (/(?:def|class|import|from|dunder|dunders|identifier|identifiers|populate|export|exports)\s+$/i.test(prev)) {
      return true;
    }
    if (/[.#(\[{,:=\/]\s*$/.test(prev)) return true; if (/^\s*(?:[()\]}.,:]|={1,2}|!=|\+=)/.test(next)) return true;
    return false;
  }
}
