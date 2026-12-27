import { GemxConfig } from "./GemxConfig.js";
import { HudShortcutModal } from "./HudShortcutModal.js";
import { LiveUiSelfTestRunner } from "./LiveUiSelfTestRunner.js";
import { PromptPicklistController } from "./PromptPicklistController.js";

const MENU_STYLES = [
  ".gx-actions-wrap { position: relative; display: inline-flex; align-items: center; }",
  "#gxBtnActions::after { content: ' \\25BE'; font-size: 9px; opacity: 0.8; }",
  ".gx-actions-menu { display: none; position: absolute; top: calc(100% + 6px); right: 0; min-width: 176px; padding: 4px; border-radius: 8px; background: rgba(15, 23, 42, 0.98); border: 1px solid rgba(148, 163, 184, 0.32); box-shadow: 0 10px 26px rgba(2, 6, 23, 0.65); z-index: 2147483646; flex-direction: column; gap: 2px; }",
  ".gx-actions-menu.open { display: flex; }",
  ".gx-actions-menu .gx-btn.gx-menu-item { width: 100%; display: flex; align-items: center; justify-content: space-between; text-align: left; padding: 5px 8px; border-radius: 5px; background: transparent; border: 1px solid transparent; font-size: 11px; color: #e2e8f0; }",
  ".gx-actions-menu .gx-btn.gx-menu-item:hover, .gx-actions-menu .gx-btn.gx-menu-item:focus { background: rgba(51, 65, 85, 0.72); border-color: rgba(148, 163, 184, 0.35); outline: none; }",
  ".gx-actions-menu .gx-btn.gx-menu-item.active { background: rgba(30, 64, 175, 0.38); border-color: rgba(96, 165, 250, 0.55); color: #bfdbfe; }",
  ".gx-actions-menu .gx-btn.gx-menu-item::after { content: attr(data-shortcut); margin-left: 12px; font-size: 10px; color: #94a3b8; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }",
].join("\n");

const ITEM_SPECS = Object.freeze([
  { key: "seed", id: "gxBtnSeed", label: "Seed", shortcut: "Alt+G", title: "Toggle 3-Tier Quick-Seed Launcher (Alt+G)" },
  { key: "prompts", id: "gxBtnInsertPrompt", label: "Insert Prompt", shortcut: "", title: "Browse and insert a named prompt template unsent into composer" },
  { key: "capture_page", id: "gxBtnCapturePage", label: "Capture Page", shortcut: "", title: "Capture external portal web form into Gemini composer" },
  { key: "harvest", id: "gxBtnHarvestChat", label: "Harvest", shortcut: "Alt+H", title: "Harvest full chat transcript via hodo (Alt+H)" },
  { key: "triage", id: "gxBtnTriage", label: "Triage", shortcut: "Alt+B", title: "Stage Track A / Track B scientific-method bug-triage prompt (Alt+B)" },
  { key: "toc", id: "gxBtnToc", label: "TOC", shortcut: "Alt+T", title: "Toggle Turn Table of Contents (Alt+T)" },
  { key: "kv", id: "gxBtnKv", label: "KV", shortcut: "Alt+K", title: "Toggle KV-Cache & Thinking Stats (Alt+K)" },
  {
    key: "restore_draft",
    id: "gxBtnRestoreDraft",
    label: GemxConfig.ACTIONS_MENU_LABELS?.ITEM_RESTORE_DRAFT || "Restore Draft",
    shortcut: GemxConfig.SHORTCUT_HOTKEYS?.RESTORE_DRAFT || "Alt+Z",
    title: "Restore rescued composer draft (Alt+Z)",
  },
  { key: "issue", id: "gxBtnIssue", label: "Issue", shortcut: "Alt+Shift+B", title: "Record diagnostic issue bundle via hodo (Alt+Shift+B)" },
  { key: "test_ui", id: "gxBtnTestUi", label: "Test UI", shortcut: "", title: "Run non-destructive live Gemini UI self-test checks" },
  { key: "shortcuts", id: "gxBtnShortcuts", label: "Shortcuts (?)", shortcut: "?", title: "Show Keyboard Shortcuts modal (? or Alt+Shift+/)" },
]);

