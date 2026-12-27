/** Synchronizes HUD toast inert visibility, test-log provenance, and abort-toast dismissals. */

import { SelectionGuard } from "./SelectionGuard.js";

const ABORT_DISMISS_STORAGE_KEY = "wmcGemxDismissedAbortToasts_v1";
const MAX_DISMISSED_ABORTS = 32;
const NEW_CHAT_ROOT_SCOPE_RE = /^(?:\/u\/\d+)?\/app$/;

/** Coordinates HUD toast inert/visible transitions, test-log provenance, and abort dismissals. */
export class HudToastSurfaceHelper {
  static ABORT_DISMISS_STORAGE_KEY = ABORT_DISMISS_STORAGE_KEY;
  static MAX_DISMISSED_ABORTS = MAX_DISMISSED_ABORTS;

  /** Synchronizes SelectionGuard inert/aria-hidden state with the visible class on el. */
  static setToastVisible(el, visible, doc = globalThis.document) {
    if (!el || typeof el !== "object") return false;
    const show = Boolean(visible);
    SelectionGuard.syncAriaHiddenWithInert(el, !show, doc);
    if (typeof el.classList?.toggle === "function") {
      el.classList.toggle("visible", show);
    } else if (show) {
      el.classList?.add?.("visible");
    } else {
      el.classList?.remove?.("visible");
    }
    return show;
  }

  /** Returns true when #gxTestToast should stay visible for halted or post-sprint test failures. */
  static shouldKeepTestFailureToast(hud, opts = {}) {
    if (!hud || typeof hud !== "object") return false;
    if (
      opts?.force === true ||
      opts?.explicitUserDismiss === true ||
      opts?.userDismiss === true ||
      opts?.clearForActiveRepair === true ||
      opts?.passingTest === true
    ) {
      return false;
    }
    const incoming = opts?.meta && typeof opts.meta === "object" ? opts.meta : null;
    if (incoming && (incoming.ok === true || incoming.acknowledged === true)) return false;
    const meta = hud.pendingFailedTestMeta || incoming || null;
    if (!meta || typeof meta !== "object") return false;
    if (meta.ok === true || meta.acknowledged === true) return false;
    const sc = opts?.sprintController || opts?.ctrl || hud.sprintController || null;
    const st = sc?.state || null;
    const status = String(st?.status || "").trim().toUpperCase();
    const isRunning = Boolean(
      sc?.isRunning?.() ||
        status === "RUNNING" ||
        status === "STREAMING" ||
        status === "DISCOVERING" ||
        status === "TESTING" ||
        status === "APPLYING"
    );
    if (isRunning) return false;
    const isHalted =
      status.startsWith("HALTED") ||
      status === "PAUSED_TESTS" ||
      (status.startsWith("PAUSED") &&
        Boolean(
          st?.inTestRepair ||
            st?.failedTestGate ||
            /\b(?:test(?:s|\s+gate)?|unittest|pytest)\b/i.test(String(st?.statusDetail || st?.lastError || ""))
        ));
    if (isHalted) return true;
    const isPostSprintOrIdle =
      status === "COMPLETED" ||
      status === "AWAITING_MANUAL_ACTIONS" ||
      status === "STOPPED" ||
      status === "IDLE";
    return Boolean(isPostSprintOrIdle && meta.ok === false && meta.acknowledged !== true);
  }

