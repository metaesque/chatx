const MODAL_STYLES = [
  ".gx-shortcut-backdrop { display: none; position: fixed; inset: 0; background: rgba(2, 6, 23, 0.62); z-index: 2147483647; align-items: center; justify-content: center; padding: 16px; }",
  ".gx-shortcut-backdrop.open { display: flex; }",
  ".gx-shortcut-modal { width: min(640px, 94vw); max-height: 82vh; display: flex; flex-direction: column; border-radius: 10px; background: rgba(15, 23, 42, 0.99); border: 1px solid rgba(148, 163, 184, 0.36); box-shadow: 0 18px 42px rgba(2, 6, 23, 0.78); color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 12px; overflow: hidden; }",
  ".gx-shortcut-hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px; border-bottom: 1px solid rgba(148, 163, 184, 0.22); }",
  ".gx-shortcut-search-bar { padding: 8px 14px; border-bottom: 1px solid rgba(148, 163, 184, 0.16); }",
  "#gxShortcutSearch { width: 100%; box-sizing: border-box; padding: 6px 10px; border-radius: 6px; border: 1px solid rgba(148, 163, 184, 0.35); background: rgba(30, 41, 59, 0.92); color: #f8fafc; font-size: 12px; outline: none; }",
  "#gxShortcutSearch:focus { border-color: #60a5fa; }",
  ".gx-shortcut-body { overflow-y: auto; padding: 8px 14px 12px; }",
  ".gx-kbd { display: inline-block; padding: 1px 6px; border-radius: 4px; background: rgba(51, 65, 85, 0.85); border: 1px solid rgba(148, 163, 184, 0.38); color: #e2e8f0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; white-space: nowrap; }",
].join("\n");

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** Renders the searchable Keyboard Shortcuts modal and dispatches guarded GemX hotkeys. */
export class HudShortcutModal {
  static DEFAULT_SHORTCUTS = Object.freeze([
    { id: "shortcuts", keys: "? / Alt+Shift+/", category: "Rail & Menus", label: "Shortcuts (?)", description: "Toggle Keyboard Shortcuts reference modal" },
    { id: "actions", keys: "Alt+A", category: "Rail & Menus", label: "Actions", description: "Toggle compact Actions dropdown menu" },
    { id: "min", keys: "Alt+M", category: "Rail & Menus", label: "Collapse Rail", description: "Collapse or expand the GemX top rail" },
    { id: "escape", keys: "Escape", category: "Rail & Menus", label: "Close Overlay", description: "Close open shortcut modal, Actions menu, or drawer" },
    { id: "top", keys: "Alt+Home", category: "Navigation", label: "Scroll Top", description: "Scroll to very top of chat" },
    { id: "prev", keys: "Alt+Up", category: "Navigation", label: "Previous Turn", description: "Jump to current or previous prompt at 72px" },
    { id: "reply", keys: "Alt+R", category: "Navigation", label: "Jump Reply", description: "Jump to current or next model reply at 72px" },
    { id: "next", keys: "Alt+Down", category: "Navigation", label: "Next Turn", description: "Jump to next turn prompt at 72px" },
    { id: "sprint", keys: "Alt+S", category: "Sprint & Triage", label: "Sprint", description: "Toggle Safe-Branch Sprint drawer" },
    { id: "sprint_pause_resume", keys: "Alt+P", category: "Sprint & Triage", label: "Pause / Resume Sprint", description: "Pause running Auto-Sprint or resume paused sprint" },
    { id: "yolo", keys: "Alt+Y", category: "Sprint & Triage", label: "YOLO Toggle", description: "Toggle YOLO Turn-0 Auto-Sprint arming" },
    { id: "triage", keys: "Alt+B", category: "Sprint & Triage", label: "Triage", description: "Stage Track A / Track B scientific bug-triage prompt" },
    { id: "seed", keys: "Alt+G", category: "Actions Menu", label: "Seed", description: "Toggle 3-Tier Quick-Seed Launcher drawer" },
    { id: "harvest", keys: "Alt+H", category: "Actions Menu", label: "Harvest", description: "Harvest and archive full chat transcript via hodo" },
    { id: "toc", keys: "Alt+T", category: "Actions Menu", label: "TOC", description: "Toggle Turn Table of Contents drawer" },
    { id: "kv", keys: "Alt+K", category: "Actions Menu", label: "KV", description: "Toggle KV-Cache, Token Stats, and Thinking drawer" },
    { id: "restore_draft", keys: "Alt+Z", category: "Actions Menu", label: "Restore Draft", description: "Cycle and restore rescued drafts into Gemini composer" },
    { id: "issue", keys: "Alt+Shift+B", category: "Actions Menu", label: "Issue", description: "Record diagnostic issue bundle via hodo" },
    { id: "snap_ui", keys: "Alt+Shift+D", category: "Composer & Diagnostics", label: "UI Snapshot", description: "Save sanitized UI anomaly DOM snapshot" },
    { id: "send_override", keys: "Alt+Shift+Enter", category: "Composer & Diagnostics", label: "Send Override", description: "Send Anyway on picker toast or override stream lock" },
    { id: "composer_send", keys: "Cmd/Ctrl+Enter", category: "Composer & Diagnostics", label: "Send Prompt", description: "Submit prompt in Gemini composer" },
  ]);

