import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { HudActionsMenuController } from "../../../../lib/javascript/mxy/chatx/HudActionsMenuController.js";

function makeMenuNode(tag = "div", id = "") {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    id,
    type: "",
    textContent: "",
    title: "",
    disabled: false,
    focused: false,
    style: {},
    parentNode: null,
    children: [],
    _className: "",
    get className() {
      return this._className;
    },
    set className(val) {
      this._className = String(val || "");
      classes.clear();
      for (const tok of this._className.split(/\s+/).filter(Boolean)) classes.add(tok);
    },
    classList: {
      add: (...cs) => {
        for (const c of cs) classes.add(c);
        node._className = Array.from(classes).join(" ");
      },
      remove: (...cs) => {
        for (const c of cs) classes.delete(c);
        node._className = Array.from(classes).join(" ");
      },
      toggle: (c, force) => {
        const want = force === undefined ? !classes.has(c) : Boolean(force);
        if (want) classes.add(c);
        else classes.delete(c);
        node._className = Array.from(classes).join(" ");
        return want;
      },
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    appendChild(child) {
      if (child.parentNode && Array.isArray(child.parentNode.children)) {
        child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode && Array.isArray(child.parentNode.children)) {
        child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
      }
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    focus() {
      this.focused = true;
    },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    },
    dispatch(type, ev = {}) {
      const payload = { target: this, ...ev };
      for (const fn of listeners[type] || []) fn(payload);
    },
    click() {
      this.dispatch("click", { stopPropagation() {} });
    },
  };
  return node;
}

test("test_mount_groupsSevenActionsAndAdopts", () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const shadow = makeMenuNode("shadow");
  const rail = makeMenuNode("div", "gxRail");
  const btnMin = makeMenuNode("button", "gxBtnMin");
  const adoptedToc = makeMenuNode("button", "gxBtnToc");
  adoptedToc.textContent = "TOC";
  let tocClicks = 0;
  adoptedToc.addEventListener("click", () => { tocClicks += 1; });
  rail.appendChild(adoptedToc);
  rail.appendChild(btnMin);

  let promptsCalls = 0, captureCalls = 0, triageCalls = 0, restoreCalls = 0, issueCalls = 0, testUiCalls = 0, shortcutCalls = 0;
  const ctrl = new HudActionsMenuController({
    doc,
    shadowRoot: shadow,
    onPrompts: () => { promptsCalls += 1; },
    onCapturePage: () => { captureCalls += 1; },
    onTriage: () => { triageCalls += 1; },
    onRestoreDraft: () => { restoreCalls += 1; },
    onIssue: () => { issueCalls += 1; },
    onTestUi: () => { testUiCalls += 1; },
    onShortcuts: () => { shortcutCalls += 1; },
  });

  const els = ctrl.mount(rail, { beforeEl: btnMin, adoptButtons: { toc: adoptedToc } });

  assert.equal(els.btnActions.id, "gxBtnActions");
  assert.equal(els.btnActions.textContent, "Actions");
  assert.equal(rail.children.includes(adoptedToc), false);
  assert.deepEqual(rail.children.map((c) => c.id), ["gxActionsWrap", "gxBtnMin"]);
  assert.deepEqual(
    els.menu.children.map((c) => c.textContent),
    ["Seed", "Insert Prompt", "Capture Page", "Harvest", "Triage", "TOC", "KV", "Restore Draft", "Issue", "Test UI", "Shortcuts (?)"]
  );
  assert.equal(els.items.prompts.id, "gxBtnInsertPrompt");
  assert.equal(els.items.capture_page.id, "gxBtnCapturePage");
  assert.equal(els.items.test_ui.id, "gxBtnTestUi");
  assert.equal(els.items.triage.getAttribute("data-shortcut"), "Alt+B");
  assert.equal(els.items.restore_draft.getAttribute("data-shortcut"), "Alt+Z");

  els.btnActions.click();
  assert.equal(ctrl.isOpen(), true);
  adoptedToc.click();
  assert.equal(tocClicks, 1);
  assert.equal(ctrl.isOpen(), false);

  for (const [key, getter] of [
    ["prompts", () => promptsCalls],
    ["capture_page", () => captureCalls],
    ["triage", () => triageCalls],
    ["restore_draft", () => restoreCalls],
    ["issue", () => issueCalls],
    ["test_ui", () => testUiCalls],
    ["shortcuts", () => shortcutCalls],
  ]) {
    ctrl.open();
    els.items[key].click();
    assert.equal(getter(), 1);
    assert.equal(ctrl.isOpen(), false);
  }
  ctrl.destroy();
});