  /** Lazily mounts and toggles the 1-click Dump Picker DOM snapshot button inside quotaToast. */
  static syncQuotaDumpDomButton(hud, isUnverified = false) {
    const toast = hud?.els?.quotaToast || null;
    if (!toast || typeof toast !== "object") return null;
    let btn = hud.els.btnDumpPickerDom || hud.shadow?.getElementById?.("gxBtnDumpPickerDom") || null;
    const show = Boolean(isUnverified);
    if (!btn && show && hud.doc && typeof hud.doc.createElement === "function") {
      btn = hud.doc.createElement("button");
      btn.type = "button";
      btn.className = "gx-btn";
      btn.id = "gxBtnDumpPickerDom";
      btn.textContent = "Dump Picker DOM";
      btn.title = "Capture sanitized picker DOM snapshot via /ui-snapshot";
      btn.addEventListener?.("click", () => {
        if (typeof hud.triggerUiSnapshot !== "function") return;
        Promise.resolve(hud.triggerUiSnapshot({ reason: "unverified_picker_ui" })).catch((err) => {
          hud.showNotice?.(`Dump Picker DOM error: ${err?.message || err}`, true);
        });
      });
      const dismissBtn = hud.els.btnDismissQuota || null;
      if (dismissBtn && dismissBtn.parentNode === toast && typeof toast.insertBefore === "function") {
        toast.insertBefore(btn, dismissBtn);
      } else {
        toast.appendChild?.(btn);
      }
      hud.els.btnDumpPickerDom = btn;
    }
    if (btn) {
      btn.hidden = !show;
      if (btn.style) btn.style.display = show ? "" : "none";
      btn.setAttribute?.("aria-hidden", show ? "false" : "true");
    }
    return btn;
  }

  /** Normalizes a Gemini URL or pathname into a trimmed chat scope without trailing slashes. */
  static normalizeChatScope(rawScope = "", fallbackPath = "/app") {
    const raw = String(rawScope || "").trim();
    if (!raw) return String(fallbackPath || "/app").replace(/\/+$/, "") || "/app";
    let pathOnly = raw;
    if (/^https?:\/\//i.test(raw)) {
      try {
        pathOnly = new URL(raw).pathname || "/app";
      } catch (_) {
        pathOnly = raw;
      }
    }
    const clean = pathOnly.split(/[?#]/)[0].replace(/\/+$/, "");
    return clean || "/app";
  }

  /** Merges pendingFailedTestMeta provenance with live pathname and bridge session defaults. */
  static resolveTestLogProvenance(meta = null, liveCtx = {}) {
    const m = meta && typeof meta === "object" ? meta : {};
    const ctx = liveCtx && typeof liveCtx === "object" ? liveCtx : {};
    const bridgeCtx =
      ctx.bridge && typeof ctx.bridge.sessionContext === "object" && ctx.bridge.sessionContext
        ? ctx.bridge.sessionContext
        : {};
    const rawLivePath = String(
      ctx.pathname || ctx.livePathname || ctx.win?.location?.pathname || ctx.doc?.location?.pathname || ""
    ).trim();
    const livePath = rawLivePath ? HudToastSurfaceHelper.normalizeChatScope(rawLivePath) : "";
    const metaScopeRaw = String(m.chat_scope || m.chatScope || "").trim();
    const metaScope = metaScopeRaw ? HudToastSurfaceHelper.normalizeChatScope(metaScopeRaw) : "";
    const ctxScopeRaw = String(ctx.chat_scope || ctx.chatScope || bridgeCtx.chat_scope || "").trim();
    const ctxScope = ctxScopeRaw ? HudToastSurfaceHelper.normalizeChatScope(ctxScopeRaw) : "";
    const promotedLive = Boolean(livePath && !NEW_CHAT_ROOT_SCOPE_RE.test(livePath));
    const chatScope =
      metaScope && (!NEW_CHAT_ROOT_SCOPE_RE.test(metaScope) || !promotedLive)
        ? metaScope
        : livePath || ctxScope || metaScope || "/app";
    const sessionId = String(
      m.session_id || m.sessionId || ctx.session_id || ctx.sessionId || bridgeCtx.session_id || ""
    ).trim();
    const rawTabId = m.tab_id ?? m.tabId ?? ctx.tab_id ?? ctx.tabId ?? bridgeCtx.tab_id ?? null;
    const tabId = Number.isInteger(Number(rawTabId)) && Number(rawTabId) > 0 ? Number(rawTabId) : null;
    const rawRunId = m.test_run_id ?? m.testRunId ?? ctx.test_run_id ?? ctx.testRunId ?? null;
    const testRunId = Number.isFinite(Number(rawRunId)) && Number(rawRunId) > 0 ? Number(rawRunId) : null;
    const rawMtime = m.mtime ?? ctx.mtime ?? null;
    const mtime = Number.isFinite(Number(rawMtime)) && Number(rawMtime) > 0 ? Number(rawMtime) : null;
    return {
      ...(sessionId ? { session_id: sessionId } : {}),
      ...(tabId !== null ? { tab_id: tabId } : {}),
      chat_scope: chatScope,
      ...(testRunId !== null ? { test_run_id: testRunId } : {}),
      ...(mtime !== null ? { mtime } : {}),
    };
  }

  /** Builds a canonical per-chat abort dismissal key from chatScope and turnNumber. */
  static buildAbortDismissKey(chatScope = "/app", turnNumber = 1) {
    const scope = HudToastSurfaceHelper.normalizeChatScope(chatScope);
    const tNum = Math.max(1, Number(turnNumber) || 1);
    return `${scope}#t${tNum}`;
  }

  /** Loads persisted (chatScope, turnNumber) abort-toast dismissal entries from sessionStore. */
  static loadDismissedAborts(sessionStore = globalThis.sessionStorage) {
    const out = new Map();
    if (!sessionStore || typeof sessionStore.getItem !== "function") return out;
    try {
      const raw = sessionStore.getItem(ABORT_DISMISS_STORAGE_KEY);
      if (!raw) return out;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (k && k.includes("#t")) out.set(String(k), Number(v) || 1);
        }
      }
    } catch (_) {}
    return out;
  }

