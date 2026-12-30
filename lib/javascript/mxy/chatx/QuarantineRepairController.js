/** Computes 422 quarantine metrics, monotonic YOLO gates, & repair prompts. */

import { GemxConfig } from "./GemxConfig.js";
import { SprintEntropyBatchAdvisor } from "./SprintEntropyBatchAdvisor.js";
import { SprintOoTrimHelper } from "./SprintOoTrimHelper.js";
import { PromptCatalog } from "../core/prompts/PromptCatalog.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";

const QUARANTINE_FILES_PREFIX_RE =
  /^(?:tasks|todo)\/data\/\.quarantine(?:\.prev)?\/(?:[^/]+\/)?files\//i;
const QUARANTINE_META_NAMES = new Set([
  "raw_capture.txt",
  "errors.txt",
  "manifest.json",
  "channels.json",
  "latest",
]);

/** Evaluates monotonic 422 repair progress and dispatches Mode B fix prompts. */
export class QuarantineRepairController {
  static SEND_FIX_BUTTON_LABEL = "[Send Error to Fix]";
  static MAX_YOLO_MONOTONIC_ATTEMPTS = 3;

  static MAX_YOLO_AUTO_REPAIR_ATTEMPTS = 3;
  static ENABLE_QUARANTINE_OVERLAY = false;