/** Manages the ultra-compact GemX Top-Rail Actions dropdown menu and its 6 grouped items. */
export class HudActionsMenuController {
  /** Initializes DOM handles, item callbacks, and listener state for Actions menu. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.shadowRoot = opts.shadowRoot || null;
    this.callbacks = {
      seed: typeof opts.onSeed === "function" ? opts.onSeed : null,
      prompts: typeof opts.onPrompts === "function" ? opts.onPrompts : null,
      capture_page: typeof opts.onCapturePage === "function" ? opts.onCapturePage : null,
      harvest: typeof opts.onHarvest === "function" ? opts.onHarvest : null,
      triage: typeof opts.onTriage === "function" ? opts.onTriage : null,
      toc: typeof opts.onToc === "function" ? opts.onToc : null,
      kv: typeof opts.onKv === "function" ? opts.onKv : null,
      restore_draft: typeof opts.onRestoreDraft === "function" ? opts.onRestoreDraft : null,
      issue: typeof opts.onIssue === "function" ? opts.onIssue : null,
      test_ui: typeof opts.onTestUi === "function" ? opts.onTestUi : null,
      shortcuts: typeof opts.onShortcuts === "function" ? opts.onShortcuts : null,
    };
    this.els = { wrap: null, btnActions: null, menu: null, items: {} };
    this._open = false;
    this._stylesMounted = false;
    this._cleanups = [];
  }

  /** Returns Shadow-DOM CSS rules for the Actions button and dropdown menu list. */
  static getStyles() {
    return MENU_STYLES;
  }

  /** Returns true when the Actions dropdown menu is currently expanded. */
  isOpen() {
    return Boolean(this._open);
  }

  /** Opens the Actions dropdown menu and focuses the first enabled menu item when requested. */
  open(opts = {}) {
    if (!this.els.menu || !this.els.btnActions) return false;
    this._open = true;
    this._syncOpenDom();
    if (opts.focusFirst) this._focusMenuOffset(0);
    return true;
  }

  /** Closes the Actions dropdown menu and optionally returns focus to #gxBtnActions. */
  close(opts = {}) {
    if (!this._open && !this.els.menu?.classList?.contains?.("open")) return false;
    this._open = false;
    this._syncOpenDom();
    if (opts.restoreFocus) this.els.btnActions?.focus?.();
    return true;
  }

  /** Toggles the Actions dropdown menu between open and closed states. */
  toggle(opts = {}) {
    return this._open ? !this.close(opts) : this.open(opts);
  }

  /** Mounts #gxBtnActions and #gxActionsMenu onto railEl and adopts rail buttons. */
  mount(railEl, opts = {}) {
    if (
      !this.doc ||
      typeof this.doc.createElement !== "function" ||
      !railEl ||
      typeof railEl.appendChild !== "function"
    ) {
      return this.els;
    }
    if (opts.shadowRoot) this.shadowRoot = opts.shadowRoot;
    this.destroy();

    if (this.shadowRoot && !this._stylesMounted && typeof this.shadowRoot.appendChild === "function") {
      const styleEl = this.doc.createElement("style");
      styleEl.textContent = HudActionsMenuController.getStyles();
      this.shadowRoot.appendChild(styleEl);
      this._stylesMounted = true;
    }

    const wrap = this.doc.createElement("div");
    wrap.className = "gx-actions-wrap";
    wrap.id = "gxActionsWrap";

    const btnActions = this.doc.createElement("button");
    btnActions.type = "button";
    btnActions.className = "gx-btn";
    btnActions.id = "gxBtnActions";
    btnActions.textContent = GemxConfig.ACTIONS_MENU_LABELS?.RAIL_ACTIONS || "Actions";
    btnActions.title = "Open GemX Actions menu: Seed, Harvest, Triage, TOC, KV, Restore Draft, Issue, Shortcuts (Alt+A)";
    btnActions.setAttribute?.("aria-haspopup", "menu");
    btnActions.setAttribute?.("aria-expanded", "false");
    btnActions.addEventListener("click", (ev) => {
      ev?.stopPropagation?.();
      this.toggle();
    });

    const menu = this.doc.createElement("div");
    menu.className = "gx-actions-menu";
    menu.id = "gxActionsMenu";
    menu.setAttribute?.("role", "menu");

    const adopted = opts.adoptButtons && typeof opts.adoptButtons === "object" ? opts.adoptButtons : {};
    const items = {};
    for (const spec of ITEM_SPECS) {
      items[spec.key] = this._mountOrAdoptItem(menu, spec, adopted[spec.key] || null);
    }

    wrap.appendChild(btnActions);
    wrap.appendChild(menu);
    const beforeEl = opts.beforeEl || null;
    if (beforeEl && beforeEl.parentNode === railEl && typeof railEl.insertBefore === "function") {
      railEl.insertBefore(wrap, beforeEl);
    } else {
      railEl.appendChild(wrap);
    }

    this.els = { wrap, btnActions, menu, items };
    this._bindDismissAndKeyListeners();
    this._syncOpenDom();
    return this.els;
  }

