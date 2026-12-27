import test from "node:test";
import assert from "node:assert/strict";
import { AttachCardController } from "../../../../lib/javascript/mxy/chatx/AttachCardController.js";
import { CompactionGuardController } from "../../../../lib/javascript/mxy/chatx/CompactionGuardController.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { KvCacheLedger } from "../../../../lib/javascript/mxy/chatx/KvCacheLedger.js";
import { ProbeCardController } from "../../../../lib/javascript/mxy/chatx/ProbeCardController.js";
import { ReadCardController } from "../../../../lib/javascript/mxy/chatx/ReadCardController.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";

function createMemoryChromeStorage(initial = { wmcGemxKvGuardEnabled_v1: { enabled: true } }) {
  const store = JSON.parse(JSON.stringify(initial || {}));
  return {
    raw: store,
    get(keys, cb) {
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
      }
      cb(out);
    },
    set(patch, cb) {
      Object.assign(store, JSON.parse(JSON.stringify(patch)));
      if (typeof cb === "function") cb();
    },
  };
}

function makeSampleRuntimePlan() {
  return {
    sprint_id: "sprint-6-test",
    title: "Sprint 6 Compaction Guard Test",
    target_projects: ["core", "chatx"],
    context_files: ["AGENTS.md", "chatx/docs/INTERFACE.md"],
    manual_actions: [],
    currentBatchIndex: 0,
    authorizedControlPlaneFiles: [],
    batches: [{
      id: "B1", title: "Batch 1", gear: "HIGH", run_tests: true,
      expected_files: ["chatx/lib/javascript/mxy/chatx/Example.js"], prompt: "Implement Example.js",
    }],
  };
}

function makeActiveSprintController(turnsRef, ledgerRef) {
  const ctrl = new SprintController({
    sessionStore: null, chromeStorage: null, getPathScope: () => "/app/chat_sprint6",
    getTurns: () => turnsRef.current, getLedger: () => ledgerRef.current,
    runtimeMessenger: async () => ({ ok: true }),
  });
  ctrl.state.plan = makeSampleRuntimePlan();
  ctrl.state.status = SprintController.STATUS.RUNNING;
  return ctrl;
}

function buildValidAckFromPrompt(promptText, guard) {
  const expected = CompactionGuardController.extractExpectedChallengeFromPrompt(promptText, guard.syncPathScope());
  const pairs = expected.challenges.map((c) => `${c.key}=${c.expectedHex}`).join(" ");
  return `[KV-ACK: ${pairs}]`;
}

function makeToastTestNode(tag = "div") {
  const handlers = {}, attrs = {};
  return {
    tagName: tag.toUpperCase(), id: "", className: "", textContent: "", title: "", type: "",
    disabled: false, style: {}, children: [], parentNode: null,
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, f) { if (f) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    appendChild(ch) { ch.parentNode = this; this.children.push(ch); return ch; },
    insertBefore(ch) { ch.parentNode = this; this.children.unshift(ch); return ch; },
    addEventListener(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    click() { for (const fn of handlers.click || []) fn(); },
  };
}

test("test_toggleKvGuardEnabled_pauseResetAndRoot", async () => {
  const emptyStorage = createMemoryChromeStorage({});
  const syncCalls = [];
  let activeScope = "/u/1/app";
  const turnsRef = { current: [] };
  const ledgerRef = { current: null };
  const mockBridge = {
    async sessionSync(payload) {
      syncCalls.push(payload);
      return { ok: true };
    },
  };

  const ctrl = makeActiveSprintController(turnsRef, ledgerRef);
  ctrl.bridge = mockBridge;
  const guard = new CompactionGuardController({
    doc: { createElement: (t) => makeToastTestNode(t) },
    bridge: mockBridge,
    storage: emptyStorage,
    getPathScope: () => activeScope,
  });
  guard.bindSprintController(ctrl);
  guard.mountUi(makeToastTestNode("div"), makeToastTestNode("div"));

  assert.equal(guard.isKvGuardEnabled(), false, "KV Guard must default to PAUSED when unset in storage");
  assert.equal(guard.stampOutboundText("[HIGH]\nRoot prompt", { turnIndex: 1 }).paused, true);
  assert.equal(syncCalls.at(-1)?.compacted, false);
  assert.equal(syncCalls.at(-1)?.compacted_at_turn, null);

  await guard.toggleKvGuardEnabled(true);
  assert.equal(guard.isKvGuardEnabled(), true);
  const t1 = guard.stampOutboundText("[HIGH]\nSeed Turn 1", { turnIndex: 1 });
  assert.equal(t1.stamped, true);
  assert.equal("wmcGemxKvPossession_v1" in emptyStorage.raw, false, "Root scope must stay strictly in-memory");

  activeScope = "/u/1/app/chat_b1_root_promo";
  guard.syncPathScope(activeScope);
  assert.deepEqual(Object.keys(emptyStorage.raw.wmcGemxKvPossession_v1 || {}), ["/u/1/app/chat_b1_root_promo"]);

  turnsRef.current.push({
    turnNumber: 1,
    promptText: t1.promptText,
    proseOnlyText: "Turn 1 ok.",
    rawVisibleText: "Turn 1 ok.",
    isStreaming: false,
  });
  const t2 = guard.stampOutboundText("[HIGH]\nTurn 2", { turnIndex: 2, turns: turnsRef.current });
  turnsRef.current.push({
    turnNumber: 2,
    promptText: t2.promptText,
    proseOnlyText: "COMPACTED\n[KV-ACK: COMPACTED]",
    rawVisibleText: "COMPACTED\n[KV-ACK: COMPACTED]",
    isStreaming: false,
  });

  const compactedSum = guard.evaluateDomTurns(turnsRef.current, ctrl);
  assert.equal(compactedSum.compacted, true);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_COMPACTED);
  assert.ok(ctrl.state.compactionHalt);
  assert.equal(guard.els.banner.classList.contains("visible"), true);
  assert.equal(syncCalls.at(-1)?.compacted, true);

  await guard.toggleKvGuardEnabled(false);
  assert.equal(guard.isKvGuardEnabled(), false);
  assert.equal(guard.els.banner.classList.contains("visible"), false);
  assert.equal(ctrl.state.compactionHalt, null);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED);
  assert.equal(turnsRef.current[1].telemetry?.compacted, false);
  assert.deepEqual(syncCalls.at(-1), {
    compacted: false,
    compacted_at_turn: null,
    chat_scope: "/u/1/app/chat_b1_root_promo",
  });
});

