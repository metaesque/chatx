import { GemxConfig } from "./GemxConfig.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";
import { ProbeCardController } from "./ProbeCardController.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintExecutionGatekeeper } from "./SprintExecutionGatekeeper.js";
import { PromptCatalog } from "../core/prompts/PromptCatalog.js";

const FIVE_TICKS = "\x60".repeat(5);
const PROBE_OPEN_RE = /^\s*\[PROBE\]\s*$/im;
const READ_ANY_RE = /^\s*\[READ(?:\s*:|\s|\])/im;
const EMAIL_READ_OPEN_RE = /^\s*\[EMAIL_READ\]\s*$/im;
const EMAIL_DRAFT_OPEN_RE = /^\s*\[EMAIL_DRAFT\]\s*$/im;
const EMAIL_PACK_THRESHOLD_BYTES = 12288;
const PAD_TAIL_RE = /\n*\[WMC-FILE-PAD\b[^\]]*\]\s*$/i;

/** Coalesces SprintController READ and PROBE discovery turns into single-pack POST /probe calls. */
export class SprintDiscoveryCoalescer {
  /** Clamps rawTurn to a positive integer >= 1 using fallback when invalid. */
  static clampTurnNumber(rawTurn, fallback = 1) {
    const fb =
      Number.isFinite(Number(fallback)) && Number(fallback) >= 1
        ? Math.trunc(Number(fallback))
        : 1;
    if (rawTurn === null || rawTurn === undefined || rawTurn === "" || typeof rawTurn === "boolean") {
      return fb;
    }
    const parsed = Math.trunc(Number(rawTurn));
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : fb;
  }

  /** Resolves a positive 1-indexed turn number across capture blocks, turns, or fallback. */
  static resolveTurnNumber(blocks = [], turns = [], fallback = 1) {
    const blkList = Array.isArray(blocks) ? blocks : [];
    for (let i = blkList.length - 1; i >= 0; i--) {
      const n = Number(blkList[i]?.turnNumber);
      if (Number.isFinite(n) && typeof blkList[i]?.turnNumber !== "boolean" && n >= 1) {
        return Math.trunc(n);
      }
    }
    const turnList = Array.isArray(turns) ? turns : [];
    for (let i = turnList.length - 1; i >= 0; i--) {
      const n = Number(turnList[i]?.turnNumber);
      if (Number.isFinite(n) && typeof turnList[i]?.turnNumber !== "boolean" && n >= 1) {
        return Math.trunc(n);
      }
    }
    return SprintDiscoveryCoalescer.clampTurnNumber(fallback, 1);
  }

  /** Strips a leading slash model header or [XHIGH|HIGH|MED|LOW|NONE] gear line from reply text. */
  static stripLeadingGearHeader(rawReply = "") {
    return GemxConfig.stripLeadingGearTag(String(rawReply || "")).trim();
  }

