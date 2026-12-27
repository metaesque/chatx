/**
 * Route gate excluding non-chat Gemini pages from HUD chrome and polling.
 */

import { GeminiUsageScraper } from "../core/chromex/GeminiUsageScraper.js";
import { ThinkingIdleGuard } from "../core/chromex/ThinkingIdleGuard.js";
import { GemxConfig } from "./GemxConfig.js";

/** Gates GemX bootstrap to chat routes and runs passive 1-shot /usage snapshots. */
export class GemxRouteGate {
  static CHAT_ROUTE_RE = /^(?:\/u\/\d+)?\/app(?:\/|$)/i;
  static USAGE_ROUTE_RE = /^(?:\/u\/\d+)?\/usage(?:\/|$)/i;
  static DEFAULT_PASSIVE_ATTEMPTS = 4;
  static DEFAULT_PASSIVE_DELAY_MS = 500;

  /** Normalizes a full URL or path string into a clean pathname. */
  static extractPathname(urlOrPath = "") {
    const raw = String(urlOrPath || "").trim();
    if (!raw) return "";
    try {
      if (/^https?:\/\//i.test(raw)) return new URL(raw).pathname || "";
    } catch (_) {}
    const noHash = raw.split("#")[0];
    const noQuery = noHash.split("?")[0];
    return noQuery.startsWith("/") ? noQuery : `/${noQuery}`;
  }

  /** Returns true only for Gemini chat routes (/app or /u/{N}/app). */
  static isChatRoute(urlOrPath = "") {
    const pathname = GemxRouteGate.extractPathname(urlOrPath);
    return Boolean(pathname && GemxRouteGate.CHAT_ROUTE_RE.test(pathname));
  }

  /** Returns true for Gemini usage quota routes (/usage or /u/{N}/usage). */
  static isUsageRoute(urlOrPath = "") {
    const pathname = GemxRouteGate.extractPathname(urlOrPath);
    return Boolean(pathname && GemxRouteGate.USAGE_ROUTE_RE.test(pathname));
  }

  /** Parses live usage DOM via GeminiUsageScraper with HTML fallback. */
  static parseUsageDocument(doc, opts = {}) {
    if (!doc) return { ok: false, wafOrAuthBlocked: false };
    const url = String(opts.url || doc.location?.href || "");
    const accountSlot =
      opts.accountSlot !== undefined && opts.accountSlot !== null
        ? GeminiUsageScraper.extractAccountSlot(opts.accountSlot, 0)
        : GeminiUsageScraper.extractAccountSlot(url, 0);
    const parseOpts = {
      url,
      accountSlot,
      nowMs: typeof opts.nowMs === "number" ? opts.nowMs : Date.now(),
    };
    const domRes = GeminiUsageScraper.parseUsageDom(doc, parseOpts);
    if (domRes?.ok || domRes?.wafOrAuthBlocked) return domRes;
    const htmlCandidates = [
      doc.documentElement?.outerHTML,
      doc.body?.innerHTML,
    ].filter(Boolean);
    for (const html of new Set(htmlCandidates)) {
      const htmlRes = GeminiUsageScraper.parseUsageHtml(html, parseOpts);
      if (htmlRes?.ok || htmlRes?.wafOrAuthBlocked) return htmlRes;
    }
    return domRes || { ok: false, wafOrAuthBlocked: false };
  }

  /** Runs a bounded 1-shot passive /usage DOM parse and reports to background. */
  static async runPassiveUsageSnapshot(opts = {}) {
    const doc = opts.doc || globalThis.document || null;
    const win = opts.win || globalThis.window || null;
    const url = String(opts.url || win?.location?.href || opts.routePath || "");
    const routePath = String(opts.routePath || win?.location?.pathname || url);
    if (!GemxRouteGate.isUsageRoute(routePath)) {
      return { ok: false, reported: false, skipped: true, reason: "not_usage_route", snapshot: null };
    }
    const accountSlot = GeminiUsageScraper.extractAccountSlot(opts.accountSlot ?? url, 0);
    const maxAttempts = Math.max(1, Number(opts.maxAttempts) || GemxRouteGate.DEFAULT_PASSIVE_ATTEMPTS);
    const delayMs =
      opts.delayMs !== undefined
        ? Math.max(0, Number(opts.delayMs) || 0)
        : GemxRouteGate.DEFAULT_PASSIVE_DELAY_MS;
    const nowFn = typeof opts.nowFn === "function" ? opts.nowFn : () => Date.now();
    const timerFn = ThinkingIdleGuard.bindHostCallable(globalThis.setTimeout, globalThis);
    const sleepFn =
      typeof opts.sleepFn === "function"
        ? opts.sleepFn
        : (ms) => new Promise((resolve) => timerFn(resolve, ms));
    const messenger = typeof opts.runtimeMessenger === "function" ? opts.runtimeMessenger : null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const parsed = GemxRouteGate.parseUsageDocument(doc, { url, accountSlot, nowMs: nowFn() });
      if (parsed?.wafOrAuthBlocked) {
        return { ok: false, reported: false, wafOrAuthBlocked: true, accountSlot, snapshot: null, attempts: attempt };
      }
      if (parsed?.ok) {
        let response = null;
        let reported = false;
        if (messenger) {
          try {
            response = await messenger({
              type: GemxConfig.MSG.GET_QUOTA_STATUS,
              passiveSnapshot: parsed,
              accountSlot: parsed.accountSlot,
              url,
              reason: "passive_usage_page",
            });
            reported = Boolean(response?.ok !== false);
          } catch (_) {
            reported = false;
          }
        }
        return { ok: true, reported, accountSlot: parsed.accountSlot, snapshot: parsed, response, attempts: attempt };
      }
      if (attempt < maxAttempts && delayMs > 0) await sleepFn(delayMs);
    }
    return { ok: false, reported: false, accountSlot, snapshot: null, attempts: maxAttempts };
  }

  /** Handles non-chat Gemini routes without mounting HUD chrome or polling. */
  static async handleNonChatRoute(opts = {}) {
    const routePath = String(opts.routePath || opts.win?.location?.pathname || opts.url || "");
    if (GemxRouteGate.isUsageRoute(routePath)) {
      const snapRes = await GemxRouteGate.runPassiveUsageSnapshot({ ...opts, routePath });
      return { routeKind: "usage", ...snapRes };
    }
    return { ok: true, reported: false, skipped: true, routeKind: "other", snapshot: null };
  }
}