  /** Initializes shortcut definitions, action handlers, DOM references, and modal state. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.shadowRoot = opts.shadowRoot || null;
    this.shortcuts = Array.isArray(opts.shortcuts) && opts.shortcuts.length > 0
      ? opts.shortcuts.slice()
      : HudShortcutModal.DEFAULT_SHORTCUTS.slice();
    this.handlers = opts.handlers && typeof opts.handlers === "object" ? { ...opts.handlers } : {};
    this.els = { backdrop: null, modal: null, searchInput: null, closeBtn: null, tbody: null };
    this._open = false;
    this._query = "";
    this._stylesMounted = false;
    this._removeKeyListener = null;
  }

  /** Returns Shadow-DOM CSS rules for the Keyboard Shortcuts modal backdrop, search bar, and table. */
  static getStyles() {
    return MODAL_STYLES;
  }

  /** Returns true when eventOrTarget originates inside .ql-editor, input, textarea, or contenteditable. */
  static isEditableTarget(eventOrTarget, doc = null) {
    const candidates = [];
    if (eventOrTarget && typeof eventOrTarget.composedPath === "function") {
      const path = eventOrTarget.composedPath();
      if (Array.isArray(path)) candidates.push(...path);
    }
    if (eventOrTarget?.target) candidates.push(eventOrTarget.target);
    else if (eventOrTarget && typeof eventOrTarget === "object" && "tagName" in eventOrTarget) {
      candidates.push(eventOrTarget);
    }
    if (doc?.activeElement) {
      candidates.push(doc.activeElement);
      if (doc.activeElement.shadowRoot?.activeElement) {
        candidates.push(doc.activeElement.shadowRoot.activeElement);
      }
    }
    for (const startNode of candidates) {
      if (HudShortcutModal._nodeChainIsEditable(startNode)) return true;
    }
    return false;
  }

  /** Updates registered shortcut action callbacks dynamically. */
  setHandlers(nextHandlers = {}) {
    if (nextHandlers && typeof nextHandlers === "object") {
      Object.assign(this.handlers, nextHandlers);
    }
    return this;
  }

  /** Returns true when the Keyboard Shortcuts modal is currently visible. */
  isOpen() {
    return Boolean(this._open);
  }

  /** Filters shortcut entries matching query across keys, category, widget label, and description. */
  filterShortcuts(query = "") {
    const clean = String(query || "").trim().toLowerCase();
    if (!clean) return this.shortcuts.slice();
    return this.shortcuts.filter((s) => {
      const hay = `${s.keys} ${s.category} ${s.label} ${s.description}`.toLowerCase();
      return hay.includes(clean);
    });
  }