  /** Resolves Turn-2 Blueprint discovery follow-up routing switching Carbon-T1 Recon to 4 Neon HIGH. */
  static resolveBlueprintFollowupRouting(seed = {}, opts = {}) {
    const srcSeed = seed && typeof seed === "object" ? seed : {};
    const options = opts && typeof opts === "object" ? opts : {};
    const isDataOnly = Boolean(srcSeed.data_only || srcSeed.dataOnly);
    const kind = String(options.kind || srcSeed.kind || (isDataOnly ? "corpus" : "impl")).trim().toLowerCase() || "impl";
    const seedTier = ModelTierExecutionHelper.normalizeTier(srcSeed.tier || "");
    const seedModel = String(srcSeed.model || "").trim();
    const seedFam = ModelTierExecutionHelper.extractModelFamily(seedModel);
    const seedGear = ModelTierExecutionHelper.normalizeGear(srcSeed.gear || "");
    const rawPrompt = typeof options.prompt === "string" ? options.prompt : null;
    const slash = rawPrompt ? ModelTierExecutionHelper.parseHomeRowHeader(rawPrompt) : null;
    const isLifecycleSlash = Boolean(
      slash?.model &&
        ((slash.family === "carbon" && (slash.effectiveGear === "MED" || slash.effectiveGear === "HIGH")) ||
          (slash.family === "neon" && slash.effectiveGear === "HIGH"))
    );
    const hasCustomSlash = Boolean(slash?.model && !isLifecycleSlash);
    const switchToNeonBlueprint = Boolean(
      !hasCustomSlash &&
      seedTier !== GemxConfig.MODEL_TIERS.FRONTIER &&
      (!seedFam || seedFam === "neon" || (seedFam === "carbon" && (!seedGear || seedGear === "MED" || seedGear === "HIGH")))
    );
    const bpDefault = ModelTierExecutionHelper.BLUEPRINT_ROUTING;
    const spec = switchToNeonBlueprint
      ? {
          role: "blueprint",
          outboundKind: options.outboundKind || "discovery_followup",
          kind,
          tier: bpDefault.tier,
          model: bpDefault.model,
          gear: bpDefault.gear,
          allowFamilySwitch: true,
          ...(rawPrompt !== null ? { prompt: rawPrompt } : {}),
        }
      : {
          tier: slash?.model ? "" : seedTier,
          model: slash?.model || seedModel,
          gear: (slash?.hasExplicitGear ? slash.gear : "") || seedGear || "HIGH",
          kind,
          allowFamilySwitch: Boolean(slash?.model || seedModel || seedTier),
          ...(rawPrompt !== null ? { prompt: rawPrompt } : {}),
        };
    const routed = ModelTierExecutionHelper.resolveBatchRouting(spec, {
      activeModel: options.activeModel || seedModel || "",
      baselineModel: switchToNeonBlueprint ? bpDefault.baselineModel : undefined,
      allowFamilySwitch: switchToNeonBlueprint || Boolean(slash?.model || seedModel || seedTier),
      neonQuotaExhausted: Boolean(options.neonQuotaExhausted),
      tierConfig: options.tierConfig || null,
      discoveredCatalog: options.discoveredCatalog || null,
      kind,
    });
    const baselineModel = switchToNeonBlueprint ? bpDefault.baselineModel : (routed.baselineModel || routed.model);
    return {
      tier: routed.tier,
      model: routed.model,
      gear: routed.gear,
      slashHeader: routed.slashHeader,
      allowFamilySwitch: Boolean(switchToNeonBlueprint || routed.allowFamilySwitch),
      baselineModel,
      activeModel: routed.model,
      switchToNeonBlueprint,
      prompt: rawPrompt !== null ? ModelTierExecutionHelper.applySlashHeaderToPrompt(rawPrompt, routed.model, routed.gear) : null,
    };
  }

  /** Resolves next monotonic F{n} file-pad ID from compactionGuard or ledger, defaulting to F1. */
  static resolveNextFilePadId(guardOrLedger = null) {
    let cand = null;
    try {
      if (typeof guardOrLedger?.nextFilePadId === "function") cand = guardOrLedger.nextFilePadId();
      else if (typeof guardOrLedger?.getLedger === "function") {
        const led = guardOrLedger.getLedger();
        if (typeof led?.nextFilePadId === "function") cand = led.nextFilePadId();
      } else if (typeof guardOrLedger?.ledger?.nextFilePadId === "function") {
        cand = guardOrLedger.ledger.nextFilePadId();
      }
      if (!cand) {
        const pads = guardOrLedger?.filePads || guardOrLedger?.ledger?.filePads || guardOrLedger?.getLedger?.()?.filePads;
        if (Array.isArray(pads) && pads.length > 0) {
          let maxN = 0;
          for (const fp of pads) {
            const m = String(fp?.fileId || fp?.file_id || "").match(/^F([1-9]\d*)$/i);
            if (m) maxN = Math.max(maxN, Number(m[1]));
          }
          if (maxN > 0) cand = `F${maxN + 1}`;
        }
      }
    } catch (_) {}
    const norm = String(cand || "").trim().toUpperCase();
    return /^F[1-9]\d*$/.test(norm) ? norm : "F1";
  }

  static READ_CONVERGENCE_NUDGE_MARKER = "CONVERGENCE NUDGE (";

  static _isYoloAutonomy(ctrl) {
    const st = ctrl?.state && typeof ctrl.state === "object" ? ctrl.state : {};
    const explicit = String(
      (st.autonomyMode && st.autonomyMode !== "yolo" ? st.autonomyMode : "") ||
        st.plan?.autonomy_mode ||
        st.seedManifest?.autonomy_mode ||
        st.autonomyMode ||
        "yolo"
    )
      .trim()
      .toLowerCase();
    return explicit === "yolo";
  }

