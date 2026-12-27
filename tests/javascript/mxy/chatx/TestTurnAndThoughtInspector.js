import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { TurnAndThoughtInspector } from "../../../../lib/javascript/mxy/chatx/TurnAndThoughtInspector.js";

const PIPE = String.fromCharCode(124);

function matchesSimpleToken(node, rawToken) {
  const tok = rawToken.trim();
  if (!tok) return false;
  const tagLow = node.tagName.toLowerCase();
  const clsList = String(node.attrs.class || "")
    .split(/\s+/)
    .filter(Boolean);

  if (tok === "*") return true;
  if (tok === "#wmc-gemx-root") return node.id === "wmc-gemx-root";
  if (tok === "[data-gemx-injected]") return Boolean(node.attrs["data-gemx-injected"]);
  if (tok === '[role="alert"]') return node.attrs.role === "alert";
  if (tok === '[role="progressbar"]') return node.attrs.role === "progressbar";
  if (tok === '[aria-busy="true"]') return node.attrs["aria-busy"] === "true";
  if (tok === 'button, [role="button"]') {
    return tagLow === "button" || node.attrs.role === "button";
  }
  if (tok.startsWith(".")) {
    return clsList.includes(tok.slice(1));
  }
  if (tok === "code-block pre" || tok === "pre code") {
    const [ancTag, leafTag] = tok.split(" ");
    if (tagLow !== leafTag) return false;
    let p = node.parent;
    while (p) {
      if (p.tagName.toLowerCase() === ancTag) return true;
      p = p.parent;
    }
    return false;
  }
  if (
    tok.startsWith('button[aria-label*="') ||
    tok.startsWith('message-actions button[aria-label*="')
  ) {
    if (tagLow !== "button") return false;
    const m = tok.match(/aria-label\*="([^"]+)"/i);
    if (!m) return false;
    return String(node.attrs["aria-label"] || "")
      .toLowerCase()
      .includes(m[1].toLowerCase());
  }
  if (tok === "message-actions button") {
    if (tagLow !== "button") return false;
    let p = node.parent;
    while (p) {
      if (p.tagName === "MESSAGE-ACTIONS") return true;
      p = p.parent;
    }
    return false;
  }
  if (tok.startsWith('[data-test-id*="')) {
    const m = tok.match(/data-test-id\*="([^"]+)"/i);
    if (!m) return false;
    return String(node.attrs["data-test-id"] || "")
      .toLowerCase()
      .includes(m[1].toLowerCase());
  }
  if (tok === '[data-test-id="stop-button"]') {
    return node.attrs["data-test-id"] === "stop-button";
  }
  if (tok === "[fonticon]") return Boolean(node.attrs.fonticon);
  if (/^[a-z0-9-]+$/i.test(tok)) {
    return tagLow === tok.toLowerCase();
  }
  return false;
}

function matchesSelectorList(node, selectorStr) {
  const parts = String(selectorStr || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.some((p) => matchesSimpleToken(node, p));
}

function makeEl(tag, text = "", attrs = {}, children = []) {
  let clickCount = 0;
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || "",
    textContent: text,
    attrs,
    style: attrs.style || {},
    hidden: Boolean(attrs.hidden),
    children,
    parent: null,
    parentElement: null,
    get clickCount() {
      return clickCount;
    },
    click() {
      clickCount++;
    },
    getAttribute(k) {
      if (k === "id" && node.id) return node.id;
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parent;
      }
      return false;
    },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (matchesSelectorList(cur, sel)) return cur;
        cur = cur.parent;
      }
      return null;
    },
    cloneNode() {
      const clonedKids = node.children.map((c) => c.cloneNode(true));
      return makeEl(tag, node._ownText ?? text, { ...attrs }, clonedKids);
    },
    remove() {
      if (node.parent) {
        node.parent.children = node.parent.children.filter((c) => c !== node);
        node.parent._recomputeText();
      }
    },
    _ownText: text,
    _recomputeText() {
      node.textContent = [node._ownText, ...node.children.map((c) => c.textContent)]
        .filter(Boolean)
        .join("\n");
      if (node.parent) node.parent._recomputeText();
    },
    querySelector(sel) {
      return node.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (cur) => {
        for (const ch of cur.children) {
          out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      if (sel === "*") return out;
      return out.filter((n) => matchesSelectorList(n, sel));
    },
  };
  for (const ch of children) {
    ch.parent = node;
    ch.parentElement = node;
  }
  node._recomputeText();
  return node;
}

test("Sprint 3C-R1: extractUserPromptText strips avatar and You said chrome without clipping leading prompt chars and preserves list markers", () => {
  const empiricalPrompts = [
    "i like the idea of slicing the spec into clean topic modules",
    "why does selected text vanish when stamping composer blocks",
    "I have attached part01 of the transcript for Paige Holst",
    "danger danger danger check the 800 VDC breaker curve",
    "houston we have a problem with cascading index shifts",
    "You said in Turn 3 that 800 VDC busbars cut copper mass",
  ];

  for (const text of empiricalPrompts) {
    const avatarNode = makeEl("div", "W", { class: "user-avatar" });
    const inlineYouSaid = makeEl("span", "You said");
    const headingYouSaid = makeEl("h2", "You said");
    const chipNode = makeEl("user-query-file-preview", "part01.txt", {
      "data-file-name": "part01.txt",
    });
    const bodyPara = makeEl("p", `\u200b${text}`);
    const userEl = makeEl("user-query", "", {}, [
      avatarNode,
      headingYouSaid,
      inlineYouSaid,
      chipNode,
      bodyPara,
    ]);
    assert.equal(
      TurnAndThoughtInspector.extractUserPromptText(userEl),
      text,
      `Expected zero leading-char clipping for: ${text}`
    );
  }

  const quillList = makeEl("ol", "", {}, [
    makeEl("li", "First ordered item", { "data-list": "ordered" }),
    makeEl("li", "Second ordered item", { "data-list": "ordered" }),
    makeEl("li", "Nested bullet item", { "data-list": "bullet", class: "ql-indent-1" }),
  ]);
  const listUserEl = makeEl("user-query", "", {}, [
    makeEl("user-avatar", "WH"),
    makeEl("h6", "You said"),
    makeEl("p", "Review checklist:"),
    quillList,
  ]);
  assert.equal(
    TurnAndThoughtInspector.extractUserPromptText(listUserEl),
    [
      "Review checklist:",
      "1. First ordered item",
      "2. Second ordered item",
      "  - Nested bullet item",
    ].join("\n")
  );
});

