/** Normalizes Gemini DOM trees and HTML into stable golden skeletons. */

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img",
  "input", "link", "meta", "param", "source", "track", "wbr",
]);
const STRIP_CLASS_RE =
  /^(?:mat-ripple|mat-mdc-.*ripple|mdc-ripple.*|ng-tns-c\d+-\d+|ng-star-inserted|cdk-focused|cdk-mouse-focused|cdk-program-focused)$/i;
const RIPPLE_NODE_CLASS_RE = /\b(?:mat-ripple-element|mat-mdc-ripple-element)\b/i;
const RIPPLE_STYLE_RE = /ripple|--(?:mat|mdc)-ripple|transition|transform|animation/i;
const DYNAMIC_MENU_ID_RE = /\bng-menu-[0-9a-fA-F_-]+\b/g;
const DYNAMIC_OVERLAY_ID_RE = /\bcdk-overlay-\d+\b/g;
const BARD_VE_RE = /bardvemetadatakey/i;
const TAG_TOKEN_RE = /<!--[\s\S]*?-->|<\/([A-Za-z0-9-]+)\s*>|<([A-Za-z0-9-]+)((?:\s+[^<>]*?)?)(\/?)>/g;
const ATTR_PAIR_RE = /([A-Za-z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** Strips Angular/ripple noise, matches selectors, and captures ancestors. */
export class DomSkeletonNormalizer {
  static DEFAULT_ANCESTOR_DEPTH = 3;

  /** Returns true when attrName or attrVal carries Angular or VE noise. */
  static isStrippedAttribute(attrName = "", attrVal = "") {
    const k = String(attrName || "").toLowerCase();
    const v = String(attrVal || "");
    if (!k) return true;
    if (k.startsWith("_ngcontent-") || k.startsWith("_nghost-")) return true;
    if (BARD_VE_RE.test(k) || BARD_VE_RE.test(v)) return true;
    return false;
  }

  /** Strips dynamic ng-menu-* hex/numeric and cdk-overlay-* suffixes. */
  static normalizeAttributeValue(rawValue = "") {
    return String(rawValue ?? "")
      .replace(DYNAMIC_MENU_ID_RE, "ng-menu-*")
      .replace(DYNAMIC_OVERLAY_ID_RE, "cdk-overlay-*")
      .trim();
  }

  /** Cleans ripple and Angular transient tokens from a class list. */
  static normalizeClassList(rawClass = "") {
    const kept = [];
    for (const tok of String(rawClass || "").split(/\s+/)) {
      const clean = tok.trim();
      if (!clean || STRIP_CLASS_RE.test(clean)) continue;
      if (!kept.includes(clean)) kept.push(clean);
    }
    return kept.sort().join(" ");
  }

  /** Strips ripple and animation declarations from an inline style string. */
  static normalizeStyleValue(rawStyle = "") {
    const kept = [];
    for (const part of String(rawStyle || "").split(";")) {
      const clean = part.trim();
      if (!clean || RIPPLE_STYLE_RE.test(clean)) continue;
      kept.push(clean.replace(/\s*:\s*/, ": "));
    }
    return kept.sort().join("; ");
  }

  static _escapeAttr(val = "") {
    return String(val ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  }

  static _cleanAttrs(rawAttrs = {}) {
    const out = [];
    for (const [rawKey, rawVal] of Object.entries(rawAttrs || {})) {
      const k = String(rawKey || "").toLowerCase();
      const v = String(rawVal ?? "");
      if (DomSkeletonNormalizer.isStrippedAttribute(k, v)) continue;
      let cleanVal = DomSkeletonNormalizer.normalizeAttributeValue(v);
      if (k === "class") {
        cleanVal = DomSkeletonNormalizer.normalizeClassList(cleanVal);
        if (!cleanVal) continue;
      } else if (k === "style") {
        cleanVal = DomSkeletonNormalizer.normalizeStyleValue(cleanVal);
        if (!cleanVal) continue;
      }
      out.push([k, cleanVal]);
    }
    return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }

  static _isSkippedNode(tagLower, attrs) {
    if (tagLower === "script" || tagLower === "style") return true;
    if (attrs.id === "wmc-gemx-root") return true;
    if (Object.prototype.hasOwnProperty.call(attrs, "data-gemx-injected")) return true;
    if (RIPPLE_NODE_CLASS_RE.test(String(attrs.class || ""))) return true;
    return false;
  }

  static _matchCompound(el, compound) {
    let rest = String(compound || "").trim();
    if (!rest) return false;
    const tagM = rest.match(/^([A-Za-z0-9-]+)/);
    if (tagM) {
      if (String(el.tagName || "").toUpperCase() !== tagM[1].toUpperCase()) return false;
      rest = rest.slice(tagM[0].length);
    }
    const tokenRe = /#([A-Za-z0-9_-]+)|\.([A-Za-z0-9_-]+)|\[([A-Za-z0-9_-]+)(?:([\^*]?)=["']([^"']*)["'](?:\s+i)?)?\]/g;
    let consumed = 0;
    let m;
    while ((m = tokenRe.exec(rest)) !== null) {
      consumed += m[0].length;
      if (m[1]) {
        if (String(el.getAttribute("id") || "") !== m[1]) return false;
      } else if (m[2]) {
        const cls = String(el.getAttribute("class") || "").split(/\s+/);
        if (!cls.includes(m[2])) return false;
      } else if (m[3]) {
        const raw = el.getAttribute(m[3]);
        if (raw === null || raw === undefined) return false;
        if (m[5] !== undefined) {
          const val = String(raw);
          if (m[4] === "^" && !val.startsWith(m[5])) return false;
          if (m[4] === "*" && !val.toLowerCase().includes(m[5].toLowerCase())) return false;
          if (!m[4] && val !== m[5]) return false;
        }
      }
    }
    return consumed === rest.length;
  }

  static _matchesSelector(el, selList) {
    return String(selList || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .some((sel) => {
        const parts = sel.match(/(?:[^\s[\]]+|\[[^\]]*\])+/g) || [];
        if (parts.length === 0) return false;
        if (!DomSkeletonNormalizer._matchCompound(el, parts[parts.length - 1])) return false;
        let cur = el.parentElement || null;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !DomSkeletonNormalizer._matchCompound(cur, parts[i])) {
            cur = cur.parentElement || null;
          }
          if (!cur) return false;
          cur = cur.parentElement || null;
        }
        return true;
      });
  }

  static _makeNode(tagName, attrs = {}) {
    const normAttrs = {};
    for (const [k, v] of Object.entries(attrs)) normAttrs[String(k).toLowerCase()] = String(v ?? "");
    const node = {
      nodeType: 1,
      tagName: String(tagName || "DIV").toUpperCase(),
      attrs: normAttrs,
      parentElement: null,
      children: [],
      get id() { return this.attrs.id || ""; },
      get className() { return this.attrs.class || ""; },
      get outerHTML() { return DomSkeletonNormalizer._renderRawNode(this); },
      getAttribute(name) {
        const k = String(name || "").toLowerCase();
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      matches(sel) { return DomSkeletonNormalizer._matchesSelector(this, sel); },
      querySelectorAll(sel) {
        const hits = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (c.matches(sel)) hits.push(c);
            walk(c);
          }
        };
        walk(this);
        return hits;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    return node;
  }

  static _renderRawNode(node) {
    const tag = String(node.tagName || "div").toLowerCase();
    const attrs = Object.entries(node.attrs || {})
      .map(([k, v]) => " " + k + '="' + DomSkeletonNormalizer._escapeAttr(v) + '"')
      .join("");
    if (VOID_TAGS.has(tag)) return "<" + tag + attrs + ">";
    const inner = (node.children || []).map((c) => DomSkeletonNormalizer._renderRawNode(c)).join("");
    return "<" + tag + attrs + ">" + inner + "</" + tag + ">";
  }

  /** Parses an HTML string into a queryable lightweight mini-DOM root. */
  static parseHtmlToDom(rawHtml = "") {
    const root = DomSkeletonNormalizer._makeNode("#ROOT", {});
    const stack = [root];
    TAG_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TAG_TOKEN_RE.exec(String(rawHtml || ""))) !== null) {
      if (m[0].startsWith("<!--")) continue;
      if (m[1]) {
        const closeTag = m[1].toUpperCase();
        for (let i = stack.length - 1; i >= 1; i--) {
          if (stack[i].tagName === closeTag) {
            stack.length = i;
            break;
          }
        }
        continue;
      }
      const tag = m[2].toLowerCase();
      const attrs = {};
      ATTR_PAIR_RE.lastIndex = 0;
      let am;
      while ((am = ATTR_PAIR_RE.exec(m[3] || "")) !== null) {
        attrs[am[1].toLowerCase()] = am[2] ?? am[3] ?? am[4] ?? "";
      }
      const el = DomSkeletonNormalizer._makeNode(tag, attrs);
      stack[stack.length - 1].appendChild(el);
      if (!m[4] && !VOID_TAGS.has(tag)) stack.push(el);
    }
    return root;
  }

  static _extractElementAttrs(el) {
    if (!el || typeof el !== "object") return {};
    if (el.attrs && typeof el.attrs === "object") return el.attrs;
    const out = {};
    if (el.attributes && typeof el.attributes.length === "number") {
      for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes[i];
        if (a && a.name) out[a.name] = a.value ?? "";
      }
    }
    if (el.id && !out.id) out.id = el.id;
    if (el.className && !out.class) out.class = String(el.className);
    return out;
  }

  /** Serializes a DOM element into its normalized structural HTML skeleton. */
  static serializeElement(el) {
    if (!el || typeof el !== "object") return "";
    const tag = String(el.tagName || "").toLowerCase();
    if (!tag || tag === "#root") {
      return Array.from(el.children || [])
        .map((c) => DomSkeletonNormalizer.serializeElement(c))
        .join("");
    }
    const attrs = DomSkeletonNormalizer._extractElementAttrs(el);
    if (DomSkeletonNormalizer._isSkippedNode(tag, attrs)) return "";
    const cleaned = DomSkeletonNormalizer._cleanAttrs(attrs);
    const attrStr = cleaned
      .map(([k, v]) => " " + k + '="' + DomSkeletonNormalizer._escapeAttr(v) + '"')
      .join("");
    if (VOID_TAGS.has(tag)) return "<" + tag + attrStr + ">";
    const childrenHtml = Array.from(el.children || [])
      .map((c) => DomSkeletonNormalizer.serializeElement(c))
      .join("");
    return "<" + tag + attrStr + ">" + childrenHtml + "</" + tag + ">";
  }

  /** Normalizes a raw HTML snippet into a deterministic structural skeleton. */
  static normalizeHtml(rawHtml = "") {
    const dom = DomSkeletonNormalizer.parseHtmlToDom(rawHtml);
    return DomSkeletonNormalizer.serializeElement(dom);
  }

  /** Walks up N ancestors from node and captures bounded parent HTML. */
  static captureAncestorHtml(node, opts = {}) {
    const depth = Math.max(0, Number(opts.ancestors ?? DomSkeletonNormalizer.DEFAULT_ANCESTOR_DEPTH));
    const maxChars = Math.max(256, Number(opts.maxChars) || 4096);
    if (!node || typeof node !== "object") {
      return { levelsClimbed: 0, tagPath: [], rawHtml: "", skeleton: "" };
    }
    let cur = node;
    const tagPath = [];
    let climbed = 0;
    const recordTag = (n) => {
      const t = String(n?.tagName || "").toLowerCase();
      if (t && t !== "#root") tagPath.push(t);
    };
    recordTag(cur);
    while (climbed < depth) {
      const parent = cur.parentElement || cur.parentNode || null;
      if (!parent || String(parent.tagName || "").toLowerCase() === "#root") break;
      cur = parent;
      climbed += 1;
      recordTag(cur);
    }
    const rawFull = typeof cur.outerHTML === "string" ? cur.outerHTML : DomSkeletonNormalizer.serializeElement(cur);
    const skelFull = DomSkeletonNormalizer.serializeElement(cur);
    return {
      levelsClimbed: climbed,
      tagPath: tagPath.reverse(),
      rawHtml: rawFull.slice(0, maxChars),
      skeleton: skelFull.slice(0, maxChars),
    };
  }
}