  /** Replaces an Actions menu slot in place with a dynamically mounted Seed or Harvest button. */
  adoptItem(key, node) {
    const spec = ITEM_SPECS.find((s) => s.key === key);
    const menu = this.els.menu;
    if (!spec || !menu || !node) return false;
    const prev = this.els.items?.[key] || null;
    if (prev === node && node.parentNode === menu) return true;

    if (node.parentNode && node.parentNode !== menu) {
      if (Array.isArray(node.parentNode.children)) {
        node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
      } else {
        node.remove?.();
      }
    }
    node.id = spec.id;
    node.setAttribute?.("role", "menuitem");
    node.setAttribute?.("data-action-item", spec.key);
    node.setAttribute?.("data-shortcut", spec.shortcut);
    this._addClass(node, "gx-btn");
    this._addClass(node, "gx-menu-item");
    if (node.style) node.style.display = "";
    if (!node._wmcActionMenuBound) {
      node._wmcActionMenuBound = true;
      node.addEventListener?.("click", () => this.close());
    }

    if (prev && prev !== node && typeof menu.insertBefore === "function") {
      menu.insertBefore(node, prev);
      if (Array.isArray(menu.children)) menu.children = menu.children.filter((c) => c !== prev);
      else prev.remove?.();
    } else {
      menu.appendChild?.(node);
    }
    this.els.items[key] = node;
    return true;
  }

