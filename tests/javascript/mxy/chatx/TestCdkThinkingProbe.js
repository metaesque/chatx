import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { CdkThinkingProbe } from "../../../../lib/javascript/mxy/chatx/CdkThinkingProbe.js";

function makeNode(tagName, opts = {}) {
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
    dispatched: [],
    onClick: opts.onClick || null,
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
      this.dispatched.push(ev);
      if (typeof opts.onEvent === "function") opts.onEvent(ev, this);
      return true;
    },
    matches(selList) {
      const matchOne = (el, tok) => {
        if (tok === "#wmc-gemx-root") return el.id === "wmc-gemx-root";
        if (tok.startsWith("#")) return el.id === tok.slice(1);
        if (tok === "[data-gemx-injected]") return el.getAttribute("data-gemx-injected") !== null;
        if (tok === "[id]") return Boolean(el.id);
        if (tok.startsWith(".")) return String(el.className).split(/\s+/).includes(tok.slice(1));
        const mEq = tok.match(/^([a-z0-9-]*)?\[([a-z0-9-]+)="([^"]+)"\]$/i);
        if (mEq) {
          return (!mEq[1] || el.tagName === mEq[1].toUpperCase()) && String(el.getAttribute(mEq[2]) || "") === mEq[3];
        }
        const mPre = tok.match(/^([a-z0-9-]*)?\[([a-z0-9-]+)\^="([^"]+)"\]$/i);
        if (mPre) {
          return (!mPre[1] || el.tagName === mPre[1].toUpperCase()) && String(el.getAttribute(mPre[2]) || "").startsWith(mPre[3]);
        }
        const mSub = tok.match(/^([a-z0-9-]*)?\[([a-z0-9-]+)\*="([^"]+)"(?:\s+i)?\]$/i);
        if (mSub) {
          return (!mSub[1] || el.tagName === mSub[1].toUpperCase()) && String(el.getAttribute(mSub[2]) || "").toLowerCase().includes(mSub[3].toLowerCase());
        }
        return el.tagName === tok.toUpperCase();
      };
      return String(selList || "").split(",").map((s) => s.trim()).filter(Boolean).some((sel) => {
        const parts = sel.match(/(?:[^\s[\]]+|\[[^\]]*\])+/g) || [];
        if (parts.length === 1) return matchOne(this, parts[0]);
        if (!matchOne(this, parts[parts.length - 1])) return false;
        let cur = this.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !matchOne(cur, parts[i])) cur = cur.parentElement;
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

test("test_findMoreMenuButton_luminous", () => {
  const resp = makeNode("MODEL-RESPONSE");
  const injected = resp.appendChild(makeNode("DIV", { attrs: { "data-gemx-injected": "1" } }));
  injected.appendChild(makeNode("BUTTON", { attrs: { "data-test-id": "more-menu-button" } }));
  const actions = resp.appendChild(makeNode("MESSAGE-ACTIONS"));
  const host = actions.appendChild(
    makeNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button", arialabel: "Show more options" } })
  );
  const innerBtn = host.appendChild(
    makeNode("BUTTON", {
      attrs: { "aria-label": "Show more options", "aria-haspopup": "true", "aria-expanded": "false", "aria-controls": "ng-menu-7" },
    })
  );
  assert.equal(CdkThinkingProbe.findMoreMenuButton(resp), innerBtn);

  const legacyResp = makeNode("MODEL-RESPONSE");
  const legacyBtn = legacyResp.appendChild(makeNode("MESSAGE-ACTIONS")).appendChild(
    makeNode("BUTTON", { attrs: { "aria-label": "More options" } })
  );
  assert.equal(CdkThinkingProbe.findMoreMenuButton(legacyResp), legacyBtn);
});

test("test_resolveMenuOverlay_controls", () => {
  const doc = makeNode("DIV");
  const cdk = doc.appendChild(makeNode("DIV", { className: "cdk-overlay-container" }));
  cdk.appendChild(makeNode("DIV", { className: "mat-mdc-menu-panel", attrs: { role: "menu" }, text: "Copy menu" }));
  const ngMenu = cdk.appendChild(makeNode("DIV", { id: "ng-menu-42", className: "cdk-menu", attrs: { role: "menu" } }));
  const btn = makeNode("BUTTON", { attrs: { "aria-controls": "ng-menu-42" } });

  const byCtrl = CdkThinkingProbe.resolveMenuOverlay(btn, doc);
  assert.equal(byCtrl?.overlay, ngMenu);
  assert.equal(byCtrl?.matchedBy, "aria-controls");
  assert.equal(byCtrl?.controlId, "ng-menu-42");

  const fallbackBtn = makeNode("BUTTON", { attrs: { "aria-label": "Show more options" } });
  const byFallback = CdkThinkingProbe.resolveMenuOverlay(fallbackBtn, doc);
  assert.equal(byFallback?.overlay, ngMenu);
  assert.equal(byFallback?.matchedBy, "cdk-fallback");
});

test("test_openMoreMenuAndFindThinking_cdk", async () => {
  const doc = makeNode("DIV");
  const cdk = doc.appendChild(makeNode("DIV", { className: "cdk-overlay-container" }));
  const resp = doc.appendChild(makeNode("MODEL-RESPONSE"));
  const host = resp.appendChild(makeNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } }));
  let pollTicks = 0;
  let thinkingClicked = 0;
  let menuEl = null;
  const innerBtn = host.appendChild(
    makeNode("BUTTON", {
      attrs: { "aria-label": "Show more options", "aria-expanded": "false", "aria-controls": "ng-menu-88" },
      onClick(b) {
        b.setAttribute("aria-expanded", "true");
        menuEl = cdk.appendChild(makeNode("DIV", { id: "ng-menu-88", attrs: { role: "menu" } }));
      },
    })
  );

  const res = await CdkThinkingProbe.openMoreMenuAndFindThinking(resp, doc, {
    pollIntervalMs: 10,
    maxWaitMs: 60,
    sleepFn: async () => {
      pollTicks += 1;
      if (pollTicks === 2 && menuEl) {
        menuEl.appendChild(makeNode("BUTTON", { attrs: { role: "menuitem" }, text: "Export to Docs" }));
        menuEl.appendChild(
          makeNode("BUTTON", {
            attrs: { role: "menuitem" },
            text: "Show thinking steps",
            onClick() { thinkingClicked += 1; },
          })
        );
      }
    },
  });
  assert.equal(res.opened, true);
  assert.equal(res.clicked, true);
  assert.equal(res.matchedBy, "aria-controls");
  assert.equal(innerBtn.clicks, 1);
  assert.equal(thinkingClicked, 1);

  const alreadyOpen = await CdkThinkingProbe.openMoreMenuAndFindThinking(resp, doc, {
    pollIntervalMs: 5,
    maxWaitMs: 20,
    sleepFn: async () => {},
  });
  assert.equal(alreadyOpen.opened, true);
  assert.equal(innerBtn.clicks, 1, "Must not re-click button when aria-expanded is already true");
});

