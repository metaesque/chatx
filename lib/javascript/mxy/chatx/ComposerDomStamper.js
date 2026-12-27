import { BlockDispositionTracker } from "./BlockDispositionTracker.js";
import { GemxConfig } from "./GemxConfig.js";

const GEAR_PREFIX_RE = /^\s*\[(?:XHIGH|HIGH|MED|MEDIUM|LOW|NONE)\][ \t]*\r?\n?/i;
const KV_STAMP_LINE_RE = /^\[WMC-KV(?:-PAD)?\s+(?:v\d+\b|t=\d+\b)[^\r\n]*\]$/i;
const KV_TRAILER_ATTR = "data-wmc-kv-trailer";
const GEMX_STAGED_ATTR = "data-gemx-staged";
const BULLET_LINE_RE = /^([ \t]*)(?:[-*+])\s+(.*)$/;
const ORDERED_LINE_RE = /^([ \t]*)(\d+)[.)]\s+(.*)$/;
const ZERO_WIDTH_RE = /[\u200b\ufeff]/g;

/** Preserves rich Quill list and paragraph DOM nodes during atomic staging and WMC-KV composer stamping. */
export class ComposerDomStamper {
  /** Locates the active Quill or contenteditable composer element inside doc. */
  static findComposerEditor(doc) {
    if (!doc || typeof doc.querySelector !== "function") return null;
    return (
      doc.querySelector('rich-textarea div.ql-editor[contenteditable="true"]') ||
      doc.querySelector('div.ql-editor[contenteditable="true"]') ||
      doc.querySelector('[role="textbox"][contenteditable="true"]') ||
      doc.querySelector(".ql-editor") ||
      null
    );
  }

  /** Strips U+200B and U+FEFF zero-width characters from text while keeping spacing intact. */
  static stripZeroWidthText(text = "") {
    return String(text ?? "").replace(ZERO_WIDTH_RE, "");
  }