  /** Mounts the Actions menu, prompt picklist, adopters, and Shortcuts modal onto a GemxHudView. */
  static installOnHud(hud) {
    const rail = hud?.els?.rail || null;
    if (!hud?.doc || typeof hud.doc.createElement !== "function" || !rail || typeof rail.appendChild !== "function") {
      return null;
    }
    for (const btn of [hud.els.btnTriage, hud.els.btnToc, hud.els.btnKv]) {
      if (btn?.parentNode && Array.isArray(btn.parentNode.children)) {
        btn.parentNode.children = btn.parentNode.children.filter((c) => c !== btn);
      } else {
        btn?.remove?.();
      }
    }
    hud.shortcutModal?.destroy?.();
    hud.actionsMenu?.destroy?.();

    const shortcutModal = new HudShortcutModal({ doc: hud.doc, win: hud.win, shadowRoot: hud.shadow });
    const promptPicklist =
      hud.promptPicklist ||
      new PromptPicklistController({
        doc: hud.doc,
        shadowRoot: hud.shadow,
        bridge: hud.bridge,
        injector: hud.injector,
        runtimeMessenger: hud.runtimeMessenger,
        onNotify: (m, e) => hud.showNotice?.(m, e),
      });
    const actionsMenu = new HudActionsMenuController({
      doc: hud.doc,
      shadowRoot: hud.shadow,
      onSeed: () => hud.toggleDrawer("seed"),
      onPrompts: () => hud.toggleDrawer("prompts"),
      onCapturePage: () => hud.formCaptureController?.openCaptureModal?.(hud.doc),
      onHarvest: () => hud.archiveController?.runHarvestChat?.().catch((e) => hud.showNotice(e.message, true)),
      onTriage: () => hud.triggerBugTriage?.(),
      onRestoreDraft: () => HudActionsMenuController._restoreDraftOnHud(hud),
      onTestUi: () => LiveUiSelfTestRunner.runFromHud(hud).catch((e) => hud.showNotice?.(e.message, true)),
      onShortcuts: () => shortcutModal.toggle(),
    });
    const mEls = actionsMenu.mount(rail, {
      shadowRoot: hud.shadow,
      beforeEl: hud.els.btnMin,
      adoptButtons: {
        triage: hud.els.btnTriage,
        toc: hud.els.btnToc,
        kv: hud.els.btnKv,
        issue: hud.els.btnIssue,
      },
    });
    hud.actionsMenu = actionsMenu;
    hud.shortcutModal = shortcutModal;
    hud.promptPicklist = promptPicklist;
    Object.assign(hud.els, {
      actionsWrap: mEls.wrap, btnActions: mEls.btnActions, actionsMenu: mEls.menu,
      btnInsertPrompt: mEls.items.prompts, btnCapturePage: mEls.items.capture_page,
      btnTriage: mEls.items.triage, btnRestoreDraft: mEls.items.restore_draft,
      btnTestUi: mEls.items.test_ui, btnShortcuts: mEls.items.shortcuts,
      btnSeed: mEls.items.seed, btnHarvestChat: mEls.items.harvest,
    });

    HudActionsMenuController._wireHudIntercepts(hud, rail);
    HudActionsMenuController._wirePromptPicklistDrawer(hud, promptPicklist);
    HudActionsMenuController._wireHudShortcuts(hud, actionsMenu, shortcutModal);
    const modalHost =
      typeof hud.els.shell?.appendChild === "function"
        ? hud.els.shell
        : typeof hud.shadow?.appendChild === "function"
        ? hud.shadow
        : null;
    if (modalHost) {
      shortcutModal.mount(modalHost, {
        shadowRoot: hud.shadow,
        keyTarget: typeof hud.win?.addEventListener === "function" ? hud.win : hud.doc,
      });
    }
    return { actionsMenu, shortcutModal, promptPicklist };
  }

  /** Synchronizes rail collapse visibility and active drawer highlighting on #gxBtnActions and items. */
  syncState({ collapsed = false, activeDrawer = null, drawerOpen = false } = {}) {
    if (collapsed && this._open) this.close();
    if (this.els.wrap?.style) {
      this.els.wrap.style.display = collapsed ? "none" : "";
    }
    const activeKey = drawerOpen && activeDrawer ? String(activeDrawer).toLowerCase() : "";
    for (const [key, btn] of Object.entries(this.els.items || {})) {
      if (!btn) continue;
      this._toggleClass(btn, "active", Boolean(activeKey && key === activeKey));
    }
    if (this.els.btnActions) {
      const hasMenuDrawer = Boolean(activeKey && ["seed", "prompts", "toc", "kv"].includes(activeKey));
      this._toggleClass(this.els.btnActions, "active", Boolean(this._open || hasMenuDrawer));
    }
  }

  /** Removes outside-click and Escape listeners registered by mount(). */
  destroy() {
    while (this._cleanups.length > 0) {
      const fn = this._cleanups.pop();
      try { fn(); } catch (_) {}
    }
  }