  /** Mounts the isolated Keyboard Shortcuts modal inside hostEl and optionally attaches keydown listener. */
  mount(hostEl, opts = {}) {
    if (!this.doc || typeof this.doc.createElement !== "function" || !hostEl) return this.els;
    if (opts.shadowRoot) this.shadowRoot = opts.shadowRoot;
    if (this.shadowRoot && !this._stylesMounted && typeof this.shadowRoot.appendChild === "function") {
      const styleEl = this.doc.createElement("style");
      styleEl.textContent = HudShortcutModal.getStyles();
      this.shadowRoot.appendChild(styleEl);
      this._stylesMounted = true;
    }

    const backdrop = this.doc.createElement("div");
    backdrop.className = "gx-shortcut-backdrop";
    backdrop.id = "gxShortcutBackdrop";
    backdrop.addEventListener("click", (ev) => {
      if (ev?.target === backdrop) this.close();
    });

    const modal = this.doc.createElement("div");
    modal.className = "gx-shortcut-modal";
    modal.id = "gxShortcutModal";
    modal.setAttribute?.("role", "dialog");
    modal.setAttribute?.("aria-modal", "true");
    modal.setAttribute?.("aria-label", "GemX Keyboard Shortcuts");

    const hdr = this.doc.createElement("div");
    hdr.className = "gx-shortcut-hdr";
    const title = this.doc.createElement("strong");
    title.id = "gxShortcutTitle";
    title.textContent = "GemX Keyboard Shortcuts";
    const closeBtn = this.doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "gx-btn";
    closeBtn.id = "gxBtnCloseShortcuts";
    closeBtn.textContent = "✕";
    closeBtn.title = "Close Keyboard Shortcuts (Escape)";
    closeBtn.addEventListener("click", () => this.close());
    hdr.appendChild(title);
    hdr.appendChild(closeBtn);

    const searchBar = this.doc.createElement("div");
    searchBar.className = "gx-shortcut-search-bar";
    const searchInput = this.doc.createElement("input");
    searchInput.type = "search";
    searchInput.id = "gxShortcutSearch";
    searchInput.setAttribute?.("placeholder", "Filter shortcuts by key, widget, or action...");
    searchInput.addEventListener("input", () => {
      this._query = String(searchInput.value || "");
      this._renderRows();
    });
    searchBar.appendChild(searchInput);

    const body = this.doc.createElement("div");
    body.className = "gx-shortcut-body";
    const tbl = this.doc.createElement("table");
    tbl.className = "gx-tbl";
    const thead = this.doc.createElement("thead");
    const hTr = this.doc.createElement("tr");
    for (const col of ["Shortcut", "Category", "Widget", "Action"]) {
      const th = this.doc.createElement("th");
      th.textContent = col;
      hTr.appendChild(th);
    }
    thead.appendChild(hTr);
    const tbody = this.doc.createElement("tbody");
    tbody.id = "gxShortcutTbody";
    tbl.appendChild(thead);
    tbl.appendChild(tbody);
    body.appendChild(tbl);

    modal.appendChild(hdr);
    modal.appendChild(searchBar);
    modal.appendChild(body);
    backdrop.appendChild(modal);
    hostEl.appendChild(backdrop);

    this.els = { backdrop, modal, searchInput, closeBtn, tbody };
    this._renderRows();
    if (opts.installKeys !== false) this.installKeyListener(opts.keyTarget || this.win || this.doc);
    return this.els;
  }

  /** Opens the Keyboard Shortcuts modal, resets any stale filter query, and focuses search input. */
  open() {
    if (!this.els.backdrop) return false;
    this._open = true;
    this._query = "";
    if (this.els.searchInput) this.els.searchInput.value = "";
    this._renderRows();
    this._toggleBackdrop(true);
    this.els.searchInput?.focus?.();
    return true;
  }

  /** Closes the Keyboard Shortcuts modal cleanly. */
  close() {
    if (!this._open && !this.els.backdrop?.classList?.contains?.("open")) return false;
    this._open = false;
    this._toggleBackdrop(false);
    return true;
  }

  /** Toggles the Keyboard Shortcuts modal between open and closed states. */
  toggle() {
    return this._open ? !this.close() : this.open();
  }

  /** Processes a keydown event for ?, Alt+Shift+/, Escape, and registered widget/menu hotkeys. */
  handleKeydown(ev) {
    if (!ev || ev.defaultPrevented || ev.isComposing) return false;
    const key = String(ev.key || "");
    const code = String(ev.code || "");
    const noCtrlMeta = !ev.ctrlKey && !ev.metaKey;

    if (noCtrlMeta && ev.altKey && ev.shiftKey && (code === "Slash" || key === "?" || key === "/" || key === "\u00bf")) {
      this._consume(ev);
      this.toggle();
      return true;
    }

    if (key === "Escape" || code === "Escape") {
      if (this._open) {
        this._consume(ev);
        this.close();
        return true;
      }
      if (typeof this.handlers.escape === "function") {
        const closedAny = Boolean(this.handlers.escape(ev));
        if (closedAny) this._consume(ev);
        return closedAny;
      }
      return false;
    }

    if (noCtrlMeta && !ev.altKey && (key === "?" || (ev.shiftKey && code === "Slash"))) {
      if (HudShortcutModal.isEditableTarget(ev, this.doc)) return false;
      this._consume(ev);
      this.toggle();
      return true;
    }

    const actionId = HudShortcutModal._matchActionShortcut(ev);
    if (actionId && typeof this.handlers[actionId] === "function") {
      this._consume(ev);
      this.handlers[actionId](ev);
      return true;
    }
    return false;
  }

