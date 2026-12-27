/** Policy governing fail-open interactive sends vs strict YOLO picker verification. */

import { GemxConfig } from "./GemxConfig.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";

const STRICT_OUTBOUND_KINDS = new Set([
  "batch_step",
  "seed",
  "part_continue",
  "missing_files",
  "oo_trim",
  "repair",
  "handoff",
]);

const STRICT_ROLES = new Set(["batch", "seed", "blueprint"]);
const EMPTY_PILL_RE = /^(?:none|none detected|picker ui unverified)$/i;

/** Evaluates when UNVERIFIED_PICKER_UI may fail-open on interactive non-YOLO sends. */
export class InteractivePickerFailOpenPolicy {
  /** Returns true when an explicit /{model} or cross-family model switch was requested. */
  static hasExplicitModelSwitch(pickerReq = null, sendCtx = null) {
    const req = pickerReq && typeof pickerReq === "object" ? pickerReq : {};
    const ctx = sendCtx && typeof sendCtx === "object" ? sendCtx : {};
    if (req.allowFamilySwitch === true) return true;
    const reqModel = String(req.model || "").trim();
    if (reqModel && req.allowFamilySwitch !== false && req.implicitModel !== true) return true;
    if (ctx.allowFamilySwitch === true || ctx.allow_family_switch === true) return true;
    if (String(ctx.model || ctx.targetModel || "").trim()) return true;
    const promptText = String(ctx.prompt || ctx.promptText || "");
    const slash = promptText ? ModelTierExecutionHelper.parseHomeRowHeader(promptText) : null;
    return Boolean(slash && slash.model);
  }

  /** Returns true when sendCtx represents an interactive non-YOLO chat send. */
  static isInteractiveNonYolo(sendCtx = null) {
    const ctx = sendCtx && typeof sendCtx === "object" ? sendCtx : {};
    if (ctx.isSprintTurn === true || ctx.isYolo === true || ctx.strictPicker === true) return false;
    if (ctx.forcePickerReselect === true) return false;
    if (ctx.startSprintDiscovery === true || ctx.start_sprint_discovery === true) return false;
    if (ctx.freshTab === true || ctx.freshChat === true) return false;
    if (ctx.seedSprintState || ctx.seedDiscoveryState) return false;
    if (ctx.isBatch === true || ctx.isBatchStep === true || ctx.isSeed === true || ctx.isBlueprint === true) return false;
    const target = String(ctx.target || "").trim().toLowerCase();
    if (target === "new" || target === "window") return false;
    const mode = String(ctx.autonomyMode || ctx.autonomy_mode || "").trim().toLowerCase();
    if (mode === "yolo") return false;
    const msgType = String(ctx.type || "").trim();
    if (msgType === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF || msgType === GemxConfig.MSG.LAUNCH_SEED_SPRINT) return false;
    const outKind = String(ctx.outboundKind || "").trim().toLowerCase();
    if (STRICT_OUTBOUND_KINDS.has(outKind)) return false;
    const role = String(ctx.role || "").trim().toLowerCase();
    return !STRICT_ROLES.has(role);
  }

  /** Returns true when picker diagnostics confirm a model pill is visibly mounted. */
  static hasMountedModelPill(thinkRes = null, sendCtx = null) {
    const res = thinkRes && typeof thinkRes === "object" ? thinkRes : {};
    const ctx = sendCtx && typeof sendCtx === "object" ? sendCtx : {};
    const diag = res.diagnostics && typeof res.diagnostics === "object" ? res.diagnostics : {};
    if (res.pillMounted === false || diag.pillMounted === false) return false;
    if (res.pillMounted === true || diag.pillMounted === true) return true;
    const pillText = String(res.pillText ?? diag.pillText ?? ctx.pillText ?? "").trim();
    if (pillText && !EMPTY_PILL_RE.test(pillText)) return true;
    const sum = String(res.activeSummary || "").trim();
    return Boolean(sum && !EMPTY_PILL_RE.test(sum));
  }

  /** Always returns false so UNVERIFIED_PICKER_UI holds prompts unsent in quotaToast. */
  static shouldFailOpen(_pickerReq = null, _thinkRes = null, _sendCtx = null) {
    return false;
  }

  /** Formats pillText, menuFound, and activeSlot diagnostics into a concise detail tag. */
  static formatDiagnosticsSuffix(thinkRes = null) {
    const res = thinkRes && typeof thinkRes === "object" ? thinkRes : {};
    const diag = res.diagnostics && typeof res.diagnostics === "object" ? res.diagnostics : {};
    const pillText = String(res.pillText ?? diag.pillText ?? res.activeSummary ?? "none").trim() || "none";
    const menuFound = Boolean(res.menuFound ?? diag.menuFound ?? false);
    const activeSlot = String(res.activeSlot ?? diag.activeSlot ?? "0");
    return `[pillText='${pillText}', menuFound=${menuFound}, activeSlot=${activeSlot}]`;
  }

  /** Builds a non-blocking warning message when an interactive send proceeds fail-open. */
  static formatUnverifiedWarning(pickerReq = null, thinkRes = null, sendCtx = null) {
    const req = pickerReq && typeof pickerReq === "object" ? pickerReq : {};
    const ctx = sendCtx && typeof sendCtx === "object" ? sendCtx : {};
    const gear = String(req.gear || ctx.gear || "HIGH").trim().toUpperCase();
    const res = thinkRes && typeof thinkRes === "object" ? thinkRes : {};
    const diagObj = res.diagnostics && typeof res.diagnostics === "object" ? res.diagnostics : {};
    const rawPill = String(res.pillText ?? diagObj.pillText ?? res.activeSummary ?? "").trim();
    const mounted = InteractivePickerFailOpenPolicy.hasMountedModelPill(res, ctx);
    const pillScope = mounted && rawPill && !EMPTY_PILL_RE.test(rawPill) ? `on ${rawPill}` : "(no mounted pill detected)";
    const diag = InteractivePickerFailOpenPolicy.formatDiagnosticsSuffix(res);
    return `Warning: [${gear}] picker unverified ${pillScope}; sent interactive prompt without model switch ${diag}`;
  }

