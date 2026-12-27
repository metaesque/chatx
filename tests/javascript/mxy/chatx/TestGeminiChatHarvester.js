import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GeminiChatHarvester } from "../../../../lib/javascript/mxy/chatx/GeminiChatHarvester.js";
import { WorkerTimer } from "../../../../lib/javascript/mxy/core/chromex/WorkerTimer.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

class SynthNode {
  constructor(tagName = "DIV", opts = {}) {
    this.nodeType = tagName === "#text" ? 3 : 1;
    this.tagName = String(tagName).toUpperCase();
    this.id = opts.id || "";
    this.className = opts.className || "";
    this.attrs = { ...(opts.attrs || {}) };
    if (this.id) this.attrs.id = this.id;
    this.parentElement = null;
    this.children = [];
    this.childNodes = [];
    this.nodeValue = opts.text || "";
    this._ownText = opts.text || "";
    this.style = { ...(opts.style || {}) };
    this.hidden = false;
    this.onClick = opts.onClick || null;
    this.listeners = {};
  }

  appendChild(child) {
    child.parentElement = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
    this.parentElement = null;
  }

  get textContent() {
    if (this.nodeType === 3) return this.nodeValue;
    if (this.childNodes.length === 0) return this._ownText;
    return this.childNodes.map((c) => c.textContent).join("");
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  setAttribute(name, val) {
    this.attrs[name] = String(val);
  }

  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }

  dispatchEvent(ev) {
    const type = ev && ev.type ? ev.type : String(ev || "");
    for (const fn of this.listeners[type] || []) fn(ev);
    return true;
  }

  scrollTo(opts) {
    if (opts && typeof opts.top === "number") this.scrollTop = opts.top;
  }

  click() {
    if (typeof this.onClick === "function") this.onClick(this);
  }

  cloneNode(deep = true) {
    const copy = new SynthNode(this.nodeType === 3 ? "#text" : this.tagName, {
      id: this.id,
      className: this.className,
      attrs: { ...this.attrs },
      style: { ...this.style },
      text: this.nodeType === 3 ? this.nodeValue : this._ownText,
    });
    if (deep) {
      for (const ch of this.childNodes) copy.appendChild(ch.cloneNode(true));
    }
    return copy;
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selGroup) {
    if (this.nodeType !== 1) return false;
    return String(selGroup)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .some((sel) => this._matchSingle(sel));
  }

  _matchSingle(sel) {
    if (sel.includes(" ")) {
      const parts = sel.split(/\s+/);
      if (!this._matchAtom(parts[parts.length - 1])) return false;
      let anc = this.parentElement;
      for (let idx = parts.length - 2; idx >= 0; idx--) {
        while (anc && !anc._matchAtom(parts[idx])) anc = anc.parentElement;
        if (!anc) return false;
        anc = anc.parentElement;
      }
      return true;
    }
    return this._matchAtom(sel);
  }

  _matchAtom(atom) {
    if (atom.startsWith("#")) return this.id === atom.slice(1);
    if (atom.startsWith(".")) {
      return String(this.className || "").split(/\s+/).includes(atom.slice(1));
    }
    const attrM = atom.match(/^([a-z0-9-]*)\[([a-z0-9-]+)(?:([*^$]?=)"?([^"\]]+?)"?(?:\s+i)?)?\]$/i);
    if (attrM) {
      if (attrM[1] && this.tagName !== attrM[1].toUpperCase()) return false;
      const actual = this.getAttribute(attrM[2]);
      if (actual === null) return false;
      if (!attrM[3]) return true;
      const aLow = actual.toLowerCase();
      const wLow = attrM[4].toLowerCase();
      if (attrM[3] === "*=") return aLow.includes(wLow);
      return aLow === wLow;
    }
    return this.tagName === atom.toUpperCase();
  }

  closest(selGroup) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selGroup)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selGroup) {
    const out = [];
    const walk = (n) => {
      for (const ch of n.children || []) {
        if (ch.matches(selGroup)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selGroup) {
    return this.querySelectorAll(selGroup)[0] || null;
  }
}

function makeCdkDomNode(tagName, opts = {}) {
  const node = {
    nodeType: 1,
    tagName: String(tagName || "DIV").toUpperCase(),
    id: opts.id || "",
    className: opts.className || "",
    attrs: { ...(opts.attrs || {}) },
    style: { ...(opts.style || {}) },
    hidden: Boolean(opts.hidden),
    _ownText: opts.text || "",
    parentElement: null,
    children: [],
    clicks: 0,
    onClick: opts.onClick || null,
    onEvent: opts.onEvent || null,
    get childNodes() {
      return [...(this._ownText ? [{ nodeType: 3, nodeValue: this._ownText }] : []), ...this.children];
    },
    get textContent() {
      return [this._ownText, ...this.children.map((c) => c.textContent)].filter(Boolean).join(" ").trim();
    },
    appendChild(ch) {
      ch.parentElement = this;
      this.children.push(ch);
      return ch;
    },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    },
    cloneNode() {
      const cp = makeCdkDomNode(this.tagName, { id: this.id, className: this.className, attrs: { ...this.attrs }, text: this._ownText });
      for (const ch of this.children) cp.appendChild(ch.cloneNode(true));
      return cp;
    },
    getAttribute(k) {
      if (k === "id" && this.id) return this.id;
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    setAttribute(k, v) {
      if (k === "id") this.id = String(v);
      this.attrs[k] = String(v);
    },
    contains(other) {
      for (let c = other; c; c = c.parentElement) if (c === this) return true;
      return false;
    },
    closest(selList) {
      for (let c = this; c; c = c.parentElement) if (c.matches(selList)) return c;
      return null;
    },
    click() {
      this.clicks += 1;
      if (typeof this.onClick === "function") this.onClick(this);
    },
    dispatchEvent(ev) {
      if (typeof this.onEvent === "function") this.onEvent(ev, this);
      return true;
    },
    matches(selList) {
      const matchAtom = (el, tok) => {
        if (tok === "#wmc-gemx-root") return el.id === "wmc-gemx-root";
        if (tok.startsWith("#")) return el.id === tok.slice(1);
        if (tok === "[data-gemx-injected]") return el.getAttribute("data-gemx-injected") !== null;
        if (tok === "[id]") return Boolean(el.id);
        if (tok.startsWith(".")) return String(el.className).split(/\s+/).includes(tok.slice(1));
        const mEq = tok.match(/^([a-z0-9-]*)?\[([a-z0-9-]+)="([^"]+)"\]$/i);
        if (mEq) return (!mEq[1] || el.tagName === mEq[1].toUpperCase()) && String(el.getAttribute(mEq[2]) || "") === mEq[3];
        const mPre = tok.match(/^([a-z0-9-]*)?\[([a-z0-9-]+)\^="([^"]+)"\]$/i);
        if (mPre) return (!mPre[1] || el.tagName === mPre[1].toUpperCase()) && String(el.getAttribute(mPre[2]) || "").startsWith(mPre[3]);
        const mSub = tok.match(/^([a-z0-9-]*)?\[([a-z0-9-]+)\*="([^"]+)"(?:\s+i)?\]$/i);
        if (mSub) {
          const val = mSub[2] === "class" ? el.className : el.getAttribute(mSub[2]);
          return (!mSub[1] || el.tagName === mSub[1].toUpperCase()) && String(val || "").toLowerCase().includes(mSub[3].toLowerCase());
        }
        return el.tagName === tok.toUpperCase();
      };
      return String(selList || "").split(",").map((s) => s.trim()).filter(Boolean).some((sel) => {
        const parts = sel.match(/(?:[^\s[\]]+|\[[^\]]*\])+/g) || [];
        if (parts.length === 1) return matchAtom(this, parts[0]);
        if (!matchAtom(this, parts[parts.length - 1])) return false;
        let cur = this.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !matchAtom(cur, parts[i])) cur = cur.parentElement;
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      });
    },
    querySelectorAll(selList) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(selList)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selList) {
      return this.querySelectorAll(selList)[0] || null;
    },
    getElementById(id) {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const c of n.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(this);
    },
  };
  return node;
}