  /** Removes U+200B and U+FEFF zero-width characters from non-UI text nodes inside editor. */
  static cleanZeroWidthInDom(editor) {
    if (!editor) return 0;
    let cleanedCount = 0;
    const walk = (node) => {
      const kids = node?.childNodes || [];
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        if (!child) continue;
        if (child.nodeType === 3) {
          const prev = String(child.nodeValue || "");
          const next = prev.replace(ZERO_WIDTH_RE, "");
          if (next !== prev) {
            child.nodeValue = next;
            cleanedCount += 1;
          }
          continue;
        }
        if (child.nodeType === 1) {
          const cls = String(child.className || child.getAttribute?.("class") || "");
          if (/\bql-ui\b/.test(cls)) continue;
          walk(child);
        }
      }
    };
    walk(editor);
    return cleanedCount;
  }

  /** Serializes composer DOM to text while preserving bulleted and numbered list prefixes. */
  static serializeEditorMarkdown(editor) {
    if (!editor) return "";
    const children = editor.children;
    if (!children || typeof children.length !== "number" || children.length === 0) {
      return ComposerDomStamper.stripZeroWidthText(
        typeof editor.innerText === "string" ? editor.innerText : editor.textContent || ""
      )
        .replace(/\u00a0/g, " ")
        .trim();
    }
    const lines = [];
    ComposerDomStamper._walkContainerBlocks(editor, 0, lines);
    return ComposerDomStamper.stripZeroWidthText(lines.join("\n"))
      .replace(/\u00a0/g, " ")
      .trim();
  }

  /** Removes any existing trailing WMC-KV or WMC-KV-PAD paragraph blocks from editor. */
  static removeTrailingKvNodes(editor) {
    if (!editor?.children || typeof editor.removeChild !== "function") return 0;
    const trailing = ComposerDomStamper._collectTrailingKvElements(editor);
    for (let i = trailing.length - 1; i >= 0; i--) {
      if (trailing[i].parentNode === editor || editor.children.includes?.(trailing[i])) {
        editor.removeChild(trailing[i]);
      }
    }
    return trailing.length;
  }

  /** Strips leading bracketed gear or /{model} header from composer DOM. */
  static stripLeadingGearFromDom(editor, doc = null) {
    if (!editor?.childNodes || typeof editor.removeChild !== "function") return false;
    const firstEl = editor.firstElementChild || null;
    const firstTag = String(firstEl?.tagName || "").toUpperCase();
    const targetRoot = firstEl || editor;
    const firstText = ComposerDomStamper._findFirstNonEmptyTextNode(targetRoot);
    if (!firstText) return false;
    const orig = ComposerDomStamper.stripZeroWidthText(firstText.nodeValue || "");
    const isList = firstTag === "UL" || firstTag === "OL" || firstTag === "LI";
    let stripped = null;
    if (!isList && GemxConfig.HOME_ROW_STRIP_RE.test(orig)) {
      stripped = orig.replace(GemxConfig.HOME_ROW_STRIP_RE, "");
    } else if (GEAR_PREFIX_RE.test(orig)) {
      stripped = orig.replace(GEAR_PREFIX_RE, "");
    }
    if (stripped === null) return false;
    firstText.nodeValue = stripped;
    if (firstEl && firstEl !== editor) {
      const rem = ComposerDomStamper.stripZeroWidthText(firstEl.textContent || "")
        .replace(/\u00a0/g, "")
        .trim();
      if (!rem && (firstTag === "P" || firstTag === "DIV")) {
        editor.removeChild(firstEl);
      } else if (doc && !stripped) {
        if (firstEl.firstChild === firstText) firstEl.removeChild(firstText);
        if (firstEl.firstChild?.nodeName?.toUpperCase?.() === "BR") {
          firstEl.removeChild(firstEl.firstChild);
        }
      }
    }
    return true;
  }

  /** Atomically replaces composer DOM with clean paragraph and indented Quill list nodes. */
  static replaceStagedComposerDom(doc, promptText = "", opts = {}) {
    const editor = opts.editor || ComposerDomStamper.findComposerEditor(doc);
    if (!editor) return { replaced: false, stamped: false, promptText: "" };

    let cleanText = ComposerDomStamper.stripZeroWidthText(promptText).replace(/\r\n?/g, "\n");
    if (opts.stripGearTag) {
      cleanText = GemxConfig.stripLeadingGearTag(cleanText);
    }
    let stamped = false;
    if (typeof opts.stampTextFn === "function") {
      const sRes = opts.stampTextFn(cleanText, opts);
      if (sRes && typeof sRes.promptText === "string") {
        cleanText = ComposerDomStamper.stripZeroWidthText(sRes.promptText).replace(/\r\n?/g, "\n");
        stamped = Boolean(sRes.stamped);
      }
    }

    if (typeof doc?.createElement !== "function" || typeof editor.appendChild !== "function") {
      ComposerDomStamper._writePlainFallback(editor, cleanText);
      return { replaced: true, stamped, promptText: cleanText };
    }

    ComposerDomStamper._clearEditorChildren(editor);
    const trailerLines = ComposerDomStamper._extractTrailingKvLines(cleanText);
    const bodyText = ComposerDomStamper._stripTrailingKvFromText(cleanText, trailerLines.length);
    ComposerDomStamper._appendStructuredBodyNodes(editor, doc, bodyText);
    if (trailerLines.length > 0) {
      ComposerDomStamper._syncTrailerParagraphNodes(editor, doc, trailerLines);
    }
    ComposerDomStamper._dispatchInputEvent(editor);
    return { replaced: true, stamped, promptText: cleanText };
  }

  /** Stamps Gemini's composer DOM in place without flattening preceding list or paragraph elements. */
  static stampComposerDomSync(doc, opts = {}) {
    const editor = ComposerDomStamper.findComposerEditor(doc);
    if (!editor) return { stamped: false, promptText: "" };
    ComposerDomStamper.cleanZeroWidthInDom(editor);
    const raw = ComposerDomStamper.serializeEditorMarkdown(editor);
    if (!raw) return { stamped: false, promptText: "" };
    const cleaned = opts.stripGearTag ? GemxConfig.stripLeadingGearTag(raw) : raw;
    const stampFn =
      typeof opts.stampTextFn === "function"
        ? opts.stampTextFn
        : (t) => ({ stamped: false, promptText: t });
    const res = stampFn(cleaned, opts);
    if (!res.stamped && !opts.stripGearTag) return res;

    const canMutateDom =
      Boolean(editor.children && editor.children.length > 0) &&
      typeof doc?.createElement === "function" &&
      typeof editor.appendChild === "function";

    if (!canMutateDom) {
      ComposerDomStamper._writePlainFallback(
        editor,
        ComposerDomStamper.stripZeroWidthText(res.promptText)
      );
      return res;
    }

    if (opts.stripGearTag) {
      ComposerDomStamper.stripLeadingGearFromDom(editor, doc);
    }
    if (res.stamped) {
      const trailerLines = ComposerDomStamper._extractTrailingKvLines(res.promptText);
      if (trailerLines.length > 0 || ComposerDomStamper._collectTrailingKvElements(editor).length > 0) {
        ComposerDomStamper._syncTrailerParagraphNodes(editor, doc, trailerLines);
      }
    }
    ComposerDomStamper._dispatchInputEvent(editor);
    return res;
  }

  static _clearEditorChildren(editor) {
    if (typeof editor.removeChild === "function") {
      while (editor.firstChild) {
        editor.removeChild(editor.firstChild);
      }
      return;
    }
    if (Array.isArray(editor.childNodes)) editor.childNodes.length = 0;
  }

  static _isTrailerLine(trimmed = "") {
    return KV_STAMP_LINE_RE.test(trimmed) || BlockDispositionTracker.isReceiptLine(trimmed);
  }

  static _stripTrailingKvFromText(text, kvCount) {
    if (!kvCount) return text;
    const lines = String(text || "").split("\n");
    let removed = 0;
    while (lines.length > 0 && removed < kvCount) {
      const tail = lines[lines.length - 1].replace(/\u00a0/g, " ").trim();
      if (!tail) {
        lines.pop();
        continue;
      }
      if (ComposerDomStamper._isTrailerLine(tail)) {
        lines.pop();
        removed += 1;
      } else {
        break;
      }
    }
    while (lines.length > 0 && !lines[lines.length - 1].trim()) {
      lines.pop();
    }
    return lines.join("\n");
  }

  static _appendStructuredBodyNodes(editor, doc, bodyText) {
    const rawLines = String(bodyText || "").split("\n");
    if (rawLines.length === 1 && rawLines[0] === "") {
      const blankP = doc.createElement("p");
      blankP.setAttribute?.(GEMX_STAGED_ATTR, "1");
      blankP.appendChild(doc.createElement("br"));
      editor.appendChild(blankP);
      return;
    }
    let activeList = null;
    let activeListTag = "";
    for (let i = 0; i < rawLines.length; i++) {
      const ln = rawLines[i];
      const bMatch = ln.match(BULLET_LINE_RE);
      const oMatch = !bMatch ? ln.match(ORDERED_LINE_RE) : null;
      if (bMatch || oMatch) {
        const wantTag = bMatch ? "ul" : "ol";
        if (!activeList || activeListTag !== wantTag) {
          activeList = doc.createElement(wantTag);
          activeList.setAttribute?.(GEMX_STAGED_ATTR, "1");
          editor.appendChild(activeList);
          activeListTag = wantTag;
        }
        const indentRaw = (bMatch ? bMatch[1] : oMatch[1]).replace(/\t/g, "  ");
        const depth = Math.min(8, Math.floor(indentRaw.length / 2));
        const li = doc.createElement("li");
        li.setAttribute?.("data-list", bMatch ? "bullet" : "ordered");
        if (depth > 0) li.setAttribute?.("class", `ql-indent-${depth}`);
        li.textContent = bMatch ? bMatch[2] : oMatch[3];
        activeList.appendChild(li);
        continue;
      }
      activeList = null;
      activeListTag = "";
      const pNode = doc.createElement("p");
      pNode.setAttribute?.(GEMX_STAGED_ATTR, "1");
      if (ln.length === 0) {
        pNode.appendChild(doc.createElement("br"));
      } else {
        pNode.textContent = ln;
      }
      editor.appendChild(pNode);
    }
  }

  static _isKvParagraphNode(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el._wmcKvTrailer === true || el.getAttribute?.(KV_TRAILER_ATTR) === "1") return true;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag !== "P" && tag !== "DIV") return false;
    const txt = ComposerDomStamper.stripZeroWidthText(el.textContent || "")
      .replace(/\u00a0/g, " ")
      .trim();
    if (!txt) return false;
    const lines = txt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.length > 0 && lines.every((l) => ComposerDomStamper._isTrailerLine(l));
  }

  static _collectTrailingKvElements(editor) {
    const els = Array.from(editor?.children || []);
    const matched = [];
    for (let idx = els.length - 1; idx >= 0; idx--) {
      const cand = els[idx];
      if (ComposerDomStamper._isKvParagraphNode(cand)) {
        matched.unshift(cand);
        continue;
      }
      const emptySpacer =
        matched.length > 0 &&
        /^(?:P|DIV)$/i.test(String(cand?.tagName || "")) &&
        !ComposerDomStamper.stripZeroWidthText(cand?.textContent || "")
          .replace(/\u00a0/g, "")
          .trim();
      if (emptySpacer && idx > 0 && ComposerDomStamper._isKvParagraphNode(els[idx - 1])) {
        matched.unshift(cand);
        continue;
      }
      break;
    }
    return matched;
  }

  static _extractTrailingKvLines(promptText = "") {
    const rawLines = String(promptText || "").split(/\r?\n/);
    const extracted = [];
    for (let i = rawLines.length - 1; i >= 0; i--) {
      const trimmed = ComposerDomStamper.stripZeroWidthText(rawLines[i])
        .replace(/\u00a0/g, " ")
        .trim();
      if (!trimmed) continue;
      if (ComposerDomStamper._isTrailerLine(trimmed)) {
        extracted.unshift(trimmed);
      } else {
        break;
      }
    }
    return extracted;
  }

  static _syncTrailerParagraphNodes(editor, doc, trailerLines) {
    const existing = ComposerDomStamper._collectTrailingKvElements(editor);
    while (existing.length > trailerLines.length) {
      const extra = existing.pop();
      if (extra && typeof editor.removeChild === "function") {
        editor.removeChild(extra);
      }
    }
    for (let i = 0; i < trailerLines.length; i++) {
      const line = trailerLines[i];
      let pNode = existing[i] || null;
      if (!pNode) {
        pNode = doc.createElement("p");
        editor.appendChild(pNode);
      }
      pNode._wmcKvTrailer = true;
      pNode.setAttribute?.(KV_TRAILER_ATTR, "1");
      if (pNode.textContent !== line) {
        pNode.textContent = line;
      }
    }
  }

  static _walkContainerBlocks(container, depth, out) {
    const childNodes = container.childNodes || container.children || [];
    for (let i = 0; i < childNodes.length; i++) {
      const node = childNodes[i];
      if (!node) continue;
      if (depth === 0 && ComposerDomStamper._isKvParagraphNode(node)) continue;
      if (node.nodeType === 3) {
        const txt = ComposerDomStamper.stripZeroWidthText(node.nodeValue || "").trim();
        if (txt) out.push(txt);
        continue;
      }
      const tag = String(node.tagName || "").toUpperCase();
      if (!tag) continue;
      if (tag === "UL" || tag === "OL") {
        ComposerDomStamper._walkListElement(node, tag, depth, out);
      } else {
        out.push(ComposerDomStamper._readInlineText(node, false));
      }
    }
  }

  static _walkListElement(listEl, listTag, depth, out) {
    const items = listEl.children || [];
    let orderedCounter = Math.max(1, Number(listEl.getAttribute?.("start")) || 1) - 1;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const itemTag = String(item?.tagName || "").toUpperCase();
      if (itemTag === "UL" || itemTag === "OL") {
        ComposerDomStamper._walkListElement(item, itemTag, depth + 1, out);
        continue;
      }
      if (itemTag !== "LI") continue;
      const dataList = String(item.getAttribute?.("data-list") || "").toLowerCase();
      const isBullet = dataList ? dataList === "bullet" : listTag === "UL";
      if (isBullet) orderedCounter = 0;
      const cls = String(item.className || "");
      const indentMatch = cls.match(/\bql-indent-(\d+)\b/);
      const effDepth = indentMatch ? Number(indentMatch[1]) : depth;
      const indent = "  ".repeat(Math.max(0, effDepth));
      const marker = isBullet ? "- " : `${Number(item.getAttribute?.("value")) || ++orderedCounter}. `;
      const ownText = ComposerDomStamper._readInlineText(item, true).trim();
      out.push(`${indent}${marker}${ownText}`);
      const subChildren = item.children || [];
      for (let j = 0; j < subChildren.length; j++) {
        const sub = subChildren[j];
        const subTag = String(sub?.tagName || "").toUpperCase();
        if (subTag === "UL" || subTag === "OL") {
          ComposerDomStamper._walkListElement(sub, subTag, effDepth + 1, out);
        }
      }
    }
  }

  static _readInlineText(el, skipNestedLists = false) {
    const cls = String(el?.className || el?.getAttribute?.("class") || "");
    if (/\bql-ui\b/.test(cls)) return "";
    const nodes = el?.childNodes;
    if (!nodes || typeof nodes.length !== "number" || nodes.length === 0) {
      return String(el?.textContent || "");
    }
    const parts = [];
    for (let i = 0; i < nodes.length; i++) {
      const child = nodes[i];
      if (!child) continue;
      if (child.nodeType === 3) {
        parts.push(String(child.nodeValue || ""));
        continue;
      }
      const tag = String(child.tagName || child.nodeName || "").toUpperCase();
      if (skipNestedLists && (tag === "UL" || tag === "OL")) continue;
      if (tag === "BR") {
        parts.push("\n");
      } else {
        parts.push(ComposerDomStamper._readInlineText(child, skipNestedLists));
      }
    }
    const joined = parts.join("");
    return joined.endsWith("\n") && nodes.length === 1 ? "" : joined;
  }

  static _findFirstNonEmptyTextNode(root) {
    if (!root) return null;
    if (root.nodeType === 3 && ComposerDomStamper.stripZeroWidthText(root.nodeValue || "").trim()) {
      return root;
    }
    const kids = root.childNodes || [];
    for (let i = 0; i < kids.length; i++) {
      const found = ComposerDomStamper._findFirstNonEmptyTextNode(kids[i]);
      if (found) return found;
    }
    return null;
  }

  static _writePlainFallback(editor, nextText) {
    const clean = ComposerDomStamper.stripZeroWidthText(nextText);
    if (typeof editor.innerText === "string") editor.innerText = clean;
    editor.textContent = clean;
    ComposerDomStamper._dispatchInputEvent(editor);
  }

  static _dispatchInputEvent(editor) {
    const Evt = typeof InputEvent === "function" ? InputEvent : typeof Event === "function" ? Event : null;
    if (typeof editor?.dispatchEvent === "function" && Evt) {
      try {
        editor.dispatchEvent(new Evt("input", { bubbles: true, cancelable: false, composed: true }));
      } catch (_) {}
    }
  }
}
