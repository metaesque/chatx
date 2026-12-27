/**
 * Compact top-rail CSS and '$'-truncated Sprint button formatter for GemX HUD.
 */

const COMPACT_RAIL_STYLES = [
  ".gemx-rail { gap: 3px; padding: 3px 5px; }",
  "#gxDot { margin: 0 1px 0 0; }",
  "#gxBand { padding: 1px 4px; margin: 0; }",
  "#gxTurnLbl { padding: 0 2px; margin: 0; }",
  "#gxBtnTop, #gxBtnPrev, #gxBtnReply, #gxBtnNext { background: transparent; border: 0; box-shadow: none; padding: 1px 2px; min-width: 0; line-height: 1.1; }",
  "#gxBtnTop:hover, #gxBtnPrev:hover, #gxBtnReply:hover, #gxBtnNext:hover { background: rgba(148, 163, 184, 0.16); }",
  "#gxBtnSprint { max-width: 170px; overflow: hidden; text-overflow: clip; white-space: nowrap; }",
  ".gemx-drawer-hdr, .gemx-drawer-hdr-bar { flex-wrap: wrap; }",
  "#gxKvAutoAttachWrap { display: inline-flex !important; }",
].join("\n");

/** Provides compact top-rail styles and '$'-truncated Sprint rail button formatting. */
export class HudTopRailCompactHelper {
  static DEFAULT_SPRINT_LABEL_MAX_CHARS = 22;
  static MIN_SPRINT_LABEL_MAX_CHARS = 4;
  static TRUNCATE_MARKER = "$";

  /** Returns compact Shadow-DOM CSS for borderless nav arrows and tight rail spacing. */
  static getCompactRailStyles() {
    return COMPACT_RAIL_STYLES;
  }

  /** Caps a top-rail Sprint label with single-char '$' truncation and full title. */
  static formatCompactSprintLabel(
    rawLabel = "",
    maxChars = HudTopRailCompactHelper.DEFAULT_SPRINT_LABEL_MAX_CHARS
  ) {
    const clean = String(rawLabel || "").replace(/\s+/g, " ").trim();
    const rawLimit = Number(maxChars);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(HudTopRailCompactHelper.MIN_SPRINT_LABEL_MAX_CHARS, Math.floor(rawLimit))
      : HudTopRailCompactHelper.DEFAULT_SPRINT_LABEL_MAX_CHARS;
    if (!clean || clean.length <= limit) {
      return { text: clean, fullTitle: clean, truncated: false, maxChars: limit };
    }
    const head = clean.slice(0, limit - 1).trimEnd();
    return {
      text: `${head}${HudTopRailCompactHelper.TRUNCATE_MARKER}`,
      fullTitle: clean,
      truncated: true,
      maxChars: limit,
    };
  }

  /** Applies '$'-truncated text and full batch hover tooltip onto #gxBtnSprint. */
  static applyCompactSprintButton(btnEl, rawLabel = "", opts = {}) {
    const formatted = HudTopRailCompactHelper.formatCompactSprintLabel(rawLabel, opts.maxChars);
    const fullBatchTitle = String(opts.batchTitle || formatted.fullTitle || "").replace(/\s+/g, " ").trim();
    const explicitTooltip = String(opts.fullTooltip || "").trim();
    const suffix = String(opts.tooltipSuffix || "").trim();
    let tooltip = explicitTooltip;
    if (!tooltip) {
      if (fullBatchTitle && suffix) tooltip = `${fullBatchTitle} — ${suffix}`;
      else tooltip = fullBatchTitle || suffix;
    } else if (fullBatchTitle && !tooltip.includes(fullBatchTitle)) {
      tooltip = `${fullBatchTitle} — ${tooltip}`;
    }

    if (btnEl) {
      btnEl.textContent = formatted.text;
      if (tooltip) btnEl.title = tooltip;
      if (typeof btnEl.setAttribute === "function") {
        btnEl.setAttribute("data-full-label", formatted.fullTitle);
        btnEl.setAttribute("data-truncated", formatted.truncated ? "1" : "0");
      }
    }
    return { ...formatted, tooltip };
  }
}