test("test_harvestFullChat_cdkPanel", async () => {
  const root = makeCdkDomNode("DIV");
  const scroller = root.appendChild(makeCdkDomNode("INFINITE-SCROLLER"));
  scroller.clientHeight = 600;
  scroller.scrollHeight = 600;
  scroller.scrollTop = 0;
  scroller.scrollTo = ({ top }) => { scroller.scrollTop = top; };
  const cdk = root.appendChild(makeCdkDomNode("DIV", { className: "cdk-overlay-container" }));

  const u1 = scroller.appendChild(makeCdkDomNode("USER-QUERY", { attrs: { "data-message-id": "m-u1" } }));
  u1.appendChild(makeCdkDomNode("P", { text: "Check inline thoughts" }));
  const r1 = scroller.appendChild(makeCdkDomNode("MODEL-RESPONSE", { attrs: { "data-message-id": "m-r1" } }));
  const mt1 = r1.appendChild(makeCdkDomNode("MODEL-THOUGHTS"));
  mt1.appendChild(makeCdkDomNode("P", { text: "Inline reasoning body." }));
  r1.appendChild(makeCdkDomNode("P", { text: "Inline answer." }));
  const moreBtn1 = r1.appendChild(makeCdkDomNode("MESSAGE-ACTIONS"))
    .appendChild(makeCdkDomNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } }))
    .appendChild(makeCdkDomNode("BUTTON", { attrs: { "aria-label": "Show more options", "aria-expanded": "false" } }));

  const u2 = scroller.appendChild(makeCdkDomNode("USER-QUERY", { attrs: { "data-message-id": "m-u2" } }));
  u2.appendChild(makeCdkDomNode("P", { text: "Check Luminous side panel" }));
  const r2 = scroller.appendChild(makeCdkDomNode("MODEL-RESPONSE", { attrs: { "data-message-id": "m-r2" } }));
  r2.appendChild(makeCdkDomNode("P", { text: "Luminous answer." }));
  let activeMenu = null;
  let activePanel = null;
  let panelClosed = 0;
  const moreBtn2 = r2.appendChild(makeCdkDomNode("MESSAGE-ACTIONS"))
    .appendChild(makeCdkDomNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } }))
    .appendChild(makeCdkDomNode("BUTTON", {
      attrs: { "aria-label": "Show more options", "aria-expanded": "false", "aria-controls": "ng-menu-201" },
      onClick(b) {
        b.setAttribute("aria-expanded", "true");
        activeMenu = cdk.appendChild(makeCdkDomNode("DIV", { id: "ng-menu-201", attrs: { role: "menu" } }));
        activeMenu.appendChild(makeCdkDomNode("BUTTON", {
          attrs: { role: "menuitem" },
          text: "Show thinking steps",
          onClick() {
            activeMenu?.remove();
            activeMenu = null;
            b.setAttribute("aria-expanded", "false");
            activePanel = root.appendChild(makeCdkDomNode("THINKING-PANEL", { attrs: { "aria-label": "Thinking steps" } }));
            activePanel.appendChild(makeCdkDomNode("BUTTON", {
              attrs: { "aria-label": "Close" },
              text: "Close",
              onClick() { panelClosed += 1; activePanel?.remove(); activePanel = null; },
            }));
            const body = activePanel.appendChild(makeCdkDomNode("DIV"));
            body.appendChild(makeCdkDomNode("STRONG", { text: "Inspect ng-menu" }));
            body.appendChild(makeCdkDomNode("P", { text: "Thought for 5.2s Luminous step body." }));
          },
        }));
      },
    }));

  const saved = [];
  const doc = {
    title: "Luminous Harvest",
    location: { href: "https://gemini.google.com/u/0/app/lum01" },
    scrollingElement: scroller,
    documentElement: scroller,
    body: root,
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    getElementById: (id) => root.getElementById(id),
    dispatchEvent: (ev) => root.dispatchEvent(ev),
  };
  const win = { location: { href: "https://gemini.google.com/u/0/app/lum01", pathname: "/u/0/app/lum01" } };
  const harvester = new GeminiChatHarvester({
    doc,
    win,
    bridge: { async archiveChat(p) { saved.push(p); return { ok: true, data: { chat_id: p.chat_id, archived_turns: [1, 2] } }; } },
    sleepFn: async () => {},
    stepDelayMs: 0,
    expandDelayMs: 0,
    prependWaitMs: 0,
  });

  const res = await harvester.harvestFullChat({ includeThoughts: true, expandSidePanel: true, forceFull: true });
  assert.equal(res.ok, true);
  assert.equal(moreBtn1.clicks, 0, "Inline thoughts must never open More menu");
  assert.equal(moreBtn2.clicks, 1);
  assert.equal(panelClosed, 1);
  assert.equal(saved[0].turns[0].thinking_markdown, "Inline reasoning body.");
  assert.equal(saved[0].turns[1].thought_duration_sec, 5.2);
  assert.deepEqual(saved[0].turns[1].step_headings, ["Inspect ng-menu"]);
  assert.ok(saved[0].turns[1].thinking_markdown.includes("Luminous step body."));
});

test("test_harvestFullChat_flutter", async () => {
  const root = makeCdkDomNode("DIV");
  const scroller = root.appendChild(makeCdkDomNode("INFINITE-SCROLLER"));
  scroller.clientHeight = 600;
  scroller.scrollHeight = 600;
  scroller.scrollTop = 0;
  scroller.scrollTo = ({ top }) => { scroller.scrollTop = top; };
  const cdk = root.appendChild(makeCdkDomNode("DIV", { className: "cdk-overlay-container" }));
  let openMenu = null;
  let openBtn = null;
  root.onEvent = (ev) => {
    if (ev.key === "Escape" && openMenu) {
      openMenu.remove();
      openMenu = null;
      openBtn?.setAttribute("aria-expanded", "false");
    }
  };
  let t1MoreClicks = 0;
  let t2MoreClicks = 0;
  const mountTurns = () => {
    scroller.children = [];
    const u1 = scroller.appendChild(makeCdkDomNode("USER-QUERY", { attrs: { "data-message-id": "fl-u1" } }));
    u1.appendChild(makeCdkDomNode("P", { text: "Turn with thinking" }));
    const r1 = scroller.appendChild(makeCdkDomNode("MODEL-RESPONSE", { attrs: { "data-message-id": "fl-r1" } }));
    r1.appendChild(makeCdkDomNode("P", { text: "Reply 1." }));
    r1.appendChild(makeCdkDomNode("MESSAGE-ACTIONS"))
      .appendChild(makeCdkDomNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } }))
      .appendChild(makeCdkDomNode("BUTTON", {
        attrs: { "aria-label": "Show more options", "aria-expanded": "false", "aria-controls": "ng-menu-301" },
        onClick(b) {
          t1MoreClicks += 1;
          openBtn = b;
          b.setAttribute("aria-expanded", "true");
          openMenu = cdk.appendChild(makeCdkDomNode("DIV", { id: "ng-menu-301", attrs: { role: "menu" } }));
          openMenu.appendChild(makeCdkDomNode("BUTTON", {
            attrs: { role: "menuitem" },
            text: "Thinking steps",
            onClick() {
              openMenu?.remove();
              openMenu = null;
              b.setAttribute("aria-expanded", "false");
              const p = root.appendChild(makeCdkDomNode("THINKING-PANEL", { attrs: { "aria-label": "Thinking steps" } }));
              p.appendChild(makeCdkDomNode("BUTTON", { attrs: { "aria-label": "Close" }, onClick() { p.remove(); } }));
              p.appendChild(makeCdkDomNode("P", { text: "Cached turn 1 reasoning." }));
            },
          }));
        },
      }));
    const u2 = scroller.appendChild(makeCdkDomNode("USER-QUERY", { attrs: { "data-message-id": "fl-u2" } }));
    u2.appendChild(makeCdkDomNode("P", { text: "Turn without thinking" }));
    const r2 = scroller.appendChild(makeCdkDomNode("MODEL-RESPONSE", { attrs: { "data-message-id": "fl-r2" } }));
    r2.appendChild(makeCdkDomNode("P", { text: "Reply 2." }));
    r2.appendChild(makeCdkDomNode("MESSAGE-ACTIONS"))
      .appendChild(makeCdkDomNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } }))
      .appendChild(makeCdkDomNode("BUTTON", {
        attrs: { "aria-label": "Show more options", "aria-expanded": "false", "aria-controls": "ng-menu-302" },
        onClick(b) {
          t2MoreClicks += 1;
          openBtn = b;
          b.setAttribute("aria-expanded", "true");
          openMenu = cdk.appendChild(makeCdkDomNode("DIV", { id: "ng-menu-302", attrs: { role: "menu" } }));
          openMenu.appendChild(makeCdkDomNode("BUTTON", { attrs: { role: "menuitem" }, text: "Share response" }));
        },
      }));
  };
  mountTurns();

  const saved = [];
  const doc = {
    title: "Flutter Chat",
    location: { href: "https://gemini.google.com/u/0/app/flut02" },
    scrollingElement: scroller,
    documentElement: scroller,
    body: root,
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    getElementById: (id) => root.getElementById(id),
    dispatchEvent: (ev) => root.dispatchEvent(ev),
  };
  const win = { location: { href: "https://gemini.google.com/u/0/app/flut02", pathname: "/u/0/app/flut02" } };
  const harvester = new GeminiChatHarvester({
    doc,
    win,
    bridge: { async archiveChat(p) { saved.push(p); return { ok: true, data: { chat_id: p.chat_id, archived_turns: [1, 2] } }; } },
    sleepFn: async () => {},
    stepDelayMs: 0,
    expandDelayMs: 0,
    prependWaitMs: 0,
  });

  await harvester.harvestFullChat({ includeThoughts: true, expandSidePanel: true, forceFull: true });
  assert.equal(t1MoreClicks, 1);
  assert.equal(t2MoreClicks, 1);
  assert.equal(saved[0].turns[0].thinking_markdown, "Cached turn 1 reasoning.");
  assert.equal(saved[0].turns[1].thinking_markdown, null);

  mountTurns();
  await harvester.harvestFullChat({ includeThoughts: true, expandSidePanel: true, forceFull: true });
  assert.equal(t1MoreClicks, 1, "Already-harvested thinking turn must skip More menu");
  assert.equal(t2MoreClicks, 1, "has_no_thinking_menu turn must skip More menu across remounts");
  assert.equal(saved[1].turns[0].thinking_markdown, "Cached turn 1 reasoning.");

  mountTurns();
  await harvester.harvestFullChat({ includeThoughts: true, expandSidePanel: true, forceFull: true, forceReharvest: true });
  assert.equal(t1MoreClicks, 2, "forceReharvest must re-probe turn 1");
  assert.equal(t2MoreClicks, 2, "forceReharvest must re-probe turn 2");
});