class Batch2cTurnWeakMapCacheSuite {
  static {
    test("inspectConversationDom caches settled non-last turns in O(1) without cloneNode and invalidates on DOM changes", () => {
      const wrapClone = (el, box, key) => {
        const orig = el.cloneNode.bind(el);
        el.cloneNode = (...args) => { box[key] += 1; return orig(...args); };
        return el;
      };
      const counts = { u1: 0, r1: 0, u2: 0, r2: 0, r3: 0 };
      const u1 = wrapClone(makeEl("user-query", "[HIGH]\nTurn 1 prompt"), counts, "u1");
      const r1CopyBtn = makeEl("button", "", { "aria-label": "Copy response" });
      const r1Body = makeEl("p", "Settled Turn 1 body text.");
      const r1 = wrapClone(makeEl("model-response", "", {}, [r1Body, r1CopyBtn]), counts, "r1");
      const u2 = wrapClone(makeEl("user-query", "[MED]\nTurn 2 prompt"), counts, "u2");
      const r2CopyBtn = makeEl("button", "", { "aria-label": "Copy response" });
      const r2Code = makeEl("code", "[FILE:gemx/a.js]\nexport const a = 1;\n[/FILE:gemx/a.js]");
      const r2 = wrapClone(makeEl("model-response", "", {}, [makeEl("code-block", "", {}, [makeEl("pre", "", {}, [r2Code])]), r2CopyBtn]), counts, "r2");
      const u3 = makeEl("user-query", "[HIGH]\nTurn 3 active stream");
      const r3Body = makeEl("p", "Streaming chunk 1");
      const r3 = wrapClone(makeEl("model-response", "", {}, [r3Body]), counts, "r3");
      const stopBtn = makeEl("button", "Stop", { "aria-label": "Stop response" });
      let userList = [u1, u2, u3], respList = [r1, r2, r3], stopList = [stopBtn];
      const doc = {
        querySelector: () => stopList[0] || null,
        querySelectorAll(sel) {
          if (sel.includes("user-query")) return userList;
          if (sel === "model-response") return respList;
          if (sel.includes("Stop")) return stopList;
          return [];
        },
      };
      const pass1 = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 1000 });
      assert.deepEqual([pass1.length, counts.r1, counts.r2, counts.r3, pass1[0].isStreaming, pass1[1].captureBlocks.length, pass1[2].isStreaming], [3, 1, 1, 1, false, 1, true]);

      // Within 1000ms window: settled Turns 1 & 2 skip cloneNode AND streaming Turn 3 is throttled.
      Object.assign(counts, { u1: 0, r1: 0, u2: 0, r2: 0, r3: 0 });
      r3Body._ownText = "Streaming chunk 1 + chunk 2"; r3Body._recomputeText();
      const pass2 = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 1400 });
      assert.deepEqual([counts.u1, counts.r1, counts.u2, counts.r2, counts.r3], [0, 0, 0, 0, 0]);
      assert.deepEqual([pass2[0].rawVisibleText, pass2[1].captureBlocks[0].filePaths[0], pass2[2].rawVisibleText], ["Settled Turn 1 body text.", "gemx/a.js", "Streaming chunk 1"]);

      // Past 1000ms throttle window: Turn 3 re-clones once and picks up new streaming text.
      const pass2b = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 2100 });
      assert.deepEqual([counts.r1, counts.r2, counts.r3, pass2b[2].rawVisibleText], [0, 0, 1, "Streaming chunk 1 + chunk 2"]);

      // Invalidate Turn 1 via responseEl.textContent.length mutation and userEl replacement.
      Object.assign(counts, { u1: 0, r1: 0, u2: 0, r2: 0, r3: 0 });
      r1Body._ownText = "Settled Turn 1 updated longer body text!"; r1Body._recomputeText();
      const pass3 = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 2200 });
      assert.deepEqual([counts.r1, counts.r2, pass3[0].rawVisibleText], [1, 0, "Settled Turn 1 updated longer body text!"]);

      Object.assign(counts, { u1: 0, r1: 0, u2: 0, r2: 0, r3: 0 });
      userList = [makeEl("user-query", "[LOW]\nReplaced Turn 1 prompt"), u2, u3];
      const pass4 = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 2300 });
      assert.deepEqual([counts.r1, counts.r2, pass4[0].promptGear], [1, 0, "LOW"]);

      // Invalidate Turn 2 via turnNumber shift, re-hit WeakMap cache, then invalidate when action bar hides.
      Object.assign(counts, { u1: 0, r1: 0, u2: 0, r2: 0, r3: 0 });
      userList = [u2, u3]; respList = [r2, r3];
      const pass5 = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 2400 });
      assert.deepEqual([counts.r2, pass5[0].turnNumber, pass5[0].captureBlocks[0].turnNumber], [1, 1, 1]);

      Object.assign(counts, { u1: 0, r1: 0, u2: 0, r2: 0, r3: 0 });
      TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 2500 });
      assert.equal(counts.r2, 0);
      r2CopyBtn.hidden = true;
      const pass6 = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 2600 });
      assert.deepEqual([counts.r2, pass6[0].hasBottomActionBar], [1, false]);
    });
  }
}

