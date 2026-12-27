/**
 * Virtual-scroll turn watermark exemption, turn content/block-ID signature
 * deduplication, and applied-only historical block supersession guard.
 */

import { GemxConfig } from "./GemxConfig.js";

const TURN_PREFIXED_BLOCK_ID_RE = /^(?:turn|t)[-_]?\d+(?=[-_:])/i;

/** Guards virtual-scroll turn watermarks and historical block supersession. */
export class SprintTurnWatermarkGuard {
  /** Return true when index points to the newest settled DOM turn outside Stage 4. */
  static isNewestSettledTurn(turns = [], index = -1, { inFinalAllGate = false } = {}) {
    if (inFinalAllGate || !Array.isArray(turns) || turns.length === 0) return false;
    if (index !== turns.length - 1) return false;
    const turn = turns[index];
    return Boolean(turn && !turn.isStreaming);
  }

  /** Build a deterministic signature fragment for a single Mode B capture block. */
  static computeBlockSignature(block = null, { hasTurnContent = false } = {}) {
    if (!block || typeof block !== "object") return "";
    const raw = String(block.rawText || "").trim();
    const rawId = String(block.blockId || "").trim();
    const normId =
      raw || hasTurnContent ? rawId.replace(TURN_PREFIXED_BLOCK_ID_RE, "turn") : rawId;
    const channels = Array.isArray(block.channels) ? block.channels.join(",") : "";
    const paths = [
      ...(Array.isArray(block.filePaths) ? block.filePaths : []),
      ...(Array.isArray(block.patchPaths) ? block.patchPaths : []),
      ...(Array.isArray(block.readPaths) ? block.readPaths : []),
    ].join(",");
    const rawHash = raw ? GemxConfig.fnv1aHex(raw) : "";
    if (!normId && !channels && !paths && !rawHash) return "";
    return `${normId}|${channels}|${paths}|${rawHash}`;
  }

  /** Compute a 16-hex content and block-ID digest for a settled conversation turn. */
  static computeTurnSignature(turn = null, explicitBlocks = null) {
    if (!turn || typeof turn !== "object") return "";
    const prose = String(
      turn.responseText ?? turn.rawVisibleText ?? turn.modelText ?? ""
    ).trim();
    const prompt = String(turn.promptText ?? "").trim();
    const blocks = Array.isArray(explicitBlocks)
      ? explicitBlocks
      : Array.isArray(turn.captureBlocks)
      ? turn.captureBlocks
      : [];
    const hasTurnContent = Boolean(prose || prompt);
    const blockSigs = blocks
      .map((b) => SprintTurnWatermarkGuard.computeBlockSignature(b, { hasTurnContent }))
      .filter(Boolean);
    const fallbackUid = String(turn.turnUid || turn.messageId || "").trim();
    if (!prose && !prompt && blockSigs.length === 0 && !fallbackUid) return "";
    const proseHash = prose ? GemxConfig.fnv1aHex(prose) : "";
    const promptHash = prompt ? GemxConfig.fnv1aHex(prompt) : "";
    const payload = `${proseHash}::${promptHash}::${fallbackUid}::${blockSigs.join("||")}`;
    return `${GemxConfig.fnv1aHex("A:" + payload)}${GemxConfig.fnv1aHex("B:" + payload)}`;
  }

  /** Return true when turn matches the recorded lastProcessedTurnSig digest. */
  static hasProcessedTurnSignature(turn = null, stateOrSig = null, explicitBlocks = null) {
    const recorded =
      typeof stateOrSig === "string"
        ? stateOrSig.trim()
        : String(stateOrSig?.lastProcessedTurnSig || "").trim();
    if (!recorded) return false;
    const current = SprintTurnWatermarkGuard.computeTurnSignature(turn, explicitBlocks);
    return Boolean(current && current === recorded);
  }