  /** Returns true when ctrl owns an active or Turn-0 YOLO sprint plan or Stage-0 seed on the tab. */
  static ownsYoloTab(ctrl, turns = null) {
    if (!ctrl || typeof ctrl !== "object") return false;
    if (!SprintDiscoveryCoalescer._isYoloAutonomy(ctrl)) return false;
    const st = ctrl.state && typeof ctrl.state === "object" ? ctrl.state : {};
    const status = String(st.status || "IDLE").trim().toUpperCase();
    if (status === "COMPLETED" || status === "STOPPED" || status === "HANDOFF_DONE" || status.startsWith("HALTED_")) {
      return false;
    }
    const hasPlan =
      typeof ctrl.hasPlan === "function"
        ? Boolean(ctrl.hasPlan())
        : Boolean(Array.isArray(st.plan?.batches) && st.plan.batches.length > 0);
    const hasSeed =
      typeof ctrl.hasSeed === "function"
        ? Boolean(ctrl.hasSeed())
        : Boolean(st.seedManifest && typeof st.seedManifest === "object" && st.seedManifest.sprint_id);
    if (hasPlan || hasSeed || Boolean(ctrl._loopRunning) || Boolean(ctrl.isRunning?.())) {
      return Boolean(hasPlan || hasSeed || ctrl._loopRunning || ctrl.isRunning?.());
    }
    if (Boolean(ctrl.yoloAutoStart) && status === "IDLE" && Array.isArray(turns) && turns.length >= 1 && turns.length <= 2) {
      const lastTurn = turns[turns.length - 1];
      if (lastTurn && !lastTurn.isStreaming && Array.isArray(lastTurn.captureBlocks)) {
        return lastTurn.captureBlocks.some((b) => Boolean(b && b.hasSprintBlock && b.allTagsClosed !== false));
      }
    }
    return false;
  }

  static _isEmailDraftBlock(blk) {
    if (!blk || typeof blk !== "object") return false;
    const ch = Array.isArray(blk.channels) ? blk.channels : [];
    return (
      Boolean(blk.hasEmailDraftBlock || blk.isEmailDraftBlock) ||
      ch.includes("EMAIL_DRAFT") ||
      EMAIL_DRAFT_OPEN_RE.test(String(blk.rawText || ""))
    );
  }

  static _isPureReadTurnBlocks(blocks = []) {
    const list = Array.isArray(blocks) ? blocks.filter(Boolean) : [];
    if (list.length === 0) return false;
    for (const blk of list) {
      const ch = Array.isArray(blk.channels) ? blk.channels : [];
      if (
        blk.hasSprintBlock ||
        blk.hasSprintUpdateBlock ||
        blk.hasPatchBlock ||
        blk.hasAppendBlock ||
        SprintDiscoveryCoalescer._isEmailDraftBlock(blk) ||
        ch.some((c) => c === "FILE" || c === "PATCH" || c === "APPEND" || c === "SPRINT" || c === "SPRINT_UPDATE") ||
        /^\s*\[(?:FILE|PATCH|APPEND|SPRINT|SPRINT_UPDATE)(?::|\])/im.test(String(blk.rawText || ""))
      ) {
        return false;
      }
    }
    const disc = SprintDiscoveryCoalescer.collectTurnDiscovery(list);
    return disc.readBlocks.length > 0 || disc.emailReadBlocks.length > 0;
  }

  /** Counts contiguous trailing pure discovery READ turns across turns and optional currentBlocks. */
  static countConsecutiveReadTurns(turns = [], currentBlocks = null) {
    const turnList = Array.isArray(turns) ? turns.filter(Boolean) : [];
    const curList = Array.isArray(currentBlocks) ? currentBlocks.filter(Boolean) : null;
    let count = 0;
    let startIdx = turnList.length - 1;
    if (curList && curList.length > 0) {
      if (!SprintDiscoveryCoalescer._isPureReadTurnBlocks(curList)) return 0;
      count = 1;
      const lastTurn = startIdx >= 0 ? turnList[startIdx] : null;
      const lastBlocks = Array.isArray(lastTurn?.captureBlocks) ? lastTurn.captureBlocks : [];
      const curIds = new Set(curList.map((b) => b?.blockId).filter(Boolean));
      const sameLastTurn =
        lastTurn &&
        (lastTurn.captureBlocks === currentBlocks ||
          (curList[0]?.turnNumber !== undefined && Number(curList[0].turnNumber) === Number(lastTurn.turnNumber)) ||
          (curIds.size > 0 && lastBlocks.some((b) => b?.blockId && curIds.has(b.blockId))));
      if (sameLastTurn) startIdx -= 1;
    }
    for (let i = startIdx; i >= 0; i--) {
      if (!SprintDiscoveryCoalescer._isPureReadTurnBlocks(turnList[i]?.captureBlocks || [])) break;
      count += 1;
    }
    return count;
  }