test("test_archiveSingleTurn_flutter", async () => {
  const root = makeCdkDomNode("DIV");
  const cdk = root.appendChild(makeCdkDomNode("DIV", { className: "cdk-overlay-container" }));
  let openMenu = null;
  let moreClicks = 0;
  const u1 = root.appendChild(makeCdkDomNode("USER-QUERY", { attrs: { "data-message-id": "s-u1" } }));
  u1.appendChild(makeCdkDomNode("P", { text: "Single turn prompt" }));
  const r1 = root.appendChild(makeCdkDomNode("MODEL-RESPONSE", { attrs: { "data-message-id": "s-r1" } }));
  r1.appendChild(makeCdkDomNode("P", { text: "Single turn answer." }));
  const btn = r1.appendChild(makeCdkDomNode("MESSAGE-ACTIONS"))
    .appendChild(makeCdkDomNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } }))
    .appendChild(makeCdkDomNode("BUTTON", {
      attrs: { "aria-label": "Show more options", "aria-expanded": "false", "aria-controls": "ng-menu-401" },
      onClick(b) {
        moreClicks += 1;
        b.setAttribute("aria-expanded", "true");
        openMenu = cdk.appendChild(makeCdkDomNode("DIV", { id: "ng-menu-401", attrs: { role: "menu" } }));
        openMenu.appendChild(makeCdkDomNode("BUTTON", { attrs: { role: "menuitem" }, text: "Export to Docs" }));
      },
    }));
  root.onEvent = (ev) => {
    if (ev.key === "Escape" && openMenu) {
      openMenu.remove();
      openMenu = null;
      btn.setAttribute("aria-expanded", "false");
    }
  };
  const doc = {
    title: "Single Turn Flutter",
    location: { href: "https://gemini.google.com/u/0/app/sgl01" },
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    getElementById: (id) => root.getElementById(id),
    dispatchEvent: (ev) => root.dispatchEvent(ev),
  };
  const win = { location: { href: "https://gemini.google.com/u/0/app/sgl01", pathname: "/u/0/app/sgl01" } };
  const harvester = new GeminiChatHarvester({
    doc,
    win,
    bridge: { async archiveTurn(p) { return { ok: true, data: { chat_id: p.chat_id, archived_turns: [1] } }; } },
    sleepFn: async () => {},
    expandDelayMs: 0,
  });

  await harvester.archiveSingleTurn(1, { expandSidePanel: true });
  assert.equal(moreClicks, 1);
  await harvester.archiveSingleTurn(1, { expandSidePanel: true });
  assert.equal(moreClicks, 1, "Second single-turn archive must suppress More-menu flutter");
  await harvester.archiveSingleTurn(1, { expandSidePanel: true, forceReharvest: true });
  assert.equal(moreClicks, 2, "forceReharvest must re-probe single turn");
});

test("test_extractThinkingPayload_broadDom", async () => {
  const respEl = new SynthNode("MODEL-RESPONSE");
  const thoughtView = new SynthNode("THOUGHT-VIEW", { className: "thinking-process" });
  let expanded = false;
  const bodyNode = new SynthNode("DIV", { className: "thoughts-content", text: "" });
  const toggleBtn = new SynthNode("BUTTON", {
    attrs: { "aria-expanded": "false", "aria-label": "Thought for 1m 14s" },
    text: "Thought for 1m 14s",
    onClick: () => {
      expanded = !expanded;
      toggleBtn.attrs["aria-expanded"] = expanded ? "true" : "false";
      bodyNode._ownText = expanded ? "Verified call-span lexer invariants and 12 KB slice pack." : "";
    },
  });
  thoughtView.appendChild(toggleBtn);
  thoughtView.appendChild(bodyNode);
  respEl.appendChild(thoughtView);
  const answerP = new SynthNode("P", { text: "Final answer prose." });
  respEl.appendChild(answerP);

  const harvester = new GeminiChatHarvester({ expandDelayMs: 0 });
  const extracted = await harvester.extractThinkingPayload(respEl, { expandInline: true });
  assert.equal(extracted.thinking_markdown, "Verified call-span lexer invariants and 12 KB slice pack.");
  assert.equal(extracted.thought_duration_sec, 74);
  assert.equal(toggleBtn.attrs["aria-expanded"], "false");
  assert.equal(GeminiChatHarvester.serializeResponseMarkdown(respEl), "Final answer prose.");
});

function buildMockTurn({
  id, omitMessageId = false, collapsedPrompt, fullPrompt, chipName, chipSize, thoughtBody,
  codeLang, codeText, proseText, includeActionBar = true, errorAlert = "", onExpandFocusYank = null,
}) {
  const userEl = new SynthNode("USER-QUERY", { attrs: omitMessageId ? {} : { "data-message-id": `u-${id}` } });
  const promptBox = new SynthNode("DIV", { text: collapsedPrompt || fullPrompt });
  userEl.appendChild(promptBox);
  let expandClickCount = 0, collapseClicked = false, thoughtClickCount = 0, moreClickCount = 0;

  if (collapsedPrompt) {
    userEl.appendChild(new SynthNode("BUTTON", {
      attrs: { "aria-label": "Expand text", "aria-expanded": "false" },
      onClick: (btn) => {
        expandClickCount += 1;
        promptBox._ownText = fullPrompt;
        btn.setAttribute("aria-label", "Collapse text");
        btn.setAttribute("aria-expanded", "true");
        if (typeof onExpandFocusYank === "function") onExpandFocusYank();
      },
    }));
  } else {
    userEl.appendChild(new SynthNode("BUTTON", {
      attrs: { "aria-label": "Collapse text", "aria-expanded": "true" },
      onClick: () => { collapseClicked = true; },
    }));
  }
  if (chipName) {
    const chip = new SynthNode("USER-QUERY-FILE-PREVIEW", { attrs: { "data-file-name": chipName } });
    chip.appendChild(new SynthNode("#text", { text: chipName }));
    if (chipSize) chip.appendChild(new SynthNode("#text", { text: chipSize }));
    userEl.appendChild(chip);
  }
  const respEl = new SynthNode("MODEL-RESPONSE", { attrs: omitMessageId ? {} : { "data-message-id": `r-${id}` } });
  let hdrBtn = null;
  if (thoughtBody !== null && thoughtBody !== undefined) {
    const th = new SynthNode("MODEL-THOUGHTS");
    let bodyNode = null;
    hdrBtn = new SynthNode("BUTTON", {
      className: "thoughts-header", attrs: { "aria-expanded": "false" }, text: "Show thinking (8.5s)",
      onClick: (b) => {
        thoughtClickCount += 1;
        if (b.getAttribute("aria-expanded") !== "true") {
          b.setAttribute("aria-expanded", "true");
          if (!bodyNode) { bodyNode = new SynthNode("DIV", { text: thoughtBody }); th.appendChild(bodyNode); }
        } else b.setAttribute("aria-expanded", "false");
      },
    });
    th.appendChild(hdrBtn);
    respEl.appendChild(th);
  }
  if (proseText) {
    const p = new SynthNode("P");
    p.appendChild(new SynthNode("#text", { text: proseText }));
    respEl.appendChild(p);
  }
  if (codeText) {
    const cb = new SynthNode("CODE-BLOCK");
    cb.appendChild(new SynthNode("DIV", { className: "code-block-decoration", text: `${codeLang || "python"} Copy code` }));
    const pre = new SynthNode("PRE");
    pre.appendChild(new SynthNode("CODE", { className: `language-${codeLang || "python"}`, text: codeText }));
    cb.appendChild(pre);
    respEl.appendChild(cb);
  }
  respEl.appendChild(new SynthNode("DIV", { attrs: { "data-gemx-injected": "1" }, text: "⚡ Apply & Test SHOULD BE STRIPPED" }));
  if (errorAlert) respEl.appendChild(new SynthNode("DIV", { attrs: { role: "alert" }, text: errorAlert }));
  if (includeActionBar) {
    const actions = new SynthNode("MESSAGE-ACTIONS");
    actions.appendChild(new SynthNode("BUTTON", { attrs: { "aria-label": "Copy response" } }));
    actions.appendChild(new SynthNode("BUTTON", { attrs: { "aria-label": "More options" }, onClick: () => { moreClickCount += 1; } }));
    respEl.appendChild(actions);
  }
  return {
    userEl, respEl, hdrBtn,
    wasCollapseClicked: () => collapseClicked, getExpandClicks: () => expandClickCount,
    getThoughtClicks: () => thoughtClickCount, getMoreClicks: () => moreClickCount,
  };
}

