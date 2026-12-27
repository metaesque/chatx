import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { GeminiHarvestTurnCache } from "../../../../lib/javascript/mxy/chatx/GeminiHarvestTurnCache.js";

function makeLiteNode(tagName, opts = {}) {
  const node = {
    nodeType: 1,
    tagName: String(tagName || "DIV").toUpperCase(),
    id: opts.id || "",
    className: opts.className || "",
    attrs: { ...(opts.attrs || {}) },
    style: { ...(opts.style || {}) },
    hidden: Boolean(opts.hidden),
    offsetTop: opts.offsetTop,
    offsetHeight: opts.offsetHeight,
    parentElement: null,
    children: [],
    appendChild(ch) {
      ch.parentElement = this;
      this.children.push(ch);
      return ch;
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    matches(selGroup) {
      return String(selGroup)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .some((sel) => {
          if (sel === '[role="progressbar"]') return String(this.attrs.role || "").toLowerCase() === "progressbar";
          if (sel === "[role='button']") return String(this.attrs.role || "").toLowerCase() === "button";
          return this.tagName === sel.toUpperCase();
        });
    },
    querySelectorAll(selGroup) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(selGroup)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  return node;
}

test("test_storeHarvest_cachesPrefix1ToNMinus1", () => {
  const cache = new GeminiHarvestTurnCache();
  const entries = [
    {
      key: "msg:u-1",
      settled: true,
      turn: {
        prompt_markdown: "[HIGH]\nTurn 1",
        response_markdown: "Answer 1",
        attachments: [{ filename: "a.txt", approx_bytes: 10 }],
        step_headings: ["Plan"],
      },
    },
    {
      key: "msg:u-2",
      settled: true,
      turn: { prompt_markdown: "[MED]\nTurn 2", response_markdown: "Answer 2", attachments: [], step_headings: [] },
    },
    {
      key: "msg:u-3",
      settled: true,
      turn: { prompt_markdown: "[MED]\nTurn 3", response_markdown: "Mutable tail", attachments: [], step_headings: [] },
    },
  ];

  const count = cache.storeHarvest("AbC123", entries);
  assert.equal(count, 2, "Must cache settled prefix 1..N-1 and exclude tail turn N");
  assert.equal(cache.hasChat("abc123"), true);

  const prefix = cache.getPrefixTurns("abc123");
  assert.equal(prefix.length, 2);
  assert.equal(prefix[0].prompt_markdown, "[HIGH]\nTurn 1");
  assert.equal(prefix[1].prompt_markdown, "[MED]\nTurn 2");

  prefix[0].prompt_markdown = "MUTATED_BY_CALLER";
  prefix[0].attachments.push({ filename: "extra.txt", approx_bytes: 5 });
  const freshPrefix = cache.getPrefixTurns("abc123");
  assert.equal(freshPrefix[0].prompt_markdown, "[HIGH]\nTurn 1");
  assert.equal(freshPrefix[0].attachments.length, 1);

  const singleTurnCache = new GeminiHarvestTurnCache();
  assert.equal(singleTurnCache.storeHarvest("solo", [entries[0]]), 0);
  assert.equal(singleTurnCache.getChatState("solo")?.firstTurnKey, "msg:u-1");
});

test("test_buildContentTurnKey_and_duplicates", async () => {
  const k1 = GeminiHarvestTurnCache.buildContentTurnKey("  [MED]\nContinue  ", "Done.");
  const k1Same = GeminiHarvestTurnCache.buildContentTurnKey("[MED] Continue", "Done.");
  const k1Occ2 = GeminiHarvestTurnCache.buildContentTurnKey("[MED] Continue", "Done.", 2);
  const kDiff = GeminiHarvestTurnCache.buildContentTurnKey("[MED] Continue", "Different.");
  const kTail = GeminiHarvestTurnCache.buildContentTurnKey("[HIGH] Tail", "Final.");

  assert.match(k1, /^ch:[0-9a-f]{16}$/);
  assert.equal(k1.startsWith("uid:hv-"), false);
  assert.equal(k1, k1Same);
  assert.equal(k1Occ2, `${k1}:2`);
  assert.notEqual(k1, kDiff);

  const disambig = GeminiHarvestTurnCache.disambiguateContentKeys([k1, kDiff, k1, "msg:u-9", k1]);
  assert.deepEqual(disambig, [k1, kDiff, `${k1}:2`, "msg:u-9", `${k1}:3`]);

  const walkState = { historyKeys: [], occurrenceCounts: new Map() };
  const w1 = GeminiHarvestTurnCache.resolveViewportTurnKeys(["msg:u-1", k1, kDiff], walkState);
  const w2 = GeminiHarvestTurnCache.resolveViewportTurnKeys([k1, kDiff, k1], walkState);
  const w3 = GeminiHarvestTurnCache.resolveViewportTurnKeys([kDiff, k1, kTail], walkState);
  assert.deepEqual(w1, ["msg:u-1", k1, kDiff]);
  assert.deepEqual(w2, [k1, kDiff, `${k1}:2`]);
  assert.deepEqual(w3, [kDiff, `${k1}:2`, kTail]);
  assert.equal(walkState.historyKeys.length, 5);

  const cache = new GeminiHarvestTurnCache();
  cache.storeHarvest("dupChat", [
    { key: k1, settled: true, turn: { prompt_markdown: "Continue", response_markdown: "Done." } },
    { key: `${k1}:2`, settled: true, turn: { prompt_markdown: "Continue", response_markdown: "Done." } },
    { key: kDiff, settled: true, turn: { prompt_markdown: "Continue", response_markdown: "Different." } },
  ]);

  let scrollPos = 900;
  const scroller = {
    clientHeight: 400,
    scrollHeight: 1600,
    get scrollTop() { return scrollPos; },
    set scrollTop(v) { scrollPos = v; },
    scrollTo({ top }) { scrollPos = top; },
  };
  const prep = await cache.prepareIncrementalWalk("dupChat", {
    scroller,
    peekVisibleKeys: () => [k1, kDiff],
  });
  assert.equal(prep.cacheHit, true);
  assert.equal(prep.cachedCount, 2);
  assert.equal(prep.anchorKey, `${k1}:2`);
  assert.equal(prep.occurrenceCounts.get(k1), 2);
});

test("test_clear_and_lruChatEviction", () => {
  const cache = new GeminiHarvestTurnCache({ maxChats: 2 });
  const mkPair = (k) => [
    { key: `${k}-1`, settled: true, turn: { prompt_markdown: "p1", response_markdown: "r1" } },
    { key: `${k}-2`, settled: true, turn: { prompt_markdown: "p2", response_markdown: "r2" } },
  ];
  cache.storeHarvest("chatA", mkPair("a"));
  cache.storeHarvest("chatB", mkPair("b"));
  cache.getChatState("chatA");
  cache.storeHarvest("chatC", mkPair("c"));

  assert.equal(cache.hasChat("chatA"), true);
  assert.equal(cache.hasChat("chatB"), false, "Least-recently-used chatB evicted");
  assert.equal(cache.hasChat("chatC"), true);

  assert.equal(cache.clear("chatA"), true);
  assert.equal(cache.hasChat("chatA"), false);
  assert.equal(cache.clear(), true);
  assert.equal(cache.hasChat("chatC"), false);
});

test("test_hasTopLevelPrependSpinner_filtersInner", () => {
  const scroller = makeLiteNode("INFINITE-SCROLLER");
  const content = scroller.appendChild(makeLiteNode("CHAT-WINDOW-CONTENT"));
  const user1 = content.appendChild(makeLiteNode("USER-QUERY"));
  const resp1 = content.appendChild(makeLiteNode("MODEL-RESPONSE"));

  resp1.appendChild(makeLiteNode("DIV", { attrs: { role: "progressbar" } }));
  const thoughts = resp1.appendChild(makeLiteNode("MODEL-THOUGHTS", { className: "thinking-process" }));
  thoughts.appendChild(makeLiteNode("MAT-SPINNER"));
  const mediaWrap = content.appendChild(makeLiteNode("DIV", { className: "audio-player-bar" }));
  mediaWrap.appendChild(makeLiteNode("DIV", { attrs: { role: "progressbar" } }));
  user1.appendChild(makeLiteNode("MAT-PROGRESS-SPINNER"));
  content.appendChild(makeLiteNode("MAT-PROGRESS-SPINNER"));
  assert.equal(GeminiHarvestTurnCache.hasTopLevelPrependSpinner(scroller), false);

  const prependWrap = makeLiteNode("DIV", { className: "history-prepend-slot" });
  const topSpinner = prependWrap.appendChild(makeLiteNode("MAT-PROGRESS-SPINNER"));
  prependWrap.parentElement = content;
  content.children.unshift(prependWrap);
  assert.equal(GeminiHarvestTurnCache.hasTopLevelPrependSpinner(scroller), true);

  topSpinner.style.display = "none";
  assert.equal(GeminiHarvestTurnCache.hasTopLevelPrependSpinner(scroller), false);
});

test("test_memoizeMountedTurn_weakMapAndExpand", () => {
  const cache = new GeminiHarvestTurnCache();
  const userEl = makeLiteNode("USER-QUERY");
  const expBtn = userEl.appendChild(makeLiteNode("BUTTON", { attrs: { "aria-label": "Expand text", "aria-expanded": "false" } }));
  const respEl = makeLiteNode("MODEL-RESPONSE");

  let promptCalls = 0, respCalls = 0, attCalls = 0;
  let promptVal = "[HIGH] Collapsed...";
  const opts = {
    allowUnsettledCache: false,
    includeAttachments: false,
    serializePrompt: () => { promptCalls += 1; return promptVal; },
    parseGear: () => "HIGH",
    extractAttachments: () => { attCalls += 1; return [{ filename: "pack.txt", approx_bytes: 512 }]; },
    serializeResponse: () => { respCalls += 1; return "Settled response markdown."; },
    hasActionBar: () => true,
  };

  // Pass 1 (peek while collapsed): response memoizes immediately; collapsed userEl does NOT freeze
  const m1 = cache.memoizeMountedTurn(userEl, respEl, opts);
  assert.equal(m1.userHit, false);
  assert.equal(m1.respHit, false);
  assert.equal(m1.settled, false);
  assert.equal(promptCalls, 1);
  assert.equal(respCalls, 1);

  // Pass 2 (after prompt expansion): userEl re-serializes once, while respEl hits WeakMap with 0 re-clones
  promptVal = "[HIGH]\nFull expanded prompt";
  expBtn.setAttribute("aria-expanded", "true");
  expBtn.setAttribute("aria-label", "Collapse text");
  const m2 = cache.memoizeMountedTurn(userEl, respEl, { ...opts, includeAttachments: true });
  assert.equal(m2.userHit, false);
  assert.equal(m2.respHit, true);
  assert.equal(m2.settled, true);
  assert.equal(promptCalls, 2);
  assert.equal(respCalls, 1);
  assert.equal(attCalls, 1);
  assert.match(m2.baseKey, /^ch:[0-9a-f]{16}$/);
  m2.setTurnPayload(false, {
    prompt_markdown: m2.promptMarkdown,
    response_markdown: m2.responseMarkdown,
    attachments: m2.attachments,
    step_headings: ["S1"],
  });

  // Pass 3 (subsequent scroll tick on same mounted DOM elements): 100% O(1) WeakMap hit
  const m3 = cache.memoizeMountedTurn(userEl, respEl, { ...opts, includeAttachments: true });
  assert.equal(m3.userHit, true);
  assert.equal(m3.respHit, true);
  assert.equal(m3.keyHit, true);
  assert.equal(promptCalls, 2);
  assert.equal(respCalls, 1);
  assert.equal(attCalls, 1);
  assert.equal(m3.getTurnPayload(false)?.prompt_markdown, "[HIGH]\nFull expanded prompt");

  cache.clear();
  const m4 = cache.memoizeMountedTurn(userEl, respEl, { ...opts, includeAttachments: true });
  assert.equal(m4.userHit, false);
  assert.equal(m4.respHit, false);
});

test("test_prepareIncrementalWalk_turn1FastPath", async () => {
  const cache = new GeminiHarvestTurnCache();
  const scroller = makeLiteNode("INFINITE-SCROLLER");
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1800;
  let sTop = 1200, scrollWrites = 0;
  Object.defineProperty(scroller, "scrollTop", {
    get: () => sTop,
    set: (v) => { scrollWrites += 1; sTop = v; },
  });
  scroller.scrollTo = ({ top }) => { scroller.scrollTop = top; };

  const u1 = scroller.appendChild(makeLiteNode("USER-QUERY", { offsetTop: 12, offsetHeight: 120 }));
  const r1 = scroller.appendChild(makeLiteNode("MODEL-RESPONSE", { offsetTop: 132, offsetHeight: 468 }));
  const u3 = scroller.appendChild(makeLiteNode("USER-QUERY", { offsetTop: 1200, offsetHeight: 150 }));
  const r3 = scroller.appendChild(makeLiteNode("MODEL-RESPONSE", { offsetTop: 1350, offsetHeight: 440 }));
  const doc = { querySelectorAll: (sel) => scroller.querySelectorAll(sel) };

  // Short chat (< 8 pairs) spanning 12..1790 inside scrollHeight=1800 takes 0-scroll fast path
  const fast = await cache.prepareIncrementalWalk("fastMounted1", { scroller, doc });
  assert.equal(fast.skipScroll, true);
  assert.equal(fast.verifiedFromTop, true);
  assert.equal(scrollWrites, 0);

  // Lazy-loaded 10-turn bottom page (>= 8 pairs) without Turn-1 proof MUST scroll to top
  const lazyScroller = makeLiteNode("INFINITE-SCROLLER");
  lazyScroller.clientHeight = 600;
  lazyScroller.scrollHeight = 3000;
  let lazyTop = 2400, lazyWrites = 0;
  Object.defineProperty(lazyScroller, "scrollTop", {
    get: () => lazyTop,
    set: (v) => { lazyWrites += 1; lazyTop = v; },
  });
  lazyScroller.scrollTo = ({ top }) => { lazyScroller.scrollTop = top; };
  for (let i = 0; i < 10; i++) {
    lazyScroller.appendChild(makeLiteNode("USER-QUERY", { offsetTop: i * 300, offsetHeight: 100 }));
    lazyScroller.appendChild(makeLiteNode("MODEL-RESPONSE", { offsetTop: i * 300 + 100, offsetHeight: 200 }));
  }
  const lazyDoc = { querySelectorAll: (sel) => lazyScroller.querySelectorAll(sel) };
  const coldLazy = await cache.prepareIncrementalWalk("coldLazy10", { scroller: lazyScroller, doc: lazyDoc });
  assert.equal(coldLazy.skipScroll, false);
  assert.equal(coldLazy.verifiedFromTop, true);
  assert.ok(lazyWrites > 0);
  assert.equal(lazyTop, 0);

  // Bottom-mounted-turn offset stepping jumps directly to u3.offsetTop (1200) instead of 540
  const nextTop = GeminiHarvestTurnCache._computeNextVirtualScrollTop(scroller, u3, r3, 0, 600, 1200, true);
  assert.equal(nextTop, 1200);
  const giantStep = GeminiHarvestTurnCache._computeNextVirtualScrollTop(scroller, u3, r3, 1200, 600, 2400, true);
  assert.ok(giantStep > 1650 && giantStep <= 1766);
  const fallbackStep = GeminiHarvestTurnCache._computeNextVirtualScrollTop(scroller, makeLiteNode("USER-QUERY"), makeLiteNode("MODEL-RESPONSE"), 0, 600, 2400, false);
  assert.equal(fallbackStep, 540);
  void u1;
  void r1;
});

test("test_prepareIncrementalWalk_anchorAndMiss", async () => {
  const cache = new GeminiHarvestTurnCache();
  cache.storeHarvest("chat9", [
    { key: "msg:u-1", settled: true, turn: { prompt_markdown: "P1", response_markdown: "R1" } },
    { key: "msg:u-2", settled: true, turn: { prompt_markdown: "P2", response_markdown: "R2" } },
    { key: "msg:u-3", settled: true, turn: { prompt_markdown: "P3", response_markdown: "R3" } },
  ]);

  let scrollPos = 1200;
  const scroller = {
    clientHeight: 400,
    scrollHeight: 2000,
    get scrollTop() {
      return scrollPos;
    },
    set scrollTop(v) {
      scrollPos = v;
    },
    scrollTo({ top }) {
      scrollPos = top;
    },
  };

  const hit = await cache.prepareIncrementalWalk("chat9", {
    scroller,
    peekVisibleKeys: () => (scrollPos <= 800 ? ["msg:u-2", "msg:u-3"] : ["msg:u-4", "msg:u-5"]),
  });
  assert.equal(hit.cacheHit, true);
  assert.equal(hit.cachedCount, 2);
  assert.equal(hit.anchorKey, "msg:u-2");
  assert.equal(hit.collected.size, 2);
  assert.equal(hit.settledKeys.has("msg:u-2"), true);
  assert.ok(scrollPos > 0 && scrollPos <= 800, "Stopped upward seek as soon as anchor u-2 appeared");

  const miss = await cache.prepareIncrementalWalk("chat9", {
    scroller,
    peekVisibleKeys: () => ["msg:completely-new"],
  });
  assert.equal(miss.cacheHit, false);
  assert.equal(cache.hasChat("chat9"), false);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/GeminiHarvestTurnCache.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "GeminiHarvestTurnCache.js"),
    []
  );
});

