/**
 * Formats aborted-turn retry drafts with short-stub suppression and truthful
 * failure reason and phase-target reporting without false [FILE] claims.
 */

import { GemxConfig } from "./GemxConfig.js";
import { RefusalStrikeLedger } from "./RefusalStrikeLedger.js";

const INLINE_ERROR_CLEAN_RE =
  /^(?:an error occurred|something went wrong|i(?:'m| am) having trouble|i\s+seem\s+to\s+be\s+encountering\s+an\s+error|encountering\s+an\s+error|can\s+i\s+try\s+something\s+else|try again later)\b/i;
const GEMINI_SAID_ERROR_RE =
  /^gemini\s+said\b[\s\S]{0,160}\b(?:encounter(?:ing|ed)\s+an\s+error|an\s+error\s+occurred|something\s+went\s+wrong|can\s+i\s+try\s+something\s+else|try\s+again|having\s+trouble|couldn'?t\s+complete)\b/i;
const MODE_B_TAG_HINT_RE =
  /^\s*\[(?:(?:FILE|PATCH|APPEND):[^\]]+|READ(?::[^\]]*)?|PROBE|EXEC|SPRINT_UPDATE|SPRINT|ATTACH|MEM|TODO|REM|ADD|RFQ(?::[^\]]*)?)\]/im;

const REASON_CODE_LABELS = Object.freeze({
  EXPLICIT_ERROR: "a stream error",
  STOPPED_RESPONSE_STALL: "a server-severed stream stop",
  UNCLOSED_CAPTURE_TAG: "mid-block truncation",
  UNCLOSED_CODE_FENCE: "mid-stream code fence truncation",
  MISSING_ACTION_BAR: "an aborted stream",
  MISSING_TELEMETRY_FOOTER: "a truncated response",
});

/** Formats aborted-turn continuation drafts and suppresses short wiped pre-fence stubs. */
export class RetryDraftFormatter {
  static MIN_PRESERVED_PROSE_CHARS = 160;

  /** Returns true when text is a canned platform error or Gemini-said error stub. */
  static isCannedErrorText(rawText = "") {
    const clean = String(rawText || "").trim();
    if (!clean) return false;
    return INLINE_ERROR_CLEAN_RE.test(clean) || GEMINI_SAID_ERROR_RE.test(clean);
  }

