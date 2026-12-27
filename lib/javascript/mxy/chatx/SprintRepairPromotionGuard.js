/**
 * Collaborator enforcing fail-closed zero-write repair promotion, caller-test
 * PATCH authorization, whole-prompt header hash deduplication, and mid-batch
 * [READ]/[PROBE] execution priority before re-staging batch prompts.
 */

import { FailureLogDeduplicator } from "./FailureLogDeduplicator.js";
import { GemxConfig } from "./GemxConfig.js";
import { SprintDiscoveryCoalescer } from "./SprintDiscoveryCoalescer.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";
import { SprintTurnWatermarkGuard } from "./SprintTurnWatermarkGuard.js";

const PROMPT_BOILERPLATE_SPLIT_RE =
  /\n(?:###\s+(?:PRE-BATCH\s+MECHANICAL\s+CONTRACT|COMPACT\s+\d+-LINE|PRE-EMIT\s+MECHANICAL\s+GATE|MANDATORY\s+EMISSION)|\[WMC-KV\b)/i;
const TEST_REL_PATH_RE =
  /\b([A-Za-z0-9_.-]+\/tests\/[A-Za-z0-9_./-]*Test[A-Za-z0-9_$]*\.(?:py|js|mjs|cjs))\b/g;

/** Guards repair promotion, caller PATCH auth, prompt dedup, & discovery. */
export class SprintRepairPromotionGuard {
  /** Return deterministic whole-prompt and header FNV-1a hash tokens. */
  static computePromptHeaderHashes(promptText = "") {
    const norm = String(promptText || "")
      .replace(/[\u200b\u00a0]/g, " ")
      .replace(/\r\n?/g, "\n")
      .trim();
    if (!norm) return null;
    const stripped = GemxConfig.stripLeadingGearTag(norm).trim() || norm;
    const splitMatch = PROMPT_BOILERPLATE_SPLIT_RE.exec(stripped);
    const headerBody = (splitMatch ? stripped.slice(0, splitMatch.index) : stripped)
      .replace(/\s+/g, " ")
      .trim();
    return {
      wholeHash: GemxConfig.fnv1aHex(norm),
      strippedHash: GemxConfig.fnv1aHex(stripped),
      headerHash: GemxConfig.fnv1aHex(headerBody || stripped),
    };
  }

  /** Deduplicate repeated composer staging of an identical prompt header. */
  static deduplicatePromptBeforeStage(ctrl, outboundRecord = {}, opts = {}) {
    const hashes = SprintRepairPromotionGuard.computePromptHeaderHashes(
      outboundRecord?.prompt || ""
    );
    if (!hashes || !ctrl?.state) return { duplicate: false, hashes };
    if (opts.forceRestage === true || outboundRecord?.forceRestage === true) {
      return { duplicate: false, hashes };
    }
    const kind = String(outboundRecord?.outboundKind || "step");
    if (/(?:stream_retry|hard_stop_retry|burst_retry|resume)/i.test(kind)) {
      return { duplicate: false, hashes };
    }
    const turns = typeof ctrl.getTurns === "function" ? ctrl.getTurns() || [] : [];
    const maxTurn = turns.reduce((mx, t) => Math.max(mx, Number(t?.turnNumber) || 0), 0);
    const loopRunId = Number(ctrl._loopRunId) || 0;
    const streamCycle = Number(ctrl._streamCycleSeq) || 0;
    const prevRec = ctrl.state.lastStagedPromptHeader || null;
    if (
      prevRec &&
      prevRec.headerHash === hashes.headerHash &&
      prevRec.shouldSend === Boolean(outboundRecord?.shouldSend) &&
      Number(prevRec.maxTurn) === maxTurn &&
      Number(prevRec.loopRunId ?? loopRunId) === loopRunId &&
      Number(prevRec.streamCycle ?? streamCycle) === streamCycle
    ) {
      return { duplicate: true, hashes, previous: prevRec };
    }
    const liveComposer =
      typeof ctrl.getComposerText === "function" ? String(ctrl.getComposerText() || "").trim() : "";
    if (!outboundRecord?.shouldSend && liveComposer) {
      const compHashes = SprintRepairPromotionGuard.computePromptHeaderHashes(liveComposer);
      if (compHashes && compHashes.headerHash === hashes.headerHash) {
        return { duplicate: true, hashes, inComposer: true };
      }
    }
    return { duplicate: false, hashes, maxTurn };
  }

  /** Record latest staged or sent prompt header hash watermark on state. */
  static recordPromptHeaderStage(ctrl, outboundRecord = {}) {
    if (!ctrl?.state) return null;
    const hashes = SprintRepairPromotionGuard.computePromptHeaderHashes(
      outboundRecord?.prompt || ""
    );
    if (!hashes) return null;
    const turns = typeof ctrl.getTurns === "function" ? ctrl.getTurns() || [] : [];
    const maxTurn = turns.reduce((mx, t) => Math.max(mx, Number(t?.turnNumber) || 0), 0);
    const rec = {
      ...hashes,
      outboundKind: String(outboundRecord?.outboundKind || "step"),
      shouldSend: Boolean(outboundRecord?.shouldSend),
      maxTurn,
      loopRunId: Number(ctrl._loopRunId) || 0,
      streamCycle: Number(ctrl._streamCycleSeq) || 0,
    };
    ctrl.state.lastStagedPromptHeader = rec;
    return rec;
  }

  /** Extract failing Test* paths from test output and traceback slices. */
  static extractFailingTestFiles(testResult = null, normLog = "", tracebackSlices = null) {
    const found = [], seenLow = new Set();
    const addPath = (raw) => {
      let clean = SprintPlanReducer.normalizeRelPath(
        String(raw || "").split("#", 1)[0].split(":", 1)[0]
      );
      if (!clean) return;
      const idx = clean.search(
        /[A-Za-z0-9_.-]+\/tests\/[A-Za-z0-9_./-]*Test[A-Za-z0-9_$]*\.(?:py|js|mjs|cjs)$/i
      );
      if (idx > 0) clean = clean.slice(idx);
      const leaf = clean.split("/").pop() || "";
      if (!/\/tests\//.test(`/${clean}`) || !/^Test[A-Za-z0-9_$]/.test(leaf)) return;
      const low = clean.toLowerCase();
      if (!seenLow.has(low)) {
        seenLow.add(low);
        found.push(clean);
      }
    };
    const slices = Array.isArray(tracebackSlices)
      ? tracebackSlices
      : typeof tracebackSlices === "string"
      ? [{ text: tracebackSlices }]
      : [];
    for (const sl of slices) {
      if (sl && typeof sl === "object") {
        addPath(sl.rel_path || sl.path || sl.file);
        for (const m of String(sl.text || sl.header || "").matchAll(TEST_REL_PATH_RE)) addPath(m[1]);
      }
    }
    const combinedText = `${String(normLog || "")}\n${String(testResult?.output || "")}`;
    for (const m of combinedText.matchAll(TEST_REL_PATH_RE)) addPath(m[1]);
    for (const f of Array.isArray(testResult?.failed_test_files) ? testResult.failed_test_files : []) {
      addPath(f);
    }
    return found;
  }

  /** Record failing reverse-caller Test* files inside target_projects. */
  static recordFailingCallerTests(ctrl, testResult = null, normLog = "", tracebackSlices = null) {
    if (!ctrl?.state) return [];
    const allowedProjs = SprintRepairPromotionGuard.resolveAllowedTargetProjects(ctrl);
    const extracted = SprintRepairPromotionGuard.extractFailingTestFiles(
      testResult,
      normLog,
      tracebackSlices
    );
    const prev = Array.isArray(ctrl.state.failingCallerTestFiles)
      ? ctrl.state.failingCallerTestFiles
      : [];
    const merged = [], seenLow = new Set();
    for (const rel of [...prev, ...extracted]) {
      const clean = SprintPlanReducer.normalizeRelPath(rel), low = clean.toLowerCase();
      const proj = clean.split("/")[0]?.toLowerCase() || "";
      if (!clean || seenLow.has(low)) continue;
      if (allowedProjs.size > 0 && !allowedProjs.has(proj)) continue;
      seenLow.add(low);
      merged.push(clean);
    }
    ctrl.state.failingCallerTestFiles = merged;
    return merged;
  }

  /** Resolve lowercase target_projects set authorized for repair writes. */
  static resolveAllowedTargetProjects(ctrl) {
    const plan = ctrl?.state?.plan || null;
    const out = new Set();
    const addProj = (p) => {
      const clean = String(p || "").trim().replace(/^\.\//, "").toLowerCase();
      if (clean && clean !== "--all" && !clean.includes("/")) {
        out.add(clean === "config" ? "tasks" : clean);
      }
    };
    for (const tp of Array.isArray(plan?.target_projects) ? plan.target_projects : []) addProj(tp);
    const curBatch = ctrl?.getCurrentBatch?.() || null;
    for (const rel of Array.isArray(curBatch?.expected_files) ? curBatch.expected_files : []) {
      const norm = SprintPlanReducer.normalizeRelPath(rel);
      if (norm && norm.includes("/")) addProj(norm.split("/")[0]);
    }
    return out;
  }

  /** Authorize repair writes to expected_files and caller Test* PATCHes. */
  static validateRepairWriteTargets(ctrl, actionableBlocks = []) {
    const inRepair = Boolean(
      ctrl?.state?.inTestRepair ||
        ctrl?.state?.inQuarantineRepair ||
        ctrl?.state?.in422QuarantineRepair
    );
    if (!inRepair || !ctrl?.hasPlan?.() || ctrl?.state?.inFinalAllGate) {
      return { ok: true, authorizedCallerTests: [], unauthorized: [] };
    }
    const curBatch = ctrl.getCurrentBatch?.();
    if (!curBatch) return { ok: true, authorizedCallerTests: [], unauthorized: [] };

    const expectedLow = new Set(
      (curBatch.expected_files || [])
        .map((p) => SprintPlanReducer.normalizeRelPath(p).toLowerCase())
        .filter(Boolean)
    );
    for (const vf of ctrl.state?.verifiedBatchFiles || []) {
      const clean = SprintPlanReducer.normalizeRelPath(vf).toLowerCase();
      if (clean) expectedLow.add(clean);
    }
    const allowedProjs = SprintRepairPromotionGuard.resolveAllowedTargetProjects(ctrl);
    const failingCallerLow = new Set(
      (ctrl.state?.failingCallerTestFiles || []).map((p) =>
        SprintPlanReducer.normalizeRelPath(p).toLowerCase()
      )
    );
    const authorizedCallerTests = [], unauthorized = [];
    for (const blk of Array.isArray(actionableBlocks) ? actionableBlocks : []) {
      for (const fp of Array.isArray(blk?.filePaths) ? blk.filePaths : []) {
        const clean = SprintPlanReducer.normalizeRelPath(fp), low = clean.toLowerCase();
        if (!clean || expectedLow.has(low)) continue;
        const proj = clean.split("/")[0]?.toLowerCase() || "";
        if (allowedProjs.size > 0 && !allowedProjs.has(proj)) {
          unauthorized.push({
            relPath: clean,
            channel: "FILE",
            reason: `outside target_projects (${Array.from(allowedProjs).join(", ")})`,
          });
        }
      }
      for (const pp of Array.isArray(blk?.patchPaths) ? blk.patchPaths : []) {
        const clean = SprintPlanReducer.normalizeRelPath(pp), low = clean.toLowerCase();
        if (!clean || expectedLow.has(low)) continue;
        const proj = clean.split("/")[0]?.toLowerCase() || "";
        const leaf = clean.split("/").pop() || "";
        const isTestFile = /\/tests\//.test(`/${clean}`) && /^Test[A-Za-z0-9_$]/.test(leaf);
        const inTargetProj = allowedProjs.size === 0 || allowedProjs.has(proj);
        if (
          isTestFile &&
          inTargetProj &&
          (failingCallerLow.size === 0 || failingCallerLow.has(low) || Boolean(ctrl.state?.inTestRepair))
        ) {
          if (!authorizedCallerTests.includes(clean)) authorizedCallerTests.push(clean);
          continue;
        }
        if (!inTargetProj) {
          unauthorized.push({
            relPath: clean,
            channel: "PATCH",
            reason: `outside target_projects (${Array.from(allowedProjs).join(", ")})`,
          });
        }
      }
    }
    if (unauthorized.length > 0) {
      const detail = unauthorized.map((u) => `[${u.channel}:${u.relPath}] (${u.reason})`).join(", ");
      return {
        ok: false,
        authorizedCallerTests,
        unauthorized,
        error: `Repair write rejected: ${detail}. Restrict repair edits to target_projects and failing caller Test* files.`,
      };
    }
    return { ok: true, authorizedCallerTests, unauthorized: [] };
  }

  /** Verify a repair ingest promoted >=1 write before re-running tests. */
  static verifyRepairPromotion(ctrl, ingestData = null, actionableBlocks = []) {
    const wasRepair = Boolean(
      ctrl?.state?.inTestRepair ||
        ctrl?.state?.inQuarantineRepair ||
        ctrl?.state?.in422QuarantineRepair
    );
    if (!wasRepair) return { ok: true, promotedCount: 1 };
    const d = ingestData && typeof ingestData === "object" ? ingestData : {};
    const hasExplicitEnvelope =
      Array.isArray(d.written_files) ||
      (d.counts && typeof d.counts === "object") ||
      "promoted_from_quarantine" in d ||
      Boolean(d.read_only_noop);
    if (!hasExplicitEnvelope) return { ok: true, promotedCount: 1 };
    const written = Array.isArray(d.written_files) ? d.written_files.filter(Boolean) : [];
    const counts = d.counts && typeof d.counts === "object" ? d.counts : {};
    const channelWrites = ["FILE", "PATCH", "APPEND", "FILE_PART"].reduce(
      (acc, k) => acc + (Number(counts[k]) || 0),
      0
    );
    const shaUpdates =
      d.updated_sha12 && typeof d.updated_sha12 === "object"
        ? Object.keys(d.updated_sha12).length
        : 0;
    const hasPendingParts = Boolean(
      d.has_incomplete_parts || (Array.isArray(d.pending_parts) && d.pending_parts.length > 0)
    );
    const hasSprintUpdates = Array.isArray(d.sprint_updates) && d.sprint_updates.length > 0;
    const promotedCount = Math.max(written.length, channelWrites, shaUpdates);
    if (promotedCount > 0 || hasPendingParts || hasSprintUpdates) {
      return { ok: true, promotedCount };
    }
    const attempted = (Array.isArray(actionableBlocks) ? actionableBlocks : [])
      .flatMap((b) => [...(b?.patchPaths || []), ...(b?.filePaths || [])])
      .map((p) => SprintPlanReducer.normalizeRelPath(p))
      .filter(Boolean);
    const targetLbl = Array.from(new Set(attempted)).join(", ") || "capture block";
    return {
      ok: false,
      promotedCount: 0,
      diagnostic:
        `Repair capture promoted 0 writes on ${targetLbl} — halting fail-closed without re-running tests. ` +
        "Emit a non-noop [PATCH:rel/path] or [FILE:rel/path] block inside one column-0 5-backtick text fence.",
    };
  }

  /** Return true when index points to the newest settled DOM turn outside Stage 4. */
  static isLatestSettledTurn(turns = [], index = -1, { inFinalAllGate = false } = {}) {
    return SprintTurnWatermarkGuard.isNewestSettledTurn(turns, index, { inFinalAllGate });
  }

  /** Return true when a candidate block sits on the newest settled DOM turn. */
  static shouldBypassVerifiedSkip(item = null, turns = [], { inFinalAllGate = false } = {}) {
    if (inFinalAllGate || !item || typeof item !== "object") return false;
    if (item.isLatestSettled === true) return true;
    if (!Array.isArray(turns) || turns.length === 0) return false;
    const lastIdx = turns.length - 1;
    const lastTurn = turns[lastIdx];
    if (!lastTurn || lastTurn.isStreaming) return false;
    if (item.turnIndex !== undefined && item.turnIndex === lastIdx) return true;
    const blk = item.block;
    if (!blk || !Array.isArray(lastTurn.captureBlocks)) return false;
    return lastTurn.captureBlocks.some(
      (b) => b && (b === blk || (blk.blockId && b.blockId === blk.blockId))
    );
  }

  /** Return true when a staged fileSpec represents a test-failure log attachment. */
  static isTestFailureFileSpec(spec = null) {
    if (!spec || typeof spec !== "object") return false;
    if (spec.isFailureLog || spec.is_failure_log || spec.logSha12) return true;
    if (FailureLogDeduplicator.isFailureLogRecord(spec)) return true;
    const rawName = String(
      spec.upload_name || spec.uploadName || spec.name || spec.safeName || spec.rel_path || ""
    ).trim();
    return /(?:^|[_/.-])(?:last_test_(?:output|run)|sprint_fail|test_fail|failure_log)/i.test(
      rawName
    );
  }

  /** Strip prior test-failure fileSpecs from state.lastOutbound on discovery sub-turns. */
  static clearSubturnFailureSpecs(ctrl) {
    const lastOut = ctrl?.state?.lastOutbound;
    if (!lastOut || typeof lastOut !== "object" || !Array.isArray(lastOut.fileSpecs)) {
      return false;
    }
    const prev = lastOut.fileSpecs;
    if (prev.length === 0) return false;
    const filtered = prev.filter((sp) => !SprintRepairPromotionGuard.isTestFailureFileSpec(sp));
    if (filtered.length === prev.length) return false;
    ctrl.state.lastOutbound = { ...lastOut, fileSpecs: filtered };
    ctrl._persistState?.();
    return true;
  }

  /** Execute unapplied mid-batch [READ]/[PROBE] turns before restaging. */
  static async interceptPendingMidBatchDiscovery(ctrl) {
    if (!ctrl || !ctrl.hasPlan?.() || ctrl.state?.inFinalAllGate) return null;
    const turns = typeof ctrl.getTurns === "function" ? ctrl.getTurns() || [] : [];
    if (!Array.isArray(turns) || turns.length === 0) return null;
    const lastIdx = turns.length - 1;
    const lastTurn = turns[lastIdx];
    if (!lastTurn || lastTurn.isStreaming) return null;
    const tNum = Number(lastTurn.turnNumber) || 0;
    const minTurn = Math.max(
      Number(ctrl.state?.batchStartTurnNumber) || 0,
      Number(ctrl.state?.manifestTurnNumber) || 0
    );
    if (
      SprintTurnWatermarkGuard.isTurnBlockedByWatermark(turns, lastIdx, {
        minTurn,
        lastProcessedTurnNumber: Number(ctrl.state?.lastProcessedTurnNumber) || 0,
        lastProcessedTurnSig: String(ctrl.state?.lastProcessedTurnSig || ""),
        inFinalAllGate: Boolean(ctrl.state?.inFinalAllGate),
        awaitingInitialStageCommit: Boolean(ctrl._awaitingInitialStageCommit),
      })
    ) {
      return null;
    }
    const blocks = Array.isArray(lastTurn.captureBlocks) ? lastTurn.captureBlocks : [];
    if (blocks.length === 0) return null;
    const hasWrite = blocks.some(
      (b) =>
        b &&
        (b.channels?.includes("FILE") ||
          b.channels?.includes("PATCH") ||
          b.hasSprintUpdateBlock ||
          b.hasSprintBlock)
    );
    if (hasWrite) return null;
    const { readBlocks, probeBlocks } = SprintDiscoveryCoalescer.collectTurnDiscovery(blocks);
    const pendingId = ctrl.state?.pendingBlockId || null;
    const pendingDisc = [...readBlocks, ...probeBlocks].filter(
      (b) =>
        b &&
        b.allTagsClosed !== false &&
        b.blockId !== pendingId &&
        !ctrl._hasBlockApplied?.(b.blockId) &&
        !ctrl.readController?.hasAutoEvaluated?.(b.blockId) &&
        !ctrl.probeController?.hasAutoEvaluated?.(b.blockId)
    );
    if (pendingDisc.length === 0) return null;
    SprintRepairPromotionGuard.clearSubturnFailureSpecs(ctrl);
    if (
      readBlocks.length > 0 &&
      probeBlocks.length > 0 &&
      typeof ctrl._maybeEvaluateCombinedBatchReadAndProbe === "function"
    ) {
      const comb = await ctrl._maybeEvaluateCombinedBatchReadAndProbe();
      if (comb !== undefined) return { matched: true, nextStep: comb };
    }
    if (typeof ctrl._evaluateMidBatchReadOrProbe === "function") {
      const mid = await ctrl._evaluateMidBatchReadOrProbe(blocks, turns, tNum);
      if (mid?.matched) return mid;
    }
    return null;
  }
}
