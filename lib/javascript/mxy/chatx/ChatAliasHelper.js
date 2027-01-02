/**
 * Symbolic chat alias validation, Quick-Seed auto-bind storage, and tab resolution.
 */

/** Validates alias:<slug> targets, manages pending Seed binds, and resolves alias tabs. */
export class ChatAliasHelper {
  static ALIAS_SLUG_RE = /^[a-z][a-z0-9_.-]{0,63}$/;
  static RESERVED_TARGETS = Object.freeze([
    "current",
    "new",
    "window",
    "tab",
    "scope",
    "latest",
    "last_focused",
  ]);
  static STORAGE_KEY_PENDING_BINDS = "wmcGemxPendingAliasBinds_v1";
  static DEFAULT_PENDING_TTL_MS = 180000;
  static MAX_PENDING_ENTRIES = 24;

  /** Returns true when rawTarget uses the symbolic 'alias:<slug>' prefix. */
  static isAliasTarget(rawTarget = "") {
    return typeof rawTarget === "string" && rawTarget.trim().toLowerCase().startsWith("alias:");
  }

  /** Extracts and validates the normalized lowercase slug from 'alias:<slug>', or null. */
  static parseAliasTarget(rawTarget = "") {
    if (!ChatAliasHelper.isAliasTarget(rawTarget)) return null;
    const slug = rawTarget.trim().slice(6).trim().toLowerCase();
    if (!slug || !ChatAliasHelper.ALIAS_SLUG_RE.test(slug) || slug.includes("..")) return null;
    if (ChatAliasHelper.RESERVED_TARGETS.includes(slug)) return null;
    return slug;
  }

  /** Validates an [ATTACH] target ('new', 'current', 'window', or 'alias:<slug>'). */
  static validateAttachTarget(rawTarget = "new", validTargets = ["new", "current", "window"]) {
    if (rawTarget === undefined || rawTarget === null) {
      return { ok: true, target: "new", alias: null, error: null };
    }
    if (typeof rawTarget !== "string") {
      return {
        ok: false,
        target: null,
        alias: null,
        error: "[ATTACH] 'target' must be a string ('new', 'current', 'window', or 'alias:<slug>').",
      };
    }
    const target = rawTarget.trim().toLowerCase() || "new";
    if (validTargets.includes(target)) {
      return { ok: true, target, alias: null, error: null };
    }
    if (target.startsWith("alias:")) {
      const slug = target.slice(6).trim();
      if (!slug || !ChatAliasHelper.ALIAS_SLUG_RE.test(slug) || slug.includes("..")) {
        return {
          ok: false,
          target: null,
          alias: null,
          error:
            "Invalid [ATTACH] alias target '" +
            rawTarget +
            "'; expected 'alias:<slug>' matching [a-z][a-z0-9_.-]{0,63}.",
        };
      }
      if (ChatAliasHelper.RESERVED_TARGETS.includes(slug)) {
        return {
          ok: false,
          target: null,
          alias: null,
          error: "Reserved target '" + slug + "' cannot be used in [ATTACH] 'alias:<slug>'.",
        };
      }
      return { ok: true, target: "alias:" + slug, alias: slug, error: null };
    }
    return {
      ok: false,
      target: null,
      alias: null,
      error:
        "Invalid [ATTACH] target '" +
        target +
        "'; expected 'new', 'current', 'window', or 'alias:<slug>'.",
    };
  }

  /** Formats the primary [ATTACH] button label for new, current, or alias:<slug> targets. */
  static formatPrimaryButtonLabel(target = "new", shouldSend = false) {
    const clean = String(target || "new").trim().toLowerCase();
    if (ChatAliasHelper.isAliasTarget(clean)) {
      const slug = ChatAliasHelper.parseAliasTarget(clean) || clean.slice(6).trim();
      return shouldSend ? "🚀 Send to alias:" + slug : "📎 Stage in alias:" + slug;
    }
    if (clean === "current") {
      return shouldSend ? "🚀 Stage & Send Here" : "📎 Stage in Current Chat";
    }
    return shouldSend ? "🚀 Open New Chat & Send" : "📎 Open New Chat & Stage";
  }

  static _normalizeSlug(rawAlias = "") {
    let clean = String(rawAlias || "").trim();
    if (clean.toLowerCase().startsWith("alias:")) clean = clean.slice(6).trim();
    else if (clean.startsWith("@")) clean = clean.slice(1).trim();
    const slug = clean.toLowerCase();
    if (!slug || !ChatAliasHelper.ALIAS_SLUG_RE.test(slug) || slug.includes("..")) return null;
    if (ChatAliasHelper.RESERVED_TARGETS.includes(slug)) return null;
    return slug;
  }