class Sprint3cR1ComposerQuillListSuite {
  static {
    test("Sprint 3C-R1: CompactionGuardController.stampComposerDomSync preserves Quill bullet/ordered lists without invoking execCommand even when Blink selection APIs exist", () => {
      const storage = createMemoryChromeStorage();
      const guard = new CompactionGuardController({
        doc: { createElement: (t) => makeToastTestNode(t) }, storage,
        getPathScope: () => "/app/chat_3c_r1_quill",
      });

      const mkTxt = (v) => ({
        nodeType: 3, _v: String(v ?? ""),
        get nodeValue() { return this._v; }, set nodeValue(nv) { this._v = String(nv ?? ""); },
        get textContent() { return this._v; }, set textContent(nv) { this._v = String(nv ?? ""); },
      });
      const mkNode = (tag, attrs = {}, kids = []) => {
        const attrStore = { ...attrs };
        const el = {
          nodeType: 1, tagName: tag.toUpperCase(), className: attrStore.class || "", childNodes: kids,
          get children() { return this.childNodes.filter((c) => c.nodeType === 1); },
          get firstElementChild() { return this.children[0] || null; },
          get lastElementChild() { return this.children[this.children.length - 1] || null; },
          get textContent() { return this.childNodes.map((c) => c.textContent).join(""); },
          set textContent(v) {
            this.childNodes = v === "" ? [] : [mkTxt(v)];
            for (const c of this.childNodes) c.parentNode = this;
          },
          getAttribute: (k) => attrStore[k] ?? null,
          setAttribute: (k, v) => { attrStore[k] = String(v); },
          appendChild(c) { c.parentNode = this; this.childNodes.push(c); return c; },
          removeChild(c) {
            const i = this.childNodes.indexOf(c);
            if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; }
            return c;
          },
          dispatchEvent: () => true,
        };
        for (const k of kids) k.parentNode = el;
        return el;
      };

      const bulletList = mkNode("ol", {}, [
        mkNode("li", { "data-list": "bullet" }, [mkTxt("Preserve bullet list DOM")]),
        mkNode("li", { "data-list": "bullet" }, [mkTxt("Keep nested list markers intact")]),
      ]);
      const orderedList = mkNode("ol", {}, [
        mkNode("li", { "data-list": "ordered" }, [mkTxt("Step one for Wade Holst")]),
        mkNode("li", { "data-list": "ordered" }, [mkTxt("Step two for Paige Holst")]),
      ]);
      const editor = mkNode("div", { class: "ql-editor" }, [mkNode("p", {}, [mkTxt("[HIGH]")]), bulletList, orderedList]);

      let execCalls = 0;
      const docWithBlinkSelection = {
        defaultView: { getSelection: () => { execCalls += 1; throw new Error("Forbidden getSelection"); } },
        createRange: () => { execCalls += 1; throw new Error("Forbidden createRange"); },
        execCommand: () => { execCalls += 1; throw new Error("Forbidden execCommand"); },
        querySelector: (s) => (s.includes("ql-editor") ? editor : null),
        createElement: (t) => mkNode(t),
      };

      const t1Res = guard.stampComposerDomSync(docWithBlinkSelection, { turnIndex: 1, stripGearTag: true });
      assert.equal(t1Res.stamped, true);
      assert.equal(execCalls, 0);
      assert.equal(editor.children[0], bulletList);
      assert.equal(editor.children[1], orderedList);
      assert.equal(bulletList.children.length, 2);
      assert.equal(orderedList.children.length, 2);
      assert.match(t1Res.promptText, /- Preserve bullet list DOM\n- Keep nested list markers intact/);
      assert.match(t1Res.promptText, /1\. Step one for Wade Holst\n2\. Step two for Paige Holst/);
      assert.equal(editor.lastElementChild.getAttribute("data-wmc-kv-trailer"), "1");

      const settledT1 = [{ turnNumber: 1, promptText: t1Res.promptText, proseOnlyText: "Ok", isStreaming: false }];
      const t2Res = guard.stampComposerDomSync(docWithBlinkSelection, { turns: settledT1 });
      assert.equal(t2Res.stamped, true);
      assert.equal(execCalls, 0);
      assert.equal(editor.children[0], bulletList);
      assert.equal(editor.children[1], orderedList);
      assert.equal(editor.children.filter((n) => n.getAttribute("data-wmc-kv-trailer") === "1").length, 1);
      assert.match(editor.lastElementChild.textContent, /^\[WMC-KV t=2\b/);
    });
  }
}

class Sprint2e1bR2CompactionProofAndToastSuite {
  static {
    test("test_evaluateDomTurns_twoSignalAndToast", async () => {
      const F5 = "\x60".repeat(5);
      const storage = createMemoryChromeStorage();
      const turnsRef = { current: [] }, ledgerRef = { current: null }, syncCalls = [];
      const mockBridge = {
        async sessionSync(payload) { syncCalls.push(payload); return { ok: true }; },
        async reconcileSprint() { return { ok: true, data: { verified_files: [], missing_files: ["gemx/Example.js"], pending_parts: [] } }; },
        async sprintLedger() { return { ok: true, data: {} }; },
      };

      const ctrl = makeActiveSprintController(turnsRef, ledgerRef);
      ctrl.bridge = mockBridge;
      const guard = new CompactionGuardController({
        doc: { createElement: (t) => makeToastTestNode(t) }, bridge: mockBridge, storage,
        getPathScope: () => "/app/chat_2e1b_r2",
      });
      guard.bindSprintController(ctrl);
      guard.mountUi(makeToastTestNode("div"), makeToastTestNode("div"));

      const t1 = guard.stampOutboundText("[HIGH]\nTurn 1 seed", { turnIndex: 1 });
      turnsRef.current.push({ turnNumber: 1, promptText: t1.promptText, proseOnlyText: "Seed ok.", rawVisibleText: "Seed ok.", isStreaming: false });

      const t2 = guard.stampOutboundText("[HIGH]\nRepair inside fence", { turnIndex: 2, turns: turnsRef.current });
      const ack2 = buildValidAckFromPrompt(t2.promptText, guard);
      turnsRef.current.push({
        turnNumber: 2, promptText: t2.promptText, proseOnlyText: "",
        rawVisibleText: `${F5}text\n[FILE:gemx/Example.js]\nexport const k = 1;\n[/FILE:gemx/Example.js]\n${ack2}\n${F5}`,
        captureBlocks: [{ blockId: "b-t2" }], isStreaming: false,
      });
      const sum2 = guard.evaluateDomTurns(turnsRef.current, ctrl);
      assert.equal(sum2.compacted, false);
      assert.equal(sum2.verifiedTurn, 2);

      const t3 = guard.stampOutboundText("[HIGH]\nTurn 3", { turnIndex: 3, turns: turnsRef.current });
      turnsRef.current.push({
        turnNumber: 3, promptText: t3.promptText, proseOnlyText: "Applied fix without ack.",
        rawVisibleText: `Applied fix without ack.\n${F5}js\nconst tpl = "[KV-ACK: \${body}]";\n${F5}`,
        captureBlocks: [{ blockId: "b-t3" }], isStreaming: false,
      });
      const sum3 = guard.evaluateDomTurns(turnsRef.current, ctrl);
      const led3 = KvCacheLedger.computeLedger(turnsRef.current, [], new Map(), sum3);
      const badgeEl = { className: "", textContent: "" };
      guard.applyDualKvBadge(badgeEl, led3);
      assert.equal(sum3.compacted, false);
      assert.equal(sum3.proofMissingAtTurn, 3);
      assert.equal(sum3.kvVerifiedState, "UNVERIFIED");
      assert.equal(led3.compactedDetected, false);
      assert.equal(ctrl.state.status, SprintController.STATUS.RUNNING);
      assert.equal(guard.els.banner.classList.contains("visible"), false);
      assert.match(badgeEl.className, /kv-amber/);
      assert.match(badgeEl.textContent, /KV UNVERIFIED/);
      assert.equal(syncCalls.length, 0);

      const t4 = guard.stampOutboundText("[HIGH]\nTurn 4", { turnIndex: 4, turns: turnsRef.current });
      const ack4 = buildValidAckFromPrompt(t4.promptText, guard);
      turnsRef.current.push({
        turnNumber: 4, promptText: t4.promptText,
        proseOnlyText: `Turn 4 verified.\n${ack4}`, rawVisibleText: `Turn 4 verified.\n${ack4}`, isStreaming: false,
      });
      const sum4 = guard.evaluateDomTurns(turnsRef.current, ctrl);
      const led4 = KvCacheLedger.computeLedger(turnsRef.current, [], new Map(), sum4);
      guard.applyDualKvBadge(badgeEl, led4);
      assert.equal(sum4.compacted, false);
      assert.equal(sum4.verifiedTurn, 4);
      assert.equal(sum4.kvVerifiedState, "VERIFIED");
      assert.match(badgeEl.className, /kv-ok/);
      assert.match(badgeEl.textContent, /KV OK T4/);

      const t5 = guard.stampOutboundText("[HIGH]\nTurn 5", { turnIndex: 5, turns: turnsRef.current });
      turnsRef.current.push({
        turnNumber: 5, promptText: t5.promptText,
        proseOnlyText: "COMPACTED\n[KV-ACK: COMPACTED]", rawVisibleText: "COMPACTED\n[KV-ACK: COMPACTED]", isStreaming: false,
      });
      const sum5 = guard.evaluateDomTurns(turnsRef.current, ctrl);
      assert.equal(sum5.compacted, true);
      assert.equal(sum5.compactedAtTurn, 5);
      assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_COMPACTED);
      assert.equal(guard.els.banner.classList.contains("visible"), true);
      assert.equal(syncCalls.at(-1)?.compacted, true);

      guard.els.dismissBtn.click();
      assert.equal(guard.els.banner.classList.contains("visible"), false);

      ctrl.state.status = SprintController.STATUS.RUNNING;
      const t6 = guard.stampOutboundText("[HIGH]\nTurn 6", { turnIndex: 6, turns: turnsRef.current });
      turnsRef.current.push({
        turnNumber: 6, promptText: t6.promptText,
        proseOnlyText: "Reply.\n[KV-ACK: T1#6=000000]", rawVisibleText: "Reply.\n[KV-ACK: T1#6=000000]", isStreaming: false,
      });
      const sum6 = guard.evaluateDomTurns(turnsRef.current, ctrl);
      assert.equal(sum6.compacted, true);
      assert.equal(guard.els.banner.classList.contains("visible"), true);
    });
  }
}