test("Sprint 3C-R1: GeminiChatHarvester preserves leading prompt chars across avatar/You-said chrome and retains ordered/bulleted lists", async () => {
  const empiricalCases = [
    "i like the idea of slicing the schema into modular shards",
    "why does selected text disappear on composer stamp",
    "I have attached part01 of the family meeting transcript",
    "danger danger danger verify solid-state breaker clearing",
    "houston we have a problem with shifted sync-audit indices",
  ];
  const scroller = Object.assign(new SynthNode("INFINITE-SCROLLER"), { clientHeight: 900, scrollHeight: 900, scrollTop: 0 });
  const docRoot = new SynthNode("BODY");
  docRoot.appendChild(scroller);
  empiricalCases.forEach((promptStr, idx) => {
    const userEl = new SynthNode("USER-QUERY", { attrs: { "data-message-id": `u-emp-${idx + 1}` } });
    userEl.appendChild(new SynthNode("DIV", { className: "user-avatar", text: "WH" }));
    userEl.appendChild(new SynthNode("SPAN", { text: "You said" }));
    userEl.appendChild(new SynthNode("P")).appendChild(new SynthNode("#text", { text: `\u200b${promptStr}` }));
    if (idx === 0) {
      const ol = userEl.appendChild(new SynthNode("OL"));
      for (const itemTxt of ["Keep Takeout timestamps", "Keep GemX DOM tables"]) {
        ol.appendChild(new SynthNode("LI", { attrs: { "data-list": "ordered" } })).appendChild(new SynthNode("#text", { text: itemTxt }));
      }
    }
    const respEl = new SynthNode("MODEL-RESPONSE", { attrs: { "data-message-id": `r-emp-${idx + 1}` } });
    respEl.appendChild(new SynthNode("H6", { text: "Gemini said" }));
    const rOl = respEl.appendChild(new SynthNode("OL"));
    for (const s of [`Step one for turn ${idx + 1}`, `Step two for turn ${idx + 1}`]) {
      rOl.appendChild(new SynthNode("LI")).appendChild(new SynthNode("#text", { text: s }));
    }
    respEl.appendChild(new SynthNode("MESSAGE-ACTIONS")).appendChild(new SynthNode("BUTTON", { attrs: { "aria-label": "Copy response" } }));
    scroller.appendChild(userEl); scroller.appendChild(respEl);
  });
  const doc = { title: "Empirical Clipping Regression - Google Gemini", body: docRoot, documentElement: docRoot, scrollingElement: scroller, querySelector: (s) => docRoot.querySelector(s), querySelectorAll: (s) => docRoot.querySelectorAll(s) };
  const win = { location: { href: "https://gemini.google.com/app/0a696a75bd052b92", pathname: "/app/0a696a75bd052b92" }, WIZ_global_data: { oPEP7c: "wade@hq.example.com" } };
  const archived = [];
  const harvester = new GeminiChatHarvester({ doc, win, bridge: { async archiveChat(p) { archived.push(p); return { ok: true, data: { shorthand: `@chat:${p.chat_id}` } }; } }, stepDelayMs: 0, expandDelayMs: 0, prependWaitMs: 0 });
  const res = await harvester.harvestFullChat({});
  assert.equal(res.ok, true);
  assert.equal(archived[0].turns.length, empiricalCases.length);
  assert.equal(archived[0].turns[0].prompt_markdown, `${empiricalCases[0]}\n1. Keep Takeout timestamps\n2. Keep GemX DOM tables`);
  for (let i = 1; i < empiricalCases.length; i++) assert.equal(archived[0].turns[i].prompt_markdown, empiricalCases[i]);
  assert.equal(archived[0].turns[0].response_markdown, "1. Step one for turn 1\n2. Step two for turn 1");
});

test("GeminiChatHarvester walks virtual scroll top-to-bottom, expands/re-collapses inline thoughts, strips GemX nodes, and preserves code fences", async () => {
  const t1 = buildMockTurn({
    id: "1", collapsedPrompt: "[HIGH] Truncated...", fullPrompt: "[HIGH]\nFull Turn 1 Architectural Seed",
    chipName: "seed_pack.txt", chipSize: "410 KB", thoughtBody: null,
    proseText: "Historical Turn 1 analysis.", codeLang: "python", codeText: "def alpha():\n    return 42",
  });
  const t2 = buildMockTurn({
    id: "2", fullPrompt: "[MED]\nTurn 2 Followup", thoughtBody: "- Verify virtual scroll\n- Preserve fences",
    proseText: "Turn 2 settled output.", codeLang: "javascript", codeText: "export const ok = true;",
  });

  let prependedOlderTurn = false, _scrollTop = 500;
  const scroller = Object.assign(new SynthNode("INFINITE-SCROLLER"), { clientHeight: 400, scrollHeight: 900 });
  const docRoot = new SynthNode("BODY");
  docRoot.appendChild(scroller);
  const syncMountedWindow = () => {
    scroller.children = []; scroller.childNodes = [];
    const active = !prependedOlderTurn || _scrollTop >= 250 ? t2 : t1;
    scroller.appendChild(active.userEl); scroller.appendChild(active.respEl);
  };
  Object.defineProperty(scroller, "scrollTop", {
    get: () => _scrollTop,
    set(v) {
      _scrollTop = v;
      if (v === 0 && !prependedOlderTurn) { prependedOlderTurn = true; scroller.scrollHeight = 1200; }
      syncMountedWindow();
    },
  });
  syncMountedWindow();

  const doc = { title: "HCIP Sovereign Architecture - Google Gemini", body: docRoot, documentElement: docRoot, scrollingElement: scroller, querySelector: (s) => docRoot.querySelector(s), querySelectorAll: (s) => docRoot.querySelectorAll(s) };
  const win = { location: { href: "https://gemini.google.com/u/1/app/830kCompactedChat", pathname: "/u/1/app/830kCompactedChat" }, WIZ_global_data: { oPEP7c: "wade@hq.example.com", S06Grb: "109876543210987654321" } };
  const archivedPayloads = [], progressSteps = [];
  const harvester = new GeminiChatHarvester({
    doc, win, bridge: { async archiveChat(p) { archivedPayloads.push(p); return { ok: true, data: { shorthand: `@chat:${p.chat_id}` } }; } },
    stepDelayMs: 0, expandDelayMs: 0, prependWaitMs: 0,
  });
  const res = await harvester.harvestFullChat({ sprintId: "sprint-3b", includeThoughts: true, onProgress: (p) => progressSteps.push(p) });

  assert.equal(res.ok, true);
  assert.equal(res.chatId, "830kcompactedchat");
  assert.equal(res.turnCount, 2);
  assert.equal(res.shorthand, "@chat:830kcompactedchat");
  assert.equal(t2.wasCollapseClicked(), false);
  assert.equal(t2.hdrBtn.getAttribute("aria-expanded"), "false");
  assert.equal(t1.getMoreClicks(), 0);
  assert.ok(progressSteps.some((p) => p.statusText === "Scrolling to Turn 1..."));

  const sent = archivedPayloads[0];
  assert.equal(sent.account_email, "wade@hq.example.com");
  assert.equal(sent.gaia_user_id, "109876543210987654321");
  assert.equal(sent.url_user_slot, "1");
  assert.equal(sent.turns[0].prompt_markdown, "[HIGH]\nFull Turn 1 Architectural Seed");
  assert.equal(sent.turns[0].thinking_markdown, null);
  assert.deepEqual(sent.turns[0].attachments, [{ filename: "seed_pack.txt", approx_bytes: 419840 }]);
  assert.match(sent.turns[0].response_markdown, /```python\ndef alpha\(\):\n    return 42\n```/);
  assert.equal(sent.turns[0].response_markdown.includes("SHOULD BE STRIPPED"), false);
  assert.equal(sent.turns[1].thinking_markdown, "- Verify virtual scroll\n- Preserve fences");
  assert.equal(sent.turns[1].thought_duration_sec, 8.5);
  assert.match(sent.turns[1].response_markdown, /```javascript\nexport const ok = true;\n```/);
});

