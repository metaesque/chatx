import test from "node:test";
import assert from "node:assert/strict";
import { KvGuardAutoArm } from "../../../../lib/javascript/mxy/chatx/KvGuardAutoArm.js";
import { KvGuardStorageAndUiHelper } from "../../../../lib/javascript/mxy/chatx/KvGuardStorageAndUiHelper.js";

function makeAsyncChromeStorage(initial = {}) {
  const store = JSON.parse(JSON.stringify(initial));
  return {
    raw: store,
    async get(keys) {
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
      }
      return out;
    },
    async set(patch) {
      Object.assign(store, JSON.parse(JSON.stringify(patch)));
    },
  };
}

function makeMockElement(tag = "div", id = "") {
  const listeners = {};
  const classes = new Set();
  const attrs = {};
  return {
    tagName: tag.toUpperCase(),
    id,
    className: "",
    textContent: "",
    title: "",
    type: "",
    parentNode: null,
    children: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k] ?? null,
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    addEventListener(ev, fn) {
      (listeners[ev] = listeners[ev] || []).push(fn);
    },
    click() {
      for (const fn of listeners.click || []) fn();
    },
  };
}

test("test_mountUi_drawerHdrBarAndCompactBadge", async () => {
  const notices = [];
  const toggleEvents = [];
  const storage = makeAsyncChromeStorage({
    [KvGuardStorageAndUiHelper.STORAGE_KEY_KV_LEDGERS]: {
      "/app": { chatScope: "root_app", maxKnownTurn: 1 },
      "/u/1/app": { chatScope: "root_app", maxKnownTurn: 1 },
      "__root_app__": { chatScope: "root_app", maxKnownTurn: 1 },
      "/app/chat_a": {
        chatScope: "chat_a",
        maxKnownTurn: 6,
        turn1Pad: { chatId: "chat_a", anchorTurn: 1, slotCount: 40, slots: { 1: "aaaaaa" }, padLine: "[WMC-KV-PAD]" },
        turnPins: { 1: "111111", 5: "555555" },
      },
    },
  });

  const shadowRoot = makeMockElement("div", "shadow");
  const railEl = makeMockElement("div", "gxRail");
  const btnToc = makeMockElement("button", "gxBtnToc");
  railEl.appendChild(btnToc);

  const drawerHdrBar = makeMockElement("div", "gxDrawerHdrBar");
  const autoAttachWrap = makeMockElement("span", "gxKvAutoAttachWrap");
  const btnRefresh = makeMockElement("button", "gxBtnRefreshBridge");
  drawerHdrBar.appendChild(autoAttachWrap);
  drawerHdrBar.appendChild(btnRefresh);

  const toastHost = makeMockElement("div", "gxToastViewport");
  const idLookup = {
    gxRail: railEl,
    gxBtnToc: btnToc,
    gxDrawerHdrBar: drawerHdrBar,
    gxBtnRefreshBridge: btnRefresh,
  };
  shadowRoot.getElementById = (id) => idLookup[id] || null;

  const helper = new KvGuardStorageAndUiHelper({
    doc: { createElement: (t) => makeMockElement(t) },
    storage,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    onToggleChange: (val) => toggleEvents.push(val),
  });

  const cssText = KvGuardStorageAndUiHelper.getStyles();
  assert.match(cssText, /#gxBtnKvGuardToggle\.gx-kv-guard-on\s*\{[^}]*#6ee7b7/);
  assert.match(cssText, /#gxBtnKvGuardToggle\.gx-kv-guard-paused\s*\{[^}]*#fca5a5/);

  await helper.loadPersistedState();
  assert.equal(helper.isEnabled(), false, "KV Guard must default to PAUSED when unset in storage");
  assert.equal(helper.getScopeSnapshot("/app"), null);
  assert.equal(helper.getScopeSnapshot("/u/1/app"), null);
  assert.equal(helper.getScopeSnapshot("__root_app__"), null);
  assert.equal(helper.getScopeSnapshot("/app/chat_a")?.maxKnownTurn, 6);
  assert.deepEqual(
    Object.keys(storage.raw[KvGuardStorageAndUiHelper.STORAGE_KEY_KV_LEDGERS]),
    ["/app/chat_a"]
  );

  let rescueClicks = 0;
  let dismissClicks = 0;
  const els = helper.mountUi({
    shadowRoot,
    toastHost,
    railEl,
    railBeforeEl: btnToc,
    onRescue: () => { rescueClicks += 1; },
    onDismiss: () => { dismissClicks += 1; },
  });

  assert.equal(railEl.children.includes(els.toggleBtn), false, "Must mount in #gxDrawerHdrBar rather than #gxRail");
  assert.deepEqual(
    drawerHdrBar.children.map((c) => c.id),
    ["gxKvAutoAttachWrap", "gxBtnKvGuardToggle", "gxBtnRefreshBridge"]
  );
  assert.equal(els.toggleBtn.textContent, "Guard");
  assert.equal(els.toggleBtn.textContent.includes("PAUSED"), false);
  assert.equal(els.toggleBtn.classList.contains("gx-kv-guard-paused"), true);
  assert.equal(els.toggleBtn.classList.contains("gx-kv-guard-on"), false);
  assert.match(els.toggleBtn.title, /KV Guard paused:.*click to enable/i);
  assert.equal(els.toggleBtn.getAttribute("aria-pressed"), "false");

  const bandEl = makeMockElement("span", "gxBand");
  helper.renderBadgeAndBanner(bandEl, {
    band: "GREEN",
    effectiveContextTokens: 142300,
    ceilingPct: 14,
    compactedDetected: false,
    turnCount: 3,
  });
  assert.equal(bandEl.textContent, "⏸ 142.3k · KV PAUSED");
  assert.equal(bandEl.textContent.includes("%"), false);

  await helper.toggleEnabled();
  assert.equal(helper.isEnabled(), true);
  assert.equal(els.toggleBtn.textContent, "Guard");
  assert.equal(els.toggleBtn.classList.contains("gx-kv-guard-on"), true);
  assert.equal(els.toggleBtn.classList.contains("gx-kv-guard-paused"), false);
  assert.match(els.toggleBtn.title, /KV Guard active:.*click to pause/i);
  assert.equal(els.toggleBtn.getAttribute("aria-pressed"), "true");
  assert.equal(storage.raw[KvGuardStorageAndUiHelper.STORAGE_KEY_KV_GUARD_ENABLED].enabled, true);
  assert.deepEqual(toggleEvents, [true]);
  assert.equal(notices.length, 1);

  helper.renderBadgeAndBanner(bandEl, {
    band: "GREEN",
    effectiveContextTokens: 0,
    ceilingPct: 0,
    compactedDetected: false,
    turnCount: 0,
  });
  assert.equal(bandEl.textContent, "🟢 0 tok");

  helper.renderBadgeAndBanner(
    bandEl,
    {
      band: "GREEN",
      effectiveContextTokens: 142300,
      ceilingPct: 14,
      compactedDetected: false,
      turnCount: 4,
      kvVerifiedState: "VERIFIED",
      kvVerifiedTurn: 4,
    },
    { verifiedTurn: 4, kvVerifiedState: "VERIFIED" }
  );
  assert.equal(bandEl.textContent, "🟢 142.3k · KV OK T4");

  els.rescueBtn.click();
  els.dismissBtn.click();
  assert.equal(rescueClicks, 1);
  assert.equal(dismissClicks, 1);

  const reloadedOn = new KvGuardStorageAndUiHelper({ storage });
  await reloadedOn.loadPersistedState();
  assert.equal(reloadedOn.isEnabled(), true);

  await reloadedOn.toggleEnabled();
  const reloadedPaused = new KvGuardStorageAndUiHelper({ storage });
  await reloadedPaused.loadPersistedState();
  assert.equal(reloadedPaused.isEnabled(), false);
});

test("test_saveScopeSnapshot_blocksRootAndMerges", async () => {
  const storage = makeAsyncChromeStorage({});
  const helper = new KvGuardStorageAndUiHelper({ storage });
  await helper.loadPersistedState();

  assert.equal(helper.saveScopeSnapshot("/app", { chatScope: "root", maxKnownTurn: 1 }), null);
  assert.equal(helper.saveScopeSnapshot("/u/2/app/", { chatScope: "root", maxKnownTurn: 1 }), null);
  assert.equal(helper.saveScopeSnapshot("__root_app__", { chatScope: "root", maxKnownTurn: 1 }), null);
  assert.equal(KvGuardStorageAndUiHelper.STORAGE_KEY_KV_LEDGERS in storage.raw, false);

  helper.saveScopeSnapshot("/app/chat_a", {
    chatScope: "chat_a",
    maxKnownTurn: 6,
    turn1Pad: { chatId: "chat_a", anchorTurn: 1, slotCount: 40, slots: { 1: "aaaaaa" }, padLine: "[WMC-KV-PAD]" },
    turnPins: { 1: "111111", 5: "555555" },
  });
  helper.saveScopeSnapshot("/app/chat_a", {
    chatScope: "chat_a",
    maxKnownTurn: 4,
    turn1Pad: null,
    turnPins: { 7: "777777" },
  });

  const merged = helper.getScopeSnapshot("/app/chat_a");
  assert.equal(merged.maxKnownTurn, 6);
  assert.ok(merged.turn1Pad);
  assert.deepEqual(merged.turnPins, { 1: "111111", 5: "555555", 7: "777777" });

  helper.saveScopeSnapshot("/app/chat_a", {
    chatScope: "chat_a",
    turn1Pad: null,
    explicitTurn1Prune: true,
    turnPins: {},
  });
  assert.equal(helper.getScopeSnapshot("/app/chat_a").turn1Pad, null);
  assert.equal(helper.deleteScopeSnapshot("/app/chat_a"), true);
  assert.equal(helper.getScopeSnapshot("/app/chat_a"), null);
});

test("test_loadPersistedState_autoArm", async () => {
  const storage = makeAsyncChromeStorage({});
  const t0 = 1_700_000_100_000;
  await KvGuardAutoArm.armPendingTab(storage, {
    tabId: 52,
    chatScope: "/u/0/app",
    reason: "quick_seed",
    ttlMs: 60_000,
    nowMs: t0,
  });

  // Unrelated manual tab stays PAUSED by default
  const manual = new KvGuardStorageAndUiHelper({ storage, tabId: 91, chatScope: "/u/0/app/manual" });
  const manualOut = await manual.loadPersistedState(null, { nowMs: t0 + 1000 });
  assert.equal(manual.isEnabled(), false);
  assert.equal(manualOut.autoArmed, false);

  // Armed Quick-Seed tab consumes pending token and auto-enables KV Guard without mutating global default
  const toggleCalls = [];
  const seeded = new KvGuardStorageAndUiHelper({
    storage,
    tabId: 52,
    chatScope: "/u/0/app",
    onToggleChange: (val) => toggleCalls.push(val),
  });
  const seedOut = await seeded.loadPersistedState(null, { nowMs: t0 + 2000 });
  assert.equal(seeded.isEnabled(), true);
  assert.equal(seedOut.autoArmed, true);
  assert.equal(seeded.autoArmReason, "quick_seed");
  assert.deepEqual(toggleCalls, [true]);
  assert.equal(KvGuardStorageAndUiHelper.STORAGE_KEY_KV_GUARD_ENABLED in storage.raw, false);
  assert.deepEqual(storage.raw[KvGuardAutoArm.STORAGE_KEY_PENDING], {});

  // Subsequent unrelated manual tab still defaults to PAUSED
  const laterManual = new KvGuardStorageAndUiHelper({ storage, tabId: 92, chatScope: "/u/0/app/other" });
  await laterManual.loadPersistedState(null, { nowMs: t0 + 3000 });
  assert.equal(laterManual.isEnabled(), false);
});

test("test_mountUi_ignoreBtnAndWatermark", async () => {
  const storage = makeAsyncChromeStorage({});
  const helper = new KvGuardStorageAndUiHelper({
    doc: { createElement: (t) => makeMockElement(t) },
    storage,
    defaultEnabled: true,
  });
  const shadowRoot = makeMockElement("div", "shadow");
  const toastHost = makeMockElement("div", "gxToastViewport");
  shadowRoot.getElementById = () => null;

  let ignoreClicks = 0;
  const els = helper.mountUi({
    shadowRoot,
    toastHost,
    onIgnore: () => { ignoreClicks += 1; },
  });
  assert.ok(els.ignoreBtn, "Expected #gxBtnIgnoreCompacted button on compaction banner");
  assert.equal(els.ignoreBtn.id, "gxBtnIgnoreCompacted");
  assert.match(els.ignoreBtn.textContent, /Ignore & Resume Turn/);
  els.ignoreBtn.click();
  assert.equal(ignoreClicks, 1);

  helper.saveScopeSnapshot("/app/chat_ign", { chatScope: "chat_ign", maxKnownTurn: 4, ignoredCompactionTurn: 4 });
  helper.saveScopeSnapshot("/app/chat_ign", { chatScope: "chat_ign", maxKnownTurn: 5, ignoredCompactionTurn: 2 });
  assert.equal(helper.getScopeSnapshot("/app/chat_ign").ignoredCompactionTurn, 4);

  const reloaded = new KvGuardStorageAndUiHelper({ storage });
  await reloaded.loadPersistedState();
  assert.equal(reloaded.getScopeSnapshot("/app/chat_ign").ignoredCompactionTurn, 4);
});

test("test_rewriteAndRegisterFileSpec_dupF1", () => {
  const fakeLedger = {
    _maxFilePadNumber: 0,
    filePads: [],
    registerFilePad(spec) {
      const m = String(spec.fileId || "").match(/^F([1-9]\d*)$/i);
      const id = m ? `F${Number(m[1])}` : `F${this._maxFilePadNumber + 1}`;
      this._maxFilePadNumber = Math.max(this._maxFilePadNumber, Number(id.slice(1)));
      const existing = this.filePads.find((p) => p.fileId === id);
      if (existing) {
        existing.fileName = spec.fileName;
        existing.slots = { ...existing.slots, ...spec.slots };
        existing.padLine = spec.padLine || existing.padLine;
        return existing;
      }
      const entry = {
        fileId: id, originalFileId: spec.originalFileId || id, fileName: spec.fileName,
        slots: { ...spec.slots }, padLine: spec.padLine || "", legacyVariants: [],
      };
      this.filePads.push(entry);
      return entry;
    },
    rehydrateFromDomTurns(turns) {
      for (const tr of turns) {
        for (const att of tr.attachedTexts || []) {
          const m = att.match(/\[WMC-FILE-PAD\s+id=(F\d+)\s+file=([^\s:\]]+):\s*([0-9a-fA-F=\s]+)\]/i);
          if (m) {
            const slots = {};
            for (const pair of m[3].trim().split(/\s+/)) {
              const [k, v] = pair.split("=");
              if (k && v) slots[Number(k)] = v.toLowerCase();
            }
            this.registerFilePad({ fileId: m[1], fileName: m[2], slots, padLine: m[0] });
          }
        }
      }
      return { filePadCount: this.filePads.length };
    },
  };

  assert.equal(KvGuardStorageAndUiHelper.computeNextFilePadId(fakeLedger), "F1");
  const spec1 = {
    name: "mvip.txt",
    content: "# MVIP\n[WMC-FILE-PAD id=F1 file=mvip.txt: 1=111111 2=222222]\n",
    file_pad: { file_id: "F1", file_name: "mvip.txt", slots: { 1: "111111", 2: "222222" } },
  };
  const r1 = KvGuardStorageAndUiHelper.rewriteAndRegisterFileSpec(fakeLedger, spec1);
  assert.equal(r1.fileId, "F1");
  assert.equal(r1.rewritten, false);
  assert.equal(KvGuardStorageAndUiHelper.computeNextFilePadId(fakeLedger), "F2");

  // Same fileId + different fileName rewrites both spec.content and spec.file_pad to F2
  const spec2 = {
    name: "probe_t2.txt",
    content: "# PROBE\n[WMC-FILE-PAD id=F1 file=probe_t2.txt: 1=aaaaaa 2=bbbbbb]\n",
    file_pad: { file_id: "F1", file_name: "probe_t2.txt", slots: { 1: "aaaaaa", 2: "bbbbbb" } },
  };
  const r2 = KvGuardStorageAndUiHelper.rewriteAndRegisterFileSpec(fakeLedger, spec2);
  assert.equal(r2.fileId, "F2");
  assert.equal(r2.rewritten, true);
  assert.equal(spec2.file_pad.file_id, "F2");
  assert.ok(spec2.content.includes("[WMC-FILE-PAD id=F2 file=probe_t2.txt: 1=aaaaaa 2=bbbbbb]\n"));
  assert.equal(KvGuardStorageAndUiHelper.computeNextFilePadId(fakeLedger), "F3");

  // Re-ingesting the same spec2 stays idempotent without allocating F3
  const r2Again = KvGuardStorageAndUiHelper.rewriteAndRegisterFileSpec(fakeLedger, {
    name: "probe_t2.txt",
    content: "# PROBE\n[WMC-FILE-PAD id=F1 file=probe_t2.txt: 1=aaaaaa 2=bbbbbb]\n",
    file_pad: { file_id: "F1", file_name: "probe_t2.txt", slots: { 1: "aaaaaa", 2: "bbbbbb" } },
  });
  assert.equal(r2Again.fileId, "F2");
  assert.equal(fakeLedger.filePads.length, 2);

  // Legacy duplicate-F1 turns on DOM rehydrate retain primary + legacyVariants
  fakeLedger.filePads = [];
  fakeLedger._maxFilePadNumber = 0;
  KvGuardStorageAndUiHelper.rehydrateTurnsToleratingDupF1(fakeLedger, [
    { turnNumber: 1, attachedTexts: ["[WMC-FILE-PAD id=F1 file=first.txt: 1=123456]"] },
    { turnNumber: 2, attachedTexts: ["[WMC-FILE-PAD id=F1 file=second.txt: 1=abcdef]"] },
  ]);
  assert.equal(fakeLedger.filePads.length, 1);
  assert.equal(fakeLedger.filePads[0].fileName, "first.txt");
  assert.equal(fakeLedger.filePads[0].slots[1], "123456");
  assert.equal(fakeLedger.filePads[0].legacyVariants.length, 1);
  assert.equal(fakeLedger.filePads[0].legacyVariants[0].slots[1], "abcdef");
});