  /** Return true when the newest settled turn bypasses virtual-scroll watermarks. */
  static shouldBypassWatermark(
    turns = [],
    index = -1,
    {
      minTurn = 0,
      lastProcessedTurnNumber = 0,
      lastProcessedTurnSig = "",
      startHereWatermarkTurn = 0,
      skippedBlockIds = null,
      inFinalAllGate = false,
      awaitingInitialStageCommit = false,
    } = {}
  ) {
    if (awaitingInitialStageCommit) return false;
    if (!SprintTurnWatermarkGuard.isNewestSettledTurn(turns, index, { inFinalAllGate })) {
      return false;
    }
    const turn = turns[index];
    const tNum = Number(turn?.turnNumber) || 0;
    if (tNum <= 0) return false;
    const rawWm = Number(lastProcessedTurnNumber) || 0;
    const effMin = Number(minTurn) || 0;
    const startHereWm = Number(startHereWatermarkTurn) || 0;
    const recordedSig = String(lastProcessedTurnSig || "").trim();
    if (SprintTurnWatermarkGuard.hasProcessedTurnSignature(turn, recordedSig)) {
      return false;
    }
    const skippedSet =
      skippedBlockIds instanceof Set
        ? skippedBlockIds
        : Array.isArray(skippedBlockIds)
        ? new Set(skippedBlockIds)
        : null;
    if (skippedSet && skippedSet.size > 0) {
      const ids = (Array.isArray(turn?.captureBlocks) ? turn.captureBlocks : [])
        .map((b) => String(b?.blockId || "").trim())
        .filter(Boolean);
      if (ids.length > 0 && ids.every((id) => skippedSet.has(id))) {
        return false;
      }
    }
    if (startHereWm > 0 && tNum <= startHereWm && !recordedSig) {
      return false;
    }
    if (rawWm > 0 && tNum < rawWm) return true;
    if (rawWm > 0 && tNum === rawWm && (tNum <= effMin || Boolean(recordedSig))) {
      return true;
    }
    if (rawWm === 0 && effMin > 0 && tNum < effMin) return true;
    return false;
  }

  /** Return true when turn is older than active watermarks and not exempted. */
  static isTurnBlockedByWatermark(
    turns = [],
    index = -1,
    {
      minTurn = 0,
      lastProcessedTurnNumber = 0,
      lastProcessedTurnSig = "",
      inFinalAllGate = false,
      awaitingInitialStageCommit = false,
    } = {}
  ) {
    if (!Array.isArray(turns) || index < 0 || index >= turns.length) return true;
    const turn = turns[index];
    if (!turn || turn.isStreaming) return true;
    if (SprintTurnWatermarkGuard.hasProcessedTurnSignature(turn, lastProcessedTurnSig)) {
      return true;
    }
    const tNum = Number(turn.turnNumber) || 0;
    const effMin = Number(minTurn) || 0;
    const rawWm = Number(lastProcessedTurnNumber) || 0;
    if (tNum > effMin && tNum > rawWm) return false;
    return !SprintTurnWatermarkGuard.shouldBypassWatermark(turns, index, {
      minTurn: effMin,
      lastProcessedTurnNumber: rawWm,
      lastProcessedTurnSig,
      inFinalAllGate,
      awaitingInitialStageCommit,
    });
  }

  /** Record monotonic lastProcessedTurnNumber and lastProcessedTurnSig on state. */
  static recordProcessedTurn(state = null, turnOrNumber = 0, explicitBlocks = null) {
    if (!state || typeof state !== "object") return { turnNumber: 0, turnSig: "" };
    const isTurnObj = Boolean(turnOrNumber && typeof turnOrNumber === "object");
    const tNum = isTurnObj
      ? Number(turnOrNumber.turnNumber) || 0
      : Number(turnOrNumber) || 0;
    const prevWm = Number(state.lastProcessedTurnNumber) || 0;
    if (Number.isFinite(tNum) && tNum > prevWm) {
      state.lastProcessedTurnNumber = tNum;
    }
    const sig = isTurnObj
      ? SprintTurnWatermarkGuard.computeTurnSignature(turnOrNumber, explicitBlocks)
      : Array.isArray(explicitBlocks) && explicitBlocks.length > 0
      ? SprintTurnWatermarkGuard.computeTurnSignature(
          { captureBlocks: explicitBlocks },
          explicitBlocks
        )
      : "";
    if (sig) state.lastProcessedTurnSig = sig;
    return { turnNumber: state.lastProcessedTurnNumber || 0, turnSig: sig };
  }