  /** Appends consecutive-READ convergence nudge via PromptCatalog. */
  static appendReadConvergenceNudge(promptText = "", opts = {}) {
    const base = String(promptText || "");
    const threshold = Math.max(2, Number(opts?.threshold) || 2);
    const explicitCount = Number(opts?.consecutiveReads);
    const count =
      Number.isFinite(explicitCount) && explicitCount >= 0
        ? Math.trunc(explicitCount)
        : SprintDiscoveryCoalescer.countConsecutiveReadTurns(
            opts?.turns || [],
            opts?.currentBlocks || null
          );
    if (count < threshold || base.includes(SprintDiscoveryCoalescer.READ_CONVERGENCE_NUDGE_MARKER)) {
      return base;
    }
    const targetArtifact = opts?.inDiscovery
      ? "[SPRINT] ... [/SPRINT] JSON manifest"
      : "[PATCH:...] or [FILE:...]";
    const body = PromptCatalog.renderSection(
      "sprint_prebatch_contract",
      "Consecutive-Read Convergence Nudge",
      { CONSECUTIVE_READS: count }
    )
      .replace(/^-\s*/, "")
      .replace(/\x60/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const hdr = `${SprintDiscoveryCoalescer.READ_CONVERGENCE_NUDGE_MARKER}${count} consecutive [READ] turns):`;
    const nudge = `${hdr} ${body} (${targetArtifact}).`;
    return base.trim() ? `${base.trimEnd()}\n\n${nudge}` : nudge;
  }

  /** Extracts readBlocks, probeBlocks, emailReadBlocks (excluding EMAIL_DRAFT), and capped readPaths. */
  static collectTurnDiscovery(captureBlocks = [], explicitReadPaths = null) {
    const blocks = Array.isArray(captureBlocks) ? captureBlocks.filter(Boolean) : [];
    const readBlocks = [];
    const probeBlocks = [];
    const emailReadBlocks = [];
    const collectedPaths = Array.isArray(explicitReadPaths) ? [...explicitReadPaths] : [];

    for (const blk of blocks) {
      if (SprintDiscoveryCoalescer._isEmailDraftBlock(blk)) continue;
      const channels = Array.isArray(blk.channels) ? blk.channels : [];
      const rawText = String(blk.rawText || "");
      const hasProbe =
        Boolean(blk.isProbeBlock) || channels.includes("PROBE") || PROBE_OPEN_RE.test(rawText);
      const hasRead =
        Boolean(blk.hasReadBlock) || channels.includes("READ") || READ_ANY_RE.test(rawText);
      const hasEmailRead =
        Boolean(blk.hasEmailReadBlock || blk.isEmailReadBlock) ||
        channels.includes("EMAIL_READ") ||
        EMAIL_READ_OPEN_RE.test(rawText);

      if (hasProbe) probeBlocks.push(blk);
      if (hasEmailRead) emailReadBlocks.push(blk);
      const sibPaths = hasProbe ? ProbeCardController.extractSiblingReadPaths(rawText) : [];
      const blkReads =
        hasProbe
          ? sibPaths
          : hasRead
          ? Array.isArray(blk.readPaths) && blk.readPaths.length > 0
            ? blk.readPaths
            : GemxConfig.parseReadPaths(rawText)
          : [];
      if (hasRead || blkReads.length > 0) readBlocks.push(blk);
      if (!Array.isArray(explicitReadPaths) || explicitReadPaths.length === 0) {
        collectedPaths.push(...blkReads);
      }
    }

    const cap = Math.max(1, Number(GemxConfig.SPRINT?.MAX_READ_FILES) || 12);
    const readPaths = Array.from(
      new Set(collectedPaths.map((p) => String(p || "").trim()).filter(Boolean))
    ).slice(0, cap);
    return { readBlocks, probeBlocks, emailReadBlocks, readPaths };
  }

  /** Marks READ, PROBE, and EMAIL_READ blocks evaluated across discovery controllers. */
  static markBlocksEvaluated(ctrl, readBlocks = [], probeBlocks = [], opts = {}) {
    const rList = Array.isArray(readBlocks) ? readBlocks.filter(Boolean) : [];
    const pList = Array.isArray(probeBlocks) ? probeBlocks.filter(Boolean) : [];
    const eList = Array.isArray(opts?.emailReadBlocks)
      ? opts.emailReadBlocks.filter((b) => b && !SprintDiscoveryCoalescer._isEmailDraftBlock(b))
      : [];
    if (rList.length > 0 && ctrl?.readController) {
      if (opts.coalescedWithProbe && typeof ctrl.readController._markCoalescedWithProbe === "function") {
        ctrl.readController._markCoalescedWithProbe(
          rList,
          opts.readStatus || "SENT_AUTO",
          opts.autoSend !== false
        );
      } else {
        for (const rb of rList) {
          if (rb.blockId) ctrl.readController.markEvaluated?.(rb.blockId);
        }
      }
    }
    if (pList.length > 0 && ctrl?.probeController) {
      for (const pb of pList) {
        if (pb.blockId) ctrl.probeController.markEvaluated?.(pb.blockId);
      }
    }
    const emailCtrl =
      ctrl?.emailReadController || ctrl?.emailCardMountAdapter?.emailReadController || null;
    if (eList.length > 0 && emailCtrl) {
      for (const eb of eList) {
        if (eb.blockId) emailCtrl.markEvaluated?.(eb.blockId);
      }
    }
  }

  /** Normalizes t0 pack names to turn >= 1 and coalesces multiple packs into discovery_t{turn}_{scope6}.txt. */
  static normalizeAndCoalesceSpecs(rawSpecs = [], replyText = "", turnNumber = 1, scopeHint = "/app", opts = {}) {
    const turnNum = SprintDiscoveryCoalescer.clampTurnNumber(turnNumber, 1);
    let reply = String(replyText || "");
    const seen = new Set();
    const unique = [];

    for (const raw of Array.isArray(rawSpecs) ? rawSpecs : []) {
      if (!raw || typeof raw !== "object") continue;
      const norm = SprintDiscoveryCoalescer._rewritePackNameForTurn(raw, turnNum, reply, Boolean(opts.isCombined));
      reply = norm.replyText;
      const key = String(norm.spec.rel_path || norm.spec.upload_name || norm.spec.name || "").toLowerCase();
      if (!key || !seen.has(key)) {
        if (key) seen.add(key);
        unique.push(norm.spec);
      }
    }
    if (unique.length <= 1) return { specs: unique, replyText: reply };
    const explicitId = opts.filePadId || opts.file_pad_id || (opts.compactionGuard || opts.ledger ? SprintDiscoveryCoalescer.resolveNextFilePadId(opts.compactionGuard || opts.ledger) : null);
    return SprintDiscoveryCoalescer._mergeIntoSingleDiscoveryPack(unique, reply, turnNum, scopeHint, explicitId);
  }

  /** Executes a coalesced READ+PROBE+EMAIL_READ discovery turn via POST /probe with fallbacks. */
  static async executeCoalescedProbe(ctrl, opts = {}) {
    const probeBlocks = Array.isArray(opts.probeBlocks) ? opts.probeBlocks.filter(Boolean) : [];
    const readBlocks = Array.isArray(opts.readBlocks) ? opts.readBlocks.filter(Boolean) : [];
    const emailReadBlocks = (Array.isArray(opts.emailReadBlocks) ? opts.emailReadBlocks : []).filter(
      (b) => b && !SprintDiscoveryCoalescer._isEmailDraftBlock(b)
    );
    const readPaths = Array.isArray(opts.readPaths) ? opts.readPaths : [];
    const turnNum = SprintDiscoveryCoalescer.clampTurnNumber(opts.turnNumber, 1);
    const gear = String(opts.gear || "HIGH").trim() || "HIGH";
    const prov = SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl);
    const scopeHint = prov.chatScope || ctrl?.pathScopeGetter?.() || "/app";
    const guard = opts.compactionGuard || ctrl?.compactionGuard || ctrl?.injector?.compactionGuard || null;
    const filePadId = SprintDiscoveryCoalescer.resolveNextFilePadId(guard);

    SprintDiscoveryCoalescer.markBlocksEvaluated(ctrl, readBlocks, []);
    const probePayload = SprintDiscoveryCoalescer._buildProbePayload(probeBlocks, opts.extractProbeFn);
    const probeRes = await ctrl.bridge.runProbe(probePayload, {
      allowNonAllowlist: false,
      allowCatastrophic: false,
      useSandbox: true,
      gearTag: `[${gear}]`,
      probeRound: opts.probeRound ?? 1,
      maxRounds: opts.maxRounds ?? 1,
      turnNumber: turnNum,
      file_pad_id: filePadId,
      ...(readPaths.length > 0 ? { readFiles: readPaths } : {}),
      ...prov,
    });

    if (!probeRes?.ok || !probeRes.data) {
      return { ok: false, status: probeRes?.status || 0, turnNumber: turnNum, probeRes };
    }

    const fb = await SprintDiscoveryCoalescer._maybeRunFallbackRead(
        ctrl, probeRes.data, readPaths, turnNum, prov, filePadId
    );
    const em = await SprintDiscoveryCoalescer._maybeRunEmailReads(
      ctrl,
      emailReadBlocks,
      turnNum,
      prov
    );
    const cleanProbe = SprintDiscoveryCoalescer.stripLeadingGearHeader(probeRes.data.formatted_reply || "");
    const rawBody = [fb.readSection, em.emailSection, cleanProbe].filter(Boolean).join("\n\n");
    const mergedRawSpecs = [
      ...(fb.readData?.file_specs || []),
      ...(em.emailData?.file_specs || []),
      ...(probeRes.data.file_specs || []),
    ];
    const packedSpecs = SprintDiscoveryCoalescer._packOversizedReplyIfNeeded(
      mergedRawSpecs,
      rawBody,
      turnNum,
      scopeHint,
      "discovery",
      filePadId
    );
    const coalesced = SprintDiscoveryCoalescer.normalizeAndCoalesceSpecs(
      packedSpecs.specs,
      packedSpecs.replyText,
      turnNum,
      scopeHint,
      { isCombined: readPaths.length > 0 || emailReadBlocks.length > 0 || Boolean(probeRes.data.coalesced_read), filePadId }
    );

    const allFiles = [
      ...(fb.readData?.files || []),
      ...(em.emailData?.files || []),
      ...(probeRes.data.files || []),
      ...(probeRes.data.read_files || []),
    ];
    const fileSpecs =
      coalesced.specs.length > 0
        ? SprintBatchHydrator.extractReadPackSpecs(
            { packed: true, files: allFiles, file_specs: coalesced.specs },
            { injector: ctrl?.injector || null, compactionGuard: guard }
          )
        : [];

    if (readBlocks.length > 0 && fileSpecs.length > 0 && ctrl?.readController) {
      const scope = SprintExecutionGatekeeper._syncReadScope?.(ctrl) || {};
      ctrl.readController._recordStagedTurnSpecs?.(
        readBlocks[readBlocks.length - 1],
        fileSpecs,
        coalesced.replyText,
        false,
        { ...scope, targetTurnNumber: turnNum + 1 }
      );
    }
    SprintDiscoveryCoalescer.markBlocksEvaluated(ctrl, readBlocks, probeBlocks, {
      coalescedWithProbe: readBlocks.length > 0,
      readStatus: "SENT_AUTO",
      autoSend: true,
      emailReadBlocks,
    });
    return {
      ok: true,
      turnNumber: turnNum,
      formattedBody: coalesced.replyText,
      fileSpecs,
      probeRes,
      readData: fb.readData,
      emailData: em.emailData,
    };
  }