class KvBootstrapPhantomPruneAndMessengerDrySuite {
  static {
    test("(i) Bootstrap hotfix: prunes un-submitted phantom pads, cleans promoted /app scope, skips unpadded manual chats, and DRY-stamps new-tab attach/handoff", async () => {
      const storage = createMemoryChromeStorage();
      let activeScope = "/u/1/app";
      const guard = new CompactionGuardController({
        doc: { createElement: (t) => makeToastTestNode(t) }, storage,
        getPathScope: () => activeScope,
      });

      guard.stampOutboundText("[HIGH]\nUn-submitted root draft", { turnIndex: 1 });
      assert.equal(guard._ledgersByScope.has("/u/1/app"), true);
      activeScope = "/u/1/app/chat_promoted_1";
      guard.syncPathScope();
      assert.equal(guard._ledgersByScope.has("/u/1/app"), false);

      const unpaddedTurns = [{
        turnNumber: 1, promptText: "Manual Turn 1 without pad",
        proseOnlyText: "Assistant reply.", rawVisibleText: "Assistant reply.", isStreaming: false,
      }];
      assert.equal(guard.evaluateDomTurns(unpaddedTurns).compacted, false);

      const editorMock = { innerText: "[HIGH]\nFollow-up in manual chat", textContent: "[HIGH]\nFollow-up in manual chat" };
      const domRes = guard.stampComposerDomSync(
        { querySelector: (sel) => (sel === ".ql-editor" ? editorMock : null) },
        { turns: unpaddedTurns, stripGearTag: true }
      );
      assert.equal(domRes.stamped, false);
      assert.equal(domRes.promptText, "Follow-up in manual chat");

      const sentPayloads = [];
      const wrapped = guard.wrapRuntimeMessenger((m) => { sentPayloads.push(m); return { ok: true }; });
      wrapped({ type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, shouldSend: false, prompt: "Stage only" });
      assert.equal(sentPayloads[0].prompt, "Stage only");

      wrapped({
        type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW, target: "new", shouldSend: false,
        prompt: "[HIGH]\nFresh seeded tab", seedSprintState: { handoffPrompt: "[HIGH]\nFresh seeded tab" },
      });
      assert.match(sentPayloads[1].prompt, /\[WMC-KV-PAD\b/);
      assert.equal(sentPayloads[1].seedSprintState.handoffPrompt, sentPayloads[1].prompt);
      assert.equal(sentPayloads[1].seedSprintState.seedPrompt, sentPayloads[1].prompt);
    });
  }
}

class KvComposerListPreservationSuite {
  static {
    test("(j) stampComposerDomSync preserves Quill list DOM nodes when appending WMC-KV trailers", () => {
      const guard = new CompactionGuardController({
        doc: { createElement: (t) => makeToastTestNode(t) },
        storage: createMemoryChromeStorage(),
        getPathScope: () => "/app/chat_list_guard",
      });
      const mkText = (v) => ({ nodeType: 3, nodeValue: v, textContent: v });
      const mkEl = (tag, attrs = {}, kids = []) => {
        const el = {
          nodeType: 1, tagName: tag.toUpperCase(), className: attrs.class || "", childNodes: kids,
          get children() { return this.childNodes.filter((c) => c.nodeType === 1); },
          get firstElementChild() { return this.children[0] || null; },
          get lastElementChild() { return this.children[this.children.length - 1] || null; },
          get textContent() { return this.childNodes.map((c) => c.textContent).join(""); },
          set textContent(v) { this.childNodes = [mkText(v)]; },
          getAttribute: (k) => attrs[k] ?? null,
          appendChild(c) { c.parentNode = this; this.childNodes.push(c); return c; },
          removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) this.childNodes.splice(i, 1); return c; },
          dispatchEvent: () => true,
        };
        for (const k of kids) k.parentNode = el;
        return el;
      };
      const listEl = mkEl("ol", {}, [
        mkEl("li", { "data-list": "ordered" }, [mkText("First item")]),
        mkEl("li", { "data-list": "ordered" }, [mkText("Second item")]),
      ]);
      const editor = mkEl("div", { class: "ql-editor" }, [mkEl("p", {}, [mkText("Intro:")]), listEl]);
      const doc = { querySelector: (s) => (s.includes("ql-editor") ? editor : null), createElement: (t) => mkEl(t, {}, []) };
      const res = guard.stampComposerDomSync(doc, { turnIndex: 1 });
      assert.equal(res.stamped, true);
      assert.match(res.promptText, /1\. First item\n2\. Second item/);
      assert.equal(editor.children[1], listEl);
      assert.equal(listEl.children.length, 2);
      assert.match(editor.lastElementChild.textContent, /^\[WMC-KV t=1\b/);
    });
  }
}

test("(a) Previous-Turn Copy Attack Defeated: copying Turn N-1 KV-ACK into Turn N halts SprintController under PAUSED_COMPACTED", () => {
  const turnsRef = { current: [] }, ledgerRef = { current: null };
  const ctrl = makeActiveSprintController(turnsRef, ledgerRef);
  const guard = new CompactionGuardController({ storage: createMemoryChromeStorage(), getPathScope: () => "/app/chat_copy_attack" });
  guard.bindSprintController(ctrl);

  const t1 = guard.stampOutboundText("[HIGH]\nSeed prompt", { turnIndex: 1 });
  turnsRef.current.push({ turnNumber: 1, promptText: t1.promptText, proseOnlyText: "Turn 1 settled cleanly.", rawVisibleText: "Turn 1 settled cleanly.", hasBottomActionBar: true, isStreaming: false });

  const t2 = guard.stampOutboundText("Step 2 prompt", { turnIndex: 2 });
  const ack2 = buildValidAckFromPrompt(t2.promptText, guard);
  turnsRef.current.push({ turnNumber: 2, promptText: t2.promptText, proseOnlyText: `Step 2 output.\n${ack2}`, rawVisibleText: `Step 2 output.\n${ack2}`, hasBottomActionBar: true, isStreaming: false });

  const sum2 = guard.evaluateDomTurns(turnsRef.current, ctrl);
  assert.equal(sum2.compacted, false);
  assert.equal(sum2.verifiedTurn, 2);
  assert.equal(ctrl.state.status, SprintController.STATUS.RUNNING);

  const t3 = guard.stampOutboundText("Step 3 prompt", { turnIndex: 3 });
  turnsRef.current.push({ turnNumber: 3, promptText: t3.promptText, proseOnlyText: `Step 3 output copying stale footer.\n${ack2}`, rawVisibleText: `Step 3 output copying stale footer.\n${ack2}`, hasBottomActionBar: true, isStreaming: false });

  const sum3 = guard.evaluateDomTurns(turnsRef.current, ctrl);
  assert.equal(sum3.compacted, true);
  assert.equal(sum3.compactedAtTurn, 3);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_COMPACTED);
  assert.match(ctrl.state.statusDetail, /T1#3/);
});

