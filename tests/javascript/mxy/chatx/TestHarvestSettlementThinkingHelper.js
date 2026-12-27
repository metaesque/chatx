import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { HarvestSettlementThinkingHelper } from "../../../../lib/javascript/mxy/chatx/HarvestSettlementThinkingHelper.js";

function makeThoughtNode(tagName, opts = {}) {
  const node = {
    nodeType: 1,
    tagName: String(tagName || "DIV").toUpperCase(),
    id: opts.id || "",
    className: opts.className || "",
    attrs: { ...(opts.attrs || {}) },
    _ownText: opts.text || "",
    parentElement: null,
    children: [],
    clicks: 0,
    onClick: opts.onClick || null,
    get textContent() {
      return [this._ownText, ...this.children.map((c) => c.textContent)].filter(Boolean).join(" ").trim();
    },
    set textContent(v) {
      this._ownText = String(v || "");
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
      const copy = makeThoughtNode(this.tagName, {
        id: this.id,
        className: this.className,
        attrs: { ...this.attrs },
        text: this._ownText,
      });
      for (const ch of this.children) copy.appendChild(ch.cloneNode(true));
      return copy;
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    contains(other) {
      for (let c = other; c; c = c.parentElement) if (c === this) return true;
      return false;
    },
    closest(selList) {
      for (let c = this; c; c = c.parentElement) {
        if (c.matches(selList)) return c;
      }
      return null;
    },
    click() {
      this.clicks += 1;
      if (typeof this.onClick === "function") this.onClick(this);
    },
    matches(selList) {
      return String(selList || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .some((sel) => {
          if (sel === "model-thoughts button") {
            return this.tagName === "BUTTON" && Boolean(this.parentElement?.closest("model-thoughts"));
          }
          if (sel === "#wmc-gemx-root") return this.id === "wmc-gemx-root";
          if (sel === "[data-gemx-injected]") return this.getAttribute("data-gemx-injected") !== null;
          if (sel.startsWith(".")) return String(this.className).split(/\s+/).includes(sel.slice(1));
          return this.tagName === sel.toUpperCase();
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
  };
  return node;
}

test("test_parseThoughtDurationSec_formats", () => {
  assert.equal(HarvestSettlementThinkingHelper.parseThoughtDurationSec("Thought for 14.5 seconds"), 14.5);
  assert.equal(HarvestSettlementThinkingHelper.parseThoughtDurationSec("Thought for 2m 10.5s"), 130.5);
  assert.equal(HarvestSettlementThinkingHelper.parseThoughtDurationSec("Show thinking"), null);
});

test("test_findInlineThoughtToggle_filters", () => {
  const resp = makeThoughtNode("MODEL-RESPONSE");
  const actions = resp.appendChild(makeThoughtNode("MESSAGE-ACTIONS"));
  actions.appendChild(makeThoughtNode("BUTTON", { text: "Show thinking" }));
  const thoughts = resp.appendChild(makeThoughtNode("MODEL-THOUGHTS"));
  const toggleBtn = thoughts.appendChild(
    makeThoughtNode("BUTTON", { attrs: { "aria-expanded": "false" }, text: "Thought for 9s" })
  );
  assert.equal(HarvestSettlementThinkingHelper.findInlineThoughtToggle(resp), toggleBtn);
});

test("test_captureThinkingPayload_expand", async () => {
  const resp = makeThoughtNode("MODEL-RESPONSE");
  const thoughts = resp.appendChild(makeThoughtNode("MODEL-THOUGHTS"));
  let bodyNode = null;
  const toggleBtn = thoughts.appendChild(
    makeThoughtNode("BUTTON", {
      className: "thoughts-header",
      attrs: { "aria-expanded": "false" },
      text: "Thought for 12.4 seconds",
      onClick(btn) {
        const nextOpen = btn.getAttribute("aria-expanded") !== "true";
        btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
        if (nextOpen && !bodyNode) {
          bodyNode = thoughts.appendChild(makeThoughtNode("DIV"));
          bodyNode.appendChild(makeThoughtNode("STRONG", { text: "Verify scroller" }));
          bodyNode.appendChild(makeThoughtNode("P", { text: "Await prepend waves before harvesting." }));
        } else if (!nextOpen && bodyNode) {
          bodyNode.remove();
          bodyNode = null;
        }
      },
    })
  );

  let timerCalls = 0;
  const strictWin = {};
  strictWin.setTimeout = function strictSet(fn) {
    if (this !== strictWin) throw new TypeError("Illegal invocation");
    timerCalls += 1;
    fn();
    return 1;
  };

  const payload = await HarvestSettlementThinkingHelper.captureThinkingPayload(resp, {
    expandInline: true,
    expandDelayMs: 15,
    win: strictWin,
  });
  assert.equal(toggleBtn.clicks, 2, "Must expand then restore collapsed toggle");
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "false");
  assert.equal(timerCalls, 1);
  assert.equal(payload.thought_duration_sec, 12.4);
  assert.deepEqual(payload.step_headings, ["Verify scroller"]);
  assert.ok(payload.thinking_markdown.includes("Await prepend waves before harvesting."));
});

test("test_captureForSettledTurn_merges", async () => {
  const resp = makeThoughtNode("MODEL-RESPONSE");
  const thoughts = resp.appendChild(makeThoughtNode("MODEL-THOUGHTS"));
  let bodyNode = null;
  const toggleBtn = thoughts.appendChild(
    makeThoughtNode("BUTTON", {
      className: "thoughts-header",
      attrs: { "aria-expanded": "false" },
      text: "Thought for 8s",
      onClick(btn) {
        const nextOpen = btn.getAttribute("aria-expanded") !== "true";
        btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
        if (nextOpen && !bodyNode) {
          bodyNode = thoughts.appendChild(makeThoughtNode("P", { text: "Captured automatically on settle." }));
        } else if (!nextOpen && bodyNode) {
          bodyNode.remove();
          bodyNode = null;
        }
      },
    })
  );

  const streamingTurn = { isStreaming: true, hasBottomActionBar: false, responseEl: resp };
  assert.equal(HarvestSettlementThinkingHelper.shouldCaptureOnSettlement(streamingTurn), false);

  const settledTurn = { isStreaming: false, hasBottomActionBar: true, responseEl: resp };
  const res = await HarvestSettlementThinkingHelper.captureForSettledTurn(settledTurn, {
    expandDelayMs: 0,
  });
  assert.equal(res.capturedOnSettlement, true);
  assert.equal(res.thought_duration_sec, 8);
  assert.equal(res.thinking_markdown, "Captured automatically on settle.");
  assert.equal(toggleBtn.clicks, 2);

  const fallbackRes = await HarvestSettlementThinkingHelper.captureForSettledTurn(
    { isStreaming: false, hasBottomActionBar: true, responseEl: makeThoughtNode("MODEL-RESPONSE") },
    { prevSnap: { thinking_markdown: "Preserved live thoughts", thought_duration_sec: 4.5, step_headings: ["Plan"] } }
  );
  assert.equal(fallbackRes.capturedOnSettlement, false);
  assert.equal(fallbackRes.thinking_markdown, "Preserved live thoughts");
  assert.equal(fallbackRes.thought_duration_sec, 4.5);
  assert.deepEqual(fallbackRes.step_headings, ["Plan"]);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/HarvestSettlementThinkingHelper.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "HarvestSettlementThinkingHelper.js"),
    []
  );
});

function makePanelNode(tagName, opts = {}) {
  const node = makeThoughtNode(tagName, opts);
  node.hidden = Boolean(opts.hidden);
  node.style = { ...(opts.style || {}) };
  node.matches = function matchesPanel(selList) {
    return String(selList || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .some((sel) => {
        if (sel === "#wmc-gemx-root") return this.id === "wmc-gemx-root";
        if (sel === "[data-gemx-injected]") return this.getAttribute("data-gemx-injected") !== null;
        if (sel.startsWith(".")) return String(this.className).split(/\s+/).includes(sel.slice(1));
        const attrEq = sel.match(/^([a-z0-9-]*)?\[([a-z0-9-]+)="([^"]+)"\]$/i);
        if (attrEq) {
          const tagOk = !attrEq[1] || this.tagName === attrEq[1].toUpperCase();
          return tagOk && String(this.getAttribute(attrEq[2]) || "") === attrEq[3];
        }
        const attrSub = sel.match(/^([a-z0-9-]*)?\[([a-z0-9-]+)\*="([^"]+)"(?:\s+i)?\]$/i);
        if (attrSub) {
          const tagOk = !attrSub[1] || this.tagName === attrSub[1].toUpperCase();
          const val = attrSub[2] === "class" ? this.className : this.getAttribute(attrSub[2]);
          return tagOk && String(val || "").toLowerCase().includes(attrSub[3].toLowerCase());
        }
        return this.tagName === sel.toUpperCase();
      });
  };
  node.querySelector = function queryFirst(selList) {
    return this.querySelectorAll(selList)[0] || null;
  };
  return node;
}

test("test_findThinkingSidePanel_filters", () => {
  const root = makePanelNode("DIV");
  const gemxWrap = root.appendChild(makePanelNode("DIV", { id: "wmc-gemx-root" }));
  gemxWrap.appendChild(makePanelNode("ASIDE", { text: "Thinking drawer inside GemX" }));
  const resp = root.appendChild(makePanelNode("MODEL-RESPONSE"));
  resp.appendChild(makePanelNode("THOUGHT-PANEL", { text: "Inline thought inside response" }));
  root.appendChild(
    makePanelNode("ASIDE", { attrs: { "aria-hidden": "true" }, text: "Hidden Show thinking panel" })
  );
  const livePanel = root.appendChild(
    makePanelNode("ASIDE", {
      attrs: { role: "complementary", "aria-label": "Show thinking" },
      text: "Show thinking steps for Turn 18",
    })
  );
  assert.equal(HarvestSettlementThinkingHelper.findThinkingSidePanel(root), livePanel);
});

test("test_extractSidePanelThoughts_scrapes", () => {
  const panel = makePanelNode("THINKING-PANEL", { attrs: { "aria-label": "Show thinking" } });
  const hdr = panel.appendChild(makePanelNode("HEADER"));
  hdr.appendChild(makePanelNode("H2", { text: "Thinking" }));
  hdr.appendChild(makePanelNode("SPAN", { text: "Thought for 15.2 seconds" }));
  hdr.appendChild(makePanelNode("BUTTON", { attrs: { "aria-label": "Close thinking panel" }, text: "Close" }));
  const body = panel.appendChild(makePanelNode("DIV"));
  body.appendChild(makePanelNode("STRONG", { text: "Inspect virtual scroll" }));
  body.appendChild(makePanelNode("P", { text: "Verify monotonic turn numbering before save." }));

  const out = HarvestSettlementThinkingHelper.extractSidePanelThoughts(panel);
  assert.equal(out.thought_duration_sec, 15.2);
  assert.deepEqual(out.step_headings, ["Inspect virtual scroll"]);
  assert.ok(out.thinking_markdown.includes("Verify monotonic turn numbering before save."));
  assert.equal(out.thinking_markdown.includes("Close"), false);
});

test("test_closeThinkingSidePanel_closes", () => {
  const panelWithBtn = makePanelNode("THINKING-PANEL");
  const closeBtn = panelWithBtn.appendChild(
    makePanelNode("BUTTON", { attrs: { "aria-label": "Close" }, text: "Close" })
  );
  assert.equal(HarvestSettlementThinkingHelper.closeThinkingSidePanel(panelWithBtn, {}), true);
  assert.equal(closeBtn.clicks, 1);

  const panelNoBtn = makePanelNode("THINKING-PANEL");
  const dispatched = [];
  const fakeDoc = { dispatchEvent: (ev) => dispatched.push(ev) };
  assert.equal(HarvestSettlementThinkingHelper.closeThinkingSidePanel(panelNoBtn, fakeDoc), true);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].key, "Escape");
});

test("test_captureThinkingPayload_sidepanel", async () => {
  const docRoot = makePanelNode("DIV");
  const resp = docRoot.appendChild(makePanelNode("MODEL-RESPONSE"));
  const actions = resp.appendChild(makePanelNode("MESSAGE-ACTIONS"));
  actions.appendChild(makePanelNode("BUTTON", { attrs: { "aria-label": "More options" }, text: "More" }));

  let panel = null;
  let closeClicks = 0;
  let revealCalls = 0;
  const revealViaMoreFn = async () => {
    revealCalls += 1;
    panel = docRoot.appendChild(makePanelNode("THINKING-PANEL", { attrs: { "aria-label": "Show thinking" } }));
    panel.appendChild(
      makePanelNode("BUTTON", {
        attrs: { "aria-label": "Close" },
        text: "Close",
        onClick() {
          closeClicks += 1;
          panel.remove();
        },
      })
    );
    const content = panel.appendChild(makePanelNode("DIV"));
    content.appendChild(makePanelNode("STRONG", { text: "Audit deep harvest" }));
    content.appendChild(makePanelNode("P", { text: "Thought for 7.5s Scrape side panel cleanly." }));
    return true;
  };

  const payload = await HarvestSettlementThinkingHelper.captureThinkingPayload(resp, {
    doc: docRoot,
    expandInline: true,
    expandSidePanel: true,
    expandDelayMs: 0,
    revealViaMoreFn,
  });
  assert.equal(revealCalls, 1);
  assert.equal(closeClicks, 1);
  assert.equal(payload.thought_duration_sec, 7.5);
  assert.deepEqual(payload.step_headings, ["Audit deep harvest"]);
  assert.ok(payload.thinking_markdown.includes("Scrape side panel cleanly."));
  assert.equal(HarvestSettlementThinkingHelper.findThinkingSidePanel(docRoot), null);
});

test("test_captureThinkingPayload_inline", async () => {
  const docRoot = makePanelNode("DIV");
  const resp = docRoot.appendChild(makePanelNode("MODEL-RESPONSE"));
  const thoughts = resp.appendChild(makePanelNode("MODEL-THOUGHTS"));
  thoughts.appendChild(makePanelNode("P", { text: "Inline reasoning already mounted." }));
  const moreHost = resp.appendChild(
    makePanelNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } })
  );
  const moreBtn = moreHost.appendChild(
    makePanelNode("BUTTON", { attrs: { "aria-label": "Show more options", "aria-expanded": "false" } })
  );
  let revealCalls = 0;

  const out = await HarvestSettlementThinkingHelper.captureThinkingPayload(resp, {
    doc: docRoot,
    expandInline: true,
    expandSidePanel: true,
    revealViaMoreFn: async () => { revealCalls += 1; return true; },
  });
  assert.equal(out.thinking_markdown, "Inline reasoning already mounted.");
  assert.equal(revealCalls, 0, "Must never probe More menu when inline thoughts already exist");
  assert.equal(moreBtn.clicks, 0);
});