  static async _restoreDraftOnHud(hud, opts = {}) {
    const msgPayload = {
      type: GemxConfig.MSG.RESTORE_DRAFT_IN_TAB || "GEMX_RESTORE_DRAFT_IN_TAB",
      ...(Number.isInteger(opts?.slotIndex) ? { slotIndex: opts.slotIndex } : {}),
    };
    let res = null;
    let relayFailed = false;
    if (typeof hud?.runtimeMessenger === "function") {
      try {
        res = await hud.runtimeMessenger(msgPayload);
        if (!res || (!res.ok && /missing in MAIN world|invalidated|receiving end|unavailable|no active/i.test(String(res.error || "")))) {
          relayFailed = true;
        }
      } catch (_) {
        relayFailed = true;
      }
    } else {
      relayFailed = true;
    }
    if (relayFailed) {
      const mwRt = (hud?.win || globalThis.window)?.__WMC_GEMINI_RUNTIME__ || null;
      if (typeof mwRt?.restoreLatestDraftInEditor === "function") {
        try {
          res = await mwRt.restoreLatestDraftInEditor(opts);
        } catch (err) {
          res = { ok: false, restored: false, error: String(err?.message || err) };
        }
      }
    }
    if (res?.ok && res?.restored) {
      const slotNum = (Number.isInteger(res.slotIndex) ? res.slotIndex : 0) + 1;
      const total = Math.max(slotNum, Number(res.total) || 1);
      hud?.showNotice?.(`Restored rescued draft (${slotNum}/${total}).`, false);
      return res;
    }
    const errMsg = String(res?.error || "No rescued drafts in buffer.");
    hud?.showNotice?.(errMsg, true);
    return res || { ok: false, restored: false, error: errMsg };
  }

  static _wireHudIntercepts(hud, rail) {
    if (!rail._wmcActionIntercepted) {
      rail._wmcActionIntercepted = true;
      const origAppend = typeof rail.appendChild === "function" ? rail.appendChild.bind(rail) : null;
      const origInsert = typeof rail.insertBefore === "function" ? rail.insertBefore.bind(rail) : null;
      const maybeAdopt = (ch) => {
        const key = ch?.id === "gxBtnSeed" ? "seed" : ch?.id === "gxBtnHarvestChat" ? "harvest" : null;
        if (!key || !hud.actionsMenu?.adoptItem(key, ch)) return false;
        hud.els[key === "seed" ? "btnSeed" : "btnHarvestChat"] = ch;
        return true;
      };
      if (origAppend) rail.appendChild = (ch) => (maybeAdopt(ch) ? ch : origAppend(ch));
      if (origInsert) rail.insertBefore = (ch, ref) => (maybeAdopt(ch) ? ch : origInsert(ch, ref));
    }
    if (!hud._wmcSeedAdoptWrapped && typeof hud.mountSeedControls === "function") {
      hud._wmcSeedAdoptWrapped = true;
      const origMountSeed = hud.mountSeedControls.bind(hud);
      hud.mountSeedControls = (...args) => {
        const sr = args[0] || hud.seedRenderer || null;
        if (sr && typeof sr.mountRailButton === "function" && !sr._wmcMenuIdempotent) {
          sr._wmcMenuIdempotent = true;
          const origMountBtn = sr.mountRailButton.bind(sr);
          sr.mountRailButton = (railEl, beforeEl, onToggle) => {
            const menuEl = hud.actionsMenu?.els?.menu || null;
            if (sr.btnRailSeed && menuEl && sr.btnRailSeed.parentNode === menuEl) {
              return sr.btnRailSeed;
            }
            return origMountBtn(railEl, beforeEl, onToggle);
          };
        }
        const out = origMountSeed(...args);
        const btn = out || hud.seedRenderer?.btnRailSeed || null;
        if (btn && hud.actionsMenu?.adoptItem("seed", btn)) hud.els.btnSeed = btn;
        hud.actionsMenu?.syncState({
          collapsed: hud.collapsed, activeDrawer: hud.drawerMode, drawerOpen: Boolean(hud.drawerMode),
        });
        return btn || out;
      };
    }
  }