test("test_hasBottomActionBar_andThinkingStall", () => {
  const hiddenRegen = makeEl("button", "", { "aria-label": "Regenerate draft", hidden: true });
  const injectedRedo = makeEl("button", "", { "aria-label": "Redo response", "data-gemx-injected": "1" });
  const codeBlockRedo = makeEl("code-block", "", {}, [makeEl("button", "", { "aria-label": "Redo snippet" })]);
  const msgContentOnly = makeEl("message-content", "Answer body", {}, [hiddenRegen, injectedRedo, codeBlockRedo]);
  const parentWrapper = makeEl("div", "", {}, [msgContentOnly]);
  assert.equal(TurnAndThoughtInspector.hasBottomActionBar(msgContentOnly), false);

  const visibleRedo = makeEl("button", "", { "data-test-id": "redo-response-button" });
  parentWrapper.children.push(visibleRedo);
  visibleRedo.parent = parentWrapper;
  visibleRedo.parentElement = parentWrapper;
  assert.equal(TurnAndThoughtInspector.hasBottomActionBar(msgContentOnly), true);

  const regenResp = makeEl("model-response", "Completed via regenerate bar.", {}, [
    makeEl("button", "", { "aria-label": "Regenerate response" }),
  ]);
  assert.equal(TurnAndThoughtInspector.hasBottomActionBar(regenResp), true);

  const u1 = makeEl("user-query", "[MED]\nWrite summary");
  const abortedNoBarResp = makeEl("model-response", "Partial rendered answer after cutoff.", {}, [
    makeEl("model-thoughts", "", {}, [
      makeEl("button", "Show thinking", { class: "thoughts-header", "aria-expanded": "false" }),
    ]),
  ]);
  const mkDoc = (resp) => ({
    querySelector: () => null,
    querySelectorAll(sel) {
      if (sel.includes("user-query")) return [u1];
      if (sel === "model-response") return [resp];
      return [];
    },
  });
  const settledTurns = TurnAndThoughtInspector.inspectConversationDom(mkDoc(abortedNoBarResp));
  assert.equal(settledTurns[0].hasBottomActionBar, false);
  assert.equal(settledTurns[0].thinking.isThinkingActive, false);
  assert.equal(settledTurns[0].isStreaming, false);

  const errResp = makeEl("model-response", "", {}, [
    makeEl("model-thoughts", "", {}, [makeEl("button", "Thinking...", { class: "thoughts-header" })]),
    makeEl("div", "Stopped generating unexpectedly", { class: "error-message" }),
  ]);
  const errTurns = TurnAndThoughtInspector.inspectConversationDom(mkDoc(errResp));
  assert.equal(errTurns[0].thinking.isThinkingActive, false);
  assert.equal(errTurns[0].isStreaming, false);
  assert.equal(errTurns[0].explicitErrorText, "Stopped generating unexpectedly");

  const stalledResp = makeEl("model-response", "", {}, [
    makeEl("model-thoughts", "", {}, [makeEl("button", "Thinking...", { class: "thoughts-header" })]),
  ]);
  const docStall = mkDoc(stalledResp);
  const t0 = TurnAndThoughtInspector.inspectConversationDom(docStall, { nowMs: 1000 });
  assert.equal(t0[0].thinking.isThinkingActive, true);
  assert.equal(t0[0].isStreaming, true);

  const t15s = TurnAndThoughtInspector.inspectConversationDom(docStall, { nowMs: 16000 });
  assert.equal(t15s[0].thinking.isThinkingActive, true);
  assert.equal(t15s[0].isStreaming, true);

  const t179s = TurnAndThoughtInspector.inspectConversationDom(docStall, { nowMs: 180999 });
  assert.equal(t179s[0].thinking.isThinkingActive, true);

  const t180s = TurnAndThoughtInspector.inspectConversationDom(docStall, { nowMs: 181000 });
  assert.equal(t180s[0].thinking.isThinkingActive, false);
  assert.equal(t180s[0].isStreaming, false);

  const barStalledResp = makeEl("model-response", "", {}, [
    makeEl("model-thoughts", "", {}, [makeEl("button", "Thinking...", { class: "thoughts-header" })]),
    makeEl("button", "", { "aria-label": "Copy response" }),
  ]);
  const tBar = TurnAndThoughtInspector.inspectConversationDom(mkDoc(barStalledResp), { nowMs: 25000 });
  assert.equal(tBar[0].hasBottomActionBar, true);
  assert.equal(tBar[0].thinking.isThinkingActive, false);
});