test("test_captureThinkingPayload_wait", async () => {
  let menuOpen = false;
  let panelMounted = false;
  let panelPopulated = false;
  let panelClosed = false;
  let ticks = 0;

  const panelNode = makePanelNode("THINKING-PANEL", { attrs: { "aria-label": "Thinking steps" } });
  const closeBtn = panelNode.appendChild(
    makePanelNode("BUTTON", {
      attrs: { "aria-label": "Close" },
      text: "Close",
      onClick() {
        panelClosed = true;
        panelMounted = false;
        panelNode.remove();
      },
    })
  );
  const docRoot = makePanelNode("DIV");
  const resp = docRoot.appendChild(makePanelNode("MODEL-RESPONSE"));
  const moreHost = resp.appendChild(
    makePanelNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } })
  );
  const moreBtn = moreHost.appendChild(
    makePanelNode("BUTTON", {
      attrs: { "aria-label": "Show more options", "aria-expanded": "false", "aria-controls": "ng-menu-31" },
      onClick(b) {
        menuOpen = true;
        b.setAttribute("aria-expanded", "true");
      },
    })
  );
  const showItem = makePanelNode("BUTTON", {
    attrs: { role: "menuitem" },
    text: "Show thinking steps",
    onClick() {
      menuOpen = false;
      moreBtn.setAttribute("aria-expanded", "false");
    },
  });
  const ngMenu = makePanelNode("DIV", { id: "ng-menu-31", attrs: { role: "menu" } });
  ngMenu.appendChild(showItem);
  docRoot.getElementById = (id) => (id === "ng-menu-31" && menuOpen ? ngMenu : null);

  const out = await HarvestSettlementThinkingHelper.captureThinkingPayload(resp, {
    doc: docRoot,
    expandInline: true,
    expandSidePanel: true,
    expandDelayMs: 10,
    menuPollMs: 5,
    menuWaitMs: 30,
    sidePanelPollMs: 5,
    sidePanelWaitMs: 60,
    sleepFn: async () => {
      ticks += 1;
      if (ticks === 2 && !panelMounted) {
        panelMounted = true;
        panelNode.appendChild(makePanelNode("HEADER")).appendChild(makePanelNode("H2", { text: "Thinking steps" }));
        docRoot.appendChild(panelNode);
      } else if (ticks === 4 && !panelPopulated) {
        panelPopulated = true;
        const body = panelNode.appendChild(makePanelNode("DIV"));
        body.appendChild(makePanelNode("STRONG", { text: "Trace Luminous overlay" }));
        body.appendChild(makePanelNode("P", { text: "Thought for 6.4s Wait until panel populates." }));
      }
    },
  });
  assert.equal(moreBtn.clicks, 1);
  assert.equal(showItem.clicks, 1);
  assert.equal(panelClosed, true);
  assert.equal(closeBtn.clicks, 1);
  assert.equal(out.thought_duration_sec, 6.4);
  assert.deepEqual(out.step_headings, ["Trace Luminous overlay"]);
  assert.ok(out.thinking_markdown.includes("Wait until panel populates."));
  assert.equal(out.has_no_thinking_menu, false);
});