test("test_toggle_outsideClickAndEscapeDismiss", () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const shadow = makeMenuNode("shadow");
  const rail = makeMenuNode("div", "gxRail");
  const outsideBtn = makeMenuNode("button", "gxBtnTop");
  rail.appendChild(outsideBtn);

  const ctrl = new HudActionsMenuController({ doc, shadowRoot: shadow });
  ctrl.mount(rail);

  ctrl.toggle({ focusFirst: true });
  assert.equal(ctrl.isOpen(), true);
  assert.equal(ctrl.els.items.seed.focused, true);

  shadow.dispatch("click", { target: ctrl.els.menu });
  assert.equal(ctrl.isOpen(), true, "Clicks inside menu wrapper keep menu open");

  shadow.dispatch("click", { target: outsideBtn });
  assert.equal(ctrl.isOpen(), false, "Outside click dismisses Actions menu");

  ctrl.open();
  shadow.dispatch("keydown", {
    key: "Escape",
    code: "Escape",
    isTrusted: false,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(ctrl.isOpen(), true, "Synthetic untrusted Escape must not close menu");

  let prevented = false;
  shadow.dispatch("keydown", {
    key: "Escape",
    code: "Escape",
    preventDefault() { prevented = true; },
    stopPropagation() {},
  });
  assert.equal(prevented, true);
  assert.equal(ctrl.isOpen(), false);
  assert.equal(ctrl.els.btnActions.focused, true);
  ctrl.destroy();
});

test("test_syncState_collapsedAndActiveDrawer", () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const ctrl = new HudActionsMenuController({ doc });
  const rail = makeMenuNode("div", "gxRail");
  ctrl.mount(rail);

  ctrl.syncState({ collapsed: false, activeDrawer: "kv", drawerOpen: true });
  assert.equal(ctrl.els.items.kv.classList.contains("active"), true);
  assert.equal(ctrl.els.btnActions.classList.contains("active"), true);

  ctrl.open();
  ctrl.syncState({ collapsed: true, activeDrawer: null, drawerOpen: false });
  assert.equal(ctrl.isOpen(), false);
  assert.equal(ctrl.els.wrap.style.display, "none");
  ctrl.destroy();
});

test("test_mount_handlesStubRailAndAdoptItem", () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const ctrl = new HudActionsMenuController({ doc });

  assert.doesNotThrow(() => ctrl.mount({ id: "gxRailStub" }));

  const rail = makeMenuNode("div", "gxRail");
  ctrl.mount(rail);
  const extSeedBtn = makeMenuNode("button", "gxBtnSeed");
  extSeedBtn.textContent = "Seed";
  const otherParent = makeMenuNode("div", "other");
  otherParent.appendChild(extSeedBtn);

  assert.equal(ctrl.adoptItem("seed", extSeedBtn), true);
  assert.equal(otherParent.children.includes(extSeedBtn), false);
  assert.equal(ctrl.els.items.seed, extSeedBtn);
  ctrl.syncState({ collapsed: false, activeDrawer: "seed", drawerOpen: true });
  assert.equal(extSeedBtn.classList.contains("active"), true);
  ctrl.destroy();
});

