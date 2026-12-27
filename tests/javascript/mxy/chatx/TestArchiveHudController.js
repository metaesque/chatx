import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArchiveHudController } from "../../../../lib/javascript/mxy/chatx/ArchiveHudController.js";
import { GeminiChatHarvester } from "../../../../lib/javascript/mxy/chatx/GeminiChatHarvester.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

class MiniRailEl {
  constructor(tag = "DIV") {
    this.tagName = tag.toUpperCase();
    this.id = "";
    this.className = "";
    this.textContent = "";
    this.title = "";
    this.disabled = false;
    this.parentNode = null;
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.classes = new Set();
    this.classList = {
      toggle: (cls, force) => {
        const next = force !== undefined ? Boolean(force) : !this.classes.has(cls);
        if (next) this.classes.add(cls);
        else this.classes.delete(cls);
        return next;
      },
      contains: (cls) => this.classes.has(cls),
    };
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child, ref) {
    child.parentNode = this;
    const idx = this.children.indexOf(ref);
    if (idx === -1) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }

  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }

  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }

  click() {
    for (const fn of this.listeners.click || []) fn({});
  }
}

test("test_mountRailControls_drawerToggleAndHarvest", async () => {
  const rail = new MiniRailEl("DIV");
  rail.id = "gxRail";
  const btnToc = new MiniRailEl("BUTTON");
  btnToc.id = "gxBtnToc";
  rail.appendChild(btnToc);

  const drawerHdrBar = new MiniRailEl("DIV");
  drawerHdrBar.id = "gxDrawerHdrBar";
  const autoAttachWrap = new MiniRailEl("SPAN");
  autoAttachWrap.id = "gxKvAutoAttachWrap";
  const btnRefreshBridge = new MiniRailEl("BUTTON");
  btnRefreshBridge.id = "gxBtnRefreshBridge";
  drawerHdrBar.appendChild(autoAttachWrap);
  drawerHdrBar.appendChild(btnRefreshBridge);

  const shadow = new MiniRailEl("DIV");
  shadow.getElementById = (id) =>
    id === "gxDrawerHdrBar" ? drawerHdrBar : id === "gxBtnRefreshBridge" ? btnRefreshBridge : null;

  const doc = {
    createElement: (tag) => new MiniRailEl(tag),
  };
  const memStore = {};
  const storage = {
    get(keys, cb) {
      const out = {};
      for (const k of keys) {
        if (k in memStore) out[k] = memStore[k];
      }
      cb(out);
    },
    set(obj, cb) {
      Object.assign(memStore, obj);
      cb?.();
    },
  };

  const notices = [];
  const hud = {
    doc,
    shadow,
    els: { rail, btnToc, drawerHdrBar, btnRefreshBridge },
    sprintController: { state: { plan: { sprintId: "sprint-2c-2b" } } },
    showNotice(msg, isErr) {
      notices.push({ msg, isErr });
    },
  };

  const seenDuringHarvest = [];
  const disabledDuringHarvest = [];
  let observeCalls = 0;
  const fakeHarvester = {
    enabled: false,
    setArchiveEnabled(v) {
      this.enabled = v;
    },
    async observeLiveDom() {
      observeCalls += 1;
      return { archived: 1, aborted: 0 };
    },
    async harvestFullChat({ onProgress }) {
      onProgress({ current: 0, total: 0, phase: "scroll_top", statusText: "Scrolling to Turn 1..." });
      seenDuringHarvest.push(ctrl.btnHarvestChat.textContent);
      onProgress({ current: 1, total: 3 });
      seenDuringHarvest.push(ctrl.btnHarvestChat.textContent);
      disabledDuringHarvest.push(ctrl.btnHarvestChat.disabled);
      onProgress({ current: 3, total: 3, phase: "archiving", statusText: "Archiving 3 turns..." });
      seenDuringHarvest.push(ctrl.btnHarvestChat.textContent);
      disabledDuringHarvest.push(ctrl.btnHarvestChat.disabled);
      return { ok: true, chatId: "chat_830k", turnCount: 3, shorthand: "@chat:chat_830k" };
    },
  };

  const cssText = ArchiveHudController.getStyles();
  assert.match(cssText, /#gxBtnArchiveToggle\.gx-archive-on\s*\{[\s\S]*?#6ee7b7/);
  assert.match(cssText, /#gxBtnArchiveToggle\.gx-archive-paused\s*\{[\s\S]*?#fca5a5/);

  const ctrl = new ArchiveHudController({ doc, hud, storage, harvester: fakeHarvester });
  ctrl.mountRailControls(rail, btnToc);

  assert.deepEqual(rail.children.map((c) => c.id), ["gxBtnHarvestChat", "gxBtnToc"]);
  assert.deepEqual(drawerHdrBar.children.map((c) => c.id), [
    "gxKvAutoAttachWrap",
    "gxBtnArchiveToggle",
    "gxBtnRefreshBridge",
  ]);
  assert.equal(ctrl.btnArchiveToggle.textContent, "Archive");
  assert.equal(ctrl.btnArchiveToggle.textContent.includes("PAUSED"), false);
  assert.equal(ctrl.btnArchiveToggle.classList.contains("gx-archive-paused"), true);
  assert.equal(ctrl.btnArchiveToggle.classList.contains("gx-archive-on"), false);
  assert.match(ctrl.btnArchiveToggle.title, /Archive paused:.*click to enable/i);
  assert.equal(ctrl.btnHarvestChat.textContent, GemxConfig.ARCHIVE.LABEL_HARVEST_IDLE);

  await ctrl.toggleArchiveEnabled();
  assert.equal(ctrl.archiveEnabled, true);
  assert.equal(ctrl.btnArchiveToggle.textContent, "Archive");
  assert.equal(ctrl.btnArchiveToggle.classList.contains("gx-archive-on"), true);
  assert.equal(ctrl.btnArchiveToggle.classList.contains("gx-archive-paused"), false);
  assert.match(ctrl.btnArchiveToggle.title, /Archive active:.*click to pause/i);
  assert.deepEqual(memStore[GemxConfig.ARCHIVE.STORAGE_KEY], { enabled: true });
  assert.ok(observeCalls >= 1);

  const ctrlReloaded = new ArchiveHudController({ doc, hud, storage, harvester: fakeHarvester });
  await ctrlReloaded.loadPersistentSetting();
  assert.equal(ctrlReloaded.archiveEnabled, true);

  const hRes = await ctrl.runHarvestChat();
  assert.equal(hRes.ok, true);
  assert.deepEqual(seenDuringHarvest, [
    "\u23F9 Scrolling to Turn 1...",
    "\u23F9 Stop Harvest (T#1/3)",
    "\u23F9 Archiving 3 turns...",
  ]);
  assert.deepEqual(disabledDuringHarvest, [false, false]);
  assert.equal(ctrl.btnHarvestChat.textContent, GemxConfig.ARCHIVE.LABEL_HARVEST_IDLE);
  assert.equal(ctrl.btnHarvestChat.disabled, false);
  assert.ok(notices.some((n) => n.msg.includes("@chat:chat_830k") && !n.isErr));
});

test("test_runHarvestChat_secondClickCancelsWalk", async () => {
  const rail = new MiniRailEl("DIV");
  const doc = { createElement: (tag) => new MiniRailEl(tag) };
  const notices = [];
  const hud = {
    doc,
    els: { rail },
    showNotice(msg, isErr) {
      notices.push({ msg, isErr });
    },
  };

  let cancelCount = 0;
  let releaseWalk = null;
  const cancellableHarvester = {
    setArchiveEnabled() {},
    cancelHarvest() {
      cancelCount += 1;
      if (releaseWalk) releaseWalk();
      return true;
    },
    async harvestFullChat({ onProgress }) {
      onProgress({ current: 4, total: 45 });
      await new Promise((resolve) => {
        releaseWalk = resolve;
      });
      return { ok: false, cancelled: true, chatId: "bc8f797644fef30f", error: "Harvest cancelled." };
    },
  };

  const ctrl = new ArchiveHudController({ doc, hud, storage: null, harvester: cancellableHarvester });
  ctrl.mountRailControls(rail);

  const firstClickPromise = ctrl.runHarvestChat();
  await Promise.resolve();
  assert.equal(ctrl.harvesting, true);
  assert.equal(ctrl.btnHarvestChat.disabled, false);
  assert.equal(ctrl.btnHarvestChat.textContent, "\u23F9 Stop Harvest (T#4/45)");
  assert.equal(ctrl.btnHarvestChat.classList.contains("gx-harvest-active"), true);

  ctrl.btnHarvestChat.click();
  const finalRes = await firstClickPromise;

  assert.equal(cancelCount, 1);
  assert.equal(finalRes.cancelled, true);
  assert.equal(ctrl.harvesting, false);
  assert.equal(ctrl.btnHarvestChat.textContent, GemxConfig.ARCHIVE.LABEL_HARVEST_IDLE);
  assert.equal(ctrl.btnHarvestChat.classList.contains("gx-harvest-active"), false);
  assert.ok(notices.some((n) => n.msg.includes("stopped") && !n.isErr));

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/ArchiveHudController.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "ArchiveHudController.js"), []);
});