test("test_captureThinkingPayload_flutter", async () => {
  let menuOpen = false;
  const docRoot = makePanelNode("DIV");
  const resp = docRoot.appendChild(makePanelNode("MODEL-RESPONSE"));
  const moreHost = resp.appendChild(
    makePanelNode("GEM-ICON-BUTTON", { attrs: { "data-test-id": "more-menu-button" } })
  );
  const moreBtn = moreHost.appendChild(
    makePanelNode("BUTTON", {
      attrs: { "aria-label": "Show more options", "aria-expanded": "false", "aria-controls": "ng-menu-52" },
      onClick(b) {
        menuOpen = !menuOpen;
        b.setAttribute("aria-expanded", menuOpen ? "true" : "false");
      },
    })
  );
  const ngMenu = makePanelNode("DIV", { id: "ng-menu-52", attrs: { role: "menu" } });
  ngMenu.appendChild(makePanelNode("BUTTON", { attrs: { role: "menuitem" }, text: "Share response" }));
  docRoot.getElementById = (id) => (id === "ng-menu-52" && menuOpen ? ngMenu : null);
  docRoot.dispatchEvent = (ev) => {
    if (ev.key === "Escape") {
      menuOpen = false;
      moreBtn.setAttribute("aria-expanded", "false");
    }
    return true;
  };

  const noThinkingKeys = new Set();
  const first = await HarvestSettlementThinkingHelper.captureThinkingPayload(resp, {
    doc: docRoot,
    turnKey: "chatA#t3",
    noThinkingKeys,
    expandInline: true,
    expandSidePanel: true,
    menuPollMs: 5,
    menuWaitMs: 15,
    sleepFn: async () => {},
  });
  assert.equal(first.thinking_markdown, null);
  assert.equal(first.has_no_thinking_menu, true);
  assert.equal(noThinkingKeys.has("chatA#t3"), true);
  assert.equal(moreBtn.clicks, 1);

  const second = await HarvestSettlementThinkingHelper.captureThinkingPayload(resp, {
    doc: docRoot,
    turnKey: "chatA#t3",
    noThinkingKeys,
    expandInline: true,
    expandSidePanel: true,
    menuPollMs: 5,
    menuWaitMs: 15,
    sleepFn: async () => {},
  });
  assert.equal(second.has_no_thinking_menu, true);
  assert.equal(moreBtn.clicks, 1, "Second harvest must skip More menu without flutter");

  const forced = await HarvestSettlementThinkingHelper.captureThinkingPayload(resp, {
    doc: docRoot,
    turnKey: "chatA#t3",
    noThinkingKeys,
    forceReharvest: true,
    expandInline: true,
    expandSidePanel: true,
    menuPollMs: 5,
    menuWaitMs: 15,
    sleepFn: async () => {},
  });
  assert.equal(forced.has_no_thinking_menu, true);
  assert.equal(moreBtn.clicks, 2, "forceReharvest must re-probe More menu");
});