test("test_installOnHud_preservesSeedBtnOnToggle", async () => {
  const { SeedHudRenderer } = await import("../../../../lib/javascript/mxy/chatx/SeedHudRenderer.js");
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const win = makeMenuNode("window");
  const shadow = makeMenuNode("shadow");
  const shell = makeMenuNode("div", "shell");
  const rail = makeMenuNode("div", "gxRail");
  const drawer = makeMenuNode("div", "gxDrawer");
  const btnToc = makeMenuNode("button", "gxBtnToc");
  const btnKv = makeMenuNode("button", "gxBtnKv");
  const btnMin = makeMenuNode("button", "gxBtnMin");
  rail.appendChild(btnToc);
  rail.appendChild(btnKv);
  rail.appendChild(btnMin);

  const hud = {
    doc,
    win,
    shadow,
    collapsed: false,
    drawerMode: null,
    seedRenderer: null,
    els: { shell, rail, drawer, btnToc, btnKv, btnMin, btnSeed: null },
    mountSeedControls(sr = null) {
      if (sr) this.seedRenderer = sr;
      return (this.els.btnSeed = this.seedRenderer.mountRailButton(
        this.els.rail,
        this.els.btnToc,
        (m) => this.toggleDrawer(m)
      ));
    },
    toggleDrawer(mode) {
      this.mountSeedControls();
      this.drawerMode = !mode || this.drawerMode === mode ? null : mode;
      this.els.drawer.classList.toggle("visible", Boolean(this.drawerMode));
      this.els.btnSeed?.classList.toggle("active", this.drawerMode === "seed");
      this.seedRenderer?.syncRailState(this.drawerMode);
    },
    toggleCollapsed() {
      this.collapsed = !this.collapsed;
    },
    showNotice() {},
  };

  HudActionsMenuController.installOnHud(hud);
  const sr = new SeedHudRenderer({ doc });
  const seedBtn = hud.mountSeedControls(sr);

  hud.toggleDrawer("seed");
  assert.equal(hud.els.btnSeed, seedBtn);
  assert.equal(seedBtn.classList.contains("active"), true);
  assert.equal(drawer.classList.contains("visible"), true);

  hud.actionsMenu.open();
  doc.dispatch("click", { target: doc });
  assert.equal(hud.actionsMenu.isOpen(), false, "Outside click closes #gxActionsMenu");
  assert.equal(hud.drawerMode, "seed", "Outside click must NEVER close #gxDrawer");
  assert.equal(drawer.classList.contains("visible"), true);

  win.dispatch("keydown", { key: "Escape", code: "Escape", isTrusted: false, target: doc });
  assert.equal(hud.drawerMode, "seed", "Synthetic background Escape must NEVER close #gxDrawer");

  win.dispatch("keydown", { key: "Escape", code: "Escape", isTrusted: true, target: doc });
  assert.equal(hud.drawerMode, null, "Trusted Escape closes open #gxDrawer");

  hud.actionsMenu.destroy();
  hud.shortcutModal.destroy();
});

test("test_installOnHud_restoreDraftRelayFallback", async () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const win = makeMenuNode("window");
  const shadow = makeMenuNode("shadow");
  const shell = makeMenuNode("div", "shell");
  const rail = makeMenuNode("div", "gxRail");
  const btnMin = makeMenuNode("button", "gxBtnMin");
  const qlEditor = makeMenuNode("div", "qlEditor");
  qlEditor.className = "ql-editor";
  qlEditor.setAttribute("contenteditable", "true");
  rail.appendChild(btnMin);

  const notices = [];
  const relayed = [];
  let relayShouldThrow = false;
  let mwCalls = 0;

  win.__WMC_GEMINI_RUNTIME__ = {
    async restoreLatestDraftInEditor() {
      mwCalls += 1;
      return { ok: true, restored: true, text: "Fallback draft", slotIndex: 1, total: 4 };
    },
  };

  const hud = {
    doc,
    win,
    shadow,
    collapsed: false,
    drawerMode: null,
    els: { shell, rail, btnMin },
    async runtimeMessenger(msg) {
      relayed.push(msg);
      if (relayShouldThrow) throw new Error("Extension context invalidated");
      return { ok: true, restored: true, text: "Relayed draft", slotIndex: 0, total: 4 };
    },
    toggleDrawer() {},
    toggleCollapsed() {},
    showNotice(msg, isError) {
      notices.push({ msg, isError: Boolean(isError) });
    },
  };

  HudActionsMenuController.installOnHud(hud);
  assert.equal(hud.els.btnRestoreDraft.id, "gxBtnRestoreDraft");
  assert.equal(hud.els.btnRestoreDraft.textContent, "Restore Draft");

  hud.els.btnRestoreDraft.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].type, GemxConfig.MSG.RESTORE_DRAFT_IN_TAB);
  assert.equal(mwCalls, 0);
  assert.equal(notices[0].isError, false);
  assert.match(notices[0].msg, /1\/4/);

  relayShouldThrow = true;
  win.dispatch("keydown", {
    key: "\u03a9",
    code: "KeyZ",
    altKey: true,
    target: qlEditor,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(mwCalls, 1, "Must fall back to MAIN-world restoreLatestDraftInEditor when relay fails");
  assert.equal(notices[1].isError, false);
  assert.match(notices[1].msg, /2\/4/);

  win.__WMC_GEMINI_RUNTIME__.restoreLatestDraftInEditor = async () => ({
    ok: false,
    restored: false,
    error: "No rescued drafts in buffer.",
  });
  hud.els.btnRestoreDraft.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(notices[2].isError, true);
  assert.match(notices[2].msg, /No rescued drafts/);

  hud.actionsMenu.destroy();
  hud.shortcutModal.destroy();
});