test("test_prepareIncrementalWalk_partialCache", async () => {
  const cache = new GeminiHarvestTurnCache();
  const partialEntries = Array.from({ length: 10 }, (_, i) => {
    const n = 15 + i;
    return {
      key: GeminiHarvestTurnCache.buildContentTurnKey(`Prompt ${n}`, `Answer ${n}`),
      settled: true,
      turn: { prompt_markdown: `Prompt ${n}`, response_markdown: `Answer ${n}` },
    };
  });

  // 1. storeHarvest with verifiedFromTop: false refuses to cache partial bottom-only maps
  assert.equal(cache.storeHarvest("chat24", partialEntries, { verifiedFromTop: false }), 0);
  assert.equal(cache.hasChat("chat24"), false);

  // 2. If a stale partial cache (turns 15..24) exists when earlier turns 1..14 appear, discard cleanly
  cache.storeHarvest("chat24", partialEntries, { verifiedFromTop: true });
  assert.equal(cache.getPrefixTurns("chat24").length, 9);

  const all24Keys = Array.from({ length: 24 }, (_, i) =>
    GeminiHarvestTurnCache.buildContentTurnKey(`Prompt ${i + 1}`, `Answer ${i + 1}`)
  );
  let scrollPos = 1200;
  const scroller = {
    clientHeight: 600,
    scrollHeight: 4800,
    get scrollTop() { return scrollPos; },
    set scrollTop(v) { scrollPos = v; },
    scrollTo({ top }) { scrollPos = top; },
  };
  const prep = await cache.prepareIncrementalWalk("chat24", {
    scroller,
    peekVisibleKeys: () => all24Keys,
  });
  assert.equal(prep.cacheHit, false);
  assert.equal(prep.collected.size, 0, "Must discard 9-turn bottom cache instead of merging 9 + 24 into 33");
  assert.equal(prep.verifiedFromTop, true);
  assert.equal(cache.hasChat("chat24"), false);
  assert.equal(scrollPos, 0);
});