test("3B-3 regression: 45-turn scroller harvests in O(N) once per turn despite focus-yank scrollTop resets, skips More menus, extracts custom sidebar title, cleans H6 Gemini said & citation noise, and supports cancelHarvest", async () => {
  const TOTAL_TURNS = 45, TURN_HEIGHT = 260;
  const scroller = Object.assign(new SynthNode("INFINITE-SCROLLER"), { clientHeight: 600, scrollHeight: TOTAL_TURNS * TURN_HEIGHT });
  let _scrollTop = 4000, scrollWriteCount = 0;
  const docRoot = new SynthNode("BODY"), sidebarNav = new SynthNode("NAV");
  const otherLink = new SynthNode("A", { attrs: { href: "/u/1/app/deadbeef00000000" } });
  otherLink.appendChild(new SynthNode("SPAN", { className: "conversation-title", text: "Unrelated Chat" }));
  const targetLink = new SynthNode("A", { className: "conversation selected", attrs: { href: "/u/1/app/bc8f797644fef30f", "aria-current": "page" } });
  targetLink.appendChild(new SynthNode("MAT-ICON", { text: "push_pin" }));
  targetLink.appendChild(new SynthNode("DIV", { className: "conversation-title", text: "push_pin HCIP: v11 Site design more_vert" }));
  targetLink.appendChild(new SynthNode("MAT-ICON", { text: "more_vert" }));
  sidebarNav.appendChild(otherLink); sidebarNav.appendChild(targetLink);
  docRoot.appendChild(sidebarNav); docRoot.appendChild(scroller);

  const turns = [];
  for (let idx = 1; idx <= TOTAL_TURNS; idx++) {
    const t = buildMockTurn({
      id: String(idx), collapsedPrompt: `You said\n[HIGH] Turn ${idx} truncated...`,
      fullPrompt: `You said\n[HIGH]\nTurn ${idx} para one\n\nTurn ${idx} para two\nseed_pack.txt+2`,
      thoughtBody: `Hidden thought ${idx}`, proseText: "",
      onExpandFocusYank: () => { _scrollTop = Math.max(0, _scrollTop - 950); },
    });
    const uBox = t.userEl.children[0];
    t.userEl.children[1].onClick = (btn) => {
      t._countedExpand = (t._countedExpand || 0) + 1;
      uBox._ownText = "";
      for (const [tag, txt] of [["H2", "You said"], ["P", `[HIGH] Turn ${idx} para one`], ["P", `Turn ${idx} para two`], ["P", "seed_pack.txt+2"]]) {
        const nd = new SynthNode(tag); nd.appendChild(new SynthNode("#text", { text: txt })); uBox.appendChild(nd);
      }
      btn.setAttribute("aria-label", "Collapse text"); btn.setAttribute("aria-expanded", "true");
      _scrollTop = Math.max(0, _scrollTop - 950);
    };
    const srH6 = new SynthNode("H6", { text: "Gemini said" });
    const bodyP = new SynthNode("P"); bodyP.appendChild(new SynthNode("#text", { text: `Settled answer for turn ${idx}.` }));
    const badgeP = new SynthNode("P"); badgeP.appendChild(new SynthNode("#text", { text: "GeminiChatHarvester.js+3" }));
    t.respEl.children.splice(1, 0, srH6, bodyP, badgeP);
    srH6.parentElement = bodyP.parentElement = badgeP.parentElement = t.respEl;
    t.respEl.childNodes.splice(1, 0, srH6, bodyP, badgeP);
    turns.push(t);
  }
  const syncWindow = () => {
    scroller.children = []; scroller.childNodes = [];
    const firstIdx = Math.max(0, Math.floor(_scrollTop / TURN_HEIGHT) - 2), lastIdx = Math.min(TOTAL_TURNS - 1, firstIdx + 7);
    for (let k = firstIdx; k <= lastIdx; k++) { scroller.appendChild(turns[k].userEl); scroller.appendChild(turns[k].respEl); }
  };
  Object.defineProperty(scroller, "scrollTop", {
    get: () => _scrollTop,
    set(v) { scrollWriteCount += 1; _scrollTop = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, Number(v) || 0)); syncWindow(); },
  });
  syncWindow();

  const doc = { title: "Google Gemini", body: docRoot, documentElement: docRoot, scrollingElement: scroller, querySelector: (s) => docRoot.querySelector(s), querySelectorAll: (s) => docRoot.querySelectorAll(s) };
  const win = { location: { href: "https://gemini.google.com/u/1/app/bc8f797644fef30f", pathname: "/u/1/app/bc8f797644fef30f" }, WIZ_global_data: { oPEP7c: "wade@hq.example.com" } };
  const archived = [], bridge = { async archiveChat(p) { archived.push(p); return { ok: true, data: { shorthand: `@chat:${p.chat_id}` } }; } };

  assert.equal(GeminiChatHarvester.extractCustomChatTitle(doc, "bc8f797644fef30f"), "HCIP: v11 Site design");
  assert.equal(GeminiChatHarvester.extractCustomChatTitle({ title: "Google Gemini" }, "missing"), "");

  const harvester = new GeminiChatHarvester({ doc, win, bridge, stepDelayMs: 0, expandDelayMs: 0, prependWaitMs: 0 });
  const res = await harvester.harvestFullChat({ includeThoughts: true });
  assert.equal(res.ok, true);
  assert.equal(res.turnCount, TOTAL_TURNS);
  assert.equal(res.title, "HCIP: v11 Site design");
  assert.equal(archived[0].title, "HCIP: v11 Site design");
  assert.ok(scrollWriteCount < 60, `Expected monotonic O(N) scroll steps < 60, got ${scrollWriteCount}`);

  for (let i = 0; i < TOTAL_TURNS; i++) {
    assert.equal(turns[i]._countedExpand, 1, `Turn ${i + 1} should expand prompt exactly once`);
    assert.equal(turns[i].getThoughtClicks(), 2, `Turn ${i + 1} should expand + re-collapse inline thoughts once`);
    assert.equal(turns[i].hdrBtn.getAttribute("aria-expanded"), "false");
    assert.equal(turns[i].getMoreClicks(), 0);
    assert.equal(archived[0].turns[i].thinking_markdown, `Hidden thought ${i + 1}`);
    assert.equal(archived[0].turns[i].prompt_markdown, `[HIGH] Turn ${i + 1} para one\nTurn ${i + 1} para two`);
    assert.equal(archived[0].turns[i].response_markdown, `Settled answer for turn ${i + 1}.`);
  }

  const cancelHarvester = new GeminiChatHarvester({ doc, win, bridge, stepDelayMs: 0, expandDelayMs: 0, prependWaitMs: 0 });
  const beforeArchiveCount = archived.length;
  const cancelRes = await cancelHarvester.harvestFullChat({ onProgress: ({ current }) => { if (current >= 10) cancelHarvester.cancelHarvest(); } });
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.cancelled, true);
  assert.equal(archived.length, beforeArchiveCount);
});

test("Upward lazy-load regression: ignores decoy mat-sidenav scroller, awaits async prepends + spinner across scrollTop bumps for Turns 1..15, and re-collapses inline thoughts", async () => {
  const TOTAL_TURNS = 15, TURN_HEIGHT = 240, docRoot = new SynthNode("BODY");
  const matSidenav = new SynthNode("MAT-SIDENAV");
  const decoySidenavScroller = Object.assign(new SynthNode("INFINITE-SCROLLER", { id: "decoySidenavScroller", style: { overflowY: "auto" } }), { clientHeight: 600, scrollHeight: 2800, scrollTop: 120 });
  let decoyScrollEvents = 0;
  decoySidenavScroller.addEventListener("scroll", () => { decoyScrollEvents += 1; });
  matSidenav.appendChild(decoySidenavScroller); docRoot.appendChild(matSidenav);

  const outerShell = Object.assign(new SynthNode("DIV", { style: { overflowY: "hidden" } }), { clientHeight: 600, scrollHeight: 3600 });
  const realChatScroller = Object.assign(new SynthNode("DIV", { id: "realChatScroller", style: { overflowY: "auto" } }), { clientHeight: 600 });
  const innerWindowContent = Object.assign(new SynthNode("CHAT-WINDOW-CONTENT", { style: { overflowY: "hidden" } }), { clientHeight: 600, scrollHeight: 2400 });
  realChatScroller.appendChild(innerWindowContent); outerShell.appendChild(realChatScroller); docRoot.appendChild(outerShell);

  const allTurns = Array.from({ length: TOTAL_TURNS }, (_, k) => buildMockTurn({
    id: String(k + 1), collapsedPrompt: `[HIGH] Turn ${k + 1} preview...`, fullPrompt: `[HIGH]\nTurn ${k + 1} full prompt`,
    thoughtBody: `Inline thought ${k + 1}`, proseText: `Turn ${k + 1} response prose.`,
  }));

  let mountedStartIdx = 5, _scrollTop = 1800, activeSpinner = null, prependBusy = false, sawIntermediateStep80 = false, realScrollEvents = 0;
  realChatScroller.scrollHeight = (TOTAL_TURNS - mountedStartIdx) * TURN_HEIGHT;
  const syncMountedTurns = () => {
    innerWindowContent.children = []; innerWindowContent.childNodes = [];
    if (activeSpinner) innerWindowContent.appendChild(activeSpinner);
    const availableCount = TOTAL_TURNS - mountedStartIdx, relFirst = Math.max(0, Math.floor(_scrollTop / TURN_HEIGHT) - 1), relLast = Math.min(availableCount - 1, relFirst + 8);
    for (let r = relFirst; r <= relLast; r++) { innerWindowContent.appendChild(allTurns[mountedStartIdx + r].userEl); innerWindowContent.appendChild(allTurns[mountedStartIdx + r].respEl); }
  };
  Object.defineProperty(realChatScroller, "scrollTop", {
    get: () => _scrollTop,
    set(v) {
      const n = Number(v) || 0;
      if (n === 80) sawIntermediateStep80 = true;
      _scrollTop = Math.max(0, Math.min(Math.max(0, realChatScroller.scrollHeight - realChatScroller.clientHeight), n));
      syncMountedTurns();
    },
  });
  realChatScroller.addEventListener("scroll", () => {
    realScrollEvents += 1;
    if (_scrollTop === 0 && !prependBusy && mountedStartIdx > 0) {
      prependBusy = true;
      if (mountedStartIdx === 5) {
        activeSpinner = new SynthNode("MAT-PROGRESS-SPINNER"); syncMountedTurns();
        setTimeout(() => { activeSpinner = null; mountedStartIdx = 2; realChatScroller.scrollHeight = (TOTAL_TURNS - mountedStartIdx) * TURN_HEIGHT; _scrollTop = 3 * TURN_HEIGHT; prependBusy = false; syncMountedTurns(); }, 15);
      } else if (mountedStartIdx === 2) {
        setTimeout(() => { mountedStartIdx = 0; realChatScroller.scrollHeight = TOTAL_TURNS * TURN_HEIGHT; _scrollTop = 2 * TURN_HEIGHT; prependBusy = false; syncMountedTurns(); }, 3);
      }
    }
  });
  syncMountedTurns();

  const doc = { title: "Google Gemini", body: docRoot, documentElement: docRoot, scrollingElement: docRoot, querySelector: (s) => docRoot.querySelector(s), querySelectorAll: (s) => docRoot.querySelectorAll(s) };
  const win = { Event: globalThis.Event, location: { href: "https://gemini.google.com/u/1/app/bc8f797644fef30f", pathname: "/u/1/app/bc8f797644fef30f" }, getComputedStyle: (el) => ({ overflowY: el?.style?.overflowY || "visible" }), WIZ_global_data: { oPEP7c: "wade@hq.example.com" } };
  assert.equal(GeminiChatHarvester.findConversationScroller(doc, win), realChatScroller);

  const archived = [], progressEvents = [];
  const harvester = new GeminiChatHarvester({
    doc, win, bridge: { async archiveChat(p) { archived.push(p); return { ok: true, data: { shorthand: `@chat:${p.chat_id}` } }; } },
    stepDelayMs: 2, expandDelayMs: 0, prependWaitMs: 6,
  });
  const res = await harvester.harvestFullChat({ includeThoughts: true, onProgress: (p) => progressEvents.push(p) });

  assert.equal(decoyScrollEvents, 0);
  assert.equal(sawIntermediateStep80, true);
  assert.ok(realScrollEvents >= 4);
  assert.ok(progressEvents.some((p) => p.statusText === "Scrolling to Turn 1..."));
  assert.equal(res.ok, true);
  assert.equal(res.turnCount, 15);
  assert.equal(archived[0].turns.length, 15);
  for (let i = 0; i < TOTAL_TURNS; i++) {
    const captured = archived[0].turns[i];
    assert.equal(captured.turn_index, i + 1);
    assert.equal(captured.prompt_markdown, `[HIGH]\nTurn ${i + 1} full prompt`);
    assert.equal(captured.thinking_markdown, `Inline thought ${i + 1}`);
    assert.equal(captured.response_markdown, `Turn ${i + 1} response prose.`);
    assert.equal(allTurns[i].hdrBtn.getAttribute("aria-expanded"), "false");
    assert.equal(allTurns[i].getThoughtClicks(), 2);
    assert.equal(allTurns[i].getMoreClicks(), 0);
  }
});