  /** Executes standalone EMAIL_READ discovery blocks (excluding EMAIL_DRAFT) with > 12 KB pack coalescing. */
  static async executeCoalescedEmailRead(ctrl, opts = {}) {
    const emailReadBlocks = (Array.isArray(opts.emailReadBlocks) ? opts.emailReadBlocks : []).filter(
      (b) => b && !SprintDiscoveryCoalescer._isEmailDraftBlock(b)
    );
    const turnNum = SprintDiscoveryCoalescer.clampTurnNumber(opts.turnNumber, 1);
    if (emailReadBlocks.length === 0) {
      return { ok: false, skipped: true, reason: "no_email_read_blocks", turnNumber: turnNum, formattedBody: "", fileSpecs: [] };
    }
    const prov = SprintExecutionGatekeeper.resolveBridgeProvenance(ctrl);
    const scopeHint = opts.scopeHint || prov.chatScope || ctrl?.pathScopeGetter?.() || "/app";
    const guard = opts.compactionGuard || ctrl?.compactionGuard || ctrl?.injector?.compactionGuard || null;
    const filePadId = SprintDiscoveryCoalescer.resolveNextFilePadId(guard);
    const em = await SprintDiscoveryCoalescer._maybeRunEmailReads(ctrl, emailReadBlocks, turnNum, prov);
    if (!em.ok) {
      return { ok: false, status: em.status || 0, turnNumber: turnNum, emailRes: em.emailRes };
    }
    const packed = SprintDiscoveryCoalescer._packOversizedReplyIfNeeded(
      em.emailData?.file_specs || [],
      em.emailSection,
      turnNum,
      scopeHint,
      "email_read",
      filePadId
    );
    const coalesced = SprintDiscoveryCoalescer.normalizeAndCoalesceSpecs(
      packed.specs,
      packed.replyText,
      turnNum,
      scopeHint,
      { isCombined: false, filePadId }
    );
    const fileSpecs =
      coalesced.specs.length > 0
        ? SprintBatchHydrator.extractReadPackSpecs(
            { packed: true, files: em.emailData?.files || [], file_specs: coalesced.specs },
            { injector: ctrl?.injector || null, compactionGuard: guard }
          )
        : [];
    SprintDiscoveryCoalescer.markBlocksEvaluated(ctrl, [], [], { emailReadBlocks });
    return {
      ok: true,
      turnNumber: turnNum,
      formattedBody: coalesced.replyText,
      fileSpecs,
      emailRes: em.emailRes,
      emailData: em.emailData,
    };
  }