  /** Evaluates a background stage-and-send picker result into strict hold metadata. */
  static evaluateStageResult(pickerReq = null, thinkRes = null, sendCtx = null) {
    const res = thinkRes && typeof thinkRes === "object" ? thinkRes : {};
    const req = pickerReq && typeof pickerReq === "object" ? pickerReq : {};
    const diagObj = res.diagnostics && typeof res.diagnostics === "object" ? res.diagnostics : {};
    const diagFields = {
      pillText: String(res.pillText ?? diagObj.pillText ?? ""),
      pillMounted: Boolean(res.pillMounted ?? diagObj.pillMounted ?? false),
      menuFound: Boolean(res.menuFound ?? diagObj.menuFound ?? false),
      activeSlot: String(res.activeSlot ?? diagObj.activeSlot ?? "0"),
    };
    if (InteractivePickerFailOpenPolicy.shouldFailOpen(req, res, sendCtx)) {
      return {
        failOpen: true,
        warning: InteractivePickerFailOpenPolicy.formatUnverifiedWarning(req, res, sendCtx),
        ...diagFields,
      };
    }
    const isBusy = res.statusCode === GemxConfig.PICKER_STATUS.EDITOR_BUSY;
    const tgtLbl = req.model ? `${req.model} [${req.gear}]` : `[${req.gear || "HIGH"}]`;
    const diagSuffix = InteractivePickerFailOpenPolicy.formatDiagnosticsSuffix(res);
    const fallback = isBusy
      ? `Gemini tab is busy (${res.pageState || "STREAMING"}) while requesting ${tgtLbl}.`
      : `Could not verify thinking effort ${tgtLbl} ${diagSuffix}.`;
    const rawMsg = String(res.logMsg || "").trim();
    const detailMsg = rawMsg
      ? (isBusy || rawMsg.includes("pillText=") ? rawMsg : `${rawMsg} ${diagSuffix}`)
      : fallback;
    return {
      failOpen: false,
      isBusy,
      statusCode: res.statusCode || GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
      pageState: res.pageState || GemxConfig.PAGE_STATES.IDLE,
      quotaDowngraded: isBusy ? false : Boolean(res.quotaDowngraded),
      activeSummary: String(res.activeSummary || ""),
      logMsg: detailMsg,
      error: detailMsg,
      ...diagFields,
    };
  }

  /** Evaluates an in-tab manual pre-send guard failure for fail-open submission. */
  static evaluateBootstrapGuardFailure(res = null, { gear = "HIGH", promptText = "", isSprintRunning = false } = {}) {
    const req = { gear: String(gear || "HIGH").trim().toUpperCase(), model: "", allowFamilySwitch: false };
    const ctx = { prompt: String(promptText || ""), isSprintTurn: Boolean(isSprintRunning) };
    const rawStatus = String(res?.statusCode || "").trim().toUpperCase();
    const normRes =
      res && typeof res === "object" && !rawStatus && res.verified !== true && res.quotaDowngraded !== true && res.quotaGearLocked !== true
        ? { ...res, statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI }
        : res;
    if (!InteractivePickerFailOpenPolicy.shouldFailOpen(req, normRes, ctx)) {
      return { failOpen: false, warning: "" };
    }
    return {
      failOpen: true,
      warning: InteractivePickerFailOpenPolicy.formatUnverifiedWarning(req, normRes, ctx),
    };
  }

  /** Normalizes a relay, injector, or card send response for fail-open warning handling. */
  static normalizeRelayOrInjectorOutcome(resp = null, sendCtx = null) {
    const res = resp && typeof resp === "object" ? resp : {};
    const warning = String(res.pickerWarning || res.warning || "").trim();
    if (res.failOpenUnverified === true) {
      return {
        failOpen: true,
        sent: Boolean(res.sent ?? res.ok),
        warning: warning || InteractivePickerFailOpenPolicy.formatUnverifiedWarning(null, res, sendCtx),
      };
    }
    const req = { gear: sendCtx?.gear || "", model: sendCtx?.model || "", allowFamilySwitch: Boolean(sendCtx?.allowFamilySwitch) };
    if (InteractivePickerFailOpenPolicy.shouldFailOpen(req, res, sendCtx)) {
      return {
        failOpen: true,
        sent: Boolean(res.sent),
        warning: warning || InteractivePickerFailOpenPolicy.formatUnverifiedWarning(req, res, sendCtx),
      };
    }
    return { failOpen: false, sent: Boolean(res.sent), warning: "" };
  }

  /** Formats a concise non-blocking warning notice for Read or Probe card auto-sends. */
  static formatCardNotice(kind = "READ", resp = null, sendCtx = null) {
    const norm = InteractivePickerFailOpenPolicy.normalizeRelayOrInjectorOutcome(resp, sendCtx);
    if (!norm.failOpen) return "";
    const tag = String(kind || "READ").trim().toUpperCase();
    return `[${tag}] Sent cleanly (fail-open): ${norm.warning}`;
  }
}