  /** Persists bounded (chatScope, turnNumber) abort-toast dismissal entries into sessionStore. */
  static saveDismissedAborts(entriesMap, sessionStore = globalThis.sessionStorage) {
    if (!sessionStore || typeof sessionStore.setItem !== "function") return false;
    try {
      const pairs = entriesMap instanceof Map ? Array.from(entriesMap.entries()) : Object.entries(entriesMap || {});
      const trimmed = pairs.slice(Math.max(0, pairs.length - MAX_DISMISSED_ABORTS));
      sessionStore.setItem(ABORT_DISMISS_STORAGE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
      return true;
    } catch (_) {
      return false;
    }
  }

  /** Returns true when the abort toast for (chatScope, turnNumber) was dismissed in sessionStore. */
  static isAbortDismissed(chatScope = "/app", turnNumber = 1, sessionStore = globalThis.sessionStorage) {
    const key = HudToastSurfaceHelper.buildAbortDismissKey(chatScope, turnNumber);
    return HudToastSurfaceHelper.loadDismissedAborts(sessionStore).has(key);
  }

  /** Persists dismissal of the abort toast for (chatScope, turnNumber) in sessionStore. */
  static markAbortDismissed(chatScope = "/app", turnNumber = 1, sessionStore = globalThis.sessionStorage) {
    const key = HudToastSurfaceHelper.buildAbortDismissKey(chatScope, turnNumber);
    const map = HudToastSurfaceHelper.loadDismissedAborts(sessionStore);
    map.set(key, Date.now());
    HudToastSurfaceHelper.saveDismissedAborts(map, sessionStore);
    return key;
  }

  /** Migrates persisted root /app abort dismissals onto a promoted /app/<id> chat scope. */
  static migrateAbortDismissScope(prevScope = "/app", nextScope = "/app", sessionStore = globalThis.sessionStorage) {
    const normPrev = HudToastSurfaceHelper.normalizeChatScope(prevScope);
    const normNext = HudToastSurfaceHelper.normalizeChatScope(nextScope);
    if (normPrev === normNext || !NEW_CHAT_ROOT_SCOPE_RE.test(normPrev) || !normNext.startsWith(normPrev + "/")) {
      return false;
    }
    const map = HudToastSurfaceHelper.loadDismissedAborts(sessionStore);
    let moved = false;
    for (const [k, v] of Array.from(map.entries())) {
      if (k.startsWith(normPrev + "#t")) {
        const targetKey = normNext + k.slice(k.indexOf("#t"));
        if (!map.has(targetKey)) map.set(targetKey, v);
        map.delete(k);
        moved = true;
      }
    }
    if (moved) HudToastSurfaceHelper.saveDismissedAborts(map, sessionStore);
    return moved;
  }
}
