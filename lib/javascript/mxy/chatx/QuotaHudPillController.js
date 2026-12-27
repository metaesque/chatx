/**
 * Ultra-compact Top-Rail '<5h>% / <wk>%' quota badge and hover tooltip controller.
 */

import { GeminiUsageScraper } from "../core/chromex/GeminiUsageScraper.js";
import { GemxConfig } from "./GemxConfig.js";

const EXPLICIT_SLOT_RE = /\/u\/\d+(?:\/|$|\?|#)|[?&]authuser=\d+\b/i;

const QUOTA_PILL_STYLES = [
  "#gxQuotaPill.gx-quota-pill {",
  "  display: inline-flex; align-items: center; justify-content: center;",
  "  padding: 2px 6px; border-radius: 999px; font-size: 11px; font-weight: 600;",
  "  line-height: 1.25; letter-spacing: 0.01em; cursor: pointer; white-space: nowrap;",
  "  font-variant-numeric: tabular-nums; transition: opacity 120ms ease;",
  "}",
  "#gxQuotaPill.gx-quota-pill:hover { opacity: 0.92; }",
  "#gxQuotaPill.gx-quota-pill.unsampled {",
  "  background: rgba(51, 65, 85, 0.36); border: 1px solid rgba(148, 163, 184, 0.38); color: #94a3b8;",
  "}",
  "#gxQuotaPill.gx-quota-pill.green {",
  "  background: rgba(6, 95, 70, 0.34); border: 1px solid rgba(52, 211, 153, 0.58); color: #a7f3d0;",
  "}",
  "#gxQuotaPill.gx-quota-pill.amber {",
  "  background: rgba(146, 64, 14, 0.38); border: 1px solid rgba(251, 191, 36, 0.72); color: #fde68a;",
  "}",
  "#gxQuotaPill.gx-quota-pill.red {",
  "  background: rgba(153, 27, 27, 0.44); border: 1px solid rgba(248, 113, 113, 0.82); color: #fecaca;",
  "}",
  "#gxQuotaPill.gx-quota-pill.busy { opacity: 0.68; cursor: progress; }",
  ".gemx-rail.collapsed #gxQuotaPill { display: none; }",
].join("\n");

function _validPct(val) {
  const num = typeof val === "number" ? val : Number(val);
  if (val === null || val === undefined || val === "" || !Number.isFinite(num)) return null;
  if (num < 0 || num > 100) return null;
  return Math.round(num * 10) / 10;
}

function _formatExactPct(pct) {
  const v = _validPct(pct);
  if (v === null) return "--";
  return Number.isInteger(v) ? `${v}%` : `${v.toFixed(1)}%`;
}

function _formatCompactPct(pct) {
  const v = _validPct(pct);
  if (v === null) return "--";
  return `${Math.round(v)}%`;
}

/** Renders and updates the Top-Rail '<5h>% / <wk>%' Gemini usage quota badge. */
export class QuotaHudPillController {
  /** Initializes DOM handles, runtime messenger, scope resolver, and clock seam. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.runtimeMessenger = typeof opts.runtimeMessenger === "function" ? opts.runtimeMessenger : null;
    this.getPathScope =
      typeof opts.getPathScope === "function"
        ? opts.getPathScope
        : () => String(this.win?.location?.pathname || "/app");
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    this.nowFn = typeof opts.nowFn === "function" ? opts.nowFn : () => Date.now();
    this.hideUntilSampled = Boolean(opts.hideUntilSampled);

    this.pillEl = null;
    this.styleEl = null;
    this.snapshot = null;
    this._refreshInFlight = false;
    this._lastDiagnostic = "";
  }

  /** Returns Shadow-DOM CSS rules for the Top-Rail quota pill tones. */
  static getStyles() {
    return QUOTA_PILL_STYLES;
  }

  /** Classifies a quota snapshot into unsampled, green, amber, or red tone. */
  static classifyTone(snapshot = null) {
    if (!snapshot || typeof snapshot !== "object") return "unsampled";
    const fh = _validPct(snapshot.fiveHourPct ?? snapshot.five_hour_pct);
    const wk = _validPct(snapshot.weeklyPct ?? snapshot.weekly_pct);
    if (fh === null && wk === null) return "unsampled";
    const peak = Math.max(fh ?? -1, wk ?? -1);
    const redAt = GemxConfig.QUOTA?.PILL_RED_PCT ?? 90;
    const amberAt = GemxConfig.QUOTA?.PILL_AMBER_PCT ?? 75;
    if (peak >= redAt) return "red";
    if (peak >= amberAt) return "amber";
    return "green";
  }

  /** Formats remaining ms until resetAtMs into compact human countdown text. */
  static formatCountdown(resetAtMs, nowMs = Date.now()) {
    const target = Number(resetAtMs);
    if (!Number.isFinite(target) || target <= 0) return "reset unknown";
    const baseNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const diffMs = target - baseNow;
    const lagMs = GemxConfig.QUOTA?.ROLLOVER_LAG_MS ?? 61000;
    if (diffMs <= 0) {
      if (diffMs > -lagMs) {
        const lagRemSec = Math.max(1, Math.ceil((lagMs + diffMs) / 1000));
        return `rolling over (${lagRemSec}s settle)`;
      }
      return "reset due";
    }
    const totalSec = Math.ceil(diffMs / 1000);
    if (totalSec < 60) return `resets in ${totalSec}s`;
    const totalMin = Math.floor(totalSec / 60);
    if (totalMin < 60) {
      const remSec = totalSec % 60;
      return remSec > 0 && totalMin < 10
        ? `resets in ${totalMin}m ${remSec}s`
        : `resets in ${totalMin}m`;
    }
    const totalHr = Math.floor(totalMin / 60);
    const remMin = totalMin % 60;
    if (totalHr < 24) {
      return remMin > 0 ? `resets in ${totalHr}h ${remMin}m` : `resets in ${totalHr}h`;
    }
    const days = Math.floor(totalHr / 24);
    const remHr = totalHr % 24;
    return remHr > 0 ? `resets in ${days}d ${remHr}h` : `resets in ${days}d`;
  }

  /** Formats the ultra-compact '<5h>% / <wk>%' or '-- / --' badge string. */
  static formatBadgeText(snapshot = null) {
    if (!snapshot || typeof snapshot !== "object") return "-- / --";
    const fh = _validPct(snapshot.fiveHourPct ?? snapshot.five_hour_pct);
    const wk = _validPct(snapshot.weeklyPct ?? snapshot.weekly_pct);
    if (fh === null && wk === null) return "-- / --";
    return `${_formatCompactPct(fh)} / ${_formatCompactPct(wk)}`;
  }

  /** Builds the hover tooltip detailing 5h and weekly percentages and resets. */
  static formatTooltip(snapshot = null, nowMs = Date.now(), opts = {}) {
    const diag = String(opts?.diagnostic || "").trim();
    if (!snapshot || QuotaHudPillController.classifyTone(snapshot) === "unsampled") {
      return diag
        ? `Gemini usage quota: awaiting first /usage sample (${diag} · click to refresh)`
        : "Gemini usage quota: awaiting first /usage sample (click to refresh)";
    }
    const slot = GeminiUsageScraper.extractAccountSlot(
      snapshot.accountSlot ?? snapshot.account_slot ?? 0,
      0
    );
    const fhTxt = _formatExactPct(snapshot.fiveHourPct ?? snapshot.five_hour_pct);
    const wkTxt = _formatExactPct(snapshot.weeklyPct ?? snapshot.weekly_pct);
    const fhRst = QuotaHudPillController.formatCountdown(
      snapshot.fiveHourResetAt ?? snapshot.five_hour_reset_at,
      nowMs
    );
    const wkRst = QuotaHudPillController.formatCountdown(
      snapshot.weeklyResetAt ?? snapshot.weekly_reset_at,
      nowMs
    );
    const parts = [
      `Gemini Quota (/u/${slot})`,
      `5-hour window: ${fhTxt} (${fhRst})`,
      `Weekly window: ${wkTxt} (${wkRst})`,
      ...(diag ? [`Last refresh: ${diag}`] : []),
      "Click to refresh /u/" + slot + "/usage",
    ];
    return parts.join(" · ");
  }

  /** Resolves the matching /u/{N} account snapshot from a bridge quota_status map. */
  static resolveSnapshotForScope(quotaStatus = null, urlOrScope = "") {
    if (!quotaStatus || typeof quotaStatus !== "object") return null;
    const scopeStr = String(urlOrScope || "");
    const hasExplicit = EXPLICIT_SLOT_RE.test(scopeStr);
    const wantedSlot = GeminiUsageScraper.extractAccountSlot(scopeStr, 0);

    if ("fiveHourPct" in quotaStatus || "weeklyPct" in quotaStatus || "five_hour_pct" in quotaStatus) {
      const snapSlot = GeminiUsageScraper.extractAccountSlot(
        quotaStatus.accountSlot ?? quotaStatus.account_slot ?? 0,
        0
      );
      if (hasExplicit && snapSlot !== wantedSlot) return null;
      return quotaStatus;
    }

    const accounts =
      quotaStatus.accounts && typeof quotaStatus.accounts === "object"
        ? quotaStatus.accounts
        : null;
    if (accounts && accounts[String(wantedSlot)]) {
      return accounts[String(wantedSlot)];
    }
    if (hasExplicit) {
      const pri = quotaStatus.primary;
      if (pri && GeminiUsageScraper.extractAccountSlot(pri.accountSlot ?? 0, 0) === wantedSlot) {
        return pri;
      }
      return null;
    }
    return quotaStatus.primary || (accounts ? accounts["0"] || null : null);
  }

  /** Mounts Shadow-DOM styles and #gxQuotaPill onto the GemX Top Rail. */
  mount(railEl, opts = {}) {
    if (!this.doc || typeof this.doc.createElement !== "function" || !railEl) return null;
    const shadowRoot = opts.shadowRoot || null;
    if (shadowRoot && typeof shadowRoot.appendChild === "function" && !this.styleEl) {
      const st = this.doc.createElement("style");
      st.id = "gxQuotaPillStyles";
      st.textContent = QuotaHudPillController.getStyles();
      shadowRoot.appendChild(st);
      this.styleEl = st;
    }
    if (!this.pillEl) {
      const btn = this.doc.createElement("button");
      btn.type = "button";
      btn.id = "gxQuotaPill";
      btn.className = "gx-btn gx-quota-pill unsampled";
      btn.addEventListener("click", (ev) => {
        ev?.stopPropagation?.();
        this.refreshNow().catch(() => {});
      });
      this.pillEl = btn;
    }
    const beforeEl = opts.beforeEl || null;
    if (beforeEl && beforeEl.parentNode === railEl && typeof railEl.insertBefore === "function") {
      railEl.insertBefore(this.pillEl, beforeEl);
    } else if (typeof railEl.appendChild === "function") {
      railEl.appendChild(this.pillEl);
    }
    this._renderDom();
    return this.pillEl;
  }

  /** Applies snapshot state and refreshes #gxQuotaPill text, tone, and tooltip. */
  updateSnapshot(snapshot = null) {
    if (snapshot && typeof snapshot === "object") {
      const tone = QuotaHudPillController.classifyTone(snapshot);
      this.snapshot = tone === "unsampled" ? null : { ...snapshot };
      if (this.snapshot) this._lastDiagnostic = "";
    } else {
      this.snapshot = null;
    }
    this._renderDom();
    return this.snapshot;
  }

  /** Extracts and applies the scoped quota snapshot from GET /status data. */
  syncFromBridgeStatus(statusData = null, urlOrScope = "") {
    const scope = urlOrScope || this.getPathScope();
    const rawQuota = statusData?.quota_status ?? statusData;
    const resolved = QuotaHudPillController.resolveSnapshotForScope(rawQuota, scope);
    if (!resolved) {
      if (this.snapshot && EXPLICIT_SLOT_RE.test(String(scope || ""))) {
        const curSlot = GeminiUsageScraper.extractAccountSlot(this.snapshot.accountSlot ?? 0, 0);
        const wantSlot = GeminiUsageScraper.extractAccountSlot(scope, 0);
        if (curSlot !== wantSlot) this.updateSnapshot(null);
      } else {
        this._renderDom();
      }
      return this.snapshot;
    }
    if (
      this.snapshot &&
      this.snapshot.accountSlot === resolved.accountSlot &&
      (Number(this.snapshot.sampledAt) || 0) > (Number(resolved.sampledAt) || 0)
    ) {
      this._renderDom();
      return this.snapshot;
    }
    return this.updateSnapshot(resolved);
  }

  /** Requests cached or initial lazy quota status from the MV3 service worker. */
  async loadInitialSnapshot() {
    if (!this.runtimeMessenger) return null;
    const chatScope = this.getPathScope();
    try {
      const res = await this.runtimeMessenger({
        type: GemxConfig.MSG.GET_QUOTA_STATUS,
        chatScope,
        url: String(this.win?.location?.href || ""),
        refreshIfEmpty: true,
        wait: true,
      });
      if (res?.snapshot) return this.updateSnapshot(res.snapshot);
      if (res?.quota_status) {
        const synced = this.syncFromBridgeStatus(res.quota_status, chatScope);
        if (synced) return synced;
      }
      if (res?.quota_status?.last_error || res?.error) {
        this._lastDiagnostic = String(res?.quota_status?.last_error || res?.error);
        this._renderDom();
      }
    } catch (err) {
      this._lastDiagnostic = err?.message || String(err);
      this._renderDom();
    }
    return this.snapshot;
  }

  /** Triggers an explicit single-leader /u/{N}/usage refresh on pill click. */
  async refreshNow() {
    if (!this.runtimeMessenger || this._refreshInFlight) return this.snapshot;
    this._refreshInFlight = true;
    this._renderDom();
    try {
      const chatScope = this.getPathScope();
      const slot = GeminiUsageScraper.extractAccountSlot(
        String(this.win?.location?.href || chatScope),
        0
      );
      const res = await this.runtimeMessenger({
        type: GemxConfig.MSG.REFRESH_QUOTA_STATUS,
        chatScope,
        url: String(this.win?.location?.href || ""),
        force: true,
      });
      if (res?.snapshot && QuotaHudPillController.classifyTone(res.snapshot) !== "unsampled") {
        return this.updateSnapshot(res.snapshot);
      }
      if (res?.quota_status) {
        const synced = this.syncFromBridgeStatus(res.quota_status, chatScope);
        if (synced && res.ok !== false) return synced;
      }
      if (res && res.ok === false) {
        if (res.wafBlocked) {
          this._lastDiagnostic = "WAF cooldown active";
          this.onNotify?.("Quota refresh paused while Google WAF cooldown is active.", true);
        } else if (res.authOrParseBlocked) {
          this._lastDiagnostic = `sign-in required on /u/${slot}/usage`;
          this.onNotify?.(`Quota refresh blocked: sign-in required on /u/${slot}/usage.`, true);
        } else {
          this._lastDiagnostic = String(res.error || "no usage percentages found");
          this.onNotify?.(`Quota refresh could not read /u/${slot}/usage (${this._lastDiagnostic}).`, true);
        }
      }
      return this.snapshot;
    } catch (err) {
      this._lastDiagnostic = err?.message || String(err);
      this.onNotify?.(`Quota refresh failed: ${this._lastDiagnostic}`, true);
      return this.snapshot;
    } finally {
      this._refreshInFlight = false;
      this._renderDom();
    }
  }

  _renderDom() {
    if (!this.pillEl) return;
    const nowMs = this.nowFn();
    const tone = QuotaHudPillController.classifyTone(this.snapshot);
    const busySuffix = this._refreshInFlight ? " busy" : "";
    this.pillEl.className = `gx-btn gx-quota-pill ${tone}${busySuffix}`;
    this.pillEl.textContent = QuotaHudPillController.formatBadgeText(this.snapshot);
    this.pillEl.title = QuotaHudPillController.formatTooltip(this.snapshot, nowMs, {
      diagnostic: this._lastDiagnostic,
    });
    this.pillEl.setAttribute?.("data-quota-tone", tone);
    this.pillEl.setAttribute?.("aria-busy", this._refreshInFlight ? "true" : "false");
    if (this._lastDiagnostic) {
      this.pillEl.setAttribute?.("data-quota-diagnostic", this._lastDiagnostic);
    } else if (typeof this.pillEl.removeAttribute === "function") {
      this.pillEl.removeAttribute("data-quota-diagnostic");
    } else {
      this.pillEl.setAttribute?.("data-quota-diagnostic", "");
    }
    if (this.pillEl.style) {
      this.pillEl.style.display = this.hideUntilSampled && tone === "unsampled" ? "none" : "";
    }
  }
}