test("(b) Sub-400k Turn-1 Eviction Caught Immediately despite GREEN 320k DOM token count", () => {
  const turnsRef = { current: [] }, ledgerRef = { current: null };
  const ctrl = makeActiveSprintController(turnsRef, ledgerRef);
  const guard = new CompactionGuardController({ storage: createMemoryChromeStorage(), getPathScope: () => "/app/chat_320k_evict" });
  guard.bindSprintController(ctrl);

  const t1 = guard.stampOutboundText("[HIGH]\nLarge seed attachment turn", { turnIndex: 1 });
  turnsRef.current.push({
    turnNumber: 1, attachedChips: ["seed_pack.txt"], attachedChipHints: [{ name: "seed_pack.txt", approxBytes: 1100000 }],
    promptText: t1.promptText, promptGear: "HIGH", promptPreview: "Large seed attachment turn",
    visibleOutputTokens: 4000, proseOnlyText: "Seed analyzed.", rawVisibleText: "Seed analyzed.", hasBottomActionBar: true, isStreaming: false,
  });

  const t2 = guard.stampOutboundText("[HIGH]\nTurn 2 at ~320k tokens", { turnIndex: 2 });
  turnsRef.current.push({
    turnNumber: 2, attachedChips: [], promptText: t2.promptText, promptGear: "HIGH", promptPreview: "Turn 2 at ~320k tokens",
    visibleOutputTokens: 200, proseOnlyText: "COMPACTED\n[KV-ACK: COMPACTED]", rawVisibleText: "COMPACTED\n[KV-ACK: COMPACTED]", hasBottomActionBar: true, isStreaming: false,
  });

  const summary = guard.evaluateDomTurns(turnsRef.current, ctrl);
  const kvLedger = KvCacheLedger.computeLedger(turnsRef.current, [], new Map(), summary);
  ledgerRef.current = kvLedger;

  assert.ok(kvLedger.effectiveContextTokens > 300000 && kvLedger.effectiveContextTokens < 400000);
  assert.equal(summary.compacted, true);
  assert.equal(kvLedger.compactedDetected, true);
  assert.equal(kvLedger.band, "RED");
  assert.equal(kvLedger.kvVerifiedState, "COMPACTED");
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_COMPACTED);

  const mockBandEl = { className: "", textContent: "" };
  guard.applyDualKvBadge(mockBandEl, kvLedger);
  assert.match(mockBandEl.textContent, /COMPACTED @ T2/);
  assert.match(mockBandEl.className, /kv-compacted-flash/);
});