test("test_scrollToTopUntilStable_prepend", async () => {
  const scroller = makeLiteNode("INFINITE-SCROLLER");
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1800;
  let sTop = 1200;
  let prependWave = 0;
  const doc = { querySelectorAll: (sel) => scroller.querySelectorAll(sel) };
  const addTurn = (n, toTop = false) => {
    const u = makeLiteNode("USER-QUERY");
    u.textContent = `Turn ${n} prompt`;
    const r = makeLiteNode("MODEL-RESPONSE");
    r.textContent = `Turn ${n} reply`;
    if (toTop) {
      u.parentElement = scroller;
      r.parentElement = scroller;
      scroller.children.unshift(u, r);
    } else {
      scroller.appendChild(u);
      scroller.appendChild(r);
    }
  };
  for (let i = 15; i <= 24; i++) addTurn(i, false);
  Object.defineProperty(scroller, "scrollTop", {
    get: () => sTop,
    set: (v) => {
      sTop = v;
      if (v === 0 && prependWave < 2) {
        prependWave += 1;
        const start = prependWave === 1 ? 8 : 1;
        const end = prependWave === 1 ? 14 : 7;
        for (let n = end; n >= start; n--) addTurn(n, true);
        scroller.scrollHeight += 1200;
      }
    },
  });
  scroller.scrollTo = ({ top }) => { scroller.scrollTop = top; };

  const res = await GeminiHarvestTurnCache.scrollToTopUntilStable(scroller, {
    doc,
    prependWaitMs: 0,
  });
  assert.equal(res.reachedTop, true);
  assert.equal(prependWave, 2);
  assert.equal(scroller.querySelectorAll("user-query").length, 24);
  assert.equal(res.prependedCount, 28);
});