test("TurnAndThoughtInspector isolates telemetry, sets proseOnlyText, and flags [PROBE] & [ATTACH] blocks", () => {
  const chip = makeEl("user-query-file-preview", "hcip_llm_v11.md", {
    "aria-label": "Remove hcip_llm_v11.md",
  });
  const userEl = makeEl("user-query", "[HIGH]\nAudit thermodynamics", {}, [chip]);

  const thHdr = makeEl("div", "Thought for 14.5 seconds", {
    class: "thoughts-header",
    "aria-expanded": "true",
  });
  const thoughts = makeEl("model-thoughts", "Internal reasoning.", {}, [thHdr]);

  const alertStr = "\uD83D\uDD34\uD83D\uDEA8 COMPACTED! \uD83D\uDEA8\uD83D\uDD34";
  const inlineCodeMention = makeEl("code", alertStr);
  const introPara = makeEl("p", "Pre-block explanation mentioning inline code:", {}, [
    inlineCodeMention,
  ]);

  const codeEl = makeEl(
    "code",
    [
      "[FILE:chatx/lib/javascript/mxy/chatx/GemxConfig.js]",
      'export const BANNER = "' + alertStr + '";',
      "// 📊 Context Telemetry: Model: <id> " +
        PIPE +
        " Turn-1 Anchor: <INTACT " +
        PIPE +
        " " +
        alertStr +
        ">",
      "[/FILE:chatx/lib/javascript/mxy/chatx/GemxConfig.js]",
      "",
      "[ATTACH]",
      '{"target":"new","gear":"MED","files":["@bundle_all:chatx"],"prompt":"[MED] Next"}',
      "[/ATTACH]",
    ].join("\n")
  );
  const preEl = makeEl("pre", "", {}, [codeEl]);
  const cbEl = makeEl("code-block", "", {}, [preEl]);

  const probeCodeEl = makeEl("code", "[PROBE]\ncmd: git status -sb\n[/PROBE]");
  const probePre = makeEl("pre", "", {}, [probeCodeEl]);
  const probeCb = makeEl("code-block", "", {}, [probePre]);

  const copyBtn = makeEl("button", "", { "aria-label": "Copy response" });
  const footerPara = makeEl(
    "p",
    "📊 Context Telemetry: Model: Gemini UI " +
      PIPE +
      " Prompt Gear: [HIGH] " +
      PIPE +
      " Runtime Effort: HIGH (1.00) " +
      PIPE +
      " Turn-1 Anchor: INTACT " +
      PIPE +
      " Context: ~110,000 / 1,048,576 tok (10.5% ceiling — 🟢 GREEN)"
  );
  const respEl = makeEl("model-response", "", {}, [
    thoughts,
    introPara,
    cbEl,
    probeCb,
    footerPara,
    copyBtn,
  ]);

  const mockDoc = {
    querySelector: () => null,
    querySelectorAll(sel) {
      if (sel.includes("user-query")) return [userEl];
      if (sel === "model-response") return [respEl];
      return [];
    },
  };

  const turns = TurnAndThoughtInspector.inspectConversationDom(mockDoc);
  assert.equal(turns.length, 1);
  assert.match(turns[0].preCodeProse, /^Pre-block explanation/);
  assert.equal(typeof turns[0].proseOnlyText, "string");
  assert.equal(turns[0].proseOnlyText.includes("[FILE:"), false);
  assert.equal(turns[0].thinking.completedDuration, true);
  assert.equal(turns[0].thinking.isThinkingActive, false);
  assert.equal(turns[0].isStreaming, false);
  assert.equal(turns[0].captureBlocks[0].isProbeBlock, false);
  assert.equal(turns[0].captureBlocks[0].hasPatchBlock, false);
  assert.deepEqual(turns[0].captureBlocks[0].patchPaths, []);
  assert.equal(turns[0].captureBlocks[0].hasAttachBlock, true);
  assert.equal(turns[0].captureBlocks[0].isAttachOnlyBlock, false);
  assert.equal(turns[0].captureBlocks[0].attachPayloads.length, 1);
  assert.equal(turns[0].captureBlocks[1].isProbeBlock, true);
  assert.equal(turns[0].captureBlocks[1].hasAttachBlock, false);
  assert.equal(turns[0].hasBottomActionBar, true);
  assert.equal(turns[0].explicitErrorText, null);
  assert.equal(turns[0].telemetry.present, true);
  assert.equal(turns[0].telemetry.compacted, false);
  assert.equal(turns[0].telemetry.turn1Anchor, "INTACT");
  assert.equal(turns[0].telemetry.reportedTokens, 110000);
});

test("detectExplicitTurnError never matches quota/error substrings inside code blocks, >= 300 char prose, or GemX HUD nodes", () => {
  // 1. Short turn containing a code block with quota/error text -> MUST return null
  const codeWithQuota = makeEl(
    "code",
    'const msg = "You have reached your usage limit. An error occurred.";'
  );
  const shortCodeResp = makeEl("model-response", "", {}, [
    makeEl("code-block", "", {}, [makeEl("pre", "", {}, [codeWithQuota])]),
  ]);
  const shortCodeVisible = TurnAndThoughtInspector.extractCleanText(shortCodeResp);
  assert.ok(shortCodeVisible.length < 300);
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(shortCodeResp, shortCodeVisible, true, null),
    null
  );

  // 2. role="alert" nested inside pre/code or model-thoughts -> MUST return null
  const alertInCode = makeEl("div", "An error occurred", { role: "alert" });
  const respAlertInCode = makeEl("model-response", "", {}, [
    makeEl("pre", "", {}, [alertInCode]),
  ]);
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(
      respAlertInCode,
      "export const ok = true;\n```js\nx=1\n```",
      true,
      null
    ),
    null
  );

  const alertInThoughts = makeEl("div", "Rate limit discussion", { role: "alert" });
  const respAlertInThoughts = makeEl("model-response", "All checks passed cleanly.", {}, [
    makeEl("model-thoughts", "", {}, [alertInThoughts]),
  ]);
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(
      respAlertInThoughts,
      "All checks passed cleanly.",
      true,
      null
    ),
    null
  );

  // 3. Prose >= 300 chars discussing rate limits, quota exceeded, and "An error occurred" -> null
  const longProse =
    "In Batch 4B2 we verify that GeminiPageStateMonitor and TurnAndThoughtInspector handle " +
    "You have reached your usage limit, quota exceeded, rate limit, too many requests, and " +
    "An error occurred strings safely inside architectural documentation without ever triggering " +
    "false quota halts or aborted-stream banners when visible prose is at least 300 characters long.";
  assert.ok(longProse.length >= 300);
  const longProseResp = makeEl("model-response", longProse);
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(longProseResp, longProse, true, null),
    null
  );

  // 4. GemX-injected toast (#wmc-gemx-root and data-gemx-injected="1") -> MUST return null
  const gemxRoot = makeEl("div", "", { id: "wmc-gemx-root" }, [
    makeEl("div", "Usage limit reached — quota override toast", { role: "alert" }),
  ]);
  const injectedBanner = makeEl(
    "div",
    "An error occurred in previous turn",
    { role: "alert", "data-gemx-injected": "1" }
  );
  const cleanResp = makeEl("model-response", "Normal clean answer.", {}, [injectedBanner]);
  const docWithGemxAlerts = {
    querySelectorAll(sel) {
      if (sel.includes("role")) return [gemxRoot.children[0], injectedBanner];
      return [];
    },
  };
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(
      cleanResp,
      "Normal clean answer.",
      true,
      docWithGemxAlerts
    ),
    null
  );

  // 5. Genuine short (< 300 char) code-free refusal turns DO trigger
  const shortQuotaResp = makeEl(
    "model-response",
    "You've reached your usage limit for Pro. Try again after 4:00 PM."
  );
  assert.match(
    TurnAndThoughtInspector.detectExplicitTurnError(
      shortQuotaResp,
      "You've reached your usage limit for Pro. Try again after 4:00 PM.",
      true,
      null
    ),
    /reached your usage limit/i
  );

  const shortStreamErrResp = makeEl("model-response", "An error occurred. Please try again.");
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(
      shortStreamErrResp,
      "An error occurred. Please try again.",
      true,
      null
    ),
    "An error occurred. Please try again."
  );

  // 6. Genuine visible snackbar outside model-response on last turn DOES trigger
  const realSnackbar = makeEl(
    "simple-snack-bar",
    "Something went wrong. Too many requests."
  );
  const docWithSnackbar = {
    querySelectorAll(sel) {
      if (sel.includes("simple-snack-bar")) return [realSnackbar];
      return [];
    },
  };
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(
      makeEl("model-response", longProse),
      longProse,
      true,
      docWithSnackbar
    ),
    "Something went wrong. Too many requests."
  );
  // Earlier turns (isLastTurn === false) ignore ambient snackbars
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(
      makeEl("model-response", longProse),
      longProse,
      false,
      docWithSnackbar
    ),
    null
  );

  // 7. Explicit .error-message / role="alert" inside model-response (outside code) DOES trigger
  const explicitErrBanner = makeEl("div", "Stopped generating unexpectedly", {
    class: "error-message",
  });
  const respWithExplicitAlert = makeEl("model-response", longProse, {}, [explicitErrBanner]);
  assert.equal(
    TurnAndThoughtInspector.detectExplicitTurnError(
      respWithExplicitAlert,
      longProse,
      true,
      null
    ),
    "Stopped generating unexpectedly"
  );
});