test("test_runHarvestChat_cancelSaveAndTimeout", async () => {
  const rail = new MiniRailEl("DIV");
  const notices = [];
  let inSave = false;
  const hungBridge = {
    archiveChat() {
      inSave = true;
      return new Promise(() => {});
    },
  };
  const chatDoc = {
    title: "Archive HUD Save Test",
    createElement: (tag) => new MiniRailEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const chatWin = {
    location: { href: "https://gemini.google.com/app/hudSave77", pathname: "/app/hudSave77" },
    WIZ_global_data: { oPEP7c: "wade@hq.example.com" },
  };
  const hud = {
    doc: chatDoc,
    win: chatWin,
    els: { rail },
    showNotice(msg, isErr) {
      notices.push({ msg, isErr });
    },
  };

  // 1. Click Stop while bridge.archiveChat is hung -> unlocks immediately
  const realHarvester = new GeminiChatHarvester({
    doc: chatDoc,
    win: chatWin,
    bridge: hungBridge,
    stepDelayMs: 0,
    expandDelayMs: 0,
    prependWaitMs: 0,
  });
  const ctrl = new ArchiveHudController({
    doc: chatDoc,
    win: chatWin,
    hud,
    storage: null,
    harvester: realHarvester,
  });
  ctrl.mountRailControls(rail);

  const pSave = ctrl.runHarvestChat();
  for (let i = 0; i < 10 && !inSave; i++) {
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.equal(inSave, true);
  assert.equal(ctrl.btnHarvestChat.textContent, "\u23F9 Archiving 0 turns...");

  ctrl.btnHarvestChat.click();
  const resCancel = await pSave;
  assert.equal(resCancel.cancelled, true);
  assert.equal(ctrl.harvesting, false);
  assert.equal(realHarvester.harvestInFlight, false);
  assert.equal(ctrl.btnHarvestChat.textContent, GemxConfig.ARCHIVE.LABEL_HARVEST_IDLE);

  // 2. 25s timeout (exercised at 30ms) resets harvesting cleanly and emits error notice
  realHarvester.archiveSaveTimeoutMs = 30;
  notices.length = 0;
  const resTimeout = await ctrl.runHarvestChat();
  assert.equal(resTimeout.ok, false);
  assert.equal(resTimeout.timedOut, true);
  assert.equal(ctrl.harvesting, false);
  assert.equal(ctrl.btnHarvestChat.textContent, GemxConfig.ARCHIVE.LABEL_HARVEST_IDLE);
  assert.ok(notices.some((n) => n.isErr === true && /timed out/i.test(n.msg)));
});

test("test_observeLiveTurns_and_harvestStopwatchForwarding", async () => {
  const { TurnTelemetryTracker } = await import(
    "../../../../lib/javascript/mxy/chatx/TurnTelemetryTracker.js"
  );
  let nowMs = 20_000;
  const switcher = {
    innerText: "4 Carbon · High",
    textContent: "4 Carbon · High",
    getAttribute: () => null,
    querySelectorAll: () => [],
  };
  const userEl = {
    tagName: "USER-QUERY",
    textContent: "[HIGH]\nImplement stopwatch bridge",
    innerText: "[HIGH]\nImplement stopwatch bridge",
    parentElement: null,
    children: [],
    childNodes: [],
    closest: () => null,
    matches: () => true,
    getAttribute: (k) => (k === "data-message-id" ? "m-live-1" : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const actionBar = { tagName: "MESSAGE-ACTIONS" };
  const respEl = {
    tagName: "MODEL-RESPONSE",
    textContent: "Bridge wired cleanly.",
    innerText: "Bridge wired cleanly.",
    parentElement: null,
    children: [actionBar],
    childNodes: [{ nodeType: 3, nodeValue: "Bridge wired cleanly." }],
    closest: () => null,
    matches: () => true,
    getAttribute: (k) => (k === "data-message-id" ? "r-live-1" : null),
    cloneNode: () => ({
      childNodes: [{ nodeType: 3, nodeValue: "Bridge wired cleanly." }],
      children: [],
      textContent: "Bridge wired cleanly.",
      querySelectorAll: () => [],
    }),
    querySelector: (sel) => (String(sel).includes("message-actions") ? actionBar : null),
    querySelectorAll: (sel) => (String(sel).includes("message-actions") ? [actionBar] : []),
  };
  const doc = {
    title: "Stopwatch Forward Chat",
    location: { href: "https://gemini.google.com/u/0/app/swfwd01" },
    createElement: (tag) => new MiniRailEl(tag),
    querySelector: (sel) => (String(sel).includes("bard-mode-switcher") ? switcher : null),
    querySelectorAll: (sel) => {
      const s = String(sel);
      if (s.includes("bard-mode-switcher")) return [switcher];
      if (s.includes("user-query") && s.includes("model-response")) return [userEl, respEl];
      if (s.includes("user-query")) return [userEl];
      if (s.includes("model-response")) return [respEl];
      return [];
    },
  };
  const win = {
    location: { href: "https://gemini.google.com/u/0/app/swfwd01", pathname: "/u/0/app/swfwd01" },
    WIZ_global_data: { oPEP7c: "wade@hq.example.com" },
  };

  const turnCalls = [];
  const chatCalls = [];
  const bridge = {
    async archiveTurn(body) {
      turnCalls.push(body);
      return { ok: true, data: { chat_id: body.chat_id, turn_count: 1 } };
    },
    async archiveChat(body) {
      chatCalls.push(body);
      return { ok: true, data: { chat_id: body.chat_id, shorthand: "@chat:" + body.chat_id } };
    },
  };

  const tracker = new TurnTelemetryTracker({
    doc,
    win,
    clockFn: () => nowMs,
  });
  tracker.markStaged({ chatId: "swfwd01", turnIndex: 1, gear: "HIGH", model: "4 Carbon" });
  nowMs = 20_300;
  tracker.markSent({ chatId: "swfwd01", turnIndex: 1 });
  nowMs = 21_400;
  tracker.markFirstChunk({ chatId: "swfwd01", turnIndex: 1 });
  nowMs = 24_900;

  const hud = {
    doc,
    win,
    els: { rail: new MiniRailEl("DIV") },
    sprintController: {
      telemetryTracker: tracker,
      state: { plan: { sprintId: "QS-TELEM-LEDGER" }, activeModel: "4 Carbon", lastOutbound: { gear: "HIGH" } },
    },
    showNotice() {},
  };

  const ctrl = new ArchiveHudController({
    doc,
    win,
    hud,
    bridge,
    storage: null,
    defaultArchiveEnabled: true,
    sleepFn: async () => {},
  });
  assert.equal(ctrl.harvester.telemetryTracker, tracker);

  const liveRes = await ctrl.observeLiveTurns();
  assert.equal(liveRes.archived, 1);
  assert.equal(turnCalls.length, 1);
  assert.equal(turnCalls[0].staged_at_ms, 20_000);
  assert.equal(turnCalls[0].sent_at_ms, 20_300);
  assert.equal(turnCalls[0].first_chunk_at_ms, 21_400);
  assert.equal(turnCalls[0].completed_at_ms, 24_900);
  assert.equal(turnCalls[0].model_slug, "gemini-4-carbon");
  assert.equal(turnCalls[0].prompt_gear, "HIGH");
  assert.equal(turnCalls[0].sprint_id, "QS-TELEM-LEDGER");

  ctrl.harvester.stepDelayMs = 0;
  ctrl.harvester.expandDelayMs = 0;
  ctrl.harvester.prependWaitMs = 0;
  const harvestRes = await ctrl.runHarvestChat();
  assert.equal(harvestRes.ok, true);
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].turns.length, 1);
  const hTurn = chatCalls[0].turns[0];
  assert.equal(hTurn.staged_at_ms, 20_000);
  assert.equal(hTurn.sent_at_ms, 20_300);
  assert.equal(hTurn.first_chunk_at_ms, 21_400);
  assert.equal(hTurn.completed_at_ms, 24_900);
  assert.equal(hTurn.model_slug, "gemini-4-carbon");
  assert.equal(hTurn.prompt_gear, "HIGH");
});

test("test_runHarvestChat_deepDefaults", async () => {
  const seenOpts = [];
  const doc = { createElement: (tag) => new MiniRailEl(tag) };
  const win = { location: { pathname: "/u/0/app/deep77" } };
  const hud = { doc, win, els: { rail: new MiniRailEl("DIV") }, showNotice() {} };
  const fakeHarvester = {
    setArchiveEnabled() {},
    async harvestFullChat(opts) {
      seenOpts.push(opts);
      return {
        ok: true,
        chatId: "deep77",
        turnCount: 3,
        shorthand: "@chat:deep77",
        data: { chat_id: "deep77", archived_turns: [1, 2, 3], saving_turns: [] },
      };
    },
  };
  const ctrl = new ArchiveHudController({ doc, win, hud, storage: null, harvester: fakeHarvester });
  const res = await ctrl.runHarvestChat();
  assert.equal(res.ok, true);
  assert.equal(seenOpts.length, 1);
  assert.equal(seenOpts[0].includeThoughts, true);
  assert.equal(seenOpts[0].expandSidePanel, true);
  assert.equal(seenOpts[0].forceFull, true);
  assert.equal(seenOpts[0].forceReharvest, false);
  assert.equal(ctrl.badgeController.getTurnStatus(2, "deep77"), "archived");

  const forcedRes = await ctrl.runHarvestChat({ forceReharvest: true });
  assert.equal(forcedRes.ok, true);
  assert.equal(seenOpts[1].forceReharvest, true);
});

test("test_syncTurnBadge_clickArchive", async () => {
  const rail = new MiniRailEl("DIV");
  const turnLbl = new MiniRailEl("SPAN");
  turnLbl.id = "gxTurnLbl";
  const btnToc = new MiniRailEl("BUTTON");
  btnToc.id = "gxBtnToc";
  rail.appendChild(turnLbl);
  rail.appendChild(btnToc);

  const doc = { createElement: (tag) => new MiniRailEl(tag) };
  const win = { location: { pathname: "/u/0/app/badge18" } };
  const notices = [];
  const hud = {
    doc,
    win,
    els: { rail, turnLbl, btnToc },
    showNotice(msg, isErr) {
      notices.push({ msg, isErr });
    },
  };
  const singleCalls = [];
  const seeded = [];
  const fakeHarvester = {
    setArchiveEnabled() {},
    liveIndexTracker: {
      seedHighWater(cid, turns) {
        seeded.push({ cid, turns });
      },
    },
    async archiveSingleTurn(turnNum, opts) {
      singleCalls.push({ turnNum, opts });
      return {
        ok: true,
        chatId: "badge18",
        turnIndex: turnNum,
        data: { chat_id: "badge18", archived_turns: [1, 2, turnNum], saving_turns: [] },
      };
    },
  };

  const ctrl = new ArchiveHudController({ doc, win, hud, storage: null, harvester: fakeHarvester });
  ctrl.mountRailControls(rail, btnToc);
  assert.ok(ctrl.badgeController.driftPillEl);
  assert.match(ArchiveHudController.getStyles(), /#gxTurnLbl\.gx-turn-missing/);

  ctrl.syncFromBridgePayload({
    archive_status: { chat_id: "badge18", archived_turns: [1, 2], saving_turns: [3] },
  });
  assert.deepEqual(seeded[0], { cid: "badge18", turns: [1, 2] });
  assert.equal(ctrl.syncTurnBadge(turnLbl, 2, 5), "archived");
  assert.equal(turnLbl.classList.contains("gx-turn-archived"), true);
  assert.equal(ctrl.syncTurnBadge(turnLbl, 3, 5), "saving");
  assert.equal(turnLbl.classList.contains("gx-turn-saving"), true);
  assert.equal(ctrl.syncTurnBadge(turnLbl, 4, 5), "missing");
  assert.equal(turnLbl.classList.contains("gx-turn-missing"), true);
  assert.equal(singleCalls.length, 0);

  const clickRes = await ctrl.handleTurnBadgeClick();
  assert.equal(clickRes.ok, true);
  assert.equal(singleCalls.length, 1);
  assert.equal(singleCalls[0].turnNum, 4);
  assert.equal(singleCalls[0].opts.expandSidePanel, true);
  assert.equal(ctrl.badgeController.getTurnStatus(4, "badge18"), "archived");
  assert.ok(notices.some((n) => n.msg.includes("Archived Turn 4") && !n.isErr));

  fakeHarvester.onSelectorDrift({ chatId: "badge18", drift: true, reason: "ARCHIVE DRIFT: 0 turns" });
  assert.equal(ctrl.badgeController.driftPillEl.classList.contains("gx-drift-visible"), true);
});