  static _normalizeDiagnosticText(rawText = "") {
    return String(rawText || "")
      .replace(/(?:tasks|todo)\/data\/\.quarantine(?:\.prev)?\/(?:[^/\s]+\/)?files\//gi, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  static _unwrapWorkspaceRelPath(rawPath = "") {
    let clean = SprintPlanReducer.normalizeRelPath(String(rawPath || "").trim());
    if (!clean) return "";
    clean = clean.replace(QUARANTINE_FILES_PREFIX_RE, "");
    if (!clean || clean.startsWith("tasks/data/.quarantine")) return "";
    const leaf = (clean.split("/").pop() || "").toLowerCase();
    if (QUARANTINE_META_NAMES.has(leaf)) return "";
    return SprintPlanReducer.isSafeRelPath(clean) ? clean : "";
  }

  static _parseLineExcessFromText(rawMessage = "") {
    const msg = String(rawMessage || "");
    if (!msg) return 0;
    const mSpan = msg.match(/(\d+)\s*(?:physical\s+)?lines?\s*\([^)]*?(?:max|ceiling|limit|ratchet|cap)[:\s]+(\d+)/i);
    if (mSpan) {
      const actual = Number(mSpan[1]) || 0, cap = Number(mSpan[2]) || 0;
      if (cap >= 90 && actual > cap) return actual - cap;
    }
    const mExceed = msg.match(/(?:exceeds|above|over)\s+(\d+)[-\s]*line[^0-9]{0,28}\((\d+)\s*(?:physical\s+)?lines?\)/i);
    if (mExceed) {
      const cap = Number(mExceed[1]) || 0, actual = Number(mExceed[2]) || 0;
      if (cap >= 90 && actual > cap) return actual - cap;
    }
    const mBy = msg.match(/\b(?:exceeds|over|grew)[^.\n]{0,40}?\bby\s+(\d+)\s+(?:net\s+|physical\s+)?lines?\b/i);
    if (mBy && Number(mBy[1]) > 0) return Number(mBy[1]);
    const mCmp = msg.match(/\b(\d+)\s*L?\s*(?:>|\/)\s*(\d+)\s*L?\b/);
    if (mCmp) {
      const actual = Number(mCmp[1]) || 0, cap = Number(mCmp[2]) || 0;
      if ((cap === 110 || cap >= 750) && actual > cap) return actual - cap;
    }
    return 0;
  }

  /** Extracts workspace-relative target paths from quarantine state and block. */
  static extractTargetPaths(blockState = {}, block = null) {
    const st = blockState && typeof blockState === "object" ? blockState : {};
    const out = [];
    const addCandidate = (cand) => {
      const rel = QuarantineRepairController._unwrapWorkspaceRelPath(cand);
      if (rel && !out.includes(rel)) out.push(rel);
    };
    for (const err of Array.isArray(st.quarantineErrors) ? st.quarantineErrors : []) {
      addCandidate(err?.rel_path);
      addCandidate(err?.jump_path);
      const msgMatch = String(err?.message || "").match(
        /\b([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:py|js|mjs|cjs|json|md|markdown))\b/
      );
      if (msgMatch) addCandidate(msgMatch[1]);
    }
    for (const p of Array.isArray(block?.patchPaths) ? block.patchPaths : []) addCandidate(p);
    for (const p of Array.isArray(block?.filePaths) ? block.filePaths : []) addCandidate(p);
    return out;
  }

  /** Computes a canonical quarantine error signature without run paths. */
  static computeErrorSignature(diagInput = {}, block = null) {
    const src = diagInput && typeof diagInput === "object" ? diagInput : {};
    if (typeof src.errorSignature === "string" && src.errorSignature.trim()) {
      return src.errorSignature.trim();
    }
    const rawErrors = Array.isArray(src.quarantineErrors)
      ? src.quarantineErrors
      : Array.isArray(src.errors)
      ? src.errors
      : [];
    if (rawErrors.length > 0) {
      return rawErrors
        .map((err) => {
          const loc =
            QuarantineRepairController._unwrapWorkspaceRelPath(err?.rel_path || err?.jump_path) ||
            QuarantineRepairController._normalizeDiagnosticText(err?.rel_path || err?.jump_path || "raw_capture.txt");
          const ln = Math.max(1, Number(err?.line) || 1);
          const msg = QuarantineRepairController._normalizeDiagnosticText(err?.message || "validation_error");
          return `${loc}:${ln}:${msg}`;
        })
        .join("\n");
    }
    const fallback = QuarantineRepairController._normalizeDiagnosticText(src.error || src.badgeText || "");
    if (!fallback) return "";
    const firstTarget = (block?.patchPaths?.[0] || block?.filePaths?.[0] || "").trim();
    return firstTarget ? `${firstTarget}:${fallback}` : fallback;
  }

  /** Escalates MED or LOW repair gear to HIGH on repair attempt 2+. */
  static resolveRepairGear(attempt = 1, baseGear = "MED") {
    const clean = String(baseGear || "MED").trim().toUpperCase();
    const norm = ["XHIGH", "HIGH", "MED", "LOW"].includes(clean) ? clean : "MED";
    if (Math.max(1, Math.trunc(Number(attempt) || 1)) >= 2 && (norm === "MED" || norm === "LOW")) {
      return "HIGH";
    }
    return norm;
  }

  /** Returns true while YOLO 422 auto-repair suppresses Emacs pauses. */
  static shouldSuppressEmacsPause({
    autonomyMode = "yolo",
    attempt = 1,
    maxAttempts = QuarantineRepairController.MAX_YOLO_AUTO_REPAIR_ATTEMPTS,
    duplicateSignature = false,
  } = {}) {
    const isYolo = String(autonomyMode || "yolo").trim().toLowerCase() !== "manual";
    if (!isYolo || duplicateSignature) return false;
    const cleanAttempt = Math.max(1, Math.trunc(Number(attempt) || 1));
    const cap = Math.max(1, Math.trunc(Number(maxAttempts) || QuarantineRepairController.MAX_YOLO_AUTO_REPAIR_ATTEMPTS));
    return cleanAttempt <= cap;
  }

  /** Extracts errorCount, excessLines, targetPaths, and errorSignature. */
  static extractDiagnosticMetrics(diagInput = {}, block = null) {
    const src = diagInput && typeof diagInput === "object" ? diagInput : {};
    const rawErrors = Array.isArray(src.quarantineErrors)
      ? src.quarantineErrors
      : Array.isArray(src.errors)
      ? src.errors
      : [];
    const qInfo = src.quarantineInfo || src.quarantine || {};
    const fallbackErrText = String(src.error || src.badgeText || "").trim();
    const numberedLines = fallbackErrText
      ? fallbackErrText.split("\n").filter((ln) => /^\s*\d+\.\s+\S/.test(ln))
      : [];
    const errorCount =
      rawErrors.length > 0
        ? rawErrors.length
        : Math.max(Number(qInfo?.error_count) || 0, numberedLines.length, fallbackErrText ? 1 : 0);

    let excessLines = 0;
    for (const err of rawErrors) {
      const directExcess = Number(err?.excess_lines);
      const actual = Number(err?.actual_lines ?? err?.lines);
      const cap = Number(err?.max_lines ?? err?.ceiling);
      if (Number.isFinite(directExcess) && directExcess > 0) {
        excessLines += Math.trunc(directExcess);
      } else if (Number.isFinite(actual) && Number.isFinite(cap) && cap > 0 && actual > cap) {
        excessLines += Math.trunc(actual - cap);
      } else {
        excessLines += QuarantineRepairController._parseLineExcessFromText(err?.message || "");
      }
    }
    if (rawErrors.length === 0 && fallbackErrText) {
      excessLines += QuarantineRepairController._parseLineExcessFromText(fallbackErrText);
    }
    const targetPaths = QuarantineRepairController.extractTargetPaths(
      { quarantineErrors: rawErrors, quarantineInfo: qInfo },
      block
    );
    const errorSignature = QuarantineRepairController.computeErrorSignature(src, block);
    return { errorCount, excessLines, targetPaths, errorSignature };
  }

  /** Returns true when currentMetrics strictly improves on baselineMetrics. */
  static hasStrictMonotonicReduction(baselineMetrics = null, currentMetrics = null) {
    if (!baselineMetrics || !currentMetrics) return false;
    const baseErr = Math.max(0, Math.trunc(Number(baselineMetrics.errorCount) || 0));
    const curErr = Math.max(0, Math.trunc(Number(currentMetrics.errorCount) || 0));
    const baseExc = Math.max(0, Math.trunc(Number(baselineMetrics.excessLines) || 0));
    const curExc = Math.max(0, Math.trunc(Number(currentMetrics.excessLines) || 0));
    if (baseErr > 0 && curErr > 0 && curErr < baseErr) return true;
    if (baseExc > 0 && curExc < baseExc && (baseErr === 0 || curErr <= baseErr)) return true;
    return false;
  }

  /** Evaluates 3-round YOLO 422 auto-repair, dedup halt, and gear step. */
  static evaluateYoloRepairDecision({
    attempt = 1,
    baselineMetrics = null,
    currentMetrics = null,
    previousSignatures = [],
    baseMaxAttempts = 1,
    maxAttempts = null,
    monotonicMaxAttempts = QuarantineRepairController.MAX_YOLO_AUTO_REPAIR_ATTEMPTS,
    autonomyMode = "yolo",
    baseGear = "MED",
    batchId = "batch",
  } = {}) {
    const cleanAttempt = Math.max(1, Math.trunc(Number(attempt) || 1));
    const baseCap = Math.max(1, Math.trunc(Number(baseMaxAttempts) || 1));
    const resolvedMax = maxAttempts !== null && maxAttempts !== undefined ? Number(maxAttempts) : Number(monotonicMaxAttempts);
    const hardCap = Math.max(baseCap, Math.trunc(resolvedMax || QuarantineRepairController.MAX_YOLO_AUTO_REPAIR_ATTEMPTS));
    const isYolo = String(autonomyMode || "yolo").trim().toLowerCase() !== "manual";
    const cur = currentMetrics || { errorCount: 1, excessLines: 0, errorSignature: "" };
    const repairGear = QuarantineRepairController.resolveRepairGear(cleanAttempt, baseGear);
    const normBase = String(baseGear || "MED").trim().toUpperCase() || "MED";
    const escalatedGear = cleanAttempt >= 2 && repairGear === "HIGH" && normBase !== "HIGH" && normBase !== "XHIGH";

    if (!isYolo) {
      return {
        allowAutoSend: false, pauseAndStage: true, effectiveMaxAttempts: baseCap,
        monotonicImproved: false, duplicateSignature: false, suppressEmacsPause: false,
        repairGear, escalatedGear, reason: "manual_autonomy",
        toastMessage: `Quarantine on Batch ${batchId} - manual mode staged repair draft unsent.`,
      };
    }

    const priorSet = new Set(
      (Array.isArray(previousSignatures) ? previousSignatures : [])
        .map((s) => String(s || "").trim())
        .filter(Boolean)
    );
    if (baselineMetrics?.errorSignature && String(baselineMetrics.errorSignature).trim()) {
      priorSet.add(String(baselineMetrics.errorSignature).trim());
    }
    const curSig = String(cur.errorSignature || "").trim();
    const isDupSig = cleanAttempt >= 2 && Boolean(curSig) && priorSet.has(curSig);
    if (isDupSig) {
      return {
        allowAutoSend: false, pauseAndStage: true, effectiveMaxAttempts: hardCap,
        monotonicImproved: false, duplicateSignature: true, suppressEmacsPause: false,
        repairGear, escalatedGear, reason: "duplicate_error_signature",
        toastMessage: `Paused Batch ${batchId} 422 quarantine (duplicate identical error signature on attempt ${cleanAttempt}/${hardCap}) - repair prompt staged unsent in composer.`,
      };
    }

    const improved = QuarantineRepairController.hasStrictMonotonicReduction(baselineMetrics, cur);
    if (cleanAttempt <= hardCap) {
      const ordLbl =
        cleanAttempt === 1 ? "automatic 422" : cleanAttempt === 2 ? "2nd" : cleanAttempt === 3 ? "3rd" : `${cleanAttempt}th`;
      return {
        allowAutoSend: true, pauseAndStage: false, effectiveMaxAttempts: hardCap,
        monotonicImproved: improved, duplicateSignature: false, suppressEmacsPause: true,
        repairGear, escalatedGear,
        reason: cleanAttempt === 1 ? "initial_repair_turn" : "yolo_auto_repair_turn",
        toastMessage: `Quarantine on Batch ${batchId} - launching ${ordLbl} repair (${cleanAttempt}/${hardCap}, [${repairGear}])...`,
      };
    }
    return {
      allowAutoSend: false, pauseAndStage: true, effectiveMaxAttempts: hardCap,
      monotonicImproved: false, duplicateSignature: false, suppressEmacsPause: false,
      repairGear, escalatedGear, reason: "max_attempts_reached",
      toastMessage: `Paused Batch ${batchId} 422 quarantine (repair cap ${hardCap} reached) - repair prompt staged unsent in composer.`,
    };
  }

  /** Formats zero-backtick per-file [OO-HEADROOM] contract lines for targets. */
  static formatHeadroomContractLines(targetPaths = [], preflightData = null, workspaceFiles = []) {
    const pfFiles = Array.isArray(preflightData?.files) ? preflightData.files : [];
    const pfByLow = new Map(
      pfFiles.map((f) => [SprintPlanReducer.normalizeRelPath(f?.rel_path || "").toLowerCase(), f])
    );
    const linesByLow = SprintEntropyBatchAdvisor.buildLineCountLookup(pfFiles, workspaceFiles, []);
    const bytesByLow = new Map();
    for (const wf of Array.isArray(workspaceFiles) ? workspaceFiles : []) {
      const clean = SprintPlanReducer.normalizeRelPath(wf?.rel_path || "").toLowerCase();
      if (clean && Number(wf?.bytes) >= 0) bytesByLow.set(clean, Number(wf.bytes));
      for (const mf of wf?.manifest_files || []) {
        const mLow = SprintPlanReducer.normalizeRelPath(mf?.rel_path || "").toLowerCase();
        if (mLow && Number(mf?.bytes) >= 0 && !bytesByLow.has(mLow)) bytesByLow.set(mLow, Number(mf.bytes));
      }
    }

    const rows = [];
    for (const rawRel of Array.isArray(targetPaths) ? targetPaths : []) {
      const rel = SprintPlanReducer.normalizeRelPath(rawRel);
      const low = rel.toLowerCase();
      if (!rel) continue;
      const pf = pfByLow.get(low) || null;
      if (pf && pf.exists === false) {
        rows.push(`- ${rel}: NEW (ceiling 750L / 16m) | mode: FILE (< 12 KB or new)`);
        continue;
      }
      const curLines = pf?.lines ?? linesByLow.get(low) ?? null;
      const curBytes = pf?.bytes ?? bytesByLow.get(low) ?? 0;
      const hrTag =
        pf?.oo_headroom ||
        (curLines !== null && SprintEntropyBatchAdvisor.supportsHeadroomHeader(rel)
          ? SprintEntropyBatchAdvisor.formatHeadroomTag(curLines)
          : "");
      const isPatch = Boolean(pf?.mandatory_patch || pf?.mode === "PATCH" || curBytes >= 12288);
      const modeLbl = isPatch ? "PATCH mandatory (>= 12 KB)" : "FILE (< 12 KB or new)";
      const sizePart = curLines !== null ? `${curLines}L` : "on-disk target";
      rows.push(`- ${rel}: ${sizePart}${hrTag ? ` ${hrTag}` : ""} | mode: ${modeLbl}`);
    }
    return rows;
  }

  /** Extract validated staged_quarantine_files excluding broken targets. */
  static extractStagedQuarantineFiles(diagInput = {}, qInfo = null, qErrors = []) {
    const src = diagInput && typeof diagInput === "object" ? diagInput : {};
    const info = qInfo && typeof qInfo === "object" ? qInfo : src.quarantineInfo || src.quarantine || {};
    const rawList = [
      src.stagedQuarantineFiles, src.staged_quarantine_files, src.stagedFiles, src.staged_files,
      info.staged_quarantine_files, info.stagedQuarantineFiles, info.staged_files, info.stagedFiles,
    ].find((cand) => Array.isArray(cand)) || [];
    const brokenLow = new Set();
    for (const err of Array.isArray(qErrors) ? qErrors : []) {
      const rel = QuarantineRepairController._unwrapWorkspaceRelPath(err?.rel_path || err?.jump_path);
      if (rel) brokenLow.add(rel.toLowerCase());
    }
    const out = [];
    const seenLow = new Set();
    for (const cand of rawList) {
      const rel = QuarantineRepairController._unwrapWorkspaceRelPath(cand);
      const low = rel.toLowerCase();
      if (rel && !brokenLow.has(low) && !seenLow.has(low)) {
        seenLow.add(low);
        out.push(rel);
      }
    }
    return out;
  }

  /** Extracts turn-scoped quarantine_id from 422 payloads, state, or prompt text. */
  static extractQuarantineId(diagInput = null, qInfo = null) {
    if (typeof diagInput === "string") {
      const m = diagInput.match(/(?:QUARANTINE_ID\s*:\s*|quarantine_id=)([A-Za-z0-9][A-Za-z0-9_.-]{1,95})/i);
      return m ? m[1].trim() : "";
    }
    const src = diagInput && typeof diagInput === "object" ? diagInput : {};
    const info = qInfo && typeof qInfo === "object" ? qInfo : src.quarantineInfo || src.quarantine || {};
    const cands = [
      src.quarantineId, src.quarantine_id, info.quarantineId, info.quarantine_id,
      src.pendingQuarantine?.quarantineId, src.pending_quarantine?.quarantine_id,
    ];
    for (const raw of cands) {
      const clean = String(raw || "").trim();
      if (/^[A-Za-z0-9][A-Za-z0-9_.-]{1,95}$/.test(clean)) return clean;
    }
    return "";
  }

  /** Extracts normalized quarantine_id, stagedFiles, and paths from 422 data. */
  static extractQuarantineBinding(diagInput = {}, qInfo = null, qErrors = []) {
    const src = diagInput && typeof diagInput === "object" ? diagInput : {};
    const info = qInfo && typeof qInfo === "object" ? qInfo : src.quarantineInfo || src.quarantine || {};
    const quarantineId = QuarantineRepairController.extractQuarantineId(src, info);
    const stagedFiles = QuarantineRepairController.extractStagedQuarantineFiles(src, info, qErrors);
    const filesDir = String(info.files_dir || "tasks/data/.quarantine/files").replace(/\/+$/, "");
    const errorsPath = String(info.errors_path || "tasks/data/.quarantine/ERRORS.txt").trim();
    const turnIndex = Number(info.turn_index ?? src.turn_index ?? 0) || 0;
    const status = String(info.status || src.status || "pending").trim().toLowerCase();
    return { quarantineId, stagedFiles, filesDir, errorsPath, turnIndex, status };
  }

  static _formatSelfHealOverlaySection(
    quarantineId = "", stagedFiles = [], includeReminder = false,
    enableOverlay = QuarantineRepairController.ENABLE_QUARANTINE_OVERLAY
  ) {
    if (!enableOverlay) return [];
    const qid = String(quarantineId || "").trim();
    const files = Array.isArray(stagedFiles) ? stagedFiles : [];
    if (!qid && files.length === 0) return [];
    const lines = [`### SELF-HEAL OVERLAY INSTRUCTIONS (${qid ? `merge_quarantine=true, quarantine_id=${qid}` : "merge_quarantine=true"})`];
    if (qid) lines.push(`QUARANTINE_ID: ${qid}`);
    if (files.length > 0) {
      lines.push("### ALREADY-STAGED CLEAN QUARANTINE FILES (DO NOT RE-EMIT):", ...files.map((f) => `- ${f}`));
      if (includeReminder) lines.push("Do NOT re-emit the already-staged clean files listed above; emit ONLY the broken file(s) or surgical [PATCH:rel/path] hunks.");
    }
    return lines;
  }

  /** Builds a zero-backtick Mode B 422 repair prompt via PromptCatalog. */
  static buildModeBRepairPrompt({
    blockState = {}, block = null, preflightData = null, workspaceFiles = [], gear = "MED",
    enableOverlay = QuarantineRepairController.ENABLE_QUARANTINE_OVERLAY,
  } = {}) {
    const cleanGear = ["XHIGH", "HIGH", "MED", "LOW"].includes(String(gear || "").toUpperCase())
      ? String(gear).toUpperCase()
      : "MED";
    const st = blockState && typeof blockState === "object" ? blockState : {};
    const qInfo = st.quarantineInfo || {};
    const qErrors = Array.isArray(st.quarantineErrors) ? st.quarantineErrors : [];
    const targetPaths = QuarantineRepairController.extractTargetPaths(st, block);
    const binding = QuarantineRepairController.extractQuarantineBinding(st, qInfo, qErrors);
    const metrics = QuarantineRepairController.extractDiagnosticMetrics(st, block);
    const diagRows =
      qErrors.length > 0
        ? qErrors.map((e, idx) => {
            const loc = QuarantineRepairController._unwrapWorkspaceRelPath(e?.rel_path || e?.jump_path) || String(e?.jump_path || e?.rel_path || "raw_capture.txt");
            const msg = String(e?.message || "Validation error").replace(/\x60/g, "'").trim();
            return `${idx + 1}. ${loc}:${Math.max(1, Number(e?.line) || 1)} - ${msg}`;
          })
        : [String(st.badgeText || "Mode B 422 quarantine validation error").replace(/\x60/g, "'").trim()];
    const excessNote = metrics.excessLines > 0 ? `, +${metrics.excessLines} excess line(s)` : "";
    const batchLabel = String(st.batchId || `mode-b (${metrics.errorCount} error(s)${excessNote})`);
    const rawPrompt = PromptCatalog.render("sprint_repair_syntax", {
      GEAR: cleanGear,
      BATCH_ID: batchLabel,
      REPAIR_ATTEMPT: Math.max(1, Number(st.repairAttempt) || 1),
      MAX_REPAIR_ATTEMPTS: Math.max(1, Number(st.maxRepairAttempts) || 1),
      QUARANTINE_FILES_DIR: binding.filesDir,
      ERROR_SUMMARY: diagRows.join("\n"),
      FIVE_TICKS: "~~~~",
    }).trim();
    const fullNote = "State each defect briefly, then re-emit the complete corrected Mode B capture block.";
    const basePrompt = enableOverlay
      ? rawPrompt
      : `${rawPrompt.replace(/\n*### SELF-HEAL OVERLAY INSTRUCTIONS[\s\S]*$/i, "").trim()}\n\n${fullNote}`;
    const extras = QuarantineRepairController._formatSelfHealOverlaySection(
      binding.quarantineId, binding.stagedFiles, false, enableOverlay
    );
    const contractRows = QuarantineRepairController.formatHeadroomContractLines(targetPaths, preflightData, workspaceFiles);
    if (contractRows.length > 0) extras.push("### TARGET PATH HEADROOM CONTRACT:", ...contractRows);
    const joined = extras.length > 0 ? `${basePrompt}\n\n${extras.join("\n")}` : basePrompt;
    return joined.replace(/\x60/g, "'");
  }

  /** Resets per-batch quarantine repair counters and signature history. */
  static resetControllerQuarantineState(ctrl) {
    if (!ctrl?.state) return;
    Object.assign(ctrl.state, {
      inQuarantineRepair: false,
      in422QuarantineRepair: false,
      syntaxRepairAttempts: 0,
      resumeQuarantineRepairCount: 0,
      quarantineLastMetrics: null,
      quarantineErrorSignatures: [],
      suppressEmacsQuarantinePause: false,
    });
  }

  static async _stageUnsentPromptOnPause(ctrl, promptText, gear = "MED") {
    ctrl.state.pendingOutbound = {
      gear,
      prompt: promptText,
      fileSpecs: [],
      outboundKind: "repair_syntax",
    };
    ctrl.recordStagedComposerPrompt?.(promptText, { gear, outboundKind: "repair_syntax" });
    if (typeof ctrl.runtimeMessenger === "function") {
      try {
        const res = await ctrl.runtimeMessenger({
          type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB,
          gear,
          prompt: promptText,
          fileSpecs: [],
          shouldSend: false,
        });
        if (res?.ok) return true;
      } catch (_) {}
    }
    if (typeof ctrl.injector?.stageRetryPromptInComposer === "function") {
      try {
        await ctrl.injector.stageRetryPromptInComposer(promptText, { replaceExisting: true });
        return true;
      } catch (_) {}
    }
    return false;
  }

  static async _buildControllerQuarantinePrompt(
    ctrl, batchId, attempt, maxAttempts, qInfo, qErrors, errSummary, curMetrics, isUnpacked, repairGear = "MED"
  ) {
    const cleanGear = ["XHIGH", "HIGH", "MED", "LOW"].includes(String(repairGear || "").toUpperCase())
      ? String(repairGear).toUpperCase()
      : "MED";
    let preflightData = null;
    if (curMetrics.targetPaths.length > 0 && typeof ctrl.bridge?.batchPreflight === "function") {
      try {
        const pfRes = await ctrl.bridge.batchPreflight({ files: curMetrics.targetPaths, batchId, gear: cleanGear });
        if (pfRes?.ok && pfRes.data) preflightData = pfRes.data;
      } catch (_) {}
    }
    const wsFiles = ctrl.getWorkspaceFiles?.() || ctrl.injector?.workspaceFiles || [];
    const binding = QuarantineRepairController.extractQuarantineBinding({}, qInfo, qErrors);
    const useOverlay = Boolean(QuarantineRepairController.ENABLE_QUARANTINE_OVERLAY);
    if (!isUnpacked) {
      return QuarantineRepairController.buildModeBRepairPrompt({
        blockState: {
          quarantineId: binding.quarantineId, quarantineInfo: qInfo, quarantineErrors: qErrors,
          stagedQuarantineFiles: binding.stagedFiles, badgeText: errSummary,
        },
        preflightData, workspaceFiles: wsFiles, gear: cleanGear, enableOverlay: useOverlay,
      });
    }
    const rawBase = String(
      ctrl._renderTemplate("sprint_repair_syntax", {
        GEAR: cleanGear, BATCH_ID: batchId, REPAIR_ATTEMPT: attempt, MAX_REPAIR_ATTEMPTS: maxAttempts,
        QUARANTINE_FILES_DIR: binding.filesDir, ERROR_SUMMARY: errSummary,
      }) || ""
    );
    const geared = /^\s*\[(?:XHIGH|HIGH|MED|LOW)\]/i.test(rawBase)
      ? rawBase.replace(/^\s*\[(?:XHIGH|HIGH|MED|LOW)\]/i, `[${cleanGear}]`)
      : `[${cleanGear}]\n${rawBase}`;
    const fullNote = "State each defect briefly, then re-emit the complete corrected Mode B capture block.";
    const basePrompt = useOverlay
      ? geared
      : `${geared.replace(/\n*### SELF-HEAL OVERLAY INSTRUCTIONS[\s\S]*$/i, "").trim()}\n\n${fullNote}`;
    const extras = QuarantineRepairController._formatSelfHealOverlaySection(
      binding.quarantineId, binding.stagedFiles, true, useOverlay
    );
    const contractRows = QuarantineRepairController.formatHeadroomContractLines(curMetrics.targetPaths, preflightData, wsFiles);
    if (contractRows.length > 0) extras.push("### TARGET PATH HEADROOM CONTRACT:", ...contractRows);
    const joined = extras.length > 0 ? `${basePrompt}\n\n${extras.join("\n")}` : basePrompt;
    return joined.replace(/\x60/g, "'");
  }

  static async _handle422QuarantineFlow(
    ctrl, STATUS, actionableBlocks, pBlk, batchId, qInfo, qErrors, errSummary, curMetrics, isUnpacked, prevAttempts, qErrCount, ingRes
  ) {
    const autonomyMode = ctrl.state.plan?.autonomy_mode || ctrl.state.autonomyMode || "yolo";
    const baseGear = ctrl.getCurrentBatch?.()?.gear || (prevAttempts === 0 ? ctrl.state?.lastOutbound?.gear : null) || "MED";
    const prevSigs = Array.isArray(ctrl.state.quarantineErrorSignatures) ? ctrl.state.quarantineErrorSignatures : [];
    const baseline = prevAttempts > 0 ? ctrl.state.quarantineLastMetrics : null;
    const max422 = Number(ctrl.max422RepairAttempts) > 0 ? Number(ctrl.max422RepairAttempts) : QuarantineRepairController.MAX_YOLO_AUTO_REPAIR_ATTEMPTS;
    const decision = QuarantineRepairController.evaluateYoloRepairDecision({
      attempt: ctrl.state.syntaxRepairAttempts, baselineMetrics: baseline, currentMetrics: curMetrics,
      previousSignatures: prevSigs, maxAttempts: max422, monotonicMaxAttempts: max422, autonomyMode, baseGear, batchId,
    });
    ctrl.state.suppressEmacsQuarantinePause = Boolean(decision.suppressEmacsPause);
    const binding = QuarantineRepairController.extractQuarantineBinding(ingRes?.data || {}, qInfo, qErrors);
    const enrichedQInfo = binding.quarantineId && !qInfo.quarantine_id ? { ...qInfo, quarantine_id: binding.quarantineId } : qInfo;
    if (binding.quarantineId) ctrl.state.activeQuarantineId = binding.quarantineId;
    for (const blk of actionableBlocks) {
      ctrl.onBlockStateUpdate?.(blk.blockId, {
        busy: false, conflict: false, highRiskBlocked: false,
        quarantined: Boolean(blk.blockId === pBlk.blockId),
        quarantineId: binding.quarantineId || null,
        quarantineInfo: enrichedQInfo, quarantineErrors: qErrors,
        stagedFiles: binding.stagedFiles, stagedQuarantineFiles: binding.stagedFiles,
        pendingSource: isUnpacked ? "quarantine" : "ingest",
        suppressEmacsPause: Boolean(decision.suppressEmacsPause),
        suppressEmacsAutoOpen: Boolean(decision.suppressEmacsPause),
        yoloAutoRepairActive: Boolean(decision.allowAutoSend),
        repairAttempt: ctrl.state.syntaxRepairAttempts, maxRepairAttempts: decision.effectiveMaxAttempts,
        repairGear: decision.repairGear,
        badgeText: isUnpacked ? `🛠️ Quarantined (${qErrCount} error(s))` : `Error: ${ingRes?.error || errSummary}`,
        badgeTone: "err",
      });
    }
    const repairPrompt = await QuarantineRepairController._buildControllerQuarantinePrompt(
      ctrl, batchId, ctrl.state.syntaxRepairAttempts, decision.effectiveMaxAttempts,
      enrichedQInfo, qErrors, errSummary, curMetrics, isUnpacked, decision.repairGear
    );
    if (decision.allowAutoSend) {
      const outbound = { type: "SEND_OUTBOUND", gear: decision.repairGear, prompt: repairPrompt, fileSpecs: [], outboundKind: "repair_syntax" };
      const gateRes = await SprintOoTrimHelper.checkPreRepairContextGate(ctrl, {
        autonomyMode, prefixNote: `Batch ${batchId} 422 quarantine`, pendingOutbound: outbound,
      });
      if (gateRes.gated) return null;
      ctrl.state.quarantineLastMetrics = curMetrics;
      if (!Array.isArray(ctrl.state.quarantineErrorSignatures)) ctrl.state.quarantineErrorSignatures = [];
      if (curMetrics.errorSignature) ctrl.state.quarantineErrorSignatures.push(curMetrics.errorSignature);
      ctrl._persistState?.();
      ctrl.onNotify?.(`🛠️ ${decision.toastMessage}`, false);
      return outbound;
    }
    await QuarantineRepairController._stageUnsentPromptOnPause(ctrl, repairPrompt, decision.repairGear);
    ctrl._setStatus(STATUS.PAUSED_QUARANTINE || STATUS.PAUSED, decision.toastMessage);
    ctrl._persistState?.();
    ctrl.onNotify?.(decision.toastMessage, true);
    return null;
  }

  /** Handles SprintController ingest 409, 422 3-round YOLO, and 400 gates. */
  static async handleSprintIngestFailure(ctrl, ingRes, actionableBlocks = [], primaryBlock = null) {
    const STATUS = ctrl.constructor.STATUS;
    const pBlk = primaryBlock || actionableBlocks[actionableBlocks.length - 1] || { blockId: "unknown" };
    if (ingRes?.status === 409 && ingRes.data?.conflict) {
      ctrl.state.pendingBlockId = pBlk.blockId;
      for (const blk of actionableBlocks) {
        ctrl.onBlockStateUpdate?.(blk.blockId, {
          busy: false, conflict: blk.blockId === pBlk.blockId, highRiskBlocked: false,
          quarantined: Boolean(ctrl.state.inQuarantineRepair), pendingSource: ctrl.state.inQuarantineRepair ? "quarantine" : "ingest",
          badgeText: ingRes.data.error || "Disk conflict - click Force Overwrite to resume sprint.", badgeTone: "err",
        });
      }
      ctrl._setStatus(STATUS.PAUSED_CONFLICT, ingRes.data.error || "Paused on 409 disk conflict - click Force Overwrite on Mode B bar.");
      ctrl.onNotify?.(ctrl.state.statusDetail, true);
      return null;
    }
    if (ingRes?.status === 422 && ingRes.data?.high_risk_blocked) {
      ctrl.state.pendingBlockId = pBlk.blockId;
      for (const blk of actionableBlocks) {
        ctrl.onBlockStateUpdate?.(blk.blockId, {
          busy: false, conflict: false, highRiskBlocked: blk.blockId === pBlk.blockId,
          quarantined: Boolean(ctrl.state.inQuarantineRepair), pendingSource: ctrl.state.inQuarantineRepair ? "quarantine" : "ingest",
          badgeText: ingRes.data.error || "Security gate paused apply - click Confirm Privileged Apply to resume sprint.", badgeTone: "err",
        });
      }
      ctrl._setStatus(STATUS.PAUSED_HIGH_RISK, ingRes.data.error || "Paused on 422 security gate - click Confirm Privileged Apply on Mode B bar.");
      ctrl.onNotify?.(ctrl.state.statusDetail, true);
      return null;
    }
    if (ingRes?.status === 400 || ingRes?.status === 422 || ingRes?.data?.quarantined) {
      const rawQ = ingRes.data?.quarantine || {}, rawErrors = Array.isArray(ingRes.data?.errors) ? ingRes.data.errors : [];
      const binding = QuarantineRepairController.extractQuarantineBinding(ingRes.data || {}, rawQ, rawErrors);
      const qInfo = {
        ...rawQ,
        ...(binding.quarantineId ? { quarantine_id: binding.quarantineId } : {}),
        ...(binding.stagedFiles.length > 0 ? { staged_files: binding.stagedFiles, staged_quarantine_files: binding.stagedFiles } : {}),
      };
      const errSummary = ingRes.data?.error || ingRes.error || "Pre-flight validation error";
      const fallbackRel = pBlk.patchPaths?.[0] || pBlk.filePaths?.[0] || "raw_capture.txt";
      const qErrors = rawErrors.length > 0 ? rawErrors : (ingRes.status === 422 ? [{ rel_path: fallbackRel, line: 1, message: errSummary }] : []);
      const isUnpacked = Boolean(ingRes.data?.quarantined), prevAttempts = Number(ctrl.state.syntaxRepairAttempts) || 0;
      const curMetrics = QuarantineRepairController.extractDiagnosticMetrics({ quarantineInfo: qInfo, quarantineErrors: qErrors, error: errSummary }, pBlk);
      const is422Flow = Boolean(ingRes.status === 422 || curMetrics.excessLines > 0 || (prevAttempts > 0 && ctrl.state.in422QuarantineRepair));
      Object.assign(ctrl.state, {
        inQuarantineRepair: isUnpacked, in422QuarantineRepair: is422Flow,
        syntaxRepairAttempts: prevAttempts + 1, probeSubturnCount: 0, pendingBlockId: pBlk.blockId,
        ...(binding.quarantineId ? { activeQuarantineId: binding.quarantineId } : {}),
      });
      if (!(ctrl._quarantinedBlockIds instanceof Set)) ctrl._quarantinedBlockIds = new Set();
      for (const blk of actionableBlocks) ctrl._quarantinedBlockIds.add(blk.blockId);
      const qErrCount = qErrors.length || qInfo.error_count || curMetrics.errorCount || 1;
      const batchId = ctrl.getCurrentBatch?.()?.id || (ctrl.state.inFinalAllGate ? "final_all" : "batch");
      if (is422Flow) {
        return await QuarantineRepairController._handle422QuarantineFlow(
          ctrl, STATUS, actionableBlocks, pBlk, batchId, qInfo, qErrors, errSummary, curMetrics, isUnpacked, prevAttempts, qErrCount, ingRes
        );
      }
      for (const blk of actionableBlocks) {
        ctrl.onBlockStateUpdate?.(blk.blockId, {
          busy: false, conflict: false, highRiskBlocked: false, quarantined: Boolean(isUnpacked && blk.blockId === pBlk.blockId),
          quarantineId: binding.quarantineId || null, quarantineInfo: qInfo, quarantineErrors: qErrors,
          stagedFiles: binding.stagedFiles, stagedQuarantineFiles: binding.stagedFiles,
          pendingSource: isUnpacked ? "quarantine" : null,
          badgeText: isUnpacked ? `🛠️ Quarantined (${qErrCount} error(s))` : `Error: ${ingRes?.error || errSummary}`, badgeTone: "err",
        });
      }
      if (ctrl.state.syntaxRepairAttempts > ctrl.maxRepairAttempts) {
        ctrl._setStatus(STATUS.HALTED_MAX_DEBUG, `Halted after ${ctrl.maxRepairAttempts} failed syntax-repair attempts — fix in Emacs & click Promote & Test.`);
        ctrl.onNotify?.(ctrl.state.statusDetail, true);
        return null;
      }
      let syntaxPrompt = ctrl._renderTemplate("sprint_repair_syntax", { GEAR: "MED", BATCH_ID: batchId, REPAIR_ATTEMPT: ctrl.state.syntaxRepairAttempts, MAX_REPAIR_ATTEMPTS: ctrl.maxRepairAttempts, QUARANTINE_FILES_DIR: binding.filesDir, ERROR_SUMMARY: errSummary });
      const overlayLines = QuarantineRepairController._formatSelfHealOverlaySection(binding.quarantineId, binding.stagedFiles, false);
      if (overlayLines.length > 0) {
        syntaxPrompt = `${syntaxPrompt}\n\n${overlayLines.join("\n")}`.replace(/\x60/g, "'");
      }
      const outbound = { type: "SEND_OUTBOUND", gear: "MED", prompt: syntaxPrompt, fileSpecs: [], outboundKind: "repair_syntax" };
      if ((await SprintOoTrimHelper.checkPreRepairContextGate(ctrl, { prefixNote: `Batch ${batchId} syntax quarantine`, pendingOutbound: outbound })).gated) return null;
      ctrl._persistState?.();
      ctrl.onNotify?.(`🛠️ Syntax quarantine on Batch ${batchId} — self-healing (${ctrl.state.syntaxRepairAttempts}/${ctrl.maxRepairAttempts})…`, false);
      return outbound;
    }
    const ingErrLbl = ingRes?.error || "bridge error";
    for (const blk of actionableBlocks) ctrl.onBlockStateUpdate?.(blk.blockId, { busy: false, badgeText: `Error: ${ingErrLbl}`, badgeTone: "err" });
    ctrl._setStatus(STATUS.PAUSED, `Ingest failed: ${ingErrLbl}`);
    ctrl.onNotify?.(ctrl.state.statusDetail, true);
    return null;
  }

  /** Hydrates headroom via /batch-preflight and dispatches the Mode B fix prompt. */
  static async dispatchSendErrorToFix(hud, block, opts = {}) {
    if (!hud || !block) return { ok: false, error: "Missing HUD or capture block." };
    const st = hud.blockStates?.get?.(block.blockId) || opts.blockState || {};
    const targetPaths = QuarantineRepairController.extractTargetPaths(st, block);
    let preflightData = null;
    if (targetPaths.length > 0 && hud.bridgeOnline !== false && typeof hud.bridge?.batchPreflight === "function") {
      try {
        const pfRes = await hud.bridge.batchPreflight({ files: targetPaths, gear: opts.gear || "MED" });
        if (pfRes?.ok && pfRes.data) preflightData = pfRes.data;
      } catch (_) {}
    }
    const wsFiles = hud.workspaceFiles || hud.injector?.workspaceFiles || [];
    const gear = String(opts.gear || "MED").toUpperCase();
    const prompt = QuarantineRepairController.buildModeBRepairPrompt({
      blockState: st,
      block,
      preflightData,
      workspaceFiles: wsFiles,
      gear,
    });
    const shouldSend = opts.shouldSend !== undefined ? Boolean(opts.shouldSend) : true;

    if (typeof hud._dispatchQuarantineRepairPrompt === "function") {
      return await hud._dispatchQuarantineRepairPrompt(prompt, { block, gear, shouldSend, targetPaths });
    }
    if (typeof hud.runtimeMessenger === "function") {
      const res = await hud.runtimeMessenger({
        type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB,
        gear,
        prompt,
        fileSpecs: [],
        shouldSend,
      });
      const sent = Boolean(res?.ok && (res.sent || !shouldSend));
      hud.showNotice?.(
        res?.ok
          ? shouldSend && res.sent !== false
            ? "Sent 422 quarantine repair prompt to Gemini."
            : "Staged 422 quarantine repair prompt in composer."
          : `Failed dispatching quarantine fix: ${res?.error || "relay error"}`,
        !res?.ok
      );
      return { ok: Boolean(res?.ok), sent, prompt, targetPaths, relayRes: res };
    }
    if (typeof hud.injector?.stageRetryPromptInComposer === "function") {
      const stageRes = await hud.injector.stageRetryPromptInComposer(prompt, { replaceExisting: true });
      const ok = stageRes?.ok !== false;
      hud.showNotice?.(
        ok ? "Staged 422 quarantine repair prompt in composer." : "Failed staging quarantine repair prompt.",
        !ok
      );
      return { ok, sent: false, staged: ok, prompt, targetPaths };
    }
    hud.showNotice?.("Composer relay unavailable — cannot send quarantine repair prompt.", true);
    return { ok: false, error: "Composer relay unavailable.", prompt, targetPaths };
  }
}