test("inspectThinkingSection and inspectConversationDom detect active collapsed thinking and spinners without Stop button", () => {
  // Turn 1: Finished turn with completed duration label + action bar
  const t1User = makeEl("user-query", "[HIGH]\nTurn 1");
  const t1Resp = makeEl("model-response", "Turn 1 complete.", {}, [
    makeEl("model-thoughts", "Done reasoning.", {}, [
      makeEl("div", "Thought for 9.4 seconds", { class: "thoughts-header" }),
    ]),
    makeEl("button", "", { "aria-label": "Copy response" }),
  ]);

  // Turn 2 (last turn): Collapsed model-thoughts ("Thinking...") with NO completed duration and NO action bar, and NO Stop button
  const t2User = makeEl("user-query", "[HIGH]\nTurn 2 deep reasoning");
  const t2Resp = makeEl("model-response", "", {}, [
    makeEl("model-thoughts", "", {}, [
      makeEl("button", "Thinking\u2026", {
        class: "thoughts-header",
        "aria-expanded": "false",
      }),
    ]),
  ]);

  const docCollapsedThinking = {
    querySelector: () => null,
    querySelectorAll(sel) {
      if (sel.includes("user-query")) return [t1User, t2User];
      if (sel === "model-response") return [t1Resp, t2Resp];
      return [];
    },
  };

  const turns = TurnAndThoughtInspector.inspectConversationDom(docCollapsedThinking);
  assert.equal(turns.length, 2);

  assert.equal(turns[0].thinking.present, true);
  assert.equal(turns[0].thinking.completedDuration, true);
  assert.equal(turns[0].thinking.isThinkingActive, false);
  assert.equal(turns[0].isStreaming, false);

  assert.equal(turns[1].thinking.present, true);
  assert.equal(turns[1].thinking.expanded, false);
  assert.equal(turns[1].thinking.completedDuration, false);
  assert.equal(turns[1].thinking.isThinkingActive, true);
  assert.equal(turns[1].hasBottomActionBar, false);
  assert.equal(turns[1].isStreaming, true);

  // Once bottom action bar mounts (or "Thought for 12s" appears), isThinkingActive flips to false
  const copyBtn2 = makeEl("button", "", { "aria-label": "Copy response" });
  t2Resp.children.push(copyBtn2);
  copyBtn2.parent = t2Resp;
  copyBtn2.parentElement = t2Resp;
  const settledThinking = TurnAndThoughtInspector.inspectThinkingSection(t2Resp);
  assert.equal(settledThinking.isThinkingActive, false);

  // Progress spinner or aria-busy="true" outside code blocks also keeps isThinkingActive === true
  const spinnerResp = makeEl("model-response", "", { "aria-busy": "true" }, [
    makeEl("mat-progress-spinner", ""),
  ]);
  const spinnerInfo = TurnAndThoughtInspector.inspectThinkingSection(spinnerResp);
  assert.equal(spinnerInfo.isThinkingActive, true);
});