  /** Advance Start-Here turn watermarks to maxDomTurn and auto-skip prior stale blocks. */
  static applyStartHereTurnWatermark(ctrl, targetBatch = null, explicitTurns = null) {
    if (!ctrl || !ctrl.state || typeof ctrl.state !== "object") {
      return { maxDomTurn: 0, batchStartTurnNumber: 0, lastProcessedTurnNumber: 0, skippedBlockIds: [] };
    }
    const st = ctrl.state;
    const turns = Array.isArray(explicitTurns)
      ? explicitTurns
      : Array.isArray(ctrl.getTurns?.())
      ? ctrl.getTurns()
      : [];
    let maxDomTurn = 0;
    let latestTurn = null;
    for (const turn of turns) {
      const tNum = Number(turn?.turnNumber) || 0;
      if (tNum >= maxDomTurn && tNum > 0) {
        maxDomTurn = tNum;
        latestTurn = turn;
      }
    }
    if (maxDomTurn > 0) {
      st.batchStartTurnNumber = Math.max(Number(st.batchStartTurnNumber) || 0, maxDomTurn);
      st.lastProcessedTurnNumber = Math.max(Number(st.lastProcessedTurnNumber) || 0, maxDomTurn);
      st.startHereWatermarkTurn = Math.max(Number(st.startHereWatermarkTurn) || 0, maxDomTurn);
      const latestSig = SprintTurnWatermarkGuard.computeTurnSignature(latestTurn);
      if (latestSig) st.lastProcessedTurnSig = latestSig;
    }
    const skippedSet = new Set(
      Array.isArray(st.skippedHistoricalBlockIds) ? st.skippedHistoricalBlockIds : []
    );
    const newlySkipped = [];
    const batchId = String(targetBatch?.id || "").trim();
    for (const turn of turns) {
      const tNum = Number(turn?.turnNumber) || 0;
      if (maxDomTurn <= 0 || tNum > maxDomTurn) continue;
      for (const blk of Array.isArray(turn?.captureBlocks) ? turn.captureBlocks : []) {
        const bid = String(blk?.blockId || "").trim();
        if (!bid || !blk?.isCaptureBlock) continue;
        const ch = Array.isArray(blk.channels) ? blk.channels : [];
        const isQuar = Boolean(
          blk.quarantined ||
            ctrl._quarantinedBlockIds?.has?.(bid) ||
            st.pendingBlockId === bid ||
            st.pendingQuarantineBlockId === bid
        );
        const isWriteBlk =
          ch.includes("FILE") || ch.includes("PATCH") || ch.includes("SPRINT_UPDATE") || blk.hasSprintUpdateBlock;
        if (!isWriteBlk && !isQuar) continue;
        if (!isQuar && ctrl._hasBlockApplied?.(bid)) continue;
        skippedSet.add(bid);
        newlySkipped.push(bid);
        ctrl._quarantinedBlockIds?.delete?.(bid);
        if (st.pendingBlockId === bid) st.pendingBlockId = null;
        if (st.pendingQuarantineBlockId === bid) st.pendingQuarantineBlockId = null;
        ctrl.onBlockStateUpdate?.(bid, {
          busy: false,
          conflict: false,
          highRiskBlocked: false,
          quarantined: false,
          quarantineInfo: null,
          quarantineErrors: [],
          pendingSource: null,
          badgeText: SprintTurnWatermarkGuard.formatStaleBlockBadge({ staleReason: "start_here_skip", batchId }),
          badgeTone: "info",
        });
      }
    }
    ctrl._quarantinedBlockIds?.clear?.();
    st.pendingBlockId = null;
    st.pendingQuarantineBlockId = null;
    st.inQuarantineRepair = false;
    st.in422QuarantineRepair = false;
    st.skippedHistoricalBlockIds = Array.from(skippedSet).slice(-250);
    return {
      maxDomTurn,
      batchStartTurnNumber: Number(st.batchStartTurnNumber) || 0,
      lastProcessedTurnNumber: Number(st.lastProcessedTurnNumber) || 0,
      skippedBlockIds: newlySkipped,
    };
  }