  static _extractMountedChatId(urlOrScope = "") {
    const raw = String(urlOrScope || "").trim();
    if (!raw) return { chatId: "", chatScope: "" };
    let pathname = raw;
    if (/^https?:\/\//i.test(raw)) {
      try {
        pathname = new URL(raw).pathname || "";
      } catch (_) {
        pathname = raw;
      }
    }
    const m = pathname.match(/^(?:\/u\/\d+)?\/app\/([A-Za-z0-9_-]{2,128})(?:\/|$)/i);
    if (!m || !m[1]) return { chatId: "", chatScope: "" };
    const cleanScope = pathname.replace(/\/+$/, "");
    return { chatId: m[1], chatScope: cleanScope };
  }

  static async _readStorageMap(storage) {
    if (!storage || typeof storage.get !== "function") return {};
    const key = ChatAliasHelper.STORAGE_KEY_PENDING_BINDS;
    try {
      const res = await new Promise((resolve) => {
        let settled = false;
        const done = (val) => {
          if (settled) return;
          settled = true;
          resolve(val && typeof val === "object" ? val : {});
        };
        const maybe = storage.get(key, done);
        if (maybe && typeof maybe.then === "function") maybe.then(done, () => done({}));
      });
      const rawMap = res?.[key];
      return rawMap && typeof rawMap === "object" && !Array.isArray(rawMap) ? { ...rawMap } : {};
    } catch (_) {
      return {};
    }
  }