test("GeminiChatHarvester passively archives settled live turns, snapshots pre-wipe aborted turns, and stays within 200..550 line bounds", async () => {
  const root = new SynthNode("BODY"), stopBtn = new SynthNode("BUTTON", { attrs: { "aria-label": "Stop generating" } });
  const liveTurn = buildMockTurn({ id: "live1", fullPrompt: "[HIGH]\nStream heavy synthesis", proseText: "Halfway streamed output before socket drop", includeActionBar: false });
  root.appendChild(liveTurn.userEl); root.appendChild(liveTurn.respEl); root.appendChild(stopBtn);
  const doc = { body: root, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s) };
  const win = { location: { href: "https://gemini.google.com/app/liveChat42", pathname: "/app/liveChat42" }, WIZ_global_data: { oPEP7c: "wade@hq.example.com" } };
  const turnCalls = [];
  const harvester = new GeminiChatHarvester({ doc, win, bridge: { async archiveTurn(p) { turnCalls.push(p); return { ok: true, data: { ok: true } }; } }, archiveEnabled: false, expandDelayMs: 0 });
  await harvester.observeLiveDom();
  assert.equal(turnCalls.length, 0);
  harvester.setArchiveEnabled(true);
  await harvester.observeLiveDom();
  assert.equal(turnCalls.length, 0);
  stopBtn.remove();
  liveTurn.respEl.children = []; liveTurn.respEl.childNodes = [];
  liveTurn.respEl.appendChild(new SynthNode("DIV", { attrs: { role: "alert" }, text: "Something went wrong. Try again." }));
  await harvester.observeLiveDom();
  assert.equal(turnCalls.length, 1); assert.equal(turnCalls[0].aborted, true); assert.match(turnCalls[0].response_markdown, /Halfway streamed output/);
  liveTurn.respEl.children = []; liveTurn.respEl.childNodes = [];
  liveTurn.respEl.appendChild(new SynthNode("H6", { text: "Gemini said" }));
  liveTurn.respEl.appendChild(new SynthNode("P")).appendChild(new SynthNode("#text", { text: "Clean retry output." }));
  liveTurn.respEl.appendChild(new SynthNode("MESSAGE-ACTIONS")).appendChild(new SynthNode("BUTTON", { attrs: { "aria-label": "Copy response" } }));
  await harvester.observeLiveDom(); await harvester.observeLiveDom();
  assert.equal(turnCalls.length, 2); assert.equal(Boolean(turnCalls[1].aborted), false); assert.equal(turnCalls[1].response_markdown, "Clean retry output.");
  const srcPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../lib/javascript/mxy/chatx/GeminiChatHarvester.js");
  assert.deepEqual(findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "GeminiChatHarvester.js"), []);
});

test("test_harvestFullChat_cancelAndSaveTimeout", async () => {
  assert.equal(GeminiChatHarvester.DEFAULT_ARCHIVE_SAVE_TIMEOUT_MS, 90000);
  const scroller = Object.assign(new SynthNode("INFINITE-SCROLLER"), { clientHeight: 700, scrollHeight: 700, scrollTop: 0 });
  const root = new SynthNode("BODY"); root.appendChild(scroller);
  const t1 = buildMockTurn({ id: "save1", fullPrompt: "[HIGH]\nArchive cancel check", thoughtBody: null, proseText: "Settled response." });
  scroller.appendChild(t1.userEl); scroller.appendChild(t1.respEl);
  const doc = { hidden: false, title: "Save Lock Test - Google Gemini", body: root, documentElement: root, scrollingElement: scroller, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s) };
  const win = { location: { href: "https://gemini.google.com/app/saveLock99", pathname: "/app/saveLock99" }, WIZ_global_data: { oPEP7c: "wade@hq.example.com" } };
  const seenStatuses = [], seenOpts = [], swSleeps = [];
  let enteredSave = false, saveShouldHang = true;
  const bridge = {
    async runtimeMessenger(msg) { swSleeps.push(msg); await new Promise((r) => setTimeout(r, 12)); return { ok: true }; },
    archiveChat(_p, opts) { seenOpts.push(opts); enteredSave = true; return saveShouldHang ? new Promise(() => {}) : Promise.resolve({ ok: true, data: { shorthand: "@chat:savelock99" } }); },
  };
  const harvester = new GeminiChatHarvester({ doc, win, bridge, stepDelayMs: 0, expandDelayMs: 0, prependWaitMs: 0 });
  const hungRun = harvester.harvestFullChat({ onProgress: ({ statusText }) => { if (statusText) seenStatuses.push(statusText); } });
  for (let i = 0; i < 10 && !enteredSave; i++) await new Promise((r) => setTimeout(r, 2));
  assert.equal(enteredSave && harvester.harvestInFlight && seenOpts[0].timeoutMs === 90000, true);
  assert.ok(seenStatuses.includes("Archiving 1 turns..."));
  assert.equal(harvester.cancelHarvest(), true);
  const cancelOut = await hungRun;
  assert.equal(cancelOut.ok === false && cancelOut.cancelled === true && !harvester.harvestInFlight, true);
  saveShouldHang = false;
  const retryOut = await harvester.harvestFullChat({});
  assert.equal(retryOut.ok && retryOut.shorthand === "@chat:savelock99", true);
  doc.hidden = true; win.setTimeout = () => 1; win.clearTimeout = () => {}; saveShouldHang = true;
  const timeoutOut = await harvester.harvestFullChat({ archiveSaveTimeoutMs: 30 });
  assert.equal(timeoutOut.ok === false && timeoutOut.timedOut === true && swSleeps.length >= 1 && !harvester.harvestInFlight, true);
});

test("test_serializePromptMarkdown_stripsReceipts", async () => {
  const fullPrompt = [
    "[HIGH]", "Apply Batch 5 while keeping fenced example:", "```text",
    "[WMC-BLOCK-RECEIPTS v1 t=2: T1#1=SKIPPED(EXEC)]", "```", "",
    "[WMC-BLOCK-RECEIPTS v1 t=3: T2#1=APPLIED(FILE) T2#2=SKIPPED(EXEC)]",
  ].join("\n");
  const turn = buildMockTurn({ id: "rcpt1", fullPrompt, thoughtBody: null, proseText: "Confirmed clean prompt archive." });
  const serialized = GeminiChatHarvester.serializePromptMarkdown(turn.userEl);
  assert.equal(serialized.includes("T2#1=APPLIED(FILE)"), false);
  assert.equal(serialized.includes("[WMC-BLOCK-RECEIPTS v1 t=2: T1#1=SKIPPED(EXEC)]"), true);

  const root = new SynthNode("BODY");
  root.appendChild(turn.userEl);
  root.appendChild(turn.respEl);
  const archivedTurns = [];
  const harvester = new GeminiChatHarvester({
    doc: { body: root, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s) },
    win: { location: { href: "https://gemini.google.com/app/rcptChat1", pathname: "/app/rcptChat1" } },
    bridge: { async archiveTurn(p) { archivedTurns.push(p); return { ok: true }; } },
    archiveEnabled: true, expandDelayMs: 0,
  });
  await harvester.observeLiveDom();
  assert.equal(archivedTurns.length, 1);
  assert.equal(archivedTurns[0].prompt_markdown.includes("T2#1=APPLIED(FILE)"), false);
});