test("extractCaptureBlocks exposes [SPRINT], [SPRINT_UPDATE], and PART=k/N fileParts metadata plus unique repair chips", () => {
  const mkResp = (raw) => makeEl("model-response", "", {}, [makeEl("code-block", "", {}, [makeEl("pre", "", {}, [makeEl("code", raw)])])]);
  const sprintRaw = "[SPRINT]\n" + JSON.stringify({
    sprint_id: "sprint-1", title: "Safe-Branch Sprint", target_projects: ["chatx"],
    batches: [{ id: "1A", title: "Batch 1A", gear: "MED", expected_files: ["chatx/lib/javascript/mxy/chatx/SprintController.js"], run_tests: true, prompt: "Build controller." }],
  }) + "\n[/SPRINT]";
  const t0Blocks = TurnAndThoughtInspector.extractCaptureBlocks(mkResp(sprintRaw), 1);
  assert.equal(t0Blocks.length, 1);
  assert.deepEqual(
    [t0Blocks[0].isCaptureBlock, t0Blocks[0].hasSprintBlock, t0Blocks[0].isSprintOnlyBlock, t0Blocks[0].hasSprintUpdateBlock, t0Blocks[0].sprintPayloads.length, t0Blocks[0].shouldRunTests],
    [true, true, true, false, 1, false]
  );

  const updRaw = [
    "[SPRINT_UPDATE]",
    '{"op":"split_current","current_batch":{"id":"2A","expected_files":["chatx/lib/Big.js"]},"insert_batches":[{"id":"2B","title":"Tests","gear":"MED","expected_files":["chatx/tests/TestBig.js"],"prompt":"Tests."}]}',
    "[/SPRINT_UPDATE]",
    "[FILE:chatx/lib/Big.js PART=1/2]",
    "export class Big {",
    "[/FILE:chatx/lib/Big.js]",
  ].join("\n");
  const t2Blocks = TurnAndThoughtInspector.extractCaptureBlocks(mkResp(updRaw), 2);
  assert.equal(t2Blocks.length, 1);
  assert.deepEqual(
    [t2Blocks[0].hasSprintBlock, t2Blocks[0].hasSprintUpdateBlock, t2Blocks[0].sprintUpdatePayloads.length, t2Blocks[0].hasIncompletePart, t2Blocks[0].shouldRunTests],
    [false, true, 1, true, false]
  );
  assert.deepEqual(t2Blocks[0].fileParts, [{ relPath: "chatx/lib/Big.js", partIdx: 1, partTotal: 2 }]);

  const emailReadBlocks = TurnAndThoughtInspector.extractCaptureBlocks(
    mkResp('[EMAIL_READ]\n{"query":"from:alice@example.com"}\n[/EMAIL_READ]'), 3
  );
  assert.deepEqual(
    [emailReadBlocks[0].hasEmailReadBlock, emailReadBlocks[0].isEmailReadOnlyBlock, emailReadBlocks[0].hasEmailDraftBlock, emailReadBlocks[0].isEmailDraftOnlyBlock, emailReadBlocks[0].isEmailOnlyBlock, emailReadBlocks[0].isReadOnlyDiscoveryBlock, emailReadBlocks[0].emailReadPayloads.length, emailReadBlocks[0].emailDraftPayloads.length],
    [true, true, false, false, true, true, 1, 0]
  );

  const emailDraftBlocks = TurnAndThoughtInspector.extractCaptureBlocks(
    mkResp('[EMAIL_DRAFT]\n{"to":["a@example.com"],"subject":"Hi","body_md":"Body."}\n[/EMAIL_DRAFT]'), 4
  );
  assert.deepEqual(
    [emailDraftBlocks[0].hasEmailReadBlock, emailDraftBlocks[0].hasEmailDraftBlock, emailDraftBlocks[0].isEmailDraftOnlyBlock, emailDraftBlocks[0].isEmailOnlyBlock, emailDraftBlocks[0].isReadOnlyDiscoveryBlock, emailDraftBlocks[0].emailDraftPayloads.length],
    [false, true, true, true, false, 1]
  );

  const repairChip1 = makeEl("user-query-file-preview", "", {}, [makeEl("span", "last_test_output_2A_try1.txt"), makeEl("span", "TXT")]);
  const repairChip2 = makeEl("user-query-file-preview", "", {}, [makeEl("span", "last_test_output_2A_try2.txt"), makeEl("span", "TXT")]);
  const repairUser = makeEl("user-query", "[HIGH]\nFix failure", {}, [repairChip1, repairChip2]);
  assert.deepEqual(TurnAndThoughtInspector.extractUserAttachmentNames(repairUser), ["last_test_output_2A_try1.txt", "last_test_output_2A_try2.txt"]);
});

test("extractCaptureBlocks and inspectConversationDom expose [PATCH:...], unclosed [PATCH], and #Symbol [READ] metadata", () => {
  // Turn 1: Discovery [READ] block containing #Symbol slices
  const t1User = makeEl("user-query", "[HIGH]\nInspect target methods");
  const t1ReadCode = makeEl(
    "code",
    [
      "[READ]",
      "# Targeted discovery slices",
      "- `./chatx/lib/javascript/mxy/chatx/SprintController.js#SprintController.resume`",
      "- tasks/lib/python/mxy/tasks/HodoBridgeHandler.py#HodoBridgeHandler.execute_ingest",
      "[/READ]",
    ].join("\n")
  );
  const t1Resp = makeEl("model-response", "", {}, [
    makeEl("code-block", "", {}, [makeEl("pre", "", {}, [t1ReadCode])]),
    makeEl("button", "", { "aria-label": "Copy response" }),
  ]);

  // Turn 2: Standalone surgical [PATCH:...] block
  const t2User = makeEl("user-query", "[MED]\nApply surgical patch");
  const t2PatchCode = makeEl(
    "code",
    [
      "[PATCH:./core/lib/javascript/mxy/core/markdown/MarkdownFenceCodec.js]",
      "@@ replace MarkdownFenceCodec.normalizePipeEscapes",
      "static normalizePipeEscapes(text) {",
      "  return String(text);",
      "}",
      "[/PATCH:./core/lib/javascript/mxy/core/markdown/MarkdownFenceCodec.js]",
    ].join("\n")
  );
  const t2Resp = makeEl("model-response", "", {}, [
    makeEl("code-block", "", {}, [makeEl("pre", "", {}, [t2PatchCode])]),
    makeEl("button", "", { "aria-label": "Copy response" }),
  ]);

  // Turn 3: Combined [SPRINT_UPDATE] + [PATCH:...] + [FILE:...] + [ATTACH]
  const t3User = makeEl("user-query", "[MED]\nApply mixed batch + handoff");
  const t3MixedCode = makeEl(
    "code",
    [
      "[SPRINT_UPDATE]",
      '{"op":"append_manual_actions","append_manual_actions":["Restart make hodo-serve"]}',
      "[/SPRINT_UPDATE]",
      "[PATCH:chatx/lib/javascript/mxy/chatx/SprintController.js]",
      "@@ replace SprintController.resume",
      "async resume() { return true; }",
      "[/PATCH:chatx/lib/javascript/mxy/chatx/SprintController.js]",
      "[FILE:chatx/tests/javascript/mxy/chatx/TestPatchFlow.js]",
      "export const verified = true;",
      "[/FILE:chatx/tests/javascript/mxy/chatx/TestPatchFlow.js]",
      "[ATTACH]",
      '{"target":"new","gear":"HIGH","files":["WORKSPACE_INVENTORY.md"],"prompt":"[HIGH] Next sprint"}',
      "[/ATTACH]",
    ].join("\n")
  );
  const t3Resp = makeEl("model-response", "", {}, [
    makeEl("code-block", "", {}, [makeEl("pre", "", {}, [t3MixedCode])]),
    makeEl("button", "", { "aria-label": "Copy response" }),
  ]);

  const mockDoc = {
    querySelector: () => null,
    querySelectorAll(sel) {
      if (sel.includes("user-query")) return [t1User, t2User, t3User];
      if (sel === "model-response") return [t1Resp, t2Resp, t3Resp];
      return [];
    },
  };

  const turns = TurnAndThoughtInspector.inspectConversationDom(mockDoc);
  assert.equal(turns.length, 3);

  // Verify Turn 1 [READ] #Symbol slice extraction
  const b1 = turns[0].captureBlocks[0];
  assert.equal(b1.isCaptureBlock, true);
  assert.equal(b1.hasReadBlock, true);
  assert.equal(b1.hasPatchBlock, false);
  assert.equal(b1.isReadOnlyDiscoveryBlock, true);
  assert.equal(b1.shouldRunTests, false);
  assert.deepEqual(b1.readPaths, [
    "chatx/lib/javascript/mxy/chatx/SprintController.js#SprintController.resume",
    "tasks/lib/python/mxy/tasks/HodoBridgeHandler.py#HodoBridgeHandler.execute_ingest",
  ]);

  // Verify Turn 2 standalone [PATCH:...]
  const b2 = turns[1].captureBlocks[0];
  assert.equal(b2.isCaptureBlock, true);
  assert.equal(b2.hasPatchBlock, true);
  assert.equal(b2.isReadOnlyDiscoveryBlock, false);
  assert.deepEqual(b2.channels, ["PATCH"]);
  assert.deepEqual(b2.patchPaths, [
    "core/lib/javascript/mxy/core/markdown/MarkdownFenceCodec.js",
  ]);
  assert.deepEqual(b2.filePaths, [
    "core/lib/javascript/mxy/core/markdown/MarkdownFenceCodec.js",
  ]);
  assert.equal(b2.shouldRunTests, true);
  assert.equal(b2.allTagsClosed, true);
  assert.equal(b2.unclosedTag, null);

  // Verify Turn 3 mixed [SPRINT_UPDATE] + [PATCH] + [FILE] + [ATTACH]
  const b3 = turns[2].captureBlocks[0];
  assert.equal(b3.hasPatchBlock, true);
  assert.equal(b3.hasSprintUpdateBlock, true);
  assert.equal(b3.hasAttachBlock, true);
  assert.equal(b3.isAttachOnlyBlock, false);
  assert.deepEqual(b3.patchPaths, ["chatx/lib/javascript/mxy/chatx/SprintController.js"]);
  assert.deepEqual(b3.filePaths, [
    "chatx/lib/javascript/mxy/chatx/SprintController.js",
    "chatx/tests/javascript/mxy/chatx/TestPatchFlow.js",
  ]);
  assert.equal(b3.shouldRunTests, true);
  assert.equal(b3.allTagsClosed, true);

  // Verify unclosed [PATCH:...] block metadata
  const unclosedPatchCode = makeEl(
    "code",
    "[PATCH:tasks/lib/python/mxy/tasks/HodoBridgeHandler.py]\n@@ replace HodoBridgeHandler.do_GET\ndef do_GET(self):"
  );
  const unclosedResp = makeEl("model-response", "", {}, [
    makeEl("code-block", "", {}, [makeEl("pre", "", {}, [unclosedPatchCode])]),
  ]);
  const unclosedBlocks = TurnAndThoughtInspector.extractCaptureBlocks(unclosedResp, 4);
  assert.equal(unclosedBlocks.length, 1);
  assert.equal(unclosedBlocks[0].hasPatchBlock, true);
  assert.equal(unclosedBlocks[0].allTagsClosed, false);
  assert.equal(
    unclosedBlocks[0].unclosedTag,
    "PATCH:tasks/lib/python/mxy/tasks/HodoBridgeHandler.py"
  );
});