test("test_openMoreMenuAndFindThinking_flutter", async () => {
  const doc = makeNode("DIV", {
    onEvent(ev) {
      if (ev.key === "Escape" && activeMenu) {
        activeMenu.remove();
        activeMenu = null;
        innerBtn.setAttribute("aria-expanded", "false");
      }
    },
  });
  const cdk = doc.appendChild(makeNode("DIV", { className: "cdk-overlay-container" }));
  const resp = doc.appendChild(makeNode("MODEL-RESPONSE"));
  const host = resp.appendChild(makeNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } }));
  let activeMenu = null;
  const innerBtn = host.appendChild(
    makeNode("BUTTON", {
      attrs: { "aria-label": "Show more options", "aria-expanded": "false", "aria-controls": "ng-menu-99" },
      onClick(b) {
        const nextOpen = b.getAttribute("aria-expanded") !== "true";
        b.setAttribute("aria-expanded", nextOpen ? "true" : "false");
        if (nextOpen) {
          activeMenu = cdk.appendChild(makeNode("DIV", { id: "ng-menu-99", attrs: { role: "menu" } }));
          activeMenu.appendChild(makeNode("BUTTON", { attrs: { role: "menuitem" }, text: "Report legal issue" }));
        } else if (activeMenu) {
          activeMenu.remove();
          activeMenu = null;
        }
      },
    })
  );

  const noThinkingKeys = new Set();
  const first = await CdkThinkingProbe.openMoreMenuAndFindThinking(resp, doc, {
    turnKey: "chat1#t1",
    noThinkingKeys,
    pollIntervalMs: 5,
    maxWaitMs: 20,
    sleepFn: async () => {},
  });
  assert.equal(first.opened, false);
  assert.equal(first.has_no_thinking_menu, true);
  assert.equal(innerBtn.clicks, 1);
  assert.equal(innerBtn.getAttribute("aria-expanded"), "false");
  assert.equal(noThinkingKeys.has("chat1#t1"), true);

  const second = await CdkThinkingProbe.openMoreMenuAndFindThinking(resp, doc, {
    turnKey: "chat1#t1",
    noThinkingKeys,
    pollIntervalMs: 5,
    maxWaitMs: 20,
    sleepFn: async () => {},
  });
  assert.equal(second.skipped, true);
  assert.equal(second.has_no_thinking_menu, true);
  assert.equal(innerBtn.clicks, 1, "Repeated probe must skip More menu without flutter");

  const forced = await CdkThinkingProbe.openMoreMenuAndFindThinking(resp, doc, {
    turnKey: "chat1#t1",
    noThinkingKeys,
    forceReharvest: true,
    pollIntervalMs: 5,
    maxWaitMs: 20,
    sleepFn: async () => {},
  });
  assert.equal(forced.has_no_thinking_menu, true);
  assert.equal(innerBtn.clicks, 2, "forceReharvest must bypass cached has_no_thinking_menu");
});

test("test_waitForThinkingSidePanel_populates", async () => {
  let tick = 0;
  const panel = makeNode("THINKING-PANEL");
  const res = await CdkThinkingProbe.waitForThinkingSidePanel(makeNode("DIV"), {
    pollIntervalMs: 10,
    maxWaitMs: 80,
    sleepFn: async () => { tick += 1; },
    findPanelFn: () => (tick >= 1 ? panel : null),
    extractPanelFn: () =>
      tick >= 3
        ? { thinking_markdown: "Step 1: Verify CDK overlay.", step_headings: ["Verify CDK"] }
        : { thinking_markdown: null, step_headings: [] },
  });
  assert.equal(res.populated, true);
  assert.equal(res.panel, panel);
  assert.equal(res.attempts, 4);
  assert.equal(res.extracted.thinking_markdown, "Step 1: Verify CDK overlay.");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/CdkThinkingProbe.js"
  );
  assert.deepEqual(findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "CdkThinkingProbe.js"), []);
});