test("test_harvestFullChat_workerTimerFast2nd", async () => {
  const TOTAL = 16, H = 220;
  const scroller = Object.assign(new SynthNode("INFINITE-SCROLLER", { style: { overflowY: "auto" } }), { clientHeight: 660, scrollHeight: TOTAL * H });
  const root = new SynthNode("BODY");
  root.appendChild(scroller);
  const specs = Array.from({ length: TOTAL }, (_, k) => ({
    prompt: k === 3 || k === 7 ? "[MED]\nContinue" : `[HIGH]\nFull prompt ${k + 1}`,
    thought: `Thought ${k + 1}`,
    prose: k === 3 || k === 7 ? "Done." : `Answer ${k + 1}.`,
  }));
  let thoughtClicksByTurn = new Array(TOTAL).fill(0);
  // Virtual-scroll rebuilds brand-new DOM nodes without data-message-id on every scroll write
  const buildLiveTurnNode = (idx) => {
    const sp = specs[idx];
    const t = buildMockTurn({ id: `remount-${idx + 1}`, omitMessageId: true, fullPrompt: sp.prompt, thoughtBody: sp.thought, proseText: sp.prose });
    const origClick = t.hdrBtn.onClick;
    t.hdrBtn.onClick = (b) => { thoughtClicksByTurn[idx] += 1; origClick(b); };
    t.respEl.appendChild(new SynthNode("DIV", { attrs: { role: "progressbar" } }));
    t.respEl.appendChild(new SynthNode("AUDIO-PREVIEW")).appendChild(new SynthNode("MAT-SPINNER"));
    return t;
  };
  let sTop = (TOTAL - 3) * H, scrollWrites = 0;
  const syncView = () => {
    scroller.children = []; scroller.childNodes = [];
    const lo = Math.max(0, Math.floor(sTop / H) - 1), hi = Math.min(specs.length - 1, lo + 5);
    for (let i = lo; i <= hi; i++) { const fresh = buildLiveTurnNode(i); scroller.appendChild(fresh.userEl); scroller.appendChild(fresh.respEl); }
  };
  Object.defineProperty(scroller, "scrollTop", {
    get: () => sTop,
    set: (v) => { scrollWrites += 1; sTop = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, Number(v) || 0)); syncView(); },
  });
  syncView();
  const doc = { title: "Fast 2nd Harvest", body: root, documentElement: root, scrollingElement: scroller, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s) };
  const win = { location: { href: "https://gemini.google.com/app/fast2nd77", pathname: "/app/fast2nd77" }, getComputedStyle: (el) => ({ overflowY: el?.style?.overflowY || "visible" }) };
  const archived = [], workerSleeps = [], origSleep = WorkerTimer.sleep;
  WorkerTimer.sleep = async (ms) => { workerSleeps.push(ms); };
  try {
    const harvester = new GeminiChatHarvester({ doc, win, bridge: { async archiveChat(p) { archived.push(p); return { ok: true, data: { shorthand: "@chat:fast2nd77" } }; } } });
    assert.equal(harvester._hasActiveLoadSpinner(scroller), false);

    // 1. Fast Harvest (default includeThoughts: false): zero collapsed thought-toggle clicks, duration header preserved, content-hash keys cached
    const r1 = await harvester.harvestFullChat({});
    assert.equal(r1.ok, true);
    assert.equal(r1.cacheHit, false);
    assert.equal(r1.turnCount, TOTAL);
    assert.ok(workerSleeps.length > 3);
    assert.equal(thoughtClicksByTurn.every((c) => c === 0), true, "Fast Harvest must click 0 collapsed thought toggles");
    assert.equal(archived[0].turns[0].thought_duration_sec, 8.5);
    assert.equal(archived[0].turns[0].thinking_markdown, null);
    const cachedState = harvester.turnCache.getChatState("fast2nd77");
    assert.match(cachedState.anchorKey, /^ch:[0-9a-f]{16}$/);
    assert.equal(cachedState.prefixEntries.some((e) => e.key.startsWith("uid:hv-")), false);
    assert.equal(cachedState.prefixEntries[7].key.endsWith(":2"), true, "Duplicate content turn disambiguated");

    // 2. Second Fast Harvest hits content-hash cache across remounted virtual-scroll DOM nodes
    workerSleeps.length = 0; scrollWrites = 0;
    const r2 = await harvester.harvestFullChat({});
    assert.equal(r2.ok, true);
    assert.equal(r2.cacheHit, true);
    assert.equal(r2.cachedTurnCount, TOTAL - 1);
    assert.equal(r2.turnCount, TOTAL);
    assert.equal(scrollWrites, 1);
    assert.equal(thoughtClicksByTurn.every((c) => c === 0), true);

    // 3. Appending Turn 17 hits cached prefix 1..15 and scrapes Turns 16..17 with 0 thought clicks
    specs.push({ prompt: "[MED]\nTurn 17 tail", thought: "Thought 17", prose: "Answer 17." });
    thoughtClicksByTurn.push(0);
    scroller.scrollHeight = specs.length * H;
    sTop = (specs.length - 3) * H;
    syncView();
    const r3 = await harvester.harvestFullChat({});
    assert.equal(r3.cacheHit, true);
    assert.equal(r3.turnCount, TOTAL + 1);
    assert.equal(archived.at(-1).turns[TOTAL].response_markdown, "Answer 17.");
    assert.equal(thoughtClicksByTurn.every((c) => c === 0), true);

    // 4. Deep Harvest (includeThoughts: true) upgrades cache and clicks inline thought toggles
    const rDeep = await harvester.harvestFullChat({ includeThoughts: true });
    assert.equal(rDeep.ok, true);
    assert.equal(rDeep.cacheHit, false);
    assert.equal(archived.at(-1).turns[0].thinking_markdown, "Thought 1");
    assert.equal(thoughtClicksByTurn.every((c) => c === 2), true);
  } finally {
    WorkerTimer.sleep = origSleep;
  }
});