  static _wirePromptPicklistDrawer(hud, promptPicklist) {
    if (!hud || !promptPicklist || hud._wmcPromptDrawerWrapped || typeof hud.renderDrawer !== "function") {
      return;
    }
    hud._wmcPromptDrawerWrapped = true;
    const origRender = hud.renderDrawer.bind(hud);
    hud.renderDrawer = (...args) => {
      if (hud.drawerMode === "prompts" && hud.els?.drawerBody) {
        const body = hud.els.drawerBody;
        body.innerHTML = "";
        if (Array.isArray(body.children)) body.children.length = 0;
        if (hud.els.autoAttachWrap?.style) hud.els.autoAttachWrap.style.display = "none";
        if (hud.els.autoOpenQuarWrap?.style) hud.els.autoOpenQuarWrap.style.display = "none";
        promptPicklist.renderDrawer(hud.els.drawerTitle, body);
        return;
      }
      return origRender(...args);
    };
  }

  static _wireHudShortcuts(hud, actionsMenu, shortcutModal) {
    if (!hud._wrappedDrawerSync) {
      hud._wrappedDrawerSync = true;
      const origToggleDrawer = hud.toggleDrawer.bind(hud);
      hud.toggleDrawer = (mode) => {
        if (hud._shortcutTickKey && hud._shortcutTickKey === `drawer:${mode}`) return;
        const out = origToggleDrawer(mode);
        hud.actionsMenu?.syncState({
          collapsed: hud.collapsed, activeDrawer: hud.drawerMode, drawerOpen: Boolean(hud.drawerMode),
        });
        return out;
      };
      const origCollapsed = hud.toggleCollapsed.bind(hud);
      hud.toggleCollapsed = () => {
        const out = origCollapsed();
        hud.actionsMenu?.syncState({
          collapsed: hud.collapsed, activeDrawer: hud.drawerMode, drawerOpen: Boolean(hud.drawerMode),
        });
        return out;
      };
    }
    const dedup = (key, fn) => () => {
      if (hud._shortcutTickKey === key) return;
      fn();
      hud._shortcutTickKey = key;
      Promise.resolve().then(() => { if (hud._shortcutTickKey === key) hud._shortcutTickKey = null; });
    };
    shortcutModal.setHandlers({
      escape: (ev) => {
        if (ev && ev.isTrusted === false) return false;
        return actionsMenu.isOpen() ? actionsMenu.close() : hud.drawerMode ? (hud.toggleDrawer(null), true) : false;
      },
      actions: () => { if (hud.collapsed) hud.toggleCollapsed(); actionsMenu.toggle({ focusFirst: true }); },
      min: () => hud.toggleCollapsed(),
      top: dedup("top", () => hud.scrollToChatTop()),
      prev: dedup("prev", () => hud.navigateTurn("prev")),
      reply: dedup("reply", () => hud.navigateTurn("replyTop")),
      next: dedup("next", () => hud.navigateTurn("next")),
      triage: dedup("triage", () => hud.triggerBugTriage()),
      sprint: dedup("drawer:sprint", () => hud.toggleDrawer("sprint")),
      sprint_pause_resume: () => {
        if (!hud.sprintController) return;
        if (hud.sprintController.isRunning()) hud.sprintController.pauseSprint("Paused via Alt+P shortcut.");
        else if (hud.sprintController.hasPlanOrSeed()) hud.sprintController.resumeSprint().catch((e) => hud.showNotice(e.message, true));
      },
      yolo: () => {
        if (!hud.sprintController) return;
        const next = !hud.sprintController.yoloAutoStart;
        hud.sprintController.setYoloAutoStart(next).then(() => hud.showNotice(`⚡ YOLO Auto-Sprint ${next ? "armed" : "disarmed"}.`, false));
      },
      seed: () => hud.toggleDrawer("seed"),
      harvest: () => {
        if (hud.archiveController?.runHarvestChat) hud.archiveController.runHarvestChat().catch((e) => hud.showNotice(e.message, true));
        else actionsMenu.els.items?.harvest?.click?.();
      },
      toc: dedup("drawer:toc", () => hud.toggleDrawer("toc")),
      kv: dedup("drawer:kv", () => hud.toggleDrawer("kv")),
      restore_draft: dedup("restore_draft", () => HudActionsMenuController._restoreDraftOnHud(hud)),
      issue: dedup("issue", () => hud.triggerReportIssue().catch((e) => hud.showNotice(e.message, true))),
      snap_ui: dedup("snap_ui", () => hud.triggerUiSnapshot?.().catch?.((e) => hud.showNotice(e.message, true))),
    });
  }