test("test_installOnHud_triage", () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const win = makeMenuNode("window");
  const shadow = makeMenuNode("shadow");
  const shell = makeMenuNode("div", "shell");
  const rail = makeMenuNode("div", "gxRail");
  const btnTriage = makeMenuNode("button", "gxBtnTriage");
  btnTriage.textContent = "Triage";
  let triageClicks = 0;
  btnTriage.addEventListener("click", () => {
    triageClicks += 1;
  });
  const btnToc = makeMenuNode("button", "gxBtnToc");
  const btnKv = makeMenuNode("button", "gxBtnKv");
  const btnMin = makeMenuNode("button", "gxBtnMin");
  rail.appendChild(btnTriage);
  rail.appendChild(btnToc);
  rail.appendChild(btnKv);
  rail.appendChild(btnMin);

  const hud = {
    doc,
    win,
    shadow,
    collapsed: false,
    drawerMode: null,
    els: { shell, rail, btnTriage, btnToc, btnKv, btnMin },
    toggleDrawer() {},
    toggleCollapsed() {},
    triggerBugTriage() { triageClicks += 10; },
    showNotice() {},
  };

  HudActionsMenuController.installOnHud(hud);
  assert.equal(rail.children.includes(btnTriage), false, "Triage moved out of top rail");
  assert.equal(hud.els.actionsMenu.children.includes(btnTriage), true, "Triage adopted into Actions menu");
  assert.equal(hud.els.btnTriage, btnTriage);
  assert.equal(btnTriage.getAttribute("data-shortcut"), "Alt+B");

  hud.actionsMenu.open();
  btnTriage.click();
  assert.equal(triageClicks, 1, "Adopted Triage button invokes existing handler without double-firing");
  assert.equal(hud.actionsMenu.isOpen(), false);

  hud.actionsMenu.destroy();
  hud.shortcutModal.destroy();
});