test("(c) Middle-Out Turn-7 Eviction and File-EOF Truncation halt SprintController and block auto-cards", () => {
  const turnsRef = { current: [] }, ledgerRef = { current: null };
  const ctrl = makeActiveSprintController(turnsRef, ledgerRef);
  const guard = new CompactionGuardController({ storage: createMemoryChromeStorage(), getPathScope: () => "/app/chat_mid_eof" });
  guard.bindSprintController(ctrl);

  const filePadLine = guard.syncPathScope().generateFileEofPad("F1", "hcip_pack.txt", 8);
  const t1 = guard.stampOutboundText("[HIGH]\nTurn 1", {
    turnIndex: 1, fileSpecs: [{ name: "hcip_pack.txt", content: `Header\n${filePadLine}\n` }],
  });
  turnsRef.current.push({ turnNumber: 1, attachedChips: ["hcip_pack.txt"], promptText: t1.promptText, proseOnlyText: "Turn 1 ok.", rawVisibleText: "Turn 1 ok.", hasBottomActionBar: true, isStreaming: false });

  for (let t = 2; t <= 13; t++) {
    const stamped = guard.stampOutboundText(`Turn ${t} prompt`, { turnIndex: t });
    const ack = buildValidAckFromPrompt(stamped.promptText, guard);
    turnsRef.current.push({ turnNumber: t, attachedChips: [], promptText: stamped.promptText, proseOnlyText: `Turn ${t} ok.\n${ack}`, rawVisibleText: `Turn ${t} ok.\n${ack}`, hasBottomActionBar: true, isStreaming: false });
  }
  assert.equal(guard.evaluateDomTurns(turnsRef.current, ctrl).compacted, false);

  const t14 = guard.stampOutboundText("Turn 14 prompt", { turnIndex: 14 });
  const exp14 = CompactionGuardController.extractExpectedChallengeFromPrompt(t14.promptText, guard.syncPathScope());
  const t1Chal = exp14.challenges.find((c) => c.kind === "TURN1_PAD");
  const midChal = exp14.challenges.find((c) => c.kind === "MID_TURN_PIN");
  assert.equal(midChal.key, "T7");

  const corruptedPairs = exp14.challenges.map((c) => `${c.key}=${c.key === "T7" ? "dead00" : c.expectedHex}`).join(" ");
  const turn14Obj = {
    turnNumber: 14, attachedChips: [], promptText: t14.promptText,
    proseOnlyText: `Turn 14 reply.\n[KV-ACK: ${corruptedPairs}]`, rawVisibleText: `Turn 14 reply.\n[KV-ACK: ${corruptedPairs}]`,
    hasBottomActionBar: true, isStreaming: false,
    captureBlocks: [{ blockId: "blk-attach", allTagsClosed: true, hasAttachBlock: true, isProbeBlock: true }],
  };
  turnsRef.current.push(turn14Obj);

  const midSummary = guard.evaluateDomTurns(turnsRef.current, ctrl);
  const kvLedger = KvCacheLedger.computeLedger(turnsRef.current, [], new Map(), midSummary);
  assert.equal(t1Chal.key, "T1#14");
  assert.equal(midSummary.compacted, true);
  assert.match(midSummary.evictedSummary, /Mid-Chat Turn #7 \(T7\)/);
  assert.equal(ctrl.state.status, SprintController.STATUS.PAUSED_COMPACTED);

  const attachCtrl = new AttachCardController({ sessionStore: null });
  const probeCtrl = new ProbeCardController({ sessionStore: null });
  const readCtrl = new ReadCardController({ sessionStore: null });
  const blk = turn14Obj.captureBlocks[0];
  assert.equal(attachCtrl.shouldAutoEvaluateBlock(turn14Obj, blk, true, true, kvLedger.compactedDetected, "send"), false);
  assert.equal(probeCtrl.shouldAutoEvaluateBlock(turn14Obj, blk, true, true, kvLedger.compactedDetected), false);
  assert.equal(readCtrl.shouldAutoEvaluateBlock(turn14Obj, blk, true, true, kvLedger.compactedDetected), false);

  const eofGuard = new CompactionGuardController({ storage: createMemoryChromeStorage(), getPathScope: () => "/app/chat_eof_only" });
  const f2Pad = eofGuard.syncPathScope().generateFileEofPad("F2", "bundle_eof.txt", 8);
  const e1 = eofGuard.stampOutboundText("Seed", { turnIndex: 1, fileSpecs: [{ name: "bundle_eof.txt", content: `Code\n${f2Pad}` }] });
  const e2 = eofGuard.stampOutboundText("Check EOF", { turnIndex: 2 });
  const expE2 = CompactionGuardController.extractExpectedChallengeFromPrompt(e2.promptText, eofGuard.syncPathScope());
  const badEofAck = expE2.challenges.map((c) => `${c.key}=${c.kind === "FILE_EOF_PAD" ? "000000" : c.expectedHex}`).join(" ");
  const eofSummary = eofGuard.evaluateDomTurns([
    { turnNumber: 1, promptText: e1.promptText, proseOnlyText: "Ok", hasBottomActionBar: true, isStreaming: false },
    { turnNumber: 2, promptText: e2.promptText, proseOnlyText: `Reply\n[KV-ACK: ${badEofAck}]`, hasBottomActionBar: true, isStreaming: false },
  ]);
  assert.equal(eofSummary.compacted, true);
  assert.match(eofSummary.evictedSummary, /File Pack EOF \(F2#1/);
});

test("(d) Two-Signal Red Rule: PROOF_MISSING and empty/aborted/error turns NEVER trigger red COMPACTED; PROOF_MISSING renders amber KV UNVERIFIED", () => {
  const turnsRef = { current: [] }, ledgerRef = { current: null };
  const ctrl = makeActiveSprintController(turnsRef, ledgerRef);
  const guard = new CompactionGuardController({ storage: createMemoryChromeStorage(), getPathScope: () => "/app/chat_two_signal" });
  guard.bindSprintController(ctrl);

  const t1 = guard.stampOutboundText("Turn 1", { turnIndex: 1 });
  const t2 = guard.stampOutboundText("Turn 2", { turnIndex: 2 });
  const t3 = guard.stampOutboundText("Turn 3", { turnIndex: 3 });
  const t4 = guard.stampOutboundText("Turn 4", { turnIndex: 4 });
  const t5 = guard.stampOutboundText("Turn 5", { turnIndex: 5 });

  turnsRef.current = [
    { turnNumber: 1, promptText: t1.promptText, proseOnlyText: "Ack 1", hasBottomActionBar: true, isStreaming: false },
    { turnNumber: 2, promptText: t2.promptText, proseOnlyText: "Model omitted footer.", hasBottomActionBar: true, isStreaming: false },
    { turnNumber: 3, promptText: t3.promptText, proseOnlyText: "", rawVisibleText: "", isStreaming: false },
    { turnNumber: 4, promptText: t4.promptText, proseOnlyText: "COMPACTED\n[KV-ACK: COMPACTED]", telemetry: { compacted: true }, aborted: true, isStreaming: false },
    { turnNumber: 5, promptText: t5.promptText, proseOnlyText: "[KV-ACK: T1#5=000000]", explicitError: "Something went wrong", isStreaming: false },
  ];

  const summary = guard.evaluateDomTurns(turnsRef.current, ctrl);
  assert.equal(summary.compacted, false);
  assert.equal(summary.proofMissingAtTurn, 2);
  assert.equal(turnsRef.current[1].kvVerification.status, "PROOF_MISSING");
  assert.equal(turnsRef.current[1].kvVerification.rawProofMissing, true);
  assert.equal(turnsRef.current[1].kvVerification.proofMissing, false);
  assert.equal(turnsRef.current[1].telemetry?.compacted, undefined);
  assert.equal(turnsRef.current[3].telemetry?.compacted, false);
  assert.equal(ctrl.state.status, SprintController.STATUS.RUNNING);

  const kvLedger = KvCacheLedger.computeLedger(turnsRef.current, [], new Map(), summary);
  const badgeEl = { className: "", textContent: "" };
  guard.applyDualKvBadge(badgeEl, kvLedger);
  assert.equal(kvLedger.compactedDetected, false);
  assert.match(badgeEl.className, /kv-amber/);
  assert.match(badgeEl.textContent, /KV UNVERIFIED/);
});

test("(e) Manual Quill Sends, Dual-Metric Badges, & Page Reload Rehydration preserve all pads and pins", () => {
  const sharedStorage = createMemoryChromeStorage();
  let currentPath = "/app";
  const guard = new CompactionGuardController({ storage: sharedStorage, getPathScope: () => currentPath });

  let dispatchedInputEvents = 0;
  const fakeEditor = {
    innerText: "[HIGH]\nManual R&D question", textContent: "[HIGH]\nManual R&D question",
    dispatchEvent() { dispatchedInputEvents++; },
  };
  const fakeDoc = { querySelector: (sel) => (sel.includes("ql-editor") ? fakeEditor : null) };

  const manual1 = guard.stampComposerDomSync(fakeDoc);
  assert.equal(manual1.stamped, true);
  assert.match(fakeEditor.innerText, /\[WMC-KV-PAD v1 chat=root_app:/);
  assert.match(fakeEditor.innerText, /\[WMC-KV t=1 pin=[0-9a-f]{6}\]/);
  assert.equal(dispatchedInputEvents, 1);

  currentPath = "/app/manual_chat_42";
  guard.syncPathScope(currentPath);

  fakeEditor.innerText = "Manual Turn 2 question";
  fakeEditor.textContent = "Manual Turn 2 question";
  const domTurns = [{ turnNumber: 1, promptText: manual1.promptText, proseOnlyText: "Turn 1 answer", hasBottomActionBar: true, isStreaming: false }];
  const manual2 = guard.stampComposerDomSync(fakeDoc, { turns: domTurns });
  assert.equal(manual2.stamped, true);
  assert.match(manual2.promptText, /\[WMC-KV t=2 pin=[0-9a-f]{6} \| Echo verbatim hex/);

  const ack2 = buildValidAckFromPrompt(manual2.promptText, guard);
  domTurns.push({ turnNumber: 2, promptText: manual2.promptText, proseOnlyText: `Turn 2 answer\n${ack2}`, hasBottomActionBar: true, isStreaming: false });

  const reloadedFromDomOnly = new CompactionGuardController({ storage: createMemoryChromeStorage(), getPathScope: () => "/app/manual_chat_42" });
  const relSummary = reloadedFromDomOnly.evaluateDomTurns(domTurns);
  assert.equal(relSummary.compacted, false);
  assert.equal(relSummary.verifiedTurn, 2);

  const verLedger = KvCacheLedger.computeLedger(domTurns, [], new Map(), relSummary);
  const badgeEl = { className: "", textContent: "" };
  reloadedFromDomOnly.applyDualKvBadge(badgeEl, verLedger);
  assert.match(badgeEl.textContent, /KV OK T2/);
  assert.match(badgeEl.className, /kv-ok/);

  const manual3 = reloadedFromDomOnly.stampOutboundText("Turn 3 after reload", { turns: domTurns });
  assert.match(manual3.promptText, /T1#3=\{hex\}/);

  const unverifiedTen = Array.from({ length: 10 }, (_, idx) => ({
    turnNumber: idx + 1, attachedChips: [], promptText: `Legacy prompt ${idx + 1}`,
    proseOnlyText: `Legacy reply ${idx + 1}`, visibleOutputTokens: 500, hasBottomActionBar: true, isStreaming: false,
  }));
  const riskSum = reloadedFromDomOnly.evaluateDomTurns(unverifiedTen);
  const riskLedger = KvCacheLedger.computeLedger(unverifiedTen, [], new Map(), riskSum);
  reloadedFromDomOnly.applyDualKvBadge(badgeEl, riskLedger);
  assert.match(badgeEl.textContent, /HIGH TURN RISK/);
  assert.match(badgeEl.className, /kv-amber/);
});

test("(f) 1-Click DOM Rescue harvests intact browser DOM Turns 1..t-1 while quarantining compacted Turn t and preserving pass-through microtask parity", async () => {
  const archivedPayloads = [], packedCalls = [], relayedMessages = [];
  const mockBridge = {
    async archiveChat(payload) { archivedPayloads.push(payload); return { ok: true, data: { shorthand: "@chat:rescued_abc123" } }; },
    async packFiles(req) { packedCalls.push(req); return { ok: true, data: { file_specs: [{ name: req.packName, content: "# METACLAW PACK\n" }] } }; },
  };
  const mockHarvester = {
    bridge: mockBridge,
    async harvestFullChat() {
      const fullDomTurns = [
        { turn_index: 1, user_markdown: "Turn 1 intact", response_markdown: "Reply 1 intact" },
        { turn_index: 2, user_markdown: "Turn 2 intact", response_markdown: "Reply 2 intact" },
        { turn_index: 3, user_markdown: "Turn 3 intact", response_markdown: "Reply 3 intact" },
        { turn_index: 4, user_markdown: "Turn 4 challenge", response_markdown: "COMPACTED\n[KV-ACK: COMPACTED]" },
      ];
      const res = await this.bridge.archiveChat({ chat_id: "rescued_abc123", title: "Sprint 6 Session", turns: fullDomTurns });
      return { ok: true, chatId: "rescued_abc123", shorthand: res.data.shorthand };
    },
  };
  const guard = new CompactionGuardController({
    bridge: mockBridge, harvester: mockHarvester, storage: createMemoryChromeStorage(), getPathScope: () => "/app/rescued_abc123",
  });
  const exactPromise = Promise.resolve({ ok: true, pageState: "IDLE" });
  const rawPassThrough = (msg) => (msg.type === "GEMX_CAPTURE_ISSUE_DIAGNOSTICS" ? exactPromise : (relayedMessages.push(msg), Promise.resolve({ ok: true, tabId: 99 })));
  const wrappedMessenger = guard.wrapRuntimeMessenger(rawPassThrough);
  assert.strictEqual(wrappedMessenger({ type: "GEMX_CAPTURE_ISSUE_DIAGNOSTICS" }), exactPromise);

  const t1 = guard.stampOutboundText("Turn 1", { turnIndex: 1 }), t4 = guard.stampOutboundText("Turn 4", { turnIndex: 4 });
  const liveTurns = [
    { turnNumber: 1, promptText: t1.promptText, proseOnlyText: "Reply 1", hasBottomActionBar: true, isStreaming: false },
    { turnNumber: 2, promptText: "Turn 2", proseOnlyText: "Reply 2", hasBottomActionBar: true, isStreaming: false },
    { turnNumber: 3, promptText: "Turn 3", proseOnlyText: "Reply 3", hasBottomActionBar: true, isStreaming: false },
    { turnNumber: 4, promptText: t4.promptText, proseOnlyText: "COMPACTED\n[KV-ACK: COMPACTED]", hasBottomActionBar: true, isStreaming: false },
  ];
  guard.evaluateDomTurns(liveTurns);

  const rescueRes = await guard.rescueUncompactedDomAndHandoff({ turns: liveTurns, runtimeMessenger: wrappedMessenger });
  assert.equal(rescueRes.ok, true);
  assert.equal(rescueRes.compactedAtTurn, 4);
  assert.equal(rescueRes.rescuedTurnCount, 3);
  assert.deepEqual(rescueRes.quarantinedTurns, [4]);
  assert.deepEqual(archivedPayloads[0].turns.map((t) => t.turn_index), [1, 2, 3]);
  assert.equal(packedCalls[0].packName.length, 16);
  assert.match(packedCalls[0].packName, /^rescue_[a-z0-9]{5}\.txt$/);
  assert.equal(rescueRes.fileSpecs[0].name, packedCalls[0].packName);
  assert.ok(packedCalls[0].files.includes("@chat:rescued_abc123") && packedCalls[0].files.includes("AGENTS.md"));
  assert.equal(relayedMessages[0].type, "GEMX_EXECUTE_ATTACH_WORKFLOW");
  assert.match(relayedMessages[0].prompt, /\[WMC-KV-PAD v1 chat=handoff:/);
  assert.ok(!relayedMessages[0].prompt.includes("\x60"));
  const scopeOnlyGuard = new CompactionGuardController({ bridge: mockBridge, storage: createMemoryChromeStorage(), getPathScope: () => "/app/rescued_abc123" });
  const otherGuard = new CompactionGuardController({ bridge: mockBridge, storage: createMemoryChromeStorage(), getPathScope: () => "/app/rescued_xyz789" });
  const scopeRes = await scopeOnlyGuard.rescueUncompactedDomAndHandoff({ turns: liveTurns, compactedAtTurn: 4 });
  const otherRes = await otherGuard.rescueUncompactedDomAndHandoff({ turns: liveTurns, compactedAtTurn: 2 });
  assert.equal(scopeRes.packName, packedCalls[0].packName);
  assert.notEqual(otherRes.packName, packedCalls[0].packName);
  assert.equal(otherRes.packName.length, 16);
});

test("test_turn24Gate_amberRedAndSoftLease", async () => {
  const storage = createMemoryChromeStorage();
  const guard = new CompactionGuardController({
    doc: { createElement: (t) => makeToastTestNode(t) },
    storage,
    getPathScope: () => "/app/chat_turn_gate_24",
  });

  const turns = [];
  const padSlots = new Map();
  const turnPins = new Map();

  const findExpectedEntries = (obj, depth = 0) => {
    if (!obj || typeof obj !== "object" || depth > 3) return null;
    if (!Array.isArray(obj)) {
      const entries = Object.entries(obj);
      if (
        entries.length > 0 &&
        entries.every(
          ([k, v]) =>
            /^(?:T1#\d+|T\d+|F\d+#\d+)$/i.test(k) &&
            typeof v === "string" &&
            /^[0-9a-f]{6}$/i.test(v)
        )
      ) {
        return entries;
      }
      for (const val of Object.values(obj)) {
        const sub = findExpectedEntries(val, depth + 1);
        if (sub) return sub;
      }
    }
    return null;
  };

  const buildAckForPrompt = (stamped, promptStr) => {
    if (typeof stamped?.expectedAck === "string" && stamped.expectedAck.includes("[KV-ACK:")) {
      return stamped.expectedAck;
    }
    const padMatch = promptStr.match(/\[WMC-KV-PAD\b[^\]:]*:\s*([^\]]+)\]/i);
    if (padMatch) {
      for (const tok of padMatch[1].trim().split(/\s+/)) {
        const eq = tok.indexOf("=");
        if (eq > 0) {
          const slotKey = tok.slice(0, eq).trim();
          const hexVal = tok.slice(eq + 1).trim();
          padSlots.set(slotKey, hexVal);
          padSlots.set(String(Number(slotKey)), hexVal);
        }
      }
    }
    const kvMatches = Array.from(promptStr.matchAll(/\[WMC-KV\b([^\]]*)\]/gi));
    const kvBody = kvMatches.length > 0 ? kvMatches[kvMatches.length - 1][1] : "";
    const tM = kvBody.match(/\bt=(\d+)\b/i);
    const pinM = kvBody.match(/\bpin=([0-9a-f]{6})\b/i);
    if (tM && pinM) turnPins.set(String(Number(tM[1])), pinM[1]);

    const directEntries = findExpectedEntries(stamped);
    if (directEntries) {
      return `[KV-ACK: ${directEntries.map(([k, v]) => `${k}=${v}`).join(" ")}]`;
    }

    const pairs = [];
    const seen = new Set();
    for (const m of kvBody.matchAll(/\b(T1#(\d+)|T(\d+))\b/gi)) {
      const key = m[1].toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (m[2] !== undefined) {
        const hex = padSlots.get(m[2]) || padSlots.get(String(Number(m[2])));
        if (hex) pairs.push(`${key}=${hex}`);
      } else if (m[3] !== undefined) {
        const hex = turnPins.get(String(Number(m[3])));
        if (hex) pairs.push(`${key}=${hex}`);
      }
    }
    return pairs.length > 0 ? `[KV-ACK: ${pairs.join(" ")}]` : "";
  };

  const appendVerifiedTurnsUpTo = (targetTurn) => {
    for (let n = turns.length + 1; n <= targetTurn; n++) {
      const stamped = guard.stampOutboundText(`[HIGH]\nTurn ${n} ${"x".repeat(8400)}`, {
        turnIndex: n,
        turns,
      });
      const promptText =
        typeof stamped === "string"
          ? stamped
          : stamped.text || stamped.stampedText || stamped.promptText || stamped.prompt || "";
      let ack = buildAckForPrompt(stamped, promptText);
      if (!ack && n === 1 && padSlots.has("1")) {
        ack = `[KV-ACK: T1#1=${padSlots.get("1")}]`;
      }
      turns.push({
        turnNumber: n,
        promptText,
        attachedChips: [],
        thinking: { thoughtTokens: 400 },
        visibleOutputTokens: 1800,
        proseOnlyText: `Turn ${n} output.\n${ack}`,
        rawVisibleText: `Turn ${n} output.\n${ack}`,
        hasBottomActionBar: true,
        isStreaming: false,
      });
    }
  };

  const badgeEl = { className: "", textContent: "" };
  appendVerifiedTurnsUpTo(19);
  const sum19 = guard.evaluateDomTurns(turns);
  const led19 = KvCacheLedger.computeLedger(turns, [], new Map(), sum19);
  guard.applyDualKvBadge(badgeEl, led19);
  assert.equal(sum19.turnBand, "GREEN");
  assert.equal(led19.band, "GREEN");
  assert.match(badgeEl.className, /GREEN kv-ok/);
  assert.match(badgeEl.textContent, /KV OK T19/);

  appendVerifiedTurnsUpTo(20);
  const sum20 = guard.evaluateDomTurns(turns);
  const led20 = KvCacheLedger.computeLedger(turns, [], new Map(), sum20);
  guard.applyDualKvBadge(badgeEl, led20);
  assert.equal(sum20.compacted, false);
  assert.equal(sum20.turnBand, "YELLOW");
  assert.equal(sum20.turnAmberGateReached, true);
  assert.equal(led20.band, "YELLOW");
  assert.equal(badgeEl.className, "gemx-band YELLOW kv-amber");
  assert.match(badgeEl.textContent, /KV OK T20 · TURN 20 AMBER/);

  appendVerifiedTurnsUpTo(23);
  const sum23 = guard.evaluateDomTurns(turns);
  const led23 = KvCacheLedger.computeLedger(turns, [], new Map(), sum23);
  guard.applyDualKvBadge(badgeEl, led23);
  assert.equal(led23.band, "YELLOW");
  assert.equal(badgeEl.className, "gemx-band YELLOW kv-amber");
  assert.match(badgeEl.textContent, /KV OK T23 · TURN 23 AMBER/);

  appendVerifiedTurnsUpTo(24);
  const sum24 = guard.evaluateDomTurns(turns);
  const led24 = KvCacheLedger.computeLedger(turns, [], new Map(), sum24);
  guard.applyDualKvBadge(badgeEl, led24);
  assert.ok(led24.effectiveContextTokens > 90000 && led24.effectiveContextTokens < 120000);
  assert.equal(sum24.compacted, false);
  assert.equal(sum24.turnBand, "RED");
  assert.equal(sum24.turnRedGateReached, true);
  assert.equal(led24.band, "RED");
  assert.equal(badgeEl.className, "gemx-band RED kv-turn-red");
  assert.match(badgeEl.textContent, /T24\/24 TURN LIMIT · KV OK T24/);

  const packCalls = [];
  const handoffMessages = [];
  const mockBridge = {
    async getPrompts() { return { ok: true, data: { prompts: {} } }; },
    async sprintLedger() { return { ok: true, data: {} }; },
    async reconcileSprint() { return { ok: true, data: { has_ledger: false, verified_files: [], pending_parts: [] } }; },
    async packFiles(req) {
      packCalls.push(req);
      return { ok: true, data: { file_specs: [{ name: "turn24_handoff_pack.txt", content: "# METACLAW PACK\n" }] } };
    },
  };

  const yoloCtrl = new SprintController({
    bridge: mockBridge, sessionStore: null, chromeStorage: null,
    getPathScope: () => "/app/chat_turn_gate_24",
    getTurns: () => turns, getLedger: () => led24,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF) {
        handoffMessages.push(msg);
        return { ok: true, sent: true, tabId: 924 };
      }
      return { ok: true };
    },
    sleepFn: async () => {},
  });
  guard.bindSprintController(yoloCtrl);

  await yoloCtrl.startSprintFromManifest({
    sprint_id: "sprint-turn24-handoff", title: "Turn 24 Proactive Handoff Test",
    target_projects: ["chatx"], autonomy_mode: "yolo",
    batches: [{ id: "B2", title: "Remaining Batch After Turn 24", gear: "HIGH", expected_files: ["chatx/lib/javascript/mxy/chatx/NextMod.js"], run_tests: true, prompt: "Implement NextMod.js" }],
  });
  if (yoloCtrl._turnGateHandoffPromise) await yoloCtrl._turnGateHandoffPromise;

  assert.equal(packCalls.length, 1);
  assert.equal(handoffMessages.length, 1);
  assert.equal(yoloCtrl.state.status, SprintController.STATUS.HANDOFF_DONE);
  assert.equal(yoloCtrl.state.handoffTabId, 924);
  assert.match(handoffMessages[0].prompt, /\[WMC-KV-PAD v1 chat=handoff:/);

  let manualLeasedSends = 0;
  let manualLedger = led24;
  const manualCtrl = new SprintController({
    bridge: mockBridge, sessionStore: null, chromeStorage: null,
    getPathScope: () => "/app/chat_turn_gate_24_manual",
    getTurns: () => turns, getLedger: () => manualLedger,
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
        manualLeasedSends += 1;
        manualCtrl.pauseSprint("Inspect leased Turn-24 send");
        return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED };
      }
      return { ok: true };
    },
    sleepFn: async () => {},
  });
  await manualCtrl.startSprintFromManifest(
    {
      sprint_id: "sprint-turn24-manual", title: "Turn 24 Manual Gate Test",
      target_projects: ["chatx"], autonomy_mode: "manual",
      batches: [{ id: "B2", title: "Manual Remaining Batch", gear: "HIGH", expected_files: ["chatx/lib/javascript/mxy/chatx/ManualMod.js"], run_tests: true, prompt: "Implement ManualMod.js" }],
    },
    { autonomyMode: "manual" }
  );
  assert.equal(manualCtrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
  assert.match(manualCtrl.state.statusDetail, /Turn #24 reached RED turn gate/);

  const leaseAllowed = await manualCtrl.proceedOneMoreTurnHere();
  assert.equal(leaseAllowed, true);
  assert.equal(manualLeasedSends, 1);
  assert.equal(manualCtrl.state.singleTurnContextLease, false);

  manualLedger = { ...led24, effectiveContextTokens: 785000 };
  const wallBlocked = await manualCtrl.proceedOneMoreTurnHere();
  assert.equal(wallBlocked, false);
  assert.equal(manualCtrl.state.status, SprintController.STATUS.PAUSED_CONTEXT_GATE);
});

test("test_applyDualKvBadge_pausedCompactBand", async () => {
  const storage = createMemoryChromeStorage();
  const unhydratedGuard = new CompactionGuardController({
    storage: createMemoryChromeStorage(), getPathScope: () => "/app/cold_reload_chat",
  });
  const coldRes = unhydratedGuard.stampOutboundText("[HIGH]\nRace before DOM mount", { turns: [] });
  assert.equal(coldRes.stamped, false);
  assert.equal(coldRes.reloadGuard, true);

  const guard = new CompactionGuardController({
    doc: { createElement: (t) => makeToastTestNode(t) }, storage,
    getPathScope: () => "/app/scroll_self_heal_chat",
  });
  const t1 = guard.stampOutboundText("[HIGH]\nSeed Turn 1", { turnIndex: 1 });
  const t2 = guard.stampOutboundText("[HIGH]\nTurn 2", { turnIndex: 2 });
  const ack2 = buildValidAckFromPrompt(t2.promptText, guard);
  const collapsedDom = [
    { turnNumber: 1, promptText: "[HIGH]\nSeed Turn 1 (collapsed in DOM)", proseOnlyText: "Ok", isStreaming: false },
    { turnNumber: 2, promptText: t2.promptText, proseOnlyText: `Verified.\n${ack2}`, isStreaming: false },
  ];
  const healedSum = guard.evaluateDomTurns(collapsedDom);
  assert.equal(healedSum.compacted, false);
  assert.equal(healedSum.verifiedTurn, 2);
  assert.ok(guard.syncPathScope().turn1Pad, "T1#2 cryptographic match must preserve/self-heal turn1Pad");

  const t12 = guard.stampOutboundText("[HIGH]\nTurn 12", { turnIndex: 12 });
  const ack12 = buildValidAckFromPrompt(t12.promptText, guard);
  guard.evaluateDomTurns([{ turnNumber: 1, promptText: t12.promptText, proseOnlyText: `T12 ok.\n${ack12}`, isStreaming: false }]);

  const reloaded = new CompactionGuardController({ storage, getPathScope: () => "/app/scroll_self_heal_chat" });
  reloaded.evaluateDomTurns([]);
  const nextAfterEmptyReload = reloaded.stampOutboundText("[HIGH]\nNext after reload", { turns: [] });
  assert.equal(nextAfterEmptyReload.stamped, true);
  assert.equal(nextAfterEmptyReload.turnIndex, 13);
  assert.match(nextAfterEmptyReload.promptText, /\[WMC-KV t=13\b/);

  const ledger = reloaded.syncPathScope();
  ledger.outboundChallengesByTurn.set(14, {
    turnIndex: 14, pin: "ffffff", armed: true,
    challenges: [{ key: "T1#14", expectedHex: "000000", kind: "TURN1_PAD" }],
  });
  const domPrompt14 = "Question\n\n[WMC-KV t=14 pin=123456 | Echo verbatim hex from context as [KV-ACK: T1#14={hex}]]";
  const extracted14 = CompactionGuardController.extractExpectedChallengeFromPrompt(domPrompt14, ledger);
  assert.equal(extracted14.pin, "123456");
  assert.equal(extracted14.challenges[0].expectedHex, ledger.turn1Pad.slots[14]);

  await reloaded.toggleKvGuardEnabled();
  assert.equal(reloaded.isKvGuardEnabled(), false);
  const pausedStamp = reloaded.stampOutboundText("[HIGH]\nWhile paused", { turnIndex: 15 });
  assert.equal(pausedStamp.stamped, false);
  assert.equal(pausedStamp.paused, true);

  const badgeEl = { className: "", textContent: "" };
  for (const [band, tok, turnCount, expText] of [
    ["GREEN", 50000, 14, `${GemxConfig.formatCompactTokens(50000)} tok`],
    ["YELLOW", 142300, 20, "142.3k tok"],
    ["RED", 820000, 25, null],
  ]) {
    reloaded.applyDualKvBadge(badgeEl, { band, effectiveContextTokens: tok, ceilingPct: 10, turnCount });
    assert.equal(badgeEl.className, `gemx-band ${band}`);
    if (expText) assert.equal(badgeEl.textContent, expText);
    assert.equal(badgeEl.textContent.includes("KV PAUSED"), false);
  }
});

test("test_flow_fpadRewriteAndIgnoreResume", async () => {
  const storage = createMemoryChromeStorage();
  const turnsRef = { current: [] };
  const ledgerRef = { current: null };
  const sprintCtrl = makeActiveSprintController(turnsRef, ledgerRef);
  let resumed = 0;
  sprintCtrl.resumeSprint = async () => {
    resumed += 1;
    sprintCtrl.state.status = SprintController.STATUS.RUNNING;
  };
  const guard = new CompactionGuardController({
    doc: { createElement: (t) => makeToastTestNode(t) }, storage, getPathScope: () => "/app/chat_sprint6",
  });
  guard.bindSprintController(sprintCtrl);
  guard.mountUi(makeToastTestNode("div"), makeToastTestNode("div"));

  assert.equal(guard.nextFilePadId(), "F1");
  const spec1 = { name: "mvip.txt", content: "# M\n[WMC-FILE-PAD id=F1 file=mvip.txt: 1=112233]\n", file_pad: { file_id: "F1", file_name: "mvip.txt", slots: { 1: "112233" } } };
  const spec2 = { name: "probe.txt", content: "# P\n[WMC-FILE-PAD id=F1 file=probe.txt: 1=445566]\n", file_pad: { file_id: "F1", file_name: "probe.txt", slots: { 1: "445566" } } };
  assert.equal(guard.ingestFileSpecs([spec1]), 1);
  assert.equal(guard.nextFilePadId(), "F2");
  const wrapped = guard.wrapRuntimeMessenger(async (m) => ({ ok: true, msg: m }));
  await wrapped({ type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, prompt: "[HIGH]\nProbe", fileSpecs: [spec2], shouldSend: true });
  assert.equal(spec2.file_pad.file_id, "F2");
  assert.ok(spec2.content.includes("[WMC-FILE-PAD id=F2 file=probe.txt: 1=445566]"));
  assert.equal(guard.nextFilePadId(), "F3");

  const legGuard = new CompactionGuardController({ storage: createMemoryChromeStorage(), getPathScope: () => "/app/chat_dup_leg" });
  const l1 = legGuard.stampOutboundText("[HIGH]\nSeed", { turnIndex: 1 });
  const lt1 = { turnNumber: 1, promptText: l1.promptText, attachedTexts: ["[WMC-FILE-PAD id=F1 file=a.txt: 1=aa11bb]"], proseOnlyText: "ok", isStreaming: false };
  const lt2 = { turnNumber: 2, promptText: "[HIGH]\nProbe", attachedTexts: ["[WMC-FILE-PAD id=F1 file=b.txt: 1=cc22dd]"], proseOnlyText: "ok", isStreaming: false };
  legGuard.evaluateDomTurns([lt1, lt2]);
  const l3 = legGuard.stampOutboundText("[HIGH]\nGo", { turnIndex: 3, turns: [lt1, lt2] });
  const t1Hex = legGuard.syncPathScope().turn1Pad.slots[3];
  assert.equal(legGuard.evaluateDomTurns([lt1, lt2, { turnNumber: 3, promptText: l3.promptText, proseOnlyText: `[KV-ACK: T1#3=${t1Hex} F1#1=cc22dd]`, isStreaming: false }]).compacted, false);
  assert.equal(legGuard.evaluateDomTurns([lt1, lt2, { turnNumber: 3, promptText: l3.promptText, proseOnlyText: `[KV-ACK: T1#3=${t1Hex} F1#1=deadbe]`, isStreaming: false }]).compacted, true);

  const s1 = guard.stampOutboundText("[HIGH]\nSeed", { turnIndex: 1 });
  const s2 = guard.stampOutboundText("[HIGH]\nT2", { turnIndex: 2 });
  turnsRef.current = [
    { turnNumber: 1, promptText: s1.promptText, proseOnlyText: "ok", isStreaming: false },
    { turnNumber: 2, promptText: s2.promptText, proseOnlyText: "[KV-ACK: COMPACTED]", isStreaming: false },
  ];
  assert.equal(guard.evaluateDomTurns(turnsRef.current, sprintCtrl).compacted, true);
  assert.equal(sprintCtrl.state.status, SprintController.STATUS.PAUSED_COMPACTED);
  guard.els.ignoreBtn.click();
  assert.equal(resumed, 1);
  assert.equal(sprintCtrl.state.compactionHalt, null);
  assert.equal(guard.els.banner.classList.contains("visible"), false);
  assert.equal(guard.evaluateDomTurns(turnsRef.current, sprintCtrl).compacted, false);
  const s3 = guard.stampOutboundText("[HIGH]\nT3", { turnIndex: 3, turns: turnsRef.current });
  turnsRef.current.push({ turnNumber: 3, promptText: s3.promptText, proseOnlyText: "[KV-ACK: COMPACTED]", isStreaming: false });
  assert.equal(guard.evaluateDomTurns(turnsRef.current, sprintCtrl).compacted, true);
  assert.equal(sprintCtrl.state.status, SprintController.STATUS.PAUSED_COMPACTED);
});