  _mountOrAdoptItem(menuEl, spec, existingBtn) {
    const isAdopted = Boolean(existingBtn);
    const btn = existingBtn || this.doc.createElement("button");
    btn.type = "button";
    btn.id = spec.id;
    if (!btn.textContent) btn.textContent = spec.label;
    btn.title = spec.title;
    btn.setAttribute?.("role", "menuitem");
    btn.setAttribute?.("data-action-item", spec.key);
    btn.setAttribute?.("data-shortcut", spec.shortcut);
    this._addClass(btn, "gx-btn");
    this._addClass(btn, "gx-menu-item");
    if (btn.style) btn.style.display = "";

    btn.addEventListener("click", () => {
      this.close();
      const cb = this.callbacks[spec.key];
      if (!isAdopted && typeof cb === "function") cb();
    });
    menuEl.appendChild(btn);
    return btn;
  }

  _bindDismissAndKeyListeners() {
    const onOutsidePointer = (ev) => {
      if (!this._open || !this.els.wrap || this._eventInsideWrap(ev)) return;
      this.close();
    };
    const onKeydown = (ev) => {
      if (!this._open || !ev) return;
      if (ev.key === "Escape" || ev.code === "Escape") {
        if (ev.isTrusted === false) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        this.close({ restoreFocus: true });
        return;
      }
      if (ev.key === "ArrowDown" || ev.code === "ArrowDown") {
        ev.preventDefault?.();
        this._focusMenuOffset(1);
      } else if (ev.key === "ArrowUp" || ev.code === "ArrowUp") {
        ev.preventDefault?.();
        this._focusMenuOffset(-1);
      }
    };

    for (const target of [this.shadowRoot, this.doc].filter(Boolean)) {
      if (typeof target.addEventListener === "function") {
        target.addEventListener("click", onOutsidePointer);
        target.addEventListener("keydown", onKeydown);
        this._cleanups.push(() => {
          target.removeEventListener?.("click", onOutsidePointer);
          target.removeEventListener?.("keydown", onKeydown);
        });
      }
    }
  }

  _eventInsideWrap(ev) {
    const wrap = this.els.wrap;
    if (!wrap) return false;
    const path = typeof ev?.composedPath === "function" ? ev.composedPath() : [];
    if (Array.isArray(path) && path.includes(wrap)) return true;
    for (let cur = ev?.target || null; cur; cur = cur.parentNode || cur.parentElement || null) {
      if (cur === wrap) return true;
    }
    return false;
  }

  _focusMenuOffset(step) {
    const list = ITEM_SPECS.map((s) => this.els.items?.[s.key]).filter((b) => b && !b.disabled);
    if (list.length === 0) return;
    const activeEl = this.shadowRoot?.activeElement || this.doc?.activeElement || null;
    const curIdx = list.indexOf(activeEl);
    const nextIdx = curIdx === -1 ? 0 : (curIdx + step + list.length) % list.length;
    list[nextIdx]?.focus?.();
  }

  _syncOpenDom() {
    if (this.els.menu) this._toggleClass(this.els.menu, "open", this._open);
    if (this.els.btnActions) {
      this.els.btnActions.setAttribute?.("aria-expanded", this._open ? "true" : "false");
    }
  }

  _addClass(el, cls) {
    el.classList?.add?.(cls);
    const tokens = String(el.className || "").split(/\s+/).filter(Boolean);
    if (!tokens.includes(cls)) el.className = [...tokens, cls].join(" ");
  }

  _toggleClass(el, cls, enabled) {
    el.classList?.toggle?.(cls, Boolean(enabled));
    const tokens = String(el.className || "").split(/\s+/).filter((t) => t && t !== cls);
    if (enabled) tokens.push(cls);
    el.className = tokens.join(" ");
  }
}