  static async _writeStorageMap(storage, mapObj) {
    if (!storage || typeof storage.set !== "function") return false;
    const payload = { [ChatAliasHelper.STORAGE_KEY_PENDING_BINDS]: mapObj || {} };
    try {
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve(true);
        };
        const maybe = storage.set(payload, done);
        if (maybe && typeof maybe.then === "function") maybe.then(done, done);
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  static _pruneMap(rawMap = {}, nowMs = Date.now()) {
    const entries = Object.entries(rawMap || {}).filter(([, rec]) => {
      if (!rec || typeof rec !== "object") return false;
      const exp = Number(rec.expiresAtMs || 0);
      return Number.isFinite(exp) && exp > nowMs && Boolean(rec.alias);
    });
    entries.sort((a, b) => Number(b[1].armedAtMs || 0) - Number(a[1].armedAtMs || 0));
    const trimmed = entries.slice(0, ChatAliasHelper.MAX_PENDING_ENTRIES);
    return Object.fromEntries(trimmed);
  }

  /** Persists a short-TTL pending alias auto-bind entry for a newly spawned tabId. */
  static async armPendingAliasBind(
    storage = globalThis.chrome?.storage?.local || null,
    {
      tabId = null,
      alias = "",
      presetId = "",
      ttlMs = ChatAliasHelper.DEFAULT_PENDING_TTL_MS,
      nowMs = Date.now(),
    } = {}
  ) {
    const slug = ChatAliasHelper._normalizeSlug(alias);
    const key = tabId !== null && tabId !== undefined && String(tabId).trim() ? String(tabId).trim() : "";
    if (!slug || !key) return null;
    const map = ChatAliasHelper._pruneMap(await ChatAliasHelper._readStorageMap(storage), nowMs);
    const entry = {
      tabId: /^\d+$/.test(key) ? Number(key) : tabId,
      alias: slug,
      presetId: String(presetId || "").trim(),
      armedAtMs: nowMs,
      expiresAtMs: nowMs + Math.max(5000, Number(ttlMs) || ChatAliasHelper.DEFAULT_PENDING_TTL_MS),
    };
    map[key] = entry;
    await ChatAliasHelper._writeStorageMap(storage, map);
    return entry;
  }

  /** Reads and optionally removes a pending alias auto-bind entry for tabId. */
  static async consumePendingAliasBind(
    storage = globalThis.chrome?.storage?.local || null,
    { tabId = null, nowMs = Date.now(), peekOnly = false } = {}
  ) {
    const key = tabId !== null && tabId !== undefined && String(tabId).trim() ? String(tabId).trim() : "";
    if (!key) return null;
    const rawMap = await ChatAliasHelper._readStorageMap(storage);
    const pruned = ChatAliasHelper._pruneMap(rawMap, nowMs);
    const hit = pruned[key] || null;
    if (hit && !peekOnly) {
      delete pruned[key];
      await ChatAliasHelper._writeStorageMap(storage, pruned);
    } else if (Object.keys(pruned).length !== Object.keys(rawMap).length) {
      await ChatAliasHelper._writeStorageMap(storage, pruned);
    }
    return hit;
  }

  /** Auto-binds a pending Seed alias via bridgeClient once tabId mounts /app/<chat_id>. */
  static async maybeBindMountedTab({
    tabId = null,
    url = "",
    chatScope = "",
    storage = globalThis.chrome?.storage?.local || null,
    bridgeClient = null,
    nowMs = Date.now(),
  } = {}) {
    const pending = await ChatAliasHelper.consumePendingAliasBind(storage, {
      tabId,
      nowMs,
      peekOnly: true,
    });
    if (!pending) return { ok: false, bound: false, reason: "no_pending_alias" };
    const mounted =
      ChatAliasHelper._extractMountedChatId(url).chatId
        ? ChatAliasHelper._extractMountedChatId(url)
        : ChatAliasHelper._extractMountedChatId(chatScope);
    if (!mounted.chatId) {
      return { ok: false, bound: false, reason: "chat_id_not_mounted", pending };
    }
    if (!bridgeClient || typeof bridgeClient.composerQueue !== "function") {
      return { ok: false, bound: false, reason: "bridge_unavailable", pending };
    }
    try {
      const res = await bridgeClient.composerQueue({
        action: "alias",
        alias: pending.alias,
        chat_id: mounted.chatId,
        chat_scope: mounted.chatScope,
        tab_id: pending.tabId,
      });
      if (!res || res.ok === false) {
        return {
          ok: false,
          bound: false,
          reason: "bridge_error",
          error: String(res?.error || "Failed to bind alias"),
          pending,
        };
      }
      await ChatAliasHelper.consumePendingAliasBind(storage, { tabId, nowMs, peekOnly: false });
      return {
        ok: true,
        bound: true,
        alias: pending.alias,
        chatId: mounted.chatId,
        chatScope: mounted.chatScope,
        tabId: pending.tabId,
        bridgeResult: res,
      };
    } catch (err) {
      return {
        ok: false,
        bound: false,
        reason: "bridge_error",
        error: String(err?.message || err),
        pending,
      };
    }
  }

  /** Resolves an alias-targeted queue item against open Gemini tabs or returns a clear error. */
  static resolveAliasTab(item = {}, openTabs = []) {
    const rawAlias =
      item?.target_alias ||
      ChatAliasHelper.parseAliasTarget(item?.target || "") ||
      ChatAliasHelper.parseAliasTarget(item?.target_selector || "") ||
      "";
    const alias = ChatAliasHelper._normalizeSlug(rawAlias) || "";
    const tabs = Array.isArray(openTabs) ? openTabs : [];
    const wantTabId = item?.resolved_tab_id ?? item?.tab_id ?? null;
    const wantScope = String(item?.chat_scope || "").trim().toLowerCase();
    const getTabId = (tb) => tb?.tab_id ?? tb?.id ?? null;

    if (wantTabId !== null && wantTabId !== undefined) {
      const byId = tabs.find((tb) => String(getTabId(tb)) === String(wantTabId));
      if (byId) return { ok: true, tabId: getTabId(byId), tab: byId, alias, error: null };
    }
    if (wantScope) {
      const byScope = tabs.find((tb) => {
        const sc = String(tb?.chat_scope || tb?.pathname || "").trim().toLowerCase();
        const url = String(tb?.url || "").trim().toLowerCase();
        return (
          sc === wantScope ||
          (wantScope.startsWith("/app/") && sc.endsWith(wantScope)) ||
          url.includes(wantScope)
        );
      });
      if (byScope) return { ok: true, tabId: getTabId(byScope), tab: byScope, alias, error: null };
    }
    const label = alias || String(item?.target_selector || item?.target || "alias");
    const scopeHint = wantScope ? " (" + wantScope + ")" : "";
    const rebindHint = alias
      ? " Open the bound chat or rebind with chatx_ctl.py alias set " + alias + " <chat_id>."
      : "";
    return {
      ok: false,
      tabId: null,
      tab: null,
      alias,
      error: "No open Gemini tab matched alias '" + label + "'" + scopeHint + "." + rebindHint,
    };
  }
}