  static async _maybeRunEmailReads(ctrl, emailReadBlocks, turnNum, prov) {
    const valid = (Array.isArray(emailReadBlocks) ? emailReadBlocks : []).filter(
      (b) => b && !SprintDiscoveryCoalescer._isEmailDraftBlock(b)
    );
    if (valid.length === 0 || typeof ctrl?.bridge?.emailRequest !== "function") {
      return { ok: true, status: 200, emailRes: null, emailData: null, emailSection: "" };
    }
    const rawText = valid.map((b) => String(b.rawText || "").trim()).filter(Boolean).join("\n\n");
    const emailRes = await ctrl.bridge.emailRequest("POST", "/email-read", {
      raw_text: rawText,
      turn_number: turnNum,
      ...prov,
    });
    if (emailRes?.ok && emailRes.data) {
      return {
        ok: true,
        status: emailRes.status || 200,
        emailRes,
        emailData: emailRes.data,
        emailSection: SprintDiscoveryCoalescer.stripLeadingGearHeader(emailRes.data.formatted_reply || ""),
      };
    }
    const errMsg = emailRes?.data?.error || emailRes?.error || "Invalid [EMAIL_READ] request.";
    return {
      ok: false,
      status: emailRes?.status || 0,
      emailRes,
      emailData: null,
      emailSection: `### [EMAIL_READ] Request Error\n- ${errMsg}`,
    };
  }

