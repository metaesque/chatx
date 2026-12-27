/** Pins '<proj>: Sprint <ID>' onto document.title for macOS F3 Expose and syncs Turn-1 sidebar titles. */

const CHAT_ID_RE = /\/app\/([A-Za-z0-9_.-]{4,128})(?:\/|$)/i;
const MSG_RENAME_CHAT_SIDEBAR = "GEMX_RENAME_CHAT_SIDEBAR";

/** Maintains a resilient document.title pin and one-shot Turn-1 sidebar rename per sprint chat. */
export class SprintTitlePin {
  /** Initializes document, window, observer factory, and optional sidebar rename delegates. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.runtimeMessenger = typeof opts.runtimeMessenger === "function" ? opts.runtimeMessenger : null;
    this.renameSidebarFn = typeof opts.renameSidebarFn === "function" ? opts.renameSidebarFn : null;
    this.MutationObserverCtor =
      opts.MutationObserverCtor || this.win?.MutationObserver || globalThis.MutationObserver || null;
    this.pinnedTitle = "";
    this._previousTitle = null;
    this._observer = null;
    this._pagehideHandler = null;
    this._disposed = false;
    this._applying = false;
    this._syncedSidebarKeys = new Set();
    this._inFlightSidebarKeys = new Set();
  }

  /** Formats canonical '<primary_project>: Sprint <sprint_id>' from a sprint plan, state, or string. */
  static formatTitle(planOrTitle = null) {
    if (typeof planOrTitle === "string") {
      return planOrTitle.replace(/[`\u2014\u2013]/g, "").replace(/\s+/g, " ").trim();
    }
    const src = planOrTitle?.plan && typeof planOrTitle.plan === "object" ? planOrTitle.plan : planOrTitle;
    if (!src || typeof src !== "object") return "";
    const rawTargets = Array.isArray(src.target_projects)
      ? src.target_projects
      : Array.isArray(src.targetProjects)
      ? src.targetProjects
      : [];
    const firstProj =
      rawTargets.map((p) => String(p || "").trim()).find((p) => p && p.toLowerCase() !== "config") || "";
    const proj =
      String(src.primary_project || src.primaryProject || firstProj || "workspace")
        .replace(/[`\u2014\u2013]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase() || "workspace";
    const sid = String(src.sprint_id || src.sprintId || src.authoritativeSprintId || "")
      .replace(/[`\u2014\u2013]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return sid ? `${proj}: Sprint ${sid}` : "";
  }

  /** Extracts the lowercase Gemini chat_id from a URL or pathname, or empty string. */
  static extractChatId(urlOrPath = "") {
    const m = String(urlOrPath || "").trim().match(CHAT_ID_RE);
    return m && m[1] ? m[1].toLowerCase() : "";
  }

  _resolveChatId(explicitChatId = "") {
    const explicit = String(explicitChatId || "").trim().toLowerCase();
    if (explicit) return explicit;
    const raw = this.win?.location?.pathname || this.win?.location?.href || this.doc?.location?.pathname || "";
    return SprintTitlePin.extractChatId(raw);
  }

  _applyTitleToDoc(title) {
    if (!this.doc || !title) return false;
    if (this._previousTitle === null && typeof this.doc.title === "string") {
      this._previousTitle = this.doc.title;
    }
    if (this.doc.title === title) return true;
    this._applying = true;
    try {
      this.doc.title = title;
      const titleEl = this.doc.querySelector?.("head > title, title") || null;
      if (titleEl && titleEl.textContent !== title) titleEl.textContent = title;
    } finally {
      this._applying = false;
    }
    return true;
  }

  _bindPagehide() {
    if (this._disposed || this._pagehideHandler || typeof this.win?.addEventListener !== "function") return;
    this._pagehideHandler = () => {
      this.dispose();
    };
    this.win.addEventListener("pagehide", this._pagehideHandler, { once: true });
  }

  _detachPagehide() {
    if (!this._pagehideHandler) return;
    const fn = this._pagehideHandler;
    this._pagehideHandler = null;
    try {
      this.win?.removeEventListener?.("pagehide", fn);
    } catch (_) {}
  }

  _ensureObserver() {
    if (this._disposed) return;
    this._bindPagehide();
    if (this._observer || !this.doc || typeof this.MutationObserverCtor !== "function") return;
    const target =
      this.doc.querySelector?.("head > title, title") ||
      this.doc.head ||
      this.doc.documentElement ||
      null;
    if (!target) return;
    const obs = new this.MutationObserverCtor(() => {
      if (this._disposed || this._applying || !this.pinnedTitle) return;
      if (this.doc && this.doc.title !== this.pinnedTitle) {
        this._applyTitleToDoc(this.pinnedTitle);
      }
    });
    obs.observe(target, { childList: true, subtree: true, characterData: true });
    this._observer = obs;
  }

  /** Pins '<proj>: Sprint <ID>' onto document.title and guards against SPA title resets. */
  pin(planOrTitle = null) {
    if (this._disposed) return { pinned: false, title: "" };
    const title = SprintTitlePin.formatTitle(planOrTitle);
    if (!title) return { pinned: false, title: "" };
    this.pinnedTitle = title;
    const applied = this._applyTitleToDoc(title);
    this._ensureObserver();
    return { pinned: applied, title };
  }

  /** Re-asserts the pinned document.title if Gemini's SPA overwrote it. */
  ensurePinned() {
    if (this._disposed || !this.pinnedTitle) return false;
    return this._applyTitleToDoc(this.pinnedTitle);
  }

  /** Releases the title observer and optionally restores the prior document.title. */
  unpin(opts = {}) {
    this._detachPagehide();
    if (this._observer) {
      try { this._observer.disconnect(); } catch (_) {}
      this._observer = null;
    }
    const prev = this._previousTitle;
    this.pinnedTitle = "";
    this._previousTitle = null;
    if (opts.restorePrevious === true && this.doc && typeof prev === "string") {
      this._applying = true;
      try { this.doc.title = prev; } finally { this._applying = false; }
    }
    return true;
  }

  /** Idempotently tears down the title observer and pagehide listener on unload. */
  dispose(opts = {}) {
    if (this._disposed) return false;
    this._disposed = true;
    this.unpin(opts);
    this._syncedSidebarKeys.clear();
    this._inFlightSidebarKeys.clear();
    return true;
  }

  /** Triggers an idempotent Turn-1 sidebar chat rename once /app/<chat_id> is mounted. */
  async syncSidebarTitleOnce(planOrTitle = null, opts = {}) {
    const title = SprintTitlePin.formatTitle(planOrTitle || this.pinnedTitle);
    const chatId = this._resolveChatId(opts.chatId || opts.chat_id || "");
    if (!title) return { ok: false, skipped: true, reason: "empty_title", chatId, title: "" };
    if (!chatId) return { ok: false, pending: true, reason: "chat_id_pending", chatId: "", title };

    const dedupKey = `${chatId}::${title}`;
    if (!opts.force && (this._syncedSidebarKeys.has(dedupKey) || this._inFlightSidebarKeys.has(dedupKey))) {
      return { ok: true, skipped: true, renamed: false, reason: "already_synced", chatId, title };
    }
    this._inFlightSidebarKeys.add(dedupKey);
    try {
      let res = null;
      if (this.renameSidebarFn) {
        res = await this.renameSidebarFn({ title, chatId, stepDelayMs: opts.stepDelayMs });
      } else if (typeof this.win?.__WMC_GEMINI_RUNTIME__?.renameChatInSidebar === "function") {
        res = await this.win.__WMC_GEMINI_RUNTIME__.renameChatInSidebar(
          { title, chatId, stepDelayMs: opts.stepDelayMs },
          this.doc
        );
      } else if (this.runtimeMessenger) {
        res = await this.runtimeMessenger({
          type: MSG_RENAME_CHAT_SIDEBAR,
          title,
          chatId,
          ...(Number.isFinite(Number(opts.stepDelayMs)) ? { stepDelayMs: Number(opts.stepDelayMs) } : {}),
        });
      } else {
        return { ok: false, renamed: false, reason: "rename_unavailable", chatId, title };
      }
      const ok = Boolean(res?.ok || res?.renamed || res?.alreadyCanonical);
      if (ok) this._syncedSidebarKeys.add(dedupKey);
      return { ok, renamed: Boolean(res?.renamed), skipped: false, chatId, title, result: res };
    } catch (err) {
      return { ok: false, renamed: false, reason: err?.message || "rename_error", chatId, title };
    } finally {
      this._inFlightSidebarKeys.delete(dedupKey);
    }
  }

  /** Pins document.title and triggers Turn-1 sidebar title sync for an active sprint. */
  async syncForSprint(planOrState = null, opts = {}) {
    const pinRes = this.pin(planOrState);
    if (!pinRes.pinned) return { ...pinRes, sidebar: { ok: false, skipped: true, reason: "empty_title" } };
    const sidebar = opts.syncSidebar === false
      ? { ok: false, skipped: true, reason: "disabled" }
      : await this.syncSidebarTitleOnce(pinRes.title, opts);
    return { ...pinRes, sidebar };
  }
}