  /** Strips leading or standalone canned error and Gemini-said stub lines from text. */
  static stripCannedErrorLines(rawText = "") {
    const lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
    const kept = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length <= 200 && RetryDraftFormatter.isCannedErrorText(trimmed)) continue;
      kept.push(line);
    }
    const joined = kept.join("\n").trim();
    return RetryDraftFormatter.isCannedErrorText(joined) ? "" : joined;
  }

  /** Returns true when rawText contains an unclosed Mode B tag or unclosed code fence. */
  static hasUnclosedModeBTag(rawText = "") {
    const clean = String(rawText || "").trim();
    if (!clean) return false;
    if (GemxConfig.hasUnclosedCodeFence(clean)) return true;
    const inspected = GemxConfig.inspectCapturePayload(clean);
    if (inspected.isCaptureBlock && inspected.allTagsClosed === false) return true;
    if (MODE_B_TAG_HINT_RE.test(clean) && !inspected.allTagsClosed) return true;
    return false;
  }

  /** Returns true when preCodeProse is a short wiped pre-fence stub without unclosed Mode B tags. */
  static isShortWipedStub(preCodeProse = "", opts = {}) {
    const clean = RetryDraftFormatter.stripCannedErrorLines(preCodeProse);
    if (!clean) return true;
    if (RefusalStrikeLedger.isRefusalText(clean)) return true;
    const explicitErr = Boolean(opts.hasExplicitStreamError);
    if (RefusalStrikeLedger.isWipedH1Stub(clean, {
      requireExplicitStreamError: true,
      hasExplicitStreamError: explicitErr,
    })) {
      return true;
    }
    if (RetryDraftFormatter.hasUnclosedModeBTag(clean)) return false;
    return clean.length < RetryDraftFormatter.MIN_PRESERVED_PROSE_CHARS;
  }

  /** Resolves a truthful human-readable failure reason from reasonLabel or reasonCode. */
  static formatFailureReason(reasonLabel = "", reasonCode = "") {
    const label = String(reasonLabel || "").trim();
    if (label) return label;
    const code = String(reasonCode || "").trim().toUpperCase();
    return REASON_CODE_LABELS[code] || "a stream interruption";
  }

  /** Resolves the exact phase-target instruction sentence for discovery, corpus, batch, or standalone turns. */
  static formatPhaseTarget({
    originalPrompt = "",
    batchId = "",
    sprintController = null,
    isStage0Discovery = undefined,
    isCorpus = undefined,
    kind = "",
  } = {}) {
    if (RefusalStrikeLedger.isStage0Discovery(originalPrompt, { sprintController, isStage0Discovery })) {
      return "Please emit the Stage-0 discovery [READ]/[PROBE] block or Turn-2 [SPRINT] manifest directly.";
    }
    const cleanBatchId = String(batchId || "").trim();
    if (cleanBatchId) return `Please emit Batch ${cleanBatchId}.`;
    if (RefusalStrikeLedger.isCorpusContext(originalPrompt, { sprintController, isCorpus, kind })) {
      return "Please emit the requested corpus output directly.";
    }
    return "Please emit the complete Mode B block directly.";
  }

  /** Builds a clean resend for short wiped stubs or a truthful continuation draft for preserved output. */
  static buildRetryDraft({
    originalPrompt = "",
    preCodeProse = "",
    thoughtSummary = "",
    batchId = "",
    refusalStub = false,
    reasonCode = "",
    reasonLabel = "",
    sprintController = null,
    isStage0Discovery = undefined,
    isCorpus = undefined,
    kind = "",
    hasExplicitStreamError = false,
  } = {}) {
    const cleanPrompt = String(originalPrompt || "").trim();
    const cleanThoughts = String(thoughtSummary || "").trim();
    const cleanBatchId = String(batchId || "").trim();
    const isRefusal = Boolean(
      refusalStub || reasonCode === "REFUSAL_STUB" || /refusal\s+stub/i.test(String(reasonLabel || ""))
    );
    if (isRefusal) {
      return RefusalStrikeLedger.formatRetryDraft(
        cleanPrompt,
        cleanBatchId ? `Please emit Batch ${cleanBatchId}.` : "",
        { sprintController, isStage0Discovery, isCorpus, kind }
      );
    }

    const explicitErr = Boolean(
      hasExplicitStreamError || reasonCode === "EXPLICIT_ERROR" || /^Stream error\b/i.test(String(reasonLabel || ""))
    );
    const cleanedProse = RetryDraftFormatter.stripCannedErrorLines(preCodeProse);
    const isShortStub = RetryDraftFormatter.isShortWipedStub(cleanedProse, { hasExplicitStreamError: explicitErr });
    const keptProse = isShortStub ? "" : cleanedProse;

    if (!cleanPrompt && !keptProse && !cleanThoughts) return "";
    if (!keptProse && !cleanThoughts) return cleanPrompt;

    const reasonText = RetryDraftFormatter.formatFailureReason(reasonLabel, reasonCode);
    const phaseTarget = RetryDraftFormatter.formatPhaseTarget({
      originalPrompt: cleanPrompt,
      batchId: cleanBatchId,
      sprintController,
      isStage0Discovery,
      isCorpus,
      kind,
    });

    if (keptProse) {
      const notice =
        `IMPORTANT: The previous attempt failed due to ${reasonText}. ` +
        "Your preserved partial output is pasted below so you can continue without redoing prior analysis. " +
        phaseTarget;
      return cleanPrompt
        ? `${cleanPrompt}\n\n---\n${notice}\n\n${keptProse}`
        : `${notice}\n\n${keptProse}`;
    }

    const thoughtNotice =
      `IMPORTANT: The previous attempt failed due to ${reasonText} after reasoning steps (${cleanThoughts}) ` +
      `before emitting final output. ${phaseTarget}`;
    return cleanPrompt ? `${cleanPrompt}\n\n---\n${thoughtNotice}` : thoughtNotice;
  }
}