  /** Classify a non-latest candidate block into fresh vs superseded/failed/stage4 stale. */
  static classifyHistoricalCandidate(
    item,
    {
      turnCount = 0,
      maxDomTurn = 0,
      newestAppliedIdxByRel = null,
      newestFullFileIdxByRel = null,
      verifiedLow = null,
      inFinalAllGate = false,
    } = {}
  ) {
    if (!item || typeof item !== "object" || item.isLatestSettled) {
      return { isStale: false, staleReason: "", supersededByApplied: false };
    }
    const { turnNumber = 0, turnIndex = 0, block = {}, normFiles = [], turnFailed = false } = item;
    const hasNewerDomTurn = turnIndex < turnCount - 1 || maxDomTurn > turnNumber;
    const supersededByApplied =
      normFiles.length > 0 &&
      !block.hasIncompletePart &&
      newestAppliedIdxByRel instanceof Map &&
      normFiles.some((f) => (newestAppliedIdxByRel.get(f.toLowerCase()) ?? -1) > turnIndex);
    if (supersededByApplied) {
      return { isStale: true, staleReason: "superseded", supersededByApplied: true };
    }
    if (hasNewerDomTurn && (turnFailed || Boolean(block.quarantined))) {
      return { isStale: true, staleReason: "failed_turn", supersededByApplied: false };
    }
    const hasUpd = Boolean(
      block.hasSprintUpdateBlock || (block.channels || []).includes("SPRINT_UPDATE")
    );
    const allVerified =
      (!hasUpd || hasNewerDomTurn) &&
      normFiles.length > 0 &&
      !block.hasIncompletePart &&
      verifiedLow instanceof Set &&
      normFiles.every((f) => verifiedLow.has(f.toLowerCase()));
    if (allVerified) {
      return { isStale: true, staleReason: "verified_on_disk", supersededByApplied: false };
    }
    if (Boolean(inFinalAllGate) && (normFiles.length > 0 || hasNewerDomTurn)) {
      return { isStale: true, staleReason: "stage4_gate", supersededByApplied: false };
    }
    const overwrittenByNewerFile =
      !hasUpd &&
      normFiles.length > 0 &&
      !block.hasIncompletePart &&
      newestFullFileIdxByRel instanceof Map &&
      normFiles.every((f) => (newestFullFileIdxByRel.get(f.toLowerCase()) ?? -1) > turnIndex);
    if (overwrittenByNewerFile) {
      return {
        isStale: true,
        staleReason: "overwritten_by_newer_file",
        supersededByApplied: false,
      };
    }
    return { isStale: false, staleReason: "", supersededByApplied: false };
  }

  /** Format the Mode B bar badge for a resolved non-replayed historical block. */
  static formatStaleBlockBadge(item = null) {
    if (item?.staleReason === "start_here_skip") {
      return item?.batchId
        ? `⏭️ Skipped historical block (Start Here → ${item.batchId})`
        : "⏭️ Skipped historical block (Start Here)";
    }
    if (item?.supersededByApplied === true || item?.staleReason === "superseded") {
      return "⏭️ Skipped stale historical block (superseded by newer turn)";
    }
    if (item?.staleReason === "verified_on_disk") {
      return "✅ Already verified on disk";
    }
    if (item?.staleReason === "stage4_gate") {
      return "⏭️ Ignored historical block in Final Gate";
    }
    return "⏭️ Ignored block from earlier failed turn";
  }
}
