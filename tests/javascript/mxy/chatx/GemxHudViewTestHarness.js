/** Shared lightweight DOM node stub and tree traversal helpers for GemxHudView unit suites. */

const DATA_SELECTOR_ATTRS = new Set([
  "data-gemx-bottom",
  "data-gemx-probe",
  "data-gemx-read",
  "data-gemx-attach",
  "data-gemx-sprint",
  "data-gemx-sprint-update",
  "data-gemx-quarantine",
  "data-attach-target",
  "data-attach-gear",
  "data-attach-prompt",
  "data-gemx-top",
  "data-gemx-recovery",
  "data-probe-cmd-index",
  "data-probe-ask-index",
  "data-kv-expand",
  "data-gemx-bar",
]);

const UPPER_TAG_SELECTORS = new Set(["LABEL", "SELECT", "TBODY"]);

function _createClassList() {
  return {
    _set: new Set(),
    add(...classes) {
      for (const c of classes) {
        if (c) this._set.add(c);
      }
    },
    remove(...classes) {
      for (const c of classes) this._set.delete(c);
    },
    toggle(c, force) {
      if (force === undefined) {
        if (this._set.has(c)) this._set.delete(c);
        else this._set.add(c);
      } else if (force) {
        this._set.add(c);
      } else {
        this._set.delete(c);
      }
    },
    contains(c) {
      return this._set.has(c);
    },
  };
}

function _queryDomChildren(children, sel) {
  const attrMatch = String(sel || "").match(/^\[([a-z0-9-]+)="(.+)"\]$/);
  const wantAttr =
    attrMatch && (DATA_SELECTOR_ATTRS.has(attrMatch[1]) || attrMatch[1].startsWith("data-"))
      ? attrMatch[1]
      : "";
  const wantVal = attrMatch ? attrMatch[2] : "";
  const upperSel = String(sel || "").toUpperCase();
  for (const ch of children) {
    if (wantAttr && ch.attrs[wantAttr] === wantVal) return ch;
    if (UPPER_TAG_SELECTORS.has(upperSel) && ch.tagName === upperSel) return ch;
    if (sel.startsWith("#") && ch.id === sel.slice(1)) return ch;
    const nested = ch.querySelector ? ch.querySelector(sel) : null;
    if (nested) return nested;
  }
  return null;
}

/** Creates an in-memory DOM element mock supporting GemX attributes, events, and child queries. */
export function makeDomNode(tag = "div") {
  const listeners = {};
  const node = {
    tagName: tag.toUpperCase(),
    id: "",
    type: "",
    value: "",
    checked: false,
    rows: 0,
    placeholder: "",
    className: "",
    textContent: "",
    title: "",
    disabled: false,
    style: {},
    attrs: {},
    children: [],
    parentNode: null,
    parentElement: null,
    nextSibling: null,
    firstChild: null,
    classList: _createClassList(),
    set innerHTML(val) {
      this._html = val;
      if (val === "") {
        this.children = [];
        this.firstChild = null;
      }
    },
    get innerHTML() {
      return this._html || "";
    },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    addEventListener(ev, fn) {
      listeners[ev] = listeners[ev] || [];
      listeners[ev].push(fn);
    },
    dispatch(ev, evtObj = {}) {
      for (const fn of listeners[ev] || []) fn(evtObj);
    },
    async clickAsync() {
      for (const fn of listeners.click || []) await fn();
    },
    click() {
      for (const fn of listeners.click || []) fn();
    },
    _relink() {
      this.firstChild = this.children[0] || null;
      for (let i = 0; i < this.children.length; i++) {
        this.children[i].parentNode = this;
        this.children[i].parentElement = this;
        this.children[i].nextSibling = this.children[i + 1] || null;
      }
    },
    appendChild(child) {
      this.children.push(child);
      this._relink();
      return child;
    },
    insertBefore(child, ref) {
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      this._relink();
      return child;
    },
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode._relink();
      }
    },
    querySelector(sel) {
      return _queryDomChildren(this.children, sel);
    },
  };
  return node;
}

/** Collects all descendant nodes under root matching predicate in pre-order traversal. */
export function collectNodes(root, predicate, out = []) {
  if (!root) return out;
  if (predicate(root)) out.push(root);
  for (const ch of root.children || []) {
    collectNodes(ch, predicate, out);
  }
  return out;
}