test("test_installOnHud_prompts", async () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const win = makeMenuNode("window");
  const shadow = makeMenuNode("shadow");
  const shell = makeMenuNode("div", "shell");
  const rail = makeMenuNode("div", "gxRail");
  const drawerTitle = makeMenuNode("div", "gxDrawerTitle");
  const drawerBody = makeMenuNode("div", "gxDrawerBody");
  const btnMin = makeMenuNode("button", "gxBtnMin");
  rail.appendChild(btnMin);

  let origRenderCalls = 0;
  const hud = {
    doc,
    win,
    shadow,
    collapsed: false,
    drawerMode: null,
    els: { shell, rail, drawerTitle, drawerBody, btnMin },
    runtimeMessenger: async () => ({
      ok: true,
      data: { ok: true, templates: [{ slug: "demo_prompt", title: "Demo", summary: "Sample" }] },
    }),
    toggleDrawer(mode) {
      this.drawerMode = !mode || this.drawerMode === mode ? null : mode;
      if (this.drawerMode) this.renderDrawer();
    },
    renderDrawer() {
      origRenderCalls += 1;
    },
    toggleCollapsed() {},
    showNotice() {},
  };

  HudActionsMenuController.installOnHud(hud);
  assert.equal(hud.els.btnInsertPrompt.id, "gxBtnInsertPrompt");
  hud.els.btnInsertPrompt.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hud.drawerMode, "prompts");
  assert.equal(origRenderCalls, 0);
  assert.equal(drawerTitle.textContent, "Insert Named Prompt");
  assert.equal(hud.els.btnActions.classList.contains("active"), true);
  assert.equal(hud.els.btnInsertPrompt.classList.contains("active"), true);

  hud.toggleDrawer("kv");
  assert.equal(origRenderCalls, 1);
  hud.actionsMenu.destroy();
  hud.shortcutModal.destroy();
});

test("test_installOnHud_capturePage", () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  const win = makeMenuNode("window");
  const shadow = makeMenuNode("shadow");
  const shell = makeMenuNode("div", "shell");
  const rail = makeMenuNode("div", "gxRail");
  const btnMin = makeMenuNode("button", "gxBtnMin");
  rail.appendChild(btnMin);

  let openedDoc = null;
  const hud = {
    doc,
    win,
    shadow,
    collapsed: false,
    drawerMode: null,
    els: { shell, rail, btnMin },
    formCaptureController: { openCaptureModal(targetDoc) { openedDoc = targetDoc; } },
    toggleDrawer() {},
    toggleCollapsed() {},
    showNotice() {},
  };

  HudActionsMenuController.installOnHud(hud);
  assert.equal(hud.els.btnCapturePage.id, "gxBtnCapturePage");
  assert.equal(hud.els.btnCapturePage.textContent, "Capture Page");
  hud.els.btnCapturePage.click();
  assert.equal(openedDoc, doc);
  hud.actionsMenu.destroy();
  hud.shortcutModal.destroy();
});

test("test_installOnHud_testUi", async () => {
  const doc = makeMenuNode("document");
  doc.createElement = (tag) => makeMenuNode(tag);
  doc.querySelectorAll = (sel) => (String(sel).includes("bard-sidenav") ? [makeMenuNode("bard-sidenav")] : []);
  doc.querySelector = () => null;
  const win = makeMenuNode("window");
  const shadow = makeMenuNode("shadow");
  const shell = makeMenuNode("div", "shell");
  const rail = makeMenuNode("div", "gxRail");
  const btnMin = makeMenuNode("button", "gxBtnMin");
  rail.appendChild(btnMin);

  const notices = [];
  const hud = {
    doc,
    win,
    shadow,
    collapsed: false,
    drawerMode: null,
    turns: [],
    els: { shell, rail, btnMin },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.INSPECT_MODE_IN_TAB) return { ok: true, summary: "4 Neon High" };
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) return { verified: true };
      if (msg.type === GemxConfig.MSG.STAGE_FILES_IN_TAB) return { ok: true, staged: true, sent: false };
      if (msg.type === GemxConfig.MSG.EXTRACT_ACCOUNT_IDENTITY) return { ok: true, identity: { email: "wade@hq.example.com", verified: true } };
      return { ok: true };
    },
    triggerUiSnapshot: async () => ({ ok: true }),
    toggleDrawer() {},
    toggleCollapsed() {},
    showNotice(msg, isError) { notices.push({ msg, isError: Boolean(isError) }); },
  };

  HudActionsMenuController.installOnHud(hud);
  assert.equal(hud.els.btnTestUi.id, "gxBtnTestUi");
  assert.equal(hud.els.btnTestUi.textContent, "Test UI");
  hud.els.btnTestUi.click();
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(notices.some((n) => /Test UI/i.test(n.msg)));
  hud.actionsMenu.destroy();
  hud.shortcutModal.destroy();
});