  static _packOversizedReplyIfNeeded(rawSpecs, replyText, turnNum, scopeHint, prefix = "email_read", filePadId = "F1") {
    const specs = Array.isArray(rawSpecs) ? rawSpecs.filter(Boolean) : [];
    const reply = String(replyText || "");
    if (specs.length > 0 || GemxConfig.utf8ByteLength(reply) <= EMAIL_PACK_THRESHOLD_BYTES) {
      return { specs, replyText: reply };
    }
    const cleanScope =
      String(scopeHint || "/app")
        .replace(/^\/+|\/+$/g, "")
        .replace(/[^A-Za-z0-9_.-]+/g, "_") || "local";
    const scope6 = GemxConfig.fnv1aHex(`${cleanScope}::${reply.slice(0, 256)}`).slice(0, 6);
    const name = `${prefix}_t${turnNum}_${scope6}.txt`;
    const normId = /^F[1-9]\d*$/i.test(String(filePadId || "").trim())
      ? String(filePadId).trim().toUpperCase()
      : "F1";
    const slots = { "1": scope6, "2": GemxConfig.fnv1aHex(name).slice(0, 6) };
    const content = `# METACLAW EMAIL DISCOVERY PACK\n\n${reply.trim()}\n\n[WMC-FILE-PAD id=${normId} file=${name}: 1=${slots["1"]} 2=${slots["2"]}]\n`;
    const spec = {
      name,
      upload_name: name,
      rel_path: `tasks/data/.packs/${name}`,
      mime_type: "text/plain",
      packed: true,
      bytes: GemxConfig.utf8ByteLength(content),
      lines: content.split("\n").length - 1,
      sha256_12: (GemxConfig.fnv1aHex(content) + scope6).slice(0, 12),
      content,
      manifest_files: [],
      file_pad: { file_id: normId, file_name: name, slots },
    };
    return {
      specs: [spec],
      replyText: `### [EMAIL_READ] Discovery Pack (${name}, ${spec.bytes} B)`,
    };
  }

  static async _maybeRunFallbackRead(ctrl, probeData, readPaths, turnNum, prov, filePadId = "F1") {
    if (
      readPaths.length === 0 ||
      Boolean(probeData?.coalesced_read) ||
      typeof ctrl?.bridge?.readFiles !== "function"
    ) {
      return { readData: null, readSection: "" };
    }
    const cap = Math.max(1, Number(GemxConfig.SPRINT?.MAX_READ_FILES) || 12);
    const rRes = await ctrl.bridge.readFiles({
      files: readPaths.slice(0, cap),
      turnNumber: turnNum,
      file_pad_id: filePadId,
      ...prov,
    });
    if (rRes?.ok && rRes.data) {
      return {
        readData: rRes.data,
        readSection: String(rRes.data.formatted_reply || "").trim(),
      };
    }
    const errMsg = rRes?.data?.error || rRes?.error || "Invalid [READ] request.";
    return { readData: null, readSection: `### [READ] Request Error\n- ${errMsg}` };
  }