test("extractUserAttachmentNames preserves distinct same-turn duplicate basenames and size hints", () => {
  const mkChip = (kids) => makeEl("user-query-file-preview", "", {}, kids);
  const userEl = makeEl("user-query", "[MED]\nExecute Turn 1", {}, [
    mkChip([makeEl("div", "MD"), makeEl("div", "AGENTS.md"), makeEl("div", "4 KB")]),
    mkChip([makeEl("div", "MD"), makeEl("div", "AGENTS.md"), makeEl("div", "1.3 KB")]),
    mkChip([makeEl("div", "TXT"), makeEl("div", "tasks_bundle_all"), makeEl("div", "283 KB")]),
    mkChip([makeEl("div", "TXT"), makeEl("div", "chatx_bundle_\u2026")]),
    mkChip([makeEl("div", "TXT"), makeEl("div", "Makefile")]),
    mkChip([makeEl("mat-icon", "code"), makeEl("span", "PresetResolver"), makeEl("span", "JS")]),
    mkChip([makeEl("span", "meta_operations_\u2026", { title: "meta_operations_manual.md" }), makeEl("span", "MD")]),
  ]);

  const names = TurnAndThoughtInspector.extractUserAttachmentNames(userEl);
  assert.deepEqual(names, [
    "AGENTS.md", "AGENTS.md", "tasks_bundle_all.txt",
    "chatx_bundle_\u2026.txt", "Makefile", "PresetResolver.js", "meta_operations_manual.md",
  ]);
  const metas = TurnAndThoughtInspector.extractUserAttachmentMeta(userEl);
  assert.equal(metas[0].approxBytes, 4 * 1024);
  assert.equal(metas[2].approxBytes, 283 * 1024);
});

test("expandUserPromptIfCollapsed clicks 'Expand text' and NEVER clicks 'Collapse text'", () => {
  const expandBtn = makeEl("button", "", { "aria-label": "Expand text" });
  const collapsedUser = makeEl("user-query", "Long prompt...", {}, [expandBtn]);
  assert.equal(TurnAndThoughtInspector.expandUserPromptIfCollapsed(collapsedUser), true);
  assert.equal(expandBtn.clickCount, 1);

  const collapseBtn = makeEl("button", "", { "aria-label": "Collapse text" });
  const openUser = makeEl("user-query", "Already open prompt...", {}, [collapseBtn]);
  assert.equal(TurnAndThoughtInspector.expandUserPromptIfCollapsed(openUser), false);
  assert.equal(collapseBtn.clickCount, 0);
});