test("test_harvestFullChat_weakMapAndOffsetStep", async () => {
  const fastRoot = new SynthNode("BODY"), fastScroller = Object.assign(new SynthNode("INFINITE-SCROLLER", { style: { overflowY: "auto" } }), { clientHeight: 600, scrollHeight: 1800 });
  fastRoot.appendChild(fastScroller);
  let fastTop = 1200, fastScrollWrites = 0;
  Object.defineProperty(fastScroller, "scrollTop", { get: () => fastTop, set: (v) => { fastScrollWrites += 1; fastTop = v; } });
  const fastClones = new Array(6).fill(0);
  for (let i = 0; i < 6; i++) {
    const t = buildMockTurn({ id: `fm-${i + 1}`, omitMessageId: true, fullPrompt: `[MED]\nFast turn ${i + 1}`, thoughtBody: null, proseText: `Fast answer ${i + 1}.` });
    Object.assign(t.userEl, { offsetTop: i * 300, offsetHeight: 100 }); Object.assign(t.respEl, { offsetTop: i * 300 + 100, offsetHeight: 200 });
    const origClone = t.respEl.cloneNode.bind(t.respEl);
    t.respEl.cloneNode = (d) => { fastClones[i] += 1; return origClone(d); };
    fastScroller.appendChild(t.userEl); fastScroller.appendChild(t.respEl);
  }
  const fastArchived = [], fastHarvester = new GeminiChatHarvester({
    doc: { title: "Single Pass", body: fastRoot, documentElement: fastRoot, scrollingElement: fastScroller, querySelector: (s) => fastRoot.querySelector(s), querySelectorAll: (s) => fastRoot.querySelectorAll(s) },
    win: { location: { href: "https://gemini.google.com/app/singlePass06", pathname: "/app/singlePass06" }, getComputedStyle: (el) => ({ overflowY: el?.style?.overflowY || "visible" }) },
    bridge: { async archiveChat(p) { fastArchived.push(p); return { ok: true, data: { shorthand: "@chat:singlepass06" } }; } },
  });
  const f1 = await fastHarvester.harvestFullChat({});
  assert.equal(f1.ok && f1.turnCount === 6 && fastScrollWrites === 0, true); assert.equal(fastArchived[0].force_title, undefined); assert.deepEqual(fastClones, [1, 1, 1, 1, 1, 1]);
  const f2 = await fastHarvester.harvestFullChat({ forceFull: true, titleOverride: "chatx: Sprint SPRINT-FINISHER", forceTitle: true });
  assert.equal(f2.turnCount === 6 && fastScrollWrites === 0 && f2.forceTitle === true, true); assert.equal(f2.title, "chatx: Sprint SPRINT-FINISHER");
  assert.equal(fastArchived[1].canonical_title, "chatx: Sprint SPRINT-FINISHER"); assert.equal(fastArchived[1].force_title, true); assert.deepEqual(fastClones, [1, 1, 1, 1, 1, 1]);

  const vRoot = new SynthNode("BODY"), TURN_H = 300, V_TOTAL = 12, vScroller = Object.assign(new SynthNode("INFINITE-SCROLLER", { style: { overflowY: "auto" } }), { clientHeight: 600, scrollHeight: V_TOTAL * TURN_H });
  vRoot.appendChild(vScroller);
  const vClones = new Array(V_TOTAL).fill(0), steppedTops = [], progressLabels = [];
  const vTurns = Array.from({ length: V_TOTAL }, (_, i) => {
    const t = buildMockTurn({ id: `vt-${i + 1}`, omitMessageId: true, fullPrompt: `[HIGH]\nVTurn ${i + 1}`, thoughtBody: null, proseText: `VResp ${i + 1}.` });
    Object.assign(t.userEl, { offsetTop: i * TURN_H, offsetHeight: 100 }); Object.assign(t.respEl, { offsetTop: i * TURN_H + 100, offsetHeight: 200 });
    const origClone = t.respEl.cloneNode.bind(t.respEl); t.respEl.cloneNode = (d) => { vClones[i] += 1; return origClone(d); };
    return t;
  });
  let vTop = 0;
  const syncV = () => { vScroller.children = []; vScroller.childNodes = []; const lo = Math.floor(vTop / TURN_H), hi = Math.min(V_TOTAL - 1, lo + 4); for (let i = lo; i <= hi; i++) { vScroller.appendChild(vTurns[i].userEl); vScroller.appendChild(vTurns[i].respEl); } };
  Object.defineProperty(vScroller, "scrollTop", { get: () => vTop, set: (v) => { vTop = v; steppedTops.push(v); syncV(); } }); syncV();
  const vHarvester = new GeminiChatHarvester({
    doc: { title: "Offset Walk", body: vRoot, documentElement: vRoot, scrollingElement: vScroller, querySelector: (s) => vRoot.querySelector(s), querySelectorAll: (s) => vRoot.querySelectorAll(s) },
    win: { location: { href: "https://gemini.google.com/app/offsetWalk12", pathname: "/app/offsetWalk12" }, getComputedStyle: (el) => ({ overflowY: el?.style?.overflowY || "visible" }) },
    bridge: { async archiveChat() { return { ok: true, data: { shorthand: "@chat:offsetwalk12" } }; } }, stepDelayMs: 0, expandDelayMs: 0, prependWaitMs: 0,
  });
  const vr = await vHarvester.harvestFullChat({ onProgress: ({ statusText }) => { if (statusText) progressLabels.push(statusText); } });
  assert.equal(vr.ok && vr.turnCount === 12, true); assert.equal(progressLabels.includes("Scrolling to Turn 1..."), false);
  assert.deepEqual(steppedTops.slice(0, 2), [1200, 2400]); assert.deepEqual(vClones, new Array(V_TOTAL).fill(1));
});

test("test_harvestFullChat_lazyPrepend", async () => {
  const root = new SynthNode("BODY"), scroller = Object.assign(new SynthNode("INFINITE-SCROLLER", { style: { overflowY: "auto" } }), { clientHeight: 600, scrollHeight: 3000 });
  root.appendChild(scroller);
  const all24 = Array.from({ length: 24 }, (_, i) => buildMockTurn({ id: `lp-${i + 1}`, omitMessageId: true, fullPrompt: `[MED]\nTurn ${i + 1}`, thoughtBody: null, proseText: `Reply ${i + 1}.` }));
  let minMounted = 14, sTop = 2400, gcsCalls = 0;
  const renderMounted = () => { scroller.children = []; scroller.childNodes = []; for (let i = minMounted; i < 24; i++) { scroller.appendChild(all24[i].userEl); scroller.appendChild(all24[i].respEl); } };
  Object.defineProperty(scroller, "scrollTop", {
    get: () => sTop,
    set: (v) => { sTop = Math.max(0, Number(v) || 0); if (sTop === 0 && minMounted > 0) { minMounted = Math.max(0, minMounted - 7); scroller.scrollHeight += 2100; renderMounted(); } },
  });
  renderMounted();
  const win = { location: { href: "https://gemini.google.com/app/lazy24chat", pathname: "/app/lazy24chat" } };
  win.getComputedStyle = function strictGcs(el) { if (this !== win) throw new TypeError("Illegal invocation"); gcsCalls += 1; return { overflowY: el?.style?.overflowY || "visible" }; };
  const archived = [], harvester = new GeminiChatHarvester({
    doc: { title: "Lazy 24", body: root, documentElement: root, scrollingElement: scroller, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s) },
    win, bridge: { async archiveChat(p) { archived.push(p); return { ok: true, data: { shorthand: "@chat:lazy24chat" } }; } }, stepDelayMs: 0, expandDelayMs: 0, prependWaitMs: 0,
  });
  const r1 = await harvester.harvestFullChat({});
  assert.equal(r1.ok, true); assert.equal(r1.turnCount, 24); assert.equal(archived[0].turns[0].prompt_markdown, "[MED]\nTurn 1"); assert.ok(gcsCalls >= 1);
  const r2 = await harvester.harvestFullChat({});
  assert.equal(r2.ok, true); assert.equal(r2.turnCount, 24, "Repeat harvest must stay 24, never 33");
});

test("test_observeLiveDom_settlementThink", async () => {
  const root = new SynthNode("BODY"), t1 = buildMockTurn({ id: "live-th-1", fullPrompt: "[HIGH]\nAnalyze", thoughtBody: "Settled hidden reasoning.", proseText: "Final answer." });
  root.appendChild(t1.userEl); root.appendChild(t1.respEl);
  const archived = [], harvester = new GeminiChatHarvester({
    doc: { title: "Live Think", body: root, documentElement: root, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s) },
    win: { location: { href: "https://gemini.google.com/app/livethink1", pathname: "/app/livethink1" } },
    bridge: { async archiveTurn(p) { archived.push(p); return { ok: true }; } }, archiveEnabled: true, expandDelayMs: 0,
  });
  const res = await harvester.observeLiveDom({});
  assert.equal(res.archived, 1); assert.equal(archived[0].thinking_markdown, "Settled hidden reasoning."); assert.equal(archived[0].thought_duration_sec, 8.5); assert.equal(t1.hdrBtn.getAttribute("aria-expanded"), "false");
});

test("test_observeLiveDom_monotonic", async () => {
  const root = new SynthNode("BODY");
  const t18 = buildMockTurn({ id: "virt-18", fullPrompt: "[HIGH]\nCheck dunder\n[WMC-KV t=18 pin=112233]", thoughtBody: null, proseText: "Preserve " });
  t18.respEl.appendChild(new SynthNode("FILE-PREVIEW-CHIP", { className: "file-preview-chip", text: "pack.txt" }));
  const strongInit = new SynthNode("STRONG", { text: "init" });
  t18.respEl.querySelector("P").appendChild(strongInit);
  root.appendChild(t18.userEl); root.appendChild(t18.respEl);
  const calls = [], savedEvents = [];
  const doc = { body: root, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s) };
  const win = { location: { href: "https://gemini.google.com/app/mono18", pathname: "/app/mono18" } };
  const harvester = new GeminiChatHarvester({
    doc, win, archiveEnabled: true, expandDelayMs: 0,
    onTurnArchived: (ev) => savedEvents.push(ev),
    bridge: { async archiveTurn(p) { calls.push(p); return { ok: true, data: { archived_turns: [18], saving_turns: [] } }; } },
  });
  const res = await harvester.observeLiveDom({});
  assert.equal(res.archived, 1);
  assert.equal(calls[0].turn_index, 18);
  assert.equal(calls[0].response_markdown.includes("pack.txt"), false);
  assert.ok(calls[0].response_markdown.includes("__init__"));
  assert.deepEqual(savedEvents[0].archivedTurns, [18]);
});

test("test_archiveSingleTurn_deep", async () => {
  const root = new SynthNode("BODY");
  const t9 = buildMockTurn({ id: "single-9", fullPrompt: "[MED]\nSingle repair\n[WMC-KV t=9 pin=445566]", thoughtBody: "Deep thought 9.", proseText: "Repaired turn 9." });
  root.appendChild(t9.userEl); root.appendChild(t9.respEl);
  const calls = [], saving = [];
  const doc = { body: root, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s) };
  const win = { location: { href: "https://gemini.google.com/app/single09", pathname: "/app/single09" } };
  const harvester = new GeminiChatHarvester({
    doc, win, expandDelayMs: 0, onTurnSaving: (ev) => saving.push(ev.turnIndex),
    bridge: { async archiveTurn(p) { calls.push(p); return { ok: true, data: { archived_turns: [9], saving_turns: [] } }; } },
  });
  const out = await harvester.archiveSingleTurn(9);
  assert.equal(out.ok, true);
  assert.deepEqual(saving, [9]);
  assert.equal(calls[0].turn_index, 9);
  assert.equal(calls[0].thinking_markdown, "Deep thought 9.");
  const miss = await harvester.archiveSingleTurn(99);
  assert.equal(miss.ok, false);
  assert.equal(miss.notMounted, true);
});