  static _buildProbePayload(probeBlocks, extractProbeFn = null) {
    if (typeof extractProbeFn === "function") return extractProbeFn(probeBlocks);
    const body = probeBlocks
      .map((b) => {
        const stripped = ProbeCardController.stripProbeTags(b?.rawText || "");
        return stripped ? `[PROBE]\n${stripped}\n[/PROBE]` : "";
      })
      .filter(Boolean)
      .join("\n\n");
    return `${FIVE_TICKS}text\n${body}\n${FIVE_TICKS}\n`;
  }

  static _rewritePackNameForTurn(spec, turnNum, replyText, isCombined) {
    const oldName = String(spec?.name || spec?.upload_name || "");
    const mZero = oldName.match(/^((?:read|probe|email_read|discovery)_t)0(_[0-9a-f]{6}\.txt)$/i);
    const mKind = isCombined ? oldName.match(/^(?:read|probe|email_read)_t(\d+)(_[0-9a-f]{6}\.txt)$/i) : null;
    if (!mZero && !mKind) return { spec, replyText };

    const nextPrefix = isCombined ? "discovery_t" : mZero[1];
    const suffix = mZero ? mZero[2] : mKind[2];
    const name = `${nextPrefix}${turnNum}${suffix}`;
    const content = String(spec.content || "").split(`file=${oldName}`).join(`file=${name}`);
    const filePad = spec.file_pad ? { ...spec.file_pad, file_name: name } : spec.file_pad;
    const relPath = spec.rel_path
      ? String(spec.rel_path).split(oldName).join(name)
      : `tasks/data/.packs/${name}`;
    return {
      spec: { ...spec, name, upload_name: name, rel_path: relPath, content, file_pad: filePad },
      replyText: String(replyText || "").split(oldName).join(name),
    };
  }

  static _mergeIntoSingleDiscoveryPack(specs, replyText, turnNum, scopeHint, filePadId = null) {
    const cleanScope =
      String(scopeHint || "/app")
        .replace(/^\/+|\/+$/g, "")
        .replace(/[^A-Za-z0-9_.-]+/g, "_") || "local";
    const seed = specs.map((s) => String(s.rel_path || s.upload_name || s.name || "")).join("|");
    const scope6 = GemxConfig.fnv1aHex(`${cleanScope}::${seed}`).slice(0, 6);
    const name = `discovery_t${turnNum}_${scope6}.txt`;
    const parts = [];
    const manifestFiles = [];
    let slots = null;
    let fallbackId = "F1";

    for (const sp of specs) {
      const body = String(sp.content || "").replace(PAD_TAIL_RE, "").trim();
      if (body) parts.push(body);
      for (const mf of sp.manifest_files || []) manifestFiles.push(mf);
      if (!slots && sp.file_pad?.slots && Object.keys(sp.file_pad.slots).length > 0) {
        slots = { ...sp.file_pad.slots };
      }
      const spId = String(sp.file_pad?.file_id || sp.file_pad?.fileId || "").trim().toUpperCase();
      if (fallbackId === "F1" && /^F[1-9]\d*$/.test(spId)) fallbackId = spId;
    }
    const normId = /^F[1-9]\d*$/i.test(String(filePadId || "").trim())
      ? String(filePadId).trim().toUpperCase()
      : fallbackId;
    if (!slots) slots = { "1": scope6, "2": GemxConfig.fnv1aHex(name).slice(0, 6) };
    const slotStr = Object.entries(slots)
      .map(([k, v]) => `${k}=${v}`)
      .join(" ");
    const content =
      `# METACLAW DISCOVERY PACK\n\n${parts.join("\n\n")}\n\n` +
      `[WMC-FILE-PAD id=${normId} file=${name}: ${slotStr}]\n`;

    let reply = String(replyText || "");
    for (const sp of specs) {
      if (sp.name) reply = reply.split(sp.name).join(name);
    }
    const mergedSpec = {
      name,
      upload_name: name,
      rel_path: `tasks/data/.packs/${name}`,
      mime_type: "text/plain",
      packed: true,
      bytes: GemxConfig.utf8ByteLength(content),
      lines: content.split("\n").length - 1,
      sha256_12: (GemxConfig.fnv1aHex(content) + scope6).slice(0, 12),
      content,
      manifest_files: manifestFiles,
      file_pad: { file_id: normId, file_name: name, slots },
    };
    return { specs: [mergedSpec], replyText: reply };
  }
}