test("test_revealThinkingViaMoreMenu_toggle", async () => {
  const inlineBtn = makeEl("button", "Thought for 1m 12.5s", { "aria-expanded": "false" });
  const respWithToggle = makeEl("model-response", "", {}, [
    makeEl("model-thoughts", "", {}, [inlineBtn, makeEl("strong", "Audit scroller")]),
  ]);
  const info = TurnAndThoughtInspector.inspectThinkingSection(respWithToggle, { hasBottomActionBar: true });
  assert.equal(info.durationSec, 72.5);
  assert.deepEqual(info.stepHeadings, ["Audit scroller"]);
  assert.equal(await TurnAndThoughtInspector.revealThinkingViaMoreMenu(respWithToggle, { querySelectorAll: () => [] }), true);
  assert.equal(inlineBtn.clickCount, 1);

  let timerCalls = 0;
  const strictWin = {};
  strictWin.setTimeout = function strictSet(fn) {
    if (this !== strictWin) throw new TypeError("Illegal invocation");
    timerCalls += 1;
    fn();
    return 1;
  };
  const moreBtn = makeEl("button", "", { "aria-label": "More options" });
  const showItem = makeEl("button", "Show thinking steps", { role: "menuitem" });
  const respMore = makeEl("model-response", "", {}, [makeEl("message-actions", "", {}, [moreBtn])]);
  const mockDoc = { defaultView: strictWin, querySelectorAll: () => [showItem] };
  assert.equal(await TurnAndThoughtInspector.revealThinkingViaMoreMenu(respMore, mockDoc), true);
  assert.equal(moreBtn.clickCount, 1);
  assert.equal(showItem.clickCount, 1);
  assert.equal(timerCalls, 1);
});

test("test_revealThinkingViaMoreMenu_luminous", async () => {
  let menuOpen = false;
  let thinkingClicks = 0;
  const thinkingItem = {
    tagName: "BUTTON",
    textContent: "Show thinking steps",
    getAttribute: (k) => (k === "role" ? "menuitem" : null),
    click() { thinkingClicks += 1; },
  };
  const ngMenu = {
    id: "ng-menu-17",
    tagName: "DIV",
    getAttribute: (k) => (k === "role" ? "menu" : k === "id" ? "ng-menu-17" : null),
    querySelectorAll: () => (menuOpen ? [thinkingItem] : []),
  };
  const innerBtn = {
    tagName: "BUTTON",
    clicks: 0,
    getAttribute: (k) =>
      k === "aria-controls" ? "ng-menu-17"
      : k === "aria-expanded" ? String(menuOpen)
      : k === "aria-label" ? "Show more options" : null,
    click() { this.clicks += 1; menuOpen = true; },
  };
  const host = {
    tagName: "GEM-ICON-BUTTON",
    getAttribute: (k) => (k === "data-test-id" ? "more-menu-button" : null),
    querySelectorAll: (sel) => (String(sel).includes("button") ? [innerBtn] : []),
  };
  const resp = {
    tagName: "MODEL-RESPONSE",
    textContent: "Answer text.",
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => (String(sel).includes("more-menu-button") ? [host] : []),
  };
  const doc = {
    getElementById: (id) => (id === "ng-menu-17" && menuOpen ? ngMenu : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  const sec = TurnAndThoughtInspector.inspectThinkingSection(resp, { hasBottomActionBar: true, doc });
  assert.equal(sec.hasMoreMenuButton, true);
  const opened = await TurnAndThoughtInspector.revealThinkingViaMoreMenu(resp, doc, {
    pollIntervalMs: 0,
    maxWaitMs: 0,
    sleepFn: async () => {},
  });
  assert.equal(opened, true);
  assert.equal(innerBtn.clicks, 1);
  assert.equal(thinkingClicks, 1);
});

test("test_extractCleanText_streamThrottle", () => {
  let clones = 0;
  const body = makeEl("p", "Stream A");
  const resp = makeEl("model-response", "", {}, [body]);
  const origClone = resp.cloneNode.bind(resp);
  resp.cloneNode = (...args) => { clones += 1; return origClone(...args); };

  assert.equal(TurnAndThoughtInspector.extractCleanText(resp, undefined, { streaming: true, nowMs: 5000 }), "Stream A");
  assert.equal(clones, 1);
  body._ownText = "Stream A + B"; body._recomputeText();
  assert.equal(TurnAndThoughtInspector.extractCleanText(resp, undefined, { streaming: true, nowMs: 5500 }), "Stream A");
  assert.equal(clones, 1);
  assert.equal(TurnAndThoughtInspector.extractCleanText(resp, undefined, { streaming: true, nowMs: 6100 }), "Stream A + B");
  assert.equal(clones, 2);
  // Text shrinkage (wipe/rollback) and settled extraction bypass the stream throttle immediately.
  body._ownText = "Wiped"; body._recomputeText();
  assert.equal(TurnAndThoughtInspector.extractCleanText(resp, undefined, { streaming: true, nowMs: 6200 }), "Wiped");
  assert.equal(clones, 3);
  body._ownText = "Something went wrong"; body._recomputeText();
  const chip = makeEl("user-query-file-preview", "", {}, [makeEl("div", "TXT"), makeEl("div", "notes")]);
  const userEl = makeEl("user-query", "[MED]\nCheck", {}, [chip]);
  const stopBtn = makeEl("button", "Stop", { "aria-label": "Stop response" });
  let stopList = [stopBtn];
  const doc = {
    querySelector: () => stopList[0] || null,
    querySelectorAll: (sel) => (sel.includes("user-query") ? [userEl] : sel === "model-response" ? [resp] : sel.includes("Stop") ? stopList : []),
  };
  const live = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 7000 });
  assert.deepEqual([live[0].isStreaming, live[0].explicitErrorText, live[0].attachedChips], [true, null, ["notes.txt"]]);
  stopList = [];
  body._ownText = "An error occurred. Please try again."; body._recomputeText();
  const settled = TurnAndThoughtInspector.inspectConversationDom(doc, { nowMs: 7100 });
  assert.deepEqual([settled[0].isStreaming, settled[0].rawVisibleText, settled[0].explicitErrorText, settled[0].attachedChips], [false, "An error occurred. Please try again.", "An error occurred. Please try again.", ["notes.txt"]]);
});