  /** Installs a single global keydown listener onto target and returns its cleanup function. */
  installKeyListener(target = this.win || this.doc) {
    this.destroy();
    if (!target || typeof target.addEventListener !== "function") return () => {};
    const bound = (ev) => this.handleKeydown(ev);
    target.addEventListener("keydown", bound);
    this._removeKeyListener = () => target.removeEventListener?.("keydown", bound);
    return this._removeKeyListener;
  }

  /** Detaches any installed global keydown listener and closes the modal. */
  destroy() {
    if (typeof this._removeKeyListener === "function") {
      try { this._removeKeyListener(); } catch (_) {}
      this._removeKeyListener = null;
    }
  }

  static _nodeChainIsEditable(startNode) {
    for (let cur = startNode; cur; cur = cur.parentElement || cur.parentNode || cur.host || null) {
      const tag = String(cur.tagName || "").toUpperCase();
      if (EDITABLE_TAGS.has(tag) || tag === "RICH-TEXTAREA") return true;
      const cls = String(cur.className || cur.getAttribute?.("class") || "");
      if (cur.classList?.contains?.("ql-editor") || /(?:^|\s)ql-editor(?:\s|$)/.test(cls)) return true;
      if (cur.isContentEditable === true) return true;
      const ce = typeof cur.getAttribute === "function" ? cur.getAttribute("contenteditable") : null;
      if (ce !== null && ce !== undefined && String(ce).toLowerCase() !== "false") return true;
      const role = String(cur.getAttribute?.("role") || "").toLowerCase();
      if (role === "textbox") return true;
    }
    return false;
  }

  static _matchActionShortcut(ev) {
    if (ev.ctrlKey || ev.metaKey || !ev.altKey) return null;
    const key = String(ev.key || "");
    const code = String(ev.code || "");
    if (ev.shiftKey) {
      if (code === "KeyB" || key.toUpperCase() === "B") return "issue";
      if (code === "KeyD" || key.toUpperCase() === "D") return "snap_ui";
      return null;
    }
    if (key === "Home" || code === "Home") return "top";
    if (key === "ArrowUp" || code === "ArrowUp") return "prev";
    if (key === "ArrowDown" || code === "ArrowDown") return "next";
    const letterMap = {
      A: "actions", B: "triage", G: "seed", H: "harvest", K: "kv",
      M: "min", P: "sprint_pause_resume", R: "reply", S: "sprint", T: "toc", Y: "yolo", Z: "restore_draft",
    };
    const fromCode = code.startsWith("Key") && code.length === 4 ? code.slice(3).toUpperCase() : "";
    const macLetter = key === "\u03a9" ? "Z" : "";
    const letter = fromCode || macLetter || (key.length === 1 ? key.toUpperCase() : "");
    return letterMap[letter] || null;
  }

  _consume(ev) {
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    ev.stopPropagation?.();
  }

  _toggleBackdrop(open) {
    const bd = this.els.backdrop;
    if (!bd) return;
    bd.classList?.toggle?.("open", Boolean(open));
    const tokens = String(bd.className || "").split(/\s+/).filter((t) => t && t !== "open");
    if (open) tokens.push("open");
    bd.className = tokens.join(" ");
  }

  _renderRows() {
    const tbody = this.els.tbody;
    if (!tbody || !this.doc) return;
    if (Array.isArray(tbody.children)) tbody.children.length = 0;
    tbody.textContent = "";

    const rows = this.filterShortcuts(this._query);
    if (rows.length === 0) {
      const tr = this.doc.createElement("tr");
      const td = this.doc.createElement("td");
      td.setAttribute?.("colspan", "4");
      td.textContent = "No matching shortcuts.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const item of rows) {
      const tr = this.doc.createElement("tr");
      tr.setAttribute?.("data-shortcut-id", item.id);
      const tdKey = this.doc.createElement("td");
      const kbd = this.doc.createElement("span");
      kbd.className = "gx-kbd";
      kbd.textContent = item.keys;
      tdKey.appendChild(kbd);

      const tdCat = this.doc.createElement("td");
      tdCat.textContent = item.category;
      const tdLbl = this.doc.createElement("td");
      tdLbl.textContent = item.label;
      const tdDesc = this.doc.createElement("td");
      tdDesc.textContent = item.description;

      for (const cell of [tdKey, tdCat, tdLbl, tdDesc]) tr.appendChild(cell);
      tbody.appendChild(tr);
    }
  }
}
